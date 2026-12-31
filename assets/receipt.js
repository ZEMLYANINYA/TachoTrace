'use strict';
// Conservative parser for OCR text from DKV/Esso and AS24. Never stores raw text, card numbers,
// terminal identifiers or guessed fields; returns an editable draft, not a Fuel record.
(function(root) {
  function folded(s) { return s.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/ł/g,'l'); }
  const integer = "(?:\\d{1,3}(?:[ \\u00a0\\u202f.,'’]\\d{3})+|\\d{1,6})";
  const dec = '('+integer+'\\s*[.,]\\s*\\d{1,3})(?![\\d.,])';
  const datePattern = /\b(\d{2})[.\/-](\d{2})(?:[\/-]|\. ?)(\d{4}|\d{2})\b/g;
  function localDate(m) {
    const y = m[3].length===2 ? '20'+m[3] : m[3];
    if (y<'2000'||y>'2099') return null;
    const s = y+'-'+m[2]+'-'+m[1];
    const d = new Date(s+'T00:00:00Z');
    return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===s?s:null;
  }
  function num(s, max, zero=false) {
    const m=String(s).trim().match(/^(.+?)\s*([.,])\s*(\d{1,3})$/);
    if(!m)return null;
    const whole=integerValue(m[1],m[2]);
    if(whole===null)return null;
    const n=Number(whole+'.'+m[3]);
    return Number.isFinite(n)&&n<max&&(zero?n>=0:n>0)?String(n):null;
  }
  function integerValue(s,decimal=''){
    const str=String(s).trim().replace(/[\u00a0\u202f]/g,' ');
    if(/^\d{1,8}$/.test(str))return str;
    const m=str.match(/^(\d{1,3})([ .,'’])\d{3}(?:\2\d{3})*$/);
    if(!m||m[2]===decimal)return null;
    return str.split(m[2]).join('');
  }
  function unique(values) {return [...new Set(values.filter(x=>x!=null&&x!==''))];}
  // Space-grouped digits can be either thousands or a preceding item/pump number.
  // Never pick a candidate merely because the other exceeds our validation range.
  function numberOptions(raw,max,zero=false){
    const value=num(raw,Infinity,zero);
    if(value===null)return [];
    const m=String(raw).trim().match(/^\d{1,3}[ \u00a0\u202f]+([1-9]\d{2}\s*[.,]\s*\d{1,3})$/);
    if(!m)return Number(value)<max?[value]:[];
    const tail=num(m[1],Infinity,zero);
    return unique([value,tail]);
  }
  function meet(groups){
    if(!groups.length)return [];
    return unique(groups[0]).filter(v=>groups.every(g=>g.includes(v)));
  }
  const stationBrand=/^(?:autohof|esso|shell|omv|orlen|aral|bp|totalenergies|circle\s*k)(?:\s|$)/i;
  const merchantEntity=/(?:\bgmbh\b|\bag\b|\bsarl\b|\bs\.?\s*a\.?\s*$|\bsp\.?\s*z\s*o\.?\s*o\.?|\bb\.?v\.?\s*$|\bltd\b|\binc\b)/i;
  function headerPositions(lines){
    const heads=[];
    for(let i=0;i<lines.length;i++){
      if(!stationBrand.test(lines[i])||merchantEntity.test(lines[i]))continue;
      // A compound Autohof/brand heading is one station, not two receipts.
      if(heads.length&&/^autohof\b/.test(lines[heads[heads.length-1]])&&
         /^(?:esso|shell|omv|aral|bp)$/.test(lines[i])&&i===heads[heads.length-1]+1)continue;
      heads.push(i);
    }
    return heads;
  }
  function parse(input) {
    const lines=String(input||'').slice(0,32000).replace(/\bAS\s*2\+/g,'AS 24').split(/\r?\n/).map(x=>x.replace(/[\u0000-\u001f\u007f]/g,' ').trim()).filter(Boolean);
    const f=lines.map(folded), whole=f.join('\n'), fields={}, warnings=[];
    const asHeads=f.map((x,i)=>/^as\s*24\s+[\p{L}]/u.test(x)&&!/^as\s*24\s+(?:bonne|have)\b/.test(x)?i:-1).filter(i=>i>=0);
    // Diesel/AdBlue names and AS24 pump product codes are independent evidence.
    // OCR may insert punctuation/spaces or read the letter I as 1/l.
    const fuelTypes=unique(f.flatMap(x=>{
      const compact=x.replace(/[\s._:|\-]+/g,'');
      const pump=/\b(?:nr\s+dystrybut\w*|pump\s*(?:no|number)?|distribut\w*)\b/.test(x);
      return [
        /\bd[il1][e3][s5][e3][l1i]\b|\bgasoil\b|\bgazole\b/.test(x) ||
          /^(?:[*#~–—-]*d[il1]?[e3][s5][e3][l1i][*#~–—-]*)$/.test(compact) ||
          /\bd[il1]e[_\s-]*\d{1,3}\b/.test(x) ||
          (pump&&/\bd[il1]e\b/.test(x)) ? 'diesel':null,
        /\bad[\s._-]*b[l1i]ue\b/.test(x) ||
          /^(?:[*#~–—-]*adb[l1i]ue[*#~–—-]*)$/.test(compact) ||
          /\badb[_\s-]*\d{1,3}\b/.test(x) ||
          (pump&&/\badb\b/.test(x)) ? 'adblue':null
      ];
    }));
    const allDates=[];
    for (let i=0;i<lines.length;i++) {
      for (const m of lines[i].matchAll(datePattern)) {
        const d=localDate(m);
        if(d) allDates.push({d,i});
        else warnings.push('invalidDate');
      }
    }
    const distinctDays=unique(allDates.map(x=>x.d.slice(0,10)));
    const stationHeads=headerPositions(f);
    const repeated=['rechnung','kundenbeleg','paragon','receipt'].some(label=>f.filter(x=>new RegExp('^\\s*[*#]*\\s*'+label+'\\s*$').test(x)).length>1);
    // Receipt IDs can differ between a sale and its card-payment slip. Within
    // the sale section, multiple distinct IDs are evidence of multiple receipts.
    const paymentAt=f.findIndex(x=>/^\s*[*#]*\s*kundenbeleg\b/.test(x));
    const receiptIds=unique(f.slice(0,paymentAt<0?f.length:paymentAt).map(x=>x.match(/\b(?:beleg[.\s-]*nr\.?|receipt\s*(?:no\.?|number)|nr\s*paragonu)\s*[:#]?\s*([a-z0-9][a-z0-9/-]*)/i)?.[1]));
    if(asHeads.length>1||stationHeads.length>1||repeated||receiptIds.length>1||fuelTypes.length>1||distinctDays.length>1||
       (asHeads.length&&stationHeads.length)) return {fields:{},warnings:['multipleReceipts'],ambiguous:true};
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
    f.forEach((line,i)=>{
      // OCR may break the label into two rows: "Odometer" / "readi ng : 680224".
      const s=/^readi\s?ng\b/.test(line)&&/(?<![a-z])odometer$/.test(f[i-1]||'')?'odometer '+line:line;
      const m=s.match(/(?:\bkm\s*[:=]|(?<![a-z])odometer\s+readi\s?ng\s*[:=]?|\b(?:stan\s+)?licznika\s*[:=]|kilometerstand\s*[:=]?)\s*(.*)$/);
      if(m){
        const raw=(m[1].trim()||f[i+1]||'').replace(/\s*km\s*$/,'').trim();
        const v=integerValue(raw);
        if(v!==null&&v.length<=8)odos.push(String(Number(v)));
      }
    });
    const odo=unique(odos); if(odo.length===1) { fields.odometer=odo[0]; warnings.push('odometerVerify'); } else if(odo.length>1) warnings.push('odometerConflict');
    const vols=[], prices=[], totals=[], explicitTotals=[];
    // Accept OCR spacing/punctuation around a named quantity. Only AS24 may
    // use a label without a visible L, or a standalone L before a decimal.
    // Anchoring the whole row prevents pump, card and money values from leaking in.
    const label='(?:quantity|quantite|[il1]\\s*[l1i]?\\s*o\\s*[s5$§]\\s*[c(]|menge|lose)';
    const lead='^\\s*[*~#.:–—-]*\\s*', tail='\\s*[*~#.:–—-]*\\s*$';
    const unit='(?:l|[|\\]])';
    const qdec=dec;
    const quantity=new RegExp(lead+label+'\\s*[:=*~]?\\s*(?:'+unit+'\\s*)'+qdec+tail,'i');
    const asQuantity=new RegExp(lead+label+'\\s*[:=*~]?\\s*'+qdec+'(?:\\s*'+unit+')?'+tail,'i');
    const asUnit=new RegExp(lead+unit+'\\s*'+qdec+tail,'i');
    const zp=new RegExp('(?:\\bzp|\\b7p|\\bzapf\\w*|\\bpumpe?|\\bsaeule|\\bsaule|\\bnr|\\bdystrybutor\\w*)\\s*\\d{1,3}\\s+'+dec+'\\s*(?:l\\b|[\\]\\|])','i');
    const token="(?<![\\d.,'’])"+dec;
    const pairedVolume=new RegExp(token+'\\s*(?:l\\b|[\\]\\|])\\s+'+dec+'\\s*(?:EUR|PLN|CZK|GBP|CHF)\\s*/','i');
    const volume=new RegExp("(?<![\\d.,'’])"+dec+'\\s*(?:l\\b|lit(?:er|re)s?\\b)(?!\\s*[/])','gi');
    const price=new RegExp(token+'\\s*(EUR|PLN|CZK|GBP|CHF)\\s*/\\s*[l\\]|]','i');
    const total=new RegExp('(?:gesamtbetrag|totalbetrag|betrag\\s+(?:eur|pln|czk|gbp|chf)|\\btotal(?:\\s+amount)?)\\s*[:=]?\\s*'+dec+'(?:\\s*(EUR|PLN|CZK|GBP|CHF))?','i');
    f.forEach((s,i)=>{
      let q=null;
      for(let n=1;n<=4&&i+n<=f.length;n++){
        const candidate=f.slice(i,i+n).join(' ');
        // A complete quantity is preferred; no unrelated intervening labels/numbers.
        q=candidate.match(quantity)||(as24&&(candidate.match(asQuantity)||(fuelTypes.length===1 && candidate.match(asUnit)))); if(q)break;
      }
      const paired=lines[i].match(pairedVolume);
      q=q||s.match(zp)||(paired&&!/\d\s+$/.test(lines[i].slice(0,paired.index))?paired:null);
      if(q) {
        // A leading OCR '1' without an explicit unit could be a misread L.
        const opts=numberOptions(q[1],2000.001); if(opts.length)vols.push(opts);
      }
      else if(!/(?:eur|pln|czk|gbp|chf)\s*\//i.test(s)) for(const m of s.matchAll(volume)) {
        if(!/\d\s+$/.test(s.slice(0,m.index))){const opts=numberOptions(m[1],2000.001);if(opts.length)vols.push(opts);}
      }
      const p=lines[i].match(price); if(p&&!/\d\s+$/.test(lines[i].slice(0,p.index))){const opts=numberOptions(p[1],100);if(opts.length===1&&Number(opts[0])<100)prices.push({price:opts[0],currency:p[2].toUpperCase()});}
      const t=lines[i].match(total);
      if(t) {
        const c=t[2]||s.match(/\b(eur|pln|czk|gbp|chf)\b/i)?.[1];
        const opts=numberOptions(t[1],1000000,true).map(total=>JSON.stringify({total,currency:c?.toUpperCase()}));
        if(c&&opts.length){totals.push(opts);explicitTotals.push(opts);}
      }
      // DKV item price is an explicit money amount next to product, not the unit price.
      if(/\b(?:lkw\s+diesel|ad\s*blue)\b/.test(s)) {
        const m=lines[i].match(new RegExp(token+'\\s*(EUR|PLN|CZK|GBP|CHF)(?!\\s*/)','i'));
        if(m&&!/\d\s+$/.test(lines[i].slice(0,m.index))){const opts=numberOptions(m[1],1000000,true).map(total=>JSON.stringify({total,currency:m[2].toUpperCase()}));if(opts.length)totals.push(opts);}
      }
    });
    // Repeated identical totals on one sale/payment slip are normal. Different
    // explicit totals are not safe to combine with quantity from another slip.
    if(explicitTotals.length>1&&!meet(explicitTotals).length)
      return {fields:{},warnings:['multipleReceipts'],ambiguous:true};
    let v=meet(vols), ts=meet(totals);
    const ps=unique(prices.map(x=>JSON.stringify(x)));
    const unitPrice=ps.length===1?JSON.parse(ps[0]):null;
    // Resolve whitespace ambiguity only with one matching independently read
    // amount and unit price. Never invent a total from multiplication.
    if(unitPrice&&v.length&&ts.length&&(v.length>1||ts.length>1)){
      const pairs=[];
      for(const volume of v)for(const t of ts){
        const {total,currency}=JSON.parse(t);
        if(Number(volume)<=2000&&Number(total)<1000000&&currency===unitPrice.currency&&
           Math.abs(Number(volume)*Number(unitPrice.price)-Number(total))<=0.03)pairs.push([volume,t]);
      }
      if(pairs.length===1){v=[pairs[0][0]];ts=[pairs[0][1]];}
    }
    if(v.length===1&&Number(v[0])<=2000)fields.liters=v[0];
    else warnings.push(v.length>1?'volumeAmbiguous':vols.length?'volumeConflict':'volumeUnknown');
    if(ts.length===1&&Number(JSON.parse(ts[0]).total)<1000000)Object.assign(fields,JSON.parse(ts[0]));
    else if(ts.length>1)warnings.push('totalAmbiguous');
    else if(totals.length)warnings.push('totalConflict');
    if(unitPrice&&fields.liters&&fields.total&&unitPrice.currency===fields.currency&&Math.abs(Number(unitPrice.price)*Number(fields.liters)-Number(fields.total))>0.03) warnings.push('priceMismatch');
    // Only the station header, never the corporate payment-slip address underneath Kundenbeleg.
    const boundary=f.findIndex(x=>/\b(?:kundenbeleg|beleg\s*[-.]?\s*nr|rechnung|paragon|receipt|date\s*:|datum\s*:|opt\s*:)\b/.test(x));
    const headEnd=boundary<0?Math.min(lines.length,7):Math.min(boundary,8);
    const stationIndex=as24&&asHeads.length?asHeads[0]:(stationHeads.find(i=>i<headEnd)??-1);
    const safeHeader=s=>!/[#*]{3,}|\d{7,}|(?:\d{3,}[- ]+){2,}\d{3,}/.test(s)&&!/\b(?:card|karte|karta|terminal|trace|referenz|authorization|genehmigung|fahrer|kierowca|driver|fahrzeug|pojazd|vehicle|registration|rejestracyjny|name|licznika|odometer|beleg\s*nr)\b/i.test(s);
    if(stationIndex>=0&&stationIndex<headEnd&&safeHeader(lines[stationIndex])) {
      fields.station=lines[stationIndex].slice(0,120);
      const addr=[];
      for(let i=stationIndex+1;i<headEnd;i++){
        if(/\b(?:tel|fax|tankstellen|tankstel|tel\.|www)\b/.test(f[i]))break;
        if(/^\s*(?:esso|shell|omv|aral|bp)\s*$/i.test(f[i])){fields.station=(fields.station+' · '+lines[i]).slice(0,120);continue;}
        // Named street with house number and postal locality only.
        if(safeHeader(lines[i])&&(/^\s*(?:[a-z]{2}-)?\d{4,5}\s+\p{L}/u.test(f[i])||/(?:\b(?:rue|route|avenue|via|viale|ul\.?|ulica|calle|carretera|street|road|lane|drive|place|chaussee)\s+.*|.*(?:strasse|straße|str\.|straat|weg|stiege|allee|gasse|platz|ring|dreef|laan|plein|street|road|lane))\s+\d{1,4}[a-z]?\s*$/u.test(f[i])))addr.push(lines[i]);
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
  function parseCandidates(raw, alternatives=[]) {
    const primary=parse(raw);
    if(primary.ambiguous)return primary;
    const valid=[primary];
    for(const text of alternatives.slice(0,3)){
      if(typeof text!=='string'||text===raw)continue;
      const next=parse(text);
      if(next.ambiguous)return {fields:{},warnings:['multipleReceipts'],ambiguous:true};
      if(['provider','localDate','station','address'].some(k=>primary.fields[k]&&next.fields[k]&&folded(primary.fields[k])!==folded(next.fields[k])))return {fields:{},warnings:['variantConflict'],ambiguous:true};
      // Do not combine independent receipts: the native variants are from the same image;
      // at least one receipt-level identifier must also agree.
      if(!['provider','localDate','station'].some(k=>primary.fields[k]&&primary.fields[k]===next.fields[k]))continue;
      valid.push(next);
    }
    const fields={...primary.fields}, warnings=primary.warnings.slice();
    for(const [key,unknown,conflict] of [['type','typeUnknown','typeConflict'],['liters','volumeUnknown','volumeConflict']]){
      const values=unique(valid.map(r=>r.fields[key]));
      // An explicit quantity conflict in either matching variant is not safe to auto-fill.
      if(values.length>1||valid.some(r=>(r.warnings.includes(conflict)||(key==='liters'&&r.warnings.includes('volumeAmbiguous'))))){
        delete fields[key]; warnings.push(conflict);
      }else if(values.length===1){
        fields[key]=values[0];
        const i=warnings.indexOf(unknown);if(i>=0)warnings.splice(i,1);
      }
    }
    const days=unique(valid.map(r=>r.fields.localDate));
    if(days.length===1){fields.localDate=days[0];const i=warnings.indexOf('dateUnknown');if(i>=0)warnings.splice(i,1);}
    for(const key of ['odometer','total','currency','country']){
      const values=unique(valid.map(r=>r.fields[key]));
      if(values.length>1 || valid.some(r=>(r.warnings.includes(key+'Conflict')||(key==='total'&&r.warnings.includes('totalAmbiguous'))))){
        delete fields[key]; if(key==='total'||key==='currency'){delete fields.total;delete fields.currency;}
        warnings.push('variantConflict');
      }
    }
    return {...primary,fields,warnings:unique(warnings)};
  }
  root.Receipt={parse,parseCandidates};
  if(typeof module!=='undefined')module.exports=root.Receipt;
})(typeof globalThis!=='undefined'?globalThis:this);
