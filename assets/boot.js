'use strict';
/* Runs from <head>, before the first paint (bundled as a hashed inline script, so the CSP stays strict).
   Resolves the theme preference (system | light | dark) into <html data-theme>, so a dark phone never flashes a light page.
   The preference lives in the UI-state key 'tacholab-ui-v1' (separate from the data keys, never mixed with stored cards). */
(function () {
  var root = document.documentElement, st = {};
  try { st = JSON.parse(localStorage.getItem('tacholab-ui-v1')) || {}; } catch (e) { st = {}; }
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;
  function resolve(pref) { return pref === 'light' || pref === 'dark' ? pref : (mq && mq.matches ? 'light' : 'dark'); }
  function applyTheme(pref) {
    if (pref !== 'light' && pref !== 'dark') pref = 'system';
    root.setAttribute('data-theme-pref', pref);
    root.setAttribute('data-theme', resolve(pref));
  }
  applyTheme(st.theme);
  // "system" follows the OS live (Android night mode changes while the app is open)
  if (mq && mq.addEventListener) mq.addEventListener('change', function () { if (root.getAttribute('data-theme-pref') === 'system') applyTheme('system'); });
  window.__applyTheme = applyTheme;
})();
