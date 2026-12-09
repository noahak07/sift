'use strict';
/* Ticketmaster's free Discovery API: finds the exact Ticketmaster page for a show by its id, or by artist and date.
   A match must be on the right day and have a similar name and venue before Sift keeps it. */
const L = require('./lib.js');
const BASE = process.env.SIFT_TMAPI_URL || 'https://app.ticketmaster.com/discovery/v2';

const cleanUrl = u => { try { const x = new URL(String(u)); return x.protocol === 'https:' && !x.username && !x.password ? x.href : null; } catch { return null; } };

function good(ev, e) {
  const day = ev && ev.dates && ev.dates.start && ev.dates.start.localDate;
  if (!ev || day !== e.day || !cleanUrl(ev.url)) return 0;
  const v = (ev._embedded && ev._embedded.venues && ev._embedded.venues[0]) || {};
  const names = [ev.name, ...(((ev._embedded || {}).attractions || []).map(a => a.name))];
  const nameScore = Math.max(...names.map(n => L.overlap(e.name, n || '')));
  const venueScore = Math.max(L.overlap(e.venue, v.name || ''), (v.city && e.city && L.norm(v.city.name || '') === L.norm(String(e.city).split(',')[0])) ? 0.4 : 0);
  return nameScore >= 0.5 && venueScore >= 0.34 ? nameScore + venueScore : 0;
}

async function get(path, key, fetchFn) {
  const r = await fetchFn(`${BASE}${path}${path.includes('?') ? '&' : '?'}apikey=${encodeURIComponent(key)}`, { headers: { accept: 'application/json' } });
  if (r.status === 404) return { status: 404 };
  const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch { /* not json */ }
  if (!r.ok) { const err = new Error(r.status === 401 || r.status === 403 ? 'The Ticketmaster API key was rejected.' : (j && j.fault && j.fault.faultstring) || ('Ticketmaster API error ' + r.status)); err.status = r.status; throw err; }
  return { status: 200, json: j, left: Number(r.headers.get('rate-limit-available')) };
}

// Returns { url, how } or null (no match), and counts calls so the daily quota can be respected.
async function lookup(key, e, fetchFn, counter) {
  const id = e.tmId || '';
  if (/^Z[0-9A-Za-z_-]{10,14}$/.test(id)) {
    counter.n++;
    const r = await get('/events/' + encodeURIComponent(id) + '.json', key, fetchFn);
    if (r.status === 200 && good(r.json, e)) return { url: cleanUrl(r.json.url), how: 'id' };
  }
  const d0 = new Date(e.day + 'T00:00:00Z'), iso = x => x.toISOString().replace(/\.\d+Z$/, 'Z');
  const from = iso(new Date(d0.getTime() - 864e5)), to = iso(new Date(d0.getTime() + 2 * 864e5));
  const kw = String(e.name || '').replace(/[^\p{L}\p{N} ]+/gu, ' ').trim().slice(0, 80);
  if (!kw) return null;
  counter.n++;
  const r = await get(`/events.json?keyword=${encodeURIComponent(kw)}&startDateTime=${from}&endDateTime=${to}&size=30&sort=date,asc`, key, fetchFn);
  const list = (r.json && r.json._embedded && r.json._embedded.events) || [];
  let best = null, score = 0;
  for (const ev of list) { const s = good(ev, e); if (s > score) { best = ev; score = s; } }
  return best ? { url: cleanUrl(best.url), how: 'search' } : null;
}

module.exports = { lookup, good };
