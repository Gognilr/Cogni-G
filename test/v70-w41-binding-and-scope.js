'use strict';
// Migrated SQLite, registered rule IPC, live task observations, existing unit/graph adapter. Synthetic only.
const assert=require('node:assert/strict'), fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const root=path.resolve(__dirname,'..');
if(!process.versions.electron){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cogni-w41-g4-'));
  try {
    const env={...process.env,W41_TEST_DIR:dir,TEMP:dir,TMP:dir};delete env.ELECTRON_RUN_AS_NODE;
    const r=require('node:child_process').spawnSync(require('electron'),['--no-sandbox',__filename],{cwd:root,env,stdio:'inherit',timeout:90000,windowsHide:true});
    if(r.error)throw r.error;process.exitCode=r.status??1;
  }finally{fs.rmSync(dir,{recursive:true,force:true,maxRetries:4,retryDelay:150});}
}else{
  const app=require('electron').app;
  const dir=process.env.W41_TEST_DIR;
  if(!dir)throw Error('launch with node test/v70-w41-binding-and-scope.js');
  app.setPath('userData',dir);
  const D=p=>require(path.join(root,'dist',p));let database;
  app.whenReady().then(()=>{
    database=D('main/database');const db=database.initDatabase(path.join(dir,'test.db'));
    const seed=D('main/db-seeds-platform');seed.seedFieldTypeDimensions(db);seed.seedUnitConversions(db);seed.seedUnits(db);
    const {ruleEngineService:engine}=D('services/rule-engine-service'), at='2026-08-01T10:00:00.000Z';
    db.prepare('UPDATE constraint_rules SET enabled=0').run();db.prepare('UPDATE expression_rules SET enabled=0').run();
    const code=(pc,id)=>pc+'_'+id;
    function graph(pc){
      db.prepare('INSERT INTO process_defs(process_code,process_name) VALUES(?,?)').run(pc,'Synthetic process '+pc);
      for(const [part,kind] of [['src','source'],['unit','unit'],['sink','sink']])
        db.prepare('INSERT INTO cp_graph_nodes(node_id,node_type,display_name,process_code,is_active,created_at,updated_at) VALUES(?,?,?,?,1,?,?)')
          .run(code(pc,part),kind,'Synthetic '+part,pc,at,at);
      for(const [id,u,v] of [['in','src','unit'],['out','unit','sink']]){
        const field=code(pc,id);db.prepare(`INSERT INTO field_dictionary(field_code,field_name,process_code,field_category,standard_field_type,
          unit,quantity_kind,canonical_unit,value_semantics,basis_mass_or_molar,basis_dry_or_wet,mapping_status,mapping_confidence,precision_abs)
          VALUES(?,?,?,'process_metric','flow','kg/h','MASS_FLOW','kg/h','RATE','MASS','WET','APPROVED',1,1)`).run(field,field,pc);
        db.prepare(`INSERT INTO cp_graph_edges(edge_id,from_node,to_node,edge_type,linked_flow_field_code,flow_quantity,is_active,created_at,updated_at)
          VALUES(?,?,?,'material',?,?,1,?,?)`).run(field,code(pc,u),code(pc,v),field,id==='in'?999:1,at,at);
      }
    }
    const pc='w41a',other='w41b';graph(pc);graph(other);
    function task(pr,tag,metrics){
      const tid=Number(db.prepare("INSERT INTO analysis_tasks(task_code,task_name,task_type,target_summary,creator_name,process_code) VALUES(?,?,'current_optimization','synthetic boundary','test owner',?)")
        .run(tag,tag,pr).lastInsertRowid);
      const area=db.prepare("INSERT INTO task_device_areas(task_id,area_code,area_name,area_index) VALUES(?,'a','area',0)").run(tid).lastInsertRowid;
      const stage=db.prepare("INSERT INTO task_process_stages(task_id,task_device_area_id,stage_code,stage_name,stage_index) VALUES(?,?,'s','stage',0)").run(tid,area).lastInsertRowid;
      const unit=db.prepare("INSERT INTO task_process_units(task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index) VALUES(?,?,'u','unit','unit',0)").run(tid,stage).lastInsertRowid;
      for(const [field,val,units] of metrics)db.prepare(`INSERT INTO task_process_metric_values(task_id,task_process_stage_id,task_process_unit_id,
        field_code,field_name,actual_value,unit,sampled_at,is_external_send) VALUES(?,?,?,?,?,?,?,?,1)`).run(tid,stage,unit,field,field,val,units,at);
      return tid;
    }
    const inf=code(pc,'in'),out=code(pc,'out'), t=task(pc,'w41-1',[[inf,1,'t/h'],[out,1000,'kg/h']]),
      t2=task(other,'w41-2',[[code(other,'in'),1000,'kg/h'],[code(other,'out'),700,'kg/h']]),
      noProcess=task(null,'w41-no-scope',[]);
    const ins=db.prepare(`INSERT INTO constraint_rules (rule_code,rule_name,rule_type,target_scope_type,target_scope_code,trigger_expression,
      lower_bound,upper_bound,priority_level,hit_action,enabled,binding_form,binding_json) VALUES(?,?,?,?,?,'fixture',NULL,?,'medium',?,1,?,?)`);
    ins.run('W41-FORBID','strict target','forbidden_adjustment','metric',inf,null,'block','forbidden',JSON.stringify({fields:[inf],max_change:null,direction:'both'}));
    ins.run('W41-STEP','bounded change','forbidden_adjustment','metric',out,null,'block','forbidden',JSON.stringify({fields:[out],max_change:10,direction:'both'}));
    db.prepare("INSERT INTO task_field_mappings(task_id,target_field_category,original_field_code,original_field_name,desensitized_value,strategy_type) VALUES(?,'process_metric',?,?,'P_71','FIELD_ALIAS')").run(t,inf,'meter');
    const {ipcMain}=require('electron'),orig=ipcMain.handle,registered=new Map();
    ipcMain.handle=function(ch,fn){registered.set(ch,fn);return orig.call(this,ch,fn);};
    try{D('main/ipc/rule').registerRuleHandlers({assertPositiveInt(id){assert.ok(id>0)},assertEntityAccess(type,id,grant){assert.equal(type,'task');assert.equal(id,t);assert.equal(grant,'execute');}});}finally{ipcMain.handle=orig;}
    const check=(...recs)=>registered.get('rule:checkRestored')({},t,{recommendations:recs});
    const flat=(f,lo=null,hi=null)=>({field_code:f,suggested_range_min:lo,suggested_range_max:hi,unit:'kg/h'});
    const v2=(field,type='metric')=>({suggestion_five_part:{action:{action_target_type:type,action_target_code:field},magnitude:{suggested_range_min:null,suggested_range_max:null}}});
    for(const rec of [flat(inf),v2('P_71'),{action_target_type:'metric',action_target_code:inf,action_direction:'increase'}]){
      const res=check(rec),hit=res.violations.find(v=>v.field_code===inf&&v.range_end==='structured');
      assert.equal(res.passed,false);assert.equal(res.determinate,true);assert.equal(hit.violation_level,'HARD_VIOLATION');
      assert.equal(hit.actual_value,null);assert.equal(hit.limit_value,null);
    }
    assert.equal(check(flat('outside_the_task')).violations[0].range_end,'field');
    for(const rec of [v2(inf,'unit'),{note:'observe the plant, no parameter targeted'}])assert.equal(check(rec).passed,true);
    const missing=check(flat(out));assert.equal(missing.passed,false);assert.equal(missing.determinate,false);
    assert.equal(missing.violations.find(v=>v.range_end==='structured').actual_value,null);
    assert.equal(check(flat(out,998,1002)).passed,true); assert.equal(check(flat(out,998,1002),flat(out)).determinate,false);
    const step=(lo,hi,unit)=>({...flat(out,lo,hi),unit});
    const different=check(step(1.012,1.012,'t/h'));
    const observed=different.violations.find(v=>v.range_end==='structured');
    assert.equal(different.passed,false);assert.equal(different.determinate,true);assert.ok(Math.abs(observed.actual_value-12)<1e-8);
    assert.equal(observed.unit,'kg/h');assert.equal(observed.limit_value,10,'actual change and permitted change in the declared native unit');
    assert.equal(check(step(1,1.005,'t/h')).passed,true);
    for(const uncertain of [[step(998,1002,null)],[step(998,1002,'kPa')],[step(998,1002,'kg/h'),step(1,1.002,'t/h')]]){
      const r=check(...uncertain);assert.equal(r.passed,false);assert.equal(r.determinate,false);
      assert.ok(r.violations.some(v=>v.range_end==='structured'&&v.actual_value===null&&v.limit_value===null));
    }
    const {evaluateBinding}=D('services/constraint-rule-binding');
    assert.equal(evaluateBinding({form:'forbidden',fields:[inf],max_change:null,direction:'both'},{current:{},proposed:{}}).state,'not_applicable');
    const huge=Number.MAX_VALUE;
    for(const [binding,currentV,proposal] of [
      [{form:'aggregate',method:'sum',fields:['a','b'],lower:0,upper:null},{b:huge},{a:{lo:huge,hi:huge}}],
      [{form:'deviation',field_a:'a',field_b:'b',max_deviation:4},{b:-huge},{a:{lo:huge,hi:huge}}],
      [{form:'forbidden',fields:['a'],max_change:4,direction:'both'},{a:-huge},{a:{lo:huge,hi:huge}}]
    ]){const r=evaluateBinding(binding,{current:currentV,proposed:proposal});assert.equal(r.state,'undetermined');assert.deepEqual(r.violations,[]);}
    console.log('W41_TARGET_ONLY: actual registered flat/V2 alias/graph-shape, strict block, bounded unknown, known pass, repeated mixed scope covered');

    db.prepare("DELETE FROM constraint_rules WHERE rule_code='GLOBAL-MASS-BALANCE'").run();
    ins.run('GLOBAL-MASS-BALANCE','mass closure','deviation_control','global','*',5,'block',null,null);
    const g=id=>engine.evaluateGlobalConstraints(id,true);
    assert.equal(g(t).mass_balance.status,'passed','1 t/h = 1000 kg/h from task, not 999:1 graph labels');
    const g2=g(t2);assert.equal(g2.mass_balance.status,'violated');assert.equal(g2.violations[0].actual_value,30);
    assert.equal(g2.violations[0].unit,'%');assert.equal(g2.violations[0].limit_value,5);assert.equal(g2.passed,false);
    assert.ok(!JSON.stringify(g2).includes(other),'outbound-facing result has neither raw node IDs nor field names');
    assert.equal(g(noProcess).mass_balance.status,'not_applicable');assert.equal(g(t).mass_balance.status,'passed','foreign process never changes this task');
    function temporary(sql,args,body){
      db.exec('SAVEPOINT w41case'); try{db.prepare(sql).run(...args);body();}finally{db.exec('ROLLBACK TO w41case; RELEASE w41case');}
    }
    const unsure=()=>{const r=g(t);assert.equal(r.mass_balance.status,'undetermined',JSON.stringify(r));assert.equal(r.determinate,false);assert.equal(r.passed,false);assert.equal(r.violations.length,0);};
    temporary('UPDATE task_process_metric_values SET actual_value=NULL WHERE task_id=? AND field_code=?',[t,out],unsure);
    temporary("UPDATE task_process_metric_values SET unit='kPa' WHERE task_id=? AND field_code=?",[t,out],unsure);
    temporary("UPDATE task_process_metric_values SET sampled_at='2026-08-01T10:10:00Z' WHERE task_id=? AND field_code=?",[t,out],unsure);
    temporary("UPDATE field_dictionary SET basis_mass_or_molar='MOLAR' WHERE field_code=?",[out],unsure);
    temporary("UPDATE field_dictionary SET basis_dry_or_wet='DRY' WHERE field_code=?",[out],unsure);
    temporary('UPDATE cp_graph_edges SET is_active=0 WHERE edge_id=?',[out],unsure);
    temporary('UPDATE cp_graph_nodes SET is_active=0 WHERE node_id=?',[code(pc,'sink')],unsure);
    temporary('UPDATE cp_graph_edges SET to_node=? WHERE edge_id=?',[code(other,'sink'),out],unsure);
    temporary('UPDATE task_process_metric_values SET actual_value=NULL WHERE task_id=? AND field_code=?',[t,out],()=>{
      db.prepare("UPDATE constraint_rules SET hit_action='warn' WHERE rule_code='GLOBAL-MASS-BALANCE'").run();
      const r=g(t);assert.equal(r.mass_balance.status,'undetermined');assert.equal(r.passed,true);assert.ok(!r.summary.includes('全部通过'));
    });
    db.exec('SAVEPOINT w41broken');try{
      db.exec('ALTER TABLE cp_graph_edges RENAME TO w41_inaccessible_edges');
      const r=g(t);assert.equal(r.mass_balance.status,'read_failed');assert.equal(r.passed,false);assert.equal(r.determinate,false);
    }finally{db.exec('ROLLBACK TO w41broken; RELEASE w41broken');}
    assert.equal(g(t).mass_balance.status,'passed','original schema and evidence recover without mutation');
    console.log('W41_G4_TASK_SCOPE: two processes, mixed convertible rates, actual timestamps, soft deletes, incomplete/wrong units, and read failure covered');
    // The following cases are independent of the strict-target and mass-closure policy fixtures above.
    db.prepare('UPDATE constraint_rules SET enabled=0').run();
    const onGlobal=(r,limit,action)=>{db.prepare('DELETE FROM constraint_rules WHERE rule_code=?').run(r);
      ins.run(r,r,'deviation_control','global','*',limit,action,null,null);};
    const ml=(f,v)=>engine.checkMLOutput(t,{predictions:[{field_code:f,predicted_value:v}]},false);
    temporary("UPDATE field_dictionary SET safe_range_min=480,safe_range_max=520,constraint_type='soft' WHERE field_code=?",[inf],()=>{
      assert.equal(ml(inf,500).violations.length,0);
      const edge=ml(inf,518).violations[0];assert.equal(edge.violation_level,'SOFT_WARNING');assert.ok(Math.abs(edge.limit_value-516.8)<1e-10);
      db.prepare('UPDATE field_dictionary SET safe_range_min=-20,safe_range_max=50 WHERE field_code=?').run(inf);
      assert.ok(Math.abs(ml(inf,-18).violations[0].limit_value+14.4)<1e-10);
      db.prepare('UPDATE field_dictionary SET safe_range_min=NULL WHERE field_code=?').run(inf);
      assert.equal(ml(inf,49).violations.length,0);assert.equal(ml(inf,51).violations[0].limit_value,50);
    });
    const product=code(pc,'product');
    db.prepare("INSERT INTO field_dictionary(field_code,field_name,process_code,field_category,standard_field_type,unit,constraint_type,safe_range_min,safe_range_max) VALUES(?,?,?,'product_result','flow','kg/h','hard',50,70)").run(product,product,pc);
    db.prepare("INSERT INTO task_product_result_values(task_id,field_code,field_name,actual_value_number,unit) VALUES(?,?,?,60,'kg/h')").run(t,product,product);
    const productML=ml(product,40);assert.equal(productML.passed,false);assert.equal(productML.violations[0].limit_value,50);
    const productRec=check(flat(product,40,60));assert.equal(productRec.passed,false);assert.equal(productRec.violations[0].limit_value,50);
    assert.notEqual(productRec.violations[0].was_predisclosed,true);
    assert.ok(ml('no-such-field',20).summary.includes('未作区间判定'));
    assert.equal(ml(product,NaN).determinate,false);assert.equal(ml(product,NaN).passed,false);
    console.log('W41_BOUNDARIES: actual crossed endpoint, zero/negative/one-sided width, product fields and nondisclosure');
    temporary('UPDATE field_dictionary SET safe_range_min=0,safe_range_max=100 WHERE field_code=?',[out],()=>{
      onGlobal('GLOBAL-SUSTAINED-VIOLATION',5,'block');
      db.prepare('UPDATE task_process_metric_values SET current_value=-2,value_t_minus_1=-3,value_t_minus_2=-4 WHERE task_id=? AND field_code=?').run(t,out);
      let r=g(t);assert.equal(r.passed,false);assert.equal(r.determinate,false);assert.equal(r.violations.length,0);assert.match(r.summary,/时序证据不足/);
      db.prepare("UPDATE constraint_rules SET upper_bound=3 WHERE rule_code='GLOBAL-SUSTAINED-VIOLATION'").run();
      r=g(t);assert.equal(r.violations.length,1);assert.equal(r.violations[0].actual_value,-2);assert.equal(r.violations[0].limit_value,0);
    });
    temporary("UPDATE task_process_metric_values SET field_name='合成功率',unit='kW',actual_value=150 WHERE task_id=? AND field_code=?",[t,out],()=>{
      onGlobal('GLOBAL-PHYSICAL-SANITY',null,'warn');
      assert.equal(g(t).violations.length,0,'a percent-sounding word is not a percent unit');
      db.prepare("UPDATE task_process_metric_values SET unit='%' WHERE task_id=? AND field_code=?").run(t,out);
      assert.equal(g(t).violations[0].limit_value,100);
    });
    temporary("UPDATE cp_graph_edges SET medium='Fixture-X' WHERE edge_id=?",[out],()=>{
      onGlobal('GLOBAL-FLAMMABILITY-MARGIN',null,'block');
      db.prepare("INSERT INTO substance_safety_props(fluid,aliases_json,hazard_class,pack_id,enabled) VALUES('Fixture-X','[]','flammable_gas','synthetic-only',1)").run();
      db.prepare("UPDATE task_process_metric_values SET field_name='氧含量',unit='%',actual_value=50 WHERE task_id=? AND field_code=?").run(t,out);
      const r=g(t);assert.equal(r.violations.length,0);assert.equal(r.determinate,false);assert.equal(r.passed,false);assert.match(r.summary,/未作浓度安全判定/);
      const foreign=g(t2);assert.doesNotMatch(foreign.summary,/未作浓度安全判定/);
      db.prepare("UPDATE constraint_rules SET hit_action='warn' WHERE rule_code='GLOBAL-FLAMMABILITY-MARGIN'").run();
      const soft=g(t);assert.equal(soft.passed,true);assert.match(soft.summary,/未作浓度安全判定/);assert.doesNotMatch(soft.summary,/全部通过/);
    });
    console.log('W41_GLOBAL_EVIDENCE: no false time-window, unit-name or unverified-analyte conclusions');

    const {expressionRuleService:expr}=D('services/expression-rule-service');
    const c=v=>({t:'const',v}),f=code=>({t:'field',code}),b=(op,l,r)=>({t:'bin',op,l,r});
    const exprFor=(name,ast,severity='hard')=>expr.save({name,process_code:pc,expr:ast,severity});
    const row=exprFor('affine criterion',b('<=',f(out),c(5)));
    assert.equal(check(flat(out,1,3)).passed,true);
    let r=check(flat(out,1,8));assert.equal(r.passed,false);assert.equal(r.determinate,true);
    assert.ok(r.violations.some(v=>v.rule_description.includes('=8')),'witness must be an actual candidate not midpoint');
    expr.delete(row.id);
    const nonlinear=exprFor('nonlinear criterion',b('>=',{t:'fn',name:'pow',args:[f(out),c(2)]},c(1)));
    r=check(flat(out,-2,2));assert.equal(r.passed,false);assert.equal(r.determinate,false);assert.match(r.summary,/整个建议区间/);
    assert.equal(r.violations.find(v=>v.rule_description.includes('未判定')).actual_value,null);
    assert.equal(check(flat(out,2,2)).passed,true);assert.equal(check(flat(out,0,0)).passed,false);
    assert.equal(check(flat(out,2,null)).determinate,false,'missing endpoint cannot borrow a baseline as its point');
    const invalidML=ml(out,NaN); // baseline=1000 satisfies out²≥1; explicit invalid prediction cannot inherit that verdict.
    assert.equal(invalidML.passed,false);assert.equal(invalidML.determinate,false);assert.match(invalidML.summary,/候选数值/);
    expr.delete(nonlinear.id);
    const zero=exprFor('zero divisor',b('>',b('/',f(out),c(0)),c(0)));
    assert.equal(check(flat(out,2,2)).determinate,false);assert.equal(ml(out,2).passed,false);expr.delete(zero.id);
    for(const scope of [other,null])assert.throws(()=>expr.save({name:'wrong scope',expr:b('>',f(inf),c(0)),process_code:scope}),e=>e.errorCode==='EXPR_FIELD_SCOPE');
    assert.throws(()=>expr.save({name:'wrong process',expr:b('>',c(1),c(0)),process_code:'unregistered_fixture_process'}),e=>e.errorCode==='EXPR_SCOPE_UNKNOWN');
    const missingField=code(pc,'absent');
    db.prepare("INSERT INTO field_dictionary(field_code,field_name,process_code,field_category,standard_field_type,unit) VALUES(?,?,?,'process_metric','flow','kg/h')").run(missingField,missingField,pc);
    const soft=exprFor('missing optional observation',b('>',f(missingField),c(0)),'soft');
    r=check(flat(out,2,2));assert.equal(r.passed,true);assert.match(r.summary,/未判定/);assert.doesNotMatch(r.summary,/全部通过/);
    expr.delete(soft.id);
    const bad=exprFor('stale declared scope',b('>',f(out),c(0)));
    db.prepare('UPDATE expression_rules SET expr_json=? WHERE id=?').run(JSON.stringify(b('>',f(code(other,'out')),c(0))),bad.id);
    r=check(flat(out,2,2));assert.equal(r.passed,false);assert.equal(r.determinate,false);assert.match(r.summary,/作用域/);
    expr.delete(bad.id);
    db.exec('SAVEPOINT w41exprread');try{
      db.exec('ALTER TABLE expression_rules RENAME TO w41_unavailable_expression');
      r=check(flat(out,2,2));assert.equal(r.passed,false);assert.equal(r.determinate,false);assert.match(r.summary,/评估异常/);
    }finally{db.exec('ROLLBACK TO w41exprread; RELEASE w41exprread');}
    console.log('W41_EXPRESSION_EVIDENCE: scoped CRUD, hard/soft unknown, witnessed violation vs enclosure, inactive branch and storage outage');

  }).then(()=>finish(0),e=>{console.error(e);finish(1);});
  function finish(code){
    try{database?.closeDatabase();}catch(e){console.error(e);code=1;}
    app.exit(code);
  }
}
