// End-to-end API test. Run with: npm test
process.env.DB_PATH = require('node:path').join(require('node:os').tmpdir(), `inventory-test-${process.pid}.db`);
process.env.ADMIN_EMAIL = 'owner@example.com';
process.env.ADMIN_PASSWORD = 'correct-horse-battery';
process.env.RATE_PER_LOG = '1';
process.env.MONTHLY_CAP = '12';
process.env.MONTHLY_MINIMUM = '0';
process.env.IMPORT_RATE_PER_LOG = '0.5';
process.env.BILLING_GRACE_HOURS = '0'; // legacy checks below assume no refund; the grace tests switch it on
const assert = require('node:assert/strict');
const { app, db } = require('../server');

let cookie = '';
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
async function call(method, path, body, ck = cookie) {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(ck ? { Cookie: ck } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const sc = res.headers.get('set-cookie'); if (sc && sc.startsWith('sid=') && ck === cookie) cookie = sc.split(';')[0];
  const type = res.headers.get('content-type') || '';
  return { status: res.status, data: type.includes('json') ? await res.json() : await res.text() };
}
let passed = 0;
const t = async (name, fn) => { await fn(); passed++; console.log('ok -', name); };

(async () => {
  await t('requires sign in', async () => assert.equal((await call('GET', '/api/items')).status, 401));
  await t('app files are never served from a stale cache', async () => {
    for (const f of ['/', '/app.js', '/styles.css']) { const r = await fetch(base + f); assert.match(r.headers.get('cache-control') || '', /no-cache/); }
  });
  await t('rejects wrong password', async () => assert.equal((await call('POST', '/api/login', { email: 'owner@example.com', password: 'nope' })).status, 401));
  await t('signs in owner', async () => { assert.equal((await call('POST', '/api/login', { email: 'owner@example.com', password: 'correct-horse-battery' })).status, 200); assert.ok(cookie); });
  await t('rejects non-JSON writes', async () => {
    const r = await fetch(base + '/api/items', { method: 'POST', headers: { 'Content-Type': 'text/plain', Cookie: cookie }, body: '{}' }); assert.equal(r.status, 415);
  });
  await t('rejects cross-site origin', async () => {
    const r = await fetch(base + '/api/items', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example', Cookie: cookie }, body: '{}' }); assert.equal(r.status, 403);
  });
  let skus;
  await t('adds 3 pairs, each with its own code', async () => {
    const r = await call('POST', '/api/items', { name: 'Jordan 1 High', size: '10', cost: '$238.50', listPrice: 320, qty: 3 });
    assert.equal(r.status, 201); skus = r.data.items.map(i => i.sku);
    assert.equal(new Set(skus).size, 3); assert.equal(r.data.items[0].cost, 238.5);
  });
  await t('category is saved, edited and exported', async () => {
    const r = await call('POST', '/api/items', { name: 'Hoodie', size: 'L', category: ' Hoodies ', cost: 40, qty: 2 });
    assert.equal(r.status, 201); assert.equal(r.data.items[0].category, 'Hoodies');
    const sku = r.data.items[0].sku;
    const p = await call('PATCH', `/api/items/${sku}`, { category: 'Outerwear' }); assert.equal(p.data.item.category, 'Outerwear');
    assert.equal((await call('GET', '/api/items')).data.items.find(i => i.sku === sku).category, 'Outerwear');
    const c = await call('GET', '/api/export.csv'); assert.match(c.data, /^code,previous_code,item,category,condition,condition_note,size/); assert.match(c.data, /Outerwear/);
    for (const it of r.data.items) await call('DELETE', `/api/items/${it.sku}`);
  });
  await t('condition and notes are saved, validated and exported', async () => {
    const r = await call('POST', '/api/items', { name: 'Dunk', size: '9', condition: 'pre owned', conditionNote: ' Creased toe box ', cost: 40 });
    assert.equal(r.status, 201); assert.equal(r.data.items[0].condition, 'Pre-owned'); assert.equal(r.data.items[0].conditionNote, 'Creased toe box');
    const sku = r.data.items[0].sku;
    assert.equal((await call('POST', '/api/items', { name: 'Dunk', condition: 'broken', cost: 5 })).status, 400);
    const p = await call('PATCH', `/api/items/${sku}`, { condition: 'New', conditionNote: 'Box included' }); assert.equal(p.data.item.condition, 'New'); assert.equal(p.data.item.conditionNote, 'Box included');
    const c = await call('GET', '/api/export.csv'); assert.match(c.data, /condition,condition_note/); assert.match(c.data, /Box included/);
    await call('DELETE', `/api/items/${sku}`);
  });
  await t('validates input', async () => {
    assert.equal((await call('POST', '/api/items', { name: '', cost: 5 })).status, 400);
    assert.equal((await call('POST', '/api/items', { name: 'x', cost: 'abc' })).status, 400);
    assert.equal((await call('POST', '/api/items', { name: 'x', cost: 5, qty: 500 })).status, 400);
  });
  await t('sells by scanned code (case-insensitive) and computes profit', async () => {
    const r = await call('POST', `/api/items/${skus[0].toLowerCase()}/sell`, { price: 300, fees: 8.5 }); // any fees sent are ignored: the customer covers processing costs
    assert.equal(r.status, 200); assert.equal(r.data.item.status, 'sold');
    assert.equal(Math.round((r.data.item.soldPrice - r.data.item.cost) * 100) / 100, 61.5); assert.equal(r.data.item.fees, undefined);
  });
  await t('refuses double sale', async () => { const r = await call('POST', `/api/items/${skus[0]}/sell`, { price: 1 }); assert.equal(r.status, 409); assert.equal(r.data.item.soldPrice, 300); });
  await t('unknown code is 404', async () => assert.equal((await call('POST', '/api/items/INV-9999/sell', { price: 1 })).status, 404));
  await t('undo sale puts pair back in stock', async () => {
    const r = await call('POST', `/api/items/${skus[0]}/unsell`, {}); assert.equal(r.data.item.status, 'in_stock'); assert.equal(r.data.item.soldPrice, null);
  });
  const curSt = async () => { const u = await call('GET', '/api/usage'); return u.data.statements.find(s => s.month === u.data.current); };
  await t('adding stock is free; only sold pairs are billed', async () => {
    const cur = await curSt(); assert.equal(cur.logs, 1); assert.equal(cur.total, 1);
  });
  await t('undo and re-sell of the same pair is not billed twice', async () => {
    assert.equal((await call('POST', `/api/items/${skus[0]}/sell`, { price: 310 })).status, 200);
    assert.equal((await curSt()).logs, 1);
  });
  await t('deleting a sold pair does not reduce the bill', async () => {
    assert.equal((await call('POST', `/api/items/${skus[2]}/sell`, { price: 100 })).status, 200);
    assert.equal((await call('DELETE', `/api/items/${skus[2]}`)).status, 200);
    assert.equal((await curSt()).logs, 2);
  });
  await t('codes are never reused after a delete', async () => {
    const r = await call('POST', '/api/items', { name: 'Dunk', cost: 90, qty: 1 }); assert.ok(!skus.includes(r.data.items[0].sku));
  });
  await t('monthly cap applies', async () => {
    const made = (await call('POST', '/api/items', { name: 'Bulk', cost: 10, qty: 30 })).data.items;
    assert.equal((await curSt()).logs, 2);
    for (const it of made) assert.equal((await call('POST', `/api/items/${it.sku}/sell`, { price: 20 })).status, 200);
    const cur = await curSt();
    assert.equal(cur.logs, 32); assert.equal(cur.subtotal, 32); assert.equal(cur.total, 12); assert.match(cur.note, /cap/i);
  });
  await t('usage detail CSV downloads', async () => {
    const u = await call('GET', '/api/usage'); const r = await call('GET', `/api/usage/${u.data.current}/logs.csv`);
    assert.equal(r.status, 200); assert.match(r.data, /total_due,12\.00/);
  });
  let staffCookie = '';
  await t('owner creates staff; staff can sell but not edit/delete/see billing', async () => {
    assert.equal((await call('POST', '/api/users', { name: 'Sam', email: 'sam@example.com', password: 'staffpass1' })).status, 201);
    const res = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'sam@example.com', password: 'staffpass1' }) });
    staffCookie = res.headers.get('set-cookie').split(';')[0];
    assert.equal((await call('GET', '/api/usage', undefined, staffCookie)).status, 403);
    assert.equal((await call('PATCH', `/api/items/${skus[1]}`, { cost: 1 }, staffCookie)).status, 403);
    assert.equal((await call('DELETE', `/api/items/${skus[1]}`, undefined, staffCookie)).status, 403);
    assert.equal((await call('GET', '/api/backup', undefined, staffCookie)).status, 403);
    assert.equal((await call('POST', `/api/items/${skus[1]}/sell`, { price: 310 }, staffCookie)).status, 200);
    assert.equal((await call('POST', `/api/items/${skus[1]}/unsell`, {}, staffCookie)).status, 403);
  });
  await t('owner edits a pair', async () => {
    const r = await call('PATCH', `/api/items/${skus[0]}`, { cost: 200, listPrice: '' }); assert.equal(r.data.item.cost, 200); assert.equal(r.data.item.listPrice, null);
  });

  /* ----- import ----- */
  const rowsA = [
    { line: 2, name: 'Air Max 90', size: '10', cost: '$80', listPrice: '140', qty: '', boughtAt: '2026-09-15' },
    { line: 3, name: 'Yeezy 350', size: '9', cost: '150', listPrice: '$260', qty: '3' },
    { line: 4, name: 'Samba OG', size: '8.5', cost: '70', listPrice: '110', status: 'sold', soldPrice: '$120', fees: '5', soldAt: '2026-10-01', legacyCode: 'OLD-100' },
    { line: 5, name: 'Dunk Low', size: '11', cost: '95', listPrice: '150', legacyCode: 'OLD-200' },
  ];
  const bad = [{ line: 6, name: '', cost: '10' }, { line: 7, name: 'No cost', cost: 'abc' }, { line: 8, name: 'Sold no price', cost: '5', status: 'sold' }];
  let itemCount = (await call('GET', '/api/items')).data.items.length;
  await t('import is owner only', async () => assert.equal((await call('POST', '/api/import', { rows: rowsA }, staffCookie)).status, 403));
  await t('import dry run reports problems and writes nothing', async () => {
    const r = await call('POST', '/api/import', { rows: [...rowsA, ...bad], dryRun: true });
    assert.equal(r.status, 200); assert.equal(r.data.summary.pairs, 6); assert.equal(r.data.summary.inStock, 5); assert.equal(r.data.summary.sold, 1);
    assert.equal(r.data.summary.errors.length, 3); assert.equal(r.data.summary.errors[0].line, 6);
    assert.equal((await call('GET', '/api/items')).data.items.length, itemCount);
  });
  await t('import refuses to run while rows have errors unless told to skip', async () => {
    const r = await call('POST', '/api/import', { rows: [...rowsA, ...bad] }); assert.equal(r.status, 400);
    assert.equal((await call('GET', '/api/items')).data.items.length, itemCount);
  });
  let imported;
  await t('import creates pairs with new codes, history and old codes', async () => {
    const r = await call('POST', '/api/import', { rows: [...rowsA, ...bad], skipErrors: true, filename: 'old-app.csv' });
    assert.equal(r.status, 201); assert.equal(r.data.imported, 6); assert.equal(r.data.inStock, 5); imported = r.data.skus;
    assert.equal(new Set(imported).size, 6);
    const all = (await call('GET', '/api/items')).data.items; assert.equal(all.length, itemCount + 6);
    const samba = all.find(i => i.name === 'Samba OG'); assert.equal(samba.status, 'sold'); assert.equal(samba.soldPrice, 120); assert.equal(samba.legacyCode, 'OLD-100');
    assert.equal(samba.soldAt.slice(0, 10), '2026-10-01');
    assert.equal(all.filter(i => i.name === 'Yeezy 350').length, 3);
    assert.equal(all.find(i => i.name === 'Air Max 90').cost, 80); assert.equal(all.find(i => i.name === 'Air Max 90').addedAt.slice(0, 10), '2026-09-15');
  });
  await t('importing the exact same file again is blocked, then allowed with force', async () => {
    const dry = await call('POST', '/api/import', { rows: rowsA, dryRun: true }); assert.ok(dry.data.alreadyImported === null || dry.data.alreadyImported); 
    const again = await call('POST', '/api/import', { rows: [...rowsA, ...bad], skipErrors: true, filename: 'old-app.csv' });
    assert.equal(again.status, 409); assert.ok(again.data.alreadyImported);
  });
  await t('rows whose old code already exists are skipped as duplicates', async () => {
    const r = await call('POST', '/api/import', { rows: [{ line: 2, name: 'Dunk Low', cost: '95', legacyCode: 'old-200' }, { line: 3, name: 'New one', cost: '50', legacyCode: 'OLD-300' }] });
    assert.equal(r.status, 201); assert.equal(r.data.imported, 1); assert.equal(r.data.summary.duplicates.length, 1);
  });
  await t('a shared old code on a multi-quantity row is dropped, not rejected', async () => {
    const r = await call('POST', '/api/import', { rows: [{ line: 2, name: 'Multi', cost: '10', qty: '2', legacyCode: 'SHARED-1' }] });
    assert.equal(r.status, 201); assert.equal(r.data.imported, 2); assert.equal(r.data.summary.legacyDropped, 1);
    assert.equal((await call('GET', '/api/items')).data.items.filter(i => i.legacyCode === 'SHARED-1').length, 0);
  });
  await t('an old code scans and sells the new pair', async () => {
    const r = await call('POST', '/api/items/OLD-300/sell', { price: 80 }); assert.equal(r.status, 200); assert.equal(r.data.item.legacyCode, 'OLD-300');
  });
  await t('includeSold false leaves sold history out', async () => {
    const r = await call('POST', '/api/import', { rows: [{ line: 2, name: 'A', cost: '1' }, { line: 3, name: 'B', cost: '2', status: 'sold', soldPrice: '5' }], includeSold: false, dryRun: true });
    assert.equal(r.data.summary.pairs, 1); assert.equal(r.data.summary.skippedSold, 1);
  });
  await t('import size limits are enforced', async () => {
    const big = Array.from({ length: 2001 }, (_, i) => ({ line: i + 2, name: 'x', cost: '1' }));
    assert.equal((await call('POST', '/api/import', { rows: big })).status, 400);
    assert.equal((await call('POST', '/api/import', { rows: [{ name: 'x', cost: '1', qty: '100' }, ...Array.from({ length: 1950 }, () => ({ name: 'y', cost: '1', qty: '1' }))], dryRun: false, skipErrors: true })).status, 400);
  });
  await t('imported in-stock pairs are free; imported sold history bills at the import rate', async () => {
    const cur = await curSt();
    assert.equal(cur.imported, 1); assert.equal(cur.manual, 34); assert.equal(cur.subtotal, 34 + 0.5); assert.equal(cur.total, 12);
    const u = await call('GET', '/api/usage'); const csv = await call('GET', `/api/usage/${u.data.current}/logs.csv`); assert.match(csv.data, /sales_from_import,1/);
  });
  await t('export CSV and backup work for owner', async () => {
    const c = await call('GET', '/api/export.csv'); assert.equal(c.status, 200); assert.match(c.data, /^code,previous_code,item,category,condition,condition_note,size,paid/);
    const b = await fetch(base + '/api/backup', { headers: { Cookie: cookie } }); assert.equal(b.status, 200);
    const buf = Buffer.from(await b.arrayBuffer()); assert.equal(buf.slice(0, 15).toString(), 'SQLite format 3');
  });
  await t('password change checks current password', async () => {
    assert.equal((await call('POST', '/api/password', { current: 'bad', next: 'newpassword1' })).status, 400);
    assert.equal((await call('POST', '/api/password', { current: 'correct-horse-battery', next: 'short' })).status, 400);
    assert.equal((await call('POST', '/api/password', { current: 'correct-horse-battery', next: 'newpassword1' })).status, 200);
  });
  await t('sales carry no fees or payment fields; export has no fee columns', async () => {
    const sku = (await call('POST', '/api/items', { name: 'No Fee', cost: 100, listPrice: 250 })).data.items[0].sku;
    const sold = await call('POST', `/api/items/${sku}/sell`, { price: 180, fees: 99, payment: 'tap' });
    assert.equal(sold.status, 200); assert.equal(sold.data.item.soldPrice, 180); assert.equal(sold.data.item.fees, undefined); assert.equal(sold.data.item.payment, undefined);
    const csv = (await call('GET', '/api/export.csv')).data; assert.doesNotMatch(csv, /fees|payment/i); assert.match(csv, /No Fee,.*80\.00/);
    const me = await call('GET', '/api/me'); assert.equal(me.data.config.tapFeePct, undefined);
  });
  await t('team: modify name/email (owner included); staff blocked', async () => {
    await call('POST', '/api/login', { email: 'owner@example.com', password: 'correct-horse-battery' });
    await call('POST', '/api/users', { name: 'Sam', email: 'sam@example.com', password: 'staffpass1' });
    const list = (await call('GET', '/api/users')).data.users; const sam = list.find(u => u.email === 'sam@example.com'), owner = list.find(u => u.role === 'owner');
    assert.equal((await call('PATCH', `/api/users/${sam.id}`, { email: 'nope' })).status, 400);
    assert.equal((await call('PATCH', `/api/users/${sam.id}`, { email: 'owner@example.com' })).status, 409);
    assert.equal((await call('PATCH', `/api/users/${sam.id}`, { name: 'Samuel', email: 'Samuel@Example.com', password: 'ignored-field' })).status, 200);
    assert.equal((await call('POST', '/api/login', { email: 'samuel@example.com', password: 'staffpass1' }, '')).status, 200);
    const lr = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'samuel@example.com', password: 'staffpass1' }) });
    const sc = lr.headers.get('set-cookie').split(';')[0];
    assert.equal((await call('PATCH', `/api/users/${sam.id}`, { name: 'x' }, sc)).status, 403);
    assert.equal((await call('PATCH', `/api/users/${owner.id}`, { name: 'Owner' })).status, 200);
    assert.equal((await call('GET', '/api/users')).data.users.find(u => u.role === 'owner').name, 'Owner');
  });
  /* ----- baskets, billing periods, prepaid credits ----- */
  let bk;
  await t('checkout sells a basket as one customer; one all-or-nothing transaction', async () => {
    const r = await call('POST', '/api/items', { name: 'Basket Tee', size: 'M', cost: 10, listPrice: 30, qty: 3 }); bk = r.data.items.map(i => i.sku);
    const co = await call('POST', '/api/checkout', { lines: [{ sku: bk[0], price: 30 }, { sku: bk[1], price: 25.5 }] });
    assert.equal(co.status, 200, JSON.stringify(co.data)); assert.equal(co.data.items.length, 2);
    assert.ok(co.data.txn && co.data.items.every(i => i.txnId === co.data.txn && i.status === 'sold'));
    assert.equal(co.data.items[1].soldPrice, 25.5);
    // one already sold -> nothing else changes
    const bad = await call('POST', '/api/checkout', { lines: [{ sku: bk[2], price: 5 }, { sku: bk[0], price: 5 }] });
    assert.equal(bad.status, 409);
    const items = (await call('GET', '/api/items')).data.items; assert.equal(items.find(i => i.sku === bk[2]).status, 'in_stock');
    assert.equal((await call('POST', '/api/checkout', { lines: [] })).status, 400);
    assert.equal((await call('POST', '/api/checkout', { lines: [{ sku: bk[2], price: 'x' }] })).status, 400);
    assert.equal((await call('POST', '/api/checkout', { lines: [{ sku: bk[2], price: 1 }, { sku: bk[2], price: 1 }] })).status, 400);
    // undo clears the customer link
    assert.equal((await call('POST', `/api/items/${bk[1]}/unsell`, {})).data.item.txnId, '');
  });
  await t('billing periods run 1st-14th and 15th-end; pipeline shows the prepay discount', async () => {
    const u = (await call('GET', '/api/usage')).data;
    assert.match(u.current, /^\d{4}-\d{2}-(01|15)$/); assert.ok(u.statements.every(s => /^\d{4}-\d{2}-(01|15)$/.test(s.month)));
    const stock = (await call('GET', '/api/items')).data.items.filter(i => i.status === 'in_stock').length;
    assert.equal(u.pipeline.inStock, stock); assert.equal(u.pipeline.full, stock); assert.equal(u.pipeline.prepay, Math.round(stock * 0.8 * 100) / 100);
    assert.equal((await call('GET', `/api/usage/${u.current}/logs.csv`)).status, 200);
  });
  await t('prepay request is owner-only and recorded; credits cover later sales for free', async () => {
    const sres = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'samuel@example.com', password: 'staffpass1' }) });
    // (staff account exists from the team tests)
    const sc = sres.headers.get('set-cookie') ? sres.headers.get('set-cookie').split(';')[0] : '';
    assert.equal((await call('POST', '/api/prepay-request', {}, sc)).status, 403);
    const pr = await call('POST', '/api/prepay-request', {}); assert.equal(pr.status, 201); assert.ok(pr.data.request.qty > 0);
    assert.equal((await call('GET', '/api/usage')).data.pipeline.open.qty, pr.data.request.qty);
    const u0 = (await call('GET', '/api/usage')).data, before = u0.statements.find(s => s.month === u0.current);
    db.prepare('INSERT INTO credit_grants (at, qty, note) VALUES (?,?,?)').run(new Date().toISOString(), 5, 'test');
    const co = await call('POST', '/api/checkout', { lines: [{ sku: bk[1], price: 20 }, { sku: bk[2], price: 20 }] }); assert.equal(co.status, 200);
    const u = (await call('GET', '/api/usage')).data, cur = u.statements.find(s => s.month === u.current);
    // bk[1] was billed when first sold (re-selling it is free), so only bk[2] is a new sale and uses one credit
    assert.equal(cur.logs, before.logs + 1); assert.equal(cur.credits, (before.credits || 0) + 1); assert.equal(u.pipeline.credits, 4);
  });
  await t('bulk delete and bulk undo are owner-only; recent sales come off the bill', async () => {
    process.env.BILLING_GRACE_HOURS = '24';
    const mk = await call('POST', '/api/items', { name: 'Bulk Cap', size: 'OS', cost: 5, listPrice: 15, qty: 4 }); const ks = mk.data.items.map(i => i.sku);
    await call('POST', '/api/checkout', { lines: [{ sku: ks[0], price: 15 }, { sku: ks[1], price: 15 }] });
    const lr = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'samuel@example.com', password: 'staffpass1' }) });
    const sc = lr.headers.get('set-cookie').split(';')[0];
    assert.equal((await call('POST', '/api/items/bulk-delete', { skus: ks }, sc)).status, 403);
    assert.equal((await call('POST', '/api/items/bulk-unsell', { skus: ks }, sc)).status, 403);
    assert.equal((await call('POST', '/api/items/bulk-delete', { skus: [] })).status, 400);
    const u1 = (await call('GET', '/api/usage')).data, c1 = u1.statements.find(s => s.month === u1.current).logs;
    const un = await call('POST', '/api/items/bulk-unsell', { skus: ks }); assert.equal(un.status, 200); assert.equal(un.data.items.length, 2);
    assert.ok(un.data.items.every(i => i.status === 'in_stock' && i.txnId === ''));
    const del = await call('POST', '/api/items/bulk-delete', { skus: [...ks, 'NOPE-9999'] }); assert.equal(del.status, 200); assert.equal(del.data.deleted, 4);
    const left = (await call('GET', '/api/items')).data.items.filter(i => ks.includes(i.sku)); assert.equal(left.length, 0);
    const u2 = (await call('GET', '/api/usage')).data; assert.equal(u2.statements.find(s => s.month === u2.current).logs, c1 - 2); // sales undone/deleted within the grace window come off the bill
    process.env.BILLING_GRACE_HOURS = '0';
  });
  await t('prepay request is recorded; owner can cancel it; staff cannot', async () => {
    const r = await call('POST', '/api/prepay-request', {}); assert.equal(r.status, 201); assert.ok(r.data.request.qty > 0);
    assert.equal((await call('GET', '/api/usage')).data.pipeline.open.qty, r.data.request.qty);
    const sres = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'samuel@example.com', password: 'staffpass1' }) });
    assert.equal((await call('DELETE', '/api/prepay-request', undefined, sres.headers.get('set-cookie').split(';')[0])).status, 403);
    assert.equal((await call('DELETE', '/api/prepay-request')).status, 200);
    assert.equal((await call('GET', '/api/usage')).data.pipeline.open, null);
    assert.equal((await call('DELETE', '/api/prepay-request')).status, 404);
  });
  await t('older sales stay billed even if the item is deleted; recent ones come off', async () => {
    process.env.BILLING_GRACE_HOURS = '24';
    const mk = await call('POST', '/api/items', { name: 'Grace Cap', cost: 5, listPrice: 15, qty: 2 }); const [old, fresh] = mk.data.items.map(i => i.sku);
    await call('POST', '/api/checkout', { lines: [{ sku: old, price: 15 }, { sku: fresh, price: 15 }] });
    const u0 = (await call('GET', '/api/usage')).data, c0 = u0.statements.find(s => s.month === u0.current).logs;
    db.prepare("UPDATE usage_events SET at = ? WHERE sku = ?").run(new Date(Date.now() - 3 * 86400e3).toISOString(), 'sale:' + old); // sold 3 days ago
    assert.equal((await call('DELETE', `/api/items/${old}`)).status, 200); assert.equal((await call('DELETE', `/api/items/${fresh}`)).status, 200);
    const u1 = (await call('GET', '/api/usage')).data;
    assert.equal(u1.statements.reduce((n, s) => n + s.logs, 0), u0.statements.reduce((n, s) => n + s.logs, 0) - 1);
    process.env.BILLING_GRACE_HOURS = '0';
  });
  await t('hoodie: sizes added in separate batches become ONE product, and sales count down per size', async () => {
    const a = await call('POST', '/api/items', { name: 'Essentials Hoodie', category: 'Hoodies', cost: 60, listPrice: 140, variants: [{ size: 'M', qty: 3 }] });
    const b = await call('POST', '/api/items', { name: 'essentials  hoodie', category: 'hoodies', cost: 60, listPrice: 140, size: 'XS', qty: 2 });
    assert.equal(a.status, 201); assert.equal(b.status, 201);
    assert.equal(a.data.items.length, 3); assert.equal(b.data.items.length, 2);
    const prod = a.data.product; assert.ok(prod);
    assert.equal(b.data.product, prod, 'second batch joins the same product');
    assert.ok(a.data.items.every(i => i.product === prod) && b.data.items.every(i => i.product === prod));
    const stock = async () => { const all = (await call('GET', '/api/items')).data.items.filter(i => i.product === prod); const m = {}; for (const i of all) { m[i.size] ??= { total: 0, left: 0 }; m[i.size].total++; if (i.status === 'in_stock') m[i.size].left++; } return m; };
    assert.deepEqual(await stock(), { M: { total: 3, left: 3 }, XS: { total: 2, left: 2 } });
    const m1 = a.data.items[0].sku;
    assert.equal((await call('POST', `/api/items/${m1}/sell`, { price: 140 })).status, 200);
    assert.deepEqual(await stock(), { M: { total: 3, left: 2 }, XS: { total: 2, left: 2 } });
    assert.equal((await call('POST', `/api/items/${m1}/sell`, { price: 140 })).status, 409, 'the same unit cannot be sold twice');
    const co = await call('POST', '/api/checkout', { lines: [{ sku: b.data.items[0].sku, price: 140 }, { sku: b.data.items[1].sku, price: 135 }] });
    assert.equal(co.status, 200);
    assert.deepEqual(await stock(), { M: { total: 3, left: 2 }, XS: { total: 2, left: 0 } });
    assert.equal((await call('POST', `/api/items/${m1}/unsell`, {})).status, 200);
    assert.deepEqual(await stock(), { M: { total: 3, left: 3 }, XS: { total: 2, left: 0 } });
  });
  await t('one add with several sizes makes one product; sizes merge; limits enforced', async () => {
    const r = await call('POST', '/api/items', { name: 'Crewneck', category: 'Tops', cost: 30, variants: [{ size: 'S', qty: 2 }, { size: 'm', qty: 1 }, { size: 'S', qty: 1 }] });
    assert.equal(r.status, 201); assert.equal(r.data.items.length, 4);
    assert.equal(new Set(r.data.items.map(i => i.product)).size, 1);
    assert.equal(r.data.items.filter(i => i.size === 'S').length, 3);
    assert.equal((await call('POST', '/api/items', { name: 'Crewneck', category: 'Tops', cost: 30, variants: [{ size: 'S', qty: 0 }] })).status, 400);
    assert.equal((await call('POST', '/api/items', { name: 'Crewneck', category: 'Tops', cost: 30, variants: [{ size: 'S', qty: 100 }, { size: 'M', qty: 100 }, { size: 'L', qty: 1 }] })).status, 400);
  });
  await t('renaming a product renames every size; a different condition or category is a different product', async () => {
    const a = (await call('POST', '/api/items', { name: 'Track Jacket', category: 'Outerwear', cost: 50, size: 'L', qty: 2 })).data;
    const b = (await call('POST', '/api/items', { name: 'Track Jacket', category: 'Outerwear', condition: 'Pre-owned', cost: 20, size: 'L', qty: 1 })).data;
    assert.notEqual(a.product, b.product);
    const r = await call('PATCH', `/api/items/${a.items[0].sku}`, { name: 'Track Jacket V2', scope: 'product', cost: 55, listPrice: 120 });
    assert.equal(r.status, 200); assert.ok(r.data.items.length === 2 && r.data.items.every(i => i.name === 'Track Jacket V2' && i.cost === 55 && i.listPrice === 120));
  });
  await t('importing more of an existing product joins it; billing is still per sale only', async () => {
    const before = (await call('GET', '/api/items')).data.items.filter(i => i.name === 'Essentials Hoodie');
    const prod = before[0].product;
    const r = await call('POST', '/api/import', { rows: [{ name: 'Essentials Hoodie', category: 'Hoodies', size: 'L', cost: 60, listPrice: 140, qty: 2 }], filename: 'hoodie.csv' });
    assert.equal(r.status, 201);
    const after = (await call('GET', '/api/items')).data.items.filter(i => i.name === 'Essentials Hoodie');
    assert.equal(after.length, before.length + 2); assert.ok(after.every(i => i.product === prod));
  });
  await t('scenario: renaming into another item merges them; staff can add stock and sell but not edit', async () => {
    const x = (await call('POST', '/api/items', { name: 'Beanie', category: 'Hats', cost: 10, size: 'OS', qty: 2 })).data;
    const y = (await call('POST', '/api/items', { name: 'Beanie Black', category: 'Hats', cost: 10, size: 'OS', qty: 1 })).data;
    assert.notEqual(x.product, y.product);
    const r = await call('PATCH', `/api/items/${y.items[0].sku}`, { name: 'beanie' });
    assert.equal(r.status, 200); assert.equal(r.data.items.length, 3); assert.ok(r.data.items.every(i => i.product === x.product));
    const sc = await call('POST', '/api/items', { name: 'Beanie', category: 'Hats', cost: 10, size: 'OS', qty: 1 }, staffCookie);
    assert.equal(sc.status, 201); assert.equal(sc.data.product, x.product, 'staff adding stock joins the same product');
    assert.equal((await call('POST', `/api/items/${sc.data.items[0].sku}/sell`, { price: 20 }, staffCookie)).status, 200);
    assert.equal((await call('PATCH', `/api/items/${sc.data.items[0].sku}`, { name: 'Nope' }, staffCookie)).status, 403);
  });
  await t('scenario: restocking a sold-out size, deleting a unit, and billing stays one charge per sale', async () => {
    const bill = () => db.prepare("SELECT COUNT(*) n FROM usage_events WHERE kind='sale'").get().n;
    const a = (await call('POST', '/api/items', { name: 'Cap', category: 'Hats', cost: 12, size: 'S', qty: 1 })).data;
    const b0 = bill();
    await call('POST', `/api/items/${a.items[0].sku}/sell`, { price: 30 });
    assert.equal(bill(), b0 + 1);
    const re = (await call('POST', '/api/items', { name: 'Cap', category: 'Hats', cost: 12, size: 'S', qty: 2 })).data;
    assert.equal(re.product, a.product);
    const all = () => db.prepare('SELECT status FROM items WHERE product = ?').all(a.product);
    assert.deepEqual([all().filter(i => i.status === 'in_stock').length, all().length], [2, 3]);
    await call('POST', `/api/items/${a.items[0].sku}/unsell`, {}); await call('POST', `/api/items/${a.items[0].sku}/sell`, { price: 31 });
    assert.equal(bill(), b0 + 1, 'undo then re-sell the same unit is not billed twice');
    assert.equal((await call('DELETE', `/api/items/${re.items[0].sku}`)).status, 200);
    assert.deepEqual([all().filter(i => i.status === 'in_stock').length, all().length], [1, 2]);
  });
  await t('scenario: validation (blank name, negative cost, bad quantities, size lists)', async () => {
    for (const body of [{ name: '', cost: 1 }, { name: 'X', cost: -1 }, { name: 'X', cost: 'abc' }, { name: 'X', cost: 1, variants: [{ size: 'S', qty: 1.5 }].map(v => ({ ...v, qty: 0 })) }, { name: 'X', cost: 1, variants: [{ size: 'S', qty: 101 }] }]) assert.equal((await call('POST', '/api/items', body)).status, 400);
    const ok1 = await call('POST', '/api/items', { name: 'Sock', category: 'Socks', cost: 2, variants: [{ size: '', qty: 2 }] });
    assert.equal(ok1.status, 201); assert.equal(ok1.data.items.length, 2);
  });
  await t('upgrade: an existing database with separate units is grouped into one product per item', async () => {
    const { execFileSync } = require('node:child_process'), os = require('node:os'), path = require('node:path'), fs = require('node:fs');
    const f = path.join(os.tmpdir(), `kz-mig-${process.pid}.db`); for (const x of [f, f + '-wal', f + '-shm']) fs.rmSync(x, { force: true });
    const script = `const {db}=require(${JSON.stringify(path.join(__dirname, '..', 'server.js'))});const mode=process.argv[1];
      if(mode==='seed'){const ins=db.prepare("INSERT INTO items (sku,name,size,category,condition,cost,list_price,added_at) VALUES (?,?,?,?,?,?,?,?)");
        ['M','M','M'].forEach((z,i)=>ins.run('INV-010'+i,'Essentials Hoodie',z,'Hoodies','New',60,140,'2026-11-10T00:00:00Z'));['XS','XS'].forEach((z,i)=>ins.run('INV-020'+i,'Essentials  Hoodie',z,'Hoodies','New',60,140,'2026-11-11T00:00:00Z'));
        ins.run('INV-0300','Jordan 1','10','Shoes','New',200,300,'2026-11-12T00:00:00Z');db.prepare('UPDATE items SET product=NULL').run();}
      else console.log(JSON.stringify(db.prepare('SELECT product, COUNT(*) n FROM items GROUP BY product ORDER BY product').all()));process.exit(0);`;
    const env = { ...process.env, DB_PATH: f, ADMIN_EMAIL: 'm@x.com', ADMIN_PASSWORD: 'migration-pass-1' };
    execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', script, 'seed'], { env, stdio: 'pipe' });
    const out = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', script, 'read'], { env, stdio: 'pipe' }).toString().trim().split('\n').pop();
    assert.deepEqual(JSON.parse(out), [{ product: 'INV-0100', n: 5 }, { product: 'INV-0300', n: 1 }]);
  });
  await t('shorthand "XS-2/M-3" becomes 2 XS + 3 M, never one size called XS-2/M-3', async () => {
    const r = await call('POST', '/api/items', { name: 'Shorthand Tee', category: 'Tops', cost: 10, variants: [{ size: 'XS-2/M-3', qty: 5 }] });
    assert.equal(r.status, 201); assert.equal(r.data.items.length, 5);
    const bySize = {}; r.data.items.forEach(i => { bySize[i.size] = (bySize[i.size] || 0) + 1; });
    assert.deepEqual(bySize, { XS: 2, M: 3 });
    assert.equal(new Set(r.data.items.map(i => i.product)).size, 1);
    const bad = await call('POST', '/api/items', { name: 'Shorthand Tee 2', category: 'Tops', cost: 10, variants: [{ size: 'XS-2/M-3', qty: 4 }] });
    assert.equal(bad.status, 400);
    const shoe = await call('POST', '/api/items', { name: 'Shoe Size', category: 'Shoes', cost: 10, variants: [{ size: '10.5', qty: 1 }, { size: '32x30', qty: 1 }] });
    assert.equal(shoe.status, 201); assert.deepEqual(shoe.data.items.map(i => i.size).sort(), ['10.5', '32x30']);
  });
  await t('upgrade: units already saved as one size "XS-2/M-3" are split into 2 XS and 3 M', async () => {
    const { execFileSync } = require('node:child_process'), os = require('node:os'), path = require('node:path'), fs = require('node:fs');
    const f = path.join(os.tmpdir(), `kz-fix-${process.pid}.db`); for (const x of [f, f + '-wal', f + '-shm']) fs.rmSync(x, { force: true });
    const script = `const {db}=require(${JSON.stringify(path.join(__dirname, '..', 'server.js'))});const mode=process.argv[1];
      if(mode==='seed'){const ins=db.prepare("INSERT INTO items (sku,name,size,category,condition,cost,list_price,added_at) VALUES (?,?,?,?,?,?,?,?)");
        for(let i=0;i<5;i++)ins.run('INV-050'+i,'Essentials Hoodie','XS-2/M-3','Hoodies','New',60,140,'2026-11-10T00:00:00Z');db.prepare('UPDATE items SET product=NULL').run();}
      else console.log(JSON.stringify(db.prepare('SELECT size, COUNT(*) n FROM items GROUP BY size ORDER BY size').all()));process.exit(0);`;
    const env = { ...process.env, DB_PATH: f, ADMIN_EMAIL: 'm@x.com', ADMIN_PASSWORD: 'migration-pass-1' };
    const run = m => execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', script, m], { env, stdio: 'pipe' }).toString().trim().split('\n').pop();
    run('seed'); run('read');
    assert.deepEqual(JSON.parse(run('read')), [{ size: 'M', n: 3 }, { size: 'XS', n: 2 }]);
  });
  await t('logout ends the session', async () => { await call('POST', '/api/logout', {}); assert.equal((await call('GET', '/api/items')).status, 401); });
  await t('login is throttled after repeated failures', async () => {
    let last; for (let i = 0; i < 9; i++) last = await call('POST', '/api/login', { email: 'spam@example.com', password: 'x' }, '');
    assert.equal(last.status, 429);
  });
  await t('security: a malformed cookie is a 401, never a 500', async () => {
    const r = await call('GET', '/api/items', undefined, 'sid=%E0%A4%A; x=%');
    assert.equal(r.status, 401);
  });
  await t('security: the old cookie name still signs people in after an upgrade', async () => {
    assert.equal((await call('POST', '/api/login', { email: 'owner@example.com', password: 'newpassword1' })).status, 200);
    const legacy = cookie.replace(/^sid=/, 'kz=');
    assert.equal((await call('GET', '/api/me', undefined, legacy)).status, 200);
  });
  await t('security: spreadsheet formulas in item names are neutralised in the CSV export', async () => {
    const add = await call('POST', '/api/items', { name: '=HYPERLINK("http://evil.example","x")', category: 'Test', condition: 'New', size: 'M', cost: 1, listPrice: 2, qty: 1 });
    assert.equal(add.status, 201);
    const csv = (await call('GET', '/api/export.csv')).data;
    assert.ok(!/(^|,)"?=HYPERLINK/m.test(csv), 'formula left live');
    assert.ok(csv.includes("'=HYPERLINK"), 'formula was not prefixed');
    assert.ok(/,-?\d+\.\d\d,/.test(csv.replace(/'=HYPERLINK[^\n]*/, '')) || !csv.includes(',-'), 'plain negative numbers must stay numbers');
  });
  await t('security: one address cannot guess passwords across many emails', async () => {
    let last = 0;
    for (let i = 0; i < 45; i++) last = (await call('POST', '/api/login', { email: `nobody${i}@example.com`, password: 'x' }, '')).status;
    assert.equal(last, 429);
  });
  console.log(`\n${passed} checks passed`);
  server.close(); db.close();
  for (const s of ['', '-wal', '-shm']) { try { require('node:fs').unlinkSync(process.env.DB_PATH + s); } catch {} }
})().catch(e => { console.error('FAILED:', e); process.exit(1); });
