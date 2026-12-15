import { historianReadingKey, HISTORIAN_READING_ENTITY_TYPE, readCanonicalReceiptPoint } from './historian-reading-identity';
/**
 * P0-B3 化验报告（LIMS）模板解析服务
 *
 * 两步工作流：
 *   1. 配置期：上传样例 xlsx → parseLabFile 获取所有单元格坐标
 *             → 用户在网格上配置映射 → upsertTemplate 持久化
 *   2. 日常期：pickFile → parseAndApply(filePath, templateId)
 *             → writeToTask / writeToHistorian
 *
 * 映射模式：
 *   mode='cell'   : 固定坐标取值（单样本报告单，如 B5）
 *   mode='header' : 按表头文字定位列，取该列首个有效数值（多样本汇总表）
 *
 * 安全约束：写入任务时 data_source='lab_report'，sampled_at 从锚点单元格读取；
 * 数值必须经 parseFloat 显式转换，转换失败记入 failures 不静默置零。
 */
import { captureLabCellSource } from './lab-cell-review-service';
import * as crypto from 'crypto';
import * as path from 'path';
import { getDatabase } from '../main/database';
import { mlBridgeService } from './ml-bridge-service';
import { validateIndustrialDataContract, type IndustrialDataContract, type IndustrialDataContractInput } from './industrial-data-contract-service';
import { normalizeSourceDeclaration, writeImportReceipt, findReceiptBySha } from './import-receipt-service';
import { normalizeTimestamp } from './file-adapters';
import { recordConsumption, recordOrigin } from './data-provenance-service';
import { writeRawColumn, deriveReceiptFields, bindingFromFrozenPlan } from './historian-raw-layer';
import { MappingRevisionRepository } from '../repositories/mapping-revision-repository';
import { MappingRevisionService } from './mapping-revision-service';
import type { MappingRevisionAuditSink } from '../shared/types/mapping-revision';
import { auditRepository } from '../repositories/audit-repository';
import {
  auditFileEvidenceDeviation,
  currentCellLineageId,
  taskValueColumns,
  taskValueEntityType,
  type TaskValueTable,
} from './task-value-evidence-service';
import { predictionObservationService } from './prediction-observation-service';
import { isScaleupDeductionTask } from '../shared/scaleup-deduction-exclusion';
import { assertTaskInputsWritable } from '../shared/task-input-lifecycle';
import * as fs from 'fs';
import { makeLogger } from '../main/logger';

const log = makeLogger('Svc/LabReport');

// ── 类型定义 ──────────────────────────────────────────────────────────────────

export interface LabFieldMapping {
  mode: 'cell' | 'header';
  field_code: string;
  cell?: string;    // mode='cell'，Excel 坐标如 'B5'
  header?: string;  // mode='header'，表头文字
}

export interface LabAnchorConfig {
  sample_time?: { mode: 'cell'; cell: string };
  sample_point?: { mode: 'cell'; cell: string };
}

export interface LabReportTemplate {
  template_id: number;
  template_name: string;
  file_type: string;
  mapping_json: string;
  anchor_json: string | null;
  enabled: number;
  created_at: string;
}

/** [row_idx, col_idx, value] — 均为 1-based */
export type LabCell = [number, number, string | number];

export interface ParsedLabResult {
  cells: LabCell[];
  row_count: number;
  col_count: number;
}

export interface ApplyResult {
  /** `cell` 为取值所在 Excel 坐标（如 B5），写任务时进入逐值血缘定位。 */
  fieldValues: { field_code: string; value: number; cell?: string }[];
  sampledAt: string | null;
  samplePoint: string | null;
  failures: { field_code: string; reason: string }[];
}

/** V6.7 J53：化验回录顺带回填预测台账实绩的结果（`filled` 是真的回填上的字段）。 */
export interface LedgerBackfillSummary {
  filled: string[];
  skipped: { field_code: string; reason: string }[];
}

// ── 辅助函数 ──────────────────────────────────────────────────────────────────

/** Excel 列字母转 1-based 数字索引 (A→1, Z→26, AA→27) */
/**
 * G2：读文件真实内容 SHA-256。文件不可读（已被移走/权限不足）时返回 null——
 * 化验模板取值本就允许对已解析过的内容再次落库，此处不因取不到 SHA 而阻断业务，
 * 但会在回执键与血缘里退化为路径派生值，并由调用方日志留痕。
 */
function readFileSha256(filePath: string): string | null {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  } catch {
    return null;
  }
}

function colLetterToIndex(col: string): number {
  let n = 0;
  for (const ch of col.toUpperCase()) {
    n = n * 26 + (ch.charCodeAt(0) - 64);
  }
  return n;
}

/** {row:5, col:2} → 'B5'（1-based） */
function toCellRef(row: number, col: number): string {
  let letters = '';
  let n = col;
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return `${letters}${row}`;
}

/** 解析 Excel 单元格引用如 'B5' → {row:5, col:2}；失败返回 null */
function parseCellRef(cell: string): { row: number; col: number } | null {
  const m = cell.trim().toUpperCase().match(/^([A-Z]+)(\d+)$/);
  if (!m) return null;
  return { row: parseInt(m[2], 10), col: colLetterToIndex(m[1]) };
}

// ── 服务类 ────────────────────────────────────────────────────────────────────

class LabReportService {

  listTemplates(): LabReportTemplate[] {
    return getDatabase()
      .prepare('SELECT * FROM lab_report_templates ORDER BY created_at DESC')
      .all() as LabReportTemplate[];
  }

  getTemplate(templateId: number): LabReportTemplate | null {
    return getDatabase()
      .prepare('SELECT * FROM lab_report_templates WHERE template_id = ?')
      .get(templateId) as LabReportTemplate | null;
  }

  upsertTemplate(params: {
    template_id?: number;
    template_name: string;
    file_type?: string;
    mapping_json: string;
    anchor_json?: string | null;
    enabled?: number;
  }): number {
    const db = getDatabase();
    const name = params.template_name.trim();
    if (!name) throw new Error('模板名称不能为空');

    if (params.template_id) {
      db.prepare(`
        UPDATE lab_report_templates
           SET template_name = ?, file_type = ?, mapping_json = ?,
               anchor_json = ?, enabled = ?
         WHERE template_id = ?
      `).run(
        name,
        params.file_type ?? 'xlsx',
        params.mapping_json,
        params.anchor_json ?? null,
        params.enabled ?? 1,
        params.template_id,
      );
      return params.template_id;
    }

    const res = db.prepare(`
      INSERT INTO lab_report_templates (template_name, file_type, mapping_json, anchor_json, enabled)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      name,
      params.file_type ?? 'xlsx',
      params.mapping_json,
      params.anchor_json ?? null,
      params.enabled ?? 1,
    );
    return res.lastInsertRowid as number;
  }

  deleteTemplate(templateId: number): boolean {
    return getDatabase()
      .prepare('DELETE FROM lab_report_templates WHERE template_id = ?')
      .run(templateId).changes > 0;
  }

  /** 调用 ML 服务解析 xlsx，返回所有非空单元格坐标（配置期预览用） */
  async parseLabFile(filePath: string): Promise<ParsedLabResult> {
    const res = await mlBridgeService.parseLabXlsx(filePath);
    if (!res.ok) throw new Error(res.error ?? 'xlsx 解析失败');
    return {
      cells: (res.cells ?? []) as LabCell[],
      row_count: res.row_count ?? 0,
      col_count: res.col_count ?? 0,
    };
  }

  /**
   * 对已解析的单元格坐标应用模板映射，提取字段值和锚点信息。
   * 数值经 parseFloat 显式转换，失败记入 failures 不静默置零。
   */
  applyMapping(
    cells: LabCell[],
    mapping: LabFieldMapping[],
    anchor?: LabAnchorConfig | null,
  ): ApplyResult {
    // 单元格坐标查找表 "row,col" → cell
    const cellMap = new Map<string, LabCell>();
    for (const c of cells) cellMap.set(`${c[0]},${c[1]}`, c);

    // 第一行表头文字 → 列索引（mode='header' 用）
    const headerMap = new Map<string, number>(); // header text → col (1-based)
    for (const c of cells) {
      if (c[0] === 1 && typeof c[2] === 'string') {
        headerMap.set(c[2].trim(), c[1]);
      }
    }

    const fieldValues: { field_code: string; value: number; cell?: string }[] = [];
    const failures: { field_code: string; reason: string }[] = [];

    for (const m of mapping) {
      if (m.mode === 'cell') {
        if (!m.cell) { failures.push({ field_code: m.field_code, reason: '缺少 cell 坐标' }); continue; }
        const ref = parseCellRef(m.cell);
        if (!ref) { failures.push({ field_code: m.field_code, reason: `无效单元格坐标: ${m.cell}` }); continue; }
        const c = cellMap.get(`${ref.row},${ref.col}`);
        if (!c) { failures.push({ field_code: m.field_code, reason: `单元格 ${m.cell} 为空` }); continue; }
        const val = parseFloat(String(c[2]));
        if (!isFinite(val)) {
          failures.push({ field_code: m.field_code, reason: `单元格 ${m.cell} 值非数值: ${c[2]}` });
          continue;
        }
        fieldValues.push({ field_code: m.field_code, value: val, cell: toCellRef(ref.row, ref.col) });

      } else if (m.mode === 'header') {
        if (!m.header) { failures.push({ field_code: m.field_code, reason: '缺少 header 文字' }); continue; }
        const colIdx = headerMap.get(m.header.trim());
        if (!colIdx) { failures.push({ field_code: m.field_code, reason: `未找到表头: ${m.header}` }); continue; }
        // 取该列第一个有效数值（行 > 1）
        let found = false;
        for (const c of cells) {
          if (c[1] === colIdx && c[0] > 1) {
            const val = parseFloat(String(c[2]));
            if (isFinite(val)) {
              fieldValues.push({ field_code: m.field_code, value: val, cell: toCellRef(c[0], c[1]) });
              found = true;
              break;
            }
          }
        }
        if (!found) failures.push({ field_code: m.field_code, reason: `表头 "${m.header}" 列下无有效数值` });
      }
    }

    // 提取锚点信息
    let sampledAt: string | null = null;
    let samplePoint: string | null = null;
    if (anchor?.sample_time?.cell) {
      const ref = parseCellRef(anchor.sample_time.cell);
      if (ref) {
        const c = cellMap.get(`${ref.row},${ref.col}`);
        if (c) sampledAt = String(c[2]);
      }
    }
    if (anchor?.sample_point?.cell) {
      const ref = parseCellRef(anchor.sample_point.cell);
      if (ref) {
        const c = cellMap.get(`${ref.row},${ref.col}`);
        if (c) samplePoint = String(c[2]);
      }
    }

    return { fieldValues, sampledAt, samplePoint, failures };
  }

  /**
   * 将化验值写入已有任务的指标行（UPDATE WHERE task_id + 键列）。
   * 四张任务表依次尝试：原料检验 → 工艺参数 → 产品质量 → 中间产物。
   * ⚠ 前三张的键列是 `field_code`，中间产物那张是 `result_code`（v98 起才有来源两列）。
   * 返回写入成功字段数和未在任务中找到的字段列表（未找到的不写入，不报错）。
   *
   * V6.7 J53：写成功的字段**顺带回填预测台账的实绩**（同一事务）。
   * 化验/计量回录本来就是实绩的唯一正当来源；不在这里接上，
   * 台账就永远只有预测没有实绩，M8 的「每目标已核验标签」永远是 0。
   * 三张表都试——台账行按 `(task_id, field_code)` 认领，不是预测目标的字段本来就没有台账行，
   * 只对产品表接线反而会漏掉落在过程表上的预测目标。
   * `operatorName` 由主进程注入；取不到具名回录人时**不回填**（不拿别人顶替回录人）。
   */
  writeToTask(
    taskId: number,
    fieldValues: { field_code: string; value: number; cell?: string }[],
    sampledAt: string | null,
    dataContract?: IndustrialDataContractInput,
    operatorName?: string | null,
    /**
     * V6.8 RV2 补：产品入口（IPC）必传——据此给每个写入的任务格子落 LAB_RESULT/FILE 逐值血缘。
     * 不传时不声称任何文件来源，任务证据依据如实显示为「来源未识别」。
     */
    source?: { filePath: string; templateId?: number | null; templateName?: string | null; actorUserId?: number | null } | null,
  ): { written: number; notFound: string[]; dataContract: IndustrialDataContract; ledger: LedgerBackfillSummary; lineageRecorded: number } {
    // V6.8 S4-2a：放大推演任务的数值来自放大基准，化验报告不能写进去（先于一切校验，直接拒绝）。
    if (isScaleupDeductionTask(getDatabase(), taskId)) throw Object.assign(new Error('放大推演任务的数值来自放大基准，不能再补入文件 / 化验 / 历史库数据（混进来源不同的数据，基准值就分不清了）；请回到放大推演页重新发起。'), { errorCode: 'SCALEUP_DEDUCTION_TASK_NO_IMPORT' });
    const contract = validateIndustrialDataContract(dataContract as IndustrialDataContractInput, 'lab_report', sampledAt || '', `${taskId}:${fieldValues.map(v => v.field_code).sort().join(',')}:${sampledAt || ''}`);
    const db = getDatabase();
    let written = 0;
    const notFound: string[] = [];
    const ledger: LedgerBackfillSummary = { filled: [], skipped: [] };
    // 台账的 observed_at 与任务值同口径归一（锚点文本解析不了就留空，由服务端取当前时刻）。
    const observedAt = sampledAt ? (normalizeTimestamp(sampledAt) ?? null) : null;

    // 写入目标按既有优先级依次尝试：原料 → 工艺 → 产品 → 中间产物。
    // V6.7 J53：中间产物表（第四张）的键列叫 **result_code**，不是 field_code——
    // 首客 FCC 的油浆灰分与油浆密度就落在这一层，漏掉它台账永远回不上实绩。
    const targets: Array<{ table: TaskValueTable; column: string; keyColumn: 'field_code' | 'result_code' }> = [
      { table: 'task_raw_material_metric_values', column: 'value_number', keyColumn: 'field_code' },
      { table: 'task_process_metric_values', column: 'actual_value', keyColumn: 'field_code' },
      { table: 'task_product_result_values', column: 'actual_value_number', keyColumn: 'field_code' },
      { table: 'task_stage_result_values', column: 'current_value_number', keyColumn: 'result_code' },
    ];

    // V6.8 RV2 补：产品入口写任务时必须留下文件来源；读不到文件就不写（不能写了值却没有来源）。
    let realFileSha: string | null = null;
    let declaration: { declaredBy: string; declaredAt: string } | null = null;
    if (source) {
      realFileSha = readFileSha256(source.filePath);
      if (!realFileSha) throw new Error('化验报告文件无法读取，不能为写入任务的值建立来源证据');
      declaration = normalizeSourceDeclaration({ sourceDeclaredBy: operatorName, operatorName });
    }
    const dictHit = db.prepare('SELECT 1 FROM field_dictionary WHERE field_code=?');
    let lineageRecorded = 0;

    db.transaction(() => {
      assertTaskInputsWritable(db, taskId);
      let reviewReceiptSha: string | undefined;
      let receiptId: number | null = null;
      if (source && realFileSha && declaration) {
        // 回执键 = 真实文件 SHA × 本任务 × 取值口径；与写历史库那条链路的回执键分开，
        // 同一份报告可以合法地既进历史库又进任务。回执不带时间范围，不参与时序重叠判定。
        const businessKey = [
          `task:${taskId}`,
          source.templateId ?? '',
          observedAt ?? '',
          [...new Set(fieldValues.map(fv => fv.field_code))].sort().join(','),
        ].join('|');
        const receiptSha = crypto.createHash('sha256')
          .update(`lab_report_task:${realFileSha}|${businessKey}`)
          .digest('hex');
        reviewReceiptSha = receiptSha;
        const existing = findReceiptBySha(receiptSha);
        receiptId = existing
          ? Number(existing.batch_id)
          : Number(db.prepare(`INSERT INTO historian_import_batches
              (file_name,file_sha256,row_count,time_from,time_to,status,imported_by,imported_at)
              VALUES (?,?,?,NULL,NULL,'lab_task_imported',?,?)`)
            .run(path.basename(source.filePath), receiptSha, fieldValues.length, declaration.declaredBy, declaration.declaredAt)
            .lastInsertRowid);
      }

      const fieldCounts = new Map<string, number>();
      for (const fv of fieldValues) fieldCounts.set(fv.field_code, (fieldCounts.get(fv.field_code) ?? 0) + 1);
      for (const fv of fieldValues) {
        const sat = sampledAt ?? null;
        const cellSources: string[] = [];
        let hit = false;
        for (const target of targets) {
          const rows = db.prepare(`SELECT * FROM ${target.table} WHERE task_id = ? AND ${target.keyColumn} = ? ORDER BY id`)
            .all(taskId, fv.field_code) as Array<Record<string, unknown>>;
          if (rows.length === 0) continue;
          hit = true;
          for (const row of rows) {
            const rowId = Number(row.id);
            const populated = taskValueColumns(target.table).filter(col => row[col] !== null && row[col] !== undefined && row[col] !== '');
            const priorLineageId = receiptId !== null
              ? currentCellLineageId(db, target.table, rowId, fv.field_code, target.column, populated)
              : null;
            db.prepare(`UPDATE ${target.table} SET ${target.column} = ?, data_source = 'lab_report', sampled_at = ? WHERE id = ?`)
              .run(fv.value, sat, rowId);
            if (receiptId === null || !realFileSha || !declaration) continue;
            const locator = {
              file_name: path.basename(source!.filePath),
              file_sha256: realFileSha,
              cell: fv.cell ?? null,
              template_id: source!.templateId ?? null,
              template_name: source!.templateName ?? null,
              sampled_at: observedAt ?? sat,
              target_table: target.table,
              target_row_id: rowId,
              value_column: target.column,
              target_column: target.column,
              field_code: fv.field_code,
            };
            const lineage = recordOrigin({
              dataClass: 'LAB_RESULT',
              entityType: taskValueEntityType(target.table),
              entityId: String(rowId),
              fieldCode: dictHit.get(fv.field_code) ? fv.field_code : null,
              valueKind: 'OBSERVED',
              acquisitionSource: 'FILE',
              verificationStatus: 'UNVERIFIED',
              qualityGrade: 'B',
              sourceSystem: 'LIMS_FILE_EXPORT',
              sourceFileSha256: realFileSha,
              sourceLocator: JSON.stringify(locator),
              importBatchId: receiptId,
              sourceDeclaredBy: declaration.declaredBy,
              sourceDeclaredAt: declaration.declaredAt,
              value: fv.value,
              originalValue: fv.value,
              unit: (row.unit as string | null) ?? null,
              // 任务格子血缘不带 timestamp，避免被批次窗口聚合误认成上游（见 task-value-evidence-service）。
              timestamp: null,
            }, db);
            recordConsumption({
              lineageIds: lineage.id,
              consumerType: 'task',
              consumerId: String(taskId),
              purpose: `lab_report_task:${target.table}:${rowId}:${target.column}`,
            }, db);
            cellSources.push(lineage.id);
            lineageRecorded += 1;
            const before = row[target.column];
            const changed = !(typeof before === 'number' && Math.abs(before - fv.value) <= 1e-10);
            if (changed) {
              auditFileEvidenceDeviation(db, {
                taskId, table: target.table, entityType: taskValueEntityType(target.table), id: rowId,
                column: target.column, fieldCode: fv.field_code,
                originalValue: before ?? null, currentValue: fv.value,
                priorLineageId, newLineageId: lineage.id,
                status: 'DEVIATED_AFTER_LAB_REPORT_WRITE',
                actor: { userId: source!.actorUserId ?? 0, name: declaration.declaredBy },
                changedAt: declaration.declaredAt,
              });
            }
          }
          break;
        }
        if (hit) {
          written++;
          if (source && (cellSources.length !== 1 || fieldCounts.get(fv.field_code) !== 1)) {
            ledger.skipped.push({ field_code: fv.field_code, reason: 'TASK_CELL_AMBIGUOUS_SOURCE' });
          } else recordLedger(fv, cellSources[0]);
          if (reviewReceiptSha) for (const lineageId of cellSources) {
            captureLabCellSource(db, { taskId, lineageId, source: 'LAB_REPORT',
              writerUserId: source?.actorUserId, receiptSha256: reviewReceiptSha });
          }
          continue;
        }
        notFound.push(fv.field_code);
      }
    })();

    return { written, notFound, dataContract: contract, ledger, lineageRecorded };

    // V6.7 J53：只对**真的写进任务**的字段回填；写不进去的字段连实绩都没有，
    // 更不该去认领台账行（那就成了界面替化验编数）。
    function recordLedger(fv: { field_code: string; value: number }, lineageId?: string): void {
      const outcome = predictionObservationService.backfillActualFromTask({
        task_id: taskId, field_code: fv.field_code, actual_value: fv.value,
        actual_unit: null, observed_at: observedAt, task_cell_lineage_id: lineageId,
      }, operatorName);
      if (outcome.filled) ledger.filled.push(outcome.field_code);
      // 「这个字段本来就不是预测目标」是常态，不值得记；其余原因要留痕，
      // 否则"台账为什么没涨"又变成没人能回答的问题。
      else if (outcome.reason && outcome.reason !== 'NO_OPEN_OBSERVATION') {
        ledger.skipped.push({ field_code: outcome.field_code, reason: outcome.reason });
      }
    }
  }

  /**
   * 化验报告按所属工艺保存原值和冻结对应，再经统一推导写入规范观测与来源。
   * 回执以真实文件指纹和工艺/模板/采样时刻/字段集合的业务键去重。
   * G1：回执与历史库导入同口径——时间范围（采样时刻）/ 导入人 / 来源声明四项齐全，
   * `operatorName` 为必需（缺具名声明人抛 SOURCE_DECLARATION_REQUIRED）。
   */
  writeToHistorian(
    origFilePath: string,
    fieldValues: { field_code: string; value: number }[],
    sampledAt: string | null,
    templateId?: number,
    templateName?: string,
    dataContract?: IndustrialDataContractInput,
    operatorName?: string | null,
    processCode?: string,
  ): { batchId: number; count: number; lineageRecorded: number; dataContract: IndustrialDataContract } {
    const normalizedTime = normalizeTimestamp(sampledAt);
    if (!normalizedTime) throw new Error('化验报告缺少有效采样时间，请在模板中设置采样时间单元格');
    const contract = validateIndustrialDataContract(dataContract as IndustrialDataContractInput, 'lab_report', sampledAt || '', `${origFilePath}:${templateId || ''}:${sampledAt || ''}`);
    // G1：采样时间与历史库同口径归一（本地 ISO），使化验值可与 historian_samples 直接配对；
    // 缺少可解析的采样时间时在落库前提示补齐模板，不猜测采样时刻。
    const now = normalizedTime;
    // G1：化验链路与历史库链路同一道来源声明门——缺具名声明人即阻断，绝不写"化验报告导入"占位
    const declaration = normalizeSourceDeclaration({ sourceDeclaredBy: operatorName, operatorName });
    // ── G2：真实文件 SHA 与回执唯一键分离（清 G1 转来的「伪 SHA」欠账）──────────────
    // 两件事必须分清，此前被混为一谈才不得不用时间戳伪 SHA：
    //   · **文件级去重**——同一份文件按同一口径重复导入 = 重复，要拦；靠**真实内容 SHA**。
    //   · **值级幂等**——同一份化验报告为不同任务/模板/采样时刻合法多次取值 = 正常业务，
    //     不能拦；靠**业务键**（模板 + 采样时刻 + 本次取值字段集）区分。
    // 因 `historian_import_batches.file_sha256` 是 UNIQUE 列，回执键取
    // `SHA256(真实文件SHA | 业务键)`：既保住唯一约束，又让"同文件不同取值口径"各自成批次；
    // **真实文件 SHA 原样进逐值血缘的 source_file_sha256**（证据层不失真）。
    const realFileSha = readFileSha256(origFilePath);
    const businessKey = [
      templateId ?? '',
      processCode?.trim() ?? '',
      now,
      [...new Set(fieldValues.map(fv => fv.field_code))].sort().join(','),
    ].join('|');
    const receiptSha = crypto.createHash('sha256')
      .update(`lab_report:${realFileSha ?? `nofile:${origFilePath}`}|${businessKey}`)
      .digest('hex');
    // 文件级去重：同文件 + 同业务键 = 真重复，拦（消息与历史库链路同口径，含已导入时间）
    const dup = findReceiptBySha(receiptSha);
    if (dup) {
      throw new Error(`该化验报告已于 ${dup.imported_at} 以相同取值口径导入（批次 ${dup.batch_id}），如需重新取值请更换模板或采样时刻`);
    }

    const db = getDatabase();
    const process = processCode?.trim();
    if (!process) throw new Error('请先选择化验报告所属工艺');
    if (!fieldValues.length || fieldValues.some(row => !Number.isFinite(row.value))) throw new Error('化验报告没有可写入的有效读数');
    if (new Set(fieldValues.map(row => row.field_code)).size !== fieldValues.length) throw new Error('化验报告同一字段有多份取值，请先确认模板对应');
    const repository = new MappingRevisionRepository(db);
    for (const fv of fieldValues) {
      const field = repository.readTargetField(fv.field_code, process);
      if (!field || (field.process_code !== process && !(field.process_code === null && field.bound_to_process === 1))) {
        throw new Error('化验报告的字段不属于所选工艺，请核对模板和页面顶部的工艺范围');
      }
    }
    // 回执、冻结计划、原值、统一推导与逐值证据同一事务；失败不留下半份回执。
    return db.transaction(() => {
      const batchId = writeImportReceipt({
        fileName: path.basename(origFilePath), fileSha256: receiptSha, rowCount: fieldValues.length,
        timeFrom: now, timeTo: now, status: 'imported', importedBy: declaration.declaredBy,
        processCode: process, templateId: templateId ?? null, templateName: templateName ?? null,
        sourceDeclaredBy: declaration.declaredBy, sourceDeclaredAt: declaration.declaredAt,
      }, db);
      const plan = { local_only: true as const, scope: 'LEGACY_UNSCOPED' as const,
        applied_mappings: fieldValues.map(fv => ({ raw_tag: fv.field_code, field_code: fv.field_code, scale_factor: 1, offset_value: 0 })),
        summary: { total: fieldValues.length, auto_apply: fieldValues.length, needs_confirmation: 0, blocked: 0 } };
      const auditSink: MappingRevisionAuditSink = { write(event) {
        auditRepository.writeAuditLog({ action_code: event.actionCode, action_target_type: event.targetType,
          action_target_uuid: event.targetId, operator_name: event.actor.operatorName, detail_json: JSON.stringify(event.detail) });
      } };
      new MappingRevisionService(repository, auditSink).freezeImportReceipt({
        idempotency_key: 'lab-report-' + receiptSha, mapping_scope: 'LEGACY_UNSCOPED', batch_id: batchId, mapping_plan: plan,
      }, { userId: null, operatorName: declaration.declaredBy });
      for (let i = 0; i < fieldValues.length; i++) {
        const fv = fieldValues[i];
        writeRawColumn(db, batchId, { tag: fv.field_code, columnIndex: i,
          declaredUnit: (db.prepare('SELECT unit FROM field_dictionary WHERE field_code=?').get(fv.field_code) as {unit:string|null}).unit },
          [{ sampledAt: now, value: fv.value }]);
      }
      deriveReceiptFields(db, batchId, bindingFromFrozenPlan(plan));
      db.prepare(`INSERT INTO historian_receipt_bindings(batch_id,profile_id,profile_version,mapping_revision,reason,job_id,created_at)
        VALUES (?,NULL,NULL,NULL,'IMPORT',NULL,?)`).run(batchId, new Date().toISOString());
      let lineageRecorded = 0;
      for (const fv of fieldValues) {
        const sample = readCanonicalReceiptPoint(db,batchId,fv.field_code,now);
        // 即使是异值冲突也保留本回执真实原值的证据，不给其他来源提供的规范值背书。
        recordOrigin({ dataClass: 'LAB_RESULT', entityType: sample?.value === fv.value ? HISTORIAN_READING_ENTITY_TYPE : 'lab_report_raw_record',
          entityId: sample?.value === fv.value ? historianReadingKey(fv.field_code,now) : batchId + ':' + fv.field_code,
          fieldCode: fv.field_code, valueKind: 'OBSERVED', acquisitionSource: 'FILE', verificationStatus: 'UNVERIFIED', qualityGrade: 'B',
          sourceSystem: 'LAB_REPORT_FILE', sourceFileSha256: realFileSha ?? receiptSha, sourceLocator: path.basename(origFilePath),
          importBatchId: batchId, sourceDeclaredBy: declaration.declaredBy, sourceDeclaredAt: declaration.declaredAt,
          timestamp: now, value: fv.value, originalValue: { value: fv.value, sampledAt: now, fieldCode: fv.field_code },
        }, db);
        lineageRecorded++;
      }
      return { batchId, count: fieldValues.length, lineageRecorded, dataContract: contract };
    })();
  }
}

export const labReportService = new LabReportService();
