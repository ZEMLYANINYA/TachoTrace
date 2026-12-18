'use strict';
/* TachoLab UI core (0.5). Storage keeps only the raw DDD (base64) + small metadata; files are re-parsed on start.
   Activity is shown per SHIFT (between daily/weekly rests) and per LOCAL calendar day. All rules work in UTC. */
const $ = id => document.getElementById(id);
const names = { drive: 'Вождение', work: 'Работа', availability: 'Готовность', rest: 'Отдых', unknown: 'Неизвестно', future: 'После выкачки' };
const key = 'tacholab-v1';
let state = { files: [], calc: [] }, active = null, day = 0, storageError = '', view = null, viewMode = 'shifts', shown = 14, shownWeeks = 8, shownPlaces = 40, nowTab = null;
const parsedCache = new Map();

function el(tag, txt, cls) { const x = document.createElement(tag); if (txt !== undefined) x.textContent = txt; if (cls) x.className = cls; return x; }
function fmt(m) { return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; }
function clock(m) { return fmt(m).padStart(5, '0'); }
// local time of an epoch minute
const WD = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const p2 = n => String(n).padStart(2, '0');
function tLocal(m) { const d = new Date(m * 60000); return p2(d.getHours()) + ':' + p2(d.getMinutes()); }
// NBSP inside a date/time keeps it in one piece when a narrow row wraps
function dLocal(m) { const d = new Date(m * 60000); return WD[d.getDay()] + '\u00a0' + p2(d.getDate()) + '.' + p2(d.getMonth() + 1); }
function dtLocal(m) { return dLocal(m) + '\u00a0' + tLocal(m); }
// UTC day label: the tachograph (and the rules) count weeks and days in UTC
function dUTC(m) { const d = new Date(m * 60000); return WD[d.getUTCDay()] + ' ' + p2(d.getUTCDate()) + '.' + p2(d.getUTCMonth() + 1); }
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
} catch (e) { storageError = 'Хранилище недоступно: ' + e.message; }
function save(next) {
  try { localStorage.setItem(key, JSON.stringify(next)); state = next; view = null; return true; }
  catch (e) { alert('Не удалось сохранить данные. Возможно, заполнено локальное хранилище. ' + e.message); return false; }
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
function go(id) {
  document.querySelectorAll('.screen').forEach(x => x.hidden = x.id !== id);
  document.querySelectorAll('nav button').forEach(x => x.classList.toggle('active', x.dataset.go === id));
  window.scrollTo(0, 0);
  if (id === 'files') renderFiles();
  if (id === 'calc') renderCalc();
  if (id === 'journal' && typeof renderJournal === 'function') renderJournal();
}
document.querySelectorAll('[data-go]').forEach(x => x.addEventListener('click', () => go(x.dataset.go)));
document.querySelectorAll('[data-view]').forEach(x => x.addEventListener('click', () => { viewMode = x.dataset.view; renderOverview(); }));
function row(t, title, sub, value) {
  const r = el('div', undefined, 'event'), l = el('div');
  l.append(el('span', undefined, 'dot ' + t), document.createTextNode(title)); if (sub) l.append(el('small', sub));
  r.append(l, el('strong', value)); return r;
}

function showFile(f) {
  const full = f.demo ? f : withDays(f);
  if (!full) { alert('Файл не разбирается этой версией.'); return; }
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
  $('tzinfo').textContent = viewMode === 'places' ? 'Время местное: ' + tzLabel() + '. Данные из карты как записаны, без интерпретации нарушений.' : viewMode === 'weeks' ? 'Недели и сутки здесь в UTC, как в тахографе и в правилах.' : 'Время местное: ' + tzLabel() + '. Расчёты по правилам идут в UTC, как в тахографе.';
  if (viewMode === 'shifts') renderShifts(v); else if (viewMode === 'weeks') renderWeeks(v); else if (viewMode === 'places') renderPlaces(v); else renderDay();
}

// ---------- shifts ----------
const restShort = { regular: 'обычный', split: 'разделённый 3 + 9', reduced: 'сокращённый', short: 'не уложился в 24 ч', pending: 'идёт' };
// value is a string or a DOM node (pips)
function kv(label, value, cls) { const r = el('div', undefined, 'event kv' + (cls ? ' ' + cls : '')), s = el('strong'); s.append(value); r.append(el('div', label), s); return r; }
function pips(left, max) {
  const p = el('span', undefined, 'pips'); p.setAttribute('role', 'img'); p.setAttribute('aria-label', 'осталось ' + left + ' из ' + max);
  for (let i = 0; i < max; i++) p.append(el('i', undefined, i < left ? 'on' : ''));
  const w = el('span', undefined, 'nw'); w.append(p, document.createTextNode(' ' + left + ' из ' + max)); return w;
}
function dlText(v) {
  if (!v.dl) return 'время выкачки неизвестно';
  return 'на момент выкачки ' + dtLocal(Math.floor(v.dl / 60000)) + (v.dlSource === 'ble' ? ' (Bluetooth)' : v.dlSource === 'name' ? ' (по имени файла)' : '');
}
// "Now" is split like an inspector's screen: limits and next rests (Работа) / current rest and its possible ends (Отдых)
function nowWork(box, s) {
  const inShift = s.mode === 'shift' || s.mode === 'break';
  box.append(el('h3', 'Вождение'));
  if (inShift) {
    box.append(kv('Смена идёт', 'с\u00a0' + dtLocal(s.shiftStart)));
    if (s.mode === 'break') box.append(kv('Сейчас перерыв', fmt(s.breakSoFar)));
    box.append(kv('Вождение в смене', fmt(s.shiftDrive)));
    box.append(kv('Можно ещё ехать (9 ч)', fmt(s.shiftLeftNoExt)));
    if (s.extAvailable) box.append(kv('С продлением до 10 ч', fmt(s.shiftLeft)));
    box.append(kv('До паузы (4:30)', s.contLeft === null ? 'неизвестно' : fmt(s.contLeft), s.contLeft !== null && s.contLeft < 30 ? 'warnrow' : ''));
    if (s.firstPartTaken) box.append(el('small', 'Первая часть перерыва (15 мин) уже была: дальше достаточно 30 мин.'));
  } else if (s.mode === 'rest') box.append(el('p', 'Сейчас отдых: лимиты смены начнутся после выезда.', 'muted'));
  else box.append(el('p', 'Открытой смены нет.', 'muted'));
  box.append(kv('Продлений до 10 ч на неделе (макс. 2)', pips(s.extLeft, 2)));
  box.append(kv('Вождение на неделе (макс. 56 ч)', fmt(s.weekDrive)), kv('Осталось на неделе', fmt(s.weekLeft)));
  if (s.fortnightLeft !== null) box.append(kv('Осталось за 2 недели (90 ч)', fmt(s.fortnightLeft)));
  if (inShift || s.weeklyDeadline) box.append(el('h3', 'Следующий отдых'));
  if (inShift) {
    box.append(kv('Суточный 11 ч: начать до', dtLocal(s.restBy)));
    if (s.restBySplit) box.append(kv('или 9 ч (вторая часть 3 + 9) до', dtLocal(s.restBySplit)));
    else if (s.restByReduced) box.append(kv('или 9 ч (сокращённый) до', dtLocal(s.restByReduced)));
    box.append(kv('Сокращённых суточных осталось (макс. 3)', pips(s.reducedLeft, 3)));
  }
  if (s.weeklyDeadline) box.append(kv('Недельный отдых начать до', dtLocal(s.weeklyDeadline)));
}
function nowRest(box, s, v) {
  if (s.mode === 'rest') {
    box.append(el('h3', 'Текущий отдых'), kv('Отдых идёт', 'с\u00a0' + dtLocal(s.restStart) + ' · ' + fmt(s.restSoFar)));
    box.append(el('h3', 'Можно закончить'));
    if (s.canStartReduced) box.append(kv('9 ч (сокращённый)', dtLocal(s.canStartReduced)));
    box.append(kv('11 ч (обычный суточный)', dtLocal(s.canStartRegular)), kv('24 ч (сокращённый недельный)', dtLocal(s.weeklyAt)), kv('45 ч (обычный недельный)', dtLocal(s.weeklyFullAt)));
    box.append(kv('Сокращённых суточных осталось (макс. 3)', pips(s.reducedLeft, 3)));
  } else box.append(el('p', 'Сейчас отдых не идёт.', 'muted'));
  const lw = v.A.rests.filter(r => r.kind === 'weekly' || r.kind === 'weeklyReduced').pop();
  if (lw) {
    box.append(el('h3', 'Последний недельный отдых'));
    box.append(kv(lw.kind === 'weekly' ? 'Обычный' : 'Сокращённый', fmt(lw.len) + (lw.ongoing ? ' · идёт' : '')), kv('Начало', dtLocal(lw.a)));
    if (!lw.ongoing) box.append(kv('Конец', dtLocal(lw.b)));
    if (lw.unknown) box.append(kv('Неизвестно внутри отдыха', fmt(lw.unknown), 'warnrow'));
    if (lw.compensation) box.append(kv('Компенсировать', fmt(lw.compensation)), el('small', 'Срок компенсации здесь пока не рассчитывается.'));
  }
}
function renderNow(v) {
  const box = $('nowcard'); box.replaceChildren();
  const s = v.A.state;
  box.append(el('h2', 'Сейчас'), el('small', dlText(v)));
  if (!s || !s.known) {
    box.append(el('p', 'Время выкачки неизвестно, поэтому последняя активность обрезана и остатки не считаются. Выкачай карту по Bluetooth или импортируй файл, сохранённый TachoLab (в имени есть время).', 'note'));
    return;
  }
  const tab = nowTab || (s.mode === 'rest' ? 'rest' : 'work'), tabs = el('div', undefined, 'seg mini');
  for (const [id, label] of [['work', 'Работа'], ['rest', 'Отдых']]) {
    const b = el('button', label); if (id === tab) b.className = 'on';
    b.setAttribute('aria-pressed', id === tab ? 'true' : 'false'); b.onclick = () => { nowTab = id; renderNow(v); }; tabs.append(b);
  }
  box.append(tabs);
  if (tab === 'rest') nowRest(box, s, v); else nowWork(box, s);
}
// Severity class of a violation (Annex III of Directive 2006/22/EC). null class = no unambiguous row: say so, do not guess.
const sevWord = { MI: 'незначительное', SI: 'серьёзное', VSI: 'очень серьёзное', MSI: 'наиболее серьёзное' };
const issueTitle = { driveDay: 'Вождение за смену', extCount: 'Продление до 10 ч', break: 'Вождение без перерыва', span: 'Смена длиннее 24 ч',
  window: 'Суточный отдых', reducedCount: 'Сокращённые суточные отдыхи', week: 'Вождение за неделю', fortnight: 'Вождение за две недели', weeklyGap: 'Недельный отдых' };
function sevBadge(i) {
  const c = Severity.classify(i);
  const b = el('span', undefined, 'sev ' + (c ? c.level : 'none'));
  b.textContent = c ? '▲'.repeat(Severity.RANK[c.level]) + '\u00a0' + (c.partial ? '≥\u00a0' : '') + c.level + (c.maybeMSI ? '+' : '') : 'без класса';
  b.title = c ? sevWord[c.level] + (c.partial ? ' (не меньше: есть неизвестные интервалы)' : '') : 'Для этого случая нет однозначной строки в таблице тяжести';
  return b;
}
function issueRow(i) {
  const r = el('div', undefined, 'issue ' + i.level);
  r.append(el('span', i.level === 'violation' ? '⚠ ' : i.level === 'warn' ? '• ' : 'ℹ '), document.createTextNode(i.text));
  if (i.level === 'violation' && i.kind) r.append(document.createTextNode(' '), sevBadge(i));
  return r;
}
function issuePeriod(i) {
  if (i.from === null || i.from === undefined) return 'превышено в ' + dtLocal(i.at);
  if (i.code === 'week' || i.code === 'fortnight') return 'нед. ' + Shifts.isoWeek(i.from).week + (i.code === 'fortnight' ? '–' + Shifts.isoWeek(i.to - 7 * 1440).week : '') + ' (UTC) · ' + dUTC(i.from) + ' – ' + dUTC(i.to - 1);
  return dtLocal(i.from) + ' → ' + (sameDay(i.from, i.to) ? '' : dLocal(i.to) + '\u00a0') + tLocal(i.to);
}
function issueFact(i) {
  if (!Number.isFinite(i.fact)) return null;
  // unknown time: driving is at least this much, rest is at most this much
  const lb = i.partial ? (i.kind === 'min' ? ' (возможно меньше: есть неизвестные интервалы)' : ' (не меньше: есть неизвестные интервалы)') : '';
  if (i.kind === 'excess') return 'Отдых начат позже срока 6×24 ч на ' + fmt(i.fact) + lb;
  if (i.kind === 'min') return 'Факт ' + fmt(i.fact) + ' (нужно ≥ ' + fmt(i.limit) + ') · не хватило ' + fmt(i.limit - i.fact) + lb;
  return 'Факт ' + fmt(i.fact) + ' (лимит ' + fmt(i.limit) + ') · превышение ' + fmt(i.fact - i.limit) + lb;
}
function violationCard(i) {
  const c = Severity.classify(i), box = el('div', undefined, 'viol' + (c ? ' ' + c.level : ''));
  const head = el('div', undefined, 'sectionhead');
  head.append(el('strong', issueTitle[i.code] || i.text), sevBadge(i));
  box.append(head, el('small', issuePeriod(i)));
  const f = issueFact(i); if (f) box.append(el('div', f, 'vfact'));
  if (i.text !== issueTitle[i.code]) box.append(el('small', i.text));
  box.append(el('small', c ? 'Рег. 561/2006, ст. ' + c.art + ' · Annex III Директивы 2006/22/EC, строка ' + c.row + (c.maybeMSI ? ' · MSI возможно: доп. условие таблицы (перерыв/отдых) не проверялось' : '')
    : 'Строки в Annex III для этого случая нет или она зависит от данных, которых нет: класс не определён', 'ref'));
  return box;
}
function renderIssues(v) {
  const box = $('issuecard'); box.replaceChildren();
  const all = v.A.issues.filter(i => i.level === 'violation');
  const since = v.tl.end - 28 * 1440, recent = all.filter(i => i.at >= since), older = all.filter(i => i.at < since);
  box.append(el('h2', 'Нарушения'));
  box.append(kv('За последние 28 дней', String(recent.length), recent.length ? 'warnrow' : ''), kv('За всю историю карты', String(all.length)));
  const by = {}; for (const i of recent) { const c = Severity.classify(i), k = c ? c.level : '—'; by[k] = (by[k] || 0) + 1; }
  const parts = [...Severity.LEVELS.slice().reverse(), '—'].filter(k => by[k]).map(k => (k === '—' ? 'без класса' : k) + ' ' + by[k]);
  if (parts.length) box.append(kv('По тяжести (28 дней)', parts.join(' · ')));
  for (const i of recent.slice().reverse()) box.append(violationCard(i));
  if (older.length) { const d = el('details'); d.append(el('summary', 'Старше 28 дней (' + older.length + ')')); for (const i of older.slice().reverse()) d.append(violationCard(i)); box.append(d); }
  box.append(el('p', 'Тяжесть — класс нарушения по Annex III Директивы 2006/22/EC (ред. Делегированной директивой 2024/846), а не штраф и не протокол: санкции национальные, строки не суммируются. Проверка по 561/2006 для одиночного водителя, грузовые перевозки. Подписи DDD не проверены. Не юридическое заключение.', 'note'));
}
// ---------- places and vehicles (EF_Places 0x0506, EF_VehiclesUsed 0x0505) ----------
const km = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0') + '\u00a0км';
const natLabel = c => c.alpha ? c.alpha + ' · ' + c.name : 'код 0x' + c.code.toString(16).toUpperCase().padStart(2, '0');
function vehicleCard(x) {
  const c = el('div', undefined, 'panel veh'), head = el('div', undefined, 'sectionhead');
  head.append(el('strong', (x.plate || '—') + (x.nation.alpha ? ' · ' + x.nation.alpha : '')), el('span', x.odoBad ? '?' : km(x.odoEnd - x.odoBegin), 'badge'));
  c.append(head, el('small', dtLocal(x.first) + ' → ' + (sameDay(x.first, x.last) ? '' : dLocal(x.last) + '\u00a0') + tLocal(x.last)));
  c.append(kv('Одометр', km(x.odoBegin) + ' → ' + km(x.odoEnd)));
  if (x.vin) c.append(el('small', 'VIN ' + x.vin));
  return c;
}
function placeRow(x) {
  const r = el('div', undefined, 'place'), head = el('div', undefined, 'sectionhead');
  head.append(el('strong', tLocal(x.t) + ' · ' + natLabel(x.country) + (x.region ? ' · рег. ' + x.region : '')), el('span', 'тип ' + x.type, 'badge'));
  r.append(head, el('small', 'Одометр ' + km(x.odo)));
  const g = x.gnss;
  if (g) {
    if (g.known) r.append(el('small', g.lat.toFixed(5) + ', ' + g.lon.toFixed(5) + (g.t !== null ? ' · ' + dtLocal(g.t) : '') + ' · DOP ' + (g.accuracy / 10).toFixed(1), 'coord'));
    else r.append(el('small', g.bad ? 'координаты записаны некорректно' : 'позиция не определена (0x7FFFFF)', 'coord'));
  }
  return r;
}
function renderPlaces(v) {
  const rec = v.rec || { vehicles: [], places: [] };
  $('placeinfo').textContent = rec.places.length + ' мест, ' + rec.vehicles.length + ' записей о ТС. Одометр и координаты — как записаны на карте.';
  const vl = $('vehlist'), pl = $('placelist'); vl.replaceChildren(); pl.replaceChildren();
  vl.append(el('h2', 'Транспортные средства'));
  if (!rec.vehicles.length) vl.append(el('p', 'В файле нет записей о ТС (EF 0x0505).', 'muted'));
  for (const x of rec.vehicles.slice().reverse().slice(0, 12)) vl.append(vehicleCard(x));
  pl.append(el('h2', 'Места начала и конца рабочего дня'));
  if (!rec.places.length) pl.append(el('p', 'В файле нет записей о местах (EF 0x0506).', 'muted'));
  const list = rec.places.slice().reverse(), part = list.slice(0, shownPlaces);
  let key = null, box = null;
  for (const x of part) {
    const k = dLocal(x.t);
    if (k !== key) { key = k; box = el('div', undefined, 'panel'); box.append(el('h3', k)); pl.append(box); }
    box.append(placeRow(x));
  }
  $('moreplaces').hidden = list.length <= shownPlaces;
  for (const n of v.recNotes || []) pl.append(el('p', 'Часть данных не прочитана: ' + n, 'note'));
  pl.append(el('p', 'Число в бейдже «тип N» — код записи как на карте, без расшифровки: таблица значений (начало/конец, ручной ввод) из Annex 1C Appendix 1 не сверена. Знак координат: + = N/E (в тексте регламента не указано). Страны — по списку JRC ' + Records.NATION_SOURCE.replace(/^.*read /, 'от ') + '. DOP — значение GSA ×10, как в Annex 1C.', 'note'));
}
$('moreplaces').onclick = () => { shownPlaces += 40; renderOverview(); };
function weekTag(r) {
  const a = Shifts.isoWeek(Shifts.weekStart(r.a)).week, b = Shifts.isoWeek(Shifts.weekStart(r.b - 1)).week;
  return a === b ? 'нед. ' + a : 'нед. ' + a + ' → ' + b; // a weekly rest spanning two weeks may be attributed to either, so both are shown
}
// A rest is its own card in the ribbon (weekly ones are highlighted); sh = the shift before it, which carries the daily-rest verdict.
function restCard(r, sh) {
  const weekly = r.kind === 'weekly' || r.kind === 'weeklyReduced';
  const c = el('div', undefined, 'panel restcard' + (weekly ? ' weekly' : '')), head = el('div', undefined, 'sectionhead');
  head.append(el('strong', r.kind === 'weekly' ? 'Недельный отдых' : r.kind === 'weeklyReduced' ? 'Сокращённый недельный отдых' : 'Суточный отдых'), el('span', fmt(r.len), 'badge'));
  c.append(head, el('small', dtLocal(r.a) + ' → ' + (sameDay(r.a, r.b) ? '' : dLocal(r.b) + ' ') + tLocal(r.b) + (r.ongoing ? ' (идёт)' : '') + (weekly ? ' · ' + weekTag(r) : '')));
  const bits = [], st = !weekly && sh ? sh.restStatus : null;
  if (st && st !== 'pending' && restShort[st]) bits.push(restShort[st] + (st === 'reduced' && sh.reducedNo ? ' №' + sh.reducedNo : ''));
  if (r.unknown) bits.push('неизвестно ' + fmt(r.unknown));
  if (r.manual) bits.push('есть ручной ввод');
  if (r.compensation) bits.push('компенсировать ' + fmt(r.compensation));
  if (bits.length) c.append(el('p', bits.join(' · '), 'restline' + (st === 'short' ? ' error' : '')));
  return c;
}
function shiftCard(sh) {
  const c = el('div', undefined, 'panel shift');
  const head = el('div', undefined, 'sectionhead');
  head.append(el('strong', dLocal(sh.start) + ' · ' + tLocal(sh.start) + ' → ' + (sameDay(sh.start, sh.end) ? '' : dLocal(sh.end) + ' ') + tLocal(sh.end) + (sh.open ? ' (идёт)' : '')), el('span', fmt(sh.span), 'badge'));
  c.append(head);
  const bar = el('div', undefined, 'timeline');
  for (const s of sh.segs) { const x = el('div', undefined, 'segment ' + s.t + (s.manual ? ' manual' : '')); x.style.width = ((s.b - s.a) / Math.max(1, sh.span) * 100) + '%'; bar.append(x); }
  c.append(bar);
  const brk = sh.rest;
  c.append(el('small', `Вождение ${fmt(sh.drive)} · работа ${fmt(sh.work)} · готовность ${fmt(sh.availability)} · перерывы ${fmt(brk)}` + (sh.extended ? ' · продление 10 ч' : '') + (sh.manual ? ' · ручной ввод ' + fmt(sh.manual) : '')));
  for (const i of sh.issues) c.append(issueRow(i));
  const det = el('details'), sum = el('summary', 'Записи (' + sh.segs.length + ')'); det.append(sum);
  det.addEventListener('toggle', () => {
    if (!det.open || det.childElementCount > 1) return;
    for (const s of sh.segs) det.append(row(s.t, names[s.t] + (s.manual ? ' · ручной ввод' : '') + (s.open ? ' · текущая' : ''), (sameDay(sh.start, s.a) ? '' : dLocal(s.a) + ' ') + tLocal(s.a) + ' – ' + tLocal(s.b), fmt(s.b - s.a)));
  });
  c.append(det);
  return c;
}
function renderShifts(v) {
  renderNow(v); renderIssues(v);
  const list = $('shiftlist'); list.replaceChildren();
  const sh = v.A.shifts.slice().reverse();
  if (!sh.length) list.append(el('p', 'Смен не найдено.', 'muted'));
  for (const s of sh.slice(0, shown)) {
    const g = el('div', undefined, 'group');
    if (s.restAfter) g.append(restCard(s.restAfter, s)); // newest first: the rest after a shift is drawn above it
    g.append(shiftCard(s)); list.append(g);
  }
  const lead = v.A.rests[0];
  if (lead && !lead.before && sh.length <= shown) list.append(restCard(lead, null)); // the data begins with a rest
  $('moreshifts').hidden = sh.length <= shown;
  $('shiftinfo').textContent = `${v.generation} · смен: ${v.A.shifts.length}` + (v.files > 1 ? ` · склеено выкачек: ${v.files}` : '') + (v.demo ? ' · учебный пример' : ' · подпись не проверена');
}
$('moreshifts').onclick = () => { shown += 14; renderOverview(); };

// ---------- weeks (UTC Mon-Sun, as the rules count them) ----------
function weekCard(v, w) {
  const R = Shifts.R, iso = Shifts.isoWeek(w.start);
  const viol = v.A.issues.filter(i => i.level === 'violation' && Shifts.weekStart(i.at) === w.start);
  const c = el('div', undefined, 'panel week' + (viol.length ? ' bad' : '')), head = el('div', undefined, 'sectionhead');
  head.append(el('strong', 'Неделя ' + iso.week + ' · ' + dUTC(w.start) + ' – ' + dUTC(w.start + 6 * 1440)), el('span', fmt(w.drive) + ' / 56:00', 'badge' + (w.drive > R.driveWeek ? ' bad' : '')));
  c.append(head);
  const rows = Shifts.daySums(v.tl, w.start, 7), g = el('div', undefined, 'wk'), tot = { drive: 0, work: 0, availability: 0, unknown: 0 }, F = Object.keys(tot);
  const hd = (cls, txt) => { const x = el('span', undefined, 'h'); if (cls) x.append(el('i', undefined, 'dot ' + cls)); x.append(document.createTextNode(txt)); return x; };
  g.append(hd('', ''), hd('drive', 'Вожд'), hd('work', 'Раб'), hd('availability', 'Гот'), hd('unknown', 'Неизв'));
  for (const d of rows) {
    const lab = el('span', dUTC(d.start).slice(0, 5)); lab.title = dUTC(d.start); g.append(lab);
    for (const f of F) { tot[f] += d[f]; g.append(d[f] ? el('span', fmt(d[f])) : el('span', d.covered ? '–' : '·', 'z')); }
  }
  g.append(el('span', 'Σ', 'tot'));
  for (const f of F) g.append(el('span', tot[f] ? fmt(tot[f]) : '–', 'tot' + (f === 'drive' && tot.drive > R.driveWeek ? ' bad' : '')));
  c.append(g);
  const cov = rows.filter(d => d.covered > 0).length, meta = [];
  if (w.fortnight !== null) meta.push('вождение за 2 недели ' + fmt(w.fortnight) + ' / 90:00');
  if (cov < 7) meta.push('данные есть за ' + cov + ' из 7 суток');
  if (meta.length) c.append(el('small', meta.join(' · ').replace(/^./, ch => ch.toUpperCase()), 'restline'));
  for (const i of w.issues) c.append(issueRow(i));
  const inShifts = viol.length - w.issues.filter(i => i.level === 'violation').length;
  if (inShifts > 0) c.append(el('div', '⚠ Нарушений в сменах этой недели: ' + inShifts + ' (подробно во вкладке «Смены»)', 'issue violation'));
  return c;
}
function renderWeeks(v) {
  const list = $('weeklist'); list.replaceChildren();
  const ws = v.A.weeks.slice().reverse();
  if (!ws.length) list.append(el('p', 'Недель не найдено.', 'muted'));
  for (const w of ws.slice(0, shownWeeks)) list.append(weekCard(v, w));
  if (ws.length) list.append(el('p', 'Сутки UTC, как в тахографе. Вождение 9/10 ч и паузы проверяются по сменам, а не по суткам, поэтому красным отмечены только недельные суммы и нарушения. «–» значит ноль, «·» значит данных нет.', 'note'));
  $('moreweeks').hidden = ws.length <= shownWeeks;
  $('weekinfo').textContent = `${v.generation} · недель: ${v.A.weeks.length}` + (v.demo ? ' · учебный пример' : ' · подпись не проверена');
}
$('moreweeks').onclick = () => { shownWeeks += 8; renderOverview(); };

// ---------- local calendar days ----------
function renderDay() {
  const v = currentView(); if (!v || !v.local.length) return;
  day = Math.max(0, Math.min(day, v.local.length - 1));
  const d = v.local[day];
  $('daydate').textContent = d.date; $('datejump').value = d.date;
  $('datejump').min = v.local[0].date; $('datejump').max = v.local[v.local.length - 1].date;
  $('dayinfo').textContent = `${v.generation} · ${day + 1}/${v.local.length} · ${v.demo ? 'учебный пример' : 'подпись не проверена'}`;
  $('prev').disabled = day === 0; $('next').disabled = day === v.local.length - 1;
  const t = Shifts.sums(d.intervals);
  $('summary').replaceChildren();
  for (const mode of ['drive', 'work', 'availability', 'rest']) {
    const c = el('div', undefined, 'metric'), l = el('div', undefined, 'muted');
    l.append(el('span', undefined, 'dot ' + mode), document.createTextNode(names[mode])); c.append(l, el('div', fmt(t[mode]), 'value')); $('summary').append(c);
  }
  $('timeline').replaceChildren(); $('events').replaceChildren();
  for (const a of d.intervals) {
    const s = el('div', undefined, 'segment ' + a.t + (a.manual ? ' manual' : '')); s.style.width = ((a.b - a.a) / d.len * 100) + '%';
    s.title = `${clock(a.a)}–${clock(a.b)} ${names[a.t]}`; $('timeline').append(s);
    $('events').append(row(a.t, names[a.t] + (a.manual ? ' · ручной ввод' : '') + (a.open ? ' · текущая на момент выкачки' : ''), `${clock(a.a)} – ${clock(a.b)}`, fmt(a.b - a.a)));
  }
  $('coverage').textContent = `Неизвестно: ${fmt(t.unknown)}. Работа + вождение: ${fmt(t.work + t.drive)}.` + (t.future ? ` После выкачки: ${fmt(t.future)}.` : '') +
    (d.len !== 1440 ? ` В этих сутках ${fmt(d.len)} (перевод часов).` : '') + ' Это календарные сутки, не смена: смены — во вкладке «Смены».';
}
$('datejump').onchange = () => {
  const v = currentView(); if (!v) return;
  const i = v.local.findIndex(x => x.date === $('datejump').value);
  if (i >= 0) { day = i; renderDay(); } else { alert('На выбранную дату нет записи.'); $('datejump').value = v.local[day].date; }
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
  $('importstatus').textContent = 'Чтение файла…';
  try {
    if (bytes.length > 1048576 || bytes.length === 0) throw new Error('Лимит 1 МиБ, файл не должен быть пустым');
    const hash = await sha256(bytes);
    const old = state.files.find(x => x.hash === hash);
    if (old) { $('importstatus').textContent = 'Файл уже существует'; showFile(old); return; }
    const p = Tacho.parseDDD(bytes);
    let dl = Number.isFinite(downloadedAt) && downloadedAt > 0 ? downloadedAt : null, src = dl ? 'ble' : null;
    if (!dl) { dl = timeFromName(name); src = dl ? 'name' : null; }
    const f = { hash, name, size: bytes.length, raw: b64(bytes), generation: p.generation, card: p.card || null, downloadedAt: dl, dlSource: src, importedAt: Date.now(),
      first: p.days[0].date, last: p.days[p.days.length - 1].date, dayCount: p.days.length };
    parsedCache.set(hash, p);
    if (!save({ ...state, files: [...state.files, f] })) throw new Error('Импорт не сохранён (память заполнена? удали старые файлы)');
    $('importstatus').textContent = `Готово: ${p.days.length} суток, ${p.generation}`;
    renderFiles(); showFile(f);
  } catch (e) { $('importstatus').textContent = 'Ошибка: ' + e.message; }
}
$('picker').onchange = async function () {
  const file = this.files && this.files[0]; if (!file) return; this.value = '';
  if (file.size > 1048576 || file.size === 0) { $('importstatus').textContent = 'Ошибка: Лимит 1 МиБ, файл не должен быть пустым'; return; }
  await importBytes(new Uint8Array(await file.arrayBuffer()), file.name, null);
};
// Bridge for cards downloaded over Bluetooth by the native layer (name and base64 are sanitized there; at = ms).
window.tacholabImport = function (name, data, at) {
  try {
    const u = unb64(String(data));
    const g = document.querySelector('[data-go="files"]'); if (g) g.click();
    return importBytes(u, String(name).replace(/[^\w.\-]/g, '_'), Number(at));
  } catch (e) { $('importstatus').textContent = 'Ошибка: ' + e.message; }
};

// ---------- files ----------
function cardLabel(card) { return card ? 'карта …' + card.split(':')[1].slice(-4) : 'карта не определена'; }
function covered(f) { // every date of f is also in a newer download of the same card
  if (!f.card || !f.first) return null;
  return state.files.find(x => x !== f && x.card === f.card && (x.downloadedAt || x.importedAt || 0) > (f.downloadedAt || f.importedAt || 0) && x.first <= f.first && x.last >= f.last) || null;
}
function renderFiles() {
  const list = $('filelist'); list.replaceChildren();
  if (storageError) list.append(el('p', storageError, 'error'));
  if (!state.files.length) list.append(el('p', 'Пока нет файлов', 'muted'));
  for (const f of state.files.slice().reverse()) {
    const r = el('div', undefined, 'filemeta');
    r.append(el('h2', f.name));
    r.append(el('small', `${f.generation || ''} · ${cardLabel(f.card)} · ${f.dayCount || '?'} суток` + (f.first ? ` (${f.first} … ${f.last})` : '') + ` · ${f.size} байт`));
    r.append(el('p', f.downloadedAt ? 'Выкачано: ' + dtLocal(Math.floor(f.downloadedAt / 60000)) + (f.dlSource === 'ble' ? ' (Bluetooth)' : ' (по имени файла)') : 'Время выкачки неизвестно', 'muted'));
    const c = covered(f); if (c) r.append(el('p', 'Все дни есть в более новой выкачке «' + c.name + '». Этот файл можно удалить.', 'note'));
    r.append(el('p', 'SHA-256: ' + f.hash, 'muted'));
    const buttons = el('div', undefined, 'filebuttons'), open = el('button', 'Открыть'), del = el('button', 'Удалить');
    open.onclick = () => showFile(f);
    del.onclick = () => {
      if (confirm('Удалить файл и его записи?') && save({ ...state, files: state.files.filter(x => x.hash !== f.hash) })) {
        parsedCache.delete(f.hash);
        if (active && active.hash === f.hash) { active = null; const last = state.files[state.files.length - 1]; if (last) { active = withDays(last); } renderOverview(); }
        renderFiles();
      }
    };
    buttons.append(open, del); r.append(buttons); list.append(r, el('hr'));
  }
  let used = 0; try { used = (localStorage.getItem(key) || '').length; } catch (e) { /* ignore */ }
  list.append(el('small', 'Занято в хранилище: ~' + Math.round(used / 1024) + ' тыс. символов из ~5 млн (лимит WebView). Одна выкачка ≈ 165 тыс.'));
}

// ---------- manual break calculator ----------
function renderCalc() {
  const c = Tacho.breakCounter(state.calc);
  $('remaining').textContent = c.remaining === null ? '?' : fmt(c.remaining);
  $('driveprogress').value = Math.min(270, c.drive);
  $('calcstatus').textContent = (c.exceeded ? 'В истории был выход за 4:30. ' : '') + (c.unknown ? 'Неполные данные: остаток неизвестен.' : c.first ? 'Первая часть перерыва зачтена; следующая не менее 30 мин.' : 'Накоплено вождения: ' + fmt(c.drive));
  $('calclist').replaceChildren();
  if (!state.calc.length) $('calclist').append(el('p', 'Нет записей', 'muted'));
  state.calc.forEach((x, i) => {
    const r = row(x.t, names[x.t], `Запись ${i + 1}`, fmt(x.m)), b = el('button', '×');
    b.setAttribute('aria-label', 'Удалить запись');
    b.onclick = () => { if (save({ ...state, calc: state.calc.filter((_, j) => i !== j) })) renderCalc(); };
    r.append(b); $('calclist').append(r);
  });
}
document.querySelectorAll('[data-min]').forEach(x => x.onclick = () => { $('minutes').value = x.dataset.min; });
$('add').onclick = () => {
  const m = Number($('minutes').value), t = $('activity').value; $('calcerror').textContent = '';
  try { const calc = [...state.calc, { t, m }]; if (calc.length > 2000) throw new Error('Лимит 2000 записей'); Tacho.breakCounter(calc); if (save({ ...state, calc })) renderCalc(); }
  catch (e) { $('calcerror').textContent = e.message; }
};
$('clearcalc').onclick = () => { if (confirm('Сбросить историю ручного расчёта?') && save({ ...state, calc: [] })) renderCalc(); };
$('clearall').onclick = () => {
  if (confirm('Удалить все файлы, журнал, финансовые данные и ручные записи?') && save({ files: [], calc: [] })) {
    active = null; parsedCache.clear(); renderOverview(); renderFiles(); renderCalc();
    if (typeof resetAudit === 'function') resetAudit();
    $('settingstatus').textContent = 'Локальные данные удалены.';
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
if (state.files.length) { const last = state.files[state.files.length - 1]; active = withDays(last); if (active) day = (currentView() || { local: [1] }).local.length - 1; }
renderOverview(); renderCalc(); renderFiles();
$('ble').onclick = () => { location.href = 'tacholab://bluetooth'; };
