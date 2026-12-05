// READ-ONLY probe: feeds synthetic golden scenarios (docs/EU_COMPLIANCE_BASELINE.md §12) into assets/shifts.js
// and prints what the code ACTUALLY reports. It judges nothing; docs/RULE_COVERAGE.md compares output with expectations.
// Usage: TZ=Europe/Warsaw node tools/rule_probe.js [path/to/shifts.js]
'use strict';
const path = require('path');
const S = require(path.resolve(process.argv[2] || 'assets/shifts.js'));
const H = 60, DAY = 1440;
function days(startDate, list) {
  const out = new Map(); let m = Date.parse(startDate + 'T00:00:00Z') / 60000;
  for (const [t, len, extra] of list) {
    let a = m; const b = m + len;
    while (a < b) {
      const d0 = Math.floor(a / DAY) * DAY, e = Math.min(b, d0 + DAY), key = new Date(d0 * 60000).toISOString().slice(0, 10);
      if (!out.has(key)) out.set(key, { date: key, intervals: [] });
      out.get(key).intervals.push({ a: a - d0, b: e - d0, t, ...(extra || {}) });
      a = e;
    }
    m = b;
  }
  return [...out.values()];
}
const run = (start, list, dl) => S.analyze(S.timeline(days(start, list), dl));
const viol = A => A.issues.filter(i => i.level === 'violation').map(i => i.code);
const all = A => A.issues.map(i => i.level[0] + ':' + i.code);
const W = ['rest', 48 * H];                 // regular weekly rest before the scenario
const MON = '2026-11-02';                   // a Monday
const D = (n) => ['drive', n], R = (n) => ['rest', n], K = (n) => ['work', n], P = (n) => ['availability', n];
const out = [];
const p = (id, what, A, extra) => out.push({ id, what, violations: viol(A), issues: all(A), shifts: A.shifts.map(s => ({ d: s.drive, rs: s.restStatus, ext: !!s.extended })), ...(extra || {}) });

// ---- BR (art. 7)
p('T01', '4:30 drive, 45 rest, drive on', run(MON, [W, D(270), R(45), D(60), R(700), D(1)]));
p('T02', '4:31 drive no break', run(MON, [W, D(271), R(700), D(1)]));
p('T03', '2:00, 15, 2:30, 30, drive on', run(MON, [W, D(120), R(15), D(150), R(30), D(60), R(700), D(1)]));
p('T04', '30 then 15 after 4:30 total', run(MON, [W, D(150), R(30), D(120), R(15), D(10), R(700), D(1)]));
p('T05', '4:30, 30 min work(hammers), drive on', run(MON, [W, D(270), K(30), D(10), R(700), D(1)]));
p('T06', '4:30, 45 min POA, drive on', run(MON, [W, D(270), P(45), D(10), R(700), D(1)]));
p('T07', 'crew 45 min as break (crew flag on rest)', run(MON, [W, D(270), ['availability', 45, { crew: true }], D(10), R(700), D(1)]));
// ---- DR (art. 6)
p('T08a', '9:00 exactly', run(MON, [W, D(270), R(45), D(270), R(700), D(1)]));
p('T08b', '9:01 (1st extension, two proper breaks)', run(MON, [W, D(270), R(45), D(270), R(45), D(1), R(700), D(1)]));
{ const x = [D(270), R(45), D(270), R(45), D(1), R(660)]; p('T09', '3 extensions in one week', run(MON, [W, ...x, ...x, ...x, D(1)])); }
p('T10a', '10:00 exactly', run(MON, [W, D(270), R(45), D(270), R(45), D(60), R(700), D(1)]));
p('T10b', '10:01', run(MON, [W, D(270), R(45), D(270), R(45), D(61), R(700), D(1)]));
// helpers: drv(n) splits driving so that art. 7 is respected (270 + 45 + rest of it)
const drv = n => n > 270 ? [D(270), R(45), D(n - 270)] : [D(n)];
const shiftsOf = (n, last, tail = 1) => { const l = []; for (let i = 0; i < n; i++) l.push(D(270), R(45), D(270), R(660)); if (last) l.push(...drv(last), R(700)); if (tail) l.push(D(1)); return l; };
// week scenarios start at Monday 00:00 UTC WITHOUT a leading rest, so they stay inside one fixed week
p('T11a', 'week 56:00 exactly (6x9:00 + 2:00)', run(MON, shiftsOf(6, 120, 0)), { weeks: run(MON, shiftsOf(6, 120, 0)).weeks.map(w => w.drive) });
p('T11b', 'week 56:01', run(MON, shiftsOf(6, 121, 0)), { weeks: run(MON, shiftsOf(6, 121, 0)).weeks.map(w => w.drive) });
for (const extra of [0, 1]) {
  // week 1 = 56:00; weekly rest 45 h; week 2 = 34:00 (+extra)
  const wk2 = [D(270), R(45), D(270), R(660), D(270), R(45), D(270), R(660), D(270), R(45), D(270), R(660)]; // 27:00
  const need = 2040 + extra - 1620 - 1; // minus the trailing D(1) // 7:00 (+extra) left for week 2
  const A = run(MON, [...shiftsOf(6, 120, 0), R(2700), ...wk2, ...drv(need), R(700), D(1)]);
  p('T12' + (extra ? 'b' : 'a'), 'week1 56:00 + week2 34:00(+' + extra + ')', A, { weeks: A.weeks.map(w => [w.drive, w.fortnight]) });
}
{ const B = run('2026-11-08', [R(22 * H), D(200)]); p('T13', 'drive across Sun/Mon (starts Sun 22:00)', B, { weeks: B.weeks.map(w => w.drive) }); }
// ---- REST (art. 8)
p('T14', 'rest 11 h within 24h window', run(MON, [W, D(270), R(45), D(270), K(180), R(11 * H), D(1)]));
p('T15', 'rest 9 h within window', run(MON, [W, D(270), R(45), D(270), K(300), R(9 * H), D(1)]));
p('T16', 'rest 11 h but only 8:59 inside the 24h window', run(MON, [W, D(100), K(1440 - 539 - 100), R(11 * H), D(1)]));
p('T17', '3 h + 9 h split, both in window', run(MON, [W, D(270), R(45), D(100), R(3 * H), K(60), D(100), R(9 * H), D(1)]));
p('T18', '9 h then 3 h (wrong order)', run(MON, [W, D(270), R(45), D(100), R(9 * H), D(100), R(3 * H), D(60), R(11 * H), D(1)]));
{ const l = [W]; for (let i = 0; i < 4; i++) l.push(...drv(370), R(9 * H)); l.push(D(1)); p('T19', '4th reduced daily rest between weekly rests', run(MON, l)); }
{ const l = []; for (let i = 0; i < 4; i++) l.push(D(100), R(9 * H)); l.push(D(100), R(9 * H), D(1));
  p('T20', 'reduced counter across Monday (start Sun 2026-11-08, 5 reduced)', run('2026-11-08', l)); }
p('T21', '30h window with crew: no crew input exists', run(MON, [W, D(270), R(45), D(270), K(60), R(9 * H), D(1)]), { note: 'no crew-confirmation input' });
// ---- WR (art. 8(6) et seq.)
function weeklyBoundary(extra) { // regular weekly, then work until weekly #2 starts exactly 144h (+extra) after the first ended
  const until = 6 * DAY + extra, l = [['rest', 2700]]; let used = 0;
  while (until - used > 900 + 540) { l.push(...drv(200), R(700)); used += 200 + 700 + (200 > 270 ? 45 : 0); }
  const left = until - used; l.push(...drv(left > 0 ? Math.min(left, 270) : 1)); if (left > 270) l.push(K(left - 270)); // work filler: consecutive rests would merge
  l.push(R(2700), D(1)); return l;
}
{ const A = run('2026-11-01', weeklyBoundary(0)), B = run('2026-11-01', weeklyBoundary(1));
  const gapOf = X => { const w = X.rests.filter(r => r.kind.startsWith('weekly')); return w.length > 1 ? w[1].a - w[0].b : null; };
  p('T23a', 'weekly #2 starts exactly 144h after #1', A, { gapMin: gapOf(A) });
  p('T23b', 'weekly #2 starts 144h + 1 min', B, { gapMin: gapOf(B) }); }
{ const A = run(MON, [R(1440), D(100), R(700), D(100), R(2700), D(1)]); p('T24', 'reduced weekly 24h -> compensation recorded?', A, { comp: A.rests.map(r => r.compensation ?? null), kinds: A.rests.map(r => r.kind) }); }
{ const A = run('2026-11-08', [R(2700), D(100)]); p('T26', 'weekly rest across Monday -> assigned to one week?', A, { weekKeys: Object.keys(A.weeks[0] || {}) }); }
p('T27', '2 reduced weeklies abroad (needs country/enterprise input)', run(MON, [R(1440), D(100), R(700), D(100), R(1440), D(1)]), { note: 'no country/enterprise input' });
// ---- gaps / unknown (T38): day records are complete 00:00-24:00 like real cards (filler = rest until midnight)
{ const b1 = days('2026-11-02', [D(100), R(9 * H), D(100), R(9 * H), D(100), R(9 * H), D(100), R(1440 * 3 - 4 * 100 - 3 * 540)]);
  const b2 = days('2026-11-09', [D(100), R(9 * H), D(100), R(1440 * 2 - 200 - 540)]);       // 2026-11-05..08 missing (4 days)
  const A = S.analyze(S.timeline(b1.concat(b2)));
  p('T38a', 'DATA GAP of 4 days between records; 3 reduced before it, more after', A, { rests: A.rests.map(r => ({ kind: r.kind, len: r.len, unknown: r.unknown })), reducedNo: A.shifts.map(s => s.reducedNo ?? null) }); }
{ const b1 = days('2026-11-02', [D(100), R(9 * H), D(100), R(9 * H), D(100), R(9 * H), D(100), R(1440 * 3 - 4 * 100 - 3 * 540)]);
  const b2 = days('2026-11-06', [D(100), R(9 * H), D(100), R(9 * H), D(100), R(1440 * 2 - 300 - 1080)]); // 1-day gap (2026-11-05) only
  const A = S.analyze(S.timeline(b1.concat(b2)));
  p('T38b', 'DATA GAP of 1 day (24h unknown) between 3 reduced and 3 more', A, { rests: A.rests.map(r => ({ kind: r.kind, len: r.len, unknown: r.unknown })), reducedNo: A.shifts.map(s => s.reducedNo ?? null) }); }
// ---- T39 open rest
{ const A = run(MON, [W, D(270), R(45), D(270), R(8 * H)], Date.parse('2026-11-02T00:00:00Z') + (2880 + 270 + 45 + 270 + 480) * 60000);
  p('T39', 'open 9h rest, download after 8h', A, { state: A.state && A.state.mode }); }
// ---- T40 DST (Europe/Warsaw, 2026-03-29 02:00->03:00)
{ const dl = S.localDays(S.timeline(days('2026-03-28', [R(2 * DAY)]))); out.push({ id: 'T40', what: 'local day length on DST change (TZ=' + (process.env.TZ || 'default') + ')', lens: dl.map(d => d.len), note: 'UTC timeline durations unaffected' }); }
// ---- T37 duplicate files
{ const f1 = { days: days('2026-11-02', [R(1440), D(100), R(1340)]), downloadedAt: 1000, order: 1 }, f2 = { days: days('2026-11-02', [R(1440), D(100), R(1340)]), downloadedAt: 2000, order: 2 };
  const m = S.mergeFiles([f1, f2]); out.push({ id: 'T37', what: 'identical overlapping downloads', mergedDays: m.days.length, driveTotal: m.days.reduce((n, d) => n + S.sums(d.intervals).drive, 0) }); }
{ const f1 = { days: days('2026-11-02', [R(1440), D(100), R(1340)]), downloadedAt: 1000, order: 1 }, f2 = { days: days('2026-11-02', [R(1440), D(300), R(1140)]), downloadedAt: 2000, order: 2 };
  const m = S.mergeFiles([f1, f2]); out.push({ id: 'T38c', what: 'two downloads disagree on the same date', pickedDrive: S.sums(m.days[1].intervals).drive, conflictFlag: m.conflicts ?? 'none in API' }); }
console.log(JSON.stringify(out, null, 1));
