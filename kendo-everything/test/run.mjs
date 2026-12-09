// End-to-end checks of the Worker with a fake Google and node:sqlite as D1.
// Run: node --import ./test/register.mjs test/run.mjs   (from kendo-everything/)
import assert from 'node:assert/strict';
import { makeD1 } from './d1.mjs';
import { b64url } from '../src/auth.js';

const worker = (await import('../src/worker.js')).default;
const ORIGIN = 'https://ke.example.workers.dev';
const CLIENT_ID = 'test-client.apps.googleusercontent.com';

// Fake Google signing key + certs endpoint.
const kp = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = { ...(await crypto.subtle.exportKey('jwk', kp.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opt) => {
  if (String(url) === 'https://www.googleapis.com/oauth2/v3/certs') return new Response(JSON.stringify({ keys: [jwk] }));
  return realFetch(url, opt);
};
const enc = new TextEncoder();
async function idToken(claims, { key = kp.privateKey, kid = 'k1' } = {}) {
  const head = b64url(enc.encode(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' })));
  const body = b64url(enc.encode(JSON.stringify(claims)));
  const sig = b64url(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(head + '.' + body)));
  return head + '.' + body + '.' + sig;
}

const env = { DB: makeD1(new URL('../migrations', import.meta.url).pathname), GOOGLE_CLIENT_ID: CLIENT_ID, SESSION_SECRET: 'test-secret-123', ADMIN_EMAILS: 'Boss@Example.com' };

async function req(method, path, { body, cookie, origin = ORIGIN, form } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (origin && method !== 'GET') headers.Origin = origin;
  let b;
  if (form) { b = new URLSearchParams(form); headers['Content-Type'] = 'application/x-www-form-urlencoded'; }
  else if (body !== undefined) { b = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
  const res = await worker.fetch(new Request(ORIGIN + path, { method, headers, body: b, redirect: 'manual' }), env);
  let j = null;
  if ((res.headers.get('Content-Type') || '').includes('json')) j = await res.json();
  return { res, j };
}

async function signIn(email, { claims = {}, tamperNonce = false } = {}) {
  const { res } = await req('GET', '/auth/login?next=/admin');
  assert.equal(res.status, 302);
  const loc = new URL(res.headers.get('Location'));
  assert.equal(loc.origin + loc.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(loc.searchParams.get('redirect_uri'), ORIGIN + '/auth/callback');
  const nonceCookie = res.headers.get('Set-Cookie').split(';')[0];
  const now = Math.floor(Date.now() / 1000);
  const token = await idToken({ iss: 'https://accounts.google.com', aud: CLIENT_ID, sub: '1', email, email_verified: true, name: 'Test ' + email,
    iat: now, exp: now + 3600, nonce: tamperNonce ? 'x' : loc.searchParams.get('nonce'), ...claims });
  const cb = await req('POST', '/auth/callback', { cookie: nonceCookie, origin: 'https://accounts.google.com', form: { credential: token, state: loc.searchParams.get('state') } });
  assert.equal(cb.res.status, 303);
  const set = cb.res.headers.getSetCookie().find((c) => c.startsWith('ke_session='));
  return { location: cb.res.headers.get('Location'), cookie: set ? set.split(';')[0] : null };
}

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log('ok', name); };

await t('pages and headers', async () => {
  const { res } = await req('GET', '/');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('Content-Security-Policy'), /default-src 'none'/);
  assert.match(await res.text(), /Kendo Everything/);
  assert.match(await (await req('GET', '/app.js')).res.text(), /Kendo Everything page/);
  assert.equal((await req('GET', '/admin/e/x')).res.status, 200);
  assert.equal((await req('HEAD', '/')).res.status, 200);
});

await t('bad sign-ins are refused', async () => {
  assert.equal((await signIn('boss@example.com', { tamperNonce: true })).cookie, null);
  assert.equal((await signIn('boss@example.com', { claims: { aud: 'other' } })).cookie, null);
  assert.equal((await signIn('boss@example.com', { claims: { exp: 1 } })).cookie, null);
  assert.equal((await signIn('boss@example.com', { claims: { iss: 'evil.com' } })).cookie, null);
  const stranger = await signIn('nobody@example.com');
  assert.equal(stranger.cookie, null);
  assert.match(stranger.location, /denied=nobody/);
  // Forged signature.
  const other = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign']);
  const fake = await idToken({ iss: 'accounts.google.com', aud: CLIENT_ID, email: 'boss@example.com', exp: 9e9, nonce: 'n' }, { key: other.privateKey });
  const { res } = await req('POST', '/auth/callback', { cookie: 'ke_nonce=n.s.' + b64url(enc.encode('/admin')), origin: 'https://accounts.google.com', form: { credential: fake, state: 's' } });
  assert.ok(!res.headers.getSetCookie().some((c) => c.startsWith('ke_session=') && !c.startsWith('ke_session=;')));
  // A forged session cookie.
  const me = await req('GET', '/api/me', { cookie: 'ke_session=eyJlbWFpbCI6ImJvc3NAZXhhbXBsZS5jb20iLCJleHAiOjk5OTk5OTk5OTk5OTl9.bad' });
  assert.equal(me.j.signedIn, false);
});

const boss = (await signIn('boss@example.com')).cookie;
let org, scorer, scorer2;

await t('built-in admin adds people', async () => {
  assert.ok(boss);
  const me = await req('GET', '/api/me', { cookie: boss });
  assert.equal(me.j.role, 'admin');
  assert.equal((await req('POST', '/api/users', { cookie: boss, body: { email: 'Org@example.com', role: 'organiser' } })).res.status, 200);
  await req('POST', '/api/users', { cookie: boss, body: { email: 'score@example.com', role: 'scorer', name: 'Sam' } });
  await req('POST', '/api/users', { cookie: boss, body: { email: 'score2@example.com', role: 'scorer' } });
  assert.equal((await req('POST', '/api/users', { cookie: boss, body: { email: 'x@example.com', role: 'king' } })).res.status, 400);
  org = (await signIn('org@example.com')).cookie;
  scorer = (await signIn('score@example.com')).cookie;
  scorer2 = (await signIn('score2@example.com')).cookie;
  assert.ok(org && scorer && scorer2);
});

await t('only admins manage people; origin checked', async () => {
  assert.equal((await req('GET', '/api/users', { cookie: org })).res.status, 403);
  assert.equal((await req('POST', '/api/users', { cookie: scorer, body: { email: 'me2@example.com', role: 'admin' } })).res.status, 403);
  assert.equal((await req('GET', '/api/users')).res.status, 401);
  assert.equal((await req('POST', '/api/users', { cookie: boss, origin: 'https://evil.example', body: { email: 'e@example.com', role: 'admin' } })).res.status, 403);
});

let slug;
await t('organiser creates a taikai, draws, assigns a scorer', async () => {
  assert.equal((await req('POST', '/api/events', { cookie: scorer, body: { name: 'X' } })).res.status, 403);
  const c = await req('POST', '/api/events', { cookie: org, body: { name: 'Junior Nationals', date: '2027-03-01', kind: 'taikai' } });
  assert.equal(c.res.status, 201);
  slug = c.j.slug;
  assert.equal(slug, 'junior-nationals-2027');
  // Draft is hidden from the public.
  assert.equal((await req('GET', '/api/events/' + slug)).res.status, 404);
  assert.equal((await req('GET', '/api/events')).j.events.length, 0);
  let d = (await req('GET', `/api/events/${slug}/data`, { cookie: org })).j;
  const data = { ...d.data, comps: [{ name: 'Kids', settings: { poolSize: 3, qualify: 2 }, fighters: ['Aki', 'Ben', 'Cho', 'Dan', 'Eri', 'Fumi'].map((x, i) => ({ name: x, dojo: 'D' + (i % 3) })), fights: [] }] };
  const s = await req('PUT', '/api/events/' + slug, { cookie: org, body: { rev: d.event.rev, data, status: 'live' } });
  assert.equal(s.res.status, 200);
  // Stale rev loses.
  assert.equal((await req('PUT', '/api/events/' + slug, { cookie: org, body: { rev: d.event.rev, name: 'Clash' } })).res.status, 409);
  const dr = await req('POST', `/api/events/${slug}/draw`, { cookie: org, body: { rev: s.j.rev, comp: 0 } });
  assert.equal(dr.res.status, 200, JSON.stringify(dr.j));
  const pub = await req('GET', '/api/events/' + slug);
  assert.equal(pub.res.status, 200);
  const kids = pub.j.view.comps[0];
  assert.equal(kids.pools.length, 2);
  assert.ok(kids.fights.length >= 6 + 3, 'pool fights + knockout');
  assert.equal((await req('PUT', `/api/events/${slug}/scorers`, { cookie: org, body: { emails: ['score@example.com'] } })).res.status, 200);
});

await t('scorers: only assigned, only results', async () => {
  const d = (await req('GET', `/api/events/${slug}/data`, { cookie: scorer })).j;
  assert.equal(d.canEdit, false);
  assert.equal((await req('GET', `/api/events/${slug}/data`, { cookie: scorer2 })).res.status, 403);
  const first = d.view.comps[0].fights[0];
  const body = { rev: d.event.rev, comp: 0, code: first.code, result: { rm: ['M', 'K'], wm: [], done: true } };
  assert.equal((await req('POST', `/api/events/${slug}/result`, { cookie: scorer2, body })).res.status, 403);
  assert.equal((await req('POST', `/api/events/${slug}/result`, { body })).res.status, 401);
  const ok = await req('POST', `/api/events/${slug}/result`, { cookie: scorer, body });
  assert.equal(ok.res.status, 200, JSON.stringify(ok.j));
  assert.equal((await req('PUT', '/api/events/' + slug, { cookie: scorer, body: { rev: ok.j.rev, name: 'Hacked' } })).res.status, 403);
  assert.equal((await req('POST', `/api/events/${slug}/draw`, { cookie: scorer, body: { rev: ok.j.rev, comp: 0 } })).res.status, 403);
  const f = (await req('GET', '/api/events/' + slug)).j.view.comps[0].fights[0];
  assert.equal(f.done, true);
  assert.equal(f.result || (f.red.ippon > f.white.ippon ? 'red' : ''), f.result || 'red');
  assert.deepEqual(f.red.marks, ['M', 'K']);
  // Re-drawing with scores is refused.
  const rev = (await req('GET', `/api/events/${slug}/data`, { cookie: org })).j.event.rev;
  assert.equal((await req('POST', `/api/events/${slug}/draw`, { cookie: org, body: { rev, comp: 0 } })).res.status, 400);
  // Scorer list shows only their events.
  assert.equal((await req('GET', '/api/events', { cookie: scorer })).j.events.filter((e) => e.canScore).length, 1);
  assert.equal((await req('GET', '/api/events', { cookie: scorer2 })).j.events.filter((e) => e.canScore).length, 0);
});

await t('trials formats: shadow pool + ghost matches', async () => {
  const c = await req('POST', '/api/events', { cookie: org, body: { name: 'Trials', date: '2027-05-01' } });
  const s2 = c.j.slug;
  let d = (await req('GET', `/api/events/${s2}/data`, { cookie: org })).j;
  const men = ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8'].map((x, i) => ({ name: x, pool: i < 4 ? 'A' : 'B' }));
  const ladies = ['L1', 'L2', 'L3', 'L4'].map((x) => ({ name: x, pool: 'A' }));
  const data = { comps: [
    { name: 'Men', settings: { format: 'shadow', poolSize: 4, qualify: 4 }, fighters: men, fights: [] },
    { name: 'Ladies', settings: { format: 'ghost', poolSize: 4, qualify: 0 }, fighters: ladies, fights: [] }] };
  let r = await req('PUT', '/api/events/' + s2, { cookie: org, body: { rev: d.event.rev, data } });
  r = await req('POST', `/api/events/${s2}/draw`, { cookie: org, body: { rev: r.j.rev, comp: 0 } });
  assert.equal(r.res.status, 200, JSON.stringify(r.j));
  r = await req('POST', `/api/events/${s2}/draw`, { cookie: org, body: { rev: r.j.rev, comp: 1 } });
  assert.equal(r.res.status, 200, JSON.stringify(r.j));
  const v = (await req('GET', `/api/events/${s2}/data`, { cookie: org })).j.view.comps;
  assert.ok(v[0].fights.some((f) => /^QF/.test(f.code) || /Quarter/i.test(f.stage)), 'men have quarter-finals');
  const ghosts = v[1].fights.filter((f) => f.ghost);
  assert.equal(ghosts.length, 4);
  assert.equal(ghosts[0].white.from, 'Men>A3');
});

await t('shinsa: majority of circles, scorer marks', async () => {
  const c = await req('POST', '/api/events', { cookie: org, body: { name: 'Winter shinsa', date: '2027-06-01', kind: 'shinsa' } });
  const s3 = c.j.slug;
  let d = (await req('GET', `/api/events/${s3}/data`, { cookie: org })).j;
  const data = { ...d.data, panels: [{ name: 'Panel 1', grades: ['1 dan', '2 dan'], judges: ['J1', 'J2', 'J3'] }],
    candidates: [{ id: 1, number: '1', name: 'Kai', grade: '1 dan' }, { id: 2, number: '2', name: 'Lee', grade: '2 dan' }] };
  let r = await req('PUT', '/api/events/' + s3, { cookie: org, body: { rev: d.event.rev, data, status: 'live' } });
  await req('PUT', `/api/events/${s3}/scorers`, { cookie: org, body: { emails: ['score2@example.com'] } });
  let rev = r.j.rev;
  const mark = async (cookie, candidate, part, judge, value) => {
    const x = await req('POST', `/api/events/${s3}/mark`, { cookie, body: { rev, candidate, part, judge, value } });
    if (x.res.status === 200) rev = x.j.rev;
    return x;
  };
  assert.equal((await mark(scorer, 1, 'Jitsugi', 'J1', true)).res.status, 403);
  assert.equal((await mark(scorer2, 1, 'Jitsugi', 'J9', true)).res.status, 400);
  for (const [p, j, v] of [['Jitsugi', 'J1', true], ['Jitsugi', 'J2', true], ['Kata', 'J1', true], ['Kata', 'J2', false], ['Kata', 'J3', true]]) {
    assert.equal((await mark(scorer2, 1, p, j, v)).res.status, 200);
  }
  for (const [p, j, v] of [['Jitsugi', 'J1', false], ['Jitsugi', 'J2', false]]) await mark(scorer2, 2, p, j, v);
  const res = (await req('GET', '/api/events/' + s3)).j.view.results;
  assert.equal(res[0].outcome, 'pass');
  assert.equal(res[0].parts[0].decided, true); // 2 of 3 circles decides it
  assert.equal(res[1].parts[0].decided, true);
  assert.equal(res[1].parts[0].pass, false);
  assert.equal(res[1].outcome, 'pending'); // kata still to judge, gating is off
});

await t('removing a person takes effect at once', async () => {
  await req('DELETE', '/api/users/score%40example.com', { cookie: boss });
  assert.equal((await req('GET', '/api/me', { cookie: scorer })).j.role, null);
  assert.equal((await req('GET', `/api/events/${slug}/data`, { cookie: scorer })).res.status, 403);
});

await t('nightly clean-up runs', async () => {
  await worker.scheduled({}, env);
});

console.log(`\n${n} groups passed`);
