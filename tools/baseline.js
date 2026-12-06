// Baseline runner: DDD -> analyze() snapshot without a browser. Mirrors app.js buildView() for ONE file.
// Usage (PowerShell):
//   node tools/baseline.js <card.ddd> [--out local/baseline.json] [--check local/baseline.json] [--at <ms>]
// Time zone is pinned to Europe/Warsaw (same as the tests) unless TZ is already set.
// The snapshot holds only times, numbers and rule codes: no card number, no driver name, no file name, no file hash.
// Never commit snapshots made from a real card to a public repository (see .gitignore: local/).
'use strict';
process.env.TZ = process.env.TZ || 'Europe/Warsaw';
const fs = require('fs'), path = require('path');
const root = path.resolve(__dirname, '..');
const Tacho = require(path.join(root, 'assets/engine.js'));
const Shifts = require(path.join(root, 'assets/shifts.js'));

// Same rule as timeFromName() in assets/app.js: card_YYYYMMDD_HHmm.ddd, local time, +59.999 s.
function timeFromName(name) {
  const m = /card_(\d{4})(\d\d)(\d\d)_(\d\d)(\d\d)/.exec(name || ''); if (!m) return null;
  const t = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime();
  return Number.isFinite(t) ? t + 59999 : null;
}

function run(file, atMs) {
  const bytes = new Uint8Array(fs.readFileSync(file));
  const p = Tacho.parseDDD(bytes);
  const dl = Number.isFinite(atMs) ? atMs : timeFromName(path.basename(file));
  const M = Shifts.mergeFiles([{ days: p.days, downloadedAt: dl || null, dlSource: dl ? 'name' : null, order: 0 }]);
  const tl = Shifts.timeline(M.days, M.downloadedAt);
  const A = Shifts.analyze(tl);
  const viol = A.issues.filter(i => i.level === 'violation');
  const since = tl.end - 28 * 1440;
  return {
    format: 'tachotrace-baseline/1',
    sourceCommit: '27d5458',
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    meta: {
      generation: p.generation, dayCount: p.days.length, first: p.days[0].date, last: p.days[p.days.length - 1].date,
      downloadedAtMs: M.downloadedAt, dlSource: M.dlSource, tlEnd: tl.end, endKnown: tl.endKnown
    },
    counts: {
      shifts: A.shifts.length, rests: A.rests.length, weeks: A.weeks.length, issues: A.issues.length,
      violationsAll: viol.length, violations28d: viol.filter(i => i.at >= since).length
    },
    ...toPlain(A)
  };
}

// Shifts, rests, weeks and issues cross-reference each other (shift.restAfter <-> rest.before, shared issue objects).
// Each such object is expanded once, at its own place in the top-level array; every other encounter becomes {$ref:'#s3'}.
function toPlain(A) {
  const ids = new Map();
  [['s', A.shifts], ['r', A.rests], ['w', A.weeks], ['i', A.issues]].forEach(([p, arr]) => arr.forEach((o, n) => { if (!ids.has(o)) ids.set(o, '#' + p + n); }));
  const ser = (v, own) => {
    if (v === null || typeof v !== 'object') return v;
    if (ids.has(v) && v !== own) return { $ref: ids.get(v) };
    if (Array.isArray(v)) return v.map(x => ser(x));
    const o = {}; for (const k of Object.keys(v)) o[k] = ser(v[k]); return o;
  };
  const top = arr => arr.map(o => { const r = {}; for (const k of Object.keys(o)) r[k] = ser(o[k]); return r; });
  return { shifts: top(A.shifts), rests: top(A.rests), weeks: top(A.weeks), issues: top(A.issues), state: ser(A.state) };
}

// baseline must be a SUBSET of current: every key/value in baseline exists and is equal in current;
// objects may gain new keys, arrays must keep length and order.
function subsetDiff(base, cur, at, out) {
  if (base === null || typeof base !== 'object') { if (base !== cur) out.push(`${at}: ${JSON.stringify(base)} -> ${JSON.stringify(cur)}`); return; }
  if (Array.isArray(base)) {
    if (!Array.isArray(cur)) { out.push(`${at}: array -> ${typeof cur}`); return; }
    if (base.length !== cur.length) out.push(`${at}: length ${base.length} -> ${cur.length}`);
    for (let i = 0; i < Math.min(base.length, cur.length); i++) subsetDiff(base[i], cur[i], `${at}[${i}]`, out);
    return;
  }
  if (cur === null || typeof cur !== 'object') { out.push(`${at}: object -> ${JSON.stringify(cur)}`); return; }
  for (const k of Object.keys(base)) {
    if (!(k in cur)) out.push(`${at}.${k}: missing`); else subsetDiff(base[k], cur[k], `${at}.${k}`, out);
  }
}

const loc = min => new Date(min * 60000).toLocaleString('ru-RU', { timeZone: process.env.TZ, weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const hm = m => Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0');

function readable(S) {
  const L = [];
  L.push(`TZ ${S.tz}; выкачка ${loc(Math.floor(S.meta.downloadedAtMs / 60000))} (${S.meta.dlSource}); ${S.meta.dayCount} суток ${S.meta.first}..${S.meta.last}; ${S.meta.generation}`);
  L.push(`смен ${S.counts.shifts}, отдыхов ${S.counts.rests}, недель ${S.counts.weeks}; нарушений: ${S.counts.violations28d} за 28 дн, ${S.counts.violationsAll} всего; issues всего ${S.counts.issues}`);
  const last = S.shifts[S.shifts.length - 1];
  if (last) L.push(`последняя смена: ${loc(last.start)} -> ${loc(last.end)} (${hm(last.end - last.start)})`);
  for (const i of S.issues) L.push(`  [${i.level}] ${i.code} @ ${loc(i.at)}: ${i.text}`);
  const st = S.state || {};
  L.push(`state.mode=${st.mode}` + (st.restStart != null ? `; отдых с ${loc(st.restStart)}, на выкачку ${hm(st.restSoFar)}` : '') + (st.weeklyAt != null ? `; weeklyAt ${loc(st.weeklyAt)}` : ''));
  return L.join('\n');
}

function main() {
  const a = process.argv.slice(2), file = a.find(x => !x.startsWith('--'));
  const opt = n => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : null; };
  if (!file) { console.error('usage: node tools/baseline.js <card.ddd> [--out f.json] [--check f.json] [--at ms]'); process.exit(2); }
  const S = run(file, opt("--at") ? +opt("--at") : NaN);
  const out = opt('--out'), chk = opt('--check');
  if (out) { fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true }); fs.writeFileSync(out, JSON.stringify(S, null, 1) + '\n'); }
  console.log(readable(S));
  if (chk) {
    const base = JSON.parse(fs.readFileSync(chk, 'utf8')), diffs = [];
    if (base.tz !== S.tz) diffs.push(`tz: ${base.tz} -> ${S.tz}`);
    for (const k of ['meta', 'counts', 'shifts', 'rests', 'weeks', 'issues', 'state']) subsetDiff(base[k], S[k], k, diffs);
    if (diffs.length) { console.log(`\nBASELINE MISMATCH (${diffs.length}):`); diffs.slice(0, 40).forEach(d => console.log('  ' + d)); process.exit(1); }
    console.log('\nBASELINE OK: all baseline values unchanged (new fields allowed)');
  }
}
main();
