// Tests for shifts.js (work periods between daily/weekly rests, 561/2006 checks).
// Usage: TZ=Europe/Warsaw node test_shifts.js assets/shifts.js [assets/engine.js real.ddd expect.json]
// The optional real-card check is for local personal fixtures only; they never go into the repository.
'use strict';
const path = require('path');
const S = require(path.resolve(process.argv[2]));
let pass = 0, fail = 0;
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : fail++;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n     got : ' + JSON.stringify(got) + '\n     want: ' + JSON.stringify(want)));
}
const H = 60, DAY = 1440;
// Build UTC day records from a flat activity list starting at date 00:00 UTC.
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
const kinds = A => A.shifts.map(s => s.restStatus);
const codes = A => A.issues.filter(i => i.level === 'violation').map(i => i.code);
const W = ['rest', 48 * H]; // start every scenario after a regular weekly rest

console.log('== shifts are cut by rests, not by calendar days ==');
let A = run('2026-11-02', [W, ['work', 2 * H], ['rest', 9 * H], ['work', 1 * H], ['rest', 11 * H], ['drive', 1]]);
check('two shifts inside one calendar day', A.shifts.length, 3);
check('first rest 9 h = reduced, second 11 h = regular', kinds(A).slice(0, 2), ['reduced', 'regular']);
check('no violations in the user scenario', codes(A), []);

A = run('2026-11-02', [W, ['rest', 20 * H], ['drive', 4 * H], ['rest', 45], ['drive', 4 * H], ['work', 30], ['rest', 12 * H], ['drive', 1]]);
check('shift across midnight is one shift (span 9:15)', [A.shifts.length, A.shifts[0].span], [2, 9 * H + 15]);
check('drive across midnight summed', A.shifts[0].drive, 8 * H);

console.log('\n== daily rest inside 24 h window ==');
A = run('2026-11-02', [W, ['drive', 4 * H], ['rest', 3 * H], ['drive', 4 * H], ['rest', 9 * H], ['drive', 1]]);
check('3 h + 9 h = split regular rest, not reduced', kinds(A)[0], 'split');
A = run('2026-11-02', [W, ['drive', 4 * H], ['rest', 45], ['work', 9 * H + 15], ['rest', 12 * H], ['drive', 1]]);
check('14 h shift + 12 h rest: only 10 h inside 24 h -> reduced', [kinds(A)[0], A.shifts[0].restInWindow], ['reduced', 10 * H]);
A = run('2026-11-02', [W, ['drive', 4 * H], ['rest', 45], ['work', 11 * H + 15], ['rest', 12 * H], ['drive', 1]]);
check('16 h shift: 8 h in window -> violation', [kinds(A)[0], codes(A)], ['short', ['window']]);
const red = []; for (let i = 0; i < 4; i++) red.push(['drive', 4 * H], ['rest', 45], ['work', 4 * H + 15], ['rest', 10 * H]);
A = run('2026-11-02', [W, ...red, ['drive', 1]]);
check('4th reduced rest between weekly rests -> violation', [kinds(A).slice(0, 4), codes(A)], [['reduced', 'reduced', 'reduced', 'reduced'], ['reducedCount']]);

console.log('\n== weekly rest ==');
A = run('2026-11-02', [W, ['drive', 8 * H], ['rest', 46 * H], ['drive', 8 * H], ['rest', 30 * H], ['drive', 1]]);
check('46 h = weekly, 30 h = reduced weekly', A.rests.slice(1).map(r => r.kind), ['weekly', 'weeklyReduced']);
check('reduced weekly needs 15 h compensation', A.rests[2].compensation, 15 * H);
const six = []; for (let i = 0; i < 7; i++) six.push(['drive', 8 * H], ['rest', 16 * H]);
A = run('2026-11-02', [W, ...six, ['rest', 45 * H], ['drive', 1]]);
check('weekly rest later than 6x24 h -> violation', codes(A).includes('weeklyGap'), true);

console.log('\n== driving limits ==');
A = run('2026-11-02', [W, ['drive', 4 * H + 31], ['rest', 45], ['drive', 1], ['rest', 11 * H], ['drive', 1]]);
check('4:31 without break -> violation', codes(A), ['break']);
A = run('2026-11-02', [W, ['drive', 2 * H], ['rest', 15], ['drive', 2 * H], ['rest', 30], ['drive', 4 * H], ['rest', 11 * H], ['drive', 1]]);
check('15 + 30 split break resets', codes(A), []);
A = run('2026-11-02', [W, ['drive', 4 * H], ['rest', 45], ['drive', 4 * H], ['rest', 45], ['drive', 2 * H + 1], ['rest', 11 * H], ['drive', 1]]);
check('10:01 driving in a shift -> violation', codes(A), ['driveDay']);
const ext = []; for (let i = 0; i < 3; i++) ext.push(['drive', 4 * H], ['rest', 45], ['drive', 4 * H], ['rest', 45], ['drive', 90], ['rest', 13 * H + 30]);
A = run('2026-11-02', [W, ...ext, ['drive', 1]]);
check('third 10 h shift in a week -> violation', codes(A), ['extCount']);
const wk = []; for (let i = 0; i < 6; i++) wk.push(['drive', 4 * H], ['rest', 45], ['drive', 4 * H + 30], ['rest', 14 * H + 45]);
A = run('2026-11-02', [W, ...wk, ['drive', 1]]);
check('6 x 8:30 = 51 h -> no weekly violation', codes(A), []);

console.log('\n== unknown data ==');
A = run('2026-11-02', [W, ['drive', 4 * H], ['unknown', 10 * H], ['drive', 2 * H], ['rest', 11 * H], ['drive', 1]]);
check('10 h unknown splits shifts, marked unproven', [A.shifts.length, A.rests[1].unknown, A.issues.some(i => i.code === 'restUnknown')], [3, 10 * H, true]);

console.log('\n== current state at the download moment ==');
const base = Date.parse('2026-11-04T00:00:00Z');
let d = days('2026-11-02', [W, ['rest', 5 * H], ['work', 15], ['drive', 3 * H]]);
d[d.length - 1].intervals.push({ a: 5 * H + 15 + 3 * H, b: DAY, t: 'unknown', open: true, openType: 'drive' });
A = S.analyze(S.timeline(d, base + (9 * H + 15) * 60000));
check('open tail keeps real type until download (4:00 driving)', [A.state.mode, A.state.shiftDrive], ['shift', 4 * H]);
check('4:30 counter: 30 min left', A.state.contLeft, 30);
check('shift drive left with extension 6:00', A.state.shiftLeft, 6 * H);
check('start regular daily rest by start + 13 h', new Date(A.state.restBy * 60000).toISOString().slice(11, 16), '18:00');
A = S.analyze(S.timeline(d, null));
check('without download time the tail stays unknown', [A.state.known, A.shifts[A.shifts.length - 1].unknown > 0 || A.state.mode !== 'shift'], [false, true]);

console.log('\n== merge downloads ==');
const f1 = { days: days('2026-11-02', [['rest', 30 * H]]), downloadedAt: 1, order: 0 };
const f2 = { days: days('2026-11-03', [['drive', 30 * H]]), downloadedAt: 2, order: 1 };
const M = S.mergeFiles([f1, f2]);
check('newer download wins on overlapping date', [M.days.length, M.days[1].intervals[0].t], [3, 'drive']);

console.log('\n== local days (TZ=' + process.env.TZ + ') ==');
console.log('\n== isoWeek (UTC week starting Monday) ==');
const mon = s => Date.parse(s + 'T00:00:00Z') / 60000;
check('2017-06-19 is ISO week 25', S.isoWeek(mon('2017-06-19')), { year: 2017, week: 25 });
check('2017-06-26 is ISO week 26', S.isoWeek(mon('2017-06-26')), { year: 2017, week: 26 });
check('2026-12-28 is week 53 of 2026 (Thursday is Dec 31)', S.isoWeek(mon('2026-12-28')), { year: 2026, week: 53 });
check('2027-01-04 is week 1 of 2027', S.isoWeek(mon('2027-01-04')), { year: 2027, week: 1 });
check('2024-12-30 belongs to week 1 of 2025', S.isoWeek(mon('2024-12-30')), { year: 2025, week: 1 });
check('weekStart() output feeds isoWeek()', S.isoWeek(S.weekStart(mon('2026-12-16'))), { year: 2026, week: 51 });

console.log('\n== daySums (UTC days cut from the timeline) ==');
{
  const tl = S.timeline(days('2026-11-02', [['rest', 22 * H], ['drive', 4 * H], ['rest', 20 * H], ['work', 90], ['availability', 30], ['rest', 26 * H]]), null);
  const d = S.daySums(tl, mon('2026-11-02'), 3);
  check('drive crossing midnight is split between the two days', [d[0].drive, d[1].drive], [120, 120]);
  check('work and availability land in their day', [d[1].work, d[1].availability], [90, 30]);
  check('covered equals the sum of known fields', d.map(x => x.covered), [1440, 1440, 1440]);
  const part = S.daySums(tl, mon('2026-11-01'), 2);
  check('day before the first record is not covered', [part[0].covered, part[1].covered], [0, 1440]);
  const gap = S.timeline(days('2026-11-02', [['drive', 60]]).concat(days('2026-11-04', [['drive', 60]])), null);
  const g = S.daySums(gap, mon('2026-11-02'), 3);
  check('missing record day is unknown, not rest', [g[1].unknown, g[1].rest, g[1].covered], [1440, 0, 1440]);
  check('window outside the timeline gives zeros', S.daySums(tl, mon('2026-12-01'), 2).map(x => x.covered), [0, 0]);
}

if (process.env.TZ === 'Europe/Warsaw') {
  const L = S.localDays(S.timeline(days('2026-10-24', [['rest', 3 * DAY]]), null));
  check('DST end day has 25 h', L.find(x => x.date === '2026-10-25').len, 1500);
  check('local day starts at 23:00 UTC in winter', new Date(L.find(x => x.date === '2026-10-26').start * 60000).toISOString().slice(11, 16), '23:00');
  const L2 = S.localDays(S.timeline(days('2026-03-28', [['rest', 3 * DAY]]), null));
  check('DST start day has 23 h', L2.find(x => x.date === '2026-03-29').len, 1380);
} else console.log('skip (run with TZ=Europe/Warsaw)');

// Optional: real card + expectations from the driver's own notebook (local fixtures only).
if (process.argv[5]) {
  const T = require(path.resolve(process.argv[3])), fs = require('fs');
  const p = T.parseDDD(new Uint8Array(fs.readFileSync(process.argv[4])));
  const exp = JSON.parse(fs.readFileSync(process.argv[5], 'utf8'));
  const R = S.analyze(S.timeline(p.days, exp.downloadedAt ? Date.parse(exp.downloadedAt) : null));
  const loc = m => { const x = new Date(m * 60000); return String(x.getDate()).padStart(2, '0') + '.' + String(x.getMonth() + 1).padStart(2, '0') + ' ' + String(x.getHours()).padStart(2, '0') + ':' + String(x.getMinutes()).padStart(2, '0'); };
  const toMin = s => { const [dm, hm] = s.split(' '), [dd, mo] = dm.split('.'), [h, mi] = hm.split(':'); return new Date(+exp.year, mo - 1, +dd, +h, +mi).getTime() / 60000; };
  console.log('\n== real card vs notebook (tolerance ' + exp.tolerance + ' min) ==');
  for (const e of exp.shifts) {
    const sh = R.shifts.find(s => Math.abs(s.start - toMin(e.open)) <= exp.tolerance);
    if (!sh) { check('shift ' + e.open + ' found', false, true); continue; }
    const okEnd = !e.close || Math.abs(sh.end - toMin(e.close)) <= exp.tolerance;
    const okRest = !e.rest || (sh.restAfter && Math.abs(sh.restAfter.len - (+e.rest.split(':')[0] * 60 + +e.rest.split(':')[1])) <= exp.tolerance);
    check('shift ' + e.open + (e.close ? ' → ' + e.close : '') + (e.rest ? ' rest ' + e.rest : ''), [okEnd, okRest], [true, true]);
    if (!okEnd || !okRest) console.log('     card: ' + loc(sh.start) + ' → ' + loc(sh.end) + ' rest ' + (sh.restAfter ? sh.restAfter.len : '-'));
  }
}
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
