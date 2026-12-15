'use strict';
// Synthetic serials, no file I/O. Run this script with TZ=Asia/Tokyo and TZ=America/Los_Angeles as well.
const assert=require('node:assert/strict');
const {Worker}=require('node:worker_threads');
const path=require('node:path');
const XLSX=require('xlsx');
async function parse(date1904,serials) {
  const book=XLSX.utils.book_new();
  const sheet=XLSX.utils.aoa_to_sheet([['时期','指标'],...serials.map((n,i)=>[n,i])]);
  for (let i=0;i<serials.length;i++) sheet['A'+(i+2)].z=i===0?'yyyy-mm-dd':'yyyy-mm-dd hh:mm:ss.000';
  XLSX.utils.book_append_sheet(book,sheet,'明细');
  book.Workbook={WBProps:{date1904}};
  const buffer=XLSX.write(book,{type:'buffer',bookType:'xlsx',cellStyles:true});
  const worker=new Worker(path.resolve(__dirname,'../dist/services/xlsx-parse-worker.js'),{
    workerData:{buffer,review:'detail',selection:{kind:'index',index:0},
      limits:{maxRows:10001,maxColumns:256,maxCells:200000,maxCellChars:8192,maxTotalStringChars:4194304}}
  });
  try {
    return await new Promise((resolve,reject)=>{
      worker.once('message',resolve);worker.once('error',reject);
      worker.once('exit',()=>reject(Error('no calendar receipt')));
    });
  } finally { await worker.terminate(); }
}
(async()=>{
  for (const date1904 of [false,true]) {
    const first=46388-(date1904?1462:0); // 2027-01-01, midnight
    const actual=await parse(date1904,[first,first-0.125,first+0.25,first+1/1024]);
    assert.equal(actual.ok,true);
    assert.deepEqual(actual.sheets[0].rows.slice(1),[
      ['2027-01-01T00:00:00',0],['2026-12-31T21:00:00',1],
      ['2027-01-01T06:00:00',2],['2027-01-01T00:01:24.375',3],
    ]);
  }
  // The fake Excel leap day cannot be converted and must not become numeric metric 60.
  assert.equal((await parse(false,[60])).errorCode,'REVIEW_DATE');
  const valid=await parse(true,[60]);
  assert.equal(valid.sheets[0].rows[1][0],'1904-03-01T00:00:00');
  console.log('PASS XLSX calendar: '+Intl.DateTimeFormat().resolvedOptions().timeZone+', both epochs, midnight, previous year, milliseconds, invalid date');
})().catch(e=>{console.error(e);process.exitCode=1;});
