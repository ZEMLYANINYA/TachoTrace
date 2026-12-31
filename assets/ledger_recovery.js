'use strict';
// Read-only salvage on corrupt ledgers. No mutation until the exact snapshot
// was exported, explicitly confirmed, copied under a new key and read back.
(function(root){
  function inspect(storage,key,member,empty,parse,validate){
    let raw=null,error='',state=empty(),rejected=null;
    try{
      raw=storage.getItem(key);
      if(raw===null)return {state,error,raw:null,rejected:0};
      const value=JSON.parse(raw);
      if(!parse(value))throw Error('invalid ledger');
      const counts=new Map();
      const idKey=member==='files'?'hash':'id';
      for(const row of value[member])if(row&&typeof row[idKey]==='string')
        counts.set(row[idKey],(counts.get(row[idKey])||0)+1);
      const accepted=[];
      rejected=0;
      for(const row of value[member]){
        try{
          if(!row||counts.get(row[idKey])!==1)throw Error('duplicate/invalid identifier');
          accepted.push(validate(row));
        }catch(e){rejected++;}
      }
      state={...empty(),[member]:accepted};
      if(rejected)error='invalid records';
    }catch(e){error=e.message||'ledger unavailable';}
    return {state,error,raw:error?raw:null,rejected};
  }
  function exportText(key,raw){
    if(typeof raw!=='string')throw Error('no readable snapshot');
    // JSON envelope preserves even empty or malformed JSON and UTF-16 code units.
    return JSON.stringify({format:'tachotrace-ledger-recovery-v1',key,raw});
  }
  function restore(storage,key,session,exportedRaw){
    if(!session.error||typeof session.raw!=='string'||exportedRaw!==session.raw||
       storage.getItem(key)!==session.raw)throw Error('snapshot changed or not exported');
    // Preserve earlier quarantines. Reuse an identical backup after failed writes.
    let backup=null;
    for(let i=1;i<=100;i++){
      const name=key+'.recovery.'+i, old=storage.getItem(name);
      if(old===session.raw){backup=name;break;}
      if(old===null){
        storage.setItem(name,session.raw);
        if(storage.getItem(name)!==session.raw)throw Error('backup verification failed');
        backup=name;break;
      }
    }
    if(!backup||storage.getItem(backup)!==session.raw||storage.getItem(key)!==session.raw)
      throw Error('backup missing or primary changed');
    const clean=JSON.stringify(session.state);
    storage.setItem(key,clean);
    if(storage.getItem(key)!==clean)throw Error('recovered ledger verification failed');
    return backup;
  }
  root.LedgerRecovery={inspect,exportText,restore};
  if(typeof module!=='undefined')module.exports=root.LedgerRecovery;
  if(typeof document==='undefined')return;
  // Only one recovery export at a time; the Java side reads a fixed snapshot.
  let pending=null, repairing=false;
  const exported=new Map(), statuses=new Map();
  function refresh(){rerenderAll();}
  // The actual navigation is isolated from the UI state machine so a desktop
  // integration test can substitute the Android request boundary.
  root.LedgerRecovery.requestNativeExport=()=>{location.href='tachotrace://ddd-recovery-export';};
  function panel(container,key,session,onRestored){
    const status=statuses.get(key);
    if(status)container.append(el('p',T('recovery.'+status),'note'));
    if(!session.error)return;
    container.append(el('p',T('recovery.locked'),'error'),
      el('p',session.rejected===null?T('recovery.unreadable'):T('recovery.partial',{n:session.rejected}),'note'));
    if(typeof session.raw!=='string')return;
    const exportBtn=el('button',T('ddd.recovery'),'secondary');
    const repairBtn=el('button',T('recovery.start'),'secondary');
    exportBtn.dataset.recoveryAction='export';repairBtn.dataset.recoveryAction='restore';
    const approved=exported.has(key)&&exported.get(key)===session.raw;
    exportBtn.disabled=!!pending||repairing;
    repairBtn.disabled=!approved||!!pending||repairing;
    exportBtn.onclick=()=>{
      if(pending||repairing)return;
      exported.delete(key);statuses.delete(key);
      pending={key,raw:session.raw,text:exportText(key,session.raw)};
      refresh();root.LedgerRecovery.requestNativeExport();
    };
    repairBtn.onclick=async()=>{
      if(pending||repairing||!exported.has(key)||exported.get(key)!==session.raw)return;
      repairing=true;refresh();
      try{
        if(!await UI.confirm(T('recovery.confirm'),T('recovery.start')))return;
        restore(localStorage,key,session,exported.get(key));
        exported.delete(key);statuses.set(key,'restored');
        onRestored();
      }catch(e){statuses.set(key,'failed');}
      finally{repairing=false;refresh();}
    };
    container.append(exportBtn,repairBtn);
  }
  root.LedgerRecovery.panel=panel;
  root.FleetRecovery={
    exportLength:()=>pending?pending.text.length:-1,
    exportChunk:(a,b)=>pending&&Number.isSafeInteger(a)&&Number.isSafeInteger(b)&&a>=0&&b>=a&&b<=pending.text.length&&b-a<=16384?pending.text.slice(a,b):null,
    exportResult(status){
      if(!pending)return;
      const job=pending;pending=null;
      if(status==='exportSaved')exported.set(job.key,job.raw);
      statuses.set(job.key,['exportSaved','exportCancelled','exportFailed'].includes(status)?status:'exportFailed');
      refresh();
    }
  };
})(typeof globalThis!=='undefined'?globalThis:this);
