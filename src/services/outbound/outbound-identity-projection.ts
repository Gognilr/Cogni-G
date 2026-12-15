import { getDatabase } from '../../main/database';
import { auditRepository } from '../../repositories/audit-repository';
import { protectedSettingsSecretService } from '../protected-settings-secret-service';

type IdentityKind =
  | 'task' | 'process' | 'plant' | 'area_code' | 'area_name' | 'stage_code' | 'stage_name'
  | 'unit_code' | 'unit_name' | 'node_id' | 'node_code' | 'material_code' | 'material_name'
  | 'material_batch' | 'supplier' | 'product_code' | 'product_name' | 'field_code'
  | 'field_name' | 'field_alias' | 'historian_tag' | 'source_file' | 'user_name'
  /** V6.8 S4-2b：放大推演任务的起始级标识（永不出境，仅作兜底扫描与替换）。 */
  | 'scaleup_source';

interface IdentityToken {
  value: string;
  normalized: string;
  kind: IdentityKind;
  alias: string;
  /** A local-only label for blocking feedback and mutation tests. */
  label: string;
  /**
   * V6.8 Z1 ⑰：出境正文里可能出现的全部字面形式（NFKC 形式 + 库里原文）。
   * 此前只登记 NFKC 形式，「VGO 20℃密度」被登记成「VGO 20°C密度」，正文原文原样出境、扫描也不命中。
   */
  surfaces: string[];
}

interface IdentityInventory {
  taskId: number;
  tokens: IdentityToken[];
}

export interface OutboundIdentityLeak {
  kind: IdentityKind;
  value: string;
  label: string;
}

export class OutboundIdentityProjectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OutboundIdentityProjectionError';
  }
}

const FIELD_CODE_KEYS = new Set([
  'field_code', 'result_code', 'target_field_code', 'linked_field_code', 'linked_flow_field_code',
]);

const ALIAS_PREFIX: Record<IdentityKind, string> = {
  task: 'TASK', process: 'PROC', plant: 'PLANT',
  area_code: 'AREA', area_name: '区域', stage_code: 'STAGE', stage_name: '工段',
  unit_code: 'UNIT', unit_name: '单元', node_id: 'NODE', node_code: 'UNIT',
  material_code: 'MAT', material_name: '物料', material_batch: 'BATCH', supplier: 'SUPPLIER',
  product_code: 'PRODUCT', product_name: '产品', field_code: 'F', field_name: 'FIELD',
  field_alias: 'TAG', historian_tag: 'TAG', source_file: 'SRCFILE', user_name: 'ACTOR', scaleup_source: 'SRCLEVEL',
};

function normalized(value: string): string {
  return value.normalize('NFKC').trim().toLocaleLowerCase('en-US');
}

function tableExists(db: ReturnType<typeof getDatabase>, table: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
}

function tableColumns(db: ReturnType<typeof getDatabase>, table: string): Set<string> {
  if (!tableExists(db, table)) return new Set();
  return new Set((db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(row => row.name));
}

function activeHmacKey(): Buffer {
  const active = protectedSettingsSecretService.getHmacKeyring().find(item => item.active);
  if (!active) throw new OutboundIdentityProjectionError('外发标识匿名化密钥不可用，已阻断外发');
  return active.key;
}

function opaqueAlias(taskId: number, kind: IdentityKind, value: string, key: Buffer): string {
  const digest = require('crypto').createHmac('sha256', key)
    .update(`cognig.outbound-identity.v1|${taskId}|${kind}|${normalized(value)}`)
    .digest().subarray(0, 10).toString('hex').toUpperCase();
  return `${ALIAS_PREFIX[kind]}_${digest}`;
}

function ensureFieldAliasMapping(taskId: number, fieldCode: string, alias: string): void {
  const db = getDatabase();
  const exists = db.prepare(`SELECT 1 FROM task_field_mappings
    WHERE task_id=? AND original_field_code=? AND desensitized_value=? AND strategy_type='FIELD_ALIAS'
    LIMIT 1`).get(taskId, fieldCode, alias);
  if (exists) return;
  auditRepository.createTaskFieldMapping({
    task_id: taskId,
    external_call_id: null,
    target_field_category: 'metric' as import('../../shared/enums/audit').TargetFieldCategory,
    original_field_code: fieldCode,
    original_field_name: fieldCode,
    original_value: '',
    desensitized_value: alias,
    strategy_type: 'FIELD_ALIAS' as import('../../shared/enums/audit').DesensitizationStrategyType,
    strategy_params_json: JSON.stringify({ alias, original_field_code: fieldCode, purpose: 'outbound-identity-projection.v1' }),
    correlation_group_id: null,
  });
}

interface InventoryBuilder {
  db: ReturnType<typeof getDatabase>;
  add: (kind: IdentityKind, raw: unknown, label: string) => void;
  rows: <T>(table: string, sql: string, ...params: unknown[]) => T[];
}

interface ScopeTaskRow {
  task_code: string; task_name: string; process_code: string | null; plant_code: string | null;
}

interface ScopeSpec {
  /** 任务表（区域 / 工段 / 设备 / 原料 / 四张值表 / 来源文件）按此任务取；null = 只收工艺口径的那几张表。 */
  taskId: number | null;
  task: ScopeTaskRow | null;
  /** 字典 / 来源档案 / 图谱节点按此工艺取。 */
  processCode: string | null;
  /** 为 true 时收全库共享的 DCS 位号映射与产品定义（整个清单只收一次）。 */
  includeGlobals: boolean;
  /** V6.8 S4-2b：放大推演的起始级扩展——这一范围内的全部标识登记成这个种类、标签带前缀。 */
  asKind?: IdentityKind;
  labelPrefix?: string;
}

/**
 * 收集某一范围（一个任务 + 一个工艺）里的全部本地标识。
 *
 * V6.8 S4-2b：从 buildInventory 原样抽出（只移动、不改行为），原任务调用一次；
 * 放大推演任务对「起始级工艺 + 基准任务」再调用一次，作兜底扫描——这些标识本来就不该出境，
 * 登记进清单是为了让混进自由文本的起始级标识被替换、并让最终泄漏扫描认得它们。
 * 收集顺序与抽取前逐步一致（token 的 surfaces 顺序依赖插入顺序）。
 */
function collectScope(b: InventoryBuilder, scope: ScopeSpec): void {
  const { db, rows } = b;
  const { taskId, task } = scope;
  const add = (kind: IdentityKind, raw: unknown, label: string): void =>
    b.add(scope.asKind ?? kind, raw, `${scope.labelPrefix ?? ''}${label}`);

  if (task) {
    add('task', task.task_code, '任务编码');
    add('task', task.task_name, '任务名称');
    add('process', task.process_code, '工艺编码');
    add('plant', task.plant_code, '厂区编码');
  }

  // V6.8 Z1 ⑪：导入来源文件名（及去扩展名的主干）是本地标识——任务摘要/备注里原样写着
  // 「数据来源：FCC-历史数据-批次1-低苛刻度.csv」，装机外发预览实测原样出境。
  const addSourceFile = (fileName: string | null | undefined): void => {
    if (!fileName) return;
    const base = String(fileName).split(/[\\/]/).pop() || '';
    add('source_file', base, '来源文件名');
    const stem = base.replace(/\.[A-Za-z0-9]{1,6}$/, '');
    if (stem !== base && stem.trim().length >= 4) add('source_file', stem, '来源文件名');
  };
  if (taskId !== null) {
    if (tableColumns(db, 'task_file_evidence_snapshots').has('source_file_name')) {
      for (const row of db.prepare('SELECT DISTINCT source_file_name FROM task_file_evidence_snapshots WHERE task_id=?')
        .all(taskId) as Array<{ source_file_name: string | null }>) addSourceFile(row.source_file_name);
    }
    if (tableExists(db, 'task_import_handoff_links') && tableColumns(db, 'historian_import_batches').has('file_name')) {
      for (const row of db.prepare(`SELECT DISTINCT b.file_name FROM task_import_handoff_links l
        JOIN historian_import_batches b ON b.batch_id = l.batch_id WHERE l.task_id=?`)
        .all(taskId) as Array<{ file_name: string | null }>) addSourceFile(row.file_name);
    }

    for (const row of rows<{ area_code: string; area_name: string; constraint_summary: string | null; expert_note: string | null }>(
      'task_device_areas', `SELECT area_code,area_name,constraint_summary,expert_note FROM task_device_areas WHERE task_id=?`, taskId,
    )) {
      add('area_code', row.area_code, '区域编码'); add('area_name', row.area_name, '区域名称');
    }
    for (const row of rows<{ stage_code: string; stage_name: string }>(
      'task_process_stages', `SELECT stage_code,stage_name FROM task_process_stages WHERE task_id=?`, taskId,
    )) {
      add('stage_code', row.stage_code, '工段编码'); add('stage_name', row.stage_name, '工段名称');
    }
    for (const row of rows<{ unit_code: string; unit_name: string }>(
      'task_process_units', `SELECT unit_code,unit_name FROM task_process_units WHERE task_id=?`, taskId,
    )) {
      add('unit_code', row.unit_code, '设备/单元编码'); add('unit_name', row.unit_name, '设备/单元名称');
    }
    for (const row of rows<{ material_type_code: string; material_type_name: string; material_batch_code: string | null; supplier_code: string | null }>(
      'task_raw_materials', `SELECT material_type_code,material_type_name,material_batch_code,supplier_code
        FROM task_raw_materials WHERE task_id=?`, taskId,
    )) {
      add('material_code', row.material_type_code, '物料编码'); add('material_name', row.material_type_name, '物料名称');
      add('material_batch', row.material_batch_code, '物料批次编码'); add('supplier', row.supplier_code, '供应商编码');
    }

    for (const [table, codeColumn, nameColumn, label] of [
      ['task_process_metric_values', 'field_code', 'field_name', '工艺字段'],
      ['task_raw_material_metric_values', 'field_code', 'field_name', '原料字段'],
      ['task_stage_result_values', 'result_code', 'result_name', '阶段结果字段'],
      ['task_product_result_values', 'field_code', 'field_name', '产品字段'],
    ] as const) {
      const columns = tableColumns(db, table);
      if (columns.size === 0) continue;
      if (!columns.has(codeColumn) || !columns.has('task_id')) {
        throw new OutboundIdentityProjectionError(`无法枚举${label}编码，已阻断外发`);
      }
      const nameSelect = columns.has(nameColumn) ? `,${nameColumn} AS identity_name` : ',NULL AS identity_name';
      const valueRows = db.prepare(`SELECT DISTINCT ${codeColumn} AS identity_code${nameSelect}
        FROM ${table} WHERE task_id=?`).all(taskId) as Array<{ identity_code: string; identity_name: string | null }>;
      for (const row of valueRows) {
        add('field_code', row.identity_code, label);
        if (row.identity_name) add('field_name', row.identity_name, `${label}名称`);
      }
    }
  }

  const dictionaryColumns = tableColumns(db, 'field_dictionary');
  if (dictionaryColumns.size > 0) {
    const dictionaryRows = db.prepare(`SELECT field_code,field_name${dictionaryColumns.has('aliases_json') ? ',aliases_json' : ',NULL AS aliases_json'}
      FROM field_dictionary${dictionaryColumns.has('process_code') ? ' WHERE process_code=? OR process_code IS NULL' : ''}`)
      .all(...(dictionaryColumns.has('process_code') ? [scope.processCode] : [])) as Array<{
        field_code: string; field_name: string; aliases_json: string | null;
      }>;
    const classifications = new Map<string, { classification: string | null; external_send_allowed: number | null }>();
    if (tableExists(db, 'field_classification')) {
      for (const row of db.prepare(`SELECT field_code,classification,external_send_allowed FROM field_classification`).all() as Array<{
        field_code: string; classification: string | null; external_send_allowed: number | null;
      }>) classifications.set(row.field_code, row);
    }
    for (const row of dictionaryRows) {
      add('field_code', row.field_code, '字段编码');
      const classification = classifications.get(row.field_code);
      if (classification?.classification === 'C' || classification?.external_send_allowed === 0) {
        add('field_name', row.field_name, '受限字段名称');
      }
      if (row.aliases_json) {
        let aliases: unknown;
        try { aliases = JSON.parse(row.aliases_json); } catch { throw new OutboundIdentityProjectionError('字段别名清单损坏，已阻断外发'); }
        if (!Array.isArray(aliases) || aliases.some(value => typeof value !== 'string')) {
          throw new OutboundIdentityProjectionError('字段别名清单格式无效，已阻断外发');
        }
        for (const alias of aliases as string[]) add('field_alias', alias, '字段/位号别名');
      }
    }
  }

  if (scope.includeGlobals) {
    for (const row of rows<{ tag_name: string; field_code: string }>(
      'historian_tag_mappings', `SELECT tag_name,field_code FROM historian_tag_mappings`,
    )) {
      add('historian_tag', row.tag_name, 'DCS 位号'); add('field_code', row.field_code, '字段编码');
    }
  }
  const profileColumns = tableColumns(db, 'source_profile_mappings');
  if (profileColumns.size > 0) {
    if (!profileColumns.has('raw_tag') || !profileColumns.has('field_code') || !profileColumns.has('process_code')) {
      throw new OutboundIdentityProjectionError('来源档案位号清单结构无效，已阻断外发');
    }
    for (const row of db.prepare(`SELECT raw_tag,field_code FROM source_profile_mappings WHERE process_code=?`)
      .all(scope.processCode) as Array<{ raw_tag: string; field_code: string }>) {
      add('historian_tag', row.raw_tag, '来源档案位号'); add('field_code', row.field_code, '字段编码');
    }
  }

  const graphColumns = tableColumns(db, 'cp_graph_nodes');
  if (graphColumns.size > 0) {
    const graphScope = graphColumns.has('process_code') && scope.processCode
      ? ' AND (process_code=? OR process_code IS NULL)' : '';
    const graphParams = graphColumns.has('process_code') && scope.processCode ? [scope.processCode] : [];
    for (const row of db.prepare(`SELECT node_id,node_code,display_name,parent_area_code${graphColumns.has('parent_stage_code') ? ',parent_stage_code' : ',NULL AS parent_stage_code'}
      FROM cp_graph_nodes WHERE COALESCE(is_active,1)=1${graphScope}`).all(...graphParams) as Array<{
        node_id: string; node_code: string | null; display_name: string | null;
        parent_area_code: string | null; parent_stage_code: string | null;
      }>) {
      add('node_id', row.node_id, '图谱节点标识'); add('node_code', row.node_code, '设备位号');
      add('unit_name', row.display_name, '设备名称'); add('area_code', row.parent_area_code, '区域编码');
      add('stage_code', row.parent_stage_code, '工段编码');
    }
  }
  if (scope.includeGlobals) {
    for (const row of rows<{ product_code: string; product_name: string }>(
      'cp_graph_product_defs', `SELECT product_code,product_name FROM cp_graph_product_defs WHERE COALESCE(is_active,1)=1`,
    )) {
      add('product_code', row.product_code, '产品编码'); add('product_name', row.product_name, '产品名称');
    }
    for (const row of rows<{ field_code: string; field_name: string }>(
      'cp_graph_product_metrics', `SELECT field_code,field_name FROM cp_graph_product_metrics`,
    )) {
      add('field_code', row.field_code, '产品字段编码'); add('field_name', row.field_name, '产品字段名称');
    }
  }
}

/**
 * V6.8 S4-2b（S4 方案 §3.1）：放大推演任务的「起始级」本地标识。
 *
 * 出境词汇表只有目标级一个工艺；起始级的字段码 / 名、基准任务编码与名称、起始级工艺码、项目名永远不出境。
 * 这里把它们全部登记成 `scaleup_source` 种类的本地标识：自由文本（任务摘要、专家备注、机理关联式名称……）里
 * 若混进这些字样会被替换成代号，最终泄漏扫描命中则阻断。
 * 起始级与目标级相同的标识（同工艺放大、共用字典）按既有优先级归目标级，不改变原行为。
 */
function collectScaleupSourceScope(b: InventoryBuilder, deductionTaskId: number): void {
  const { db } = b;
  if (!tableExists(db, 'scaleup_deduction_tasks')) return;
  const dossier = db.prepare(`SELECT project_id, from_process_code, base_task_id, mapping_snapshot_json
    FROM scaleup_deduction_tasks WHERE task_id=?`).get(deductionTaskId) as {
      project_id: number; from_process_code: string; base_task_id: number; mapping_snapshot_json: string;
    } | undefined;
  if (!dossier) return;
  const source = (raw: unknown, label: string): void => b.add('scaleup_source', raw, `起始级${label}`);
  source(dossier.from_process_code, '工艺编码');

  if (tableExists(db, 'scaleup_projects')) {
    const project = db.prepare('SELECT name FROM scaleup_projects WHERE id=?').get(dossier.project_id) as { name: string | null } | undefined;
    if (project?.name) b.add('scaleup_source', project.name, '放大项目名称');
  }

  const base = db.prepare('SELECT task_code, task_name, process_code, plant_code FROM analysis_tasks WHERE id=?')
    .get(dossier.base_task_id) as ScopeTaskRow | undefined;
  collectScope(b, {
    taskId: base ? dossier.base_task_id : null,
    task: base ?? null,
    processCode: dossier.from_process_code,
    includeGlobals: false,
    asKind: 'scaleup_source',
    labelPrefix: '起始级',
  });

  // 建任务时冻结的映射快照里出现过的起始级字段码（基准任务事后被改 / 被删也照样拦），连同字典里的名称。
  let snapshot: Record<string, unknown> = {};
  try { snapshot = JSON.parse(dossier.mapping_snapshot_json) as Record<string, unknown>; } catch { snapshot = {}; }
  const fromCodes = new Set<string>();
  const collectFrom = (value: unknown): void => {
    if (!Array.isArray(value)) return;
    for (const item of value) {
      if (typeof item === 'string') fromCodes.add(item);
      else if (item && typeof item === 'object' && typeof (item as { from_field_code?: unknown }).from_field_code === 'string') {
        fromCodes.add((item as { from_field_code: string }).from_field_code);
      }
    }
  };
  for (const key of ['carried', 'unmapped', 'excluded_unit_conversion', 'excluded_unbound', 'excluded_many_to_one']) collectFrom(snapshot[key]);
  const nameOf = tableColumns(db, 'field_dictionary').has('field_name')
    ? db.prepare('SELECT field_name FROM field_dictionary WHERE field_code=?') : null;
  for (const code of [...fromCodes].sort()) {
    source(code, '字段编码');
    const row = nameOf?.get(code) as { field_name: string | null } | undefined;
    if (row?.field_name) source(row.field_name, '字段名称');
  }
}

/**
 * Load a task-scoped inventory of identifiers that can occur in outbound context.
 * Missing optional domain tables mean that domain is unused in this installation;
 * SQL/schema errors in an existing table are fatal so an incomplete inventory can
 * never silently authorize a send.
 */
function buildInventory(taskId: number): IdentityInventory {
  const db = getDatabase();
  const key = activeHmacKey();
  const task = db.prepare(`SELECT task_code, task_name, process_code, plant_code
    FROM analysis_tasks WHERE id=?`).get(taskId) as ScopeTaskRow | undefined;
  if (!task) throw new OutboundIdentityProjectionError('无法读取任务标识清单，已阻断外发');

  const byValue = new Map<string, IdentityToken>();
  const priority: IdentityKind[] = [
    'field_code', 'task', 'process', 'plant', 'area_code', 'area_name', 'stage_code', 'stage_name',
    'unit_code', 'unit_name', 'node_id', 'node_code', 'material_code', 'material_name', 'material_batch',
    'supplier', 'product_code', 'product_name', 'field_name', 'field_alias', 'historian_tag', 'source_file', 'user_name',
    // 放大推演的起始级标识优先级最低：与目标级撞名时归目标级，行为不变。
    'scaleup_source',
  ];
  const priorityOf = (kind: IdentityKind) => priority.indexOf(kind);
  const add = (kind: IdentityKind, raw: unknown, label: string): void => {
    if (raw === null || raw === undefined) return;
    const original = String(raw).trim();
    const value = original.normalize('NFKC').trim();
    if (!value) return;
    const norm = normalized(value);
    const surfaces = [...new Set([value, original].filter(Boolean))];
    const token: IdentityToken = { value, normalized: norm, kind, alias: opaqueAlias(taskId, kind, value, key), label, surfaces };
    const current = byValue.get(norm);
    if (!current || priorityOf(kind) < priorityOf(current.kind)) {
      if (current) token.surfaces = [...new Set([...token.surfaces, ...current.surfaces])];
      byValue.set(norm, token);
    } else {
      current.surfaces = [...new Set([...current.surfaces, ...surfaces])];
    }
  };
  const rows = <T>(table: string, sql: string, ...params: unknown[]): T[] => {
    if (!tableExists(db, table)) return [];
    return db.prepare(sql).all(...params) as T[];
  };
  const builder: InventoryBuilder = { db, add, rows };

  collectScope(builder, { taskId, task, processCode: task.process_code, includeGlobals: true });
  for (const user of rows<{ username: string }>('users', 'SELECT username FROM users')) {
    add('user_name', user.username, '本地账号');
  }
  // 先登记起始级，保留与目标级碰撞时的原有优先级。
  collectScaleupSourceScope(builder, taskId);
  // Knowledge snippets can refer to equipment outside the task's own graph.
  // Register that equipment without overriding target or scale-up classifications.
  for (const node of rows<{ node_id: string; node_code: string | null; display_name: string | null }>('cp_graph_nodes',
    'SELECT node_id,node_code,display_name FROM cp_graph_nodes WHERE COALESCE(is_active,1)=1')) {
    for (const [kind, raw] of [['node_id', node.node_id], ['node_code', node.node_code], ['unit_name', node.display_name]] as const) {
      if (raw && !byValue.has(normalized(raw))) add(kind, raw, '图谱设备标识');
    }
  }
  const dictionaryFields = rows<{ field_name: string }>('field_dictionary',
    'SELECT DISTINCT field_name FROM field_dictionary WHERE field_name IS NOT NULL AND (process_code=? OR process_code IS NULL)', task.process_code);
  const equipmentNames = [...byValue.values()].filter(token => token.kind === 'unit_name' && token.normalized.length >= 2);
  for (const { field_name } of dictionaryFields) {
    const name = normalized(field_name);
    if (equipmentNames.some(token => name !== token.normalized && name.includes(token.normalized))) {
      add('field_name', field_name, '包含设备名称的字段');
    }
  }
  // DEF-3：经验正文、历史驳回与相似案例里的来源任务也属于本地标识。
  // 全库补齐清单，但不把已识别的目标级 / 起始级标识重分类成普通历史任务。
  for (const historical of rows<ScopeTaskRow>('analysis_tasks',
    'SELECT task_code,task_name,process_code,plant_code FROM analysis_tasks WHERE id != ?', taskId)) {
    if (!byValue.has(normalized(historical.task_code))) add('task', historical.task_code, '历史任务编码');
    if (!byValue.has(normalized(historical.task_name))) add('task', historical.task_name, '历史任务名称');
  }

  const longest = (token: IdentityToken): number => Math.max(...token.surfaces.map(surface => surface.length));
  const tokens = [...byValue.values()].sort((a, b) => longest(b) - longest(a) || a.normalized.localeCompare(b.normalized));
  return { taskId, tokens };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// V6.8 Z1 ⑩：标识边界只认字母/数字/下划线/连字符。此前把 . : / 也算作标识符的一部分，
// 规则段里的「fcc_riser_outlet_temp: …」「FCC-RXN-REGEN:」因紧跟冒号而既未被替换、
// 也未被出口扫描命中（装机外发预览实测原样出境）。替换与扫描必须共用同一边界。
function surfacePattern(surface: string, flags: string): RegExp {
  return /^[A-Za-z0-9_.:/-]+$/.test(surface)
    ? new RegExp(`(?<![A-Za-z0-9_-])${escapeRegExp(surface)}(?![A-Za-z0-9_-])`, flags)
    : new RegExp(escapeRegExp(surface), flags);
}

function replaceKnownTokens(text: string, inventory: IdentityInventory): string {
  let output = text;
  for (const token of inventory.tokens) {
    for (const surface of token.surfaces) {
      const pattern = surfacePattern(surface, 'gi');
      if (pattern.test(output)) {
        if (token.kind === 'field_code') ensureFieldAliasMapping(inventory.taskId, token.value, token.alias);
        output = output.replace(pattern, token.alias);
      }
    }
  }
  return output;
}

function fieldAlias(taskId: number, fieldCode: string): string {
  if (/^F_[A-F0-9]{20}$/i.test(fieldCode)) return fieldCode;
  const alias = opaqueAlias(taskId, 'field_code', fieldCode, activeHmacKey());
  ensureFieldAliasMapping(taskId, fieldCode, alias);
  return alias;
}

function isMessageRole(key: string, value: unknown): boolean {
  return key === 'role' && ['system', 'developer', 'user', 'assistant', 'tool', 'function'].includes(String(value));
}

function semanticTextValues(payload: unknown): string[] {
  let parsed = payload;
  if (typeof payload === 'string') {
    try { parsed = JSON.parse(payload); } catch { return [payload]; }
  }
  const strings: string[] = [];
  const visit = (value: unknown, key: string): void => {
    if (Array.isArray(value)) { value.forEach(item => visit(item, key)); return; }
    if (value && typeof value === 'object') {
      for (const [childKey, child] of Object.entries(value)) visit(child, childKey);
    } else if (typeof value === 'string' && !isMessageRole(key, value)) {
      strings.push(value);
    }
  };
  visit(parsed, '');
  return strings;
}

/** Project all identifier-bearing fields and free text in a payload. */
export function projectOutboundIdentityPayload<T>(taskId: number, payload: T): T {
  const inventory = buildInventory(taskId);
  const fieldKeys = new Set([...FIELD_CODE_KEYS, 'field_codes', 'target_field_codes', 'allowed_evidence_field_codes']);
  const visit = (value: unknown, key = ''): unknown => {
    if (Array.isArray(value)) return value.map(item => visit(item, key));
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([childKey, childValue]) => [childKey, visit(childValue, childKey)]));
    }
    if (typeof value !== 'string' || isMessageRole(key, value)) return value;
    if (fieldKeys.has(key)) return fieldAlias(taskId, value);
    return replaceKnownTokens(value, inventory);
  };
  try {
    return visit(JSON.parse(JSON.stringify(payload))) as T;
  } catch (error) {
    if (error instanceof OutboundIdentityProjectionError) throw error;
    throw new OutboundIdentityProjectionError('外发标识匿名化失败，已阻断外发');
  }
}

/** Replace task-scoped local identifiers in an outbound text block. */
export function projectOutboundIdentityText(taskId: number, text: string): string {
  if (!text) return text;
  return replaceKnownTokens(text, buildInventory(taskId));
}

/** Independent final egress scan. It reports local-only identity values for exact remediation. */
export function scanOutboundIdentityLeaks(taskId: number, payload: unknown): OutboundIdentityLeak[] {
  const inventory = buildInventory(taskId);
  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload);
  if (typeof serialized !== 'string') throw new OutboundIdentityProjectionError('无法序列化最终外发载荷，已阻断外发');
  const hits: OutboundIdentityLeak[] = [];
  const userText = inventory.tokens.some(token => token.kind === 'user_name') ? semanticTextValues(payload) : [];
  for (const token of inventory.tokens) {
    const text = token.kind === 'user_name' ? userText : [serialized];
    const hitSurface = token.surfaces.find(surface => {
      const pattern = surfacePattern(surface, 'i');
      return text.some(value => pattern.test(value));
    });
    if (hitSurface) hits.push({ kind: token.kind, value: hitSurface, label: token.label });
  }
  return hits;
}

export function assertNoOutboundIdentityLeaks(taskId: number, payload: unknown, route: 'direct' | 'cdp'): void {
  const hits = scanOutboundIdentityLeaks(taskId, payload);
  if (hits.length === 0) return;
  const details = [...new Map(hits.map(hit => [`${hit.kind}:${hit.value}`, hit])).values()]
    .map(hit => `${hit.label}「${hit.value}」`).join('、');
  throw new OutboundIdentityProjectionError(`${route === 'cdp' ? 'CDP 离线包' : '直连请求'}仍含本地标识：${details}`);
}

export function fieldAliasForClassification(taskId: number, fieldCode: string): string {
  if (/^F_[A-F0-9]{20}$/i.test(fieldCode)) return fieldCode;
  return opaqueAlias(taskId, 'field_code', fieldCode, activeHmacKey());
}

export function listOutboundIdentityMappings(taskId: number): Array<{
  kind: IdentityKind; label: string; local_value: string; outbound_value: string; policy: string;
}> {
  return buildInventory(taskId).tokens.map(token => ({
    kind: token.kind,
    label: token.label,
    local_value: token.value,
    outbound_value: token.alias,
    policy: token.kind === 'field_code' ? 'C1_TASK_SCOPED_HMAC_FIELD_ALIAS' : 'C1_TASK_SCOPED_HMAC_IDENTITY_ALIAS',
  }));
}

/**
 * V6.8 Z1 ⑳：把云端返回里的出境代号还原为本地标识（只在本机、返回之后使用）。
 *
 * 装机实测：专家决策页的可调字段/目标字段、建议正文的「约束」「风险」段仍是 F_…/FIELD_… 代号；
 * 更要紧的是数值还原与第二道规则校验都按真实字段编码匹配——字段还是代号时两者都落空，
 * 规则校验「通过」可能只是一个字段都没对上。故必须在数值还原（desensitizationPipeline.restore）之前调用。
 *
 * 整串恰为代号（结构化编码键）→ 还原为本地值（字段代号还原为字段编码）；
 * 自由文本里夹带的代号 → 字段代号还原为可读字段名，其余还原为本地名称。
 * 代号来源与出境时同一份清单（HMAC 可复算），外加本任务 FIELD_ALIAS 台账。
 */
export interface OutboundIdentityRestoreEntry {
  alias: string;
  canonical: string;
  readable: string;
}

export function captureOutboundIdentityRestoreEntries(taskId: number): OutboundIdentityRestoreEntry[] {
  const inventory = buildInventory(taskId);
  const db = getDatabase();
  const nameByCode = new Map<string, string>();
  const collectNames = (sql: string, ...params: unknown[]): void => {
    try {
      for (const row of db.prepare(sql).all(...params) as Array<{ code: string; name: string | null }>) {
        if (row.code && row.name && !nameByCode.has(row.code)) nameByCode.set(row.code, row.name);
      }
    } catch { /* 可选表缺失时只影响可读性，不影响编码还原 */ }
  };
  collectNames('SELECT field_code AS code, field_name AS name FROM task_process_metric_values WHERE task_id=?', taskId);
  collectNames('SELECT field_code AS code, field_name AS name FROM task_raw_material_metric_values WHERE task_id=?', taskId);
  collectNames('SELECT result_code AS code, result_name AS name FROM task_stage_result_values WHERE task_id=?', taskId);
  collectNames('SELECT field_code AS code, field_name AS name FROM task_product_result_values WHERE task_id=?', taskId);
  collectNames('SELECT field_code AS code, field_name AS name FROM field_dictionary');

  const structural = new Map<string, string>();
  const readable = new Map<string, string>();
  for (const token of inventory.tokens) {
    // 还原给本地看的用库里原文写法（⑰：NFKC 形式会把「℃」显示成「°C」）。
    const localText = token.surfaces.find(surface => surface !== token.value) ?? token.value;
    structural.set(token.alias, token.kind === 'field_code' ? token.value : localText);
    readable.set(token.alias, token.kind === 'field_code' ? (nameByCode.get(token.value) ?? token.value) : localText);
  }
  if (tableExists(db, 'task_field_mappings')) {
    for (const row of db.prepare(`SELECT original_field_code, desensitized_value FROM task_field_mappings
      WHERE task_id=? AND strategy_type='FIELD_ALIAS'`).all(taskId) as Array<{ original_field_code: string; desensitized_value: string }>) {
      if (!row.desensitized_value || structural.has(row.desensitized_value)) continue;
      structural.set(row.desensitized_value, row.original_field_code);
      readable.set(row.desensitized_value, nameByCode.get(row.original_field_code) ?? row.original_field_code);
    }
  }
  return [...structural].map(([alias, canonical]) => ({ alias, canonical, readable: readable.get(alias) ?? canonical }));
}

export function restoreOutboundIdentityPayload<T>(taskId: number, payload: T, snapshot?: readonly OutboundIdentityRestoreEntry[]): T {
  const entries = snapshot ?? captureOutboundIdentityRestoreEntries(taskId);
  const structural = new Map(entries.map(row => [row.alias, row.canonical]));
  const readable = new Map(entries.map(row => [row.alias, row.readable]));
  // \u2473-b\uff1a\u6309\u5df2\u77e5\u4ee3\u53f7\u505a\u7cbe\u786e\u5b50\u4e32\u66ff\u6362\uff08\u957f\u7684\u5148\u66ff\uff09\u3002\u6b64\u524d\u7528\u6b63\u5219\u731c\u4ee3\u53f7\u8d77\u70b9\uff0c\u524d\u7f00\u5141\u8bb8\u4e2d\u6587\uff0c
  // \u8d2a\u5a6a\u5339\u914d\u628a\u300c\u5355\u51437\u5bc6\u76f8\u6e29\u5ea6F_1677\u2026\u300d\u6574\u6bb5\u541e\u8fdb\u53bb\uff0c\u5728\u6e05\u5355\u91cc\u67e5\u4e0d\u5230\u800c\u539f\u6837\u6b8b\u7559\uff08\u88c5\u673a\u5b9e\u6d4b\uff09\u3002
  // \u4ee3\u53f7\u672c\u8eab\u662f\u968f\u673a\u5341\u516d\u8fdb\u5236\u4e32\uff0c\u4e0d\u4f1a\u4e0e\u6b63\u5e38\u6587\u5b57\u78b0\u649e\u3002
  const aliases = [...readable.keys()].sort((a, b) => b.length - a.length);
  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(visit);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, child]) => [key, visit(child)]));
    }
    if (typeof value !== 'string') return value;
    const whole = structural.get(value.trim());
    if (whole !== undefined) return whole;
    let out = value;
    for (const alias of aliases) {
      if (out.includes(alias)) out = out.replace(new RegExp(escapeRegExp(alias)+'(?![A-Za-z0-9_])','g'), () => readable.get(alias) as string);
    }
    return out;
  };
  return visit(JSON.parse(JSON.stringify(payload))) as T;
}
