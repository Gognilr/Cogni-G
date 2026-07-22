/**
 * P0-B1：历史数据离线文件导入网关（核心能力提升总体开发方案 · 全方案性价比之王）
 *
 * 职责链：DCS 历史站人工导出的 CSV/Excel（U 盘摆渡）
 *   → 文件解析（宽表/长表两种布局）
 *   → 位号映射（historian_tag_mappings，含线性单位换算）
 *   → 批量入库（historian_samples，UNIQUE 幂等去重；SHA256 防同文件重复导入）
 *   → 稳态窗识别（MAD 尺度化滑窗线性回归，量纲无关判据）
 *   → 候选确认（生成 ML 训练样本 / 生成 draft 任务）
 *
 * 设计约束：
 * - 单文件上限 50 万数据行（超出阻断报错，提示分文件导出）
 * - 批量写入按 1 万行一批事务，避免单一巨事务锁库
 * - 未映射位号的行存入 historian_unmapped_rows（不静默丢弃），补录映射后可
 *   "仅重跑映射"二次入库（同文件 SHA 重导被 UNIQUE 阻断的替代通道）
 * - 时间戳统一规范化为本地 ISO（YYYY-MM-DDTHH:mm:ss，不做时区换算——DCS 导出
 *   即本地时间，全链路同一规范化路径保证可比性）
 */

import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { getDatabase } from '../main/database';
import { mlBridgeService } from './ml-bridge-service';
import { graphRepository } from '../repositories/graph-repository';
import { batchTraceService } from './batch-trace-service';
import { validateIndustrialDataContract, type IndustrialDataContract, type IndustrialDataContractInput } from './industrial-data-contract-service';
import type { ServiceMessageItem } from './service-messages';

// ── 类型 ─────────────────────────────────────────────────────────────────────

export type HistorianLayout = 'wide' | 'long';

export interface PreviewResult {
  rows: (string | number | null)[][];     // 前 50 行原始数据（含表头）
  columnCount: number;
  inferredLayout: HistorianLayout;
  totalRowsHint: number | null;           // xlsx 可知总行数；csv 为 null（不预读全文件）
}

export interface ImportOptions {
  filePath: string;
  layout: HistorianLayout;
  operatorName?: string;
  /** IPC 边界必须提供；服务直调的历史测试可使用受控适配器默认值。 */
  dataContract?: IndustrialDataContractInput;
}

export interface ImportReport {
  batchId: number;
  totalDataRows: number;     // 文件中的数据行数（不含表头）
  insertedSamples: number;   // 实际入库的样本点数
  duplicateSamples: number;  // 因 UNIQUE(field_code, sampled_at) 去重跳过的样本点数
  unmappedTags: { tag: string; count: number }[];
  unmappedRowsStored: number;
  badRows: number;           // 时间戳/数值解析失败的行（计数不静默丢弃）
  badRowExamples: string[];  // 最多 20 条失败行示例
  timeFrom: string | null;
  timeTo: string | null;
  // P2-02：数据质量评分（0-1）= 位号映射覆盖率 × 行解析有效率，附分量供前端展开。
  qualityScore: number;
  qualityBreakdown: { mappingCoverage: number; rowValidity: number };
  dataContract: IndustrialDataContract;
}

export interface TagMapping {
  id: number;
  tag_name: string;
  field_code: string;
  scale_factor: number;
  offset_value: number;
  enabled: number;
  created_at: string;
}

export interface HistorianMappingTemplate {
  template_id: number;
  template_name: string;
  header_sig: string;
  mapping_json: string;
  source_hint: string | null;
  process_code: string | null;
  enabled: number;
  created_at: string;
  last_used_at: string | null;
}

/**
 * #13 测试/生产同源工具：求扁平样本键归属工艺。
 * 支持 `{field}__std` 派生列，且只剥最后一段 `__suffix`，避免误伤 `pc__field` 命名空间。
 */
export function keyProcessForTest(key: string, fp: Map<string, string | null>): string | null {
  if (fp.has(key)) return fp.get(key) ?? null;
  const idx = key.lastIndexOf('__');
  if (idx > 0) {
    const base = key.slice(0, idx);
    if (fp.has(base)) return fp.get(base) ?? null;
  }
  return null;
}

/**
 * #13 测试/生产同源工具：将一条样本按字段工艺分桶。
 * 跨工艺时，NULL 归属字段视为共享字段并入每个工艺桶。
 */
export function splitSampleByProcessForTest(
  sample: Record<string, unknown>,
  fp: Map<string, string | null>
): Map<string | undefined, Record<string, unknown>> {
  const meta: Record<string, unknown> = {};
  const dataKeys: string[] = [];
  for (const k of Object.keys(sample)) {
    if (k.startsWith('_')) meta[k] = sample[k];
    else dataKeys.push(k);
  }
  const procs = new Set<string>();
  for (const k of dataKeys) {
    const p = keyProcessForTest(k, fp);
    if (p) procs.add(p);
  }
  const buckets = new Map<string | undefined, Record<string, unknown>>();
  if (procs.size <= 1) {
    const only = procs.size === 1 ? [...procs][0] : undefined;
    buckets.set(only, { ...sample });
    return buckets;
  }
  for (const p of procs) {
    const b: Record<string, unknown> = { ...meta };
    for (const k of dataKeys) {
      const kp = keyProcessForTest(k, fp);
      if (kp === p || kp === null) b[k] = sample[k];
    }
    buckets.set(p, b);
  }
  return buckets;
}

export interface HistorianMappingTemplateInput {
  template_name: string;
  header_sig?: string;
  headers?: string[];
  mapping: Array<{ source_header: string; field_code: string; unit?: string | null }>;
  source_hint?: string | null;
  process_code?: string | null;
}

export interface SteadyWindowOptions {
  windowHours?: number;   // 滑窗长度，默认 2h
  stepMinutes?: number;   // 步进，默认 30min
  slopeTol?: number;      // 斜率容差（× MAD/h），默认 0.5
  stdTol?: number;        // 标准差容差（× MAD），默认 1.0
}

export interface SteadyWindow {
  window_id: number;
  batch_id: number | null;
  win_start: string;
  win_end: string;
  stats_json: string;     // {field_code: {mean,std,slope,n}}
  status: string;         // candidate|confirmed|rejected
  task_id: number | null;
  created_at: string;
  process_code?: string | null; // 工艺隔离根治：窗所属工艺（NULL=未分类/共享），按工艺分区识别时落定
}

export interface FieldWindowStats {
  mean: number;
  std: number;
  slope: number;          // 单位/小时
  n: number;
}

/** 单字段稳态诊断（解释「为什么 0 候选」：纯结构化数据，人话提示由前端 t() 组装） */
export interface SteadyFieldDiagnostic {
  field_code: string;
  points: number;               // 该字段全批次样本点数
  span_hours: number;           // 该字段首尾时间跨度（h）
  est_points_per_window: number;// 估计每窗点数 = points × winMs / spanMs（向下取整）
  pass_windows: number;         // 该字段「独立」判定通过的窗数
  fail_insufficient: number;    // 窗内点数 < MIN_WINDOW_POINTS 的窗数
  fail_volatile: number;        // 点数够但斜率/标准差超容差的窗数
  is_blocker: boolean;          // pass_windows === 0：该字段一票否决整批（AND 判据下必为 0 候选）
}

/** 稳态识别诊断包（始终随结果返回；windows 为空时前端据此给可执行引导） */
export interface SteadyDiagnostics {
  windows_total: number;        // 扫描的总窗数
  min_window_points: number;    // MIN_WINDOW_POINTS（前端文案用）
  missing_keys: string[];       // 关键字段中该批次完全无数据者
  fields: SteadyFieldDiagnostic[];
  field_labels: Record<string, string>; // field_code → 人类可读名（中文显示名；缺名回退 code），前端提示前缀用
}

/** P0-D3：成功配对的化验值（含命中的稳态窗信息） */
export interface PairedLabel {
  field_code: string;
  field_name: string;
  label_value: number;
  label_sampled_at: string;
  lag_minutes: number;
  t_feat: string;          // sampled_at − lag（ISO）
  window_id: number;
  win_start: string;
  win_end: string;
}

/** P0-D3：未找到稳态窗的化验值（数据导入中心展示为待处理队列） */
export interface UnpairedLabel {
  field_code: string;
  field_name: string;
  label_value: number;
  label_sampled_at: string;
  lag_minutes: number;
  t_feat: string;
}

export interface LabelPairingResult {
  paired: PairedLabel[];
  unpaired: UnpairedLabel[];
  already_paired: number;   // 已在 label_pairings 中、本次跳过的化验值数
  committed: number;        // 本次入池的样本数（仅 commit）
  mlTotal?: number;         // 入池后数据池总样本数（仅 commit）
}

interface ParsedSample { fieldCode: string; sampledAt: string; value: number }
interface UnmappedSample { tag: string; sampledAt: string; value: number }

const MAX_DATA_ROWS = 500_000;
const TX_BATCH_SIZE = 10_000;
const MIN_WINDOW_POINTS = 5;          // 窗内最少样本点数（少于此判定数据不足，非稳态）
const TEMPORAL_TOLERANCE_MS = 15 * 60 * 1000; // queryTemporal 最近邻容差 ±15min

// ── 工具函数 ─────────────────────────────────────────────────────────────────

/** 时间戳规范化：接受 ISO / "YYYY-MM-DD HH:mm[:ss]" / "YYYY/M/D HH:mm[:ss]"，
 *  返回本地 ISO（YYYY-MM-DDTHH:mm:ss）；无法解析返回 null。 */
export function normalizeTimestamp(raw: unknown): string | null {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  // 统一分隔符后交给 Date 解析（V8 对 "YYYY-MM-DD HH:mm:ss" 与 "YYYY/M/D" 均支持）
  const d = new Date(s.replace('T', ' ').replace(/\//g, '-'));
  if (isNaN(d.getTime())) return null;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** CSV 单行解析（处理双引号包裹与 "" 转义；不处理跨行引号——DCS 导出无此场景） */
export function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; }
        else inQuotes = false;
      } else cur += ch;
    } else {
      if (ch === '"') inQuotes = true;
      else if (ch === ',') { out.push(cur); cur = ''; }
      else cur += ch;
    }
  }
  out.push(cur);
  return out;
}

/** 中位数（输入会被排序副本处理） */
function median(values: number[]): number {
  if (values.length === 0) return 0;
  const a = [...values].sort((x, y) => x - y);
  const mid = Math.floor(a.length / 2);
  return a.length % 2 === 0 ? (a[mid - 1] + a[mid]) / 2 : a[mid];
}

/** 中位绝对偏差（MAD）：稳健尺度估计，使稳态判据量纲无关 */
function medianAbsDeviation(values: number[]): number {
  if (values.length === 0) return 0;
  const m = median(values);
  return median(values.map(v => Math.abs(v - m)));
}

/** 最小二乘线性回归：x 单位为小时，返回 {slope（单位/小时）, std（残差以外的原始 std）} */
function linregStats(points: { tMs: number; v: number }[]): FieldWindowStats {
  const n = points.length;
  const xs = points.map(pt => pt.tMs / 3_600_000); // 小时
  const ys = points.map(pt => pt.v);
  const xMean = xs.reduce((a, b) => a + b, 0) / n;
  const yMean = ys.reduce((a, b) => a + b, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xs[i] - xMean) * (ys[i] - yMean);
    sxx += (xs[i] - xMean) * (xs[i] - xMean);
    syy += (ys[i] - yMean) * (ys[i] - yMean);
  }
  const slope = sxx > 0 ? sxy / sxx : 0;
  const std = Math.sqrt(syy / n);
  return { mean: yMean, std, slope, n };
}

// ── 服务 ─────────────────────────────────────────────────────────────────────

export class HistorianImportService {

  // ════ 文件解析 ════════════════════════════════════════════════════════════

  /** 读取文件为行数组。CSV 主进程直接解析；XLSX 经 ML 服务 openpyxl。 */
  private async readFileRows(filePath: string, maxRows: number): Promise<(string | number | null)[][]> {
    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.xlsx' || ext === '.xls') {
      const res = await mlBridgeService.parseHistorianXlsx(filePath, maxRows);
      if (!res.ok || !Array.isArray(res.rows)) {
        throw new Error(res.error || 'XLSX 解析失败（请确认 ML 服务在线）');
      }
      return res.rows;
    }
    // CSV：整文件读入（50 万行 × ~50B ≈ 25MB，可接受），剥 BOM，按行 split
    const buf = fs.readFileSync(filePath);
    let text = buf.toString('utf8');
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    const lines = text.split(/\r\n|\n|\r/);
    const rows: (string | number | null)[][] = [];
    for (const line of lines) {
      if (!line.trim()) continue;
      rows.push(parseCsvLine(line));
      if (maxRows > 0 && rows.length >= maxRows) break;
    }
    return rows;
  }

  /** 布局推断：恰好 3 列且第 2 列非数值 → 长表（time/tag/value）；否则宽表。 */
  private inferLayout(rows: (string | number | null)[][]): HistorianLayout {
    const data = rows.slice(1, 6); // 跳过表头看数据行
    if (data.length === 0) return 'wide';
    const threeCol = data.every(r => r.length === 3);
    if (threeCol) {
      const tagLike = data.every(r => {
        const v = r[1];
        return typeof v === 'string' && v.trim() !== '' && isNaN(parseFloat(v));
      });
      if (tagLike) return 'long';
    }
    return 'wide';
  }

  /** 导入向导第一步：预览前 50 行 + 布局推断。 */
  async previewFile(filePath: string): Promise<PreviewResult> {
    if (!fs.existsSync(filePath)) throw new Error(`文件不存在: ${filePath}`);
    const rows = await this.readFileRows(filePath, 50);
    if (rows.length === 0) throw new Error('文件为空或无法解析出任何行');
    return {
      rows,
      columnCount: rows[0].length,
      inferredLayout: this.inferLayout(rows),
      totalRowsHint: null,
    };
  }

  // ════ V5-8：导入映射模板记忆 ═════════════════════════════════════════════

  computeHeaderSig(headers: string[]): string {
    if (!Array.isArray(headers) || headers.length === 0) throw new Error('headers 不能为空');
    const normalized = headers
      .map(h => String(h ?? '').trim().toLowerCase())
      .filter(Boolean)
      .sort();
    if (normalized.length === 0) throw new Error('headers 不能为空');
    return crypto.createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
  }

  listMappingTemplates(): HistorianMappingTemplate[] {
    return getDatabase().prepare(`
      SELECT * FROM historian_mapping_templates
       ORDER BY enabled DESC, COALESCE(last_used_at, created_at) DESC, template_id DESC
    `).all() as HistorianMappingTemplate[];
  }

  findTemplateBySig(sig: string, processCode?: string | null): HistorianMappingTemplate | null {
    const s = String(sig || '').trim();
    if (!s) throw new Error('header_sig 不能为空');
    const pc = processCode ? String(processCode).trim() : null;
    const row = getDatabase().prepare(`
      SELECT * FROM historian_mapping_templates
       WHERE header_sig = ? AND enabled = 1
         AND (process_code IS NULL OR process_code = '' OR process_code = ?)
       ORDER BY CASE WHEN process_code = ? THEN 0 ELSE 1 END, COALESCE(last_used_at, created_at) DESC
       LIMIT 1
    `).get(s, pc, pc) as HistorianMappingTemplate | undefined;
    return row || null;
  }

  saveMappingTemplate(input: HistorianMappingTemplateInput): HistorianMappingTemplate {
    const name = String(input?.template_name || '').trim();
    if (!name) throw new Error('template_name 不能为空');
    const sig = input.header_sig ? String(input.header_sig).trim() : this.computeHeaderSig(input.headers || []);
    if (!Array.isArray(input.mapping) || input.mapping.length === 0) throw new Error('mapping 不能为空');
    const mapping = input.mapping.map(m => ({
      source_header: String(m.source_header || '').trim(),
      field_code: String(m.field_code || '').trim(),
      unit: m.unit == null ? null : String(m.unit),
    })).filter(m => m.source_header && m.field_code);
    if (mapping.length === 0) throw new Error('mapping 无有效项');
    const db = getDatabase();
    const r = db.prepare(`
      INSERT INTO historian_mapping_templates (template_name, header_sig, mapping_json, source_hint, process_code)
      VALUES (?, ?, ?, ?, ?)
    `).run(name, sig, JSON.stringify(mapping), input.source_hint ?? null, input.process_code || null);
    return db.prepare('SELECT * FROM historian_mapping_templates WHERE template_id = ?').get(r.lastInsertRowid) as HistorianMappingTemplate;
  }

  disableMappingTemplate(templateId: number): { template_id: number; enabled: number } {
    const id = parseInt(String(templateId), 10);
    if (!id || id <= 0) throw new Error('template_id 无效');
    const r = getDatabase().prepare('UPDATE historian_mapping_templates SET enabled = 0 WHERE template_id = ?').run(id);
    if (r.changes === 0) throw new Error('模板不存在');
    return { template_id: id, enabled: 0 };
  }

  touchTemplate(templateId: number): void {
    const id = parseInt(String(templateId), 10);
    if (id > 0) getDatabase().prepare("UPDATE historian_mapping_templates SET last_used_at = datetime('now') WHERE template_id = ?").run(id);
  }

  // ════ 导入 ════════════════════════════════════════════════════════════════

  /** 加载启用的位号映射 Map<tag_name, mapping> */
  private loadMappingMap(): Map<string, { field_code: string; scale: number; offset: number }> {
    const db = getDatabase();
    const rows = db.prepare('SELECT tag_name, field_code, scale_factor, offset_value FROM historian_tag_mappings WHERE enabled = 1').all() as
      { tag_name: string; field_code: string; scale_factor: number; offset_value: number }[];
    const map = new Map<string, { field_code: string; scale: number; offset: number }>();
    for (const r of rows) map.set(r.tag_name.trim(), { field_code: r.field_code, scale: r.scale_factor, offset: r.offset_value });
    return map;
  }

  /** 主导入流程。返回结果报告（含未映射位号汇总、失败行计数——不静默丢弃）。 */
  async importFile(opts: ImportOptions): Promise<ImportReport> {
    const { filePath, layout } = opts;
    if (!fs.existsSync(filePath)) throw new Error(`文件不存在: ${filePath}`);

    // 1. SHA256 防重（同文件二次导入阻断式报错，提示已导入时间）
    const fileBuf = fs.readFileSync(filePath);
    const sha = crypto.createHash('sha256').update(fileBuf).digest('hex');
    const db = getDatabase();

    // 受控 historian IPC 的来源默认是“离线历史库导出”，但 IPC 会要求调用方显式
    // 传递契约。保留此处的默认值只为既有服务级离线回归测试，不对 IPC 暴露。
    // 2. 解析全部行
    const allRows = await this.readFileRows(filePath, MAX_DATA_ROWS + 2);
    if (allRows.length < 2) throw new Error('文件不含任何数据行');
    const dataRowCount = allRows.length - 1; // 减表头
    if (dataRowCount > MAX_DATA_ROWS) {
      throw new Error(`数据行数超过单文件上限 ${MAX_DATA_ROWS.toLocaleString()} 行，请分多个文件导出后导入`);
    }

    // 3. 位号映射 + 行解析
    const mappings = this.loadMappingMap();
    const samples: ParsedSample[] = [];
    const unmapped: UnmappedSample[] = [];
    const unmappedTagCounts = new Map<string, number>();
    let badRows = 0;
    const badRowExamples: string[] = [];
    const noteBad = (rowIdx: number, reason: string) => {
      badRows++;
      if (badRowExamples.length < 20) badRowExamples.push(`第 ${rowIdx + 1} 行: ${reason}`);
    };

    if (layout === 'wide') {
      // 宽表：表头 = [时间列, tag1, tag2, ...]
      const header = allRows[0].map(c => String(c ?? '').trim());
      const tagCols: { col: number; tag: string }[] = [];
      for (let c = 1; c < header.length; c++) {
        if (header[c]) tagCols.push({ col: c, tag: header[c] });
      }
      if (tagCols.length === 0) throw new Error('宽表布局下未在表头找到任何位号列（第一列应为时间戳，其余列为位号）');
      for (let r = 1; r < allRows.length; r++) {
        const row = allRows[r];
        const ts = normalizeTimestamp(row[0]);
        if (!ts) { noteBad(r, `时间戳无法解析: "${String(row[0] ?? '').slice(0, 30)}"`); continue; }
        for (const { col, tag } of tagCols) {
          const rawVal = row[col];
          if (rawVal == null || String(rawVal).trim() === '') continue; // 空单元格静默跳过（正常稀疏）
          const num = parseFloat(String(rawVal));
          if (isNaN(num)) { noteBad(r, `位号 ${tag} 数值无法解析: "${String(rawVal).slice(0, 20)}"`); continue; }
          const m = mappings.get(tag);
          if (m) samples.push({ fieldCode: m.field_code, sampledAt: ts, value: num * m.scale + m.offset });
          else {
            unmapped.push({ tag, sampledAt: ts, value: num });
            unmappedTagCounts.set(tag, (unmappedTagCounts.get(tag) || 0) + 1);
          }
        }
      }
    } else {
      // 长表：3 列 time/tag/value；首行若时间戳不可解析视为表头跳过
      let startRow = 0;
      if (normalizeTimestamp(allRows[0][0]) == null) startRow = 1;
      for (let r = startRow; r < allRows.length; r++) {
        const row = allRows[r];
        const ts = normalizeTimestamp(row[0]);
        if (!ts) { noteBad(r, `时间戳无法解析: "${String(row[0] ?? '').slice(0, 30)}"`); continue; }
        const tag = String(row[1] ?? '').trim();
        if (!tag) { noteBad(r, '位号列为空'); continue; }
        const num = parseFloat(String(row[2] ?? ''));
        if (isNaN(num)) { noteBad(r, `数值无法解析: "${String(row[2] ?? '').slice(0, 20)}"`); continue; }
        const m = mappings.get(tag);
        if (m) samples.push({ fieldCode: m.field_code, sampledAt: ts, value: num * m.scale + m.offset });
        else {
          unmapped.push({ tag, sampledAt: ts, value: num });
          unmappedTagCounts.set(tag, (unmappedTagCounts.get(tag) || 0) + 1);
        }
      }
    }

    // 4. 时间范围
    let timeFrom: string | null = null;
    let timeTo: string | null = null;
    for (const s of samples) {
      if (timeFrom === null || s.sampledAt < timeFrom) timeFrom = s.sampledAt;
      if (timeTo === null || s.sampledAt > timeTo) timeTo = s.sampledAt;
    }
    const legacyContract: IndustrialDataContractInput = {
      sourceSystem: 'historian_export', sourceRecord: path.basename(filePath),
      sourceTimezone: 'Asia/Shanghai', qualityCode: 'good', unitsConfirmed: true,
    };
    // 采样时间必须来自文件中实际可解析的首个样本，而不是文件修改时间。
    const dataContract = validateIndustrialDataContract(
      opts.dataContract ?? legacyContract,
      'historian_export', timeFrom || '', sha,
    );
    // 先完成来源/质量/单位准入，再检查重复文件；不能让重复 Hash 掩盖来源不明的安全错误。
    const dup = db.prepare('SELECT batch_id, imported_at FROM historian_import_batches WHERE file_sha256 = ?').get(sha) as
      { batch_id: number; imported_at: string } | undefined;
    if (dup) {
      throw new Error(`该文件已于 ${dup.imported_at} 导入（批次 #${dup.batch_id}）。如需补录未映射位号，请使用"仅重跑映射"功能。`);
    }

    // 5. 建批次记录
    //   P3-02：批次 process_code 不再是死列——据本批已映射样本字段所属工艺回填：
    //   全部样本字段唯一非空工艺 → 落定该工艺；跨工艺或全未分类 → NULL（不臆断）。
    const fpMap = this.fieldProcessMap();
    const batchProcs = new Set<string>();
    for (const s of samples) { const p = fpMap.get(s.fieldCode) ?? null; if (p) batchProcs.add(p); }
    const batchProcessCode: string | null = batchProcs.size === 1 ? [...batchProcs][0] : null;
    const batchRow = db.prepare(
      'INSERT INTO historian_import_batches (file_name, file_sha256, row_count, time_from, time_to, status, imported_by, process_code) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(path.basename(filePath), sha, dataRowCount, timeFrom, timeTo, 'imported', opts.operatorName ?? null, batchProcessCode);
    const batchId = batchRow.lastInsertRowid as number;

    // 6. 分批事务写入（每 1 万行一批；INSERT OR IGNORE 借 UNIQUE(field_code, sampled_at) 幂等去重）
    let inserted = 0;
    const insertSample = db.prepare('INSERT OR IGNORE INTO historian_samples (batch_id, field_code, sampled_at, value) VALUES (?, ?, ?, ?)');
    for (let i = 0; i < samples.length; i += TX_BATCH_SIZE) {
      const chunk = samples.slice(i, i + TX_BATCH_SIZE);
      db.transaction(() => {
        for (const s of chunk) {
          const info = insertSample.run(batchId, s.fieldCode, s.sampledAt, s.value);
          inserted += info.changes;
        }
      })();
    }
    const duplicates = samples.length - inserted;

    // 7. 未映射行暂存（同样分批）
    const insertUnmapped = db.prepare('INSERT INTO historian_unmapped_rows (batch_id, tag_name, sampled_at, value) VALUES (?, ?, ?, ?)');
    for (let i = 0; i < unmapped.length; i += TX_BATCH_SIZE) {
      const chunk = unmapped.slice(i, i + TX_BATCH_SIZE);
      db.transaction(() => { for (const u of chunk) insertUnmapped.run(batchId, u.tag, u.sampledAt, u.value); })();
    }

    // P2-02：数据质量评分。mappingCoverage=已映射读数占比（位号映射完整度），
    //   rowValidity=非坏行占比（时间戳/数值解析有效率）。两者乘积作综合质量分。
    const totalTagReadings = samples.length + unmapped.length;
    const mappingCoverage = totalTagReadings > 0 ? samples.length / totalTagReadings : 1;
    const rowValidity = dataRowCount > 0 ? Math.max(0, 1 - badRows / dataRowCount) : 1;
    const qualityScore = Math.round(mappingCoverage * rowValidity * 100) / 100;

    return {
      batchId,
      totalDataRows: dataRowCount,
      insertedSamples: inserted,
      duplicateSamples: duplicates,
      unmappedTags: [...unmappedTagCounts.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count),
      unmappedRowsStored: unmapped.length,
      badRows,
      badRowExamples,
      timeFrom,
      timeTo,
      qualityScore,
      qualityBreakdown: {
        mappingCoverage: Math.round(mappingCoverage * 100) / 100,
        rowValidity: Math.round(rowValidity * 100) / 100,
      },
      dataContract,
    };
  }

  /** 仅重跑映射：补录映射后对某批次（或全部批次）的未映射暂存行二次匹配入库。 */
  reprocessUnmapped(batchId?: number): { matched: number; inserted: number; remaining: number } {
    const db = getDatabase();
    const mappings = this.loadMappingMap();
    const rows = (batchId
      ? db.prepare('SELECT id, batch_id, tag_name, sampled_at, value FROM historian_unmapped_rows WHERE batch_id = ?').all(batchId)
      : db.prepare('SELECT id, batch_id, tag_name, sampled_at, value FROM historian_unmapped_rows').all()
    ) as { id: number; batch_id: number; tag_name: string; sampled_at: string; value: number }[];

    const insertSample = db.prepare('INSERT OR IGNORE INTO historian_samples (batch_id, field_code, sampled_at, value) VALUES (?, ?, ?, ?)');
    const deleteRow = db.prepare('DELETE FROM historian_unmapped_rows WHERE id = ?');
    let matched = 0;
    let inserted = 0;
    for (let i = 0; i < rows.length; i += TX_BATCH_SIZE) {
      const chunk = rows.slice(i, i + TX_BATCH_SIZE);
      db.transaction(() => {
        for (const r of chunk) {
          const m = mappings.get(r.tag_name.trim());
          if (!m) continue;
          matched++;
          const info = insertSample.run(r.batch_id, m.field_code, r.sampled_at, r.value * m.scale + m.offset);
          inserted += info.changes;
          deleteRow.run(r.id);
        }
      })();
    }
    const remaining = (db.prepare(
      batchId ? 'SELECT COUNT(*) AS n FROM historian_unmapped_rows WHERE batch_id = ?' : 'SELECT COUNT(*) AS n FROM historian_unmapped_rows'
    ).get(...(batchId ? [batchId] : [])) as { n: number }).n;
    return { matched, inserted, remaining };
  }

  // ════ 批次管理 ═══════════════════════════════════════════════════════════

  listBatches(): unknown[] {
    const db = getDatabase();
    return db.prepare(`
      SELECT b.*,
        (SELECT COUNT(*) FROM historian_samples s WHERE s.batch_id = b.batch_id)       AS sample_count,
        (SELECT COUNT(*) FROM historian_unmapped_rows u WHERE u.batch_id = b.batch_id) AS unmapped_count
      FROM historian_import_batches b ORDER BY b.batch_id DESC
    `).all();
  }

  /** 级联删除批次（samples + unmapped + 该批次 candidate 状态稳态窗；confirmed/rejected 保留以保审计链） */
  deleteBatch(batchId: number): { deletedSamples: number } {
    const db = getDatabase();
    let deletedSamples = 0;
    db.transaction(() => {
      deletedSamples = db.prepare('DELETE FROM historian_samples WHERE batch_id = ?').run(batchId).changes;
      db.prepare('DELETE FROM historian_unmapped_rows WHERE batch_id = ?').run(batchId);
      db.prepare("DELETE FROM steady_state_windows WHERE batch_id = ? AND status = 'candidate'").run(batchId);
      db.prepare('DELETE FROM historian_import_batches WHERE batch_id = ?').run(batchId);
    })();
    return { deletedSamples };
  }

  // ════ 位号映射 CRUD ═══════════════════════════════════════════════════════

  listMappings(): TagMapping[] {
    return getDatabase().prepare('SELECT * FROM historian_tag_mappings ORDER BY tag_name').all() as TagMapping[];
  }

  /**
   * 列出仍未建立映射的 DCS 位号（来自导入暂存 historian_unmapped_rows，去重 + 计数）。
   * 供「位号映射」录入时快速下拉选择，免去逐字手敲。已建过映射的位号自动排除。
   */
  listUnmappedTags(): { tag_name: string; count: number }[] {
    const db = getDatabase();
    return db.prepare(`
      SELECT u.tag_name AS tag_name, COUNT(*) AS count
      FROM historian_unmapped_rows u
      WHERE u.tag_name NOT IN (SELECT tag_name FROM historian_tag_mappings)
      GROUP BY u.tag_name
      ORDER BY count DESC, u.tag_name
    `).all() as { tag_name: string; count: number }[];
  }

  upsertMapping(params: { tag_name: string; field_code: string; scale_factor?: number; offset_value?: number; enabled?: number }): TagMapping {
    const db = getDatabase();
    const tag = params.tag_name.trim();
    if (!tag) throw new Error('tag_name 不能为空');
    if (!params.field_code?.trim()) throw new Error('field_code 不能为空');
    // field_code 必须存在于字段字典（阻断式，防脏映射落库）
    const fd = db.prepare('SELECT field_code FROM field_dictionary WHERE field_code = ?').get(params.field_code.trim());
    if (!fd) throw new Error(`字段 ${params.field_code} 不存在于字段字典，请先在字典管理中创建`);
    db.prepare(`
      INSERT INTO historian_tag_mappings (tag_name, field_code, scale_factor, offset_value, enabled)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(tag_name) DO UPDATE SET
        field_code   = excluded.field_code,
        scale_factor = excluded.scale_factor,
        offset_value = excluded.offset_value,
        enabled      = excluded.enabled
    `).run(tag, params.field_code.trim(), params.scale_factor ?? 1, params.offset_value ?? 0, params.enabled ?? 1);
    return db.prepare('SELECT * FROM historian_tag_mappings WHERE tag_name = ?').get(tag) as TagMapping;
  }

  deleteMapping(id: number): boolean {
    return getDatabase().prepare('DELETE FROM historian_tag_mappings WHERE id = ?').run(id).changes > 0;
  }

  /** 映射表 CSV 批量导入：列 = tag_name, field_code[, scale_factor, offset_value]。返回 {imported, errors[]}。 */
  importMappingsCsv(filePath: string): { imported: number; errors: string[] } {
    if (!fs.existsSync(filePath)) throw new Error(`文件不存在: ${filePath}`);
    let text = fs.readFileSync(filePath).toString('utf8');
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    const lines = text.split(/\r\n|\n|\r/).filter(l => l.trim());
    const errors: string[] = [];
    let imported = 0;
    for (let i = 0; i < lines.length; i++) {
      const cols = parseCsvLine(lines[i]).map(c => c.trim());
      if (i === 0 && cols[0].toLowerCase().includes('tag')) continue; // 表头
      if (cols.length < 2 || !cols[0] || !cols[1]) { errors.push(`第 ${i + 1} 行: 至少需要 tag_name 和 field_code 两列`); continue; }
      try {
        this.upsertMapping({
          tag_name: cols[0],
          field_code: cols[1],
          scale_factor: cols[2] !== undefined && cols[2] !== '' ? parseFloat(cols[2]) : 1,
          offset_value: cols[3] !== undefined && cols[3] !== '' ? parseFloat(cols[3]) : 0,
        });
        imported++;
      } catch (e) {
        errors.push(`第 ${i + 1} 行 (${cols[0]}): ${(e as Error).message}`);
      }
    }
    return { imported, errors };
  }

  // ════ 稳态窗识别 ═══════════════════════════════════════════════════════════

  /**
   * MAD 尺度化滑窗稳态识别。
   * 判据（量纲无关）：窗内 |slope| ≤ slopeTol × MAD_k（单位/小时）且 std ≤ stdTol × MAD_k；
   * 所有 is_steady_key=1 字段同时满足 → 稳态窗；相邻/重叠稳态窗合并为最大连续段。
   * 重跑幂等：先删除该批次既有 candidate 窗（confirmed/rejected 保留）。
   */
  detectSteadyWindows(batchId: number, opts?: SteadyWindowOptions, processScope?: string | null): { windows: SteadyWindow[]; keyFields: string[]; diagnostics: SteadyDiagnostics } {
    const db = getDatabase();
    const windowHours = opts?.windowHours ?? parseFloat(this.getSetting('steady_window_hours') ?? '2');
    const stepMinutes = opts?.stepMinutes ?? parseFloat(this.getSetting('steady_step_minutes') ?? '30');
    const slopeTol = opts?.slopeTol ?? parseFloat(this.getSetting('steady_slope_tol') ?? '0.5');
    const stdTol = opts?.stdTol ?? parseFloat(this.getSetting('steady_std_tol') ?? '1.0');
    if (!(windowHours > 0) || !(stepMinutes > 0)) throw new Error('稳态窗参数无效（窗长/步进必须 > 0）');

    // #17：自动回灌——导入后才补录的位号映射，其暂存行（historian_unmapped_rows）需二次入库
    //   才会进入 historian_samples。此前需用户手动点「重跑映射」，极易遗漏 → 误报"无已映射样本"。
    //   这里在识别前自动 reprocessUnmapped，使"已建映射即可识别"，消除手动断点（无暂存行时为空操作）。
    try { this.reprocessUnmapped(batchId); } catch { /* 回灌失败不阻断，按现有样本继续/下方报错 */ }

    // 工艺隔离根治：识别按工艺分区。每个字段经 field_dictionary.process_code 归属唯一工艺，
    //   process_code IS NULL 的字段视作「共享」（如全厂公用仪表），并入每个工艺桶的判稳门 + stats。
    const fpMap = this.fieldProcessMap(); // field_code → process_code|null
    const procOf = (f: string): string | null => fpMap.get(f) ?? null;

    // 1. 关键字段集 K（为空 → 阻断提示，不静默全选）
    const allKeyFields = (db.prepare('SELECT field_code FROM field_dictionary WHERE is_steady_key = 1').all() as { field_code: string }[])
      .map(r => r.field_code);
    if (allKeyFields.length === 0) {
      throw new Error('尚未指定任何稳态判定关键字段。请先在「工艺组态中心 → 字典管理 → 字段字典」中勾选参与稳态判定的关键字段（is_steady_key）');
    }

    // 2. 加载该批次全部样本（按字段分组，时间升序）
    const allSamples = db.prepare(
      'SELECT field_code, sampled_at, value FROM historian_samples WHERE batch_id = ? ORDER BY sampled_at'
    ).all(batchId) as { field_code: string; sampled_at: string; value: number }[];
    if (allSamples.length === 0) {
      // #17：区分"位号尚未映射"与"已映射但确无数据"，给可执行引导（已在上方自动回灌过一次）。
      const unmappedN = (db.prepare('SELECT COUNT(*) AS n FROM historian_unmapped_rows WHERE batch_id = ?')
        .get(batchId) as { n: number }).n;
      if (unmappedN > 0) {
        throw new Error(`批次 #${batchId} 仍有 ${unmappedN} 行数据的 DCS 位号未建立映射。请先在「位号映射」Tab 为这些位号绑定字段，系统会自动入库后再识别稳态窗。`);
      }
      throw new Error(`批次 #${batchId} 没有任何已映射样本数据。请确认该批次已成功导入数据，且位号已在「位号映射」Tab 完成绑定。`);
    }

    const byField = new Map<string, { tMs: number; v: number }[]>();
    let tMinMs = Infinity, tMaxMs = -Infinity;
    for (const s of allSamples) {
      const tMs = new Date(s.sampled_at).getTime();
      if (isNaN(tMs)) continue;
      let arr = byField.get(s.field_code);
      if (!arr) { arr = []; byField.set(s.field_code, arr); }
      arr.push({ tMs, v: s.value });
      if (tMs < tMinMs) tMinMs = tMs;
      if (tMs > tMaxMs) tMaxMs = tMs;
    }

    const missingKeys = allKeyFields.filter(k => !byField.has(k));
    if (missingKeys.length === allKeyFields.length) {
      throw new Error(`批次 #${batchId} 不含任何关键字段（${allKeyFields.join('、')}）的数据，无法做稳态判定`);
    }

    // 3. 全批次每字段 MAD（稳健尺度；MAD=0 的恒值信号给极小 epsilon 使判据恒过）
    const madByField = new Map<string, number>();
    for (const k of allKeyFields) {
      if (!byField.has(k)) continue;
      const vals = byField.get(k)!.map(p => p.v);
      let mad = medianAbsDeviation(vals);
      if (mad === 0) mad = Math.max(Math.abs(median(vals)) * 1e-6, 1e-9);
      madByField.set(k, mad);
    }

    const winMs = windowHours * 3_600_000;
    const stepMs = stepMinutes * 60_000;
    const toLocalIso = (ms: number) => {
      const d = new Date(ms);
      const p = (n: number) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    };

    // 4. 解析目标工艺桶。共享键（process IS NULL）并入每个工艺桶门。
    const sharedKeys = allKeyFields.filter(k => procOf(k) === null);
    const procKeyMap = new Map<string, string[]>(); // process → 该工艺的关键字段
    for (const k of allKeyFields) { const p = procOf(k); if (p) { const a = procKeyMap.get(p) ?? []; a.push(k); procKeyMap.set(p, a); } }
    const scope = (processScope && String(processScope).trim()) ? String(processScope).trim() : null;
    let targets: Array<string | null>;
    if (scope) targets = [scope];
    else { targets = [...procKeyMap.keys()]; if (targets.length === 0) targets = [null]; } // 仅共享键 → 单一未分类桶

    // 单桶判稳扫描（双指针，每字段独立游标 + 失败归因诊断）。返回稳态合并段 + 字段诊断。
    const scanBucket = (gateKeysPresent: string[]): {
      merged: { startMs: number; endMs: number }[];
      diagFields: SteadyFieldDiagnostic[];
      windowsTotal: number;
    } => {
      const steadyFlags: { startMs: number; endMs: number }[] = [];
      const cursors = new Map<string, number>(gateKeysPresent.map(k => [k, 0]));
      const diag = new Map<string, { pass: number; insufficient: number; volatile: number }>(
        gateKeysPresent.map(k => [k, { pass: 0, insufficient: 0, volatile: 0 }])
      );
      let windowsTotal = 0;
      for (let wStart = tMinMs; wStart + winMs <= tMaxMs + 1; wStart += stepMs) {
        const wEnd = wStart + winMs;
        windowsTotal++;
        let allSteady = gateKeysPresent.length > 0;
        for (const k of gateKeysPresent) {
          const arr = byField.get(k)!;
          const d = diag.get(k)!;
          let lo = cursors.get(k)!;
          while (lo < arr.length && arr[lo].tMs < wStart) lo++;
          cursors.set(k, lo);
          let hi = lo;
          while (hi < arr.length && arr[hi].tMs <= wEnd) hi++;
          const pts = arr.slice(lo, hi);
          if (pts.length < MIN_WINDOW_POINTS) { d.insufficient++; allSteady = false; continue; }
          const st = linregStats(pts);
          const mad = madByField.get(k)!;
          if (Math.abs(st.slope) > slopeTol * mad || st.std > stdTol * mad) { d.volatile++; allSteady = false; continue; }
          d.pass++;
        }
        if (allSteady) steadyFlags.push({ startMs: wStart, endMs: wEnd });
      }
      const diagFields: SteadyFieldDiagnostic[] = gateKeysPresent.map(k => {
        const arr = byField.get(k)!;
        const d = diag.get(k)!;
        const fSpanMs = arr.length >= 2 ? arr[arr.length - 1].tMs - arr[0].tMs : 0;
        const estPerWin = fSpanMs > 0 ? Math.floor(arr.length * winMs / fSpanMs) : arr.length;
        return {
          field_code: k, points: arr.length,
          span_hours: Math.round((fSpanMs / 3_600_000) * 100) / 100,
          est_points_per_window: estPerWin, pass_windows: d.pass,
          fail_insufficient: d.insufficient, fail_volatile: d.volatile,
          is_blocker: windowsTotal > 0 && d.pass === 0,
        };
      });
      const merged: { startMs: number; endMs: number }[] = [];
      for (const f of steadyFlags) {
        const last = merged[merged.length - 1];
        if (last && f.startMs <= last.endMs + stepMs) last.endMs = Math.max(last.endMs, f.endMs);
        else merged.push({ ...f });
      }
      return { merged, diagFields, windowsTotal };
    };

    // 5. 重跑幂等：删除目标工艺的既有 candidate（指定工艺时同时清理历史遗留的 NULL candidate）
    if (scope) db.prepare("DELETE FROM steady_state_windows WHERE batch_id = ? AND status = 'candidate' AND (process_code = ? OR process_code IS NULL)").run(batchId, scope);
    else db.prepare("DELETE FROM steady_state_windows WHERE batch_id = ? AND status = 'candidate'").run(batchId);

    const insert = db.prepare('INSERT INTO steady_state_windows (batch_id, win_start, win_end, stats_json, status, process_code) VALUES (?, ?, ?, ?, ?, ?)');
    const out: SteadyWindow[] = [];
    const allDiagFields: SteadyFieldDiagnostic[] = [];
    const missingUnion = new Set<string>(missingKeys);
    let windowsTotalAgg = 0;
    const activeKeysUnion = new Set<string>();

    db.transaction(() => {
      for (const P of targets) {
        // 本桶判稳门：本工艺关键字段 + 共享键（P=null 桶仅用共享键）
        const gateKeys = (P === null) ? sharedKeys : [...(procKeyMap.get(P) ?? []), ...sharedKeys];
        const gatePresent = gateKeys.filter(k => byField.has(k));
        for (const k of gatePresent) activeKeysUnion.add(k);
        for (const k of gateKeys) if (!byField.has(k)) missingUnion.add(k);
        if (gatePresent.length === 0) continue; // 本桶无任何关键字段数据 → 跳过
        const { merged, diagFields, windowsTotal } = scanBucket(gatePresent);
        allDiagFields.push(...diagFields);
        if (windowsTotal > windowsTotalAgg) windowsTotalAgg = windowsTotal;
        for (const seg of merged) {
          // stats 仅纳入本工艺字段 + 共享字段（杜绝跨工艺字段串入同一窗）
          const stats: Record<string, FieldWindowStats> = {};
          for (const [field, arr] of byField) {
            const fp = procOf(field);
            if (P === null ? fp !== null : (fp !== P && fp !== null)) continue;
            const pts = arr.filter(p => p.tMs >= seg.startMs && p.tMs <= seg.endMs);
            if (pts.length >= 2) stats[field] = linregStats(pts);
          }
          const winStart = toLocalIso(seg.startMs);
          const winEnd = toLocalIso(seg.endMs);
          const info = insert.run(batchId, winStart, winEnd, JSON.stringify(stats), 'candidate', P);
          out.push({
            window_id: info.lastInsertRowid as number,
            batch_id: batchId, win_start: winStart, win_end: winEnd,
            stats_json: JSON.stringify(stats), status: 'candidate',
            task_id: null, created_at: new Date().toISOString(), process_code: P,
          });
        }
      }
      db.prepare("UPDATE historian_import_batches SET status = 'processed' WHERE batch_id = ?").run(batchId);
    })();

    // 关键字段 code → 中文显示名映射（前端 0 候选提示前缀展示人话名）
    const fieldLabels: Record<string, string> = {};
    for (const r of db.prepare(
      `SELECT field_code, field_name FROM field_dictionary WHERE field_code IN (${allKeyFields.map(() => '?').join(',')})`
    ).all(...allKeyFields) as { field_code: string; field_name: string | null }[]) {
      fieldLabels[r.field_code] = r.field_name || r.field_code;
    }
    const diagnostics: SteadyDiagnostics = {
      windows_total: windowsTotalAgg,
      min_window_points: MIN_WINDOW_POINTS,
      missing_keys: [...missingUnion],
      fields: allDiagFields,
      field_labels: fieldLabels,
    };

    return { windows: out, keyFields: [...activeKeysUnion], diagnostics };
  }

  /**
   * 工艺隔离根治：回填存量稳态窗的 process_code（启动时调用，仅触 process_code IS NULL 行）。
   * 据 stats_json 中字段的 field_dictionary.process_code 反推：唯一非空工艺 → 回填；
   * 跨工艺/全未分类 → 保持 NULL（不臆断）。返回回填条数。幂等：已回填行不再触及。
   */
  backfillSteadyWindowProcess(): number {
    const db = getDatabase();
    let n = 0;
    try {
      const fpMap = this.fieldProcessMap();
      const rows = db.prepare("SELECT window_id, stats_json FROM steady_state_windows WHERE process_code IS NULL").all() as { window_id: number; stats_json: string }[];
      const upd = db.prepare('UPDATE steady_state_windows SET process_code = ? WHERE window_id = ?');
      db.transaction(() => {
        for (const r of rows) {
          let stats: Record<string, unknown>; try { stats = JSON.parse(r.stats_json) || {}; } catch { continue; }
          const procs = new Set<string>();
          for (const f of Object.keys(stats)) { const p = fpMap.get(f) ?? null; if (p) procs.add(p); }
          if (procs.size === 1) { upd.run([...procs][0], r.window_id); n++; }
        }
      })();
    } catch { /* 回填失败不阻断启动 */ }
    return n;
  }

  private getSetting(key: string): string | null {
    try {
      const row = getDatabase().prepare('SELECT setting_value FROM app_settings WHERE setting_key = ?').get(key) as { setting_value: string } | undefined;
      return row?.setting_value ?? null;
    } catch { return null; }
  }

  // ════ #13 历史库取数按工艺隔离 ════════════════════════════════════════════════
  // historian_samples.field_code 全局唯一，每个字段经 field_dictionary.process_code 归属
  // 唯一工艺。稳态窗/配对样本入 ML 池时若不按工艺路由，全部落入默认 needle_coke 池且
  // 特征行跨工艺串味（与 #18/#25 P4 ML 按工艺隔离同源）。以下两件工具支撑分桶路由。

  /** 字段 → 所属工艺（process_code，NULL=未分类）映射，单次查全表 */
  private fieldProcessMap(): Map<string, string | null> {
    const m = new Map<string, string | null>();
    for (const r of getDatabase().prepare('SELECT field_code, process_code FROM field_dictionary').all() as { field_code: string; process_code: string | null }[]) {
      m.set(r.field_code, r.process_code ?? null);
    }
    return m;
  }

  /**
   * 求数据键（含 `{field}__std` 等派生列）的归属工艺：先按全键查字典；查不到再剥离
   * 末段 `__suffix`（如 `__std`）按基字段查（兼容 #8 改名前缀 `pc__field` 含 `__` 的情形）。
   */
  private keyProcess(key: string, fp: Map<string, string | null>): string | null {
    return keyProcessForTest(key, fp);
  }

  /**
   * 将一条扁平样本（field→value，含 `_` 前缀元字段）按字段所属工艺分桶。
   * 单一（或零）非空工艺 → 原样单桶（key=该工艺或 undefined），与历史行为一致；
   * 跨工艺 → 每工艺一桶，仅纳入本工艺字段 + 未分类(NULL)字段（NULL 视作共享，并入各桶）。
   * 桶 key=undefined → ML 默认 needle_coke 池（沿用既有兜底）。
   */
  private splitSampleByProcess(
    sample: Record<string, unknown>,
    fp: Map<string, string | null>
  ): Map<string | undefined, Record<string, unknown>> {
    return splitSampleByProcessForTest(sample, fp);
  }

  listWindows(batchId?: number, status?: string, processCode?: string | null): SteadyWindow[] {
    const db = getDatabase();
    const conds: string[] = [];
    const args: unknown[] = [];
    if (batchId) { conds.push('batch_id = ?'); args.push(batchId); }
    if (status) { conds.push('status = ?'); args.push(status); }
    // 工艺隔离根治：指定工艺时只返回本工艺窗 + 历史遗留未分类窗（process_code IS NULL），
    //   后者经 backfillSteadyWindowProcess 已尽量回填；仍 NULL 者为跨工艺/无归属，作共享展示。
    if (processCode && String(processCode).trim()) { conds.push('(process_code = ? OR process_code IS NULL)'); args.push(String(processCode).trim()); }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    return db.prepare(`SELECT * FROM steady_state_windows ${where} ORDER BY win_start DESC`).all(...args) as SteadyWindow[];
  }

  rejectWindow(windowId: number): boolean {
    return getDatabase().prepare("UPDATE steady_state_windows SET status = 'rejected' WHERE window_id = ? AND status = 'candidate'").run(windowId).changes > 0;
  }

  // ════ 候选确认 → 样本/任务生成 ═══════════════════════════════════════════════

  /**
   * 确认稳态窗。
   * mode='ml_pool'：窗 stats → ML 训练样本（特征 = 各字段 mean + `{field}__std`），
   *   经 mlBridgeService.trainFromSamples（/train → add_samples）进数据池；
   *   labels 可选（{windowId: {labelField: value}}，等化验数据 P0-D3 配对前可手填）。
   * mode='task'：每窗生成一条 draft 任务，按图谱节点绑定（cp_graph_node_metrics）
   *   分组写入六层任务表（importSubgraph 同构），actual=mean；无绑定字段归入
   *   "历史导入"兜底装置区域。
   */
  async confirmWindows(
    windowIds: number[],
    mode: 'ml_pool' | 'task',
    extra?: { labels?: Record<number, Record<string, number>>; operatorName?: string; operatorUserId?: number | null }
  ): Promise<{ confirmed: number; taskIds?: number[]; mlTotal?: number; warning?: string; warning_item?: ServiceMessageItem }> {
    if (!Array.isArray(windowIds) || windowIds.length === 0) throw new Error('未选择任何稳态窗');
    const db = getDatabase();
    const windows = windowIds
      .map(id => db.prepare("SELECT * FROM steady_state_windows WHERE window_id = ? AND status = 'candidate'").get(id) as SteadyWindow | undefined)
      .filter((w): w is SteadyWindow => !!w);
    if (windows.length === 0) throw new Error('所选窗均不存在或已处理（仅 candidate 状态可确认）');

    if (mode === 'ml_pool') {
      // #13：按字段所属工艺分桶路由（杜绝全部落默认 needle_coke 池 + 特征行跨工艺串味）
      const fp = this.fieldProcessMap();
      // P2-03：标签字段集（产品/中间产物）。ml_pool 样本若无任一标签列 → 入池只有特征、训不出目标模型，
      //   形成「导入成功但训练样本为空（无目标）」的隐性缺口，确认后回传 warning 提示用户先做时滞配对。
      const labelFieldSet = new Set<string>(
        (db.prepare("SELECT field_code FROM field_dictionary WHERE field_category IN ('product','intermediate')")
          .all() as { field_code: string }[]).map(r => r.field_code)
      );
      let anyLabel = false;
      const byProcess = new Map<string | undefined, Record<string, unknown>[]>();
      for (const w of windows) {
        const stats = JSON.parse(w.stats_json) as Record<string, FieldWindowStats>;
        const sample: Record<string, unknown> = { _sample_weight: 1, _source: 'historian' };
        for (const [field, st] of Object.entries(stats)) {
          sample[field] = st.mean;
          sample[`${field}__std`] = st.std;
          if (labelFieldSet.has(field)) anyLabel = true;
        }
        const labels = extra?.labels?.[w.window_id];
        if (labels) {
          for (const [k, v] of Object.entries(labels)) {
            const num = parseFloat(String(v));
            if (!isNaN(num)) { sample[k] = num; anyLabel = true; }
          }
        }
        for (const [pc, sub] of this.splitSampleByProcess(sample, fp)) {
          let arr = byProcess.get(pc);
          if (!arr) { arr = []; byProcess.set(pc, arr); }
          arr.push(sub);
        }
      }
      // 逐工艺写入对应模型池；任一桶失败即抛错（不落 confirmed，可重试）
      let mlTotal = 0;
      for (const [pc, subs] of byProcess) {
        const res = await mlBridgeService.trainFromSamples(subs, pc);
        if (!res.ok) throw new Error(`ML 数据池写入失败${pc ? `（工艺 ${pc}）` : ''}: ${res.error || '未知错误'}（请确认 ML 服务在线）`);
        mlTotal = res.total ?? mlTotal;
      }
      // ML 写入成功后才落 confirmed 标记
      db.transaction(() => {
        for (const w of windows) {
          db.prepare("UPDATE steady_state_windows SET status = 'confirmed' WHERE window_id = ?").run(w.window_id);
        }
      })();
      const warningTpl = '这些稳态窗未包含任何产品质量标签（产品/中间产物字段），仅特征入池不会训练出预测目标。建议先在「化验时滞配对」补标签后再训练。';
      const warning = anyLabel ? undefined : warningTpl;
      const warning_item = anyLabel ? undefined : { tpl: warningTpl, params: {} };
      return { confirmed: windows.length, mlTotal, warning, warning_item };
    }

    // mode='task'
    const { taskRepository } = require('../repositories/task-repository') as typeof import('../repositories/task-repository');
    const { TaskType, TaskSource, ConfidentialityLevel } = require('../shared/enums') as typeof import('../shared/enums');
    const fp = this.fieldProcessMap(); // #13：窗字段所属工艺 → 落定生成任务的 process_code
    const taskIds: number[] = [];
    for (const w of windows) {
      const stats = JSON.parse(w.stats_json) as Record<string, FieldWindowStats>;
      const task = taskRepository.createTask({
        task_name: `历史稳态窗 ${w.win_start.replace('T', ' ')} ~ ${w.win_end.slice(11)}`,
        task_type: TaskType.CURRENT_OPTIMIZATION,
        task_source: TaskSource.MANUAL_CREATE,
        confidentiality_level: ConfidentialityLevel.NORMAL,
        target_summary: `由历史数据稳态窗（批次 #${w.batch_id ?? '-'}，${Object.keys(stats).length} 个字段）自动生成的分析任务`,
        creator_name: extra?.operatorName || '历史导入网关',
        creator_user_id: extra?.operatorUserId ?? null, // P0-#2：归属主键（IPC 层从 currentUser 注入）
      });
      // #13：窗内字段唯一非空工艺 → 落定任务 process_code（与 importSubgraph 1任务=1工艺同构）；
      // 跨工艺或全未分类 → 保持 NULL（不臆断归属）。
      const wProcs = new Set<string>();
      for (const field of Object.keys(stats)) { const p = fp.get(field); if (p) wProcs.add(p); }
      if (wProcs.size === 1) {
        db.prepare('UPDATE analysis_tasks SET process_code = ? WHERE id = ?').run([...wProcs][0], task.id);
      }
      db.prepare('UPDATE analysis_tasks SET linked_batch_code = ? WHERE id = ?').run(this.productionBatchCodeForWindow(w), task.id);
      this.fillTaskFromWindowStats(task.id, stats, w);
      db.prepare("UPDATE steady_state_windows SET status = 'confirmed', task_id = ? WHERE window_id = ?").run(task.id, w.window_id);
      batchTraceService.ensureTaskBatchTrace(task.id);
      taskIds.push(task.id);
    }
    return { confirmed: windows.length, taskIds };
  }

  // ════ P0-D3 多速率时滞对齐 ═══════════════════════════════════════════════════

  /**
   * 化验值（稀疏标签）与过程值（致密特征）按滞留时间错位配对。
   *
   * 对每条带 sampled_at 的化验值（产品/中间产物类字段，存于 historian_samples）：
   *   `t_feat = sampled_at − lag_minutes`，在**已确认稳态窗**中找覆盖 t_feat 的窗
   *   （win_start ≤ t_feat ≤ win_end）→ 该窗特征行（各字段 mean + `{field}__std`）
   *   + 此化验值 = 一条完整训练样本 → 入数据池。找不到窗 → 进"未配对"队列。
   *
   * 幂等：已配对化验值记入 label_pairings（UNIQUE(field,sampled_at)），重复运行自动跳过。
   * 时间一律用 JS `Date.parse` 统一解析（win_* 与 sampled_at 同口径，时区偏移相消）。
   *
   * @param opts.commit true=真正入池并记 label_pairings；false/缺省=仅预览（无副作用）
   * @param opts.selected 仅入池这些化验值（按 {field_code, sampled_at} 标识）；不传=入池全部可配对。
   *        未入选者仍出现在返回的 paired 队列、不记 label_pairings，下次仍可配对入池。
   */
  async pairLabelsWithFeatures(opts?: { commit?: boolean; selected?: Array<{ field_code: string; sampled_at: string }> }): Promise<LabelPairingResult> {
    const db = getDatabase();
    // 入选子集（commit 时按需过滤）；不传或空 → null 表示「全部入池」（向后兼容）
    const selectedSet = (opts?.selected && opts.selected.length > 0)
      ? new Set(opts.selected.map(x => x.field_code + '|' + x.sampled_at))
      : null;

    // 1. 标签字段（产品 + 中间产物；工艺/原料不作标签）→ {lag, name}
    const labelFields = new Map<string, { lag: number; name: string }>();
    for (const r of db.prepare(
      "SELECT field_code, field_name, lag_minutes FROM field_dictionary WHERE field_category IN ('product','intermediate')"
    ).all() as { field_code: string; field_name: string; lag_minutes: number }[]) {
      labelFields.set(r.field_code, { lag: Math.max(0, r.lag_minutes | 0), name: r.field_name || r.field_code });
    }
    if (labelFields.size === 0) return { paired: [], unpaired: [], already_paired: 0, committed: 0 };

    // 2. 已确认稳态窗（解析为 ms）
    const windows = (db.prepare(
      "SELECT window_id, win_start, win_end, stats_json FROM steady_state_windows WHERE status = 'confirmed'"
    ).all() as SteadyWindow[])
      .map(w => ({ window_id: w.window_id, startMs: Date.parse(w.win_start), endMs: Date.parse(w.win_end), win_start: w.win_start, win_end: w.win_end, stats_json: w.stats_json }))
      .filter(w => isFinite(w.startMs) && isFinite(w.endMs) && w.endMs >= w.startMs);

    // 3. 已配对集合（幂等去重）
    const already = new Set<string>();
    for (const r of db.prepare('SELECT label_field_code, label_sampled_at FROM label_pairings').all() as { label_field_code: string; label_sampled_at: string }[]) {
      already.add(r.label_field_code + '|' + r.label_sampled_at);
    }

    // 4. 标签字段的化验值样本
    const codes = [...labelFields.keys()];
    const ph = codes.map(() => '?').join(',');
    const labSamples = db.prepare(
      `SELECT field_code, sampled_at, value FROM historian_samples WHERE field_code IN (${ph}) AND value IS NOT NULL ORDER BY sampled_at`
    ).all(...codes) as { field_code: string; sampled_at: string; value: number }[];

    const paired: PairedLabel[] = [];
    const unpaired: UnpairedLabel[] = [];
    let alreadyCount = 0;
    // commit 用：每条配对化验值 → 一条池样本（窗特征 + 单标签），#13 按标签字段所属工艺分桶
    const fp = opts?.commit ? this.fieldProcessMap() : new Map<string, string | null>();
    const commitByProcess = new Map<string | undefined, Record<string, unknown>[]>();
    const commitRecords: { field_code: string; sampled_at: string; window_id: number }[] = [];

    for (const s of labSamples) {
      if (already.has(s.field_code + '|' + s.sampled_at)) { alreadyCount++; continue; }
      const lf = labelFields.get(s.field_code)!;
      const tMs = Date.parse(s.sampled_at);
      if (!isFinite(tMs)) continue;
      const tFeat = tMs - lf.lag * 60000;
      const w = windows.find(x => tFeat >= x.startMs && tFeat <= x.endMs);
      if (!w) {
        unpaired.push({ field_code: s.field_code, field_name: lf.name, label_value: s.value, label_sampled_at: s.sampled_at, lag_minutes: lf.lag, t_feat: new Date(tFeat).toISOString() });
        continue;
      }
      paired.push({ field_code: s.field_code, field_name: lf.name, label_value: s.value, label_sampled_at: s.sampled_at, lag_minutes: lf.lag, t_feat: new Date(tFeat).toISOString(), window_id: w.window_id, win_start: w.win_start, win_end: w.win_end });
      // 子集过滤：commit 且指定了 selected 时，仅入池入选者；未入选仍留在 paired 队列待下次。
      if (opts?.commit && (!selectedSet || selectedSet.has(s.field_code + '|' + s.sampled_at))) {
        const labelProc = fp.get(s.field_code) ?? null; // 标签字段工艺 → 样本归属
        const stats = JSON.parse(w.stats_json) as Record<string, FieldWindowStats>;
        const sample: Record<string, unknown> = { _sample_weight: 1, _source: 'historian_paired' };
        for (const [field, st] of Object.entries(stats)) {
          // #13：仅纳入与标签同工艺（或未分类）的特征，杜绝跨工艺特征串入同一行
          const fproc = fp.get(field) ?? null;
          if (labelProc && fproc && fproc !== labelProc) continue;
          sample[field] = st.mean; sample[`${field}__std`] = st.std;
        }
        sample[s.field_code] = s.value; // 标签列
        const pcKey = labelProc ?? undefined; // undefined → ML 默认 needle_coke 池
        let arr = commitByProcess.get(pcKey);
        if (!arr) { arr = []; commitByProcess.set(pcKey, arr); }
        arr.push(sample);
        commitRecords.push({ field_code: s.field_code, sampled_at: s.sampled_at, window_id: w.window_id });
      }
    }

    let committed = 0, mlTotal: number | undefined;
    if (opts?.commit && commitRecords.length > 0) {
      // 逐工艺写对应模型池；任一桶失败即抛错（不记 label_pairings，事务后置保证可重试）
      let total = 0;
      for (const [pc, subs] of commitByProcess) {
        const res = await mlBridgeService.trainFromSamples(subs, pc);
        if (!res.ok) throw new Error(`ML 数据池写入失败${pc ? `（工艺 ${pc}）` : ''}: ${res.error || '未知错误'}（请确认 ML 服务在线）`);
        total = res.total ?? total;
      }
      mlTotal = total;
      const ins = db.prepare('INSERT OR IGNORE INTO label_pairings (label_field_code, label_sampled_at, window_id) VALUES (?, ?, ?)');
      db.transaction(() => {
        for (const r of commitRecords) { ins.run(r.field_code, r.sampled_at, r.window_id); committed++; }
      })();
    }

    return { paired, unpaired, already_paired: alreadyCount, committed, mlTotal };
  }

  /**
   * P0-D3 辅助：图谱滞留时间估算（估算起点，人工可改）。
   * 从标签字段绑定节点沿上游路径累加 Σ(节点容积 ÷ 入边设计流量) × 60（分钟）。
   * 容积取节点 class_attrs_json 的容积类键；流量取该节点入边 flow_quantity 之和。
   * 单位口径不一致时（kg/h vs m³/h）结果仅作起点参考——故标注"估算"。
   * 任一环节缺数据则跳过该跳；无可估算返回 { minutes: null }。
   */
  estimateResidenceTime(fieldCode: string): { minutes: number | null; hops: Array<{ node: string; volume: number; flow: number; minutes: number }>; note: string } {
    const db = getDatabase();
    const hops: Array<{ node: string; volume: number; flow: number; minutes: number }> = [];
    try {
      const VOL_KEYS = ['volume', 'volume_m3', '容积', '持液量', '反应器容积', '塔容积'];
      const findVolume = (attrsJson: string | null): number | null => {
        if (!attrsJson) return null;
        let a: Record<string, unknown>; try { a = JSON.parse(attrsJson); } catch { return null; }
        if (!a || typeof a !== 'object') return null;
        for (const k of VOL_KEYS) {
          const v = a[k]; const num = typeof v === 'number' ? v : (typeof v === 'string' ? parseFloat(v) : NaN);
          if (isFinite(num) && num > 0) return num;
        }
        return null;
      };
      // 起点节点：绑定该字段的节点
      const start = db.prepare('SELECT node_id FROM cp_graph_node_metrics WHERE field_code = ? LIMIT 1').get(fieldCode) as { node_id: string } | undefined;
      if (!start) return { minutes: null, hops, note: '该字段未绑定图谱节点，无法估算' };

      const visited = new Set<string>();
      let cur: string | null = start.node_id;
      let total = 0;
      while (cur && !visited.has(cur)) {
        visited.add(cur);
        const node = db.prepare('SELECT node_id, display_name, class_attrs_json FROM cp_graph_nodes WHERE node_id = ? AND is_active = 1').get(cur) as { node_id: string; display_name: string; class_attrs_json: string | null } | undefined;
        if (!node) break;
        const vol = findVolume(node.class_attrs_json);
        // 入边设计流量之和
        const inEdges = db.prepare('SELECT flow_quantity FROM cp_graph_edges WHERE to_node = ? AND is_active = 1 AND flow_quantity IS NOT NULL').all(cur) as { flow_quantity: number }[];
        const flow = inEdges.reduce((s, e) => s + (e.flow_quantity > 0 ? e.flow_quantity : 0), 0);
        if (vol != null && flow > 0) {
          const mins = (vol / flow) * 60;
          hops.push({ node: node.display_name, volume: vol, flow, minutes: Math.round(mins * 10) / 10 });
          total += mins;
        }
        // 上游：取第一条入边的源节点（主路径近似）
        const up = db.prepare('SELECT from_node FROM cp_graph_edges WHERE to_node = ? AND is_active = 1 ORDER BY created_at ASC LIMIT 1').get(cur) as { from_node: string } | undefined;
        cur = up ? up.from_node : null;
      }
      if (hops.length === 0) return { minutes: null, hops, note: '上游路径缺少容积或设计流量数据，无法估算' };
      return { minutes: Math.round(total), hops, note: '沿上游主路径累加 Σ(容积÷入边设计流量)×60；单位口径需人工核对，仅作起点' };
    } catch (e) {
      return { minutes: null, hops, note: '估算异常：' + (e as Error).message };
    }
  }

  /**
   * 按图谱节点绑定把窗口统计写入任务六层表（importSubgraph 同构精简版）。
   * 字段 → 绑定节点（cp_graph_node_metrics）→ 节点类型决定落表：
   *   source → task_raw_materials + metric_values（value_number=mean）
   *   sink   → task_product_result_values（actual_value_number=mean）
   *   sample → task_stage_result_values（current_value_number=mean）
   *   其余设备 → task_device_areas/stages/units + task_process_metric_values
   *             （actual_value=current_value=mean，fluctuation_value=std）
   * 未绑定任何节点的字段统一归入"历史导入"兜底装置区域。
   */
  private fillTaskFromWindowStats(taskId: number, stats: Record<string, FieldWindowStats>, win: SteadyWindow): void {
    const db = getDatabase();
    interface BoundInfo { node_id: string; node_type: string; display_name: string; node_code: string | null; parent_area_code: string | null; parent_stage_code: string | null; field_name: string; unit: string | null; is_external_send: number }
    const bindStmt = db.prepare(`
      SELECT n.node_id, n.node_type, n.display_name, n.node_code, n.parent_area_code, n.parent_stage_code,
             fd.field_name, fd.unit, m.is_external_send
      FROM cp_graph_node_metrics m
      JOIN cp_graph_nodes n ON n.node_id = m.node_id AND n.is_active = 1
      JOIN field_dictionary fd ON fd.field_code = m.field_code
      WHERE m.field_code = ?
    `);
    const fieldNameStmt = db.prepare('SELECT field_name, unit FROM field_dictionary WHERE field_code = ?');

    interface UnitGroup { areaCode: string; stageCode: string; node: BoundInfo | null; fields: { code: string; name: string; unit: string | null; ext: number; st: FieldWindowStats }[] }
    const deviceGroups = new Map<string, UnitGroup>(); // key = node_id 或 '__fallback__'
    const sourceFields: { node: BoundInfo; code: string; st: FieldWindowStats }[] = [];
    const sinkFields: { node: BoundInfo; code: string; st: FieldWindowStats }[] = [];
    const sampleFields: { node: BoundInfo; code: string; st: FieldWindowStats }[] = [];

    for (const [code, st] of Object.entries(stats)) {
      const bind = bindStmt.get(code) as BoundInfo | undefined;
      if (bind && bind.node_type === 'source') { sourceFields.push({ node: bind, code, st }); continue; }
      if (bind && bind.node_type === 'sink') { sinkFields.push({ node: bind, code, st }); continue; }
      if (bind && bind.node_type === 'sample') { sampleFields.push({ node: bind, code, st }); continue; }
      const key = bind ? bind.node_id : '__fallback__';
      let g = deviceGroups.get(key);
      if (!g) {
        g = bind
          ? { areaCode: bind.parent_area_code || '装置区', stageCode: bind.parent_stage_code || '主工段', node: bind, fields: [] }
          : { areaCode: '历史导入', stageCode: '未绑定测点', node: null, fields: [] };
        deviceGroups.set(key, g);
      }
      const meta = bind ?? (fieldNameStmt.get(code) as { field_name: string; unit: string | null } | undefined);
      g.fields.push({ code, name: meta?.field_name || code, unit: meta?.unit ?? null, ext: bind?.is_external_send ?? 0, st });
    }

    db.transaction(() => {
      // 设备字段：area → stage → unit → metric_values
      const areaIds = new Map<string, number>();
      const stageIds = new Map<string, number>();
      let areaIdx = 0, stageIdx = 0, unitIdx = 0;
      for (const [, g] of deviceGroups) {
        let areaId = areaIds.get(g.areaCode);
        if (areaId === undefined) {
          areaId = db.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?, ?, ?, ?)')
            .run(taskId, g.areaCode, g.areaCode, areaIdx++).lastInsertRowid as number;
          areaIds.set(g.areaCode, areaId);
        }
        const stageKey = `${g.areaCode}::${g.stageCode}`;
        let stageId = stageIds.get(stageKey);
        if (stageId === undefined) {
          stageId = db.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?, ?, ?, ?, ?)')
            .run(taskId, areaId, g.stageCode, g.stageCode, stageIdx++).lastInsertRowid as number;
          stageIds.set(stageKey, stageId);
        }
        const unitCode = g.node ? (g.node.node_code || g.node.node_id.slice(-8)) : 'HIST_IMPORT';
        const unitName = g.node ? g.node.display_name : '历史导入（未绑定测点）';
        const unitId = db.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index, is_key_unit) VALUES (?, ?, ?, ?, ?, ?, 0)')
          .run(taskId, stageId, unitCode, unitName, g.node?.node_type ?? 'unit', unitIdx++).lastInsertRowid as number;
        for (const f of g.fields) {
          db.prepare(`
            INSERT INTO task_process_metric_values
              (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, unit,
               is_external_send, actual_value, current_value, average_value, fluctuation_value,
               sampled_at, data_source)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(taskId, stageId, unitId, f.code, f.name, f.unit, f.ext, f.st.mean, f.st.mean, f.st.mean, f.st.std,
                 win.win_start, 'historian');
        }
      }

      // source 字段 → 原料 + 检验值（按节点分组）
      const historianMaterialBatch = this.materialBatchCodeForWindow(win);
      const matIds = new Map<string, number>();
      for (const { node, code, st } of sourceFields) {
        let matId = matIds.get(node.node_id);
        if (matId === undefined) {
          matId = db.prepare('INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name, material_batch_code, source_note, is_replaceable) VALUES (?, ?, ?, ?, ?, 1)')
            .run(taskId, node.node_code || node.node_id.slice(-8), node.display_name, historianMaterialBatch, `历史导入批次 #${win.batch_id ?? '-'} / 稳态窗 #${win.window_id}`).lastInsertRowid as number;
          matIds.set(node.node_id, matId);
        }
        db.prepare('INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number, unit, is_external_send, sampled_at, data_source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(taskId, matId, code, node.field_name, st.mean, node.unit, node.is_external_send, win.win_start, 'historian');
      }

      // sink 字段 → 产品质量结果
      for (const { node, code, st } of sinkFields) {
        db.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number, current_value_number, unit, sampled_at, data_source) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(taskId, code, node.field_name, st.mean, st.mean, node.unit, win.win_start, 'historian');
      }

      // sample 字段 → 中间产物结果（挂兜底 stage：取已建任一 stage，无则建一个）
      if (sampleFields.length > 0) {
        let stageId = (db.prepare('SELECT id FROM task_process_stages WHERE task_id = ? LIMIT 1').get(taskId) as { id: number } | undefined)?.id;
        if (stageId === undefined) {
          const areaId = db.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?, ?, ?, 0)')
            .run(taskId, '历史导入', '历史导入').lastInsertRowid as number;
          stageId = db.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?, ?, ?, ?, 0)')
            .run(taskId, areaId, '采样点', '采样点').lastInsertRowid as number;
        }
        for (const { node, code, st } of sampleFields) {
          db.prepare('INSERT INTO task_stage_result_values (task_id, task_process_stage_id, result_code, result_name, current_value_number, unit) VALUES (?, ?, ?, ?, ?, ?)')
            .run(taskId, stageId, code, node.field_name, st.mean, node.unit);
        }
      }

      // 任务备注追加窗口溯源信息
      db.prepare('UPDATE analysis_tasks SET expert_note = ? WHERE id = ?')
        .run(`数据来源：历史导入稳态窗 #${win.window_id}（${win.win_start} ~ ${win.win_end}）`, taskId);
    })();
  }

  private productionBatchCodeForWindow(win: SteadyWindow): string {
    const batchPart = win.batch_id == null ? 'NA' : String(win.batch_id);
    return `HIST-B${batchPart}-W${win.window_id}`;
  }

  private materialBatchCodeForWindow(win: SteadyWindow): string {
    const batchPart = win.batch_id == null ? 'NA' : String(win.batch_id);
    return `HIST-B${batchPart}-RAW`;
  }

  // ════ G8 历史相似工况检索（MASS）═══════════════════════════════════════════

  /**
   * 给定字段 + 查询时间窗 [tFrom, tTo]，在该字段全历史滑窗中用 MASS 找 top-k 最相似片段，
   * 映射回时间戳 + 富化当期事件 + 返回曲线值（供 UI 叠加对比）。
   * 需 ML 服务在线（MASS 在 ml/server.py 用 numpy FFT 实现）。
   */
  async findSimilarEpisodes(fieldCode: string, tFrom: string, tTo: string, topK = 3): Promise<{
    ok: boolean;
    episodes?: Array<{ win_start: string; win_end: string; distance: number; values: number[]; events: Array<{ event_type: string; severity: string; started_at: string; description: string | null }> }>;
    query_values?: number[]; query_len?: number; series_len?: number; error?: string;
  }> {
    if (!fieldCode) throw new Error('fieldCode 不能为空');
    const db = getDatabase();
    const all = db.prepare(
      'SELECT sampled_at, value FROM historian_samples WHERE field_code = ? AND value IS NOT NULL ORDER BY sampled_at LIMIT 100000'
    ).all(fieldCode) as { sampled_at: string; value: number }[];
    if (all.length < 8) return { ok: false, error: '该字段历史样本不足（<8 点）' };
    const series = all.map(r => r.value);
    const times = all.map(r => r.sampled_at);
    // 查询窗 = [tFrom, tTo] 在全历史中的连续区间（ISO 本地字符串可直接比较）
    let qStart = -1, qEnd = -1;
    for (let i = 0; i < times.length; i++) {
      if (qStart < 0 && times[i] >= tFrom) qStart = i;
      if (times[i] <= tTo) qEnd = i;
    }
    if (qStart < 0 || qEnd < qStart) return { ok: false, error: '查询时间窗内无样本' };
    const m = qEnd - qStart + 1;
    if (m < 4) return { ok: false, error: '查询窗样本过少（<4 点），请扩大时间窗' };
    const query = series.slice(qStart, qStart + m);
    const res = await mlBridgeService.similarEpisodes(query, series, topK, qStart);
    if (!res.ok || !res.episodes) return { ok: false, error: res.error || 'MASS 检索失败（请确认 ML 服务在线）' };
    // P5：相似工况富化按工艺过滤——MASS 检索本身已按单字段隔离（field_code 全局唯一→唯一工艺），
    // 但事件富化此前纯按时间窗拉全部 process_events，会把他工艺事件混进本字段的工况片段。
    // 推导查询字段所属工艺，仅保留「本工艺事件」+「无工艺归属的装置级事件」，剔除他工艺事件。
    const queryProcess = (db.prepare(
      'SELECT process_code FROM field_dictionary WHERE field_code = ?'
    ).get(fieldCode) as { process_code: string | null } | undefined)?.process_code ?? null;
    const taskPcStmt = db.prepare('SELECT process_code FROM analysis_tasks WHERE id = ?');
    const nodePcStmt = db.prepare('SELECT process_code FROM cp_graph_nodes WHERE node_id = ?');
    // 计算单条事件的工艺归属集合（task 工艺 ∪ 影响节点工艺）；空集=无归属（装置级/全局）。
    const eventProcessSet = (ev: { task_id: number | null; affected_node_ids_json: string | null }): Set<string> => {
      const set = new Set<string>();
      if (ev.task_id != null) {
        const pc = (taskPcStmt.get(ev.task_id) as { process_code: string | null } | undefined)?.process_code;
        if (pc) set.add(pc);
      }
      if (ev.affected_node_ids_json) {
        try {
          const ids = JSON.parse(ev.affected_node_ids_json);
          if (Array.isArray(ids)) {
            for (const id of ids) {
              const pc = (nodePcStmt.get(id) as { process_code: string | null } | undefined)?.process_code;
              if (pc) set.add(pc);
            }
          }
        } catch { /* 损坏 JSON 视为无归属 */ }
      }
      return set;
    };
    // 查询字段未分类（process_code 为空）→ 不过滤（保持原全量富化行为，无工艺语境可依据）。
    const isEventRelevant = (set: Set<string>): boolean =>
      queryProcess == null || set.size === 0 || set.has(queryProcess);
    const eventStmt = db.prepare(
      `SELECT event_type, severity, started_at, description, task_id, affected_node_ids_json
       FROM process_events
       WHERE started_at >= ? AND started_at <= ? ORDER BY started_at LIMIT 100`
    );
    const episodes = res.episodes.map(ep => {
      const s = ep.start_idx;
      const e = Math.min(series.length - 1, s + m - 1);
      const ws = times[s], we = times[e];
      const raw = eventStmt.all(ws, we) as Array<{ event_type: string; severity: string; started_at: string; description: string | null; task_id: number | null; affected_node_ids_json: string | null }>;
      const events = raw
        .filter(ev => isEventRelevant(eventProcessSet(ev)))
        .slice(0, 20)
        .map(ev => ({ event_type: ev.event_type, severity: ev.severity, started_at: ev.started_at, description: ev.description }));
      return { win_start: ws, win_end: we, distance: ep.distance, values: series.slice(s, s + m), events };
    });
    return { ok: true, episodes, query_values: query, query_len: m, series_len: series.length };
  }

  // ════ T-2/T-1/T₀ 时序回填 ═══════════════════════════════════════════════════

  /**
   * 任务编辑器「从历史库取时序」：给定锚点 T₀ 与间隔，对每个字段最近邻（±15min 容差）
   * 取 T₀ / T₀-interval / T₀-2×interval 三个时刻的值。查不到的留 null。
   */
  queryTemporal(fieldCodes: string[], t0Iso: string, intervalMins: number): Record<string, { t0: number | null; t_minus_1: number | null; t_minus_2: number | null }> {
    if (!Array.isArray(fieldCodes) || fieldCodes.length === 0) throw new Error('fieldCodes 不能为空');
    const t0Ms = new Date(t0Iso).getTime();
    if (isNaN(t0Ms)) throw new Error(`锚点时刻无法解析: ${t0Iso}`);
    const interval = intervalMins > 0 ? intervalMins : 120;
    const db = getDatabase();
    // SQL 仅做范围过滤（本地 ISO 同格式字符串比较安全）；最近邻在 JS 计算，
    // 避免 strftime('%s') 把无时区的本地 ISO 当 UTC 解释造成时区偏移 bug。
    const stmt = db.prepare(`
      SELECT sampled_at, value FROM historian_samples
      WHERE field_code = ? AND sampled_at BETWEEN ? AND ?
    `);
    const toLocal = (ms: number) => {
      const d = new Date(ms);
      const p = (n: number) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    };
    const lookup = (fieldCode: string, targetMs: number): number | null => {
      const rows = stmt.all(
        fieldCode,
        toLocal(targetMs - TEMPORAL_TOLERANCE_MS),
        toLocal(targetMs + TEMPORAL_TOLERANCE_MS),
      ) as { sampled_at: string; value: number }[];
      let best: number | null = null;
      let bestDist = Infinity;
      for (const r of rows) {
        const dist = Math.abs(new Date(r.sampled_at).getTime() - targetMs);
        if (dist < bestDist) { bestDist = dist; best = r.value; }
      }
      return best;
    };
    const out: Record<string, { t0: number | null; t_minus_1: number | null; t_minus_2: number | null }> = {};
    for (const fc of fieldCodes) {
      out[fc] = {
        t0: lookup(fc, t0Ms),
        t_minus_1: lookup(fc, t0Ms - interval * 60_000),
        t_minus_2: lookup(fc, t0Ms - 2 * interval * 60_000),
      };
    }
    return out;
  }

  // ════ 数据浏览 ═══════════════════════════════════════════════════════════

  querySamples(fieldCode: string, fromIso?: string, toIso?: string, limit?: number): { sampled_at: string; value: number }[] {
    if (!fieldCode) throw new Error('fieldCode 不能为空');
    const db = getDatabase();
    const conds = ['field_code = ?'];
    const args: unknown[] = [fieldCode];
    if (fromIso) { conds.push('sampled_at >= ?'); args.push(fromIso); }
    if (toIso) { conds.push('sampled_at <= ?'); args.push(toIso); }
    const lim = Math.min(Math.max(parseInt(String(limit ?? 5000), 10) || 5000, 1), 50000);
    return db.prepare(
      `SELECT sampled_at, value FROM historian_samples WHERE ${conds.join(' AND ')} ORDER BY sampled_at LIMIT ${lim}`
    ).all(...args) as { sampled_at: string; value: number }[];
  }

  /** 数据浏览辅助：列出 historian_samples 中实际存在数据的字段及样本数。 */
  listSampleFields(): { field_code: string; field_name: string | null; unit: string | null; sample_count: number; time_from: string; time_to: string }[] {
    const db = getDatabase();
    return db.prepare(`
      SELECT s.field_code, fd.field_name, fd.unit,
             COUNT(*) AS sample_count, MIN(s.sampled_at) AS time_from, MAX(s.sampled_at) AS time_to
      FROM historian_samples s
      LEFT JOIN field_dictionary fd ON fd.field_code = s.field_code
      GROUP BY s.field_code ORDER BY s.field_code
    `).all() as { field_code: string; field_name: string | null; unit: string | null; sample_count: number; time_from: string; time_to: string }[];
  }

  /**
   * H3 历史越限回放审计（离线回放，禁止演化为实时推送）
   *
   * 两级区分：
   *   软越限 = 超出 field_dictionary.safe_range_min/max（设计操作区间，琥珀）
   *   硬越限 = 超出 industrial_limits.min_value/max_value（enabled=1，绝对物理极值，红）
   *
   * 相邻两点间隔超过 gapMins（默认 60 min）则视为不同越限段。
   */
  replayViolations(opts: {
    batchId?: number;
    fromIso?: string;
    toIso?: string;
    fieldCodes?: string[];
    gapMins?: number;
  }): ViolationReport[] {
    const db = getDatabase();
    const gapMs = (opts.gapMins ?? 60) * 60 * 1000;

    // 构建样本过滤条件
    const conds: string[] = [];
    const args: unknown[] = [];
    if (opts.batchId != null) { conds.push('s.batch_id = ?'); args.push(opts.batchId); }
    if (opts.fromIso) { conds.push("s.sampled_at >= ?"); args.push(opts.fromIso); }
    if (opts.toIso) { conds.push("s.sampled_at <= ?"); args.push(opts.toIso); }
    if (opts.fieldCodes && opts.fieldCodes.length > 0) {
      conds.push(`s.field_code IN (${opts.fieldCodes.map(() => '?').join(',')})`);
      args.push(...opts.fieldCodes);
    }
    const wherePart = conds.length > 0 ? 'WHERE ' + conds.join(' AND ') : '';

    type SampleRow = {
      field_code: string; sampled_at: string; value: number;
      field_name: string | null; unit: string | null;
      safe_min: number | null; safe_max: number | null;
      hard_min: number | null; hard_max: number | null;
    };
    const rows = db.prepare(`
      SELECT s.field_code, s.sampled_at, s.value,
             fd.field_name, fd.unit,
             fd.safe_range_min AS safe_min, fd.safe_range_max AS safe_max,
             il.min_value      AS hard_min, il.max_value      AS hard_max
      FROM   historian_samples s
      LEFT JOIN field_dictionary  fd ON fd.field_code = s.field_code
      LEFT JOIN industrial_limits il ON il.param_code  = s.field_code AND il.enabled = 1
      ${wherePart}
      ORDER BY s.field_code, s.sampled_at
    `).all(...args) as SampleRow[];

    // 按字段分组并识别越限段
    const byField = new Map<string, SampleRow[]>();
    for (const r of rows) {
      if (!byField.has(r.field_code)) byField.set(r.field_code, []);
      byField.get(r.field_code)!.push(r);
    }

    const reports: ViolationReport[] = [];

    byField.forEach((samples, fieldCode) => {
      const meta = samples[0];
      const segments: ViolationSegment[] = [];
      let cur: ViolationSegment | null = null;

      for (const s of samples) {
        const viol = _classifyViolation(s.value, s.safe_min, s.safe_max, s.hard_min, s.hard_max);
        if (!viol) {
          cur = null;
          continue;
        }
        const ts = new Date(s.sampled_at).getTime();
        if (cur && cur.type === viol.type && cur.direction === viol.direction) {
          const prevTs = new Date(cur.end).getTime();
          if (ts - prevTs <= gapMs) {
            // 延续当前段
            cur.end = s.sampled_at;
            cur.sample_count++;
            const dev = Math.abs(s.value - viol.limit_val);
            if (dev > cur.max_deviation) { cur.max_deviation = dev; cur.max_val = s.value; }
            continue;
          }
        }
        // 新段
        const dev = Math.abs(s.value - viol.limit_val);
        cur = { start: s.sampled_at, end: s.sampled_at, type: viol.type, direction: viol.direction, sample_count: 1, max_val: s.value, limit_val: viol.limit_val, max_deviation: dev };
        segments.push(cur);
      }

      if (segments.length === 0) return;

      let totalDurMins = 0;
      let globalMaxDev = 0;
      for (const seg of segments) {
        const durMs = new Date(seg.end).getTime() - new Date(seg.start).getTime();
        totalDurMins += Math.max(durMs / 60000, 0);
        if (seg.max_deviation > globalMaxDev) globalMaxDev = seg.max_deviation;
      }

      reports.push({
        field_code: fieldCode,
        field_name: meta.field_name,
        unit: meta.unit,
        violation_count: segments.reduce((s, g) => s + g.sample_count, 0),
        violation_duration_mins: Math.round(totalDurMins * 10) / 10,
        max_deviation: Math.round(globalMaxDev * 10000) / 10000,
        segments,
        safe_min: meta.safe_min,
        safe_max: meta.safe_max,
        hard_min: meta.hard_min,
        hard_max: meta.hard_max,
      });
    });

    return reports;
  }

  // ════ P0-D2 周期轨迹特征 ════════════════════════════════════════════════════

  /**
   * P0-D2：周期轨迹特征——把周期设备的整周期曲线压缩为有物理含义的轨迹特征
   * （批过程数据分析标准方法）。
   *
   * 输入：operation_cycles 行（须已结束，ended_at 非空）+ 该周期时间窗内、
   * 该节点绑定字段（cp_graph_node_metrics）的 historian_samples。
   *
   * 输出（每字段，⚠ 特征契约·命名一经确定永不更改，训练/预测/谱系三方依赖）：
   *   __cyc_max / __cyc_min / __cyc_mean
   *   __cyc_rise_rate（前 1/4 段线性回归斜率，单位/小时）
   *   __cyc_integral（梯形积分，量纲=值×小时）
   *
   * 缓存写入 cycle_features（PRIMARY KEY (cycle_id, field_code)），按
   * (cycle_id, field_code) upsert 实现幂等重算。周期未结束/无绑定字段/字段
   * 样本不足（< MIN_WINDOW_POINTS）时静默跳过该字段（不阻断主流程）。
   *
   * 触发：cycle:end IPC 成功后调用（src/main/ipc/cycles.ts）。
   */
  computeCycleFeatures(cycleId: number): { computedFields: number } {
    const db = getDatabase();
    const cycle = db.prepare(
      'SELECT cycle_id, node_id, started_at, ended_at FROM operation_cycles WHERE cycle_id = ?'
    ).get(cycleId) as { cycle_id: number; node_id: string; started_at: string; ended_at: string | null } | undefined;
    if (!cycle || !cycle.ended_at) return { computedFields: 0 };

    const startMs = new Date(cycle.started_at).getTime();
    const endMs = new Date(cycle.ended_at).getTime();
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return { computedFields: 0 };

    const metrics = graphRepository.listNodeMetrics(cycle.node_id);
    if (metrics.length === 0) return { computedFields: 0 };

    const now = new Date().toISOString();
    const upsert = db.prepare(`
      INSERT INTO cycle_features (cycle_id, field_code, features_json, computed_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(cycle_id, field_code) DO UPDATE SET features_json = excluded.features_json, computed_at = excluded.computed_at
    `);
    const sampleStmt = db.prepare(
      'SELECT sampled_at, value FROM historian_samples WHERE field_code = ? AND sampled_at >= ? AND sampled_at <= ? ORDER BY sampled_at'
    );

    let computedFields = 0;
    const tx = db.transaction(() => {
      for (const m of metrics) {
        const samples = sampleStmt.all(m.field_code, cycle.started_at, cycle.ended_at) as { sampled_at: string; value: number }[];
        if (samples.length < MIN_WINDOW_POINTS) continue;

        const points = samples.map(s => ({ tMs: new Date(s.sampled_at).getTime(), v: s.value }));
        const values = points.map(p => p.v);
        const max = Math.max(...values);
        const min = Math.min(...values);
        const mean = values.reduce((a, b) => a + b, 0) / values.length;

        // 前 1/4 段斜率（线性回归，单位/小时；相对周期起点的相对时间，避免大数运算误差）
        const quarterMs = startMs + 0.25 * (endMs - startMs);
        const firstQuarter = points.filter(p => p.tMs <= quarterMs).map(p => ({ tMs: p.tMs - startMs, v: p.v }));
        const riseRate = firstQuarter.length >= 2 ? linregStats(firstQuarter).slope : 0;

        // 梯形积分（量纲=值×小时）
        let integral = 0;
        for (let i = 0; i < points.length - 1; i++) {
          const dtHours = (points[i + 1].tMs - points[i].tMs) / 3_600_000;
          integral += (points[i].v + points[i + 1].v) / 2 * dtHours;
        }

        const stats = {
          max: Math.round(max * 1e6) / 1e6,
          min: Math.round(min * 1e6) / 1e6,
          mean: Math.round(mean * 1e6) / 1e6,
          rise_rate: Math.round(riseRate * 1e6) / 1e6,
          integral: Math.round(integral * 1e6) / 1e6,
        };

        upsert.run(cycleId, m.field_code, JSON.stringify(stats), now);
        computedFields++;
      }
    });
    tx();

    return { computedFields };
  }
}

// ── H3 辅助类型与纯函数 ────────────────────────────────────────────────────────

export interface ViolationSegment {
  start: string;
  end: string;
  type: 'soft' | 'hard';
  direction: 'low' | 'high';
  sample_count: number;
  max_val: number;
  limit_val: number;
  max_deviation: number;
}

export interface ViolationReport {
  field_code: string;
  field_name: string | null;
  unit: string | null;
  violation_count: number;
  violation_duration_mins: number;
  max_deviation: number;
  segments: ViolationSegment[];
  safe_min: number | null;
  safe_max: number | null;
  hard_min: number | null;
  hard_max: number | null;
}

function _classifyViolation(
  val: number,
  safeMin: number | null, safeMax: number | null,
  hardMin: number | null, hardMax: number | null,
): { type: 'soft' | 'hard'; direction: 'low' | 'high'; limit_val: number } | null {
  // 硬越限优先（物理极值绝对不可逾越）
  if (hardMin != null && val < hardMin) return { type: 'hard', direction: 'low',  limit_val: hardMin };
  if (hardMax != null && val > hardMax) return { type: 'hard', direction: 'high', limit_val: hardMax };
  // 软越限（设计操作区间，仅在有限制配置时才检测）
  if (safeMin != null && val < safeMin) return { type: 'soft', direction: 'low',  limit_val: safeMin };
  if (safeMax != null && val > safeMax) return { type: 'soft', direction: 'high', limit_val: safeMax };
  return null;
}

export const historianImportService = new HistorianImportService();
