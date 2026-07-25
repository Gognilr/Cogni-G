/** V6.0 F3：由已确认生产批次创建任务，并自动灌入六层任务上下文。 */
import { getDatabase } from '../main/database';
import { taskRepository } from '../repositories/task-repository';
import { TaskSource, TaskType, ConfidentialityLevel } from '../shared/enums';
import { historianImportService } from './historian-import-service';
import { recordConsumption } from './data-provenance-service';

export interface CreateProductionBatchTaskInput {
  batch_id: string;
  task_name?: string;
  target_summary?: string;
  creator_name: string;
  creator_user_id?: number | null;
}

interface BatchRow { id: string; process_code: string; batch_no: string | null; status: string; data_quality_grade: string | null; }
interface WindowRow { id: string; window_start: string; window_end: string; }
interface Stat { mean: number; std: number; slope: number; n: number; }

function validId(value: unknown): string {
  const id = typeof value === 'string' ? value.trim() : '';
  if (!id || id.length > 128) throw new Error('batch_id 无效');
  return id;
}

class ProductionBatchTaskService {
  create(input: CreateProductionBatchTaskInput): { task_id: number; production_batch_id: string; process_code: string; field_count: number; source_import_batches: number[] } {
    const batchId = validId(input.batch_id);
    const db = getDatabase();
    const batch = db.prepare('SELECT id,process_code,batch_no,status,data_quality_grade FROM production_batches WHERE id=?').get(batchId) as BatchRow | undefined;
    if (!batch) throw new Error('生产批次不存在');
    if (batch.status !== 'confirmed') throw new Error('只能从已确认的生产批次创建任务');
    const window = db.prepare(`SELECT id,window_start,window_end FROM batch_process_windows
      WHERE batch_id=? AND process_code=? ORDER BY confidence DESC,window_end DESC,id DESC LIMIT 1`).get(batchId, batch.process_code) as WindowRow | undefined;
    if (!window) throw new Error('生产批次缺少已确认的过程时间窗，不能自动生成上下文');

    const rows = db.prepare(`SELECT field_code,COUNT(*) AS count,AVG(value) AS mean,
      MIN(value) AS min,MAX(value) AS max,AVG(value * value) AS mean_sq,
      MIN(batch_id) AS import_batch_id
      FROM historian_samples WHERE sampled_at>=? AND sampled_at<=? AND value IS NOT NULL
      GROUP BY field_code ORDER BY field_code`).all(window.window_start, window.window_end) as Array<{
      field_code: string; count: number; mean: number; min: number; max: number; mean_sq: number; import_batch_id: number | null;
    }>;
    if (!rows.length) throw new Error('过程时间窗内没有可用的离线导入测点，不能用空上下文伪造生产任务');

    const stats: Record<string, Stat> = {};
    const importBatchIds = new Set<number>();
    for (const row of rows) {
      const variance = Math.max(0, row.mean_sq - row.mean * row.mean);
      stats[row.field_code] = { mean: row.mean, std: Math.sqrt(variance), slope: 0, n: row.count };
      if (Number.isInteger(row.import_batch_id) && Number(row.import_batch_id) > 0) importBatchIds.add(Number(row.import_batch_id));
    }

    return db.transaction(() => {
      const task = taskRepository.createTask({
        task_name: input.task_name?.trim() || `生产批次 ${batch.batch_no || batch.id} 分析任务`,
        task_type: TaskType.CURRENT_OPTIMIZATION,
        task_source: TaskSource.MANUAL_CREATE,
        confidentiality_level: ConfidentialityLevel.NORMAL,
        target_summary: input.target_summary?.trim() || `由已确认生产批次 ${batch.batch_no || batch.id} 自动生成的六层分析上下文`,
        creator_name: input.creator_name || '系统',
        creator_user_id: input.creator_user_id ?? null,
        production_batch_id: batchId,
      });
      db.prepare('UPDATE analysis_tasks SET process_code=?,evidence_status=?,data_quality_grade=? WHERE id=?')
        .run(batch.process_code, 'batch_confirmed', batch.data_quality_grade, task.id);
      historianImportService.fillTaskFromWindowStats(task.id, stats, {
        window_id: -1, batch_id: null, win_start: window.window_start, win_end: window.window_end,
        stats_json: '{}', status: 'confirmed', task_id: task.id, created_at: new Date().toISOString(), process_code: batch.process_code,
      });

      for (const importBatchId of importBatchIds) {
        const lineage = db.prepare(`SELECT id FROM data_lineage_records
          WHERE entity_type='import_batch' AND entity_id=? AND field_code IN (${rows.map(() => '?').join(',')})`).all(String(importBatchId), ...rows.map(r => r.field_code)) as Array<{ id: string }>;
        if (lineage.length) recordConsumption({ lineageIds: lineage.map(r => r.id), consumerType: 'task', consumerId: String(task.id), purpose: 'production_batch_task_context' }, db);
      }
      return { task_id: task.id, production_batch_id: batchId, process_code: batch.process_code, field_count: rows.length, source_import_batches: [...importBatchIds].sort((a, b) => a - b) };
    })();
  }
}

export const productionBatchTaskService = new ProductionBatchTaskService();
