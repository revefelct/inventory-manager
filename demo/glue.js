/* Demo data layer. Replaces the server so the real front end runs inside a single shared page.
   Items live in the page's shared database when available, otherwise in this browser. */
(() => {
  'use strict';
  const LS = 'inventory-demo-v3';
  const CFG = { businessName: 'Your Store', skuPrefix: 'INV', labelWidthIn: 2.25, labelHeightIn: 1.25, ratePerLog: 1, monthlyCap: 0, monthlyMinimum: 0 };
  const USER = { id: 1, email: 'owner@example.com', name: 'Owner', role: 'owner' };
  const team = [{ id: 1, name: 'Owner', email: 'owner@example.com', role: 'owner' }, { id: 2, name: 'Sam', email: 'sam@example.com', role: 'staff' }];
  const cache = new Map();
  let db = null, downloads = null, mode = 'local', nextTeamId = 3;

  const ago = d => new Date(Date.now() - d * 864e5).toISOString();
  function seeds() {
    const mk = (n, name, size, cost, list, added, sold, category = 'Shoes') => ({ sku: 'INV-' + String(n).padStart(4, '0'), name, size, category, condition: 'New', conditionNote: '', cost, listPrice: list, status: sold ? 'sold' : 'in_stock', addedAt: ago(added), soldPrice: sold ? sold[0] : null, fees: 0, soldAt: sold ? ago(sold[2]) : null, example: true });
    return [
      mk(1, "Jordan 1 Retro High OG 'Chicago'", '10.5', 238, 320, 6, null),
      mk(2, 'Nike Dunk Low Panda', '9.5', 92, 135, 8, [128, 0, 0.1]),
      mk(3, 'New Balance 550 White Green', '11', 78, 120, 5, null),
      mk(4, 'Yeezy Slide Onyx', '12', 44, 85, 9, [80, 3.1, 1]),
      mk(5, 'Air Max 95 Neon', '10', 105, 180, 4, null),
      mk(6, 'Jordan 4 Retro Military Blue', '9', 215, 290, 7, [285, 8.27, 2]),
      mk(7, 'Adidas Samba OG', '8.5', 68, 110, 10, [62, 0, 3]),
      mk(8, 'Asics Gel-Kayano 14', '10', 98, 150, 3, null),
      mk(9, 'Essentials Fear of God Hoodie', 'L', 70, 135, 6, [128, 6.5, 1], 'Hoodies'),
      { ...mk(10, 'Carhartt WIP Detroit Jacket', 'M', 120, 210, 4, null, 'Outerwear'), condition: 'Pre-owned', conditionNote: 'Light wear on cuffs, no tags' },
      mk(11, 'Stüssy Basic Tee', 'XL', 28, 65, 5, [60, 3, 2], 'Tees'),
    ];
  }
  const pkey = it => [it.name, it.category, it.condition].map(v => String(v || '').toLowerCase().replace(/\s+/g, ' ').trim()).join('|');
  const clean = it => ({ product: it.product || it.sku, sku: it.sku, name: it.name, size: it.size || '', category: it.category || '', condition: it.condition || '', conditionNote: it.conditionNote || '', cost: it.cost, listPrice: it.listPrice ?? null, status: it.status || 'in_stock', addedAt: it.addedAt, soldPrice: it.soldPrice ?? null, fees: 0, soldAt: it.soldAt ?? null, example: !!it.example });
  const saveLocal = () => { try { localStorage.setItem(LS, JSON.stringify([...cache.values()])); } catch (e) { /* ignore */ } };
  async function put(it) { const c = clean(it); cache.set(c.sku, c); if (mode === 'cloud') await db.doc('items/' + c.sku).set(c); else saveLocal(); return c; }
  async function del(sku) { cache.delete(sku); if (mode === 'cloud') await db.doc('items/' + sku).delete(); else saveLocal(); }
  const err = (message, status, data) => { const e = new Error(message); e.status = status; e.data = data; return e; };
  const num = v => { const n = parseFloat(String(v ?? '').replace(/[$,\s]/g, '')); return Number.isFinite(n) ? n : NaN; };
  const r2 = n => Math.round((n + Number.EPSILON) * 100) / 100;

  const ready = (async () => {
    const use = n => (window.claude && window.claude.use) ? window.claude.use(n).catch(() => null) : Promise.resolve(null);
    const [d, dl] = await Promise.all([use('db'), use('downloads')]);
    downloads = dl;
    if (d) {
      try { const snap = await d.collection('items').get(); snap.docs.forEach(x => cache.set(x.id, { ...x.data() })); db = d; mode = 'cloud'; } catch (e) { db = null; }
    }
    if (mode === 'local') {
      let had = false;
      try { const raw = localStorage.getItem(LS); if (raw !== null) { had = true; JSON.parse(raw).forEach(x => x && x.sku && cache.set(x.sku, x)); } } catch (e) { /* ignore */ }
      if (!had) { seeds().forEach(s => cache.set(s.sku, s)); saveLocal(); }
    }
  })();

  async function resetAll() { for (const sku of [...cache.keys()]) await del(sku); for (const s of seeds()) await put(s); }
  async function clearExamples() { for (const it of [...cache.values()].filter(i => i.example)) await del(it.sku); }

  let demoReq = null;
  window.__demoApi = async (path, opts = {}) => {
    await ready;
    const m = opts.method || 'GET', b = opts.body || {}, url = path.split('?')[0];
    if (url === '/api/me') return { user: USER, config: CFG };
    if (url === '/api/public') return { businessName: CFG.businessName };
    if (url === '/api/items' && m === 'GET') {
      const first = new Map(); [...cache.values()].sort((a, b) => String(a.addedAt).localeCompare(String(b.addedAt)) || a.sku.localeCompare(b.sku)).forEach(it => { const k = pkey(it); if (!first.has(k)) first.set(k, it.sku); });
      return { items: [...cache.values()].map(it => clean({ ...it, product: first.get(pkey(it)) })) };
    }
    if (url === '/api/items' && m === 'POST') {
      const name = String(b.name || '').trim().slice(0, 120), cost = num(b.cost);
      const vs = Array.isArray(b.variants) && b.variants.length ? b.variants : [{ size: b.size, qty: b.qty ?? 1 }];
      const qty = vs.reduce((t, v) => t + Math.floor(Number(v.qty ?? 1)), 0);
      const list = b.listPrice === null || b.listPrice === undefined || b.listPrice === '' ? null : num(b.listPrice);
      if (!name) throw err('Enter the item name.', 400);
      if (!(cost >= 0)) throw err('Enter what you bought it for as a number.', 400);
      if (list !== null && !(list >= 0)) throw err('List price must be a number or empty.', 400);
      if (!(qty >= 1 && qty <= 200) || vs.some(v => !(Math.floor(Number(v.qty ?? 1)) >= 1))) throw err('Quantity must be 1 to 100 for each size.', 400);
      let n = 0; cache.forEach((v, k) => { const x = parseInt(k.replace(/\D/g, ''), 10); if (x > n) n = x; });
      const out = [], at = new Date().toISOString();
      const cond = b.condition === 'Pre-owned' ? 'Pre-owned' : 'New', cat = String(b.category || '').trim().slice(0, 40);
      const have = [...cache.values()].filter(x => pkey(x) === pkey({ name, category: cat, condition: cond })).sort((a, b2) => a.sku.localeCompare(b2.sku))[0];
      const units = []; vs.forEach(v => { for (let i = 0; i < Math.floor(Number(v.qty ?? 1)); i++) units.push(String(v.size || '').trim().slice(0, 20)); });
      const product = have ? (have.product || have.sku) : 'INV-' + String(n + 1).padStart(4, '0');
      for (let i = 0; i < units.length; i++) out.push(await put({ product, sku: 'INV-' + String(n + 1 + i).padStart(4, '0'), name, size: units[i], category: String(b.category || '').trim().slice(0, 40), condition: b.condition === 'Pre-owned' ? 'Pre-owned' : 'New', conditionNote: String(b.conditionNote || '').trim().slice(0, 300), cost: r2(cost), listPrice: list === null ? null : r2(list), status: 'in_stock', addedAt: at }));
      return { product, items: out };
    }
    const mm = url.match(/^\/api\/items\/([^/]+?)(?:\/(sell|unsell))?$/);
    if (mm) {
      const sku = decodeURIComponent(mm[1]), act = mm[2];
      const key = [...cache.keys()].find(k => k.toLowerCase() === sku.toLowerCase()), it = key && cache.get(key);
      if (!it) throw err('No item with that code.', 404);
      if (m === 'DELETE') { await del(key); return { ok: true }; }
      if (m === 'PATCH') {
        const cost = b.cost === undefined ? it.cost : num(b.cost);
        const list = b.listPrice === undefined ? it.listPrice : (b.listPrice === null || b.listPrice === '' ? null : num(b.listPrice));
        if (!(cost >= 0)) throw err('Cost must be a number.', 400);
        return { item: await put({ ...it, name: String(b.name ?? it.name).trim() || it.name, size: String(b.size ?? it.size).trim(), category: String(b.category ?? it.category ?? '').trim().slice(0, 40), condition: b.condition === undefined ? it.condition : (b.condition === 'Pre-owned' ? 'Pre-owned' : 'New'), conditionNote: String(b.conditionNote ?? it.conditionNote ?? '').trim().slice(0, 300), cost: r2(cost), listPrice: list === null ? null : r2(list) }) };
      }
      if (act === 'sell') {
        const price = num(b.price);
        if (!(price >= 0)) throw err('Enter the sale price.', 400);
        if (it.status === 'sold') throw err('That item is already sold.', 409, { item: clean(it) });
        return { item: await put({ ...it, status: 'sold', soldPrice: r2(price), fees: 0, soldAt: new Date().toISOString(), txnId: Math.random().toString(16).slice(2, 12) }) };
      }
      if (act === 'unsell') return { item: await put({ ...it, status: 'in_stock', soldPrice: null, fees: 0, soldAt: null, txnId: '' }) };
    }
    if (url === '/api/items/bulk-delete' && m === 'POST') {
      const skus = Array.isArray(b.skus) ? b.skus : []; let n = 0;
      for (const k of skus) { const key = [...cache.keys()].find(x => x === k); if (key) { await del(key); n++; } }
      return { deleted: n };
    }
    if (url === '/api/items/bulk-unsell' && m === 'POST') {
      const out = []; for (const k of (Array.isArray(b.skus) ? b.skus : [])) { const it = cache.get(k); if (it && it.status === 'sold') out.push(clean(await put({ ...it, status: 'in_stock', soldPrice: null, fees: 0, soldAt: null, txnId: '' }))); }
      return { items: out };
    }
    if (url === '/api/checkout' && m === 'POST') {
      const lines = Array.isArray(b.lines) ? b.lines : [];
      if (!lines.length) throw err('Add at least one item.', 400);
      const picked = lines.map(l => { const k = [...cache.keys()].find(x => x.toLowerCase() === String(l.sku).toLowerCase()); const it = k && cache.get(k); if (!it) throw err('No item with that code.', 404); if (!(num(l.price) >= 0)) throw err('Enter a price for ' + it.name + '.', 400); if (it.status === 'sold') throw err('One of those items is already sold.', 409, { item: clean(it) }); return { it, price: num(l.price) }; });
      const txn = Math.random().toString(16).slice(2, 12), at = new Date().toISOString(), out = [];
      for (const p of picked) out.push(await put({ ...p.it, status: 'sold', soldPrice: r2(p.price), fees: 0, soldAt: at, txnId: txn }));
      return { txn, items: out.map(clean) };
    }
    if (url === '/api/prepay-request' && m === 'DELETE') { demoReq = null; return { ok: true }; }
    if (url === '/api/prepay-request' && m === 'POST') {
      const n = [...cache.values()].filter(i => i.status !== 'sold').length;
      if (!n) throw err('Nothing to prepay.', 400);
      demoReq = { id: 1, at: new Date().toISOString(), qty: n, amount: r2(n * CFG.ratePerLog * 0.8), };
      return { request: demoReq };
    }
    if (url === '/api/usage') {
      const mo = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${d.getDate() < 15 ? '01' : '15'}`;
      const counts = new Map(); counts.set(mo(new Date()), 0);
      cache.forEach(it => { if (it.status === 'sold' && it.soldAt) { const k = mo(new Date(it.soldAt)); counts.set(k, (counts.get(k) || 0) + 1); } });
      const statements = [...counts.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([month, logs]) => ({ month, logs, manual: logs, imported: 0, credits: 0, rate: CFG.ratePerLog, subtotal: logs * CFG.ratePerLog, total: logs * CFG.ratePerLog, note: '', csv: false }));
      const inStock = [...cache.values()].filter(i => i.status !== 'sold').length, full = r2(inStock * CFG.ratePerLog), prepay = r2(full * 0.8);
      return { statements, current: mo(new Date()), pipeline: { inStock, credits: 0, uncovered: inStock, rate: CFG.ratePerLog, full, discount: 0.2, prepay, save: r2(full - prepay), open: demoReq } };
    }
    if (url === '/api/users' && m === 'GET') return { users: team.slice() };
    const um = url.match(/^\/api\/users\/(\d+)(\/send-password)?$/);
    if (um && m === 'PATCH') { const u = team.find(x => x.id === Number(um[1])); if (!u) throw new Error('No such user.'); if (b.name) u.name = String(b.name); if (b.email) u.email = String(b.email).toLowerCase(); return { ok: true }; }
    if (um && um[2] && m === 'POST') { const u = team.find(x => x.id === Number(um[1])); throw new Error('Demo only: in the live app this emails a new password to ' + (u ? u.email : 'them') + '.'); }
    if (url === '/api/users' && m === 'POST') { team.push({ id: nextTeamId++, name: String(b.name || 'Staff'), email: String(b.email || ''), role: 'staff' }); return { ok: true }; }
    if (um && !um[2] && m === 'DELETE') { const i = team.findIndex(t => t.id === Number(um[1])); if (i > 0) team.splice(i, 1); return { ok: true }; }
    if (url === '/api/password') return { ok: true };
    if (url === '/api/logout' || url === '/api/login') return { ok: true };
    throw err('That isn’t part of the demo.', 404);
  };

  /* labels cannot open the print dialog inside a shared page, so offer a printable file */
  const PRINT_CSS = `body{margin:0;font-family:Arial,Helvetica,sans-serif;background:#fff;color:#000}
.hint{font-size:13px;color:#444;margin:.3in .4in;max-width:7in}
.lbl{box-sizing:border-box;background:#fff;color:#000;display:flex;min-width:0;overflow:hidden;font:12px/1.15 Arial,Helvetica,sans-serif}
.lbl .lcode svg{display:block;width:100%;height:100%}
.lbl .lname{font-weight:700;max-height:3.45em;overflow:hidden;overflow-wrap:anywhere}
.lbl .lshop{font-size:.62em;font-weight:700;letter-spacing:.1em;text-transform:uppercase;margin-bottom:2px}
.lbl .lmeta{font-size:.9em;display:flex;justify-content:space-between;gap:6px}
.lbl .lsku{font:.85em 'Courier New',monospace}
.lbl.qr{flex-direction:row;gap:8px;align-items:stretch}
.lbl.qr .lcode{flex:0 0 auto;aspect-ratio:1;height:100%}
.lbl.qr .ltext{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;justify-content:space-between;gap:2px}
.lbl.bc{flex-direction:column;gap:3px}.lbl.bc .lcode{flex:1 1 auto;min-height:0}.lbl.bc .lsku{text-align:center}
.roll .lbl.plabel{padding:.06in .08in;page-break-after:always;margin:0 0 .15in .4in}
.sheet{display:grid;grid-template-columns:repeat(3,2.4in);gap:.1in;margin:0 .4in}.sheet .lbl.plabel{height:1.3in;padding:.08in .1in;border:1px dashed #bbb}
.avery{display:grid;grid-template-columns:repeat(3,2.625in);column-gap:.125in;margin:0 .1875in}.avery .lbl.plabel{width:2.625in;height:1in;padding:.07in .1in;outline:1px dashed #ddd;outline-offset:-1px}
@media print{.hint{display:none}.roll .lbl.plabel{margin:0}.sheet,.avery{margin:0}.avery .lbl.plabel{outline:0}}`;
  window.__demoPrint = ({ html, mode, page }) => {
    if (!downloads) { window.__inventory.toast('Printing labels is available in the full app.'); return; }
    const hint = { roll: 'Print this file (Ctrl or Cmd + P). Choose your label printer and set scale to 100%.', avery: 'Print this file (Ctrl or Cmd + P) on a 30-per-page sticker sheet (Avery 5160 size). Set scale to 100% and margins to default.', sheet: 'Print this file (Ctrl or Cmd + P) on plain paper and cut along the dashed lines.' }[mode];
    const doc = `<!doctype html><html><head><meta charset="utf-8"><title>Labels</title><style>${page}\n${PRINT_CSS}</style></head><body><p class="hint">${hint}</p><div class="${mode}">${html}</div></body></html>`;
    downloads.save({ filename: `inventory-labels-${new Date().toISOString().slice(0, 10)}.html`, data: doc }).then(() => window.__inventory.toast('Label file ready to print.')).catch(e => { if (!e || e.code !== 'declined') window.__inventory.toast('Couldn’t save the label file.'); });
  };

  window.__demoReady = () => {
    ['#logout', '#logout2', '#camBtn'].forEach(s => { const el = document.querySelector(s); if (el) el.hidden = true; });
    document.querySelector('#whoName').textContent = 'Owner (demo)';
    const box = document.querySelector('#demoNote');
    box.innerHTML = `<div class="demo-note"><span>Demo data. Changes save ${mode === 'cloud' ? 'to this page' : 'in this browser only'}. Printing downloads a label file.</span><span class="actions"><button class="btn sm" type="button" id="dmClear">Clear examples</button><button class="btn sm" type="button" id="dmReset">Reset demo data</button></span></div>`;
    document.querySelector('#dmClear').onclick = async () => { try { await clearExamples(); await window.__inventory.reload(); window.__inventory.toast('Examples cleared.'); } catch (e) { window.__inventory.toast('Couldn’t change the data.'); } };
    document.querySelector('#dmReset').onclick = async () => { try { await resetAll(); await window.__inventory.reload(); window.__inventory.toast('Demo data reset.'); } catch (e) { window.__inventory.toast('Couldn’t change the data.'); } };
  };
})();
