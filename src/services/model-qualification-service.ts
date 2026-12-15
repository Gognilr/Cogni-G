import Database from 'better-sqlite3';
import { canonicalJson, contentSha256, semanticSha256Hex } from '../shared/contracts/canonical-hash';
import type { AuditLog } from '../shared/types/audit';
import { securityProfileForAuthorization } from '../main/ipc-capabilities';
import { modelRegistryService, type RegisteredModelVersion } from './model-registry-service';
import { evaluateCandidateAdmission } from './training-admission-service';
import { mlEngineThresholdRegistry, toEpochMs } from './ml-engine-threshold-registry';
import { verifiedCaptureSql } from '../shared/contracts/evidence-rule-scope';
import { qualificationLedgerDigest, readShadowEvidenceAudit } from './shadow-evidence-audit';
import { randomUUID } from 'crypto';
import { isEngineAdmittedOrigin, ENGINE_ADMITTED_DATA_ORIGINS, RETIRE_RECENT_OBSERVATIONS, SHADOW_MIN_OBSERVATIONS_PER_TARGET, SHADOW_MIN_DISTINCT_BATCHES } from './ml-engine-contract';
import { predictionObservationService } from './prediction-observation-service';
import { DEFAULT_CHAMPION_CRITERIA } from '../shared/contracts/champion-challenger';
import { DATA_ENGINE_DISPLAY_NAME, DATA_ENGINE_USERNAME, DATA_ENGINE_USER_ID } from '../main/data-engine-identity';
import { AUDIT_CHAIN_GENESIS, computeAuditEntryHash, getArchiveDatabasePath, getDatabase, latestAuditArchiveAnchor } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';
import { mlEngineRunRepository } from '../repositories/ml-engine-run-repository';
import { GovernanceError, governanceService, SINGLE_USER_IMPLICIT_GRANT_ID, SYSTEM_DATA_ENGINE_GRANT_ID } from './governance-service';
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
export { NON_EVIDENCE_DATA_ORIGINS } from '../shared/demo-provenance';
const ADMITTED_ORIGIN_PLACEHOLDERS = ENGINE_ADMITTED_DATA_ORIGINS.map(() => '?').join(',');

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

type Db = Database.Database;
type Facts = Record<string, unknown>;
const positive = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0;
const named = (x: unknown): x is string => typeof x === 'string' && !!x && x.trim() === x && !x.includes('\0');
function requireFact(ok: unknown): asserts ok {
  if (!ok) throw new Error('R54_INCOMPLETE_RECEIPT');
}
function objectFact(x: unknown): Facts {
  const value = typeof x === 'string' ? JSON.parse(x) as unknown : x;
  requireFact(value && typeof value === 'object' && !Array.isArray(value));
  return value as Facts;
}
function instant(x: unknown): number {
  requireFact(named(x));
  const ms = toEpochMs(x);
  requireFact(Number.isFinite(ms) && ms <= Date.now());
  return ms;
}

type AuditReader = (code: string, type: string, key: number | string, operator: string, grant?: string) =>
  { id: number; hash: string; at: number; detail: Facts };

/** 只验命中的原始签发/审批行和冷库锚；不在每次推断时初始化归档库或跑全库审计。 */
function withAuditReader<T>(db: Db, read: (audit: AuditReader) => T): T {
  const anchor = latestAuditArchiveAnchor(db);
  const cold = anchor ? new Database(getArchiveDatabasePath(), { readonly:true, fileMustExist:true }) : null;
  try {
    const run = () => {
      if (anchor) requireFact(positive(anchor.archive_last_id) && named(anchor.archive_last_hash) &&
        cold?.prepare('SELECT 1 FROM archived_audit_logs WHERE id=? AND entry_hash=?')
          .get(anchor.archive_last_id,anchor.archive_last_hash));
      return read((code,type,key,operator,grant) => {
        const numeric = typeof key === 'number';
        // 最近一次在岗事件决定当前版本；回滚不能借用被替换之前的上岗记录。
        const lifecycle = code === 'ML_MODEL_ACTIVATED';
        let clause = lifecycle
          ? ` WHERE ((action_target_type=? AND action_target_id=? AND action_target_uuid IS NULL
              AND action_code IN ('ML_MODEL_ACTIVATED','ML_MODEL_ROLLED_BACK','ML_MODEL_RETIRED'))
            OR (action_code='ML_FEATURE_SCHEMA_DRIFT_ALERT' AND
              CASE WHEN json_valid(detail_json) THEN json_extract(detail_json,'$.model_registry_id') END=?))`
          : ` WHERE action_code=? AND action_target_type=? AND action_target_id=? AND action_target_uuid IS ?`;
        const values = lifecycle ? [type,key,key] : [code,type,numeric ? key : 0,numeric ? null : key];
        if (grant) {
          clause += " AND CASE WHEN json_valid(detail_json) THEN json_extract(detail_json,'$.grant_id') END=?";
          values.push(grant);
        }
        const matches = db.prepare('SELECT * FROM audit_logs'+clause+' ORDER BY id DESC LIMIT 2').all(...values) as AuditLog[];
        if (cold && anchor) matches.push(...cold.prepare('SELECT * FROM archived_audit_logs'+clause+' AND id<=? ORDER BY id DESC LIMIT 2')
          .all(...values,anchor.archive_last_id) as AuditLog[]);
        const [a] = matches.sort((lhs,rhs) => rhs.id - lhs.id);
        requireFact(a && (lifecycle
          ? (a.action_code === 'ML_MODEL_ACTIVATED' || a.action_code === 'ML_MODEL_ROLLED_BACK') &&
              (matches.length === 1 || (matches[1].id !== a.id && a.action_code === 'ML_MODEL_ROLLED_BACK'))
          : matches.length === 1));
        const prev = (cold && anchor && a.id <= anchor.archive_last_id
          ? cold.prepare('SELECT entry_hash FROM archived_audit_logs WHERE id<? ORDER BY id DESC LIMIT 1')
          : db.prepare('SELECT entry_hash FROM audit_logs WHERE id<? ORDER BY id DESC LIMIT 1'))
          .get(a.id) as {entry_hash:string|null}|undefined;
        const preceding = prev ? prev.entry_hash : (anchor && a.id > anchor.archive_last_id ? anchor.archive_last_hash : AUDIT_CHAIN_GENESIS);
        requireFact(a.prev_hash === preceding && positive(a.id) && named(a.entry_hash) && named(a.prev_hash) && named(operator) && a.operator_name === operator &&
          computeAuditEntryHash(a.prev_hash,a.id,a.action_code,a.action_target_type,a.action_target_id,a.action_target_uuid,
            a.operator_name,a.detail_json,a.created_at) === a.entry_hash);
        return { id:a.id, hash:a.entry_hash, at:instant(a.created_at), detail:objectFact(a.detail_json) };
      });
    };
    return cold ? cold.transaction(run)() : run();
  } finally { cold?.close(); }
}

// 人工路径重读现行职责，不用管理员代替指派；系统路径只核实既有事实，不获取执行凭据。
function authority(db: Db, audit: AuditReader, modelId: number, userId: unknown, name: unknown,
    action: 'VALIDATE' | 'APPROVE' | 'ACTIVATE', at: number) {
  requireFact(positive(userId) && named(name));
  const user = db.prepare('SELECT account_kind,role,username,display_name FROM users WHERE id=? AND is_active=1')
    .get(userId) as { account_kind:string; role:'admin'|'operator'; username:string; display_name:string|null } | undefined;
  requireFact(user);
  if (userId === DATA_ENGINE_USER_ID) {
    requireFact(user.account_kind === 'system' && user.username === DATA_ENGINE_USERNAME &&
      name === DATA_ENGINE_DISPLAY_NAME && securityProfileForAuthorization() === 'single_user');
    return {userId, grant:SYSTEM_DATA_ENGINE_GRANT_ID};
  }
  requireFact(user.account_kind === 'human' && (name === user.username || name === user.display_name));
  const { grant_id:grant } = governanceService.assertResourceAccess({userId,name,role:user.role},
    {action,resource_type:'MODEL_VALIDATION',resource_id:String(modelId)});
  if (grant !== SINGLE_USER_IMPLICIT_GRANT_ID) {
    const current = db.prepare(`SELECT g.*,COALESCE(NULLIF(u.display_name,''),u.username) AS grantor
      FROM governance_acl_grants g JOIN users u ON u.id=g.granted_by_user_id AND u.account_kind='human'
      WHERE g.id=? AND g.user_id=? AND g.revoked_at IS NULL`).get(grant,userId) as Facts|undefined;
    requireFact(current && named(current.resource_id) && named(current.grantor) && instant(current.granted_at) <= at);
    const assignment = audit('GOVERNANCE_ACCESS_GRANTED','MODEL_VALIDATION',current.resource_id,current.grantor,grant);
    const scope = objectFact(assignment.detail.scope);
    requireFact(assignment.at <= at && assignment.detail.user_id === userId && assignment.detail.action === action &&
      assignment.detail.duty === current.business_duty && ['process_code','plant_code','site_code','batch_id']
        .every(k => (scope[k] || null) === current[k]));
    return {userId,grant,assignment:assignment.id,hash:assignment.hash};
  }
  return {userId,grant};
}

const formalGates: ValidationType[] = ['TIME_HOLDOUT','BATCH_HOLDOUT','OOD','ENGINEERING_TOLERANCE','SHADOW'];

/** 从原评估重建；签发时只有原 assess 的正式通过分支能把结果封到原审计中。 */
function formalSnapshot(db: Db, audit: AuditReader, modelId: number, qualificationId: string, active?: RegisteredModelVersion) {
  const issuing = !active;
  const runtime = db.prepare('SELECT id,mode FROM system_runtime_profiles WHERE is_active=1 LIMIT 2').all() as Facts[];
  requireFact(db.inTransaction && runtime.length === 1 && runtime[0].mode === 'PRODUCTION' && isProductionMode(db));
  const q = db.prepare('SELECT * FROM model_qualifications WHERE model_registry_id=? ORDER BY updated_at DESC,rowid DESC LIMIT 1')
    .get(modelId) as Facts|undefined;
  requireFact(q && q.id === qualificationId && q.lineage_status === 'active' && q.qualification_status === 'QUALIFIED' && q.engineering_complete === 1 &&
    q.evidence_complete === 1 && named(q.qualified_by) && named(q.qualified_at) &&
    q.updated_at === q.qualified_at && q.created_at === q.qualified_at);
  const at = instant(q.qualified_at);
  const metrics = objectFact(q.validation_metrics_json);
  const recorded = objectFact(objectFact(metrics.ml_readiness_derivation).readiness);
  // 读取时上游刚在同一事务内验证过注册收据，复用其结果，避免再次对冻结侧车做整文件哈希。
  const m = active ?? modelRegistryService.verifyRegisteredModel(modelId).registry;
  const job = db.prepare('SELECT * FROM model_training_runs WHERE id=?').get(m.training_run_evidence_id) as
    { id:number; process_code:string; training_config_json:string; status:string; dataset_snapshot_json:string;
      training_metrics_json:string; validation_json:string; artifact_paths_json:string; created_by_user_id:number; created_by_name:string }|undefined;
  requireFact(job);
  requireFact(m.id === modelId && named(m.process_code) && named(m.model_version) && named(m.training_run_id) &&
    (issuing ? (m.status === 'candidate' || m.status === 'validated') : m.status === 'active') &&
    m.process_code === job.process_code && m.training_run_evidence_id === job.id &&
    m.training_metrics_json === JSON.stringify(objectFact(job.training_metrics_json)) &&
    m.validation_json === JSON.stringify(objectFact(job.validation_json)) &&
    m.artifact_paths_json === JSON.stringify(objectFact(job.artifact_paths_json)) && classifyTrainingEvidence(job).productionGrade);
  const {process_code:pc, dataset_sha256:sha} = m;
  const registered = audit('ML_MODEL_REGISTERED','ml_model_registry',modelId,m.created_by_name);
  requireFact(registered.detail.evidence_sha256 === m.evidence_sha256 && registered.detail.training_run_id === m.training_run_id &&
    registered.detail.training_run_evidence_id === m.training_run_evidence_id);
  const run = db.prepare(`SELECT r.candidate_id,r.data_origin,r.created_at FROM model_training_runs r
    JOIN model_training_candidates c ON c.id=r.candidate_id AND c.process_code=r.process_code AND c.status='consumed' AND c.lineage_status='active'
      AND c.dataset_sha256=r.dataset_sha256 AND c.dataset_snapshot_json=r.dataset_snapshot_json AND c.data_origin=r.data_origin
    WHERE r.id=? AND r.process_code=? AND r.training_run_id=? AND r.dataset_sha256=? AND r.lineage_status='active'
      AND r.source_type='LOCAL_TRAINING' AND r.source_reference='candidate:'||c.id`)
    .get(m.training_run_evidence_id,pc,m.training_run_id,sha) as {candidate_id:number;data_origin:string;created_at:string}|undefined;
  requireFact(run && positive(run.candidate_id) && isEngineAdmittedOrigin(run.data_origin) && instant(run.created_at) <= at);
  const trainer = job.created_by_user_id, engine = trainer === DATA_ENGINE_USER_ID;
  const started = audit('TRAINING_RUN_STARTED','model_training_run',job.id,job.created_by_name);
  const snapshot = objectFact(job.dataset_snapshot_json);
  requireFact(started.id < registered.id && started.detail.process_code === pc && started.detail.training_run_id === m.training_run_id &&
    started.detail.dataset_sha256 === sha && started.detail.candidate_id === run.candidate_id &&
    started.detail.purpose === 'FORMAL' && started.detail.data_origin === run.data_origin &&
    snapshot.process_code === pc && snapshot.data_origin === run.data_origin);
  const cfg = objectFact(job.training_config_json);
  const admission = evaluateCandidateAdmission(db,run.candidate_id,'FORMAL');
  requireFact(positive(trainer) && cfg.purpose === 'FORMAL' && admission.allowed && admission.processCode === pc &&
    started.detail.admission_grade === admission.grade && started.detail.admission_decision === admission.decision &&
    cfg.admission_grade === admission.grade && cfg.admission_rule_version === admission.ruleVersion &&
    cfg.admission_decision === admission.decision && admission.decision === 'ALLOWED');
  let admissionId: number|null = null;
  if (admission.grade === 'B') {
    const {approvedBy,approvedAt,note} = admission.approval;
    requireFact(named(approvedBy) && instant(approvedAt) <= instant(run.created_at));
    const approved = audit('TRAINING_ADMISSION_APPROVED','model_training_candidate',run.candidate_id,approvedBy);
    requireFact(approved.id < started.id && approved.detail.approved_at === approvedAt && approved.detail.note === note &&
      approved.detail.grade === 'B' && approved.detail.decision === 'ALLOWED');
    admissionId = approved.id;
  }
  const configs = db.prepare(`SELECT * FROM ml_readiness_configuration
    WHERE model_registry_id=? AND capability='model_qualification' AND active=1 LIMIT 2`).all(modelId) as Facts[];
  const c = configs[0];
  requireFact(configs.length === 1 && positive(c.id) && named(c.config_version) && c.process_code === pc &&
    c.model_schema_version === m.model_version && named(c.created_by_name) && instant(c.created_at) <= at);
  const thresholds = objectFact(c.thresholds_json), targets = thresholds.target_fields;
  const freeze = audit('ML_READINESS_THRESHOLDS_FROZEN','ml_readiness_configuration',c.id,c.created_by_name);
  requireFact(freeze.detail.model_registry_id === modelId && freeze.detail.config_version === c.config_version &&
    canonicalJson(freeze.detail.thresholds) === canonicalJson(thresholds) &&
    canonicalJson(metrics.ml_readiness_configuration) === canonicalJson(thresholds) &&
    thresholds.process_code === pc && thresholds.model_registry_id === modelId && thresholds.model_schema_version === m.model_version &&
    thresholds.capability === 'model_qualification' && Array.isArray(targets) && targets.length && targets.every(named));
  const frozenBy = authority(db,audit,modelId,c.created_by_user_id,c.created_by_name,'VALIDATE',instant(c.created_at));
  const assessedBy = authority(db,audit,modelId,q.assessed_by_user_id,q.qualified_by,'VALIDATE',at);
  const d1 = assessProductionBacktest(objectFact(job.training_metrics_json),cfg.target_field_codes,thresholds.min_interval_coverage,
    {registeredTargets:targets});
  requireFact(d1.passed && objectFact(metrics.D1_BACKTEST).required === true &&
    canonicalJson(objectFact(metrics.D1_BACKTEST).targets) === canonicalJson(d1.targets));

  const epoch = {processCode:pc,modelId,trainingRunId:m.training_run_id,datasetSha256:sha,
    configId:c.id,configVersion:c.config_version};
  let preregistrationId: number|null = null;
  let engineRunId: number|null = null;
  if (engine) {
    requireFact(frozenBy.userId === DATA_ENGINE_USER_ID && assessedBy.userId === DATA_ENGINE_USER_ID);
    const registration = mlEngineThresholdRegistry.assertSystemFreezeMatchesPreRegistration(pc,'model_qualification',run.created_at,thresholds);
    const before = audit('ML_ENGINE_THRESHOLDS_PREREGISTERED','ml_engine_threshold_registrations',registration.id,DATA_ENGINE_DISPLAY_NAME);
    requireFact(before.id < started.id && before.detail.capability === 'model_qualification' && before.detail.process_code === pc && before.detail.config_sha256 === registration.config_sha256 &&
      contentSha256(registration.config) === registration.config_sha256 && registration.registered_by_user_id === DATA_ENGINE_USER_ID);
    preregistrationId = registration.id;
    // 评估发生在同一轮 QUALIFY，原编排器稍后才会激活并结束。重启后不可沿用未完成的那一轮。
    const cycles = db.prepare(`SELECT id FROM ml_engine_runs WHERE model_registry_id=? AND process_code=?
      AND julianday(started_at)<=julianday(?) AND
        ((?=1 AND status='RUNNING' AND stage='QUALIFY' AND finished_at IS NULL)
         OR (?=0 AND status='SUCCEEDED' AND stage='ACTIVATE' AND reason_code='ACTIVATED'
             AND julianday(finished_at)>=julianday(?))) LIMIT 2`)
      .all(modelId,pc,q.qualified_at,Number(issuing),Number(issuing),q.qualified_at) as Facts[];
    requireFact(cycles.length === 1 && positive(cycles[0].id));
    engineRunId = cycles[0].id;
    const shadow = readShadowEvidenceAudit(db,epoch);
    const proof = objectFact(metrics.CURRENT_SHADOW);
    requireFact(shadow.state === 'OBSERVATION_CHECKS_MET' && canonicalJson(shadow) === canonicalJson(proof.epoch_audit) &&
      canonicalJson(predictionObservationService.shadowStats(modelId,targets)) === canonicalJson(proof.per_target));
  } else {
    requireFact(frozenBy.userId !== DATA_ENGINE_USER_ID && assessedBy.userId !== DATA_ENGINE_USER_ID);
  }
  const validations = formalGates.map(gate => {
    const fact = db.prepare(`SELECT id,executed_by_user_id,executed_by,executed_at,metrics_json,pass,dataset_snapshot_id
      FROM model_validation_runs WHERE model_registry_id=? AND validation_type=?
      ORDER BY executed_at DESC,rowid DESC LIMIT 1`).get(modelId,gate) as Facts|undefined;
    requireFact(fact && named(fact.id) && named(fact.executed_by) && fact.pass === 1 && instant(fact.executed_at) <= at);
    const saved = objectFact(metrics[gate]), original = objectFact(fact.metrics_json);
    requireFact(canonicalJson(saved) === canonicalJson({...original,evidence_reference:fact.dataset_snapshot_id,
      executed_at:fact.executed_at,executed_by_user_id:fact.executed_by_user_id,authorized_validation_fact:true,
      derivation_source:'SERVER_DB_FACTS',self_review:fact.executed_by_user_id === trainer,passed:true}) &&
      saved.evidence_reference === fact.dataset_snapshot_id && named(fact.dataset_snapshot_id) &&
      saved.authorized_validation_fact === true && saved.executed_by_user_id === fact.executed_by_user_id &&
      saved.executed_at === fact.executed_at && saved.passed === true && saved.derivation_source === 'SERVER_DB_FACTS');
    const record = audit('MODEL_VALIDATION_RUN_RECORDED','model_validation_runs',fact.id,fact.executed_by);
    requireFact(record.detail.model_registry_id === modelId && record.detail.process_code === pc &&
      record.detail.validation_type === gate && record.detail.dataset_snapshot_id === fact.dataset_snapshot_id && record.detail.pass === true);
    const actor = authority(db,audit,modelId,fact.executed_by_user_id,fact.executed_by,'VALIDATE',instant(fact.executed_at));
    if (engine) {
      requireFact(actor.userId === DATA_ENGINE_USER_ID && fact.dataset_snapshot_id === sha &&
        positive(original.engine_run_id) && original.engine_run_id === saved.engine_run_id &&
        mlEngineRunRepository.receiptCoversModel(original.engine_run_id,modelId,pc));
      const receipt = mlEngineRunRepository.getRun(original.engine_run_id);
      requireFact(receipt && ((receipt.status === 'SUCCEEDED' && receipt.finished_at) ||
        (issuing && receipt.id === engineRunId && receipt.status === 'RUNNING')));
    } else requireFact(actor.userId !== DATA_ENGINE_USER_ID && !('engine_run_id' in original));
    return {gate, id:fact.id, auditId:record.id, actor, digest:semanticSha256Hex('r54.validation.v1',{fact,hash:record.hash})};
  });
  const labels = objectFact(recorded.verified_labels_by_target) as Record<string,number>;
  const ledger = qualificationLedgerDigest(db,epoch,q.qualified_at,targets,engine,labels);
  const {batchFacts,materialFacts} = batchReadiness(db,pc);
  const first = Date.parse(batchFacts.first_time ?? ''), last = Date.parse(batchFacts.last_time ?? '');
  requireFact(readinessFailures(thresholds as unknown as DataReadinessCriteria,{
    real_independent_production_data:batchFacts.n > 0, independent_batch_count:batchFacts.n,
    time_span_days:(last-first)/86_400_000, raw_material_domain_count:materialFacts.n,
    operating_domain_count:batchFacts.operating_domains, verified_labels_by_target:labels,
    observed_ood_rate:recorded.observed_ood_rate as number,
  }).length === 0);
  const key = {format:1,epoch,modelVersion:m.model_version,trainingId:m.training_run_evidence_id,evidence:m.evidence_sha256,
    qualificationId,assessedBy,frozenBy,startedId:started.id,registeredId:registered.id,freezeId:freeze.id,preregistrationId,admissionId,engineRunId,validations,ledger,
    digest:semanticSha256Hex('r54.qualification.v1',{q,c,run,trainer,entities:admission.entities,
      runtime:runtime[0],profile:securityProfileForAuthorization()})};
  return {key,m,trainer,thresholds,at,operator:q.qualified_by};
}

function issueLocalSnapshot(db: Db, modelId: number, id: string) {
  try {
    return withAuditReader(db,audit => formalSnapshot(db,audit,modelId,id).key);
  } catch {
    // 这是附加的后台可用性证据，不干预原资格评估或审批。缺项绝不在读取时补签。
    return null;
  }
}

function batchReadiness(db: Db, pc: string) {
  const batchFacts = db.prepare(`SELECT COUNT(*) AS n,MIN(start_time) AS first_time,MAX(COALESCE(end_time,start_time)) AS last_time,
    COUNT(DISTINCT product_code) AS operating_domains
    FROM production_batches WHERE process_code=? AND status='confirmed'`).get(pc) as {
      n: number; first_time: string | null; last_time: string | null; operating_domains: number;
    };
  const materialFacts = db.prepare(`SELECT COUNT(DISTINCT links.material_lot_id) AS n FROM batch_material_links links
    INNER JOIN production_batches batch ON batch.id=links.batch_id WHERE batch.process_code=? AND batch.status='confirmed'`).get(pc) as { n: number };
  return {batchFacts,materialFacts};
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
        run.training_config_json,run.training_metrics_json,registry.process_code,run.training_run_id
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
        training_run_id: string;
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
    // A human validation fact is not a substitute for the data engine's own immutable run receipt.
    const engineModel = trainerUserId === DATA_ENGINE_USER_ID;
    for (const [name, gate] of requested) {
      const reference = typeof gate?.evidence_reference === 'string' ? gate.evidence_reference.trim() : '';
      const fact = reference ? db.prepare(`SELECT metrics_json,pass,executed_at,executed_by,executed_by_user_id
        FROM model_validation_runs WHERE model_registry_id=? AND validation_type=? AND dataset_snapshot_id=?
        AND (?=0 OR executed_by_user_id=?) ORDER BY executed_at DESC,rowid DESC LIMIT 1`).get(modelId, name, reference, Number(engineModel), DATA_ENGINE_USER_ID) as {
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
    const {batchFacts,materialFacts} = batchReadiness(db,lineage.process_code);
    // V6.5 S8：只接受按 process + model + schema + capability 冻结在配置表里的
    // 服务端阈值。旧 qualification JSON 即使残留同名字段，也不能成为回退来源。
    let frozenConfig: Record<string, unknown> | null = null;
    const configurationRow = db.prepare(`SELECT id,config_version,thresholds_json
      FROM ml_readiness_configuration
      WHERE process_code=? AND model_registry_id=? AND capability='model_qualification' AND active=1
      ORDER BY created_at DESC,id DESC LIMIT 1`).get(lineage.process_code, modelId) as { id:number; config_version:string; thresholds_json?: string } | undefined;
    if (configurationRow?.thresholds_json) {
      try {
        const parsed = JSON.parse(configurationRow.thresholds_json) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) frozenConfig = parsed as Record<string, unknown>;
      } catch { frozenConfig = null; }
    }
    const frozenTargets = Array.isArray(frozenConfig?.target_fields)
      ? Array.from(new Set(frozenConfig.target_fields.map(String).filter(Boolean))) : [];
    const frozenNumber = (key: string): number => {
      const value = frozenConfig?.[key];
      return typeof value === 'number' && Number.isFinite(value) ? value : Number.NaN;
    };
    const toleranceConfig = frozenConfig?.engineering_tolerance_by_target;
    const frozenTolerances = toleranceConfig && typeof toleranceConfig === 'object' && !Array.isArray(toleranceConfig)
      ? Object.fromEntries(Object.entries(toleranceConfig as Record<string, unknown>).map(([key, value]) => [key, typeof value === 'number' ? value : Number.NaN]))
      : {};
    const frozenValid = !!frozenConfig && frozenTargets.length > 0
      && Number.isFinite(frozenNumber('min_independent_batches')) && frozenNumber('min_independent_batches') > 0
      && Number.isFinite(frozenNumber('min_time_span_days')) && frozenNumber('min_time_span_days') > 0
      && Number.isFinite(frozenNumber('min_raw_material_domains')) && frozenNumber('min_raw_material_domains') > 0
      && Number.isFinite(frozenNumber('min_operating_domains')) && frozenNumber('min_operating_domains') > 0
      && Number.isFinite(frozenNumber('min_verified_labels_per_target')) && frozenNumber('min_verified_labels_per_target') > 0
      && Number.isFinite(frozenNumber('max_ood_rate')) && frozenNumber('max_ood_rate') >= 0 && frozenNumber('max_ood_rate') <= 1
      && frozenTargets.every(t => Number.isFinite(frozenTolerances[t]) && frozenTolerances[t] > 0);
    const currentShadow = engineModel ? predictionObservationService.shadowStats(modelId, frozenTargets) : [];
    const engineLabels = new Map(currentShadow.map(r => [r.target_field_code, r.observed]));
    const labelFacts = Object.fromEntries(frozenTargets.map(target => {
      if (engineModel) return [target, engineLabels.get(target) ?? 0];
      const row = db.prepare(`SELECT COUNT(DISTINCT task_id) AS n FROM prediction_observations o
        WHERE model_registry_id=? AND target_field_code=? AND purpose='ANALYSIS'
          AND ${verifiedCaptureSql()} AND data_origin IN (${ADMITTED_ORIGIN_PLACEHOLDERS})`)
        .get(modelId, target, ...ENGINE_ADMITTED_DATA_ORIGINS) as { n: number };
      return [target, row.n];
    }));
    const first = batchFacts.first_time ? Date.parse(batchFacts.first_time) : NaN;
    const last = batchFacts.last_time ? Date.parse(batchFacts.last_time) : NaN;
    const oodMetrics = checked.find(gate => gate.name === 'OOD')?.metrics || {};
    const rawOod = oodMetrics.observed_ood_rate ?? oodMetrics.ood_rate;
    const oodRate = typeof rawOod === 'number' && rawOod >= 0 && rawOod <= 1 ? rawOod : Number.NaN;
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
      { registeredTargets: frozenConfig?.target_fields },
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
    const judged = currentShadow.reduce((n,r) => n + r.ood_judged,0);
    const outOfDomain = currentShadow.reduce((n,r) => n + r.ood_flagged,0);
    const currentOod = engineModel ? (judged ? outOfDomain/judged : Number.NaN) : oodRate;
    const serverReadiness: DataReadinessEvidence = {
      real_independent_production_data: batchFacts.n > 0,
      independent_batch_count: batchFacts.n,
      time_span_days: Number.isFinite(first) && Number.isFinite(last) ? Math.max(0, (last - first) / 86_400_000) : 0,
      raw_material_domain_count: materialFacts.n,
      operating_domain_count: batchFacts.operating_domains,
      verified_labels_by_target: labelFacts,
      observed_ood_rate: Number.isFinite(currentOod) ? currentOod : Number.POSITIVE_INFINITY,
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
    // 不改写历史验证记录。影子项可以先在 10 条时留痕，但标签满额或补齐
    // 批次/原料域时，资格必须重读此候选的当前观测，不能继承早期的绿灯。
    const currentAttempts = currentShadow.reduce((n, r) => n + r.attempts, 0);
    const currentFailed = currentShadow.reduce((n, r) => n + r.failed, 0);
    const requiredShadowCount = Math.max(SHADOW_MIN_OBSERVATIONS_PER_TARGET,frozenNumber('min_verified_labels_per_target'));
    const epochAudit = engineModel && configurationRow ? readShadowEvidenceAudit(db, {
      modelId, processCode:lineage.process_code, trainingRunId:lineage.training_run_id, datasetSha256:lineage.dataset_sha256,
      configId:configurationRow.id,configVersion:configurationRow.config_version,
    }) : null;
    const currentShadowPassed = !engineModel || (epochAudit?.state==='OBSERVATION_CHECKS_MET' && currentShadow.length > 0
      && currentShadow.every(r => r.observed >= requiredShadowCount
        && r.batches >= SHADOW_MIN_DISTINCT_BATCHES && r.with_interval === r.observed
        && r.coverage !== null && r.coverage >= frozenNumber('min_interval_coverage'))
      && currentAttempts > 0 && currentFailed / currentAttempts <= DEFAULT_CHAMPION_CRITERIA.max_shadow_failure_rate
      && judged > 0 && outOfDomain / judged <= frozenNumber('max_ood_rate'));
    if (!currentShadowPassed) missing.push('当前影子观测未满足样本、批次、区间覆盖率、失败率或超域门槛，不能沿用旧的通过记录');
    const evidenceComplete = engineeringComplete && readinessMissing.length === 0 && d1BacktestPassed && currentShadowPassed;
    const qualificationStatus: QualificationStatus = engineeringComplete
      ? (evidenceComplete ? 'QUALIFIED' : 'VALIDATED') : 'DEVELOPMENT';
    const id = randomUUID(); const now = new Date().toISOString();
    const validationMetrics = {
      ...Object.fromEntries(checked.map(gate => [gate.name, { ...gate.metrics, passed: gate.passed }])),
      ...(engineModel ? { CURRENT_SHADOW: { passed: currentShadowPassed, per_target: currentShadow, epoch_audit: epochAudit,
        failure_rate: currentAttempts ? currentFailed/currentAttempts : null,
        ood_rate: judged ? outOfDomain/judged : null, derivation_source: 'CURRENT_MODEL_SHADOW_LEDGER' } } : {}),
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
          missing_evidence: missing,
          ml_readiness_configuration: frozenValid ? frozenConfig : null,
          ml_readiness_derivation: { source: 'SERVER_DB_FACTS', readiness: serverReadiness },
        }),
        JSON.stringify(checked.find(gate => gate.name === 'OOD')?.metrics || {}), JSON.stringify(checked.find(gate => gate.name === 'SHADOW')?.metrics || {}),
        qualificationStatus === 'QUALIFIED' ? actor : null, qualificationStatus === 'QUALIFIED' ? now : null, now, now, input.actor_user_id,
      );
      const r54 = qualificationStatus === 'QUALIFIED' && productionBacktestRequired ? issueLocalSnapshot(db,modelId,id) : null;
      auditRepository.writeAuditLog({ action_code: 'MODEL_QUALIFICATION_ASSESSED', action_target_type: 'model_qualifications', action_target_uuid: id, operator_name: actor,
      detail_json: JSON.stringify({ model_registry_id: modelId, qualification_status: qualificationStatus, engineering_complete: engineeringComplete,
          evidence_complete: evidenceComplete, missing_evidence: missing, d1_backtest_required: productionBacktestRequired,
          derivation_source: 'SERVER_DB_FACTS', ...(r54 ? {r54} : {}) }) });
    });
    tx();
    return { id, model_registry_id: modelId, qualification_status: qualificationStatus, engineering_complete: engineeringComplete, evidence_complete: evidenceComplete,
      missing_evidence: missing, gate_results: {
        ...Object.fromEntries(checked.map(gate => [gate.name, gate.passed])),
        D1_BACKTEST: d1BacktestPassed,
        ...(engineModel ? {CURRENT_SHADOW:currentShadowPassed} : {}),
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
    const registry = db.prepare(`SELECT r.process_code,run.created_by_user_id
      FROM ml_model_registry r LEFT JOIN model_training_runs run ON run.id=r.training_run_evidence_id
      WHERE r.id=?`).get(modelId) as { process_code: string; created_by_user_id: number | null } | undefined;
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
    // 与 assess 同口径：演示种子与取证回环的实绩不计入已核验标签（见 ENGINE_ADMITTED_DATA_ORIGINS）。
    const isEngine = registry.created_by_user_id === DATA_ENGINE_USER_ID;
    const current = isEngine ? predictionObservationService.shadowStats(modelId,targetFields) : [];
    const observed = new Map(current.map(r => [r.target_field_code,r.observed]));
    const allActuals = db.prepare('SELECT COUNT(*) AS n FROM prediction_observations WHERE model_registry_id=? AND target_field_code=? AND actual_value IS NOT NULL');
    const excluded = `AND purpose=CASE WHEN ?=1 THEN 'SHADOW' ELSE 'ANALYSIS' END AND data_origin IN (${ADMITTED_ORIGIN_PLACEHOLDERS})`;
    const countStmt = db.prepare(`SELECT COUNT(DISTINCT task_id) AS n FROM prediction_observations o
      WHERE model_registry_id=? AND target_field_code=? AND ${verifiedCaptureSql()} ${excluded}`);
    const pendingStmt = db.prepare(`SELECT COUNT(*) AS n FROM prediction_observations
      WHERE model_registry_id=? AND target_field_code=? AND actual_value IS NULL ${excluded}`);
    const targets: QualificationTargetProgress[] = targetFields.map(target => {
      const args = [modelId, target, Number(isEngine), ...ENGINE_ADMITTED_DATA_ORIGINS];
      const verified = isEngine ? observed.get(target) ?? 0 : Number((countStmt.get(...args) as { n: number }).n || 0);
      const pending = Number((pendingStmt.get(...args) as { n: number }).n || 0);
      const notCounted = Number((allActuals.get(modelId,target) as {n:number}).n)-verified;
      return {
        target_field_code: target, verified_labels: verified, pending_observations: pending,
        // 不计入的条数要**看得见**：否则台账里有 30 行、进度却说 0，用户只会以为坏了。
        excluded_non_evidence: notCounted,
        required: requiredPerTarget,
        shortfall: requiredPerTarget == null ? null : Math.max(0, requiredPerTarget - verified),
      };
    });
    const maxOodRaw = typeof frozen?.max_ood_rate === 'number' ? frozen.max_ood_rate : NaN;
    const maxOod = Number.isFinite(maxOodRaw) && maxOodRaw >= 0 && maxOodRaw <= 1 ? maxOodRaw : null;
    const oodRow = isEngine ? undefined : db.prepare(`SELECT metrics_json,executed_at FROM model_validation_runs
      WHERE model_registry_id=? AND validation_type='OOD' ORDER BY executed_at DESC,rowid DESC LIMIT 1`)
      .get(modelId) as { metrics_json: string; executed_at: string } | undefined;
    let observedOod: number | null = null;
    let oodEvidenceAt: string | null = oodRow?.executed_at ?? null;
    if (isEngine) {
      // 自动资格和界面都依据当前模型名下、准入来源的目标观测，不采信手工验证单的数字。
      const counts=current;
      const n=counts.reduce((sum,r)=>sum+r.ood_judged,0);
      if (n>0) {
        observedOod=counts.reduce((sum,r)=>sum+r.ood_flagged,0)/n;
        const placeholders=targetFields.map(()=>'?').join(',');
        const last=db.prepare(`SELECT MAX(created_at) AS at FROM prediction_observations WHERE model_registry_id=?
          AND purpose='SHADOW' AND ood_flag IS NOT NULL AND data_origin IN (${ADMITTED_ORIGIN_PLACEHOLDERS})
          AND target_field_code IN (${placeholders})`).get(modelId,...ENGINE_ADMITTED_DATA_ORIGINS,...targetFields) as {at:string|null};
        oodEvidenceAt=last.at;
      }
    } else if (oodRow?.metrics_json) {
      try {
        const metrics = JSON.parse(oodRow.metrics_json) as Record<string, unknown>;
        for (const key of ['observed_ood_rate', 'ood_rate', 'rate']) {
          const value = metrics?.[key];
          if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1) { observedOod = value; break; }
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
      ood_evidence_at: oodEvidenceAt,
    };
  }

  /**
   * 仅供 qualifiedLocalModel 通过原生产门后、同一数据库快照内使用。
   * 评估早于审批/激活，不能提前“签发上岗”：须另外核验原审批 ID 和当前在岗审计 ID。
   */
  currentLocalReceipt(model: RegisteredModelVersion): string | null {
    const db = getDatabase();
    if (!db.inTransaction) return null;
    try {
      const q = this.latest(model.id);
      if (!q || !named(q.id) || q.qualification_status !== 'QUALIFIED' || !q.gate_results.D1_FORMAL) return null;
      return withAuditReader(db,audit => {
        const {key,m,trainer,thresholds,at,operator} = formalSnapshot(db,audit,model.id,q.id,model);
        requireFact(!m.retired_at && !m.retired_reason);
        const issued = audit('MODEL_QUALIFICATION_ASSESSED','model_qualifications',q.id,operator);
        requireFact(issued.at >= at && key.registeredId < key.freezeId && key.freezeId < issued.id &&
          key.validations.every(v => v.auditId < issued.id) && issued.detail.model_registry_id === model.id &&
          issued.detail.qualification_status === 'QUALIFIED' && issued.detail.d1_backtest_required === true &&
          canonicalJson(issued.detail.r54) === canonicalJson(key));
        const step = (code:string,action:'VALIDATE'|'APPROVE'|'ACTIVATE',id:number|null,name:string|null,time:string|null) => {
          requireFact(named(name) && positive(id));
          const row = audit(code,'ml_model_registry',model.id,name);
          const stamp = instant(time);
          // 注册表为 SQLite UTC 秒；审计为 UTC 毫秒。关联按同一模型、操作者、审计次序和动作。
          requireFact(row.at >= stamp && row.detail.review_independence === governanceService.reviewIndependence(trainer,id));
          const actor = authority(db,audit,model.id,id,name,action,row.at);
          requireFact((actor.userId === DATA_ENGINE_USER_ID) === (trainer === DATA_ENGINE_USER_ID));
          return {id:row.id,hash:row.hash,actor,stamp,detail:row.detail};
        };
        const validated = step('ML_MODEL_VALIDATED','VALIDATE',m.validated_by_user_id,m.validated_by_name,m.validated_at);
        const approved = step('ML_MODEL_APPROVED','APPROVE',m.approved_by_user_id,m.approved_by_name,m.approved_at);
        const activated = step('ML_MODEL_ACTIVATED','ACTIVATE',m.activated_by_user_id,m.activated_by_name,m.activated_at);
        requireFact(validated.id < approved.id && issued.id < approved.id && approved.id < activated.id &&
          validated.stamp <= approved.stamp && approved.stamp <= activated.stamp &&
          validated.detail.evidence_sha256 === m.evidence_sha256 && named(m.approval_note) &&
          approved.detail.note === m.approval_note && activated.detail.process_code === m.process_code &&
          activated.detail.evidence_sha256 === m.evidence_sha256 && named(activated.detail.note));
        const recent = predictionObservationService.recentCoverage(model.id,RETIRE_RECENT_OBSERVATIONS);
        if (recent.coverage !== null) requireFact(typeof thresholds.min_interval_coverage === 'number' &&
          recent.coverage >= thresholds.min_interval_coverage);
        return semanticSha256Hex('r54.active.v1',{key,issued:issued.hash,validated,approved,activated});
      });
    } catch { return null; }
  }

  latest(modelIdRaw: unknown): QualificationAssessment | null {
    const modelId = positiveId(modelIdRaw); const db = getDatabase();
    const row = db.prepare('SELECT * FROM model_qualifications WHERE model_registry_id=? ORDER BY updated_at DESC, rowid DESC LIMIT 1').get(modelId) as Record<string, unknown> | undefined;
    if (!row) return null;
    const metrics = typeof row.validation_metrics_json === 'string' ? JSON.parse(row.validation_metrics_json) as Record<string, unknown> : {};
    // Preserve the recorded D1 gate (a nonproduction waiver can pass it). Only explicit
    // production assessment evidence is eligible for the separate formal projection.
    const d1 = metrics.D1_BACKTEST as Record<string, unknown> | undefined;
    const source = d1?.training_source as Record<string, unknown> | undefined;
    const gates: Record<string, boolean> = Object.fromEntries(Object.entries(metrics)
      .filter(([,v]) => v && typeof v === 'object' && typeof (v as Record<string, unknown>).passed === 'boolean')
      .map(([key,v]) => [key, (v as {passed:boolean}).passed]));
    // A historical flag isn't a substitute for the proof in that same row. Only
    // compare with the persisted thresholds; do not join a newer epoch or re-assess.
    const consistentShadow = (): boolean => {
      type Item = Record<string, unknown>;
      const object = (x: unknown): x is Item => !!x && typeof x === 'object' && !Array.isArray(x);
      const count = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;
      const fraction = (x: unknown): x is number => typeof x === 'number' && x >= 0 && x <= 1;
      const proof = metrics.CURRENT_SHADOW, config = metrics.ml_readiness_configuration;
      if (!object(proof) || proof.passed !== true || proof.derivation_source !== 'CURRENT_MODEL_SHADOW_LEDGER'
        || !object(proof.epoch_audit) || proof.epoch_audit.state !== 'OBSERVATION_CHECKS_MET' || !object(config)) return false;
      const { target_fields: fields, min_verified_labels_per_target: labels, min_independent_batches: batches,
        min_interval_coverage: coverage, max_ood_rate: ood } = config;
      if (!Array.isArray(fields) || !fields.length || !fields.every(v => typeof v === 'string' && v && v === v.trim())
        || new Set(fields).size !== fields.length || !count(labels) || !labels || !count(batches) || !batches
        || !fraction(coverage) || !coverage || !fraction(ood)) return false;
      const index = (list: unknown, key: string): Map<string,Item> | null => {
        if (!Array.isArray(list) || list.length !== fields.length) return null;
        const byField = new Map<string,Item>();
        for (const item of list) {
          if (!object(item)) return null;
          const field = item[key];
          if (typeof field !== 'string' || byField.has(field)) return null;
          byField.set(field, item);
        }
        return byField;
      };
      const stats = index(proof.per_target, 'target_field_code'), epoch = index(proof.epoch_audit.targets, 'field');
      if (!stats || !epoch) return false;
      let attempted = 0, failed = 0, judged = 0, flagged = 0;
      for (const field of fields) {
        const s = stats.get(field), e = epoch.get(field);
        if (!s || !e || !Array.isArray(e.gaps) || e.gaps.length || !count(e.excludedSource)
          || !count(e.pending) || !count(e.excludedCapture) || !count(s.attempts) || !count(s.failed)
          || s.attempts !== e.attempts || s.failed !== e.failed || !count(s.observed) || s.observed !== e.measured
          || s.observed < Math.max(labels, SHADOW_MIN_OBSERVATIONS_PER_TARGET)
          || s.observed + e.pending + e.excludedCapture + s.failed !== s.attempts
          || !count(s.batches) || s.batches !== e.batches || s.batches > s.observed
          || s.batches < Math.max(batches, SHADOW_MIN_DISTINCT_BATCHES)
          || s.with_interval !== s.observed || e.intervals !== s.observed
          || !count(s.covered) || s.covered > s.observed || e.covered !== s.covered
          || s.coverage !== s.covered / s.observed || e.coverage !== s.coverage || s.coverage < coverage
          || e.failureRate !== s.failed / s.attempts || e.failureRate > DEFAULT_CHAMPION_CRITERIA.max_shadow_failure_rate
          || e.oodJudged !== s.attempts - s.failed || !count(e.oodFlagged) || e.oodFlagged > e.oodJudged
          || e.oodRate !== e.oodFlagged / e.oodJudged || e.oodRate > ood) return false;
        // The SQL summary can include flags on failed predictions; the epoch
        // audit only considers successful attempts. Respect both denominators.
        if (!count(s.ood_judged) || s.ood_judged < e.oodJudged || s.ood_judged > s.attempts
          || !count(s.ood_flagged) || s.ood_flagged < e.oodFlagged
          || s.ood_flagged - e.oodFlagged > s.ood_judged - e.oodJudged) return false;
        attempted += s.attempts; failed += s.failed; judged += s.ood_judged; flagged += s.ood_flagged;
      }
      return count(attempted) && proof.failure_rate === failed / attempted
        && proof.failure_rate <= DEFAULT_CHAMPION_CRITERIA.max_shadow_failure_rate
        && proof.ood_rate === flagged / judged && proof.ood_rate <= ood;
    };
    if ('CURRENT_SHADOW' in metrics) gates.CURRENT_SHADOW = consistentShadow();
    gates.D1_FORMAL = d1?.required === true && d1.passed === true && source?.production_grade === true
      && (source.reasons === undefined || (Array.isArray(source.reasons) && source.reasons.length === 0))
      && d1.derivation_source === 'IMMUTABLE_TRAINING_RECEIPT_AND_FROZEN_THRESHOLD'
      && Array.isArray(d1.missing) && d1.missing.length === 0;
    const missing = metrics.missing_evidence;
    return { id: String(row.id), model_registry_id: modelId, qualification_status: row.qualification_status as QualificationStatus,
      engineering_complete: row.engineering_complete === 1, evidence_complete: row.evidence_complete === 1,
      missing_evidence: Array.isArray(missing) && missing.every(v => typeof v === 'string')
        ? missing : ['资格缺项清单无法核实'],
      gate_results: gates };
  }
}

export const modelQualificationService = new ModelQualificationService();
