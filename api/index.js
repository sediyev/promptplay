// What Vercel runs: every address of the site leads here (vercel.json). Until the project has a database, it says what is missing.
import { hasDatabase } from '../server/db.js';

const missing = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>PromptPlay</title>
<body style="font:18px/1.6 system-ui;max-width:34rem;margin:15vh auto;padding:0 1rem"><h1>One step left</h1>
<p>PromptPlay needs a database. In your Vercel project open <b>Storage</b>, choose <b>Neon</b>, take the region <b>Frankfurt</b> and connect it to this project. Then open <b>Deployments</b> and press <b>Redeploy</b>.</p>`;

export default hasDatabase ? (await import('../server/index.js')).default
  : (_req, res) => { res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(missing); };
