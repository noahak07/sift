'use strict';
const { app, BrowserWindow, ipcMain, session, shell, dialog, Notification, Tray, Menu, nativeImage, safeStorage, clipboard } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const L = require('./lib.js');
const src = require('./sources.js');
const { ticketmetric } = require('./tm.js');
const updater = require('./update.js');
const AI = require('./ai.js');
const WEB = require('./web.js');
const TMAPI = require('./tmapi.js');
const VERSION = require('./package.json').version;

if (process.env.SIFT_DATA) app.setPath('userData', process.env.SIFT_DATA);
if (process.env.SIFT_TEST) {
  app.commandLine.appendSwitch('host-resolver-rules', 'MAP dataiq-mirror.vercel.app 127.0.0.1:8443, MAP app.ticketmetric.io 127.0.0.1:8443, MAP www.vividseats.com 127.0.0.1:8443, MAP api.anthropic.com 127.0.0.1:8443, MAP app.showsonsale.com 127.0.0.1:8443, MAP redirect.showsonsale.com 127.0.0.1:8443, MAP www.axs.com 127.0.0.1:8443, MAP neo.showsonsale.com 127.0.0.1:8443, MAP generativelanguage.googleapis.com 127.0.0.1:8443, MAP app.ticketmaster.com 127.0.0.1:8443, MAP www.eventim.us 127.0.0.1:8443, MAP www.ticketmaster.com 127.0.0.1:8443');
  app.commandLine.appendSwitch('ignore-certificate-errors');
}
if (!app.requestSingleInstanceLock()) { app.quit(); }

const TM_UPCOMING = src.ORIGIN.tm + '/dashboard/upcoming';
const TM_SALES = src.ORIGIN.tm + '/dashboard/secondary-top-selling';
const PART = { dataiq: 'persist:dataiq', tm: 'persist:tm', vivid: 'persist:vivid', verify: 'persist:verify', sos: 'persist:sos' };
const DEFAULTS = {
  fee: 3, cushion: 10, minDays: 14, min7: 10, bigName: 5000, hideBig: true, nosport: false,
  aiOn: true, aiDaily: 150, deepCount: 0, salesCount: 0, autoPull: 3, linkCount: 0, allShows: 1, // 0 means every show
  lists: { AXS: true, SeatGeek: true, Dice: true, AdmitOne: true, 'Primary Others': true, Ticketmaster: false },
  naOnly: true, everyHours: 24, startWithWindows: false, notify: true, web: 'off', webPort: 8787, webPublic: false
};
const NUMERIC = ['fee', 'cushion', 'minDays', 'min7', 'bigName', 'deepCount', 'salesCount', 'autoPull', 'linkCount', 'aiDaily', 'everyHours'];
const BOOLEAN = ['naOnly', 'aiOn', 'hideBig', 'nosport', 'startWithWindows', 'notify'];

let S = { tmOnly: [], urlChecks: {}, aiVivid: {}, ai: { day: '', n: 0, found: 0, searches: 0 }, tmapi: { day: '', n: 0, found: 0 }, settings: { ...DEFAULTS }, events: [], upcoming: [], details: {}, known: [], venueSites: {}, hiddenArtists: {}, hiddenShows: {}, watch: {}, faces: {}, lastScan: null };
const rt = { active: false, text: '', pct: 0, sources: {}, accounts: { dataiq: 'unknown', tm: 'unknown', sos: 'unknown' }, error: '', busy: {}, tick: 0 };
const run = { stop: false, tmWin: null, wins: [] };
let win = null, tray = null, quitting = false, artists = new Map();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const logFile = () => path.join(app.getPath('userData'), 'sift.log');
const log = (...a) => {
  const line = new Date().toISOString() + ' ' + a.map(x => (x && x.stack) || (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
  if (process.env.SIFT_TEST) console.log('[sift]', ...a);
  try { const f = logFile(); try { if (fs.statSync(f).size > 400e3) fs.renameSync(f, f + '.old'); } catch { /* new file */ } fs.appendFileSync(f, line + '\n'); } catch { /* cannot log */ }
};
process.on('uncaughtException', e => log('uncaught', e));
process.on('unhandledRejection', e => log('unhandled', e));

/* ---------- saving ---------- */
const stateFile = () => path.join(app.getPath('userData'), 'sift.json');
function loadState() {
  let o = {};
  try { o = JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch { /* first run */ }
  S = { ...S, ...o };
  S.onsale = S.onsale || { date: '', at: 0, rows: [] }; S.urlChecks = S.urlChecks || {}; S.pins = S.pins || {}; S.aiVivid = S.aiVivid || {}; S.ai = S.ai || { day: '', n: 0, found: 0, searches: 0 }; S.tmapi = S.tmapi || { day: '', n: 0, found: 0 };
  S.settings = { ...DEFAULTS, ...(o.settings || {}), lists: { ...DEFAULTS.lists, ...((o.settings || {}).lists || {}) } };
  // One-time move from the old small limits to "every show" (0).
  // Drop guessed Ticketmaster pages saved by older versions: ids starting with Z are not real page addresses (they give a 404).
  const bad = u => /ticketmaster\.com\/event\/Z/i.test(u || '');
  for (const e of S.events || []) if (e.urlFallback || bad(e.url)) { e.url = ''; e.urlFallback = false; }
  for (const k of S.known || []) if (bad(k.url)) k.url = '';
  for (const e of S.events || []) if (e.url && !e.urlFallback) { const s = L.siteFromUrl(e.url); if (s) e.site = s; }
  for (const e of S.upcoming || []) if (bad(e.url)) e.url = '';
  // Take back AI answers that were an artist, venue or home page instead of the one show, and let the helper try those shows again.
  S.details = S.details || {};
  for (const e of S.events || []) if (e.siteHow === 'ai' && e.url && !AI.isEventPage(e.url)) { e.url = ''; e.urlFallback = false; e.site = 'Unknown'; e.siteHow = ''; if (S.details[e.id]) delete S.details[e.id].aiTried; }
  S.known = (S.known || []).filter(k => !(k.how === 'ai' && k.url && !AI.isEventPage(k.url)));
  // One-time: Sift now scans once a day by itself. This turns it on for installs that had it off; after this the choice in Settings is respected.
  if (!(o.settings || {}).dailyScan) { if (!(S.settings.everyHours > 0)) S.settings.everyHours = 24; S.settings.dailyScan = 1; }
  if (!(o.settings || {}).allShows) { S.settings.deepCount = 0; S.settings.salesCount = 0; S.settings.linkCount = 0; S.settings.allShows = 1; }
}
let saveTimer = null;
// Saving writes the whole list, so it is batched: a save is requested often by the background helpers but done at most every 20 seconds.
function save() { if (!saveTimer) saveTimer = setTimeout(saveNow, 20000); }
function saveNow() {
  clearTimeout(saveTimer); saveTimer = null;
  try { const f = stateFile(), t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(S)); fs.renameSync(t, f); } catch (e) { log('save failed', e.message); }
}

/* ---------- telling the window ---------- */
let pushTimer = null, rtTimer = null;
// Progress text and status dots are tiny, so they go on their own channel. The big list is only sent when it really changes.
function pushRt() {
  if (rtTimer || pushTimer) return;
  rtTimer = setTimeout(() => { rtTimer = null; if (win && !win.isDestroyed()) win.webContents.send('rt', runtimeSnap()); }, 120);
}
// Background helpers touch many shows, and sending the whole list to the window each time makes it stutter, so they batch their updates.
let bgTimer = null;
const pushBg = () => { if (bgTimer) return; bgTimer = setTimeout(() => { bgTimer = null; push(); }, 8000); };
// While a scan runs the whole list changes constantly, and sending it every second makes the window crawl. During a scan it goes out at most every 15 seconds,
// except for a few seconds after you click something yourself, so your own actions still show up straight away.
let lastPush = 0, lastUser = 0;
function push() {
  if (pushTimer) return;
  const gap = rt.active && Date.now() - lastUser > 5000 ? 15000 : 0;
  pushTimer = setTimeout(() => {
    pushTimer = null; lastPush = Date.now();
    if (win && !win.isDestroyed()) win.webContents.send('state', snapshot());
  }, Math.max(250, lastPush + gap - Date.now()));
}
const host = { state: 'off', at: 0, note: '', shows: 0, sig: '', busy: false, last: 0, ping: 0 };
let hostCfg = () => null;
const runtimeSnap = () => ({ host: { on: !!hostCfg(), state: host.state, at: host.at, note: host.note, shows: host.shows }, web: site ? site.status() : null, tunnel: { state: tun.state, url: tun.url, note: tun.note }, active: rt.active, text: rt.text, pct: rt.pct, sources: rt.sources, accounts: rt.accounts, error: rt.error, busy: rt.busy, saved: savedNames(), version: VERSION, update: rt.update || '', updateNote: rt.updateNote || '' });
// Individual sales live in their own file and are sent to the window only for the cards it is showing right now.
const salesFile = () => path.join(app.getPath('userData'), 'sales.json');
let SALES = {}, salesTimer = null, salesDirty = false, want = new Set();
function loadSales() {
  try { SALES = JSON.parse(fs.readFileSync(salesFile(), 'utf8')) || {}; } catch { SALES = {}; }
  for (const [id, d] of Object.entries(S.details || {})) if (d && d.sales) { if (!SALES[id]) SALES[id] = d.sales; delete d.sales; salesDirty = true; }
}
function saveSalesNow() {
  clearTimeout(salesTimer); salesTimer = null; if (!salesDirty) return;
  try { const f = salesFile(), t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(SALES)); fs.renameSync(t, f); salesDirty = false; } catch (e) { log('sales save failed', e.message); }
}
const saveSales = () => { salesDirty = true; if (!salesTimer) salesTimer = setTimeout(saveSalesNow, 60000); };
const snapshot = () => {
  const { known, venueSites, urlChecks, aiVivid, details, ...rest } = S;
  const dv = Object.assign({}, details);
  for (const id of want) if (SALES[id]) dv[id] = { ...(dv[id] || {}), sales: SALES[id] };
  return { ...rest, details: dv, runtime: runtimeSnap() };
};
function prog(text, pct) { rt.text = text; if (pct != null) rt.pct = pct; pushRt(); }
function source(name, state, note) { rt.sources[name] = { state, note }; if (state === 'bad') log('source problem', name, note); pushRt(); }
function account(which, state) { rt.accounts[which] = state; pushRt(); }

/* ---------- fix links with a list ---------- */
const linkState = e => e.siteHow === 'pinned' ? 'pinned' : e.tmBad ? 'wrong' : !e.url || e.urlFallback ? 'missing' : (e.siteHow === 'id' && !(S.urlChecks[e.tmId] && S.urlChecks[e.tmId].ok === true)) ? 'guess' : 'good';
const csvCell = v => { v = v == null ? '' : String(v); return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
function parseCsv(text) {
  const rows = []; let row = [], cur = '', q = false; text = String(text).replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); cur = ''; if (row.some(x => x !== '')) rows.push(row); row = []; }
    else cur += c;
  }
  row.push(cur); if (row.some(x => x !== '')) rows.push(row);
  return rows;
}
const LINK_COLS = ['id', 'rank', 'status', 'name', 'venue', 'city', 'state', 'date', 'sold_7d', 'get_in', 'site_now', 'url_now', 'correct_url'];
function exportLinks() {
  const list = L.pickList(S, { site: 'All', q: '' }).map(e => ({ e, st: linkState(e) })).filter(x => x.st !== 'good' && x.st !== 'pinned');
  const lines = [LINK_COLS.join(',')];
  list.forEach(({ e, st }, i) => lines.push([e.id, i + 1, st, e.name, e.venue, e.city, e.state, e.day, e.s7, e.getin == null ? '' : e.getin, e.site === 'Unknown' ? '' : e.site, e.url || '', ''].map(csvCell).join(',')));
  const file = path.join(app.getPath('userData'), 'links-export.csv');
  fs.writeFileSync(file, '\uFEFF' + lines.join('\r\n') + '\r\n');
  return { file, n: list.length };
}
function importLinkList(file) {
  const rows = parseCsv(fs.readFileSync(file, 'utf8'));
  const head = (rows.shift() || []).map(x => String(x).trim().toLowerCase()), ci = head.indexOf('id'), cu = head.indexOf('correct_url');
  if (ci < 0 || cu < 0) throw new Error('This file needs the columns id and correct_url (use the file from Export).');
  const byId = new Map(S.events.map(e => [String(e.id), e])); let pinned = 0, skipped = 0, unknown = 0;
  for (const r of rows) {
    const url = String(r[cu] || '').trim(); if (!url) continue;
    if (!/^https:\/\/[^\s]+$/i.test(url) || url.length > 600) { skipped++; continue; }
    const e = byId.get(String(r[ci]).trim()); if (!e) { unknown++; continue; }
    S.pins[e.id] = { url, site: L.siteName(L.siteFromUrl(url)) || L.siteFromUrl(url) || 'Other', name: e.name, day: e.day, at: Date.now() };
    pinned++;
  }
  retag(); save(); push();
  log('imported links', file, pinned, 'pinned', skipped, 'skipped', unknown, 'unknown');
  return { pinned, skipped, unknown };
}

/* ---------- your own browser extensions ---------- */
// Unpacked extension folders (the ones with a manifest.json) are loaded into Sift's browser windows. Electron supports only part of the Chrome extension system, so a few extensions will not work.
const EXT_SESSIONS = ['dataiq', 'tm', 'vivid', 'sos'], extIds = new Map();
async function loadExt(p) {
  const out = { path: p, name: path.basename(p), version: '', error: '' }, ids = [];
  try {
    const m = JSON.parse(fs.readFileSync(path.join(p, 'manifest.json'), 'utf8'));
    out.name = String(m.name || out.name).slice(0, 80); out.version = String(m.version || '').slice(0, 20);
    for (const w of EXT_SESSIONS) { const s = ses(w), ex = await (s.extensions ? s.extensions.loadExtension(p, { allowFileAccess: true }) : s.loadExtension(p, { allowFileAccess: true })); ids.push([w, ex.id]); }
    extIds.set(p, ids);
  } catch (e) { out.error = String(e.message || e).replace(/\s+/g, ' ').slice(0, 200); log('extension', p, out.error); }
  return out;
}
// Opens an extension's toolbar popup (the dropdown under its pinned icon), or its settings page when it has no popup, in a Sift window. Each site's browser keeps its own copy of an extension's saved settings, so you choose which one to set up.
function extOptions(p, which) {
  p = String(p); which = EXT_SESSIONS.includes(which) ? which : 'tm';
  const id = (extIds.get(p) || []).find(x => x[0] === which);
  if (!id) throw new Error('This extension is not loaded yet. Check the error under it in Settings.');
  const m = JSON.parse(fs.readFileSync(path.join(p, 'manifest.json'), 'utf8'));
  const page = (m.action && m.action.default_popup) || (m.browser_action && m.browser_action.default_popup) || (m.options_ui && m.options_ui.page) || m.options_page;
  if (!page) throw new Error('This extension has no settings page or popup to open.');
  const w = new BrowserWindow({ width: 560, height: 760, parent: win || undefined, title: (m.name || 'Extension') + ' settings (' + ({ dataiq: 'DataIQ', tm: 'TicketMetric', vivid: 'Vivid Seats', sos: 'Shows On Sale' })[which] + ')', autoHideMenuBar: true, webPreferences: { partition: PART[which], sandbox: true, contextIsolation: true } });
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.loadURL('chrome-extension://' + id[1] + '/' + String(page).replace(/^\/+/, '')).catch(() => {});
}
async function loadAllExt() { for (const x of S.extensions || []) Object.assign(x, await loadExt(x.path)); pushRt(); }

/* ---------- sessions and windows ---------- */
const SOS = 'https://app.showsonsale.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/' + process.versions.chrome + ' Safari/537.36';
const ses = which => { const s = session.fromPartition(PART[which]); s.setUserAgent(UA); return s; };

async function hidden(which, url) {
  const w = new BrowserWindow({ show: false, width: 1400, height: 1000, webPreferences: { partition: PART[which], backgroundThrottling: false, sandbox: true, contextIsolation: true } });
  w.webContents.setUserAgent(UA);
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.setAudioMuted(true);
  // A site's own pop-up message (like "An error occurred while loading the application") must never appear on your screen from a background window.
  try {
    const dbg = w.webContents.debugger; dbg.attach('1.3');
    dbg.on('message', (ev, method) => { if (method === 'Page.javascriptDialogOpening') dbg.sendCommand('Page.handleJavaScriptDialog', { accept: false }).catch(() => {}); });
    dbg.sendCommand('Page.enable').catch(() => {});
  } catch { /* fine */ }
  w.webContents.on('console-message', (e, level, message) => {
    const m = typeof e.message === 'string' ? e.message : message;
    if (typeof m === 'string' && m.startsWith('@@')) prog('TicketMetric: ' + m.slice(2));
  });
  if (url) { try { await w.loadURL(url); } catch (e) { if (!/ERR_ABORTED/.test(String(e))) { w.destroy(); throw e; } } }
  return w;
}

async function tmRun(w, url, job) {
  try { await w.loadURL(url); } catch (e) { if (!/ERR_ABORTED/.test(String(e))) throw e; }
  await sleep(1200);
  await w.webContents.executeJavaScript('window.__siftStop = false');
  const work = w.webContents.executeJavaScript(`(${ticketmetric.toString()})(${JSON.stringify(job)})`, true);
  const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('TicketMetric took too long')), 20 * 60e3));
  return Promise.race([work, timeout]);
}

function signIn(which) {
  const cfg = which === 'dataiq'
    ? { url: src.ORIGIN.dataiq + '/', title: 'Sign in to DataIQ' }
    : which === 'sos' ? { url: SOS + '/login', title: 'Sign in to Shows On Sale (click Terminate connection if it asks)' }
    : { url: src.ORIGIN.tm + '/authentication/login', title: 'Sign in to TicketMetric' };
  const w = new BrowserWindow({ width: 520, height: 760, parent: win || undefined, title: cfg.title, autoHideMenuBar: true, webPreferences: { partition: PART[which], sandbox: true, contextIsolation: true } });
  w.webContents.setUserAgent(UA);
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.loadURL(cfg.url).catch(() => {});
  // Shows On Sale has a CAPTCHA, so a remembered login only fills in the username and password. You solve the CAPTCHA and press Sign in yourself.
  if (which === 'sos') {
    const c = readCreds().sos;
    if (c && c.u && c.p) w.webContents.on('did-finish-load', () => {
      try { if (/\/login/.test(new URL(w.webContents.getURL()).pathname)) w.webContents.executeJavaScript(`(${fillLogin.toString()})(${JSON.stringify(c.u)}, ${JSON.stringify(c.p)}, false)`, true).catch(() => {}); } catch { /* window closed */ }
    });
  }
  const check = async () => {
    if (w.isDestroyed()) return;
    let ok = false;
    if (which === 'dataiq') ok = await src.dataiqSignedIn(ses('dataiq'));
    else if (which === 'sos') {
      // Signed in only counts once the site really hands over the list. If it is asking you to
      // "Terminate connection" (it allows one connection at a time), the window stays open until you click it.
      try {
        const u = new URL(w.webContents.getURL());
        if (u.origin === SOS && !/\/login/.test(u.pathname)) {
          const st = await w.webContents.executeJavaScript(`fetch('https://neo.showsonsale.com/api/events?q=America%2FNew_York&es=-1&p=all&d=0&y=${new Date().toLocaleDateString('en-CA')}&t=1&da=0&co=US&co=CA&c=0&it=false&uoh=false', { credentials: 'include' }).then(r => r.status).catch(() => 0)`, true);
          const txt = await w.webContents.executeJavaScript(`document.body ? document.body.innerText.slice(0, 4000) : ''`, true).catch(() => '');
          ok = st === 200 && !/terminate/i.test(txt);
        }
      } catch { ok = false; }
    }
    else { try { const u = new URL(w.webContents.getURL()); ok = u.origin === src.ORIGIN.tm && !/\/authentication\//.test(u.pathname); } catch { ok = false; } }
    if (ok && !w.isDestroyed()) { account(which, 'ok'); w.close(); if (which === 'sos') setTimeout(() => readSos(), 500); }
  };
  const timer = setInterval(check, 2000);
  w.on('closed', () => { clearInterval(timer); if (rt.accounts[which] !== 'ok') push(); });
}

/* ---------- remembered logins (encrypted by Windows, never leave this PC) ---------- */
const credFile = () => path.join(app.getPath('userData'), 'logins.bin');
const testPlain = () => !!process.env.SIFT_TEST && !safeStorage.isEncryptionAvailable(); // only in automated tests on machines without Windows encryption
function readCreds() {
  try { const raw = fs.readFileSync(credFile()); return JSON.parse(testPlain() ? raw.toString('utf8') : safeStorage.decryptString(raw)); } catch { return {}; }
}
function writeCreds(o) {
  if (!safeStorage.isEncryptionAvailable() && !testPlain()) throw new Error('This PC cannot encrypt saved logins');
  const t = credFile() + '.tmp';
  fs.writeFileSync(t, testPlain() ? Buffer.from(JSON.stringify(o)) : safeStorage.encryptString(JSON.stringify(o)));
  fs.renameSync(t, credFile());
  savedCache = null;
}
let savedCache = null;
const savedNames = () => { if (!savedCache) { const c = readCreds(); savedCache = { dataiq: (c.dataiq && c.dataiq.u) || '', tm: (c.tm && c.tm.u) || '', sos: (c.sos && c.sos.u) || '', anthropic: c.anthropic ? 'API key' : '', gemini: c.gemini ? 'API key' : '', tmapi: c.tmapi ? 'API key' : '', host: (c.host && c.host.u) || '' }; } return savedCache; };

// Fills in the site's own sign-in form inside the page, the way a person would. Runs in the page, so the password never goes anywhere else.
async function fillLogin(u, p, submit = true) {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const vis = e => e && e.offsetParent !== null && !e.disabled;
  const setv = (el, v) => { el.focus(); const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value'); d.set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
  for (let step = 0; step < 4; step++) {
    const pw = [...document.querySelectorAll('input[type=password]')].find(vis);
    const texts = [...document.querySelectorAll('input[type=email],input[type=text],input:not([type])')].filter(vis);
    const user = texts.find(i => /user|email|login|name/i.test(i.name + i.id + i.placeholder + (i.autocomplete || ''))) || texts[0];
    if (!pw && !user) { await sleep(1000); continue; }
    if (user && user.value !== u) setv(user, u);
    if (pw) setv(pw, p);
    await sleep(300);
    if (!submit) return !!(pw || user);
    const btn = [...document.querySelectorAll('button,input[type=submit]')].find(b => vis(b) && /sign.?in|log.?in|continue|next|submit/i.test(b.textContent || b.value || '')) || document.querySelector('button[type=submit]');
    if (btn) btn.click(); else ((pw || user).form || {}).requestSubmit && (pw || user).form.requestSubmit();
    await sleep(2500);
    if (pw) return true;
  }
  return false;
}

// Signs in with the remembered login in a hidden window. Returns true when the site accepts it.
async function autoSignIn(which) {
  const c = readCreds()[which];
  if (!c || !c.u || !c.p) return false;
  log('auto sign-in', which);
  const url = which === 'dataiq' ? src.ORIGIN.dataiq + '/' : src.ORIGIN.tm + '/authentication/login';
  let w = null;
  try {
    w = await hidden(which, url);
    await sleep(1500);
    // The page usually navigates away once the login is accepted, which ends the script early. That is fine, so errors are ignored and the result is checked below.
    await w.webContents.executeJavaScript(`(${fillLogin.toString()})(${JSON.stringify(c.u)}, ${JSON.stringify(c.p)})`, true).catch(() => {});
    for (let i = 0; i < 20; i++) {
      await sleep(1000);
      let ok;
      if (which === 'dataiq') ok = await src.dataiqSignedIn(ses('dataiq'));
      else { try { const u = new URL(w.webContents.getURL()); ok = u.origin === src.ORIGIN.tm && !/\/authentication\//.test(u.pathname); } catch { ok = false; } }
      if (ok) { account(which, 'ok'); return true; }
    }
    log('auto sign-in did not work for', which);
    return false;
  } catch (e) { log('auto sign-in failed', which, e.message); return false; }
  finally { if (w && !w.isDestroyed()) w.destroy(); }
}

// Whenever DataIQ or TicketMetric drops you back to "Sign in needed", sign back in by itself with the remembered login (at most once every 3 minutes per site).
const authTry = {}; let authBusy = false;
async function authTick() {
  if (authBusy || quitting) return;
  for (const which of ['dataiq', 'tm']) {
    if (rt.accounts[which] !== 'out') continue;
    const c = readCreds()[which]; if (!c || !c.u || !c.p) continue;
    if (Date.now() - ((authTry[which] || {}).at || 0) < 3 * 60e3) continue;
    authTry[which] = { at: Date.now() }; authBusy = true;
    try { await autoSignIn(which); } finally { authBusy = false; }
  }
}
setInterval(authTick, 20e3); setTimeout(authTick, 12e3);

// Is TicketMetric still signed in? It only allows one session, so signing in somewhere else logs Sift out.
async function checkTm() {
  let w = null;
  try {
    w = await hidden('tm', src.ORIGIN.tm + '/dashboard/secondary-top-selling');
    await sleep(3500);
    const u = new URL(w.webContents.getURL());
    const ok = u.origin === src.ORIGIN.tm && !/\/authentication\//.test(u.pathname);
    if (ok) account('tm', 'ok');
    else if (!(await autoSignIn('tm'))) account('tm', 'out');
  } catch (e) { log('tm check', e.message); }
  finally { if (w && !w.isDestroyed()) w.destroy(); }
}

/* ---------- reading TicketMetric ---------- */
function mergeKnown(rows) {
  const today = new Date().toISOString().slice(0, 10);
  const map = new Map(S.known.map(k => [k.day + '|' + L.norm(k.venue) + '|' + L.artistKey(k.name), k]));
  for (const k of rows) {
    if (!k.day) continue;
    const key = k.day + '|' + L.norm(k.venue) + '|' + L.artistKey(k.name);
    const old = map.get(key) || {};
    map.set(key, { ...old, ...k, url: k.url || old.url, sale: k.sale || old.sale });
  }
  S.known = [...map.values()].filter(k => k.day >= today && !L.isParking(k.name));
  const count = {};
  for (const k of S.known) { const v = L.venueKey(k.venue, k.city); (count[v] = count[v] || {})[k.site] = ((count[v] || {})[k.site] || 0) + 1; }
  const learned = {};
  for (const [v, c] of Object.entries(count)) learned[v] = Object.entries(c).sort((a, b) => b[1] - a[1])[0][0];
  S.venueSites = { ...Object.fromEntries(L.SEED_AXS.map(v => [v, 'AXS'])), ...S.venueSites, ...learned };
}

function scoreEvents(raw) {
  artists = L.artistStats(raw);
  const prev = new Map(S.events.map(e => [e.id, e]));
  const first = !prev.size;
  const out = [];
  for (const e of raw) {
    if (L.isParking(e.name)) continue;
    Object.assign(e, L.scoreEvent(e, artists.get(L.artistKey(e.name)), S.settings));
    const old = prev.get(e.id);
    e.isNew = !first && !old;
    e.since = old ? e.total - old.total : null;
    e.site = old ? old.site : 'Unknown'; e.siteHow = old ? old.siteHow : '';
    if (old && old.url) e.url = old.url;
    out.push(e);
  }
  S.events = out;
  const keep = new Set(out.map(e => e.id));
  for (const id of Object.keys(S.details)) if (!keep.has(id) && !String(id).startsWith('tm|')) delete S.details[id];
  for (const id of Object.keys(SALES)) if (!keep.has(id) && !String(id).startsWith('tm|')) { delete SALES[id]; salesDirty = true; }
  retag();
}
function retag() {
  for (const e of S.events) { const c = S.urlChecks[e.tmId]; e.tmBad = !!(c && c.ok === false); if (!e.vsId && S.aiVivid[vkey(e)]) { e.vsId = S.aiVivid[vkey(e)]; e.vsHow = 'ai'; } }
  L.tagSites(S.events, S.known, S.venueSites);
  // Links you imported from the fix-links list stay on their shows through every scan and every finder.
  for (const e of S.events) { const p = S.pins && S.pins[e.id]; if (p && p.url) { e.url = p.url; e.urlFallback = false; e.site = p.site || 'Other'; e.siteHow = 'pinned'; } }
  // Shows TicketMetric knows about that DataIQ does not list, so the All shows tab can hold both sources.
  const have = new Set(S.events.map(e => e.day + '|' + L.norm(e.venue) + '|' + L.artistKey(e.name)));
  const up = new Map(S.upcoming.map(u => [u.day + '|' + L.norm(u.venue) + '|' + L.artistKey(u.name), u]));
  const only = [];
  for (const k of S.known) {
    const key = k.day + '|' + L.norm(k.venue) + '|' + L.artistKey(k.name);
    if (have.has(key) || L.isParking(k.name)) continue;
    const u = up.get(key) || {};
    only.push({ id: 'tm|' + key, name: k.name, venue: k.venue, city: k.city || u.city || '', day: k.day, site: k.url ? (L.siteFromUrl(k.url) || k.site) : k.site, url: k.url || u.url || '', sale: k.sale || u.sale || '', maxPrice: u.maxPrice != null ? u.maxPrice : null });
  }
  S.tmOnly = only;
  for (const u of S.upcoming) {
    const a = artists.get(L.artistKey(u.name));
    Object.assign(u, L.scoreUpcoming(u, a), { big: !!a && a.total >= S.settings.bigName });
  }
  // Today's public on-sales from Shows On Sale, scored by how the artist has resold and how big the venue is.
  for (const u of (S.onsale && S.onsale.rows) || []) {
    const a = artists.get(L.artistKey(u.artist || u.name)) || artists.get(L.artistKey(u.name));
    Object.assign(u, L.scoreUpcoming(u, a), { big: !!a && a.total >= S.settings.bigName });
  }
}

/* ---------- reading Shows On Sale (today's public on-sales, US and Canada) ---------- */
let sosBusy = false;
async function checkSos() {
  let w = null;
  try {
    // Never signed in on this PC: don't open the site at all, just wait for the Sign in button.
    const ck = await ses('sos').cookies.get({ domain: 'showsonsale.com' });
    if (!ck.length) { account('sos', 'out'); return; }
    w = await hidden('sos', SOS + '/dashboard');
    await sleep(3500);
    const u = new URL(w.webContents.getURL());
    account('sos', u.origin === SOS && !/\/login/.test(u.pathname) ? 'ok' : 'out');
  } catch (e) { log('sos check', e.message); }
  finally { if (w && !w.isDestroyed()) w.destroy(); }
}
const sosNum = s => { const n = Number(String(s || '').replace(/[^0-9]/g, '')); return n > 0 && n < 400000 ? n : 0; };
async function readSos(manual) {
  if (sosBusy || quitting) return false;
  sosBusy = true; let w = null;
  try {
    source('Shows On Sale', 'ok', "Reading today's presales and on-sales…");
    w = await hidden('sos', SOS + '/dashboard');
    await sleep(3000);
    const here = new URL(w.webContents.getURL());
    if (here.origin !== SOS || /\/login/.test(here.pathname)) { account('sos', 'out'); source('Shows On Sale', 'bad', 'Sign in needed'); return false; }
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York';
    const today = new Date().toLocaleDateString('en-CA', { timeZone: tz });
    const apiFor = t => `https://neo.showsonsale.com/api/events?q=${encodeURIComponent(tz)}&es=-1&p=all&d=0&y=${today}&t=${t}&da=0&co=US&co=CA&c=0&it=false&uoh=false`;
    const rows = []; const seen = new Set(); let okAny = false;
    for (const [t, kind] of [[0, 'Presale'], [1, 'Public sale']]) {
      const r = await w.webContents.executeJavaScript(`(async () => {
        const r = await fetch(${JSON.stringify(apiFor(t))}, { credentials: 'include' });
        if (!r.ok) return { error: r.status };
        const j = await r.json();
        return { rows: (j.events || []).map(x => ({ id: x.primaryEventId, name: x.name, artist: x.artistGroupName, venue: x.venue, cap: x.venueCapacity, city: x.city, state: x.state, country: x.country, vd: x.venueDate, pre: x.presaleBeginDateTime, pub: x.publicSaleDateTime, hi: x.highPrice, cur: x.currencySymbol, url: x.eventUrl, tm: !!(x.isTicketmaster || x.isLiveNation) })) };
      })()`, true);
      if (!r || r.error) {
        if (r && (r.error === 401 || r.error === 403)) { account('sos', 'out'); source('Shows On Sale', 'bad', 'Sign in needed'); return false; }
        continue;
      }
      okAny = true;
      for (const x of r.rows) {
        const when = kind === 'Presale' ? (x.pre || '') : (x.pub || '');
        if (!when || /^0001/.test(when) || !x.vd || (x.country !== 'United States' && x.country !== 'Canada')) continue;
        const d = new Date(when); if (isNaN(d)) continue;
        if (d.toLocaleDateString('en-CA', { timeZone: tz }) !== today) continue; // only shows that go on sale today
        const key = x.id + '|' + kind; if (seen.has(key)) continue; seen.add(key);
        const sale = d.toLocaleDateString('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
        let url = ''; try { const u = new URL(String(x.url || '')); if (u.protocol === 'https:') url = u.href; } catch { /* no link */ }
        rows.push({ id: 'sos|' + key, kind, name: String(x.name || '').slice(0, 200), artist: String(x.artist || '').slice(0, 120), venue: String(x.venue || '').slice(0, 160), city: [x.city, x.state].filter(Boolean).join(', '), day: String(x.vd).slice(0, 10), sale, cap: sosNum(x.cap), maxPrice: x.cur === '$' && x.hi > 0 ? x.hi : null, site: x.tm ? 'Ticketmaster' : 'Other', market: '', url });
      }
    }
    if (!okAny) { source('Shows On Sale', 'bad', 'Could not read the list'); return false; }
    S.onsale = { date: today, at: Date.now(), rows };
    account('sos', 'ok');
    source('Shows On Sale', 'ok', `${rows.length} US and Canada presales and on-sales today`);
    retag(); save(); push();
    return true;
  } catch (e) { log('sos read', e.message); source('Shows On Sale', 'bad', String(e.message).slice(0, 120)); return false; }
  finally { sosBusy = false; if (w && !w.isDestroyed()) w.destroy(); }
}
// Once a day at 7:00 AM (or when Sift is first open after 7), never again that day unless you press Refresh.
/* ---------- finding the real ticket page through Shows On Sale ("On any day" search) ---------- */
// Follows Shows On Sale's own signed link until it reaches the ticket seller's page for that one show.
function resolveRedirect(first) {
  return new Promise(resolve => {
    let settled = false; const fin = v => { if (!settled) { settled = true; resolve(v); } };
    const step = (url, n) => {
      if (n > 6) return fin(null);
      let moved = false, req;
      try { req = require('electron').net.request({ url, session: ses('sos'), redirect: 'manual', useSessionCookies: true }); } catch { return fin(null); }
      req.setHeader('user-agent', UA);
      req.on('redirect', (status, method, next) => {
        moved = true; try { req.abort(); } catch { /* done */ }
        let u; try { u = new URL(next); } catch { return fin(null); }
        if (u.protocol !== 'https:') return fin(null);
        if (!/(^|\.)showsonsale\.com$/.test(u.hostname) && !AI.RESALE.test(next) && AI.isEventPage(next)) return fin(next);
        step(next, n + 1);
      });
      req.on('response', r => { r.on('data', () => {}); r.on('error', () => {}); if (!moved) fin(null); });
      req.on('error', () => { if (!moved) fin(null); });
      req.end();
      setTimeout(() => { if (!moved) { try { req.abort(); } catch { /* done */ } fin(null); } }, 15000);
    };
    step(first, 0);
  });
}
const sosStat = { day: '', n: 0, found: 0 }, sosCache = new Map();
const shareWords = (a, b) => { const A = new Set(L.norm(a).split(' ').filter(Boolean)), B = new Set(L.norm(b).split(' ').filter(Boolean)); let k = 0; for (const t of A) if (B.has(t)) k++; return k / Math.max(1, Math.min(A.size, B.size)); };
// Looking up ticket pages on Shows On Sale only happens overnight, from 1 AM until 7 AM on this PC's clock, so it stays out of the way (and out of the one-connection limit) in the daytime.
const inFindHours = () => { const h = new Date().getHours(); return h >= 1 && h < 7; };
async function sosFindTick() {
  if (sosBusy || quitting || rt.accounts.sos !== 'ok') return;
  if (!inFindHours() && !process.env.SIFT_TEST) return;
  const day = new Date().toLocaleDateString('en-CA'); if (sosStat.day !== day) Object.assign(sosStat, { day, n: 0, found: 0 });
  const tried = id => { const d = S.details[id]; return d && d.sosTried && Date.now() - d.sosTried < 7 * 864e5; };
  const cand = picks().filter(e => (!e.url || e.urlFallback) && !tried(e.id)).slice(0, 120);
  if (!cand.length) return;
  const groups = new Map();
  for (const e of cand) { const k = L.artistKey(e.name); if (!k) continue; if (groups.has(k)) groups.get(k).push(e); else if (groups.size < 4) groups.set(k, [e]); }
  if (!groups.size) return;
  sosBusy = true; let w = null;
  try {
    const ck = await ses('sos').cookies.get({ domain: 'showsonsale.com' }); if (!ck.length) { account('sos', 'out'); return; }
    w = await hidden('sos', SOS + '/dashboard'); await sleep(3000);
    const here = new URL(w.webContents.getURL());
    if (here.origin !== SOS || /\/login/.test(here.pathname)) { account('sos', 'out'); return; }
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York';
    const today = new Date().toLocaleDateString('en-CA', { timeZone: tz }), tomorrow = new Date(Date.now() + 864e5).toLocaleDateString('en-CA', { timeZone: tz }), from = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
    const names = [...groups.values()].map(g => g[0].name.split(/:| - /)[0].replace(/[,&]/g, ' ').replace(/\s+/g, ' ').trim());
    const asked = await Promise.all(names.map(async (n, i) => {
      const hit = sosCache.get(L.artistKey(n)); if (hit && Date.now() - hit.at < 36e5) return hit.rows;
      const api = `https://neo.showsonsale.com/api/events?q=${encodeURIComponent(tz)}&es=-1&p=all&d=-1&y=${today}&t=5&da=0&co=all&c=0&n=${encodeURIComponent(n)}&it=false&uoh=false&w=${tomorrow}`;
      const r = await w.webContents.executeJavaScript(`(async () => { const c = new AbortController(); setTimeout(() => c.abort(), 70000); try { const r = await fetch(${JSON.stringify(api)}, { credentials: 'include', signal: c.signal }); if (!r.ok) return { error: r.status }; const j = await r.json(); return { rows: (j.events || []).filter(x => (x.venueDate || '') >= ${JSON.stringify(from)}).map(x => ({ name: x.name, venue: x.venue, vd: x.venueDate, st: x.saleType, url: x.eventUrl })) }; } catch (e) { return { error: String(e) }; } })()`, true).catch(e => ({ error: String(e.message) }));
      if (r.error) { if (r.error === 401 || r.error === 403) account('sos', 'out'); return null; }
      sosCache.set(L.artistKey(n), { at: Date.now(), rows: r.rows }); return r.rows;
    }));
    const keys = [...groups.keys()];
    for (let i = 0; i < keys.length; i++) {
      const rows = asked[i]; const shows = groups.get(keys[i]);
      if (!rows) continue; // the lookup itself failed: try these again later
      for (const e of shows) {
        sosStat.n++;
        const d = (S.details[e.id] = S.details[e.id] || {}); d.sosTried = Date.now();
        const cands = rows.filter(r => String(r.vd).slice(0, 10) === e.day && r.url && (shareWords(r.venue, e.venue) >= 0.5 || L.norm(r.venue).includes(L.norm(e.venue)) || L.norm(e.venue).includes(L.norm(r.venue))))
          .sort((a, b) => (/\/public/.test(b.url) ? 1 : 0) - (/\/public/.test(a.url) ? 1 : 0));
        for (const c of cands.slice(0, 2)) {
          source('Shows On Sale links', 'ok', `Looking up ${e.name}… (${sosStat.found} found today)`);
          const final = await resolveRedirect(c.url);
          if (!final) continue;
          const cur = S.events.find(x => x.id === e.id) || e;
          if (cur.url && !cur.urlFallback) break;
          cur.url = final; cur.urlFallback = false; cur.site = L.siteName(L.siteFromUrl(final)) || L.siteFromUrl(final) || 'Other'; cur.siteHow = 'sos'; sosStat.found++;
          mergeKnown([{ name: cur.name, venue: cur.venue, city: cur.city, day: cur.day, site: cur.site, url: final }]);
          const k = S.known.find(x => x.url === final); if (k) k.how = 'sos';
          log('sos find', cur.name, '|', cur.day, '|', new URL(final).host);
          break;
        }
      }
    }
    source('Shows On Sale links', 'ok', `${sosStat.found} ticket pages found today (${sosStat.n} shows looked up)`);
    retag(); save(); pushBg();
  } catch (e) { log('sos find', e.message); }
  finally { sosBusy = false; if (w && !w.isDestroyed()) w.destroy(); }
}
function onsaleTick() {
  if (rt.accounts.sos !== 'ok' || sosBusy || quitting) return;
  const now = new Date(), today = now.toLocaleDateString('en-CA');
  if (now.getHours() < 7) return;
  if (!S.onsale || S.onsale.date !== today) readSos();
}

async function readTicketmetric(w) {
  const set = S.settings;
  const markets = Object.keys(set.lists).filter(m => set.lists[m]);
  const problems = [], found = [];
  const out = () => { account('tm', 'out'); source('TicketMetric', 'bad', 'Sign in needed'); return false; };
  prog('TicketMetric: upcoming sales…', 12);
  let r = await tmRun(w, TM_UPCOMING, { kind: 'upcoming', maxPages: 20 });
  if (r.error === 'signin' && await autoSignIn('tm')) r = await tmRun(w, TM_UPCOMING, { kind: 'upcoming', maxPages: 20 });
  if (r.error === 'signin') return out();
  if (r.error) problems.push(r.error);
  else {
    S.upcoming = r.rows.filter(u => !L.isParking(u.name)).map(u => ({ ...u, day: L.dayOf(u.date), site: L.siteName(u.market) }));
    mergeKnown(S.upcoming.map(u => ({ name: u.name, venue: u.venue, city: u.city.split(',')[0], day: u.day, site: u.site, url: u.url, sale: u.sale })));
  }
  account('tm', 'ok');
  for (let i = 0; i < markets.length && !run.stop; i++) {
    const market = markets[i];
    prog(`TicketMetric: finding ${market} shows…`, 18 + i * 6);
    r = await tmRun(w, TM_SALES, { kind: 'marketList', market, maxPages: 20 });
    if (r.error === 'signin') return out();
    if (r.error) { problems.push(market + ': ' + r.error); continue; }
    const site = market === 'Primary Others' ? 'Other' : market;
    found.push(...r.rows.map(x => ({ name: x.name, venue: x.venue, city: x.city, day: L.dayOf(x.date), site })));
    const want = Math.min(r.total || 0, 2000);
    if (r.rows.length < want * 0.8) problems.push(`read ${r.rows.length} of ${want} ${market} shows`);
  }
  mergeKnown(found);
  retag();
  source('TicketMetric', problems.length ? 'bad' : 'ok', problems.length ? problems[0] : `${found.length + S.upcoming.length} shows matched to a ticket site`);
  return true;
}

/* ---------- looking closely at a few shows ---------- */
// The list of shows is rebuilt at most every 10 seconds for the background helpers (building it for 30,000 shows is not free).
let picksMemo = { t: 0, ev: null, list: [] };
const picks = () => { if (picksMemo.ev !== S.events || Date.now() - picksMemo.t > 10000) picksMemo = { t: Date.now(), ev: S.events, list: L.pickList(S, { site: 'All', q: '' }) }; return picksMemo.list; };

// A Ticketmaster link for a show believed to sell on AXS, Dice and so on is probably the resale page, so it is not used.
const okLink = (e, got) => L.siteName(got.market) !== 'Ticketmaster' || !e.site || e.site === 'Ticketmaster' || e.site === 'Unknown' || e.siteHow === 'confirmed';

// Extra hidden TicketMetric windows let several lookups run at the same time.
const closeWins = () => { for (const x of run.wins) if (x && !x.isDestroyed()) x.destroy(); run.wins = []; };
async function tmParallel(w, events, salePages, size, onPart) {
  const wins = [w];
  for (let i = 1; i < Math.min(3, Math.ceil(events.length / size)) && !run.stop; i++) { try { const x = await hidden('tm'); run.wins.push(x); wins.push(x); } catch { break; } }
  const queue = []; for (let i = 0; i < events.length; i += size) queue.push(events.slice(i, i + size));
  let fatal = '';
  await Promise.all(wins.map(async win => {
    while (queue.length && !run.stop && !fatal) {
      const part = queue.shift();
      let r; try { r = await tmRun(win, TM_SALES, { kind: 'sales', salePages, events: part.map(e => ({ key: e.id, name: e.name, venue: e.venue, city: e.city, day: e.day })) }); } catch (e) { r = { error: e.message }; }
      if (r.error) { fatal = r.error; return; }
      onPart(part, r);
    }
  }));
  return fatal;
}

/* ---------- individual sales for every upcoming show (DataIQ and TicketMetric-only) ---------- */
const SALES_WINS = 4, SALES_BATCH = 6;
function salesTargets() {
  const from = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
  const real = S.events.filter(e => !L.isParking(e.name) && e.day >= from && (S.settings.naOnly === false || L.inNA(e)));
  const only = (S.tmOnly || []).filter(e => e.day >= from).map(e => ({ id: e.id, name: e.name, venue: e.venue, city: e.city, day: e.day, score: -1, tmOnly: true }));
  const at = id => (S.details[id] || {}).salesAt || 0;
  // never-read shows first (best scores first), then the ones read longest ago; anything read in the last 30 minutes is skipped
  return [...real, ...only].filter(e => Date.now() - at(e.id) > 30 * 60e3).sort((a, b) => at(a.id) - at(b.id) || (b.score ?? -1) - (a.score ?? -1));
}
// Writes the TicketMetric calls the page makes (method, host, path, parameter names only) to the log, so the fast route can be found.
function recordNet(win) {
  try {
    const dbg = win.webContents.debugger; if (!dbg.isAttached()) dbg.attach('1.3');
    const seen = new Set();
    dbg.on('message', (ev, method, p) => {
      if (method !== 'Network.requestWillBeSent' || !p || !p.request || !/Fetch|XHR/.test(p.type || '')) return;
      try { const u = new URL(p.request.url); const k = p.request.method + ' ' + u.host + u.pathname + (u.search ? ' ?' + [...u.searchParams.keys()].join(',') : ''); if (!seen.has(k) && seen.size < 60) { seen.add(k); log('tm net', k); } } catch { /* ignore */ }
    });
    dbg.sendCommand('Network.enable').catch(() => {});
  } catch { /* fine */ }
}
let relogP = null;
const relogin = () => relogP || (relogP = autoSignIn('tm').finally(() => { relogP = null; }));
async function collectSales(list) {
  if (!list.length || run.stop) return;
  if (rt.accounts.tm === 'out' && !(await relogin())) { source('TicketMetric sales', 'bad', 'Sign in needed'); return; }
  const det = id => (S.details[id] = S.details[id] || {});
  const total = list.length; let done = 0, rows = 0, fails = 0, fatal = '';
  const queue = []; for (let i = 0; i < list.length; i += SALES_BATCH) queue.push({ part: list.slice(i, i + SALES_BATCH), tries: 0, pages: i < 1500 ? 5 : 2 });
  const wins = [];
  for (let i = 0; i < Math.min(SALES_WINS, queue.length) && !run.stop; i++) { try { const x = await hidden('tm'); run.wins.push(x); wins.push(x); if (i === 0) recordNet(x); } catch { break; } }
  if (!wins.length) return;
  source('TicketMetric sales', 'ok', `0 of ${total.toLocaleString('en-US')} shows`);
  await Promise.all(wins.map(async win => {
    while (queue.length && !run.stop && !fatal) {
      const job = queue.shift();
      let r; try { r = await tmRun(win, TM_SALES, { kind: 'sales', salePages: job.pages, events: job.part.map(e => ({ key: e.id, name: e.name, venue: e.venue, city: e.city, day: e.day })) }); } catch (e) { r = { error: e.message }; }
      if (r.error) {
        if (r.error === 'signin') { account('tm', 'out'); if (job.tries++ < 3 && await relogin()) { queue.unshift(job); continue; } fatal = 'signin'; return; }
        if (job.tries++ < 2) queue.push(job);
        if (++fails >= 8) { fatal = r.error; return; }
        continue;
      }
      fails = 0;
      for (const e of job.part) {
        const d = det(e.id); d.salesAt = Date.now();
        const got = r.results[e.id];
        if (!got) continue;
        SALES[e.id] = (got.sales || []).slice(0, 40); d.salesTotal = got.totalRows; d.salesNote = got.note || ''; d.seatgeek = got.seatgeek; rows += (got.sales || []).length;
        const real = !e.tmOnly && S.events.find(x => x.id === e.id);
        if (real && got.url && got.market && okLink(real, got)) { real.site = L.siteName(got.market); real.siteHow = 'confirmed'; real.url = got.url; real.urlFallback = false; mergeKnown([{ name: real.name, venue: real.venue, city: real.city, day: real.day, site: real.site, url: got.url }]); }
      }
      done += job.part.length;
      source('TicketMetric sales', 'ok', `${done.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} shows, ${rows.toLocaleString('en-US')} sales`);
      saveSales(); save(); pushBg();
    }
  }));
  if (fatal) source('TicketMetric sales', 'bad', fatal === 'signin' ? 'Sign in needed' : fatal);
  else if (!run.stop) source('TicketMetric sales', 'ok', `${done.toLocaleString('en-US')} shows done, ${rows.toLocaleString('en-US')} sales`);
  saveSales(); save(); push();
}

async function deepCheck(list, w, opts = {}) {
  const det = id => (S.details[id] = S.details[id] || {});
  const dq = ses('dataiq');
  prog('DataIQ: section sales…', 62);
  const zones = await src.dataiqZones(dq, list.map(e => e.id));
  for (const [id, z] of Object.entries(zones)) det(id).zones = z;
  push();

  // DataIQ fresh pulls take about a minute each, so they run in the background while everything else is read.
  const pullCount = opts.pull === 0 ? 0 : (opts.pull ?? S.settings.autoPull) || 1e9; // a setting of 0 means every show
  const stale = list.filter(e => !(S.details[e.id] && S.details[e.id].zones && Date.now() - S.details[e.id].zones.pulledAt < 36e5 * 12)).slice(0, pullCount);
  const pullTask = (async () => {
    for (let i = 0; i < stale.length && !run.stop; i++) {
      source('DataIQ pulls', 'ok', `fresh section sales ${i + 1} of ${stale.length} (about a minute each)`);
      const r = await src.dataiqPull(dq, stale[i].id, stale[i].name, () => run.stop, u => hidden('dataiq', u));
      if (r.zone) det(stale[i].id).zones = r.zone;
      push();
      if (r.error && /limit|allowed|quiet|queue|wait|hour|day/i.test(r.error)) { source('DataIQ pulls', 'bad', r.error); return; }
    }
    if (stale.length) source('DataIQ pulls', 'ok', `${stale.length} refreshed`);
  })().catch(e => { log('pulls', e); source('DataIQ pulls', 'bad', e.message); });

  const vividTask = (async () => {
    const withVivid = list.filter(e => e.vsId);
    if (!withVivid.length || run.stop) return;
    prog('Vivid and TicketMetric: reading…', 68);
    const r = await src.vividCollect(ses('vivid'), url => hidden('vivid', url), withVivid.map(e => e.vsId), t => prog(t, 72), () => run.stop);
    for (const e of withVivid) if (r.out[e.vsId]) { const d = det(e.id); d.vivid = L.analyzeSections(r.out[e.vsId]); d.checked = Date.now(); }
    source('Vivid', r.error ? 'bad' : 'ok', r.error || `${Object.keys(r.out).length} shows checked`);
    save(); push();
  })().catch(e => { log('vivid', e); source('Vivid', 'bad', e.message); });

  const salesTask = opts.noSales ? Promise.resolve() : collectSales(opts.salesList || list).catch(e => { log('sales', e); source('TicketMetric sales', 'bad', e.message); });

  await Promise.all([vividTask, salesTask, pullTask]);
  save();
}

/* ---------- finding the primary ticket page ---------- */
// DataIQ only links Ticketmaster shows. For the rest (AXS, Dice, ...) TicketMetric has a "View on <site>" link,
// so look each top pick up there until it has a link.
async function findLinks(w, limit) {
  const rank = e => (e.url && !e.urlFallback ? 9 : e.siteHow === 'confirmed' ? 5 : e.site === 'Unknown' ? 0 : 1);
  const need = picks().filter(e => (!e.url || e.urlFallback) && !(S.details[e.id] && S.details[e.id].linkTried && Date.now() - S.details[e.id].linkTried < 36e5 * 6))
    .sort((a, b) => rank(a) - rank(b)).slice(0, limit);
  if (!need.length || !w || run.stop || rt.accounts.tm === 'out') return;
  let n = 0, done = 0; const why = {};
  prog(`TicketMetric: finding ticket pages (0 of ${need.length})…`, 90);
  const fatal = await tmParallel(w, need, 0, 5, (part, r) => {
    for (const e of part) {
      const got = r.results[e.id]; if (!got) continue;
      (S.details[e.id] = S.details[e.id] || {}).linkTried = Date.now();
      if (got.seatgeek) S.details[e.id].seatgeek = got.seatgeek;
      if (got.url && got.market && okLink(e, got)) { e.site = L.siteName(got.market); e.siteHow = 'confirmed'; e.url = got.url; e.urlFallback = false; n++; mergeKnown([{ name: e.name, venue: e.venue, city: e.city, day: e.day, site: e.site, url: got.url }]); }
      else { why[got.note || 'no link'] = (why[got.note || 'no link'] || 0) + 1; log('link lookup', e.name, '|', e.venue, '|', e.day, '|', got.note || 'no link', '|', got.seen || ''); }
    }
    done += part.length;
    prog(`TicketMetric: finding ticket pages (${done} of ${need.length})…`, 90 + Math.round(done / need.length * 8));
    source('Ticket pages', 'ok', `${n} found, ${done} of ${need.length} looked up` + (Object.keys(why).length ? ' (' + Object.entries(why).map(([k, v]) => v + ' ' + k).join(', ') + ')' : ''));
    save(); push();
  });
  if (fatal) { if (fatal === 'signin') account('tm', 'out'); source('Ticket pages', 'bad', fatal === 'signin' ? 'Sign in needed' : fatal); }
}

/* ---------- a scan ---------- */
async function scan(auto) {
  if (rt.active) return;
  rt.active = true; run.stop = false; run.wins = []; rt.error = ''; rt.sources = {}; rt.pct = 1; rt.busy = {};
  let w = null;
  const had = new Set(S.events.map(e => e.id));
  try {
    prog('Reading DataIQ…', 2);
    let r;
    try { r = await src.dataiqCollect(ses('dataiq'), t => prog(t, 6)); } catch (e) { r = { error: 'Could not reach DataIQ: ' + e.message }; }
    if (r.error === 'signin' && await autoSignIn('dataiq')) { try { r = await src.dataiqCollect(ses('dataiq'), t => prog(t, 6)); } catch (e) { r = { error: 'Could not reach DataIQ: ' + e.message }; } }
    if (r.error === 'signin') { account('dataiq', 'out'); throw new Error('Sign in to DataIQ to start.'); }
    if (r.error) throw new Error(r.error);
    account('dataiq', 'ok');
    source('DataIQ', 'ok', `${r.events.length.toLocaleString('en-US')} shows`);
    scoreEvents(r.events);
    S.lastScan = Date.now(); save(); push();

    try {
      w = await hidden('tm'); run.tmWin = w;
      if (!run.stop) await readTicketmetric(w);
    } catch (e) { source('TicketMetric', 'bad', e.message); }
    retag();
    save(); push();

    const salesRun = collectSales(salesTargets()).catch(e => { log('sales', e); source('TicketMetric sales', 'bad', e.message); });
    if (!run.stop) { try { await deepCheck(S.settings.deepCount > 0 ? picks().slice(0, S.settings.deepCount) : picks(), w, { noSales: true }); } catch (e) { log('deepCheck', e); source('Close look', 'bad', e.message); } }
    if (!run.stop) { try { await findLinks(w, S.settings.linkCount || 1e9); } catch (e) { log('findLinks', e); source('Ticket pages', 'bad', e.message); } }
    await salesRun;
    prog(run.stop ? 'Stopped.' : 'Done.', 100);
    if (!run.stop && (auto || !win || !win.isFocused()) && S.settings.notify && Notification.isSupported()) {
      const fresh = picks().filter(e => !had.has(e.id) && e.score >= 75).length;
      if (fresh) new Notification({ title: 'Sift', body: `${fresh} new strong pick${fresh > 1 ? 's' : ''} found.` }).show();
    }
  } catch (e) {
    rt.error = e.message; prog('', 0);
  } finally {
    if (w && !w.isDestroyed()) w.destroy();
    closeWins();
    rt.active = false; rt.busy = {}; save(); push();
  }
}

/* ---------- background helpers: check links, then ask the AI about what is still missing ---------- */
const vkey = e => e.day + '|' + L.norm(e.venue) + '|' + L.artistKey(e.name);
const HEX = /^[0-9A-F]{16}$/;
const BLOCKED = /access denied|pardon|robot|captcha|just a moment|attention required|are you human|unusual traffic/i;

// A Ticketmaster page from DataIQ is only trusted once its title matches the show.
function titleVerdict(title, e) {
  if (!title || BLOCKED.test(title)) return null;
  const t = L.norm(title);
  const d = new Date(e.day + 'T12:00:00');
  const dateText = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  if (/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* \d{1,2}, \d{4}/i.test(title) && !title.includes(dateText)) return false;
  return L.overlap(e.name, t) >= 0.5;
}
let verifyLight = false;
async function pageTitle(url) {
  let w = null;
  try {
    if (!verifyLight) { verifyLight = true; ses('verify').webRequest.onBeforeRequest({ urls: ['*://*/*'] }, (d, cb) => cb({ cancel: ['image', 'media', 'font', 'stylesheet'].includes(d.resourceType) })); }
    w = await hidden('verify');
    const loaded = new Promise(res => { w.webContents.once('did-finish-load', res); w.webContents.once('did-fail-load', res); setTimeout(res, 15000); });
    w.loadURL(url).catch(() => {});
    await loaded; await sleep(1500);
    return { title: w.webContents.getTitle(), url: w.webContents.getURL() };
  } catch { return { title: '', url: '' }; } finally { if (w && !w.isDestroyed()) w.destroy(); }
}
const bg = { checking: false, asking: false, errorUntil: 0, notified: false };
async function verifyTick() {
  if (bg.checking || quitting) return;
  const hasKey = savedNames().tmapi; // with a Ticketmaster key, the API gets the first look and the page title is the second check
  const e = picks().find(x => HEX.test(x.tmId || '') && !x.tmBad && x.url && x.siteHow === 'id' && (!hasKey || (S.details[x.id] && S.details[x.id].tmapiTried)) && !(S.urlChecks[x.tmId] && Date.now() - S.urlChecks[x.tmId].at < 36e5 * 72));
  if (!e) return;
  bg.checking = true;
  try {
    const { title, url: finalUrl } = await pageTitle(e.url);
    const ok = titleVerdict(title, e);
    S.urlChecks[e.tmId] = { ok, at: Date.now() };
    if (ok === false) {
      log('wrong ticketmaster page', e.name, '|', e.day, '|', title);
      e.tmBad = true; e.url = ''; e.site = 'Unknown'; e.siteHow = ''; retag(); save(); pushBg();
    } else {
      // Ticketmaster addresses sometimes forward to TicketWeb or another seller: keep the real page and name.
      const real = L.siteFromUrl(finalUrl);
      if (ok && real && /^https:/.test(finalUrl) && finalUrl !== e.url) { e.url = finalUrl; e.site = real; mergeKnown([{ name: e.name, venue: e.venue, city: e.city, day: e.day, site: real, url: finalUrl }]); pushBg(); }
      save();
    }
  } catch (x) { log('verify', x.message); } finally { bg.checking = false; }
}

const aiDay = () => { const t = new Date().toISOString().slice(0, 10); if (S.ai.day !== t) S.ai = { day: t, n: 0, found: 0, searches: 0 }; return S.ai; };
async function askTick() {
  if (bg.asking || quitting || !S.settings.aiOn || Date.now() < bg.errorUntil) return;
  const creds = readCreds(), gkey = (creds.gemini || {}).p, ckey = (creds.anthropic || {}).p;
  if (!gkey && !ckey) { if (!bg.notified) { bg.notified = true; source('AI helper', 'ok', 'Add a free Gemini key (or a Claude key) in Settings to turn it on'); } return; }
  const st = aiDay(), lim = S.settings.aiDaily;
  if (lim > 0 && st.n >= lim) { source('AI helper', 'ok', `Paused for today: ${st.n} looked up (limit ${lim}), ${st.found} found`); return; }
  const recent = id => { const d = S.details[id]; return d && d.aiTried && Date.now() - d.aiTried < 36e5 * 24 * 7; };
  const ok = x => !recent(x.id) && !(HEX.test(x.tmId || '') && !x.tmBad && x.url && !(S.urlChecks[x.tmId]));
  // Shows with no real ticket page come first (best picks first); Vivid-only gaps wait until those are done.
  const list = picks();
  const e = list.find(x => ok(x) && (!x.url || x.urlFallback)) || list.find(x => ok(x) && !x.vsId);
  if (!e) { source('AI helper', 'ok', `Nothing left to look up (${st.found} found today)`); return; }
  bg.asking = true;
  const id = e.id, needPrimary = !e.url || e.urlFallback, needVivid = !e.vsId;
  try {
    source('AI helper', 'ok', `Looking up ${e.name}… (${st.n} today, ${st.found} found)`);
    const f = (u, o) => require('electron').net.fetch(u, o);
    let r, who = gkey ? 'Gemini' : 'Claude';
    if (gkey) {
      try { r = await AI.lookup(gkey, e, needPrimary, needVivid, f, 'gemini'); bg.gemWait = 0; bg.gem429 = 0; bg.gemOk = true; }
      catch (x) {
        // Gemini's free allowance ran out or it is busy: use Claude for this show if there is a Claude key, else wait.
        if ((x.status === 429 || x.status === 503 || x.status === 404 || x.noSearch) && ckey) { who = 'Claude'; r = await AI.lookup(ckey, e, needPrimary, needVivid, f, 'claude'); }
        else {
          // Google's message for 'no free search on this plan' reads the same as 'too many requests a minute'. Three quota errors in a row, and no success yet this session, means the former.
          if (x.status === 429) { bg.gemWait = Math.min(3600e3, (bg.gemWait || 60e3) * 2); bg.gem429 = (bg.gem429 || 0) + 1; if (!bg.gemOk && bg.gem429 >= 3) x.noSearch = true; }
          throw x;
        }
      }
    } else r = await AI.lookup(ckey, e, needPrimary, needVivid, f, 'claude');
    const cur = S.events.find(x => x.id === id) || e;
    const d = (S.details[id] = S.details[id] || {}); d.aiTried = Date.now(); d.aiNote = r.note || '';
    st.n++; st.searches += r.searches;
    if (r.primary) {
      cur.url = r.primary.url; cur.urlFallback = false; cur.site = L.siteName(r.primary.site); cur.siteHow = 'ai'; st.found++;
      mergeKnown([{ name: cur.name, venue: cur.venue, city: cur.city, day: cur.day, site: cur.site, url: cur.url }]);
      // the merge above keeps this as a confirmed match; mark it so the card still says an AI found it
      const k = S.known.find(x => x.url === cur.url); if (k) k.how = 'ai';
    }
    if (r.vivid) { S.aiVivid[vkey(cur)] = r.vivid; cur.vsId = r.vivid; cur.vsHow = 'ai'; if (!r.primary) st.found++; }
    log('ai lookup', who, cur.name, '|', cur.day, '|', r.primary ? r.primary.url : '-', '|', r.vivid || '-', '|', r.note, '|', r.searches, 'searches');
    save(); pushBg();
  } catch (x) {
    log('ai error', x.status || '', x.message);
    if (x.status === 402 || /prepay|credits? (are|is) depleted/i.test(x.message || '')) { bg.errorUntil = Date.now() + 2 * 36e5; source('AI helper', 'bad', `Your Gemini credit is used up (${aiDay().found} links found today). Add credit in Google AI Studio, under Billing, and Sift carries on by itself.`); }
    else if (x.noSearch) { bg.errorUntil = Date.now() + 6 * 36e5; source('AI helper', 'bad', "Google's free Gemini plan has no web search for this key. Turn on billing for it in Google AI Studio (search is then 5,000 a month free), or add a Claude key."); }
    else if (x.status === 404 && /no longer available|not found/i.test(x.message)) { bg.errorUntil = Date.now() + 6 * 36e5; source('AI helper', 'bad', 'Google has switched off the Gemini models Sift tries for this key. Add a Claude key instead.'); }
    else if (x.status === 401) { bg.errorUntil = Date.now() + 36e5; source('AI helper', 'bad', 'The API key was rejected. Check it in Settings.'); }
    else if (x.status === 429 || x.status === 529 || x.status === 503) { const w = Math.max(bg.gemWait || 60e3, (x.retryAfter || 0) * 1e3); bg.errorUntil = Date.now() + w; source('AI helper', 'ok', w > 120e3 ? `Free allowance used up, trying again in ${Math.round(w / 60e3)} minutes` : 'Busy, waiting a minute…'); }
    else { bg.errorUntil = Date.now() + 5 * 60e3; source('AI helper', 'bad', x.message.slice(0, 140)); }
  } finally { bg.asking = false; }
}
setInterval(verifyTick, 5000);
// Ticket pages looked up by Claude in the chat arrive as files named claude-links-*.json in Sift's data folder. Each one is checked the same way as the AI helper's answers, then renamed to .done.
function importLinks() {
  // Lists of checked links as spreadsheets (links-fixed*.csv) are pinned the same way as the Import button does, then renamed to .done.
  try {
    for (const n of fs.readdirSync(app.getPath('userData')).filter(n => /^links-fixed.*\.csv$/i.test(n))) {
      const f = path.join(app.getPath('userData'), n);
      try { const o = importLinkList(f); log('auto import', n, o.pinned + ' pinned,', o.skipped + ' skipped,', o.unknown + ' unknown'); } catch (e) { log('auto import failed', n, e.message); }
      try { fs.renameSync(f, f.replace(/\.csv$/i, '') + '.done'); } catch { /* leave it */ }
    }
  } catch { /* no data folder yet */ }
  let names = []; try { names = fs.readdirSync(app.getPath('userData')).filter(n => /^claude-links.*\.json$/.test(n)); } catch { return; }
  for (const n of names) {
    const f = path.join(app.getPath('userData'), n); let rows = [];
    try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); rows = Array.isArray(j) ? j : (j.links || []); } catch { continue; }
    let set = 0;
    for (const r of rows) {
      const u = AI.cleanUrl(r.url); if (!u || AI.RESALE.test(u) || !AI.isEventPage(u)) continue;
      const key = L.artistKey(r.name || '');
      let c = S.events.filter(e => e.day === r.day && L.artistKey(e.name) === key);
      if (c.length > 1 && r.venue) { const v = L.norm(r.venue); const w = c.filter(e => { const x = L.norm(e.venue); return x === v || x.includes(v) || v.includes(x); }); if (w.length) c = w; }
      for (const e of c) {
        if (e.url && !e.urlFallback && e.siteHow !== 'ai' && e.siteHow !== 'venue' && e.siteHow !== 'id') continue; // never replace a page TicketMetric confirmed
        e.url = u; e.urlFallback = false; e.site = L.siteName(L.siteFromUrl(u)) || L.siteFromUrl(u) || 'Other'; e.siteHow = 'ai'; set++;
        mergeKnown([{ name: e.name, venue: e.venue, city: e.city, day: e.day, site: e.site, url: u }]);
        const k = S.known.find(x => x.url === u); if (k) k.how = 'ai';
      }
    }
    try { fs.renameSync(f, f.replace(/\.json$/, '') + '.done'); } catch { /* leave it */ }
    log('import links', n, rows.length + ' rows,', set + ' shows set');
    if (set) { retag(); save(); push(); }
  }
}
setInterval(importLinks, 30e3); setTimeout(importLinks, 6000);
// Ticketmaster's free API: exact pages for Ticketmaster shows, and a check that DataIQ's Ticketmaster ids point at the right show.
const tmDay = () => { const t = new Date().toISOString().slice(0, 10); if (S.tmapi.day !== t) S.tmapi = { day: t, n: 0, found: 0 }; return S.tmapi; };
let tmBusy = false, tmPause = 0, tmNote = false;
let tmWait = false;
async function tmapiTick() {
  if (tmBusy || quitting || Date.now() < tmPause) return;
  const key = (readCreds().tmapi || {}).p;
  if (!key) return;
  // Runs in the same overnight window as the Shows On Sale link finder (1 AM to 7 AM on this PC), so the two work on the ticket pages together.
  if (!inFindHours() && !process.env.SIFT_TEST) { if (!tmWait) { tmWait = true; source('Ticketmaster API', 'ok', 'Waiting for 1 AM, then it runs with Shows On Sale until 7 AM'); } return; }
  tmWait = false;
  const st = tmDay();
  if (st.n >= 4700) { if (!tmNote) { tmNote = true; source('Ticketmaster API', 'ok', `Paused for today: ${st.n} calls used`); } return; }
  tmNote = false;
  const recent = id => { const d = S.details[id]; return d && d.tmapiTried && Date.now() - d.tmapiTried < 36e5 * 24 * 14; };
  const e = picks().find(x => !recent(x.id) && !(x.url && !x.urlFallback && x.siteHow !== 'id' && x.siteHow !== 'venue'));
  if (!e) { source('Ticketmaster API', 'ok', `Nothing left to check (${st.found} pages found today)`); return; }
  tmBusy = true;
  const id = e.id, hadHex = HEX.test(e.tmId || '') && !!e.url && e.siteHow === 'id';
  try {
    const counter = { n: 0 };
    const r = await TMAPI.lookup(key, e, (u, o) => require('electron').net.fetch(u, o), counter);
    st.n += counter.n;
    const cur = S.events.find(x => x.id === id) || e;
    const d = (S.details[id] = S.details[id] || {}); d.tmapiTried = Date.now();
    if (r && r.url) {
      st.found++;
      if (hadHex && !r.url.includes(cur.tmId)) { S.urlChecks[cur.tmId] = { ok: false, at: Date.now() }; cur.tmBad = true; log('wrong ticketmaster page (api)', cur.name, '|', cur.day, '|', r.url); }
      else if (hadHex) S.urlChecks[cur.tmId] = { ok: true, at: Date.now() };
      cur.url = r.url; cur.urlFallback = false; cur.site = L.siteFromUrl(r.url) || 'Ticketmaster'; cur.siteHow = 'confirmed';
      mergeKnown([{ name: cur.name, venue: cur.venue, city: cur.city, day: cur.day, site: cur.site, url: cur.url }]);
      pushBg();
    }
    source('Ticketmaster API', 'ok', `${st.n} calls today, ${st.found} pages found`);
    save();
  } catch (x) {
    log('tm api error', x.status || '', x.message);
    if (x.status === 401 || x.status === 403) { tmPause = Date.now() + 36e5; source('Ticketmaster API', 'bad', 'The key was rejected. Check it in Settings.'); }
    else if (x.status === 429) { tmPause = Date.now() + 60e3; source('Ticketmaster API', 'ok', 'Busy, waiting a minute…'); }
    else { tmPause = Date.now() + 2 * 60e3; source('Ticketmaster API', 'bad', x.message.slice(0, 120)); }
  } finally { tmBusy = false; }
}
setInterval(tmapiTick, 700);

setInterval(askTick, 7000);

// "Find primary": look up just this show's ticket page on TicketMetric.
async function findOne(id) {
  const e = S.events.find(x => x.id === id);
  if (!e || rt.active) return;
  rt.active = true; run.stop = false; rt.busy = { [id]: 'find' }; rt.error = ''; prog('Looking for the ticket page for ' + e.name + '…', null); push();
  let w = null, found = false;
  try {
    w = await hidden('tm'); run.tmWin = w;
    const fatal = await tmParallel(w, [e], 0, 1, (part, r) => {
      const got = r.results[e.id]; if (!got) return;
      (S.details[e.id] = S.details[e.id] || {}).linkTried = Date.now();
      if (got.url && got.market && okLink(e, got)) { e.site = L.siteName(got.market); e.siteHow = 'confirmed'; e.url = got.url; e.urlFallback = false; found = true; mergeKnown([{ name: e.name, venue: e.venue, city: e.city, day: e.day, site: e.site, url: got.url }]); }
      else log('find primary', e.name, '|', e.venue, '|', e.day, '|', got.note || 'no link', '|', got.seen || '');
    });
    if (fatal === 'signin') { account('tm', 'out'); rt.error = 'TicketMetric needs you to sign in.'; }
    else if (fatal) rt.error = fatal;
    else prog(found ? 'Found the ' + e.site + ' page for ' + e.name + '.' : 'No ticket page found on TicketMetric for ' + e.name + '.', 100);
  } catch (x) { rt.error = x.message; }
  finally { if (w && !w.isDestroyed()) w.destroy(); closeWins(); rt.active = false; rt.busy = {}; save(); push(); }
}

async function checkOne(id) {
  const e = S.events.find(x => x.id === id);
  if (!e || rt.active) return;
  rt.active = true; run.stop = false; rt.busy = { [id]: 'check' }; rt.error = ''; push();
  let w = null;
  try { w = await hidden('tm'); run.tmWin = w; await deepCheck([e], w, { salesList: [e], pull: 0 }); prog('Checked ' + e.name + '.', 100); }
  catch (x) { rt.error = x.message; }
  finally { if (w && !w.isDestroyed()) w.destroy(); closeWins(); rt.active = false; rt.busy = {}; save(); push(); }
}
async function pullOne(id) {
  const e = S.events.find(x => x.id === id);
  if (!e || rt.busy[id]) return;
  rt.busy[id] = 'pull'; rt.error = ''; prog('DataIQ: getting fresh section sales (about a minute)…', null); push();
  try {
    const r = await src.dataiqPull(ses('dataiq'), id, e.name, () => false, u => hidden('dataiq', u));
    if (r.zone) (S.details[id] = S.details[id] || {}).zones = r.zone;
    if (r.error) rt.error = r.error;
    prog(r.error ? '' : 'Section sales updated.', null);
  } catch (x) { rt.error = x.message; }
  delete rt.busy[id]; save(); push();
}

/* ---------- what the window can ask for ---------- */
const safeHttps = u => { try { const x = new URL(u); return x.protocol === 'https:' ? x.href : null; } catch { return null; } };
// Site icons for the buy buttons: fetched once from each site's favicon and kept on this PC.
const LOGO_HOSTS = { AXS: 'axs.com', Ticketmaster: 'ticketmaster.com', SeatGeek: 'seatgeek.com', Dice: 'dice.fm', AdmitOne: 'admitone.com', Eventim: 'eventim.us', Vivid: 'vividseats.com', Etix: 'etix.com', TicketWeb: 'ticketweb.com', 'See Tickets': 'seetickets.us', Tixr: 'tixr.com', Eventbrite: 'eventbrite.com', Universe: 'universe.com' };
const logosFile = () => path.join(app.getPath('userData'), 'logos.json');
let logos = {};
const logosReady = (async () => {
  await app.whenReady();
  try { logos = JSON.parse(fs.readFileSync(logosFile(), 'utf8')); } catch { logos = {}; }
  let changed = false;
  await Promise.all(Object.entries(LOGO_HOSTS).filter(([k]) => !logos[k]).map(async ([k, host]) => {
    try {
      // Try a few icon sources in turn; the first usable image wins.
      for (const u of ['https://www.google.com/s2/favicons?domain=' + host + '&sz=64', 'https://icons.duckduckgo.com/ip3/' + host + '.ico', 'https://' + host + '/favicon.ico']) {
        try {
          const r = await require('electron').net.fetch(u);
          if (!r.ok) continue;
          const type = (r.headers.get('content-type') || '').split(';')[0];
          if (!/^image\//.test(type)) continue;
          const buf = Buffer.from(await r.arrayBuffer());
          if (buf.length > 100 && buf.length < 60000) { logos[k] = 'data:' + type + ';base64,' + buf.toString('base64'); changed = true; return; }
        } catch { /* try the next one */ }
      }
    } catch { /* the button falls back to the site's name */ }
  }));
  if (changed) { try { fs.writeFileSync(logosFile(), JSON.stringify(logos)); } catch { /* ignore */ } }
  return logos;
})().catch(() => ({}));



/* ---------- public link (localhost.run over Windows' own ssh) ---------- */
// Gives the website an address on the internet by opening an ssh connection to the free localhost.run service, which hands back a link like https://abc123.lhr.life.
// Nothing is downloaded or installed (Windows ships with ssh), no account is needed, and Cloudflare is not involved. The link changes whenever the connection restarts.
const tun = { state: 'off', url: '', note: '', proc: null, want: false, tries: 0, timer: null };
function tunnelStop(keepWant) {
  if (!keepWant) tun.want = false;
  clearTimeout(tun.timer); tun.timer = null;
  const p = tun.proc; tun.proc = null;
  if (p) { try { p.removeAllListeners('exit'); p.removeAllListeners('error'); p.kill(); } catch { /* gone */ } }
  tun.url = ''; if (site) site.setPublicUrl(''); if (!keepWant) { tun.state = 'off'; tun.note = ''; }
  pushRt();
}
async function tunnelStart() {
  tunnelStop(true); tun.want = true; tun.state = 'starting'; tun.note = 'Connecting…'; pushRt();
  const st = site && site.status();
  if (!st || !st.running) { tun.state = 'error'; tun.note = 'Turn the website on first.'; tun.want = false; return pushRt(); }
  if (!st.master) { tun.state = 'error'; tun.note = 'Set the master login first, so only people you add can get in.'; tun.want = false; return pushRt(); }
  const retry = () => { if (!tun.want) return; tunnelStop(true); tun.state = 'starting'; tun.note = 'Reconnecting…'; tun.tries++; tun.timer = setTimeout(tunnelStart, Math.min(60000, 5000 * 2 ** Math.min(tun.tries, 4))); pushRt(); };
  const args = ['-T', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'UserKnownHostsFile=' + path.join(app.getPath('userData'), 'known_hosts'), '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=3', '-o', 'ExitOnForwardFailure=yes', '-o', 'BatchMode=yes', '-R', '80:127.0.0.1:' + st.port, 'nokey@localhost.run'];
  let p, buf = '';
  try { p = spawn(process.env.SIFT_TUNNEL_BIN || 'ssh', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { tun.state = 'error'; tun.note = e.message; tun.want = false; return pushRt(); }
  tun.proc = p;
  const onData = d => {
    buf = (buf + String(d)).slice(-4000);
    if (tun.url) return;
    // The line that carries the address says "tunneled", so the links in the welcome text are not mistaken for it.
    const line = buf.split(/\r?\n/).find(l => /tunneled/i.test(l) && /https:\/\/[a-z0-9-]+\.[a-z0-9.-]+/i.test(l));
    const m = line && /https:\/\/[a-z0-9-]+\.[a-z0-9.-]+/i.exec(line);
    if (m) { tun.url = m[0]; tun.state = 'on'; tun.note = ''; tun.tries = 0; clearTimeout(tun.timer); site.setPublicUrl(tun.url); log('public link up'); pushRt(); }
  };
  p.stdout.on('data', onData); p.stderr.on('data', onData);
  p.on('error', e => { log('tunnel error', e.message); if (e.code === 'ENOENT') { tun.state = 'error'; tun.note = 'Windows needs its OpenSSH Client for this. Turn it on under Settings → Apps → Optional features, then try again.'; tun.want = false; tunnelStop(true); pushRt(); } else retry(); });
  p.on('exit', code => { log('tunnel exited', code); retry(); });
  tun.timer = setTimeout(() => { if (!tun.url) { log('tunnel gave no link'); retry(); } }, 45000);
}

/* ---------- the website ---------- */
// One page with every pick, behind a login. The data is packed once every 15 seconds, so visitors never slow the scan down.
let site = null, webMemo = { t: 0, v: null };
const MON = 'janfebmaraprmayjunjulaugsepoctnovdec';
function saleStamp(s) {
  const m = String(s || '').match(/(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* (\d{1,2}),? (\d{1,2}):(\d{2}) ?(AM|PM)/i);
  if (!m) return NaN;
  const now = new Date();
  return new Date(now.getFullYear(), MON.indexOf(m[1].toLowerCase()) / 3, +m[2], (+m[3] % 12) + (/pm/i.test(m[5]) ? 12 : 0), +m[4]).getTime();
}
// The pay-up-to numbers on a card come from the Vivid areas and the sales Sift has read, worked out the same way the app does it.
function payRows(e) {
  const d = S.details[e.id];
  if (!d || !d.vivid) return [];
  const iq = new Map();
  for (const z of (d.zones && d.zones.data && d.zones.data.zones) || []) for (const s of z.sections || []) {
    const k = L.secKey(s.name), old = iq.get(k);
    if (old) { old.atp = (old.atp * old.qty + s.atp * s.qty) / (old.qty + s.qty); old.qty += s.qty; } else iq.set(k, { qty: s.qty, atp: s.atp });
  }
  const tm = L.summarizeSales(SALES[e.id] || d.sales || []), out = [];
  for (const z of d.vivid.zones) {
    let qty = 0, money = 0; const prices = [];
    for (const s of z.sections) { const k = L.secKey(s.name); if (iq.has(k)) { qty += iq.get(k).qty; money += iq.get(k).qty * iq.get(k).atp; } if (tm.has(k)) prices.push(tm.get(k).median); }
    const soldAvg = qty >= 3 ? money / qty : prices.length ? L.median(prices) : null;
    const pay = L.payUpTo(z.typical, soldAvg, S.settings);
    if (pay && soldAvg != null) out.push({ n: z.name, max: pay.max });
  }
  return out.slice(0, 2);
}
const WEB_KEEP = ['id', 'name', 'venue', 'city', 'state', 'day', 'cap', 'listed', 'getin', 's0', 's3', 's7', 's14', 's30', 'total', 'atp', 'vsId', 'vsHow', 'score', 'why', 'warn', 'site', 'siteHow', 'url', 'urlFallback', 'radar', 'isNew'];
const webEvent = e => {
  const o = {}; for (const k of WEB_KEEP) if (e[k] !== undefined) o[k] = e[k];
  const d = S.details[e.id] || {};
  o.pay = payRows(e); o.vl = d.vivid && d.vivid.listings != null ? d.vivid.listings : null; if (d.seatgeek) o.sg = d.seatgeek;
  return o;
};
// The website never gets the whole list: it asks for one page of 40 shows at a time, already filtered here.
const hiddenMark = (e, hs, ha) => hs[e.id] ? { hidden: 'show' } : ha[L.artistKey(e.name)] ? { hidden: 'artist', hkey: L.artistKey(e.name) } : {};
function webPicks(o) {
  const SS = { ...S, settings: { ...S.settings, naOnly: o.country ? o.country !== 'all' : S.settings.naOnly !== false }, hiddenShows: o.hs, hiddenArtists: o.ha };
  const base = L.pickList(SS, { site: 'All', q: o.q, gmin: o.gmin, smin: o.smin, sdays: o.sdays, showHidden: o.showHidden }), counts = {};
  for (const e of base) { const k = L.catOf(e); counts[k] = (counts[k] || 0) + 1; }
  const list = o.site === 'All' ? base : base.filter(e => L.catOf(e) === o.site);
  const k = o.sort, sorted = list.slice();
  if (k === 'getin') sorted.sort((a, b) => (a.getin ?? 1e9) - (b.getin ?? 1e9)); else if (k === 'capLow') sorted.sort((a, b) => (a.cap > 0 ? a.cap : 1e12) - (b.cap > 0 ? b.cap : 1e12)); else if (k === 'capHigh') sorted.sort((a, b) => (b.cap > 0 ? b.cap : -1) - (a.cap > 0 ? a.cap : -1)); else sorted.sort(k === 'day' ? (a, b) => a.day.localeCompare(b.day) : (a, b) => (b[k] ?? -1) - (a[k] ?? -1));
  return { rows: sorted.slice(o.offset, o.offset + 40).map(e => o.showHidden ? { ...webEvent(e), ...hiddenMark(e, o.hs, o.ha) } : webEvent(e)), total: sorted.length, base: base.length, counts, stats: L.pickStats(SS), minDays: S.settings.minDays, min7: S.settings.min7 };
}
function webByIds(ids) { const want = new Set(ids); return S.events.filter(e => want.has(e.id)).slice(0, 100).map(webEvent); }
function webOnsale() {
  const d0 = new Date(); d0.setHours(0, 0, 0, 0);
  return ((S.onsale && S.onsale.rows) || []).map(u => ({ u, t: saleStamp(u.sale) })).filter(x => x.t >= d0.getTime() && x.t < d0.getTime() + 864e5 && !L.isParking(x.u.name) && !S.hiddenArtists[L.artistKey(x.u.name)])
    .map(({ u, t }) => ({ id: 'up|' + u.day + '|' + L.norm(u.venue) + '|' + L.artistKey(u.name), ak: L.artistKey(u.name), name: u.name, venue: u.venue, city: u.city, day: u.day, cap: u.cap, score: u.score, why: (u.why || []).slice(0, 3), kind: u.kind, big: !!u.big, site: u.site, market: u.market, sale: u.sale, maxPrice: u.maxPrice, t, url: u.url }));
}
function webData() {
  if (webMemo.v && Date.now() - webMemo.t < 15000) return webMemo.v;
  const v = site.pack({ updated: S.lastScan || 0, onsaleAt: (S.onsale && S.onsale.at) || 0, onsale: webOnsale() });
  webMemo = { t: Date.now(), v }; return v;
}
// Individual sales for the cards a visitor is looking at, a few at a time.
const salesOf = id => { const d = S.details[id] || {}; return SALES[id] || d.salesNote ? { sales: (SALES[id] || []).slice(0, 40), total: d.salesTotal || 0, note: d.salesNote || '' } : null; };
function webSales(ids) { const out = {}; for (const id of ids.slice(0, 40)) { const x = salesOf(id); if (x) out[id] = x; } return out; }

/* ---------- hosted copy of the website (keeps working when Sift is closed) ---------- */
// Sift sends each new scan to a small always-on server (Render + Upstash, both free). Only the website's own page data goes there, never a login or key from this PC.
hostCfg = () => { const c = readCreds().host; return c && c.u && c.p ? { url: String(c.u).replace(/\/+$/, ''), token: c.p } : null; };
function hostPayload() {
  const all = { ...S, settings: { ...S.settings, naOnly: false } }; // everything goes up; each viewer chooses All or US and CA only on the site
  const events = L.pickList(all, { site: 'All', q: '' }).map(webEvent), sales = {};
  for (const e of events) { const x = salesOf(e.id); if (x) sales[e.id] = x; }
  return { updated: S.lastScan || 0, onsaleAt: (S.onsale && S.onsale.at) || 0, events, onsale: webOnsale(), sales, logos: logosOnce || {}, stats: L.pickStats(all), minDays: S.settings.minDays, min7: S.settings.min7 };
}
let logosOnce = null; logosReady.then(l => { logosOnce = l; }).catch(() => {});
async function hostPush(force) {
  const cfg = hostCfg();
  if (!cfg) { if (host.state !== 'off') { host.state = 'off'; pushRt(); } return; }
  if (host.busy) return;
  const sig = [S.lastScan, S.onsale && S.onsale.at, Object.keys(SALES).length, S.settings.minDays, S.settings.min7, Object.keys(S.hiddenShows).length, Object.keys(S.hiddenArtists).length, S.events.length].join('|');
  const now = Date.now();
  if (!force && !(sig !== host.sig && now - host.last > 5 * 60e3) && now - host.last < 90 * 60e3) {
    if (host.state === 'ok' && now - host.ping > 5 * 60e3) { // keeps the free server awake while Sift is open, and notices if it restarted and lost the scan
      host.ping = now;
      require('electron').net.fetch(cfg.url + '/health').then(r => { const at = Number(r.headers.get('x-pushed-at')); if (r.ok && Number.isFinite(at) && at < host.at - 5 * 60e3) { host.last = 0; host.sig = ''; } }).catch(() => {});
    }
    return;
  }
  host.busy = true; host.state = 'sending'; host.note = 'Sending the latest scan…'; pushRt();
  try {
    const body = zlib.gzipSync(Buffer.from(JSON.stringify(hostPayload())));
    const r = await require('electron').net.fetch(cfg.url + '/push', { method: 'POST', headers: { Authorization: 'Bearer ' + cfg.token, 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' }, body });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(r.status === 401 ? 'The push token is wrong. Copy it again from Render.' : j.error || 'The server answered ' + r.status);
    host.state = 'ok'; host.at = Date.now(); host.last = host.at; host.sig = sig; host.shows = j.shows || 0; host.note = '';
  } catch (e) { host.state = 'error'; host.note = /fetch failed|ENOTFOUND|ECONN|timed out|ERR_/i.test(String(e.message)) ? 'Could not reach the server. It may be starting up; Sift tries again in a few minutes.' : String(e.message); host.last = Date.now() - 25 * 60e3; log('host push failed', e.message); }
  host.busy = false; pushRt();
}
// People on the hosted website can press "Wrong URL". The host keeps those until Sift collects them here, applies them like the button in the app, and tells the host they are done.
async function hostFlags() {
  const cfg = hostCfg(); if (!cfg || host.state === 'off' || host.busy) return;
  try {
    const net = require('electron').net, H = { Authorization: 'Bearer ' + cfg.token };
    const r = await net.fetch(cfg.url + '/flags', { headers: H }); if (!r.ok) return;
    const ids = ((await r.json()).flags || []).map(f => String(f.id)); if (!ids.length) return;
    const have = new Set(S.events.map(e => String(e.id))); let n = 0;
    for (const id of ids) if (have.has(id)) { actions.wrongUrl(id); n++; }
    await net.fetch(cfg.url + '/flags/clear', { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) });
    if (n) { host.last = 0; host.sig = ''; log('wrong links reported from the website:', n); }
  } catch { /* the server may be asleep; try again later */ }
}
async function webApply() {
  if (!site) return;
  tunnelStop(true);
  await site.start(S.settings.web, S.settings.webPort); webMemo = { t: 0, v: null }; push();
  if (S.settings.webPublic && site.status().running) tunnelStart(); else tunnelStop(!S.settings.webPublic);
}

const actions = {
  logos: () => logosReady,
  saveAiKey: key => {
    key = String(key || '').trim();
    if (!/^sk-ant-[A-Za-z0-9_-]{20,300}$/.test(key)) return 'That does not look like a Claude API key. It starts with sk-ant-.';
    try { const c = readCreds(); c.anthropic = { u: 'API key', p: key }; writeCreds(c); } catch (e) { return e.message; }
    savedCache = null; bg.notified = false; bg.errorUntil = 0; push(); return 'ok';
  },
  saveGeminiKey: key => {
    key = String(key || '').trim();
    if (!/^(AIza[A-Za-z0-9_-]{30,60}|AQ\.[A-Za-z0-9_.-]{20,160})$/.test(key)) return 'That does not look like a Gemini API key. It starts with AIza or AQ.';
    try { const c = readCreds(); c.gemini = { u: 'API key', p: key }; writeCreds(c); } catch (e) { return e.message; }
    savedCache = null; bg.notified = false; bg.errorUntil = 0; bg.gemWait = 0; push(); return 'ok';
  },
  forgetGeminiKey: () => { try { const c = readCreds(); delete c.gemini; writeCreds(c); } catch { /* nothing saved */ } savedCache = null; push(); },
  saveTmKey: key => {
    key = String(key || '').trim();
    if (!/^[A-Za-z0-9]{24,40}$/.test(key)) return 'That does not look like a Ticketmaster API key (the Consumer Key, about 32 letters and numbers).';
    try { const c = readCreds(); c.tmapi = { u: 'API key', p: key }; writeCreds(c); } catch (e) { return e.message; }
    savedCache = null; tmPause = 0; push(); return 'ok';
  },
  forgetTmKey: () => { try { const c = readCreds(); delete c.tmapi; writeCreds(c); } catch { /* nothing saved */ } savedCache = null; push(); },
  forgetAiKey: () => { try { const c = readCreds(); delete c.anthropic; writeCreds(c); } catch { /* nothing saved */ } savedCache = null; push(); },
  scan: () => { scan(false); },
  stop: () => { run.stop = true; prog('Stopping…'); for (const x of [run.tmWin, ...run.wins]) if (x && !x.isDestroyed()) x.webContents.executeJavaScript('window.__siftStop = true').catch(() => {}); },
  check: id => checkOne(String(id)),
  find: id => findOne(String(id)),
  openLog: () => { try { fs.appendFileSync(logFile(), ''); shell.showItemInFolder(logFile()); } catch { /* ignore */ } },
  checkUpdate: async () => {
    rt.updateNote = 'Checking…'; push();
    try {
      const v = await updater.check(VERSION, app.getPath('userData'), process.env.SIFT_UPDATE_URL || undefined);
      if (v) { rt.update = v; rt.updateNote = 'Version ' + v + ' downloaded. Restarting soon.'; push(); if (!rt.active) setTimeout(restartForUpdate, 1500); }
      else rt.updateNote = 'You have the newest version (' + VERSION + ').';
    } catch (e) { log('update check failed', e.message); rt.updateNote = 'Could not check: ' + e.message; }
    push();
  },
  pull: id => pullOne(String(id)),
  // With a remembered login the button signs in by itself, and only opens the site's own page if that does not work.
  signin: async which => {
    if (which === 'sos') return signIn('sos'); // it has a CAPTCHA, so you sign in yourself and Sift keeps the session
    if (which !== 'dataiq' && which !== 'tm') return;
    if (savedNames()[which]) { prog('Signing in to ' + (which === 'tm' ? 'TicketMetric' : 'DataIQ') + '…', null); const ok = await autoSignIn(which); prog('', null); if (ok) return; }
    signIn(which);
  },
  saveLogin: (which, user, pass) => {
    if (which !== 'dataiq' && which !== 'tm' && which !== 'sos' && which !== 'host') return 'bad';
    user = String(user || '').trim(); pass = String(pass || '');
    if (which === 'host' && !/^https:\/\/[a-z0-9.-]+(:\d+)?\/?$/i.test(user) && !(process.env.SIFT_TEST && /^http:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(user))) return 'The server address looks like https://sift-abc1.onrender.com';
    if (!user || !pass || user.length > 200 || pass.length > 500) return 'Type both the username and the password.';
    try { const c = readCreds(); c[which] = { u: user, p: pass }; writeCreds(c); } catch (e) { return e.message; }
    push(); return 'ok';
  },
  forgetLogin: which => { try { const c = readCreds(); delete c[which]; writeCreds(c); } catch { /* nothing saved */ } if (which === 'host') { host.state = 'off'; host.sig = ''; host.last = 0; } push(); },
  hostNow: async () => { host.last = 0; await hostPush(true); push(); },
  refreshOnsale: () => { readSos(true); },
  want: ids => { want = new Set((Array.isArray(ids) ? ids : []).filter(x => typeof x === 'string').slice(0, 300)); push(); },
  signout: async which => {
    if (which !== 'dataiq' && which !== 'tm' && which !== 'sos') return;
    await ses(which).clearStorageData(); account(which, 'out');
  },
  watch: id => { id = String(id); S.watch[id] ? delete S.watch[id] : S.watch[id] = true; save(); push(); },
  hideShow: (id, label) => { S.hiddenShows[String(id)] = String(label).slice(0, 200); save(); push(); },
  // "Wrong URL": the link on this show is wrong. It goes back to the list of shows with a wrong page and Sift looks for the right one again.
  wrongUrl: id => {
    const e = S.events.find(x => String(x.id) === String(id)); if (!e) return;
    const bad = e.url || '';
    if (S.pins) delete S.pins[e.id];
    if (HEX.test(e.tmId || '')) S.urlChecks[e.tmId] = { ok: false, at: Date.now(), manual: 1 };
    e.tmBad = true;
    S.known = (S.known || []).filter(k => !(k.day === e.day && (L.sameEvent(k, e) || (bad && k.url === bad)))); // forget what was learned about this show's page, so the finders look again
    e.url = ''; e.urlFallback = false; e.site = 'Unknown'; e.siteHow = '';
    if (S.details[e.id]) delete S.details[e.id].aiTried;
    log('marked wrong url', e.name, '|', e.day, '|', bad);
    retag(); save(); push();
  },
  exportLinks: async () => {
    try {
      const r = exportLinks();
      if (!process.env.SIFT_TEST) shell.showItemInFolder(r.file);
      if (!process.env.SIFT_TEST) await dialog.showMessageBox(win || undefined, { type: 'info', message: r.n + ' shows need a link.', detail: 'Saved as ' + r.file + '. Fill in the correct_url column, then use Import.' });
    } catch (e) { log('export links failed', e.message); if (!process.env.SIFT_TEST) dialog.showErrorBox('Could not export', String(e.message || e)); }
  },
  importLinks: async () => {
    try {
      const r = process.env.SIFT_TEST && process.env.SIFT_TEST_IMPORT ? { filePaths: [process.env.SIFT_TEST_IMPORT] } : await dialog.showOpenDialog(win || undefined, { title: 'Pick the fixed list', defaultPath: app.getPath('userData'), properties: ['openFile'], filters: [{ name: 'Spreadsheet (CSV)', extensions: ['csv'] }] });
      if (r.canceled || !r.filePaths[0]) return;
      const o = importLinkList(r.filePaths[0]);
      if (!process.env.SIFT_TEST) await dialog.showMessageBox(win || undefined, { type: 'info', message: o.pinned + ' links pinned.', detail: (o.skipped ? o.skipped + ' rows had a link that is not a full https address. ' : '') + (o.unknown ? o.unknown + ' rows were for shows that are no longer in the list.' : '') });
    } catch (e) { log('import links failed', e.message); if (!process.env.SIFT_TEST) dialog.showErrorBox('Could not import', String(e.message || e)); }
  },
  addExtension: async () => {
    const r = await dialog.showOpenDialog(win || undefined, { title: 'Pick the extension folder (the one that has manifest.json in it)', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return;
    const p = r.filePaths[0]; S.extensions = S.extensions || [];
    if (S.extensions.some(x => x.path === p)) return;
    S.extensions.push(await loadExt(p)); save(); push();
  },
  extOptions: async (p, which) => { try { extOptions(p, which); } catch (e) { dialog.showMessageBox(win || undefined, { type: 'info', message: e.message }); } },
  removeExtension: async p => {
    p = String(p); S.extensions = (S.extensions || []).filter(x => x.path !== p);
    for (const [w, id] of extIds.get(p) || []) { try { const s = ses(w); await (s.extensions ? s.extensions.removeExtension(id) : s.removeExtension(id)); } catch { /* already gone */ } }
    extIds.delete(p); save(); push();
  },
  hideArtist: (key, label) => { S.hiddenArtists[String(key)] = String(label).slice(0, 200); save(); push(); },
  unhide: (type, key) => { delete (type === 'artist' ? S.hiddenArtists : S.hiddenShows)[String(key)]; save(); push(); },
  setFace: (id, v) => { v = Number(v); v > 0 ? S.faces[String(id)] = v : delete S.faces[String(id)]; save(); push(); },
  setSetting: (key, v) => {
    if (NUMERIC.includes(key)) S.settings[key] = Math.max(0, Number(v) || 0);
    else if (BOOLEAN.includes(key)) S.settings[key] = !!v;
    else return;
    if (key === 'startWithWindows') app.setLoginItemSettings({ openAtLogin: !!v });
    picksMemo.t = 0; host.last = 0;
    save(); push();
  },
  webSet: async (mode, port) => {
    S.settings.web = ['off', 'local', 'lan'].includes(mode) ? mode : 'off';
    const p = Math.round(Number(port)); S.settings.webPort = p >= 1024 && p <= 65535 ? p : 8787;
    save(); await webApply(); return site.status().error || 'ok';
  },
  webPublic: async on => { S.settings.webPublic = !!on; save(); if (on) { await tunnelStart(); } else tunnelStop(); push(); return tun.state === 'error' ? tun.note : 'ok'; },
  copyPublic: () => { if (tun.url) clipboard.writeText(tun.url); },
  webMaster: async (user, pass) => { const r = await site.setMaster(user, pass); push(); return r; },
  setList: (name, v) => { if (name in S.settings.lists) { S.settings.lists[name] = !!v; save(); push(); } },
  open: url => { const u = safeHttps(url); if (u) shell.openExternal(u); },
  saveCsv: async text => {
    const r = await dialog.showSaveDialog(win, { defaultPath: 'sift-picks.csv', filters: [{ name: 'CSV', extensions: ['csv'] }] });
    if (!r.canceled && r.filePath) fs.writeFileSync(r.filePath, String(text));
  }
};

/* ---------- the window ---------- */
function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 860, minWidth: 900, minHeight: 600, backgroundColor: '#0b0f14', title: 'Sift', icon: path.join(__dirname, 'icon.png'), autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false }
  });
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { const u = safeHttps(url); if (u) shell.openExternal(u); return { action: 'deny' }; });
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.on('close', e => {
    if (!quitting && (S.settings.everyHours > 0 || keepForSite())) { e.preventDefault(); win.hide(); }
  });
  win.on('closed', () => { win = null; });
}
function showWindow() { if (!win) createWindow(); win.show(); win.focus(); }

ipcMain.handle('state', e => (win && e.sender === win.webContents ? snapshot() : null));
ipcMain.handle('call', async (e, name, args) => {
  if (!win || e.sender !== win.webContents || !Object.prototype.hasOwnProperty.call(actions, name) || !Array.isArray(args)) return null;
  if (name !== 'want' && name !== 'logos') lastUser = Date.now();
  return actions[name](...args);
});

async function checkUpdate() {
  if (rt.update) return;
  try {
    const v = await updater.check(VERSION, app.getPath('userData'), process.env.SIFT_UPDATE_URL || undefined);
    if (v) { rt.update = v; log('update ready', v); push(); if (!rt.active) setTimeout(restartForUpdate, 1500); }
  } catch (e) { log('update check failed', e.message); }
}
function restartForUpdate() { if (rt.active) return; quitting = true; saveNow(); saveSalesNow(); app.relaunch(); app.exit(0); }

app.on('second-instance', showWindow);
// With the website on, closing the window only hides Sift to the tray so the website keeps working. Only Quit in the tray menu stops it.
const keepForSite = () => S.settings.web && S.settings.web !== 'off';
app.on('before-quit', () => { quitting = true; saveNow(); saveSalesNow(); tunnelStop(); if (site) site.stop(); });
app.on('window-all-closed', () => { if (quitting || (S.settings.everyHours <= 0 && !keepForSite())) app.quit(); });

app.whenReady().then(async () => {
  loadState(); loadSales();
  const seal = s => testPlain() ? 'p:' + Buffer.from(s).toString('base64') : safeStorage.isEncryptionAvailable() ? 'e:' + safeStorage.encryptString(s).toString('base64') : null;
  const unseal = b => { try { return b.startsWith('p:') ? Buffer.from(b.slice(2), 'base64').toString() : safeStorage.decryptString(Buffer.from(b.slice(2), 'base64')); } catch { return null; } };
  site = WEB.create({ file: path.join(app.getPath('userData'), 'web.json'), getData: webData, getPicks: webPicks, getByIds: webByIds, getSales: webSales, getLogos: () => logosReady, log, seal, unseal, onFlag: async (who, id) => { actions.wrongUrl(id); } });
  webApply();
  for (const k of Object.keys(PART)) ses(k);
  if (process.env.SIFT_TEST_COOKIES) {
    for (const [which, name] of [['dataiq', 'sess'], ['tm', 'tm'], ['sos', 'sos']]) {
      const origin = which === 'dataiq' ? src.ORIGIN.dataiq : which === 'sos' ? SOS : src.ORIGIN.tm;
      await ses(which).cookies.set({ url: origin, name, value: '1', ...(which === 'sos' ? { domain: '.showsonsale.com' } : {}), expirationDate: Date.now() / 1000 + 3600 });
    }
  }
  loadAllExt().catch(e => log('extensions', e.message));
  createWindow();
  try { tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'icon.png')).resize({ width: 16, height: 16 })); tray.setToolTip('Sift'); tray.on('click', showWindow); tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Open Sift', click: showWindow }, { label: 'Scan now', click: () => scan(true) }, { type: 'separator' }, { label: 'Quit', click: () => { quitting = true; app.quit(); } }])); } catch { /* no tray here */ }
  src.dataiqSignedIn(ses('dataiq')).then(async ok => { if (!ok && await autoSignIn('dataiq')) return; account('dataiq', ok ? 'ok' : 'out'); });
  checkTm();
  checkSos();
  setInterval(onsaleTick, 60e3); setTimeout(onsaleTick, 9000);
  setInterval(() => hostPush(false).catch(() => {}), 60e3); setInterval(() => hostFlags().catch(() => {}), 120e3); setTimeout(() => hostPush(false).catch(() => {}), 25000);
  setInterval(sosFindTick, 30e3); setTimeout(sosFindTick, 20000);
  if (!process.env.SIFT_NO_UPDATE) { setTimeout(checkUpdate, 4000); setInterval(checkUpdate, 10 * 60e3); }
  setInterval(() => {
    if (rt.update && !rt.active) restartForUpdate();
    const h = S.settings.everyHours;
    // 24 means once a day, at 7 AM on this PC's clock (or when Sift starts later, if the PC was off at 7). Other values are every N hours.
    const at7 = (() => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate(), 7).getTime(); })();
    if (h > 0 && S.lastScan && !rt.active && (h === 24 ? Date.now() >= at7 && S.lastScan < at7 : Date.now() - S.lastScan >= h * 36e5)) scan(true);
  }, 60e3);
});
