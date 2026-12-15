'use strict';
// node test/v70-w45-scaleup-isolated.js [q017 q018 q019 q021 q177]
// 编译后的真实服务 + 内存库。只用合成输入，断开模型、清单持久化和真实业务库。
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(':memory:');
function stub(file, exports) {
  const key = require.resolve('../dist/' + file);
  require.cache[key] = { id: key, filename: key, loaded: true, exports };
}
stub('main/database', { getDatabase: () => db });
stub('repositories/settings-repository', { settingsRepository: { get: () => null } });
for (const name of ['process', 'graph', 'task', 'audit']) stub('repositories/' + name + '-repository', {});
for (const f of ['ml-task-feature-context', 'ml-bridge-service', 'task-context-builder',
  'economic-calc-service', 'run-manifest-service', 'workflow-service', 'scaleup-field-mapping-service',
  'data-provenance-service', 'task-value-evidence-service', 'scaleup-deduction-outbound']) stub('services/' + f, {});
const { scaleupService: svc } = require('../dist/services/scaleup-service');
const { scaleupDeductionService: ded } = require('../dist/services/scaleup-deduction-service');
const { mechanismCorrelationService: mech } = require('../dist/services/mechanism-correlation-service');
const report = require('../dist/services/scaleup-deduction-report');

db.exec(`
  CREATE TABLE scaleup_projects(id, status); INSERT INTO scaleup_projects VALUES(1,'active');
  CREATE TABLE scaleup_levels(project_id,level,process_code,scale_basis_json);
  INSERT INTO scaleup_levels VALUES(1,'lab','TEST',NULL),(1,'pilot','TEST',NULL);
  CREATE TABLE analysis_tasks(id,process_code,task_type,is_archived,task_status,task_name);
  INSERT INTO analysis_tasks VALUES(1,'TEST','current_optimization',0,'result_generated','synthetic');
  CREATE TABLE task_process_metric_values(id,task_id,field_code,actual_value);
  INSERT INTO task_process_metric_values VALUES(1,1,'X',2);
  CREATE TABLE task_raw_material_metric_values(id,task_id,field_code,value_number);
  CREATE TABLE task_product_result_values(id,task_id,field_code,actual_value_number);
  CREATE TABLE task_stage_result_values(id,task_id,result_code,current_value_number);
  CREATE TABLE cp_graph_nodes(node_id,node_type,display_name,node_code,parent_area_code,parent_stage_code,is_active,process_code);
  INSERT INTO cp_graph_nodes VALUES('N','unit','synthetic node','NODE',NULL,NULL,1,'TEST');
  CREATE TABLE cp_graph_node_metrics(id,node_id,field_code,is_external_send,sort_order);
  INSERT INTO cp_graph_node_metrics VALUES(1,'N','X',1,1);
  CREATE TABLE field_dictionary(field_code,field_name,unit,standard_field_type);
  INSERT INTO field_dictionary VALUES('X','测试值','kW','power'),('V','测试体积','m³','volume');
  CREATE TABLE field_type_dimensions(standard_field_type,m_exp,l_exp,t_exp,theta_exp,n_exp,dimensionless,pack_id);
  INSERT INTO field_type_dimensions VALUES('volume',0,3,0,0,0,0,'builtin'),('power',1,2,-3,0,0,0,'builtin');
  CREATE TABLE unit_conversions(from_unit,to_unit,factor,offset,dimension,pack_id);
  INSERT INTO unit_conversions VALUES('m3','l',1000,0,'volume','builtin'),('kw','kw',1,0,'power','builtin');
  CREATE TABLE scaleup_runs(id INTEGER PRIMARY KEY,project_id,from_level,to_level,predict_json,operating_point_json,risk_json);
  CREATE TABLE recommendations(id,task_id,action_target_code,action_target_name,action_direction,suggested_range_min,suggested_range_max,unit,risk_level,expert_decision_status);
  CREATE TABLE execution_feedbacks(id,task_id,feedback_time,actual_result_summary,actual_execution_note,deviation_reason,actual_values_json);
  -- 只模拟兼容读投影；正式安装库极值两侧 NOT NULL，绝不开放单边写。
  CREATE TEMP TABLE industrial_limits(param_code TEXT PRIMARY KEY,min_value REAL,max_value REAL,enabled INTEGER);
`);
function levels(a, b) {
  const set = db.prepare('UPDATE scaleup_levels SET scale_basis_json=? WHERE level=?');
  set.run(JSON.stringify(a),'lab'); set.run(JSON.stringify(b),'pilot');
}
const tests = {
  async q017() {
    const input = { project_id:1, from_level:'lab', to_level:'pilot', base_task_id:1 };
    const v = volume_m3 => ({volume_m3}), f = throughput_tph => ({throughput_tph});
    const s = Object.create(svc);
    let seen = null;
    s.predictAtOperatingPoint = async a => { seen = a.scaleRatio; return { ok:false, error:'stop-before-model' }; };
    for (const [a,b,ratio] of [[v(.05),f(20),null],[f(20),v(.05),null],[{reactor_volume_l:50},v(.05),1],
      [{...v(.05),...f(5)},f(20),4],[f(20),{...v(.05),...f(5)},.25],[v('1,000'),v(2),null],
      [v(1e-300),v(1e300),null],[{...v(2),...f(4)},{...v(3),...f(8)},1.5]]) {
      levels(a,b); seen = null;
      const legacy = await s.runScaleup(1,'lab','pilot',{},1);
      assert.equal(seen,ratio,'legacy ' + JSON.stringify([a,b]));
      if (ratio === null) assert.match(legacy.error,/基准|放大倍数|容积|处理量/);
      const ready = ded.assess(input);
      assert.equal(ready.scale_ratio,ratio); assert.equal(ready.ready,ratio !== null);
      if (ratio === null) assert.throws(() => ded.create(input,{userId:1,name:'test'}), e => e.errorCode.startsWith('SCALEUP_BASIS_'));
    }
  },
  async q018() {
    const s = Object.create(svc);
    s.predictAtOperatingPoint = async () => ({ok:true, predictions:{V:{mean:1}}, out:{}});
    s.taskValuesWithUnits = () => ({ X:{value:2,unit:'kW'}, V:{value:1,unit:'m³'} });
    const stop = new Error('stop-before-write');
    s.buildCrossProcessScope = () => { throw stop; };
    const row = {enabled:1,builtin:1,pack_id:'builtin',name:'单位体积功率 P/V 恒定',severity:'soft',description:'fixture',
      criterion_type:'ratio',deviation_pct:20,binding_json:JSON.stringify({$power:'X',$volume:'V'}),
      expr_json:JSON.stringify({t:'bin',op:'/',l:{t:'field',code:'$power'},r:{t:'field',code:'$volume'}})};
    const {list,evaluateCorrelation} = mech;
    let result;
    try {
      mech.list = () => [row];
      mech.evaluateCorrelation = (...args) => (result = evaluateCorrelation.apply(mech,args));
      for (const [target,point,expected] of [[{volume_m3:2},{X:2},false],[{reactor_volume_l:1000},{X:2},true],
        [{throughput_tph:2},{X:2},null],[{volume_m3:2},{},null]]) {
        levels({volume_m3:1,throughput_tph:1},target); result = undefined;
        await assert.rejects(s.runScaleup(1,'lab','pilot',point,1),e => e === stop);
        assert.equal(result.passed,expected,JSON.stringify(result));
        if (expected === false) assert.equal(result.target_value,1);
      }
    } finally { Object.assign(mech,{list,evaluateCorrelation}); }
  },
  async q019() {
    const s = Object.create(svc);
    const save = db.prepare("INSERT INTO scaleup_runs VALUES(?,9,'lab','pilot',?,?,NULL)");
    for (const id of [101,102]) save.run(id,JSON.stringify({A:{mean:10},B:{mean:10}}),JSON.stringify({x:10,y:10}));
    s.makePredictMeans = async run => async ({x,y}) => run.id === 101 ? {A:x,B:20-x,other:500*y} : {A:y,B:20-y};
    for (const method of ['morris','sobol']) for (const run_id of [101,102]) {
      const r = await s.assessGlobalSensitivity({run_id,fields:['x','y'],method});
      assert.equal(r.available,true,JSON.stringify(r.warnings));
      assert.equal(r.run_id,run_id); assert.equal(r.entries[0].field_code,run_id===101?'x':'y');
      const key = method==='morris'?'mu_star':'s1';
      assert.ok(r.entries[0][key]>.99,JSON.stringify(r.entries));
      assert.deepEqual(Object.keys(r.by_target).sort(),['A','B']);
      for (const rows of Object.values(r.by_target)) assert.ok(rows[0][key]>.99);
      assert.equal(r.model_calls,method==='morris'?16:300);
    }
    s.makePredictMeans = async () => async ({x}) => ({A:x});
    for (const method of ['morris','sobol']) {
      const r = await s.assessGlobalSensitivity({run_id:101,fields:['x'],method});
      assert.equal(r.available,false); assert.deepEqual(r.entries,[]);
    }
  },
  q021() {
    const j = report.judgeVerdict;
    assert.deepEqual(j(null,10,12),{verdict:'above',deviation:2});
    assert.deepEqual(j(0,null,-2),{verdict:'below',deviation:2});
    for (const a of [[null,0,0],[0,null,0],[10,2,5]]) assert.equal(j(...a).verdict,'hit');
    assert.equal(j(null,null,5).verdict,'no_range'); assert.equal(j(null,0,null).verdict,'no_actual');
    db.exec(`INSERT INTO recommendations VALUES(1,1,'A','a',NULL,NULL,10,NULL,NULL,NULL),(2,1,'B','b',NULL,0,NULL,NULL,NULL,NULL),
        (3,1,'C','c',NULL,NULL,NULL,NULL,NULL,NULL),(4,1,'D','d',NULL,1,NULL,NULL,NULL,NULL);
      INSERT INTO execution_feedbacks VALUES(1,1,NULL,NULL,NULL,NULL,'{"A":12,"B":0,"C":3}');`);
    const get = ded.getByTask;
    try {
      ded.getByTask = () => ({scale_ratio:2,from_level:'lab',to_level:'pilot'});
      assert.deepEqual(report.getDeductionReport(1).counts,{total:4,hit:1,miss:1,pending:1,no_range:1});
      const html = report.buildDeductionReport(1).html;
      for (const v of ['≤ 10','≥ 0','无区间 1 项','待实测 1 项']) assert.ok(html.includes(v),v);
    } finally { ded.getByTask = get; }
  },
  async q177() {
    const limit = db.prepare("INSERT OR REPLACE INTO industrial_limits VALUES('Y',?,?,1)");
    const save = db.prepare("INSERT INTO scaleup_runs VALUES(?,99,'lab','pilot',?,NULL,NULL)");
    let id = 0;
    for (const [lo,hi,mean,width,exceeded,tail] of [[50,null,80,6,false,0],[null,-50,-80,6,false,0],[null,110,0,6,false,0],
      [null,110,80,6,false,0],[0,null,-1,0,true,1],[null,0,1,0,true,1],[null,0,0,6,false,.5],[null,null,0,6,false,0],
      [0,10,5,5,false,.2]]) {
      limit.run(lo,hi); save.run(++id,JSON.stringify({Y:{mean,ci_low:mean-width,ci_high:mean+width}}));
      const r = await svc.assessRisk({run_id:id}), b = r.target_boundary_risks[0];
      assert.equal(b.exceeded,exceeded,JSON.stringify(b)); assert.ok(Math.abs(b.tail_prob-tail)<.001,JSON.stringify(b));
      assert.deepEqual([b.limit_min,b.limit_max],[lo,hi]);
      assert.equal(r.sensitivity_estimated_calls,0); assert.equal(r.calibrated,false);
      assert.deepEqual(JSON.parse(db.prepare('SELECT risk_json FROM scaleup_runs WHERE id=?').get(id).risk_json),JSON.parse(JSON.stringify(r)));
    }
  },
};
(async () => {
  const args = process.argv.slice(2);
  for (const name of args.length ? args : Object.keys(tests)) {
    try { assert.ok(Object.hasOwn(tests,name)); await tests[name](); console.log('PASS',name); }
    catch (e) { console.error('FAIL',name,e); process.exitCode = 1; }
  }
})().finally(() => db.close());
