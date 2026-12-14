// Pure logic: matching, scoring, section analysis. Runs in the add-on page and in Node tests.
(function (root) {
'use strict';

const SITES = ['Ticketmaster', 'AXS', 'SeatGeek', 'Dice', 'AdmitOne', 'TicketWeb', 'Etix', 'Eventim', 'See Tickets', 'Tixr', 'Eventbrite', 'Universe', 'Other', 'Unknown'];

// AXS venues seen on TicketMetric's AXS lists. Used only as a "likely" guess; the list grows with each run.
const SEED_AXS = [
  'red rocks|morrison', 't mobile arena|las vegas', 'pechanga arena|san diego', 'kfc yum center|louisville',
  'showbox sodo|seattle', 'union transfer|philadelphia', 'ogden theater|denver', 'truman|kansas city',
  'webster hall|new york', 'newport music hall|columbus', 'royal oak music theater|royal oak', 'mvp arena|albany',
  'save mart center|fresno', 'terminal 5|new york', 'fonda theater|los angeles', 'jannus live|saint petersburg',
  'moody theater|austin', 'rams head|annapolis', 'petersen|pittsburgh', 'jacobs pavilion|cleveland',
  'stage ae|pittsburgh', 'kemba live|columbus', 'agora|cleveland', 'brooklyn steel|brooklyn',
  'yaamava|highland', 'parx|bensalem', 'first avenue|minneapolis'
];

function norm(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ').replace(/['’`.]/g, '').replace(/[^a-z0-9]+/g, ' ')
    .replace(/\bamphitheatre\b|\bampitheater\b|\bampitheatre\b/g, 'amphitheater')
    .replace(/\btheatre\b/g, 'theater').replace(/\bcentre\b|\bctr\b/g, 'center')
    .replace(/\bst\b/g, 'saint').trim();
}
// "Treaty Oak Revival: Best Behavior World Tour" and "Treaty Oak Revival" are one artist.
function artistKey(name) {
  const base = String(name || '').replace(/\([^)]*\)/g, ' ').split(/\s[-–—]\s|:\s/)[0];
  return norm(base).replace(/\s+/g, ' ');
}
const STOP = new Set(['the', 'at', 'of', 'and', 'a', 'complex', 'formerly', 'presented', 'by']);
function tokens(s) { return norm(s).split(' ').filter(t => t && !STOP.has(t)); }
function overlap(a, b) {
  const A = new Set(tokens(a)), B = new Set(tokens(b));
  if (!A.size || !B.size) return 0;
  let n = 0; for (const t of A) if (B.has(t)) n++;
  return n / Math.min(A.size, B.size);
}
const isParking = n => /\bparking\b|\bpark\s*(&|and|n)\s*ride\b|\bvehicle\s+(pass|access)\b|\blot\s+pass\b/i.test(n || '');
const isSports = n => /\bvs\.?\s|\b(NFL|NBA|NHL|MLB|MLS|NCAA|WNBA|UFC|WWE|PBR|Playoff|Bowl|Football|Basketball|Hockey|Baseball|Soccer|Rodeo)\b/i.test(n || '');

// Accepts "2027-04-23T20:00", "04/23/27 08:00 PM", "THU, MAR 18 2027 / 6:30 PM".
function dayOf(s) {
  s = String(s || '').replace(/\s+/g, ' ');
  let m = s.match(/(\d{4})-(\d{2})-(\d{2})/); if (m) return m[1] + '-' + m[2] + '-' + m[3];
  m = s.match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (m) return (m[3].length === 2 ? '20' + m[3] : m[3]) + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0');
  m = s.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* (\d{1,2}),? (\d{4})/i);
  if (m) {
    const mo = 'janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(m[1].toLowerCase()) / 3 + 1;
    return m[3] + '-' + String(mo).padStart(2, '0') + '-' + m[2].padStart(2, '0');
  }
  return '';
}

// The site a ticket page really belongs to, read from its address (TicketWeb pages are not Ticketmaster pages, even though one company owns both).
const HOSTS = [[/axs\.com/i, 'AXS'], [/dice\.fm/i, 'Dice'], [/ticketweb\.com/i, 'TicketWeb'], [/etix\.com/i, 'Etix'], [/eventim\./i, 'Eventim'], [/seetickets|see\.tickets/i, 'See Tickets'], [/tixr\.com/i, 'Tixr'], [/eventbrite\./i, 'Eventbrite'], [/universe\.com/i, 'Universe'], [/admitone/i, 'AdmitOne'], [/seatgeek\.com/i, 'SeatGeek'], [/(ticketmaster|livenation)\./i, 'Ticketmaster']];
function siteFromUrl(u) { let h = ''; try { h = new URL(u).hostname; } catch { return ''; } for (const [re, n] of HOSTS) if (re.test(h)) return n; return ''; }
function siteName(s) {
  const t = String(s || '').toLowerCase();
  if (/axs/.test(t)) return 'AXS';
  if (/ticketmaster|livenation|live nation/.test(t)) return 'Ticketmaster';
  if (/seatgeek/.test(t)) return 'SeatGeek';
  if (/\bdice\b/.test(t)) return 'Dice';
  if (/admit ?one/.test(t)) return 'AdmitOne';
  if (/eventim/.test(t)) return 'Eventim';
  if (/ticketweb/.test(t)) return 'TicketWeb';
  if (/etix/.test(t)) return 'Etix';
  if (/see ?tickets/.test(t)) return 'See Tickets';
  if (/tixr/.test(t)) return 'Tixr';
  if (/eventbrite/.test(t)) return 'Eventbrite';
  if (/universe/.test(t)) return 'Universe';
  return t ? 'Other' : 'Unknown';
}

function sameEvent(a, b) {
  if (!a.day || a.day !== b.day) return false;
  const venue = overlap(a.venue, b.venue) >= 0.6 || (a.city && b.city && norm(a.city) === norm(b.city.split(',')[0]) && overlap(a.venue, b.venue) >= 0.34);
  if (!venue) return false;
  return artistKey(a.name) === artistKey(b.name) || overlap(a.name, b.name) >= 0.6;
}

function venueKey(venue, city) { return norm(venue) + '|' + norm(String(city || '').split(',')[0]); }

function venueSiteGuess(e, venueSites) {
  const v = norm(e.venue), c = norm(e.city);
  for (const key in venueSites) {
    const [kv, kc] = key.split('|');
    if (kc !== c) continue;
    if (kv === v || (kv.length > 5 && (v.includes(kv) || kv.includes(v)))) return venueSites[key];
  }
  return null;
}

// events: DataIQ rows as objects. known: confirmed {name,venue,city,day,site,url,sale} from TicketMetric.
function tagSites(events, known, venueSites) {
  const byDay = new Map();
  for (const k of known) { if (!byDay.has(k.day)) byDay.set(k.day, []); byDay.get(k.day).push(k); }
  for (const e of events) {
    // Never guess a Ticketmaster page for a show that may be sold elsewhere (AXS and others): a link is only kept once it is confirmed.
    if (e.urlFallback || /ticketmaster\.com\/event\/Z/i.test(e.url || '')) { e.url = ''; e.urlFallback = false; }
    const hit = (byDay.get(e.day) || []).find(k => sameEvent(k, e));
    if (hit) { e.site = hit.site; e.siteHow = hit.how === 'ai' ? 'ai' : 'confirmed'; if (hit.url) { e.url = hit.url; e.urlFallback = false; } e.sale = hit.sale || e.sale; hit.matched = true; continue; }
    if (/^[0-9A-F]{16}$/.test(e.tmId || '') && !e.tmBad) { e.site = 'Ticketmaster'; e.siteHow = 'id'; e.url = 'https://www.ticketmaster.com/event/' + e.tmId; e.urlFallback = false; continue; }
    // Other Ticketmaster-system ids (like Z7r9jZ1AA7ICk) say nothing about where tickets are sold (often AXS), so no link is guessed from them.
    const z = /^Z[0-9A-Za-z_-]{10,14}$/.test(e.tmId || '');
    const g = venueSiteGuess(e, venueSites);
    if (g) { e.site = g; e.siteHow = 'venue'; continue; }
    if (z) { e.site = 'Ticketmaster'; e.siteHow = 'id'; continue; }
    e.site = 'Unknown'; e.siteHow = '';
  }
  for (const e of events) { if (e.url && !e.urlFallback) { const s = siteFromUrl(e.url); if (s) e.site = s; } }
  return events;
}

// Total resale sales per artist across every date: how well known the act already is to resellers.
function artistStats(events) {
  const m = new Map();
  for (const e of events) {
    const k = artistKey(e.name);
    let a = m.get(k);
    if (!a) m.set(k, a = { total: 0, s7: 0, dates: 0, money: 0, qtyForAtp: 0 });
    a.total += e.total || 0; a.s7 += e.s7 || 0; a.dates += 1;
    if (e.atp && e.total) { a.money += e.atp * e.total; a.qtyForAtp += e.total; }
  }
  for (const a of m.values()) a.atp = a.qtyForAtp ? a.money / a.qtyForAtp : null;
  return m;
}

const clamp = (x, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
const pct = x => Math.round(x * 100) + '%';
const money = x => '$' + Math.round(x).toLocaleString('en-US');

function scoreEvent(e, artist, settings) {
  const big = settings.bigName || 5000;
  const listed = e.listed, s7 = e.s7 || 0, s3 = e.s3 || 0, s0 = e.s0 || 0, s30 = e.s30 || 0;
  const sellThrough = listed != null && s7 + listed > 0 ? s7 / (s7 + listed) : null;
  const demand = sellThrough == null ? clamp(s7 / 40) * 0.8 : clamp(sellThrough / 0.3);
  const accel = s30 >= 6 ? (s3 / 3) / (s30 / 30) : null;
  const recent = clamp(Math.max(s3 / 15, s0 / 6) + (accel > 1.3 ? 0.2 : 0));
  const scarcity = listed == null ? 0.5 : e.cap ? clamp(1 - (listed / e.cap) / 0.12) : clamp(1 - listed / 600);
  const trend = e.chg7 == null ? 0.5 : clamp((e.chg7 + 0.15) / 0.4);
  const price = e.atp ? clamp(e.atp / 150) * 0.5 + trend * 0.5 : 0;
  let score = 100 * (0.4 * demand + 0.2 * recent + 0.2 * scarcity + 0.2 * price);
  const fame = artist ? artist.total : e.total || 0;
  const radar = fame >= big ? 'Big name' : fame >= big / 5 ? 'Some buzz' : 'Under the radar';
  score *= radar === 'Big name' ? 0.7 : radar === 'Some buzz' ? 0.92 : 1;

  const why = [], warn = [];
  if (sellThrough != null) why.push(`${s7} sold in 7 days against ${listed.toLocaleString('en-US')} listed`);
  else why.push(`${s7} sold in 7 days`);
  if (accel > 1.3) why.push('selling faster lately');
  if (e.chg7 > 0.08) why.push(`sold price up ${pct(e.chg7)} this week`);
  if (radar === 'Under the radar') why.push(`quiet act: ${fame.toLocaleString('en-US')} resale sales across all dates`);
  if (e.cap && e.cap <= 5000) why.push(`small room (${e.cap.toLocaleString('en-US')})`);
  if (e.chg7 < -0.15) warn.push(`sold price down ${pct(-e.chg7)} this week`);
  if (e.cap && listed != null && listed / e.cap > 0.12) warn.push('a lot of resale supply');
  if (s3 === 0 && s0 === 0) warn.push('nothing sold in 3 days');
  return { score: Math.round(clamp(score, 0, 100)), sellThrough, radar, fame, why, warn };
}

// Score a show that is about to go on sale, using how the same act resells elsewhere.
function scoreUpcoming(u, artist) {
  if (!artist || !artist.total) return { score: null, why: ['no resale history yet'] };
  const perDate = artist.total / artist.dates;
  const demand = clamp(perDate / 150);
  const recent = clamp(artist.s7 / artist.dates / 40);
  const room = u.cap ? clamp(1 - u.cap / 20000) : 0.4;
  const price = artist.atp ? clamp(artist.atp / 180) : 0;
  const score = Math.round(100 * (0.35 * demand + 0.25 * recent + 0.2 * room + 0.2 * price));
  const why = [`${artist.total.toLocaleString('en-US')} resold across ${artist.dates} other date${artist.dates > 1 ? 's' : ''}`];
  if (artist.atp) why.push(`average resale ${money(artist.atp)}`);
  if (artist.s7) why.push(`${artist.s7.toLocaleString('en-US')} sold in the last 7 days`);
  return { score, why };
}

const SKIP_SECTION = /\(block\)|parking|\bada\b|wheelchair|nontransferable/i;
const median = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };
function zoneRank(z) {
  if (/lower|^100|terrace/i.test(z)) return 0;
  if (/floor|pit|orchestra/i.test(z)) return 1;
  if (/club|loge|premium|suite|lounge/i.test(z)) return 2;
  if (/upper|^[2-5]00|balcony|mezz/i.test(z)) return 4;
  return 3;
}

// viv: {listings:[[section,row,qty,buyerPrice,sellerPrice,zone]], sections:[[name,zone,x,y]]}
function analyzeSections(viv) {
  const secs = new Map();
  // Sellers type the same section in different capitals; use the map's spelling.
  const canon = new Map((viv.sections || []).map(x => [String(x[0]).toLowerCase(), x[0]]));
  for (const [raw, row, qty, aip, p, zone] of viv.listings) {
    if (!raw || SKIP_SECTION.test(raw) || !(p > 0)) continue;
    const sec = canon.get(String(raw).toLowerCase()) || raw;
    let s = secs.get(sec);
    if (!s) secs.set(sec, s = { name: sec, zone: zone || '', listings: 0, tickets: 0, min: Infinity, minBuyer: Infinity, rows: [] });
    s.listings++; s.tickets += qty; s.rows.push([row, qty, p]);
    if (p < s.min) { s.min = p; s.minBuyer = aip; s.minRow = row; }
  }
  const pos = new Map();
  for (const [name, zone, x, y] of viv.sections || []) if (x != null && y != null && !SKIP_SECTION.test(name)) pos.set(name, { zone, x, y });
  const dist = (a, x, y) => Math.hypot(a.x - x, a.y - y);
  const xs = [...pos.values()].map(p => p.x), ys = [...pos.values()].map(p => p.y);
  const xMin = Math.min(...xs), xMax = Math.max(...xs);
  // Arena-shaped maps (long axis left to right, with a floor) are drawn with the stage on the left.
  const arena = xs.length > 12 && (xMax - xMin) > (Math.max(...ys) - Math.min(...ys)) && [...secs.values()].some(s => /floor|pit/i.test(s.zone + s.name));

  for (const s of secs.values()) {
    const here = pos.get(s.name);
    let near = [], mirror = null;
    if (here) {
      const peers = [...pos.entries()].filter(([n, p]) => n !== s.name && p.zone === here.zone);
      near = peers.slice().sort((a, b) => dist(a[1], here.x, here.y) - dist(b[1], here.x, here.y)).slice(0, 3).map(a => a[0]);
      const m = peers.slice().sort((a, b) => dist(a[1], here.x, -here.y) - dist(b[1], here.x, -here.y))[0];
      if (m && dist(m[1], here.x, -here.y) < 60 && Math.abs(here.y) > 10) mirror = m[0];
      s.side = arena && !/floor|pit/i.test(s.zone) && here.x < xMin + 0.22 * (xMax - xMin);
    }
    const group = new Set(near);
    if (mirror) {
      group.add(mirror);
      const mp = pos.get(mirror);
      [...pos.entries()].filter(([n, p]) => n !== mirror && n !== s.name && p.zone === mp.zone)
        .sort((a, b) => dist(a[1], mp.x, mp.y) - dist(b[1], mp.x, mp.y)).slice(0, 2).forEach(a => group.add(a[0]));
    }
    const others = [...group].filter(n => secs.has(n));
    s.mirror = mirror; s.compared = others;
    s.nearby = median(others.map(n => secs.get(n).min));
    s.diff = s.nearby ? (s.min - s.nearby) / s.nearby : null;
    if (others.length < 2) { s.verdict = 'Not enough nearby to judge'; s.trust = false; }
    else if (Math.abs(s.diff) < 0.15) { s.verdict = 'Real: neighbors agree'; s.trust = true; }
    else if (s.listings === 1) { s.verdict = `One listing, ${pct(Math.abs(s.diff))} ${s.diff < 0 ? 'under' : 'over'} neighbors: don't trust it`; s.trust = false; }
    else { s.verdict = `${pct(Math.abs(s.diff))} ${s.diff < 0 ? 'cheaper' : 'pricier'} than neighbors`; s.trust = true; }
  }

  const zones = new Map();
  for (const s of secs.values()) {
    const z = s.zone || 'Other';
    if (!zones.has(z)) zones.set(z, { name: z, sections: [], listings: 0, tickets: 0 });
    const Z = zones.get(z); Z.sections.push(s); Z.listings += s.listings; Z.tickets += s.tickets;
  }
  for (const Z of zones.values()) {
    const main = Z.sections.filter(s => !s.side);
    Z.typical = median((main.length ? main : Z.sections).map(s => s.min));
    Z.low = Math.min(...Z.sections.map(s => s.min));
    Z.sections.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  }
  const list = [...zones.values()].sort((a, b) => zoneRank(a.name) - zoneRank(b.name) || b.typical - a.typical);
  return {
    zones: list,
    listings: list.reduce((n, z) => n + z.listings, 0),
    tickets: list.reduce((n, z) => n + z.tickets, 0)
  };
}

// Section numbers are the common key between Vivid ("Upper Level 236"), DataIQ ("236") and TicketMetric ("236").
function secKey(name) {
  const n = String(name || '').match(/\d+[a-z]?\b/i);
  return n && !/floor|pit/i.test(name) ? n[0].toLowerCase() : norm(name);
}

// What to expect when selling, and the most worth paying on the primary site.
function payUpTo(typical, soldAvg, settings, side) {
  if (typical == null && soldAvg == null) return null;
  let resale = typical == null ? soldAvg : soldAvg == null ? typical : Math.min(typical, soldAvg);
  if (side) resale *= 0.8;
  return { resale, max: resale * (1 - (settings.cushion ?? 10) / 100)  };
}

function summarizeSales(sales) {
  const bySec = new Map();
  for (const s of sales) {
    const k = secKey(s.section);
    if (!bySec.has(k)) bySec.set(k, { prices: [], qty: 0 });
    const b = bySec.get(k); b.qty += s.qty; for (let i = 0; i < Math.min(s.qty, 12); i++) b.prices.push(s.price);
  }
  for (const b of bySec.values()) { b.median = median(b.prices); b.low = Math.min(...b.prices); b.high = Math.max(...b.prices); delete b.prices; }
  return bySec;
}

// The list of shows to show, after every filter. Used by the window and by the scan (to choose what to check closely).
// US states, DC, territories and Canadian provinces. Shows anywhere else (or with no state given) are left out while "US and Canada only" is on.
const NA_CODES = new Set('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY AB BC MB NB NL NS NT NU ON PE QC SK YT'.split(' '));
const inNA = e => NA_CODES.has(String(e.state || '').trim().toUpperCase());
function pickList(S, f) {
  const set = S.settings, from = new Date(Date.now() + set.minDays * 864e5).toISOString().slice(0, 10), q = norm(f.q || '');
  const list = S.events.filter(e => !isParking(e.name) && e.day >= from && (f.showHidden || (!S.hiddenShows[e.id] && !S.hiddenArtists[artistKey(e.name)])) && e.s7 >= set.min7 && (set.naOnly === false || inNA(e)) &&
   
    (!(f.gmin > 0) || (e.getin != null && e.getin >= f.gmin)) && (!(f.smin > 0) || (e[f.sdays || 's7'] || 0) >= f.smin) &&
    (!f.site || f.site === 'All' || catOf(e) === f.site) && (!q || norm(e.name + ' ' + e.venue + ' ' + e.city).includes(q)));
  const k = f.sort || 'score';
  if (k === 'getin') return list.sort((a, b) => (a.getin ?? 1e9) - (b.getin ?? 1e9));
  if (k === 'capLow') return list.sort((a, b) => (a.cap > 0 ? a.cap : 1e12) - (b.cap > 0 ? b.cap : 1e12) || (b.score ?? -1) - (a.score ?? -1));
  if (k === 'capHigh') return list.sort((a, b) => (b.cap > 0 ? b.cap : -1) - (a.cap > 0 ? a.cap : -1) || (b.score ?? -1) - (a.score ?? -1));
  return list.sort(k === 'day' ? (a, b) => a.day.localeCompare(b.day) : (a, b) => (b[k] ?? -1) - (a[k] ?? -1));
}

// Why shows are left out of the list, so the totals add up to everything DataIQ returned.
function pickStats(S) {
  const set = S.settings, from = new Date(Date.now() + set.minDays * 864e5).toISOString().slice(0, 10);
  const r = { total: S.events.length, parking: 0, hidden: 0, abroad: 0, soon: 0, slow: 0, big: 0, sports: 0, shown: 0 };
  for (const e of S.events) {
    if (isParking(e.name)) r.parking++;
    else if (S.hiddenShows[e.id] || S.hiddenArtists[artistKey(e.name)]) r.hidden++;
    else if (set.naOnly !== false && !inNA(e)) r.abroad++;
    else if (e.day < from) r.soon++;
    else if (!(e.s7 >= set.min7)) r.slow++;
    else r.shown++;
  }
  return r;
}

// A search link that lands on the right ticket site for a show whose exact page we do not have yet.
function searchUrl(e) {
  const q = encodeURIComponent(e.name || '');
  switch (e.site) {
    case 'AXS': return 'https://www.axs.com/search?q=' + q;
    case 'Ticketmaster': return 'https://www.ticketmaster.com/search?q=' + q;
    case 'SeatGeek': return 'https://seatgeek.com/search?search=' + q;
    case 'Dice': return 'https://dice.fm/search?q=' + q;
    case 'Eventim': return 'https://www.eventim.us/search/?searchterm=' + q;
    default: return 'https://www.google.com/search?q=' + encodeURIComponent(`${e.name} ${e.venue} ${e.day} tickets`);
  }
}

// The group a show is filed under. Until a real ticket page has been found it sits in Other; once found it moves to its own group.
const catOf = e => e.url && !e.urlFallback && e.site && e.site !== 'Unknown' ? e.site : 'Other';
const api = { inNA, catOf, siteFromUrl, pickStats, searchUrl, pickList, SITES, SEED_AXS, norm, artistKey, overlap, isParking, isSports, dayOf, siteName, sameEvent, venueKey, tagSites, artistStats, scoreEvent, scoreUpcoming, analyzeSections, secKey, payUpTo, summarizeSales, median, zoneRank };
if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Lib = api;
})(typeof self !== 'undefined' ? self : this);
