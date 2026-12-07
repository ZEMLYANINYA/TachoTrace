/* TachoLab original implementation. Card TLV / Annex IC activity records only. */
(function(root){'use strict';
const TYPES=['rest','availability','work','drive','unknown'];
const dayMs=86400000;
function fail(s){throw new Error(s)}
function parseDDD(bytes){
 if(!(bytes instanceof Uint8Array)||!bytes.length||bytes.length>1048576)fail('Файл пустой или больше 1 МиБ');
 const blocks=[];let i=0;const seen=new Set();
 while(i<bytes.length){if(i+5>bytes.length)fail('Усечённый заголовок блока');const tag=bytes[i]*256+bytes[i+1],kind=bytes[i+2],len=bytes[i+3]*256+bytes[i+4];if(i+5+len>bytes.length)fail('Усечённый блок');const key=tag+':'+kind;if(seen.has(key)&&tag===0x0504)fail('Повтор блока активности');seen.add(key);blocks.push({tag,kind,offset:i+5,length:len});i+=5+len;if(blocks.length>10000)fail('Слишком много блоков');}
 function decode(b){const r=bytes.subarray(b.offset,b.offset+b.length);if(r.length<18)fail('Малый буфер активности');const cap=r.length-4;const u16=p=>r[4+(p%cap)]*256+r[4+((p+1)%cap)];const u32=p=>u16(p)*65536+u16(p+2);const oldest=r[0]*256+r[1],newest=r[2]*256+r[3];if(oldest>=cap||newest>=cap)fail('Некорректный указатель активности');if(r.every(v=>v===0))return [];
 let p=oldest,prior=null,priorDate=0,used=0;const days=[];
 for(let k=0;k<5000;k++){const prev=u16(p),len=u16(p+2),stamp=u32(p+4)*1000;if(len<14||len%2||len>cap||used+len>cap)fail('Некорректная длина записи');if(prior!==null&&prev!==prior)fail('Нарушена цепочка записей');if(stamp<Date.UTC(1997,0,1)||stamp%dayMs!==0||stamp<=priorDate)fail('Некорректная дата записи');const changes=[];for(let n=12;n<len;n+=2){const w=u16(p+n),m=w&2047;if(m>1439||(changes.length&&m<changes[changes.length-1].m))fail('Некорректное время события');let t=TYPES[(w>>>11)&3];const out=!!(w&0x2000),c=!!(w&0x4000);if(out&&!c)t='unknown';changes.push({m,t,word:w,out,manual:out&&c,crew:!out&&c});}
 const intervals=[];if(changes[0].m>0)intervals.push({a:0,b:changes[0].m,t:'unknown',word:null});for(let n=0;n<changes.length;n++){let a=changes[n],end=n+1<changes.length?changes[n+1].m:1440;if(end>a.m){const tail=p===newest&&n===changes.length-1;const iv={a:a.m,b:end,t:tail?'unknown':a.t,word:a.word};if(a.out)iv.out=true;if(a.manual)iv.manual=true;if(a.crew)iv.crew=true;if(tail){iv.open=true;iv.openType=a.t;}intervals.push(iv);}}days.push({date:new Date(stamp).toISOString().slice(0,10),offset:b.offset+4+p,intervals});used+=len;if(p===newest)return days;prior=len;priorDate=stamp;p=(p+len)%cap;}
 fail('Цикл записей не завершён');}
 const g2=blocks.find(b=>b.tag===0x0504&&b.kind===2),g1=blocks.find(b=>b.tag===0x0504&&b.kind===0);let days=[],generation='';if(g2){days=decode(g2);generation='G2';}if(!days.length&&g1){days=decode(g1);generation='G1';}if(!days.length)fail('Нет поддерживаемых записей карты водителя');let card=null;const id=blocks.find(b=>b.tag===0x0520&&(b.kind===2||b.kind===0)&&b.length>=17);if(id){const r=bytes.subarray(id.offset,id.offset+17);let num='';for(let k=1;k<15;k++)num+=(r[k]>=32&&r[k]<127)?String.fromCharCode(r[k]):'?';card=r[0]+':'+num.trim();}const geo=parseGeo(bytes,blocks);return {generation,days,blocks:blocks.length,card,signature:'not_checked',places:geo.places,crossings:geo.crossings};
}
// Where each shift began/ended: EF Places (0x0506) and EF Border crossings (0x0528). Never throws: geo is optional, activity must still load.
// G2 places: 2-byte pointer + 112 x 21 bytes; G1: 1-byte pointer + 112 x 10 bytes. Record: time u32, entryType u8 (0/1 nominal begin/end, 2/3 manual, 4/5 unknown time), country u8, region u8, odometer u24.
// G2 border crossings: 2-byte pointer + 1120 x 17 bytes: left u8, entered u8, time u32, accuracy u8, lat u24, lon u24, authentication u8, odometer u24.
function parseGeo(bytes,blocks){
 const out={places:[],crossings:[]};
 try{
  const lo=Date.UTC(1997,0,1)/1000,hi=Date.UTC(2100,0,1)/1000;
  const u32=(r,o)=>r[o]*16777216+(r[o+1]<<16)+(r[o+2]<<8)+r[o+3],u24=(r,o)=>(r[o]<<16)+(r[o+1]<<8)+r[o+2];
  const pick=(tag,k)=>blocks.find(b=>b.tag===tag&&b.kind===k);
  const g2=pick(0x0506,2),g1=pick(0x0506,0);
  const scan=(b,head,size,max)=>{const r=bytes.subarray(b.offset,b.offset+b.length),res=[];for(let k=0;k<max;k++){const o=head+k*size;if(o+size>r.length)break;const ts=u32(r,o);if(ts<lo||ts>hi)continue;res.push({r,o,ts});}return res;};
  let rows=[];
  if(g2&&g2.length>=2+112*21)rows=scan(g2,2,21,112);else if(g1&&g1.length>=1+112*10)rows=scan(g1,1,10,112);
  for(const x of rows){const type=x.r[x.o+4];if(type>5)continue;out.places.push({at:Math.floor(x.ts/60),type,country:x.r[x.o+5],odo:u24(x.r,x.o+7)});}
  const cb=pick(0x0528,2);
  if(cb&&cb.length>=2+1120*17){const r=bytes.subarray(cb.offset,cb.offset+cb.length);for(let k=0;k<1120;k++){const o=2+k*17,ts=u32(r,o+2);if(ts<lo||ts>hi)continue;out.crossings.push({at:Math.floor(ts/60),left:r[o],entered:r[o+1],odo:u24(r,o+14)});}}
 }catch(e){out.places=[];out.crossings=[];}
 out.places.sort((a,b)=>a.at-b.at);out.crossings.sort((a,b)=>a.at-b.at);
 return out;
}
function totals(intervals){const out={drive:0,work:0,availability:0,rest:0,unknown:0,future:0};for(const x of intervals){if(!(x.t in out)||!Number.isInteger(x.a)||!Number.isInteger(x.b)||x.a<0||x.b>1440||x.b<=x.a)fail('Некорректный интервал');out[x.t]+=x.b-x.a;}return out;}
// Freight, solo driver. Known continuous history beginning after a qualifying break.
function breakCounter(events){let drive=0,first=false,rest=0,exceeded=false,unknown=false;function flush(){if(rest>=45||(first&&rest>=30)){drive=0;first=false;unknown=false;}else if(rest>=15&&drive>0)first=true;rest=0;}
 for(const e of events){if(!TYPES.includes(e.t)||!Number.isInteger(e.m)||e.m<=0||e.m>10080)fail('Некорректная активность');if(e.t==='rest'){rest+=e.m;continue;}flush();if(e.t==='drive'){drive+=e.m;if(drive>270)exceeded=true;}if(e.t==='unknown'){unknown=true;first=false;}}flush();return {drive,first,remaining:unknown?null:Math.max(0,270-drive),exceeded,unknown};}
// SHA-256 fallback for WebViews where file:// is not a secure context.
function sha256Hex(data){
 const K=[0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
 const H=[0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
 const n=Math.ceil((data.length+9)/64)*64,b=new Uint8Array(n);b.set(data);b[data.length]=128;const dv=new DataView(b.buffer);dv.setUint32(n-8,Math.floor(data.length/0x20000000));dv.setUint32(n-4,(data.length*8)>>>0);const w=new Uint32Array(64),rr=(v,k)=>(v>>>k)|(v<<(32-k));
 for(let p=0;p<n;p+=64){for(let i=0;i<16;i++)w[i]=dv.getUint32(p+i*4);for(let i=16;i<64;i++){const a=w[i-15],z=w[i-2];w[i]=(w[i-16]+(rr(a,7)^rr(a,18)^(a>>>3))+w[i-7]+(rr(z,17)^rr(z,19)^(z>>>10)))>>>0;}
 let [a,c,d,e,f,g,h,j]=H;for(let i=0;i<64;i++){const t1=(j+(rr(f,6)^rr(f,11)^rr(f,25))+((f&g)^((~f)&h))+K[i]+w[i])>>>0;const t2=((rr(a,2)^rr(a,13)^rr(a,22))+((a&c)^(a&d)^(c&d)))>>>0;j=h;h=g;g=f;f=(e+t1)>>>0;e=d;d=c;c=a;a=(t1+t2)>>>0;}const v=[a,c,d,e,f,g,h,j];for(let i=0;i<8;i++)H[i]=(H[i]+v[i])>>>0;}
 return H.map(x=>x.toString(16).padStart(8,'0')).join('');
}
// The card stores only activity CHANGES; the last activity lasts until the download, which is not on the card.
// Given the download moment (ms), the newest tail gets its real type up to that moment and 'future' after it.
function withDownload(days,atMs){if(!days.length||!Number.isFinite(atMs))return days;const last=days[days.length-1],ix=last.intervals.findIndex(x=>x.open);if(ix<0)return days;const iv=last.intervals[ix],base=Date.parse(last.date+'T00:00:00Z'),m=Math.floor((atMs-base)/60000);if(m<iv.a||m>iv.b)return days;const cut=m,parts=[{...iv,t:iv.openType,b:cut}];if(cut<iv.b)parts.push({a:cut,b:iv.b,t:'future',word:null});const copy=days.slice(0,-1);copy.push({...last,intervals:[...last.intervals.slice(0,ix),...parts,...last.intervals.slice(ix+1)]});return copy;}
root.Tacho={parseDDD,parseGeo,totals,breakCounter,withDownload,TYPES,sha256Hex};if(typeof module!=='undefined')module.exports=root.Tacho;
})(typeof globalThis!=='undefined'?globalThis:this);
