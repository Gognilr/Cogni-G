import { getDatabase } from '../../main/database';
import { auditRepository } from '../../repositories/audit-repository';
import { protectedSettingsSecretService } from '../protected-settings-secret-service';

type IdentityKind =
  | 'task' | 'process' | 'plant' | 'area_code' | 'area_name' | 'stage_code' | 'stage_name'
  | 'unit_code' | 'unit_name' | 'node_id' | 'node_code' | 'material_code' | 'material_name'
  | 'material_batch' | 'supplier' | 'product_code' | 'product_name' | 'field_code'
  | 'field_name' | 'field_alias' | 'historian_tag';

interface IdentityToken {
  value: string;
  normalized: string;
  kind: IdentityKind;
  alias: string;
  /** A local-only label for blocking feedback and mutation tests. */
  label: string;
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
  field_alias: 'TAG', historian_tag: 'TAG',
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
    FROM analysis_tasks WHERE id=?`).get(taskId) as {
      task_code: string; task_name: string; process_code: string | null; plant_code: string | null;
    } | undefined;
  if (!task) throw new OutboundIdentityProjectionError('无法读取任务标识清单，已阻断外发');

  const byValue = new Map<string, IdentityToken>();
  const priority: IdentityKind[] = [
    'field_code', 'task', 'process', 'plant', 'area_code', 'area_name', 'stage_code', 'stage_name',
    'unit_code', 'unit_name', 'node_id', 'node_code', 'material_code', 'material_name', 'material_batch',
    'supplier', 'product_code', 'product_name', 'field_name', 'field_alias', 'historian_tag',
  ];
  const priorityOf = (kind: IdentityKind) => priority.indexOf(kind);
  const add = (kind: IdentityKind, raw: unknown, label: string): void => {
    if (raw === null || raw === undefined) return;
    const value = String(raw).normalize('NFKC').trim();
    if (!value) return;
    const norm = normalized(value);
    const token: IdentityToken = { value, normalized: norm, kind, alias: opaqueAlias(taskId, kind, value, key), label };
    const current = byValue.get(norm);
    if (!current || priorityOf(kind) < priorityOf(current.kind)) byValue.set(norm, token);
  };
  const rows = <T>(table: string, sql: string, ...params: unknown[]): T[] => {
    if (!tableExists(db, table)) return [];
    return db.prepare(sql).all(...params) as T[];
  };

  add('task', task.task_code, '任务编码');
  add('task', task.task_name, '任务名称');
  add('process', task.process_code, '工艺编码');
  add('plant', task.plant_code, '厂区编码');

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

  const dictionaryColumns = tableColumns(db, 'field_dictionary');
  if (dictionaryColumns.size > 0) {
    const dictionaryRows = db.prepare(`SELECT field_code,field_name${dictionaryColumns.has('aliases_json') ? ',aliases_json' : ',NULL AS aliases_json'}
      FROM field_dictionary${dictionaryColumns.has('process_code') ? ' WHERE process_code=? OR process_code IS NULL' : ''}`)
      .all(...(dictionaryColumns.has('process_code') ? [task.process_code] : [])) as Array<{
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

  for (const row of rows<{ tag_name: string; field_code: string }>(
    'historian_tag_mappings', `SELECT tag_name,field_code FROM historian_tag_mappings`,
  )) {
    add('historian_tag', row.tag_name, 'DCS 位号'); add('field_code', row.field_code, '字段编码');
  }
  const profileColumns = tableColumns(db, 'source_profile_mappings');
  if (profileColumns.size > 0) {
    if (!profileColumns.has('raw_tag') || !profileColumns.has('field_code') || !profileColumns.has('process_code')) {
      throw new OutboundIdentityProjectionError('来源档案位号清单结构无效，已阻断外发');
    }
    for (const row of db.prepare(`SELECT raw_tag,field_code FROM source_profile_mappings WHERE process_code=?`)
      .all(task.process_code) as Array<{ raw_tag: string; field_code: string }>) {
      add('historian_tag', row.raw_tag, '来源档案位号'); add('field_code', row.field_code, '字段编码');
    }
  }

  const graphColumns = tableColumns(db, 'cp_graph_nodes');
  if (graphColumns.size > 0) {
    const graphScope = graphColumns.has('process_code') && task.process_code
      ? ' AND (process_code=? OR process_code IS NULL)' : '';
    const graphParams = graphColumns.has('process_code') && task.process_code ? [task.process_code] : [];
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

  const tokens = [...byValue.values()].sort((a, b) => b.value.length - a.value.length || a.normalized.localeCompare(b.normalized));
  return { taskId, tokens };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function replaceKnownTokens(text: string, inventory: IdentityInventory): string {
  let output = text;
  for (const token of inventory.tokens) {
    const pattern = /^[A-Za-z0-9_.:/-]+$/.test(token.value)
      ? new RegExp(`(?<![A-Za-z0-9_.:/-])${escapeRegExp(token.value)}(?![A-Za-z0-9_.:/-])`, 'gi')
      : new RegExp(escapeRegExp(token.value), 'gi');
    if (pattern.test(output)) {
      if (token.kind === 'field_code') ensureFieldAliasMapping(inventory.taskId, token.value, token.alias);
      output = output.replace(pattern, token.alias);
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

/** Project all identifier-bearing fields and free text in a payload. */
export function projectOutboundIdentityPayload<T>(taskId: number, payload: T): T {
  const inventory = buildInventory(taskId);
  const fieldKeys = new Set([...FIELD_CODE_KEYS, 'field_codes', 'target_field_codes', 'allowed_evidence_field_codes']);
  const visit = (value: unknown, key = ''): unknown => {
    if (Array.isArray(value)) return value.map(item => visit(item, key));
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([childKey, childValue]) => [childKey, visit(childValue, childKey)]));
    }
    if (typeof value !== 'string') return value;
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
  for (const token of inventory.tokens) {
    const pattern = /^[A-Za-z0-9_.:/-]+$/.test(token.value)
      ? new RegExp(`(?<![A-Za-z0-9_.:/-])${escapeRegExp(token.value)}(?![A-Za-z0-9_.:/-])`, 'i')
      : new RegExp(escapeRegExp(token.value), 'i');
    if (pattern.test(serialized)) hits.push({ kind: token.kind, value: token.value, label: token.label });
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
