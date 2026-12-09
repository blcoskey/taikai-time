// Local preview: node --import ./test/register.mjs test/server.mjs  -> http://localhost:8787
// Seeds an admin; visit /dev-login?email=... to sign in without Google (local only).
import http from 'node:http';
import { makeD1 } from './d1.mjs';
import { makeSession, sessionCookie } from '../src/auth.js';
const worker = (await import('../src/worker.js')).default;
const env = { DB: makeD1(new URL('../migrations', import.meta.url).pathname), SESSION_SECRET: 'local', ADMIN_EMAILS: 'admin@local.test', GOOGLE_CLIENT_ID: '' };
const port = Number(process.env.PORT || 8787);
http.createServer(async (req, res) => {
  const url = 'http://localhost:' + port + req.url;
  if (req.url.startsWith('/dev-login')) {
    const email = new URL(url).searchParams.get('email') || 'admin@local.test';
    res.writeHead(302, { Location: '/admin', 'Set-Cookie': sessionCookie(await makeSession('local', email, 'Local')).replace('; Secure', '') });
    return res.end();
  }
  const chunks = []; for await (const c of req) chunks.push(c);
  const r = await worker.fetch(new Request(url, { method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined }), env);
  res.writeHead(r.status, Object.fromEntries(r.headers));
  res.end(Buffer.from(await r.arrayBuffer()));
}).listen(port, () => console.log('http://localhost:' + port));
