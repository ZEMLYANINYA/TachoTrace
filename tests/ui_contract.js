// Static contract checks for the UI layer (Layout Integrity Contract UI-016…030 + i18n UI-003). No browser needed.
//   node tests/ui_contract.js assets
// Layout geometry in a real browser is checked by tests/geometry.js (jsdom cannot measure layout).
'use strict';
const fs = require('fs'), path = require('path');
const dir = path.resolve(process.argv[2] || 'assets');
const read = f => fs.readFileSync(path.join(dir, f), 'utf8');
let pass = 0, fail = 0;
const check = (name, ok, extra) => { ok ? pass++ : fail++; if (!ok) console.log('FAIL ' + name + (extra ? '\n     ' + extra : '')); else if (process.env.VERBOSE) console.log('PASS ' + name); };

// ---------- tokens ----------
const tokens = read('tokens.css'), style = read('style.css'), html = read('index.html');
const block = sel => { const i = tokens.indexOf(sel); const j = tokens.indexOf('}', i); return tokens.slice(tokens.indexOf('{', i) + 1, j); };
const vars = body => Object.fromEntries([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(m => [m[1], m[2].trim()]));
const dark = vars(block(':root, :root[data-theme="dark"]')), light = vars(block(':root[data-theme="light"]'));
check('dark and light define the same colour tokens', JSON.stringify(Object.keys(dark).sort()) === JSON.stringify(Object.keys(light).sort()),
  'only in dark: ' + Object.keys(dark).filter(k => !(k in light)) + '; only in light: ' + Object.keys(light).filter(k => !(k in dark)));
check('no hex/rgb colours outside tokens.css (style.css)', !/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(style.replace(/\/\*[\s\S]*?\*\//g, '')), (style.match(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g) || []).join(' '));
check('no raw font-size px in style.css (use --fs-*)', !/font-size:\s*[\d.]+px/.test(style));
check('no raw z-index in style.css (use --z-*)', !/z-index:\s*-?\d/.test(style));
check('no <style> attributes in index.html (CSP, UI-020)', !/\sstyle\s*=/.test(html));
check('no inline event handlers in index.html', !/\son[a-z]+\s*=/.test(html));
check('boot.js is the first script in <head> (no theme flash)', /<head>[\s\S]*<script src="boot\.js"><\/script>[\s\S]*<\/head>/.test(html));
check('color-scheme meta present', /<meta name="color-scheme" content="dark light">/.test(html));

// WCAG contrast
const lum = hex => { const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => (v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4))); return .2126 * c[0] + .7152 * c[1] + .0722 * c[2]; };
const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };
const TEXT_PAIRS = [['text', 'bg'], ['text', 'panel'], ['text', 'panel-sunken'], ['text', 'panel-raised'], ['text', 'panel-quiet'], ['text-soft', 'panel'], ['text-soft', 'bg'], ['muted', 'bg'], ['muted', 'panel'], ['muted', 'panel-sunken'], ['muted', 'panel-raised'],
  ['accent', 'bg'], ['accent', 'panel'], ['accent', 'panel-sunken'], ['accent', 'accent-bg'], ['accent', 'accent-bg-strong'], ['accent', 'bg-header'], ['on-accent', 'accent'], ['danger', 'panel'], ['danger', 'bg'], ['danger', 'danger-bg'], ['danger', 'panel-sunken'],
  ['warn', 'panel'], ['warn', 'panel-sunken'], ['note-text', 'panel'], ['nav-text', 'nav-bg'], ['accent', 'nav-bg'], ['text', 'accent-bg-strong'],
  ['sev-mi', 'sev-mi-bg'], ['warn', 'sev-si-bg'], ['danger', 'danger-bg'], ['sev-msi', 'sev-msi-bg']];
const NONTEXT_PAIRS = [['drive', 'panel'], ['work', 'panel'], ['rest', 'panel'], ['availability', 'panel'], ['unknown', 'panel'], ['note-line', 'panel']]; // accent-line is a decorative border, never the only carrier of meaning
for (const [name, t] of [['dark', dark], ['light', light]]) {
  const bad = TEXT_PAIRS.filter(([f, b]) => ratio(t[f], t[b]) < 4.5).map(([f, b]) => `${f}/${b}=${ratio(t[f], t[b]).toFixed(2)}`);
  check(`${name}: text contrast >= 4.5:1`, !bad.length, bad.join(', '));
  const bad2 = NONTEXT_PAIRS.filter(([f, b]) => ratio(t[f], t[b]) < 3).map(([f, b]) => `${f}/${b}=${ratio(t[f], t[b]).toFixed(2)}`);
  check(`${name}: graphic contrast >= 3:1`, !bad2.length, bad2.join(', '));
}

// ---------- no native dialogs, no user-visible text in code ----------
const codeFiles = ['app.js', 'audit.js', 'ui.js', 'wire.js', 'boot.js', 'i18n.js', 'severity.js'];
for (const f of codeFiles) {
  const src = read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  check(`${f}: no window.alert/confirm/prompt`, !/(^|[^.\w])(alert|confirm|prompt)\s*\(/.test(src.replace(/UI\.(alert|confirm)/g, '')), (src.match(/(^|[^.\w])(alert|confirm|prompt)\s*\(/) || [])[0]);
  // i18n.js is the one exception: it matches the calculation core's Russian source messages (patterns, not UI text)
  if (f !== 'i18n.js') check(`${f}: no Cyrillic literals (all text is in lang_*.js)`, !/[А-Яа-яЁё]/.test(src), (src.match(/[^\n]{0,30}[А-Яа-яЁё][^\n]{0,30}/) || [])[0]);
  check(`${f}: no inline style attribute strings`, !/setAttribute\(\s*['"]style['"]|\.cssText|insertAdjacentHTML|innerHTML\s*=/.test(src), 'style/innerHTML writes are forbidden (CSP + UI-020)');
}
check('index.html has no Cyrillic text outside <script>', !/[А-Яа-яЁё]/.test(html.replace(/<script[\s\S]*?<\/script>/g, '')));
check('app.js does not write element.style (only classes/CSSOM through ui.js)', !/\.style\./.test(read('app.js').replace(/\.style\.width\s*=/g, '')), 'allowed: timeline segment width');

// ---------- dictionaries ----------
const vm = require('vm');
const ctx = { document: { documentElement: { setAttribute() {} }, querySelectorAll() { return []; } }, navigator: { languages: ['ru'] }, console: { warn() {} }, Intl };
vm.createContext(ctx);
vm.runInContext(read('i18n.js') + ';this.I18n=I18n;', ctx);
for (const l of ['ru', 'en', 'pl']) vm.runInContext(read('lang_' + l + '.js'), ctx);
const I = ctx.I18n, D = I.dicts, keys = Object.keys(D.ru.strings);
const ph = v => (typeof v === 'string' ? [v] : Object.values(v)).map(s => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort().join(',')).join('|');
const PLURAL = { ru: ['one', 'few', 'many', 'other'], en: ['one', 'other'], pl: ['one', 'few', 'many', 'other'] };
for (const l of ['en', 'pl']) {
  const k = Object.keys(D[l].strings);
  check(`${l}: same keys as ru`, k.length === keys.length && keys.every(x => x in D[l].strings), 'missing: ' + keys.filter(x => !(x in D[l].strings)).slice(0, 5) + ' extra: ' + k.filter(x => !(x in D.ru.strings)).slice(0, 5));
  check(`${l}: no empty strings`, keys.every(x => D[l].strings[x] !== '' && D[l].strings[x] !== undefined));
  const mism = keys.filter(x => x in D[l].strings && ph(D.ru.strings[x]) !== ph(D[l].strings[x]) && !(typeof D.ru.strings[x] === 'object'));
  check(`${l}: same {placeholders} as ru`, !mism.length, mism.slice(0, 5).map(x => x + ': ' + ph(D.ru.strings[x]) + ' vs ' + ph(D[l].strings[x])).join('; '));
}
for (const l of ['ru', 'en', 'pl']) {
  const bad = keys.filter(x => typeof D[l].strings[x] === 'object' && PLURAL[l].some(c => !D[l].strings[x][c]));
  check(`${l}: plural entries have all CLDR forms (${PLURAL[l]})`, !bad.length, bad.join(','));
  const cats = new Set([0, 1, 2, 3, 4, 5, 11, 12, 21, 22, 25, 1.5].map(n => new Intl.PluralRules({ ru: 'ru-RU', en: 'en-GB', pl: 'pl-PL' }[l]).select(n)));
  check(`${l}: Intl.PluralRules categories are covered`, [...cats].every(c => PLURAL[l].includes(c)), [...cats].join(','));
}
// every key used from code or html exists
const used = new Set();
for (const f of ['app.js', 'audit.js', 'ui.js', 'wire.js']) for (const m of read(f).matchAll(/\bT\(\s*'([\w.]+)'/g)) used.add(m[1]);
for (const m of html.matchAll(/data-i18n="([\w.]+)"/g)) used.add(m[1]);
for (const m of html.matchAll(/data-i18n-attrs="([^"]+)"/g)) for (const p of m[1].split(';')) used.add(p.split(':')[1]);
for (const m of read('app.js').matchAll(/T\('(rest|rs|act)\.' \+/g)) { /* dynamic families checked below */ }
const dyn = { act: ['drive', 'work', 'availability', 'rest', 'unknown', 'future'], rs: ['regular', 'split', 'reduced', 'short', 'pending'] };
for (const [fam, list] of Object.entries(dyn)) for (const x of list) used.add(fam + '.' + x);
const missingUsed = [...used].filter(k => !k.endsWith('.') && !(k in D.ru.strings));
check('every key used in code/html exists in the dictionary', !missingUsed.length, missingUsed.join(', '));
const unused = keys.filter(k => !used.has(k) && !k.startsWith('field.') && !/^(settings\.lang\.|settings\.theme\.|core\.)/.test(k) && !k.startsWith('app.'));
check('no dictionary key is unused (dead strings rot)', !unused.length, unused.join(', '));
// core messages: every Cyrillic literal of the calculation core has a translation
const coreSrc = ['engine.js', 'shifts.js', 'legal.js', 'records.js'].map(read).join('\n');
const lits = [...coreSrc.matchAll(/(['"`])((?:(?!\1)[^\\\n])*?[А-Яа-яЁё](?:(?!\1)[^\\\n])*?)\1/g)].map(m => m[2]);
const covered = s => ['en', 'pl'].every(l => s in D[l].core) || /^(Проверь поле: |Нужно целое число: )$/.test(s) || s === 'Суточный отдых не уложился в 24 ч от начала смены: в окне ' || s === ', нужно не меньше 9:00'
  || ['Транспортные средства', 'Места', ': длина блока ', ' не сходится с записью ', ' Б'].includes(s); // pieces of the records.js block-length message, translated as a whole by pattern (core.recShape*)
const uncovered = [...new Set(lits)].filter(s => !covered(s));
check('every core message has an en and pl translation', !uncovered.length, uncovered.join(' | '));
I.init('ru'); check('core prefix messages translate (ru keeps the source text)', I.core('Проверь поле: x') === 'Проверь поле: x' && I.core('Проверь поле: ot50') === 'Проверь поле: часы 50%');
for (const l of ['en', 'pl']) { I.init(l); const m1 = I.core('Транспортные средства: длина блока 47 не сходится с записью 48 Б'), m2 = I.core('Места: длина блока 12 не сходится с записью 21 Б');
  check('core: records block-length messages translate (' + l + ')', /47/.test(m1) && /48/.test(m1) && /12/.test(m2) && /21/.test(m2) && !/[А-Яа-я]/.test(m1 + m2), m1 + ' | ' + m2); }
I.init('en'); check('core: window message with a variable part translates', /8:30/.test(I.core('Суточный отдых не уложился в 24 ч от начала смены: в окне 8:30, нужно не меньше 9:00')) && !/[А-Яа-я]/.test(I.core('Суточный отдых не уложился в 24 ч от начала смены: в окне 8:30, нужно не меньше 9:00')));
check('missing key is visible, not silent', I.t('no.such.key') === '⚠no.such.key' && I.problems.some(p => p.startsWith('missing:')));

console.log(`\nUI CONTRACT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
