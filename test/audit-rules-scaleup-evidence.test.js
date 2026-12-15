'use strict';
// 真实 dist 规则、编译器、行业预设与证据推导；仅合成内存库。W45 在独立进程运行一次。
const test = require('node:test');
const assert = require('node:assert/strict');
const {DatabaseSync} = require('node:sqlite');
const path = require('node:path'), fs = require('node:fs'), vm = require('node:vm');
const {spawnSync} = require('node:child_process');
const service = name => require('../dist/services/'+name);
// 每个入口在独立 node:test 子进程中执行，禁止读取真实应用目录。
const stub = (name,exports) => {
  const id = require.resolve('../dist/'+name);
  require.cache[id] = {id, filename:id, loaded:true, exports};
};
stub('main/logger',{makeLogger:()=>({info(){},debug(){},warn(){},error(){}})});
let current;
stub('main/database',{getDatabase:()=>current});

function memory(t) {
  const db = current = new DatabaseSync(':memory:');
  t.after(()=>{db.close(); current=undefined;});
  db.transaction = run => () => {
    db.exec('BEGIN');
    try {run(); db.exec('COMMIT');} catch(e) {db.exec('ROLLBACK'); throw e;}
  };
  return db;
}

test('P05/06/07/27 Q-017/018/019/177 隔离放大、几何对照、反向响应、单边尾概率',()=>{
  const result = spawnSync(process.execPath,['test/v70-w45-scaleup-isolated.js','q017','q018','q019','q177'],{
    cwd:path.resolve(__dirname,'..'),encoding:'utf8',timeout:20000,windowsHide:true,
    env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}
  });
  if (result.error) throw result.error;
  assert.equal(result.status,0,result.stderr+'\n'+result.stdout);
  for (const id of ['017','018','019','177']) {
    assert.match(result.stdout,new RegExp('PASS q'+id+'\\b'));
  }
  console.log(result.stdout.trim());
});
test('P10 Q-042 组分证据不足时硬规则不可判定，不能拿氧含量作介质浓度',t=>{
  const db = memory(t);
  db.exec(`
    CREATE TABLE analysis_tasks(id,process_code);
    INSERT INTO analysis_tasks VALUES(1,'P'),(2,'other');
    CREATE TABLE task_process_metric_values(task_id,field_code,field_name,setpoint_value,actual_value,current_value,value_t_minus_1,value_t_minus_2,unit,sampled_at);
    INSERT INTO task_process_metric_values(task_id,field_code,field_name,actual_value,unit) VALUES(1,'x','氧含量',20,'%');
    CREATE TABLE field_dictionary(field_code,safe_range_min,safe_range_max,quantity_kind,process_code,mapping_status,mapping_confidence,value_semantics);
    CREATE TABLE constraint_rules(rule_code,rule_name,upper_bound,hit_action,target_scope_type,enabled);
    INSERT INTO constraint_rules VALUES('GLOBAL-FLAMMABILITY-MARGIN','fixture',NULL,'block','global',1);
    CREATE TABLE cp_graph_nodes(node_id,node_type,equipment_class,is_active,process_code);
    INSERT INTO cp_graph_nodes VALUES('a','n',NULL,1,'P'),('b','n',NULL,1,'P');
    CREATE TABLE cp_graph_node_metrics(node_id,field_code);
    CREATE TABLE cp_graph_edges(from_node,to_node,medium,is_active,edge_type);
    INSERT INTO cp_graph_edges VALUES('a','b','fixture',1,'material');
    CREATE TABLE substance_safety_props(fluid,aliases_json,autoignition_c,enabled,pack_id,hazard_class);
    INSERT INTO substance_safety_props VALUES('fixture','[]',NULL,1,'sample','flammable_gas');
  `);
  const api = service('rule-engine-service').ruleEngineService;
  const r = api.evaluateGlobalConstraints(1,false);
  assert.match(r.summary,/未作浓度安全判定/);
  assert.equal(r.determinate,false);
  assert.equal(r.passed,false);
  assert.equal(r.violations.length,0);
  assert.equal(api.evaluateGlobalConstraints(2,false).passed,true);
});
test('P11 Q-043 软边距由区间宽度计算，跨零量程和单边限值',t=>{
  memory(t);
  const api = service('rule-engine-service').ruleEngineService;
  const check = (lo,hi,v) => api.checkSoftConstraints(v,{safe_range_min:lo,safe_range_max:hi});
  assert.equal(check(480,520,500),'PASS');
  assert.equal(check(480,520,518),'SOFT_WARNING');
  assert.equal(check(-20,50,-18),'SOFT_WARNING');
  assert.equal(check(null,50,49),'PASS');
  assert.equal(check(null,50,51),'SOFT_WARNING');
});
test('P12 Q-047/048/087 单调性按方向，默认软约束及显式硬约束',t=>{
  require('./v70-w41-compiler-units').run(memory(t),
    service('constraint-compiler-service').constraintCompilerService, service('constraint-binding-units'));
});
test('P13 Q-049 硬表达式缺值与除零不可判定，正常对照可通过', t=>{
  const db=memory(t);
  db.exec(`CREATE TABLE analysis_tasks(id,process_code);
    INSERT INTO analysis_tasks VALUES(1,'P');
    CREATE TABLE field_dictionary(field_code,field_name,process_code);
    INSERT INTO field_dictionary VALUES('x','x','P'),('y','y','P');
    CREATE TABLE expression_rules(id,name,expr_json,enabled,process_code,severity);`);
  const expr = {t:'bin',op:'>',l:{t:'bin',op:'/',l:{t:'field',code:'x'},r:{t:'field',code:'y'}},r:{t:'const',v:1}};
  db.prepare("INSERT INTO expression_rules VALUES(1,'ratio',?,1,'P','hard')").run(JSON.stringify(expr));
  const engine = service('rule-engine-service').ruleEngineService;
  for (const [values,pass] of [[{x:2},false],[{x:2,y:0},false],[{x:2,y:1},true]]) {
    const r = {passed:true,determinate:true,violations:[]};
    engine.foldExpressionRules(1,values,r.violations,r);
    assert.equal(r.passed,pass);
    assert.equal(r.determinate,pass);
    if (!pass) assert.equal(r.violations[0].violation_level,'HARD_VIOLATION');
  }
});
function graphPage() {
  const nodes = {pgDictAreaCode:{value:'a1'},pgDictAreaName:{value:'甲'},pgDictAreaSeg:{value:'1'}};
  const c = {document:{getElementById:id=>nodes[id],addEventListener(){}},
    GwFeatureModules:{processGraphState:{get:key=>key==='processCode'?'P':null}},
    icon:()=>'',t:x=>x,gwRegisterActions(){},gwAction:()=>'',escapeHtml:x=>x,cycleTypeLabels:{},
    showToast(){},closeModal(){}};
  c.window = c;
  c.gwAction.on=()=>null;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/renderer/pages/page-process-graph.js'),'utf8'),c);
  return c;
}
test('P22 Q-145 标定日期本地显示再保存不漂移',()=>{
  const prior=process.env.TZ;
  try {
    for (const tz of ['Asia/Shanghai','America/New_York']) {
      process.env.TZ=tz;
      const display = graphPage()._pgIsoToDatetimeLocal;
      for (const iso of ['2026-01-01T00:20:00.000Z','2026-06-01T08:30:00.000Z']) {
        assert.equal(new Date(display(iso)).toISOString(),iso);
      }
      assert.equal(display(null),'');
    }
  } finally {if (prior===undefined) delete process.env.TZ; else process.env.TZ=prior;}
});
test('P23 Q-148 不同单位不得计算失衡率，无中间节点不虚增计数',t=>{
  memory(t);
  const api=service('graph-rag-service').graphRagService;
  const edge=(from_node,to_node,flow_quantity,flow_unit)=>({from_node,to_node,flow_quantity,flow_unit,edge_type:'material',is_feedback_loop:0});
  const run=edges=>api.analyzeMassBalance([{node_id:'n',display_name:'N'}],edges);
  const first=edge('a','n',100,'t/h');
  const mixed=run([first,edge('n','b',80,'m3/h')]);
  assert.equal(mixed.checked,0);
  assert.equal(mixed.violations.length,0);
  assert.equal(mixed.incomparable.length,1);
  assert.equal(run([first,edge('n','b',80,'t/h')]).checked,1);
  assert.equal(run([]).checked,0);
});
test('P29 Q-186 区域字典保存保留工艺，经验读取不可串工艺',async t=>{
  const db=memory(t), page=graphPage(), handlers=new Map();
  db.exec(`CREATE TABLE cp_graph_area_defs(area_code PRIMARY KEY,area_name,area_segment,sort_order,process_code);
    CREATE TABLE cp_graph_stage_defs(stage_code,process_code);
    CREATE TABLE cp_graph_nodes(node_code,node_id,process_code);
    CREATE TABLE analysis_tasks(id,process_code);
    CREATE TABLE expert_experiences(id,source_task_id,applicability_scope,applicable_process_code,applicable_area_code,applicable_stage_code,applicable_unit_code);
    INSERT INTO expert_experiences VALUES(1,NULL,'PROCESS','P','A1',NULL,NULL);`);
  const id=require.resolve('electron');
  require.cache[id]={id,filename:id,loaded:true,exports:{ipcMain:{handle:(topic,fn)=>handlers.set(topic,fn)}}};
  require('../dist/main/ipc/graph-catalog').registerGraphCatalogHandlers({
    currentUser:()=>({id:1,role:'admin'})},token=>token==='fixture'?null:{ok:false});
  const save=handlers.get('graph:upsertAreaDef');
  Object.assign(page,{_pgAreaEditViewScope:'P',_pgRequestEditToken:async()=>'fixture',
    _pgLoadAreaStageDefs:async()=>{},_pgDictRenderAreaPanel(){},_pgDictRenderStagePanel(){},
    api:{graph:{upsertAreaDef:(args,token)=>save({},args,token)}}});
  await page.pgDictSaveAreaEditor();
  assert.equal(db.prepare("SELECT process_code FROM cp_graph_area_defs WHERE area_code='A1'").get()?.process_code,'P');
  const list = process_code=>require('../dist/repositories/rule-repository').ruleRepository.listExpertExperiences({process_code});
  assert.deepEqual(list('P').map(row=>row.id),[1]);
  assert.deepEqual(list('other'),[]);
  assert.equal(save({},{area_code:'A1',area_name:'乙',process_code:'other'},'fixture').ok,false);
});
test('P33 Q-202 越限高于缺失限值，与顺序无关，合规同批有正对照',t=>{
  const db=memory(t);
  db.exec(`CREATE TABLE industrial_limits(param_code,param_name,min_value,max_value,unit,enabled);
    INSERT INTO industrial_limits VALUES('x','甲',0,8,'u',1);
    CREATE TABLE constraint_rules(rule_code,rule_name,target_scope_type,target_scope_code,lower_bound,upper_bound,hit_action,enabled,priority_level,trigger_expression);
    INSERT INTO constraint_rules VALUES('r','fixture','metric','x',0,12,'block',1,1,'');`);
  const derive = service('production-evidence-gate-service').deriveSnapshotEvidenceV2;
  const check=facts=>derive(db,{facts,batch_data_quality_grade:'A',process_code:'P',task_id:1,batch_id:'b'},{model_refs:[],recommendation_id:null});
  const x={field_code:'x',value:9,unit:'u'}, y={field_code:'y',value:1,unit:'u'};
  for (const order of [[x,y],[y,x]]) {
    const r=check(order);
    assert.equal(r.dims.safety,'EXCEEDED');
    assert.equal(r.verdict.status,'BLOCKED');
  }
  const ok=check([{...x,value:7}]);
  assert.equal(ok.dims.safety,'WITHIN');
  assert.notEqual(ok.verdict.status,'BLOCKED');
});
test('P38 Q-220 无数值端点仍拦截显式禁调目标',t=>{
  const db=memory(t), {evaluateBindingInUnits:evaluate}=service('constraint-binding-units');
  const rule={form:'forbidden',fields:['x'],direction:'both',max_change:null};
  const check=proposed=>evaluate(rule,{current:{},proposed},{currentUnits:{},proposedUnits:{}},db);
  for (const value of [null,0,7]) {
    const r=check({x:{lo:value,hi:value}});
    assert.equal(r.state,'violated');
    assert.equal(r.violations[0].kind,'FORBIDDEN_PRESENT');
  }
  assert.equal(check({y:{lo:1,hi:1}}).violations.length,0);
});
test('P39 Q-221 出厂温标 500 K 与 226.85 ℃ 等价，缺温度不成立', t=>{
  const db=memory(t);
  db.exec(`CREATE TABLE mechanism_correlations(id INTEGER PRIMARY KEY,name,description,expr_json,placeholder_labels_json,criterion_type,deviation_pct,severity,builtin,pack_id,enabled);
    CREATE TABLE field_dictionary(field_code,unit,standard_field_type);
    INSERT INTO field_dictionary VALUES('temperature_fixture','c','temperature');
    CREATE TABLE field_type_dimensions(standard_field_type,m_exp,l_exp,t_exp,theta_exp,n_exp,dimensionless,pack_id);
    INSERT INTO field_type_dimensions VALUES('temperature',0,0,0,1,0,0,'builtin');
    CREATE TABLE units(unit_code,convertible,dimension,pack_id);
    CREATE TABLE unit_conversions(from_unit,to_unit,factor,offset,dimension,pack_id);
    INSERT INTO unit_conversions VALUES('k','c',1,-273.15,'temperature','builtin'),('c','c',1,0,'temperature','builtin');`);
  require('../dist/main/db-seeds-mechanism').seedBuiltinMechanismCorrelations(db);
  const mech = service('mechanism-correlation-service').mechanismCorrelationService;
  const row = mech.list().find(x=>x.name==='Arrhenius 温度敏感性');
  row.binding_json=JSON.stringify({$temp_k:'temperature_fixture'});
  const value=(value,unit)=>({temperature_fixture:{value,unit}});
  const r=mech.evaluateCorrelation(row,value(500,'K'),value(226.85,'℃'));
  assert.equal(r.passed,true,JSON.stringify(r));
  assert.ok(Math.abs(r.basis_value-Math.exp(-50000/(8.314*500)))<1e-14);
  assert.ok(Math.abs(r.target_value-r.basis_value)<1e-14);
  assert.equal(mech.evaluateCorrelation(row,value(500,'K'),{}).skipped,true);
});
