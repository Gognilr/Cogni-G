'use strict';
// T05 source inspection is independent of the two comparison confirmations.
const {chromium}=require('playwright'),fs=require('node:fs'),assert=require('node:assert/strict');
const source=fs.readFileSync('src/renderer/pages/data-gateway/workbook-review.js','utf8');
(async()=>{
  const browser=await chromium.launch(process.platform==='win32'?{channel:'msedge'}:{});
  const errors=[];
  try{
    const page=await browser.newPage({offline:true,locale:'zh-CN'});
    page.on('pageerror',e=>errors.push(e.message));
    await page.setContent('<html lang="zh-CN"><div id="page-data-gateway" class="active"><main id="root"></main></div></html>');
    await page.evaluate(()=>{
      window.t=s=>s;window.ops=[];window.inc=0;
      const sheet={name:'X',rowNumbers:[4,6,8,21],review:{firstColumn:2,percentCells:['D6','D8','D21']},
        rows:[['期','收率','说明'],['前',0.0054,'<small>literal</small>'],['前',0,null],['后',0.55,'end']]};
      window.api={historian:{workbookReview:async req=>{
        window.ops.push(req.op);
        if(req.op==='open')return {ok:true,data:{sheet,id:'test'+(++window.inc)}};
        if(req.op==='status')return {ok:true,data:{allowed:true}};
        if(req.op==='close')return {ok:true};
        if(req.op==='verify') {
          if (window.delay) await new Promise(resolve=>{window.finish=resolve;});
          return {ok:true,data:{allowed:!window.deny}};
        }
        if(req.op==='compare')return {ok:true,data:{before:0.27,after:55,delta:54.73,beforeN:2,afterN:1,beforeRows:2,afterRows:1,
          methodVersion:1,groups:[],warnings:[],excluded:[],sources:[{address:'D8',period:'前',value:0}]}};
        throw Error('forbidden');
      }}};
    });
    await page.addScriptTag({content:source});
    await page.evaluate(()=>window.GwWorkbookReview.render(document.querySelector('#root')));
    const field=k=>page.locator('#gw-workbook-'+k);
    await field('open').click();await field('period-column').waitFor();
    const toggle=field('inspect-toggle'),body=field('source-body'),entry=field('source-number');
    assert.equal(await toggle.count(),1,'missing source-only view');
    assert.equal(await toggle.getAttribute('aria-expanded'),'false');
    await toggle.click();await body.locator('table').waitFor();
    assert.match(await body.innerText(),/D6.*0\.0054.*0\.54%/);
    assert.equal(await body.locator('small').count(),0);assert((await body.innerText()).includes('<small>literal</small>'));
    await page.getByText('下一条明细',{exact:true}).click();
    assert.match(await body.innerText(),/D8.*0.*0%/);assert((await body.innerText()).includes('空白'));
    await entry.fill('7');await entry.press('Enter');
    await page.getByText(/该行不在已读取/).waitFor();assert.equal(await body.textContent(),'');
    await entry.fill('21');await entry.press('Enter');await body.locator('table').waitFor();
    assert.match(await body.innerText(),/D21.*0\.55.*55%/);
    assert(!(await field('definition').isChecked()));assert(!(await field('coverage').isChecked()));
    assert(!(await page.evaluate(()=>window.ops.includes('compare'))));
    await page.evaluate(()=>{window.delay=true;});
    await page.getByText('上一条明细',{exact:true}).click();await page.waitForFunction(()=>!!window.finish);
    await toggle.click();await page.evaluate(()=>{window.delay=false;window.finish();});
    assert.equal(await body.textContent(),'');assert.equal(await toggle.getAttribute('aria-expanded'),'false');
    await field('definition').check();await field('coverage').check();await field('compare').click();
    await page.locator('[data-workbook-source-row="8"]').click();await field('trace').locator('h5').waitFor();
    assert.match(await field('trace').innerText(),/D8.*0.*0%/);
    await toggle.click();await body.locator('table').waitFor();
    await page.evaluate(()=>{window.deny=true;});await entry.fill('6');await entry.press('Enter');
    await toggle.waitFor({state:'detached'});
    const ops=await page.evaluate(()=>window.ops);
    assert.equal(ops.filter(op=>op==='compare').length,1);assert.equal(ops.filter(op=>op==='open').length,1);
    assert(ops.includes('close'));assert(ops.every(k=>['open','status','verify','compare','close'].includes(k)));
    assert(!((await page.locator('#root').innerText()).includes('0.0054')));
    assert.deepEqual(errors,[]);
    console.log('T05 SOURCE INSPECTION',browser.version(),'PASS original cells, blank, zero, keyboard, delayed close, trace and revoke');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
