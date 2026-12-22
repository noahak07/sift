// Unpacks a Chrome Web Store download (.crx) into a normal extension folder, with no extra packages.
const fs = require('fs'), path = require('path'), zlib = require('zlib');

const ID_RE = /^[a-p]{32}$/;
// The 32-letter extension id from a Chrome Web Store page address (or the id itself).
function storeId(s) {
  s = String(s || '').trim();
  if (ID_RE.test(s)) return s;
  try {
    const u = new URL(s);
    if (!/^(chromewebstore\.google\.com|chrome\.google\.com)$/.test(u.hostname)) return '';
    const m = u.pathname.split('/').find(x => ID_RE.test(x));
    return m || '';
  } catch { return ''; }
}

function zipStart(buf) {
  if (buf.length < 16 || buf.toString('latin1', 0, 4) !== 'Cr24') throw new Error('That download is not an extension file.');
  const v = buf.readUInt32LE(4);
  if (v === 3) return 12 + buf.readUInt32LE(8);
  if (v === 2) return 16 + buf.readUInt32LE(8) + buf.readUInt32LE(12);
  throw new Error('Unknown extension file version ' + v + '.');
}

// Writes every file of the zip into dest. Refuses paths that would land outside dest.
function unzip(zip, dest, limits = { files: 6000, bytes: 300e6 }) {
  let e = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65557); i--) if (zip.readUInt32LE(i) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('The extension file is damaged.');
  const count = zip.readUInt16LE(e + 10);
  let p = zip.readUInt32LE(e + 16), total = 0;
  if (count > limits.files) throw new Error('The extension has too many files.');
  const root = path.resolve(dest) + path.sep;
  for (let n = 0; n < count; n++) {
    if (zip.readUInt32LE(p) !== 0x02014b50) throw new Error('The extension file is damaged.');
    const method = zip.readUInt16LE(p + 10), csize = zip.readUInt32LE(p + 20), usize = zip.readUInt32LE(p + 24);
    const nl = zip.readUInt16LE(p + 28), xl = zip.readUInt16LE(p + 30), cl = zip.readUInt16LE(p + 32), off = zip.readUInt32LE(p + 42);
    const name = zip.toString('utf8', p + 46, p + 46 + nl);
    p += 46 + nl + xl + cl;
    if (name.endsWith('/')) continue;
    const out = path.resolve(dest, name);
    if (!out.startsWith(root) || /^[\\/]/.test(name) || name.split(/[\\/]/).includes('..')) throw new Error('The extension has an unsafe file path.');
    total += usize; if (total > limits.bytes) throw new Error('The extension is too big.');
    const dl = zip.readUInt16LE(off + 26), dx = zip.readUInt16LE(off + 28), start = off + 30 + dl + dx;
    const raw = zip.subarray(start, start + csize);
    const data = method === 0 ? raw : method === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: limits.bytes }) : null;
    if (!data) throw new Error('The extension uses a compression Sift cannot read.');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, data);
  }
}

function unpackCrx(buf, dest) {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  try { unzip(buf.subarray(zipStart(buf)), dest); if (!fs.existsSync(path.join(dest, 'manifest.json'))) throw new Error('The download has no manifest.json.'); }
  catch (e) { fs.rmSync(dest, { recursive: true, force: true }); throw e; }
}

const crxUrl = id => 'https://clients2.google.com/service/update2/crx?response=redirect&prodversion=140.0.0.0&acceptformat=crx2,crx3&x=' + encodeURIComponent('id=' + id + '&installsource=ondemand&uc');

// Names like __MSG_appName__ are looked up in the extension's own language files.
function niceName(dir, m) {
  let n = String(m.name || '');
  const k = /^__MSG_(.+)__$/.exec(n);
  if (k) {
    for (const loc of [m.default_locale, 'en', 'en_US']) {
      if (!loc) continue;
      try { const j = JSON.parse(fs.readFileSync(path.join(dir, '_locales', loc, 'messages.json'), 'utf8')); const key = Object.keys(j).find(x => x.toLowerCase() === k[1].toLowerCase()); if (key && j[key].message) return String(j[key].message); } catch { /* try next */ }
    }
  }
  return n;
}

// Sift does not load extensions whose job is to solve or get around CAPTCHAs.
const CAPTCHA_RE = /captcha|capsolver|2captcha|nopecha|anti-?captcha|recaptcha solver/i;
function isCaptchaSolver(dir, m) {
  const text = [m.name, m.short_name, m.description, niceName(dir, m)].map(x => String(x || '')).join(' ');
  if (CAPTCHA_RE.test(text)) return true;
  try { const j = JSON.parse(fs.readFileSync(path.join(dir, '_locales', m.default_locale || 'en', 'messages.json'), 'utf8')); return CAPTCHA_RE.test([j.extName, j.extDescription, j.appName, j.appDesc].map(x => x && x.message || '').join(' ')); } catch { return false; }
}

module.exports = { storeId, unpackCrx, crxUrl, niceName, isCaptchaSolver, ID_RE };
