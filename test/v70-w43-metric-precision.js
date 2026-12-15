'use strict';
const assert = require('node:assert/strict');
const { loadRenderer } = require('./helpers/renderer-vm');

async function main() {
  const panel = {}, tables = [];
  let status = async () => ({ status:'done', metrics:{
    absent:{r2:null,mae:null}, empty:null, disabled:{r2:0.99, validation_available:false,mae:0},
    malformed:{r2:'0.92abc',mae:'1e-999'}, invalid:{r2:1.02,mae:-2},
    tiny:{mae:1.123456e-8,mae_std:3e-9, r2:0,cv_folds:3,validation_mode:'group_batch',mae_precision:'full_float',
      windowed_metrics:{windows:[{window:'ALL',n:10,status:'available',mae:3e-9,r2:null,mae_precision:'full_float'}]}},
    zero:{mae:0,r2:0.95,mae_precision:'full_float'}, legacy:{mae:0,r2:0.82},
  }});
  const vm = loadRenderer(['src/renderer/pages/page-ml-monitor.js'], {
    Boolean,NaN,setInterval:()=>1,clearInterval:()=>{},
    window:{api:{ml:{trainStatus:() => status()}}},
    document:{getElementById:id=>id==='mlTrainStatus'?panel:null,querySelector:()=>null},
    fmtNum:v=>Number(v).toFixed(4),
    fieldLabel:key=>key==='tiny'?'小量目标':key, resolveField:()=>({unit:'mg/L'}),
    gwEmpty:()=> 'ERROR',
    gwDataTable:table=>{
      tables.push(table);
      return table.rows.map(r=>table.columns.map(c=>c.render ? c.render(r) : r[c.key]).join('|')).join('\n');
    }
  });
  await vm.call('mlRefreshTrainStatus');
  assert.equal(tables.length,2,panel.innerHTML);
  const cell = (table,row,key)=>table.columns.find(c=>c.key===key).render(row);
  const [cv,byTime] = tables;
  for (const row of cv.rows.slice(0,5)) {
    assert.equal(row.r2Label,'未评估',row.target);
    assert.equal(cell(cv,row,'r2'),'—');
    assert.equal(cell(cv,row,'mae'),'—');
    assert.equal(cell(cv,row,'cv_folds'),'—');
  }
  assert.equal(cv.rows[5].r2Label,'较差','真零不是缺测');
  assert.match(cell(cv,cv.rows[5],'mae'),/1\.1235e-8 mg\/L/);
  assert.match(cell(byTime,byTime.rows[0],'mae'),/3e-9 mg\/L/);
  assert.equal(cell(byTime,byTime.rows[0],'r2'),'—');
  assert.equal(cell(cv,cv.rows[6],'mae'),'0 mg/L');
  assert.match(cell(cv,cv.rows[7],'mae'),/舍入精度未知/);
  assert.ok(panel.innerHTML.includes('小量目标') && panel.innerHTML.includes('多种口径'));
  assert.equal(vm.call('_mlReceiptStatusLabel','validated'),'技术验证完成');
  assert.equal(vm.call('_mlQualificationLabel','QUALIFIED'),'已取得资格');
  assert.equal(vm.call('_mlTrainingSourceLabel','archived'),'已完成任务');
  assert.equal(vm.call('_mlValidationModeLabel','future-format'),'未留存');
  let done;
  status=()=>new Promise(resolve=>{done=resolve;});
  const slow=vm.call('mlRefreshTrainStatus');
  vm.context._mlCurrentProcessCode='other';
  panel.innerHTML='next';
  done({status:'done',metrics:{old:{mae:0,r2:1}}});
  await slow;
  assert.equal(panel.innerHTML,'next');
  console.log('PASS Q072 TARGET PRECISION Q090 LABELS');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
