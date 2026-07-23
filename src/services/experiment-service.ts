import { getDatabase } from '../main/database';
import { nextBusinessCode } from './business-code-service';
import { WorkflowActor, workflowService } from './workflow-service';
import { goldenBatchRepository } from '../repositories/golden-batch-repository';
import { ReviewMode, resolveReviewMode } from './review-policy-service';
import { createHash } from 'crypto';
import { mlBridgeService } from './ml-bridge-service';

export type ExperimentStatus = 'draft' | 'in_progress' | 'completed' | 'void';

export interface ExperimentRecord {
  id: number;
  code: string;
  title: string;
  process_code: string;
  status: ExperimentStatus;
  owner_user_id: number | null;
  owner_name: string | null;
  linked_task_id: number | null;
  linked_doe_campaign_id: number | null;
  linked_doe_run_id: number | null;
  linked_scaleup_run_id: number | null;
  linked_batch_code: string | null;
  protocol_name: string | null;
  protocol_version: string | null;
  protocol_snapshot_json: string | null;
  acceptance_criteria_json: string | null;
  acceptance_result_json: string | null;
  deviation_json: string | null;
  method_version: string | null;
  instrument_calibration_status: string | null;
  started_at: string | null;
  completed_at: string | null;
  void_reason: string | null;
  created_at: string;
  updated_at: string | null;
}

export interface ExperimentSample {
  id: number;
  experiment_id: number;
  sample_code: string;
  parent_sample_id: number | null;
  batch_code: string | null;
  sample_type: string | null;
  collected_at: string | null;
  collected_by: string | null;
  storage_condition: string | null;
  status: 'active' | 'consumed' | 'void';
  created_at: string;
}

export interface ExperimentMeasurement {
  id: number;
  experiment_id: number;
  sample_id: number | null;
  field_code: string;
  value_number: number | null;
  value_text: string | null;
  unit: string | null;
  method_code: string | null;
  method_version: string | null;
  instrument_code: string | null;
  reagent_lot: string | null;
  measured_at: string | null;
  measured_by_user_id: number | null;
  measured_by_name: string | null;
  source_task_id: number | null;
  source_measurement_type: 'experiment_measurement' | 'task_metric' | 'scaleup_actual' | null;
  source_measurement_id: number | null;
  status: 'valid' | 'void';
  reviewed_by_user_id: number | null;
  reviewed_by_name: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  review_mode: ReviewMode | null;
  created_at: string;
}

export type ExperimentCandidateType = 'golden_batch_candidate' | 'model_calibration_candidate';
export type ExperimentCandidateStatus = 'pending' | 'confirmed' | 'rejected';

export interface ExperimentFeedbackCandidate {
  id: number;
  experiment_id: number;
  candidate_type: ExperimentCandidateType;
  status: ExperimentCandidateStatus;
  reason: string;
  created_by_user_id: number | null;
  created_by_name: string;
  created_at: string;
  decided_by_user_id: number | null;
  decided_by_name: string | null;
  decided_at: string | null;
  decision_note: string | null;
  golden_batch_id: number | null;
  /** 仅表示“可供训练导出/选择”，绝不自动写入 ML 训练池。 */
  training_eligible: number;
}

export interface ExperimentAttachment {
  id: number;
  experiment_id: number;
  sample_id: number | null;
  file_name: string;
  local_path: string;
  file_sha256: string;
  mime_type: string | null;
  file_size: number | null;
  attachment_type: string | null;
  created_by: string | null;
  created_at: string;
}

export interface ExperimentDetail extends ExperimentRecord {
  samples: ExperimentSample[];
  measurements: ExperimentMeasurement[];
  attachments: ExperimentAttachment[];
  candidates: ExperimentFeedbackCandidate[];
  sample_events: ExperimentSampleEvent[];
}

export interface ExperimentSampleEvent {
  id: number; experiment_id: number; sample_id: number | null;
  event_type: 'received' | 'moved' | 'split' | 'merged' | 'consumed' | 'void';
  quantity: number | null; unit: string | null; location: string | null; related_sample_ids_json: string | null;
  reason: string | null; actor_user_id: number | null; actor_name: string; created_at: string;
}

export interface TrainingStagingItem { id: number; candidate_id: number; experiment_id: number; process_code: string; status: 'ready' | 'consumed' | 'rejected'; dataset_snapshot_json: string; dataset_sha256: string; created_at: string; consumed_at: string | null; }
/**
 * M1：这是“训练数据集验证收据”，不是模型训练结果。真实训练、制品、版本注册由后续
 * M2/M3 流程负责；在此之前 model_version 必须保持为空。
 */
export interface TrainingDatasetValidationReceipt {
  receipt_type: 'dataset_validation';
  passed: boolean;
  training_started: false;
  model_artifact: null;
  dataset_sha256: string;
  measurement_count?: number;
  validated_by: string;
  validated_at: string;
  failure_reason?: string;
}

export interface ExperimentTrainingJob {
  id: number; staging_item_id: number; process_code: string; status: 'queued' | 'running' | 'validated' | 'failed';
  dataset_snapshot_json: string; dataset_sha256: string;
  /** 仅 M3 在真实制品验证后写入；M2 绝不把 ML 服务内部编号伪装成 model_version。 */ model_version: string | null;
  validation_json: string | null; training_config_json: string | null; training_run_id: string | null;
  execution_status: 'not_started' | 'running' | 'succeeded' | 'failed';
  training_log_json: string | null; training_metrics_json: string | null; artifact_paths_json: string | null;
  failure_reason: string | null; started_at: string | null; finished_at: string | null; created_at: string;
  /** V6.0 Q1：trainingState 附带的已物化训练证据行 id（model_training_runs.id），未物化为 null。 */
  training_run_evidence_id?: number | null;
}

export interface ExperimentTrainingConfig {
  feature_field_codes: string[];
  target_field_codes: string[];
  model_type?: string;
}

interface DatasetMeasurement { sample_id?: unknown; field_code?: unknown; value_number?: unknown; }

function trainingFieldCodes(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error(`${name} 至少需要一个字段`);
  const codes = value.map(item => String(item || '').trim());
  if (codes.some(code => !/^[A-Za-z][A-Za-z0-9_]*$/.test(code))) throw new Error(`${name} 包含不合法 field_code`);
  if (new Set(codes).size !== codes.length) throw new Error(`${name} 不允许重复字段`);
  return codes;
}

function parseTrainingConfig(raw: unknown): Required<ExperimentTrainingConfig> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('训练配置不合法');
  const input = raw as Record<string, unknown>;
  const feature = trainingFieldCodes(input.feature_field_codes, 'feature_field_codes');
  const target = trainingFieldCodes(input.target_field_codes, 'target_field_codes');
  if (feature.some(code => target.includes(code))) throw new Error('特征字段与目标字段不得重叠');
  const modelType = input.model_type == null ? 'xgboost' : String(input.model_type).trim();
  if (!['xgboost', 'random_forest', 'lightgbm', 'pls'].includes(modelType)) throw new Error('model_type 不合法');
  return { feature_field_codes: feature, target_field_codes: target, model_type: modelType };
}

/** 将同一样品的已复核测量折叠为一条 ML 样本；缺任一显式字段即拒绝，不猜测特征/目标。 */
function buildTrainingSamples(snapshotJson: string, config: Required<ExperimentTrainingConfig>): Record<string, unknown>[] {
  let snapshot: { measurements?: DatasetMeasurement[] };
  try { snapshot = JSON.parse(snapshotJson) as { measurements?: DatasetMeasurement[] }; }
  catch { throw new Error('训练集快照不是合法 JSON'); }
  if (!Array.isArray(snapshot.measurements)) throw new Error('训练集快照缺少 measurements');
  const required = [...config.feature_field_codes, ...config.target_field_codes];
  const rows = new Map<string, Record<string, number>>();
  for (const measurement of snapshot.measurements) {
    const field = String(measurement?.field_code || '').trim();
    const value = Number(measurement?.value_number);
    if (!required.includes(field) || !Number.isFinite(value)) continue;
    const rawSampleId = measurement?.sample_id;
    const key = rawSampleId == null ? '__experiment_level__' : String(rawSampleId);
    const row = rows.get(key) || {};
    if (Object.prototype.hasOwnProperty.call(row, field)) throw new Error(`样品 ${key} 的字段 ${field} 存在重复测量，必须先消歧后训练`);
    row[field] = value;
    rows.set(key, row);
  }
  const samples: Record<string, unknown>[] = [];
  for (const [sampleId, row] of rows) {
    if (!required.every(code => Number.isFinite(row[code]))) continue;
    samples.push({ ...row, _experiment_sample_id: sampleId });
  }
  if (samples.length === 0) throw new Error('没有同时具备所选特征和目标的已复核样品，训练已阻断');
  return samples;
}

function idOf(value: unknown, name: string): number {
  const id = parseInt(String(value), 10);
  if (!Number.isFinite(id) || id <= 0) throw new Error(`${name} 必须是正整数`);
  return id;
}

function optionalId(value: unknown, name: string): number | null {
  if (value == null || value === '') return null;
  return idOf(value, name);
}

function finiteOrNull(value: unknown, name: string): number | null {
  if (value == null || value === '') return null;
  const n = parseFloat(String(value));
  if (!Number.isFinite(n)) throw new Error(`${name} 必须是有限数`);
  return n;
}

function textOrNull(value: unknown): string | null {
  if (value == null) return null;
  const text = String(value).trim();
  return text || null;
}

export class ExperimentService {
  create(input: Record<string, unknown>, actor: WorkflowActor): ExperimentRecord {
    const title = String(input.title || '').trim();
    const processCode = String(input.process_code || '').trim();
    if (!title || !processCode) throw new Error('实验标题和工艺不能为空');
    const db = getDatabase();
    const linkedDoeRunId = optionalId(input.linked_doe_run_id, 'linked_doe_run_id');
    let linkedDoeCampaignId = optionalId(input.linked_doe_campaign_id, 'linked_doe_campaign_id');
    if (linkedDoeRunId != null) {
      const run = db.prepare('SELECT campaign_id FROM doe_runs WHERE id = ?').get(linkedDoeRunId) as { campaign_id: number } | undefined;
      if (!run) throw new Error('linked_doe_run_id 对应的 DOE 轮次不存在');
      if (linkedDoeCampaignId != null && linkedDoeCampaignId !== run.campaign_id) {
        throw new Error('关联的 DOE 战役与轮次不属于同一战役');
      }
      linkedDoeCampaignId = run.campaign_id;
    }
    const result = db.transaction(() => {
      const code = nextBusinessCode('experiment_records', 'EXP');
      const row = db.prepare(`
        INSERT INTO experiment_records
          (code, title, process_code, owner_user_id, owner_name, linked_task_id, linked_doe_campaign_id,
           linked_doe_run_id, linked_scaleup_run_id, linked_batch_code, protocol_name, protocol_version)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(code, title, processCode, actor.userId == null ? null : actor.userId, actor.name,
        optionalId(input.linked_task_id, 'linked_task_id'), linkedDoeCampaignId,
        linkedDoeRunId, optionalId(input.linked_scaleup_run_id, 'linked_scaleup_run_id'),
        textOrNull(input.linked_batch_code), textOrNull(input.protocol_name), textOrNull(input.protocol_version));
      return Number(row.lastInsertRowid);
    })();
    return this.require(result);
  }

  list(actor: WorkflowActor): ExperimentRecord[] {
    const db = getDatabase();
    if (actor.role === 'admin') return db.prepare('SELECT * FROM experiment_records ORDER BY created_at DESC, id DESC').all() as ExperimentRecord[];
    if (actor.userId == null) throw new Error('未登录用户不可读取实验记录');
    return db.prepare(`SELECT * FROM experiment_records WHERE owner_user_id = ?
      OR EXISTS (SELECT 1 FROM experiment_assignments a WHERE a.experiment_id = experiment_records.id AND a.user_id = ?)
      ORDER BY created_at DESC, id DESC`).all(actor.userId, actor.userId) as ExperimentRecord[];
  }

  get(idRaw: unknown, actor: WorkflowActor): ExperimentDetail | null {
    const id = idOf(idRaw, 'experimentId');
    const row = getDatabase().prepare('SELECT * FROM experiment_records WHERE id = ?').get(id) as ExperimentRecord | undefined;
    if (!row) return null;
    this.requireAccessible(id, actor);
    const db = getDatabase();
    return {
      ...row,
      samples: db.prepare('SELECT * FROM experiment_samples WHERE experiment_id = ? ORDER BY id').all(id) as ExperimentSample[],
      measurements: db.prepare('SELECT * FROM experiment_measurements WHERE experiment_id = ? ORDER BY measured_at, id').all(id) as ExperimentMeasurement[],
      attachments: db.prepare('SELECT * FROM experiment_attachments WHERE experiment_id = ? ORDER BY created_at, id').all(id) as ExperimentAttachment[],
      candidates: db.prepare('SELECT * FROM experiment_feedback_candidates WHERE experiment_id = ? ORDER BY created_at DESC, id DESC').all(id) as ExperimentFeedbackCandidate[],
      sample_events: db.prepare('SELECT * FROM experiment_sample_events WHERE experiment_id = ? ORDER BY created_at, id').all(id) as ExperimentSampleEvent[],
    };
  }

  setControlledProtocol(experimentIdRaw: unknown, input: Record<string, unknown>, actor: WorkflowActor): ExperimentRecord {
    const experiment = this.requireAccessible(experimentIdRaw, actor);
    if (experiment.status !== 'draft') throw new Error('仅 draft 实验可更新受控方案');
    const snapshot = input.protocol_snapshot;
    const criteria = input.acceptance_criteria;
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) throw new Error('方案正文快照不能为空');
    if (!criteria || typeof criteria !== 'object' || Array.isArray(criteria)) throw new Error('接受标准不能为空');
    getDatabase().prepare(`UPDATE experiment_records SET protocol_snapshot_json=?, acceptance_criteria_json=?, method_version=?, instrument_calibration_status=?, updated_at=datetime('now') WHERE id=?`)
      .run(JSON.stringify(snapshot), JSON.stringify(criteria), textOrNull(input.method_version), textOrNull(input.instrument_calibration_status), experiment.id);
    return this.require(experiment.id);
  }

  recordAcceptanceResult(experimentIdRaw: unknown, result: Record<string, unknown>, deviations: unknown, actor: WorkflowActor): ExperimentRecord {
    const experiment = this.requireAccessible(experimentIdRaw, actor);
    if (experiment.status !== 'in_progress') throw new Error('仅进行中的实验可记录接受标准结果');
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('接受标准结果不能为空');
    const deviationJson = deviations == null ? null : JSON.stringify(deviations);
    getDatabase().prepare(`UPDATE experiment_records SET acceptance_result_json=?, deviation_json=?, updated_at=datetime('now') WHERE id=?`)
      .run(JSON.stringify(result), deviationJson, experiment.id);
    return this.require(experiment.id);
  }

  recordSampleEvent(experimentIdRaw: unknown, input: Record<string, unknown>, actor: WorkflowActor): ExperimentSampleEvent {
    const experiment = this.requireAccessible(experimentIdRaw, actor);
    if (experiment.status === 'completed' || experiment.status === 'void') throw new Error('已完成或作废实验不可记录样品流转');
    const type = String(input.event_type || '').trim() as ExperimentSampleEvent['event_type'];
    if (!['received','moved','split','merged','consumed','void'].includes(type)) throw new Error('样品流转事件类型不合法');
    const sampleId = optionalId(input.sample_id, 'sample_id');
    if (sampleId != null) {
      const sample = getDatabase().prepare('SELECT experiment_id FROM experiment_samples WHERE id=?').get(sampleId) as { experiment_id:number } | undefined;
      if (!sample || sample.experiment_id !== experiment.id) throw new Error('样品不属于该实验');
    }
    const related = Array.isArray(input.related_sample_ids) ? input.related_sample_ids.map(id => idOf(id, 'related_sample_id')) : [];
    const quantity = finiteOrNull(input.quantity, 'quantity'); if (quantity != null && quantity < 0) throw new Error('样品数量不能为负数');
    const db = getDatabase();
    const result = db.transaction(() => {
      const row = db.prepare(`INSERT INTO experiment_sample_events (experiment_id,sample_id,event_type,quantity,unit,location,related_sample_ids_json,reason,actor_user_id,actor_name) VALUES (?,?,?,?,?,?,?,?,?,?)`)
        .run(experiment.id, sampleId, type, quantity, textOrNull(input.unit), textOrNull(input.location), related.length ? JSON.stringify(related) : null, textOrNull(input.reason), actor.userId || null, actor.name);
      if (sampleId != null && (type === 'consumed' || type === 'void')) db.prepare('UPDATE experiment_samples SET status=? WHERE id=?').run(type === 'consumed' ? 'consumed' : 'void', sampleId);
      return Number(row.lastInsertRowid);
    })();
    return db.prepare('SELECT * FROM experiment_sample_events WHERE id=?').get(result) as ExperimentSampleEvent;
  }

  addSample(experimentIdRaw: unknown, input: Record<string, unknown>, actor: WorkflowActor): ExperimentSample {
    const experiment = this.requireAccessible(experimentIdRaw, actor);
    if (experiment.status === 'completed' || experiment.status === 'void') throw new Error('已完成或作废的实验不可新增样品');
    const sampleCode = String(input.sample_code || '').trim();
    if (!sampleCode) throw new Error('样品编码不能为空');
    const parentId = optionalId(input.parent_sample_id, 'parent_sample_id');
    if (parentId != null) {
      const parent = getDatabase().prepare('SELECT experiment_id FROM experiment_samples WHERE id = ?').get(parentId) as { experiment_id: number } | undefined;
      if (!parent || parent.experiment_id !== experiment.id) throw new Error('父样品必须属于同一实验记录');
    }
    const result = getDatabase().prepare(`
      INSERT INTO experiment_samples (experiment_id, sample_code, parent_sample_id, batch_code, sample_type, collected_at, collected_by, storage_condition)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(experiment.id, sampleCode, parentId, textOrNull(input.batch_code), textOrNull(input.sample_type), textOrNull(input.collected_at), textOrNull(input.collected_by), textOrNull(input.storage_condition));
    return getDatabase().prepare('SELECT * FROM experiment_samples WHERE id = ?').get(Number(result.lastInsertRowid)) as ExperimentSample;
  }

  assign(experimentIdRaw: unknown, userIdRaw: unknown, userNameRaw: unknown, actor: WorkflowActor): void {
    if (actor.role !== 'admin') throw new Error('仅管理员可分配实验记录');
    const experimentId = idOf(experimentIdRaw, 'experimentId');
    const userId = idOf(userIdRaw, 'userId');
    const userName = String(userNameRaw || '').trim();
    if (!userName) throw new Error('被分配用户名称不能为空');
    this.require(experimentId);
    getDatabase().prepare(`INSERT INTO experiment_assignments (experiment_id, user_id, user_name, assigned_by_user_id, assigned_by_name)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(experiment_id, user_id) DO NOTHING`).run(experimentId, userId, userName, actor.userId || null, actor.name);
  }

  addMeasurement(experimentIdRaw: unknown, input: Record<string, unknown>, actor: WorkflowActor): ExperimentMeasurement {
    const experiment = this.requireAccessible(experimentIdRaw, actor);
    if (experiment.status !== 'in_progress') throw new Error('仅进行中的实验可以记录测量值');
    const fieldCode = String(input.field_code || '').trim();
    if (!fieldCode) throw new Error('field_code 不能为空');
    const exists = getDatabase().prepare('SELECT 1 FROM field_dictionary WHERE field_code = ?').get(fieldCode);
    if (!exists) throw new Error('field_code 未登记在字段字典中');
    const sampleId = optionalId(input.sample_id, 'sample_id');
    if (sampleId != null) {
      const sample = getDatabase().prepare('SELECT experiment_id, status FROM experiment_samples WHERE id = ?').get(sampleId) as { experiment_id: number; status: string } | undefined;
      if (!sample || sample.experiment_id !== experiment.id || sample.status === 'void') throw new Error('测量样品无效或不属于该实验');
    }
    const valueNumber = finiteOrNull(input.value_number, 'value_number');
    const valueText = textOrNull(input.value_text);
    if (valueNumber == null && !valueText) throw new Error('测量值至少需要数值或文本之一');
    const sourceTypeRaw = textOrNull(input.source_measurement_type);
    const sourceType = sourceTypeRaw == null ? null : sourceTypeRaw;
    if (sourceType != null && !['experiment_measurement', 'task_metric', 'scaleup_actual'].includes(sourceType)) {
      throw new Error('source_measurement_type 不合法');
    }
    const sourceMeasurementId = optionalId(input.source_measurement_id, 'source_measurement_id');
    if ((sourceType == null) !== (sourceMeasurementId == null)) throw new Error('来源测量类型和来源测量ID必须同时填写');
    if (sourceType === 'experiment_measurement' && sourceMeasurementId != null) {
      const source = getDatabase().prepare('SELECT id FROM experiment_measurements WHERE id = ?').get(sourceMeasurementId);
      if (!source) throw new Error('来源实验测量不存在');
    }
    const result = getDatabase().prepare(`
      INSERT INTO experiment_measurements
        (experiment_id, sample_id, field_code, value_number, value_text, unit, method_code, method_version,
         instrument_code, reagent_lot, measured_at, measured_by_user_id, measured_by_name, source_task_id, source_measurement_type, source_measurement_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(experiment.id, sampleId, fieldCode, valueNumber, valueText, textOrNull(input.unit), textOrNull(input.method_code),
      textOrNull(input.method_version), textOrNull(input.instrument_code), textOrNull(input.reagent_lot), textOrNull(input.measured_at),
      actor.userId == null ? null : actor.userId, actor.name, optionalId(input.source_task_id, 'source_task_id'), sourceType, sourceMeasurementId);
    return getDatabase().prepare('SELECT * FROM experiment_measurements WHERE id = ?').get(Number(result.lastInsertRowid)) as ExperimentMeasurement;
  }

  addAttachment(experimentIdRaw: unknown, input: Record<string, unknown>, actor: WorkflowActor): ExperimentAttachment {
    const experiment = this.requireAccessible(experimentIdRaw, actor);
    if (experiment.status === 'completed' || experiment.status === 'void') throw new Error('已完成或作废的实验不可新增附件');
    const fileName = String(input.file_name || '').trim();
    const localPath = String(input.local_path || '').trim();
    const sha = String(input.file_sha256 || '').trim().toLowerCase();
    const fileSize = finiteOrNull(input.file_size, 'file_size');
    if (!fileName || !localPath || !/^[a-f0-9]{64}$/.test(sha) || fileSize == null || fileSize < 0 || !Number.isInteger(fileSize)) {
      throw new Error('附件元数据或 SHA-256 不合法');
    }
    const sampleId = optionalId(input.sample_id, 'sample_id');
    if (sampleId != null) {
      const sample = getDatabase().prepare('SELECT experiment_id FROM experiment_samples WHERE id = ?').get(sampleId) as { experiment_id: number } | undefined;
      if (!sample || sample.experiment_id !== experiment.id) throw new Error('附件样品不属于该实验');
    }
    const result = getDatabase().prepare(`
      INSERT INTO experiment_attachments (experiment_id, sample_id, file_name, local_path, file_sha256, mime_type, file_size, attachment_type, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(experiment.id, sampleId, fileName, localPath, sha, textOrNull(input.mime_type), fileSize, textOrNull(input.attachment_type), actor.name);
    return getDatabase().prepare('SELECT * FROM experiment_attachments WHERE id = ?').get(Number(result.lastInsertRowid)) as ExperimentAttachment;
  }

  /**
   * 人工复核是从“原始观测”进入候选回流的必要证据，不等同于实验状态切换。
   * 只能复核本实验的 valid 测量；复核人和时间被持久化，避免仅靠 UI 勾选。
   */
  reviewMeasurement(experimentIdRaw: unknown, measurementIdRaw: unknown, actor: WorkflowActor, note?: string | null): ExperimentMeasurement {
    const experiment = this.requireAccessible(experimentIdRaw, actor);
    if (experiment.status === 'void') throw new Error('作废实验不可复核测量');
    const measurementId = idOf(measurementIdRaw, 'measurementId');
    const db = getDatabase();
    const measurement = db.prepare('SELECT * FROM experiment_measurements WHERE id = ?').get(measurementId) as ExperimentMeasurement | undefined;
    if (!measurement || measurement.experiment_id !== experiment.id) throw new Error('测量不存在或不属于该实验');
    if (measurement.status !== 'valid') throw new Error('仅有效测量可人工复核');
    const reviewMode = resolveReviewMode('experiment_measurement', measurement.measured_by_user_id, actor);
    const result = db.prepare(`
      UPDATE experiment_measurements
         SET reviewed_by_user_id = ?, reviewed_by_name = ?, reviewed_at = datetime('now'), review_note = ?, review_mode = ?
       WHERE id = ? AND status = 'valid'
    `).run(actor.userId == null ? null : actor.userId, actor.name, textOrNull(note), reviewMode, measurementId);
    if (result.changes !== 1) throw new Error('测量复核写入失败');
    return db.prepare('SELECT * FROM experiment_measurements WHERE id = ?').get(measurementId) as ExperimentMeasurement;
  }

  listCandidates(experimentIdRaw: unknown, actor: WorkflowActor): ExperimentFeedbackCandidate[] {
    const experiment = this.requireAccessible(experimentIdRaw, actor);
    return getDatabase().prepare(`
      SELECT * FROM experiment_feedback_candidates WHERE experiment_id = ? ORDER BY created_at DESC, id DESC
    `).all(experiment.id) as ExperimentFeedbackCandidate[];
  }

  /** 已完成且至少一条 valid 测量被人工复核，才允许生成回流候选；候选本身不产生业务副作用。 */
  createFeedbackCandidate(
    experimentIdRaw: unknown,
    candidateTypeRaw: unknown,
    reasonRaw: unknown,
    actor: WorkflowActor,
  ): ExperimentFeedbackCandidate {
    const experiment = this.requireAccessible(experimentIdRaw, actor);
    if (experiment.status !== 'completed') throw new Error('仅已完成实验可生成回流候选');
    const candidateType = String(candidateTypeRaw || '').trim() as ExperimentCandidateType;
    if (!['golden_batch_candidate', 'model_calibration_candidate'].includes(candidateType)) throw new Error('候选类型不合法');
    const reason = String(reasonRaw || '').trim();
    if (!reason) throw new Error('生成回流候选必须填写原因');
    const db = getDatabase();
    const reviewed = db.prepare(`
      SELECT COUNT(*) AS n FROM experiment_measurements
       WHERE experiment_id = ? AND status = 'valid' AND reviewed_at IS NOT NULL
         AND reviewed_by_name IS NOT NULL AND TRIM(reviewed_by_name) != ''
    `).get(experiment.id) as { n: number };
    if (Number(reviewed.n) < 1) throw new Error('至少一条有效测量经人工复核后才可生成回流候选');
    const existing = db.prepare(`
      SELECT id FROM experiment_feedback_candidates WHERE experiment_id = ? AND candidate_type = ?
    `).get(experiment.id, candidateType) as { id: number } | undefined;
    if (existing) throw new Error('该实验的同类型回流候选已存在；保留其确认/拒绝结论以避免重复提示');
    const result = db.prepare(`
      INSERT INTO experiment_feedback_candidates
        (experiment_id, candidate_type, status, reason, created_by_user_id, created_by_name)
      VALUES (?, ?, 'pending', ?, ?, ?)
    `).run(experiment.id, candidateType, reason, actor.userId == null ? null : actor.userId, actor.name);
    return db.prepare('SELECT * FROM experiment_feedback_candidates WHERE id = ?').get(Number(result.lastInsertRowid)) as ExperimentFeedbackCandidate;
  }

  /**
   * 人工确认/拒绝候选。黄金候选确认时才调用现有 pin；校准候选仅置 training_eligible，
   * 不写 ML 模型池、不触发训练，避免未验证数据静默进入模型。
   */
  decideFeedbackCandidate(
    candidateIdRaw: unknown,
    decisionRaw: unknown,
    noteRaw: unknown,
    actor: WorkflowActor,
  ): ExperimentFeedbackCandidate {
    if (actor.role !== 'admin') throw new Error('仅管理员可确认或拒绝回流候选');
    const candidateId = idOf(candidateIdRaw, 'candidateId');
    const decision = String(decisionRaw || '').trim() as 'confirmed' | 'rejected';
    if (!['confirmed', 'rejected'].includes(decision)) throw new Error('候选决策必须为 confirmed 或 rejected');
    const note = textOrNull(noteRaw);
    if (decision === 'rejected' && !note) throw new Error('拒绝回流候选必须填写原因');
    const db = getDatabase();
    const candidate = db.prepare('SELECT * FROM experiment_feedback_candidates WHERE id = ?').get(candidateId) as ExperimentFeedbackCandidate | undefined;
    if (!candidate) throw new Error('回流候选不存在');
    if (candidate.status !== 'pending') throw new Error('仅 pending 回流候选可确认或拒绝');
    const experiment = this.require(candidate.experiment_id);
    if (experiment.status !== 'completed') throw new Error('关联实验不是 completed，不能决策候选');
    let goldenBatchId: number | null = null;
    db.transaction(() => {
      if (decision === 'confirmed' && candidate.candidate_type === 'golden_batch_candidate') {
        if (experiment.linked_task_id == null) throw new Error('黄金批次候选缺少 linked_task_id，禁止调用黄金批次 pin');
        const golden = goldenBatchRepository.pin(experiment.linked_task_id, `实验 ${experiment.code} 确认黄金候选`);
        goldenBatchId = golden.id;
      }
      const trainingEligible = decision === 'confirmed' && candidate.candidate_type === 'model_calibration_candidate' ? 1 : 0;
      workflowService.transition({
        entityType: 'experiment_feedback_candidate', entityId: candidate.id, action: decision,
        fromStatus: 'pending', toStatus: decision, actor, note,
        content: {
          id: candidate.id, experiment_id: candidate.experiment_id, candidate_type: candidate.candidate_type,
          linked_task_id: experiment.linked_task_id, training_eligible: trainingEligible,
        },
        update: (tx) => {
          const result = tx.prepare(`
            UPDATE experiment_feedback_candidates
               SET status = ?, decided_by_user_id = ?, decided_by_name = ?, decided_at = datetime('now'),
                   decision_note = ?, golden_batch_id = ?, training_eligible = ?
             WHERE id = ? AND status = 'pending'
          `).run(decision, actor.userId == null ? null : actor.userId, actor.name, note, goldenBatchId, trainingEligible, candidate.id);
          if (result.changes !== 1) throw new Error('回流候选状态已被并发修改');
        },
      });
    })();
    return db.prepare('SELECT * FROM experiment_feedback_candidates WHERE id = ?').get(candidate.id) as ExperimentFeedbackCandidate;
  }

  /** P6：确认的校准候选显式进入 staging；快照永不随后续测量编辑而改变。 */
  stageTrainingCandidate(candidateIdRaw: unknown, actor: WorkflowActor): TrainingStagingItem {
    const candidateId = idOf(candidateIdRaw, 'candidateId');
    const db = getDatabase();
    const candidate = db.prepare('SELECT * FROM experiment_feedback_candidates WHERE id=?').get(candidateId) as ExperimentFeedbackCandidate | undefined;
    if (!candidate || candidate.candidate_type !== 'model_calibration_candidate' || candidate.status !== 'confirmed' || candidate.training_eligible !== 1) throw new Error('仅已确认的模型校准候选可进入训练暂存池');
    const existing = db.prepare('SELECT * FROM training_staging_items WHERE candidate_id=?').get(candidateId) as TrainingStagingItem | undefined;
    if (existing) return existing;
    const experiment = this.require(candidate.experiment_id);
    const measurements = db.prepare(`SELECT id, sample_id, field_code, value_number, unit, method_code, method_version, instrument_code, measured_at, review_mode, reviewed_at
      FROM experiment_measurements WHERE experiment_id=? AND status='valid' AND reviewed_at IS NOT NULL AND value_number IS NOT NULL ORDER BY id`).all(experiment.id);
    if (!measurements.length) throw new Error('校准候选没有已复核的数值测量，不能创建训练快照');
    const snapshot = JSON.stringify({ schema_version: 1, experiment_id: experiment.id, candidate_id: candidate.id, process_code: experiment.process_code, measurements });
    const sha = createHash('sha256').update(snapshot).digest('hex');
    const r = db.prepare(`INSERT INTO training_staging_items (candidate_id,experiment_id,process_code,dataset_snapshot_json,dataset_sha256,created_by_user_id,created_by_name)
      VALUES (?,?,?,?,?,?,?)`).run(candidate.id, experiment.id, experiment.process_code, snapshot, sha, actor.userId == null ? null : actor.userId, actor.name);
    return db.prepare('SELECT * FROM training_staging_items WHERE id=?').get(Number(r.lastInsertRowid)) as TrainingStagingItem;
  }

  /** P6：创建作业只冻结 staging 快照，绝不在候选确认或回录时自动训练。 */
  createTrainingJob(stagingIdRaw: unknown, actor: WorkflowActor): ExperimentTrainingJob {
    const stagingId = idOf(stagingIdRaw, 'stagingItemId'); const db = getDatabase();
    const staging = db.prepare('SELECT * FROM training_staging_items WHERE id=?').get(stagingId) as TrainingStagingItem | undefined;
    if (!staging || staging.status !== 'ready') throw new Error('训练暂存项不存在或已被消费');
    const r = db.prepare(`INSERT INTO experiment_training_jobs (staging_item_id,process_code,dataset_snapshot_json,dataset_sha256,created_by_user_id,created_by_name)
      VALUES (?,?,?,?,?,?)`).run(staging.id, staging.process_code, staging.dataset_snapshot_json, staging.dataset_sha256, actor.userId == null ? null : actor.userId, actor.name);
    return db.prepare('SELECT * FROM experiment_training_jobs WHERE id=?').get(Number(r.lastInsertRowid)) as ExperimentTrainingJob;
  }

  /**
   * M1：兼容既有 IPC 名称，但它只核验冻结数据集并写入不可被误解为训练完成的收据。
   * validated = 数据集可交给未来训练适配器，不代表训练已运行、没有模型制品、更不能激活模型。
   */
  validateTrainingJob(jobIdRaw: unknown, actor: WorkflowActor): ExperimentTrainingJob {
    const jobId = idOf(jobIdRaw, 'jobId'); const db = getDatabase();
    const job = db.prepare('SELECT * FROM experiment_training_jobs WHERE id=?').get(jobId) as ExperimentTrainingJob | undefined;
    if (!job) throw new Error('训练作业不存在');
    if (job.status === 'validated') {
      // 兼容 V5.6 误写的 exp-job-* 标签：它们从不是模型制品，重复验证时原子清除。
      if (job.model_version && /^exp-job-\d+-\d+$/.test(job.model_version)) {
        db.prepare('UPDATE experiment_training_jobs SET model_version=NULL WHERE id=? AND status=\'validated\'').run(job.id);
      }
      return db.prepare('SELECT * FROM experiment_training_jobs WHERE id=?').get(job.id) as ExperimentTrainingJob;
    }
    if (job.status !== 'queued') throw new Error(`仅 queued 训练作业可验证，当前状态为 ${job.status}`);

    const fail = (reason: string): never => {
      const receipt: TrainingDatasetValidationReceipt = {
        receipt_type: 'dataset_validation', passed: false, training_started: false, model_artifact: null,
        dataset_sha256: job.dataset_sha256, validated_by: actor.name, validated_at: new Date().toISOString(), failure_reason: reason,
      };
      db.prepare(`UPDATE experiment_training_jobs
                    SET status='failed', model_version=NULL, validation_json=?, finished_at=datetime('now')
                  WHERE id=? AND status='queued'`).run(JSON.stringify(receipt), job.id);
      throw new Error(reason);
    };
    const sha = createHash('sha256').update(job.dataset_snapshot_json).digest('hex');
    if (sha !== job.dataset_sha256) fail('训练集快照 Hash 不匹配，已阻断');
    let data: { measurements?: unknown[] } = {};
    try { data = JSON.parse(job.dataset_snapshot_json) as { measurements?: unknown[] }; }
    catch { fail('训练集快照不是合法 JSON，已阻断'); }
    const measurements = Array.isArray(data.measurements) ? data.measurements : fail('训练集快照为空，不能验证');
    if (measurements.length < 1) fail('训练集快照为空，不能验证');
    const measurementCount = measurements.length;
    const receipt: TrainingDatasetValidationReceipt = {
      receipt_type: 'dataset_validation', passed: true, training_started: false, model_artifact: null,
      dataset_sha256: sha, measurement_count: measurementCount, validated_by: actor.name, validated_at: new Date().toISOString(),
    };
    const result = db.prepare(`UPDATE experiment_training_jobs
                                 SET status='validated', model_version=NULL, validation_json=?
                               WHERE id=? AND status='queued'`).run(JSON.stringify(receipt), job.id);
    if (result.changes !== 1) throw new Error('训练作业状态已被并发修改');
    // 不消耗 staging：数据集验证不等于训练。只有 M2 的真实训练适配器可以消费它。
    return db.prepare('SELECT * FROM experiment_training_jobs WHERE id=?').get(job.id) as ExperimentTrainingJob;
  }

  /**
   * M2：把已验证的实验快照映射为明确 schema 后提交既有 ML /set_schema + /train。
   * ML 是异步训练，本方法只在服务确认受理后置为 running；终态必须经 syncTrainingJob
   * 读取同一 training_run_id 的真实版本收据后才能标记完成/消费 staging。
   */
  async startTrainingJob(jobIdRaw: unknown, rawConfig: unknown, actor: WorkflowActor): Promise<ExperimentTrainingJob> {
    const jobId = idOf(jobIdRaw, 'jobId');
    const config = parseTrainingConfig(rawConfig);
    const db = getDatabase();
    const job = db.prepare('SELECT * FROM experiment_training_jobs WHERE id=?').get(jobId) as ExperimentTrainingJob | undefined;
    if (!job) throw new Error('训练作业不存在');
    if (job.status !== 'validated') throw new Error(`仅已验证的数据集可启动真实训练，当前状态为 ${job.status}`);
    const sha = createHash('sha256').update(job.dataset_snapshot_json).digest('hex');
    if (sha !== job.dataset_sha256) throw new Error('训练集快照 Hash 不匹配，已阻断训练');
    const samples = buildTrainingSamples(job.dataset_snapshot_json, config);
    const trainingRunId = `experiment-training-${job.id}-${Date.now()}`;
    const now = new Date().toISOString();
    const startLog = [{ at: now, event: 'submitted', actor: actor.name, sample_count: samples.length, dataset_sha256: sha }];
    const claimed = db.prepare(`UPDATE experiment_training_jobs
      SET status='running', execution_status='running', started_at=datetime('now'), finished_at=NULL, model_version=NULL,
          training_config_json=?, training_run_id=?, training_log_json=?, training_metrics_json=NULL,
          artifact_paths_json=NULL, failure_reason=NULL
      WHERE id=? AND status='validated'`).run(JSON.stringify(config), trainingRunId, JSON.stringify(startLog), job.id);
    if (claimed.changes !== 1) throw new Error('训练作业状态已被并发修改');
    try {
      const schemaResult = await mlBridgeService.setSchema(
        config.feature_field_codes, config.target_field_codes, undefined, config.model_type, undefined, undefined, job.process_code,
      );
      if (!schemaResult?.ok) throw new Error(schemaResult?.error || 'ML Schema 设置失败');
      const result = await mlBridgeService.trainFromSamples(samples, job.process_code, trainingRunId);
      if (!result?.ok) throw new Error(result?.error || 'ML 服务拒绝训练请求');
      db.prepare(`UPDATE experiment_training_jobs SET training_log_json=? WHERE id=? AND status='running'`).run(
        JSON.stringify([...startLog, { at: new Date().toISOString(), event: 'ml_accepted', added: result.added ?? null, total: result.total ?? null }]), job.id,
      );
    } catch (e) {
      const reason = (e as Error).message || '训练提交失败';
      db.prepare(`UPDATE experiment_training_jobs
        SET status='failed', execution_status='failed', finished_at=datetime('now'), failure_reason=?,
            training_log_json=?, model_version=NULL
        WHERE id=? AND status='running'`).run(reason, JSON.stringify([...startLog, { at: new Date().toISOString(), event: 'submission_failed', reason }]), job.id);
      throw new Error(reason);
    }
    return db.prepare('SELECT * FROM experiment_training_jobs WHERE id=?').get(job.id) as ExperimentTrainingJob;
  }

  /** M2：轮询真实 ML 状态并以 training_run_id 关联版本日志；找不到收据时绝不虚报成功。 */
  async syncTrainingJob(jobIdRaw: unknown, actor: WorkflowActor): Promise<ExperimentTrainingJob> {
    const jobId = idOf(jobIdRaw, 'jobId'); const db = getDatabase();
    const job = db.prepare('SELECT * FROM experiment_training_jobs WHERE id=?').get(jobId) as ExperimentTrainingJob | undefined;
    if (!job) throw new Error('训练作业不存在');
    if (job.status !== 'running') return job;
    const logs = (() => { try { const parsed = JSON.parse(job.training_log_json || '[]'); return Array.isArray(parsed) ? parsed : []; } catch { return []; } })();
    let status: Awaited<ReturnType<typeof mlBridgeService.getTrainStatus>>;
    try { status = await mlBridgeService.getTrainStatus(job.process_code); }
    catch (e) {
      const reason = `ML 状态读取失败: ${(e as Error).message}`;
      db.prepare('UPDATE experiment_training_jobs SET training_log_json=? WHERE id=? AND status=\'running\'').run(JSON.stringify([...logs, { at: new Date().toISOString(), event: 'status_unavailable', reason }]), job.id);
      throw new Error(reason);
    }
    const statusLog = [...logs, { at: new Date().toISOString(), event: 'status', status: status.status, progress: status.progress, message: status.message }];
    if (status.status === 'failed') {
      const reason = status.message || 'ML 训练失败';
      db.prepare(`UPDATE experiment_training_jobs SET status='failed', execution_status='failed', finished_at=datetime('now'), failure_reason=?,
        training_log_json=?, training_metrics_json=?, model_version=NULL WHERE id=? AND status='running'`).run(reason, JSON.stringify(statusLog), JSON.stringify(status.metrics || {}), job.id);
    } else if (status.status === 'done') {
      const versions = await mlBridgeService.trainingVersions(job.process_code);
      const version = versions.versions.find(item => item.training_run_id === job.training_run_id);
      if (!version) {
        const reason = 'ML 训练已结束，但未找到同一 training_run_id 的版本收据，禁止宣告成功';
        db.prepare(`UPDATE experiment_training_jobs SET status='failed', execution_status='failed', finished_at=datetime('now'), failure_reason=?,
          training_log_json=?, training_metrics_json=?, model_version=NULL WHERE id=? AND status='running'`).run(reason, JSON.stringify([...statusLog, { at: new Date().toISOString(), event: 'receipt_missing', reason }]), JSON.stringify(status.metrics || {}), job.id);
      } else if (!version.artifact_paths || !version.snapshot_path) {
        const reason = 'ML 版本收据缺少真实制品路径，禁止宣告成功';
        db.prepare(`UPDATE experiment_training_jobs SET status='failed', execution_status='failed', finished_at=datetime('now'), failure_reason=?,
          training_log_json=?, training_metrics_json=?, model_version=NULL WHERE id=? AND status='running'`).run(reason, JSON.stringify([...statusLog, { at: new Date().toISOString(), event: 'artifact_receipt_missing', reason }]), JSON.stringify(status.metrics || {}), job.id);
      } else {
        const metricsJson = JSON.stringify({ status: status.metrics || {}, version });
        const artifactsJson = JSON.stringify({ snapshot_path: version.snapshot_path, artifact_paths: version.artifact_paths });
        const logJson = JSON.stringify([...statusLog, { at: new Date().toISOString(), event: 'completed', version_id: version.version_id }]);
        const tx = db.transaction(() => {
          const done = db.prepare(`UPDATE experiment_training_jobs SET status='validated', execution_status='succeeded', finished_at=datetime('now'), failure_reason=NULL,
            training_log_json=?, training_metrics_json=?, artifact_paths_json=?, model_version=NULL
            WHERE id=? AND status='running'`).run(logJson, metricsJson, artifactsJson, job.id);
          if (done.changes !== 1) throw new Error('训练作业状态已被并发修改');
          const consumed = db.prepare(`UPDATE training_staging_items SET status='consumed', consumed_at=datetime('now')
            WHERE id=? AND status='ready'`).run(job.staging_item_id);
          if (consumed.changes !== 1) throw new Error('训练暂存项状态已被并发修改');
          // V6.0 Q1（薄壳）：训练完成即物化通用训练证据（model_training_runs）+ 训练候选（model_training_candidates），
          // 供 ml_model_registry.registerCandidate 消费；experiment_training_jobs 随 v43/Q4 退役。
          this.materializeTrainingEvidence(db, job, metricsJson, artifactsJson, logJson);
        });
        tx();
      }
    } else {
      db.prepare('UPDATE experiment_training_jobs SET training_log_json=?, training_metrics_json=? WHERE id=? AND status=\'running\'').run(JSON.stringify(statusLog), JSON.stringify(status.metrics || {}), job.id);
    }
    return db.prepare('SELECT * FROM experiment_training_jobs WHERE id=?').get(job.id) as ExperimentTrainingJob;
  }

  /**
   * V6.0 Q1（薄壳）：把一份已完成的实验训练收据物化为通用训练候选/训练证据两行。
   * source_reference 用 `local:experiment_training_jobs:<jobId>` 锚定，供 trainingState 反查证据 id 供注册。
   * 幂等：training_run_id UNIQUE + candidate 的 UNIQUE(process_code,dataset_sha256) 冲突时复用。
   */
  private materializeTrainingEvidence(
    db: ReturnType<typeof getDatabase>, job: ExperimentTrainingJob,
    metricsJson: string, artifactsJson: string, logJson: string,
  ): void {
    const already = db.prepare('SELECT 1 FROM model_training_runs WHERE training_run_id=?').get(job.training_run_id);
    if (already) return;
    const staging = db.prepare(`SELECT id, experiment_id, process_code, status, dataset_snapshot_json, dataset_sha256, created_by_user_id, created_by_name
      FROM training_staging_items WHERE id=?`).get(job.staging_item_id) as
      { id: number; experiment_id: number; process_code: string; status: string; dataset_snapshot_json: string; dataset_sha256: string; created_by_user_id: number | null; created_by_name: string | null } | undefined;
    const jobMeta = db.prepare('SELECT created_by_user_id, created_by_name FROM experiment_training_jobs WHERE id=?').get(job.id) as
      { created_by_user_id: number | null; created_by_name: string | null } | undefined;
    let candidateId: number | null = null;
    if (staging) {
      const existing = db.prepare('SELECT id FROM model_training_candidates WHERE process_code=? AND dataset_sha256=?')
        .get(staging.process_code, staging.dataset_sha256) as { id: number } | undefined;
      candidateId = existing ? existing.id : Number(db.prepare(`INSERT INTO model_training_candidates
        (process_code, source_type, source_reference, dataset_snapshot_json, dataset_sha256, status, created_by_name)
        VALUES (?,?,?,?,?,?,?)`).run(
        staging.process_code, 'FEEDBACK', `feedback:experiment_records:${staging.experiment_id}`,
        staging.dataset_snapshot_json, staging.dataset_sha256, 'consumed', staging.created_by_name || 'experiment-training',
      ).lastInsertRowid);
    }
    db.prepare(`INSERT INTO model_training_runs
      (candidate_id, process_code, source_type, source_reference, training_run_id, training_config_json,
       dataset_snapshot_json, dataset_sha256, training_metrics_json, validation_json, artifact_paths_json,
       training_log_json, failure_reason, status, created_by_user_id, created_by_name, started_at, finished_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now'),datetime('now'))`).run(
      candidateId, job.process_code, 'LOCAL_TRAINING', `local:experiment_training_jobs:${job.id}`,
      job.training_run_id, job.training_config_json, job.dataset_snapshot_json, job.dataset_sha256,
      metricsJson, job.validation_json, artifactsJson, logJson, null, 'validated',
      jobMeta?.created_by_user_id ?? null, jobMeta?.created_by_name || 'experiment-training',
    );
  }

  trainingState(experimentIdRaw: unknown, actor: WorkflowActor): { staging: TrainingStagingItem[]; jobs: ExperimentTrainingJob[] } {
    const experiment = this.requireAccessible(experimentIdRaw, actor); const db = getDatabase();
    const staging = db.prepare('SELECT * FROM training_staging_items WHERE experiment_id=? ORDER BY id DESC').all(experiment.id) as TrainingStagingItem[];
    // V6.0 Q1：附带每个作业已物化的训练证据 id（training_run_evidence_id），供前端注册模型候选。
    const jobs = db.prepare(`SELECT j.*, (
        SELECT r.id FROM model_training_runs r WHERE r.source_reference = 'local:experiment_training_jobs:' || j.id
      ) AS training_run_evidence_id
      FROM experiment_training_jobs j JOIN training_staging_items s ON s.id=j.staging_item_id
      WHERE s.experiment_id=? ORDER BY j.id DESC`).all(experiment.id) as ExperimentTrainingJob[];
    return { staging, jobs };
  }

  transition(experimentIdRaw: unknown, toStatus: ExperimentStatus, actor: WorkflowActor, note?: string | null): ExperimentRecord {
    const experiment = this.requireAccessible(experimentIdRaw, actor);
    const allowed: Record<ExperimentStatus, ExperimentStatus[]> = {
      draft: ['in_progress', 'void'], in_progress: ['completed', 'void'], completed: [], void: [],
    };
    if (!allowed[experiment.status].includes(toStatus)) throw new Error(`非法实验状态跳转：${experiment.status} → ${toStatus}`);
    if (toStatus === 'completed') {
      const count = getDatabase().prepare("SELECT COUNT(*) AS n FROM experiment_measurements WHERE experiment_id = ? AND status = 'valid'").get(experiment.id) as { n: number };
      if (Number(count.n) < 1) throw new Error('完成实验前至少需要一条有效测量记录');
      const samples = getDatabase().prepare('SELECT COUNT(*) AS n FROM experiment_samples WHERE experiment_id=? AND status != ?').get(experiment.id, 'void') as {n:number};
      if (Number(samples.n) < 1) throw new Error('完成实验前至少需要一个有效样品');
      if (!experiment.protocol_snapshot_json || !experiment.acceptance_criteria_json) throw new Error('完成实验前必须固化方案正文和接受标准');
      if (!experiment.acceptance_result_json) throw new Error('完成实验前必须记录接受标准处理结果');
    }
    if (toStatus === 'void' && !textOrNull(note)) throw new Error('作废实验必须填写原因');
    workflowService.transition({
      entityType: 'experiment_record', entityId: experiment.id, action: toStatus,
      fromStatus: experiment.status, toStatus, actor, note: textOrNull(note),
      content: { id: experiment.id, code: experiment.code, status: experiment.status, linked_doe_run_id: experiment.linked_doe_run_id, linked_scaleup_run_id: experiment.linked_scaleup_run_id },
      update: (db) => {
        const fields = toStatus === 'in_progress'
          ? "status = ?, started_at = COALESCE(started_at, datetime('now')), updated_at = datetime('now')"
          : toStatus === 'completed'
            ? "status = ?, completed_at = datetime('now'), updated_at = datetime('now')"
            : "status = ?, void_reason = ?, updated_at = datetime('now')";
        const args = toStatus === 'void' ? [toStatus, textOrNull(note), experiment.id, experiment.status] : [toStatus, experiment.id, experiment.status];
        const result = db.prepare(`UPDATE experiment_records SET ${fields} WHERE id = ? AND status = ?`).run(...args);
        if (result.changes !== 1) throw new Error('实验状态已被并发修改');
      },
    });
    return this.require(experiment.id);
  }

  private require(id: number): ExperimentRecord {
    const row = getDatabase().prepare('SELECT * FROM experiment_records WHERE id = ?').get(id) as ExperimentRecord | undefined;
    if (!row) throw new Error('实验记录不存在');
    return row;
  }

  private requireAccessible(idRaw: unknown, actor: WorkflowActor): ExperimentRecord {
    const record = this.require(idOf(idRaw, 'experimentId'));
    if (actor.role !== 'admin') {
      if (actor.userId == null) throw new Error('未登录用户不可访问实验记录');
      const assigned = getDatabase().prepare('SELECT 1 FROM experiment_assignments WHERE experiment_id = ? AND user_id = ?').get(record.id, actor.userId);
      if (record.owner_user_id !== actor.userId && !assigned) throw new Error('权限不足：仅可访问本人负责或被分配的实验记录');
    }
    return record;
  }
}

export const experimentService = new ExperimentService();
