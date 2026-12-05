'use strict';
/* UI shell services (Layout Integrity Contract, UI-016…030). Loaded before app.js. No business logic here.
   - UI.state:    small persisted UI state ('tacholab-ui-v1': theme, language, last tab, shift/day mode). Never mixed with data keys.
   - UI.alert / UI.confirm: ONE overlay manager instead of window.alert/confirm (native dialogs break the shell, ignore themes
                  and cannot be tested). Promise based, queued, Escape / Android Back = cancel, focus returns to the opener.
   - UI.shell:    measures the bottom bar into --nav-h so content can never end up under it, at any font scale.
   - UI.fmtMin / UI.atLeast: unknown is never rendered as 0 (UI-027); a lower bound is rendered as "≥ value" (TT-IR-001). */
const UI = (function () {
  const KEY = 'tacholab-ui-v1';
  let st = {};
  try { st = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { st = {}; }
  if (typeof st !== 'object' || Array.isArray(st)) st = {};
  const get = (k, d) => (st[k] === undefined ? d : st[k]);
  const set = (k, v) => { st = { ...st, [k]: v }; try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) { /* UI state is a convenience, never fatal */ } };

  // ---------- overlay manager ----------
  const queue = []; let current = null, opener = null;
  function mk(tag, cls, text) { const x = document.createElement(tag); if (cls) x.className = cls; if (text !== undefined) x.textContent = text; return x; }
  function show() {
    if (current || !queue.length) return;
    const job = queue.shift(); opener = document.activeElement;
    const root = mk('div', 'overlay'), box = mk('div', 'dialog'), title = mk('h2', undefined, job.title), msg = mk('p', undefined, job.message), actions = mk('div', 'actions');
    box.setAttribute('role', job.confirm ? 'alertdialog' : 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-labelledby', 'dlg-title'); box.setAttribute('aria-describedby', 'dlg-msg');
    title.id = 'dlg-title'; msg.id = 'dlg-msg';
    const done = ok => { if (!current) return; document.removeEventListener('keydown', onKey, true); root.remove(); current = null; try { if (opener && opener.focus) opener.focus(); } catch (e) { /* element gone */ } job.resolve(ok); show(); };
    const okBtn = mk('button', 'primary', job.confirm ? job.okLabel : T('ui.ok')); okBtn.type = 'button'; okBtn.onclick = () => done(true);
    if (job.confirm) { const no = mk('button', 'secondary', T('ui.cancel')); no.type = 'button'; no.onclick = () => done(false); actions.append(no); }
    actions.append(okBtn); box.append(title, msg, actions); root.append(box);
    root.addEventListener('click', e => { if (e.target === root && job.confirm) done(false); });
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); done(!job.confirm); }
      else if (e.key === 'Tab') { const f = box.querySelectorAll('button'); if (!f.length) return; const a = document.activeElement, first = f[0], last = f[f.length - 1]; if (e.shiftKey && a === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && a === last) { e.preventDefault(); first.focus(); } }
    }
    document.addEventListener('keydown', onKey, true);
    document.body.append(root); current = { done, root }; okBtn.focus();
  }
  function open(job) { return new Promise(resolve => { queue.push({ ...job, resolve }); show(); }); }
  const alertBox = message => open({ title: T('ui.notice'), message: String(message), confirm: false });
  const confirmBox = (message, okLabel) => open({ title: T('ui.confirmTitle'), message: String(message), confirm: true, okLabel: okLabel || T('ui.ok') });
  // Android Back while a dialog is open: close it instead of leaving the screen underneath
  window.addEventListener('popstate', () => { if (current) current.done(false); });

  // ---------- generated status lines ----------
  // A status line (import result, error text...) is stored as a function, not as a string, so it is re-rendered in the new language.
  const says = new Map();
  function say(id, fn) {
    const e = document.getElementById(id); if (!e) return;
    if (fn) { says.set(id, fn); e.textContent = fn(); } else { says.delete(id); e.textContent = ''; }
  }
  function resay() { for (const [id, fn] of says) { const e = document.getElementById(id); if (e) e.textContent = fn(); } }

  // ---------- shell geometry ----------
  function measureShell() {
    const nav = document.querySelector('nav'); if (!nav) return;
    const h = Math.ceil(nav.getBoundingClientRect().height);
    if (h > 0) document.documentElement.style.setProperty('--nav-h', h + 'px');
  }
  function shell() {
    measureShell();
    const nav = document.querySelector('nav');
    if (nav && typeof ResizeObserver === 'function') new ResizeObserver(measureShell).observe(nav);
    window.addEventListener('resize', measureShell); window.addEventListener('orientationchange', measureShell);
  }

  // ---------- numbers that may be unknown ----------
  const fmtMin = m => (Number.isFinite(m) ? (m < 0 ? '−' : '') + Math.floor(Math.abs(m) / 60) + ':' + String(Math.abs(m) % 60).padStart(2, '0') : T('common.unknown'));
  const atLeast = (text, isLowerBound) => (isLowerBound ? T('common.atLeast', { v: text }) : text);

  return { get, set, say, resay, alert: alertBox, confirm: confirmBox, shell, measureShell, fmtMin, atLeast, get state() { return st; } };
})();

// Language is resolved before app.js renders anything: the first paint is already in the right language (UI-003).
I18n.init(UI.get('lang', 'auto'));
