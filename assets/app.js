'use strict';
/* TachoLab UI core (0.5). Storage keeps only the raw DDD (base64) + small metadata; files are re-parsed on start.
   Activity is shown per SHIFT (between daily/weekly rests) and per LOCAL calendar day. All rules work in UTC. */
const $ = id => document.getElementById(id);
const act = t => T('act.' + t); // activity names come from the dictionary, never from code
const key = 'tacholab-v1';
let state = { files: [], calc: [] }, active = null, day = 0, storageError = '', view = null, viewMode = 'shifts', shown = 14;
const parsedCache = new Map();

function el(tag, txt, cls) { const x = document.createElement(tag); if (txt !== undefined) x.textContent = txt; if (cls) x.className = cls; return x; }
function fmt(m) { return UI.fmtMin(m); } // unknown/null is never shown as 0:00 (UI-027)
function clock(m) { return fmt(m).padStart(5, '0'); }
// local time of an epoch minute
const p2 = n => String(n).padStart(2, '0');
const cap = x => x.charAt(0).toUpperCase() + x.slice(1);
function tLocal(m) { const d = new Date(m * 60000); return p2(d.getHours()) + ':' + p2(d.getMinutes()); }
function wd(d) { const w = new Intl.DateTimeFormat(I18n.tag(), { weekday: 'short' }).format(d); return w.charAt(0).toUpperCase() + w.slice(1); }
function dLocal(m) { const d = new Date(m * 60000); return wd(d) + ' ' + p2(d.getDate()) + '.' + p2(d.getMonth() + 1); }
function dtLocal(m) { return dLocal(m) + ' ' + tLocal(m); }
function sameDay(a, b) { return new Date(a * 60000).toDateString() === new Date(b * 60000).toDateString(); }
function tzLabel() {
  let zone = ''; try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { /* old WebView */ }
  const off = -new Date().getTimezoneOffset();
  return (zone ? zone + ', ' : '') + 'UTC' + (off >= 0 ? '+' : '−') + Math.floor(Math.abs(off) / 60) + (Math.abs(off) % 60 ? ':' + p2(Math.abs(off) % 60) : '');
}

// ---------- storage ----------
function slim(f) { const { days, blocks, signature, ...rest } = f; return rest; }
try {
  const s = localStorage.getItem(key);
  if (s) {
    const v = JSON.parse(s);
    if (Array.isArray(v.files) && Array.isArray(v.calc)) {
      state = v;
      if (state.files.some(f => f.days && f.raw)) { // 0.4.x stored parsed days too (~2x size): drop them once
        state = { ...state, files: state.files.map(f => f.raw ? slim(f) : f) };
        try { localStorage.setItem(key, JSON.stringify(state)); } catch (e) { /* keep running, retry on next save */ }
      }
    }
  }
} catch (e) { storageError = e.message; }
function save(next) {
  try { localStorage.setItem(key, JSON.stringify(next)); state = next; view = null; return true; }
  catch (e) { UI.alert(T('save.fail', { msg: e.message })); return false; }
}
function unb64(s) { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
function b64(bytes) { let s = ''; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192)); return btoa(s); }
// parsed DDD of a stored file (cached); null if it no longer parses
function parsed(f) {
  if (f.demo) return f;
  if (parsedCache.has(f.hash)) return parsedCache.get(f.hash);
  let p = null;
  try { p = f.raw ? Tacho.parseDDD(unb64(f.raw)) : (f.days ? { days: f.days, generation: f.generation, card: f.card || null, places: f.places || [], crossings: f.crossings || [] } : null); }
  catch (e) { p = null; }
  parsedCache.set(f.hash, p); return p;
}
function withDays(f) { const p = parsed(f); return p ? { ...f, days: p.days, generation: p.generation, card: p.card || f.card || null, places: p.places || [], crossings: p.crossings || [] } : null; }

// the driver's answers are kept per card, under a short hash (the card number itself is not copied again)
function cardKey(card, hash) { let h = 5381; const x = card || hash || ''; for (let i = 0; i < x.length; i++) h = ((h << 5) + h + x.charCodeAt(i)) >>> 0; return (card ? 'c' : 'f') + h.toString(36); }
// ---------- card view: all downloads of the same card merged ----------
function buildView(f) {
  if (f.demo) {
    const tl = Shifts.timeline(f.days, null);
    // the teaching example is drawn as given (one day 00:00-24:00), not shifted to local time
    const local = f.days.map(d => ({ date: d.date, start: Date.parse(d.date + 'T00:00:00Z') / 60000, len: 1440, intervals: d.intervals }));
    const A = Shifts.analyze(tl);
    return { demo: true, file: f, days: f.days, geo: { places: [], crossings: [] }, tl, A, tl0: tl, A0: A, key: null, declared: [], local, generation: f.generation, dl: null, dlSource: null };
  }
  const own = withDays(f); if (!own) return null;
  const group = state.files.map((x, order) => ({ x, order })).filter(({ x }) => x.hash === f.hash || (own.card && (parsed(x) || {}).card === own.card))
    .map(({ x, order }) => { const p = parsed(x); return p ? { days: p.days, places: p.places || [], crossings: p.crossings || [], downloadedAt: x.downloadedAt || null, dlSource: x.dlSource || null, order, name: x.name } : null; })
    .filter(Boolean);
  const M = Shifts.mergeFiles(group);
  // tl0/A0 = what the card says (the "fact" layer); tl/A = card + the driver's answers about the time after the download
  const key = cardKey(own.card || null, f.hash), decl = (state.declared || []).filter(d => d.key === key);
  const tl0 = Shifts.timeline(M.days, M.downloadedAt), A0 = Shifts.analyze(tl0);
  const tl = decl.length ? Shifts.timeline(M.days, M.downloadedAt, decl) : tl0, A = decl.length ? Shifts.analyze(tl) : A0;
  // day view lists only local days that have at least one known minute (the card skips days without activity)
  const local = Shifts.localDays(tl).filter(d => d.intervals.some(x => x.t !== 'unknown' && x.t !== 'future'));
  return { file: f, files: group.length, days: M.days, geo: Pay.mergeGeo(group), conflicts: M.conflicts || [], tl, A, tl0, A0, key, declared: decl, local, generation: own.generation, dl: M.downloadedAt, dlSource: M.dlSource };
}

// ---------- navigation ----------
const SCREENS = ['overview', 'calc', 'journal', 'plan', 'finance', 'files', 'settings', 'archive', 'more'];
const MORE_SCREENS = ['more', 'plan', 'finance', 'settings', 'archive']; // reachable through the «Ещё» tab, which stays highlighted
let currentTab = 'overview';
function show(id) {
  if (!SCREENS.includes(id)) id = 'overview';
  currentTab = id;
  document.querySelectorAll('.screen').forEach(x => x.hidden = x.id !== id);
  document.querySelectorAll('nav button').forEach(x => { const on = x.dataset.go === id || (x.dataset.go === 'more' && MORE_SCREENS.includes(id)); x.classList.toggle('active', on); if (on) x.setAttribute('aria-current', 'page'); else x.removeAttribute('aria-current'); });
  window.scrollTo(0, 0);
  UI.set('tab', id);
  if (id === 'files') renderFiles();
  if (id === 'calc') renderCalc();
  if (id === 'journal' && typeof renderJournal === 'function') renderJournal();
  if (id === 'archive') renderArchive();
}
// every tab change is a history entry, so Android Back walks back through tabs instead of closing the app (UI-022)
function go(id) { show(id); try { if (location.hash !== '#' + id) history.pushState(null, '', '#' + id); } catch (e) { /* file:// quirks: navigation still works */ } }
window.addEventListener('popstate', () => { const id = location.hash.slice(1); if (SCREENS.includes(id) && id !== currentTab) show(id); });
document.querySelectorAll('[data-go]').forEach(x => x.addEventListener('click', () => go(x.dataset.go)));
document.querySelectorAll('[data-view]').forEach(x => x.addEventListener('click', () => { viewMode = x.dataset.view; UI.set('view', viewMode); renderOverview(); }));
function row(t, title, sub, value) {
  const r = el('div', undefined, 'event'), l = el('div');
  l.append(el('span', undefined, 'dot ' + t), document.createTextNode(title)); if (sub) l.append(el('small', sub));
  r.append(l, el('strong', value)); return r;
}

function showFile(f) {
  const full = f.demo ? f : withDays(f);
  if (!full) { UI.alert(T('file.unparsable')); return; }
  active = full; view = null; shown = 14;
  viewMode = f.demo ? 'days' : 'shifts';
  const v = currentView(); day = v ? v.local.length - 1 : 0;
  renderOverview(); go('overview');
}
function currentView() { if (!active) return null; if (!view || view.file.hash !== active.hash) view = buildView(active); return view; }

function renderOverview() {
  $('empty').hidden = !!active; $('cardview').hidden = !active;
  if (!active) return;
  const v = currentView(); if (!v) return;
  document.querySelectorAll('[data-view]').forEach(x => x.classList.toggle('on', x.dataset.view === viewMode));
  $('shiftview').hidden = viewMode !== 'shifts'; $('dayview').hidden = viewMode !== 'days';
  $('tzinfo').textContent = T('overview.tz', { tz: tzLabel() });
  if (viewMode === 'shifts') renderShifts(v); else renderDay();
}

// ---------- shifts ----------
const restKind = t => T('rest.' + (t === 'dailyShort' ? 'daily' : t));
const restStatusText = st => (st && st !== 'open' ? T('rs.' + st) : '');
function kv(label, value, cls) { const r = el('div', undefined, 'event' + (cls ? ' ' + cls : '')); r.append(el('div', label), el('strong', value)); return r; }
function dlSrc(src) { return src === 'ble' ? T('dl.ble') : src === 'name' ? T('dl.name') : ''; }
function dlText(v) {
  if (!v.dl) return T('dl.unknown');
  return T('dl.at', { t: dtLocal(Math.floor(v.dl / 60000)) }) + dlSrc(v.dlSource);
}
const nowMinutes = () => Math.floor(Date.now() / 60000);
const ageText = m => m < 60 ? T('now.ageMin', { n: Math.max(1, m) }) : T('now.ageH', { n: Math.floor(m / 60) });
let askNo = false; // the driver pressed «Нет, ехал»: show what to do instead of a guess
function declare(v, L) {
  const q = L.question; if (!q) return;
  const keep = (state.declared || []).filter(d => !(d.key === v.key && d.b <= v.tl0.cardEnd)); // answers the card has since overtaken
  const prev = keep.find(d => d.key === v.key && d.b === q.from);
  const next = prev ? keep.map(d => d === prev ? { ...d, b: q.to, at: Date.now() } : d) : [...keep, { key: v.key, a: q.from, b: q.to, at: Date.now() }];
  if (save({ ...state, declared: next })) { askNo = false; renderOverview(); }
}
function undeclare(v) { if (save({ ...state, declared: (state.declared || []).filter(d => d.key !== v.key) })) { askNo = false; renderOverview(); } }
function renderNow(v) {
  const box = $('nowcard'); box.replaceChildren();
  const s = v.A0.state, lb = new Set((s && s.lowerBounds) || []); // TT-IR-001: the core marks values that are only lower bounds
  const left = (name, value) => UI.atLeast(fmt(value), lb.has(name));
  box.append(el('h2', T('now.title')), el('small', dlText(v)));
  if (!s || !s.known) { box.append(el('p', T('now.noDl'), 'note')); return; }
  const L = Shifts.layers(v.tl0, v.A0, v.tl, v.A, nowMinutes());
  // layer 1 — FACT: only what the card says, as of its last record
  if (s.mode === 'rest') box.append(kv(T('now.factRest'), T('now.factRestVal', { d: fmt(s.restSoFar), t: dtLocal(L.at) })));
  else if (s.mode === 'shift' || s.mode === 'break') {
    box.append(kv(T('now.shiftOn'), T('now.from', { t: dtLocal(s.shiftStart) })));
    if (s.mode === 'break') box.append(kv(T('now.break'), fmt(s.breakSoFar)));
    box.append(kv(T('now.shiftDrive'), fmt(s.shiftDrive)));
    box.append(kv(T('now.left9'), left('shiftLeftNoExt', s.shiftLeftNoExt)));
    if (s.extAvailable) box.append(kv(T('now.ext10'), T('now.extVal', { t: left('shiftLeft', s.shiftLeft), n: s.extLeft === null || s.extLeft === undefined ? T('common.unknown') : s.extLeft })));
    box.append(kv(T('now.contLeft'), s.contLeft === null ? T('common.unknown') : fmt(s.contLeft), s.contLeft !== null && s.contLeft < 30 ? 'warnrow' : ''));
    if (s.firstPartTaken) box.append(el('small', T('now.firstPart')));
    box.append(kv(T('now.restBy'), dtLocal(s.restBy)));
    if (s.restBySplit) box.append(kv(T('now.restBySplit'), dtLocal(s.restBySplit)));
    else if (s.restByReduced) box.append(kv(T('now.restByReduced', { n: s.reducedLeft }), dtLocal(s.restByReduced)));
  } else box.append(el('p', T('now.none'), 'muted'));
  if (L.age >= 1) box.append(el('small', T('now.dataAge', { age: ageText(L.age) })));
  // layer 3 — QUESTION: data are older than the threshold, so the driver says what happened; nothing is guessed
  if (L.question) {
    const q = el('div', undefined, 'ask');
    q.append(el('strong', T('now.ask', { t: dtLocal(L.question.from) })), el('small', T('now.askHint', { age: ageText(L.question.minutes) })));
    const acts = el('div', undefined, 'ask-actions');
    const yes = el('button', T('now.askYes'), 'primary'), no = el('button', T('now.askNo'), 'secondary');
    yes.type = no.type = 'button'; yes.onclick = () => declare(v, L); no.onclick = () => { askNo = true; renderNow(v); };
    acts.append(yes, no); q.append(acts);
    if (askNo) {
      q.append(el('p', T('now.askNoText'), 'note'));
      const more = el('div', undefined, 'ask-actions'), dl = el('button', T('now.askDl'), 'secondary'), man = el('button', T('now.askManual'), 'secondary');
      dl.type = man.type = 'button'; dl.onclick = () => go('files'); man.onclick = () => go('calc'); more.append(dl, man); q.append(more);
    }
    box.append(q);
  }
  // what the driver already said (counted as a manual entry, marked everywhere)
  if (v.tl.declaredMin > 0) {
    const d = el('div', undefined, 'declared');
    d.append(kv(T('now.declared'), T('now.declaredVal', { from: dtLocal(v.tl0.cardEnd), to: dtLocal(v.tl.end), d: fmt(v.tl.declaredMin) })));
    const undo = el('button', T('now.declaredUndo'), 'secondary'); undo.type = 'button'; undo.onclick = () => undeclare(v); d.append(undo);
    box.append(d);
  }
  if (L.weekly) {
    box.append(el('p', T('now.weeklyDone', { d: fmt(L.weekly.len) }) + (L.weekly.driver ? ' · ' + T('act.driver') : ''), 'note'), kv(T('now.nextWeekly'), T('now.nextWeeklyVal')));
  }
  // layer 2 — FORECAST: grey, labelled as an assumption; marks already passed are in the past tense
  const marks = L.forecast.filter(f => !(L.weekly && f.passed && (f.id === 'weekly24' || f.id === 'weekly45')));
  if (marks.length) {
    const f = el('div', undefined, 'forecast');
    f.append(el('small', L.question ? T('now.fcHeadAssume') : v.tl.declaredMin > 0 ? T('now.fcHeadDriver') : T('now.fcHeadFresh')));
    const label = { red9: () => T('now.red9', { n: s.reducedLeft }), reg11: () => T('now.reg11'), weekly24: () => T('now.weekly24'), weekly45: () => T('now.weekly45') };
    for (const m of marks) f.append(kv(label[m.id](), (m.passed ? T('now.fcPast', { t: dtLocal(m.at) }) : T('now.fcFuture', { t: dtLocal(m.at) }))));
    box.append(f);
  }
  box.append(kv(T('now.weekDrive'), T('now.weekVal', { drive: fmt(s.weekDrive), left: left('weekLeft', s.weekLeft) })));
  if (s.fortnightLeft !== null && s.fortnightLeft !== undefined) box.append(kv(T('now.fortnight'), left('fortnightLeft', s.fortnightLeft)));
  if (s.weeklyDeadline && !L.weekly) box.append(kv(T('now.weeklyDeadline'), dtLocal(s.weeklyDeadline)));
}
// the card does not move, but "now" does: re-draw the card once a minute and when the app comes back to the foreground
function refreshNow() {
  if (currentTab === 'overview' && active && viewMode === 'shifts' && view && !view.demo && !$('cardview').hidden) { renderNow(view); if (issuesDay !== new Date().toDateString()) renderIssues(view); }
}
setInterval(refreshNow, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshNow(); });
function issueRow(i) { const r = el('div', undefined, 'issue ' + i.level); r.append(el('span', i.level === 'violation' ? '⚠ ' : i.level === 'warn' ? '• ' : 'ℹ '), document.createTextNode(I18n.core(i.text))); return r; }
// ---------- violation candidates: window "today + 56 days", list, card, archive ----------
let issuesOpen = false, gapsOpen = false, covOpen = false;
const COV_GLYPH = { full: '●', partial: '◐', none: '○', tail: '▸', before: '–', after: '·' }; // shape + number, never colour alone
const minOrCount = (i, v) => i.unit === 'count' ? String(v) : fmt(v);
function violRow(i, v) {
  const d = el('details', undefined, 'viol ' + i.confidence), sum = el('summary');
  const head = el('span', undefined, 'viol-head'); head.append(el('span', dtLocal(i.at), 'viol-when'), el('span', T('viol.title.' + i.code), 'viol-title')); sum.append(head);
  d.append(sum);
  const body = el('div', undefined, 'viol-card');
  body.append(el('strong', T('viol.ref', { row: i.row, art: i.article })));
  body.append(kv(T('viol.observed'), i.unit === 'count' ? T('viol.count', { n: i.observed }) : fmt(i.observed)));
  const lp = { limit: minOrCount(i, i.limit), excess: minOrCount(i, i.excess) };
  body.append(el('p', i.dir === 'under' ? T('viol.limitUnder', lp) : T('viol.limitOver', lp)));
  if (i.from !== null && i.to !== null) body.append(kv(T('viol.period'), dtLocal(i.from) + ' – ' + (sameDay(i.from, i.to) ? '' : dLocal(i.to) + ' ') + tLocal(i.to)));
  body.append(kv(T('viol.status'), i.coverage === 'full' ? T('viol.status.full') : T('viol.status.partial')));
  body.append(kv(T('viol.conf'), T('viol.conf.' + i.confidence) + (i.reasons.length ? ' · ' + i.reasons.map(r => T('viol.why.' + r)).join('; ') : '')));
  body.append(kv(T('viol.check'), T('viol.check.' + i.code)));
  if (i.shiftStart !== null && i.shiftStart !== undefined) { const b = el('button', T('viol.toShift'), 'secondary'); b.type = 'button'; b.onclick = () => jumpToShift(i.shiftStart); body.append(b); }
  d.append(body);
  return d;
}
function jumpToShift(start) {
  if (!active) return;
  viewMode = 'shifts'; UI.set('view', viewMode);
  const idx = currentView().A.shifts.slice().reverse().findIndex(x => x.start === start);
  if (idx < 0) return;
  if (idx >= shown) shown = idx + 1; // the target may be older than the 14 shifts shown by default
  renderOverview(); go('overview');
  const c = document.querySelector('#shiftlist [data-start="' + start + '"]');
  if (c) { c.scrollIntoView({ block: 'start' }); c.classList.add('flash'); setTimeout(() => c.classList.remove('flash'), 2500); }
}
let issuesDay = '';
function renderIssues(v) {
  const box = $('issuecard'); box.replaceChildren();
  issuesDay = new Date().toDateString();
  const rv = Shifts.review(v.A, v.tl, nowMinutes());
  box.append(el('h2', T('issues.title')), el('small', T('issues.window', { from: dLocal(rv.window.from) })));
  const cnt = el('button', undefined, 'counter' + (rv.current.length ? ' warn' : '')); cnt.type = 'button'; cnt.setAttribute('aria-expanded', issuesOpen && rv.current.length ? 'true' : 'false');
  cnt.append(el('span', T('issues.inWindow')), el('strong', String(rv.current.length)));
  cnt.onclick = () => { issuesOpen = !issuesOpen; renderIssues(v); };
  box.append(cnt);
  if (!rv.current.length) box.append(el('p', T('issues.none'), 'note'));
  else if (issuesOpen) { const list = el('div', undefined, 'viol-list'); for (const i of rv.current) list.append(violRow(i, v)); box.append(list); }
  if (rv.gaps.length) {
    const g = el('button', undefined, 'counter warn'); g.type = 'button'; g.setAttribute('aria-expanded', gapsOpen ? 'true' : 'false');
    g.append(el('span', T('issues.gaps')), el('strong', T('issues.gapsVal', { n: rv.gaps.length, t: fmt(rv.gapMinutes) })));
    g.onclick = () => { gapsOpen = !gapsOpen; renderIssues(v); };
    box.append(g);
    if (gapsOpen) {
      const list = el('div', undefined, 'viol-list');
      for (const x of rv.gaps) list.append(kv(T('issues.gapRow', { from: dtLocal(x.a), to: dtLocal(x.b) }), fmt(x.len)));
      list.append(el('small', T('issues.gapsHint')));
      box.append(list);
    }
  }
  // coverage of the window, day by day: "no candidates" is only worth something where the data are complete
  const cv = rv.coverage, shownDays = cv.counts.full + cv.counts.tail + cv.counts.partial + cv.counts.none;
  if (shownDays) {
    const c = el('button', undefined, 'counter' + (cv.weak ? ' warn' : '')); c.type = 'button'; c.setAttribute('aria-expanded', covOpen ? 'true' : 'false');
    c.append(el('span', T('cov.title')), el('strong', T('cov.val', { ok: cv.covered, n: cv.days.length - cv.counts.before - cv.counts.after })));
    c.onclick = () => { covOpen = !covOpen; renderIssues(v); };
    box.append(c);
    if (covOpen) {
      const strip = el('div', undefined, 'covstrip'), st = { full: () => T('cov.st.full'), partial: () => T('cov.st.partial'), none: () => T('cov.st.none'), tail: () => T('cov.st.tail'), before: () => T('cov.st.before'), after: () => T('cov.st.after') };
      for (const d of cv.days) {
        const x = el('span', undefined, 'cov ' + d.status), label = T('cov.cell', { d: dLocal(d.from), s: st[d.status]() });
        x.setAttribute('role', 'img'); x.setAttribute('aria-label', label); x.title = label;
        x.append(el('b', String(new Date(d.from * 60000).getDate())), el('i', COV_GLYPH[d.status]));
        strip.append(x);
      }
      box.append(strip);
      const legend = el('small', Object.keys(st).map(k => COV_GLYPH[k] + ' ' + st[k]()).join(' · ')); box.append(legend);
    }
    if (cv.weak) box.append(el('p', T('cov.warn', { n: cv.weak }), 'note'));
  }
  if (v.conflicts && v.conflicts.length) box.append(el('p', T('issues.conflict', { n: v.conflicts.length }), 'note'));
  box.append(el('p', T('issues.note'), 'note'));
}
function renderArchive() {
  const box = $('archivelist'); if (!box) return; box.replaceChildren();
  const v = active ? currentView() : null;
  if (!v) { box.append(el('p', T('archive.noCard'), 'muted')); return; }
  const rv = Shifts.review(v.A, v.tl, nowMinutes());
  box.append(kv(T('archive.count'), String(rv.archive.length)));
  if (!rv.archive.length) box.append(el('p', T('archive.empty'), 'muted'));
  const list = el('div', undefined, 'viol-list');
  for (const i of rv.archive) list.append(violRow(i, v));
  box.append(list);
}
function shiftCard(sh) {
  const c = el('div', undefined, 'panel shift'); c.dataset.start = String(sh.start);
  const head = el('div', undefined, 'sectionhead');
  head.append(el('strong', dLocal(sh.start) + ' · ' + tLocal(sh.start) + ' → ' + (sameDay(sh.start, sh.end) ? '' : dLocal(sh.end) + ' ') + tLocal(sh.end) + (sh.open ? ' ' + T('common.ongoing') : '')), el('span', fmt(sh.span), 'badge'));
  c.append(head);
  const bar = el('div', undefined, 'timeline');
  for (const s of sh.segs) { const x = el('div', undefined, 'segment ' + s.t + (s.manual ? ' manual' : '')); x.style.width = ((s.b - s.a) / Math.max(1, sh.span) * 100) + '%'; bar.append(x); }
  c.append(bar);
  const brk = sh.rest;
  const tags = [(sh.extended ? T('shift.extTag') : ''), (sh.manual ? T('shift.manualTag', { t: fmt(sh.manual) }) : '')].filter(Boolean);
  c.append(el('small', [T('shift.sum', { drive: fmt(sh.drive), work: fmt(sh.work), avail: fmt(sh.availability), brk: fmt(brk) }), ...tags].join(' · ')));
  if (sh.restAfter) {
    const r = sh.restAfter, parts = [T('shift.restAfter', { len: fmt(r.len) }) + (r.ongoing ? ' ' + T('common.ongoing') : ''), restKind(r.kind) + (sh.restStatus && (r.kind === 'daily' || r.kind === 'dailyShort' || sh.restStatus === 'weeklyExt' || sh.restStatus === 'unproven') ? ', ' + restStatusText(sh.restStatus) + (sh.reducedNo ? ' №' + sh.reducedNo : '') : '')];
    if (r.unknown) parts.push(T('shift.unknownPart', { t: fmt(r.unknown) }));
    if (r.compensation) parts.push(T('shift.compPart', { t: fmt(r.compensation) }));
    c.append(el('p', parts.join(' · '), 'restline'));
  }
  for (const i of sh.issues) c.append(issueRow(i));
  const det = el('details'), sum = el('summary', T('shift.records', { n: sh.segs.length })); det.append(sum);
  det.addEventListener('toggle', () => {
    if (!det.open || det.childElementCount > 1) return;
    for (const s of sh.segs) det.append(row(s.t, act(s.t) + (s.driver ? ' · ' + T('act.driver') : s.manual ? ' · ' + T('act.manual') : '') + (s.open ? ' · ' + T('act.current') : ''), (sameDay(sh.start, s.a) ? '' : dLocal(s.a) + ' ') + tLocal(s.a) + ' – ' + tLocal(s.b), fmt(s.b - s.a)));
  });
  c.append(det);
  return c;
}
function renderShifts(v) {
  renderNow(v); renderIssues(v);
  const list = $('shiftlist'); list.replaceChildren();
  const sh = v.A.shifts.slice().reverse();
  if (!sh.length) list.append(el('p', T('shifts.none'), 'muted'));
  for (const s of sh.slice(0, shown)) list.append(shiftCard(s));
  $('moreshifts').hidden = sh.length <= shown;
  $('shiftinfo').textContent = T('shifts.info', { gen: v.generation, n: v.A.shifts.length }) + (v.files > 1 ? T('shifts.merged', { n: v.files }) : '') + ' · ' + (v.demo ? T('common.demo') : T('common.unsigned'));
}
$('moreshifts').onclick = () => { shown += 14; renderOverview(); };

// ---------- local calendar days ----------
function renderDay() {
  const v = currentView(); if (!v || !v.local.length) return;
  day = Math.max(0, Math.min(day, v.local.length - 1));
  const d = v.local[day];
  $('daydate').textContent = d.date; $('datejump').value = d.date;
  $('datejump').min = v.local[0].date; $('datejump').max = v.local[v.local.length - 1].date;
  $('dayinfo').textContent = T('day.info', { gen: v.generation, i: day + 1, n: v.local.length, tag: v.demo ? T('common.demo') : T('common.unsigned') });
  $('prev').disabled = day === 0; $('next').disabled = day === v.local.length - 1;
  const t = Shifts.sums(d.intervals);
  $('summary').replaceChildren();
  for (const mode of ['drive', 'work', 'availability', 'rest']) {
    const c = el('div', undefined, 'metric'), l = el('div', undefined, 'muted');
    l.append(el('span', undefined, 'dot ' + mode), document.createTextNode(act(mode))); c.append(l, el('div', fmt(t[mode]), 'value')); $('summary').append(c);
  }
  $('timeline').replaceChildren(); $('events').replaceChildren();
  for (const a of d.intervals) {
    const s = el('div', undefined, 'segment ' + a.t + (a.manual ? ' manual' : '')); s.style.width = ((a.b - a.a) / d.len * 100) + '%';
    s.title = `${clock(a.a)}–${clock(a.b)} ${act(a.t)}`; $('timeline').append(s);
    $('events').append(row(a.t, act(a.t) + (a.driver ? ' · ' + T('act.driver') : a.manual ? ' · ' + T('act.manual') : '') + (a.open ? ' · ' + T('act.currentAtDl') : ''), `${clock(a.a)} – ${clock(a.b)}`, fmt(a.b - a.a)));
  }
  $('coverage').textContent = T('day.cov', { unk: fmt(t.unknown), wd: fmt(t.work + t.drive) }) + (t.future ? T('day.covFuture', { t: fmt(t.future) }) : '') +
    (d.len !== 1440 ? T('day.covLen', { len: fmt(d.len) }) : '') + T('day.covNote');
}
$('datejump').onchange = async () => {
  const v = currentView(); if (!v) return;
  const i = v.local.findIndex(x => x.date === $('datejump').value);
  if (i >= 0) { day = i; renderDay(); } else { $('datejump').value = v.local[day].date; await UI.alert(T('day.noRecord')); }
};
$('prev').onclick = () => { if (day > 0) { day--; renderDay(); } };
$('next').onclick = () => { const v = currentView(); if (v && day < v.local.length - 1) { day++; renderDay(); } };
$('demo').onclick = () => showFile({ demo: true, hash: 'demo', name: 'demo', generation: 'DEMO', days: [{ date: '2026-11-20', intervals: [{ a: 0, b: 360, t: 'rest' }, { a: 360, b: 390, t: 'work' }, { a: 390, b: 525, t: 'drive' }, { a: 525, b: 540, t: 'rest' }, { a: 540, b: 675, t: 'drive' }, { a: 675, b: 705, t: 'rest' }, { a: 705, b: 750, t: 'work' }, { a: 750, b: 930, t: 'drive' }, { a: 930, b: 960, t: 'availability' }, { a: 960, b: 990, t: 'work' }, { a: 990, b: 1440, t: 'rest' }] }] });

// ---------- import ----------
async function sha256(bytes) { if (!globalThis.crypto || !crypto.subtle) return Tacho.sha256Hex(bytes); return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), x => x.toString(16).padStart(2, '0')).join(''); }
// Files saved by TachoLab are named card_YYYYMMDD_HHmm.ddd in the phone's local time.
function timeFromName(name) {
  const m = /card_(\d{4})(\d\d)(\d\d)_(\d\d)(\d\d)/.exec(name || ''); if (!m) return null;
  const t = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime();
  return Number.isFinite(t) ? t + 59999 : null; // the file is written within that minute
}
async function importBytes(bytes, name, downloadedAt) {
  UI.say('importstatus', () => T('imp.reading'));
  try {
    if (bytes.length > 1048576 || bytes.length === 0) throw new Error(T('imp.limit'));
    const hash = await sha256(bytes);
    const old = state.files.find(x => x.hash === hash);
    if (old) { UI.say('importstatus', () => T('imp.exists')); showFile(old); return; }
    const p = Tacho.parseDDD(bytes);
    let dl = Number.isFinite(downloadedAt) && downloadedAt > 0 ? downloadedAt : null, src = dl ? 'ble' : null;
    if (!dl) { dl = timeFromName(name); src = dl ? 'name' : null; }
    const f = { hash, name, size: bytes.length, raw: b64(bytes), generation: p.generation, card: p.card || null, downloadedAt: dl, dlSource: src, importedAt: Date.now(),
      first: p.days[0].date, last: p.days[p.days.length - 1].date, dayCount: p.days.length };
    parsedCache.set(hash, p);
    if (!save({ ...state, files: [...state.files, f] })) throw new Error(T('imp.notSaved'));
    UI.say('importstatus', () => T('imp.done', { days: T('imp.days', { n: p.days.length }), gen: p.generation }));
    renderFiles(); showFile(f);
  } catch (e) { UI.say('importstatus', () => T('common.error', { msg: I18n.core(e.message) })); }
}
$('picker').onchange = async function () {
  const file = this.files && this.files[0]; if (!file) return; this.value = '';
  if (file.size > 1048576 || file.size === 0) { UI.say('importstatus', () => T('common.error', { msg: T('imp.limit') })); return; }
  await importBytes(new Uint8Array(await file.arrayBuffer()), file.name, null);
};
// Bridge for cards downloaded over Bluetooth by the native layer (name and base64 are sanitized there; at = ms).
window.tacholabImport = function (name, data, at) {
  try {
    const u = unb64(String(data));
    const g = document.querySelector('[data-go="files"]'); if (g) g.click();
    return importBytes(u, String(name).replace(/[^\w.\-]/g, '_'), Number(at));
  } catch (e) { UI.say('importstatus', () => T('common.error', { msg: I18n.core(e.message) })); }
};

// ---------- files ----------
function cardLabel(card) { return card ? T('file.card', { last4: card.split(':')[1].slice(-4) }) : T('file.cardNone'); }
function covered(f) { // every date of f is also in a newer download of the same card
  if (!f.card || !f.first) return null;
  return state.files.find(x => x !== f && x.card === f.card && (x.downloadedAt || x.importedAt || 0) > (f.downloadedAt || f.importedAt || 0) && x.first <= f.first && x.last >= f.last) || null;
}
function renderFiles() {
  const list = $('filelist'); list.replaceChildren();
  if (storageError) list.append(el('p', T('storage.unavailable', { msg: storageError }), 'error'));
  if (!state.files.length) list.append(el('p', T('file.none'), 'muted'));
  for (const f of state.files.slice().reverse()) {
    const r = el('div', undefined, 'filemeta');
    r.append(el('h2', f.name));
    r.append(el('small', T('file.meta', { gen: f.generation || '', card: cardLabel(f.card), days: f.dayCount ? T('imp.days', { n: f.dayCount }) : T('file.daysUnknown'), period: f.first ? ` (${f.first} … ${f.last})` : '', size: f.size })));
    r.append(el('p', f.downloadedAt ? T('file.dlAt', { t: dtLocal(Math.floor(f.downloadedAt / 60000)), src: f.dlSource === 'ble' ? T('dl.ble') : T('dl.name') }) : cap(T('dl.unknown')), 'muted'));
    const c = covered(f); if (c) r.append(el('p', T('file.covered', { name: c.name }), 'note'));
    r.append(el('p', 'SHA-256: ' + f.hash, 'muted'));
    const buttons = el('div', undefined, 'filebuttons'), open = el('button', T('common.open')), del = el('button', T('common.delete'));
    open.onclick = () => showFile(f);
    del.onclick = async () => {
      if ((await UI.confirm(T('file.confirmDelete'), T('common.delete'))) && save({ ...state, files: state.files.filter(x => x.hash !== f.hash) })) {
        parsedCache.delete(f.hash);
        if (active && active.hash === f.hash) { active = null; const last = state.files[state.files.length - 1]; if (last) { active = withDays(last); } renderOverview(); }
        renderFiles();
      }
    };
    buttons.append(open, del); r.append(buttons); list.append(r, el('hr'));
  }
  let used = 0; try { used = (localStorage.getItem(key) || '').length; } catch (e) { /* ignore */ }
  list.append(el('small', T('file.used', { k: Math.round(used / 1024) })));
}

// ---------- manual break calculator ----------
function renderCalc() {
  const c = Tacho.breakCounter(state.calc);
  $('remaining').textContent = c.remaining === null ? '?' : fmt(c.remaining);
  $('driveprogress').value = Math.min(270, c.drive);
  $('calcstatus').textContent = (c.exceeded ? T('calc.excess') : '') + (c.unknown ? T('calc.incomplete') : c.first ? T('calc.firstTaken') : T('calc.accum', { t: fmt(c.drive) }));
  $('calclist').replaceChildren();
  if (!state.calc.length) $('calclist').append(el('p', T('calc.none'), 'muted'));
  state.calc.forEach((x, i) => {
    const r = row(x.t, act(x.t), T('calc.recordN', { n: i + 1 }), fmt(x.m)), b = el('button', '×');
    b.setAttribute('aria-label', T('calc.removeRecord'));
    b.onclick = () => { if (save({ ...state, calc: state.calc.filter((_, j) => i !== j) })) renderCalc(); };
    r.append(b); $('calclist').append(r);
  });
}
document.querySelectorAll('[data-min]').forEach(x => x.onclick = () => { $('minutes').value = x.dataset.min; });
$('add').onclick = () => {
  const m = Number($('minutes').value), t = $('activity').value; UI.say('calcerror', null);
  try { const calc = [...state.calc, { t, m }]; if (calc.length > 2000) throw new Error(T('calc.limit')); Tacho.breakCounter(calc); if (save({ ...state, calc })) renderCalc(); }
  catch (e) { UI.say('calcerror', () => I18n.core(e.message)); }
};
$('clearcalc').onclick = async () => { if ((await UI.confirm(T('calc.confirmReset'), T('calc.btn2'))) && save({ ...state, calc: [] })) renderCalc(); };
$('clearall').onclick = async () => {
  if ((await UI.confirm(T('settings.confirmAll'), T('settings.btn1'))) && save({ files: [], calc: [] })) {
    active = null; parsedCache.clear(); renderOverview(); renderFiles(); renderCalc();
    if (typeof resetAudit === 'function') resetAudit();
    UI.say('settingstatus', () => T('settings.deleted'));
  }
};

// one-time metadata fill for files imported by 0.4.x (card, period, download time from the file name)
(function fillMeta() {
  let changed = false;
  const files = state.files.map(f => {
    if (f.dayCount && f.first) return f;
    const p = parsed(f); if (!p) return f;
    changed = true;
    const dl = f.downloadedAt || timeFromName(f.name);
    return { ...f, generation: p.generation, card: p.card || null, first: p.days[0].date, last: p.days[p.days.length - 1].date, dayCount: p.days.length,
      downloadedAt: dl || null, dlSource: f.dlSource || (dl ? 'name' : null) };
  });
  if (changed) { state = { ...state, files }; try { localStorage.setItem(key, JSON.stringify(state)); } catch (e) { /* retried on next save */ } }
})();
if (state.files.length) { const last = state.files[state.files.length - 1]; active = withDays(last); if (active) { day = (currentView() || { local: [1] }).local.length - 1; if (UI.get('view') === 'days') viewMode = 'days'; } }
renderOverview(); renderCalc(); renderFiles();
// re-render everything that holds generated text (language switch keeps state, UI-003)
function rerenderAll() { UI.resay(); renderOverview(); if (currentTab === 'archive') renderArchive(); renderCalc(); renderFiles(); if (typeof renderJournal === 'function') renderJournal(); if (typeof rerunResults === 'function') rerunResults(); }
$('ble').onclick = () => { location.href = 'tacholab://bluetooth'; };
