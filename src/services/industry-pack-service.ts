/**
 * G0 行业包机制（通用化架构）—— 跨工艺适配的总开关
 *
 * 目标：所有工艺专属知识（区域/工段/字段字典/字段分级/产品/原料/约束规则/物理极值/
 * 设备类目/周期类型/领域提示词…）从代码默认值剥离为可导入导出的「行业包」(.cgpack)。
 * 针状焦延迟焦化装置降级为「出厂内置第一包」（BUILTIN_NEEDLE_COKE_PACK）。
 * 软件由「针状焦工具」变为「化工平台 + 行业包」：A 厂配置→导出→B 厂导入即用。
 *
 * 设计纪律：
 *  1. 本服务不 import database.ts（避免循环依赖）——所有写库均通过传入的 db 句柄。
 *  2. importPack 全程单事务（任一段失败整体回滚）。
 *  3. 各行业知识表写入时打 pack_id 溯源标记（NULL=本厂自建）。
 *  4. monotonic_priors 折叠进 field_dictionary.monotonic_json（单一事实来源，不单列一段）。
 *  5. unit_enums / baseline_formulas / lag_defaults / prompt_domain_block 无专属表，
 *     存 app_settings JSON（前向兼容；prompt_domain_block 已被 prompt-rendering 消费）。
 */
import crypto from 'crypto';
import { semanticHashRef } from '../shared/contracts/canonical-hash';
import type Database from 'better-sqlite3';
import { invalidateQuantityMetadataCaches } from './quantity-cache-epoch';
import { invalidatedRepeatabilityNote } from './repeatability-unit-change';
import { normalizeUnitCode } from './industrial-quantity-service';
import { validateExprAst, type ExprNode } from './expression-ast';
import { canonicalBindingJson, parseBinding } from './constraint-rule-binding';

// ── 行业包格式类型 ──────────────────────────────────────────────────────────
export interface PackManifest {
  pack_id: string;
  pack_name: string;
  industry: string;
  version: string;
  created_by: string;
  schema_version: number;
  created_at?: string;
  /** 阶段 A：包所属工艺标识（对应 process_defs.process_code） */
  process_code?: string;
}

export interface PackRawMaterialMetric { field_code: string; field_name: string; unit: string | null; sort_order: number; description?: string | null; }
export interface PackRawMaterial {
  material_code: string; material_name: string; material_category: string | null;
  default_unit: string | null; description?: string | null; sort_order: number;
  metrics: PackRawMaterialMetric[];
}
export interface PackProductMetric { field_code: string; field_name: string; unit: string | null; sort_order: number; }
export interface PackProduct {
  product_code: string; product_name: string; product_type: string;
  default_unit: string | null; description?: string | null; sort_order: number;
  metrics: PackProductMetric[];
}
/**
 * Q-206：字段字典的语义 / 计量 / 可调（MV）扩展列。导出再导入必须全列保真。
 * 只列「随字段定义走」的列；source_profile_id / source_tag / asset_id 属现场来源绑定，不进包。
 */
export const PACK_FIELD_EXT_COLUMNS = [
  'variable_type', 'variable_role', 'is_manipulable', 'can_ml_input', 'can_econ_input',
  'normal_range_min', 'normal_range_max', 'max_step_change', 'is_steady_required', 'lag_minutes',
  'fluid', 'phase_hint', 'is_computed', 'compute_expr',
  'quantity_kind', 'canonical_unit', 'value_semantics', 'instrument_role', 'decision_role', 'medium', 'phase',
  'basis_mass_or_molar', 'basis_dry_or_wet', 'basis_actual_or_standard', 'basis_ref_temperature_c', 'basis_ref_pressure_kpa',
  'sampling_period_s', 'expected_lag_min_s', 'expected_lag_max_s', 'control_relation',
  'mapping_status', 'mapping_confidence',
  'installation_position', 'instrument_range_min', 'instrument_range_max',
  'calibration_valid_from', 'calibration_valid_until', 'measurement_status',
] as const;
const PACK_FIELD_EXT_TEXT_COLUMNS: ReadonlySet<string> = new Set([
  'variable_type', 'variable_role', 'fluid', 'phase_hint', 'compute_expr', 'quantity_kind', 'canonical_unit', 'value_semantics',
  'instrument_role', 'decision_role', 'medium', 'phase', 'basis_mass_or_molar', 'basis_dry_or_wet', 'basis_actual_or_standard',
  'control_relation', 'mapping_status', 'installation_position', 'calibration_valid_from', 'calibration_valid_until', 'measurement_status',
]);
/** 这些列在库里是 NOT NULL（带默认值），包里写 null 时忽略。 */
const PACK_FIELD_EXT_NOT_NULL_COLUMNS: ReadonlySet<string> = new Set([
  'is_manipulable', 'can_ml_input', 'can_econ_input', 'is_steady_required', 'lag_minutes', 'is_computed',
  'quantity_kind', 'value_semantics', 'instrument_role', 'decision_role', 'phase', 'control_relation',
  'mapping_status', 'mapping_confidence', 'measurement_status',
]);
export type PackFieldExt = Partial<Record<typeof PACK_FIELD_EXT_COLUMNS[number], string | number | null>>;

export interface PackFieldDict extends PackFieldExt {
  field_code: string; field_name: string; unit: string | null; data_type?: string;
  field_category: string | null; standard_field_type: string | null; sensitivity_level: string;
  masking_required?: number; safe_range_min: number | null; safe_range_max: number | null;
  constraint_type?: string; description: string | null; monotonic_json?: string | null;
  is_steady_key?: number; precision_abs?: number | null; test_method?: string | null; aliases_json?: string | null;
  process_code?: string | null;
  /** V6.8 S3-1：化验方法重复性 r（与字段同单位）与说明；缺省 = 包不带，导入时不改动现场已有值。 */
  repeatability_r?: number | null; repeatability_note?: string | null;
}
export interface PackFieldClassification { field_code: string; field_category: string; classification: 'A' | 'B' | 'C'; restore_whitelist?: number; external_send_allowed?: number; notes?: string | null; }
export interface PackConstraintRule {
  rule_code: string; rule_name: string; rule_type: string; target_scope_type: string;
  target_scope_code: string; trigger_expression: string; lower_bound: number | null;
  upper_bound: number | null; priority_level: string; hit_action: string; rule_description: string | null;
  /** V6.8 H18：结构化绑定（禁调 / 聚合量上下限 / 偏差限）；缺省 = 旧的纯文本规则。包里存对象，导入时规整为 binding_json。 */
  binding_form?: 'forbidden' | 'aggregate' | 'deviation' | null;
  binding?: Record<string, unknown> | null;
  /** Q-206：规则启停状态；缺省 = 启用（旧包形态）。 */
  enabled?: number;
}
export interface PackIndustrialLimit { param_code: string; param_name: string; min_value: number; max_value: number; unit: string | null; enabled?: number; }

/**
 * R55：仪表类别默认相对精度（流量计类 ±1%、称重/计量类 ±0.5%）。字典 precision_abs 未配的流量/称重测点，
 * 后台物料衡算才取这里的默认值，结论只作提示证据。relative_precision 为小数（0.01 = ±1%）。
 */
export type InstrumentPrecisionClass = 'FLOW' | 'WEIGHING';
export interface PackInstrumentPrecisionDefault {
  instrument_class: InstrumentPrecisionClass;
  relative_precision: number;
  note?: string | null;
}
/**
 * D2：表达式约束段。`expr_json` 存**已解析的 AST 对象**（不是字符串）——payload 本身
 * 已是 JSON，没有理由把它再转义成一层字符串；导入时才序列化回 `expression_rules.expr_json`
 * 这一 TEXT 列（与 DB 表结构一致，DB 内其它使用方也一律按字符串读）。
 */
export interface PackExpressionRule {
  name: string; process_code?: string | null; expr_json: ExprNode; severity?: 'hard' | 'soft'; enabled?: number;
}
export interface PackEquipmentClass { class_code: string; class_name: string; icon: string | null; attr_template: unknown[]; ports: string[]; sort_order: number; }
export interface PackAreaDef { area_code: string; area_name: string; area_segment: number; sort_order: number; process_code?: string | null; }
export interface PackStageDef { stage_code: string; stage_name: string; area_code: string | null; sort_order: number; process_code?: string | null; }
export interface PackCycleType { code: string; label: string; applies_to_class: string | null; sort_order: number; }
// 方案B：行业包自带单位族。unit_code 缺省由 display_label 归一；带 factor 则同步进 unit_conversions。
export interface PackUnit { unit_code?: string; display_label: string; group_label: string; dimension?: string | null; convertible?: number; sort_order?: number; factor?: number | null; offset?: number | null; }

/** 阶段 B1：图谱拓扑节点导出结构 */
export interface PackNode {
  node_id: string;
  node_type: string;
  display_name: string;
  node_code?: string | null;
  parent_area_code?: string | null;
  parent_stage_code?: string | null;
  x: number;
  y: number;
  z?: number;
  physical_constraints_json?: string | null;
  unit?: string | null;
  linked_field_code?: string | null;
  equipment_class?: string | null;
  class_attrs_json?: string | null;
  process_code?: string | null;
}

/** 阶段 B1：图谱拓扑边导出结构 */
export interface PackEdge {
  edge_id: string;
  from_node: string;
  to_node: string;
  edge_type?: string;
  flow_quantity?: number | null;
  flow_unit?: string | null;
  medium?: string | null;
  design_pressure?: number | null;
  design_temperature?: number | null;
  is_feedback_loop?: number;
  from_port?: string | null;
  to_port?: string | null;
  linked_flow_field_code?: string | null;
}

/** 阶段 B1：节点-测点绑定导出结构 */
export interface PackNodeMetric {
  node_id: string;
  field_code: string;
  sort_order?: number;
  is_external_send?: number;
  calibration_date?: string | null;
}

// ── D2：经济模型段（红线：绝不含 econ_prices/econ_price_books 价格账套）───────────
export interface PackEconItem { item_code: string; item_type: string; name: string; default_unit: string | null; note?: string | null; }
export interface PackCarbonFactor { energy_type: string; factor_kgco2_per_unit: number; unit: string; source?: string | null; }
export interface PackEconFieldLink { field_code: string; item_code: string; link_role: string; }
export interface PackEconomics {
  items?: PackEconItem[];
  carbon_factors?: PackCarbonFactor[];
  field_links?: PackEconFieldLink[];
}
// ── D2：放大模板段（level→规模基准建议 + 建议跟踪字段）───────────────────────────
export interface PackScaleupLevelTpl { level: string; scale_basis_json: string | null; }
export interface PackScaleupTemplate { levels?: PackScaleupLevelTpl[]; suggested_fields?: string[]; }

export interface PackPayload {
  equipment_classes?: PackEquipmentClass[];
  area_defs?: PackAreaDef[];
  stage_defs?: PackStageDef[];
  field_dictionary?: PackFieldDict[];
  field_classification?: PackFieldClassification[];
  product_defs?: PackProduct[];
  raw_material_catalog?: PackRawMaterial[];
  constraint_rules?: PackConstraintRule[];
  // D2：跨字段表达式约束示例（可选段；老包缺段按空处理，向后兼容，parsePackFile 不因此拒绝）。
  expression_rules?: PackExpressionRule[];
  industrial_limits?: PackIndustrialLimit[];
  cycle_types?: PackCycleType[];
  units?: PackUnit[]; // 方案B：行业包自带录入单位族（可选同步换算因子）
  // 阶段 B1：图谱拓扑（节点/边/测点绑定）
  graph_nodes?: PackNode[];
  graph_edges?: PackEdge[];
  node_metrics?: PackNodeMetric[];
  // R55：仪表类别默认相对精度（可选段；老包缺段 = 无默认精度）
  instrument_precision_defaults?: PackInstrumentPrecisionDefault[];
  // 前向兼容段（无专属表，存 app_settings JSON）
  unit_enums?: unknown;
  baseline_formulas?: unknown[];
  lag_defaults?: unknown[];
  prompt_domain_block?: string;
  // D2：经济模型段（可选，老包缺段按空处理；红线：不含价格）+ 放大模板段（可选）
  economics?: PackEconomics;
  scaleup_template?: PackScaleupTemplate;
}

export interface IndustryPack {
  manifest: PackManifest;
  payload: PackPayload;
}

/** 落盘 .cgpack 文件结构 = 包内容 + SHA256（对 payload 的规范化 JSON 求散列）*/
export interface CgpackFile extends IndustryPack {
  sha256: string;
}

export type ConflictStrategy = 'skip' | 'overwrite';
export interface ImportOptions {
  strategy?: ConflictStrategy;   // 每行冲突策略（默认 skip）；onlyIfEmpty=true 时此项忽略
  onlyIfEmpty?: boolean;         // true=目标表非空则整段跳过（内置种子用，复刻原 seed 语义）
  packId?: string;              // 写入各表 pack_id（默认取 manifest.pack_id）
  /** Main-process provenance, never accepted from IPC options or a manifest. */
  mappingSource?: 'verified-bundled' | 'external';
  markBuiltin?: boolean;        // true=设备类目/周期类型 is_builtin=1（仅内置包）
}
export interface SectionStat { inserted: number; skipped: number; overwritten: number; }
export interface ImportResult { ok: boolean; sections: Record<string, SectionStat>; error?: string; }

// app_settings 中承载前向兼容段的键
const SETTING_UNIT_ENUMS = 'pack_unit_enums';
const SETTING_BASELINE_FORMULAS = 'pack_baseline_formulas';
const SETTING_LAG_DEFAULTS = 'pack_lag_defaults';
// R55：按工艺存放仪表类别默认精度：{ [process_code]: PackInstrumentPrecisionDefault[] }
const SETTING_INSTRUMENT_PRECISION = 'pack_instrument_precision_defaults';
// 旧 D2 全局模板键：I1 之后不再写入；仅在单工艺旧库导入老包时保守迁移。
const SETTING_SCALEUP_TEMPLATE = 'pack_scaleup_template';
// B4：领域提示词块已从全局键迁移到 process_defs.prompt_domain_block（按工艺隔离），
// 全局键 'pack_prompt_domain_block' 废弃（仅 seedProcessDefs 迁移时读取一次）。

export const BUILTIN_PACK_ID = 'builtin-needle-coke';
export const PACK_SCHEMA_VERSION = 1;

// ── 散列 / 序列化 ──────────────────────────────────────────────────────────
/**
 * 行业包内容摘要。
 *
 * **这条同时是 `.cgpack` 磁盘格式的一部分**——摘要写在文件里，`parsePackFile` 拿它做
 * 防篡改/防损坏校验。改算法即改格式：`resources/industry-packs/*.cgpack` 必须用
 * `node scripts/build-industry-packs.js` 重新生成，用户自己手上导出的旧包会在导入时
 * 被判"内容散列不匹配"。这是明确取舍——旧包**响亮失败**，不会被静默当成有效包收下。
 */
/** v108 之前的库（老夹具）没有重复性两列：导入导出都按「没有」处理。 */
function fieldDictionaryHasRepeatability(db: Database.Database): boolean {
  try {
    return (db.prepare('PRAGMA table_info(field_dictionary)').all() as Array<{ name: string }>).some(c => c.name === 'repeatability_r');
  } catch { return false; }
}
/** 重复性 r：只接受有限正数，其余（含 0、负数、非数字）一律视为未提供。 */
export function normalizeRepeatability(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : parseFloat(String(value));
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function computePackHash(payload: PackPayload): string {
  return semanticHashRef('pack.content', payload);
}

/** 把 IndustryPack 序列化为 .cgpack 文件文本（带 sha256）*/
export function serializePack(pack: IndustryPack): string {
  const file: CgpackFile = {
    manifest: { ...pack.manifest, created_at: pack.manifest.created_at || new Date().toISOString() },
    payload: pack.payload,
    sha256: computePackHash(pack.payload),
  };
  return JSON.stringify(file, null, 2);
}

/** 解析 .cgpack 文件文本；校验 sha256 与基本结构，失败抛错。*/
export function parsePackFile(text: string): CgpackFile {
  let obj: unknown;
  try { obj = JSON.parse(text); } catch { throw new Error('行业包文件不是合法 JSON'); }
  if (!obj || typeof obj !== 'object') throw new Error('行业包文件结构不合法');
  const f = obj as Partial<CgpackFile>;
  if (!f.manifest || typeof f.manifest !== 'object') throw new Error('行业包缺少 manifest');
  if (!f.payload || typeof f.payload !== 'object') throw new Error('行业包缺少 payload');
  const m = f.manifest as Partial<PackManifest>;
  if (!m.pack_id || !m.pack_name) throw new Error('行业包 manifest 缺少 pack_id/pack_name');
  // sha256 校验（防篡改 / 传输损坏）。Q-206：摘要缺失不放行——缺了就等于没有防篡改，旧/手写包须补哈希。
  const expect = computePackHash(f.payload as PackPayload);
  if (!f.sha256 || typeof f.sha256 !== 'string') {
    throw new Error('行业包缺少内容散列（sha256），无法校验完整性；请用「导出行业包」重新生成');
  }
  if (f.sha256 !== expect) {
    throw new Error('行业包校验失败：内容散列不匹配（文件可能被篡改或损坏）');
  }
  return { manifest: m as PackManifest, payload: f.payload as PackPayload, sha256: expect };
}

// ── 导入 ────────────────────────────────────────────────────────────────────
function setSetting(db: Database.Database, key: string, value: string): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO app_settings (setting_key, setting_value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(setting_key) DO UPDATE SET setting_value = ?, updated_at = ?`
  ).run(key, value, now, value, now);
}
function getSetting(db: Database.Database, key: string): string | null {
  try {
    const row = db.prepare('SELECT setting_value FROM app_settings WHERE setting_key = ?').get(key) as { setting_value: string } | undefined;
    return row ? row.setting_value : null;
  } catch { return null; }
}

function hasProcessScaleupTemplateTable(db: Database.Database): boolean {
  try {
    return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='process_pack_scaleup_templates'").get();
  } catch { return false; }
}

function isUsableScaleupTemplate(value: unknown): value is PackScaleupTemplate {
  if (!value || typeof value !== 'object') return false;
  const template = value as PackScaleupTemplate;
  return !!((Array.isArray(template.levels) && template.levels.length) ||
    (Array.isArray(template.suggested_fields) && template.suggested_fields.length));
}

function scaleupTemplateHash(template: PackScaleupTemplate): string {
  return semanticHashRef('pack.scaleup-template', template);
}

/**
 * I1：模板必须随 process_code + pack_id 隔离。旧实现放在全局 app_settings，
 * 多工艺导入会后写覆盖前写；这里不再写旧键。
 */
function upsertProcessScaleupTemplate(
  db: Database.Database,
  processCode: string,
  packId: string,
  sourceVersion: string | undefined,
  template: PackScaleupTemplate,
  strategy: ConflictStrategy,
  onlyIfEmpty: boolean,
): 'inserted' | 'overwritten' | 'skipped' {
  if (!hasProcessScaleupTemplateTable(db)) return 'skipped';
  const exists = db.prepare(
    'SELECT 1 FROM process_pack_scaleup_templates WHERE process_code=? AND pack_id=?'
  ).get(processCode, packId);
  if (exists) {
    if (onlyIfEmpty || strategy !== 'overwrite') return 'skipped';
    db.prepare(`UPDATE process_pack_scaleup_templates
                   SET template_json=?, template_sha256=?, source_version=?, updated_at=datetime('now')
                 WHERE process_code=? AND pack_id=?`)
      .run(JSON.stringify(template), scaleupTemplateHash(template), sourceVersion ?? null, processCode, packId);
    return 'overwritten';
  }
  db.prepare(`INSERT INTO process_pack_scaleup_templates
                (process_code, pack_id, template_json, template_sha256, source_version)
              VALUES (?, ?, ?, ?, ?)`)
    .run(processCode, packId, JSON.stringify(template), scaleupTemplateHash(template), sourceVersion ?? null);
  return 'inserted';
}

/**
 * 兼容旧 D2 全局键，但只在库中恰有一个工艺时迁移，避免把来源不明的旧模板误绑到新工艺。
 */
function migrateSingleProcessLegacyScaleupTemplate(
  db: Database.Database,
  processCode: string,
  packId: string,
  sourceVersion: string | undefined,
): 'inserted' | 'skipped' {
  if (!hasProcessScaleupTemplateTable(db)) return 'skipped';
  const processes = db.prepare('SELECT process_code FROM process_defs ORDER BY process_code').all() as Array<{ process_code: string }>;
  if (processes.length !== 1 || processes[0].process_code !== processCode) return 'skipped';
  const legacy = getSetting(db, SETTING_SCALEUP_TEMPLATE);
  if (!legacy) return 'skipped';
  const template = safeJson<PackScaleupTemplate | null>(legacy, null);
  if (!isUsableScaleupTemplate(template)) return 'skipped';
  return upsertProcessScaleupTemplate(db, processCode, packId, sourceVersion, template, 'skip', true) === 'inserted'
    ? 'inserted'
    : 'skipped';
}

function readProcessScaleupTemplate(
  db: Database.Database,
  processCode: string,
  preferredPackId?: string,
): PackScaleupTemplate | undefined {
  if (!hasProcessScaleupTemplateTable(db)) return undefined;
  try {
    const row = preferredPackId
      ? db.prepare(`SELECT template_json FROM process_pack_scaleup_templates
                      WHERE process_code=? AND pack_id=?`).get(processCode, preferredPackId) as { template_json: string } | undefined
      : db.prepare(`SELECT template_json FROM process_pack_scaleup_templates
                      WHERE process_code=? ORDER BY updated_at DESC, pack_id DESC LIMIT 1`).get(processCode) as { template_json: string } | undefined;
    const template = row ? safeJson<PackScaleupTemplate | null>(row.template_json, null) : null;
    return isUsableScaleupTemplate(template) ? template : undefined;
  } catch { return undefined; }
}

function tableCount(db: Database.Database, table: string): number {
  try { return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n; }
  catch { return 0; }
}

/** D2：列是否存在（用于 `expression_rules.source` 这类尚未随迁移落地的可选列的探测式写入）。 */
function hasColumnCached(db: Database.Database, table: string, column: string): boolean {
  try {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    return cols.some(c => c.name === column);
  } catch { return false; }
}

/** D2：递归重写表达式 AST 里所有 field 节点的 code（配合 cloneWithProcessPrefix 的工艺改名）。*/
function prefixExprFieldCodes(node: ExprNode, prefix: (code: string) => string): ExprNode {
  switch (node.t) {
    case 'field': return { t: 'field', code: prefix(node.code) };
    case 'const': return node;
    case 'not': return { t: 'not', x: prefixExprFieldCodes(node.x, prefix) };
    case 'fn': return { t: 'fn', name: node.name, args: node.args.map(a => prefixExprFieldCodes(a, prefix)) };
    case 'bin': return { t: 'bin', op: node.op, l: prefixExprFieldCodes(node.l, prefix), r: prefixExprFieldCodes(node.r, prefix) };
    default: return node;
  }
}

/** 某工艺 process_code 是否已存在于 process_defs（#8 工艺级冲突检测）。*/
export function processExists(db: Database.Database, processCode: string): boolean {
  try { return !!db.prepare('SELECT 1 FROM process_defs WHERE process_code = ?').get(processCode); }
  catch { return false; }
}

/**
 * #8「改名」冲突策略：把整包深拷贝为一份与原工艺零冲突并存的独立副本。
 * process_code 设为 newProcessCode；所有「工艺私有的唯一码」统一加 `${newProcessCode}__` 前缀，
 * 并同步重写全部交叉引用（FK），从而绕开 field_code/node_id 等全局唯一约束。
 * 共享分类法（equipment_class 设备类目 / 单位 / cycle_type 周期枚举 / unit_enums）不前缀。
 */
export function cloneWithProcessPrefix(pack: IndustryPack, newProcessCode: string, newProcessName: string): IndustryPack {
  const prefix = `${newProcessCode}__`;
  // 必填码：恒非空，前缀后仍为 string
  const pfReq = (c: string): string => prefix + c;
  // 可空码（FK/可选）：null/空原样返回，否则前缀
  const pfOpt = (c: string | null | undefined): string | null | undefined =>
    (c == null || c === '') ? c : prefix + c;

  const clone: IndustryPack = JSON.parse(JSON.stringify(pack));
  // Q-206：内嵌在 JSON 文本 / 非前缀段里的字段码也要同步改名。先记下改名前本包的全部字段码。
  const origCodes = new Set<string>(((clone.payload || {}).field_dictionary || []).map(f => f.field_code));
  const renameDeep = (value: unknown): unknown => {
    if (typeof value === 'string') return origCodes.has(value) ? prefix + value : value;
    if (Array.isArray(value)) return value.map(renameDeep);
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[origCodes.has(k) ? prefix + k : k] = renameDeep(v);
      return out;
    }
    return value;
  };
  const renameJsonText = (text: string | null | undefined): string | null | undefined => {
    if (!text) return text;
    try { return JSON.stringify(renameDeep(JSON.parse(text))); } catch { return text; }
  };
  const renameExprText = (text: string | null | undefined): string | null | undefined => {
    if (!text) return text;
    return text.replace(/[A-Za-z_][A-Za-z0-9_]*/g, token => (origCodes.has(token) ? prefix + token : token));
  };
  const m = clone.manifest;
  m.process_code = newProcessCode;
  m.pack_name = newProcessName || m.pack_name;
  m.pack_id = `${m.pack_id || 'pack'}-copy-${Date.now()}`;
  const p = clone.payload || {};

  (p.area_defs || []).forEach(a => { a.area_code = pfReq(a.area_code); a.process_code = newProcessCode; });
  (p.stage_defs || []).forEach(s => { s.stage_code = pfReq(s.stage_code); s.area_code = pfOpt(s.area_code) ?? null; s.process_code = newProcessCode; });
  (p.field_dictionary || []).forEach(f => {
    f.field_code = pfReq(f.field_code); f.process_code = newProcessCode;
    // 单调先验 {feature: {target: ±1}}、别名表、派生式（compute_expr）都内嵌了同包字段码
    f.monotonic_json = renameJsonText(f.monotonic_json) ?? null;
    f.aliases_json = renameJsonText(f.aliases_json) ?? null;
    if (typeof f.compute_expr === 'string') f.compute_expr = renameExprText(f.compute_expr) ?? null;
  });
  (p.field_classification || []).forEach(f => { f.field_code = pfReq(f.field_code); });
  (p.industrial_limits || []).forEach(l => { l.param_code = pfReq(l.param_code); });
  // 约束规则：rule_code 必前缀；target_scope_code 仅在指向工艺私有码的 scope 类型下前缀
  const SCOPE_PREFIXED = new Set(['metric', 'field', 'stage', 'area', 'unit']);
  (p.constraint_rules || []).forEach(r => {
    r.rule_code = pfReq(r.rule_code);
    if (SCOPE_PREFIXED.has(r.target_scope_type)) r.target_scope_code = pfReq(r.target_scope_code);
    // H18：结构化绑定里的参数都来自本包字段字典，克隆时与字典同步前缀，否则新工艺下指向不存在的字段。
    if (r.binding && typeof r.binding === 'object') {
      const b = r.binding as Record<string, unknown>;
      if (Array.isArray(b.fields)) b.fields = b.fields.map(code => pfReq(String(code)));
      if (typeof b.field_a === 'string') b.field_a = pfReq(b.field_a);
      if (typeof b.field_b === 'string') b.field_b = pfReq(b.field_b);
    }
  });
  // D2：表达式约束的 process_code 整体替换；expr_json 里引用的每个 field.code 都来自
  // 本包 field_dictionary（AST 里没有跨包字段的合法用例），故一律前缀重写——遗漏这一步会
  // 让克隆后的规则继续指向旧工艺已被前缀改名、新工艺下已不存在的 field_code。
  (p.expression_rules || []).forEach(er => {
    er.process_code = newProcessCode;
    er.expr_json = prefixExprFieldCodes(er.expr_json, pfReq);
  });
  (p.product_defs || []).forEach(pr => { pr.product_code = pfReq(pr.product_code); (pr.metrics || []).forEach(mt => { mt.field_code = pfReq(mt.field_code); }); });
  (p.raw_material_catalog || []).forEach(rm => { rm.material_code = pfReq(rm.material_code); (rm.metrics || []).forEach(mt => { mt.field_code = pfReq(mt.field_code); }); });
  (p.graph_nodes || []).forEach(n => {
    n.node_id = pfReq(n.node_id);
    n.node_code = pfOpt(n.node_code);
    n.parent_area_code = pfOpt(n.parent_area_code);
    n.parent_stage_code = pfOpt(n.parent_stage_code);
    n.linked_field_code = pfOpt(n.linked_field_code);
    // 设备物理约束 JSON 以字段码为键（{字段码: {min,max,unit}}），类属性 JSON 也可能引用字段码
    n.physical_constraints_json = renameJsonText(n.physical_constraints_json) ?? null;
    n.class_attrs_json = renameJsonText(n.class_attrs_json) ?? null;
    n.process_code = newProcessCode;
    // equipment_class 不前缀（指向共享设备类目）
  });
  (p.graph_edges || []).forEach(e => {
    e.edge_id = pfReq(e.edge_id);
    e.from_node = pfReq(e.from_node);
    e.to_node = pfReq(e.to_node);
    e.linked_flow_field_code = pfOpt(e.linked_flow_field_code);
  });
  (p.node_metrics || []).forEach(nm => { nm.node_id = pfReq(nm.node_id); nm.field_code = pfReq(nm.field_code); });
  // 经济字段关联、放大模板建议字段、时滞默认值同样按字段码引用本包字段
  if (p.economics && Array.isArray(p.economics.field_links)) p.economics.field_links.forEach(l => { l.field_code = pfReq(l.field_code); });
  if (p.scaleup_template && Array.isArray(p.scaleup_template.suggested_fields)) {
    p.scaleup_template.suggested_fields = p.scaleup_template.suggested_fields.map(c => (origCodes.has(c) ? pfReq(c) : c));
  }
  if (Array.isArray(p.lag_defaults)) p.lag_defaults = p.lag_defaults.map(renameDeep);
  // cycle_types / equipment_classes / unit_enums 等共享段不前缀
  return clone;
}

function fieldDictionaryColumns(db: Database.Database): Set<string> {
  try {
    return new Set((db.prepare('PRAGMA table_info(field_dictionary)').all() as Array<{ name: string }>).map(c => c.name));
  } catch { return new Set(); }
}

/** Q-206：把包里明确带的语义/计量/MV 列写回字段字典（只写库里真实存在的列，非法类型的值丢弃）。 */
function applyFieldExtColumns(
  db: Database.Database, f: PackFieldDict, isInsert: boolean, cols: Set<string>, verifiedBundle: boolean,
): void {
  const sets: string[] = [];
  const vals: unknown[] = [];
  const row = f as unknown as Record<string, unknown>;
  for (const col of PACK_FIELD_EXT_COLUMNS) {
    if (!cols.has(col)) continue;
    if (!verifiedBundle && (col === 'mapping_status' || col === 'mapping_confidence')) continue;
    const v = row[col];
    if (v === undefined) continue;
    if (v === null) {
      if (PACK_FIELD_EXT_NOT_NULL_COLUMNS.has(col)) continue;
      sets.push(col + '=NULL');
      continue;
    }
    if (PACK_FIELD_EXT_TEXT_COLUMNS.has(col)) {
      if (typeof v !== 'string') continue;
      sets.push(col + '=?'); vals.push(v);
    } else {
      const n = typeof v === 'number' ? v : parseFloat(String(v));
      if (!Number.isFinite(n)) continue;
      sets.push(col + '=?'); vals.push(n);
    }
  }
  // An external file can describe semantics but cannot attest to the site's approval.
  // Replacing dictionary semantics also invalidates an old approval; skip does not write.
  if (!verifiedBundle) {
    if (cols.has('mapping_status')) sets.push("mapping_status='DRAFT'");
    if (cols.has('mapping_confidence')) sets.push('mapping_confidence=0');
  } else if (isInsert && row.mapping_status === undefined && cols.has('mapping_status')) {
    sets.push("mapping_status='APPROVED'");
    if (cols.has('mapping_confidence') && row.mapping_confidence === undefined) sets.push('mapping_confidence=1');
  }
  if (sets.length === 0) return;
  db.prepare('UPDATE field_dictionary SET ' + sets.join(', ') + ' WHERE field_code=?').run(...vals, f.field_code);
}

function readInstrumentPrecisionMap(db: Database.Database): Record<string, PackInstrumentPrecisionDefault[]> {
  const parsed = safeJson<unknown>(getSetting(db, SETTING_INSTRUMENT_PRECISION), {});
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, PackInstrumentPrecisionDefault[]> : {};
}

/** 只接受 FLOW/WEIGHING + 有限的 (0,1] 相对精度；其余条目丢弃。 */
export function sanitizeInstrumentPrecisionDefaults(value: unknown): PackInstrumentPrecisionDefault[] {
  if (!Array.isArray(value)) return [];
  const out: PackInstrumentPrecisionDefault[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const cls = r.instrument_class;
    const rel = typeof r.relative_precision === 'number' ? r.relative_precision : parseFloat(String(r.relative_precision));
    if ((cls !== 'FLOW' && cls !== 'WEIGHING') || !Number.isFinite(rel) || rel <= 0 || rel > 1) continue;
    out.push({ instrument_class: cls, relative_precision: rel, note: typeof r.note === 'string' ? r.note : null });
  }
  return out;
}

/** 字段属于哪一类仪表（流量计 / 称重计量），无法判定返回 null。 */
export function classifyInstrumentClass(
  field: { unit?: string | null; standard_field_type?: string | null; quantity_kind?: string | null },
  db?: Database.Database,
): InstrumentPrecisionClass | null {
  const qk = String(field.quantity_kind || '').toUpperCase();
  if (qk === 'MASS_FLOW' || qk === 'VOLUME_FLOW' || qk === 'MOLAR_FLOW') return 'FLOW';
  if (qk === 'MASS') return 'WEIGHING';
  const sft = String(field.standard_field_type || '').toLowerCase();
  if (sft === 'mass_flow' || sft === 'volume_flow' || sft === 'flow' || sft === 'molar_flow') return 'FLOW';
  if (sft === 'mass') return 'WEIGHING';
  const unit = normalizeUnitCode(field.unit);
  if (!unit) return null;
  if (db) {
    try {
      const row = db.prepare('SELECT dimension FROM unit_conversions WHERE from_unit = ? LIMIT 1').get(unit) as { dimension: string | null } | undefined;
      const dim = String(row?.dimension || '').toLowerCase();
      if (dim === 'flow' || dim === 'volume_flow' || dim === 'mass_flow' || dim === 'molar_flow') return 'FLOW';
      if (dim === 'mass') return 'WEIGHING';
    } catch { /* 换算表缺失：回退单位模式 */ }
  }
  if (/^(kg|t|g|nm3|m3|l|kmol|mol)\/(h|min|s|d)$/.test(unit)) return 'FLOW';
  if (/^(kg|t|g)$/.test(unit)) return 'WEIGHING';
  return null;
}

export interface DefaultInstrumentPrecision {
  relative_precision: number;
  instrument_class: InstrumentPrecisionClass;
  source: 'INDUSTRY_PACK_DEFAULT';
}

/**
 * R55：取某测点的「仪表类别默认相对精度」（同步、只读、不依赖渲染层）。
 * - 字典 precision_abs 已配（有限正数）→ 返回 null，不覆盖已配值；
 * - 字段不存在 / 不是流量或称重类 / 该工艺的行业包没带默认精度 → null；
 * - 否则返回 { relative_precision（小数，0.01=±1%）, instrument_class, source: 'INDUSTRY_PACK_DEFAULT' }。
 * 供后台物料衡算使用；用了默认值的结论只作提示证据，不计入训练样本准入降级（R55）。
 */
export function getDefaultInstrumentPrecision(
  processCode: string,
  fieldCode: string,
  database?: Database.Database,
): DefaultInstrumentPrecision | null {
  const db = database ?? (require('../main/database') as typeof import('../main/database')).getDatabase();
  let field: { unit: string | null; standard_field_type: string | null; precision_abs: number | null; quantity_kind?: string | null } | undefined;
  try {
    const cols = fieldDictionaryColumns(db);
    field = db.prepare('SELECT unit, standard_field_type, precision_abs' + (cols.has('quantity_kind') ? ', quantity_kind' : '') + ' FROM field_dictionary WHERE field_code = ?')
      .get(fieldCode) as typeof field;
  } catch { return null; }
  if (!field) return null;
  const configured = typeof field.precision_abs === 'number' ? field.precision_abs : parseFloat(String(field.precision_abs));
  if (Number.isFinite(configured) && configured > 0) return null;
  const cls = classifyInstrumentClass(field, db);
  if (!cls) return null;
  const defaults = readInstrumentPrecisionMap(db)[processCode];
  const hit = sanitizeInstrumentPrecisionDefaults(defaults).find(d => d.instrument_class === cls);
  return hit ? { relative_precision: hit.relative_precision, instrument_class: cls, source: 'INDUSTRY_PACK_DEFAULT' } : null;
}

/**
 * 事务性导入一个行业包到数据库。
 * - onlyIfEmpty=true：每段若目标表非空则整段跳过（复刻原 seed「仅空表插入」语义）。
 * - 否则按 strategy 逐行处理：'skip'=已存在(按唯一编码)则跳过；'overwrite'=存在则更新。
 */
export function importPack(db: Database.Database, pack: IndustryPack, opts: ImportOptions = {}): ImportResult {
  const strategy: ConflictStrategy = opts.strategy || 'skip';
  const onlyIfEmpty = !!opts.onlyIfEmpty;
  const packId = opts.packId || pack.manifest.pack_id || null;
  const builtinFlag = opts.markBuiltin ? 1 : 0;
  const p = pack.payload || {};
  const sections: Record<string, SectionStat> = {};
  const stat = (name: string): SectionStat => (sections[name] = sections[name] || { inserted: 0, skipped: 0, overwritten: 0 });

  const tx = db.transaction(() => {
    // —— 设备类目 ————————————————————————————————————————————————
    if (p.equipment_classes && p.equipment_classes.length) {
      const s = stat('equipment_classes');
      if (onlyIfEmpty && tableCount(db, 'equipment_class_defs') > 0) {
        s.skipped += p.equipment_classes.length;
      } else {
        for (const ec of p.equipment_classes) {
          const exists = db.prepare('SELECT 1 FROM equipment_class_defs WHERE class_code = ?').get(ec.class_code);
          const attr = JSON.stringify(ec.attr_template || []);
          const ports = ec.ports ? JSON.stringify(ec.ports) : null;
          if (exists) {
            if (strategy === 'overwrite') {
              db.prepare(`UPDATE equipment_class_defs SET class_name=?, icon=?, attr_template_json=?, ports_json=?, sort_order=?, is_builtin=?, pack_id=? WHERE class_code=?`)
                .run(ec.class_name, ec.icon ?? null, attr, ports, ec.sort_order ?? 0, builtinFlag, packId, ec.class_code);
              s.overwritten++;
            } else { s.skipped++; }
          } else {
            db.prepare(`INSERT INTO equipment_class_defs (class_code, class_name, icon, attr_template_json, ports_json, sort_order, is_builtin, is_active, pack_id) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`)
              .run(ec.class_code, ec.class_name, ec.icon ?? null, attr, ports, ec.sort_order ?? 0, builtinFlag, packId);
            s.inserted++;
          }
        }
      }
    }

    // —— 区域定义 ————————————————————————————————————————————————
    if (p.area_defs && p.area_defs.length) {
      const s = stat('area_defs');
      if (onlyIfEmpty && tableCount(db, 'cp_graph_area_defs') > 0) { s.skipped += p.area_defs.length; }
      else for (const a of p.area_defs) {
        const exists = db.prepare('SELECT 1 FROM cp_graph_area_defs WHERE area_code = ?').get(a.area_code);
        const aProcessCode = a.process_code ?? pack.manifest.process_code ?? null;
        if (exists) {
          if (strategy === 'overwrite') {
            db.prepare('UPDATE cp_graph_area_defs SET area_name=?, area_segment=?, sort_order=?, pack_id=?, process_code=? WHERE area_code=?')
              .run(a.area_name, a.area_segment ?? 1, a.sort_order ?? 0, packId, aProcessCode, a.area_code);
            s.overwritten++;
          } else { s.skipped++; }
        } else {
          db.prepare('INSERT INTO cp_graph_area_defs (area_code, area_name, area_segment, sort_order, pack_id, process_code) VALUES (?, ?, ?, ?, ?, ?)')
            .run(a.area_code, a.area_name, a.area_segment ?? 1, a.sort_order ?? 0, packId, aProcessCode);
          s.inserted++;
        }
      }
    }

    // —— 工段定义 ————————————————————————————————————————————————
    if (p.stage_defs && p.stage_defs.length) {
      const s = stat('stage_defs');
      if (onlyIfEmpty && tableCount(db, 'cp_graph_stage_defs') > 0) { s.skipped += p.stage_defs.length; }
      else for (const st of p.stage_defs) {
        const exists = db.prepare('SELECT 1 FROM cp_graph_stage_defs WHERE stage_code = ?').get(st.stage_code);
        const stProcessCode = st.process_code ?? pack.manifest.process_code ?? null;
        if (exists) {
          if (strategy === 'overwrite') {
            db.prepare('UPDATE cp_graph_stage_defs SET stage_name=?, area_code=?, sort_order=?, pack_id=?, process_code=? WHERE stage_code=?')
              .run(st.stage_name, st.area_code ?? null, st.sort_order ?? 0, packId, stProcessCode, st.stage_code);
            s.overwritten++;
          } else { s.skipped++; }
        } else {
          db.prepare('INSERT INTO cp_graph_stage_defs (stage_code, stage_name, area_code, sort_order, pack_id, process_code) VALUES (?, ?, ?, ?, ?, ?)')
            .run(st.stage_code, st.stage_name, st.area_code ?? null, st.sort_order ?? 0, packId, stProcessCode);
          s.inserted++;
        }
      }
    }

    // —— 字段字典（含 monotonic_priors，折叠在 monotonic_json）—————————————
    if (p.field_dictionary && p.field_dictionary.length) {
      const s = stat('field_dictionary');
      const hasRepeatability = fieldDictionaryHasRepeatability(db);
      const fieldExtCols = fieldDictionaryColumns(db);
      if (onlyIfEmpty && tableCount(db, 'field_dictionary') > 0) { s.skipped += p.field_dictionary.length; }
      else for (const f of p.field_dictionary) {
        const fProcessCode = f.process_code ?? pack.manifest.process_code ?? null;
        const exists = db.prepare('SELECT 1 FROM field_dictionary WHERE field_code = ?').get(f.field_code);
        const invalidatedR = hasRepeatability && exists && strategy === 'overwrite' ? invalidatedRepeatabilityNote(db, f.field_code, f.unit ?? null) : null;
        const vals = [
          f.field_name, f.unit ?? null, f.data_type || 'number', f.field_category ?? null,
          f.standard_field_type ?? null, f.sensitivity_level || 'medium', f.masking_required ?? 0,
          f.safe_range_min ?? null, f.safe_range_max ?? null, f.constraint_type || 'soft',
          f.description ?? null, f.is_steady_key ?? 0, f.precision_abs ?? null, f.test_method ?? null,
          f.aliases_json ?? null, f.monotonic_json ?? null, packId, fProcessCode,
        ];
        if (exists) {
          if (strategy === 'overwrite') {
            db.prepare(`UPDATE field_dictionary SET field_name=?, unit=?, data_type=?, field_category=?, standard_field_type=?, sensitivity_level=?, masking_required=?, safe_range_min=?, safe_range_max=?, constraint_type=?, description=?, is_steady_key=?, precision_abs=?, test_method=?, aliases_json=?, monotonic_json=?, pack_id=?, process_code=?, updated_at=datetime('now') WHERE field_code=?`)
              .run(...vals, f.field_code);
            s.overwritten++;
          } else { s.skipped++; }
        } else {
          db.prepare(`INSERT INTO field_dictionary (field_name, unit, data_type, field_category, standard_field_type, sensitivity_level, masking_required, safe_range_min, safe_range_max, constraint_type, description, is_steady_key, precision_abs, test_method, aliases_json, monotonic_json, pack_id, process_code, field_code) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(...vals, f.field_code);
          s.inserted++;
        }
        // V6.8 S3-1：包里**明确带了**重复性才写（新插入或按 overwrite 覆盖时）；旧包不带这两个键，
        // 不能把现场在字典管理里改过的值冲成空。非正数 / 非有限值由 v108 触发器在库层挡住。
        const wrote = !exists || strategy === 'overwrite';
        if (wrote) applyFieldExtColumns(db, f, !exists, fieldExtCols, opts.mappingSource === 'verified-bundled');
        if (invalidatedR !== null) {
          db.prepare('UPDATE field_dictionary SET repeatability_r=NULL, repeatability_note=? WHERE field_code=?').run(invalidatedR, f.field_code);
        } else if (hasRepeatability && wrote && (f.repeatability_r !== undefined || f.repeatability_note !== undefined)) {
          db.prepare('UPDATE field_dictionary SET repeatability_r=?, repeatability_note=? WHERE field_code=?')
            .run(normalizeRepeatability(f.repeatability_r), f.repeatability_note ?? null, f.field_code);
        }
      }
    }

    // —— 字段分级矩阵（restore/send 由 classification 派生）——————————————
    if (p.field_classification && p.field_classification.length) {
      const s = stat('field_classification');
      if (onlyIfEmpty && tableCount(db, 'field_classification') > 0) { s.skipped += p.field_classification.length; }
      else for (const fc of p.field_classification) {
        // The class sets an upper bound; never recreate an explicit deny as permission.
        const exists = db.prepare('SELECT classification, restore_whitelist, external_send_allowed FROM field_classification WHERE field_code=?').get(fc.field_code) as
          {classification: string; restore_whitelist: number; external_send_allowed: number} | undefined;
        if (!['A','B','C'].includes(fc.classification)) throw new Error('行业包包含无效字段分级');
        const classOrder = ['A','B','C'];
        const grade = exists && classOrder.indexOf(exists.classification) > classOrder.indexOf(fc.classification)
          ? exists.classification : fc.classification;
        const restore = grade === 'A' && (fc.restore_whitelist === undefined || fc.restore_whitelist === 1) && (!exists || exists.restore_whitelist === 1) ? 1 : 0;
        const send = grade !== 'C' && (fc.external_send_allowed === undefined || fc.external_send_allowed === 1) && (!exists || exists.external_send_allowed === 1) ? 1 : 0;
        if (exists) {
          if (strategy === 'overwrite') {
            db.prepare(`UPDATE field_classification SET field_category=?, classification=?, restore_whitelist=?, external_send_allowed=?, notes=?, pack_id=?, updated_at=datetime('now') WHERE field_code=?`)
              .run(fc.field_category, grade, restore, send, fc.notes ?? null, packId, fc.field_code);
            s.overwritten++;
          } else { s.skipped++; }
        } else {
          db.prepare(`INSERT INTO field_classification (field_code, field_category, classification, restore_whitelist, external_send_allowed, notes, pack_id) VALUES (?, ?, ?, ?, ?, ?, ?)`)
            .run(fc.field_code, fc.field_category, grade, restore, send, fc.notes ?? null, packId);
          s.inserted++;
        }
        if (send === 0 && (!exists || strategy === 'overwrite')) {
          db.prepare('UPDATE cp_graph_node_metrics SET is_external_send=0 WHERE field_code=?').run(fc.field_code);
        }
      }
    }

    // —— 物理极值 ————————————————————————————————————————————————
    if (p.industrial_limits && p.industrial_limits.length) {
      const s = stat('industrial_limits');
      if (onlyIfEmpty && tableCount(db, 'industrial_limits') > 0) { s.skipped += p.industrial_limits.length; }
      else for (const il of p.industrial_limits) {
        const exists = db.prepare('SELECT 1 FROM industrial_limits WHERE param_code = ?').get(il.param_code);
        if (exists) {
          if (strategy === 'overwrite') {
            db.prepare(`UPDATE industrial_limits SET param_name=?, min_value=?, max_value=?, unit=?, pack_id=?, enabled=COALESCE(?, enabled), updated_at=datetime('now') WHERE param_code=?`)
              .run(il.param_name, il.min_value, il.max_value, il.unit ?? null, packId, il.enabled === undefined ? null : (il.enabled ? 1 : 0), il.param_code);
            s.overwritten++;
          } else { s.skipped++; }
        } else {
          db.prepare(`INSERT INTO industrial_limits (param_code, param_name, min_value, max_value, unit, pack_id, enabled) VALUES (?, ?, ?, ?, ?, ?, ?)`)
            .run(il.param_code, il.param_name, il.min_value, il.max_value, il.unit ?? null, packId, il.enabled === undefined ? 1 : (il.enabled ? 1 : 0));
          s.inserted++;
        }
      }
    }

    // —— 约束规则 ————————————————————————————————————————————————
    if (p.constraint_rules && p.constraint_rules.length) {
      const s = stat('constraint_rules');
      if (onlyIfEmpty && tableCount(db, 'constraint_rules') > 0) { s.skipped += p.constraint_rules.length; }
      else for (const r of p.constraint_rules) {
        const exists = db.prepare('SELECT 1 FROM constraint_rules WHERE rule_code = ?').get(r.rule_code);
        // H18：结构化绑定先过唯一的 parseBinding；包里写坏的绑定不导入该条绑定（规则本身仍按纯文本规则导入，仍计未判定），不让整包失败。
        let bindingForm: string | null = null;
        let bindingJson: string | null = null;
        if (r.binding_form && r.binding && r.target_scope_type !== 'global') {
          const parsedBinding = parseBinding(r.binding_form, r.binding);
          if (parsedBinding.ok) { bindingForm = parsedBinding.binding.form; bindingJson = canonicalBindingJson(parsedBinding.binding); }
        }
        const vals = [r.rule_name, r.rule_type, r.target_scope_type, r.target_scope_code, r.trigger_expression, r.lower_bound ?? null, r.upper_bound ?? null, r.priority_level || 'medium', r.hit_action || 'warn', r.rule_description ?? null, packId, bindingForm, bindingJson];
        if (exists) {
          if (strategy === 'overwrite') {
            db.prepare(`UPDATE constraint_rules SET rule_name=?, rule_type=?, target_scope_type=?, target_scope_code=?, trigger_expression=?, lower_bound=?, upper_bound=?, priority_level=?, hit_action=?, rule_description=?, pack_id=?, binding_form=?, binding_json=?, enabled=COALESCE(?, enabled) WHERE rule_code=?`)
              .run(...vals, r.enabled === undefined ? null : (r.enabled ? 1 : 0), r.rule_code);
            s.overwritten++;
          } else { s.skipped++; }
        } else {
          db.prepare(`INSERT INTO constraint_rules (rule_name, rule_type, target_scope_type, target_scope_code, trigger_expression, lower_bound, upper_bound, priority_level, hit_action, rule_description, pack_id, binding_form, binding_json, rule_code, enabled) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(...vals, r.rule_code, r.enabled === undefined ? 1 : (r.enabled ? 1 : 0));
          s.inserted++;
        }
      }
    }

    // —— 表达式约束（D2）——————————————————————————————————————————
    // 唯一键取 (process_code, name)（表内无专属编码列，与 constraint_rules.rule_code 不同构）。
    // 结构不合法（AST 校验不过）的条目一律跳过而非报错整段回滚——包内其它段仍应导入成功，
    // 用坏一条示例数据不该拖累整包（parsePackFile 的 sha256 篡改检测已守住"整包被动手脚"这一层）。
    if (p.expression_rules && p.expression_rules.length) {
      const s = stat('expression_rules');
      // `source` 列尚未随任何已登记迁移建出（v019 建表 DDL 没有它，见 D2 任务报告的迁移申请）；
      // 探测式写入——列存在则打 'demo_seed' 溯源标记，列不存在则照常插入其余字段。
      const hasSourceCol = hasColumnCached(db, 'expression_rules', 'source');
      if (onlyIfEmpty && tableCount(db, 'expression_rules') > 0) { s.skipped += p.expression_rules.length; }
      else for (const er of p.expression_rules) {
        const erProcessCode = er.process_code ?? pack.manifest.process_code ?? null;
        const checked = validateExprAst(er.expr_json);
        if (!checked.ok) { s.skipped++; continue; }
        const exprJsonText = JSON.stringify(er.expr_json);
        const severity = er.severity === 'soft' ? 'soft' : 'hard';
        const enabled = er.enabled ?? 0; // 行业包内的示例规则默认不启用，语义与 D2 演示种子一致
        const exists = erProcessCode == null
          ? db.prepare('SELECT id FROM expression_rules WHERE name = ? AND process_code IS NULL').get(er.name) as { id: number } | undefined
          : db.prepare('SELECT id FROM expression_rules WHERE name = ? AND process_code = ?').get(er.name, erProcessCode) as { id: number } | undefined;
        if (exists) {
          if (strategy === 'overwrite') {
            db.prepare(`UPDATE expression_rules SET expr_json=?, severity=?, enabled=?, updated_at=datetime('now') WHERE id=?`)
              .run(exprJsonText, severity, enabled, exists.id);
            s.overwritten++;
          } else { s.skipped++; }
        } else if (hasSourceCol) {
          db.prepare(`INSERT INTO expression_rules (name, process_code, expr_json, severity, enabled, source) VALUES (?, ?, ?, ?, ?, 'demo_seed')`)
            .run(er.name, erProcessCode, exprJsonText, severity, enabled);
          s.inserted++;
        } else {
          db.prepare(`INSERT INTO expression_rules (name, process_code, expr_json, severity, enabled) VALUES (?, ?, ?, ?, ?)`)
            .run(er.name, erProcessCode, exprJsonText, severity, enabled);
          s.inserted++;
        }
      }
    }

    // —— 原料目录（+ 检验指标子表）————————————————————————————————
    if (p.raw_material_catalog && p.raw_material_catalog.length) {
      const s = stat('raw_material_catalog');
      if (onlyIfEmpty && tableCount(db, 'raw_material_catalog') > 0) { s.skipped += p.raw_material_catalog.length; }
      else for (const rm of p.raw_material_catalog) {
        const existing = db.prepare('SELECT id FROM raw_material_catalog WHERE material_code = ?').get(rm.material_code) as { id: number } | undefined;
        let catalogId: number;
        if (existing) {
          if (strategy !== 'overwrite') { s.skipped++; continue; }
          catalogId = existing.id;
          db.prepare('UPDATE raw_material_catalog SET material_name=?, material_category=?, default_unit=?, description=?, sort_order=?, pack_id=? WHERE id=?')
            .run(rm.material_name, rm.material_category ?? null, rm.default_unit ?? null, rm.description ?? null, rm.sort_order ?? 0, packId, catalogId);
          db.prepare('DELETE FROM raw_material_catalog_metrics WHERE catalog_id = ?').run(catalogId);
          s.overwritten++;
        } else {
          const info = db.prepare('INSERT INTO raw_material_catalog (material_code, material_name, material_category, default_unit, description, is_active, sort_order, pack_id) VALUES (?, ?, ?, ?, ?, 1, ?, ?)')
            .run(rm.material_code, rm.material_name, rm.material_category ?? null, rm.default_unit ?? null, rm.description ?? null, rm.sort_order ?? 0, packId);
          catalogId = info.lastInsertRowid as number;
          s.inserted++;
        }
        for (const mt of rm.metrics || []) {
          db.prepare(`INSERT OR IGNORE INTO raw_material_catalog_metrics (catalog_id, field_code, field_name, unit, data_type, sort_order, enabled, description) VALUES (?, ?, ?, ?, 'number', ?, 1, ?)`)
            .run(catalogId, mt.field_code, mt.field_name, mt.unit ?? null, mt.sort_order ?? 0, mt.description ?? null);
        }
      }
    }

    // —— 产品/中间产物（+ 质量指标子表）————————————————————————————
    if (p.product_defs && p.product_defs.length) {
      const s = stat('product_defs');
      if (onlyIfEmpty && tableCount(db, 'cp_graph_product_defs') > 0) { s.skipped += p.product_defs.length; }
      else for (const pr of p.product_defs) {
        const existing = db.prepare('SELECT id FROM cp_graph_product_defs WHERE product_code = ?').get(pr.product_code) as { id: number } | undefined;
        let productId: number;
        if (existing) {
          if (strategy !== 'overwrite') { s.skipped++; continue; }
          productId = existing.id;
          db.prepare('UPDATE cp_graph_product_defs SET product_name=?, product_type=?, default_unit=?, description=?, sort_order=?, pack_id=? WHERE id=?')
            .run(pr.product_name, pr.product_type || 'product', pr.default_unit ?? null, pr.description ?? null, pr.sort_order ?? 0, packId, productId);
          db.prepare('DELETE FROM cp_graph_product_metrics WHERE product_id = ?').run(productId);
          s.overwritten++;
        } else {
          const info = db.prepare('INSERT INTO cp_graph_product_defs (product_code, product_name, product_type, default_unit, description, is_active, sort_order, pack_id) VALUES (?, ?, ?, ?, ?, 1, ?, ?)')
            .run(pr.product_code, pr.product_name, pr.product_type || 'product', pr.default_unit ?? null, pr.description ?? null, pr.sort_order ?? 0, packId);
          productId = info.lastInsertRowid as number;
          s.inserted++;
        }
        for (const mt of pr.metrics || []) {
          db.prepare(`INSERT OR IGNORE INTO cp_graph_product_metrics (product_id, field_code, field_name, unit, data_type, sort_order) VALUES (?, ?, ?, ?, 'number', ?)`)
            .run(productId, mt.field_code, mt.field_name, mt.unit ?? null, mt.sort_order ?? 0);
        }
      }
    }

    // —— 周期类型枚举（cycle_type 通用化）————————————————————————————
    if (p.cycle_types && p.cycle_types.length) {
      const s = stat('cycle_types');
      if (onlyIfEmpty && tableCount(db, 'cycle_type_defs') > 0) { s.skipped += p.cycle_types.length; }
      else for (const ct of p.cycle_types) {
        const exists = db.prepare('SELECT 1 FROM cycle_type_defs WHERE code = ?').get(ct.code);
        if (exists) {
          if (strategy === 'overwrite') {
            db.prepare('UPDATE cycle_type_defs SET label=?, applies_to_class=?, sort_order=?, is_builtin=?, pack_id=? WHERE code=?')
              .run(ct.label, ct.applies_to_class ?? null, ct.sort_order ?? 0, builtinFlag, packId, ct.code);
            s.overwritten++;
          } else { s.skipped++; }
        } else {
          db.prepare('INSERT INTO cycle_type_defs (code, label, applies_to_class, sort_order, is_builtin, is_active, pack_id) VALUES (?, ?, ?, ?, ?, 1, ?)')
            .run(ct.code, ct.label, ct.applies_to_class ?? null, ct.sort_order ?? 0, builtinFlag, packId);
          s.inserted++;
        }
      }
    }

    // —— 方案B：行业包自带单位族 ————————————————————————————————————————
    // 写 units 行（pack_id=本包）；若带 factor 则同步写 unit_conversions 行（from_unit→该 dimension
    // 的 base），使包带的换算单位同时进 G7 unit_convert。unit_code 缺省由 display_label 归一。
    if (p.units && p.units.length) {
      const s = stat('units');
      if (onlyIfEmpty && tableCount(db, 'units') > 0) { s.skipped += p.units.length; }
      else for (const u of p.units) {
        const code = (u.unit_code || u.display_label || '').trim().toLowerCase().replace(/℃/g, 'c').replace(/℉/g, 'f').replace(/°/g, '').replace(/²/g, '2').replace(/³/g, '3');
        if (!code) { s.skipped++; continue; }
        const convertible = u.factor != null ? 1 : (u.convertible ?? 0);
        const dim = u.dimension ?? null;
        const exists = db.prepare('SELECT 1 FROM units WHERE unit_code=? AND pack_id=?').get(code, packId);
        if (exists) {
          if (strategy === 'overwrite') {
            db.prepare('UPDATE units SET display_label=?, group_label=?, dimension=?, convertible=?, sort_order=? WHERE unit_code=? AND pack_id=?')
              .run(u.display_label, u.group_label, dim, convertible, u.sort_order ?? 0, code, packId);
            s.overwritten++;
          } else { s.skipped++; }
        } else {
          db.prepare('INSERT INTO units (unit_code, display_label, group_label, dimension, convertible, sort_order, pack_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(code, u.display_label, u.group_label, dim, convertible, u.sort_order ?? 0, packId);
          s.inserted++;
        }
        // 带换算因子 → 同步进 unit_conversions（base 为该 dimension 的现有 base 单位）
        if (u.factor != null && dim) {
          const baseRow = db.prepare(`SELECT to_unit FROM unit_conversions WHERE dimension=? AND factor=1 AND offset=0 LIMIT 1`).get(dim) as { to_unit: string } | undefined;
          const base = baseRow ? baseRow.to_unit : code; // 无 base 则以自身为 base（factor=1）
          const convExists = db.prepare('SELECT 1 FROM unit_conversions WHERE from_unit=? AND dimension=? AND pack_id=?').get(code, dim, packId);
          if (!convExists) {
            db.prepare('INSERT INTO unit_conversions (from_unit, to_unit, factor, offset, dimension, pack_id) VALUES (?, ?, ?, ?, ?, ?)')
              .run(code, base, u.factor, u.offset ?? 0, dim, packId);
          } else if (strategy === 'overwrite') {
            db.prepare('UPDATE unit_conversions SET to_unit=?, factor=?, offset=? WHERE from_unit=? AND dimension=? AND pack_id=?')
              .run(base, u.factor, u.offset ?? 0, code, dim, packId);
          }
        }
      }
    }

    // —— 前向兼容段（app_settings JSON）———————————————————————————————
    // onlyIfEmpty（内置种子）时仅在该键尚未设置时写入，避免覆盖用户/后续包的设置。
    const writeExtra = (key: string, value: unknown, present: boolean) => {
      if (!present) return;
      if (onlyIfEmpty && getSetting(db, key) != null) return;
      setSetting(db, key, typeof value === 'string' ? value : JSON.stringify(value));
    };
    writeExtra(SETTING_UNIT_ENUMS, p.unit_enums, p.unit_enums != null);
    writeExtra(SETTING_BASELINE_FORMULAS, p.baseline_formulas, p.baseline_formulas != null);
    writeExtra(SETTING_LAG_DEFAULTS, p.lag_defaults, p.lag_defaults != null);
    // B4：prompt_domain_block 不再写全局键（避免多包互相覆盖串味），改写入
    // process_defs[process_code].prompt_domain_block（见下方 upsert）。

    // —— 阶段 A/B4：upsert process_defs（若 manifest 携带 process_code）——————
    // B4：领域提示词块按工艺归属，写入本工艺行（命中即用、跨工艺不串味）。
    if (pack.manifest.process_code) {
      const pc = pack.manifest.process_code;
      const domainBlock = (typeof p.prompt_domain_block === 'string' && p.prompt_domain_block.length > 0)
        ? p.prompt_domain_block : null;
      const pcExists = db.prepare('SELECT 1 FROM process_defs WHERE process_code = ?').get(pc);
      const now = new Date().toISOString();
      if (pcExists) {
        if (strategy === 'overwrite') {
          db.prepare(`UPDATE process_defs SET process_name=?, industry=?, prompt_domain_block=?, pack_id=?, updated_at=? WHERE process_code=?`)
            .run(pack.manifest.pack_name, pack.manifest.industry, domainBlock, packId, now, pc);
        }
      } else {
        db.prepare(`INSERT INTO process_defs (process_code, process_name, industry, prompt_domain_block, is_builtin, pack_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(pc, pack.manifest.pack_name, pack.manifest.industry, domainBlock, builtinFlag, packId, now, now);
      }
    }

    // —— 阶段 B1：图谱节点 ————————————————————————————————————————
    if (p.graph_nodes && p.graph_nodes.length) {
      const s = stat('graph_nodes');
      if (onlyIfEmpty && tableCount(db, 'cp_graph_nodes') > 0) { s.skipped += p.graph_nodes.length; }
      else for (const n of p.graph_nodes) {
        const exists = db.prepare('SELECT 1 FROM cp_graph_nodes WHERE node_id = ?').get(n.node_id);
        const pc = n.process_code ?? pack.manifest.process_code ?? null;
        if (exists) {
          if (strategy === 'overwrite') {
            db.prepare(`UPDATE cp_graph_nodes SET node_type=?,display_name=?,node_code=?,parent_area_code=?,parent_stage_code=?,x=?,y=?,z=?,physical_constraints_json=?,unit=?,linked_field_code=?,equipment_class=?,class_attrs_json=?,process_code=?,is_active=1,updated_at=datetime('now') WHERE node_id=?`)
              .run(n.node_type, n.display_name, n.node_code??null, n.parent_area_code??null, n.parent_stage_code??null, n.x, n.y, n.z??0, n.physical_constraints_json??null, n.unit??null, n.linked_field_code??null, n.equipment_class??null, n.class_attrs_json??null, pc, n.node_id);
            s.overwritten++;
          } else { s.skipped++; }
        } else {
          db.prepare(`INSERT INTO cp_graph_nodes (node_id,node_type,display_name,node_code,parent_area_code,parent_stage_code,x,y,z,physical_constraints_json,unit,linked_field_code,equipment_class,class_attrs_json,process_code,is_active,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,datetime('now'),datetime('now'))`)
            .run(n.node_id, n.node_type, n.display_name, n.node_code??null, n.parent_area_code??null, n.parent_stage_code??null, n.x, n.y, n.z??0, n.physical_constraints_json??null, n.unit??null, n.linked_field_code??null, n.equipment_class??null, n.class_attrs_json??null, pc);
          s.inserted++;
        }
      }
    }

    // —— 阶段 B1：图谱边 ————————————————————————————————————————
    if (p.graph_edges && p.graph_edges.length) {
      const s = stat('graph_edges');
      if (onlyIfEmpty && tableCount(db, 'cp_graph_edges') > 0) { s.skipped += p.graph_edges.length; }
      else for (const e of p.graph_edges) {
        const exists = db.prepare('SELECT 1 FROM cp_graph_edges WHERE edge_id = ?').get(e.edge_id);
        if (exists) {
          if (strategy === 'overwrite') {
            db.prepare(`UPDATE cp_graph_edges SET from_node=?,to_node=?,edge_type=?,flow_quantity=?,flow_unit=?,medium=?,design_pressure=?,design_temperature=?,is_feedback_loop=?,from_port=?,to_port=?,linked_flow_field_code=?,is_active=1,updated_at=datetime('now') WHERE edge_id=?`)
              .run(e.from_node, e.to_node, e.edge_type??'material', e.flow_quantity??null, e.flow_unit??null, e.medium??null, e.design_pressure??null, e.design_temperature??null, e.is_feedback_loop??0, e.from_port??null, e.to_port??null, e.linked_flow_field_code??null, e.edge_id);
            s.overwritten++;
          } else { s.skipped++; }
        } else {
          db.prepare(`INSERT INTO cp_graph_edges (edge_id,from_node,to_node,edge_type,flow_quantity,flow_unit,medium,design_pressure,design_temperature,is_feedback_loop,from_port,to_port,linked_flow_field_code,is_active,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,1,datetime('now'),datetime('now'))`)
            .run(e.edge_id, e.from_node, e.to_node, e.edge_type??'material', e.flow_quantity??null, e.flow_unit??null, e.medium??null, e.design_pressure??null, e.design_temperature??null, e.is_feedback_loop??0, e.from_port??null, e.to_port??null, e.linked_flow_field_code??null);
          s.inserted++;
        }
      }
    }

    // —— 阶段 B1：节点-测点绑定（node_metrics）————————————————————————
    if (p.node_metrics && p.node_metrics.length) {
      const s = stat('node_metrics');
      for (const m of p.node_metrics) {
        const policy = db.prepare('SELECT classification, external_send_allowed FROM field_classification WHERE field_code=?').get(m.field_code) as
          {classification: string; external_send_allowed: number} | undefined;
        const allowed = policy && (policy.classification === 'A' || policy.classification === 'B') && policy.external_send_allowed === 1 && (m.is_external_send === undefined || m.is_external_send === 1) ? 1 : 0;
        const prior = db.prepare('SELECT is_external_send FROM cp_graph_node_metrics WHERE node_id=? AND field_code=?').get(m.node_id, m.field_code) as {is_external_send: number} | undefined;
        if (!prior) {
          db.prepare(`INSERT INTO cp_graph_node_metrics (node_id,field_code,sort_order,is_external_send,calibration_date,created_at) VALUES (?,?,?,?,?,datetime('now'))`)
            .run(m.node_id, m.field_code, m.sort_order??0, allowed, m.calibration_date??null);
          s.inserted++;
        } else if (strategy === 'overwrite') {
          db.prepare('UPDATE cp_graph_node_metrics SET sort_order=?, is_external_send=?, calibration_date=? WHERE node_id=? AND field_code=?')
            .run(m.sort_order??0, prior.is_external_send === 1 ? allowed : 0, m.calibration_date??null, m.node_id, m.field_code);
          s.overwritten++;
        } else { s.skipped++; }
      }
    }

    // —— R55：仪表类别默认相对精度（按工艺存放；只收 FLOW/WEIGHING 的有限 (0,1] 值）——
    if (p.instrument_precision_defaults && pack.manifest.process_code) {
      const s = stat('instrument_precision_defaults');
      const clean = sanitizeInstrumentPrecisionDefaults(p.instrument_precision_defaults);
      if (clean.length > 0) {
        const map = readInstrumentPrecisionMap(db);
        if (map[pack.manifest.process_code] && strategy !== 'overwrite') { s.skipped += clean.length; }
        else {
          map[pack.manifest.process_code] = clean;
          setSetting(db, SETTING_INSTRUMENT_PRECISION, JSON.stringify(map));
          s.inserted += clean.length;
        }
      }
    }

    // —— D2：经济模型段（items / carbon_factors / field_links；红线：绝不含价格）——————
    // 只读取 economics 的三个已知子段；即使包内混入 econ_prices/econ_price_books 也一律忽略
    // （防御纵深：价格账套 = C 级机密，永不入库/出境）。各表打 pack_id 溯源。
    if (p.economics && typeof p.economics === 'object') {
      const ec = p.economics;
      if (ec.items && ec.items.length) {
        const s = stat('econ_items');
        if (onlyIfEmpty && tableCount(db, 'econ_items') > 0) { s.skipped += ec.items.length; }
        else for (const it of ec.items) {
          const exists = db.prepare('SELECT 1 FROM econ_items WHERE item_code = ?').get(it.item_code);
          if (exists) {
            if (strategy === 'overwrite') {
              db.prepare(`UPDATE econ_items SET item_type=?, name=?, default_unit=?, note=?, pack_id=?, updated_at=datetime('now') WHERE item_code=?`)
                .run(it.item_type, it.name, it.default_unit ?? null, it.note ?? null, packId, it.item_code);
              s.overwritten++;
            } else { s.skipped++; }
          } else {
            db.prepare(`INSERT INTO econ_items (item_code, item_type, name, default_unit, note, pack_id) VALUES (?, ?, ?, ?, ?, ?)`)
              .run(it.item_code, it.item_type, it.name, it.default_unit ?? null, it.note ?? null, packId);
            s.inserted++;
          }
        }
      }
      if (ec.carbon_factors && ec.carbon_factors.length) {
        const s = stat('carbon_factors');
        if (onlyIfEmpty && tableCount(db, 'econ_carbon_factors') > 0) { s.skipped += ec.carbon_factors.length; }
        else for (const cf of ec.carbon_factors) {
          const exists = db.prepare('SELECT 1 FROM econ_carbon_factors WHERE energy_type = ?').get(cf.energy_type);
          if (exists) {
            if (strategy === 'overwrite') {
              db.prepare(`UPDATE econ_carbon_factors SET factor_kgco2_per_unit=?, unit=?, source=?, pack_id=?, updated_at=datetime('now') WHERE energy_type=?`)
                .run(cf.factor_kgco2_per_unit, cf.unit, cf.source ?? null, packId, cf.energy_type);
              s.overwritten++;
            } else { s.skipped++; }
          } else {
            db.prepare(`INSERT INTO econ_carbon_factors (energy_type, factor_kgco2_per_unit, unit, source, pack_id) VALUES (?, ?, ?, ?, ?)`)
              .run(cf.energy_type, cf.factor_kgco2_per_unit, cf.unit, cf.source ?? null, packId);
            s.inserted++;
          }
        }
      }
      if (ec.field_links && ec.field_links.length) {
        const s = stat('econ_field_links');
        if (onlyIfEmpty && tableCount(db, 'econ_field_links') > 0) { s.skipped += ec.field_links.length; }
        else for (const fl of ec.field_links) {
          const exists = db.prepare('SELECT 1 FROM econ_field_links WHERE field_code = ?').get(fl.field_code);
          if (exists) {
            if (strategy === 'overwrite') {
              db.prepare(`UPDATE econ_field_links SET item_code=?, link_role=?, pack_id=?, updated_at=datetime('now') WHERE field_code=?`)
                .run(fl.item_code, fl.link_role || 'consume', packId, fl.field_code);
              s.overwritten++;
            } else { s.skipped++; }
          } else {
            db.prepare(`INSERT INTO econ_field_links (field_code, item_code, link_role, pack_id) VALUES (?, ?, ?, ?)`)
              .run(fl.field_code, fl.item_code, fl.link_role || 'consume', packId);
            s.inserted++;
          }
        }
      }
    }

    // —— I1：放大模板段按 process_code + pack_id 持久化；绝不再写全局 app_settings。——
    const scaleupProcessCode = pack.manifest.process_code;
    if (isUsableScaleupTemplate(p.scaleup_template) && scaleupProcessCode && packId) {
      const s = stat('scaleup_template');
      const result = upsertProcessScaleupTemplate(
        db, scaleupProcessCode, packId, pack.manifest.version, p.scaleup_template, strategy, onlyIfEmpty
      );
      s[result]++;
    } else if (scaleupProcessCode && packId) {
      // 老包没有 scaleup_template 时，仅对单工艺旧库保守迁移旧全局模板。
      const migrated = migrateSingleProcessLegacyScaleupTemplate(
        db, scaleupProcessCode, packId, pack.manifest.version
      );
      if (migrated === 'inserted') stat('scaleup_template').inserted++;
    }
  });

  try {
    tx();
    invalidateQuantityMetadataCaches();
    return { ok: true, sections };
  } catch (e) {
    return { ok: false, sections, error: (e as Error).message };
  }
}

// ── 导出 ────────────────────────────────────────────────────────────────────
/** 把当前库中各行业知识表反向打包为一个 IndustryPack（含本厂自建条目）。
 *  opts.processCode：指定时仅导出该工艺的拓扑节点/边/测点绑定，同时按工艺过滤 area/stage/field。
 */
export function exportPack(db: Database.Database, manifest: Partial<PackManifest> = {}, opts: { processCode?: string } = {}): IndustryPack {
  const pc = opts.processCode || undefined;
  const q = <T>(sql: string, ...args: unknown[]): T[] => { try { return (args.length ? db.prepare(sql).all(...args) : db.prepare(sql).all()) as T[]; } catch { return []; } };

  const equipment_classes: PackEquipmentClass[] = q<any>('SELECT class_code, class_name, icon, attr_template_json, ports_json, sort_order FROM equipment_class_defs ORDER BY sort_order, class_code')
    .map(r => ({ class_code: r.class_code, class_name: r.class_name, icon: r.icon ?? null, attr_template: safeJson(r.attr_template_json, []), ports: safeJson(r.ports_json, []), sort_order: r.sort_order ?? 0 }));
  const area_defs: PackAreaDef[] = (pc
    ? q<any>('SELECT area_code, area_name, area_segment, sort_order, process_code FROM cp_graph_area_defs WHERE process_code=? ORDER BY sort_order, area_code', pc)
    : q<any>('SELECT area_code, area_name, area_segment, sort_order, process_code FROM cp_graph_area_defs ORDER BY sort_order, area_code'))
    .map(r => ({ area_code: r.area_code, area_name: r.area_name, area_segment: r.area_segment ?? 1, sort_order: r.sort_order ?? 0, process_code: r.process_code ?? null }));
  const stage_defs: PackStageDef[] = (pc
    ? q<any>('SELECT stage_code, stage_name, area_code, sort_order, process_code FROM cp_graph_stage_defs WHERE process_code=? ORDER BY sort_order, stage_code', pc)
    : q<any>('SELECT stage_code, stage_name, area_code, sort_order, process_code FROM cp_graph_stage_defs ORDER BY sort_order, stage_code'))
    .map(r => ({ stage_code: r.stage_code, stage_name: r.stage_name, area_code: r.area_code ?? null, sort_order: r.sort_order ?? 0, process_code: r.process_code ?? null }));
  // V6.8 S3-1：重复性两列只在 v108 之后的库里存在（q 出错会静默返回空数组，不能直接加列）
  const fdColsNow = fieldDictionaryColumns(db);
  const extColsSelect = PACK_FIELD_EXT_COLUMNS.filter(c => fdColsNow.has(c));
  const repCols = (fieldDictionaryHasRepeatability(db) ? ', repeatability_r, repeatability_note' : '')
    + (extColsSelect.length ? ', ' + extColsSelect.join(', ') : '');
  const field_dictionary: PackFieldDict[] = (pc
    ? q<any>('SELECT field_code, field_name, unit, data_type, field_category, standard_field_type, sensitivity_level, masking_required, safe_range_min, safe_range_max, constraint_type, description, is_steady_key, precision_abs, test_method, aliases_json, monotonic_json, process_code' + repCols + ' FROM field_dictionary WHERE process_code=? ORDER BY field_code', pc)
    : q<any>('SELECT field_code, field_name, unit, data_type, field_category, standard_field_type, sensitivity_level, masking_required, safe_range_min, safe_range_max, constraint_type, description, is_steady_key, precision_abs, test_method, aliases_json, monotonic_json, process_code' + repCols + ' FROM field_dictionary ORDER BY field_code'))
    .map(r => ({ field_code: r.field_code, field_name: r.field_name, unit: r.unit ?? null, data_type: r.data_type || 'number', field_category: r.field_category ?? null, standard_field_type: r.standard_field_type ?? null, sensitivity_level: r.sensitivity_level || 'medium', masking_required: r.masking_required ?? 0, safe_range_min: r.safe_range_min ?? null, safe_range_max: r.safe_range_max ?? null, constraint_type: r.constraint_type || 'soft', description: r.description ?? null, is_steady_key: r.is_steady_key ?? 0, precision_abs: r.precision_abs ?? null, test_method: r.test_method ?? null, aliases_json: r.aliases_json ?? null, monotonic_json: r.monotonic_json ?? null, process_code: r.process_code ?? null,
      ...(Object.prototype.hasOwnProperty.call(r,'repeatability_r') ? { repeatability_r: r.repeatability_r ?? null, repeatability_note: r.repeatability_note ?? null } : {}),
      // Preserve explicit null from existing columns; omission means the old-format source did not carry this column.
      ...Object.fromEntries(extColsSelect.filter(c => r[c] !== undefined).map(c => [c, r[c]])) }));
  // #26：字段分级/物理极值/约束规则三表无 process_code 列，但 field_code/param_code 全局唯一
  // （#38 Layer2 未放宽），工艺归属经 field_dictionary.process_code 派生。按工艺导出（pc）时
  // 仅取属于本工艺的条目，避免「导出当前工艺」误打包他工艺的分级/极值/规则（跨工艺污染）。
  const field_classification: PackFieldClassification[] = (pc
    ? q<any>('SELECT field_code, field_category, classification, restore_whitelist, external_send_allowed, notes FROM field_classification WHERE field_code IN (SELECT field_code FROM field_dictionary WHERE process_code=?) ORDER BY field_code', pc)
    : q<any>('SELECT field_code, field_category, classification, restore_whitelist, external_send_allowed, notes FROM field_classification ORDER BY field_code'))
    .map(r => ({ field_code: r.field_code, field_category: r.field_category, classification: r.classification, restore_whitelist: r.restore_whitelist, external_send_allowed: r.external_send_allowed, notes: r.notes ?? null }));
  const industrial_limits: PackIndustrialLimit[] = (pc
    ? q<any>('SELECT param_code, param_name, min_value, max_value, unit, enabled FROM industrial_limits WHERE param_code IN (SELECT field_code FROM field_dictionary WHERE process_code=?) ORDER BY param_code', pc)
    : q<any>('SELECT param_code, param_name, min_value, max_value, unit, enabled FROM industrial_limits ORDER BY param_code'))
    .map(r => ({ param_code: r.param_code, param_name: r.param_name, min_value: r.min_value, max_value: r.max_value, unit: r.unit ?? null, enabled: r.enabled ?? 1 }));
  // 约束规则按 target_scope_type 分别映射工艺：metric→字段、stage→工段定义、area→区域定义、unit→节点位号。
  const constraint_rules: PackConstraintRule[] = (pc
    ? q<any>(
        `SELECT rule_code, rule_name, rule_type, target_scope_type, target_scope_code, trigger_expression, lower_bound, upper_bound, priority_level, hit_action, rule_description, binding_form, binding_json, enabled
           FROM constraint_rules
          WHERE (target_scope_type='metric' AND target_scope_code IN (SELECT field_code FROM field_dictionary WHERE process_code=?))
             OR (target_scope_type='stage'  AND target_scope_code IN (SELECT stage_code FROM cp_graph_stage_defs WHERE process_code=?))
             OR (target_scope_type='area'   AND target_scope_code IN (SELECT area_code  FROM cp_graph_area_defs  WHERE process_code=?))
             OR (target_scope_type='unit'   AND target_scope_code IN (SELECT node_code  FROM cp_graph_nodes WHERE process_code=? AND node_code IS NOT NULL))
          ORDER BY rule_code`, pc, pc, pc, pc)
    : q<any>('SELECT rule_code, rule_name, rule_type, target_scope_type, target_scope_code, trigger_expression, lower_bound, upper_bound, priority_level, hit_action, rule_description, binding_form, binding_json, enabled FROM constraint_rules ORDER BY rule_code'))
    .map(r => {
      const out: PackConstraintRule = { rule_code: r.rule_code, rule_name: r.rule_name, rule_type: r.rule_type, target_scope_type: r.target_scope_type, target_scope_code: r.target_scope_code, trigger_expression: r.trigger_expression, lower_bound: r.lower_bound ?? null, upper_bound: r.upper_bound ?? null, priority_level: r.priority_level, hit_action: r.hit_action, rule_description: r.rule_description ?? null, enabled: r.enabled ?? 1 };
      // H18：带结构化绑定的规则导出绑定（无绑定则不出现这两个键，旧包形态不变）。
      if (r.binding_form && r.binding_json) { try { out.binding_form = r.binding_form; out.binding = JSON.parse(r.binding_json); } catch { /* 库里坏 JSON：不导出绑定 */ } }
      return out;
    });
  // D2：表达式约束（process_code 是本表自带列，不必像 constraint_rules 那样经 field_dictionary 派生）。
  const expression_rules: PackExpressionRule[] = (pc
    ? q<any>('SELECT name, process_code, expr_json, severity, enabled FROM expression_rules WHERE process_code=? ORDER BY id', pc)
    : q<any>('SELECT name, process_code, expr_json, severity, enabled FROM expression_rules ORDER BY id'))
    .map(r => ({ name: r.name, process_code: r.process_code ?? null, expr_json: safeJson<ExprNode | null>(r.expr_json, null), severity: r.severity === 'soft' ? 'soft' as const : 'hard' as const, enabled: r.enabled ?? 0 }))
    .filter(r => r.expr_json !== null) as PackExpressionRule[];
  const cycle_types: PackCycleType[] = q<any>("SELECT code, label, applies_to_class, sort_order FROM cycle_type_defs WHERE COALESCE(pack_id, '') <> 'builtin' ORDER BY sort_order, code")
    .map(r => ({ code: r.code, label: r.label, applies_to_class: r.applies_to_class ?? null, sort_order: r.sort_order ?? 0 }));

  // Q-206：按单工艺导出时，原料/产品目录按「指标字段属于本工艺」过滤，不串入他工艺条目
  const pcFieldCodes = new Set(pc ? q<any>('SELECT field_code FROM field_dictionary WHERE process_code=?', pc).map(r => String(r.field_code)) : []);
  const rawMaterialRows = q<any>('SELECT id, material_code, material_name, material_category, default_unit, description, sort_order FROM raw_material_catalog ORDER BY sort_order, material_code')
    .filter(r => !pc || q<any>('SELECT field_code FROM raw_material_catalog_metrics WHERE catalog_id = ' + Number(r.id)).some(m => pcFieldCodes.has(String(m.field_code))));
  const raw_material_catalog: PackRawMaterial[] = rawMaterialRows
    .map(r => ({
      material_code: r.material_code, material_name: r.material_name, material_category: r.material_category ?? null,
      default_unit: r.default_unit ?? null, description: r.description ?? null, sort_order: r.sort_order ?? 0,
      metrics: q<any>(`SELECT field_code, field_name, unit, sort_order, description FROM raw_material_catalog_metrics WHERE catalog_id = ${Number(r.id)} ORDER BY sort_order`)
        .filter(m => !pc || pcFieldCodes.has(String(m.field_code)))
        .map(m => ({ field_code: m.field_code, field_name: m.field_name, unit: m.unit ?? null, sort_order: m.sort_order ?? 0, description: m.description ?? null })),
    }));
  const productRows = q<any>('SELECT id, product_code, product_name, product_type, default_unit, description, sort_order FROM cp_graph_product_defs ORDER BY sort_order, product_code')
    .filter(r => !pc || q<any>('SELECT field_code FROM cp_graph_product_metrics WHERE product_id = ' + Number(r.id)).some(m => pcFieldCodes.has(String(m.field_code))));
  const product_defs: PackProduct[] = productRows
    .map(r => ({
      product_code: r.product_code, product_name: r.product_name, product_type: r.product_type || 'product',
      default_unit: r.default_unit ?? null, description: r.description ?? null, sort_order: r.sort_order ?? 0,
      metrics: q<any>(`SELECT field_code, field_name, unit, sort_order FROM cp_graph_product_metrics WHERE product_id = ${Number(r.id)} ORDER BY sort_order`)
        .filter(m => !pc || pcFieldCodes.has(String(m.field_code)))
        .map(m => ({ field_code: m.field_code, field_name: m.field_name, unit: m.unit ?? null, sort_order: m.sort_order ?? 0 })),
    }));

  // 阶段 B1：图谱拓扑导出（按 processCode 过滤）
  const graph_nodes: PackNode[] = (pc
    ? q<any>('SELECT node_id,node_type,display_name,node_code,parent_area_code,parent_stage_code,x,y,z,physical_constraints_json,unit,linked_field_code,equipment_class,class_attrs_json,process_code FROM cp_graph_nodes WHERE is_active=1 AND process_code=? ORDER BY created_at', pc)
    : q<any>('SELECT node_id,node_type,display_name,node_code,parent_area_code,parent_stage_code,x,y,z,physical_constraints_json,unit,linked_field_code,equipment_class,class_attrs_json,process_code FROM cp_graph_nodes WHERE is_active=1 ORDER BY created_at'))
    .map(r => ({ node_id: r.node_id, node_type: r.node_type, display_name: r.display_name, node_code: r.node_code??null, parent_area_code: r.parent_area_code??null, parent_stage_code: r.parent_stage_code??null, x: r.x, y: r.y, z: r.z??0, physical_constraints_json: r.physical_constraints_json??null, unit: r.unit??null, linked_field_code: r.linked_field_code??null, equipment_class: r.equipment_class??null, class_attrs_json: r.class_attrs_json??null, process_code: r.process_code??null }));
  const nodeIdSet = new Set(graph_nodes.map(n => n.node_id));
  const allEdges = q<any>('SELECT edge_id,from_node,to_node,edge_type,flow_quantity,flow_unit,medium,design_pressure,design_temperature,is_feedback_loop,from_port,to_port,linked_flow_field_code FROM cp_graph_edges WHERE is_active=1');
  const graph_edges: PackEdge[] = allEdges
    .filter(r => !pc || (nodeIdSet.has(r.from_node) && nodeIdSet.has(r.to_node)))
    .map(r => ({ edge_id: r.edge_id, from_node: r.from_node, to_node: r.to_node, edge_type: r.edge_type??'material', flow_quantity: r.flow_quantity??null, flow_unit: r.flow_unit??null, medium: r.medium??null, design_pressure: r.design_pressure??null, design_temperature: r.design_temperature??null, is_feedback_loop: r.is_feedback_loop??0, from_port: r.from_port??null, to_port: r.to_port??null, linked_flow_field_code: r.linked_flow_field_code??null }));
  const node_metrics: PackNodeMetric[] = (nodeIdSet.size > 0
    ? q<any>(`SELECT node_id,field_code,sort_order,is_external_send,calibration_date FROM cp_graph_node_metrics WHERE node_id IN (${[...nodeIdSet].map(()=>'?').join(',')})`, ...[...nodeIdSet])
    : [])
    .map(r => ({ node_id: r.node_id, field_code: r.field_code, sort_order: r.sort_order??0, is_external_send: r.is_external_send??1, calibration_date: r.calibration_date??null }));

  // 方案B：导出非内置（行业包/用户新增）录入单位；带换算的回带 factor/offset。
  // builtin 单位各库由 seedUnits 种子，不导出避免重复内置。
  const units: PackUnit[] = q<any>(
    `SELECT u.unit_code, u.display_label, u.group_label, u.dimension, u.convertible, u.sort_order,
            c.factor AS factor, c.offset AS offset
       FROM units u
       LEFT JOIN unit_conversions c ON c.from_unit = u.unit_code AND c.dimension = u.dimension AND c.pack_id = u.pack_id
      WHERE u.pack_id IS NOT NULL AND u.pack_id != 'builtin'
      ORDER BY u.group_label, u.sort_order, u.unit_code`
  ).map(r => ({
    unit_code: r.unit_code, display_label: r.display_label, group_label: r.group_label,
    dimension: r.dimension ?? null, convertible: r.convertible ?? 0, sort_order: r.sort_order ?? 0,
    factor: r.factor ?? null, offset: r.offset ?? null,
  }));

  // ── D2：经济模型段（红线：只查 items/carbon_factors/field_links，绝不查 econ_prices/econ_price_books）──
  const econFieldLinks: PackEconFieldLink[] = (pc
    ? q<any>('SELECT field_code, item_code, link_role FROM econ_field_links WHERE field_code IN (SELECT field_code FROM field_dictionary WHERE process_code=?) ORDER BY field_code', pc)
    : q<any>('SELECT field_code, item_code, link_role FROM econ_field_links ORDER BY field_code'))
    .map(r => ({ field_code: r.field_code, item_code: r.item_code, link_role: r.link_role || 'consume' }));
  const linkedItemCodes = new Set(econFieldLinks.map(l => l.item_code));
  const econItems: PackEconItem[] = q<any>('SELECT item_code, item_type, name, default_unit, note FROM econ_items ORDER BY item_code')
    .filter(r => !pc || linkedItemCodes.has(r.item_code))
    .map(r => ({ item_code: r.item_code, item_type: r.item_type, name: r.name, default_unit: r.default_unit ?? null, note: r.note ?? null }));
  const carbonFactors: PackCarbonFactor[] = q<any>('SELECT energy_type, factor_kgco2_per_unit, unit, source FROM econ_carbon_factors ORDER BY energy_type')
    .map(r => ({ energy_type: r.energy_type, factor_kgco2_per_unit: r.factor_kgco2_per_unit, unit: r.unit, source: r.source ?? null }));
  const economics: PackEconomics | undefined = (econItems.length || carbonFactors.length || econFieldLinks.length)
    ? {
        items: econItems.length ? econItems : undefined,
        carbon_factors: carbonFactors.length ? carbonFactors : undefined,
        field_links: econFieldLinks.length ? econFieldLinks : undefined,
      }
    : undefined;

  // ── I1：优先导出目标工艺已持久化的包模板；旧库没有模板记录时才兼容回退项目档案。──
  const persistedScaleupTemplate = pc ? readProcessScaleupTemplate(db, pc, manifest.pack_id) : undefined;
  const scaleupLevels: PackScaleupLevelTpl[] = (!persistedScaleupTemplate && pc)
    ? q<any>("SELECT level, scale_basis_json FROM scaleup_levels WHERE process_code=? GROUP BY level ORDER BY CASE level WHEN 'lab' THEN 1 WHEN 'pilot' THEN 2 WHEN 'prod' THEN 3 ELSE 9 END", pc)
        .map(r => ({ level: r.level, scale_basis_json: r.scale_basis_json ?? null }))
    : [];
  const suggestedFields = econFieldLinks.map(l => l.field_code);
  const scaleup_template: PackScaleupTemplate | undefined = persistedScaleupTemplate || (pc && (scaleupLevels.length || suggestedFields.length)
    ? {
        levels: scaleupLevels.length ? scaleupLevels : undefined,
        suggested_fields: suggestedFields.length ? suggestedFields : undefined,
      }
    : undefined);

  const payload: PackPayload = {
    equipment_classes, area_defs, stage_defs, field_dictionary, field_classification,
    product_defs, raw_material_catalog, constraint_rules,
    expression_rules: expression_rules.length ? expression_rules : undefined,
    industrial_limits, cycle_types,
    units: units.length ? units : undefined,
    economics,
    scaleup_template,
    graph_nodes: graph_nodes.length ? graph_nodes : undefined,
    graph_edges: graph_edges.length ? graph_edges : undefined,
    node_metrics: node_metrics.length ? node_metrics : undefined,
    instrument_precision_defaults: (pc && readInstrumentPrecisionMap(db)[pc]) ? sanitizeInstrumentPrecisionDefaults(readInstrumentPrecisionMap(db)[pc]) : undefined,
    unit_enums: safeJson(getSetting(db, SETTING_UNIT_ENUMS), undefined),
    baseline_formulas: safeJson(getSetting(db, SETTING_BASELINE_FORMULAS), []),
    lag_defaults: safeJson(getSetting(db, SETTING_LAG_DEFAULTS), []),
    // B4：领域提示词块按工艺导出（读 process_defs[pc].prompt_domain_block）。
    // 仅在指定 processCode 时携带；无 pc 的全库通用导出不附带单一领域块。
    prompt_domain_block: pc ? (getProcessDomainBlock(db, pc) || undefined) : undefined,
  };

  return {
    manifest: {
      pack_id: manifest.pack_id || `export-${Date.now()}`,
      pack_name: manifest.pack_name || '本厂配置导出包',
      industry: manifest.industry || 'custom',
      version: manifest.version || '1.0.0',
      created_by: manifest.created_by || 'system',
      schema_version: PACK_SCHEMA_VERSION,
      created_at: new Date().toISOString(),
      process_code: pc || manifest.process_code,
    },
    payload,
  };
}

/**
 * O6：把针状焦演示工艺打成可分发的内置 .cgpack（含 D2 economics / scaleup_template 段）。
 * 复用 exportPack(process_code='needle_coke')：economics 只取 items/carbon/field_links、
 * scaleup_template 取 levels + 关联字段——价格账套（econ_prices/econ_price_books）由
 * exportPack 结构性排除，守「价格绝不入导出包」红线。虚构演示价格仍留 O2 本机种子（demo:install）。
 */
export function exportDemoPack(db: Database.Database): IndustryPack {
  return exportPack(db, {
    pack_id: 'builtin-needle-coke-demo',
    pack_name: '针状焦演示工艺包（含经济/放大段，不含价格）',
    industry: 'needle_coke',
    version: '1.0.0',
    created_by: 'CogniGraph 预制',
    process_code: 'needle_coke',
  }, { processCode: 'needle_coke' });
}

function safeJson<T>(text: string | null | undefined, fallback: T): T {
  if (text == null) return fallback;
  try { return JSON.parse(text) as T; } catch { return fallback; }
}

/** B4：读取某工艺的领域提示词块（process_defs.prompt_domain_block）。查不到返回空串。 */
function getProcessDomainBlock(db: Database.Database, processCode: string): string {
  try {
    const row = db.prepare('SELECT prompt_domain_block FROM process_defs WHERE process_code = ?').get(processCode) as { prompt_domain_block: string | null } | undefined;
    return row?.prompt_domain_block || '';
  } catch { return ''; }
}

// ── 内置针状焦行业包（出厂第一包；原 database.ts 种子数据的单一事实来源）────────
// ⚠ 本常量是 createAllTables 首次安装时的种子来源（见 database.ts
// importBuiltinNeedleCokePack）。修改任一条目即修改"出厂默认知识"，需同步评估
// 对既有种子库的等价性（S40 测试断言条目数 + 关键值）。
export const BUILTIN_NEEDLE_COKE_PACK: IndustryPack = {
  manifest: {
    pack_id: BUILTIN_PACK_ID,
    pack_name: '针状焦延迟焦化装置（出厂内置）',
    industry: 'needle_coke_delayed_coking',
    version: '1.0.0',
    created_by: 'CogniGraph 出厂',
    schema_version: PACK_SCHEMA_VERSION,
    process_code: 'needle_coke',
  },
  payload: {
    area_defs: [
      { area_code: 'PREP', area_name: '原料预处理区', area_segment: 1, sort_order: 1 },
      { area_code: 'COKE', area_name: '延迟焦化区', area_segment: 2, sort_order: 2 },
      { area_code: 'FRAC', area_name: '分馏稳定区', area_segment: 3, sort_order: 3 },
      { area_code: 'CALC', area_name: '煅烧成型区', area_segment: 4, sort_order: 4 },
    ],
    stage_defs: [
      { stage_code: 'PREP-SETTLE', stage_name: '原料沉降澄清', area_code: 'PREP', sort_order: 1 },
      { stage_code: 'PREP-BLEND', stage_name: '原料调合', area_code: 'PREP', sort_order: 2 },
      { stage_code: 'COKE-HEAT', stage_name: '原料加热', area_code: 'COKE', sort_order: 1 },
      { stage_code: 'COKE-REACT', stage_name: '延迟焦化反应', area_code: 'COKE', sort_order: 2 },
      { stage_code: 'FRAC-SEP', stage_name: '焦化产物分馏', area_code: 'FRAC', sort_order: 1 },
      { stage_code: 'FRAC-COMP', stage_name: '气体压缩稳定', area_code: 'FRAC', sort_order: 2 },
      { stage_code: 'CALC-KILN', stage_name: '高温煅烧', area_code: 'CALC', sort_order: 1 },
      { stage_code: 'CALC-COOL', stage_name: '冷却输送', area_code: 'CALC', sort_order: 2 },
    ],
    raw_material_catalog: [
      {
        material_code: 'RM-FCC-SLURRY', material_name: 'FCC油浆（催化裂化油浆）', material_category: '液体原料', default_unit: 't',
        description: '催化裂化装置副产油浆，经沉降脱除催化剂细粉后作为针状焦生产主原料（对应图谱 F-01 → T-101）', sort_order: 1,
        metrics: [
          { field_code: 'rm_fcc_slurry_density_20', field_name: '20℃密度', unit: 'g/cm³', sort_order: 1, description: '原料油浆在20℃下的密度，反映原料族组成' },
          { field_code: 'rm_fcc_slurry_sulfur', field_name: '硫含量', unit: '%', sort_order: 2, description: '原料硫含量，影响产品硫分及环保排放' },
          { field_code: 'rm_fcc_slurry_ccr', field_name: '残炭值', unit: '%', sort_order: 3, description: '康氏残炭值，关联生焦产率' },
          { field_code: 'rm_fcc_slurry_ash', field_name: '灰分', unit: '%', sort_order: 4, description: '催化剂细粉残留水平，影响成品焦灰分' },
        ],
      },
      {
        material_code: 'RM-FUEL-GAS', material_name: '燃料气', material_category: '燃料/公用工程', default_unit: 'Nm³',
        description: '加热炉燃烧用燃料气，维持原料加热炉出口温度（对应图谱 F-02 → H-101/H-102）', sort_order: 2,
        metrics: [
          { field_code: 'rm_fuel_gas_heat_value', field_name: '低位发热值', unit: 'MJ/Nm³', sort_order: 1, description: '燃料气热值，影响加热炉燃烧效率与出口温度稳定性' },
          { field_code: 'rm_fuel_gas_h2s', field_name: '硫化氢含量', unit: 'mg/Nm³', sort_order: 2, description: '燃料气中H2S含量，环保排放监控指标' },
        ],
      },
    ],
    product_defs: [
      {
        product_code: 'PROD-NEEDLE-COKE', product_name: '煅烧针状焦', product_type: 'product', default_unit: 't',
        description: '经回转窑（K-201）高温煅烧后的成品针状焦，是石墨电极的关键原料（对应图谱 T-201 → S-01）', sort_order: 1,
        metrics: [
          { field_code: 'prod_needle_coke_true_density', field_name: '真密度', unit: 'g/cm³', sort_order: 1 },
          { field_code: 'prod_needle_coke_crystallite_size', field_name: '晶粒尺寸Lc', unit: 'nm', sort_order: 2 },
          { field_code: 'prod_needle_coke_cte', field_name: '热膨胀系数CTE', unit: '10⁻⁶/℃', sort_order: 3 },
          { field_code: 'prod_needle_coke_sulfur', field_name: '硫含量', unit: '%', sort_order: 4 },
        ],
      },
      {
        product_code: 'PROD-LIGHT-HC', product_name: '焦化轻烃（汽柴油组分）', product_type: 'product', default_unit: 't',
        description: '气体压缩稳定单元（V-101）产出的轻烃组分，外送至下游加工装置（对应图谱 V-101 → S-02）', sort_order: 2,
        metrics: [
          { field_code: 'prod_light_hc_density_20', field_name: '密度（20℃）', unit: 'g/cm³', sort_order: 1 },
          { field_code: 'prod_light_hc_distillation', field_name: '馏程范围', unit: '℃', sort_order: 2 },
        ],
      },
      {
        product_code: 'PROD-CIRC-OIL', product_name: '焦化循环油（蜡油）', product_type: 'intermediate', default_unit: 't',
        description: '焦化分馏塔（C-101）塔底循环油/蜡油，部分回炼至加热炉、部分作为中间产物外送（对应图谱 T-103 → SP-01）', sort_order: 3,
        metrics: [
          { field_code: 'prod_circ_oil_density_20', field_name: '密度（20℃）', unit: 'g/cm³', sort_order: 1 },
          { field_code: 'prod_circ_oil_ccr', field_name: '残炭值', unit: '%', sort_order: 2 },
        ],
      },
      {
        product_code: 'PROD-GREEN-COKE', product_name: '生针状焦', product_type: 'intermediate', default_unit: 't',
        description: '焦炭塔（DC-101/102/103）生成的生针状焦（含挥发分），煅烧前的中间产物（对应图谱 DC-103 → SP-02）', sort_order: 4,
        metrics: [
          { field_code: 'prod_green_coke_volatile', field_name: '挥发分', unit: '%', sort_order: 1 },
          { field_code: 'prod_green_coke_moisture', field_name: '水分', unit: '%', sort_order: 2 },
        ],
      },
    ],
    field_dictionary: [
      // 工艺测点
      { field_code: 'c101_top_temp', field_name: '焦化分馏塔塔顶温度', unit: '℃', field_category: 'process', standard_field_type: 'temperature', sensitivity_level: 'high', safe_range_min: 80, safe_range_max: 200, description: '焦化分馏塔（C-101）塔顶操作温度，影响轻重组分切割精度' },
      { field_code: 'dc101_top_pressure', field_name: '一号焦炭塔塔顶压力', unit: 'MPa', field_category: 'process', standard_field_type: 'pressure', sensitivity_level: 'high', safe_range_min: 0, safe_range_max: 1, description: '一号焦炭塔（DC-101）塔顶操作压力，关联生焦质量与操作安全裕度' },
      { field_code: 'dc102_top_pressure', field_name: '二号焦炭塔塔顶压力', unit: 'MPa', field_category: 'process', standard_field_type: 'pressure', sensitivity_level: 'high', safe_range_min: 0, safe_range_max: 1, description: '二号焦炭塔（DC-102）塔顶操作压力' },
      { field_code: 'dc103_top_pressure', field_name: '三号焦炭塔塔顶压力', unit: 'MPa', field_category: 'process', standard_field_type: 'pressure', sensitivity_level: 'high', safe_range_min: 0, safe_range_max: 1, description: '三号焦炭塔（DC-103）塔顶操作压力' },
      { field_code: 'h101_outlet_temp', field_name: '一号加热炉出口温度', unit: '℃', field_category: 'process', standard_field_type: 'temperature', sensitivity_level: 'high', safe_range_min: 480, safe_range_max: 510, description: '一号加热炉（H-101）出口温度，是焦化反应深度的关键控制参数' },
      { field_code: 'h102_outlet_temp', field_name: '二号加热炉出口温度', unit: '℃', field_category: 'process', standard_field_type: 'temperature', sensitivity_level: 'high', safe_range_min: 480, safe_range_max: 510, description: '二号加热炉（H-102）出口温度' },
      { field_code: 'calcination_temp', field_name: '回转窑煅烧温度', unit: '℃', field_category: 'process', standard_field_type: 'temperature', sensitivity_level: 'critical', safe_range_min: 1250, safe_range_max: 1450, description: '回转窑（K-201）煅烧温度，直接决定成品针状焦真密度与晶粒结构' },
      { field_code: 'density_20', field_name: '原料调合罐20℃密度', unit: 'g/cm³', field_category: 'process', standard_field_type: 'density', sensitivity_level: 'medium', safe_range_min: 0.95, safe_range_max: 1.05, description: '原料调合罐（T-102）出口物料20℃密度，反映原料调合配比' },
      { field_code: 'recycle_ratio', field_name: '循环油缓冲罐循环比', unit: null, field_category: 'process', standard_field_type: null, sensitivity_level: 'medium', safe_range_min: 0, safe_range_max: 5, description: '循环油缓冲罐（T-103）回炼循环比，影响装置整体物料平衡' },
      { field_code: 'true_density', field_name: '针状焦冷却仓真密度', unit: 'g/cm³', field_category: 'process', standard_field_type: 'density', sensitivity_level: 'high', safe_range_min: 2.10, safe_range_max: 2.20, description: '针状焦冷却输送仓（T-201）下料真密度抽检值' },
      { field_code: 't101_interface_level', field_name: '澄清沉降罐油渣界位', unit: '%', field_category: 'process', standard_field_type: null, sensitivity_level: 'low', safe_range_min: 10, safe_range_max: 60, description: '澄清沉降罐（T-101）油渣界位，控制沉降脱固效果与底渣排放（界位过高催化剂细粉夹带、过低有效容积浪费）' },
      { field_code: 't101_settling_temp', field_name: '澄清沉降罐温度', unit: '℃', field_category: 'process', standard_field_type: 'temperature', sensitivity_level: 'low', safe_range_min: 80, safe_range_max: 120, description: '澄清沉降罐（T-101）操作温度，影响油浆黏度与重力沉降脱固速率' },
      { field_code: 'v101_discharge_press', field_name: '气体压缩稳定出口压力', unit: 'MPa', field_category: 'process', standard_field_type: 'pressure', sensitivity_level: 'medium', safe_range_min: 1.0, safe_range_max: 1.6, description: '气体压缩稳定单元（V-101）出口压力，为焦化富气稳定分离与轻烃回收提供压力条件' },
      { field_code: 'v101_interstage_temp', field_name: '气体压缩稳定级间温度', unit: '℃', field_category: 'process', standard_field_type: 'temperature', sensitivity_level: 'low', safe_range_min: 40, safe_range_max: 90, description: '气体压缩稳定单元（V-101）压缩级间温度，过高影响压缩效率与设备安全、过低易凝液带液' },
      // 原料检验指标
      { field_code: 'rm_fcc_slurry_density_20', field_name: 'FCC油浆20℃密度', unit: 'g/cm³', field_category: 'raw_material', standard_field_type: 'density', sensitivity_level: 'medium', safe_range_min: 0.92, safe_range_max: 1.02, description: 'FCC油浆原料20℃密度检验值（对应图谱 F-01 进料口）' },
      { field_code: 'rm_fcc_slurry_sulfur', field_name: 'FCC油浆硫含量', unit: '%', field_category: 'raw_material', standard_field_type: 'concentration', sensitivity_level: 'high', safe_range_min: 0, safe_range_max: 3, description: 'FCC油浆原料硫含量检验值，影响产品硫分及环保排放' },
      { field_code: 'rm_fcc_slurry_ccr', field_name: 'FCC油浆残炭值', unit: '%', field_category: 'raw_material', standard_field_type: 'concentration', sensitivity_level: 'medium', safe_range_min: 0, safe_range_max: 15, description: 'FCC油浆原料康氏残炭值检验值，关联生焦产率' },
      { field_code: 'rm_fcc_slurry_ash', field_name: 'FCC油浆灰分', unit: '%', field_category: 'raw_material', standard_field_type: 'concentration', sensitivity_level: 'low', safe_range_min: 0, safe_range_max: 0.5, description: 'FCC油浆原料灰分检验值，反映催化剂细粉残留水平' },
      { field_code: 'rm_fuel_gas_heat_value', field_name: '燃料气低位发热值', unit: 'MJ/Nm³', field_category: 'raw_material', standard_field_type: null, sensitivity_level: 'medium', safe_range_min: 30, safe_range_max: 50, description: '加热炉燃料气低位发热值检验值（对应图谱 F-02 燃料气接入口）' },
      { field_code: 'rm_fuel_gas_h2s', field_name: '燃料气硫化氢含量', unit: 'mg/Nm³', field_category: 'raw_material', standard_field_type: 'concentration', sensitivity_level: 'medium', safe_range_min: 0, safe_range_max: 200, description: '加热炉燃料气硫化氢含量检验值，环保排放监控指标' },
      // 产品/中间产物质量指标
      { field_code: 'prod_needle_coke_true_density', field_name: '煅烧针状焦真密度', unit: 'g/cm³', field_category: 'product', standard_field_type: 'density', sensitivity_level: 'high', safe_range_min: 2.12, safe_range_max: 2.18, description: '成品煅烧针状焦（对应图谱 S-01 出口）真密度，核心出厂质量指标' },
      { field_code: 'prod_needle_coke_crystallite_size', field_name: '煅烧针状焦晶粒尺寸Lc', unit: 'nm', field_category: 'product', standard_field_type: null, sensitivity_level: 'high', safe_range_min: 25, safe_range_max: 50, description: '成品煅烧针状焦晶粒尺寸 Lc，决定石墨化性能（规格窗 [25,50]nm 为初始种子，待专家审核校准）' },
      { field_code: 'prod_needle_coke_cte', field_name: '煅烧针状焦热膨胀系数', unit: '10⁻⁶/℃', field_category: 'product', standard_field_type: null, sensitivity_level: 'critical', safe_range_min: 0, safe_range_max: 2.5, description: '成品煅烧针状焦热膨胀系数 CTE，石墨电极关键性能指标（高度商业敏感；规格窗 [0,2.5]×10⁻⁶/℃ 为初始种子，待专家审核校准）' },
      { field_code: 'prod_needle_coke_sulfur', field_name: '煅烧针状焦硫含量', unit: '%', field_category: 'product', standard_field_type: 'concentration', sensitivity_level: 'medium', safe_range_min: 0, safe_range_max: 1, description: '成品煅烧针状焦硫含量' },
      { field_code: 'prod_light_hc_density_20', field_name: '焦化轻烃密度（20℃）', unit: 'g/cm³', field_category: 'product', standard_field_type: 'density', sensitivity_level: 'medium', safe_range_min: 0.70, safe_range_max: 0.85, description: '焦化轻烃产品（对应图谱 S-02 出口）20℃密度' },
      { field_code: 'prod_light_hc_distillation', field_name: '焦化轻烃馏程范围', unit: '℃', field_category: 'product', standard_field_type: null, sensitivity_level: 'medium', safe_range_min: null, safe_range_max: null, description: '焦化轻烃产品馏程范围（初馏点—终馏点）' },
      { field_code: 'prod_circ_oil_density_20', field_name: '焦化循环油密度（20℃）', unit: 'g/cm³', field_category: 'intermediate', standard_field_type: 'density', sensitivity_level: 'medium', safe_range_min: 0.90, safe_range_max: 1.05, description: '焦化循环油（蜡油）中间产物（对应图谱 SP-01 采样点）20℃密度' },
      { field_code: 'prod_circ_oil_ccr', field_name: '焦化循环油残炭值', unit: '%', field_category: 'intermediate', standard_field_type: 'concentration', sensitivity_level: 'medium', safe_range_min: 0, safe_range_max: 10, description: '焦化循环油（蜡油）残炭值' },
      { field_code: 'prod_green_coke_volatile', field_name: '生针状焦挥发分', unit: '%', field_category: 'intermediate', standard_field_type: 'concentration', sensitivity_level: 'medium', safe_range_min: 5, safe_range_max: 14, description: '生针状焦中间产物（对应图谱 SP-02 采样点）挥发分' },
      { field_code: 'prod_green_coke_moisture', field_name: '生针状焦水分', unit: '%', field_category: 'intermediate', standard_field_type: 'moisture_content', sensitivity_level: 'low', safe_range_min: 0, safe_range_max: 8, description: '生针状焦中间产物水分含量' },
    ],
    field_classification: [
      // A 类·可逆脱敏：工艺操作参数
      { field_code: 'c101_top_temp', field_category: 'process', classification: 'A', notes: '焦化分馏塔塔顶温度——专家据此调节切割精度，需可逆还原' },
      { field_code: 'dc101_top_pressure', field_category: 'process', classification: 'A', notes: '一号焦炭塔塔顶压力——操作调节参数，需可逆还原' },
      { field_code: 'dc102_top_pressure', field_category: 'process', classification: 'A', notes: '二号焦炭塔塔顶压力——操作调节参数，需可逆还原' },
      { field_code: 'dc103_top_pressure', field_category: 'process', classification: 'A', notes: '三号焦炭塔塔顶压力——操作调节参数，需可逆还原' },
      { field_code: 'h101_outlet_temp', field_category: 'process', classification: 'A', notes: '一号加热炉出口温度——焦化反应深度关键调节参数，需可逆还原' },
      { field_code: 'h102_outlet_temp', field_category: 'process', classification: 'A', notes: '二号加热炉出口温度——焦化反应深度关键调节参数，需可逆还原' },
      { field_code: 'calcination_temp', field_category: 'process', classification: 'A', notes: '回转窑煅烧温度——核心工艺调节参数，需可逆还原' },
      { field_code: 'density_20', field_category: 'process', classification: 'A', notes: '原料调合罐20℃密度——调合配比反馈参数，需可逆还原' },
      { field_code: 'recycle_ratio', field_category: 'process', classification: 'A', notes: '循环油缓冲罐循环比——物料平衡调节参数，需可逆还原' },
      { field_code: 'true_density', field_category: 'process', classification: 'A', notes: '针状焦冷却仓真密度（在线抽检）——质量调控反馈，需可逆还原' },
      { field_code: 't101_interface_level', field_category: 'process', classification: 'A', notes: '澄清沉降罐油渣界位——沉降脱固调节参数，需可逆还原' },
      { field_code: 't101_settling_temp', field_category: 'process', classification: 'A', notes: '澄清沉降罐温度——沉降工况调节参数，需可逆还原' },
      { field_code: 'v101_discharge_press', field_category: 'process', classification: 'A', notes: '气体压缩稳定出口压力——压缩稳定操作调节参数，需可逆还原' },
      { field_code: 'v101_interstage_temp', field_category: 'process', classification: 'A', notes: '气体压缩稳定级间温度——压缩工况调节参数，需可逆还原' },
      // B 类·不可逆脱敏：原料检验 + 常规产品/中间产物质量
      { field_code: 'rm_fcc_slurry_density_20', field_category: 'raw_material', classification: 'B', notes: 'FCC油浆20℃密度——可脱敏外发，仅保留代号' },
      { field_code: 'rm_fcc_slurry_sulfur', field_category: 'raw_material', classification: 'B', notes: 'FCC油浆硫含量——可脱敏外发，仅保留代号' },
      { field_code: 'rm_fcc_slurry_ccr', field_category: 'raw_material', classification: 'B', notes: 'FCC油浆残炭值——可脱敏外发，仅保留代号' },
      { field_code: 'rm_fcc_slurry_ash', field_category: 'raw_material', classification: 'B', notes: 'FCC油浆灰分——可脱敏外发，仅保留代号' },
      { field_code: 'rm_fuel_gas_heat_value', field_category: 'raw_material', classification: 'B', notes: '燃料气低位发热值——可脱敏外发，仅保留代号' },
      { field_code: 'rm_fuel_gas_h2s', field_category: 'raw_material', classification: 'B', notes: '燃料气硫化氢含量——可脱敏外发，仅保留代号' },
      { field_code: 'prod_needle_coke_sulfur', field_category: 'product', classification: 'B', notes: '煅烧针状焦硫含量——常规质量指标，可脱敏外发' },
      { field_code: 'prod_light_hc_density_20', field_category: 'product', classification: 'B', notes: '焦化轻烃密度（20℃）——常规质量指标，可脱敏外发' },
      { field_code: 'prod_light_hc_distillation', field_category: 'product', classification: 'B', notes: '焦化轻烃馏程范围——常规质量指标，可脱敏外发' },
      { field_code: 'prod_circ_oil_density_20', field_category: 'intermediate', classification: 'B', notes: '焦化循环油密度（20℃）——中间产物指标，可脱敏外发' },
      { field_code: 'prod_circ_oil_ccr', field_category: 'intermediate', classification: 'B', notes: '焦化循环油残炭值——中间产物指标，可脱敏外发' },
      { field_code: 'prod_green_coke_volatile', field_category: 'intermediate', classification: 'B', notes: '生针状焦挥发分——中间产物指标，可脱敏外发' },
      { field_code: 'prod_green_coke_moisture', field_category: 'intermediate', classification: 'B', notes: '生针状焦水分——中间产物指标，可脱敏外发' },
      // C 类·强制屏蔽：核心商业机密产品规格
      { field_code: 'prod_needle_coke_true_density', field_category: 'product', classification: 'C', notes: '煅烧针状焦真密度——核心出厂质量机密，绝不外发给外部大模型' },
      { field_code: 'prod_needle_coke_crystallite_size', field_category: 'product', classification: 'C', notes: '煅烧针状焦晶粒尺寸 Lc——决定石墨化性能的机密规格，绝不外发' },
      { field_code: 'prod_needle_coke_cte', field_category: 'product', classification: 'C', notes: '煅烧针状焦热膨胀系数 CTE——石墨电极关键性能机密，绝不外发' },
    ],
    industrial_limits: [
      { param_code: 'c101_top_temp', param_name: '焦化分馏塔塔顶温度', min_value: 0, max_value: 280, unit: '℃' },
      { param_code: 'dc101_top_pressure', param_name: '一号焦炭塔塔顶压力', min_value: 0, max_value: 1.6, unit: 'MPa' },
      { param_code: 'dc102_top_pressure', param_name: '二号焦炭塔塔顶压力', min_value: 0, max_value: 1.6, unit: 'MPa' },
      { param_code: 'dc103_top_pressure', param_name: '三号焦炭塔塔顶压力', min_value: 0, max_value: 1.6, unit: 'MPa' },
      { param_code: 'h101_outlet_temp', param_name: '一号加热炉出口温度', min_value: 200, max_value: 540, unit: '℃' },
      { param_code: 'h102_outlet_temp', param_name: '二号加热炉出口温度', min_value: 200, max_value: 540, unit: '℃' },
      { param_code: 'calcination_temp', param_name: '回转窑煅烧温度', min_value: 600, max_value: 1500, unit: '℃' },
      { param_code: 'density_20', param_name: '原料调合罐20℃密度', min_value: 0.80, max_value: 1.20, unit: 'g/cm³' },
      { param_code: 'recycle_ratio', param_name: '循环油缓冲罐循环比', min_value: 0, max_value: 8, unit: '' },
      { param_code: 'true_density', param_name: '针状焦冷却仓真密度', min_value: 1.90, max_value: 2.30, unit: 'g/cm³' },
      { param_code: 't101_interface_level', param_name: '澄清沉降罐油渣界位', min_value: 0, max_value: 100, unit: '%' },
      { param_code: 't101_settling_temp', param_name: '澄清沉降罐温度', min_value: 40, max_value: 160, unit: '℃' },
      { param_code: 'v101_discharge_press', param_name: '气体压缩稳定出口压力', min_value: 0, max_value: 2.5, unit: 'MPa' },
      { param_code: 'v101_interstage_temp', param_name: '气体压缩稳定级间温度', min_value: 0, max_value: 150, unit: '℃' },
    ],
    equipment_classes: [
      { class_code: 'furnace', class_name: '加热炉', icon: '🔥', sort_order: 10,
        attr_template: [
          { key: 'heat_duty_mw', label: '设计热负荷', unit: 'MW', type: 'number', required: true },
          { key: 'tube_pass_count', label: '炉管组数', unit: '组', type: 'number', required: true },
          { key: 'outlet_temp_design', label: '设计出口温度', unit: '°C', type: 'number', required: true },
          { key: 'inlet_pressure', label: '进口压力', unit: 'MPa', type: 'number', required: false },
        ],
        ports: ['feed', 'outlet', 'flue_gas'] },
      { class_code: 'coke_drum', class_name: '焦炭塔', icon: '🏭', sort_order: 20,
        attr_template: [
          { key: 'volume_m3', label: '容积', unit: 'm³', type: 'number', required: true },
          { key: 'coking_cycle_h', label: '设计生焦周期', unit: 'h', type: 'number', required: true },
          { key: 'max_level_pct', label: '最大料位', unit: '%', type: 'number', required: true },
          { key: 'design_pressure', label: '设计压力', unit: 'MPa', type: 'number', required: true },
        ],
        ports: ['feed', 'overhead', 'coke_out', 'steam_in'] },
      { class_code: 'fractionator', class_name: '分馏塔', icon: '🗼', sort_order: 30,
        attr_template: [
          { key: 'tray_count', label: '理论板数', unit: '块', type: 'number', required: false },
          { key: 'packing_height_m', label: '填料高度', unit: 'm', type: 'number', required: false },
          { key: 'side_draw_count', label: '侧线数', unit: '个', type: 'number', required: true },
          { key: 'diameter_m', label: '塔径', unit: 'm', type: 'number', required: true },
        ],
        ports: ['feed', 'top_vapor', 'side_draw_1', 'side_draw_2', 'side_draw_3', 'bottoms', 'reflux'] },
      { class_code: 'heat_exchanger', class_name: '换热器', icon: '🌡️', sort_order: 40,
        attr_template: [
          { key: 'heat_area_m2', label: '换热面积', unit: 'm²', type: 'number', required: true },
          { key: 'heat_duty_kw', label: '设计热负荷', unit: 'kW', type: 'number', required: true },
        ],
        ports: ['hot_inlet', 'hot_outlet', 'cold_inlet', 'cold_outlet'] },
      { class_code: 'pump', class_name: '泵', icon: '⚙️', sort_order: 50,
        attr_template: [
          { key: 'flow_m3h', label: '设计流量', unit: 'm³/h', type: 'number', required: true },
          { key: 'head_m', label: '扬程', unit: 'm', type: 'number', required: true },
        ],
        ports: ['inlet', 'outlet'] },
      { class_code: 'drum_vessel', class_name: '罐/缓冲罐', icon: '🛢️', sort_order: 60,
        attr_template: [
          { key: 'volume_m3', label: '容积', unit: 'm³', type: 'number', required: true },
          { key: 'retention_time_min', label: '滞留时间设计值', unit: 'min', type: 'number', required: true },
        ],
        ports: ['inlet', 'outlet', 'vent'] },
      { class_code: 'calciner', class_name: '煅烧炉', icon: '🔆', sort_order: 70,
        attr_template: [
          { key: 'design_temp_c', label: '设计温度', unit: '°C', type: 'number', required: true },
          { key: 'rotation_rpm', label: '转速', unit: 'rpm', type: 'number', required: true },
          { key: 'length_m', label: '长度', unit: 'm', type: 'number', required: true },
        ],
        ports: ['feed', 'product_out', 'flue_gas'] },
      { class_code: 'other', class_name: '其他设备', icon: '⬜', sort_order: 99,
        attr_template: [],
        ports: ['inlet', 'outlet'] },
    ],
    constraint_rules: [
      ['RULE-SAFETY-CALC-TEMP', '回转窑煅烧温度安全边界', 'safety_boundary', 'metric', 'calcination_temp', 'calcination_temp < 1250 OR calcination_temp > 1450', 1250, 1450, 'high', 'block', '回转窑（K-201）煅烧温度直接决定成品针状焦真密度与晶粒结构，越限将导致批次报废甚至设备安全风险，命中后阻断分析流程并要求人工确认'],
      ['RULE-SAFETY-DC101-PRESSURE', '一号焦炭塔塔顶压力安全边界', 'safety_boundary', 'metric', 'dc101_top_pressure', 'dc101_top_pressure < 0 OR dc101_top_pressure > 1', 0, 1, 'high', 'block', '一号焦炭塔（DC-101）塔顶操作压力关联生焦质量与操作安全裕度，超出设计安全边界须立即阻断并人工复核'],
      ['RULE-LIMIT-H101-OUTLET-TEMP', '一号加热炉出口温度限值', 'parameter_limit', 'metric', 'h101_outlet_temp', 'h101_outlet_temp < 480 OR h101_outlet_temp > 510', 480, 510, 'high', 'warn', '一号加热炉（H-101）出口温度是焦化反应深度的关键控制参数，超出工艺限值将影响转化率与产品分布'],
      ['RULE-LIMIT-H102-OUTLET-TEMP', '二号加热炉出口温度限值', 'parameter_limit', 'metric', 'h102_outlet_temp', 'h102_outlet_temp < 480 OR h102_outlet_temp > 510', 480, 510, 'high', 'warn', '二号加热炉（H-102）出口温度限值，与一号炉联动控制焦化反应深度'],
      ['RULE-LIMIT-C101-TOP-TEMP', '焦化分馏塔塔顶温度限值', 'parameter_limit', 'metric', 'c101_top_temp', 'c101_top_temp < 80 OR c101_top_temp > 200', 80, 200, 'medium', 'warn', '焦化分馏塔（C-101）塔顶操作温度影响轻重组分切割精度，越限将导致馏分质量波动'],
      ['RULE-LIMIT-T201-TRUE-DENSITY', '针状焦冷却仓真密度限值', 'parameter_limit', 'metric', 'true_density', 'true_density < 2.10 OR true_density > 2.20', 2.10, 2.20, 'high', 'warn', '针状焦冷却输送仓（T-201）下料真密度抽检值是出厂质量的核心前置指标，超限提示需复检'],
      ['RULE-LOAD-COKE-HEAT', '原料加热工段负荷约束', 'equipment_load', 'stage', 'COKE-HEAT', '加热炉总进料负荷不超过设计额定值的 110%', null, 110, 'medium', 'warn', '原料加热工段（COKE-HEAT）两台加热炉并行运行，总负荷超额定值将导致出口温度难以稳定控制'],
      ['RULE-LOAD-CALC-KILN', '高温煅烧工段负荷约束', 'equipment_load', 'stage', 'CALC-KILN', '回转窑投料量不超过设计能力的 105%', null, 105, 'medium', 'warn', '高温煅烧工段（CALC-KILN）投料超载将导致窑内停留时间不足、煅烧不充分'],
      ['RULE-ENERGY-FUELGAS-COKE', '延迟焦化区燃料气消耗约束', 'energy_constraint', 'area', 'COKE', '燃料气消耗量不超过装置能耗定额上限', null, null, 'medium', 'notify', '延迟焦化区（COKE）加热炉为主要燃料气消耗单元，超定额消耗提示能源管理人员关注'],
      ['RULE-EMISSION-FUELGAS-H2S', '燃料气硫化氢含量排放约束', 'emission_constraint', 'metric', 'rm_fuel_gas_h2s', 'rm_fuel_gas_h2s > 200', null, 200, 'high', 'warn', '加热炉燃料气中硫化氢含量是环保排放监控指标，超标将导致烟气污染物超标排放风险'],
      ['RULE-RAWMAT-FCC-SULFUR', 'FCC油浆硫含量约束', 'raw_material_constraint', 'metric', 'rm_fcc_slurry_sulfur', 'rm_fcc_slurry_sulfur > 3', null, 3, 'medium', 'notify', 'FCC油浆原料硫含量过高将直接传导至成品针状焦硫分及装置环保排放，需关注采购批次质量'],
      ['RULE-RAWMAT-FCC-CCR', 'FCC油浆残炭值约束', 'raw_material_constraint', 'metric', 'rm_fcc_slurry_ccr', 'rm_fcc_slurry_ccr < 0 OR rm_fcc_slurry_ccr > 15', 0, 15, 'low', 'notify', 'FCC油浆康氏残炭值关联生焦产率，超出常规波动范围时建议结合调合策略复核配比'],
      ['RULE-FORBIDDEN-CALC-TEMP-STEP', '煅烧温度禁止单次大幅调整', 'forbidden_adjustment', 'unit', 'K-201', '禁止在无安全确认流程的情况下，单次调整回转窑煅烧温度设定值超过 20℃', -20, 20, 'high', 'block', '煅烧温度大幅阶跃调整易引发窑内热应力骤变及产品批次质量剧烈波动，任何超过 ±20℃ 的单次调整须先走安全确认流程'],
      ['RULE-SAFETY-DC102-PRESSURE', '二号焦炭塔塔顶压力安全边界', 'safety_boundary', 'metric', 'dc102_top_pressure', 'dc102_top_pressure < 0 OR dc102_top_pressure > 1', 0, 1, 'high', 'block', '二号焦炭塔（DC-102）塔顶操作压力关联生焦质量与操作安全裕度，与 DC-101 同构并行运行，超出设计安全边界须立即阻断并人工复核'],
      ['RULE-SAFETY-DC103-PRESSURE', '三号焦炭塔塔顶压力安全边界', 'safety_boundary', 'metric', 'dc103_top_pressure', 'dc103_top_pressure < 0 OR dc103_top_pressure > 1', 0, 1, 'high', 'block', '三号焦炭塔（DC-103）塔顶操作压力关联生焦质量与操作安全裕度，与 DC-101 同构并行运行，超出设计安全边界须立即阻断并人工复核'],
      ['RULE-LIMIT-DENSITY-20', '原料调合罐20℃密度限值', 'parameter_limit', 'metric', 'density_20', 'density_20 < 0.95 OR density_20 > 1.05', 0.95, 1.05, 'medium', 'warn', '原料调合罐（T-102）出口物料20℃密度反映原料调合配比，偏离工艺窗口提示调合策略需复核，将传导至焦化反应深度与生焦质量'],
      ['RULE-LIMIT-RECYCLE-RATIO', '循环油缓冲罐循环比限值', 'parameter_limit', 'metric', 'recycle_ratio', 'recycle_ratio < 0 OR recycle_ratio > 5', 0, 5, 'medium', 'warn', '循环油缓冲罐（T-103）回炼循环比影响装置整体物料平衡与焦化深度，超出常规操作区间提示复核回炼策略'],
      ['RULE-RAWMAT-FCC-ASH', 'FCC油浆灰分约束', 'raw_material_constraint', 'metric', 'rm_fcc_slurry_ash', 'rm_fcc_slurry_ash > 0.5', null, 0.5, 'medium', 'notify', 'FCC油浆灰分反映催化剂细粉残留水平，超标将直接传导至成品针状焦灰分指标，需关注沉降脱固效果与采购批次质量'],
      ['RULE-LIMIT-GREEN-COKE-VOLATILE', '生针状焦挥发分限值', 'parameter_limit', 'metric', 'prod_green_coke_volatile', 'prod_green_coke_volatile < 5 OR prod_green_coke_volatile > 14', 5, 14, 'medium', 'warn', '生针状焦（焦炭塔产出）挥发分是煅烧前的关键中间质量指标，过高将加剧煅烧失重与窑内热负荷波动，过低提示焦化反应过深'],
      ['RULE-LIMIT-NEEDLE-COKE-SULFUR', '煅烧针状焦硫含量限值', 'parameter_limit', 'metric', 'prod_needle_coke_sulfur', 'prod_needle_coke_sulfur > 1', null, 1, 'medium', 'warn', '成品煅烧针状焦硫含量超过1%将影响石墨电极性能并提升下游石墨化产气风险，超限提示复检并回溯原料硫分'],
      ['RULE-LIMIT-T101-INTERFACE', '澄清沉降罐油渣界位限值', 'parameter_limit', 'metric', 't101_interface_level', 't101_interface_level < 10 OR t101_interface_level > 60', 10, 60, 'low', 'notify', '澄清沉降罐（T-101）油渣界位过高催化剂细粉夹带进调合罐（传导至成品灰分）、过低有效沉降容积浪费，偏离窗口提示复核排渣'],
      ['RULE-LIMIT-T101-SETTLE-TEMP', '澄清沉降罐温度限值', 'parameter_limit', 'metric', 't101_settling_temp', 't101_settling_temp < 80 OR t101_settling_temp > 120', 80, 120, 'low', 'notify', '澄清沉降罐（T-101）温度影响油浆黏度与重力沉降脱固速率，偏离窗口将降低脱固效果，提示复核保温/加热'],
      ['RULE-SAFETY-V101-DISCHARGE', '气体压缩稳定出口压力安全边界', 'safety_boundary', 'metric', 'v101_discharge_press', 'v101_discharge_press < 1.0 OR v101_discharge_press > 1.6', 1.0, 1.6, 'high', 'block', '气体压缩稳定单元（V-101）出口压力为焦化富气稳定分离提供压力条件并关联压缩机/容器承压安全，越出设计安全边界须阻断并人工复核'],
      ['RULE-LIMIT-V101-INTERSTAGE', '气体压缩稳定级间温度限值', 'parameter_limit', 'metric', 'v101_interstage_temp', 'v101_interstage_temp < 40 OR v101_interstage_temp > 90', 40, 90, 'medium', 'warn', '气体压缩稳定单元（V-101）压缩级间温度过高降低压缩效率并威胁设备安全、过低易凝液带液，偏离窗口提示复核级间冷却'],
    ].map((r) => ({
      rule_code: r[0] as string, rule_name: r[1] as string, rule_type: r[2] as string,
      target_scope_type: r[3] as string, target_scope_code: r[4] as string, trigger_expression: r[5] as string,
      lower_bound: r[6] as number | null, upper_bound: r[7] as number | null,
      priority_level: r[8] as string, hit_action: r[9] as string, rule_description: r[10] as string,
      // V6.8 H18：禁调规则的结构化绑定（与 resources/industry-packs/needle-coke-demo.cgpack 同步；改一处必须改另一处）。
      ...(r[0] === 'RULE-FORBIDDEN-CALC-TEMP-STEP'
        ? { binding_form: 'forbidden' as const, binding: { form: 'forbidden', fields: ['calcination_temp'], max_change: 20, direction: 'both' } }
        : {}),
    })),
    // D2：表达式约束示例（跨字段关系 AST，enabled=0——只做样板，不参与真实拦截）。
    // 与 src/main/db-seeds-demo.ts 的 seedExpressionRuleDemos 使用完全相同的 4 条定义
    // （name/expr_json 逐字一致）：首次安装时本段经 importBuiltinNeedleCokePack 先落库，
    // seedNeedleCokeOperationalDemo 随后调用 seedExpressionRuleDemos 时按 name 幂等跳过，
    // 不会产生重复行；两处任一以后修改内容都必须同步改另一处，否则示例会不一致。
    expression_rules: [
      {
        name: '演示·一号加热炉出口温度应高于分馏塔顶温度', process_code: 'needle_coke', severity: 'hard', enabled: 0,
        expr_json: { t: 'bin', op: '>', l: { t: 'field', code: 'h101_outlet_temp' }, r: { t: 'field', code: 'c101_top_temp' } },
      },
      {
        name: '演示·二号加热炉出口温度应高于分馏塔顶温度', process_code: 'needle_coke', severity: 'soft', enabled: 0,
        expr_json: { t: 'bin', op: '>', l: { t: 'field', code: 'h102_outlet_temp' }, r: { t: 'field', code: 'c101_top_temp' } },
      },
      {
        name: '演示·压缩机出口压力须比一号焦炭塔顶压力高至少 0.3 MPa', process_code: 'needle_coke', severity: 'hard', enabled: 0,
        expr_json: {
          t: 'bin', op: '>=',
          l: { t: 'field', code: 'v101_discharge_press' },
          r: { t: 'bin', op: '+', l: { t: 'field', code: 'dc101_top_pressure' }, r: { t: 'const', v: 0.3 } },
        },
      },
      {
        name: '演示·任一焦炭塔顶压力超过 0.9 MPa 需联锁复核', process_code: 'needle_coke', severity: 'hard', enabled: 0,
        expr_json: {
          t: 'bin', op: 'or',
          l: {
            t: 'bin', op: 'or',
            l: { t: 'bin', op: '>', l: { t: 'field', code: 'dc101_top_pressure' }, r: { t: 'const', v: 0.9 } },
            r: { t: 'bin', op: '>', l: { t: 'field', code: 'dc102_top_pressure' }, r: { t: 'const', v: 0.9 } },
          },
          r: { t: 'bin', op: '>', l: { t: 'field', code: 'dc103_top_pressure' }, r: { t: 'const', v: 0.9 } },
        },
      },
    ] as PackExpressionRule[],
    // 注：针状焦工艺拓扑图谱（nc-* 节点/边 + 测点绑定）由 database.ts:seedDemoGraphTopology(#10)
    // 统一播种，是其单一来源，本 pack 不再重复定义 graph_nodes/edges/node_metrics（避免双源覆盖）。
    cycle_types: [
      { code: 'coking', label: '生焦', applies_to_class: null, sort_order: 1 },
      { code: 'decoking', label: '除焦/烧焦', applies_to_class: null, sort_order: 2 },
      { code: 'steam_strip', label: '汽提', applies_to_class: null, sort_order: 3 },
      { code: 'cooldown', label: '冷却', applies_to_class: null, sort_order: 4 },
      { code: 'maintenance', label: '检修', applies_to_class: null, sort_order: 5 },
      { code: 'campaign', label: '运行周期', applies_to_class: null, sort_order: 6 },
    ],
    // 单位枚举（前向兼容；前端 app.js UNIT_OPTIONS 暂未迁移读取此处）
    unit_enums: [
      { group: '温度', units: ['℃', 'K', '°F'] },
      { group: '压力', units: ['MPa', 'kPa', 'Pa', 'bar', 'atm', 'mmHg'] },
      { group: '流量', units: ['t/h', 'kg/h', 'kg/s', 'm³/h', 'L/min', 'Nm³/h'] },
      { group: '质量/比例', units: ['%', 'ppm', 'ppb', 'wt%', 'mol%'] },
      { group: '质量/重量', units: ['kg', 't', 'g', 'mg'] },
      { group: '密度', units: ['kg/m³', 'g/cm³', 'g/mL'] },
      { group: '长度/尺寸', units: ['m', 'cm', 'mm', 'μm', 'nm'] },
      { group: '时间', units: ['h', 'min', 's', 'd'] },
      { group: '黏度/其他', units: ['mPa·s', 'cP', 'pH', 'S/m', 'kJ/kg', 'kW', 'rpm'] },
    ],
    baseline_formulas: [],   // P6-5 灰箱基线公式注册表（尚未实现，前向占位）
    lag_defaults: [],        // P0-D3 时滞默认值（尚未实现，前向占位）
    prompt_domain_block:
      '【行业领域背景】本装置为针状焦延迟焦化生产线（FCC油浆 → 沉降调合 → 加热焦化 → 分馏稳定 → 煅烧成型）。' +
      '核心质量目标是成品针状焦的真密度、晶粒尺寸(Lc)与热膨胀系数(CTE)。关键操作参数包括加热炉出口温度、' +
      '焦炭塔塔顶压力、回转窑煅烧温度、循环比等。请结合延迟焦化与煅烧工艺机理给出分析与建议。',
  },
};

/**
 * 首次安装时把内置针状焦行业包导入数据库（复刻原 seed「仅空表插入」语义）。
 * - onlyIfEmpty=true：各表非空则整段跳过 → 已播种库 / 用户删过的库不会"复活"行。
 * - 由 createAllTables 在全部建表完成后调用，幂等可重入。
 */
export function importBuiltinNeedleCokePack(db: Database.Database): ImportResult {
  return importPack(db, BUILTIN_NEEDLE_COKE_PACK, {
    strategy: 'skip',
    onlyIfEmpty: true,
    packId: BUILTIN_PACK_ID,
    markBuiltin: true,
    mappingSource: 'verified-bundled', // bundled constant in source, never a user-supplied manifest
  });
}
