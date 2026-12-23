/**
 * P4-6 · 参数字典台账 Excel / CSV 解析服务
 *
 * - `.xlsx` 严格通过 `safeXlsxIngestionService` 受限 Worker 摄入（遵守 P0-B 安全边界，不直接调用 XLSX.read/readFile）
 * - `.csv` / `.txt` 复用 `file-adapters/shared` 自动识别 UTF-8(含 BOM) 与 GBK 编码
 * - 旧 `.xls` 按 P0-B 安全策略拒绝并提示另存为 `.xlsx` 或 `.csv`
 * - 支持中英文表头智能别名映射、显式 parseFloat 数值校验与结构化预览输出
 */
import * as path from 'path';
import type { NodeType } from '../repositories/graph-repository';
import { safeXlsxIngestionService } from './safe-xlsx-ingestion-service';
import type { CellValue } from './file-adapters/types';
import { decodeTextBuffer, parseCsvText, readFileWithSha } from './file-adapters/shared';
import { locateHeaderRow } from './file-adapters/read-recipe';

export type DictLedgerCanonicalColumn =
  | 'field_code'
  | 'field_name'
  | 'unit'
  | 'safe_range_min'
  | 'safe_range_max'
  | 'repeatability_r'
  | 'test_method'
  | 'equipment_tag'
  | 'node_type'
  | 'upstream_tag';

export interface DictLedgerRow {
  row_number: number;
  field_code: string;
  field_name: string;
  unit: string | null;
  safe_range_min: number | null;
  safe_range_max: number | null;
  repeatability_r: number | null;
  test_method: string | null;
  equipment_tag: string | null;
  node_type: NodeType;
  upstream_tag: string | null;
  valid: boolean;
  warnings: string[];
}

export interface DictImportPreviewResult {
  file_name: string;
  sheet_name: string | null;
  encoding: string | null;
  header_row_index: number;
  raw_headers: string[];
  mapped_columns: Partial<Record<DictLedgerCanonicalColumn, string>>;
  total_rows: number;
  valid_count: number;
  invalid_count: number;
  warnings: string[];
  items: DictLedgerRow[];
}

const VALID_NODE_TYPES = new Set<NodeType>([
  'reactor',
  'tank',
  'heat-exchanger',
  'pump',
  'valve',
  'sensor',
  'unit',
  'source',
  'sink',
  'sample',
]);

const COLUMN_ALIASES: ReadonlyArray<{
  canonical: DictLedgerCanonicalColumn;
  aliases: readonly string[];
}> = [
  {
    canonical: 'field_code',
    aliases: [
      'field_code', 'fieldcode', 'code', 'tag', 'tag_code', 'tagcode', 'metric_code',
      '位号', '位号tag', '仪表位号', '测点编码', '测点位号', '字段编码', '参数编码', '变量编码', '编码',
    ],
  },
  {
    canonical: 'field_name',
    aliases: [
      'field_name', 'fieldname', 'name', 'metric_name', 'display_name',
      '中文描述', '中文名称', '字段名称', '参数名称', '测点名称', '指标名称', '变量名称', '名称', '描述',
    ],
  },
  {
    canonical: 'unit',
    aliases: ['unit', 'uom', 'eng_unit', '单位', '计量单位', '工程单位'],
  },
  {
    canonical: 'safe_range_min',
    aliases: [
      'safe_range_min', 'saferangemin', 'range_min', 'min_value', 'lower_limit', 'min', 'lo', 'low',
      '安全下限', '安全范围下限', '量程下限', '下限', '最小安全值', '最小值',
    ],
  },
  {
    canonical: 'safe_range_max',
    aliases: [
      'safe_range_max', 'saferangemax', 'range_max', 'max_value', 'upper_limit', 'max', 'hi', 'high',
      '安全上限', '安全范围上限', '量程上限', '上限', '最大安全值', '最大值',
    ],
  },
  {
    canonical: 'repeatability_r',
    aliases: [
      'repeatability_r', 'repeatability', 'lab_r', 'r',
      '重复性', '重复性r', '重复性限', '重复性限r', '方法重复性', '化验重复性',
    ],
  },
  {
    canonical: 'test_method',
    aliases: [
      'test_method', 'testmethod', 'method', 'standard', 'method_code',
      '检测方法', '检测标准', '检测方法标准号', '分析方法', '测试方法', '标准号',
    ],
  },
  {
    canonical: 'equipment_tag',
    aliases: [
      'equipment_tag', 'equipmenttag', 'equipment', 'device_tag', 'device', 'unit_tag', 'node_code', 'node_tag',
      '所属设备', '设备位号', '设备名称', '设备', '所属单元', '所属装置', '所属装置/单元', '装置', '单元', '工段设备',
    ],
  },
  {
    canonical: 'node_type',
    aliases: [
      'node_type', 'nodetype', 'equipment_type', 'device_type', 'unit_type',
      '设备类型', '节点类型', '单元类型', '类型',
    ],
  },
  {
    canonical: 'upstream_tag',
    aliases: [
      'upstream_tag', 'upstreamtag', 'upstream', 'from_tag', 'parent_tag', 'prev_tag', 'source_tag',
      '上游设备', '上游位号', '上游节点', '前置设备', '上游', '来料设备',
    ],
  },
];

function normalizeHeaderToken(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[*＊]/g, '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/[\s\-_/\\:：]+/g, '');
}

/** 识别单个表头文本对应的标准列名；无法识别返回 null。 */
export function matchDictHeaderAlias(rawHeader: unknown): DictLedgerCanonicalColumn | null {
  const token = normalizeHeaderToken(rawHeader);
  if (!token) return null;
  for (const entry of COLUMN_ALIASES) {
    for (const alias of entry.aliases) {
      if (token === normalizeHeaderToken(alias)) {
        return entry.canonical;
      }
    }
  }
  return null;
}

/** 将中英文设备类型归一化为图谱合法 NodeType（默认 'unit'）。 */
export function normalizeNodeType(raw: unknown, fallbackHint?: string | null): NodeType {
  const text = String(raw ?? '').trim().toLowerCase();
  if (VALID_NODE_TYPES.has(text as NodeType)) return text as NodeType;

  const combined = `${text} ${String(fallbackHint ?? '').trim().toLowerCase()}`;
  if (!combined.trim()) return 'unit';

  if (/(source|inlet|进料口|原料口)/.test(combined)) return 'source';
  if (/(sink|outlet|产品口|出料口)/.test(combined)) return 'sink';
  if (/(sample|lab|采样|化验|取样)/.test(combined)) return 'sample';
  if (/(reactor|furnace|kiln|coker|反应|焦化炉|焦炭塔|煅烧炉|加热炉|裂解炉)/.test(combined)) return 'reactor';
  if (/(heat-?exchanger|exchanger|cooler|condenser|reboiler|column|tower|separator|distill|换热|冷却|冷凝|再沸|分馏|精馏|分离)/.test(combined)) {
    return 'heat-exchanger';
  }
  if (/(pump|compressor|blower|泵|压缩机|风机)/.test(combined)) return 'pump';
  if (/(valve|阀)/.test(combined)) return 'valve';
  if (/(tank|vessel|drum|silo|储罐|缓冲罐|罐)/.test(combined)) return 'tank';
  if (/(sensor|meter|gauge|仪表|传感器)/.test(combined)) return 'sensor';
  if (/(feed|raw|进料|原料)/.test(combined)) return 'source';
  if (/(product|finished|出料|产品|成品)/.test(combined)) return 'sink';
  return 'unit';
}

function parseFiniteNumber(raw: unknown): { value: number | null; invalid: boolean } {
  if (raw == null) return { value: null, invalid: false };
  const text = String(raw).trim();
  if (!text) return { value: null, invalid: false };
  const parsed = parseFloat(text);
  if (!Number.isFinite(parsed)) return { value: null, invalid: true };
  return { value: parsed, invalid: false };
}

function trimOrNull(raw: unknown): string | null {
  if (raw == null) return null;
  const text = String(raw).trim();
  return text ? text : null;
}

/**
 * 纯函数：解析二维表格行数组，完成表头智能别名映射与字段级校验。
 * 供 IPC 预览与单元测试共同复用。
 */
export function parseDictLedgerRows(
  rows: readonly (readonly unknown[])[],
  meta?: { fileName?: string; sheetName?: string | null; encoding?: string | null },
): DictImportPreviewResult {
  const fileName = meta?.fileName || 'ledger';
  const warnings: string[] = [];
  if (!Array.isArray(rows) || rows.length === 0) {
    return {
      file_name: fileName,
      sheet_name: meta?.sheetName ?? null,
      encoding: meta?.encoding ?? null,
      header_row_index: 0,
      raw_headers: [],
      mapped_columns: {},
      total_rows: 0,
      valid_count: 0,
      invalid_count: 0,
      warnings: ['文件为空，未读取到任何数据行'],
      items: [],
    };
  }

  // 优先在前 10 行中找能匹配到最多标准别名的行作为表头，兜底使用 locateHeaderRow
  let headerRowIndex = locateHeaderRow(rows as CellValue[][]);
  let bestMatches = 0;
  const scanLimit = Math.min(rows.length, 10);
  for (let i = 0; i < scanLimit; i++) {
    const row = rows[i] || [];
    const matchedSet = new Set<DictLedgerCanonicalColumn>();
    for (const cell of row) {
      const m = matchDictHeaderAlias(cell);
      if (m) matchedSet.add(m);
    }
    if (matchedSet.size > bestMatches) {
      bestMatches = matchedSet.size;
      headerRowIndex = i;
    }
  }

  const headerRow = rows[headerRowIndex] || [];
  const rawHeaders = headerRow.map((c: unknown) => String(c ?? '').trim());
  const colIndexByCanonical = new Map<DictLedgerCanonicalColumn, number>();
  const mappedColumns: Partial<Record<DictLedgerCanonicalColumn, string>> = {};

  for (let colIdx = 0; colIdx < rawHeaders.length; colIdx++) {
    const canonical = matchDictHeaderAlias(rawHeaders[colIdx]);
    if (canonical && !colIndexByCanonical.has(canonical)) {
      colIndexByCanonical.set(canonical, colIdx);
      mappedColumns[canonical] = rawHeaders[colIdx];
    }
  }

  if (!colIndexByCanonical.has('field_code')) {
    warnings.push('未识别到「字段编码 / field_code / 位号」列，请检查表头名称');
  }

  const seenCodes = new Map<string, number>();
  const items: DictLedgerRow[] = [];

  for (let r = headerRowIndex + 1; r < rows.length; r++) {
    const row = rows[r] || [];
    const hasAnyNonEmpty = row.some((cell: unknown) => String(cell ?? '').trim() !== '');
    if (!hasAnyNonEmpty) continue;

    const rowNumber = r + 1; // 1-based 原始行号
    const rowWarnings: string[] = [];

    const readCol = (col: DictLedgerCanonicalColumn): unknown => {
      const idx = colIndexByCanonical.get(col);
      return idx === undefined ? undefined : row[idx];
    };

    const fieldCode = trimOrNull(readCol('field_code'));
    if (!fieldCode) {
      warnings.push(`第 ${rowNumber} 行缺少字段编码，已跳过`);
      continue;
    }

    const fieldName = trimOrNull(readCol('field_name')) || fieldCode;
    const unit = trimOrNull(readCol('unit'));
    const testMethod = trimOrNull(readCol('test_method'));
    const equipmentTag = trimOrNull(readCol('equipment_tag'));
    const upstreamTag = trimOrNull(readCol('upstream_tag'));
    const nodeType = normalizeNodeType(readCol('node_type'), equipmentTag || fieldName);

    const minParsed = parseFiniteNumber(readCol('safe_range_min'));
    if (minParsed.invalid) rowWarnings.push(`第 ${rowNumber} 行安全下限非有效数字，已忽略`);
    const maxParsed = parseFiniteNumber(readCol('safe_range_max'));
    if (maxParsed.invalid) rowWarnings.push(`第 ${rowNumber} 行安全上限非有效数字，已忽略`);

    let valid = true;
    if (minParsed.value != null && maxParsed.value != null && minParsed.value > maxParsed.value) {
      valid = false;
      rowWarnings.push(`第 ${rowNumber} 行（${fieldCode}）安全下限（${minParsed.value}）大于安全上限（${maxParsed.value}）`);
    }

    const repParsed = parseFiniteNumber(readCol('repeatability_r'));
    let repeatabilityR = repParsed.value;
    if (repParsed.invalid) {
      rowWarnings.push(`第 ${rowNumber} 行重复性 r 非有效数字，已忽略`);
    } else if (repeatabilityR != null && repeatabilityR <= 0) {
      rowWarnings.push(`第 ${rowNumber} 行重复性 r 必须大于 0，已忽略`);
      repeatabilityR = null;
    }

    if (seenCodes.has(fieldCode)) {
      const prevIdx = seenCodes.get(fieldCode)!;
      warnings.push(`字段编码 ${fieldCode} 在第 ${rowNumber} 行重复出现，已覆盖前序定义`);
      items[prevIdx] = {
        row_number: rowNumber,
        field_code: fieldCode,
        field_name: fieldName,
        unit,
        safe_range_min: minParsed.value,
        safe_range_max: maxParsed.value,
        repeatability_r: repeatabilityR,
        test_method: testMethod,
        equipment_tag: equipmentTag,
        node_type: nodeType,
        upstream_tag: upstreamTag,
        valid,
        warnings: rowWarnings,
      };
    } else {
      seenCodes.set(fieldCode, items.length);
      items.push({
        row_number: rowNumber,
        field_code: fieldCode,
        field_name: fieldName,
        unit,
        safe_range_min: minParsed.value,
        safe_range_max: maxParsed.value,
        repeatability_r: repeatabilityR,
        test_method: testMethod,
        equipment_tag: equipmentTag,
        node_type: nodeType,
        upstream_tag: upstreamTag,
        valid,
        warnings: rowWarnings,
      });
    }

    for (const w of rowWarnings) warnings.push(w);
  }

  const validCount = items.filter(it => it.valid).length;
  return {
    file_name: fileName,
    sheet_name: meta?.sheetName ?? null,
    encoding: meta?.encoding ?? null,
    header_row_index: headerRowIndex,
    raw_headers: rawHeaders,
    mapped_columns: mappedColumns,
    total_rows: items.length,
    valid_count: validCount,
    invalid_count: items.length - validCount,
    warnings,
    items,
  };
}

/**
 * 读取本地 `.xlsx` 或 `.csv` 字典台账文件并返回结构化预览（不写库）。
 */
export async function parseDictLedgerFile(filePath: string): Promise<DictImportPreviewResult> {
  const ext = path.extname(filePath).toLowerCase();
  const fileName = path.basename(filePath);

  if (ext === '.xls') {
    throw new Error('基于安全基线（P0-B），旧版 .xls 二进制格式已禁用，请先在 Excel 中另存为 .xlsx 或 .csv 后再导入');
  }

  if (ext === '.xlsx') {
    const parsed = await safeXlsxIngestionService.parseFile(filePath, {
      maxRows: 5_000,
      maxColumns: 64,
      maxCells: 100_000,
    });
    const sheet = parsed.sheets[0];
    if (!sheet) {
      throw new Error('工作簿中未找到可读取的工作表');
    }
    return parseDictLedgerRows(sheet.rows, {
      fileName: parsed.fileName,
      sheetName: sheet.name,
      encoding: 'xlsx',
    });
  }

  if (ext === '.csv' || ext === '.txt') {
    const whole = readFileWithSha(filePath);
    const decoded = decodeTextBuffer(whole.buffer);
    const csv = parseCsvText(decoded.text, 5_000);
    return parseDictLedgerRows(csv.rows, {
      fileName,
      sheetName: null,
      encoding: decoded.encoding,
    });
  }

  throw new Error(`不支持的文件格式：${ext || '未知'}，仅支持 .xlsx 或 .csv`);
}
