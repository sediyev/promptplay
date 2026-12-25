// Public home page: language, the topic box, and the live demo. The page is complete Azerbaijani HTML without this file.
import { t, getLang, setLang, langHtml, applyI18n, addStrings, esc, api, $ } from '/common.js';
import { HOME } from '/home-i18n.js';

addStrings(HOME);
const root = document.documentElement, $$ = (s, r = document) => [...r.querySelectorAll(s)];
const store = (k, v) => { try { return v === undefined ? localStorage.getItem(k) : localStorage.setItem(k, v); } catch { return null; } };

// ---------- language: switches without a reload ----------
function applyLang() {
  applyI18n();
  $$('[data-meta]').forEach((m) => (m.content = t(m.dataset.meta)));
  $('#lang').innerHTML = langHtml();
  if (store('hadAccount')) { $('#enter').textContent = t('n_mine'); $('#enter').href = '/app'; } // someone who has signed in here before
  board(); phone();
}
$('#lang').onclick = () => { setLang(getLang() === 'az' ? 'en' : 'az'); applyLang(); };

// ---------- the box: nothing is sent from here; the tutor app picks the text up after sign-in ----------
const topic = $('#topic');
const fill = (text) => { topic.value = text; $('#topicErr').textContent = ''; $('#box').scrollIntoView({ block: 'center', behavior: 'instant' }); topic.focus({ preventScroll: true }); };
$('#box').onsubmit = (e) => {
  e.preventDefault();
  const text = topic.value.trim();
  if (text.length < 3) { $('#topicErr').textContent = t('bx_empty'); return topic.focus(); }
  store('draftTopic', text); location = '/app';
};
topic.oninput = () => ($('#topicErr').textContent = '');
topic.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#box').requestSubmit(); } };
$$('[data-try]').forEach((b) => (b.onclick = () => fill(b.textContent)));
$$('[data-topic]').forEach((b) => (b.onclick = () => fill(t(b.dataset.topic))));
$('#again').onclick = () => fill(topic.value);

// ---------- the demo: a canned lesson. The visitor answers as one child, three more answer by themselves ----------
const QS = [
  { q: 'Yesterday I ___ to the park.', o: ['go', 'went', 'goes'], a: 'went', h: 'h1' }, { q: 'She ___ her homework last night.', o: ['did', 'do', 'does'], a: 'did', h: 'h2' },
  { q: "We didn't ___ the film.", o: ['saw', 'seen', 'see'], a: 'see', h: 'h3' }, { q: '___ you at home last night?', o: ['Was', 'Were', 'Did'], a: 'Were', h: 'h4' }];
const KIDS = [['Leo', '🦁'], ['Nur', '🐼'], ['Ayla', '🦉']];
// [tenths of a second, child, question, answer]
const SCRIPT = [[8, 0, 0, 'went'], [14, 1, 0, 'goes'], [20, 2, 0, 'went'], [27, 0, 1, 'did'], [33, 1, 0, 'went'], [40, 2, 1, 'did'], [48, 0, 2, 'saw'], [55, 1, 1, 'did'], [62, 2, 2, 'seen'], [70, 0, 2, 'see'], [77, 2, 2, 'saw'], [86, 0, 3, 'Were'], [94, 2, 3, 'Were'], [104, 1]];
let mine, cells, step, clock, playing, stuck, picked, now, popped;
const mark = (c) => (!c ? 'none' : c.at(-1).ok ? (c.length > 1 ? 'second' : 'right') : c.length > 1 ? 'wrong' : 'retry');
const over = (c) => ['right', 'second', 'wrong'].includes(mark(c));
function answer(who, n, text) { (cells[who][n] ??= []).push({ text, ok: text === QS[n].a }); popped = `${who}.${n}`; }
function reset() { cells = { me: [], 0: [], 1: [], 2: [] }; mine = 0; step = 0; clock = 0; stuck = false; picked = null; popped = null; }

function board() {
  const row = (who, name, face) => {
    const c = cells[who], done = c.filter(over).length, help = who === 1 && stuck, right = c.filter((x) => x && x.at(-1).ok).length;
    return `<tr${who === 'me' ? ' class="me"' : ''}><td>${face} ${esc(name)}</td>${QS.map((_, n) => { const m = mark(c[n]), id = `${who}.${n}`;
      return `<td><button type="button" class="mk ${m}${popped === id ? ' pop' : ''}" data-cell="${id}" aria-pressed="${picked === id}" aria-label="${esc(`${name}, ${t('d_q')} ${n + 1}: ${t('d_' + m)}`)}"></button></td>`; }).join('')}
      <td${help ? ' class="help"' : ''}>${help ? '✋ ' + t('d_stuck') : `${right}/4${done === 4 ? ' 🏁' : ''}`}</td></tr>`;
  };
  const focus = document.activeElement?.dataset?.cell;
  $('#board').innerHTML = `<table><thead><tr><th scope="col">${t('d_name')}</th>${QS.map((_, n) => `<th scope="col"><span aria-label="${t('d_q')} ${n + 1}">${n + 1}</span></th>`).join('')}<th scope="col">${t('d_state')}</th></tr></thead>
    <tbody>${row('me', t('d_you'), '🦊')}${KIDS.map(([n, f], i) => row(i, n, f)).join('')}</tbody></table>
    <p class="detail">${detail()}</p><p style="margin:.7rem 0 0"><button type="button" class="ghost ctl" id="ctl">${step >= SCRIPT.length ? '↻ ' + t('d_again') : playing ? '❚❚ ' + t('d_pause') : '▶ ' + t('d_go')}</button></p>`;
  $$('[data-cell]').forEach((b) => (b.onclick = () => { picked = b.dataset.cell; popped = null; board(); }));
  $('#ctl').onclick = () => { if (step >= SCRIPT.length) { reset(); phone(); play(true); } else play(!playing); board(); };
  if (focus) $(`[data-cell="${focus}"]`)?.focus({ preventScroll: true });
  popped = null;
}
function detail() {
  if (!picked) return stuck ? `<b>${t('d_help')}</b>` : t('d_tip');
  const [who, n] = picked.split('.'), c = cells[who][n], name = who === 'me' ? t('d_you') : KIDS[who][0];
  return `<b>${esc(name)}</b>, <span lang="en">${esc(QS[n].q)}</span><br>${!c ? t('d_none') : `${t(who === 'me' ? 'd_yours' : 'd_wrote')} ${c.map((x) => `<b lang="en">${esc(x.text)}</b> ${x.ok ? '✓' : '✕'}`).join(` ${t('d_then')} `)}`}`;
}
function phone(said) {
  const q = QS[mine], c = cells.me[mine], m = mark(c), end = over(c), head = `<div class="dots" aria-hidden="true">${QS.map((_, n) => `<i class="${n < mine || (n === mine && end) ? 'on' : ''}"></i>`).join('')}</div>`;
  if (!q) { $('#phone').innerHTML = head + `<p class="q" style="margin-top:1rem;text-align:center"><span style="font-size:3rem;display:block" aria-hidden="true">🎉</span>${t('d_fin')}</p>`; return; }
  $('#phone').innerHTML = `${head}<p class="q" lang="en">${esc(q.q).replace('___', '<span class="blank">&nbsp;</span>')}</p><div class="opts" lang="en">${q.o.map((o) => {
    const tried = c?.some((x) => x.text === o), good = end && o === q.a; return `<button type="button" class="${good ? 'good' : tried ? 'bad' : ''}" ${end || tried ? 'disabled' : ''}>${esc(o)}</button>`; }).join('')}</div>
    <p class="re" role="status">${m === 'right' ? '✓ ' + t('d_ok') : m === 'second' ? '✓ ' + t('d_ok2') : m === 'wrong' ? `${t('d_no')} <b lang="en">${q.a}</b>` : m === 'retry' ? '💡 ' + t(q.h) : ''}</p>${end ? `<button type="button" class="next">${t('d_next')}</button>` : ''}`;
  $$('.opts button', $('#phone')).forEach((b) => (b.onclick = () => { answer('me', mine, b.textContent); picked = null; board(); phone(true); }));
  if ($('.next')) { $('.next').onclick = () => { mine++; phone(true); }; }
  if (said) ($('.next') || $('.opts button:not(:disabled)'))?.focus({ preventScroll: true });
}
function tick() {
  clock++; let moved = false;
  while (step < SCRIPT.length && SCRIPT[step][0] <= clock) { const [, who, n, text] = SCRIPT[step++]; text ? answer(who, n, text) : (stuck = true); moved = true; }
  if (step >= SCRIPT.length) play(false);
  if (moved) board();
}
function play(on) { playing = on; clearInterval(now); if (on) now = setInterval(tick, 100); }
reset();
if (matchMedia('(prefers-reduced-motion:reduce)').matches) { while (step < SCRIPT.length) tick(); } // the finished board, no movement
else new IntersectionObserver(([e], io) => { if (e.isIntersecting) { io.disconnect(); play(true); board(); } }, { threshold: 0.4 }).observe($('#board'));
applyLang();
root.classList.remove('pend');

// ---------- how to reach us: only shown when the owner of the site has set it ----------
api('/api/site').then(({ contact }) => {
  if (!contact) return;
  const a = $('#contactLink'); a.textContent = contact.replace(/^https?:\/\//, '');
  a.href = /^https?:\/\//.test(contact) ? contact : contact.includes('@') ? 'mailto:' + contact : 'tel:' + contact.replace(/[^\d+]/g, '');
  $('#contact').hidden = false;
}).catch(() => {});
