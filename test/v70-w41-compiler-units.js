'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const dist=(...p)=>path.resolve(__dirname,'../dist',...p);

// Exercise production compiler + SQLite readers. Caller supplies a brand new in-memory database.
function run(db, compiler, units) {
  db.exec(`
    CREATE TABLE field_dictionary(field_code TEXT PRIMARY KEY,field_name TEXT,process_code TEXT,unit TEXT,standard_field_type TEXT,data_type TEXT,field_category TEXT,variable_role TEXT,constraint_type TEXT,safe_range_min REAL,safe_range_max REAL);
    CREATE TABLE field_type_dimensions(standard_field_type TEXT,m_exp INT,l_exp INT,t_exp INT,theta_exp INT,n_exp INT,dimensionless INT,pack_id TEXT);
    CREATE TABLE unit_conversions(from_unit TEXT,to_unit TEXT,factor REAL,offset REAL,dimension TEXT,pack_id TEXT);
    CREATE TABLE units(unit_code TEXT,convertible INT,dimension TEXT,pack_id TEXT);
    CREATE TABLE analysis_tasks(id INTEGER PRIMARY KEY,process_code TEXT);
    CREATE TABLE task_process_metric_values(task_id INT,field_code TEXT,actual_value REAL,unit TEXT);
    CREATE TABLE task_raw_material_metric_values(task_id INT,field_code TEXT,value_number REAL,unit TEXT);
    CREATE TABLE task_product_result_values(task_id INT,field_code TEXT,actual_value_number REAL,current_value_number REAL,unit TEXT);
    CREATE TABLE constraint_rules(id INTEGER PRIMARY KEY,rule_code TEXT,rule_name TEXT,rule_type TEXT,target_scope_type TEXT,target_scope_code TEXT,trigger_expression TEXT,priority_level TEXT,hit_action TEXT,enabled INT,binding_form TEXT,binding_json TEXT);
    INSERT INTO field_type_dimensions VALUES('flow',1,0,-1,0,0,0,'builtin'),('temperature',0,0,0,1,0,0,'builtin');
    INSERT INTO unit_conversions VALUES('kg/h','kg/h',1,0,'flow','builtin'),('t/h','kg/h',1000,0,'flow','builtin'),('k','c',1,-273.15,'temperature','builtin'),('c','c',1,0,'temperature','builtin');
    INSERT INTO field_dictionary VALUES('a','A','P','kg/h','flow','number','process','MV','hard',0,4000),('b','B','P','kg/h','flow','number','process','MV','hard',0,4000);
    INSERT INTO analysis_tasks VALUES(1,'P');
    INSERT INTO task_raw_material_metric_values VALUES(1,'a',1.2,'t/h');
    INSERT INTO task_product_result_values VALUES(1,'b',NULL,500,'kg/h');
  `);
  const codes=(arr,code)=>arr.some(x=>x.startsWith(code+':'));
  const f=(code,unit,extra={})=>({field_code:code,field_name:code,process_code:'P',variable_role:'MV',data_type:'number',constraint_type:'hard',
    dimension:unit==='℃'?'temperature':'ratio',unit,safe_range_min:0,safe_range_max:1000,...extra});
  const D=(s,p,o)=>compiler.evaluateCandidate(s,p,o);
  const compile=(x)=>compiler.compile({process_code:'P',operation:'INSPECT',...x},db);
  const mono=dir=>compile({fields:[f('temp','℃',{monotonic_json:JSON.stringify({yield:dir})}),f('yield','%',{variable_role:'CV'})],
    current_values:{temp:380,yield:92},current_units:{temp:'℃',yield:'%'}});
  for (const dir of [1,-1]) {
    const s=mono(dir),id=s.constraints.find(x=>x.kind==='MONOTONICITY').constraint_id;
    for (const change of [1,-1]) {
      const point={temp:380+change*5};
      let r=D(s,point,{predictedValues:{yield:92+dir*change}});
      assert.equal(r.passed,true,JSON.stringify(r)); assert.ok(r.checked_constraint_ids.includes(id));
      r=D(s,point,{predictedValues:{yield:92-dir*change}});
      assert.equal(r.passed,false); assert.ok(codes(r.reasons,'MONOTONICITY_VIOLATION'));
    }
    const r=D(s,{temp:385}); assert.equal(r.passed,true); assert.ok(r.undetermined_constraint_ids.includes(id));
    assert.ok(!r.checked_constraint_ids.includes(id)); assert.ok(codes(r.warnings,'MONOTONIC_EVIDENCE_MISSING'));
    const wrong=D(s,{temp:385},{currentValues:{temp:500},currentUnits:{temp:'K'},predictedValues:{yield:93}});
    assert.ok(wrong.undetermined_constraint_ids.includes(id),'cannot compare unlike baseline coordinates');
  }
  console.log('PASS Q047 signed deltas, no invented prediction or inherited coordinate');
  for (const severity of [null,'soft','hard']) {
    const s=compile({fields:[f('x','kg/h',{safe_range_min:null,safe_range_max:7,constraint_type:severity})]});
    const bound=s.constraints.find(x=>x.kind==='FIELD_SAFE_RANGE'); assert.equal(bound.lower,null); assert.equal(bound.upper,7);
    assert.equal(bound.hard,severity==='hard'); assert.equal(D(s,{x:7}).passed,true);
    const over=D(s,{x:8}); assert.equal(over.passed,severity!=='hard',JSON.stringify(over));
    if (severity!=='hard') assert.ok(codes(over.warnings,'SOFT_OUT_OF_BOUNDS'));
    const opt=compiler.toOptimizerPayload(s); assert.equal(opt.constraint_status,'BLOCKED'); assert.equal(opt.bounds.x,undefined);
  }
  const eq=compile({operation:'GPBO',fields:[f('x','kg/h',{safe_range_min:null,safe_range_max:null})],
    graph_nodes:[{node_id:'n',linked_field_code:'x',physical_constraints_json:{min:10}}]});
  assert.equal(eq.status,'BLOCKED'); assert.ok(eq.failure_codes.includes('BOUNDS_MISSING:x'));
  assert.equal(D(eq,{x:10}).passed,true); assert.equal(D(eq,{x:9}).passed,false);
  const combined=compile({fields:[f('x','kg/h',{safe_range_min:2,safe_range_max:null})],industrial_limits:[{param_code:'x',min_value:null,max_value:9,unit:'kg/h'}]});
  assert.deepEqual(combined.adapters.gpbo.bounds.x,[2,9]); assert.equal(D(combined,{x:10}).passed,false);
  console.log('PASS Q048 explicit hard and default soft, one-sided point vs bounded search');
  const bind={form:'aggregate',fields:['a','b'],method:'sum',lower:null,upper:1600,unit:'kg/h'};
  db.prepare("INSERT INTO constraint_rules VALUES(1,'F','sum','aggregate_limit','metric','b','synthetic','medium','block',1,'aggregate',?)").run(JSON.stringify(bind));
  const s=compiler.compileForProcess('P',{taskId:1,operation:'INSPECT'},db);
  assert.deepEqual(s.current_values,{a:1.2,b:500});
  assert.equal(D(s,{b:400}).passed,true); assert.equal(D(s,{b:401}).passed,false);
  const override=D(s,{b:300},{currentValues:{a:1}}); assert.ok(codes(override.reasons,'STRUCTURED_RULE_VALUES_MISSING'));
  const overridden=D(s,{b:300},{currentValues:{a:1},currentUnits:{a:'t/h'}}); assert.equal(overridden.passed,true);
  const fake=JSON.parse(JSON.stringify(s)); delete fake.constraints.find(c=>c.metadata.binding_form).metadata.binding_unit_plan_json;
  assert.ok(codes(D(fake,{b:300}).reasons,'STRUCTURED_RULE_VALUES_MISSING'),'legacy freeze has no unit proof');
  // New observations and a changed conversion do not alter the frozen coefficients.
  db.prepare("UPDATE task_raw_material_metric_values SET unit=NULL WHERE field_code='a'").run();
  const fresh=compiler.compileForProcess('P',{taskId:1},db);
  assert.ok(codes(D(fresh,{b:300}).reasons,'STRUCTURED_RULE_VALUES_MISSING')); assert.equal(D(s,{b:401}).passed,false);
  db.prepare("INSERT INTO task_process_metric_values VALUES(1,'b',9,'t/h')").run();
  assert.equal(units.readTaskSourceUnits(1,db).b,null,'conflicting units cannot be silently selected');
  const step={form:'forbidden',fields:['a'],max_change:100,direction:'both'};
  const check=units.evaluateBindingInUnits(step,{current:{a:1},proposed:{a:{lo:1200,hi:1200}}},{currentUnits:{a:'t/h'},proposedUnits:{a:'kg/h'},nativeUnits:{a:'kg/h'}},db);
  assert.equal(check.state,'violated'); assert.equal(check.violations[0].baseline_value,1000); assert.equal(check.violations[0].observed_change,200);
  assert.equal(units.evaluateBindingInUnits({...step,max_change:null},{current:{},proposed:{a:{lo:null,hi:null}}},{currentUnits:{},proposedUnits:{}},db).state,'violated');
  const bad=units.evaluateBindingInUnits(bind,{current:{a:50},proposed:{b:{lo:1,hi:1}}},{currentUnits:{a:'K'},proposedUnits:{b:'kg/h'}},db);
  assert.equal(bad.state,'undetermined');
  console.log('PASS Q050 actual three-table evidence, mixed scale, frozen replay, missing/conflicting units and finite-step evidence');
}
module.exports={run};
// Electron's default app loads the script through its bootstrap module.
const directElectron = process.type==='browser' && Boolean(process.versions.electron) &&
  process.argv.slice(1).some(arg => path.resolve(arg).toLowerCase()===__filename.toLowerCase());
if(require.main===module || directElectron) {
  const {app}=require('electron'),fs=require('node:fs'),os=require('node:os');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cogni-w41-compiler-'));app.setPath('userData',dir);
  const watchdog=setTimeout(()=>{console.error('absolute watchdog');app.exit(1);},60000);
  app.whenReady().then(()=>{
    const DB=require('better-sqlite3'),db=new DB(':memory:'); let code=1;
    try{ run(db,require(dist('services','constraint-compiler-service')).constraintCompilerService,require(dist('services','constraint-binding-units'))); code=0; }
    catch(e){console.error(e.stack||e);} finally {db.close();clearTimeout(watchdog);app.exit(code);}
  }).catch(e=>{console.error(e);app.exit(1);});
}
