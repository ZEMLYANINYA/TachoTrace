// Shared browser harness for UI tests (geometry, screenshots). Runs the bundled app in real Chrome via Playwright.
// Needs: node + `playwright` (global or NODE_PATH) and a Chrome/Chromium (CHROME_PATH or /usr/bin/google-chrome; CI can use Playwright's own).
'use strict';
const path = require('path');
const fs = require('fs');

function loadPlaywright() {
  try { return require('playwright'); } catch (e) { /* try global prefix */ }
  const roots = [process.env.NODE_PATH, '/home/claude/.npm-global/lib/node_modules', '/usr/lib/node_modules', '/usr/local/lib/node_modules'].filter(Boolean).join(':').split(':');
  for (const r of roots) { try { return require(path.join(r, 'playwright')); } catch (e) { /* next */ } }
  throw new Error('playwright not found: npm i -D playwright');
}

// synthetic card file: 4 days, deterministic (same bytes as tests/smoke_bundle.js builder)
function syntheticDDD() {
  const DAY = 86400, d0 = Math.floor(Date.UTC(2026, 10, 20) / 1000);
  const mk = (sec, ch) => { const len = 12 + 2 * ch.length, b = new Uint8Array(len); b[2] = len >> 8; b[3] = len & 255; b[4] = sec >>> 24; b[5] = (sec >>> 16) & 255; b[6] = (sec >>> 8) & 255; b[7] = sec & 255; ch.forEach(([m, a], i) => { const x = (a << 11) | m; b[12 + 2 * i] = x >> 8; b[13 + 2 * i] = x & 255; }); return b; };
  // activity codes: 0 rest, 1 availability, 2 work, 3 drive
  const days = [
    [[0, 0], [360, 2], [390, 3], [525, 0], [540, 3], [675, 0], [705, 2], [750, 3], [930, 1], [960, 2], [990, 0]],
    [[0, 0], [420, 3], [690, 0], [735, 3], [960, 2], [1000, 0]],
    [[0, 0], [300, 2], [330, 3], [600, 0], [645, 3], [900, 1], [960, 0]],
    [[0, 0], [360, 3], [630, 0]]
  ];
  const recs = days.map((ch, i) => mk(d0 + i * DAY, ch));
  for (let i = 1; i < recs.length; i++) { recs[i][0] = recs[i - 1].length >> 8; recs[i][1] = recs[i - 1].length & 255; }
  const cap = recs.reduce((a, r) => a + r.length, 0), data = new Uint8Array(4 + cap);
  data[2] = recs[0].length >> 8; data[3] = recs[0].length & 255;
  let o = 4; for (const r of recs) { data.set(r, o); o += r.length; }
  const file = new Uint8Array(5 + data.length); file.set([0x05, 0x04, 0x02, data.length >> 8, data.length & 255]); file.set(data, 5);
  return Buffer.from(file).toString('base64');
}

// one-day card whose last day ends in an open break inside a shift (same bytes as the Bluetooth fixture of tests/golden_ru.js).
// Imported with a download moment inside that day, the Now card is "known" and in shift mode (Work tab with limits).
function shiftDDD() {
  const d0 = Math.floor(Date.UTC(2026, 10, 20) / 1000), DAY = 86400;
  const mk = (sec, ch) => { const len = 12 + 2 * ch.length, b = new Uint8Array(len); b[2] = len >> 8; b[3] = len & 255; b[4] = sec >>> 24; b[5] = (sec >>> 16) & 255; b[6] = (sec >>> 8) & 255; b[7] = sec & 255; ch.forEach(([m, a], i) => { const x = (a << 11) | m; b[12 + 2 * i] = x >> 8; b[13 + 2 * i] = x & 255; }); return b; };
  const r = mk(d0 + 3 * DAY, [[0, 0], [300, 3], [600, 0]]);
  const data = new Uint8Array(4 + r.length); data.set(r, 4);
  const f = new Uint8Array(5 + data.length); f.set([0x05, 0x04, 0x02, data.length >> 8, data.length & 255]); f.set(data, 5);
  return Buffer.from(f).toString('base64');
}

async function launch() {
  const pw = loadPlaywright();
  const exe = process.env.CHROME_PATH || (fs.existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined);
  return pw.chromium.launch({ executablePath: exe, args: ['--no-sandbox', '--disable-gpu'] });
}

// Opens a fresh page with preferences preset (locale/theme), clock frozen, optional data loaded.
async function openApp(browser, bundlePath, { width, height, theme = 'dark', locale = 'ru', fontScale = 1, withData = true, tz = 'Europe/Warsaw', ui = {}, dlAt = Date.UTC(2026, 10, 24, 12, 0) }) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, timezoneId: tz, locale: locale === 'pl' ? 'pl-PL' : locale === 'en' ? 'en-GB' : 'ru-RU', reducedMotion: 'reduce', colorScheme: theme === 'light' ? 'light' : 'dark' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console.error: ' + m.text()); });
  await page.clock.install({ time: new Date(2026, 11, 5, 10, 0, 0) });
  await page.addInitScript(([th, lo, extra]) => { try { if (!localStorage.getItem('tacholab-ui-v1')) localStorage.setItem('tacholab-ui-v1', JSON.stringify({ lang: lo, theme: th, ...extra })); } catch (e) { /* ignore */ } }, [theme, locale, ui]);
  await page.goto('file://' + path.resolve(bundlePath));
  // CSSOM writes are allowed by the CSP (only style attributes / <style> injection are blocked) - keeps the CSP in force during tests
  if (fontScale !== 1) await page.evaluate(v => document.documentElement.style.setProperty('--fs-scale', String(v)), fontScale);
  if (withData) {
    await page.evaluate(([b64, at]) => window.tacholabImport('card_20261203_2150.ddd', b64, at), [syntheticDDD(), dlAt]);
    await page.waitForTimeout(50);
  }
  return { ctx, page, errors };
}

module.exports = { launch, openApp, syntheticDDD, shiftDDD, loadPlaywright };
