/**
 * V6.0 Wave 1 · C1「数据血缘服务」（开发任务清单 C-01）。
 *
 * 追踪链路：原始数据 → 清洗 → 单位转换 → 聚合 → 批次绑定 → 模型输入 → 预测 → 建议。
 *
 * 落库表（v46 迁移已建，**本服务不建表、不改迁移**）：
 *   · `data_lineage_records`  —— 血缘节点（一条 = 一个"可追溯的数据事实"）
 *   · `data_transformations`  —— 血缘边（input_lineage_id → output_lineage_id）
 *   · `data_usage_links`      —— 消费链接（谁用了这条数据：task/econ_calc/model_run/recommendation/report）
 *
 * ⚠ **全局裁定 4（血缘粒度，违反即返工）**：
 *   · 时序数据（`TIMESERIES`）血缘记到 **import_batch × field_code 聚合级**——同一导入批次同一字段
 *     只有一行，重复调用只累加 pointCount，绝不逐点建行（SQLite 膨胀风险，见可行性报告 §4）；
 *   · **人工修正值 / 化验值 / 经济输入值** 记 **逐值级**——每个值一行，可逐值追责。
 *   本规则由 {@link GRANULARITY_BY_DATA_CLASS} 这一张显式映射表单点表达，
 *   {@link resolveGranularity} 是唯一裁决入口，改这里 = 改裁定，需重新评审。
 *
 * 与兄弟模块的边界：
 *   · `industrial-data-point.ts`（B1）定义四正交维度的**类型与校验**，本服务复用其枚举，不另立一套；
 *   · `data-point-repository.ts`（B1）是「一条数据点怎么落库」的窄接口；本服务是「血缘图怎么建、怎么走」，
 *     两者写同一张表且 envelope 结构兼容（本服务在 original_value_json 中多存 dataClass/granularity/pointCount，
 *     dpRepo 读回时忽略多余键，不冲突）。
 */
import crypto from 'crypto';
import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import {
  ACQUISITION_SOURCES,
  QUALITY_GRADES,
  VALUE_KINDS,
  VERIFICATION_STATUSES,
  type AcquisitionSource,
  type QualityGrade,
  type ValueKind,
  type VerificationStatus,
} from './industrial-data-point';

/**
 * 任务事实派生血缘节点的实体类型（由 `window-aggregate-lineage-service` 登记）。
 *
 * V6.7 J66：定义放在这里而不是登记方那边，是为了让本文件的 `resolveDrilldownEntity`
 * 能用同一个值把下钻合成键解析过去；登记方已依赖本文件，反向 import 会成环。
 * 登记方按同名转出，既有调用路径不变。
 */
export const WINDOW_AGGREGATE_ENTITY_TYPE = 'task_window_aggregate';

// ─────────────────────────────── 粒度裁定（全局裁定 4） ───────────────────────────────

/** 血缘数据类别（决定粒度的唯一输入）。 */
export const LINEAGE_DATA_CLASSES = [
  'TIMESERIES',        // 时序/历史库导入数据 → 聚合级
  'FILE_REPORT',       // 任务报表/模板文件值 → 逐值级
  'MANUAL_CORRECTION', // 人工修正值        → 逐值级
  'LAB_RESULT',        // 化验值            → 逐值级
  'ECONOMIC_INPUT',    // 经济输入值        → 逐值级
  'DERIVED',           // 变换产物（换算/聚合/推算输出，一次变换一行） → 逐值级
] as const;
export type LineageDataClass = (typeof LINEAGE_DATA_CLASSES)[number];

export const LINEAGE_GRANULARITIES = ['AGGREGATE', 'PER_VALUE'] as const;
export type LineageGranularity = (typeof LINEAGE_GRANULARITIES)[number];

/**
 * 全局裁定 4 的**代码化表达**：数据类别 → 血缘粒度。
 * 只有时序数据走聚合级（import_batch × field_code），其余一律逐值级。
 */
export const GRANULARITY_BY_DATA_CLASS: Record<LineageDataClass, LineageGranularity> = {
  TIMESERIES: 'AGGREGATE',
  FILE_REPORT: 'PER_VALUE',
  MANUAL_CORRECTION: 'PER_VALUE',
  LAB_RESULT: 'PER_VALUE',
  ECONOMIC_INPUT: 'PER_VALUE',
  DERIVED: 'PER_VALUE',
};

/** 粒度裁决唯一入口（全局裁定 4）。非法类别直接抛错，不做"默认逐值"兜底。 */
export function resolveGranularity(dataClass: LineageDataClass): LineageGranularity {
  const g = GRANULARITY_BY_DATA_CLASS[dataClass];
  if (!g) {
    throw new ProvenanceError(
      'PROVENANCE_INVALID_DATA_CLASS',
      `数据类别非法：${String(dataClass)}（应为 ${LINEAGE_DATA_CLASSES.join('/')} 之一）`,
    );
  }
  return g;
}

/** 聚合级血缘的实体类型（固定值，保证同批次同字段可被稳定命中）。 */
export const AGGREGATE_ENTITY_TYPE = 'import_batch';

/** 消费方类型白名单（DB 清单 §6.3）。 */
export const CONSUMER_TYPES = ['task', 'econ_calc', 'model_run', 'recommendation', 'report'] as const;
export type ConsumerType = (typeof CONSUMER_TYPES)[number];

// ─────────────────────────────── 错误与类型 ───────────────────────────────

export class ProvenanceError extends Error {
  readonly errorCode: string;
  constructor(errorCode: string, message: string) {
    super(message);
    this.name = 'ProvenanceError';
    this.errorCode = errorCode;
  }
}

export interface RecordOriginInput {
  /** 数据类别——决定血缘粒度（全局裁定 4）。 */
  dataClass: LineageDataClass;
  /** 逐值级必填；聚合级忽略（固定为 'import_batch'）。 */
  entityType?: string;
  /** 逐值级必填（例如 task_process_metric_values 行 id）；聚合级忽略（固定为 importBatchId）。 */
  entityId?: string;
  /** 字段字典编码；聚合级必填（聚合键的一半）。 */
  fieldCode?: string | null;

  valueKind: ValueKind;
  acquisitionSource: AcquisitionSource;
  verificationStatus: VerificationStatus;
  qualityGrade: QualityGrade;

  /** 原始业务系统类型（如 DCS_FILE_EXPORT / LIMS_FILE_EXPORT）；**禁止网络地址**。 */
  sourceSystem?: string | null;
  sourceTag?: string | null;
  sourceRecordId?: string | null;
  sourceFileSha256?: string | null;
  sourceLocator?: string | null;
  importBatchId?: number | null;
  sourceDeclaredBy?: string | null;
  sourceDeclaredAt?: string | null;
  verifiedBy?: string | null;
  verifiedAt?: string | null;
  verificationNote?: string | null;

  value?: unknown;
  originalValue?: unknown;
  unit?: string | null;
  timestamp?: string | null;
  qualityCode?: string | null;
  batchId?: string | null;
  version?: number;
}

export interface LineageRecordView {
  id: string;
  entityType: string;
  entityId: string;
  fieldCode: string | null;
  dataClass: LineageDataClass | null;
  granularity: LineageGranularity | null;
  /** 聚合级：本行代表的原始点数；逐值级恒为 1。 */
  pointCount: number;
  valueKind: ValueKind;
  acquisitionSource: AcquisitionSource;
  verificationStatus: VerificationStatus;
  qualityGrade: QualityGrade;
  sourceSystem: string | null;
  sourceTag: string | null;
  sourceRecordId: string | null;
  sourceFileSha256: string | null;
  sourceLocator: string | null;
  importBatchId: number | null;
  sourceDeclaredBy: string | null;
  sourceDeclaredAt: string | null;
  verifiedBy: string | null;
  verifiedAt: string | null;
  verificationNote: string | null;
  value: unknown;
  originalValue: unknown;
  unit: string | null;
  timestamp: string | null;
  qualityCode: string | null;
  batchId: string | null;
  version: number;
  createdAt: string;
}

export interface RecordTransformationInput {
  /** 上游血缘 id（可多个：多入一出的聚合/配比场景，按 DDL 每入一行）。 */
  inputLineageIds: string | string[];
  outputLineageId: string;
  /** 变换类型（unit_convert / aggregate / reconcile / manual_correction / model_predict …）。 */
  transformationType: string;
  formulaId?: string | null;
  parameters?: Record<string, unknown> | null;
  performedBy?: string | null;
  performedAt?: string | null;
}

export interface TransformationView {
  id: string;
  inputLineageId: string;
  outputLineageId: string;
  transformationType: string;
  formulaId: string | null;
  parameters: Record<string, unknown> | null;
  performedBy: string | null;
  performedAt: string;
}

export interface RecordConsumptionInput {
  lineageIds: string | string[];
  consumerType: ConsumerType;
  consumerId: string;
  purpose?: string | null;
}

export interface UsageLinkView {
  id: number;
  lineageId: string;
  consumerType: string;
  consumerId: string;
  purpose: string | null;
  createdAt: string;
}

export interface TraceOptions {
  /** 最大回溯/前推层数（防御环路与超深链，默认 20）。 */
  maxDepth?: number;
}

export interface TraceBackResult {
  target: LineageRecordView;
  /** 全部上游节点（不含 target），按发现顺序。 */
  ancestors: LineageRecordView[];
  /** 链路上的全部变换边。 */
  transformations: TransformationView[];
  /** 没有更上游的源头节点（真正的"原始来源"）。 */
  roots: LineageRecordView[];
  depth: number;
  truncated: boolean;
}

export interface TraceForwardResult {
  target: LineageRecordView;
  /** 全部下游节点（不含 target）。 */
  descendants: LineageRecordView[];
  transformations: TransformationView[];
  /** target 及全部下游节点的消费记录（谁用了它）。 */
  consumers: UsageLinkView[];
  depth: number;
  truncated: boolean;
}

// ─────────────────────────────── 内部工具 ───────────────────────────────

function db(explicit?: Database.Database): Database.Database {
  return explicit ?? getDatabase();
}

/** 来源字段里出现网络地址即判非法（DB 清单 §6.1：来源不得保存网络地址，离线取证口径）。 */
const NETWORK_ADDRESS_HINT = /(:\/\/)|(\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b)|(^opc\.?tcp)/i;

interface LineageEnvelope {
  dataClass?: LineageDataClass;
  granularity?: LineageGranularity;
  pointCount?: number;
  originalValue?: unknown;
  /** 与 data-point-repository 的 envelope 保持字段兼容（该模块读回时需要此键）。 */
  transformationHistory: unknown[];
}

function parseEnvelope(raw: unknown): LineageEnvelope {
  if (raw == null) return { transformationHistory: [] };
  try {
    const parsed = JSON.parse(String(raw)) as Partial<LineageEnvelope>;
    return { ...parsed, transformationHistory: parsed.transformationHistory ?? [] };
  } catch {
    return { transformationHistory: [] };
  }
}

function rowToView(row: Record<string, unknown>): LineageRecordView {
  const env = parseEnvelope(row.original_value_json);
  let value: unknown = null;
  try {
    value = row.current_value_json != null ? JSON.parse(String(row.current_value_json)) : null;
  } catch {
    value = row.current_value_json ?? null;
  }
  return {
    id: String(row.id),
    entityType: String(row.entity_type),
    entityId: String(row.entity_id),
    fieldCode: (row.field_code as string | null) ?? null,
    dataClass: env.dataClass ?? null,
    granularity: env.granularity ?? null,
    pointCount: Number(env.pointCount ?? 1),
    valueKind: row.value_kind as ValueKind,
    acquisitionSource: row.acquisition_source as AcquisitionSource,
    verificationStatus: row.verification_status as VerificationStatus,
    qualityGrade: row.quality_grade as QualityGrade,
    sourceSystem: (row.source_system as string | null) ?? null,
    sourceTag: (row.source_tag as string | null) ?? null,
    sourceRecordId: (row.source_record_id as string | null) ?? null,
    sourceFileSha256: (row.source_file_sha256 as string | null) ?? null,
    sourceLocator: (row.source_locator as string | null) ?? null,
    importBatchId: row.import_batch_id == null ? null : Number(row.import_batch_id),
    sourceDeclaredBy: (row.source_declared_by as string | null) ?? null,
    sourceDeclaredAt: (row.source_declared_at as string | null) ?? null,
    verifiedBy: (row.verified_by as string | null) ?? null,
    verifiedAt: (row.verified_at as string | null) ?? null,
    verificationNote: (row.verification_note as string | null) ?? null,
    value,
    originalValue: env.originalValue ?? null,
    unit: (row.unit as string | null) ?? null,
    timestamp: (row.timestamp as string | null) ?? null,
    qualityCode: (row.quality_code as string | null) ?? null,
    batchId: (row.batch_id as string | null) ?? null,
    version: Number(row.version ?? 1),
    createdAt: String(row.created_at ?? ''),
  };
}

function transformationRowToView(row: Record<string, unknown>): TransformationView {
  let parameters: Record<string, unknown> | null = null;
  try {
    parameters = row.parameters_json ? (JSON.parse(String(row.parameters_json)) as Record<string, unknown>) : null;
  } catch {
    parameters = null;
  }
  return {
    id: String(row.id),
    inputLineageId: String(row.input_lineage_id),
    outputLineageId: String(row.output_lineage_id),
    transformationType: String(row.transformation_type),
    formulaId: (row.formula_id as string | null) ?? null,
    parameters,
    performedBy: (row.performed_by as string | null) ?? null,
    performedAt: String(row.performed_at ?? ''),
  };
}

function getRecordRow(d: Database.Database, id: string): Record<string, unknown> | undefined {
  return d.prepare('SELECT * FROM data_lineage_records WHERE id = ?').get(id) as Record<string, unknown> | undefined;
}

/** 读一条血缘记录（不存在返回 null）。 */
export function getLineageRecord(id: string, database?: Database.Database): LineageRecordView | null {
  const row = getRecordRow(db(database), id);
  return row ? rowToView(row) : null;
}

/**
 * V6.7 J66：把**下钻用的合成实体键**解析成血缘表里真实登记的行。
 *
 * 缺陷背景（2026-09-19 阶段 7 C3 实测）：血缘表 2 410 行、六类实体
 * （`historian_sample` / `import_batch` / `task_window_aggregate` / `production_batch` /
 * `batch_process_window` / `material_lot`），而证据抽屉的**两个产品接入点**用的是
 * `task_field`（决策中心、经济中心按 `${taskId}::${field_code}` 下钻）与
 * `task_process_metric_value`（任务数据编辑器，传值表行 id）——
 * **这两类在血缘表里各 0 行**，两侧实体集合完全不相交。
 * 于是"从建议反查到原始导入行"在**建议那一端**就断了：抽屉一律显示「暂无血缘记录」，
 * 而血缘机制、traceBack/traceForward、抽屉渲染其实全都是活的（正向对照已证）。
 *
 * 映射依据：任务事实的血缘由 `window-aggregate-lineage-service` 登记，
 * 实体键是 `${taskId}:${source_kind}:${field_code}`（**单冒号三段**），
 * 一个 `task_field` 可能对应多个 source_kind，故按前缀 + field_code 取全部。
 *
 * ⚠ 解析不出来时**返回空**，绝不退化成"查全部"——那会让抽屉显示别的字段的血缘，
 * 比显示"暂无"危险得多。
 */
export function resolveDrilldownEntity(
  database: Database.Database,
  entityType: string,
  entityId: string,
): { entityType: string; taskId: number; fieldCode: string } | null {
  if (entityType === 'task_field') {
    // `${taskId}::${field_code}`——按**第一个双冒号**切，field_code 本身不含冒号。
    const at = entityId.indexOf('::');
    if (at <= 0) return null;
    const taskId = Number(entityId.slice(0, at));
    const fieldCode = entityId.slice(at + 2).trim();
    if (!Number.isSafeInteger(taskId) || taskId <= 0 || !fieldCode) return null;
    return { entityType: WINDOW_AGGREGATE_ENTITY_TYPE, taskId, fieldCode };
  }
  if (entityType === 'task_process_metric_value') {
    const rowId = Number(entityId);
    if (!Number.isSafeInteger(rowId) || rowId <= 0) return null;
    const hasTable = !!database.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_process_metric_values'",
    ).get();
    if (!hasTable) return null;
    const row = database.prepare(
      'SELECT task_id, field_code FROM task_process_metric_values WHERE id = ?',
    ).get(rowId) as { task_id: number | null; field_code: string | null } | undefined;
    if (!row || !row.task_id || !row.field_code) return null;
    return { entityType: WINDOW_AGGREGATE_ENTITY_TYPE, taskId: Number(row.task_id), fieldCode: String(row.field_code) };
  }
  return null;
}

/** 读某实体的全部血缘记录（C2 抽屉入口用）。 */
export function listLineageByEntity(
  entityType: string,
  entityId: string,
  database?: Database.Database,
): LineageRecordView[] {
  const d = db(database);
  const direct = d.prepare(
    'SELECT * FROM data_lineage_records WHERE entity_type = ? AND entity_id = ? ORDER BY created_at ASC, id ASC',
  ).all(entityType, entityId) as Array<Record<string, unknown>>;
  if (direct.length > 0) return direct.map(rowToView);

  // 直查为空时才解析合成键：真实体永远走上面那条，语义不变。
  const resolved = resolveDrilldownEntity(d, entityType, entityId);
  if (!resolved) return [];
  const rows = d.prepare(
    'SELECT * FROM data_lineage_records WHERE entity_type = ? AND field_code = ? AND entity_id LIKE ?'
    + ' ORDER BY created_at ASC, id ASC',
  ).all(resolved.entityType, resolved.fieldCode, `${resolved.taskId}:%`) as Array<Record<string, unknown>>;
  return rows.map(rowToView);
}

// ─────────────────────────────── ① recordOrigin ───────────────────────────────

function validateOrigin(input: RecordOriginInput, granularity: LineageGranularity): string[] {
  const errors: string[] = [];

  if (!VALUE_KINDS.includes(input.valueKind)) {
    errors.push(`valueKind 非法：${String(input.valueKind)}（应为 ${VALUE_KINDS.join('/')} 之一）`);
  }
  if (!ACQUISITION_SOURCES.includes(input.acquisitionSource)) {
    errors.push(`acquisitionSource 非法：${String(input.acquisitionSource)}（应为 ${ACQUISITION_SOURCES.join('/')} 之一）`);
  }
  if (!VERIFICATION_STATUSES.includes(input.verificationStatus)) {
    errors.push(`verificationStatus 非法：${String(input.verificationStatus)}（应为 ${VERIFICATION_STATUSES.join('/')} 之一）`);
  }
  if (!QUALITY_GRADES.includes(input.qualityGrade)) {
    errors.push(`qualityGrade 非法：${String(input.qualityGrade)}（应为 ${QUALITY_GRADES.join('/')} 之一）`);
  }

  // 粒度约束（全局裁定 4）
  if (granularity === 'AGGREGATE') {
    if (!Number.isInteger(input.importBatchId) || Number(input.importBatchId) <= 0) {
      errors.push('时序血缘为聚合级：importBatchId 必填（聚合键 = import_batch × field_code）');
    }
    if (!input.fieldCode) {
      errors.push('时序血缘为聚合级：fieldCode 必填（聚合键 = import_batch × field_code）');
    }
  } else {
    if (!input.entityType) errors.push('逐值级血缘：entityType 必填');
    if (!input.entityId) errors.push('逐值级血缘：entityId 必填');
  }

  // 来源证据约束（DB 清单 §6.1，与表级 CHECK 同口径，但先给人话错误）
  if (input.acquisitionSource === 'FILE') {
    const missing: string[] = [];
    if (!input.sourceSystem) missing.push('sourceSystem');
    if (!input.sourceFileSha256) missing.push('sourceFileSha256');
    if (!input.sourceLocator) missing.push('sourceLocator');
    if (!Number.isInteger(input.importBatchId) || Number(input.importBatchId) <= 0) missing.push('importBatchId');
    if (!input.sourceDeclaredBy) missing.push('sourceDeclaredBy');
    if (!input.sourceDeclaredAt) missing.push('sourceDeclaredAt');
    if (missing.length) errors.push(`文件来源（FILE）证据不完整，缺：${missing.join('、')}`);
  }
  if (input.acquisitionSource === 'MANUAL') {
    const missing: string[] = [];
    if (!input.verifiedBy) missing.push('verifiedBy');
    if (!input.verifiedAt) missing.push('verifiedAt');
    if (!input.verificationNote) missing.push('verificationNote');
    if (missing.length) errors.push(`人工来源（MANUAL）复核信息不完整，缺：${missing.join('、')}`);
  }
  if (input.sourceSystem && NETWORK_ADDRESS_HINT.test(input.sourceSystem)) {
    errors.push(`sourceSystem 不得保存网络地址：${input.sourceSystem}（离线取证口径，只记业务系统类型）`);
  }

  return errors;
}

/**
 * 记录一条"原始来源"血缘。
 *
 * 粒度按全局裁定 4 自动裁决：
 *  · `TIMESERIES` → 聚合级：同 (importBatchId, fieldCode) 只有一行，重复调用**复用同一行**并累加 pointCount；
 *  · 其余类别 → 逐值级：每次调用新建一行。
 *
 * @throws {ProvenanceError} 来源非法/证据不完整时阻断（不落库）。
 */
export function recordOrigin(input: RecordOriginInput, database?: Database.Database): LineageRecordView {
  const granularity = resolveGranularity(input.dataClass);
  const errors = validateOrigin(input, granularity);
  if (errors.length) {
    throw new ProvenanceError('PROVENANCE_INVALID_SOURCE', `血缘来源不合法：${errors.join('；')}`);
  }

  const d = db(database);
  const now = new Date().toISOString();
  const entityType = granularity === 'AGGREGATE' ? AGGREGATE_ENTITY_TYPE : String(input.entityType);
  const entityId = granularity === 'AGGREGATE' ? String(input.importBatchId) : String(input.entityId);

  // 聚合级：命中既有 (import_batch, field_code) 行则只累加计数，绝不逐点建行。
  if (granularity === 'AGGREGATE') {
    const existing = d.prepare(
      `SELECT * FROM data_lineage_records
       WHERE entity_type = ? AND entity_id = ? AND field_code = ?`,
    ).get(entityType, entityId, input.fieldCode) as Record<string, unknown> | undefined;
    if (existing) {
      const env = parseEnvelope(existing.original_value_json);
      env.dataClass = input.dataClass;
      env.granularity = granularity;
      env.pointCount = Number(env.pointCount ?? 1) + 1;
      d.prepare('UPDATE data_lineage_records SET original_value_json = ?, timestamp = COALESCE(?, timestamp) WHERE id = ?')
        .run(JSON.stringify(env), input.timestamp ?? null, existing.id);
      return rowToView(getRecordRow(d, String(existing.id)) as Record<string, unknown>);
    }
  }

  const id = crypto.randomUUID();
  const envelope: LineageEnvelope = {
    dataClass: input.dataClass,
    granularity,
    pointCount: 1,
    originalValue: input.originalValue ?? null,
    transformationHistory: [],
  };

  d.prepare(`
    INSERT INTO data_lineage_records (
      id, entity_type, entity_id, field_code,
      value_kind, acquisition_source, verification_status, quality_grade,
      source_system, source_tag, source_record_id, source_file_sha256, source_locator,
      import_batch_id, source_declared_by, source_declared_at,
      verified_by, verified_at, verification_note,
      original_value_json, current_value_json,
      unit, timestamp, quality_code, batch_id, version, created_at
    ) VALUES (
      @id, @entity_type, @entity_id, @field_code,
      @value_kind, @acquisition_source, @verification_status, @quality_grade,
      @source_system, @source_tag, @source_record_id, @source_file_sha256, @source_locator,
      @import_batch_id, @source_declared_by, @source_declared_at,
      @verified_by, @verified_at, @verification_note,
      @original_value_json, @current_value_json,
      @unit, @timestamp, @quality_code, @batch_id, @version, @created_at
    )
  `).run({
    id,
    entity_type: entityType,
    entity_id: entityId,
    field_code: input.fieldCode ?? null,
    value_kind: input.valueKind,
    acquisition_source: input.acquisitionSource,
    verification_status: input.verificationStatus,
    quality_grade: input.qualityGrade,
    source_system: input.sourceSystem ?? null,
    source_tag: input.sourceTag ?? null,
    source_record_id: input.sourceRecordId ?? null,
    source_file_sha256: input.sourceFileSha256 ?? null,
    source_locator: input.sourceLocator ?? null,
    import_batch_id: input.importBatchId ?? null,
    source_declared_by: input.sourceDeclaredBy ?? null,
    source_declared_at: input.sourceDeclaredAt ?? null,
    verified_by: input.verifiedBy ?? null,
    verified_at: input.verifiedAt ?? null,
    verification_note: input.verificationNote ?? null,
    original_value_json: JSON.stringify(envelope),
    current_value_json: JSON.stringify(input.value ?? null),
    unit: input.unit ?? null,
    timestamp: input.timestamp ?? null,
    quality_code: input.qualityCode ?? null,
    batch_id: input.batchId ?? null,
    version: input.version ?? 1,
    created_at: now,
  });

  return rowToView(getRecordRow(d, id) as Record<string, unknown>);
}

// ─────────────────────────────── ② recordTransformation ───────────────────────────────

/**
 * 记录一次数据变换（清洗/单位转换/聚合/协调/人工修正/模型预测……）。
 * 每个上游 id 落一行边（DDL 每行只有一个 input_lineage_id）。
 *
 * @returns 新建的变换边（按 inputLineageIds 顺序）。
 * @throws {ProvenanceError} 上下游血缘 id 不存在、或自环时阻断。
 */
export function recordTransformation(
  input: RecordTransformationInput,
  database?: Database.Database,
): TransformationView[] {
  const d = db(database);
  const inputs = (Array.isArray(input.inputLineageIds) ? input.inputLineageIds : [input.inputLineageIds])
    .map(s => String(s || '').trim())
    .filter(Boolean);

  if (!inputs.length) throw new ProvenanceError('PROVENANCE_INVALID_TRANSFORMATION', 'inputLineageIds 不能为空');
  if (!input.outputLineageId) throw new ProvenanceError('PROVENANCE_INVALID_TRANSFORMATION', 'outputLineageId 不能为空');
  if (!input.transformationType) throw new ProvenanceError('PROVENANCE_INVALID_TRANSFORMATION', 'transformationType 不能为空');
  if (inputs.includes(input.outputLineageId)) {
    throw new ProvenanceError('PROVENANCE_INVALID_TRANSFORMATION', '变换的输入与输出不能是同一条血缘（自环）');
  }
  if (!getRecordRow(d, input.outputLineageId)) {
    throw new ProvenanceError('PROVENANCE_UNKNOWN_LINEAGE', `输出血缘不存在：${input.outputLineageId}`);
  }
  for (const inId of inputs) {
    if (!getRecordRow(d, inId)) {
      throw new ProvenanceError('PROVENANCE_UNKNOWN_LINEAGE', `输入血缘不存在：${inId}`);
    }
  }

  const performedAt = input.performedAt ?? new Date().toISOString();
  const stmt = d.prepare(`
    INSERT INTO data_transformations (
      id, input_lineage_id, output_lineage_id, transformation_type,
      formula_id, parameters_json, performed_by, performed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const created: TransformationView[] = [];
  const tx = d.transaction(() => {
    for (const inId of inputs) {
      const id = crypto.randomUUID();
      stmt.run(
        id,
        inId,
        input.outputLineageId,
        input.transformationType,
        input.formulaId ?? null,
        input.parameters ? JSON.stringify(input.parameters) : null,
        input.performedBy ?? null,
        performedAt,
      );
      created.push({
        id,
        inputLineageId: inId,
        outputLineageId: input.outputLineageId,
        transformationType: input.transformationType,
        formulaId: input.formulaId ?? null,
        parameters: input.parameters ?? null,
        performedBy: input.performedBy ?? null,
        performedAt,
      });
    }
  });
  tx();
  return created;
}

// ─────────────────────────────── ③ recordConsumption ───────────────────────────────

/**
 * 记录"谁消费了这条数据"（任务/经济核算/模型运行/建议/报告）。
 * 同一 (lineageId, consumerType, consumerId, purpose) 幂等：已存在则复用不重复插。
 */
export function recordConsumption(
  input: RecordConsumptionInput,
  database?: Database.Database,
): UsageLinkView[] {
  const d = db(database);
  const ids = (Array.isArray(input.lineageIds) ? input.lineageIds : [input.lineageIds])
    .map(s => String(s || '').trim())
    .filter(Boolean);

  if (!ids.length) throw new ProvenanceError('PROVENANCE_INVALID_CONSUMPTION', 'lineageIds 不能为空');
  if (!CONSUMER_TYPES.includes(input.consumerType)) {
    throw new ProvenanceError(
      'PROVENANCE_INVALID_CONSUMER',
      `消费方类型非法：${String(input.consumerType)}（应为 ${CONSUMER_TYPES.join('/')} 之一）`,
    );
  }
  if (!input.consumerId) throw new ProvenanceError('PROVENANCE_INVALID_CONSUMPTION', 'consumerId 不能为空');
  for (const id of ids) {
    if (!getRecordRow(d, id)) {
      throw new ProvenanceError('PROVENANCE_UNKNOWN_LINEAGE', `血缘不存在：${id}`);
    }
  }

  const createdAt = new Date().toISOString();
  const purpose = input.purpose ?? null;
  const findStmt = d.prepare(`
    SELECT * FROM data_usage_links
    WHERE lineage_id = ? AND consumer_type = ? AND consumer_id = ?
      AND (purpose IS ? OR purpose = ?)
  `);
  const insStmt = d.prepare(`
    INSERT INTO data_usage_links (lineage_id, consumer_type, consumer_id, purpose, created_at)
    VALUES (?, ?, ?, ?, ?)
  `);
  const out: UsageLinkView[] = [];
  const tx = d.transaction(() => {
    for (const id of ids) {
      const hit = findStmt.get(id, input.consumerType, input.consumerId, purpose, purpose) as Record<string, unknown> | undefined;
      if (hit) {
        out.push(usageRowToView(hit));
        continue;
      }
      const info = insStmt.run(id, input.consumerType, input.consumerId, purpose, createdAt);
      out.push({
        id: Number(info.lastInsertRowid),
        lineageId: id,
        consumerType: input.consumerType,
        consumerId: input.consumerId,
        purpose,
        createdAt,
      });
    }
  });
  tx();
  return out;
}

function usageRowToView(row: Record<string, unknown>): UsageLinkView {
  return {
    id: Number(row.id),
    lineageId: String(row.lineage_id),
    consumerType: String(row.consumer_type),
    consumerId: String(row.consumer_id),
    purpose: (row.purpose as string | null) ?? null,
    createdAt: String(row.created_at ?? ''),
  };
}

// ─────────────────────────────── ④⑤ traceBack / traceForward ───────────────────────────────

const DEFAULT_MAX_DEPTH = 20;

function requireRecord(d: Database.Database, lineageId: string): LineageRecordView {
  const row = getRecordRow(d, lineageId);
  if (!row) throw new ProvenanceError('PROVENANCE_UNKNOWN_LINEAGE', `血缘不存在：${lineageId}`);
  return rowToView(row);
}

/**
 * 向上追溯：这条数据是**怎么来的**（经过哪些变换、最终源头是谁）。
 * BFS + visited 去环，超过 maxDepth 返回 truncated=true（不抛错，UI 显示"链路过深已截断"）。
 */
export function traceBack(lineageId: string, options?: TraceOptions, database?: Database.Database): TraceBackResult {
  const d = db(database);
  const target = requireRecord(d, lineageId);
  const maxDepth = options?.maxDepth ?? DEFAULT_MAX_DEPTH;

  const upStmt = d.prepare('SELECT * FROM data_transformations WHERE output_lineage_id = ? ORDER BY performed_at ASC, id ASC');
  const visited = new Set<string>([target.id]);
  const ancestors: LineageRecordView[] = [];
  const transformations: TransformationView[] = [];
  const rootIds = new Set<string>();

  let frontier = [target.id];
  let depth = 0;
  let truncated = false;

  while (frontier.length) {
    if (depth >= maxDepth) { truncated = true; break; }
    const next: string[] = [];
    for (const cur of frontier) {
      const edges = (upStmt.all(cur) as Array<Record<string, unknown>>).map(transformationRowToView);
      if (!edges.length) { if (cur !== target.id) rootIds.add(cur); continue; }
      for (const edge of edges) {
        transformations.push(edge);
        if (visited.has(edge.inputLineageId)) continue;
        visited.add(edge.inputLineageId);
        const row = getRecordRow(d, edge.inputLineageId);
        if (!row) continue; // 上游行已被清理：边保留、节点缺失，不阻断追溯
        ancestors.push(rowToView(row));
        next.push(edge.inputLineageId);
      }
    }
    if (!next.length) break;
    frontier = next;
    depth += 1;
  }

  const roots = ancestors.filter(a => rootIds.has(a.id));
  // 目标自身无上游时，源头就是它自己
  if (!ancestors.length) roots.push(target);

  return { target, ancestors, transformations, roots, depth, truncated };
}

/**
 * 向下前推：这条数据**影响了什么**（下游派生数据 + 消费它的任务/模型/经济核算/建议/报告）。
 * C-03 血缘影响分析的底座。
 */
export function traceForward(lineageId: string, options?: TraceOptions, database?: Database.Database): TraceForwardResult {
  const d = db(database);
  const target = requireRecord(d, lineageId);
  const maxDepth = options?.maxDepth ?? DEFAULT_MAX_DEPTH;

  const downStmt = d.prepare('SELECT * FROM data_transformations WHERE input_lineage_id = ? ORDER BY performed_at ASC, id ASC');
  const useStmt = d.prepare('SELECT * FROM data_usage_links WHERE lineage_id = ? ORDER BY id ASC');

  const visited = new Set<string>([target.id]);
  const descendants: LineageRecordView[] = [];
  const transformations: TransformationView[] = [];
  const consumers: UsageLinkView[] = (useStmt.all(target.id) as Array<Record<string, unknown>>).map(usageRowToView);

  let frontier = [target.id];
  let depth = 0;
  let truncated = false;

  while (frontier.length) {
    if (depth >= maxDepth) { truncated = true; break; }
    const next: string[] = [];
    for (const cur of frontier) {
      const edges = (downStmt.all(cur) as Array<Record<string, unknown>>).map(transformationRowToView);
      for (const edge of edges) {
        transformations.push(edge);
        if (visited.has(edge.outputLineageId)) continue;
        visited.add(edge.outputLineageId);
        const row = getRecordRow(d, edge.outputLineageId);
        if (!row) continue;
        descendants.push(rowToView(row));
        for (const u of useStmt.all(edge.outputLineageId) as Array<Record<string, unknown>>) {
          consumers.push(usageRowToView(u));
        }
        next.push(edge.outputLineageId);
      }
    }
    if (!next.length) break;
    frontier = next;
    depth += 1;
  }

  return { target, descendants, transformations, consumers, depth, truncated };
}
