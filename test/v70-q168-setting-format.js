'use strict';
// 仅编译后偏好服务 + 内存 SQLite + 设置页/格式化函数，不创建任务或执行导出。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {DatabaseSync} = require('node:sqlite');
const db = new DatabaseSync(':memory:');
db.exec('CREATE TABLE app_settings(setting_key TEXT PRIMARY KEY, setting_value TEXT, updated_at TEXT)');
const read = file => fs.readFileSync(file, 'utf8');
const fakes = {
  '../main/database':{getDatabase:()=>db},
  '../main/sandbox-mode':{getSharedUiPreference:()=>null},
  '../repositories/audit-repository':{}
};
const mod={};
vm.runInNewContext(read('dist/services/settings-control-service.js'),{exports:mod,require:id=>{
  assert(Object.hasOwn(fakes,id),id); return fakes[id];
}});
const service=mod.settingsControlService, actor={userId:1,role:'operator'};
const messages=[], actions={};
const save=(key,value)=>({ok:true,data:service.setPublicPreference(actor,key,value)});
const ui={document:{addEventListener(){}},t:x=>x,escapeHtml:x=>x,icon:()=>'',
  gwRegisterActions:map=>Object.assign(actions,map),gwAction:Object.assign(()=>'',{on:(e,key)=>key}),
  currentDateFormat:'iso',showToast:(msg,type)=>messages.push(type),api:{settingsControl:{setPreference:save}}};
ui.window=ui;
vm.createContext(ui);
vm.runInContext(read('src/renderer/pages/page-settings.js'),ui);
const shell=read('src/renderer/app.js');
const first=shell.indexOf('function formatDate(dateStr)');
assert(first>=0);
vm.runInContext(shell.slice(first,shell.indexOf('\n}',first)+2),ui);
const report=read('src/renderer/pages/page-task-center.js');
const start=report.indexOf('var _d = new Date();',report.indexOf('var wmDateFmtResult'));
const end=report.indexOf('// 解析水印文字',start);
assert(start>=0 && end>start);
function watermark(fmt) {
  const Fixed=class extends Date {constructor(){super(2026,0,2,3,4);}};
  return vm.runInNewContext(report.slice(start,end)+'\ntoday;', {Date:Fixed,t:x=>x,wmDateFmt:fmt});
}
const formats={
  date_format:{iso:'2026-01-02 03:04',cn:'01月02日 03:04',short:'01-02 03:04','YYYY/MM/DD':'2026/01/02 03:04','DD/MM/YYYY':'02/01/2026 03:04'},
  watermark_date_format:{cn_short:'01月02日',iso:'2026-01-02',slash:'2026/01/02',compact:'20260102',full_cn:'2026年01月02日'}
};
function render(key) {
  const settings=service.listPublicPreferences(actor);
  const date=key==='date_format';
  const action=date?'settings.dateFormatChange':'settings.watermarkDateFormatChange';
  const html=date?ui.renderAppearanceSection(settings,'dark'):ui.renderWatermarkSection(settings);
  const select=html.split(action)[1].split('</select>')[0];
  const options=Array.from(select.matchAll(/<option value="([^"]+)"( selected)?>/g),m=>({value:m[1],defaultSelected:!!m[2]}));
  assert.deepEqual(options.map(x=>x.value),Object.keys(formats[key]));
  assert.equal(options.filter(x=>x.defaultSelected).length,1);
  return {change:actions[action],options,value:options.find(x=>x.defaultSelected).value,dataset:{},disabled:false};
}
async function run(){
  const seed=db.prepare('INSERT OR REPLACE INTO app_settings VALUES(?,?,?)');
  for(const [key,opts] of Object.entries(formats)){
    const fallback=Object.keys(opts)[0];
    assert.equal(render(key).value,fallback);
    for(const [value,expected] of Object.entries(opts)){
      const el=render(key);
      el.value=value;
      const change=el.change(el);
      assert(el.disabled);
      assert.equal(messages.length,0);
      await change;
      assert(!el.disabled);
      assert.deepEqual(messages.splice(0),['success']);
      assert.equal(render(key).value,value);
      const saved=service.getPublicPreference(actor,key);
      assert.equal(saved,value);
      if(key==='date_format'){
        assert.equal(ui.currentDateFormat,value);
        assert.equal(ui.formatDate(new Date(2026,0,2,3,4)),expected);
      } else assert.equal(watermark(saved),expected);
    }
    const el=render(key), before=ui.currentDateFormat;
    el.value=fallback;
    await el.change(el);
    assert.deepEqual(messages.splice(0),['success']);
    for(const reject of [()=>({ok:false}),()=>undefined,()=>({ok:true,data:false}),()=>Promise.reject(Error('offline'))]){
      ui.api.settingsControl.setPreference=reject;
      el.value='iso'===fallback?'cn':'iso';
      await el.change(el);
      assert.deepEqual(messages.splice(0),['error']);
      assert.equal(el.value,fallback);
      assert.equal(ui.currentDateFormat,key==='date_format'?fallback:before);
      assert(!el.disabled);
    }
    ui.api.settingsControl.setPreference=save;
    const old=key==='date_format'?{'YYYY-MM-DD':'iso','YYYY/MM/DD':'YYYY/MM/DD','DD/MM/YYYY':'DD/MM/YYYY'}:
      {'YYYY-MM-DD':'iso','YYYY/MM/DD':'slash','YYYY年MM月DD日':'full_cn'};
    for(const [raw,canonical] of Object.entries(old)){
      seed.run(key,raw,'original');
      assert.equal(service.getPublicPreference(actor,key),canonical);
      assert.equal(render(key).value,canonical);
      assert.equal(db.prepare('SELECT setting_value FROM app_settings WHERE setting_key=?').get(key).setting_value,raw);
    }
    for(const bad of ['constructor','__proto__','',key==='date_format'?'compact':'DD/MM/YYYY']){
      seed.run(key,bad,'original');
      assert.equal(service.getPublicPreference(actor,key),null);
      assert.equal(render(key).value,fallback);
      assert.throws(()=>service.setPublicPreference(actor,key,bad));
      assert.throws(()=>service.setPublicPreferences(actor,{theme:'light',[key]:bad}),/偏好值/);
      assert.equal(db.prepare('SELECT setting_value FROM app_settings WHERE setting_key=?').get(key).setting_value,bad);
    }
  }
  assert.equal(service.getPublicPreference(actor,'theme'),null);
  assert.throws(()=>service.getPublicPreference(actor,'protected_secret.invalid'));
  ui.currentDateFormat='DD/MM/YYYY';
  assert.equal(ui.formatDate('2026-01-01T00:00:00+14:00'),ui.formatDate('2025-12-31T10:00:00Z'));
  assert.equal(ui.formatDate(new Date(2026,0,1,0,0)),'01/01/2026 00:00');
  assert.equal(ui.formatDate(null),'-');
  assert.equal(ui.formatDate('invalid'),'-');
  console.log('Q168 10 options; 6 legacy values; invalid, rollback, midnight and report formatting passed');
}
run().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>db.close());
