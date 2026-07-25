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
import * as crypto from 'crypto';
import * as path from 'path';
import { getDatabase } from '../main/database';
import { mlBridgeService } from './ml-bridge-service';
import { validateIndustrialDataContract, type IndustrialDataContract, type IndustrialDataContractInput } from './industrial-data-contract-service';
import { normalizeSourceDeclaration, writeImportReceipt } from './import-receipt-service';
import { normalizeTimestamp } from './file-adapters';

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
  fieldValues: { field_code: string; value: number }[];
  sampledAt: string | null;
  samplePoint: string | null;
  failures: { field_code: string; reason: string }[];
}

// ── 辅助函数 ──────────────────────────────────────────────────────────────────

/** Excel 列字母转 1-based 数字索引 (A→1, Z→26, AA→27) */
function colLetterToIndex(col: string): number {
  let n = 0;
  for (const ch of col.toUpperCase()) {
    n = n * 26 + (ch.charCodeAt(0) - 64);
  }
  return n;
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

    const fieldValues: { field_code: string; value: number }[] = [];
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
        fieldValues.push({ field_code: m.field_code, value: val });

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
              fieldValues.push({ field_code: m.field_code, value: val });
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
   * 将化验值写入已有任务的指标行（UPDATE WHERE task_id + field_code）。
   * 三张任务表依次尝试：原料检验 → 工艺参数 → 产品质量。
   * 返回写入成功字段数和未在任务中找到的字段列表（未找到的不写入，不报错）。
   */
  writeToTask(
    taskId: number,
    fieldValues: { field_code: string; value: number }[],
    sampledAt: string | null,
    dataContract?: IndustrialDataContractInput,
  ): { written: number; notFound: string[]; dataContract: IndustrialDataContract } {
    const contract = validateIndustrialDataContract(dataContract as IndustrialDataContractInput, 'lab_report', sampledAt || '', `${taskId}:${fieldValues.map(v => v.field_code).sort().join(',')}:${sampledAt || ''}`);
    const db = getDatabase();
    let written = 0;
    const notFound: string[] = [];

    db.transaction(() => {
      for (const fv of fieldValues) {
        const sat = sampledAt ?? null;

        // 原料检验指标
        let r = db.prepare(`
          UPDATE task_raw_material_metric_values
             SET value_number = ?, data_source = 'lab_report', sampled_at = ?
           WHERE task_id = ? AND field_code = ?
        `).run(fv.value, sat, taskId, fv.field_code);
        if (r.changes > 0) { written++; continue; }

        // 工艺参数（写入 actual_value）
        r = db.prepare(`
          UPDATE task_process_metric_values
             SET actual_value = ?, data_source = 'lab_report', sampled_at = ?
           WHERE task_id = ? AND field_code = ?
        `).run(fv.value, sat, taskId, fv.field_code);
        if (r.changes > 0) { written++; continue; }

        // 产品质量结果
        r = db.prepare(`
          UPDATE task_product_result_values
             SET actual_value_number = ?, data_source = 'lab_report', sampled_at = ?
           WHERE task_id = ? AND field_code = ?
        `).run(fv.value, sat, taskId, fv.field_code);
        if (r.changes > 0) { written++; continue; }

        notFound.push(fv.field_code);
      }
    })();

    return { written, notFound, dataContract: contract };
  }

  /**
   * 将化验值写入 historian_samples（field_code 维度，供 P0-D3 化验配对）。
   * 自动创建一条 lab_report 类型的批次记录（file_sha256 含时间戳保证不重复）。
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
  ): { batchId: number; count: number; dataContract: IndustrialDataContract } {
    const contract = validateIndustrialDataContract(dataContract as IndustrialDataContractInput, 'lab_report', sampledAt || '', `${origFilePath}:${templateId || ''}:${sampledAt || ''}`);
    // G1：采样时间与历史库同口径归一（本地 ISO），使化验值可与 historian_samples 直接配对；
    // 锚点文本无法解析时保留原文（宁可留下可追问的原始值，也不静默改写成"现在"）。
    const now = normalizeTimestamp(sampledAt) ?? sampledAt ?? new Date().toISOString().slice(0, 19);
    // G1：化验链路与历史库链路同一道来源声明门——缺具名声明人即阻断，绝不写"化验报告导入"占位
    const declaration = normalizeSourceDeclaration({ sourceDeclaredBy: operatorName, operatorName });
    // 伪 SHA256：lab_report 前缀 + 文件名 + 毫秒时间戳 → 永不与历史文件 SHA256 冲突。
    // （同一化验报告可合法地为多个任务重复取值，故不能用文件内容 SHA 做 UNIQUE 判重；
    //   G2 LIMS 适配器会把真实文件 SHA 一并纳入回执。）
    const pseudoSha = crypto.createHash('sha256')
      .update(`lab_report:${origFilePath}:${Date.now()}`)
      .digest('hex');

    // G1：化验写历史库同样走统一回执入口，补齐既有缺项（时间范围/导入人）
    const batchId = writeImportReceipt({
      fileName: path.basename(origFilePath),
      fileSha256: pseudoSha,
      rowCount: fieldValues.length,
      timeFrom: now,
      timeTo: now,
      status: 'imported',
      importedBy: declaration.declaredBy,
      templateId: templateId ?? null,
      templateName: templateName ?? null,
      sourceDeclaredBy: declaration.declaredBy,
      sourceDeclaredAt: declaration.declaredAt,
    });
    const db = getDatabase();

    let count = 0;
    const stmt = db.prepare(`
      INSERT OR IGNORE INTO historian_samples (batch_id, field_code, sampled_at, value)
      VALUES (?, ?, ?, ?)
    `);
    db.transaction(() => {
      for (const fv of fieldValues) {
        stmt.run(batchId, fv.field_code, now, fv.value);
        count++;
      }
    })();

    return { batchId, count, dataContract: contract };
  }
}

export const labReportService = new LabReportService();
