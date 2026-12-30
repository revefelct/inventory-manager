'use strict';
// "XS-2/M-3", "XS 2, M 3", "S x2 / M x1" -> [{size:'XS', qty:2}, {size:'M', qty:3}]. Only clothing sizes are read this way,
// so shoe and pant sizes like 10.5 or 32x30 are never mistaken for a quantity. Returns null when the text is not that shorthand.
const WORD = '(?:XXXS|XXS|XS|S|M|L|XL|XXL|XXXL|2XL|3XL|4XL|OS)';
const ONE = new RegExp(`^(${WORD})\\s*(?:[-:=x×]|\\s)\\s*(\\d{1,3})$`, 'i');
function parseSizeList(text) {
  const parts = String(text || '').split(/[\/,;|]+|\s+and\s+|\s{2,}/i).map(x => x.trim()).filter(Boolean);
  if (!parts.length) return null;
  const out = new Map();
  for (const p of parts) {
    const m = p.match(ONE); if (!m) return null;
    const size = m[1].toUpperCase(), qty = Number(m[2]);
    if (!(qty >= 1)) return null;
    out.set(size, (out.get(size) || 0) + qty);
  }
  return [...out].map(([size, qty]) => ({ size, qty }));
}
module.exports = { parseSizeList };
