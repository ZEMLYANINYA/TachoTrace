'use strict';
/* TachoTrace i18n (UI-003). Locales: ru-RU, en-GB, pl-PL. English is the fallback language.
   Rules this module enforces and tests/ui_contract.js verifies:
   - no user-facing text in code: every string is a dictionary key (lang_*.js), HTML uses data-i18n / data-i18n-attrs;
   - plural forms come from Intl.PluralRules, never from `n === 1` logic;
   - numbers, money and dates use the locale of the UI, not of the phone and not a hard-coded one;
   - a missing key renders as "⚠key" and is recorded in I18n.problems (visible, countable, test-failing) instead of silently falling back to a wrong language;
   - messages coming from the calculation core (engine/shifts/legal, still Russian source text until TT-IR-001 is merged)
     are translated here by exact source text (dict.core) or by pattern, so the core is not touched. */
const I18n = (function () {
  const LOCALES = ['ru', 'en', 'pl'];
  const TAGS = { ru: 'ru-RU', en: 'en-GB', pl: 'pl-PL' };
  const FALLBACK = 'en';
  const APP = 'TachoTrace';
  const dicts = {}, listeners = [], problems = [];
  let locale = FALLBACK, pref = 'auto';

  // Core messages that carry a variable part: [source prefix, key]. Source text is the Russian string thrown by legal.js.
  const CORE_PREFIX = [['Проверь поле: ', 'core.checkField'], ['Нужно целое число: ', 'core.needInteger']];
  const CORE_REGEX = [[/^Суточный отдых не уложился в 24 ч от начала смены: в окне (\d+:\d\d), нужно не меньше 9:00$/, 'core.restShort', ['win']],
    [/^Транспортные средства: длина блока (\d+) не сходится с записью (\d+) Б$/, 'core.recShapeVeh', ['len', 'rec']],
    [/^Места: длина блока (\d+) не сходится с записью (\d+) Б$/, 'core.recShapePl', ['len', 'rec']]];

  function register(code, dict) { dicts[code] = dict; }
  function problem(kind, key) {
    const s = kind + ':' + key;
    if (problems.indexOf(s) < 0) { problems.push(s); if (typeof console !== 'undefined' && console.warn) console.warn('[i18n] ' + s); }
  }
  function lookup(code, key) {
    const d = dicts[code];
    return d && d.strings && Object.prototype.hasOwnProperty.call(d.strings, key) ? d.strings[key] : undefined;
  }
  function detect(p) {
    if (LOCALES.indexOf(p) >= 0) return p;
    const list = (navigator.languages && navigator.languages.length) ? navigator.languages : [navigator.language || ''];
    for (let i = 0; i < list.length; i++) {
      const base = String(list[i]).toLowerCase().split('-')[0];
      if (LOCALES.indexOf(base) >= 0) return base;
    }
    return FALLBACK;
  }
  function interp(s, params) {
    return s.replace(/\{(\w+)\}/g, function (m, k) { return params && params[k] !== undefined ? String(params[k]) : (k === 'app' ? APP : m); });
  }
  function t(key, params) {
    let code = locale, v = lookup(code, key);
    if (v === undefined && locale !== FALLBACK) { code = FALLBACK; v = lookup(code, key); if (v !== undefined) problem('fallback', key); }
    if (v === undefined) { problem('missing', key); return '⚠' + key; }
    if (typeof v === 'object') {
      const n = params ? Number(params.n) : NaN;
      if (!Number.isFinite(n)) { problem('plural-no-n', key); return '⚠' + key; }
      const cat = new Intl.PluralRules(TAGS[code]).select(n);
      v = v[cat] !== undefined ? v[cat] : v.other;
    }
    return interp(v, params);
  }
  function has(key) { return lookup(locale, key) !== undefined || lookup(FALLBACK, key) !== undefined; }

  function coreField(name) {
    const k = 'field.' + name;
    if (has(k)) return t(k);
    const tbl = (dicts[locale] && dicts[locale].core) || {};
    return Object.prototype.hasOwnProperty.call(tbl, name) ? tbl[name] : name;
  }
  // Translate a message produced by the calculation core. Russian is the core's source language.
  function core(msg) {
    if (typeof msg !== 'string') return msg;
    for (let i = 0; i < CORE_PREFIX.length; i++) if (msg.indexOf(CORE_PREFIX[i][0]) === 0) return t(CORE_PREFIX[i][1], { field: coreField(msg.slice(CORE_PREFIX[i][0].length)) });
    if (locale === 'ru') return msg;
    const tbl = (dicts[locale] && dicts[locale].core) || {};
    if (Object.prototype.hasOwnProperty.call(tbl, msg)) return tbl[msg];
    for (let i = 0; i < CORE_REGEX.length; i++) {
      const m = CORE_REGEX[i][0].exec(msg);
      if (m) { const p = {}; CORE_REGEX[i][2].forEach(function (name, j) { p[name] = m[j + 1]; }); return t(CORE_REGEX[i][1], p); }
    }
    if (/[А-Яа-яЁё]/.test(msg)) problem('core-untranslated', msg); // a Russian core message with no entry in dict.core
    return msg;
  }

  function apply(root) {
    const scope = root || document;
    scope.querySelectorAll('[data-i18n]').forEach(function (el) { el.textContent = t(el.getAttribute('data-i18n')); });
    scope.querySelectorAll('[data-i18n-attrs]').forEach(function (el) {
      el.getAttribute('data-i18n-attrs').split(';').forEach(function (pair) { const i = pair.indexOf(':'); if (i > 0) el.setAttribute(pair.slice(0, i), t(pair.slice(i + 1))); });
    });
    if (!root) document.documentElement.setAttribute('lang', locale);
  }
  function setPref(p, silent) {
    pref = p === 'auto' || LOCALES.indexOf(p) >= 0 ? p : 'auto';
    locale = detect(pref);
    apply();
    if (!silent) listeners.slice().forEach(function (fn) { try { fn(locale); } catch (e) { /* a broken listener must not block the others */ } });
  }
  function init(p) { setPref(p, true); }
  function onChange(fn) { listeners.push(fn); }

  const tag = function () { return TAGS[locale]; };
  const num = function (n, opts) { return new Intl.NumberFormat(TAGS[locale], opts).format(n); };
  const money = function (n, cur) { return new Intl.NumberFormat(TAGS[locale], { style: 'currency', currency: cur || 'PLN' }).format(n); };
  const dateTime = function (epochMinutes) {
    return new Intl.DateTimeFormat(TAGS[locale], { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(epochMinutes * 60000));
  };

  return {
    LOCALES: LOCALES, FALLBACK: FALLBACK, register: register, init: init, setPref: setPref, onChange: onChange,
    t: t, has: has, core: core, apply: apply, tag: tag, num: num, money: money, dateTime: dateTime,
    get locale() { return locale; }, get pref() { return pref; }, get problems() { return problems; }, dicts: dicts
  };
})();
const T = I18n.t;
