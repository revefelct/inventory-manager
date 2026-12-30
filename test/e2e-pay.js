// Browser test: paying by card QR at the register (mock Stripe). Run: node test/e2e-pay.js
process.env.DB_PATH = require('node:path').join(require('node:os').tmpdir(), `inventory-e2epay-${process.pid}.db`);
const assert = require('node:assert/strict'); const http = require('node:http');
const { chromium } = require('playwright');
const sessions = {}; let n = 0;
const mock = http.createServer((req, res) => { const ch = []; req.on('data', c => ch.push(c)); req.on('end', () => {
  const body = Buffer.concat(ch).toString(), u = new URL(req.url, 'http://x'), send = o => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
  if (u.pathname === '/v1/checkout/sessions' && req.method === 'POST') { const f = new URLSearchParams(body); const id = 'cs_' + (++n); sessions[id] = { id, status: 'open', payment_status: 'unpaid', amount_total: [...f.keys()].filter(k => /unit_amount/.test(k)).reduce((t, k) => t + Number(f.get(k)), 0) }; return send({ id, url: 'https://checkout.stripe.test/c/pay/' + id }); }
  const m = u.pathname.match(/^\/v1\/checkout\/sessions\/([^/]+)(\/expire)?$/); if (m && sessions[m[1]]) { if (m[2]) sessions[m[1]].status = 'expired'; return send(sessions[m[1]]); }
  res.statusCode = 404; send({}); }); });
let c = 0; const ok = (name, v) => { assert.ok(v, 'FAIL ' + name); c++; console.log('ok -', name); };
mock.listen(0, async () => {
  Object.assign(process.env, { ADMIN_EMAIL: 'owner@example.com', ADMIN_PASSWORD: 'correct-horse-battery', STRIPE_SECRET_KEY: 'sk_test_1', STRIPE_API_BASE: `http://127.0.0.1:${mock.address().port}`, TAX_RATE: '10' });
  const { app, db } = require('../server'); const server = app.listen(0); const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  try {
    for (const device of ['desktop', 'mobile']) {
      const ctx = await browser.newContext(device === 'mobile' ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true } : { viewport: { width: 1280, height: 900 } });
      const page = await ctx.newPage(); const errs = []; page.on('pageerror', e => errs.push(e.message));
      await page.goto(base); await page.fill('#lEmail', 'owner@example.com'); await page.fill('input[type=password]', 'correct-horse-battery'); await page.keyboard.press('Enter'); await page.waitForSelector('#app:not([hidden])');
      const r = await page.evaluate(async () => (await (await fetch('/api/items', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Pay Hoodie', category: 'Hoodies', cost: 50, listPrice: 100, variants: [{ size: 'M', qty: 3 }] }) })).json()));
      const code = `${r.product}-M`;
      await page.goto(base + '/#register'); await page.waitForSelector('#scan'); await page.reload(); await page.waitForSelector('#scan');
      await page.fill('#scan', code); await page.keyboard.press('Enter'); await page.waitForSelector('.basket');
      ok('tax and amount to collect show in the basket', /Tax 10%/.test(await page.textContent('.basket')) && /\$110\.00/.test(await page.textContent('.basket')));
      await page.click('[data-act=tender][data-v=online]'); await page.fill('#payEmail', 'buyer@example.com');
      await page.screenshot({ path: `${process.env.SHOTS || '/tmp'}/pay-${device}-1.png`, fullPage: true });
      await page.click('[data-act=payonline]'); await page.waitForSelector('.paying .payqr svg');
      ok('QR panel shows the amount including tax', /\$110\.00/.test(await page.textContent('.paying')));
      ok('nothing sold yet and the unit is held', db.prepare("SELECT COUNT(*) n FROM items WHERE status='sold'").get().n === 0 && db.prepare('SELECT COUNT(*) n FROM items WHERE hold_payment IS NOT NULL').get().n === 1);
      await page.screenshot({ path: `${process.env.SHOTS || '/tmp'}/pay-${device}-2.png`, fullPage: true });
      // customer pays on their phone
      sessions[Object.keys(sessions).at(-1)].payment_status = 'paid';
      await page.waitForSelector('.ticket.done', { timeout: 9000 });
      ok('register confirms the sale by itself after payment', /Paid by card online/.test(await page.textContent('.ticket.done')) && db.prepare("SELECT COUNT(*) n FROM items WHERE status='sold' AND tender='stripe'").get().n === 1);
      // second customer cancels
      await page.click('[data-act=next]'); await page.fill('#scan', code); await page.keyboard.press('Enter'); await page.waitForSelector('.basket'); await page.fill('[data-price]', '100');
      await page.click('[data-act=payonline]'); await page.waitForSelector('.paying'); await page.click('[data-act=paycancel]'); await page.waitForTimeout(700);
      ok('cancel frees the unit and returns to the basket', db.prepare('SELECT COUNT(*) n FROM items WHERE hold_payment IS NOT NULL').get().n === 0 && (await page.$('.paying')) === null);
      // reload mid-payment resumes the QR
      await page.waitForSelector('[data-act=payonline]'); await page.click('[data-act=payonline]'); await page.waitForSelector('.paying'); await page.reload(); await page.waitForSelector('.paying', { timeout: 6000 });
      ok('reloading the page resumes a pending payment', true);
      await page.click('[data-act=paycancel]'); await page.waitForTimeout(500);
      // cash path still works and records tender
      await page.fill('#scan', code); await page.keyboard.press('Enter'); await page.waitForSelector('.basket'); await page.click('[data-act=tender][data-v=cash]'); await page.fill('[data-price]', '100'); await page.click('[data-act=confirm]'); await page.waitForSelector('.ticket.done');
      ok('cash sale records tender and tax', db.prepare("SELECT COUNT(*) n FROM items WHERE tender='cash' AND tax=10").get().n === 1);
      await page.goto(base + '/#account'); await page.waitForSelector('#payCard'); await page.waitForTimeout(500);
      ok('Account shows Stripe connected and the tax rate', /Stripe/.test(await page.textContent('#payStatusList')) && (await page.inputValue('#taxRate')) === '10');
      ok('no horizontal scroll', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
      ok('no page errors', errs.length === 0);
      await ctx.close(); db.exec('DELETE FROM items'); db.exec('DELETE FROM payments');
    }
    console.log(`${c} browser checks passed`);
  } catch (e) { console.error(e); process.exitCode = 1; }
  await browser.close(); server.close(); mock.close(); setTimeout(() => process.exit(process.exitCode || 0), 100);
});
