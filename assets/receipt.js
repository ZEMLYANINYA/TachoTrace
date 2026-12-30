'use strict';
// Conservative parser for OCR text from DKV/Esso and AS24. Never stores raw text, card numbers,
// terminal identifiers or guessed fields; returns an editable draft, not a Fuel record.
(function(root) {
  function folded(s) { return s.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase(); }
  const dec = '(\\d{1,4}[.,]\\s*\\d{1,3})';
  const datePattern = /\b(\d{2})[.\/-](\d{2})[.\/-](\d{4}|\d{2})\b/g;
  function localDate(m) {
    const y = m[3].length===2 ? '20'+m[3] : m[3];
    if (y<'2000'||y>'2099') return null;
    const s = y+'-'+m[2]+'-'+m[1];
    const d = new Date(s+'T00:00:00Z');
    return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===s?s:null;
  }
  function num(s, max, zero=false) {
    const n=Number(String(s).replace(/\s/g,'').replace(',','.'));
    return Number.isFinite(n)&&n<max&&(zero?n>=0:n>0)?String(n):null;
  }
  function unique(values) {return [...new Set(values.filter(x=>x!=null&&x!==''))];}
  function parse(input) {
    const lines=String(input||'').slice(0,32000).split(/\r?\n/).map(x=>x.replace(/[\u0000-\u001f\u007f]/g,' ').trim()).filter(Boolean);
    const f=lines.map(folded), whole=f.join('\n'), fields={}, warnings=[];
    const asHeads=f.map((x,i)=>/^as\s*24\s+[\p{L}]/u.test(x)?i:-1).filter(i=>i>=0);
    const fuelTypes=unique(f.flatMap(x=>[/\b(?:lkw\s+)?diesel\b|\bdie_\d+\b/.test(x)?'diesel':null,/\bad\s*blue\b|\badb_\d+\b/.test(x)?'adblue':null]));
    const allDates=[];
    for (let i=0;i<lines.length;i++) {
      for (const m of lines[i].matchAll(datePattern)) {
        const d=localDate(m);
        if(d) allDates.push({d,i});
        else warnings.push('invalidDate');
      }
    }
    const distinctDays=unique(allDates.map(x=>x.d.slice(0,10)));
    if(asHeads.length>1||fuelTypes.length>1||distinctDays.length>1) return {fields:{},warnings:['multipleReceipts'],ambiguous:true};
    const as24=asHeads.length===1 || /\bas\s*24\b/.test(whole)&&/\b(?:opt|quantity|ilosc|paragon)\b/.test(whole);
    const dkv=/\bdkv\b/.test(whole)||/\bdky\s+selection\b/.test(whole);
    if(!/\bdkv\b/.test(whole)&&dkv) warnings.push('providerUncertain');
    if(as24&&dkv) return {fields:{},warnings:['multipleReceipts'],ambiguous:true};
    if(as24) fields.provider='AS24';
    else if(dkv) fields.provider='DKV';
    else warnings.push('providerUnknown');
    if(fuelTypes.length===1) fields.type=fuelTypes[0];
    else warnings.push('typeUnknown');
    if(distinctDays.length===1) fields.localDate=distinctDays[0];
    if(!fields.localDate) warnings.push('dateUnknown');
    // Odometer is taken only from named fields (never OPT, card, terminal or pump number).
    const odos=[];
    f.forEach((s,i)=>{
      const m=s.match(/\b(?:km\s*[:=]|odometer\s+reading\s*[:=]?|(?:stan\s+)?licznika\s*[:=]|kilometerstand\s*[:=]?)\s*(\d{1,8})\b/);
      if(m) odos.push(String(Number(m[1])));
      else if((/\b(?:km\s*[:=]|odometer\s+reading\s*[:=]?|licznika\s*[:=]|kilometerstand\s*[:=]?)\s*$/.test(s)||/^km\s*[:=][^\d]*$/.test(s))&&/^\d{1,8}$/.test(f[i+1]||'')) odos.push(String(Number(f[i+1])));
    });
    const odo=unique(odos); if(odo.length===1) { fields.odometer=odo[0]; warnings.push('odometerVerify'); } else if(odo.length>1) warnings.push('odometerConflict');
    const vols=[], prices=[], totals=[];
    // AS24's quantity label, unit and number may be split into separate OCR lines.
    // Accept only a bounded, labelled sequence with an explicit litre unit and decimal.
    const quantity=new RegExp('^\\s*[*~#]?\\s*(?:quantity|quantite|[il1]\\s*[l1i]?\\s*osc|menge|lose)\\s*[:=*]?\\s*[l1|]\\s*'+dec+'\\s*[*#]?\\s*$','i');
    const zp=new RegExp('(?:\\bzp|\\bzapf\\w*)\\s*\\d{1,3}\\s+'+dec+'\\s*(?:l\\b|[\\]\\|])','i');
    const pairedVolume=new RegExp(dec+'\\s*(?:l\\b|[\\]\\|])\\s+'+dec+'\\s*(?:EUR|PLN|CZK|GBP|CHF)\\s*/','i');
    const volume=new RegExp('(?<![\\d.,])'+dec+'\\s*(?:l\\b|lit(?:er|re)s?\\b)(?!\\s*[/])','gi');
    const price=new RegExp(dec+'\\s*(EUR|PLN|CZK|GBP|CHF)\\s*/\\s*[l\\]|]','i');
    const total=new RegExp('(?:gesamtbetrag|totalbetrag|betrag\\s+(?:eur|pln|czk|gbp|chf)|\\btotal(?:\\s+amount)?)\\s*[:=]?\\s*'+dec+'(?:\\s*(EUR|PLN|CZK|GBP|CHF))?','i');
    f.forEach((s,i)=>{
      let q=null;
      for(let n=1;n<=3&&i+n<=f.length;n++){
        const candidate=f.slice(i,i+n).join(' ');
        // A complete quantity is preferred; no unrelated intervening labels/numbers.
        q=candidate.match(quantity); if(q)break;
      }
      q=q||lines[i].match(zp)||lines[i].match(pairedVolume);
      if(q) vols.push(num(q[1],2000.001));
      else if(!/(?:eur|pln|czk|gbp|chf)\s*\//i.test(s)) for(const m of s.matchAll(volume)) vols.push(num(m[1],2000.001));
      const p=lines[i].match(price); if(p) prices.push({price:num(p[1],100),currency:p[2].toUpperCase()});
      const t=lines[i].match(total);
      if(t) {
        const c=t[2]||s.match(/\b(eur|pln|czk|gbp|chf)\b/i)?.[1];
        const value=num(t[1],1000000,true);
        if(c&&value!==null) totals.push({total:value,currency:c.toUpperCase()});
      }
      // DKV item price is an explicit money amount next to product, not the unit price.
      if(/\b(?:lkw\s+diesel|ad\s*blue)\b/.test(s)) {
        const m=lines[i].match(new RegExp(dec+'\\s*(EUR|PLN|CZK|GBP|CHF)(?!\\s*/)','i'));
        if(m) totals.push({total:num(m[1],1000000,true),currency:m[2].toUpperCase()});
      }
    });
    const v=unique(vols); if(v.length===1) fields.liters=v[0]; else warnings.push(v.length?'volumeConflict':'volumeUnknown');
    const ts=unique(totals.filter(x=>x.total!==null).map(x=>JSON.stringify(x)));
    if(ts.length===1) Object.assign(fields,JSON.parse(ts[0])); else if(ts.length>1) warnings.push('totalConflict');
    const ps=unique(prices.filter(x=>x.price!==null).map(x=>JSON.stringify(x)));
    let unitPrice=ps.length===1?JSON.parse(ps[0]):null;
    if(unitPrice&&fields.liters&&fields.total&&unitPrice.currency===fields.currency&&Math.abs(Number(unitPrice.price)*Number(fields.liters)-Number(fields.total))>0.03) warnings.push('priceMismatch');
    // Only the station header, never the corporate payment-slip address underneath Kundenbeleg.
    const boundary=f.findIndex(x=>/\b(?:kundenbeleg|beleg\s*[-.]?\s*nr|rechnung|paragon|receipt|date\s*:|datum\s*:|opt\s*:)\b/.test(x));
    const headEnd=boundary<0?Math.min(lines.length,7):Math.min(boundary,8);
    const stationIndex=as24&&asHeads.length?asHeads[0]:f.findIndex((x,i)=>i<headEnd&&/\b(?:autohof|esso|shell|omv)\b/.test(x));
    const safeHeader=s=>!/[#*]{3,}|\d{7,}|(?:\d{3,}[- ]+){2,}\d{3,}/.test(s)&&!/\b(?:card|karte|karta|terminal|trace|referenz|authorization|genehmigung|beleg\s*nr)\b/i.test(s);
    if(stationIndex>=0&&stationIndex<headEnd&&safeHeader(lines[stationIndex])) {
      fields.station=lines[stationIndex].slice(0,120);
      const addr=[];
      for(let i=stationIndex+1;i<headEnd;i++){
        if(/\b(?:tel|fax|tankstellen|tankstel|tel\.|www)\b/.test(f[i]))break;
        if(/^\s*(?:esso|shell|omv)\s*$/i.test(f[i])){fields.station=(fields.station+' · '+lines[i]).slice(0,120);continue;}
        // Named street with house number and postal locality only.
        if(safeHeader(lines[i])&&(/^\s*(?:[a-z]{2}-)?\d{4,5}\s+\p{L}/u.test(f[i])||/\p{L}.*\s\d{1,4}[a-z]?\s*$/u.test(f[i])))addr.push(lines[i]);
      }
      if(addr.length)fields.address=addr.join(', ').slice(0,240);
      const country=addr.join(' ').match(/\b([A-Z]{2})-\d{4,5}\b/);
      if(country)fields.country=country[1];
    }
    // Offline verified station alias; require the station name AND corroborating
    // street/house or postal locality. Do not infer country from receipt language.
    if(as24&&stationIndex>=0&&/^as\s*24\s+meer\b/i.test(f[stationIndex])) {
      const header=f.slice(stationIndex+1,headEnd);
      const street=header.some(x=>/^amster[\p{L}\s]{0,18}straat\s+7\s*$/u.test(x));
      const postal=header.some(x=>/^2321\s+meer\s*$/i.test(x));
      if((street||postal)&&(!fields.country||fields.country==='BE')){
        fields.station='AS 24 MEER';
        fields.address='Amsterdamstraat 7, 2321 Meer';
        fields.country='BE';
      }
    }
    if(!fields.station&&!fields.address)warnings.push('placeUnknown');
    if(!fields.country)warnings.push('countryUnknown');
    return {fields,warnings:unique(warnings),unitPrice,ambiguous:false};
  }
  root.Receipt={parse};
  if(typeof module!=='undefined')module.exports=root.Receipt;
})(typeof globalThis!=='undefined'?globalThis:this);
