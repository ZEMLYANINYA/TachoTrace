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
if (process.env.TZ === 'Europe/Warsaw') {
  const L = S.localDays(S.timeline(days('2026-10-24', [['rest', 3 * DAY]]), null));
  check('DST end day has 25 h', L.find(x => x.date === '2026-10-25').len, 1500);
  check('local day starts at 23:00 UTC in winter', new Date(L.find(x => x.date === '2026-10-26').start * 60000).toISOString().slice(11, 16), '23:00');
  const L2 = S.localDays(S.timeline(days('2026-03-28', [['rest', 3 * DAY]]), null));
  check('DST start day has 23 h', L2.find(x => x.date === '2026-03-29').len, 1380);
} else console.log('skip (run with TZ=Europe/Warsaw)');

console.log('\n== stage 3: evidence fields, C-1 (a gap is not a rest), C-2 (conflicts), C-4 (crew), weekly extension, 56+1 window ==');
{
  const m = iso => Date.parse(iso) / 60000;
  // evidence on a plain 4:31 candidate
  let B = run('2026-11-02', [W, ['drive', 4 * H + 31], ['rest', 12 * H], ['drive', 1]]);
  let v = B.issues.find(i => i.code === 'break');
  check('BR-01 carries row/article/observed/limit/excess', v && [v.row, v.article, v.observed, v.limit, v.excess, v.dir, v.unit], ['BR-01', '7', 271, 270, 1, 'over', 'min']);
  check('full coverage + high confidence when the data are complete', [v.coverage, v.confidence], ['full', 'high']);
  check('shiftStart points at the shift (for the jump)', v.shiftStart, B.shifts[0].start);

  // C-4: a crew shift keeps the candidate but with low confidence (the break in a moving vehicle is not modelled)
  B = run('2026-11-02', [W, ['drive', 4 * H + 31, { crew: true }], ['rest', 12 * H], ['drive', 1]]);
  v = B.issues.find(i => i.code === 'break');
  check('C-4: crew → candidate stays but coverage partial / confidence low', v && [v.coverage, v.confidence, v.reasons.includes('crew')], ['partial', 'low', true]);

  // C-1: a gap of whole days between two data blocks is NOT a weekly rest: the reduced counter is not restarted, the chain is marked uncertain
  const shiftR = [['drive', 4 * H], ['rest', 45], ['drive', 4 * H], ['rest', 10 * H]]; // a day with a reduced daily rest (10 h)
  const gapList = [W, ...shiftR, ...shiftR, ...shiftR]; // three reduced rests
  const gapDays = days('2026-11-02', gapList), last = gapDays[gapDays.length - 1].date;
  const nextDay = new Date(Date.parse(last + 'T00:00:00Z') + 5 * DAY * 60000).toISOString().slice(0, 10); // 4 empty days
  const later = days(nextDay, [['drive', 4 * H], ['rest', 45], ['drive', 4 * H], ['rest', 10 * H], ['drive', 1]]);
  B = S.analyze(S.timeline(gapDays.concat(later), null));
  const rc = B.issues.find(i => i.code === 'reducedCount');
  check('C-1: after a data gap the 4th reduced rest is still counted', !!rc, true);
  check('C-1: …and is marked uncertain (noRecord, low confidence), not asserted', rc && [rc.confidence, rc.reasons.includes('noRecord')], ['low', true]);
  check('C-1: the rest block knows how much of it is proven', B.rests.some(r => r.unknown > 0 && r.provenKind !== r.kind), true);

  // weekly extension (Art. 8(3)): a 59 h rest after a long shift is not a "reduced daily rest"
  const base = [W, ...shiftR, ...shiftR, ['drive', 4 * H], ['rest', 45], ['drive', 4 * H], ['work', 5 * H], ['rest', 59 * H], ['drive', 1]];
  B = run('2026-11-02', base);
  check('a 59 h rest is not counted as a 4th reduced daily rest', [codes(B).includes('reducedCount'), B.shifts.some(s => s.restStatus === 'weeklyExt')], [false, true]);
  // …but its 24 h window portion is still judged: only 8 h of a 59 h rest fall inside the window → candidate, medium confidence, with the note
  B = run('2026-11-02', [W, ['drive', 4 * H], ['rest', 45], ['drive', 4 * H], ['work', 7 * H], ['rest', 59 * H], ['drive', 1]]);
  v = B.issues.find(i => i.code === 'window');
  check('window candidate before a weekly rest: under-limit, "weeklyExt" noted, medium confidence', v && [v.dir, v.excess > 0, v.reasons.includes('weeklyExt'), v.confidence], ['under', true, true, 'medium']);

  // C-1: the gap would have 'completed' the daily rest → status "unproven", no violation (and no pretending it was a rest)
  const dayA1 = days('2026-11-02', [['rest', 6 * H], ['drive', 4 * H], ['rest', 45], ['drive', 4 * H], ['work', 135], ['rest', 7 * H]]);
  const dayA2 = days('2026-11-04', [['rest', 6 * H], ['drive', 4 * H], ['rest', 45], ['drive', 4 * H], ['rest', 10 * H], ['drive', 1]]);
  B = S.analyze(S.timeline(dayA1.concat(dayA2), null));
  check('C-1: rest only completed by a data gap → "unproven", not a rest and not a violation', [B.shifts[0].restStatus, B.shifts[0].restProven, codes(B).includes('window')], ['unproven', false, false]);
  check('C-1: …and it still shows the "rest before the shift has unknown intervals" warning', B.issues.some(i => i.code === 'restUnknown'), true);
  // C-2: two files with different closed records for the same day are reported as a conflict, the newer one is used
  const dayA = { date: '2026-11-03', intervals: [{ a: 0, b: 300, t: 'rest' }, { a: 300, b: 600, t: 'drive' }, { a: 600, b: 1440, t: 'rest' }] };
  const dayB = { date: '2026-11-03', intervals: [{ a: 0, b: 300, t: 'rest' }, { a: 300, b: 400, t: 'drive' }, { a: 400, b: 1440, t: 'rest' }] };
  let M = S.mergeFiles([{ days: [dayA], downloadedAt: 1, order: 0 }, { days: [dayB], downloadedAt: 2, order: 1 }]);
  check('C-2: differing closed records → conflict with the number of minutes', M.conflicts, [{ date: '2026-11-03', minutes: 200 }]);
  check('C-2: the newer record is still the one used', M.days[0], dayB);
  const dayOpen = { date: '2026-11-03', intervals: [{ a: 0, b: 300, t: 'rest' }, { a: 300, b: 1440, t: 'unknown', open: true, openType: 'drive' }] };
  M = S.mergeFiles([{ days: [dayOpen], downloadedAt: 1, order: 0 }, { days: [dayA], downloadedAt: 2, order: 1 }]);
  check('C-2: an open (still running) day completed by a later download is not a conflict', M.conflicts, []);

  // 56+1 window: today and 56 earlier local days, from the moment of opening; older candidates → archive
  const now = new Date(2026, 11, 6, 20, 41).getTime() / 60000, w = S.controlWindow(now);
  check('window starts at local midnight 56 days back', [w.from === new Date(2026, 9, 11).getTime() / 60000, w.days], [true, 57]);
  const fake = at => ({ level: 'violation', code: 'break', text: 'x', at });
  const dayAgo = n => new Date(2026, 11, 6 - n, 12, 0).getTime() / 60000;
  let Rv = S.review({ issues: [fake(dayAgo(56)), fake(dayAgo(57)), fake(dayAgo(0)), fake(dayAgo(200)), { level: 'warn', code: 'w', at: dayAgo(1) }] }, { segs: [], end: now }, now);
  check('day 56 back is inside, day 57 back is archive; warnings are not candidates', [Rv.current.length, Rv.archive.length], [2, 2]);
  check('lists are newest first', Rv.current.map(i => i.at), [dayAgo(0), dayAgo(56)]);
  // a day later the oldest day drops out of the window (the user's "Friday → Saturday → Sunday" example)
  const nextNow = new Date(2026, 11, 7, 9, 0).getTime() / 60000;
  check('next day: day 56 back becomes archive', S.review({ issues: [fake(dayAgo(56))] }, { segs: [], end: now }, nextNow).archive.length, 1);
  // gaps in the window are listed as "no record", not as rest
  const gtl = S.timeline(days('2026-11-02', [['drive', 2 * H], ['rest', 10 * H]]).concat(days('2026-11-06', [['drive', 2 * H], ['rest', 10 * H]])), null);
  Rv = S.review(S.analyze(gtl), gtl, m('2026-11-10T00:00:00Z'));
  check('gap between data days is reported (whole days, with length)', [Rv.gaps.length, Rv.gaps[0].wholeDays, Rv.gaps[0].len >= 2 * DAY], [1, true, true]);
}

console.log('\n== 56+1 coverage of the control window ==');
{
  const now = new Date(2026, 11, 6, 20, 41).getTime() / 60000;
  const mk = (list, dl) => S.timeline(list, dl);
  const full = date => ({ date, intervals: [{ a: 0, b: 1440, t: 'rest' }] });
  const dl = Date.UTC(2026, 11, 5, 14, 37);
  // data (UTC days) Oct 20 .. Dec 5, except Nov 3-4 (card out, no record) and Nov 10 (taken out at noon); local days are cut at local midnight
  const list = [];
  for (let d = Date.UTC(2026, 9, 20); d <= Date.UTC(2026, 11, 4); d += 86400000) { const k = new Date(d).toISOString().slice(0, 10); if (k !== '2026-11-03' && k !== '2026-11-04' && k !== '2026-11-10') list.push(full(k)); }
  list.push({ date: '2026-11-10', intervals: [{ a: 0, b: 720, t: 'rest' }] }); // the card was taken out at noon
  list.push({ date: '2026-12-05', intervals: [{ a: 0, b: 1440, t: 'rest', open: true, openType: 'rest' }] });
  const tl = mk(list, dl), C = S.coverage(tl, now);
  const st = date => { const a = new Date(date + 'T00:00:00').getTime() / 60000; return C.days.find(x => x.from === a).status; };
  check('57 days in the window, first = Oct 11', [C.days.length, new Date(C.days[0].from * 60000).getDate(), new Date(C.days[0].from * 60000).getMonth()], [57, 11, 9]);
  check('days before the first record are "before", not gaps', [st('2026-10-11'), st('2026-10-19')], ['before', 'before']);
  check('the day the history starts is partial, the next one is full', [st('2026-10-20'), st('2026-10-21')], ['partial', 'full']);
  check('a local day with no record at all is "none", its neighbour with a few minutes is "partial"', [st('2026-11-04'), st('2026-11-03')], ['none', 'partial']);
  check('a half-recorded day is "partial", and so is the next local day (the card was out until midnight UTC)', [st('2026-11-10'), st('2026-11-11')], ['partial', 'partial']);
  check('the download day is "tail", later days are "after"', [st('2026-12-05'), st('2026-12-06')], ['tail', 'after']);
  check('counts add up to 57', Object.values(C.counts).reduce((n, x) => n + x, 0), 57);
  check('covered = full + tail, weak = partial + none', [C.covered === C.counts.full + C.counts.tail, C.weak === C.counts.partial + C.counts.none], [true, true]);
  check('review() carries the coverage', S.review(S.analyze(tl), tl, now).coverage.counts, C.counts);
  // a driver answer extends the tail day (counted as data, tagged elsewhere)
  const tl2 = S.timeline(list, dl, [{ a: tl.end, b: now }]);
  check('after "yes, standing" Dec 6 is "tail" too', S.coverage(tl2, now).days[56].status, 'tail');
  check('empty timeline: everything is "before"', S.coverage({ segs: [], end: null }, now).counts.before, 57);
}

console.log('\n== "Сейчас" layers: fact / forecast / question (control case, synthetic times only) ==');
{
  // Fri 04.12 shift 06:25→17:29 local (Warsaw, UTC+1), card downloaded Sat 05.12 15:37 local, looked at Sun 06.12 20:41 local.
  const m = iso => Date.parse(iso) / 60000, dl = Date.parse('2026-12-05T14:37:00Z'), now = m('2026-12-06T19:41:00Z'); // dl in ms (as stored), the rest in epoch minutes
  // like a real card: the last day ends with an open interval, the download time is inside it
  const D = days('2026-12-04', [['rest', 5 * H + 25], ['drive', 11 * H + 4], ['rest', 2 * DAY, { open: true, openType: 'rest' }]]).filter(x => x.date <= '2026-12-05');
  const tl0 = S.timeline(D, dl), A0 = S.analyze(tl0);
  let L = S.layers(tl0, A0, tl0, A0, now);
  check('fact is anchored at the card end, not at "now"', [L.known, L.at === m('2026-12-05T14:37:00Z'), L.mode, L.age], [true, true, 'rest', 29 * H + 4]);
  check('weekly 45 h mark is Sun 13:29 UTC and already passed', L.forecast.find(f => f.id === 'weekly45'), { id: 'weekly45', at: m('2026-12-06T13:29:00Z'), passed: true });
  check('reduced/regular daily marks are past too', L.forecast.filter(f => f.id === 'red9' || f.id === 'reg11').every(f => f.passed), true);
  check('stale data → question with the gap from the card end', L.question && [L.question.from === L.at, L.question.to === now, L.question.lastType], [true, true, 'rest']);
  check('no weekly "done" claim from the card alone (22 h of data)', L.weekly, null);

  // Answer "yes, standing": declared interval card end → now, taken as a manual rest "со слов водителя".
  const decl = [{ a: tl0.end, b: now }], tl = S.timeline(D, dl, decl), A = S.analyze(tl);
  L = S.layers(tl0, A0, tl, A, now);
  check('declared rest extends only after the card end', [tl.cardEnd === tl0.end, tl.end === now, tl.declaredMin], [true, true, now - tl0.end]);
  check('layers stay card-only: fact unchanged by the answer', L.at, tl0.end);
  check('answered → no further question', L.question, null);
  check('regular weekly rest shown as done: 51:12, from Fri 16:29 UTC, driver-tagged', L.weekly && [L.weekly.len, L.weekly.start === m('2026-12-04T16:29:00Z'), L.weekly.driver], [51 * H + 12, true, true]);
  const r = A.rests[A.rests.length - 1];
  check('the rest block carries the driver flag and counts as manual', [r.driver, r.manual], [true, true]);
  check('declared minutes never overwrite real data (interval inside card data is clipped)', S.timeline(D, dl, [{ a: tl0.end - 600, b: tl0.end + 30 }]).declaredMin, 30);
  check('declared interval before the card end is ignored', S.timeline(D, dl, [{ a: tl0.end - 600, b: tl0.end - 10 }]).declaredMin, 0);

  // Freshness: no question while the data are fresh; thresholds differ by last status.
  check('fresh rest data (30 min) → no question', S.layers(tl0, A0, tl0, A0, tl0.end + 30).question, null);
  check('rest data 60 min old → question', !!S.layers(tl0, A0, tl0, A0, tl0.end + 60).question, true);
  const Dd = days('2026-12-04', [['rest', 5 * H + 25], ['drive', 11 * H + 4 + 20, { open: true, openType: 'drive' }]]);
  const t1 = S.timeline(Dd, Date.parse('2026-12-04T16:49:00Z')), a1 = S.analyze(t1);
  check('after driving: 14 min → no question, 15 min → question', [!!S.layers(t1, a1, t1, a1, t1.end + 14).question, !!S.layers(t1, a1, t1, a1, t1.end + 15).question], [false, true]);
  check('no forecast while the last status is not rest', S.layers(t1, a1, t1, a1, t1.end + 15).forecast, []);
}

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
