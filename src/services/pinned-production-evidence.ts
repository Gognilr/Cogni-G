import type Database from 'better-sqlite3';
import { productionEvidenceSnapshotSha256, type ProductionEvidenceSnapshotContentV2 } from '../shared/contracts/production-evidence-snapshot-v2';
import { contentSha256 } from '../shared/contracts/canonical-hash';
import { computeConstraintSetContent } from './artifact-version-service';

// Reader for decision, audit and export: content is immutable; eligibility is NOT.
export function readPinnedProductionEvidence(db: Database.Database, taskId: number, id: string, sha: string) {
  const row = db.prepare(`SELECT evidence_json,snapshot_sha256,snapshot_status,evidence_status,invalidation_reason,
      invalidated_at, recommendation_id FROM production_evidence_snapshots
    WHERE task_id=? AND id=? AND snapshot_contract_version=2`).get(taskId,id) as {
      evidence_json: string; snapshot_sha256: string; snapshot_status: string; evidence_status: string;
      invalidation_reason: string|null; invalidated_at: string|null; recommendation_id: number|null;
    }|undefined;
  if (!row) throw new Error('EVIDENCE_PIN_NOT_FOUND');
  if (row.snapshot_sha256 !== sha) throw new Error('EVIDENCE_PIN_HASH_MISMATCH');
  const content = JSON.parse(row.evidence_json) as ProductionEvidenceSnapshotContentV2;
  if (content.task_id !== taskId || productionEvidenceSnapshotSha256(content) !== sha) throw new Error('EVIDENCE_PIN_CONTENT_MISMATCH');
  const gate = content.consumer_refs.evidence_gate as Record<string,unknown>|undefined;
  return { id, sha, frozen: content, frozen_gate: gate ?? null, frozen_status: row.evidence_status,
    current_status: row.snapshot_status, invalidation_reason: row.invalidation_reason, invalidated_at: row.invalidated_at };
}

export function productionActionAdmission(db: Database.Database, taskId: number, recommendationId: number, executionValue: number|null) {
  const task = db.prepare('SELECT production_batch_id,process_code FROM analysis_tasks WHERE id=?').get(taskId) as { production_batch_id: string|null; process_code:string }|undefined;
  if (!task?.production_batch_id) return null; // 文件/普通任务保持原有人工审核路径，不冒充生产证据。
  const heads = db.prepare(`SELECT id,snapshot_sha256 FROM production_evidence_snapshots WHERE snapshot_contract_version=2
    AND task_id=? AND process_code=? AND batch_id=? AND recommendation_id IS NULL AND superseded_by_snapshot_id IS NULL`)
    .all(taskId,task.process_code,task.production_batch_id) as { id:string;snapshot_sha256:string }[];
  if (heads.length !== 1) throw new Error('PRODUCTION_BATCH_EVIDENCE_REQUIRED');
  const pin = readPinnedProductionEvidence(db,taskId,heads[0].id,heads[0].snapshot_sha256);
  if (pin.current_status !== 'VALID' || !['QUALIFIED','CONDITIONAL','EXPERIMENTAL'].includes(pin.frozen_status)
      || pin.frozen_gate?.scope !== 'BATCH_INPUT') throw new Error('PRODUCTION_BATCH_EVIDENCE_NOT_ELIGIBLE');
  // 核对当时钉住的约束定义，不注册新工件、不刷新旧快照。仅生命周期仍为 VALID
  // 不能证明覆盖了本次决策：旧库的失效触发器不含表达式、机理和字段安全界限。
  const constraints = pin.frozen.anchors?.constraints;
  if (!constraints || pin.frozen.process_code !== task.process_code
      || constraints.sha256 !== contentSha256(computeConstraintSetContent(db, task.process_code))) {
    throw new Error('PRODUCTION_BATCH_EVIDENCE_NOT_ELIGIBLE');
  }
  const target = db.prepare(`SELECT r.action_target_code,r.unit,r.suggested_range_min,r.suggested_range_max,
      r.block_reason,r.physics_check_passed,r.verification_verdict,d.variable_role,d.is_manipulable,d.unit AS field_unit,d.max_step_change
    FROM recommendations r LEFT JOIN field_dictionary d ON d.field_code=r.action_target_code AND d.process_code=?
    WHERE r.id=? AND r.task_id=?`).get(task.process_code,recommendationId,taskId) as {
      action_target_code:string;unit:string|null;suggested_range_min:number|null;suggested_range_max:number|null;
      block_reason:string|null;physics_check_passed:number|null;verification_verdict:string|null;
      variable_role:string|null;is_manipulable:number|null;field_unit:string|null;max_step_change:number|null;
    }|undefined;
  if (!target || !isActionableRole(target.variable_role,target.is_manipulable)) throw new Error('TARGET_NOT_MV');
  if (target.block_reason?.trim() || target.physics_check_passed===0 || target.verification_verdict==='contradicted') throw new Error('RECOMMENDATION_RULE_BLOCKED');
  const observations = pin.frozen.facts.filter(f=>f.field_code===target.action_target_code);
  const known = observations.filter(f=>typeof f.value==='number' && Number.isFinite(f.value));
  if (known.length!==1 || observations.length!==1) throw new Error('MV_BASELINE_NOT_UNIQUE');
  const unit = (s:string|null) => s?.trim() || null;
  if (unit(known[0].unit)!==unit(target.field_unit) || unit(target.unit)!==unit(target.field_unit)) throw new Error('MV_UNIT_NOT_PROVEN');
  const values = [target.suggested_range_min,target.suggested_range_max,executionValue].filter((v): v is number=>v!==null);
  const bounds = db.prepare('SELECT min_value,max_value,unit FROM industrial_limits WHERE enabled=1 AND param_code=?').get(target.action_target_code) as
    {min_value:number|null;max_value:number|null;unit:string|null}|undefined;
  if (bounds && unit(bounds.unit)!==unit(target.field_unit)) throw new Error('MV_LIMIT_UNIT_MISMATCH');
  if (values.some(v=>!Number.isFinite(v) || (bounds?.min_value!=null && v<bounds.min_value) || (bounds?.max_value!=null && v>bounds.max_value)
    || (target.max_step_change!=null && target.max_step_change>=0 && Math.abs(v-Number(known[0].value))>target.max_step_change))) throw new Error('MV_LIMIT_EXCEEDED');
  return { scope:'RECOMMENDATION', recommendation_id:recommendationId, field_code:target.action_target_code,
    snapshot_id:pin.id, snapshot_sha256:pin.sha, status:'MV_ACTIONABLE' };
}
export function isActionableRole(role:string|null|undefined, flag:number|null|undefined):boolean {
  return role==='MV' || ((!role || role==='UNKNOWN') && flag===1);
}
