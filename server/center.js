// Education centre: skill levels (server/center/*.json), each with materials for teachers and missions for children.
// Every text is {"az": "...", "en": "..."}. Levels ship with the code, so both languages are required everywhere.
// A level also names the library courses whose levels are its "AI missions" (played in a room a teacher opens).
import fs from 'node:fs';
import path from 'node:path';

export const LANGS = ['az', 'en'];
export const MATERIAL_TYPES = ['lesson-plan', 'worksheet', 'idea-cards', 'discussion', 'unplugged', 'parent-note'];
export const QUICK_KINDS = ['choice', 'sort', 'order', 'match'];
const SLUG = /^[a-z0-9][a-z0-9-]{2,39}$/;
const LIMIT = { title: 90, tagline: 160, description: 800, skill: 160, summary: 220, body: 8000, intro: 400, q: 300, option: 200, why: 320, item: 160, bucket: 40, step: 240, side: 120, needs: 200, show: 260 };

const text = (v) => (typeof v === 'string' ? v.trim() : '');
// A long text (the body of a material) may be written as a list of lines, which is easier to read and review in JSON.
const lines = (v) => Object.fromEntries(LANGS.map((l) => [l, Array.isArray(v?.[l]) ? v[l].join('\n') : v?.[l]]));
// {az, en} -> trimmed copy, or null when a language is missing or too long.
function both(v, max) {
  const out = {};
  for (const l of LANGS) { const s = text(v?.[l]); if (!s || s.length > max) return null; out[l] = s; }
  return out;
}
// {az: [...], en: [...]} -> lists of the same length within [min, max] items, or null.
function bothList(v, min, max, each) {
  const out = {};
  for (const l of LANGS) {
    const list = Array.isArray(v?.[l]) ? v[l].map(text) : [];
    if (list.length < min || list.length > max || list.some((s) => !s || s.length > each)) return null;
    out[l] = list;
  }
  return out.az.length === out.en.length ? out : null;
}
const int = (v, min, max) => (Number.isInteger(v) && v >= min && v <= max ? v : null);

function quickMission(m, kind) {
  if (kind === 'choice') {
    if (!Array.isArray(m.questions) || m.questions.length < 3 || m.questions.length > 8) return null;
    const questions = m.questions.map((q) => {
      const options = Array.isArray(q?.options) && q.options.length >= 2 && q.options.length <= 4 ? q.options.map((o) => both(o, LIMIT.option)) : [null];
      const r = { q: both(q?.q, LIMIT.q), options, answer: int(q?.answer, 0, options.length - 1), why: both(q?.why, LIMIT.why) };
      return r.q && r.why && r.answer !== null && options.every(Boolean) ? r : null;
    });
    return questions.every(Boolean) ? { questions } : null;
  }
  if (kind === 'sort') {
    const buckets = Array.isArray(m.buckets) && m.buckets.length >= 2 && m.buckets.length <= 3 ? m.buckets.map((b) => both(b, LIMIT.bucket)) : [null];
    if (!buckets.every(Boolean) || !Array.isArray(m.items) || m.items.length < 6 || m.items.length > 12) return null;
    const items = m.items.map((it) => {
      const r = { text: both(it?.text, LIMIT.item), bucket: int(it?.bucket, 0, buckets.length - 1) };
      if (it?.why !== undefined) { r.why = both(it.why, LIMIT.why); if (!r.why) return null; }
      return r.text && r.bucket !== null ? r : null;
    });
    if (!items.every(Boolean) || buckets.some((_, i) => !items.some((it) => it.bucket === i))) return null; // every bucket gets something
    return { buckets, items };
  }
  if (kind === 'order') {
    if (!Array.isArray(m.steps) || m.steps.length < 4 || m.steps.length > 7) return null;
    const steps = m.steps.map((s) => both(s, LIMIT.step)), why = both(m.why, LIMIT.why);
    return steps.every(Boolean) && why ? { steps, why } : null; // steps are stored in the right order; the page shuffles them
  }
  if (kind === 'match') {
    if (!Array.isArray(m.pairs) || m.pairs.length < 4 || m.pairs.length > 6) return null;
    const pairs = m.pairs.map((p) => ({ left: both(p?.left, LIMIT.side), right: both(p?.right, LIMIT.side) }));
    return pairs.every((p) => p.left && p.right) ? { pairs } : null;
  }
  return null;
}

// Returns {level} (normalised) or {error: '<where>'} naming the first problem.
export function validateLevel(raw) {
  const bad = (where) => ({ error: where });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return bad('level');
  const id = text(raw.id);
  if (!SLUG.test(id)) return bad('id');
  const order = int(raw.order, 1, 20); if (order === null) return bad('order');
  const title = both(raw.title, LIMIT.title); if (!title) return bad('title');
  const tagline = both(raw.tagline, LIMIT.tagline); if (!tagline) return bad('tagline');
  const description = both(raw.description, LIMIT.description); if (!description) return bad('description');
  const age = { min: +raw.age?.min, max: +raw.age?.max };
  if (!(Number.isInteger(age.min) && Number.isInteger(age.max) && age.min >= 4 && age.max <= 19 && age.min <= age.max)) return bad('age');
  const skills = bothList(raw.skills, 3, 6, LIMIT.skill); if (!skills) return bad('skills');
  const courses = Array.isArray(raw.courses) ? [...new Set(raw.courses.map(text))] : [];
  if (courses.length > 6 || !courses.every((s) => SLUG.test(s))) return bad('courses');

  const seen = new Set(), fresh = (s) => SLUG.test(s) && !seen.has(s) && !!seen.add(s);
  if (!Array.isArray(raw.materials) || !raw.materials.length || raw.materials.length > 20) return bad('materials');
  const materials = [];
  for (const [i, m] of raw.materials.entries()) {
    const at = `materials[${i}]`, mid = text(m?.id);
    if (!fresh(mid)) return bad(`${at}.id`);
    if (!MATERIAL_TYPES.includes(m.type)) return bad(`${at}.type`);
    const r = { id: mid, type: m.type, emoji: text(m.emoji).slice(0, 8) || '📄', minutes: int(m.minutes ?? 0, 0, 240),
      title: both(m.title, LIMIT.title), summary: both(m.summary, LIMIT.summary), body: both(lines(m.body), LIMIT.body) };
    for (const f of ['minutes', 'title', 'summary', 'body']) if (r[f] === null) return bad(`${at}.${f}`);
    materials.push(r);
  }
  seen.clear();
  if (!Array.isArray(raw.missions) || !raw.missions.length || raw.missions.length > 30) return bad('missions');
  const missions = [];
  for (const [i, m] of raw.missions.entries()) {
    const at = `missions[${i}]`, mid = text(m?.id);
    if (!fresh(mid)) return bad(`${at}.id`);
    const r = { id: mid, type: m.type, emoji: text(m.emoji).slice(0, 8) || '⭐', title: both(m.title, LIMIT.title), intro: both(m.intro, LIMIT.intro) };
    if (!r.title) return bad(`${at}.title`);
    if (!r.intro) return bad(`${at}.intro`);
    if (m.type === 'quick') {
      if (!QUICK_KINDS.includes(m.kind)) return bad(`${at}.kind`);
      const data = quickMission(m, m.kind);
      if (!data) return bad(`${at}.${m.kind}`);
      Object.assign(r, { kind: m.kind }, data);
    } else if (m.type === 'offline') {
      Object.assign(r, { minutes: int(m.minutes ?? 0, 0, 240), steps: bothList(m.steps, 3, 7, LIMIT.step), needs: both(m.needs, LIMIT.needs), show: both(m.show, LIMIT.show) });
      for (const f of ['minutes', 'steps', 'needs', 'show']) if (r[f] === null) return bad(`${at}.${f}`);
    } else return bad(`${at}.type`);
    missions.push(r);
  }
  return { level: { id, order, emoji: text(raw.emoji).slice(0, 8) || '⭐', title, tagline, description, age, skills, courses, materials, missions, az_reviewed: raw.az_reviewed === true } };
}

// Levels ship as files next to the code, one per level, named after their id.
export function loadCenter(dir) {
  if (!fs.existsSync(dir)) return [];
  const levels = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => {
    const r = validateLevel(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
    if (r.error) throw new Error(`centre level ${f} is invalid: ${r.error}`);
    if (f !== r.level.id + '.json') throw new Error(`centre level ${f} must be named ${r.level.id}.json`);
    return r.level;
  }).sort((a, b) => a.order - b.order);
  if (new Set(levels.map((l) => l.order)).size !== levels.length) throw new Error('centre levels must have different "order" values');
  return levels;
}

// Every text of a level: [where, language, string]. Used by the content rules below.
export function* texts(level) {
  const pair = function* (where, v) { for (const l of LANGS) if (v?.[l]) yield [where, l, v[l]]; };
  const list = function* (where, v) { for (const l of LANGS) for (const [i, s] of (v?.[l] || []).entries()) yield [`${where}[${i}]`, l, s]; };
  for (const f of ['title', 'tagline', 'description']) yield* pair(f, level[f]);
  yield* list('skills', level.skills);
  for (const m of level.materials) for (const f of ['title', 'summary', 'body']) yield* pair(`material ${m.id} ${f}`, m[f]);
  for (const m of level.missions) {
    const at = `mission ${m.id}`;
    yield* pair(`${at} title`, m.title); yield* pair(`${at} intro`, m.intro);
    for (const [i, q] of (m.questions || []).entries()) {
      yield* pair(`${at} q${i + 1}`, q.q); yield* pair(`${at} q${i + 1} why`, q.why);
      for (const [j, o] of q.options.entries()) yield* pair(`${at} q${i + 1} option ${j + 1}`, o);
    }
    for (const [i, b] of (m.buckets || []).entries()) yield* pair(`${at} bucket ${i + 1}`, b);
    for (const [i, it] of (m.items || []).entries()) { yield* pair(`${at} item ${i + 1}`, it.text); yield* pair(`${at} item ${i + 1} why`, it.why); }
    if (m.kind === 'order') { for (const [i, s] of m.steps.entries()) yield* pair(`${at} step ${i + 1}`, s); yield* pair(`${at} why`, m.why); }
    for (const [i, p] of (m.pairs || []).entries()) { yield* pair(`${at} pair ${i + 1} left`, p.left); yield* pair(`${at} pair ${i + 1} right`, p.right); }
    if (m.type === 'offline') { yield* list(`${at} steps`, m.steps); yield* pair(`${at} needs`, m.needs); yield* pair(`${at} show`, m.show); }
  }
}

// Content rules for a level (the same spirit as the course library): returns a list of problems, empty when all is well.
// `courseIds` are the library courses that exist, so a level cannot point at a missing one.
export function lintLevel(level, courseIds) {
  const out = [];
  for (const [where, l, s] of texts(level)) {
    const at = `${level.id}: ${where} (${l})`;
    if (/[—–]/.test(s)) out.push(`${at} contains an em or en dash`);
    if (s.split('\n').some((line) => /\S - \S/.test(line.replace(/^\s*-\s+/, '')))) out.push(`${at} uses " - " as punctuation`);
    if (/https?:|www\./i.test(s)) out.push(`${at} contains a link`);
    if (l === 'az' && /yarat|yaradıc/i.test(s)) out.push(`${at} uses "yarat" (use düzəlt, qur, icad et, hazırla, yaz)`);
    if (l === 'az' && s.length >= 40 && !/[əöüığçş]/i.test(s)) out.push(`${at} does not look Azerbaijani`);
  }
  // Azerbaijani is written, not copied: no longer text is the same in both languages
  const byWhere = new Map();
  for (const [where, l, s] of texts(level)) byWhere.set(where, { ...(byWhere.get(where) || {}), [l]: s });
  for (const [where, v] of byWhere) if (v.az && v.az === v.en && v.az.length >= 25) out.push(`${level.id}: ${where} is identical in both languages`);

  const types = new Set(level.materials.map((m) => m.type));
  if (level.materials.length < 5 || level.materials.length > 8) out.push(`${level.id}: 5 to 8 materials, found ${level.materials.length}`);
  for (const need of ['lesson-plan', 'worksheet', 'parent-note']) if (!types.has(need)) out.push(`${level.id}: no "${need}" material`);
  const quick = level.missions.filter((m) => m.type === 'quick'), offline = level.missions.filter((m) => m.type === 'offline');
  if (quick.length < 5 || quick.length > 8) out.push(`${level.id}: 5 to 8 quick missions, found ${quick.length}`);
  if (offline.length < 1 || offline.length > 3) out.push(`${level.id}: 1 to 3 offline missions, found ${offline.length}`);
  if (new Set(quick.map((m) => m.kind)).size < 3) out.push(`${level.id}: quick missions use fewer than 3 different kinds`);
  for (const m of quick.filter((x) => x.kind === 'choice')) for (const [i, q] of m.questions.entries()) {
    const right = q.options[q.answer].en.length, others = q.options.filter((_, j) => j !== q.answer).map((o) => o.en.length);
    if (right > 2.2 * Math.max(...others) && right > 60) out.push(`${level.id}: mission ${m.id} q${i + 1}: the right answer is much longer than the others, so it gives itself away`);
  }
  if (!level.courses.length) out.push(`${level.id}: no AI course linked`);
  if (courseIds) for (const c of level.courses) if (!courseIds.includes(c)) out.push(`${level.id}: course "${c}" is not in the course library`);
  return out;
}

export const quickIds = (level) => level.missions.filter((m) => m.type === 'quick').map((m) => m.id);
// What the hub page needs: everything but the long texts.
export function summary(level) {
  return { id: level.id, order: level.order, emoji: level.emoji, title: level.title, tagline: level.tagline, age: level.age, skills: level.skills, courses: level.courses, az_reviewed: level.az_reviewed,
    materials: level.materials.map(({ id, type, emoji, minutes, title, summary: s }) => ({ id, type, emoji, minutes, title, summary: s })),
    missions: level.missions.map(({ id, type, kind, emoji, title }) => ({ id, type, kind, emoji, title })) };
}
