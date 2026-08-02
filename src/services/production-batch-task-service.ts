/** V6.0 F3：由已确认生产批次创建任务，并自动灌入六层任务上下文。 */
import { getDatabase } from '../main/database';
import { taskRepository } from '../repositories/task-repository';
import { TaskSource, TaskType, ConfidentialityLevel } from '../shared/enums';
import { historianImportService } from './historian-import-service';
import { recordConsumption } from './data-provenance-service';
import { productionBatchAccessService } from './production-batch-access-service';
import { auditRepository } from '../repositories/audit-repository';
import { persistTaskEvidenceWindow } from './task-evidence-window';

export interface CreateProductionBatchTaskInput {
  batch_id: string;
  task_name?: string;
  target_summary?: string;
  /** 同一生产批次 + 任务用途的调用幂等键；仅用于审计关联，不替代服务端去重。 */
  idempotency_key?: string;
  creator_name: string;
  creator_user_id?: number | null;
  responsible_user_id: number;
  executor_user_id: number;
  /** V6.2 W5：服务器生成的图上建任务上下文收据，落在既有 expert_note，不新增平行事实表。 */
  graph_context?: {
    contract: 'graph_task_generation.v1';
    snapshot_id: string;
    window_start: string;
    window_end: string;
    node_ids: string[];
    anchor_node_id: string | null;
    preview_sha256: string;
  };
}

interface BatchRow { id: string; process_code: string; batch_no: string | null; status: string; data_quality_grade: string | null; }
interface WindowRow { id: string; window_start: string; window_end: string; confidence: number | null; }
interface Stat { mean: number; std: number; slope: number; n: number; }

export interface ProductionBatchTaskPreview {
  production_batch_id: string;
  batch_no: string | null;
  process_code: string;
  data_quality_grade: string | null;
  process_window_id: string;
  window_start: string;
  window_end: string;
  window_confidence: number | null;
  field_count: number;
  source_import_batches: number[];
  default_task_name: string;
  default_target_summary: string;
}

export interface ProductionBatchTaskResult {
  task_id: number;
  task_code: string;
  production_batch_id: string;
  process_code: string;
  field_count: number;
  source_import_batches: number[];
  reused: boolean;
  assignment_updated: boolean;
  responsible_user_id: number;
  executor_user_id: number;
}

function validId(value: unknown): string {
  const id = typeof value === 'string' ? value.trim() : '';
  if (!id || id.length > 128) throw new Error('batch_id 无效');
  return id;
}

class ProductionBatchTaskService {
  private prepare(batchId: string): { batch: BatchRow; window: WindowRow; rows: Array<{ field_code: string; count: number; mean: number; min: number; max: number; mean_sq: number }>; sourceImportBatches: number[] } {
    const db = getDatabase();
    const batch = db.prepare('SELECT id,process_code,batch_no,status,data_quality_grade FROM production_batches WHERE id=?').get(batchId) as BatchRow | undefined;
    if (!batch) throw new Error('生产批次不存在');
    if (batch.status !== 'confirmed') throw new Error('只能从已确认的生产批次创建任务');
    const window = db.prepare(`SELECT id,window_start,window_end,confidence FROM batch_process_windows
      WHERE batch_id=? AND process_code=? ORDER BY confidence DESC,window_end DESC,id DESC LIMIT 1`).get(batchId, batch.process_code) as WindowRow | undefined;
    if (!window) throw new Error('生产批次缺少已确认的过程时间窗，不能自动生成上下文');

    const rows = db.prepare(`SELECT s.field_code,COUNT(*) AS count,AVG(s.value) AS mean,
      MIN(s.value) AS min,MAX(s.value) AS max,AVG(s.value * s.value) AS mean_sq
      FROM historian_samples s
      JOIN field_dictionary f ON f.field_code=s.field_code
      WHERE s.sampled_at>=? AND s.sampled_at<=? AND s.value IS NOT NULL AND f.process_code=?
      GROUP BY s.field_code ORDER BY s.field_code`).all(window.window_start, window.window_end, batch.process_code) as Array<{
      field_code: string; count: number; mean: number; min: number; max: number; mean_sq: number;
    }>;
    if (!rows.length) throw new Error('过程时间窗内没有属于该工艺的可用离线导入测点，不能用空上下文或跨工艺数据伪造生产任务');

    const sourceImportBatches = (db.prepare(`SELECT DISTINCT s.batch_id
      FROM historian_samples s
      JOIN field_dictionary f ON f.field_code=s.field_code
      WHERE s.sampled_at>=? AND s.sampled_at<=? AND s.value IS NOT NULL AND f.process_code=?
      ORDER BY s.batch_id`).all(window.window_start, window.window_end, batch.process_code) as Array<{ batch_id: number }>)
      .map(row => row.batch_id)
      .filter(id => Number.isSafeInteger(id) && id > 0);
    return { batch, window, rows, sourceImportBatches };
  }

  preview(input: Pick<CreateProductionBatchTaskInput, 'batch_id'>): ProductionBatchTaskPreview {
    const batchId = validId(input.batch_id);
    const prepared = this.prepare(batchId);
    const batchLabel = prepared.batch.batch_no || prepared.batch.id;
    return {
      production_batch_id: batchId,
      batch_no: prepared.batch.batch_no,
      process_code: prepared.batch.process_code,
      data_quality_grade: prepared.batch.data_quality_grade,
      process_window_id: prepared.window.id,
      window_start: prepared.window.window_start,
      window_end: prepared.window.window_end,
      window_confidence: prepared.window.confidence,
      field_count: prepared.rows.length,
      source_import_batches: prepared.sourceImportBatches,
      default_task_name: `生产批次 ${batchLabel} 分析任务`,
      default_target_summary: `由已确认生产批次 ${batchLabel} 自动生成的六层分析上下文`,
    };
  }

  create(input: CreateProductionBatchTaskInput): ProductionBatchTaskResult {
    const batchId = validId(input.batch_id);
    const prepared = this.prepare(batchId);
    const { batch, window, rows, sourceImportBatches } = prepared;
    const db = getDatabase();
    if (!Number.isInteger(input.responsible_user_id) || input.responsible_user_id <= 0
      || !Number.isInteger(input.executor_user_id) || input.executor_user_id <= 0) {
      throw new Error('生产批次建任务必须显式指定有效的责任人和执行人');
    }
    productionBatchAccessService.assertAssignees(
      batchId,
      input.responsible_user_id,
      input.executor_user_id,
    );

    const stats: Record<string, Stat> = {};
    for (const row of rows) {
      const variance = Math.max(0, row.mean_sq - row.mean * row.mean);
      stats[row.field_code] = { mean: row.mean, std: Math.sqrt(variance), slope: 0, n: row.count };
    }

    const graphContextNote = input.graph_context
      ? `[graph_task_generation.v1] ${JSON.stringify(input.graph_context)}`
      : null;
    return db.transaction(() => {
      // T1：同一生产批次只生成一个“当前优化”用途的生产任务。这里在事务内查询，
      // 即便 renderer 重复点击或首次响应丢失后重试，也不会重复写上下文/血缘。
      const existing = db.prepare(`SELECT id,task_code,responsible_user_id,executor_user_id,expert_note
        FROM analysis_tasks
        WHERE production_batch_id=? AND task_type=? AND task_source=?
          AND evidence_status='batch_confirmed' AND (is_archived IS NULL OR is_archived=0)
        ORDER BY id ASC LIMIT 1`)
        .get(batchId, TaskType.CURRENT_OPTIMIZATION, TaskSource.MANUAL_CREATE) as {
          id: number;
          task_code: string;
          responsible_user_id: number | null;
          executor_user_id: number | null;
          expert_note: string | null;
        } | undefined;
      if (existing) {
        const existingGraphNote = existing.expert_note?.split('\n')
          .find((line) => line.startsWith('[graph_task_generation.v1]')) ?? null;
        if (graphContextNote && existingGraphNote && existingGraphNote !== graphContextNote) {
          throw new Error('同一生产批次的既有任务已绑定不同图上子图上下文，禁止静默替换图谱版本或证据窗');
        }
        if (graphContextNote && !existingGraphNote) {
          db.prepare(`UPDATE analysis_tasks
            SET expert_note = CASE
              WHEN expert_note IS NULL OR TRIM(expert_note) = '' THEN ?
              ELSE expert_note || char(10) || ?
            END,
            updated_at=?
            WHERE id=?`).run(graphContextNote, graphContextNote, new Date().toISOString(), existing.id);
        }
        const unassigned = existing.responsible_user_id == null && existing.executor_user_id == null;
        if (!unassigned && (existing.responsible_user_id !== input.responsible_user_id
          || existing.executor_user_id !== input.executor_user_id)) {
          throw new Error('同一生产批次的既有任务已分派给其他责任人或执行人，禁止幂等重放静默改派');
        }
        if (unassigned) {
          db.prepare(`UPDATE analysis_tasks SET responsible_user_id=?,executor_user_id=?,updated_at=?
            WHERE id=? AND responsible_user_id IS NULL AND executor_user_id IS NULL`).run(
            input.responsible_user_id,
            input.executor_user_id,
            new Date().toISOString(),
            existing.id,
          );
          auditRepository.writeAuditLog({
            action_code: 'PRODUCTION_BATCH_TASK_ASSIGNED',
            action_target_type: 'analysis_task',
            action_target_id: existing.id,
            action_target_uuid: batchId,
            operator_name: input.creator_name,
            detail_json: JSON.stringify({
              responsible_user_id: input.responsible_user_id,
              executor_user_id: input.executor_user_id,
              reused_task: true,
            }),
          });
        }
        return { task_id: existing.id, task_code: existing.task_code, production_batch_id: batchId,
          process_code: batch.process_code, field_count: rows.length,
          source_import_batches: sourceImportBatches, reused: true,
          assignment_updated: unassigned,
          responsible_user_id: input.responsible_user_id,
          executor_user_id: input.executor_user_id };
      }
      const task = taskRepository.createTask({
        task_name: input.task_name?.trim() || `生产批次 ${batch.batch_no || batch.id} 分析任务`,
        task_type: TaskType.CURRENT_OPTIMIZATION,
        task_source: TaskSource.MANUAL_CREATE,
        confidentiality_level: ConfidentialityLevel.NORMAL,
        target_summary: input.target_summary?.trim() || `由已确认生产批次 ${batch.batch_no || batch.id} 自动生成的六层分析上下文`,
        creator_name: input.creator_name || '系统',
        creator_user_id: input.creator_user_id ?? null,
        production_batch_id: batchId,
        expert_note: graphContextNote ?? undefined,
      });
      db.prepare(`UPDATE analysis_tasks
        SET process_code=?,evidence_status=?,data_quality_grade=?,
            responsible_user_id=?,executor_user_id=?
        WHERE id=?`).run(
        batch.process_code,
        'batch_confirmed',
        batch.data_quality_grade,
        input.responsible_user_id,
        input.executor_user_id,
        task.id,
      );
      // M10：任务落库时同事务写下标准证据窗——就是本次实际取数的那个过程窗。
      // 没有这一列，历史上下文只能拿 created_at 当参考时间，把「今天」当成「这批数据发生的时候」。
      persistTaskEvidenceWindow(db, task.id, window.window_start, window.window_end, 'batch_process_window');
      historianImportService.fillTaskFromWindowStats(task.id, stats, {
        window_id: -1, batch_id: null, win_start: window.window_start, win_end: window.window_end,
        stats_json: '{}', status: 'confirmed', task_id: task.id, created_at: new Date().toISOString(), process_code: batch.process_code,
      });

      for (const importBatchId of sourceImportBatches) {
        const lineage = db.prepare(`SELECT id FROM data_lineage_records
          WHERE entity_type='import_batch' AND entity_id=? AND field_code IN (${rows.map(() => '?').join(',')})`).all(String(importBatchId), ...rows.map(r => r.field_code)) as Array<{ id: string }>;
        if (lineage.length) recordConsumption({ lineageIds: lineage.map(r => r.id), consumerType: 'task', consumerId: String(task.id), purpose: 'production_batch_task_context' }, db);
      }
      auditRepository.writeAuditLog({
        action_code: 'PRODUCTION_BATCH_TASK_CREATED',
        action_target_type: 'analysis_task',
        action_target_id: task.id,
        action_target_uuid: batchId,
        operator_name: input.creator_name,
        detail_json: JSON.stringify({
          production_batch_id: batchId,
          process_code: batch.process_code,
          field_count: rows.length,
          source_import_batches: sourceImportBatches,
          responsible_user_id: input.responsible_user_id,
          executor_user_id: input.executor_user_id,
          idempotency_key: input.idempotency_key || null,
        }),
      });
      return { task_id: task.id, task_code: task.task_code, production_batch_id: batchId,
        process_code: batch.process_code, field_count: rows.length,
        source_import_batches: sourceImportBatches, reused: false, assignment_updated: false,
        responsible_user_id: input.responsible_user_id,
        executor_user_id: input.executor_user_id };
    })();
  }
}

export const productionBatchTaskService = new ProductionBatchTaskService();
