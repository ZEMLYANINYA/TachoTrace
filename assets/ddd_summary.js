'use strict';
// UTC range summary for the merged files of the currently selected driver card.
function clearDDDSummary() { $('dout').replaceChildren(); }
(function () {
  const d = new Date();
  const date = d.toISOString().slice(0, 10);
  $('dfrom').value = date.slice(0, 7) + '-01'; $('dto').value = date;
  $('dfrom').onchange = $('dto').onchange = clearDDDSummary;
  $('dcalc').onclick = () => {
    const root = $('dout'); clearDDDSummary();
    try {
      const v = currentView();
      if (!v || v.demo) throw Error(T('ddd.needFile'));
      const r = DDDRange.sum(v, $('dfrom').value, $('dto').value);
      root.append(el('p', v.file.name));
      for (const [k, n] of [['ddd.days', r.days], ['ddd.missing', r.missing], ['ddd.unknown', fmt(r.unknown)], ['act.drive', fmt(r.drive)], ['act.otherWork', fmt(r.work)], ['act.availability', fmt(r.availability)], ['act.rest', fmt(r.rest)], ['ddd.driveWork', fmt(r.drive + r.work)]]) root.append(kv(T(k), String(n)));
      root.append(el('p', T('ddd.note'), 'note'));
    } catch (e) { root.append(el('p', I18n.core(e.message), 'error')); }
  };
})();
