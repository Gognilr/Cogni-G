import { createHash } from 'crypto';
import path from 'path';
import { getDatabase } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';
import { assertModelPromotionAllowed } from './runtime-mode-service';
import { trainingEnvironmentFingerprint, TrainingEnvironmentFingerprint } from './training-environment-fingerprint';
import { GovernanceError, governanceService } from './governance-service';

export type ModelRegistryStatus = 'candidate' | 'validated' | 'approved' | 'active' | 'retired';

export interface ModelRegistryActor {
  userId: number;
  name: string;
  role: 'admin' | 'operator';
}

export interface RegisteredModelVersion {
  id: number;
  model_version: string;
  process_code: string;
  training_run_evidence_id: number;
  training_run_id: string;
  dataset_sha256: string;
  evidence_sha256: string;
  training_metrics_json: string;
  validation_json: string;
  artifact_paths_json: string;
  status: ModelRegistryStatus;
  created_by_user_id: number | null;
  created_by_name: string;
  created_at: string;
  validated_by_user_id: number | null;
  validated_by_name: string | null;
  validated_at: string | null;
  approved_by_user_id: number | null;
  approved_by_name: string | null;
  approved_at: string | null;
  approval_note: string | null;
  activated_by_user_id: number | null;
  activated_by_name: string | null;
  activated_at: string | null;
  retired_at: string | null;
  retired_reason: string | null;
}

// V6.0 Q1：训练证据来源从 experiment_training_jobs 迁到通用 model_training_runs。
// evidence.job 仍沿用 job 属性名（保持 model-card-service 等消费方零改动），其结构即训练证据行。
interface TrainingRunReceipt {
  id: number; process_code: string; status: string;
  created_by_user_id?: number | null;
  lineage_status?: 'active' | 'stale' | 'revoked';
  lineage_invalidation_reason?: string | null;
  /** v42 列，A1 生产模式晋级门据此判定证据来源（LOCAL_TRAINING / IMPORTED_MODEL / LEGACY_MIGRATED）*/
  source_type?: string | null; source_reference?: string | null;
  dataset_snapshot_json: string; dataset_sha256: string; validation_json: string | null;
  training_config_json: string | null; training_run_id: string | null;
  training_metrics_json: string | null; artifact_paths_json: string | null;
}

export interface VerifiedModelEvidence {
  job: TrainingRunReceipt;
  metrics: Record<string, unknown>;
  validation: Record<string, unknown>;
  artifacts: Record<string, unknown>;
  trainingEnvironment: TrainingEnvironmentFingerprint;
  evidenceSha256: string;
  modelVersion: string;
}

function parseObject(value: string | null, field: string): Record<string, unknown> {
  if (!value) throw new Error(`${field} 缺失，不能注册模型`);
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    return parsed as Record<string, unknown>;
  } catch {
    throw new Error(`${field} 不是合法对象，不能注册模型`);
  }
}

function isAbsoluteArtifactPath(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
    && (path.posix.isAbsolute(value) || path.win32.isAbsolute(value));
}

function assertArtifacts(value: Record<string, unknown>): void {
  if (!isAbsoluteArtifactPath(value.snapshot_path)) throw new Error('制品收据缺少绝对 snapshot_path');
  const paths = value.artifact_paths;
  if (!paths || typeof paths !== 'object' || Array.isArray(paths)) throw new Error('制品收据缺少 artifact_paths');
  const artifactPaths = paths as Record<string, unknown>;
  if (!isAbsoluteArtifactPath(artifactPaths.model_meta) || !isAbsoluteArtifactPath(artifactPaths.scaler)) {
    throw new Error('制品收据缺少可验证的 model_meta 或 scaler 绝对路径');
  }
  if (!Array.isArray(artifactPaths.models) || artifactPaths.models.length === 0 || !artifactPaths.models.every(isAbsoluteArtifactPath)) {
    throw new Error('制品收据缺少可验证的模型制品绝对路径');
  }
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const row = value as Record<string, unknown>;
    return `{${Object.keys(row).sort().map(key => `${JSON.stringify(key)}:${canonical(row[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function positiveId(value: unknown, name: string): number {
  const raw = String(value).trim();
  if (!/^(?:[1-9]\d*)$/.test(raw)) throw new Error(`${name} 必须是正整数`);
  const id = parseInt(raw, 10);
  if (!Number.isSafeInteger(id)) throw new Error(`${name} 必须是安全整数`);
  return id;
}

/**
 * M3：模型版本只从 M2 已完成的真实训练回执生成。
 * 版本标识是不可变证据哈希，而非训练作业号或 ML 服务临时字符串。
 */
export class ModelRegistryService {
  private trainerUserId(job: TrainingRunReceipt, registry?: RegisteredModelVersion): number {
    const id = job.created_by_user_id ?? registry?.created_by_user_id;
    if (!Number.isSafeInteger(id) || Number(id) <= 0) {
      throw new GovernanceError('GOV_TRAINER_IDENTITY_REQUIRED', '训练者身份缺失，禁止模型晋级');
    }
    return Number(id);
  }
  private verifyRun(runIdRaw: unknown): VerifiedModelEvidence {
    const runId = positiveId(runIdRaw, 'trainingRunEvidenceId');
    const db = getDatabase();
    const job = db.prepare('SELECT * FROM model_training_runs WHERE id=?').get(runId) as TrainingRunReceipt | undefined;
    if (!job) throw new Error('训练证据不存在');
    if (job.lineage_status && job.lineage_status !== 'active') {
      throw new Error(
        `训练证据已因上游数据${job.lineage_status === 'revoked' ? '撤销' : '变更'}而失效`
        + `${job.lineage_invalidation_reason ? `：${job.lineage_invalidation_reason}` : ''}，禁止注册、验证或激活模型`,
      );
    }
    // v42 起 model_training_runs.status='validated' 已合并旧表 status='validated' AND execution_status='succeeded' 两条件。
    if (job.status !== 'validated') {
      throw new Error('仅已通过数据集验证的训练证据可注册模型');
    }
    const snapshotHash = createHash('sha256').update(job.dataset_snapshot_json).digest('hex');
    if (!/^[a-f0-9]{64}$/i.test(job.dataset_sha256) || snapshotHash !== job.dataset_sha256) {
      throw new Error('训练作业的数据集哈希不可验证，注册已阻断');
    }
    if (!job.training_run_id || !job.training_config_json) throw new Error('训练作业缺少 training_run_id 或训练配置');
    const config = parseObject(job.training_config_json, 'training_config_json');
    if (!Array.isArray(config.feature_field_codes) || !Array.isArray(config.target_field_codes)
      || config.feature_field_codes.length === 0 || config.target_field_codes.length === 0) {
      throw new Error('训练配置未声明特征/目标字段，注册已阻断');
    }
    const validation = parseObject(job.validation_json, 'validation_json');
    if (validation.passed !== true || validation.dataset_sha256 !== job.dataset_sha256) {
      throw new Error('数据集验证收据与训练数据哈希不一致，注册已阻断');
    }
    const metrics = parseObject(job.training_metrics_json, 'training_metrics_json');
    const statusMetrics = metrics.status;
    if (!statusMetrics || typeof statusMetrics !== 'object' || Array.isArray(statusMetrics)) {
      throw new Error('训练收据缺少可验证的目标指标');
    }
    for (const target of config.target_field_codes) {
      const metric = (statusMetrics as Record<string, unknown>)[String(target)];
      if (!metric || typeof metric !== 'object' || Array.isArray(metric) || !Number.isFinite((metric as Record<string, unknown>).r2)) {
        throw new Error(`训练收据缺少目标字段 ${String(target)} 的有限 R² 指标`);
      }
      // V6.6 R55 验收口径：模型必须胜过均值基线才允许上线。
      // R² ≤ 0 意味着它比"永远预测训练集均值"还差——这种模型不该进注册、晋级、
      // 激活中的任何一步。判据在训练侧计算并公布（metrics.acceptance），阻断在这里，
      // 因为注册/晋级/激活才是"上线"这个动作本身。
      const r2 = Number((metric as Record<string, unknown>).r2);
      if (!(r2 > 0)) {
        throw new Error(
          `目标字段 ${String(target)} 的 CV R²=${r2} 未能胜过均值基线（验收口径要求 R² > 0），`
          + '模型注册/晋级已阻断：R² ≤ 0 表示预测不如直接取训练集均值',
        );
      }
    }
    const version = metrics.version;
    if (!version || typeof version !== 'object' || Array.isArray(version)) throw new Error('训练指标缺少训练版本收据');
    const versionRow = version as Record<string, unknown>;
    if (versionRow.training_run_id !== job.training_run_id || !Number.isInteger(versionRow.version_id) || Number(versionRow.version_id) <= 0) {
      throw new Error('训练版本收据与 training_run_id 不匹配，注册已阻断');
    }
    if (!Number.isInteger(versionRow.sample_count) || Number(versionRow.sample_count) <= 0
      || !Number.isInteger(versionRow.target_count) || Number(versionRow.target_count) !== config.target_field_codes.length) {
      throw new Error('训练版本收据缺少可验证的样本量或目标数');
    }
    const artifacts = parseObject(job.artifact_paths_json, 'artifact_paths_json');
    assertArtifacts(artifacts);
    if (versionRow.snapshot_path !== artifacts.snapshot_path || canonical(versionRow.artifact_paths) !== canonical(artifacts.artifact_paths)) {
      throw new Error('训练版本收据与持久化制品路径不一致，注册已阻断');
    }
    const trainingEnvironment = trainingEnvironmentFingerprint();
    const evidenceSha256 = createHash('sha256').update(canonical({
      process_code: job.process_code, training_run_id: job.training_run_id, dataset_sha256: job.dataset_sha256,
      training_config: config, validation, metrics, artifacts, training_environment: trainingEnvironment,
    })).digest('hex');
    return { job, metrics, validation, artifacts, trainingEnvironment, evidenceSha256, modelVersion: `m3-${job.process_code}-${evidenceSha256.slice(0, 16)}` };
  }

  list(processCode?: unknown): RegisteredModelVersion[] {
    const code = processCode == null ? '' : String(processCode).trim();
    const db = getDatabase();
    return (code
      ? db.prepare('SELECT * FROM ml_model_registry WHERE process_code=? ORDER BY id DESC').all(code)
      : db.prepare('SELECT * FROM ml_model_registry ORDER BY id DESC').all()) as RegisteredModelVersion[];
  }

  /**
   * 供模型卡/发布门复用的证据核验入口。
   * 不能只相信 registry 中的 model_version 字符串：每次读取都重新核对训练作业、
   * 数据集 Hash、训练回执与制品路径，任一漂移即拒绝生成对外结论。
   */
  verifyRegisteredModel(modelIdRaw: unknown): { registry: RegisteredModelVersion; evidence: VerifiedModelEvidence } {
    const id = positiveId(modelIdRaw, 'modelId');
    const db = getDatabase();
    const registry = db.prepare('SELECT * FROM ml_model_registry WHERE id=?').get(id) as RegisteredModelVersion | undefined;
    if (!registry) throw new Error('模型注册记录不存在');
    const evidence = this.verifyRun(registry.training_run_evidence_id);
    if (registry.evidence_sha256 !== evidence.evidenceSha256
      || registry.model_version !== evidence.modelVersion
      || registry.dataset_sha256 !== evidence.job.dataset_sha256
      || registry.training_run_id !== evidence.job.training_run_id) {
      throw new Error('模型注册证据已漂移，禁止生成模型卡或发布结论');
    }
    return { registry, evidence };
  }

  registerCandidate(trainingRunEvidenceId: unknown, actor: ModelRegistryActor): RegisteredModelVersion {
    const evidence = this.verifyRun(trainingRunEvidenceId); const db = getDatabase();
    const existing = db.prepare('SELECT * FROM ml_model_registry WHERE training_run_evidence_id=?').get(evidence.job.id) as RegisteredModelVersion | undefined;
    if (existing) return existing;
    governanceService.assertAccess(
      actor,
      { action: 'CREATE', resource_type: 'MODEL_VALIDATION', resource_id: `training:${evidence.job.id}`, scope: { process_code: evidence.job.process_code } },
    );
    const tx = db.transaction(() => {
      const inserted = db.prepare(`INSERT INTO ml_model_registry
        (model_version,process_code,training_run_evidence_id,training_run_id,dataset_sha256,evidence_sha256,training_metrics_json,validation_json,artifact_paths_json,created_by_user_id,created_by_name)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
        evidence.modelVersion, evidence.job.process_code, evidence.job.id, evidence.job.training_run_id,
        evidence.job.dataset_sha256, evidence.evidenceSha256, JSON.stringify(evidence.metrics),
        JSON.stringify(evidence.validation), JSON.stringify(evidence.artifacts), actor.userId, actor.name,
      );
      const id = Number(inserted.lastInsertRowid);
      auditRepository.writeAuditLog({ action_code: 'ML_MODEL_REGISTERED', action_target_type: 'ml_model_registry', action_target_id: id, operator_name: actor.name,
        detail_json: JSON.stringify({ training_run_evidence_id: evidence.job.id, training_run_id: evidence.job.training_run_id, evidence_sha256: evidence.evidenceSha256 }) });
      return id;
    });
    const id = tx();
    const row = db.prepare('SELECT * FROM ml_model_registry WHERE id=?').get(id) as RegisteredModelVersion;
    return row;
  }

  validate(modelIdRaw: unknown, actor: ModelRegistryActor): RegisteredModelVersion {
    const id = positiveId(modelIdRaw, 'modelId'); const db = getDatabase();
    const current = db.prepare('SELECT * FROM ml_model_registry WHERE id=?').get(id) as RegisteredModelVersion | undefined;
    if (!current) throw new Error('模型注册记录不存在');
    if (current.status !== 'candidate') throw new Error('仅 candidate 模型可执行验证');
    const evidence = this.verifyRun(current.training_run_evidence_id);
    if (current.evidence_sha256 !== evidence.evidenceSha256 || current.model_version !== evidence.modelVersion) throw new Error('模型注册证据已漂移，禁止验证');
    governanceService.assertDifferentActors(this.trainerUserId(evidence.job, current), actor.userId,
      'GOV_TRAINER_VALIDATOR_SEPARATION', '模型训练者不得验证自己的模型');
    governanceService.assertResourceAccess(actor, { action: 'VALIDATE', resource_type: 'MODEL_VALIDATION', resource_id: String(id) });
    db.transaction(() => {
      const changed = db.prepare(`UPDATE ml_model_registry SET status='validated',validated_by_user_id=?,validated_by_name=?,validated_at=datetime('now') WHERE id=? AND status='candidate'`)
        .run(actor.userId, actor.name, id);
      if (changed.changes !== 1) throw new Error('模型状态已被并发修改');
      auditRepository.writeAuditLog({ action_code: 'ML_MODEL_VALIDATED', action_target_type: 'ml_model_registry', action_target_id: id, operator_name: actor.name,
        detail_json: JSON.stringify({ evidence_sha256: current.evidence_sha256 }) });
    })();
    const row = db.prepare('SELECT * FROM ml_model_registry WHERE id=?').get(id) as RegisteredModelVersion;
    return row;
  }

  /** V6.0 A1（A-01③）：取该注册记录背后的训练证据行，供生产模式晋级门判定"是否测试模型"。 */
  private evidenceRowOf(modelId: number): TrainingRunReceipt | undefined {
    const db = getDatabase();
    const reg = db.prepare('SELECT training_run_evidence_id FROM ml_model_registry WHERE id=?').get(modelId) as { training_run_evidence_id: number } | undefined;
    if (!reg) return undefined;
    return db.prepare('SELECT * FROM model_training_runs WHERE id=?').get(reg.training_run_evidence_id) as TrainingRunReceipt | undefined;
  }

  approve(modelIdRaw: unknown, note: unknown, actor: ModelRegistryActor): RegisteredModelVersion {
    const id = positiveId(modelIdRaw, 'modelId'); const memo = String(note ?? '').trim();
    if (!memo) throw new Error('模型审批必须填写审批意见');
    const current = getDatabase().prepare('SELECT * FROM ml_model_registry WHERE id=?')
      .get(id) as RegisteredModelVersion | undefined;
    if (!current) throw new Error('模型注册记录不存在');
    const evidence = this.verifyRun(current.training_run_evidence_id);
    governanceService.assertDifferentActors(this.trainerUserId(evidence.job, current), actor.userId,
      'GOV_TRAINER_APPROVER_SEPARATION', '模型训练者不得审批自己的模型');
    governanceService.assertResourceAccess(actor, { action: 'APPROVE', resource_type: 'MODEL_VALIDATION', resource_id: String(id) });
    // A-01③：生产模式下测试模型不得取得发布资格（Qualified）。非生产模式行为不变。
    assertModelPromotionAllowed(this.evidenceRowOf(id), 'approve');
    const db = getDatabase();
    db.transaction(() => {
      const changed = db.prepare(`UPDATE ml_model_registry SET status='approved',approved_by_user_id=?,approved_by_name=?,approved_at=datetime('now'),approval_note=? WHERE id=? AND status='validated'`)
        .run(actor.userId, actor.name, memo, id);
      if (changed.changes !== 1) throw new Error('仅 validated 模型可审批，或模型状态已变更');
      auditRepository.writeAuditLog({ action_code: 'ML_MODEL_APPROVED', action_target_type: 'ml_model_registry', action_target_id: id, operator_name: actor.name, detail_json: JSON.stringify({ note: memo }) });
    })();
    const row = db.prepare('SELECT * FROM ml_model_registry WHERE id=?').get(id) as RegisteredModelVersion;
    return row;
  }

  activate(modelIdRaw: unknown, note: unknown, actor: ModelRegistryActor, rollback = false): RegisteredModelVersion {
    const id = positiveId(modelIdRaw, 'modelId'); const memo = String(note ?? '').trim();
    if (!memo) throw new Error(rollback ? '模型回滚必须填写原因' : '模型激活必须填写发布说明');
    const db = getDatabase();
    const current = db.prepare('SELECT * FROM ml_model_registry WHERE id=?').get(id) as RegisteredModelVersion | undefined;
    if (!current) throw new Error('模型注册记录不存在');
    const allowed = rollback ? ['approved', 'retired'] : ['approved'];
    if (!allowed.includes(current.status)) throw new Error(rollback ? '仅 approved 或 retired 模型可回滚' : '仅 approved 模型可激活');
    const evidence = this.verifyRun(current.training_run_evidence_id);
    if (evidence.evidenceSha256 !== current.evidence_sha256) throw new Error('模型证据已漂移，激活/回滚已阻断');
    governanceService.assertDifferentActors(this.trainerUserId(evidence.job, current), actor.userId,
      'GOV_TRAINER_ACTIVATOR_SEPARATION', '模型训练者不得激活自己的模型');
    governanceService.assertResourceAccess(actor, { action: 'ACTIVATE', resource_type: 'MODEL_VALIDATION', resource_id: String(id) });
    // A-01③：生产模式下测试模型（未验证证据 / 退役模块迁来的历史收据 / 演示合成数据集）不得被激活。
    assertModelPromotionAllowed(evidence.job, 'activate');
    const tx = db.transaction(() => {
      db.prepare(`UPDATE ml_model_registry SET status='retired',retired_at=datetime('now'),retired_reason=?
        WHERE process_code=? AND status='active' AND id<>?`).run(rollback ? `rollback:${memo}` : `replaced:${memo}`, current.process_code, id);
      const changed = db.prepare(`UPDATE ml_model_registry SET status='active',activated_by_user_id=?,activated_by_name=?,activated_at=datetime('now'),retired_at=NULL,retired_reason=NULL WHERE id=? AND status IN ('approved','retired')`)
        .run(actor.userId, actor.name, id);
      if (changed.changes !== 1) throw new Error('模型状态已被并发修改');
      auditRepository.writeAuditLog({ action_code: rollback ? 'ML_MODEL_ROLLED_BACK' : 'ML_MODEL_ACTIVATED', action_target_type: 'ml_model_registry', action_target_id: id, operator_name: actor.name,
        detail_json: JSON.stringify({ process_code: current.process_code, note: memo, evidence_sha256: current.evidence_sha256 }) });
    });
    tx();
    const row = db.prepare('SELECT * FROM ml_model_registry WHERE id=?').get(id) as RegisteredModelVersion;
    return row;
  }
}

export const modelRegistryService = new ModelRegistryService();
