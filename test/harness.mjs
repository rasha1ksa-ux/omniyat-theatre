// Test environment: a throw-away local PostgreSQL + the real API function + the real public/ files.
// It never reads or uses your production DATABASE_URL. Everything lives in ./.test-pg and is deleted afterwards.
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.jpg': 'image/jpeg' };

const freePort = () => new Promise((res, rej) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); });
  s.on('error', rej);
});

// A throw-away local PostgreSQL. With { ssl: true } it also speaks TLS using a self-signed certificate
// (like many hosted databases do), so the SSL handling of the API can be tested for real.
export async function startDb({ ssl = false } = {}) {
  const pgPort = await freePort();
  const dbPass = crypto.randomBytes(12).toString('hex');           // throw-away
  const dir = path.join(process.env.TEST_PG_DIR || path.join(root, '.test-pg'), crypto.randomBytes(4).toString('hex'));
  fs.mkdirSync(dir, { recursive: true });   // created here so a root user can hand it to the postgres user
  let owner = null;
  // PostgreSQL refuses to run as root. Only when the tests themselves run as root (e.g. in a container),
  // hand the temporary directory to the system 'postgres' user. A normal user needs none of this.
  if (process.getuid?.() === 0) {
    try {
      owner = [Number(execSync('id -u postgres').toString()), Number(execSync('id -g postgres').toString())];
      fs.chownSync(dir, owner[0], owner[1]);
    } catch { /* no 'postgres' user: embedded-postgres reports its own error */ }
  }
  const pg = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: dbPass, port: pgPort, persistent: false,
    postgresFlags: ssl ? ['-c', 'ssl=on'] : [] });
  await pg.initialise();
  if (ssl) {
    // self-signed certificate, generated on the fly, never stored anywhere permanent
    const key = path.join(dir, 'server.key'), crt = path.join(dir, 'server.crt');
    execSync(`openssl req -new -x509 -days 1 -nodes -subj "/CN=localhost" -keyout "${key}" -out "${crt}"`, { stdio: 'ignore' });
    fs.chmodSync(key, 0o600);
    if (owner) { fs.chownSync(key, ...owner); fs.chownSync(crt, ...owner); }
  }
  await pg.start();
  await pg.createDatabase('om_test');
  const url = `postgres://postgres:${dbPass}@localhost:${pgPort}/om_test`;
  if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url)) throw new Error('Refusing to run: test database must be local');
  let stopped = false;
  return { url, async stop() { if (!stopped) { stopped = true; await pg.stop(); } fs.rmSync(dir, { recursive: true, force: true }); },
           async stopServerOnly() { if (!stopped) { stopped = true; await pg.stop(); } } };
}

export async function startEnv() {
  // Safety: forget any real connection string that may be in the environment.
  for (const k of ['DATABASE_URL', 'NETLIFY_DATABASE_URL', 'NETLIFY_DATABASE_URL_UNPOOLED']) delete process.env[k];

  const db = await startDb();
  const url = db.url;
  const adminPassword = 'T' + crypto.randomBytes(10).toString('hex');   // throw-away, never written to disk
  process.env.DATABASE_URL = url;
  process.env.ADMIN_PASSWORD = adminPassword;
  process.env.SESSION_SECRET = crypto.randomBytes(24).toString('hex');
  delete process.env.ADMIN_NAME;

  const { default: handler } = await import('../netlify/functions/api.mjs');
  const server = http.createServer(async (req, res) => {
    try {
      if (req.url.startsWith('/api/')) {
        const chunks = []; for await (const c of req) chunks.push(c);
        const body = chunks.length ? Buffer.concat(chunks) : undefined;
        const r = await handler(new Request('http://' + (req.headers.host || 'localhost') + req.url, {
          method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body }));
        const h = {}; r.headers.forEach((v, k) => { h[k] = v; });
        res.writeHead(r.status, h); res.end(Buffer.from(await r.arrayBuffer())); return;
      }
      const rel = req.url === '/' || req.url.startsWith('/?') ? 'index.html' : decodeURIComponent(req.url.split('?')[0]).replace(/^\//, '');
      const f = path.join(root, 'public', rel);
      if (f.startsWith(path.join(root, 'public')) && fs.existsSync(f) && fs.statSync(f).isFile()) {
        res.writeHead(200, { 'content-type': types[path.extname(f)] || 'text/plain' }); res.end(fs.readFileSync(f));
      } else { res.writeHead(404); res.end(); }
    } catch (e) { res.writeHead(500); res.end(String(e)); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  return {
    base, adminPassword,
    stopDb: () => db.stopServerOnly(),
    setAdminPassword: pw => { process.env.ADMIN_PASSWORD = pw; },
    setAdminName: n => { if (n == null) delete process.env.ADMIN_NAME; else process.env.ADMIN_NAME = n; },
    async stop() {
      await new Promise(r => server.close(r));
      await db.stop();
    },
  };
}
