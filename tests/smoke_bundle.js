// UI smoke test: loads bundle.html in jsdom, walks every screen, imports a synthetic DDD.
// Usage: NODE_PATH=<dir with jsdom> node smoke_bundle.js ../assets/bundle.html
'use strict';
const fs = require('fs'), path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');
const errors = [];
const vc = new VirtualConsole();
vc.on('jsdomError', e => errors.push('jsdomError: ' + e.message));
vc.on('error', e => errors.push('console.error: ' + e));
const html = fs.readFileSync(path.resolve(process.argv[2]), 'utf8');
const LOCALE = process.argv[3] || 'ru';   // the original assertions below are Russian: run the app in Russian
const dom = new JSDOM(html, { runScripts: 'dangerously', url: 'https://tacholab.invalid/', virtualConsole: vc, pretendToBeVisual: true,
  beforeParse(win) { win.scrollTo = () => {}; Object.defineProperty(win.navigator, 'languages', { value: [LOCALE], configurable: true }); } });
const w = dom.window, $ = id => w.document.getElementById(id);
w.alert = m => errors.push('native alert is forbidden (use UI.alert): ' + m); w.confirm = () => { errors.push('native confirm is forbidden (use UI.confirm)'); return true; };
let pass = 0, fail = 0;
const check = (n, ok, extra = '') => { ok ? pass++ : fail++; console.log((ok ? 'PASS ' : 'FAIL ') + n + (ok ? '' : ' ' + extra)); };

(async () => {
  check('scripts loaded, no startup errors', errors.length === 0, JSON.stringify(errors));
  check('Tacho + Legal exported', !!(w.Tacho && w.Legal));
  for (const b of w.document.querySelectorAll('nav button')) b.click();
  check('all tabs open without errors', errors.length === 0, JSON.stringify(errors));

  $('demo').click();
  check('demo renders 11 intervals', $('events').children.length === 11);

  // manual break calc: P1 regression through the UI
  w.document.querySelector('[data-go="calc"]').click();
  for (const [t, m] of [['rest', 15], ['drive', 200], ['rest', 30], ['drive', 10]]) { $('activity').value = t; $('minutes').value = String(m); $('add').click(); }
  check('UI calc: leading 15 min not credited (remaining 1:00)', $('remaining').textContent === '1:00', $('remaining').textContent);

  // synthetic DDD with a day starting at 08:00 (P2 through the UI)
  const DAY = 86400, d0 = Math.floor(Date.UTC(2026, 10, 20) / 1000);
  const mk = (sec, ch) => { const len = 12 + 2 * ch.length, b = new Uint8Array(len); b[2] = len >> 8; b[3] = len & 255; b[4] = sec >>> 24; b[5] = (sec >>> 16) & 255; b[6] = (sec >>> 8) & 255; b[7] = sec & 255; ch.forEach(([m, a], i) => { const x = (a << 11) | m; b[12 + 2 * i] = x >> 8; b[13 + 2 * i] = x & 255; }); return b; };
  const r1 = mk(d0, [[480, 3], [900, 0]]), r2 = mk(d0 + DAY, [[0, 0], [60, 3]]); r2[0] = r1.length >> 8; r2[1] = r1.length & 255;
  const cap = r1.length + r2.length, data = new Uint8Array(4 + cap); data[2] = r1.length >> 8; data[3] = r1.length & 255; data.set(r1, 4); data.set(r2, 4 + r1.length);
  const file = new Uint8Array(5 + data.length); file.set([0x05, 0x04, 0x02, data.length >> 8, data.length & 255]); file.set(data, 5);
  const f = { name: 'synthetic.ddd', size: file.length, arrayBuffer: async () => file.buffer.slice(0) }; // jsdom File has no arrayBuffer()
  Object.defineProperty($('picker'), 'files', { value: [f], configurable: true });
  await $('picker').onchange.call($('picker'));
  check('import ok', /Готово: 2 суток/.test($('importstatus').textContent), $('importstatus').textContent);
  check('opens in shifts view with one shift', !$('shiftview').hidden && $('shiftlist').children.length === 1, $('shiftlist').children.length);
  const rc = w.document.querySelectorAll('#shiftlist .group .restcard');
  check('rest is its own card in the ribbon: weekly style, unknown shown, week tag', rc.length === 1 && rc[0].classList.contains('weekly') && /неизвестно 23:00/.test(rc[0].textContent) && /нед\. 47/.test(rc[0].textContent), rc.length ? rc[0].textContent : 'no card');
  check('picker import: download time unknown, no invented remainder', /Время выкачки неизвестно/.test($('nowcard').textContent), $('nowcard').textContent.slice(0, 120));
  w.document.querySelector('[data-view="days"]').click();
  $('prev').click();
  check('first LOCAL day shows unknown prefix 00:00-09:00 (Warsaw = UTC+1)', /Неизвестно: 9:00/.test($('coverage').textContent), $('coverage').textContent);
  check('day view in local time: drive starts 09:00', /09:00 – 16:00/.test($('events').textContent), $('events').textContent.slice(0, 160));

  w.document.querySelector('[data-go="journal"]').click();
  $('dfrom').value = '2026-11-20'; $('dto').value = '2026-11-21'; $('dcalc').click();
  check('DDD period summary renders', /Сутоксданными2/.test($('dout').textContent.replace(/\s/g, '')), $('dout').textContent.slice(0, 200));

  // native bridge: a card downloaded over Bluetooth arrives as base64
  const r3 = mk(d0 + 3 * DAY, [[0, 0], [300, 3], [600, 0]]);
  const data3 = new Uint8Array(4 + r3.length); data3.set(r3, 4);
  const f3 = new Uint8Array(5 + data3.length); f3.set([0x05, 0x04, 0x02, data3.length >> 8, data3.length & 255]); f3.set(data3, 5);
  await w.tacholabImport('card_20261203_2150.ddd', Buffer.from(f3).toString('base64'), Date.UTC(2026, 10, 23, 12, 0));
  check('Bluetooth bridge imports base64 card', /Готово: 1 сутки/.test($('importstatus').textContent), $('importstatus').textContent);
  check('BLE download time is used: current shift shown', /Bluetooth/.test($('nowcard').textContent) && /Смена идёт/.test($('nowcard').textContent), $('nowcard').textContent.slice(0, 200));
  check('tail keeps real type (rest 2:00 as break, not unknown)', /Сейчасперерыв2:00/.test($('nowcard').textContent.replace(/\s/g, '')), $('nowcard').textContent.slice(0, 300));
  // inspector-style layout: rest cards in the ribbon, Now tabs, weeks view
  const sv = () => w.document.querySelector('[data-view="shifts"]');
  const tabs = $('nowcard').querySelectorAll('.seg.mini button');
  check('Now has two tabs, Работа active while a shift runs', tabs.length === 2 && tabs[0].classList.contains('on') && !tabs[1].classList.contains('on'));
  tabs[1].click();
  check('Отдых tab renders without a running rest', /Сейчас отдых не идёт/.test($('nowcard').textContent) && !/Смена идёт/.test($('nowcard').textContent), $('nowcard').textContent.slice(0, 200));
  w.document.querySelector('[data-view="weeks"]').click();
  check('weeks view opens, shifts view hidden', !$('weekview').hidden && $('shiftview').hidden && $('dayview').hidden);
  check('ISO week number shown (Mon 2026-11-23 = week 48), partial coverage flagged', /Неделя 48/.test($('weeklist').textContent) && /[Дд]анные есть за 1 из 7 суток/.test($('weeklist').textContent), $('weeklist').textContent.slice(0, 200));
  check('week grid has 7 day rows + header + total (5 columns)', w.document.querySelector('#weeklist .week .wk').children.length === 5 * 9);
  sv().click();
  check('back to shifts view', !$('shiftview').hidden && $('weekview').hidden);

  // violation cards (stage B): fed with hand-made issues, because the synthetic cards above are violation-free
  {
    const end = Math.floor(Date.UTC(2026, 10, 30) / 60000), H = 60;
    const base = { level: 'violation', at: end - 1000, from: end - 2000, to: end - 1000 };
    const issues = [
      { ...base, code: 'driveDay', text: 'Вождение за смену больше 10 ч', basis: 'drive10', kind: 'max', fact: 11 * H + 5, limit: 10 * H },
      { ...base, code: 'break', text: 'Вождение больше 4:30 без перерыва', basis: 'break', kind: 'max', fact: 5 * H + 10, limit: 270, from: null, to: null, partial: true },
      { ...base, code: 'span', text: 'Смена длиннее 24 ч', basis: null, kind: 'max', fact: 25 * H, limit: 24 * H },
      { ...base, code: 'window', text: 'Суточный отдых не уложился', basis: 'rest9', kind: 'min', fact: 8 * H, limit: 9 * H },
      { ...base, at: end - 40 * 1440, code: 'weeklyGap', text: 'Недельный отдых начат позже 6×24 ч', basis: 'gap6', kind: 'excess', fact: 2 * H, limit: 0 },
      { ...base, code: 'driveDay', text: 'Вождение за смену больше 10 ч', basis: 'drive9', kind: 'max', fact: 14 * H, limit: 9 * H }
    ];
    w.renderIssues({ A: { issues }, tl: { end } });
    const cards = [...$('issuecard').querySelectorAll('.viol')], txt = c => c.textContent.replace(/\s+/g, ' ');
    check('violation cards: 5 recent + 1 older inside <details>', [$('issuecard').querySelectorAll(':scope > .viol').length, $('issuecard').querySelectorAll('details .viol').length].join() === '5,1', cards.length);
    const by = f => cards.find(f);
    check('11:05 vs 10:00 -> fact (limit) and excess, SI B6 (11 h <= x < 12 h)', /Факт 11:05 \(лимит 10:00\) · превышение 1:05/.test(txt(by(c => /Вождение за смену/.test(c.textContent) && /^▲▲\s*SI$/.test(c.querySelector('.sev').textContent)))), $('issuecard').textContent);
    check('SI card cites article and Annex III row', /ст\. 6\(1\) · Annex III Директивы 2006\/22\/EC, строка B6/.test($('issuecard').textContent));
    const brk = by(c => /Вождение без перерыва/.test(c.textContent));
    check('partial data: class shown as a lower bound (≥ SI) and break has no period, only "превышено в"', /≥\s*SI/.test(brk.querySelector('.sev').textContent) && /превышено в/.test(brk.textContent), txt(brk));
    const none = by(c => /Смена длиннее 24 ч/.test(c.textContent));
    check('no Annex III row -> "без класса", no invented severity', /без класса/.test(none.querySelector('.sev').textContent) && /класс не определён/.test(none.textContent), txt(none));
    const rest = by(c => /Суточный отдых/.test(c.querySelector('strong').textContent));
    check('rest shortfall shown as "нужно ≥ 9:00 · не хватило 1:00", MI D4', /нужно ≥ 9:00\) · не хватило 1:00/.test(txt(rest)) && /MI/.test(rest.querySelector('.sev').textContent) && /D4/.test(rest.textContent), txt(rest));
    const big = by(c => /14:00/.test(c.textContent));
    check('14 h on the 9 h basis: VSI+ (maybe MSI) with the unchecked-condition note', /VSI\+/.test(big.querySelector('.sev').textContent) && /MSI возможно/.test(big.textContent), txt(big));
    check('severity summary row for 28 days', /VSI 1 · SI 2 · MI 1 · без класса 1/.test($('issuecard').textContent.replace(/\s+/g, ' ')), $('issuecard').textContent.replace(/\s+/g, ' ').slice(0, 300));
    check('no runtime errors after rendering violation cards', errors.length === 0, JSON.stringify(errors));
  }
  await w.tacholabImport('x', '@@not base64@@');
  check('bridge rejects garbage without crashing', /Ошибка/.test($('importstatus').textContent), $('importstatus').textContent);
  check('no runtime errors at the end', errors.length === 0, JSON.stringify(errors));
  console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
})();
