// Omniyat Mushrqah booking API. Runs as a Netlify Function (Web-standard Request/Response).
// Env vars: DATABASE_URL (Postgres), ADMIN_PASSWORD, SESSION_SECRET (optional: ADMIN_NAME, DATABASE_SSL_VERIFY).
import pg from 'pg';
import crypto from 'node:crypto';

export const config = { path: '/api/*' };

const ROWS = ['W','V','U','T','S','R','Q','P','N','M','L','K','J','H','G','F','E','D','C','B','A'];
const SEATS_PER_ROW = 26;
const DAYS = ['d1', 'd2'];
const DEFAULT_TITLES = { d1: 'اليوم الأول', d2: 'اليوم الثاني' };
const COOKIE = 'om_admin';
const SESSION_HOURS = 12;

let pool;
// The connection string normally comes from DATABASE_URL. NETLIFY_DATABASE_URL (set by Netlify's own database
// add-on) is used only when DATABASE_URL is not set.
const dbUrl = () => process.env.DATABASE_URL || process.env.NETLIFY_DATABASE_URL || '';

// Hosted databases give a URL ending in ?sslmode=require (sometimes with channel_binding=require). The pg driver
// reads such a URL as "verify the certificate strictly", which fails with "self-signed certificate" on providers
// whose certificate is not from a public authority, and the URL then also overrides any ssl option set in code.
// So the ssl parameters are taken out of the URL and the encryption is decided here: always encrypted, except for
// a local database or sslmode=disable. Set DATABASE_SSL_VERIFY=true to also verify the certificate strictly.
export function connectionConfig(url, env = process.env) {
  const [base, query = ''] = url.split('?');
  const q = new URLSearchParams(query);
  const mode = (q.get('sslmode') || '').toLowerCase();
  for (const k of ['sslmode', 'ssl', 'sslcert', 'sslkey', 'sslrootcert', 'uselibpqcompat', 'channel_binding']) q.delete(k);
  const rest = q.toString();
  const local = /^[a-z]+:\/\/[^/]*@(localhost|127\.0\.0\.1)(:|\/|$)/i.test(base);
  const off = (local && !mode) || mode === 'disable';
  return {
    connectionString: base + (rest ? '?' + rest : ''),
    ssl: off ? false : { rejectUnauthorized: String(env.DATABASE_SSL_VERIFY).toLowerCase() === 'true' },
  };
}

function db() {
  if (!pool) {
    const url = dbUrl();
    if (!url) { const e = new Error('DATABASE_URL is not set'); e.code = 'NO_DATABASE_URL'; throw e; }
    pool = new pg.Pool({ ...connectionConfig(url), max: 3, connectionTimeoutMillis: 8000 });
    // An idle connection dropped by the database must not crash the function.
    pool.on('error', e => console.error('database connection error:', e.message));
  }
  return pool;
}

// Turns a low-level error into a short code that is safe to show (no passwords, hosts or addresses).
export function classify(e) {
  const m = String(e?.message || '');
  if (e?.code === 'NO_DATABASE_URL') return 'db_not_configured';
  if (e?.code === '28P01' || e?.code === '28000') return 'db_auth';
  if (e?.code === '3D000') return 'db_missing';
  if (e?.code === '42501') return 'db_permission';
  if (e?.code === '53300') return 'db_busy';
  if (/self.signed|certificate|ssl|tls/i.test(m)) return 'db_ssl';
  if (['ENOTFOUND', 'ECONNREFUSED', 'ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN'].includes(e?.code) || /timeout|terminated|ended/i.test(m)) return 'db_connect';
  return 'server';
}

let ready;
function init() {
  ready ??= db().query(`
    CREATE TABLE IF NOT EXISTS seats (
      day TEXT NOT NULL, seat TEXT NOT NULL, ref TEXT NOT NULL, ts BIGINT NOT NULL,
      PRIMARY KEY (day, seat)
    );
    CREATE TABLE IF NOT EXISTS bookings (
      ref TEXT PRIMARY KEY, day TEXT NOT NULL, seats TEXT[] NOT NULL,
      name TEXT NOT NULL, phone TEXT NOT NULL, student TEXT NOT NULL DEFAULT '', ts BIGINT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value JSONB NOT NULL);
  `).catch(e => { ready = undefined; throw e; });
  return ready;
}

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });

/* ---------- auth ---------- */
const b64 = s => Buffer.from(s).toString('base64url');
// The signing key mixes SESSION_SECRET with ADMIN_PASSWORD, so changing the password in Netlify signs everyone out.
function sessionKey() {
  const secret = process.env.SESSION_SECRET, pw = process.env.ADMIN_PASSWORD;
  if (!secret || secret.length < 16 || !pw) return null;
  return crypto.createHmac('sha256', secret).update(pw).digest();
}
function sign(payload) {
  const key = sessionKey();
  if (!key) throw new Error('SESSION_SECRET (16+ chars) and ADMIN_PASSWORD must be set');
  const body = b64(JSON.stringify(payload));
  const mac = crypto.createHmac('sha256', key).update(body).digest('base64url');
  return body + '.' + mac;
}
function verify(token) {
  try {
    const key = sessionKey();
    if (!key || !token) return false;
    const [body, mac] = token.split('.');
    const good = crypto.createHmac('sha256', key).update(body).digest('base64url');
    if (mac.length !== good.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(good))) return false;
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    return p.role === 'admin' && p.exp > Date.now();
  } catch { return false; }
}
const cookieOf = req => Object.fromEntries((req.headers.get('cookie') || '').split(/;\s*/).filter(Boolean).map(c => { const i = c.indexOf('='); return [c.slice(0, i), c.slice(i + 1)]; }));
const isAdmin = req => verify(cookieOf(req)[COOKIE]);
function safeEq(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}
// Simple brute-force brake (per function instance).
const fails = new Map();
function throttled(ip) { const f = fails.get(ip); return f && f.n >= 5 && Date.now() - f.t < 15 * 60 * 1000; }

/* ---------- validation ---------- */
function validSeat(id) {
  if (typeof id !== 'string') return false;
  const row = id[0], n = Number(id.slice(1));
  return ROWS.includes(row) && Number.isInteger(n) && n >= 1 && n <= SEATS_PER_ROW && String(n) === id.slice(1);
}
const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
const genRef = () => { const a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let s = ''; for (const b of crypto.randomBytes(6)) s += a[b % a.length]; return 'AM-' + s; };
const toLatin = s => String(s).replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d));

async function getSettings() {
  const r = await db().query("SELECT value FROM settings WHERE key='events'");
  const v = r.rows[0]?.value || {};
  return { d1: v.d1 || DEFAULT_TITLES.d1, d2: v.d2 || DEFAULT_TITLES.d2, max: Math.min(20, Math.max(1, Number(v.max) || 6)) };
}

async function readBody(req) {
  try { return await req.json(); } catch { return null; }
}

export default async function handler(req) {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api\/?/, '').replace(/\/$/, '');
  const method = req.method;
  try {
    // Health check: shows which settings exist (never their values) and whether the database answers.
    if (path === 'health' && method === 'GET') {
      const env = { DATABASE_URL: !!dbUrl(), ADMIN_PASSWORD: (process.env.ADMIN_PASSWORD || '').length >= 8, SESSION_SECRET: (process.env.SESSION_SECRET || '').length >= 16 };
      let database = 'ok';
      try { await db().query('SELECT 1'); } catch (e) { console.error('health:', e.message); database = classify(e); }
      const ok = database === 'ok' && env.ADMIN_PASSWORD && env.SESSION_SECRET;
      return json({ ok, env, database }, ok ? 200 : 503);
    }
    // Login and logout do not need the database, so a database problem can never look like a wrong password.
    if (!(path === 'admin/login' || path === 'admin/logout')) await init();

    /* ---- public ---- */
    if (path === 'state' && method === 'GET') {
      const [s, t] = await Promise.all([getSettings(), db().query('SELECT day, seat, ref FROM seats')]);
      const taken = { d1: {}, d2: {} };
      for (const r of t.rows) if (taken[r.day]) taken[r.day][r.seat] = r.ref.startsWith('ADM') ? 'ADM' : 'X'; // no booking refs exposed publicly
      const adm = isAdmin(req);
      return json({ titles: { d1: s.d1, d2: s.d2 }, max: s.max, taken, admin: adm, adminName: adm ? (process.env.ADMIN_NAME || 'رشا محمد عمر باعبدالله') : undefined });
    }

    if (path === 'book' && method === 'POST') {
      const b = await readBody(req);
      if (!b || !DAYS.includes(b.day)) return json({ error: 'bad_day' }, 400);
      const seats = [...new Set(Array.isArray(b.seats) ? b.seats : [])];
      if (!seats.length || !seats.every(validSeat)) return json({ error: 'bad_seats' }, 400);
      const s = await getSettings();
      if (seats.length > s.max) return json({ error: 'too_many', max: s.max }, 400);
      const name = clean(b.name, 80), student = clean(b.student, 80);
      const phone = toLatin(clean(b.phone, 20)).replace(/[\s-]/g, '');
      if (!name) return json({ error: 'bad_name' }, 400);
      if (!/^(05\d{8}|\+?9665\d{8})$/.test(phone)) return json({ error: 'bad_phone' }, 400);

      const ref = genRef(), ts = Date.now();
      const client = await db().connect();
      try {
        await client.query('BEGIN');
        // The primary key (day, seat) is the lock: a seat can be inserted once, by one transaction only.
        const ins = await client.query(
          `INSERT INTO seats (day, seat, ref, ts) SELECT $1, x, $2, $3 FROM unnest($4::text[]) AS x
           ON CONFLICT (day, seat) DO NOTHING RETURNING seat`, [b.day, ref, ts, seats]);
        if (ins.rowCount !== seats.length) {
          await client.query('ROLLBACK');
          const got = new Set(ins.rows.map(r => r.seat));
          return json({ error: 'taken', seats: seats.filter(x => !got.has(x)) }, 409);
        }
        await client.query('INSERT INTO bookings (ref, day, seats, name, phone, student, ts) VALUES ($1,$2,$3,$4,$5,$6,$7)',
          [ref, b.day, seats, name, phone, student, ts]);
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        if (e.code === '23505') return json({ error: 'taken', seats }, 409);
        throw e;
      } finally { client.release(); }
      return json({ ok: true, ref, day: b.day, seats, name, student, ts });
    }

    /* ---- admin auth ---- */
    if (path === 'admin/login' && method === 'POST') {
      const ip = req.headers.get('x-nf-client-connection-ip') || req.headers.get('x-forwarded-for') || 'x';
      if (throttled(ip)) return json({ error: 'throttled' }, 429);
      const b = await readBody(req);
      const pw = process.env.ADMIN_PASSWORD;
      if (!pw || pw.length < 8) return json({ error: 'not_configured' }, 500);
      if (!b || !safeEq(b.password ?? '', pw)) {
        const f = fails.get(ip) || { n: 0, t: 0 }; fails.set(ip, { n: f.n + 1, t: Date.now() });
        await new Promise(r => setTimeout(r, 600));
        return json({ error: 'bad_password' }, 401);
      }
      fails.delete(ip);
      const token = sign({ role: 'admin', exp: Date.now() + SESSION_HOURS * 3600 * 1000 });
      const secure = url.protocol === 'https:' ? '; Secure' : '';
      return json({ ok: true }, 200, { 'set-cookie': `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_HOURS * 3600}${secure}` });
    }
    if (path === 'admin/logout' && method === 'POST') {
      return json({ ok: true }, 200, { 'set-cookie': `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0` });
    }

    /* ---- admin only ---- */
    if (path.startsWith('admin/')) {
      if (!isAdmin(req)) return json({ error: 'unauthorized' }, 401);
      // Cross-site request guard for state-changing calls.
      if (method !== 'GET') {
        const origin = req.headers.get('origin');
        const hosts = [url.host, req.headers.get('host'), req.headers.get('x-forwarded-host')].filter(Boolean);
        if (origin && !hosts.includes(new URL(origin).host)) return json({ error: 'bad_origin' }, 403);
      }

      if (path === 'admin/bookings' && method === 'GET') {
        const r = await db().query('SELECT ref, day, seats, name, phone, student, ts FROM bookings ORDER BY ts DESC');
        const t = await db().query('SELECT day, seat, ref FROM seats');
        const taken = { d1: {}, d2: {} };
        for (const x of t.rows) if (taken[x.day]) taken[x.day][x.seat] = x.ref;
        return json({ bookings: r.rows.map(x => ({ ...x, ts: Number(x.ts) })), taken });
      }

      if (path === 'admin/block' && method === 'POST') {
        const b = await readBody(req);
        if (!b || !DAYS.includes(b.day) || !Array.isArray(b.seats) || !b.seats.every(validSeat)) return json({ error: 'bad_request' }, 400);
        await db().query(`INSERT INTO seats (day, seat, ref, ts) SELECT $1, x, $2, $3 FROM unnest($4::text[]) AS x ON CONFLICT DO NOTHING`,
          [b.day, 'ADM-' + b.day.toUpperCase(), Date.now(), b.seats]);
        return json({ ok: true });
      }

      if (path === 'admin/free' && method === 'POST') {
        const b = await readBody(req);
        if (!b || !DAYS.includes(b.day) || !Array.isArray(b.seats) || !b.seats.every(validSeat)) return json({ error: 'bad_request' }, 400);
        await db().query('DELETE FROM seats WHERE day=$1 AND seat = ANY($2::text[])', [b.day, b.seats]);
        return json({ ok: true });
      }

      if (path === 'admin/cancel' && method === 'POST') {
        const b = await readBody(req);
        if (!b || typeof b.ref !== 'string') return json({ error: 'bad_request' }, 400);
        const client = await db().connect();
        try {
          await client.query('BEGIN');
          await client.query('DELETE FROM seats WHERE ref=$1', [b.ref]);
          await client.query('COMMIT');
        } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; } finally { client.release(); }
        return json({ ok: true });
      }

      if (path === 'admin/settings' && method === 'POST') {
        const b = await readBody(req);
        if (!b) return json({ error: 'bad_request' }, 400);
        const v = { d1: clean(b.d1, 60) || DEFAULT_TITLES.d1, d2: clean(b.d2, 60) || DEFAULT_TITLES.d2, max: Math.min(20, Math.max(1, parseInt(b.max) || 6)) };
        await db().query("INSERT INTO settings (key, value) VALUES ('events', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify(v)]);
        return json({ ok: true });
      }
    }

    return json({ error: 'not_found' }, 404);
  } catch (e) {
    console.error(e);
    return json({ error: 'server_error', code: classify(e) }, 500);
  }
}
