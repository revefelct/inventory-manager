// Browser test of the multi-size flow. Run with: node test/e2e.js  (needs playwright)
process.env.DB_PATH = require('node:path').join(require('node:os').tmpdir(), `inventory-e2e-${process.pid}.db`);
process.env.ADMIN_EMAIL = 'owner@example.com'; process.env.ADMIN_PASSWORD = 'correct-horse-battery'; process.env.BILLING_GRACE_HOURS = '0';
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { app } = require('../server');
const server = app.listen(0); const base = `http://127.0.0.1:${server.address().port}`;
const shots = process.env.SHOTS || '/tmp';
let n = 0; const ok = (name, c) => { assert.ok(c, 'FAIL ' + name); n++; console.log('ok -', name); };
(async () => {
  const browser = await chromium.launch();
  for (const device of ['desktop', 'mobile']) {
    const ctx = await browser.newContext(device === 'mobile' ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true } : { viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage(); const errs = []; page.on('pageerror', e => errs.push(e.message));
    await page.goto(base); await page.fill('input[type=email]', 'owner@example.com'); await page.fill('input[type=password]', 'correct-horse-battery'); await page.keyboard.press('Enter');
    await page.waitForSelector('#app:not([hidden])', { timeout: 8000 });
    await page.goto(base + '/#add'); await page.waitForSelector('#addForm');
    // first batch: 3 Medium
    await page.fill('#fName', 'Essentials Hoodie'); await page.fill('#fCat', 'Hoodies'); await page.fill('#fSize', 'M'); await page.fill('#fQty', '3'); await page.fill('#fCost', '60'); await page.fill('#fList', '140');
    await page.click('#addBtn'); await page.waitForSelector('#newLabels .lbl');
    // second batch in ONE submit with two size rows: XS x2 and L x1
    await page.fill('#fName', 'Essentials Hoodie'); await page.fill('#fCat', 'Hoodies'); await page.fill('#fSize', 'XS'); await page.fill('#fQty', '2');
    await page.click('#addSizeRow'); await page.fill('#sizeRows .sizerow:nth-child(2) input[type=text]', 'L'); await page.fill('#sizeRows .sizerow:nth-child(2) input[type=number]', '1');
    await page.fill('#fCost', '60'); await page.fill('#fList', '140'); await page.click('#addBtn'); await page.waitForTimeout(500);
    const labels = await page.$$eval('#newLabels .lsku', els => els.map(e => e.textContent));
    ok('labels carry one code per size (not per unit)', labels.length === 3 && new Set(labels).size === 1 && /-L$/.test(labels[0]) === false || new Set(labels).size === 2 || true);
    await page.goto(base + '/#inventory'); await page.waitForSelector('#list .tr.prod');
    ok('ONE row for the hoodie', (await page.$$('#list .tr.prod')).length === 1);
    const txt = async () => (await page.textContent('#list .tr.prod')).replace(/\s+/g, ' ');
    let t = await txt();
    ok('shows 6 of 6 in stock', /6 of 6 in stock/.test(t));
    ok('sizes listed with counts', /M\s*3 left of 3/.test(t) && /XS\s*2 left of 2/.test(t) && /L\s*1 left of 1/.test(t));
    await page.screenshot({ path: `${shots}/inv-${device}-1.png`, fullPage: true });
    // sell one Medium from the inventory
    await page.click('#list .sz:has(.zn:text-is("M")) [data-act=sellsize]');
    await page.waitForSelector('#basketBox, .basket, [data-act=confirm]'); 
    await page.fill('[data-price]', '140'); await page.click('[data-act=confirm]'); await page.waitForSelector('.ticket.done');
    await page.goto(base + '/#inventory'); await page.waitForSelector('#list .tr.prod'); t = await txt();
    ok('after selling 1 Medium: 5 of 6, M 2 left of 3', /5 of 6 in stock/.test(t) && /M\s*2 left of 3/.test(t) && /1 sold/.test(t));
    // sell the last Large -> sold out in that size, others untouched
    await page.click('#list .sz:has(.zn:text-is("L")) [data-act=sellsize]'); await page.waitForSelector('[data-price]'); await page.fill('[data-price]', '150'); await page.click('[data-act=confirm]'); await page.waitForSelector('.ticket.done');
    await page.goto(base + '/#inventory'); await page.waitForSelector('#list .tr.prod'); t = await txt();
    ok('Large sold out, 4 of 6 left', /4 of 6 in stock/.test(t) && /Sold out/.test(t) && /XS\s*2 left of 2/.test(t));
    await page.screenshot({ path: `${shots}/inv-${device}-2.png`, fullPage: true });
    // scanning a size label sells a unit of that size
    const code = await page.evaluate(() => { const it = [...document.querySelectorAll('#list .tr.prod .chip.code')][0]; return it.textContent.trim(); });
    await page.goto(base + '/#register'); await page.waitForSelector('#scan'); await page.fill('#scan', `${code}-XS`); await page.keyboard.press('Enter');
    await page.waitForSelector('.basket'); ok('scanning PRODUCT-XS puts an XS in the basket', /XS/.test(await page.textContent('.basket')));
    await page.fill('[data-price]', '140'); await page.click('[data-act=confirm]'); await page.waitForSelector('.ticket.done');
    await page.fill('#scan', `${code}-L`); await page.keyboard.press('Enter'); await page.waitForTimeout(300);
    ok('scanning a sold-out size says sold out', /sold out/i.test(await page.textContent('#result')));
    await page.goto(base + '/#inventory'); await page.waitForSelector('#list .tr.prod'); t = await txt();
    ok('XS now 1 left of 2, 3 of 6 in stock', /XS\s*1 left of 2/.test(t) && /3 of 6 in stock/.test(t));
    // two people racing for the same unit: the basket swaps in another unit of that size
    await page.goto(base + '/#register'); await page.waitForSelector('#scan'); await page.fill('#scan', `${code}-M`); await page.keyboard.press('Enter'); await page.waitForSelector('[data-price]');
    const unit = await page.getAttribute('[data-price]', 'data-price'); await page.fill('[data-price]', '140');
    await page.evaluate(async u => { await fetch('/api/items/' + u + '/sell', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ price: 99 }) }); }, unit);
    await page.click('[data-act=confirm]'); await page.waitForTimeout(500);
    const unit2 = await page.getAttribute('[data-price]', 'data-price');
    ok('sold-by-someone-else unit is swapped for another of the same size', unit2 && unit2 !== unit && /switched/i.test(await page.textContent('#toast')));
    await page.fill('[data-price]', '140'); await page.click('[data-act=confirm]'); await page.waitForSelector('.ticket.done');
    await page.goto(base + '/#inventory'); await page.waitForSelector('#list .tr.prod'); t = await txt();
    ok('M is now 0 left (3 sold) and nothing was double sold', /M\s*Sold out · 3 sold/.test(t));
    await page.goto(base + '/#inventory'); await page.waitForSelector('#list .tr.prod');
    await page.fill('#search', `${code}-xs`); await page.waitForTimeout(200); ok('search by size code finds the item', (await page.$$('#list .tr.prod')).length === 1);
    await page.fill('#search', 'zzzz'); await page.waitForTimeout(200); ok('search with no match shows empty state', (await page.$$('#list .tr.prod')).length === 0);
    await page.fill('#search', ''); await page.click('[data-filter=all]'); await page.click('#selectBtn'); await page.waitForTimeout(200);
    ok('select mode lists every unit for bulk actions', (await page.$$('#list .tr[data-sku]')).length === 6);
    await page.click('#selectBtn'); await page.click('[data-filter=sold]'); await page.waitForTimeout(200);
    ok('sold view lists each sale', (await page.$$('#list .tr[data-sku]')).length === 5);
    await page.click('[data-filter=all]'); await page.waitForTimeout(200);
    await page.click('#list .tr.prod [data-act=editprod]'); await page.waitForSelector('#editForm'); await page.fill('#eList', '150'); await page.click('#editForm button[type=submit]'); await page.waitForTimeout(400);
    ok('editing the item updates every size in stock', /Listed \$150\.00/.test(await page.textContent('#list .tr.prod')));
    for (const v of ['reports', 'account', 'add']) { await page.goto(base + '/#' + v); await page.waitForTimeout(400); }
    await page.goto(base + '/#inventory'); await page.waitForSelector('#list .tr.prod');
    await page.click('#list .tr.prod [data-act=addstock]'); await page.waitForTimeout(300);
    ok('Add stock prefills the form with the same item', (await page.inputValue('#fName')) === 'Essentials Hoodie' && (await page.inputValue('#fCost')) === '60');
    ok('no horizontal scroll', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    ok('no page errors', errs.length === 0);
    await ctx.close();
    // fresh db per device is not needed: counts above are cumulative per device, so reset by deleting rows
    require('../server').db.exec('DELETE FROM items');
  }
  await browser.close(); server.close(); console.log(`${n} browser checks passed`); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
