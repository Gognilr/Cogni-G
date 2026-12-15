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
  type ImportedQuality,
  type ParseOptions,
  type ParsedFile,
  type TimeRange,
} from './types';
import { normalizeTimestamp, parseStrictFiniteNumber } from './shared';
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
  errors: string[];
  warnings: string[];
  /** 语义列 → 列下标（未命中的键不出现） */
  columns: Partial<Record<LimsColumnKey, number>>;
  /** 已命中的五项 */
  presentRequired: LimsColumnKey[];
  /** 缺失的五项 */
  missingRequired: LimsColumnKey[];
}

/** 化验项目 → 字段字典编码（由调用方从映射模板/字典载入；适配器不碰数据库）。 */
export interface LabItemMapping {
  field_code: string;
  /** 单位换算线性系数（缺省 1 / 0，与 G1 位号映射同口径） */
  scale?: number;
  offset?: number;
}

export interface LimsMappedResult {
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

  /** ② 语义列识别 + 五项必检（缺列阻断，不猜） */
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
      errors,
      warnings,
      columns,
      presentRequired,
      missingRequired: [...new Set(missingRequired)],
    };
  }

  /** ③ 化验项目 → field_code，产出逐条化验记录（五项随行不丢） */
  mapFields(
    parsed: ParsedFile,
    mappings: Map<string, LabItemMapping>,
    options?: { validation?: LimsSchemaValidation },
  ): LimsMappedResult {
    const validation = options?.validation ?? this.validateSchema(parsed);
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
      const num = parseStrictFiniteNumber(rawValue);
      if (num === null) { noteBad(r, `检测值无法解析: "${rawValue.slice(0, 20)}"`); continue; }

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
    const rowValidity = mapped.dataRowCount > 0 ? Math.max(0, 1 - mapped.badRows / mapped.dataRowCount) : 0;
    const parsedRecords = mappedReadings + mapped.unmapped.length + mapped.incompleteRecords;
    const completeness = parsedRecords > 0 ? Math.max(0, 1 - mapped.incompleteRecords / parsedRecords) : 0;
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
