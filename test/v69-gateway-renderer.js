'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron } = require('playwright');
const root = path.resolve(__dirname, '..');
const variant = process.argv.find(arg => arg.startsWith('--variant='))?.split('=')[1] || 'green';
async function main() {
  const isolated = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v69-gateway-renderer-'));
  const scratch = path.join(isolated, 'user-data');
  const receipt = path.join(isolated, 'screenshots');
  fs.mkdirSync(receipt);
  let app;
  const errors = [];
  try {
    app = await _electron.launch({ executablePath: require('electron'), args: ['--user-data-dir='+scratch, path.join(root, 'CdpGateway')], env: { ...process.env, NODE_ENV: '' } });
    const actual = await app.evaluate(({app}) => app.getPath('userData'));
    assert.equal(path.resolve(actual).toLowerCase(), path.resolve(scratch).toLowerCase(), '必须使用隔离网关配置');
    const page = await app.firstWindow();
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', msg => { if (/Refused to execute inline event handler|script-src.*violat/i.test(msg.text())) errors.push(msg.text()); });
    await page.waitForFunction(() => typeof window.saveModelForm === 'function' && typeof configuredModels !== 'undefined');
    if(variant==='theme') await page.evaluate(()=>{localStorage.setItem('gw_theme','dark');applyTheme('dark');});
    assert.equal(await page.locator('#gwTheme').inputValue(),'system','T19_DEFAULT_FOLLOWS_SYSTEM');
    if(variant==='i18n') await page.evaluate(()=>{window.gatewaySetLanguage=async value=>{document.documentElement.lang=value==='en'?'en':'zh-CN';};});
    if(variant==='failure') await page.evaluate(()=>{var original=renderMultiResult;renderMultiResult=rows=>original(rows.map(row=>Object.assign({},row,{error:''})));});
    if(variant==='count') await page.evaluate(()=>{gatewayResultPreview=result=>({parsed:true,chars:(result.raw_completion||'').length,recs:result.recommendations||[]});});
    if(variant==='duplicate') await page.evaluate(()=>{var original=configuredModels.findIndex;configuredModels.findIndex=function(){return -1;};});
    await page.mouse.move(0,0);
    await page.emulateMedia({colorScheme:'light'});
    await page.waitForFunction(()=>document.body.classList.contains('light-theme'));
    await page.waitForFunction(()=>getComputedStyle(document.getElementById('dropZone')).backgroundColor==='rgb(241, 245, 249)');
    assert.equal(await page.locator('#gwTheme').inputValue(),'system','T19_DEFAULT_FOLLOWS_SYSTEM');
    const lightHeader=await page.locator('.gw-header').evaluate(el=>getComputedStyle(el).backgroundColor);
    await page.screenshot({path:path.join(receipt,'gateway-light.png')});
    await page.locator('#gwTheme').selectOption('dark');
    await page.waitForFunction(()=>!document.body.classList.contains('light-theme'));
    await page.waitForFunction(()=>getComputedStyle(document.getElementById('dropZone')).backgroundColor==='rgb(30, 37, 51)');
    assert.notEqual(await page.locator('.gw-header').evaluate(el=>getComputedStyle(el).backgroundColor),lightHeader,'T19_HEADER_FOLLOWS_THEME');
    await page.screenshot({path:path.join(receipt,'gateway-dark.png')});
    await page.locator('#gwTheme').selectOption('system');
    await page.emulateMedia({colorScheme:'dark'});
    await page.waitForFunction(()=>!document.body.classList.contains('light-theme'));
    console.log('PASS T19_DEFAULT_FOLLOWS_SYSTEM; T19_HEADER_FOLLOWS_THEME');
    if (variant === 'delete') await page.evaluate(() => {
      showConfirmToast = function(msg, callback) {
        var toast = document.createElement('div'); toast.className='gw-toast warning';
        toast.innerHTML='<button data-action="legacy-confirm" onclick="window.__legacyConfirm()">确认删除</button>';
        window.__legacyConfirm=()=>{toast.remove();callback();}; document.getElementById('toastContainer').appendChild(toast);
      };
    });
    // 经真实表单和 IPC 保存，不预写配置文件。
    async function save(label) {
      await page.evaluate(() => { switchTab('config'); showAddModelForm(null); });
      await page.locator('#cfgLabel').fill(label);
      await page.locator('#cfgBaseUrl').fill('https://example.com/v1');
      await page.locator('#cfgApiKey').fill('synthetic-local-test-key');
      await page.locator('#cfgModel').fill('synthetic-model');
      assert.equal(await page.locator('#cfgLabel').inputValue(),label,'FIXTURE_LABEL_TYPED_EXACTLY');
      assert.equal(await page.locator('#cfgBaseUrl').inputValue(),'https://example.com/v1','FIXTURE_URL_TYPED_EXACTLY');
      assert.equal(await page.locator('#cfgModel').inputValue(),'synthetic-model','FIXTURE_MODEL_TYPED_EXACTLY');
      await page.locator('[data-action="save-model-form"]').click();
      await page.waitForFunction(() => document.getElementById('modelFormCard').style.display==='none');
    }
    await page.evaluate(() => applyLoadedPayload('synthetic.cdp', {
      task: { task_type: 'target_achievement' },
      request: { messages: [{ role: 'system', content: '合成脱敏正文\n<F_1234>' }] },
    }));
    await page.locator('#btnTogglePreview').click();
    assert.equal(await page.locator('#dataPreview pre').textContent(), '合成脱敏正文\n<F_1234>');
    assert.ok(await page.locator('#noModelHint').isVisible());
    await save('合成模型甲');
    await page.evaluate(() => switchTab('send'));
    assert.ok(!await page.locator('#noModelHint').isVisible());
    assert.equal(await page.locator('#modelCheckList input:checked').count(), 1);
    console.log('PASS Q218_PKG_MESSAGES_AND_NEW_MODEL_REFRESH');
    await save('合成模型乙');
    assert.equal(await page.locator('.gw-mc-item').count(),2);
    await page.locator('[data-action="delete-model"]').first().click();
    await page.getByRole('button', {name:'确认删除', exact:true}).click();
    await page.waitForFunction(() => configuredModels.length===1, null, {timeout:2000}).catch(()=>{});
    assert.equal(await page.locator('.gw-mc-item').count(),1,'T6_DELETE_LEAVES_ONE_MODEL');
    await save('合成模型乙');
    assert.equal(await page.locator('.gw-mc-item').count(),1,'T6_DUPLICATE_SAVE_UPDATES_EXISTING');
    const persisted=JSON.parse(fs.readFileSync(path.join(scratch,'gateway-config.json'),'utf8'));
    assert.equal(persisted.models.length,1);
    assert.equal(errors.length,0,'T6_NO_CSP_ERRORS: '+errors.join(';'));
    console.log('PASS T6_DELETE_LEAVES_ONE_MODEL; T6_DUPLICATE_SAVE_UPDATES_EXISTING; T6_NO_CSP_ERRORS');
    if (process.argv.includes('--only=t6')) return;
    const synthetic={request:{messages:[{role:'user',content:'synthetic confirmation text'}]}};
    const targets=[{label:'合成目标',model:'synthetic-model',baseUrl:'https://example.com/v1/chat/completions',apiKey:'synthetic-local-key'}];
    const denied=await page.evaluate(async([payload,models])=>window.api.gateway.sendMulti(payload,models),[synthetic,targets]);
    assert.equal(denied.ok,false,'T8_MAIN_IPC_REFUSES_UNCONFIRMED');
    await page.evaluate(([payload,models])=>{window.__confirmTest={done:false};confirmGatewayOutbound(payload,models).then(value=>{window.__confirmTest={done:true,value};});},[synthetic,targets]);
    await page.locator('[data-action="cancel-outbound"]').waitFor({state:'visible'});
    await page.locator('.gw-modal-overlay details summary').click();
    const exactBody=await page.locator('.gw-modal-overlay:visible pre').innerText();
    const expectedHash=require('crypto').createHash('sha256').update(exactBody).digest('hex');
    assert.match(exactBody,/synthetic confirmation text/,'T8_FULL_BODY_VISIBLE');
    assert.ok((await page.locator('.gw-modal-overlay:visible').innerText()).includes(expectedHash),'T8_PREVIEW_DOM_HASH_MATCHES_EXACT_BODY');
    await page.screenshot({path:path.join(receipt,'gateway-outbound-confirmation.png')});
    await page.locator('[data-action="cancel-outbound"]').click();
    await page.waitForFunction(()=>window.__confirmTest.done);
    assert.equal(await page.evaluate(()=>window.__confirmTest.value),null,'T8_CANCEL_RETURNS_NO_APPROVAL');
    console.log('PASS T8_MAIN_IPC_REFUSES_UNCONFIRMED; T8_FULL_BODY_VISIBLE; T8_PREVIEW_DOM_HASH_MATCHES_EXACT_BODY; T8_CANCEL_RETURNS_NO_APPROVAL');

    const fixture=JSON.parse(fs.readFileSync(path.join(root,'docs/V6.9/取证/20261022-N1第二轮本机装机/G12-网关回包.cdpr'),'utf8'));
    await page.evaluate(result => { switchTab('send'); renderMultiResult([{ok:true,label:'合成模型',result}]); }, fixture);
    assert.match(await page.locator('#resultList').innerText(), /4 条建议/, 'T16_REAL_COMPLETION_FOUR_RECOMMENDATIONS');
    assert.equal(await page.locator('.gw-rec-card').count(),4);
    await page.evaluate(() => renderMultiResult([{ok:true,label:'合成模型',result:{raw_completion:'synthetic unstructured answer'}}]));
    assert.match(await page.locator('#resultList').innerText(),/条数以主程序导入为准/);
    await page.evaluate(() => renderMultiResult([{ok:false,label:'合成模型',error:'HTTP 401: synthetic invalid key'}]));
    assert.match(await page.locator('#resultList').innerText(), /401.*synthetic invalid key/,'T15_FAILURE_INLINE_REASON');
    console.log('PASS T15_FAILURE_INLINE_REASON; T16_REAL_COMPLETION_FOUR_RECOMMENDATIONS; T16_UNSTRUCTURED_FALLBACK');
    await page.screenshot({path:path.join(receipt,'gateway-result-failure.png')});
    const chinesePanels={};
    for(const tab of ['send','config','prompt','audit']) {await page.evaluate(tab=>switchTab(tab),tab);await page.waitForTimeout(50);chinesePanels[tab]=await page.locator('#tab-'+tab).innerText();}
    await page.locator('#gwLanguage').selectOption('en');
    await page.waitForFunction(()=>document.documentElement.lang==='en');
    for(const tab of ['send','config','prompt','audit']) {
      await page.evaluate(tab=>switchTab(tab),tab);
      const chinese=await page.evaluate(()=>{
        const hits=[],walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
        while(walker.nextNode()){const node=walker.currentNode;if(node.parentElement.closest('[data-gw-user],script,style,code,pre'))continue;const range=document.createRange();range.selectNodeContents(node);if(range.getClientRects().length && /[\u3400-\u9fff]/.test(node.nodeValue))hits.push(node.nodeValue.trim());}
        const editor=document.getElementById('promptEditor');if(editor.offsetParent && /[\u3400-\u9fff]/.test(editor.value))hits.push(editor.value);
        return hits;
      });
      assert.deepEqual(chinese,[],'T18_ENGLISH_VISIBLE_TEXT_NO_CHINESE_'+tab+': '+chinese.join('|'));
    }
    await page.evaluate(()=>switchTab('send'));
    await page.screenshot({path:path.join(receipt,'gateway-english.png')});
    await page.locator('#gwLanguage').selectOption('zh');
    await page.waitForFunction(()=>document.documentElement.lang==='zh-CN');
    await page.evaluate(()=>switchTab('send'));
    assert.match(await page.locator('body').innerText(),/发送分析/,'T18_SWITCH_BACK_CHINESE');
    for(const tab of ['send','config','prompt','audit']) {await page.evaluate(tab=>switchTab(tab),tab);await page.waitForTimeout(50);assert.equal(await page.locator('#tab-'+tab).innerText(),chinesePanels[tab],'T18_CHINESE_RESTORED_WITHOUT_STALE_ENGLISH_'+tab);}
    assert.equal(await page.evaluate(()=>localStorage.getItem('gw_language')),'zh');
    await page.reload();
    await page.waitForFunction(()=>document.documentElement.lang==='zh-CN' && typeof window.gatewaySetLanguage==='function');
    assert.equal(await page.locator('#gwLanguage').inputValue(),'zh','T18_LANGUAGE_PREFERENCE_PERSISTED');
    console.log('PASS T18_ENGLISH_ALL_TABS_NO_CHINESE; T18_SWITCH_BACK_CHINESE; T18_LANGUAGE_PREFERENCE_PERSISTED');
  } finally {
    if (app) await app.close();
    console.log(`Gateway renderer screenshots: ${receipt}`);
  }
}
main().then(()=>process.exit(0)).catch(error=>{console.error(error);process.exit(1);});
