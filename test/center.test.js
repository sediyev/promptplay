// Education centre: content rules for every shipped level (static), then the public pages and API and the self-paced rooms
// end to end (spawned server, fake Anthropic API).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCenter, validateLevel, lintLevel, summary, quickIds, MATERIAL_TYPES, QUICK_KINDS } from '../server/center.js';
import { loadBuiltin } from '../server/library.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), DIR = path.join(ROOT, 'server', 'center');
const levels = loadCenter(DIR), courses = loadBuiltin(path.join(ROOT, 'server', 'library'));
const raw = (id) => JSON.parse(fs.readFileSync(path.join(DIR, id + '.json'), 'utf8'));

test('the four levels ship in order, each with its own materials, missions and AI courses', () => {
  assert.deepEqual(levels.map((l) => l.id), ['explorer', 'builder', 'investigator', 'master']);
  assert.deepEqual(levels.map((l) => l.order), [1, 2, 3, 4]);
  for (const l of levels) {
    assert.ok(l.title.az && l.title.en && l.tagline.az && l.description.en, l.id);
    assert.deepEqual([...new Set(l.materials.map((m) => m.type))].sort(), [...MATERIAL_TYPES].sort(), `${l.id}: one material of every type`);
    assert.ok(l.missions.filter((m) => m.type === 'quick').every((m) => QUICK_KINDS.includes(m.kind)), l.id);
    assert.ok(l.courses.length >= 1, `${l.id} has an AI course`);
  }
  // no material or mission is shared between levels, and every library course belongs to exactly one level
  const all = (f) => levels.flatMap((l) => f(l));
  assert.equal(new Set(all((l) => l.courses)).size, all((l) => l.courses).length, 'a course is not in two levels');
  assert.deepEqual(all((l) => l.courses).sort(), courses.map((c) => c.id).sort(), 'every library course has a level');
});

test('content rules: both languages, no "yarat", no dash punctuation, no links, fair quizzes, enough of everything', () => {
  for (const l of levels) assert.deepEqual(lintLevel(l, courses.map((c) => c.id)), [], l.id);
  // the rules really bite
  const bad = (patch) => lintLevel({ ...levels[0], ...patch }, courses.map((c) => c.id)).join('\n');
  assert.match(bad({ tagline: { az: 'Oyun yarat və öyrən', en: 'Make a game' } }), /yarat/);
  assert.match(bad({ tagline: { az: 'Öyrən — sına', en: 'Learn — try' } }), /dash/);
  assert.match(bad({ tagline: { az: 'Öyrən - sına', en: 'Learn - try' } }), /punctuation/);
  assert.match(bad({ tagline: { az: 'Bax: www.example.com saytına', en: 'See www.example.com' } }), /link/);
  assert.match(bad({ description: { az: 'This sentence is long enough and is not Azerbaijani at all', en: 'x' } }), /does not look Azerbaijani/);
  assert.match(bad({ courses: ['nope-course'] }), /not in the course library/);
  assert.match(bad({ materials: levels[0].materials.filter((m) => m.type !== 'worksheet') }), /worksheet/);
});

test('missions can be checked by the page: one right answer everywhere', () => {
  for (const l of levels) for (const m of l.missions) {
    const at = `${l.id}/${m.id}`;
    if (m.kind === 'choice') for (const q of m.questions) {
      assert.ok(q.answer >= 0 && q.answer < q.options.length, at);
      for (const lang of ['az', 'en']) assert.equal(new Set(q.options.map((o) => o[lang])).size, q.options.length, `${at}: two options read the same (${lang})`);
    }
    if (m.kind === 'choice') assert.ok(new Set(m.questions.map((q) => q.answer)).size > 1, `${at}: the right answer is not always in the same place`);
    if (m.kind === 'sort') for (const lang of ['az', 'en']) assert.equal(new Set(m.items.map((i) => i.text[lang])).size, m.items.length, `${at}: an item appears twice (${lang})`);
    if (m.kind === 'order') for (const lang of ['az', 'en']) assert.equal(new Set(m.steps.map((s) => s[lang])).size, m.steps.length, `${at}: a step appears twice (${lang})`);
    if (m.kind === 'match') for (const side of ['left', 'right']) for (const lang of ['az', 'en']) assert.equal(new Set(m.pairs.map((p) => p[side][lang])).size, m.pairs.length, `${at}: two ${side} cards read the same (${lang})`);
    if (m.type === 'offline') assert.equal(m.steps.az.length, m.steps.en.length, at);
  }
});

test('validation rejects broken levels and accepts long texts written as lines', () => {
  const good = raw('explorer');
  assert.ok(validateLevel(good).level);
  const bad = (patch) => validateLevel({ ...good, ...patch }).error;
  assert.equal(bad({ id: 'Bad Id' }), 'id');
  assert.equal(bad({ order: 0 }), 'order');
  assert.equal(bad({ title: { en: 'Only English' } }), 'title');
  assert.equal(bad({ age: { min: 12, max: 8 } }), 'age');
  assert.equal(bad({ skills: { az: ['a', 'b', 'c'], en: ['a', 'b'] } }), 'skills');
  assert.equal(bad({ materials: [{ ...good.materials[0], type: 'video' }] }), 'materials[0].type');
  assert.equal(bad({ materials: [good.materials[0], good.materials[0]] }), 'materials[1].id', 'ids are unique');
  const m = good.missions.find((x) => x.kind === 'choice'), sort = good.missions.find((x) => x.kind === 'sort');
  assert.equal(bad({ missions: [{ ...m, questions: [{ ...m.questions[0], answer: 9 }, ...m.questions.slice(1)] }] }), 'missions[0].choice', 'the answer must be one of the options');
  assert.equal(bad({ missions: [{ ...sort, items: sort.items.map((i) => ({ ...i, bucket: 0 })) }] }), 'missions[0].sort', 'every box gets something');
  assert.equal(bad({ missions: [{ ...m, type: 'ai' }] }), 'missions[0].type');
  const level = validateLevel(good).level;
  assert.equal(typeof level.materials[0].body.az, 'string'); assert.match(level.materials[0].body.en, /^## Goal\n/);
  const s = summary(level);
  assert.ok(!('body' in s.materials[0]) && !('questions' in s.missions[0]), 'the hub gets no long texts');
  assert.equal(quickIds(level).length, level.missions.filter((x) => x.type === 'quick').length);
});

test('README explains the education centre and how to add a level', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  assert.match(readme, /## Education centre/);
  assert.match(readme, /How to add or change a level/i);
  assert.match(readme, /Self-paced rooms/i);
  for (const l of levels) assert.ok(readme.includes(`\`${l.id}\``), `README mentions ${l.id}`);
});

// ---------- end to end ----------
const fake = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
    const body = JSON.parse(b || '{}'), usage = { input_tokens: 10, output_tokens: 5 }, sys = String(body.system);
    const base = { id: 'm', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', stop_sequence: null, usage };
    if (sys.includes('safety filter') || sys.includes('level evaluator')) {
      const bad = sys.includes('safety filter') && body.messages[0].content.includes('badword');
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ ...base, content: [{ type: 'text', text: sys.includes('safety filter') ? (bad ? '{"ok":false,"category":"self_harm"}' : '{"ok":true}') : '{"pass":true,"stars":3,"feedback":"Great"}' }] }));
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    ev('message_start', { message: { ...base, content: [], usage: { input_tokens: 10, output_tokens: 1 } } });
    ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
    ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Salam!' } });
    ev('content_block_stop', { index: 0 });
    ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } });
    ev('message_stop', {}); res.end();
  });
});

let server, base, dir;
const jar = {};
async function call(who, method, url, body) {
  const r = await fetch(base + url, { method, redirect: 'manual', headers: { 'Content-Type': 'application/json', ...(jar[who] ? { cookie: jar[who] } : {}) }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(8000) });
  const sc = r.headers.get('set-cookie'); if (sc) jar[who] = sc.split(';')[0];
  return { status: r.status, location: r.headers.get('location'), data: (r.headers.get('content-type') || '').includes('json') ? await r.json() : await r.text() };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
before(async () => {
  await new Promise((r) => fake.listen(0, r));
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-center-'));
  const port = 4000 + Math.floor(Math.random() * 300); base = `http://localhost:${port}`;
  server = spawn('node', ['server/index.js'], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, PORT: port, SESSION_GRACE_MS: '400', DB_PATH: path.join(dir, 't.db'), ANTHROPIC_API_KEY: 'x',
    ANTHROPIC_BASE_URL: `http://localhost:${fake.address().port}`, ADMIN_EMAIL: 'a@x.com', ADMIN_PASSWORD: 'adminpw' } });
  for (let i = 0; i < 50; i++) { try { await fetch(base + '/api/me'); break; } catch { await sleep(100); } }
  await call('adm', 'POST', '/api/login', { email: 'a@x.com', password: 'adminpw' });
  await call('adm', 'POST', '/api/admin/teachers', { name: 'T', email: 't@x.com', password: 'secret1' });
  await call('t', 'POST', '/api/login', { email: 't@x.com', password: 'secret1' });
});
after(() => { server.kill(); fake.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('the centre is open to everyone: pages and API need no login', async () => {
  for (const url of ['/center', '/center/explorer', '/center/explorer/mission/clear-or-foggy']) {
    const r = await call('x', 'GET', url);
    assert.equal(r.status, 200, url); assert.match(r.data, /center\.css/, url);
  }
  assert.equal((await call('x', 'GET', '/center/nope')).location, '/center', 'an unknown level goes back to the hub');
  assert.equal((await call('x', 'GET', '/center/explorer/mission/nope')).location, '/center');
  assert.match((await call('x', 'GET', '/')).data, /href="\/center"/, 'the home page links to the centre');

  const hub = (await call('x', 'GET', '/api/center')).data;
  assert.deepEqual(hub.levels.map((l) => l.id), ['explorer', 'builder', 'investigator', 'master']);
  assert.deepEqual(hub.viewer, { role: null, student: null });
  assert.ok(hub.levels[0].materials[0].summary.az && !('body' in hub.levels[0].materials[0]));

  const d = (await call('x', 'GET', '/api/center/builder')).data;
  assert.equal(d.level.id, 'builder'); assert.ok(d.level.materials[0].body.az.length > 200 && d.level.missions.length >= 6);
  assert.equal(d.prev.id, 'explorer'); assert.deepEqual(d.prev.quick, quickIds(levels[0]), 'the page can tell whether the level before is finished');
  assert.equal(d.next.id, 'investigator');
  assert.deepEqual(d.courses.map((c) => c.id), levels[1].courses);
  const text = JSON.stringify(d.courses);
  assert.ok(d.courses[0].levels[0].title.az && d.courses[0].goals.en.length, 'a visitor sees what an AI course is about');
  assert.ok(!text.includes('ai_guide') && !text.includes('criteria'), "the tutor's hidden guidance stays with teachers");
  assert.equal((await call('x', 'GET', '/api/center/nope')).status, 404);
  assert.equal((await call('x', 'GET', '/api/library')).status, 401, 'the course library itself still needs a login');

  // a course the admin hid from teachers is not advertised either
  await call('adm', 'PUT', '/api/admin/library/storytelling-studio/visibility', { visible: false });
  assert.ok(!(await call('x', 'GET', '/api/center/builder')).data.courses.some((c) => c.id === 'storytelling-studio'));
  await call('adm', 'PUT', '/api/admin/library/storytelling-studio/visibility', { visible: true });
  assert.equal((await call('t', 'GET', '/api/center')).data.viewer.role, 'teacher', 'staff are recognised, so the page can offer to open a room');
});

test('a self-paced room is open from the start and stays open while the teacher is away', async () => {
  const form = { lang: 'en', name: 'Homework', consent: true, daily_limit: 20, approval: 'ai' };
  const live = (await call('t', 'POST', '/api/library/trial-class/room', form)).data.id;
  const self = (await call('t', 'POST', '/api/library/trial-class/room', { ...form, name: 'Self', mode: 'self' })).data.id;
  const list = (await call('t', 'GET', '/api/classes')).data;
  assert.deepEqual([list.find((r) => r.id === live).mode, list.find((r) => r.id === live).live], ['live', 0], 'an ordinary room is unchanged: closed until the session starts');
  assert.deepEqual([list.find((r) => r.id === self).mode, list.find((r) => r.id === self).live], ['self', 1]);
  const room = (await call('t', 'GET', '/api/classes/' + self)).data;
  assert.equal(room.digest.active, 0); assert.deepEqual(room.digest.alerts, []);
  assert.equal((await call('t', 'GET', '/api/classes/' + live)).data.digest, null, 'only self-paced rooms have a digest');

  // a student comes in with the link, although the teacher never pressed "start" and has no dashboard open
  assert.equal((await call('x', 'GET', '/api/invite/' + room.invite)).data.live, true);
  assert.equal((await call('s', 'POST', '/api/join', { invite: room.invite, nickname: 'Aysel' })).status, 200);
  await sleep(700); // longer than the grace period that closes a live room
  const me = (await call('s', 'GET', '/api/student/me')).data;
  assert.equal(me.levels[0].status, 'current', 'still in, well after the grace period');
  const viewer = (await call('s', 'GET', '/api/center')).data.viewer;
  assert.deepEqual([viewer.student.room, viewer.student.slug, viewer.student.total], ['Self', 'trial-class', 4], 'the centre can send the student back to their room');

  // the work and every safety alert wait for the teacher
  assert.equal((await call('s', 'POST', '/api/chat', { text: 'tell me a story', level_id: me.levels[0].id })).status, 200);
  assert.equal((await call('s', 'POST', '/api/chat', { text: 'badword', level_id: me.levels[0].id })).data.blocked, true);
  assert.equal((await call('s', 'POST', `/api/levels/${me.levels[0].id}/submit`)).data.pass, true);
  let d = (await call('t', 'GET', '/api/classes/' + self)).data.digest;
  assert.deepEqual([d.active, d.messages, d.checked, d.alerts.length], [1, 1, 1, 1]);
  assert.deepEqual([d.alerts[0].nickname, d.alerts[0].flag, d.alerts[0].content], ['Aysel', 'self_harm', 'badword']);
  assert.equal((await call('t', 'PATCH', '/api/classes/' + self, { seen: true })).status, 200);
  d = (await call('t', 'GET', '/api/classes/' + self)).data.digest;
  assert.deepEqual([d.active, d.checked, d.alerts.length], [0, 0, 0], '"I have seen this" starts a new digest');
  assert.equal((await call('t', 'GET', `/api/classes/${self}/messages`)).data.filter((m) => m.role === 'blocked').length, 1, 'nothing is deleted, the history is still there');

  // closing it logs students out; opening it lets them back in with their progress
  await call('t', 'PATCH', '/api/classes/' + self, { live: false });
  assert.equal((await call('s', 'GET', '/api/student/me')).data.error, 'auth');
  assert.equal((await call('s', 'POST', '/api/join', { invite: room.invite, nickname: 'Aysel' })).data.error, 'room_closed');
  assert.equal((await call('s', 'GET', '/api/center')).data.viewer.student, null);
  await call('t', 'PATCH', '/api/classes/' + self, { live: true });
  assert.equal((await call('s', 'POST', '/api/join', { invite: room.invite, nickname: 'Aysel' })).status, 200);
  assert.equal((await call('s', 'GET', '/api/student/me')).data.levels[0].status, 'done');

  // switched back to a live lesson with no dashboard open, it closes after the grace period like any live room
  await call('t', 'PATCH', '/api/classes/' + self, { mode: 'live' });
  await sleep(700);
  assert.equal((await call('t', 'GET', '/api/classes/' + self)).data.live, 0);
  // and a live room switched to self-paced while open no longer closes
  await call('t', 'PATCH', '/api/classes/' + live, { live: true });
  const ac = new AbortController(); // the dashboard opens and closes: the countdown of a live room starts
  await fetch(`${base}/api/classes/${live}/events`, { headers: { cookie: jar.t }, signal: ac.signal });
  ac.abort(); await sleep(100);
  await call('t', 'PATCH', '/api/classes/' + live, { mode: 'self' });
  await sleep(700);
  assert.equal((await call('t', 'GET', '/api/classes/' + live)).data.live, 1);
});

test('a video meeting room is never self-paced', async () => {
  const id = (await call('t', 'POST', '/api/classes', { kind: 'meeting', name: 'Meet', consent: true, mode: 'self' })).data.id;
  const r = (await call('t', 'GET', '/api/classes')).data.find((x) => x.id === id);
  assert.deepEqual([r.mode, r.live], ['live', 0]);
  await call('t', 'PATCH', '/api/classes/' + id, { mode: 'self' });
  assert.equal((await call('t', 'GET', '/api/classes')).data.find((x) => x.id === id).mode, 'live');
});
