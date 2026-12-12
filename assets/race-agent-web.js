/* Race-day & conditions agent: in-browser runner.
   JavaScript port of the deterministic engine in github.com/2Buc/race-day-agent (race_agent/engine.py).
   Live data: Open-Meteo Forecast + Marine (free, no key, CC BY 4.0). No server, no LLM, no invented numbers. */
(() => {
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const REPO = 'https://github.com/2Buc/race-day-agent';
const FORECAST = 'https://api.open-meteo.com/v1/forecast', MARINE = 'https://marine-api.open-meteo.com/v1/marine';
const WH = 14, MH = 7, STEP = 25, SMOOTH = 5;
const WV = {temperature_2m:'air_temp_c',apparent_temperature:'apparent_temp_c',relative_humidity_2m:'humidity_pct',dew_point_2m:'dew_point_c',precipitation_probability:'precip_prob_pct',precipitation:'precip_mm',wind_speed_10m:'wind_kmh',wind_gusts_10m:'gust_kmh',wind_direction_10m:'wind_dir_deg',uv_index:'uv_index',cloud_cover:'cloud_pct'};
const MV = {sea_surface_temperature:'water_temp_c',wave_height:'wave_height_m',wave_period:'wave_period_s',swell_wave_height:'swell_height_m',ocean_current_velocity:'current_kmh'};
const RUNREQ = ['air_temp_c','apparent_temp_c','humidity_pct','precip_prob_pct','wind_kmh','gust_kmh'];
const REQ = {open_water_swim:['water_temp_c','wave_height_m','air_temp_c','wind_kmh'], trail_run:RUNREQ, road_run:RUNREQ};
const FIELDS = [...Object.values(WV), ...Object.values(MV)];
const LABELS = {water_temp_c:['Water','°C'],wave_height_m:['Waves','m'],swell_height_m:['Swell','m'],current_kmh:['Current','km/h'],air_temp_c:['Air','°C'],apparent_temp_c:['Feels like','°C'],humidity_pct:['Humidity','%'],precip_prob_pct:['Rain prob.','%'],wind_kmh:['Wind','km/h'],gust_kmh:['Gusts','km/h'],uv_index:['UV',''],cloud_pct:['Cloud','%']};

/* ---------- dates ---------- */
const pad = n => String(n).padStart(2, '0');
const isoDate = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const plusDays = n => { const d = new Date(); d.setDate(d.getDate() + n); return isoDate(d); };
const dayNum = s => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d) / 864e5; };
const toMin = s => { const [d, t = '00:00'] = s.split('T'); const [y, m, dd] = d.split('-').map(Number); const [h, mi] = t.split(':').map(Number); return Date.UTC(y, m - 1, dd, h, mi) / 6e4; };
const minToIso = m => { const d = new Date(m * 6e4); return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()) + 'T' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()); };
const fmtPace = s => { s = Math.round(s); return Math.floor(s / 60) + ':' + pad(s % 60); };
const fmtDur = s => { s = Math.round(s); return Math.floor(s / 3600) + ':' + pad(Math.floor(s % 3600 / 60)) + ':' + pad(s % 60); };
const parsePace = v => { if (!v) return null; const p = String(v).trim().split(':'); return p.length === 2 ? (+p[0]) * 60 + (+p[1]) : +v; };

/* ---------- GPX ---------- */
function hav(a1, o1, a2, o2) { const R = 6371008.8, r = Math.PI / 180, p1 = a1 * r, p2 = a2 * r, dp = p2 - p1, dl = (o2 - o1) * r;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(a)); }
function interp(xs, ys, x) { if (x <= xs[0]) return ys[0]; if (x >= xs[xs.length - 1]) return ys[ys.length - 1];
  let lo = 0, hi = xs.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (xs[m] <= x) lo = m; else hi = m; }
  return xs[hi] === xs[lo] ? ys[hi] : ys[lo] + (ys[hi] - ys[lo]) * (x - xs[lo]) / (xs[hi] - xs[lo]); }
function parseGpx(xml) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('Invalid GPX XML');
  if (doc.documentElement.localName !== 'gpx') throw new Error('Root element is not <gpx>');
  let els = [...doc.getElementsByTagNameNS('*', 'trkpt')]; if (!els.length) els = [...doc.getElementsByTagNameNS('*', 'rtept')];
  const pts = els.map(e => { const ele = [...e.children].find(c => c.localName === 'ele'); return [+e.getAttribute('lat'), +e.getAttribute('lon'), ele && ele.textContent.trim() !== '' && isFinite(+ele.textContent) ? +ele.textContent : null]; })
    .filter(p => isFinite(p[0]) && isFinite(p[1]) && Math.abs(p[0]) <= 90 && Math.abs(p[1]) <= 180);
  if (pts.length < 2) throw new Error('GPX needs at least two track or route points');
  const nameEl = doc.getElementsByTagNameNS('*', 'name')[0];
  const cum = [0]; for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + hav(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]));
  const total = cum[cum.length - 1]; if (total < 10) throw new Error('Course is shorter than 10 m');
  const known = pts.map((p, i) => [cum[i], p[2]]).filter(k => k[1] != null);
  const hasEle = known.length >= 0.9 * pts.length;
  const grid = []; for (let d = 0; d <= total; d += STEP) grid.push(d); if (total - grid[grid.length - 1] > 1e-6) grid.push(total);
  let sm = grid.map(() => 0);
  if (hasEle) { const kx = known.map(k => k[0]), ky = known.map(k => k[1]); const raw = grid.map(d => interp(kx, ky, d)), h = SMOOTH >> 1;
    sm = raw.map((_, i) => { const lo = Math.max(0, i - h), hi = Math.min(raw.length, i + h + 1); let s = 0; for (let j = lo; j < hi; j++) s += raw[j]; return s / (hi - lo); }); }
  const gl = (s, e) => { const xs = [s, ...grid.filter(x => x > s && x < e), e], ys = xs.map(x => interp(grid, sm, x)); let g = 0, l = 0;
    for (let i = 1; i < ys.length; i++) { const d = ys[i] - ys[i - 1]; if (d > 0) g += d; else l -= d; } return [g, l]; };
  const segs = []; let s = 0, idx = 1;
  while (s < total - 1e-6) { let e = Math.min(s + 1000, total); if (total - e < 50) e = total; const [g, l] = hasEle ? gl(s, e) : [0, 0];
    segs.push({index: idx++, start_km: s / 1000, end_km: e / 1000, distance_km: (e - s) / 1000, gain_m: +g.toFixed(1), loss_m: +l.toFixed(1)}); s = e; }
  return {name: nameEl ? nameEl.textContent.trim() : null, source: 'gpx', distance_km: total / 1000, gain_m: segs.reduce((a, x) => a + x.gain_m, 0), loss_m: segs.reduce((a, x) => a + x.loss_m, 0),
    has_elevation: hasEle, start_lat: pts[0][0], start_lon: pts[0][1], point_count: pts.length, segments: segs, profile: hasEle ? [grid, sm] : null};
}
function flatCourse(km) { const segs = []; let s = 0, i = 1; while (s < km - 1e-9) { let e = Math.min(s + 1, km); if (km - e < 0.05) e = km; segs.push({index: i++, start_km: s, end_km: e, distance_km: e - s, gain_m: 0, loss_m: 0}); s = e; }
  return {name: null, source: 'distance-only', distance_km: km, gain_m: 0, loss_m: 0, segments: segs, profile: null}; }

/* ---------- conditions ---------- */
function summarize(hourly, startMin, endMin) {
  const lo = Math.floor(startMin / 60) * 60, hi = Math.ceil(endMin / 60) * 60;
  const rows = hourly.filter(h => { const m = toMin(h.time); return m >= lo && m <= hi; }); const out = {};
  for (const f of FIELDS) { const v = rows.map(r => r[f]).filter(x => x != null);
    out[f] = {min: v.length ? Math.min(...v) : null, max: v.length ? Math.max(...v) : null, mean: v.length ? v.reduce((a, b) => a + b, 0) / v.length : null, n_hours: rows.length, n_null: rows.length - v.length}; }
  return out;
}
const avail = st => st && st.n_hours > 0 && st.n_null < st.n_hours;
function missingOf(sum, req) { return req.flatMap(f => { const st = sum && sum[f]; if (!avail(st)) return [f]; return st.n_null ? [f + ' (' + st.n_null + '/' + st.n_hours + ' h null)'] : []; }); }
async function getJson(url, params, log) { const u = url + '?' + new URLSearchParams(params); log.calls++;
  const r = await fetch(u); const j = await r.json().catch(() => ({})); if (!r.ok || j.error) throw new Error('HTTP ' + r.status + (j.reason ? ': ' + j.reason : '')); return j; }

async function fetchConditions(spec, durationH, log, trace) {
  const t0 = performance.now(); const today = isoDate(new Date());
  const startMin = toMin(spec.date + 'T' + spec.start), endMin = startMin + durationH * 60;
  const ahead = dayNum(spec.date) - dayNum(today), endAhead = dayNum(minToIso(endMin).slice(0, 10)) - dayNum(today);
  const swim = spec.discipline === 'open_water_swim';
  const wIn = ahead >= 0 && endAhead <= WH, mIn = ahead >= 0 && endAhead <= MH;
  const notes = [], errors = [], sources = [];
  if (ahead < 0) notes.push('Race date is in the past; forecast APIs do not cover it.');
  else if (!wIn) notes.push('Weather horizon is ' + WH + ' days; race is ' + ahead + ' days away.');
  if (swim && ahead >= 0 && !mIn) notes.push('Marine horizon is ' + MH + ' days; race is ' + ahead + ' days away.');
  const oohStatus = !wIn || (swim && !mIn);
  trace.push({tool: 'check_horizon', detail: ahead + ' d ahead · weather ≤' + WH + ' d' + (swim ? ' · marine ≤' + MH + ' d' : '') + (oohStatus ? ' · OUT' : ' · in range'), ms: performance.now() - t0, warn: oohStatus});
  const t1 = performance.now(); const endDate = minToIso(endMin).slice(0, 10);
  const common = {latitude: spec.lat, longitude: spec.lon, timezone: 'auto', start_date: spec.date, end_date: endDate};
  const jobs = [];
  if (wIn) jobs.push(getJson(FORECAST, {...common, hourly: Object.keys(WV).join(','), daily: 'sunrise,sunset', wind_speed_unit: 'kmh'}, log).then(j => (sources.push('Open-Meteo Forecast'), j), e => { errors.push('forecast API failed: ' + e.message); return null; }));
  else jobs.push(Promise.resolve(null));
  if (swim && mIn) jobs.push(getJson(MARINE, {...common, hourly: Object.keys(MV).join(',')}, log).then(j => (sources.push('Open-Meteo Marine'), j), e => { errors.push('marine API failed: ' + e.message); return null; }));
  else jobs.push(Promise.resolve(null));
  const [w, m] = await Promise.all(jobs);
  trace.push({tool: 'fetch_open_meteo', detail: log.calls ? log.calls + ' HTTP call' + (log.calls > 1 ? 's' : '') + (errors.length ? ' · ' + errors.length + ' failed' : '') : 'skipped · 0 HTTP calls', ms: performance.now() - t1, warn: !!errors.length || !log.calls});
  const rows = {};
  for (const [raw, map] of [[w, WV], [m, MV]]) { if (!raw || !raw.hourly) continue; const t = raw.hourly.time || [];
    for (const [k, f] of Object.entries(map)) { const s = raw.hourly[k]; t.forEach((tt, i) => { (rows[tt] = rows[tt] || {time: tt})[f] = Array.isArray(s) && typeof s[i] === 'number' ? s[i] : null; }); } }
  const hourly = Object.values(rows).sort((a, b) => a.time < b.time ? -1 : 1);
  hourly.forEach(h => FIELDS.forEach(f => { if (!(f in h)) h[f] = null; }));
  let sunrise = null, sunset = null; const dl = w && w.daily;
  if (dl && dl.time) { const i = dl.time.indexOf(spec.date); if (i >= 0) { sunrise = dl.sunrise[i]; sunset = dl.sunset[i]; } }
  if (m && m.latitude != null) { const dk = hav(spec.lat, spec.lon, m.latitude, m.longitude) / 1000; if (dk > 3) notes.push('Nearest marine grid cell is ' + dk.toFixed(1) + ' km offshore.'); }
  const sum = summarize(hourly, startMin, endMin), missing = missingOf(sum, REQ[spec.discipline]);
  const status = oohStatus ? 'OUT_OF_HORIZON' : (missing.length || errors.length) ? 'PARTIAL_DATA' : 'OK';
  return {status, hourly, sunrise, sunset, tz: (w && w.timezone) || (m && m.timezone) || null, notes, errors, sources, missing, fetchedAt: new Date()};
}

/* ---------- engine (mirrors race_agent/engine.py) ---------- */
const minetti = g => { g = Math.max(-0.45, Math.min(0.45, g)); return 155.4 * g ** 5 - 30.4 * g ** 4 - 43.3 * g ** 3 + 46.3 * g ** 2 + 19.5 * g + 3.6; };
const gradeF = g => g >= 0 ? minetti(g) / 3.6 : g >= -0.10 ? Math.max(minetti(g) / 3.6, 0.85) : 0.85 + (Math.min(-g, 0.45) - 0.10) * 2;
const heatF = (a, h) => { if (a == null) return 1; let f = 1 + Math.max(0, a - 15) * 0.004; if (h != null && h > 70 && a > 20) f += 0.01; return +f.toFixed(4); };
const flatPace = (thr, km) => thr * (km / (3600 / thr)) ** 0.06;
function effort(course, s, e) { if (!course.profile) return 1; const [xs, ys] = course.profile; let tot = 0, wt = 0;
  for (let d = s * 1000; d < e * 1000 - 1e-6;) { const n = Math.min(d + 100, e * 1000), L = n - d, g = (interp(xs, ys, n) - interp(xs, ys, d)) / L; wt += L * gradeF(g); tot += L; d = n; } return tot ? wt / tot : 1; }
const stat = (S, f, a) => S && avail(S[f]) ? S[f][a] : null;
const waterCat = t => t < 12 ? 'extreme cold' : t < 14 ? 'cold' : t < 16 ? 'cool' : t < 19 ? 'mild' : t < 21 ? 'temperate' : t < 24.6 ? 'warm' : 'hot';

function pacing(spec, course, S) {
  const F = {}, splits = []; let cum = 0;
  if (spec.discipline === 'open_water_swim') {
    const css = spec.css || 110, wmin = stat(S, 'water_temp_c', 'min'), wave = stat(S, 'wave_height_m', 'max');
    const wet = spec.wetsuit && wmin != null && wmin < 21, fw = wet ? 0.95 : 1, fv = wave != null ? 1 + 0.06 * Math.max(0, wave - 0.5) : 1;
    const p100 = css * (course.distance_km / 1.5) ** 0.05 * fw * fv; Object.assign(F, {css, wetsuit: fw, waves: +fv.toFixed(3), p100});
    course.segments.forEach(sg => { const t = p100 * 10 * sg.distance_km; cum += t; splits.push({label: sg.start_km.toFixed(0) + '–' + sg.end_km.toFixed(sg.end_km % 1 ? 2 : 0) + ' km', pace: p100 * 10, cum}); });
    return {splits, dur: cum, F};
  }
  const thr = spec.thr || 300; let app = stat(S, 'apparent_temp_c', 'max'); if (app == null) app = stat(S, 'air_temp_c', 'max');
  const fh = heatF(app, stat(S, 'humidity_pct', 'mean')), surf = spec.discipline === 'trail_run' ? 1.06 : 1;
  const eff = course.segments.map(sg => effort(course, sg.start_km, sg.end_km)), deq = course.segments.reduce((a, sg, i) => a + sg.distance_km * eff[i] * surf, 0), base = flatPace(thr, deq);
  Object.assign(F, {thr, heat: fh, surf, deq, base});
  course.segments.forEach((sg, i) => { const p = base * eff[i] * surf * fh, t = p * sg.distance_km; cum += t;
    const note = eff[i] >= 1.5 ? 'power-hike' : eff[i] >= 1.2 ? 'climb' : sg.loss_m / Math.max(sg.distance_km, 1e-6) >= 80 ? 'steep descent' : '';
    splits.push({label: 'km ' + Math.round(sg.start_km) + '–' + (sg.end_km % 1 ? sg.end_km.toFixed(2) : sg.end_km), pace: p, cum, gain: sg.gain_m, loss: sg.loss_m, note}); });
  return {splits, dur: cum, F};
}

function fuel(spec, dur, S, assume) {
  const h = dur / 3600, swim = spec.discipline === 'open_water_swim';
  const carbs = Math.min(h < 1 ? 0 : h < 1.25 ? 30 : h < 2.5 ? 60 : 90, 90); let fluid, conc; const sched = [];
  if (swim) { const w = stat(S, 'water_temp_c', 'mean');
    if (w == null) { fluid = 250; conc = 500; assume.push('Swim fluid/sodium use a temperature-neutral baseline (250 ml/h, 500 mg/L): water temperature unavailable.'); }
    else { fluid = Math.min(600, Math.max(150, 250 + 25 * Math.max(0, w - 18))); conc = w >= 21 ? 700 : 500; } }
  else { let a = stat(S, 'apparent_temp_c', 'mean'); if (a == null) a = stat(S, 'air_temp_c', 'mean'); const hu = stat(S, 'humidity_pct', 'mean');
    if (a == null) { fluid = 500; conc = 500; assume.push('Run fluid/sodium use a temperature-neutral baseline (500 ml/h, 500 mg/L): air temperature unavailable.'); }
    else { fluid = 400 + 35 * Math.max(0, a - 10); if (hu != null && hu > 70 && a > 18) fluid *= 1.1; fluid = Math.min(1000, Math.max(300, fluid)); conc = a < 20 ? 500 : a < 25 ? 700 : 900; } }
  const na = fluid * conc / 1000, min = dur / 60;
  if (swim) { const wmin = stat(S, 'water_temp_c', 'min');
    if (min < 75) sched.push('No feeds needed (<75 min): top up carbs and fluid pre-race.');
    else { const drink = wmin == null ? 'drink (warm or cool per race-morning reading)' : wmin < 16 ? 'warm drink' : wmin >= 21 ? 'cool drink' : 'ambient drink';
      for (let t = 45; t < min - 10; t += 30) sched.push(Math.floor(t / 60) + ':' + pad(t % 60) + ' feed · ' + Math.round(carbs / 2) + ' g carbs in ' + Math.round(fluid / 2) + ' ml ' + drink); } }
  else if (min < 60) sched.push('Under 1 h: drink to thirst.');
  else { sched.push('Every 20 min from 0:20 · ~' + Math.round(carbs / 3) + ' g carbs + ~' + Math.round(fluid / 3) + ' ml'); sched.push('Sodium ~' + Math.round(na) + ' mg/h (≈' + conc + ' mg/L)'); }
  return {carbs, fluid: Math.round(fluid), na: Math.round(na), conc, sched, tot: [Math.round(carbs * h), Math.round(fluid * h), Math.round(na * h)]};
}

function gearFlags(spec, course, dur, S, cond, startMin, endMin, fluid, gear, flags, assume) {
  const h = dur / 3600, G = (item, why, pr) => gear.push({item, why, pr}), FL = (lv, code, msg) => flags.push({lv, code, msg});
  if (spec.discipline === 'open_water_swim') { const w = stat(S, 'water_temp_c', 'min'), ws = spec.wetsuit;
    if (w == null) { G('Full wetsuit + neoprene cap packed; decide on race morning', 'Water temperature unavailable: use the official reading, never a guess.', 'must');
      FL('warn', 'WATER_TEMP_UNKNOWN', 'Water temperature not available; thermal kit decision deferred.'); assume.push('No wetsuit speed benefit assumed (water temperature unknown).'); }
    else { const c = waterCat(w), lab = 'water ' + w.toFixed(1) + ' °C (' + c + ')';
      if (c === 'extreme cold' || c === 'cold') { if (ws) G('Full-sleeve wetsuit', lab + ': cold-shock protection.', 'must'); G('Neoprene cap + earplugs', lab, 'must'); G('Rewarming kit: robe, hat, warm drink', 'Afterdrop after exit.', 'must');
        FL(c === 'cold' ? 'warn' : 'critical', c === 'cold' ? 'COLD_WATER' : 'EXTREME_COLD_WATER', lab + ': acclimatise, warm feeds, plan rewarming.'); }
      else if (c === 'cool') { if (ws) G('Full-sleeve wetsuit', lab + ': mandatory ≤15.9 °C for World Triathlon age-groupers.', 'must'); G('Two silicone caps', lab, 'recommended'); }
      else if (c === 'mild') { if (ws) G('Wetsuit optional (~5% faster)', lab, 'consider'); G('Silicone cap', lab, 'recommended'); }
      else if (c === 'temperate') { G('Textile suit / jammer', lab + ': wetsuit only for short efforts.', 'recommended'); }
      else { G('No wetsuit: textile or skin suit', lab + ': overheating risk.', 'must');
        if ((c === 'hot' && h > 1) || h > 1.5) FL(c === 'hot' ? 'critical' : 'warn', 'WARM_WATER', lab + ': heat-illness risk over ' + h.toFixed(1) + ' h.'); else FL('info', 'WARM_WATER', lab + ': no wetsuit; cool feeds.'); } }
    G('Bright cap + tow float', 'Visibility to boats and safety crew.', 'must'); G('Anti-chafe (neck, armpits)', 'Salt water + repeated strokes.', 'must');
    const wave = stat(S, 'wave_height_m', 'max'), wind = stat(S, 'wind_kmh', 'max'), cur = stat(S, 'current_kmh', 'max'), air = stat(S, 'air_temp_c', 'min');
    if (wave != null && wave > 1.5) FL('critical', 'ROUGH_WATER', 'Waves up to ' + wave.toFixed(1) + ' m: consider postponing.'); else if (wave != null && wave > 1) FL('warn', 'CHOPPY_WATER', 'Waves up to ' + wave.toFixed(1) + ' m: sight more often.');
    if (wind != null && wind > 30) FL('warn', 'WIND_CHOP', 'Wind up to ' + Math.round(wind) + ' km/h.');
    if (cur != null && cur > 1.5) FL('warn', 'CURRENT', 'Current up to ' + cur.toFixed(1) + ' km/h.');
    if (air != null && air < 12) G('Changing robe + warm layers', 'Air down to ' + air.toFixed(1) + ' °C.', 'must');
    return; }
  const trail = spec.discipline === 'trail_run', amin = stat(S, 'apparent_temp_c', 'min'), amax = stat(S, 'apparent_temp_c', 'max');
  if (amin == null && amax == null) { G('Layers for cool and warm weather', 'Temperature unavailable: decide on the day.', 'must'); FL('warn', 'TEMP_UNKNOWN', 'Air temperature not available.'); }
  else { if (amin < 0) G('Thermal base, gloves, hat', 'Feels like ' + Math.round(amin) + ' °C.', 'must'); else if (amin < 5) G('Long sleeve, gloves, headband', 'Feels like ' + Math.round(amin) + ' °C.', 'must'); else if (amin < 10) G('Arm warmers / light long sleeve', 'Feels like ' + Math.round(amin) + ' °C.', 'recommended');
    if (amax >= 20) G('Cap + sunglasses', 'Feels like up to ' + Math.round(amax) + ' °C.', 'recommended');
    if (amax >= 25) { G('Ice / cooling at aid stations', 'Heat stress.', 'must'); FL(amax >= 30 ? 'critical' : 'warn', 'HEAT', 'Feels like up to ' + Math.round(amax) + ' °C: start conservatively.'); } }
  const pp = stat(S, 'precip_prob_pct', 'max'), gu = stat(S, 'gust_kmh', 'max'), uv = stat(S, 'uv_index', 'max');
  if (pp != null && pp >= 50) G(trail ? 'Waterproof jacket (taped seams)' : 'Light rain shell', 'Rain probability up to ' + Math.round(pp) + '%.', trail ? 'must' : 'recommended');
  if (gu != null && gu >= 50) FL('critical', 'EXPOSED_WIND', 'Gusts up to ' + Math.round(gu) + ' km/h.'); else if (gu != null && gu >= 35) FL('warn', 'WINDY', 'Gusts up to ' + Math.round(gu) + ' km/h.');
  if (uv != null && uv >= 6) G('SPF 50 sunscreen', 'UV up to ' + Math.round(uv) + '.', 'must');
  if (trail) { G('Lugged trail shoes', 'Grip on descents.', 'must'); if (course.distance_km && course.gain_m / course.distance_km >= 40) G('Poles', Math.round(course.gain_m / course.distance_km) + ' m climb per km.', 'recommended');
    G('Soft flasks: carry ≥' + Math.max(500, Math.round(fluid / 250) * 250) + ' ml', '~1 h of fluid between aid points.', 'must'); }
  if (cond && cond.sunrise && cond.sunset && (startMin < toMin(cond.sunrise) || endMin > toMin(cond.sunset))) G('Headlamp + rear light', 'Race window outside daylight.', 'must');
}

async function runAgent(spec, gpxSource) {
  const trace = [], log = {calls: 0}; let course;
  const t0 = performance.now();
  if (gpxSource) { const xml = typeof gpxSource === 'string' ? gpxSource : await gpxSource.text(); course = parseGpx(xml);
    if (spec.lat == null || isNaN(spec.lat)) { spec.lat = course.start_lat; spec.lon = course.start_lon; }
    trace.push({tool: 'parse_gpx', detail: course.distance_km.toFixed(2) + ' km · +' + Math.round(course.gain_m) + ' m · ' + course.point_count + ' pts', ms: performance.now() - t0}); }
  else { course = flatCourse(spec.km); trace.push({tool: 'parse_gpx', detail: 'no GPX · ' + spec.km + ' km distance-only', ms: performance.now() - t0, skip: true}); }
  const base = pacing(spec, course, null);
  const cond = await fetchConditions(spec, base.dur / 3600 * 1.15 + 0.5, log, trace);
  const t2 = performance.now(); const usable = cond.hourly.length ? cond : null; const startMin = toMin(spec.date + 'T' + spec.start);
  let S = null, P = base;
  for (let i = 0; i < 2 && usable; i++) { S = summarize(usable.hourly, startMin, startMin + P.dur / 60); P = pacing(spec, course, S); }
  const endMin = startMin + P.dur / 60; let status = cond.status;
  const missing = usable ? missingOf(S, REQ[spec.discipline]) : REQ[spec.discipline].slice();
  if (missing.length && status === 'OK') status = 'PARTIAL_DATA';
  trace.push({tool: 'guardrail_gate', detail: status, ms: performance.now() - t2, status});
  const t3 = performance.now(); const assume = [], gear = [], flags = [];
  if (spec.discipline === 'open_water_swim' && !spec.css) assume.push('No CSS given: default 1:50/100 m.');
  if (spec.discipline !== 'open_water_swim' && !spec.thr) assume.push('No threshold pace given: default 5:00/km.');
  if (course.source === 'distance-only') assume.push('No GPX: course treated as flat.');
  if (P.F.heat > 1) flags.push({lv: 'info', code: 'HEAT_ADJUSTED', msg: 'Pacing slowed ' + ((P.F.heat - 1) * 100).toFixed(1) + '% for heat/humidity.'});
  const fu = fuel(spec, P.dur, S, assume);
  gearFlags(spec, course, P.dur, S, usable, startMin, endMin, fu.fluid, gear, flags, assume);
  const verified = status === 'OK';
  if (!verified) flags.unshift({lv: 'critical', code: 'UNVERIFIED_BASELINE', msg: status + ': baseline plan only. Missing: ' + missing.join(', ') + '. No conditions were invented.'});
  trace.push({tool: 'build_race_plan', detail: fmtDur(P.dur) + ' · ' + gear.length + ' gear · ' + flags.length + ' flags', ms: performance.now() - t3});
  return {spec, course, cond, S, P, fu, gear, flags, assume, missing, status, verified, trace, calls: log.calls, startMin, endMin};
}

/* ---------- render ---------- */
function render(R) {
  const swim = R.spec.discipline === 'open_water_swim', S = R.S, F = R.P.F;
  const pill = '<span class="ra-pill ' + (R.verified ? 'ok' : R.status === 'OUT_OF_HORIZON' ? 'bad' : 'warn') + '">' + R.status + '</span>';
  const trace = '<ol class="ra-trace">' + R.trace.map(t => '<li class="' + (t.status ? (t.status === 'OK' ? 'ok' : 'warn') : t.warn ? 'warn' : t.skip ? 'skip' : '') + '"><b class="mono">' + t.tool + (t.status ? ' [' + t.status + ']' : '') + '</b><span>' + esc(t.detail) + '</span><em class="mono">' + t.ms.toFixed(0) + ' ms</em></li>').join('') + '</ol>';
  const keys = Object.keys(LABELS).filter(k => avail(S && S[k]));
  const fmt = v => (Math.round(v * 10) / 10).toString();
  let grid = keys.map(k => { const st = S[k], [n, u] = LABELS[k]; return '<div><span class="mono">' + n + '</span><b>' + (fmt(st.min) === fmt(st.max) ? fmt(st.min) : fmt(st.min) + '–' + fmt(st.max)) + ' <small>' + u + '</small></b></div>'; }).join('');
  grid += R.missing.map(m => { const k = m.split(' ')[0]; return '<div class="miss" title="' + esc(m) + '"><span class="mono">' + (LABELS[k] ? LABELS[k][0] : esc(k)) + '</span><b>MISSING</b></div>'; }).join('');
  const pace = swim ? fmtPace(R.P.dur / R.course.distance_km / 10) + '/100 m' : fmtPace(R.P.dur / R.course.distance_km) + '/km';
  const model = swim ? 'CSS ' + fmtPace(F.css) + ' → ' + fmtPace(F.p100) + '/100 m · wetsuit ×' + F.wetsuit + ' · waves ×' + F.waves
    : 'Threshold ' + fmtPace(F.thr) + '/km · flat-equiv ' + F.deq.toFixed(1) + ' km · heat ×' + F.heat + ' · surface ×' + F.surf;
  const splits = R.P.splits.map(s => '<li><span>' + s.label + '</span><b>' + (swim ? fmtPace(s.pace / 10) + '/100m' : fmtPace(s.pace) + '/km') + '</b>' + (s.gain != null && (s.gain || s.loss) ? '<em>+' + Math.round(s.gain) + '/−' + Math.round(s.loss) + ' m</em>' : '<em></em>') + '<i>' + fmtDur(s.cum) + (s.note ? ' · ' + s.note : '') + '</i></li>').join('');
  const must = R.gear.filter(g => g.pr === 'must').map(g => '<li><b>' + esc(g.item) + '</b><span>' + esc(g.why) + '</span></li>').join('');
  const other = R.gear.filter(g => g.pr !== 'must').map(g => '<li class="soft"><b>' + esc(g.item) + '</b><span>' + g.pr + ' · ' + esc(g.why) + '</span></li>').join('');
  const flags = R.flags.map(f => '<li class="' + f.lv + '"><b class="mono">' + f.code + '</b><span>' + esc(f.msg) + '</span></li>').join('');
  const tz = R.cond.tz ? ' ' + R.cond.tz : '';
  return trace +
  '<div class="ra-plan" data-status="' + R.status + '">' +
   '<div class="ra-ph"><div>' + pill + '<h4>' + esc(R.spec.name) + '</h4><p class="mono">' + R.spec.discipline.replace(/_/g, ' ') + ' · ' + R.spec.date + ' ' + R.spec.start + tz + ' · ' + R.calls + ' HTTP call' + (R.calls === 1 ? '' : 's') + '</p></div>' +
   '<div class="ra-est"><span class="mono">Estimate</span><b>' + fmtDur(R.P.dur) + '</b><em>avg ' + pace + ' · ' + R.course.distance_km.toFixed(2) + ' km' + (R.course.gain_m ? ' · +' + Math.round(R.course.gain_m) + ' m' : '') + '</em></div></div>' +
   (R.verified ? '' : '<p class="ra-unv">Unverified baseline: nothing below is a guessed condition. Re-run when live data covers the race window.</p>') +
   '<div class="ra-sec"><span class="mono">Conditions · race window ' + R.spec.start + '–' + minToIso(R.endMin).slice(11) + '</span><div class="ra-grid">' + (grid || '<div class="miss"><span class="mono">conditions</span><b>MISSING</b></div>') + '</div></div>' +
   '<div class="ra-cols"><div class="ra-sec"><span class="mono">Pacing · ' + model + '</span><ul class="ra-splits">' + splits + '</ul></div>' +
   '<div class="ra-sec"><span class="mono">Fuelling</span><div class="ra-fuel"><div><b>' + R.fu.carbs + '</b><small>g carbs/h</small></div><div><b>' + R.fu.fluid + '</b><small>ml fluid/h</small></div><div><b>' + R.fu.na + '</b><small>mg sodium/h</small></div></div><ul class="ra-cues">' + R.fu.sched.map(s => '<li>' + esc(s) + '</li>').join('') + '</ul>' +
   '<span class="mono ra-sub2">Must-pack</span><ul class="ra-gear">' + must + other + '</ul></div></div>' +
   (flags ? '<div class="ra-sec"><span class="mono">Risk flags</span><ul class="ra-flags">' + flags + '</ul></div>' : '') +
   (R.assume.length || R.cond.notes.length || R.cond.errors.length ? '<div class="ra-sec"><span class="mono">Assumptions &amp; notes</span><ul class="ra-notes">' + [...R.assume, ...R.cond.notes, ...R.cond.errors].map(a => '<li>' + esc(a) + '</li>').join('') + '</ul></div>' : '') +
   '<p class="ra-src mono">' + (R.cond.sources.length ? R.cond.sources.join(' + ') + ' · data CC BY 4.0 · ' : 'No external data used · ') + 'deterministic engine ported from race_agent/engine.py</p>' +
  '</div>' +
  '<div class="ra-hand"><button class="ra-btn" data-rv="tech" data-hl="1">See how that run worked under the hood →</button><a class="ra-btn ghost" href="' + REPO + '" target="_blank" rel="noopener">View Python &amp; MCP repo on GitHub ↗</a></div>';
}

/* ---------- UI ---------- */
const PRESETS = [
  () => ({name: 'Playa Blanca 5K swim', discipline: 'open_water_swim', date: plusDays(1), start: '09:00', lat: 28.86, lon: -13.83, km: 5, pace: '1:35'}),
  () => ({name: 'Surrey Hills 25K trail', discipline: 'trail_run', date: plusDays(1), start: '09:00', lat: '', lon: '', km: '', pace: '4:24', gpx: 'assets/sample_trail_25k.gpx'}),
  () => ({name: '45-day guardrail test', discipline: 'open_water_swim', date: plusDays(45), start: '09:00', lat: 28.86, lon: -13.83, km: 5, pace: '1:35'}),
];
let last = null, gpxFile = null, presetGpx = null, busy = false;

function fill(p) { const f = $('#raForm'); f.disc.value = p.discipline; f.date.value = p.date; f.start.value = p.start; f.lat.value = p.lat; f.lon.value = p.lon; f.km.value = p.km; f.pace.value = p.pace; f.dataset.name = p.name;
  presetGpx = p.gpx || null; gpxFile = null; f.gpx.value = ''; $('#raGpxName').textContent = p.gpx ? 'sample_trail_25k.gpx (preset)' : 'none'; paceLabel(); }
function paceLabel() { const f = $('#raForm'); $('#raPaceL').textContent = f.disc.value === 'open_water_swim' ? 'CSS /100m' : 'Threshold /km'; }

async function go() {
  if (busy) return; busy = true; const f = $('#raForm'), out = $('#raOut'); out.classList.add('busy'); $('#raRun').disabled = true;
  document.dispatchEvent(new CustomEvent('ra:start'));
  out.innerHTML = '<p class="ra-wait mono">Running parse_gpx → check_horizon → fetch_open_meteo → guardrail_gate → build_race_plan…</p>';
  try {
    const disc = f.disc.value, pace = parsePace(f.pace.value);
    const spec = {name: f.dataset.name || 'Custom race', discipline: disc, date: f.date.value, start: f.start.value || '09:00',
      lat: f.lat.value === '' ? NaN : +f.lat.value, lon: f.lon.value === '' ? NaN : +f.lon.value, km: +f.km.value, wetsuit: true,
      css: disc === 'open_water_swim' ? pace : null, thr: disc !== 'open_water_swim' ? pace : null};
    if (!/^\d{4}-\d{2}-\d{2}$/.test(spec.date)) throw new Error('Pick a race date.');
    let src = null;
    if (gpxFile) src = gpxFile; else if (presetGpx) { const r = await fetch(presetGpx); if (!r.ok) throw new Error('Could not load sample GPX'); src = await r.text(); }
    if (!src && !(spec.km > 0)) throw new Error('Add a distance or a GPX file.');
    if (!src && (isNaN(spec.lat) || isNaN(spec.lon))) throw new Error('Add latitude/longitude or a GPX file.');
    last = await runAgent(spec, src); out.innerHTML = render(last); markTech(last); document.dispatchEvent(new CustomEvent('ra:done', {detail: {status: last.status}}));
  } catch (e) { out.innerHTML = '<p class="ra-err"><b class="mono">TOOL_ERROR</b> ' + esc(e.message) + '</p>'; }
  out.classList.remove('busy'); $('#raRun').disabled = false; busy = false;
}

function markTech(R) { document.querySelectorAll('#raTech [data-state]').forEach(el => el.classList.toggle('hit', el.dataset.state === R.status));
  const n = $('#raLastRun'); if (n) { n.hidden = false; n.innerHTML = '<span class="mono">Your last run</span> ' + esc(R.spec.name) + ' → <b>' + R.status + '</b> · ' + R.calls + ' HTTP call' + (R.calls === 1 ? '' : 's') + ' · ' + R.trace.map(t => t.tool).join(' → '); } }

function door(v, hl, user) { if (user) document.dispatchEvent(new CustomEvent('ra:door')); document.querySelectorAll('#ra [data-rv]').forEach(b => { if (b.closest('.ra-doors')) { const on = b.dataset.rv === v; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); } });
  $('#raLive').hidden = v !== 'live'; $('#raTech').hidden = v !== 'tech';
  if (hl && last) { const el = $('#raTech [data-state="' + last.status + '"]'); if (el) { el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); } }
  const top = $('#ra .ra-doors'); if (top && top.getBoundingClientRect().top < 0) top.scrollIntoView({block: 'start', behavior: 'smooth'}); }

function init() {
  const root = $('#ra'); if (!root) return;
  root.addEventListener('click', e => { const p = e.target.closest('[data-preset]'); if (p) { root.querySelectorAll('[data-preset]').forEach(b => b.classList.toggle('on', b === p)); fill(PRESETS[+p.dataset.preset]()); go(); return; }
    const d = e.target.closest('[data-rv]'); if (d) { e.preventDefault(); door(d.dataset.rv, !!d.dataset.hl, true); } });
  const f = $('#raForm'); f.addEventListener('submit', e => { e.preventDefault(); root.querySelectorAll('[data-preset]').forEach(b => b.classList.remove('on')); go(); });
  f.disc.addEventListener('change', paceLabel);
  ['date', 'lat', 'lon', 'km', 'pace', 'start', 'disc'].forEach(n => f[n].addEventListener('input', () => { f.dataset.name = 'Custom race'; }));
  f.gpx.addEventListener('change', () => { gpxFile = f.gpx.files[0] || null; presetGpx = null; $('#raGpxName').textContent = gpxFile ? gpxFile.name : 'none'; if (gpxFile) { f.lat.value = ''; f.lon.value = ''; f.km.value = ''; } f.dataset.name = gpxFile ? gpxFile.name.replace(/\.gpx$/i, '') : 'Custom race'; });
  fill(PRESETS[0]()); door('live');
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
window.RaceAgentWeb = {parseGpx, runAgent};
})();
