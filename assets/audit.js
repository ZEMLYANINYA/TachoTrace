'use strict';
/* Journal, planner, finance and legal checks (UI layer over legal.js). Strings come from the dictionaries;
   messages thrown by the calculation core are translated with I18n.core(). Results can be re-rendered when the language
   changes: see rerunResults() (a result is re-run only if the inputs that produced it are unchanged, otherwise it is cleared). */
const auditKey = 'tacholab-audit-v3';
let audit = { rows: [], fields: {} }, editing = null;
try {
  const x = JSON.parse(localStorage.getItem(auditKey) || 'null');
  if (x && Array.isArray(x.rows) && x.fields && typeof x.fields === 'object') audit = x;
} catch (e) { UI.say('jmsg', () => T('audit.readFail', { msg: e.message })); }

const dt = t => I18n.dateTime(t);
const money = (n, c = 'PLN') => I18n.money(n, c);
const duration = n => (n === null || n === undefined ? T('common.unknown') : fmt(n));
const val = id => $(id).value;
const read = (prefix, keys) => Object.fromEntries(keys.split(' ').map(k => [k, $(prefix + k).type === 'checkbox' ? $(prefix + k).checked : val(prefix + k)]));
function storeAudit(next) {
  try { localStorage.setItem(auditKey, JSON.stringify(next)); audit = next; return true; }
  catch (e) { UI.alert(T('audit.saveFail', { msg: e.message })); return false; }
}
// result blocks: [label, value] rows or plain text lines
function put(id, items) {
  const root = $(id); root.replaceChildren();
  for (const item of items) {
    if (typeof item === 'string') { root.append(el('p', item)); continue; }
    const r = el('div', undefined, 'event'); r.append(el('div', item[0]), el('strong', item[1])); root.append(r);
  }
}
const lastRuns = {};
const fields = [...document.querySelectorAll('#journal input,#plan input,#finance input,#finance select,#finance textarea')];
// a result is tied to the inputs of its own screen: signature = those input values + the open card
const signature = id => {
  const scr = $(id).closest('.screen').id;
  return fields.filter(f => f.closest('.screen').id === scr).map(f => (f.type === 'checkbox' ? f.checked : f.value)).join('|') + '#' + (typeof active !== 'undefined' && active ? active.hash : '');
};
function show_(id, fn) {
  try { fn(); }
  catch (e) { put(id, [T('common.error', { msg: I18n.core(e.message) })]); $(id).firstChild.className = 'error'; }
}
// pure calculation: can be re-rendered in another language
function run(id, fn) { lastRuns[id] = { fn, sig: signature(id) }; show_(id, fn); }
// action with side effects (save, transfer): never re-executed, its message is dropped on a language change
function runOnce(id, fn) { delete lastRuns[id]; show_(id, fn); }
function rerunResults() {
  renderSources();
  for (const id of Object.keys(lastRuns)) {
    const r = lastRuns[id];
    if (r.sig === signature(id)) show_(id, r.fn);
    else { $(id).replaceChildren(); delete lastRuns[id]; } // inputs changed after the run: the old result must not be recalculated silently
  }
  for (const id of ['jmsg', 'fout']) if (!lastRuns[id]) $(id).replaceChildren();
  $('jadd').textContent = editing ? T('journal.saveChanges') : T('journal.btn1');
  if (editing) $('jmsg').textContent = T('journal.editing');
}
const pad = n => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const localNow = () => { const d = new Date(); return today() + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()); };

for (const f of fields) {
  if (Object.prototype.hasOwnProperty.call(audit.fields, f.id)) { if (f.type === 'checkbox') f.checked = audit.fields[f.id] === true; else f.value = audit.fields[f.id]; }
  f.addEventListener('change', () => storeAudit({ ...audit, fields: { ...audit.fields, [f.id]: f.type === 'checkbox' ? f.checked : f.value } }));
}
function defaults() {
  for (const id of ['jfrom', 'dfrom']) if (!val(id)) $(id).value = today().slice(0, 7) + '-01';
  for (const id of ['jto', 'dto']) if (!val(id)) $(id).value = today();
  if (!val('jstart')) $('jstart').value = today() + 'T06:00';
  if (!val('jend')) $('jend').value = localNow();
  if (!val('pstart')) $('pstart').value = today() + 'T06:00';
  if (!val('pnow')) $('pnow').value = localNow();
}
defaults();

function periodRows() {
  const a = val('jfrom'), b = val('jto');
  if (!a || !b || a > b) throw Error(T('journal.needPeriod'));
  return Legal.journal(audit.rows).filter(x => x.start.slice(0, 10) >= a && x.start.slice(0, 10) <= b);
}
function journalSummary() {
  const rows = periodRows(), known = rows.filter(r => r.paid !== null), mins = known.reduce((a, r) => a + r.paid, 0);
  return { rows, known, mins };
}
function renderJournal() {
  run('jtot', () => {
    const { rows, known, mins } = journalSummary(), s = k => rows.reduce((a, r) => a + (r[k] ?? 0), 0), unknown = k => rows.filter(r => r[k] === null).length;
    put('jtot', [
      [T('journal.shifts'), String(rows.length)],
      [T('journal.totalSpan'), duration(s('span'))],
      [T('journal.driveKnown'), T('journal.withGaps', { dur: duration(s('drive')), n: unknown('drive') })],
      [T('journal.workKnown'), T('journal.withGaps', { dur: duration(s('work')), n: unknown('work') })],
      [T('journal.fullWork'), duration(mins)],
      T('journal.coverage', { known: known.length, rows: rows.length })]);
    const list = $('jlist'); list.replaceChildren();
    for (const r of rows.slice().reverse()) {
      const node = el('div', undefined, 'journal-entry');
      node.append(el('strong', r.start.replace('T', ' ') + ' → ' + r.end.replace('T', ' ')),
        el('p', T('journal.entry1', { span: duration(r.span), paid: duration(r.paid) })),
        el('p', T('journal.entry2', { drive: duration(r.drive), work: duration(r.work) })),
        el('p', T('journal.entry3', { x: duration(r.restBefore) })));
      const edit = el('button', T('common.edit')), del = el('button', T('common.delete'));
      edit.onclick = () => {
        editing = r.id;
        for (const k of ['start', 'end', 'drive', 'work', 'other']) $('j' + k).value = r[k] ?? '';
        $('jadd').textContent = T('journal.saveChanges'); $('jmsg').textContent = T('journal.editing'); window.scrollTo(0, 0);
      };
      del.onclick = async () => {
        if ((await UI.confirm(T('journal.confirmDelete'), T('common.delete'))) && storeAudit({ ...audit, rows: audit.rows.filter(x => x.id !== r.id) })) {
          if (editing === r.id) { editing = null; $('jadd').textContent = T('journal.btn1'); }
          renderJournal();
        }
      };
      node.append(edit, del); list.append(node);
    }
  });
}
$('jadd').onclick = () => runOnce('jmsg', () => {
  const x = { ...read('j', 'start end drive work other'), id: editing || Date.now().toString(36) + Math.random().toString(36).slice(2, 8) };
  const list = audit.rows.filter(y => y.id !== x.id);
  if (list.length >= 1000) throw Error(T('journal.limit'));
  list.push(x); Legal.journal(list);
  if (storeAudit({ ...audit, rows: list })) { editing = null; $('jadd').textContent = T('journal.btn1'); put('jmsg', [T('journal.saved')]); renderJournal(); }
});
$('jrefresh').onclick = renderJournal;
$('dcalc').onclick = () => run('dout', () => {
  if (!active || active.demo) throw Error(T('ddd.needFile'));
  const t = Legal.sumDDD(active.days, val('dfrom'), val('dto'), Tacho);
  put('dout', [active.name, [T('ddd.days'), String(t.days)], [T('ddd.missing'), String(t.missing)], [T('ddd.unknown'), duration(t.unknown)], [T('act.drive'), duration(t.drive)], [T('act.otherWork'), duration(t.work)], [T('act.availability'), duration(t.availability)], [T('act.rest'), duration(t.rest)], [T('ddd.driveWork'), duration(t.drive + t.work)], T('ddd.note')]);
});
$('rcalc').onclick = () => run('rout', () => {
  const r = Legal.weeklyRest(read('r', 'end start minutes'));
  put('rout', [[T('wr.deadline'), dt(r.deadline)], [T('wr.kind'), I18n.core(r.kind)], [T('wr.comp'), r.comp === null ? T('wr.compNone') : duration(r.comp)], r.late ? T('wr.late') : T('wr.inTime'), T('wr.note')]);
});
$('pcalc').onclick = () => run('pout', () => {
  const r = Legal.planner(read('p', 'start now slot close drive since week prev extensions reductions doneWork workWeek night extended reduced weeklyDeadline route service parking extra'));
  put('pout', [[T('pl.arrival'), dt(r.arrival)], [T('pl.finish'), dt(r.finish)], [T('pl.deadline'), dt(r.deadline)], [T('pl.reserve'), duration(r.reserve)], [T('pl.remaining'), duration(r.remaining)], [T('pl.breaks'), duration(r.breaks)], [T('pl.projWork'), duration(r.projectedWork)],
    r.warnings.length ? T('pl.risks', { list: r.warnings.map(w => I18n.core(w)).join('; ') }) : T('pl.noConflict')]);
});
$('ccalc').onclick = () => run('cout', () => {
  const r = Legal.docs(read('c', 'loading delivery doc app refA refB'));
  put('cout', r.length ? r.map(m => I18n.core(m)) : [T('doc.none')]);
});
$('fjournal').onclick = () => runOnce('fout', () => {
  const s = journalSummary();
  if (!s.rows.length || s.known.length !== s.rows.length) throw Error(T('fin.needFull'));
  $('fhours').value = (s.mins / 60).toFixed(2);
  storeAudit({ ...audit, fields: { ...audit.fields, fhours: val('fhours') } });
  put('fout', [T('fin.moved', { dur: duration(s.mins), n: s.rows.length })]);
});
$('fcalc').onclick = () => run('fout', () => {
  const r = Legal.payroll(read('f', 'days rate hours paid comparable base nominal otBase ot50 ot100 night otCredit nightCredit'));
  const min = Legal.minimum({ enabled: $('fmincheck').checked, eligible: val('fmineligible') });
  put('fout', [[T('fin.expected'), money(r.expected)], [T('fin.hourly'), r.hourlyEffective === null ? T('fin.noHours') : money(r.hourlyEffective)], [T('fin.diff'), r.diff === null ? T('fin.baseUnconfirmed') : money(r.diff)],
    [T('fin.overtime'), money(r.overtime)], [T('fin.night'), money(r.nightPay)], [T('fin.otGap'), money(r.otGap)], [T('fin.nightGap'), money(r.nightGap)],
    ...(min ? [[T('fin.min'), money(min.minimum)], [T('fin.minGap'), money(min.gap)]] : []), T('fin.note')]);
});
// ---- pay from DDD: shifts + places/border crossings of the open card (pay.js) ----
let lastPay = null;
const ymd = m => { const d = new Date(m * 60000); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
const dayStart = s => { const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(s); return m ? new Date(+m[1], +m[2] - 1, +m[3]).getTime() / 60000 : NaN; };
const hrs = x => I18n.num(x, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' ' + T('fin.dd.h');
const hm = m => { const d = new Date(m * 60000); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
const ctry = c => (c.iso || (c.code === null ? T('fin.dd.unk') : '0x' + Number(c.code).toString(16).toUpperCase().padStart(2, '0')));
function payFromDDD() {
  const v = typeof currentView === 'function' ? currentView() : null;
  if (!v || v.demo) throw Error(T('fin.dd.noCard'));
  const from = val('ddfrom') ? dayStart(val('ddfrom')) : -Infinity, toDay = val('ddto') ? dayStart(val('ddto')) : NaN;
  const to = Number.isFinite(toDay) ? toDay + 1439 : Infinity;
  if (from > to) throw Error(T('fin.dd.badPeriod'));
  const own = Pay.parseRates(val('ddrates'));
  const r = Pay.compute({ shifts: v.A.shifts, geo: v.geo, from, to, opts: {
    year: val('ddyear'), rate: val('frate'), baseHourly: val('ddhourly'), baseSalary: val('ddbase'), flatAvail: val('ddflata'), flatNight: val('ddflatn'), flatOver: val('ddflato'), availPct: val('ddavail'), nightFrom: val('ddnfrom'), nightTo: val('ddnto'),
    nominal: val('ddnominal'), dietaBy: val('dddieta'), fx: val('ddfx'), source: val('ddsrc'), fraction: val('ddfrac'), rates: own.rates, paid: val('fpaid') === '' ? null : val('fpaid') } });
  if (!r.shifts.length) throw Error(T('fin.dd.none'));
  lastPay = r;
  const t = r.totals, o = r.opts, same = $('fcomparable').checked;
  const items = [[T('fin.dd.shifts'), String(t.days)], [T('fin.dd.work'), hrs(t.workH)], [T('fin.dd.avail'), hrs(t.availH)],
    [T('fin.dd.night'), hrs(t.nightH)], [T('fin.dd.unknown'), hrs(t.unknownH)], [T('fin.dd.hourly'), money(r.hourly)],
    [T('fin.dd.stat'), money(r.statutory.total)], [T('fin.dd.pWork'), money(r.statutory.parts.work)], [T('fin.dd.pAvail'), money(r.statutory.parts.avail)],
    [T('fin.dd.pOt'), money(r.statutory.parts.overtime)], [T('fin.dd.pNight'), money(r.statutory.parts.night)]];
  if (o.rate > 0) {
    items.push([T('fin.dd.dnevka', { days: r.dnevka.days, rate: money(o.rate) }), money(r.dnevka.total)]);
    if (r.dnevka.effectiveHourly !== null) items.push([T('fin.dd.eff'), money(r.dnevka.effectiveHourly)]);
    items.push([T('fin.dd.gap'), money(r.dnevka.gap)]);
  }
  if (r.paid) { if (same) { if (o.rate > 0) items.push([T('fin.dd.paidD'), money(r.paid.vsDnevka)]); items.push([T('fin.dd.paidS'), money(r.paid.vsStatutory)]); } else items.push(T('fin.dd.paidNo')); }
  if (r.flats) {
    const fc = r.flats.comp, row = (key, label) => { const c = fc[key]; if (c) items.push([label, T('fin.dd.flVal', { owed: money(c.owed), flat: money(c.paid), short: money(c.short) })]); };
    row('avail', T('fin.dd.flAvail')); row('night', T('fin.dd.flNight')); row('over', T('fin.dd.flOver'));
    items.push([T('fin.dd.flTotal'), money(r.flats.short)]);
    const h = k => fc[k] && fc[k].coverH !== null ? hrs(fc[k].coverH) : T('fin.dd.flNo');
    items.push([T('fin.dd.flCover'), T('fin.dd.flCoverVal', { a: h('avail'), n: h('night'), o: h('over') })]);
    items.push(T('fin.dd.flNote'));
  }
  for (const m of r.months) items.push([T('fin.dd.month', { ym: m.ym }), T('fin.dd.monthVal', { work: hrs(m.workH), nom: hrs(m.nominal), over: hrs(m.overH) })]);
  const by = r.dieta.byCurrency;
  if (o.source === 'none') items.push(T('fin.dd.mealNone'));
  if (by.EUR) { items.push([T('fin.dd.dEur'), money(by.EUR, 'EUR')]); if (r.dieta.eurPLN !== null) items.push([T('fin.dd.dPln'), money(r.dieta.eurPLN)]); }
  for (const c of Object.keys(by)) if (c !== 'EUR' && by[c]) items.push([T('fin.dd.dCur', { cur: c }), money(by[c], c)]);
  const cd = Object.entries(r.closeDays).sort((x, y) => y[1].days - x[1].days || (x[0] < y[0] ? -1 : 1));
  items.push([T('fin.dd.byClose'), cd.map(([k, e]) => k + ' ' + e.days).join(' · ')]);
  const viaBorder = cd.reduce((n, [, e]) => n + e.border, 0);
  if (viaBorder) items.push(T('fin.dd.byCloseBorder', { n: viaBorder }));
  items.push([T('fin.dd.abroad'), T('fin.dd.abroadVal', { full: r.tax.full, half: r.tax.half, third: r.tax.third })]);
  const fl = { unknown: T('fin.dd.fUnknown'), geoMismatch: T('fin.dd.fMismatch', { n: r.mismatches }), noGeo: T('fin.dd.fNoGeo'), partialGeo: T('fin.dd.fPartialGeo'), openShift: T('fin.dd.fOpen'),
    dietaMissing: T('fin.dd.fDieta', { list: r.dieta.missing.join(', ') }), belowBaseline: T('fin.dd.fBelow'), partialMonth: T('fin.dd.fPartialMonth') };
  for (const f of r.flags) items.push(fl[f]);
  if (own.bad.length) items.push(T('fin.dd.fRates', { list: own.bad.join(', ') }));
  if (r.rules.provisional) items.push(T('fin.dd.fProv', { year: r.rules.year }));
  items.push(T('fin.dd.est'));
  for (const s of r.shifts.slice(-62)) {
    const mark = s.open.mismatch || s.close.mismatch ? ' ⚠' : '';
    items.push([dLocal(s.start) + ' ' + hm(s.start) + '–' + hm(s.end), T('fin.dd.row', { open: ctry(s.open), close: ctry(s.close), mark, dur: fmt(s.span), diem: s.diem ? money(s.diem.amount, s.diem.cur) : T('fin.dd.dietaNone') })]);
  }
  put('ddout', items);
}
$('ddcalc').onclick = () => {
  // default period = calendar month of the latest closed shift; filled BEFORE run() so the result's input signature stays valid on a language change
  const v = typeof currentView === 'function' ? currentView() : null, closed = v && !v.demo ? v.A.shifts.filter(x => x.closed) : [];
  if (!val('ddfrom') && !val('ddto') && closed.length) {
    const d = new Date(closed[closed.length - 1].start * 60000);
    $('ddfrom').value = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-01';
    $('ddto').value = ymd(new Date(d.getFullYear(), d.getMonth() + 1, 0).getTime() / 60000);
  }
  run('ddout', payFromDDD);
};
$('ddtax').onclick = () => runOnce('ddmsg', () => {
  if (!lastPay) throw Error(T('fin.dd.noRun'));
  const x = lastPay.tax;
  $('tfull').value = x.full; $('thalf').value = x.half; $('tthird').value = x.third;
  storeAudit({ ...audit, fields: { ...audit.fields, tfull: val('tfull'), thalf: val('thalf'), tthird: val('tthird') } });
  put('ddmsg', [T('fin.dd.moved', { full: x.full, half: x.half, third: x.third })]);
});
$('tcalc').onclick = () => run('tout', () => {
  const r = Legal.polishTax(read('t', 'full half third gross fx'));
  put('tout', [[T('tax.units'), I18n.num(r.units, { minimumFractionDigits: 3, maximumFractionDigits: 3 })], [T('tax.pitPot'), money(r.pitPotential)], [T('tax.pitEx'), money(r.pitExcluded)], [T('tax.zusPot'), money(r.zusPotential)], [T('tax.zusBase'), money(r.base)], [T('tax.zusRed'), money(r.zusReduction)], T('tax.note')]);
});
$('gcalc').onclick = () => run('gout', () => {
  const r = Legal.german(read('g', 'full short cabEligible cab breakfast lunch dinner'));
  put('gout', [[T('de.meals'), money(r.meals, 'EUR')], [T('de.ded'), money(r.deduction, 'EUR')], [T('de.mealLow'), money(r.mealAfterLower, 'EUR')], [T('de.cab'), money(r.cab, 'EUR')], T('de.note')]);
});
$('postcalc').onclick = () => run('postout', () => {
  const x = read('p', 'kind country hours rate credit'), r = Legal.posting(x);
  put('postout', [I18n.core(r.status), x.country || T('post.noCountry'),
    ...(['cross', 'cabotage'].includes(x.kind) ? [[T('post.required'), money(r.required, 'EUR')], [T('post.gap'), money(r.gap, 'EUR')]] : [T('post.noRegime')]), T('post.note')]);
});
function renderSources() {
  const root = $('sources'); root.replaceChildren();
  for (const [name, url] of Legal.sources) { const d = el('div', I18n.core(name), 'source'); d.append(el('small', url)); root.append(d); }
}
renderSources();
function resetAudit() {
  try {
    localStorage.removeItem(auditKey); audit = { rows: [], fields: {} }; editing = null;
    for (const k of Object.keys(lastRuns)) delete lastRuns[k];
    for (const f of fields) { if (f.type === 'checkbox') f.checked = false; else if (f.tagName === 'SELECT') f.selectedIndex = 0; else f.value = f.defaultValue; }
    for (const r of document.querySelectorAll('.result')) r.replaceChildren();
    $('jadd').textContent = T('journal.btn1'); defaults(); renderJournal();
  } catch (e) { UI.alert(T('audit.resetFail', { msg: e.message })); }
}
renderJournal();
