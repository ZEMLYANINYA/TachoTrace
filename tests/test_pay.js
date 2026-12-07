// Tests for the DDD payroll: geo parsing (engine.js), country/per-diem/night tables (legal.js), shift pay (pay.js).
// Run with a fixed zone: TZ=Europe/Warsaw node tests/test_pay.js assets
'use strict';
const path = require('path');
const dir = path.resolve(process.argv[2] || 'assets');
globalThis.Legal = require(path.join(dir, 'legal.js'));
const Tacho = require(path.join(dir, 'engine.js'));
const Pay = require(path.join(dir, 'pay.js'));
const L = globalThis.Legal;
let pass = 0, fail = 0;
const check = (n, g, w) => { const ok = JSON.stringify(g) === JSON.stringify(w); ok ? pass++ : fail++; console.log((ok ? 'PASS ' : 'FAIL ') + n + (ok ? '' : `\n     got : ${JSON.stringify(g)}\n     want: ${JSON.stringify(w)}`)); };
const near = (n, g, w, eps = 0.01) => { const ok = Math.abs(g - w) <= eps; ok ? pass++ : fail++; console.log((ok ? 'PASS ' : 'FAIL ') + n + (ok ? '' : ` got ${g} want ${w}`)); };

// ---- synthetic EF blocks (TLV: tag u16, kind u8, length u16) ----
const u32 = n => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255], u24 = n => [(n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const sec = (y, mo, d, h, mi) => Date.UTC(y, mo - 1, d, h, mi) / 1000;
function placeG2(ts, type, country, odo) { return [...u32(ts), type, country, 0, ...u24(odo), ...new Array(11).fill(0)]; }
function placeG1(ts, type, country, odo) { return [...u32(ts), type, country, 0, ...u24(odo)]; }
function crossing(ts, left, entered, odo) { return [left, entered, ...u32(ts), 0, 0, 0, 0, 0, 0, 0, 0, ...u24(odo)]; }
function efPlaces(records, size, slots, head) { const out = new Array(head + slots * size).fill(0); records.forEach((r, k) => out.splice(head + k * size, size, ...r)); return out.slice(0, head + slots * size); }
function file(parts) { const out = []; for (const [tag, kind, body] of parts) out.push(tag >> 8, tag & 255, kind, body.length >> 8, body.length & 255, ...body); return new Uint8Array(out); }
function blocksOf(bytes) { const b = []; let i = 0; while (i < bytes.length) { const len = bytes[i + 3] * 256 + bytes[i + 4]; b.push({ tag: bytes[i] * 256 + bytes[i + 1], kind: bytes[i + 2], offset: i + 5, length: len }); i += 5 + len; } return b; }
const geoOf = parts => { const f = file(parts); return Tacho.parseGeo(f, blocksOf(f)); };

console.log('== geo parsing (EF Places 0x0506, EF Border crossings 0x0528) ==');
{
  const recs = [placeG2(sec(2026, 5, 22, 10, 10), 0, 0x11, 793487), placeG2(sec(2026, 5, 22, 18, 38), 1, 0x0D, 793996), placeG2(sec(2026, 5, 21, 8, 0), 2, 0x28, 700000), placeG2(sec(2026, 5, 20, 8, 0), 9, 0x28, 1)];
  const g = geoOf([[0x0506, 2, efPlaces(recs, 21, 112, 2)]]);
  check('G2 places: 3 valid, bad entry type dropped, sorted by time', g.places.map(p => [p.type, p.country]), [[2, 0x28], [0, 0x11], [1, 0x0D]]);
  check('G2 place minutes + odometer', [g.places[1].at, g.places[1].odo], [sec(2026, 5, 22, 10, 10) / 60, 793487]);
  const g1 = geoOf([[0x0506, 0, efPlaces([placeG1(sec(2026, 5, 22, 10, 10), 0, 0x1A, 5)], 10, 112, 1)]]);
  check('G1 places (10-byte records, 1-byte pointer)', g1.places.map(p => [p.type, p.country]), [[0, 0x1A]]);
  const both = geoOf([[0x0506, 0, efPlaces([placeG1(sec(2026, 5, 22, 10, 10), 0, 0x1A, 5)], 10, 112, 1)], [0x0506, 2, efPlaces([placeG2(sec(2026, 5, 22, 10, 10), 0, 0x11, 5)], 21, 112, 2)]]);
  check('G2 preferred over G1', both.places.map(p => p.country), [0x11]);
  const cr = efPlaces([crossing(sec(2026, 5, 22, 14, 0), 0x11, 0x06, 100), crossing(sec(2026, 5, 22, 12, 0), 0x0D, 0x11, 50)], 17, 1120, 2);
  const gc = geoOf([[0x0528, 2, cr]]);
  check('border crossings sorted: left/entered', gc.crossings.map(c => [c.left, c.entered]), [[0x0D, 0x11], [0x11, 0x06]]);
  check('truncated/short block: no throw, empty geo', geoOf([[0x0506, 2, [1, 2, 3]], [0x0528, 2, [9, 9]]]), { places: [], crossings: [] });
  check('no geo blocks at all', geoOf([[0x0504, 2, [0, 0]]]), { places: [], crossings: [] });
}

console.log('\n== legal.js tables ==');
check('NationNumeric -> ISO', [0x28, 0x0D, 0x11, 0x1A, 0x01, 0x06, 0x0C, 0x2E].map(L.nationIso), ['PL', 'DE', 'FR', 'IT', 'AT', 'BE', 'CZ', 'SI']);
check('unknown nation code is null, not guessed', [0, 0xFF, 51, 200].map(L.nationIso), [null, null, null, null]);
check('per-diem table (Rozp. 29.01.2013): DE, FR, CH, DK', ['DE', 'FR', 'CH', 'DK'].map(c => L.dietaFor(c)), [{ amount: 49, cur: 'EUR', limit: 170 }, { amount: 55, cur: 'EUR', limit: 200 }, { amount: 88, cur: 'CHF', limit: 220 }, { amount: 446, cur: 'DKK', limit: 1430 }]);
check('no per-diem for PL / unknown', [L.dietaFor('PL'), L.dietaFor(null), L.dietaFor('XX')], [null, null, null]);
check('per-diem fraction: 8h=1/3, 8h01..11h59=1/2, 12h=full', [480, 481, 719, 720, 1440, 0].map(L.dietaFraction), [1 / 3, 1 / 2, 1 / 2, 1, 1, 0]);
check('rulesFor: 2026 final, 2027 provisional, unknown year falls back to 2026', [L.rulesFor(2026), L.rulesFor(2027).provisional, L.rulesFor(1999).plMinimum], [{ plMinimum: 4806, plZusFloor: 9420, provisional: false }, true, 4806]);
const at = (d, h, mi = 0) => new Date(2026, 2, d, h, mi).getTime() / 60000;
check('night 22-06: 21:00-23:00 -> 60 min', L.nightMinutes(at(10, 21), at(10, 23), 22, 6), 60);
check('night 22-06: across midnight 23:00-01:00 -> 120 min', L.nightMinutes(at(10, 23), at(11, 1), 22, 6), 120);
check('night 22-06: whole day -> 8 h', L.nightMinutes(at(10, 0), at(11, 0), 22, 6), 480);
check('night 21-05 (window not crossing the default)', L.nightMinutes(at(10, 0), at(11, 0), 21, 5), 480);
check('night: empty / reversed interval -> 0', [L.nightMinutes(at(10, 5), at(10, 5), 22, 6), L.nightMinutes(at(10, 9), at(10, 5), 22, 6)], [0, 0]);

console.log('\n== country at a shift edge ==');
const T0 = at(10, 6);
const geo1 = { places: [{ at: T0 + 1, type: 0, country: 0x0D }, { at: T0 + 600, type: 1, country: 0x11 }], crossings: [{ at: T0 - 300, left: 0x28, entered: 0x0D }, { at: T0 + 300, left: 0x0D, entered: 0x11 }] };
check('nominal begin record is used', [Pay.countryAt(geo1, T0, true).iso, Pay.countryAt(geo1, T0, true).src], ['DE', 'place']);
check('nominal end record is used and agrees with the border', [Pay.countryAt(geo1, T0 + 600, false).iso, Pay.countryAt(geo1, T0 + 600, false).mismatch], ['FR', false]);
const geoM = { places: [{ at: T0, type: 2, country: 0x1A }], crossings: [{ at: T0 - 100, left: 0x28, entered: 0x01 }] };
const cm = Pay.countryAt(geoM, T0, true);
check('manual place record loses to the GNSS border timeline; mismatch is flagged', [cm.iso, cm.src, cm.mismatch, cm.manual], ['AT', 'border', true, true]);
const geoN = { places: [{ at: T0, type: 0, country: 0x1A }], crossings: [{ at: T0 - 100, left: 0x28, entered: 0x01 }] };
const cn = Pay.countryAt(geoN, T0, true);
check('nominal place record wins over the border, but mismatch is flagged', [cn.iso, cn.src, cn.mismatch], ['IT', 'place', true]);
check('no place within the window: border timeline', [Pay.countryAt({ places: [{ at: T0 + 500, type: 0, country: 0x1A }], crossings: geoM.crossings }, T0, true).src], ['border']);
check('no geo at all', Pay.countryAt({ places: [], crossings: [] }, T0, true).src, 'none');
check('before the first crossing: the country that was left', Pay.borderAt([{ at: 100, left: 0x28, entered: 0x0D }], 50), 0x28);
check('end record must be an odd type', Pay.placeNear([{ at: T0, type: 0, country: 1 }], T0, false), null);
check('mergeGeo removes duplicates and keeps order', Pay.mergeGeo([{ places: [{ at: 2, type: 0, country: 1 }], crossings: [] }, { places: [{ at: 2, type: 0, country: 1 }, { at: 1, type: 1, country: 1 }], crossings: [] }]).places.map(p => p.at), [1, 2]);

console.log('\n== pay.js: one month, hand-computed ==');
// Shift 1: 2026-03-10 06:00-18:30 (12.5 h), drive 6h + work 4h, availability 1h, one work segment 22:00-23:00 is in another shift.
const mk = (start, end, drive, work, avail, segs, extra = {}) => ({ start, end, closed: true, drive: drive * 60, work: work * 60, availability: avail * 60, unknown: 0, segs, ...extra });
const s1 = mk(at(10, 6), at(10, 18, 30), 6, 4, 1, [{ t: 'drive', a: at(10, 6), b: at(10, 12) }, { t: 'work', a: at(10, 12), b: at(10, 16) }, { t: 'availability', a: at(10, 16), b: at(10, 17) }]);
// Shift 2: 2026-03-12 20:00-04:00 (8 h), drive 5h + work 3h; night 22-06 covers 22:00-04:00 = 6 h.
const s2 = mk(at(12, 20), at(13, 4), 5, 3, 0, [{ t: 'drive', a: at(12, 20), b: at(13, 1) }, { t: 'work', a: at(13, 1), b: at(13, 4) }]);
const geo = { places: [{ at: s1.start, type: 0, country: 0x0D }, { at: s1.end, type: 1, country: 0x11 }, { at: s2.start, type: 0, country: 0x11 }, { at: s2.end, type: 1, country: 0x28 }], crossings: [] };
const base = { shifts: [s1, s2], geo, from: at(1, 0), to: at(31, 23, 59), opts: { year: 2026, rate: 350, baseHourly: 30, fx: 4, nominal: 0 } };
const r = Pay.compute(base);
check('2 shifts, 18 work h, 1 availability h, 6 night h', [r.totals.days, r.totals.workH, r.totals.availH, r.totals.nightH], [2, 18, 1, 6]);
check('March 2026 norm = 22 weekdays x 8 = 176 h, no overtime', [r.months.length, r.months[0].nominal, r.months[0].overH], [1, 176, 0]);
near('statutory work = 18 h x 30', r.statutory.parts.work, 540);
near('availability = 1 h x 30 x 60%', r.statutory.parts.avail, 18);
near('night = 6 h x (4806/168) x 20%', r.statutory.parts.night, 6 * 4806 / 168 * 0.2);
near('statutory total', r.statutory.total, 540 + 18 + 6 * 4806 / 168 * 0.2);
near('day rate total 2 x 350', r.dnevka.total, 700);
near('day rate minus statutory', r.dnevka.gap, 700 - r.statutory.total);
near('effective hourly = 700 / (18 + 0.6)', r.dnevka.effectiveHourly, 700 / 18.6);
check('countries: shift 1 DE -> FR, shift 2 FR -> PL', r.shifts.map(s => [s.open.iso, s.close.iso]), [['DE', 'FR'], ['FR', 'PL']]);
check('per-diem by closing country: shift 1 FR 12.5 h -> full 55, shift 2 PL -> none', r.shifts.map(s => s.diem && s.diem.amount), [55, null]);
check('per-diem EUR total and PLN at fx 4', [r.dieta.byCurrency.EUR, r.dieta.eurPLN], [55, 220]);
const ro = Pay.compute({ ...base, opts: { ...base.opts, dietaBy: 'open' } });
near('per-diem by opening country: DE 49 full + FR 55 x 1/2 (8 h = 1/3)', ro.dieta.byCurrency.EUR, 49 + 55 / 3);
check('days abroad for the tax block (shift 1 full, shift 2 touched FR at 8 h = 1/3)', [r.tax.abroadDays, r.tax.full, r.tax.half, r.tax.third], [2, 1, 0, 1]);
check('days by the country where the shift closed (end-of-shift place records)', r.closeDays, { FR: { days: 1, place: 1, border: 0 }, PL: { days: 1, place: 1, border: 0 } });
check('no flags in the clean case', r.flags, []);

console.log('\n== pay.js: overtime, flags, edge cases ==');
const rn = Pay.compute({ ...base, opts: { ...base.opts, nominal: 10 } });
near('norm 10 h for the period: 8 h over, premium 8 x 30 x 50%', rn.statutory.parts.overtime, 120);
check('explicit norm gives one bucket', rn.months.length, 1);
check('partial month is flagged', Pay.compute({ ...base, from: at(11, 0) }).flags, ['partialMonth']);
const rOpen = Pay.compute({ ...base, shifts: [s1, { ...s2, closed: false }] });
check('open shift is not counted and flagged', [rOpen.totals.days, rOpen.flags.includes('openShift')], [1, true]);
const rUnk = Pay.compute({ ...base, shifts: [{ ...s1, unknown: 90 }] });
check('unknown minutes are reported and flagged, never paid', [rUnk.totals.unknownH, rUnk.flags.includes('unknown'), rUnk.statutory.parts.work], [1.5, true, 300]);
check('closeDays: border fallback is counted separately, no-geo shifts go under ?', [Pay.compute({ ...base, geo: { places: [], crossings: [{ at: s1.start - 10, left: 0x28, entered: 0x0D }] } }).closeDays.DE, Pay.compute({ ...base, geo: { places: [], crossings: [] } }).closeDays['?'].days], [{ days: 2, place: 0, border: 2 }, 2]);
check('no geo: shifts still priced, flagged noGeo', Pay.compute({ ...base, geo: { places: [], crossings: [] } }).flags, ['noGeo']);
check('mismatch counted', Pay.compute({ ...base, geo: { places: geo.places.map(p => ({ ...p, type: p.type + 2 })), crossings: [{ at: s1.start - 10, left: 0x28, entered: 0x01 }] } }).flags.includes('geoMismatch'), true);
check('country without a reference rate is reported (HR is in the table, MT is not)', Pay.compute({ ...base, geo: { places: [{ at: s1.start, type: 0, country: 0x21 }, { at: s1.end, type: 1, country: 0x21 }], crossings: [] } }).dieta.missing, ['MT']);
check('day rate below the statutory hourly baseline is flagged', Pay.compute({ ...base, opts: { ...base.opts, rate: 100 } }).flags.includes('belowBaseline'), true);
check('no day rate: no comparison', [Pay.compute({ ...base, opts: { ...base.opts, rate: 0 } }).dnevka.gap, Pay.compute({ ...base, opts: { ...base.opts, rate: 0 } }).dnevka.effectiveHourly], [null, null]);
near('paid minus day rate', Pay.compute({ ...base, opts: { ...base.opts, paid: 900 } }).paid.vsDnevka, 200);
check('empty period', Pay.compute({ ...base, from: at(20, 0) }).shifts, []);
check('hourly default = minimum wage / 168 h', Pay.compute({ ...base, opts: { year: 2026 } }).hourly, 4806 / 168);
check('2027 rules are provisional', Pay.compute({ ...base, opts: { ...base.opts, year: 2027 } }).rules, { year: 2027, plMinimum: 4950, provisional: true });
check('garbage options fall back to defaults, no NaN', Number.isFinite(Pay.compute({ ...base, opts: { rate: 'x', availPct: '', baseHourly: null } }).statutory.total), true);

console.log('\n== employer meal-cost compensation: own rates ==');
check('parseRates: ISO, separators, decimal comma, currency', Pay.parseRates('de=49, FR 55.5 EUR;CH=88 CHF\nSE: 510,5 SEK'), { rates: { DE: { amount: 49, cur: 'EUR' }, FR: { amount: 55.5, cur: 'EUR' }, CH: { amount: 88, cur: 'CHF' }, SE: { amount: 510.5, cur: 'SEK' } }, bad: [] });
check('parseRates: junk is reported, not guessed', Pay.parseRates('DE=abc; 49; Germany=49; FR=55').bad, ['DE=abc', '49', 'Germany=49']);
check('parseRates: empty input', Pay.parseRates(''), { rates: {}, bad: [] });
const own = { FR: { amount: 60, cur: 'EUR' }, PL: { amount: 100, cur: 'PLN' } };
const rOwn = Pay.compute({ ...base, opts: { ...base.opts, source: 'own', rates: own } });
check('own rates only: shift 1 closes in FR (12.5 h = full 60), shift 2 closes in PL (own PL rate, 8 h = 1/3)', rOwn.shifts.map(x => [x.diem.amount, x.diem.cur, x.diem.own]), [[60, 'EUR', true], [33.33, 'PLN', true]]);
check('own rates: byCurrency keeps currencies apart', [rOwn.dieta.byCurrency.EUR, rOwn.dieta.byCurrency.PLN], [60, 33.33]);
check('own-only mode: a country without an own rate is reported, the table is not used', Pay.compute({ ...base, opts: { ...base.opts, source: 'own', rates: { DE: { amount: 50, cur: 'EUR' } } } }).dieta.missing, ['FR']);
check('own rate overrides the reference table in table mode', Pay.compute({ ...base, opts: { ...base.opts, source: 'table', rates: { FR: { amount: 70, cur: 'EUR' } } } }).shifts[0].diem.amount, 70);
const rFull = Pay.compute({ ...base, opts: { ...base.opts, dietaBy: 'open', fraction: 'full' } });
check('full-rate mode: every shift gets the whole rate (DE 49 + FR 55), tax buckets still follow shift length', [rFull.dieta.byCurrency.EUR, rFull.tax.third], [104, 1]);
check('table mode never charges PL', Pay.compute({ ...base, geo: { places: [{ at: s1.start, type: 0, country: 0x28 }, { at: s1.end, type: 1, country: 0x28 }], crossings: [] } }).shifts[0].diem, null);

console.log('\n== contract mode: basic salary, lump sums (ryczalt), meals by receipts ==');
const rb = Pay.compute({ ...base, opts: { year: 2026, baseSalary: 4200, nominal: 0 } });
check('hourly rate from the monthly basic pay: 4200 / 168 = 25', rb.hourly, 25);
check('explicit hourly rate wins over the monthly basic pay', Pay.compute({ ...base, opts: { ...base.opts, baseSalary: 4200 } }).hourly, 30);
check('no lump sums: no comparison block', r.flats, null);
// March fixture: 1 h availability (60% of 30 = 18), 6 night h (4806/168 x 20% = 5.7214 each), no overtime (176 h norm).
const rf = Pay.compute({ ...base, opts: { ...base.opts, flatAvail: 600, flatNight: 100, flatOver: 250 } });
near('lump sum covers availability: shortfall 0 (18 owed vs 600)', rf.flats.comp.avail.short, 0);
near('availability owed 18', rf.flats.comp.avail.owed, 18);
near('night owed 6 x 5.7214', rf.flats.comp.night.owed, 6 * 4806 / 168 * 0.2);
check('night and overtime covered too: total shortfall 0', rf.flats.short, 0);
near('coverage: 600 / (30 x 60%) = 33.3 availability hours a month', rf.flats.comp.avail.coverH, 600 / 18);
near('coverage: 250 / (30 x 1.5) = 5.56 overtime hours a month', rf.flats.comp.over.coverH, 250 / 45);
// Small lump sums with an explicit norm of 10 h: 8 h overtime x 30 x 1.5 = 360 owed vs 250 flat -> 110 short; availability 18 vs 10 -> 8 short; night 34.33 vs 5 -> 29.33 short.
const rs = Pay.compute({ ...base, opts: { ...base.opts, nominal: 10, flatAvail: 10, flatNight: 5, flatOver: 250 } });
near('overtime shortfall = 360 - 250', rs.flats.comp.over.short, 110);
near('availability shortfall = 18 - 10', rs.flats.comp.avail.short, 8);
near('night shortfall = 6 x 5.7214 - 5', rs.flats.comp.night.short, 6 * 4806 / 168 * 0.2 - 5);
near('total shortfall is the sum of the three', rs.flats.short, 110 + 8 + (6 * 4806 / 168 * 0.2 - 5));
check('only set components are compared', Pay.compute({ ...base, opts: { ...base.opts, flatOver: 250 } }).flats.comp, { avail: null, night: null, over: { flat: 250, months: 1, owed: 0, paid: 250, short: 0, coverH: 250 / 45 } });
check('a month below the lump sum gives nothing back (shortfall never negative)', rf.flats.months[0].over.short, 0);
const twoMonths = Pay.compute({ ...base, shifts: [s1, { ...s2, start: at(12, 20) + 31 * 1440, end: at(13, 4) + 31 * 1440 }], to: at(30, 23, 59) + 31 * 1440, opts: { ...base.opts, flatOver: 250 } });
check('lump sum is counted per calendar month', twoMonths.flats.comp.over.months, 2);
const rNone = Pay.compute({ ...base, opts: { ...base.opts, source: 'none', rates: own } });
check('meals "by receipts": no per-day compensation even with rates typed in', [rNone.shifts.map(x => x.diem), rNone.dieta.byCurrency.EUR, rNone.dieta.missing, rNone.flags.includes('dietaMissing')], [[null, null], 0, [], false]);
check('meals "by receipts": days abroad for the tax block are still counted', [rNone.tax.abroadDays, rNone.tax.full, rNone.tax.third], [2, 1, 1]);
check('garbage lump sums fall back to none', Pay.compute({ ...base, opts: { ...base.opts, flatAvail: 'x', flatNight: -5 } }).flats, null);

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
