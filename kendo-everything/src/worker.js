// Kendo Everything: taikai and shinsa for one federation, on one Cloudflare Worker + D1.
//
// Public:      GET /, /e/<slug> (boards), GET /api/events, GET /api/events/<slug>
// Signed in:   /admin (same page in staff mode), /api/me
// Roles (D1 users table, plus ADMIN_EMAILS):
//   admin      everything, and adds/removes people
//   organiser  creates and edits any event, assigns scorers
//   scorer     enters results only for events they are assigned to
import PAGE from './client/app.html';
import APP_JS from './client/app.js';
import APP_CSS from './client/app.css';
import { loginRedirect, finishLogin, makeSession, readSession, sessionCookie, cookies, clearNonceCookie, SESSION_COOKIE } from './auth.js';
import { emptyTaikai, parseData, boardOf, drawComp, applyResult, checkData } from './taikai.js';
import { emptyShinsa, parseShinsa, shinsaResults, applyMark, checkShinsa } from './shinsa.js';

const ROLES = ['admin', 'organiser', 'scorer'];
const RANK = { scorer: 1, organiser: 2, admin: 3 };

const SECURITY = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self' https://accounts.google.com; base-uri 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Strict-Transport-Security': 'max-age=31536000',
};

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function withHeaders(res, extra = {}) {
  const h = new Headers(res.headers);
  for (const [k, v] of Object.entries({ ...SECURITY, ...extra })) if (!h.has(k)) h.set(k, v);
  return new Response(res.body, { status: res.status, headers: h });
}
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers } });
const text = (body, type) => new Response(body, { headers: { 'Content-Type': type, 'Cache-Control': 'no-cache' } });

const lc = (s) => String(s || '').trim().toLowerCase();
const clean = (s, max = 120) => String(s == null ? '' : s).trim().replace(/\s+/g, ' ').slice(0, max);
const isEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) && s.length <= 200;
const isDate = (s) => s === '' || /^\d{4}-\d{2}-\d{2}$/.test(s);

function slugify(s) {
  return lc(s).normalize('NFKD').replace(/[^\w\s-]/g, '').replace(/[\s_]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
}

// ---------- Who is calling ----------
async function whoIs(request, env) {
  const s = await readSession(env.SESSION_SECRET, cookies(request)[SESSION_COOKIE]);
  if (!s) return null;
  const email = lc(s.email);
  const admins = String(env.ADMIN_EMAILS || '').split(',').map(lc).filter(Boolean);
  const row = await env.DB.prepare('SELECT email, name, role FROM users WHERE email = ?').bind(email).first();
  const role = admins.includes(email) ? 'admin' : row ? row.role : null;
  return { email, name: (row && row.name) || s.name || '', role };
}
function need(user, role) {
  if (!user) throw new HttpError(401, 'Sign in first');
  if (!user.role || RANK[user.role] < RANK[role]) throw new HttpError(403, 'You do not have access to this');
}
async function canScore(env, user, event) {
  if (!user || !user.role) return false;
  if (RANK[user.role] >= RANK.organiser) return true;
  const r = await env.DB.prepare('SELECT 1 FROM event_scorers WHERE event_id = ? AND email = ?').bind(event.id, user.email).first();
  return !!r;
}

async function audit(env, user, eventId, action, detail = '') {
  await env.DB.prepare('INSERT INTO audit (email, event_id, action, detail) VALUES (?, ?, ?, ?)')
    .bind(user.email, eventId, action, String(detail).slice(0, 500)).run();
}

async function readJson(request) {
  const len = Number(request.headers.get('Content-Length') || 0);
  if (len > 1_000_000) throw new HttpError(413, 'Too big');
  try { return await request.json(); } catch { throw new HttpError(400, 'Bad JSON'); }
}

// ---------- Events ----------
async function getEvent(env, slug) {
  const e = await env.DB.prepare('SELECT * FROM events WHERE slug = ?').bind(slug).first();
  if (!e) throw new HttpError(404, 'No such event');
  return e;
}
function eventMeta(e) {
  return { slug: e.slug, kind: e.kind, name: e.name, date: e.date, status: e.status, rev: e.rev, updated_at: e.updated_at };
}
function viewOf(e) {
  const data = JSON.parse(e.data || '{}');
  return e.kind === 'shinsa' ? { results: shinsaResults(data), parts: parseShinsa(data).parts } : boardOf(parseData(e.data));
}
// Compare-and-set save. Throws 409 when someone else saved first.
async function saveData(env, e, data, rev, fields = {}) {
  const sets = ['data = ?', 'rev = rev + 1', "updated_at = datetime('now')"];
  const binds = [JSON.stringify(data)];
  for (const [k, v] of Object.entries(fields)) { sets.push(`${k} = ?`); binds.push(v); }
  const r = await env.DB.prepare(`UPDATE events SET ${sets.join(', ')} WHERE id = ? AND rev = ?`).bind(...binds, e.id, rev).run();
  if (!r.meta || r.meta.changes !== 1) throw new HttpError(409, 'Someone else saved first. Reloaded, try again.');
  return rev + 1;
}

async function api(request, env, url, user) {
  const path = url.pathname.replace(/\/+$/, '');
  const method = request.method;
  const seg = path.split('/').slice(2); // after /api

  if (path === '/api/me') return json(user ? { signedIn: true, ...user } : { signedIn: false });

  // --- People (admins only) ---
  if (seg[0] === 'users') {
    need(user, 'admin');
    if (method === 'GET' && seg.length === 1) {
      const { results } = await env.DB.prepare('SELECT email, name, role, added_by, created_at FROM users ORDER BY role, email').all();
      const admins = String(env.ADMIN_EMAILS || '').split(',').map(lc).filter(Boolean);
      return json({ users: results, builtInAdmins: admins });
    }
    if (method === 'POST' && seg.length === 1) {
      const b = await readJson(request);
      const email = lc(b.email), role = String(b.role || '');
      if (!isEmail(email)) throw new HttpError(400, 'Enter a valid email');
      if (!ROLES.includes(role)) throw new HttpError(400, 'Role must be admin, organiser or scorer');
      await env.DB.prepare('INSERT INTO users (email, name, role, added_by) VALUES (?, ?, ?, ?) ON CONFLICT(email) DO UPDATE SET role = excluded.role, name = excluded.name')
        .bind(email, clean(b.name, 80), role, user.email).run();
      await audit(env, user, null, 'user.set', `${email} ${role}`);
      return json({ ok: true });
    }
    if (method === 'DELETE' && seg.length === 2) {
      const email = lc(decodeURIComponent(seg[1]));
      if (email === user.email) throw new HttpError(400, 'You cannot remove yourself');
      await env.DB.prepare('DELETE FROM users WHERE email = ?').bind(email).run();
      await env.DB.prepare('DELETE FROM event_scorers WHERE email = ?').bind(email).run();
      await audit(env, user, null, 'user.remove', email);
      return json({ ok: true });
    }
    throw new HttpError(405, 'Not allowed');
  }

  if (seg[0] !== 'events') throw new HttpError(404, 'Not found');

  // --- Event list ---
  if (seg.length === 1 && method === 'GET') {
    const staff = user && user.role;
    const { results } = await env.DB.prepare(
      staff ? 'SELECT * FROM events ORDER BY date DESC, id DESC' : "SELECT * FROM events WHERE status != 'draft' ORDER BY date DESC, id DESC").all();
    let mine = new Set();
    if (staff && user.role === 'scorer') {
      const r = await env.DB.prepare('SELECT event_id FROM event_scorers WHERE email = ?').bind(user.email).all();
      mine = new Set(r.results.map((x) => x.event_id));
    }
    return json({ events: results.map((e) => ({ ...eventMeta(e), canScore: staff ? RANK[user.role] >= RANK.organiser || mine.has(e.id) : false })) });
  }
  if (seg.length === 1 && method === 'POST') {
    need(user, 'organiser');
    const b = await readJson(request);
    const name = clean(b.name, 100);
    const kind = b.kind === 'shinsa' ? 'shinsa' : 'taikai';
    const date = clean(b.date, 10);
    if (!name) throw new HttpError(400, 'Give the event a name');
    if (!isDate(date)) throw new HttpError(400, 'Date must be YYYY-MM-DD');
    let slug = slugify(b.slug || `${name} ${date.slice(0, 4)}`) || 'event';
    for (let i = 2; await env.DB.prepare('SELECT 1 FROM events WHERE slug = ?').bind(slug).first(); i++) slug = slug.replace(/-\d+$/, '') + '-' + i;
    const data = kind === 'shinsa' ? emptyShinsa() : emptyTaikai();
    await env.DB.prepare('INSERT INTO events (slug, kind, name, date, data, created_by) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(slug, kind, name, date, JSON.stringify(data), user.email).run();
    await audit(env, user, null, 'event.create', slug);
    return json({ slug }, 201);
  }

  const e = await getEvent(env, decodeURIComponent(seg[1] || ''));
  const sub = seg[2] || '';

  // --- One event: public view ---
  if (!sub && method === 'GET') {
    if (e.status === 'draft' && !(user && user.role)) throw new HttpError(404, 'No such event');
    return json({ event: eventMeta(e), view: viewOf(e) });
  }
  // Full data for the admin screens.
  if (sub === 'data' && method === 'GET') {
    if (!(await canScore(env, user, e))) need(user, 'organiser');
    return json({ event: eventMeta(e), data: JSON.parse(e.data || '{}'), view: viewOf(e), canEdit: RANK[user.role] >= RANK.organiser });
  }
  // Organiser: save details and/or the whole data.
  if (!sub && method === 'PUT') {
    need(user, 'organiser');
    const b = await readJson(request);
    const fields = {};
    if ('name' in b) { const n = clean(b.name, 100); if (!n) throw new HttpError(400, 'Name needed'); fields.name = n; }
    if ('date' in b) { const d = clean(b.date, 10); if (!isDate(d)) throw new HttpError(400, 'Date must be YYYY-MM-DD'); fields.date = d; }
    if ('status' in b) { if (!['draft', 'live', 'done'].includes(b.status)) throw new HttpError(400, 'Bad status'); fields.status = b.status; }
    let data = JSON.parse(e.data || '{}');
    if ('data' in b) {
      try { data = e.kind === 'shinsa' ? checkShinsa(b.data) : checkData(b.data); } catch (err) { throw new HttpError(400, err.message); }
    }
    const rev = await saveData(env, e, data, Number(b.rev), fields);
    await audit(env, user, e.id, 'event.save', Object.keys(fields).concat('data' in b ? ['data'] : []).join(','));
    return json({ ok: true, rev });
  }
  if (!sub && method === 'DELETE') {
    need(user, 'organiser');
    await env.DB.prepare('DELETE FROM event_scorers WHERE event_id = ?').bind(e.id).run();
    await env.DB.prepare('DELETE FROM events WHERE id = ?').bind(e.id).run();
    await audit(env, user, e.id, 'event.delete', e.slug);
    return json({ ok: true });
  }
  // Organiser: make the draw for one competition.
  if (sub === 'draw' && method === 'POST') {
    need(user, 'organiser');
    if (e.kind !== 'taikai') throw new HttpError(400, 'Only a taikai has a draw');
    const b = await readJson(request);
    let data;
    try { data = drawComp(parseData(e.data), Number(b.comp), { redoPools: !!b.redoPools }); } catch (err) { throw new HttpError(400, err.message); }
    const rev = await saveData(env, e, data, Number(b.rev));
    await audit(env, user, e.id, 'draw', String(b.comp));
    return json({ ok: true, rev });
  }
  // Organiser or assigned scorer: one fight's result.
  if (sub === 'result' && method === 'POST') {
    if (!(await canScore(env, user, e))) throw new HttpError(user ? 403 : 401, user ? 'You are not a scorer for this event' : 'Sign in first');
    if (e.kind !== 'taikai') throw new HttpError(400, 'Not a taikai');
    const b = await readJson(request);
    let data;
    try { data = applyResult(parseData(e.data), Number(b.comp), String(b.code || ''), b.result || {}); } catch (err) { throw new HttpError(400, err.message); }
    const rev = await saveData(env, e, data, Number(b.rev));
    await audit(env, user, e.id, 'result', `${b.comp}:${b.code}`);
    return json({ ok: true, rev });
  }
  // Organiser or assigned scorer (floor manager): one judge's circle or X at a shinsa.
  if (sub === 'mark' && method === 'POST') {
    if (!(await canScore(env, user, e))) throw new HttpError(user ? 403 : 401, user ? 'You are not a scorer for this event' : 'Sign in first');
    if (e.kind !== 'shinsa') throw new HttpError(400, 'Not a shinsa');
    const b = await readJson(request);
    let data;
    try { data = applyMark(JSON.parse(e.data || '{}'), b.candidate, String(b.part || ''), String(b.judge || ''), b.value === null ? null : !!b.value); } catch (err) { throw new HttpError(400, err.message); }
    const rev = await saveData(env, e, data, Number(b.rev));
    await audit(env, user, e.id, 'mark', `${b.candidate}:${b.part}:${b.judge}`);
    return json({ ok: true, rev });
  }
  // Scorers assigned to this event.
  if (sub === 'scorers') {
    need(user, 'organiser');
    if (method === 'GET') {
      const r = await env.DB.prepare('SELECT s.email, u.name FROM event_scorers s LEFT JOIN users u ON u.email = s.email WHERE s.event_id = ? ORDER BY s.email').bind(e.id).all();
      const all = await env.DB.prepare("SELECT email, name FROM users WHERE role = 'scorer' ORDER BY email").all();
      return json({ scorers: r.results, available: all.results });
    }
    if (method === 'PUT') {
      const b = await readJson(request);
      const emails = [...new Set((Array.isArray(b.emails) ? b.emails : []).map(lc).filter(isEmail))].slice(0, 50);
      const stmts = [env.DB.prepare('DELETE FROM event_scorers WHERE event_id = ?').bind(e.id)];
      for (const em of emails) stmts.push(env.DB.prepare('INSERT INTO event_scorers (event_id, email) VALUES (?, ?)').bind(e.id, em));
      await env.DB.batch(stmts);
      await audit(env, user, e.id, 'scorers', emails.join(','));
      return json({ ok: true });
    }
  }
  throw new HttpError(404, 'Not found');
}

async function handle(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  // Saves must come from our own page.
  if (method !== 'GET' && method !== 'HEAD' && path !== '/auth/callback') {
    const origin = request.headers.get('Origin');
    if (origin !== url.origin) return json({ error: 'Bad origin' }, 403);
  }

  if (path === '/app.js') return text(APP_JS, 'text/javascript; charset=utf-8');
  if (path === '/app.css') return text(APP_CSS, 'text/css; charset=utf-8');
  if (path === '/favicon.ico') return new Response(null, { status: 204 });

  if (path === '/auth/login' && method === 'GET') {
    if (!env.GOOGLE_CLIENT_ID) return text('Google sign-in is not set up yet (GOOGLE_CLIENT_ID).', 'text/plain; charset=utf-8');
    return loginRedirect(url, env);
  }
  if (path === '/auth/callback' && method === 'POST') {
    try {
      const { claims, next } = await finishLogin(request, env);
      const email = lc(claims.email);
      const admins = String(env.ADMIN_EMAILS || '').split(',').map(lc).filter(Boolean);
      const known = admins.includes(email) || (await env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first());
      if (!known) {
        return new Response(null, { status: 303, headers: [['Location', '/admin?denied=' + encodeURIComponent(email)], ['Set-Cookie', clearNonceCookie]] });
      }
      if (claims.name) await env.DB.prepare("UPDATE users SET name = ? WHERE email = ? AND name = ''").bind(clean(claims.name, 80), email).run();
      const session = await makeSession(env.SESSION_SECRET, email, claims.name);
      return new Response(null, { status: 303, headers: [['Location', next], ['Set-Cookie', sessionCookie(session)], ['Set-Cookie', clearNonceCookie]] });
    } catch (err) {
      return new Response(null, { status: 303, headers: [['Location', '/admin?error=' + encodeURIComponent(err.message)], ['Set-Cookie', clearNonceCookie]] });
    }
  }
  if (path === '/auth/logout' && method === 'POST') {
    return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie('', 0) });
  }

  if (path.startsWith('/api/')) {
    if (!env.SESSION_SECRET && method !== 'GET') return json({ error: 'SESSION_SECRET is not set' }, 500);
    const user = await whoIs(request, env);
    return api(request, env, url, user);
  }

  if ((method === 'GET' || method === 'HEAD') && (path === '/' || path === '/admin' || path.startsWith('/admin/') || /^\/e\/[a-z0-9-]+\/?$/.test(path))) {
    return text(PAGE, 'text/html; charset=utf-8');
  }
  return json({ error: 'Not found' }, 404);
}

export default {
  async fetch(request, env) {
    try {
      return withHeaders(await handle(request, env));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status === 500) console.error(err);
      return withHeaders(json({ error: status === 500 ? 'Something went wrong' : err.message }, status));
    }
  },
  // Nightly: keep the audit log to 90 days.
  async scheduled(_event, env) {
    await env.DB.prepare("DELETE FROM audit WHERE at < datetime('now', '-90 days')").run();
  },
};
