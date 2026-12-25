// The child's page: a waiting room, one exercise at a time, and the result. The tutor starts and ends the lesson; this page follows.
import { md } from '/md.js';
import { api, t, getLang, addStrings, initPage, esc, $, onEvents, extractGame, gameFrame, creationCard, toast as popup } from '/common.js';
import { joinCall, inCall } from '/call.js';

addStrings({
  en: {
    pl_hi: 'Hi, {n}!', pl_teacher: 'Teacher: {n}', pl_wait: 'Your lesson will open here by itself.', pl_waitTip: 'Keep this page open.',
    pl_homework: '📚 Homework', pl_start: 'Start', pl_continue: 'Continue', pl_see: 'See my result', pl_of: '{a} of {b} done', pl_on: 'Lesson now', pl_open: 'Open the lesson',
    pl_started: '🚀 Your lesson has started!', pl_text: '📖 Read the text', pl_ex: 'Exercise {a} of {b}', pl_blank: 'blank', pl_write: 'Write your answer', pl_check: 'Check', pl_checking: 'Checking…',
    pl_right_0: 'Correct!', pl_right_1: 'Well done!', pl_right_2: 'Yes, that is it!', pl_second: 'Now it is right!', pl_retry: 'Not yet. One more try!', pl_wrong: 'Not this time. That is OK!', pl_made: 'Great work!',
    pl_answer: 'Right answer:', pl_model: 'A good answer:', pl_yours: 'Your answer:', pl_first: 'First try:', pl_next: 'Next', pl_result: 'My result', pl_skip: 'Skip for now',
    pl_hand: 'Help', pl_handUp: 'Hand up', pl_handSent: '✋ Your teacher can see that you need help.', pl_handSeen: '✋ Your teacher saw your hand.', pl_seen: '👀 Your teacher sees your answers.',
    pl_all: 'You did them all!', pl_over: 'The lesson is over', pl_score: '{a} of {b} right', pl_great: 'Great work!', pl_good: 'Good work!', pl_effort: 'Good effort!',
    pl_stay: 'Your teacher sees your result. Stay on this page.', pl_tap: 'Tap an exercise to see the answer.', pl_back: 'Back', pl_ok: 'OK', pl_play: 'Show my work',
    pl_m_right: 'right', pl_m_second: 'right on the second try', pl_m_retry: 'one more try', pl_m_wrong: 'wrong', pl_m_none: 'not answered',
    pl_e_net: '📡 No internet. Your answer is still here. Press again when the internet is back.', pl_e_try_again: 'We could not check it. Your answer is still here. Press again.',
    pl_e_ai_budget: 'We cannot check this answer right now. Tell your teacher and go on to the next one.', pl_e_limit: 'We cannot check any more written answers today. Go on to the next one.', pl_e_busy: 'One moment, your last answer is still being checked.', pl_e_empty: 'Write your answer first.',
    pl_offBar: '📡 No internet. Trying to come back…', pl_ready: 'Done', pl_readyHelp: 'First make it with the AI. Then press this button.', pl_readyHelp2: 'Do you like it? Press the button. Or ask the AI to change something.',
    pl_aiHi_game: 'Hi! What should your game be like? Write to me and I will build it.', pl_aiHi_creation: 'Hi! What should we make? Write your idea to me.',
    pl_markRight: '✓ Your teacher marked your answer as right!', pl_markWrong: 'Your teacher checked one of your answers again.', pl_dots: 'Exercises',
  },
  az: {
    pl_hi: 'Salam, {n}!', pl_teacher: 'Müəllim: {n}', pl_wait: 'Dərs başlayanda burada özü açılacaq.', pl_waitTip: 'Bu səhifəni bağlama.',
    pl_homework: '📚 Ev tapşırığı', pl_start: 'Başla', pl_continue: 'Davam et', pl_see: 'Nəticəmə bax', pl_of: '{b} tapşırıqdan {a} hazırdır', pl_on: 'İndi dərsdir', pl_open: 'Dərsi aç',
    pl_started: '🚀 Dərs başladı!', pl_text: '📖 Mətni oxu', pl_ex: 'Tapşırıq {a} / {b}', pl_blank: 'boş yer', pl_write: 'Cavabını yaz', pl_check: 'Yoxla', pl_checking: 'Yoxlanılır…',
    pl_right_0: 'Düzdür!', pl_right_1: 'Afərin!', pl_right_2: 'Bəli, düz tapdın!', pl_second: 'İndi düz oldu!', pl_retry: 'Hələ düz deyil. Bir də cəhd et!', pl_wrong: 'Bu dəfə alınmadı. Eybi yox!', pl_made: 'Əla iş!',
    pl_answer: 'Düzgün cavab:', pl_model: 'Belə yazmaq olar:', pl_yours: 'Sənin cavabın:', pl_first: 'İlk cəhd:', pl_next: 'Növbəti', pl_result: 'Nəticəm', pl_skip: 'Hələlik keç',
    pl_hand: 'Kömək', pl_handUp: 'Əlim qalxıb', pl_handSent: '✋ Müəllim kömək istədiyini görür.', pl_handSeen: '✋ Müəllim əlini gördü.', pl_seen: '👀 Müəllim cavablarını görür.',
    pl_all: 'Hamısını etdin!', pl_over: 'Dərs bitdi', pl_score: '{b} tapşırıqdan {a} düzgün', pl_great: 'Əla iş!', pl_good: 'Yaxşı iş!', pl_effort: 'Çalışdığın üçün afərin!',
    pl_stay: 'Müəllim nəticəni görür. Bu səhifədə qal.', pl_tap: 'Cavabı görmək üçün tapşırığa toxun.', pl_back: 'Geri', pl_ok: 'Oldu', pl_play: 'İşimi göstər',
    pl_m_right: 'düzgün', pl_m_second: 'ikinci cəhddə düzgün', pl_m_retry: 'bir cəhd də var', pl_m_wrong: 'səhv', pl_m_none: 'cavab yoxdur',
    pl_e_net: '📡 İnternet yoxdur. Cavabın burada qalıb. İnternet qayıdanda yenidən bas.', pl_e_try_again: 'Yoxlaya bilmədik. Cavabın burada qalıb. Yenidən bas.',
    pl_e_ai_budget: 'Bu cavabı indi yoxlaya bilmirik. Müəlliminə de və növbətiyə keç.', pl_e_limit: 'Bu gün yazılı cavabları daha yoxlaya bilmirik. Növbətiyə keç.', pl_e_busy: 'Bir az gözlə, əvvəlki cavabın yoxlanılır.', pl_e_empty: 'Əvvəlcə cavabını yaz.',
    pl_offBar: '📡 İnternet yoxdur. Yenidən qoşulmağa çalışırıq…', pl_ready: 'Hazırdır', pl_readyHelp: 'Əvvəlcə süni intellektlə işini düzəlt. Sonra bu düyməni bas.', pl_readyHelp2: 'Xoşuna gəldi? Düyməni bas. Ya da süni intellektdən nəyisə dəyişməsini istə.',
    pl_aiHi_game: 'Salam! Oyunun necə olsun? Mənə yaz, düzəldim.', pl_aiHi_creation: 'Salam! Nə hazırlayaq? Fikrini mənə yaz.',
    pl_markRight: '✓ Müəllim cavabını düzgün saydı!', pl_markWrong: 'Müəllim bir cavabına yenidən baxdı.', pl_dots: 'Tapşırıqlar',
  },
});
initPage();

const app = $('#app'), say = (text) => { $('#say').textContent = ''; setTimeout(() => ($('#say').textContent = text), 50); };
const toast = (text, kind) => { document.querySelectorAll('.toast').forEach((d) => d.remove()); popup(text, kind); }; // one message at a time
const tf = (key, vars) => t(key).replace(/\{(\w)\}/g, (_, k) => vars[k]);
const calm = matchMedia('(prefers-reduced-motion: reduce)'), narrow = matchMedia('(max-width:899px)'), mouse = matchMedia('(pointer:fine)');
let me, view = '', run = null, cur = -1; // what is on screen: 'home', 'item' (exercise cur of run) or 'done'
let sending = false, advance = 0, textOpen = true, seenLive = null; // seenLive: the last live lesson this page opened by itself

// Back to the invite page the child came in by, where only the nickname is needed.
let leaving = false;
function ended(closed) {
  if (leaving) return; leaving = true;
  let inv = null; try { inv = localStorage.getItem('invite'); } catch {}
  location.replace((inv ? '/join/' + encodeURIComponent(inv) : '/join') + (closed ? '?closed=1' : ''));
}
// Every request of this page: signed out means leave, no connection (or no reply in 40 seconds) gets the code "net".
async function ask(url, method, body) {
  let timer;
  try { return await Promise.race([api(url, method, body), new Promise((_, no) => (timer = setTimeout(() => no(Object.assign(new Error('slow'), { code: 'net' })), 40000)))]); }
  catch (x) { if (x.status === 401) { ended(x.code === 'room_closed'); return new Promise(() => {}); } if (!x.status) x.code = 'net'; throw x; }
  finally { clearTimeout(timer); }
}

// ---------- answers ----------
const isOver = (a) => !!a && a.state !== 'retry';
const mark = (a) => (!a ? 'none' : a.state === 'right' && a.first ? 'second' : a.state);
const nextOpen = (from) => { for (let k = 1; k <= run.items.length; k++) { const i = (from + k + run.items.length) % run.items.length; if (!isOver(run.answers[run.items[i].id])) return i; } return -1; };
const blanks = (q) => esc(q).replace(/_{3,}/g, `<span class="blank" role="img" aria-label="${esc(t('pl_blank'))}">&nbsp;</span>`);
// What was typed but not sent survives a reload, a language change or a lost connection.
const draftKey = (it) => `pp:${run.id}:${it.id}`;
const draft = { get: (it) => { try { return sessionStorage.getItem(draftKey(it)) || ''; } catch { return ''; } }, set: (it, v) => { try { v ? sessionStorage.setItem(draftKey(it), v) : sessionStorage.removeItem(draftKey(it)); } catch {} } };
let toldAt = '';
function tellAt(item_id) { // the tutor sees which exercise is in front of the child
  if (!run || run.closed) return;
  const key = run.id + ':' + item_id; if (key === toldAt) return; toldAt = key;
  api('/api/play/at', 'POST', { run_id: run.id, item_id }).catch(() => { toldAt = ''; });
}

// ---------- waiting room ----------
function homeworkCards() {
  return me.homework.map((h) => `<button type="button" class="hw" data-run="${h.id}"><span class="hwt"><b>${esc(h.title)}</b><span class="muted">${esc(tf('pl_of', { a: h.done, b: h.total }))}</span></span>
    <span class="hwgo ${h.done >= h.total ? 'fin' : ''}">${h.done >= h.total ? '✓ ' + esc(t('pl_see')) : esc(t(h.done ? 'pl_continue' : 'pl_start'))}</span></button>`).join('');
}
function wireHomework() { app.querySelectorAll('.hw[data-run]').forEach((b) => (b.onclick = () => { b.disabled = true; location.hash = 'work=' + b.dataset.run; })); }
function showHome() {
  clearTimeout(advance); view = 'home'; run = null; app.className = 'page'; bar();
  app.innerHTML = `<div class="home">
    <div class="card hello"><div class="face" aria-hidden="true">${esc(me.avatar)}</div><h1 tabindex="-1">${esc(tf('pl_hi', { n: me.nickname }))}</h1>
      <p class="muted">${esc(me.group)} · ${esc(tf('pl_teacher', { n: me.teacher }))}</p>
      ${me.run ? `<p class="big2">${esc(t('pl_on'))}: <b>${esc(me.run.title)}</b></p><button type="button" class="xl" id="toLive">${esc(t('pl_open'))}</button>`
        : `<div class="pulse" aria-hidden="true"><i></i><i></i><i></i></div><p class="big2">${esc(t('pl_wait'))}</p><p class="muted">${esc(t('pl_waitTip'))}</p>`}</div>
    ${me.homework.length ? `<h2>${esc(t('pl_homework'))}</h2><div class="stack">${homeworkCards()}</div>` : ''}
    <p class="muted seen">${esc(t('seen'))}</p></div>`;
  if ($('#toLive')) $('#toLive').onclick = () => openRun(me.run.id);
  wireHomework();
}

// ---------- a lesson ----------
let opening = 0;
async function openRun(id) {
  const n = ++opening; let r;
  try { r = await ask('/api/play/runs/' + id); }
  catch (x) { if (n !== opening) return; toast(t(x.code === 'net' ? 'pl_offBar' : 'try_again'), 'bad'); if (x.status === 404) { me.homework = me.homework.filter((h) => h.id !== id); } return goHome(); }
  if (n !== opening) return;
  run = r; textOpen = true; toldAt = '';
  if (r.kind === 'live') { seenLive = r.id; if (location.hash) history.replaceState(null, '', location.pathname); }
  const i = nextOpen(-1);
  r.closed || i < 0 ? showDone() : showItem(i);
}
function goHome() { if (location.hash) history.replaceState(null, '', location.pathname); if (run) tellAt(null); showHome(); refresh(); }
const go = (i) => { if (!sending) showItem(i); };
function next() { const i = nextOpen(cur); i < 0 ? showDone() : showItem(i); }

function dots() {
  return run.items.map((it, i) => { const m = mark(run.answers[it.id]);
    return `<button type="button" class="dot2 ${m}" data-i="${i}" ${i === cur ? 'aria-current="step"' : ''} aria-label="${esc(tf('pl_ex', { a: i + 1, b: run.items.length }))}, ${esc(t('pl_m_' + m))}"><span aria-hidden="true">${{ right: '✓', second: '✓', retry: '↻', wrong: '✕' }[m] || i + 1}</span></button>`; }).join('');
}
function paintDots() {
  const nav = $('#dots'); if (!nav) return;
  nav.innerHTML = dots(); nav.querySelectorAll('button').forEach((b) => (b.onclick = () => go(+b.dataset.i)));
  const on = nav.querySelector('[aria-current]'); if (on) nav.scrollLeft = on.offsetLeft - nav.clientWidth / 2 + on.clientWidth / 2;
}
function showItem(i) {
  clearTimeout(advance); view = 'item'; cur = i; chat = null;
  const it = run.items[i]; app.className = 'page' + (it.type === 'build' || run.passage ? ' wide' : ''); bar();
  app.innerHTML = `<div class="lhead"><h1>${esc(run.title)}</h1><span class="muted">${i + 1} / ${run.items.length}</span></div>
    <nav class="dots" id="dots" aria-label="${esc(t('pl_dots'))}"></nav>
    <div class="${run.passage && it.type !== 'build' ? 'cols' : ''}">
      ${run.passage ? `<details class="ptext" ${textOpen || (!narrow.matches && it.type !== 'build') ? 'open' : ''}><summary>${esc(t('pl_text'))}</summary><div class="passage">${esc(run.passage)}</div></details>` : ''}
      <section class="card ex" id="ex"></section>
    </div><p class="muted seen">${esc(t('pl_seen'))}</p>`;
  if (run.passage) { $('.ptext summary').onclick = () => (textOpen = !$('.ptext').open); textOpen = false; } // on a phone the text folds away after the first exercise, one tap brings it back
  paintDots(); paintItem(it); scrollTo(0, 0); tellAt(it.id);
  // On a computer the cursor waits in the answer (its label is the question); on a phone that would open the keyboard over the question.
  const field = !isOver(run.answers[it.id]) && mouse.matches && $('#ans'); (field || $('#q')).focus({ preventScroll: true });
}
// Draws the exercise in its present state: the question, the way to answer, and what came of it.
function paintItem(it) {
  const a = run.answers[it.id], over = isOver(a), ex = $('#ex'); clearTimeout(advance);
  if (it.type === 'build') return paintBuild(it, a);
  let q = blanks(it.q), body = '';
  if (it.type === 'choice') body = `<div class="opts ${it.options.every((o) => o.length < 22) ? 'short' : ''}">${it.options.map((o) => {
    const m = over && a.state === 'right' && o === a.answer ? 'right' : over && o === a.right ? 'right' : a && (o === a.answer || o === a.first) ? 'wrong' : '';
    return `<button type="button" class="opt ${m} ${over ? 'over' : ''}" ${over || m ? 'disabled' : ''}><span class="mk ${m || 'none'}" ${m ? `role="img" aria-label="${esc(t('pl_m_' + m))}"` : 'aria-hidden="true"'}></span><span>${esc(o)}</span></button>`; }).join('')}</div>`;
  else {
    const tag = `aria-labelledby="q" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" maxlength="600" ${over ? 'readonly' : ''}`;
    const val = esc(draft.get(it) || a?.answer || '');
    if (it.type === 'gap') { // the first blank is the field
      const [before, ...after] = it.q.split(/_{3,}/);
      q = `${esc(before)}<input id="ans" class="gap ${over ? a.state : ''}" ${tag} enterkeyhint="done" value="${val}">${blanks(after.join('___'))}`;
    } else body = `<textarea id="ans" rows="3" class="${over ? a.state : ''}" ${tag.replace('autocapitalize="off"', 'autocapitalize="sentences"')} placeholder="${esc(t('pl_write'))}">${val}</textarea>`;
    if (!over) body += `<button class="xl" id="check">${esc(t('pl_check'))}</button>`;
  }
  ex.innerHTML = `<form id="form" novalidate><h2 id="q" class="q" tabindex="-1">${q}</h2>${body}</form><div id="res"></div>${over ? '' : `<p class="foot"><button type="button" class="link" id="skip">${esc(t('pl_skip'))} →</button></p>`}`;
  const field = $('#ans'), fit = () => { if (it.type === 'gap') field.style.width = Math.min(24, Math.max(6, field.value.length + 2)) + 'ch'; };
  if (field && !over) {
    field.oninput = () => { draft.set(it, field.value); fit(); };
    field.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#form').requestSubmit(); } };
  }
  fit();
  $('#form').onsubmit = (e) => { e.preventDefault(); if (field && !over) field.value.trim() ? submit(it, field.value.trim()) : note('info', t('pl_e_empty')); };
  ex.querySelectorAll('.opt').forEach((b, i) => (b.onclick = () => submit(it, it.options[i], b)));
  if ($('#skip')) { $('#skip').hidden = nextOpen(cur) === cur; $('#skip').onclick = () => !sending && next(); }
  if (a) result(it, a);
}
const cheer = () => t('pl_right_' + (cur % 3));
function result(it, a, fresh = false) {
  const m = mark(a), over = isOver(a), title = it.type === 'build' ? t('pl_made') : m === 'right' ? cheer() : t('pl_' + m);
  const lines = [];
  if (a.feedback) lines.push(esc(a.feedback)); else if (a.hint) lines.push('💡 ' + esc(a.hint));
  if (m === 'wrong' && a.right) lines.push(`${esc(t(it.type === 'short' ? 'pl_model' : 'pl_answer'))} <b>${esc(a.right)}</b>`);
  if (a.why) lines.push(esc(a.why));
  const last = nextOpen(cur) < 0;
  $('#res').innerHTML = `<div class="res ${m} ${fresh ? 'fresh' : ''}"><p class="rt"><span class="mk ${m}" aria-hidden="true"></span> ${esc(title)}</p>${lines.map((l) => `<p>${l}</p>`).join('')}</div>
    ${over ? `<button type="button" class="xl next" id="next"><span>${esc(t(last ? 'pl_result' : 'pl_next'))} →</span></button>` : ''}`;
  if ($('#next')) $('#next').onclick = () => !sending && next();
  if (!fresh) return;
  say(title + ' ' + lines.map((l) => l.replace(/<[^>]+>/g, '')).join(' '));
  requestAnimationFrame(() => $('#res').scrollIntoView({ block: 'nearest', behavior: calm.matches ? 'auto' : 'smooth' }));
  // After a right answer the next exercise comes by itself, with time to read; touching anything else on the page keeps this one.
  if (a.state === 'right' && !calm.matches) {
    const ms = Math.min(7000, 1600 + 45 * lines.join('').length);
    $('#next').style.setProperty('--ms', ms + 'ms'); $('#next').classList.add('auto'); advance = setTimeout(next, ms);
  }
  if (over) $('#next').focus({ preventScroll: true }); else (mouse.matches && $('#ans') || $('#q')).focus({ preventScroll: true });
}
const stay = (e) => { if (advance && !e.target.closest?.('#next')) { clearTimeout(advance); advance = 0; $('#next')?.classList.remove('auto'); } };
addEventListener('pointerdown', stay); addEventListener('wheel', stay, { passive: true });
function note(kind, text) { const box = $('#res'); if (!box) return toast(text); box.innerHTML = `<div class="res ${kind} fresh"><p>${esc(text)}</p></div>`; say(text); box.scrollIntoView({ block: 'nearest' }); }
const blockedText = (c) => t(c === 'self_harm' ? 'blocked_self_harm' : c === 'personal_info' ? 'blocked_personal_info' : 'blocked');

async function submit(it, answer, button) {
  if (sending) return;
  sending = true; clearTimeout(advance);
  const r = run, ex = $('#ex'), lock = (on) => { ex.classList.toggle('busy', on); ex.querySelectorAll('.opt, #check, #ready, #ans').forEach((b) => { if (b.id === 'ans') b.readOnly = on; else if (on || !b.matches('.wrong')) b.disabled = on; }); };
  lock(true); button?.classList.add('picked'); if (!mouse.matches) $('#ans')?.blur(); // the phone keyboard would cover the result
  if ($('#check')) $('#check').textContent = t('pl_checking');
  let res, err;
  try { res = await ask(`/api/play/runs/${r.id}/answer`, 'POST', { item_id: it.id, answer, lang: getLang() }); } catch (x) { err = x; }
  sending = false;
  if (run !== r || view !== 'item' || run.items[cur] !== it) return; // the lesson moved on meanwhile
  if (res && !res.blocked) {
    draft.set(it, res.state === 'retry' ? answer : ''); r.answers[it.id] = res; paintDots();
    if (it.type === 'build') paintBuild(it, res, true); else { paintItem(it); result(it, res, true); }
    return;
  }
  lock(false); button?.classList.remove('picked'); if ($('#check')) $('#check').textContent = t('pl_check');
  if (res) { if (res.category !== 'personal_info' && $('#ans')) { $('#ans').value = ''; draft.set(it, ''); } return note(res.category === 'self_harm' ? 'heart' : 'info', blockedText(res.category)); }
  if (err.code === 'run_closed' || err.status === 404) return refresh();
  if (err.code === 'no_output') return note('info', t('pl_readyHelp'));
  note('info', t(['net', 'ai_budget', 'busy', 'limit', 'empty'].includes(err.code) ? 'pl_e_' + err.code : 'pl_e_try_again'));
}

// ---------- "build" exercises: a talk with the AI helper, and what came out of it ----------
let chat = null; // { it, busy, out } of the exercise on screen
const fence = (it) => (it.make === 'creation' ? 'creation' : 'html');
const outputEl = (it, html) => (it.make === 'creation' ? creationCard(html) : Object.assign(gameFrame(html), { className: 'game', title: t('yourGame') }));
// A finished game or card in a reply becomes a short line; one that is still arriving says "building".
function shown(text, done = false) {
  let s = text.replace(/\s*```html[\s\S]*?```\s*/g, `\n\n${t('gameReady')}\n\n`).replace(/\s*```creation[\s\S]*?```\s*/g, `\n\n${t('creationReady')}\n\n`);
  const open = s.search(/```(html|creation)/); if (open >= 0) s = s.slice(0, open) + (done ? '' : '\n' + t('building'));
  return s.replace(/\n{3,}/g, '\n\n').trim();
}
function bubble(role, text) {
  const d = document.createElement('div'); d.className = 'msg ' + role; d.set = (v) => { if (role === 'assistant') { d.classList.add('md'); d.innerHTML = md(v); } else d.textContent = v; $('#log').scrollTop = 1e9; };
  $('#log').append(d); d.set(text); return d;
}
function pane(p) {
  const box = $('.build'); if (!box) return; box.dataset.pane = p;
  for (const [id, on] of [['#tabChat', p === 'chat'], ['#tabOut', p === 'out']]) { $(id).classList.toggle('on', on); $(id).setAttribute('aria-pressed', on); }
}
function setOut(html) {
  chat.out = html; const empty = Object.assign(document.createElement('p'), { className: 'muted empty', textContent: t(chat.it.make === 'creation' ? 'noCreation' : 'noGame') });
  $('#stage').replaceChildren(html ? outputEl(chat.it, html) : empty);
}
function readyState() {
  if (!$('#ready')) return;
  $('#ready').disabled = !chat.out || chat.busy; $('#readyHelp').textContent = t(chat.out ? 'pl_readyHelp2' : 'pl_readyHelp'); $('#send').disabled = chat.busy;
}
async function paintBuild(it, a, fresh = false) {
  const over = isOver(a);
  if (over && chat?.it === it) { for (const x of ['#composer', '.readybox', '.foot']) $(x)?.remove(); pane('out'); return result(it, a, fresh); }
  chat = { it, busy: false, out: null }; const mine = chat;
  $('#ex').innerHTML = `<h2 id="q" class="q task" tabindex="-1">${blanks(it.q)}</h2>
    <div class="build" data-pane="chat"><div class="seg panetabs"><button type="button" id="tabChat">💬 ${esc(t('chat'))}</button><button type="button" id="tabOut">${esc(t(it.make === 'creation' ? 'yourCreation' : 'yourGame'))}</button></div>
      <div class="bcols"><div class="bchat"><div class="log" id="log"></div>
        ${over ? '' : `<form class="composer" id="composer"><textarea id="text" maxlength="1500" rows="2" aria-label="${esc(t('placeholder'))}" placeholder="${esc(t('placeholder'))}">${esc(draft.get(it))}</textarea><button id="send">${esc(t('send'))}</button></form>`}</div>
        <div class="bout" id="stage"></div></div></div>
    ${over ? '' : `<div class="readybox"><button type="button" class="xl ok" id="ready" disabled>✓ ${esc(t('pl_ready'))}</button><p class="muted" id="readyHelp"></p></div>`}<div id="res"></div>
    ${over ? '' : `<p class="foot"><button type="button" class="link" id="skip">${esc(t('pl_skip'))} →</button></p>`}`;
  $('#tabChat').onclick = () => pane('chat'); $('#tabOut').onclick = () => pane('out'); setOut(null); pane('chat'); readyState();
  if (over) result(it, a, fresh); else {
    $('#skip').hidden = nextOpen(cur) === cur; $('#skip').onclick = () => !sending && !mine.busy && next();
    $('#ready').onclick = () => submit(it, '');
    $('#text').oninput = (e) => draft.set(it, e.target.value);
    $('#text').onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#composer').requestSubmit(); } };
    $('#composer').onsubmit = (e) => { e.preventDefault(); talk(mine, it); };
  }
  bubble('assistant', t('pl_aiHi_' + (it.make === 'creation' ? 'creation' : 'game')));
  let old = []; try { old = await ask(`/api/play/runs/${run.id}/chat/${it.id}`); } catch {}
  if (chat !== mine) return;
  for (const m of old) bubble(m.role, m.role === 'assistant' ? shown(m.content, true) : m.content);
  const last = old.map((m) => m.role === 'assistant' && extractGame(m.content, fence(it))).filter(Boolean).pop();
  if (last) { setOut(last); pane('out'); } readyState();
}
async function talk(c, it) {
  const field = $('#text'), text = field.value.trim(); if (!text || c.busy) return;
  c.busy = true; field.value = ''; draft.set(it, ''); readyState(); $('#log').querySelectorAll('.note').forEach((n) => n.remove());
  const mine = bubble('user', text), reply = bubble('assistant', t('thinking'));
  // Nothing arrived: the question goes back into the field so it can be sent again.
  const giveBack = (why) => { reply.remove(); mine.remove(); if (chat === c) { field.value = text; draft.set(it, text); bubble('note', why); say(why); } };
  try {
    const r = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ run_id: run.id, item_id: it.id, text, lang: getLang() }) });
    if (r.status === 401) return ended((await r.json().catch(() => ({}))).error === 'room_closed');
    if ((r.headers.get('content-type') || '').includes('json')) {
      const j = await r.json();
      if (j.blocked) { reply.remove(); if (chat === c) { bubble('note', blockedText(j.category)); say(blockedText(j.category)); } }
      else if (j.error === 'locked') { reply.remove(); refresh(); } else giveBack(t(j.error));
    } else {
      const reader = r.body.getReader(), dec = new TextDecoder(); let full = '';
      for (;;) { const { done, value } = await reader.read(); if (done) break; full += dec.decode(value, { stream: true }); if (chat === c) reply.set(shown(full.split('\u0000')[0]) || t('thinking')); }
      if (chat !== c) return;
      const [body, end] = full.split('\u0000'), why = { error: 'try_again', cut: 'cutOffMsg', refused: 'refusedMsg' }[end]; // after a NUL the server says how the reply ended badly
      const kept = why && end !== 'cut' ? '' : shown(body, true);
      if (kept) reply.set(kept); else reply.remove();
      if (why) { bubble('note', t(why)); say(t(why)); }
      const out = extractGame(body, fence(it));
      if (out) { setOut(out); pane('out'); say(t(it.make === 'creation' ? 'creationReady' : 'gameReady')); } else if (kept) say(kept);
    }
  } catch { giveBack(t('pl_e_net')); }
  finally { c.busy = false; if (chat === c) readyState(); }
}

// ---------- the end ----------
function showDone() {
  clearTimeout(advance); view = 'done'; app.className = 'page'; chat = null; tellAt(null); bar();
  const total = run.items.length, right = run.items.filter((it) => run.answers[it.id]?.state === 'right').length, part = right / total, waiting = run.kind === 'live' && !run.closed;
  const todo = me.homework.filter((h) => h.done < h.total && h.id !== run.id);
  app.innerHTML = `<div class="card fin">${part >= .5 ? `<div class="confetti" aria-hidden="true">${'<i></i>'.repeat(14)}</div>` : ''}
      <div class="face" aria-hidden="true">${part >= .8 ? '🏆' : part >= .5 ? '🎉' : '💪'}</div><h1 tabindex="-1">${esc(t(part >= .8 ? 'pl_great' : part >= .5 ? 'pl_good' : 'pl_effort'))}</h1>
      <p class="score">${esc(tf('pl_score', { a: right, b: total }))}</p><p class="muted">${esc(run.title)}${waiting || run.kind === 'homework' ? '' : ' · ' + esc(t('pl_over'))}</p>
      ${waiting ? `<p class="big2">${esc(t('pl_stay'))}</p>` : `<button type="button" class="xl" id="ok">${esc(t('pl_ok'))}</button>`}</div>
    <p class="muted" style="margin:18px 0 8px">${esc(t('pl_tap'))}</p>
    <div class="list">${run.items.map((it, i) => { const a = run.answers[it.id], m = mark(a);
      const line = (k, v) => (v ? `<p><span class="muted">${esc(t(k))}</span> ${esc(v)}</p>` : '');
      return `<details class="done1" data-i="${i}"><summary><span class="mk ${m}" role="img" aria-label="${esc(t('pl_m_' + m))}"></span><span class="dq">${blanks(it.q)}</span></summary><div class="din">
        ${!a || (!a.answer && it.type !== 'build') ? `<p class="muted">${esc(t('pl_m_' + (a ? m : 'none')))}</p>` : it.type === 'build' ? `<button type="button" class="ghost show">${esc(t('pl_play'))}</button>`
          : (a.first && a.first !== a.answer ? line('pl_first', a.first) : '') + line('pl_yours', a.answer)}
        ${a?.right && (m === 'wrong' || !a.answer) ? `<p><span class="muted">${esc(t(it.type === 'short' ? 'pl_model' : 'pl_answer'))}</span> <b>${esc(a.right)}</b></p>` : ''}${a?.feedback ? `<p>${esc(a.feedback)}</p>` : ''}${a?.why ? `<p>${esc(a.why)}</p>` : ''}</div></details>`; }).join('')}</div>
    ${waiting && todo.length ? `<h2>${esc(t('pl_homework'))}</h2><div class="stack">${homeworkCards()}</div>` : ''}`;
  if ($('#ok')) $('#ok').onclick = goHome;
  wireHomework(); scrollTo(0, 0); $('h1', app).focus({ preventScroll: true });
  app.querySelectorAll('.show').forEach((b) => (b.onclick = async () => {
    const it = run.items[+b.closest('details').dataset.i]; b.disabled = true;
    try { const old = await ask(`/api/play/runs/${run.id}/chat/${it.id}`), html = old.map((m) => m.role === 'assistant' && extractGame(m.content, fence(it))).filter(Boolean).pop(); if (html) b.replaceWith(outputEl(it, html)); }
    catch { b.disabled = false; toast(t('try_again'), 'bad'); }
  }));
}

// ---------- the top bar, the hand, the video call ----------
function bar() {
  $('#me').textContent = `${me.avatar} ${me.nickname}`;
  $('#back').hidden = !(run && (run.kind === 'homework' || view === 'done')); // during a live lesson there is nowhere else to go
  $('#hand').hidden = !(run && run.kind === 'live' && !run.closed);
  $('#hand').setAttribute('aria-pressed', !!me.hand); $('#handT').textContent = t(me.hand ? 'pl_handUp' : 'pl_hand');
}
$('#back').onclick = () => { if (!sending) goHome(); };
$('#hand').onclick = async () => {
  me.hand = !me.hand; bar(); const up = me.hand;
  try { await ask('/api/play/hand', 'POST', { up }); if (up) { toast(t('pl_handSent'), 'ok'); say(t('pl_handSent')); } } catch { me.hand = !up; bar(); toast(t('try_again'), 'bad'); }
};
function renderCall() {
  const c = me?.call, show = c?.open && !inCall();
  $('#callBanner').hidden = !show; if (!show) return;
  $('#callBanner').innerHTML = `<span>📹 ${esc(t('call_banner'))}</span> ` + (c.full ? `<b>${esc(t('call_full'))}</b>` : `<button id="joinCall">${esc(t('call_join'))}</button>`);
  if ($('#joinCall')) $('#joinCall').onclick = async () => {
    $('#joinCall').disabled = true; // children come in with the camera and the microphone off
    await joinCall({ events: '/api/student/call/events', me: { name: me.nickname, avatar: me.avatar }, mic: false, cam: false, onLeave: renderCall }); renderCall();
  };
}

// ---------- following the tutor ----------
// Asks the server what is going on and moves to the right place. Nothing on screen is redrawn when nothing changed, so a half-typed answer stays.
let refreshing = null, again = false;
function refresh() {
  if (refreshing) { again = true; return refreshing; }
  return (refreshing = follow().catch(() => {}).finally(() => { refreshing = null; if (again) { again = false; refresh(); } }));
}
async function follow() {
  me = await ask('/api/play/me'); renderCall();
  if (me.run && me.run.id !== seenLive) { // a new lesson started: go there, whatever is open
    if (run && !run.closed) toast(t('pl_started'), 'ok');
    return openRun(me.run.id);
  }
  if (run) {
    const open = run.kind === 'live' ? me.run?.id === run.id : me.homework.some((h) => h.id === run.id);
    if (!open && !run.closed) {
      let r; try { r = await ask('/api/play/runs/' + run.id); } catch (x) { if (x.status === 404) { run = null; if (location.hash) history.replaceState(null, '', location.pathname); showHome(); } return; }
      if (run?.id !== r.id) return;
      run = r; if (r.closed) { sending = false; showDone(); say(t('pl_over')); }
    }
    return bar();
  }
  if (view === 'home') showHome();
}
// The tutor marked an answer.
function marked(id, result) {
  if (result.state === 'right') result.feedback = ''; // what the AI said about it no longer counts
  run.answers[id] = result;
  if (view === 'done') showDone(); else if (view === 'item') { paintDots(); if (run.items[cur].id === id && !sending) paintItem(run.items[cur]); }
}
// A mark that came while the stream was away is not sent again, so the answers are compared once it is back.
async function catchUp() {
  if (!run) return;
  const id = run.id, was = Object.fromEntries(Object.entries(run.answers).map(([k, a]) => [k, a.state])), r = await ask('/api/play/runs/' + id);
  if (run?.id === id && !sending) for (const [k, a] of Object.entries(r.answers)) if (was[k] && a.state !== was[k] && run.answers[k].state === was[k]) marked(k, a);
}
function route() {
  const id = +(location.hash.match(/work=(\d+)/)?.[1] || 0);
  if (id) { if (run?.id !== id) openRun(id); } else if (run?.kind === 'homework') { tellAt(null); showHome(); refresh(); }
}
addEventListener('hashchange', route);

try { me = await ask('/api/play/me'); }
catch { app.innerHTML = `<div class="card fin"><p class="big2">${esc(t('pl_offBar'))}</p></div>`; for (;;) { await new Promise((r) => setTimeout(r, 3000)); try { me = await ask('/api/play/me'); break; } catch {} } }
renderCall(); showHome();
if (me.run) await openRun(me.run.id); else route();

let opened = false;
const es = onEvents('/api/student/events', (ev) => {
  if (ev.type === 'closed') { es.close(); return ended(true); }
  if (ev.type === 'run') refresh();
  if (ev.type === 'call') { me.call = ev.call; renderCall(); }
  if (ev.type === 'hand') { me.hand = ev.up; bar(); if (!ev.up) toast(t('pl_handSeen'), 'ok'); }
  if (ev.type === 'mark' && run?.id === ev.run_id) {
    marked(ev.item_id, ev.result); toast(t(ev.result.state === 'right' ? 'pl_markRight' : 'pl_markWrong'), ev.result.state === 'right' ? 'ok' : '');
  }
});
let gap = null; // a gap of a moment is normal and nothing to worry about; the time counts from the first failed try
es.onopen = () => { clearTimeout(gap); gap = null; $('#offline').hidden = true; if (opened) { toldAt = ''; if (view === 'item') tellAt(run.items[cur].id); catchUp().catch(() => {}); } opened = true; refresh(); }; // something may have been missed: before this stream opened, or in a gap
// A closed stream after an error means the server refused it: signed out. Anything else is the network, and the browser tries again.
es.onerror = () => { gap ??= setTimeout(() => { $('#offline').hidden = es.readyState === EventSource.OPEN; }, 3000); setTimeout(() => { if (es.readyState === EventSource.CLOSED) ask('/api/play/me').then(() => setTimeout(() => location.reload(), 3000), () => setTimeout(es.onerror, 4000)); }, 500); };
addEventListener('offline', () => ($('#offline').hidden = false)); addEventListener('online', () => { $('#offline').hidden = es.readyState === EventSource.OPEN; refresh(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); }); // phones stop the stream while the screen is off

// Tells the tutor whether this page is in front of the child (the same as in the AI courses, see student.html).
let awayTimer, reported = null;
const sendAway = (away) => { reported = away; fetch('/api/student/attention', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ away }), keepalive: true }).catch(() => {}); };
const checkAway = () => {
  const away = document.hidden ? 'tab' : !document.hasFocus() && document.activeElement?.tagName !== 'IFRAME' ? 'window' : null; // playing the game moves focus into its frame
  clearTimeout(awayTimer); if (away === reported) return;
  if (!away) sendAway(null); else awayTimer = setTimeout(() => sendAway(away), 3000); // short glances away are not reported
};
document.addEventListener('visibilitychange', checkAway); addEventListener('focus', checkAway); addEventListener('blur', () => setTimeout(checkAway, 200)); checkAway();
setInterval(() => { if (!document.hidden) { reported = undefined; checkAway(); } }, 30000);
