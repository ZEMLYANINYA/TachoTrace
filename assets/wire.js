'use strict';
/* Last script: wires the shell (theme + language switches, nav height, restored tab) after every module exists. */
(function () {
  function markPressed(group, value) {
    document.querySelectorAll('[data-' + group + '-val]').forEach(b => {
      const on = b.getAttribute('data-' + group + '-val') === value;
      b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  function setTheme(pref) { UI.set('theme', pref); window.__applyTheme(pref); markPressed('theme', pref); }
  function setLang(pref) {
    UI.set('lang', pref); I18n.setPref(pref); markPressed('lang', pref);
    UI.measureShell(); // nav labels have different widths per language
  }
  document.querySelectorAll('[data-theme-val]').forEach(b => b.addEventListener('click', () => setTheme(b.getAttribute('data-theme-val'))));
  document.querySelectorAll('[data-lang-val]').forEach(b => b.addEventListener('click', () => setLang(b.getAttribute('data-lang-val'))));
  I18n.onChange(() => { rerenderAll(); });
  markPressed('theme', UI.get('theme', 'system')); markPressed('lang', UI.get('lang', 'auto'));
  UI.shell();
  const h = location.hash.slice(1);
  show(SCREENS.includes(h) ? h : UI.get('tab', 'overview'));
  try { if (SCREENS.includes(h)) history.replaceState(null, '', '#' + h); } catch (e) { /* ignore */ }
})();
