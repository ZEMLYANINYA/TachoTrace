// Tests for records.js (EF_VehiclesUsed 0x0505, EF_Places 0x0506) on hand-built TLV files.
// Usage: node tests/test_records.js assets/records.js
'use strict';
const path = require('path');
const Rec = require(path.resolve(process.argv[2]));
let pass = 0, fail = 0;
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : fail++;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n     got : ' + JSON.stringify(got) + '\n     want: ' + JSON.stringify(want)));
}
const be = (v, n) => { const o = []; for (let i = n - 1; i >= 0; i--) o.push(Math.floor(v / 2 ** (8 * i)) & 255); return o; };
const s24 = v => be(v < 0 ? v + 0x1000000 : v, 3);
const str = (s, n) => { const o = [...s].map(c => c.charCodeAt(0)); while (o.length < n) o.push(0); return o.slice(0, n); };
const T = (iso) => Date.parse(iso) / 1000;
const block = (tag, kind, data) => [...be(tag, 2), kind, ...be(data.length, 2), ...data];
const file = (...bl) => new Uint8Array(bl.flat());
const EMPTY = n => new Array(n).fill(0);

const veh = (g2, o) => [...be(o.b, 3), ...be(o.e, 3), ...be(o.first, 4), ...be(o.last, 4), o.nation, 1, ...str(o.plate, 13), ...be(o.counter || 0, 2), ...(g2 ? str(o.vin || '', 17) : [])];
const plc = (g2, o) => [...be(o.t, 4), o.type, o.country, o.region || 0, ...be(o.odo, 3), ...(g2 ? [...be(o.gt, 4), o.acc || 0, ...s24(o.lat), ...s24(o.lon)] : [])];

console.log('== vehicles used ==');
const v1 = veh(false, { b: 100000, e: 100450, first: T('2026-11-20T06:00:00Z'), last: T('2026-11-20T19:30:00Z'), nation: 0x28, plate: 'WX12345', counter: 7 });
const v2 = veh(true, { b: 100450, e: 100900, first: T('2026-11-21T05:00:00Z'), last: T('2026-11-21T18:00:00Z'), nation: 0x28, plate: 'WX12345', vin: 'WSMXXXXXXXXXXXXXX' });
let R = Rec.parse(file(block(0x0505, 0, [0, 1, ...v1, ...EMPTY(31), ...EMPTY(31)])));
check('G1: pointer 2 + 3 slots, empty slots skipped', R.vehicles.length, 1);
check('G1 fields', R.vehicles.map(x => [x.plate, x.nation.alpha, x.odoBegin, x.odoEnd, x.first, x.last, x.counter, x.vin, x.gen]),
  [['WX12345', 'PL', 100000, 100450, T('2026-11-20T06:00:00Z') / 60, T('2026-11-20T19:30:00Z') / 60, 7, null, 1]]);
R = Rec.parse(file(block(0x0505, 2, [0, 1, ...v1.concat(str('WSMAAAAAAAAAAAAAA', 17)), ...v2, ...EMPTY(48)])));
check('G2: 48 B records with VIN', R.vehicles.map(x => [x.plate, x.vin, x.gen]), [['WX12345', 'WSMAAAAAAAAAAAAAA', 2], ['WX12345', 'WSMXXXXXXXXXXXXXX', 2]]);
check('Gen2 block wins over Gen1 in the same file', Rec.parse(file(block(0x0505, 0, [0, 0, ...v1]), block(0x0505, 2, [0, 0, ...v2]))).vehicles.map(x => x.gen), [2]);
check('block length not matching the record size is reported, not guessed', Rec.parse(file(block(0x0505, 0, [0, 0, ...v1, 9]))).notes.length, 1);

console.log('\n== places ==');
const lat = 5214.3 * 10, lon = 2101.5 * 10; // 52 deg 14.3' N, 21 deg 01.5' E (Warsaw area)
const p1 = plc(false, { t: T('2026-11-20T05:55:00Z'), type: 2, country: 0x28, region: 0, odo: 100000 });
const p2 = plc(true, { t: T('2026-11-20T19:35:00Z'), type: 3, country: 0x2E, odo: 100450, gt: T('2026-11-20T19:34:10Z'), acc: 12, lat, lon });
R = Rec.parse(file(block(0x0506, 0, [3, ...p1, ...EMPTY(10)])));
check('G1: 1-byte pointer detected from the length, empty slot skipped', [R.places.length, R.places[0].type, R.places[0].country.alpha, R.places[0].odo, R.places[0].gnss], [1, 2, 'PL', 100000, null]);
R = Rec.parse(file(block(0x0506, 2, [0, 1, ...p2, ...EMPTY(21)])));
check('G2 with a 2-byte pointer', [R.places.length, R.notes], [1, []]);
check('code 0x2E is Slovenia (SLO), not Turkmenistan', R.places[0].country, { code: 0x2E, alpha: 'SLO', name: 'Slovenia' });
check('GNSS: time, accuracy, DDMM.M x10 -> degrees', [R.places[0].gnss.accuracy, R.places[0].gnss.known, +R.places[0].gnss.lat.toFixed(5), +R.places[0].gnss.lon.toFixed(5)],
  [12, true, +(52 + 14.3 / 60).toFixed(5), +(21 + 1.5 / 60).toFixed(5)]);
check('G2 with a 1-byte pointer too', Rec.parse(file(block(0x0506, 2, [0, ...p2]))).places.length, 1);
const west = plc(true, { t: T('2026-11-21T10:00:00Z'), type: 0, country: 0x11, odo: 1, gt: T('2026-11-21T10:00:00Z'), lat: -4350.5 * 10 + 0, lon: -306.2 * 10 });
R = Rec.parse(file(block(0x0506, 2, [0, 1, ...west])));
check('negative values keep their sign (S / W)', [+R.places[0].gnss.lat.toFixed(4), +R.places[0].gnss.lon.toFixed(4)], [-(43 + 50.5 / 60).toFixed(4) * 1, -(3 + 6.2 / 60).toFixed(4) * 1]);
const unk = plc(true, { t: T('2026-11-21T11:00:00Z'), type: 1, country: 0x0D, odo: 2, gt: T('2026-11-21T11:00:00Z'), lat: 0x7FFFFF, lon: 0x7FFFFF });
R = Rec.parse(file(block(0x0506, 2, [0, 1, ...unk])));
check('0x7FFFFF = position unknown, not a coordinate', [R.places[0].gnss.known, R.places[0].gnss.lat, R.places[0].gnss.lon], [false, null, null]);
const bad = plc(true, { t: T('2026-11-21T12:00:00Z'), type: 1, country: 0x0D, odo: 3, gt: T('2026-11-21T12:00:00Z'), lat: 5299.9 * 10, lon: 1000 });
R = Rec.parse(file(block(0x0506, 2, [0, 1, ...bad])));
check('minutes >= 60 are flagged bad, not converted', [R.places[0].gnss.known, R.places[0].gnss.bad], [false, true]);
check('slot with time 0xFFFFFFFF or before 1997 is empty', Rec.parse(file(block(0x0506, 0, [0, ...plc(false, { t: 0xFFFFFFFF, type: 1, country: 1, odo: 1 }), ...plc(false, { t: 1000, type: 1, country: 1, odo: 1 })]))).places.length, 0);
check('unknown nation code is kept as a code, never a guessed name', Rec.parse(file(block(0x0506, 0, [0, ...plc(false, { t: T('2026-11-20T05:55:00Z'), type: 0, country: 0x77, odo: 1 })]))).places[0].country, { code: 0x77, alpha: null, name: null });

console.log('\n== robustness ==');
check('empty / garbage input does not throw', [Rec.parse(new Uint8Array(0)).places.length, Rec.parse(new Uint8Array([1, 2, 3])).notes.length, Rec.parse(null).vehicles.length], [0, 1, 0]);
check('truncated TLV is reported', Rec.parse(file(block(0x0506, 0, [0, ...p1]).slice(0, 9))).notes.length, 1);

console.log('\n== merge of several downloads ==');
const a = Rec.parse(file(block(0x0505, 0, [0, 1, ...v1]), block(0x0506, 2, [0, 1, ...p2])));
const b = Rec.parse(file(block(0x0505, 2, [0, 1, ...veh(true, { b: 100000, e: 100450, first: T('2026-11-20T06:00:00Z'), last: T('2026-11-20T20:00:00Z'), nation: 0x28, plate: 'WX12345', vin: 'WSMAAAAAAAAAAAAAA' })]), block(0x0506, 2, [0, 1, ...p2])));
const M = Rec.merge([a, b]);
check('same vehicle stint and same place are not duplicated; the later last-use wins', [M.vehicles.length, M.vehicles[0].last, M.places.length], [1, T('2026-11-20T20:00:00Z') / 60, 1]);

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
