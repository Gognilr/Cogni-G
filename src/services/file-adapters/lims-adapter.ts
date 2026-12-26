/**
 * V6.0 G2 · LIMS 化验文件适配器（方案 G-02）
 *
 * 与 G1 三适配器同一套五签名（parseLocalFile / validateSchema / mapFields /
 * extractTimeRange / getImportedQuality），但**面向化验记录而非时序位号**：
 * 化验数据的原子不是"某位号某时刻的读数"，而是"某样品某项目的一条检测记录"，
 * 故 mapFields 产出 `LabRecord[]` 而不是 `MappedSample[]`。
 *
 * 五项必保留（G-02 硬要求，逐项落库见 lims-import-service.ts 的列位对照表）：
 *   样品号 / 采样时间 / 检测时间 / 审核状态 / 方法号
 *
 * 设计纪律：
 *  ① **不另起解析路径**——parseLocalFile 直接委托 G1 注册表（CSV/Excel/JSON），
 *    文件字节读取与 SHA-256 仍由 `readFileWithSha` 唯一入口产出（真实文件指纹）。
 *  ② **不进 FILE_ADAPTERS 注册表**——LIMS 与普通 Excel 共用 .xlsx 扩展名，
 *    按扩展名自动路由会劫持时序导入；LIMS 路径由调用方显式选择（导入向导选"化验报告"）。
 *  ③ 只读本地文件，零网络、零 LIMS API（单机离线红线）。
 */

import {
  FileAdapterError,
  type CellValue,
  type ComparisonOperator,
  type ImportedQuality,
  type IndustrialValueCategory,
  type IndustrialValueState,
  type IndustrialValueStatus,
  type ParseOptions,
  type ParsedFile,
  type RangeBoundDirection,
  type TimeRange,
} from './types';
import {
  isIndustrialSpecialValue,
  normalizeTimestamp,
  parseIndustrialValue,
  parseStrictFiniteNumber,
} from './shared';
import { resolveAdapter } from './index';
import { retainedHandoverExampleRow } from '../handover-template-service';

// ── LIMS 专用类型 ────────────────────────────────────────────────────────────

/** 化验记录的九个语义列（前五项即 G-02 要求保留的五项 + 项目/数值/单位/化验员）。 */
export type LimsColumnKey =
  | 'sampleNo'      // 样品号（化验单号/报告单号）
  | 'sampledAt'     // 采样时间
  | 'testedAt'      // 检测时间（化验完成时间）
  | 'reviewStatus'  // 审核状态
  | 'methodNo'      // 检测方法标准号
  | 'itemName'      // 化验项目
  | 'value'         // 检测值
  | 'unit'          // 单位
  | 'analyst'       // 化验员/审核人
  | 'batchNo';      // 关联批次号（采购批次号/生产批号）

/** G-02 五项：缺任一列即结构校验不通过（不允许"化验值来路不明"）。 */
export const LIMS_REQUIRED_KEYS: readonly LimsColumnKey[] = [
  'sampleNo', 'sampledAt', 'testedAt', 'reviewStatus', 'methodNo',
];

/** 取值必备列：没有项目与数值就构不成一条化验记录。 */
export const LIMS_VALUE_KEYS: readonly LimsColumnKey[] = ['itemName', 'value'];

/**
 * 表头别名词典（大小写/空格/末尾 `*` 均已归一）。
 * 交接模板包 03/07 两张表的表头是第一等公民，其余为常见 LIMS 导出叫法。
 */
export const LIMS_HEADER_ALIASES: Record<LimsColumnKey, readonly string[]> = {
  sampleNo: ['化验单号', '样品号', '样品编号', '报告单号', '检验单号', '检测单号', 'sample_no', 'sampleno', 'sample_id'],
  batchNo: ['采购批次号', '批号', '批次号', '生产批号', '掺混批次号', 'batch_no', 'lot_id'],
  sampledAt: ['采样日期', '采样时间', '取样时间', '取样日期', '采样时刻', 'sampled_at', 'sample_time'],
  testedAt: ['化验完成日期', '化验完成时间', '检测时间', '检测日期', '分析时间', '分析日期', '报告日期', 'tested_at', 'test_time'],
  reviewStatus: ['审核状态', '审核结果', '复核状态', '状态', 'review_status', 'status'],
  methodNo: ['检测方法标准号', '方法号', '方法编号', '检测方法', '分析方法', '方法标准号', 'method_no', 'method'],
  itemName: ['化验项目', '检验项目', '分析项目', '项目名称', '检测项目', 'item', 'item_name'],
  value: ['检测值', '化验值', '检验结果', '结果值', '测定值', '分析值', 'value', 'result'],
  unit: ['单位', '计量单位', 'unit'],
  analyst: ['化验员', '检验员', '分析人', '审核人', '检测人', 'analyst'],
};

/** 审核状态原文 → 血缘 verification_status（未知一律降级 UNVERIFIED，绝不臆断已审核）。 */
export type LimsReviewState = 'UNVERIFIED' | 'VERIFIED' | 'APPROVED';

/** 化验文件形态：既有 G-02 长表（lims-long）或自动逆透视宽表（lims-wide）。 */
export type LimsTableFormat = 'lims-long' | 'lims-wide';

/** 化验单元格缺失或工业特殊值/半定量标记类型（严禁静默转成 0 或伪装成精确读数）。 */
export type LimsMissingMarkerKind =
  | 'EMPTY'
  | 'BELOW_LOD'
  | 'NOT_DETECTED'
  | 'SENSOR_FAULT'
  | 'ABOVE_RANGE'
  | 'UNDER_RANGE'
  | 'UNCERTAIN_READING'
  | 'PERCENT_VALUE';

/** 化验解析保留的原值缺失/工业特殊值/半定量标记（带原行列坐标、单位与完整原值语义状态）。 */
export interface LimsMissingMarker {
  sampleNo: string;
  sampledAt: string;
  itemName: string;
  unit: string | null;
  rawText: string;
  markerKind: LimsMissingMarkerKind;
  /** B2-3：统一工业特殊值细分状态与大类。 */
  status: IndustrialValueStatus;
  category: IndustrialValueCategory;
  /** 训练门卫：特殊值与缺失标记恒为 false，绝不冒充精确训练数值。 */
  trainable_numeric: false;
  /** 如 `<0.01` / `≤5` / `>100` 等带阈值半定量文本中的参考阈值，仅保真用，绝不当作观测值。 */
  limitValue?: number | null;
  operator?: ComparisonOperator | null;
  detectionLimit?: number | null;
  lowerBound?: number | null;
  upperBound?: number | null;
  boundDirection?: RangeBoundDirection | null;
  nominalValue?: number | null;
  uncertainty?: number | null;
  unitHint?: string | null;
  /** B2-3：完整原值状态对象（与 shared.ts / summary-table-profiler.ts 同源）。 */
  state: IndustrialValueState;
  /** 源文件行号（1-based） */
  sourceRow: number;
  /** 源文件列号（1-based） */
  sourceCol: number;
  batchNo: string | null;
}

/** 宽表自动识别出的单个化验指标列元数据。 */
export interface LimsWideMetricColumn {
  /** 0-based 列下标 */
  col: number;
  /** 1-based 原列号 */
  sourceCol: number;
  /** 原始表头文本 */
  rawHeader: string;
  /** 剥离括号单位后的化验项目名 */
  itemName: string;
  /** 从表头或单位行识别的单位 */
  unit: string | null;
}

const REVIEW_APPROVED = ['已批准', '已发布', '已放行', '批准', 'approved', 'released'];
const REVIEW_VERIFIED = ['已审核', '审核通过', '已复核', '合格', '通过', 'reviewed', 'verified', 'passed'];

/** 审核状态归一（原文一律保留在 reviewStatus 里，本函数只产出机器可判的状态位）。 */
export function normalizeReviewStatus(raw: unknown): LimsReviewState {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return 'UNVERIFIED';
  if (REVIEW_APPROVED.some(k => s.includes(k.toLowerCase()))) return 'APPROVED';
  if (REVIEW_VERIFIED.some(k => s.includes(k.toLowerCase()))) return 'VERIFIED';
  return 'UNVERIFIED';
}

/** 一条化验记录（= 一个样品的一个检测项目的一次结果）。 */
export interface LabRecord {
  /** 样品号（G-02 五项之一） */
  sampleNo: string;
  /** 采样时间，本地 ISO（G-02 五项之一） */
  sampledAt: string;
  /** 未丢失来源语义的采样文本；绝不用历史库的本地秒键倒推。 */
  rawSampledAt?: string;
  /** 检测时间，本地 ISO；文件未给则 null（G-02 五项之一，绝不用采样时间冒充） */
  testedAt: string | null;
  /** 审核状态原文（G-02 五项之一） */
  reviewStatus: string;
  /** 审核状态归一位 */
  reviewState: LimsReviewState;
  /** 检测方法标准号（G-02 五项之一） */
  methodNo: string | null;
  /** 化验项目原文（映射到 field_code 的键） */
  itemName: string;
  fieldCode: string;
  value: number;
  /** 文件中的数值，尚未做字段单位换算。 */
  rawValue: number;
  unit: string | null;
  analyst: string | null;
  batchNo: string | null;
  /** 源文件行号（1-based，供人工回查） */
  sourceRow: number;
  /** 源文件列号（1-based，宽表逆透视时必带，精确定位单元格） */
  sourceCol?: number;
  /** 源表格式（lims-long / lims-wide） */
  sourceFormat?: LimsTableFormat;
  /** 是否因宽表缺方法号/审核状态/检测时间而降级保留（此时 reviewState 强制 UNVERIFIED） */
  degradedMetadata?: boolean;
  /** 宽表降级时缺失的元数据键 */
  missingMetadata?: LimsColumnKey[];
}

/** 未能映射到 field_code 的化验记录（不静默丢弃）。 */
export interface UnmappedLabRow extends Omit<LabRecord, 'fieldCode'> {
  itemName: string;
  sampleNo: string;
  sampledAt: string;
  value: number;
  sourceRow: number;
}

export interface LimsSchemaSpec {
  /** 追加必需列（在五项之外还要求的列） */
  requiredKeys?: readonly LimsColumnKey[];
}

export interface LimsSchemaValidation {
  ok: boolean;
  /** 自动识别出的化验表形态：lims-long（既有 7 列长表）或 lims-wide（自动逆透视宽表）。 */
  format: LimsTableFormat;
  errors: string[];
  warnings: string[];
  /** 语义列 → 列下标（未命中的键不出现） */
  columns: Partial<Record<LimsColumnKey, number>>;
  /** 已命中的五项 */
  presentRequired: LimsColumnKey[];
  /** 缺失的五项 */
  missingRequired: LimsColumnKey[];
  /** 仅 lims-wide：识别出的指标数值列（含原列号与表头/单位行解析出的单位）。 */
  wideMetricColumns?: LimsWideMetricColumn[];
  /** 仅 lims-wide：若表头紧邻下方存在独立单位行，记录其 0-based 行下标。 */
  unitRowIndex?: number | null;
}

/** 化验项目 → 字段字典编码（由调用方从映射模板/字典载入；适配器不碰数据库）。 */
export interface LabItemMapping {
  field_code: string;
  /** 单位换算线性系数（缺省 1 / 0，与 G1 位号映射同口径） */
  scale?: number;
  offset?: number;
}

export interface LimsMappedResult {
  /** 源表格式：lims-long 或 lims-wide */
  format: LimsTableFormat;
  records: LabRecord[];
  unmapped: UnmappedLabRow[];
  unmappedItemCounts: { itemName: string; count: number }[];
  badRows: number;
  badRowExamples: string[];
  dataRowCount: number;
  /** 五项中出现空值的记录数（结构合法但内容缺项，如实计数不阻断） */
  incompleteRecords: number;
  incompleteExamples: string[];
  mixedUnitItems: Array<{ itemName: string; units: string[] }>;
  /** 逐项缺失计数（哪一项最常缺，导入流水线可据此提示补录） */
  missingByKey: Record<string, number>;
  /** 化验解析保留的原值缺失/工业特殊值/半定量标记（`<LOD`/`ND`/`Bad`/`OverRange`/`99.8%`/`12.4±0.2`/空值等，绝不静默转成 0） */
  missingMarkers: LimsMissingMarker[];
  /** B2-3：按工业五类特殊值大类汇总的计数（不含普通空值）。 */
  specialValueCounts?: Partial<Record<IndustrialValueCategory, number>>;
  /** 宽表因缺方法号/审核状态降级记为 UNVERIFIED 的记录条数 */
  degradedRecords: number;
}

export interface LimsImportedQuality extends ImportedQuality {
  /** 五项齐全度 = 五项无缺失的记录占比 */
  fiveFieldCompleteness: number;
}

// ── 适配器 ───────────────────────────────────────────────────────────────────

const cellText = (c: CellValue): string => String(c ?? '').trim();

/** 表头归一：去空格、去末尾 `*`、小写（英文别名匹配用）。 */
function normalizeHeader(h: string): string {
  return String(h ?? '').trim().replace(/\*+$/, '').replace(/\s+/g, '').toLowerCase();
}

const ALIAS_INDEX: Map<string, LimsColumnKey> = (() => {
  const m = new Map<string, LimsColumnKey>();
  for (const key of Object.keys(LIMS_HEADER_ALIASES) as LimsColumnKey[]) {
    for (const alias of LIMS_HEADER_ALIASES[key]) {
      const n = normalizeHeader(alias);
      if (!m.has(n)) m.set(n, key);
    }
  }
  return m;
})();

/** 宽表忽略的纯辅助说明列（仅在数据全非数值时排除，不误伤真实化验指标）。 */
const WIDE_META_NOISE_RE = /^(序号|编号|备注|说明|注释|班次|班组|车间|装置|工段|样品名称|样品类型|样品描述|取样点|采样点|采样人|送检人|送样人|结论|判定|remark|remarks|note|notes|comment|comments|index|no\.?|shift|workshop|sample_?name|sample_?type|sampling_?point)$/i;

/** 将统一工业原值状态映射为 LIMS 标记类型（与 shared.ts 同源，消除重复正则）。 */
function toLimsMarkerKind(state: IndustrialValueState): LimsMissingMarkerKind | null {
  switch (state.status) {
    case 'empty': return 'EMPTY';
    case 'below_lod': return 'BELOW_LOD';
    case 'not_detected': return 'NOT_DETECTED';
    case 'sensor_fault': return 'SENSOR_FAULT';
    case 'out_of_range': return state.boundDirection === 'under' ? 'UNDER_RANGE' : 'ABOVE_RANGE';
    case 'uncertain_reading': return 'UNCERTAIN_READING';
    case 'percent': return 'PERCENT_VALUE';
    default: return null;
  }
}

function buildLimsMissingMarker(params: {
  sampleNo: string;
  sampledAt: string;
  itemName: string;
  unit: string | null;
  rawText: string;
  state: IndustrialValueState;
  markerKind: LimsMissingMarkerKind;
  sourceRow: number;
  sourceCol: number;
  batchNo: string | null;
}): LimsMissingMarker {
  const { state, markerKind } = params;
  const limitValue = state.detectionLimit ?? (state.status === 'out_of_range' ? (state.lowerBound ?? state.upperBound) : null);
  return {
    sampleNo: params.sampleNo,
    sampledAt: params.sampledAt,
    itemName: params.itemName,
    unit: params.unit ?? state.unitHint,
    rawText: params.rawText,
    markerKind,
    status: state.status,
    category: state.category,
    trainable_numeric: false,
    ...(limitValue !== null || state.status === 'below_lod' ? { limitValue } : {}),
    ...(state.operator !== null ? { operator: state.operator } : {}),
    detectionLimit: state.detectionLimit,
    lowerBound: state.lowerBound,
    upperBound: state.upperBound,
    boundDirection: state.boundDirection,
    nominalValue: state.nominalValue,
    uncertainty: state.uncertainty,
    unitHint: state.unitHint,
    state,
    sourceRow: params.sourceRow,
    sourceCol: params.sourceCol,
    batchNo: params.batchNo,
  };
}

/** 从宽表列头拆解指标名称与括号内单位（如 `水分(%)`、`硫含量[ppm]`、`COD (mg/L)`）。 */
function parseWideMetricHeader(rawHeader: string): { itemName: string; unit: string | null } {
  const trimmed = String(rawHeader ?? '').trim();
  if (!trimmed) return { itemName: '', unit: null };
  const match = trimmed.match(/^(.+?)\s*[（(\[]([^）)\]]{1,24})[）)\]]\s*$/);
  if (match) {
    const name = match[1].trim();
    const unit = match[2].trim();
    // 排除纯句号/逗号长注释，仅保留典型单位文本
    if (name && unit && !/[，。,；;？?！!]/.test(unit)) {
      return { itemName: name, unit };
    }
  }
  return { itemName: trimmed, unit: null };
}

/** 检测宽表表头紧邻下方是否存在独立单位行（样品号/批号与采样时间均为空，且指标列为短单位文本）。 */
function detectWideUnitRow(
  parsed: ParsedFile,
  columns: Partial<Record<LimsColumnKey, number>>,
  candidateCols: number[],
): number | null {
  const firstDataIdx = parsed.headerRowIndex + 1;
  if (firstDataIdx >= parsed.rows.length || candidateCols.length === 0) return null;
  const row = parsed.rows[firstDataIdx];
  if (!row) return null;
  const idCols = [columns.sampleNo, columns.batchNo, columns.sampledAt].filter((c): c is number => c !== undefined);
  if (idCols.some(c => cellText(row[c]) !== '')) return null;
  let nonEmptyUnits = 0;
  for (const c of candidateCols) {
    const val = cellText(row[c]);
    if (!val) continue;
    if (parseStrictFiniteNumber(val) !== null) return null;
    if (val.length > 24 || normalizeTimestamp(val) !== null) return null;
    nonEmptyUnits++;
  }
  return nonEmptyUnits > 0 ? firstDataIdx : null;
}

/** 从解析结果中自动探测化验宽表（lims-wide）指标列与可选单位行。 */
function detectWideMetricColumns(
  parsed: ParsedFile,
  columns: Partial<Record<LimsColumnKey, number>>,
): { metricColumns: LimsWideMetricColumn[]; unitRowIndex: number | null } {
  const reserved = new Set<number>(Object.values(columns).filter((c): c is number => c !== undefined));
  const rawCandidates: number[] = [];
  for (let c = 0; c < parsed.header.length; c++) {
    if (reserved.has(c)) continue;
    const h = String(parsed.header[c] ?? '').trim();
    if (!h) continue;
    rawCandidates.push(c);
  }
  if (rawCandidates.length === 0) return { metricColumns: [], unitRowIndex: null };

  const unitRowIndex = detectWideUnitRow(parsed, columns, rawCandidates);
  const startRow = unitRowIndex !== null ? unitRowIndex + 1 : parsed.headerRowIndex + 1;
  const sampleLimit = Math.min(parsed.rows.length, startRow + 50);

  const metricColumns: LimsWideMetricColumn[] = [];
  for (const c of rawCandidates) {
    const rawHeader = String(parsed.header[c] ?? '').trim();
    let numericCount = 0;
    let markerCount = 0;
    let otherTextCount = 0;
    for (let r = startRow; r < sampleLimit; r++) {
      const row = parsed.rows[r];
      if (!row || row.every(cell => cellText(cell) === '')) continue;
      const text = cellText(row[c]);
      if (!text) continue;
      const state = parseIndustrialValue(text);
      if (state.trainable_numeric) numericCount++;
      else if (toLimsMarkerKind(state) !== null) markerCount++;
      else otherTextCount++;
    }
    // 纯文本备注/序号列排除（若存在数值或半定量标记则保留）
    if (WIDE_META_NOISE_RE.test(rawHeader) && numericCount === 0 && markerCount === 0) continue;
    // 无任何数值/半定量标记且全是普通文本的辅助列不作为指标列
    if (numericCount === 0 && markerCount === 0 && otherTextCount > 0) continue;
    const parsedHeader = parseWideMetricHeader(rawHeader);
    const rowUnit = unitRowIndex !== null ? (cellText(parsed.rows[unitRowIndex]?.[c] ?? null) || null) : null;
    metricColumns.push({
      col: c,
      sourceCol: c + 1,
      rawHeader,
      itemName: parsedHeader.itemName || rawHeader,
      unit: parsedHeader.unit ?? rowUnit,
    });
  }
  return { metricColumns, unitRowIndex };
}

export class LimsFileAdapter {
  readonly kind = 'lims' as const;
  /** 借道 G1 三适配器承载的全部落盘形态（LIMS 导出常见 xlsx，也有 csv/json） */
  readonly extensions = ['.xlsx', '.csv', '.json'] as const;

  supports(filePath: string): boolean {
    const lower = String(filePath).toLowerCase();
    return (this.extensions as readonly string[]).some(e => lower.endsWith(e));
  }

  /** ① 委托 G1 注册表解析（真实文件 SHA-256 由 readFileWithSha 唯一产出）。 */
  async parseLocalFile(filePath: string, options?: ParseOptions): Promise<ParsedFile> {
    return resolveAdapter(filePath).parseLocalFile(filePath, options);
  }

  /**
   * ② 语义列识别 + 长表/宽表自动分流：
   * - 命中「化验项目」或「检测值」列 → 沿用既有 G-02 长表（lims-long）五项强校验，零回归；
   * - 具备样品号/批号 + 采样时间 + 多个指标数值列 → 自动识别为化验宽表（lims-wide），
   *   缺失方法号/审核状态/检测时间记为 UNVERIFIED 降级警告而不整表拒收。
   */
  validateSchema(parsed: ParsedFile, spec?: LimsSchemaSpec): LimsSchemaValidation {
    const errors: string[] = [];
    const warnings: string[] = [];
    const columns: Partial<Record<LimsColumnKey, number>> = {};

    if (parsed.rows.length === 0) errors.push('文件为空或无法解析出任何行');
    if (parsed.dataRowCount < 1) errors.push('文件不含任何化验记录数据行');

    for (let c = 0; c < parsed.header.length; c++) {
      const key = ALIAS_INDEX.get(normalizeHeader(parsed.header[c]));
      if (key && columns[key] === undefined) columns[key] = c;
    }

    const hasLongValueSkeleton = columns.itemName !== undefined || columns.value !== undefined;
    const hasWideIdentity = (columns.sampleNo !== undefined || columns.batchNo !== undefined)
      && columns.sampledAt !== undefined;

    if (!hasLongValueSkeleton && hasWideIdentity && errors.length === 0) {
      const { metricColumns, unitRowIndex } = detectWideMetricColumns(parsed, columns);
      const effectiveDataRows = unitRowIndex !== null ? Math.max(0, parsed.dataRowCount - 1) : parsed.dataRowCount;
      if (metricColumns.length >= 1 && effectiveDataRows >= 1) {
        const required = [...LIMS_REQUIRED_KEYS, ...(spec?.requiredKeys ?? [])];
        const presentRequired: LimsColumnKey[] = [];
        const missingRequired: LimsColumnKey[] = [];
        for (const key of required) {
          // 宽表可用批号作为样品身份兜底
          const present = columns[key] !== undefined || (key === 'sampleNo' && columns.batchNo !== undefined);
          if (present) {
            if (!presentRequired.includes(key)) presentRequired.push(key);
          } else {
            missingRequired.push(key);
          }
        }
        // 调用方显式追加的额外必需列仍按强约束检查
        for (const extra of spec?.requiredKeys ?? []) {
          if (columns[extra] === undefined) {
            errors.push(`化验宽表缺少指定必需列：${CN_LABEL[extra]}`);
          }
        }
        const degradedMissing = missingRequired.filter(k => k === 'methodNo' || k === 'reviewStatus' || k === 'testedAt');
        if (degradedMissing.length > 0) {
          warnings.push(
            `化验宽表缺少元数据列（${degradedMissing.map(k => CN_LABEL[k]).join('、')}）：记录将按 UNVERIFIED 降级保留，不作整表拒收`,
          );
        }
        const missingUnitCols = metricColumns.filter(m => !m.unit && columns.unit === undefined);
        if (missingUnitCols.length > 0) {
          warnings.push(`化验宽表有 ${missingUnitCols.length} 个指标列未标明单位，请确认与字段字典口径一致`);
        }
        if (columns.batchNo === undefined) warnings.push('未识别到「批次号」列：化验值将无法直接挂到原料批/生产批');
        if (parsed.truncated) warnings.push('文件超过本次读取上限，仅解析了前若干行');
        return {
          ok: errors.length === 0,
          format: 'lims-wide',
          errors,
          warnings,
          columns,
          presentRequired,
          missingRequired: [...new Set(missingRequired)],
          wideMetricColumns: metricColumns,
          unitRowIndex,
        };
      }
    }

    const required = [...LIMS_REQUIRED_KEYS, ...(spec?.requiredKeys ?? [])];
    const presentRequired: LimsColumnKey[] = [];
    const missingRequired: LimsColumnKey[] = [];
    for (const key of required) {
      if (columns[key] === undefined) missingRequired.push(key);
      else if (!presentRequired.includes(key)) presentRequired.push(key);
    }
    if (missingRequired.length) {
      errors.push(
        `化验文件缺少必需列：${missingRequired.map(k => CN_LABEL[k]).join('、')}` +
        `（可接受的列名：${missingRequired.map(k => LIMS_HEADER_ALIASES[k].slice(0, 3).join('/')).join('；')}）`,
      );
    }
    for (const key of LIMS_VALUE_KEYS) {
      if (columns[key] === undefined) errors.push(`化验文件缺少取值列：${CN_LABEL[key]}`);
    }
    if (columns.unit === undefined) warnings.push('未识别到「单位」列：单位一致性无法核对，请确认与字段字典口径一致');
    if (columns.batchNo === undefined) warnings.push('未识别到「批次号」列：化验值将无法直接挂到原料批/生产批');
    if (parsed.truncated) warnings.push('文件超过本次读取上限，仅解析了前若干行');

    return {
      ok: errors.length === 0,
      format: 'lims-long',
      errors,
      warnings,
      columns,
      presentRequired,
      missingRequired: [...new Set(missingRequired)],
    };
  }

  /** ③ 化验项目 → field_code，产出逐条化验记录（支持 lims-long 与 lims-wide 自动逆透视） */
  mapFields(
    parsed: ParsedFile,
    mappings: Map<string, LabItemMapping>,
    options?: { validation?: LimsSchemaValidation },
  ): LimsMappedResult {
    const validation = options?.validation ?? this.validateSchema(parsed);
    if (validation.format === 'lims-wide') {
      return this.mapWideFields(parsed, mappings, validation);
    }
    return this.mapLongFields(parsed, mappings, validation);
  }

  /** 宽表自动逆透视：每样品行 × 多指标列 → 标准 LabRecord[]，保真原行列、单位、缺失/半定量与降级状态。 */
  private mapWideFields(
    parsed: ParsedFile,
    mappings: Map<string, LabItemMapping>,
    validation: LimsSchemaValidation,
  ): LimsMappedResult {
    const col = validation.columns;
    const metricColumns = validation.wideMetricColumns ?? [];
    const sampleCol = col.sampleNo ?? col.batchNo;
    if (sampleCol === undefined || col.sampledAt === undefined) {
      throw new FileAdapterError('LIMS_SCHEMA_INVALID', '化验宽表未识别到「样品号/批号」或「采样时间」列，无法逆透视');
    }
    if (metricColumns.length === 0) {
      throw new FileAdapterError('LIMS_SCHEMA_INVALID', '化验宽表未识别到任何有效化验指标列');
    }
    const uniqueTime = !parsed.encodingLossy &&
      parsed.header.filter(h => ALIAS_INDEX.get(normalizeHeader(h)) === 'sampledAt').length === 1;

    const records: LabRecord[] = [];
    const unmapped: UnmappedLabRow[] = [];
    const counts = new Map<string, number>();
    const missingByKey: Record<string, number> = {};
    const incompleteExamples: string[] = [];
    const missingMarkers: LimsMissingMarker[] = [];
    const specialValueCounts: Partial<Record<IndustrialValueCategory, number>> = {};
    const unitsByItem = new Map<string, { itemName: string; units: Map<string, string> }>();
    let badRows = 0;
    let degradedRecords = 0;
    const badRowExamples: string[] = [];
    const noteBad = (rowIdx: number, reason: string): void => {
      badRows++;
      if (badRowExamples.length < 20) badRowExamples.push(`第 ${rowIdx + 1} 行: ${reason}`);
    };
    const at = (row: CellValue[], key: LimsColumnKey): string =>
      col[key] === undefined ? '' : cellText(row[col[key] as number]);

    const unitRowIndex = validation.unitRowIndex ?? null;
    const startRow = unitRowIndex !== null ? unitRowIndex + 1 : parsed.headerRowIndex + 1;
    let effectiveDataRowCount = 0;

    for (let r = startRow; r < parsed.rows.length; r++) {
      const row = parsed.rows[r];
      if (!row || row.every(c => cellText(c) === '')) continue;
      effectiveDataRowCount++;

      const sampleNo = at(row, 'sampleNo') || at(row, 'batchNo');
      const batchNo = at(row, 'batchNo') || null;
      const rawSampledText = at(row, 'sampledAt');
      const sampledAt = normalizeTimestamp(rawSampledText);

      if (!sampleNo) { noteBad(r, '样品号/批号为空（化验值必须可回溯到具体样品）'); continue; }
      if (!sampledAt) { noteBad(r, `采样时间无法解析: "${rawSampledText.slice(0, 30)}"`); continue; }

      const testedAt = normalizeTimestamp(at(row, 'testedAt'));
      const reviewStatus = at(row, 'reviewStatus');
      const methodNo = at(row, 'methodNo') || null;
      const analyst = at(row, 'analyst') || null;
      const rowUnitFallback = at(row, 'unit') || null;

      const missingMeta: LimsColumnKey[] = [];
      if (!testedAt) missingMeta.push('testedAt');
      if (!reviewStatus) missingMeta.push('reviewStatus');
      if (!methodNo) missingMeta.push('methodNo');

      // 宽表缺失方法号或审核状态时，诚实降级记为 UNVERIFIED，绝不整表拒收或臆断已审核
      const degraded = !methodNo || !reviewStatus;
      const reviewState: LimsReviewState = degraded ? 'UNVERIFIED' : normalizeReviewStatus(reviewStatus);

      const source = uniqueTime && col.sampledAt !== undefined ? row[col.sampledAt] : undefined;
      const rawTime = typeof source === 'string' &&
        (parsed.kind === 'csv' || parsed.kind === 'json' ||
          (parsed.kind === 'excel' && /(?:Z|[+-]\d\d:\d\d)$/.test(source)));

      for (const metric of metricColumns) {
        const rawCell = cellText(row[metric.col]);
        const unit = metric.unit ?? rowUnitFallback;
        const state = parseIndustrialValue(rawCell);
        const markerKind = toLimsMarkerKind(state);
        if (markerKind !== null) {
          missingMarkers.push(buildLimsMissingMarker({
            sampleNo,
            sampledAt,
            itemName: metric.itemName,
            unit,
            rawText: rawCell,
            state,
            markerKind,
            sourceRow: r + 1,
            sourceCol: metric.sourceCol,
            batchNo,
          }));
          if (isIndustrialSpecialValue(state)) {
            specialValueCounts[state.category] = (specialValueCounts[state.category] ?? 0) + 1;
          }
          continue;
        }

        if (!state.trainable_numeric || state.value === null) {
          noteBad(r, `第 ${metric.sourceCol} 列（${metric.itemName}）检测值无法解析: "${rawCell.slice(0, 20)}"`);
          continue;
        }
        const num = state.value;

        if (missingMeta.length > 0) {
          for (const key of missingMeta) missingByKey[key] = (missingByKey[key] || 0) + 1;
        }
        if (degraded) degradedRecords++;

        if (unit) {
          const key = metric.itemName.normalize('NFKC').toUpperCase();
          const entry = unitsByItem.get(key) ?? { itemName: metric.itemName, units: new Map<string, string>() };
          entry.units.set(unit.normalize('NFKC').toLowerCase(), unit);
          unitsByItem.set(key, entry);
        }

        const baseRecord = {
          sampleNo,
          sampledAt,
          testedAt,
          reviewStatus,
          reviewState,
          methodNo,
          itemName: metric.itemName,
          value: num,
          rawValue: num,
          unit,
          analyst,
          batchNo,
          sourceRow: r + 1,
          sourceCol: metric.sourceCol,
          sourceFormat: 'lims-wide' as const,
          ...(degraded ? { degradedMetadata: true } : {}),
          ...(missingMeta.length > 0 ? { missingMetadata: [...missingMeta] } : {}),
        };

        const m = mappings.get(metric.itemName)
          ?? mappings.get(metric.itemName.trim())
          ?? mappings.get(metric.rawHeader);
        if (!m) {
          unmapped.push(baseRecord);
          counts.set(metric.itemName, (counts.get(metric.itemName) || 0) + 1);
          continue;
        }
        records.push({
          ...(rawTime ? { rawSampledAt: source } : {}),
          ...baseRecord,
          fieldCode: m.field_code,
          value: num * (m.scale ?? 1) + (m.offset ?? 0),
        });
      }
    }

    return {
      format: 'lims-wide',
      records,
      unmapped,
      unmappedItemCounts: [...counts.entries()]
        .map(([itemName, count]) => ({ itemName, count }))
        .sort((a, b) => b.count - a.count),
      badRows,
      badRowExamples,
      dataRowCount: effectiveDataRowCount,
      incompleteRecords: 0,
      incompleteExamples,
      mixedUnitItems: [...unitsByItem.values()].filter(entry => entry.units.size > 1)
        .map(entry => ({ itemName: entry.itemName, units: [...entry.units.values()] })),
      missingByKey,
      missingMarkers,
      ...(Object.keys(specialValueCounts).length > 0 ? { specialValueCounts } : {}),
      degradedRecords,
    };
  }

  /** 既有 G-02 7 列长表解析（行为零回归）。 */
  private mapLongFields(
    parsed: ParsedFile,
    mappings: Map<string, LabItemMapping>,
    validation: LimsSchemaValidation,
  ): LimsMappedResult {
    const col = validation.columns;
    const uniqueTime = !parsed.encodingLossy &&
      parsed.header.filter(h => ALIAS_INDEX.get(normalizeHeader(h)) === 'sampledAt').length === 1;
    if (col.itemName === undefined || col.value === undefined) {
      throw new FileAdapterError('LIMS_SCHEMA_INVALID', '化验文件未识别到「化验项目」或「检测值」列，无法取值');
    }
    if (col.sampleNo === undefined || col.sampledAt === undefined) {
      throw new FileAdapterError('LIMS_SCHEMA_INVALID', '化验文件未识别到「样品号」或「采样时间」列，化验值缺少身份与时间坐标');
    }

    const records: LabRecord[] = [];
    const unmapped: UnmappedLabRow[] = [];
    const counts = new Map<string, number>();
    const missingByKey: Record<string, number> = {};
    const incompleteExamples: string[] = [];
    const missingMarkers: LimsMissingMarker[] = [];
    const specialValueCounts: Partial<Record<IndustrialValueCategory, number>> = {};
    const unitsByItem = new Map<string, { itemName: string; units: Map<string, string> }>();
    let badRows = 0;
    let incompleteRecords = 0;
    const badRowExamples: string[] = [];
    const noteBad = (rowIdx: number, reason: string): void => {
      badRows++;
      if (badRowExamples.length < 20) badRowExamples.push(`第 ${rowIdx + 1} 行: ${reason}`);
    };
    const at = (row: CellValue[], key: LimsColumnKey): string =>
      col[key] === undefined ? '' : cellText(row[col[key] as number]);

    const exampleRow = retainedHandoverExampleRow(parsed, ['raw-lab', 'product-lab']);
    for (let r = parsed.headerRowIndex + 1; r < parsed.rows.length; r++) {
      if (r === exampleRow) continue;
      const row = parsed.rows[r];
      if (!row || row.every(c => cellText(c) === '')) continue; // 全空行静默跳过

      const sampleNo = at(row, 'sampleNo');
      const itemName = at(row, 'itemName');
      const rawValue = at(row, 'value');
      const sampledAt = normalizeTimestamp(at(row, 'sampledAt'));

      if (!sampleNo) { noteBad(r, '样品号为空（化验值必须可回溯到具体样品）'); continue; }
      if (!itemName) { noteBad(r, '化验项目为空'); continue; }
      if (!sampledAt) { noteBad(r, `采样时间无法解析: "${at(row, 'sampledAt').slice(0, 30)}"`); continue; }
      const state = parseIndustrialValue(rawValue);
      if (!state.trainable_numeric || state.value === null) {
        const markerKind = toLimsMarkerKind(state);
        if (markerKind !== null && isIndustrialSpecialValue(state)) {
          missingMarkers.push(buildLimsMissingMarker({
            sampleNo,
            sampledAt,
            itemName,
            unit: at(row, 'unit') || null,
            rawText: rawValue,
            state,
            markerKind,
            sourceRow: r + 1,
            sourceCol: (col.value as number) + 1,
            batchNo: at(row, 'batchNo') || null,
          }));
          specialValueCounts[state.category] = (specialValueCounts[state.category] ?? 0) + 1;
          // 传感器/采集坏点（含 N/A、Bad、####、--- 等）在长表同步计入坏行，保持既有 G-02 坏行计数零回归
          if (state.category === 'sensor_fault') {
            noteBad(r, `检测值为${state.label}（不作为精确数值入库）: "${rawValue.slice(0, 20)}"`);
          }
          continue;
        }
        noteBad(r, `检测值无法解析: "${rawValue.slice(0, 20)}"`);
        continue;
      }
      const num = state.value;

      const testedAt = normalizeTimestamp(at(row, 'testedAt'));
      const reviewStatus = at(row, 'reviewStatus');
      const methodNo = at(row, 'methodNo') || null;

      const missing = [
        ...(!testedAt ? [['testedAt', '化验完成时间']] : []),
        ...(!reviewStatus ? [['reviewStatus', '审核状态']] : []),
        ...(!methodNo ? [['methodNo', '检测方法标准号']] : []),
      ];
      if (missing.length) {
        incompleteRecords++;
        for (const [key] of missing) missingByKey[key] = (missingByKey[key] || 0) + 1;
        if (incompleteExamples.length < 50) incompleteExamples.push(`第 ${r + 1} 行（${itemName}）：缺${missing.map(([, label]) => label).join('、')}`);
        continue;
      }

      const unit = at(row, 'unit') || null;
      if (unit) {
        const key = itemName.normalize('NFKC').toUpperCase();
        const entry = unitsByItem.get(key) ?? { itemName, units: new Map<string, string>() };
        entry.units.set(unit.normalize('NFKC').toLowerCase(), unit);
        unitsByItem.set(key, entry);
      }

      const original = {
        sampleNo, sampledAt, testedAt, reviewStatus, reviewState: normalizeReviewStatus(reviewStatus), methodNo, itemName,
        value: num, rawValue: num, unit, analyst: at(row, 'analyst') || null,
        batchNo: at(row, 'batchNo') || null, sourceRow: r + 1,
      };
      const m = mappings.get(itemName) ?? mappings.get(itemName.trim());
      if (!m) {
        unmapped.push(original);
        counts.set(itemName, (counts.get(itemName) || 0) + 1);
        continue;
      }
      // Excel 日期对象会被通用解析器改写成不带偏移的墙钟，与文本不可区分。
      // 仅明确保留下偏移的 Excel 字符串、CSV/JSON 原采样文本可进入新证据路径。
      const source = uniqueTime && col.sampledAt !== undefined ? row[col.sampledAt] : undefined;
      const rawTime = typeof source === 'string' &&
        (parsed.kind === 'csv' || parsed.kind === 'json' ||
          (parsed.kind === 'excel' && /(?:Z|[+-]\d\d:\d\d)$/.test(source)));
      records.push({
        ...(rawTime ? { rawSampledAt: source } : {}),
        sampleNo,
        sampledAt,
        testedAt,
        reviewStatus,
        reviewState: normalizeReviewStatus(reviewStatus),
        methodNo,
        itemName,
        fieldCode: m.field_code,
        value: num * (m.scale ?? 1) + (m.offset ?? 0),
        rawValue: num,
        unit,
        analyst: at(row, 'analyst') || null,
        batchNo: at(row, 'batchNo') || null,
        sourceRow: r + 1,
      });
    }

    return {
      format: 'lims-long',
      records,
      unmapped,
      unmappedItemCounts: [...counts.entries()]
        .map(([itemName, count]) => ({ itemName, count }))
        .sort((a, b) => b.count - a.count),
      badRows,
      badRowExamples,
      dataRowCount: parsed.dataRowCount - (exampleRow === null ? 0 : 1),
      incompleteRecords,
      incompleteExamples,
      mixedUnitItems: [...unitsByItem.values()].filter(entry => entry.units.size > 1)
        .map(entry => ({ itemName: entry.itemName, units: [...entry.units.values()] })),
      missingByKey,
      missingMarkers,
      ...(Object.keys(specialValueCounts).length > 0 ? { specialValueCounts } : {}),
      degradedRecords: 0,
    };
  }

  /**
   * ④ 时间范围：**以采样时间为准**（化验值的时间坐标是取样时刻，不是出报告时刻——
   * 与 G4 批次对齐、时序配对的口径必须一致，否则化验时滞会被算进两遍）。
   */
  extractTimeRange(mapped: LimsMappedResult): TimeRange {
    let from: string | null = null;
    let to: string | null = null;
    for (const rec of mapped.records) {
      if (from === null || rec.sampledAt < from) from = rec.sampledAt;
      if (to === null || rec.sampledAt > to) to = rec.sampledAt;
    }
    return { from, to };
  }

  /** ⑤ 导入完整度：项目映射覆盖率 × 行有效率，另报五项齐全度。 */
  getImportedQuality(mapped: LimsMappedResult): LimsImportedQuality {
    const mappedReadings = mapped.records.length;
    const totalReadings = mappedReadings + mapped.unmapped.length;
    const assessable = totalReadings > 0;
    const mappingCoverage = assessable ? mappedReadings / totalReadings : 0;
    const denominator = mapped.format === 'lims-wide' ? Math.max(mapped.dataRowCount, totalReadings + mapped.badRows) : mapped.dataRowCount;
    const rowValidity = denominator > 0 ? Math.max(0, 1 - mapped.badRows / denominator) : 0;
    const parsedRecords = mappedReadings + mapped.unmapped.length + mapped.incompleteRecords;
    const missingTotal = mapped.incompleteRecords + mapped.degradedRecords;
    const completeness = parsedRecords > 0 ? Math.max(0, 1 - missingTotal / parsedRecords) : 0;
    const r2 = (n: number): number => Math.round(n * 100) / 100;
    return {
      qualityScore: assessable ? r2(mappingCoverage * rowValidity) : null,
      assessable,
      mappingCoverage: r2(mappingCoverage),
      rowValidity: r2(rowValidity),
      totalReadings,
      mappedReadings,
      badRows: mapped.badRows,
      fiveFieldCompleteness: r2(completeness),
    };
  }
}

/** 语义列的中文名（错误消息按 UX 公约 #14 说人话，不吐英文键名）。 */
export const CN_LABEL: Record<LimsColumnKey, string> = {
  sampleNo: '样品号',
  sampledAt: '采样时间',
  testedAt: '检测时间',
  reviewStatus: '审核状态',
  methodNo: '检测方法标准号',
  itemName: '化验项目',
  value: '检测值',
  unit: '单位',
  analyst: '化验员',
  batchNo: '批次号',
};

/** 五签名清单（测试与文档共用同一份事实，避免手抄漂移）。 */
export const LIMS_ADAPTER_SIGNATURES = [
  'parseLocalFile',
  'validateSchema',
  'mapFields',
  'extractTimeRange',
  'getImportedQuality',
] as const;

export const limsFileAdapter = new LimsFileAdapter();
