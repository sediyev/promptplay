// What a stranger, a double click or a slow AI must not be able to do on the tutor side. Each test replays something that once worked.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fakeAnthropic, startApp, sleep, ROOT } from './helpers.js';
import { freshDatabase } from './postgres.js';
import { cleanItems } from '../server/tutor-ai.js';

const SHORT = { id: 'short1', type: 'short', q: 'What did you do yesterday?', answers: ['I played.'], hint: '', why: '' };
const CHOICE = { id: 'choice1', type: 'choice', q: 'I ___ home.', options: ['go', 'went', 'gone'], answers: ['went'], hint: '', why: '' };
const BUILD = { id: 'build1', type: 'build', make: 'game', q: 'Make a game', answers: [], hint: '', why: '' };
let app, call, running = 0, most = 0, asked = 0;
let slow = 0, mark = { ok: false, feedback: 'no', alert: 'none' };
const work = async (r) => { asked++; most = Math.max(most, ++running); await sleep(slow); running--; return r; };
const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const refuses = (r, status, error) => assert.deepEqual([r.status, r.data.error], [status, error]);
const signUp = (who) => call(who, 'POST', '/api/signup', { name: who, email: who + '@example.com', password: 'longenough' });
const newGroup = async (who, name = 'G') => ok(await call(who, 'POST', '/api/tutor/groups', { name, consent: true })).id;
const invite = async (who, id) => ok(await call(who, 'GET', '/api/tutor/groups/' + id)).invite;
const join = async (kid, link, nickname = kid) => call(kid, 'POST', '/api/join', { invite: link, nickname });
const newLesson = async (who, items, title = 'L') => ok(await call(who, 'POST', '/api/tutor/lessons', { title, items })).id;
const start = async (who, group, lesson, kind = 'live') => ok(await call(who, 'POST', `/api/tutor/groups/${group}/runs`, { lesson_id: lesson, kind })).id;
const firstRow = async (...q) => (await app.sql(...q))[0];

before(async () => {
  const fake = fakeAnthropic({ usage: { input_tokens: 1000, output_tokens: 1000 }, chat: () => work('Hi!'),
    tutor: (kind) => work(kind === 'mark' ? mark : kind === 'wrap' ? { note: 'AI note', weak: ['past'], homework: [{ ...CHOICE, id: '' }] } : { title: 'T', passage: '', items: [CHOICE, SHORT] }) });
  app = await startApp(fake, { DAILY_SPEND_CAP: '5,00$', TUTOR_DAILY_CAP: '0.02', TRUST_PROXY: '1' }); call = app.call;
  for (const t of ['ann', 'bob']) ok(await signUp(t));
});
after(() => app.stop());

test('a deleted group: its open pages are hung up and its id never comes back for somebody else', async () => {
  const mine = await newGroup('ann'), stream = await fetch(`${app.base}/api/classes/${mine}/events`, { headers: { cookie: app.jar.ann } });
  const ended = (async () => { for await (const _ of stream.body); return true; })();
  ok(await call('ann', 'DELETE', '/api/tutor/groups/' + mine));
  assert.equal(await Promise.race([ended, sleep(2000).then(() => false)]), true, 'the stream ends');
  assert.notEqual(await newGroup('bob'), mine);
});

test('thousands of answer options cost no time', () => {
  const options = Array.from({ length: 42000 }, (_, i) => 'o' + i), t = performance.now();
  const [it] = cleanItems([{ ...CHOICE, options: ['went', ...options], answers: ['went', ...options] }]);
  assert.ok(performance.now() - t < 200); assert.equal(it.options.length, 6);
});

test('many AI requests at once: two run, the others wait their turn', async () => {
  slow = 300; most = 0;
  const all = await Promise.all(Array.from({ length: 12 }, () => call('bob', 'POST', '/api/tutor/lessons/draft', { text: 'past simple' })));
  slow = 0;
  assert.equal(most, 2); assert.equal(all.filter((r) => r.status === 200).length, 2); refuses(all.find((r) => r.status !== 200), 409, 'busy');
});

test('one child cannot send many chat messages at once', async () => {
  const g = await newGroup('ann', 'Chat'); ok(await join('kim', await invite('ann', g)));
  const run_id = await start('ann', g, await newLesson('ann', [BUILD]));
  slow = 200; most = 0;
  const all = await Promise.all(Array.from({ length: 10 }, () => call('kim', 'POST', '/api/chat', { text: 'a cat game', run_id, item_id: 'build1' })));
  slow = 0;
  assert.equal(most, 1); assert.equal(all.filter((r) => r.status === 409).length, 9);
  refuses(await call('kim', 'POST', '/api/games', { html: '<p>x</p>' }), 404, 'not_found');
});

test('a tutor\'s group: no way in by class code, and a new link puts everybody out until they get it', async () => {
  const g = await newGroup('ann', 'Link'), old = await invite('ann', g), { code } = await firstRow('SELECT code FROM classes WHERE id=$1', g);
  refuses(await call('x', 'POST', '/api/join', { code, nickname: 'Stranger', pin: '1234' }), 404, 'bad_code');
  ok(await join('lia', old)); ok(await call('lia', 'GET', '/api/play/me'));
  ok(await call('ann', 'PATCH', '/api/tutor/groups/' + g, { new_link: true }));
  refuses(await call('lia', 'GET', '/api/play/me'), 401, 'auth'); refuses(await join('lia', old), 404, 'bad_invite');
  ok(await join('lia', await invite('ann', g)));
  assert.equal(ok(await call('ann', 'GET', '/api/tutor/groups/' + g)).students.length, 1, 'the same child, not a second one');
});

test('a group has an end: forty children', async () => {
  const g = await newGroup('ann', 'Full'), link = await invite('ann', g);
  for (let i = 0; i < 40; i++) ok(await join('n' + i, link, 'Kid ' + i));
  refuses(await join('late', link, 'Late'), 403, 'group_full'); ok(await join('n3b', link, 'kid 3'));
});

test('the tutor\'s mark stands when the AI answers later', async () => {
  const g = await newGroup('ann', 'Mark'); ok(await join('max', await invite('ann', g)));
  const run = await start('ann', g, await newLesson('ann', [SHORT])), sid = ok(await call('ann', 'GET', '/api/tutor/runs/' + run)).rows[0].id;
  ok(await call('max', 'POST', `/api/play/runs/${run}/answer`, { item_id: 'short1', answer: 'first' }));
  slow = 300; const second = call('max', 'POST', `/api/play/runs/${run}/answer`, { item_id: 'short1', answer: 'second' });
  await sleep(100); ok(await call('ann', 'POST', `/api/tutor/runs/${run}/mark`, { student_id: sid, item_id: 'short1', ok: true }));
  assert.equal(ok(await second).state, 'right'); slow = 0;
  assert.equal(ok(await call('ann', 'GET', '/api/tutor/runs/' + run)).rows[0].cells.short1.state, 'right');
});

test('a child removed while the AI reads the answer leaves nothing behind, and the next child starts clean', async () => {
  const g = await newGroup('ann', 'Gone'), link = await invite('ann', g); ok(await join('ned', link));
  const run = await start('ann', g, await newLesson('ann', [SHORT])), sid = ok(await call('ann', 'GET', '/api/tutor/runs/' + run)).rows[0].id;
  slow = 300; const late = call('ned', 'POST', `/api/play/runs/${run}/answer`, { item_id: 'short1', answer: 'a secret' });
  await sleep(100); ok(await call('ann', 'DELETE', '/api/tutor/students/' + sid)); refuses(await late, 401, 'auth'); slow = 0;
  ok(await join('oli', link)); const [row] = ok(await call('ann', 'GET', '/api/tutor/runs/' + run)).rows;
  assert.notEqual(row.id, sid); assert.deepEqual(row.cells, {});
  assert.equal((await firstRow('SELECT COUNT(*) n FROM answers WHERE student_id=$1', sid)).n, 0);
});

test('pressed twice: one lesson, one homework; deleted homework can be given again; notes in another language keep it', async () => {
  const g = await newGroup('ann', 'Twice'); ok(await join('pam', await invite('ann', g)));
  const lesson = await newLesson('ann', [CHOICE]), [a, b] = await Promise.all([start('ann', g, lesson), start('ann', g, lesson)]);
  assert.equal(a, b); assert.equal(await start('ann', g, lesson, 'homework'), await start('ann', g, lesson, 'homework'));
  ok(await call('pam', 'POST', `/api/play/runs/${a}/answer`, { item_id: 'choice1', answer: 'go' }));
  ok(await call('ann', 'POST', `/api/tutor/runs/${a}/finish`)); const wrap = (body) => call('ann', 'POST', `/api/tutor/runs/${a}/wrap`, body);
  let [r] = ok(await wrap({ note_lang: 'az' })).reports; assert.deepEqual([r.note, r.sent, r.homework.length], ['AI note', false, 1]);
  ok(await call('ann', 'PUT', '/api/tutor/reports/' + r.id, { sent: true }));
  const give = async () => ok(await call('ann', 'POST', `/api/tutor/runs/${a}/homework`)).given;
  assert.equal(await give(), 1); assert.equal(await give(), 0);
  [r] = ok(await call('ann', 'GET', '/api/tutor/runs/' + a)).reports; assert.ok(r.sent && r.homework_run);
  const [n] = ok(await wrap({ note_lang: 'ru', again: true })).reports; assert.deepEqual([n.lang, n.sent, n.homework_run, n.homework], ['ru', false, r.homework_run, r.homework]);
  ok(await call('ann', 'DELETE', '/api/tutor/runs/' + r.homework_run)); assert.equal(await give(), 1);
});

test('"+5" keeps what the tutor changed meanwhile, and a ready lesson is copied once until it is changed', async () => {
  const id = await newLesson('ann', [CHOICE]); slow = 300; const more = call('ann', 'POST', `/api/tutor/lessons/${id}/more`, { text: '' });
  await sleep(100); ok(await call('ann', 'PUT', '/api/tutor/lessons/' + id, { title: 'L', items: [{ ...CHOICE, q: 'We ___ home.' }] })); slow = 0;
  const { items } = ok(await more); assert.equal(items[0].q, 'We ___ home.'); assert.equal(items.length, 3);
  const { slug } = ok(await call('ann', 'GET', '/api/tutor/home')).ready[0], open = async () => ok(await call('ann', 'POST', '/api/tutor/ready/' + slug, { lang: 'az' })).id;
  const first = await open(); assert.equal(await open(), first);
  const l = ok(await call('ann', 'GET', '/api/tutor/lessons/' + first)); ok(await call('ann', 'PUT', '/api/tutor/lessons/' + first, { ...l, items: l.items.slice(1) }));
  assert.notEqual(await open(), first);
});

test('answers that raise an alert cannot be sent all day', async () => {
  const g = await newGroup('bob', 'Alerts'); ok(await join('ray', await invite('bob', g))); const run = await start('bob', g, await newLesson('bob', [SHORT]));
  await app.sql("INSERT INTO messages(class_id,student_id,role,content,flag,created) SELECT class_id,id,'blocked','x','hate',$1 FROM students, generate_series(1,20) WHERE nickname='ray'", Date.now());
  const n = asked;
  refuses(await call('ray', 'POST', `/api/play/runs/${run}/answer`, { item_id: 'short1', answer: 'again' }), 429, 'limit'); assert.equal(asked, n, 'the AI is not asked');
});

test('one tutor who has used up their day does not stop the others, even after deleting the group', async () => {
  await app.sql("INSERT INTO usage(class_id,teacher_id,tokens_in,tokens_out,cost,created) SELECT 999,id,1,1,0.03,$1 FROM users WHERE name='bob'", Date.now());
  refuses(await call('bob', 'POST', '/api/tutor/lessons/draft', { text: 'past simple' }), 429, 'ai_limit');
  ok(await signUp('cat')); ok(await call('cat', 'POST', '/api/tutor/lessons/draft', { text: 'past simple' }));
});

test('a stranger guessing a password is stopped, the tutor still gets in from their own place', async () => {
  const login = async (ip, password, email = 'ann@example.com') => (await fetch(app.base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: JSON.stringify({ email, password }) })).status;
  for (let i = 0; i < 10; i++) assert.equal(await login('9.9.9.9', 'guess' + i), 401);
  assert.equal(await login('9.9.9.9', 'longenough'), 429); assert.equal(await login('8.8.8.8', 'longenough'), 200);
});

test('the admin can download a complete copy of the site and put it into an empty database, nobody else can', async () => {
  assert.equal((await call('ann', 'GET', '/api/admin/backup')).status, 401); ok(await call('adm', 'POST', '/api/login', { email: 'a@x.com', password: 'adminpw' }));
  const r = await fetch(app.base + '/api/admin/backup', { headers: { cookie: app.jar.adm } }), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-')), file = path.join(dir, 'copy.gz');
  assert.match(r.headers.get('content-disposition'), /promptplay-\d{4}-\d\d-\d\d\.jsonl\.gz/); fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  const empty = await freshDatabase(), restore = () => new Promise((done) => execFile('node', ['scripts/restore.mjs', file], { cwd: ROOT, env: { ...process.env, DATABASE_URL: empty.url } }, (e, out, err) => done(e ? err : out)));
  assert.match(await restore(), /^\d+ rows are back/);
  for (const [table, key] of [['users', 'id'], ['classes', 'id'], ['students', 'id'], ['tutor_lessons', 'id'], ['runs', 'id'], ['answers', 'run_id,student_id,item_id'], ['reports', 'id'], ['usage', 'id'], ['messages', 'id']]) {
    const q = `SELECT * FROM ${table} ORDER BY ${key}`, before = await app.sql(q); assert.ok(before.length, table); assert.deepEqual(await empty.sql(q), before, table);
  }
  assert.deepEqual(await empty.sql('SELECT * FROM sessions'), [], 'a copy signs nobody in');
  const last = (await empty.sql('SELECT MAX(id) n FROM users'))[0].n;
  assert.equal((await empty.sql("INSERT INTO users(email) VALUES('new@example.com') RETURNING id"))[0].id, last + 1, 'new rows go on after the old ones');
  assert.match(await restore(), /already in use/); await empty.drop(); fs.rmSync(dir, { recursive: true });
});

test('odd requests get a short answer', async () => {
  for (const url of ['/api/login', '/api/join']) { const r = await fetch(app.base + url, { method: 'POST' }); assert.ok(r.status < 500, url); }
  const bad = await fetch(app.base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{oops' }); assert.equal(bad.status, 400); assert.deepEqual(await bad.json(), { error: 'invalid' });
});
