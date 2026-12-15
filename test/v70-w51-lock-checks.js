'use strict';
const assert = require('node:assert/strict');
const gateMod = require('../dist/services/production-evidence-gate-service');
const { readPinnedProductionEvidence: read, productionActionAdmission: admission } = require('../dist/services/pinned-production-evidence');
const { recommendationDecisionWorkflowService: workflow } = require('../dist/services/recommendation-decision-workflow-service');
const { contentSha256 } = require('../dist/shared/contracts/canonical-hash');
module.exports = ({db,gate,artifacts,baseInput,first,firstRow,processCode,otherProcessCode,fieldCode,actor,taskId,batchId}) => {
  const snapshot = () => read(db,taskId,first.id,first.snapshot_sha256);
  const old = snapshot(); assert.equal(old.frozen_gate.scope,'BATCH_INPUT');
  assert.equal(old.frozen_gate.mv.status,'NOT_APPLICABLE'); assert.equal(old.frozen_status,'CONDITIONAL');
  assert.equal(old.current_status,'VALID'); assert.throws(()=>read(db,taskId,first.id,'0'.repeat(64)),/HASH_MISMATCH/);
  assert.throws(()=>read(db,taskId+1,first.id,first.snapshot_sha256),/NOT_FOUND/);
  const scenario = fn => { db.exec('SAVEPOINT w51_case'); try {fn();} finally {db.exec('ROLLBACK TO w51_case; RELEASE w51_case');} };
  const mkRec = target=>Number(db.prepare(`INSERT INTO recommendations(task_id,recommendation_code,recommendation_type,goal_type,goal_text,
    action_target_type,action_target_code,action_target_name,action_direction,unit) VALUES (?,'synthetic-w51','parameter','quality','synthetic','process_metric',?,'synthetic','increase','kg/h')`).run(taskId,target).lastInsertRowid);
  const refreshed = ()=>{const a=artifacts.ensureCurrentAnchors(processCode,actor.name,db);
    return {graph:a.graph,field_semantics:a.semantics,units:a.units,constraints:a.constraints};};
  require('./v70-w51-definition-coverage')({db,gate,processCode,otherProcessCode,fieldCode,taskId,actor,first,
    baseInput,refreshed,mkRec,scenario});
  const expectStale = () => {
    const changed=snapshot(); assert.equal(changed.current_status,'STALE'); assert.equal(changed.frozen_status,old.frozen_status);
    assert.deepEqual(changed.frozen,old.frozen); assert.equal(changed.sha,old.sha);
    assert.equal(artifacts.get(first.artifact_uid,db).status,'STALE');
    const invalidation=db.prepare('SELECT * FROM artifact_invalidations WHERE invalidation_id=?').get(artifacts.get(first.artifact_uid,db).invalidation_id);
    assert.equal(invalidation.trigger,'CONFIG_CHANGED_V7'); const impact=JSON.parse(invalidation.impact_json);
    assert.equal(contentSha256(impact),invalidation.impact_sha256); assert(impact.affected_uids.includes(first.artifact_uid));
  };
  scenario(()=>{
    const rec=mkRec(fieldCode);
    const bad=gate.createV2(baseInput({recommendation_id:rec,consumer_refs:{target_field_code:'some-other-mv'}}));
    assert.equal(bad.status,'VALID'); const gateTrace=gate.get(bad.id).evidence.consumer_refs.evidence_gate;
    assert.equal(gateTrace.scope,'RECOMMENDATION'); assert.equal(gateTrace.status,'BLOCKED');
    assert(gateTrace.reasons.some(r=>r.code==='TARGET_NOT_MV')); assert.equal(gateTrace.mv.target_field_code,fieldCode);
    assert.throws(()=>workflow.decide({recommendation_id:rec,expert_decision_status:'accepted'},actor),/TARGET_NOT_MV/);
    assert.throws(()=>workflow.decide({recommendation_id:rec,expert_decision_status:'rejected'},actor),/驳回原因/);
    const rejected=workflow.decide({recommendation_id:rec,expert_decision_status:'rejected',rejection_tags_json:JSON.stringify(['目标不是可操纵变量'])},actor);assert.equal(rejected.recommendation.expert_decision_status,'rejected');
  });
  scenario(()=>{
    db.prepare("UPDATE field_dictionary SET variable_role='MV',is_manipulable=1 WHERE process_code=? AND field_code=?").run(processCode,fieldCode);
    expectStale(); const rec=mkRec(fieldCode); assert.throws(()=>admission(db,taskId,rec,null),/NOT_ELIGIBLE/);
    const changed=gate.createV2(baseInput({artifact_uids:refreshed(),supersedes_snapshot_id:first.id})); assert.equal(changed.status,'VALID');
    db.prepare("UPDATE recommendations SET block_reason='synthetic rule block' WHERE id=?").run(rec);
    assert.throws(()=>workflow.decide({recommendation_id:rec,expert_decision_status:'accepted'},actor),/RECOMMENDATION_RULE_BLOCKED/);
    db.prepare('UPDATE recommendations SET block_reason=NULL WHERE id=?').run(rec);
    const answer=workflow.decide({recommendation_id:rec,expert_decision_status:'accepted'},actor);
    assert.equal(answer.recommendation.expert_decision_status,'accepted');
    const receipt=JSON.parse(db.prepare("SELECT detail_json FROM audit_logs WHERE action_code='PRODUCTION_RECOMMENDATION_MV_CHECKED' AND action_target_id=?").get(rec).detail_json);
    assert.equal(receipt.snapshot_id,changed.id); assert.equal(receipt.snapshot_sha256,changed.snapshot_sha256);
  });
  scenario(()=>{
    // Old content-address contracts can be superseded on upgrade without rewriting a still-VALID historical row.
    const oldRoot=firstRow.constraint_artifact_uid;
    const substitute=artifacts.register({kind:'CONSTRAINT_SET',scopeKey:processCode,content:{test_only:true},createdBy:'synthetic'},db);
    artifacts.supersedeOlder('CONSTRAINT_SET',processCode,substitute,db);
    assert.equal(artifacts.get(oldRoot,db).status,'SUPERSEDED');assert.equal(snapshot().current_status,'VALID');
    db.prepare(`INSERT INTO constraint_rules(rule_code,rule_name,rule_type,target_scope_type,target_scope_code,trigger_expression)
      VALUES ('w51-old-pin','synthetic','constraint','metric',?,'x')`).run(fieldCode);
    expectStale(); assert.equal(artifacts.get(oldRoot,db).status,'SUPERSEDED','do not resurrect/retag superseded roots');
  });
  const sqlRule='INSERT INTO constraint_rules(rule_code,rule_name,rule_type,target_scope_type,target_scope_code,trigger_expression,hit_action) VALUES (?,?,?,?,?,?,?)';
  scenario(()=>{
    db.prepare("INSERT INTO field_dictionary(field_code,field_name,process_code) VALUES('w51-other-field','synthetic',?)").run(otherProcessCode);
    db.prepare(sqlRule).run('w51-other','S','constraint','metric','w51-other-field','x','warn');
    assert.equal(snapshot().current_status,'VALID');
    db.prepare(sqlRule).run('w51-global','S','constraint','global','*','x','warn');expectStale();
  });
  for (const [table,codeCol,nameCol,type] of [
    ['cp_graph_area_defs','area_code','area_name','area'],['cp_graph_stage_defs','stage_code','stage_name','stage'],
  ]) scenario(()=>{
    db.prepare(`INSERT INTO ${table}(${codeCol},${nameCol},process_code) VALUES ('w51-scope','synthetic',?)`).run(processCode);
    const head=gate.createV2(baseInput({artifact_uids:refreshed(),supersedes_snapshot_id:first.id}));assert.equal(head.status,'VALID');
    db.prepare(sqlRule).run('w51-bounded','S','constraint',type,'w51-scope','x','warn');
    assert.equal(read(db,taskId,head.id,head.snapshot_sha256).current_status,'STALE');
  });
  scenario(()=>{
    db.prepare("UPDATE field_dictionary SET unit=unit WHERE field_code=?").run(fieldCode);assert.equal(snapshot().current_status,'VALID');
    db.prepare("UPDATE field_dictionary SET unit='g/h' WHERE field_code=?").run(fieldCode);expectStale();
  });
  scenario(()=>{db.prepare("INSERT INTO cp_graph_nodes(node_id,process_code,display_name) VALUES ('w51-synthetic',?,'synthetic')").run(processCode);expectStale();});
  assert.equal(snapshot().current_status,'VALID','definition and invalidation rollback together');
  // Real fixture normally has non-null bounds; isolate nullable future/imported one-sided records in TEMP only.
  scenario(()=>{
    db.exec('CREATE TEMP TABLE industrial_limits(param_code TEXT PRIMARY KEY,param_name TEXT,min_value REAL,max_value REAL,unit TEXT,enabled INTEGER)');
    const limit=db.prepare('INSERT INTO temp.industrial_limits VALUES (?,?,?,?,?,1)');
    limit.run('w51-high','test',null,5,'u');limit.run('w51-low','test',-2,null,'u');
    const f=gateMod.collectAuthoritativeSnapshotFactsV2(db,baseInput()).value;
    const refs=gateMod.collectValidatedSnapshotReferencesV2(db,baseInput(),f).refs;
    const fact=(code,value,unit='u')=>({...f.facts[0],field_code:code,value,unit});
    for(const ordered of [[fact('w51-high',6),fact('no-limit',9)],[fact('no-limit',9),fact('w51-high',6)],
      [fact('w51-low',-3),fact('w51-high',1)],[fact('w51-high',1),fact('w51-low',-3)]]) {
      const out=gateMod.deriveSnapshotEvidenceV2(db,{...f,facts:ordered},refs);
      assert.equal(out.dims.safety,'EXCEEDED'); assert(out.verdict.reasons.some(r=>r.code==='SAFETY_EXCEEDED'));
    }
    const ok=gateMod.deriveSnapshotEvidenceV2(db,{...f,facts:[fact('w51-high',5),fact('w51-low',-2)]},refs);
    assert.equal(ok.dims.safety,'WITHIN');assert.notEqual(ok.verdict.status,'BLOCKED');
    const unknown=gateMod.deriveSnapshotEvidenceV2(db,{...f,facts:[fact('w51-high',100,'wrong-unit')]},refs);
    assert.equal(unknown.dims.safety,'NO_LIMIT_DEFINED');
  });
  scenario(()=>{
    // Real named lab write and real manual-note service populate provenance. Only synthetic measurements.
    db.exec(`CREATE TEMP TABLE prediction_observations(id,model_registry_id,task_id,batch_id,purpose,observed_at,created_at,
      actual_value,target_field_code,predicted_value REAL DEFAULT 0,predicted_lower,predicted_upper,actual_unit,actual_lineage_id,
      error_value,error_percent,data_origin TEXT DEFAULT 'IMPORTED',actual_capture_method TEXT DEFAULT 'UNKNOWN')`);
    const put=db.prepare('INSERT INTO temp.prediction_observations(id,model_registry_id,task_id,batch_id,purpose,observed_at,created_at,actual_value) VALUES(?,?,?,?,?,?,?,?)');
    const end='2026-08-03T02:00:00Z';const at='2026-08-02 01:00:00';
    for(const [id,m,t,b,p,ob,reg,x] of [
      ['late',7,taskId,batchId,'ANALYSIS',null,at,null],['shadow',7,taskId,batchId,'SHADOW',at,at,0],
      ['other-model',8,taskId,batchId,'ANALYSIS',at,at,0],['other-task',7,taskId+1,batchId,'ANALYSIS',at,at,0],
      ['other-batch',7,taskId,'other','ANALYSIS',at,at,0],['future',7,taskId,batchId,'ANALYSIS','2026-08-04',at,0],
      ['future-entry',7,taskId,batchId,'ANALYSIS',at,'2026-08-04',0],['missing',7,taskId,batchId,'ANALYSIS',at,at,null],
      ['before-prediction',7,taskId,batchId,'ANALYSIS','2026-08-01',at,0],['outside',7,taskId,batchId,'ANALYSIS','2026-01-01','2026-01-01',0],
      ['legacy',7,taskId,batchId,'ANALYSIS',at,at,0],['manual',7,taskId,batchId,'ANALYSIS',null,at,null],
      ['demo',7,taskId,batchId,'ANALYSIS',at,at,0],
    ]) put.run(id,m,t,b,p,ob,reg,x);
    db.prepare("UPDATE temp.prediction_observations SET actual_capture_method='TASK_MEASUREMENT' WHERE id NOT IN ('late','legacy','manual')").run();
    db.prepare("UPDATE temp.prediction_observations SET data_origin='TEST_MANUAL' WHERE id='manual'").run();
    db.prepare("UPDATE temp.prediction_observations SET data_origin='SYNTHETIC_DEMO' WHERE id='demo'").run();
    db.prepare("UPDATE temp.prediction_observations SET target_field_code=? WHERE id='late'").run(fieldCode);
    const ledger=require('../dist/services/prediction-observation-service').predictionObservationService;
    assert.equal(ledger.recordActual('manual',{actual_value:0,observed_at:at},'W51 reviewer').actual_capture_method,'MANUAL_NOTE');
    // Simulate an imported prediction with manual actual: imported origin alone is not a measurement.
    db.prepare("UPDATE temp.prediction_observations SET data_origin='IMPORTED' WHERE id='manual'").run();
    const lab=require('../dist/services/lab-report-service').labReportService;
    const wrote=lab.writeToTask(taskId,[{field_code:fieldCode,value:0}],'2026-08-02T18:00:00',{
      sourceSystem:'lab_report',sourceRecord:'w51-fiction.xlsx',sourceTimezone:'Asia/Shanghai',qualityCode:'good',unitsConfirmed:true,
    },'W51 synthetic lab');
    assert.equal(wrote.written,1);assert.deepEqual(wrote.ledger.filled,[fieldCode]);
    // A named operator without a linked source is not proof of capture.
    assert.equal(ledger.get('late').actual_capture_method,'UNKNOWN');
    const eligible=gateMod.listSnapshotPredictionObservations(db,7,taskId,batchId,Date.parse(end));
    assert.deepEqual(eligible,[],'no forged flag or unlocated source is eligible');
    // Missing v126 columns never silently become qualifying captures.
    db.exec('ALTER TABLE temp.prediction_observations DROP COLUMN actual_capture_method');
    assert.throws(()=>gateMod.listSnapshotPredictionObservations(db,7,taskId,batchId,Date.parse(end)),/PROVENANCE_SCHEMA_REQUIRED/);
  });
  scenario(()=>{
    const code='FAIL_TEST_ONLY_W51_JOURNAL';
    db.exec(`CREATE TEMP TRIGGER injected_w51_journal_failure BEFORE INSERT ON main.artifact_invalidations
      WHEN NEW.trigger='CONFIG_CHANGED_V7' BEGIN SELECT RAISE(ABORT,'FAIL_TEST_ONLY_W51_JOURNAL'); END`);
    assert.throws(()=>db.prepare("UPDATE field_dictionary SET unit='g/h' WHERE field_code=?").run(fieldCode),new RegExp(code));
    assert.equal(snapshot().current_status,'VALID');
    assert.equal(db.prepare('SELECT unit FROM field_dictionary WHERE field_code=?').get(fieldCode).unit,'kg/h');
  });
  // Simulate an existing v124 schema while preserving pre-existing opaque rows: no customer database.
  const path=require('node:path'),fs=require('node:fs'),os=require('node:os');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'w51-upgrade-')),file=path.join(dir,'copy.sqlite');
  let clone;
  try {
    db.prepare('VACUUM main INTO ?').run(file);
    clone=new (require('better-sqlite3'))(file);
    const m=require('../dist/main/db-migrations');
    // Reverse DDL only on this throwaway shape. Never relabel it an older product.
    clone.exec(m.V131_REVERSE_SQL);
    clone.exec(m.V130_REVERSE_SQL);
    clone.exec(m.V129_REVERSE_SQL);
    clone.exec(m.V128_REVERSE_SQL);
    clone.exec(m.V127_REVERSE_SQL);
    clone.exec(m.V126_REVERSE_SQL);
    clone.exec(m.V125_REVERSE_SQL);
    const before=clone.prepare('SELECT evidence_json,snapshot_sha256,snapshot_status FROM production_evidence_snapshots WHERE id=?').get(first.id);
    require('../dist/main/migrations/v125').migration.run(clone);
    require('../dist/main/migrations/v126').migration.run(clone);
    require('../dist/main/migrations/v127').migration.run(clone);
    require('../dist/main/migrations/v128').migration.run(clone);
    require('../dist/main/migrations/v129').migration.run(clone);
    require('../dist/main/migrations/v130').migration.run(clone);
    require('../dist/main/migrations/v131').migration.run(clone);
    m.finalizeMigrationBaseline(clone);
    assert.equal(clone.pragma('user_version',{simple:true}),m.LATEST_MIGRATION_VERSION);
    assert.deepEqual(clone.prepare('SELECT evidence_json,snapshot_sha256,snapshot_status FROM production_evidence_snapshots WHERE id=?').get(first.id),before);
    clone.prepare("UPDATE field_dictionary SET unit='g/h' WHERE field_code=?").run(fieldCode);
    assert.equal(clone.prepare('SELECT snapshot_status FROM production_evidence_snapshots WHERE id=?').get(first.id).snapshot_status,'STALE');
  } finally { if(clone) clone.close(); fs.rmSync(dir,{recursive:true,force:true}); }
  console.log('W5-1 lock D passed: production batch vs recommendation + expert action, permutations, config -> STALE and audit/rollback, frozen pin/hash');
};
