// Static checks for the public pages: home, login, join, parent report, shared lesson, privacy. No server, no browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { HOME } from '../public/home-i18n.js';
import { sync } from '../scripts/sync-home.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), PUB = path.join(ROOT, 'public');
const read = (f) => fs.readFileSync(path.join(PUB, f), 'utf8');
const html = read('index.html'), css = read('home.css'), join = read('join.html');
const JS = ['home.js', 'home-i18n.js'], PAGES = ['index.html', 'login.html', 'join.html', 'report.html', 'shared.html', 'privacy.html'];
// Texts of a page: { az: {...}, en: {...} }, from the home dictionary or from the page's own addStrings({...}) or T = {...}
const strings = (f) => (f === 'index.html' ? HOME : new Function('return ' + read(f).match(/(?:addStrings\(|const T = )(\{[^]*?\n\})\)?;/)[1])());

test('every page has the same strings in every language: none empty, no dash punctuation, no "yarat", no placeholders', () => {
  for (const f of PAGES.filter((p) => p !== 'privacy.html')) {
    const dict = strings(f), langs = Object.keys(dict), keys = new Set(langs.flatMap((l) => Object.keys(dict[l])));
    assert.deepEqual(langs.sort(), f === 'report.html' ? ['az', 'en', 'ru'] : ['az', 'en'], f);
    // Codes from the server have their English text in common.js; a page only changes them where the teacher is addressed differently.
    const shared = new Set(f === 'login.html' ? ['bad_name', 'bad_email', 'too_many'] : []);
    for (const k of keys) for (const l of langs) {
      const v = dict[l][k]; if (v === undefined && shared.has(k)) continue;
      assert.ok(typeof v === 'string' && v.trim() === v && v, `${f} ${l}.${k} is missing, empty or has stray spaces`);
      assert.ok(!/[—–]| - /.test(v), `${f} ${l}.${k} has a dash used as punctuation`);
      assert.ok(!/\[[A-Z ]+\]/.test(v), `${f} ${l}.${k} is a placeholder`);
      if (l === 'az') assert.ok(!/yarat/i.test(v), `${f} az.${k}`);
    }
    for (const k of keys) if (dict.az[k] === dict.en[k]) assert.match(k, /^(s1_q)$/, `${f} ${k} is not translated`);
  }
  for (const f of PAGES) assert.ok(!/\[[A-Z][A-Z ]+\]|TODO/.test(read(f)), f + ' has a placeholder');
  const [az, en] = ['az', 'en'].map((l) => read('privacy.html').match(new RegExp(`<article lang="${l}">([^]*?)</article>`))[1]);
  for (const tag of ['h2', 'p', 'li']) assert.equal(az.split(`<${tag}`).length, en.split(`<${tag}`).length, `privacy: as many <${tag}> in both languages`);
  assert.ok(!/[—–]|yarat/i.test(az + en)); for (const days of ['180', '30']) assert.ok(az.includes(days) && en.includes(days));
});

test('every string a page asks for exists', () => {
  const common = read('common.js');
  for (const f of PAGES.filter((p) => !['privacy.html', 'report.html'].includes(p))) {
    const dict = strings(f), text = read(f) + (f === 'index.html' ? read('home.js') : '');
    const used = [...text.matchAll(/data-(?:t|aria|meta|ph)="(\w+)"/g), ...text.matchAll(/\bt\('(\w+)'\)/g)].map((m) => m[1]);
    assert.ok(used.length > 3);
    for (const k of new Set(used)) assert.ok(k in dict.az || new RegExp(`\\b${k}:`).test(common), `${f} uses "${k}", which has no text`);
  }
  for (const m of html.matchAll(/data-topic="(\w+)"/g)) assert.ok(m[1] in HOME.az);
});

test('the static Azerbaijani text in index.html is in sync with the dictionary (run "npm run home:sync")', () => {
  assert.equal(sync(html), html);
  assert.ok(!html.includes('[['), 'a key is missing from the az dictionary');
});

test('home page structure: one h1, landmarks, one box with one button, meta tags with full addresses', () => {
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1);
  assert.match(html, /<html lang="az">/); assert.match(html, /<main id="main"/); assert.match(html, /<footer>/); assert.match(html, /<header /);
  for (const m of ['name="description"', 'property="og:title"', 'property="og:description"', 'property="og:image" content="__ORIGIN__/og.jpg"', 'property="og:url" content="__ORIGIN__/"', 'name="twitter:card"']) assert.match(html, new RegExp('<meta [^>]*' + m), m);
  const levels = [...html.matchAll(/<h([1-6])[\s>]/g)].map((m) => +m[1]);
  levels.forEach((l, i) => assert.ok(i === 0 || l <= levels[i - 1] + 1, `heading level jumps to h${l}`));
  const box = html.match(/<form class="box"[^]*?<\/form>/)[0];
  assert.match(box, /<label for="topic"/); assert.equal((box.match(/<button class=/g) || []).length, 1); assert.equal((box.match(/data-try/g) || []).length, 4);
  assert.ok((html.match(/data-t="eg"/g) || []).length >= 3, 'every made-up lesson, answer and note is labelled as an example');
  assert.match(read('home.js'), /store\('draftTopic', text\); location = '\/app'/);
  assert.match(html, /id="contact" hidden/, 'a contact is only shown when the site has one');
});

test('every link on the public pages leads to a real page', () => {
  const routes = new Set(['/', '/app', '/play', '/login', '/privacy', '/join']), server = fs.readFileSync(path.join(ROOT, 'server', 'index.js'), 'utf8');
  for (const r of ['/app', '/play', '/login', '/privacy']) assert.ok(server.includes(`'${r}'`), r);
  for (const f of PAGES) {
    const text = read(f), ids = new Set([...text.matchAll(/\bid="(\w+)"/g)].map((m) => m[1]));
    for (const [, href] of text.matchAll(/<a [^>]*href="([^"$]*)"/g)) {
      const [url, hash] = href.replace('__ORIGIN__', '').split('#');
      if (!url) { assert.ok(ids.has(hash), `${f}: #${hash}`); continue; }
      assert.ok(routes.has(url) || server.includes(`'${url}'`) || fs.existsSync(path.join(PUB, url)) || fs.existsSync(path.join(PUB, url + '.html')), `${f} links to ${href}`);
    }
    for (const [, src] of text.matchAll(/(?:src|href)="(?:__ORIGIN__)?(\/[\w./-]+\.\w+)"/g)) assert.ok(fs.existsSync(path.join(PUB, src)), `${f} needs ${src}`);
    for (const [, src] of text.matchAll(/content="__ORIGIN__(\/[\w-]+\.\w+)"/g)) assert.ok(fs.existsSync(path.join(PUB, src)), `${f} needs ${src}`);
  }
  for (const f of ['report.html', 'shared.html', 'join.html']) assert.match(read(f), /<meta name="robots" content="noindex">/, f + ' is only for people with the link');
});

test('zero third-party requests', () => {
  for (const f of [...PAGES, 'home.css', 'app.css', ...JS]) {
    const text = read(f);
    for (const m of text.matchAll(/https?:\/\/[^\s"'`)<>]+/g)) assert.equal(m[0], 'http://www.w3.org/2000/svg', `${f} mentions ${m[0]}`);
    assert.ok(!/@import|@font-face|url\((?!["']?data:)|rel="(?:preconnect|dns-prefetch)"|sendBeacon|serviceWorker/.test(text), f);
  }
  assert.ok(!/\bfetch\(|XMLHttpRequest|WebSocket|EventSource/.test(read('home.js')));
  assert.deepEqual([...read('home.js').matchAll(/\bapi\('([^']+)'/g)].map((m) => m[1]), ['/api/site'], 'the home page asks the server for nothing else and never spends AI money');
});

test('images: decorative, sized, light; every file in public/mascot is used', () => {
  const all = PAGES.map(read).join('\n');
  for (const [tag] of all.matchAll(/<img [^>]*>/g)) { assert.match(tag, /src="\/mascot\/[\w-]+\.svg"/); assert.match(tag, /alt=""/); assert.match(tag, /width="\d+" height="\d+"/); }
  for (const f of fs.readdirSync(path.join(PUB, 'mascot'))) assert.ok(all.includes('/mascot/' + f), f + ' is not used any more');
  assert.ok(fs.statSync(path.join(PUB, 'og.jpg')).size < 250 * 1000, 'chat apps skip heavy preview images');
});

test('page weight stays within budget', () => {
  const files = ['index.html', 'style.css', 'app.css', 'home.css', 'common.js', ...JS], buf = files.map((f) => fs.readFileSync(path.join(PUB, f)));
  const raw = buf.reduce((a, b) => a + b.length, 0), zipped = buf.reduce((a, b) => a + zlib.gzipSync(b, { level: 9 }).length, 0);
  assert.deepEqual(fs.readdirSync(PUB).filter((f) => /^home.*\.js$/.test(f)).sort(), [...JS].sort(), 'every home page script is counted');
  assert.ok(raw < 105 * 1000, `the home page is ${raw} bytes`); assert.ok(zipped < 38 * 1000, `gzipped total is ${zipped} bytes`);
});

test('sign-in and join: people land where they should', () => {
  for (const f of ['teacher.html', 'course.html', 'library.html']) assert.ok(read(f).includes('await teacherGate()'), f + ' should ask who is there');
  for (const f of ['teacher.html', 'admin.html', 'course.html', 'student.html']) assert.ok(!/location = '\/'|: '\/'\)/.test(read(f)), f + ' redirects to the home page');
  for (const f of ['teacher.html', 'admin.html']) assert.match(read(f), /await api\('\/api\/logout', 'POST'\); location = '\/login'/, f);
  for (const f of fs.readdirSync(PUB).filter((n) => n.endsWith('.html'))) assert.ok(!read(f).includes('/join#teacher'), f + ' still links to the old teacher entrance');
  const login = read('login.html');
  assert.match(login, /u\.origin === location\.origin\) return u\.href/, '?next= never leaves the site');
  for (const a of ['autocomplete="name"', 'autocomplete="username"', "'new-password' : 'current-password'"]) assert.ok(login.includes(a), a);
  const student = read('student.html');
  // a student who is logged out goes back to the room's invite link (just a nickname), not the class code form
  assert.match(student, /location = \(inv \? '\/join\/' \+ encodeURIComponent\(inv\) : '\/join'\) \+ \(closed \? '\?closed=1' : ''\)/);
  assert.match(student, /catch \(x\) \{ ended\(x\.code === 'room_closed'\);/);
  assert.ok(!/location = '\/join'/.test(student), 'student.html never drops the remembered invite link');
  assert.match(join, /<a href="\/join" data-t="haveCode">/);
  assert.match(join, /location\.hash === '#teacher'\) location\.replace\('\/login'\)/, 'old bookmarks of the teacher entrance still work');
  assert.ok(!/id="login"|type="password"/.test(join), 'the join page is only for children');
});

// ---------- WCAG AA contrast of the colour tokens, light and dark ----------
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const lum = (h) => { const [r, g, b] = hex(h).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const darken = (h, p) => '#' + hex(h).map((v) => Math.round(v * p).toString(16).padStart(2, '0')).join('');
function tokens() {
  const full = (h) => (h.length === 4 ? '#' + [...h.slice(1)].map((c) => c + c).join('') : h); // #fff -> #ffffff
  const grab = (text) => Object.fromEntries([...text.matchAll(/(--[\w-]+):\s*(#[0-9a-fA-F]{3,6})\b/g)].map((m) => [m[1], full(m[2])]));
  const style = fs.readFileSync(path.join(PUB, 'style.css'), 'utf8');
  const [lightStyle, darkStyle] = [style.match(/:root \{([^}]*)\}/)[1], style.match(/prefers-color-scheme: dark\) \{ :root \{([^}]*)\}/)[1]];
  const light = { ...grab(lightStyle), ...grab(css.match(/:root \{([^}]*)\}/)[1]) };
  return { light, dark: { ...light, ...grab(darkStyle) } };
}
test('text and graphics meet WCAG AA in light and dark mode', () => {
  const { light, dark } = tokens(), aa = (what, fg, bg, min = 4.5) => assert.ok(ratio(fg, bg) >= min, `${what}: ${fg} on ${bg} is ${ratio(fg, bg).toFixed(2)}, needs ${min}`);
  for (const [theme, t] of Object.entries({ light, dark })) {
    for (const [fg, bg] of [['--ink', '--bg'], ['--ink', '--card'], ['--ink', '--brand-soft'], ['--muted', '--bg'], ['--muted', '--card'], ['--muted', '--brand-soft'],
      ['--link', '--bg'], ['--link', '--card'], ['--link', '--brand-soft'], ['--bad-ink', '--card'], ['--warn-ink', '--warn']]) aa(`${theme} ${fg} on ${bg}`, t[fg], t[bg]);
    for (const g of [darken(t['--brand'], 0.88), darken(t['--brand2'], 0.74)]) aa(theme + ' button label', '#ffffff', g);
  }
  // the night sky and the box on it look the same in both themes
  for (const bg of ['--night', '--ground']) for (const fg of ['--n-ink', '--n-muted', '--n-link']) aa('night', light[fg], light[bg]);
  for (const fg of ['--n-ink', '--n-muted', '--n-link']) aa('night, brightest corner', light[fg], '#42309d'); // 55% of the brand glow over the night colour
  for (const fg of ['--p-ink', '--p-muted', '--p-err']) aa('the box', light[fg], light['--paper']);
  aa('field border', '#877eae', '#ffffff', 3); aa('step number', '#2a2250', light['--sun']); aa('chat bubble', '#10291a', '#d9fdd3');
  // result marks (app.css): the sign in the square is a graphic, 3:1
  const app = read('app.css');
  for (const k of ['right', 'second', 'retry', 'wrong']) { const m = app.match(new RegExp(`\\.mk\\.${k} \\{ background:(#\\w+); border-color:#\\w+; color:(#\\w+)`)); const full = (h) => (h.length === 4 ? '#' + [...h.slice(1)].map((c) => c + c).join('') : h); aa('mark ' + k, full(m[2]), full(m[1]), 3); }
  // style.css colours ".hero .sub" for the join page; the home page must not use those names or its own colours lose
  assert.ok(!/class="[^"]*\b(?:hero|sub)\b/.test(html));
});

test('the inline module script of every page parses (page scripts are not otherwise executed by these tests)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-pages-'));
  try {
    for (const f of fs.readdirSync(PUB).filter((n) => n.endsWith('.html'))) {
      [...read(f).matchAll(/<script type="module">([\s\S]*?)<\/script>/g)].forEach((m, i) => {
        const file = path.join(tmp, `${f}-${i}.mjs`); fs.writeFileSync(file, m[1]);
        const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
        assert.equal(r.status, 0, `${f} has a syntax error:\n${r.stderr}`);
      });
    }
    for (const f of JS.concat(['common.js'])) {
      const r = spawnSync(process.execPath, ['--check', path.join(PUB, f)], { encoding: 'utf8' });
      assert.equal(r.status, 0, `${f} has a syntax error:\n${r.stderr}`);
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
