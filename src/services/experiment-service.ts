import { getDatabase } from '../main/database';
import { nextBusinessCode } from './business-code-service';
import { WorkflowActor, workflowService } from './workflow-service';
import { goldenBatchRepository } from '../repositories/golden-batch-repository';
import { ReviewMode, resolveReviewMode } from './review-policy-service';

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
    };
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

  transition(experimentIdRaw: unknown, toStatus: ExperimentStatus, actor: WorkflowActor, note?: string | null): ExperimentRecord {
    const experiment = this.requireAccessible(experimentIdRaw, actor);
    const allowed: Record<ExperimentStatus, ExperimentStatus[]> = {
      draft: ['in_progress', 'void'], in_progress: ['completed', 'void'], completed: [], void: [],
    };
    if (!allowed[experiment.status].includes(toStatus)) throw new Error(`非法实验状态跳转：${experiment.status} → ${toStatus}`);
    if (toStatus === 'completed') {
      const count = getDatabase().prepare("SELECT COUNT(*) AS n FROM experiment_measurements WHERE experiment_id = ? AND status = 'valid'").get(experiment.id) as { n: number };
      if (Number(count.n) < 1) throw new Error('完成实验前至少需要一条有效测量记录');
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
