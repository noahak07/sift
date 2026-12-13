'use strict';
/* Starts the website (host/main.js) and keeps it current: at start, and every 5 minutes after, it looks on GitHub for a newer release.
   When there is one it downloads it, checks every file, and swaps the running site for the new one in a couple of seconds, so nobody has to press Deploy. */
const { fork } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const RAW = process.env.SIFT_UPDATE_URL || 'https://raw.githubusercontent.com/noahak07/sift/main/';
const ROOT = path.join(os.tmpdir(), 'sift-live');
const NEED = p => p === 'web.js' || p === 'lib.js' || p === 'package.json' || p.startsWith('host/') || p.startsWith('web/') || p === 'ui/ui.css';
const log = (...a) => console.log('[launcher]', ...a);
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const get = async p => { const r = await fetch(RAW + p + '?t=' + Date.now(), { signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error(p + ' ' + r.status); return Buffer.from(await r.arrayBuffer()); };

async function latest() { const m = JSON.parse((await get('version.json')).toString('utf8')); if (!m || !m.version || !Array.isArray(m.files)) throw new Error('bad version.json'); return m; }
async function download(m) {
  const dir = path.join(ROOT, m.version);
  if (fs.existsSync(path.join(dir, '.ok'))) return dir;
  fs.rmSync(dir, { recursive: true, force: true });
  for (const f of m.files.filter(f => NEED(f.path))) {
    if (/\.\.|^\//.test(f.path)) throw new Error('odd path');
    const b = await get(f.path); if (sha(b) !== f.sha256) throw new Error('checksum ' + f.path);
    const out = path.join(dir, f.path); fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, b);
  }
  if (!fs.existsSync(path.join(dir, 'host', 'main.js'))) throw new Error('no host/main.js');
  fs.writeFileSync(path.join(dir, '.ok'), '1'); return dir;
}

const bundled = path.join(__dirname, '..');
const bundledVer = (() => { try { return require('../package.json').version; } catch { return ''; } })();
let cur = { ver: bundledVer, dir: bundled }, child = null, stopping = false, bad = new Set(), fast = 0, startedAt = 0;

function run() {
  startedAt = Date.now();
  child = fork(path.join(cur.dir, 'host', 'main.js'), [], { cwd: cur.dir, env: process.env });
  log('running version', cur.ver || '?');
  child.on('exit', code => {
    child = null; if (stopping) return;
    if (Date.now() - startedAt < 15000) fast++; else fast = 0;
    if (fast >= 3 && cur.dir !== bundled) { log('version', cur.ver, 'keeps crashing; going back to the bundled one'); bad.add(cur.ver); cur = { ver: bundledVer, dir: bundled }; fast = 0; }
    log('site stopped (' + code + '), starting again'); setTimeout(run, fast ? 3000 : 500);
  });
}
function swap(next) {
  cur = next; if (!child) return;
  const old = child; stopping = true; old.once('exit', () => { stopping = false; run(); });
  old.kill('SIGTERM'); setTimeout(() => { try { old.kill('SIGKILL'); } catch { /* gone */ } }, 25000).unref();
}
async function check(first) {
  try {
    const m = await latest(); if (bad.has(m.version) || m.version === cur.ver) return;
    const dir = await download(m); log('new version', m.version, 'downloaded');
    if (first) cur = { ver: m.version, dir }; else swap({ ver: m.version, dir });
  } catch (e) { log('update check failed:', e.message); }
}
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { stopping = true; if (child) { child.once('exit', () => process.exit(0)); child.kill('SIGTERM'); setTimeout(() => process.exit(0), 22000).unref(); } else process.exit(0); });
(async () => {
  await Promise.race([check(true), new Promise(r => setTimeout(r, 30000))]);
  run();
  setInterval(() => check(false), Number(process.env.SIFT_UPDATE_EVERY) || 5 * 60e3);
})();
