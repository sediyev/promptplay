import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';

export const db = new DatabaseSync(process.env.DB_PATH || 'promptplay.db');
export const one = (sql, ...p) => db.prepare(sql).get(...p);
export const all = (sql, ...p) => db.prepare(sql).all(...p);
export const run = (sql, ...p) => db.prepare(sql).run(...p);
db.exec(`
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, email TEXT UNIQUE, name TEXT, pass TEXT, role TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, kind TEXT, ref INTEGER, created INTEGER);
CREATE TABLE IF NOT EXISTS classes (id INTEGER PRIMARY KEY, teacher_id INTEGER, name TEXT, code TEXT UNIQUE, consent_at INTEGER,
  daily_limit INTEGER DEFAULT 30, paused INTEGER DEFAULT 0, active_lesson INTEGER, created INTEGER);
CREATE TABLE IF NOT EXISTS lessons (id INTEGER PRIMARY KEY, class_id INTEGER, title TEXT, goal TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS students (id INTEGER PRIMARY KEY, class_id INTEGER, nickname TEXT, paused INTEGER DEFAULT 0, created INTEGER, last_seen INTEGER,
  UNIQUE(class_id, nickname));
CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY, class_id INTEGER, student_id INTEGER, lesson_id INTEGER,
  role TEXT, content TEXT, flag TEXT, created INTEGER);
CREATE INDEX IF NOT EXISTS msg_student ON messages(student_id, created);
CREATE INDEX IF NOT EXISTS msg_class ON messages(class_id, created);
CREATE TABLE IF NOT EXISTS games (id INTEGER PRIMARY KEY, class_id INTEGER, student_id INTEGER, title TEXT, html TEXT, shared INTEGER DEFAULT 0, created INTEGER);
CREATE TABLE IF NOT EXISTS usage (id INTEGER PRIMARY KEY, class_id INTEGER, student_id INTEGER, tokens_in INTEGER, tokens_out INTEGER, cost REAL, created INTEGER);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS courses (id INTEGER PRIMARY KEY, teacher_id INTEGER, title TEXT, description TEXT, created INTEGER, updated INTEGER);
CREATE TABLE IF NOT EXISTS levels (id INTEGER PRIMARY KEY, course_id INTEGER, position INTEGER, title TEXT, emoji TEXT, intro TEXT, task TEXT,
  ai_guide TEXT, criteria TEXT, output TEXT DEFAULT 'game', created INTEGER);
CREATE INDEX IF NOT EXISTS level_course ON levels(course_id, position);
CREATE TABLE IF NOT EXISTS progress (student_id INTEGER, level_id INTEGER, status TEXT, stars INTEGER DEFAULT 0, feedback TEXT, output_id INTEGER, created INTEGER,
  PRIMARY KEY(student_id, level_id));
CREATE TABLE IF NOT EXISTS library_courses (slug TEXT PRIMARY KEY, data TEXT NOT NULL, created INTEGER);
CREATE TABLE IF NOT EXISTS library_hidden (slug TEXT PRIMARY KEY);
-- The tutor side (server/tutor.js). A group is a row in classes with kind 'group'.
CREATE TABLE IF NOT EXISTS tutor_lessons (id INTEGER PRIMARY KEY, teacher_id INTEGER, title TEXT, passage TEXT DEFAULT '', items TEXT, lang TEXT, source TEXT, share TEXT UNIQUE, created INTEGER, updated INTEGER);
CREATE TABLE IF NOT EXISTS runs (id INTEGER PRIMARY KEY, class_id INTEGER, lesson_id INTEGER, title TEXT, passage TEXT DEFAULT '', items TEXT, lang TEXT,
  kind TEXT, student_id INTEGER, from_run INTEGER, created INTEGER, closed INTEGER);
CREATE INDEX IF NOT EXISTS run_class ON runs(class_id, id);
CREATE TABLE IF NOT EXISTS answers (run_id INTEGER, student_id INTEGER, item_id TEXT, answer TEXT, first TEXT, state TEXT, tries INTEGER DEFAULT 0, feedback TEXT DEFAULT '',
  output_id INTEGER, by_teacher INTEGER DEFAULT 0, created INTEGER, PRIMARY KEY(run_id, student_id, item_id));
CREATE TABLE IF NOT EXISTS reports (id INTEGER PRIMARY KEY, run_id INTEGER, student_id INTEGER, token TEXT UNIQUE, note TEXT, weak TEXT, homework TEXT, homework_run INTEGER,
  lang TEXT, opened INTEGER DEFAULT 0, sent INTEGER DEFAULT 0, created INTEGER, UNIQUE(run_id, student_id));
CREATE INDEX IF NOT EXISTS usage_day ON usage(created);
`);

// ---------- migrations (columns added after the pilot) ----------
function addCol(table, col, def) {
  if (!all(`PRAGMA table_info(${table})`).some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}
addCol('classes', 'course_id', 'INTEGER');
addCol('classes', 'invite', 'TEXT');
addCol('classes', 'live', 'INTEGER DEFAULT 0');
addCol('classes', 'approval', "TEXT DEFAULT 'ai'"); // 'ai': the evaluator unlocks levels; 'teacher': the teacher approves each one
addCol('classes', 'kind', "TEXT DEFAULT 'course'"); // 'course': a room that plays a course; 'meeting': a video meeting only, with no course
// 'live': students are in only while the teacher runs a session; 'self': a self-paced room that stays open until the teacher closes it.
addCol('classes', 'mode', "TEXT DEFAULT 'live'");
addCol('classes', 'seen_at', 'INTEGER'); // when the teacher last marked a self-paced room's digest as read
addCol('classes', 'note', 'TEXT'); // a tutor's group: age and level, in the tutor's words
addCol('students', 'pin', 'TEXT');
addCol('students', 'avatar', "TEXT DEFAULT '🙂'");
addCol('messages', 'level_id', 'INTEGER');
addCol('messages', 'thread', 'TEXT'); // '<run>:<item>' for a "build" exercise of a tutor's lesson, which has no level
addCol('usage', 'user_id', 'INTEGER'); // the teacher whose request it was, when no student is involved
addCol('usage', 'teacher_id', 'INTEGER'); // whose budget it came out of; stays when the class is deleted
addCol('games', 'level_id', 'INTEGER');
addCol('games', 'kind', "TEXT DEFAULT 'game'"); // 'game' (html) or 'creation' (text card); content lives in games.html
// A teacher's course made from the course library remembers where it came from (for "pristine copy" reuse and the "next adventure" hint).
addCol('courses', 'library_slug', 'TEXT');
addCol('courses', 'library_lang', 'TEXT');
addCol('courses', 'library_hash', 'TEXT'); // hash of the library content the copy was made from
addCol('courses', 'edited', 'INTEGER DEFAULT 0'); // 1 once the teacher changed the copy
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS class_invite ON classes(invite)');

export const now = () => Date.now();
export const getSetting = (k, d) => one('SELECT value FROM settings WHERE key=?', k)?.value ?? d;
export const setSetting = (k, v) => run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', k, String(v));

// The id for a new row. SQLite gives the id of a deleted newest row to the next one, but an open page, an AI answer on its way or a
// saved link may still hold the old id and would then point at somebody else's child, group or game. These ids are never used twice.
export function nextId(table) {
  const key = 'last_id_' + table, id = Math.max(+getSetting(key, 0), one(`SELECT COALESCE(MAX(id),0) m FROM ${table}`).m) + 1;
  setSetting(key, id);
  return id;
}

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${crypto.scryptSync(pw, salt, 32).toString('hex')}`;
}
export function checkPassword(pw, stored) {
  const [salt, hash] = String(stored).split(':');
  if (!salt || !hash) return false;
  const h = crypto.scryptSync(pw, salt, 32);
  return crypto.timingSafeEqual(h, Buffer.from(hash, 'hex'));
}
export const newToken = () => crypto.randomBytes(24).toString('hex');
export const newInvite = () => crypto.randomBytes(9).toString('base64url');

// Baku is UTC+4 with no DST; "today" for daily limits and history filters is a Baku day.
const DAY = 86400000, BAKU = 4 * 3600000;
export const dayStart = (t = now()) => Math.floor((t + BAKU) / DAY) * DAY - BAKU;
export const dayRange = (iso) => { const s = Date.parse(iso + 'T00:00:00Z') - BAKU; return [s, s + DAY]; };

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function newClassCode() {
  for (;;) {
    const code = Array.from({ length: 5 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join('');
    if (!one('SELECT 1 FROM classes WHERE code=?', code)) return code;
  }
}

export const GROUP_DAYS = 180;
// Everything stored about one child.
export function removeStudent(id) {
  run("DELETE FROM sessions WHERE kind='student' AND ref=?", id);
  for (const table of ['progress', 'answers', 'reports', 'messages', 'games']) run(`DELETE FROM ${table} WHERE student_id=?`, id);
  run('DELETE FROM runs WHERE student_id=?', id);
  run('DELETE FROM students WHERE id=?', id);
}
export function purgeOld() {
  const cutoff = now() - +getSetting('retention_days', 30) * DAY;
  run('DELETE FROM messages WHERE created<?', cutoff);
  run("DELETE FROM games WHERE created<? AND class_id NOT IN (SELECT id FROM classes WHERE kind='group')", cutoff);
  run("DELETE FROM students WHERE last_seen<? AND class_id NOT IN (SELECT id FROM classes WHERE kind='group')", cutoff);
  // A tutor needs to see how a child is doing over a term, so results in a group stay until the child has been away for half a year.
  for (const { id } of all("SELECT s.id FROM students s JOIN classes c ON c.id=s.class_id WHERE c.kind='group' AND s.last_seen<?", now() - GROUP_DAYS * DAY)) removeStudent(id);
  run("DELETE FROM sessions WHERE kind='student' AND ref NOT IN (SELECT id FROM students)");
  run('DELETE FROM progress WHERE student_id NOT IN (SELECT id FROM students)');
}

// Pilot classes had a flat list of lessons; turn each class's lessons into a course of levels so nothing is lost.
export function migrateLessons() {
  for (const c of all("SELECT * FROM classes WHERE course_id IS NULL AND kind='course'")) { // meeting rooms have no course on purpose
    const lessons = all('SELECT * FROM lessons WHERE class_id=? ORDER BY id', c.id);
    const course = run('INSERT INTO courses(teacher_id,title,description,created,updated) VALUES(?,?,?,?,?)',
      c.teacher_id, `${c.name} lessons`, 'Converted from the lessons of this class.', now(), now()).lastInsertRowid;
    lessons.forEach((l, i) => {
      const lv = run("INSERT INTO levels(course_id,position,title,emoji,intro,task,ai_guide,criteria,output,created) VALUES(?,?,?,?,?,?,?,?,'game',?)",
        course, i + 1, l.title, '🎮', '', l.goal, '', 'The student made a real attempt at the goal.', now()).lastInsertRowid;
      run('UPDATE messages SET level_id=? WHERE lesson_id=?', lv, l.id);
    });
    run('UPDATE classes SET course_id=? WHERE id=?', course, c.id);
  }
  for (const c of all('SELECT id FROM classes WHERE invite IS NULL')) run('UPDATE classes SET invite=? WHERE id=?', newInvite(), c.id);
}
