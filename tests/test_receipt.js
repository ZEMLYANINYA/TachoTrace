'use strict';
const assert=require('node:assert/strict');
const R=require('../assets/receipt');
const F=require('../assets/fuel');
const dkv=`Autohof Teststadt
Esso
Testweg 3
12345 Teststadt
Beleg-Nr. 00/00/00 12.11.26 06:31
Rechnung
LKW Diesel 152,92 EUR
*Zp 17 76,50 l 1,999 EUR/l
Gesamtbetrag 152,92 EUR
Kundenbeleg
Andreas Beispiel-Strasse 8
DE-99999 Firmenort
Datum: 12.11.2026
Uhrzeit: 06:26:58 Uhr
DKV Selection
Nr. ############0001
Terminal-ID 12345678
KM: 123450
Betrag EUR 152,92`;
const d=R.parse(dkv);
assert.deepEqual(d.fields,{provider:'DKV',type:'diesel',localDate:'2026-11-12',odometer:'123450',liters:'76.5',total:'152.92',currency:'EUR',station:'Autohof Teststadt · Esso',address:'Testweg 3, 12345 Teststadt'});
assert.equal(d.unitPrice.price,'1.999');
assert(!JSON.stringify(d).includes('0001')&&!JSON.stringify(d).includes('12345678')&&!JSON.stringify(d).includes('Firmenort'));
const a=`AS 24 TEST
TESTSTRAAT 7
1234 TEST
Paragon
data: 15.11.2026 06:48:45
OPT : 1111
Stan licznika = 123456
-- Diesel --
15.11.2026 06:47:36
*Nr dystrybutora DIE_28 28*
*Ilosc L 501.03*
Bonne route avec AS 24`;
const r=R.parse(a);
assert.deepEqual(r.fields,{provider:'AS24',type:'diesel',localDate:'2026-11-15',odometer:'123456',liters:'501.03',station:'AS 24 TEST',address:'TESTSTRAAT 7, 1234 TEST'});
assert.equal(r.fields.total,undefined);assert.equal(r.fields.currency,undefined);assert.equal(r.fields.country,undefined);assert.equal(r.fields.plate,undefined);
let b=a.replace('Stan licznika','Odometer reading').replace('Diesel','AdBlue').replace('DIE_28','ADB_8').replace('Ilosc','Quantity').replace('501.03','32.68');
assert.equal(R.parse(b).fields.type,'adblue');assert.equal(R.parse(b).fields.liters,'32.68');
assert(R.parse(a+'\n'+b).ambiguous);
assert(R.parse(a.replace('15.11.2026 06:48:45','15.11.2326 06:48:45')).warnings.includes('invalidDate'));
assert.equal(R.parse(a.replace('*Ilosc L 501.03*','*Ilosc L 501, 03*')).fields.liters,'501.03');
assert(R.parse(a.replace('*Ilosc L 501.03*','')).warnings.includes('volumeUnknown'));
assert(R.parse(a+'\nQuantity L 10.01').warnings.includes('volumeConflict'));
assert.equal(R.parse(dkv.replace('76,50 l','76,50 ]').replace('*Zp 17','~7p 17')).fields.liters,'76.5');
assert.equal(R.parse(dkv.replace('DKV Selection','DKY Selection')).fields.provider,'DKV');
assert(R.parse(dkv.replace('DKV Selection','DKY Selection')).warnings.includes('providerUncertain'));
assert(R.parse(dkv.replaceAll('152,92','198,92')).warnings.includes('priceMismatch'));
assert.equal(R.parse('DKV Selection\nNr. ############0001\nKM:\n123456').fields.odometer,'123456');
assert(!R.parse('Kundenbeleg\nCompany 7\nDE-12345 Bonn\nDKV Selection').fields.address);
assert(!R.parse('Esso\n12.11.26 06:31\nDKV\n1,999 EUR/l').fields.liters);
const base={plate:'TEST1',localDate:'2026-11-12T06:31',type:'diesel',liters:'76.5',provider:'DKV',station:'Test'};
const x=F.normalize(base,'1'),y=F.normalize({...base,localDate:'2026-11-12T06:26',station:'Test2'},'2');
assert(F.possibleDuplicate([x],y));assert(!F.possibleDuplicate([x],{...y,plate:'TEST2'}));
assert(F.possibleDuplicate([x],{...y,localDate:'2026-11-12'}));
assert(!F.possibleDuplicate([x],{...y,localDate:'2026-11-13'}));
assert(!F.possibleDuplicate([x],{...y,id:'1'}));
// Synthetic OCR line-layout variants and the public station address; no authentic identifiers.
const meer=a.replace('AS 24 TEST','AS 24 MEER').replace('TESTSTRAAT 7','AMSTERO AMSTRAAT 7').replace('1234 TEST',"232' MEER");
for (const qty of ['*Ilosc L 501,38*','*Ilość\nL\n501,38*','*I1osc\nL 501, 38*','*Quantity\nL\n501.38*']) {
  const q=R.parse(meer.replace('*Ilosc L 501.03*',qty));
  assert.equal(q.fields.liters,'501.38');
  assert.equal(q.fields.country,'BE');
  assert.equal(q.fields.address,'Amsterdamstraat 7, 2321 Meer');
  assert.equal(q.fields.total,undefined);
  assert(q.warnings.includes('odometerVerify'));
}
assert(!R.parse(meer.replace('*Ilosc L 501.03*','*Ilosc\nL\nOPT 1234\n501,38*')).fields.liters);
assert(!R.parse(meer.replace('AMSTERO AMSTRAAT 7','OTHERSTRAAT 7').replace("232' MEER",'9999 TEST')).fields.country);
assert.equal(R.parse(a.replaceAll(/ 06:\d\d:\d\d/g,'')).fields.localDate,'2026-11-15');
assert.equal(R.parse(a.replaceAll(/ 06:\d\d:\d\d/g,' 0X:??')).fields.localDate,'2026-11-15');
// OCR regression variants: interrupted product labels, pump code separators,
// unreadable unit, independent layout/contrast passes, and non-volume controls.
for(const [heading,pump,qty,expected] of [
  ['-- D:esel --','D1E 28','*Ilo sc : L 501 , 38*','diesel'],
  ['-- D1eseI --','DIE-28','*Ilosc 501,38*','diesel'],
  ['-- ?? --','DIE 28','L 501,38*','diesel'],
  ['-- ?? --','ADB 8','*Ilo$ c L 52,68*','adblue'],
  ['-- Ad B1ue --','ADB_8','*Quantity 52,68 L*','adblue'],
]){
  const altered=meer.replace('-- Diesel --',heading).replace('DIE_28',pump).replace('*Ilosc L 501.03*',qty);
  const out=R.parse(altered);
  assert.equal(out.fields.type,expected,heading);
  assert.equal(out.fields.liters,expected==='diesel'?'501.38':'52.68',qty);
}
assert.equal(R.parse(meer.replace('*Ilosc L 501.03*','*Ilosc 1501,38*')).fields.liters,'1501.38');
assert(!R.parse(meer.replace('*Ilosc L 501.03*','*Ilosc L EUR 501,38*')).fields.liters);
assert(!R.parse(meer.replace('*Ilosc L 501.03*','*Ilosc L 50138*')).fields.liters);
const degraded=meer.replace('-- Diesel --','-- ?? --').replace('DIE_28','??').replace('*Ilosc L 501.03*','??');
const enhanced=meer.replace('*Ilosc L 501.03*','*Ilosc L 501,38*');
const multi=R.parseCandidates(degraded,[enhanced]);
assert.equal(multi.fields.type,'diesel');assert.equal(multi.fields.liters,'501.38');
assert.equal(multi.fields.country,'BE');assert.equal(multi.fields.total,undefined);
assert(!multi.warnings.includes('volumeUnknown'));
const disagreement=R.parseCandidates(enhanced,[enhanced.replace('501,38','501,88')]);
assert.equal(disagreement.fields.liters,undefined);assert(disagreement.warnings.includes('volumeConflict'));
const otherType=enhanced.replace('Diesel','AdBlue').replace('DIE_28','ADB_8');
const typeConflict=R.parseCandidates(enhanced,[otherType]);
assert.equal(typeConflict.fields.type,undefined);assert(typeConflict.warnings.includes('typeConflict'));
assert.equal(R.parseCandidates(degraded,[enhanced.replaceAll('15.11.2026','16.11.2026')]).fields.liters,undefined);
assert(R.parseCandidates(a+'\n'+b,[a]).ambiguous);
// Regression based on the observed line order and misspelled type, using synthetic data.
const reorder=meer.replace('-- Diesel --','-- C:esel --').replace('DIE_28','DIE _7').replace('*Ilosc L 501.03*','L 501,03*\nIlosc');
const regrouped=reorder.replace('L 501,03*\nIlosc','Ilosc L 501,03*');
const field=R.parseCandidates(reorder,[regrouped]);
assert.equal(field.fields.type,'diesel');assert.equal(field.fields.liters,'501.03');
console.log('Receipt parser: all tests passed');
// FLEET audit: grouped volume, amount, odometer, duplicate receipt boundaries.
for(const liters of ['1 002,35','1\u00a0002,35','1\u202f002,35','1.002,35','1,002.35']){
  assert.equal(R.parse('DKV\nDiesel '+liters+' L').fields.liters,'1002.35',liters);
  assert.equal(R.parse(a.replace('*Ilosc L 501.03*','*Ilosc L '+liters+'*')).fields.liters,'1002.35',liters);
}
assert.equal(R.parse(a.replace('123456','123 456')).fields.odometer,'123456');
assert.equal(R.parse('DKV\nGesamtbetrag 1.234,56 EUR').fields.total,'1234.56');
assert.equal(R.parse('DKV\nDiesel 1 02,35 L').fields.liters,undefined);
assert.equal(R.parse('DKV\nDiesel 1.002.35 L').fields.liters,undefined);
assert(R.parse(dkv+'\n'+dkv.replace('Teststadt','Otherstadt').replaceAll('76,50','88,80')).ambiguous);
assert(R.parseCandidates(a,[a+'\n'+a]).ambiguous);
assert(R.parseCandidates(a,[a.replaceAll('15.11.2026','16.11.2026')]).ambiguous);
assert.equal(R.parseCandidates(a,[a.replace('123456','123457')]).fields.odometer,undefined);
assert.equal(R.parseCandidates(dkv,[dkv.replaceAll('152,92','153,92')]).fields.total,undefined);
assert(!R.parse('Esso\nFahrer Beispiel 28\nTestweg 3\nDKV').fields.address.includes('Fahrer'));
console.log('Fleet audit OCR regressions passed');
assert.equal(R.parse(a.replace('*Ilosc L 501.03*','*Ilosc 1 002,35 L*')).fields.liters,'1002.35');
assert.equal(R.parse('DKV\nDiesel 1\'002,35 L').fields.liters,'1002.35');
assert.equal(R.parse('DKV\nOdometer reading: 123.456').fields.odometer,'123456');
assert(R.parse('Esso Hamburg\nDKV\nDiesel 750,00 EUR\n15.11.2026\nShell Bremen\nDKV\nDiesel 310,00 L\n15.11.2026').ambiguous);
// Recheck 033: explicit pump numbers, ambiguous whitespace, corroborated totals.
const parseFuel=line=>R.parse('DKV\nEsso Hamburg\nDiesel\n'+line);
for(const [line,expected] of [
  ['Pumpe 1 350,00 L','350'],['Saeule 1 450,00 L','450'],
  ['Pumpe 1 350,00 L 1,599 EUR/l','350'],['Zp 1 350,00 l','350'],
  ['Diesel 1 002,35 L','1002.35'],['Diesel 1.350,00 L','1350'],
  ['Diesel 1 350,00 L 1,599 EUR/l\nGesamtbetrag 2158,65 EUR','1350'],
  ['Diesel 1 350,00 L 1,599 EUR/l\nGesamtbetrag 559,65 EUR','350']
]) assert.equal(parseFuel(line).fields.liters,expected,line);
assert.equal(R.parse(a.replace('*Ilosc L 501.03*','Nr 1 501,38 L')).fields.liters,'501.38');
for(const text of ['Diesel 1 350,00 L','Diesel 2 350,00 L','Diesel 1 350,00 L 1,599 EUR/l']){
  const res=parseFuel(text);assert.equal(res.fields.liters,undefined,text);assert(res.warnings.includes('volumeAmbiguous'));
}
assert.equal(parseFuel('LKW Diesel 1 152,92 EUR').fields.total,undefined);
assert(parseFuel('LKW Diesel 1 152,92 EUR').warnings.includes('totalAmbiguous'));
assert.equal(parseFuel('LKW Diesel 1 152,92 EUR\nGesamtbetrag 152,92 EUR').fields.total,'152.92');
assert.equal(parseFuel('LKW Diesel 1 152,92 EUR\nGesamtbetrag 1152,92 EUR').fields.total,'1152.92');
assert.equal(R.parseCandidates('DKV\nDiesel 1 350,00 L',['DKV\nDiesel 350,00 L']).fields.liters,undefined);
// Recheck 004/035: separate receipts vs legitimate merchant + payment slip.
for(const brand of ['ORLEN','Esso']){
  const pair=brand+'\nTestweg 1\nRechnung\nDKV\nDiesel 310,00 L\n'+brand+'\nOtherweg 2\nDKV\nGesamtbetrag 750,00 EUR';
  assert(R.parse(pair).ambiguous,brand);
}
assert.equal(R.parse('Shell Station Nord\nShell Deutschland Oil GmbH\nTestweg 3\nDKV\nDiesel 350,00 L\nGesamtbetrag 450,00 EUR\nKundenbeleg\nGesamtbetrag 450,00 EUR').fields.liters,'350');
assert(R.parse('DKV\nDiesel 350,00 L\nGesamtbetrag 450,00 EUR\nGesamtbetrag 750,00 EUR').ambiguous);
assert(R.parse('DKV\nBeleg-Nr. TEST001\nDiesel 350,00 L\nBeleg-Nr. TEST002\nGesamtbetrag 750,00 EUR').ambiguous);
assert(R.parseCandidates('DKV\nShell Nord\nDiesel 350,00 L',['DKV\nShell Sued\nDiesel 350,00 L']).ambiguous);
assert.equal(R.parse('Esso\nJan Kowalski 1234\nWX 1234\nTestweg 3\n12345 Teststadt\nDKV').fields.address,'Testweg 3, 12345 Teststadt');
console.log('Fleet recheck OCR regressions passed');
// 0.8 field scans of AS24 Meer (synthetic lines; no card, terminal or transaction data).
{
const meer=['AS24','AS 24 MEER','AMSTERJAMSTRAAT 7','2321 MEER','Paragon'];
const scan=a=>a.join('\n');
const footer=R.parse(scan([...meer,'data: 28.12. 2026 06:47:36','-- Diesel --','*Ilosc L 580,03*','AS24 Bonne route avec AS 24']));
assert(!footer.ambiguous,'footer slogan is not a second station');
assert.equal(footer.fields.localDate,'2026-12-28');
assert.equal(footer.fields.liters,'580.03');
const plus=R.parse(scan(['AS24','AS 2+ MEER','AMSTERJAMSTRAAT 7','2321 MEER','Paragon','-- Diesel --','*Ilosc L 580,03*']));
assert.equal(plus.fields.station,'AS 24 MEER');
assert.equal(plus.fields.country,'BE');
for(const odo of [['2Odometer readi ng 680224'],['Odometer','readi ng : 680224']])
  assert.equal(R.parse(scan([...meer,...odo,'--AdBlue --','*Quantity 52,68*'])).fields.odometer,'680224');
assert.equal(R.parseCandidates(scan([...meer,'data: 28.12.2126','-- Diesel --']),[scan([...meer,'data: 28.12.2026','-- Diesel --'])]).fields.localDate,'2026-12-28');
console.log('Field scan 0.8 regressions passed');
}
