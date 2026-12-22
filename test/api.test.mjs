import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv } from './harness.mjs';

let env, B;
const call = async (p, o = {}) => {
  const r = await fetch(`${B}/api/${p}`, { ...o, headers: { 'content-type': 'application/json', ...(o.headers || {}) }, body: o.body ? JSON.stringify(o.body) : undefined });
  return { s: r.status, d: await r.json().catch(() => ({})), c: r.headers.get('set-cookie') };
};
const person = { name: 'أم سارة', phone: '0551234567', student: 'سارة' };
const book = (day, seats, extra = {}) => call('book', { method: 'POST', body: { day, seats, ...person, ...extra } });
let cookie, H;

before(async () => { env = await startEnv(); B = env.base; });
after(async () => { await env.stop(); });

test('safety: the test database is local and separate from production', () => {
  assert.match(process.env.DATABASE_URL, /@(localhost|127\.0\.0\.1)[:/]/);
});

/* ---------------- booking ---------------- */
let ref1;
test('create a new booking', async () => {
  const r = await book('d1', ['A5', 'A6']);
  assert.equal(r.s, 200); assert.match(r.d.ref, /^AM-/); ref1 = r.d.ref;
  const st = await call('state');
  assert.equal(st.d.taken.d1.A5, 'X'); assert.equal(st.d.taken.d1.A6, 'X');
});

test('public state never exposes booking references, names or phones', async () => {
  const st = await call('state');
  const txt = JSON.stringify(st.d);
  assert.ok(!txt.includes(ref1)); assert.ok(!txt.includes('سارة')); assert.ok(!txt.includes('0551234567'));
});

test('an already-booked seat cannot be booked again, and nothing is booked partially', async () => {
  const r = await book('d1', ['A6', 'A7']);
  assert.equal(r.s, 409); assert.deepEqual(r.d.seats, ['A6']);
  assert.ok(!(await call('state')).d.taken.d1.A7, 'A7 must stay free');
});

test('the same seat on the other day is independent', async () => {
  assert.equal((await book('d2', ['A5'])).s, 200);
});

test('50 simultaneous requests for the same seat: exactly one succeeds', async () => {
  const res = await Promise.all(Array.from({ length: 50 }, (_, i) =>
    call('book', { method: 'POST', body: { day: 'd1', seats: ['H10'], name: 'م' + i, phone: '0500000000', student: '' } })));
  const ok = res.filter(x => x.s === 200).length, conflict = res.filter(x => x.s === 409).length;
  assert.equal(ok, 1, 'successes: ' + ok); assert.equal(conflict, 49, 'conflicts: ' + conflict);
});

test('overlapping multi-seat requests: only one wins and the data stays consistent', async () => {
  const res = await Promise.all(Array.from({ length: 20 }, (_, i) =>
    book('d2', i % 2 ? ['B1', 'B2'] : ['B2', 'B3'], { name: 'ي' + i })));
  assert.equal(res.filter(x => x.s === 200).length, 1);
  const rows = Object.keys((await call('state')).d.taken.d2).filter(s => s[0] === 'B');
  assert.equal(rows.length, 2, 'exactly the 2 seats of the winner: ' + rows);
});

/* ---------------- validation ---------------- */
for (const [name, seats] of [
  ['unknown row Z', ['Z1']], ['row I does not exist', ['I5']], ['row O does not exist', ['O5']],
  ['seat 0', ['A0']], ['seat 27', ['A27']], ['leading zero A05', ['A05']], ['lower-case a5', ['a5']],
  ['non-numeric', ['AB']], ['empty id', ['']], ['not a string', [5]], ['no seats', []],
]) test(`rejects invalid seat: ${name}`, async () => { assert.equal((await book('d1', seats)).s, 400); });

test('rejects invalid day, too many seats, bad phone and empty name', async () => {
  assert.equal((await book('d9', ['C1'])).s, 400);
  assert.equal((await book('d1', ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7'])).d.error, 'too_many');
  assert.equal((await book('d1', ['C1'], { phone: '123' })).d.error, 'bad_phone');
  assert.equal((await book('d1', ['C1'], { name: '  ' })).d.error, 'bad_name');
});

test('accepts every real seat id format: all 21 rows and seats 1, 7, 8, 19, 20, 26', async () => {
  const ROWS = 'WVUTSRQPNMLKJHGFEDCBA'.split('');
  const seats = ROWS.flatMap(r => [1, 7, 8, 19, 20, 26].map(n => r + n));
  for (let i = 0; i < seats.length; i += 6) assert.equal((await book('d2', seats.slice(i, i + 6).filter(s => !['B1', 'B2', 'B3', 'A5'].includes(s)))).s, 200);
});

test('Arabic-Indic digits in the phone number are accepted; duplicates in the list count once', async () => {
  assert.equal((await book('d1', ['C1', 'C1'], { phone: '٠٥٥١٢٣٤٥٦٧' })).s, 200);
});

/* ---------------- admin auth ---------------- */
const ADMIN_ROUTES = [['admin/bookings', 'GET'], ['admin/block', 'POST'], ['admin/free', 'POST'], ['admin/cancel', 'POST'], ['admin/settings', 'POST']];

test('admin routes are refused without a session', async () => {
  for (const [p, m] of ADMIN_ROUTES) assert.equal((await call(p, { method: m, body: m === 'POST' ? {} : undefined })).s, 401, p);
});

test('wrong password is rejected, correct password is accepted with a secure cookie', async () => {
  assert.equal((await call('admin/login', { method: 'POST', body: { password: 'wrong-password' } })).s, 401);
  const r = await call('admin/login', { method: 'POST', body: { password: env.adminPassword } });
  assert.equal(r.s, 200); assert.match(r.c, /HttpOnly/); assert.match(r.c, /SameSite=Strict/);
  cookie = r.c.split(';')[0]; H = { cookie };
});

test('a tampered cookie is rejected', async () => {
  const t = cookie.slice(0, -1) + (cookie.endsWith('A') ? 'B' : 'A');
  assert.equal((await call('admin/bookings', { headers: { cookie: t } })).s, 401);
});

test("the supervisor's name is shown to the admin session only", async () => {
  const pub = await call('state'); const adm = await call('state', { headers: H });
  assert.ok(!JSON.stringify(pub.d).includes('رشا')); assert.equal(pub.d.admin, false);
  assert.equal(adm.d.admin, true); assert.equal(adm.d.adminName, 'رشا محمد عمر باعبدالله');
});

test('admin sees booking details; they are visible nowhere else', async () => {
  const r = await call('admin/bookings', { headers: H });
  assert.equal(r.s, 200);
  assert.ok(r.d.bookings.some(b => b.ref === ref1 && b.phone === '0551234567' && b.name === 'أم سارة'));
});

/* ---------------- admin actions ---------------- */
test('manual booking from the admin panel blocks the seat', async () => {
  assert.equal((await call('admin/block', { method: 'POST', headers: H, body: { day: 'd1', seats: ['M1', 'M2'] } })).s, 200);
  assert.equal((await book('d1', ['M1'])).s, 409);
  assert.equal((await call('state')).d.taken.d1.M1, 'ADM');
});

test('admin can free a seat and it becomes bookable', async () => {
  await call('admin/free', { method: 'POST', headers: H, body: { day: 'd1', seats: ['M1'] } });
  assert.equal((await book('d1', ['M1'])).s, 200);
});

test('cancelling a booking frees its seats for booking again', async () => {
  assert.equal((await call('admin/cancel', { method: 'POST', headers: H, body: { ref: ref1 } })).s, 200);
  const t = (await call('state')).d.taken.d1; assert.ok(!t.A5 && !t.A6);
  assert.equal((await book('d1', ['A5', 'A6'])).s, 200);
});

test('settings: titles saved and the new seat limit is enforced', async () => {
  await call('admin/settings', { method: 'POST', headers: H, body: { d1: 'الأربعاء ٦ يناير', d2: 'الخميس ٧ يناير', max: 3 } });
  const st = (await call('state')).d;
  assert.equal(st.titles.d1, 'الأربعاء ٦ يناير'); assert.equal(st.max, 3);
  assert.equal((await book('d1', ['E1', 'E2', 'E3', 'E4'])).d.error, 'too_many');
});

test('a write request from another origin is refused', async () => {
  const r = await call('admin/settings', { method: 'POST', headers: { ...H, origin: 'https://evil.example' }, body: { d1: 'x' } });
  assert.equal(r.s, 403);
});

test('logout clears the cookie', async () => {
  const r = await call('admin/logout', { method: 'POST' });
  assert.match(r.c, /Max-Age=0/);
});

test('changing ADMIN_PASSWORD ends the old session; the new password works; the old one does not', async () => {
  const old = env.adminPassword;
  assert.equal((await call('admin/bookings', { headers: H })).s, 200, 'session valid before the change');
  env.setAdminPassword('Changed-' + old);
  assert.equal((await call('admin/bookings', { headers: H })).s, 401, 'old session must end');
  assert.equal((await call('state', { headers: H })).d.admin, false);
  assert.equal((await call('admin/login', { method: 'POST', body: { password: old } })).s, 401);
  assert.equal((await call('admin/login', { method: 'POST', body: { password: 'Changed-' + old } })).s, 200);
});

test('ADMIN_PASSWORD must be set: login is refused when it is missing or too short', async () => {
  env.setAdminPassword('short');
  assert.equal((await call('admin/login', { method: 'POST', body: { password: 'short' } })).d.error, 'not_configured');
  env.setAdminPassword(env.adminPassword);
});

test('with the database stopped: login still works, while data calls fail cleanly (no password confusion)', async () => {
  await env.stopDb();                       // really stops the temporary test database
  const ok = await call('admin/login', { method: 'POST', body: { password: env.adminPassword } });
  assert.equal(ok.s, 200);
  assert.equal((await call('admin/login', { method: 'POST', body: { password: 'wrong-password' } })).s, 401);
  assert.equal((await call('state')).s, 500);
});
