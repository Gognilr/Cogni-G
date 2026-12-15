'use strict';

// DEF-6 red receipt: real shared completion processor, isolated DB, no provider calls.
// Installed results are excerpts, not byte-for-byte raw HTTP responses. Only the
// V2 protocol wrapper is reconstructed; saved constraint/reasoning text is verbatim.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app } = require('electron');
const root = path.resolve(__dirname, '..');
const fixture = require('./fixtures/v68-def6-narrative-coordinates.json');
const receiptDir = process.env.DEF6_RECEIPT_DIR || require('./helpers/qa-scratch')('E:/CogniG-scratch/def6-20261011');
fs.mkdirSync(receiptDir, {recursive:true});
const receiptName = process.env.DEF6_RECEIPT_NAME || 'current';
const receipt = { phase:receiptName, actual_api_requests:0, controls:[], regressions:[], observations:[] };
let failed = 0;
function check(kind, name, run) {
  try { run(); receipt[kind].push({name,passed:true}); console.log('PASS '+name); }
  catch (error) { failed++; receipt[kind].push({name,passed:false,error:error.message}); console.error('FAIL '+name+': '+error.message); }
}
app.whenReady().then(() => {
  let database;
  try {
    const dbDir = fs.mkdtempSync(path.join(require('./helpers/qa-scratch')('E:/CogniG-scratch/'), 'def6-isolated-'));
    app.setPath('userData', dbDir);
    database = require(path.join(root,'dist/main/database'));
    database.initDatabase(path.join(dbDir,'def6.db'));
    receipt.isolated_db = path.join(dbDir,'def6.db');
    const db = database.getDatabase();
    const { auditRepository } = require(path.join(root,'dist/repositories/audit-repository'));
    const { processOutboundCompletion } = require(path.join(root,'dist/services/outbound/outbound-completion-processor'));
    global.fetch = () => { receipt.actual_api_requests++; throw new Error('DEF6_NETWORK_FORBIDDEN'); };
    check('controls','SOURCE_RECEIPT_SHA256', () => assert.strictEqual(crypto.createHash('sha256').update(fs.readFileSync(path.join(root,fixture.source))).digest('hex'),fixture.source_sha256));
    db.prepare("INSERT INTO process_defs (process_code,process_name,is_builtin) VALUES ('def6_fixture','DEF6 synthetic fixture',1)").run();
    for (const c of fixture.cases) {
      const r = c.recommendation;
      const taskId = Number(db.prepare(`INSERT INTO analysis_tasks
        (task_code,task_name,task_type,task_source,task_status,confidentiality_level,creator_name,process_code,target_summary)
        VALUES (?,?,'current_optimization','manual','draft','normal','DEF6 fixture','def6_fixture','Synthetic red regression')`)
        .run('def6_'+c.recommendation_id,'DEF6 '+c.recommendation_id).lastInsertRowid);
      const areaId=db.prepare(`INSERT INTO task_device_areas (task_id,area_code,area_name,area_index) VALUES (?,'DEF6A','DEF6区',0)`).run(taskId).lastInsertRowid;
      const stageId=db.prepare(`INSERT INTO task_process_stages (task_id,task_device_area_id,stage_code,stage_name,stage_index) VALUES (?,?,'DEF6S','DEF6段',0)`).run(taskId,areaId).lastInsertRowid;
      const unitId=db.prepare(`INSERT INTO task_process_units (task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index) VALUES (?,?,'DEF6U','DEF6单元','reactor',0)`).run(taskId,stageId).lastInsertRowid;
      db.prepare(`INSERT INTO task_process_metric_values (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,actual_value,unit,is_external_send)
        VALUES (?,?,?,?,?,?,?,1)`).run(taskId,stageId,unitId,r.action_target_code,r.action_target_name,(r.suggested_range_min+r.suggested_range_max)/2,r.unit);
      db.prepare(`INSERT INTO field_classification (field_code,field_category,classification,restore_whitelist,external_send_allowed,enabled)
        VALUES (?,'process_metric','A',1,1,1)`).run(r.action_target_code);
      auditRepository.createTaskFieldMapping({task_id:taskId, external_call_id:null,target_field_category:'process_metric',
        original_field_code:r.action_target_code,original_field_name:r.action_target_name,
        original_value:'',desensitized_value:'',strategy_type:c.strategy_type,strategy_params_json:JSON.stringify(c.params),correlation_group_id:null});
      const payload = { schema_version:'v2',request_id:'def6_'+c.recommendation_id,result_summary:'合成回归，不执行设备操作',recommendations:[{
        recommendation_code:'DEF6_'+c.recommendation_id,evidence_fields:[],evidence_missing:true,suggestion_five_part:{
          goal:{goal_type:'quality_target',goal_text:'合成回归'},
          action:{action_target_type:'process_parameter',action_target_code:r.action_target_code,action_target_name:r.action_target_name,action_direction:r.action_direction},
          magnitude:{suggested_range_min:c.sent[0],suggested_range_max:c.sent[1],unit:r.unit},
          constraints_and_risks:{constraint_notes:[r.constraint_notes],risk_notes:[r.risk_notes],risk_level:r.risk_level},
          evidence:{rules:[],experiences:[],cases:[],model_reasoning_summary:r.model_reasoning_summary}
        }}],predicted_results:[] };
      const content = JSON.stringify(payload);
      const output = processOutboundCompletion({taskId,contentToParse:content,contextPackage:{},c5AllowedEvidenceFieldCodes:[r.action_target_code],c5EvidenceRefs:[],c5ContextHash:null,requestId:payload.request_id,operatorName:'DEF6 synthetic regression'});
      // Fixture failures throw before any coordinate regression is counted.
      assert.strictEqual(output.ok,true,JSON.stringify(output));
      assert.strictEqual(output.empty,false);
      assert.strictEqual(output.recommendations.length,1,JSON.stringify(output.secondRuleResult));
      assert.strictEqual(output.secondRuleResult.determinate,true);
      const actual = output.recommendations[0];
      receipt.observations.push({source_task_id:c.task_id,source_recommendation_id:c.recommendation_id,isolated_task_id:taskId,
        suggested_range_min:actual.suggested_range_min,suggested_range_max:actual.suggested_range_max,
        constraint_notes:actual.constraint_notes,model_reasoning_summary:actual.model_reasoning_summary,
        second_rule_result:output.secondRuleResult});
      check('controls','STRUCTURED_LOCAL_'+r.id,() => {
        assert(Math.abs(actual.suggested_range_min-r.suggested_range_min)<0.00011);
        assert(Math.abs(actual.suggested_range_max-r.suggested_range_max)<0.00011);
      });
      check('controls','QUALITATIVE_TEXT_'+r.id,()=>assert.strictEqual(actual.risk_notes,r.risk_notes));
      check('controls','INPUT_UNCHANGED_'+r.id,()=>assert.strictEqual(JSON.stringify(payload),content));
      // Both historical P2 mappings lack a persisted inverse unit. #950's
      // explicit unit cannot be reattached; #955 has an unlabelled, uniquely
      // matched pair and remains the positive control for local association.
      function checkNarrative(key,slot) {
        const text=actual[key];
        assert.strictEqual(actual.unit,null);
        assert.strictEqual(output.restoredJson.output_policy.fact_layer_write_allowed,false);
        for (const endpoint of c.sent) assert(!text.includes(String(endpoint)),key);
        if (c.recommendation_id===950) {
          assert(text.includes(slot),key);
          for (const v of [actual.suggested_range_min,actual.suggested_range_max]) assert(!text.includes(String(v)),key);
          const flags=output.restoredJson.output_policy.fabricated_value_flags;
          for (const endpoint of c.sent) assert(flags.some(f=>f.path.includes(key)
            &&f.reason==='UNVERIFIED_NUMERIC_CLAIM'&&f.value===String(endpoint)),key);
        } else {
          assert.strictEqual(c.recommendation_id,955);
          assert(text.includes(String(actual.suggested_range_min)) && text.includes(String(actual.suggested_range_max)),key);
        }
      }
      check('regressions','DEF6_RANGE_LOCAL_TEXT_'+r.id,()=>
        checkNarrative('constraint_notes','建议区间为[[待本地证据复核],[待本地证据复核]]℃'));
      check('regressions','DEF6_REASONING_LOCAL_TEXT_'+r.id,()=>
        checkNarrative('model_reasoning_summary','建议上调至[待本地证据复核]~[待本地证据复核]℃'));
    }
    check('controls','ZERO_PROVIDER_REQUESTS',()=>assert.strictEqual(receipt.actual_api_requests,0));
  } catch (error) { failed++; receipt.fixture_error=error.stack; console.error('FIXTURE_ERROR '+error.stack); }
  finally {
    receipt.failed=failed;
    receipt.controls_passed=receipt.controls.filter(x=>x.passed).length;
    receipt.regressions_failed=receipt.regressions.filter(x=>!x.passed).length;
    fs.writeFileSync(path.join(receiptDir,receiptName+'.json'),JSON.stringify(receipt,null,2)+'\n');
    console.log(`DEF6 controls_passed=${receipt.controls_passed} regressions_failed=${receipt.regressions_failed} failed=${failed} api_requests=${receipt.actual_api_requests}`);
    if(database) database.getDatabase().close();
    app.exit(failed ? 1 : 0);
  }
});
