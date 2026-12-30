'use strict';
// Payment providers. Each one can: create a hosted checkout link for an amount, report whether it was paid, cancel it, and check a webhook.
// The app never trusts a webhook body or a browser redirect as proof of payment: it asks the provider for the status itself.
const crypto = require('node:crypto');

const TIMEOUT_MS = 15000;
async function call(method, url, { headers = {}, body, form } = {}) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { method, signal: ctl.signal, headers: { ...headers, ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : body ? { 'Content-Type': 'application/json' } : {}) }, body: form ? form : body ? JSON.stringify(body) : undefined });
    const text = await res.text(); let data = {}; try { data = text ? JSON.parse(text) : {}; } catch { /* non-JSON */ }
    if (!res.ok) { const e = new Error((data.error && (data.error.message || data.error)) || (data.errors && data.errors[0] && data.errors[0].detail) || `Provider answered HTTP ${res.status}.`); e.status = res.status; throw e; }
    return data;
  } catch (e) { if (e.name === 'AbortError') throw new Error('The payment provider took too long to answer.'); throw e; } finally { clearTimeout(t); }
}
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

// nested object -> Stripe's form encoding: a[b][0][c]=v
function formEncode(obj, prefix, out = []) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) v.forEach((x, i) => (typeof x === 'object' ? formEncode(x, `${key}[${i}]`, out) : out.push(`${encodeURIComponent(`${key}[${i}]`)}=${encodeURIComponent(x)}`)));
    else if (typeof v === 'object') formEncode(v, key, out);
    else out.push(`${encodeURIComponent(key)}=${encodeURIComponent(v)}`);
  }
  return out;
}

function stripe(env) {
  const key = env.STRIPE_SECRET_KEY, base = env.STRIPE_API_BASE || 'https://api.stripe.com', hook = env.STRIPE_WEBHOOK_SECRET || '';
  if (!key) return null;
  const auth = { Authorization: `Bearer ${key}` };
  return {
    id: 'stripe', label: 'Stripe', hasWebhook: !!hook, live: key.startsWith('sk_live') || key.startsWith('rk_live'),
    async create({ paymentId, lines, taxCents, email, successUrl, cancelUrl, expiresAtMs }) {
      const items = lines.map(l => ({ quantity: 1, price_data: { currency: 'usd', unit_amount: l.cents, product_data: { name: l.name.slice(0, 120) } } }));
      if (taxCents > 0) items.push({ quantity: 1, price_data: { currency: 'usd', unit_amount: taxCents, product_data: { name: 'Sales tax' } } });
      const form = formEncode({ mode: 'payment', client_reference_id: String(paymentId), success_url: successUrl, cancel_url: cancelUrl, customer_email: email || undefined, expires_at: Math.floor(expiresAtMs / 1000), line_items: items, metadata: { payment_id: String(paymentId) }, payment_intent_data: { metadata: { payment_id: String(paymentId) } } }).join('&');
      const s = await call('POST', `${base}/v1/checkout/sessions`, { headers: { ...auth, 'Idempotency-Key': `kz-${paymentId}` }, form });
      if (!s.id || !s.url) throw new Error('Stripe did not return a payment link.');
      return { externalId: s.id, url: s.url, linkId: '' };
    },
    async status(externalId) {
      const s = await call('GET', `${base}/v1/checkout/sessions/${encodeURIComponent(externalId)}`, { headers: auth });
      if (s.payment_status === 'paid') return { state: 'paid', paidCents: Number(s.amount_total) || 0 };
      if (s.status === 'expired') return { state: 'expired', paidCents: 0 };
      return { state: 'open', paidCents: 0 };
    },
    async cancel(externalId) { try { await call('POST', `${base}/v1/checkout/sessions/${encodeURIComponent(externalId)}/expire`, { headers: auth, form: '' }); } catch { /* already finished or expired */ } },
    // returns the checkout session id the event is about, or throws when the signature is wrong
    verifyWebhook(raw, headers) {
      if (!hook) throw new Error('Stripe webhook secret is not set.');
      const sig = String(headers['stripe-signature'] || ''), parts = Object.fromEntries(sig.split(',').map(p => p.split('=').map(x => x.trim())).filter(p => p.length === 2));
      const t = Number(parts.t); if (!t || Math.abs(Date.now() / 1000 - t) > 300) throw new Error('Stale or missing webhook timestamp.');
      const want = crypto.createHmac('sha256', hook).update(`${parts.t}.${raw.toString('utf8')}`).digest('hex');
      const given = sig.split(',').filter(p => p.trim().startsWith('v1=')).map(p => p.trim().slice(3));
      if (!given.some(g => safeEq(g, want))) throw new Error('Bad webhook signature.');
      const ev = JSON.parse(raw.toString('utf8')), o = ev.data && ev.data.object;
      return o && /^checkout\.session\./.test(ev.type || '') ? o.id : null;
    },
  };
}

function square(env) {
  const token = env.SQUARE_ACCESS_TOKEN, loc = env.SQUARE_LOCATION_ID;
  if (!token || !loc) return null;
  const sandbox = String(env.SQUARE_ENV || '').toLowerCase() === 'sandbox';
  const base = env.SQUARE_API_BASE || (sandbox ? 'https://connect.squareupsandbox.com' : 'https://connect.squareup.com');
  const hdr = { Authorization: `Bearer ${token}`, 'Square-Version': '2024-10-17' };
  const sigKey = env.SQUARE_WEBHOOK_SIGNATURE_KEY || '';
  return {
    id: 'square', label: 'Square', hasWebhook: !!sigKey, live: !sandbox,
    async create({ paymentId, lines, taxCents, email, successUrl }) {
      const li = lines.map(l => ({ name: l.name.slice(0, 120), quantity: '1', base_price_money: { amount: l.cents, currency: 'USD' } }));
      if (taxCents > 0) li.push({ name: 'Sales tax', quantity: '1', base_price_money: { amount: taxCents, currency: 'USD' } });
      const r = await call('POST', `${base}/v2/online-checkout/payment-links`, { headers: hdr, body: { idempotency_key: `kz-${paymentId}`, order: { location_id: loc, reference_id: String(paymentId), line_items: li }, checkout_options: { redirect_url: successUrl }, pre_populated_data: email ? { buyer_email: email } : undefined } });
      const pl = r.payment_link; if (!pl || !pl.url || !pl.order_id) throw new Error('Square did not return a payment link.');
      return { externalId: pl.order_id, url: pl.url, linkId: pl.id || '' };
    },
    async status(externalId) {
      const r = await call('GET', `${base}/v2/orders/${encodeURIComponent(externalId)}`, { headers: hdr }), o = r.order || {};
      if (o.state === 'COMPLETED') return { state: 'paid', paidCents: Number(o.total_money && o.total_money.amount) || 0 };
      if (o.state === 'CANCELED') return { state: 'canceled', paidCents: 0 };
      return { state: 'open', paidCents: 0 };
    },
    async cancel(externalId, linkId) { if (linkId) { try { await call('DELETE', `${base}/v2/online-checkout/payment-links/${encodeURIComponent(linkId)}`, { headers: hdr }); } catch { /* already gone */ } } },
    verifyWebhook(raw, headers, notificationUrl) {
      if (!sigKey) throw new Error('Square webhook signature key is not set.');
      const want = crypto.createHmac('sha256', sigKey).update(notificationUrl + raw.toString('utf8')).digest('base64');
      if (!safeEq(headers['x-square-hmacsha256-signature'] || '', want)) throw new Error('Bad webhook signature.');
      const ev = JSON.parse(raw.toString('utf8')), o = (ev.data && ev.data.object) || {};
      return (o.payment && o.payment.order_id) || (o.order_updated && o.order_updated.order_id) || (o.order_created && o.order_created.order_id) || null;
    },
  };
}

function providers(env) { const out = {}; for (const p of [stripe(env), square(env)]) if (p) out[p.id] = p; return out; }
module.exports = { providers, formEncode };
