'use strict';
(function(root){
  const recovery=typeof module!=='undefined'?require('./ledger_recovery'):root.LedgerRecovery;
  const types=['rest','availability','work','drive','unknown','future'];
  function validDate(s){return typeof s==='string'&&/^\d{4}-\d\d-\d\d$/.test(s)&&Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;}
  function validDays(days){
    return Array.isArray(days)&&days.length>0&&days.length<=5000&&days.every((d,i)=>
      d&&validDate(d.date)&&(!i||days[i-1].date<d.date)&&Array.isArray(d.intervals)&&d.intervals.length>0&&
      d.intervals.length<=1440&&d.intervals.every((x,j)=>x&&types.includes(x.t)&&Number.isInteger(x.a)&&Number.isInteger(x.b)&&
      x.a>=0&&x.b<=1440&&x.a<x.b&&(!j||d.intervals[j-1].b<=x.a)&&(!x.open||types.includes(x.openType))));
  }
  function record(f){
    const raw=typeof f.raw==='string'&&f.raw.length>0&&f.raw.length<=1398104&&/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(f.raw);
    if(typeof f.hash!=='string'||!f.hash||typeof f.name!=='string'||(!raw&&!validDays(f.days))||
      (f.raw!=null&&!raw)||(f.card!=null&&(typeof f.card!=='string'||!f.card.includes(':')))||
      ['downloadedAt','importedAt'].some(k=>f[k]!=null&&(!Number.isSafeInteger(f[k])||Math.abs(f[k])>8640000000000000))||
      ['first','last'].some(k=>f[k]!=null&&!validDate(f[k]))||
      (f.dayCount!=null&&(!Number.isSafeInteger(f.dayCount)||f.dayCount<0||f.dayCount>5000))||
      (f.generation!=null&&typeof f.generation!=='string')||
      (f.size!=null&&(!Number.isSafeInteger(f.size)||f.size<0||f.size>1048576))||f.demo)
      throw Error('invalid DDD record');
    // If raw bytes exist, analysis re-parses them. Ignore untrusted cached fields.
    if(raw&&f.days){const {days,blocks,signature,...rest}=f;return rest;}
    return f;
  }
  function open(storage,key){
    return recovery.inspect(storage,key,'files',()=>({files:[]}),v=>v&&Array.isArray(v.files),record);
  }
  function write(storage,key,session,next){
    if(session.error)throw new Error(session.error);
    storage.setItem(key,JSON.stringify(next));
  }
  root.DddStore={open,write};
  if(typeof module!=='undefined')module.exports=root.DddStore;
})(typeof globalThis!=='undefined'?globalThis:this);
