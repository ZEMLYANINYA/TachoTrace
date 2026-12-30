'use strict';
// OCR output is an ephemeral, editable draft. Never export/persist the raw OCR string.
(function(){
  const q=id=>$('receipt'+id);
  let available=false,busy=false;
  const say=key=>UI.say('receiptStatus',key?()=>T('receipt.'+key):null);
  let warnings=[];
  function renderWarnings(){
    q('Warnings').replaceChildren();
    for(const k of warnings) q('Warnings').append(el('li',T('receipt.'+k)));
  }
  I18n.onChange(renderWarnings);
  function pending(on){
    busy=on;
    q('Camera').disabled=q('Gallery').disabled=q('Parse').disabled=on;
  }
  function clearDiagnostic(){
    q('DiagnosticText').value='';
    q('Diagnostic').open=false;
    q('Diagnostic').hidden=true;
  }
  async function accept(raw,alternatives=[],showDiagnostic=false){
    pending(true);
    const result=Receipt.parseCandidates(raw,Array.isArray(alternatives)?alternatives:[]);
    warnings=result.warnings; renderWarnings();
    if(result.ambiguous)say('separate');
    else if(Object.keys(result.fields).length===0)say('nothing');
    else if(!await FleetFuel.applyReceipt(result.fields))say('draftKept');
    else say('review');
    // Kept only in this page's memory, collapsed by default; never saved or exported.
    // Redact obvious long digit sequences / card and terminal lines before display.
    pending(false);
    if(showDiagnostic){
      const redact=s=>s.split(/\r?\n/).map(line=>
        /\b(?:card|karte|karta|terminal|trace|referenz|authorization|genehmigung|aid)\b/i.test(line)
          ? '[…]' : line.replace(/\d(?:[ -]?\d){6,}/g,'[…]')).join('\n');
      q('DiagnosticText').value=[raw,...alternatives.slice(0,3)].filter(x=>typeof x==='string').map(redact).join('\n\n————\n\n');
      q('Diagnostic').hidden=false;
    }
  }
  q('Parse').onclick=()=>{
    if(busy)return;
    clearDiagnostic();
    const raw=q('Text').value;
    q('Text').value='';
    accept(raw);
  };
  function request(kind){
    if(!available||busy)return;
    clearDiagnostic();warnings=[];renderWarnings();pending(true);say('working');
    location.href='tachotrace://receipt-'+kind;
  }
  q('DiagnosticClear').onclick=clearDiagnostic;
  q('Camera').onclick=()=>request('camera');
  q('Gallery').onclick=()=>request('gallery');
  window.FleetReceipt={
    clearDiagnostic,
    nativeAvailable:()=>{available=true;q('Native').hidden=false;},
    nativeResult:(status,raw,alternatives)=>{
      if(!busy)return;
      if(status==='ok'&&typeof raw==='string')accept(raw,Array.isArray(alternatives)?alternatives:[],true);
      else{pending(false);say(status==='cancelled'?'cancelled':'failed');}
    }
  };
})();
