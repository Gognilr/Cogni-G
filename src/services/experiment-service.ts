import { getDatabase } from '../main/database';
import { nextBusinessCode } from './business-code-service';
import { WorkflowActor, workflowService } from './workflow-service';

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
  created_at: string;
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

function assertOwner(record: ExperimentRecord, actor: WorkflowActor): void {
  if (actor.role === 'admin') return;
  if (actor.userId == null || record.owner_user_id !== actor.userId) throw new Error('权限不足：仅可访问本人负责的实验记录');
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
    return db.prepare('SELECT * FROM experiment_records WHERE owner_user_id = ? ORDER BY created_at DESC, id DESC').all(actor.userId) as ExperimentRecord[];
  }

  get(idRaw: unknown, actor: WorkflowActor): ExperimentDetail | null {
    const id = idOf(idRaw, 'experimentId');
    const row = getDatabase().prepare('SELECT * FROM experiment_records WHERE id = ?').get(id) as ExperimentRecord | undefined;
    if (!row) return null;
    assertOwner(row, actor);
    const db = getDatabase();
    return {
      ...row,
      samples: db.prepare('SELECT * FROM experiment_samples WHERE experiment_id = ? ORDER BY id').all(id) as ExperimentSample[],
      measurements: db.prepare('SELECT * FROM experiment_measurements WHERE experiment_id = ? ORDER BY measured_at, id').all(id) as ExperimentMeasurement[],
      attachments: db.prepare('SELECT * FROM experiment_attachments WHERE experiment_id = ? ORDER BY created_at, id').all(id) as ExperimentAttachment[],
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
    assertOwner(record, actor);
    return record;
  }
}

export const experimentService = new ExperimentService();
