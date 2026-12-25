// The ready-made lessons in server/ready: every exercise can be answered and marked in both languages. No server needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

process.env.DB_PATH = ':memory:'; process.env.ANTHROPIC_API_KEY ||= 'x'; // tutor.js opens the database and the AI client when it loads
const { loadReady } = await import('../server/tutor.js');
const { cleanItems, matches, TYPES } = await import('../server/tutor-ai.js');

const LESSONS = loadReady(path.join(import.meta.dirname, '..', 'server', 'ready')), LANGS = ['az', 'en'];
const isPair = (v) => v && typeof v === 'object' && !Array.isArray(v) && ('az' in v || 'en' in v);
const flat = (v, lang) => (isPair(v) ? v[lang] : Array.isArray(v) ? v.map((x) => flat(x, lang)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, flat(x, lang)])) : v);
// Every text of a lesson with the place it stands in: [where, text, language or null when it is the same in both]
function texts(v, where = '', lang = null, out = []) {
  if (typeof v === 'string') out.push([where, v, lang]);
  else if (isPair(v)) for (const l of LANGS) texts(v[l], `${where}.${l}`, l, out);
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) texts(x, `${where}.${k}`, lang, out);
  return out;
}
const each = (fn) => { for (const l of LESSONS) for (const lang of LANGS) l.items.forEach((it, n) => fn(flat(it, lang), `${l.slug} ${n + 1} (${lang})`, l)); };

test('twelve lessons ship, half English and half computers, each long enough and with a mix of exercises', () => {
  assert.equal(LESSONS.length, 12);
  for (const s of ['english', 'computers']) assert.equal(LESSONS.filter((l) => l.subject === s).length, 6, s);
  assert.deepEqual(LESSONS.map((l) => l.order), LESSONS.map((_, i) => i + 1));
  for (const l of LESSONS) {
    assert.ok(l.items.length >= 8 && l.items.length <= 12, `${l.slug} has ${l.items.length} exercises`);
    assert.ok(new Set(l.items.map((i) => i.type)).size >= 3, `${l.slug} mixes at least three types`);
    assert.ok(l.items.every((i) => TYPES.includes(i.type)), l.slug);
    if (l.subject === 'computers') assert.equal(l.items.at(-1).type, 'build', `${l.slug} ends with something the child makes`);
    assert.ok(l.emoji, l.slug);
    for (const lang of LANGS) { assert.ok(l.title[lang].length <= 40, `${l.slug} title (${lang})`); assert.ok(l.level[lang].length <= 30, `${l.slug} level (${lang})`); }
  }
});

test('both languages are complete, and the Azerbaijani is written, not copied', () => {
  for (const l of LESSONS) {
    const walk = (v, where) => {
      if (isPair(v)) {
        assert.deepEqual(Object.keys(v).sort(), LANGS, where);
        assert.equal(Array.isArray(v.az), Array.isArray(v.en), where);
      } else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, `${where}.${k}`);
    };
    walk(l, l.slug);
    for (const it of l.items) for (const k of ['hint', 'why']) { assert.ok(isPair(it[k]), `${l.slug}: ${k} of "${it.q.en ?? it.q}"`); assert.notEqual(it[k].az, it[k].en); }
    if (l.subject === 'computers') for (const it of l.items) assert.ok(isPair(it.q) && it.q.az !== it.q.en, `${l.slug}: ${it.q.en ?? it.q}`);
  }
  assert.ok(LESSONS.every((l) => /[əğıöüşç]/.test(JSON.stringify(l.items.map((i) => i.why.az)))));
});

test('content rules: no "yarat", no dash punctuation, no links, nothing empty or untrimmed', () => {
  for (const l of LESSONS) for (const [where, text, lang] of texts(l, l.slug)) {
    assert.ok(text && text === text.trim(), `${where} is empty or untrimmed`);
    assert.doesNotMatch(text, /[—–]| - /, where);
    assert.doesNotMatch(text, /https?:|www\.|\.(com|az|org)\b/i, where);
    if (lang !== 'en') assert.doesNotMatch(text, /yarat/i, where);
  }
});

test('every exercise survives the same checks as an AI written one, unchanged, in both languages', () => {
  for (const l of LESSONS) for (const lang of LANGS) {
    const items = flat(l.items, lang), clean = cleanItems(items);
    assert.equal(clean.length, items.length, `${l.slug} (${lang})`);
    items.forEach((it, n) => {
      const c = clean[n], where = `${l.slug} ${n + 1} (${lang})`;
      for (const k of ['q', 'hint', 'why']) assert.equal(c[k], it[k], `${where} ${k} was cut`);
      if (it.options) assert.deepEqual(c.options, it.options, where);
      if (it.type !== 'build') assert.deepEqual(c.answers, it.answers, where); else assert.equal(c.make, it.make, where);
    });
  }
});

test('choices: different options, one right answer, and it is not always in the same place', () => {
  const places = [0, 0, 0, 0];
  each((it, where) => {
    if (it.type !== 'choice') return;
    assert.ok(it.options.length >= 3 && it.options.length <= 4, where);
    assert.equal(new Set(it.options.map((o) => o.toLowerCase())).size, it.options.length, where);
    assert.equal(it.answers.length, 1, where); places[it.options.indexOf(it.answers[0])]++;
  });
  const all = places.reduce((a, b) => a + b);
  for (const n of places.slice(0, 3)) assert.ok(n / all > 0.2 && n / all < 0.5, `right options stand at ${places}`);
  for (const l of LESSONS) assert.ok(new Set(l.items.filter((i) => i.type === 'choice').map((i) => flat(i, 'en')).map((i) => i.options.indexOf(i.answers[0]))).size > 1, l.slug);
});

test('gaps: one blank, every listed filling is accepted, and the hint does not give it away', () => {
  each((it, where) => {
    if (it.type !== 'gap') return;
    assert.equal(it.q.split('___').length, 2, `${where} has one blank`);
    for (const a of it.answers) { assert.ok(matches(it, a) && matches(it, ` ${a.toUpperCase()}. `), `${where}: ${a}`); }
    assert.ok(!it.hint.toLowerCase().split(/[^\p{L}\d']+/u).includes(it.answers[0].toLowerCase()), `${where}: the hint contains the answer`);
  });
});
