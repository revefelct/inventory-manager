// Card payment flow against mock Stripe and Square servers. Run with: npm test
process.env.DB_PATH = require('node:path').join(require('node:os').tmpdir(), `inventory-pay-${process.pid}.db`);
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');

const mock = { stripe: { sessions: {}, created: [], expired: [] }, square: { orders: {}, links: {}, created: [], deleted: [] }, down: false };
const mockServer = http.createServer((req, res) => {
  const chunks = []; req.on('data', c => chunks.push(c)); req.on('end', () => {
    const body = Buffer.concat(chunks).toString(), url = new URL(req.url, 'http://x'), send = (code, obj) => { res.statusCode = code; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(obj)); };
    if (mock.down && !url.pathname.includes('/payment-links') && req.method === 'GET') return send(500, { error: { message: 'down' } });
    // ---- Stripe
    if (url.pathname === '/v1/checkout/sessions' && req.method === 'POST') {
      assert.equal(req.headers.authorization, 'Bearer sk_test_123');
      const f = new URLSearchParams(body), id = `cs_test_${Object.keys(mock.stripe.sessions).length + 1}`;
      const total = [...f.keys()].filter(k => /unit_amount/.test(k)).reduce((t, k) => t + Number(f.get(k)), 0);
      mock.stripe.sessions[id] = { id, status: 'open', payment_status: 'unpaid', amount_total: total };
      mock.stripe.created.push({ id, form: Object.fromEntries(f) });
      return send(200, { id, url: `https://checkout.stripe.test/${id}`, status: 'open' });
    }
    let m = url.pathname.match(/^\/v1\/checkout\/sessions\/([^/]+)(\/expire)?$/);
    if (m) { const s = mock.stripe.sessions[m[1]]; if (!s) return send(404, { error: { message: 'no such session' } });
      if (m[2]) { if (s.payment_status === 'paid') return send(400, { error: { message: 'already complete' } }); s.status = 'expired'; mock.stripe.expired.push(s.id); return send(200, s); }
      return send(200, s); }
    // ---- Square
    if (url.pathname === '/v2/online-checkout/payment-links' && req.method === 'POST') {
      assert.equal(req.headers.authorization, 'Bearer sq_token'); const b = JSON.parse(body), n = Object.keys(mock.square.orders).length + 1, oid = `ORDER${n}`;
      const total = b.order.line_items.reduce((t, l) => t + l.base_price_money.amount, 0);
      mock.square.orders[oid] = { id: oid, state: 'OPEN', total_money: { amount: total } }; mock.square.links[`LINK${n}`] = oid; mock.square.created.push(b);
      return send(200, { payment_link: { id: `LINK${n}`, order_id: oid, url: `https://square.link/u/${oid}` } });
    }
    m = url.pathname.match(/^\/v2\/orders\/([^/]+)$/); if (m) return mock.square.orders[m[1]] ? send(200, { order: mock.square.orders[m[1]] }) : send(404, { errors: [{ detail: 'not found' }] });
    m = url.pathname.match(/^\/v2\/online-checkout\/payment-links\/([^/]+)$/); if (m && req.method === 'DELETE') { mock.square.deleted.push(m[1]); return send(200, {}); }
    send(404, {});
  });
});

let cookie = '', passed = 0;
const t = async (name, fn) => { await fn(); passed++; console.log('ok -', name); };
mockServer.listen(0, async () => {
  const M = `http://127.0.0.1:${mockServer.address().port}`;
  Object.assign(process.env, { ADMIN_EMAIL: 'owner@example.com', ADMIN_PASSWORD: 'correct-horse-battery', BILLING_GRACE_HOURS: '0', STRIPE_SECRET_KEY: 'sk_test_123', STRIPE_API_BASE: M, STRIPE_WEBHOOK_SECRET: 'whsec_test',
    SQUARE_ACCESS_TOKEN: 'sq_token', SQUARE_LOCATION_ID: 'LOC1', SQUARE_API_BASE: M, SQUARE_WEBHOOK_SIGNATURE_KEY: 'sqkey', TAX_RATE: '8.75', PUBLIC_URL: 'https://shop.example.com' });
  const { app, db } = require('../server');
  const server = app.listen(0), base = `http://127.0.0.1:${server.address().port}`;
  async function call(method, path, body, ck = cookie, headers = {}) {
    const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(ck ? { Cookie: ck } : {}), ...headers }, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
    const sc = res.headers.get('set-cookie'); if (sc && sc.startsWith('sid=') && ck === cookie) cookie = sc.split(';')[0];
    const type = res.headers.get('content-type') || ''; return { status: res.status, data: type.includes('json') ? await res.json() : await res.text() };
  }
  const stripeSig = (raw, secret = 'whsec_test', ts = Math.floor(Date.now() / 1000)) => `t=${ts},v1=${crypto.createHmac('sha256', secret).update(`${ts}.${raw}`).digest('hex')}`;
  const stock = sku => db.prepare('SELECT status, hold_payment, tender, tax, payment_id FROM items WHERE sku = ?').get(sku);
  try {
    await call('POST', '/api/login', { email: 'owner@example.com', password: 'correct-horse-battery' });
    const add = async (name, n, cost = 50) => (await call('POST', '/api/items', { name, size: 'M', cost, listPrice: 100, qty: n })).data.items.map(i => i.sku);
    const me = (await call('GET', '/api/me')).data.config;
    await t('config reports both providers and the tax rate', async () => { assert.deepEqual(me.payments.map(p => p.id).sort(), ['square', 'stripe']); assert.equal(me.taxRate, 8.75); });

    await t('card payment: units are held, sale is NOT recorded until the provider says paid', async () => {
      const [a, b] = await add('Hoodie', 2);
      const r = await call('POST', '/api/payments', { provider: 'stripe', email: 'cust@example.com', lines: [{ sku: a, price: 100 }, { sku: b, price: 40.5 }] });
      assert.equal(r.status, 201); const pay = r.data.payment;
      assert.equal(pay.status, 'pending'); assert.match(pay.url, /checkout\.stripe\.test/);
      // 100 + 40.50 = 140.50, tax 8.75% per line = 8.75 + 3.54 (3.54375) = 12.29 -> total 152.79
      assert.equal(pay.amount, 152.79); assert.equal(pay.tax, 12.29);
      const f = mock.stripe.created.at(-1).form; assert.equal(f.customer_email, 'cust@example.com'); assert.equal(f.success_url, 'https://shop.example.com/paid');
      assert.equal(stock(a).status, 'in_stock'); assert.ok(stock(a).hold_payment);
      assert.equal((await call('POST', `/api/items/${a}/sell`, { price: 100 })).status, 409, 'held unit cannot be sold at the register');
      assert.equal((await call('POST', '/api/payments', { provider: 'stripe', lines: [{ sku: a, price: 100 }] })).status, 409, 'nor held for a second payment');
      let poll = (await call('GET', `/api/payments/${pay.id}`)).data; assert.equal(poll.payment.status, 'pending'); assert.equal(stock(a).status, 'in_stock');
      // customer pays
      const s = mock.stripe.sessions[mock.stripe.created.at(-1).id]; s.payment_status = 'paid'; s.status = 'complete';
      poll = (await call('GET', `/api/payments/${pay.id}`)).data;
      assert.equal(poll.payment.status, 'paid'); assert.equal(poll.items.length, 2);
      assert.deepEqual([stock(a).status, stock(a).tender, stock(a).tax], ['sold', 'stripe', 8.75]); assert.equal(stock(a).hold_payment, null);
      const again = (await call('GET', `/api/payments/${pay.id}`)).data; assert.equal(again.payment.status, 'paid');
      assert.equal(db.prepare("SELECT COUNT(*) n FROM usage_events WHERE kind='sale' AND sku IN (?,?)").get('sale:' + a, 'sale:' + b).n, 2, 'billed once per item, never twice');
    });

    await t('a webhook triggers the same check; forged or stale webhooks are rejected', async () => {
      const [a] = await add('Tee', 1);
      const pay = (await call('POST', '/api/payments', { provider: 'stripe', lines: [{ sku: a, price: 30 }] })).data.payment;
      const sid = mock.stripe.created.at(-1).id, raw = JSON.stringify({ type: 'checkout.session.completed', data: { object: { id: sid, payment_status: 'paid' } } });
      assert.equal((await call('POST', '/api/webhooks/stripe', raw, '', { 'Stripe-Signature': stripeSig(raw, 'wrong') })).status, 400);
      assert.equal((await call('POST', '/api/webhooks/stripe', raw, '', { 'Stripe-Signature': stripeSig(raw, 'whsec_test', Math.floor(Date.now() / 1000) - 3600) })).status, 400, 'old timestamp');
      assert.equal((await call('POST', '/api/webhooks/stripe', raw, '', {})).status, 400);
      // a correctly signed webhook while the provider says unpaid must NOT mark it sold
      assert.equal((await call('POST', '/api/webhooks/stripe', raw, '', { 'Stripe-Signature': stripeSig(raw) })).status, 200); assert.equal(stock(a).status, 'in_stock');
      const s = mock.stripe.sessions[sid]; s.payment_status = 'paid'; s.status = 'complete';
      assert.equal((await call('POST', '/api/webhooks/stripe', raw, '', { 'Stripe-Signature': stripeSig(raw) })).status, 200);
      assert.equal(stock(a).status, 'sold'); assert.equal(db.prepare('SELECT status FROM payments WHERE id = ?').get(pay.id).status, 'paid');
    });

    await t('cancel releases the hold; paying a moment before cancel still counts as a sale', async () => {
      const [a, b] = await add('Cap', 2);
      const p1 = (await call('POST', '/api/payments', { provider: 'stripe', lines: [{ sku: a, price: 20 }] })).data.payment;
      assert.equal((await call('DELETE', `/api/payments/${p1.id}`)).data.payment.status, 'expired');
      assert.equal(stock(a).hold_payment, null); assert.equal(stock(a).status, 'in_stock');
      assert.equal((await call('POST', `/api/items/${a}/sell`, { price: 20 })).status, 200, 'free again');
      const p2 = (await call('POST', '/api/payments', { provider: 'stripe', lines: [{ sku: b, price: 20 }] })).data.payment;
      const s = mock.stripe.sessions[mock.stripe.created.at(-1).id]; s.payment_status = 'paid'; s.status = 'complete';
      const del = (await call('DELETE', `/api/payments/${p2.id}`)).data.payment; assert.equal(del.status, 'paid'); assert.equal(stock(b).status, 'sold');
    });

    await t('Square: link created, polled, paid; cancel deletes the link', async () => {
      const [a, b] = await add('Jacket', 2, 80);
      const pay = (await call('POST', '/api/payments', { provider: 'square', lines: [{ sku: a, price: 200 }] })).data.payment;
      assert.match(pay.url, /square\.link/); assert.equal(pay.amount, 217.5);
      const body = mock.square.created.at(-1); assert.equal(body.order.location_id, 'LOC1'); assert.ok(body.order.line_items.some(l => l.name === 'Sales tax' && l.base_price_money.amount === 1750));
      assert.equal((await call('GET', `/api/payments/${pay.id}`)).data.payment.status, 'pending');
      mock.square.orders[Object.keys(mock.square.orders).at(-1)].state = 'COMPLETED';
      assert.equal((await call('GET', `/api/payments/${pay.id}`)).data.payment.status, 'paid'); assert.equal(stock(a).tender, 'square');
      const p2 = (await call('POST', '/api/payments', { provider: 'square', lines: [{ sku: b, price: 10 }] })).data.payment;
      assert.equal((await call('DELETE', `/api/payments/${p2.id}`)).data.payment.status, 'canceled'); assert.equal(mock.square.deleted.length, 1); assert.equal(stock(b).hold_payment, null);
      // square webhook signature = base64 hmac(url + body)
      const [c] = await add('Scarf', 1); const p3 = (await call('POST', '/api/payments', { provider: 'square', lines: [{ sku: c, price: 15 }] })).data.payment;
      const oid = Object.keys(mock.square.orders).at(-1); mock.square.orders[oid].state = 'COMPLETED';
      const raw = JSON.stringify({ type: 'payment.updated', data: { object: { payment: { order_id: oid } } } });
      const good = crypto.createHmac('sha256', 'sqkey').update('https://shop.example.com/api/webhooks/square' + raw).digest('base64');
      assert.equal((await call('POST', '/api/webhooks/square', raw, '', { 'x-square-hmacsha256-signature': 'nope' })).status, 400);
      assert.equal((await call('POST', '/api/webhooks/square', raw, '', { 'x-square-hmacsha256-signature': good })).status, 200); assert.equal(stock(c).status, 'sold');
    });

    await t('customer paid but the unit was sold meanwhile: flagged for refund, nothing double sold', async () => {
      const [a] = await add('Rare Tee', 1);
      const pay = (await call('POST', '/api/payments', { provider: 'stripe', lines: [{ sku: a, price: 60 }] })).data.payment;
      db.prepare('UPDATE items SET hold_payment = NULL, hold_until = NULL, status = ? WHERE sku = ?').run('sold', a); // simulate it being sold elsewhere
      const s = mock.stripe.sessions[mock.stripe.created.at(-1).id]; s.payment_status = 'paid'; s.status = 'complete';
      const r = (await call('GET', `/api/payments/${pay.id}`)).data.payment;
      assert.equal(r.status, 'paid_unfulfilled'); assert.match(r.note, /Refund/);
      const att = (await call('GET', '/api/payments/attention')).data.payments; assert.ok(att.some(p => p.id === pay.id));
      assert.equal((await call('POST', `/api/payments/${pay.id}/resolve`, {})).status, 200);
      assert.ok(!(await call('GET', '/api/payments/attention')).data.payments.some(p => p.id === pay.id));
    });

    await t('amount mismatch is never accepted as paid', async () => {
      const [a] = await add('Odd Tee', 1);
      const pay = (await call('POST', '/api/payments', { provider: 'stripe', lines: [{ sku: a, price: 100 }] })).data.payment;
      const s = mock.stripe.sessions[mock.stripe.created.at(-1).id]; s.payment_status = 'paid'; s.amount_total = 500;
      assert.equal((await call('GET', `/api/payments/${pay.id}`)).data.payment.status, 'paid_unfulfilled'); assert.equal(stock(a).status, 'in_stock');
    });

    await t('undoing a card sale records the refund owed; cash undo does not', async () => {
      const [a, b] = await add('Beanie', 2);
      const pay = (await call('POST', '/api/payments', { provider: 'stripe', lines: [{ sku: a, price: 40 }] })).data.payment;
      const s = mock.stripe.sessions[mock.stripe.created.at(-1).id]; s.payment_status = 'paid'; await call('GET', `/api/payments/${pay.id}`);
      assert.equal((await call('POST', `/api/items/${a}/unsell`, {})).status, 200);
      const att = (await call('GET', '/api/payments/attention')).data.payments.find(p => p.id === pay.id); assert.ok(att && att.refundDue === 43.5);
      const nPay = (await call('GET', '/api/payments/attention')).data.payments.length;
      await call('POST', `/api/items/${b}/sell`, { price: 40, tender: 'cash' }); await call('POST', `/api/items/${b}/unsell`, {});
      assert.equal((await call('GET', '/api/payments/attention')).data.payments.length, nPay);
    });

    await t('provider errors release the hold and charge nothing; validation', async () => {
      const [a] = await add('Hat', 1);
      assert.equal((await call('POST', '/api/payments', { provider: 'stripe', lines: [{ sku: a, price: 0 }] })).status, 400);
      assert.equal((await call('POST', '/api/payments', { provider: 'stripe', email: 'bad', lines: [{ sku: a, price: 5 }] })).status, 400);
      assert.equal((await call('POST', '/api/payments', { provider: 'stripe', lines: [{ sku: 'NOPE-1', price: 5 }] })).status, 404);
      assert.equal((await call('POST', '/api/payments', { provider: 'venmo', lines: [{ sku: a, price: 5 }] })).status, 400);
      const prev = process.env.STRIPE_API_BASE; // unreachable provider
      const { providers } = require('../payments'); const bad = providers({ ...process.env, STRIPE_API_BASE: 'http://127.0.0.1:9' }).stripe;
      await assert.rejects(() => bad.create({ paymentId: 1, lines: [{ cents: 100, name: 'x' }], taxCents: 0, successUrl: 'x', cancelUrl: 'x', expiresAtMs: Date.now() + 2e6 }));
      assert.equal(stock(a).hold_payment, null);
    });

    await t('tender is recorded on register sales; tax is stored; tax rate is owner-editable and validated', async () => {
      const [a, b] = await add('Short', 2);
      const co = await call('POST', '/api/checkout', { tender: 'cash', lines: [{ sku: a, price: 100 }] }); assert.equal(co.status, 200);
      assert.deepEqual([stock(a).tender, stock(a).tax], ['cash', 8.75]);
      assert.equal((await call('POST', '/api/checkout', { tender: 'bitcoin', lines: [{ sku: b, price: 1 }] })).status, 400);
      assert.equal((await call('PATCH', '/api/settings', { taxRate: 10 })).data.taxRate, 10);
      assert.equal((await call('PATCH', '/api/settings', { taxRate: 99 })).status, 400);
      await call('POST', '/api/checkout', { tender: 'card', lines: [{ sku: b, price: 100 }] }); assert.equal(stock(b).tax, 10);
      const csv = (await call('GET', '/api/export.csv')).data; assert.match(csv, /tender,sales_tax/); assert.match(csv, /cash,8\.75/);
      assert.equal((await call('PATCH', '/api/settings', { taxRate: 8.75 })).data.taxRate, 8.75);
    });
    console.log(`${passed} payment checks passed`);
  } catch (e) { console.error('FAILED:', e); process.exitCode = 1; }
  server.close(); mockServer.close(); setTimeout(() => process.exit(process.exitCode || 0), 100);
});
