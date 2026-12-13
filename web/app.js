'use strict';
const $root = document.getElementById('root');
const h = (tag, a, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(a || {})) { if (v == null || v === false) continue; if (k === 'class') el.className = v; else if (k === 'style') el.style.cssText = v; else if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else if (k === 'value') el.value = v; else el.setAttribute(k, v === true ? '' : v); }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c)));
  return el;
};
const api = async (path, body) => {
  const r = await fetch(path, body === undefined ? { credentials: 'same-origin' } : { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Sift': '1' }, body: JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch { /* not json */ }
  if (!r.ok) { const e = new Error(j.error || 'Something went wrong.'); e.status = r.status; e.kicked = !!j.kicked; throw e; }
  return j;
};
const usd = x => x == null || !isFinite(x) ? '–' : '$' + Math.round(x).toLocaleString('en-US');
const num = x => x == null ? '–' : Number(x).toLocaleString('en-US');
const fmtDay = d => { const x = new Date(d + 'T12:00:00'); return isNaN(x) ? d : x.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }); };
const ago = t => { if (!t) return 'never'; const m = Math.round((Date.now() - t) / 6e4); return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' d ago'; };
const safeLink = u => /^https:\/\//i.test(u || '') ? u : '';
const tier = s => s >= 75 ? ['Strong', 't-hot'] : s >= 55 ? ['Good', 't-mid'] : ['Maybe', 't-low'];

const st = { me: null, office: { name: '', hidden: { shows: {}, artists: {} }, saved: {} }, offices: [], data: null, tab: 'picks', q: '', site: 'All', sort: 'score', limit: 50, users: [], msg: '', timer: null };

function login(err) {
  const u = h('input', { type: 'text', placeholder: 'Username', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false' });
  const p = h('input', { type: 'password', placeholder: 'Password', autocomplete: 'current-password' });
  const e = h('div', { class: 'err' }, err || '');
  const go = async ev => {
    ev && ev.preventDefault(); e.textContent = '';
    try { st.me = await api('/api/login', { user: u.value, pass: p.value }); await boot(); } catch (x) { e.textContent = x.message; p.value = ''; }
  };
  $root.replaceChildren(h('form', { class: 'login', onsubmit: go }, h('h1', {}, 'Sift'), h('p', {}, 'Sign in to see the picks.'), u, p, e, h('button', { class: 'pri', type: 'submit' }, 'Sign in')));
  u.focus();
}

// A 401 means the login ended: someone else signed in with it (it only works in one browser at a time), it was paused, or it timed out.
function lost(x) { if (x.status !== 401 || !st.me) return; st.me = null; clearInterval(st.timer); login(x.kicked ? x.message : 'Your session ended. Sign in again.'); }
async function loadOffice() { try { st.office = await api('/api/office'); if (st.me && st.tab !== 'people') draw(true); } catch (x) { lost(x); } }
const officeCall = async (path, body) => { try { st.office = await api(path, body); draw(true); } catch (x) { lost(x); } };
const hideShow = e => officeCall('/api/office/hide', { type: 'show', key: e.id, label: e.n });
const hideArtist = e => officeCall('/api/office/hide', { type: 'artist', key: e.ak, label: e.n });
const toggleSave = e => officeCall('/api/office/save', { id: e.id, on: !st.office.saved[e.id] });
const hiddenShow = e => !!st.office.hidden.shows[e.id] || (e.ak && !!st.office.hidden.artists[e.ak]);

async function loadData() {
  try { st.data = await api('/api/data'); } catch (x) { return lost(x); }
  if (st.me && st.tab !== 'people') draw();
}

function header() {
  const tabs = [['picks', 'Picks'], ['today', 'On sale today'], ['saved', 'Saved'], ['hidden', 'Hidden']]; if (st.me.role === 'master') tabs.push(['people', 'People']);
  return h('header', {}, h('div', { class: 'bar' }, h('span', { class: 'brand' }, 'Sift'),
    h('nav', { class: 'tabs' }, tabs.map(([k, t]) => h('button', { class: st.tab === k ? 'on' : '', onclick: () => { st.tab = k; st.msg = ''; if (k === 'people') loadUsers(); else draw(); } }, t))),
    h('span', { class: 'sp' }),
    h('span', { class: 'dim small' }, st.data ? 'Last scan ' + ago(st.data.updated) : ''),
    h('button', { onclick: changePassword, title: 'Change your password' }, st.me.user + (st.office.name ? ' · ' + st.office.name : '')), h('button', { onclick: async () => { try { await api('/api/logout', {}); } catch { /* gone */ } st.me = null; login(); } }, 'Sign out')));
}

function changePassword() {
  const d = h('dialog', {}), o = h('input', { type: 'password', placeholder: 'Current password', autocomplete: 'current-password' }), n = h('input', { type: 'password', placeholder: 'New password (8+ characters)', autocomplete: 'new-password' });
  const e = h('div', { class: 'err' });
  d.append(h('form', { onsubmit: async ev => { ev.preventDefault(); try { await api('/api/password', { old: o.value, pass: n.value }); d.close(); d.remove(); } catch (x) { e.textContent = x.message; } } },
    h('b', {}, 'Change your password'), o, n, e, h('div', { class: 'add' }, h('button', { class: 'pri', type: 'submit' }, 'Save'), h('button', { type: 'button', onclick: () => { d.close(); d.remove(); } }, 'Cancel'))));
  document.body.append(d); d.showModal(); o.focus();
}

function card(e) {
  const [label, cls] = tier(e.sc), link = safeLink(e.u);
  const meta = [e.v, e.c + (e.st ? ', ' + e.st : ''), fmtDay(e.d), e.cap ? 'holds ' + num(e.cap) : ''].filter(Boolean).join(' · ');
  const stat = (v, t) => h('div', {}, h('b', {}, v), h('small', {}, t));
  return h('article', { class: 'card' },
    h('div', {}, h('div', { class: 'ring ' + cls, style: `--p:${Math.max(0, Math.min(100, +e.sc || 0))}` }, h('span', {}, e.sc)), h('span', { class: 'tier' }, label)),
    h('div', {}, h('div', { class: 'title' }, e.n, h('span', { class: 'tag' }, e.cat + (e.how === 'ai' ? ' (AI found)' : e.how === 'sos' ? ' (Shows On Sale)' : ''))), h('div', { class: 'meta' }, meta),
      h('div', { class: 'stats' }, stat(num(e.li), 'listed now'), stat(usd(e.atp), 'avg sold'), stat(usd(e.gi), 'get-in'), stat(num(e.s7), 'sold in 7 days'), e.sold != null ? stat(num(e.sold), 'sales read') : null),
      h('div', { class: 'why' }, (e.why || []).join(' · ')), e.warn && e.warn.length ? h('div', { class: 'warn' }, 'Careful: ' + e.warn.join(' · ')) : null),
    h('div', { class: 'side' }, link ? h('a', { class: 'btn', href: link, target: '_blank', rel: 'noopener noreferrer' }, 'Open ↗') : h('span', { class: 'dim small' }, 'No ticket page yet'),
      h('button', { onclick: () => toggleSave(e) }, st.office.saved[e.id] ? '★ Saved' : '☆ Save'),
      h('details', { class: 'more' }, h('summary', {}, '⋯'), h('div', {}, h('button', { onclick: () => hideShow(e) }, 'Hide this show'), h('button', { onclick: () => hideArtist(e) }, 'Hide this artist')))));
}

function picksView() {
  const D = st.data, q = st.q.trim().toLowerCase();
  let list = D.picks.filter(e => !hiddenShow(e) && (st.site === 'All' || e.cat === st.site) && (!q || (e.n + ' ' + e.v + ' ' + e.c).toLowerCase().includes(q)));
  const k = st.sort;
  list = list.slice().sort(k === 'day' ? (a, b) => a.d.localeCompare(b.d) : k === 'gi' ? (a, b) => (a.gi ?? 1e9) - (b.gi ?? 1e9) : (a, b) => (b[k] ?? -1) - (a[k] ?? -1));
  const sites = ['All', ...new Set(D.picks.filter(e => !hiddenShow(e)).map(e => e.cat))].sort((a, b) => a === 'All' ? -1 : b === 'All' ? 1 : a.localeCompare(b));
  const search = h('input', { type: 'search', placeholder: 'Search show, venue or city', value: st.q, oninput: ev => { st.q = ev.target.value; st.limit = 50; draw(true); } });
  const sel = (opts, val, fn) => h('select', { onchange: ev => { fn(ev.target.value); st.limit = 50; draw(); } }, opts.map(([v, t]) => h('option', { value: v, selected: v === val }, t)));
  return [h('div', { class: 'filters' }, search, sel(sites.map(s => [s, s === 'All' ? 'All ticket sites' : s]), st.site, v => st.site = v),
      sel([['sc', 'Best score'], ['day', 'Soonest'], ['gi', 'Lowest get-in'], ['s7', 'Most sold in 7 days']], st.sort, v => st.sort = v)),
    h('div', { class: 'dim small', style: 'margin-bottom:10px' }, `${num(list.length)} picks`),
    list.length ? list.slice(0, st.limit).map(card) : h('div', { class: 'empty' }, D.picks.some(e => !hiddenShow(e)) ? 'Nothing matches that search.' : 'No picks yet. Sift will fill this in after its next scan.'),
    list.length > st.limit ? h('button', { onclick: () => { st.limit += 50; draw(); } }, 'Show more') : null];
}

function todayView() {
  const rows = (st.data.onsale || []).filter(r => !hiddenShow(r)).sort((a, b) => a.t - b.t || (b.sc ?? -1) - (a.sc ?? -1));
  if (!rows.length) return h('div', { class: 'empty' }, 'Nothing on sale today, or Sift has not read Shows On Sale yet.');
  const groups = new Map(), nowH = Math.floor(Date.now() / 36e5);
  for (const r of rows) { const hr = Math.floor(r.t / 36e5), k = new Date(r.t).toLocaleTimeString('en-US', { hour: 'numeric' }) + (hr < nowH ? ' · already on sale' : hr === nowH ? ' · this hour' : ''); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
  const out = [h('div', { class: 'dim small' }, 'Read ' + ago(st.data.onsaleAt))];
  for (const [k, list] of groups) out.push(h('h2', {}, k), list.map(r => {
    const [label, cls] = r.sc == null ? ['No history', 't-low'] : tier(r.sc + 15), link = safeLink(r.u);
    return h('article', { class: 'card' }, h('div', {}, h('div', { class: 'ring ' + cls, style: `--p:${r.sc || 0}` }, h('span', {}, r.sc ?? '?')), h('span', { class: 'tier' }, label)),
      h('div', {}, h('div', { class: 'title' }, r.n, h('span', { class: 'tag' }, r.kind || 'On sale'), r.big ? h('span', { class: 'tag' }, 'Big name') : null),
        h('div', { class: 'meta' }, [r.v, r.c, fmtDay(r.d), r.cap ? 'holds ' + num(r.cap) : ''].filter(Boolean).join(' · ')), h('div', { class: 'why' }, (r.why || []).join(' · '))),
      h('div', { class: 'side' }, link ? h('a', { class: 'btn', href: link, target: '_blank', rel: 'noopener noreferrer' }, 'Open ↗') : null,
        h('details', { class: 'more' }, h('summary', {}, '⋯'), h('div', {}, h('button', { onclick: () => hideShow(r) }, 'Hide this show'), h('button', { onclick: () => hideArtist(r) }, 'Hide this artist')))));
  }));
  return out;
}

function savedView() {
  const list = st.data.picks.filter(e => st.office.saved[e.id]).sort((a, b) => b.sc - a.sc);
  return [h('div', { class: 'dim small', style: 'margin-bottom:10px' }, `Saved for everyone in ${st.office.name}`), list.length ? list.map(card) : h('div', { class: 'empty' }, 'Nothing saved yet. Press ☆ Save on a pick and it shows up here for everyone in your office.')];
}
function hiddenView() {
  const row = (type, key, x) => h('tr', {}, h('td', {}, x.label || key, h('span', { class: 'tag' }, type === 'artist' ? 'artist' : 'show')), h('td', { class: 'dim' }, x.by ? 'by ' + x.by : ''), h('td', {}, h('div', { class: 'act' }, h('button', { onclick: () => officeCall('/api/office/unhide', { type, key }) }, 'Show again'))));
  const rows = [...Object.entries(st.office.hidden.artists).map(([k, x]) => row('artist', k, x)), ...Object.entries(st.office.hidden.shows).map(([k, x]) => row('show', k, x))];
  return [h('div', { class: 'note' }, `Hiding a show or artist hides it for everyone in ${st.office.name}.`), rows.length ? h('table', {}, h('tbody', {}, rows)) : h('div', { class: 'empty' }, 'Nothing hidden.')];
}

async function loadUsers() { try { const r = await api('/api/users'); st.users = r.users; st.offices = r.offices; st.publicUrl = r.publicUrl || ''; } catch (x) { if (x.status === 401) return lost(x); st.msg = x.message; } draw(); }
function peopleView() {
  const u = h('input', { type: 'text', placeholder: 'Username', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false' });
  const p = h('input', { type: 'text', placeholder: 'Password (8+ characters)', autocomplete: 'off', spellcheck: 'false' });
  const gen = () => { const a = new Uint32Array(3); crypto.getRandomValues(a); return [...a].map(x => x.toString(36)).join('').slice(0, 12); };
  const act = async (fn) => { try { const r = await fn(); st.users = r.users; st.offices = r.offices || st.offices; st.msg = ''; } catch (x) { if (x.status === 401) return lost(x); st.msg = x.message; } draw(); };
  const off = h('input', { type: 'text', placeholder: 'Office', value: 'Main', list: 'offices', autocomplete: 'off', style: 'width:140px' });
  const rows = st.users.map(x => h('tr', {}, h('td', {}, x.user, x.role === 'master' ? h('span', { class: 'tag' }, 'master') : null, x.disabled ? h('span', { class: 'tag' }, 'paused') : null),
    h('td', {}, x.office, ' ', h('button', { class: 'small', onclick: () => { const o = prompt('Move ' + x.user + ' to which office?', x.office); if (o) act(() => api(`/api/users/${x.user}/office`, { office: o })); } }, 'Change')),
    h('td', { class: 'dim' }, x.last ? ago(x.last) : 'never signed in'),
    h('td', {}, h('div', { class: 'act' }, x.role === 'master' ? h('span', { class: 'dim small' }, 'Change this in Sift → Settings → Website') : [
      h('button', { onclick: () => { const np = prompt('New password for ' + x.user + ' (8+ characters). Tell them what it is.', gen()); if (np) act(() => api(`/api/users/${x.user}/reset`, { pass: np })); } }, 'Reset password'),
      h('button', { onclick: () => act(() => api(`/api/users/${x.user}/disable`, { disabled: !x.disabled })) }, x.disabled ? 'Let back in' : 'Pause'),
      h('button', { class: 'danger', onclick: () => { if (confirm('Remove ' + x.user + '? They will be signed out right away.')) act(() => api(`/api/users/${x.user}/delete`, {})); } }, 'Remove')]))));
  return [st.publicUrl ? h('div', { class: 'note' }, 'Public link to send people: ', h('code', {}, st.publicUrl), ' (it changes when Sift restarts)') : null, h('div', { class: 'note' }, 'People you add can see the picks and the on-sale list. People in the same office share what they hide and save. Each login works in one browser at a time: signing in somewhere else signs the other one out.'),
    h('div', { class: 'add' }, u, p, off, h('datalist', { id: 'offices' }, (st.offices || []).map(o => h('option', { value: o }))), h('button', { onclick: () => { p.value = gen(); } }, 'Make a password'),
      h('button', { class: 'pri', onclick: () => { const name = u.value.trim(), pw = p.value, of = off.value; act(async () => { const r = await api('/api/users', { user: name, pass: pw, office: of }); alert('Added. Send them:\nUsername: ' + name.toLowerCase() + '\nPassword: ' + pw); return r; }); } }, 'Add person')),
    st.msg ? h('div', { class: 'err' }, st.msg) : null,
    h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Person'), h('th', {}, 'Office'), h('th', {}, 'Last sign-in'), h('th', {}, ''))), h('tbody', {}, rows))];
}

function draw(keepFocus) {
  if (!st.me) return;
  const active = keepFocus && document.activeElement && document.activeElement.type === 'search' ? document.activeElement.selectionStart : null;
  const body = !st.data ? h('div', { class: 'empty' }, 'Loading…') : st.tab === 'people' ? peopleView() : st.tab === 'today' ? todayView() : st.tab === 'saved' ? savedView() : st.tab === 'hidden' ? hiddenView() : picksView();
  $root.replaceChildren(header(), h('main', {}, body));
  if (active != null) { const s = $root.querySelector('input[type=search]'); if (s) { s.focus(); s.setSelectionRange(active, active); } }
}

async function boot() {
  try { st.me = await api('/api/me'); } catch { return login(); }
  await loadOffice(); draw(); await loadData();
  clearInterval(st.timer); let n = 0; st.timer = setInterval(() => { if (!st.me || document.hidden) return; loadOffice(); if (++n % 3 === 0) loadData(); }, 20000);
}
boot();
