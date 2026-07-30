import { randomUUID } from 'crypto';
import { getDatabase } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';

/** K2：模型资格与注册表生命周期分离。此服务绝不自动修改 ml_model_registry.status。 */
export type QualificationStatus = 'DEVELOPMENT' | 'VALIDATED' | 'QUALIFIED';
export type ValidationType = 'TIME_HOLDOUT' | 'BATCH_HOLDOUT' | 'OOD' | 'ENGINEERING_TOLERANCE' | 'SHADOW';

export interface QualificationGate {
  passed: boolean;
  /** 可复核的快照/文件/批次集合标识；空值不能算作通过。 */
  evidence_reference: string;
  metrics?: Record<string, unknown>;
}

export interface DataReadinessCriteria {
  min_independent_batches: number;
  min_time_span_days: number;
  min_raw_material_domains: number;
  min_operating_domains: number;
  /** 每个目标标签至少需要多少个已核验实测值。 */
  min_verified_labels_per_target: number;
  /** 工程误差与 OOD 阈值必须先声明，不能在评价后补写。 */
  engineering_tolerance_by_target: Record<string, number>;
  max_ood_rate: number;
}

export interface DataReadinessEvidence {
  /** 明确声明为真实、独立生产批次；测试夹具或模拟数据必须为 false。 */
  real_independent_production_data: boolean;
  independent_batch_count: number;
  time_span_days: number;
  raw_material_domain_count: number;
  operating_domain_count: number;
  verified_labels_by_target: Record<string, number>;
  observed_ood_rate: number;
}

export interface QualificationAssessmentInput {
  actor_name: string;
  /** 数据来源可追溯：训练快照、导入回执和字段血缘均已核验。 */
  data_gate: QualificationGate;
  time_holdout: QualificationGate;
  batch_holdout: QualificationGate;
  ood: QualificationGate;
  engineering_tolerance: QualificationGate;
  shadow: QualificationGate;
  readiness_criteria: DataReadinessCriteria;
  readiness_evidence: DataReadinessEvidence;
  training_batch_count?: number;
  validation_batch_count?: number;
  training_time_start?: string;
  training_time_end?: string;
  validation_time_start?: string;
  validation_time_end?: string;
  raw_material_domain?: Record<string, unknown>;
  operating_domain?: Record<string, unknown>;
}

export interface QualificationAssessment {
  id: string;
  model_registry_id: number;
  qualification_status: QualificationStatus;
  engineering_complete: boolean;
  evidence_complete: boolean;
  missing_evidence: string[];
  gate_results: Record<string, boolean>;
}

function positiveId(value: unknown): number {
  const raw = String(value).trim();
  if (!/^[1-9]\d*$/.test(raw)) throw new Error('modelId 必须是正整数');
  const id = parseInt(raw, 10);
  if (!Number.isSafeInteger(id)) throw new Error('modelId 必须是安全整数');
  return id;
}

function checkedGate(name: string, gate: QualificationGate): { passed: boolean; metrics: Record<string, unknown> } {
  if (!gate || typeof gate !== 'object') throw new Error(`${name} 门缺失`);
  const reference = typeof gate.evidence_reference === 'string' ? gate.evidence_reference.trim() : '';
  // “passed=true 但没有证据索引”是伪通过，必须 fail-closed。
  return { passed: gate.passed === true && reference.length > 0, metrics: { ...(gate.metrics || {}), evidence_reference: reference } };
}

function readinessFailures(criteria: DataReadinessCriteria, evidence: DataReadinessEvidence): string[] {
  if (!criteria || !evidence) throw new Error('Data Readiness 规则或证据缺失');
  const failures: string[] = [];
  const atLeast = (actual: unknown, required: unknown, label: string): boolean => {
    if (typeof required !== 'number' || !Number.isFinite(required) || required <= 0) {
      failures.push(`未预先配置${label}门槛`); return false;
    }
    if (typeof actual !== 'number' || !Number.isFinite(actual) || actual < required) {
      failures.push(`${label}不足`); return false;
    }
    return true;
  };
  if (evidence.real_independent_production_data !== true) failures.push('缺少真实独立生产批次声明');
  atLeast(evidence.independent_batch_count, criteria.min_independent_batches, '独立批次数');
  atLeast(evidence.time_span_days, criteria.min_time_span_days, '时间跨度');
  atLeast(evidence.raw_material_domain_count, criteria.min_raw_material_domains, '原料域覆盖');
  atLeast(evidence.operating_domain_count, criteria.min_operating_domains, '工况域覆盖');
  const labels = evidence.verified_labels_by_target;
  if (!labels || typeof labels !== 'object' || Array.isArray(labels)) throw new Error('verified_labels_by_target 必须是对象');
  const tolerances = criteria.engineering_tolerance_by_target;
  if (!tolerances || typeof tolerances !== 'object' || Array.isArray(tolerances) || Object.keys(tolerances).length === 0) {
    failures.push('未预先配置目标工程误差阈值');
  } else {
    const minLabels = criteria.min_verified_labels_per_target;
    for (const [target, tolerance] of Object.entries(tolerances)) {
      if (typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance <= 0) failures.push(`目标标签 ${target} 工程误差阈值无效`);
      if (typeof minLabels !== 'number' || !Number.isFinite(minLabels) || minLabels <= 0) failures.push('未预先配置目标标签核验数量门槛');
      else if (typeof labels[target] !== 'number' || !Number.isFinite(labels[target]) || labels[target] < minLabels) failures.push(`目标标签 ${target} 已核验样本不足`);
    }
  }
  const maxOod = criteria.max_ood_rate;
  if (typeof maxOod !== 'number' || !Number.isFinite(maxOod) || maxOod < 0 || maxOod > 1) failures.push('未预先配置有效 OOD 阈值');
  else if (typeof evidence.observed_ood_rate !== 'number' || !Number.isFinite(evidence.observed_ood_rate) || evidence.observed_ood_rate > maxOod) failures.push('OOD 覆盖率未达到预声明阈值');
  return failures;
}

/**
 * K2 的双账资格判定：六门只证明工程验证完成；真实生产数据就绪才可证明证据完成。
 * 资格记录是不可替代的正式门事实，注册表 status 由 K3 的人工晋级流程负责。
 */
export class ModelQualificationService {
  assess(modelIdRaw: unknown, input: QualificationAssessmentInput): QualificationAssessment {
    const modelId = positiveId(modelIdRaw);
    const db = getDatabase();
    if (!db.prepare('SELECT 1 FROM ml_model_registry WHERE id=?').get(modelId)) throw new Error('模型注册记录不存在');
    const lineage = db.prepare(`SELECT run.lineage_status,run.lineage_invalidation_reason
      FROM ml_model_registry registry
      INNER JOIN model_training_runs run ON run.id=registry.training_run_evidence_id
      WHERE registry.id=?`).get(modelId) as {
        lineage_status?: string;
        lineage_invalidation_reason?: string | null;
      } | undefined;
    if (!lineage || (lineage.lineage_status && lineage.lineage_status !== 'active')) {
      throw new Error(
        `模型训练证据已失效，禁止生成新资格`
        + `${lineage?.lineage_invalidation_reason ? `：${lineage.lineage_invalidation_reason}` : ''}`,
      );
    }
    const actor = typeof input.actor_name === 'string' ? input.actor_name.trim() : '';
    if (!actor) throw new Error('actor_name 不能为空');

    const gates: Array<[ValidationType | 'DATA', QualificationGate]> = [
      ['DATA', input.data_gate], ['TIME_HOLDOUT', input.time_holdout], ['BATCH_HOLDOUT', input.batch_holdout],
      ['OOD', input.ood], ['ENGINEERING_TOLERANCE', input.engineering_tolerance], ['SHADOW', input.shadow],
    ];
    const checked = gates.map(([name, gate]) => ({ name, ...checkedGate(name, gate) }));
    const engineeringComplete = checked.every(gate => gate.passed);
    const missing = checked.filter(gate => !gate.passed).map(gate => `${gate.name} 门未通过或缺少证据索引`);
    const readinessMissing = readinessFailures(input.readiness_criteria, input.readiness_evidence);
    missing.push(...readinessMissing);
    const evidenceComplete = engineeringComplete && readinessMissing.length === 0;
    const qualificationStatus: QualificationStatus = engineeringComplete
      ? (evidenceComplete ? 'QUALIFIED' : 'VALIDATED') : 'DEVELOPMENT';
    const id = randomUUID(); const now = new Date().toISOString();
    const validationMetrics = Object.fromEntries(checked.map(gate => [gate.name, { ...gate.metrics, passed: gate.passed }]));
    const tx = db.transaction(() => {
      for (const gate of checked) {
        if (gate.name === 'DATA') continue;
        db.prepare(`INSERT INTO model_validation_runs (id,model_registry_id,validation_type,dataset_snapshot_id,metrics_json,pass,executed_at,executed_by)
          VALUES (?,?,?,?,?,?,?,?)`).run(randomUUID(), modelId, gate.name, gate.metrics.evidence_reference, JSON.stringify(gate.metrics), gate.passed ? 1 : 0, now, actor);
      }
      db.prepare(`INSERT INTO model_qualifications
        (id,model_registry_id,qualification_status,engineering_complete,evidence_complete,training_batch_count,validation_batch_count,
         training_time_start,training_time_end,validation_time_start,validation_time_end,raw_material_domain_json,operating_domain_json,
         engineering_tolerance_json,validation_metrics_json,ood_metrics_json,shadow_metrics_json,qualified_by,qualified_at,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        id, modelId, qualificationStatus, engineeringComplete ? 1 : 0, evidenceComplete ? 1 : 0,
        input.training_batch_count ?? null, input.validation_batch_count ?? null, input.training_time_start ?? null, input.training_time_end ?? null,
        input.validation_time_start ?? null, input.validation_time_end ?? null, JSON.stringify(input.raw_material_domain || {}), JSON.stringify(input.operating_domain || {}),
        JSON.stringify(input.readiness_criteria.engineering_tolerance_by_target || {}), JSON.stringify(validationMetrics),
        JSON.stringify(checked.find(gate => gate.name === 'OOD')?.metrics || {}), JSON.stringify(checked.find(gate => gate.name === 'SHADOW')?.metrics || {}),
        qualificationStatus === 'QUALIFIED' ? actor : null, qualificationStatus === 'QUALIFIED' ? now : null, now, now,
      );
    });
    tx();
    auditRepository.writeAuditLog({ action_code: 'MODEL_QUALIFICATION_ASSESSED', action_target_type: 'model_qualifications', action_target_uuid: id, operator_name: actor,
      detail_json: JSON.stringify({ model_registry_id: modelId, qualification_status: qualificationStatus, engineering_complete: engineeringComplete, evidence_complete: evidenceComplete, missing_evidence: missing }) });
    return { id, model_registry_id: modelId, qualification_status: qualificationStatus, engineering_complete: engineeringComplete, evidence_complete: evidenceComplete,
      missing_evidence: missing, gate_results: Object.fromEntries(checked.map(gate => [gate.name, gate.passed])) };
  }

  latest(modelIdRaw: unknown): QualificationAssessment | null {
    const modelId = positiveId(modelIdRaw); const db = getDatabase();
    const row = db.prepare('SELECT * FROM model_qualifications WHERE model_registry_id=? ORDER BY updated_at DESC, rowid DESC LIMIT 1').get(modelId) as Record<string, unknown> | undefined;
    if (!row) return null;
    const metrics = typeof row.validation_metrics_json === 'string' ? JSON.parse(row.validation_metrics_json) as Record<string, unknown> : {};
    return { id: String(row.id), model_registry_id: modelId, qualification_status: row.qualification_status as QualificationStatus,
      engineering_complete: row.engineering_complete === 1, evidence_complete: row.evidence_complete === 1,
      missing_evidence: [], gate_results: Object.fromEntries(Object.entries(metrics).map(([key, value]) => [key, !!(value && typeof value === 'object' && (value as Record<string, unknown>).passed)])) };
  }
}

export const modelQualificationService = new ModelQualificationService();
