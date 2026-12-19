'use strict';
/* TachoLab UI core (0.5). Storage keeps only the raw DDD (base64) + small metadata; files are re-parsed on start.
   Activity is shown per SHIFT (between daily/weekly rests) and per LOCAL calendar day. All rules work in UTC. */
const $ = id => document.getElementById(id);
const act = t => T('act.' + t); // activity names come from the dictionary, never from code
const key = 'tacholab-v1';
let state = { files: [], calc: [] }, active = null, day = 0, storageError = '', view = null, viewMode = 'shifts', shown = 14, shownWeeks = 8, shownPlaces = 40, nowTab = null;
const parsedCache = new Map();

function el(tag, txt, cls) { const x = document.createElement(tag); if (txt !== undefined) x.textContent = txt; if (cls) x.className = cls; return x; }
function fmt(m) { return UI.fmtMin(m); } // unknown/null is never shown as 0:00 (UI-027)
function clock(m) { return fmt(m).padStart(5, '0'); }
// local time of an epoch minute
const p2 = n => String(n).padStart(2, '0');
const cap = x => x.charAt(0).toUpperCase() + x.slice(1);
function tLocal(m) { const d = new Date(m * 60000); return p2(d.getHours()) + ':' + p2(d.getMinutes()); }
function wd(d, utc) { const w = new Intl.DateTimeFormat(I18n.tag(), utc ? { weekday: 'short', timeZone: 'UTC' } : { weekday: 'short' }).format(d); return w.charAt(0).toUpperCase() + w.slice(1); }
// NBSP keeps a date ("Mon 23.11") in one piece when a narrow row wraps; date and time may still wrap apart (at 200% font scale a joined date+time is wider than its column)
function dLocal(m) { const d = new Date(m * 60000); return wd(d) + '\u00a0' + p2(d.getDate()) + '.' + p2(d.getMonth() + 1); }
function dtLocal(m) { return dLocal(m) + ' ' + tLocal(m); }
// UTC day labels: the tachograph (and the rules) count weeks and days in UTC
function dUTC(m) { const d = new Date(m * 60000); return wd(d, true) + ' ' + p2(d.getUTCDate()) + '.' + p2(d.getUTCMonth() + 1); }
function dUTCshort(m) { const d = new Date(m * 60000); return wd(d, true) + '\u00a0' + p2(d.getUTCDate()); }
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
  try { p = f.raw ? Tacho.parseDDD(unb64(f.raw)) : (f.days ? { days: f.days, generation: f.generation, card: f.card || null } : null); }
  catch (e) { p = null; }
  parsedCache.set(f.hash, p); return p;
}
// places and vehicles of a stored file (cached); never throws, an unreadable file just has none
const recCache = new Map();
function recordsOf(f) {
  if (f.demo || !f.raw) return null;
  if (!recCache.has(f.hash)) { let r = null; try { r = Records.parse(unb64(f.raw)); } catch (e) { r = null; } recCache.set(f.hash, r); }
  return recCache.get(f.hash);
}
function withDays(f) { const p = parsed(f); return p ? { ...f, days: p.days, generation: p.generation, card: p.card || f.card || null } : null; }

// ---------- card view: all downloads of the same card merged ----------
function buildView(f) {
  if (f.demo) {
    const tl = Shifts.timeline(f.days, null);
    // the teaching example is drawn as given (one day 00:00-24:00), not shifted to local time
    const local = f.days.map(d => ({ date: d.date, start: Date.parse(d.date + 'T00:00:00Z') / 60000, len: 1440, intervals: d.intervals }));
    return { demo: true, file: f, days: f.days, tl, A: Shifts.analyze(tl), local, generation: f.generation, dl: null, dlSource: null };
  }
  const own = withDays(f); if (!own) return null;
  const group = state.files.map((x, order) => ({ x, order })).filter(({ x }) => x.hash === f.hash || (own.card && (parsed(x) || {}).card === own.card))
    .map(({ x, order }) => { const p = parsed(x); return p ? { days: p.days, downloadedAt: x.downloadedAt || null, dlSource: x.dlSource || null, order, name: x.name, rec: recordsOf(x) } : null; })
    .filter(Boolean);
  const M = Shifts.mergeFiles(group);
  const tl = Shifts.timeline(M.days, M.downloadedAt);
  // day view lists only local days that have at least one known minute (the card skips days without activity)
  const local = Shifts.localDays(tl).filter(d => d.intervals.some(x => x.t !== 'unknown' && x.t !== 'future'));
  return { file: f, files: group.length, days: M.days, tl, A: Shifts.analyze(tl), local, generation: own.generation, dl: M.downloadedAt, dlSource: M.dlSource,
    rec: Records.merge(group.map(g => g.rec)), recNotes: [...new Set(group.flatMap(g => g.rec ? g.rec.notes : []))] };
}

// ---------- navigation ----------
const SCREENS = ['overview', 'calc', 'journal', 'plan', 'finance', 'files', 'settings'];
let currentTab = 'overview';
function show(id) {
  if (!SCREENS.includes(id)) id = 'overview';
  currentTab = id;
  document.querySelectorAll('.screen').forEach(x => x.hidden = x.id !== id);
  document.querySelectorAll('nav button').forEach(x => { const on = x.dataset.go === id; x.classList.toggle('active', on); if (on) x.setAttribute('aria-current', 'page'); else x.removeAttribute('aria-current'); });
  window.scrollTo(0, 0);
  UI.set('tab', id);
  if (id === 'files') renderFiles();
  if (id === 'calc') renderCalc();
  if (id === 'journal' && typeof renderJournal === 'function') renderJournal();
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
  active = full; view = null; shown = 14; shownWeeks = 8; nowTab = null;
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
  $('shiftview').hidden = viewMode !== 'shifts'; $('weekview').hidden = viewMode !== 'weeks'; $('dayview').hidden = viewMode !== 'days'; $('placeview').hidden = viewMode !== 'places';
  $('tzinfo').textContent = viewMode === 'places' ? T('overview.tzPlaces', { tz: tzLabel() }) : viewMode === 'weeks' ? T('overview.tzWeeks') : T('overview.tz', { tz: tzLabel() });
  if (viewMode === 'shifts') renderShifts(v); else if (viewMode === 'weeks') renderWeeks(v); else if (viewMode === 'places') renderPlaces(v); else renderDay();
}

// ---------- shifts ----------
const restStatusText = st => (st && st !== 'open' ? T('rs.' + st) : '');
// value is a string or a DOM node (pips)
function kv(label, value, cls) { const r = el('div', undefined, 'event kv' + (cls ? ' ' + cls : '')), v = el('strong'); v.append(value); r.append(el('div', label), v); return r; }
// n of max as filled dots; unknown is never drawn as zero (UI-027)
function pips(left, max) {
  const w = el('span', undefined, 'nw');
  if (left === null || left === undefined) { w.textContent = T('common.unknown'); return w; }
  const p = el('span', undefined, 'pips'); p.setAttribute('role', 'img'); p.setAttribute('aria-label', T('pips.aria', { left, max }));
  for (let i = 0; i < max; i++) p.append(el('i', undefined, i < left ? 'on' : ''));
  w.append(p, document.createTextNode(' ' + T('pips.of', { left, max }))); return w;
}
function dlSrc(src) { return src === 'ble' ? T('dl.ble') : src === 'name' ? T('dl.name') : ''; }
function dlText(v) {
  if (!v.dl) return T('dl.unknown');
  return T('dl.at', { t: dtLocal(Math.floor(v.dl / 60000)) }) + dlSrc(v.dlSource);
}
// "Now" is split like an inspector's screen: limits and next rests (Work) / the current rest and its possible ends (Rest)
function nowWork(box, s, left) {
  const inShift = s.mode === 'shift' || s.mode === 'break';
  box.append(el('h3', T('nw.hDrive')));
  if (inShift) {
    box.append(kv(T('now.shiftOn'), T('now.from', { t: dtLocal(s.shiftStart) })));
    if (s.mode === 'break') box.append(kv(T('now.break'), fmt(s.breakSoFar)));
    box.append(kv(T('now.shiftDrive'), fmt(s.shiftDrive)));
    box.append(kv(T('now.left9'), left('shiftLeftNoExt', s.shiftLeftNoExt)));
    if (s.extAvailable) box.append(kv(T('now.ext10'), left('shiftLeft', s.shiftLeft)));
    box.append(kv(T('now.contLeft'), s.contLeft === null ? T('common.unknown') : fmt(s.contLeft), s.contLeft !== null && s.contLeft < 30 ? 'warnrow' : ''));
    if (s.firstPartTaken) box.append(el('small', T('now.firstPart')));
  } else if (s.mode === 'rest') box.append(el('p', T('nw.restNow'), 'muted'));
  else box.append(el('p', T('now.none'), 'muted'));
  box.append(kv(T('nw.ext2'), pips(s.extLeft, 2)));
  box.append(kv(T('now.weekDrive'), fmt(s.weekDrive)), kv(T('nw.weekLeft'), left('weekLeft', s.weekLeft)));
  if (s.fortnightLeft !== null && s.fortnightLeft !== undefined) box.append(kv(T('now.fortnight'), left('fortnightLeft', s.fortnightLeft)));
  if (inShift || s.weeklyDeadline) box.append(el('h3', T('nw.hNext')));
  if (inShift) {
    box.append(kv(T('now.restBy'), dtLocal(s.restBy)));
    if (s.restBySplit) box.append(kv(T('now.restBySplit'), dtLocal(s.restBySplit)));
    else if (s.restByReduced) box.append(kv(T('now.restByReduced'), dtLocal(s.restByReduced)));
    box.append(kv(T('nw.redLeft'), pips(s.reducedLeft, 3)));
  }
  if (s.weeklyDeadline) box.append(kv(T('now.weeklyDeadline'), dtLocal(s.weeklyDeadline)));
}
function nowRest(box, s, v) {
  if (s.mode === 'rest') {
    box.append(el('h3', T('nw.hCur')), kv(T('now.restOn'), T('now.restFrom', { t: dtLocal(s.restStart), d: fmt(s.restSoFar) })));
    box.append(el('h3', T('nw.hEnd')));
    if (s.canStartReduced) box.append(kv(T('now.red9'), dtLocal(s.canStartReduced)));
    box.append(kv(T('now.reg11'), dtLocal(s.canStartRegular)), kv(T('now.weekly24'), dtLocal(s.weeklyAt)), kv(T('now.weekly45'), dtLocal(s.weeklyFullAt)));
    box.append(kv(T('nw.redLeft'), pips(s.reducedLeft, 3)));
  } else box.append(el('p', T('nw.noRest'), 'muted'));
  const lw = v.A.rests.filter(r => r.kind === 'weekly' || r.kind === 'weeklyReduced').pop();
  if (lw) {
    box.append(el('h3', T('nw.hLast')));
    box.append(kv(lw.kind === 'weekly' ? T('nw.lwRegular') : T('nw.lwReduced'), fmt(lw.len) + (lw.ongoing ? ' ' + T('common.ongoing') : '')), kv(T('nw.lwStart'), dtLocal(lw.a)));
    if (!lw.ongoing) box.append(kv(T('nw.lwEnd'), dtLocal(lw.b)));
    if (lw.unknown) box.append(kv(T('nw.lwUnknown'), fmt(lw.unknown), 'warnrow'));
    if (lw.compensation) box.append(kv(T('nw.lwComp'), fmt(lw.compensation)), el('small', T('nw.lwCompNote')));
  }
}
function renderNow(v) {
  const box = $('nowcard'); box.replaceChildren();
  const s = v.A.state, lb = new Set((s && s.lowerBounds) || []); // TT-IR-001: the core marks values that are only lower bounds
  const left = (name, value) => UI.atLeast(fmt(value), lb.has(name));
  box.append(el('h2', T('now.title')), el('small', dlText(v)));
  if (!s || !s.known) { box.append(el('p', T('now.noDl'), 'note')); return; }
  const tab = nowTab || (s.mode === 'rest' ? 'rest' : 'work'), tabs = el('div', undefined, 'seg mini');
  for (const [id, label] of [['work', T('nw.tabWork')], ['rest', T('nw.tabRest')]]) {
    const b = el('button', label); if (id === tab) b.className = 'on';
    b.setAttribute('aria-pressed', id === tab ? 'true' : 'false'); b.onclick = () => { nowTab = id; renderNow(v); }; tabs.append(b);
  }
  box.append(tabs);
  if (tab === 'rest') nowRest(box, s, v); else nowWork(box, s, left);
}
// Severity class of a violation (Annex III of Directive 2006/22/EC). null class = no unambiguous row: say so, do not guess.
const sevWord = lvl => (lvl === 'MI' ? T('sev.MI') : lvl === 'SI' ? T('sev.SI') : lvl === 'VSI' ? T('sev.VSI') : T('sev.MSI'));
const issueTitles = { driveDay: () => T('iss.t.driveDay'), extCount: () => T('iss.t.extCount'), break: () => T('iss.t.break'), span: () => T('iss.t.span'),
  window: () => T('iss.t.window'), reducedCount: () => T('iss.t.reducedCount'), week: () => T('iss.t.week'), fortnight: () => T('iss.t.fortnight'), weeklyGap: () => T('iss.t.weeklyGap') };
const issueTitle = code => (issueTitles[code] ? issueTitles[code]() : null);
function sevBadge(i) {
  const c = Severity.classify(i);
  const b = el('span', undefined, 'sev ' + (c ? c.level : 'none'));
  b.textContent = c ? '▲'.repeat(Severity.RANK[c.level]) + '\u00a0' + (c.partial ? '≥\u00a0' : '') + c.level + (c.maybeMSI ? '+' : '') : T('sev.none');
  b.title = c ? sevWord(c.level) + (c.partial ? T('sev.atLeast') : '') : T('sev.noneTip');
  return b;
}
function issueRow(i) {
  const r = el('div', undefined, 'issue ' + i.level);
  r.append(el('span', i.level === 'violation' ? '⚠ ' : i.level === 'warn' ? '• ' : 'ℹ '), document.createTextNode(I18n.core(i.text)));
  if (i.level === 'violation' && i.kind) r.append(document.createTextNode(' '), sevBadge(i));
  return r;
}
function issuePeriod(i) {
  if (i.from === null || i.from === undefined) return T('iss.exceededAt', { t: dtLocal(i.at) });
  if (i.code === 'week') return T('iss.weekP', { a: Shifts.isoWeek(i.from).week, from: dUTC(i.from), to: dUTC(i.to - 1) });
  if (i.code === 'fortnight') return T('iss.fortP', { a: Shifts.isoWeek(i.from).week, b: Shifts.isoWeek(i.to - 7 * 1440).week, from: dUTC(i.from), to: dUTC(i.to - 1) });
  return dtLocal(i.from) + ' → ' + (sameDay(i.from, i.to) ? '' : dLocal(i.to) + ' ') + tLocal(i.to);
}
function issueFact(i) {
  if (!Number.isFinite(i.fact)) return null;
  // unknown time: driving is at least this much, rest is at most this much
  const lb = i.partial ? (i.kind === 'min' ? T('sev.atMost') : T('sev.atLeast')) : '';
  if (i.kind === 'excess') return T('iss.excess', { t: fmt(i.fact) }) + lb;
  if (i.kind === 'min') return T('iss.fMin', { fact: fmt(i.fact), limit: fmt(i.limit), diff: fmt(i.limit - i.fact) }) + lb;
  return T('iss.fMax', { fact: fmt(i.fact), limit: fmt(i.limit), diff: fmt(i.fact - i.limit) }) + lb;
}
function violationCard(i) {
  const c = Severity.classify(i), box = el('div', undefined, 'viol' + (c ? ' ' + c.level : '')), title = issueTitle(i.code), text = I18n.core(i.text);
  const head = el('div', undefined, 'sectionhead');
  head.append(el('strong', title || text), sevBadge(i));
  box.append(head, el('small', issuePeriod(i)));
  const f = issueFact(i); if (f) box.append(el('div', f, 'vfact'));
  if (title && text !== title) box.append(el('small', text));
  box.append(el('small', c ? T('iss.ref', { art: c.art, row: c.row }) + (c.maybeMSI ? T('iss.refMsi') : '') : T('iss.refNone'), 'ref'));
  return box;
}
function renderIssues(v) {
  const box = $('issuecard'); box.replaceChildren();
  const all = v.A.issues.filter(i => i.level === 'violation');
  const since = v.tl.end - 28 * 1440, recent = all.filter(i => i.at >= since), older = all.filter(i => i.at < since);
  box.append(el('h2', T('issues.title')));
  box.append(kv(T('issues.28d'), String(recent.length), recent.length ? 'warnrow' : ''), kv(T('issues.all'), String(all.length)));
  const by = {}; for (const i of recent) { const c = Severity.classify(i), k = c ? c.level : '—'; by[k] = (by[k] || 0) + 1; }
  const parts = [...Severity.LEVELS.slice().reverse(), '—'].filter(k => by[k]).map(k => (k === '—' ? T('iss.noneN', { n: by[k] }) : k + ' ' + by[k]));
  if (parts.length) box.append(kv(T('iss.bySev'), parts.join(' · ')));
  for (const i of recent.slice().reverse()) box.append(violationCard(i));
  if (older.length) { const d = el('details'); d.append(el('summary', T('iss.older', { n: older.length }))); for (const i of older.slice().reverse()) d.append(violationCard(i)); box.append(d); }
  box.append(el('p', T('issues.note'), 'note'));
}
const wkNo = m => Shifts.isoWeek(Shifts.weekStart(m)).week;
// ---------- places and vehicles (EF_Places 0x0506, EF_VehiclesUsed 0x0505) ----------
const km = n => T('pl.km', { n: I18n.num(n) });
const natLabel = c => c.alpha ? c.alpha + ' · ' + c.name : T('pl.code', { hex: c.code.toString(16).toUpperCase().padStart(2, '0') });
function vehicleCard(x) {
  const c = el('div', undefined, 'panel veh'), head = el('div', undefined, 'sectionhead');
  head.append(el('strong', (x.plate || '—') + (x.nation.alpha ? ' · ' + x.nation.alpha : '')), el('span', x.odoBad ? '?' : km(x.odoEnd - x.odoBegin), 'badge'));
  c.append(head, el('small', dtLocal(x.first) + ' → ' + (sameDay(x.first, x.last) ? '' : dLocal(x.last) + '\u00a0') + tLocal(x.last)));
  c.append(kv(T('pl.odoLabel'), km(x.odoBegin) + ' → ' + km(x.odoEnd)));
  if (x.vin) c.append(el('small', T('pl.vin', { v: x.vin })));
  return c;
}
function placeRow(x) {
  const r = el('div', undefined, 'place'), head = el('div', undefined, 'sectionhead');
  head.append(el('strong', tLocal(x.t) + ' · ' + natLabel(x.country) + (x.region ? ' · ' + T('pl.region', { n: x.region }) : '')), el('span', T('pl.type', { n: x.type }), 'badge'));
  r.append(head, el('small', T('pl.odo', { v: km(x.odo) })));
  const g = x.gnss;
  if (g) {
    if (g.known) r.append(el('small', g.lat.toFixed(5) + ', ' + g.lon.toFixed(5) + (g.t !== null ? ' · ' + dtLocal(g.t) : '') + ' · ' + T('pl.dop', { v: (g.accuracy / 10).toFixed(1) }), 'coord'));
    else r.append(el('small', g.bad ? T('pl.badPos') : T('pl.noPos'), 'coord'));
  }
  return r;
}
function renderPlaces(v) {
  const rec = v.rec || { vehicles: [], places: [] };
  $('placeinfo').textContent = T('pl.info', { p: rec.places.length, v: rec.vehicles.length });
  const vl = $('vehlist'), pl = $('placelist'); vl.replaceChildren(); pl.replaceChildren();
  vl.append(el('h2', T('pl.vehTitle')));
  if (!rec.vehicles.length) vl.append(el('p', T('pl.noVeh'), 'muted'));
  for (const x of rec.vehicles.slice().reverse().slice(0, 12)) vl.append(vehicleCard(x));
  pl.append(el('h2', T('pl.placesTitle')));
  if (!rec.places.length) pl.append(el('p', T('pl.noPlaces'), 'muted'));
  const list = rec.places.slice().reverse(), part = list.slice(0, shownPlaces);
  let key = null, box = null;
  for (const x of part) {
    const k = dLocal(x.t);
    if (k !== key) { key = k; box = el('div', undefined, 'panel'); box.append(el('h3', k)); pl.append(box); }
    box.append(placeRow(x));
  }
  $('moreplaces').hidden = list.length <= shownPlaces;
  for (const n of v.recNotes || []) pl.append(el('p', T('pl.notRead', { msg: I18n.core(n) }), 'note'));
  pl.append(el('p', T('pl.note', { date: Records.NATION_SOURCE.replace(/^.*read /, '') }), 'note'));
}
$('moreplaces').onclick = () => { shownPlaces += 40; renderOverview(); };
function weekTag(r) {
  const a = wkNo(r.a), b = wkNo(r.b - 1);
  return a === b ? T('rc.wk', { a }) : T('rc.wk2', { a, b }); // a weekly rest spanning two weeks may be attributed to either, so both are shown
}
// A rest is its own card in the ribbon (weekly ones are highlighted); sh = the shift before it, which carries the daily-rest verdict.
function restCard(r, sh) {
  const weekly = r.kind === 'weekly' || r.kind === 'weeklyReduced';
  const title = r.kind === 'weekly' ? T('rc.weekly') : r.kind === 'weeklyReduced' ? T('rc.weeklyReduced') : T('rc.daily');
  const c = el('div', undefined, 'panel restcard' + (weekly ? ' weekly' : '')), head = el('div', undefined, 'sectionhead');
  head.append(el('strong', title), el('span', fmt(r.len), 'badge'));
  c.append(head, el('small', dtLocal(r.a) + ' → ' + (sameDay(r.a, r.b) ? '' : dLocal(r.b) + ' ') + tLocal(r.b) + (r.ongoing ? ' ' + T('common.ongoing') : '') + (weekly ? ' · ' + weekTag(r) : '')));
  const bits = [], st = !weekly && sh ? sh.restStatus : null;
  if (st && st !== 'pending' && st !== 'open') bits.push(restStatusText(st) + (st === 'reduced' && sh.reducedNo ? ' №' + sh.reducedNo : ''));
  if (r.unknown) bits.push(T('shift.unknownPart', { t: fmt(r.unknown) }));
  if (r.manual) bits.push(T('rc.manual'));
  if (r.compensation) bits.push(T('shift.compPart', { t: fmt(r.compensation) }));
  if (bits.length) c.append(el('p', bits.join(' · '), 'restline' + (st === 'short' ? ' error' : '')));
  return c;
}
function shiftCard(sh) {
  const c = el('div', undefined, 'panel shift');
  const head = el('div', undefined, 'sectionhead');
  head.append(el('strong', dLocal(sh.start) + ' · ' + tLocal(sh.start) + ' → ' + (sameDay(sh.start, sh.end) ? '' : dLocal(sh.end) + ' ') + tLocal(sh.end) + (sh.open ? ' ' + T('common.ongoing') : '')), el('span', fmt(sh.span), 'badge'));
  c.append(head);
  const bar = el('div', undefined, 'timeline');
  for (const s of sh.segs) { const x = el('div', undefined, 'segment ' + s.t + (s.manual ? ' manual' : '')); x.style.width = ((s.b - s.a) / Math.max(1, sh.span) * 100) + '%'; bar.append(x); }
  c.append(bar);
  const brk = sh.rest;
  const tags = [(sh.extended ? T('shift.extTag') : ''), (sh.manual ? T('shift.manualTag', { t: fmt(sh.manual) }) : '')].filter(Boolean);
  c.append(el('small', [T('shift.sum', { drive: fmt(sh.drive), work: fmt(sh.work), avail: fmt(sh.availability), brk: fmt(brk) }), ...tags].join(' · ')));
  for (const i of sh.issues) c.append(issueRow(i));
  const det = el('details'), sum = el('summary', T('shift.records', { n: sh.segs.length })); det.append(sum);
  det.addEventListener('toggle', () => {
    if (!det.open || det.childElementCount > 1) return;
    for (const s of sh.segs) det.append(row(s.t, act(s.t) + (s.manual ? ' · ' + T('act.manual') : '') + (s.open ? ' · ' + T('act.current') : ''), (sameDay(sh.start, s.a) ? '' : dLocal(s.a) + ' ') + tLocal(s.a) + ' – ' + tLocal(s.b), fmt(s.b - s.a)));
  });
  c.append(det);
  return c;
}
function renderShifts(v) {
  renderNow(v); renderIssues(v);
  const list = $('shiftlist'); list.replaceChildren();
  const sh = v.A.shifts.slice().reverse();
  if (!sh.length) list.append(el('p', T('shifts.none'), 'muted'));
  for (const s of sh.slice(0, shown)) {
    const g = el('div', undefined, 'group');
    if (s.restAfter) g.append(restCard(s.restAfter, s)); // newest first: the rest after a shift is drawn above it
    g.append(shiftCard(s)); list.append(g);
  }
  const lead = v.A.rests[0];
  if (lead && !lead.before && sh.length <= shown) list.append(restCard(lead, null)); // the data begins with a rest
  $('moreshifts').hidden = sh.length <= shown;
  $('shiftinfo').textContent = T('shifts.info', { gen: v.generation, n: v.A.shifts.length }) + (v.files > 1 ? T('shifts.merged', { n: v.files }) : '') + ' · ' + (v.demo ? T('common.demo') : T('common.unsigned'));
}
$('moreshifts').onclick = () => { shown += 14; renderOverview(); };

// ---------- weeks (UTC Mon-Sun, as the rules count them) ----------
function weekCard(v, w) {
  const R = Shifts.R, iso = Shifts.isoWeek(w.start);
  const viol = v.A.issues.filter(i => i.level === 'violation' && Shifts.weekStart(i.at) === w.start);
  const c = el('div', undefined, 'panel week' + (viol.length ? ' bad' : '')), head = el('div', undefined, 'sectionhead');
  head.append(el('strong', T('wk.title', { n: iso.week, a: dUTC(w.start), b: dUTC(w.start + 6 * 1440) })), el('span', fmt(w.drive) + ' / 56:00', 'badge' + (w.drive > R.driveWeek ? ' bad' : '')));
  c.append(head);
  const rows = Shifts.daySums(v.tl, w.start, 7), g = el('div', undefined, 'wk'), tot = { drive: 0, work: 0, availability: 0, unknown: 0 }, F = Object.keys(tot);
  const hd = (cls, txt) => { const x = el('span', undefined, 'h'); if (cls) x.append(el('i', undefined, 'dot ' + cls)); x.append(document.createTextNode(txt)); return x; };
  g.append(hd('', ''), hd('drive', T('wk.hDrive')), hd('work', T('wk.hWork')), hd('availability', T('wk.hAvail')), hd('unknown', T('wk.hUnk')));
  for (const d of rows) {
    const lab = el('span', dUTCshort(d.start)); lab.title = dUTC(d.start); g.append(lab);
    for (const f of F) { tot[f] += d[f]; g.append(d[f] ? el('span', fmt(d[f])) : el('span', d.covered ? '–' : '·', 'z')); }
  }
  g.append(el('span', 'Σ', 'tot'));
  for (const f of F) g.append(el('span', tot[f] ? fmt(tot[f]) : '–', 'tot' + (f === 'drive' && tot.drive > R.driveWeek ? ' bad' : '')));
  c.append(g);
  const cov = rows.filter(d => d.covered > 0).length, meta = [];
  if (w.fortnight !== null) meta.push(T('wk.fortnight', { t: fmt(w.fortnight) }));
  if (cov < 7) meta.push(T('wk.cov', { n: cov }));
  if (meta.length) c.append(el('small', cap(meta.join(' · ')), 'restline'));
  for (const i of w.issues) c.append(issueRow(i));
  const inShifts = viol.length - w.issues.filter(i => i.level === 'violation').length;
  if (inShifts > 0) c.append(el('div', T('wk.inShifts', { n: inShifts }), 'issue violation'));
  return c;
}
function renderWeeks(v) {
  const list = $('weeklist'); list.replaceChildren();
  const ws = v.A.weeks.slice().reverse();
  if (!ws.length) list.append(el('p', T('wk.none'), 'muted'));
  for (const w of ws.slice(0, shownWeeks)) list.append(weekCard(v, w));
  if (ws.length) list.append(el('p', T('wk.note'), 'note'));
  $('moreweeks').hidden = ws.length <= shownWeeks;
  $('weekinfo').textContent = T('wk.info', { gen: v.generation, n: v.A.weeks.length }) + ' · ' + (v.demo ? T('common.demo') : T('common.unsigned'));
}
$('moreweeks').onclick = () => { shownWeeks += 8; renderOverview(); };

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
    $('events').append(row(a.t, act(a.t) + (a.manual ? ' · ' + T('act.manual') : '') + (a.open ? ' · ' + T('act.currentAtDl') : ''), `${clock(a.a)} – ${clock(a.b)}`, fmt(a.b - a.a)));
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
if (state.files.length) { const last = state.files[state.files.length - 1]; active = withDays(last); if (active) { day = (currentView() || { local: [1] }).local.length - 1; if (UI.get('view') === 'days' || UI.get('view') === 'weeks') viewMode = UI.get('view'); } }
renderOverview(); renderCalc(); renderFiles();
// re-render everything that holds generated text (language switch keeps state, UI-003)
function rerenderAll() { UI.resay(); renderOverview(); renderCalc(); renderFiles(); if (typeof renderJournal === 'function') renderJournal(); if (typeof rerunResults === 'function') rerunResults(); }
$('ble').onclick = () => { location.href = 'tacholab://bluetooth'; };
