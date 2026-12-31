'use strict';
let renderFuel;
(function () {
  const ids = {plate:'Plate',localDate:'Date',type:'Type',liters:'Liters',provider:'Provider',odometer:'Odo',station:'Station',address:'Address',country:'Country',total:'Total',currency:'Currency',lat:'Lat',lon:'Lon',note:'Note'};
  const f = name => $('fuel' + name);
  let rows = [], unavailable = false, editing = null, gps = null, gpsPending = false, exportPending = false, exportCsv = null, shownFuel = 40;
  const say = (id, key) => UI.say('fuel' + id, key ? () => T('fuel.' + key) : null);
  const knownError = e => I18n.has('fuel.' + e.message) ? e.message : 'storage';
  let fuelSession=Fuel.open(localStorage);
  rows=fuelSession.state.rows;unavailable=!!fuelSession.error;
  function localNow() {
    const d = new Date();
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0,10);
  }
  function latest() { return Fuel.filter(rows, '', '', '')[0]; }
  let baseline=null;
  function draftSnapshot(){return JSON.stringify([...Object.entries(ids).filter(([k])=>k!=='plate').map(([,id])=>f(id).value),f('Full').checked]);}
  function reset() {
    window.FleetReceipt?.clearDiagnostic();
    const last = latest();
    editing = null; gps = null; gpsPending = false; say('GPSStatus', null);
    for (const [k, elId] of Object.entries(ids)) f(elId).value = k === 'plate' ? (last?.plate || '') : k === 'localDate' ? localNow() : k === 'type' ? 'diesel' : k === 'provider' ? (last?.provider || 'other') : '';
    f('Full').checked = false; f('Cancel').hidden = true; f('FormTitle').setAttribute('data-i18n','fuel.add'); f('FormTitle').textContent = T('fuel.add');
    f('GPS').disabled = unavailable;
    f('Full').disabled = false; baseline=draftSnapshot();
  }
  function edit(r) {
    if (gpsPending || unavailable) return;
    window.FleetReceipt?.clearDiagnostic();
    editing = r.id; const x = Fuel.input(r); gps = x.gps;
    for (const [k, id] of Object.entries(ids)) f(id).value = k==='localDate' ? x[k].slice(0,10) : (x[k] ?? '');
    f('Full').checked = x.full; f('Full').disabled = false;
    f('Cancel').hidden = false; f('FormTitle').setAttribute('data-i18n','fuel.edit'); f('FormTitle').textContent = T('fuel.edit');
    say('Status', null); say('GPSStatus', gps ? 'gpsSaved' : null);
    f('FormTitle').scrollIntoView({block:'start'}); f('Plate').focus();
  }
  function persist(next) {
    if (unavailable) return false;
    try { Fuel.persist(localStorage, next); rows = next; return true; }
    catch (e) { say('Status', knownError(e)); return false; }
  }
  function selected() { return Fuel.filter(rows, f('FilterPlate').value, f('From').value, f('To').value); }
  function rebuildPlates() {
    const sel = f('FilterPlate'), old = sel.value;
    sel.replaceChildren();
    const opt = el('option', T('fuel.allPlates')); opt.value = ''; sel.append(opt);
    for (const p of [...new Set(rows.map(r => r.plate))].sort()) { const op = el('option', p); op.value = p; sel.append(op); }
    sel.value = [...sel.options].some(o => o.value === old) ? old : '';
  }
  const vol = ml => I18n.num(ml/1000, { maximumFractionDigits: 3 }) + ' L';
  renderFuel = function () {
    rebuildPlates(); const list = f('List'), sum = f('Summary'); list.replaceChildren(); sum.replaceChildren();
    LedgerRecovery.panel(sum,Fuel.KEY,fuelSession,()=>{fuelSession=Fuel.open(localStorage);rows=fuelSession.state.rows;unavailable=!!fuelSession.error;reset();});
    let data;
    try { data = selected(); } catch (e) { sum.append(el('p',T('fuel.' + knownError(e)),'error')); f('Export').disabled = true; f('More').hidden = true; return; }
    const totals = Fuel.totals(data), estimates = unavailable ? new Map() : Fuel.consumption(rows);
    sum.append(el('p', T('fuel.count', {n:data.length})), kv(T('fuel.diesel'), vol(totals.diesel)), kv('AdBlue', vol(totals.adblue)));
    for (const cur of Object.keys(totals.costs).sort()) sum.append(kv(cur, I18n.num(totals.costs[cur]/100,{minimumFractionDigits:2,maximumFractionDigits:2})));
    f('Save').disabled = unavailable || gpsPending; f('Export').disabled = !data.length || exportPending;
    if (!data.length) list.append(el('p',T('fuel.empty'),'muted'));
    for (const r of data.slice(0, shownFuel)) {
      const node = el('div', undefined, 'journal-entry');
      node.append(el('h2', r.plate + ' · ' + vol(r.ml)), el('p', r.localDate.slice(0,10) + ' · ' + (r.type === 'diesel' ? T('fuel.diesel') : 'AdBlue') + ' · ' + (r.provider === 'other' ? T('fuel.other') : r.provider)));
      if (r.station || r.address || r.country) node.append(el('p',[r.station,r.address,r.country].filter(Boolean).join(' · ')));
      if (r.odometer !== null) node.append(kv(T('fuel.odometer'),I18n.num(r.odometer)+' km'));
      if (r.cents !== null) node.append(kv(T('fuel.total'),I18n.num(r.cents/100,{minimumFractionDigits:2,maximumFractionDigits:2})+' '+r.currency));
      if (r.full) node.append(el('p',T('fuel.full'),'muted'));
      if (r.latE6 !== null) node.append(el('p',(r.latE6/1e6).toFixed(6)+', '+(r.lonE6/1e6).toFixed(6)+(r.gpsAt ? ' · '+r.gpsAt+' ±'+r.accuracyM+' m' : ''),'muted'));
      const c = estimates.get(r.id); if (c) node.append(kv(T('fuel.estimate'),I18n.num(c.l100,{maximumFractionDigits:2})+' L/100 km · '+I18n.num(c.km)+' km'));
      if (r.note) node.append(el('p',r.note));
      const buttons = el('div',undefined,'filebuttons'), e = el('button',T('common.edit')), d = el('button',T('common.delete'));
      e.disabled = d.disabled = unavailable || gpsPending; e.onclick = () => edit(r);
      d.onclick = async () => { if (await UI.confirm(T('fuel.deleteConfirm'),T('common.delete'))) { if (persist(rows.filter(x => x.id !== r.id))) { if (editing === r.id) reset(); say('Status','deleted'); renderFuel(); } } };
      buttons.append(e,d); node.append(buttons); list.append(node);
    }
    f('More').hidden = data.length <= shownFuel;
  };
  // Full-tank status is valid for both diesel and AdBlue.
  f('Lat').oninput = f('Lon').oninput = () => { gps = null; say('GPSStatus', null); };
  f('Cancel').onclick = () => { if (gpsPending) return; reset(); say('Status',null); renderFuel(); };
  f('Save').onclick = async () => {
    if (unavailable || gpsPending) return;
    try {
      const x = Object.fromEntries(Object.entries(ids).map(([k,id]) => [k,f(id).value]));
      // Preserve a legacy timestamp on edits if the date was not changed.
      const old = rows.find(r=>r.id===editing);
      if(old && old.localDate.slice(0,10)===x.localDate) x.localDate=old.localDate;
      x.full = f('Full').checked; x.gps = gps;
      const id = editing || (Date.now().toString(36) + '-' + Array.from(crypto.getRandomValues(new Uint32Array(2)), n => n.toString(36)).join('-'));
      const r = Fuel.normalize(x,id);
      if (Fuel.duplicate(rows,r)) throw Error('duplicate');
      if (Fuel.possibleDuplicate(rows,r)) {
        f('Save').disabled=true;
        const yes=await UI.confirm(T('receipt.duplicateWarning'),T('fuel.save'));
        f('Save').disabled=false;
        if(!yes)return;
        if(Fuel.duplicate(rows,r))throw Error('duplicate');
      }
      const other = Fuel.odometerIssue(rows,r);
      if (other) {
        f('Save').disabled=true;
        const yes=await UI.confirm(T('fuel.odometerSuspect',{value:r.odometer,other:other.odometer,date:other.localDate.slice(0,10)}),T('fuel.save'));
        f('Save').disabled=false;
        if(!yes)return;
        if(Fuel.duplicate(rows,r))throw Error('duplicate');
      }
      if (persist([...rows.filter(x => x.id !== id),r])) { reset(); say('Status','saved'); renderFuel(); }
    } catch (e) { say('Status',knownError(e)); }
  };
  for (const id of ['FilterPlate','From','To']) f(id).onchange = () => { shownFuel = 40; renderFuel(); };
  f('More').onclick = () => { shownFuel += 40; renderFuel(); };
  f('GPS').onclick = () => {
    if (unavailable || gpsPending) return;
    gpsPending = true; f('GPS').disabled = true; say('GPSStatus','gpsWaiting'); renderFuel();
    // Exact, navigation-only native commands; no general-purpose JS interface.
    location.href = 'tachotrace://fuel-location';
  };
  f('Export').onclick = () => {
    if (exportPending) return;
    try {
      exportCsv = Fuel.csv(selected()); exportPending = true; say('ExportStatus','exportWaiting'); renderFuel();
      location.href = 'tachotrace://fuel-export';
    } catch (e) { exportCsv = null; exportPending = false; say('ExportStatus',knownError(e)); renderFuel(); }
  };
  // Called by native evaluation, only from the fixed local bundle.
  window.FleetFuel = {
    applyReceipt: async fields => {
      if (unavailable || gpsPending || editing) return false;
      const before=draftSnapshot();
      if(before!==baseline && !await UI.confirm(T('receipt.replaceDraft'),T('receipt.replace')))return false;
      if(unavailable||gpsPending||editing||draftSnapshot()!==before)return false;
      const plate=f('Plate').value;
      reset();
      // OCR creates a new draft. Unknown date/type must stay empty, not today/diesel.
      for (const [k,id] of Object.entries(ids)) f(id).value = k==='plate' ? plate : k==='provider' ? (fields.provider || 'other') : k==='note' || k==='lat' || k==='lon' ? '' : (fields[k] || '');
      f('Full').checked=false; f('Full').disabled=false;
      say('Status',null); renderFuel();
      return true;
    },
    exportData: () => exportPending ? exportCsv : null,
    exportLength: () => exportPending ? exportCsv.length : -1,
    exportChunk: (start, end) => exportPending && Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end <= exportCsv.length && end - start <= 16384 ? exportCsv.slice(start, end) : null,
    exportResult: status => {
      if (!exportPending) return;
      exportPending = false; exportCsv = null;
      say('ExportStatus', ['exportSaved','exportCancelled','exportFailed'].includes(status) ? status : 'exportFailed'); renderFuel();
    },
    locationResult: (status, lat, lon, accuracy, at) => {
      if (!gpsPending) return;
      gpsPending = false; f('GPS').disabled = unavailable;
      if (status === 'gpsSaved' && [lat,lon,accuracy,at].every(Number.isFinite) && Math.abs(lat)<=90 && Math.abs(lon)<=180 && accuracy>=0) {
        gps = {latE6: Math.round(lat*1e6), lonE6: Math.round(lon*1e6), accuracy, at};
        f('Lat').value = (gps.latE6/1e6).toFixed(6); f('Lon').value = (gps.lonE6/1e6).toFixed(6);
      } else if (status === 'gpsSaved') status = 'gpsFailed';
      say('GPSStatus',['gpsSaved','gpsDenied','gpsDisabled','gpsFailed','gpsCancelled'].includes(status) ? status : 'gpsFailed'); renderFuel();
    }
  };
  reset(); renderFuel();
})();
