// The tutor app: one page, five views, chosen by the address (#lesson=3, #group=2, #run=5, #child=9; nothing: home).
import { api as call0, teacherGate, t, getLang, initPage, toggleLang, addStrings, esc, $, onEvents, gameFrame, creationCard, toast } from '/common.js';
import { joinCall, inCall } from '/call.js';
import { TUTOR } from '/tutor-i18n.js';

addStrings(TUTOR);
initPage();
const me = await teacherGate();
if (me.role === 'admin') location.replace('/admin.html');
$('#who').textContent = me.name;
try { localStorage.setItem('hadAccount', '1'); } catch {}

const root = $('#root'), T = (k, o = {}) => Object.entries(o).reduce((s, [n, v]) => s.replaceAll(`{${n}}`, v), t(k));
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} } };
const E = (s) => esc(s), plural = (n) => (n === 1 ? t('tu_kid1') : T('tu_kids', { n }));
const MONTHS = { az: 'yan fev mar apr may iyn iyl avq sen okt noy dek', en: 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec' }; // not every browser knows Azerbaijani month names
const day = (ms) => { const d = new Date(ms); return `${d.getDate()} ${MONTHS[getLang()].split(' ')[d.getMonth()]}`; };
const api = async (url, method, body, more) => {
  try { return await call0(url, method, body, more); } catch (x) {
    if (x.status === 401) { location.replace('/login?next=' + encodeURIComponent('/app' + location.hash)); await new Promise(() => {}); }
    throw x.status ? x : Object.assign(x, { code: 'net' });
  }
};
const sorry = (x) => { if (!x.code) console.error(x); toast(t(x.code || 'try_again'), 'bad'); };

// ---------- moving around ----------
let view = 0, live = null, groupHint = +sessionStorage.getItem('forGroup') || 0; // groupHint: the group the next lesson is for
const forGroup = (id) => { groupHint = id || 0; try { sessionStorage.setItem('forGroup', groupHint); } catch {} };
let leave = null; // set by a view that can have something unsaved: saves it before the view goes away, false when that failed
let going = false; // the whole page is on its way out (reload, another site)
addEventListener('beforeunload', () => (going = true)); addEventListener('pageshow', () => (going = false));
addEventListener('pagehide', () => { going = true; leave?.(true); });
$('#lang').onclick = async () => { if ((await leave?.()) !== false) toggleLang(); };
$('#out').onclick = async () => { await leave?.(); await call0('/api/logout', 'POST'); location = '/'; };
const go = (hash) => { location.hash === '#' + hash ? show() : (location.hash = hash); };
const VIEWS = { lesson: lessonView, group: groupView, run: runView, child: childView };
async function show() {
  const [name, id] = location.hash.slice(1).split('='), mine = ++view, save = leave; leave = null;
  document.querySelectorAll('dialog.modal').forEach((d) => d.remove());
  root.className = 'page'; root.onclick = root.onchange = null;
  if (save) { if ((await save()) === false) leave ||= save; if (mine !== view) return; } // not saved (no connection): tried again on the next move
  try { await (VIEWS[name] && +id ? VIEWS[name](+id, () => mine === view) : homeView(() => mine === view)); } catch (x) {
    if (mine !== view) return;
    root.innerHTML = `<div class="busy"><p>${E(t(x.code || 'try_again'))}</p><a class="btn" href="#">${t('tu_back')}</a></div>`; if (!x.code) console.error(x);
    if (!location.hash) $('a', root).onclick = (e) => { e.preventDefault(); show(); }; // already at home: try again
  }
  if (mine === view) { scrollTo(0, 0); root.focus({ preventScroll: true }); }
}
addEventListener('hashchange', show);
// Buttons say what they do in data-a; every view gives its own list of actions.
const wire = (el, acts) => { el.onclick = (e) => { const b = e.target.closest('[data-a]'); if (b && el.contains(b) && acts[b.dataset.a]) { e.preventDefault(); acts[b.dataset.a](b, e); } }; };
const working = (text, sub) => `<div class="busy" role="status"><h2>${E(text)}</h2><div class="bar"></div><p class="muted">${E(sub)}</p></div>`;

function sheet(html, acts = {}, onClose) {
  const d = Object.assign(document.createElement('dialog'), { className: 'modal' });
  d.innerHTML = `<div class="sheet">${html}</div>`;
  d.onclose = () => { d.remove(); onClose?.(); };
  wire(d.firstChild, { close: () => d.close(), ...acts }); document.body.append(d); d.showModal();
  return d;
}
const ask = (title, text, yes) => new Promise((done) => {
  let ok = false;
  const d = sheet(`<h2>${E(title)}</h2>${text ? `<p>${E(text)}</p>` : ''}<div class="row wrapx" style="justify-content:flex-end"><button class="ghost" data-a="close">${t('tu_cancel')}</button><button data-a="yes">${E(yes)}</button></div>`, { yes: () => { ok = true; d.close(); } }, () => done(ok));
});
function snack(text, undo) {
  $('.snack')?.remove();
  const s = Object.assign(document.createElement('div'), { className: 'snack' }); s.setAttribute('role', 'status');
  const b = Object.assign(document.createElement('button'), { textContent: t('tu_undo'), onclick: () => { s.remove(); undo(); } });
  s.append(text, b); document.body.append(s); setTimeout(() => s.remove(), 7000);
}
async function copy(text) { try { await navigator.clipboard.writeText(text); } catch { const i = document.createElement('textarea'); i.value = text; (document.querySelector('dialog[open]') || document.body).append(i); i.select(); document.execCommand('copy'); i.remove(); } toast(t('tu_copied'), 'ok'); }
const wa = (text) => 'https://wa.me/?text=' + encodeURIComponent(text);
const linkRow = (link, msg) => `<div class="linkrow"><input readonly value="${E(link)}" aria-label="${E(t('tu_invite'))}" onclick="this.select()"><button data-a="copy" data-text="${E(link)}">${t('tu_copy')}</button><a class="btn wa" target="_blank" rel="noopener" href="${E(wa(msg + ' ' + link))}">${t('tu_wa')}</a></div>`;
const copyAct = { copy: (b) => copy(b.dataset.text) };

// The live stream of one group stays open while the tutor is on its pages, and during a call.
let stream = null, streamId = 0, onLive = null;
function listen(groupId, handler) {
  onLive = handler;
  if (streamId === groupId) return;
  stream?.close(); streamId = groupId;
  if (!groupId) return (stream = null);
  const es = (stream = onEvents(`/api/classes/${groupId}/events`, (e) => onLive?.(e)));
  es.onopen = catchUp;
  es.onerror = () => { if (es.readyState === EventSource.CLOSED) setTimeout(() => { if (stream === es) { streamId = 0; listen(groupId, onLive); catchUp(); } }, 4000); }; // refused (the site restarts, or signed out): the browser does not try again by itself
}
// Nothing is sent again after a gap (a phone that showed WhatsApp, a sleeping laptop), so the page asks for everything once more.
const catchUp = () => onLive?.({ type: 'room' });
document.addEventListener('visibilitychange', () => { if (!document.hidden) catchUp(); });
const unlisten = () => { onLive = null; if (!inCall()) { stream?.close(); stream = null; streamId = 0; } };
const later = (fn, ms = 250) => { let h; return () => { clearTimeout(h); h = setTimeout(fn, ms); }; };

async function startCall(groupId) {
  if (inCall()) return;
  try { await api(`/api/classes/${groupId}/call`, 'POST', { open: true }); } catch (x) { return sorry(x); }
  await joinCall({ events: `/api/classes/${groupId}/call/events`, teacher: true, classId: groupId, me: { name: me.name, avatar: '🧑‍🏫' }, mic: true, cam: true, mount: null, onLeave: () => {} });
}

// ---------- home: one box ----------
let newest = 0; // the newest lesson this page knows of
const opts = { count: 10, build: false, ...JSON.parse(store.get('lessonOpts') || '{}') };
async function homeView(alive) {
  unlisten();
  const d = await api('/api/tutor/home'); if (!alive()) return;
  const waiting = store.get('draftTopic'), topic = waiting || sessionStorage.getItem('topic') || '';
  let subject = 'all', all = false;
  if (!d.groups.some((g) => g.id === groupHint)) forGroup(0);
  root.innerHTML = `
    <section class="card maker"><h1><label for="topic" style="all:unset">${t('tu_ask')}</label></h1>
      <textarea id="topic" placeholder="${E(t('tu_ph'))}" maxlength="12000">${E(topic)}</textarea>
      <div class="opts"><span class="row wrapx">${t('tu_questions')} <span class="pick3" role="group" aria-label="${t('tu_questions')}">${[6, 10, 15].map((n) => `<button data-a="count" data-n="${n}" aria-pressed="${n === opts.count}">${n}</button>`).join('')}</span></span>
        ${d.groups.length ? `<label>${t('tu_for')} <select id="fg"><option value="0">${t('tu_anygroup')}</option>${d.groups.map((g) => `<option value="${g.id}" ${g.id === groupHint ? 'selected' : ''}>${E(g.name)}</option>`).join('')}</select></label>` : ''}
        <label>${t('tu_hints')} <select id="hl"><option value="az">Azərbaycanca</option><option value="en">English</option></select></label>
        <label><input type="checkbox" id="bl" ${opts.build ? 'checked' : ''}> ${t('tu_build')}</label></div>
      <button class="xl" data-a="make">${t('tu_make')}</button><p class="muted" style="text-align:center;margin:.6rem 0 0" id="coming" role="status">${t('tu_check')}</p><p style="text-align:center;margin:.3rem 0 0"><button class="link" data-a="own">${t('tu_own')}</button></p></section>
    <div class="sec"><h2>${t('tu_groups')}</h2></div><div class="tiles2">${d.groups.map((g) => `<a class="tile2 ${g.live ? 'livecard' : ''}" href="#${g.live && !g.alerts ? `run=${g.live.id}` : `group=${g.id}`}"><b>${E(g.name)}</b>
        ${g.alerts ? `<span class="pill live">⚠️ ${t('tu_alertHead')}</span> ` : ''}${g.live ? `<span class="pill live">● ${t('tu_liveNow')}</span> ` : ''}<span class="muted">${g.students.length ? `${g.students.slice(0, 6).map((s) => E(s.avatar)).join('')} ${plural(g.students.length)}` : t('tu_noKids')}${g.online ? ` · <span class="dot on"></span> ${T('tu_online', { n: g.online })}` : ''}</span></a>`).join('')}
      <button class="tile2 new" data-a="newGroup">${t('tu_newGroup')}</button></div>
    <div id="mineBox"></div>
    <div class="sec"><h2>${t('tu_ready')}</h2></div><p class="muted" style="margin-top:0">${t('tu_readySub')}</p><div class="pick3" id="subj" role="group" style="margin-bottom:.8rem"></div><div class="tiles2" id="ready"></div>
    <details class="more" style="margin-top:2rem"><summary>${t('tu_more')}</summary><div class="tiles2">
      <a class="tile2" href="/library.html"><b>${t('tu_courses')}</b><span class="muted">${t('tu_coursesSub')}</span></a><a class="tile2" href="/teacher.html"><b>${t('tu_rooms')}</b></a>
      <a class="tile2" href="/center"><b>${t('tu_center')}</b><span class="muted">${t('tu_centerSub')}</span></a></div></details>`;
  $('#hl').value = opts.lang || getLang();
  const drawReady = () => {
    $('#subj').innerHTML = ['all', 'english', 'computers'].map((s) => `<button data-a="subject" data-s="${s}" aria-pressed="${s === subject}">${t('tu_' + s)}</button>`).join('');
    $('#ready').innerHTML = d.ready.filter((l) => subject === 'all' || l.subject === subject).map((l) => { const tr = (v) => (typeof v === 'string' ? v : v[getLang()]); return `<button class="tile2" data-a="ready" data-slug="${E(l.slug)}"><b>${E(l.emoji)} ${E(tr(l.title))}</b><span class="muted">${E(tr(l.level))} · ${T('tu_qs', { n: l.count })}</span></button>`; }).join('');
  };
  const drawMine = () => { if (d.lessons.length) $('#mineBox').innerHTML = `<div class="sec"><h2>${t('tu_mine')}</h2></div><ul class="hist card" id="mine"></ul>`, $('#mine').innerHTML = d.lessons.slice(0, all ? 999 : 5).map((l) => `<li><a href="#lesson=${l.id}"><span class="grow"><b>${E(l.title)}</b><span class="muted">${T('tu_qs', { n: l.count })} · ${day(l.updated)}</span></span><span aria-hidden="true">›</span></a></li>`).join('') + (!all && d.lessons.length > 5 ? `<li><button class="link" data-a="allLessons">${t('tu_showAll')} (${d.lessons.length})</button></li>` : ''); };
  drawReady(); drawMine(); newest = Math.max(0, ...d.lessons.map((l) => l.id));
  const save = () => { Object.assign(opts, { build: $('#bl').checked, lang: $('#hl').value }); store.set('lessonOpts', JSON.stringify(opts)); if ($('#fg')) forGroup(+$('#fg').value); };
  const keep = () => { try { sessionStorage.setItem('topic', $('#topic').value); } catch {} };
  $('#topic').oninput = keep; root.onchange = save;
  const make = () => { save(); keep(); store.set('draftTopic', null); return draft({ text: $('#topic').value }); };
  wire(root, {
    count: (b) => { opts.count = +b.dataset.n; save(); root.querySelectorAll('[data-a=count]').forEach((x) => x.setAttribute('aria-pressed', x === b)); },
    make: () => { if ($('#topic').value.trim().length < 3) { toast(t('empty_request'), 'bad'); $('#topic').focus(); } else make(); },
    newGroup: () => groupForm((id) => go('group=' + id)),
    own: async (b) => { // an empty lesson that was never filled is used again
      const title = t('tu_untitled'), old = d.lessons.find((l) => !l.count && l.title === title); b.disabled = true;
      try { go('lesson=' + (old || await api('/api/tutor/lessons', 'POST', { title, items: [], lang: $('#hl').value })).id); } catch (x) { b.disabled = false; sorry(x); }
    },
    subject: (b) => { subject = b.dataset.s; drawReady(); }, allLessons: () => { all = true; drawMine(); },
    ready: (b) => useReady(b.dataset.slug, b),
  });
  if (waiting) return make(); // the topic was written on the public home page and its button already pressed
  // The page was reloaded or lost its connection while a lesson was being written: the server goes on, so the lesson still arrives.
  const w = JSON.parse(store.get('writing') || 'null'), arrived = () => d.lessons.find((l) => l.id > w.after && l.count), over = () => !store.get('writing') || Date.now() - w.at > 180e3; // not written (any more), or it failed
  if (!w) return;
  const done = () => {
    const l = arrived(); store.set('writing', null); newest = Math.max(0, ...d.lessons.map((x) => x.id));
    $('#coming').innerHTML = l ? `${t('tu_arrived')} <a href="#lesson=${l.id}">${E(l.title)}</a>` : t('tu_check');
    if (l && w.topic && $('#topic').value === topic) { $('#topic').value = ''; keep(); }
  };
  if (arrived() || over()) return done();
  $('#coming').textContent = t('tu_coming');
  const look = async () => {
    if (!alive()) return;
    try { d.lessons = (await api('/api/tutor/home')).lessons; } catch { /* no connection: the next look will do */ }
    if (!alive()) return; if (arrived() || over()) { drawMine(); done(); } else setTimeout(look, 4000);
  };
  setTimeout(look, 4000);
}
async function useReady(slug, b) {
  if (b) b.disabled = true;
  try { go('lesson=' + (await api('/api/tutor/ready/' + slug, 'POST', { lang: getLang() })).id); } catch (x) { if (b) b.disabled = false; sorry(x); }
}
async function draft({ text = '', mistakes = false }) {
  const mine = ++view, group_id = groupHint || undefined, at = Date.now();
  root.onclick = null; root.innerHTML = working(t(mistakes ? 'tu_makingMis' : 'tu_making'), t('tu_making2')); scrollTo(0, 0);
  try {
    newest ||= Math.max(0, ...(await api('/api/tutor/home')).lessons.map((l) => l.id));
    store.set('writing', JSON.stringify({ at, after: newest, topic: !mistakes }));
    const { id } = await api('/api/tutor/lessons/draft', 'POST', { text, mistakes, group_id, count: opts.count, build: opts.build, lang: opts.lang || getLang() });
    store.set('writing', null); if (!mistakes) try { sessionStorage.removeItem('topic'); } catch {}
    if (mine === view) go('lesson=' + id);
  } catch (x) {
    if (x.code === 'net') await new Promise((r) => setTimeout(r, 300));
    if (going) return; // a reload ends the request too, but the server writes on: the next page says so
    if (x.code !== 'net' || Date.now() - at < 2300) store.set('writing', null); // no connection from the start: the request never left
    if (mine === view) { await show(); sorry(x); }
  }
}

// ---------- groups ----------
function groupForm(done) {
  const d = sheet(`<h2>${t('tu_newHead')}</h2><form><label for="gn">${t('tu_name')}</label><input id="gn" maxlength="60" required placeholder="${E(t('tu_namePh'))}">
    <label for="gt">${t('tu_note')}</label><input id="gt" maxlength="200" placeholder="${E(t('tu_notePh'))}">
    <label style="display:flex;gap:.6rem;align-items:flex-start;color:inherit;font-size:.95rem;font-weight:500;margin-top:1rem"><input type="checkbox" id="gc" required style="margin-top:.3em">${t('tu_consent')}</label>
    <p class="err" role="alert"></p><button class="xl">${t('tu_create')}</button></form>`);
  $('form', d).onsubmit = async (e) => {
    e.preventDefault();
    try { const { id } = await api('/api/tutor/groups', 'POST', { name: $('#gn', d).value, note: $('#gt', d).value, consent: $('#gc', d).checked }); d.close(); done(id); } catch (x) { $('.err', d).textContent = t(x.code); }
  };
  $('#gn', d).focus();
}
// Start a lesson, or give it as homework: choose the group, or make the first one on the way.
async function startFor(lessonId, kind, groupId) {
  const { groups } = await api('/api/tutor/home');
  const begin = async (id) => {
    const g = groups.find((x) => x.id === id);
    if (kind === 'live' && g?.live && !(await ask(t('tu_start').replace('▶ ', ''), T('tu_openRun', { t: g.live.title }), t('tu_start')))) return;
    try {
      const r = await api(`/api/tutor/groups/${id}/runs`, 'POST', { lesson_id: lessonId, kind });
      if (kind === 'live') return go('run=' + r.id);
      const full = await api('/api/tutor/groups/' + id), title = full.runs.find((x) => x.id === r.id)?.title || '';
      sheet(`<h2>${t('tu_hwGiven')} ✓</h2><p>${t('tu_hwGivenP')}</p>${linkRow(full.link, T('tu_waHw', { t: title }))}<p style="text-align:right"><button class="ghost" data-a="close">${t('tu_done')}</button></p>`, copyAct, () => go('group=' + id));
    } catch (x) { sorry(x); }
  };
  if (groupId && groups.some((g) => g.id === groupId)) return begin(groupId);
  if (!groups.length) return groupForm(begin);
  const d = sheet(`<h2>${t(kind === 'live' ? 'tu_who' : 'tu_whoHw')}</h2><div class="stack">${groups.map((g) => `<button class="tile2" data-a="pick" data-id="${g.id}"><b>${E(g.name)}</b><span class="muted">${g.students.length ? plural(g.students.length) : t('tu_noKids')}</span></button>`).join('')}<button class="tile2 new" data-a="fresh">${t('tu_newGroup')}</button></div>`,
    { pick: (b) => { d.close(); begin(+b.dataset.id); }, fresh: () => { d.close(); groupForm(begin); } });
}
const alertBox = (list) => (list.length ? `<div class="alert urgent" role="alert"><b>${t('tu_alertHead')}</b>${list.map((a) => `<div>${E(a.avatar)} <b>${E(a.nickname)}</b>, ${t('tu_a_' + a.flag) || E(a.flag)}: “${E(a.content.slice(0, 300))}”</div>`).join('')}<button class="ghost" data-a="seen" style="color:inherit;border-color:currentColor;margin-top:.5rem">${t('tu_seen')}</button></div>` : '');
const status = (s) => `<span class="dot ${s.online ? (s.away ? 'away' : 'on') : ''}" title="${s.online ? (s.away ? t('tu_awayS') : t('tu_ready1')) : t('tu_offline')}"></span>`;

async function groupView(id, alive) {
  let g;
  const load = async () => { g = await api('/api/tutor/groups/' + id); if (alive()) draw(); };
  const runLine = (r) => `<li><a href="#run=${r.id}"><span class="grow"><b>${E(r.title)}</b><span class="muted">${t(r.kind === 'live' ? 'tu_live' : 'tu_hw')}${r.student ? ` · ${E(r.student.avatar)} ${E(r.student.nickname)}` : ''} · ${day(r.created)}${r.closed ? '' : ` · ${t('tu_isOpen')}`}</span></span>
    <span class="muted">${r.student ? T('tu_hwDone', { n: r.answered, m: r.total }) : r.students ? T('tu_right2', { n: r.right, m: r.answered }) : ''}</span><span aria-hidden="true">›</span></a></li>`;
  const draw = () => {
    const link = linkRow(g.link, T('tu_waLink', { name: g.name }));
    root.innerHTML = `<p><a href="#">${t('tu_back')}</a></p><div class="hd"><div class="grow"><h1>${E(g.name)}</h1><span class="muted">${E(g.note)}</span></div><button class="ghost" data-a="call">${t('tu_call')}</button><button class="ghost" data-a="settings">${t('tu_settings')}</button></div>
      <div class="stack" style="margin-top:14px">${alertBox(g.alerts)}
      ${g.run ? `<a class="tile2 livecard" href="#run=${g.run.id}"><span class="pill live">● ${t('tu_liveNow')}</span><b>${E(g.run.title)}</b><span style="color:var(--link);font-weight:700">${t('tu_open')} →</span></a>` : ''}
      ${g.students.length ? '' : `<div class="card"><h2>${t('tu_joinHead')}</h2><p>${t('tu_link')}</p>${link}<p style="margin-bottom:0"><button class="link" data-a="qr">${t('tu_qr')}</button></p></div>`}
      <div class="row wrapx"><button data-a="lesson">${t('tu_newLesson')}</button>${g.mistakes ? `<button class="ghost" data-a="mistakes">${t('tu_fromMistakes')}</button>` : ''}<button class="ghost" data-a="saved">${t('tu_useSaved')}</button></div></div>
      ${g.students.length ? `<div class="sec"><h2>${t('tu_students')}</h2><button class="ghost" data-a="link">${t('tu_invite')}</button></div><div class="kids">${g.students.map((s) => `<a href="#child=${s.id}">${status(s)}<span>${E(s.avatar)} ${E(s.nickname)}</span></a>`).join('')}</div>` : ''}
      <div class="sec"><h2>${t('tu_history')}</h2></div>${g.runs.length ? `<ul class="hist card">${g.runs.map(runLine).join('')}</ul>` : `<p class="muted">${t('tu_noHistory')}</p>`}`;
  };
  await load(); if (!alive()) return;
  const refresh = later(() => load().catch(() => {})); listen(id, (e) => { if (['room', 'presence', 'attention', 'alert'].includes(e.type) || e.message?.role === 'blocked') refresh(); });
  wire(root, { ...copyAct, call: () => startCall(id), qr: () => joinSheet(g), link: () => joinSheet(g), seen: async () => { await api('/api/tutor/groups/' + id, 'PATCH', { seen: true }); load(); },
    lesson: () => { forGroup(id); go(''); }, mistakes: () => { forGroup(id); draft({ mistakes: true }); },
    saved: async () => {
      forGroup(id); const h = await api('/api/tutor/home'), tr = (v) => (typeof v === 'string' ? v : v[getLang()]);
      sheet(`<h2>${t('tu_useSaved').replace('📚 ', '')}</h2><div class="stack">${h.lessons.map((l) => `<a class="tile2" href="#lesson=${l.id}"><b>${E(l.title)}</b><span class="muted">${T('tu_qs', { n: l.count })}</span></a>`).join('')}
        ${h.ready.map((l) => `<button class="tile2" data-a="ready" data-slug="${E(l.slug)}"><b>${E(l.emoji)} ${E(tr(l.title))}</b><span class="muted">${E(tr(l.level))} · ${T('tu_qs', { n: l.count })}</span></button>`).join('')}</div>`, { ready: (b) => useReady(b.dataset.slug, b) });
    },
    settings: () => {
      const d = sheet(`<h2>${t('tu_settings')}</h2><form><label for="sn">${t('tu_name')}</label><input id="sn" maxlength="60" required value="${E(g.name)}"><label for="st">${t('tu_note')}</label><input id="st" maxlength="200" value="${E(g.note)}"><p><button class="xl">${t('tu_save')}</button></p></form>
        <div class="row wrapx"><button class="ghost" data-a="newLink">${t('tu_newLink')}</button><button class="bad" data-a="del">${t('tu_delGroup')}</button></div>`, {
        newLink: async () => { d.close(); if (await ask(t('tu_newLink'), t('tu_newLinkQ'), t('tu_newLink'))) { await api('/api/tutor/groups/' + id, 'PATCH', { new_link: true }); await load(); joinSheet(g); } },
        del: async () => { d.close(); if (await ask(t('tu_delGroup'), T('tu_delGroupQ', { name: g.name }), t('tu_delGroup'))) { unlisten(); await api('/api/tutor/groups/' + id, 'DELETE').catch(sorry); go(''); } } });
      $('form', d).onsubmit = async (e) => { e.preventDefault(); await api('/api/tutor/groups/' + id, 'PATCH', { name: $('#sn', d).value, note: $('#st', d).value }).catch(sorry); d.close(); load(); };
    } });
}
const joinSheet = (g) => sheet(`<h2>${t('tu_joinHead')}</h2><p>${t('tu_link')}</p>${linkRow(g.link, T('tu_waLink', { name: g.name }))}<div class="qrbox" style="margin-top:1rem"><img src="/api/classes/${g.id}/qr.svg?v=${E(g.link.slice(-8))}" alt="${t('tu_qr')}" style="width:min(300px,70vw)"></div><p style="text-align:right"><button class="ghost" data-a="close">${t('tu_close')}</button></p>`, copyAct);

// ---------- lesson editor ----------
const TYPES = ['choice', 'gap', 'short', 'build'];
const withGap = (q) => E(q).replace(/___/g, '<span class="blank" aria-label="___">&nbsp;</span>');
const itemBody = (it) => `<div class="q">${withGap(it.q)}</div>` + (it.options ? `<ul class="qopts">${it.options.map((o) => `<li class="${o === it.answers[0] ? 'yes' : ''}">${E(o)}</li>`).join('')}</ul>`
  : it.type === 'gap' ? `<ul class="qopts">${it.answers.map((a) => `<li class="yes">${E(a)}</li>`).join('')}</ul>` : it.type === 'short' ? `<div class="muted">${t('tu_model')} ${E(it.answers[0])}</div>` : '')
  + (it.hint || it.why ? `<div class="muted" style="margin-top:.4rem">${it.hint ? `💡 ${E(it.hint)}` : ''}${it.hint && it.why ? '<br>' : ''}${it.why ? `📖 ${E(it.why)}` : ''}</div>` : '');

async function lessonView(id, alive) {
  unlisten();
  const [l, home] = await Promise.all([api('/api/tutor/lessons/' + id), api('/api/tutor/home')]); if (!alive()) return;
  newest = Math.max(newest, id);
  let editing = null, work = null; // index of the open question (-1 is a new one) and its copy being changed
  const key = 'editing:' + id, kept = JSON.parse(store.get(key) || 'null'); // a half-written question survives leaving the page
  if (kept) { editing = l.items.findIndex((x) => x.id === kept.id); work = kept; }
  const g = home.groups.find((x) => x.id === groupHint);
  root.innerHTML = `<p><a href="#">${t('tu_back')}</a></p><input class="titlein" id="title" maxlength="80" aria-label="${t('tu_title')}" value="${E(l.title)}">
    <details class="more" ${l.passage ? 'open' : ''}><summary>${t('tu_passage')}</summary><textarea id="passage" rows="7" maxlength="6000">${E(l.passage)}</textarea><span class="muted">${t('tu_passageHint')}</span></details>
    <div class="stack" id="items" style="margin-top:12px"></div>
    <div class="row wrapx" style="margin-top:14px"><button class="ghost" data-a="add">${t('tu_add')}</button><button class="ghost" data-a="five">${t('tu_five')}</button><span class="grow"></span><button class="link" data-a="share">${t('tu_share')}</button><button class="link" data-a="del">${t('tu_delLesson')}</button></div>
    <div class="actbar"><button class="xl main" data-a="start">${g ? E(T('tu_startWith', { name: g.name })) : t('tu_start')}</button><button class="ghost" data-a="hw" style="background:var(--card)">${t('tu_home')}</button></div>`;
  // Saves one after another, always from `l` and never from the page, which may show another lesson by then.
  let queue = Promise.resolve(), timer = 0, edits = 0, saved = 0;
  const send = async (last) => {
    clearTimeout(timer); const upTo = edits, items = l.items, body = { title: l.title, passage: l.passage, items };
    // `last`: the page is closing and the request has to outlive it, which browsers allow up to 64 KB
    try { const r = await api('/api/tutor/lessons/' + id, 'PUT', body, { keepalive: last && JSON.stringify(body).length < 30000 }); if (l.items === items) l.items = r.items; saved = upTo; return true; } catch (x) { if (x.status === 404) saved = edits; if (!last) sorry(x); return false; } // 404: deleted in another tab
  };
  const put = () => { edits++; return (queue = queue.then(() => send())); };
  leave = (last) => { if (edits !== saved) return last ? send(true) : put(); };
  $('#title').oninput = $('#passage').oninput = () => { l.title = $('#title').value; l.passage = $('#passage').value; edits++; clearTimeout(timer); timer = setTimeout(put, 700); };
  const form = (it) => `<form class="card" id="qf"><label for="qt">${t('tu_type')}</label><select id="qt">${TYPES.map((x) => `<option value="${x}" ${x === it.type ? 'selected' : ''}>${t('tu_t_' + x)}</option>`).join('')}</select>
      <label for="qq">${t(it.type === 'gap' ? 'tu_qGap' : it.type === 'build' ? 'tu_qBuild' : 'tu_q')}</label><textarea id="qq" rows="2" maxlength="800">${E(it.q)}</textarea>
      ${it.type === 'choice' ? `<label>${t('tu_opts')}</label><div id="ops">${it.options.map((o, i) => `<div class="optrow"><input type="radio" name="yes" value="${i}" aria-label="${t('tu_rightAnswer')}" ${o && o === it.answers[0] ? 'checked' : ''}><input class="op" maxlength="200" value="${E(o)}" aria-label="${i + 1}"></div>`).join('')}</div>${it.options.length < 6 ? `<button type="button" class="link" data-a="opt">${t('tu_optAdd')}</button>` : ''}`
      : it.type === 'build' ? `<label for="qm">${t('tu_makeWhat')}</label><select id="qm"><option value="game">${t('tu_game')}</option><option value="creation" ${it.make === 'creation' ? 'selected' : ''}>${t('tu_card')}</option></select>`
      : `<label for="qa">${t(it.type === 'gap' ? 'tu_answersGap' : 'tu_answersShort')}</label><textarea id="qa" rows="2">${E(it.answers.join('\n'))}</textarea>`}
      ${it.type === 'build' ? '' : `<label for="qh">${t('tu_hintL')}</label><input id="qh" maxlength="300" value="${E(it.hint)}"><label for="qw">${t('tu_whyL')}</label><input id="qw" maxlength="400" value="${E(it.why)}">`}
      <p class="err" role="alert"></p><div class="row"><button>${t('tu_save')}</button><button type="button" class="ghost" data-a="cancel">${t('tu_cancel')}</button></div></form>`;
  const read = () => {
    const f = $('#qf'), v = (s) => $(s, f)?.value ?? '';
    Object.assign(work, { q: v('#qq'), hint: v('#qh') || work.hint, why: v('#qw') || work.why });
    if ($('#qh', f)) { work.hint = v('#qh'); work.why = v('#qw'); }
    if (work.type === 'choice') { const ops = [...f.querySelectorAll('.op')].map((i) => i.value.trim()), yes = $('input[name=yes]:checked', f); work.options = ops; work.answers = yes && ops[+yes.value] ? [ops[+yes.value]] : []; }
    else if (work.type === 'build') work.make = v('#qm'); else work.answers = work.type === 'short' ? [v('#qa').trim()].filter(Boolean) : v('#qa').split('\n').map((x) => x.trim()).filter(Boolean);
  };
  const problem = (it) => { const o = new Set((it.options || []).filter(Boolean).map((x) => x.toLowerCase())); return !it.q.trim() ? 'tu_e_q' : it.type === 'gap' && !/_{2,}/.test(it.q) ? 'tu_e_gap' : it.type === 'choice' && (o.size < 2 || !it.answers.length) ? 'tu_e_opts' : it.type !== 'build' && !it.answers.length ? 'tu_e_ans' : null; };
  const draw = () => {
    $('#items').innerHTML = l.items.map((it, i) => (editing === i ? form(work) : `<div class="card qcard"><span class="n">${i + 1}</span><div class="body"><span class="pill">${t('tu_t_' + it.type)}</span>${itemBody(it)}
      <div class="qtools"><button data-a="edit" data-i="${i}">${t('tu_edit')}</button><button data-a="move" data-i="${i}" data-by="-1" aria-label="${t('tu_up')}" title="${t('tu_up')}" ${i ? '' : 'disabled'}>↑</button><button data-a="move" data-i="${i}" data-by="1" aria-label="${t('tu_down')}" title="${t('tu_down')}" ${i < l.items.length - 1 ? '' : 'disabled'}>↓</button><button data-a="drop" data-i="${i}">${t('tu_del')}</button></div></div></div>`)).join('')
      + (editing === -1 ? form(work) : '') || `<p class="muted">${t('tu_empty')}</p>`;
    const f = $('#qf'); if (!f) return;
    f.oninput = () => { read(); store.set(key, JSON.stringify(work)); };
    $('#qt').onchange = (e) => { read(); work.type = e.target.value; if (work.type === 'choice') work.options = work.options?.length ? work.options : [work.answers[0] || '', '', '']; store.set(key, JSON.stringify(work)); draw(); };
    f.onsubmit = async (e) => { e.preventDefault(); if (await commit(true)) toast(t('tu_saved'), 'ok'); };
  };
  const shut = () => { editing = work = null; store.set(key, null); draw(); };
  // Puts the open question into the lesson. False: something is missing in it (the form says what) or it could not be saved.
  const commit = async (asked) => {
    if (editing === null) return true;
    if (!asked && editing === -1 && ![work.q, work.hint, work.why, ...(work.options || []), ...work.answers].some(Boolean)) return shut(), true; // opened, nothing written
    const f = $('#qf'), p = problem(work); if (p) { $('.err', f).textContent = t(p); f.scrollIntoView({ block: 'center' }); $('#qq').focus({ preventScroll: true }); return false; }
    const it = { ...work, options: work.type === 'choice' ? work.options.filter(Boolean) : undefined }, before = l.items;
    l.items = editing === -1 ? [...l.items, it] : l.items.map((x, i) => (i === editing ? it : x));
    if (!(await put())) { l.items = before; return false; }
    store.set(key, null); if (alive()) shut(); return true;
  };
  const open = (i, it) => { editing = i; work = structuredClone(it); draw(); $('#qf').scrollIntoView({ block: 'center' }); $('#qq').focus({ preventScroll: true }); };
  draw();
  const begin = async (kind) => { if (!(await commit())) return; if (!l.items.length) return toast(t('no_items'), 'bad'); if (await put()) startFor(id, kind, kind === 'live' ? g?.id : 0).catch(sorry); };
  wire(root, { ...copyAct,
    edit: async (b) => { if (await commit()) open(+b.dataset.i, l.items[+b.dataset.i]); }, add: async () => { if (await commit()) open(-1, { type: 'choice', q: '', options: ['', '', ''], answers: [], hint: '', why: '' }); }, cancel: shut,
    opt: () => { read(); work.options.push(''); draw(); [...document.querySelectorAll('.op')].at(-1).focus(); },
    move: async (b) => { const i = +b.dataset.i, j = i + +b.dataset.by; if (!(await commit())) return; l.items = [...l.items]; [l.items[i], l.items[j]] = [l.items[j], l.items[i]]; draw(); put(); },
    drop: async (b) => {
      if (!(await commit())) return; const i = +b.dataset.i, it = l.items[i]; l.items = l.items.filter((x) => x !== it); draw(); put();
      snack(t('tu_removed'), () => { l.items = [...l.items.slice(0, i), it, ...l.items.slice(i)]; if (editing !== null && editing >= i) editing++; if (alive()) draw(); put(); });
    },
    five: async () => {
      if (!(await commit())) return;
      const d = sheet(`<h2>${t('tu_five')}</h2><form><input id="wish" maxlength="500" placeholder="${E(t('tu_fivePh'))}" aria-label="${E(t('tu_fivePh'))}"><p class="err" role="alert"></p><button class="xl">${t('tu_fiveGo')}</button></form>`);
      $('form', d).onsubmit = async (e) => {
        e.preventDefault(); const b = $('form button', d); b.disabled = true; b.textContent = t('tu_making');
        try { await put(); const n = l.items.length; l.items = (await api(`/api/tutor/lessons/${id}/more`, 'POST', { text: $('#wish', d).value })).items; d.close(); if (alive()) { draw(); $('#items').children[n]?.scrollIntoView({ block: 'center' }); } }
        catch (x) { $('.err', d).textContent = t(x.code); b.disabled = false; b.textContent = t('tu_fiveGo'); }
      };
    },
    share: async () => { if (!(await commit()) || !(await put())) return; try { const { link } = await api(`/api/tutor/lessons/${id}/share`, 'POST'); sheet(`<h2>${t('tu_shareHead')}</h2><p>${t('tu_shareP')}</p>${linkRow(link, l.title + ':')}<p style="text-align:right"><button class="ghost" data-a="close">${t('tu_close')}</button></p>`, copyAct); } catch (x) { sorry(x); } },
    del: async () => { if (await ask(t('tu_delLesson').replace('🗑 ', ''), t('tu_delLessonQ'), t('tu_del').replace('🗑 ', ''))) { leave = null; clearTimeout(timer); store.set(key, null); await api('/api/tutor/lessons/' + id, 'DELETE').catch(sorry); go(''); } },
    start: () => begin('live'), hw: () => begin('homework') });
}

// ---------- a lesson being played: the live grid, then the wrap-up ----------
const mark = (c) => (!c ? 'none' : c.state === 'right' && c.first ? 'second' : c.state);
const mk = (m, extra = '') => `<span class="mk ${m} ${extra}"></span>`;
const STUCK = 90e3;
async function runView(id, alive) {
  let r = await api('/api/tutor/runs/' + id), g = await api('/api/tutor/groups/' + r.class_id); if (!alive()) return;
  forGroup(r.class_id);
  const since = (row) => row.at && (row.at.since ??= Date.now() - row.at.for);
  const load = async () => { [r, g] = await Promise.all([api('/api/tutor/runs/' + id), api('/api/tutor/groups/' + r.class_id)]); if (alive()) draw(); };
  const rowOf = (sid) => r.rows.find((x) => x.id === sid);
  function line(row) { // what a child is doing, in a few words
    const n = r.items.findIndex((i) => i.id === row.at?.item_id) + 1, open = n && !['right', 'wrong'].includes(row.cells[row.at.item_id]?.state), ms = n ? Date.now() - since(row) : 0;
    if (!row.online) return { text: t('tu_offline') };
    if (row.away) return { text: '↗ ' + t('tu_awayS'), warn: true };
    if (row.done >= r.items.length) return { text: '🏁 ' + t('tu_finished') };
    if (open && ms > STUCK) return { text: '⏱ ' + T('tu_stuck', { q: n, m: Math.max(1, Math.floor(ms / 60e3)) }), warn: true, stuck: true };
    return { text: n ? T('tu_on', { q: n }) : t('tu_ready1') };
  }
  const table = () => `<table class="lgrid"><thead><tr><th class="kid">${r.rows.length ? plural(r.rows.length) : ''}</th>${r.items.map((it, i) => `<th scope="col"><button data-a="q" data-i="${i}" title="${E(it.q)}">${i + 1}</button></th>`).join('')}</tr></thead>
    <tbody>${r.rows.map((row) => { const s = line(row); return `<tr><th scope="row" class="kid"><span class="who"><a href="#child=${row.id}">${E(row.avatar)} ${E(row.nickname)}</a><b title="${t('tu_score')}">${row.right}/${r.items.length}</b></span>${row.hand ? `<button class="handup" data-a="hand" data-id="${row.id}" title="${t('tu_handDown')}">${t('tu_hand')}</button>` : `<span class="st ${s.warn ? 'warn' : ''}">${r.closed ? '' : E(s.text)}</span>`}</th>
      ${r.items.map((it, i) => { const m = mark(row.cells[it.id]), here = !r.closed && row.online && row.at?.item_id === it.id; return `<td class="${here ? 'here' : ''} ${here && s.stuck ? 'stuck' : ''}"><button data-a="q" data-i="${i}" data-id="${row.id}" aria-label="${E(row.nickname)}, ${T('tu_qn', { n: i + 1 })}: ${t('tu_l_' + m)}">${mk(m)}</button></td>`; }).join('')}</tr>`; }).join('')}</tbody>
    ${r.rows.length > 1 ? `<tfoot><tr><th class="kid">${t('tu_correct')}</th>${r.items.map((it) => { const c = r.rows.map((x) => x.cells[it.id]).filter((x) => x && x.state !== 'retry'); return `<td>${c.length ? `${c.filter((x) => x.state === 'right').length}/${c.length}` : ''}</td>`; }).join('')}</tr></tfoot>` : ''}</table>`;
  const legend = () => `<div class="legend">${['right', 'second', 'retry', 'wrong'].map((m) => `<span>${mk(m)} ${t('tu_l_' + m)}</span>`).join('')}<span>${t('tu_tapHint')}</span></div>`;
  const head = (right) => `<p><a href="#group=${r.class_id}">← ${E(g.name)}</a></p><div class="hd"><div class="grow"><h1>${E(r.title)}</h1><span class="muted">${t(r.kind === 'live' ? 'tu_live' : 'tu_hw')} · ${day(r.created)}</span></div>${right}</div>`;
  let shape = '';
  function draw() {
    if (r.closed && r.kind === 'live') return wrap();
    root.className = 'page wide';
    const next = `${r.closed}|${r.rows.length > 0}|${g.alerts.length}`; // the frame changes rarely; the grid inside it all the time
    if (next !== shape) {
      shape = next;
      root.innerHTML = head(r.closed ? '' : `<button class="ghost" data-a="call">${t('tu_call')}</button><button class="ghost" data-a="link">${t('tu_invite')}</button><button data-a="finish">${t(r.kind === 'live' ? 'tu_finish' : 'tu_closeHw')}</button>`) + alertBox(g.alerts)
        + (r.rows.length ? `<div class="gridwrap" id="grid" tabindex="0"></div>${legend()}` : `<div class="card"><h2>${t('tu_waiting')}</h2><p>${t('tu_waitingP')} ${t('tu_link')}</p>${linkRow(g.link, T('tu_waLink', { name: g.name }))}<div class="qrbox" style="margin-top:1rem"><img src="/api/classes/${g.id}/qr.svg?v=${E(g.link.slice(-8))}" alt="${t('tu_qr')}" style="width:min(300px,70vw)"></div></div>`);
    }
    paint();
  }
  function paint() {
    const box = $('#grid'); if (!box) return;
    const f = box.contains(document.activeElement) ? document.activeElement.dataset : null;
    box.innerHTML = table();
    if (f?.a) $(`[data-a="${f.a}"]${f.i ? `[data-i="${f.i}"]` : ''}${f.id ? `[data-id="${f.id}"]` : ':not([data-id])'}`, box)?.focus({ preventScroll: true });
    if (dlg?.isConnected) fillQ();
  }
  // One question: everybody's answers, and the tutor's last word on the mark.
  let dlg = null, dq = 0, dkid = 0;
  function fillQ() {
    const it = r.items[dq], rows = r.rows.filter((x) => x.cells[it.id]).sort((a, b) => (b.id === dkid) - (a.id === dkid));
    $('.sheet', dlg).innerHTML = `<h2>${T('tu_qn', { n: dq + 1 })}</h2>${itemBody(it)}<div style="margin-top:.8rem">${rows.map((x) => { const c = x.cells[it.id]; return `<div class="ansrow ${x.id === dkid ? 'me' : ''}">${mk(mark(c))}<div class="grow"><b>${E(x.avatar)} ${E(x.nickname)}</b>${c.by_teacher ? ` <span class="muted">${t('tu_byYou')}</span>` : ''}<div>${E(c.answer)}</div>
        ${c.first && c.first !== c.answer ? `<div class="muted">${T('tu_wrote', { a: E(c.first) })}</div>` : ''}${c.output_id ? `<button class="link" data-a="made" data-id="${c.output_id}">${t('tu_seeMade')}</button>` : ''}</div>
        <button class="ghost" data-a="set" data-id="${x.id}" data-ok="${c.state === 'right' ? 0 : 1}">${t(c.state === 'right' ? 'tu_countWrong' : 'tu_countRight')}</button></div>`; }).join('') || `<p class="muted">${t('tu_noAnswers')}</p>`}</div><p style="text-align:right"><button class="ghost" data-a="close">${t('tu_close')}</button></p>`;
  }
  const recount = (row) => { const c = Object.values(row.cells); row.right = c.filter((x) => x.state === 'right').length; row.done = c.filter((x) => x.state !== 'retry').length; };
  const showQ = (b) => {
    dq = +b.dataset.i; dkid = +b.dataset.id || 0;
    dlg = sheet('', {
      set: async (x) => { try { const { cell } = await api(`/api/tutor/runs/${id}/mark`, 'POST', { student_id: +x.dataset.id, item_id: r.items[dq].id, ok: x.dataset.ok === '1' }); const row = rowOf(+x.dataset.id); row.cells[r.items[dq].id] = cell; recount(row); r.closed && r.kind === 'live' ? (fillQ(), drawResults?.()) : paint(); } catch (e) { sorry(e); } },
      made: async (x) => { try { const o = await api('/api/tutor/outputs/' + x.dataset.id), box = document.createElement('div'); box.append(o.kind === 'game' ? gameFrame(o.html) : creationCard(o.html)); x.replaceWith(box); } catch (e) { sorry(e); } },
    }, () => { if (document.activeElement === document.body) $(`[data-a=q][data-i="${dq}"]${dkid ? `[data-id="${dkid}"]` : ':not([data-id])'}`, root)?.focus({ preventScroll: true }); }); // the grid was drawn again meanwhile: back to the same square
    fillQ();
  };
  const acts = { ...copyAct, q: showQ, call: () => startCall(r.class_id), link: () => joinSheet(g), seen: async () => { await api('/api/tutor/groups/' + r.class_id, 'PATCH', { seen: true }); load(); },
    hand: async (b) => { rowOf(+b.dataset.id).hand = false; paint(); api('/api/tutor/hand/' + b.dataset.id, 'POST').catch(sorry); },
    finish: async () => {
      const lesson = r.kind === 'live';
      if (!(await ask(t(lesson ? 'tu_finishQ' : 'tu_closeHw'), t(lesson ? 'tu_finishP' : 'tu_closeHwQ'), t(lesson ? 'tu_finishGo' : 'tu_closeHw')))) return;
      try { await api(`/api/tutor/runs/${id}/finish`, 'POST'); shape = ''; await load(); scrollTo(0, 0); } catch (x) { sorry(x); }
    } };

  // After the lesson: a note for every parent, homework from the mistakes.
  let drawResults = null, asked = false, writing = false;
  // The server writes on when this page is reloaded, loses its connection or is open twice ("busy"), so the wait goes on until the notes are there.
  async function notes(body) {
    for (let told = false; ;) try { return await api(`/api/tutor/runs/${id}/wrap`, 'POST', body); } catch (x) {
      if (!['busy', 'net'].includes(x.code) || !alive()) throw x;
      if (x.code === 'net' && !told) { told = true; sorry(x); }
      await new Promise((done) => setTimeout(done, 2500));
    }
  }
  async function wrap(again) {
    if (writing) return; // "Finish" also comes back as a live event
    root.className = 'page';
    const played = r.rows.filter((x) => x.done), langs = { az: 'Azərbaycanca', en: 'English', ru: 'Русский' }, lang = store.get('noteLang') || getLang();
    if (!played.length) { root.innerHTML = head('') + `<div class="card"><p>${t('tu_nobody')}</p><a class="btn" href="#group=${r.class_id}">${t('tu_toGroup')}</a></div>`; return; }
    if (again || (!asked && played.some((x) => !r.reports.some((p) => p.student_id === x.id)))) {
      asked = writing = true; root.innerHTML = head('') + working(t('tu_writing'), t('tu_writing2'));
      try { r = await notes({ note_lang: lang, again }); } catch (x) { if (alive()) sorry(x); } finally { writing = false; }
      if (!alive()) return;
    }
    const kid = (p) => { const row = rowOf(p.student_id); return row && `<section class="card kidnote stack" data-p="${p.id}"><div class="row wrapx"><h2 class="grow" style="margin:0">${E(row.avatar)} ${E(row.nickname)}</h2><b>${T('tu_rightOf', { n: row.right, m: r.items.length })}</b></div><div class="marks" data-marks="${row.id}"></div>
        <textarea maxlength="1500" aria-label="${E(row.nickname)}">${E(p.note)}</textarea>
        <div class="row wrapx"><a class="btn wa" data-send target="_blank" rel="noopener">${t('tu_send')}</a><button class="ghost" data-a="copyNote">${t('tu_copyNote')}</button><a href="${E(p.link)}" target="_blank" rel="noopener">${t('tu_seePage')}</a><span class="pill" data-state ${p.opened || p.sent ? '' : 'hidden'}>${t(p.opened ? 'tu_opened' : 'tu_taken')}</span></div>
        ${p.homework.length ? `<details class="more"><summary>${T('tu_hwOf', { n: p.homework.length })}${p.homework_run ? ` · ${t('tu_hwIsGiven')}` : ''}</summary><div class="stack">${p.homework.map((it, i) => `<div class="qcard"><span class="n">${i + 1}</span><div class="body">${itemBody(it)}${p.homework_run ? '' : `<div class="qtools"><button data-a="dropHw" data-i="${i}">${t('tu_del')}</button></div>`}</div></div>`).join('')}</div></details>` : `<p class="muted">${t('tu_hwNone')}</p>`}</section>`; };
    const open = r.reports.some((p) => p.homework.length && !p.homework_run);
    root.innerHTML = head('') + `<div class="card" style="background:var(--brand-soft)"><h2 style="margin:0">${t('tu_wrapHead')}</h2><p style="margin:.3rem 0 .8rem">${t('tu_wrapP')}</p><div class="row wrapx"><label style="margin:0;color:inherit" class="row wrapx">${t('tu_noteLang')} <select id="nl" style="width:auto">${Object.entries(langs).map(([k, v]) => `<option value="${k}" ${k === (r.reports[0]?.lang || lang) ? 'selected' : ''}>${v}</option>`).join('')}</select></label><span class="grow"></span>${open ? `<button data-a="giveAll">${t('tu_giveAll')}</button>` : r.reports.some((p) => p.homework_run) ? `<b>${t('tu_hwIsGiven')}</b>` : ''}</div></div>
      <div class="stack" style="margin-top:14px">${r.reports.map(kid).filter(Boolean).join('')}</div>
      <div class="sec"><h2>${t('tu_results')}</h2></div><div class="gridwrap" id="grid" tabindex="0"></div>${legend()}<p><a class="btn" href="#group=${r.class_id}">${t('tu_toGroup')}</a></p>`;
    drawResults = () => { $('#grid').innerHTML = table(); for (const m of root.querySelectorAll('[data-marks]')) m.innerHTML = r.items.map((it) => mk(mark(rowOf(+m.dataset.marks).cells[it.id]))).join(''); };
    drawResults();
    const typed = new Set(), push = (p, last) => { typed.delete(p); return api('/api/tutor/reports/' + p.id, 'PUT', { note: p.note }, { keepalive: last }).catch((x) => { typed.add(p); sorry(x); }); }; // typed: notes with changes not sent yet
    leave = (last) => Promise.all([...typed].map((p) => push(p, last)));
    for (const box of root.querySelectorAll('[data-p]')) {
      const p = r.reports.find((x) => x.id === +box.dataset.p), area = $('textarea', box), text = () => `${area.value.trim()}\n\n${t('tu_waNote')} ${p.link}`;
      const setHref = () => ($('[data-send]', box).href = wa(text())); setHref();
      const save = later(() => typed.has(p) && push(p), 500);
      area.oninput = () => { p.note = area.value; typed.add(p); setHref(); save(); };
      // Which notes are done: all this page can know is that the text was opened in WhatsApp or copied.
      const took = () => { if (typed.has(p)) push(p, true); if (p.sent) return; p.sent = true; $('[data-state]', box).hidden = false; api('/api/tutor/reports/' + p.id, 'PUT', { sent: true }, { keepalive: true }).catch(() => { p.sent = false; }); };
      $('[data-send]', box).addEventListener('click', took); $('[data-a=copyNote]', box).addEventListener('click', took);
    }
    $('#nl').onchange = async (e) => { if (await ask(t('tu_noteLang'), t('tu_again'), langs[e.target.value])) { store.set('noteLang', e.target.value); wrap(true); } else e.target.value = r.reports[0]?.lang || lang; };
    const pOf = (b) => r.reports.find((x) => x.id === +b.closest('[data-p]').dataset.p);
    Object.assign(acts, {
      copyNote: (b) => copy(`${pOf(b).note.trim()}\n\n${t('tu_waNote')} ${pOf(b).link}`),
      dropHw: async (b) => { const p = pOf(b); p.homework = p.homework.filter((_, i) => i !== +b.dataset.i); await api('/api/tutor/reports/' + p.id, 'PUT', { homework: p.homework }).catch(sorry); const box = b.closest('[data-p]'), d = document.createElement('div'); b.closest('.qcard').remove(); if (!p.homework.length) { d.innerHTML = kid(p); $('details', box).replaceWith($('p.muted', d)); } else { $('summary', box).textContent = T('tu_hwOf', { n: p.homework.length }); box.querySelectorAll('.qcard').forEach((q, i) => { $('.n', q).textContent = i + 1; $('[data-i]', q).dataset.i = i; }); } },
      giveAll: async () => { try { await api(`/api/tutor/runs/${id}/homework`, 'POST', {}); r = await api('/api/tutor/runs/' + id); sheet(`<h2>${t('tu_hwGiven')} ✓</h2><p>${t('tu_hwGivenP')}</p>${linkRow(g.link, T('tu_waHw', { t: r.title }))}<p style="text-align:right"><button class="ghost" data-a="close">${t('tu_done')}</button></p>`, copyAct, () => alive() && wrap()); } catch (x) { sorry(x); } },
    });
  }

  draw(); wire(root, acts);
  const refresh = later(() => load().catch(() => {}));
  listen(r.class_id, (e) => {
    if (r.closed) return;
    const row = e.student_id && rowOf(e.student_id);
    if (e.type === 'alert' || e.type === 'room' || e.message?.role === 'blocked') return refresh();
    if (!row) return e.type === 'presence' && r.kind === 'live' ? refresh() : undefined;
    if (e.type === 'answer' && e.run_id === id) { row.cells[e.item_id] = e.cell; recount(row); }
    else if (e.type === 'at' && e.run_id === id) row.at = { item_id: e.item_id, since: Date.now() };
    else if (e.type === 'hand') { row.hand = e.up; if (e.up) toast(`✋ ${row.nickname}`); }
    else if (e.type === 'presence') { row.online = e.online; if (!e.online) row.hand = false; }
    else if (e.type === 'attention') row.away = e.away; else return;
    paint();
  });
  const tick = setInterval(() => { if (!alive()) return clearInterval(tick); if (!r.closed && !dlg?.isConnected) paint(); }, 15e3); // "2 min on question 4" keeps counting
}

// ---------- one child ----------
async function childView(id, alive) {
  const s = await api('/api/tutor/students/' + id); if (!alive()) return;
  listen(s.class_id, null);
  root.innerHTML = `<p><a href="#group=${s.class_id}">${t('tu_back').split(' ')[0]} ${t('tu_students')}</a></p><h1 style="margin:0">${E(s.avatar)} ${E(s.nickname)}</h1><span class="muted">${T('tu_since', { d: day(s.created) })}</span>
    <div class="sec"><h2>${t('tu_childMis')}</h2></div>${s.mistakes.length ? `<p class="muted" style="margin-top:0">${t('tu_childMisP')}</p><ul class="hist card">${s.mistakes.map((m) => `<li style="padding:.6rem .3rem"><div>${withGap(m.q)}</div><div class="muted">✕ ${E(m.wrote)} &nbsp; ✓ ${E(m.right)}</div></li>`).join('')}</ul>` : `<p class="muted">${t('tu_noMis')}</p>`}
    <div class="sec"><h2>${t('tu_childRuns')}</h2></div>${s.runs.length ? `<ul class="hist card">${s.runs.map((r) => `<li><a href="#run=${r.id}"><span class="grow"><b>${E(r.title)}</b><span class="muted">${t(r.kind === 'live' ? 'tu_live' : 'tu_hw')} · ${day(r.created)}</span></span><b>${r.right}/${r.total}</b><span aria-hidden="true">›</span></a></li>`).join('')}</ul>` : `<p class="muted">${t('tu_noRuns')}</p>`}
    <p style="margin-top:2rem"><button class="link" data-a="remove" style="color:var(--bad-ink)">${t('tu_removeKid')}</button></p>`;
  wire(root, { remove: async () => { if (await ask(t('tu_removeKid'), T('tu_removeKidQ', { name: s.nickname }), t('tu_removeKid'))) { await api('/api/tutor/students/' + id, 'DELETE').catch(sorry); go('group=' + s.class_id); } } });
}
show();
