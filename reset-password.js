// Reset a login password: node reset-password.js <email> [new-password]
// Prints the new password (a random one if you don't give one). Existing sign-ins for that user are ended.
const crypto = require('node:crypto');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const [email, given] = process.argv.slice(2);
if (!email) { console.error('Usage: node reset-password.js <email> [new-password]'); process.exit(1); }
if (given && given.length < 8) { console.error('Password needs at least 8 characters.'); process.exit(1); }
const db = new DatabaseSync(process.env.DB_PATH || path.join(__dirname, 'data', 'kickz.db'));
const user = db.prepare('SELECT id, email FROM users WHERE email = ?').get(email.trim().toLowerCase());
if (!user) { console.error('No user with that email. Users: ' + db.prepare('SELECT email FROM users').all().map(u => u.email).join(', ')); process.exit(1); }
const pw = given || crypto.randomBytes(9).toString('base64url');
const salt = crypto.randomBytes(16);
db.prepare('UPDATE users SET pass_hash = ? WHERE id = ?').run(`scrypt$${salt.toString('hex')}$${crypto.scryptSync(pw, salt, 64).toString('hex')}`, user.id);
db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
console.log(`Password reset for ${user.email}\nNew password: ${pw}`);
