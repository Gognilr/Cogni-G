/**
 * V6.1 P1：流水线状态聚合器（后端）。
 *
 * 只读依赖：docs/V6.1/PLAN-导入流水线与生产批次闭环.md 4.1、4.2、4.4 小节；
 * docs/V6.1/list.md 第三节裁定第 7 条。
 *
 * 职责边界（不得越界）：
 *  · 纯只读 SELECT，不做任何写操作，不新建平行状态表、不新增迁移；
 *  · 关联链无直接外键，按已核实的既有三表 JOIN 派生：
 *      historian_import_batches.batch_id
 *        → steady_state_windows.batch_id
 *        → batch_process_windows.steady_state_window_id
 *        → batch_process_windows.batch_id
 *        → production_batches.id
 *  · 每次调用都直接查库，不使用任何进程内缓存，保证刷新/重启后重算结果一致（PLAN 4.4）；
 *  · `data_quality_assessments/data_quality_events.batch_id` 指向 production_batches，不是
 *    导入回执本身。回执尚未派生出任何生产批次草稿时，质量步骤必须判定为 NOT_STARTED，
 *    绝不能因为查不到记录就误判为已完成（空结果集陷阱）。
 */
import { getDatabase } from '../main/database';
import type {
  PipelineLinkedProductionBatch,
  PipelineReceiptSummary,
  PipelineState,
  PipelineStepState,
} from '../shared/types/pipeline-state';
import { createProcessHistorianReader } from './authorized-historian-reader';

export class PipelineStateError extends Error {
  constructor(public readonly errorCode: string, message: string) {
    super(message);
    this.name = 'PipelineStateError';
  }
}

interface ImportBatchRow {
  batch_id: number;
  file_name: string;
  file_sha256: string;
  row_count: number;
  time_from: string | null;
  time_to: string | null;
  status: string;
  imported_by: string | null;
  imported_at: string;
  source_declared_by: string | null;
  source_declared_at: string | null;
  template_id: number | null;
  template_name: string | null;
  process_code: string | null;
}

interface ProductionBatchRow {
  id: string;
  batch_no: string;
  process_code: string;
  status: string;
  locked_at: string | null;
}

export class PipelineStateService {
  /** 聚合单个文件导入回执的六步流水线状态。回执不存在时抛出 RECEIPT_NOT_FOUND，不静默返回空态。 */
  getState(batchId: number): PipelineState {
    const db = getDatabase();

    const receiptRow = db
      .prepare(
        `SELECT batch_id, file_name, file_sha256, row_count, time_from, time_to, status,
                imported_by, imported_at, source_declared_by, source_declared_at,
                template_id, template_name, process_code
         FROM historian_import_batches WHERE batch_id = ?`
      )
      .get(batchId) as ImportBatchRow | undefined;
    if (!receiptRow) {
      throw new PipelineStateError('PIPELINE_RECEIPT_NOT_FOUND', `文件导入回执 ${batchId} 不存在`);
    }

    const unresolvedExceptionCount = Number(
      (
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM historian_mapping_exceptions
             WHERE import_batch_id = ?
               AND status IN ('OPEN','ASSIGNED','PENDING_APPROVAL')`
          )
          .get(batchId) as { n: number }
      ).n
    );

    const receipt: PipelineReceiptSummary = {
      batchId: receiptRow.batch_id,
      fileName: receiptRow.file_name,
      sourceDeclaredBy: receiptRow.source_declared_by,
      sourceDeclaredAt: receiptRow.source_declared_at,
      importedAt: receiptRow.imported_at,
      importedBy: receiptRow.imported_by,
      processCode: receiptRow.process_code,
      templateId: receiptRow.template_id,
      templateName: receiptRow.template_name,
      timeFrom: receiptRow.time_from,
      timeTo: receiptRow.time_to,
      rowCount: receiptRow.row_count,
      status: receiptRow.status,
      unresolvedExceptionCount,
    };

    // 关联生产批次：既有三表 JOIN，不新建平行表、不猜测批次归属。
    const linkedRows = db
      .prepare(
        `SELECT DISTINCT pb.id, pb.batch_no, pb.process_code, pb.status, pb.locked_at
         FROM steady_state_windows ssw
         JOIN batch_process_windows bpw ON bpw.steady_state_window_id = ssw.window_id
         JOIN production_batches pb ON pb.id = bpw.batch_id
         WHERE ssw.batch_id = ?
         ORDER BY pb.created_at ASC, pb.id ASC`
      )
      .all(batchId) as ProductionBatchRow[];
    const linkedProductionBatches: PipelineLinkedProductionBatch[] = linkedRows.map(row => ({
      id: row.id,
      batchNo: row.batch_no,
      processCode: row.process_code,
      status: row.status,
      lockedAt: row.locked_at,
    }));
    const linkedBatchIds = linkedProductionBatches.map(b => b.id);

    const steps: PipelineStepState[] = [
      this.sourceStep(receiptRow),
      this.templateStep(receiptRow),
      this.mappingStep(db, batchId, receiptRow.process_code),
      this.qualityStep(db, linkedBatchIds),
      this.steadyStateStep(db, batchId),
      this.batchAssemblyStep(linkedProductionBatches),
    ];

    return { receipt, steps, linkedProductionBatches };
  }

  /** 步骤①文件与来源：回执已存在（走到这里必然存在）；来源声明是否完整决定是否需处理。 */
  private sourceStep(receipt: ImportBatchRow): PipelineStepState {
    const declared = Boolean(receipt.source_declared_by) && Boolean(receipt.source_declared_at);
    return {
      step: 'source',
      status: declared ? 'COMPLETED' : 'NEEDS_ACTION',
      blockedCount: 0,
      pendingCount: declared ? 0 : 1,
      detail: {
        fileName: receipt.file_name,
        sourceDeclaredBy: receipt.source_declared_by,
        sourceDeclaredAt: receipt.source_declared_at,
      },
    };
  }

  /** 步骤②识别与模板：template_id/template_name 均落库才算已识别；无中间态可持久化，只有二态。 */
  private templateStep(receipt: ImportBatchRow): PipelineStepState {
    const recognized = receipt.template_id !== null && receipt.template_name !== null;
    return {
      step: 'template',
      status: recognized ? 'COMPLETED' : 'NOT_STARTED',
      blockedCount: 0,
      pendingCount: 0,
      detail: {
        templateId: receipt.template_id,
        templateName: receipt.template_name,
        processCode: receipt.process_code,
      },
    };
  }

  /** 步骤③位号映射：unmapped 仍阻断；映射数按本回执支持的规范字段键去重。 */
  private mappingStep(db: ReturnType<typeof getDatabase>, batchId: number, processCode: string | null): PipelineStepState {
    const unmappedCount = Number(
      (db.prepare('SELECT COUNT(*) AS n FROM historian_unmapped_rows WHERE batch_id = ?').get(batchId) as { n: number }).n
    );
    // Q-130：给人看的是「几个位号」不是「几行数据」；一个位号一千行不能显示成一千
    const unmappedTagCount = Number(
      (db.prepare('SELECT COUNT(DISTINCT tag_name) AS n FROM historian_unmapped_rows WHERE batch_id = ?').get(batchId) as { n: number }).n
    );
    const mappedCount = db.transaction(() => {
      let count = 0;
      if (!processCode || !db.prepare('SELECT 1 FROM process_defs WHERE process_code=?').get(processCode)) return count;
      const reader = createProcessHistorianReader(db, { processCode, purpose: 'receipt' });
      let cursor: string | undefined;
      do {
        const page = reader.readReceiptContribution({ batchId, pageSize: 500, ...(cursor ? { cursor } : {}) });
        for (const point of page.points) {
          if (point.sources.some(source => source.receiptId === batchId)) count += 1;
        }
        cursor = page.hasMore ? page.nextCursor ?? undefined : undefined;
      } while (cursor);
      return count;
    })();
    let status: PipelineStepState['status'];
    if (unmappedCount > 0) status = 'NEEDS_ACTION';
    else if (mappedCount > 0) status = 'COMPLETED';
    else status = 'NOT_STARTED';
    return {
      step: 'mapping',
      status,
      blockedCount: unmappedTagCount,
      pendingCount: 0,
      detail: { unmappedRowCount: unmappedCount, unmappedTagCount, mappedSampleCount: mappedCount },
    };
  }

  /**
   * 步骤④质量检查：`data_quality_assessments/data_quality_events.batch_id` 指向的是
   * production_batches，不是导入回执。回执尚无关联生产批次时必须判 NOT_STARTED，
   * 不得因为查不到记录就误判为已完成，也不得把无关批次的未解决事件算到本回执头上。
   */
  private qualityStep(db: ReturnType<typeof getDatabase>, linkedBatchIds: string[]): PipelineStepState {
    if (linkedBatchIds.length === 0) {
      return {
        step: 'quality',
        status: 'NOT_STARTED',
        blockedCount: 0,
        pendingCount: 0,
        detail: { linkedBatchCount: 0, unresolvedEventCount: 0, assessedBatchCount: 0 },
      };
    }
    const placeholders = linkedBatchIds.map(() => '?').join(',');
    const unresolvedEventCount = Number(
      (
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM data_quality_events
             WHERE resolved = 0 AND batch_id IN (${placeholders})`
          )
          .get(...linkedBatchIds) as { n: number }
      ).n
    );
    const assessedBatchCount = Number(
      (
        db
          .prepare(
            `SELECT COUNT(DISTINCT batch_id) AS n FROM data_quality_assessments
             WHERE batch_id IN (${placeholders})`
          )
          .get(...linkedBatchIds) as { n: number }
      ).n
    );
    let status: PipelineStepState['status'];
    if (unresolvedEventCount > 0) status = 'NEEDS_ACTION';
    else if (assessedBatchCount > 0) status = 'COMPLETED';
    else status = 'NOT_STARTED';
    return {
      step: 'quality',
      status,
      blockedCount: unresolvedEventCount,
      pendingCount: 0,
      detail: { linkedBatchCount: linkedBatchIds.length, unresolvedEventCount, assessedBatchCount },
    };
  }

  /** 步骤⑤稳态与对齐：候选窗待确认；全部确认（无候选）才算完成；无窗口记录则未开始。 */
  private steadyStateStep(db: ReturnType<typeof getDatabase>, batchId: number): PipelineStepState {
    const candidateCount = Number(
      (
        db
          .prepare("SELECT COUNT(*) AS n FROM steady_state_windows WHERE batch_id = ? AND status = 'candidate'")
          .get(batchId) as { n: number }
      ).n
    );
    const confirmedCount = Number(
      (
        db
          .prepare("SELECT COUNT(*) AS n FROM steady_state_windows WHERE batch_id = ? AND status = 'confirmed'")
          .get(batchId) as { n: number }
      ).n
    );
    let status: PipelineStepState['status'];
    if (candidateCount > 0) status = 'NEEDS_ACTION';
    else if (confirmedCount > 0) status = 'COMPLETED';
    else status = 'NOT_STARTED';
    return {
      step: 'steady_state',
      status,
      blockedCount: 0,
      pendingCount: candidateCount,
      detail: { candidateWindowCount: candidateCount, confirmedWindowCount: confirmedCount },
    };
  }

  /** 步骤⑥批次组装：无关联生产批次→未开始；存在未确认草稿→需处理；全部 confirmed→完成。 */
  private batchAssemblyStep(linked: PipelineLinkedProductionBatch[]): PipelineStepState {
    if (linked.length === 0) {
      return {
        step: 'batch_assembly',
        status: 'NOT_STARTED',
        blockedCount: 0,
        pendingCount: 0,
        detail: { linkedBatchCount: 0, unconfirmedBatchCount: 0 },
      };
    }
    const unconfirmed = linked.filter(b => b.status !== 'confirmed');
    const status: PipelineStepState['status'] = unconfirmed.length > 0 ? 'NEEDS_ACTION' : 'COMPLETED';
    return {
      step: 'batch_assembly',
      status,
      blockedCount: 0,
      pendingCount: unconfirmed.length,
      detail: { linkedBatchCount: linked.length, unconfirmedBatchCount: unconfirmed.length },
    };
  }
}

export const pipelineStateService = new PipelineStateService();
