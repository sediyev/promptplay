// A real Postgres for the tests: the one in TEST_DATABASE_URL (its user must be allowed to create databases), or a throwaway one started
// from the programs on this computer (Debian and Ubuntu: apt install postgresql; Mac: brew install postgresql@17). It disappears with the test.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';

for (const type of [pg.types.builtins.INT8, pg.types.builtins.NUMERIC]) pg.types.setTypeParser(type, Number);

export const freePort = () => new Promise((done) => { const s = net.createServer().listen(0, () => { const { port } = s.address(); s.close(() => done(port)); }); });

function programs() {
  const lib = '/usr/lib/postgresql', dirs = fs.existsSync(lib) ? fs.readdirSync(lib).sort((a, b) => b - a).map((v) => path.join(lib, v, 'bin')) : [];
  try { dirs.unshift(execFileSync('pg_config', ['--bindir'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()); } catch { /* not in the PATH */ }
  const dir = dirs.find((d) => fs.existsSync(path.join(d, 'initdb')) && fs.existsSync(path.join(d, 'postgres')));
  if (!dir) throw new Error('These tests need Postgres: install it, or set TEST_DATABASE_URL.');
  return dir;
}
async function start() {
  if (process.env.TEST_DATABASE_URL) return process.env.TEST_DATABASE_URL;
  const bin = programs(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-pg-'));
  // Postgres refuses to run as root, so in a container it runs as the user that was made for it.
  const as = process.getuid?.() === 0 ? { uid: +execFileSync('id', ['-u', 'postgres']), gid: +execFileSync('id', ['-g', 'postgres']) } : {};
  if (as.uid) fs.chownSync(dir, as.uid, as.gid);
  execFileSync(path.join(bin, 'initdb'), ['-D', path.join(dir, 'data'), '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--no-locale', '--no-sync'], { ...as, cwd: dir, stdio: 'ignore' });
  const port = await freePort();
  // The shell stops Postgres as soon as this process is gone, however it ends.
  const child = spawn('sh', ['-c', '"$0" -D data -p "$1" -k "" -c listen_addresses=127.0.0.1 -c fsync=off -c max_connections=200 2>log & p=$!; read _; kill -QUIT $p; wait $p; rm -rf data log', path.join(bin, 'postgres'), String(port)],
    { ...as, cwd: dir, stdio: ['pipe', 'ignore', 'ignore'], detached: true });
  child.unref(); child.stdin.unref();
  process.on('exit', () => { try { fs.rmSync(path.join(dir), { recursive: true, force: true }); } catch { /* the shell does it */ } });
  const url = `postgres://postgres@127.0.0.1:${port}/postgres`;
  for (let i = 0; ; i++) {
    const c = new pg.Client(url);
    try { await c.connect(); await c.end(); return url; } catch (e) { if (i > 100) throw e; await new Promise((r) => setTimeout(r, 100)); }
  }
}
let server;
// An empty database: { url, sql(text, ...values) } where sql returns the rows; drop() removes it.
export async function freshDatabase() {
  const main = await (server ??= start()), name = 'pp_' + Math.random().toString(36).slice(2, 12), url = new URL(main);
  const admin = async (text) => { const c = new pg.Client(main); await c.connect(); try { await c.query(text); } finally { await c.end(); } };
  await admin(`CREATE DATABASE ${name}`); url.pathname = '/' + name;
  const pool = new pg.Pool({ connectionString: String(url), max: 3, allowExitOnIdle: true });
  pool.on('error', () => {});
  return { url: String(url), sql: async (text, ...values) => (await pool.query(text, values)).rows,
    async drop() { await pool.end(); await admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); } };
}
