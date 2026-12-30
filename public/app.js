(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const fmt = n => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = v => { const n = parseFloat(String(v ?? '').replace(/[$,\s]/g, '')); return Number.isFinite(n) ? n : NaN; };
  const sum = (a, f) => a.reduce((t, x) => t + f(x), 0);
  const profitOf = it => (it.soldPrice || 0) - (it.cost || 0);
  const signed = n => (n > 0 ? '+' : n < 0 ? '−' : '') + fmt(Math.abs(n));
  const tone = n => (n > 0 ? 'good' : n < 0 ? 'bad' : '');
  const shortDate = iso => { try { return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); } catch { return ''; } };
  const ic = (name, cls = '') => `<svg class="ic ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;

  const items = new Map();
  let me = null, cfg = null;
  let regMode = 'sell', filter = 'stock', catSel = '', query = '', selectMode = false, selected = new Set(), lastSel = null, shown = [], basket = [], notice = null, receipt = null, busy = false, newLabels = [], lastFocus = null, deleteArmed = false;

  /* ---------- api ---------- */
  async function api(path, opts = {}) {
    if (window.__demoApi) return window.__demoApi(path, opts);
    const init = { method: opts.method || 'GET', headers: {}, credentials: 'same-origin' };
    if (init.method !== 'GET') { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.body ?? {}); }
    let res;
    try { res = await fetch(path, init); } catch { throw new Error('No connection. Check your internet and try again.'); }
    let data = {};
    try { data = await res.json(); } catch { /* empty */ }
    if (res.status === 401 && path !== '/api/login') { showLogin(); throw new Error(data.error || 'Sign in again.'); }
    if (!res.ok) { const e = new Error(data.error || 'Something went wrong.'); e.data = data; e.status = res.status; throw e; }
    return data;
  }

  let toastTimer;
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3600); }
  const fail = e => toast(e && e.message ? e.message : 'Something went wrong.');

  function openModal(html, focusSel) {
    lastFocus = document.activeElement; $('#mbody').innerHTML = html; $('#modal').hidden = false;
    const f = focusSel ? $(focusSel, $('#mbody')) : $('#mbody button'); if (f) f.focus();
  }
  function closeModal() {
    stopCamera(); $('#modal').hidden = true; $('#mbody').innerHTML = ''; deleteArmed = false;
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  /* ---------- labels + printing ---------- */
  const pref = (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch { return d; } };
  const setPref = (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };
  const labelMode = () => pref('labelMode', 'roll');
  const labelType = () => pref('labelType', 'qr');
  const showShop = () => pref('labelShop', '1') === '1';
  const showPrice = () => pref('labelPrice', '1') === '1';

  function qrSvg(text) {
    const qr = qrcode(0, 'M'); qr.addData(text); qr.make();
    const n = qr.getModuleCount(), q = 2, size = n + q * 2; let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + q} ${r + q}h1v1h-1z`;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" preserveAspectRatio="xMidYMid meet"><rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
  }
  function barcodeSvg(code) {
    try {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      JsBarcode(svg, code, { format: 'CODE128', width: 2, height: 60, margin: 0, displayValue: false, lineColor: '#000', background: '#fff' });
      const w = parseFloat(svg.getAttribute('width')), h = parseFloat(svg.getAttribute('height'));
      if (w && h) svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
      svg.removeAttribute('width'); svg.removeAttribute('height'); svg.setAttribute('preserveAspectRatio', 'none');
      return new XMLSerializer().serializeToString(svg);
    } catch { return ''; }
  }
  // One code per item and size: product code + size (INV-0100-M). Every unit of that size carries the same label.
  const sizeCode = z => String(z || '').replace(/[^A-Za-z0-9.]+/g, '').toUpperCase();
  const codeOf = it => `${it.product || it.sku}-${sizeCode(it.size) || 'ONE'}`;
  const SIZE_RANK = ['XXXS', 'XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', '2XL', 'XXXL', '3XL', '4XL'];
  const sizeCmp = (a, b) => { const x = SIZE_RANK.indexOf(sizeCode(a)), y = SIZE_RANK.indexOf(sizeCode(b)); if (x >= 0 && y >= 0) return x - y; if (x >= 0) return 1; if (y >= 0) return -1; return String(a).localeCompare(String(b), undefined, { numeric: true }); };
  function labelHTML(it, cls, style) {
    const qr = labelType() === 'qr' || typeof JsBarcode === 'undefined';
    const shop = showShop() ? `<div class="lshop">${esc(shopName())}</div>` : '';
    const meta = `<div class="lmeta"><span>${it.size ? 'Size ' + esc(it.size) : ''}</span><span>${showPrice() && it.listPrice > 0 ? fmt(it.listPrice) : ''}</span></div>`;
    const st = style ? ` style="${style}"` : '';
    if (qr) return `<div class="lbl qr ${cls}"${st}><div class="lcode">${qrSvg(codeOf(it))}</div><div class="ltext"><div>${shop}<div class="lname">${esc(it.name)}</div></div>${meta}<div class="lsku">${esc(codeOf(it))}</div></div></div>`;
    return `<div class="lbl bc ${cls}"${st}><div class="ltext">${shop}<div class="lname">${esc(it.name)}</div>${meta}</div><div class="lcode">${barcodeSvg(codeOf(it))}</div><div class="lsku">${esc(codeOf(it))}</div></div>`;
  }
  /* ----- labels as a PDF, for Bluetooth label printers (Jadens Printer and similar) that print PDFs and images, not browser print ----- */
  const isTouchApple = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  function wrapText(ctx, text, maxW, maxLines) {
    const words = String(text).split(/\s+/), lines = []; let cur = '';
    for (const w of words) { const t = cur ? cur + ' ' + w : w; if (ctx.measureText(t).width <= maxW || !cur) cur = t; else { lines.push(cur); cur = w; } }
    if (cur) lines.push(cur);
    if (lines.length > maxLines) { lines.length = maxLines; let l = lines[maxLines - 1]; while (l.length > 1 && ctx.measureText(l + '…').width > maxW) l = l.slice(0, -1); lines[maxLines - 1] = l + '…'; }
    return lines;
  }
  const shopName = () => String(cfg.businessName || '').replace(/['‘’ʼ`]/g, ''); // apostrophes are dropped from the shop name on labels
  function labelCanvas(it, dpi = 300) {
    const W = Math.round(cfg.labelWidthIn * dpi), H = Math.round(cfg.labelHeightIn * dpi), cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d'), u = dpi / 100, m = Math.round(.07 * dpi), code = codeOf(it), font = '-apple-system, "Helvetica Neue", Arial, sans-serif';
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H); ctx.fillStyle = '#000'; ctx.textBaseline = 'top';
    const useQr = labelType() === 'qr' || typeof JsBarcode === 'undefined';
    let x0 = m, tw = W - 2 * m;
    if (useQr) {
      const qr = qrcode(0, 'M'); qr.addData(code); qr.make(); const n = qr.getModuleCount(), side = H - 2 * m, mod = Math.floor(side / (n + 4)), qs = mod * n, ox = m + Math.floor((side - qs) / 2), oy = m + Math.floor((side - qs) / 2);
      for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) ctx.fillRect(ox + c * mod, oy + r * mod, mod, mod);
      x0 = m + side + Math.round(.08 * dpi); tw = W - x0 - m;
    }
    let y = m;
    if (showShop()) { ctx.font = `700 ${Math.round(.085 * dpi)}px ${font}`; ctx.fillText(shopName().toUpperCase().slice(0, 28), x0, y); y += Math.round(.115 * dpi); }
    // the full product name always shows: shrink the text until every line fits above the size / price lines
    const bottomY = H - m, skuY = Math.round(.1 * dpi), hasP = showPrice() && it.listPrice > 0;
    const metaRowY = bottomY - skuY - Math.round(.19 * dpi), metaTop = useQr ? metaRowY - Math.round(.09 * dpi) : bottomY - skuY - Math.round(.3 * dpi); // .09in of clear space between the name and the size / price row
    const avail = Math.max(Math.round(.3 * dpi), metaTop - y), minFs = Math.round(.075 * dpi);
    let fs = Math.round(.15 * dpi), nameLines;
    for (; ; fs -= Math.max(1, Math.round(.005 * dpi))) {
      ctx.font = `700 ${fs}px ${font}`; nameLines = wrapText(ctx, it.name, tw, 99);
      if (nameLines.length * fs * 1.15 <= avail || fs <= minFs) break;
    }
    const lh = Math.round(fs * 1.15), fit = Math.max(1, Math.floor(avail / lh));
    if (nameLines.length > fit) nameLines = wrapText(ctx, it.name, tw, fit); // only if even the smallest size cannot hold it
    for (const ln of nameLines) { ctx.fillText(ln, x0, y); y += lh; }
    const bottom = H - m, skuH = Math.round(.1 * dpi);
    if (!useQr) { // barcode across the label
      const bc = document.createElement('canvas'); JsBarcode(bc, code, { format: 'CODE128', width: 3, height: 80, margin: 0, displayValue: false });
      const bh = Math.max(Math.round(.25 * dpi), bottom - skuH - Math.round(.05 * dpi) - (y + Math.round(.22 * dpi)));
      ctx.imageSmoothingEnabled = false; ctx.drawImage(bc, x0, bottom - skuH - Math.round(.04 * dpi) - bh, tw, bh);
    }
    ctx.font = `700 ${Math.round(.14 * dpi)}px ${font}`; const metaY = bottom - skuH - Math.round(useQr ? .2 : .0) - (useQr ? 0 : 0);
    if (useQr) { // size on the left, price on the right of the same row, with a gap that always stays open
      const z = it.size ? 'Size ' + it.size : '', pr = hasP ? fmt(it.listPrice) : '', gap = Math.round(.1 * dpi);
      let f = Math.round(.16 * dpi); const wid = () => { ctx.font = `700 ${f}px ${font}`; return ctx.measureText(z).width + (z && pr ? gap : 0) + ctx.measureText(pr).width; };
      while (wid() > tw && f > 12) f -= 2;
      ctx.font = `700 ${f}px ${font}`;
      if (z) ctx.fillText(z, x0, metaRowY);
      if (pr) { ctx.textAlign = 'right'; ctx.fillText(pr, x0 + tw, metaRowY); ctx.textAlign = 'left'; }
    }
    ctx.font = `${Math.round(.095 * dpi)}px "Courier New", monospace`; ctx.fillText(code, x0, bottom - skuH);
    if (!useQr && (it.size || (showPrice() && it.listPrice > 0))) { ctx.font = `700 ${Math.round(.13 * dpi)}px ${font}`; ctx.textAlign = 'right'; ctx.fillText([it.size ? 'Size ' + it.size : '', showPrice() && it.listPrice > 0 ? fmt(it.listPrice) : ''].filter(Boolean).join('   '), x0 + tw, bottom - skuH); ctx.textAlign = 'left'; }
    return cv;
  }
  const canvasJpeg = cv => new Promise((res, rej) => cv.toBlob(b => (b ? b.arrayBuffer().then(a => res(new Uint8Array(a))) : rej(new Error('Could not draw the label.'))), 'image/jpeg', .95));
  // A tiny PDF writer: one page per label, page size = label size, each page is the label image.
  function buildPdf(jpegs, widths, heights, wIn, hIn) {
    const enc = new TextEncoder(), parts = [], offs = []; let len = 0;
    const put = b => { const u = typeof b === 'string' ? enc.encode(b) : b; parts.push(u); len += u.length; };
    const W = (wIn * 72).toFixed(2), H = (hIn * 72).toFixed(2), N = jpegs.length;
    put('%PDF-1.4\n');
    offs[1] = len; put('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
    offs[2] = len; put(`2 0 obj\n<< /Type /Pages /Count ${N} /Kids [${jpegs.map((_, i) => `${3 + i * 3} 0 R`).join(' ')}] >>\nendobj\n`);
    jpegs.forEach((jpg, i) => {
      const pg = 3 + i * 3, ct = pg + 1, im = pg + 2, content = `q ${W} 0 0 ${H} 0 0 cm /Im0 Do Q`;
      offs[pg] = len; put(`${pg} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /Im0 ${im} 0 R >> >> /Contents ${ct} 0 R >>\nendobj\n`);
      offs[ct] = len; put(`${ct} 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`);
      offs[im] = len; put(`${im} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${widths[i]} /Height ${heights[i]} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`); put(jpg); put('\nendstream\nendobj\n');
    });
    const total = 3 + N * 3, xref = len;
    put(`xref\n0 ${total}\n0000000000 65535 f \n`); for (let i = 1; i < total; i++) put(`${String(offs[i]).padStart(10, '0')} 00000 n \n`);
    put(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
    return new Blob(parts, { type: 'application/pdf' });
  }
  async function labelsPdf(list) {
    const jp = [], ws = [], hs = [];
    for (const it of list) { const cv = labelCanvas(it); ws.push(cv.width); hs.push(cv.height); jp.push(await canvasJpeg(cv)); }
    return buildPdf(jp, ws, hs, cfg.labelWidthIn, cfg.labelHeightIn);
  }
  let labelFile = null, labelPrep = 0;
  function labelChoice(skus) {
    const list = skus.map(s => items.get(s)).filter(Boolean); if (!list.length) { toast('No items to label.'); return; }
    const token = ++labelPrep; labelFile = null; labelChoice.skus = skus;
    openModal(`<div class="stack"><h2>Print ${list.length} label${list.length === 1 ? '' : 's'}</h2>
      <p class="note">Bluetooth label printers such as Jadens print from their own app. Send the labels there as a PDF (one label per page, ${cfg.labelWidthIn}×${cfg.labelHeightIn} in), then pick your label size in the app and print.</p>
      <button class="btn primary" id="lcShare" type="button" data-act="lcshare" disabled style="height:52px">Preparing labels…</button>
      <button class="btn" type="button" data-act="lcsave">Save the PDF to Files</button>
      <button class="btn" type="button" data-act="lcprint">Print from this device (AirPrint or computer)</button>
      <button class="btn ghost" type="button" data-act="close">Cancel</button></div>`, '#lcShare');
    labelsPdf(list).then(blob => {
      if (token !== labelPrep) return;
      labelFile = new File([blob], `${(cfg.businessName || 'labels').replace(/[^A-Za-z0-9]+/g, '-')}-labels-${new Date().toISOString().slice(0, 10)}.pdf`, { type: 'application/pdf' });
      const b = $('#lcShare'); if (b) { b.disabled = false; b.textContent = navigator.canShare && navigator.canShare({ files: [labelFile] }) ? 'Send to printer app (Jadens)' : 'Save the PDF, then open it in Jadens Printer'; }
    }).catch(() => { const b = $('#lcShare'); if (b) b.textContent = 'Could not prepare labels'; });
  }
  function saveLabelFile() {
    if (!labelFile) return; const a = document.createElement('a'); a.href = URL.createObjectURL(labelFile); a.download = labelFile.name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000); toast('PDF saved. In Files, tap it and choose Jadens Printer.');
  }
  async function shareLabelFile() { // called straight from the tap so Safari allows the share sheet
    if (!labelFile) return;
    if (navigator.canShare && navigator.canShare({ files: [labelFile] })) { try { await navigator.share({ files: [labelFile], title: 'Labels' }); closeModal(); return; } catch (e) { if (e && e.name === 'AbortError') return; } }
    saveLabelFile();
  }
  const labelsAction = skus => { if (isTouchApple()) labelChoice(skus); else printLabels(skus); };
  const tagHTML = (it, big) => labelHTML(it, big ? 'screen big' : 'screen');
  function printLabels(skus) {
    const list = skus.map(s => items.get(s)).filter(Boolean);
    if (!list.length) { toast('No items to label.'); return; }
    const mode = labelMode();
    const area = $('#printArea'); area.className = mode;
    area.innerHTML = list.map(it => labelHTML(it, 'plabel', mode === 'roll' ? `width:${cfg.labelWidthIn}in;height:${cfg.labelHeightIn}in` : '')).join('');
    let st = $('#pageStyle'); if (!st) { st = document.createElement('style'); st.id = 'pageStyle'; document.head.appendChild(st); }
    st.textContent = mode === 'roll' ? `@page{size:${cfg.labelWidthIn}in ${cfg.labelHeightIn}in;margin:0}` : mode === 'avery' ? '@page{size:letter;margin:.5in .1875in}' : '@page{margin:.4in}';
    if (window.__demoPrint) { window.__demoPrint({ html: area.innerHTML, mode, page: st.textContent }); area.innerHTML = ''; return; }
    window.print();
  }
  window.addEventListener('afterprint', () => { $('#printArea').innerHTML = ''; });

  /* ---------- rendering ---------- */
  function renderStats() {
    const all = [...items.values()], stock = all.filter(i => i.status !== 'sold'), sold = all.filter(i => i.status === 'sold');
    const revenue = sum(sold, i => i.soldPrice || 0), profit = sum(sold, profitOf);
    const est = sum(stock.filter(i => i.listPrice > 0), i => i.listPrice - i.cost);
    const kpi = (k, v, n, t) => `<div class="kpi"><span class="k">${k}</span><span class="v ${t || ''}">${v}</span><span class="n">${n}</span></div>`;
    $('#stats').innerHTML =
      kpi('In stock', stock.length, `${fmt(sum(stock, i => i.cost))} bought for`) +
      kpi('Sold', sold.length, `${fmt(revenue)} in sales`) +
      kpi('Profit', signed(profit), sold.length && revenue > 0 ? `${Math.round(profit / revenue * 100)}% of sales` : 'No sales yet', tone(profit)) +
      kpi('If stock sells at list', signed(est), 'estimated profit');
    const c = { all: all.length, stock: stock.length, sold: sold.length };
    $('#chips').innerHTML = [['all', 'All'], ['stock', 'In stock'], ['sold', 'Sold']].map(([k, l]) => `<button type="button" data-filter="${k}" aria-pressed="${filter === k}">${l}<span>${c[k]}</span></button>`).join('');
  }
  const nameKey = it => String(it.name || '').toLowerCase().replace(/\s+/g, ' ').trim();
  // Units still in stock under the same name (size ignored), for "3 left" badges.
  function stockInfo() {
    const m = new Map();
    for (const i of items.values()) if (i.status !== 'sold') { const k = nameKey(i), g = m.get(k) || { n: 0, sizes: [] }; g.n++; if (i.size) g.sizes.push(i.size); m.set(k, g); }
    for (const g of m.values()) g.sizes.sort((x, y) => String(x).localeCompare(String(y), undefined, { numeric: true }));
    return m;
  }
  function rowHTML(it, info) {
    const sold = it.status === 'sold', owner = me.role === 'owner';
    const pr = sold ? profitOf(it) : (it.listPrice > 0 ? it.listPrice - it.cost : null);
    return `<article class="tr${selectMode ? ' selrow' + (selected.has(it.sku) ? ' picked' : '') : ''}" data-sku="${esc(it.sku)}">${selectMode ? `<label class="selbox"><input type="checkbox" data-sel="${esc(it.sku)}" ${selected.has(it.sku) ? 'checked' : ''} aria-label="Select ${esc(it.name)}"></label>` : ''}
      <div class="td-name"><b>${esc(it.name)}</b><div class="td-meta"><span class="chip code">${esc(codeOf(it))}</span>${condChip(it)}${it.category ? `<span>${esc(it.category)}</span>` : ''}${it.size ? `<span>Size ${esc(it.size)}</span>` : ''}
        ${sold ? `<span class="chip sold">Sold ${esc(shortDate(it.soldAt))}</span>` : `<span class="chip stock">In stock</span>${it.listPrice > 0 ? `<span>Listed ${fmt(it.listPrice)}</span>` : ''}`}</div>
        ${it.conditionNote ? `<div class="condnote">${esc(it.conditionNote)}</div>` : ''}${!sold && info && info.n > 1 ? `<div class="leftline"><b>${info.n} left in stock</b>${info.sizes.length ? ` · sizes ${info.sizes.map(esc).join(', ')}` : ''}</div>` : ''}</div>
      <div class="td-n"><span class="lbl-m">Bought for</span>${fmt(it.cost)}</div>
      <div class="td-n ${sold ? '' : 'dim'}"><span class="lbl-m">Sold for</span>${sold ? fmt(it.soldPrice) : '—'}</div>
      <div class="td-n ${sold ? tone(pr) : 'dim'}"><span class="lbl-m">${sold ? 'Profit' : 'Est. profit'}</span>${pr === null ? '—' : (sold ? '' : 'est. ') + signed(pr)}</div>
      <div class="td-act">${sold ? '' : '<button class="btn sm primary" type="button" data-act="sell">Sell now</button>'}<button class="btn sm" type="button" data-act="label">Label</button>
        ${owner ? '<button class="btn sm" type="button" data-act="edit">Edit</button>' : ''}
        ${owner && sold ? '<button class="btn sm ghost" type="button" data-act="undo">Undo sale</button>' : ''}</div></article>`;
  }
  function renderBulk() {
    const bar = $('#bulkBar'), btn = $('#selectBtn'); if (!bar) return;
    if (me && me.role !== 'owner') selectMode = false;
    btn.setAttribute('aria-pressed', selectMode ? 'true' : 'false'); btn.textContent = selectMode ? 'Done selecting' : 'Select items';
    $('#list').classList.toggle('selecting', selectMode);
    bar.hidden = !selectMode; if (!selectMode) return;
    const n = selected.size, picked = [...selected].map(k => items.get(k)).filter(Boolean), nSold = picked.filter(i => i.status === 'sold').length, nStock = n - nSold;
    const all = shown.length > 0 && n === shown.length;
    bar.innerHTML = `<label class="selall"><input type="checkbox" id="selAll" ${all ? 'checked' : ''}> <span>Select all ${shown.length} shown</span></label>
      <span class="selcount"><b>${n}</b> selected</span>
      <div class="bulkbtns">${nStock ? `<button class="btn sm" type="button" data-bulk="print">Print labels (${nStock})</button>` : ''}${nSold ? `<button class="btn sm" type="button" data-bulk="unsell">Undo ${nSold} sale${nSold === 1 ? '' : 's'}</button>` : ''}<button class="btn sm danger" type="button" data-bulk="delete" ${n ? '' : 'disabled'}>Delete${n ? ' ' + n : ''}</button></div>`;
    const sa = $('#selAll'); if (sa) sa.indeterminate = n > 0 && !all;
  }
  function openBulkDelete() {
    const picked = [...selected].map(k => items.get(k)).filter(Boolean), n = picked.length; if (!n) return;
    const nSold = picked.filter(i => i.status === 'sold').length, big = n >= 25;
    openModal(`<div class="stack"><h2>Delete ${n} item${n === 1 ? '' : 's'}?</h2>
      <p class="note">${n - nSold ? `${n - nSold} in stock` : ''}${n - nSold && nSold ? ' and ' : ''}${nSold ? `${nSold} sold (their sales also disappear from reports)` : ''} will be removed for good. This can’t be undone. ${cfg.billingGraceHours > 0 ? `Sales made in the last ${cfg.billingGraceHours} hours come off the bill; older sales stay billed.` : 'Billing history stays as it is.'}</p>
      ${big ? `<label class="field"><span>Type DELETE to confirm</span><input id="delConfirm" type="text" autocomplete="off" autocapitalize="characters" placeholder="DELETE"></label>` : ''}
      <div class="actions"><button class="btn danger" type="button" data-act="bulkdel" ${big ? 'disabled' : ''}>Delete ${n} item${n === 1 ? '' : 's'}</button><button class="btn ghost" type="button" data-act="close">Cancel</button></div></div>`, big ? '#delConfirm' : null);
  }
  async function bulkDeleteGo() {
    if (busy) return; busy = true; const skus = [...selected];
    try {
      const d = await api('/api/items/bulk-delete', { method: 'POST', body: { skus } });
      skus.forEach(k => items.delete(k)); selected.clear(); newLabels = newLabels.filter(k => items.get(k)); basket = basket.filter(l => items.get(l.sku));
      closeModal(); renderAll(); renderResult(); toast(`Deleted ${d.deleted} item${d.deleted === 1 ? '' : 's'}.`);
    } catch (e) { fail(e); }
    busy = false;
  }
  async function bulkUnsell() {
    if (busy) return; busy = true; const skus = [...selected].filter(k => items.get(k) && items.get(k).status === 'sold');
    try {
      const d = await api('/api/items/bulk-unsell', { method: 'POST', body: { skus } });
      d.items.forEach(i => items.set(i.sku, i)); selected.clear(); renderAll(); renderResult(); toast(`${d.items.length} sale${d.items.length === 1 ? '' : 's'} undone. The items are back in stock.`);
    } catch (e) { fail(e); }
    busy = false;
  }
  // ----- one row per product, sizes underneath -----
  function productGroups() {
    const m = new Map();
    for (const it of items.values()) { const k = it.product || it.sku; if (!m.has(k)) m.set(k, []); m.get(k).push(it); }
    return m;
  }
  function sizeTable(units) {
    const m = new Map();
    for (const u of units) { const k = sizeCode(u.size) || 'ONE'; const z = m.get(k) || { size: u.size, total: 0, left: 0, units: [] }; z.total++; if (u.status !== 'sold') { z.left++; z.units.push(u); } m.set(k, z); }
    return [...m.values()].sort((x, y) => sizeCmp(x.size, y.size));
  }
  const rangeFmt = vals => { const lo = Math.min(...vals), hi = Math.max(...vals); return lo === hi ? fmt(lo) : `${fmt(lo)}–${fmt(hi)}`; };
  function productRowHTML(units) {
    const owner = me.role === 'owner', head = units.slice().sort((a, b) => String(a.addedAt).localeCompare(String(b.addedAt)) || a.sku.localeCompare(b.sku))[0];
    const inStock = units.filter(u => u.status !== 'sold'), sold = units.filter(u => u.status === 'sold'), sz = sizeTable(units);
    const listed = inStock.filter(u => u.listPrice > 0).map(u => u.listPrice);
    const revenue = sum(sold, u => u.soldPrice || 0), realized = sum(sold, profitOf), est = sum(inStock.filter(u => u.listPrice > 0), u => u.listPrice - u.cost);
    const profitCell = sold.length ? `<div class="td-n ${tone(realized)}"><span class="lbl-m">Profit so far</span>${signed(realized)}</div>` : `<div class="td-n ${est ? '' : 'dim'}"><span class="lbl-m">Est. profit</span>${est ? 'est. ' + signed(est) : '—'}</div>`;
    const first = inStock[0] || head;
    return `<article class="tr prod" data-product="${esc(head.product || head.sku)}">
      <div class="td-name"><b>${esc(head.name)}</b><div class="td-meta"><span class="chip code">${esc(head.product || head.sku)}</span>${condChip(head)}${head.category ? `<span>${esc(head.category)}</span>` : ''}${listed.length ? `<span>Listed ${rangeFmt(listed)}</span>` : ''}</div>
        <div class="remain"><b>${inStock.length} of ${units.length} in stock</b>${sold.length ? ` · ${sold.length} sold` : ''}</div>
        <div class="sizes">${sz.map(z => `<span class="sz${z.left ? (z.left === 1 ? ' low' : '') : ' out'}"><span class="zn">${esc(z.size || 'One size')}</span><span class="zq">${z.left ? `<b>${z.left}</b> left of ${z.total}` : `Sold out · ${z.total} sold`}</span>${z.left ? `<button class="btn sm primary" type="button" data-act="sellsize" data-sku="${esc((z.units.find(u => !u.held) || z.units[0]).sku)}" aria-label="Sell one ${esc(head.name)} ${esc(z.size)}">Sell 1</button>` : ''}</span>`).join('')}</div></div>
      <div class="td-n"><span class="lbl-m">Bought for (each)</span>${rangeFmt(units.map(u => u.cost))}</div>
      <div class="td-n ${sold.length ? '' : 'dim'}"><span class="lbl-m">Sold so far</span>${sold.length ? fmt(revenue) : '—'}</div>
      ${profitCell}
      <div class="td-act"><button class="btn sm" type="button" data-act="addstock" data-sku="${esc(first.sku)}">Add stock</button>${inStock.length ? `<button class="btn sm" type="button" data-act="labels" data-sku="${esc(first.sku)}">Labels</button>` : ''}${owner ? `<button class="btn sm" type="button" data-act="editprod" data-sku="${esc(first.sku)}">Edit</button>` : ''}</div></article>`;
  }
  function renderList() {
    const box = $('#list');
    if (!items.size) { shown = []; selected.clear(); renderBulk(); box.innerHTML = `<div class="empty">${ic('box')}<b>No items yet</b><span>Add an item to create its QR label.</span><a class="btn primary" href="#add">Add an item</a></div>`; return; }
    const q = query.trim().toLowerCase();
    const matches = it => (!catSel || it.category === catSel) && (!q || [it.name, it.category, it.size, it.sku, codeOf(it), it.product].join(' ').toLowerCase().includes(q));
    const flat = filter === 'sold' || selectMode;
    if (!flat) {
      selected.clear(); shown = []; renderBulk();
      const hit = new Set(); for (const it of items.values()) if (matches(it)) hit.add(it.product || it.sku);
      let groups = [...productGroups()].filter(([k]) => hit.has(k)).map(([, u]) => u);
      if (filter === 'stock') groups = groups.filter(u => u.some(i => i.status !== 'sold'));
      const newest = u => u.reduce((t, i) => (String(i.addedAt) > t ? String(i.addedAt) : t), '');
      groups.sort((a, b) => filter === 'stock' ? nameKey(a[0]).localeCompare(nameKey(b[0])) : newest(b).localeCompare(newest(a)));
      box.innerHTML = groups.length
        ? `<div class="tr th"><div>Item and sizes</div><div class="r">Bought for (each)</div><div class="r">Sold so far</div><div class="r">Profit</div><div></div></div>` + groups.map(productRowHTML).join('')
        : `<div class="empty"><b>${filter === 'stock' && !q && !catSel ? 'Nothing in stock' : 'Nothing matches'}</b><span>${filter === 'stock' && !q && !catSel ? 'Add an item and it will show up here.' : 'Try a different name, category, size or code.'}</span></div>`;
      return;
    }
    const arr = [...items.values()].filter(it => matches(it) && (filter === 'all' || (filter === 'sold' ? it.status === 'sold' : it.status !== 'sold')));
    arr.sort((a, b) => filter === 'sold' ? String(b.soldAt || '').localeCompare(String(a.soldAt || ''))
      : filter === 'stock' ? nameKey(a).localeCompare(nameKey(b)) || sizeCmp(a.size, b.size) || a.sku.localeCompare(b.sku)
      : String(b.addedAt).localeCompare(String(a.addedAt)) || b.sku.localeCompare(a.sku));
    const info = stockInfo();
    shown = arr.map(i => i.sku); selected = new Set([...selected].filter(k => shown.includes(k))); renderBulk();
    box.innerHTML = arr.length
      ? `<div class="tr th"><div>Item</div><div class="r">Bought for</div><div class="r">Sold for</div><div class="r">Profit</div><div></div></div>` + arr.map(it => rowHTML(it, info.get(nameKey(it)))).join('')
      : `<div class="empty"><b>${filter === 'stock' && !q && !catSel ? 'Nothing in stock' : 'Nothing matches'}</b><span>${filter === 'stock' && !q && !catSel ? 'Add an item and it will show up here.' : 'Try a different name, category, size or code.'}</span></div>`;
  }
  function renderToday() {
    const day = new Date().toDateString();
    const sold = [...items.values()].filter(i => i.status === 'sold' && i.soldAt && new Date(i.soldAt).toDateString() === day);
    const p = sum(sold, profitOf), cust = new Set(sold.map(customerKey)).size;
    $('#today').innerHTML = `<div class="eyebrow">Today</div><div class="today-nums">
      <div class="wide"><div class="k">Profit</div><div class="v lg ${tone(p)}">${signed(p)}</div></div>
      <div><div class="k">Customers</div><div class="v">${cust}</div></div>
      <div><div class="k">Items / customer</div><div class="v">${cust ? (sold.length / cust).toFixed(1) : '—'}</div></div>
      <div><div class="k">Items sold</div><div class="v">${sold.length}</div></div>
      <div><div class="k">Sales</div><div class="v">${fmt(sum(sold, i => i.soldPrice || 0))}</div></div></div>`;
  }
  function renderRecent() {
    const sold = [...items.values()].filter(i => i.status === 'sold').sort((a, b) => String(b.soldAt).localeCompare(String(a.soldAt))).slice(0, 5);
    $('#recent').innerHTML = sold.length
      ? `<div class="feed">${sold.map(it => { const p = profitOf(it); return `<div class="feed-row"><div class="n">${esc(it.name)}</div><div class="p ${tone(p)}">${signed(p)}</div><div class="m">${it.size ? 'Size ' + esc(it.size) + ' · ' : ''}${fmt(it.soldPrice)}${it.tender ? ' · ' + esc((tenderLabel[it.tender] || it.tender).replace(' on my own terminal', '')) : ''} · ${esc(shortDate(it.soldAt))}</div></div>`; }).join('')}</div>`
      : '<p class="note">Sales you ring up appear here with their profit.</p>';
  }
  // Identical units (same name, size and condition) so "+1 same" can add another one.
  const sizeKey = it => String(it.size || '').toLowerCase().replace(/\s+/g, '').trim();
  // "Identical" means the same product bought the same way: name, category, size, condition, cost and list price. Only the code differs.
  const unitKey = it => [nameKey(it), String(it.category || '').toLowerCase(), sizeKey(it), it.condition || '', Number(it.cost).toFixed(2), Number(it.listPrice || 0).toFixed(2)].join('|');
  const inBasket = sku => basket.some(l => l.sku === sku);
  function poolFor(sku) {
    const it = items.get(sku); if (!it) return [];
    return [...items.values()].filter(i => i.status !== 'sold' && !i.held && !inBasket(i.sku) && unitKey(i) === unitKey(it)).sort((x, y) => x.sku.localeCompare(y.sku));
  }
  const customerKey = it => it.txnId || it.sku;
  function addToBasket(sku, price) {
    const it = items.get(sku); if (!it || it.status === 'sold' || inBasket(sku)) return false;
    basket.push({ sku, price: price !== undefined ? String(price) : (it.listPrice > 0 ? String(it.listPrice) : '') });
    notice = null; receipt = null; return true;
  }
  /* ----- tender, tax and card payments ----- */
  const taxPct = () => Number(cfg.taxRate) || 0;
  const taxFor = p => Math.round(p * taxPct()) / 100;
  const providersOn = () => (cfg && cfg.payments) || [];
  let tender = (() => { try { return localStorage.getItem('kz_tender') || 'cash'; } catch { return 'cash'; } })();
  let payProvider = '', payEmail = '', pending = null, payTimer = null, payBusy = false;
  const setTender = v => { tender = v; try { localStorage.setItem('kz_tender', v); } catch { /* private mode */ } };
  const tenderLabel = { cash: 'Cash', card: 'Card on my own terminal', other: 'Other', stripe: 'Card (Stripe)', square: 'Card (Square)' };
  const basketTotals = () => {
    const rows = basket.map(l => ({ it: items.get(l.sku), p: num(l.price) })).filter(r => r.it);
    const priced = rows.filter(r => r.p >= 0);
    const total = sum(priced, r => r.p), tax = sum(priced, r => taxFor(r.p));
    return { n: rows.length, total, tax, due: Math.round((total + tax) * 100) / 100, profit: sum(priced, r => r.p - r.it.cost), missing: rows.length - priced.length };
  };
  function updateTotals() {
    const t = basketTotals(), tot = $('#bkTotal'); if (!tot) return;
    tot.textContent = fmt(t.total); const tx = $('#bkTax'); if (tx) tx.textContent = fmt(t.tax); const du = $('#bkDue'); if (du) du.textContent = fmt(t.due);
    const pr = $('#bkProfit'); pr.textContent = t.missing ? '—' : signed(t.profit); pr.className = 'v ' + (t.missing ? '' : tone(t.profit));
    basket.forEach(l => { const el = $(`[data-profit="${CSS.escape(l.sku)}"]`), it = items.get(l.sku), p = num(l.price); if (el && it) { el.textContent = p >= 0 ? signed(p - it.cost) : '—'; el.className = 'rowprofit ' + (p >= 0 ? tone(p - it.cost) : ''); } });
  }
  const condChip = it => it.condition ? `<span class="chip cond ${it.condition === 'New' ? 'new' : 'used'}">${esc(it.condition)}</span>` : '';
  const chipsFor = it => `<span class="chip code">${esc(codeOf(it))}</span>${condChip(it)}${it.category ? `<span class="chip">${esc(it.category)}</span>` : ''}${it.size ? `<span class="chip">Size ${esc(it.size)}</span>` : ''}`;
  function tenderHTML() {
    const prov = providersOn(); if (tender === 'online' && !prov.length) setTender('cash');
    if (!payProvider || !prov.find(p => p.id === payProvider)) payProvider = prov[0] ? prov[0].id : '';
    const opts = [['cash', 'Cash'], ['card', 'Card · my terminal']]; if (prov.length) opts.push(['online', 'Card · QR link']);
    return `<div class="tender"><div class="seg" role="group" aria-label="How is the customer paying?">${opts.map(([k, l]) => `<button type="button" data-act="tender" data-v="${k}" aria-pressed="${tender === k}">${l}</button>`).join('')}</div>
      ${tender === 'online' ? `<div class="grid2 tender-opts">${prov.length > 1 ? `<label class="field"><span>Provider</span><select id="payProv">${prov.map(p => `<option value="${p.id}"${p.id === payProvider ? ' selected' : ''}>${esc(p.label)}</option>`).join('')}</select></label>` : ''}<label class="field"><span>Email the receipt to <em class="opt">optional</em></span><input id="payEmail" type="email" inputmode="email" value="${esc(payEmail)}" placeholder="customer@example.com"></label></div>` : ''}</div>`;
  }
  function payingHTML() {
    const pl = pending, n = pl.skus.length;
    return `<div class="panel paying"><div class="panel-head"><h3>Waiting for payment</h3><span class="chip">${esc(tenderLabel[pl.provider] || pl.provider)}</span></div>
      <div class="paygrid"><div class="payqr">${qrSvg(pl.url)}</div>
        <div class="paytext"><div class="v lg">${fmt(pl.amount)}</div><div class="note">${n} item${n === 1 ? '' : 's'}${pl.tax > 0 ? ` · includes ${fmt(pl.tax)} tax` : ''}</div>
          <p class="paystatus" id="payStatus" role="status">Ask the customer to scan this with their phone camera and pay. This screen updates by itself.</p>
          <div class="actions"><button class="btn" type="button" data-act="copylink">Copy link</button><button class="btn ghost" type="button" data-act="paycancel">Cancel payment</button></div>
          <p class="note">Those items are held for this customer until it is paid or canceled.</p></div></div></div>`;
  }
  function renderResult() {
    const box = $('#result'); let h = '';
    basket = basket.filter(l => items.get(l.sku) && items.get(l.sku).status !== 'sold');
    if (notice && notice.type === 'missing') {
      h += `<div class="panel notice"><div><b>No item with code ${esc(notice.code)}</b><div class="note">Check the label, or add it as a new item.</div></div><button class="btn primary sm" type="button" data-act="addmissing">Add new item</button></div>`;
    } else if (notice && notice.type === 'soldout') {
      h += `<div class="panel notice"><div><b>${esc(notice.it.name)}${notice.it.size ? ' · Size ' + esc(notice.it.size) : ''} is sold out</b><div class="note">Every unit in that size has been sold. Add stock if you restocked.</div></div></div>`;
    } else if (notice && notice.type === 'sold' && items.get(notice.sku)) {
      const it = items.get(notice.sku), p = profitOf(it);
      h += `<div class="panel notice"><div><b>${esc(it.name)}${it.size ? ' · Size ' + esc(it.size) : ''} is already sold</b><div class="note">${fmt(it.soldPrice)} on ${esc(shortDate(it.soldAt))} · profit ${signed(p)}</div></div>${me.role === 'owner' ? `<button class="btn sm" type="button" data-act="undo" data-sku="${esc(it.sku)}">Undo that sale</button>` : ''}</div>`;
    }
    if (receipt && !receipt.skus.some(k => items.get(k) && items.get(k).status === 'sold')) receipt = null;
    if (receipt) {
      const group = receipt.skus.map(s => items.get(s)).filter(i => i && i.status === 'sold'), n = group.length, p = sum(group, profitOf);
      h += `<div class="panel ticket done"><div class="ticket-top"><span class="tick">${ic('check')}</span><b>Sold ${n} item${n === 1 ? '' : 's'}</b>${receipt.via ? `<span class="note" style="margin-left:auto">${esc(receipt.via)}</span>` : ''}</div>
        <div class="ticket-body"><div class="rcpt">${group.map(i => `<div class="rcpt-row"><span>${esc(i.name)}${i.size ? ' · ' + esc(i.size) : ''}</span><b>${fmt(i.soldPrice || 0)}</b>${me.role === 'owner' ? `<button class="btn sm ghost" type="button" data-act="undo" data-sku="${esc(i.sku)}" data-back="1">Undo</button>` : ''}</div>`).join('')}</div>
          <dl class="figs"><div class="fig"><dt>Total</dt><dd>${fmt(sum(group, i => i.soldPrice || 0))}</dd></div><div class="fig"><dt>Profit</dt><dd class="${tone(p)}">${signed(p)}</dd></div></dl></div>
        <div class="ticket-foot"><button class="btn primary" type="button" data-act="next">Next customer</button></div></div>`;
    }
    if (pending) h += payingHTML();
    else if (basket.length) {
      const t = basketTotals();
      h += `<div class="panel basket"><div class="panel-head"><h3>Basket · ${t.n} item${t.n === 1 ? '' : 's'}</h3><button class="btn sm ghost" type="button" data-act="clear">Clear</button></div>
        <div class="bk-rows">${basket.map(l => { const it = items.get(l.sku), more = poolFor(l.sku).length, g = stockInfo().get(nameKey(it));
          return `<div class="bk-row"><div class="bk-main"><div class="bk-name">${esc(it.name)}</div><div class="bk-meta">${chipsFor(it)}${g && g.n > 1 ? `<span class="chip">${g.n} in stock</span>` : ''}<span class="note">cost ${fmt(it.cost)}</span></div></div>
            <label class="money bk-price"><input type="text" inputmode="decimal" data-price="${esc(l.sku)}" value="${esc(l.price)}" placeholder="Price" aria-label="Sale price for ${esc(it.name)}"></label>
            <div class="rowprofit" data-profit="${esc(l.sku)}"></div>
            <div class="bk-btns">${more ? `<button class="btn sm" type="button" data-act="same" data-sku="${esc(l.sku)}" title="Add another one just like it">+1 same</button>` : ''}<button class="btn sm ghost" type="button" data-act="remove" data-sku="${esc(l.sku)}" aria-label="Remove">✕</button></div></div>`; }).join('')}</div>
        <div class="bk-foot"><div class="bk-sum"><div><div class="k">Items</div><div class="v lg" id="bkTotal"></div></div>${taxPct() > 0 ? `<div><div class="k">Tax ${taxPct()}%</div><div class="v" id="bkTax"></div></div><div><div class="k">Collect</div><div class="v lg" id="bkDue"></div></div>` : ''}<div><div class="k">Profit</div><div class="v" id="bkProfit"></div></div></div>
          ${tenderHTML()}
          <button class="btn primary" type="button" data-act="${tender === 'online' ? 'payonline' : 'confirm'}" style="height:52px;padding:0 28px">${tender === 'online' ? 'Show payment QR' : 'Complete sale'}${t.n > 1 ? ` · ${t.n} items` : ''}</button></div></div>`;
    }
    box.innerHTML = h; updateTotals();
  }
  function focusBasket() {
    const blank = basket.find(l => !(num(l.price) >= 0));
    const el = blank ? $(`[data-price="${CSS.escape(blank.sku)}"]`) : null;
    if (el) { el.focus(); el.select(); } else if (matchMedia('(pointer: fine)').matches) $('#scan').focus();
  }
  function renderSuggest(q) {
    const box = $('#suggest'); q = q.trim().toLowerCase();
    if (q.length < 2 || findSku(q) || findVariant(q)) { box.hidden = true; box.innerHTML = ''; return; }
    const toks = q.split(/\s+/), groups = new Map();
    for (const it of items.values()) {
      if (it.status === 'sold' || inBasket(it.sku)) continue;
      const hay = `${it.name} ${it.category} ${it.size} ${it.condition}`.toLowerCase();
      if (!toks.every(t => hay.includes(t))) continue;
      const k = unitKey(it); const g = groups.get(k);
      if (g) g.n++; else groups.set(k, { it, n: 1 });
    }
    const list = [...groups.values()].slice(0, 8);
    box.hidden = false;
    box.innerHTML = list.length ? list.map(g => `<button type="button" class="sg" data-sku="${esc(g.it.sku)}"><span class="sg-n">${esc(g.it.name)}</span><span class="sg-m">${g.it.size ? 'Size ' + esc(g.it.size) + ' · ' : ''}${esc(g.it.condition || '')}${g.it.listPrice > 0 ? ' · ' + fmt(g.it.listPrice) : ''}</span><span class="chip">${g.n} left</span></button>`).join('') : '<div class="sg-none">Nothing in stock matches.</div>';
  }
  function renderLabelPreview() {
    if (!cfg) return;
    const prefix = cfg.skuPrefix || 'INV', code = `${prefix}-0000`;
    const list = num($('#fList').value);
    const sample = { sku: code, product: code, name: $('#fName').value.trim() || "Jordan 1 High OG 'Chicago'", size: $('#fSize').value.trim() || '10.5', listPrice: list >= 0 ? list : 320 };
    $('#labelPreview').innerHTML = labelHTML(sample, 'screen big').replace(`<div class="lsku">${esc(codeOf(sample))}</div>`, `<div class="lsku">${esc(prefix)}-····</div>`);
  }
  function renderNewLabels() {
    const arr = newLabels.map(s => items.get(s)).filter(Boolean), box = $('#newLabels');
    if (!arr.length) { box.innerHTML = ''; return; }
    const next = arr.find(i => i.status !== 'sold');
    box.innerHTML = `<div class="panel newlabels"><div class="panel-head"><h3>New labels · ${arr.length}</h3><div class="actions">${next ? `<button class="btn" type="button" data-act="sellnew" data-sku="${esc(next.sku)}">Ring up ${esc(codeOf(next))} now</button>` : ''}<button class="btn primary" type="button" data-act="printnew">${ic('print', 'sm')}Print these labels</button><button class="btn" type="button" data-act="pdfnew">Send as PDF to printer app</button></div></div>
      <div class="labels">${arr.map(it => tagHTML(it)).join('')}</div></div>`;
  }
  function renderCats() {
    const cats = [...new Set([...items.values()].map(i => i.category).filter(Boolean))].sort((x, y) => x.localeCompare(y));
    const dl = $('#catList'); if (dl) dl.innerHTML = cats.map(c => `<option value="${esc(c)}">`).join('');
    const sel = $('#catFilter'); if (!sel) return;
    if (catSel && !cats.includes(catSel)) catSel = '';
    sel.hidden = !cats.length;
    sel.innerHTML = `<option value="">All categories</option>` + cats.map(c => `<option value="${esc(c)}"${c === catSel ? ' selected' : ''}>${esc(c)}</option>`).join('');
  }
  function renderAll() { renderCats(); renderStats(); renderList(); renderToday(); renderRecent(); renderNewLabels(); if ($('#view-reports') && !$('#view-reports').hidden) renderReports(); }

  async function loadItems() { const d = await api('/api/items'); items.clear(); d.items.forEach(i => items.set(i.sku, i)); renderAll(); if (!$('#view-register').hidden) renderResult(); }
  window.__inventory = { reload: () => loadItems(), toast };

  /* ---------- register ---------- */
  function findVariant(code) {
    const m = String(code).trim().match(/^(.+)-([^-]+)$/); if (!m) return null;
    const prod = m[1].toLowerCase(), z = m[2].toUpperCase();
    const hits = [...items.values()].filter(i => (i.product || i.sku).toLowerCase() === prod && (sizeCode(i.size) || 'ONE') === z);
    return hits.length ? hits : null;
  }
  function findSku(code) { const c = code.trim().toLowerCase(); for (const [k, it] of items) if (k.toLowerCase() === c || (it.legacyCode && it.legacyCode.toLowerCase() === c)) return k; return null; }
  function lookup(code) {
    code = String(code).trim(); if (!code) return;
    $('#scan').value = ''; renderSuggest('');
    let sku = findSku(code);
    if (!sku) { // a size label: product code + size. Sell any unit of that size that is still in stock.
      const v = findVariant(code);
      if (v) {
        const free = v.filter(i => i.status !== 'sold' && !i.held && !inBasket(i.sku)).sort((a, b) => a.sku.localeCompare(b.sku));
        if (free.length) { addToBasket(free[0].sku); renderResult(); focusBasket(); return; }
        if (v.some(i => i.status !== 'sold')) { toast('Every one of that size is already in the basket.'); $('#scan').focus(); return; }
        notice = { type: 'soldout', it: v[0] }; receipt = null; renderResult(); $('#scan').focus(); return;
      }
    }
    if (!sku) {
      // not a code: try it as a name search, and add it straight away if exactly one kind of item matches
      const toks = code.toLowerCase().split(/\s+/), hits = [...items.values()].filter(i => i.status !== 'sold' && !inBasket(i.sku) && toks.every(t => `${i.name} ${i.category} ${i.size} ${i.condition}`.toLowerCase().includes(t)));
      const kinds = new Set(hits.map(unitKey));
      if (kinds.size === 1) { addToBasket(hits[0].sku); renderResult(); focusBasket(); return; }
      if (kinds.size > 1) { $('#scan').value = code; renderSuggest(code); return; }
      notice = { type: 'missing', code }; renderResult(); $('#scan').focus(); return;
    }
    const it = items.get(sku);
    if (it.status === 'sold') { notice = { type: 'sold', sku }; receipt = null; renderResult(); $('#scan').focus(); return; }
    if (inBasket(sku)) { toast('That one is already in the basket.'); $('#scan').focus(); return; }
    addToBasket(sku); renderResult(); focusBasket();
  }
  function stopPolling() { clearInterval(payTimer); payTimer = null; }
  function settled(d) { // a payment reached a final state
    const pl = d.payment;
    stopPolling(); pending = null;
    if (pl.status === 'paid') {
      (d.items || []).forEach(i => items.set(i.sku, i));
      receipt = { skus: pl.skus, txn: String(pl.id), via: `Paid by card online · ${tenderLabel[pl.provider] || pl.provider}` }; basket = []; notice = null;
      renderAll(); renderResult(); toast('Payment received. Sale recorded.');
    } else if (pl.status === 'paid_unfulfilled') { loadItems(); toast(pl.note || 'The customer paid but the sale could not be recorded. See Account.'); }
    else { loadItems(); toast(pl.status === 'expired' ? 'The payment link expired. The items are free again.' : 'Payment canceled. The items are free again.'); }
  }
  async function pollPayment() {
    if (!pending || payBusy) return; payBusy = true;
    try {
      const d = await api(`/api/payments/${pending.id}`);
      if (d.payment.status === 'pending') { pending = d.payment; const el = $('#payStatus'); if (el) el.textContent = 'Waiting for the customer to pay…'; } else settled(d);
    } catch (e) { const el = $('#payStatus'); if (el) el.textContent = 'Can’t reach the server right now. Still waiting…'; }
    payBusy = false;
  }
  function startPolling() { stopPolling(); payTimer = setInterval(pollPayment, 2500); }
  async function startOnlinePayment() {
    if (busy || pending || !basket.length) return;
    const lines = [];
    for (const l of basket) { const p = num(l.price); if (!(p > 0)) { toast('Enter a price above $0 for every item to pay by card.'); const el = $(`[data-price="${CSS.escape(l.sku)}"]`); if (el) el.focus(); return; } lines.push({ sku: l.sku, price: p }); }
    if (payEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payEmail)) { toast('That email address does not look right.'); return; }
    busy = true;
    try {
      const d = await api('/api/payments', { method: 'POST', body: { provider: payProvider, email: payEmail, lines } });
      pending = d.payment; startPolling(); renderResult();
    } catch (e) {
      if (e.status === 409 && e.data && e.data.item) { items.set(e.data.item.sku, e.data.item); basket = basket.filter(l => l.sku !== e.data.item.sku); renderAll(); renderResult(); toast(e.message + ' It was taken out of the basket.'); }
      else fail(e);
    }
    busy = false;
  }
  async function cancelPayment() {
    if (!pending || busy) return; busy = true;
    try { const d = await api(`/api/payments/${pending.id}`, { method: 'DELETE', body: {} }); settled(d); } catch (e) { fail(e); }
    busy = false; renderResult();
  }
  async function resumePayments() {
    try { const d = await api('/api/payments/pending'); if (d.payments.length && !pending) { pending = d.payments[0]; startPolling(); if (!$('#view-register').hidden) renderResult(); } } catch { /* not signed in yet */ }
  }
  async function checkout() {
    if (busy || !basket.length) return;
    const lines = [];
    for (const l of basket) { const p = num(l.price); if (!(p >= 0)) { toast('Enter a price for every item.'); const el = $(`[data-price="${CSS.escape(l.sku)}"]`); if (el) el.focus(); return; } lines.push({ sku: l.sku, price: p }); }
    busy = true;
    try {
      const d = await api('/api/checkout', { method: 'POST', body: { lines, tender: tender === 'online' ? 'card' : tender } });
      d.items.forEach(i => items.set(i.sku, i));
      receipt = { skus: d.items.map(i => i.sku), txn: d.txn, via: tenderLabel[tender === 'online' ? 'card' : tender] }; basket = []; notice = null;
      renderAll(); renderResult(); if (matchMedia('(pointer: fine)').matches) $('#scan').focus();
    } catch (e) {
      if (e.status === 409 && e.data && e.data.item) {
        // someone else sold that exact unit. If another unit of the same size is still in stock, swap it in; otherwise take it out.
        const gone = e.data.item; items.set(gone.sku, gone);
        const line = basket.find(l => l.sku === gone.sku), alt = [...items.values()].filter(i => i.status !== 'sold' && !i.held && !inBasket(i.sku) && (i.product || i.sku) === (gone.product || gone.sku) && (sizeCode(i.size) || 'ONE') === (sizeCode(gone.size) || 'ONE')).sort((a, b) => a.sku.localeCompare(b.sku))[0];
        if (line && alt) { line.sku = alt.sku; renderAll(); renderResult(); toast('One was just sold by someone else, so I switched to another in the same size. Check the basket and complete the sale again.'); }
        else { basket = basket.filter(l => l.sku !== gone.sku); renderAll(); renderResult(); toast('One of those was already sold and was taken out. Nothing was charged yet; check the basket.'); }
      }
      else fail(e);
    }
    busy = false;
  }
  // Undoes one item only. Other items sold in the same purchase stay sold.
  async function undoSale(sku, toBasket) {
    if (busy) return; busy = true;
    try {
      const d = await api(`/api/items/${encodeURIComponent(sku)}/unsell`, { method: 'POST', body: {} }); items.set(sku, d.item);
      notice = null;
      if (toBasket) { const keep = receipt; addToBasket(sku, d.item.listPrice > 0 ? d.item.listPrice : undefined); receipt = keep; }
      renderAll(); renderResult(); toast(toBasket ? 'Sale undone. The item is back in the basket.' : 'Sale undone. The item is back in stock.');
    }
    catch (e) { renderAll(); fail(e); }
    busy = false;
  }

  /* ---------- camera scanning ---------- */
  let camStream = null, camTimer = null;
  function stopCamera() { clearInterval(camTimer); camTimer = null; if (camStream) { camStream.getTracks().forEach(t => t.stop()); camStream = null; } }
  function zxingReader() {
    const hints = new Map();
    hints.set(ZXing.DecodeHintType.POSSIBLE_FORMATS, [ZXing.BarcodeFormat.QR_CODE, ZXing.BarcodeFormat.CODE_128]);
    hints.set(ZXing.DecodeHintType.TRY_HARDER, true);
    const r = new ZXing.MultiFormatReader(); r.setHints(hints); return r;
  }
  function decodeCanvas(canvas, reader) {
    try { return reader.decode(new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(new ZXing.HTMLCanvasElementLuminanceSource(canvas)))).getText(); } catch { return null; }
  }
  window.__decodeCanvas = c => decodeCanvas(c, zxingReader()); // used by the test script
  async function openCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { toast('Camera scanning needs a secure (https) connection.'); return; }
    openModal('<div class="stack"><h2>Scan with camera</h2><video id="camVideo" class="cam" playsinline muted></video><p class="note" id="camMsg">Point the camera at the QR code on the box.</p><div class="actions"><button class="btn" type="button" data-act="close">Cancel</button></div></div>');
    try { camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false }); }
    catch { $('#camMsg').textContent = 'Camera is blocked. Allow camera access in your browser settings, or type the code instead.'; return; }
    const v = $('#camVideo'); v.srcObject = camStream; await v.play().catch(() => {});
    let detector = null, reader = null;
    if ('BarcodeDetector' in window) { try { detector = new BarcodeDetector({ formats: ['qr_code', 'code_128'] }); } catch { detector = null; } }
    if (!detector) reader = zxingReader();
    const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true });
    let working = false;
    camTimer = setInterval(async () => {
      if (working || !v.videoWidth) return; working = true;
      try {
        let code = null;
        if (detector) { const f = await detector.detect(v); if (f.length) code = f[0].rawValue; }
        else { canvas.width = v.videoWidth; canvas.height = v.videoHeight; ctx.drawImage(v, 0, 0); code = decodeCanvas(canvas, reader); }
        if (code) { closeModal(); lookup(code); }
      } catch { /* keep trying */ }
      working = false;
    }, 250);
  }

  /* ---------- modals ---------- */
  function openLabel(sku) { const it = items.get(sku); if (it) openModal(`<div class="stack"><h2>Label</h2>${tagHTML(it, true)}<div class="actions"><button class="btn primary" type="button" data-act="printone" data-sku="${esc(sku)}">${ic('print', 'sm')}Print label</button><button class="btn ghost" type="button" data-act="close">Close</button></div></div>`); }
  function openEdit(sku, wholeProduct) {
    const it = items.get(sku); if (!it) return; deleteArmed = false;
    const prodUnits = [...items.values()].filter(i => (i.product || i.sku) === (it.product || it.sku)), left = prodUnits.filter(i => i.status !== 'sold').length;
    openModal(`<form id="editForm" class="stack" data-sku="${esc(sku)}"${wholeProduct ? ' data-whole="1"' : ''}><h2>${wholeProduct ? 'Edit item' : 'Edit unit'}</h2><span class="chip code" style="align-self:flex-start">${esc(wholeProduct ? it.product || sku : codeOf(it))}</span>
      <label class="field"><span>Item name</span><input id="eName" type="text" required value="${esc(it.name)}"></label>
      <label class="field"><span>Category</span><input id="eCat" type="text" list="catList" maxlength="40" value="${esc(it.category || '')}"></label>
      <label class="field"><span>Condition</span><select id="eCond"><option value="New"${it.condition !== 'Pre-owned' ? ' selected' : ''}>New</option><option value="Pre-owned"${it.condition === 'Pre-owned' ? ' selected' : ''}>Pre-owned</option></select></label>
      ${wholeProduct ? '' : `<label class="field"><span>Condition notes</span><input id="eCondNote" type="text" maxlength="300" value="${esc(it.conditionNote || '')}"></label>`}
      <div class="grid3">
        ${wholeProduct ? '' : `<label class="field"><span>Size</span><input id="eSize" type="text" value="${esc(it.size)}"></label>`}
        <label class="field"><span>Bought for</span><div class="money"><input id="eCost" type="text" inputmode="decimal" required value="${esc(it.cost)}"></div></label>
        <label class="field"><span>List price</span><div class="money"><input id="eList" type="text" inputmode="decimal" value="${it.listPrice > 0 ? esc(it.listPrice) : ''}"></div></label>
      </div>
      <div class="actions"><button class="btn primary" type="submit">Save</button><button class="btn ghost" type="button" data-act="close">Cancel</button><button class="btn danger sm" type="button" data-act="delete" style="margin-left:auto">${wholeProduct ? `Delete the ${left} in stock` : 'Delete unit'}</button></div>
      <p class="note">${wholeProduct ? 'Name, category, condition, bought-for and list price apply to every size still in stock. Sold items keep what they sold for and cost.' : 'Deleting a sold item doesn’t remove its sale from your usage count.'}</p></form>`, '#eName');
  }

  /* ---------- account ---------- */
  const monthName = m => { const [y, mo] = m.split('-').map(Number); return new Date(y, mo - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' }); };
  // Billing periods are the 1st-14th and the 15th-month end; each settles on the next 1st or 15th.
  function periodInfo(m) {
    const p = m.split('-').map(Number); if (p.length < 3) return { label: monthName(m), settle: '' };
    const [y, mo, d] = p, mon = new Date(y, mo - 1, 1).toLocaleDateString('en-US', { month: 'short' });
    const last = new Date(y, mo, 0).getDate(), next = d === 1 ? new Date(y, mo - 1, 15) : new Date(y, mo, 1);
    return { label: d === 1 ? `${mon} 1–14, ${y}` : `${mon} 15–${last}, ${y}`, settle: next.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) };
  }
  function pipelineHTML(pl) {
    if (!pl) return '';
    const open = pl.open;
    const body = pl.uncovered > 0
      ? `<div class="pipe-nums"><div><div class="k">In stock</div><div class="v">${pl.inStock}</div></div><div><div class="k">If it all sells</div><div class="v">${fmt(pl.full)}</div></div><div><div class="k">Prepay now</div><div class="v good">${fmt(pl.prepay)}</div></div></div>
         <p class="note">Prepay ${Math.round(pl.discount * 100)}% off and every item in stock is covered: ${pl.uncovered} sale${pl.uncovered === 1 ? '' : 's'} for ${fmt(pl.prepay)} instead of ${fmt(pl.full)} (you save ${fmt(pl.save)}). Nothing is marked sold. Each sale uses up a prepaid credit, and prepaid credits aren’t refundable.</p>
         ${open
           ? `<div class="reqrow"><span class="reqpill"><svg class="ic sm" aria-hidden="true"><use href="#i-check"/></svg>Requested</span><button class="btn danger" type="button" data-act="prepay-cancel">Cancel</button></div><p class="note">${fmt(open.amount)} for ${open.qty} items · ${esc(shortDate(open.at))}. Credits are added once payment is confirmed.</p>`
           : `<div class="actions"><button class="btn solid" type="button" data-act="prepay">Request prepay · ${fmt(pl.prepay)}</button></div>`}`
      : `<p class="note">${pl.inStock ? 'Every item in stock is already covered by prepaid credits.' : 'Nothing in stock right now.'}</p>${open ? `<div class="reqrow"><span class="reqpill"><svg class="ic sm" aria-hidden="true"><use href="#i-check"/></svg>Requested</span><button class="btn danger" type="button" data-act="prepay-cancel">Cancel</button></div><p class="note">${fmt(open.amount)} for ${open.qty} items.</p>` : ''}`;
    return `<div class="pipe"><div class="eyebrow">Billing pipeline</div>${pl.credits > 0 ? `<p class="note"><b>${pl.credits}</b> prepaid credit${pl.credits === 1 ? '' : 's'} left. Sales use these first.</p>` : ''}${body}</div>`;
  }
  function renderPaymentsCard() {
    const prov = providersOn(), box = $('#payStatusList'); if (!box) return;
    const row = (name, p, hook) => `<div class="lrow two"><div><div class="t">${name}</div><div class="s">${p ? `Connected${p.live ? '' : ' (test mode)'} · ${p.webhook ? 'instant confirmation on' : 'confirms by checking every few seconds'}` : 'Not connected'}</div></div><span class="chip ${p ? 'stock' : ''}">${p ? 'On' : 'Off'}</span></div>`;
    box.innerHTML = row('Stripe', prov.find(p => p.id === 'stripe')) + row('Square', prov.find(p => p.id === 'square'));
    $('#taxRate').value = taxPct() || '';
    $('#hookInfo').textContent = `Optional instant confirmation. Stripe webhook address: ${location.origin}/api/webhooks/stripe (event: checkout.session.completed). Square webhook address: ${location.origin}/api/webhooks/square (events: payment.updated, order.updated).`;
  }
  async function loadAttention() {
    const box = $('#attention'); if (!box) return;
    try {
      const d = await api('/api/payments/attention');
      box.innerHTML = d.payments.length ? `<div class="ledger">${d.payments.map(p => `<div class="lrow two"><div><div class="t">${fmt(p.refundDue || p.amount)} to refund · ${esc(tenderLabel[p.provider] || p.provider)} #${p.id}</div><div class="s">${esc(p.note || 'A card sale was undone or deleted here. The money is still with the customer’s payment in ' + (p.provider === 'stripe' ? 'Stripe' : 'Square') + '. Refund it there, then mark it done.')}</div></div><button class="btn sm" type="button" data-act="resolvepay" data-id="${p.id}">Mark refunded</button></div>`).join('')}</div>` : '<p class="note">Nothing to refund. When you undo or delete a card sale, it shows up here until you mark it refunded.</p>';
    } catch (e) { box.innerHTML = ''; }
  }
  async function loadAccount() {
    $('#labelMode').value = labelMode(); $('#labelType').value = labelType(); $('#labelShop').checked = showShop(); $('#labelPrice').checked = showPrice();
    const m = labelMode();
    $('#labelNote').textContent = m === 'roll' ? `Prints one ${cfg.labelWidthIn} × ${cfg.labelHeightIn} inch label per page. Choose your label printer in the print dialog.` : m === 'avery' ? 'Prints 30 labels per US Letter sheet (2.625 × 1 inch, Avery 5160 or 8160 size). Load the sticker sheet, set scale to 100% and margins to default in the print dialog.' : 'Prints a grid of labels on regular paper to cut out.';
    if (me.role !== 'owner') return;
    try {
      const u = await api('/api/usage');
      $('#rateLine').textContent = `${fmt(cfg.ratePerLog)} per item sold. Adding stock is free; an item is counted the first time it is marked sold.${cfg.billingGraceHours > 0 ? ` A sale that is undone or deleted within ${cfg.billingGraceHours} hours isn’t billed.` : ''}` + (cfg.monthlyCap > 0 ? ` Capped at ${fmt(cfg.monthlyCap)} per billing period.` : '') + (cfg.monthlyMinimum > 0 ? ` Minimum ${fmt(cfg.monthlyMinimum)} per billing period.` : '') + (cfg.importRatePerLog > 0 ? ` Already-sold items brought in by file import are ${fmt(cfg.importRatePerLog)} each.` : '');
      $('#pipeline').innerHTML = pipelineHTML(u.pipeline);
      $('#usageList').innerHTML = u.statements.map(s => `<div class="lrow"><div><div class="t">${esc(periodInfo(s.month).label)}${s.month === u.current ? ` <span class="chip stock" style="margin-left:6px">This period${periodInfo(s.month).settle ? ' · settles ' + esc(periodInfo(s.month).settle) : ''}</span>` : ''}</div><div class="s">${s.logs} item${s.logs === 1 ? '' : 's'} sold${s.credits ? ` (${s.credits} prepaid)` : ''}${s.imported ? ` (${s.imported} from import)` : ''}${s.note ? ' · ' + esc(s.note) : ''}</div></div>
        <div class="amt">${fmt(s.total)}</div>${s.csv === false ? '<span></span>' : `<a class="btn sm" href="/api/usage/${esc(s.month)}/logs.csv">Details</a>`}</div>`).join('');
      renderPaymentsCard(); loadAttention();
      const t = await api('/api/users');
      $('#teamList').innerHTML = t.users.map(x => `<div class="lrow two"><div><div class="t">${esc(x.name)}</div><div class="s">${esc(x.email)} · ${x.role}</div></div><div class="lbtns"><button class="btn sm" type="button" data-act="moduser" data-id="${x.id}">Modify</button>${x.role === 'owner' ? '' : `<button class="btn sm danger" type="button" data-act="rmuser" data-id="${x.id}">Remove</button>`}</div></div>`).join('');
      teamUsers = new Map(t.users.map(x => [String(x.id), x]));
    } catch (e) { fail(e); }
  }

  /* ---------- events ---------- */
  $('#scanForm').addEventListener('submit', e => { e.preventDefault(); lookup($('#scan').value); });
  $('#camBtn').addEventListener('click', openCamera);
  $('#scan').addEventListener('input', e => renderSuggest(e.target.value));
  $('#suggest').addEventListener('click', e => {
    const b = e.target.closest('.sg'); if (!b) return;
    $('#scan').value = ''; renderSuggest(''); addToBasket(b.dataset.sku); renderResult(); focusBasket();
  });
  $('#result').addEventListener('change', e => { if (e.target.id === 'payProv') payProvider = e.target.value; });
  $('#result').addEventListener('input', e => { if (e.target.id === 'payEmail') payEmail = e.target.value.trim(); });
  $('#result').addEventListener('click', e => {
    const b = e.target.closest('[data-act]'); if (!b) return; const a = b.dataset.act, sku = b.dataset.sku;
    if (a === 'confirm') checkout();
    else if (a === 'tender') { setTender(b.dataset.v); renderResult(); }
    else if (a === 'payonline') startOnlinePayment();
    else if (a === 'paycancel') cancelPayment();
    else if (a === 'copylink') { try { navigator.clipboard.writeText(pending.url).then(() => toast('Link copied.')); } catch { toast(pending.url); } }
    else if (a === 'clear') { basket = []; renderResult(); $('#scan').focus(); }
    else if (a === 'remove') { basket = basket.filter(l => l.sku !== sku); renderResult(); $('#scan').focus(); }
    else if (a === 'same') { const next = poolFor(sku)[0]; if (next) { const l = basket.find(x => x.sku === sku); addToBasket(next.sku, l ? l.price : undefined); renderResult(); focusBasket(); } }
    else if (a === 'next') { receipt = null; renderResult(); $('#scan').focus(); }
    else if (a === 'undo') undoSale(sku, b.dataset.back === '1');
    else if (a === 'addmissing') { notice = null; renderResult(); setRegMode('add'); }
  });
  $('#result').addEventListener('input', e => {
    const sku = e.target.dataset && e.target.dataset.price; if (!sku) return;
    const l = basket.find(x => x.sku === sku); if (l) { l.price = e.target.value; updateTotals(); }
  });
  $('#result').addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.dataset && e.target.dataset.price) { e.preventDefault(); checkout(); }
    if (e.key === 'Escape' && basket.length && e.target.dataset && e.target.dataset.price) { $('#scan').focus(); }
  });
  $('#pipeline').addEventListener('click', async e => {
    const b = e.target.closest('[data-act="prepay"], [data-act="prepay-cancel"]'); if (!b) return;
    const cancel = b.dataset.act === 'prepay-cancel';
    if (cancel && b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = 'Tap again to cancel'; return; }
    b.disabled = true;
    try {
      if (cancel) { await api('/api/prepay-request', { method: 'DELETE' }); toast('Request cancelled.'); }
      else { const d = await api('/api/prepay-request', { method: 'POST', body: {} }); toast(`Requested: ${fmt(d.request.amount)} for ${d.request.qty} items.`); }
      loadAccount();
    } catch (err) { b.disabled = false; fail(err); }
  });
  $('#selectBtn').addEventListener('click', () => { selectMode = !selectMode; selected.clear(); lastSel = null; renderList(); });
  $('#bulkBar').addEventListener('change', e => {
    if (e.target.id === 'selAll') { selected = e.target.checked ? new Set(shown) : new Set(); renderList(); }
  });
  $('#bulkBar').addEventListener('click', e => {
    const b = e.target.closest('[data-bulk]'); if (!b) return;
    if (b.dataset.bulk === 'delete') openBulkDelete();
    else if (b.dataset.bulk === 'unsell') bulkUnsell();
    else if (b.dataset.bulk === 'print') labelsAction([...selected].filter(k => items.get(k) && items.get(k).status !== 'sold').sort());
  });
  function toggleSel(sku, on, range) {
    if (range && lastSel && shown.includes(lastSel)) { const a = shown.indexOf(lastSel), b = shown.indexOf(sku); shown.slice(Math.min(a, b), Math.max(a, b) + 1).forEach(k => on ? selected.add(k) : selected.delete(k)); }
    else if (on) selected.add(sku); else selected.delete(sku);
    lastSel = sku;
  }
  $('#list').addEventListener('click', e => {
    if (!selectMode) return;
    const row = e.target.closest('.tr[data-sku]'); if (!row) return;
    if (e.target.closest('button, a')) return;
    const cb = e.target.closest('[data-sel]');
    const sku = row.dataset.sku, on = cb ? cb.checked : !selected.has(sku);
    if (!cb) e.preventDefault();
    toggleSel(sku, on, e.shiftKey); renderList();
  }, true);
  document.addEventListener('input', e => { if (e.target.id === 'delConfirm') { const b = $('#modal [data-act="bulkdel"]'); if (b) b.disabled = e.target.value.trim() !== 'DELETE'; } });
  $('#catFilter').addEventListener('change', e => { catSel = e.target.value; renderList(); });
  $('#chips').addEventListener('click', e => { const b = e.target.closest('[data-filter]'); if (b) { filter = b.dataset.filter; renderStats(); renderList(); } });
  $('#search').addEventListener('input', e => { query = e.target.value; renderList(); });
  $('#list').addEventListener('click', e => {
    const b = e.target.closest('[data-act]'); if (!b) return; const sku = b.closest('[data-sku]').dataset.sku;
    if (b.dataset.act === 'sellsize') { sellFromInventory(sku); return; }
    if (b.dataset.act === 'editprod') { openEdit(sku, true); return; }
    if (b.dataset.act === 'labels') { const it = items.get(sku); if (it) labelsAction([...items.values()].filter(i => (i.product || i.sku) === (it.product || it.sku) && i.status !== 'sold').map(i => i.sku).sort()); return; }
    if (b.dataset.act === 'addstock') { startAddStock(sku); return; }
    if (b.dataset.act === 'label') openLabel(sku); else if (b.dataset.act === 'edit') openEdit(sku); else if (b.dataset.act === 'undo') undoSale(sku);
    else if (b.dataset.act === 'sell') sellFromInventory(sku);
  });
  function startAddStock(sku) {
    const it = items.get(sku); if (!it) return;
    setAddMode('manual'); if (location.hash !== '#add') location.hash = 'add';
    setTimeout(() => {
      $('#fName').value = it.name; $('#fCat').value = it.category || ''; $('#fCond').value = it.condition || 'New'; $('#fCondNote').value = ''; $('#fCost').value = it.cost; $('#fList').value = it.listPrice > 0 ? it.listPrice : '';
      resetSizeRows(); updateAddNote(); renderLabelPreview(); $('#fSize').focus();
      toast(`Adding stock to ${it.name}. Enter the sizes and quantities.`);
    }, 60);
  }
  function sellFromInventory(sku) {
    if (!items.get(sku)) return;
    addToBasket(sku); regMode = 'sell';
    if (location.hash === '#register') { route(); } else location.hash = 'register';
    setTimeout(focusBasket, 80);
  }
  $('#printStock').addEventListener('click', () => labelsAction([...items.values()].filter(i => i.status !== 'sold').sort((a, b) => a.sku.localeCompare(b.sku)).map(i => i.sku)));
  $('#newLabels').addEventListener('click', e => {
    if (e.target.closest('[data-act="printnew"]')) labelsAction(newLabels);
    if (e.target.closest('[data-act="pdfnew"]')) labelChoice(newLabels);
    const s = e.target.closest('[data-act="sellnew"]');
    if (s && items.get(s.dataset.sku)) { newLabels.filter(k => items.get(k) && items.get(k).status !== 'sold').forEach(k => addToBasket(k)); setRegMode('sell'); renderResult(); focusBasket(); }
  });

  $('#modal').addEventListener('click', async e => {
    if (e.target.id === 'modal') { closeModal(); return; }
    const b = e.target.closest('[data-act]'); if (!b) return;
    if (b.dataset.act === 'close') closeModal();
    else if (b.dataset.act === 'lcshare') shareLabelFile();
    else if (b.dataset.act === 'lcsave') saveLabelFile();
    else if (b.dataset.act === 'lcprint') { const k = labelChoice.skus; closeModal(); printLabels(k); }
    else if (b.dataset.act === 'bulkdel') bulkDeleteGo();
    else if (b.dataset.act === 'printone') { const s = b.dataset.sku; closeModal(); labelsAction([s]); }
    else if (b.dataset.act === 'delete') {
      const sku = $('#editForm').dataset.sku;
      if (!deleteArmed) { deleteArmed = true; b.textContent = 'Tap again to delete'; return; }
      if ($('#editForm').dataset.whole) {
        const it = items.get(sku), ids = [...items.values()].filter(i => (i.product || i.sku) === (it.product || it.sku) && i.status !== 'sold').map(i => i.sku);
        try { await api('/api/items/bulk-delete', { method: 'POST', body: { skus: ids } }); ids.forEach(k => items.delete(k)); newLabels = newLabels.filter(k => !ids.includes(k)); basket = basket.filter(l => !ids.includes(l.sku)); renderResult(); closeModal(); renderAll(); toast(`Deleted ${ids.length} in stock.`); } catch (err) { fail(err); }
        return;
      }
      try { await api(`/api/items/${encodeURIComponent(sku)}`, { method: 'DELETE' }); items.delete(sku); newLabels = newLabels.filter(s => s !== sku); basket = basket.filter(l => l.sku !== sku); renderResult(); closeModal(); renderAll(); toast('Item deleted.'); } catch (err) { fail(err); }
    }
  });
  $('#modal').addEventListener('submit', async e => {
    if (e.target.id !== 'editForm') return; e.preventDefault();
    const sku = e.target.dataset.sku, cost = num($('#eCost').value), lr = $('#eList').value.trim(), list = lr === '' ? null : num(lr);
    if (!(cost >= 0)) { toast('Enter what you bought it for as a number.'); return; }
    if (list !== null && !(list >= 0)) { toast('List price must be a number, or leave it empty.'); return; }
    const whole = !!e.target.dataset.whole, body = { name: $('#eName').value.trim(), category: $('#eCat').value.trim(), condition: $('#eCond').value, cost, listPrice: list };
    if (whole) body.scope = 'product'; else { body.size = $('#eSize').value.trim(); body.conditionNote = $('#eCondNote').value.trim(); }
    try { const d = await api(`/api/items/${encodeURIComponent(sku)}`, { method: 'PATCH', body }); items.set(sku, d.item); (d.items || []).forEach(i => items.set(i.sku, i)); closeModal(); renderAll(); toast('Saved.'); } catch (err) { fail(err); }
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#modal').hidden) closeModal(); });

  function updateAddNote() {
    const cost = num($('#fCost').value), list = num($('#fList').value), qty = sizeRowsData().reduce((t, v) => t + v.qty, 0) || 1;
    $('#addPreview').textContent = cost >= 0 && list >= 0 ? `At ${fmt(list)} you’d make ${fmt(list - cost)} per item${qty > 1 ? `, ${fmt((list - cost) * qty)} across ${qty}` : ''}.`
      : `Adding stock is free. You’re only counted when an item is marked sold.`;
  }
  ['#fCost', '#fList'].forEach(s => $(s).addEventListener('input', updateAddNote));
  // "XS-2/M-3" in a size box means 2 XS and 3 M (clothing sizes only, so 10.5 or 32x30 are never read as quantities)
  const SIZE_ONE = /^(XXXS|XXS|XS|S|M|L|XL|XXL|XXXL|2XL|3XL|4XL|OS)\s*(?:[-:=x×]|\s)\s*(\d{1,3})$/i;
  function parseSizeList(text) {
    const parts = String(text || '').split(/[\/,;|]+|\s+and\s+|\s{2,}/i).map(x => x.trim()).filter(Boolean); if (!parts.length) return null;
    const out = new Map();
    for (const p of parts) { const m = p.match(SIZE_ONE); if (!m) return null; const z = m[1].toUpperCase(); out.set(z, (out.get(z) || 0) + Number(m[2])); }
    return [...out].map(([size, qty]) => ({ size, qty }));
  }
  function sizeRowsData() {
    const out = [];
    for (const r of $$('#sizeRows .sizerow')) {
      const sz = r.querySelector('input[type=text]'), q = r.querySelector('input[type=number]'), list = parseSizeList(sz.value);
      q.disabled = !!list; r.classList.toggle('short', !!list);
      if (list) list.forEach(x => out.push({ size: x.size, qty: x.qty, blank: false }));
      else out.push({ size: sz.value.trim(), qty: Math.max(1, Math.min(100, parseInt(q.value, 10) || 1)), blank: !sz.value.trim() });
    }
    // the same size in two rows counts together
    const m = new Map(); for (const v of out) { const k = v.size.toLowerCase().replace(/\s+/g, ''); if (m.has(k)) m.get(k).qty += v.qty; else m.set(k, { ...v }); }
    return [...m.values()];
  }
  function updateSizeHint() {
    const el = $('#sizeHint'); if (!el) return; const v = sizeRowsData(), total = v.reduce((t, x) => t + x.qty, 0);
    el.textContent = `Adding ${total} item${total === 1 ? '' : 's'}${v.some(x => x.size) ? ': ' + v.map(x => `${x.size || 'no size'} ×${x.qty}`).join(', ') : ''}. Each size gets its own count.`;
  }
  function resetSizeRows() { const rows = $$('#sizeRows .sizerow'); rows.slice(1).forEach(r => r.remove()); $('#fSize').value = ''; $('#fQty').value = '1'; $('#fQty').disabled = false; updateSizeHint(); }
  $('#addSizeRow').addEventListener('click', () => {
    const row = document.createElement('div'); row.className = 'sizerow';
    row.innerHTML = '<input type="text" placeholder="Size" aria-label="Size"><input type="number" min="1" max="100" step="1" value="1" aria-label="Quantity"><button type="button" class="btn sm ghost rmsize" aria-label="Remove this size">✕</button>';
    $('#sizeRows').appendChild(row); row.querySelector('input').focus(); updateAddNote(); updateSizeHint();
  });
  $('#sizeRows').addEventListener('click', e => { const b = e.target.closest('.rmsize'); if (b) { b.closest('.sizerow').remove(); updateAddNote(); updateSizeHint(); } });
  $('#sizeRows').addEventListener('input', () => { updateAddNote(); renderLabelPreview(); updateSizeHint(); });
  ['#fName', '#fSize', '#fList'].forEach(s => $(s).addEventListener('input', renderLabelPreview));
  $('#addForm').addEventListener('submit', async e => {
    e.preventDefault(); if (busy) return;
    const cost = num($('#fCost').value), lr = $('#fList').value.trim(), list = lr === '' ? null : num(lr), variants = sizeRowsData(), qty = variants.reduce((t, v) => t + v.qty, 0);
    if (variants.length > 1 && variants.some(v => v.blank)) { toast('Enter a size for every row, or remove the empty one.'); return; }
    if (new Set(variants.map(v => v.size.toLowerCase().replace(/\s+/g, ''))).size < variants.length) { toast('Each size can only appear once. Combine the quantities.'); return; }
    if (qty > 200) { toast('Add up to 200 items at a time.'); return; }
    if (!$('#fName').value.trim()) { toast('Enter the item name.'); return; }
    if (!(cost >= 0)) { toast('Enter what you bought it for as a number.'); $('#fCost').focus(); return; }
    if (list !== null && !(list >= 0)) { toast('List price must be a number, or leave it empty.'); return; }
    busy = true; $('#addBtn').disabled = true;
    try {
      const d = await api('/api/items', { method: 'POST', body: { name: $('#fName').value.trim(), variants: variants.map(v => ({ size: v.size, qty: v.qty })), category: $('#fCat').value.trim(), condition: $('#fCond').value, conditionNote: $('#fCondNote').value.trim(), cost, listPrice: list } });
      d.items.forEach(i => items.set(i.sku, i)); newLabels = d.items.map(i => i.sku);
      const bySize = variants.map(v => (v.size ? `${v.size} ×${v.qty}` : `×${v.qty}`)).join(', ');
      toast(`Added ${qty} to ${$('#fName').value.trim()} (${d.product}): ${bySize}.`);
      $('#fName').value = ''; resetSizeRows(); $('#fCondNote').value = ''; $('#fCost').value = ''; $('#fList').value = ''; updateAddNote(); renderLabelPreview(); $('#fName').focus();
    } catch (err) { fail(err); }
    busy = false; $('#addBtn').disabled = false; renderAll();
  });

  $('#labelMode').addEventListener('change', e => { setPref('labelMode', e.target.value); loadAccount(); });
  $('#labelType').addEventListener('change', e => { setPref('labelType', e.target.value); renderNewLabels(); renderLabelPreview(); loadAccount(); });
  $('#labelShop').addEventListener('change', e => { setPref('labelShop', e.target.checked ? '1' : '0'); renderNewLabels(); renderLabelPreview(); });
  $('#labelPrice').addEventListener('change', e => { setPref('labelPrice', e.target.checked ? '1' : '0'); renderNewLabels(); renderLabelPreview(); });
  $('#pwForm').addEventListener('submit', async e => {
    e.preventDefault();
    try { await api('/api/password', { method: 'POST', body: { current: $('#pCur').value, next: $('#pNew').value } }); e.target.reset(); toast('Password changed.'); } catch (err) { fail(err); }
  });
  $('#taxForm').addEventListener('submit', async e => {
    e.preventDefault();
    try { const d = await api('/api/settings', { method: 'PATCH', body: { taxRate: $('#taxRate').value.trim() || 0 } }); cfg.taxRate = d.taxRate; toast(`Sales tax set to ${d.taxRate}%.`); renderResult(); } catch (err) { fail(err); }
  });
  $('#attention').addEventListener('click', async e => {
    const b = e.target.closest('[data-act="resolvepay"]'); if (!b) return;
    try { await api(`/api/payments/${b.dataset.id}/resolve`, { method: 'POST', body: {} }); loadAttention(); } catch (err) { fail(err); }
  });
  $('#teamForm').addEventListener('submit', async e => {
    e.preventDefault();
    try { await api('/api/users', { method: 'POST', body: { name: $('#tName').value, email: $('#tEmail').value, password: $('#tPass').value } }); e.target.reset(); toast('Staff login added.'); loadAccount(); } catch (err) { fail(err); }
  });
  $('#teamList').addEventListener('click', async e => {
    const m = e.target.closest('[data-act="moduser"]');
    if (m) { openTeamEdit(teamUsers.get(m.dataset.id)); return; }
    const b = e.target.closest('[data-act="rmuser"]'); if (!b) return;
    if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = 'Tap again to remove'; return; }
    try { await api(`/api/users/${b.dataset.id}`, { method: 'DELETE' }); toast('Removed.'); loadAccount(); } catch (err) { fail(err); }
  });
  let teamUsers = new Map();
  function openTeamEdit(u) {
    if (!u) return;
    openModal(`<form id="teamEdit" class="stack" data-id="${u.id}" autocomplete="off"><h2>Modify ${esc(u.name)}</h2><span class="chip code" style="align-self:flex-start">${u.role === 'owner' ? 'Owner' : 'Staff'}</span>
      <label class="field"><span>Name</span><input id="uName" type="text" required maxlength="80" value="${esc(u.name)}"></label>
      <label class="field"><span>Email</span><input id="uEmail" type="email" required value="${esc(u.email)}"></label>
      <p class="note">To change a password, the person signs in and uses Change password under Account.</p>
      <div class="actions"><button class="btn primary" type="submit">Save</button><button class="btn ghost" type="button" data-act="close">Cancel</button></div></form>`, '#uName');
  }
  document.addEventListener('submit', async e => {
    if (e.target.id !== 'teamEdit') return; e.preventDefault();
    const id = e.target.dataset.id;
    try { await api(`/api/users/${id}`, { method: 'PATCH', body: { name: $('#uName').value, email: $('#uEmail').value } }); closeModal(); toast('Saved.'); loadAccount(); } catch (err) { fail(err); }
  });
  const logout = async () => { try { await api('/api/logout', { method: 'POST', body: {} }); } catch { /* ignore */ } showLogin(); };
  $('#logout').addEventListener('click', logout); $('#logout2').addEventListener('click', logout);
  $('#loginForm').addEventListener('submit', async e => {
    e.preventDefault(); $('#loginErr').hidden = true;
    try { await api('/api/login', { method: 'POST', body: { email: $('#lEmail').value, password: $('#lPass').value } }); $('#lPass').value = ''; await start(); }
    catch (err) { $('#loginErr').textContent = err.message; $('#loginErr').hidden = false; }
  });

  /* ---------- reports ---------- */
  const fmt0 = n => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(n);
  const signed0 = n => (n > 0 ? '+' : n < 0 ? '−' : '') + fmt0(Math.abs(n));
  let repTab = 'overview', repRange = 'all';
  const DAY = 864e5;
  const startOfDay = d => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
  const pct = n => (n === null || !Number.isFinite(n) ? '—' : (n * 100).toFixed(1) + '%');
  const compact = n => { const a = Math.abs(n), s = n < 0 ? '−' : ''; return a >= 1000 ? `${s}$${(a / 1000).toFixed(a >= 10000 ? 0 : 1)}k` : `${s}$${Math.round(a)}`; };
  const dayLabel = d => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  function repWindow() {
    const today = startOfDay(new Date()); let from = null, to = null;
    if (repRange === '7') from = new Date(today - 6 * DAY);
    else if (repRange === '30') from = new Date(today - 29 * DAY);
    else if (repRange === 'month') from = new Date(today.getFullYear(), today.getMonth(), 1);
    else if (repRange === 'lastmonth') { from = new Date(today.getFullYear(), today.getMonth() - 1, 1); to = new Date(today.getFullYear(), today.getMonth(), 0, 23, 59, 59, 999); }
    else if (repRange === 'year') from = new Date(today.getFullYear(), 0, 1);
    else if (repRange === 'custom') { const f = $('#repFrom').value, t = $('#repTo').value; from = f ? new Date(f + 'T00:00:00') : null; to = t ? new Date(t + 'T23:59:59.999') : null; }
    return { from, to };
  }
  const inWin = (iso, w) => { if (!iso) return false; const t = new Date(iso).getTime(); return (!w.from || t >= w.from.getTime()) && (!w.to || t <= w.to.getTime()); };
  const itemProfit = it => (it.soldPrice || 0) - (it.cost || 0);
  function summarize(list, boughtList) {
    const revenue = sum(list, i => i.soldPrice || 0), cost = sum(list, i => i.cost);
    const profit = revenue - cost, spent = sum(boughtList, i => i.cost);
    return { sold: list.length, revenue, soldCost: cost, profit, bought: boughtList.length, spent,
      margin: revenue > 0 ? profit / revenue : null, markup: cost > 0 ? profit / cost : null, avgSale: list.length ? revenue / list.length : null,
      avgProfit: list.length ? profit / list.length : null, cash: revenue - spent,
      customers: new Set(list.map(customerKey)).size, perCust: list.length ? list.length / new Set(list.map(customerKey)).size : null, avgBasket: list.length ? revenue / new Set(list.map(customerKey)).size : null };
  }
  function buckets(kind, w, all) {
    const stamps = []; all.forEach(i => { if (i.addedAt) stamps.push(new Date(i.addedAt)); if (i.soldAt) stamps.push(new Date(i.soldAt)); });
    if (!stamps.length) return [];
    const first = w.from || new Date(Math.min(...stamps)), last = w.to && w.to < new Date() ? w.to : new Date();
    const stepDays = kind === 'weekly' ? 7 : 1, cap = kind === 'weekly' ? 26 : 31;
    let s = startOfDay(first);
    if (kind === 'weekly') s = new Date(s.getFullYear(), s.getMonth(), s.getDate() - ((s.getDay() + 6) % 7)); // Monday, calendar math so daylight saving can't shift it
    const out = [];
    for (let d = s; d <= last; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + stepDays)) out.push({ from: d, to: new Date(d.getFullYear(), d.getMonth(), d.getDate() + stepDays, 0, 0, 0, -1) });
    const trimmed = out.length > cap;
    const use = out.slice(-cap);
    use.forEach(b => {
      const bw = { from: b.from, to: b.to };
      b.stats = summarize(all.filter(i => i.status === 'sold' && inWin(i.soldAt, bw)), all.filter(i => inWin(i.addedAt, bw)));
      b.label = dayLabel(b.from); b.long = kind === 'weekly' ? `Week of ${dayLabel(b.from)}` : b.from.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
    });
    use.trimmed = trimmed; return use;
  }
  function chartSVG(bs, title) {
    const W = 720, H = 230, L = 46, R = 8, T = 14, B = 28, iw = W - L - R, ih = H - T - B;
    const vals = bs.map(b => b.stats.profit), lo = Math.min(0, ...vals), hi = Math.max(0, ...vals), span = (hi - lo) || 1;
    const y = v => T + ih - ((v - lo) / span) * ih, slot = iw / bs.length, bw = Math.min(40, Math.max(4, slot * 0.62));
    const ticks = [lo, lo + span / 2, hi].filter((v, i, a) => a.indexOf(v) === i);
    const every = Math.ceil(bs.length / 9);
    let g = '';
    ticks.forEach(v => { g += `<line class="gl" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${compact(v)}</text>`; });
    g += `<line class="zl" x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}"/>`;
    bs.forEach((b, i) => {
      const v = b.stats.profit, cx = L + slot * i + slot / 2, top = Math.min(y(v), y(0)), h = Math.max(2, Math.abs(y(v) - y(0)));
      g += `<g><rect class="hit" data-i="${i}" x="${L + slot * i}" y="${T}" width="${slot}" height="${ih}"/><rect class="bar ${v < 0 ? 'neg' : 'pos'}" x="${cx - bw / 2}" y="${top}" width="${bw}" height="${h}" rx="3" pointer-events="none"/></g>`;
      if (i % every === 0 || i === bs.length - 1) g += `<text x="${cx}" y="${H - 8}" text-anchor="middle">${esc(b.label)}</text>`;
    });
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}">${g}</svg>`;
  }
  /* ---------- days on shelf ---------- */
  const dayNum = iso => { const d = new Date(iso); return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000); };
  const daysBetween = (a, b) => (a && b ? Math.max(0, dayNum(b) - dayNum(a)) : 0);
  const median = arr => { if (!arr.length) return null; const s = arr.slice().sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const avg = arr => (arr.length ? arr.reduce((x, y) => x + y, 0) / arr.length : null);
  const dLabel = d => (d === null ? '—' : `${Math.round(d)} day${Math.round(d) === 1 ? '' : 's'}`);
  function shelfHTML(all, soldIn, row) {
    const nowIso = new Date().toISOString();
    const stock = all.filter(i => i.status !== 'sold').map(i => ({ it: i, d: daysBetween(i.addedAt, nowIso) })).sort((x, y) => y.d - x.d);
    const sold = soldIn.map(i => ({ it: i, d: daysBetween(i.addedAt, i.soldAt) }));
    const ages = stock.map(x => x.d), toSell = sold.map(x => x.d);
    const stuck = stock.filter(x => x.d > 60);
    const oldest = stock[0];
    const bands = [[0, 14, '0 to 14 days'], [15, 30, '15 to 30 days'], [31, 60, '31 to 60 days'], [61, 90, '61 to 90 days'], [91, Infinity, 'Over 90 days']]
      .map(([lo, hi, label]) => { const l = stock.filter(x => x.d >= lo && x.d <= hi); return { label, n: l.length, cost: sum(l, x => x.it.cost), value: sum(l, x => x.it.listPrice > 0 ? x.it.listPrice : 0), old: lo >= 61 }; });
    const maxN = Math.max(1, ...bands.map(b => b.n));
    const info = stockInfo();
    const groups = new Map();
    for (const x of sold) { const k = nameKey(x.it), g = groups.get(k) || { name: x.it.name, n: 0, days: [], profit: 0 }; g.n++; g.days.push(x.d); g.profit += itemProfit(x.it); groups.set(k, g); }
    const hot = [...groups.entries()].map(([k, g]) => ({ ...g, avgD: avg(g.days), left: info.get(k) ? info.get(k).n : 0 })).sort((p, q) => q.n - p.n || p.avgD - q.avgD).slice(0, 10);
    const slowNames = new Map();
    for (const x of stock) { const k = nameKey(x.it), g = slowNames.get(k) || { name: x.it.name, n: 0, oldest: 0, cost: 0 }; g.n++; g.cost += x.it.cost; g.oldest = Math.max(g.oldest, x.d); slowNames.set(k, g); }
    const w2 = repWindow(), soldKeys = new Set(sold.map(x => nameKey(x.it)));
    const cold = [...slowNames.entries()].filter(([k]) => !soldKeys.has(k)).map(([, g]) => g).sort((p, q) => q.oldest - p.oldest).slice(0, 10);
    const sub = x => `${x.it.size ? 'Size ' + esc(x.it.size) + ' · ' : ''}${esc(x.it.sku)} · ${fmt(x.it.cost)} paid${x.it.condition ? ' · ' + esc(x.it.condition) : ''}`;
    return `
      <div class="rcards">
        <div class="rcard"><span class="k">Avg days to sell</span><span class="v">${dLabel(avg(toSell))}</span><span class="n">${sold.length ? `${sold.length} item${sold.length === 1 ? '' : 's'} sold in this period${median(toSell) !== null ? ` · typical ${dLabel(median(toSell))}` : ''}` : 'nothing sold in this period'}</span></div>
        <div class="rcard"><span class="k">Avg time on shelf</span><span class="v">${dLabel(avg(ages))}</span><span class="n">${stock.length} in stock right now${median(ages) !== null ? ` · typical ${dLabel(median(ages))}` : ''}</span></div>
        <div class="rcard"><span class="k">Oldest in stock</span><span class="v ${oldest && oldest.d > 90 ? 'bad' : ''}">${oldest ? dLabel(oldest.d) : '—'}</span><span class="n">${oldest ? esc(oldest.it.name) : 'nothing in stock'}</span></div>
        <div class="rcard"><span class="k">Sitting over 60 days</span><span class="v ${stuck.length ? 'bad' : ''}">${stuck.length}</span><span class="n">${fmt0(sum(stuck, x => x.it.cost))} tied up at cost</span></div>
      </div>
      <div class="rsec"><h3>How long stock has been sitting</h3>
        <div class="perf">${bands.map(b => `<div class="prow"><div class="top"><span>${b.label}</span><span>${b.n} item${b.n === 1 ? '' : 's'} · ${fmt0(b.cost)} at cost</span></div><div class="track">${b.n ? `<div class="fill ${b.old ? 'late' : 'profit'}" style="width:${Math.max(3, b.n / maxN * 100)}%"></div>` : ''}</div></div>`).join('')}</div>
        <p class="note">Counted from the day each item was added. Items brought in by file import count from their purchase date if the file had one, otherwise from the day they were imported.</p></div>
      <div class="rgrid">
        <div class="rsec"><h3>Sitting the longest</h3><div class="rlist">${stock.length ? stock.slice(0, 10).map(x => row(esc(x.it.name), sub(x), dLabel(x.d), x.d > 90 ? tone(-1) : '')).join('') : '<p class="note">Nothing in stock.</p>'}</div></div>
        <div class="rsec"><h3>Going hot</h3><div class="rlist">${hot.length ? hot.map(g => row(esc(g.name), `${g.n} sold · sells in ${dLabel(g.avgD)} · ${g.left ? g.left + ' left' : 'none left'}`, signed0(g.profit), tone(g.profit))).join('') : '<p class="note">Sales in this period will show here, ranked by how many sold.</p>'}</div></div>
      </div>
      ${cold.length ? `<div class="rsec"><h3>In stock and not selling</h3><p class="note">Items with none sold ${w2.from || w2.to ? 'in this period' : 'yet'}, oldest first.</p><div class="rlist">${cold.map(g => row(esc(g.name), `${g.n} in stock · ${fmt0(g.cost)} at cost`, dLabel(g.oldest), g.oldest > 90 ? tone(-1) : '')).join('')}</div></div>` : ''}`;
  }
  function renderReports() {
    const box = $('#repBody'); if (!box || !me || me.role !== 'owner') return;
    const w = repWindow(), all = [...items.values()];
    const soldIn = all.filter(i => i.status === 'sold' && inWin(i.soldAt, w)), boughtIn = all.filter(i => inWin(i.addedAt, w));
    const s = summarize(soldIn, boughtIn);
    if (!all.length) { box.innerHTML = `<div class="empty panel">${ic('chart')}<b>No items yet</b><span>Add stock or import a file to see reports.</span></div>`; return; }
    const row = (t, sub, v, cls) => `<div class="rrow"><div class="t">${t}</div>${sub ? `<div class="s">${sub}</div>` : ''}<div class="v ${cls || ''}">${v}</div></div>`;
    if (repTab === 'overview') {
      const stock = all.filter(i => i.status !== 'sold'), listed = stock.filter(i => i.listPrice > 0);
      const stockCost = sum(stock, i => i.cost), stockValue = sum(listed, i => i.listPrice);
      const soldAll = all.filter(i => i.status === 'sold').length;
      const max = Math.max(s.revenue, s.spent, Math.abs(s.profit), 1);
      const bar = (label, val, cls) => `<div class="prow"><div class="top"><span>${label}</span><span>${fmt0(val)}</span></div><div class="track"><div class="fill ${cls}" style="width:${Math.max(0, Math.min(100, val / max * 100))}%"></div></div></div>`;
      const ranked = soldIn.slice().sort((a, b) => itemProfit(b) - itemProfit(a));
      const rank = (it, i) => `<div class="rrow"><div class="t">${esc(it.name)}</div><div class="s">${it.size ? 'Size ' + esc(it.size) + ' · ' : ''}${fmt(it.cost)} in, ${fmt(it.soldPrice)} out</div><div class="v ${tone(itemProfit(it))}">${signed(itemProfit(it))}</div></div>`;
      const cats = {}; soldIn.forEach(i => { const k = i.category || 'Uncategorized'; (cats[k] ||= { n: 0, rev: 0, profit: 0 }); cats[k].n++; cats[k].rev += i.soldPrice || 0; cats[k].profit += itemProfit(i); });
      const catRows = Object.entries(cats).sort((x, y) => y[1].profit - x[1].profit);
      const catBlock = catRows.length && (catRows.length > 1 || catRows[0][0] !== 'Uncategorized') ? `<div class="rsec"><h3>Profit by category</h3><div class="rlist">${catRows.map(([k, v]) => row(esc(k), `${v.n} sold · ${fmt0(v.rev)} in sales`, signed0(v.profit), tone(v.profit))).join('')}</div></div>` : '';
      const low = soldIn.filter(i => i.soldPrice > 0).slice().sort((a, b) => (itemProfit(a) / a.soldPrice) - (itemProfit(b) / b.soldPrice)).slice(0, 5);
      box.innerHTML = `
        <div class="rcards">
          <div class="rcard"><span class="k">Inventory value</span><span class="v">${fmt0(stockValue)}</span><span class="n">${stock.length} items in stock at list price${stock.length - listed.length ? `, ${stock.length - listed.length} unpriced` : ''}</span></div>
          <div class="rcard"><span class="k">Realized profit</span><span class="v ${tone(s.profit)}">${signed0(s.profit)}</span><span class="n">from ${s.sold} item${s.sold === 1 ? '' : 's'} sold</span></div>
          <div class="rcard"><span class="k">Sell-through</span><span class="v">${all.length ? pct(soldAll / all.length) : '—'}</span><span class="n">${soldAll} of ${all.length} items, all time</span></div>
          <div class="rcard"><span class="k">Customers</span><span class="v">${s.customers}</span><span class="n">${s.perCust === null ? 'no sales in this period' : `${s.perCust.toFixed(1)} items per customer`}</span></div>
          <div class="rcard"><span class="k">Avg basket</span><span class="v">${s.avgBasket === null ? '—' : fmt(s.avgBasket)}</span><span class="n">${s.customers ? `${signed(s.profit / s.customers)} profit per customer` : 'no sales in this period'}</span></div>
          <div class="rcard"><span class="k">Avg sale price</span><span class="v">${s.avgSale === null ? '—' : fmt(s.avgSale)}</span><span class="n">${s.avgProfit === null ? 'no sales in this period' : `${signed(s.avgProfit)} profit per item`}</span></div>
        </div>
        <div class="rsec"><h3>Performance</h3><div class="perf">${bar('Revenue', s.revenue, 'rev')}${bar('Spent buying', s.spent, 'cost')}${bar('Realized profit', Math.max(0, s.profit), 'profit')}</div></div>
        <div class="rgrid">
          <div class="rsec"><h3>Current inventory</h3><div class="rlist">
            ${row('Items in stock', 'Right now, all time', stock.length)}
            ${row('Cost of current stock', 'What you paid for it', fmt0(stockCost))}
            ${row('Value of current stock', 'Projected at list price', fmt0(stockValue))}
            ${row('Projected profit', 'If it all sells at list', signed0(stockValue - sum(listed, i => i.cost)), tone(stockValue - sum(listed, i => i.cost)))}
          </div></div>
          <div class="rsec"><h3>${repRange === 'all' ? 'Lifetime totals' : 'This period'}</h3><div class="rlist">
            ${row('Items bought', 'Units added to inventory', s.bought)}
            ${row('Items sold', 'Units sold', s.sold)}
            ${row('Total spent', 'Cost of items bought', fmt0(s.spent))}
            ${row('Total revenue', 'Sales collected', fmt0(s.revenue))}
          </div></div>
        </div>
        <div class="rsec"><h3>Profitability</h3><div class="rlist">
          ${row('Net cash flow', 'Revenue minus what you spent buying', signed0(s.cash), tone(s.cash))}
          ${row('Realized profit', 'From items that sold, after what you paid for them', signed0(s.profit), tone(s.profit))}
          ${row('Profit margin', 'Profit as a share of sales', pct(s.margin), tone(s.profit))}
          ${row('Markup', 'Profit as a share of what those items cost', pct(s.markup), tone(s.profit))}
        </div></div>
        ${catBlock}
        ${ranked.length ? `<div class="rgrid"><div class="rsec"><h3>Best sellers</h3><div class="rlist">${ranked.slice(0, 5).map(rank).join('')}</div></div>
          <div class="rsec"><h3>Lowest margin</h3><div class="rlist">${low.map(rank).join('')}</div></div></div>` : ''}`;
      return;
    }
    if (repTab === 'shelf') { box.innerHTML = shelfHTML(all, soldIn, row); return; }
    const kind = repTab, bs = buckets(kind, w, all);
    if (!bs.length) { box.innerHTML = '<div class="empty panel"><b>No activity in this period</b></div>'; return; }
    window.__repBuckets = bs;
    const title = kind === 'weekly' ? 'Profit by week' : 'Profit by day';
    box.innerHTML = `<div class="chartbox"><h3>${title}</h3><p class="note">${bs.trimmed ? `Showing the latest ${bs.length} ${kind === 'weekly' ? 'weeks' : 'days'}. ` : ''}Profit on items sold in each ${kind === 'weekly' ? 'week' : 'day'}.</p>${chartSVG(bs, title)}<div class="tip" id="repTip" hidden></div></div>
      <div class="rtable"><table><thead><tr><th>${kind === 'weekly' ? 'Week of' : 'Day'}</th><th>Bought</th><th>Spent</th><th>Sold</th><th>Customers</th><th>Revenue</th><th>Profit</th></tr></thead><tbody>
        ${bs.slice().reverse().map(b => `<tr><td>${esc(b.long)}</td><td>${b.stats.bought}</td><td>${fmt0(b.stats.spent)}</td><td>${b.stats.sold}</td><td>${b.stats.customers || '—'}</td><td>${fmt0(b.stats.revenue)}</td><td class="${b.stats.sold ? tone(b.stats.profit) : ''}">${b.stats.sold ? signed0(b.stats.profit) : '—'}</td></tr>`).join('')}
        <tr><td><b>Total</b></td><td><b>${sum(bs, b => b.stats.bought)}</b></td><td><b>${fmt0(sum(bs, b => b.stats.spent))}</b></td><td><b>${sum(bs, b => b.stats.sold)}</b></td><td><b>${sum(bs, b => b.stats.customers)}</b></td><td><b>${fmt0(sum(bs, b => b.stats.revenue))}</b></td><td><b>${signed0(sum(bs, b => b.stats.profit))}</b></td></tr>
      </tbody></table></div>`;
  }
  function exportReport() {
    const w = repWindow(), all = [...items.values()];
    const s = summarize(all.filter(i => i.status === 'sold' && inWin(i.soldAt, w)), all.filter(i => inWin(i.addedAt, w)));
    const q = v => { const t = String(v ?? ''); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
    const lines = [['period', $('#repRange').selectedOptions[0].textContent], ['items_bought', s.bought], ['items_sold', s.sold], ['total_spent', s.spent.toFixed(2)], ['total_revenue', s.revenue.toFixed(2)], ['realized_profit', s.profit.toFixed(2)], ['profit_margin', s.margin === null ? '' : s.margin.toFixed(4)], ['markup', s.markup === null ? '' : s.markup.toFixed(4)], ['net_cash_flow', s.cash.toFixed(2)], []].map(r => r.map(q).join(','));
    lines.push(['week_of', 'bought', 'spent', 'sold', 'revenue', 'profit'].join(','));
    buckets('weekly', w, all).forEach(b => lines.push([b.from.toISOString().slice(0, 10), b.stats.bought, b.stats.spent.toFixed(2), b.stats.sold, b.stats.revenue.toFixed(2), b.stats.profit.toFixed(2)].join(',')));
    lines.push('', ['code', 'item', 'size', 'category', 'status', 'days_on_shelf_or_to_sell'].join(','));
    all.slice().sort((x, y) => x.sku.localeCompare(y.sku)).forEach(i => lines.push([i.sku, q(i.name), q(i.size), q(i.category), i.status === 'sold' ? 'sold' : 'in stock', i.status === 'sold' ? daysBetween(i.addedAt, i.soldAt) : daysBetween(i.addedAt, new Date().toISOString())].join(',')));
    const blob = new Blob([lines.join('\n') + '\n'], { type: 'text/csv;charset=utf-8' }), a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `report-${new Date().toISOString().slice(0, 10)}.csv`; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  $('#repTabs').addEventListener('click', e => { const b = e.target.closest('[data-rt]'); if (!b) return; repTab = b.dataset.rt; $$('#repTabs button').forEach(x => x.setAttribute('aria-pressed', x === b ? 'true' : 'false')); renderReports(); });
  $('#repRange').addEventListener('change', e => { repRange = e.target.value; $('#repDates').hidden = repRange !== 'custom'; renderReports(); });
  ['#repFrom', '#repTo'].forEach(s => $(s).addEventListener('change', renderReports));
  $('#repCsv').addEventListener('click', exportReport);
  $('#repBody').addEventListener('mousemove', e => {
    const h = e.target.closest('.hit'), tip = $('#repTip'); if (!tip) return;
    if (!h) { tip.hidden = true; return; }
    const b = (window.__repBuckets || [])[Number(h.dataset.i)]; if (!b) return;
    const box = tip.parentElement.getBoundingClientRect();
    tip.innerHTML = `<b>${esc(b.long)}</b>${b.stats.sold} sold · ${fmt0(b.stats.revenue)}<br>Profit ${signed0(b.stats.profit)}<br>${b.stats.bought} bought · ${fmt0(b.stats.spent)}`;
    tip.hidden = false; tip.style.left = Math.min(Math.max(e.clientX - box.left, 70), box.width - 70) + 'px'; tip.style.top = Math.max(e.clientY - box.top - 10, 60) + 'px';
  });
  $('#repBody').addEventListener('mouseleave', () => { const t = $('#repTip'); if (t) t.hidden = true; });

  /* ---------- import from another app ---------- */
  const IMPORT_FIELDS = [
    { key: 'name', label: 'Item name', req: true, hint: 'The product title', syn: ['name', 'itemname', 'title', 'producttitle', 'productname', 'item', 'product', 'shoe', 'shoename', 'itemdescription', 'description', 'model', 'itemtitle'] },
    { key: 'cost', label: 'What you paid (each)', req: true, hint: 'Your purchase cost per item', syn: ['cost', 'paid', 'pricepaid', 'purchaseprice', 'buyprice', 'bought', 'boughtfor', 'costperitem', 'defaultunitcost', 'unitcost', 'cogs', 'purchasecost', 'buycost', 'costprice', 'retailpaid'] },
    { key: 'category', label: 'Category', hint: 'Shoes, tops, hoodies…', syn: ['category', 'type', 'producttype', 'department', 'itemtype', 'class', 'group', 'categoryname'] },
    { key: 'condition', label: 'Condition', hint: 'New or pre-owned', syn: ['condition', 'itemcondition', 'newused', 'usedornew', 'newpreowned', 'conditionstate'] },
    { key: 'conditionNote', label: 'Condition notes', hint: 'Any comment about the condition', syn: ['conditionnotes', 'conditionnote', 'conditioncomments', 'conditioncomment', 'conditiondescription', 'notes', 'note', 'comments', 'comment'] },
    { key: 'size', label: 'Size', syn: ['size', 'shoesize', 'option1value', 'variationname', 'variation', 'variant', 'usize', 'ussize'] },
    { key: 'listPrice', label: 'List price', hint: 'What you plan to sell it for', syn: ['listprice', 'price', 'listingprice', 'askingprice', 'askprice', 'retail', 'sellprice', 'sellingprice', 'variantprice', 'resaleprice', 'msrp', 'listedprice', 'saleprice'] },
    { key: 'qty', label: 'Quantity', hint: 'Blank means 1 item per row', syn: ['qty', 'quantity', 'count', 'stock', 'instock', 'currentquantity', 'variantinventoryqty', 'onhand', 'units', 'inventory'] },
    { key: 'status', label: 'Sold status', hint: 'Column that says sold or in stock', syn: ['status', 'state', 'sold', 'issold', 'sale status'] },
    { key: 'soldPrice', label: 'Sold for', hint: 'Only for items already sold', syn: ['soldprice', 'soldfor', 'salesprice', 'finalprice', 'payout', 'saleamount', 'soldamount'] },
    { key: 'soldAt', label: 'Sold date', syn: ['solddate', 'saledate', 'datesold', 'soldon', 'dateofsale', 'saleon'] },
    { key: 'boughtAt', label: 'Date bought', hint: 'Keeps your weekly reports accurate', syn: ['datebought', 'boughtdate', 'purchasedate', 'datepurchased', 'dateadded', 'createdat', 'created', 'orderdate', 'acquired', 'dateacquired'] },
    { key: 'legacyCode', label: 'Your old code or SKU', hint: 'Kept so old labels still scan', syn: ['sku', 'code', 'barcode', 'upc', 'variantsku', 'variantbarcode', 'itemnumber', 'productid', 'itemid', 'ean', 'id'] },
  ];
  const DETECT_ORDER = ['soldPrice', 'soldAt', 'boughtAt', 'status', 'cost', 'qty', 'condition', 'conditionNote', 'category', 'size', 'legacyCode', 'listPrice', 'name'];
  const normH = h => String(h || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const SOLD_WORDS = /^(sold|yes|y|true|1|complete|completed|shipped|delivered|closed|paid|sold out)$/i;
  let imp = null;
  const importPane = () => $('#importPane');

  function parseDelimited(text) {
    text = String(text).replace(/^﻿/, '');
    const firstLine = text.split(/\r?\n/, 1)[0] || '';
    const count = d => { let n = 0, q = false; for (const ch of firstLine) { if (ch === '"') q = !q; else if (ch === d && !q) n++; } return n; };
    const delim = [',', '\t', ';', '|'].map(d => [d, count(d)]).sort((a, b) => b[1] - a[1])[0][0];
    const rows = []; let cur = [], cell = '', q = false, line = 1, start = 1;
    const endCell = () => { cur.push(cell); cell = ''; };
    const endRow = () => { endCell(); if (cur.some(c => c.trim() !== '')) rows.push({ line: start, cells: cur.map(c => c.trim()) }); cur = []; };
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else { if (ch === '\n') line++; cell += ch; } }
      else if (ch === '"' && cell === '') q = true;
      else if (ch === delim) endCell();
      else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; endRow(); line++; start = line; }
      else cell += ch;
    }
    if (cell !== '' || cur.length) endRow();
    return rows;
  }

  function detectMap(headers) {
    const norm = headers.map(normH), used = new Set(), map = {};
    for (const key of DETECT_ORDER) {
      const f = IMPORT_FIELDS.find(x => x.key === key); const syn = f.syn.map(normH);
      let idx = norm.findIndex((h, i) => !used.has(i) && h && syn.includes(h));
      if (idx < 0) idx = norm.findIndex((h, i) => !used.has(i) && h && syn.some(s => s.length >= 4 && h.includes(s)));
      map[key] = idx; if (idx >= 0) used.add(idx);
    }
    return map;
  }

  function mapRecord(rec) {
    const m = imp.map, g = k => (m[k] >= 0 ? (rec.cells[m[k]] || '').trim() : '');
    const soldPriceRaw = g('soldPrice');
    const sold = m.status >= 0 ? SOLD_WORDS.test(g('status')) : (m.soldPrice >= 0 && soldPriceRaw !== '' && num(soldPriceRaw) >= 0);
    let size = g('size'); if (/^default title$/i.test(size)) size = '';
    return { line: rec.line, name: g('name'), category: g('category'), condition: g('condition'), conditionNote: g('conditionNote'), size, cost: g('cost'), listPrice: g('listPrice'), qty: g('qty'), status: sold ? 'sold' : 'in_stock', soldPrice: soldPriceRaw, soldAt: g('soldAt'), boughtAt: g('boughtAt'),  legacyCode: g('legacyCode') };
  }

  function loadImportText(text, filename) {
    const recs = parseDelimited(text);
    if (recs.length < 2) { toast('That file has no data rows. Check that the first row is the column headings.'); return; }
    const headers = recs[0].cells.map((h, i) => h || `Column ${i + 1}`);
    imp = { step: 'map', filename: filename || 'pasted data', headers, recs: recs.slice(1), map: detectMap(headers), includeSold: true, summary: null };
    renderImport();
  }

  function importSteps(cur) {
    const names = ['1 · Upload', '2 · Match columns', '3 · Review', '4 · Labels'], keys = ['file', 'map', 'review', 'done'];
    return `<div class="steps">${names.map((n, i) => `<span class="chip" ${keys[i] === cur ? 'aria-current="step"' : ''}>${n}</span>`).join('')}</div>`;
  }

  function renderImport() {
    const box = importPane(); if (!box) return;
    if (!imp || imp.step === 'file') {
      box.innerHTML = `${importSteps('file')}
        <div class="panel">
          <div class="panel-head"><h3>Import inventory</h3></div>
          <p class="note">Export your list from the old system as a CSV. Columns are matched for you, and every item gets a new code.</p>
          <div class="drop" id="dropZone" tabindex="0" role="button" aria-label="Choose a CSV file"><b>Drop your CSV here</b><span>or click to choose a file · CSV or TSV</span><input id="impFile" type="file" accept=".csv,.tsv,.txt,text/csv,text/plain" hidden></div>
          <p class="note">Excel: File, Save As, CSV. Google Sheets: File, Download, CSV.</p>
          <label class="field"><span>Or paste rows straight from a spreadsheet (include the heading row)</span><textarea id="impPaste" spellcheck="false" placeholder="Name&#9;Size&#9;Cost&#9;Price"></textarea></label>
          <div class="actions"><button class="btn primary" type="button" data-iact="paste">Continue</button></div>
        </div>`;
      return;
    }
    if (imp.step === 'map') {
      const opts = sel => `<option value="-1"${sel < 0 ? ' selected' : ''}>Don’t import</option>` + imp.headers.map((h, i) => `<option value="${i}"${sel === i ? ' selected' : ''}>${esc(h)}</option>`).join('');
      const rowsHTML = IMPORT_FIELDS.map(f => {
        const sample = imp.map[f.key] >= 0 ? imp.recs.slice(0, 3).map(r => r.cells[imp.map[f.key]] || '—').join('  ·  ') : (f.hint || '');
        return `<div class="maprow"><div class="t">${esc(f.label)}${f.req ? '<i title="Required">*</i>' : ''}</div><select data-field="${f.key}" aria-label="Column for ${esc(f.label)}">${opts(imp.map[f.key])}</select><div class="s">${esc(sample)}</div></div>`;
      }).join('');
      const prev = imp.recs.slice(0, 5).map(mapRecord);
      const hasSold = imp.map.status >= 0 || imp.map.soldPrice >= 0;
      const missing = IMPORT_FIELDS.filter(f => f.req && imp.map[f.key] < 0).map(f => f.label);
      imp.preview = prev;
      importPane().innerHTML = `${importSteps('map')}
        <div class="panel">
          <div class="panel-head"><h3>Match your columns</h3><span class="chip code">${esc(imp.filename)} · ${imp.recs.length} rows</span></div>
          <p class="note">Check the matches. Only item name and what you paid are required.</p>
          <div>${rowsHTML}</div>
          ${hasSold ? `<label class="switch"><input type="checkbox" id="impSold" ${imp.includeSold ? 'checked' : ''}><i></i>Also bring in items already sold, so your profit history is complete</label>` : ''}
          <div class="eyebrow">What the first rows will look like</div>
          <div class="pv"><table><thead><tr><th>Item</th><th>Category</th><th>Condition</th><th>Size</th><th class="num">Paid</th><th class="num">List</th><th>Qty</th><th>Status</th></tr></thead><tbody>${prev.map(p => `<tr><td>${esc(p.name) || '—'}</td><td>${esc(p.category)}</td><td>${esc(p.condition)}</td><td>${esc(p.size)}</td><td class="num">${num(p.cost) >= 0 ? fmt(num(p.cost)) : '—'}</td><td class="num">${num(p.listPrice) >= 0 ? fmt(num(p.listPrice)) : ''}</td><td>${esc(p.qty || '1')}</td><td>${p.status === 'sold' ? 'Sold' : 'In stock'}</td></tr>`).join('')}</tbody></table></div>
          ${missing.length ? `<p class="err" role="alert">Match these before continuing: ${esc(missing.join(', '))}.</p>` : ''}
          <div class="actions"><button class="btn ghost" type="button" data-iact="restart">Start over</button><button class="btn primary" type="button" data-iact="check" ${missing.length ? 'disabled' : ''}>Check the import</button></div>
        </div>`;
      return;
    }
    if (imp.step === 'review') {
      const s = imp.summary, al = imp.already;
      const bad = s.errors.length;
      const when = al ? new Date(al.at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : '';
      box.innerHTML = `${importSteps('review')}
        <div class="panel">
          <div class="panel-head"><h3>Review</h3></div>
          <div class="kpis" style="grid-template-columns:repeat(3,minmax(0,1fr))">
            <div class="kpi"><span class="k">Items to add</span><span class="v">${s.pairs}</span><span class="n">new code each</span></div>
            <div class="kpi"><span class="k">In stock</span><span class="v">${s.inStock}</span><span class="n">${s.inStock} label${s.inStock === 1 ? '' : 's'} to print</span></div>
            <div class="kpi"><span class="k">Already sold</span><span class="v">${s.sold}</span><span class="n">history only</span></div>
          </div>
          <div class="callout">${s.inStock} item${s.inStock === 1 ? '' : 's'} in stock ${s.inStock === 1 ? 'is' : 'are'} free to bring in and only count when sold. ${s.sold} already-sold item${s.sold === 1 ? '' : 's'} ${s.importRate > 0 ? `cost ${fmt(s.importRate)} each, about ${fmt(s.estimatedCharge)}` : 'come in free'}.</div>
          ${al ? `<div class="callout bad" role="alert">This exact file was already imported on ${esc(when)}. Importing it again would create duplicates and bill you again.</div>` : ''}
          ${s.legacyDropped ? `<div class="callout">${s.legacyDropped} row${s.legacyDropped === 1 ? ' has' : 's have'} a quantity above 1 and one shared old code. Those items get new codes only, because an old code can’t point at several items.</div>` : ''}
          ${s.duplicates.length ? `<div class="callout">${s.duplicates.length} row${s.duplicates.length === 1 ? ' was' : 's were'} skipped because that old code is already in your inventory.</div>` : ''}
          ${bad ? `<div class="callout bad" role="alert">${bad} row${bad === 1 ? '' : 's'} can’t be imported as is. Fix them in your file and re-upload, or skip them.</div><div class="issues">${s.errors.slice(0, 25).map(e => `<div><b>Row ${e.line}</b><span>${esc(e.error)}</span></div>`).join('')}${bad > 25 ? `<div><b></b><span>and ${bad - 25} more</span></div>` : ''}</div>` : ''}
          <div class="actions"><button class="btn ghost" type="button" data-iact="back">Back</button>
            <button class="btn primary" type="button" data-iact="go" ${s.pairs ? '' : 'disabled'}>${al ? 'Import anyway' : `Import ${s.pairs} item${s.pairs === 1 ? '' : 's'}`}${bad ? ' and skip problem rows' : ''}</button></div>
        </div>`;
      return;
    }
    if (imp.step === 'done') {
      box.innerHTML = `${importSteps('done')}
        <div class="panel">
          <div class="panel-head"><h3>Imported ${imp.done.imported} item${imp.done.imported === 1 ? '' : 's'}</h3></div>
          <p class="note">Every item now has its own code, from ${esc(imp.done.skus[0])} to ${esc(imp.done.skus[imp.done.skus.length - 1])}. Print the labels and attach one to each item. Items marked sold were added as history and don’t need a label.</p>
          <div class="actions">
            <button class="btn primary" type="button" data-iact="print" ${imp.done.inStock ? '' : 'disabled'}>${ic('print', 'sm')}Print ${imp.done.inStock} label${imp.done.inStock === 1 ? '' : 's'}</button>
            <a class="btn" href="#inventory">View inventory</a>
            <button class="btn ghost" type="button" data-iact="restart">Import another file</button>
          </div>
          ${imp.done.inStock > 300 ? '<p class="note">That’s a big batch. If your printer struggles, print from Inventory in smaller groups using the search box and each item’s Label button.</p>' : ''}
        </div>`;
    }
  }

  async function importCall(dryRun, extra = {}) {
    const rows = imp.recs.map(mapRecord);
    return api('/api/import', { method: 'POST', body: { rows, includeSold: imp.includeSold, filename: imp.filename, dryRun, ...extra } });
  }

  function setRegMode(m) {
    regMode = m === 'add' ? 'add' : 'sell';
    $$('#regMode button').forEach(b => b.setAttribute('aria-pressed', b.dataset.rmode === regMode ? 'true' : 'false'));
    $('#regSell').hidden = regMode !== 'sell'; $('#regAdd').hidden = regMode !== 'add';
    $('#regLede').textContent = regMode === 'sell' ? 'Scan or search items into the basket, set each price, and complete the sale.' : 'Add new stock, print its label, then ring it up if the customer is waiting.';
    if (regMode === 'add') { renderLabelPreview(); if (matchMedia('(pointer: fine)').matches && !importActive()) $('#fName').focus(); }
    else if (matchMedia('(pointer: fine)').matches) focusBasket();
  }
  const importActive = () => !$('#importPane').hidden;
  $('#regMode').addEventListener('click', e => { const b = e.target.closest('[data-rmode]'); if (b) setRegMode(b.dataset.rmode); });
  function setAddMode(mode) {
    const isImp = mode === 'import';
    $$('#addMode button').forEach(b => b.setAttribute('aria-pressed', b.dataset.mode === mode ? 'true' : 'false'));
    $('#addPane').hidden = isImp; $('#newLabels').hidden = isImp; importPane().hidden = !isImp;
    $('#addLede').hidden = !isImp;
    $('#addLede').textContent = isImp ? 'Upload a spreadsheet from your old system. Every item gets a new QR code.' : 'One item, many sizes. Each size gets one label code, and stock counts down as you sell.';
    if (isImp) { if (!imp) renderImport(); }
  }
  $('#addMode').addEventListener('click', e => { const b = e.target.closest('[data-mode]'); if (b) setAddMode(b.dataset.mode); });

  function pickFile(file) {
    if (!file) return;
    if (/\.xlsx?$/i.test(file.name)) { toast('Save that as a CSV first (File → Save As → CSV), then upload the CSV.'); return; }
    if (file.size > 5 * 1024 * 1024) { toast('That file is too large. Keep it under 5 MB.'); return; }
    const r = new FileReader(); r.onload = () => loadImportText(String(r.result), file.name); r.onerror = () => toast('Could not read that file.'); r.readAsText(file);
  }
  importPane().addEventListener('click', async e => {
    if (e.target.closest('#dropZone')) { $('#impFile').click(); return; }
    const b = e.target.closest('[data-iact]'); if (!b) return; const a = b.dataset.iact;
    if (a === 'paste') { const t = $('#impPaste').value; if (!t.trim()) { toast('Paste your rows first, or choose a file.'); return; } loadImportText(t, 'pasted data'); }
    else if (a === 'restart') { imp = null; renderImport(); }
    else if (a === 'back') { imp.step = 'map'; renderImport(); }
    else if (a === 'check') {
      if (busy) return; busy = true; b.disabled = true;
      try { const d = await importCall(true); imp.summary = d.summary; imp.already = d.alreadyImported; imp.step = 'review'; renderImport(); window.scrollTo(0, 0); }
      catch (err) { fail(err); b.disabled = false; }
      busy = false;
    } else if (a === 'go') {
      if (busy) return; busy = true; b.disabled = true; b.textContent = 'Importing…';
      try {
        const d = await importCall(false, { skipErrors: true, force: !!imp.already });
                await loadItems();
        imp.done = { imported: d.imported, inStock: d.inStock, skus: d.skus }; imp.step = 'done'; renderImport(); window.scrollTo(0, 0);
      } catch (err) { fail(err); if (err.status === 409 && err.data) { imp.already = err.data.alreadyImported; renderImport(); } else { b.disabled = false; renderImport(); } }
      busy = false;
    } else if (a === 'print') {
      const stock = imp.done.skus.filter(s => items.get(s) && items.get(s).status !== 'sold'); labelsAction(stock);
    }
  });
  importPane().addEventListener('change', e => {
    if (e.target.id === 'impFile') pickFile(e.target.files[0]);
    else if (e.target.dataset && e.target.dataset.field) { imp.map[e.target.dataset.field] = parseInt(e.target.value, 10); renderImport(); }
    else if (e.target.id === 'impSold') imp.includeSold = e.target.checked;
  });
  importPane().addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.id === 'dropZone') { e.preventDefault(); $('#impFile').click(); } });
  importPane().addEventListener('dragover', e => { const z = e.target.closest('#dropZone'); if (z) { e.preventDefault(); z.classList.add('over'); } });
  importPane().addEventListener('dragleave', e => { const z = e.target.closest('#dropZone'); if (z) z.classList.remove('over'); });
  importPane().addEventListener('drop', e => { const z = e.target.closest('#dropZone'); if (z) { e.preventDefault(); z.classList.remove('over'); pickFile(e.dataTransfer.files[0]); } });
  window.__import = { parseDelimited, detectMap }; // test hook

  (function initLogo() { const img = $('.logo'); if (!img) return; const t = new Image(); t.onload = () => document.body.classList.add('has-logo'); t.src = img.getAttribute('src'); })();

  /* ---------- routing + start ---------- */
  const VIEWS = ['register', 'inventory', 'reports', 'account'];
  function route() {
    let v = (location.hash || '').slice(1);
    if (v === 'add') { v = 'register'; regMode = 'add'; history.replaceState(null, '', '#register'); }
    if (!VIEWS.includes(v) || (v === 'reports' && me && me.role !== 'owner')) v = 'register';
    $$('.view').forEach(s => { s.hidden = s.id !== 'view-' + v; });
    $$('.nav a, .bnav a').forEach(a => { if (a.dataset.view === v) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    if (v === 'register') { renderResult(); setRegMode(regMode); if (window.__demoApi) $('#addMode').hidden = true; }
    if (v === 'reports') renderReports();
    if (v === 'account') loadAccount();
    window.scrollTo(0, 0);
  }
  addEventListener('hashchange', route);
  $$('.nav a, .bnav a').forEach(a => a.addEventListener('click', e => { e.preventDefault(); if (location.hash === '#' + a.dataset.view) route(); else location.hash = a.dataset.view; }));

  function setBrand(name) {
    $$('.brandname').forEach(n => { n.textContent = name; });
    $$('.brandmark').forEach(n => { n.textContent = (name.trim()[0] || 'I').toUpperCase(); });
    document.title = `${name} Inventory`;
  }
  function showLogin() {
    stopCamera(); me = null; items.clear();
    $('#app').hidden = true; $('#bnav').hidden = true; $('#login').hidden = false; $('#modal').hidden = true;
    fetch('/api/public').then(r => r.json()).then(d => setBrand(d.businessName)).catch(() => {});
    setTimeout(() => $('#lEmail').focus(), 0);
  }
  const APP_VERSION = '2.5';
  function showStale() { // the page the browser kept is older than the server: ask for a refresh instead of running half old, half new
    if (document.getElementById('staleBar')) return; const d = document.createElement('div'); d.id = 'staleBar'; d.className = 'stalebar';
    d.innerHTML = 'The app was just updated. <button class="btn sm" type="button">Reload now</button>'; d.querySelector('button').onclick = () => location.reload(); document.body.prepend(d);
  }
  async function start() {
    const d = await api('/api/me'); me = d.user; cfg = d.config;
    setBrand(cfg.businessName);
    const vEl = $('#appVersion'); if (vEl) vEl.textContent = 'v' + cfg.version;
    if (cfg.version !== APP_VERSION) showStale();
    $('#whoName').textContent = me.name; $('#whoRole').textContent = me.email;
    document.body.classList.toggle('staff', me.role !== 'owner');
    $('#login').hidden = true; $('#app').hidden = false; $('#bnav').hidden = false;
    if (window.__demoApi) $('#addMode').hidden = true;
    updateAddNote(); await loadItems(); route(); if (providersOn().length) resumePayments();
    if (window.__demoReady) window.__demoReady();
  }
  start().catch(() => showLogin());
})();

// Hello, fellow inspector. If you're reading this: yes, it's one file on purpose. PRs welcome.
try { console.log('%c Inventory Manager %c one row per physical unit, zero native dependencies. github.com/revefelct/inventory-manager', 'background:#111;color:#fff;padding:3px 6px;border-radius:3px;font-weight:600', 'color:#888'); } catch { /* console blocked */ }
