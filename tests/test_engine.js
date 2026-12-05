// Review harness for TachoLab engine.js (pure logic, no I/O besides reading the engine file).
// Usage: node test_engine.js /path/to/engine.js
'use strict';
const T = require(require('path').resolve(process.argv[2]));
let pass = 0, fail = 0;
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : fail++;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n     got : ' + JSON.stringify(got) + '\n     want: ' + JSON.stringify(want)));
}
const ev = (t, m) => ({ t, m });

console.log('== breakCounter (Art. 7, solo, freight) ==');
let r;
r = T.breakCounter([ev('drive', 270)]);                       check('exactly 4:30 -> remaining 0, not exceeded', [r.remaining, r.exceeded], [0, false]);
r = T.breakCounter([ev('drive', 271)]);                       check('4:31 -> exceeded', r.exceeded, true);
r = T.breakCounter([ev('drive', 200), ev('rest', 45), ev('drive', 100)]); check('45 min break resets', r.remaining, 170);
r = T.breakCounter([ev('drive', 150), ev('rest', 15), ev('drive', 60), ev('rest', 30), ev('drive', 30)]); check('15 + 30 split resets', r.remaining, 240);
r = T.breakCounter([ev('drive', 150), ev('rest', 30), ev('drive', 60), ev('rest', 15), ev('drive', 30)]); check('30 then 15 does NOT reset (order matters)', r.remaining, 270 - 240);
r = T.breakCounter([ev('drive', 100), ev('rest', 14), ev('drive', 100)]); check('<15 min stop does not count', r.drive, 200);
r = T.breakCounter([ev('drive', 100), ev('rest', 20), ev('rest', 25), ev('drive', 10)]); check('adjacent rest entries merge to 45', r.drive, 10);
r = T.breakCounter([ev('drive', 100), ev('rest', 30), ev('availability', 5), ev('rest', 15), ev('drive', 10)]); check('availability interrupts a break', r.drive, 110);
r = T.breakCounter([ev('drive', 100), ev('unknown', 10), ev('rest', 30), ev('drive', 10)]); check('unknown -> remaining null', r.remaining, null);
r = T.breakCounter([ev('drive', 100), ev('unknown', 10), ev('rest', 45), ev('drive', 10)]); check('unknown cleared by 45 min break', [r.remaining, r.unknown], [260, false]);

console.log('\n== suspicious: 15 min stop BEFORE any driving counted as first part ==');
r = T.breakCounter([ev('rest', 15), ev('drive', 200), ev('rest', 30), ev('drive', 10)]);
console.log('engine remaining =', r.remaining, '(drive counter =', r.drive + ')');
console.log('If the leading 15 min (no preceding driving) must not count, expected drive = 210 -> remaining 60');
check('leading 15 min must not pre-credit a later 30 min break', r.remaining, 60);

console.log('\n== parseDDD with synthetic card (own builder, NOT a real card) ==');
const DAY = 86400;
function activityBlock(days, kind) {
  const recs = days.map(d => {
    const len = 12 + 2 * d.changes.length, b = new Uint8Array(len);
    b[2] = len >> 8; b[3] = len & 255;
    const t = d.sec; b[4] = t >>> 24; b[5] = (t >>> 16) & 255; b[6] = (t >>> 8) & 255; b[7] = t & 255;
    d.changes.forEach((c, i) => { const w = (c.a << 11) | c.m; b[12 + 2 * i] = w >> 8; b[13 + 2 * i] = w & 255; });
    return b;
  });
  let prev = 0; recs.forEach(b => { b[0] = prev >> 8; b[1] = prev & 255; prev = b.length; });
  const cap = recs.reduce((s, b) => s + b.length, 0), data = new Uint8Array(4 + cap);
  const newest = cap - recs[recs.length - 1].length;
  data[2] = newest >> 8; data[3] = newest & 255;
  let o = 4; recs.forEach(b => { data.set(b, o); o += b.length; });
  const out = new Uint8Array(5 + data.length);
  out[0] = 0x05; out[1] = 0x04; out[2] = kind; out[3] = data.length >> 8; out[4] = data.length & 255; out.set(data, 5);
  return out;
}
const d0 = Math.floor(Date.UTC(2026, 10, 20) / 1000);
const good = activityBlock([
  { sec: d0, changes: [{ m: 0, a: 0 }, { m: 360, a: 2 }, { m: 390, a: 3 }, { m: 900, a: 0 }] },
  { sec: d0 + DAY, changes: [{ m: 0, a: 0 }, { m: 420, a: 3 }, { m: 600, a: 0 }] },
], 2);
let p = T.parseDDD(good);
check('parses 2 days, G2', [p.generation, p.days.length], ['G2', 2]);
check('day1 totals', T.totals(p.days[0].intervals), { drive: 510, work: 30, availability: 0, rest: 900, unknown: 0, future: 0 });
check('newest record tail is unknown', p.days[1].intervals[p.days[1].intervals.length - 1].t, 'unknown');
const tail = p.days[1].intervals[p.days[1].intervals.length - 1];
check('tail keeps its real type for later (openType rest, open)', [tail.open, tail.openType, tail.a], [true, 'rest', 600]);
let q = T.withDownload(p.days, Date.UTC(2026, 10, 21, 12, 30));
check('withDownload: rest 10:00-12:30, future after', q[1].intervals.slice(-2).map(x => [x.t, x.a, x.b]), [['rest', 600, 750], ['future', 750, 1440]]);
check('withDownload: day still 1440 min', Object.values(T.totals(q[1].intervals)).reduce((a, b) => a + b, 0), 1440);
check('withDownload before last change: unchanged', T.withDownload(p.days, Date.UTC(2026, 10, 21, 9)), p.days);
const flags = activityBlock([{ sec: d0, changes: [{ m: 0, a: 0 }, { m: 300, a: 0x0C + 2 }, { m: 360, a: 0x04 + 0 }, { m: 400, a: 0x08 + 3 }, { m: 500, a: 3 }] }, { sec: d0 + DAY, changes: [{ m: 0, a: 0 }] }], 2);
const fd = T.parseDDD(flags).days[0].intervals;
check('card out + manual entry (p=1,c=1) keeps type, manual', [fd[1].t, fd[1].manual, fd[1].out], ['work', true, true]);
check('card out without entry (p=1,c=0) -> unknown', [fd[2].t, fd[2].out, !!fd[2].manual], ['unknown', true, false]);
check('card in + crew bit (p=0,c=1) -> crew', [fd[3].t, fd[3].crew], ['drive', true]);

const lateStart = activityBlock([{ sec: d0, changes: [{ m: 480, a: 3 }, { m: 900, a: 0 }] }, { sec: d0 + DAY, changes: [{ m: 0, a: 0 }, { m: 60, a: 3 }] }], 2);
try {
  const lp = T.parseDDD(lateStart);
  console.log('PASS record starting after 00:00 accepted'); pass++;
  check('missing prefix 00:00-08:00 is unknown, not rest', [lp.days[0].intervals[0].t, lp.days[0].intervals[0].a, lp.days[0].intervals[0].b], ['unknown', 0, 480]);
  check('day still covers 1440 min', Object.values(T.totals(lp.days[0].intervals)).reduce((a, b) => a + b, 0), 1440);
} catch (e) { console.log('FAIL record whose first change is not 00:00 is REJECTED ->', e.message); fail++; }

console.log('\n== fuzz: only controlled Errors, no hangs ==');
let controlled = 0, ok = 0, other = 0, t0 = Date.now(), slowest = 0;
let seed = 12345; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
for (let i = 0; i < 30000; i++) {
  const b = good.slice(); const n = 1 + Math.floor(rnd() * 4);
  for (let k = 0; k < n; k++) b[Math.floor(rnd() * b.length)] = Math.floor(rnd() * 256);
  const s = Date.now();
  try { T.parseDDD(b); ok++; } catch (e) { (e instanceof Error && e.constructor === Error) ? controlled++ : other++; }
  slowest = Math.max(slowest, Date.now() - s);
}
console.log(`ok=${ok} controlledErrors=${controlled} uncontrolled=${other} slowest=${slowest}ms total=${Date.now() - t0}ms`);
check('no uncontrolled exceptions (TypeError/RangeError)', other, 0);

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
