import { randomUUID } from 'crypto';
import { NON_EVIDENCE_DATA_ORIGINS } from '../shared/demo-provenance';
import { getDatabase } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';
import { mlEngineRunRepository } from '../repositories/ml-engine-run-repository';
import { GovernanceError, governanceService } from './governance-service';
import { classifyTrainingEvidence, isProductionMode } from './runtime-mode-service';
import { assessProductionBacktest } from './ml-production-backtest';

/** K2：模型资格与注册表生命周期分离。此服务绝不自动修改 ml_model_registry.status。 */
export type QualificationStatus = 'DEVELOPMENT' | 'VALIDATED' | 'QUALIFIED';
export type ValidationType = 'TIME_HOLDOUT' | 'BATCH_HOLDOUT' | 'OOD' | 'ENGINEERING_TOLERANCE' | 'SHADOW';

export interface QualificationGate {
  /** R14：通过与否一律由服务端按库里事实现算，调用方自报的值不采信（可省略）。 */
  passed?: boolean;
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
  /** R14：门槛只认「预声明门槛」冻结的配置、证据一律从库里现算——这两段服务端不采信，保留为可选只为兼容旧调用方。 */
  readiness_criteria?: DataReadinessCriteria;
  readiness_evidence?: DataReadinessEvidence;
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

/**
 * V6.7 J55：**不计入资格证据的数据来源**。
 *
 * 缘起（2026-09-18 负责人点名）：M8 的「已核验标签」是正式建议准入的证据，
 * 而台账里混进了三类**不是真化验**的行——演示种子（`SYNTHETIC_DEMO`）、
 * 取证回环（`TEST_ROUNDTRIP`：现场没有化验单时，把任务自己的历史库实测值
 * 装进 xlsx 再走一遍化验通道回填），以及手工登记（`TEST_MANUAL`：测试期人工敲进去的数字，
 * 连预测那一半也是编的）。回环那类的**预测那一半是真的**，
 * 但**实绩那一半是自证**——拿它去数已核验标签，等于用自己证明自己。
 *
 * ⚠ 口径只排除这两类，`LEGACY_EXISTING` / `IMPORTED` 照常计入：
 * 前者是来源不明的历史遗留（保守计入，另有血缘门去管），后者是真导入。
 * 扩这张表之前先问一句：这类数据的**实绩**是不是独立于预测产生的。
 *
 * V6.7 J2：取值域本体已迁到 [`shared/demo-provenance`](../shared/demo-provenance.ts)——
 * 演示种子写入方、演示数据清除方与本文件的资格口径必须共用同一份，
 * 否则清除路径和证据口径会各认各的（那正是 J2 的成因）。此处保留导出以免改动 6 个引用点。
 */
export { NON_EVIDENCE_DATA_ORIGINS };
const NON_EVIDENCE_ORIGIN_PLACEHOLDERS = NON_EVIDENCE_DATA_ORIGINS.map(() => '?').join(',');

/** V6.7 J53：资格进度里单个目标的标签缺口（服务端现算，界面只负责显示）。 */
export interface QualificationTargetProgress {
  target_field_code: string;
  /** 已回填实绩、且来源计入证据的台账行数（= 资格评估数的那个数）。 */
  verified_labels: number;
  /** 已回填但**不计入证据**的条数（演示种子 / 取证回环）——要让人看得见，不能悄悄扣掉。 */
  excluded_non_evidence: number;
  /** 已登记预测但还没回实绩的行数——化验回录一到就会变成已核验标签。 */
  pending_observations: number;
  /** 冻结门槛；没冻结配置时为 null，绝不给默认值。 */
  required: number | null;
  shortfall: number | null;
}

export interface QualificationReadinessProgress {
  model_registry_id: number;
  process_code: string;
  config_version: string | null;
  thresholds_frozen: boolean;
  min_verified_labels_per_target: number | null;
  targets: QualificationTargetProgress[];
  total_verified: number;
  /** 全部目标上不计入证据的条数合计。 */
  total_excluded_non_evidence: number;
  total_required: number | null;
  total_shortfall: number | null;
  observed_ood_rate: number | null;
  max_ood_rate: number | null;
  ood_within_threshold: boolean | null;
  ood_evidence_at: string | null;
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
        run.status AS training_status,run.source_type,run.source_reference,run.dataset_sha256,run.dataset_snapshot_json,
        run.training_config_json,run.training_metrics_json,registry.process_code
      FROM ml_model_registry registry
      INNER JOIN model_training_runs run ON run.id=registry.training_run_evidence_id
      WHERE registry.id=?`).get(modelId) as {
        lineage_status?: string;
        lineage_invalidation_reason?: string | null;
        created_by_user_id?: number | null;
        training_status: string;
        source_type: string;
        source_reference: string | null;
        dataset_sha256: string;
        dataset_snapshot_json: string;
        training_config_json: string;
        training_metrics_json: string;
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
    // R13（2026-09-28 负责人裁定，R12 推广到模型治理）：单机产品不设第二审批人——训练者本人可评估资格，不再拒绝；
    // 评估人随资格记录保存，界面按「评估人 = 训练者」如实标「本人复核」。训练者身份缺失照旧 fail-closed。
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
      // R13/R14（Z1 ㊿ 补漏）：训练者本人登记的验证记录照样计入——单机不设第二人；是否本人复核写进 metrics.self_review。
      // 此前这里仍按「执行人 ≠ 训练者」剔除，单人装机的五个验证门因此永远不通过（R13 那一轮漏改的最后一处）。
      if (fact?.pass === 1 && Number.isSafeInteger(fact.executed_by_user_id) && Number(fact.executed_by_user_id) > 0) {
        const validator = db.prepare(`SELECT id,username,display_name,role,account_kind FROM users WHERE id=? AND is_active=1`).get(fact.executed_by_user_id) as {
          id: number; username: string; display_name: string | null; role: 'admin' | 'operator'; account_kind: string;
        } | undefined;
        if (validator?.account_kind === 'system') {
          // V6.8 S3-2：系统账号（数据引擎）的验证记录**不要求此刻持有执行凭据**（资格评估可能由人从界面触发），
          // 而是要求它挂着一条本模型、本工艺、未失败的引擎运行收据（metrics.engine_run_id）。没有收据的不计入。
          authorizedValidationFact = mlEngineRunRepository.receiptCoversModel(metrics.engine_run_id, modelId, lineage.process_code);
        } else if (validator) {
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
        self_review: fact ? Number(fact.executed_by_user_id) === trainerUserId : null,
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
        WHERE model_registry_id=? AND target_field_code=? AND actual_value IS NOT NULL
          AND COALESCE(data_origin,'') NOT IN (${NON_EVIDENCE_ORIGIN_PLACEHOLDERS})`)
        .get(modelId, target, ...NON_EVIDENCE_DATA_ORIGINS) as { n: number };
      return [target, row.n];
    }));
    const first = batchFacts.first_time ? Date.parse(batchFacts.first_time) : NaN;
    const last = batchFacts.last_time ? Date.parse(batchFacts.last_time) : NaN;
    const oodMetrics = checked.find(gate => gate.name === 'OOD')?.metrics || {};
    const oodRate = Number(oodMetrics.observed_ood_rate ?? oodMetrics.ood_rate);
    let trainingConfig: Record<string, unknown> = {};
    let trainingMetrics: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(lineage.training_config_json || '{}') as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) trainingConfig = parsed as Record<string, unknown>;
    } catch { trainingConfig = {}; }
    try {
      const parsed = JSON.parse(lineage.training_metrics_json || '{}') as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) trainingMetrics = parsed as Record<string, unknown>;
    } catch { trainingMetrics = {}; }
    const productionBacktestRequired = isProductionMode(db);
    const productionBacktest = assessProductionBacktest(
      trainingMetrics,
      trainingConfig.target_field_codes,
      frozenNumber('min_interval_coverage'),
    );
    const trainingSource = classifyTrainingEvidence({
      status: lineage.training_status,
      source_type: lineage.source_type,
      source_reference: lineage.source_reference,
      dataset_snapshot_json: lineage.dataset_snapshot_json,
      training_config_json: lineage.training_config_json,
    });
    if (!trainingSource.productionGrade) {
      productionBacktest.missing.push(...trainingSource.reasons.map(reason => `训练来源：${reason}`));
      productionBacktest.passed = false;
    }
    const d1BacktestPassed = !productionBacktestRequired || productionBacktest.passed;
    if (productionBacktestRequired && !productionBacktest.passed) {
      missing.push(...(productionBacktest.missing.length ? productionBacktest.missing : ['D1 上岗回测未通过']));
    }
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
    const evidenceComplete = engineeringComplete && readinessMissing.length === 0 && d1BacktestPassed;
    const qualificationStatus: QualificationStatus = engineeringComplete
      ? (evidenceComplete ? 'QUALIFIED' : 'VALIDATED') : 'DEVELOPMENT';
    const id = randomUUID(); const now = new Date().toISOString();
    const validationMetrics = {
      ...Object.fromEntries(checked.map(gate => [gate.name, { ...gate.metrics, passed: gate.passed }])),
      D1_BACKTEST: {
        ...productionBacktest,
        required: productionBacktestRequired,
        passed: d1BacktestPassed,
        derivation_source: 'IMMUTABLE_TRAINING_RECEIPT_AND_FROZEN_THRESHOLD',
        training_source: { production_grade: trainingSource.productionGrade, reasons: trainingSource.reasons },
      },
    };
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
          evidence_complete: evidenceComplete, missing_evidence: missing, d1_backtest_required: productionBacktestRequired,
          derivation_source: 'SERVER_DB_FACTS' }) });
    });
    tx();
    return { id, model_registry_id: modelId, qualification_status: qualificationStatus, engineering_complete: engineeringComplete, evidence_complete: evidenceComplete,
      missing_evidence: missing, gate_results: {
        ...Object.fromEntries(checked.map(gate => [gate.name, gate.passed])),
        D1_BACKTEST: d1BacktestPassed,
      } };
  }

  /**
   * V6.7 J53：资格**进度**的只读投影——「每目标还差多少条已核验标签」「当前 OOD 率 vs 门槛」。
   *
   * 为什么要有它：资格评估只回一个 `VALIDATED`/`QUALIFIED` 和一句
   * 「目标标签 X 已核验样本不足」。11 个目标 × 30 条的门槛下，用户看到的是
   * **一个永远不亮的 QUALIFIED**，既不知道差在哪个目标，也不知道还差多少条、
   * 要等多少次化验回录。差额是服务端现成能算的事实，没有理由不说。
   *
   * 口径与 `assess` 完全一致（同一条 SQL 数同一张表），不另立一套算法：
   *  · 标签数 = `prediction_observations` 里该模型该目标 `actual_value` 非空的行数；
   *  · 门槛 = `ml_readiness_configuration` 里 active 的那份冻结配置（没有就说没有，不给默认值）；
   *  · OOD 率 = 该模型最近一次 `model_validation_runs` 的 OOD 记录（没有就是 null，不当成 0）。
   */
  readinessProgress(modelIdRaw: unknown): QualificationReadinessProgress {
    const modelId = positiveId(modelIdRaw); const db = getDatabase();
    const registry = db.prepare('SELECT process_code FROM ml_model_registry WHERE id=?').get(modelId) as { process_code: string } | undefined;
    if (!registry) throw new Error('模型注册记录不存在');
    const configRow = db.prepare(`SELECT config_version,thresholds_json FROM ml_readiness_configuration
      WHERE process_code=? AND model_registry_id=? AND capability='model_qualification' AND active=1
      ORDER BY created_at DESC,id DESC LIMIT 1`).get(registry.process_code, modelId) as
      { config_version: string; thresholds_json: string } | undefined;
    let frozen: Record<string, unknown> | null = null;
    if (configRow?.thresholds_json) {
      try {
        const parsed = JSON.parse(configRow.thresholds_json) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) frozen = parsed as Record<string, unknown>;
      } catch { frozen = null; }
    }
    const required = Number(frozen?.min_verified_labels_per_target);
    const requiredPerTarget = Number.isFinite(required) && required > 0 ? required : null;
    const targetFields = Array.isArray(frozen?.target_fields)
      ? Array.from(new Set(frozen.target_fields.map(String).map(v => v.trim()).filter(Boolean))) : [];
    // 与 assess 同口径：演示种子与取证回环的实绩不计入已核验标签（见 NON_EVIDENCE_DATA_ORIGINS）。
    const excluded = `AND COALESCE(data_origin,'') NOT IN (${NON_EVIDENCE_ORIGIN_PLACEHOLDERS})`;
    const countStmt = db.prepare(`SELECT COUNT(*) AS n FROM prediction_observations
      WHERE model_registry_id=? AND target_field_code=? AND actual_value IS NOT NULL ${excluded}`);
    const pendingStmt = db.prepare(`SELECT COUNT(*) AS n FROM prediction_observations
      WHERE model_registry_id=? AND target_field_code=? AND actual_value IS NULL ${excluded}`);
    const excludedStmt = db.prepare(`SELECT COUNT(*) AS n FROM prediction_observations
      WHERE model_registry_id=? AND target_field_code=? AND actual_value IS NOT NULL
        AND COALESCE(data_origin,'') IN (${NON_EVIDENCE_ORIGIN_PLACEHOLDERS})`);
    const targets: QualificationTargetProgress[] = targetFields.map(target => {
      const args = [modelId, target, ...NON_EVIDENCE_DATA_ORIGINS];
      const verified = Number((countStmt.get(...args) as { n: number }).n || 0);
      const pending = Number((pendingStmt.get(...args) as { n: number }).n || 0);
      const notCounted = Number((excludedStmt.get(...args) as { n: number }).n || 0);
      return {
        target_field_code: target, verified_labels: verified, pending_observations: pending,
        // 不计入的条数要**看得见**：否则台账里有 30 行、进度却说 0，用户只会以为坏了。
        excluded_non_evidence: notCounted,
        required: requiredPerTarget,
        shortfall: requiredPerTarget == null ? null : Math.max(0, requiredPerTarget - verified),
      };
    });
    const maxOodRaw = Number(frozen?.max_ood_rate);
    const maxOod = Number.isFinite(maxOodRaw) && maxOodRaw >= 0 && maxOodRaw <= 1 ? maxOodRaw : null;
    const oodRow = db.prepare(`SELECT metrics_json,executed_at FROM model_validation_runs
      WHERE model_registry_id=? AND validation_type='OOD' ORDER BY executed_at DESC,rowid DESC LIMIT 1`)
      .get(modelId) as { metrics_json: string; executed_at: string } | undefined;
    let observedOod: number | null = null;
    if (oodRow?.metrics_json) {
      try {
        const metrics = JSON.parse(oodRow.metrics_json) as Record<string, unknown>;
        for (const key of ['observed_ood_rate', 'ood_rate', 'rate']) {
          const value = Number(metrics?.[key]);
          if (Number.isFinite(value) && value >= 0 && value <= 1) { observedOod = value; break; }
        }
      } catch { observedOod = null; }
    }
    return {
      model_registry_id: modelId, process_code: registry.process_code,
      config_version: configRow?.config_version ?? null,
      thresholds_frozen: !!frozen && targetFields.length > 0 && requiredPerTarget != null,
      min_verified_labels_per_target: requiredPerTarget,
      targets,
      total_verified: targets.reduce((sum, row) => sum + row.verified_labels, 0),
      total_excluded_non_evidence: targets.reduce((sum, row) => sum + row.excluded_non_evidence, 0),
      total_required: requiredPerTarget == null ? null : requiredPerTarget * targets.length,
      total_shortfall: requiredPerTarget == null ? null : targets.reduce((sum, row) => sum + (row.shortfall || 0), 0),
      observed_ood_rate: observedOod, max_ood_rate: maxOod,
      ood_within_threshold: observedOod == null || maxOod == null ? null : observedOod <= maxOod,
      ood_evidence_at: oodRow?.executed_at ?? null,
    };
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
