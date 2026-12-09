'use strict';
// Looks for a newer Sift on the project's GitHub page, downloads it into app-next, and checks every file.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const RAW = 'https://raw.githubusercontent.com/noahak07/sift/main/';
const newer = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };
const safe = p => typeof p === 'string' && /^[A-Za-z0-9_.\-\/]+$/.test(p) && !p.includes('..') && !p.startsWith('/') && !p.startsWith('.');
async function get(url) {
  const r = await fetch(url, { cache: 'no-store', headers: { 'user-agent': 'Sift-updater' } });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return Buffer.from(await r.arrayBuffer());
}
// Returns the new version string when an update was downloaded and is ready, otherwise null.
async function check(current, userData, base = RAW) {
  const man = JSON.parse((await get(base + 'version.json?t=' + Date.now())).toString('utf8'));
  if (!man || !man.version || !Array.isArray(man.files) || !man.files.length) throw new Error('bad update list');
  if (!newer(man.version, current)) return null;
  const next = path.join(userData, 'app-next');
  fs.rmSync(next, { recursive: true, force: true });
  fs.mkdirSync(next, { recursive: true });
  try {
    for (const f of man.files) {
      if (!safe(f.path) || !/^[0-9a-f]{64}$/.test(f.sha256 || '')) throw new Error('bad entry ' + f.path);
      const buf = await get(base + f.path + '?t=' + Date.now());
      if (crypto.createHash('sha256').update(buf).digest('hex') !== f.sha256) throw new Error('file did not match: ' + f.path);
      const out = path.join(next, f.path);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, buf);
    }
    for (const need of ['main.js', 'package.json', 'preload.js', 'ui/index.html']) if (!fs.existsSync(path.join(next, need))) throw new Error('update is missing ' + need);
    fs.writeFileSync(path.join(next, '.ok'), man.version);
  } catch (e) { fs.rmSync(next, { recursive: true, force: true }); throw e; }
  return man.version;
}
module.exports = { check, RAW };
