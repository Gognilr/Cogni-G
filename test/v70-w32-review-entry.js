'use strict';
// Real tab routing, B4 restoration, click bridge and workbench. No files or actual credentials.
const fs=require('node:fs'),assert=require('node:assert/strict'),{chromium}=require('playwright');
const read=p=>fs.readFileSync('src/renderer/'+p,'utf8');
function part(text,first,last) {
  const i=text.indexOf(first), j=text.indexOf(last,i);
  assert(i>=0&&j>i,first);
  return text.slice(i,j);
}
const ui=read('pages/ui-components.js'), app=read('app.js'), gateway=read('pages/page-data-gateway.js');
const fragments=[
  '(function(){'+part(ui,'var _actionRegistry =','// P1-4：gwTabs')+'})();',
  part(app,'var _pageStateCache =','function _saveLastPage('),
  read('pages/data-gateway/workbook-review.js'),
  part(gateway,'var _dgActiveTab =','function _dgRenderOnboardingTab()')+
    part(gateway,"window['getPageState_page-data-gateway']", '// ═══')+
    'gwRegisterActions({'+gateway.split('\n').find(s=>s.includes("'dg.switchTab': function"))+'});',
];
(async()=>{
  const browser=await chromium.launch(process.platform==='win32'?{channel:'msedge'}:{});
  try {
    const failures=[];
    for(const scenario of ['dictionary','processes','denied','unavailable','normal']){
      const page=await browser.newPage({offline:true,locale:'zh-CN'});
      page.on('pageerror',e=>failures.push(String(e)));
      await page.setContent('<section id="page-data-gateway" class="active"><main id="host"></main></section><main id="other"></main>');
      await page.evaluate(kind=>{
        const w=window;
        w.t=w.escapeHtml=String;
        w.currentUserInfo={id:1,role:'operator'};
        w.calls=[];w.hostNode=document.querySelector('#host');
        w.getPageContentEl=()=>w.hostNode;
        w.showSkeleton=el=>{el.textContent='加载中';};
        w._dgRenderPipelineTab=()=>w.calls.push('pipeline');
        w.ensureFieldMeta=async()=>{
          w.calls.push('dictionary');
          if(kind==='dictionary')await new Promise(resolve=>{w.release=resolve;});
        };
        w.api={graph:{listProcesses:async()=>{
          w.calls.push('processes');
          if(kind!=='normal'&&kind!=='dictionary')await new Promise(resolve=>{w.release=resolve;});
          return {ok:true,data:[{process_code:'A'}]};
        }},settingsControl:{getPreference:()=>new Promise(resolve=>{
          w.restore=tab=>resolve({ok:true,data:JSON.stringify({tab})});
        })},historian:{workbookReview:async req=>{
          w.calls.push(req.op);
          if(req.op==='close')return {ok:true};
          if(req.op!=='status')throw Error('no picker or data allowed');
          if(kind==='unavailable')throw Error('lookup failed');
          return kind==='denied'?{ok:false,errorCode:'REVIEW_DENIED'}:{ok:true,data:{allowed:true}};
        }}};
      },scenario);
      for(const content of fragments)await page.addScriptTag({content});
      await page.evaluate(()=>{
        window.rendering=renderDataGateway();
        window.restoring=window.restorePageState('page-data-gateway');
      });
      if(scenario==='normal'){
        await page.evaluate(()=>window.rendering);
        assert.deepEqual(await page.evaluate(()=>window.calls),['dictionary','processes','pipeline']);
        await page.evaluate(()=>{window.restore('workbook-review');return window.restoring;});
        assert.equal(await page.locator('#gw-workbook-open').count(),1);
        await page.close();continue;
      }
      const review=page.getByText('本机核对',{exact:true});
      assert.equal(await review.count(),1,'the workbook tab must not wait on '+scenario);
      await review.focus();await review.press('Enter');
      const open=page.locator('#gw-workbook-open');
      assert.equal(await open.count(),1);
      assert.equal(await open.isDisabled(),['denied','unavailable'].includes(scenario));
      if(scenario==='denied')assert.match(await page.locator('#gw-workbook-status').textContent(),/单机档/);
      if(scenario==='unavailable')assert.match(await page.locator('#gw-workbook-status').textContent(),/暂时无法核实/);
      const kept=await page.evaluate(async()=>{
        const original=document.querySelector('#gw-workbook-open');
        window.release();window.restore('pipeline');await Promise.all([window.rendering,window.restoring]);
        await Promise.resolve();
        return original===document.querySelector('#gw-workbook-open')&&_dgProcess===''&&
          window.calls.filter(x=>x==='status').length===1&&!window.calls.some(x=>['pipeline','open','close'].includes(x));
      });
      assert.equal(kept,true,'late init or B4 must not replace the local view');
      const left=await page.evaluate(async()=>{
        window['leave_page-data-gateway']();
        document.querySelector('#page-data-gateway').classList.remove('active');
        window.hostNode=document.querySelector('#other');
        window['applyPageState_page-data-gateway']({tab:'pipeline'});
        await Promise.resolve();await Promise.resolve();
        return window.hostNode.textContent===''&&window.calls.at(-1)==='close';
      });
      assert.equal(left,true,'late page state must not paint the next page');
      await page.close();
    }
    assert.deepEqual(failures,[]);
    console.log('PASS workbook entry',browser.version(),'pending dictionary/process, grant/deny/error, normal pipeline & restore, page leave');
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
