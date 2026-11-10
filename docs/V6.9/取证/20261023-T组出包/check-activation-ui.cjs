'use strict';
const fs=require('fs'),path=require('path'),assert=require('assert');
const root=path.resolve(__dirname,'../../../..'),d=__dirname;
const {_electron}=require(path.join(root,'node_modules/playwright'));
const {fillInitFormAndSubmit}=require(path.join(root,'test/helpers/ui-first-login'));
(async()=>{
 const variant=JSON.parse(fs.readFileSync(path.join(d,'variants.json'))).find(v=>v.name==='main');
 const run=fs.mkdtempSync('E:/CogniG-scratch/v69-t7-activation-'),userData=path.join(run,'userData');
 fs.mkdirSync(userData);fs.mkdirSync(path.join(run,'temp'));
 const env={};for(const k of ['PATH','SYSTEMROOT','WINDIR','USERPROFILE','APPDATA','LOCALAPPDATA','HOMEDRIVE','HOMEPATH','COMPUTERNAME','USERNAME','OS','PROCESSOR_ARCHITECTURE'])if(process.env[k])env[k]=process.env[k];
 Object.assign(env,{TEMP:path.join(run,'temp'),TMP:path.join(run,'temp')});
 let app;const errors=[],consoleErrors=[],layouts=[];
 try{
  app=await _electron.launch({executablePath:path.join(variant.forensic,variant.executable),args:['--user-data-dir='+userData,'--no-sandbox'],cwd:variant.forensic,env,timeout:120000});
  const win=await app.firstWindow();win.on('pageerror',e=>errors.push(e.message));win.on('console',m=>{if(m.type()==='error')consoleErrors.push(m.text());});
  await win.waitForLoadState('domcontentloaded');
  await fillInitFormAndSubmit(win,{displayName:'隔离取证管理员',username:'activationcheck',password:'PackCheck@2026'},'t7-forensic-activation');
  await win.waitForSelector('#owMachineCode',{state:'visible',timeout:90000});
  const code=(await win.locator('#owMachineCode').innerText()).trim();assert.match(code,/^[0-9a-f]{32}$/i);
  const text=await win.locator('body').innerText();
  for(const expected of ['激活软件','复制机器码','向授权人员申请本机许可证','选择许可证文件并激活'])assert.ok(text.includes(expected),expected);
  const actual=await win.evaluate(async()=>({status:await window.api.license.getStatus(),fingerprint:await window.api.license.getMachineFingerprint(),packaged:window._appPackaged,mode:window._runtimeMode}));
  assert.strictEqual(actual.packaged,true);assert.strictEqual(actual.mode,'PRODUCTION');assert.strictEqual(actual.status.valid,false);
  assert.strictEqual(code,typeof actual.fingerprint==='string'?actual.fingerprint:actual.fingerprint.fingerprint);
  for(const width of [1440,1280]){
   await app.evaluate(({BrowserWindow},w)=>BrowserWindow.getAllWindows()[0].setContentSize(w,900),width);
   await win.waitForTimeout(300);
   const layout=await win.evaluate(()=>({width:innerWidth,clientWidth:document.documentElement.clientWidth,scrollWidth:document.documentElement.scrollWidth}));
   assert.ok(layout.scrollWidth<=layout.clientWidth,'T7_ACTIVATION_NO_HORIZONTAL_OVERFLOW_'+width);layouts.push(layout);
   await win.screenshot({path:path.join(d,'activation-'+width+'.png'),fullPage:true});
  }
  const knownCsp="The Content Security Policy directive 'frame-ancestors' is ignored when delivered via a <meta> element.";
  const unexpectedConsoleErrors=consoleErrors.filter(message=>message!==knownCsp);
  assert.deepStrictEqual(errors,[],'T7_ACTIVATION_PAGE_ERRORS');assert.deepStrictEqual(unexpectedConsoleErrors,[],'T7_ACTIVATION_UNEXPECTED_CONSOLE_ERRORS');
  fs.writeFileSync(path.join(d,'activation-ui.json'),JSON.stringify({result:'PASS',userData,variant:variant.forensic,mode:actual.mode,packaged:actual.packaged,licenseValid:false,machineCodeMatchesService:true,layouts,pageErrors:errors,consoleErrors,unexpectedConsoleErrors,note:'仅隔离取证变体建合成管理员，未导入许可、模型或真实API密钥。正式包首启另以原生界面验证。已有meta frame-ancestors警告完整保留，与10月20日打包态收据相同，不宣称控制台零消息。'},null,2));
  console.log('PASS T7_FORENSIC_PACKAGED_ACTIVATION_UI; 1440/1280 no overflow; page errors 0; unexpected console errors 0; known CSP warning '+consoleErrors.length);
 }finally{if(app)await app.close();}
})().then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1);});
