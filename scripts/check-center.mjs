// Checks the education centre levels in server/center/*.json: the format (server/center.js validateLevel) and the content rules (lintLevel).
//   npm run center:check                     (every level; exit 1 on a problem. test/center.test.js runs the same rules)
//   npm run center:check -- server/center/explorer.json   (only the files named)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateLevel, lintLevel } from '../server/center.js';
import { loadBuiltin } from '../server/library.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), DIR = path.join(ROOT, 'server', 'center');
const files = process.argv.slice(2).length ? process.argv.slice(2) : fs.readdirSync(DIR).filter((f) => f.endsWith('.json')).map((f) => path.join(DIR, f));
const courseIds = loadBuiltin(path.join(ROOT, 'server', 'library')).map((c) => c.id);
let problems = 0;
for (const f of files) {
  let r;
  try { r = validateLevel(JSON.parse(fs.readFileSync(f, 'utf8'))); } catch (e) { r = { error: 'not valid JSON: ' + e.message }; }
  const list = r.error ? [`invalid format at: ${r.error}`] : [...(path.basename(f) === r.level.id + '.json' ? [] : [`the file must be named ${r.level.id}.json`]), ...lintLevel(r.level, courseIds)];
  problems += list.length;
  console.log(`${list.length ? '✗' : '✓'} ${path.relative(ROOT, f)}${r.level ? `: ${r.level.materials.length} materials, ${r.level.missions.length} missions` : ''}`);
  for (const p of list) console.log('    ' + p);
}
process.exit(problems ? 1 : 0);
