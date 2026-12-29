'use strict';
// UTC day-range totals from the normalized, merged timeline. Missing days remain separate;
// unknown/uncovered minutes on represented days never become work, driving, or rest.
(function(root) {
  function sum(view, from, to) {
    const valid = s => /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s+'T00:00:00Z')) && new Date(s+'T00:00:00Z').toISOString().slice(0,10) === s;
    if (!valid(from) || !valid(to) || from > to) throw Error('Укажи период');
    const start = Date.parse(from+'T00:00:00Z') / 60000, end = Date.parse(to+'T00:00:00Z') / 60000;
    if (end-start > 366*1440) throw Error('Период не более 367 дней');
    const set = new Set(view.days.map(d=>d.date)), out = {days:0,missing:0,drive:0,work:0,availability:0,rest:0,unknown:0};
    for (let a=start;a<=end;a+=1440) {
      if (!set.has(new Date(a*60000).toISOString().slice(0,10))) { out.missing++; continue; }
      out.days++; let known=0;
      for (const s of view.tl.segs) {
        if (s.t !== 'drive' && s.t !== 'work' && s.t !== 'availability' && s.t !== 'rest') continue;
        const n = Math.max(0,Math.min(a+1440,s.b)-Math.max(a,s.a));
        out[s.t]+=n; known+=n;
      }
      out.unknown+=1440-known;
    }
    return out;
  }
  root.DDDRange={sum};
  if (typeof module !== 'undefined') module.exports=root.DDDRange;
})(typeof globalThis !== 'undefined' ? globalThis : this);
