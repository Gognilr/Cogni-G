'use strict';
const assert=require('assert');
const fs=require('fs');
const path=require('path');
const {app}=require('electron');
const root=path.resolve(__dirname,'..');
let failures=0, count=0;
function test(name,fn){count++;try{fn();console.log('PASS '+name);}catch(e){failures++;console.error('FAIL '+name+': '+e.message);}}
app.whenReady().then(()=>{
  let db;
  try{
    const folder=fs.mkdtempSync(require('./helpers/qa-scratch')('E:/CogniG-scratch/def6-guards-'));app.setPath('userData',folder);
    const database=require(path.join(root,'dist/main/database'));database.initDatabase(path.join(folder,'guards.db'));db=database.getDatabase();
    const {auditRepository}=require(path.join(root,'dist/repositories/audit-repository'));
    const {processOutboundCompletion}=require(path.join(root,'dist/services/outbound/outbound-completion-processor'));
    db.prepare("INSERT INTO process_defs (process_code,process_name,is_builtin) VALUES ('def6guards','DEF6 guards',1)").run();
    let serial=0;
    function run(o={}){
      serial++;const code='def6_guard_'+serial;
      const id=Number(db.prepare(`INSERT INTO analysis_tasks (task_code,task_name,task_type,task_source,task_status,confidentiality_level,creator_name,process_code,target_summary) VALUES (?,?,'current_optimization','manual','draft','normal','DEF6','def6guards','synthetic')`).run(code,code).lastInsertRowid);
      const area=db.prepare("INSERT INTO task_device_areas (task_id,area_code,area_name,area_index) VALUES (?,'A','A',0)").run(id).lastInsertRowid;
      const stage=db.prepare("INSERT INTO task_process_stages (task_id,task_device_area_id,stage_code,stage_name,stage_index) VALUES (?,?,'S','S',0)").run(id,area).lastInsertRowid;
      const unit=db.prepare("INSERT INTO task_process_units (task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index) VALUES (?,?,'U','U','reactor',0)").run(id,stage).lastInsertRowid;
      db.prepare("INSERT INTO task_process_metric_values (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,actual_value,unit,is_external_send) VALUES (?,?,?,?,'反应温度',44,'℃',1)").run(id,stage,unit,code);
      db.prepare("INSERT INTO field_classification (field_code,field_category,classification,restore_whitelist,external_send_allowed,enabled) VALUES (?,'process_metric',?,?,?,1)").run(code,o.cls||'A',o.cls==='B'?0:1,o.cls==='C'?0:1);
      const add=(field,params,sent='98',original='44',strategy='P2_AFFINE')=>auditRepository.createTaskFieldMapping({task_id:id,external_call_id:null,target_field_category:'process_metric',original_field_code:field,original_field_name:'反应温度',original_value:original,desensitized_value:sent,strategy_type:strategy,strategy_params_json:JSON.stringify(params),correlation_group_id:null});
      if(!o.noMapping)add(code,o.params||{a:2,b:10,epsilon:0},o.echoSent||'98',o.echoOriginal||'44',o.strategy||'P2_AFFINE');
      if(o.clamp)db.prepare("INSERT INTO industrial_limits (param_code,param_name,unit,min_value,max_value) VALUES (?,'反应温度','℃',0,46)").run(code);
      if(o.foreign)add(code+'_foreign',{a:2,b:10,epsilon:0},'100','999');
      if(o.ambiguous)add(code,{a:2,b:10,epsilon:0},'98','49');
      const rec={recommendation_code:'G'+serial,evidence_fields:[],suggestion_five_part:{goal:{goal_type:'quality_target',goal_text:'synthetic'},action:{action_target_type:'process_parameter',action_target_code:o.outside?code+'_outside':code,action_target_name:'反应温度',action_direction:'increase'},magnitude:{suggested_range_min:100,suggested_range_max:104,unit:'℃'},constraints_and_risks:{constraint_notes:[o.text||'建议区间为[100,104]℃'],risk_notes:[o.risk||'定性机理保持'],risk_level:'medium'},evidence:{rules:[],experiences:[],cases:[],model_reasoning_summary:o.reason||'建议上调至100~104℃'}}};
      const input={schema_version:'v2',recommendations:[rec],result_summary:'synthetic'};
      const frozen=JSON.stringify(input);
      if(o.auditFailure)db.exec(`CREATE TRIGGER def6_fail_audit BEFORE INSERT ON audit_logs WHEN NEW.action_code='NARRATIVE_COORDINATE_REVIEW' BEGIN SELECT RAISE(ABORT,'DEF6_AUDIT_FAILURE'); END`);
      const out=processOutboundCompletion({taskId:id,contentToParse:frozen,contextPackage:{value:98},c5AllowedEvidenceFieldCodes:[code],c5EvidenceRefs:[],c5ContextHash:null,requestId:code,operatorName:'DEF6'});
      if(o.auditFailure){db.exec('DROP TRIGGER def6_fail_audit');return {out,id};}
      assert(out.ok,JSON.stringify(out));assert.strictEqual(JSON.stringify(input),frozen);
      return {out,r:out.recommendations[0],id,code};
    }
    // W4-1: legacy affine mappings do not attest a post-inverse unit. The
    // structured inverse survives, but an explicit narrative unit is unproven.
    const pending='[待本地证据复核]';
    const unitBound={strategy:'P1_DEVIATION',params:{target_value:25,target_unit:'℃'},echoSent:'76'};
    function assertUnbound(r,lo,hi) {
      assert.strictEqual(r.unit,null);
      assert.deepStrictEqual([r.suggested_range_min,r.suggested_range_max],[lo,hi]);
      assert.strictEqual(r.constraint_notes,'建议区间为['+pending+','+pending+']℃');
      assert(r.model_reasoning_summary.endsWith('建议上调至'+pending+'~'+pending+'℃'));
    }
    test('G01_SCOPED_RANGE',()=>{
      assertUnbound(run().r,45,47);
      const {r}=run(unitBound);
      assert.strictEqual(r.unit,'℃');
      assert.deepStrictEqual([r.suggested_range_min,r.suggested_range_max],[50,51]);
      assert(r.constraint_notes.includes('[50,51]℃'));
      assert(r.model_reasoning_summary.includes('50~51℃'));
    });
    test('G02_DERIVED_PENDING',()=>{const {r,out}=run({risk:'步长0.0098~0.0298℃，占量程5.9%~18.1%，低于20%量程安全限'});assert(!r.risk_notes.includes('0.0098'));assert(r.risk_notes.includes('[待本地证据复核]'));assert(out.restoredJson.output_policy.fabricated_value_flags.some(f=>f.path.includes('risk_notes')));});
    test('G03_NO_CURRENT_ENDPOINT_GUESS',()=>{const {r}=run({text:'当前值100℃，建议区间为[100,104]℃'});assert(!r.constraint_notes.includes('当前值45'));assert(r.constraint_notes.includes('当前值[待本地证据复核]'));});
    test('G04_FOREIGN_ECHO_CANNOT_CORRUPT_RANGE',()=>{
      assertUnbound(run({foreign:true}).r,45,47);
      const {r}=run({...unitBound,foreign:true});
      assert(r.constraint_notes.includes('[50,51]℃'));assert(!r.constraint_notes.includes('999'));
    });
    test('G05_UNIT_MISMATCH_PENDING',()=>{const {r}=run({text:'建议区间为[100,104]%'});assert(!r.constraint_notes.includes('[45,47]%'));assert(!r.constraint_notes.includes('[100,104]%'));});
    test('G06_WRONG_FIELD_PENDING',()=>{const {r}=run({text:'其他字段建议区间为[100,104]℃'});assert(!r.constraint_notes.includes('[45,47]'));assert(r.constraint_notes.includes('[待本地证据复核]'));});
    test('G07_NEGATIVE_SLOPE_ORDER',()=>{assertUnbound(run({params:{a:-2,b:200,epsilon:0}}).r,48,50);});
    test('G08_LABEL_ONLY_NO_INVERSE',()=>{const {r}=run({cls:'B'});if(r){assert.strictEqual(r.suggested_range_min,100);assert(!r.constraint_notes.includes('[45,47]'));assert(r.constraint_notes.includes('[待本地证据复核]'));}});
    test('G09_C_NOT_REVIVED',()=>{const {r}=run({cls:'C'});if(r){assert.strictEqual(r.suggested_range_min,null);assert.strictEqual(r.suggested_range_max,null);assert(!r.constraint_notes.includes('[45,47]'));}});
    test('G10_MISSING_MAPPING_NOT_REVIVED',()=>{const {out}=run({noMapping:true});assert.strictEqual(out.recommendations.length,0);});
    test('G11_HARD_VIOLATION_NOT_REVIVED',()=>{const {out}=run({outside:true});assert.strictEqual(out.recommendations.length,0);});
    test('G12_CURRENT_ECHO_SCOPED',()=>{
      const {r}=run({risk:'反应温度当前98℃，需观察结焦风险'});
      assert.strictEqual(r.risk_notes,'反应温度当前'+pending+'℃，需观察结焦风险');
      const verified=run({...unitBound,risk:'反应温度当前76℃，需观察结焦风险'}).r;
      assert.strictEqual(verified.risk_notes,'反应温度当前44℃，需观察结焦风险');
    });
    test('G13_IDENTIFIERS_INTACT',()=>{const {r}=run({risk:'ROT2、RULE_20、Node_A104 与定性机理保持'});assert.strictEqual(r.risk_notes,'ROT2、RULE_20、Node_A104 与定性机理保持');});
    test('G14_PASS_VALUES_LOCAL',()=>{const {r}=run({strategy:'P3_PASS',echoSent:'44',echoOriginal:'44'});assert.strictEqual(r.suggested_range_min,100);assert(r.constraint_notes.includes('[100,104]'));});
    test('G15_AMBIGUOUS_CLAIM_PENDING',()=>{
      const text='建议区间为[100,104]℃；步长100℃，安全下限100℃';
      const tail='；步长'+pending+'℃，安全下限'+pending+'℃';
      assert.strictEqual(run({text}).r.constraint_notes,'建议区间为['+pending+','+pending+']℃'+tail);
      assert.strictEqual(run({...unitBound,text}).r.constraint_notes,'建议区间为[50,51]℃'+tail);
    });
    test('G16_NO_FACT_LAYER_WRITE',()=>{const {id,out,code}=run();assert.strictEqual(out.restoredJson.output_policy.fact_layer_write_allowed,false);assert.strictEqual(db.prepare('SELECT actual_value FROM task_process_metric_values WHERE task_id=? AND field_code=?').get(id,code).actual_value,44);});
    // Both real entry points must continue sharing this processor.
    test('G17_ONLINE_OFFLINE_SAME_PROCESSOR',()=>{for(const file of ['src/services/external-model-call-service.ts','src/main/ipc/task.ts']){const content=fs.readFileSync(path.join(root,file),'utf8');assert(content.includes('processOutboundCompletion'),file);}});
    test('G18_CLAMP_GATE_NOT_REVIVED',()=>{const {out}=run({clamp:true});assert.strictEqual(out.recommendations.length,0,'既有物理截断硬门不应被说明整理复活');});
    test('G19_AMBIGUOUS_ORIGINAL_ECHO_PENDING',()=>{const {r}=run({ambiguous:true,risk:'当前98℃'});assert(r.risk_notes.includes('[待本地证据复核]'));assert(!r.risk_notes.includes('当前44'));assert(!r.risk_notes.includes('当前49'));});
    test('G20_REVIEW_FLAGS_APPENDED_AUDIT',()=>{const {id}=run({risk:'步长0.0098℃'});const row=db.prepare("SELECT detail_json FROM audit_logs WHERE action_code='NARRATIVE_COORDINATE_REVIEW' AND action_target_id=? ORDER BY id DESC LIMIT 1").get(id);assert(row,'缺少仅追加的说明复核审计');const data=JSON.parse(row.detail_json);assert(data.flags.some(f=>f.path.includes('risk_notes')&&f.value==='0.0098'));assert.strictEqual(data.fact_layer_write_allowed,false);});
    test('G21_REVIEW_AUDIT_FAILURE_CLOSED',()=>{const {out}=run({auditFailure:true,risk:'步长0.0098℃'});assert.strictEqual(out.ok,false);assert.strictEqual(out.reasonCode,'NARRATIVE_COORDINATE_REVIEW_FAILED');});
  }catch(e){failures++;console.error('FIXTURE_ERROR '+e.stack);}
  finally{if(db)db.close();console.log(`DEF6_GUARDS count=${count} failed=${failures}`);app.exit(failures?1:0);}
});
