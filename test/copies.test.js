// Two copies of the app on one database, as on Vercel: whatever reaches one copy must count for people served by the other, every stream
// ends by itself after a while and is opened again by the browser, and a copy can disappear at any moment.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { fakeAnthropic, startApp, sleep } from './helpers.js';

const CHOICE = { id: 'choice1', type: 'choice', q: 'I ___ home.', options: ['go', 'went', 'gone'], answers: ['went'], hint: '', why: '' };
const GAP = { id: 'gap0001', type: 'gap', q: 'I ___ (go) home.', answers: ['went'], hint: 'past', why: '' };
const BEAT = 300, LIFE = 1500; // how often a copy says "still here", and how long one stream lasts in the tests about that
let app, call, bases, asked = 0; const pages = [], apps = [];
const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const post = (copy, who, url, body = {}, method = 'POST') => fetch(bases[copy] + url, { method, headers: { 'Content-Type': 'application/json', cookie: app.jar[who] }, body: JSON.stringify(body) })
  .then(async (r) => ({ status: r.status, data: await r.json().catch(() => null) }));
// What a browser's EventSource does: opens the stream again after it ended, and says which id it had.
function page(copy, who, url) {
  const p = { events: [], opened: 0, gaps: 0, closed: false, copy }; let stop, id = '';
  (async () => {
    while (!p.closed) {
      stop = new AbortController();
      try {
        const r = await fetch(bases[p.copy] + url, { headers: { cookie: app.jar[who], ...(id ? { 'Last-Event-ID': id } : {}) }, signal: stop.signal });
        if (r.status !== 200 || !r.headers.get('content-type')?.startsWith('text/event-stream')) { p.closed = true; p.status = r.status; break; }
        p.opened++; let text = '';
        for await (const part of r.body.pipeThrough(new TextDecoderStream())) {
          text += part; let cut;
          while ((cut = text.indexOf('\n\n')) >= 0) {
            for (const line of text.slice(0, cut).split('\n')) { if (line.startsWith('id: ')) id = line.slice(4); if (line.startsWith('data: ')) p.events.push(JSON.parse(line.slice(6))); }
            text = text.slice(cut + 2);
          }
        }
        p.gaps++;
      } catch { /* closed by the test, or the copy is gone */ }
      await sleep(150);
    }
  })();
  p.close = () => { p.closed = true; stop.abort(); }; pages.push(p);
  p.has = (type, more = () => true) => p.events.find((e) => e.type === type && more(e));
  p.wait = async (type, more, ms = 4000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) { const e = p.has(type, more); if (e) return e; } assert.fail(`no "${type}" after ${ms} ms: ${JSON.stringify(p.events).slice(0, 600)}`); };
  p.until = async (test, ms = 6000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (await test(p)) return; assert.fail('waited in vain'); };
  return p;
}
async function newGroup(name, kids) {
  const id = ok(await call('t', 'POST', '/api/tutor/groups', { name, consent: true })).id, { invite } = ok(await call('t', 'GET', '/api/tutor/groups/' + id));
  for (const k of kids) ok(await call(k, 'POST', '/api/join', { invite, nickname: k }));
  return { id, invite, kid: async (k) => ok(await call('t', 'GET', '/api/tutor/groups/' + id)).students.find((s) => s.nickname === k) };
}
async function newRoom(name, kids) {
  const course = ok(await call('t', 'POST', '/api/courses', { title: 'C', levels: [{ title: 'L', task: 'T', output: 'chat' }] })).id;
  const id = ok(await call('t', 'POST', '/api/classes', { name, consent: true, course_id: course })).id; ok(await call('t', 'PATCH', '/api/classes/' + id, { live: true }));
  const { invite } = ok(await call('t', 'GET', '/api/classes/' + id));
  for (const k of kids) ok(await call(k, 'POST', '/api/join', { invite, nickname: k }));
  return { id, invite };
}
const lesson = async (items) => ok(await call('t', 'POST', '/api/tutor/lessons', { title: 'L', items })).id;

async function start(env) {
  const fake = fakeAnthropic({ tutor: async (kind) => { asked++; await sleep(300); return kind === 'wrap' ? { note: 'n', weak: [], homework: [CHOICE] } : { title: 'T', passage: '', items: [CHOICE] }; } });
  apps.push(app = await startApp(fake, { BEAT_MS: BEAT, SESSION_GRACE_MS: 1200, ...env }, { copies: 2 })); ({ call, bases } = app);
  ok(await call('t', 'POST', '/api/signup', { name: 'Tea', email: 't@example.com', password: 'longenough' }));
}
before(() => start({ STREAM_MS: LIFE })); // the first two tests
after(() => { pages.forEach((p) => p.close()); return Promise.all(apps.map((a) => a.stop())); });

test('a stream that ends after its time comes back unnoticed, a page that is closed is noticed', async () => {
  const g = await newGroup('Two', ['leo', 'nia']), leo = (await g.kid('leo')).id;
  const tutor = page(0, 't', `/api/classes/${g.id}/events`); await tutor.until((p) => p.opened);
  const a = page(1, 'leo', '/api/student/events'), b = page(1, 'nia', '/api/student/events'); await tutor.wait('presence', (e) => e.student_id === leo);
  await a.until((p) => p.gaps >= 2 && p.opened >= 3, 9000); // opened again and again
  assert.ok(tutor.gaps >= 1, 'the tutor\'s stream as well');
  assert.equal(tutor.has('presence', (e) => !e.online), undefined, 'nobody was shown as offline meanwhile'); assert.equal((await g.kid('leo')).online, true);
  assert.deepEqual((await app.sql("SELECT COUNT(*) n FROM pages WHERE kind='student' AND ref=$1", leo))[0].n, 1, 'one page is counted once');
  a.close(); await a.until(async () => !(await g.kid('leo')).online, 2000); // a page that is really closed (the event itself may fall into a gap of the tutor's stream)
  assert.equal((await g.kid('nia')).online, true); b.close(); tutor.close();
});

test('a call goes on while streams are renewed, and across copies', async () => {
  const g = await newGroup('Call', ['ada']); ok(await call('t', 'POST', `/api/classes/${g.id}/call`, { open: true }));
  const tutor = page(0, 't', `/api/classes/${g.id}/call/events`), me = (await tutor.wait('welcome')).id;
  const child = page(1, 'ada', '/api/student/call/events'), hello = await child.wait('welcome'); assert.deepEqual(hello.peers.map((p) => p.id), [me]);
  await tutor.wait('join', (e) => e.peer.id === hello.id);
  // Messages sent all the time, also while the other side is between two streams: every one arrives, in order.
  let n = 0;
  while (child.gaps < 2 || child.opened < 3) { ok(await post(n % 2, 't', '/api/call/signal', { peer: me, to: hello.id, data: { n: n++ } })); await sleep(15); assert.ok(n < 600); }
  await child.wait('signal', (e) => e.data.n === n - 1);
  assert.deepEqual(child.events.filter((e) => e.type === 'signal').map((e) => e.data.n), Array.from({ length: n }, (_, i) => i));
  const again = child.events.filter((e) => e.type === 'welcome'); assert.ok(again.length >= 3); assert.ok(again.slice(1).every((w) => w.resumed && w.id === hello.id), 'the same place every time');
  assert.equal(tutor.has('leave'), undefined); assert.equal(child.has('leave'), undefined);
  ok(await post(1, 'ada', '/api/call/state', { peer: hello.id, mic: true })); await tutor.wait('peer', (e) => e.peer.mic === true);
  child.close(); await tutor.wait('leave', (e) => e.id === hello.id);
  ok(await call('t', 'POST', `/api/classes/${g.id}/call`, { open: false })); await tutor.wait('ended'); tutor.close();
});

test('a lesson works the same when the tutor and the child are on different copies', async () => {
  await start({}); // from here on no stream ends by itself
  const g = await newGroup('One', ['mia']), mia = (await g.kid('mia')).id;
  const tutor = page(0, 't', `/api/classes/${g.id}/events`); await tutor.until((p) => p.opened);
  const child = page(1, 'mia', '/api/student/events'); await tutor.wait('presence', (e) => e.student_id === mia && e.online);
  const { id: run } = ok(await post(0, 't', `/api/tutor/groups/${g.id}/runs`, { lesson_id: await lesson([CHOICE, GAP]) })); await child.wait('run');
  ok(await post(1, 'mia', '/api/play/at', { run_id: run, item_id: 'gap0001' })); await tutor.wait('at', (e) => e.item_id === 'gap0001');
  ok(await post(1, 'mia', '/api/play/hand', { up: true })); await tutor.wait('hand', (e) => e.up);
  ok(await post(1, 'mia', '/api/student/attention', { away: 'tab' })); await tutor.wait('attention', (e) => e.away === 'tab');
  assert.equal(ok(await post(1, 'mia', `/api/play/runs/${run}/answer`, { item_id: 'choice1', answer: 'went' })).state, 'right');
  assert.equal((await tutor.wait('answer')).cell.state, 'right');
  for (const copy of [0, 1]) { // the tutor's page may ask either copy
    const [row] = (await (await fetch(`${bases[copy]}/api/tutor/runs/${run}`, { headers: { cookie: app.jar.t } })).json()).rows;
    assert.deepEqual([row.online, row.hand, row.away, row.at.item_id, row.right], [true, true, 'tab', 'gap0001', 1]);
  }
  child.close(); await tutor.wait('presence', (e) => !e.online); assert.equal((await g.kid('mia')).online, false);
  tutor.close();
});

test('a long event arrives whole and in its turn', async () => {
  const room = await newRoom('Show', ['zed']), child = page(1, 'zed', '/api/student/events'); await child.until((p) => p.opened);
  const html = '<p>' + 'ö€😀'.repeat(20000) + '</p>', { id } = ok(await post(0, 'zed', '/api/games', { title: 'Big', html }));
  ok(await post(0, 't', `/api/games/${id}/showcase`)); ok(await post(0, 't', '/api/classes/' + room.id, { paused: true }, 'PATCH'));
  assert.equal((await child.wait('showcase')).game.html, html); await child.wait('state');
  assert.ok(child.events.findIndex((e) => e.type === 'showcase') < child.events.findLastIndex((e) => e.type === 'state')); child.close();
});

test('the same button pressed twice at once, with one press on each copy, does one thing', async () => {
  const g = await newGroup('Twice', ['ivy']), l = await lesson([GAP, CHOICE]), both = (who, url, body) => Promise.all([0, 1].map((c) => post(c, who, url, body)));
  const [r1, r2] = (await both('t', `/api/tutor/groups/${g.id}/runs`, { lesson_id: l })).map(ok); assert.equal(r1.id, r2.id, 'one lesson starts');
  const [a1, a2] = (await both('ivy', `/api/play/runs/${r1.id}/answer`, { item_id: 'gap0001', answer: 'goed' })).map(ok);
  assert.deepEqual([a1.state, a2.state], ['retry', 'retry'], 'one of the two tries is used');
  app.jar.new1 = app.jar.new2 = '';
  const joined = await Promise.all([0, 1].map((c) => post(c, 'new' + (c + 1), '/api/join', { invite: g.invite, nickname: c ? 'Tom' : 'tom' }))); joined.forEach(ok);
  assert.equal(ok(await call('t', 'GET', '/api/tutor/groups/' + g.id)).students.length, 2, 'one new child');
  ok(await call('t', 'POST', `/api/tutor/runs/${r1.id}/finish`)); const before = asked, wraps = await both('t', `/api/tutor/runs/${r1.id}/wrap`, { note_lang: 'en' });
  assert.deepEqual(wraps.map((r) => r.status).sort(), [200, 409]); assert.equal(asked - before, 1, 'the notes are written once');
  const given = (await both('t', `/api/tutor/runs/${r1.id}/homework`)).map((r) => ok(r).given); assert.deepEqual(given.sort(), [0, 1]);
  assert.equal(ok(await call('ivy', 'GET', '/api/play/me')).homework.length, 1);
  const most = await Promise.all(Array.from({ length: 8 }, (_, i) => post(i % 2, 't', '/api/tutor/lessons/draft', { text: 'past simple' })));
  assert.equal(most.filter((r) => r.status === 200).length, 2, 'two requests to the AI at a time, not two on each copy');
});

// Holds a lock, so that whatever needs it waits exactly there; returns what lets it go.
async function hold(sql, ...values) {
  const c = new pg.Client(app.databaseUrl); await c.connect(); await c.query('BEGIN'); await c.query(sql, values);
  return async () => { await c.query('COMMIT'); await c.end(); };
}
const waiting = async () => { for (let i = 0; i < 100; i++, await sleep(20)) { const [w] = await app.sql("SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'"); if (w) return w.pid; } assert.fail('nothing waits'); };

test('a database connection lost in the middle of something stops only that', async () => {
  const g = await newGroup('Cut', []), free = await hold('SELECT 1 FROM classes WHERE id=$1 FOR UPDATE', g.id), stopped = app.apps.map(() => false);
  app.apps.forEach((a, i) => a.child.on('exit', () => { stopped[i] = true; }));
  const join = call('cut', 'POST', '/api/join', { invite: g.invite, nickname: 'cut' });
  await app.sql('SELECT pg_terminate_backend($1)', await waiting()); assert.equal((await join).status, 500); await free(); await sleep(100);
  assert.deepEqual(stopped, [false, false]); ok(await call('cut', 'POST', '/api/join', { invite: g.invite, nickname: 'cut' }));
});

test('a page closed while it opens is not there afterwards', async () => {
  const g = await newGroup('Ghost', ['kai']), free = await hold('LOCK TABLE sessions IN ACCESS EXCLUSIVE MODE');
  const child = page(1, 'kai', '/api/student/events'); await waiting(); child.close(); await sleep(100); await free();
  await sleep(BEAT * 2); assert.equal((await app.sql("SELECT COUNT(*) n FROM pages WHERE kind='student' AND room=$1", g.id))[0].n, 0); assert.equal((await g.kid('kai')).online, false);
  // the same for a second tab in a call: the place is free, and the others do not keep the picture of the first tab
  const room = await newRoom('Tile', ['uma']), url = `/api/classes/${room.id}`; ok(await call('t', 'POST', url + '/call', { open: true }));
  const tutor = page(0, 't', url + '/call/events'); await tutor.wait('welcome');
  const first = page(1, 'uma', '/api/student/call/events'), { id } = await first.wait('welcome'); await tutor.wait('join');
  const unlock = await hold('SELECT 1 FROM calls WHERE class_id=$1 FOR UPDATE', room.id), second = page(1, 'uma', '/api/student/call/events');
  await waiting(); second.close(); await sleep(100); first.close(); await unlock();
  await tutor.wait('leave', (e) => e.id === id);
  await tutor.until(async () => (await app.sql('SELECT COUNT(*) n FROM peers WHERE class_id=$1', room.id))[0].n === 1, 3000); tutor.close();
});

test('a room closes without its teacher even when nobody wrote down that they left, a group never does', async () => {
  const room = await newRoom('Alone', []), g = await newGroup('Open', []), live = async (id) => (await app.sql('SELECT live,left_at FROM classes WHERE id=$1', id))[0];
  const watch = page(0, 't', `/api/classes/${room.id}/events`), group = page(1, 't', `/api/classes/${g.id}/events`); await watch.until((p) => p.opened); await group.until((p) => p.opened);
  await sleep(1200 + BEAT * 2); assert.deepEqual(await live(room.id), { live: 1, left_at: null }, 'open while the teacher is there');
  watch.close(); await watch.until(async () => (await live(room.id)).left_at !== null, 2000); await app.sql('UPDATE classes SET left_at=NULL WHERE id=$1', room.id); // as if the copy had stopped before it
  await watch.until(async () => (await live(room.id)).live === 0, 4000);
  group.close(); await sleep(BEAT * 2); assert.deepEqual(await live(g.id), { live: 1, left_at: null });
});

test('odd numbers are rounded, not refused', async () => {
  const room = await newRoom('Odd', ['noa']), limit = async () => ok(await call('t', 'GET', '/api/classes/' + room.id)).daily_limit;
  for (const [sent, kept] of [[2.6, 3], [1e10, 10000], ['x', 30], [-4, 1]]) { ok(await call('t', 'PATCH', '/api/classes/' + room.id, { daily_limit: sent })); assert.equal(await limit(), kept); }
  const [{ id, level }] = await app.sql('SELECT s.id,l.id level FROM students s JOIN classes c ON c.id=s.class_id JOIN levels l ON l.course_id=c.course_id WHERE c.id=$1', room.id);
  ok(await call('t', 'POST', `/api/students/${id}/progress`, { level_id: level, action: 'pass', stars: 2.5 }));
  assert.equal((await app.sql('SELECT stars FROM progress WHERE student_id=$1', id))[0].stars, 3);
});

// The last test: it stops the second copy.
test('a copy that disappears: its children go offline, its room closes, its place at the AI is free again', async () => {
  const room = await newRoom('Gone', ['kim']), kim = ok(await call('t', 'GET', '/api/classes/' + room.id)).students[0].id;
  const watch = page(0, 't', `/api/classes/${room.id}/events`); await watch.until((p) => p.opened);
  const child = page(1, 'kim', '/api/student/events'); await watch.wait('presence', (e) => e.online);
  app.apps[1].child.kill('SIGKILL'); child.close();
  await watch.wait('presence', (e) => e.student_id === kim && !e.online, BEAT * 3 + 2000);
  // the tutor closes the page; the room is closed for everybody a moment later, whoever asks first
  watch.close(); await sleep(1200 + 500);
  const r = await post(0, 'kim', '/api/student/attention', { away: null }); assert.equal(r.status, 401);
  assert.equal((await app.sql('SELECT live FROM classes WHERE id=$1', room.id))[0].live, 0);
});
