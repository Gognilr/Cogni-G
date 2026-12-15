'use strict';
// 不连接网关；只检验出境前的共同产品函数和回包输入，不替代三路传输链验收。
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
// 每个入口在独立 node:test 子进程中执行，禁止读取真实应用目录。
const stub = (name,exports) => {
  const id = require.resolve('../dist/'+name);
  require.cache[id] = {id, filename:id, loaded:true, exports};
};
stub('main/logger',{makeLogger:()=>({info(){},debug(){},warn(){},error(){}})});
stub('main/database',{getDatabase(){throw Error('no persistent database in audit');}});

let sandbox = false;
stub('main/sandbox-mode',{isSandboxActive:()=>sandbox});
test('P26 Q-174/210/213 未确认、强制本地、预算不足均禁止外发', t => {
  const {prepareAuthorizedOutboundEnvelope:check} = require('../dist/services/outbound/authorized-outbound-envelope');
  const settings = require('../dist/repositories/settings-repository').settingsRepository;
  t.mock.method(settings,'get',k=>k==='dp_budget_daily_limit'?'1':null);
  const approved = {outbound_permission:1};
  assert.equal(check(approved,1).ok,true);
  assert.equal(check(approved,2).code,'DP_BUDGET_EXHAUSTED');
  assert.equal(check({},1).ok,false);
  sandbox = true;
  try {assert.equal(check(approved,1).reason,'SANDBOX');} finally {sandbox=false;}
  assert.equal(check({...approved,forced_routing_policy:'local_only'},1,true).code,'ROUTING_LOCAL_ONLY');
});
test('P26 Q-210 三层投影去除原值与反推元数据，未映射派生值不出境', () => {
  const {projectOutboundContextLayers,projectOutboundDerivedContext,enforceOutboundTopLevelKeys} =
    require('../dist/services/outbound/context-projection');
  const leak = {raw_value:123456, target_value:123456, diff:123456, device:'secretTag'};
  const payload = {
    layer3_process_dynamic:[{stages:[{units:[{metrics:[{field_code:'a',actual_value:11,...leak}]}]}]}],
    layer4_intermediate:[{result_code:'b',current_value:12,...leak}],
    layer5_product_quality:[{field_code:'c',current_value:13,...leak}],
    private_debug:leak,
    computed_fields:[{field_code:'x',value:4},{field_code:'private',value:123456}],
    cycle_context:{x__cyc_mean:4,x__cyc_rise_rate:4,private__cyc_mean:123456}
  };
  projectOutboundContextLayers(payload);
  projectOutboundDerivedContext(payload,key=>key==='x'?{map:v=>2*v+1,mapDelta:v=>2*v}:null);
  enforceOutboundTopLevelKeys(payload);
  assert.doesNotMatch(JSON.stringify(payload),/123456|secretTag|private/);
  assert.equal(payload.layer3_process_dynamic[0].stages[0].units[0].metrics[0].actual_value,11);
  assert.equal(payload.layer4_intermediate[0].current_value,12);
  assert.equal(payload.layer5_product_quality[0].current_value,13);
  assert.deepEqual(payload.computed_fields,[{field_code:'x',value:9}]);
  assert.deepEqual(payload.cycle_context.features.map(x=>x.value),[9,8]);
});
test('P36 Q-211/212 旧导出快照不串系数，单边空端点、百分数及负值还原', t => {
  const {readOfflineRestorationSnapshot:read} = require('../dist/services/outbound/offline-restoration-snapshot');
  const pipeline = require('../dist/services/desensitization-pipeline').desensitizationPipeline;
  const audit = require('../dist/repositories/audit-repository').auditRepository;
  t.mock.method(audit,'getFieldClassification',()=>({restore_whitelist:1,external_send_allowed:1}));
  t.mock.method(audit,'writeAuditLog',()=>1);
  t.mock.method(audit,'batchWriteRestoreAuditLogs',()=>{});
  // 此入口只测逆变换；规则执行的原始覆盖在 P38，不伪造二道规则的通过回执。
  t.mock.method(require('../dist/services/rule-engine-service').ruleEngineService,
    'checkRestoredRecommendations',()=>({verified:false}));
  function snapshot(a) {
    const field = {task_id:1,original_field_code:'x',original_field_name:'甲',desensitized_value:'masked'};
    return {identities:[],fieldMappings:[
      {...field,strategy_type:'P2_AFFINE',strategy_params_json:JSON.stringify({a,b:5,epsilon:1})},
      {...field,original_field_code:'y',strategy_type:'P1_DEVIATION',strategy_params_json:'{"target_value":100,"target_unit":"u"}'}
    ]};
  }
  const old = snapshot(2), newer = snapshot(4);
  assert.throws(()=>read(old,2));
  const recommendation = (code,v) => ({suggestion_five_part:{action:{action_target_code:code},
    magnitude:{suggested_range_min:null,suggested_range_max:v}}});
  const wire = {recommendations:[recommendation('x',-94),recommendation('y',.8)]};
  for (const [snap,expected] of [[newer,-25],[old,-50]]) {
    const result = pipeline.restore(1,wire,'fixture',read(snap,1).fieldMappings).restored_json;
    const [x,y] = result.recommendations.map(row=>row.suggestion_five_part.magnitude);
    assert.equal(x.suggested_range_max,expected);
    assert.equal(y.suggested_range_min,null);
    assert.equal(y.suggested_range_max,100.8);
    assert.equal(wire.recommendations[0].suggestion_five_part.magnitude.suggested_range_max,-94);
  }
});
test('P37 Q-217 非流式多行缩进及 CRLF 单行 JSON，截断拒绝', () => {
  // 不依赖另一个工程的旧 dist；仅在内存转译本地的无网络汇总器。
  const ts = require('typescript');
  const source = fs.readFileSync(path.join(__dirname,'../CdpGateway/src/main/chat-stream.ts'),'utf8');
  const code = ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const exports = {};
  new Function('require','exports',code)(require,exports);
  const data = {choices:[{message:{content:'完整正文'},finish_reason:'stop'}]};
  for (const body of [JSON.stringify(data,null,2),JSON.stringify(data)+'\r\n']) {
    const parser = new exports.ChatStreamAggregator();
    for (let i=0;i<body.length;i+=3) parser.push(body.slice(i,i+3));
    assert.equal(parser.finish().text,'完整正文');
  }
  const bad = new exports.ChatStreamAggregator();
  bad.push('{"choices":[');
  assert.throws(()=>bad.finish());
});
