'use strict';
// The real dispatcher appends element/event after serialized arguments. Direct handler calls are not evidence for that contract.
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const {chromium} = require('playwright');
async function main() {
  const edge=process.platform==='win32' && [process.env['ProgramFiles(x86)'],process.env.ProgramFiles].filter(Boolean).map(d=>path.join(d,'Microsoft/Edge/Application/msedge.exe')).find(f=>fs.existsSync(f));
  const browser=await chromium.launch({executablePath:process.env.W41_CHROMIUM_PATH||edge||undefined});
  try {
    const page=await browser.newPage();page.setDefaultTimeout(6000);const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',r=>r.request().url()==='https://fixture.invalid/'?r.fulfill({contentType:'text/html',body:'<main id="root"></main>'}):r.abort());
    await page.goto('https://fixture.invalid/');
    await page.evaluate(()=>{
      window.currentUserInfo={role:'admin'}; window.t=(s,p={})=>s.replace(/\{(\w+)\}/g,(_,k)=>p[k]??k);
      window.escapeHtml=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
      window.showModal=(_title,body,foot)=>document.querySelector('main').innerHTML=body+foot;
      window.closeModal=()=>document.querySelector('main').replaceChildren();window.toasts=[];window.showToast=(...args)=>toasts.push(args);
      window.gwApiErr=(_v,f)=>f;window.calls=[];window.requestCapabilityToken=async op=>{calls.push(['token',op]);return 'approved';};
      window.api={rule:{previewConstraintRulesImport:async()=>({ok:true,data:{valid:true,preview_id:'current',file_name:'fixture.xlsx',total_rows:3,valid_rows:1,identical_rows:0,conflicts:[{row:3,code:'A',fields:['upper_bound']},{row:5,code:'B',fields:['enabled']}]}}),importConstraintRules:async(...args)=>{calls.push(['import',...args]);return {ok:true,data:{imported:1,skipped:2}};}}};
    });
    for (const f of ['ui-components.js','page-rules-center.js']) await page.addScriptTag({path:path.join(__dirname,'../src/renderer/pages',f)});
    await page.evaluate(()=>{window.renderRulesCenter=()=>{};return window.importConstraintRules();});
    const boxes=page.getByRole('checkbox'),confirm=page.locator('#rulesConfirmImportButton');
    assert.equal(await boxes.count(),2); assert.equal(await confirm.isDisabled(),true);
    await boxes.nth(0).check(); assert.equal(await confirm.isDisabled(),true);
    await boxes.nth(1).check(); assert.equal(await confirm.isEnabled(),true);
    await boxes.nth(0).uncheck(); assert.equal(await confirm.isDisabled(),true);
    assert.deepEqual(await page.evaluate(()=>calls),[]);
    await boxes.nth(0).focus();await boxes.nth(0).press('Space');assert.equal(await confirm.isEnabled(),true);
    await confirm.click();await page.waitForFunction(()=>calls.some(c=>c[0]==='import'));
    assert.deepEqual(await page.evaluate(()=>calls),[['token','rule:importConstraintRules'],['import','current','approved',[3,5]]]);
    assert.deepEqual(errors,[]);console.log('W41_Q119_BROWSER: mouse, keyboard and real delegated checkbox arguments preserve exact skipped rows');
  }finally{await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
