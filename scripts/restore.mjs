// Puts a backup from the admin page back into an empty database:
//   DATABASE_URL='postgres://…' node scripts/restore.mjs promptplay-2026-01-31.jsonl.gz
import fs from 'node:fs';
import readline from 'node:readline';
import { createGunzip } from 'node:zlib';
import { one, run, tx, prepareDatabase, closeDatabase, hasDatabase, KEPT } from '../server/db.js';

const file = process.argv[2], stop = (text) => { console.error(text); process.exit(1); };
if (!file || !hasDatabase) stop("Use: DATABASE_URL='postgres://…' node scripts/restore.mjs <backup file>");
await prepareDatabase();
let rows = 0;
await tx(async () => {
  // A site that was started once already has its admin, but nobody else.
  if (await one("SELECT 1 FROM users WHERE role<>'admin'") || await one('SELECT 1 FROM classes')) stop('This database is already in use. Nothing was changed.');
  await run('DELETE FROM sessions'); await run('DELETE FROM users');
  for await (const line of readline.createInterface({ input: fs.createReadStream(file).pipe(createGunzip()), crlfDelay: Infinity })) {
    if (!line) continue;
    const [table, row] = JSON.parse(line);
    if (!KEPT.includes(table)) stop(`Not a backup of this site: ${table}. Nothing was changed.`);
    if (table === 'settings' && row.key === 'schema') continue; // belongs to the database, not to the site
    if (table === 'settings') await run('DELETE FROM settings WHERE key=?', row.key);
    await run(`INSERT INTO ${table} SELECT * FROM json_populate_record(NULL::${table}, ?::json)`, JSON.stringify(row)); rows++;
  }
  // The next new row gets the number after the highest one.
  for (const table of KEPT) if (await one("SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name=? AND column_name='id'", table))
    await run(`SELECT setval(pg_get_serial_sequence('${table}','id'), GREATEST((SELECT MAX(id) FROM ${table}), 1))`);
});
await closeDatabase();
console.log(`${rows} rows are back.`);
