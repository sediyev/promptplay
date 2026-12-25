// What every copy of the app must know at the same moment. On Vercel two people in one lesson can be served by two copies, which share
// nothing but the database, so live events, who is online, places in a call and limits all go through it.
//   events    publish() sends an event with Postgres NOTIFY; every copy with open pages hears it (LISTEN) and passes it on to its own
//   pages     one row per open live page. Its copy confirms it every BEAT; a row that nobody confirmed for FRESH is a page that is gone
//   mail      events for one person in a call: kept until delivered, so none is lost while a stream reconnects
import crypto from 'node:crypto';
import { waitUntil } from '@vercel/functions';
import { one, all, run, insert, tx, now, listener } from './db.js';

const BEAT = +process.env.BEAT_MS || 15000;
export const FRESH = BEAT * 3;
// Vercel ends every request after a time (maxDuration in vercel.json), so streams end by themselves a little before that. The browser
// opens a new one within a second and the page asks for what it may have missed.
const STREAM_MS = +process.env.STREAM_MS || 12.5 * 60000;
const frame = (ev) => `data: ${JSON.stringify(ev)}\n\n`;

// ---------- events ----------
// Channels: "t:<class>" the teacher's pages, "s:<class>" all students of a room, "u:<student>" one student, "c:<peer>" one place in a call.
const streams = new Set(), subs = new Map(); // subs: channel -> the streams of this copy
const LONG = 7000; // Postgres passes on at most 8000 bytes, so a longer event waits in the mail table and only its number is sent
async function tell(note) {
  const text = JSON.stringify(note);
  if (Buffer.byteLength(text) <= LONG) return run("SELECT pg_notify('live', ?)", text);
  const id = await insert('INSERT INTO mail(body,created) VALUES(?,?)', JSON.stringify(note.ev), now());
  await run("SELECT pg_notify('live', ?)", JSON.stringify({ to: note.to, long: id }));
}
export const publish = (channel, ev) => tell({ to: channel, ev });
export const hangUp = (channel) => tell({ to: channel, end: true });

async function deliver({ to, ev, long, mail, end }) {
  if (!subs.has(to)) return;
  if (long) { const m = await one('SELECT body FROM mail WHERE id=?', long); if (!m) return; ev = JSON.parse(m.body); }
  if (ev) for (const s of subs.get(to) ?? []) s.write(frame(ev));
  if (mail) await handOver(to.slice(2));
  if (end) for (const s of [...subs.get(to) ?? []]) s.end();
}
let order = Promise.resolve(); // one event after the other, or a long one could be overtaken
const next = (fn) => { order = order.then(fn).catch((e) => console.error('live event:', e.message)); };

// The connection that hears the events, open while this copy has open pages. When it breaks, events may have been missed:
// the streams end, and the pages come back and ask for everything.
let ear = null;
function listen() {
  if (ear) return ear.ready;
  const me = ear = {};
  me.ready = (async () => {
    const c = await listener();
    c.on('notification', (m) => next(() => deliver(JSON.parse(m.payload))));
    c.on('end', () => { if (ear === me) { ear = null; restart(streams); } });
    await c.query('LISTEN live');
    return c;
  })();
  me.ready.catch(() => { if (ear === me) ear = null; });
  return me.ready;
}
const restart = (list) => { for (const s of [...list]) next(() => s.end(true)); }; // in turn as well: never while a message for it is on its way
let timer = null;
async function rest() { // no open pages: nothing to hear and nothing to confirm
  clearInterval(timer); timer = null;
  const old = ear; ear = null;
  try { await (await old?.ready)?.end(); } catch { /* it was broken already */ }
}

// ---------- open pages ----------
// `gone` is filled in by index.js: what to do when the last page of a student or a teacher, or somebody's place in a call, is gone,
// and (rooms) with the rooms whose teacher has been away too long.
export const gone = { student: async (_ref, _room) => {}, teacher: async (_ref, _room) => {}, call: async (_id, _since) => {}, rooms: async () => {} };
const isOpen = async (kind, ref) => !!await one('SELECT 1 FROM pages WHERE kind=? AND ref=? AND seen>? LIMIT 1', kind, ref, now() - FRESH);
export const teacherOnline = (classId) => isOpen('teacher', classId);
export const studentOnline = (id) => isOpen('student', id);
export const online = async (classId) => new Set((await all("SELECT DISTINCT ref FROM pages WHERE kind='student' AND room=? AND seen>?", classId, now() - FRESH)).map((r) => r.ref));

// Keeps one live stream open. `enter` runs before it starts and `leave` after it ended, or `pause` when the page is about to come back by
// itself. `row` is what the heartbeat confirms: { table, id }. The browser sends `id` back when it reconnects (Last-Event-ID).
async function open(res, channels, { row, first = '', enter, leave, pause }) {
  let waiting = [], left = false; // waiting: what came in before the answer could start
  const { promise, resolve } = Promise.withResolvers();
  waitUntil(promise); // on Vercel: this copy stays awake until the goodbye below is written down
  const s = { row, since: now(), inside: !enter, over: false, back: false, // inside: its row is in the database
    write: (text) => { if (waiting) waiting.push(text); else if (!res.writableEnded) res.write(text); },
    async end(back = false) {
      if (s.over) return;
      s.back = back; detach();
      if (back) await pause?.().catch((e) => console.error('pausing:', e.message));
      if (!waiting && !res.writableEnded) res.end(); // the browser opens the next one half a second later
    } };
  const detach = () => {
    s.over = true; streams.delete(s);
    for (const c of channels) { subs.get(c)?.delete(s); if (!subs.get(c)?.size) subs.delete(c); }
  };
  const bye = async () => {
    if (left) return; left = true; detach();
    try { if (s.inside && !s.back) await leave(); if (!streams.size) await rest(); } catch (e) { console.error('leaving:', e.message); } finally { resolve(); }
  };
  streams.add(s);
  for (const c of channels) { if (!subs.has(c)) subs.set(c, new Set()); subs.get(c).add(s); }
  timer ??= setInterval(() => beat().catch((e) => console.error('heartbeat:', e.message)), BEAT);
  res.on('close', bye);
  if (res.destroyed) { await bye(); return false; } // they left before this, while the database looked up who they are
  try {
    await listen();
    if (enter) { await enter(); if (left) await leave(); s.inside = true; } // left: the page was closed while the database answered
    if (left) return false;
  } catch (e) { await bye(); throw e; }
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' }).flushHeaders();
  res.write(`retry: 500\nid: ${row.id}\n${first}\n`);
  const early = waiting; waiting = null; early.forEach(s.write);
  if (s.over) res.end(); // signed out or removed meanwhile
  return !s.over;
}
// A page of a teacher (kind 'teacher', ref: the class) or a student (kind 'student', ref: the student). `arrived` runs when it is their first.
export async function openPage(req, res, channels, { kind, ref, room, arrived }) {
  const id = crypto.randomUUID(); let first;
  const open_ = await open(res, channels, { row: { table: 'pages', id },
    async enter() {
      await run('INSERT INTO pages(id,kind,ref,room,seen) VALUES(?,?,?,?,?)', id, kind, ref, room, now()); // first of all, so a page that closes right now sees this one
      first = !await one('SELECT 1 FROM pages WHERE kind=? AND ref=? AND seen>? AND id<>? LIMIT 1', kind, ref, now() - FRESH, id);
      await run('DELETE FROM pages WHERE id=? AND kind=? AND ref=?', String(req.get('Last-Event-ID') || ''), kind, ref); // the same page before it reconnected
    },
    async leave() { await run('DELETE FROM pages WHERE id=?', id); if (!await isOpen(kind, ref)) await gone[kind](ref, room); },
  });
  if (open_ && first) await arrived?.();
}

async function beat() {
  const t = now(), mine = [...streams];
  for (const s of mine) if (t - s.since > STREAM_MS) restart([s]); else s.write(': ping\n\n');
  for (const table of ['pages', 'peers']) {
    const here = mine.filter((s) => !s.over && s.inside && s.row.table === table); if (!here.length) continue;
    const known = new Set((await all(`UPDATE ${table} SET seen=? WHERE id=ANY(?) RETURNING id`, t, here.map((s) => s.row.id))).map((r) => r.id));
    restart(here.filter((s) => !known.has(s.row.id))); // this copy was asleep and another one took the page for gone: it comes back as a new one
  }
  (await ear?.ready)?.query('SELECT 1').catch(() => restart(streams)); // can it still hear?
  await sweep();
}
// One that fails does not stop the others.
export async function each(list, fn) { for (const x of list) try { await fn(x); } catch (e) { console.error('cleaning up:', e.message); } }
// Pages and places in a call that nobody confirms any more: the copy that held them stopped, or the browser never came back.
export async function sweep() {
  const old = now() - FRESH, lost = new Map((await all('DELETE FROM pages WHERE seen<? RETURNING kind,ref,room', old)).map((p) => [p.kind + p.ref, p]));
  await each(lost.values(), async (p) => { if (!await isOpen(p.kind, p.ref)) await gone[p.kind](p.ref, p.room); });
  await each(await all('SELECT id,since FROM peers WHERE seen<?', old), (p) => gone.call(p.id, p.since));
  await run('DELETE FROM mail WHERE created<?', now() - 60000); // delivered long ago
  await gone.rooms();
}

// ---------- mail for the people in a call ----------
export async function mailTo(peers, ev, end = false) {
  await Promise.all(peers.map(async (id) => {
    await run('INSERT INTO mail(peer,body,created) VALUES(?,?,?)', id, JSON.stringify(ev), now());
    await tell({ to: 'c:' + id, mail: true, end });
  }));
}
async function handOver(peer) {
  if (!subs.has('c:' + peer)) return;
  const post = await all('DELETE FROM mail WHERE peer=? RETURNING id,body', peer);
  for (const { body } of post.sort((a, b) => a.id - b.id)) for (const s of subs.get('c:' + peer) ?? []) s.write(`data: ${body}\n\n`);
}
// The stream of one place in a call; `welcome` is the first thing it says. While it reconnects, its mail waits.
export async function openPeer(res, id, { welcome, leave, pause }) {
  const ok = await open(res, ['c:' + id], { row: { table: 'peers', id }, first: frame(welcome), leave, pause });
  if (ok) next(() => handOver(id));
  return ok;
}

// ---------- limits ----------
// Allows `max` calls per key in `ms`. Keys can hold an address or an email, so only their hash is stored.
const hashed = (key) => crypto.createHash('sha256').update(key).digest('base64url');
export const limiter = (name, max, ms) => async (key) => (await one(`INSERT INTO tries(key,n,until) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET
    n=CASE WHEN tries.until<? THEN 1 ELSE tries.n+1 END, until=CASE WHEN tries.until<? THEN excluded.until ELSE tries.until END RETURNING n`,
  hashed(`${name} ${key}`), now() + ms, now(), now())).n <= max;
export const forget = (name, key) => run('DELETE FROM tries WHERE key=?', hashed(`${name} ${key}`));
// Books a place under every key of { key: most }, or returns null when one is full; call the result to give the places back.
// A place nobody gave back (the copy stopped half way) is free again after ten minutes.
export async function reserve(places) {
  const id = crypto.randomUUID(), keys = Object.keys(places), most = Object.values(places), t = now();
  const booked = await tx(async () => {
    await run('SELECT pg_advisory_xact_lock(7001, 1)'); // counting and booking are one step
    return run(`INSERT INTO busy(id,key,until) SELECT ?::text, key, ?::bigint FROM unnest(?::text[]) key
      WHERE NOT EXISTS (SELECT 1 FROM unnest(?::text[], ?::int[]) p(key, most) WHERE (SELECT COUNT(*) FROM busy b WHERE b.key=p.key AND b.until>?) >= p.most)`,
      id, t + 600000, keys, keys, most, t);
  });
  return booked ? () => run('DELETE FROM busy WHERE id=?', id) : null;
}
