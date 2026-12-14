'use strict';
const L = window.Lib;
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const usd = x => x == null || !isFinite(x) ? '–' : (x < 0 ? '-$' : '$') + Math.abs(Math.round(x)).toLocaleString('en-US');
const num = x => x == null ? '–' : Number(x).toLocaleString('en-US');
const https = u => /^https:\/\//.test(u || '') && !/ticketmaster\.com\/event\/Z/i.test(u) ? u : '';
const call = (name, ...args) => window.sift.call(name, ...args);

let S = null, ver = 0;
// Work out the big lists only when something they depend on changed, so clicks stay instant.
const memo = new Map();
function cached(name, deps, fn) { const key = deps.join('|'); const c = memo.get(name); if (c && c.key === key) return c.val; const val = fn(); memo.set(name, { key, val }); return val; }
// Only touch the page when the text really changed.
// Redraw only the cards that changed, so the list does not jump or flicker while it updates.
function setCards(el, items, tail) {
  const old = el.__cards, same = old && old.items.length === items.length && old.tail === tail && old.items.every((o, i) => o.id === items[i].id);
  if (!same) { el.innerHTML = items.map(x => x.html).join('') + tail; el.__cards = { items, tail }; el.__h = null; return; }
  items.forEach((x, i) => { if (old.items[i].html !== x.html) { const t = document.createElement('template'); t.innerHTML = x.html; const cur = el.children[i], a = document.activeElement, keep = a && cur.contains(a) && a.dataset && a.dataset.sf ? { k: a.dataset.sf, s: a.selectionStart, e: a.selectionEnd } : null;
    cur.replaceWith(t.content.firstElementChild);
    if (keep) { const n = el.children[i].querySelector(`[data-sf="${keep.k}"]`); if (n) { n.focus(); try { n.setSelectionRange(keep.s, keep.e); } catch { /* select box */ } } } } });
  el.__cards = { items, tail };
}
let lastScroll = 0, softTimer = null;
// Updates that arrive from the background wait until the list has stopped scrolling.
function softRender() { if (Date.now() - lastScroll < 900) { clearTimeout(softTimer); softTimer = setTimeout(softRender, 950); return; } render(); }
function setHtml(el, html) { if (el.__h !== html) { el.innerHTML = html; el.__h = html; } }
const ui = { showHidden: false, salesOpen: {}, salesF: {}, tab: 'picks', open: null, limit: 40, site: 'All', q: '', sort: 'score', gmin: 0, smin: 0, sdays: 's7', settings: false };

/* ---------- small helpers ---------- */
const fmtDay = d => { const x = new Date(d + 'T12:00:00'); return isNaN(x) ? d : x.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }); };
const daysAway = d => Math.round((new Date(d + 'T12:00:00') - Date.now()) / 864e5);
const ago = t => { if (!t) return 'never'; const m = Math.round((Date.now() - t) / 6e4); return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' days ago'; };
function saleTime(s) {
  const m = String(s || '').match(/(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* (\d{1,2}),? (\d{1,2}):(\d{2}) ?(AM|PM)/i);
  if (!m) return 9e15;
  const mo = 'janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(m[1].toLowerCase()) / 3, now = new Date();
  const d = new Date(now.getFullYear(), mo, +m[2], (+m[3] % 12) + (/pm/i.test(m[5]) ? 12 : 0), +m[4]);
  if (d < now - 90 * 864e5) d.setFullYear(d.getFullYear() + 1);
  return d.getTime();
}
const saleLabel = s => { const m = String(s || '').match(/(\w{3}, \w{3} \d{1,2})\s+(\d{1,2}:\d{2} [AP]M)\s*(\w{2,4})?/); return m ? `${m[1]} · ${m[2]} ${m[3] || ''}`.trim() : (s || 'time not listed'); };
const tier = s => s >= 75 ? ['Strong', 'good'] : s >= 55 ? ['Good', 'mid'] : ['Maybe', ''];

/* ---------- numbers for one show ---------- */
function soldBySection(d) {
  const m = new Map();
  for (const z of (d.zones && d.zones.data && d.zones.data.zones) || []) for (const s of z.sections || []) {
    const k = L.secKey(s.name), old = m.get(k);
    if (old) { old.atp = (old.atp * old.qty + s.atp * s.qty) / (old.qty + s.qty); old.qty += s.qty; } else m.set(k, { qty: s.qty, atp: s.atp });
  }
  return m;
}
function zoneRows(e) {
  const d = S.details[e.id];
  if (!d || !d.vivid) return [];
  const iq = soldBySection(d), tm = L.summarizeSales(d.sales || []);
  return d.vivid.zones.map(z => {
    let qty = 0, money = 0; const prices = [];
    for (const s of z.sections) {
      const k = L.secKey(s.name);
      if (iq.has(k)) { qty += iq.get(k).qty; money += iq.get(k).qty * iq.get(k).atp; }
      if (tm.has(k)) prices.push(tm.get(k).median);
    }
    const soldAvg = qty >= 3 ? money / qty : prices.length ? L.median(prices) : null;
    return { z, qty, atp: qty ? money / qty : null, pay: L.payUpTo(z.typical, soldAvg, S.settings), proof: soldAvg != null };
  });
}

/* ---------- cards ---------- */
// Quantity sold, laid out the way DataIQ shows it: today, prior 3 / 7 / 14 / 30 days, and the total.
function soldStrip(e) {
  const cells = [['Qty Sold', 'Today', e.s0], ['Qty Sold', 'Prior 3', e.s3], ['Qty Sold', 'Prior 7', e.s7], ['Qty Sold', 'Prior 30', e.s30], ['Total Qty', 'Sold', e.total]];
  return `<div class="sold">${cells.map(([a, b, v]) => `<div><div class="h"><small>${a}</small>${b}</div><div class="v">${v == null ? '–' : num(v)}</div></div>`).join('')}</div>`;
}

// A button showing the site's own icon (or its name until the icon has loaded) that opens the page.
let LOGOS = {};
function logoBtn(site, url, title, guess) {
  const img = LOGOS[site];
  return `<a class="logo${guess ? ' guess' : ''}" href="${/^https?:\/\//i.test(url) ? esc(url) : '#'}" target="_blank" rel="noopener noreferrer" data-open="${esc(url)}" title="${esc(title)}">${img ? `<img src="${esc(img)}" alt="${esc(site)}"><span class="sr">${esc(site)}</span>` : `<span>${esc(site)}</span>`}</a>`;
}
function siteButtons(e) {
  const d = S.details[e.id] || {}, link = https(e.url), out = [];
  const site = e.site === 'Unknown' ? '' : e.site;
  if (link) out.push(logoBtn(site || 'Ticket page', link, 'Open the ' + (site || 'ticket') + ' page'));
  else out.push(logoBtn(site || 'Web', L.searchUrl(e), 'Search for this show on ' + (site || 'Google') + ' (exact page not found yet)', true));
  if (!link) out.push(`<button data-act="find" ${S.runtime.busy[e.id] ? 'disabled' : ''} title="Looks this show up on TicketMetric to find its real ticket page">${S.runtime.busy[e.id] === 'find' ? 'Looking…' : 'Find primary'}</button>`);
  if (e.vsId) out.push(logoBtn('Vivid', 'https://www.vividseats.com/tickets/production/' + encodeURIComponent(e.vsId), e.vsHow === 'ai' ? 'Open on Vivid Seats (found by the AI helper)' : 'Open on Vivid Seats'));
  if (e.site === 'SeatGeek' && https(d.seatgeek)) out.push(logoBtn('SeatGeek', d.seatgeek, 'Open on SeatGeek'));
  return out.join('');
}

function pickCard(e) {
  const d = S.details[e.id], [label, cls] = tier(e.score), busy = S.runtime.busy[e.id];
  const hid = S.hiddenShows[e.id] ? 'show' : S.hiddenArtists[L.artistKey(e.name)] ? 'artist' : '';
  const why = [...e.why];
  if (d && d.vivid && d.vivid.listings > 0 && d.vivid.listings <= 60) why.push(`only ${d.vivid.listings} listings on Vivid`);
  const warn = [...e.warn];
  const pays = zoneRows(e).filter(r => r.pay && r.proof).slice(0, 2);
  const link = https(e.url);
  const find = L.searchUrl(e);
  return `<article class="card${hid ? ' ishidden' : ''}" data-id="${esc(e.id)}">
    <div class="scorebox"><div class="ring ${cls}" style="--p:${e.score}"><span>${e.score}</span></div><span class="tier">${label}</span></div>
    <div class="body">
      <div class="title">${esc(e.name)}${hid ? '<span class="tag">Hidden</span>' : ''}<span class="tag site">${L.catOf(e) === 'Other' && e.site !== 'Other' && e.site !== 'Unknown' ? 'Other <small>(' + (e.siteHow === 'confirmed' ? 'TicketMetric says ' : 'maybe ') + esc(e.site) + ')</small>' : esc(L.catOf(e)) + (e.siteHow === 'ai' ? ' (AI found)' : e.siteHow === 'sos' ? ' (Shows On Sale)' : '')}</span><span class="tag">${esc(e.radar)}</span>${e.isNew ? '<span class="tag new">NEW</span>' : ''}${S.watch[e.id] ? '<span class="tag warn">★ saved</span>' : ''}</div>
      <div class="meta">${esc(e.venue)} · ${esc(e.city)}${e.state ? ', ' + esc(e.state) : ''} · ${esc(fmtDay(e.day))} · in ${daysAway(e.day)} days${e.cap ? ' · holds ' + num(e.cap) : ''}</div>
      ${soldStrip(e)}
      <div class="stats">
        <div><b>${num(e.listed)}</b><small>listed now</small></div>
        <div><b>${usd(e.atp)}</b><small>avg sold</small></div>
        <div><b>${usd(e.getin)}</b><small>get-in</small></div>
      </div>
      <div class="why">${esc(why.slice(0, 3).join(' · '))}</div>
      ${warn.length ? `<div class="watchout">Careful: ${esc(warn.join(' · '))}</div>` : ''}
      <div class="inline">${detailBody(e)}</div>
    </div>
    ${salesPanel(e)}
    <div class="side">
      ${pays.length ? `<div class="pay"><small>Pay up to</small>${pays.map(r => `<b>${usd(r.pay.max)}</b> <small style="display:inline">${esc(r.z.name)}</small>`).join('<br>')}</div>` : '<div class="pay"><small>Open for exact prices</small></div>'}
      <div class="btns">${siteButtons(e)}</div>
      <div class="btns">
        <button data-act="watch">${S.watch[e.id] ? '★ Saved' : '☆ Save'}</button>
        <details class="more"><summary>⋯</summary><div>${hid ? `<button data-act="unhide" data-type="${hid}" data-key="${esc(hid === 'show' ? e.id : L.artistKey(e.name))}">Show this ${hid} again</button>` : '<button data-act="hideShow">Hide this show</button><button data-act="hideArtist">Hide this artist</button>'}<button data-act="wrongUrl">Wrong URL</button></div></details>
      </div>
    </div></article>`;
}

function soonCard(u) {
  const [label, cls] = u.score == null ? ['No history', ''] : tier(u.score + 15);
  const link = https(u.url);
  return `<article class="card" data-up="${esc(upId(u))}">
    <div class="scorebox"><div class="ring ${cls}" style="--p:${u.score || 0}"><span>${u.score ?? '?'}</span></div><span class="tier">${label}</span></div>
    <div class="body">
      <div class="title">${esc(u.name)}<span class="tag site">${esc(u.market || u.site)}</span><span class="tag">${esc(u.kind || 'On sale')}</span>${u.big ? '<span class="tag">Big name</span>' : ''}</div>
      <div class="meta">${esc(u.venue)} · ${esc(u.city)} · ${esc(fmtDay(u.day))}${u.cap ? ' · holds ' + num(u.cap) : ''}</div>
      <div class="stats"><div><b>${esc(saleLabel(u.sale))}</b><small>${esc((u.kind || 'on sale').toLowerCase())}</small></div>${u.maxPrice ? `<div><b>${usd(u.maxPrice)}</b><small>top listed price</small></div>` : ''}</div>
      <div class="why">${esc(u.why.join(' · '))}</div>
    </div>
    <div class="side"><div class="btns">${link ? `<a class="abtn" href="${esc(link)}" target="_blank" rel="noopener noreferrer" data-open="${esc(link)}">Open ↗</a>` : ''}</div>
      <details class="more"><summary>⋯</summary><div><button data-act="hideShow">Hide this show</button><button data-act="hideArtist">Hide this artist</button></div></details></div></article>`;
}
const upId = u => `up|${u.day}|${L.norm(u.venue)}|${L.artistKey(u.name)}`;

// Every show from both sources in one list: DataIQ's numbers and TicketMetric's links and on-sale dates, matched up.
const keyOf = x => x.day + '|' + L.norm(x.venue) + '|' + L.artistKey(x.name);
function allList() {
  return cached('all', [ver, ui.q, ui.sort], () => {
    const up = new Map(S.upcoming.map(x => [keyOf(x), x]));
    const rows = [];
    for (const e of S.events) { if (L.isParking(e.name)) continue; const x = up.get(keyOf(e)); rows.push({ ...e, from: e.siteHow === 'confirmed' || e.siteHow === 'ai' || e.siteHow === 'sos' || e.siteHow === 'pinned' || x ? 'Both' : 'DataIQ', sale: x ? x.sale : '', maxPrice: x ? x.maxPrice : null }); }
    for (const t of S.tmOnly || []) rows.push({ ...t, siteHow: 'confirmed', from: 'TicketMetric' });
    const q = L.norm(ui.q || '');
    const list = rows.filter(r => !q || L.norm(r.name + ' ' + r.venue + ' ' + (r.city || '')).includes(q));
    const k = ui.sort;
    list.sort(k === 'name' ? (a, b) => a.name.localeCompare(b.name) : k === 'getin' ? (a, b) => (a.getin ?? 1e9) - (b.getin ?? 1e9) : k === 'capLow' ? (a, b) => (a.cap > 0 ? a.cap : 1e12) - (b.cap > 0 ? b.cap : 1e12) : k === 'capHigh' ? (a, b) => (b.cap > 0 ? b.cap : -1) - (a.cap > 0 ? a.cap : -1) : k === 'day' ? (a, b) => a.day.localeCompare(b.day) : (a, b) => (b[k] ?? -1) - (a[k] ?? -1));
    return list;
  });
}
function allRows(list) {
  const n = v => v == null ? '–' : num(v);
  const link = r => { const url = https(r.url); const s = r.site === 'Unknown' ? '' : r.site; return url ? logoBtn(s || 'Page', url, 'Open the ' + (s || 'ticket') + ' page') : `<span class="hint">${esc(s || '–')}</span>`; };
  return `<div class="scroll alltbl"><table><thead><tr><th>Show</th><th>Date</th><th>Source</th><th>Site</th><th>Vivid</th><th>Today</th><th>3d</th><th>7d</th><th>30d</th><th>Total</th><th>Listed</th><th>Avg sold</th><th>Get-in</th><th>On sale</th></tr></thead><tbody>` +
    list.map(r => `<tr><td><b>${esc(r.name)}</b><br><span class="hint">${esc(r.venue)}${r.city ? ' · ' + esc(r.city) : ''}</span></td><td>${esc(fmtDay(r.day))}</td><td><span class="tag">${esc(r.from)}</span></td><td class="btns">${link(r)}</td><td class="btns">${r.vsId ? logoBtn('Vivid', 'https://www.vividseats.com/tickets/production/' + encodeURIComponent(r.vsId), 'Open on Vivid Seats') : ''}</td><td>${n(r.s0)}</td><td>${n(r.s3)}</td><td>${n(r.s7)}</td><td>${n(r.s30)}</td><td>${n(r.total)}</td><td>${n(r.listed)}</td><td>${r.atp ? usd(r.atp) : '–'}</td><td>${r.getin ? usd(r.getin) : '–'}</td><td>${esc(r.sale || '')}</td></tr>`).join('') + '</tbody></table></div>';
}

const onsaleRows = () => (S.onsale && S.onsale.rows) || [];
const dayBounds = () => { const s = new Date(); s.setHours(0, 0, 0, 0); return [s.getTime(), s.getTime() + 864e5]; };
function soonList() {
  const set = S.settings, q = L.norm(ui.q), [d0, d1] = dayBounds();
  return onsaleRows().filter(u => { const t = saleTime(u.sale); return t >= d0 && t < d1 && !L.isParking(u.name) && !S.hiddenArtists[L.artistKey(u.name)] && !S.hiddenShows[upId(u)] &&
    (ui.site === 'All' || u.site === ui.site) && (!q || L.norm(u.name + ' ' + u.venue + ' ' + u.city).includes(q)); })
    .sort((a, b) => ui.sort === 'score' ? (b.score ?? -1) - (a.score ?? -1) : (Math.floor(saleTime(a.sale) / 36e5) - Math.floor(saleTime(b.sale) / 36e5)) || (b.score ?? -1) - (a.score ?? -1));
}
function soonGroups(list) {
  if (ui.sort === 'score') return [['Best plays first', list]];
  const g = new Map(), nowH = Math.floor(Date.now() / 36e5);
  for (const u of list) {
    const t = saleTime(u.sale), h = Math.floor(t / 36e5), d = new Date(t);
    const k = d.toLocaleTimeString('en-US', { hour: 'numeric' }) + (h < nowH ? ' · already on sale' : h === nowH ? ' · this hour' : '');
    if (!g.has(k)) g.set(k, []); g.get(k).push(u);
  }
  return [...g.entries()];
}

/* ---------- the drawer ---------- */
// Individual sales, shown in the empty middle of the card, with a filter above Section, Row and Qty.
const salesMatch = (s, f) => (!f.section || String(s.section || '').toLowerCase().includes(f.section.toLowerCase().trim())) && (!f.row || String(s.row || '').toLowerCase().includes(f.row.toLowerCase().trim())) && (!f.qty || String(s.qty) === f.qty);
const salesBody = (all, f) => { const rows = all.filter(s => salesMatch(s, f)); return { rows, html: rows.map(s => `<tr><td>${esc(s.date)}</td><td>${esc(s.section)}</td><td>${esc(s.row)}</td><td>${s.qty}</td><td>${usd(s.price)}</td></tr>`).join('') || '<tr><td colspan="5" class="hint">No sales match.</td></tr>' }; };
const salesCount = (rows, all, d) => `${num(rows.length)} of ${num(all.length)}${d.salesTotal > all.length ? ' (newest ' + num(all.length) + ' of ' + num(d.salesTotal) + ')' : ''}`;
// The newest TicketMetric sales fill the middle of every card by themselves. The Hide button on the card closes it for that show.
const salesIsOpen = id => ui.salesOpen[id] !== false;
function salesPanel(e) {
  const d = S.details[e.id] || {};
  if (!salesIsOpen(e.id)) return '';
  if (!d.sales || !d.sales.length) return d.salesNote ? `<div class="salesbox empty"><div class="sbhead"><b>Individual sales</b></div><span class="hint">TicketMetric: ${esc(d.salesNote)}.</span></div>` : '';
  const f = ui.salesF[e.id] || {}, all = d.sales, b = salesBody(all, f);
  const qtys = [...new Set(all.map(s => String(s.qty)))].sort((x, y) => x - y);
  const active = f.section || f.row || f.qty;
  return `<div class="salesbox">
    <div class="sbhead"><b>Individual sales</b> <span class="hint" data-sc>${salesCount(b.rows, all, d)}</span></div>
    <div class="sbfilter"><input type="search" data-sf="section" placeholder="Section" value="${esc(f.section || '')}" autocomplete="off" spellcheck="false"><input type="search" data-sf="row" placeholder="Row" value="${esc(f.row || '')}" autocomplete="off" spellcheck="false"><select data-sf="qty"><option value="">Qty</option>${qtys.map(v => `<option value="${esc(v)}" ${v === (f.qty || '') ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>${active ? '<button data-act="clearSales" class="mini">Clear</button>' : ''}</div>
    <div class="scroll"><table class="sales"><thead><tr><th>Date</th><th>Section</th><th>Row</th><th>Qty</th><th>Each</th></tr></thead><tbody>${b.html}</tbody></table></div>
  </div>`;
}

function detailBody(e) {
  const d = S.details[e.id] || {}, busy = S.runtime.busy[e.id];
  let h = `<div class="btns" style="justify-content:flex-start;margin-top:10px">
      <button data-act="check" ${busy ? 'disabled' : ''}>${busy === 'check' ? 'Checking…' : d.checked ? 'Check again' : 'Check this show'}</button>
      <button data-act="pull" ${busy ? 'disabled' : ''} title="Uses one of your DataIQ pulls">${busy === 'pull' ? 'Pulling…' : 'Fresh section sales (DataIQ)'}</button>
    </div>`;
  if (d.vivid) {
    h += `<h3>By area</h3><div class="scroll"><table><tr><th>Area</th><th>Vivid listings</th><th>Lowest</th><th>Typical</th><th>Sold (DataIQ)</th><th>Avg sold</th><th>Pay up to</th></tr>` +
      zoneRows(e).map(r => `<tr><td>${esc(r.z.name)}</td><td>${r.z.listings}</td><td>${usd(r.z.low)}</td><td>${usd(r.z.typical)}</td><td>${r.qty || '–'}</td><td>${usd(r.atp)}</td><td>${usd(r.pay && r.pay.max)}${r.proof ? '' : ' <span class="hint">(asks only)</span>'}</td></tr>`).join('') + '</table></div>';
    const iq = soldBySection(d), tm = L.summarizeSales(d.sales || []);
    h += `<h3>By section, checked against its mirror and the sections next to it</h3><div class="scroll"><table><tr><th>Section</th><th>Listings</th><th>Lowest (buyer pays)</th><th>Neighbors</th><th>Verdict</th><th>Sold (DataIQ)</th><th>Sales (TicketMetric)</th><th>Pay up to</th></tr>` +
      d.vivid.zones.flatMap(z => z.sections).map(s => {
        const k = L.secKey(s.name), q = iq.get(k), t = tm.get(k);
        const sold = q && q.qty >= 2 ? q.atp : t ? t.median : null;
        const pay = L.payUpTo(s.nearby ?? s.min, sold, S.settings, s.side);
        return `<tr><td>${esc(s.name)}${s.side ? ' <span class="tag warn">side of stage?</span>' : ''}</td><td>${s.listings}</td><td>${usd(s.min)} (${usd(s.minBuyer)})</td>
          <td title="${esc((s.compared || []).join(', '))}">${usd(s.nearby)}${s.mirror ? ` <span class="tag">mirror ${esc(s.mirror.replace(/^.*?(\d+)$/, '$1'))}</span>` : ''}</td>
          <td class="${!s.trust ? 'mid' : s.diff < -0.15 ? 'good' : ''}">${esc(s.verdict)}</td>
          <td>${q ? `${q.qty} at ${usd(q.atp)}` : '–'}</td><td>${t ? `${t.qty} at ${usd(t.median)}` : '–'}</td><td>${usd(pay && pay.max)}</td></tr>`;
      }).join('') + '</table></div>';
  } else h += '<p class="hint">Not checked on Vivid yet. Press "Check this show", or scan.</p>';
  if (d.zones && d.zones.data) h += `<h3>DataIQ totals: ${num(d.zones.data.total && d.zones.data.total.qty)} sold (pulled ${esc(new Date(d.zones.pulledAt).toLocaleString())})</h3><div class="scroll"><table><tr><th>Zone</th><th>Sold</th><th>Average price</th></tr>` +
    d.zones.data.zones.map(z => `<tr><td>${esc(z.name)}</td><td>${num(z.qty)}</td><td>${usd(z.atp)}</td></tr>`).join('') + '</table></div>';
  if (d.sales && d.sales.length) {
    const open = salesIsOpen(e.id);
    h += `<div class="btns" style="justify-content:flex-start;margin-top:10px"><button data-act="toggleSales">${open ? 'Hide' : 'Show'} individual sales (${num(d.sales.length)}${d.salesTotal > d.sales.length ? ' of ' + num(d.salesTotal) : ''})</button></div>`;
    } else if (d.salesNote) h += `<p class="hint">TicketMetric: ${esc(d.salesNote)}.</p>`;
  return h;
}

/* ---------- settings ---------- */

function webHtml() {
  const s = S.settings, w = S.runtime.web || {}, msg = (ui.webMsg || '');
  const mode = s.web || 'off', t = S.runtime.tunnel || { state: 'off' };
  const state = w.running ? `On. Open ${(w.urls || []).map(x => `<code>${esc(x)}</code>`).join(' or ')}` : w.error ? `<b style="color:var(--warn,#fbbf24)">${esc(w.error)}</b>` : 'Off';
  return `<div class="field"><span>Website<small>${state}${mode === 'lan' ? '<br>Other devices on your Wi-Fi can open it.' : ''}</small></span>
    <span class="acct"><select id="wmode">${[['off', 'Off'], ['local', 'This PC only'], ['lan', 'Any device on my network']].map(([v, t]) => `<option value="${v}" ${mode === v ? 'selected' : ''}>${t}</option>`).join('')}</select>
    <input id="wport" type="number" min="1024" max="65535" value="${+s.webPort || 8787}" style="width:80px" title="Port"><button data-act="webApply">Apply</button></span></div>
    <div class="field"><span>Public link<small>${t.state === 'on' ? 'Anyone with this link can reach the sign-in page, and only people you added get in: <code>' + esc(t.url) + '</code><br>The link changes each time Sift restarts or reconnects, so send people the new one. The free relay (localhost.run) carries the traffic, so use a password you do not use anywhere else.' : t.state === 'starting' ? esc(t.note || 'Connecting…') : t.state === 'error' ? '<b style="color:var(--warn,#fbbf24)">' + esc(t.note) + '</b>' : 'Gives the website an address on the internet that you can send to people. Needs the website on and a master login. Uses the free localhost.run relay over Windows\' own ssh. No account, nothing to install.'}</small></span>
    <span class="acct">${t.state === 'on' ? '<button data-act="copyPublic">Copy link</button>' : ''}<button data-act="webPublic" data-on="${t.state === 'off' || t.state === 'error' ? 1 : 0}">${t.state === 'off' || t.state === 'error' ? 'Make public link' : 'Turn off'}</button></span></div>
  <div class="field"><span>Always-on copy of the website<small>${(() => { const h = S.runtime.host || {}, sv = S.runtime.saved || {}; return h.on ? 'Sending each new scan to <code>' + esc(sv.host || '') + '</code> so the website works even when Sift is closed. ' + (h.state === 'ok' ? 'Last sent ' + new Date(h.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + ' (' + (h.shows || 0).toLocaleString('en-US') + ' shows).' : h.state === 'sending' ? 'Sending…' : h.state === 'error' ? '<b style="color:var(--warn,#fbbf24)">' + esc(h.note) + '</b>' : 'Waiting for the next scan.') : 'Free hosting on Render. Follow the steps in the website guide, then paste the server address and push token here. Sift only sends the website\'s page data, never your logins.'; })()}${ui.loginMsg && ui.loginMsg.host ? '<br><b style="color:var(--warn,#fbbf24)">' + esc(ui.loginMsg.host) + '</b>' : ''}</small></span>
    ${(S.runtime.host || {}).on ? '<span class="acct"><button data-act="hostNow">Send now</button><button data-act="forgetHost">Forget</button></span>' : '<span class="acct"><input id="hu" type="text" placeholder="https://sift-abc1.onrender.com" autocomplete="off" spellcheck="false" style="width:230px"><input id="hp" type="password" placeholder="Push token" autocomplete="off" style="width:130px"><button data-act="saveHost">Save</button></span>'}</div>
  <div class="field"><span>Master login<small>${w.master ? 'Master username is <b>' + esc(w.master) + '</b>. ' + (w.people || 0) + ' other ' + ((w.people || 0) === 1 ? 'person has' : 'people have') + ' a login. Sign in to the website as master to add or remove people.' : 'Set this first. It is the only login that can add people.'}${msg ? '<br><b style="color:var(--warn,#fbbf24)">' + esc(msg) + '</b>' : ''}</small></span>
    <span class="acct"><input id="wmu" type="text" placeholder="Master username" value="${esc(w.master || '')}" autocomplete="off" spellcheck="false" style="width:140px"><input id="wmp" type="password" placeholder="${w.master ? 'New password' : 'Password (8+)'}" autocomplete="new-password" style="width:140px"><button data-act="webMaster">${w.master ? 'Change' : 'Save'}</button></span></div>`;
}
function settingsHtml() {
  const s = S.settings, a = S.runtime.accounts;
  const num_ = (k, label, hint) => `<div class="field"><span>${label}${hint ? `<small>${hint}</small>` : ''}</span><input type="number" min="0" data-set="${k}" value="${s[k]}"></div>`;
  const chk = (k, label, hint) => `<div class="field"><span>${label}${hint ? `<small>${hint}</small>` : ''}</span><input type="checkbox" data-set="${k}" ${s[k] ? 'checked' : ''}></div>`;
  const sv = S.runtime.saved || {};
  const acct = (k, name) => `<div class="field"><span>${name}<small>${a[k] === 'ok' ? 'Signed in' : a[k] === 'out' ? 'Signed out' : 'Not checked yet'}</small></span><span class="acct"><button data-act="signin" data-which="${k}">${a[k] === 'ok' ? 'Sign in again' : 'Sign in'}</button><button data-act="signout" data-which="${k}">Sign out</button></span></div>
    <div class="field"><span>Remember ${name} login<small>${sv[k] ? 'Saved for ' + esc(sv[k]) + '. Sift signs back in by itself when the site logs you out.' : 'So Sift can sign back in by itself. Encrypted by Windows and kept on this PC only.'}${ui.loginMsg && ui.loginMsg[k] ? '<br><b style="color:var(--warn,#fbbf24)">' + esc(ui.loginMsg[k]) + '</b>' : ''}</small></span>
    ${sv[k] ? `<span class="acct"><button data-act="forgetLogin" data-which="${k}">Forget</button></span>` : `<span class="acct"><input id="lu-${k}" type="text" placeholder="Username or email" autocomplete="off" spellcheck="false" style="width:170px"><input id="lp-${k}" type="password" placeholder="Password" autocomplete="off" style="width:130px"><button data-act="saveLogin" data-which="${k}">Save</button></span>`}</div>`;
  return `<div class="dialog"><div class="dhead"><h2>Settings</h2><button data-act="closeSettings">Done</button></div>
    <h3>Accounts</h3>${acct('dataiq', 'DataIQ')}${acct('tm', 'TicketMetric')}<div class="field"><span>Shows On Sale<small>${a.sos === 'ok' ? 'Signed in. Sift reads today\'s US and Canada public on-sales.' : 'Sign in yourself once (it has a CAPTCHA). Sift then keeps the session.'}</small></span><span class="acct"><button data-act="signin" data-which="sos">${a.sos === 'ok' ? 'Sign in again' : 'Sign in'}</button><button data-act="signout" data-which="sos">Sign out</button></span></div>
    <div class="field"><span>Remember Shows On Sale login<small>${sv.sos ? 'Saved for ' + esc(sv.sos) + '. The sign-in window fills it in. You only solve the CAPTCHA and press Sign in.' : 'Fills in your username and password when the sign-in window opens. Encrypted by Windows and kept on this PC only.'}${ui.loginMsg && ui.loginMsg.sos ? '<br><b style="color:var(--warn,#fbbf24)">' + esc(ui.loginMsg.sos) + '</b>' : ''}</small></span>
    ${sv.sos ? '<span class="acct"><button data-act="forgetLogin" data-which="sos">Forget</button></span>' : '<span class="acct"><input id="lu-sos" type="text" placeholder="Username or email" autocomplete="off" spellcheck="false" style="width:170px"><input id="lp-sos" type="password" placeholder="Password" autocomplete="off" spellcheck="false" style="width:130px"><button data-act="saveLogin" data-which="sos">Save</button></span>'}</div>
    <p class="hint">Signing in with the button opens the site's own page. Saving a login is optional and only lets Sift sign back in for you.</p>
    <h3>Ticketmaster API (free)</h3>
    <div class="field"><span>Ticketmaster API key<small>${sv.tmapi ? 'Saved on this PC, encrypted by Windows. Sift checks Ticketmaster pages from 1 AM to 7 AM, together with Shows On Sale.' : 'Free from developer.ticketmaster.com. Paste the Consumer Key only. It finds the exact Ticketmaster page for each show and fixes wrong ones. Up to about 4,700 lookups a day.'}${ui.loginMsg && ui.loginMsg.tmapi ? '<br><b style="color:var(--warn,#fbbf24)">' + esc(ui.loginMsg.tmapi) + '</b>' : ''}</small></span>
    ${sv.tmapi ? '<span class="acct"><button data-act="forgetTmKey">Forget key</button></span>' : '<span class="acct"><input id="tk" type="password" placeholder="Consumer Key" autocomplete="off" spellcheck="false" style="width:200px"><button data-act="saveTmKey">Save</button></span>'}</div>
    <h3>AI helper</h3>
    <div class="field"><span>Find missing ticket pages<small>Keeps working in the background. When the normal lookup finds nothing, an AI searches the web for the real ticket page and the Vivid page. Pages are only kept if the date matches and the page loads. Gemini is free (about 500 searches a day). Claude costs about a cent per search. With both keys saved, Sift uses Gemini first and Claude only when Gemini's free allowance is used up.</small></span><input type="checkbox" data-set="aiOn" ${s.aiOn ? 'checked' : ''}></div>
    <div class="field"><span>Gemini API key (free)<small>${sv.gemini ? 'Saved on this PC, encrypted by Windows.' : 'Free at aistudio.google.com/apikey. It starts with AIza or AQ.'}${ui.loginMsg && ui.loginMsg.gemini ? '<br><b style="color:var(--warn,#fbbf24)">' + esc(ui.loginMsg.gemini) + '</b>' : ''}</small></span>
    ${sv.gemini ? '<span class="acct"><button data-act="forgetGeminiKey">Forget key</button></span>' : '<span class="acct"><input id="gk" type="password" placeholder="AIza… or AQ.…" autocomplete="off" spellcheck="false" style="width:200px"><button data-act="saveGeminiKey">Save</button></span>'}</div>
    <h3>Your numbers</h3>
    ${num_('cushion', 'Safety cushion %', 'Room for prices to slip')}
    <h3>What counts as a pick</h3>
    ${num_('min7', 'At least this many sold in 7 days')}${num_('minDays', 'Show is at least this many days away')}${num_('bigName', 'Call an act a big name after this many resales', 'Only used for the Big name tag')}
    ${chk('naOnly', 'Only show shows in the US and Canada', 'On by default. Turn it off to also see shows in other countries. Shows with no state listed count as outside.')}
    <h3>How much each scan checks closely</h3>
    ${num_('deepCount', 'Shows checked on Vivid', '0 = every show')}${num_('linkCount', 'Shows to find ticket pages for', '0 = every show. Looks up the AXS, Dice and other buy links')}${num_('autoPull', 'Fresh DataIQ section pulls', 'About a minute each and uses your DataIQ allowance. 0 = every show')}
    <h3>Which ticket sites to identify</h3>
    <div class="field"><span>${Object.keys(s.lists).map(m => `<label class="chk" style="display:inline-flex;margin-right:14px"><input type="checkbox" data-list="${esc(m)}" ${s.lists[m] ? 'checked' : ''}> ${esc(m)}</label>`).join('')}</span></div>
    <h3>Website</h3>
    ${webHtml()}
    <h3>Fix links with a list</h3>
    <div class="field"><span>Export shows that need a link<small>A spreadsheet of shows with a missing, guessed or wrong link, best picks first. Fill the correct_url column in</small></span><span class="acct"><button data-act="exportLinks">Export…</button></span></div>
    <div class="field"><span>Import the fixed list<small>Links in the correct_url column are pinned to their shows, and later scans leave them alone</small></span><span class="acct"><button data-act="importLinks">Import…</button></span></div>
    <h3>Extensions (advanced)</h3>
    ${(S.extensions || []).map(x => `<div class="field"><span>${esc(x.name || x.path)}${x.version ? ' ' + esc(x.version) : ''}<small>${x.error ? 'Could not load: ' + esc(x.error) : 'Loaded in the DataIQ, TicketMetric, Vivid and Shows On Sale windows. Each keeps its own saved settings for it'} · ${esc(x.path)}</small></span><span class="acct">${x.error ? '' : [['tm', 'TicketMetric'], ['dataiq', 'DataIQ'], ['vivid', 'Vivid'], ['sos', 'Shows On Sale']].map(([w, n]) => `<button data-act="extOpt" data-which="${w}" data-path="${esc(x.path)}" title="Open this extension's settings in the ${n} browser">${n} settings</button>`).join(' ')} <button data-act="rmExt" data-path="${esc(x.path)}">Remove</button></span></div>`).join('') || '<div class="hint">None added. Add the folder of an unpacked extension (the one with manifest.json). Sift loads it in its own browser windows. Only part of the Chrome extension system works here.</div>'}
    <div class="field"><span>Add your own extension<small>New ones start working in windows opened after you add them</small></span><span class="acct"><button data-act="addExt">Add folder…</button></span></div>
    <h3>About</h3>
    <div class="field"><span>Sift version ${esc(S.runtime.version)}<small>${esc(S.runtime.updateNote || 'Updates itself from GitHub')}</small></span><span class="acct"><button data-act="checkUpdate">Check for updates</button><button data-act="openLog">Open log</button></span></div>
    <h3>Automatic scans</h3>
    <div class="field"><span>Scan on its own<small>Sift keeps running in the tray while this is on</small></span><select data-set="everyHours">${[[0, 'Off'], [3, 'Every 3 hours'], [6, 'Every 6 hours'], [12, 'Every 12 hours'], [24, 'Every day at 7 AM']].map(([v, t]) => `<option value="${v}" ${+s.everyHours === v ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
    ${chk('notify', 'Tell me about new strong picks')}${chk('startWithWindows', 'Start with Windows')}</div>`;
}

/* ---------- drawing everything ---------- */
function visibleList() {
  return cached('list', [ver, ui.tab, ui.site, ui.q, ui.sort, ui.gmin, ui.smin, ui.sdays, ui.showHidden], () => ui.tab === 'picks' ? L.pickList(S, { site: ui.site, q: ui.q, sort: ui.sort, gmin: ui.gmin, smin: ui.smin, sdays: ui.sdays, showHidden: ui.showHidden }) : S.events.filter(e => S.watch[e.id]));
}

function render() {
  if (!S) return;
  const rt = S.runtime, set = S.settings;
  // header
  $('#scan').textContent = rt.active ? 'Stop' : 'Scan';
  $('#scan').classList.toggle('stop', rt.active);
  $('#scan').dataset.act = rt.active ? 'stop' : 'scan';
  $('#scantext').textContent = rt.active ? (rt.text || 'Working…') : rt.text && /^(Checked|Section|Stopped|Done)/.test(rt.text) ? rt.text : S.lastScan ? `Last scan ${ago(S.lastScan)}` : 'Press Scan to look for shows';
  $('#bar').classList.toggle('on', rt.active);
  $('#barfill').style.width = (rt.pct || 0) + '%';
  // banner
  const need = [];
  if (rt.accounts.dataiq === 'out') need.push('dataiq');
  if (rt.accounts.tm === 'out') need.push('tm');
  const b = $('#banner');
  b.className = rt.error && !need.length ? 'err' : '';
  setHtml(b, need.length
    ? need.map(k => `<span>${k === 'dataiq' ? 'DataIQ' : 'TicketMetric'} needs you to sign in.</span><button data-act="signin" data-which="${k}">Sign in</button>`).join(' ')
    : rt.error ? esc(rt.error) : '');
  // tabs and filters
  document.querySelectorAll('#tabs [data-tab]').forEach(t => t.classList.toggle('on', t.dataset.tab === ui.tab));
  $('#filters').hidden = ui.tab === 'saved';
  $('#getinbox').hidden = ui.tab !== 'picks'; $('#soldbox').hidden = ui.tab !== 'picks';
  $('#countrybox').hidden = ui.tab !== 'picks'; $('#hidbox').hidden = ui.tab !== 'picks'; $('#showhid').checked = ui.showHidden; $('#country').value = S.settings.naOnly === false ? 'all' : 'na';
  $('#tally').hidden = ui.tab !== 'picks';
  if (ui.tab === 'picks') { const t = cached('tally', [ver], () => L.pickStats(S)); const o = [[t.slow, `sold under ${set.min7} in 7 days`], [t.soon, `less than ${set.minDays} days away`], [t.parking, 'parking passes'], [t.abroad, 'outside the US and Canada'], [t.hidden, 'hidden by you'],].filter(x => x[0]);
    setHtml($('#tally'), `DataIQ has ${num(t.total)} shows. ${num(t.shown)} match your settings. Left out: ${o.map(x => num(x[0]) + ' ' + x[1]).join(', ') || 'none'}.`); }
  const sorts = ui.tab === 'all' ? [['day', 'Show date'], ['s7', 'Sold in 7 days'], ['total', 'Total sold'], ['getin', 'Get-in, lowest first'], ['capLow', 'Capacity, smallest first'], ['capHigh', 'Capacity, largest first'], ['name', 'Name A to Z']] : ui.tab === 'soon' ? [['hour', 'By hour'], ['score', 'Best plays first']] : [['score', 'Best first'], ['s7', 'Sold in 7 days'], ['s0', 'Sold today'], ['atp', 'Average sold price'], ['getin', 'Get-in, lowest first'], ['capLow', 'Capacity, smallest first'], ['capHigh', 'Capacity, largest first'], ['day', 'Show date']];
  if (!sorts.some(x => x[0] === ui.sort)) ui.sort = sorts[0][0];
  setHtml($('#sort'), sorts.map(([v, t]) => `<option value="${v}" ${ui.sort === v ? 'selected' : ''}>${t}</option>`).join(''));
  // sites
  const base = ui.tab === 'all' ? allList() : ui.tab === 'soon' ? onsaleRows() : cached('base', [ver, ui.q, ui.gmin, ui.smin, ui.sdays, ui.showHidden], () => L.pickList(S, { site: 'All', q: ui.q, gmin: ui.gmin, smin: ui.smin, sdays: ui.sdays, showHidden: ui.showHidden }));
  const count = cached('count', [ver, ui.tab, ui.q, ui.gmin, ui.smin, ui.sdays, ui.showHidden], () => { const c = {}; for (const e of base) { const k = ui.tab === 'soon' ? e.site : L.catOf(e); c[k] = (c[k] || 0) + 1; } return c; });
  setHtml($('#sites'), ['All', ...L.SITES].filter(s => s === 'All' || count[s] || ui.site === s).map(s => `<button data-site="${s}" class="${ui.site === s ? 'on' : ''}">${s}<small>${s === 'All' ? num(base.length) : num(count[s] || 0)}</small></button>`).join(''));
  // list
  const main = $('#list'), keep = main.scrollTop;
  if (ui.tab !== 'picks' || (!S.lastScan && !S.events.length)) main.__cards = null;
  const more = n => n > ui.limit ? `<div class="empty"><button data-act="more">Show more (${num(n - ui.limit)} left)</button></div>` : '';
  if (!S.lastScan && !S.events.length) {
    const ok = k => rt.accounts[k] === 'ok' ? '✓ ' : '';
    setHtml(main, `<div class="welcome"><h2>Welcome to Sift</h2><p class="hint">Sift looks through every upcoming show for ones that are selling on resale but that most resellers haven't noticed.</p><ol>
      <li>${ok('dataiq')}Sign in to DataIQ <button data-act="signin" data-which="dataiq">Sign in</button></li>
      <li>${ok('tm')}Sign in to TicketMetric <button data-act="signin" data-which="tm">Sign in</button></li>
      <li>Press <b>Scan</b> at the top. The first scan takes a few minutes.</li></ol></div>`);
  } else if (ui.tab === 'all') {
    main.__cards = null;
    const all = allList(), list = ui.site === 'All' ? all : all.filter(r => L.catOf(r) === ui.site);
    setHtml(main, `<div class="hint" style="margin:4px 2px 10px">${num(S.events.length)} shows from DataIQ and ${num((S.tmOnly || []).length)} more only on TicketMetric. ${num(list.length)} shown with your search and site filter. Settings like minimum sold do not apply here.</div>` + allRows(list.slice(0, ui.limit * 3)) + (list.length > ui.limit * 3 ? `<div class="empty"><button data-act="more">Show more (${num(list.length - ui.limit * 3)} left)</button></div>` : ''));
  } else if (ui.tab === 'soon') {
    const list = soonList();
    const o = S.onsale || {}; const head = `<div class="hint" style="margin:4px 2px 10px">${num(soonList().length)} presales and public on-sales going live today in the US and Canada, by the hour from Shows On Sale. Scored on the artist's past resale in your data plus venue size${o.at ? '. Pulled ' + esc(new Date(o.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })) + ', once a day at 7 AM' : ''}. <button data-act="refreshOnsale" class="mini">Refresh</button></div>`;
    setHtml(main, head + (list.length ? soonGroups(list.slice(0, ui.limit * 2)).map(([t, items]) => `<div class="group">${t}</div>${items.map(soonCard).join('')}`).join('') : (rt.accounts.sos === 'ok' ? '<div class="empty">No US or Canada presales or on-sales found for today yet (Sift pulls the list at 7 AM).</div>' : '<div class="empty">Sign in to Shows On Sale to see today\'s on-sales. <button data-act="signin" data-which="sos">Sign in</button></div>')));
  } else if (ui.tab === 'saved') {
    const saved = S.events.filter(e => S.watch[e.id]);
    const hid = [...Object.entries(S.hiddenArtists).map(([k, v]) => ['artist', k, v]), ...Object.entries(S.hiddenShows).map(([k, v]) => ['show', k, v])];
    setHtml(main, `<div class="group">Saved shows</div>${saved.length ? saved.map(pickCard).join('') : '<div class="empty">Press ☆ Save on a show to keep it here.</div>'}
      <div class="group">Hidden</div>${hid.length ? `<div class="card" style="display:block"><table>${hid.map(([t, k, v]) => `<tr><td>${t}</td><td>${esc(v)}</td><td><button data-act="unhide" data-type="${t}" data-key="${esc(k)}">Show again</button></td></tr>`).join('')}</table></div>` : '<div class="hint">Nothing hidden.</div>'}`);
  } else {
    const list = visibleList();
    if (list.length) setCards(main, list.slice(0, ui.limit).map(e => ({ id: e.id, html: pickCard(e) })), more(list.length));
    else { main.__cards = null; setHtml(main, '<div class="empty">No shows match these filters.</div>'); }
  }
  main.scrollTop = keep;
  // drawer, settings, footer
  const md = $('#modal');
  md.hidden = !ui.settings;
  if (ui.settings && !md.contains(document.activeElement)) md.innerHTML = settingsHtml();
  setHtml($('#foot'), (Object.entries(rt.sources).map(([n, s]) => `<span><i class="dot ${s.state}"></i>${esc(n)}: ${esc(s.note)}</span>`).join('')) +
    (rt.update ? `<span><i class="dot ok"></i>Updating to version ${esc(rt.update)}…</span>` : '') +
    (S.lastScan ? `<span>Last scan ${esc(new Date(S.lastScan).toLocaleString())}</span>` : ''));
}

/* ---------- events ---------- */
function csvText() {
  const list = ui.tab === 'all' ? allList() : ui.tab === 'soon' ? soonList() : visibleList();
  const cols = ui.tab === 'all' ? ['name', 'venue', 'city', 'day', 'from', 'site', 'url', 's0', 's3', 's7', 's30', 'total', 'listed', 'atp', 'getin', 'sale'] : ui.tab === 'soon' ? ['score', 'name', 'venue', 'city', 'day', 'market', 'sale', 'maxPrice', 'url'] : ['score', 'name', 'venue', 'city', 'state', 'day', 'site', 'radar', 's0', 's3', 's7', 's14', 's30', 'total', 'listed', 'getin', 'atp', 'url'];
  const cell = v => { let s = String(v ?? ''); if (/^[=+\-@]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
  return [cols.join(','), ...list.map(e => cols.map(c => cell(e[c])).join(','))].join('\n');
}

document.addEventListener('click', async e => {
  const t = e.target.closest('button,a[data-open]'); if (!t || !S) return;
  if (t.dataset.open) { e.preventDefault(); return call('open', t.dataset.open); }
  if (t.dataset.tab) { ui.tab = t.dataset.tab; if (ui.tab === 'soon') ui.sort = 'hour'; ui.limit = 40; ui.open = null; return render(); }
  if (t.dataset.site) { ui.site = t.dataset.site; ui.limit = 40; return render(); }
  const act = t.dataset.act; if (!act) return;
  const card = t.closest('[data-id]'), up = t.closest('[data-up]');
  const id = card ? card.dataset.id : null;
  const ev = id ? S.events.find(x => x.id === id) : null;
  switch (act) {
    case 'scan': case 'stop': case 'refreshOnsale': return call(act);
    case 'settings': ui.settings = true; $('#modal').innerHTML = settingsHtml(); return render();
    case 'closeSettings': ui.settings = false; return render();
    case 'exportLinks': return call('exportLinks');
    case 'importLinks': return call('importLinks');
    case 'addExt': return call('addExtension');
    case 'extOpt': return call('extOptions', t.dataset.path, t.dataset.which);
    case 'rmExt': return call('removeExtension', t.dataset.path);
    case 'signin': case 'signout': return call(act, t.dataset.which);
    case 'checkUpdate': case 'openLog': return call(act);
    case 'forgetLogin': ui.loginMsg = {}; await call('forgetLogin', t.dataset.which); return render();
    case 'saveLogin': {
      const k = t.dataset.which, u = $('#lu-' + k), p = $('#lp-' + k);
      const r = await call('saveLogin', k, u && u.value, p && p.value);
      if (p) p.value = '';
      ui.loginMsg = r === 'ok' ? {} : { [k]: r };
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
      $('#modal').innerHTML = settingsHtml(); return render();
    }
    case 'saveGeminiKey': { const k = $('#gk'); const r = await call('saveGeminiKey', k && k.value); if (k) k.value = ''; ui.loginMsg = r === 'ok' ? {} : { gemini: r }; if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); $('#modal').innerHTML = settingsHtml(); return render(); }
    case 'forgetGeminiKey': ui.loginMsg = {}; await call('forgetGeminiKey'); $('#modal').innerHTML = settingsHtml(); return render();
    case 'saveAiKey': { const k = $('#ak'); const r = await call('saveAiKey', k && k.value); if (k) k.value = ''; ui.loginMsg = r === 'ok' ? {} : { anthropic: r }; if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); $('#modal').innerHTML = settingsHtml(); return render(); }
    case 'saveTmKey': { const k = $('#tk'); const r = await call('saveTmKey', k && k.value); if (k) k.value = ''; ui.loginMsg = r === 'ok' ? {} : { tmapi: r }; if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); $('#modal').innerHTML = settingsHtml(); return render(); }
    case 'forgetTmKey': ui.loginMsg = {}; await call('forgetTmKey'); $('#modal').innerHTML = settingsHtml(); return render();
    case 'webApply': { const r = await call('webSet', $('#wmode').value, $('#wport').value); ui.webMsg = r === 'ok' ? '' : r; $('#modal').innerHTML = settingsHtml(); return render(); }
    case 'saveHost': { const a = $('#hu'), k = $('#hp'); const r = await call('saveLogin', 'host', a && a.value, k && k.value); if (k) k.value = ''; ui.loginMsg = r === 'ok' ? {} : { host: r }; if (r === 'ok') call('hostNow'); $('#modal').innerHTML = settingsHtml(); return render(); }
    case 'forgetHost': await call('forgetLogin', 'host'); ui.loginMsg = {}; $('#modal').innerHTML = settingsHtml(); return render();
    case 'hostNow': await call('hostNow'); return;
    case 'webMaster': { const p = $('#wmp'); const r = await call('webMaster', $('#wmu').value, p && p.value); if (p) p.value = ''; ui.webMsg = r === 'ok' ? '' : r; $('#modal').innerHTML = settingsHtml(); return render(); }
    case 'webPublic': { await call('webPublic', t.dataset.on === '1'); $('#modal').innerHTML = settingsHtml(); return render(); }
    case 'copyPublic': return call('copyPublic');
    case 'forgetAiKey': ui.loginMsg = {}; await call('forgetAiKey'); $('#modal').innerHTML = settingsHtml(); return render();
    case 'more': ui.limit += 40; return render();
    case 'clearSales': ui.salesF[id] = {}; return render();
    case 'toggleSales': ui.salesOpen[id] = !salesIsOpen(id); return render();
    case 'csv': return call('saveCsv', csvText());
    case 'watch': S.watch[id] ? delete S.watch[id] : S.watch[id] = true; ver++; render(); return call('watch', id);
    case 'check': case 'pull': case 'find': return call(act, id);
    case 'unhide': delete (t.dataset.type === 'artist' ? S.hiddenArtists : S.hiddenShows)[t.dataset.key]; ver++; render(); return call('unhide', t.dataset.type, t.dataset.key);
    case 'hideShow':
      if (up) { const u = onsaleRows().find(x => upId(x) === up.dataset.up); if (!u) return; const lab = `${u.name} · ${u.venue} · ${u.day}`; S.hiddenShows[up.dataset.up] = lab; ver++; render(); return call('hideShow', up.dataset.up, lab); }
      if (!ev) return;
      { const lab = `${ev.name} · ${ev.venue} · ${ev.day}`; S.hiddenShows[ev.id] = lab; ver++; render(); return call('hideShow', ev.id, lab); }
    case 'wrongUrl': {
      if (!ev) return;
      ev.url = ''; ev.urlFallback = false; ev.site = 'Unknown'; ev.siteHow = ''; ev.tmBad = true; ver++; render(); return call('wrongUrl', ev.id);
    }
    case 'hideArtist': {
      const x = ev || (up && onsaleRows().find(u => upId(u) === up.dataset.up));
      if (!x) return;
      S.hiddenArtists[L.artistKey(x.name)] = x.name; ver++; render(); return call('hideArtist', L.artistKey(x.name), x.name);
    }
  }
});
document.addEventListener('input', e => {
  const t = e.target;
  if (!t.hasAttribute || !t.hasAttribute('data-sf') || t.tagName !== 'INPUT') return;
  const card = t.closest('[data-id]'), id = card.dataset.id, d = S.details[id] || {}, all = d.sales || [];
  ui.salesF[id] = { ...(ui.salesF[id] || {}), [t.dataset.sf]: t.value };
  const b = salesBody(all, ui.salesF[id]), box = t.closest('.salesbox');
  box.querySelector('tbody').innerHTML = b.html; box.querySelector('[data-sc]').textContent = salesCount(b.rows, all, d);
  const f = ui.salesF[id], has = f.section || f.row || f.qty, row = box.querySelector('.sbfilter'), btn = row.querySelector('[data-act=clearSales]');
  if (has && !btn) row.insertAdjacentHTML('beforeend', '<button data-act="clearSales" class="mini">Clear</button>'); else if (!has && btn) btn.remove();
});
document.addEventListener('change', e => {
  const t = e.target;
  if (t.dataset.set) { const v = t.type === 'checkbox' ? t.checked : t.value; S.settings[t.dataset.set] = t.type === 'checkbox' ? v : Math.max(0, Number(v) || 0); ver++; render(); return call('setSetting', t.dataset.set, v); }
  if (t.dataset.list) { S.settings.lists[t.dataset.list] = t.checked; ver++; render(); return call('setList', t.dataset.list, t.checked); }
  if (t.hasAttribute('data-sf') && t.tagName === 'SELECT') { const id = t.closest('[data-id]').dataset.id; ui.salesF[id] = { ...(ui.salesF[id] || {}), [t.dataset.sf]: t.value }; return render(); }
  if (t.id === 'sort') { ui.sort = t.value; render(); }
});
let qTimer = null;
const gin = () => { ui.gmin = Math.max(0, Number($('#gmin').value) || 0); ui.smin = Math.max(0, Number($('#smin').value) || 0); ui.sdays = $('#sdays').value; ui.limit = 40; clearTimeout(qTimer); qTimer = setTimeout(render, 200); };
$('#showhid').addEventListener('change', e => { ui.showHidden = e.target.checked; ui.limit = 40; ver++; render(); });
$('#country').addEventListener('change', e => { S.settings.naOnly = e.target.value === 'na'; ver++; ui.limit = 40; render(); call('setSetting', 'naOnly', S.settings.naOnly); });
$('#gmin').addEventListener('input', gin); $('#smin').addEventListener('input', gin); $('#sdays').addEventListener('change', gin);
$('#q').addEventListener('input', e => { ui.q = e.target.value; ui.limit = 40; clearTimeout(qTimer); qTimer = setTimeout(render, 140); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') { if (ui.settings) ui.settings = false; else ui.open = null; render(); } });
$('#modal').addEventListener('click', e => { if (e.target.id === 'modal') { ui.settings = false; render(); } });

window.sift.on('state', s => { S = s; ver++; softRender(); });
window.sift.on('rt', r => { if (S) { S.runtime = r; softRender(); } });
window.sift.state().then(s => { S = s; ver++; render(); });
window.sift.call('logos').then(m => { if (m) { LOGOS = m; ver++; render(); } }).catch(() => {});
setInterval(() => { if (S && !S.runtime.active) softRender(); }, 60e3);
$('#list').addEventListener('scroll', () => { lastScroll = Date.now(); }, { passive: true });

// Tell the app which cards are on screen so it sends their individual sales (everything else stays out of the window).
let lastWant = '', wantTimer = null;
function reportWant() {
  const ids = [...document.querySelectorAll('#list [data-id]')].map(x => x.dataset.id).slice(0, 200), k = ids.join('|');
  if (k !== lastWant) { lastWant = k; call('want', ids); }
}
try { const lst = document.querySelector('#list'); if (lst) new MutationObserver(() => { clearTimeout(wantTimer); wantTimer = setTimeout(reportWant, 120); }).observe(lst, { childList: true, subtree: true }); } catch (e) { /* ignore */ }
