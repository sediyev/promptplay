// Shared by the end-to-end tests: a fake Anthropic API, and the app started on a throwaway database.
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const ROOT = path.join(import.meta.dirname, '..');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The safety filter and the level evaluator get one whole JSON message, the tutor a stream.
// Each handler returns the text of the reply; `filter` and `evaluate` may return message fields instead (a refusal),
// `chat` may return { text, stop }. `tutor(kind, content, body)` answers the tutor side: kind is 'lesson', 'mark' or 'wrap'; it returns an object (sent as JSON) or message fields. `tutor` and `chat` may take their time (return a promise). `other(req, res)` answers requests that are not for Anthropic and returns true when it did.
export function fakeAnthropic({ filter = () => '{"ok":true}', evaluate = () => '{"pass":true,"stars":3,"feedback":"Great"}', chat = () => 'Salam!', tutor, usage = { input_tokens: 10, output_tokens: 5 }, other } = {}) {
  return http.createServer((req, res) => {
    if (other?.(req, res)) return;
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', async () => {
      const body = JSON.parse(b || '{}'), sys = String(body.system);
      const base = { id: 'msg_1', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', stop_sequence: null, usage };
      const whole = (r) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(typeof r === 'string' ? { ...base, content: [{ type: 'text', text: r }] } : { ...base, ...r })); };
      if (sys.includes('safety filter')) return whole(filter(body));
      if (sys.includes('level evaluator')) return whole(evaluate(body));
      const kind = sys.startsWith('You write exercises') ? 'lesson' : sys.startsWith('You mark one short answer') ? 'mark' : sys.startsWith('You help a private tutor') ? 'wrap' : null;
      if (kind) { const r = await tutor(kind, body.messages[0].content, body); return whole(r.stop_reason ? r : JSON.stringify(r)); }
      const r = await chat(body, sys), { text, stop = 'end_turn' } = typeof r === 'string' ? { text: r } : r;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      ev('message_start', { message: { ...base, stop_reason: null, content: [], usage: { ...usage, output_tokens: 1 } } });
      if (text) {
        ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
        ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text } });
        ev('content_block_stop', { index: 0 });
      }
      ev('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: usage.output_tokens } });
      ev('message_stop', {}); res.end();
    });
  });
}

// Starts the app on a random port from `lo` with an empty database. `env` adds or replaces variables; given a function, it gets the fake's URL.
// call(who, method, url, body) keeps one cookie per name in `jar`, so one test can be a teacher, a student and an admin at once.
export async function startApp(fake, env = {}, lo = 3100, { redirect = 'follow' } = {}) {
  if (fake) await new Promise((r) => fake.listen(0, r));
  const ai = fake && `http://localhost:${fake.address().port}`, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-'));
  const port = lo + Math.floor(Math.random() * 300), base = `http://localhost:${port}`, jar = {};
  const server = spawn('node', ['server/index.js'], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, PORT: port, DB_PATH: path.join(dir, 't.db'), ANTHROPIC_API_KEY: 'x',
    ...(ai ? { ANTHROPIC_BASE_URL: ai } : {}), ADMIN_EMAIL: 'a@x.com', ADMIN_PASSWORD: 'adminpw', ...(typeof env === 'function' ? env(ai) : env) } });
  for (let i = 0; i < 50; i++) { try { await fetch(base + '/api/me'); break; } catch { await sleep(100); } }
  async function call(who, method, url, body) {
    const r = await fetch(base + url, { method, redirect, headers: { 'Content-Type': 'application/json', ...(jar[who] ? { cookie: jar[who] } : {}) }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(8000) })
      .catch((e) => { throw new Error(`${method} ${url}: ${e.message}`); });
    const sc = r.headers.get('set-cookie'); if (sc) jar[who] = sc.split(';')[0];
    return { status: r.status, location: r.headers.get('location'), data: (r.headers.get('content-type') || '').includes('json') ? await r.json() : await r.text() };
  }
  return { base, jar, call, dir, stop() { server.kill(); fake?.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}
