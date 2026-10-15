'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { _electron } = require('E:/GitHub/Cogni-G/node_modules/playwright');
const EXE = 'C:/Users/Administrator/AppData/Local/Programs/CogniG/CogniG.exe';
const OUT = 'E:/GitHub/Cogni-G/docs/V6.8/取证/运行产物/DEF6-20261011';
const ACCOUNT_FILE = 'E:/CogniG-scratch/closure-20261010/synthetic-test-accounts.json';
if (!fs.existsSync(ACCOUNT_FILE)) fs.writeFileSync(ACCOUNT_FILE, JSON.stringify({
  admin:{username:'closure2_admin',displayName:'收口二合成测试管理员',password:'Cg2!'+crypto.randomBytes(16).toString('hex')},
  operator:{username:'closure2_operator',displayName:'收口二合成测试操作员',password:'Cg2!'+crypto.randomBytes(16).toString('hex')}
}));
const accounts = JSON.parse(fs.readFileSync(ACCOUNT_FILE,'utf8'));
function cleanEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^COGNIG_/i.test(k) && !['NODE_ENV','ELECTRON_RUN_AS_NODE'].includes(k.toUpperCase())));
}
async function launch() {
  const app = await _electron.launch({executablePath:EXE,args:['--disable-gpu','--no-sandbox'],cwd:path.dirname(EXE),env:cleanEnv(),timeout:90000});
  const win = await app.firstWindow({timeout:90000});
  win.on('dialog',d=>d.dismiss().catch(()=>{}));
  const errors=[]; win.on('pageerror', e=>errors.push(String(e)));
  return {app,win,errors};
}
async function login(win,user) {
  await win.waitForSelector('#authUsername',{state:'visible',timeout:90000});
  await win.waitForTimeout(1600); await win.fill('#authUsername',user.username); await win.fill('#authPassword',user.password); if(await win.inputValue('#authUsername')!==user.username || await win.inputValue('#authPassword')!==user.password){await win.waitForTimeout(700);await win.fill('#authUsername',user.username);await win.fill('#authPassword',user.password);} if(await win.inputValue('#authUsername')!==user.username || await win.inputValue('#authPassword')!==user.password)throw Error('合成登录输入受到启动焦点变化影响，未提交'); await win.click('#authSubmitBtn');
  await win.waitForFunction(()=>{const a=document.getElementById('authOverlay');return !a||getComputedStyle(a).display==='none'},null,{timeout:90000});
  await win.waitForFunction(()=>{const a=document.getElementById('startupOverlay');return !a||getComputedStyle(a).display==='none'},null,{timeout:90000});
  await win.evaluate(()=>window.setTheme&&window.setTheme('light'));
}
async function initAdmin(win) {
  await win.waitForSelector('#initUsername',{state:'visible',timeout:90000});
  await win.waitForTimeout(1600);
  const a=accounts.admin;
  await win.fill('#initDisplayName',a.displayName); await win.fill('#initUsername',a.username);
  await win.fill('#initPassword',a.password); await win.fill('#initPasswordConfirm',a.password);
  const fields=['#initDisplayName','#initUsername','#initPassword','#initPasswordConfirm'],values=[a.displayName,a.username,a.password,a.password];
  if(!(await Promise.all(fields.map((f,i)=>win.inputValue(f).then(v=>v===values[i])))).every(Boolean)){
    await win.waitForTimeout(700);for(let i=0;i<fields.length;i++)await win.fill(fields[i],values[i]);
  }
  if(!(await Promise.all(fields.map((f,i)=>win.inputValue(f).then(v=>v===values[i])))).every(Boolean))throw Error('合成管理员初始化输入受到启动焦点变化影响，未提交');
  await win.click('#authSubmitBtn');
  await win.waitForFunction(()=>{const a=document.getElementById('authOverlay');return !a||getComputedStyle(a).display==='none'},null,{timeout:90000});
  await win.evaluate(()=>window.setTheme&&window.setTheme('light'));
}
async function shot(win,name) { const dir=path.join(OUT,'screenshots');fs.mkdirSync(dir,{recursive:true});await win.screenshot({path:path.join(dir,name+'.png')}); }
async function dbRead(app,src,arg) {
  if (/\b(?:UPDATE|INSERT|DELETE|DROP|ALTER|REPLACE|CREATE)\b/i.test(src)) throw Error('装机观察禁止直接写库');
  return app.evaluate(({app:a},{src,arg})=>{
    const req=process.mainModule.require.bind(process.mainModule);
    const db=req(req('path').join(a.getAppPath(),'dist/main/database')).getDatabase();
    return new Function('db','arg',src)(db,arg);
  },{src,arg});
}
async function openDialog(app,file) { await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},file); }
async function saveDialog(app,file) { await app.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:file});},file); }
const record=(name,data)=>fs.writeFileSync(path.join(OUT,name+'.json'),JSON.stringify(data,null,2));
const demoPasswordMatch=fs.readFileSync('E:/GitHub/Cogni-G/src/tools/seed-factory/service.ts','utf8').match(/export const SEED_DEMO_PASSWORD = '([^']+)'/);
if(!demoPasswordMatch)throw Error('合成演示账号常量缺失');
const demoAccount={username:'v65_seed_admin',password:demoPasswordMatch[1]};
module.exports={EXE,OUT,accounts,demoAccount,cleanEnv,launch,login,initAdmin,shot,dbRead,openDialog,saveDialog,record};
