// Layout check: opens the UI in headless Chrome at 320/360/412 px, on demo data and on stress data,
// walks every tab and fails if anything sticks out of the viewport.
// Needs playwright-core (npm i playwright-core) and an installed Chrome.
// Font scale 1.3 emulates the Android system text size (WebView text zoom). --zoom 1,1.3 is the default.
// Usage (PowerShell):
//   $env:NODE_PATH="<dir with node_modules>"; node tools/layout_check.js [--page index.html|bundle.html]
//       [--widths 320,360,412] [--chrome "C:\Program Files\Google\Chrome\Application\chrome.exe"]
//       [--ddd card.ddd] [--shots local/shots]
// --ddd adds a scenario with a REAL card (read locally, nothing is written anywhere except --shots).
// Checks per tab: documentElement.scrollWidth <= innerWidth; rect.right <= innerWidth and rect.left >= 0 for every
// visible element; text clipped inside its own box (scrollWidth > clientWidth with overflow other than visible);
// bottom navigation: at most 5 items, label font >= 11 px, nothing cut off.
'use strict';
process.env.TZ = process.env.TZ || 'Europe/Warsaw';
const fs = require('fs'), path = require('path'), http = require('http');
let pw; try { pw = require('playwright-core'); } catch (e) { pw = require('playwright'); }
const root = path.resolve(__dirname, '..');
const a = process.argv.slice(2), opt = (n, d) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : d; };
const PAGE = opt('--page', 'index.html'), WIDTHS = opt('--widths', '320,360,412').split(',').map(Number);
const SHOTS = opt('--shots', null), DDD = opt('--ddd', null), ZOOMS = opt('--zoom', '1,1.3').split(',').map(Number); // 1.3 = Android system font scale
const SCREENS = ['overview', 'calc', 'files', 'journal', 'plan', 'finance', 'settings', 'archive', 'more'];
const KEY = 'tacholab-v1', AUDIT_KEY = 'tacholab-audit-v3';

// ---------- synthetic stress data (no personal data) ----------
const LONG = 'W'.repeat(90), HUGE = '9'.repeat(18);
function dayList(n, lastKind) {
  // n UTC days ending 2026-12-05; pattern: rest, 4:30 drive, 45 break, drive, work, long rest. Day 3 has a 5:30 drive with no break.
  const days = []; const end = Date.UTC(2026, 11, 5);
  for (let i = n - 1; i >= 0; i--) {
    const date = new Date(end - i * 86400000).toISOString().slice(0, 10);
    let iv;
    if (i === 3) iv = [{ a: 0, b: 300, t: 'rest' }, { a: 300, b: 630, t: 'drive' }, { a: 630, b: 700, t: 'work' }, { a: 700, b: 1440, t: 'rest' }];
    else iv = [{ a: 0, b: 360, t: 'rest' }, { a: 360, b: 630, t: 'drive' }, { a: 630, b: 675, t: 'rest' }, { a: 675, b: 945, t: 'drive' }, { a: 945, b: 1005, t: 'work' }, { a: 1005, b: 1440, t: 'rest' }];
    if (i === 0) iv = lastKind === 'shift'
      ? [{ a: 0, b: 360, t: 'rest' }, { a: 360, b: 1440, t: 'unknown', open: true, openType: 'drive' }]
      : [{ a: 0, b: 360, t: 'rest' }, { a: 360, b: 630, t: 'drive' }, { a: 630, b: 675, t: 'rest' }, { a: 675, b: 800, t: 'drive' }, { a: 800, b: 1440, t: 'unknown', open: true, openType: 'rest' }];
    days.push({ date, intervals: iv });
  }
  return days;
}
function stressState(lastKind) {
  const dl = Date.UTC(2026, 11, 5, 14, 37);
  const f = { hash: 'h'.repeat(64), name: 'card_20261205_1537_' + LONG + '.ddd', size: 99999999, generation: 'G2', card: 'PL:' + 'X'.repeat(40), downloadedAt: dl, dlSource: 'name',
    importedAt: dl, first: '2026-10-27', last: '2026-12-05', dayCount: 40, days: dayList(40, lastKind) };
  return { files: [f], calc: [] };
}
function stressAudit() {
  const rows = [{ id: 'a1', start: '2026-12-01T05:00', end: '2026-12-01T19:00', drive: '540', work: '120', other: '30' }];
  return { rows, fields: {} };
}
function realState(file) {
  const Tacho = require(path.join(root, 'assets/engine.js'));
  const bytes = new Uint8Array(fs.readFileSync(file)), p = Tacho.parseDDD(bytes);
  const m = /card_(\d{4})(\d\d)(\d\d)_(\d\d)(\d\d)/.exec(path.basename(file));
  const dl = m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime() + 59999 : null;
  return { files: [{ hash: 'r'.repeat(64), name: path.basename(file), size: bytes.length, raw: Buffer.from(bytes).toString('base64'), generation: p.generation,
    card: p.card || null, downloadedAt: dl, dlSource: dl ? 'name' : null, importedAt: Date.now(), first: p.days[0].date, last: p.days[p.days.length - 1].date, dayCount: p.days.length }], calc: [] };
}

// ---------- static server ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
function serve() {
  return new Promise(res => {
    const s = http.createServer((q, r) => {
      const f = path.join(root, 'assets', path.basename(decodeURIComponent(q.url.split('?')[0])) || 'index.html');
      fs.readFile(f, (e, d) => { if (e) { r.writeHead(404); r.end(); } else { r.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' }); r.end(d); } });
    }).listen(0, '127.0.0.1', () => res(s));
  });
}

// ---------- in-page measurement ----------
function measure(withNav) {
  const W = window.innerWidth, bad = [];
  const name = e => (e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (e.className && typeof e.className === 'string' ? '.' + e.className.trim().split(/\s+/).join('.') : ''));
  const snip = e => (e.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40);
  const doc = document.documentElement;
  if (doc.scrollWidth > W) bad.push({ kind: 'page-scroll', el: 'html', text: `scrollWidth ${doc.scrollWidth} > ${W}` });
  for (const e of document.body.querySelectorAll('*')) {
    if (!e.getClientRects().length) continue;
    const cs = getComputedStyle(e); if (cs.visibility === 'hidden') continue;
    if (e.closest('input[type=file]') || e.matches('input[type=file]')) continue;
    const r = e.getBoundingClientRect(); if (!r.width && !r.height) continue;
    if (r.right > W + 0.5 || r.left < -0.5) bad.push({ kind: 'outside', el: name(e), text: snip(e), right: Math.round(r.right), left: Math.round(r.left) });
    // content must stay inside its card: right edge of the content box of the nearest card-like ancestor
    const card = e.parentElement && e.parentElement.closest('.panel,.metric,.result,.shift,.hero');
    if (card && cs.position !== 'absolute' && !e.matches('.pick,.pick *')) {
      const cr = card.getBoundingClientRect(), ccs = getComputedStyle(card);
      const lim = cr.right - parseFloat(ccs.borderRightWidth) - parseFloat(ccs.paddingRight);
      if (r.right > lim + 1) bad.push({ kind: 'outside-card', el: name(e), text: snip(e), right: Math.round(r.right), left: Math.round(lim) });
    }
    if (cs.overflowX !== 'visible' && e.scrollWidth > e.clientWidth + 1 && !e.matches('.timeline,.pick,.pick input,input,select,textarea,progress')) bad.push({ kind: 'clipped', el: name(e), text: snip(e), sw: e.scrollWidth, cw: e.clientWidth });
  }
  const nav = withNav ? [...document.querySelectorAll('nav button')].filter(b => b.getClientRects().length) : [];
  if (withNav && nav.length > 5) bad.push({ kind: 'nav-count', el: 'nav', text: nav.length + ' items (max 5)' });
  for (const b of nav) {
    const fs = parseFloat(getComputedStyle(b).fontSize); if (fs < 11) bad.push({ kind: 'nav-font', el: name(b), text: b.textContent.trim() + ' ' + fs + 'px (min 11)' });
    if (b.scrollWidth > b.clientWidth + 1) bad.push({ kind: 'nav-clipped', el: name(b), text: b.textContent.trim() });
  }
  return bad;
}
// fill every text/number field with stress values and press every non-destructive button, so result blocks get long content
function stressFill(scope) {
  const root = document.getElementById(scope) || document;
  for (const i of root.querySelectorAll('input')) {
    if (i.type === 'number') i.value = '999999999999999999'; else if (i.type === 'text') i.value = 'W'.repeat(90); else continue;
    i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true }));
  }
  for (const b of root.querySelectorAll('button')) if (!b.closest('.pick') && !b.matches('.danger,#ble,#clearcalc,[data-go]') && b.getClientRects().length) { try { b.click(); } catch (e) { /* ignore */ } }
  for (const d of root.querySelectorAll('details')) d.open = true;
}

// emulate the Android WebView text zoom: every element's font-size x z (originals remembered, so repeated calls do not compound)
function applyZoom(z) {
  const m = window.__zs || (window.__zs = new WeakMap());
  const els = [...document.querySelectorAll('html, body, body *')];
  const sizes = els.map(e => { if (!m.has(e)) m.set(e, parseFloat(getComputedStyle(e).fontSize)); return m.get(e); });
  els.forEach((e, i) => e.style.setProperty('font-size', (sizes[i] * z) + 'px', 'important'));
}

(async () => {
  const srv = await serve(), base = `http://127.0.0.1:${srv.address().port}/${PAGE}`;
  const exe = opt('--chrome', process.env.CHROME);
  const browser = await pw.chromium.launch(exe ? { executablePath: exe, args: ['--no-sandbox'] } : { channel: 'chrome', args: ['--no-sandbox'] });
  const scenarios = [['demo', null], ['stress-rest', stressState('rest')], ['stress-shift', stressState('shift')]];
  if (DDD) scenarios.push(['real', realState(DDD)]);
  let total = 0, runs = 0; const lines = [];
  for (const [sname, st] of scenarios) for (const w of WIDTHS) for (const z of ZOOMS) {
    const ctx = await browser.newContext({ viewport: { width: w, height: 740 }, deviceScaleFactor: 1 });
    const page = await ctx.newPage(); const errs = [];
    page.on('pageerror', e => errs.push('pageerror: ' + e.message)); page.on('dialog', d => d.dismiss());
    if (st) await page.addInitScript(([k, v, ak, av]) => { localStorage.setItem(k, v); localStorage.setItem(ak, av); }, [KEY, JSON.stringify(st), AUDIT_KEY, JSON.stringify(stressAudit())]);
    await page.goto(base); await page.waitForTimeout(150);
    if (!st) { await page.evaluate(() => document.getElementById('demo').click()); await page.waitForTimeout(100); }
    for (const id of SCREENS) {
      await page.evaluate(i => go(i), id); await page.waitForTimeout(60);
      if (st) { await page.evaluate(stressFill, id); await page.waitForTimeout(60); }
      if (z !== 1) await page.evaluate(applyZoom, z);
      let bad = await page.evaluate(measure, id === SCREENS[0]);
      if (id === 'overview') { // sub-views: day view, every "show more" / details
        for (const v of await page.$$('[data-view]')) { try { await v.click(); await page.waitForTimeout(60); if (z !== 1) await page.evaluate(applyZoom, z); bad = bad.concat(await page.evaluate(measure, false)); } catch (e) { /* hidden */ } }
        await page.evaluate(() => { document.querySelectorAll('details').forEach(d => d.open = true); });
        bad = bad.concat(await page.evaluate(measure, false));
      }
      if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${sname}-${w}-x${z}-${id}.png`), fullPage: true }); }
      const seen = new Set(), uniq = bad.filter(b => { const k = b.kind + b.el + b.text; if (seen.has(k)) return false; seen.add(k); return true; });
      runs++; total += uniq.length;
      if (uniq.length) { lines.push(`FAIL ${sname} ${w}px x${z} [${id}] ${uniq.length}`); uniq.slice(0, 12).forEach(b => lines.push(`     ${b.kind} ${b.el} "${b.text}"` + (b.right !== undefined ? ` right=${b.right} left=${b.left}` : '') + (b.sw ? ` sw=${b.sw} cw=${b.cw}` : ''))); }
    }
    for (const e of errs) lines.push(`ERROR ${sname} ${w}px x${z} ${e}`);
    total += errs.length; await ctx.close();
  }
  await browser.close(); srv.close();
  console.log(lines.join('\n'));
  console.log(`${PAGE}: ${runs} checks (${scenarios.length} scenarios x ${WIDTHS.length} widths x ${ZOOMS.length} font scales x ${SCREENS.length} tabs), ${total} problems`);
  process.exit(total ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
