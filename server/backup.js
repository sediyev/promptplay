// The admin's copy of the site: every row that is worth keeping (KEPT in db.js) as one line of JSON, packed with gzip.
import { createGzip } from 'node:zlib';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { run, all, tx, KEPT } from './db.js';

async function* rows() {
  for (const table of KEPT) {
    await run(`DECLARE backup CURSOR FOR SELECT row_to_json(t)::text line FROM ${table} t`); // a few at a time: games are long
    for (;;) {
      const part = await all('FETCH 100 FROM backup');
      if (!part.length) break;
      for (const { line } of part) yield `["${table}",${line}]\n`;
    }
    await run('CLOSE backup');
  }
}
export function sendBackup(res) {
  res.set({ 'Content-Type': 'application/gzip', 'Content-Disposition': `attachment; filename="promptplay-${new Date().toISOString().slice(0, 10)}.jsonl.gz"`, 'Cache-Control': 'no-store' });
  // One read-only view of the database, so what changes meanwhile does not end up half in the file.
  return tx(() => pipeline(Readable.from(rows()), createGzip(), res), 'ISOLATION LEVEL REPEATABLE READ READ ONLY');
}
