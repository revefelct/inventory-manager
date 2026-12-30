#!/usr/bin/env node
// Operator tool (run it on the server with `fly ssh console`). The shop owner cannot change billing from the app.
//   node billing.js status                  balance, open prepay request, this period's bill
//   node billing.js credits <qty> [note]    add prepaid sale credits after the owner has paid
//   node billing.js reset-sales             clear the billed-sales log (e.g. after test data); inventory is untouched
const { DatabaseSync } = require('node:sqlite');
const dbPath = process.env.DB_PATH || require('node:path').join(__dirname, 'data', 'kickz.db');
const db = new DatabaseSync(dbPath);
const [cmd, a, ...rest] = process.argv.slice(2);
const bal = () => db.prepare('SELECT COALESCE((SELECT SUM(qty) FROM credit_grants),0) - COALESCE((SELECT SUM(credit) FROM usage_events),0) AS n').get().n;
if (cmd === 'status') {
  const per = db.prepare("SELECT month, COUNT(*) AS sales, SUM(credit) AS credits, SUM(source='import') AS imported FROM usage_events WHERE kind='sale' GROUP BY month ORDER BY month DESC LIMIT 6").all();
  console.log('Credit balance:', bal());
  console.log('Open prepay request:', JSON.stringify(db.prepare("SELECT * FROM prepay_requests WHERE status='open' ORDER BY id DESC LIMIT 1").get() || null));
  console.table(per);
} else if (cmd === 'credits') {
  const qty = Math.floor(Number(a));
  if (!(qty > 0)) { console.error('Usage: node billing.js credits <qty> [note]'); process.exit(1); }
  db.prepare('INSERT INTO credit_grants (at, qty, note) VALUES (?,?,?)').run(new Date().toISOString(), qty, rest.join(' '));
  db.prepare("UPDATE prepay_requests SET status='paid' WHERE status='open'").run();
  console.log(`Added ${qty} credits. Balance is now ${bal()}.`);
} else if (cmd === 'reset-sales') {
  const r = db.prepare("DELETE FROM usage_events WHERE kind='sale'").run();
  console.log(`Cleared ${r.changes} billed sale record(s). Credit balance is now ${bal()}.`);
} else {
  console.log('Commands: status | credits <qty> [note] | reset-sales');
}
