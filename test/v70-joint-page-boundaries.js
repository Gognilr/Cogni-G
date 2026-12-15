'use strict';
// Joint renderer seam only. No desktop, user files, IPC sends, or gateway start.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {loadRenderer} = require('./helpers/renderer-vm');
const read = file=>fs.readFileSync(path.resolve(__dirname,'..',file),'utf8');

async function run(order) {
  const calls = [];
  let release;
  const ui = loadRenderer(['src/renderer/locales/en.js',...order.map(name=>'src/renderer/pages/page-'+name+'.js')],{
    currentDateFormat:'iso',Boolean,NaN,document:{addEventListener(){},getElementById:()=>null,querySelector:()=>null},
    formatUtcDate:()=>'stamp',window:{addEventListener(){},api:{settingsControl:{
      setPreference:(key,value)=>{calls.push([key,value]);return new Promise(resolve=>{release=resolve;});}
    }}}
  });
  const locale=ui.window.__I18N_EN;
  for(const key of ['任务笔记','手工备忘不作为模型资格或覆盖率证据。','仅下界','（旧值，舍入精度未知）','硬约束违规步骤：','旧版评分缺少全程依据，仅保留演练记录。']){
    assert.ok(typeof locale[key]==='string' && /[a-z]/i.test(locale[key]),'missing merged locale: '+key);
  }
  for(const key of ['settings.dateFormatChange','settings.watermarkDateFormatChange','prompt.versionPageNext',
    'audit.switchTab','training.finish','ml.ledgerPurpose','ml.fillActual']){
    assert.equal(typeof ui.actions[key],'function',key);
  }
  const format=read('src/renderer/app.js').match(/function formatDate\(dateStr\) \{[\s\S]+?\n\}/);
  assert.ok(format);
  vm.runInContext(format[0],ui.context);
  const el={value:'DD/MM/YYYY',dataset:{},disabled:false,options:[{value:'iso',defaultSelected:true}]};
  const saving=ui.actions['settings.dateFormatChange'](el);
  assert.equal(el.disabled,true);
  const when=new Date(2026,1,3,7,9);
  assert.equal(ui.call('formatDate',when),'2026-02-03 07:09');
  // Another panel renders before the preference reply. A historic score
  // cannot masquerade as an evaluated zero and a measured zero must survive.
  ui.context._trainingSessions=[
    {id:11,actions:[{}],score:{total:99},scenario:{task_code:'old'}},
    {id:12,actions:[{}],score:{total:0,hardSteps:[]},scenario:{task_code:'new'}}
  ];
  const history=ui.call('_trainingRenderHistory');
  assert.match(history,/未评分/);assert.doesNotMatch(history,/>99</);assert.match(history,/>0<\/td>/);
  assert.equal(typeof ui.call('_mlMetricNumber','0'),'number');
  assert.equal(ui.call('_mlMetricNumber',''),null);
  release({ok:true,data:true});await saving;
  assert.equal(ui.call('formatDate',when),'03/02/2026 07:09');
  assert.deepEqual(calls,[['date_format','DD/MM/YYYY']]);
  assert.equal(el.disabled,false);
  assert.equal(typeof ui.context.mountPromptCenter,'function');
  assert.equal(ui.actions['send-analysis'],undefined);
  assert.equal(ui.actions['load-cdp'],undefined);
}

(async()=>{
  const names=['settings','audit-center','prompt-center','training-center','ml-monitor'];
  await run(names);await run(names.slice().reverse());
  console.log('PASS JOINT SHARED RENDERER BOTH ORDERS');
  const html=read('CdpGateway/src/renderer/index.html');
  const en=JSON.parse(read('CdpGateway/src/renderer/locales/en.json'));
  assert.deepEqual([...html.matchAll(/<script src="([^"]+)"/g)].map(m=>m[1]),['i18n.js','app.js']);
  assert.match(html,/文件本身不加密/);assert.match(en['文件本身不加密'],/not encrypted/i);
  assert.match(html,/data-action="load-cdp"/);assert.match(html,/data-action="send-analysis"/);
  assert.doesNotMatch(html,/data-action="(?:ml\.|training\.|prompt\.|settings\.)/);
  assert.equal((html.match(/role="tab"/g)||[]).length,4);
  console.log('PASS JOINT INDEPENDENT GATEWAY STATIC BOUNDARY');
})().catch(e=>{console.error(e);process.exitCode=1;});
