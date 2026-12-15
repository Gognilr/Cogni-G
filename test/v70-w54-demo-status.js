'use strict';
// Q173 display only. Do not expose install or clear IPC to the fixture.
const assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm'), path = require('node:path');
const src = fs.readFileSync(path.join(__dirname,'../src/renderer/pages/page-settings.js'),'utf8');
const i = src.indexOf('// ── 演示数据（U2'), j = src.indexOf('async function settingsClearDemoData()',i);
assert(i>=0 && i<j);
function fixture() {
  let box = {textContent:''};
  const data = {installed:true,book_active:true,installed_detail_count:0};
  const ctx = {document:{getElementById:id=>id==='settingDemoStatusText'?box:null},currentUserInfo:{id:8,role:'operator'},
    t:String,gwAction:()=>'',icon:()=>'',api:{demo:{status:()=>({ok:true,data})}}};
  ctx.window=ctx;
  vm.runInNewContext(src.slice(i,j),ctx);
  return {ctx,data,text:()=>box.textContent,replace:()=>{box={textContent:'new'};},refresh:ctx._refreshSettingsDemoStatus};
}
(async()=>{
  let count=0,fail=0;
  async function check(name,fn) {
    ++count;
    try { await fn(fixture()); } catch (e) { fail++;console.error('FAIL',name,e.message.slice(0,90)); }
  }
  for (const mode of [undefined,()=>false,()=>'false',()=>{throw Error('lookup failed');}]) {
    await check('off or unknown',async s=>{
      s.ctx.moduleEnabled=mode;
      assert(!s.ctx.renderDemoDataSection().includes('账套'));
      await s.refresh();assert(!s.text().includes('账套'));assert(s.text().includes('0 行'));
    });
  }
  await check('enabled or malformed book',async s=>{
    s.ctx.moduleEnabled=key=>key==='economics';
    assert(s.ctx.renderDemoDataSection().includes('配套价格账套'));
    await s.refresh();assert(s.text().includes('账套已激活'));
    s.data.book_active=false;await s.refresh();assert(s.text().includes('账套未激活'));
    s.data.book_active='false';await s.refresh();assert(!s.text().includes('已激活'));assert(s.text().includes('检测失败'));
  });
  await check('unavailable is not uninstalled',async s=>{
    s.data.installed=false;await s.refresh();assert.equal(s.text(),'未安装');
    s.data.installed='false';await s.refresh();assert.equal(s.text(),'检测失败');
    s.ctx.api.demo.status=()=>{throw Error('offline');};await s.refresh();assert.equal(s.text(),'检测失败');
  });
  await check('count not guessed',async s=>{
    for (const n of [undefined,'9x',-1,1.2,Number.MAX_SAFE_INTEGER+1]){
      s.data.installed_detail_count=n;await s.refresh();assert(s.text().includes('—'));
    }
  });
  for (const edge of ['newer','replace','actor','logout','error']) {
    await check('late '+edge,async s=>{
      let done;
      s.ctx.api.demo.status=()=>new Promise(resolve=>{done=resolve;});
      const pending=s.refresh();
      if (edge==='replace') s.replace();
      if (edge==='logout') s.ctx.currentUserInfo=null;
      if (edge==='actor') s.ctx.currentUserInfo.id++;
      if (edge==='newer'||edge==='error') {
        s.ctx.api.demo.status=()=>edge==='error'?null:{ok:true,data:{installed:false}};
        await s.refresh();
      }
      const prev=s.text();done({ok:true,data:s.data});await pending;assert.equal(s.text(),prev);
    });
  }
  console.log('Q173 demo rendering',count-fail,'/',count);if(fail)process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1;});
