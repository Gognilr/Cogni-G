'use strict';
// T04: synthetic cells + real calculation and real page; no picker, credential, file read IPC or persistence.
const {chromium} = require('playwright');
const fs = require('node:fs'), assert = require('node:assert/strict');
const {compareWorkbook} = require('../dist/services/workbook-review-comparison');
const source = fs.readFileSync('src/renderer/pages/data-gateway/workbook-review.js','utf8');
const sheet = {name:'Synthetic',rows:[
  ['期','批次','规格','收率','A','B','指标二'],
  ['P1','1','甲',0.96,96,100,0.92],
  ['P1','2','甲',null,172,200,0.94],
  ['P2','3','甲',0.95,95,100,0.93],
  ['P2','4','甲',0.85,170,200,0.91]
],rowNumbers:[1,2,5,8,9],review:{firstColumn:0,percentCells:['D2','D8','D9','G2','G5','G8','G9']}};
const spec={period:0,batch:1,group:2,metric:3,unit:'percent',before:'P1',after:'P2',
  numerator:4,denominator:5,sameDefinition:true,sameCoverage:true,sameBasis:true};
let passed=0,failed=0;
function check(label,fn){try{fn();passed++;}catch(e){failed++;console.error('FAIL',label,e.message.slice(0,125));}}
(async()=>{
  const result=compareWorkbook({sheet},spec);
  check('two scopes',()=>assert.deepEqual([result.beforeN,result.afterN,result.totalBeforeN,result.totalAfterN],[1,2,2,2]));
  check('mean vs total',()=>{assert.equal(result.before,96);assert(Math.abs(result.totalBefore-268/3)<1e-9);});
  const bad=structuredClone(sheet);bad.rows[2][5]=0;
  const invalid=compareWorkbook({sheet:bad},spec);
  check('bad basis is not zero',()=>assert.deepEqual([invalid.totalBefore,invalid.totalBeforeN,invalid.totalAfterN],[null,null,2]));
  const unconfirmed=compareWorkbook({sheet},{...spec,sameBasis:false});
  check('unconfirmed',()=>assert.deepEqual([unconfirmed.totalBeforeN,unconfirmed.totalAfterN],[null,null]));
  const browser=await chromium.launch(process.platform==='win32'?{channel:'msedge'}:{});
  try {
    const page=await browser.newPage({offline:true});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.setContent('<main id="page-data-gateway" class="active"><div id="root"></div></main>');
    await page.exposeFunction('calculate',input=>compareWorkbook({sheet},input));
    await page.evaluate(sheet=>{
      window.t=s=>s;window.ops=[];window.revoked=false;window.batchProblem=false;
      window.api={historian:{workbookReview:async req=>{
        window.ops.push(req.op);
        if(req.op==='open')return {ok:true,data:{id:'session',sheet}};
        if(req.op==='status'||req.op==='verify')return {ok:true,data:{allowed:!window.revoked}};
        if(req.op==='compare')return window.batchProblem?{ok:false,errorCode:'REVIEW_BATCH_IDENTITY'}:
          {ok:true,data:await window.calculate(req.spec)};
        if(req.op==='close')return {ok:true};
        throw Error('unexpected IPC');
      }}};
    },sheet);
    await page.addScriptTag({content:source});
    await page.evaluate(()=>window.GwWorkbookReview.render(document.querySelector('#root')));
    const field=id=>page.locator('#gw-workbook-'+id);
    await field('open').click();await field('period-column').waitFor();
    const summary=await page.locator('summary').innerText();
    check('show inferred columns',()=>{assert(summary.includes('B · 批次'));assert(summary.includes('C · 规格'));});
    await page.locator('summary').click();
    await field('numerator').selectOption('4');await field('denominator').selectOption('5');
    const confirm=async()=>{for(const id of ['definition','coverage','basis'])await field(id).check();};
    await confirm();await field('compare').click();await field('trace').waitFor();
    const view=await field('result').innerText();
    check('display both scopes',()=>{assert(view.includes('均值计入数量'));assert(view.includes('综合比率计入行数'));});
    check('physical row',()=>{assert(view.includes('D5'));assert(view.includes('分子和分母已计入综合比率'));});
    await page.locator('[data-workbook-source-row="5"]').click();
    await page.locator('#gw-workbook-trace h5').waitFor();
    const trace=await field('trace').innerText();check('source basis',()=>{assert(trace.includes('E5'));assert(trace.includes('F5'));});
    const flags=()=>page.evaluate(()=>['definition','coverage','basis'].map(k=>document.querySelector('#gw-workbook-'+k).checked));
    for(const [k,v,want] of [['metric-column','6',[false,false,false]],['unit','number',[false,false,false]],
      ['unit','percent',[false,false,false]],['group','',[true,false,true]],['batch','',[false,false,false]]]){
      await confirm();await field(k).selectOption(v);
      const actual=await flags();check('stale confirmation '+k,()=>assert.deepEqual(actual,want));
    }
    await field('batch').selectOption('1');await confirm();await page.locator('summary').click();
    await page.evaluate(()=>{window.batchProblem=true;});await field('compare').click();
    await page.waitForFunction(()=>document.querySelector('#gw-workbook-status').innerText.includes('重复批次'));
    const focused=await page.evaluate(()=>[document.querySelector('details').open,document.activeElement.id]);
    check('direct correction',()=>assert.deepEqual(focused,[true,'gw-workbook-batch']));
    await page.evaluate(()=>{window.revoked=true;window.batchProblem=false;});
    await field('compare').click();await field('period-column').waitFor({state:'detached'});
    const ops=await page.evaluate(()=>window.ops);
    check('no extra calls',()=>{assert.equal(ops.filter(k=>k==='compare').length,2);assert(ops.includes('close'));assert(ops.every(k=>['status','open','verify','compare','close'].includes(k)));});
    check('page errors',()=>assert.deepEqual(errors,[]));
    console.log('T04 read-only scope and confirmations',browser.version(),passed,'/',passed+failed);
    if(failed)process.exitCode=1;
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
