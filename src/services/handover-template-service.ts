/**
 * V6.0 G7 · 试点数据交接模板生成与识别。
 *
 * 模板的业务表头以 docs/V6.0/交接模板包 v1 为基线；运行时只以
 * field_dictionary 作为字段元数据来源，绝不另建工业字段真相源。
 * 这是语义层服务，不加入 file-adapters 的按扩展名注册表：同为 .xlsx 的
 * 普通 DCS/LIMS 文件仍由既有 Excel/LIMS 适配器处理。
 */
import * as crypto from 'crypto';
import { semanticHashRef } from '../shared/contracts/canonical-hash';
import * as fs from 'fs';
import * as path from 'path';
import * as XLSX from 'xlsx';
import { excelFileAdapter } from './file-adapters/excel-adapter';
import type { ParsedFile } from './file-adapters/types';

export interface DictionaryFieldReference {
  field_code: string;
  field_name: string;
  unit: string | null;
  field_category: string | null;
  precision_abs: number | null;
  test_method: string | null;
}

export interface HandoverTemplateDefinition {
  id: string;
  fileName: string;
  title: string;
  headers: readonly string[];
  example: readonly (string | number)[];
  referenceCategories: readonly string[];
}

export interface HandoverImportPlan {
  recognized: boolean;
  templateId: string | null;
  headerSignature: string;
  /** 对应模板的源列下标 → 稳定业务键；命中时无需用户手工映射。 */
  zeroMappings: { sourceHeader: string; sourceIndex: number; canonicalKey: string }[];
  errors: string[];
}

const DECLARATION_ROW = ['整理人：', '', '整理日期：', '', '数据覆盖起：', '', '数据覆盖止：'];
const INSTRUCTION = '填写说明：黄色单元格为必填登记信息；表头带 * 的列为必填列；第 5 行灰色斜体为示例行（正式数据请从第 6 行起填写，交付时保留示例行即可）；详见「填表说明」工作表。';

/** v1 基线：表头、顺序和必填标记必须稳定，识别签名据此生成。 */
export const HANDOVER_TEMPLATE_DEFINITIONS: readonly HandoverTemplateDefinition[] = [
  { id: 'tag-register', fileName: '01_位号台账.xlsx', title: '针状焦试点数据交接模板 v1.0 ｜ 位号台账（DCS 测点清单）', headers: ['位号Tag*', '中文描述*', '所属装置/单元', '测点类型*', '单位*', '量程下限', '量程上限', '仪表精度(±)*', '检定有效期至', '备注'], example: ['TIC-1101', '焦化炉出口温度', '焦化单元', '温度', '℃', 0, 600, 0.5, '2026-12-31', '关键控制点'], referenceCategories: ['process'] },
  { id: 'material-lots', fileName: '02_原料采购批次台账.xlsx', title: '针状焦试点数据交接模板 v1.0 ｜ 原料采购批次台账', headers: ['采购批次号*', '原料名称*', '供应商编码*', '到货日期*', '数量*', '数量单位*', '进罐号*', '随行质检单号', '备注'], example: ['RM-2025-031', '催化油浆', 'S01', '2025-03-12', 1850, 't', 'T-201', 'QC-8842', ''], referenceCategories: ['raw_material'] },
  { id: 'raw-lab', fileName: '03_原料化验记录.xlsx', title: '针状焦试点数据交接模板 v1.0 ｜ 原料化验记录（一行一个化验项目）', headers: ['化验单号*', '采购批次号*', '采样日期*', '化验完成日期*', '化验项目*', '检测值*', '单位*', '检测方法标准号*', '方法再现性(±)', '审核状态*', '化验员', '备注'], example: ['LAB-25-0412', 'RM-2025-031', '2025-03-13', '2025-03-14', '喹啉不溶物QI', 0.08, '%', 'SH/T 0509', 0.02, '已审核', 'L03', ''], referenceCategories: ['raw_material'] },
  { id: 'blending', fileName: '04_掺混记录.xlsx', title: '针状焦试点数据交接模板 v1.0 ｜ 掺混记录（一行一个组分）', headers: ['掺混批次号*', '掺混日期*', '组分采购批次号*', '组分数量*', '单位*', '掺混比例(%)', '目标罐号*', '备注'], example: ['BL-2025-012', '2025-03-15', 'RM-2025-031', 1200, 't', 65, 'T-305', ''], referenceCategories: ['raw_material'] },
  { id: 'operation-cycles', fileName: '05_焦炭塔切塔时间表.xlsx', title: '针状焦试点数据交接模板 v1.0 ｜ 焦炭塔切塔时间表（生产周期记录）', headers: ['塔号*', '周期序号*', '周期类型*', '开始时间*', '结束时间*', '对应掺混批次号', '备注'], example: ['C-101A', 87, '生焦', '2025-03-16 06:30', '2025-03-17 06:30', 'BL-2025-012', ''], referenceCategories: ['process'] },
  { id: 'batch-links', fileName: '06_批号对应表.xlsx', title: '针状焦试点数据交接模板 v1.0 ｜ 批号对应表（生焦 ↔ 塔周期 ↔ 煅烧 ↔ 产品）', headers: ['生焦批号*', '塔号*', '周期序号*', '煅烧批号', '煅烧炉号', '煅烧开始时间', '煅烧结束时间', '最终产品批号', '产品牌号', '对应关系确认人*', '备注'], example: ['GC-2025-045', 'C-101A', 87, 'DS-2025-021', 'R-1', '2025-03-20 08:00', '2025-03-22 16:00', 'NC-2025-018', 'NC-1级', 'W02', ''], referenceCategories: ['product'] },
  { id: 'product-lab', fileName: '07_产品化验记录.xlsx', title: '针状焦试点数据交接模板 v1.0 ｜ 产品化验记录（生焦/煅后焦，一行一个化验项目）', headers: ['化验单号*', '批号*', '批号类型*', '采样时间*', '化验完成时间*', '化验项目*', '检测值*', '单位*', '检测方法标准号*', '审核状态*', '化验员', '备注'], example: ['LAB-25-0688', 'DS-2025-021', '煅后焦', '2025-03-22 18:00', '2025-03-24 10:00', 'CTE热膨胀系数', 1.05, '×10⁻⁶/℃', '企业内控方法', '已审核', 'L05', 'CTE区间(100-400℃)'], referenceCategories: ['product', 'intermediate'] },
  { id: 'yield', fileName: '08_产量与收率记录.xlsx', title: '针状焦试点数据交接模板 v1.0 ｜ 产量与收率记录', headers: ['统计期间起*', '统计期间止*', '统计口径*', '关联批号', '项目*', '数量*', '单位*', '数据来源*', '备注'], example: ['2025-03-16', '2025-03-17', '批次', 'GC-2025-045', '生焦产量', 412.5, 't', '计量表', ''], referenceCategories: ['product', 'process'] },
  { id: 'energy', fileName: '09_能源消耗记录.xlsx', title: '针状焦试点数据交接模板 v1.0 ｜ 能源消耗记录', headers: ['统计期间起*', '统计期间止*', '能源介质*', '消耗量*', '单位*', '热值', '热值单位', '计量方式*', '分摊规则说明', '备注'], example: ['2025-03-01', '2025-03-31', '燃料气', 286.4, 'km³(标)', 35.5, 'MJ/m³', '装置独立计量', '', ''], referenceCategories: ['process'] },
  { id: 'prices', fileName: '10_价格表.xlsx', title: '针状焦试点数据交接模板 v1.0 ｜ 价格表（价格快照，非财务账）', headers: ['品名*', '品类*', '单价*', '计价单位*', '生效日期起*', '生效日期止*', '价格性质*', '备注'], example: ['针状焦NC-1', '产品', 8600, '元/t', '2025-01-01', '2025-06-30', '销售结算价', ''], referenceCategories: ['raw_material', 'product'] },
] as const;

function normalizeHeader(header: unknown): string {
  return String(header ?? '').trim().replace(/\*/g, '').replace(/\s+/g, ' ').toLowerCase();
}

function canonicalKey(header: string): string {
  return normalizeHeader(header).replace(/[^a-z0-9\u4e00-\u9fff]+/g, '_').replace(/^_+|_+$/g, '');
}

export function computeHandoverHeaderSignature(headers: readonly unknown[]): string {
  const normalized = headers.map(normalizeHeader).filter(Boolean).sort();
  return semanticHashRef('handover.template-header-signature', normalized);
}

const AVAILABLE_TEMPLATE_IDS = new Set(['tag-register', 'material-lots', 'raw-lab', 'operation-cycles', 'batch-links', 'product-lab']);
const AVAILABLE_HANDOVER_TEMPLATES = HANDOVER_TEMPLATE_DEFINITIONS.filter(definition => AVAILABLE_TEMPLATE_IDS.has(definition.id));

/** 只有工作簿原位的完整模板示例才跳过，保留用户覆盖第 5 行时填写的数据。 */
export function retainedHandoverExampleRow(parsed: ParsedFile, templateIds: readonly string[]): number | null {
  if (parsed.kind !== 'excel' || parsed.headerRowIndex !== 3 || !parsed.rows[4]) return null;
  const signature = computeHandoverHeaderSignature(parsed.header);
  const definition = AVAILABLE_HANDOVER_TEMPLATES.find(item => templateIds.includes(item.id)
    && computeHandoverHeaderSignature(item.headers) === signature);
  if (!definition) return null;
  const headerIndexes = new Map(parsed.header.map((header, index) => [normalizeHeader(header), index]));
  return definition.headers.every((header, index) => {
    const column = headerIndexes.get(normalizeHeader(header));
    return column !== undefined && String(parsed.rows[4][column] ?? '').trim() === String(definition.example[index]).trim();
  }) ? 4 : null;
}

export class HandoverTemplateService {
  listDefinitions(): readonly HandoverTemplateDefinition[] { return AVAILABLE_HANDOVER_TEMPLATES; }

  loadDictionaryReferences(): DictionaryFieldReference[] {
    // 延迟加载：模板定义/生成可在纯本地离线校验中复用；实际系统调用时仍只从主库字典取数。
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { getDatabase } = require('../main/database') as typeof import('../main/database');
    return getDatabase().prepare(`SELECT field_code, field_name, unit, field_category, precision_abs, test_method
      FROM field_dictionary ORDER BY field_category, field_code`).all() as DictionaryFieldReference[];
  }

  /** 生成可正式导入的模板，每张附有当前字段字典的只读参考。 */
  generateAll(outputDirectory: string, fields = this.loadDictionaryReferences()): { files: string[]; fieldReferenceCount: number } {
    fs.mkdirSync(outputDirectory, { recursive: true });
    const files = this.listDefinitions().map(definition => {
      const target = path.join(outputDirectory, definition.fileName);
      XLSX.writeFile(this.createWorkbook(definition, fields), target);
      return target;
    });
    return { files, fieldReferenceCount: fields.length };
  }

  createWorkbook(definition: HandoverTemplateDefinition, fields: readonly DictionaryFieldReference[]): XLSX.WorkBook {
    const width = definition.headers.length;
    // V6.7 J19：表宽必须容得下登记行的**最后一个值格**。
    // 模板 05 的表头只有 7 列，而登记行第 7 格正好是「数据覆盖止：」这个标签本身——
    // 于是这个必填登记项在模板里**根本没有可填的单元格**；客户往右边一格填了，
    // Excel 用域变成 8 列，导入侧又按 7 列判定"列数异常"整份拒收。
    const sheetWidth = Math.max(width, DECLARATION_ROW.length + 1);
    const rows: (string | number)[][] = [
      [definition.title.replace('针状焦试点数据交接模板 v1.0', '工厂数据交接模板 v1.0')],
      pad(DECLARATION_ROW, sheetWidth),
      [INSTRUCTION],
      [...definition.headers],
      [...definition.example],
      Array(width).fill(''),
    ];
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: width - 1 } }, { s: { r: 2, c: 0 }, e: { r: 2, c: width - 1 } }];
    ws['!cols'] = definition.headers.map(h => ({ wch: Math.max(12, Math.min(26, String(h).length + 4)) }));
    ws['!freeze'] = { xSplit: 0, ySplit: 4 } as XLSX.WorkSheet['!freeze'];

    const references = fields.filter(f => definition.referenceCategories.includes(String(f.field_category || '')));
    const refRows: (string | number)[][] = [
      ['系统字段参考（只读，由当前 field_dictionary 动态生成；填报时使用字段名称和单位，不修改主表表头）'],
      ['field_code', '字段名称', '单位', '类别', '仪表/方法精度(±)', '检测方法'],
      ...references.map(f => [f.field_code, f.field_name, f.unit || '', f.field_category || '', f.precision_abs ?? '', f.test_method || '']),
    ];
    const refWs = XLSX.utils.aoa_to_sheet(refRows);
    refWs['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 5 } }];
    refWs['!cols'] = [18, 24, 14, 16, 20, 20].map(wch => ({ wch }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '填报数据');
    XLSX.utils.book_append_sheet(wb, refWs, '系统字段参考');
    return wb;
  }

  /**
   * 表头签名严格匹配时返回零映射计划。导入写库由 G3/G4/G5p 各自负责；
   * 本服务仅提供统一识别与列语义接线，避免为模板另起导入真相源。
   */
  async recognizeFile(filePath: string): Promise<HandoverImportPlan> {
    const parsed = await excelFileAdapter.parseLocalFile(filePath);
    const signature = computeHandoverHeaderSignature(parsed.header);
    const definition = HANDOVER_TEMPLATE_DEFINITIONS.find(d => computeHandoverHeaderSignature(d.headers) === signature);
    if (!definition) return { recognized: false, templateId: null, headerSignature: signature, zeroMappings: [], errors: ['未识别为交接模板包 v1 表头；请使用系统生成模板或按基线表头整理。'] };
    return {
      recognized: true,
      templateId: definition.id,
      headerSignature: signature,
      zeroMappings: definition.headers.map((header, sourceIndex) => ({ sourceHeader: header, sourceIndex, canonicalKey: canonicalKey(header) })),
      errors: [],
    };
  }
}

function pad(source: readonly string[], width: number): string[] {
  return [...source, ...Array(Math.max(0, width - source.length)).fill('')];
}

export const handoverTemplateService = new HandoverTemplateService();
