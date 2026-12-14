'use strict';
// Sift's built-in website: one page with every pick, a login, one master account and viewer accounts the master hands out.
// Passwords are never stored, only a salted scrypt hash. Nothing here talks to any other site.
const http = require('http');
const os = require('os');
const crypto = require('crypto');
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');

const NAME_OK = /^[a-z0-9._-]{2,32}$/;
const OFFICE_OK = /^[\p{L}\p{N} .&'_-]{1,40}$/u;
const MAIN = 'Main';
const DAY = 864e5;
// The website uses the app's own stylesheet and logic (lib.js) so the two look and filter the same.
const ASSETS = { '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/style.css': ['style.css', 'text/css; charset=utf-8'], '/ui.css': ['ui.css', 'text/css; charset=utf-8'], '/lib.js': ['lib.js', 'text/javascript; charset=utf-8'] };
const FILES = { 'index.html': 'web/index.html', 'app.js': 'web/app.js', 'style.css': 'web/style.css', 'ui.css': ['web/ui.css', 'ui/ui.css'], 'lib.js': 'lib.js' }; // the hosted copy only downloads web/, so ui.css is also kept in web/

function create({ file, persist = null, route = null, trustProxy = false, getStamp = () => ({}), onFlag = async () => {}, getData, getPicks = () => ({ rows: [], total: 0, base: 0, counts: {}, stats: {} }), getByIds = () => [], getSales = () => ({}), getLogos = async () => ({}), log = () => {}, seal = () => null, unseal = () => null }) {
  let store = { users: {}, offices: {} };
  const kicked = new Map();     // sha256(token) -> when. Browsers that were signed out because the same login was used somewhere else.
  const sessions = new Map();   // sha256(token) -> { user, exp }. Only hashes are kept, so a copy of the file cannot be used to sign in.
  const sha = t => crypto.createHash('sha256').update(String(t)).digest('hex');
  const fails = new Map();      // ip -> { n, until }
  const assets = {};
  let publicUrl = '', server = null, state = { running: false, mode: 'off', port: 0, error: '' };

  const adopt = o => { if (o && o.users) { store = { offices: {}, ...o }; for (const [k, v] of Object.entries(o.sessions || {})) if (v && v.exp > Date.now()) sessions.set(k, v); for (const [k, v] of Object.entries(o.kicked || {})) kicked.set(k, v); } };
  const load = () => { if (!file) return; try { adopt(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { /* first run */ } };
  let pending = null;
  const saveStore = () => {
    store.sessions = Object.fromEntries(sessions); store.kicked = Object.fromEntries(kicked);
    if (file) { const t = file + '.tmp'; fs.writeFileSync(t, JSON.stringify(store)); fs.renameSync(t, file); }
    if (persist && !pending) pending = setTimeout(() => { pending = null; Promise.resolve(persist.save(store)).catch(e => log('website save failed', e && e.message)); }, 1500);
  };
  const okey = n => String(n).trim().toLowerCase();
  // An office is a shared notebook: what one person hides or saves is hidden or saved for everyone under the same office name.
  function ensureOffice(name) {
    name = String(name || MAIN).trim().replace(/\s+/g, ' ');
    if (!OFFICE_OK.test(name)) return null;
    const k = okey(name);
    if (!store.offices[k]) store.offices[k] = { name, hidden: { shows: {}, artists: {} }, saved: {} };
    return store.offices[k];
  }
  const officeOf = user => ensureOffice(store.users[user] && store.users[user].office) || ensureOffice(MAIN);
  const officeView = o => ({ name: o.name, hidden: o.hidden, saved: o.saved });
  const officeNames = () => { const m = new Map([[okey(MAIN), MAIN]]); for (const o of Object.values(store.offices)) m.set(okey(o.name), o.name); for (const u of Object.values(store.users)) m.set(okey(u.office || MAIN), u.office || MAIN); return [...m.values()].sort((a, b) => a.localeCompare(b)); };
  const officeInfo = () => officeNames().map(n => ({ name: n, people: Object.values(store.users).filter(u => okey(u.office || MAIN) === okey(n)).length }));
  const snap = () => ({ users: listUsers(), offices: officeNames(), officeInfo: officeInfo(), publicUrl });

  const hash = (pass, salt) => new Promise((res, rej) => crypto.scrypt(String(pass), salt, 32, { N: 16384, r: 8, p: 1 }, (e, k) => e ? rej(e) : res(k)));
  const DUMMY = crypto.randomBytes(16);
  // The master can see each person's password, so a viewer's password is also kept encrypted by Windows (never as plain text in the file). Login itself only checks the hash.
  async function makeUser(pass, role, office) { const salt = crypto.randomBytes(16); const u = { salt: salt.toString('hex'), hash: (await hash(pass, salt)).toString('hex'), role, office: office || MAIN, created: Date.now(), last: 0, disabled: false }; if (role === 'viewer') { const s = seal(String(pass)); if (s) u.pw = s; } return u; }
  async function check(name, pass) {
    const u = store.users[name];
    const salt = u ? Buffer.from(u.salt, 'hex') : DUMMY;
    const got = await hash(pass, salt);
    return !!u && !u.disabled && got.length === 32 && crypto.timingSafeEqual(got, Buffer.from(u.hash, 'hex'));
  }
  load();
  const goodPass = p => typeof p === 'string' && p.length >= 8 && p.length <= 200;
  const dropSessions = name => { for (const [t, s] of sessions) if (s.user === name) { sessions.delete(t); shown.delete(t); } };

  /* ----- what the app (not the website) can do ----- */
  async function setMaster(name, pass) {
    name = String(name || '').trim().toLowerCase();
    if (!NAME_OK.test(name)) return 'Pick a username of 2 to 32 letters, numbers, dots, dashes or underscores.';
    if (!goodPass(pass)) return 'The password needs at least 8 characters.';
    if (store.users[name] && store.users[name].role !== 'master') return 'That username already belongs to someone you added.';
    for (const [n, u] of Object.entries(store.users)) if (u.role === 'master' && n !== name) { delete store.users[n]; dropSessions(n); }
    const prev = store.users[name]; store.users[name] = await makeUser(pass, 'master', (prev && prev.office) || MAIN); ensureOffice(store.users[name].office); dropSessions(name); saveStore(); return 'ok';
  }
  const masterName = () => Object.keys(store.users).find(n => store.users[n].role === 'master') || '';
  const listUsers = () => Object.entries(store.users).map(([n, u]) => ({ user: n, role: u.role, office: u.office || MAIN, pass: u.role === 'viewer' && u.pw ? unseal(u.pw) : null, disabled: !!u.disabled, flag: u.flag || '', created: u.created, last: u.last || 0 })).sort((a, b) => (a.role === 'master' ? -1 : 0) - (b.role === 'master' ? -1 : 0) || a.user.localeCompare(b.user));

  /* ----- http plumbing ----- */
  const ipOf = req => {
    const a = req.socket.remoteAddress || '';
    if (trustProxy || /^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(a)) { // a tunnel running on this PC passes the real address along
      const f = req.headers['cf-connecting-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0].trim(); if (f) return f;
    }
    return a;
  };
  const SEC = { 'X-Robots-Tag': 'noindex, nofollow, noarchive, nosnippet, noimageindex', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', 'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'" };
  const send = (res, code, body, type, extra) => {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
    res.writeHead(code, { ...SEC, 'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'no-store', ...(extra || {}) }); res.end(buf);
  };
  const json = (res, code, obj, extra) => send(res, code, JSON.stringify(obj), 'application/json; charset=utf-8', extra);
  const cookieOf = req => { const m = /(?:^|;\s*)sift_session=([a-f0-9]{64})/.exec(req.headers.cookie || ''); return m ? m[1] : ''; };
  function who(req) {
    const t = cookieOf(req), k = t && sha(t), s = k && sessions.get(k);
    if (!s) return null;
    const u = store.users[s.user];
    if (s.exp < Date.now() || !u || u.disabled) { sessions.delete(k); return null; }
    return { name: s.user, role: u.role, token: k };
  }
  const unauth = (res, req) => {
    const t = cookieOf(req);
    if (t && kicked.has(sha(t))) return json(res, 401, { error: 'You were signed out because this login was used on another device.', kicked: true }, { 'Set-Cookie': cookie('', req, 0) });
    return json(res, 401, { error: 'Sign in' });
  };
  const readBody = req => new Promise((res, rej) => {
    let n = 0; const parts = [];
    req.on('data', c => { n += c.length; if (n > 20000) { rej(new Error('big')); req.destroy(); } else parts.push(c); });
    req.on('end', () => { try { res(JSON.parse(Buffer.concat(parts).toString('utf8') || '{}')); } catch { rej(new Error('bad')); } });
    req.on('error', rej);
  });
  const secure = req => req.headers['x-forwarded-proto'] === 'https' || !!req.socket.encrypted;
  const cookie = (v, req, age) => `sift_session=${v}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${secure(req) ? '; Secure' : ''}`;


  /* ----- keeping people from copying the data out ----- */
  // What a visitor can get is one page of 40 shows at a time, only shows that were actually sent to them can have their sales opened,
  // and every login has hourly limits. Going over the hard limit pauses the login and flags it for the master.
  const BOT_UA = /curl|wget|python|scrapy|httpclient|headless|phantom|selenium|puppeteer|playwright|go-http|java\/|libwww|axios|node-fetch|undici|okhttp|postman|insomnia|httpie|aiohttp|requests|crawler|spider|bot\b/i;
  const LIMITS = { all: 1500, picks: 150, sales: 500, saved: 60 };   // per login, per hour
  const HARD = { all: 3000, picks: 400, sales: 1500 };               // far past anything a person does: auto-pause
  const usage = new Map();      // user -> { start, all, picks, sales, saved }
  const shown = new Map();      // token -> Set of show ids this browser was sent
  const MAXOFFSET = 400;
  function count(me, kind, n = 1) {
    const now = Date.now(); let u = usage.get(me.name);
    if (!u || now - u.start > 3600e3) { u = { start: now, all: 0, picks: 0, sales: 0, saved: 0 }; usage.set(me.name, u); }
    u.all++; if (kind !== 'all') u[kind] += n;
    const over = u.all > HARD.all || (HARD[kind] && u[kind] > HARD[kind]);
    if (over && me.role !== 'master') {
      const r = store.users[me.name]; if (r && !r.disabled) { r.disabled = true; r.flag = 'Paused automatically ' + new Date().toLocaleString() + ': downloaded far more than a person would.'; dropSessions(me.name); saveStore(); log('website auto-pause', me.name); }
      return false;
    }
    return u.all <= LIMITS.all && (!LIMITS[kind] || u[kind] <= LIMITS[kind]);
  }
  const remember = (me, rows) => { let set = shown.get(me.token); if (!set) { set = new Set(); shown.set(me.token, set); } for (const r of rows) set.add(r.id); if (set.size > 1500) for (const id of [...set].slice(0, set.size - 1500)) set.delete(id); };
  const SORTS = new Set(['score', 's7', 's0', 'atp', 'getin', 'day', 'capLow', 'capHigh']), SDAYS = new Set(['s0', 's3', 's7', 's14', 's30']);
  const numq = v => { const n = Number(v); return isFinite(n) && n > 0 ? Math.min(n, 1e6) : 0; };

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x'), p = url.pathname;
    if (route && await route(req, res, p, { json, send, ipOf })) return;
    if (req.method === 'GET' && ASSETS[p]) { const a = assets[ASSETS[p][0]]; return a ? send(res, 200, a, ASSETS[p][1]) : send(res, 404, 'Not found', 'text/plain'); }
    if (p === '/robots.txt') return send(res, 200, 'User-agent: *\nDisallow: /\n', 'text/plain');
    if (!p.startsWith('/api/')) return send(res, 404, 'Not found', 'text/plain');
    // Real browsers send these; simple scripts and scraping tools usually do not.
    const ua = String(req.headers['user-agent'] || '');
    if (!ua || BOT_UA.test(ua) || req.headers['x-sift'] !== '1' || (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) return json(res, 403, { error: 'Not allowed.' });
    const post = req.method === 'POST';
    if (post && !/^application\/json/i.test(req.headers['content-type'] || '')) return json(res, 400, { error: 'Bad request' });
    const body = post ? await readBody(req).catch(() => null) : {};
    if (body === null) return json(res, 400, { error: 'Bad request' });

    if (post && p === '/api/login') {
      const ip = ipOf(req), f = fails.get(ip) || { n: 0, until: 0 };
      if (f.until > Date.now()) return json(res, 429, { error: 'Too many tries. Wait a minute and try again.' });
      const name = String(body.user || '').trim().toLowerCase();
      const ok = typeof body.pass === 'string' && body.pass.length <= 200 && await check(name, body.pass);
      if (!ok) {
        f.n++; if (f.n >= 5) { f.until = Date.now() + Math.min(15 * 60e3, 60e3 * 2 ** (f.n - 5)); }
        fails.set(ip, f); log('website login failed', ip, f.n);
        return json(res, 401, { error: 'Wrong username or password.' });
      }
      fails.delete(ip);
      // One browser per login: signing in here signs the same login out everywhere else.
      for (const [t, s] of sessions) if (s.user === name) { sessions.delete(t); shown.delete(t); kicked.set(t, Date.now()); }
      for (const [t, at] of kicked) if (Date.now() - at > 7 * DAY) kicked.delete(t);
      const token = crypto.randomBytes(32).toString('hex');
      sessions.set(sha(token), { user: name, exp: Date.now() + 7 * DAY });
      store.users[name].last = Date.now(); saveStore();
      return json(res, 200, { user: name, role: store.users[name].role, office: officeOf(name).name }, { 'Set-Cookie': cookie(token, req, 7 * 86400) });
    }
    const me = who(req);
    if (p === '/api/me') return me ? json(res, 200, { user: me.name, role: me.role, office: officeOf(me.name).name }) : unauth(res, req);
    if (!me) return unauth(res, req);
    if (post && p === '/api/logout') { sessions.delete(me.token); saveStore(); return json(res, 200, { ok: 1 }, { 'Set-Cookie': cookie('', req, 0) }); }

    if (!count(me, 'all')) return json(res, 429, { error: 'Too many requests. Slow down and try again later.' }, { 'Retry-After': '300' });
    if (req.method === 'GET' && p === '/api/data') {
      const gz = getData();
      const ok = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
      return send(res, 200, ok ? gz.gz : gz.raw, 'application/json; charset=utf-8', ok ? { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' } : { Vary: 'Accept-Encoding' });
    }
    if (req.method === 'GET' && p === '/api/picks') {
      if (!count(me, 'picks')) return json(res, 429, { error: 'Too many searches. Slow down and try again later.' }, { 'Retry-After': '300' });
      const g = k => String(url.searchParams.get(k) || '');
      const off = Math.max(0, Math.round(Number(g('offset')) || 0));
      if (off > MAXOFFSET) return json(res, 200, { rows: [], total: 0, base: 0, counts: {}, stats: {}, capped: true });
      const o = officeOf(me.name), r = getPicks({ site: g('site').slice(0, 30) || 'All', q: g('q').slice(0, 80), sort: SORTS.has(g('sort')) ? g('sort') : 'score', gmin: numq(g('gmin')), smin: numq(g('smin')), sdays: SDAYS.has(g('sdays')) ? g('sdays') : 's7', country: g('country') === 'all' ? 'all' : 'na', showHidden: g('hidden') === '1', offset: off, hs: o.hidden.shows, ha: o.hidden.artists });
      remember(me, r.rows); return json(res, 200, r);
    }
    if (req.method === 'GET' && p === '/api/saved') {
      if (!count(me, 'saved')) return json(res, 429, { error: 'Too many requests. Slow down and try again later.' }, { 'Retry-After': '300' });
      const rows = getByIds(Object.keys(officeOf(me.name).saved).slice(0, 100)); remember(me, rows); return json(res, 200, { rows });
    }
    if (req.method === 'GET' && p === '/api/office') return json(res, 200, { ...officeView(officeOf(me.name)), stamp: getStamp() });
    if (post && p === '/api/office/wrongurl') {
      const id = String(body.id || '').slice(0, 300); if (!id) return json(res, 400, { error: 'Bad request' });
      await onFlag(me.name, id); return json(res, 200, { ok: 1 });
    }
    if (post && /^\/api\/office\/(hide|unhide|save)$/.test(p)) {
      const o = officeOf(me.name), act = p.slice(12), key = String(body.key || body.id || '').slice(0, 300), label = String(body.label || '').slice(0, 200);
      if (!key) return json(res, 400, { error: 'Bad request' });
      if (act === 'save') { if (body.on) { if (Object.keys(o.saved).length < 5000) o.saved[key] = Date.now(); } else delete o.saved[key]; }
      else {
        const map = body.type === 'artist' ? o.hidden.artists : body.type === 'show' ? o.hidden.shows : null;
        if (!map) return json(res, 400, { error: 'Bad request' });
        if (act === 'hide') { if (Object.keys(map).length < 20000) map[key] = { label, by: me.name, at: Date.now() }; } else delete map[key];
      }
      saveStore(); return json(res, 200, officeView(o));
    }
    if (req.method === 'GET' && p === '/api/logos') { const l = await getLogos().catch(() => ({})); return json(res, 200, l || {}); }
    if (req.method === 'GET' && p === '/api/sales') {
      const ids = String(url.searchParams.get('ids') || '').split(',').map(x => x.slice(0, 300)).filter(Boolean).slice(0, 40), mine = shown.get(me.token) || new Set();
      const okIds = ids.filter(i => mine.has(i));
      if (!count(me, 'sales', okIds.length || 1)) return json(res, 429, { error: 'Too many requests. Slow down and try again later.' }, { 'Retry-After': '300' });
      return json(res, 200, getSales(okIds));
    }
    if (post && p === '/api/password') {
      if (me.role !== 'master') return json(res, 403, { error: 'Only the master can change passwords. Ask them to reset it for you.' });
      if (!goodPass(body.pass)) return json(res, 400, { error: 'The new password needs at least 8 characters.' });
      if (!(await check(me.name, String(body.old || '')))) return json(res, 403, { error: 'The current password is wrong.' });
      const role = store.users[me.name].role; store.users[me.name] = { ...(await makeUser(body.pass, role, store.users[me.name].office)), created: store.users[me.name].created };
      for (const [t, s] of sessions) if (s.user === me.name && t !== me.token) sessions.delete(t);
      saveStore(); return json(res, 200, { ok: 1 });
    }

    // Everything below is for the master only.
    if (me.role !== 'master') return json(res, 403, { error: 'Only the master login can do that.' });
    if (post && p === '/api/offices') {
      const off = ensureOffice(body.name); if (!off) return json(res, 400, { error: 'An office name can use letters, numbers, spaces and . & \' _ - up to 40 characters.' });
      saveStore(); return json(res, 200, snap());
    }
    if (post && p === '/api/offices/delete') {
      const k = okey(body.name || '');
      if (k === okey(MAIN)) return json(res, 400, { error: 'The Main office stays.' });
      if (Object.values(store.users).some(u => okey(u.office || MAIN) === k)) return json(res, 400, { error: 'Move the people out of that office first.' });
      delete store.offices[k]; saveStore(); return json(res, 200, snap());
    }
    if (req.method === 'GET' && p === '/api/users') return json(res, 200, snap());
    if (post && p === '/api/users') {
      const name = String(body.user || '').trim().toLowerCase();
      if (!NAME_OK.test(name)) return json(res, 400, { error: 'Pick a username of 2 to 32 letters, numbers, dots, dashes or underscores.' });
      if (!goodPass(body.pass)) return json(res, 400, { error: 'The password needs at least 8 characters.' });
      if (store.users[name]) return json(res, 409, { error: 'That username is taken.' });
      const off = ensureOffice(body.office || MAIN); if (!off) return json(res, 400, { error: 'An office name can use letters, numbers, spaces and . & \' _ - up to 40 characters.' });
      store.users[name] = await makeUser(body.pass, 'viewer', off.name); saveStore(); return json(res, 200, snap());
    }
    const m = /^\/api\/users\/([a-z0-9._-]{2,32})\/(reset|disable|delete|office)$/.exec(p);
    if (post && m) {
      const [, name, act] = m, u = store.users[name];
      if (!u) return json(res, 404, { error: 'No such person.' });
      if (u.role === 'master' && act !== 'office') return json(res, 400, { error: 'Change the master login in Sift, under Settings.' });
      if (act === 'office') { const off = ensureOffice(body.office); if (!off) return json(res, 400, { error: 'An office name can use letters, numbers, spaces and . & \' _ - up to 40 characters.' }); u.office = off.name; saveStore(); return json(res, 200, snap()); }
      if (act === 'delete') { delete store.users[name]; dropSessions(name); }
      else if (act === 'disable') { u.disabled = !!body.disabled; if (u.disabled) dropSessions(name); else { delete u.flag; usage.delete(name); } }
      else { if (!goodPass(body.pass)) return json(res, 400, { error: 'The password needs at least 8 characters.' }); store.users[name] = { ...(await makeUser(body.pass, 'viewer', u.office)), created: u.created }; dropSessions(name); }
      saveStore(); return json(res, 200, snap());
    }
    return json(res, 404, { error: 'Not found' });
  }

  /* ----- start and stop ----- */
  const addresses = () => { const out = []; for (const list of Object.values(os.networkInterfaces())) for (const i of list || []) if (i.family === 'IPv4' && !i.internal) out.push(i.address); return out; };
  function stop() {
    return new Promise(done => {
      const s = server; server = null; state = { running: false, mode: 'off', port: 0, error: '' };
      if (!s) return done();
      try { s.close(() => done()); s.closeAllConnections && s.closeAllConnections(); } catch { done(); }
    });
  }
  async function start(mode, port) {
    await stop();
    if (mode !== 'local' && mode !== 'lan') return;
    for (const [f, rel] of Object.entries(FILES)) { assets[f] = null; for (const r of [].concat(rel)) { try { assets[f] = fs.readFileSync(path.join(__dirname, r)); break; } catch { /* try the next place */ } } }
    port = Math.min(65535, Math.max(1024, Math.round(Number(port)) || 8787));
    const s = http.createServer((req, res) => { handle(req, res).catch(e => { log('website error', e && e.message); try { json(res, 500, { error: 'Something went wrong.' }); } catch { /* closed */ } }); });
    s.requestTimeout = 20000; s.headersTimeout = 10000; s.keepAliveTimeout = 5000;
    await new Promise(done => {
      s.once('error', e => { state = { running: false, mode: 'off', port, error: e.code === 'EADDRINUSE' ? `Port ${port} is already used by another program. Pick a different port.` : e.message }; log('website', e.message); done(); });
      s.listen(port, mode === 'lan' ? '0.0.0.0' : '127.0.0.1', () => { server = s; state = { running: true, mode, port, error: '' }; log('website on', mode, port); done(); });
    });
  }
  const status = () => ({ ...state, master: masterName(), people: Object.values(store.users).filter(u => u.role !== 'master').length,
    urls: state.running ? [`http://localhost:${state.port}`, ...(state.mode === 'lan' ? addresses().map(a => `http://${a}:${state.port}`) : [])] : [] });
  const pack = obj => { const raw = Buffer.from(JSON.stringify(obj)); return { raw, gz: zlib.gzipSync(raw, { level: 6 }) }; };
  const setPublicUrl = u => { publicUrl = /^https:\/\/[a-z0-9.-]+$/i.test(u || '') ? u : ''; };
  const init = async () => { if (persist) { try { adopt(await persist.load()); } catch (e) { log('website load failed', e && e.message); } } };
  const verify = async (name, pass) => !!(await check(String(name || '').trim().toLowerCase(), String(pass || '')));
  return { start, stop, status, setMaster, setPublicUrl, pack, listUsers, init, verify, hasMaster: () => !!masterName() };
}

module.exports = { create };
