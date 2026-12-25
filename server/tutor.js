// The tutor side: lessons made of short exercises, played live by a group or given as homework, then a note for each parent.
//   group   a row in `classes` with kind 'group': one permanent invite link, always open, no course
//   lesson  a tutor's own set of exercises (tutor_lessons), written by the AI, copied from server/ready or from another tutor
//   run     a lesson being played: a frozen copy of its exercises, 'live' (one at a time per group) or 'homework'
//   report  one child's result of a live run: the note for the parent (public page /r/<token>) and homework made from their mistakes
// index.js passes its helpers in, so sign-in, live event streams, presence and the spend cap are the same as for rooms.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { one, all, run, now, newInvite, newClassCode, dayStart, hashPassword, removeStudent, nextId } from './db.js';
import { draftLesson, moreItems, cleanItems, checkShort, wrapUp, matches } from './tutor-ai.js';

const LANGS = ['az', 'en'], NOTE_LANGS = ['az', 'en', 'ru'], COUNTS = [6, 10, 15];
const DAILY_AI = +process.env.TEACHER_DAILY_AI || 80; // AI requests one tutor can make in a day
const MAX_LESSONS = 300, MAX_ALERTS = 20; // lessons one tutor keeps; answers of one child in a day that raise an alert, before the AI stops reading them
const token = (n = 12) => crypto.randomBytes(n).toString('base64url');
const str = (v, max) => String(v ?? '').trim().slice(0, max);
const json = (v, d) => { try { return JSON.parse(v) ?? d; } catch { return d; } };
const oneOf = (list, v) => (list.includes(v) ? v : list[0]);

// Allows `max` calls per key in `ms`; kept in memory, so a restart forgets it.
export function limiter(max, ms) {
  const hits = new Map();
  setInterval(() => { for (const [k, h] of hits) if (h.until < now()) hits.delete(k); }, ms).unref();
  return (key) => { const h = hits.get(key); if (!h && hits.size >= 20000) hits.delete(hits.keys().next().value); // never more than this in memory
     if (!h || h.until < now()) { hits.set(key, { n: 1, until: now() + ms }); return true; } return ++h.n <= max; };
}

// ---------- ready-made lessons: server/ready/<slug>.json, every text either one string or { az, en } ----------
const flat = (v, lang) => (Array.isArray(v) ? v.map((x) => flat(x, lang)) : v && typeof v === 'object' ? ('en' in v || 'az' in v ? v[lang] ?? v.en ?? v.az : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, flat(x, lang)]))) : v);
export function loadReady(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => {
    const l = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    if (l.slug !== f.slice(0, -5)) throw new Error(`ready lesson ${f}: slug must equal the file name`);
    for (const lang of LANGS) if (cleanItems(flat(l.items, lang)).length !== l.items.length) throw new Error(`ready lesson ${f}: an exercise is not usable in ${lang}`);
    return l;
  }).sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
}

export function mountTutor(app, x) {
  const { fail, needTeacher, needStudent, own, publish, startSession, overBudget, overTutorBudget, reserve, reserved, studentPlaces, tutorPlaces, costOf, origin, pick, studentConns, attentionOf, callSummary, studentCall, endCall, endStudentCall, hangUp, lastOutput, saveGame } = x;
  const READY = loadReady(path.join(import.meta.dirname, 'ready'));

  // ---------- accounts ----------
  const signups = limiter(30, 3600e3);
  app.post('/api/signup', (req, res) => {
    const name = str(req.body?.name, 60), email = str(req.body?.email, 200).toLowerCase(), pw = String(req.body?.password || '');
    if (name.length < 2) return fail(res, 400, 'bad_name');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(res, 400, 'bad_email');
    if (pw.length < 8) return fail(res, 400, 'weak_password');
    if (one('SELECT 1 FROM users WHERE email=?', email)) return fail(res, 409, 'exists');
    if (!signups(req.ip)) return fail(res, 429, 'too_many');
    startSession(res, 'user', +run("INSERT INTO users(email,name,pass,role,created) VALUES(?,?,?,'teacher',?)", email, name, hashPassword(pw), now()).lastInsertRowid);
    res.json({ role: 'teacher' });
  });
  // How visitors reach the people behind the site (CONTACT in .env: an email address, a phone number or a link).
  app.get('/api/site', (_req, res) => res.json({ contact: str(process.env.CONTACT, 200) || null }));

  // ---------- AI requests of a tutor ----------
  const spend = (u, { user = null, room = null, stu = null }) => u?.input_tokens && run('INSERT INTO usage(class_id,student_id,user_id,teacher_id,tokens_in,tokens_out,cost,created) VALUES(?,?,?,?,?,?,?,?)', room?.id ?? null, stu, user, user ?? room.teacher_id, u.input_tokens, u.output_tokens, costOf(u), now());
  const usedAi = (id) => one('SELECT COUNT(*) n FROM usage WHERE user_id=? AND created>=?', id, dayStart()).n;
  function aiReady(req, res, next) {
    if (overBudget()) return fail(res, 503, 'ai_budget');
    if (usedAi(req.user.id) >= DAILY_AI || overTutorBudget(req.user.id)) return fail(res, 429, 'ai_limit');
    next();
  }
  const twoAtOnce = (handler) => reserved((req) => tutorPlaces(req.user), handler);
  // Making things is quick and free, so it needs its own brake: nobody makes this many by hand.
  const making = limiter(120, 3600e3), notTooMany = (req, res, next) => (making(req.user.id) ? next() : fail(res, 429, 'too_many'));
  const roomForLesson = (req, res, next) => (one('SELECT COUNT(*) n FROM tutor_lessons WHERE teacher_id=?', req.user.id).n < MAX_LESSONS ? next() : fail(res, 400, 'lessons_full'));
  function aiFailed(res, e, who) {
    spend(e.usage, who); console.error('tutor AI:', e.message);
    fail(res, 502, e.refused ? 'ai_refused' : 'ai_failed');
  }

  // ---------- groups ----------
  const groupOf = own('cls', "SELECT * FROM classes WHERE id=? AND teacher_id=? AND kind='group'");
  const ownStu = own('stu', "SELECT s.* FROM students s JOIN classes c ON c.id=s.class_id WHERE s.id=? AND c.teacher_id=? AND c.kind='group'");
  const students = (classId) => all('SELECT id,nickname,avatar,last_seen FROM students WHERE class_id=? ORDER BY nickname', classId);
  const liveRun = (classId) => one("SELECT * FROM runs WHERE class_id=? AND kind='live' AND closed IS NULL ORDER BY id DESC", classId);
  const changed = (classId) => { publish(`t:${classId}`, { type: 'room' }); publish(`s:${classId}`, { type: 'run' }); };

  app.get('/api/tutor/home', needTeacher, (req, res) => {
    const groups = all("SELECT id,name,note,invite,seen_at FROM classes WHERE teacher_id=? AND kind='group' ORDER BY id DESC", req.user.id).map(({ seen_at, ...g }) => {
      const list = students(g.id), live = liveRun(g.id);
      return { ...g, link: `${origin(req)}/join/${g.invite}`, students: list.map((s) => pick(s, 'nickname', 'avatar')), online: list.filter((s) => studentConns.get(s.id)).length,
        live: live ? pick(live, 'id', 'title') : null, alerts: one("SELECT COUNT(*) n FROM messages WHERE class_id=? AND role='blocked' AND created>?", g.id, seen_at || 0).n, last: one('SELECT MAX(created) t FROM runs WHERE class_id=?', g.id).t };
    });
    const lessons = all('SELECT id,title,items,share,updated FROM tutor_lessons WHERE teacher_id=? ORDER BY updated DESC LIMIT 200', req.user.id)
      .map((l) => ({ ...pick(l, 'id', 'title', 'updated'), count: json(l.items, []).length, shared: !!l.share }));
    res.json({ name: req.user.name, groups, lessons, ready: READY.map((l) => ({ ...pick(l, 'slug', 'emoji', 'subject', 'level', 'title'), count: l.items.length })) });
  });
  app.post('/api/tutor/groups', needTeacher, notTooMany, (req, res) => {
    const name = str(req.body?.name, 60);
    if (!name) return fail(res, 400, 'name');
    if (req.body.consent !== true) return fail(res, 400, 'consent');
    // mode 'self' keeps the link open when the tutor's page is closed, so homework works at any hour
    const id = +run("INSERT INTO classes(id,teacher_id,name,note,code,consent_at,daily_limit,invite,approval,kind,mode,live,created) VALUES(?,?,?,?,?,?,60,?,'ai','group','self',1,?)",
      nextId('classes'), req.user.id, name, str(req.body.note, 200), newClassCode(), now(), newInvite(), now()).lastInsertRowid;
    res.json({ id });
  });
  app.get('/api/tutor/groups/:id', needTeacher, groupOf, (req, res) => {
    const g = req.cls, live = liveRun(g.id);
    res.json({ ...pick(g, 'id', 'name', 'note', 'invite'), link: `${origin(req)}/join/${g.invite}`,
      students: students(g.id).map((s) => ({ ...s, online: !!studentConns.get(s.id), ...attentionOf(s.id) })),
      run: live ? runDetail(live, req) : null,
      runs: all('SELECT * FROM runs WHERE class_id=? AND id IS NOT ? ORDER BY id DESC LIMIT 60', g.id, live?.id ?? null).map(runLine),
      alerts: all(`SELECT m.id,m.flag,m.content,m.created,s.nickname,s.avatar FROM messages m JOIN students s ON s.id=m.student_id
        WHERE m.class_id=? AND m.role='blocked' AND m.created>? ORDER BY m.id DESC LIMIT 20`, g.id, g.seen_at || 0),
      mistakes: mistakesOf(g.id).length, call: callSummary(g.id) });
  });
  app.patch('/api/tutor/groups/:id', needTeacher, groupOf, (req, res) => {
    const { name, note, new_link, seen } = req.body || {}, set = (col, v) => run(`UPDATE classes SET ${col}=? WHERE id=?`, v, req.cls.id);
    if (str(name, 60)) set('name', str(name, 60));
    if (note !== undefined) set('note', str(note, 200));
    if (new_link) { // whoever came in with the old link is out; the children come back with the new one and their nickname
      set('invite', newInvite()); endCall(req.cls.id);
      for (const s of students(req.cls.id)) { run("DELETE FROM sessions WHERE kind='student' AND ref=?", s.id); signOut(s.id); }
      changed(req.cls.id);
    }
    if (seen) set('seen_at', now());
    res.json({ ok: true });
  });
  app.delete('/api/tutor/groups/:id', needTeacher, groupOf, (req, res) => {
    const id = req.cls.id; endCall(id);
    for (const s of students(id)) dropStudent(s.id);
    run('DELETE FROM runs WHERE class_id=?', id); run('DELETE FROM classes WHERE id=?', id);
    hangUp(`t:${id}`); hangUp(`s:${id}`); // pages still open on this group
    res.json({ ok: true });
  });
  function signOut(id) { at.delete(id); hands.delete(id); endStudentCall(id); publish(`u:${id}`, { type: 'closed' }); hangUp(`u:${id}`); }
  function dropStudent(id) { removeStudent(id); signOut(id); }

  // ---------- lessons ----------
  const ownLesson = own('lesson', 'SELECT * FROM tutor_lessons WHERE id=? AND teacher_id=?');
  function saveLesson(teacherId, { title, passage, items, lang, source }) {
    return +run('INSERT INTO tutor_lessons(id,teacher_id,title,passage,items,lang,source,created,updated) VALUES(?,?,?,?,?,?,?,?,?)',
      nextId('tutor_lessons'), teacherId, title || '…', passage || '', JSON.stringify(items), oneOf(LANGS, lang), source, now(), now()).lastInsertRowid;
  }
  const shareLink = (req, l) => (l.share ? `${origin(req)}/l/${l.share}` : null);
  // The one box: the tutor's words, the AI's lesson. With a group and no words it is made from what that group got wrong.
  app.post('/api/tutor/lessons/draft', needTeacher, roomForLesson, aiReady, twoAtOnce(async (req, res) => {
    const request = str(req.body?.text, 12000), lang = oneOf(LANGS, req.body?.lang), group = req.body?.group_id
      && one("SELECT * FROM classes WHERE id=? AND teacher_id=? AND kind='group'", +req.body.group_id, req.user.id);
    const wrong = req.body?.mistakes && group ? mistakesOf(group.id) : [];
    if (request.length < 3 && !wrong.length) return fail(res, 400, 'empty_request');
    try {
      const r = await draftLesson({ request, count: COUNTS.includes(+req.body.count) ? +req.body.count : 10, lang, about: group?.note, mistakes: wrong.slice(0, 20).map(mistakeLine).join('\n'), build: req.body.build === true });
      spend(r.usage, { user: req.user.id });
      res.json({ id: saveLesson(req.user.id, { ...r, lang, source: wrong.length ? 'mistakes' : 'ai' }) });
    } catch (e) { aiFailed(res, e, { user: req.user.id }); }
  }));
  app.post('/api/tutor/lessons', needTeacher, notTooMany, roomForLesson, (req, res) => res.json({ id: saveLesson(req.user.id, { title: str(req.body?.title, 80), passage: '', items: cleanItems(req.body?.items), lang: req.body?.lang, source: 'own' }) }));
  // Looking at a ready-made lesson again opens the copy made the first time, unless the tutor has changed that one.
  const bare = (items) => JSON.stringify(items.map(({ id, ...it }) => it));
  app.post('/api/tutor/ready/:slug', needTeacher, notTooMany, (req, res, next) => {
    const l = READY.find((r) => r.slug === req.params.slug), lang = oneOf(LANGS, req.body?.lang);
    if (!l) return fail(res, 404, 'not_found');
    const f = flat(l, lang), items = cleanItems(f.items), passage = str(f.passage, 6000), source = 'ready:' + l.slug;
    const old = all('SELECT * FROM tutor_lessons WHERE teacher_id=? AND source=? AND lang=? AND title=?', req.user.id, source, lang, f.title).find((o) => o.passage.trim() === passage && bare(json(o.items, [])) === bare(items));
    if (old) return res.json({ id: old.id });
    roomForLesson(req, res, () => res.json({ id: saveLesson(req.user.id, { title: f.title, passage, items, lang, source }) }));
  });
  app.get('/api/tutor/lessons/:id', needTeacher, ownLesson, (req, res) =>
    res.json({ ...pick(req.lesson, 'id', 'title', 'passage', 'lang'), items: json(req.lesson.items, []), share: shareLink(req, req.lesson) }));
  // Answers with what was really saved: an exercise that cannot be marked (no right answer, a gap without a blank) is left out.
  app.put('/api/tutor/lessons/:id', needTeacher, ownLesson, (req, res) => {
    const title = str(req.body?.title, 80) || req.lesson.title, items = cleanItems(req.body?.items);
    run('UPDATE tutor_lessons SET title=?,passage=?,items=?,updated=? WHERE id=?', title, str(req.body?.passage, 6000), JSON.stringify(items), now(), req.lesson.id);
    res.json({ items });
  });
  app.post('/api/tutor/lessons/:id/more', needTeacher, ownLesson, aiReady, twoAtOnce(async (req, res) => {
    const items = json(req.lesson.items, []);
    if (items.length >= 25) return fail(res, 400, 'lesson_full');
    try {
      const r = await moreItems({ ...req.lesson, items, wish: str(req.body?.text, 500) });
      spend(r.usage, { user: req.user.id });
      const fresh = one('SELECT items FROM tutor_lessons WHERE id=?', req.lesson.id); // it may have been changed while the AI was writing
      if (!fresh) return fail(res, 404, 'not_found');
      const next = cleanItems([...json(fresh.items, []), ...r.items]);
      run('UPDATE tutor_lessons SET items=?,updated=? WHERE id=?', JSON.stringify(next), now(), req.lesson.id);
      res.json({ items: next });
    } catch (e) { aiFailed(res, e, { user: req.user.id }); }
  }));
  app.delete('/api/tutor/lessons/:id', needTeacher, ownLesson, (req, res) => { run('DELETE FROM tutor_lessons WHERE id=?', req.lesson.id); res.json({ ok: true }); });
  // A lesson another tutor can look at and copy.
  app.post('/api/tutor/lessons/:id/share', needTeacher, ownLesson, (req, res) => {
    const share = req.lesson.share || token(9);
    run('UPDATE tutor_lessons SET share=? WHERE id=?', share, req.lesson.id);
    res.json({ link: shareLink(req, { share }) });
  });
  const shared = (req, res, next) => ((req.lesson = one('SELECT l.*,u.name teacher FROM tutor_lessons l JOIN users u ON u.id=l.teacher_id WHERE l.share=?', req.params.token)) ? next() : fail(res, 404, 'not_found'));
  app.get('/api/shared/:token', shared, (req, res) => res.json({ ...pick(req.lesson, 'title', 'passage', 'teacher'), items: json(req.lesson.items, []).map(forChild) }));
  app.post('/api/shared/:token/copy', needTeacher, notTooMany, roomForLesson, shared, (req, res) => res.json({ id: saveLesson(req.user.id, { ...req.lesson, items: cleanItems(json(req.lesson.items, [])), source: 'shared' }) }));

  // ---------- runs ----------
  const at = new Map(), hands = new Set(); // student id -> { run, item, since } they are on; raised hands. This server's memory only.
  const forChild = (it) => pick(it, 'id', 'type', 'q', 'options', 'make');
  const answersOf = (runId, studentId) => all('SELECT * FROM answers WHERE run_id=?' + (studentId ? ' AND student_id=?' : ''), ...(studentId ? [runId, studentId] : [runId]));
  const rightOf = (list) => list.filter((a) => a.state === 'right').length;
  const ownRun = own('run', 'SELECT r.* FROM runs r JOIN classes c ON c.id=r.class_id WHERE r.id=? AND c.teacher_id=?');
  function startRun(classId, l, kind, studentId = null, fromRun = null) {
    return +run('INSERT INTO runs(id,class_id,lesson_id,title,passage,items,lang,kind,student_id,from_run,created) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
      nextId('runs'), classId, l.id ?? null, l.title, l.passage || '', typeof l.items === 'string' ? l.items : JSON.stringify(l.items), l.lang, kind, studentId, fromRun, now()).lastInsertRowid;
  }
  function closeRun(r) {
    run('UPDATE runs SET closed=? WHERE id=? AND closed IS NULL', now(), r.id);
    run("UPDATE answers SET state='wrong' WHERE run_id=? AND state='retry'", r.id);
    for (const [sid, a] of at) if (a.run === r.id) { at.delete(sid); hands.delete(sid); }
  }
  function runLine(r) {
    const list = answersOf(r.id), who = new Set(list.map((a) => a.student_id)), total = json(r.items, []).length;
    const stu = r.student_id && one('SELECT nickname,avatar FROM students WHERE id=?', r.student_id);
    return { ...pick(r, 'id', 'title', 'kind', 'created', 'closed', 'from_run'), student: stu || null, students: who.size, total, right: rightOf(list), answered: list.filter((a) => a.state !== 'retry').length };
  }
  const reportLine = (r, req) => ({ ...pick(r, 'id', 'student_id', 'note', 'lang', 'opened', 'homework_run'), sent: !!r.sent, link: `${origin(req)}/r/${r.token}`, weak: json(r.weak, []), homework: json(r.homework, []) });
  // Everything about a run for the tutor: the exercises with their answers and one row per child.
  function runDetail(r, req) {
    const list = answersOf(r.id), by = Map.groupBy(list, (a) => a.student_id);
    const rows = students(r.class_id).filter((s) => (r.student_id ? s.id === r.student_id : !r.closed || by.has(s.id))).map((s) => {
      const mine = by.get(s.id) || [], here = at.get(s.id);
      return { ...pick(s, 'id', 'nickname', 'avatar'), online: !!studentConns.get(s.id), away: attentionOf(s.id).away, hand: hands.has(s.id),
        at: here?.run === r.id ? { item_id: here.item, for: now() - here.since } : null, right: rightOf(mine), done: mine.filter((a) => a.state !== 'retry').length,
        cells: Object.fromEntries(mine.map((a) => [a.item_id, cell(a)])) };
    });
    return { ...pick(r, 'id', 'class_id', 'title', 'passage', 'kind', 'created', 'closed', 'student_id'), items: json(r.items, []), rows,
      reports: all('SELECT * FROM reports WHERE run_id=? ORDER BY id', r.id).map((p) => reportLine(p, req)) };
  }
  const cell = (a) => pick(a, 'state', 'answer', 'first', 'tries', 'feedback', 'by_teacher', 'output_id');

  app.post('/api/tutor/groups/:id/runs', needTeacher, notTooMany, groupOf, (req, res) => {
    const l = one('SELECT * FROM tutor_lessons WHERE id=? AND teacher_id=?', +req.body?.lesson_id, req.user.id), kind = req.body?.kind === 'homework' ? 'homework' : 'live';
    if (!l) return fail(res, 404, 'not_found');
    if (!json(l.items, []).length) return fail(res, 400, 'no_items');
    const twin = one('SELECT id FROM runs WHERE class_id=? AND lesson_id=? AND kind=? AND items=? AND closed IS NULL AND created>?', req.cls.id, l.id, kind, l.items, now() - 5000);
    if (twin) return res.json({ id: twin.id }); // pressed twice
    const open = kind === 'live' && liveRun(req.cls.id); if (open) closeRun(open);
    const id = startRun(req.cls.id, l, kind);
    changed(req.cls.id); res.json({ id });
  });
  app.get('/api/tutor/runs/:id', needTeacher, ownRun, (req, res) => res.json(runDetail(req.run, req)));
  app.post('/api/tutor/runs/:id/finish', needTeacher, ownRun, (req, res) => { closeRun(req.run); changed(req.run.class_id); res.json({ ok: true }); });
  app.delete('/api/tutor/runs/:id', needTeacher, ownRun, (req, res) => {
    const id = req.run.id;
    run('DELETE FROM games WHERE id IN (SELECT output_id FROM answers WHERE run_id=?)', id);
    run('DELETE FROM messages WHERE class_id=? AND thread LIKE ?', req.run.class_id, `${id}:%`);
    for (const table of ['answers', 'reports']) run(`DELETE FROM ${table} WHERE run_id=?`, id);
    run('UPDATE reports SET homework_run=NULL WHERE homework_run=?', id); // deleted homework can be given again
    run('DELETE FROM runs WHERE id=?', id); changed(req.run.class_id); res.json({ ok: true });
  });
  // The tutor has the last word on every mark.
  app.post('/api/tutor/runs/:id/mark', needTeacher, ownRun, (req, res) => {
    const sid = +req.body?.student_id, item = json(req.run.items, []).find((i) => i.id === req.body?.item_id), state = req.body?.ok === true ? 'right' : 'wrong';
    if (!item || !one('SELECT 1 FROM students WHERE id=? AND class_id=?', sid, req.run.class_id)) return fail(res, 404, 'not_found');
    run(`INSERT INTO answers(run_id,student_id,item_id,answer,state,tries,by_teacher,created) VALUES(?,?,?,'',?,1,1,?)
      ON CONFLICT(run_id,student_id,item_id) DO UPDATE SET first=CASE excluded.state WHEN 'right' THEN NULL ELSE COALESCE(first,NULLIF(answer,'')) END,state=excluded.state,feedback=CASE excluded.state WHEN 'right' THEN '' ELSE feedback END,by_teacher=1`, req.run.id, sid, item.id, state, now());
    const a = one('SELECT * FROM answers WHERE run_id=? AND student_id=? AND item_id=?', req.run.id, sid, item.id);
    publish(`t:${req.run.class_id}`, { type: 'answer', run_id: req.run.id, student_id: sid, item_id: item.id, cell: cell(a) });
    publish(`u:${sid}`, { type: 'mark', run_id: req.run.id, item_id: item.id, result: resultFor(item, a) });
    res.json({ cell: cell(a) });
  });
  app.get('/api/tutor/outputs/:id', needTeacher, (req, res) => {
    const g = one('SELECT g.title,g.kind,g.html FROM games g JOIN classes c ON c.id=g.class_id WHERE g.id=? AND c.teacher_id=?', +req.params.id, req.user.id);
    g ? res.json(g) : fail(res, 404, 'not_found');
  });
  app.post('/api/tutor/hand/:id', needTeacher, ownStu, (req, res) => { setHand(req.stu, false); publish(`u:${req.stu.id}`, { type: 'hand', up: false }); res.json({ ok: true }); });

  // ---------- after the lesson: notes for parents and homework ----------
  const FALLBACK = { az: (n, t, r, all) => `Bu gün ${n} ilə "${t}" mövzusunu məşq etdik. Nəticə: ${all} tapşırıqdan ${r} düzgün cavab.`,
    en: (n, t, r, all) => `Today ${n} and I practised "${t}". Result: ${r} of ${all} exercises right.`,
    ru: (n, t, r, all) => `Сегодня мы с ${n} занимались темой «${t}». Результат: ${r} из ${all} заданий выполнено верно.` };
  const wrapping = new Set();
  // Writes the note and the homework of every child who answered something. A child whose note exists is left alone unless
  // `again` asks for new ones (another language); homework that was already given stays as it is.
  app.post('/api/tutor/runs/:id/wrap', needTeacher, ownRun, twoAtOnce(async (req, res) => {
    const r = req.run, noteLang = oneOf(NOTE_LANGS, req.body?.note_lang), items = json(r.items, []), about = one('SELECT note FROM classes WHERE id=?', r.class_id)?.note;
    if (r.kind !== 'live' || !r.closed) return fail(res, 400, 'not_finished');
    if (wrapping.has(r.id)) return fail(res, 409, 'busy');
    wrapping.add(r.id);
    try {
      const by = Map.groupBy(answersOf(r.id), (a) => a.student_id);
      let left = overBudget(req.user.id) ? 0 : DAILY_AI - usedAi(req.user.id);
      if (req.body?.again && left <= 0) return fail(res, 429, 'ai_limit');
      const writeFor = async (s) => {
        const old = one('SELECT * FROM reports WHERE run_id=? AND student_id=?', r.id, s.id);
        if (old && !req.body?.again) return;
        const mine = by.get(s.id), right = rightOf(mine);
        const results = items.map((it) => { const a = mine.find((m) => m.item_id === it.id); return `- [${!a ? 'not answered' : a.state === 'right' ? (a.first ? 'right on the second try' : 'right') : 'wrong'}] ${it.q}${it.answers[0] ? ` | right answer: ${it.answers[0]}` : ''}${a?.first || a?.state === 'wrong' ? ` | child wrote: ${a.first || a.answer}` : ''}`; }).join('\n');
        let w = { note: FALLBACK[noteLang](s.nickname, r.title, right, items.length), weak: [], homework: [] };
        if (left-- > 0) try {
          const made = await wrapUp({ nickname: s.nickname, title: r.title, passage: r.passage, about, results, right, total: items.length, lang: r.lang, noteLang });
          spend(made.usage, { user: req.user.id }); w = { ...made, note: made.note || w.note };
        } catch (e) { spend(e.usage, { user: req.user.id }); console.error('wrap-up:', e.message); if (old) return; } // a good note is not replaced by a plain one
        if (!one('SELECT 1 FROM runs WHERE id=?', r.id) || !one('SELECT 1 FROM students WHERE id=?', s.id)) return; // deleted while the AI was writing
        run(`INSERT INTO reports(run_id,student_id,token,note,weak,homework,lang,created) VALUES(?,?,?,?,?,?,?,?)
          ON CONFLICT(run_id,student_id) DO UPDATE SET note=excluded.note,weak=excluded.weak,homework=CASE WHEN homework_run IS NULL THEN excluded.homework ELSE homework END,lang=excluded.lang,sent=0`,
          r.id, s.id, token(), w.note, JSON.stringify(w.weak), JSON.stringify(w.homework), noteLang, now());
      };
      const waiting = students(r.class_id).filter((s) => by.has(s.id)); // eight notes at a time
      await Promise.all(Array.from({ length: 8 }, async () => { while (waiting.length) await writeFor(waiting.shift()); }));
      res.json(runDetail(r, req));
    } catch (e) { console.error('wrap-up:', e); fail(res, 500, 'ai_failed'); } finally { wrapping.delete(r.id); }
  }));
  const ownReport = own('report', 'SELECT p.*,r.class_id,r.title,r.lang run_lang FROM reports p JOIN runs r ON r.id=p.run_id JOIN classes c ON c.id=r.class_id WHERE p.id=? AND c.teacher_id=?');
  app.put('/api/tutor/reports/:id', needTeacher, ownReport, (req, res) => {
    if (req.body?.note !== undefined) run('UPDATE reports SET note=? WHERE id=?', str(req.body.note, 1500), req.report.id);
    if (req.body?.sent !== undefined) run('UPDATE reports SET sent=? WHERE id=?', req.body.sent ? 1 : 0, req.report.id);
    if (Array.isArray(req.body?.homework) && !req.report.homework_run) run('UPDATE reports SET homework=? WHERE id=?', JSON.stringify(cleanItems(req.body.homework)), req.report.id);
    res.json({ ok: true });
  });
  app.post('/api/tutor/runs/:id/homework', needTeacher, ownRun, (req, res) => {
    let given = 0;
    for (const p of all('SELECT * FROM reports WHERE run_id=? AND homework_run IS NULL', req.run.id)) {
      const items = json(p.homework, []);
      if (!items.length || (req.body?.report_id && p.id !== +req.body.report_id)) continue;
      run('UPDATE reports SET homework_run=? WHERE id=?', startRun(req.run.class_id, { title: req.run.title, items, lang: req.run.lang }, 'homework', p.student_id, req.run.id), p.id);
      publish(`u:${p.student_id}`, { type: 'run' }); given++;
    }
    publish(`t:${req.run.class_id}`, { type: 'room' });
    res.json({ given });
  });
  // The page a parent opens from WhatsApp. No sign-in: the link is the key, and it shows one lesson of one child, by nickname.
  app.get('/api/report/:token', (req, res) => {
    const p = one(`SELECT p.*,r.title,r.items,r.created played,s.nickname,s.avatar,u.name teacher FROM reports p JOIN runs r ON r.id=p.run_id JOIN students s ON s.id=p.student_id
      JOIN classes c ON c.id=r.class_id JOIN users u ON u.id=c.teacher_id WHERE p.token=?`, req.params.token);
    if (!p) return fail(res, 404, 'not_found');
    const viewer = req.user && one('SELECT 1 FROM runs r JOIN classes c ON c.id=r.class_id WHERE r.id=? AND c.teacher_id=?', p.run_id, req.user.id);
    if (!viewer) run('UPDATE reports SET opened=opened+1 WHERE id=?', p.id); // the tutor's own look does not count
    const items = json(p.items, []), mine = answersOf(p.run_id, p.student_id), marks = items.map((it) => { const a = mine.find((m) => m.item_id === it.id); return !a ? 'none' : a.state === 'right' && a.first ? 'second' : a.state; });
    const hw = p.homework_run && one('SELECT * FROM runs WHERE id=?', p.homework_run);
    res.json({ ...pick(p, 'title', 'nickname', 'avatar', 'teacher', 'note', 'lang'), date: p.played, weak: json(p.weak, []), marks, right: rightOf(mine), total: items.length,
      homework: hw ? { done: answersOf(hw.id, p.student_id).filter((a) => a.state !== 'retry').length, total: json(hw.items, []).length } : null,
      outputs: mine.filter((a) => a.output_id).map((a) => one('SELECT title,kind,html FROM games WHERE id=? AND student_id=?', a.output_id, p.student_id)).filter(Boolean) });
  });

  // ---------- one child over time ----------
  // What a group (or one child) got wrong, or right only on the second try, in the last lessons: newest first.
  function mistakesOf(classId, studentId) {
    const runs = all('SELECT * FROM runs WHERE class_id=? ORDER BY id DESC LIMIT 8', classId), out = [];
    for (const r of runs) {
      const items = new Map(json(r.items, []).map((i) => [i.id, i]));
      for (const a of answersOf(r.id, studentId)) {
        const it = items.get(a.item_id);
        if (it?.answers[0] && (a.state === 'wrong' || a.first)) out.push({ q: it.q, wrote: a.first || a.answer, right: it.answers[0], title: r.title, created: a.created });
      }
    }
    return out;
  }
  const mistakeLine = (m) => `- ${m.q} | wrote: ${m.wrote} | right: ${m.right}`;
  app.get('/api/tutor/students/:id', needTeacher, ownStu, (req, res) => {
    const s = req.stu, runs = all('SELECT DISTINCT r.* FROM runs r JOIN answers a ON a.run_id=r.id WHERE a.student_id=? ORDER BY r.id DESC LIMIT 60', s.id);
    res.json({ ...pick(s, 'id', 'nickname', 'avatar', 'class_id', 'created', 'last_seen'), mistakes: mistakesOf(s.class_id, s.id).slice(0, 12),
      runs: runs.map((r) => ({ ...pick(r, 'id', 'title', 'kind', 'created'), right: rightOf(answersOf(r.id, s.id)), total: json(r.items, []).length })) });
  });
  app.delete('/api/tutor/students/:id', needTeacher, ownStu, (req, res) => { dropStudent(req.stu.id); changed(req.stu.class_id); res.json({ ok: true }); });

  // ---------- the child ----------
  const needGroup = (req, res, next) => (req.room.kind === 'group' ? next() : fail(res, 404, 'not_found'));
  const playable = (r, stu) => r && r.class_id === stu.class_id && (r.student_id === null || r.student_id === stu.id);
  function childRun(req, res, next) {
    const r = one('SELECT * FROM runs WHERE id=?', +req.params.id);
    if (!playable(r, req.student)) return fail(res, 404, 'not_found');
    req.run = r; req.items = json(r.items, []); next();
  }
  const child = [needStudent, needGroup], play = [...child, childRun];
  // What the child may know about an answer: the right one only once the exercise is over.
  function resultFor(it, a) {
    const over = a.state !== 'retry';
    return { state: a.state, answer: a.answer, first: a.first || null, feedback: a.feedback || '', hint: over ? '' : it.hint, right: over ? it.answers[0] ?? '' : '', why: over && it.type !== 'build' ? it.why : '' };
  }
  function runForChild(r, stu) {
    const items = json(r.items, []), mine = answersOf(r.id, stu.id), by = new Map(items.map((i) => [i.id, i]));
    return { ...pick(r, 'id', 'title', 'passage', 'kind'), closed: !!r.closed, items: items.map(forChild), answers: Object.fromEntries(mine.filter((a) => by.has(a.item_id)).map((a) => [a.item_id, resultFor(by.get(a.item_id), a)])) };
  }
  app.get('/api/play/me', child, (req, res) => {
    const s = req.student, live = liveRun(req.room.id); run('UPDATE students SET last_seen=? WHERE id=?', now(), s.id);
    const homework = all("SELECT * FROM runs WHERE class_id=? AND kind='homework' AND closed IS NULL AND (student_id IS NULL OR student_id=?) ORDER BY id DESC LIMIT 10", req.room.id, s.id)
      .map((r) => ({ ...pick(r, 'id', 'title', 'created'), total: json(r.items, []).length, done: answersOf(r.id, s.id).filter((a) => a.state !== 'retry').length }));
    res.json({ ...pick(s, 'nickname', 'avatar'), group: req.room.name, teacher: one('SELECT name FROM users WHERE id=?', req.room.teacher_id)?.name ?? '', run: live ? pick(live, 'id', 'title') : null, homework, hand: hands.has(s.id), call: studentCall(req.room.id) });
  });
  app.get('/api/play/runs/:id', play, (req, res) => res.json(runForChild(req.run, req.student)));
  // Which exercise is in front of the child, so the tutor sees who is stuck. item_id null: finished.
  app.post('/api/play/at', child, (req, res) => {
    const sid = req.student.id, r = one('SELECT * FROM runs WHERE id=?', +req.body?.run_id), item = str(req.body?.item_id, 16) || null;
    if (!playable(r, req.student) || r.closed) return fail(res, 404, 'not_found');
    const old = at.get(sid);
    if (old?.run !== r.id || old.item !== item) { at.set(sid, { run: r.id, item, since: now() }); publish(`t:${r.class_id}`, { type: 'at', run_id: r.id, student_id: sid, item_id: item }); }
    res.json({ ok: true });
  });
  function setHand(stu, up) { up ? hands.add(stu.id) : hands.delete(stu.id); publish(`t:${stu.class_id}`, { type: 'hand', student_id: stu.id, up }); }
  app.post('/api/play/hand', child, (req, res) => { setHand(req.student, req.body?.up === true); res.json({ ok: true }); });

  const checking = new Set(); // one answer at a time per child, so a double click never spends two tries
  app.post('/api/play/runs/:id/answer', play, async (req, res) => {
    const { run: r, student: s, room } = req, it = req.items.find((i) => i.id === req.body?.item_id), answer = str(req.body?.answer, 600);
    if (!it) return fail(res, 404, 'not_found');
    if (r.closed) return fail(res, 403, 'run_closed');
    const saved = () => one('SELECT * FROM answers WHERE run_id=? AND student_id=? AND item_id=?', r.id, s.id, it.id);
    let old = saved();
    if (old && old.state !== 'retry') return res.json(resultFor(it, old)); // already over: answer again with the same result
    if (old && it.type !== 'build' && old.answer === answer) return res.json(resultFor(it, old)); // sent again because the reply got lost: not a second try
    if (it.type !== 'build' && !answer) return fail(res, 400, 'empty');
    if (checking.has(s.id)) return fail(res, 409, 'busy');
    checking.add(s.id);
    try {
      let ok, feedback = '', output = null;
      if (it.type === 'choice') { if (!it.options.includes(answer)) return fail(res, 400, 'empty'); ok = answer === it.answers[0]; }
      else if (it.type === 'gap') ok = matches(it, answer);
      else if (it.type === 'build') { // the newest game or card of this exercise's chat is the answer
        const made = lastOutput(s.id, `${r.id}:${it.id}`, it.make);
        if (!made) return fail(res, 400, 'no_output');
        output = saveGame(room.id, s.id, null, it.make, made.title || r.title, made.html); ok = true;
      } else if (matches(it, answer)) ok = true;
      else {
        if (overBudget(room.teacher_id)) return fail(res, 503, 'ai_budget');
        if (one("SELECT COUNT(*) n FROM messages WHERE student_id=? AND role='blocked' AND created>=?", s.id, dayStart()).n >= MAX_ALERTS) return fail(res, 429, 'limit');
        const free = reserve(studentPlaces(s, room)); let c;
        if (!free) return fail(res, 409, 'busy');
        try { c = await checkShort({ item: it, passage: r.passage, answer, lang: oneOf(LANGS, req.body.lang) }); }
        catch (e) {
          if (!e.refused) { spend(e.usage, { room, stu: s.id }); console.error('answer check:', e.message); return fail(res, 502, 'try_again'); }
          c = { ok: false, feedback: '', alert: 'other', usage: e.usage }; // the model would not even read it: the tutor should
        } finally { free(); }
        spend(c.usage, { room, stu: s.id }); ({ ok, feedback } = c);
        if (!one('SELECT 1 FROM students WHERE id=?', s.id)) return fail(res, 401, 'auth'); // removed while the AI was reading
        if (c.alert !== 'none') { // shown to the tutor as an alert; the child gets the same kind words as in the AI chat
          run("INSERT INTO messages(class_id,student_id,role,content,flag,created) VALUES(?,?,'blocked',?,?,?)", room.id, s.id, answer, c.alert, now());
          publish(`t:${room.id}`, { type: 'alert' });
          return res.json({ blocked: true, category: c.alert });
        }
      }
      if (one('SELECT closed FROM runs WHERE id=?', r.id)?.closed !== null) return fail(res, 403, 'run_closed'); // finished while the AI was reading
      old = saved(); if (old && old.state !== 'retry') return res.json(resultFor(it, old)); // the tutor has marked it meanwhile, and has the last word
      // Two tries, except when the second one could only be right.
      const tries = (old?.tries || 0) + 1, last = tries >= 2 || it.options?.length === 2, state = ok ? 'right' : last ? 'wrong' : 'retry';
      run(`INSERT INTO answers(run_id,student_id,item_id,answer,first,state,tries,feedback,output_id,created) VALUES(?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(run_id,student_id,item_id) DO UPDATE SET answer=excluded.answer,state=excluded.state,tries=excluded.tries,feedback=excluded.feedback,output_id=excluded.output_id,created=excluded.created`,
        r.id, s.id, it.id, answer, state === 'right' ? null : answer, state, tries, feedback, output, now());
      const a = one('SELECT * FROM answers WHERE run_id=? AND student_id=? AND item_id=?', r.id, s.id, it.id);
      publish(`t:${room.id}`, { type: 'answer', run_id: r.id, student_id: s.id, item_id: it.id, cell: cell(a) });
      res.json(resultFor(it, a));
    } finally { checking.delete(s.id); }
  });
  app.get('/api/play/runs/:id/chat/:item', play, (req, res) => res.json(x.turns(req.student.id, `${req.run.id}:${req.params.item}`, 60)));

  // A "build" exercise talks to the same AI helper as a level of an AI course: this is the level it sees (see /api/chat).
  function buildSpot(req) {
    const r = one('SELECT * FROM runs WHERE id=?', +req.body.run_id), n = json(r?.items, []).findIndex((i) => i.id === req.body.item_id && i.type === 'build');
    if (!playable(r, req.student) || r.closed || n < 0) return null;
    const it = json(r.items, [])[n];
    return { course: { title: r.title, library_lang: r.lang }, key: `${r.id}:${it.id}`,
      level: { id: null, position: n + 1, title: r.title, task: it.q, ai_guide: '', criteria: it.why, output: it.make, button: req.body.lang === 'en' ? 'Done' : 'Hazırdır' } };
  }
  return { buildSpot, dropStudent };
}
