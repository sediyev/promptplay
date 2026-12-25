// The tutor side: lessons made of short exercises, played live by a group or given as homework, then a note for each parent.
//   group   a row in `classes` with kind 'group': one permanent invite link, always open, no course
//   lesson  a tutor's own set of exercises (tutor_lessons), written by the AI, copied from server/ready or from another tutor
//   run     a lesson being played: a frozen copy of its exercises, 'live' (one at a time per group) or 'homework'
//   report  one child's result of a live run: the note for the parent (public page /r/<token>) and homework made from their mistakes
// index.js passes its helpers in, so sign-in, live event streams, presence and the spend cap are the same as for rooms.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { one, all, run, insert, tx, now, newInvite, newClassCode, dayStart, hashPassword, removeStudent } from './db.js';
import { publish, hangUp, online, reserve, limiter } from './live.js';
import { draftLesson, moreItems, cleanItems, checkShort, wrapUp, matches } from './tutor-ai.js';

const LANGS = ['az', 'en'], NOTE_LANGS = ['az', 'en', 'ru'], COUNTS = [6, 10, 15];
const DAILY_AI = +process.env.TEACHER_DAILY_AI || 80; // AI requests one tutor can make in a day
const MAX_LESSONS = 300, MAX_ALERTS = 20; // lessons one tutor keeps; answers of one child in a day that raise an alert, before the AI stops reading them
const token = (n = 12) => crypto.randomBytes(n).toString('base64url');
const str = (v, max) => String(v ?? '').trim().slice(0, max);
const json = (v, d) => { try { return JSON.parse(v) ?? d; } catch { return d; } };
const oneOf = (list, v) => (list.includes(v) ? v : list[0]);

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
  const { fail, needTeacher, needStudent, own, startSession, overBudget, overTutorBudget, reserved, studentPlaces, tutorPlaces, costOf, origin, pick, attentionOf, callSummary, studentCall, endCall, endStudentCall, lastOutput, saveGame } = x;
  const READY = loadReady(path.join(import.meta.dirname, 'ready'));

  // ---------- accounts ----------
  const signups = limiter('signup', 30, 3600e3);
  app.post('/api/signup', async (req, res) => {
    const name = str(req.body?.name, 60), email = str(req.body?.email, 200).toLowerCase(), pw = String(req.body?.password || '');
    if (name.length < 2) return fail(res, 400, 'bad_name');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(res, 400, 'bad_email');
    if (pw.length < 8) return fail(res, 400, 'weak_password');
    if (await one('SELECT 1 FROM users WHERE email=?', email)) return fail(res, 409, 'exists');
    if (!await signups(req.ip)) return fail(res, 429, 'too_many');
    await startSession(res, 'user', await insert("INSERT INTO users(email,name,pass,role,created) VALUES(?,?,?,'teacher',?)", email, name, hashPassword(pw), now()));
    res.json({ role: 'teacher' });
  });
  // How visitors reach the people behind the site (CONTACT in .env: an email address, a phone number or a link).
  app.get('/api/site', (_req, res) => res.json({ contact: str(process.env.CONTACT, 200) || null }));

  // ---------- AI requests of a tutor ----------
  const spend = async (u, { user = null, room = null, stu = null }) => u?.input_tokens && await run('INSERT INTO usage(class_id,student_id,user_id,teacher_id,tokens_in,tokens_out,cost,created) VALUES(?,?,?,?,?,?,?,?)', room?.id ?? null, stu, user, user ?? room.teacher_id, u.input_tokens, u.output_tokens, costOf(u), now());
  const usedAi = async (id) => (await one('SELECT COUNT(*) n FROM usage WHERE user_id=? AND created>=?', id, dayStart())).n;
  async function aiReady(req, res, next) {
    if (await overBudget()) return fail(res, 503, 'ai_budget');
    if (await usedAi(req.user.id) >= DAILY_AI || await overTutorBudget(req.user.id)) return fail(res, 429, 'ai_limit');
    next();
  }
  const twoAtOnce = (handler) => reserved((req) => tutorPlaces(req.user), handler);
  // Making things is quick and free, so it needs its own brake: nobody makes this many by hand.
  const making = limiter('make', 120, 3600e3), notTooMany = async (req, res, next) => (await making(req.user.id) ? next() : fail(res, 429, 'too_many'));
  const roomForLesson = async (req, res, next) => ((await one('SELECT COUNT(*) n FROM tutor_lessons WHERE teacher_id=?', req.user.id)).n < MAX_LESSONS ? next() : fail(res, 400, 'lessons_full'));
  async function aiFailed(res, e, who) {
    await spend(e.usage, who); console.error('tutor AI:', e.message);
    fail(res, 502, e.refused ? 'ai_refused' : 'ai_failed');
  }

  // ---------- groups ----------
  const groupOf = own('cls', "SELECT * FROM classes WHERE id=? AND teacher_id=? AND kind='group'");
  const ownStu = own('stu', "SELECT s.* FROM students s JOIN classes c ON c.id=s.class_id WHERE s.id=? AND c.teacher_id=? AND c.kind='group'");
  const students = (classId) => all('SELECT * FROM students WHERE class_id=? ORDER BY nickname', classId);
  const liveRun = (classId) => one("SELECT * FROM runs WHERE class_id=? AND kind='live' AND closed IS NULL ORDER BY id DESC", classId);
  const changed = async (classId) => { await publish(`t:${classId}`, { type: 'room' }); await publish(`s:${classId}`, { type: 'run' }); };

  app.get('/api/tutor/home', needTeacher, async (req, res) => {
    const groups = await Promise.all((await all(`SELECT c.id,c.name,c.note,c.invite,(SELECT MAX(created) FROM runs r WHERE r.class_id=c.id) last,
        (SELECT COUNT(*) FROM messages m WHERE m.class_id=c.id AND m.role='blocked' AND m.created>COALESCE(c.seen_at,0)) alerts
      FROM classes c WHERE c.teacher_id=? AND c.kind='group' ORDER BY c.id DESC`, req.user.id)).map(async (g) => {
      const list = await students(g.id), live = await liveRun(g.id), on = await online(g.id);
      return { ...g, link: `${origin(req)}/join/${g.invite}`, students: list.map((s) => pick(s, 'nickname', 'avatar')), online: on.size, live: live ? pick(live, 'id', 'title') : null };
    }));
    const lessons = (await all('SELECT id,title,items,share,updated FROM tutor_lessons WHERE teacher_id=? ORDER BY updated DESC LIMIT 200', req.user.id))
      .map((l) => ({ ...pick(l, 'id', 'title', 'updated'), count: json(l.items, []).length, shared: !!l.share }));
    res.json({ name: req.user.name, groups, lessons, ready: READY.map((l) => ({ ...pick(l, 'slug', 'emoji', 'subject', 'level', 'title'), count: l.items.length })) });
  });
  app.post('/api/tutor/groups', needTeacher, notTooMany, async (req, res) => {
    const name = str(req.body?.name, 60);
    if (!name) return fail(res, 400, 'name');
    if (req.body.consent !== true) return fail(res, 400, 'consent');
    // mode 'self' keeps the link open when the tutor's page is closed, so homework works at any hour
    const id = await insert("INSERT INTO classes(teacher_id,name,note,code,consent_at,daily_limit,invite,approval,kind,mode,live,created) VALUES(?,?,?,?,?,60,?,'ai','group','self',1,?)",
      req.user.id, name, str(req.body.note, 200), await newClassCode(), now(), newInvite(), now());
    res.json({ id });
  });
  app.get('/api/tutor/groups/:id', needTeacher, groupOf, async (req, res) => {
    const g = req.cls, live = await liveRun(g.id), on = await online(g.id);
    res.json({ ...pick(g, 'id', 'name', 'note', 'invite'), link: `${origin(req)}/join/${g.invite}`,
      students: (await students(g.id)).map((s) => ({ ...pick(s, 'id', 'nickname', 'avatar', 'last_seen'), online: on.has(s.id), ...attentionOf(s) })),
      run: live ? await runDetail(live, req) : null,
      runs: await runLines(g.id, live?.id),
      alerts: await all(`SELECT m.id,m.flag,m.content,m.created,s.nickname,s.avatar FROM messages m JOIN students s ON s.id=m.student_id
        WHERE m.class_id=? AND m.role='blocked' AND m.created>? ORDER BY m.id DESC LIMIT 20`, g.id, g.seen_at || 0),
      mistakes: (await mistakesOf(g.id)).length, call: await callSummary(g.id) });
  });
  app.patch('/api/tutor/groups/:id', needTeacher, groupOf, async (req, res) => {
    const { name, note, new_link, seen } = req.body || {}, set = (col, v) => run(`UPDATE classes SET ${col}=? WHERE id=?`, v, req.cls.id);
    if (str(name, 60)) await set('name', str(name, 60));
    if (note !== undefined) await set('note', str(note, 200));
    if (new_link) { // whoever came in with the old link is out; the children come back with the new one and their nickname
      await set('invite', newInvite()); await endCall(req.cls.id);
      await run("DELETE FROM sessions WHERE kind='student' AND ref IN (SELECT id FROM students WHERE class_id=?)", req.cls.id);
      for (const s of await students(req.cls.id)) await signOut(s.id);
      await changed(req.cls.id);
    }
    if (seen) await set('seen_at', now());
    res.json({ ok: true });
  });
  app.delete('/api/tutor/groups/:id', needTeacher, groupOf, async (req, res) => {
    const id = req.cls.id; await endCall(id);
    for (const s of await students(id)) await dropStudent(s.id);
    await run('DELETE FROM classes WHERE id=?', id); // its lessons, answers and notes go with it
    await hangUp(`t:${id}`); await hangUp(`s:${id}`); // pages still open on this group
    res.json({ ok: true });
  });
  async function signOut(id) { await endStudentCall(id); await publish(`u:${id}`, { type: 'closed' }); await hangUp(`u:${id}`); }
  async function dropStudent(id) { await removeStudent(id); await signOut(id); }

  // ---------- lessons ----------
  const ownLesson = own('lesson', 'SELECT * FROM tutor_lessons WHERE id=? AND teacher_id=?');
  async function saveLesson(teacherId, { title, passage, items, lang, source }) {
    return insert('INSERT INTO tutor_lessons(teacher_id,title,passage,items,lang,source,created,updated) VALUES(?,?,?,?,?,?,?,?)',
      teacherId, title || '…', passage || '', JSON.stringify(items), oneOf(LANGS, lang), source, now(), now());
  }
  const shareLink = (req, l) => (l.share ? `${origin(req)}/l/${l.share}` : null);
  // The one box: the tutor's words, the AI's lesson. With a group and no words it is made from what that group got wrong.
  app.post('/api/tutor/lessons/draft', needTeacher, roomForLesson, aiReady, twoAtOnce(async (req, res) => {
    const request = str(req.body?.text, 12000), lang = oneOf(LANGS, req.body?.lang), group = req.body?.group_id
      && await one("SELECT * FROM classes WHERE id=? AND teacher_id=? AND kind='group'", +req.body.group_id, req.user.id);
    const wrong = req.body?.mistakes && group ? await mistakesOf(group.id) : [];
    if (request.length < 3 && !wrong.length) return fail(res, 400, 'empty_request');
    try {
      const r = await draftLesson({ request, count: COUNTS.includes(+req.body.count) ? +req.body.count : 10, lang, about: group?.note, mistakes: wrong.slice(0, 20).map(mistakeLine).join('\n'), build: req.body.build === true });
      await spend(r.usage, { user: req.user.id });
      res.json({ id: await saveLesson(req.user.id, { ...r, lang, source: wrong.length ? 'mistakes' : 'ai' }) });
    } catch (e) { await aiFailed(res, e, { user: req.user.id }); }
  }));
  app.post('/api/tutor/lessons', needTeacher, notTooMany, roomForLesson, async (req, res) => res.json({ id: await saveLesson(req.user.id, { title: str(req.body?.title, 80), passage: '', items: cleanItems(req.body?.items), lang: req.body?.lang, source: 'own' }) }));
  // Looking at a ready-made lesson again opens the copy made the first time, unless the tutor has changed that one.
  const bare = (items) => JSON.stringify(items.map(({ id, ...it }) => it));
  app.post('/api/tutor/ready/:slug', needTeacher, notTooMany, async (req, res) => {
    const l = READY.find((r) => r.slug === req.params.slug), lang = oneOf(LANGS, req.body?.lang);
    if (!l) return fail(res, 404, 'not_found');
    const f = flat(l, lang), items = cleanItems(f.items), passage = str(f.passage, 6000), source = 'ready:' + l.slug;
    const old = (await all('SELECT * FROM tutor_lessons WHERE teacher_id=? AND source=? AND lang=? AND title=?', req.user.id, source, lang, f.title)).find((o) => o.passage.trim() === passage && bare(json(o.items, [])) === bare(items));
    if (old) return res.json({ id: old.id });
    await roomForLesson(req, res, async () => res.json({ id: await saveLesson(req.user.id, { title: f.title, passage, items, lang, source }) }));
  });
  app.get('/api/tutor/lessons/:id', needTeacher, ownLesson, (req, res) =>
    res.json({ ...pick(req.lesson, 'id', 'title', 'passage', 'lang'), items: json(req.lesson.items, []), share: shareLink(req, req.lesson) }));
  // Answers with what was really saved: an exercise that cannot be marked (no right answer, a gap without a blank) is left out.
  app.put('/api/tutor/lessons/:id', needTeacher, ownLesson, async (req, res) => {
    const title = str(req.body?.title, 80) || req.lesson.title, items = cleanItems(req.body?.items);
    await run('UPDATE tutor_lessons SET title=?,passage=?,items=?,updated=? WHERE id=?', title, str(req.body?.passage, 6000), JSON.stringify(items), now(), req.lesson.id);
    res.json({ items });
  });
  app.post('/api/tutor/lessons/:id/more', needTeacher, ownLesson, aiReady, twoAtOnce(async (req, res) => {
    const items = json(req.lesson.items, []);
    if (items.length >= 25) return fail(res, 400, 'lesson_full');
    try {
      const r = await moreItems({ ...req.lesson, items, wish: str(req.body?.text, 500) });
      await spend(r.usage, { user: req.user.id });
      const next = await tx(async () => {
        const fresh = await one('SELECT items FROM tutor_lessons WHERE id=? FOR UPDATE', req.lesson.id); // it may have been changed while the AI was writing
        if (!fresh) return null;
        const list = cleanItems([...json(fresh.items, []), ...r.items]);
        await run('UPDATE tutor_lessons SET items=?,updated=? WHERE id=?', JSON.stringify(list), now(), req.lesson.id);
        return list;
      });
      next ? res.json({ items: next }) : fail(res, 404, 'not_found');
    } catch (e) { await aiFailed(res, e, { user: req.user.id }); }
  }));
  app.delete('/api/tutor/lessons/:id', needTeacher, ownLesson, async (req, res) => { await run('DELETE FROM tutor_lessons WHERE id=?', req.lesson.id); res.json({ ok: true }); });
  // A lesson another tutor can look at and copy.
  app.post('/api/tutor/lessons/:id/share', needTeacher, ownLesson, async (req, res) => {
    res.json({ link: shareLink(req, await one('UPDATE tutor_lessons SET share=COALESCE(share,?) WHERE id=? RETURNING share', token(9), req.lesson.id)) });
  });
  const shared = async (req, res, next) => ((req.lesson = await one('SELECT l.*,u.name teacher FROM tutor_lessons l JOIN users u ON u.id=l.teacher_id WHERE l.share=?', req.params.token)) ? next() : fail(res, 404, 'not_found'));
  app.get('/api/shared/:token', shared, (req, res) => res.json({ ...pick(req.lesson, 'title', 'passage', 'teacher'), items: json(req.lesson.items, []).map(forChild) }));
  app.post('/api/shared/:token/copy', needTeacher, notTooMany, roomForLesson, shared, async (req, res) => res.json({ id: await saveLesson(req.user.id, { ...req.lesson, items: cleanItems(json(req.lesson.items, [])), source: 'shared' }) }));

  // ---------- runs ----------
  const forChild = (it) => pick(it, 'id', 'type', 'q', 'options', 'make');
  const answersOf = (runId, studentId) => all(`SELECT * FROM answers WHERE run_id=?${studentId ? ' AND student_id=?' : ''} ORDER BY created,item_id`, runId, ...(studentId ? [studentId] : []));
  const rightOf = (list) => list.filter((a) => a.state === 'right').length;
  const ownRun = own('run', 'SELECT r.* FROM runs r JOIN classes c ON c.id=r.class_id WHERE r.id=? AND c.teacher_id=?');
  async function startRun(classId, l, kind, studentId = null, fromRun = null) {
    return insert('INSERT INTO runs(class_id,lesson_id,title,passage,items,lang,kind,student_id,from_run,created) VALUES(?,?,?,?,?,?,?,?,?,?)',
      classId, l.id ?? null, l.title, l.passage || '', typeof l.items === 'string' ? l.items : JSON.stringify(l.items), l.lang, kind, studentId, fromRun, now());
  }
  const closeRun = (r) => tx(async () => {
    await run('UPDATE runs SET closed=? WHERE id=? AND closed IS NULL', now(), r.id);
    await run("UPDATE answers SET state='wrong' WHERE run_id=? AND state='retry'", r.id);
    await run('UPDATE students SET at_run=NULL,at_item=NULL,at_since=NULL,hand=0,away_count=0,away_total=0 WHERE at_run=?', r.id);
  });
  // The lessons a group has had, one line each, without the one going on now.
  const runLines = async (classId, but = null) => (await all(`SELECT r.id,r.title,r.kind,r.created,r.closed,r.from_run,r.items,s.nickname,s.avatar,COUNT(DISTINCT a.student_id) students,
      COUNT(*) FILTER (WHERE a.state='right') "right",COUNT(*) FILTER (WHERE a.state<>'retry') answered
    FROM runs r LEFT JOIN students s ON s.id=r.student_id LEFT JOIN answers a ON a.run_id=r.id
    WHERE r.class_id=? AND r.id IS DISTINCT FROM ? GROUP BY r.id,s.id ORDER BY r.id DESC LIMIT 60`, classId, but))
    .map(({ items, nickname, avatar, ...r }) => ({ ...r, student: nickname ? { nickname, avatar } : null, total: json(items, []).length }));
  const reportLine = (r, req) => ({ ...pick(r, 'id', 'student_id', 'note', 'lang', 'opened', 'homework_run'), sent: !!r.sent, link: `${origin(req)}/r/${r.token}`, weak: json(r.weak, []), homework: json(r.homework, []) });
  // Everything about a run for the tutor: the exercises with their answers and one row per child.
  async function runDetail(r, req) {
    const by = Map.groupBy(await answersOf(r.id), (a) => a.student_id), on = await online(r.class_id);
    const rows = (await students(r.class_id)).filter((s) => (r.student_id ? s.id === r.student_id : !r.closed || by.has(s.id))).map((s) => {
      const mine = by.get(s.id) || [];
      return { ...pick(s, 'id', 'nickname', 'avatar', 'away'), online: on.has(s.id), hand: !!s.hand,
        at: s.at_run === r.id ? { item_id: s.at_item, for: now() - s.at_since } : null, right: rightOf(mine), done: mine.filter((a) => a.state !== 'retry').length,
        cells: Object.fromEntries(mine.map((a) => [a.item_id, cell(a)])) };
    });
    return { ...pick(r, 'id', 'class_id', 'title', 'passage', 'kind', 'created', 'closed', 'student_id'), items: json(r.items, []), rows,
      reports: (await all('SELECT p.* FROM reports p JOIN students s ON s.id=p.student_id WHERE p.run_id=? ORDER BY s.nickname', r.id)).map((p) => reportLine(p, req)) };
  }
  const cell = (a) => pick(a, 'state', 'answer', 'first', 'tries', 'feedback', 'by_teacher', 'output_id');

  app.post('/api/tutor/groups/:id/runs', needTeacher, notTooMany, groupOf, async (req, res) => {
    const l = await one('SELECT * FROM tutor_lessons WHERE id=? AND teacher_id=?', +req.body?.lesson_id, req.user.id), kind = req.body?.kind === 'homework' ? 'homework' : 'live';
    if (!l) return fail(res, 404, 'not_found');
    if (!json(l.items, []).length) return fail(res, 400, 'no_items');
    const id = await tx(async () => {
      await one('SELECT id FROM classes WHERE id=? FOR UPDATE', req.cls.id); // one start at a time in a group
      const twin = await one('SELECT id FROM runs WHERE class_id=? AND lesson_id=? AND kind=? AND items=? AND closed IS NULL AND created>?', req.cls.id, l.id, kind, l.items, now() - 5000);
      if (twin) return twin.id; // pressed twice
      const open = kind === 'live' && await liveRun(req.cls.id); if (open) await closeRun(open);
      return startRun(req.cls.id, l, kind);
    });
    await changed(req.cls.id); res.json({ id });
  });
  app.get('/api/tutor/runs/:id', needTeacher, ownRun, async (req, res) => res.json(await runDetail(req.run, req)));
  app.post('/api/tutor/runs/:id/finish', needTeacher, ownRun, async (req, res) => { await closeRun(req.run); await changed(req.run.class_id); res.json({ ok: true }); });
  app.delete('/api/tutor/runs/:id', needTeacher, ownRun, async (req, res) => {
    const id = req.run.id;
    await run('DELETE FROM games WHERE id IN (SELECT output_id FROM answers WHERE run_id=?)', id);
    await run('DELETE FROM messages WHERE class_id=? AND thread LIKE ?', req.run.class_id, `${id}:%`);
    await run('DELETE FROM runs WHERE id=?', id); // its answers and notes go with it
    await changed(req.run.class_id); res.json({ ok: true });
  });
  // The tutor has the last word on every mark.
  app.post('/api/tutor/runs/:id/mark', needTeacher, ownRun, async (req, res) => {
    const sid = +req.body?.student_id, item = json(req.run.items, []).find((i) => i.id === req.body?.item_id), state = req.body?.ok === true ? 'right' : 'wrong';
    if (!item || !await one('SELECT 1 FROM students WHERE id=? AND class_id=?', sid, req.run.class_id)) return fail(res, 404, 'not_found');
    const a = await one(`INSERT INTO answers(run_id,student_id,item_id,answer,state,tries,by_teacher,created) VALUES(?,?,?,'',?,1,1,?)
      ON CONFLICT(run_id,student_id,item_id) DO UPDATE SET first=CASE excluded.state WHEN 'right' THEN NULL ELSE COALESCE(answers.first,NULLIF(answers.answer,'')) END,
        state=excluded.state,feedback=CASE excluded.state WHEN 'right' THEN '' ELSE answers.feedback END,by_teacher=1 RETURNING *`, req.run.id, sid, item.id, state, now());
    await publish(`t:${req.run.class_id}`, { type: 'answer', run_id: req.run.id, student_id: sid, item_id: item.id, cell: cell(a) });
    await publish(`u:${sid}`, { type: 'mark', run_id: req.run.id, item_id: item.id, result: resultFor(item, a) });
    res.json({ cell: cell(a) });
  });
  app.get('/api/tutor/outputs/:id', needTeacher, async (req, res) => {
    const g = await one('SELECT g.title,g.kind,g.html FROM games g JOIN classes c ON c.id=g.class_id WHERE g.id=? AND c.teacher_id=?', +req.params.id, req.user.id);
    g ? res.json(g) : fail(res, 404, 'not_found');
  });
  app.post('/api/tutor/hand/:id', needTeacher, ownStu, async (req, res) => { await setHand(req.stu, false); await publish(`u:${req.stu.id}`, { type: 'hand', up: false }); res.json({ ok: true }); });

  // ---------- after the lesson: notes for parents and homework ----------
  const FALLBACK = { az: (n, t, r, all) => `Bu gün ${n} ilə "${t}" mövzusunu məşq etdik. Nəticə: ${all} tapşırıqdan ${r} düzgün cavab.`,
    en: (n, t, r, all) => `Today ${n} and I practised "${t}". Result: ${r} of ${all} exercises right.`,
    ru: (n, t, r, all) => `Сегодня мы с ${n} занимались темой «${t}». Результат: ${r} из ${all} заданий выполнено верно.` };
  // Writes the note and the homework of every child who answered something. A child whose note exists is left alone unless
  // `again` asks for new ones (another language); homework that was already given stays as it is.
  app.post('/api/tutor/runs/:id/wrap', needTeacher, ownRun, reserved((req) => ({ ...tutorPlaces(req.user), [`wrap ${req.run.id}`]: 1 }), async (req, res) => {
    const r = req.run, noteLang = oneOf(NOTE_LANGS, req.body?.note_lang), items = json(r.items, []), about = (await one('SELECT note FROM classes WHERE id=?', r.class_id))?.note;
    if (r.kind !== 'live' || !r.closed) return fail(res, 400, 'not_finished');
    try {
      const by = Map.groupBy(await answersOf(r.id), (a) => a.student_id);
      let left = await overBudget(req.user.id) ? 0 : DAILY_AI - await usedAi(req.user.id);
      if (req.body?.again && left <= 0) return fail(res, 429, 'ai_limit');
      const writeFor = async (s) => {
        const old = await one('SELECT * FROM reports WHERE run_id=? AND student_id=?', r.id, s.id);
        if (old && !req.body?.again) return;
        const mine = by.get(s.id), right = rightOf(mine);
        const results = items.map((it) => { const a = mine.find((m) => m.item_id === it.id); return `- [${!a ? 'not answered' : a.state === 'right' ? (a.first ? 'right on the second try' : 'right') : 'wrong'}] ${it.q}${it.answers[0] ? ` | right answer: ${it.answers[0]}` : ''}${a?.first || a?.state === 'wrong' ? ` | child wrote: ${a.first || a.answer}` : ''}`; }).join('\n');
        let w = { note: FALLBACK[noteLang](s.nickname, r.title, right, items.length), weak: [], homework: [] };
        if (left-- > 0) try {
          const made = await wrapUp({ nickname: s.nickname, title: r.title, passage: r.passage, about, results, right, total: items.length, lang: r.lang, noteLang });
          await spend(made.usage, { user: req.user.id }); w = { ...made, note: made.note || w.note };
        } catch (e) { await spend(e.usage, { user: req.user.id }); console.error('wrap-up:', e.message); if (old) return; } // a good note is not replaced by a plain one
        if (!await one('SELECT 1 FROM runs WHERE id=?', r.id) || !await one('SELECT 1 FROM students WHERE id=?', s.id)) return; // deleted while the AI was writing
        await run(`INSERT INTO reports(run_id,student_id,token,note,weak,homework,lang,created) VALUES(?,?,?,?,?,?,?,?)
          ON CONFLICT(run_id,student_id) DO UPDATE SET note=excluded.note,weak=excluded.weak,homework=CASE WHEN reports.homework_run IS NULL THEN excluded.homework ELSE reports.homework END,lang=excluded.lang,sent=0`,
          r.id, s.id, token(), w.note, JSON.stringify(w.weak), JSON.stringify(w.homework), noteLang, now());
      };
      const waiting = (await students(r.class_id)).filter((s) => by.has(s.id)); // eight notes at a time
      await Promise.all(Array.from({ length: 8 }, async () => { while (waiting.length) await writeFor(waiting.shift()); }));
      res.json(await runDetail(r, req));
    } catch (e) { console.error('wrap-up:', e); fail(res, 500, 'ai_failed'); }
  }));
  const ownReport = own('report', 'SELECT p.*,r.class_id,r.title,r.lang run_lang FROM reports p JOIN runs r ON r.id=p.run_id JOIN classes c ON c.id=r.class_id WHERE p.id=? AND c.teacher_id=?');
  app.put('/api/tutor/reports/:id', needTeacher, ownReport, async (req, res) => {
    if (req.body?.note !== undefined) await run('UPDATE reports SET note=? WHERE id=?', str(req.body.note, 1500), req.report.id);
    if (req.body?.sent !== undefined) await run('UPDATE reports SET sent=? WHERE id=?', req.body.sent ? 1 : 0, req.report.id);
    if (Array.isArray(req.body?.homework)) await run('UPDATE reports SET homework=? WHERE id=? AND homework_run IS NULL', JSON.stringify(cleanItems(req.body.homework)), req.report.id);
    res.json({ ok: true });
  });
  app.post('/api/tutor/runs/:id/homework', needTeacher, ownRun, async (req, res) => {
    const given = await tx(async () => {
      let n = 0;
      for (const p of await all('SELECT * FROM reports WHERE run_id=? AND homework_run IS NULL ORDER BY id FOR UPDATE', req.run.id)) { // a second press waits here and finds nothing left
        const items = json(p.homework, []);
        if (!items.length || (req.body?.report_id && p.id !== +req.body.report_id)) continue;
        await run('UPDATE reports SET homework_run=? WHERE id=?', await startRun(req.run.class_id, { title: req.run.title, items, lang: req.run.lang }, 'homework', p.student_id, req.run.id), p.id);
        await publish(`u:${p.student_id}`, { type: 'run' }); n++;
      }
      return n;
    });
    await publish(`t:${req.run.class_id}`, { type: 'room' });
    res.json({ given });
  });
  // The page a parent opens from WhatsApp. No sign-in: the link is the key, and it shows one lesson of one child, by nickname.
  app.get('/api/report/:token', async (req, res) => {
    const p = await one(`SELECT p.*,r.title,r.items,r.created played,s.nickname,s.avatar,u.name teacher FROM reports p JOIN runs r ON r.id=p.run_id JOIN students s ON s.id=p.student_id
      JOIN classes c ON c.id=r.class_id JOIN users u ON u.id=c.teacher_id WHERE p.token=?`, req.params.token);
    if (!p) return fail(res, 404, 'not_found');
    const viewer = req.user && await one('SELECT 1 FROM runs r JOIN classes c ON c.id=r.class_id WHERE r.id=? AND c.teacher_id=?', p.run_id, req.user.id);
    if (!viewer) await run('UPDATE reports SET opened=opened+1 WHERE id=?', p.id); // the tutor's own look does not count
    const items = json(p.items, []), mine = await answersOf(p.run_id, p.student_id), marks = items.map((it) => { const a = mine.find((m) => m.item_id === it.id); return !a ? 'none' : a.state === 'right' && a.first ? 'second' : a.state; });
    const hw = p.homework_run && await one('SELECT * FROM runs WHERE id=?', p.homework_run);
    res.json({ ...pick(p, 'title', 'nickname', 'avatar', 'teacher', 'note', 'lang'), date: p.played, weak: json(p.weak, []), marks, right: rightOf(mine), total: items.length,
      homework: hw ? { done: (await answersOf(hw.id, p.student_id)).filter((a) => a.state !== 'retry').length, total: json(hw.items, []).length } : null,
      outputs: await all('SELECT title,kind,html FROM games WHERE id=ANY(?) AND student_id=? ORDER BY id', mine.map((a) => a.output_id).filter(Boolean), p.student_id) });
  });

  // ---------- one child over time ----------
  // What a group (or one child) got wrong, or right only on the second try, in the last lessons: newest first.
  async function mistakesOf(classId, studentId) {
    const runs = await all('SELECT * FROM runs WHERE class_id=? ORDER BY id DESC LIMIT 8', classId), out = [];
    const by = Map.groupBy(await all('SELECT * FROM answers WHERE run_id=ANY(?) AND student_id=COALESCE(?,student_id) ORDER BY created,item_id', runs.map((r) => r.id), studentId ?? null), (a) => a.run_id);
    for (const r of runs) {
      const items = new Map(json(r.items, []).map((i) => [i.id, i]));
      for (const a of by.get(r.id) || []) {
        const it = items.get(a.item_id);
        if (it?.answers[0] && (a.state === 'wrong' || a.first)) out.push({ q: it.q, wrote: a.first || a.answer, right: it.answers[0], title: r.title, created: a.created });
      }
    }
    return out;
  }
  const mistakeLine = (m) => `- ${m.q} | wrote: ${m.wrote} | right: ${m.right}`;
  app.get('/api/tutor/students/:id', needTeacher, ownStu, async (req, res) => {
    const s = req.stu, runs = await all(`SELECT r.id,r.title,r.kind,r.created,r.items,COUNT(*) FILTER (WHERE a.state='right') "right" FROM runs r JOIN answers a ON a.run_id=r.id
      WHERE a.student_id=? GROUP BY r.id ORDER BY r.id DESC LIMIT 60`, s.id);
    res.json({ ...pick(s, 'id', 'nickname', 'avatar', 'class_id', 'created', 'last_seen'), mistakes: (await mistakesOf(s.class_id, s.id)).slice(0, 12),
      runs: runs.map(({ items, ...r }) => ({ ...r, total: json(items, []).length })) });
  });
  app.delete('/api/tutor/students/:id', needTeacher, ownStu, async (req, res) => { await dropStudent(req.stu.id); await changed(req.stu.class_id); res.json({ ok: true }); });

  // ---------- the child ----------
  const needGroup = (req, res, next) => (req.room.kind === 'group' ? next() : fail(res, 404, 'not_found'));
  const playable = (r, stu) => r && r.class_id === stu.class_id && (r.student_id === null || r.student_id === stu.id);
  async function childRun(req, res, next) {
    const r = await one('SELECT * FROM runs WHERE id=?', +req.params.id);
    if (!playable(r, req.student)) return fail(res, 404, 'not_found');
    req.run = r; req.items = json(r.items, []); next();
  }
  const child = [needStudent, needGroup], play = [...child, childRun];
  // What the child may know about an answer: the right one only once the exercise is over.
  function resultFor(it, a) {
    const over = a.state !== 'retry';
    return { state: a.state, answer: a.answer, first: a.first || null, feedback: a.feedback || '', hint: over ? '' : it.hint, right: over ? it.answers[0] ?? '' : '', why: over && it.type !== 'build' ? it.why : '' };
  }
  async function runForChild(r, stu) {
    const items = json(r.items, []), mine = await answersOf(r.id, stu.id), by = new Map(items.map((i) => [i.id, i]));
    return { ...pick(r, 'id', 'title', 'passage', 'kind'), closed: !!r.closed, items: items.map(forChild), answers: Object.fromEntries(mine.filter((a) => by.has(a.item_id)).map((a) => [a.item_id, resultFor(by.get(a.item_id), a)])) };
  }
  app.get('/api/play/me', child, async (req, res) => {
    const s = req.student, live = await liveRun(req.room.id); await run('UPDATE students SET last_seen=? WHERE id=?', now(), s.id);
    const homework = (await all(`SELECT r.id,r.title,r.created,r.items,(SELECT COUNT(*) FROM answers a WHERE a.run_id=r.id AND a.student_id=? AND a.state<>'retry') done FROM runs r
      WHERE r.class_id=? AND r.kind='homework' AND r.closed IS NULL AND (r.student_id IS NULL OR r.student_id=?) ORDER BY r.id DESC LIMIT 10`, s.id, req.room.id, s.id))
      .map(({ items, ...r }) => ({ ...r, total: json(items, []).length }));
    res.json({ ...pick(s, 'nickname', 'avatar'), group: req.room.name, teacher: (await one('SELECT name FROM users WHERE id=?', req.room.teacher_id))?.name ?? '', run: live ? pick(live, 'id', 'title') : null, homework, hand: !!s.hand, call: await studentCall(req.room.id) });
  });
  app.get('/api/play/runs/:id', play, async (req, res) => res.json(await runForChild(req.run, req.student)));
  // Which exercise is in front of the child, so the tutor sees who is stuck. item_id null: finished.
  app.post('/api/play/at', child, async (req, res) => {
    const sid = req.student.id, r = await one('SELECT * FROM runs WHERE id=?', +req.body?.run_id), item = str(req.body?.item_id, 16) || null;
    if (!playable(r, req.student) || r.closed) return fail(res, 404, 'not_found');
    if (await run('UPDATE students SET at_run=?,at_item=?,at_since=? WHERE id=? AND (at_run IS DISTINCT FROM ? OR at_item IS DISTINCT FROM ?)', r.id, item, now(), sid, r.id, item))
      await publish(`t:${r.class_id}`, { type: 'at', run_id: r.id, student_id: sid, item_id: item });
    res.json({ ok: true });
  });
  async function setHand(stu, up) { await run('UPDATE students SET hand=? WHERE id=?', up ? 1 : 0, stu.id); await publish(`t:${stu.class_id}`, { type: 'hand', student_id: stu.id, up }); }
  app.post('/api/play/hand', child, async (req, res) => { await setHand(req.student, req.body?.up === true); res.json({ ok: true }); });

  app.post('/api/play/runs/:id/answer', play, async (req, res) => {
    const { run: r, student: s, room } = req, it = req.items.find((i) => i.id === req.body?.item_id), answer = str(req.body?.answer, 600);
    if (!it) return fail(res, 404, 'not_found');
    if (r.closed) return fail(res, 403, 'run_closed');
    const saved = () => one('SELECT * FROM answers WHERE run_id=? AND student_id=? AND item_id=?', r.id, s.id, it.id);
    const old = await saved();
    if (old && old.state !== 'retry') return res.json(resultFor(it, old)); // already over: answer again with the same result
    if (old && it.type !== 'build' && old.answer === answer) return res.json(resultFor(it, old)); // sent again because the reply got lost: not a second try
    if (it.type !== 'build' && !answer) return fail(res, 400, 'empty');
    let ok, feedback = '', output = null;
    if (it.type === 'choice') { if (!it.options.includes(answer)) return fail(res, 400, 'empty'); ok = answer === it.answers[0]; }
    else if (it.type === 'gap') ok = matches(it, answer);
    else if (it.type === 'build') { // the newest game or card of this exercise's chat is the answer
      const made = await lastOutput(s.id, `${r.id}:${it.id}`, it.make);
      if (!made) return fail(res, 400, 'no_output');
      output = await saveGame(room.id, s.id, null, it.make, made.title || r.title, made.html); ok = true;
    } else if (matches(it, answer)) ok = true;
    else {
      if (await overBudget(room.teacher_id)) return fail(res, 503, 'ai_budget');
      if ((await one("SELECT COUNT(*) n FROM messages WHERE student_id=? AND role='blocked' AND created>=?", s.id, dayStart())).n >= MAX_ALERTS) return fail(res, 429, 'limit');
      const free = await reserve(studentPlaces(s, room)); let c;
      if (!free) return fail(res, 409, 'busy');
      try { c = await checkShort({ item: it, passage: r.passage, answer, lang: oneOf(LANGS, req.body.lang) }); }
      catch (e) {
        if (!e.refused) { await spend(e.usage, { room, stu: s.id }); console.error('answer check:', e.message); return fail(res, 502, 'try_again'); }
        c = { ok: false, feedback: '', alert: 'other', usage: e.usage }; // the model would not even read it: the tutor should
      } finally { await free(); }
      await spend(c.usage, { room, stu: s.id }); ({ ok, feedback } = c);
      if (!await one('SELECT 1 FROM students WHERE id=?', s.id)) return fail(res, 401, 'auth'); // removed while the AI was reading
      if (c.alert !== 'none') { // shown to the tutor as an alert; the child gets the same kind words as in the AI chat
        await run("INSERT INTO messages(class_id,student_id,role,content,flag,created) VALUES(?,?,'blocked',?,?,?)", room.id, s.id, answer, c.alert, now());
        await publish(`t:${room.id}`, { type: 'alert' });
        return res.json({ blocked: true, category: c.alert });
      }
    }
    // Two tries, except when the second one could only be right.
    const before = old?.tries || 0, last = before >= 1 || it.options?.length === 2, state = ok ? 'right' : last ? 'wrong' : 'retry';
    const a = await tx(async () => {
      if ((await one('SELECT closed FROM runs WHERE id=? FOR SHARE', r.id))?.closed !== null) return 'closed'; // finished while the AI was reading
      // Nothing is written when this try is already in (a double click) or the tutor has marked it meanwhile, who has the last word.
      return one(`INSERT INTO answers(run_id,student_id,item_id,answer,first,state,tries,feedback,output_id,created) VALUES(?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(run_id,student_id,item_id) DO UPDATE SET answer=excluded.answer,state=excluded.state,tries=excluded.tries,feedback=excluded.feedback,output_id=excluded.output_id,created=excluded.created
          WHERE answers.state='retry' AND answers.tries=? RETURNING *`, r.id, s.id, it.id, answer, state === 'right' ? null : answer, state, before + 1, feedback, output, now(), before);
    });
    if (output && !a?.item_id) await run('DELETE FROM games WHERE id=?', output);
    if (a === 'closed') return fail(res, 403, 'run_closed');
    if (a) await publish(`t:${room.id}`, { type: 'answer', run_id: r.id, student_id: s.id, item_id: it.id, cell: cell(a) });
    res.json(resultFor(it, a || await saved()));
  });
  app.get('/api/play/runs/:id/chat/:item', play, async (req, res) => res.json(await x.turns(req.student.id, `${req.run.id}:${req.params.item}`, 60)));

  // A "build" exercise talks to the same AI helper as a level of an AI course: this is the level it sees (see /api/chat).
  async function buildSpot(req) {
    const r = await one('SELECT * FROM runs WHERE id=?', +req.body.run_id), n = json(r?.items, []).findIndex((i) => i.id === req.body.item_id && i.type === 'build');
    if (!playable(r, req.student) || r.closed || n < 0) return null;
    const it = json(r.items, [])[n];
    return { course: { title: r.title, library_lang: r.lang }, key: `${r.id}:${it.id}`,
      level: { id: null, position: n + 1, title: r.title, task: it.q, ai_guide: '', criteria: it.why, output: it.make, button: req.body.lang === 'en' ? 'Done' : 'Hazırdır' } };
  }
  return { buildSpot, dropStudent };
}
