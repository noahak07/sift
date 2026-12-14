'use strict';
// Sift's website. It looks and filters like the app: the same stylesheet, the same filter logic (lib.js) and the same card layout.
const L = window.Lib;
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const usd = x => x == null || !isFinite(x) ? '–' : (x < 0 ? '-$' : '$') + Math.abs(Math.round(x)).toLocaleString('en-US');
const num = x => x == null ? '–' : Number(x).toLocaleString('en-US');
const https = u => /^https:\/\//.test(u || '') && !/ticketmaster\.com\/event\/Z/i.test(u) ? u : '';
const fmtDay = d => { const x = new Date(d + 'T12:00:00'); return isNaN(x) ? d : x.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }); };
const daysAway = d => Math.round((new Date(d + 'T12:00:00') - Date.now()) / 864e5);
const ago = t => { if (!t) return 'never'; const m = Math.round((Date.now() - t) / 6e4); return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' d ago'; };
const tier = s => s >= 75 ? ['Strong', 'good'] : s >= 55 ? ['Good', 'mid'] : ['Maybe', ''];

const h = (tag, a, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(a || {})) { if (v == null || v === false) continue; if (k === 'class') el.className = v; else if (k === 'style') el.style.cssText = v; else if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else if (k === 'value') el.value = v; else el.setAttribute(k, v === true ? '' : v); }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c)));
  return el;
};
const api = async (path, body) => {
  const r = await fetch(path, body === undefined ? { credentials: 'same-origin', headers: { 'X-Sift': '1' } } : { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Sift': '1' }, body: JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch { /* not json */ }
  if (!r.ok) { const e = new Error(j.error || 'Something went wrong.'); e.status = r.status; e.kicked = !!j.kicked; throw e; }
  return j;
};

const st = { page: { rows: [], total: 0, base: 0, counts: {}, stats: {}, loading: false, err: '' }, known: {}, savedRows: [], me: null, office: { name: '', hidden: { shows: {}, artists: {} }, saved: {} }, data: null, logos: {}, sales: {}, asked: new Set(), users: [], offices: [], offInfo: [], showPw: false, msg: '', timer: null };
const ui = { tab: 'picks', site: 'All', country: 'na', showHidden: false, flagged: {}, q: '', sort: 'score', gmin: 0, smin: 0, sdays: 's7', limit: 40, salesF: {}, salesOpen: {} };
const oh = () => st.office.hidden;

/* ---------- cards (same markup as the app) ---------- */
function soldStrip(e) {
  const cells = [['Qty Sold', 'Today', e.s0], ['Qty Sold', 'Prior 3', e.s3], ['Qty Sold', 'Prior 7', e.s7], ['Qty Sold', 'Prior 30', e.s30], ['Total Qty', 'Sold', e.total]];
  return `<div class="sold">${cells.map(([a, b, v]) => `<div><div class="h"><small>${a}</small>${b}</div><div class="v">${v == null ? '–' : num(v)}</div></div>`).join('')}</div>`;
}
function logoBtn(site, url, title, guess) {
  const img = st.logos[site];
  return `<a class="logo${guess ? ' guess' : ''}" href="${/^https?:\/\//i.test(url) ? esc(url) : '#'}" target="_blank" rel="noopener noreferrer" data-open="${esc(url)}" title="${esc(title)}">${img ? `<img src="${esc(img)}" alt="${esc(site)}"><span class="sr">${esc(site)}</span>` : `<span>${esc(site)}</span>`}</a>`;
}
function siteButtons(e) {
  const link = https(e.url), out = [], site = e.site === 'Unknown' ? '' : e.site;
  if (link) out.push(logoBtn(site || 'Ticket page', link, 'Open the ' + (site || 'ticket') + ' page'));
  else out.push(logoBtn(site || 'Web', L.searchUrl(e), 'Search for this show on ' + (site || 'Google') + ' (exact page not found yet)', true));
  if (e.vsId) out.push(logoBtn('Vivid', 'https://www.vividseats.com/tickets/production/' + encodeURIComponent(e.vsId), e.vsHow === 'ai' ? 'Open on Vivid Seats (found by the AI helper)' : 'Open on Vivid Seats'));
  if (e.site === 'SeatGeek' && https(e.sg)) out.push(logoBtn('SeatGeek', e.sg, 'Open on SeatGeek'));
  return out.join('');
}
const salesMatch = (s, f) => (!f.section || String(s.section || '').toLowerCase().includes(f.section.toLowerCase().trim())) && (!f.row || String(s.row || '').toLowerCase().includes(f.row.toLowerCase().trim())) && (!f.qty || String(s.qty) === f.qty);
const salesBody = (all, f) => { const rows = all.filter(s => salesMatch(s, f)); return { rows, html: rows.map(s => `<tr><td>${esc(s.date)}</td><td>${esc(s.section)}</td><td>${esc(s.row)}</td><td>${esc(s.qty)}</td><td>${usd(s.price)}</td></tr>`).join('') || '<tr><td colspan="5" class="hint">No sales match.</td></tr>' }; };
const salesCount = (rows, all, d) => `${num(rows.length)} of ${num(all.length)}${d.total > all.length ? ' (newest ' + num(all.length) + ' of ' + num(d.total) + ')' : ''}`;
const salesIsOpen = id => ui.salesOpen[id] !== false;
function salesPanel(e) {
  const d = st.sales[e.id];
  if (!d || !salesIsOpen(e.id)) return '';
  if (!d.sales || !d.sales.length) return d.note ? `<div class="salesbox empty"><div class="sbhead"><b>Individual sales</b></div><span class="hint">TicketMetric: ${esc(d.note)}.</span></div>` : '';
  const f = ui.salesF[e.id] || {}, all = d.sales, b = salesBody(all, f);
  const qtys = [...new Set(all.map(s => String(s.qty)))].sort((x, y) => x - y), active = f.section || f.row || f.qty;
  return `<div class="salesbox">
    <div class="sbhead"><b>Individual sales</b> <span class="hint" data-sc>${salesCount(b.rows, all, d)}</span></div>
    <div class="sbfilter"><input type="search" data-sf="section" placeholder="Section" value="${esc(f.section || '')}" autocomplete="off" spellcheck="false"><input type="search" data-sf="row" placeholder="Row" value="${esc(f.row || '')}" autocomplete="off" spellcheck="false"><select data-sf="qty"><option value="">Qty</option>${qtys.map(v => `<option value="${esc(v)}" ${v === (f.qty || '') ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>${active ? '<button data-act="clearSales" class="mini">Clear</button>' : ''}</div>
    <div class="scroll"><table class="sales"><thead><tr><th>Date</th><th>Section</th><th>Row</th><th>Qty</th><th>Each</th></tr></thead><tbody>${b.html}</tbody></table></div>
  </div>`;
}
function pickCard(e) {
  const [label, cls] = tier(e.score), why = [...(e.why || [])];
  if (e.vl != null && e.vl > 0 && e.vl <= 60) why.push(`only ${e.vl} listings on Vivid`);
  const warn = e.warn || [], pays = e.pay || [], saved = st.office.saved[e.id];
  return `<article class="card${e.hidden ? ' ishidden' : ''}" data-id="${esc(e.id)}">
    <div class="scorebox"><div class="ring ${cls}" style="--p:${+e.score || 0}"><span>${e.score}</span></div><span class="tier">${label}</span></div>
    <div class="body">
      <div class="title">${esc(e.name)}${e.hidden ? '<span class="tag">Hidden</span>' : ''}<span class="tag site">${L.catOf(e) === 'Other' && e.site !== 'Other' && e.site !== 'Unknown' ? 'Other <small>(' + (e.siteHow === 'confirmed' ? 'TicketMetric says ' : 'maybe ') + esc(e.site) + ')</small>' : esc(L.catOf(e)) + (e.siteHow === 'ai' ? ' (AI found)' : e.siteHow === 'sos' ? ' (Shows On Sale)' : '')}</span><span class="tag">${esc(e.radar)}</span>${e.isNew ? '<span class="tag new">NEW</span>' : ''}${saved ? '<span class="tag warn">★ saved</span>' : ''}</div>
      <div class="meta">${esc(e.venue)} · ${esc(e.city)}${e.state ? ', ' + esc(e.state) : ''} · ${esc(fmtDay(e.day))} · in ${daysAway(e.day)} days${e.cap ? ' · holds ' + num(e.cap) : ''}</div>
      ${soldStrip(e)}
      <div class="stats">
        <div><b>${num(e.listed)}</b><small>listed now</small></div>
        <div><b>${usd(e.atp)}</b><small>avg sold</small></div>
        <div><b>${usd(e.getin)}</b><small>get-in</small></div>
      </div>
      <div class="why">${esc(why.slice(0, 3).join(' · '))}</div>
      ${warn.length ? `<div class="watchout">Careful: ${esc(warn.join(' · '))}</div>` : ''}
    </div>
    ${salesPanel(e)}
    <div class="side">
      ${pays.length ? `<div class="pay"><small>Pay up to</small>${pays.map(r => `<b>${usd(r.max)}</b> <small style="display:inline">${esc(r.n)}</small>`).join('<br>')}</div>` : '<div class="pay"><small>Open for exact prices</small></div>'}
      <div class="btns">${siteButtons(e)}</div>
      <div class="btns">
        <button data-act="watch">${saved ? '★ Saved' : '☆ Save'}</button>
        <details class="more"><summary>⋯</summary><div>${e.hidden ? `<button data-act="unhide" data-type="${e.hidden}" data-key="${esc(e.hidden === 'show' ? e.id : e.hkey)}">Show this ${e.hidden} again</button>` : '<button data-act="hideShow">Hide this show</button><button data-act="hideArtist">Hide this artist</button>'}${ui.flagged[e.id] ? '<button disabled>Wrong URL reported ✓</button>' : '<button data-act="wrongUrl">Wrong URL</button>'}</div></details>
      </div>
    </div></article>`;
}
function soonCard(u) {
  const [label, cls] = u.score == null ? ['No history', ''] : tier(u.score + 15), link = https(u.url);
  return `<article class="card" data-up="${esc(u.id)}">
    <div class="scorebox"><div class="ring ${cls}" style="--p:${u.score || 0}"><span>${u.score ?? '?'}</span></div><span class="tier">${label}</span></div>
    <div class="body">
      <div class="title">${esc(u.name)}<span class="tag site">${esc(u.market || u.site)}</span><span class="tag">${esc(u.kind || 'On sale')}</span>${u.big ? '<span class="tag">Big name</span>' : ''}</div>
      <div class="meta">${esc(u.venue)} · ${esc(u.city)} · ${esc(fmtDay(u.day))}${u.cap ? ' · holds ' + num(u.cap) : ''}</div>
      <div class="stats"><div><b>${esc(saleLabel(u))}</b><small>${esc((u.kind || 'on sale').toLowerCase())}</small></div>${u.maxPrice ? `<div><b>${usd(u.maxPrice)}</b><small>top listed price</small></div>` : ''}</div>
      <div class="why">${esc((u.why || []).join(' · '))}</div>
    </div>
    <div class="side"><div class="btns">${link ? `<a class="abtn" href="${esc(link)}" target="_blank" rel="noopener noreferrer" data-open="${esc(link)}">Open ↗</a>` : ''}</div>
      <details class="more"><summary>⋯</summary><div><button data-act="hideShow">Hide this show</button><button data-act="hideArtist">Hide this artist</button></div></details></div></article>`;
}
const saleLabel = u => { const d = new Date(u.t); return isNaN(d) ? String(u.sale || '') : d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }); };

/* ---------- lists ---------- */
const state = () => ({ settings: { minDays: 0, min7: 0 }, events: st.data.events, hiddenShows: oh().shows, hiddenArtists: oh().artists });
function soonList() {
  const q = L.norm(ui.q);
  return (st.data.onsale || []).filter(u => !oh().shows[u.id] && !oh().artists[u.ak] && (ui.site === 'All' || u.site === ui.site) && (!q || L.norm(u.name + ' ' + u.venue + ' ' + u.city).includes(q)))
    .sort((a, b) => ui.sort === 'score' ? (b.score ?? -1) - (a.score ?? -1) : (Math.floor(a.t / 36e5) - Math.floor(b.t / 36e5)) || (b.score ?? -1) - (a.score ?? -1));
}
function soonGroups(list) {
  if (ui.sort === 'score') return [['Best plays first', list]];
  const g = new Map(), nowH = Math.floor(Date.now() / 36e5);
  for (const u of list) { const hr = Math.floor(u.t / 36e5), k = new Date(u.t).toLocaleTimeString('en-US', { hour: 'numeric' }) + (hr < nowH ? ' · already on sale' : hr === nowH ? ' · this hour' : ''); if (!g.has(k)) g.set(k, []); g.get(k).push(u); }
  return [...g.entries()];
}

/* ---------- drawing ---------- */
const setHtml = (el, html) => { if (el.__h !== html) { el.innerHTML = html; el.__h = html; } };
function render() {
  const authed = !!st.me;
  $('#login').hidden = authed; $('#tabs').hidden = !authed; $('#signout').hidden = !authed; $('#pwbtn').hidden = !authed || st.me.role !== 'master'; $('#peopletab').hidden = !authed || st.me.role !== 'master';
  if (!authed) return;
  $('#who').textContent = st.me.user + (st.office.name ? ' · ' + st.office.name : '');
  $('#scantext').textContent = st.data ? 'Last scan ' + ago(st.data.updated) : 'Loading…';
  document.querySelectorAll('#tabs [data-tab]').forEach(t => t.classList.toggle('on', t.dataset.tab === ui.tab));
  const main = $('#list'), filt = ui.tab === 'picks' || ui.tab === 'soon';
  $('#filters').hidden = !filt; $('#getinbox').hidden = ui.tab !== 'picks'; $('#soldbox').hidden = ui.tab !== 'picks'; $('#countrybox').hidden = ui.tab !== 'picks'; $('#hidbox').hidden = ui.tab !== 'picks'; $('#tally').hidden = ui.tab !== 'picks';
  if (ui.tab === 'people') { main.__h = null; return; }
  if (!st.data) { setHtml(main, '<div class="empty">Loading…</div>'); return; }
  const D = st.data;
  const sorts = ui.tab === 'soon' ? [['hour', 'By hour'], ['score', 'Best plays first']] : [['score', 'Best first'], ['s7', 'Sold in 7 days'], ['s0', 'Sold today'], ['atp', 'Average sold price'], ['getin', 'Get-in, lowest first'], ['capLow', 'Capacity, smallest first'], ['capHigh', 'Capacity, largest first'], ['day', 'Show date']];
  if (!sorts.some(x => x[0] === ui.sort)) ui.sort = sorts[0][0];
  setHtml($('#sort'), sorts.map(([v, t]) => `<option value="${v}" ${ui.sort === v ? 'selected' : ''}>${t}</option>`).join(''));
  const more = n => n > ui.limit ? `<div class="empty"><button data-act="more">Show more (${num(n - ui.limit)} left)</button></div>` : '';
  if (ui.tab === 'picks') {
    const P = st.page, t = P.stats || {};
    const o = [[t.slow, `sold under ${P.min7 ?? 0} in 7 days`], [t.soon, `less than ${P.minDays ?? 0} days away`], [t.parking, 'parking passes'], [t.abroad, 'outside the US and Canada'], [t.hidden, 'hidden']].filter(x => x[0]);
    setHtml($('#tally'), P.loaded ? `DataIQ has ${num(t.total)} shows. ${num(t.shown)} match your settings. Left out: ${o.map(x => num(x[0]) + ' ' + x[1]).join(', ') || 'none'}.` : '');
    const counts = P.counts || {};
    setHtml($('#sites'), ['All', ...L.SITES].filter(s => s === 'All' || counts[s] || ui.site === s).map(s => `<button data-site="${s}" class="${ui.site === s ? 'on' : ''}">${s}<small>${s === 'All' ? num(P.base) : num(counts[s] || 0)}</small></button>`).join(''));
    const left = Math.min(P.total, 440) - P.rows.length;
    setHtml(main, P.err ? `<div class="empty">${esc(P.err)}</div>` : P.rows.length ? P.rows.map(pickCard).join('') + (left > 0 && !P.capped ? `<div class="empty"><button data-act="more">Show more</button></div>` : P.total > P.rows.length ? '<div class="empty hint">That is as far down as the website goes. Narrow it with the search and filters, or open Sift on the PC for the full list.</div>' : '') : P.loading || !P.loaded ? '<div class="empty">Loading…</div>' : '<div class="empty">No shows match these filters.</div>');
  } else if (ui.tab === 'soon') {
    const all = D.onsale.filter(u => !oh().shows[u.id] && !oh().artists[u.ak]), count = {}; for (const u of all) count[u.site] = (count[u.site] || 0) + 1;
    setHtml($('#sites'), ['All', ...L.SITES].filter(s => s === 'All' || count[s] || ui.site === s).map(s => `<button data-site="${s}" class="${ui.site === s ? 'on' : ''}">${s}<small>${s === 'All' ? num(all.length) : num(count[s] || 0)}</small></button>`).join(''));
    const list = soonList();
    const head = `<div class="hint" style="margin:4px 2px 10px">${num(list.length)} presales and public on-sales going live today in the US and Canada, by the hour from Shows On Sale. Scored on the artist's past resale plus venue size${D.onsaleAt ? '. Pulled ' + esc(new Date(D.onsaleAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })) : ''}.</div>`;
    setHtml(main, head + (list.length ? soonGroups(list.slice(0, ui.limit * 2)).map(([t, items]) => `<div class="group">${esc(t)}</div>${items.map(soonCard).join('')}`).join('') : '<div class="empty">No US or Canada presales or on-sales found for today yet.</div>'));
  } else if (ui.tab === 'saved') {
    const saved = st.savedRows.filter(e => st.office.saved[e.id]);
    const hid = [...Object.entries(oh().artists).map(([k, v]) => ['artist', k, v]), ...Object.entries(oh().shows).map(([k, v]) => ['show', k, v])];
    setHtml(main, `<div class="hint" style="margin:4px 2px 10px">Saved and hidden for everyone in ${esc(st.office.name)}.</div><div class="group">Saved shows</div>${saved.length ? saved.map(pickCard).join('') : '<div class="empty">Press ☆ Save on a show to keep it here.</div>'}
      <div class="group">Hidden</div>${hid.length ? `<div class="card" style="display:block"><table>${hid.map(([t, k, v]) => `<tr><td>${t}</td><td>${esc(v.label || k)}</td><td class="hint">${v.by ? 'by ' + esc(v.by) : ''}</td><td><button data-act="unhide" data-type="${t}" data-key="${esc(k)}">Show again</button></td></tr>`).join('')}</table></div>` : '<div class="hint">Nothing hidden.</div>'}`);
  }
  wantSales();
}

/* ---------- individual sales, fetched for the cards on screen ---------- */
async function wantSales() {
  const ids = [...document.querySelectorAll('#list article[data-id]')].map(x => x.dataset.id).filter(id => !st.asked.has(id)).slice(0, 40);
  if (!ids.length) return;
  ids.forEach(id => st.asked.add(id));
  try { const r = await api('/api/sales?ids=' + ids.map(encodeURIComponent).join(',')); Object.assign(st.sales, r); for (const id of ids) if (!r[id]) st.sales[id] = st.sales[id] || null; if (Object.keys(r).length) { st.salesAt = Date.now(); render(); } } catch (x) { lost(x); }
}

/* ---------- people (master only) ---------- */
function peopleView() {
  const main = $('#list'); main.__h = null;
  const u = h('input', { type: 'text', placeholder: 'Username', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false' });
  const p = h('input', { type: 'text', placeholder: 'Password (8+ characters)', autocomplete: 'off', spellcheck: 'false' });
  const gen = () => { const a = new Uint32Array(3); crypto.getRandomValues(a); return [...a].map(x => x.toString(36)).join('').slice(0, 12); };
  const act = async fn => { try { const r = await fn(); st.users = r.users; st.offices = r.offices || st.offices; st.offInfo = r.officeInfo || st.offInfo; st.msg = ''; } catch (x) { if (x.status === 401) return lost(x); st.msg = x.message; } peopleView(); };
  const offSelect = (val, fn) => h('select', { onchange: ev => fn(ev.target.value) }, (st.offices || []).map(o => h('option', { value: o, selected: o.toLowerCase() === String(val).toLowerCase() }, o)));
  const off = offSelect('Main', () => {});
  const newOff = h('input', { type: 'text', placeholder: 'New office name', autocomplete: 'off', style: 'width:170px' });
  const rows = st.users.map(x => h('tr', {}, h('td', {}, x.user, x.role === 'master' ? h('span', { class: 'tag' }, 'master') : null, x.disabled ? h('span', { class: 'tag' }, 'paused') : null, x.flag ? h('div', { class: 'hint' }, x.flag) : null),
    h('td', {}, offSelect(x.office, o => act(() => api(`/api/users/${x.user}/office`, { office: o })))),
    h('td', {}, x.role === 'master' ? h('span', { class: 'hint' }, 'set in Sift') : x.pass ? (st.showPw ? h('code', {}, x.pass) : h('span', { class: 'hint' }, '••••••••')) : h('span', { class: 'hint' }, 'not saved, reset it to see it')),
    h('td', { class: 'hint' }, x.last ? ago(x.last) : 'never signed in'),
    h('td', {}, h('div', { class: 'act' }, x.role === 'master' ? h('span', { class: 'hint' }, 'Change this in Sift → Settings → Website') : [
      h('button', { onclick: () => { const np = prompt('New password for ' + x.user + ' (8+ characters). Tell them what it is.', gen()); if (np) act(() => api(`/api/users/${x.user}/reset`, { pass: np })); } }, 'Reset password'),
      h('button', { onclick: () => act(() => api(`/api/users/${x.user}/disable`, { disabled: !x.disabled })) }, x.disabled ? 'Let back in' : 'Pause'),
      h('button', { class: 'danger', onclick: () => { if (confirm('Remove ' + x.user + '? They will be signed out right away.')) act(() => api(`/api/users/${x.user}/delete`, {})); } }, 'Remove')]))));
  const offRows = (st.offInfo || []).map(o => h('tr', {}, h('td', {}, o.name), h('td', { class: 'hint' }, o.people + (o.people === 1 ? ' person' : ' people')),
    h('td', {}, h('div', { class: 'act' }, o.name.toLowerCase() === 'main' || o.people ? null : h('button', { class: 'danger', onclick: () => { if (confirm('Remove the office ' + o.name + '? Its hidden and saved lists are deleted.')) act(() => api('/api/offices/delete', { name: o.name })); } }, 'Remove')))));
  main.replaceChildren(h('div', { class: 'people' },
    h('div', { class: 'note' }, 'People you add can see the picks and the on-sale list. Only you can set or reset passwords. People in the same office share what they hide and save. Each login works in one browser at a time: signing in somewhere else signs the other one out.'),
    st.msg ? h('div', { class: 'err' }, st.msg) : null,
    h('h2', {}, 'Offices'),
    h('div', { class: 'add' }, newOff, h('button', { class: 'primary', style: 'padding:6px 16px', onclick: () => { const n = newOff.value; act(() => api('/api/offices', { name: n })); } }, 'Add office')),
    h('table', {}, h('tbody', {}, offRows)),
    h('h2', {}, 'People'),
    h('div', { class: 'add' }, u, p, off, h('button', { onclick: () => { p.value = gen(); } }, 'Make a password'),
      h('button', { class: 'primary', style: 'padding:6px 16px', onclick: () => { const name = u.value.trim(), pw = p.value, of = off.value; act(() => api('/api/users', { user: name, pass: pw, office: of })); } }, 'Add person'),
      h('span', { class: 'sp' }), h('button', { onclick: () => { st.showPw = !st.showPw; peopleView(); } }, st.showPw ? 'Hide passwords' : 'Show passwords')),
    h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Person'), h('th', {}, 'Office'), h('th', {}, 'Password'), h('th', {}, 'Last sign-in'), h('th', {}, ''))), h('tbody', {}, rows))));
}
async function loadUsers() { try { const r = await api('/api/users'); st.users = r.users; st.offices = r.offices; st.offInfo = r.officeInfo || []; } catch (x) { if (x.status === 401) return lost(x); st.msg = x.message; } if (ui.tab === 'people') peopleView(); }

/* ---------- sign in / out ---------- */
function loginView(err) {
  st.page = { rows: [], total: 0, base: 0, counts: {}, stats: {}, loading: false, err: '' }; st.known = {}; st.savedRows = [];
  const u = h('input', { type: 'text', placeholder: 'Username', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false' });
  const p = h('input', { type: 'password', placeholder: 'Password', autocomplete: 'current-password' });
  const e = h('div', { class: 'err' }, err || '');
  const go = async ev => { ev.preventDefault(); e.textContent = ''; try { st.me = await api('/api/login', { user: u.value, pass: p.value }); await boot(); } catch (x) { e.textContent = x.message; p.value = ''; } };
  $('#login').replaceChildren(h('form', { class: 'login', onsubmit: go }, h('h1', {}, 'Sift'), h('p', {}, 'Sign in to see the picks.'), u, p, e, h('button', { class: 'primary', type: 'submit' }, 'Sign in')));
  st.me = null; $('#login').hidden = false; render(); u.focus();
}
// A 401 means the login ended: someone else signed in with it (it only works in one browser at a time), it was paused, or it timed out.
function lost(x) { if (!x || x.status !== 401 || !st.me) return; clearInterval(st.timer); loginView(x.kicked ? x.message : 'Your session ended. Sign in again.'); }
function changePassword() {
  const d = h('dialog', {}), o = h('input', { type: 'password', placeholder: 'Current password', autocomplete: 'current-password' }), n = h('input', { type: 'password', placeholder: 'New password (8+ characters)', autocomplete: 'new-password' }), e = h('div', { class: 'err' });
  d.append(h('form', { onsubmit: async ev => { ev.preventDefault(); try { await api('/api/password', { old: o.value, pass: n.value }); d.close(); d.remove(); } catch (x) { e.textContent = x.message; } } }, h('b', {}, 'Change your password'), o, n, e,
    h('div', { class: 'add', style: 'display:flex;gap:8px' }, h('button', { class: 'primary', type: 'submit', style: 'padding:6px 16px' }, 'Save'), h('button', { type: 'button', onclick: () => { d.close(); d.remove(); } }, 'Cancel'))));
  document.body.append(d); d.showModal(); o.focus();
}

/* ---------- office actions (shared with everyone in the office) ---------- */
const officeCall = async (path, body) => { try { st.office = await api(path, body); render(); if (/hide/.test(path)) loadPicks(true); if (ui.tab === 'saved') loadSaved(); } catch (x) { lost(x); } };
const findEv = id => st.known[id] || (st.data && st.data.onsale.find(e => e.id === id)) || null;
async function loadOffice() {
  try {
    const o = await api('/api/office'), was = JSON.stringify(st.office.hidden); st.office = o; const sp = o.stamp || {};
    if (sp.ver) { if (!st.ver) st.ver = sp.ver; else if (st.ver !== sp.ver) { location.reload(); return; } } // a new version of the site is out: reload to get it
    let fresh = false; if (sp.pushedAt && st.data && sp.pushedAt !== st.data.pushedAt) { fresh = true; await loadData(); }
    if (st.me && ui.tab !== 'people') { render(); if ((fresh || was !== JSON.stringify(o.hidden)) && st.page.loaded && ui.tab === 'picks') loadPicks(true); }
  } catch (x) { lost(x); }
}
async function loadData() { try { st.data = await api('/api/data'); render(); } catch (x) { lost(x); } }
let pickSeq = 0;
async function loadPicks(reset = true) {
  const P = st.page, seq = ++pickSeq, offset = reset ? 0 : P.rows.length;
  const qs = new URLSearchParams({ site: ui.site, q: ui.q, sort: ui.sort, gmin: ui.gmin || '', smin: ui.smin || '', sdays: ui.sdays, country: ui.country, hidden: ui.showHidden ? '1' : '', offset });
  // The last answer for the same filters is shown at once while the fresh one loads.
  const hid = st.office && st.office.hidden ? Object.keys(st.office.hidden.shows || {}).length + ':' + Object.keys(st.office.hidden.artists || {}).length : '', ck = qs.toString().replace(/&offset=\d+$/, '') + '|' + ((st.data && st.data.pushedAt) || 0) + '|' + hid;
  const pc = st.pc = st.pc || new Map(), hit = reset && pc.get(ck);
  P.loading = true; if (reset) P.err = '';
  if (hit) { Object.assign(P, hit, { loaded: true }); render(); }
  try {
    const r = await api('/api/picks?' + qs);
    if (seq !== pickSeq) return;
    if (reset) { pc.set(ck, { rows: r.rows, total: r.total, base: r.base, counts: r.counts, stats: r.stats, minDays: r.minDays, min7: r.min7, capped: !!r.capped }); if (pc.size > 40) pc.delete(pc.keys().next().value); }
    P.rows = reset ? r.rows : P.rows.concat(r.rows); Object.assign(P, { total: r.total, base: r.base, counts: r.counts, stats: r.stats, minDays: r.minDays, min7: r.min7, capped: !!r.capped, loaded: true, loading: false, err: '' });
    for (const e of r.rows) st.known[e.id] = e;
  } catch (x) { if (seq !== pickSeq) return; P.loading = false; if (x.status === 401) return lost(x); P.err = x.message; }
  render();
}
async function loadSaved() { try { const r = await api('/api/saved'); st.savedRows = r.rows; for (const e of r.rows) st.known[e.id] = e; render(); } catch (x) { lost(x); } }
async function loadLogos() { try { st.logos = await api('/api/logos'); render(); } catch { /* logos are optional */ } }

/* ---------- events ---------- */
document.addEventListener('click', ev => {
  const t = ev.target.closest('[data-open],[data-act],[data-tab],[data-site]'); if (!t) return;
  if (t.dataset.open) { ev.preventDefault(); const u = https(t.dataset.open); if (u) window.open(u, '_blank', 'noopener,noreferrer'); return; }
  if (t.dataset.tab) { ui.tab = t.dataset.tab; ui.limit = 40; ui.site = 'All'; ui.sort = ui.tab === 'soon' ? 'hour' : 'score'; if (ui.tab === 'people') { render(); peopleView(); loadUsers(); } else { render(); if (ui.tab === 'picks') loadPicks(true); if (ui.tab === 'saved') loadSaved(); } return; }
  if (t.dataset.site) { ui.site = t.dataset.site; ui.limit = 40; render(); if (ui.tab === 'picks') loadPicks(true); return; }
  const card = t.closest('[data-id],[data-up]'), id = card && (card.dataset.id || card.dataset.up), e = id && findEv(id);
  switch (t.dataset.act) {
    case 'more': return loadPicks(false);
    case 'watch': if (e) return officeCall('/api/office/save', { id: e.id, on: !st.office.saved[e.id] }); return;
    case 'wrongUrl': if (e) { ui.flagged[e.id] = 1; e.url = ''; e.urlFallback = false; api('/api/office/wrongurl', { id: e.id }).catch(x => lost(x)); return render(); } return;
    case 'hideShow': if (e) return officeCall('/api/office/hide', { type: 'show', key: e.id, label: e.name }); return;
    case 'hideArtist': if (e) return officeCall('/api/office/hide', { type: 'artist', key: e.ak || L.artistKey(e.name), label: e.name }); return;
    case 'unhide': return officeCall('/api/office/unhide', { type: t.dataset.type, key: t.dataset.key });
    case 'clearSales': if (id) { delete ui.salesF[id]; return render(); } return;
  }
});
document.addEventListener('input', ev => {
  const t = ev.target;
  if (!t.hasAttribute || !t.hasAttribute('data-sf') || t.tagName !== 'INPUT') return;
  const id = t.closest('[data-id]').dataset.id, d = st.sales[id]; if (!d) return;
  ui.salesF[id] = { ...(ui.salesF[id] || {}), [t.dataset.sf]: t.value };
  const b = salesBody(d.sales, ui.salesF[id]), box = t.closest('.salesbox'); box.querySelector('tbody').innerHTML = b.html; box.querySelector('[data-sc]').textContent = salesCount(b.rows, d.sales, d);
  const f = ui.salesF[id], has = f.section || f.row || f.qty, row = box.querySelector('.sbfilter'), btn = row.querySelector('[data-act=clearSales]');
  if (has && !btn) row.insertAdjacentHTML('beforeend', '<button data-act="clearSales" class="mini">Clear</button>'); else if (!has && btn) btn.remove();
});
document.addEventListener('change', ev => {
  const t = ev.target;
  if (t.hasAttribute && t.hasAttribute('data-sf') && t.tagName === 'SELECT') { const id = t.closest('[data-id]').dataset.id; ui.salesF[id] = { ...(ui.salesF[id] || {}), [t.dataset.sf]: t.value }; return render(); }
  if (t.id === 'sort') { ui.sort = t.value; render(); if (ui.tab === 'picks') loadPicks(true); }
});
let qTimer = null;
const gin = () => { ui.gmin = Math.max(0, Number($('#gmin').value) || 0); ui.smin = Math.max(0, Number($('#smin').value) || 0); ui.sdays = $('#sdays').value; ui.limit = 40; clearTimeout(qTimer); qTimer = setTimeout(() => { render(); if (ui.tab === 'picks') loadPicks(true); }, 450); };
$('#showhid').addEventListener('change', e => { ui.showHidden = e.target.checked; ui.limit = 40; if (ui.tab === 'picks') loadPicks(true); });
$('#country').addEventListener('change', e => { ui.country = e.target.value === 'all' ? 'all' : 'na'; ui.limit = 40; if (ui.tab === 'picks') loadPicks(true); });
$('#gmin').addEventListener('input', gin); $('#smin').addEventListener('input', gin); $('#sdays').addEventListener('change', gin);
$('#q').addEventListener('input', e => { ui.q = e.target.value; ui.limit = 40; clearTimeout(qTimer); qTimer = setTimeout(() => { render(); if (ui.tab === 'picks') loadPicks(true); }, 450); });
$('#signout').addEventListener('click', async () => { try { await api('/api/logout', {}); } catch { /* gone */ } clearInterval(st.timer); loginView(); });
$('#pwbtn').addEventListener('click', changePassword);

// Copying and right-click are switched off on the picks.
for (const ev of ['copy', 'cut', 'contextmenu', 'dragstart']) document.addEventListener(ev, e => { if (/^(INPUT|TEXTAREA)$/.test(e.target.tagName)) return; if (ev === 'dragstart' && e.target.closest && e.target.closest('a[data-open]')) return; e.preventDefault(); });
async function boot() {
  try { st.me = await api('/api/me'); } catch { return loginView(); }
  $('#login').hidden = true; await Promise.all([loadOffice(), loadData(), loadPicks(true)]); loadLogos(); render();
  clearInterval(st.timer); let n = 0;
  st.timer = setInterval(() => { if (!st.me || document.hidden) return; loadOffice(); if (++n % 3 === 0) { loadData(); if (ui.tab === 'picks') loadPicks(true); } }, 20000);
}
boot();
