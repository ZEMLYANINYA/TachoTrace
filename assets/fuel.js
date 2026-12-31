'use strict';
// Pure fuel ledger. Volumes are integer millilitres, amounts integer cents; no card numbers.
(function (root) {
  const TYPES = ['diesel', 'adblue'], PROVIDERS = ['DKV', 'AS24', 'Shell', 'OMV', 'other'];
  const KEY = 'tachotrace-fleet-fuel-v1', MAX = 5000;
  const fail = k => { throw new Error(k); };
  function text(v, max) {
    const s = String(v == null ? '' : v).trim();
    if (s.length > max || /[\u0000-\u001f\u007f]/.test(s)) fail('invalidText');
    return s;
  }
  function decimal(v, digits, min, max, key, optional = false) {
    const s = String(v == null ? '' : v).trim().replace(',', '.');
    if (!s && optional) return null;
    if (!new RegExp('^-?\\d+(?:\\.\\d{1,' + digits + '})?$').test(s)) fail(key);
    const n = Math.round(Number(s) * 10 ** digits);
    if (!Number.isSafeInteger(n) || n < min || n > max) fail(key);
    return n;
  }
  function date(v) {
    const s = text(v, 16);
    if (!/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d)?$/.test(s) || s.slice(0,10) < '2000-01-01' || s.slice(0,10) > '2099-12-31') fail('invalidDate');
    const d = new Date(s.length===10 ? s+'T00:00:00Z' : s+':00Z');
    if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0,s.length) !== s) fail('invalidDate');
    return s;
  }
  function normalize(x, id) {
    if(typeof id!=='string'||!/^[a-zA-Z0-9-]{1,80}$/.test(id))fail('storage');
    const plate = text(x.plate, 24).toUpperCase();
    if (!plate || plate.length > 24 || !/^[\p{L}\p{N}][\p{L}\p{N} -]*$/u.test(plate)) fail('invalidPlate');
    const localDate = date(x.localDate);
    if (!TYPES.includes(x.type) || !PROVIDERS.includes(x.provider)) fail('invalidType');
    const ml = decimal(x.liters, 3, 1, 2000000, 'invalidLiters');
    const odoStr = String(x.odometer == null ? '' : x.odometer).trim();
    if (odoStr && (!/^\d{1,8}$/.test(odoStr) || Number(odoStr) > 99999999)) fail('invalidOdo');
    const odometer = odoStr ? Number(odoStr) : null;
    const station = text(x.station, 120), address = text(x.address, 240), country = text(x.country, 2).toUpperCase();
    if (country && !/^[A-Z]{2}$/.test(country)) fail('invalidCountry');
    const cents = decimal(x.total, 2, 0, 99999999, 'invalidTotal', true), currency = text(x.currency, 3).toUpperCase();
    if ((cents !== null && !/^[A-Z]{3}$/.test(currency)) || (cents === null && currency)) fail('invalidCurrency');
    const latE6 = decimal(x.lat, 6, -90000000, 90000000, 'invalidGPS', true),
      lonE6 = decimal(x.lon, 6, -180000000, 180000000, 'invalidGPS', true);
    if ((latE6 === null) !== (lonE6 === null)) fail('invalidGPS');
    if (!station && !address && latE6 === null) fail('invalidPlace');
    let gpsAt = null, accuracyM = null;
    if (latE6 !== null && x.gps && Number.isFinite(x.gps.at) && Number.isFinite(x.gps.accuracy) && x.gps.accuracy >= 0 &&
        x.gps.latE6 === latE6 && x.gps.lonE6 === lonE6 && x.gps.at > 0 && x.gps.at <= 8640000000000000) {
      gpsAt = new Date(x.gps.at).toISOString(); accuracyM = Math.round(x.gps.accuracy);
    }
    return { id, plate, localDate, type: x.type, ml, provider: x.provider, odometer, station, address, country,
      cents, currency, full: x.full === true, latE6, lonE6, gpsAt, accuracyM, note: text(x.note, 500) };
  }
  function input(r) {
    return { plate: r.plate, localDate: r.localDate, type: r.type, liters: String(r.ml / 1000), provider: r.provider,
      odometer: r.odometer, station: r.station, address: r.address, country: r.country, total: r.cents === null ? '' : (r.cents / 100).toFixed(2), currency: r.currency,
      full: r.full, lat: r.latE6 === null ? '' : String(r.latE6 / 1e6), lon: r.lonE6 === null ? '' : String(r.lonE6 / 1e6),
      gps: r.gpsAt ? {at: Date.parse(r.gpsAt), accuracy: r.accuracyM, latE6: r.latE6, lonE6: r.lonE6} : null, note: r.note };
  }
  const recovery=typeof module!=='undefined'?require('./ledger_recovery'):root.LedgerRecovery;
  function open(storage){
    return recovery.inspect(storage,KEY,'rows',()=>({version:1,rows:[]}),
      v=>v&&v.version===1&&Array.isArray(v.rows)&&v.rows.length<=MAX,r=>{
      if(typeof r.id!=='string'||!/^[a-zA-Z0-9-]{1,80}$/.test(r.id))fail('storage');
      const clean=normalize(input(r),r.id);
      for(const k of Object.keys(clean))if(clean[k]!==r[k])fail('storage');
      return clean;
    });
  }
  function load(storage){const s=open(storage);if(s.error)fail('storage');return s.state.rows;}
  function persist(storage, rows) {
    if (rows.length > MAX) fail('limit');
    storage.setItem(KEY, JSON.stringify({version: 1, rows}));
  }
  function duplicate(rows, r) {
    const fields = ['plate','localDate','type','ml','provider','odometer','station','address','country','cents','currency','full','latE6','lonE6','note'];
    return rows.some(x => x.id !== r.id && fields.every(k => x[k] === r[k]));
  }
  function possibleDuplicate(rows,r) {
    return rows.some(x=>x.id!==r.id&&x.plate===r.plate&&x.type===r.type&&x.ml===r.ml&&x.localDate.slice(0,10)===r.localDate.slice(0,10));
  }
  // Advisory only: compare with other fills of the same vehicle. Never blocks or corrects.
  const KM_PER_DAY = 2000; // above what a double crew can drive
  function odometerIssue(rows, r) {
    if (r.odometer === null) return null;
    const day = x => Date.parse(x.localDate.slice(0,10) + 'T00:00:00Z') / 86400000;
    let worst = null;
    for (const x of rows) {
      if (x.id === r.id || x.plate !== r.plate || x.odometer === null) continue;
      const days = day(r) - day(x), km = r.odometer - x.odometer;
      // Same day has no reliable order, so only the size of the difference counts there.
      if ((days > 0 && km < 0) || (days < 0 && km > 0) || Math.abs(km) > Math.max(1, Math.abs(days)) * KM_PER_DAY) {
        if (!worst || Math.abs(days) < Math.abs(day(r) - day(worst))) worst = x;
      }
    }
    return worst;
  }
  function sorted(rows) { return rows.slice().sort((a,b) => a.localDate.localeCompare(b.localDate) || a.id.localeCompare(b.id)); }
  function filter(rows, plate, from, to) {
    if (from && to && from > to) fail('invalidPeriod');
    return sorted(rows.filter(r => (!plate || r.plate === plate) && (!from || r.localDate.slice(0,10) >= from) && (!to || r.localDate.slice(0,10) <= to))).reverse();
  }
  function totals(rows) {
    const out = {diesel: 0, adblue: 0, costs: Object.create(null)};
    for (const r of rows) { out[r.type] += r.ml; if (r.cents !== null) out.costs[r.currency] = (out.costs[r.currency] || 0) + r.cents; }
    return out;
  }
  // Full-to-full estimate per diesel vehicle. Reject ambiguous timestamps, missing odometers on full fills, non-increasing/reversed odometers.
  function consumption(rows) {
    const result = new Map(), groups = new Map();
    for (const r of sorted(rows.filter(x => x.type === 'diesel'))) {
      if (!groups.has(r.plate)) groups.set(r.plate, []);
      groups.get(r.plate).push(r);
    }
    for (const group of groups.values()) {
      let start = null, sum = 0, bad = false, prev = null, lastOdo = null;
      for (let i=0; i<group.length; i++) {
        const r = group[i];
        const ambiguousOrder = (a,b) => a && b && (a.localDate === b.localDate ||
          ((a.localDate.length===10||b.localDate.length===10) && a.localDate.slice(0,10)===b.localDate.slice(0,10)));
        const tie = ambiguousOrder(prev,r) || ambiguousOrder(r,group[i+1]);
        if (start) {
          sum += r.ml;
          if (tie || (r.odometer !== null && lastOdo !== null && r.odometer < lastOdo)) bad = true;
        }
        if (r.full) {
          if (start && !bad && !tie && r.odometer !== null && r.odometer > start.odometer)
            result.set(r.id, {km: r.odometer - start.odometer, l100: (sum / 1000) * 100 / (r.odometer - start.odometer)});
          start = !tie && r.odometer !== null ? r : null;
          lastOdo = start ? r.odometer : null; sum = 0; bad = false;
        } else if (r.odometer !== null) lastOdo = r.odometer;
        prev = r;
      }
    }
    return result;
  }
  // CSV text fields are quoted and neutralized against spreadsheet formula injection.
  function cell(v) {
    let s = v == null ? '' : String(v);
    if (/^\s*[=+\-@]/.test(s) || /^[\t\r\n]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }
  function csv(rows) {
    const header = ['id','vehicle_plate','receipt_local_date','fuel_type','liters','card_provider','odometer_km','station','address','country','total','currency','full_tank','latitude','longitude','gps_fix_utc','gps_accuracy_m','note'];
    const lines = rows.map(r => [cell(r.id),cell(r.plate),cell(r.localDate.slice(0,10)),cell(r.type),(r.ml/1000).toFixed(3),cell(r.provider),r.odometer ?? '',cell(r.station),cell(r.address),cell(r.country),r.cents === null ? '' : (r.cents/100).toFixed(2),cell(r.currency),r.full ? '1' : '0',r.latE6 === null ? '' : (r.latE6/1e6).toFixed(6),r.lonE6 === null ? '' : (r.lonE6/1e6).toFixed(6),cell(r.gpsAt),r.accuracyM ?? '',cell(r.note)].join(','));
    return '\uFEFF' + [header.join(','), ...lines].join('\r\n') + '\r\n';
  }
  root.Fuel = {KEY, MAX, normalize, input, open, load, persist, duplicate, possibleDuplicate, odometerIssue, filter, totals, consumption, csv};
  if (typeof module !== 'undefined') module.exports = root.Fuel;
})(typeof globalThis !== 'undefined' ? globalThis : this);
