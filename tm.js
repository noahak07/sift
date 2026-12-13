'use strict';
// TicketMetric: one function for every job, so the shared page helpers travel with it.
async function ticketmetric(job) {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const say = t => { console.log('@@' + t); };
  const stopped = () => window.__siftStop === true;
  const text = el => (el ? (el.innerText ?? el.textContent ?? '') : '').trim();
  const flat = el => text(el).replace(/\s+/g, ' ');
  const all = (sel, root = document) => [...root.querySelectorAll(sel)];
  const waitFor = async (fn, ms = 20000) => { const end = Date.now() + ms; for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) return null; await sleep(250); } };
  const press = el => {
    const o = { bubbles: true, cancelable: true, button: 0 };
    el.dispatchEvent(new PointerEvent('pointerdown', { ...o, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mousedown', o));
    el.dispatchEvent(new PointerEvent('pointerup', { ...o, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mouseup', o));
    el.click();
  };
  const type = (input, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  // Typing alone may not search on this page, so press Enter the way a person would.
  const enter = input => { input.focus(); for (const t of ['keydown', 'keypress', 'keyup']) input.dispatchEvent(new KeyboardEvent(t, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true })); };
  const signedOut = () => /\/authentication\//.test(location.pathname) || /your session has expired/i.test(document.body.innerText || document.body.textContent);

  // A table as {head, rows}, found by words that its header must contain.
  const tables = () => all('table, [role="table"], [role="grid"]');
  const readTable = tb => {
    let rows = all('tr, [role="row"]', tb);
    const cellsOf = r => all(':scope > th, :scope > td, :scope > [role="cell"], :scope > [role="gridcell"], :scope > [role="columnheader"]', r);
    rows = rows.map(r => ({ el: r, cells: cellsOf(r).length ? cellsOf(r) : [...r.children] }));
    const head = rows.length ? rows[0].cells.map(c => flat(c).toLowerCase()) : [];
    return { head, rows: rows.slice(1) };
  };
  const findTable = (...words) => tables().find(tb => { const h = readTable(tb).head.join('|'); return words.every(w => h.includes(w)); });
  const col = (head, ...words) => head.findIndex(h => words.every(w => h.includes(w)));

  const eventsTable = () => findTable('venue', 'sold');
  // What a link or button is called, even when it is only an icon.
  const nameOf = e => e.getAttribute('aria-label') || e.title || flat(e) || e.querySelector('img[alt]')?.alt || e.querySelector('svg title')?.textContent || '';
  const seenTables = () => ' (headings seen: ' + (tables().map(t => readTable(t).head.slice(0, 5).join(', ')).join(' / ') || 'none') + ')';
  const showing = () => { const m = (document.body.innerText || document.body.textContent).match(/Showing\s+([\d,]+)\s*-\s*([\d,]+)\s+of\s+([\d,]+)/g); return m ? m[m.length - 1] : ''; };
  const showingTotal = () => Number((showing().match(/of\s+([\d,]+)/) || [])[1]?.replace(/,/g, '') || 0);
  const nextPage = () => all('a, button').filter(e => /go to next page/i.test(nameOf(e))).pop();
  const optionByText = t => all('[role="option"], [role="menuitem"], [role="menuitemcheckbox"]').find(o => flat(o).toLowerCase() === t.toLowerCase());

  async function rows100() {
    const label = all('*').filter(e => !e.children.length && flat(e) === 'Rows per page').pop();
    let box = label;
    for (let i = 0; i < 3 && box && !box.querySelector('[role="combobox"]'); i++) box = box.parentElement;
    const combo = box?.querySelector('[role="combobox"]');
    if (!combo || flat(combo) === '100') return;
    press(combo);
    const opt = await waitFor(() => optionByText('100'), 4000);
    if (opt) { press(opt); await sleep(2500); }
  }

  await sleep(1500);
  if (signedOut()) return { error: 'signin' };

  if (job.kind === 'upcoming') {
    const table = await waitFor(() => { const tb = findTable('event', 'venue'); return tb && readTable(tb).rows.length > 1 ? tb : null; }, 45000);
    if (signedOut()) return { error: 'signin' };
    if (!table) return { error: 'Could not find the Upcoming Sales table' + seenTables() };
    await rows100();
    const found = [], seen = new Set();
    for (let page = 1; page <= job.maxPages && !stopped(); page++) {
      const tb = findTable('event', 'venue');
      const { head, rows } = readTable(tb);
      const iE = col(head, 'event'), iD = col(head, 'date'), iV = col(head, 'venue'), iC = col(head, 'capacity'), iS = col(head, 'sale');
      for (const r of rows) {
        const lines = c => c ? text(c).split('\n').map(x => x.replace(/‎/g, '').trim()).filter(Boolean) : [];
        const ev = lines(r.cells[iE]);
        if (ev.length < 2) continue;
        const marketAt = ev.findIndex(x => /^(axs|ticketmaster|ticketweb|seatgeek|dice|admit ?one|etix|eventim|front ?gate|see tickets|prekindle|tixr)/i.test(x));
        const venue = lines(r.cells[iV]);
        const link = all('a[href^="http"]', r.el).map(a => a.href).find(h => !/ticketmetric/.test(h));
        const money = (flat(r.el).match(/\$[\d,]+(\.\d+)?/g) || []).map(x => Number(x.replace(/[$,]/g, ''))).filter(x => x > 0);
        found.push({
          market: marketAt >= 0 ? ev[marketAt].split('•')[0].trim() : '',
          name: ev[ev.length - 1].replace(/^[\u{1F1E6}-\u{1F1FF}]+\s*/u, ''),
          date: lines(r.cells[iD]).join(' '),
          venue: venue[0] || '', city: venue[1] || '',
          cap: Number((lines(r.cells[iC])[0] || '').replace(/,/g, '')) || null,
          sale: lines(r.cells[iS]).join(' '),
          maxPrice: money.length ? Math.max(...money) : null,
          url: link || ''
        });
      }
      say(`upcoming sales page ${page}`);
      const sig = flat(rows[0]?.el) + showing();
      if (seen.has(sig)) break;
      seen.add(sig);
      const next = nextPage();
      const total = showingTotal(), end = Number((showing().match(/-\s*([\d,]+)/) || [])[1]?.replace(/,/g, '') || 0);
      if (!next || (total && end >= total)) break;
      press(next);
      await waitFor(() => { const t2 = findTable('event', 'venue'); return t2 && flat(readTable(t2).rows[0]?.el) + showing() !== sig; }, 12000);
      await sleep(700);
    }
    return { rows: found };
  }

  // Everything below works on the SalesTIQ page.
  const table = await waitFor(() => { const tb = eventsTable(); return tb && readTable(tb).rows.length ? tb : null; }, 45000);
  if (signedOut()) return { error: 'signin' };
  if (!table) return { error: 'Could not find the SalesTIQ table' + seenTables() };

  if (job.kind === 'marketList') {
    const before = showingTotal();
    const funnel = all('button').find(b => /^filters$/i.test(nameOf(b)));
    if (!funnel) return { error: 'Could not find the Filters button' };
    press(funnel);
    const label = await waitFor(() => all('label').find(l => flat(l) === 'Primary Marketplace'), 6000);
    let box = label;
    for (let i = 0; i < 3 && box && !box.querySelector('[role="combobox"]'); i++) box = box.parentElement;
    const combo = box?.querySelector('[role="combobox"]');
    if (!combo) return { error: 'Could not find the Primary Marketplace filter' };
    press(combo);
    const none = await waitFor(() => optionByText('Unselect All'), 5000);
    if (none) { press(none); await sleep(600); }
    const opt = await waitFor(() => optionByText(job.market), 5000);
    if (!opt) return { error: 'No such marketplace: ' + job.market };
    press(opt); await sleep(500);
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await sleep(400);
    const apply = all('button').find(b => flat(b) === 'Apply');
    if (apply) press(apply);
    await waitFor(() => showingTotal() !== before, 15000);
    if (before && showingTotal() === before) return { error: 'The ' + job.market + ' filter did not apply' };
    await rows100();
    const out = [];
    let sig = '';
    for (let page = 1; page <= job.maxPages && !stopped(); page++) {
      const { head, rows } = readTable(eventsTable());
      const iN = col(head, 'name'), iV = col(head, 'venue'), iC = col(head, 'city'), iD = col(head, 'date');
      for (const r of rows) if (r.cells[iN] && flat(r.cells[iN])) out.push({ name: flat(r.cells[iN]), venue: flat(r.cells[iV]), city: flat(r.cells[iC]), date: flat(r.cells[iD]) });
      say(`${job.market} list page ${page} (${out.length} shows)`);
      const total = showingTotal();
      const next = nextPage();
      if (!next || out.length >= total) break;
      sig = flat(rows[0]?.el) + showing();
      press(next);
      const moved = await waitFor(() => flat(readTable(eventsTable()).rows[0]?.el) + showing() !== sig, 12000);
      if (!moved) break;
      await sleep(600);
    }
    return { rows: out, total: showingTotal() };
  }

  if (job.kind === 'sales') {
    // job.events: [{key, name, venue, city, day}] ; each is searched, selected and read.
    const results = {};
    const dayOf = s => { const m = String(s).match(/(\d{2})\/(\d{2})\/(\d{2})/); return m ? `20${m[3]}-${m[1]}-${m[2]}` : ''; };
    const norm = s => String(s).toLowerCase().replace(/theatre/g, 'theater').replace(/[^a-z0-9]+/g, ' ').trim();
    const share = (a, b) => { const A = new Set(norm(a).split(' ')), B = new Set(norm(b).split(' ')); let n = 0; for (const t of A) if (B.has(t)) n++; return n / Math.max(1, Math.min(A.size, B.size)); };
    const search = await waitFor(() => all('input').find(i => /url or name/i.test(i.placeholder || '')), 8000);
    if (!search) return { error: 'Could not find the TicketMetric search box' };
    const salesTable = () => findTable('section', 'price', 'qty');
    for (let n = 0; n < job.events.length && !stopped(); n++) {
      const ev = job.events[n];
      say(`sales for ${ev.name} (${n + 1} of ${job.events.length})`);
      // TicketMetric's search is picky, so if the full name finds nothing, search again with vaguer words ("An Evening with Patti Smith" -> "Patti Smith" -> "Patti").
      const full = ev.name.split(/:| - /)[0].trim();
      const STOP = new Set('a an the with and of at in on for to by from live tour presents present featuring feat ft evening night show concert experience world special vs tribute celebrating'.split(' '));
      const words = norm(full).split(' ').filter(Boolean), core = words.filter(w => !STOP.has(w) && w.length > 1);
      const tries = []; const add = t => { t = String(t || '').trim(); if (t && !tries.some(x => x.toLowerCase() === t.toLowerCase())) tries.push(t); };
      add(full); add((core.length ? core : words).join(' '));
      [...core].map((w, i) => ({ w, i })).filter(x => x.w.length >= 3).sort((p, q) => q.w.length - p.w.length || p.i - q.i).slice(0, 1).forEach(x => add(x.w));
      const findRow = () => {
        const tb = eventsTable(); if (!tb) return null;
        const { head, rows } = readTable(tb);
        const iV = col(head, 'venue'), iD = col(head, 'date'), iC = col(head, 'city');
        const iN = col(head, 'name');
        return rows.find(r => r.cells[iD] && dayOf(flat(r.cells[iD])) === ev.day && (iN < 0 || share(flat(r.cells[iN]), ev.name) >= 0.5) && (share(flat(r.cells[iV]), ev.venue) >= 0.5 || norm(flat(r.cells[iC])) === norm(ev.city)));
      };
      let row = null;
      for (let t = 0; t < tries.length && !row && !stopped(); t++) {
        if (t) say(`sales for ${ev.name}: trying "${tries[t]}"`);
        type(search, ''); await sleep(500); type(search, tries[t]); enter(search);
        row = await waitFor(findRow, t === 0 ? 9000 : 3000);
      }
      if (!row) { results[ev.key] = { sales: [], note: 'not found on TicketMetric', seen: eventsTable() ? readTable(eventsTable()).rows.length + ' rows listed' : 'no table' }; continue; }
      await sleep(800);
      row = findRow() || row;
      const oldPanel = flat(salesTable());
      const viewLinks = () => all('a[href^="http"]').filter(a => /^view on /i.test(nameOf(a)));
      const linkSig = () => viewLinks().map(a => a.href).join('|');
      const oldLinks = linkSig();
      press(row.cells[0] || row.el);
      let panel = null;
      if (job.salePages > 0) panel = await waitFor(() => { const t = salesTable(); return t && readTable(t).rows.length && flat(t) !== oldPanel ? t : null; }, 10000) || salesTable();
      await waitFor(() => { const s = linkSig(); return s && s !== oldLinks; }, job.salePages > 0 ? 4000 : 9000);
      // Choose the primary ticket seller from the "View on ..." links. Resale sites are never the answer.
      const RESALE = /stubhub|seatgeek|vivid|tickpick|gametime|viagogo|ticketnetwork|ticketsmarter|ticketliquidator|flashseats|razorgator|ticketcity|tickets-center|ticketsearch|ticketsnow/i;
      const PRIMARY = [[/axs\.com/i, 'AXS'], [/dice\.fm/i, 'Dice'], [/admitone/i, 'AdmitOne'], [/etix\.com/i, 'Etix'], [/eventim\.(us|com)/i, 'Eventim'], [/ticketweb/i, 'TicketWeb'], [/seetickets|see\.tickets/i, 'See Tickets'], [/tixr\.com/i, 'Tixr'], [/eventbrite/i, 'Eventbrite'], [/universe\.com/i, 'Universe'], [/(ticketmaster|livenation)\.com/i, 'Ticketmaster']];
      const cands = viewLinks().filter(a => !RESALE.test(a.href) && !RESALE.test(nameOf(a)));
      let link = null, label = '';
      for (const [re, name] of PRIMARY) { const hit = cands.find(a => re.test(a.href)); if (hit) { link = hit; label = name; break; } }
      if (!link && cands.length) { link = cands[0]; label = nameOf(link).replace(/^view on /i, ''); }
      const sg = viewLinks().find(a => /seatgeek/i.test(a.href));
      const seenLinks = viewLinks().map(a => nameOf(a).replace(/^view on /i, '')).join(',');
      const sales = [], seen = new Set();
      let totalRows = 0;
      if (panel) {
        let wrap = panel;
        for (let i = 0; i < 6 && wrap.parentElement && !/Total Qty Sold/i.test(flat(wrap)); i++) wrap = wrap.parentElement;
        const total = () => Number((flat(wrap).match(/Showing \d+\s*-\s*\d+ of ([\d,]+)/) || [])[1]?.replace(/,/g, '') || 0);
        totalRows = total();
        for (let page = 1; page <= job.salePages && !stopped(); page++) {
          const { head, rows } = readTable(salesTable());
          const i = k => col(head, k);
          const sig = rows.map(r => flat(r.el)).join('/');
          if (seen.has(sig)) break;
          seen.add(sig);
          for (const r of rows) {
            const c = k => flat(r.cells[i(k)]);
            const price = Number(c('price').replace(/[$,]/g, ''));
            if (price > 0) sales.push({ date: c('date'), section: c('section'), row: c('row'), seat: c('seat'), price, qty: Number(c('qty')) || 1 });
          }
          const next = all('button, a', wrap).find(b => /^next page$/i.test(nameOf(b)));
          if (!next || next.disabled) break;
          press(next);
          const moved = await waitFor(() => readTable(salesTable()).rows.map(r => flat(r.el)).join('/') !== sig, 6000);
          if (!moved) break;
        }
      }
      results[ev.key] = { sales, totalRows, url: link?.href || '', market: label, seatgeek: sg?.href || '', note: link ? '' : (seenLinks ? 'only resale links' : 'no View-on links'), seen: seenLinks };
    }
    type(search, '');
    return { results };
  }
  return { error: 'Unknown job' };
}


module.exports = { ticketmetric };
