import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { one, all, run, now, getSetting, setSetting, hashPassword, checkPassword, newToken, newInvite, dayStart, dayRange, newClassCode, purgeOld, migrateLessons, removeStudent, nextId, db } from './db.js';
import { mountTutor, limiter } from './tutor.js';
import { moderate, chat, evaluate, systemPrompt, pickLang, costOf } from './ai.js';
import { buildHistory, cutOpenBlock } from './history.js';
import { LANGS, OUTPUTS, isList, pick, loadBuiltin, sortCourses, validateCourse, summary, matches, flatten, contentHash, languages } from './library.js';
import { loadCenter, summary as centerSummary, quickIds } from './center.js';

const HERE = path.dirname(fileURLToPath(import.meta.url)), PUBLIC = path.join(HERE, '..', 'public');
const STARTER = JSON.parse(fs.readFileSync(path.join(HERE, 'starter-course.json'), 'utf8'));
const BUILTIN_LIBRARY = loadBuiltin(path.join(HERE, 'library')); // ready-made courses shipped with the app
const CENTER = loadCenter(path.join(HERE, 'center')); // the education centre: skill levels with materials and missions
// A live room closes this long after the teacher's dashboard disconnects (closed tab, sleeping laptop).
const GRACE = +process.env.SESSION_GRACE_MS || 15 * 60000;
const SUBMIT_COOLDOWN = +process.env.SUBMIT_COOLDOWN_MS || 15000; // between two "check my work" presses

const app = express();
// Who may tell us the visitor's address and protocol: Caddy on the same host by default; on a hosting platform the number of proxies in front (TRUST_PROXY=1).
app.set('trust proxy', /^\d+$/.test(process.env.TRUST_PROXY || '') ? +process.env.TRUST_PROXY : process.env.TRUST_PROXY || 'loopback');
app.disable('x-powered-by');
app.use(express.json({ limit: '300kb' }));
app.use((req, _res, next) => { req.body ??= {}; next(); }); // a request without a body reads like an empty one
// The tutor's app, the child's page, the parent's page and a lesson shared between tutors. Links in chats show a preview, which needs a full address.
const withOrigin = (file) => (req, res) => res.type('html').send(fs.readFileSync(path.join(PUBLIC, file), 'utf8').replaceAll('__ORIGIN__', origin(req)));
app.get('/', withOrigin('index.html'));
for (const [url, file] of [['/app', 'tutor.html'], ['/play', 'play.html'], ['/login', 'login.html'], ['/privacy', 'privacy.html'], ['/r/:token', 'report.html'], ['/l/:token', 'shared.html']]) app.get(url, withOrigin(file));
app.use(express.static(PUBLIC, { index: false }));
// "/" is the public home page (public/index.html, served by express.static); joining and logging in live at /join.
const page = (res, file) => res.sendFile(path.join(PUBLIC, file));
app.get(['/join', '/join/:token'], withOrigin('join.html'));
// The education centre: /center is the hub, /center/<level> one level (missions, materials, AI courses), /center/<level>/mission/<id> the mission player.
app.get('/center', (_req, res) => page(res, 'center.html'));
app.get('/center/:level', (req, res) => (CENTER.some((l) => l.id === req.params.level) ? page(res, 'center-level.html') : res.redirect('/center')));
app.get('/center/:level/mission/:mission', (req, res) => (CENTER.find((l) => l.id === req.params.level)?.missions.some((m) => m.id === req.params.mission)
  ? page(res, 'center-mission.html') : res.redirect('/center')));

// ---------- helpers ----------
const origin = (req) => process.env.PUBLIC_URL?.replace(/\/+$/, '') || `${req.protocol}://${req.get('host')}`;
const fail = (res, status, error) => res.status(status).json({ error });

// Channels: "t:<class>" teacher dashboard, "s:<class>" all students of a room, "u:<student>" one student.
const subs = new Map(); // channel -> Set<res>
const openStream = (res) => res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' }).flushHeaders();
const keepAlive = (res) => setInterval(() => !res.writableEnded && res.write(': ping\n\n'), 25000);
const frame = (ev) => `data: ${JSON.stringify(ev)}\n\n`;
function subscribe(req, res, channels, onClose) {
  openStream(res);
  res.write(': ok\n\n');
  for (const c of channels) { if (!subs.has(c)) subs.set(c, new Set()); subs.get(c).add(res); }
  const ping = keepAlive(res);
  req.on('close', () => { clearInterval(ping); channels.forEach((c) => subs.get(c)?.delete(res)); onClose?.(); });
}
// A hung-up stream stays in its other channels until its 'close' event fires, so skip ended ones.
const publish = (channel, ev) => subs.get(channel)?.forEach((r) => !r.writableEnded && r.write(frame(ev)));
const hangUp = (channel) => subs.get(channel)?.forEach((r) => r.end());

// Presence: open dashboard tabs per room and open student tabs per student.
const teacherConns = new Map(), studentConns = new Map(), graceTimers = new Map();
const bump = (m, k, d) => { const n = (m.get(k) || 0) + d; n > 0 ? m.set(k, n) : m.delete(k); return n; };
const selfPaced = (room) => room?.mode === 'self' && room.kind !== 'meeting';
const stopGrace = (classId) => { clearTimeout(graceTimers.get(classId)); graceTimers.delete(classId); };
function armGrace(classId) {
  clearTimeout(graceTimers.get(classId));
  if (selfPaced(one('SELECT mode,kind FROM classes WHERE id=?', classId))) return; // a self-paced room stays open while the teacher is away
  graceTimers.set(classId, setTimeout(() => {
    graceTimers.delete(classId);
    if (!teacherConns.get(classId) && one('SELECT live FROM classes WHERE id=?', classId)?.live) closeRoom(classId);
  }, GRACE).unref());
}
// Ending a session logs every student out; accounts and progress stay for the next session.
function closeRoom(classId) {
  run('UPDATE classes SET live=0 WHERE id=?', classId);
  for (const { id } of all('SELECT id FROM students WHERE class_id=?', classId)) attention.delete(id); // the next session starts fresh
  run("DELETE FROM sessions WHERE kind='student' AND ref IN (SELECT id FROM students WHERE class_id=?)", classId);
  endCall(classId);
  publish(`s:${classId}`, { type: 'closed' }); hangUp(`s:${classId}`);
  publish(`t:${classId}`, { type: 'room' });
}

const cookie = (req, name) => (req.headers.cookie || '').match(new RegExp(`(?:^|; )${name}=([^;]+)`))?.[1];
// Separate cookies so a teacher and a student can use the same browser (e.g. a teacher testing).
const COOKIE = { user: 'pp_user', student: 'pp_student' };
function startSession(res, kind, ref) {
  const token = newToken();
  run('INSERT INTO sessions(token,kind,ref,created) VALUES(?,?,?,?)', token, kind, ref, now());
  res.append('Set-Cookie', `${COOKIE[kind]}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${30 * 86400}${res.req.secure ? '; Secure' : ''}`);
}
function auth(req, _res, next) {
  const u = one("SELECT * FROM sessions WHERE token=? AND kind='user'", cookie(req, COOKIE.user) || '');
  if (u) req.user = one('SELECT id,email,name,role FROM users WHERE id=?', u.ref);
  const s = one("SELECT * FROM sessions WHERE token=? AND kind='student'", cookie(req, COOKIE.student) || '');
  if (s) req.student = one('SELECT * FROM students WHERE id=?', s.ref);
  next();
}
app.use(auth);
const needRole = (...roles) => (req, res, next) => (roles.includes(req.user?.role) ? next() : fail(res, 401, 'auth'));
const needTeacher = needRole('teacher'), needAdmin = needRole('admin'), needStaff = needRole('teacher', 'admin');
const roomOf = (stu) => one('SELECT * FROM classes WHERE id=?', stu.class_id);
const courseOf = (room) => one('SELECT title,library_slug,library_lang FROM courses WHERE id=?', room.course_id);
// A student account only works while the teacher keeps the room's session open.
function needStudent(req, res, next) {
  if (!req.student) return fail(res, 401, 'auth');
  req.room = roomOf(req.student);
  req.room?.live ? next() : fail(res, 401, 'room_closed');
}

// Loads the row a route names into req[key], or answers 404 when it does not belong to this teacher (or this student).
const own = (key, sql, who = 'user') => (req, res, next) => {
  req[key] = one(sql, +req.params.id, req[who].id);
  req[key] ? next() : fail(res, 404, 'not_found');
};
const ownClass = own('cls', 'SELECT * FROM classes WHERE id=? AND teacher_id=?');
const ownCourse = own('course', 'SELECT * FROM courses WHERE id=? AND teacher_id=?');
const spent = () => one('SELECT COALESCE(SUM(cost),0) c FROM usage').c;
// Brakes on the AI bill, in dollars: the admin's total cap, and two daily ones that are always on and let go at midnight: for the whole
// site (DAILY_SPEND_CAP) and for one teacher with all their students (TUTOR_DAILY_CAP), so nobody can use up everybody's day.
const dollars = (v, otherwise) => { const n = parseFloat(String(v ?? '').replace('$', '').replace(',', '.')); return n >= 0 ? n : otherwise; };
const DAILY_CAP = dollars(process.env.DAILY_SPEND_CAP, 5), TUTOR_CAP = dollars(process.env.TUTOR_DAILY_CAP, 2);
const overTutorBudget = (teacherId) => one('SELECT COALESCE(SUM(cost),0) c FROM usage WHERE teacher_id=? AND created>=?', teacherId, dayStart()).c >= TUTOR_CAP;
const overBudget = (teacherId) => {
  const cap = +getSetting('spend_cap', 0);
  return (cap > 0 && spent() >= cap) || one('SELECT COALESCE(SUM(cost),0) c FROM usage WHERE created>=?', dayStart()).c >= DAILY_CAP || (!!teacherId && overTutorBudget(teacherId));
};
// What a request cost is only known when it is over, so the caps alone would let a hundred requests through at once.
// reserve({ key: most }) books a place under every key, or returns null when one is full; call the result to give the places back.
const working = new Map(), AI_AT_ONCE = 60, TUTOR_AT_ONCE = 25;
function reserve(places) {
  const keys = Object.entries(places);
  if (keys.some(([k, most]) => (working.get(k) || 0) >= most)) return null;
  for (const [k] of keys) bump(working, k, 1);
  return () => { for (const [k] of keys) bump(working, k, -1); };
}
const studentPlaces = (stu, room) => ({ ['s' + stu.id]: 1, ['t' + room.teacher_id]: TUTOR_AT_ONCE, all: AI_AT_ONCE });
const tutorPlaces = (user) => ({ ['u' + user.id]: 2, ['t' + user.id]: TUTOR_AT_ONCE, all: AI_AT_ONCE });
const reserved = (places, handler) => async (req, res) => {
  const free = reserve(places(req)); if (!free) return fail(res, 409, 'busy');
  try { await handler(req, res); } finally { free(); }
};
const logUsage = (room, stu, u) => u && run('INSERT INTO usage(class_id,student_id,teacher_id,tokens_in,tokens_out,cost,created) VALUES(?,?,?,?,?,?,?)',
  room.id, stu, room.teacher_id, u.input_tokens, u.output_tokens, costOf(u), now());
// Messages the filter stopped count too: reading them costs the same.
const usedToday = (sid) => one("SELECT COUNT(*) n FROM messages WHERE student_id=? AND role IN ('user','blocked') AND created>=?", sid, dayStart()).n;

// Last complete ```html / ```creation block in an AI reply.
function extractOutput(text, kind) {
  const re = kind === 'game' ? /```html\s*([\s\S]*?)```/g : /```creation\s*([\s\S]*?)```/g;
  return [...text.matchAll(re)].at(-1)?.[1].trim() ?? null;
}

// ---------- courses ----------
const str = (v, max) => String(v ?? '').trim().slice(0, max);
function cleanLevels(levels) {
  if (!isList(levels, 0, 100)) return null;
  const out = levels.map((l) => ({
    id: +l?.id || null, title: str(l?.title, 100), emoji: str(l?.emoji, 8) || '⭐', intro: str(l?.intro, 1000), task: str(l?.task, 2000),
    ai_guide: str(l?.ai_guide, 2000), criteria: str(l?.criteria, 1000), output: OUTPUTS.includes(l?.output) ? l.output : 'game',
  }));
  return out.every((l) => l.title && l.task) ? out : null;
}
// Replace a course's levels with the given list: known ids are updated (keeping student progress), others inserted, missing ones removed.
function saveLevels(courseId, levels) {
  const keep = new Set();
  levels.forEach((l, i) => {
    const vals = [i + 1, l.title, l.emoji, l.intro, l.task, l.ai_guide, l.criteria, l.output];
    if (l.id && one('SELECT 1 FROM levels WHERE id=? AND course_id=?', l.id, courseId)) {
      run('UPDATE levels SET position=?,title=?,emoji=?,intro=?,task=?,ai_guide=?,criteria=?,output=? WHERE id=?', ...vals, l.id); keep.add(l.id);
    } else {
      keep.add(+run('INSERT INTO levels(position,title,emoji,intro,task,ai_guide,criteria,output,course_id,created) VALUES(?,?,?,?,?,?,?,?,?,?)', ...vals, courseId, now()).lastInsertRowid);
    }
  });
  for (const { id } of all('SELECT id FROM levels WHERE course_id=?', courseId)) if (!keep.has(id)) run('DELETE FROM levels WHERE id=?', id);
}
// meta ties a copy to the library course it came from: {slug, lang, hash}.
function createCourse(teacherId, body, meta = {}) {
  const title = str(body.title, 100), levels = cleanLevels(body.levels ?? []);
  if (!title) return { error: 'title' };
  if (!levels) return { error: 'levels' };
  const id = +run('INSERT INTO courses(teacher_id,title,description,library_slug,library_lang,library_hash,created,updated) VALUES(?,?,?,?,?,?,?,?)',
    teacherId, title, str(body.description, 1000), meta.slug ?? null, meta.lang ?? null, meta.hash ?? null, now(), now()).lastInsertRowid;
  saveLevels(id, levels.map((l) => ({ ...l, id: null })));
  return { id };
}
const courseLevels = (courseId) => all('SELECT * FROM levels WHERE course_id=? ORDER BY position', courseId);

app.get('/api/courses', needTeacher, (req, res) => res.json(all(`SELECT c.id,c.title,c.description,c.updated,c.library_slug,c.library_lang,c.edited,
    (SELECT COUNT(*) FROM levels l WHERE l.course_id=c.id) levels, (SELECT COUNT(*) FROM classes r WHERE r.course_id=c.id) rooms
  FROM courses c WHERE c.teacher_id=? ORDER BY c.id DESC`, req.user.id)));
app.post('/api/courses', needTeacher, (req, res) => {
  const r = createCourse(req.user.id, req.body || {});
  r.error ? fail(res, 400, r.error) : res.json(r);
});
app.post('/api/courses/starter', needTeacher, (req, res) => res.json(createCourse(req.user.id, STARTER)));
app.get('/api/courses/:id', needTeacher, ownCourse, (req, res) => res.json({ ...req.course, levels: courseLevels(req.course.id) }));
app.put('/api/courses/:id', needTeacher, ownCourse, (req, res) => {
  const title = str(req.body.title, 100), levels = cleanLevels(req.body.levels);
  if (!title) return fail(res, 400, 'title');
  if (!levels) return fail(res, 400, 'levels');
  run('UPDATE courses SET title=?,description=?,updated=?,edited=1 WHERE id=?', title, str(req.body.description, 1000), now(), req.course.id);
  saveLevels(req.course.id, levels);
  for (const { id } of all('SELECT id FROM classes WHERE course_id=?', req.course.id)) { publish(`s:${id}`, { type: 'state' }); publish(`t:${id}`, { type: 'room' }); }
  res.json({ ok: true });
});
app.delete('/api/courses/:id', needTeacher, ownCourse, (req, res) => {
  if (one('SELECT 1 FROM classes WHERE course_id=?', req.course.id)) return fail(res, 409, 'in_use');
  run('DELETE FROM levels WHERE course_id=?', req.course.id);
  run('DELETE FROM courses WHERE id=?', req.course.id);
  res.json({ ok: true });
});

// ---------- course library ----------
// Built-in courses come from server/library/*.json; the admin can add in-house ones (stored in the database) and hide any of them from teachers.
const hiddenSlugs = () => new Set(all('SELECT slug FROM library_hidden').map((r) => r.slug));
const inhouseCourses = () => all('SELECT data FROM library_courses ORDER BY created, slug').map((r) => JSON.parse(r.data));
const libraryCatalog = () => sortCourses([...BUILTIN_LIBRARY, ...inhouseCourses()]);
const libraryCourse = (slug) => libraryCatalog().find((c) => c.id === slug);
// What this user may see: teachers only the courses the admin left visible; the admin all of them, marked.
function libraryFor(user, slug) {
  const hidden = hiddenSlugs(), list = libraryCatalog().filter((c) => user.role === 'admin' || !hidden.has(c.id));
  return { list, hidden, course: slug ? list.find((c) => c.id === slug) : undefined };
}
const publicCourse = ({ builtin, ...c }) => c; // the library JSON format, without server-side flags
function visibleLibraryCourse(req, res, next) {
  const { course, hidden } = libraryFor(req.user, req.params.id);
  if (!course) return fail(res, 404, 'not_found');
  req.lib = course; req.libHidden = hidden.has(course.id);
  next();
}
// Suggested follow-ups of a library course that teachers can currently see.
function nextAdventures(slug) {
  const c = slug && libraryCourse(slug), hidden = hiddenSlugs();
  return (c?.next || []).map(libraryCourse).filter((n) => n && !hidden.has(n.id)).map((n) => pick(n, 'id', 'emoji', 'title'));
}
// A teacher's own copy of a library course in one language. `fresh` always makes a new one (for editing);
// otherwise an untouched copy of the same content is reused, so opening five rooms does not litter "My courses".
function libraryCopy(userId, c, lang, fresh) {
  const flat = flatten(c, lang), hash = contentHash(flat);
  if (!fresh) {
    const same = one('SELECT id FROM courses WHERE teacher_id=? AND library_slug=? AND library_lang=? AND library_hash=? AND edited=0 ORDER BY id DESC', userId, c.id, lang, hash);
    if (same) return same.id;
  }
  return createCourse(userId, flat, { slug: c.id, lang, hash }).id;
}
const courseLang = (v) => (LANGS.includes(v) ? v : 'az');

app.get('/api/library', needStaff, (req, res) => {
  const { list, hidden } = libraryFor(req.user);
  res.json({ courses: list.filter((c) => matches(c, req.query)).map((c) => summary(c, hidden.has(c.id))) });
});
app.get('/api/library/:id', needStaff, visibleLibraryCourse, (req, res) =>
  res.json({ course: publicCourse(req.lib), languages: languages(req.lib), builtin: !!req.lib.builtin, hidden: req.libHidden, next: nextAdventures(req.lib.id) }));
// "Make my own copy": a new course of the teacher's own to edit. The library course and everybody else's rooms are untouched.
app.post('/api/library/:id/copy', needTeacher, visibleLibraryCourse, (req, res) =>
  res.json({ id: libraryCopy(req.user.id, req.lib, courseLang(req.body?.lang), true) }));
// "Open a room": the whole path in one request.
app.post('/api/library/:id/room', needTeacher, visibleLibraryCourse, (req, res) => {
  const f = roomFields(req.body);
  if (f.error) return fail(res, 400, f.error);
  const courseId = libraryCopy(req.user.id, req.lib, courseLang(req.body.lang), false);
  res.json({ id: insertRoom(req.user.id, f, courseId), course_id: courseId });
});

// ---------- level progress ----------
// Levels unlock in order: everything done is replayable, the first unfinished level is "current", the rest are locked.
function levelMap(stu, courseId) {
  const prog = new Map(all('SELECT * FROM progress WHERE student_id=?', stu.id).map((p) => [p.level_id, p]));
  let current = false;
  return courseLevels(courseId).map((l) => {
    const p = prog.get(l.id);
    let status = p?.status === 'done' ? 'done' : 'locked';
    if (status !== 'done' && !current) { current = true; status = p?.status === 'pending' ? 'pending' : 'current'; }
    return { ...l, status, stars: p?.stars || 0, feedback: p?.feedback || '' };
  });
}
// A chat belongs to a level (its id) or to a "build" exercise of a tutor's lesson (the thread '<run>:<item>').
const chatCol = (key) => (typeof key === 'string' ? 'thread' : 'level_id');
// The newest turns of one chat, oldest first; `where` can narrow them further.
const turns = (sid, key, limit, where = '') =>
  all(`SELECT role,content FROM messages WHERE student_id=? AND ${chatCol(key)}=? AND role IN ('user','assistant')${where} ORDER BY id DESC LIMIT ${limit}`, sid, key).reverse();
// The newest finished game or creation of a chat.
function newestOutput(sid, key, kind) {
  for (const m of all(`SELECT content FROM messages WHERE student_id=? AND ${chatCol(key)}=? AND role='assistant' AND instr(content, ?) ORDER BY id DESC LIMIT 5`, sid, key, '```' + (kind === 'game' ? 'html' : 'creation'))) {
    const out = extractOutput(m.content, kind); if (out) return out;
  }
  return null;
}
const outputTitle = (output, kind) => (kind === 'game' ? output.match(/<title>([^<]*)<\/title>/i)?.[1].trim() || '' : output.split('\n')[0].replace(/[#*]/g, '').trim()).slice(0, 40);
const openLevel = (stu, courseId, levelId) => levelMap(stu, courseId).find((l) => l.id === levelId && l.status !== 'locked');
function setProgress(sid, levelId, status, stars, feedback, outputId) {
  run(`INSERT INTO progress(student_id,level_id,status,stars,feedback,output_id,created) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(student_id,level_id) DO UPDATE SET status=excluded.status,stars=excluded.stars,feedback=excluded.feedback,
      output_id=COALESCE(excluded.output_id,output_id),created=excluded.created`, sid, levelId, status, stars, feedback, outputId ?? null, now());
}

// ---------- education centre ----------
// Open to everyone: the levels, their materials for teachers and the missions children play alone (those are checked in the browser
// and their progress stays in the browser, so nothing about a child is stored here). A level's "AI missions" are library courses,
// played in a room a teacher opens; a visitor sees what such a course is about, never the tutor's hidden guidance.
const centerNav = (l) => (l ? { ...pick(l, 'id', 'emoji', 'title'), quick: quickIds(l) } : null);
function centerCourses(level) {
  const hidden = hiddenSlugs();
  return level.courses.map(libraryCourse).filter((c) => c && !hidden.has(c.id)).map((c) => ({ ...pick(c, 'id', 'emoji', 'title', 'promise', 'age', 'sessions', 'minutes', 'goals'),
    levels: c.levels.map((l) => pick(l, 'emoji', 'output', 'title')) }));
}
// Who is looking: staff (may open rooms), and a student whose room is open right now (may carry on with its AI course).
function centerViewer(req) {
  const room = req.student && roomOf(req.student);
  let student = null;
  if (room?.live && !isMeeting(room)) {
    const map = levelMap(req.student, room.course_id), course = courseOf(room);
    student = { nickname: req.student.nickname, avatar: req.student.avatar, room: room.name, course: course?.title ?? '', slug: course?.library_slug ?? null,
      done: map.filter((l) => l.status === 'done').length, total: map.length, stars: map.reduce((a, l) => a + l.stars, 0) };
  }
  return { role: req.user?.role ?? null, student };
}
app.get('/api/center', (req, res) => res.json({ levels: CENTER.map(centerSummary), viewer: centerViewer(req) }));
app.get('/api/center/:id', (req, res) => {
  const i = CENTER.findIndex((l) => l.id === req.params.id);
  if (i < 0) return fail(res, 404, 'not_found');
  res.json({ level: CENTER[i], courses: centerCourses(CENTER[i]), prev: centerNav(CENTER[i - 1]), next: centerNav(CENTER[i + 1]), viewer: centerViewer(req) });
});

// ---------- auth ----------
// Tries at a password, right or wrong: ten from one place, and more in all, so a stranger guessing cannot lock the teacher out.
const logins = limiter(10, 15 * 60000), loginsInAll = limiter(100, 15 * 60000);
app.post('/api/login', (req, res) => {
  const email = str(req.body.email, 200).toLowerCase();
  if (!logins(`${req.ip} ${email}`) || !loginsInAll(email)) return fail(res, 429, 'too_many');
  const u = one('SELECT * FROM users WHERE email=?', email);
  if (!u || !checkPassword(String(req.body.password || ''), u.pass)) return fail(res, 401, 'bad_login');
  startSession(res, 'user', u.id);
  res.json({ role: u.role });
});
app.post('/api/logout', (req, res) => {
  run('DELETE FROM sessions WHERE token=?', cookie(req, COOKIE.user) || '');
  res.json({ ok: true });
});
app.get('/api/me', (req, res) => (req.user ? res.json(req.user) : fail(res, 401, 'auth')));

// ---------- teacher: rooms ----------
const APPROVAL = ['ai', 'teacher'];
// 'live': a lesson the teacher runs (the room closes when they leave); 'self': self-paced, open day and night until the teacher closes it.
const MODES = ['live', 'self'];
// Room settings shared by "new room" and "open a room from the library"; checked before anything is created.
function roomFields(body) {
  const { name, consent, daily_limit, approval, mode } = body || {};
  if (!String(name || '').trim()) return { error: 'name' };
  if (consent !== true) return { error: 'consent' };
  return { name: String(name).trim().slice(0, 60), daily_limit: Math.max(1, +daily_limit || 30), approval: APPROVAL.includes(approval) ? approval : 'ai',
    mode: MODES.includes(mode) ? mode : 'live' };
}
// A room either plays a course (kind 'course') or is a video meeting only (kind 'meeting': no course, levels or AI chat).
// A self-paced room is open from the moment it is made: the teacher only has to share the link.
function insertRoom(teacherId, f, courseId, kind = 'course') {
  const mode = kind === 'course' ? f.mode : 'live';
  return +run('INSERT INTO classes(id,teacher_id,name,code,consent_at,daily_limit,course_id,invite,approval,kind,mode,live,created) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
    nextId('classes'), teacherId, f.name, newClassCode(), now(), f.daily_limit, courseId, newInvite(), f.approval, kind, mode, mode === 'self' ? 1 : 0, now()).lastInsertRowid;
}
const isMeeting = (room) => room?.kind === 'meeting';
app.post('/api/classes', needTeacher, (req, res) => {
  const f = roomFields(req.body);
  if (f.error) return fail(res, 400, f.error);
  if (req.body.kind === 'meeting') return res.json({ id: insertRoom(req.user.id, f, null, 'meeting') }); // "like Zoom": nothing to prepare
  if (!one('SELECT 1 FROM courses WHERE id=? AND teacher_id=?', +req.body.course_id, req.user.id)) return fail(res, 400, 'course');
  res.json({ id: insertRoom(req.user.id, f, +req.body.course_id) });
});
app.get('/api/classes', needTeacher, (req, res) =>
  res.json(all(`SELECT c.id,c.name,c.code,c.paused,c.live,c.kind,c.mode,co.title course,(SELECT COUNT(*) FROM students s WHERE s.class_id=c.id) students
    FROM classes c LEFT JOIN courses co ON co.id=c.course_id WHERE c.teacher_id=? AND c.kind!='group' ORDER BY c.id DESC`, req.user.id)));

app.get('/api/classes/:id', needTeacher, ownClass, (req, res) => {
  const levels = courseLevels(req.cls.course_id), course = one('SELECT id,title FROM courses WHERE id=?', req.cls.course_id);
  const students = all(`SELECT s.id,s.nickname,s.avatar,s.paused,s.last_seen,
      (SELECT COUNT(*) FROM messages m WHERE m.student_id=s.id AND m.role IN ('user','blocked') AND m.created>=?) used,
      (SELECT COUNT(*) FROM games g WHERE g.student_id=s.id) outputs
    FROM students s WHERE s.class_id=? ORDER BY s.nickname`, dayStart(), req.cls.id).map((s) => {
    const map = levelMap(s, req.cls.course_id), cur = map.find((l) => l.status !== 'done' && l.status !== 'locked');
    return { ...s, online: !!studentConns.get(s.id), ...attentionOf(s.id), level: cur?.id ?? null, done: map.filter((l) => l.status === 'done').length,
      stars: map.reduce((a, l) => a + l.stars, 0), pending: cur?.status === 'pending', progress: map.map((l) => pick(l, 'id', 'status', 'stars')) };
  });
  const pending = all(`SELECT p.student_id,p.level_id,p.stars,p.feedback,p.output_id,p.created,s.nickname,s.avatar,l.title,l.position FROM progress p
    JOIN students s ON s.id=p.student_id JOIN levels l ON l.id=p.level_id WHERE s.class_id=? AND p.status='pending' ORDER BY p.created`, req.cls.id);
  const source = courseOf(req.cls)?.library_slug;
  res.json({ ...req.cls, course, levels, students, pending, next: nextAdventures(source), teacherOnline: !!teacherConns.get(req.cls.id), call: callSummary(req.cls.id),
    digest: selfPaced(req.cls) ? roomDigest(req.cls) : null });
});
// Self-paced rooms: what happened while the teacher was away, since they last pressed "I have seen this" (or since the room was made).
// Every safety alert of that time is listed, because nobody was watching the live feed.
function roomDigest(cls) {
  const since = cls.seen_at || cls.created, n = (sql) => one(sql, cls.id, since).n;
  return { since,
    active: n("SELECT COUNT(DISTINCT student_id) n FROM messages WHERE class_id=? AND created>?"),
    messages: n("SELECT COUNT(*) n FROM messages WHERE class_id=? AND role='user' AND created>?"),
    checked: n('SELECT COUNT(*) n FROM progress p JOIN students s ON s.id=p.student_id WHERE s.class_id=? AND p.created>?'),
    alerts: all(`SELECT m.id,m.flag,m.created,m.content,s.nickname,s.avatar FROM messages m JOIN students s ON s.id=m.student_id
      WHERE m.class_id=? AND m.role='blocked' AND m.created>? ORDER BY m.id DESC LIMIT 30`, cls.id, since) };
}
app.patch('/api/classes/:id', needTeacher, ownClass, (req, res) => {
  const { paused, daily_limit, live, approval, regen_invite, mode, seen } = req.body;
  const set = (col, v) => run(`UPDATE classes SET ${col}=? WHERE id=?`, v, req.cls.id);
  if (MODES.includes(mode) && !isMeeting(req.cls) && mode !== req.cls.mode) {
    set('mode', mode);
    // back to a live lesson with the dashboard closed: the usual countdown starts; to self-paced: any countdown stops
    if (mode === 'live' && req.cls.live && !teacherConns.get(req.cls.id)) armGrace(req.cls.id); else stopGrace(req.cls.id);
  }
  if (seen === true) set('seen_at', now());
  if (paused !== undefined) set('paused', paused ? 1 : 0);
  if (daily_limit !== undefined) set('daily_limit', Math.max(1, +daily_limit || 30));
  if (APPROVAL.includes(approval)) set('approval', approval);
  if (regen_invite) set('invite', newInvite());
  if (live === true) { run('UPDATE classes SET live=1 WHERE id=?', req.cls.id); if (isMeeting(req.cls)) openCall(req.cls.id); } // a meeting is its call
  if (live === false && req.cls.live) closeRoom(req.cls.id);
  publish(`s:${req.cls.id}`, { type: 'state' });
  res.json({ ok: true });
});
const joinUrl = (req, invite) => `${origin(req)}/join/${invite}`;
app.get('/api/classes/:id/qr.svg', needTeacher, ownClass, async (req, res) =>
  res.type('image/svg+xml').send(await QRCode.toString(joinUrl(req, req.cls.invite), { type: 'svg', margin: 1 })));

// ---------- teacher: students, progress, messages, outputs ----------
const ownStudent = own('stu', 'SELECT s.* FROM students s JOIN classes c ON c.id=s.class_id WHERE s.id=? AND c.teacher_id=?');
const PIN_RE = /^\d{4}$/;
app.patch('/api/students/:id', needTeacher, ownStudent, (req, res) => {
  if (req.body.paused !== undefined) run('UPDATE students SET paused=? WHERE id=?', req.body.paused ? 1 : 0, req.stu.id);
  let pin;
  if (req.body.reset_pin) { // shown once to the teacher, who tells the student
    pin = String(crypto.randomInt(10000)).padStart(4, '0');
    run('UPDATE students SET pin=? WHERE id=?', hashPassword(pin), req.stu.id); pinFails.delete(req.stu.id);
  }
  publish(`s:${req.stu.class_id}`, { type: 'state' });
  res.json({ ok: true, pin });
});
app.delete('/api/students/:id', needTeacher, ownStudent, (req, res) => {
  removeStudent(req.stu.id);
  endStudentCall(req.stu.id);
  publish(`u:${req.stu.id}`, { type: 'closed' }); hangUp(`u:${req.stu.id}`);
  res.json({ ok: true });
});
// Teacher overrides: approve or reject a pending level, pass (skip) any level, or reset one so it is played again.
app.post('/api/students/:id/progress', needTeacher, ownStudent, (req, res) => {
  const levelId = +req.body.level_id, room = roomOf(req.stu);
  if (!one('SELECT 1 FROM levels WHERE id=? AND course_id=?', levelId, room.course_id)) return fail(res, 404, 'not_found');
  const p = one('SELECT * FROM progress WHERE student_id=? AND level_id=?', req.stu.id, levelId), note = str(req.body.feedback, 500);
  if (req.body.action === 'pass') setProgress(req.stu.id, levelId, 'done', Math.min(3, Math.max(0, +(req.body.stars ?? p?.stars ?? 1) || 0)), note || p?.feedback || '', null);
  else if (req.body.action === 'reject' || req.body.action === 'reset') run('DELETE FROM progress WHERE student_id=? AND level_id=?', req.stu.id, levelId);
  else return fail(res, 400, 'action');
  publish(`u:${req.stu.id}`, { type: 'progress', level_id: levelId, action: req.body.action, feedback: note });
  publish(`t:${room.id}`, { type: 'room' });
  res.json({ ok: true });
});
// "Student view": the teacher opens the page the student sees, read-only, to find where they got stuck (also after the session).
app.get('/api/students/:id/view', needTeacher, ownStudent, (req, res) =>
  res.json({ ...studentPage(req.stu, roomOf(req.stu)), student_id: req.stu.id, class_id: req.stu.class_id }));
app.get('/api/students/:id/view/levels/:level', needTeacher, ownStudent, (req, res) => {
  const r = studentLevel(req.stu, roomOf(req.stu), +req.params.level);
  r ? res.json(r) : fail(res, 403, 'locked');
});
app.get('/api/students/:id/view/games', needTeacher, ownStudent, (req, res) => res.json(studentGallery(req.stu)));
app.get('/api/classes/:id/messages', needTeacher, ownClass, (req, res) => {
  const where = ['m.class_id=?'], p = [req.cls.id];
  if (req.query.student) { where.push('m.student_id=?'); p.push(+req.query.student); }
  if (req.query.level) { where.push('m.level_id=?'); p.push(+req.query.level); }
  if (req.query.date) { const [a, b] = dayRange(req.query.date); where.push('m.created>=? AND m.created<?'); p.push(a, b); }
  res.json(all(`SELECT m.id,m.student_id,s.nickname,s.avatar,m.role,m.content,m.flag,m.created,m.level_id,l.title level FROM messages m
    JOIN students s ON s.id=m.student_id LEFT JOIN levels l ON l.id=m.level_id
    WHERE ${where.join(' AND ')} ORDER BY m.id DESC LIMIT 400`, ...p).reverse());
});
app.get('/api/classes/:id/events', needTeacher, ownClass, (req, res) => {
  const id = req.cls.id;
  bump(teacherConns, id, 1); stopGrace(id);
  subscribe(req, res, [`t:${id}`], () => { if (!bump(teacherConns, id, -1)) armGrace(id); });
});
app.get('/api/classes/:id/games', needTeacher, ownClass, (req, res) =>
  res.json(all(`SELECT g.id,g.title,g.html,g.kind,g.shared,g.created,g.student_id,g.level_id,s.nickname,s.avatar,l.title level FROM games g
    JOIN students s ON s.id=g.student_id LEFT JOIN levels l ON l.id=g.level_id WHERE g.class_id=? ORDER BY g.id DESC LIMIT 300`, req.cls.id)));
app.post('/api/games/:id/showcase', needTeacher, (req, res) => {
  const g = one('SELECT g.title,g.html,g.kind,s.nickname,g.class_id FROM games g JOIN students s ON s.id=g.student_id JOIN classes c ON c.id=g.class_id WHERE g.id=? AND c.teacher_id=?', +req.params.id, req.user.id);
  if (!g) return fail(res, 404, 'not_found');
  publish(`s:${g.class_id}`, { type: 'showcase', game: pick(g, 'title', 'html', 'kind', 'nickname') });
  res.json({ ok: true });
});

// ---------- student: joining ----------
const AVATARS = ['🦊', '🐼', '🐯', '🦁', '🐸', '🐵', '🦄', '🐙', '🐧', '🐢', '🦉', '🐝', '🚀', '🤖', '👾', '🌟'];
const pinFails = new Map(); // student id -> {n, until}: slows down guessing a 4-digit PIN
const ROOM_MAX = { group: 40 }, OTHER_MAX = 300; // children in one group or room
// A tutor's group has only its link; the short code is for course rooms.
const findRoom = (b) => b.invite ? one('SELECT * FROM classes WHERE invite=?', String(b.invite)) : one("SELECT * FROM classes WHERE code=? AND kind!='group'", String(b.code || '').trim().toUpperCase());
app.get('/api/invite/:token', (req, res) => {
  const c = one('SELECT c.id,c.name,c.live,c.kind,co.title course,u.name teacher FROM classes c LEFT JOIN courses co ON co.id=c.course_id LEFT JOIN users u ON u.id=c.teacher_id WHERE c.invite=?', req.params.token);
  if (!c) return fail(res, 404, 'bad_invite');
  // `me`: this browser is already signed in to a tutor's group as this child, so there is nothing to fill in again
  const me = c.kind === 'group' && req.student?.class_id === c.id ? pick(req.student, 'nickname', 'avatar') : null;
  res.json({ name: c.name, course: c.course, kind: c.kind, live: !!c.live, avatars: AVATARS, teacher: c.kind === 'group' ? c.teacher : undefined, me });
});
app.get('/api/avatars', (_req, res) => res.json(AVATARS));
app.post('/api/join', (req, res) => {
  const cls = findRoom(req.body || {});
  const nick = String(req.body.nickname || '').trim().replace(/\s+/g, ' ').slice(0, 20), pin = String(req.body.pin || '');
  if (!cls) return fail(res, 404, req.body.invite ? 'bad_invite' : 'bad_code');
  if (!cls.live) return fail(res, 403, 'room_closed');
  if (nick.length < 2) return fail(res, 400, 'bad_nick');
  // The invite link is the room's key (the teacher shares it privately and "New link" replaces it), so with the link a nickname is
  // enough. The short class code is easy to guess, so joining by code still needs the PIN.
  const byLink = !!req.body.invite;
  if (!byLink && !PIN_RE.test(pin)) return fail(res, 400, 'bad_pin_format');
  let stu = one('SELECT * FROM students WHERE class_id=? AND nickname=?', cls.id, nick);
  if (!stu && cls.kind === 'group') { // "leo" next week is the same child as "Leo" today
    const key = (n) => n.toLocaleLowerCase('az').replaceAll('ı', 'i');
    stu = all('SELECT * FROM students WHERE class_id=?', cls.id).find((x) => key(x.nickname) === key(nick));
  }
  if (stu && byLink) { // nobody can take over a nickname that is in the lesson right now
    if (studentConns.get(stu.id) && req.student?.id !== stu.id) return fail(res, 409, 'nick_online');
  } else if (stu) { // logging back in to an existing account with the class code
    const f = pinFails.get(stu.id);
    if (f?.until > now()) return fail(res, 429, 'pin_locked');
    const legacy = !stu.pin && req.student?.id === stu.id; // pilot accounts had no PIN: the original browser sets one
    if (!legacy && !(stu.pin && checkPassword(pin, stu.pin))) {
      const n = (f?.n || 0) + 1;
      pinFails.set(stu.id, n >= 5 ? { n: 0, until: now() + 5 * 60000 } : { n, until: 0 });
      return fail(res, stu.pin ? 401 : 409, stu.pin ? 'bad_pin' : 'use_link');
    }
    pinFails.delete(stu.id);
    if (legacy) run('UPDATE students SET pin=? WHERE id=?', hashPassword(pin), stu.id);
  } else {
    if (one('SELECT COUNT(*) n FROM students WHERE class_id=?', cls.id).n >= (ROOM_MAX[cls.kind] ?? OTHER_MAX)) return fail(res, 403, 'group_full');
    const avatar = AVATARS.includes(req.body.avatar) ? req.body.avatar : AVATARS[0];
    const r = run('INSERT INTO students(id,class_id,nickname,pin,avatar,created,last_seen) VALUES(?,?,?,?,?,?,?)', nextId('students'), cls.id, nick, PIN_RE.test(pin) ? hashPassword(pin) : null, avatar, now(), now());
    stu = { id: +r.lastInsertRowid };
  }
  startSession(res, 'student', stu.id);
  publish(`t:${cls.id}`, { type: 'room' });
  res.json({ ok: true, page: cls.kind === 'group' ? '/play' : '/student.html' });
});

// ---------- student: map and levels ----------
function studentState(stu, room) {
  return { used: usedToday(stu.id), limit: room.daily_limit, classPaused: !!room.paused, paused: !!stu.paused, budget: overBudget(room.teacher_id) };
}
// What the student page shows: the map, one level with its chat, the gallery. The teacher's "student view" reads the same data.
function studentPage(stu, room) {
  const levels = levelMap(stu, room.course_id).map((l) => pick(l, 'id', 'position', 'title', 'emoji', 'output', 'status', 'stars'));
  const course = courseOf(room);
  const finished = levels.length > 0 && levels.every((l) => l.status === 'done');
  return { nickname: stu.nickname, avatar: stu.avatar, room: room.name, kind: room.kind, course: course?.title, approval: room.approval, levels,
    next: finished ? nextAdventures(course?.library_slug) : [], call: studentCall(room.id), ...studentState(stu, room) };
}
function studentLevel(stu, room, levelId) {
  const l = openLevel(stu, room.course_id, levelId);
  if (!l) return null;
  return { level: pick(l, 'id', 'position', 'title', 'emoji', 'intro', 'task', 'output', 'status', 'stars', 'feedback'), messages: turns(stu.id, l.id, 60) };
}
const studentGallery = (stu) => all(`SELECT g.id,g.title,g.html,g.kind,g.shared,g.student_id,s.nickname,s.avatar FROM games g JOIN students s ON s.id=g.student_id
  WHERE g.class_id=? AND (g.student_id=? OR g.shared=1) ORDER BY g.id DESC LIMIT 100`, stu.class_id, stu.id);
const saveGame = (classId, sid, levelId, kind, title, html) =>
  +run('INSERT INTO games(id,class_id,student_id,level_id,kind,title,html,created) VALUES(?,?,?,?,?,?,?,?)', nextId('games'), classId, sid, levelId, kind, title, html, now()).lastInsertRowid;
app.get('/api/student/me', needStudent, (req, res) => {
  run('UPDATE students SET last_seen=? WHERE id=?', now(), req.student.id);
  res.json(studentPage(req.student, req.room));
});
app.get('/api/student/levels/:id', needStudent, (req, res) => {
  const r = studentLevel(req.student, req.room, +req.params.id);
  r ? res.json(r) : fail(res, 403, 'locked');
});
app.get('/api/student/events', needStudent, (req, res) => {
  const sid = req.student.id;
  if (bump(studentConns, sid, 1) === 1) publish(`t:${req.room.id}`, { type: 'presence', student_id: sid, online: true });
  subscribe(req, res, [`s:${req.room.id}`, `u:${sid}`], () => {
    if (bump(studentConns, sid, -1)) return;
    setAway(sid, req.room.id, null); // a closed page is "offline", not "away"
    publish(`t:${req.room.id}`, { type: 'presence', student_id: sid, online: false });
  });
});
// Attention: whether the student's PromptPlay page is in front of them. The page reports "tab" (they switched tab or
// minimised the browser), "window" (another window or app is in front) or nothing (back on the page). It is a status for
// the teacher, kept in memory for the current session only, and never blocks the student. Other sites are never seen.
const AWAY = ['tab', 'window'];
const attention = new Map(); // student id -> { away, since, count, total }
function attentionOf(sid) {
  const a = attention.get(sid);
  const current = a?.away ? now() - a.since : 0; // durations, not clock times, so the teacher's clock does not matter
  return { away: a?.away ?? null, away_for: current, away_count: a?.count ?? 0, away_ms: (a?.total ?? 0) + current };
}
function setAway(sid, classId, away) {
  const a = attention.get(sid) ?? { away: null, since: 0, count: 0, total: 0 };
  if (a.away === away) return;
  if (!a.away) { a.count++; a.since = now(); } // switching from "tab" to "window" is the same time away
  else if (!away) a.total += now() - a.since;
  a.away = away; attention.set(sid, a);
  publish(`t:${classId}`, { type: 'attention', student_id: sid, ...attentionOf(sid) });
}
app.post('/api/student/attention', needStudent, (req, res) => {
  const away = req.body.away ?? null;
  if (away !== null && !AWAY.includes(away)) return fail(res, 400, 'away');
  setAway(req.student.id, req.room.id, away);
  res.json({ ok: true });
});
const lastTyping = new Map();
app.post('/api/student/typing', needStudent, (req, res) => {
  if (now() - (lastTyping.get(req.student.id) || 0) > 2500) {
    lastTyping.set(req.student.id, now());
    publish(`t:${req.room.id}`, { type: 'typing', student_id: req.student.id });
  }
  res.json({ ok: true });
});

app.post('/api/chat', needStudent, reserved((req) => studentPlaces(req.student, req.room), async (req, res) => {
  const stu = req.student, room = req.room;
  const text = String(req.body.text || '').trim().slice(0, 1500);
  if (!text) return fail(res, 400, 'empty');
  const st = studentState(stu, room);
  if (st.classPaused || st.paused) return fail(res, 403, 'paused');
  if (st.used >= st.limit) return fail(res, 429, 'limit');
  if (st.budget) return fail(res, 503, 'budget');
  // In a tutor's group the chat belongs to a "build" exercise, which looks like a level to the AI helper.
  const spot = room.kind === 'group' ? tutor.buildSpot(req) : { level: openLevel(stu, room.course_id, +req.body.level_id), course: courseOf(room) };
  if (!spot?.level) return fail(res, 403, 'locked');
  const { level, course, key = level.id } = spot;
  const tch = `t:${room.id}`;
  const save = (role, content, flag) => (one('SELECT 1 FROM students WHERE id=?', stu.id) // removed while the AI was answering: nothing is kept
    ? run('INSERT INTO messages(class_id,student_id,level_id,thread,role,content,flag,created) VALUES(?,?,?,?,?,?,?,?)', room.id, stu.id, level.id, typeof key === 'string' ? key : null, role, content, flag || null, now()).lastInsertRowid : 0);
  const emit = (role, content, flag) => publish(tch, { type: 'message', message: { student_id: stu.id, nickname: stu.nickname, avatar: stu.avatar,
    role, content, flag, created: now(), level_id: level.id, level: level.title } });

  const mod = await moderate(text);
  logUsage(room, stu.id, mod.usage);
  if (!mod.ok) {
    if (mod.category === 'error') return fail(res, 502, 'try_again');
    save('blocked', text, mod.category); emit('blocked', text, mod.category);
    return res.json({ blocked: true, category: mod.category });
  }
  const asked = save('user', text); emit('user', text);

  // Conversation context: the recent turns of this level, with every game or creation but the newest taken out (history.js).
  // When the newest one is older than those turns, it goes into the system prompt so the tutor can still change it.
  const { messages: msgs, hasOutput } = buildHistory(turns(stu.id, key, 16, " AND flag IS NOT 'refused'"));
  const current = !hasOutput && level.output !== 'chat' ? newestOutput(stu.id, key, level.output) : null;

  // The teacher watches the reply arrive live: chunks are batched every 250ms to keep the feed light.
  let pending = '', flushT = null;
  const flush = () => { flushT = null; if (pending) publish(tch, { type: 'delta', student_id: stu.id, level_id: level.id, text: pending }); pending = ''; };
  res.set({ 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' }).flushHeaders();
  try {
    const { text: reply, usage, stop } = await chat(systemPrompt(level, course, req.body.lang, current), msgs, (t) => {
      res.write(t); pending += t; flushT ||= setTimeout(flush, 250);
    }, level.output);
    clearTimeout(flushT); flush();
    logUsage(room, stu.id, usage);
    // A reply that ran out of room stops in the middle of the game file: half a game is no use, so it is dropped and the
    // student is told to ask for something smaller. A reply the model's safeguards declined is not kept at all.
    // The page reads the reason after a NUL at the end of the stream (the same way as "error" below).
    const kept = stop === 'refusal' ? '' : stop === 'max_tokens' ? cutOpenBlock(reply) : reply;
    const mark = stop === 'refusal' ? 'refused' : kept !== reply || !reply.trim() ? 'cut' : '';
    if (kept.trim()) { save('assistant', kept, mark); emit('assistant', kept, mark); } else publish(tch, { type: 'delta_end', student_id: stu.id });
    // A declined question is left out of later requests, or it would be sent again with the next one and decline that too.
    if (mark === 'refused') run("UPDATE messages SET flag='refused' WHERE id=?", asked);
    if (mark) { console.warn(`chat reply ${mark} (student ${stu.id}, level ${level.id})`); res.write('\u0000' + mark); }
    publish(tch, { type: 'usage' });
  } catch (e) {
    clearTimeout(flushT);
    console.error('chat failed:', e.message);
    publish(tch, { type: 'delta_end', student_id: stu.id });
    res.write('\u0000error');
  }
  res.end();
}));

// "Check my work": saves the level's output to the gallery, then the evaluator (or the teacher) decides.
const lastSubmit = new Map();
app.post('/api/levels/:id/submit', needStudent, reserved((req) => studentPlaces(req.student, req.room), async (req, res) => {
  const stu = req.student, room = req.room, st = studentState(stu, room);
  if (st.classPaused || st.paused) return fail(res, 403, 'paused');
  if (st.budget) return fail(res, 503, 'budget');
  const level = openLevel(stu, room.course_id, +req.params.id);
  if (!level) return fail(res, 403, 'locked');
  if (level.status === 'pending') return fail(res, 409, 'pending');
  if (now() - (lastSubmit.get(stu.id) || 0) < SUBMIT_COOLDOWN) return fail(res, 429, 'too_fast');

  const msgs = turns(stu.id, level.id, 30);
  if (!msgs.some((m) => m.role === 'user')) return fail(res, 400, 'no_work');
  let output = null;
  if (level.output !== 'chat') {
    output = msgs.filter((m) => m.role === 'assistant').map((m) => extractOutput(m.content, level.output)).filter(Boolean).pop();
    if (!output) return fail(res, 400, 'no_output');
  }
  lastSubmit.set(stu.id, now());
  const transcript = msgs.map((m) => `${m.role === 'user' ? 'STUDENT' : 'AI'}: ${m.content.replace(/```(html|creation)[\s\S]*?```/g, '[$1 shown on screen]')}`).join('\n').slice(-12000);

  let outputId = null;
  if (output) {
    outputId = saveGame(room.id, stu.id, level.id, level.output, outputTitle(output, level.output) || level.title, output.slice(0, 200000));
  }
  const course = courseOf(room);
  const r = await evaluate(level, transcript, level.output === 'game' ? output?.slice(0, 20000) : output, pickLang(req.body?.lang, course, level));
  logUsage(room, stu.id, r.usage);
  if (r.error) return fail(res, 502, 'try_again');

  let result = { pass: r.pass, stars: r.stars, feedback: r.feedback };
  if (level.status === 'done') { // replaying to improve stars: never lose what was earned
    if (r.pass && r.stars > level.stars) setProgress(stu.id, level.id, 'done', r.stars, r.feedback, outputId);
  } else if (room.approval === 'teacher') {
    setProgress(stu.id, level.id, 'pending', r.stars, r.feedback, outputId); // AI suggestion shown to the teacher
    result = { pending: true };
  } else if (r.pass) setProgress(stu.id, level.id, 'done', r.stars, r.feedback, outputId);
  publish(`t:${room.id}`, { type: 'submit', student_id: stu.id, nickname: stu.nickname, avatar: stu.avatar, level: level.title, pass: r.pass, stars: r.stars, pending: !!result.pending });
  publish(`t:${room.id}`, { type: 'room' });
  res.json(result);
}));

// ---------- student: gallery ----------
const gameOwner = own('game', 'SELECT * FROM games WHERE id=? AND student_id=?', 'student');
const saves = limiter(60, 3600e3); // per student and hour
app.post('/api/games', needStudent, (req, res) => {
  if (req.room.kind === 'group') return fail(res, 404, 'not_found'); // there a game is saved as the answer to its exercise
  const html = String(req.body.html || ''), title = String(req.body.title || '').trim().slice(0, 40) || 'Game';
  const kind = req.body.kind === 'creation' ? 'creation' : 'game';
  if (!html || html.length > 200000) return fail(res, 400, 'bad_game');
  if (!saves(req.student.id)) return fail(res, 429, 'too_many');
  const level = req.body.level_id && openLevel(req.student, req.room.course_id, +req.body.level_id);
  const id = saveGame(req.student.class_id, req.student.id, level?.id ?? null, kind, title, html);
  publish(`t:${req.student.class_id}`, { type: 'usage' }); // teacher gallery refresh
  res.json({ id });
});
app.get('/api/games', needStudent, (req, res) => res.json(studentGallery(req.student)));
app.patch('/api/games/:id', needStudent, gameOwner, (req, res) => {
  run('UPDATE games SET shared=? WHERE id=?', req.body.shared ? 1 : 0, req.game.id);
  res.json({ ok: true });
});
app.delete('/api/games/:id', needStudent, gameOwner, (req, res) => {
  run('DELETE FROM games WHERE id=?', req.game.id);
  res.json({ ok: true });
});

// ---------- video call ----------
// One small group call per room: the teacher and up to CALL_MAX - 1 students. Video goes straight between the browsers
// (WebRTC, everyone connected to everyone); this server only passes the few setup messages between them and knows who is in.
// Being in the call is keeping its event stream open, so closing the tab or losing the connection leaves the call.
// A meeting room is only its call, so it takes more people (MEETING_MAX); the browsers send a smaller picture as it fills up.
const CALL_MAX = Math.min(8, Math.max(2, +process.env.CALL_MAX || 4));
const MEETING_MAX = Math.min(12, Math.max(2, +process.env.MEETING_MAX || 8));
const roomMax = (classId) => (isMeeting(one('SELECT kind FROM classes WHERE id=?', classId)) ? MEETING_MAX : CALL_MAX);
const calls = new Map(); // class id -> { peers: Map<peer id, peer>, removed: Set<owner>, max } while the teacher has the call open
function openCall(classId) {
  if (calls.has(classId)) return;
  calls.set(classId, { peers: new Map(), removed: new Set(), max: roomMax(classId) }); callChanged(classId);
}
const callPeers = new Map(); // peer id -> { id, classId, owner, kind, name, avatar, student_id, mic, cam, screen, res }
const peerInfo = (p) => pick(p, 'id', 'kind', 'name', 'avatar', 'student_id', 'mic', 'cam', 'screen');
function callSummary(classId) {
  const c = calls.get(classId);
  return { open: !!c, max: c?.max ?? roomMax(classId), peers: c ? [...c.peers.values()].map(peerInfo) : [] };
}
// Students see that a call is open and how full it is; the teacher's dashboard sees who is in it.
const studentCall = (classId) => {
  const s = callSummary(classId), students = s.peers.filter((p) => p.kind === 'student').length;
  return { open: s.open, max: s.max, count: s.peers.length, full: students >= s.max - 1 };
};
const toPeer = (p, ev) => !p.res.writableEnded && p.res.write(frame(ev));
function callChanged(classId, students = true) {
  publish(`t:${classId}`, { type: 'call', call: callSummary(classId) });
  if (students) publish(`s:${classId}`, { type: 'call', call: studentCall(classId) });
}
function dropPeer(p, ev) { // ends one person's call stream; their 'close' handler tells the others
  if (ev) toPeer(p, ev);
  if (!p.res.writableEnded) p.res.end();
}
function endCall(classId) {
  const c = calls.get(classId);
  if (!c) return;
  calls.delete(classId);
  for (const p of c.peers.values()) dropPeer(p, { type: 'ended' });
  callChanged(classId);
}
// Relay servers: STUN finds each browser's public address. TURN relays the video for the few home or school networks that
// block direct connections; with TURN_SECRET the credentials are short-lived (the coturn "use-auth-secret" scheme).
// The easiest relay is Cloudflare's TURN service (free up to 1000 GB a month): with CLOUDFLARE_TURN_KEY_ID and
// CLOUDFLARE_TURN_API_TOKEN the server asks it for short-lived credentials, so the API token never reaches a browser.
const urlList = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);
const CF_TURN = process.env.CLOUDFLARE_TURN_KEY_ID && process.env.CLOUDFLARE_TURN_API_TOKEN;
let cfIce = null; // { list, until }: one set of credentials is shared by everyone and renewed every 12 hours
async function cloudflareIce() {
  if (!CF_TURN) return null;
  if (cfIce?.until > now()) return cfIce.list;
  try {
    const api = process.env.CLOUDFLARE_TURN_API || 'https://rtc.live.cloudflare.com';
    const r = await fetch(`${api}/v1/turn/keys/${encodeURIComponent(process.env.CLOUDFLARE_TURN_KEY_ID)}/credentials/generate-ice-servers`, {
      method: 'POST', headers: { Authorization: `Bearer ${process.env.CLOUDFLARE_TURN_API_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: 86400 }), signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    // iceServers is a list (or a single entry in older answers). Browsers refuse port 53, and trying it only slows the call down.
    const list = [].concat((await r.json()).iceServers || [])
      .map((s) => ({ ...s, urls: [].concat(s.urls || []).filter((u) => !/:53(\?|$)/.test(u)) })).filter((s) => s.urls.length);
    if (!list.length) throw new Error('no ICE servers in the answer');
    cfIce = { list, until: now() + 12 * 3600e3 };
  } catch (e) {
    console.warn('Cloudflare TURN:', e.message);
    cfIce = { list: null, until: now() + 60e3 }; // the call still works without the relay; try again in a minute
  }
  return cfIce.list;
}
function iceServers(peerId, relay) {
  const list = [], stun = urlList(process.env.STUN_URLS ?? 'stun:stun.l.google.com:19302'), turn = urlList(process.env.TURN_URLS);
  if (stun.length) list.push({ urls: stun });
  if (relay) list.push(...relay);
  if (turn.length && process.env.TURN_SECRET) {
    const username = `${Math.floor(now() / 1000) + 12 * 3600}:${peerId}`;
    list.push({ urls: turn, username, credential: crypto.createHmac('sha1', process.env.TURN_SECRET).update(username).digest('base64') });
  } else if (turn.length && process.env.TURN_USERNAME) list.push({ urls: turn, username: process.env.TURN_USERNAME, credential: process.env.TURN_CREDENTIAL || '' });
  return list;
}
const hasRelay = (list) => list.some((s) => [].concat(s.urls).some((u) => /^turns?:/.test(u)));
async function joinCall(req, res, classId, who) {
  const relay = await cloudflareIce();
  if (req.socket.destroyed) return; // they left while the relay answered: never add a place nobody holds
  openStream(res);
  const c = calls.get(classId), end = (type) => res.end(frame({ type }));
  if (!c) return end('ended');
  if (c.removed.has(who.owner)) return end('removed');
  for (const p of c.peers.values()) if (p.owner === who.owner) dropPeer(p, { type: 'replaced' }); // the same person in a second tab
  const others = [...c.peers.values()].filter((p) => !p.res.writableEnded);
  // One place is always kept for the teacher, so students cannot fill the call before the teacher is back.
  const students = others.filter((p) => p.kind === 'student').length;
  if (others.length >= c.max || (who.kind === 'student' && students >= c.max - 1)) return end('full');
  const p = { ...who, id: crypto.randomBytes(9).toString('base64url'), classId, mic: false, cam: false, screen: false, res };
  c.peers.set(p.id, p); callPeers.set(p.id, p);
  const ice = iceServers(p.id, relay);
  toPeer(p, { type: 'welcome', id: p.id, max: c.max, peers: others.map(peerInfo), iceServers: ice, relay: hasRelay(ice) });
  for (const o of others) toPeer(o, { type: 'join', peer: peerInfo(p) });
  callChanged(classId);
  const ping = keepAlive(res);
  res.on('close', () => {
    clearInterval(ping); callPeers.delete(p.id);
    if (!c.peers.delete(p.id)) return;
    for (const o of c.peers.values()) toPeer(o, { type: 'leave', id: p.id });
    if (calls.get(classId) === c) callChanged(classId);
  });
}
const endStudentCall = (studentId) => { for (const p of callPeers.values()) if (p.owner === `s:${studentId}`) dropPeer(p, { type: 'removed' }); };

app.post('/api/classes/:id/call', needTeacher, ownClass, (req, res) => {
  const id = req.cls.id;
  if (req.body.open === true) {
    if (!req.cls.live) return fail(res, 403, 'room_closed');
    openCall(id);
  } else if (req.body.open === false) {
    if (isMeeting(req.cls) && req.cls.live) closeRoom(id); // ending a meeting's call ends the meeting
    else endCall(id);
  }
  res.json(callSummary(id));
});
app.get('/api/classes/:id/call/events', needTeacher, ownClass, (req, res) =>
  joinCall(req, res, req.cls.id, { owner: `u:${req.user.id}`, kind: 'teacher', name: req.user.name || 'Teacher', avatar: '🧑‍🏫', student_id: null }));
app.get('/api/student/call/events', needStudent, (req, res) =>
  joinCall(req, res, req.room.id, { owner: `s:${req.student.id}`, kind: 'student', name: req.student.nickname, avatar: req.student.avatar, student_id: req.student.id }));
// The teacher can ask anyone to mute, or take a student out of the call (they cannot come back until the next call).
app.post('/api/classes/:id/call/peers/:peer', needTeacher, ownClass, (req, res) => {
  const p = callPeers.get(req.params.peer);
  if (!p || p.classId !== req.cls.id) return fail(res, 404, 'not_in_call');
  if (req.body.action === 'mute') toPeer(p, { type: 'mute' });
  else if (req.body.action === 'remove' && p.kind === 'student') { calls.get(p.classId)?.removed.add(p.owner); dropPeer(p, { type: 'removed' }); }
  else return fail(res, 400, 'action');
  res.json({ ok: true });
});
// Only the browser that holds a place in the call can speak for it.
function ownPeer(req, res, next) {
  const p = callPeers.get(String(req.body?.peer || ''));
  const owner = p && (p.kind === 'teacher' ? req.user && `u:${req.user.id}` : req.student && `s:${req.student.id}`);
  if (!p || owner !== p.owner || p.res.writableEnded) return fail(res, 404, 'not_in_call');
  req.peer = p; next();
}
// Connection setup (offer, answer, network candidates) for one other person in the same call, passed on unread.
app.post('/api/call/signal', ownPeer, (req, res) => {
  const to = callPeers.get(String(req.body.to || '')), data = req.body.data;
  if (!to || to.classId !== req.peer.classId || to === req.peer) return fail(res, 404, 'not_in_call');
  if (!data || typeof data !== 'object' || JSON.stringify(data).length > 60000) return fail(res, 400, 'bad_signal');
  toPeer(to, { type: 'signal', from: req.peer.id, data });
  res.json({ ok: true });
});
// Microphone, camera and screen sharing on or off, shown on everyone's tiles and on the dashboard.
app.post('/api/call/state', ownPeer, (req, res) => {
  const p = req.peer;
  for (const k of ['mic', 'cam', 'screen']) if (typeof req.body[k] === 'boolean') p[k] = req.body[k];
  for (const o of calls.get(p.classId)?.peers.values() ?? []) if (o !== p) toPeer(o, { type: 'peer', peer: peerInfo(p) });
  callChanged(p.classId, false);
  res.json({ ok: true });
});

// ---------- the tutor side (tutor.js) ----------
const tutor = mountTutor(app, { fail, needTeacher, needStudent, own, publish, startSession, overBudget, overTutorBudget, reserve, reserved, studentPlaces, tutorPlaces, costOf, origin, pick, studentConns, attentionOf, callSummary, studentCall, endCall, endStudentCall, hangUp, saveGame, turns,
  lastOutput(sid, key, kind) { const html = newestOutput(sid, key, kind)?.slice(0, 200000); return html ? { html, title: outputTitle(html, kind) } : null; } });

// ---------- admin ----------
// Who the tutors are and whether they really use it: children who joined, lessons played, notes that parents opened, the last lesson.
app.get('/api/admin/teachers', needAdmin, (_req, res) => res.json(all(`SELECT u.id,u.email,u.name,u.created,
    (SELECT COUNT(*) FROM students s JOIN classes c ON c.id=s.class_id WHERE c.teacher_id=u.id AND c.kind='group') children,
    (SELECT COUNT(*) FROM runs r JOIN classes c ON c.id=r.class_id WHERE c.teacher_id=u.id AND r.kind='live' AND EXISTS (SELECT 1 FROM answers a WHERE a.run_id=r.id)) lessons,
    (SELECT COUNT(*) FROM reports p JOIN runs r ON r.id=p.run_id JOIN classes c ON c.id=r.class_id WHERE c.teacher_id=u.id) notes,
    (SELECT COUNT(*) FROM reports p JOIN runs r ON r.id=p.run_id JOIN classes c ON c.id=r.class_id WHERE c.teacher_id=u.id AND p.opened>0) opened,
    (SELECT MAX(r.created) FROM runs r JOIN classes c ON c.id=r.class_id WHERE c.teacher_id=u.id) last,
    (SELECT COALESCE(SUM(cost),0) FROM usage x WHERE x.teacher_id=u.id OR x.user_id=u.id OR x.class_id IN (SELECT id FROM classes WHERE teacher_id=u.id)) cost
  FROM users u WHERE u.role='teacher' ORDER BY u.id`)));
// A forgotten password: the admin gets a new one to pass on, and the old sign-ins end.
app.post('/api/admin/teachers/:id/password', needAdmin, (req, res) => {
  const u = one("SELECT id FROM users WHERE id=? AND role='teacher'", +req.params.id), password = newToken().slice(0, 10);
  if (!u) return fail(res, 404, 'not_found');
  run('UPDATE users SET pass=? WHERE id=?', hashPassword(password), u.id);
  run("DELETE FROM sessions WHERE kind='user' AND ref=?", u.id);
  res.json({ password });
});
app.post('/api/admin/teachers', needAdmin, (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase(), name = String(req.body.name || '').trim(), pw = String(req.body.password || '');
  if (!email.includes('@') || !name || pw.length < 6) return fail(res, 400, 'invalid');
  if (one('SELECT 1 FROM users WHERE email=?', email)) return fail(res, 409, 'exists');
  run("INSERT INTO users(email,name,pass,role,created) VALUES(?,?,?, 'teacher',?)", email, name, hashPassword(pw), now());
  res.json({ ok: true });
});
app.get('/api/admin/usage', needAdmin, (_req, res) => {
  const classes = all(`SELECT c.id,c.name,u.name teacher,
      COALESCE((SELECT SUM(cost) FROM usage x WHERE x.class_id=c.id),0) cost,
      COALESCE((SELECT SUM(tokens_in+tokens_out) FROM usage x WHERE x.class_id=c.id),0) tokens,
      (SELECT COUNT(*) FROM students s WHERE s.class_id=c.id) students
    FROM classes c JOIN users u ON u.id=c.teacher_id ORDER BY cost DESC`);
  const teachers = Object.values(classes.reduce((a, c) => {
    const t = (a[c.teacher] ||= { teacher: c.teacher, classes: 0, cost: 0, tokens: 0 });
    t.classes++; t.cost += c.cost; t.tokens += c.tokens; return a;
  }, {}));
  res.json({ total: spent(), cap: +getSetting('spend_cap', 0), retention_days: +getSetting('retention_days', 30), classes, teachers });
});
// Course library controls: which courses teachers see, and the admin's own in-house courses (same JSON format as the built-in ones).
app.put('/api/admin/library/:id/visibility', needAdmin, (req, res) => {
  if (!libraryCourse(req.params.id)) return fail(res, 404, 'not_found');
  if (req.body.visible === false) run('INSERT OR IGNORE INTO library_hidden(slug) VALUES(?)', req.params.id);
  else run('DELETE FROM library_hidden WHERE slug=?', req.params.id);
  res.json({ ok: true });
});
app.post('/api/admin/library', needAdmin, (req, res) => {
  const r = validateCourse(req.body);
  if (r.error) return fail(res, 400, r.error);
  if (BUILTIN_LIBRARY.some((c) => c.id === r.course.id)) return fail(res, 409, 'exists'); // built-in courses cannot be replaced
  run('INSERT INTO library_courses(slug,data,created) VALUES(?,?,?) ON CONFLICT(slug) DO UPDATE SET data=excluded.data', r.course.id, JSON.stringify(r.course), now());
  res.json({ id: r.course.id });
});
app.delete('/api/admin/library/:id', needAdmin, (req, res) => {
  if (BUILTIN_LIBRARY.some((c) => c.id === req.params.id)) return fail(res, 403, 'builtin');
  if (!one('SELECT 1 FROM library_courses WHERE slug=?', req.params.id)) return fail(res, 404, 'not_found');
  run('DELETE FROM library_courses WHERE slug=?', req.params.id);
  run('DELETE FROM library_hidden WHERE slug=?', req.params.id);
  res.json({ ok: true });
});

app.put('/api/admin/settings', needAdmin, (req, res) => {
  if (req.body.spend_cap !== undefined) setSetting('spend_cap', Math.max(0, +req.body.spend_cap || 0));
  if (req.body.retention_days !== undefined) setSetting('retention_days', Math.max(1, Math.floor(+req.body.retention_days) || 30));
  res.json({ ok: true });
});

// A copy of the whole database, complete even while lessons are running (copying the file itself would miss the newest data).
app.get('/api/admin/backup', needAdmin, (_req, res) => {
  const file = path.join(os.tmpdir(), `promptplay-${newToken()}.db`);
  run('VACUUM INTO ?', file);
  res.download(file, `promptplay-${new Date().toISOString().slice(0, 10)}.db`, () => fs.rm(file, { force: true }, () => {}));
});

// Whatever went wrong, the page gets a short answer and the details stay in the server's log.
app.use((err, _req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status >= 400 && err.status < 500 ? err.status : 500;
  if (status === 500) console.error(err);
  fail(res, status, status === 500 ? 'try_again' : 'invalid');
});

// ---------- startup ----------
if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
  const email = process.env.ADMIN_EMAIL.trim().toLowerCase(), old = one('SELECT id,role FROM users WHERE email=?', email);
  if (old && old.role !== 'admin') run("DELETE FROM sessions WHERE kind='user' AND ref=?", old.id); // whoever signed up with this address before does not become the admin
  if (old) run('UPDATE users SET pass=?, role=? WHERE email=?', hashPassword(process.env.ADMIN_PASSWORD), 'admin', email);
  else run("INSERT INTO users(email,name,pass,role,created) VALUES(?, 'Admin', ?, 'admin', ?)", email, hashPassword(process.env.ADMIN_PASSWORD), now());
} else if (!one("SELECT 1 FROM users WHERE role='admin'")) console.warn('No admin yet: set ADMIN_EMAIL and ADMIN_PASSWORD.');
if (!process.env.ANTHROPIC_API_KEY) console.warn('ANTHROPIC_API_KEY is not set: ready-made and own lessons work, everything the AI writes or checks does not.');
migrateLessons();
for (const c of all('SELECT id,kind FROM classes WHERE live=1')) { armGrace(c.id); if (isMeeting(c)) openCall(c.id); } // after a restart, give teachers time to reconnect
purgeOld();
setInterval(purgeOld, 3600000).unref();
const port = +process.env.PORT || 3000;
app.listen(port, () => console.log(`PromptPlay on http://localhost:${port}`));
process.on('SIGTERM', () => { db.close(); process.exit(0); }); // a hosting platform stopping the app: open live streams would hold it back
