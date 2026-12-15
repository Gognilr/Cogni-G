'use strict';
// First sheet newest first; replacement also reorders columns and crosses a year.
const assert=require('node:assert/strict'),fs=require('node:fs'),{chromium}=require('playwright');
const {compareWorkbook}=require('../dist/services/workbook-review-comparison');
const source=fs.readFileSync('src/renderer/pages/data-gateway/workbook-review.js','utf8');

const first = {name:'A',rowNumbers:[1,2,3,4,5],review:{firstColumn:0,percentCells:['C2','C3','C4','C5']},
  rows:[['期','批次','收率'],['2026-12','R01',0.90],['2026-12','R02',0.88],
    ['2026-11','R03',0.92],['2026-11','R04',0.96]]};
const second = {name:'B',rowNumbers:[1,2,3,4,6],review:{firstColumn:0,percentCells:['B2','B3','B4','B6']},
  rows:[['备注','收率','批次','期'],['change',0.96,'R11','2027-01'],['',0.84,'R12','2027-01'],
    ['',0.90,'R13','2026-12'],['',0.80,'R14','2026-12']]};
(async()=>{
  const browser=await chromium.launch(process.platform==='win32'?{channel:'msedge'}:{});
  try{
    const page=await browser.newPage({offline:true,locale:'zh-CN'});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.setContent('<html lang="zh-CN"><main id="page-data-gateway" class="active"><section id="root"></section></main></html>');
    await page.exposeFunction('calc',(sheet,spec)=>compareWorkbook({sheet},spec));
    await page.evaluate(()=>{
      window.t=s=>s;
      window.api={historian:{workbookReview:async req=>{
        switch(req.op){
          case 'verify':case 'status':return {ok:true,data:{allowed:true}};
          case 'open':return {ok:true,data:{id:window.which,sheet:window.fixture}};
          case 'close':return {ok:true};
          case 'compare':return {ok:true,data:await window.calc(window.fixture,req.spec)};
          default:throw Error('unexpected IPC');
        }
      }}};
    });
    await page.addScriptTag({content:source});
    await page.evaluate(()=>window.GwWorkbookReview.render(document.querySelector('#root')));
    const field=k=>page.locator('#gw-workbook-'+k);

    async function open(sheet) {
      await page.evaluate(data=>{window.which=data.name;window.fixture=data;},sheet);
      await field('open').click();await field('definition').waitFor();
      assert.equal(await field('definition').isChecked(),false);
      assert.equal(await field('coverage').isChecked(),false);
      assert.equal(await field('result').textContent(),'');
    }
    async function compare(before,after,delta){
      await field('definition').check();await field('coverage').check();
      await field('compare').click();
      await field('trace').waitFor({timeout:2500});
      const body=await field('result').textContent();
      assert.ok(body.includes('实际差异：'+before+'% → '+after+'%'),body.slice(0,80));
      assert.ok(body.includes('本期减基期：'+delta+' 个百分点'),body.slice(0,80));
    }
    await open(first);await compare(94,89,-5);
    await open(second);
    assert.equal(await field('metric-column').inputValue(),'1');
    assert.equal(await field('batch').inputValue(),'2');
    assert.equal(await field('period-column').inputValue(),'3');
    await compare(85,90,5);
    await field('before').selectOption('2027-01');
    await field('after').selectOption('2026-12');
    assert.equal(await field('definition').isChecked(),false);
    assert.equal(await field('coverage').isChecked(),false);
    assert.equal(await field('result').textContent(),'');
    await compare(90,85,-5);
    assert.deepEqual(errors,[]);
    console.log('PASS T06 ORDER + REAL CALCULATION',browser.version(),'-5 / +5 / -5');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
