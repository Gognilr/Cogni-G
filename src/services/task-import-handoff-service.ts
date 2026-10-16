/** V6.8 B5：把已经导入的文件回执原子交接给一个分析任务。 */
import crypto from 'crypto';
import { getDatabase } from '../main/database';
import { semanticHashRef, semanticSha256Hex } from '../shared/contracts/canonical-hash';
import { ConfidentialityLevel, TaskSource, TaskType } from '../shared/enums';
import { taskRepository } from '../repositories/task-repository';
import { auditRepository } from '../repositories/audit-repository';
import { historianImportService } from './historian-import-service';
import { persistTaskEvidenceWindow } from './task-evidence-window';
import { publishTaskFileEvidenceSnapshot } from './task-file-evidence-snapshot-service';
import { isLimsLabReceipt, selectLabValues, writeLabValuesToTask } from './lims-lab-handoff';
import { isScaleupDeductionTask } from '../shared/scaleup-deduction-exclusion';
import {
  selectEvidenceWindow, loadReceiptSeries, steadyKeyFieldsFor, trendForCard, fieldsOutsideWindow,
  type EvidenceWindowMode, type EvidenceWindowSelection,
} from './file-evidence-window';

export interface TaskImportHandoffInput {
  batch_id: number;
  /** 仅更正后重新分析服务传入；与普通首次交接分开幂等。 */
  correction_id?: number;
  process_code: string;
  mode: 'create' | 'attach';
  task_id?: number;
  analysis_purpose: string;
  actor: { user_id: number; name: string };
  /** V6.8 S3-6：证据时段。auto（默认）= 文件末段最近一段稳态时段，找不到退回整份；whole_file = 整份文件。 */
  window_mode?: EvidenceWindowMode;
}

export interface TaskImportHandoffResult {
  task_id: number;
  task_name: string;
  receipt_id: number;
  /** V6.8 S3-5：LIMS_LAB_RESULTS = 化验文件回执（化验值落任务产品层；链接表的物理 source_kind 仍记 HISTORIAN_TIMESERIES，见 handoff 内注释） */
  source_kind: 'HISTORIAN_TIMESERIES' | 'CONTROLLED_FACTS' | 'LIMS_LAB_RESULTS';
  added_field_count: number;
  linked_only: boolean;
  idempotent_replay: boolean;
  /** V6.8 S3-6：本次实际使用的证据时段（受控事实回执与幂等回放为 null） */
  evidence_window: EvidenceWindowSelection | null;
  /** S3-6 复核 R2：所选时段内没有样本、因而未补入任务的字段（人话名；整份文件 / 回放为空） */
  omitted_field_names: string[];
  /** V6.8 S3-5：化验回执的落值口径说明（其余回执为 null） */
  lab: {
    written: number; basis: 'LAG_ALIGNED_TO_EVIDENCE_WINDOW' | 'LATEST_SAMPLE'; evidence_window: { start: string; end: string } | null;
    /** 每个化验项目实际落到的任务值表（与时序交接同分层规则） */
    tables: Record<string, string>;
    /** 预测台账实绩回填结果（取不到具名回录人时不回填） */
    ledger: { filled: string[]; skipped: Array<{ field_code: string; reason: string }> };
  } | null;
}

interface ReceiptRow {
  batch_id: number;
  file_name: string;
  file_sha256: string;
  status: string;
  process_code: string | null;
  time_from: string | null;
  time_to: string | null;
}

interface AggregatedField {
  mean: number;
  std: number;
  slope: number;
  n: number;
  start: string;
  end: string;
}

interface AggregateResult {
  stats: Record<string, AggregatedField>;
  start: string | null;
  end: string | null;
}

function fail(errorCode: string, message: string): never {
  throw Object.assign(new Error(message), { errorCode });
}

function normalizeText(value: unknown, field: string, max: number): string {
  const result = String(value ?? '').trim();
  if (!result || result.length > max) fail('B5_INVALID_INPUT', `${field} 不能为空且不能超过 ${max} 个字符`);
  return result;
}

function aggregateReceiptSamples(batchId: number, range?: { start: string; end: string } | null): AggregateResult {
  const fromMs = range ? Date.parse(range.start) : Number.NEGATIVE_INFINITY;
  const toMs = range ? Date.parse(range.end) : Number.POSITIVE_INFINITY;
  const db = getDatabase();
  const rows = db.prepare(`SELECT field_code,sampled_at,value FROM historian_samples
    WHERE batch_id=? ORDER BY field_code,sampled_at`).iterate(batchId) as Iterable<{
      field_code: string; sampled_at: string; value: number;
    }>;
  const working = new Map<string, {
    n: number; mean: number; m2: number; start: string; end: string;
  }>();
  let start: string | null = null;
  let end: string | null = null;
  for (const row of rows) {
    const fieldCode = String(row.field_code || '').trim();
    const sampledAt = String(row.sampled_at || '').trim();
    const value = Number(row.value);
    if (!fieldCode || !sampledAt || !Number.isFinite(value)) continue;
    if (range) {   // S3-6：只汇总所选证据时段内的样本（时间按 Date.parse，与选窗同口径）
      const t = Date.parse(sampledAt);
      if (!Number.isFinite(t) || t < fromMs || t > toMs) continue;
    }
    let acc = working.get(fieldCode);
    if (!acc) {
      acc = { n: 0, mean: 0, m2: 0, start: sampledAt, end: sampledAt };
      working.set(fieldCode, acc);
    }
    acc.n += 1;
    const delta = value - acc.mean;
    acc.mean += delta / acc.n;
    acc.m2 += delta * (value - acc.mean);
    if (sampledAt < acc.start) acc.start = sampledAt;
    if (sampledAt > acc.end) acc.end = sampledAt;
    if (start == null || sampledAt < start) start = sampledAt;
    if (end == null || sampledAt > end) end = sampledAt;
  }
  const stats: Record<string, AggregatedField> = {};
  for (const [fieldCode, acc] of working) {
    stats[fieldCode] = {
      mean: acc.mean,
      std: Math.sqrt(Math.max(0, acc.m2 / acc.n)),
      slope: 0,
      n: acc.n,
      start: acc.start,
      end: acc.end,
    };
  }
  return { stats, start, end };
}

/** 字段人话名（字典 field_name；查不到时退回编码，不吞掉这一项） */
function fieldNames(db: ReturnType<typeof getDatabase>, codes: string[]): string[] {
  if (codes.length === 0) return [];
  const rows = db.prepare(`SELECT field_code,field_name FROM field_dictionary
    WHERE field_code IN (${codes.map(() => '?').join(',')})`).all(...codes) as Array<{ field_code: string; field_name: string | null }>;
  const byCode = new Map(rows.map(row => [row.field_code, row.field_name]));
  return codes.map(code => String(byCode.get(code) || '').trim() || code);
}

function taskHasAnyField(db: ReturnType<typeof getDatabase>, taskId: number, fields: string[]): string[] {
  if (fields.length === 0) return [];
  const placeholders = fields.map(() => '?').join(',');
  const existing = new Set<string>();
  const queries = [
    `SELECT field_code AS code FROM task_process_metric_values WHERE task_id=? AND field_code IN (${placeholders})`,
    `SELECT result_code AS code FROM task_stage_result_values WHERE task_id=? AND result_code IN (${placeholders})`,
    `SELECT field_code AS code FROM task_product_result_values WHERE task_id=? AND field_code IN (${placeholders})`,
    `SELECT field_code AS code FROM task_raw_material_metric_values WHERE task_id=? AND field_code IN (${placeholders})`,
  ];
  for (const sql of queries) {
    for (const row of db.prepare(sql).all(taskId, ...fields) as Array<{ code: string }>) existing.add(row.code);
  }
  return [...existing].sort();
}

function defaultTaskName(fileName: string): string {
  const base = String(fileName || '导入文件').replace(/\.[^.]+$/, '').trim() || '导入文件';
  return `${base.slice(0, 175)} · 文件分析`;
}

function idempotencyKey(input: TaskImportHandoffInput, taskId: number | null): string {
  return semanticHashRef('task.import-handoff-key.v1', {
    batch_id: input.batch_id,
    ...(input.correction_id ? { correction_id: input.correction_id } : {}),
    mode: input.mode,
    task_id: taskId,
  });
}

export const taskImportHandoffService = {
  handoff(input: TaskImportHandoffInput): TaskImportHandoffResult {
    const db = getDatabase();
    const batchId = Number(input.batch_id);
    const processCode = normalizeText(input.process_code, '工艺', 64);
    const purpose = normalizeText(input.analysis_purpose, '分析目的', 1000);
    const actorId = Number(input.actor?.user_id);
    const actorName = normalizeText(input.actor?.name, '当前操作人', 200);
    if (!Number.isSafeInteger(batchId) || batchId <= 0) fail('B5_INVALID_INPUT', '导入回执编号无效');
    if (!Number.isSafeInteger(actorId) || actorId <= 0) fail('B5_INVALID_ACTOR', '当前登录操作人无效');
    if (input.mode !== 'create' && input.mode !== 'attach') fail('B5_INVALID_INPUT', '任务操作类型无效');
    const requestedTaskId = input.mode === 'attach' ? Number(input.task_id) : null;
    if (input.mode === 'attach' && (!Number.isSafeInteger(requestedTaskId) || (requestedTaskId as number) <= 0)) {
      fail('B5_INVALID_INPUT', '补进已有任务时必须指定任务');
    }

    const receipt = db.prepare(`SELECT batch_id,file_name,file_sha256,status,process_code,time_from,time_to
      FROM historian_import_batches WHERE batch_id=?`).get(batchId) as ReceiptRow | undefined;
    if (!receipt) fail('B5_RECEIPT_NOT_FOUND', `导入回执 #${batchId} 不存在`);
    if (!/^[a-f0-9]{64}$/i.test(receipt.file_sha256)) fail('B5_RECEIPT_INVALID', '导入回执缺少有效文件指纹');
    if (receipt.process_code && receipt.process_code !== processCode) {
      fail('B5_PROCESS_MISMATCH', `回执所属工艺 ${receipt.process_code} 与当前选择的工艺不一致`);
    }
    if (!db.prepare('SELECT 1 FROM process_defs WHERE process_code=?').get(processCode)) {
      fail('B5_PROCESS_NOT_FOUND', `工艺 ${processCode} 尚未登记`);
    }
    const sampleCount = Number((db.prepare('SELECT COUNT(*) AS n FROM historian_samples WHERE batch_id=?')
      .get(batchId) as { n: number }).n);
    // S3-5：化验文件回执（样本带 LIMS 化验血缘）单独走化验落值口径，不套时序的末段稳态选窗。
    const isLab = sampleCount > 0 && isLimsLabReceipt(db, batchId);
    const sourceKind: TaskImportHandoffResult['source_kind'] = sampleCount > 0
      ? (isLab ? 'LIMS_LAB_RESULTS' : 'HISTORIAN_TIMESERIES')
      : receipt.status === 'facts_imported' ? 'CONTROLLED_FACTS' : fail('B5_RECEIPT_HAS_NO_ANALYSIS_DATA',
        '这份回执没有可用于分析的时序样本或受控生产事实');
    if (isLab) {
      const labFields = (db.prepare('SELECT DISTINCT field_code FROM historian_samples WHERE batch_id=?')
        .all(batchId) as Array<{ field_code: string }>).map(row => row.field_code);
      const wrongProcess = labFields.length === 0 ? [] : db.prepare(`SELECT field_code FROM field_dictionary
        WHERE field_code IN (${labFields.map(() => '?').join(',')}) AND process_code IS NOT NULL AND process_code<>?`)
        .all(...labFields, processCode) as Array<{ field_code: string }>;
      if (wrongProcess.length > 0) {
        fail('B5_FIELD_PROCESS_MISMATCH', `字段 ${wrongProcess.map(row => row.field_code).join('、')} 不属于工艺 ${processCode}`);
      }
    }
    const windowMode: EvidenceWindowMode = input.window_mode === 'whole_file' ? 'whole_file' : 'auto';
    const series = sourceKind === 'HISTORIAN_TIMESERIES' ? loadReceiptSeries(db, batchId) : null;
    const evidenceWindow = series
      ? selectEvidenceWindow(series, steadyKeyFieldsFor(db, processCode), windowMode)
      : null;
    const omittedFields = series && evidenceWindow ? fieldsOutsideWindow(series, evidenceWindow) : [];
    const aggregate = sourceKind === 'HISTORIAN_TIMESERIES'
      ? aggregateReceiptSamples(batchId, evidenceWindow && evidenceWindow.kind === 'tail_steady' ? evidenceWindow : null)
      : null;
    if (aggregate && Object.keys(aggregate.stats).length === 0) {
      fail('B5_RECEIPT_HAS_NO_ANALYSIS_DATA', '回执中没有可用于任务分析的有效样本');
    }
    if (aggregate && (!aggregate.start || !aggregate.end)) {
      fail('B5_FILE_RANGE_MISSING', '文件回执缺少有效样本时间范围');
    }
    if (aggregate) {
      // S3-6 独立复核 F5：按整份回执的全部字段查工艺归属，而不只查所选时段内的字段——
      // 否则同一份文件选「末段稳态」放行、选「整份文件」拒绝，两种方式结论不一致。
      const receiptFields = series ? Object.keys(series) : Object.keys(aggregate.stats);
      const invalidFields = db.prepare(`SELECT field_code,process_code FROM field_dictionary
        WHERE field_code IN (${receiptFields.map(() => '?').join(',')})
          AND process_code IS NOT NULL AND process_code<>?`)
        .all(...receiptFields, processCode) as Array<{ field_code: string; process_code: string }>;
      if (invalidFields.length > 0) {
        fail('B5_FIELD_PROCESS_MISMATCH', `字段 ${invalidFields.map(row => row.field_code).join('、')} 不属于工艺 ${processCode}`);
      }
    }

    if (input.correction_id) {
      const correction = db.prepare(`SELECT c.batch_id,j.status FROM task_binding_corrections c JOIN historian_rebind_jobs j ON j.job_id=c.job_id WHERE c.id=?`).get(input.correction_id) as { batch_id: number; status: string } | undefined;
      if (!correction || correction.batch_id !== batchId || correction.status !== 'DONE' || input.mode !== 'create') fail('BINDING_CORRECTION_INVALID', '更正记录与已完成的数据更新不一致');
    }
    const key = idempotencyKey(input, requestedTaskId);
    const requestSha = semanticSha256Hex('task.import-handoff-request.v1', {
      batch_id: batchId,
      file_sha256: receipt.file_sha256.toLowerCase(),
      process_code: processCode,
      mode: input.mode,
      task_id: requestedTaskId,
      analysis_purpose: purpose,
      actor_user_id: actorId,
    });

    return db.transaction(() => {
      const replay = db.prepare(`SELECT h.task_id,h.analysis_purpose,h.request_sha256,t.task_name
        FROM task_import_handoff_links h JOIN analysis_tasks t ON t.id=h.task_id
        WHERE h.idempotency_key=?`).get(key) as {
          task_id: number; analysis_purpose: string; request_sha256: string; task_name: string;
        } | undefined;
      if (replay) {
        if (replay.request_sha256 !== requestSha) {
          fail('B5_IDEMPOTENCY_CONFLICT', '这次导入已交接过任务，分析目的与首次提交不一致；请回到原任务继续');
        }
        // S3-6 独立复核 F5：回放返回首次交接时实际补入的字段数（审计里记着），不按本次所选方式重算。
        const firstAudit = db.prepare(`SELECT detail_json FROM audit_logs WHERE action_code='TASK_IMPORT_RECEIPT_LINKED'
          AND action_target_id=? ORDER BY id ASC`).all(replay.task_id) as Array<{ detail_json: string | null }>;
        const firstDetail = firstAudit.map(row => { try { return JSON.parse(row.detail_json || '{}'); } catch { return {}; } })
          .find(detail => Number(detail.receipt_id) === batchId);
        const originalCount = Number(firstDetail?.added_field_count);
        return {
          task_id: Number(replay.task_id), task_name: replay.task_name, receipt_id: batchId,
          source_kind: sourceKind,
          added_field_count: Number.isSafeInteger(originalCount) ? originalCount : (aggregate ? Object.keys(aggregate.stats).length : 0),
          linked_only: sourceKind === 'CONTROLLED_FACTS', idempotent_replay: true,
          evidence_window: null,   // 回放：沿用首次交接时选定的时段（以任务的证据窗为准）
          omitted_field_names: [],
          lab: null,
        };
      }

      let taskId: number;
      let taskName: string;
      if (input.mode === 'create') {
        taskName = defaultTaskName(receipt.file_name);
        const purposeLine = `分析目的：${purpose}`;
        const sourceLine = sourceKind === 'HISTORIAN_TIMESERIES'
          ? `数据来源：${receipt.file_name}（文件回执 #${batchId}）`
          : `数据来源：受控生产事实文件 ${receipt.file_name}（回执 #${batchId}）；此类回执不含工况测点数值`;
        const task = taskRepository.createTask({
          task_name: taskName,
          task_type: TaskType.CURRENT_OPTIMIZATION,
          task_source: TaskSource.MANUAL_CREATE,
          confidentiality_level: ConfidentialityLevel.NORMAL,
          target_summary: `${purposeLine}\n${sourceLine}`,
          creator_name: actorName,
          creator_user_id: actorId,
          process_code: processCode,
          production_batch_id: null,
        });
        taskId = Number(task.id);
        if (!taskRepository.assignTaskParticipants(taskId, actorId, actorId)) {
          fail('B5_TASK_ASSIGNMENT_FAILED', '任务已创建，但默认负责人和执行人分派失败；事务已回滚');
        }
      } else {
        const existing = db.prepare(`SELECT id,task_name,process_code,production_batch_id,task_status
          FROM analysis_tasks WHERE id=?`).get(requestedTaskId) as {
            id: number; task_name: string; process_code: string | null; production_batch_id: string | null; task_status: string;
          } | undefined;
        if (!existing) fail('B5_TASK_NOT_FOUND', '指定的任务不存在');
        if (isScaleupDeductionTask(db, Number(existing.id))) fail('SCALEUP_DEDUCTION_TASK_NO_IMPORT', '放大推演任务的数值来自放大基准，不能再补入文件 / 化验 / 历史库数据（混进来源不同的数据，基准值就分不清了）；请回到放大推演页重新发起。');
        if (existing.process_code !== processCode) fail('B5_PROCESS_MISMATCH', '任务工艺与导入回执工艺不一致');
        if (existing.production_batch_id) fail('B5_BATCH_TASK_IMPORT_FORBIDDEN', '已绑定生产批次的任务不能补入未核验文件');
        if (existing.task_status !== 'draft') fail('B5_TASK_NOT_DRAFT', '只能向草稿任务补入文件来源数据，避免改写已分析或已决策任务');
        const collisions = aggregate ? taskHasAnyField(db, Number(existing.id), Object.keys(aggregate.stats)) : [];
        if (collisions.length > 0) {
          // V6.8 Z1 ㉔：拒绝本身是对的（补入会整套新建结构，放行就重复）；但必须给出正确出路。
          fail('B5_TASK_FIELD_CONFLICT', `任务中已存在字段 ${collisions.join('、')}；为避免覆盖或重复计入，本次未补入任何数据。`
            + '若这些字段是从工艺图谱导入的空结构，请到该任务的数据编辑页用「从历史库取时序」回填；也可以新建一个空任务后再补入。');
        }
        taskId = Number(existing.id);
        taskName = existing.task_name;
      }

      let addedFieldCount = 0;
      if (aggregate && Object.keys(aggregate.stats).length > 0) {
        const allFieldTimes = Object.values(aggregate.stats).flatMap(item => [item.start, item.end]).sort();
        const rangeStart = aggregate.start || allFieldTimes[0];
        const rangeEnd = aggregate.end || allFieldTimes[allFieldTimes.length - 1];
        const fakeFileRangeWindow = {
          window_id: 0,
          batch_id: batchId,
          win_start: rangeStart,
          win_end: rangeEnd,
          stats_json: JSON.stringify(aggregate.stats),
          status: 'file_import_range',
          task_id: taskId,
          created_at: new Date().toISOString(),
          process_code: processCode,
        };
        const currentWindow = db.prepare(`SELECT evidence_window_start AS start,evidence_window_end AS end
          FROM analysis_tasks WHERE id=?`).get(taskId) as { start: string | null; end: string | null } | undefined;
        if (currentWindow?.start || currentWindow?.end) {
          if (currentWindow.start !== rangeStart || currentWindow.end !== rangeEnd) {
            fail('B5_FILE_RANGE_CONFLICT', '任务已有不同的证据时间范围；为避免改写证据，请为这段数据新建任务');
          }
        } else if (!persistTaskEvidenceWindow(db, taskId, rangeStart, rangeEnd, 'file_import_range')) {
          fail('B5_FILE_RANGE_CONFLICT', '任务证据时间范围写入失败');
        }
        const lineage = historianImportService.fillTaskFromWindowStats(taskId, aggregate.stats, fakeFileRangeWindow, {
          productionBatchId: null,
          upstreamImportBatchIds: [batchId],
          performedBy: actorName,
          sourceKind: 'file_import_range',
        });
        const recorded = new Map(lineage.recorded.map(item => [item.field_code, item.lineage_id]));
        const skipped = lineage.skipped.filter(item => !recorded.has(item.field_code));
        const missing = Object.keys(aggregate.stats).filter(field => !recorded.has(field));
        if (missing.length > 0) {
          fail('B5_LINEAGE_INCOMPLETE', `文件来源字段血缘未完整写入：${missing.map(field => {
            const reason = skipped.find(item => item.field_code === field)?.reason;
            return reason ? `${field}（${reason}）` : field;
          }).join('；')}`);
        }
        const facts = Object.entries(aggregate.stats).map(([fieldCode, stats]) => ({
          lineage_id: recorded.get(fieldCode)!,
          field_code: fieldCode,
          value: stats.mean,
          unit: (db.prepare('SELECT unit FROM field_dictionary WHERE field_code=?').get(fieldCode) as { unit: string | null } | undefined)?.unit ?? null,
          locator: {
            import_batch_id: batchId,
            range_kind: 'file_import_range',
            window_id: null,
            window_start: rangeStart,
            window_end: rangeEnd,
            field_code: fieldCode,
            aggregation: 'mean',
            sample_count: stats.n,
          },
        }));
        publishTaskFileEvidenceSnapshot(db, {
          task_id: taskId,
          process_code: processCode,
          source_kind: 'HISTORIAN_FILE_WINDOW',
          import_batch_id: batchId,
          source_file_name: receipt.file_name,
          source_file_sha256: receipt.file_sha256.toLowerCase(),
          evidence_window: { start: rangeStart, end: rangeEnd },
          facts,
          actor_user_id: actorId,
          actor_name: actorName,
          declared_at: new Date().toISOString(),
        });
        addedFieldCount = facts.length;
      }

      // S3-5：化验回执——按采样时间与时滞把化验值落到任务产品层（逐值血缘同 RV2）；不写证据窗、不发时序快照。
      let labOutcome: TaskImportHandoffResult['lab'] = null;
      let labOmitted: string[] = [];
      if (isLab) {
        const taskWindow = db.prepare(`SELECT evidence_window_start AS start,evidence_window_end AS end
          FROM analysis_tasks WHERE id=?`).get(taskId) as { start: string | null; end: string | null } | undefined;
        const window = taskWindow?.start && taskWindow?.end ? { start: taskWindow.start, end: taskWindow.end } : null;
        const selection = selectLabValues(db, batchId, processCode, window);
        labOmitted = selection.omitted.map(item => item.field_code);
        if (selection.picks.length === 0) {
          fail('B5_RECEIPT_HAS_NO_ANALYSIS_DATA', window
            ? '所选任务证据时段内没有对应的化验值（已按各化验项目的时滞核对），本次未补入任何数据。'
            : '这份化验文件没有可落入任务的化验值');
        }
        const written = writeLabValuesToTask(db, {
          taskId, processCode, receipt: { batch_id: batchId, file_name: receipt.file_name, file_sha256: receipt.file_sha256 },
          selection, actor: { user_id: actorId, name: actorName },
        });
        addedFieldCount = written.written;
        labOutcome = { written: written.written, basis: selection.picks[0].basis, evidence_window: selection.evidence_window, tables: written.tables, ledger: written.ledger };
      }

      const purposeNote = `\n\n导入分析目的（回执 #${batchId}）：${purpose}`;
      db.prepare(`UPDATE analysis_tasks SET expert_note=COALESCE(expert_note,'') || ?,updated_at=? WHERE id=?`)
        .run(purposeNote, new Date().toISOString(), taskId);
      const createdAt = new Date().toISOString();
      db.prepare(`INSERT INTO task_import_handoff_links (
        id,idempotency_key,batch_id,task_id,mode,source_kind,process_code,analysis_purpose,
        request_sha256,actor_user_id,actor_name,created_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        // 链接表 source_kind 受 v104 CHECK 约束（仅两个取值）；化验回执的样本存在 historian_samples，物理上记
        // HISTORIAN_TIMESERIES，真实口径写在下方审计里（source_kind=LIMS_LAB_RESULTS）与逐值血缘上，不为此另起迁移。
        crypto.randomUUID(), key, batchId, taskId, input.mode, sourceKind === 'LIMS_LAB_RESULTS' ? 'HISTORIAN_TIMESERIES' : sourceKind, processCode, purpose,
        requestSha, actorId, actorName, createdAt,
      );
      auditRepository.writeAuditLog({
        action_code: 'TASK_IMPORT_RECEIPT_LINKED',
        action_target_type: 'analysis_task',
        action_target_id: taskId,
        operator_name: actorName,
        detail_json: JSON.stringify({
          receipt_id: batchId,
          source_kind: sourceKind,
          process_code: processCode,
          mode: input.mode,
          added_field_count: addedFieldCount,
          linked_only: sourceKind === 'CONTROLLED_FACTS',
          file_sha256: receipt.file_sha256.toLowerCase(),
          // S3-6：证据时段怎么选的（末段稳态 / 整份文件及原因），事后可复核
          evidence_window: evidenceWindow
            ? { kind: evidenceWindow.kind, reason: evidenceWindow.reason, start: evidenceWindow.start, end: evidenceWindow.end, key_fields: evidenceWindow.key_fields }
            : null,
          omitted_fields: isLab ? labOmitted : omittedFields,   // R2：所选时段内无样本、未补入的字段，事后可查
          lab: labOutcome,
        }),
      });
      return {
        task_id: taskId,
        task_name: taskName,
        receipt_id: batchId,
        source_kind: sourceKind,
        added_field_count: addedFieldCount,
        linked_only: sourceKind === 'CONTROLLED_FACTS',
        idempotent_replay: false,
        evidence_window: evidenceWindow,
        omitted_field_names: fieldNames(db, isLab ? labOmitted : omittedFields),
        lab: labOutcome,
      };
    })();
  },

  /**
   * V6.8 S3-6：建任务卡的只读预览——按同一选窗口径给出默认证据时段与趋势条，不写库。
   * 受控事实回执（没有时序样本）返回 null。
   */
  previewEvidenceWindow(batchIdRaw: unknown, processCodeRaw: unknown, modeRaw?: unknown): {
    selection: EvidenceWindowSelection; trend: ReturnType<typeof trendForCard>; omitted_field_names: string[];
  } | null {
    const db = getDatabase();
    const batchId = Number(batchIdRaw);
    const processCode = normalizeText(processCodeRaw, '工艺', 64);
    if (!Number.isSafeInteger(batchId) || batchId <= 0) fail('B5_INVALID_INPUT', '导入回执编号无效');
    // S3-5：化验回执不用证据时段（化验值是离散检测结果，按时滞落值），没有可预览的时段
    if (isLimsLabReceipt(db, batchId)) return null;
    // 与 handoff 同口径：回执必须存在、所属工艺必须与当前选择一致（否则预览的时段与提交时不是同一份数据）
    const receipt = db.prepare('SELECT process_code FROM historian_import_batches WHERE batch_id=?')
      .get(batchId) as { process_code: string | null } | undefined;
    if (!receipt) fail('B5_RECEIPT_NOT_FOUND', `导入回执 #${batchId} 不存在`);
    if (receipt.process_code && receipt.process_code !== processCode) {
      fail('B5_PROCESS_MISMATCH', `回执所属工艺 ${receipt.process_code} 与当前选择的工艺不一致`);
    }
    const series = loadReceiptSeries(db, batchId);
    const selection = selectEvidenceWindow(series, steadyKeyFieldsFor(db, processCode), modeRaw === 'whole_file' ? 'whole_file' : 'auto');
    if (!selection) return null;
    return { selection, trend: trendForCard(series, selection), omitted_field_names: fieldNames(db, fieldsOutsideWindow(series, selection)) };
  },
};
