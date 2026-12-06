// Screenshot capture + pixel comparison for visual regression (UI-025). Not a gate by itself:
// baselines are produced by CI on a pinned image; locally this tool answers "did this change move pixels?".
//   capture: node tests/ui_shots.js capture <bundle.html> <outDir> [--theme dark|light] [--locale ru|en|pl] [--hide-nav]
//   compare: node tests/ui_shots.js compare <dirA> <dirB>
'use strict';
const fs = require('fs'), path = require('path');
const { launch, openApp } = require('./ui_harness');
const [cmd, a, b, ...rest] = process.argv.slice(2);
const opt = (n, d) => { const i = rest.indexOf(n); return i >= 0 ? rest[i + 1] : d; };

const VIEWPORTS = [[320, 568], [360, 800], [412, 915], [800, 1280], [1280, 720]];
const SCREENS = ['overview', 'calc', 'journal', 'plan', 'finance', 'files', 'settings', 'archive', 'more'];

async function capture() {
  const bundle = a, out = b; fs.mkdirSync(out, { recursive: true });
  const browser = await launch(); let n = 0;
  for (const [w, h] of VIEWPORTS) {
    const { ctx, page } = await openApp(browser, bundle, { width: w, height: h, theme: opt('--theme', 'dark'), locale: opt('--locale', 'ru') });
    if (rest.includes('--hide-nav')) await page.evaluate(() => { document.querySelector('nav').style.visibility = 'hidden'; });
    for (const s of SCREENS) {
      await page.evaluate(id => document.querySelector(`[data-go="${id}"]`).click(), s);
      if (s === 'overview') {
        for (const v of ['shifts', 'days']) { await page.evaluate(x => document.querySelector(`[data-view="${x}"]`).click(), v); await page.screenshot({ path: path.join(out, `${w}x${h}_overview-${v}.png`), fullPage: true }); n++; }
      } else { await page.screenshot({ path: path.join(out, `${w}x${h}_${s}.png`), fullPage: true }); n++; }
    }
    await ctx.close();
  }
  await browser.close(); console.log('captured', n, 'screenshots ->', out);
}

async function compare() {
  const sharp = require(require.resolve('sharp', { paths: ['/home/claude/.npm-global/lib/node_modules', process.cwd()] }));
  let same = 0, diff = 0;
  for (const f of fs.readdirSync(a).filter(x => x.endsWith('.png')).sort()) {
    const pb = path.join(b, f); if (!fs.existsSync(pb)) { console.log('MISSING', f); diff++; continue; }
    const A = await sharp(path.join(a, f)).raw().toBuffer({ resolveWithObject: true }), B = await sharp(pb).raw().toBuffer({ resolveWithObject: true });
    if (A.info.width !== B.info.width || A.info.height !== B.info.height) { console.log(`SIZE  ${f}: ${A.info.width}x${A.info.height} -> ${B.info.width}x${B.info.height}`); diff++; continue; }
    let n = 0, minY = 1e9, maxY = -1; const ch = A.info.channels;
    for (let i = 0; i < A.data.length; i += ch) if (A.data[i] !== B.data[i] || A.data[i + 1] !== B.data[i + 1] || A.data[i + 2] !== B.data[i + 2]) { n++; const y = Math.floor(i / ch / A.info.width); if (y < minY) minY = y; if (y > maxY) maxY = y; }
    if (n === 0) same++; else { diff++; console.log(`DIFF  ${f}: ${n} px (${(100 * n / (A.info.width * A.info.height)).toFixed(2)}%), rows ${minY}-${maxY}`); }
  }
  console.log(`\nSHOTS: ${same} identical, ${diff} different`); process.exit(diff ? 1 : 0);
}
(cmd === 'capture' ? capture() : cmd === 'compare' ? compare() : Promise.reject(new Error('usage: capture|compare'))).catch(e => { console.error(e); process.exit(2); });
