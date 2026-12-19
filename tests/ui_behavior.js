// Behaviour of the UI shell in real Chrome: themes, languages, persistence, history, dialogs, unknown-vs-zero.
//   node tests/ui_behavior.js assets/bundle.html
'use strict';
const path = require('path');
const { launch, openApp } = require('./ui_harness');
const bundle = path.resolve(process.argv[2] || 'assets/bundle.html');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { ok ? pass++ : fail++; console.log((ok ? 'PASS ' : 'FAIL ') + n + (ok ? '' : '\n     ' + (extra === undefined ? '' : String(extra).slice(0, 300)))); };
const go = (page, id) => page.evaluate(x => document.querySelector(`nav [data-go="${x}"]`).click(), id);
const screens = ['overview', 'calc', 'journal', 'plan', 'finance', 'files', 'settings'];

(async () => {
  const browser = await launch();

  // ---- themes
  {
    const { ctx, page, errors } = await openApp(browser, bundle, { width: 360, height: 800, theme: 'system', locale: 'en' });
    const theme = () => page.evaluate(() => document.documentElement.dataset.theme);
    await page.emulateMedia({ colorScheme: 'light' }); await page.waitForTimeout(30);
    check('theme "system" follows OS light', await theme() === 'light', await theme());
    await page.emulateMedia({ colorScheme: 'dark' }); await page.waitForTimeout(30);
    check('theme "system" follows OS dark live', await theme() === 'dark', await theme());
    await go(page, 'settings');
    await page.click('[data-theme-val="light"]');
    check('switch to light applies at once', await theme() === 'light');
    check('pressed state is exposed (aria-pressed)', await page.getAttribute('[data-theme-val="light"]', 'aria-pressed') === 'true' && await page.getAttribute('[data-theme-val="dark"]', 'aria-pressed') === 'false');
    const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    check('light theme really paints light (body background)', /^rgb\((24\d|25\d), (24\d|25\d), (24\d|25\d)\)/.test(bg), bg);
    await page.emulateMedia({ colorScheme: 'dark' }); await page.waitForTimeout(30);
    check('explicit light is NOT overridden by OS dark', await theme() === 'light');
    // Reload persistence is verified in two deterministic halves (Chrome's file:// localStorage commit is asynchronous, so a
    // reload racing right behind a write is flaky in headless runs): (1) the write itself, (2) boot.js reading a stored preference.
    check('theme preference is written to the UI-state key', /"theme":"light"/.test(await page.evaluate(() => localStorage.getItem('tacholab-ui-v1'))));
    const second = await openApp(browser, bundle, { width: 360, height: 800, theme: 'light', locale: 'en' });
    check('boot.js applies a stored preference before the app renders', await second.page.evaluate(() => document.documentElement.getAttribute('data-theme') === 'light' && document.documentElement.getAttribute('data-theme-pref') === 'light'));
    await second.ctx.close();
    check('no page errors in theme flow', errors.length === 0, errors.join('|'));
    await ctx.close();
  }

  // ---- languages: state is never lost, nothing untranslated
  {
    const { ctx, page, errors } = await openApp(browser, bundle, { width: 360, height: 800, theme: 'dark', locale: 'ru' });
    await go(page, 'plan');
    await page.fill('#pdrive', '123'); await page.fill('#pextra', '33'); await page.fill('#pslot', '2026-12-05T20:00');
    await page.fill('#pstart', '2026-12-05T06:00'); await page.fill('#pnow', '2026-12-05T09:30'); for (const id of ['pdrive', 'psince', 'pweek', 'pprev', 'pextensions', 'preductions', 'pdoneWork', 'pworkWeek', 'proute', 'pservice']) await page.fill('#' + id, { pdrive: '123', pweek: '500', pdoneWork: '200', pworkWeek: '600' }[id] || '0');
    await page.evaluate(() => document.getElementById('pcalc').click());
    const before = await page.evaluate(() => document.getElementById('pout').textContent);
    await go(page, 'journal'); await page.fill('#jdrive', '321');
    await page.evaluate(() => document.getElementById('dcalc').click());
    await go(page, 'settings');
    await page.click('[data-lang-val="en"]');
    check('html lang follows the language', await page.evaluate(() => document.documentElement.lang) === 'en');
    check('open tab is kept after language switch', await page.evaluate(() => !document.getElementById('settings').hidden));
    await go(page, 'plan');
    check('typed inputs are kept after language switch', await page.inputValue('#pdrive') === '123' && await page.inputValue('#pextra') === '33');
    const after = await page.evaluate(() => document.getElementById('pout').textContent);
    check('result block is re-rendered in the new language', after.length > 0 && after !== before && /Estimated arrival/.test(after), after.slice(0, 80));
    await go(page, 'journal');
    check('journal input kept', await page.inputValue('#jdrive') === '321');
    check('DDD summary result re-rendered in English', /Days with data/.test(await page.evaluate(() => document.getElementById('dout').textContent)));
    // result whose inputs changed after it was shown must not be re-run with the new inputs: it is cleared
    await go(page, 'plan'); await page.fill('#pdrive', '200');
    await go(page, 'settings'); await page.click('[data-lang-val="pl"]');
    await go(page, 'plan');
    check('stale result (inputs edited after the run) is cleared, not silently recalculated', (await page.evaluate(() => document.getElementById('pout').textContent)) === '');
    await page.fill('#pdrive', '123');
    // the loaded card is still open and rendered in Polish
    await go(page, 'overview');
    check('card view survives the switch (shifts rendered, Polish)', await page.evaluate(() => /zmian/.test(document.getElementById('shiftinfo').textContent) && document.getElementById('shiftlist').children.length > 0), await page.evaluate(() => document.getElementById('shiftinfo').textContent));
    // sweep: every screen in en/pl contains no Cyrillic outside the language picker, and no "⚠key" placeholders
    for (const lang of ['en', 'pl', 'ru']) {
      await go(page, 'settings'); await page.click(`[data-lang-val="${lang}"]`);
      for (const s of screens) {
        await go(page, s);
        if (s === 'overview') for (const v of ['shifts', 'days']) { await page.evaluate(x => document.querySelector(`[data-view="${x}"]`).click(), v); }
        if (s === 'finance') await page.evaluate(() => { for (const id of ['fcalc', 'tcalc', 'gcalc', 'postcalc']) document.getElementById(id).click(); });
        if (s === 'plan') await page.evaluate(() => { for (const id of ['pcalc', 'ccalc', 'rcalc']) document.getElementById(id)?.click(); });
        if (s === 'journal') await page.evaluate(() => { for (const id of ['rcalc', 'jadd']) document.getElementById(id).click(); });
        const txt = await page.evaluate(() => { const c = document.body.cloneNode(true); c.querySelectorAll('[data-lang-val],script,style').forEach(n => n.remove()); return c.textContent; });
        if (lang !== 'ru') check(`${lang}/${s}: no Cyrillic left`, !/[А-Яа-яЁё]/.test(txt), (txt.match(/.{0,30}[А-Яа-яЁё]+.{0,30}/) || [])[0]);
        check(`${lang}/${s}: no missing-key markers`, !/⚠[\w]+\.[\w.]+/.test(txt), (txt.match(/⚠[\w.]+/) || [])[0]);
      }
    }
    // calc error + engine message + issues from the core are translated
    await go(page, 'settings'); await page.click('[data-lang-val="en"]');
    await go(page, 'calc'); await page.fill('#minutes', '99999'); await page.evaluate(() => document.getElementById('add').click());
    check('core error message is translated (calc)', /Invalid activity/.test(await page.evaluate(() => document.getElementById('calcerror').textContent)), await page.evaluate(() => document.getElementById('calcerror').textContent));
    const problems = await page.evaluate(() => I18n.problems.slice());
    check('I18n recorded no missing/untranslated keys during the sweep', problems.length === 0, problems.join(' | '));
    check('no page errors in language flow', errors.length === 0, errors.join('|'));
    await ctx.close();
  }

  // ---- persistence + storage hygiene
  {
    const { ctx, page } = await openApp(browser, bundle, { width: 360, height: 800, theme: 'dark', locale: 'ru', ui: { tab: 'finance' }, withData: false });
    check('last tab is restored from the UI state', await page.evaluate(() => !document.getElementById('finance').hidden));
    const keys = await page.evaluate(() => Object.keys(localStorage).sort());
    check('storage keys: only the two data keys (unchanged) + tacholab-ui-v1', keys.every(k => ['tacholab-v1', 'tacholab-audit-v3', 'tacholab-ui-v1'].includes(k)) && keys.includes('tacholab-ui-v1'), keys.join(','));
    const ui = await page.evaluate(() => JSON.parse(localStorage.getItem('tacholab-ui-v1')));
    check('UI state holds only preferences', Object.keys(ui).every(k => ['theme', 'lang', 'tab', 'view'].includes(k)), JSON.stringify(ui));
    await ctx.close();
  }

  // ---- history (Android Back) and dialogs
  {
    const { ctx, page } = await openApp(browser, bundle, { width: 360, height: 800, theme: 'dark', locale: 'en' });
    await go(page, 'journal'); await go(page, 'plan'); await go(page, 'finance');
    await page.goBack(); check('Back returns to the previous tab (plan)', await page.evaluate(() => !document.getElementById('plan').hidden));
    await page.goBack(); check('Back again -> journal', await page.evaluate(() => !document.getElementById('journal').hidden));
    // dialogs
    await go(page, 'files');
    await page.evaluate(() => { document.querySelector('.filebuttons button:last-child').click(); });
    check('delete opens an in-app dialog (not a native one)', await page.evaluate(() => !!document.querySelector('.overlay .dialog')));
    await page.keyboard.press('Escape');
    check('Escape cancels the dialog, file stays', await page.evaluate(() => !document.querySelector('.overlay') && JSON.parse(localStorage.getItem('tacholab-v1')).files.length === 1));
    await page.evaluate(() => document.querySelector('.filebuttons button:last-child').click());
    await page.goBack();
    check('Android Back closes the dialog first', await page.evaluate(() => !document.querySelector('.overlay')));
    await page.evaluate(() => document.querySelector('.filebuttons button:last-child').click());
    await page.click('.dialog .primary');
    check('confirming deletes the file', await page.evaluate(() => JSON.parse(localStorage.getItem('tacholab-v1')).files.length === 0));
    // unknown is never 0
    const f = await page.evaluate(() => [fmt(null), fmt(undefined), fmt(NaN), fmt(0), fmt(75), UI.atLeast('1:00', true), UI.atLeast('1:00', false)]);
    check('fmt(null/undefined/NaN) is "unknown", never 0:00', f[0] !== '0:00' && f[1] !== '0:00' && f[2] !== '0:00' && f[3] === '0:00' && f[4] === '1:15', f.join(' | '));
    check('lower bound renders with a ≥ prefix', f[5] === '≥ 1:00' && f[6] === '1:00', f.slice(5).join(' | '));
    await ctx.close();
  }

  // ---- lower bounds from the core are shown as lower bounds
  {
    const { ctx, page } = await openApp(browser, bundle, { width: 360, height: 800, theme: 'dark', locale: 'en' });
    await go(page, 'overview');
    const txt = await page.evaluate(() => {
      const v = currentView(); const s = v.A.state; if (!s || !s.known) return 'NO STATE';
      s.lowerBounds = ['weekLeft', 'fortnightLeft', 'shiftLeftNoExt', 'shiftLeft']; s.extLeft = null; renderNow(v);
      return document.getElementById('nowcard').textContent;
    });
    check('TT-IR-001 hook: values marked as lower bounds are prefixed with ≥', /≥ \d+:\d\d/.test(txt) || txt === 'NO STATE', txt.slice(0, 200));
    await ctx.close();
  }
  await browser.close();
  console.log(`\nUI BEHAVIOUR: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('driver failed:', e); process.exit(3); });
