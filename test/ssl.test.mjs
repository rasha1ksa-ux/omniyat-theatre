// Real SSL tests: a local PostgreSQL that uses a self-signed certificate, reached through the real API function,
// with the connection-string styles that hosted databases hand out. Never touches any production database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startDb } from './harness.mjs';

let db, n = 0;
test.before(async () => { db = await startDb({ ssl: true }); });
test.after(async () => { await db?.stop(); });

// Loads a fresh copy of the API (it keeps its connection pool at module level) with the given environment.
async function api(env) {
  for (const k of ['DATABASE_URL', 'NETLIFY_DATABASE_URL', 'NETLIFY_DATABASE_URL_UNPOOLED']) delete process.env[k];
  Object.assign(process.env, { ADMIN_PASSWORD: 'Test-' + Math.random().toString(36).slice(2) + 'xxxx', SESSION_SECRET: 'a'.repeat(32) }, env);
  const m = await import('../netlify/functions/api.mjs?inst=' + (++n));
  return async (path, opts = {}) => {
    const r = await m.default(new Request('http://localhost/api/' + path, { ...opts, headers: { 'content-type': 'application/json' }, body: opts.body && JSON.stringify(opts.body) }));
    return { s: r.status, d: await r.json() };
  };
}
const book = (call, seat) => call('book', { method: 'POST', body: { day: 'd1', seats: [seat], name: 'اختبار', phone: '0500000000', student: '' } });

for (const [label, suffix] of [
  ['URL without any ssl parameter', ''],
  ['URL with ?sslmode=require (what .env.example tells you to use)', '?sslmode=require'],
  ['URL with ?sslmode=require&channel_binding=require (Neon style)', '?sslmode=require&channel_binding=require'],
  ['URL with ?sslmode=no-verify', '?sslmode=no-verify'],
]) {
  test('SSL database with self-signed certificate: ' + label + ' can read and book', async () => {
    const call = await api({ DATABASE_URL: db.url + suffix });
    const st = await call('state');
    assert.equal(st.s, 200, JSON.stringify(st.d));
    const r = await book(call, 'A' + (1 + ['', '?sslmode=require', '?sslmode=require&channel_binding=require', '?sslmode=no-verify'].indexOf(suffix)));
    assert.equal(r.s, 200, JSON.stringify(r.d));
  });
}

test('missing DATABASE_URL is reported with a clear code (no secrets in the answer)', async () => {
  const call = await api({});
  const r = await book(call, 'A9');
  assert.equal(r.s, 500);
  assert.equal(r.d.error, 'server_error');
  assert.equal(r.d.code, 'db_not_configured');
});

test('wrong database password is reported as db_auth', async () => {
  const call = await api({ DATABASE_URL: db.url.replace(/:[^:@/]+@/, ':wrong-pass@') });
  const r = await book(call, 'A10');
  assert.equal(r.s, 500);
  assert.equal(r.d.code, 'db_auth');
  assert.ok(!JSON.stringify(r.d).includes('wrong-pass'));
});

test('health endpoint shows which settings exist, never their values, and whether the database answers', async () => {
  const call = await api({ DATABASE_URL: db.url });
  const h = await call('health');
  assert.equal(h.s, 200);
  assert.deepEqual(h.d, { ok: true, env: { DATABASE_URL: true, ADMIN_PASSWORD: true, SESSION_SECRET: true }, database: 'ok' });
  const call2 = await api({});
  const h2 = await call2('health');
  assert.equal(h2.s, 503);
  assert.equal(h2.d.env.DATABASE_URL, false);
  assert.equal(h2.d.database, 'db_not_configured');
});

test('DATABASE_SSL_VERIFY=true makes the certificate check strict (self-signed is then refused, with db_ssl)', async () => {
  const call = await api({ DATABASE_URL: db.url + '?sslmode=require', DATABASE_SSL_VERIFY: 'true' });
  const r = await book(call, 'B1');
  assert.equal(r.s, 500);
  assert.equal(r.d.code, 'db_ssl');
  delete process.env.DATABASE_SSL_VERIFY;
});

test('NETLIFY_DATABASE_URL is used only when DATABASE_URL is not set', async () => {
  const call = await api({ NETLIFY_DATABASE_URL: db.url + '?sslmode=require' });
  assert.equal((await book(call, 'B2')).s, 200);
  delete process.env.NETLIFY_DATABASE_URL;
});

test('connectionConfig: strips ssl parameters from the URL and decides encryption itself', async () => {
  const { connectionConfig } = await import('../netlify/functions/api.mjs?inst=cfg');
  const h = 'postgres://u:p%40ss@db.example.com:5432/app';
  assert.deepEqual(connectionConfig(h + '?sslmode=require&channel_binding=require'), { connectionString: h, ssl: { rejectUnauthorized: false } });
  assert.deepEqual(connectionConfig(h + '?sslmode=require&connect_timeout=5').connectionString, h + '?connect_timeout=5');
  assert.equal(connectionConfig(h + '?sslmode=disable').ssl, false);
  assert.equal(connectionConfig('postgres://u:p@localhost:5432/x').ssl, false);
  assert.equal(connectionConfig('postgres://u:p@127.0.0.1/x?sslmode=require').ssl.rejectUnauthorized, false);
  assert.deepEqual(connectionConfig(h, { DATABASE_SSL_VERIFY: 'true' }).ssl, { rejectUnauthorized: true });
});
