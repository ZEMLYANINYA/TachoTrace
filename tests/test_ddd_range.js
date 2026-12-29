'use strict';
const assert=require('node:assert/strict'), Range=require('../assets/ddd_range.js');
const a=Date.UTC(2026,11,20)/60000;
const view={days:[{date:'2026-12-20'},{date:'2026-12-22'}],tl:{segs:[{a,b:a+100,t:'unknown'},{a:a+100,b:a+200,t:'drive'},{a:a+200,b:a+400,t:'rest'},{a:a+2880,b:a+2980,t:'work'}]}};
assert.deepEqual(Range.sum(view,'2026-12-20','2026-12-22'),{days:2,missing:1,drive:100,work:100,availability:0,rest:200,unknown:2480});
assert.throws(()=>Range.sum(view,'2026-02-31','2026-12-22'),/Укажи период/);
assert.throws(()=>Range.sum(view,'2023-01-01','2026-12-22'),/Период/);
console.log('DDD range: all tests passed');
