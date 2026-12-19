// Tests for severity.js (Annex III classes) and for the structured fields that shifts.js puts on violations.
// Usage: TZ=Europe/Warsaw node tests/test_severity.js assets/severity.js assets/shifts.js
'use strict';
const path = require('path');
const V = require(path.resolve(process.argv[2]));
const S = require(path.resolve(process.argv[3]));
let pass = 0, fail = 0;
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : fail++;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n     got : ' + JSON.stringify(got) + '\n     want: ' + JSON.stringify(want)));
}
const H = 60, DAY = 1440;
const mx = (basis, limit, fact, partial) => ({ basis, kind: 'max', limit, fact, partial });
const mn = (basis, limit, fact) => ({ basis, kind: 'min', limit, fact });
const lv = i => { const c = V.classify(i); return c ? c.level + ' ' + c.row : null; };

console.log('== band edges: "X < fact" starts MI, "a <= fact < b" is the next class ==');
check('9:01 without extension = MI B1', lv(mx('drive9', 9 * H, 9 * H + 1)), 'MI B1');
check('9:59 = MI B1, 10:00 = SI B2', [lv(mx('drive9', 9 * H, 599)), lv(mx('drive9', 9 * H, 600))], ['MI B1', 'SI B2']);
check('10:59 = SI, 11:00 = VSI B3', [lv(mx('drive9', 9 * H, 659)), lv(mx('drive9', 9 * H, 660))], ['SI B2', 'VSI B3']);
check('13:29 = VSI B3, 13:30 = VSI B4 (maybe MSI)', [V.classify(mx('drive9', 9 * H, 809)).row, V.classify(mx('drive9', 9 * H, 810))], ['B3', { level: 'VSI', row: 'B4', art: '6(1)', maybeMSI: true, partial: false }]);
check('extended 10 h: 10:01 MI B5, 11:00 SI B6, 12:00 VSI B7, 15:00 VSI B8',
  [601, 660, 720, 900].map(f => lv(mx('drive10', 10 * H, f))), ['MI B5', 'SI B6', 'VSI B7', 'VSI B8']);
check('week 56 h: 56:01 MI, 60:00 SI, 65:00 VSI, 70:00 MSI',
  [56 * H + 1, 60 * H, 65 * H, 70 * H].map(f => lv(mx('week', 56 * H, f))), ['MI B9', 'SI B10', 'VSI B11', 'MSI B12']);
check('fortnight 90 h: 90:01 MI, 100:00 SI, 105:00 VSI, 112:30 MSI',
  [90 * H + 1, 100 * H, 105 * H, 112.5 * H].map(f => lv(mx('fortnight', 90 * H, f))), ['MI B13', 'SI B14', 'VSI B15', 'MSI B16']);
check('break: 4:31 MI, 5:00 SI, 6:00 VSI', [271, 300, 360].map(f => lv(mx('break', 270, f))), ['MI C1', 'SI C2', 'VSI C3']);
check('6x24 h excess: 0:01 MI, 3:00 SI, 12:00 VSI',
  [1, 3 * H, 12 * H].map(f => lv({ basis: 'gap6', kind: 'excess', limit: 0, fact: f })), ['MI D19', 'SI D20', 'VSI D21']);
check('daily rest 11 h required: 10:59 MI D1, 10:00 MI D1, 9:59 SI D2, 8:30 SI D2, 8:29 VSI D3',
  [659, 600, 599, 510, 509].map(f => lv(mn('rest11', 11 * H, f))), ['MI D1', 'MI D1', 'SI D2', 'SI D2', 'VSI D3']);
check('reduced rest 9 h required: 8:59 MI D4, 8:00 MI D4, 7:59 SI D5, 7:00 SI D5, 6:59 VSI D6',
  [539, 480, 479, 420, 419].map(f => lv(mn('rest9', 9 * H, f))), ['MI D4', 'MI D4', 'SI D5', 'SI D5', 'VSI D6']);
check('rest of 0 is VSI', lv(mn('rest9', 9 * H, 0)), 'VSI D6');

console.log('\n== not an infringement / no row -> null ==');
check('exactly at the limit is not classified', [lv(mx('drive9', 9 * H, 9 * H)), lv(mx('week', 56 * H, 56 * H)), lv(mn('rest11', 11 * H, 11 * H))], [null, null, null]);
check('basis null (shift > 24 h, rest window not yet over) is not classified', [lv({ basis: null, kind: 'max', limit: DAY, fact: 25 * H }), lv({ basis: null, kind: 'min', limit: 540, fact: null })], [null, null]);
check('missing fact / unknown basis / empty input', [lv(mx('week', 56 * H, NaN)), lv(mx('nope', 1, 5)), V.classify(null)], [null, null, null]);
check('partial data is carried into the class', V.classify(mx('week', 56 * H, 57 * H, true)).partial, true);

// ---------- integration with the engine ----------
const days = (startDate, list) => {
  const out = new Map(); let m = Date.parse(startDate + 'T00:00:00Z') / 60000;
  for (const [t, len] of list) {
    let a = m; const b = m + len;
    while (a < b) {
      const d0 = Math.floor(a / DAY) * DAY, e = Math.min(b, d0 + DAY), key = new Date(d0 * 60000).toISOString().slice(0, 10);
      if (!out.has(key)) out.set(key, { date: key, intervals: [] });
      out.get(key).intervals.push({ a: a - d0, b: e - d0, t });
      a = e;
    }
    m = b;
  }
  return [...out.values()];
};
const run = (start, list) => S.analyze(S.timeline(days(start, list), null));
const viol = A => A.issues.filter(i => i.level === 'violation');
const one = (A, code) => { const i = viol(A).find(x => x.code === code); return i ? { code, basis: i.basis, kind: i.kind, fact: i.fact, limit: i.limit, sev: lv(i), partial: !!i.partial } : null; };
const W = ['rest', 48 * H];

console.log('\n== engine -> issue fields -> class ==');
let A = run('2026-11-02', [W, ['drive', 4 * H], ['rest', 45], ['drive', 4 * H], ['rest', 45], ['drive', 2 * H + 1], ['rest', 11 * H], ['drive', 1]]);
check('10:01 in a shift (extension free): drive10, MI B5', one(A, 'driveDay'), { code: 'driveDay', basis: 'drive10', kind: 'max', fact: 601, limit: 600, sev: 'MI B5', partial: false });
let i0 = viol(A).find(x => x.code === 'driveDay');
check('period of the shift is given', [i0.from === A.shifts[0].start, i0.to === A.shifts[0].end], [true, true]);

const ext = []; for (let i = 0; i < 3; i++) ext.push(['drive', 4 * H], ['rest', 45], ['drive', 4 * H], ['rest', 45], ['drive', 90], ['rest', 13 * H + 30]);
A = run('2026-11-02', [W, ...ext, ['drive', 1]]);
check('third 9:30 shift in a week: drive9, MI B1', one(A, 'extCount'), { code: 'extCount', basis: 'drive9', kind: 'max', fact: 570, limit: 540, sev: 'MI B1', partial: false });

const heavy = []; for (let i = 0; i < 3; i++) heavy.push(['drive', 4 * H], ['rest', 45], ['drive', 4 * H], ['rest', 45], ['drive', 90], ['rest', 13 * H + 30]);
heavy.push(['drive', 4 * H], ['rest', 45], ['drive', 4 * H], ['rest', 45], ['drive', 2 * H + 30], ['rest', 11 * H]);
A = run('2026-11-02', [W, ...heavy, ['drive', 1]]);
const d10 = viol(A).find(x => x.code === 'driveDay');
check('10:30 after two extensions already used: judged against 9 h (drive9, SI B2)', d10 && [d10.basis, d10.limit, lv(d10)], ['drive9', 540, 'SI B2']);

A = run('2026-11-02', [W, ['drive', 4 * H + 31], ['rest', 45], ['drive', 1], ['rest', 11 * H], ['drive', 1]]);
check('4:31 without break: break, MI C1', one(A, 'break'), { code: 'break', basis: 'break', kind: 'max', fact: 271, limit: 270, sev: 'MI C1', partial: false });
A = run('2026-11-02', [W, ['drive', 5 * H + 10], ['rest', 45], ['drive', 1], ['rest', 11 * H], ['drive', 1]]);
check('5:10 without break: SI C2', one(A, 'break').sev, 'SI C2');

A = run('2026-11-02', [W, ['drive', 4 * H], ['rest', 45], ['work', 11 * H + 15], ['rest', 12 * H], ['drive', 1]]);
let w9 = viol(A).find(x => x.code === 'window');
check('16 h shift, only 8 h of the 12 h rest fit the window, reduced rest still free: rest9, MI D4', w9 && [w9.basis, w9.kind, w9.fact, w9.limit, lv(w9)], ['rest9', 'min', 8 * H, 9 * H, 'MI D4']);

const red = []; for (let i = 0; i < 4; i++) red.push(['drive', 4 * H], ['rest', 45], ['work', 4 * H + 15], ['rest', 10 * H]);
A = run('2026-11-02', [W, ...red, ['drive', 1]]);
check('4th reduced rest (10 h): rest11, MI D1', one(A, 'reducedCount'), { code: 'reducedCount', basis: 'rest11', kind: 'min', fact: 10 * H, limit: 11 * H, sev: 'MI D1', partial: false });

const six = []; for (let i = 0; i < 7; i++) six.push(['drive', 8 * H], ['rest', 16 * H]);
A = run('2026-11-02', [W, ...six, ['rest', 45 * H], ['drive', 1]]);
const gap = viol(A).find(x => x.code === 'weeklyGap');
check('weekly rest late by whole days: gap6, excess = start - deadline, class from the excess',
  gap && [gap.basis, gap.kind, gap.fact === gap.to - gap.from, gap.limit, lv(gap)], ['gap6', 'excess', true, 0, lv({ basis: 'gap6', kind: 'excess', limit: 0, fact: gap.fact })]);
check('...the 16 h rest after the 7th shift merges into the weekly rest, so it began 8 h after the deadline: SI D20', [gap.fact, lv(gap)], [8 * H, 'SI D20']);

const wk7 = []; for (let i = 0; i < 7; i++) wk7.push(['drive', 4 * H], ['rest', 45], ['drive', 4 * H + 30], ['rest', 14 * H + 45]);
A = run('2026-11-02', [['rest', 10 * H], ...wk7, ['drive', 1]]);
const wv = viol(A).filter(x => x.code === 'week');
check('7 x 8:30 inside one Mon-Sun week = 59:30: week, MI B9', wv.map(x => [x.basis, x.fact, x.limit, lv(x), x.to - x.from]), [['week', 59 * H + 30, 56 * H, 'MI B9', 7 * DAY]]);

console.log('\n== unknown time makes the figure a lower bound ==');
A = run('2026-11-02', [W, ['drive', 4 * H], ['rest', 45], ['drive', 4 * H], ['unknown', 30], ['drive', 2 * H + 1], ['rest', 11 * H], ['drive', 1]]);
const dd = viol(A).find(x => x.code === 'driveDay');
check('30 min of unknown inside the shift: driveDay is flagged partial (class is a lower bound)', dd && [dd.partial, lv(dd)], [true, 'MI B5']);

console.log('\n== issues without a row stay unclassified ==');
A = run('2026-11-02', [W, ['work', 25 * H], ['rest', 12 * H], ['drive', 1]]);
const sp = viol(A).find(x => x.code === 'span');
check('shift longer than 24 h: no Annex III row, severity null', sp && [sp.basis, lv(sp)], [null, null]);

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
