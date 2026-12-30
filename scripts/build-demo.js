// Builds the single-file demo page from the real front end: node scripts/build-demo.js <out.html>
const fs = require('node:fs'), path = require('node:path');
const root = path.join(__dirname, '..'), pub = path.join(root, 'public');
const out = process.argv[2] || path.join(root, 'demo', 'demo.html');
const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(pub, 'styles.css'), 'utf8');
const qr = fs.readFileSync(path.join(pub, 'vendor', 'qrcode.js'), 'utf8');
const app = fs.readFileSync(path.join(pub, 'app.js'), 'utf8');
const glue = fs.readFileSync(path.join(root, 'demo', 'glue.js'), 'utf8');
const dataUri = f => 'data:image/png;base64,' + fs.readFileSync(path.join(pub, 'brand', f)).toString('base64');
let body = html.slice(html.indexOf('<body>') + 6, html.indexOf('<script src="/vendor/qrcode.js">'));
body = body.split('/brand/logo.png').join(dataUri('logo.png')).split('/brand/mark-96.png').join(dataUri('mark-96.png'));
const font = html.match(/<link rel="stylesheet" href="https:\/\/fonts[^>]+>/)[0];
for (const [n, s] of [['qrcode', qr], ['app', app], ['glue', glue]]) if (/<\/script/i.test(s)) throw new Error(n + ' contains a closing script tag');
fs.writeFileSync(out, `<title>Nico's Kickz Inventory</title>\n<meta name="claude:viewport-fit-sides" content="cover">\n${font}\n<style>\n${css}\n</style>\n${body}\n<script>\n${qr}\n</script>\n<script>\n${glue}\n</script>\n<script>\n${app}\n</script>\n`);
console.log('wrote', out, fs.statSync(out).size, 'bytes');
