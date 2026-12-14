'use strict';
// Sift's website, hosted on an always-on server (for example Render's free plan) so it keeps working when Sift is closed on your PC.
// Sift on your PC sends each new scan here. Logins, offices and the latest scan are kept in Upstash (free Redis), so a sleeping server loses nothing.
// Every secret comes from environment variables; nothing secret is in this repository.
const http = require('http');
const crypto = require('crypto');
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');
const WEB = require('../web.js');
const L = require('../lib.js');

const E = process.env;
const PORT = Number(E.PORT) || 10000;
const UP_URL = (E.UPSTASH_REDIS_REST_URL || '').replace(/\/+$/, ''), UP_TOKEN = E.UPSTASH_REDIS_REST_TOKEN || '';
const log = (...a) => console.log(new Date().toISOString(), ...a);
const sha = s => crypto.createHash('sha256').update(String(s)).digest();

/* ----- storage: Upstash over its REST API (or a local folder when testing without it) ----- */
const DIR = E.SIFT_DATA_DIR || path.join(__dirname, '.data');
const mem = {};
async function up(cmds) {
  const r = await fetch(UP_URL + '/pipeline', { method: 'POST', headers: { Authorization: 'Bearer ' + UP_TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify(cmds) });
  if (!r.ok) throw new Error('storage answered ' + r.status);
  return (await r.json()).map(x => { if (x.error) throw new Error(x.error); return x.result; });
}
const kv = UP_URL && UP_TOKEN ? {
  get: async k => (await up([['GET', k]]))[0],
  set: async (k, v) => { await up([['SET', k, v]]); },
  del: async ks => { if (ks.length) await up(ks.map(k => ['DEL', k])); },
} : {
  get: async k => { try { return fs.readFileSync(path.join(DIR, k.replace(/[^a-z0-9_.-]/gi, '_')), 'utf8'); } catch { return mem[k] ?? null; } },
  set: async (k, v) => { mem[k] = v; try { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(path.join(DIR, k.replace(/[^a-z0-9_.-]/gi, '_')), v); } catch { /* memory only */ } },
  del: async ks => { for (const k of ks) { delete mem[k]; try { fs.unlinkSync(path.join(DIR, k.replace(/[^a-z0-9_.-]/gi, '_'))); } catch { /* gone */ } } },
};
if (!(UP_URL && UP_TOKEN)) log('WARNING: UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN are not set. Logins and data will be lost when the server restarts.');

const persist = {
  load: async () => { const v = await kv.get('sift:store'); return v ? JSON.parse(v) : null; },
  save: async o => { await kv.set('sift:store', JSON.stringify(o)); },
};

/* ----- passwords the master can read are encrypted with SIFT_SECRET ----- */
const KEY = E.SIFT_SECRET ? crypto.scryptSync(E.SIFT_SECRET, 'sift-seal-v1', 32) : null;
const seal = s => { if (!KEY) return null; const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', KEY, iv), ct = Buffer.concat([c.update(String(s), 'utf8'), c.final()]); return 'a:' + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64'); };
const unseal = b => { try { if (!KEY || !b || !b.startsWith('a:')) return null; const raw = Buffer.from(b.slice(2), 'base64'), d = crypto.createDecipheriv('aes-256-gcm', KEY, raw.subarray(0, 12)); d.setAuthTag(raw.subarray(12, 28)); return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8'); } catch { return null; } };

/* ----- the latest scan, as sent by Sift ----- */
let snap = { updated: 0, onsaleAt: 0, events: [], onsale: [], sales: {}, logos: {}, stats: {}, minDays: 0, min7: 0, naOnly: true, pushedAt: 0 }, byId = new Map(), packed = null;
function setSnap(s) {
  snap = { updated: +s.updated || 0, onsaleAt: +s.onsaleAt || 0, events: Array.isArray(s.events) ? s.events : [], onsale: Array.isArray(s.onsale) ? s.onsale : [], sales: s.sales && typeof s.sales === 'object' ? s.sales : {},
    logos: s.logos && typeof s.logos === 'object' ? s.logos : {}, stats: s.stats || {}, minDays: +s.minDays || 0, min7: +s.min7 || 0, naOnly: s.naOnly !== false, pushedAt: +s.pushedAt || Date.now() };
  byId = new Map(snap.events.map(e => [e.id, e])); packed = null;
}
const CHUNK = 600000;
async function saveSnap(raw) {
  const b64 = zlib.gzipSync(raw, { level: 6 }).toString('base64'), gen = Date.now().toString(36), n = Math.ceil(b64.length / CHUNK);
  const old = await kv.get('sift:snap:meta').then(v => v ? JSON.parse(v) : null).catch(() => null);
  for (let i = 0; i < n; i++) await kv.set(`sift:snap:${gen}:${i}`, b64.slice(i * CHUNK, (i + 1) * CHUNK));
  await kv.set('sift:snap:meta', JSON.stringify({ gen, n }));
  if (old && old.gen !== gen) await kv.del(Array.from({ length: old.n }, (_, i) => `sift:snap:${old.gen}:${i}`));
}
// The copy kept in Upstash is only for restarts, so it is saved at most about every 45 minutes (the free plan caps traffic). Viewers always see the newest scan from memory.
let pending = null, lastSave = 0, saving = false;
async function flush() {
  if (!pending || saving) return; const s = pending; pending = null; saving = true;
  try { await saveSnap(Buffer.from(JSON.stringify(s))); lastSave = Date.now(); } catch (e) { log('saving the scan failed:', e.message); pending = pending || s; }
  saving = false;
}
function saveSoon() { if (Date.now() - lastSave > 45 * 60e3) flush(); }
setInterval(saveSoon, 60e3).unref();
const bye = async () => { await Promise.race([flush(), new Promise(r => setTimeout(r, 20000))]); process.exit(0); };
process.on('SIGTERM', bye); process.on('SIGINT', bye);
async function loadSnap() {
  const m = await kv.get('sift:snap:meta'); if (!m) return;
  const { gen, n } = JSON.parse(m); let b64 = '';
  for (let i = 0; i < n; i++) b64 += await kv.get(`sift:snap:${gen}:${i}`);
  setSnap(JSON.parse(zlib.gunzipSync(Buffer.from(b64, 'base64')).toString('utf8'))); log('loaded the saved scan:', snap.events.length, 'shows');
}

/* ----- what the website asks for ----- */
// The website asks for a page of 40 shows. The filtered lists are kept for a while, so a repeat click (a different site tab, a different sort) is answered from memory instead of filtering all the shows again.
const memo = new Map();
const keep = (k, fn) => { if (memo.has(k)) { const v = memo.get(k); memo.delete(k); memo.set(k, v); return v; } const v = fn(); memo.set(k, v); if (memo.size > 80) memo.delete(memo.keys().next().value); return v; };
const hidSig = (hs, ha) => crypto.createHash('md5').update(Object.keys(hs).sort().join('|') + '#' + Object.keys(ha).sort().join('|')).digest('hex');
function getPicks(o) {
  const na = o.country !== 'all', day = new Date().toISOString().slice(0, 10), bk = [snap.pushedAt, day, na, hidSig(o.hs, o.ha), o.q, o.gmin, o.smin, o.sdays, !!o.showHidden].join('~');
  const B = keep('b~' + bk, () => {
    const SS = { events: snap.events, settings: { minDays: snap.minDays, min7: snap.min7, naOnly: na }, hiddenShows: o.hs, hiddenArtists: o.ha };
    const base = L.pickList(SS, { site: 'All', q: o.q, gmin: o.gmin, smin: o.smin, sdays: o.sdays, showHidden: o.showHidden }), counts = {};
    for (const e of base) { const k = L.catOf(e); counts[k] = (counts[k] || 0) + 1; }
    const mine = L.pickStats(SS), ps = snap.stats || {};
    return { base, counts, stats: { total: ps.total || mine.total, parking: ps.parking || 0, hidden: (ps.hidden || 0) + mine.hidden, abroad: (ps.abroad || 0) + mine.abroad, soon: (ps.soon || 0) + mine.soon, slow: (ps.slow || 0) + mine.slow, shown: mine.shown } };
  });
  const sorted = keep('l~' + bk + '~' + o.site + '~' + o.sort, () => {
    const list = o.site === 'All' ? B.base.slice() : B.base.filter(e => L.catOf(e) === o.site), k = o.sort;
    if (k === 'getin') list.sort((a, b) => (a.getin ?? 1e9) - (b.getin ?? 1e9)); else if (k === 'capLow') list.sort((a, b) => (a.cap > 0 ? a.cap : 1e12) - (b.cap > 0 ? b.cap : 1e12)); else if (k === 'capHigh') list.sort((a, b) => (b.cap > 0 ? b.cap : -1) - (a.cap > 0 ? a.cap : -1)); else if (k === 'day') list.sort((a, b) => a.day.localeCompare(b.day)); else if (k !== 'score') list.sort((a, b) => (b[k] ?? -1) - (a[k] ?? -1));
    return list; // 'score' is already the order pickList returns
  });
  const mark = e => o.hs[e.id] ? { ...e, hidden: 'show' } : o.ha[L.artistKey(e.name)] ? { ...e, hidden: 'artist', hkey: L.artistKey(e.name) } : e;
  return { rows: sorted.slice(o.offset, o.offset + 40).map(o.showHidden ? mark : e => e), total: sorted.length, base: B.base.length, counts: B.counts, stats: B.stats, minDays: snap.minDays, min7: snap.min7 };
}
const getByIds = ids => ids.map(i => byId.get(i)).filter(Boolean).slice(0, 100);
const getSales = ids => { const out = {}; for (const id of ids) if (snap.sales[id]) out[id] = snap.sales[id]; return out; };
let site;
const VER = (() => { try { return require('../package.json').version; } catch { return ''; } })();
const getData = () => packed || (packed = site.pack({ updated: snap.updated, onsaleAt: snap.onsaleAt, onsale: snap.onsale, pushedAt: snap.pushedAt }));

/* ----- "Wrong URL" reports from people on the site, kept until Sift collects them ----- */
const flags = new Map();
const saveFlags = () => kv.set('sift:flags', JSON.stringify([...flags])).catch(() => {});
async function loadFlags() { try { const v = await kv.get('sift:flags'); if (v) for (const [id, x] of JSON.parse(v)) flags.set(id, x); } catch { /* none yet */ } }
const onFlag = async (by, id) => {
  const e = byId.get(id); if (!e || flags.size >= 2000) return;
  flags.set(id, { by, at: Date.now() }); e.url = ''; e.urlFallback = false; saveFlags(); // the link disappears for everyone straight away; Sift fixes it properly on its next visit
};

/* ----- Sift on the PC sends the scan here ----- */
const PUSH = E.SIFT_PUSH_TOKEN ? sha(E.SIFT_PUSH_TOKEN) : null, bad = new Map();
const readRaw = (req, max) => new Promise((ok, no) => { let n = 0; const parts = []; req.on('data', c => { n += c.length; if (n > max) { no(new Error('big')); req.destroy(); } else parts.push(c); }); req.on('end', () => ok(Buffer.concat(parts))); req.on('error', no); });
async function route(req, res, p, h) {
  if (p === '/health') { res.setHeader('X-Pushed-At', String(snap.pushedAt || 0)); h.send(res, 200, 'ok', 'text/plain'); return true; }
  if (p !== '/push' && p !== '/flags' && p !== '/flags/clear') return false;
  if (req.method !== (p === '/flags' ? 'GET' : 'POST')) { h.send(res, 404, 'Not found', 'text/plain'); return true; }
  const ip = h.ipOf(req), f = bad.get(ip) || { n: 0, until: 0 };
  if (f.until > Date.now()) { h.json(res, 429, { error: 'Too many tries.' }); return true; }
  const given = /^Bearer (.{8,200})$/.exec(req.headers.authorization || '');
  if (!PUSH || !given || !crypto.timingSafeEqual(sha(given[1]), PUSH)) { f.n++; if (f.n >= 5) f.until = Date.now() + 15 * 60e3; bad.set(ip, f); h.json(res, 401, { error: 'Wrong push token.' }); return true; }
  bad.delete(ip);
  if (p === '/flags') { h.json(res, 200, { flags: [...flags].map(([id, x]) => ({ id, by: x.by, at: x.at })) }); return true; }
  if (p === '/flags/clear') {
    try { const j = JSON.parse((await readRaw(req, 200e3)).toString('utf8')); for (const id of Array.isArray(j.ids) ? j.ids.slice(0, 2000) : []) flags.delete(String(id)); saveFlags(); h.json(res, 200, { ok: 1 }); } catch { h.json(res, 400, { error: 'Could not read that.' }); }
    return true;
  }
  try {
    let raw = await readRaw(req, 40e6); if (/gzip/.test(req.headers['content-encoding'] || '')) raw = zlib.gunzipSync(raw, { maxOutputLength: 200e6 });
    const s = JSON.parse(raw.toString('utf8')); if (!Array.isArray(s.events)) throw new Error('no events');
    s.pushedAt = Date.now(); setSnap(s);
    pending = { ...s, pushedAt: snap.pushedAt }; saveSoon();
    log('scan received:', snap.events.length, 'shows,', Object.keys(snap.sales).length, 'with sales');
    h.json(res, 200, { ok: 1, shows: snap.events.length });
  } catch (e) { log('push rejected:', e.message); h.json(res, 400, { error: 'Could not read that.' }); }
  return true;
}

(async () => {
  site = WEB.create({ file: '', persist, route, trustProxy: true, getStamp: () => ({ pushedAt: snap.pushedAt, ver: VER }), onFlag, getData, getPicks, getByIds, getSales, getLogos: async () => snap.logos, log, seal, unseal });
  await site.init(); await loadSnap().catch(e => log('no saved scan yet:', e.message)); await loadFlags();
  const mu = E.SIFT_MASTER_USER, mp = E.SIFT_MASTER_PASS;
  if (mu && mp) { if (!site.hasMaster() || !(await site.verify(mu, mp))) log('master login:', await site.setMaster(mu, mp)); }
  else log('WARNING: set SIFT_MASTER_USER and SIFT_MASTER_PASS so you can sign in.');
  if (!PUSH) log('WARNING: set SIFT_PUSH_TOKEN so Sift can send scans here.');
  if (!KEY) log('WARNING: set SIFT_SECRET (any long random text) so the master can see each person\'s password.');
  await site.start('lan', PORT); log('Sift website listening on', PORT);
})();
