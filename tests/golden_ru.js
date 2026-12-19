// Golden text snapshot of every screen (ru locale, frozen clock, TZ=Europe/Warsaw).
// Proves that a UI refactor (i18n, themes, shell) does not change what the user reads.
//   record:  TZ=Europe/Warsaw NODE_PATH=<jsdom> node tests/golden_ru.js record assets/bundle.html tests/golden_ru.json
//   compare: TZ=Europe/Warsaw NODE_PATH=<jsdom> node tests/golden_ru.js compare assets/bundle.html tests/golden_ru.json
'use strict';
const fs = require('fs'), path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');
const [mode, bundle, goldenPath] = process.argv.slice(2).filter(a => !a.startsWith('--'));
const MIGRATE = process.argv.includes('--migrate');
if (!['record', 'compare'].includes(mode) || !bundle || !goldenPath) { console.error('usage: golden_ru.js record|compare <bundle.html> <golden.json>'); process.exit(2); }

const errors = [];
const vc = new VirtualConsole();
vc.on('jsdomError', e => errors.push('jsdomError: ' + e.message));
vc.on('error', e => errors.push('console.error: ' + e));
const FIXED = new Date(2026, 11, 5, 10, 0, 0).getTime();
const html = fs.readFileSync(path.resolve(bundle), 'utf8');
const dom = new JSDOM(html, {
  runScripts: 'dangerously', url: 'https://tacholab.invalid/', virtualConsole: vc, pretendToBeVisual: true,
  beforeParse(w) {
    const Real = w.Date;
    class FD extends Real { constructor(...a) { if (a.length === 0) super(FIXED); else super(...a); } static now() { return FIXED; } }
    w.Date = FD; w.scrollTo = () => {};
    try { w.localStorage.setItem('tacholab-ui-v1', JSON.stringify({ lang: 'ru', theme: 'dark' })); } catch (e) { /* ignore */ }
  }
});
const w = dom.window, d = w.document, $ = id => d.getElementById(id);
w.alert = m => { alerts.push(String(m)); }; w.confirm = () => true;
const alerts = [];
const snap = {};
const norm = s => s.replace(/\s+/g, ' ').trim();
const text = id => norm($(id).textContent);
// new surfaces that did not exist in the original UI carry data-golden-skip and are excluded from the old-text comparison
const screenText = id => { const c = $(id).cloneNode(true); c.querySelectorAll('[data-golden-skip]').forEach(n => n.remove()); return norm(c.textContent); };
const set = (id, v) => { const e = $(id); if (e.type === 'checkbox') e.checked = !!v; else e.value = v; e.dispatchEvent(new w.Event('change', { bubbles: true })); };
const click = id => $(id).click();
const go = id => d.querySelector(`nav [data-go="${id}"]`).click();
const rec = (k, v) => { snap[k] = v; };

(async () => {
  for (const s of ['overview', 'calc', 'journal', 'plan', 'finance', 'files', 'settings']) { go(s); rec('initial.' + s, screenText(s)); }

  go('overview'); click('demo'); rec('demo.overview', screenText('overview'));

  // manual break calculator
  go('calc');
  for (const [t, m] of [['rest', 15], ['drive', 200], ['rest', 30], ['drive', 10], ['unknown', 5]]) { set('activity', t); set('minutes', String(m)); click('add'); }
  rec('calc.list', screenText('calc'));
  set('minutes', '99999'); click('add'); rec('calc.error', text('calcerror'));

  // synthetic DDD import
  const DAY = 86400, d0 = Math.floor(Date.UTC(2026, 10, 20) / 1000);
  const mk = (sec, ch) => { const len = 12 + 2 * ch.length, b = new Uint8Array(len); b[2] = len >> 8; b[3] = len & 255; b[4] = sec >>> 24; b[5] = (sec >>> 16) & 255; b[6] = (sec >>> 8) & 255; b[7] = sec & 255; ch.forEach(([m, a], i) => { const x = (a << 11) | m; b[12 + 2 * i] = x >> 8; b[13 + 2 * i] = x & 255; }); return b; };
  const r1 = mk(d0, [[480, 3], [900, 0]]), r2 = mk(d0 + DAY, [[0, 0], [60, 3]]); r2[0] = r1.length >> 8; r2[1] = r1.length & 255;
  const cap = r1.length + r2.length, data = new Uint8Array(4 + cap); data[2] = r1.length >> 8; data[3] = r1.length & 255; data.set(r1, 4); data.set(r2, 4 + r1.length);
  const file = new Uint8Array(5 + data.length); file.set([0x05, 0x04, 0x02, data.length >> 8, data.length & 255]); file.set(data, 5);
  const f = { name: 'synthetic.ddd', size: file.length, arrayBuffer: async () => file.buffer.slice(0) };
  Object.defineProperty($('picker'), 'files', { value: [f], configurable: true });
  await $('picker').onchange.call($('picker'));
  rec('import.status', text('importstatus'));
  rec('import.shifts', screenText('overview'));
  d.querySelector('[data-view="days"]').click();
  rec('import.days.last', screenText('overview'));
  $('prev').click(); rec('import.days.first', screenText('overview'));
  // new surfaces (UI stage A) are excluded from the old-text comparison above, so they are recorded on their own
  d.querySelector('[data-view="weeks"]').click(); rec('import.weeks', text('weekview'));

  // Bluetooth bridge file with a known download moment
  const r3 = mk(d0 + 3 * DAY, [[0, 0], [300, 3], [600, 0]]);
  const data3 = new Uint8Array(4 + r3.length); data3.set(r3, 4);
  const f3 = new Uint8Array(5 + data3.length); f3.set([0x05, 0x04, 0x02, data3.length >> 8, data3.length & 255]); f3.set(data3, 5);
  await w.tacholabImport('card_20261203_2150.ddd', Buffer.from(f3).toString('base64'), Date.UTC(2026, 10, 23, 12, 0));
  rec('bridge.status', text('importstatus'));
  d.querySelector('[data-view="shifts"]').click();
  rec('bridge.shifts', screenText('overview'));
  $('nowcard').querySelectorAll('.seg.mini button')[1].click(); rec('bridge.now.rest', text('nowcard')); // UI stage A: the "Rest" tab of Now
  await w.tacholabImport('x', '@@not base64@@'); rec('bridge.garbage', text('importstatus'));
  go('files'); rec('files.list', screenText('files'));

  // journal
  go('journal');
  set('jstart', '2026-12-04T06:00'); set('jend', '2026-12-04T17:30'); set('jdrive', '540'); set('jwork', '60'); set('jother', '30'); click('jadd');
  rec('journal.add', text('jmsg'));
  set('jstart', '2026-12-05T06:00'); set('jend', '2026-12-05T16:00'); set('jdrive', '480'); set('jwork', ''); set('jother', '20'); click('jadd');
  set('jfrom', '2026-12-01'); set('jto', '2026-12-05'); click('jrefresh');
  rec('journal.total', text('jtot')); rec('journal.list', text('jlist'));
  set('jstart', '2026-12-04T10:00'); set('jend', '2026-12-04T12:00'); set('jdrive', '9999'); click('jadd'); rec('journal.error.overlap', text('jmsg'));
  set('jdrive', '30'); set('jstart', 'garbage'); click('jadd'); rec('journal.error.date', text('jmsg'));
  set('dfrom', '2026-11-20'); set('dto', '2026-11-21'); click('dcalc'); rec('journal.ddd', text('dout'));
  set('dfrom', '2026-11-22'); set('dto', '2026-11-20'); click('dcalc'); rec('journal.ddd.error', text('dout'));
  set('rend', '2026-12-01T08:00'); set('rstart', '2026-12-07T10:00'); set('rminutes', '2000'); click('rcalc'); rec('journal.weekly', text('rout'));
  set('rminutes', '3000'); set('rstart', '2026-12-02T10:00'); click('rcalc'); rec('journal.weekly.regular', text('rout'));
  set('rstart', '2026-11-01T10:00'); click('rcalc'); rec('journal.weekly.error', text('rout'));
  rec('journal.screen', screenText('journal'));

  // planner + CMR
  go('plan');
  const P = { pstart: '2026-12-05T06:00', pnow: '2026-12-05T10:00', pdrive: '200', psince: '100', pweek: '1000', pprev: '900', pextensions: '0', preductions: '0', pdoneWork: '220', pworkWeek: '1200', pslot: '2026-12-05T16:00', pclose: '', proute: '180', pservice: '30', pparking: '45', pextra: '30', pweeklyDeadline: '' };
  for (const [k, v] of Object.entries(P)) set(k, v);
  click('pcalc'); rec('plan.ok', text('pout'));
  set('pextended', true); set('pextensions', '2'); set('proute', '500'); set('pnight', true); click('pcalc'); rec('plan.warnings', text('pout'));
  set('pdrive', ''); click('pcalc'); rec('plan.error.field', text('pout'));
  set('pdrive', '1.5'); click('pcalc'); rec('plan.error.int', text('pout'));
  set('pdrive', '200'); set('pnow', '2026-12-05T05:00'); click('pcalc'); rec('plan.error.chrono', text('pout'));
  set('cloading', '2026-12-05T08:00'); set('cdelivery', '2026-12-05T07:00'); set('cdoc', '2026-12-05T09:00'); set('capp', '2026-12-05T06:00'); set('crefA', 'A1'); set('crefB', 'B1'); click('ccalc'); rec('plan.cmr', text('cout'));
  set('cdelivery', '2026-12-05T10:00'); set('cdoc', ''); set('capp', ''); set('crefB', 'A1'); click('ccalc'); rec('plan.cmr.ok', text('cout'));
  rec('plan.screen', screenText('plan'));

  // finance
  go('finance');
  set('fdays', '20'); set('frate', '420'); set('fhours', '160'); set('fpaid', '7000'); set('fcomparable', true); click('fcalc'); rec('finance.pay', text('fout'));
  set('fbase', '6000'); set('fnominal', '168'); set('fot50', '10'); set('fot100', '4'); set('fnight', '12'); set('fmincheck', true); set('fmineligible', '4500'); click('fcalc'); rec('finance.pay.full', text('fout'));
  set('fhours', '5'); click('fcalc'); rec('finance.pay.error', text('fout'));
  set('fdays', ''); click('fcalc'); rec('finance.pay.field', text('fout'));
  set('tfull', '10'); set('thalf', '2'); set('tthird', '1'); set('tgross', '8000'); set('tfx', '4.25'); click('tcalc'); rec('finance.tax', text('tout'));
  set('tfx', '0'); click('tcalc'); rec('finance.tax.error', text('tout'));
  set('gfull', '5'); set('gshort', '2'); set('gcabEligible', '7'); set('gcab', '3'); set('gbreakfast', '1'); set('glunch', '2'); set('gdinner', '2'); click('gcalc'); rec('finance.de', text('gout'));
  set('gcab', '9'); click('gcalc'); rec('finance.de.error', text('gout'));
  for (const k of ['cross', 'transit', 'bilateral', 'unknown']) { set('pkind', k); set('pcountry', 'DE'); set('phours', '10'); set('prate', '12.5'); set('pcredit', '100'); click('postcalc'); rec('finance.post.' + k, text('postout')); }
  rec('finance.screen', screenText('finance'));

  go('settings'); rec('settings.screen', screenText('settings'));
  rec('alerts', alerts.slice());
  rec('errors', errors.slice());

  if (mode === 'record') {
    fs.writeFileSync(goldenPath, JSON.stringify(snap, null, 1) + '\n');
    console.log('recorded', Object.keys(snap).length, 'snapshots ->', goldenPath, '| js errors:', errors.length);
    return;
  }
  let gold = JSON.parse(fs.readFileSync(goldenPath, 'utf8'));
  // Reviewed, intended wording changes of the TachoTrace UI refactor (v0.5 text -> ui/stage1). With --migrate the old snapshot is
  // rewritten by exactly these rules before comparing: any difference that is NOT in this list still fails. Every rule has a reason.
  const INTENDED = [
    [/TachoLab/g, 'TachoTrace'],                                    // brand
    [/во вкладке «Файлы»/g, 'во вкладке «DDD»'],                      // the tab is called DDD
    [/Вкладка «Смены»/g, 'Вид «Смены»'],
    [/во вкладке «Смены»/g, 'в виде «Смены» на вкладке «Обзор»'],      // "Shifts" is a view, not a tab
    [/(^|\D)1 суток/g, '$11 сутки'],                                   // plural (Intl.PluralRules)
    [/Проверь поле: drive/g, 'Проверь поле: вождение'],                // raw field ids replaced by labels
    [/Нужно целое число: drive/g, 'Нужно целое число: вождение'],
    [/Проверь поле: days/g, 'Проверь поле: оплачиваемые дни'],
    [/Расчётные дни11\.333/g, 'Расчётные дни11,333'],                  // ru decimal comma
    [/Пау\u0301шаль/g, 'Паушаль'],                                      // stray combining accent
  ];
  if (MIGRATE) gold = JSON.parse(INTENDED.reduce((t, [re, to]) => t.replace(re, to), JSON.stringify(gold)));
  let same = 0, diff = 0;
  for (const k of new Set([...Object.keys(gold), ...Object.keys(snap)])) {
    if (JSON.stringify(gold[k]) === JSON.stringify(snap[k])) { same++; continue; }
    diff++;
    const a = JSON.stringify(gold[k]) || '', b = JSON.stringify(snap[k]) || '';
    let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++;
    const win = (x) => x.slice(Math.max(0, i - 40), i + 90);
    console.log('DIFF ' + k + ' @' + i + '\n  was: …' + win(a) + '\n  now: …' + win(b));
  }
  console.log(`\nGOLDEN: ${same} same, ${diff} different`);
  process.exit(diff ? 1 : 0);
})().catch(e => { console.error('driver failed:', e); process.exit(3); });
