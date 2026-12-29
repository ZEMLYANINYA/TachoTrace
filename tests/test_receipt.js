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
assert.deepEqual(d.fields,{provider:'DKV',type:'diesel',localDate:'2026-11-12T06:31',odometer:'123450',liters:'76.5',total:'152.92',currency:'EUR',station:'Autohof Teststadt · Esso',address:'Testweg 3, 12345 Teststadt'});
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
assert.deepEqual(r.fields,{provider:'AS24',type:'diesel',localDate:'2026-11-15T06:47',odometer:'123456',liters:'501.03',station:'AS 24 TEST',address:'TESTSTRAAT 7, 1234 TEST'});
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
assert(!F.possibleDuplicate([x],{...y,localDate:'2026-11-12T07:26'}));
assert(!F.possibleDuplicate([x],{...y,id:'1'}));
console.log('Receipt parser: all tests passed');
