import { randomUUID } from 'crypto';
import { getDatabase } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';
import { GovernanceError, governanceService } from './governance-service';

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
  actor_user_id: number;
  actor_role: 'admin' | 'operator';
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
    const lineage = db.prepare(`SELECT run.lineage_status,run.lineage_invalidation_reason,run.created_by_user_id,
        run.status AS training_status,run.dataset_sha256,registry.process_code
      FROM ml_model_registry registry
      INNER JOIN model_training_runs run ON run.id=registry.training_run_evidence_id
      WHERE registry.id=?`).get(modelId) as {
        lineage_status?: string;
        lineage_invalidation_reason?: string | null;
        created_by_user_id?: number | null;
        training_status: string;
        dataset_sha256: string;
        process_code: string;
      } | undefined;
    if (!lineage || (lineage.lineage_status && lineage.lineage_status !== 'active')) {
      throw new Error(
        `模型训练证据已失效，禁止生成新资格`
        + `${lineage?.lineage_invalidation_reason ? `：${lineage.lineage_invalidation_reason}` : ''}`,
      );
    }
    const actor = typeof input.actor_name === 'string' ? input.actor_name.trim() : '';
    if (!actor) throw new Error('actor_name 不能为空');
    if (!Number.isSafeInteger(input.actor_user_id) || input.actor_user_id <= 0) {
      throw new GovernanceError('GOV_IDENTIFIED_ACTOR_REQUIRED', '资格评估必须使用已认证的用户身份');
    }
    if (!Number.isSafeInteger(lineage.created_by_user_id) || Number(lineage.created_by_user_id) <= 0) {
      throw new GovernanceError('GOV_TRAINER_IDENTITY_REQUIRED', '训练者身份缺失，禁止生成模型资格');
    }
    const trainerUserId = Number(lineage.created_by_user_id);
    governanceService.assertDifferentActors(trainerUserId, input.actor_user_id,
      'GOV_TRAINER_VALIDATOR_SEPARATION', '模型训练者不得评估自己的模型资格');
    governanceService.assertResourceAccess(
      { userId: input.actor_user_id, name: actor, role: input.actor_role },
      { action: 'VALIDATE', resource_type: 'MODEL_VALIDATION', resource_id: String(modelId) },
    );

    const requested: Array<[ValidationType, QualificationGate]> = [
      ['TIME_HOLDOUT', input.time_holdout], ['BATCH_HOLDOUT', input.batch_holdout], ['OOD', input.ood],
      ['ENGINEERING_TOLERANCE', input.engineering_tolerance], ['SHADOW', input.shadow],
    ];
    const dataReference = typeof input.data_gate?.evidence_reference === 'string' ? input.data_gate.evidence_reference.trim() : '';
    const checked: Array<{ name: ValidationType | 'DATA'; passed: boolean; metrics: Record<string, unknown> }> = [{
      name: 'DATA',
      passed: lineage.training_status === 'validated' && /^[a-f0-9]{64}$/i.test(lineage.dataset_sha256) && dataReference === lineage.dataset_sha256,
      metrics: { evidence_reference: lineage.dataset_sha256, derivation_source: 'SERVER_DB_FACTS' },
    }];
    for (const [name, gate] of requested) {
      const reference = typeof gate?.evidence_reference === 'string' ? gate.evidence_reference.trim() : '';
      const fact = reference ? db.prepare(`SELECT metrics_json,pass,executed_at,executed_by,executed_by_user_id
        FROM model_validation_runs WHERE model_registry_id=? AND validation_type=? AND dataset_snapshot_id=?
        ORDER BY executed_at DESC,rowid DESC LIMIT 1`).get(modelId, name, reference) as {
          metrics_json: string; pass: number; executed_at: string; executed_by: string | null; executed_by_user_id: number | null;
        } | undefined : undefined;
      let metrics: Record<string, unknown> = {};
      try { metrics = fact ? JSON.parse(fact.metrics_json) as Record<string, unknown> : {}; } catch { metrics = {}; }
      let authorizedValidationFact = false;
      if (fact?.pass === 1 && Number.isSafeInteger(fact.executed_by_user_id) && Number(fact.executed_by_user_id) > 0
        && Number(fact.executed_by_user_id) !== trainerUserId) {
        const validator = db.prepare(`SELECT id,username,display_name,role FROM users WHERE id=? AND is_active=1`).get(fact.executed_by_user_id) as {
          id: number; username: string; display_name: string | null; role: 'admin' | 'operator';
        } | undefined;
        if (validator) {
          try {
            governanceService.assertResourceAccess(
              { userId: validator.id, name: validator.display_name || validator.username, role: validator.role },
              { action: 'VALIDATE', resource_type: 'MODEL_VALIDATION', resource_id: String(modelId) },
            );
            authorizedValidationFact = true;
          } catch { authorizedValidationFact = false; }
        }
      }
      checked.push({ name, passed: authorizedValidationFact, metrics: {
        ...metrics, evidence_reference: reference, executed_at: fact?.executed_at ?? null,
        executed_by_user_id: fact?.executed_by_user_id ?? null,
        authorized_validation_fact: authorizedValidationFact, derivation_source: 'SERVER_DB_FACTS',
      } });
    }
    const engineeringComplete = checked.every(gate => gate.passed);
    const missing = checked.filter(gate => !gate.passed).map(gate => `${gate.name} 门未通过或缺少证据索引`);
    const batchFacts = db.prepare(`SELECT COUNT(*) AS n,MIN(start_time) AS first_time,MAX(COALESCE(end_time,start_time)) AS last_time,
      COUNT(DISTINCT product_code) AS operating_domains
      FROM production_batches WHERE process_code=? AND status NOT IN ('test','simulated')`).get(lineage.process_code) as {
        n: number; first_time: string | null; last_time: string | null; operating_domains: number;
      };
    const materialFacts = db.prepare(`SELECT COUNT(DISTINCT links.material_lot_id) AS n FROM batch_material_links links
      INNER JOIN production_batches batch ON batch.id=links.batch_id WHERE batch.process_code=?`).get(lineage.process_code) as { n: number };
    // V6.5 S8：只接受按 process + model + schema + capability 冻结在配置表里的
    // 服务端阈值。旧 qualification JSON 即使残留同名字段，也不能成为回退来源。
    let frozenConfig: Record<string, unknown> | null = null;
    const configurationRow = db.prepare(`SELECT thresholds_json
      FROM ml_readiness_configuration
      WHERE process_code=? AND model_registry_id=? AND capability='model_qualification' AND active=1
      ORDER BY created_at DESC,id DESC LIMIT 1`).get(lineage.process_code, modelId) as { thresholds_json?: string } | undefined;
    if (configurationRow?.thresholds_json) {
      try {
        const parsed = JSON.parse(configurationRow.thresholds_json) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) frozenConfig = parsed as Record<string, unknown>;
      } catch { frozenConfig = null; }
    }
    const frozenTargets = Array.isArray(frozenConfig?.target_fields)
      ? Array.from(new Set(frozenConfig.target_fields.map(String).filter(Boolean))) : [];
    const frozenNumber = (key: string): number => {
      const value = Number(frozenConfig?.[key]);
      return Number.isFinite(value) ? value : Number.NaN;
    };
    const toleranceConfig = frozenConfig?.engineering_tolerance_by_target;
    const frozenTolerances = toleranceConfig && typeof toleranceConfig === 'object' && !Array.isArray(toleranceConfig)
      ? Object.fromEntries(Object.entries(toleranceConfig as Record<string, unknown>).map(([key, value]) => [key, Number(value)]))
      : Object.fromEntries(frozenTargets.map(target => [target, 1]));
    const frozenValid = !!frozenConfig && frozenTargets.length > 0
      && Number.isFinite(frozenNumber('min_independent_batches')) && frozenNumber('min_independent_batches') > 0
      && Number.isFinite(frozenNumber('min_time_span_days')) && frozenNumber('min_time_span_days') > 0
      && Number.isFinite(frozenNumber('min_raw_material_domains')) && frozenNumber('min_raw_material_domains') > 0
      && Number.isFinite(frozenNumber('min_operating_domains')) && frozenNumber('min_operating_domains') > 0
      && Number.isFinite(frozenNumber('min_verified_labels_per_target')) && frozenNumber('min_verified_labels_per_target') > 0
      && Number.isFinite(frozenNumber('max_ood_rate')) && frozenNumber('max_ood_rate') >= 0 && frozenNumber('max_ood_rate') <= 1
      && Object.values(frozenTolerances).every(value => Number.isFinite(Number(value)) && Number(value) > 0);
    const labelFacts = Object.fromEntries(frozenTargets.map(target => {
      const row = db.prepare(`SELECT COUNT(*) AS n FROM prediction_observations
        WHERE model_registry_id=? AND target_field_code=? AND actual_value IS NOT NULL`).get(modelId, target) as { n: number };
      return [target, row.n];
    }));
    const first = batchFacts.first_time ? Date.parse(batchFacts.first_time) : NaN;
    const last = batchFacts.last_time ? Date.parse(batchFacts.last_time) : NaN;
    const oodMetrics = checked.find(gate => gate.name === 'OOD')?.metrics || {};
    const oodRate = Number(oodMetrics.observed_ood_rate ?? oodMetrics.ood_rate);
    const serverReadiness: DataReadinessEvidence = {
      real_independent_production_data: batchFacts.n > 0,
      independent_batch_count: batchFacts.n,
      time_span_days: Number.isFinite(first) && Number.isFinite(last) ? Math.max(0, (last - first) / 86_400_000) : 0,
      raw_material_domain_count: materialFacts.n,
      operating_domain_count: batchFacts.operating_domains,
      verified_labels_by_target: labelFacts,
      observed_ood_rate: Number.isFinite(oodRate) ? oodRate : Number.POSITIVE_INFINITY,
    };
    const frozenCriteria: DataReadinessCriteria = {
      min_independent_batches: frozenNumber('min_independent_batches'),
      min_time_span_days: frozenNumber('min_time_span_days'),
      min_raw_material_domains: frozenNumber('min_raw_material_domains'),
      min_operating_domains: frozenNumber('min_operating_domains'),
      min_verified_labels_per_target: frozenNumber('min_verified_labels_per_target'),
      engineering_tolerance_by_target: frozenTolerances,
      max_ood_rate: frozenNumber('max_ood_rate'),
    };
    const readinessMissing = frozenValid
      ? readinessFailures(frozenCriteria, serverReadiness)
      : ['缺少与模型及工艺匹配的服务端冻结 ML readiness 配置'];
    missing.push(...readinessMissing);
    const evidenceComplete = engineeringComplete && readinessMissing.length === 0;
    const qualificationStatus: QualificationStatus = engineeringComplete
      ? (evidenceComplete ? 'QUALIFIED' : 'VALIDATED') : 'DEVELOPMENT';
    const id = randomUUID(); const now = new Date().toISOString();
    const validationMetrics = Object.fromEntries(checked.map(gate => [gate.name, { ...gate.metrics, passed: gate.passed }]));
    const tx = db.transaction(() => {
      db.prepare(`INSERT INTO model_qualifications
        (id,model_registry_id,qualification_status,engineering_complete,evidence_complete,training_batch_count,validation_batch_count,
         training_time_start,training_time_end,validation_time_start,validation_time_end,raw_material_domain_json,operating_domain_json,
         engineering_tolerance_json,validation_metrics_json,ood_metrics_json,shadow_metrics_json,qualified_by,qualified_at,created_at,updated_at,assessed_by_user_id)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        id, modelId, qualificationStatus, engineeringComplete ? 1 : 0, evidenceComplete ? 1 : 0,
        serverReadiness.independent_batch_count, input.validation_batch_count ?? null, input.training_time_start ?? null, input.training_time_end ?? null,
        input.validation_time_start ?? null, input.validation_time_end ?? null,
        JSON.stringify({ count: serverReadiness.raw_material_domain_count, derivation_source: 'SERVER_DB_FACTS' }),
        JSON.stringify({ count: serverReadiness.operating_domain_count, derivation_source: 'SERVER_DB_FACTS' }),
        JSON.stringify(frozenCriteria.engineering_tolerance_by_target), JSON.stringify({
          ...validationMetrics,
          ml_readiness_configuration: frozenValid ? frozenConfig : null,
          ml_readiness_derivation: { source: 'SERVER_DB_FACTS', readiness: serverReadiness },
        }),
        JSON.stringify(checked.find(gate => gate.name === 'OOD')?.metrics || {}), JSON.stringify(checked.find(gate => gate.name === 'SHADOW')?.metrics || {}),
        qualificationStatus === 'QUALIFIED' ? actor : null, qualificationStatus === 'QUALIFIED' ? now : null, now, now, input.actor_user_id,
      );
      auditRepository.writeAuditLog({ action_code: 'MODEL_QUALIFICATION_ASSESSED', action_target_type: 'model_qualifications', action_target_uuid: id, operator_name: actor,
        detail_json: JSON.stringify({ model_registry_id: modelId, qualification_status: qualificationStatus, engineering_complete: engineeringComplete,
          evidence_complete: evidenceComplete, missing_evidence: missing, derivation_source: 'SERVER_DB_FACTS' }) });
    });
    tx();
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
