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
    // C-2: the same UTC day in two files with different closed records is a CONFLICT, not something to resolve silently
    const kind = { rest: 1, availability: 2, work: 3, drive: 4 }, conflicts = [];
    const dayMap = d => { const m = new Uint8Array(DAY); for (const i of d.intervals) if (kind[i.t] && !i.open) m.fill(kind[i.t], i.a, Math.min(DAY, i.b)); return m; };
    const seen = new Map();
    for (const f of files) for (const d of f.days) { if (!seen.has(d.date)) seen.set(d.date, []); seen.get(d.date).push(d); }
    for (const [date, list] of seen) {
      if (list.length < 2) continue;
      const chosen = pick.get(date).d, cm = dayMap(chosen); let diff = 0;
      for (const d of list) { if (d === chosen) continue; const m = dayMap(d); for (let k = 0; k < DAY; k++) if (m[k] && cm[k] && m[k] !== cm[k]) diff++; }
      if (diff) conflicts.push({ date, minutes: diff });
    }
    const top = dates.length ? pick.get(dates[dates.length - 1]).f : null;
    return { days, downloadedAt: top ? top.downloadedAt || null : null, dlSource: top ? top.dlSource || null : null, file: top, conflicts };
  }

  /* Continuous timeline from UTC day records. Missing days become 'unknown' gaps.
     The newest open tail gets its real type up to the download moment; without it, it stays 'unknown'. */
  function timeline(days, downloadedAt, declared) {
    const dl = Number.isFinite(downloadedAt) ? Math.floor(downloadedAt / 60000) : null;
    const segs = [];
    const push = s => {
      if (s.b <= s.a) return;
      const l = segs[segs.length - 1];
      if (l && l.b === s.a && l.t === s.t && !!l.manual === !!s.manual && !!l.driver === !!s.driver && !!l.crew === !!s.crew && !!l.open === !!s.open) l.b = s.b;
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
    const cardEnd = segs.length ? segs[segs.length - 1].b : null;
    // What the driver said about the time after the last card record (a rest the driver vouches for). It is a manual entry:
    // it is calculated like one, shown with its own tag, and it only ever covers minutes the card has no data for.
    let end = cardEnd, declaredMin = 0;
    if (endKnown && Array.isArray(declared)) {
      for (const d of declared.slice().sort((x, y) => x.a - y.a)) {
        const a = Math.max(d.a, end);
        if (Number.isFinite(d.b) && d.b > a) { push({ t: 'rest', a, b: d.b, manual: true, driver: true }); declaredMin += d.b - a; end = d.b; }
      }
    }
    return { segs, end, endKnown, cardEnd, declaredMin };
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
        const r = { a, b, len, unknown, rest: len - unknown, ongoing: ongoing && tl.endKnown, kind: classifyRest(len), provenKind: unknown ? classifyRest(idle.filter(x => x.t === 'rest').reduce((n, x) => n + x.b - x.a, 0)) : classifyRest(len),
          manual: idle.some(s => s.manual), driver: idle.some(s => s.driver), before: cur, after: null };
        if (unknown) r.runs = idle.filter(x => x.t === 'rest').map(x => [x.a, x.b]); // proven rest only (C-1)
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
      sh.driver = sh.segs.filter(s => s.driver).reduce((n, s) => n + s.b - s.a, 0);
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
    // x = evidence for the violation card: row (coverage id), art (article of Reg. 561/2006), observed/limit (minutes, or a count with unit:'count'),
    // dir 'over' (observed > limit) or 'under' (observed < limit), from/to (UTC minutes), shift, reasons (why the data may not tell the whole story).
    // A violation here is only a CANDIDATE: the card cannot show Art. 12 reasons, a confirmed crew, ferry/train, etc.
    const LOW = ['unknown', 'restUnknown', 'crew', 'noRecord'], MID = ['manual', 'driver', 'weeklyExt'];
    const add = (where, level, code, text, at, x) => {
      const it = { level, code, text, at };
      if (x) {
        const dir = x.dir || 'over', unit = x.unit || 'min', reasons = x.reasons || [];
        Object.assign(it, { row: x.row, article: x.art, observed: x.observed, limit: x.limit, unit, dir,
          excess: dir === 'under' ? x.limit - x.observed : x.observed - x.limit, from: x.from === undefined ? null : x.from, to: x.to === undefined ? null : x.to,
          shiftStart: x.shift ? x.shift.start : null, reasons,
          coverage: reasons.some(r => LOW.includes(r)) ? 'partial' : 'full',
          confidence: reasons.some(r => LOW.includes(r)) ? 'low' : reasons.some(r => MID.includes(r)) ? 'medium' : 'high' });
      }
      where.issues.push(it); issues.push(it);
    };
    // withRest=false for rules that only look inside the shift (4:30, 9/10 h, 24 h span): a gap in the rest BEFORE the shift does not weaken them
    const why = (sh, more, withRest = true) => { const r = []; if (sh.unknown) r.push('unknown'); if (withRest && sh.restBefore && sh.restBefore.unknown) r.push('restUnknown'); if (sh.crew) r.push('crew'); if (sh.manual) r.push('manual'); if (sh.driver) r.push('driver'); return r.concat(more || []); };
    const weeklyKind = k => k === 'weekly' || k === 'weeklyReduced';
    let reduced = 0, chainUncertain = false;
    for (const sh of shifts) {
      const rb = sh.restBefore;
      // C-1: only a PROVEN weekly rest restarts the reduced-rest counter; a data gap is not a rest
      if (rb && weeklyKind(rb.kind)) { if (weeklyKind(rb.provenKind)) { reduced = 0; chainUncertain = false; } else chainUncertain = true; }
      if (sh.crew) add(sh, 'info', 'crew', 'Экипаж (2 водителя): правило 9 ч за 30 ч не проверяется', sh.start);
      if (sh.unknown) add(sh, 'warn', 'unknown', 'Внутри смены есть неизвестные интервалы: расчёт неполный', sh.start);
      if (rb && rb.unknown) add(sh, 'warn', 'restUnknown', 'Отдых перед сменой содержит неизвестные интервалы', rb.a);
      // daily driving
      const wk = weekOf(sh.start);
      if (sh.drive > R.driveExt) add(sh, 'violation', 'driveDay', 'Вождение за смену больше 10 ч', sh.start, { row: 'DR-01', art: '6(1)', observed: sh.drive, limit: R.driveExt, from: sh.start, to: sh.end, shift: sh, reasons: why(sh, [], false) });
      else if (sh.drive > R.driveDay) { sh.extended = true; if (wk) { wk.ext++; if (wk.ext > R.maxExtPerWeek) add(sh, 'violation', 'extCount', 'Третье и более продление до 10 ч за неделю', sh.start, { row: 'DR-01', art: '6(1)', observed: wk.ext, limit: R.maxExtPerWeek, unit: 'count', from: sh.start, to: sh.end, shift: sh, reasons: why(sh, [], false) }); } }
      // 4:30 rule
      if (sh.breaks.overAt !== null) add(sh, 'violation', 'break', 'Вождение больше 4:30 без перерыва 45 мин (или 15 + 30)', sh.breaks.overAt, { row: 'BR-01', art: '7', observed: sh.breaks.max, limit: R.cont, from: sh.start, to: sh.end, shift: sh, reasons: why(sh, [], false) });
      // daily rest within 24 h of the shift start
      const winEnd = sh.start + DAY, r = sh.restAfter;
      if (sh.span > DAY) { add(sh, 'violation', 'span', 'Смена длиннее 24 ч', sh.start, { row: 'REST-01', art: '8(2)', observed: sh.span, limit: DAY, from: sh.start, to: sh.end, shift: sh, reasons: why(sh, [], false) }); continue; }
      if (!r) {
        sh.restStatus = 'open';
        const restFrom = trailing ? trailing.a : tl.end;
        if (tl.endKnown && restFrom > winEnd - R.restReduced) add(sh, 'violation', 'window', 'Суточный отдых не начат вовремя: 9 ч уже не помещаются в 24 ч от начала смены', winEnd - R.restReduced, { row: 'REST-01', art: '8(2)', observed: restFrom - sh.start, limit: DAY - R.restReduced, from: sh.start, to: winEnd, shift: sh, reasons: why(sh) });
        continue;
      }
      // C-1: when part of the block is a data gap, only the PROVEN rest minutes count
      const inWin = r.unknown ? r.runs.reduce((n, x) => n + Math.max(0, Math.min(x[1], winEnd) - Math.max(x[0], r.a)), 0) : Math.min(r.b, winEnd) - r.a;
      sh.restInWindow = inWin;
      // C-1: the gap would have made this a valid daily rest, the proven minutes do not: neither a rest nor a violation — "no record, manual entry needed"
      if (r.unknown && Math.min(r.b, winEnd) - r.a >= R.restReduced && inWin < R.restReduced && !(r.ongoing && r.b < winEnd)) { sh.restStatus = 'unproven'; sh.restProven = false; chainUncertain = true; continue; }
      if (inWin >= R.restRegular) sh.restStatus = 'regular';
      else if (inWin >= R.restReduced && sh.splitFirst) sh.restStatus = 'split';
      else if (inWin >= R.restReduced) {
        if (r.ongoing && r.b < winEnd) sh.restStatus = 'pending';
        else if (weeklyKind(r.provenKind)) sh.restStatus = 'weeklyExt'; // Art. 8(3): the daily rest was extended into a weekly one; a weekly rest is not a "reduced daily" rest
        else { sh.restStatus = 'reduced'; reduced++; sh.reducedNo = reduced;
          if (reduced > R.maxReduced) add(sh, 'violation', 'reducedCount', 'Больше трёх сокращённых суточных отдыхов между недельными', r.a, { row: 'REST-03', art: '8(2)', observed: reduced, limit: R.maxReduced, unit: 'count', from: r.a, to: r.b, shift: sh, reasons: why(sh, chainUncertain ? ['noRecord'] : []) }); }
      } else if (r.ongoing && r.b < winEnd) sh.restStatus = 'pending';
      else { sh.restStatus = 'short'; add(sh, 'violation', 'window', 'Суточный отдых не уложился в 24 ч от начала смены: в окне ' + hm(Math.max(0, inWin)) + ', нужно не меньше 9:00', r.a, { row: 'REST-01', art: '8(2)', observed: Math.max(0, inWin), limit: R.restReduced, dir: 'under', from: sh.start, to: winEnd, shift: sh, reasons: why(sh, weeklyKind(r.provenKind) ? ['weeklyExt'] : []) }); }
      if (r.unknown && sh.restStatus !== 'pending') sh.restProven = false;
    }
    const lastShiftOf = w => { const l = shifts.filter(x => x.week === w.start); return l.length ? l[l.length - 1] : null; };
    // a weekly total is only as sure as the data behind it: any unknown minutes (gaps) in the two weeks make it a lower bound
    const weekWhy = w => segs.some(x => x.t === 'unknown' && x.a < w.start + 7 * DAY && x.b > w.start - 7 * DAY && x.a < tl.end) ? ['unknown'] : [];
    for (const w of weeks) {
      if (w.drive > R.driveWeek) add(w, 'violation', 'week', 'Вождение за неделю больше 56 ч', w.start, { row: 'DR-02', art: '6(2)', observed: w.drive, limit: R.driveWeek, from: w.start, to: w.start + 7 * DAY, shift: lastShiftOf(w), reasons: weekWhy(w) });
      if (w.fortnight !== null && w.fortnight > R.driveFortnight) add(w, 'violation', 'fortnight', 'Вождение за две недели больше 90 ч', w.start, { row: 'DR-03', art: '6(3)', observed: w.fortnight, limit: R.driveFortnight, from: w.start - 7 * DAY, to: w.start + 7 * DAY, shift: lastShiftOf(w), reasons: weekWhy(w) });
    }
    // weekly rest no later than 6 x 24 h after the previous one
    const weekly = rests.filter(r => r.kind === 'weekly' || r.kind === 'weeklyReduced');
    for (let i = 1; i < weekly.length; i++) {
      const prev = weekly[i - 1], w = weekly[i];
      if (w.a > prev.b + R.weeklyGap && !w.unknown && !prev.unknown) {
        const sh = prev.after || shifts[0];
        add(sh, 'violation', 'weeklyGap', 'Недельный отдых начат позже 6×24 ч после предыдущего', prev.b + R.weeklyGap, { row: 'WR-01', art: '8(6)', observed: w.a - prev.b, limit: R.weeklyGap, from: prev.b, to: w.a, shift: prev.after || shifts[0], reasons: why(prev.after || shifts[0]) });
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
        if (b > a) { const x = { a: a - a0, b: b - a0, t: s.t }; if (s.manual) x.manual = true; if (s.driver) x.driver = true; if (s.open) x.open = true; iv.push(x); }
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


  /* The "Now" card in three layers that are never mixed (inspector view, stage 2).
       fact     what the card says, as of the last card record (tl0.cardEnd); nothing is extended to "now".
       forecast an assumption ("if you have been standing since the download"); only while the card ends in a rest.
       question set when the data are older than STALE: the driver must say what happened since, we do not guess.
       weekly   the rest that is running (card + what the driver said) already is a regular weekly rest.
     tl0/A0 = card only, tl/A = card + the driver's answers. All times are epoch minutes. */
  const STALE = Object.freeze({ rest: 60, other: 15 }); // minutes: last status rest / drive, work, availability
  function layers(tl0, A0, tl, A, nowMin) {
    const s0 = A0 && A0.state;
    if (!s0 || !s0.known || tl0.end === null) return { known: false };
    const at = tl0.end, out = { known: true, at, age: Math.max(0, nowMin - at), mode: s0.mode, forecast: [], question: null, weekly: null };
    if (s0.mode === 'rest') {
      const f = [['red9', s0.canStartReduced], ['reg11', s0.canStartRegular], ['weekly24', s0.weeklyAt], ['weekly45', s0.weeklyFullAt]];
      out.forecast = f.filter(x => x[1]).map(([id, t]) => ({ id, at: t, passed: t <= nowMin }));
    }
    const last = tl.segs[tl.segs.length - 1], gap = nowMin - tl.end;
    if (last && gap >= (last.t === 'rest' ? STALE.rest : STALE.other)) out.question = { from: tl.end, to: nowMin, minutes: gap, lastType: last.t };
    const s = A && A.state, r = A && A.rests[A.rests.length - 1];
    if (s && s.mode === 'rest' && s.restSoFar >= R.weeklyRegular && r && r.ongoing) out.weekly = { len: s.restSoFar, start: s.restStart, driver: !!r.driver, gapDays: 6 };
    return out;
  }


  /* Violation candidates for the main screen: the road-check window is today + the 56 days before it (Reg. 165/2014 Art. 36),
     counted from the moment the app is opened (local calendar days). Older candidates are archived, never shown on the main screen.
     Gaps (no record at all) are listed apart: they are not rest, the driver has to make a manual entry. */
  const GAP_MIN = 30; // minutes; shorter holes are not worth a line
  function controlWindow(nowMin) {
    const d = new Date(nowMin * 60000);
    return { from: new Date(d.getFullYear(), d.getMonth(), d.getDate() - 56).getTime() / 60000, to: nowMin, days: 57 };
  }

  /* Coverage of the control window, day by day (local calendar days, DST aware). Not "days between first and last event":
       full     every minute of the day has a record
       partial  the day has records and gaps (card removed, no record)
       none     the day has no record at all
       tail     records run up to the download moment, the rest of the day is simply not downloaded yet
       before   the day is older than the first record of the card (history does not reach back that far)
       after    the day is after the download moment
     Candidates for "before"/"none"/"partial" days are less sure, and "no candidates" proves nothing for them. */
  function coverage(tl, nowMin) {
    const win = controlWindow(nowMin), d0 = new Date(win.from * 60000), days = [];
    const first = tl && tl.segs && tl.segs.length ? tl.segs[0].a : null;
    const counts = { full: 0, partial: 0, none: 0, tail: 0, before: 0, after: 0 };
    for (let i = 0; i < win.days; i++) {
      const a = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate() + i).getTime() / 60000;
      const b = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate() + i + 1).getTime() / 60000;
      let st;
      if (first === null || b <= first) st = 'before';
      else if (a >= tl.end) st = 'after';
      else {
        let known = 0, unknown = 0;
        for (const x of tl.segs) { const o = Math.min(x.b, b) - Math.max(x.a, a); if (o > 0) { if (x.t === 'unknown') unknown += o; else known += o; } }
        const pre = Math.max(0, Math.min(first, b) - a), post = Math.max(0, b - Math.max(tl.end, a));
        const holes = (b - a) - known - unknown - pre - post; // uncovered minutes inside the data (should not happen on a real card)
        unknown += Math.max(0, holes);
        if (pre > 0 && known === 0 && unknown === 0) st = 'before';
        else if (known === 0) st = 'none';
        else if (unknown > 0 || pre > 0) st = 'partial';
        else if (post > 0) st = 'tail';
        else st = 'full';
      }
      counts[st]++;
      days.push({ from: a, to: b, status: st });
    }
    return { window: win, days, counts, covered: counts.full + counts.tail, weak: counts.partial + counts.none };
  }
  function review(A, tl, nowMin) {
    const win = controlWindow(nowMin), all = (A && A.issues ? A.issues : []).filter(i => i.level === 'violation');
    const newest = (x, y) => y.at - x.at;
    const gaps = [];
    for (const s of (tl && tl.segs) || []) {
      if (s.t !== 'unknown') continue;
      const a = Math.max(s.a, win.from), b = Math.min(s.b, tl.end, nowMin);
      if (b - a >= GAP_MIN) gaps.push({ a, b, len: b - a, wholeDays: !!s.gap });
    }
    return { window: win, current: all.filter(i => i.at >= win.from).sort(newest), archive: all.filter(i => i.at < win.from).sort(newest),
      gaps, gapMinutes: gaps.reduce((n, g) => n + g.len, 0), coverage: coverage(tl || { segs: [], end: null }, nowMin) };
  }

  const api = { R, STALE, GAP_MIN, controlWindow, coverage, review, mergeFiles, timeline, analyze, localDays, sums, weekStart, breaks, layers };
  root.Shifts = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
