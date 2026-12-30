'use strict';
// Local native-to-WebView transfer: bounded chunks, explicit acknowledgement; native original is retained.
// The pure receiver is usable in Node tests. No network, file paths or JS interface.
(function(root) {
  const MAX=1048576, CHUNK=16384;
  function receiver(importer) {
    let transfer=null,status='idle',epoch=0;
    function fail(){transfer=null;status='failed';return false;}
    return {
      begin(name,size,at) {
        if(status==='reading')return false;
        ++epoch;
        if(typeof name!=='string'||!/^card_[A-Za-z0-9_.-]{1,100}\.ddd$/.test(name)||
           !Number.isSafeInteger(size)||size<=0||size>MAX||
           !Number.isSafeInteger(at)||at<Date.UTC(2000,0,1)||at>Date.now()+300000)return fail();
        transfer={name,at,bytes:new Uint8Array(size),offset:0};status='receiving';return true;
      },
      append(offset,encoded) {
        if(!transfer||status!=='receiving'||offset!==transfer.offset||
           typeof encoded!=='string'||!encoded.length||encoded.length>CHUNK||
           !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded))return fail();
        try{
          const decoded=atob(encoded);
          if(!decoded.length||transfer.offset+decoded.length>transfer.bytes.length||
            (encoded.includes('=')&&transfer.offset+decoded.length!==transfer.bytes.length))return fail();
          for(let j=0;j<decoded.length;j++)transfer.bytes[transfer.offset+j]=decoded.charCodeAt(j);
          transfer.offset+=decoded.length;return true;
        }catch(e){return fail();}
      },
      finish() {
        if(!transfer||status!=='receiving'||transfer.offset!==transfer.bytes.length)return fail();
        const t=transfer, id=epoch;transfer=null;status='reading';
        Promise.resolve().then(()=>importer(t.bytes,t.name,t.at)).then(ok=>{
          if(epoch===id)status=ok===true?'ok':'failed';
        }).catch(()=>{if(epoch===id)status='failed';});
        return true;
      },
      state:()=>status,
      abort(){++epoch;transfer=null;status='idle';}
    };
  }
  if(typeof module!=='undefined')module.exports={receiver,MAX,CHUNK};
  if(typeof document==='undefined')return;
  const r=receiver(importBytes);
  const retry=()=>document.getElementById('bleRetry'), savePending=()=>document.getElementById('bleSavePending');
  const native=document.getElementById('bleNative'), open=document.getElementById('bleOpen');
  open.onclick=()=>{location.href='tachotrace://ddd-bluetooth';};
  document.getElementById('bleArchive').onclick=()=>{location.href='tachotrace://ddd-archive';};
  retry().onclick=()=>{location.href='tachotrace://ddd-ble-retry';};
  savePending().onclick=()=>{location.href='tachotrace://ddd-ble-save';};
  root.FleetDdd={
    nativeAvailable(){native.hidden=false;},
    recoveryLength(){return dddSession.raw===null?0:dddSession.raw.length;},
    recoveryChunk(start,end){return dddSession.raw===null?'':dddSession.raw.slice(start,end);},
    recoveryResult(status){UI.say('importstatus',()=>T('ddd.'+status));},
    begin(name,size,at) {retry().hidden=true;savePending().hidden=true;UI.say('importstatus',()=>T('ble.busy'));return r.begin(name,size,at);},
    append:r.append, finish:r.finish, state:r.state,
    recovered(){retry().hidden=true;savePending().hidden=true;},
    exported(){retry().hidden=true;savePending().hidden=true;UI.say('importstatus',()=>T('ble.exported'));},
    failure(){retry().hidden=false;savePending().hidden=false;UI.say('importstatus',()=>T('ble.importFailed'));},
    abort:r.abort
  };
})(typeof globalThis!=='undefined'?globalThis:this);
