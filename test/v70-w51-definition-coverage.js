'use strict';
// Part of the existing C1/lock-D fixture. No renderer, external service, or real profile.
const assert = require('node:assert/strict');
const { constraintCompilerService: compiler } = require('../dist/services/constraint-compiler-service');
const { expressionRuleService: expressions } = require('../dist/services/expression-rule-service');
const { mechanismCorrelationService: mechanisms } = require('../dist/services/mechanism-correlation-service');
const { graphRepository: graph } = require('../dist/repositories/graph-repository');
const { productionActionAdmission: admit, readPinnedProductionEvidence: read } = require('../dist/services/pinned-production-evidence');
const { recommendationDecisionWorkflowService: workflow } = require('../dist/services/recommendation-decision-workflow-service');
const { computeConstraintSetContent } = require('../dist/services/artifact-version-service');
const { EVIDENCE_DEFINITION_DELTA_REVERSE_SQL } = require('../dist/main/migrations/evidence-definition-delta');
const { contentSha256 } = require('../dist/shared/contracts/canonical-hash');

module.exports = ({ db, gate, processCode, otherProcessCode, fieldCode, taskId, actor, first,
  baseInput, refreshed, mkRec, scenario }) => scenario(() => {
  db.prepare('INSERT INTO process_defs(process_code,process_name) VALUES (?,?),(?,?)')
    .run(processCode, processCode, otherProcessCode, otherProcessCode);
  const field = { field_code:fieldCode, field_name:'C1 Flow', process_code:processCode };
  graph.upsertField({ ...field, variable_role:'MV', is_manipulable:1, safe_range_min:0,
    safe_range_max:99, constraint_type:'soft' });
  const rec = mkRec(fieldCode);
  db.prepare('UPDATE recommendations SET suggested_range_min=42,suggested_range_max=43 WHERE id=?').run(rec);
  const input = baseInput({ artifact_uids:refreshed(), supersedes_snapshot_id:first.id });
  const head = gate.createV2(input);
  assert.equal(head.status, 'VALID');
  const pin = () => read(db, taskId, head.id, head.snapshot_sha256);
  const frozen = pin().frozen;
  const live = pc => contentSha256(computeConstraintSetContent(db, pc));
  const compiled = () => compiler.compileForProcess(processCode, {taskId}, db).content_sha256;
  const ok = () => assert.equal(admit(db, taskId, rec, 43).snapshot_id, head.id);
  const baseline = compiled(), anchor = frozen.anchors.constraints.sha256, other = live(otherProcessCode);
  const changes = () => db.prepare('SELECT total_changes() AS n').get().n;
  const expr = {t:'bin', op:'<=', l:{t:'field', code:fieldCode}, r:{t:'const', v:36}};
  const rule = {name:'w51 synthetic', process_code:processCode, expr, severity:'hard', enabled:true};
  const mech = {...rule, criterion_type:'boolean'};
  const retired = (snapshot = head, original = frozen) => {
    const row = read(db, taskId, snapshot.id, snapshot.snapshot_sha256);
    assert.equal(row.current_status, 'STALE');
    assert.deepEqual(row.frozen, original);
    const log = db.prepare(`SELECT a.status,i.trigger,i.impact_sha256,i.impact_json,i.root_uid
      FROM artifact_versions a JOIN artifact_invalidations i ON i.invalidation_id=a.invalidation_id
      WHERE a.artifact_uid=?`).get(snapshot.artifact_uid);
    assert.equal(log.status, 'STALE');
    assert.equal(log.trigger, 'CONFIG_CHANGED_V7');
    const impact = JSON.parse(log.impact_json);
    assert.equal(contentSha256(impact), log.impact_sha256);
    assert(impact.affected_uids.includes(snapshot.artifact_uid));
    assert.equal(db.prepare('SELECT kind FROM evidence_definition_epochs WHERE root_uid=?').get(log.root_uid).kind,
      'CONSTRAINT_SET');
  };
  ok();
  for (const [label, change] of [
    ['expression', () => expressions.save(rule)],
    ['mechanism', () => mechanisms.save(mech)],
    ['lower', () => graph.upsertField({...field, safe_range_min:45})],
    ['upper', () => graph.upsertField({...field, safe_range_max:35})],
    ['hard', () => graph.upsertField({...field, constraint_type:'hard'})],
  ]) scenario(() => {
    change();
    retired(); // 在写入事务内即失效，不能依赖事后读取才判断。
    assert.notEqual(compiled(), baseline, label + ': actual compiler changed');
    assert.notEqual(live(processCode), anchor, label + ': changed definition needs a new pin');
    assert.equal(live(otherProcessCode), other, label + ': no cross-process drift');
    const n = changes();
    assert.throws(() => admit(db, taskId, rec, 43), /PRODUCTION_BATCH_EVIDENCE_NOT_ELIGIBLE/, label);
    assert.equal(changes(), n, label + ': checking a pin must not write');
    for (const expert_decision_status of ['accepted', 'partially_accepted']) {
      assert.throws(() => workflow.decide({recommendation_id:rec, expert_decision_status}, actor),
        /PRODUCTION_BATCH_EVIDENCE_NOT_ELIGIBLE/, label);
    }
    assert.equal(db.prepare('SELECT expert_decision_status FROM recommendations WHERE id=?').get(rec).expert_decision_status, 'pending');
    const stale = gate.createV2(input);
    assert.equal(stale.status, 'REJECTED', label + ': do not reuse the old root');
    assert(stale.reasons.some(r => ['C1_ANCHOR_CONTENT_MISMATCH','C1_ANCHOR_NOT_ACTIVE'].includes(r.code)));
    assert.deepEqual(pin().frozen, frozen);
    const next = gate.createV2(baseInput({artifact_uids:refreshed(), supersedes_snapshot_id:head.id}));
    assert.equal(next.status, 'VALID', label + ': replacement must pin current definitions');
    assert.notEqual(next.snapshot_sha256, head.snapshot_sha256);
    assert.deepEqual(pin().frozen, frozen);
  });
  scenario(() => {
    const disabled = expressions.save({...rule, enabled:false});
    mechanisms.save({...mech, enabled:0});
    mechanisms.save({...mech, process_code:otherProcessCode});
    graph.upsertField({...field, safe_range_max:99});
    const scoped = graph.upsertField({...field, process_code:otherProcessCode, safe_range_min:0});
    assert.equal(scoped.field_code, otherProcessCode + '__' + fieldCode);
    assert.equal(pin().current_status, 'VALID', 'no transient shared owner on first insert');
    assert.equal(compiled(), baseline);
    assert.equal(live(processCode), anchor);
    ok();
    expressions.save({...rule, id:disabled.id});
    retired();
    assert.throws(() => admit(db, taskId, rec, 43), /PRODUCTION_BATCH_EVIDENCE_NOT_ELIGIBLE/);
  });
  scenario(() => {
    const global = mechanisms.save({...mech, process_code:null});
    retired();
    assert.notEqual(live(processCode), anchor);
    assert.notEqual(live(otherProcessCode), other);
    const before = live(processCode);
    mechanisms.save({...mech, process_code:null, id:global.id, severity:'soft'});
    assert.notEqual(live(processCode), before);
    assert.throws(() => admit(db, taskId, rec, 43), /PRODUCTION_BATCH_EVIDENCE_NOT_ELIGIBLE/);
  });
  scenario(() => {
    graph.upsertField({field_code:'w51_shared',field_name:'shared',safe_range_min:0,safe_range_max:12});
    retired();
    assert.notEqual(live(processCode), anchor);
    assert.notEqual(live(otherProcessCode), other);
    assert.throws(() => admit(db, taskId, rec, 43), /PRODUCTION_BATCH_EVIDENCE_NOT_ELIGIBLE/);
  });
  // 历史定义写入未被跟踪时，当前状态仍可能为 VALID；读侧必须独立拒绝。
  scenario(() => {
    db.exec(EVIDENCE_DEFINITION_DELTA_REVERSE_SQL);
    expressions.save(rule);
    assert.equal(pin().current_status, 'VALID');
    assert.notEqual(live(processCode), anchor);
    const n = changes();
    assert.throws(() => admit(db, taskId, rec, 43), /PRODUCTION_BATCH_EVIDENCE_NOT_ELIGIBLE/);
    assert.equal(changes(), n);
  });
  scenario(() => {
    const row = expressions.save(rule);
    expressions.delete(row.id);
    assert.equal(compiled(), baseline);
    retired();
    assert.notEqual(refreshed().constraints, input.artifact_uids.constraints, 'A→B→A cannot revive a retired root');
  });
  scenario(() => {
    const exp = expressions.save(rule);
    const relation = mechanisms.save({...mech, process_code:'\u3000' + processCode + '\t'});
    graph.upsertField({field_code:'w51_delete', field_name:'shared', safe_range_min:0});
    const next = gate.createV2(baseInput({artifact_uids:refreshed(), supersedes_snapshot_id:head.id}));
    assert.equal(next.status, 'VALID');
    const current = () => read(db, taskId, next.id, next.snapshot_sha256);
    const original = current().frozen;
    mechanisms.save({...mech, id:relation.id, process_code:relation.process_code, description:'metadata only'});
    assert.equal(current().current_status, 'VALID');
    for (const mutate of [
      () => expressions.delete(exp.id),
      () => mechanisms.delete(relation.id),
      () => mechanisms.save({...mech, id:relation.id, process_code:otherProcessCode}),
      () => mechanisms.save({...mech, id:relation.id, enabled:0}),
      () => graph.deleteField('w51_delete'),
    ]) scenario(() => { mutate(); retired(next, original); });
  });
  scenario(() => {
    db.exec(`CREATE TEMP TRIGGER abort_delta_audit BEFORE INSERT ON main.artifact_invalidations
      WHEN NEW.trigger='CONFIG_CHANGED_V7' BEGIN SELECT RAISE(ABORT,'W51_DELTA_NO_LOG'); END`);
    for (const write of [
      () => expressions.save(rule),
      () => mechanisms.save(mech),
      () => graph.upsertField({...field, safe_range_max:35}),
    ]) {
      assert.throws(write, /W51_DELTA_NO_LOG/);
      assert.equal(pin().current_status, 'VALID');
      assert.equal(live(processCode), anchor);
    }
  });
  ok();
  console.log('W51_DEFINITIONS_OK: 5 scoped writes, stale admission and frozen history, disabled/foreign, global, shared, deletes, ABA, atomic rollback');
});
