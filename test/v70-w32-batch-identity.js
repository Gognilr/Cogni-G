'use strict';
// T05: genuine XLSX bytes and the review worker only. No picker, Filesystem or grants.
const assert = require('node:assert/strict');
const {Worker} = require('node:worker_threads');
const path = require('node:path');
const XLSX = require('xlsx');
const {compareWorkbook} = require('../dist/services/workbook-review-comparison');

async function open() {
  const book = XLSX.utils.book_new();
  const detail = XLSX.utils.aoa_to_sheet([
    ['时期','批号','指标','分组','分子','分母'],
    ['A',1,9,0.1,30,3],['B','001',10,0.1,80,4],['C','1',7,0.1],['D',2,11,0.1],
    ['E','000',4,'10%'],['F',0,3,'10%'],['G','001',5],['G',1,6],
    ['H','001',5],['H','1',6],
  ]);
  detail.D2.z = detail.D4.z = '0%';
  detail.B2.z = detail.B7.z = detail.B9.z = '000';
  XLSX.utils.book_append_sheet(book,detail,'明细');
  const buffer = XLSX.write(book,{type:'buffer',bookType:'xlsx',cellStyles:true});
  const visible = XLSX.read(buffer,{type:'buffer',cellNF:true}).Sheets['明细'];
  assert.equal(visible.D2.w,'10%');assert.equal(visible.D3.w,'0.1');
  assert.equal(visible.B2.w,'001');assert.equal(visible.B3.w,'001');
  assert.equal(visible.B6.w,'000');assert.equal(visible.B7.w,'000');
  const worker = new Worker(path.resolve(__dirname,'../dist/services/xlsx-parse-worker.js'),{
    workerData:{buffer,review:'detail',selection:{kind:'index',index:0},
      limits:{maxRows:10001,maxColumns:256,maxCells:200000,maxCellChars:8192,maxTotalStringChars:4194304}}
  });
  try {
    const reply=await new Promise((resolve,reject)=>{
      worker.once('message',resolve);worker.once('error',reject);
      worker.once('exit',()=>reject(Error('worker exited before a receipt')));
    });
    assert.equal(reply.ok,true);
    const sheet=reply.sheets[0];
    assert.equal(sheet.rows[1][1],1);assert.equal(sheet.rows[2][1],'001');
    return {sheet};
  } finally {await worker.terminate();}
}

(async()=>{
  const input=await open();
  function compare(before,after,byRows=false) {
    return compareWorkbook(input,{period:0,metric:2,batch:byRows?undefined:1,before,after,
      unit:'number',sameDefinition:true,sameCoverage:true});
  }
  for (const [a,b] of [['A','B'],['B','A'],['E','F'],['G','D']]) {
    assert.throws(()=>compare(a,b),err=>err.errorCode==='REVIEW_BATCH_AMBIGUOUS',a+'/'+b);
    assert.ok(compare(a,b,true).warnings.includes('REVIEW_BY_ROWS'));
  }
  assert.throws(()=>compare('A','C'),err=>err.errorCode==='REVIEW_BATCH_IDENTITY');
  assert.equal(compare('B','C').after,7); // text "001" and text "1" remain distinct
  assert.equal(compare('H','D').beforeN,2);
  assert.equal(compare('A','D').after,11); // unrelated period excluded
  assert.equal(compare('B','D').after,11);
  function grouped(before,after) {
    return compareWorkbook(input,{period:0,metric:2,group:3,before,after,unit:'number',
      numerator:4,denominator:5,sameBasis:true,sameDefinition:true,sameCoverage:true});
  }
  for(const [before,after] of [['A','B'],['B','A'],['A','E']]) {
    const value=grouped(before,after);
    assert.equal(value.fixedMixAfter,null,'mixed percentage and raw groups are not comparable');
    assert.deepEqual(value.groups,[]);
    assert.ok(value.warnings.includes('REVIEW_GROUP_FORMAT'));
    assert.equal(value.beforeN,1);assert.equal(value.afterN,1);
  }
  const mixed=grouped('A','B');
  assert.deepEqual([mixed.before,mixed.after,mixed.totalBefore,mixed.totalAfter],[9,10,10,20]);
  for(const [before,after,name,value] of [['A','C','10%',7],['B','D','0.1',11],['E','F','10%',3]]){
    const same=grouped(before,after);
    assert.equal(same.groups[0].name,name);
    assert.equal(same.fixedMixAfter,value);
    assert.ok(!same.warnings.includes('REVIEW_GROUP_FORMAT'));
  }
  assert.equal(compare('A','B',true).warnings.includes('REVIEW_GROUP_FORMAT'),false);
  console.log('PASS T03 XLSX: mixed group formats suppress only the group comparison');
  console.log('PASS T05 XLSX: zero-padded mixed batch identities, by-row opt-in and distinct text IDs');
})().catch(error=>{console.error(error);process.exitCode=1;});
