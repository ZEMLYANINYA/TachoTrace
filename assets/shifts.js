/* TachoLab 0.5: shifts (work periods between daily/weekly rests) on a continuous timeline.
   Pure logic, no DOM, no network. Times are epoch MINUTES in UTC; only the UI converts to local time.
   Rules: EU 561/2006, solo driver, goods transport. Multi-manning (crew) and exceptions are only flagged. */
(function (root) {
  'use strict';
  const DAY = 1440;
  const R = Object.freeze({
    driveDay: 540, driveExt: 600, maxExtPerWeek: 2, driveWeek: 3360, driveFortnight: 5400,
    cont: 270, breakFull: 45, breakFirst: 15, breakSecond: 30,
    restRegular: 660, restReduced: 540, splitFirst: 180, maxReduced: 3,
    weeklyRegular: 2700, weeklyReduced: 1440, weeklyGap: 6 * DAY
  });
  const ACTIVE = { drive: 1, work: 1, availability: 1 };
  const hm = m => Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0');
  const isIdle = t => t === 'rest' || t === 'unknown';
  const dayStart = date => Date.parse(date + 'T00:00:00Z') / 60000;
  // Monday 00:00 UTC of the week containing minute m (epoch minute 0 is a Thursday).
  const weekStart = m => { const d = Math.floor(m / DAY); return (d - ((d + 3) % 7)) * DAY; };

  /* Merge downloads of one card: for every UTC date take the record from the newest download.
     files: [{days, downloadedAt (ms|null), order}] -> {days, downloadedAt, dlSource} */
  function mergeFiles(files) {
    const rank = f => [f.downloadedAt || 0, f.order || 0];
    const newer = (a, b) => { const x = rank(a), y = rank(b); return x[0] !== y[0] ? x[0] > y[0] : x[1] > y[1]; };
    const pick = new Map();
    for (const f of files) for (const d of f.days) {
      const cur = pick.get(d.date);
      if (!cur || newer(f, cur.f)) pick.set(d.date, { f, d });
    }
    const dates = [...pick.keys()].sort();
    const days = dates.map(k => pick.get(k).d);
    const top = dates.length ? pick.get(dates[dates.length - 1]).f : null;
    return { days, downloadedAt: top ? top.downloadedAt || null : null, dlSource: top ? top.dlSource || null : null, file: top };
  }

  /* Continuous timeline from UTC day records. Missing days become 'unknown' gaps.
     The newest open tail gets its real type up to the download moment; without it, it stays 'unknown'. */
  function timeline(days, downloadedAt) {
    const dl = Number.isFinite(downloadedAt) ? Math.floor(downloadedAt / 60000) : null;
    const segs = [];
    const push = s => {
      if (s.b <= s.a) return;
      const l = segs[segs.length - 1];
      if (l && l.b === s.a && l.t === s.t && !!l.manual === !!s.manual && !!l.crew === !!s.crew && !!l.open === !!s.open) l.b = s.b;
      else segs.push(s);
    };
    let prevEnd = null, endKnown = false;
    const sorted = days.slice().sort((x, y) => x.date < y.date ? -1 : 1);
    for (let k = 0; k < sorted.length; k++) {
      const d = sorted[k], base = dayStart(d.date);
      if (prevEnd !== null && base > prevEnd) push({ t: 'unknown', a: prevEnd, b: base, gap: true });
      for (const i of d.intervals) {
        if (i.t === 'future') continue;
        const a = base + i.a, b = base + i.b;
        const s = { t: i.t, a, b };
        if (i.manual) s.manual = true;
        if (i.crew) s.crew = true;
        if (i.open && k === sorted.length - 1) {
          if (dl !== null && dl >= a && dl <= b) { s.t = i.openType; s.b = dl; s.open = true; endKnown = true; } // after the day end we cannot know
          else s.t = 'unknown';
        }
        push(s);
      }
      prevEnd = base + DAY;
    }
    const end = segs.length ? segs[segs.length - 1].b : null;
    return { segs, end, endKnown };
  }

  function classifyRest(len) {
    if (len >= R.weeklyRegular) return 'weekly';
    if (len >= R.weeklyReduced) return 'weeklyReduced';
    if (len >= R.restRegular) return 'daily';
    return 'dailyShort'; // 9..11 h: reduced or the second part of a split rest
  }

  // Art. 7 counter over a list of segments. Returns current driving since the last qualifying break.
  function breaks(segs) {
    let drive = 0, first = false, run = 0, max = 0, overAt = null, uncertain = false;
    const flush = () => {
      if (run >= R.breakFull || (first && run >= R.breakSecond)) { drive = 0; first = false; uncertain = false; }
      else if (run >= R.breakFirst && drive > 0) first = true;
      run = 0;
    };
    for (const s of segs) {
      const len = s.b - s.a;
      if (s.t === 'rest') { run += len; continue; }
      flush();
      if (s.t === 'unknown') { uncertain = true; first = false; continue; }
      if (s.t === 'drive') {
        if (drive <= R.cont && drive + len > R.cont && overAt === null) overAt = s.a + (R.cont - drive);
        drive += len; if (drive > max) max = drive;
      }
    }
    const trailingRest = run; flush();
    return { drive, first, max, overAt, uncertain, trailingRest };
  }

  function analyze(tl) {
    const segs = tl.segs, shifts = [], rests = [];
    if (!segs.length) return { shifts, rests, weeks: [], issues: [], state: null };
    let cur = null, idle = [], lastRest = null;
    const closeIdle = () => {
      if (!idle.length) return;
      const a = idle[0].a, b = idle[idle.length - 1].b, len = b - a;
      const unknown = idle.filter(s => s.t === 'unknown').reduce((n, s) => n + s.b - s.a, 0);
      const ongoing = b === tl.end; // touches the end of the data
      if (len >= R.restReduced) {
        const r = { a, b, len, unknown, rest: len - unknown, ongoing: ongoing && tl.endKnown, kind: classifyRest(len),
          manual: idle.some(s => s.manual), before: cur, after: null };
        if (cur) { cur.restAfter = r; cur.closed = true; shifts.push(cur); cur = null; }
        rests.push(r); lastRest = r;
      } else if (cur) cur.segs.push(...idle);
      idle = [];
    };
    for (const s of segs) {
      if (isIdle(s.t)) { idle.push(s); continue; }
      closeIdle();
      if (!cur) { cur = { start: s.a, segs: [], restBefore: lastRest, restAfter: null, closed: false }; if (lastRest) lastRest.after = cur; }
      cur.segs.push(s);
    }
    // trailing idle shorter than 9 h stays outside the shift; it is the ongoing break
    let trailing = null;
    if (idle.length) {
      const a = idle[0].a, b = idle[idle.length - 1].b;
      if (b - a >= R.restReduced) closeIdle();
      else { trailing = { a, b, len: b - a, unknown: idle.some(s => s.t === 'unknown') }; idle = []; }
    }
    if (cur) shifts.push(cur);

    for (const sh of shifts) {
      const act = sh.segs.filter(s => ACTIVE[s.t]);
      sh.end = act[act.length - 1].b;
      sh.span = sh.end - sh.start;
      const sum = t => sh.segs.filter(s => s.t === t).reduce((n, s) => n + s.b - s.a, 0);
      sh.drive = sum('drive'); sh.work = sum('work'); sh.availability = sum('availability');
      sh.rest = sum('rest'); sh.unknown = sum('unknown');
      sh.manual = sh.segs.filter(s => s.manual).reduce((n, s) => n + s.b - s.a, 0);
      sh.crew = sh.segs.some(s => s.crew);
      sh.open = !sh.closed;
      // longest uninterrupted rest inside the shift (first part of a split daily rest needs >= 3 h)
      let run = 0, best = 0;
      for (const s of sh.segs) { if (s.t === 'rest') { run += s.b - s.a; best = Math.max(best, run); } else run = 0; }
      sh.longestBreak = best;
      sh.splitFirst = best >= R.splitFirst;
      sh.breaks = breaks(sh.segs.concat(sh.open && trailing ? [{ t: 'rest', a: trailing.a, b: trailing.b }] : []));
      sh.week = weekStart(sh.start);
      sh.issues = [];
    }

    // weekly driving (Mon 00:00 - Sun 24:00 UTC)
    const weekMap = new Map();
    for (const s of segs) {
      if (s.t !== 'drive') continue;
      let a = s.a;
      while (a < s.b) {
        const w = weekStart(a), b = Math.min(s.b, w + 7 * DAY);
        weekMap.set(w, (weekMap.get(w) || 0) + b - a); a = b;
      }
    }
    const firstWeek = weekStart(segs[0].a), lastWeek = weekStart(tl.end - 1), weeks = [];
    for (let w = firstWeek; w <= lastWeek; w += 7 * DAY) {
      const drive = weekMap.get(w) || 0, prev = weeks.length ? weeks[weeks.length - 1].drive : null;
      weeks.push({ start: w, drive, fortnight: prev === null ? null : prev + drive, ext: 0, issues: [] });
    }
    const weekOf = m => weeks.find(x => x.start === weekStart(m));

    const issues = [];
    const add = (where, level, code, text, at, det) => { const x = { level, code, text, at }; if (det) Object.assign(x, det); where.issues.push(x); issues.push(x); };
    // unknown time inside [a, b): a violation measured over it is a lower bound
    const unknownIn = (a, b) => segs.some(s => s.t === 'unknown' && s.a < b && s.b > a);
    let reduced = 0;
    for (const sh of shifts) {
      const rb = sh.restBefore;
      if (rb && (rb.kind === 'weekly' || rb.kind === 'weeklyReduced')) reduced = 0;
      if (sh.crew) add(sh, 'info', 'crew', 'Экипаж (2 водителя): правило 9 ч за 30 ч не проверяется', sh.start);
      if (sh.unknown) add(sh, 'warn', 'unknown', 'Внутри смены есть неизвестные интервалы: расчёт неполный', sh.start);
      if (rb && rb.unknown) add(sh, 'warn', 'restUnknown', 'Отдых перед сменой содержит неизвестные интервалы', rb.a);
      // daily driving
      const wk = weekOf(sh.start);
      if (sh.drive > R.driveExt) {
        const extGone = !!wk && wk.ext >= R.maxExtPerWeek; // both weekly extensions already used: the 9 h limit applies
        add(sh, 'violation', 'driveDay', 'Вождение за смену больше 10 ч', sh.start,
          { basis: extGone ? 'drive9' : 'drive10', kind: 'max', fact: sh.drive, limit: extGone ? R.driveDay : R.driveExt, from: sh.start, to: sh.end, partial: sh.unknown > 0 });
      }
      else if (sh.drive > R.driveDay) { sh.extended = true; if (wk) { wk.ext++; if (wk.ext > R.maxExtPerWeek) add(sh, 'violation', 'extCount', 'Третье и более продление до 10 ч за неделю', sh.start,
          { basis: 'drive9', kind: 'max', fact: sh.drive, limit: R.driveDay, from: sh.start, to: sh.end, partial: sh.unknown > 0 }); } }
      // 4:30 rule
      if (sh.breaks.overAt !== null) add(sh, 'violation', 'break', 'Вождение больше 4:30 без перерыва 45 мин (или 15 + 30)', sh.breaks.overAt,
        { basis: 'break', kind: 'max', fact: sh.breaks.max, limit: R.cont, from: null, to: null, partial: sh.breaks.uncertain || sh.unknown > 0 });
      // daily rest within 24 h of the shift start
      const winEnd = sh.start + DAY, r = sh.restAfter;
      if (sh.span > DAY) { add(sh, 'violation', 'span', 'Смена длиннее 24 ч', sh.start, { basis: null, kind: 'max', fact: sh.span, limit: DAY, from: sh.start, to: sh.end, partial: sh.unknown > 0 }); continue; }
      if (!r) {
        sh.restStatus = 'open';
        const restFrom = trailing ? trailing.a : tl.end;
        if (tl.endKnown && restFrom > winEnd - R.restReduced) add(sh, 'violation', 'window', 'Суточный отдых не начат вовремя: 9 ч уже не помещаются в 24 ч от начала смены', winEnd - R.restReduced,
          { basis: null, kind: 'min', fact: null, limit: R.restReduced, from: sh.start, to: winEnd });
        continue;
      }
      const inWin = Math.min(r.b, winEnd) - r.a;
      sh.restInWindow = inWin;
      if (inWin >= R.restRegular) sh.restStatus = 'regular';
      else if (inWin >= R.restReduced && sh.splitFirst) sh.restStatus = 'split';
      else if (inWin >= R.restReduced) {
        if (r.ongoing && r.b < winEnd) sh.restStatus = 'pending';
        else { sh.restStatus = 'reduced'; reduced++; sh.reducedNo = reduced;
          if (reduced > R.maxReduced) add(sh, 'violation', 'reducedCount', 'Больше трёх сокращённых суточных отдыхов между недельными', r.a,
            { basis: 'rest11', kind: 'min', fact: inWin, limit: R.restRegular, from: r.a, to: Math.min(r.b, winEnd), partial: r.unknown > 0 }); }
      } else if (r.ongoing && r.b < winEnd) sh.restStatus = 'pending';
      else {
        sh.restStatus = 'short';
        const redOk = reduced < R.maxReduced; // a reduced rest was still available: 9 h was the requirement, otherwise 11 h
        add(sh, 'violation', 'window', 'Суточный отдых не уложился в 24 ч от начала смены: в окне ' + hm(Math.max(0, inWin)) + ', нужно не меньше 9:00', r.a,
          { basis: redOk ? 'rest9' : 'rest11', kind: 'min', fact: Math.max(0, inWin), limit: redOk ? R.restReduced : R.restRegular, from: r.a, to: Math.min(r.b, winEnd), partial: r.unknown > 0 });
      }
      if (r.unknown && sh.restStatus !== 'pending') sh.restProven = false;
    }
    for (const w of weeks) {
      if (w.drive > R.driveWeek) add(w, 'violation', 'week', 'Вождение за неделю больше 56 ч', w.start,
        { basis: 'week', kind: 'max', fact: w.drive, limit: R.driveWeek, from: w.start, to: w.start + 7 * DAY, partial: unknownIn(w.start, w.start + 7 * DAY) });
      if (w.fortnight !== null && w.fortnight > R.driveFortnight) add(w, 'violation', 'fortnight', 'Вождение за две недели больше 90 ч', w.start,
        { basis: 'fortnight', kind: 'max', fact: w.fortnight, limit: R.driveFortnight, from: w.start - 7 * DAY, to: w.start + 7 * DAY, partial: unknownIn(w.start - 7 * DAY, w.start + 7 * DAY) });
    }
    // weekly rest no later than 6 x 24 h after the previous one
    const weekly = rests.filter(r => r.kind === 'weekly' || r.kind === 'weeklyReduced');
    for (let i = 1; i < weekly.length; i++) {
      const prev = weekly[i - 1], w = weekly[i];
      if (w.a > prev.b + R.weeklyGap && !w.unknown && !prev.unknown) {
        const sh = prev.after || shifts[0];
        add(sh, 'violation', 'weeklyGap', 'Недельный отдых начат позже 6×24 ч после предыдущего', prev.b + R.weeklyGap,
          { basis: 'gap6', kind: 'excess', fact: w.a - (prev.b + R.weeklyGap), limit: 0, from: prev.b + R.weeklyGap, to: w.a, partial: false });
      }
      if (w.kind === 'weeklyReduced' && !w.ongoing) w.compensation = R.weeklyRegular - w.len;
    }
    if (weekly.length && weekly[0].kind === 'weeklyReduced' && !weekly[0].ongoing) weekly[0].compensation = R.weeklyRegular - weekly[0].len;

    return { shifts, rests, weeks, issues, state: state(tl, shifts, rests, weeks, weekly, trailing, reduced) };
  }

  // What the driver may still do, as of the download moment.
  function state(tl, shifts, rests, weeks, weekly, trailing, reducedSinceWeekly) {
    const at = tl.end, last = shifts[shifts.length - 1], lastRest = rests[rests.length - 1];
    const wk = weeks[weeks.length - 1], prevWk = weeks.length > 1 ? weeks[weeks.length - 2] : null;
    const lastWeekly = weekly.length ? weekly[weekly.length - 1] : null;
    const base = {
      at, known: tl.endKnown,
      weekDrive: wk ? wk.drive : 0,
      weekLeft: wk ? Math.max(0, R.driveWeek - wk.drive) : null,
      fortnightLeft: prevWk ? Math.max(0, R.driveFortnight - prevWk.drive - wk.drive) : null,
      weeklyDeadline: lastWeekly && !lastWeekly.ongoing ? lastWeekly.b + R.weeklyGap : null,
      extLeft: wk ? Math.max(0, R.maxExtPerWeek - wk.ext) : R.maxExtPerWeek,
      reducedLeft: Math.max(0, R.maxReduced - reducedSinceWeekly)
    };
    if (lastRest && lastRest.ongoing && (!last || last.restAfter === lastRest)) {
      return { ...base, mode: 'rest', restStart: lastRest.a, restSoFar: at - lastRest.a,
        canStartReduced: base.reducedLeft > 0 ? lastRest.a + R.restReduced : null,
        canStartRegular: lastRest.a + R.restRegular, weeklyAt: lastRest.a + R.weeklyReduced, weeklyFullAt: lastRest.a + R.weeklyRegular };
    }
    if (!last || !last.open) return { ...base, mode: 'none' };
    const ext = last.extended || base.extLeft > 0;
    const shiftMax = ext ? R.driveExt : R.driveDay;
    const b = last.breaks;
    return { ...base, mode: trailing ? 'break' : 'shift', shiftStart: last.start, breakSoFar: trailing ? trailing.len : 0,
      shiftDrive: last.drive, shiftLeft: Math.max(0, shiftMax - last.drive), shiftLeftNoExt: Math.max(0, R.driveDay - last.drive), extAvailable: ext,
      contDrive: b.drive, contLeft: b.uncertain ? null : Math.max(0, R.cont - b.drive), firstPartTaken: b.first,
      restBy: last.start + DAY - R.restRegular,
      restByReduced: base.reducedLeft > 0 ? last.start + DAY - R.restReduced : null,
      restBySplit: last.splitFirst ? last.start + DAY - R.restReduced : null };
  }

  /* Cut the timeline into LOCAL calendar days (device time zone, DST aware).
     Returns [{date:'YYYY-MM-DD', start, len, intervals:[{a,b,t,manual,open}]}], minutes from local midnight. */
  function localDays(tl) {
    const segs = tl.segs; if (!segs.length) return [];
    const lastKnown = [...segs].reverse().find(s => s.t !== 'unknown');
    const endM = lastKnown ? lastKnown.b : tl.end;
    const midnight = (y, mo, d) => new Date(y, mo, d).getTime() / 60000;
    const first = new Date(segs[0].a * 60000);
    let y = first.getFullYear(), mo = first.getMonth(), d = first.getDate();
    const out = []; let i = 0;
    for (let n = 0; n < 5000; n++) {
      const a0 = midnight(y, mo, d), b0 = midnight(y, mo, d + 1);
      if (a0 >= endM) break;
      const iv = [];
      while (i < segs.length && segs[i].b <= a0) i++;
      let cursor = a0;
      for (let j = i; j < segs.length && segs[j].a < b0; j++) {
        const s = segs[j], a = Math.max(s.a, a0), b = Math.min(s.b, b0);
        if (a > cursor) iv.push({ a: cursor - a0, b: a - a0, t: 'unknown' });
        if (b > a) { const x = { a: a - a0, b: b - a0, t: s.t }; if (s.manual) x.manual = true; if (s.open) x.open = true; iv.push(x); }
        cursor = Math.max(cursor, b);
      }
      if (cursor < b0) iv.push({ a: cursor - a0, b: b0 - a0, t: tl.endKnown && cursor >= tl.end ? 'future' : 'unknown' });
      const dt = new Date(a0 * 60000);
      out.push({ date: dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0'),
        start: a0, len: b0 - a0, intervals: iv });
      d++;
    }
    return out;
  }

  function sums(intervals) {
    const o = { drive: 0, work: 0, availability: 0, rest: 0, unknown: 0, future: 0 };
    for (const x of intervals) o[x.t] = (o[x.t] || 0) + x.b - x.a;
    return o;
  }

  /* ISO-8601 week of the UTC week that begins at epoch minute `mon` (a Monday 00:00 UTC).
     The Thursday of the week decides the ISO year; Jan 1..7 Thursday = week 1. */
  function isoWeek(mon) {
    const thu = new Date((mon + 3 * DAY) * 60000), y = thu.getUTCFullYear();
    const n = Math.floor((thu.getTime() - Date.UTC(y, 0, 1)) / 86400000); // 0-based day of year
    return { year: y, week: Math.floor(n / 7) + 1 };
  }

  /* Per UTC day sums for `n` days from `startMin` (a UTC midnight), cut from the continuous timeline.
     Only known intervals count; minutes outside the timeline (before the first record, after the download)
     are in no field, so `covered` < 1440 tells a partial day. Calendar days are NOT shifts: no rule is checked here. */
  function daySums(tl, startMin, n) {
    const out = [];
    for (let k = 0; k < n; k++) out.push({ start: startMin + k * DAY, drive: 0, work: 0, availability: 0, rest: 0, unknown: 0, covered: 0 });
    for (const s of tl.segs) {
      if (s.b <= startMin || s.a >= startMin + n * DAY) continue;
      for (let k = Math.max(0, Math.floor((s.a - startMin) / DAY)); k < n; k++) {
        const d0 = startMin + k * DAY;
        if (d0 >= s.b) break;
        const a = Math.max(s.a, d0), b = Math.min(s.b, d0 + DAY);
        if (b > a) { out[k][s.t] = (out[k][s.t] || 0) + b - a; out[k].covered += b - a; }
      }
    }
    return out;
  }

  const api = { R, mergeFiles, timeline, analyze, localDays, sums, weekStart, breaks, isoWeek, daySums };
  root.Shifts = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
