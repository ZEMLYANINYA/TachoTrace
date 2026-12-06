'use strict';
/* TachoLab UI core (0.5). Storage keeps only the raw DDD (base64) + small metadata; files are re-parsed on start.
   Activity is shown per SHIFT (between daily/weekly rests) and per LOCAL calendar day. All rules work in UTC. */
const $ = id => document.getElementById(id);
const names = { drive: 'Вождение', work: 'Работа', availability: 'Готовность', rest: 'Отдых', unknown: 'Неизвестно', future: 'После выкачки' };
const key = 'tacholab-v1';
let state = { files: [], calc: [] }, active = null, day = 0, storageError = '', view = null, viewMode = 'shifts', shown = 14;
const parsedCache = new Map();

function el(tag, txt, cls) { const x = document.createElement(tag); if (txt !== undefined) x.textContent = txt; if (cls) x.className = cls; return x; }
function fmt(m) { return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; }
function clock(m) { return fmt(m).padStart(5, '0'); }
// local time of an epoch minute
const WD = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const p2 = n => String(n).padStart(2, '0');
function tLocal(m) { const d = new Date(m * 60000); return p2(d.getHours()) + ':' + p2(d.getMinutes()); }
function dLocal(m) { const d = new Date(m * 60000); return WD[d.getDay()] + ' ' + p2(d.getDate()) + '.' + p2(d.getMonth() + 1); }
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
    .map(({ x, order }) => { const p = parsed(x); return p ? { days: p.days, downloadedAt: x.downloadedAt || null, dlSource: x.dlSource || null, order, name: x.name } : null; })
    .filter(Boolean);
  const M = Shifts.mergeFiles(group);
  const tl = Shifts.timeline(M.days, M.downloadedAt);
  // day view lists only local days that have at least one known minute (the card skips days without activity)
  const local = Shifts.localDays(tl).filter(d => d.intervals.some(x => x.t !== 'unknown' && x.t !== 'future'));
  return { file: f, files: group.length, days: M.days, tl, A: Shifts.analyze(tl), local, generation: own.generation, dl: M.downloadedAt, dlSource: M.dlSource };
}

// ---------- navigation ----------
const MORE_SCREENS = ['more', 'plan', 'finance', 'settings']; // reachable through the «Ещё» tab
function go(id) {
  document.querySelectorAll('.screen').forEach(x => x.hidden = x.id !== id);
  document.querySelectorAll('nav button').forEach(x => x.classList.toggle('active', x.dataset.go === id || (x.dataset.go === 'more' && MORE_SCREENS.includes(id))));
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
  $('tzinfo').textContent = 'Время местное: ' + tzLabel() + '. Расчёты по правилам идут в UTC, как в тахографе.';
  if (viewMode === 'shifts') renderShifts(v); else renderDay();
}

// ---------- shifts ----------
const restKind = { weekly: 'недельный', weeklyReduced: 'сокращённый недельный', daily: 'суточный', dailyShort: 'суточный' };
const restStatusText = { regular: 'обычный (≥ 11 ч в окне 24 ч)', split: 'разделённый 3 + 9 ч', reduced: 'сокращённый (9–11 ч в окне 24 ч)', short: 'не уложился в 24 ч', pending: 'идёт', open: '' };
function kv(label, value, cls) { const r = el('div', undefined, 'event' + (cls ? ' ' + cls : '')); r.append(el('div', label), el('strong', value)); return r; }
function dlText(v) {
  if (!v.dl) return 'время выкачки неизвестно';
  return 'на момент выкачки ' + dtLocal(Math.floor(v.dl / 60000)) + (v.dlSource === 'ble' ? ' (Bluetooth)' : v.dlSource === 'name' ? ' (по имени файла)' : '');
}
function renderNow(v) {
  const box = $('nowcard'); box.replaceChildren();
  const s = v.A.state;
  box.append(el('h2', 'Сейчас'), el('small', dlText(v)));
  if (!s || !s.known) {
    box.append(el('p', 'Время выкачки неизвестно, поэтому последняя активность обрезана и остатки не считаются. Выкачай карту по Bluetooth или импортируй файл, сохранённый TachoLab (в имени есть время).', 'note'));
    return;
  }
  if (s.mode === 'rest') {
    box.append(kv('Отдых идёт', 'с ' + tLocal(s.restStart) + ' · ' + fmt(s.restSoFar)));
    if (s.canStartReduced) box.append(kv('9 ч (сокращённый, осталось ' + s.reducedLeft + ')', 'с ' + dtLocal(s.canStartReduced)));
    box.append(kv('11 ч (обычный)', 'с ' + dtLocal(s.canStartRegular)), kv('24 ч (сокращённый недельный)', dtLocal(s.weeklyAt)), kv('45 ч (недельный)', dtLocal(s.weeklyFullAt)));
  } else if (s.mode === 'shift' || s.mode === 'break') {
    box.append(kv('Смена идёт', 'с ' + dtLocal(s.shiftStart)));
    if (s.mode === 'break') box.append(kv('Сейчас перерыв', fmt(s.breakSoFar)));
    box.append(kv('Вождение в смене', fmt(s.shiftDrive)));
    box.append(kv('Можно ещё ехать (9 ч)', fmt(s.shiftLeftNoExt)));
    if (s.extAvailable) box.append(kv('С продлением до 10 ч', fmt(s.shiftLeft) + ' (продлений на неделе: ' + s.extLeft + ')'));
    box.append(kv('До паузы (4:30)', s.contLeft === null ? 'неизвестно' : fmt(s.contLeft), s.contLeft !== null && s.contLeft < 30 ? 'warnrow' : ''));
    if (s.firstPartTaken) box.append(el('small', 'Первая часть перерыва (15 мин) уже была: дальше достаточно 30 мин.'));
    box.append(kv('Начать отдых 11 ч до', dtLocal(s.restBy)));
    if (s.restBySplit) box.append(kv('Или 9 ч (вторая часть 3 + 9) до', dtLocal(s.restBySplit)));
    else if (s.restByReduced) box.append(kv('Или 9 ч (сокращённый, осталось ' + s.reducedLeft + ') до', dtLocal(s.restByReduced)));
  } else box.append(el('p', 'Открытой смены нет.', 'muted'));
  box.append(kv('Вождение на неделе', fmt(s.weekDrive) + ' · осталось ' + fmt(s.weekLeft)));
  if (s.fortnightLeft !== null) box.append(kv('Осталось за 2 недели (90 ч)', fmt(s.fortnightLeft)));
  if (s.weeklyDeadline) box.append(kv('Недельный отдых начать до', dtLocal(s.weeklyDeadline)));
}
function issueRow(i) { const r = el('div', undefined, 'issue ' + i.level); r.append(el('span', i.level === 'violation' ? '⚠ ' : i.level === 'warn' ? '• ' : 'ℹ '), document.createTextNode(i.text)); return r; }
function renderIssues(v) {
  const box = $('issuecard'); box.replaceChildren();
  const all = v.A.issues.filter(i => i.level === 'violation');
  const since = v.tl.end - 28 * 1440, recent = all.filter(i => i.at >= since);
  box.append(el('h2', 'Нарушения'));
  box.append(kv('За последние 28 дней', String(recent.length), recent.length ? 'warnrow' : ''), kv('За всю историю карты', String(all.length)));
  for (const i of recent.slice().reverse()) { const r = issueRow(i); r.append(el('small', dtLocal(i.at))); box.append(r); }
  box.append(el('p', 'Проверка по 561/2006 для одиночного водителя, грузовые перевозки. Подписи DDD не проверены. Не юридическое заключение.', 'note'));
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
  if (sh.restAfter) {
    const r = sh.restAfter;
    c.append(el('p', 'Отдых после: ' + fmt(r.len) + (r.ongoing ? ' (идёт)' : '') + ' · ' + restKind[r.kind] + (sh.restStatus && (r.kind === 'daily' || r.kind === 'dailyShort') ? ', ' + restStatusText[sh.restStatus] + (sh.reducedNo ? ' №' + sh.reducedNo : '') : '') + (r.unknown ? ' · неизвестно ' + fmt(r.unknown) : '') + (r.compensation ? ' · компенсировать ' + fmt(r.compensation) : ''), 'restline'));
  }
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
  for (const s of sh.slice(0, shown)) list.append(shiftCard(s));
  $('moreshifts').hidden = sh.length <= shown;
  $('shiftinfo').textContent = `${v.generation} · смен: ${v.A.shifts.length}` + (v.files > 1 ? ` · склеено выкачек: ${v.files}` : '') + (v.demo ? ' · учебный пример' : ' · подпись не проверена');
}
$('moreshifts').onclick = () => { shown += 14; renderOverview(); };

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
