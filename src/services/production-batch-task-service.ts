/** V6.0 F3：由已确认生产批次创建任务，并自动灌入六层任务上下文。 */
import { getDatabase } from '../main/database';
import { taskRepository } from '../repositories/task-repository';
import { TaskSource, TaskType, ConfidentialityLevel } from '../shared/enums';
import { historianImportService } from './historian-import-service';
import { recordConsumption } from './data-provenance-service';
import type { WindowAggregateLineageResult } from './window-aggregate-lineage-service';
import { productionBatchAccessService } from './production-batch-access-service';
import { auditRepository } from '../repositories/audit-repository';
import { persistTaskEvidenceWindow } from './task-evidence-window';
import { autopublishEvidenceSnapshot } from './evidence-snapshot-autopublish';
import { createProcessHistorianReader } from './authorized-historian-reader';

export interface CreateProductionBatchTaskInput {
  batch_id: string;
  task_name?: string;
  target_summary?: string;
  /** 同一生产批次 + 任务用途的调用幂等键；仅用于审计关联，不替代服务端去重。 */
  idempotency_key?: string;
  creator_name: string;
  creator_user_id?: number | null;
  /** D1：权威快照的发布者身份要经资源级授权校验，故角色必须由主进程会话显式带入。 */
  creator_role?: 'admin' | 'operator';
  responsible_user_id: number;
  executor_user_id: number;
  /**
   * U4（TC64-TASK-CREATE）：三者此前是硬编码写死（task_type=CURRENT_OPTIMIZATION、
   * confidentiality_level=NORMAL、forced_routing_policy 根本不设），
   * 生产批次数据往往比研发数据更敏感却被永远标成"普通"密级——是真实功能限制，不是设计取舍。
   * 现允许调用方显式指定，缺省时仍回退到原有默认值，不改变既有调用方行为。
   */
  task_type?: TaskType;
  confidentiality_level?: ConfidentialityLevel;
  forced_routing_policy?: string | null;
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

interface FrozenHistorianTaskConflicts {
  kind: 'historian_task_conflicts.v1';
  source_receipts: Array<{
    receipt_id: number;
    file_name: string;
    file_sha256: string;
    process_code: string;
    roles: Array<'CANONICAL_BACKING' | 'CONFLICT_ONLY'>;
  }>;
  conflicts: Array<{
    field_code: string;
    sampled_at: string;
    existing_receipt_id: number;
    existing_value: number;
    incoming_receipt_id: number;
    incoming_value: number;
  }>;
}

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
  /** D1：同事务发布的权威证据快照 id。复用既有任务时为 null（快照在首次建任务时已冻结）。 */
  evidence_snapshot_id?: string | null;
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
  private prepare(batchId: string): {
    batch: BatchRow;
    window: WindowRow;
    rows: Array<{ field_code: string; count: number; mean: number; min: number; max: number; mean_sq: number }>;
    sourceImportBatches: number[];
    fieldSourceImportBatchesByField: Record<string, number[]>;
    historianConflicts: FrozenHistorianTaskConflicts;
  } {
    const db = getDatabase();
    return db.transaction(() => {
      const batch = db.prepare('SELECT id,process_code,batch_no,status,data_quality_grade FROM production_batches WHERE id=?').get(batchId) as BatchRow | undefined;
      if (!batch) throw new Error('生产批次不存在');
      if (batch.status !== 'confirmed') throw new Error('只能从已确认的生产批次创建任务');
      const window = db.prepare(`SELECT id,window_start,window_end,confidence FROM batch_process_windows
        WHERE batch_id=? AND process_code=? ORDER BY confidence DESC,window_end DESC,id DESC LIMIT 1`).get(batchId, batch.process_code) as WindowRow | undefined;
      if (!window) throw new Error('生产批次缺少已确认的过程时间窗，不能自动生成上下文');

      const reader = createProcessHistorianReader(db, { processCode: batch.process_code, purpose: 'task' });
      const aggregates = new Map<string, { count: number; sum: number; sumSq: number; min: number; max: number }>();
      const sourcesByField = new Map<string, Set<number>>();
      const conflictSources = new Set<number>();
      const openConflicts = new Map<string, FrozenHistorianTaskConflicts['conflicts'][number]>();
      let cursor: string | undefined;
      do {
        const page = reader.readProcessWindow({ start: window.window_start, end: window.window_end, pageSize: 2000, ...(cursor ? { cursor } : {}) });
        for (const point of page.points) {
          let aggregate = aggregates.get(point.fieldCode);
          if (!aggregate) {
            aggregate = { count: 0, sum: 0, sumSq: 0, min: point.value, max: point.value };
            aggregates.set(point.fieldCode, aggregate);
          }
          aggregate.count += 1;
          aggregate.sum += point.value;
          aggregate.sumSq += point.value * point.value;
          aggregate.min = Math.min(aggregate.min, point.value);
          aggregate.max = Math.max(aggregate.max, point.value);
          let sources = sourcesByField.get(point.fieldCode);
          if (!sources) { sources = new Set<number>(); sourcesByField.set(point.fieldCode, sources); }
          for (const source of point.sources) sources.add(source.receiptId);
          for (const conflict of point.openConflicts) {
            const frozen = {
              field_code: point.fieldCode,
              sampled_at: point.sampledAt,
              existing_receipt_id: conflict.existingReceiptId,
              existing_value: conflict.existingValue,
              incoming_receipt_id: conflict.incomingReceiptId,
              incoming_value: conflict.incomingValue,
            };
            const key = JSON.stringify([frozen.field_code, frozen.sampled_at, frozen.existing_receipt_id,
              frozen.existing_value, frozen.incoming_receipt_id, frozen.incoming_value]);
            openConflicts.set(key, frozen);
            conflictSources.add(conflict.existingReceiptId);
            conflictSources.add(conflict.incomingReceiptId);
          }
        }
        if (page.hasMore && (!page.nextCursor || page.nextCursor === cursor)) throw new Error('字段数据分页游标无效，无法生成生产任务上下文');
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      const rows = [...aggregates.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([field_code, value]) => ({
        field_code, count: value.count, mean: value.sum / value.count, min: value.min, max: value.max,
        mean_sq: value.sumSq / value.count,
      }));
      if (!rows.length) throw new Error('过程时间窗内没有属于该工艺的可用离线导入测点，不能用空上下文或跨工艺数据伪造生产任务');
      const fieldSourceImportBatchesByField = Object.fromEntries([...sourcesByField.entries()]
        .map(([fieldCode, ids]) => [fieldCode, [...ids].sort((a, b) => a - b)]));
      const sourceImportBatches = [...new Set(Object.values(fieldSourceImportBatchesByField).flat())].sort((a, b) => a - b);
      const canonicalIds = new Set(sourceImportBatches);
      const allReceiptIds = [...new Set([...canonicalIds, ...conflictSources])].sort((a, b) => a - b);
      const receiptRows = allReceiptIds.length
        ? db.prepare(`SELECT batch_id,file_name,file_sha256,process_code,data_origin FROM historian_import_batches
            WHERE batch_id IN (${allReceiptIds.map(() => '?').join(',')})`).all(...allReceiptIds) as Array<{
              batch_id: number; file_name: string; file_sha256: string; process_code: string | null; data_origin: string | null;
            }>
        : [];
      const receiptById = new Map(receiptRows.map(receipt => [receipt.batch_id, receipt]));
      if (receiptById.size !== allReceiptIds.length || receiptRows.some(receipt =>
        receipt.process_code !== batch.process_code || receipt.data_origin !== 'IMPORTED' || !receipt.file_name.trim()
        || !/^[a-f0-9]{64}$/i.test(receipt.file_sha256))) {
        throw new Error('生产批次窗口的历史来源回执缺失、越工艺或不可验证，无法冻结来源冲突');
      }
      const sourceReceipts = allReceiptIds.map(receiptId => {
        const receipt = receiptById.get(receiptId)!;
        const roles: FrozenHistorianTaskConflicts['source_receipts'][number]['roles'] = [];
        if (canonicalIds.has(receiptId)) roles.push('CANONICAL_BACKING');
        if (conflictSources.has(receiptId) && !canonicalIds.has(receiptId)) roles.push('CONFLICT_ONLY');
        return { receipt_id: receipt.batch_id, file_name: receipt.file_name, file_sha256: receipt.file_sha256.toLowerCase(),
          process_code: receipt.process_code!, roles };
      });
      const historianConflicts: FrozenHistorianTaskConflicts = {
        kind: 'historian_task_conflicts.v1',
        source_receipts: sourceReceipts,
        conflicts: [...openConflicts.values()].sort((a, b) => a.field_code.localeCompare(b.field_code)
          || a.sampled_at.localeCompare(b.sampled_at) || a.existing_receipt_id - b.existing_receipt_id
          || a.incoming_receipt_id - b.incoming_receipt_id || a.existing_value - b.existing_value || a.incoming_value - b.incoming_value),
      };
      return { batch, window, rows, sourceImportBatches, fieldSourceImportBatchesByField, historianConflicts };
    })();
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
    const { batch, window, rows, sourceImportBatches, fieldSourceImportBatchesByField, historianConflicts } = prepared;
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
      // T1：同一生产批次同时只有**一个在办**的“当前优化”生产任务。这里在事务内查询，
      // 即便 renderer 重复点击或首次响应丢失后重试，也不会重复写上下文/血缘。
      //
      // V6.7 J54：**已结案（task_status='archived'）的任务不参与去重**。
      // 去重要拦的是"重复点击/重试"，不是"这个批次这辈子只能分析一次"。
      // 此前把结案任务也算进来，加上界面又不给结案任务「移入回收站」入口
      // （`is_archived` 是回收站标志，与 `task_status='archived'` 的业务结案不是一回事），
      // 结果是**批次走完一次全链后永久锁死**：去重命中结案任务、解锁入口被藏、
      // 只剩已记账为缺陷的「彻底删除」。而 M8 的 330 条已核验标签正要靠同一批次
      // 反复走「预测 → 化验回录」闭环攒出来。
      // 双击重放不受影响：刚建出来的任务是 draft，不是 archived。
      const existing = db.prepare(`SELECT id,task_code,responsible_user_id,executor_user_id,expert_note
        FROM analysis_tasks
        WHERE production_batch_id=? AND task_type=? AND task_source=?
          AND evidence_status='batch_confirmed' AND (is_archived IS NULL OR is_archived=0)
          AND (task_status IS NULL OR task_status <> 'archived')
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
      // U4：三项此前恒为写死值；这里改为"调用方显式指定则用之，否则回退旧默认值"，
      // 服务端仍是最终守门——枚举外的值一律回退，绝不让脏值落库。
      const taskType = input.task_type && Object.values(TaskType).includes(input.task_type)
        ? input.task_type : TaskType.CURRENT_OPTIMIZATION;
      const confidentialityLevel = input.confidentiality_level && Object.values(ConfidentialityLevel).includes(input.confidentiality_level)
        ? input.confidentiality_level : ConfidentialityLevel.NORMAL;
      const task = taskRepository.createTask({
        task_name: input.task_name?.trim() || `生产批次 ${batch.batch_no || batch.id} 分析任务`,
        task_type: taskType,
        task_source: TaskSource.MANUAL_CREATE,
        confidentiality_level: confidentialityLevel,
        target_summary: input.target_summary?.trim() || `由已确认生产批次 ${batch.batch_no || batch.id} 自动生成的六层分析上下文`,
        creator_name: input.creator_name || '系统',
        creator_user_id: input.creator_user_id ?? null,
        production_batch_id: batchId,
        process_code: batch.process_code,
        expert_note: graphContextNote ?? undefined,
        forced_routing_policy: input.forced_routing_policy ?? null,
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
      // O64-1/O64-3：把批次与上游回执一并交给落表入口，让窗口聚合值在同事务内拿到
      // 自己的 CALCULATED 派生血缘。没有这一步，多样本窗口下的任务事实永远找不到
      // 值/单位/时刻全等的血缘，权威快照 100% 阻断（这条产品主路径在常态下不可用）。
      const aggregateLineage: WindowAggregateLineageResult[] = [];
      historianImportService.fillTaskFromWindowStats(task.id, stats, {
        window_id: -1, batch_id: null, win_start: window.window_start, win_end: window.window_end,
        stats_json: '{}', status: 'confirmed', task_id: task.id, created_at: new Date().toISOString(), process_code: batch.process_code,
      }, {
        productionBatchId: batchId,
        upstreamImportBatchIds: sourceImportBatches,
        upstreamImportBatchIdsByField: fieldSourceImportBatchesByField,
        performedBy: input.creator_name || '系统',
        onLineage: result => aggregateLineage.push(result),
      });

      for (const row of rows) {
        const importBatchIds = fieldSourceImportBatchesByField[row.field_code] ?? [];
        for (const importBatchId of importBatchIds) {
          const lineage = db.prepare(`SELECT id FROM data_lineage_records
            WHERE entity_type='import_batch' AND entity_id=? AND field_code=?`).all(String(importBatchId), row.field_code) as Array<{ id: string }>;
          if (lineage.length) recordConsumption({ lineageIds: lineage.map(item => item.id), consumerType: 'task', consumerId: String(task.id), purpose: 'production_batch_task_context' }, db);
        }
      }
      // D1：权威证据快照在**同一事务**内发布。这是全部前置事实（任务、冻结证据窗、
      // 事实值、血缘消费记录）都齐备的最早时刻；被阻断则整包回滚，不留"任务已建、
      // 证据未冻结"的中间态——那正是工艺组态里快照下拉恒空的成因。
      const snapshot = autopublishEvidenceSnapshot(db, {
        task_id: task.id,
        batch_id: batchId,
        process_code: batch.process_code,
        window_start: window.window_start,
        window_end: window.window_end,
        actor_user_id: input.creator_user_id ?? 0,
        actor_name: input.creator_name || '系统',
        actor_role: input.creator_role === 'admin' ? 'admin' : 'operator',
        consumer_refs: { historian_conflicts: historianConflicts },
      });
      auditRepository.writeAuditLog({
        action_code: 'PRODUCTION_EVIDENCE_SNAPSHOT_AUTOPUBLISHED',
        action_target_type: 'analysis_task',
        action_target_id: task.id,
        action_target_uuid: batchId,
        operator_name: input.creator_name,
        detail_json: JSON.stringify({
          snapshot_id: snapshot.snapshot_id,
          artifact_uid: snapshot.artifact_uid,
          snapshot_sha256: snapshot.snapshot_sha256,
          evidence_timezone: snapshot.timezone,
          evidence_timezone_source: snapshot.timezone_source,
          anchors: snapshot.anchors,
        }),
      });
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
          // O64-1/O64-3：派生血缘的逐字段结果记进审计——降级（无上游、未核验）必须留痕，
          // 否则"快照发出来了但其中若干字段的血缘其实是 UNVERIFIED"这件事没人看得见。
          window_aggregate_lineage: aggregateLineage.map(result => ({
            recorded: result.recorded.length,
            verified: result.recorded.filter(row => row.verification_status === 'VERIFIED').length,
            skipped: result.skipped,
          })),
        }),
      });
      return { task_id: task.id, task_code: task.task_code, production_batch_id: batchId,
        process_code: batch.process_code, field_count: rows.length,
        evidence_snapshot_id: snapshot.snapshot_id,
        source_import_batches: sourceImportBatches, reused: false, assignment_updated: false,
        responsible_user_id: input.responsible_user_id,
        executor_user_id: input.executor_user_id };
    })();
  }
}

export const productionBatchTaskService = new ProductionBatchTaskService();
