import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { startEnv } from './harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(root, 'test-output');
fs.mkdirSync(OUT, { recursive: true });

const ROWS = 'WVUTSRQPNMLKJHGFEDCBA'.split('');
const ADMIN_NAME = 'رشا محمد عمر باعبدالله';
let env, browser;
const problems = [];                       // JavaScript errors and missing resources, checked at the end

const watch = (page, label) => {
  page.on('pageerror', e => problems.push(`${label} pageerror: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error' && !/fonts\.(googleapis|gstatic)/.test(m.text()) && !/Failed to load resource/.test(m.text())) problems.push(`${label} console: ${m.text()}`); });
  page.on('requestfailed', r => { if (!/fonts\.(googleapis|gstatic)\.com/.test(r.url())) problems.push(`${label} requestfailed: ${r.url()}`); });
  // Expected refusals (a lost race = 409 on /book, a wrong or ended admin session = 401 on /admin/*) are not problems; anything else is.
  page.on('response', r => { const u = r.url(), s = r.status(); if (s < 400 || /fonts\./.test(u)) return; if ((s === 409 && u.endsWith('/api/book')) || (s === 401 && u.includes('/api/admin/'))) return; problems.push(`${label} HTTP ${s}: ${u}`); });
};
const newPage = async (viewport, label) => {
  const ctx = await browser.newContext({ viewport, acceptDownloads: true });
  const page = await ctx.newPage(); watch(page, label);
  await page.goto(env.base + '/'); await page.waitForSelector('.seat'); await page.waitForTimeout(500);
  return { ctx, page };
};

// Geometry of the whole grid, relative to the grid's own corner (so scrolling and page height do not matter).
const geometry = page => page.evaluate(ROWS => {
  const g = document.getElementById('grid').getBoundingClientRect();
  const R = el => { const r = el.getBoundingClientRect(); return { x: +(r.x - g.x).toFixed(1), y: +(r.y - g.y).toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) }; };
  const aisles = [...document.querySelectorAll('#grid .al')];
  return ROWS.map((row, i) => ({
    row,
    seats: Array.from({ length: 26 }, (_, k) => { const el = document.querySelector(`[aria-label="مقعد ${row}${k + 1}"]`); return { n: el.textContent.trim(), ...R(el) }; }),
    aisles: [aisles[2 * i], aisles[2 * i + 1]].map(a => ({ text: a.textContent.replace(/\s/g, ''), ...R(a) })),
  }));
}, ROWS);

function assertSections(rows) {
  assert.equal(rows.length, 21, '21 rows');
  const sizes = new Set(); const colX = [];
  rows.forEach((r, i) => {
    assert.equal(r.row, ROWS[i]);
    assert.deepEqual(r.seats.map(s => s.n), Array.from({ length: 26 }, (_, k) => String(k + 1)), `numbers in row ${r.row}`);
    const [a1, a2] = r.aisles;
    assert.equal(a1.text, r.row + r.row, `row letter twice in aisle 1 of ${r.row}`);
    assert.equal(a2.text, r.row + r.row, `row letter twice in aisle 2 of ${r.row}`);
    const s = r.seats;
    // left wing 1-7 | aisle | centre 8-19 | aisle | right wing 20-26, strictly left to right on screen
    for (let k = 0; k < 6; k++) assert.ok(s[k].x < s[k + 1].x, `${r.row}: ${k + 1} left of ${k + 2}`);
    assert.ok(s[6].x + s[6].w <= a1.x + 0.5, `${r.row}: seat 7 ends before aisle 1`);
    assert.ok(a1.x + a1.w <= s[7].x + 0.5, `${r.row}: aisle 1 ends before seat 8`);
    for (let k = 7; k < 18; k++) assert.ok(s[k].x < s[k + 1].x, `${r.row}: ${k + 1} left of ${k + 2}`);
    assert.ok(s[18].x + s[18].w <= a2.x + 0.5, `${r.row}: seat 19 ends before aisle 2`);
    assert.ok(a2.x + a2.w <= s[19].x + 0.5, `${r.row}: aisle 2 ends before seat 20`);
    for (let k = 19; k < 25; k++) assert.ok(s[k].x < s[k + 1].x, `${r.row}: ${k + 1} left of ${k + 2}`);
    s.forEach(x => sizes.add(`${x.w}x${x.h}`));
    // equal gaps between neighbouring seats of the same section
    const gaps = []; for (let k = 0; k < 25; k++) if (k !== 6 && k !== 18) gaps.push(+(s[k + 1].x - (s[k].x + s[k].w)).toFixed(1));
    assert.equal(new Set(gaps).size, 1, `${r.row}: equal seat gaps ${[...new Set(gaps)]}`);
    colX.push(s.map(x => x.x));
  });
  assert.equal(sizes.size, 1, 'all seats the same size: ' + [...sizes]);
  colX.forEach((cx, i) => assert.deepEqual(cx, colX[0], `row ${ROWS[i]} columns line up with row ${ROWS[0]}`));
  // equal vertical spacing, no stagger
  const ys = rows.map(r => r.seats[0].y); const steps = new Set(ys.slice(1).map((y, i) => +(y - ys[i]).toFixed(1)));
  assert.equal(steps.size, 1, 'equal row spacing: ' + [...steps]);
  rows.forEach(r => assert.equal(new Set(r.seats.map(x => x.y)).size, 1, `row ${r.row} is a straight line`));
  // the two aisles have the same width, and aisle boxes line up across rows
  assert.equal(new Set(rows.flatMap(r => r.aisles.map(a => a.w))).size, 1);
  assert.equal(new Set(rows.map(r => r.aisles[0].x)).size, 1);
  assert.equal(new Set(rows.map(r => r.aisles[1].x)).size, 1);
}

before(async () => {
  env = await startEnv();
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
});
after(async () => { await browser?.close(); await env?.stop(); });

/* ---------------- layout ---------------- */
let userDesktopGeometry;
test('desktop: booking page shows 3 sections (1-7 left, 8-19 centre, 20-26 right), 2 aisles with row letters, aligned grid', async () => {
  const { ctx, page } = await newPage({ width: 1280, height: 900 }, 'desktop');
  assert.equal(await page.locator('.seat').count(), 546);
  userDesktopGeometry = await geometry(page); assertSections(userDesktopGeometry);
  assert.equal(await page.locator('#grid .al').count(), 42, '2 aisle boxes x 21 rows');
  assert.equal(await page.evaluate(() => { const i = document.querySelector('.logo-slot img'); return i.complete && i.naturalWidth; }), 1134, 'logo loaded at original size');
  assert.ok(await page.locator('#modebar').isHidden(), 'visitors do not see admin buttons');
  await page.locator('.chart-scroll').screenshot({ path: path.join(OUT, 'desktop-seats.png') });
  await page.screenshot({ path: path.join(OUT, 'desktop-top.png') });
  await ctx.close();
});

test('mobile (390 px): same three sections and straight grid, page itself does not overflow sideways', async () => {
  const { ctx, page } = await newPage({ width: 390, height: 800 }, 'mobile');
  assertSections(await geometry(page));
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(over <= 1, 'horizontal page overflow: ' + over);
  assert.ok(await page.locator('#go').isVisible(), 'booking button visible');
  await page.screenshot({ path: path.join(OUT, 'mobile-top.png') });
  await ctx.close();
});

/* ---------------- booking across two browser sessions ---------------- */
let A, B;     // two separate browser contexts = two devices
test('booking in session A; session B sees the seats as booked without reloading', async () => {
  A = await newPage({ width: 1280, height: 900 }, 'A'); B = await newPage({ width: 1280, height: 900 }, 'B');
  await A.page.locator('[aria-label="مقعد C7"]').click(); await A.page.locator('[aria-label="مقعد C8"]').click(); await A.page.locator('[aria-label="مقعد C20"]').click();
  assert.equal(await A.page.locator('#s-count').textContent(), '3');
  await A.page.locator('#go').click();
  await A.page.fill('#f-name', 'نورة'); await A.page.fill('#f-phone', '0501112233'); await A.page.fill('#f-student', 'لينا');
  await A.page.locator('#confirm').click(); await A.page.waitForSelector('#ov-ticket.open');
  const cards = await A.page.locator('.seatcard').allTextContents();
  assert.equal(cards.length, 3);
  assert.match(cards[0], /الصفCالجزءالجناح الأيسرالمقعد7/); assert.match(cards[1], /الصفCالجزءالوسطالمقعد8/); assert.match(cards[2], /الصفCالجزءالجناح الأيمنالمقعد20/);
  assert.match(await A.page.locator('#t-ref').textContent(), /^AM-/);
  assert.ok(await A.page.locator('.dlg-logo').isVisible(), 'logo on the confirmation window');
  await A.page.screenshot({ path: path.join(OUT, 'confirmation.png') });
  await A.page.locator('#t-done').click();
  await B.page.waitForFunction(() => ['C7', 'C8', 'C20'].every(s => document.querySelector(`[aria-label="مقعد ${s}"]`).disabled), null, { polling: 200, timeout: 12000 });
});

test('a booked seat cannot be selected or booked from the page', async () => {
  const s = B.page.locator('[aria-label="مقعد C8"]');
  assert.ok(await s.isDisabled());
  await s.click({ force: true }); assert.equal(await B.page.locator('#s-count').textContent(), '0');
});

test('day 1 and day 2: each day has its own seats, booking on day 2 does not touch day 1', async () => {
  const P = B.page, day = n => P.locator('#days .day').nth(n);
  assert.match(await day(0).textContent(), /اليوم الأول/); assert.match(await day(1).textContent(), /اليوم الثاني/);
  assert.equal(await day(0).getAttribute('aria-pressed'), 'true');
  assert.ok(await P.locator('[aria-label="مقعد C7"]').isDisabled(), 'C7 is booked on day 1');
  await day(1).click();
  assert.equal(await day(1).getAttribute('aria-pressed'), 'true');
  assert.ok(await P.locator('[aria-label="مقعد C7"]').isEnabled(), 'C7 is free on day 2');
  assert.match(await day(1).textContent(), /546/);
  await P.locator('[aria-label="مقعد C7"]').click(); await P.locator('#go').click();
  await P.fill('#f-name', 'هند'); await P.fill('#f-phone', '0509998877');
  await P.locator('#confirm').click(); await P.waitForSelector('#ov-ticket.open');
  assert.match(await P.locator('#ov-ticket').textContent(), /اليوم الثاني/);
  await P.locator('#t-done').click();
  assert.ok(await P.locator('[aria-label="مقعد C7"]').isDisabled(), 'now booked on day 2');
  assert.match(await day(1).textContent(), /545/);
  await day(0).click();
  assert.match(await day(0).textContent(), /543/, 'day 1 still has its own 3 booked seats');
  assert.ok(await P.locator('[aria-label="مقعد C7"]').isDisabled());
});

test('two sessions racing for the same seat from the page: one gets it, the other is told', async () => {
  await Promise.all([A, B].map(async x => { await x.page.locator('[aria-label="مقعد N5"]').click(); await x.page.locator('#go').click(); await x.page.fill('#f-name', 'س'); await x.page.fill('#f-phone', '0501112233'); }));
  await Promise.all([A, B].map(x => x.page.locator('#confirm').click()));
  await Promise.all([A, B].map(x => x.page.waitForFunction(() => document.querySelector('#ov-ticket.open') || document.querySelector('#f-err').textContent.length > 0), null, { polling: 200, timeout: 15000 }));
  const won = await Promise.all([A, B].map(x => x.page.locator('#ov-ticket.open').count()));
  assert.equal(won.reduce((a, b) => a + b, 0), 1, 'exactly one session gets the seat');
  const loser = [A, B][won.indexOf(0)];
  assert.match(await loser.page.locator('#f-err').textContent(), /حُجز للتو/);
  for (const x of [A, B]) {              // close whichever dialog each session is showing
    if (await x.page.locator('#ov-ticket.open').count()) await x.page.locator('#t-done').click();
    if (await x.page.locator('#ov-form.open').count()) await x.page.locator('#x-form').click();
  }
});

/* ---------------- admin ---------------- */
test('visitors never see the supervisor name', async () => {
  assert.ok(!(await B.page.locator('body').innerText()).includes('رشا'));
});

test('admin login: wrong password is rejected, correct password opens the panel with the name', async () => {
  const p = B.page;
  await p.locator('#admin-link').click(); await p.fill('#l-pw', 'not-the-password'); await p.locator('#l-go').click();
  await p.waitForFunction(() => document.querySelector('#l-err').textContent.length > 0);
  assert.equal(await p.locator('#l-err').textContent(), 'كلمة المرور غير صحيحة.');
  assert.ok(await p.locator('#admin').isHidden());
  await p.fill('#l-pw', env.adminPassword); await p.locator('#l-go').click(); await p.waitForSelector('#admin', { state: 'visible' });
  await p.waitForFunction(() => document.querySelector('#admin-name').textContent.length > 0);
  assert.ok((await p.locator('#admin-name').textContent()).includes(ADMIN_NAME));
  assert.ok(await p.locator('#modebar').isVisible());
});

test('the admin panel shows exactly the same seat layout as the booking page', async () => {
  const g = await geometry(B.page); assertSections(g);
  assert.deepEqual(g, userDesktopGeometry, 'admin grid geometry equals the visitor grid geometry');
  await B.page.screenshot({ path: path.join(OUT, 'admin-top.png') });
  await B.page.locator('.chart-scroll').screenshot({ path: path.join(OUT, 'admin-seats.png') });
});

test('admin sees booking details when a booked seat is clicked', async () => {
  await B.page.locator('[aria-label="مقعد C8"]').click();
  const t = await B.page.locator('#detail').textContent();
  assert.ok(t.includes('نورة') && t.includes('0501112233') && t.includes('لينا'), t);
});

test('manual booking from the admin panel shows as booked to the visitor; freeing it makes it available again', async () => {
  await B.page.locator('#a-clear').click();
  await B.page.locator('[aria-label="مقعد W1"]').click(); await B.page.locator('#a-block').click();
  await A.page.waitForFunction(() => document.querySelector('[aria-label="مقعد W1"]').disabled, null, { polling: 200, timeout: 12000 });
  await B.page.locator('[aria-label="مقعد W1"]').click(); await B.page.locator('#a-free').click();
  await A.page.waitForFunction(() => !document.querySelector('[aria-label="مقعد W1"]').disabled, null, { polling: 200, timeout: 12000 });
});

test('cancelling a booking from the admin panel frees its seats for the visitor', async () => {
  const row = B.page.locator('#bk-body tr', { hasText: 'نورة' });
  const btn = row.locator('button'); await btn.click(); await btn.click();   // second click confirms
  await A.page.waitForFunction(() => ['C7', 'C8', 'C20'].every(s => !document.querySelector(`[aria-label="مقعد ${s}"]`).disabled), null, { polling: 200, timeout: 12000 });
  assert.match(await row.textContent(), /ملغي/);
});

test('the bookings report downloads as a CSV file with the booking rows', async () => {
  const [dl] = await Promise.all([B.page.waitForEvent('download'), B.page.locator('#rp-bookings').click()]);
  assert.match(dl.suggestedFilename(), /^omniyat-bookings-report-\d{4}-\d{2}-\d{2}\.csv$/);
  const file = path.join(OUT, 'report.csv'); await dl.saveAs(file);
  const csv = fs.readFileSync(file, 'utf8'); assert.ok(csv.includes('نورة') && csv.includes('الجناح الأيسر') && csv.includes('الوسط') && csv.includes('الجناح الأيمن'));
});

test('the admin session survives a reload, and logout closes the panel', async () => {
  await B.page.reload(); await B.page.waitForSelector('#modebar', { state: 'visible' });
  await B.page.locator('#m-out').click(); await B.page.waitForSelector('#modebar', { state: 'hidden' });
  assert.ok(await B.page.locator('#admin').isHidden());
  assert.ok(!(await B.page.locator('body').innerText()).includes('رشا'));
});

test('changing ADMIN_PASSWORD signs the open admin session out', async () => {
  const p = B.page; await p.locator('#admin-link').click(); await p.fill('#l-pw', env.adminPassword); await p.locator('#l-go').click();
  await p.waitForSelector('#admin', { state: 'visible' });
  env.setAdminPassword('Rotated-' + env.adminPassword);
  await p.waitForSelector('#modebar', { state: 'hidden', timeout: 12000 });          // next sync sees the session is gone
  assert.ok(await p.locator('#admin').isHidden());
});

test('no JavaScript errors, failed requests or missing files in any page', async () => {
  await A.ctx.close(); await B.ctx.close();
  assert.deepEqual(problems, []);
});
