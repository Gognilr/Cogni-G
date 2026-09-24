/**
 * V6.8 RV2 补：任务编辑器「从历史库取时序」的服务端回填。
 *
 * 此前由渲染层先查历史库、再逐格调用手工改值接口写回——值其实来自历史库，却被记成
 * 「手工录入」，真实来源（导入回执 → 文件）断了。这里改为服务端自己按同一套最近邻口径
 * 取样本、写值，并给每个写入的格子落一条派生血缘，经转换边连到样本所属导入回执的
 * FILE 聚合血缘；证据依据因此按文件来源计算。样本若没有上游血缘（例如存量无回执血缘的数据），
 * 如实保持「来源未识别」，不冒充文件来源。
 */
import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import { historianImportService, type TemporalSampleHit } from './historian-import-service';
import { recordConsumption, recordOrigin, recordTransformation } from './data-provenance-service';
import { auditFileEvidenceDeviation, currentCellLineageId, taskValueColumns } from './task-value-evidence-service';
import { QUALITY_GRADES, type QualityGrade } from './industrial-data-point';

const TABLE = 'task_process_metric_values' as const;
const ENTITY_TYPE = 'task_process_metric_value';
const TEMPORAL_TOLERANCE_MINS = 15;
const COLUMNS = [
  { hitKey: 't0', column: 'current_value', offsetIntervals: 0 },
  { hitKey: 't_minus_1', column: 'value_t_minus_1', offsetIntervals: 1 },
  { hitKey: 't_minus_2', column: 'value_t_minus_2', offsetIntervals: 2 },
] as const;
const KNOWN_GRADES = new Set<string>(QUALITY_GRADES);

export interface HistorianBackfillActor { userId: number; name: string; }

export interface HistorianBackfillResult {
  filled: number;
  no_data: number;
  filled_codes: string[];
  no_data_codes: string[];
  lineage_recorded: number;
  /** 命中样本但其导入回执没有上游血缘的格子数——这些格子的证据依据如实为「来源未识别」。 */
  unlinked_cells: number;
}

function codedError(errorCode: string, message: string): Error {
  return Object.assign(new Error(message), { errorCode });
}

function populated(value: unknown): boolean {
  return value !== null && value !== undefined && !(typeof value === 'string' && value.trim() === '');
}

export function backfillTaskFromHistorian(
  input: { taskId: number; t0Iso: string; intervalMins: number; actor: HistorianBackfillActor },
  db: Database.Database = getDatabase(),
): HistorianBackfillResult {
  const { taskId, t0Iso, actor } = input;
  if (!Number.isSafeInteger(taskId) || taskId <= 0) throw codedError('INVALID_PARAM', 'taskId 无效');
  const interval = Number(input.intervalMins);
  if (!Number.isFinite(interval) || interval <= 0 || interval > 7 * 24 * 60) {
    throw codedError('INVALID_PARAM', '采样间隔必须是 0 到 10080 分钟之间的数值');
  }
  if (!actor || !actor.name || !actor.name.trim()) throw codedError('HISTORIAN_BACKFILL_ACTOR_REQUIRED', '回填必须绑定已登录操作员');
  if (!db.prepare('SELECT 1 FROM analysis_tasks WHERE id=?').get(taskId)) throw codedError('ENTITY_NOT_FOUND', '任务不存在');

  const rows = db.prepare(`SELECT * FROM ${TABLE} WHERE task_id=? ORDER BY id`).all(taskId) as Array<Record<string, unknown>>;
  const codes = [...new Set(rows.map(row => String(row.field_code || '').trim()).filter(Boolean))];
  if (codes.length === 0) throw codedError('TASK_NO_PROCESS_METRICS', '本任务没有任何工艺参数字段');

  const hits = historianImportService.queryTemporalSamples(codes, t0Iso, interval);
  const upstreamStmt = db.prepare(`SELECT id,quality_grade FROM data_lineage_records
    WHERE entity_type='import_batch' AND import_batch_id=? AND field_code=? ORDER BY created_at DESC,id DESC LIMIT 1`);
  const dictHit = db.prepare('SELECT 1 FROM field_dictionary WHERE field_code=?');
  const result: HistorianBackfillResult = {
    filled: 0, no_data: 0, filled_codes: [], no_data_codes: [], lineage_recorded: 0, unlinked_cells: 0,
  };

  db.transaction(() => {
    const now = new Date().toISOString();
    for (const row of rows) {
      const rowId = Number(row.id);
      const fieldCode = String(row.field_code || '').trim();
      const hit = fieldCode ? hits[fieldCode] : undefined;
      const cells = COLUMNS
        .map(spec => ({ spec, sample: (hit?.[spec.hitKey] ?? null) as TemporalSampleHit | null }))
        .filter((cell): cell is { spec: (typeof COLUMNS)[number]; sample: TemporalSampleHit } => cell.sample !== null);
      if (cells.length === 0) {
        result.no_data += 1;
        result.no_data_codes.push(fieldCode);
        continue;
      }

      const populatedBefore = taskValueColumns(TABLE).filter(column => populated(row[column]));
      const priorLineageIds = new Map(cells.map(cell => [
        cell.spec.column,
        currentCellLineageId(db, TABLE, rowId, fieldCode, cell.spec.column, populatedBefore),
      ]));
      const assignments = cells.map(cell => `${cell.spec.column}=?`).join(',');
      const updated = db.prepare(`UPDATE ${TABLE} SET ${assignments},sample_interval_mins=? WHERE id=? AND task_id=?`)
        .run(...cells.map(cell => cell.sample.value), Math.round(interval), rowId, taskId);
      if (updated.changes !== 1) throw codedError('STATE_CONFLICT', `任务字段 ${fieldCode} 写入冲突`);

      for (const { spec, sample } of cells) {
        const upstream = upstreamStmt.get(sample.import_batch_id, fieldCode) as { id: string; quality_grade: string } | undefined;
        const locator = {
          target_table: TABLE,
          target_row_id: rowId,
          value_column: spec.column,
          target_column: spec.column,
          field_code: fieldCode,
          historian_sample_id: sample.sample_id,
          historian_import_batch_id: sample.import_batch_id,
          sampled_at: sample.sampled_at,
          anchor_t0: t0Iso,
          offset_minutes: spec.offsetIntervals * interval,
          tolerance_minutes: TEMPORAL_TOLERANCE_MINS,
        };
        const lineage = recordOrigin({
          dataClass: 'DERIVED',
          entityType: ENTITY_TYPE,
          entityId: String(rowId),
          fieldCode: dictHit.get(fieldCode) ? fieldCode : null,
          valueKind: 'OBSERVED',
          acquisitionSource: 'INTERNAL',
          verificationStatus: 'UNVERIFIED',
          qualityGrade: (upstream && KNOWN_GRADES.has(upstream.quality_grade) ? upstream.quality_grade : 'C') as QualityGrade,
          sourceSystem: 'HISTORIAN_BACKFILL',
          sourceLocator: JSON.stringify(locator),
          importBatchId: sample.import_batch_id,
          value: sample.value,
          originalValue: sample.value,
          unit: (row.unit as string | null) ?? null,
          // 任务格子血缘不带 timestamp，避免被批次窗口聚合误认成上游（见 task-value-evidence-service）。
          timestamp: null,
        }, db);
        result.lineage_recorded += 1;
        if (upstream) {
          recordTransformation({
            inputLineageIds: String(upstream.id),
            outputLineageId: lineage.id,
            transformationType: 'historian_nearest_sample',
            parameters: {
              historian_sample_id: sample.sample_id,
              sampled_at: sample.sampled_at,
              anchor_t0: t0Iso,
              offset_minutes: spec.offsetIntervals * interval,
              tolerance_minutes: TEMPORAL_TOLERANCE_MINS,
            },
            performedBy: actor.name,
            performedAt: now,
          }, db);
        } else {
          result.unlinked_cells += 1;
        }
        recordConsumption({
          lineageIds: lineage.id,
          consumerType: 'task',
          consumerId: String(taskId),
          purpose: `historian_backfill:${TABLE}:${rowId}:${spec.column}`,
        }, db);
        const before = row[spec.column];
        const changed = !(typeof before === 'number' && Math.abs(before - sample.value) <= 1e-10);
        if (changed) {
          auditFileEvidenceDeviation(db, {
            taskId, table: TABLE, entityType: ENTITY_TYPE, id: rowId, column: spec.column, fieldCode,
            originalValue: before ?? null, currentValue: sample.value,
            priorLineageId: priorLineageIds.get(spec.column) ?? null, newLineageId: lineage.id,
            status: 'DEVIATED_AFTER_HISTORIAN_BACKFILL', actor, changedAt: now,
          });
        }
      }
      result.filled += 1;
      result.filled_codes.push(fieldCode);
    }
  })();
  return result;
}
