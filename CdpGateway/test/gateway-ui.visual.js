'use strict';

/** Isolated Chromium on the actual packaged gateway renderer. No models or external requests. */
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const http=require('node:http');
const path=require('node:path');
const { chromium }=require('playwright');

const renderer=process.env.COGNI_GATEWAY_RENDERER||path.resolve(__dirname,'../src/renderer');
const baseline=process.env.COGNI_GATEWAY_VERIFY_BASELINE==='1';
const shots=process.env.COGNI_GATEWAY_SCREENSHOTS;
const resourceTypes={'/':'text/html','/app.js':'text/javascript','/i18n.js':'text/javascript','/styles.css':'text/css'};
const models=[
  {label:'工艺对照 · 模型 A',model:'fixture-alpha',baseUrl:'https://example.invalid/v1',credentialRef:'synthetic-ref',timeout:120},
  {label:'复核模型 B',model:'fixture-beta',baseUrl:'https://example.invalid/v1',credentialRef:'synthetic-ref',timeout:120},
];
const auditRows=[
  {ts:'2026-12-10T01:00:00Z',event:'confirmed',label:'工艺对照 · 模型 A',model:'fixture-alpha',target:'example.invalid',task_code:'SAMPLE-0047',input_manifest_prefix:'102938a'},
  {ts:'2026-12-10T01:00:03Z',ok:true,label:'工艺对照 · 模型 A',model:'fixture-alpha',target:'example.invalid',task_code:'SAMPLE-0047',duration_ms:2396,finish_reason:'stop',response_chars:328},
  {ts:'2026-12-10T01:00:04Z',ok:false,label:'复核模型 B',model:'fixture-beta',target:'example.invalid',task_code:'SAMPLE-0047',duration_ms:3120,error:'合成提示：服务未响应'},
];
async function main(){
  const dictionary=JSON.parse(await fs.readFile(path.join(renderer,'locales/en.json'),'utf8'));
  const server=http.createServer(async(req,res)=>{
    const target=new URL(req.url,'http://127.0.0.1').pathname;
    if(!resourceTypes[target]){res.writeHead(404).end();return;}
    res.setHeader('content-type',resourceTypes[target]+'; charset=utf-8');
    res.end(await fs.readFile(path.join(renderer,target==='/'?'index.html':target.slice(1))));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let browser;
  const target='http://127.0.0.1:'+server.address().port;
  try {
    browser=await chromium.launch({executablePath:process.env.COGNI_CHROMIUM||undefined,args:['--no-sandbox']});
    const errors=[], external=[];
    async function open(state={},viewport={width:960,height:700},colorScheme='dark',zoom=1){
      const ctx=await browser.newContext({viewport,colorScheme,timezoneId:'Asia/Shanghai',deviceScaleFactor:1});
      await ctx.route('**/*',r=>{
        if(new URL(r.request().url()).origin===target)return r.continue();
        external.push(r.request().url());return r.abort();
      });
      const page=await ctx.newPage();page.on('pageerror',e=>errors.push(String(e)));
      await page.addInitScript(({dictionary,models,auditRows,state,zoom})=>{
        localStorage.setItem('gw_theme',state.theme||'system');
        localStorage.setItem('gw_language',state.language||'zh');
        if(zoom!==1) document.addEventListener('DOMContentLoaded',()=>{document.body.style.zoom=String(zoom);});
        if(state.noBridge) return;
        const pause=ms=>new Promise(r=>setTimeout(r,ms));
        window.fixture={sends:0,tests:0,saves:0,opens:0,exports:0,aborts:0,mode:state};
        window.api={
          cdp:{
            openFile:async()=>{fixture.opens++;return {ok:true,token:'synthetic-local-token',fileName:'SAMPLE-0047.cdp'};},
            loadSelectedFile:async token=>{
              if(token!=='synthetic-local-token')throw Error('wrong fixture token');
              await pause(40);
              return state.invalidFile?{ok:false,error:'合成完整性校验未通过'}:{ok:true,payload:{
                task:{task_name:'针状焦 · 合成班次稳定性复核',task_code:'SAMPLE-0047',task_type:'复核'},
                request:{messages:[{role:'system',content:'Synthetic fixture only. No plant or sensitive data.'},{role:'user',content:'合成变量 X 与质量 Y 是否同步变化？'}]}
              }};
            },
            exportResult:async()=>{fixture.exports++;return {ok:false,canceled:true};},
            exportMultiResults:async()=>{fixture.exports++;return {ok:false,canceled:true};},
          },
          gateway:{
            prepare: async(_,m)=>({ok:true,expiresAt:new Date(Date.now()+60_000).toISOString(),token:'synthetic-preview-token',
              requests:m.map(x=>({label:x.label,model:x.model,target:'https://example.invalid/v1',bodySha256:'2'.repeat(64),body:JSON.stringify({input:'Synthetic fixture only'})}))}),
            sendMulti: async(_,m,confirmation)=>{
              fixture.sends++;fixture.last=confirmation;
              const valid=confirmation&&confirmation.token==='synthetic-preview-token'&&confirmation.hashes.length===m.length;
              if(!valid)throw Error('confirmation required');
              await pause(80);
              return {ok:true,failCount:m.length>1?1:0,results:m.map((x,i)=>i===0?{ok:true,label:x.label,modelId:x.model,
                rawResponse:'SYNTHETIC FIXTURE RESPONSE',result:{recommendations:[{action_target_name:'模拟温度 X',goal_text:'核对趋势，勿作为现场工艺建议',recommendation_type:'parameter_adjustment',priority_level:2,confidence_level:'medium',action_direction:'maintain'}]}}
                :{ok:false,label:x.label,error:'合成提示：服务未响应'})};
            },
            onProgress:()=>{},offProgress:()=>{},abort:async()=>{fixture.aborts++;return {ok:true};},
          },
          config:{
            listPresets:async()=>[{id:'deepseek',name:'DeepSeek',defaultModel:'deepseek-chat',baseUrl:'https://example.invalid/v1'},{id:'openai',name:'OpenAI',defaultModel:'gpt-4o',baseUrl:'https://example.invalid/v1'},{id:'custom',name:'自定义'}],
            getModels:async()=>{await pause(state.modelReadDelay||0);if(state.failedModels)throw Error('fixture model read failed');return state.noModels?[]:models;},
            testConnection:async()=>{fixture.tests++;throw Error('合成错误：接口不可达');},
            saveModels:async()=>{fixture.saves++;return {ok:true};},
          },
          audit:{
            list:async()=>{await pause(state.auditDelay||0);if(state.failedAudit)throw Error('fixture audit read failed');return state.noAudit?[]:auditRows;},
            path:async()=>'/synthetic/gateway-audit.jsonl'
          },
          locale:{dictionary:async()=>dictionary,setLanguage:async()=>true},
        };
      },{dictionary,models,auditRows,state,zoom});
      await page.goto(target,{waitUntil:'domcontentloaded'});
      return page;
    }
    const nav=(page,key)=>page.locator('.gw-tab[data-tab="'+key+'"]');
    const shot=async(page,name)=>{if(shots){await fs.mkdir(shots,{recursive:true});await page.screenshot({path:path.join(shots,name+'.png'),fullPage:true,animations:'disabled'});}};
    const page=await open();
    await page.locator('#dropZone').waitFor();
    if(!baseline) await page.getByText('文件本身不加密',{exact:true}).waitFor();
    await shot(page,'01-send');
    await page.locator('#dropZone').click();await page.locator('#cardSend').waitFor();await page.waitForTimeout(baseline?1900:100);
    await shot(page,'02-review');
    await page.locator('#btnSend').click();await page.locator('[data-action="confirm-outbound"]').waitFor();
    if(!baseline){
      assert.equal(await page.locator('#gwOutboundDialog').evaluate(e=>e.open),true);
      assert.equal(await page.evaluate(()=>document.activeElement.dataset.action),'cancel-outbound');
      assert.equal(await page.evaluate(()=>fixture.sends),0);
      await page.keyboard.press('Escape');
      await page.locator('#gwOutboundDialog').waitFor({state:'detached'});
      assert.equal(await page.evaluate(()=>document.activeElement.id),'btnSend');
      assert.equal(await page.evaluate(()=>fixture.sends),0);
      await page.locator('#btnTogglePreview').click();
      assert.equal(await page.locator('#btnTogglePreview').getAttribute('aria-expanded'),'true');
      assert.match(await page.locator('#dataPreview').innerText(),/Synthetic fixture only/);
      await page.locator('#btnTogglePreview').click();
      await page.locator('#btnSend').click();
      await page.locator('#gwOutboundDialog details summary').first().click();
      assert.match(await page.locator('#gwOutboundDialog pre').first().textContent(),/Synthetic fixture only/);
    }else{
      await page.locator('[data-action="confirm-outbound"]').locator('../..').locator('summary').first().click().catch(()=>{});
    }
    await shot(page,'03-confirm');
    await page.locator('[data-action="confirm-outbound"]').click();
    await page.locator('#cardResult').waitFor();
    await shot(page,'04-results');
    if(!baseline){
      assert.equal(await page.evaluate(()=>fixture.sends),1);
      assert.match(await page.locator('#resultList').innerText(),/调用完成.*调用失败/s);
      assert.deepEqual(await page.evaluate(()=>fixture.last.hashes),['2'.repeat(64),'2'.repeat(64)]);
      await page.locator('#btnRawResp').click();
      assert.match(await page.locator('#rawContent').textContent(),/SYNTHETIC FIXTURE RESPONSE/);
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('#rawModal').evaluate(e=>e.open),false);
      await page.locator('#btnRawResp').click();
      await page.locator('#rawContent').click();
      assert.equal(await page.locator('#rawModal').evaluate(e=>e.open),true);
      await page.mouse.click(4,4);
      await page.locator('#rawModal').waitFor({state:'hidden'});
      assert.equal(await page.evaluate(()=>fixture.sends),1);
      await page.locator('#btnExportMulti').click();
      assert.equal(await page.evaluate(()=>fixture.exports),1);
    }
    await nav(page,'config').click();await page.locator('.gw-mc-item').first().waitFor();
    await shot(page,'05-models');
    if(!baseline){
      assert.equal(await page.locator('#tab-config').getAttribute('aria-labelledby'),'gw-nav-config');
      await page.locator('.gw-preset-card[data-preset-id=custom]').getByText('自定义',{exact:true}).waitFor();
      await page.locator('[data-action="edit-model"]').first().click();
      assert.equal(await page.locator('#cfgApiKey').inputValue(),'');
      await page.locator('#btnTest').click();
      await page.getByText('连接失败：合成错误：接口不可达').waitFor();
      assert.equal(await page.locator('#btnTest').isEnabled(),true);
      await page.locator('[data-action="hide-model-form"]').first().click();
      await page.locator('[data-action="delete-model"]').first().click();
      assert.equal(await page.evaluate(()=>document.activeElement.dataset.action),'cancel-toast');
      await page.keyboard.press('Escape');
      assert.equal(await page.evaluate(()=>fixture.saves),0);
    }
    await nav(page,'prompt').click();await shot(page,'06-prompt');
    await nav(page,'audit').click();await page.locator('.gw-table tbody tr').first().waitFor();
    await shot(page,'07-audit');
    if(!baseline){
      assert.equal(await page.locator('.gw-table tbody tr').count(),3);
      await nav(page,'audit').focus();await page.keyboard.press('Home');
      assert.equal(await nav(page,'send').getAttribute('aria-selected'),'true');
      assert.equal(await page.evaluate(()=>document.activeElement.id),'gw-nav-send');

      const portal=await open({theme:'light',language:'en'},{width:460,height:760},'dark',1.125);
      await portal.locator('#gwLanguage').waitFor();
      await portal.waitForFunction(()=>document.documentElement.lang==='en');
      await portal.getByText('The file itself is not encrypted',{exact:true}).waitFor();
      await portal.locator('.gw-tab[data-tab=config]').click();
      assert.match(await portal.locator('#gwPageTitle').innerText(),/Model/i);
      await portal.locator('.gw-preset-card[data-preset-id=custom]').getByText('Custom',{exact:true}).waitFor();
      assert.match(await portal.locator('.gw-mc-label').first().innerText(),/工艺对照/,'user-entered names retain original script');
      assert.equal(await portal.locator('body').evaluate(e=>e.classList.contains('light-theme')),true);
      assert.equal(await portal.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth),true);
      await shot(portal,'08-light-narrow-en');
      await portal.locator('#gwTheme').selectOption('dark');
      assert.equal(await portal.locator('body').evaluate(e=>e.classList.contains('light-theme')),false);
      await portal.locator('#gwTheme').selectOption('system');
      await portal.emulateMedia({colorScheme:'light'});
      await portal.waitForFunction(()=>document.body.classList.contains('light-theme'));

      const readError=await open({failedModels:true,failedAudit:true,invalidFile:true});
      await nav(readError,'config').click();await readError.getByText('无法读取模型配置。',{exact:false}).first().waitFor();
      assert.equal(await readError.getByText('未添加模型。',{exact:false}).count(),0);
      await nav(readError,'audit').click();await readError.getByText('无法读取出网台账。',{exact:false}).first().waitFor();
      assert.equal(await readError.getByText('没有外发记录。',{exact:false}).count(),0);
      await shot(readError,'09-audit-failed');
      await nav(readError,'send').click();await readError.locator('#dropZone').click();
      await readError.getByText('合成完整性校验未通过').waitFor();
      assert.equal(await readError.locator('#cardSend').isVisible(),false);
      const empty=await open({noModels:true,noAudit:true});
      await nav(empty,'audit').click();await empty.getByText('没有外发记录。',{exact:false}).waitFor();
      await nav(empty,'send').click();await empty.locator('#dropZone').click();
      await empty.getByText('还没有可用模型。',{exact:false}).waitFor();
      assert.equal(await empty.locator('#btnSend').isDisabled(),true);
      const missing=await open({noBridge:true});
      await missing.locator('#gatewayUnavailable').waitFor();
      assert.equal(await missing.locator('#dropZone').isDisabled(),true);
      assert.deepEqual(errors,[]);
    }
    assert.deepEqual(external,[]);
    console.log(baseline?'Synthetic baseline capture complete':'Gateway UI: 4 views, verified file, confirmation/cancel, mixed results, settings/connection failure, audit states, zh/en, theme, zoom, keyboard, zero outbound requests');
  }finally{if(browser)await browser.close();await new Promise(r=>server.close(r));}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
