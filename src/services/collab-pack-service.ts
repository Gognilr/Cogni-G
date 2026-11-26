import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { getDatabase } from '../main/database';
import { protectedSettingsSecretService } from './protected-settings-secret-service';
import { bindingFields, canonicalBindingJson, parseBinding, type RuleBinding } from './constraint-rule-binding';

// ── V5.0 V5-9 · 离线协作包（.cgxpack）─────────────────────────────────────────
// 内网物理隔离的多台单机之间，用带完整性(sha256)与真实性(可选口令 HMAC)校验的
// 协作包交换知识资产：图谱 / 规则 / 案例复盘 / 黄金批次 / 字段字典。
//
// 安全纪律（铁律级）：
//  1. 绝不入包：价格/成本（C 级）、许可证、用户表、审计日志、desens_uuid_map。
//     ——本服务只 SELECT 五段白名单表；导出前再过 field_classification
//     external_send_allowed=0（且 enabled=1）黑名单，剔除 dictionary 段敏感行、
//     graph 段涉敏绑定与涉敏 linked 字段引用。
//  2. 铁律 #8：field_code 全局唯一。dictionary 冲突默认跳过、仅允许用户逐条勾选
//     覆盖，绝不自动改码（pc__ 命名空间化只属于 upsertField 交互路径）；graph 段
//     测点绑定撞已绑定字段 → 阻断式报错（整个导入事务回滚，零残留）。
//  3. commitImport 全程单事务：任一段中途抛错 → 整体回滚零残留。
//  4. 口令不落盘不入包：HMAC-SHA256(sha256, 口令) 只存散列结果。

export type CgxKind = 'graph' | 'rules' | 'cases' | 'golden' | 'dictionary';
export const CGX_KINDS: CgxKind[] = ['graph', 'rules', 'cases', 'golden', 'dictionary'];

const CGX_MAX_FILE_BYTES = 100 * 1024 * 1024; // 100MB 上限（导入外来文件=攻击面）

export interface CgxManifest {
  kind: 'cgxpack';
  version: '1.0';
  pack_uuid: string;
  machine_label: string;
  created_at: string;
  content_kinds: CgxKind[];
  process_code?: string | null;
  machine_public_key_fingerprint?: string;
}

const DICT_EXTENSION_KEYS = [
  'variable_type', 'variable_role', 'is_manipulable', 'can_ml_input', 'can_econ_input',
  'normal_range_min', 'normal_range_max', 'max_step_change', 'is_steady_required',
  'quantity_kind', 'canonical_unit', 'value_semantics', 'instrument_role', 'decision_role',
  'medium', 'phase', 'basis_mass_or_molar', 'basis_dry_or_wet', 'basis_actual_or_standard',
  'basis_ref_temperature_c', 'basis_ref_pressure_kpa', 'sampling_period_s',
  'expected_lag_min_s', 'expected_lag_max_s', 'control_relation',
  'instrument_range_min', 'instrument_range_max', 'repeatability_r', 'repeatability_note',
] as const;

export interface CgxDictRow extends Partial<Record<typeof DICT_EXTENSION_KEYS[number], string | number | null>> {
  field_code: string; field_name: string; unit: string | null; data_type: string;
  field_category: string | null; standard_field_type: string | null;
  sensitivity_level: string; masking_required: number;
  safe_range_min: number | null; safe_range_max: number | null;
  constraint_type: string; description: string | null;
  is_steady_key: number; precision_abs: number | null; test_method: string | null;
  aliases_json: string | null; monotonic_json: string | null;
  lag_minutes: number; process_code: string | null;
}

export interface CgxRuleRow {
  rule_code: string; rule_name: string; rule_type: string;
  target_scope_type: string; target_scope_code: string; trigger_expression: string;
  lower_bound: number | null; upper_bound: number | null;
  priority_level: string; hit_action: string; rule_description: string | null;
  enabled: number;
  binding_form?: string | null;
  binding_json?: string | null;
}

export interface CgxCaseRow {
  case_code: string; case_name: string; case_type: string; golden_flag: number;
  result_summary: string; deviation_summary: string | null; review_summary: string | null;
  task_code: string | null;
}

export interface CgxGoldenRow { task_code: string; label: string | null; }

export interface CgxGraphNode {
  node_id: string; node_type: string; display_name: string; node_code: string | null;
  parent_area_code: string | null; parent_stage_code: string | null;
  x: number; y: number; z: number;
  physical_constraints_json: string | null; unit: string | null;
  linked_field_code: string | null; equipment_class: string | null; class_attrs_json: string | null;
}
export interface CgxGraphEdge {
  edge_id: string; from_node: string; to_node: string; edge_type: string;
  flow_quantity: number | null; flow_unit: string | null; design_params_json: string | null;
  medium: string | null; design_pressure: number | null; design_temperature: number | null;
  is_feedback_loop: number; from_port: string | null; to_port: string | null;
  linked_flow_field_code: string | null;
}
export interface CgxGraphMetric { node_id: string; field_code: string; sort_order: number; is_external_send: number; }
interface CgxArea { area_code: string; area_name: string; area_segment: number; sort_order: number }
interface CgxStage { stage_code: string; stage_name: string; area_code: string | null; sort_order: number }
export interface CgxGraphSection {
  process_code: string;
  process_name: string;
  nodes: CgxGraphNode[];
  edges: CgxGraphEdge[];
  metrics: CgxGraphMetric[];
  area_defs?: CgxArea[];
  stage_defs?: CgxStage[];
}

export interface CgxPayload {
  graph?: CgxGraphSection;
  rules?: CgxRuleRow[];
  cases?: CgxCaseRow[];
  golden?: CgxGoldenRow[];
  dictionary?: CgxDictRow[];
}

export interface CgxFile {
  manifest: CgxManifest;
  payload: CgxPayload;
  sha256: string;
  hmac?: string;
  machine_public_key?: string;
  signature?: string;
}

export interface CollabExportOptions {
  kinds: CgxKind[];
  processCode?: string | null;
  machineLabel?: string;
  passphrase?: string;
  outPath: string;
}

export interface CollabParseResult {
  manifest: CgxManifest;
  summary: Record<string, number>;
  sha256: string;
  /** true=口令验证通过 / false=口令不匹配或包无 hmac / null=未提供口令（未验证来源） */
  hmacVerified: boolean | null;
  /** true=机器签名验证通过 / false=签名不匹配或缺公钥 / null=老包未签名 */
  signatureVerified: boolean | null;
  machineKeyFingerprint?: string | null;
}

export interface DictConflict { field_code: string; incoming_name: string; local_name: string; }
export interface RuleConflict { rule_code: string; incoming_name: string; local_name: string; }
export interface ImportPreview {
  manifest: CgxManifest;
  sha256: string;
  dictionary?: { total: number; newCount: number; dupCount: number; conflicts: DictConflict[] };
  rules?: { total: number; newCount: number; dupCount: number; conflicts: RuleConflict[] };
  graph?: {
    process_code: string; process_name: string;
    nodes: number; edges: number; metrics: number;
    processExists: boolean;
    /** 铁律 #8 预警：包内绑定的 field_code 已在本机绑定到某节点（提交时阻断） */
    boundFieldConflicts: string[];
    /** 包内绑定引用、但本机字典没有且包 dictionary 段也不含的字段（提交时跳过该绑定） */
    missingFields: string[];
  };
  cases?: { total: number; newCount: number; skipExisting: number; skipNoTask: number };
  golden?: { total: number; newCount: number; skipExisting: number; skipNoTask: number };
}

export interface ImportResolutions {
  /** dictionary 冲突逐条勾选覆盖的 field_code 清单（默认全部跳过） */
  dictionaryOverwrite?: string[];
  /** rules 冲突逐条勾选覆盖的 rule_code 清单（默认全部跳过） */
  rulesOverwrite?: string[];
  /** graph 段冲突处置：skip=整段跳过 / new_process=存为新 process（默认 skip） */
  graph?: 'skip' | 'new_process';
  /** 存为新 process 时的新工艺标识（缺省 ${code}_import_<YYYYMMDD>），撞码即阻断 */
  newProcessCode?: string;
  /** 可选口令：仅用于把 hmac 校验结果写入台账（口令不落盘） */
  passphrase?: string;
}

export interface SectionStat { inserted: number; skipped: number; overwritten: number; }
export interface CollabImportResult {
  ok: boolean;
  sections: Record<string, SectionStat>;
  graphProcessCode?: string | null;
  logId?: number;
}

export class CollabError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'CollabError';
  }
}

// ── 内部工具 ────────────────────────────────────────────────────────────────

function sha256Hex(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf-8').digest('hex');
}

function hmacHex(data: string, passphrase: string): string {
  return crypto.createHmac('sha256', passphrase).update(data, 'utf-8').digest('hex');
}

function keyFingerprint(publicKeyPem: string): string {
  return crypto.createHash('sha256').update(publicKeyPem, 'utf-8').digest('hex').slice(0, 16);
}

/** 外发黑名单：field_classification external_send_allowed=0 且 enabled=1（仅启用行生效） */
function blockedFieldCodes(db: ReturnType<typeof getDatabase>): Set<string> {
  try {
    const rows = db.prepare(
      'SELECT field_code FROM field_classification WHERE external_send_allowed = 0 AND enabled = 1'
    ).all() as Array<{ field_code: string }>;
    return new Set(rows.map(r => r.field_code));
  } catch {
    return new Set();
  }
}

function rowsEqual(a: Record<string, unknown>, b: Record<string, unknown>, keys: string[]): boolean {
  for (const k of keys) {
    const va = a[k] ?? null;
    const vb = b[k] ?? null;
    if (va !== vb) return false;
  }
  return true;
}

function ruleBinding(row: CgxRuleRow): RuleBinding | null {
  if (row.binding_form == null && row.binding_json == null) return null;
  const result = parseBinding(row.binding_form, row.binding_json);
  if (!result.ok || row.target_scope_type === 'global') {
    throw new CollabError('INVALID_RULE_BINDING', '协作包中的结构化约束内容无效');
  }
  return result.binding;
}

function ruleCompareKeys(row: CgxRuleRow): string[] {
  return row.binding_form !== undefined || row.binding_json !== undefined
    ? [...RULE_COMPARE_KEYS, 'binding_form', 'binding_json'] : RULE_COMPARE_KEYS;
}

const DICT_COMPARE_KEYS = [
  'field_name', 'unit', 'data_type', 'field_category', 'standard_field_type',
  'sensitivity_level', 'masking_required', 'safe_range_min', 'safe_range_max',
  'constraint_type', 'description', 'is_steady_key', 'precision_abs', 'test_method',
  'aliases_json', 'monotonic_json', 'lag_minutes',
];
const RULE_COMPARE_KEYS = [
  'rule_name', 'rule_type', 'target_scope_type', 'target_scope_code', 'trigger_expression',
  'lower_bound', 'upper_bound', 'priority_level', 'hit_action', 'rule_description', 'enabled',
];

// ── 服务 ────────────────────────────────────────────────────────────────────

export class CollabPackService {

  // ══ 导出 ══════════════════════════════════════════════════════════════════

  exportPack(opts: CollabExportOptions): { filePath: string; sha256: string; summary: Record<string, number>; packUuid: string } {
    const db = getDatabase();
    const kinds = (opts.kinds || []).filter((k): k is CgxKind => CGX_KINDS.includes(k as CgxKind));
    if (kinds.length === 0) throw new CollabError('INVALID_PARAM', '请至少选择一个导出段');
    if (!opts.outPath || !path.isAbsolute(opts.outPath)) throw new CollabError('INVALID_PARAM', '导出路径必须是绝对路径');
    if (path.normalize(opts.outPath).split(path.sep).includes('..')) throw new CollabError('INVALID_PARAM', '导出路径包含非法字符');

    const blocked = blockedFieldCodes(db);
    const payload: CgxPayload = {};

    if (kinds.includes('dictionary')) {
      payload.dictionary = this.collectDictionary(db, opts.processCode || null, blocked);
    }
    if (kinds.includes('graph')) {
      const pc = (opts.processCode || '').trim();
      if (!pc) throw new CollabError('INVALID_PARAM', '导出图谱段必须指定工艺');
      payload.graph = this.collectGraph(db, pc, blocked);
    }
    if (kinds.includes('rules')) {
      payload.rules = db.prepare(
        `SELECT rule_code, rule_name, rule_type, target_scope_type, target_scope_code,
                trigger_expression, lower_bound, upper_bound, priority_level, hit_action,
                rule_description, enabled, binding_form, binding_json
         FROM constraint_rules ORDER BY rule_code`
      ).all() as CgxRuleRow[];
      payload.rules = payload.rules.filter(row => {
        if (blocked.has(row.target_scope_code)) return false;
        const binding = ruleBinding(row);
        return !binding || bindingFields(binding).every(code => !blocked.has(code));
      });
    }
    if (kinds.includes('cases')) {
      payload.cases = db.prepare(
        `SELECT c.case_code, c.case_name, c.case_type, c.golden_flag,
                c.result_summary, c.deviation_summary, c.review_summary,
                t.task_code AS task_code
         FROM case_reviews c
         LEFT JOIN analysis_tasks t ON t.id = c.linked_task_id
         WHERE c.enabled = 1 AND (t.id IS NULL OR t.task_type <> 'scale_up_deduction')
         ORDER BY c.case_code`
      ).all() as CgxCaseRow[];
    }
    if (kinds.includes('golden')) {
      payload.golden = db.prepare(
        `SELECT t.task_code AS task_code, g.label
         FROM golden_batches g
         JOIN analysis_tasks t ON t.id = g.task_id
         WHERE g.is_active = 1 AND t.task_type <> 'scale_up_deduction'
         ORDER BY t.task_code`
      ).all() as CgxGoldenRow[];
    }

    const manifest: CgxManifest = {
      kind: 'cgxpack',
      version: '1.0',
      pack_uuid: crypto.randomUUID(),
      machine_label: (opts.machineLabel || '').trim() || 'unnamed',
      created_at: new Date().toISOString(),
      content_kinds: kinds,
      process_code: opts.processCode || null,
    };
    const signingKey = this.getOrCreateMachineSigningKey();
    manifest.machine_public_key_fingerprint = signingKey.fingerprint;

    const payloadText = JSON.stringify(payload);
    const sha256 = sha256Hex(payloadText);
    const signature = crypto.sign(null, Buffer.from(sha256, 'utf-8'), signingKey.privateKeyPem).toString('base64');
    const file: CgxFile = { manifest, payload, sha256, machine_public_key: signingKey.publicKeyPem, signature };
    if (opts.passphrase && opts.passphrase.length > 0) {
      file.hmac = hmacHex(sha256, opts.passphrase);
    }
    fs.writeFileSync(path.normalize(opts.outPath), JSON.stringify(file, null, 2), 'utf-8');

    const summary = this.summarize(payload);
    db.prepare(
      `INSERT INTO collab_exchange_log (direction, pack_uuid, machine_label, kinds_json, sha256, hmac_verified, result_json)
       VALUES ('export', ?, ?, ?, ?, ?, ?)`
    ).run(manifest.pack_uuid, manifest.machine_label, JSON.stringify(kinds), sha256,
      file.hmac ? 1 : null, JSON.stringify(summary));

    return { filePath: path.normalize(opts.outPath), sha256, summary, packUuid: manifest.pack_uuid };
  }

  private collectDictionary(db: ReturnType<typeof getDatabase>, processCode: string | null, blocked: Set<string>): CgxDictRow[] {
    const where = processCode ? 'WHERE process_code = ?' : '';
    const args = processCode ? [processCode] : [];
    const rows = db.prepare(
      `SELECT field_code, field_name, unit, data_type, field_category, standard_field_type,
              sensitivity_level, masking_required, safe_range_min, safe_range_max,
              constraint_type, description, is_steady_key, precision_abs, test_method,
              aliases_json, monotonic_json, lag_minutes, process_code, ${DICT_EXTENSION_KEYS.join(', ')}
       FROM field_dictionary ${where} ORDER BY field_code`
    ).all(...args) as CgxDictRow[];
    // 敏感剔除：external_send_allowed=0 的字段整行不入包
    return rows.filter(r => !blocked.has(r.field_code));
  }

  private collectGraph(db: ReturnType<typeof getDatabase>, processCode: string, blocked: Set<string>): CgxGraphSection {
    const procRow = db.prepare('SELECT process_code, process_name FROM process_defs WHERE process_code = ?')
      .get(processCode) as { process_code: string; process_name: string } | undefined;
    const nodes = db.prepare(
      `SELECT node_id, node_type, display_name, node_code, parent_area_code, parent_stage_code,
              x, y, z, physical_constraints_json, unit, linked_field_code, equipment_class, class_attrs_json
       FROM cp_graph_nodes WHERE process_code = ? AND is_active = 1 ORDER BY node_id`
    ).all(processCode) as CgxGraphNode[];
    if (nodes.length === 0) throw new CollabError('EMPTY_GRAPH', `工艺「${processCode}」没有可导出的图谱节点`);
    const nodeIds = new Set(nodes.map(n => n.node_id));
    // 涉敏字段引用置空（字段本身不入包，引用也不外泄）
    for (const n of nodes) {
      if (n.linked_field_code && blocked.has(n.linked_field_code)) n.linked_field_code = null;
    }
    const allEdges = db.prepare(
      `SELECT edge_id, from_node, to_node, edge_type, flow_quantity, flow_unit, design_params_json,
              medium, design_pressure, design_temperature, is_feedback_loop, from_port, to_port,
              linked_flow_field_code
       FROM cp_graph_edges WHERE is_active = 1 ORDER BY edge_id`
    ).all() as CgxGraphEdge[];
    const edges = allEdges.filter(e => nodeIds.has(e.from_node) && nodeIds.has(e.to_node));
    for (const e of edges) {
      if (e.linked_flow_field_code && blocked.has(e.linked_flow_field_code)) e.linked_flow_field_code = null;
    }
    const allMetrics = db.prepare(
      `SELECT node_id, field_code, sort_order, is_external_send FROM cp_graph_node_metrics ORDER BY node_id, field_code`
    ).all() as CgxGraphMetric[];
    const metrics = allMetrics.filter(m => nodeIds.has(m.node_id) && !blocked.has(m.field_code));
    const areaDefs = db.prepare(
      'SELECT area_code, area_name, area_segment, sort_order FROM cp_graph_area_defs WHERE process_code = ? ORDER BY area_code'
    ).all(processCode) as CgxArea[];
    const stageDefs = db.prepare(
      'SELECT stage_code, stage_name, area_code, sort_order FROM cp_graph_stage_defs WHERE process_code = ? ORDER BY stage_code'
    ).all(processCode) as CgxStage[];
    return {
      process_code: processCode,
      process_name: procRow ? procRow.process_name : processCode,
      nodes, edges, metrics, area_defs: areaDefs, stage_defs: stageDefs,
    };
  }

  private summarize(payload: CgxPayload): Record<string, number> {
    const out: Record<string, number> = {};
    if (payload.dictionary) out.dictionary = payload.dictionary.length;
    if (payload.rules) out.rules = payload.rules.length;
    if (payload.cases) out.cases = payload.cases.length;
    if (payload.golden) out.golden = payload.golden.length;
    if (payload.graph) {
      out.graph_nodes = payload.graph.nodes.length;
      out.graph_edges = payload.graph.edges.length;
      out.graph_metrics = payload.graph.metrics.length;
    }
    return out;
  }

  // ══ 解析（sha256 完整性 + 可选口令 HMAC 真实性）═══════════════════════════

  /** 读文件 + 结构/散列校验。sha256 不匹配 → 抛错（红色阻断）；hmac 结果软返回（前端横幅）。 */
  parsePack(filePath: string, passphrase?: string): CollabParseResult {
    const file = this.readAndVerify(filePath);
    let hmacVerified: boolean | null = null;
    if (passphrase && passphrase.length > 0) {
      hmacVerified = !!file.hmac && file.hmac === hmacHex(file.sha256, passphrase);
    }
    const sig = this.verifyMachineSignature(file);
    return {
      manifest: file.manifest,
      summary: this.summarize(file.payload),
      sha256: file.sha256,
      hmacVerified,
      signatureVerified: sig.verified,
      machineKeyFingerprint: sig.fingerprint,
    };
  }

  /** 内部：读盘 + JSON + 结构 + sha256 校验，任一失败抛错（导入外来文件=攻击面，全部硬校验）。 */
  private readAndVerify(filePath: string): CgxFile {
    if (!filePath || !path.isAbsolute(filePath)) throw new CollabError('INVALID_PARAM', '文件路径必须是绝对路径');
    const normalized = path.normalize(filePath);
    if (normalized.split(path.sep).includes('..')) throw new CollabError('INVALID_PARAM', '文件路径包含非法字符');
    let stat: fs.Stats;
    try { stat = fs.statSync(normalized); } catch { throw new CollabError('NOT_FOUND', '协作包文件不存在'); }
    if (stat.size > CGX_MAX_FILE_BYTES) throw new CollabError('TOO_LARGE', '协作包文件超过大小上限');
    const text = fs.readFileSync(normalized, 'utf-8');
    let obj: unknown;
    try { obj = JSON.parse(text); } catch { throw new CollabError('BAD_FORMAT', '协作包不是合法 JSON'); }
    if (!obj || typeof obj !== 'object') throw new CollabError('BAD_FORMAT', '协作包结构不合法');
    const f = obj as Partial<CgxFile>;
    if (!f.manifest || typeof f.manifest !== 'object' || (f.manifest as CgxManifest).kind !== 'cgxpack') {
      throw new CollabError('BAD_FORMAT', '不是有效的协作包（manifest.kind 应为 cgxpack）');
    }
    if (!f.payload || typeof f.payload !== 'object') throw new CollabError('BAD_FORMAT', '协作包缺少 payload');
    if (typeof f.sha256 !== 'string' || !f.sha256) throw new CollabError('BAD_FORMAT', '协作包缺少 sha256');
    const expect = sha256Hex(JSON.stringify(f.payload));
    if (f.sha256 !== expect) {
      throw new CollabError('SHA256_MISMATCH', '协作包完整性校验失败：内容散列不匹配（文件可能被篡改或损坏）');
    }
    const m = f.manifest as CgxManifest;
    if (!m.pack_uuid || !Array.isArray(m.content_kinds)) throw new CollabError('BAD_FORMAT', '协作包 manifest 不完整');
    return {
      manifest: m,
      payload: f.payload as CgxPayload,
      sha256: f.sha256,
      hmac: typeof f.hmac === 'string' ? f.hmac : undefined,
      machine_public_key: typeof f.machine_public_key === 'string' ? f.machine_public_key : undefined,
      signature: typeof f.signature === 'string' ? f.signature : undefined,
    };
  }

  // ══ 预览（每段 新增 n / 冲突 m 逐条列出）═══════════════════════════════════

  previewImport(filePath: string): ImportPreview {
    const db = getDatabase();
    const file = this.readAndVerify(filePath);
    const p = file.payload;
    const preview: ImportPreview = { manifest: file.manifest, sha256: file.sha256 };

    if (Array.isArray(p.dictionary)) {
      const conflicts: DictConflict[] = [];
      let newCount = 0, dupCount = 0;
      for (const row of p.dictionary) {
        if (!row || typeof row.field_code !== 'string' || !row.field_code) continue;
        const local = db.prepare('SELECT * FROM field_dictionary WHERE field_code = ?').get(row.field_code) as Record<string, unknown> | undefined;
        if (!local) { newCount++; continue; }
        const keys = DICT_EXTENSION_KEYS.filter(key => row[key] !== undefined);
        if (rowsEqual(row as unknown as Record<string, unknown>, local, [...DICT_COMPARE_KEYS, ...keys])) { dupCount++; continue; }
        conflicts.push({ field_code: row.field_code, incoming_name: row.field_name, local_name: String(local.field_name ?? '') });
      }
      preview.dictionary = { total: p.dictionary.length, newCount, dupCount, conflicts };
    }

    if (Array.isArray(p.rules)) {
      const conflicts: RuleConflict[] = [];
      let newCount = 0, dupCount = 0;
      for (const row of p.rules) {
        if (!row || typeof row.rule_code !== 'string' || !row.rule_code) continue;
        const local = db.prepare('SELECT * FROM constraint_rules WHERE rule_code = ?').get(row.rule_code) as Record<string, unknown> | undefined;
        if (!local) { newCount++; continue; }
        if (rowsEqual(row as unknown as Record<string, unknown>, local, ruleCompareKeys(row))) { dupCount++; continue; }
        conflicts.push({ rule_code: row.rule_code, incoming_name: row.rule_name, local_name: String(local.rule_name ?? '') });
      }
      preview.rules = { total: p.rules.length, newCount, dupCount, conflicts };
    }

    if (p.graph && typeof p.graph === 'object' && Array.isArray(p.graph.nodes)) {
      const g = p.graph;
      const exists = !!db.prepare('SELECT 1 FROM process_defs WHERE process_code = ?').get(g.process_code);
      const dictCodes = new Set((p.dictionary || []).map(d => d.field_code));
      const boundFieldConflicts: string[] = [];
      const missingFields: string[] = [];
      for (const m of g.metrics || []) {
        if (!m || typeof m.field_code !== 'string') continue;
        const bound = db.prepare('SELECT 1 FROM cp_graph_node_metrics WHERE field_code = ?').get(m.field_code);
        if (bound) { boundFieldConflicts.push(m.field_code); continue; }
        const inDict = db.prepare('SELECT 1 FROM field_dictionary WHERE field_code = ?').get(m.field_code);
        if (!inDict && !dictCodes.has(m.field_code)) missingFields.push(m.field_code);
      }
      preview.graph = {
        process_code: g.process_code,
        process_name: g.process_name || g.process_code,
        nodes: (g.nodes || []).length,
        edges: (g.edges || []).length,
        metrics: (g.metrics || []).length,
        processExists: exists,
        boundFieldConflicts,
        missingFields,
      };
    }

    if (Array.isArray(p.cases)) {
      let newCount = 0, skipExisting = 0, skipNoTask = 0;
      for (const row of p.cases) {
        if (!row || typeof row.case_code !== 'string' || !row.case_code) continue;
        if (db.prepare('SELECT 1 FROM case_reviews WHERE case_code = ?').get(row.case_code)) { skipExisting++; continue; }
        const task = row.task_code
          ? db.prepare('SELECT id FROM analysis_tasks WHERE task_code = ?').get(row.task_code)
          : undefined;
        if (!task) { skipNoTask++; continue; }
        newCount++;
      }
      preview.cases = { total: p.cases.length, newCount, skipExisting, skipNoTask };
    }

    if (Array.isArray(p.golden)) {
      let newCount = 0, skipExisting = 0, skipNoTask = 0;
      for (const row of p.golden) {
        if (!row || typeof row.task_code !== 'string' || !row.task_code) continue;
        const task = db.prepare('SELECT id FROM analysis_tasks WHERE task_code = ?').get(row.task_code) as { id: number } | undefined;
        if (!task) { skipNoTask++; continue; }
        if (db.prepare('SELECT 1 FROM golden_batches WHERE task_id = ?').get(task.id)) { skipExisting++; continue; }
        newCount++;
      }
      preview.golden = { total: p.golden.length, newCount, skipExisting, skipNoTask };
    }

    return preview;
  }

  // ══ 提交导入（单事务，中途抛错零残留）═══════════════════════════════════════

  commitImport(filePath: string, resolutions: ImportResolutions = {}): CollabImportResult {
    const db = getDatabase();
    const file = this.readAndVerify(filePath);
    const p = file.payload;
    // hmac 校验结果只入台账（口令不落盘）
    let hmacVerified: number | null = null;
    if (resolutions.passphrase && resolutions.passphrase.length > 0) {
      hmacVerified = (!!file.hmac && file.hmac === hmacHex(file.sha256, resolutions.passphrase)) ? 1 : 0;
    }
    const sections: Record<string, SectionStat> = {};
    const stat = (name: string): SectionStat => (sections[name] = sections[name] || { inserted: 0, skipped: 0, overwritten: 0 });
    let graphProcessCode: string | null = null;
    let logId = 0;

    const dictOverwrite = new Set(resolutions.dictionaryOverwrite || []);
    const ruleOverwrite = new Set(resolutions.rulesOverwrite || []);

    const tx = db.transaction(() => {
      const graph = p.graph && Array.isArray(p.graph.nodes) ? p.graph : null;
      const graphExists = !!graph && !!db.prepare('SELECT 1 FROM process_defs WHERE process_code = ?').get(graph.process_code);
      const isCopy = graphExists && resolutions.graph === 'new_process';
      const newProcess = isCopy && graph ? (resolutions.newProcessCode || '').trim() ||
        graph.process_code + '_import_' + new Date().toISOString().slice(0, 10).replace(/-/g, '') : null;
      if (newProcess && !/^[A-Za-z0-9_]+$/.test(newProcess)) {
        throw new CollabError('INVALID_PARAM', '新工艺标识仅允许字母、数字、下划线');
      }
      if (newProcess && db.prepare('SELECT 1 FROM process_defs WHERE process_code = ?').get(newProcess)) {
        throw new CollabError('PROCESS_EXISTS', '所填的新工艺标识已存在，导入已阻断');
      }
      const prefix = (code: string) => newProcess + '__' + code;
      const copiedFields = new Map<string, string>();
      if (newProcess && graph) {
        const graphFields = new Set([
          ...(graph.metrics || []).map(m => m.field_code),
          ...graph.nodes.map(n => n.linked_field_code),
          ...(graph.edges || []).map(e => e.linked_flow_field_code),
        ]);
        for (const row of p.dictionary || []) {
          if (row?.field_code && (row.process_code === graph.process_code || (!row.process_code && graphFields.has(row.field_code)))) {
            copiedFields.set(row.field_code, prefix(row.field_code));
          }
        }
      }
      // —— dictionary（键 field_code；冲突默认跳过、勾选覆盖；绝不自动改码）——————
      if (Array.isArray(p.dictionary)) {
        const s = stat('dictionary');
        for (const original of p.dictionary) {
          const mappedCode = original && copiedFields.get(original.field_code);
          const row = mappedCode ? { ...original, field_code: mappedCode, process_code: newProcess } : original;
          if (!row || typeof row.field_code !== 'string' || !row.field_code) { s.skipped++; continue; }
          const local = db.prepare('SELECT * FROM field_dictionary WHERE field_code = ?').get(row.field_code) as Record<string, unknown> | undefined;
          if (mappedCode && local) {
            throw new CollabError('FIELD_CODE_EXISTS', '新工艺的字段编码与已有字段冲突，导入已阻断');
          }
          const extraKeys = DICT_EXTENSION_KEYS.filter(key => row[key] !== undefined);
          const vals = [
            row.field_name, row.unit ?? null, row.data_type || 'number', row.field_category ?? null,
            row.standard_field_type ?? null, row.sensitivity_level || 'medium', row.masking_required ?? 0,
            row.safe_range_min ?? null, row.safe_range_max ?? null, row.constraint_type || 'soft',
            row.description ?? null, row.is_steady_key ?? 0, row.precision_abs ?? null, row.test_method ?? null,
            row.aliases_json ?? null, row.monotonic_json ?? null, row.lag_minutes ?? 0, row.process_code ?? null,
          ];
          if (local) {
            if (rowsEqual(row as unknown as Record<string, unknown>, local, [...DICT_COMPARE_KEYS, ...extraKeys])) { s.skipped++; continue; }
            if (!dictOverwrite.has(row.field_code)) { s.skipped++; continue; }
            db.prepare(
              `UPDATE field_dictionary SET field_name=?, unit=?, data_type=?, field_category=?, standard_field_type=?,
                 sensitivity_level=?, masking_required=?, safe_range_min=?, safe_range_max=?, constraint_type=?,
                 description=?, is_steady_key=?, precision_abs=?, test_method=?, aliases_json=?, monotonic_json=?,
                 lag_minutes=?, process_code=COALESCE(?, process_code), updated_at=datetime('now')
               WHERE field_code=?`
            ).run(...vals, row.field_code);
            s.overwritten++;
          } else {
            db.prepare(
              `INSERT INTO field_dictionary (field_name, unit, data_type, field_category, standard_field_type,
                 sensitivity_level, masking_required, safe_range_min, safe_range_max, constraint_type,
                 description, is_steady_key, precision_abs, test_method, aliases_json, monotonic_json,
                 lag_minutes, process_code, field_code)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
            ).run(...vals, row.field_code);
            s.inserted++;
          }
          if (extraKeys.length) {
            db.prepare('UPDATE field_dictionary SET ' + extraKeys.map(key => key + '=?').join(', ') + ' WHERE field_code=?')
              .run(...extraKeys.map(key => row[key]), row.field_code);
          }
        }
      }

      // —— rules（键 rule_code；跳过/覆盖逐条）—————————————————————————————
      if (Array.isArray(p.rules)) {
        const s = stat('rules');
        for (const original of p.rules) {
          if (!original || typeof original.rule_code !== 'string' || !original.rule_code) { s.skipped++; continue; }
          let row = original;
          let binding = ruleBinding(row);
          if (newProcess && graph) {
            const scope = row.target_scope_code;
            const scopeCode = row.target_scope_type === 'process' && scope === graph.process_code ? newProcess :
              ['field', 'metric'].includes(row.target_scope_type) ? copiedFields.get(scope) :
              row.target_scope_type === 'area' && (graph.area_defs || []).some(area => area.area_code === scope) ? prefix(scope) :
              row.target_scope_type === 'stage' && (graph.stage_defs || []).some(stage => stage.stage_code === scope) ? prefix(scope) :
              row.target_scope_type === 'unit' && graph.nodes.some(n => n.node_code === scope) ? prefix(scope) : undefined;
            const affectsCopy = !!scopeCode || !!binding && bindingFields(binding).some(code => copiedFields.has(code));
            if (affectsCopy) {
              if (!scopeCode || binding && bindingFields(binding).some(code => !copiedFields.has(code))) {
                throw new CollabError('RULE_SCOPE_NOT_COPIED', '结构化约束依赖未随包复制的工艺范围或参数，导入已阻断');
              }
              if (binding) {
                const fields = bindingFields(binding).map(code => copiedFields.get(code)!);
                binding = binding.form === 'deviation'
                  ? { ...binding, field_a: fields[0], field_b: fields[1] } : { ...binding, fields };
              }
              row = { ...row, rule_code: prefix(row.rule_code), target_scope_code: scopeCode };
            }
          }
          const hasBinding = row.binding_form !== undefined || row.binding_json !== undefined;
          const bindingJson = binding ? canonicalBindingJson(binding) : null;
          const local = db.prepare('SELECT * FROM constraint_rules WHERE rule_code = ?').get(row.rule_code) as Record<string, unknown> | undefined;
          if (local) {
            if (row !== original) throw new CollabError('RULE_CODE_EXISTS', '新工艺的规则编码与已有规则冲突，导入已阻断');
            if (rowsEqual(row as unknown as Record<string, unknown>, local, ruleCompareKeys(row)) ||
              !ruleOverwrite.has(row.rule_code)) { s.skipped++; continue; }
          }
          if (binding) {
            for (const field of bindingFields(binding)) {
              if (!db.prepare('SELECT 1 FROM field_dictionary WHERE field_code=?').get(field)) {
                throw new CollabError('RULE_FIELD_MISSING', '协作包中的结构化约束缺少对应的字典参数，导入已阻断');
              }
            }
          }
          const vals = [
            row.rule_name, row.rule_type, row.target_scope_type, row.target_scope_code,
            row.trigger_expression, row.lower_bound ?? null, row.upper_bound ?? null,
            row.priority_level || 'medium', row.hit_action || 'warn', row.rule_description ?? null,
            row.enabled ?? 1,
          ];
          if (local) {
            db.prepare(
              `UPDATE constraint_rules SET rule_name=?, rule_type=?, target_scope_type=?, target_scope_code=?,
                 trigger_expression=?, lower_bound=?, upper_bound=?, priority_level=?, hit_action=?,
                 rule_description=?, enabled=?, binding_form=?, binding_json=? WHERE rule_code=?`
            ).run(...vals, hasBinding ? binding?.form ?? null : local.binding_form,
              hasBinding ? bindingJson : local.binding_json, row.rule_code);
            s.overwritten++;
          } else {
            db.prepare(
              `INSERT INTO constraint_rules (rule_name, rule_type, target_scope_type, target_scope_code,
                 trigger_expression, lower_bound, upper_bound, priority_level, hit_action,
                 rule_description, enabled, rule_code, binding_form, binding_json)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
            ).run(...vals, row.rule_code, binding?.form ?? null, bindingJson);
            s.inserted++;
          }
        }
      }

      // —— graph（键 process_code；整段 跳过 / 存为新 process）————————————————
      if (graph) {
        const s = stat('graph');
        const g = graph;
        if (graphExists && !newProcess) {
          // 默认（含显式 skip）：整段跳过，保守不写
          s.skipped += (g.nodes || []).length;
        } else {
          const targetPc = newProcess || g.process_code;
          const originalName = g.process_name || g.process_code;
          const targetName = newProcess ? originalName + '(' + newProcess + ')' : originalName;
          graphProcessCode = targetPc;
          db.prepare(
            `INSERT INTO process_defs (process_code, process_name, is_builtin, sort_order) VALUES (?, ?, 0, 0)`
          ).run(targetPc, targetName);
          const mapCode = (code: string | null | undefined) => newProcess && code ? prefix(code) : code ?? null;
          const mapField = (code: string | null | undefined) => newProcess && code ? copiedFields.get(code) ?? null : code ?? null;
          for (const area of g.area_defs || []) {
            db.prepare('INSERT INTO cp_graph_area_defs (area_code, area_name, area_segment, sort_order, process_code) VALUES (?, ?, ?, ?, ?)')
              .run(mapCode(area.area_code), area.area_name, area.area_segment ?? 1, area.sort_order ?? 0, targetPc);
          }
          for (const stage of g.stage_defs || []) {
            db.prepare('INSERT INTO cp_graph_stage_defs (stage_code, stage_name, area_code, sort_order, process_code) VALUES (?, ?, ?, ?, ?)')
              .run(mapCode(stage.stage_code), stage.stage_name, mapCode(stage.area_code), stage.sort_order ?? 0, targetPc);
          }
          const idMap = new Map<string, string>();
          const mapId = (oldId: string): string => {
            if (!newProcess) return oldId;
            let v = idMap.get(oldId);
            if (!v) { v = crypto.randomUUID(); idMap.set(oldId, v); }
            return v;
          };
          for (const n of g.nodes || []) {
            db.prepare(
              `INSERT INTO cp_graph_nodes (node_id, node_type, display_name, node_code, parent_area_code,
                 parent_stage_code, x, y, z, physical_constraints_json, unit, linked_field_code,
                 equipment_class, class_attrs_json, process_code, is_active)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)`
            ).run(
              mapId(n.node_id), n.node_type || 'unit', n.display_name, mapCode(n.node_code),
              mapCode(n.parent_area_code), mapCode(n.parent_stage_code),
              n.x ?? 0, n.y ?? 0, n.z ?? 0,
              n.physical_constraints_json ?? null, n.unit ?? null, mapField(n.linked_field_code),
              n.equipment_class ?? null, n.class_attrs_json ?? null, targetPc,
            );
            s.inserted++;
          }
          for (const e of g.edges || []) {
            db.prepare(
              `INSERT INTO cp_graph_edges (edge_id, from_node, to_node, edge_type, flow_quantity, flow_unit,
                 design_params_json, medium, design_pressure, design_temperature, is_feedback_loop,
                 from_port, to_port, linked_flow_field_code, is_active)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)`
            ).run(
              newProcess ? crypto.randomUUID() : e.edge_id,
              mapId(e.from_node), mapId(e.to_node), e.edge_type || 'material',
              e.flow_quantity ?? null, e.flow_unit ?? null, e.design_params_json ?? null,
              e.medium ?? null, e.design_pressure ?? null, e.design_temperature ?? null,
              e.is_feedback_loop ?? 0, e.from_port ?? null, e.to_port ?? null,
              mapField(e.linked_flow_field_code),
            );
          }
          // 测点绑定：走正常 field 绑定校验——铁律 #8：field_code 已绑定到任一节点 → 阻断
          for (const m of g.metrics || []) {
            if (!m || typeof m.field_code !== 'string' || !m.field_code) continue;
            const fieldCode = mapField(m.field_code);
            if (!fieldCode) { s.skipped++; continue; }
            const bound = db.prepare('SELECT node_id FROM cp_graph_node_metrics WHERE field_code = ?').get(fieldCode);
            if (bound) {
              throw new CollabError('FIELD_BOUND',
                `字段「${m.field_code}」已绑定到本机其他节点（field_code 全局唯一），导入已阻断，未写入任何数据`);
            }
            const inDict = db.prepare('SELECT 1 FROM field_dictionary WHERE field_code = ?').get(fieldCode);
            if (!inDict) { s.skipped++; continue; } // 字典缺字段：跳过该绑定（不隐式建字段）
            db.prepare(
              `INSERT INTO cp_graph_node_metrics (node_id, field_code, sort_order, is_external_send)
               VALUES (?,?,?,?)`
            ).run(mapId(m.node_id), fieldCode, m.sort_order ?? 0, m.is_external_send ?? 1);
          }
        }
      }

      // —— cases（task 维只增不改；case_code 已存在或本机无对应任务 → 跳过）—————
      if (Array.isArray(p.cases)) {
        const s = stat('cases');
        for (const row of p.cases) {
          if (!row || typeof row.case_code !== 'string' || !row.case_code) { s.skipped++; continue; }
          if (db.prepare('SELECT 1 FROM case_reviews WHERE case_code = ?').get(row.case_code)) { s.skipped++; continue; }
          const task = row.task_code
            ? db.prepare('SELECT id FROM analysis_tasks WHERE task_code = ?').get(row.task_code) as { id: number } | undefined
            : undefined;
          if (!task) { s.skipped++; continue; }
          db.prepare(
            `INSERT INTO case_reviews (linked_task_id, case_code, case_name, case_type, golden_flag,
               result_summary, deviation_summary, review_summary, generated_experience_flag, enabled)
             VALUES (?,?,?,?,?,?,?,?,0,1)`
          ).run(task.id, row.case_code, row.case_name, row.case_type, row.golden_flag ?? 0,
            row.result_summary || '', row.deviation_summary ?? null, row.review_summary ?? null);
          s.inserted++;
        }
      }

      // —— golden（task 维只增不改）——————————————————————————————————————
      if (Array.isArray(p.golden)) {
        const s = stat('golden');
        for (const row of p.golden) {
          if (!row || typeof row.task_code !== 'string' || !row.task_code) { s.skipped++; continue; }
          const task = db.prepare('SELECT id FROM analysis_tasks WHERE task_code = ?').get(row.task_code) as { id: number } | undefined;
          if (!task) { s.skipped++; continue; }
          if (db.prepare('SELECT 1 FROM golden_batches WHERE task_id = ?').get(task.id)) { s.skipped++; continue; }
          db.prepare('INSERT INTO golden_batches (task_id, label, is_active) VALUES (?, ?, 1)')
            .run(task.id, row.label ?? null);
          s.inserted++;
        }
      }

      // —— 交换台账（同事务：失败回滚则无台账，成功必有台账）—————————————————
      const info = db.prepare(
        `INSERT INTO collab_exchange_log (direction, pack_uuid, machine_label, kinds_json, sha256, hmac_verified, result_json)
         VALUES ('import', ?, ?, ?, ?, ?, ?)`
      ).run(file.manifest.pack_uuid, file.manifest.machine_label || null,
        JSON.stringify(file.manifest.content_kinds || []), file.sha256, hmacVerified, JSON.stringify(sections));
      logId = Number(info.lastInsertRowid);
    });
    tx();

    return { ok: true, sections, graphProcessCode, logId };
  }

  // ══ 台账 ══════════════════════════════════════════════════════════════════

  listExchangeLog(limit = 200): Array<Record<string, unknown>> {
    const db = getDatabase();
    return db.prepare(
      'SELECT id, direction, pack_uuid, machine_label, kinds_json, sha256, hmac_verified, result_json, created_at FROM collab_exchange_log ORDER BY id DESC LIMIT ?'
    ).all(Math.max(1, Math.min(1000, limit))) as Array<Record<string, unknown>>;
  }

  private getOrCreateMachineSigningKey(): { privateKeyPem: string; publicKeyPem: string; fingerprint: string } {
    const key = protectedSettingsSecretService.getCollabMachineSigningKey();
    return { privateKeyPem: key.privateKeyPem, publicKeyPem: key.publicKeyPem, fingerprint: key.fingerprint };
  }

  private verifyMachineSignature(file: CgxFile): { verified: boolean | null; fingerprint: string | null } {
    if (!file.signature && !file.machine_public_key) return { verified: null, fingerprint: null };
    if (!file.signature || !file.machine_public_key) return { verified: false, fingerprint: null };
    const fp = keyFingerprint(file.machine_public_key);
    if (file.manifest.machine_public_key_fingerprint && file.manifest.machine_public_key_fingerprint !== fp) {
      return { verified: false, fingerprint: fp };
    }
    try {
      const ok = crypto.verify(null, Buffer.from(file.sha256, 'utf-8'), file.machine_public_key, Buffer.from(file.signature, 'base64'));
      return { verified: ok, fingerprint: fp };
    } catch {
      return { verified: false, fingerprint: fp };
    }
  }
}

export const collabPackService = new CollabPackService();
