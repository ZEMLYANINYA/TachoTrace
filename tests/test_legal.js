// Tests for legal.js. Run with a fixed zone: TZ=Europe/Warsaw node test_legal.js ../assets/legal.js
'use strict';
const L = require(require('path').resolve(process.argv[2]));
let pass = 0, fail = 0;
const check = (n, g, w) => { const ok = JSON.stringify(g) === JSON.stringify(w); ok ? pass++ : fail++; console.log((ok ? 'PASS ' : 'FAIL ') + n + (ok ? '' : `\n     got : ${JSON.stringify(g)}\n     want: ${JSON.stringify(w)}`)); };
const throws = (n, f) => { try { f(); fail++; console.log('FAIL ' + n + ' (no error)'); } catch (e) { pass++; console.log('PASS ' + n + ' -> ' + e.message); } };

console.log('== constants vs sources (checked 2026-12-02) ==');
check('PL minimum 2026 = 4806', L.rules.plMinimum, 4806);
check('PIT 20 EUR/day, ZUS 60 EUR/day, ZUS floor 9420', [L.rules.plPitEUR, L.rules.plZusEUR, L.rules.plZusFloor], [20, 60, 9420]);
check('561/2006: 9h/10h/56h/90h/4:30, rest 11h/9h', [540, 600, 3360, 5400, 270, 660, 540].map((v, i) => v === [L.rules.driveDay, L.rules.driveExtended, L.rules.driveWeek, L.rules.driveFortnight, L.rules.breakDrive, L.rules.restRegular, L.rules.restReduced][i]), Array(7).fill(true));

console.log('\n== dates / DST (Europe/Warsaw) ==');
throws('nonexistent local time 2026-03-29T02:30 rejected', () => L.date('2026-03-29T02:30'));
check('shift over spring DST lasts 9h real time', L.shift({ start: '2026-03-28T22:00', end: '2026-03-29T08:00', drive: '', work: '', other: '' }).span, 540);
throws('overlapping shifts rejected', () => L.journal([{ start: '2026-11-01T06:00', end: '2026-11-01T16:00' }, { start: '2026-11-01T15:00', end: '2026-11-01T20:00' }]));
check('unknown component -> paid null (not 0)', L.shift({ start: '2026-11-01T06:00', end: '2026-11-01T16:00', drive: '400', work: '', other: '0' }).paid, null);

console.log('\n== planner ==');
const base = { start: '2026-11-02T06:00', now: '2026-11-02T10:00', slot: '2026-11-02T15:00', close: '', drive: '200', since: '200', week: '1000', prev: '2000', extensions: '0', reductions: '0', doneWork: '230', workWeek: '1500', route: '120', parking: '10', service: '60', extra: '0', night: false, extended: false, reduced: false, weeklyDeadline: '' };
let r = L.planner(base);
check('break inserted after 4:30 (200 + 70 -> 45 min break)', r.breaks, 45);
check('daily rest deadline = start + 13h', r.deadline - L.date(base.start), 780);
check('no warnings in normal case', r.warnings, []);
r = L.planner({ ...base, route: '400' });
check('9h daily driving warning', r.warnings.includes('Суточное вождение'), true);
r = L.planner({ ...base, week: '3300', prev: '1000', drive: '200', route: '120' });
check('56h weekly warning', r.warnings.includes('56 ч за неделю'), true);
throws('since > drive rejected', () => L.planner({ ...base, since: '250' }));

console.log('\n== weekly rest ==');
let w = L.weeklyRest({ end: '2026-11-01T18:00', start: '2026-11-07T18:00', minutes: '1500' });
check('6x24h deadline, reduced 25h -> comp 20h', [w.deadline - L.date('2026-11-01T18:00'), w.kind, w.comp, w.late], [8640, 'сокращённый', 1200, false]);

console.log('\n== money ==');
const t = L.polishTax({ full: '20', half: '0', third: '0', gross: '12000', fx: '4.3' });
check('ZUS base not below 9420', t.base, 9420);
check('PIT potential = 20 EUR x 20 days x 4.3', Math.round(t.pitPotential), 1720);
const m = L.minimum({ enabled: true, eligible: '4000' });
check('minimum gap', m.gap, 806);

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
