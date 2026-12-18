/* TachoLab: severity classes of 561/2006 infringements. Pure data + lookup, no DOM, no network.

   SOURCE OF THE NUMBERS. Directive 2006/22/EC, Annex III ("list of infringements and their weighting of gravity"),
   section on Regulation (EC) No 561/2006, as replaced by Commission Regulation (EU) 2016/403 and updated by
   Commission Delegated Directive (EU) 2024/846 of 14.03.2024 (OJ 31.05.2024, transposition by 14.02.2025).
   Column order printed there: MSI | VSI | SI | MI  (most serious / very serious / serious / minor).
   The same SI / VSI / MSI bands are printed in Annex I of Regulation 2016/403 (good repute of road transport operators);
   that is a related but different classifier (no MI level).
   Row ids (B1.., C1.., D1..) are the ones printed in Annex III of Delegated Directive 2024/846.

   WHAT THIS IS NOT. A class of the infringement, not a fine, not a protocol of an inspector. National sanctions differ.
   Several flags of one event must not be added up.

   NOT VERIFIED VERBATIM (kept conservative):
   - Rows B4 / B8 (daily driving exceeded by 50 % or more: 13:30 / 15:00): Annex I words MSI with an extra condition about
     missing break / rest; the condition could not be read word for word. The result is therefore VSI with maybeMSI = true.
   - Which side of each limit an "X" falls on in the printed table was read from the band order (ascending severity)
     and agrees between Annex I (2016) and Annex III (2024) copies. Re-check against the EUR-Lex PDF before relying on it. */
(function (root) {
  'use strict';
  const H = 60;
  const LEVELS = Object.freeze(['MI', 'SI', 'VSI', 'MSI']);
  const RANK = Object.freeze({ MI: 1, SI: 2, VSI: 3, MSI: 4 });

  /* basis -> ascending bands. A band applies from `min` (inclusive, minutes) up to the next band's `min` (exclusive).
     The first band starts at the limit itself: the engine only raises an issue once the limit is passed (or, for rest, missed). */
  const TABLE = Object.freeze({
    // Art. 6(1), daily driving, no extension available (9 h)
    drive9: { art: '6(1)', rows: [
      { min: 9 * H, level: 'MI', row: 'B1' }, { min: 10 * H, level: 'SI', row: 'B2' },
      { min: 11 * H, level: 'VSI', row: 'B3' }, { min: 13.5 * H, level: 'VSI', row: 'B4', maybeMSI: true }] },
    // Art. 6(1), daily driving extended to 10 h
    drive10: { art: '6(1)', rows: [
      { min: 10 * H, level: 'MI', row: 'B5' }, { min: 11 * H, level: 'SI', row: 'B6' },
      { min: 12 * H, level: 'VSI', row: 'B7' }, { min: 15 * H, level: 'VSI', row: 'B8', maybeMSI: true }] },
    // Art. 6(2), weekly driving 56 h
    week: { art: '6(2)', rows: [
      { min: 56 * H, level: 'MI', row: 'B9' }, { min: 60 * H, level: 'SI', row: 'B10' },
      { min: 65 * H, level: 'VSI', row: 'B11' }, { min: 70 * H, level: 'MSI', row: 'B12' }] },
    // Art. 6(3), two consecutive weeks 90 h
    fortnight: { art: '6(3)', rows: [
      { min: 90 * H, level: 'MI', row: 'B13' }, { min: 100 * H, level: 'SI', row: 'B14' },
      { min: 105 * H, level: 'VSI', row: 'B15' }, { min: 112.5 * H, level: 'MSI', row: 'B16' }] },
    // Art. 7, accumulated driving without a qualifying break (4:30)
    break: { art: '7', rows: [
      { min: 4.5 * H, level: 'MI', row: 'C1' }, { min: 5 * H, level: 'SI', row: 'C2' }, { min: 6 * H, level: 'VSI', row: 'C3' }] },
    // Art. 8(6), weekly rest started after 6 x 24 h: measured by the excess, not by the limit
    gap6: { art: '8(6)', excess: true, rows: [
      { min: 0, level: 'MI', row: 'D19' }, { min: 3 * H, level: 'SI', row: 'D20' }, { min: 12 * H, level: 'VSI', row: 'D21' }] }
  });
  /* Rest rows are "at least X": the LESS rest, the more serious. Bands are listed by `below` (exclusive upper bound of the
     rest, minutes) in ascending order of rest length. */
  const REST = Object.freeze({
    rest11: { art: '8(2)', rows: [ // daily rest, reduced rest not available (11 h)
      { below: 8.5 * H, level: 'VSI', row: 'D3' }, { below: 10 * H, level: 'SI', row: 'D2' }, { below: 11 * H, level: 'MI', row: 'D1' }] },
    rest9: { art: '8(2)', rows: [ // reduced daily rest (9 h); the same numbers hold for the second part of a split rest (D7-D9)
      { below: 7 * H, level: 'VSI', row: 'D6' }, { below: 8 * H, level: 'SI', row: 'D5' }, { below: 9 * H, level: 'MI', row: 'D4' }] }
  });

  /* issue: {basis, kind, fact, partial} from shifts.js analyze(). Returns
     {level, row, art, maybeMSI, partial} or null when the infringement has no unambiguous row (then the UI says so). */
  function classify(issue) {
    if (!issue || !issue.basis || !Number.isFinite(issue.fact)) return null;
    const t = TABLE[issue.basis];
    let hit = null;
    if (t) {
      if (!(issue.kind === 'max' || issue.kind === 'excess')) return null;
      if (issue.kind === 'max' && !(issue.fact > issue.limit)) return null; // not an infringement: nothing to classify
      if (issue.kind === 'excess' && !(issue.fact > 0)) return null;
      for (const b of t.rows) if (issue.fact >= b.min) hit = b; // the first band is "exceeds the limit", so a smaller fact finds none
      if (!hit && issue.kind === 'max') hit = t.rows[0];
    } else if (REST[issue.basis]) {
      if (issue.kind !== 'min' || !(issue.fact < issue.limit)) return null;
      hit = REST[issue.basis].rows.find(b => issue.fact < b.below) || null;
    }
    if (!hit) return null;
    const meta = t || REST[issue.basis];
    return { level: hit.level, row: hit.row, art: meta.art, maybeMSI: !!hit.maybeMSI, partial: !!issue.partial };
  }

  const api = { LEVELS, RANK, TABLE, REST, classify };
  root.Severity = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
