'use strict';
(function(root){
  function open(storage,key){
    let raw=null,error='',state={files:[]};
    try{
      raw=storage.getItem(key);
      if(raw!==null){
        const v=JSON.parse(raw);
        if(!v||!Array.isArray(v.files))throw new Error('Invalid DDD ledger');
        const seen=new Set();
        for(const f of v.files){
          if(!f||typeof f.hash!=='string'||!f.hash||seen.has(f.hash)||typeof f.name!=='string'||
             !(typeof f.raw==='string'&&f.raw.length>0&&f.raw.length<=1398104&&/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(f.raw)||Array.isArray(f.days))||
             (f.card!=null&&(typeof f.card!=='string'||!f.card.includes(':'))))
            throw new Error('Invalid DDD record');
          seen.add(f.hash);
        }
        state=v;
      }
    }catch(e){error=e.message||'DDD ledger unavailable';}
    return {state,error,raw:error?raw:null};
  }
  function write(storage,key,session,next){
    if(session.error)throw new Error(session.error);
    storage.setItem(key,JSON.stringify(next));
  }
  root.DddStore={open,write};
  if(typeof module!=='undefined')module.exports=root.DddStore;
})(typeof globalThis!=='undefined'?globalThis:this);
