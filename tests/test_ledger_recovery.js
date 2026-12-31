'use strict';
const assert=require('node:assert/strict');
const L=require('../assets/ledger_recovery'), D=require('../assets/ddd_store'), F=require('../assets/fuel');
function memory(entries=[]){
  const map=new Map(entries);
  return {map, getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v)};
}
const key='ddd';
const a={hash:'a',name:'a.ddd',raw:'AQID'}, b={hash:'b',name:'b.ddd',raw:'BAUG'};
const corrupt=JSON.stringify({files:[a,{hash:'bad',name:'bad.ddd',raw:'!'},b]});
const s=memory([[key,corrupt],['unrelated','retain']]);
let session=D.open(s,key);
assert(session.error);assert.deepEqual(session.state.files,[a,b]);assert.equal(session.rejected,1);
assert.throws(()=>D.write(s,key,session,{files:[]}));
assert.throws(()=>L.restore(s,key,session,null));
assert.equal(s.getItem(key),corrupt);
assert.deepEqual(JSON.parse(L.exportText(key,corrupt)),{format:'tachotrace-ledger-recovery-v1',key,raw:corrupt});
assert.equal(L.restore(s,key,session,corrupt),key+'.recovery.1');
assert.deepEqual(D.open(s,key).state.files,[a,b]);assert.equal(D.open(s,key).error,'');
assert.equal(s.getItem(key+'.recovery.1'),corrupt);assert.equal(s.getItem('unrelated'),'retain');
D.write(s,key,D.open(s,key),{files:[a,b,{hash:'c',name:'c.ddd',raw:'BwgJ'}]});
assert.equal(D.open(s,key).state.files.length,3);
assert.equal(s.getItem(key+'.recovery.1'),corrupt);
for(const raw of ['','{bad','null','{}','\ud800']){
  const m=memory([[key,raw]]);
  const r=D.open(m,key);
  assert(r.error);assert.equal(r.raw,raw);
  assert.equal(JSON.parse(L.exportText(key,raw)).raw,raw);
  L.restore(m,key,r,raw);
  assert.equal(m.getItem(key+'.recovery.1'),raw);
  assert.equal(D.open(m,key).error,'');
}
// Reject duplicates, preserve all original bytes, do not choose an arbitrary winner.
const dup=memory([[key,JSON.stringify({files:[a,{...a,name:'different'},b]})]]);
assert.deepEqual(D.open(dup,key).state.files,[b]);
assert.equal(D.open(dup,key).rejected,2);
// Different failures must not overwrite the primary slot or an old backup.
for(const failAt of ['backup','primary','readback','changed']){
  const m=memory([[key,corrupt],[key+'.recovery.1','earlier backup']]);
  const r=D.open(m,key),set=m.setItem;
  if(failAt==='changed')set(key,'a changed snapshot');
  else m.setItem=(k,v)=>{
    if(failAt==='backup'&&k!==key||failAt==='primary'&&k===key)throw Error('quota');
    if(failAt==='readback'&&k!==key)return;
    set(k,v);
  };
  assert.throws(()=>L.restore(m,key,r,corrupt),failAt);
  assert.equal(m.getItem(key),failAt==='changed'?'a changed snapshot':corrupt);
  assert.equal(m.getItem(key+'.recovery.1'),'earlier backup');
  if(failAt==='primary')assert.equal(m.getItem(key+'.recovery.2'),corrupt);
}
const base={plate:'TEST123',localDate:'2026-12-29',type:'diesel',liters:'100',provider:'AS24',station:'TEST'};
const rows=Array.from({length:100},(_,i)=>F.normalize(base,'r'+i));
rows[42]={...rows[42],type:'hvo'};
const fraw=JSON.stringify({version:1,rows});
const fs=memory([[F.KEY,fraw],[key,'unchanged DDD']]);
const fr=F.open(fs);assert(fr.error);assert.equal(fr.rejected,1);assert.equal(fr.state.rows.length,99);
assert.throws(()=>F.load(fs));assert.equal(fs.getItem(F.KEY),fraw);
L.restore(fs,F.KEY,fr,fraw);
assert.equal(F.load(fs).length,99);assert.equal(fs.getItem(F.KEY+'.recovery.1'),fraw);
assert.equal(fs.getItem(key),'unchanged DDD');
assert.throws(()=>F.normalize({...base,plate:'ß'.repeat(13)},'bad'),/invalidPlate/);
const valid=F.normalize({...base,plate:'ß'.repeat(12)},'good');
assert.equal(valid.plate.length,24);
F.persist(fs,[valid]);assert.deepEqual(F.load(fs),[valid]);
console.log('Ledger recovery regressions passed (salvage, exact backup, quota, cancel/stale, duplicates, Unicode)');
