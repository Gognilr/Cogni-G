/**
 * V6.0 G3 · MES/ERP 离线导出语义适配器。
 *
 * 只委托 G1 的 CSV/Excel/JSON 本地解析器，绝不连接 MES/ERP；本类只把四类
 * 人工导出表解释为可供 G4/F2/J1 后续消费的记录。价格账套尚未有 J1 的权威表，
 * 因此本适配器不越权落库，避免制造平行经济真相源。
 */
import {
  resolveAdapter, normalizeTimestamp, type ParseOptions, type ParsedFile, type TimeRange,
  type ImportedQuality, FileAdapterError, parseStrictFiniteNumber,
} from './index';

export type MesErpExportKind = 'material_lot' | 'purchase_price' | 'production_output' | 'settlement_price';
type ColumnKey = 'lotNo' | 'materialCode' | 'materialName' | 'supplier' | 'receivedAt' | 'quantity' | 'unit' | 'batchNo' | 'processCode' | 'productCode' | 'producedAt' | 'price' | 'currency' | 'effectiveAt';

const ALIASES: Record<ColumnKey, readonly string[]> = {
  lotNo: ['原料批次号', '采购批次号', '批次号', 'lot_no', 'lotno'],
  materialCode: ['原料编码', '物料编码', 'material_code', 'materialcode'],
  materialName: ['原料名称', '物料名称', 'material_name', 'materialname'],
  supplier: ['供应商', '供应商编码', 'supplier', 'supplier_id'],
  receivedAt: ['到货日期', '入厂日期', 'received_at', 'receivedat'],
  quantity: ['数量', '到货数量', '产量', 'quantity', 'output_quantity'],
  unit: ['单位', '计量单位', 'unit'],
  batchNo: ['生产批次号', '产品批次号', '批次号', 'batch_no', 'batchno'],
  processCode: ['工艺编码', '装置编码', 'process_code', 'processcode'],
  productCode: ['产品编码', '产品名称', 'product_code', 'productcode'],
  producedAt: ['生产日期', '产出时间', '生产结束时间', 'produced_at', 'producedat'],
  price: ['采购单价', '结算单价', '单价', 'price', 'unit_price'],
  currency: ['币种', 'currency'],
  effectiveAt: ['生效日期', '结算日期', '价格日期', 'effective_at', 'effectiveat'],
};

const REQUIRED: Record<MesErpExportKind, readonly ColumnKey[]> = {
  material_lot: ['lotNo', 'materialCode', 'materialName', 'quantity', 'unit'],
  purchase_price: ['lotNo', 'materialCode', 'price', 'currency'],
  production_output: ['batchNo', 'processCode', 'productCode', 'quantity', 'unit'],
  settlement_price: ['productCode', 'price', 'currency'],
};

export interface MesErpSchemaValidation { ok: boolean; exportKind: MesErpExportKind; columns: Partial<Record<ColumnKey, number>>; errors: string[]; warnings: string[]; }
export interface MesErpRecord { exportKind: MesErpExportKind; sourceRow: number; recordId: string; values: Record<string, string | number | null>; timestamp: string | null; }
export interface MesErpMappedResult { exportKind: MesErpExportKind; records: MesErpRecord[]; badRows: number; badRowExamples: string[]; dataRowCount: number; }

const norm = (s: unknown): string => String(s ?? '').trim().toLowerCase().replace(/[\s_\-（）()]/g, '');
function matchColumns(header: string[]): Partial<Record<ColumnKey, number>> {
  const out: Partial<Record<ColumnKey, number>> = {};
  for (const key of Object.keys(ALIASES) as ColumnKey[]) {
    const aliases = ALIASES[key].map(norm);
    const idx = header.findIndex(h => aliases.includes(norm(h)));
    if (idx >= 0) out[key] = idx;
  }
  return out;
}
function text(row: (string | number | null)[], idx: number | undefined): string { return idx == null ? '' : String(row[idx] ?? '').trim(); }

export class MesErpFileAdapter {
  async parseLocalFile(filePath: string, options?: ParseOptions): Promise<ParsedFile> { return resolveAdapter(filePath).parseLocalFile(filePath, options); }
  validateSchema(parsed: ParsedFile, exportKind: MesErpExportKind): MesErpSchemaValidation {
    const columns = matchColumns(parsed.header); const errors: string[] = [];
    for (const key of REQUIRED[exportKind]) if (columns[key] == null) errors.push(`缺少${label(key)}列（仅接受本地 MES/ERP 导出文件）`);
    if (parsed.dataRowCount < 1) errors.push('文件不含数据行');
    return { ok: errors.length === 0, exportKind, columns, errors, warnings: parsed.truncated ? ['文件已按读取上限截断'] : [] };
  }
  mapFields(parsed: ParsedFile, validation: MesErpSchemaValidation): MesErpMappedResult {
    if (!validation.ok) throw new FileAdapterError('SCHEMA_INVALID', validation.errors.join('；'));
    const records: MesErpRecord[] = []; const badRowExamples: string[] = []; let badRows = 0;
    for (let r = parsed.headerRowIndex + 1; r < parsed.rows.length; r++) {
      const row = parsed.rows[r]; const c = validation.columns; const quantityRaw = text(row, c.quantity); const priceRaw = text(row, c.price);
      const numKey = validation.exportKind === 'purchase_price' || validation.exportKind === 'settlement_price' ? 'price' : 'quantity';
      const raw = numKey === 'price' ? priceRaw : quantityRaw; const n = parseStrictFiniteNumber(raw);
      if (n === null) { badRows++; if (badRowExamples.length < 20) badRowExamples.push(`第 ${r + 1} 行: ${numKey === 'price' ? '单价' : '数量'}不是合法数值`); continue; }
      const id = text(row, c.lotNo) || text(row, c.batchNo) || text(row, c.productCode);
      if (!id) { badRows++; if (badRowExamples.length < 20) badRowExamples.push(`第 ${r + 1} 行: 缺少批次或产品标识`); continue; }
      const values: Record<string, string | number | null> = { record_id: id, quantity: numKey === 'quantity' ? n : null, price: numKey === 'price' ? n : null };
      for (const k of Object.keys(c) as ColumnKey[]) values[k] = text(row, c[k]) || null;
      const timestamp = normalizeTimestamp(text(row, c.receivedAt) || text(row, c.producedAt) || text(row, c.effectiveAt));
      records.push({ exportKind: validation.exportKind, sourceRow: r + 1, recordId: id, values, timestamp });
    }
    return { exportKind: validation.exportKind, records, badRows, badRowExamples, dataRowCount: parsed.dataRowCount };
  }
  extractTimeRange(mapped: MesErpMappedResult): TimeRange { const times = mapped.records.map(r => r.timestamp).filter((x): x is string => !!x).sort(); return { from: times[0] ?? null, to: times[times.length - 1] ?? null }; }
  getImportedQuality(mapped: MesErpMappedResult): ImportedQuality { const valid = mapped.records.length; const total = valid + mapped.badRows; const assessable = valid > 0; const score = total ? Math.round(valid / total * 100) / 100 : 0; return { qualityScore: assessable ? score : null, assessable, mappingCoverage: assessable ? 1 : 0, rowValidity: score, totalReadings: total, mappedReadings: valid, badRows: mapped.badRows }; }
}
const label = (key: ColumnKey): string => ({ lotNo: '原料批次号', materialCode: '原料编码', materialName: '原料名称', supplier: '供应商', receivedAt: '到货日期', quantity: '数量', unit: '单位', batchNo: '生产批次号', processCode: '工艺编码', productCode: '产品编码', producedAt: '生产日期', price: '单价', currency: '币种', effectiveAt: '价格日期' }[key]);
export const MES_ERP_ADAPTER_SIGNATURES = ['parseLocalFile', 'validateSchema', 'mapFields', 'extractTimeRange', 'getImportedQuality'] as const;
export const mesErpFileAdapter = new MesErpFileAdapter();
