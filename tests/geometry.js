// Layout integrity in a real browser (UI-016…030). jsdom cannot measure layout, so this runs Chrome via Playwright.
//   node tests/geometry.js assets/bundle.html [--quick]
// Matrix: viewport x language x font scale (dark theme) + a light-theme pass that must produce IDENTICAL geometry (themes change colour only, UI-019).
'use strict';
const path = require('path');
const { launch, openApp, shiftDDD } = require('./ui_harness');
const bundle = path.resolve(process.argv[2] || 'assets/bundle.html');
const quick = process.argv.includes('--quick');
const SCREENS = ['overview', 'calc', 'journal', 'plan', 'finance', 'files', 'settings'];
const VIEWPORTS = quick ? [[320, 568], [360, 800], [1280, 720]] : [[320, 568], [360, 800], [412, 915], [800, 1280], [1280, 720]];
const LOCALES = ['ru', 'en', 'pl'];
const SCALES = quick ? [1, 2] : [1, 1.3, 2];
const fails = new Map(); let checks = 0;
const bad = (cfg, msg) => { const k = msg; if (!fails.has(k)) fails.set(k, []); const a = fails.get(k); if (a.length < 3) a.push(cfg); else if (a.length === 3) a.push('…'); };

// hand-made violations (the synthetic cards are violation-free): every kind of card of UI stage B, one of them older than 28 days
const VIOLATIONS = (() => {
  const end = Math.floor(Date.UTC(2026, 10, 30) / 60000), H = 60, base = { level: 'violation', at: end - 1000, from: end - 2000, to: end - 1000 };
  return { end, issues: [
    { ...base, code: 'driveDay', text: 'Вождение за смену больше 10 ч', basis: 'drive10', kind: 'max', fact: 11 * H + 5, limit: 10 * H },
    { ...base, code: 'break', text: 'Вождение больше 4:30 без перерыва 45 мин (или 15 + 30)', basis: 'break', kind: 'max', fact: 5 * H + 10, limit: 270, from: null, to: null, partial: true },
    { ...base, code: 'span', text: 'Смена длиннее 24 ч', basis: null, kind: 'max', fact: 25 * H, limit: 24 * H },
    { ...base, code: 'window', text: 'Суточный отдых не уложился в 24 ч от начала смены: в окне 8:00, нужно не меньше 9:00', basis: 'rest9', kind: 'min', fact: 8 * H, limit: 9 * H, partial: true },
    { ...base, code: 'week', text: 'Вождение за неделю больше 56 ч', basis: 'week', kind: 'max', fact: 66 * H, limit: 56 * H, from: end - 9000, to: end - 9000 + 7 * 1440 },
    { ...base, code: 'fortnight', text: 'Вождение за две недели больше 90 ч', basis: 'fortnight', kind: 'max', fact: 106 * H, limit: 90 * H, from: end - 9000, to: end - 9000 + 14 * 1440 },
    { ...base, at: end - 40 * 1440, code: 'weeklyGap', text: 'Недельный отдых начат позже 6×24 ч после предыдущего', basis: 'gap6', kind: 'excess', fact: 2 * H, limit: 0 },
    { ...base, code: 'driveDay', text: 'Вождение за смену больше 10 ч', basis: 'drive9', kind: 'max', fact: 14 * H, limit: 9 * H }
  ] };
})();

// hand-made places and vehicles (the synthetic cards carry no EF 0x0505 / 0x0506): long plates, unknown nation code, every GNSS state, bad odometer
const RECORDS = (() => {
  const t0 = Math.floor(Date.UTC(2026, 10, 20, 5, 55) / 60000), nat = (code, alpha, name) => ({ code, alpha, name });
  const PL = nat(0x28, 'PL', 'Poland'), SLO = nat(0x2E, 'SLO', 'Slovenia'), UNK = nat(0xEE, null, null), BIH = nat(0x08, 'BIH', 'Bosnia Herzegovina');
  const g = (known, bad) => ({ t: t0 + 3, accuracy: 12, lat: known ? 52.14333 : null, lon: known ? 21.015 : null, known, bad: !!bad });
  return { vehicles: [
    { first: t0, last: t0 + 800, odoBegin: 1234567, odoEnd: 1235017, nation: PL, plate: 'WX 12345 ABCDEF', counter: 1, vin: 'WSMAAAAAAAAAAAAAA', gen: 2 },
    { first: t0 - 3000, last: t0 - 2000, odoBegin: 999999, odoEnd: 1000100, nation: BIH, plate: 'ABCDEFGHIJKLM', counter: 2, vin: null, gen: 1 },
    { first: t0 - 5000, last: t0 - 4900, odoBegin: 500, odoEnd: 100, nation: UNK, plate: '', counter: 3, vin: null, gen: 1, odoBad: true }],
  places: [
    { t: t0, type: 2, country: PL, region: 0, odo: 1234567, gnss: g(true), gen: 2 },
    { t: t0 + 800, type: 3, country: SLO, region: 17, odo: 1235017, gnss: g(false), gen: 2 },
    { t: t0 + 805, type: 3, country: UNK, region: 0, odo: 1235017, gnss: g(false, true), gen: 2 },
    { t: t0 - 1000, type: 255, country: BIH, region: 255, odo: 1000100, gnss: null, gen: 1 }] };
})();

// runs inside the page; returns violations + a geometry signature
function inspect({ screen, vw }) {
  const out = [], sig = [];
  const root = document.getElementById(screen), nav = document.querySelector('nav'), navR = nav.getBoundingClientRect();
  const vis = el => { const r = el.getBoundingClientRect(), cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
  const cap = el => (el.id ? '#' + el.id : el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/)[0] : '')) + '[' + (el.textContent || '').trim().slice(0, 22).replace(/\s+/g, ' ') + ']';
  // 1. no horizontal scroll
  if (document.documentElement.scrollWidth > innerWidth + 1) out.push(`page scrolls horizontally (${document.documentElement.scrollWidth} > ${innerWidth})`);
  // 2. shell: nav pinned to the bottom, fully visible, --nav-h measured, labels not clipped or broken
  if (Math.abs(navR.bottom - innerHeight) > 1) out.push(`nav not pinned to bottom (${navR.bottom} vs ${innerHeight})`);
  const navH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--nav-h'));
  if (Math.abs(navH - navR.height) > 1.5) out.push(`--nav-h ${navH} != nav height ${navR.height.toFixed(1)}`);
  const minW = Math.min(48, vw / 7) - 0.6;
  nav.querySelectorAll('button').forEach(b => {
    const r = b.getBoundingClientRect(), l = b.querySelector('.nav-label');
    if (r.height < 47.4) out.push(`nav item height ${r.height.toFixed(1)} < 48: ${cap(b)}`);
    if (r.width < minW) out.push(`nav item width ${r.width.toFixed(1)} < ${minW.toFixed(1)}: ${cap(b)}`);
    if (l.scrollWidth > l.clientWidth + 0.5 || l.getBoundingClientRect().width > r.width + 0.5) out.push(`nav label clipped/overflowing: ${cap(b)} (${l.scrollWidth}>${l.clientWidth})`);
    if (l.getBoundingClientRect().height > parseFloat(getComputedStyle(l).lineHeight) * 1.3) out.push(`nav label wraps to several lines: ${cap(b)}`);
    sig.push(['nav', Math.round(r.left), Math.round(r.width), Math.round(r.height)].join(':'));
  });
  // 3. content never ends under the nav: scroll to the end and look at the last visible block
  window.scrollTo(0, document.documentElement.scrollHeight);
  const kids = [...root.children].filter(vis), last = kids[kids.length - 1];
  if (last && last.getBoundingClientRect().bottom > navR.top + 0.5) out.push(`last block hidden under the nav: ${cap(last)} bottom ${last.getBoundingClientRect().bottom.toFixed(1)} > nav top ${navR.top.toFixed(1)}`);
  window.scrollTo(0, 0);
  // 4. everything inside the viewport horizontally; children inside their panel; no clipped text
  root.querySelectorAll('*').forEach(el => {
    if (!vis(el)) return;
    const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    if (cs.position === 'absolute') return;
    if (r.right > vw + 1 || r.left < -1) out.push(`outside the viewport horizontally: ${cap(el)} [${r.left.toFixed(0)}..${r.right.toFixed(0)}]`);
    const panel = el.closest('.panel');
    if (panel && panel !== el) { const p = panel.getBoundingClientRect(); if (r.right > p.right + 1 || r.left < p.left - 1) out.push(`sticks out of its panel: ${cap(el)}`); }
    if ((cs.overflowX === 'hidden' || cs.overflowX === 'clip') && el.scrollWidth > el.clientWidth + 1 && !el.classList.contains('timeline') && !el.classList.contains('pick')) out.push(`clipped content: ${cap(el)} (${el.scrollWidth}>${el.clientWidth})`);
  });
  // 5. touch targets >= 48 (checkbox: its label; hidden file input: its .pick wrapper)
  root.querySelectorAll('button, select, input:not([type=hidden]), summary, label.pick').forEach(el => {
    if (!vis(el) && el.type !== 'checkbox') return;
    let t = el; if (el.type === 'checkbox') t = el.closest('label'); if (el.type === 'file') t = el.closest('label.pick');
    if (!t || !vis(t)) return;
    const r = t.getBoundingClientRect();
    if (r.height < 47.4 || r.width < 47.4) out.push(`touch target ${r.width.toFixed(0)}x${r.height.toFixed(0)} < 48: ${cap(t)}`);
  });
  // geometry signature: every panel and control, rounded
  root.querySelectorAll('.panel, button, input, select, h1, h2').forEach(el => { if (!vis(el)) return; const r = el.getBoundingClientRect(); sig.push([Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)].join(',')); });
  return { out, sig: sig.join(';') };
}

async function overlayCheck(page, vw, vh) {
  return page.evaluate(({ vw, vh }) => {
    const out = [];
    window.__ov = UI.confirm('Test message '.repeat(12), 'OK');
    const ov = document.querySelector('.overlay'), box = document.querySelector('.dialog'); if (!ov || !box) return ['overlay did not open'];
    const b = box.getBoundingClientRect();
    if (b.left < -0.5 || b.right > vw + 0.5 || b.top < -0.5 || b.bottom > vh + 0.5) out.push(`dialog outside viewport [${b.left},${b.top},${b.right},${b.bottom}]`);
    const nav = document.querySelector('nav').getBoundingClientRect();
    const hit = document.elementFromPoint(Math.min(vw - 2, nav.left + 20), nav.top + nav.height / 2);
    if (hit && !ov.contains(hit)) out.push('overlay is below the nav bar');
    box.querySelectorAll('button').forEach(x => { const r = x.getBoundingClientRect(); if (r.height < 47.4) out.push(`dialog button height ${r.height}`); });
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    if (document.querySelector('.overlay')) out.push('Escape does not close the dialog');
    return out;
  }, { vw, vh });
}

(async () => {
  const browser = await launch(); const sigDark = new Map();
  for (const [vw, vh] of VIEWPORTS) for (const locale of LOCALES) for (const scale of SCALES) {
    const cfg = `${vw}x${vh} ${locale} x${scale}`;
    const { ctx, page, errors } = await openApp(browser, bundle, { width: vw, height: vh, theme: 'dark', locale, fontScale: scale });
    for (const screen of SCREENS) {
      await page.evaluate(id => document.querySelector(`nav [data-go="${id}"]`).click(), screen);
      if (screen === 'overview') for (const v of ['shifts', 'shifts-viol', 'weeks', 'days', 'places']) { // UI stage A adds the weeks view, stage B the violation cards
        await page.evaluate(([x, vio, recs]) => { document.querySelector(`[data-view="${x.split('-')[0]}"]`).click(); if (x === 'places') renderPlaces({ rec: recs, recNotes: ['Усечённый блок'] });
        if (x === 'shifts-viol') { renderIssues({ A: { issues: vio.issues }, tl: { end: vio.end } }); const d = document.querySelector('#issuecard details'); if (d) d.open = true; } }, [v, VIOLATIONS, RECORDS]);
        const r = await page.evaluate(inspect, { screen, vw }); checks++; r.out.forEach(m => bad(`${cfg} overview-${v}`, m)); sigDark.set(`${cfg}|overview-${v}`, r.sig);
      } else {
        // fill a result block so result layouts are measured as well
        if (screen === 'journal') await page.evaluate(() => { document.getElementById('dcalc').click(); document.getElementById('jadd').click(); });
        if (screen === 'plan') await page.evaluate(() => { document.getElementById('pcalc').click(); });
        if (screen === 'finance') await page.evaluate(() => { for (const id of ['fcalc', 'tcalc', 'gcalc', 'postcalc']) document.getElementById(id).click(); });
        const r = await page.evaluate(inspect, { screen, vw }); checks++; r.out.forEach(m => bad(`${cfg} ${screen}`, m)); sigDark.set(`${cfg}|${screen}`, r.sig);
      }
    }
    { // UI stage A: the Now card is "known" only with a download moment inside the open tail, then it has Work / Rest tabs.
      // rest mode: the 4-day card downloaded in the evening of its last day; shift mode: a card that ends in a break inside a shift.
      const k = await openApp(browser, bundle, { width: vw, height: vh, theme: 'dark', locale, fontScale: scale, dlAt: Date.UTC(2026, 10, 21, 18, 0) });
      const s2 = await openApp(browser, bundle, { width: vw, height: vh, theme: 'dark', locale, fontScale: scale, withData: false });
      await s2.page.evaluate(([b64, at]) => window.tacholabImport('card_20261123_1300.ddd', b64, at), [shiftDDD(), Date.UTC(2026, 10, 23, 12, 0)]);
      await s2.page.waitForTimeout(50);
      for (const [h, mode] of [[k, 'rest-mode'], [s2, 'shift-mode']]) for (const [i, tab] of [[0, 'work'], [1, 'rest']]) {
        const n = await h.page.evaluate(n => { const b = document.querySelectorAll('#nowcard .seg.mini button'); if (b[n]) b[n].click(); return b.length; }, i);
        if (n !== 2) { bad(`${cfg} overview-now-${mode}`, 'the Now card has no Work/Rest tabs (state not known)'); continue; }
        const r = await h.page.evaluate(inspect, { screen: 'overview', vw }); checks++; r.out.forEach(m => bad(`${cfg} overview-now-${mode}-${tab}`, m));
      }
      for (const h of [k, s2]) { h.errors.forEach(e => bad(cfg, 'page error: ' + e)); await h.ctx.close(); }
    }
    if (scale === 1) { for (const m of await overlayCheck(page, vw, vh)) bad(cfg + ' overlay', m); checks++; }
    errors.forEach(e => bad(cfg, 'page error: ' + e));
    await ctx.close();
  }
  // light theme must not move a single pixel of geometry
  for (const [vw, vh] of [[360, 800], [1280, 720]]) for (const locale of LOCALES) {
    const cfg = `${vw}x${vh} ${locale} x1`;
    const { ctx, page } = await openApp(browser, bundle, { width: vw, height: vh, theme: 'light', locale, fontScale: 1 });
    for (const screen of SCREENS) {
      await page.evaluate(id => document.querySelector(`nav [data-go="${id}"]`).click(), screen);
      if (screen === 'overview') await page.evaluate(() => document.querySelector('[data-view="shifts"]').click());
      if (screen === 'journal') await page.evaluate(() => { document.getElementById('dcalc').click(); document.getElementById('jadd').click(); });
      if (screen === 'plan') await page.evaluate(() => document.getElementById('pcalc').click());
      if (screen === 'finance') await page.evaluate(() => { for (const id of ['fcalc', 'tcalc', 'gcalc', 'postcalc']) document.getElementById(id).click(); });
      const r = await page.evaluate(inspect, { screen, vw }); checks++;
      const key = `${cfg}|${screen === 'overview' ? 'overview-shifts' : screen}`;
      if (sigDark.get(key) !== r.sig) bad(cfg + ' ' + screen, 'light theme changes geometry (themes must change colour only)');
    }
    await ctx.close();
  }
  await browser.close();
  if (fails.size) { for (const [m, cfgs] of fails) console.log('FAIL ' + m + '\n     e.g. ' + cfgs.join(' | ')); }
  console.log(`\nGEOMETRY: ${checks} states checked, ${fails.size} distinct problems`);
  process.exit(fails.size ? 1 : 0);
})().catch(e => { console.error('driver failed:', e); process.exit(3); });
