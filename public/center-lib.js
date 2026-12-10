// Shared by the pages of the education centre (center.html, center-level.html, center-mission.html).
// A child's mission progress lives in this browser only (localStorage): no account, nothing sent to the server.
import { api, t, getLang, applyI18n, toggleLang, esc, $, langHtml } from '/common.js';

export const pick = (v) => (v && (v[getLang()] || v.en || v.az)) || '';
export const pickList = (v) => (v && (v[getLang()] || v.en || v.az)) || [];
export const fmt = (s, vars) => s.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
// Teacher preview (?preview=1): every level and mission is open and nothing is saved, so a teacher can show any mission in class.
export const preview = new URLSearchParams(location.search).has('preview');
export const pq = preview ? '?preview=1' : '';

// What every page of the centre does first: its texts, the language button and the preview banner.
export function startPage() {
  applyI18n(); $('#lang').innerHTML = langHtml(); $('#lang').onclick = toggleLang;
  $('#previewBar').hidden = !preview;
}
// For a signed-in teacher or admin the "join a class" link of the top bar leads to their own rooms. Returns whether the viewer is one of them.
export function staffNav(viewer) {
  const staff = viewer.role === 'teacher' || viewer.role === 'admin';
  if (staff) { $('#navJoin').href = viewer.role === 'admin' ? '/admin.html' : '/teacher.html'; $('#navJoin').textContent = t('c_myRooms'); }
  return staff;
}
// Leaving for another page: the promise never settles, so a page that awaits it does not run the rest of its code.
export const leave = (url) => { location = url; return new Promise(() => {}); };
// One whole level from the server. A level that does not exist leads back to the hub.
export async function loadLevel(id) {
  try { return await api('/api/center/' + encodeURIComponent(id)); } catch { return leave('/center'); }
}

const KEY = 'center.v1';
let mem = null;
function read() {
  if (mem) return mem;
  try { mem = JSON.parse(localStorage.getItem(KEY)); } catch {}
  if (!mem || typeof mem !== 'object' || Array.isArray(mem)) mem = {};
  if (!mem.m || typeof mem.m !== 'object') mem.m = {};
  return mem;
}
const write = () => { try { localStorage.setItem(KEY, JSON.stringify(mem)); } catch {} };
const entry = (level, mission) => read().m[`${level}/${mission}`];
export const starsOf = (level, mission) => (preview ? 0 : Math.min(3, Math.max(0, +entry(level, mission)?.s || 0)));
// Keeps the best result: replaying a mission never loses stars.
export function saveStars(level, mission, stars) {
  if (preview || starsOf(level, mission) >= stars) return;
  read().m[`${level}/${mission}`] = { s: stars, t: Date.now() }; write();
}
// The name on the certificate: typed by the child, kept on this device, never sent anywhere.
export const getName = () => String(read().name || '');
export const setName = (n) => { read().name = String(n).slice(0, 40); write(); };
export const hasProgress = () => !preview && Object.keys(read().m).length > 0;
export function resetProgress() { mem = { m: {} }; write(); }

// No mistakes: 3 stars. One or two: 2 stars. More: 1 star. A mission is always finished in the end, so nobody gets stuck.
export const starsFor = (mistakes) => (mistakes === 0 ? 3 : mistakes <= 2 ? 2 : 1);
export const quickOf = (level) => level.missions.filter((m) => m.type === 'quick');
export const sideOf = (level) => level.missions.filter((m) => m.type === 'offline');
// level: {id, missions: [{id, type}]}. prev: the level before it as {id, quick: [mission ids]}, or null for the first level.
// A level opens when every mission on the path of the level before it is done; its own path is walked in order.
export function levelState(level, prev) {
  const quick = quickOf(level);
  const done = quick.filter((m) => starsOf(level.id, m.id) > 0).length;
  const when = Math.max(0, ...quick.map((m) => +entry(level.id, m.id)?.t || 0));
  return { quick: quick.length, done, pct: quick.length ? Math.round((done / quick.length) * 100) : 0,
    stars: level.missions.reduce((a, m) => a + starsOf(level.id, m.id), 0), max: level.missions.length * 3,
    complete: !preview && quick.length > 0 && done === quick.length, when,
    unlocked: preview || !prev || prev.quick.every((id) => starsOf(prev.id, id) > 0) };
}
// The first mission on the path that is not done yet (the one the child plays next), or undefined when the path is finished.
export const currentQuick = (level) => quickOf(level).find((m) => starsOf(level.id, m.id) === 0);
export function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

// ---------- markup that more than one page draws ----------
export const badge = (emoji, got) => `<div class="badge ${got ? 'got' : ''}" aria-hidden="true">${esc(emoji)}</div>`;
export const agePill = (age) => `<span class="pill lvp">${esc(fmt(t('c_agesFmt'), { a: age.min, b: age.max }))}</span>`;
export const minPill = (m) => (m.minutes ? `<span class="pill soft">${esc(fmt(t('c_min'), { n: m.minutes }))}</span>` : '');
export const pills = (m) => `<span class="pill soft">${esc(t('mt_' + m.type))}</span>${minPill(m)}`;
// For a child who is in a room right now: the way back to it.
export const roomBtn = (student) => `<a class="btn" href="/student.html">${esc(fmt(t('c_aiContinue'), { room: student.room }))}</a>`;
// A material as a card. The hub passes the level too: there the card carries the accent and the pill of its level.
export const matCard = (m, href, level) => `<a class="mat ${level ? 'lv' + level.order : ''}" href="${href}"><div class="mt"><span class="ico" aria-hidden="true">${esc(m.emoji)}</span><b>${esc(pick(m.title))}</b></div>
  <span class="muted">${esc(pick(m.summary))}</span><div class="metas">${level ? `<span class="pill lvp">${esc(level.emoji)} ${esc(pick(level.title))}</span>` : ''}${pills(m)}</div></a>`;
