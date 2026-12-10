'use strict';
// Reads DataIQ and Vivid straight from the app's own network connection (no window needed).
const ORIGIN = { dataiq: 'https://dataiq-mirror.vercel.app', tm: 'https://app.ticketmetric.io', vivid: 'https://www.vividseats.com' };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function api(ses, url, init) {
  const r = await ses.fetch(url, { credentials: 'include', ...init });
  let json = null;
  try { json = await r.json(); } catch { /* not json */ }
  return { ok: r.ok, status: r.status, json };
}

async function dataiqSignedIn(ses) {
  try { const r = await api(ses, ORIGIN.dataiq + '/api/me'); return !!(r.ok && r.json && r.json.user); } catch { return false; }
}

async function dataiqCollect(ses, onProgress) {
  const base = ORIGIN.dataiq;
  const m = await api(ses, base + '/api/manifest');
  if (m.status === 401 || m.status === 403) return { error: 'signin' };
  if (!m.ok || !m.json || !m.json.parts) return { error: 'DataIQ did not answer (status ' + m.status + ')' };
  const parts = [];
  for (let i = 0; i < m.json.parts.length; i += 4) {
    const got = await Promise.all(m.json.parts.slice(i, i + 4).map(h => api(ses, base + '/api/part/' + h)));
    if (got.some(x => !x.ok || !Array.isArray(x.json))) return { error: 'DataIQ data did not load. Try again in a minute.' };
    parts.push(...got.map(x => x.json));
    onProgress && onProgress(`Reading DataIQ (${Math.min(i + 4, m.json.parts.length)} of ${m.json.parts.length})`);
  }
  const venues = (await api(ses, base + '/api/venues')).json || { venues: [] };
  const cap = new Map((venues.venues || []).map(v => [(v[0] + '|' + v[1]).toLowerCase(), v[3]]));
  const at = k => m.json.keys.indexOf(k);
  const K = Object.fromEntries(['id', 'name', 'venue', 'city', 'state', 'date', 'venue_max_capacity', 'tn_listings_qty', 'sg_listings_qty', 'tn_get_in', 'sg_get_in', 'sales_qty_0_day', 'sales_qty_3_day', 'sales_qty_7_day', 'sales_qty_30_day', 'sales_total_qty', 'atp', 'sales_atp_change_7_day', 'vs_id', 'tm_id'].map(k => [k, at(k)]));
  const today = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
  const events = [];
  for (const part of parts) for (const r of part) {
    const g = k => r[K[k]];
    const date = String(g('date') || '');
    if (date.slice(0, 10) < today || /\bparking\b/i.test(g('name') || '')) continue;
    const listed = [g('tn_listings_qty'), g('sg_listings_qty')].filter(x => x != null);
    events.push({
      id: String(g('id')), name: g('name'), venue: g('venue'), city: g('city'), state: g('state'), date, day: date.slice(0, 10),
      cap: g('venue_max_capacity') || cap.get((g('venue') + '|' + g('city')).toLowerCase()) || null,
      listed: listed.length ? Math.max(...listed) : null,
      getin: g('tn_get_in') ?? g('sg_get_in') ?? null,
      s0: g('sales_qty_0_day') || 0, s3: g('sales_qty_3_day') || 0, s7: g('sales_qty_7_day') || 0, s14: g('sales_qty_14_day') ?? null, s30: g('sales_qty_30_day') || 0,
      total: g('sales_total_qty') || 0, atp: g('atp'), chg7: g('sales_atp_change_7_day'), vsId: g('vs_id') ? String(g('vs_id')) : null, tmId: g('tm_id')
    });
  }
  return { events };
}

async function dataiqZones(ses, ids) {
  const out = {};
  for (let i = 0; i < ids.length; i += 4) {
    await Promise.all(ids.slice(i, i + 4).map(async id => {
      try { const r = await api(ses, ORIGIN.dataiq + '/api/zones/' + encodeURIComponent(id)); if (r.ok && r.json && r.json.zone) out[id] = r.json.zone; } catch { /* leave this one out */ }
    }));
  }
  return out;
}

// Asks DataIQ for fresh sold-by-section numbers for one show, then waits for them.
async function dataiqPull(ses, id, label, shouldStop, openHidden) {
  const read = async () => { const r = await api(ses, ORIGIN.dataiq + '/api/zones/' + encodeURIComponent(id)); return r.ok && r.json ? r.json.zone : null; };
  const before = await read();
  const body = JSON.stringify({ kind: 'zones', target: id, label });
  const headers = { 'content-type': 'application/json', 'x-dataiq-request': '1' };
  let res = await api(ses, ORIGIN.dataiq + '/api/pulls', { method: 'POST', headers: { ...headers, origin: ORIGIN.dataiq, referer: ORIGIN.dataiq + '/' }, body });
  const msg = r => String((r.json && (r.json.message || r.json.error)) || '');
  if (!res.ok && /origin/i.test(msg(res)) && openHidden) {
    // DataIQ checks which page the request came from. Ask from a DataIQ page itself so the browser sends the right origin.
    let w = null;
    try {
      w = await openHidden(ORIGIN.dataiq + '/api/me');
      res = await w.webContents.executeJavaScript(`fetch('/api/pulls', { method: 'POST', credentials: 'include', headers: ${JSON.stringify(headers)}, body: ${JSON.stringify(body)} }).then(async r => { let j = null; try { j = await r.json(); } catch (e) {} return { ok: r.ok, status: r.status, json: j }; })`, true);
    } catch (e) { res = { ok: false, status: 0, json: { message: String(e.message || e) } }; }
    finally { if (w && !w.isDestroyed()) w.destroy(); }
  }
  if (!res.ok || (res.json && res.json.ok === false)) return { error: (res.json && (res.json.message || res.json.error)) || 'DataIQ said no', zone: before };
  for (let i = 0; i < 60; i++) {
    if (shouldStop && shouldStop()) return { error: 'Stopped', zone: before };
    await sleep(5000);
    const now = await read();
    if (now && (!before || now.pulledAt !== before.pulledAt)) return { zone: now };
  }
  return { error: 'DataIQ is still working on it. Try again in a few minutes.', zone: before };
}

// Vivid: try the plain connection first; if Vivid refuses, read through a hidden page instead.
function vividClient(ses, openHidden) {
  let mode = 'net', win = null;
  const viaNet = async url => {
    const r = await ses.fetch(url, { credentials: 'include', headers: { accept: 'application/json' } });
    return { status: r.status, text: r.ok ? await r.text() : '' };
  };
  const viaWin = async url => {
    if (!win) win = await openHidden(ORIGIN.vivid + '/robots.txt');
    return win.webContents.executeJavaScript(`fetch(${JSON.stringify(url)},{headers:{accept:'application/json'}}).then(async r=>({status:r.status,text:r.ok?await r.text():''}))`);
  };
  return {
    async get(url) {
      if (mode === 'net') {
        try { const r = await viaNet(url); if (r.status !== 403 && r.status !== 429) return r; } catch { /* fall through */ }
        mode = 'win';
      }
      return viaWin(url);
    },
    close() { if (win && !win.isDestroyed()) win.destroy(); }
  };
}

async function vividCollect(ses, openHidden, ids, onProgress, shouldStop) {
  const client = vividClient(ses, openHidden), out = {};
  let error = '', next = 0, done = 0, gate = 0, strikes = 0, pause = 2000, workers = 1; // one show at a time, a couple of seconds apart
  const worker = async () => {
    while (next < ids.length && !error && !(shouldStop && shouldStop())) {
      const id = ids[next++];
      for (let tries = 0; tries < 4; tries++) {
        if (shouldStop && shouldStop()) break;
        const wait = gate - Date.now(); if (wait > 0) await sleep(wait);
        let r = null;
        try { r = await client.get(ORIGIN.vivid + '/hermes/api/v1/listings?productionId=' + encodeURIComponent(id) + '&currency=USD'); } catch { break; }
        if (r.status === 403 || r.status === 429) {
          // Vivid says slow down: everyone waits, then the pace drops. Give up on the rest only after repeated refusals.
          strikes++; pause = Math.min(pause * 1.5, 8000);
          if (strikes > 6) { error = 'Vivid kept asking the app to slow down, so the rest were skipped. Try again later.'; break; }
          const back = Math.min(8000 * tries + 8000, 30000);
          gate = Math.max(gate, Date.now() + back);
          onProgress && onProgress(`Vivid asked to slow down, waiting ${Math.round(back / 1000)}s…`);
          continue;
        }
        if (r.text) {
          try {
            const j = JSON.parse(r.text);
            const zone = Object.fromEntries((j.groups || []).map(g => [g.i, g.n]));
            out[id] = {
              listings: (j.tickets || []).map(t => [t.s, t.r, Number(t.q) || 1, Number(t.aip), Number(t.p), zone[t.c] || '']),
              sections: (j.sections || []).map(s => [s.n, zone[s.g] || '', s.rx, s.ry])
            };
          } catch { /* skip this show */ }
        }
        break;
      }
      onProgress && onProgress(`Vivid: ${++done} of ${ids.length} shows`);
      await sleep(pause + Math.random() * 900);
    }
  };
  try { await Promise.all(Array.from({ length: workers }, worker)); } finally { client.close(); }
  return { out, error };
}

module.exports = { ORIGIN, dataiqSignedIn, dataiqCollect, dataiqZones, dataiqPull, vividCollect };
