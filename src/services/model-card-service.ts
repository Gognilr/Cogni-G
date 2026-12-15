import { createHash } from 'crypto';
import fs from 'fs';
import { getDatabase } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';
import { ModelRegistryActor, modelRegistryService, RegisteredModelVersion } from './model-registry-service';
import { assessProductionBacktest } from './ml-production-backtest';

export interface ModelCard {
  id: number;
  model_registry_id: number;
  model_version: string;
  process_code: string;
  card_json: string;
  card_sha256: string;
  industrial_validation_json: string;
  generated_by_user_id: number | null;
  generated_by_name: string;
  generated_at: string;
  updated_at: string;
}

type JsonObject = Record<string, unknown>;

function objectOf(value: unknown, field: string): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${field} 必须是对象`);
  return value as JsonObject;
}

function parseObject(value: string | null | undefined, field: string): JsonObject {
  if (!value) return {};
  try { return objectOf(JSON.parse(value), field); }
  catch { throw new Error(`${field} 不是合法对象`); }
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const row = value as JsonObject;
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

function finiteNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${field} 必须是有限数值`);
  return value;
}

function rangesFromSnapshot(snapshot: JsonObject, fields: unknown): JsonObject {
  const wanted = new Set((Array.isArray(fields) ? fields : []).filter((value): value is string => typeof value === 'string' && value.length > 0));
  const ranges = new Map<string, { min: number; max: number; count: number }>();
  const measurements = Array.isArray(snapshot.measurements) ? snapshot.measurements : [];
  for (const measurement of measurements) {
    if (!measurement || typeof measurement !== 'object' || Array.isArray(measurement)) continue;
    const row = measurement as JsonObject;
    const code = typeof row.field_code === 'string' ? row.field_code : '';
    const value = row.value_number;
    if (!wanted.has(code) || typeof value !== 'number' || !Number.isFinite(value)) continue;
    const current = ranges.get(code);
    ranges.set(code, current ? { min: Math.min(current.min, value), max: Math.max(current.max, value), count: current.count + 1 } : { min: value, max: value, count: 1 });
  }
  return Object.fromEntries([...wanted].map(code => [code, ranges.get(code) || { status: '未从训练快照提取到有限数值' }]));
}

function metricSummary(metrics: JsonObject, targets: unknown): JsonObject {
  const status = metrics.status && typeof metrics.status === 'object' && !Array.isArray(metrics.status) ? metrics.status as JsonObject : {};
  const result: JsonObject = {};
  for (const target of Array.isArray(targets) ? targets : []) {
    const key = String(target);
    const metric = status[key] && typeof status[key] === 'object' && !Array.isArray(status[key]) ? status[key] as JsonObject : {};
    const summary: JsonObject = {};
    for (const name of ['r2', 'mae', 'rmse', 'mape', 'cv_r2', 'std']) {
      if (typeof metric[name] === 'number' && Number.isFinite(metric[name])) summary[name] = metric[name];
    }
    result[key] = Object.keys(summary).length ? summary : { status: '训练收据未报告该目标的可用误差指标' };
  }
  return result;
}

function modelCardEvidence(artifacts: JsonObject, trainingRunId: string, targets: unknown, modelId: number): JsonObject {
  const metaPath = artifacts.artifact_paths && typeof artifacts.artifact_paths === 'object' && !Array.isArray(artifacts.artifact_paths)
    ? (artifacts.artifact_paths as JsonObject).model_meta : null;
  if (typeof metaPath !== 'string' || !fs.existsSync(metaPath)) return { status: 'unavailable', reason: '模型制品缺少可读取的训练元数据；不从聚合指标补造图证据' };
  try {
    const meta = parseObject(fs.readFileSync(metaPath, 'utf8'), 'model_meta');
    if (meta.training_run_id !== trainingRunId) return { status: 'unavailable', reason: '当前模型制品已不属于该训练回执；拒绝混用图证据' };
    const evidence = meta.model_card_evidence;
    if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) return { status: 'unavailable', reason: '此训练版本未生成独立评估证据；请重新训练' };
    const db = getDatabase();
    const qualification = db.prepare('SELECT engineering_tolerance_json FROM model_qualifications WHERE model_registry_id=? ORDER BY updated_at DESC,rowid DESC LIMIT 1').get(modelId) as { engineering_tolerance_json?: string } | undefined;
    const tolerances = qualification?.engineering_tolerance_json ? parseObject(qualification.engineering_tolerance_json, 'engineering_tolerance_json') : {};
    const perTarget: JsonObject = {};
    for (const target of Array.isArray(targets) ? targets : []) {
      const key = String(target); const item = (evidence as JsonObject)[key];
      if (!item || typeof item !== 'object' || Array.isArray(item)) { perTarget[key] = { status: 'unavailable', reason: '该目标没有独立评估证据' }; continue; }
      const row = { ...(item as JsonObject) };
      const skill = row.skill_score;
      const tolerance = tolerances[key];
      if (skill && typeof skill === 'object' && !Array.isArray(skill) && typeof (skill as JsonObject).model_mae === 'number') {
        (row as JsonObject).error_allowable_ratio = typeof tolerance === 'number' && Number.isFinite(tolerance) && tolerance > 0
          ? { available: true, model_mae: (skill as JsonObject).model_mae, allowable_deviation: tolerance, ratio: (skill as JsonObject).model_mae as number / tolerance }
          : { available: false, reason: '未找到该模型最新资格快照中的工程允许偏差' };
      }
      perTarget[key] = row;
    }
    return { status: 'available', source: 'training_meta_oof_evaluation', targets: perTarget };
  } catch (error) { return { status: 'unavailable', reason: `模型卡评估工件不可核验：${(error as Error).message}` }; }
}

function validationRecord(raw: unknown): JsonObject {
  const row = objectOf(raw, '工业验证记录');
  const reference = typeof row.evidence_reference === 'string' ? row.evidence_reference.trim() : '';
  const validationType = typeof row.validation_type === 'string' ? row.validation_type.trim() : '';
  if (!reference || !validationType) throw new Error('工业验证记录必须包含 validation_type 与 evidence_reference');
  const sampleCount = finiteNumber(row.sample_count, '工业验证 sample_count');
  if (!Number.isInteger(sampleCount) || sampleCount <= 0) throw new Error('工业验证 sample_count 必须是正整数');
  const result = row.result;
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('工业验证 result 必须是对象');
  const oodCoverage = row.ood_coverage;
  if (!oodCoverage || typeof oodCoverage !== 'object' || Array.isArray(oodCoverage)) throw new Error('工业验证 ood_coverage 必须是对象');
  return { validation_type: validationType, evidence_reference: reference, sample_count: sampleCount, result, ood_coverage: oodCoverage };
}

/** M6：模型卡只由 M3 注册表的可重复核验收据生成；本地功能测试永不等价于现场验证。 */
export class ModelCardService {
  private cardPayload(modelId: unknown, industrialValidation: JsonObject): { registry: RegisteredModelVersion; payload: JsonObject } {
    const { registry, evidence } = modelRegistryService.verifyRegisteredModel(modelId);
    const config = evidence.metrics && evidence.job.training_config_json ? parseObject(evidence.job.training_config_json, 'training_config_json') : {};
    const snapshot = parseObject(evidence.job.dataset_snapshot_json, 'dataset_snapshot_json');
    const version = evidence.metrics.version && typeof evidence.metrics.version === 'object' && !Array.isArray(evidence.metrics.version) ? evidence.metrics.version as JsonObject : {};
    const thresholdRow = getDatabase().prepare(`SELECT thresholds_json FROM ml_readiness_configuration
      WHERE process_code=? AND model_registry_id=? AND capability='model_qualification' AND active=1
      ORDER BY created_at DESC,id DESC LIMIT 1`).get(registry.process_code, registry.id) as { thresholds_json?: string } | undefined;
    let thresholds: JsonObject = {};
    try { thresholds = parseObject(thresholdRow?.thresholds_json || '{}', 'thresholds_json'); }
    catch { thresholds = {}; }
    const minIntervalCoverage = thresholds.min_interval_coverage ?? null;
    const productionBacktest = assessProductionBacktest(evidence.metrics, config.target_field_codes, minIntervalCoverage,
      { registeredTargets: thresholds.target_fields });
    const hasIndustrialEvidence = Object.keys(industrialValidation).length > 0;
    const limitations = [
      '功能测试、训练收据或本地回归测试不能替代独立验证集或现场工况回放。',
      '模型仅适用于登记的 process_code 和训练数据范围；超出范围必须按 OOD/人工复核流程处理。',
      ...(hasIndustrialEvidence ? ['工业验证记录由本地用户录入，发布前仍须由具备权限的人员核验原始证据并签审辅助决策边界。'] : ['源码中未发现明确证据：该模型的独立验证集、现场回放、误报漏报统计及恢复演练。']),
    ];
    const readinessBlockers = [
      ...(registry.status === 'approved' || registry.status === 'active' ? [] : [`模型注册状态为 ${registry.status}，尚未完成审批。`]),
      ...(hasIndustrialEvidence ? [] : ['源码中未发现明确证据：现场工业验证；生产就绪与发布结论已阻断。']),
      '生产发布需要用户持有的现场确认；仓库内测试不可自动生成生产发布结论。',
    ];
    return {
      registry,
      payload: {
        schema_version: 1,
        card_type: 'industrial_ml_model_card',
        model_registry_id: registry.id,
        model_version: registry.model_version,
        evidence_sha256: registry.evidence_sha256,
        applicable_process: { process_code: registry.process_code, boundary: '仅限登记工艺及以下训练数值范围' },
        training: {
          dataset_sha256: registry.dataset_sha256,
          training_run_id: registry.training_run_id,
          sample_count: version.sample_count ?? null,
          feature_ranges: rangesFromSnapshot(snapshot, config.feature_field_codes),
          target_ranges: rangesFromSnapshot(snapshot, config.target_field_codes),
        },
        validation: {
          dataset_receipt: evidence.validation,
          training_metric_error: metricSummary(evidence.metrics, config.target_field_codes),
          d1_production_backtest: productionBacktest,
          independent_validation: hasIndustrialEvidence ? industrialValidation : { status: '源码中未发现明确证据' },
        },
        model_card_evaluation: modelCardEvidence(evidence.artifacts, registry.training_run_id, config.target_field_codes, registry.id),
        ood_coverage: hasIndustrialEvidence ? industrialValidation.ood_coverage : { status: '源码中未发现明确证据：训练收据未记录 OOD 覆盖统计' },
        known_limitations: limitations,
        approval: {
          status: registry.status,
          approved_by_name: registry.approved_by_name,
          approved_at: registry.approved_at,
          approval_note: registry.approval_note,
        },
        // 即便本地登记了现场证据索引，也只能进入 Q2 人工核验，不能由代码宣布“生产就绪”。
        production_readiness: {
          allowed: false,
          conclusion: hasIndustrialEvidence ? 'requires_Q2_human_confirmation' : 'blocked',
          blockers: readinessBlockers,
        },
      },
    };
  }

  generate(modelId: unknown, actor: ModelRegistryActor): ModelCard {
    const id = positiveId(modelId, 'modelId'); const db = getDatabase();
    const existing = db.prepare('SELECT * FROM ml_model_cards WHERE model_registry_id=?').get(id) as ModelCard | undefined;
    const industrialValidation = existing ? parseObject(existing.industrial_validation_json, 'industrial_validation_json') : {};
    const { registry, payload } = this.cardPayload(id, industrialValidation);
    const cardJson = canonical(payload); const cardSha256 = createHash('sha256').update(cardJson).digest('hex');
    const tx = db.transaction(() => {
      if (existing) {
        db.prepare(`UPDATE ml_model_cards SET model_version=?,process_code=?,card_json=?,card_sha256=?,generated_by_user_id=?,generated_by_name=?,updated_at=datetime('now') WHERE id=?`).run(
          registry.model_version, registry.process_code, cardJson, cardSha256, actor.userId, actor.name, existing.id,
        );
        return existing.id;
      }
      return Number(db.prepare(`INSERT INTO ml_model_cards (model_registry_id,model_version,process_code,card_json,card_sha256,industrial_validation_json,generated_by_user_id,generated_by_name)
        VALUES (?,?,?,?,?,?,?,?)`).run(id, registry.model_version, registry.process_code, cardJson, cardSha256, '{}', actor.userId, actor.name).lastInsertRowid);
    });
    const cardId = tx(); const card = db.prepare('SELECT * FROM ml_model_cards WHERE id=?').get(cardId) as ModelCard;
    auditRepository.writeAuditLog({ action_code: 'ML_MODEL_CARD_GENERATED', action_target_type: 'ml_model_cards', action_target_id: cardId, operator_name: actor.name,
      detail_json: JSON.stringify({ model_registry_id: id, model_version: registry.model_version, card_sha256: cardSha256 }) });
    return card;
  }

  get(modelId: unknown): ModelCard | null {
    const id = positiveId(modelId, 'modelId');
    return (getDatabase().prepare('SELECT * FROM ml_model_cards WHERE model_registry_id=?').get(id) as ModelCard | undefined) || null;
  }

  recordIndustrialValidation(modelId: unknown, raw: unknown, actor: ModelRegistryActor): ModelCard {
    const id = positiveId(modelId, 'modelId'); const evidence = validationRecord(raw); const db = getDatabase();
    // 先证明这确实是 M3 可复核制品，再允许关联外部证据索引。
    modelRegistryService.verifyRegisteredModel(id);
    const card = this.get(id);
    if (!card) throw new Error('请先生成模型卡，再登记工业验证证据');
    const record = { ...evidence, recorded_by_user_id: actor.userId, recorded_by_name: actor.name, recorded_at: new Date().toISOString(), evidence_status: 'recorded_not_automatically_verified' };
    db.prepare(`UPDATE ml_model_cards SET industrial_validation_json=?,updated_at=datetime('now') WHERE model_registry_id=?`).run(JSON.stringify(record), id);
    auditRepository.writeAuditLog({ action_code: 'ML_MODEL_INDUSTRIAL_VALIDATION_RECORDED', action_target_type: 'ml_model_cards', action_target_id: card.id, operator_name: actor.name,
      detail_json: JSON.stringify({ model_registry_id: id, evidence_reference: evidence.evidence_reference, validation_type: evidence.validation_type }) });
    return this.generate(id, actor);
  }

  releaseGate(modelId: unknown): JsonObject {
    const id = positiveId(modelId, 'modelId'); const card = this.get(id);
    if (!card) return { allowed: false, conclusion: 'blocked', blockers: ['尚未生成模型卡，无法形成发布结论。'] };
    const payload = parseObject(card.card_json, 'card_json');
    const readiness = payload.production_readiness;
    if (!readiness || typeof readiness !== 'object' || Array.isArray(readiness)) throw new Error('模型卡缺少生产就绪门信息');
    return readiness as JsonObject;
  }
}

export const modelCardService = new ModelCardService();
