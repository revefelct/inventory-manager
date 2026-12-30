// Where the database file lives. New installs use inventory.db. An older install that
// already has a kickz.db next to it keeps using that file, so upgrading never hides data.
const fs = require('node:fs');
const path = require('node:path');
module.exports = function resolveDbPath(envPath) {
  const p = envPath || path.join(__dirname, 'data', 'inventory.db');
  const legacy = path.join(path.dirname(p), 'kickz.db');
  return !fs.existsSync(p) && fs.existsSync(legacy) ? legacy : p;
};
