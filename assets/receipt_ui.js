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
  function accept(raw){
    pending(false);
    const result=Receipt.parse(raw);
    warnings=result.warnings; renderWarnings();
    if(result.ambiguous){say('separate');return;}
    if(Object.keys(result.fields).length===0){say('nothing');return;}
    if(!FleetFuel.applyReceipt(result.fields)){say('finishEdit');return;}
    say('review');
  }
  q('Parse').onclick=()=>{
    if(busy)return;
    const raw=q('Text').value;
    q('Text').value='';
    accept(raw);
  };
  function request(kind){
    if(!available||busy)return;
    warnings=[];renderWarnings();pending(true);say('working');
    location.href='tachotrace://receipt-'+kind;
  }
  q('Camera').onclick=()=>request('camera');
  q('Gallery').onclick=()=>request('gallery');
  window.FleetReceipt={
    nativeAvailable:()=>{available=true;q('Native').hidden=false;},
    nativeResult:(status,raw)=>{
      if(!busy)return;
      if(status==='ok'&&typeof raw==='string')accept(raw);
      else{pending(false);say(status==='cancelled'?'cancelled':'failed');}
    }
  };
})();
