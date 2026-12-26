/**
 * V6.0 G1 · 文件适配器注册表（唯一解析入口）
 *
 * 一切离线导入都必须经 resolveAdapter() 取得适配器，再按五签名顺序调用：
 *   parseLocalFile → validateSchema → mapFields → extractTimeRange → getImportedQuality
 * 新增文件类型 = 在 FILE_ADAPTERS 里加一个实现；**禁止另起平行导入路径**（全局裁定 5）。
 */

import * as path from 'path';
import { FileAdapterError, type FileAdapter, type FileAdapterKind } from './types';
import { csvFileAdapter } from './csv-adapter';
import { excelFileAdapter } from './excel-adapter';
import { jsonFileAdapter } from './json-adapter';

export * from './types';
export {
  normalizeTimestamp,
  parseIndustrialValue,
  isIndustrialSpecialValue,
  parseStrictFiniteNumber,
  parseNumericDetail,
  detectCsvDelimiter,
  parseCsvLine,
  parseCsvText,
  sniffXlsBufferKind,
  describeXlsMagicIssue,
  readFileWithSha,
  analyzeHeaderRow,
  detectHeaderRow,
  inferLayout,
  validateTableSchema,
  mapTableFields,
  extractTimeRangeOf,
  computeImportedQuality,
  type CsvDelimiter,
  type NumericParseDetail,
  type HeaderCandidate,
  type HeaderDetectionResult,
  type XlsMagicKind,
} from './shared';
export { CsvFileAdapter, csvFileAdapter } from './csv-adapter';
export { ExcelFileAdapter, excelFileAdapter } from './excel-adapter';
export { JsonFileAdapter, jsonFileAdapter } from './json-adapter';
export {
  MesErpFileAdapter, mesErpFileAdapter, MES_ERP_ADAPTER_SIGNATURES,
  type MesErpExportKind, type MesErpSchemaValidation, type MesErpMappedResult, type MesErpRecord,
} from './mes-erp-adapter';
// G2：LIMS 是**语义层**适配器（解析委托给上面三个格式适配器再做化验语义识别），
// 故不进 FILE_ADAPTERS——那是按扩展名解析的格式注册表，放进去会与 Excel/CSV 抢 .xlsx/.csv。
export {
  LimsFileAdapter, limsFileAdapter, LIMS_ADAPTER_SIGNATURES, LIMS_HEADER_ALIASES,
  LIMS_REQUIRED_KEYS, LIMS_VALUE_KEYS, normalizeReviewStatus, CN_LABEL as LIMS_CN_LABEL,
  type LimsColumnKey, type LimsReviewState, type LimsTableFormat,
  type LimsMissingMarkerKind, type LimsMissingMarker, type LimsWideMetricColumn,
  type LabRecord, type LabItemMapping,
  type LimsMappedResult, type LimsSchemaValidation, type LimsImportedQuality,
} from './lims-adapter';

/** 全部已注册适配器（顺序即匹配优先级） */
export const FILE_ADAPTERS: readonly FileAdapter[] = [csvFileAdapter, excelFileAdapter, jsonFileAdapter];

/** 五签名清单——测试与文档共用同一份事实（避免手抄漂移） */
export const FILE_ADAPTER_SIGNATURES = [
  'parseLocalFile',
  'validateSchema',
  'mapFields',
  'extractTimeRange',
  'getImportedQuality',
] as const;

/** 支持的扩展名（去重，供文件选择对话框过滤器使用） */
export function supportedExtensions(): string[] {
  const out: string[] = [];
  for (const a of FILE_ADAPTERS) for (const e of a.extensions) if (!out.includes(e)) out.push(e);
  return out;
}

/** 按文件路径解析适配器；不支持的扩展名阻断式报错（不猜格式）。 */
export function resolveAdapter(filePath: string, kind?: FileAdapterKind): FileAdapter {
  if (kind) {
    const forced = FILE_ADAPTERS.find(a => a.kind === kind);
    if (!forced) throw new FileAdapterError('ADAPTER_NOT_FOUND', `未注册的适配器类型：${kind}`);
    return forced;
  }
  const hit = FILE_ADAPTERS.find(a => a.supports(filePath));
  if (!hit) {
    throw new FileAdapterError(
      'UNSUPPORTED_FILE_TYPE',
      `不支持的文件类型：${path.extname(filePath) || '(无扩展名)'}；仅支持 ${supportedExtensions().join(' / ')}`,
    );
  }
  return hit;
}
