'use strict';
const assert=require('node:assert/strict'),D=require('../assets/ddd_store');
let raw=null, writes=0;
const store={getItem(){return raw;},setItem(k,v){raw=v;writes++;}};
const good={files:[{hash:'a',name:'test.ddd',raw:'AQID'}]};
let session=D.open(store,'k');assert.equal(session.error,'');
D.write(store,'k',session,good);assert.deepEqual(D.open(store,'k').state,good);
for(const broken of ['{','{}','null','', '{"files":[null]}','{"files":[{"hash":"x","name":"x","raw":"!!!"}]}']){
  raw=broken;const before=writes;session=D.open(store,'k');
  assert(session.error);assert.equal(session.raw,broken);
  assert.throws(()=>D.write(store,'k',session,{files:[]}));
  assert.equal(raw,broken);assert.equal(writes,before);
}
assert(D.open({getItem(){throw new Error('denied');}},'k').error);
console.log('DDD ledger fail-closed regressions passed');
