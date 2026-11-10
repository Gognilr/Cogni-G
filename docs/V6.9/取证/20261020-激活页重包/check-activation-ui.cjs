const fs=require('fs'),path=require('path'),assert=require('assert');
const root='E:/GitHub/Cogni-G',d=__dirname;
const {_electron}=require(root+'/node_modules/playwright');
const {fillInitFormAndSubmit}=require(root+'/test/helpers/ui-first-login');
(async()=>{
 const run=d+'/activation-ui-'+Date.now(),userData=run+'/userData';fs.mkdirSync(userData,{recursive:true});fs.mkdirSync(run+'/temp');
 const env={};for(const k of ['PATH','SYSTEMROOT','WINDIR','USERPROFILE','APPDATA','LOCALAPPDATA','HOMEDRIVE','HOMEPATH','COMPUTERNAME','USERNAME','OS','PROCESSOR_ARCHITECTURE'])if(process.env[k])env[k]=process.env[k];
 Object.assign(env,{COGNIG_RUNTIME_MODE:'PRODUCTION',TEMP:run+'/temp',TMP:run+'/temp'});
 let app;const errors=[],consoleErrors=[];
 try{
 app=await _electron.launch({executablePath:d+'/win-unpacked/CogniG.exe',args:['--user-data-dir='+userData,'--no-sandbox'],cwd:d+'/win-unpacked',env,timeout:120000});
 const win=await app.firstWindow();win.on('pageerror',e=>errors.push(e.message));win.on('console',m=>{if(m.type()==='error')consoleErrors.push(m.text());});
 await win.waitForLoadState('domcontentloaded');
 await fillInitFormAndSubmit(win,{displayName:'激活页包验证',username:'activationcheck',password:'PackCheck@2026'},'activation-package');
 await win.waitForSelector('#owMachineCode',{state:'visible',timeout:90000});
 const code=await win.locator('#owMachineCode').innerText();assert.match(code,/^[0-9a-f]{32}$/i);
 const text=await win.locator('body').innerText();
 for(const expected of ['激活软件','复制机器码','向授权人员申请本机许可证','选择许可证文件并激活'])assert.ok(text.includes(expected),expected);
 const actual=await win.evaluate(async()=>({status:await window.api.license.getStatus(),fingerprint:await window.api.license.getMachineFingerprint(),packaged:window._appPackaged,mode:window._runtimeMode}));
 assert.strictEqual(actual.packaged,true);assert.strictEqual(actual.mode,'PRODUCTION');assert.strictEqual(actual.status.valid,false);
 assert.strictEqual(code,typeof actual.fingerprint==='string'?actual.fingerprint:actual.fingerprint.fingerprint);
 assert.deepStrictEqual(errors,[]);
 const screenshot=run+'/activation.png';await win.screenshot({path:screenshot,fullPage:true});
 fs.writeFileSync(d+'/activation-ui.json',JSON.stringify({result:'PASS',userData,screenshot,mode:actual.mode,packaged:actual.packaged,licenseValid:actual.status.valid,machineCodeMatchesService:true,pageErrors:errors,consoleErrors,note:'独立scratch初始化测试管理员；未导入许可证、模型或真实API密钥'},null,2));
 console.log('PACKAGED_ACTIVATION_UI_PASS '+screenshot);
 }finally{if(app)await app.close();}
})().then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1);});
