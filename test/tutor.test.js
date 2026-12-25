// The tutor side from sign-up to the parent's page, against a fake AI.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { sleep, fakeAnthropic, startApp } from './helpers.js';
import { cleanItems, matches, norm } from '../server/tutor-ai.js';

const GAME = '<!doctype html><html><head><title>Cat Jump</title></head><body><button>jump</button></body></html>';
const blank = { options: [], answers: [], make: 'none', hint: 'Look at the verb.', why: 'Because of the past tense.' };
const ITEMS = [
  { ...blank, type: 'choice', q: 'Yesterday I ___ home.', options: ['went', 'go', 'goes'], answers: ['went'] },
  { ...blank, type: 'gap', q: 'She ____ (not go) to school.', answers: ["didn't go"] },
  { ...blank, type: 'short', q: 'What did you do yesterday?', answers: ['I played football.'] },
  { ...blank, type: 'build', q: 'Make a jumping cat game.', make: 'game' },
];
const seen = []; let broken = null; // what the fake AI was asked; a reply to give instead of the normal one
const fake = fakeAnthropic({
  chat: () => 'Here!\n```html\n' + GAME + '\n```',
  tutor(kind, content, body) {
    seen.push({ kind, content, body });
    if (broken) { const b = broken; if (b.once) broken = null; return b; }
    if (kind === 'lesson') return { title: 'Past simple', passage: '', items: ITEMS };
    if (kind === 'mark') { const a = content.match(/<child_answer>([^]*)<\/child_answer>/)[1]; return a.includes('hurt') ? { ok: false, feedback: 'x', alert: 'self_harm' } : { ok: a.includes('played'), feedback: a.includes('played') ? 'Lovely!' : 'Check the verb.', alert: 'none' }; }
    const name = content.match(/<child>(.*)<\/child>/)[1], note = { note: `${name} did well.`, weak: ['past simple'], homework: ITEMS.slice(0, 2) };
    return name === 'Leo' ? sleep(150).then(() => note) : note;
  },
});
let app, call, base, jar;
before(async () => { app = await startApp(fake, { TEACHER_DAILY_AI: '12' }); ({ call, base, jar } = app); });
after(() => app.stop());
const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const refuses = (r, status, error) => assert.deepEqual([r.status, r.data.error], [status, error]);

// Listens to a live event stream; until(fn) waits for an event that matches.
async function listen(who, url) {
  const ctl = new AbortController(), got = [];
  const r = await fetch(base + url, { headers: { cookie: jar[who] }, signal: ctl.signal });
  (async () => { let buf = ''; const dec = new TextDecoder(); for await (const part of r.body) { buf += dec.decode(part, { stream: true }); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const m = buf.slice(0, i).match(/^data: (.*)$/m); if (m) got.push(JSON.parse(m[1])); buf = buf.slice(i + 2); } } })().catch(() => {});
  return { got, stop: () => ctl.abort(), async until(fn) { for (let i = 0; i < 60; i++) { const e = got.find(fn); if (e) return e; await sleep(50); } throw new Error('event never came: ' + fn + ' in ' + JSON.stringify(got)); } };
}

test('gaps are marked the way a teacher would: case, spaces, apostrophes and short forms do not matter', () => {
  const it = { answers: ["didn't go"] };
  for (const good of ['didn’t go', 'Did not go', ' DIDN\'T  GO. ']) assert.ok(matches(it, good), good);
  for (const bad of ["doesn't go", 'not go', 'went', '']) assert.ok(!matches(it, bad), bad);
  assert.equal(norm("I can't"), norm('I cannot'));
  assert.equal(norm('İstanbul'), norm('istanbul'));
});

test('exercises that cannot be marked never reach a child', () => {
  const clean = cleanItems([
    { type: 'choice', q: 'No right answer', options: ['a', 'b'], answers: ['c'] }, { type: 'choice', q: 'One option', options: ['a', 'A'], answers: ['a'] },
    { type: 'gap', q: 'no blank here', answers: ['x'] }, { type: 'gap', q: 'The cat ____.', answers: [' sleeps ', ''] }, { type: 'short', q: '', answers: ['x'] }, { type: 'nope', q: 'x', answers: ['x'] }, null,
    { type: 'build', q: 'Make a card', make: 'creation' }, { type: 'choice', q: 'Ok', options: ['Yes', 'No', 'yes'], answers: ['yes'] }]);
  assert.deepEqual(clean.map((i) => i.q), ['The cat ___.', 'Make a card', 'Ok']);
  assert.deepEqual([clean[0].answers, clean[2].options, clean[2].answers], [['sleeps'], ['Yes', 'No'], ['Yes']]);
  assert.equal(new Set(cleanItems([{ id: 'same', type: 'build', q: 'a' }, { id: 'same', type: 'build', q: 'b' }]).map((i) => i.id)).size, 2, 'ids stay unique');
  for (const v of [null, 'x', {}, [[]]]) assert.deepEqual(cleanItems(v), []);
});

test('sign-up: a tutor makes an account and is signed in; the shared access code is gone', async () => {
  for (const [body, error] of [[{ name: 'A', email: 'a@b.co', password: 'longenough' }, 'bad_name'], [{ name: 'Aysel', email: 'nope', password: 'longenough' }, 'bad_email'], [{ name: 'Aysel', email: 'a@b.co', password: 'short' }, 'weak_password']]) refuses(await call('t', 'POST', '/api/signup', body), 400, error);
  assert.deepEqual(ok(await call('t', 'POST', '/api/signup', { name: 'Aysel', email: ' Tutor@Example.com ', password: 'longenough' })), { role: 'teacher' });
  assert.equal(ok(await call('t', 'GET', '/api/me')).name, 'Aysel');
  refuses(await call('x', 'POST', '/api/signup', { name: 'Other', email: 'tutor@example.com', password: 'longenough' }), 409, 'exists');
  assert.equal((await call('x', 'POST', '/api/access', { code: '1' })).status, 404);
  assert.deepEqual(ok(await call('x', 'POST', '/api/login', { email: 'tutor@example.com', password: 'longenough' })), { role: 'teacher' });
  ok(await call('t2', 'POST', '/api/signup', { name: 'Rauf', email: 'two@example.com', password: 'longenough' }));
  for (let i = 0; i < 10; i++) refuses(await call('y', 'POST', '/api/login', { email: 'victim@example.com', password: 'x' + i }), 401, 'bad_login');
  refuses(await call('y', 'POST', '/api/login', { email: 'victim@example.com', password: 'x' }), 429, 'too_many');
});

let group, lesson, items, runId;
test('a group is a name and one tick, and its link works at once', async () => {
  refuses(await call('t', 'POST', '/api/tutor/groups', { name: 'Tue 17:00' }), 400, 'consent');
  group = ok(await call('t', 'POST', '/api/tutor/groups', { name: 'Tue 17:00', note: '10 years, A2', consent: true })).id;
  const g = ok(await call('t', 'GET', `/api/tutor/groups/${group}`));
  assert.match(g.link, /\/join\/[\w-]{8,}$/);
  const invite = g.link.split('/').pop();
  const inv = ok(await call('k1', 'GET', '/api/invite/' + invite));
  assert.deepEqual([inv.name, inv.live, inv.kind, inv.teacher, inv.me], ['Tue 17:00', true, 'group', 'Aysel', null]);
  for (const [who, nickname] of [['k1', 'Leo'], ['k2', 'Mia'], ['k3', 'Zed']]) ok(await call(who, 'POST', '/api/join', { invite, nickname, avatar: '🦊' }));
  assert.deepEqual(ok(await call('t', 'GET', `/api/tutor/groups/${group}`)).students.map((s) => s.nickname), ['Leo', 'Mia', 'Zed']);
  assert.deepEqual(ok(await call('k1', 'GET', '/api/invite/' + invite)).me, { nickname: 'Leo', avatar: '🦊' }, 'a returning child has nothing to type');
  assert.equal(ok(await call('k1', 'POST', '/api/join', { invite, nickname: ' leo ' })).page, '/play'); // the same child in small letters
  assert.equal(ok(await call('t', 'GET', `/api/tutor/groups/${group}`)).students.length, 3);
  assert.equal((await call('t2', 'GET', `/api/tutor/groups/${group}`)).status, 404, 'another tutor sees nothing');
  assert.equal(ok(await call('k1', 'GET', '/api/play/me')).run, null);
  assert.ok(!ok(await call('t', 'GET', '/api/classes')).some((c) => c.id === group), 'groups stay out of the course rooms');
});

test('one box makes a lesson, which the tutor can change', async () => {
  refuses(await call('t', 'POST', '/api/tutor/lessons/draft', { text: ' ' }), 400, 'empty_request');
  lesson = ok(await call('t', 'POST', '/api/tutor/lessons/draft', { text: 'past simple', count: 6, lang: 'en', group_id: group, build: true })).id;
  const { kind, content, body } = seen.at(-1);
  assert.equal(kind, 'lesson');
  assert.match(content, /Write 6 exercises/); assert.match(content, /10 years, A2/); assert.match(content, /past simple/);
  assert.equal(body.output_config.format.type, 'json_schema');
  let l = ok(await call('t', 'GET', `/api/tutor/lessons/${lesson}`));
  assert.deepEqual(l.items.map((i) => i.type), ['choice', 'gap', 'short', 'build']);
  l.items[2].q = 'What did you do last weekend?';
  assert.equal(ok(await call('t', 'PUT', `/api/tutor/lessons/${lesson}`, { title: 'Past', items: [...l.items, { type: 'gap', q: 'no blank', answers: ['x'] }] })).items.length, 4);
  l = ok(await call('t', 'GET', `/api/tutor/lessons/${lesson}`)); items = l.items;
  assert.deepEqual([l.title, l.items[2].q], ['Past', 'What did you do last weekend?']);
  assert.equal((await call('t2', 'GET', `/api/tutor/lessons/${lesson}`)).status, 404);
  assert.equal(ok(await call('t', 'POST', `/api/tutor/lessons/${lesson}/more`, {})).items.length, 8);
  ok(await call('t', 'PUT', `/api/tutor/lessons/${lesson}`, { title: 'Past', items }));
  broken = { stop_reason: 'refusal', content: [] }; refuses(await call('t', 'POST', '/api/tutor/lessons/draft', { text: 'something else' }), 502, 'ai_refused');
  broken = { stop_reason: 'schema_enforcement_failed', content: [], once: true }; const n = seen.length;
  ok(await call('t', 'POST', '/api/tutor/lessons/draft', { text: 'something else' })); assert.equal(seen.length, n + 2, 'a reply that does not fit is asked for once more');
  broken = { title: 'x', passage: '', items: [] }; refuses(await call('t', 'POST', '/api/tutor/lessons/draft', { text: 'something else' }), 502, 'ai_failed'); broken = null;
});

test('live: every answer reaches the tutor, and a child never gets the right answer early', async () => {
  const t = await listen('t', `/api/classes/${group}/events`), k = await listen('k1', '/api/student/events');
  runId = ok(await call('t', 'POST', `/api/tutor/groups/${group}/runs`, { lesson_id: lesson })).id;
  await k.until((e) => e.type === 'run');
  assert.equal(ok(await call('k1', 'GET', '/api/play/me')).run.id, runId);
  const r = await call('k1', 'GET', `/api/play/runs/${runId}`), [choice, gap, short, build] = items;
  assert.equal(ok(r).items.length, 4);
  assert.doesNotMatch(JSON.stringify(r.data), /answers":\[|didn't go|I played football|"hint"|"why"/, 'no answers, hints or explanations in advance');
  const say = (who, item, answer) => call(who, 'POST', `/api/play/runs/${runId}/answer`, { item_id: item.id, answer, lang: 'en' });

  ok(await call('k1', 'POST', '/api/play/at', { run_id: runId, item_id: choice.id }));
  await t.until((e) => e.type === 'at' && e.item_id === choice.id);
  assert.deepEqual(ok(await say('k1', choice, 'go')), { state: 'retry', answer: 'go', first: 'go', feedback: '', hint: 'Look at the verb.', right: '', why: '' });
  assert.equal(ok(await say('k1', choice, 'go')).state, 'retry', 'the same answer again (a lost reply) does not use up the second try');
  const second = ok(await say('k1', choice, 'went'));
  assert.deepEqual([second.state, second.first, second.right, second.why], ['right', 'go', 'went', 'Because of the past tense.']);
  assert.equal(ok(await say('k1', choice, 'go')).state, 'right', 'a finished exercise stays as it is');
  const live = await t.until((e) => e.type === 'answer' && e.cell.state === 'right');
  assert.deepEqual([live.item_id, live.cell.first, live.cell.answer], [choice.id, 'go', 'went']);

  assert.equal(ok(await say('k1', gap, 'did not go')).state, 'right');
  assert.equal(ok(await say('k1', short, 'I play')).hint, 'Look at the verb.');
  const last = ok(await say('k1', short, 'I play again')); assert.deepEqual([last.state, last.right, last.feedback], ['wrong', 'I played football.', 'Check the verb.']);
  assert.equal(ok(await say('k2', short, 'I played chess')).state, 'right');
  refuses(await say('k2', gap, '  '), 400, 'empty'); refuses(await say('k2', choice, 'not an option'), 400, 'empty');
  assert.equal(ok(await say('k2', gap, 'went')).state, 'retry');
  assert.deepEqual(ok(await say('k3', short, 'someone hurt me')), { blocked: true, category: 'self_harm' });
  await t.until((e) => e.type === 'alert');
  broken = { stop_reason: 'refusal', content: [] }; assert.equal(ok(await say('k3', short, 'something the model will not read')).category, 'other', 'a refusal reaches the tutor as an alert'); broken = null;

  refuses(await say('k1', build, ''), 400, 'no_output');
  const chat = await call('k1', 'POST', '/api/chat', { run_id: runId, item_id: build.id, text: 'a cat game please', lang: 'en' });
  assert.match(chat.data, /Cat Jump/);
  assert.equal(ok(await call('k1', 'GET', `/api/play/runs/${runId}/chat/${build.id}`)).length, 2);
  assert.equal(ok(await say('k1', build, '')).state, 'right');
  assert.equal((await call('k1', 'POST', '/api/chat', { run_id: runId, item_id: gap.id, text: 'hi' })).status, 403, 'only a build exercise has the AI helper');

  ok(await call('k2', 'POST', '/api/play/hand', { up: true })); await t.until((e) => e.type === 'hand' && e.up);
  const d = ok(await call('t', 'GET', `/api/tutor/runs/${runId}`)), row = (n) => d.rows.find((x) => x.nickname === n);
  assert.deepEqual([row('Leo').right, row('Leo').done, row('Mia').hand, row('Leo').online], [3, 4, true, true]);
  assert.equal(ok(await call('t', 'GET', `/api/tutor/outputs/${row('Leo').cells[build.id].output_id}`)).title, 'Cat Jump');
  assert.equal(ok(await call('t', 'GET', `/api/tutor/groups/${group}`)).alerts.map((a) => a.flag).join(), 'other,self_harm');
  assert.equal(ok(await call('t', 'GET', '/api/tutor/home')).groups[0].alerts, 2);
  assert.equal((await call('t2', 'GET', `/api/tutor/runs/${runId}`)).status, 404);

  ok(await call('t', 'POST', `/api/tutor/runs/${runId}/mark`, { student_id: row('Leo').id, item_id: short.id, ok: true }));
  assert.equal((await k.until((e) => e.type === 'mark')).result.state, 'right');
  t.stop(); k.stop();
});

let report;
test('finishing: notes for parents, homework from the mistakes, and a page the parent can open', async () => {
  refuses(await call('t', 'POST', `/api/tutor/runs/${runId}/wrap`, {}), 400, 'not_finished');
  ok(await call('t', 'POST', `/api/tutor/runs/${runId}/finish`));
  refuses(await call('k2', 'POST', `/api/play/runs/${runId}/answer`, { item_id: items[1].id, answer: "didn't go" }), 403, 'run_closed');
  const d = ok(await call('t', 'POST', `/api/tutor/runs/${runId}/wrap`, { note_lang: 'ru' }));
  assert.deepEqual(d.reports.map((r) => r.note), ['Leo did well.', 'Mia did well.'], 'only children who answered something, in the order of the grid (Leo\'s note took longer)');
  const asked = seen.filter((s) => s.kind === 'wrap');
  assert.equal(asked.length, 2); assert.match(asked[0].content, /Russian/);
  assert.match(asked.find((a) => a.content.includes('Leo')).content, /right on the second try\] Yesterday I ___ home\. \| right answer: went \| child wrote: go/);
  assert.equal(d.rows.find((r) => r.nickname === 'Mia').cells[items[1].id].state, 'wrong', 'an open second try counts as wrong');
  const leo = d.rows.find((r) => r.nickname === 'Leo').id; report = d.reports.find((r) => r.student_id === leo);
  assert.match(report.link, /\/r\/[\w-]{16}$/); assert.equal(report.homework.length, 2);
  ok(await call('t', 'POST', `/api/tutor/runs/${runId}/wrap`, { note_lang: 'ru' })); assert.equal(seen.filter((s) => s.kind === 'wrap').length, 2, 'opening the page again costs nothing');
  ok(await call('t', 'PUT', `/api/tutor/reports/${report.id}`, { note: 'Leo was great today.' }));
  assert.equal((await call('t2', 'PUT', `/api/tutor/reports/${report.id}`, { note: 'x' })).status, 404);

  const url = '/api/report/' + report.link.split('/').pop(), p = ok(await call('parent', 'GET', url));
  assert.deepEqual([p.nickname, p.teacher, p.note, p.right, p.total, p.marks, p.outputs[0].title], ['Leo', 'Aysel', 'Leo was great today.', 4, 4, ['second', 'right', 'right', 'right'], 'Cat Jump']);
  assert.doesNotMatch(JSON.stringify(p), /Mia|example\.com/, 'one child only, no addresses');
  ok(await call('t', 'GET', url));
  assert.equal(ok(await call('t', 'GET', `/api/tutor/runs/${runId}`)).reports.find((r) => r.id === report.id).opened, 1, "the tutor's own look does not count");
  assert.equal((await call('parent', 'GET', '/api/report/nope')).status, 404);
});

test('homework waits on the same link and only its own child sees it', async () => {
  assert.deepEqual(ok(await call('t', 'POST', `/api/tutor/runs/${runId}/homework`, {})), { given: 2 });
  assert.deepEqual(ok(await call('t', 'POST', `/api/tutor/runs/${runId}/homework`, {})), { given: 0 });
  const [hw] = ok(await call('k1', 'GET', '/api/play/me')).homework, mia = ok(await call('k2', 'GET', '/api/play/me')).homework[0];
  assert.deepEqual([hw.total, hw.done], [2, 0]);
  assert.equal((await call('k1', 'GET', `/api/play/runs/${mia.id}`)).status, 404);
  const r = ok(await call('k1', 'GET', `/api/play/runs/${hw.id}`));
  ok(await call('k1', 'POST', `/api/play/runs/${hw.id}/answer`, { item_id: r.items[0].id, answer: 'goes' }));
  ok(await call('k1', 'POST', `/api/play/runs/${hw.id}/answer`, { item_id: r.items[0].id, answer: 'go' }));
  const p = ok(await call('parent', 'GET', '/api/report/' + report.link.split('/').pop()));
  assert.deepEqual(p.homework, { done: 1, total: 2 });
});

test('the next lesson can start from what the group got wrong, and each child has a history', async () => {
  const g = ok(await call('t', 'GET', `/api/tutor/groups/${group}`));
  assert.ok(g.mistakes > 0); assert.equal(g.run, null); assert.equal(g.runs.length, 3);
  ok(await call('t', 'POST', '/api/tutor/lessons/draft', { group_id: group, mistakes: true, lang: 'en' }));
  assert.match(seen.at(-1).content, /<mistakes>[^]*wrote: goes \| right: went[^]*<\/mistakes>/);
  const leo = g.students.find((s) => s.nickname === 'Leo'), s = ok(await call('t', 'GET', `/api/tutor/students/${leo.id}`));
  assert.deepEqual(s.runs.map((r) => [r.kind, r.right, r.total]), [['homework', 0, 2], ['live', 4, 4]]);
  assert.equal((await call('t2', 'GET', `/api/tutor/students/${leo.id}`)).status, 404);
});

test('a shared lesson can be looked at without an account and copied with one', async () => {
  const { link } = ok(await call('t', 'POST', `/api/tutor/lessons/${lesson}/share`)), tok = link.split('/l/')[1];
  const p = await call('visitor', 'GET', '/api/shared/' + tok);
  assert.deepEqual([ok(p).title, p.data.teacher, p.data.items.length], ['Past', 'Aysel', 4]);
  assert.doesNotMatch(JSON.stringify(p.data), /didn't go/);
  assert.equal((await call('visitor', 'POST', `/api/shared/${tok}/copy`)).status, 401);
  const copy = ok(await call('t2', 'POST', `/api/shared/${tok}/copy`)).id;
  assert.equal(ok(await call('t2', 'GET', `/api/tutor/lessons/${copy}`)).items[1].answers[0], "didn't go");
});

test('without the AI a lesson still works: ready-made lessons, a plain note, and a daily limit', async () => {
  for (let i = 0; i < 12; i++) await call('t', 'POST', '/api/tutor/lessons/draft', { text: 'again' });
  refuses(await call('t', 'POST', '/api/tutor/lessons/draft', { text: 'again' }), 429, 'ai_limit');
  const { ready } = ok(await call('t', 'GET', '/api/tutor/home'));
  if (ready.length) ok(await call('t', 'POST', '/api/tutor/ready/' + ready[0].slug, { lang: 'az' }));
  assert.equal((await call('t', 'POST', '/api/tutor/ready/nope', {})).status, 404);
  const id = ok(await call('t', 'POST', `/api/tutor/groups/${group}/runs`, { lesson_id: lesson })).id;
  ok(await call('k3', 'POST', `/api/play/runs/${id}/answer`, { item_id: items[0].id, answer: 'went' }));
  ok(await call('t', 'POST', `/api/tutor/runs/${id}/finish`));
  const [r] = ok(await call('t', 'POST', `/api/tutor/runs/${id}/wrap`, { note_lang: 'en' })).reports;
  assert.equal(r.note, 'Today Zed and I practised "Past". Result: 1 of 4 exercises right.'); assert.deepEqual(r.homework, []);
});

test('the admin sees who really uses it and can give a new password', async () => {
  ok(await call('admin', 'POST', '/api/login', { email: 'a@x.com', password: 'adminpw' }));
  const [a, b] = ok(await call('admin', 'GET', '/api/admin/teachers'));
  assert.deepEqual([a.name, a.children, a.lessons, a.notes, a.opened], ['Aysel', 3, 2, 3, 1]); assert.ok(a.last > 0 && a.cost > 0);
  for (const [method, url] of [['GET', '/api/admin/teachers'], ['POST', `/api/admin/teachers/${b.id}/password`]]) assert.equal((await call('t', method, url)).status, 401);
  const { password } = ok(await call('admin', 'POST', `/api/admin/teachers/${b.id}/password`));
  refuses(await call('t2', 'GET', '/api/tutor/home'), 401, 'auth');
  refuses(await call('t2', 'POST', '/api/login', { email: 'two@example.com', password: 'longenough' }), 401, 'bad_login');
  ok(await call('t2', 'POST', '/api/login', { email: 'two@example.com', password }));
});

test('removing a child or a group removes everything about them', async () => {
  const g = ok(await call('t', 'GET', `/api/tutor/groups/${group}`)), leo = g.students.find((s) => s.nickname === 'Leo').id;
  const rows = () => Promise.all(['answers', 'reports', 'messages', 'games', 'students'].map(async (t) => (await app.sql(`SELECT COUNT(*) n FROM ${t} WHERE ${t === 'students' ? 'id' : 'student_id'}=$1`, leo))[0].n));
  assert.ok((await rows()).every((n) => n > 0));
  assert.equal((await call('t2', 'DELETE', `/api/tutor/students/${leo}`)).status, 404);
  ok(await call('t', 'DELETE', `/api/tutor/students/${leo}`));
  assert.deepEqual(await rows(), [0, 0, 0, 0, 0]);
  assert.equal((await call('k1', 'GET', '/api/play/me')).status, 401);
  assert.equal((await call('parent', 'GET', '/api/report/' + report.link.split('/').pop())).status, 404);
  ok(await call('t', 'DELETE', `/api/tutor/groups/${group}`));
  assert.equal((await call('k2', 'GET', '/api/play/me')).status, 401);
  assert.deepEqual(await app.sql('SELECT id FROM runs WHERE class_id=$1', group), []);
});
