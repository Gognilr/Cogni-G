'use strict';
// Simulated workbook and IPC only: a stuck permission check must not indefinitely retain the sheet.
const {chromium}=require('playwright');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const source=fs.readFileSync('src/renderer/pages/data-gateway/workbook-review.js','utf8');
(async()=>{
  const browser=await chromium.launch(process.platform==='win32'?{channel:'msedge'}:{});
  const errors=[];
  try{
    const page=await browser.newPage({offline:true,locale:'zh-CN'});
    page.on('pageerror',err=>errors.push(err.message));
    await page.clock.install();
    await page.setContent('<main id="root"></main>');
    await page.evaluate(()=>{
      window.t=x=>x;
      const sheet={name:'TEMP-ONLY',rowNumbers:[1,2,3],review:{firstColumn:0,percentCells:['B2','B3']},
        rows:[['期','收率'],['2026-01',0],['2026-02',0.01]]};
      const valid={before:0,after:1,delta:1,beforeN:1,afterN:1,beforeRows:1,afterRows:1,
        methodVersion:1,groups:[],warnings:[],excluded:[],sources:[
          {address:'B2',period:'2026-01',value:0},{address:'B3',period:'2026-02',value:1}]};
      window.state={ops:[],serial:0,stall:false,valid};
      window.api={historian:{workbookReview:async request=>{
        state.ops.push(request.op);
        switch(request.op){
          case 'open': return {ok:true,data:{sheet,id:'book'+(++state.serial)}};
          case 'compare': return {ok:true,data:state.bad?state.next:valid};
          case 'status': return {ok:true,data:{allowed:true}};
          case 'close': return {ok:true,data:{closed:true}};
          case 'verify':
            if(state.stall) await new Promise(resolve=>{state.release=resolve;});
            return {ok:true,data:{allowed:true}};
          default: throw Error('unexpected operation');
        }
      }}};
      window.click=key=>document.querySelector('#gw-workbook-'+key).click();
      window.view=()=>document.querySelector('#root').innerText;
    });
    await page.addScriptTag({content:source});
    await page.evaluate(()=>GwWorkbookReview.render(document.querySelector('#root')));
    const open=async()=>page.evaluate(()=>{click('open');});
    const compare=async()=>page.evaluate(()=>{click('definition');click('coverage');click('compare');});
    const shown=()=>page.evaluate(()=>view());
    await open();await compare();
    assert.match(await shown(),/0%.*1%/);
    await page.evaluate(()=>{state.stall=true;});
    await page.clock.runFor(1501);
    const before=await page.evaluate(()=>state.ops.filter(x=>x==='verify').length);
    assert.equal(await page.evaluate(()=>typeof state.release),'function');
    await page.clock.runFor(4501);
    assert.doesNotMatch(await shown(),/TEMP-ONLY|2026-01|比较完成|实际差异/,'verify timeout must clear all prior input and result');
    assert.match(await shown(),/暂时无法核实/);
    assert.equal(await page.evaluate(()=>state.ops.filter(x=>x==='verify').length),before,'one in-flight check only');
    assert.equal(await page.evaluate(()=>state.ops.at(-1)),'close');
    await page.evaluate(()=>{state.stall=false;state.release();});
    assert.doesNotMatch(await shown(),/TEMP-ONLY|2026-01|比较完成|实际差异/);
    await page.evaluate(()=>click('retry'));await open();await compare();
    assert.match(await shown(),/0%.*1%/);
    // Replacing an old, unresolved verification must not let its timer clear the new workbook.
    await page.evaluate(()=>{state.stall=true;});
    await page.clock.runFor(1501);
    await page.evaluate(()=>{state.stall=false;});await open();await compare();
    await page.clock.runFor(6001);await page.evaluate(()=>state.release());
    assert.match(await shown(),/0%.*1%/);
    for(const index of [0,1,2,3,4,5,6,7,8]){
      await page.evaluate(i=>{
        const v=state.valid;
        state.bad=true;
        state.next=[null,{}, {...v,methodVersion:2}, {...v,after:NaN}, {...v,beforeN:2}, {...v,delta:-1},
          {...v,groups:null}, {...v,sources:[{address:'B4',period:'2026-02',value:1}]}, {...v,totalBefore:Infinity}][i];
        click('compare');
      },index);
      assert.doesNotMatch(await shown(),/比较完成|实际差异/,'malformed '+index);
      assert.match(await shown(),/无法完整读取/);
      await page.evaluate(()=>{state.bad=false;click('retry');});await open();await compare();
      assert.match(await shown(),/0%.*1%/);
    }
    await page.evaluate(()=>GwWorkbookReview.dispose());
    assert.deepEqual(errors,[]);
    console.log('PASS T06 verify silence, late response, replacement and 9 invalid result receipts',browser.version());
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
