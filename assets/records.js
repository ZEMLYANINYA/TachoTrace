/* TachoLab: places and vehicles from a driver-card download. Pure logic, no DOM, no network.
   Reads two elementary files from the same TLV chain as engine.js (tag16, type8, length16, data):
     0x0505 EF_VehiclesUsed      type 0 = Gen1, type 2 = Gen2
     0x0506 EF_Places            type 0 = Gen1, type 2 = Gen2

   SOURCES (Regulation (EU) 2016/799, Annex 1C, Appendix 1 "Data dictionary"):
     2.37 CardVehicleRecord  2.38 CardVehiclesUsed  2.27 CardPlaceDailyWorkPeriod  2.117 PlaceRecord
     2.80 GNSSPlaceRecord    2.76 GeoCoordinates    2.113 OdometerShort            2.101 NationNumeric
   Cross-checked for sizes/order with an independent open-source decoder (tachoparser) and with docs/EVIDENCE_DETECTOR_SPEC.md.

   LAYOUT (bytes)
     CardVehiclesUsed  = pointer(2) + N * record;  record G1 = odoBegin(3) odoEnd(3) firstUse(4) lastUse(4) nation(1) codePage(1) number(13) counter(2) = 31;
                         G2 adds VIN(17) = 48.
     CardPlaceDailyWorkPeriod = pointer(1 or 2) + N * record;  record G1 = entryTime(4) entryType(1) country(1) region(1) odometer(3) = 10;
                         G2 adds GNSSPlaceRecord = time(4) accuracy(1) latitude(3) longitude(3) = 11, so 21.
   The pointer width is not guessed: it is (block length mod record size) and must be 1 or 2 (places) / 2 (vehicles).
   GeoCoordinates: signed 24-bit integer, a multiple (x10) of +-DDMM.M (latitude) / +-DDDMM.M (longitude); 0x7FFFFF = unknown.
   The text of the regulation does not say which sign is which hemisphere; + = north / east is used here (checked against
   real points in the project spec, but NOT against the regulation text).

   NOT VERIFIED (deliberately not interpreted): the value table of EntryTypeDailyWorkPeriod (begin/end, manual entry...) exists only
   as images in the official text. The raw code is returned as `type` and the UI shows it as a number. */
(function (root) {
  'use strict';
  const MIN_TIME = Date.UTC(1997, 0, 1) / 1000;
  const fail = s => { throw new Error(s); };

  /* NationNumeric -> NationAlpha, from the JRC digital tachograph laboratory list (https://dtc.jrc.ec.europa.eu/dtc_nation_codes.php.html,
     read 2026-12-18). Anything not listed is shown as its hex code, never guessed. */
  const NATION_SOURCE = 'JRC DTC nation codes list, read 2026-12-18';
  const NATION = Object.freeze({
    0x01: ['A', 'Austria'], 0x02: ['AL', 'Albania'], 0x03: ['AND', 'Andorra'], 0x04: ['ARM', 'Armenia'], 0x05: ['AZ', 'Azerbaijan'],
    0x06: ['B', 'Belgium'], 0x07: ['BG', 'Bulgaria'], 0x08: ['BIH', 'Bosnia Herzegovina'], 0x09: ['BY', 'Belarus'], 0x0A: ['CH', 'Switzerland'],
    0x0B: ['CY', 'Cyprus'], 0x0C: ['CZ', 'Czech Republic'], 0x0D: ['D', 'Germany'], 0x0E: ['DK', 'Denmark'], 0x0F: ['E', 'Spain'],
    0x10: ['EST', 'Estonia'], 0x11: ['F', 'France'], 0x12: ['FIN', 'Finland'], 0x13: ['FL', 'Liechtenstein'], 0x14: ['FR', 'Faroe Islands (no longer in use)'],
    0x15: ['UK', 'United Kingdom'], 0x16: ['GE', 'Georgia'], 0x17: ['GR', 'Greece'], 0x18: ['H', 'Hungary'], 0x19: ['HR', 'Croatia'],
    0x1A: ['I', 'Italy'], 0x1B: ['IRL', 'Ireland'], 0x1C: ['IS', 'Iceland'], 0x1D: ['KZ', 'Kazakhstan'], 0x1E: ['L', 'Luxembourg'],
    0x1F: ['LT', 'Lithuania'], 0x20: ['LV', 'Latvia'], 0x21: ['M', 'Malta'], 0x22: ['MC', 'Monaco'], 0x23: ['MD', 'Moldova'],
    0x24: ['MK', 'North Macedonia'], 0x25: ['N', 'Norway'], 0x26: ['NL', 'Netherlands'], 0x27: ['P', 'Portugal'], 0x28: ['PL', 'Poland'],
    0x29: ['RO', 'Romania'], 0x2A: ['RSM', 'San Marino'], 0x2B: ['RUS', 'Russia'], 0x2C: ['S', 'Sweden'], 0x2D: ['SK', 'Slovakia'],
    0x2E: ['SLO', 'Slovenia'], 0x2F: ['TM', 'Turkmenistan'], 0x30: ['TR', 'Turkiye'], 0x31: ['UA', 'Ukraine'], 0x32: ['V', 'Vatican City'],
    0x33: ['YU', 'Yugoslavia (no longer in use)'], 0x34: ['MNE', 'Montenegro'], 0x35: ['SRB', 'Serbia'], 0x36: ['UZ', 'Uzbekistan'],
    0x37: ['TJ', 'Tajikistan'], 0x38: ['KG', 'Kyrgyz Republic'], 0xFD: ['EC', 'European Community'], 0xFE: ['EUR', 'Rest of Europe'], 0xFF: ['WLD', 'Rest of the World']
  });
  const nation = c => { const n = NATION[c]; return { code: c, alpha: n ? n[0] : null, name: n ? n[1] : null }; };

  const u16 = (b, p) => b[p] * 256 + b[p + 1];
  const u24 = (b, p) => b[p] * 65536 + b[p + 1] * 256 + b[p + 2];
  const u32 = (b, p) => b[p] * 16777216 + b[p + 1] * 65536 + b[p + 2] * 256 + b[p + 3];
  const s24 = (b, p) => { const v = u24(b, p); return v >= 0x800000 ? v - 0x1000000 : v; };
  const validTime = s => s >= MIN_TIME && s !== 0xFFFFFFFF; // an empty slot is all zeros or all 0xFF
  const printable = (b, p, n) => { let s = ''; for (let i = 0; i < n; i++) { const c = b[p + i]; s += c >= 32 && c < 127 ? String.fromCharCode(c) : c === 0 ? '' : '?'; } return s.trim(); };

  // GeoCoordinates pair -> degrees. null for "unknown"; {bad:true} when the digits are not DDMM.M (minutes >= 60 or out of range).
  function coordinate(raw, isLon) {
    if (raw === 0x7FFFFF) return { raw, deg: null, unknown: true };
    const a = Math.abs(raw), deg = Math.floor(a / 1000), minTenths = a % 1000, minutes = minTenths / 10;
    if (minutes >= 60 || deg > (isLon ? 180 : 90)) return { raw, deg: null, bad: true };
    return { raw, deg: (raw < 0 ? -1 : 1) * (deg + minutes / 60) };
  }
  function gnss(b, p) {
    const t = u32(b, p);
    if (t === 0 && b[p + 4] === 0 && u24(b, p + 5) === 0 && u24(b, p + 8) === 0) return null; // fully empty
    const lat = coordinate(s24(b, p + 5), false), lon = coordinate(s24(b, p + 8), true);
    const ok = Number.isFinite(lat.deg) && Number.isFinite(lon.deg);
    return { t: validTime(t) ? Math.floor(t / 60) : null, accuracy: b[p + 4], lat: ok ? lat.deg : null, lon: ok ? lon.deg : null, known: ok, bad: !!(lat.bad || lon.bad) };
  }

  function blocksOf(bytes) {
    const out = []; let i = 0;
    while (i < bytes.length) {
      if (i + 5 > bytes.length) fail('Усечённый заголовок блока');
      const tag = bytes[i] * 256 + bytes[i + 1], kind = bytes[i + 2], len = bytes[i + 3] * 256 + bytes[i + 4];
      if (i + 5 + len > bytes.length) fail('Усечённый блок');
      out.push({ tag, kind, off: i + 5, len }); i += 5 + len;
      if (out.length > 10000) fail('Слишком много блоков');
    }
    return out;
  }
  // pointer(ptrOk) + N * rec; the pointer width follows from the length, not from a guess
  function shape(len, rec, ptrOk, what) {
    const ptr = len % rec;
    if (!ptrOk.includes(ptr)) fail(what + ': длина блока ' + len + ' не сходится с записью ' + rec + ' Б');
    return { ptr, n: (len - ptr) / rec };
  }

  function vehicles(bytes, blk) {
    const g2 = blk.kind === 2, rec = g2 ? 48 : 31, { ptr, n } = shape(blk.len, rec, [2], 'Транспортные средства');
    const base = blk.off, out = [];
    for (let k = 0; k < n; k++) {
      const p = base + ptr + k * rec, first = u32(bytes, p + 6), last = u32(bytes, p + 10);
      if (!validTime(first) || !validTime(last) || last < first) continue;
      const r = { first: Math.floor(first / 60), last: Math.floor(last / 60), odoBegin: u24(bytes, p), odoEnd: u24(bytes, p + 3),
        nation: nation(bytes[p + 14]), plate: printable(bytes, p + 16, 13), counter: u16(bytes, p + 29), vin: g2 ? printable(bytes, p + 31, 17) : null, gen: g2 ? 2 : 1 };
      if (r.odoEnd < r.odoBegin) r.odoBad = true;
      out.push(r);
    }
    return out;
  }
  function places(bytes, blk) {
    const g2 = blk.kind === 2, rec = g2 ? 21 : 10, { ptr, n } = shape(blk.len, rec, [1, 2], 'Места');
    const base = blk.off, out = [];
    for (let k = 0; k < n; k++) {
      const p = base + ptr + k * rec, t = u32(bytes, p);
      if (!validTime(t)) continue;
      out.push({ t: Math.floor(t / 60), type: bytes[p + 4], country: nation(bytes[p + 5]), region: bytes[p + 6], odo: u24(bytes, p + 7), gnss: g2 ? gnss(bytes, p + 10) : null, gen: g2 ? 2 : 1 });
    }
    return out;
  }

  /* Gen2 data wins over Gen1 for the same file (the Gen2 records are supersets). */
  function parse(bytes) {
    const res = { vehicles: [], places: [], notes: [] };
    if (!(bytes instanceof Uint8Array)) return res;
    let blocks; try { blocks = blocksOf(bytes); } catch (e) { res.notes.push(e.message); return res; }
    for (const [tag, fn, key] of [[0x0505, vehicles, 'vehicles'], [0x0506, places, 'places']]) {
      const g2 = blocks.find(b => b.tag === tag && b.kind === 2), g1 = blocks.find(b => b.tag === tag && b.kind === 0);
      for (const b of [g2, g1]) {
        if (!b || res[key].length) continue;
        try { res[key] = fn(bytes, b); } catch (e) { res.notes.push(e.message); }
      }
    }
    res.vehicles.sort((x, y) => x.first - y.first); res.places.sort((x, y) => x.t - y.t);
    return res;
  }

  /* Several downloads of one card: the same record repeats; keep one per key, newest data wins on ties. */
  function merge(list) {
    const v = new Map(), p = new Map();
    for (const r of list) {
      if (!r) continue;
      for (const x of r.vehicles) { const k = x.plate + '|' + x.nation.code + '|' + x.first, o = v.get(k); if (!o || x.last >= o.last) v.set(k, x); }
      for (const x of r.places) { const k = x.t + '|' + x.type + '|' + x.country.code; if (!p.has(k) || (x.gnss && !p.get(k).gnss)) p.set(k, x); }
    }
    return { vehicles: [...v.values()].sort((a, b) => a.first - b.first), places: [...p.values()].sort((a, b) => a.t - b.t) };
  }

  const api = { parse, merge, nation, NATION, NATION_SOURCE, coordinate };
  root.Records = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
