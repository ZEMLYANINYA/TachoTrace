/* TachoLab: payroll from the tachograph card (DDD). Pure logic, no DOM, no network.
   Inputs: shifts from Shifts.analyze() (epoch MINUTES UTC) and geo from Tacho.parseDDD() (places + border crossings).
   Output: per-shift hours (work / availability / night), country where each shift was opened and closed, a reference per-diem,
   and a comparison of the "dnevka" (days x daily rate) with the Polish statutory baseline for the same hours.
   Everything here is an ESTIMATE for the driver's own check; it is not a payslip and not legal advice. */
(function (root) {
  'use strict';
  const L = root.Legal || (typeof require !== 'undefined' ? require('./legal.js') : null);

  const DEFAULTS = Object.freeze({
    year: 2026,
    rate: 0,          // PLN per day ("dnevka"), entered by the driver
    baseHourly: 0,    // PLN gross per working hour; 0 = baseSalary / monthNorm, or the minimum wage / monthNorm if no baseSalary
    baseSalary: 0,    // PLN gross per month, the basic pay from the contract; used for the hourly rate when baseHourly is 0
    flatAvail: 0,     // contract lump sums PLN per month (ryczalt) for availability / night work / overtime; 0 = none
    flatNight: 0,
    flatOver: 0,
    monthNorm: 168,   // hours in a standard month, used for the hourly equivalent of the minimum wage
    availPct: 60,     // share of the hourly rate paid for availability (dyzur), art. 9 of the 2004 driver act; check the contract
    nightFrom: 22,    // employer-defined 8 h night inside 21:00-07:00 (KP art. 151^7)
    nightTo: 6,
    nominal: 0,       // working-time norm for the period, hours; 0 = weekdays x 8
    dietaBy: 'close', // 'open' | 'close': which country sets the reference per-diem of a shift
    fx: 0,            // EUR/PLN to convert EUR amounts; 0 = do not convert
    rates: null,      // the employer's meal-cost compensation per country: { DE: {amount, cur}, ... } (see parseRates)
    source: 'table',  // 'table' = reference table Rozp. 2013 | 'own' = only the rates above | 'none' = no per-day meal compensation (receipts / by agreement)
    fraction: 'shift',// 'shift' = 1/3, 1/2, full by shift length | 'full' = the whole rate for every shift
    paid: null        // what was actually paid for the period (same base), PLN; null = unknown
  });

  const num = (x, d) => (Number.isFinite(Number(x)) && x !== '' && x !== null && x !== undefined ? Number(x) : d);
  const round2 = x => Math.round(x * 100) / 100;

  /* Last border crossing at or before t gives the country we are in; before the first crossing it is the country that was left. */
  function borderAt(crossings, t) {
    if (!crossings || !crossings.length) return null;
    let c = null;
    for (let i = 0; i < crossings.length; i++) { if (crossings[i].at > t) break; c = crossings[i].entered; }
    return c === null ? crossings[0].left : c;
  }

  /* Place record nearest to the shift edge. Begin records are even types (0 nominal, 2 manual, 4 unknown time), end records odd.
     Tolerance comes from calibration on a real card: records sit within +-1 min of the shift edge, the window is wide for manual entries. */
  function placeNear(places, t, isBegin) {
    if (!places || !places.length) return null;
    const lo = isBegin ? t - 120 : t - 240, hi = isBegin ? t + 240 : t + 120;
    let best = null;
    for (const p of places) {
      if (p.type % 2 !== (isBegin ? 0 : 1) || p.at < lo || p.at > hi) continue;
      if (!best || Math.abs(p.at - t) < Math.abs(best.at - t)) best = p;
    }
    return best;
  }

  const brief = code => ({ code, iso: code === null || code === undefined ? null : L.nationIso(code) });

  /* Country at a shift edge. Place record is preferred, but a manually entered one (types 2-5) loses to the GNSS border timeline.
     Disagreement between the two is flagged, never hidden. */
  function countryAt(geo, t, isBegin) {
    const pl = placeNear(geo && geo.places, t, isBegin);
    const bc = borderAt(geo && geo.crossings, t);
    const border = bc === null ? null : brief(bc);
    if (!pl && !border) return { code: null, iso: null, src: 'none', border: null, mismatch: false, manual: false };
    if (!pl) return { ...brief(bc), src: 'border', border, mismatch: false, manual: false };
    const manual = pl.type >= 2;
    const useBorder = manual && border && border.code !== 0 && border.code !== pl.country;
    const chosen = useBorder ? border : brief(pl.country);
    return { ...chosen, src: useBorder ? 'border' : 'place', border, manual, mismatch: !!border && border.code !== pl.country, place: brief(pl.country) };
  }

  function weekdaysInMonth(y, m) { let n = 0; for (let d = 1, last = new Date(y, m + 1, 0).getDate(); d <= last; d++) { const w = new Date(y, m, d).getDay(); if (w !== 0 && w !== 6) n++; } return n; }

  /* Union of geo records from several downloads of the same card. */
  function mergeGeo(list) {
    const pk = new Set(), ck = new Set(), places = [], crossings = [];
    for (const g of list || []) {
      if (!g) continue;
      for (const p of g.places || []) { const k = p.at + ':' + p.type + ':' + p.country; if (!pk.has(k)) { pk.add(k); places.push(p); } }
      for (const c of g.crossings || []) { const k = c.at + ':' + c.left + ':' + c.entered; if (!ck.has(k)) { ck.add(k); crossings.push(c); } }
    }
    places.sort((a, b) => a.at - b.at); crossings.sort((a, b) => a.at - b.at);
    return { places, crossings };
  }

  function weekdays(a, b) { // calendar days Mon-Fri between two epoch-minute instants, local time, inclusive
    const d0 = new Date(a * 60000), d1 = new Date(b * 60000);
    let n = 0;
    for (let d = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate()); d <= d1; d.setDate(d.getDate() + 1)) { const w = d.getDay(); if (w !== 0 && w !== 6) n++; }
    return n;
  }

  function compute(input) {
    const o = Object.assign({}, DEFAULTS), src = input.opts || {};
    for (const k of Object.keys(DEFAULTS)) if (src[k] !== undefined) o[k] = k === 'dietaBy' ? (src[k] === 'open' ? 'open' : 'close') : k === 'source' ? (src[k] === 'own' || src[k] === 'none' ? src[k] : 'table') : k === 'fraction' ? (src[k] === 'full' ? 'full' : 'shift') : k === 'rates' ? (src[k] && typeof src[k] === 'object' ? src[k] : null) : (k === 'paid' ? (src[k] === null || src[k] === '' ? null : num(src[k], null)) : num(src[k], DEFAULTS[k]));
    const R = L.rulesFor(o.year);
    const from = Number.isFinite(input.from) ? input.from : -Infinity, to = Number.isFinite(input.to) ? input.to : Infinity;
    const geo = input.geo || { places: [], crossings: [] };
    const all = (input.shifts || []).filter(s => s.start >= from && s.start <= to);
    const shifts = all.filter(s => s.closed);
    const openShift = all.length > shifts.length;
    const hourly = o.baseHourly > 0 ? o.baseHourly : (o.baseSalary > 0 && o.monthNorm > 0 ? o.baseSalary / o.monthNorm : R.plMinimum / o.monthNorm);
    const nightRate = R.plMinimum / o.monthNorm * 0.2; // KP art. 151^8: 20% of the minimum-wage hourly rate

    const rows = [];
    const tot = { work: 0, avail: 0, unknown: 0, night: 0, span: 0 };
    const tax = { full: 0, half: 0, third: 0, abroadDays: 0 };
    const dietaBy = { EUR: 0 }; const dietaMissing = [];
    let mismatches = 0, noGeo = 0;
    for (const s of shifts) {
      const workMin = (s.drive || 0) + (s.work || 0), availMin = s.availability || 0, unknownMin = s.unknown || 0;
      let nightMin = 0;
      for (const g of s.segs || []) if (g.t === 'drive' || g.t === 'work') nightMin += L.nightMinutes(g.a, g.b, o.nightFrom, o.nightTo);
      const open = countryAt(geo, s.start, true), close = countryAt(geo, s.end, false);
      if (open.mismatch || close.mismatch) mismatches++;
      if (!open.iso && !close.iso) noGeo++;
      const fraction = L.dietaFraction(s.end - s.start), payFraction = o.fraction === 'full' ? 1 : fraction;
      const chosen = (o.dietaBy === 'open' ? open : close).iso ? (o.dietaBy === 'open' ? open : close) : (open.iso ? open : close);
      const abroad = [open.iso, close.iso].some(x => x && x !== 'PL');
      const own = o.source !== 'none' && chosen.iso && o.rates && Object.prototype.hasOwnProperty.call(o.rates, chosen.iso) ? o.rates[chosen.iso] : null;
      const rate = own ? { amount: own.amount, cur: own.cur } : (o.source === 'table' && chosen.iso && chosen.iso !== 'PL' ? L.dietaFor(chosen.iso) : null);
      let diem = null;
      if (rate) {
        diem = { iso: chosen.iso, cur: rate.cur, full: rate.amount, amount: round2(rate.amount * payFraction), fraction: payFraction, own: !!own };
        dietaBy[rate.cur] = round2((dietaBy[rate.cur] || 0) + diem.amount);
      } else if (o.source !== 'none' && abroad && chosen.iso && chosen.iso !== 'PL' && dietaMissing.indexOf(chosen.iso) < 0) dietaMissing.push(chosen.iso);
      if (abroad) { tax.abroadDays++; if (fraction === 1) tax.full++; else if (fraction === 1 / 2) tax.half++; else tax.third++; }
      tot.work += workMin; tot.avail += availMin; tot.unknown += unknownMin; tot.night += nightMin; tot.span += s.end - s.start;
      rows.push({ start: s.start, end: s.end, span: s.end - s.start, workMin, availMin, unknownMin, nightMin, open: stripGeo(open), close: stripGeo(close), abroad, diem });
    }

    // Days by the country where the shift CLOSED (end-of-shift place record first, border timeline as fallback). Only shifts count: periods without the card are not days.
    const closeDays = {};
    for (const r of rows) { const k = r.close.iso || r.open.iso || '?'; const e = closeDays[k] || (closeDays[k] = { days: 0, place: 0, border: 0 }); e.days++; if (r.close.src === 'place') e.place++; else e.border++; }
    const workH = tot.work / 60, availH = tot.avail / 60, nightH = tot.night / 60;
    // Overtime is settled per calendar month (norm = weekdays x 8 h) unless the driver gives one norm for the whole period.
    // Public holidays are not subtracted: enter the exact norm if the month has them.
    const buckets = new Map();
    rows.forEach(r => {
      const d = new Date(r.start * 60000), ym = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
      const key = o.nominal > 0 ? 'period' : ym;
      if (!buckets.has(key)) buckets.set(key, { ym: key, days: 0, workMin: 0, availMin: 0, nightMin: 0, y: d.getFullYear(), m: d.getMonth() });
      const b = buckets.get(key); b.days++; b.workMin += r.workMin; b.availMin += r.availMin; b.nightMin += r.nightMin;
    });
    const months = [...buckets.values()].map(b => {
      const nominal = o.nominal > 0 ? o.nominal : weekdaysInMonth(b.y, b.m) * 8, wh = b.workMin / 60, ah = b.availMin / 60, nh = b.nightMin / 60;
      const overH = Math.max(0, wh - nominal);
      const parts = { work: wh * hourly, avail: ah * hourly * o.availPct / 100, overtime: overH * hourly * 0.5, night: nh * nightRate };
      const m0 = new Date(b.y, b.m, 1).getTime() / 60000, m1 = new Date(b.y, b.m + 1, 1).getTime() / 60000;
      const partial = o.nominal <= 0 && ((Number.isFinite(from) && from > m0) || (Number.isFinite(to) && to < m1 - 1));
      return { ym: b.ym, days: b.days, workH: wh, availH: ah, nightH: nh, nominal, overH, partial, parts, total: parts.work + parts.avail + parts.overtime + parts.night };
    });
    const sum = k => months.reduce((n, m) => n + m.parts[k], 0);
    const parts = { work: sum('work'), avail: sum('avail'), overtime: sum('overtime'), night: sum('night') };
    const statutory = parts.work + parts.avail + parts.overtime + parts.night;
    const nominal = months.reduce((n, m) => n + m.nominal, 0), overH = months.reduce((n, m) => n + m.overH, 0);
    const days = shifts.length, dayPay = days * o.rate;
    const payableH = workH + availH * o.availPct / 100;
    const eurPLN = o.fx > 0 ? round2((dietaBy.EUR || 0) * o.fx) : null;
    // Contract lump sums (ryczalt) against what the card shows per calendar month. Overtime owed = every hour above the month norm at 150% (no 100% for nights/Sundays/holidays).
    // A component without a lump sum is not compared. A month with less than the lump sum gives nothing back, so only the shortfall counts.
    const flatSet = { avail: o.flatAvail > 0, night: o.flatNight > 0, over: o.flatOver > 0 };
    let flats = null;
    if (flatSet.avail || flatSet.night || flatSet.over) {
      const flat = { avail: o.flatAvail, night: o.flatNight, over: o.flatOver };
      const unit = { avail: hourly * o.availPct / 100, night: nightRate, over: hourly * 1.5 };
      const comp = {}, total = { short: 0 };
      for (const k of ['avail', 'night', 'over']) comp[k] = flatSet[k] ? { flat: flat[k], months: 0, owed: 0, paid: 0, short: 0, coverH: unit[k] > 0 ? flat[k] / unit[k] : null } : null;
      const perMonth = months.map(m => {
        const owed = { avail: m.parts.avail, night: m.parts.night, over: m.overH * hourly * 1.5 };
        const row = { ym: m.ym, partial: m.partial };
        for (const k of ['avail', 'night', 'over']) {
          if (!comp[k]) continue;
          const short = Math.max(0, owed[k] - flat[k]);
          row[k] = { owed: owed[k], flat: flat[k], short };
          comp[k].months++; comp[k].owed += owed[k]; comp[k].paid += flat[k]; comp[k].short += short; total.short += short;
        }
        return row;
      });
      flats = { comp, months: perMonth, short: total.short };
    }
    const flags = [];
    if (tot.unknown > 0) flags.push('unknown');
    if (mismatches) flags.push('geoMismatch');
    if (noGeo === shifts.length && shifts.length) flags.push('noGeo');
    else if (noGeo) flags.push('partialGeo');
    if (openShift) flags.push('openShift');
    if (months.some(m => m.partial)) flags.push('partialMonth');
    if (dietaMissing.length) flags.push('dietaMissing');
    if (o.rate > 0 && payableH > 0 && dayPay / payableH < hourly) flags.push('belowBaseline');
    return {
      opts: o, rules: { year: o.year, plMinimum: R.plMinimum, provisional: !!R.provisional },
      hourly, nightRate, shifts: rows, months,
      totals: { days, workH, availH, nightH, unknownH: tot.unknown / 60, nominal, overH, payableH },
      statutory: { total: statutory, parts },
      dnevka: { days, rate: o.rate, total: dayPay, effectiveHourly: payableH > 0 && o.rate > 0 ? dayPay / payableH : null, gap: o.rate > 0 ? dayPay - statutory : null },
      paid: o.paid === null ? null : { amount: o.paid, vsDnevka: o.rate > 0 ? o.paid - dayPay : null, vsStatutory: o.paid - statutory },
      dieta: { byCurrency: dietaBy, eurPLN, missing: dietaMissing },
      flats,
      closeDays, tax, mismatches, noGeo, openShift, flags
    };
  }

  /* "DE=49, FR 55 EUR, CH=88 CHF" (separated by new line, semicolon, or a comma before the next country code, so 510,5 stays a decimal comma) -> { rates, bad }. Currency defaults to EUR; the country is an ISO 3166 code. */
  function parseRates(text) {
    const rates = {}, bad = [];
    for (const tok of String(text || '').split(/[\n;]+|,\s*(?=[A-Za-z]{2}\b)/).map(x => x.trim()).filter(Boolean)) {
      const m = /^([A-Za-z]{2})\s*[=:\s]\s*(\d+(?:[.,]\d+)?)\s*([A-Za-z]{3})?$/.exec(tok);
      if (!m) { bad.push(tok); continue; }
      rates[m[1].toUpperCase()] = { amount: Number(m[2].replace(',', '.')), cur: (m[3] || 'EUR').toUpperCase() };
    }
    return { rates, bad };
  }

  function stripGeo(c) { return { iso: c.iso, code: c.code, src: c.src, manual: c.manual, mismatch: c.mismatch, borderIso: c.border ? c.border.iso : null }; }

  root.Pay = { DEFAULTS, compute, parseRates, mergeGeo, countryAt, borderAt, placeNear, weekdays, weekdaysInMonth };
  if (typeof module !== 'undefined') module.exports = root.Pay;
})(typeof globalThis !== 'undefined' ? globalThis : this);
