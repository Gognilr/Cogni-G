import { readColumnMappingChoices } from './column-mapping-choices';
import crypto from 'crypto';
import { semanticSha256Hex } from '../shared/contracts/canonical-hash';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import type {
  ApprovedControlledMappingTemplate,
  ApprovedControlledTemplateResolver,
  AutomaticAppliedMapping,
  AutomaticMappingCandidate,
  AutomaticMappingConflict,
  AutomaticMappingDecision,
  AutomaticMappingDisposition,
  AutomaticMappingEvidence,
  AutomaticMappingMethod,
  AutomaticMappingPlan,
  AutomaticMappingReasonCode,
  AutomaticMappingSourceProfileRef,
} from '../shared/types/automatic-mapping';
import { descriptionSimilarity, readTagListMappings, sameTagConversion, type TagListEntry } from './tag-list-registry';
import { industrialQuantityService } from './industrial-quantity-service';

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const MAX_COLUMNS = 5_000;
const MAX_SAMPLE_VALUES = 8;

const PreviewColumnSchema = z.object({
  raw_tag: z.string().trim().min(1).max(256),
  source_unit: z.string().trim().min(1).max(64).nullable().optional(),
  /** V6.9 I2：位号行下方描述行里这一列的描述（读法读出）；只用于给出候选，不作为确定性规则。 */
  description: z.string().trim().min(1).max(256).nullable().optional(),
  /** V6.9 I2：单位行里这一列写的单位；只作为建议与排序线索，不当成已确认的来源单位。 */
  declared_unit: z.string().trim().min(1).max(64).nullable().optional(),
  sample_values: z.array(z.union([
    z.string().max(512),
    z.number().finite(),
    z.boolean(),
    z.null(),
  ])).max(MAX_SAMPLE_VALUES).default([]),
}).strict();

export const AutomaticMappingPreviewSchema = z.object({
  file_name: z.string().trim().min(1).max(512),
  process_code: z.string().trim().min(1).max(128).regex(IDENTIFIER),
  adapter_kind: z.enum(['csv', 'excel', 'json', 'lims']),
  layout: z.enum(['wide', 'long', 'table']),
  sheet_name: z.string().trim().min(1).max(128).nullable().optional(),
  header_row: z.number().int().min(1).max(10_000),
  source_system_code: z.string().trim().min(1).max(128).regex(IDENTIFIER).optional(),
  plant_code: z.string().trim().min(1).max(128).regex(IDENTIFIER).nullable().optional(),
  unit_code: z.string().trim().min(1).max(128).regex(IDENTIFIER).nullable().optional(),
  headers: z.array(z.string().trim().min(1).max(256)).min(1).max(MAX_COLUMNS),
  /**
   * V6.8 S3-5：化验文件（lims / table）的待映射项是**数据行里的化验项目名**，不是表头。
   * 声明 'cell_value' 时放行「待映射列必须来自表头」这条校验；该入参只由主进程在解析同一份文件后构造，
   * 且只允许 lims 适配器使用（见下方校验）。表头指纹仍取自完整 header。
   */
  raw_tag_origin: z.literal('cell_value').optional(),
  columns: z.array(PreviewColumnSchema).min(1).max(MAX_COLUMNS),
}).strict().superRefine((value, ctx) => {
  if (value.raw_tag_origin === 'cell_value') {
    if (value.adapter_kind !== 'lims') {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['raw_tag_origin'], message: '只有化验文件的待映射项可以来自数据行' });
    }
    return;
  }
  const headers = new Set(value.headers.map(normalizeProfileExact));
  value.columns.forEach((column, index) => {
    if (!headers.has(normalizeProfileExact(column.raw_tag))) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['columns', index, 'raw_tag'],
        message: '待映射列必须来自同一次服务端解析得到的完整 header',
      });
    }
  });
});

export type AutomaticMappingPreview = z.infer<typeof AutomaticMappingPreviewSchema>;

interface SourceProfileRow {
  profile_id: string;
  version: number;
  process_code: string;
  source_system_code: string;
  source_system_name: string;
  plant_code: string | null;
  unit_code: string | null;
  file_name_regex: string;
  sheet_name: string | null;
  adapter_kind: 'csv' | 'excel' | 'json' | 'lims';
  layout: 'wide' | 'long' | 'table';
  header_row: number;
  header_fingerprint_sha256: string | null;
  current_mapping_revision: number;
  default_timezone?: string | null;
}

interface MappingRow {
  profile_id: string;
  profile_version: number;
  mapping_revision: number;
  process_code: string;
  raw_tag: string;
  raw_tag_normalized: string;
  field_code: string;
  scale_factor: number;
  offset_value: number;
  source_unit: string | null;
  target_unit: string | null;
}

interface FieldRow {
  field_code: string;
  field_name: string;
  unit: string | null;
  standard_field_type: string | null;
  process_code: string | null;
  aliases_json: string | null;
  safe_range_min?: number | null;
  safe_range_max?: number | null;
}

/**
 * V6.8 B3 补：位号前缀 → 物理量类别（ISA-5.1 首字母）。只用于给「按工艺字段排序的候选」打分，
 * 永远不直接决定映射——排在第一也需要操作员确认。
 */
type QuantityKind = 'temperature' | 'pressure' | 'flow' | 'level' | 'analysis' | 'power' | 'ratio';

function tagQuantityHint(rawTag: string): QuantityKind | null {
  const match = /^([A-Z]{1,4})[\s\-_.]?\d/.exec(rawTag.normalize('NFKC').trim().toUpperCase());
  if (!match) return null;
  const first = match[1][0];
  switch (first) {
    case 'T': return 'temperature';
    case 'P': return 'pressure';
    case 'F': return 'flow';
    case 'L': return 'level';
    case 'A': case 'D': return 'analysis';
    case 'J': return 'power';
    case 'C': return 'ratio';
    default: return null;
  }
}

const FLOW_UNITS = new Set(['t', 't/h', 'kg', 'kg/h', 'nm3', 'nm3/h', 'm3', 'm3/h', 'l/h']);
const POWER_UNITS = new Set(['kwh', 'kw', 'mwh', 'mw']);

function fieldQuantityKind(field: FieldRow): QuantityKind | 'unknown_dimensionless' | null {
  const type = (field.standard_field_type || '').trim().toLowerCase();
  if (type === 'temperature' || type === 'temperature_delta') return 'temperature';
  if (type === 'pressure') return 'pressure';
  if (type === 'flow' || type === 'mass_flow' || type === 'volume_flow') return 'flow';
  if (type === 'level') return 'level';
  if (type === 'density' || type === 'concentration' || type === 'composition') return 'analysis';
  const unit = normalizeUnitCode(field.unit);
  if (FLOW_UNITS.has(unit)) return 'flow';
  if (POWER_UNITS.has(unit)) return 'power';
  if (!unit && !type) return 'unknown_dimensionless';
  return null;
}

function hintMatchesField(hint: QuantityKind, kind: QuantityKind | 'unknown_dimensionless' | null): boolean {
  if (!kind) return false;
  if (kind === 'unknown_dimensionless') return hint === 'ratio' || hint === 'analysis';
  return hint === kind;
}

function numericMedian(values: ReadonlyArray<string | number | boolean | null>): number | null {
  const nums = values
    .map(value => typeof value === 'number' ? value : typeof value === 'string' ? Number.parseFloat(value) : Number.NaN)
    .filter(value => Number.isFinite(value))
    .sort((a, b) => a - b);
  if (nums.length === 0) return null;
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
}

/** true=中位数落在安全范围内；false=范围齐全但落在外面；null=字段没有完整范围或样本无数值。 */
function sampleWithinSafeRange(field: FieldRow, median: number | null): boolean | null {
  const min = typeof field.safe_range_min === 'number' ? field.safe_range_min : null;
  const max = typeof field.safe_range_max === 'number' ? field.safe_range_max : null;
  if (median === null || min === null || max === null) return null;
  return median >= min && median <= max;
}

function isDimensionlessField(field: FieldRow): boolean {
  return !normalizeUnitCode(field.unit) && !(field.standard_field_type || '').trim();
}

interface GraphNodeRow {
  node_id: string;
  display_name: string;
  node_code: string | null;
  process_code: string | null;
}

interface CandidateIndexEntry {
  field: FieldRow;
  method: 'NORMALIZED_TAG' | 'FIELD_NAME' | 'FIELD_ALIAS';
  matchedValue: string;
}

interface UnitMetadata {
  normalized: string;
  dimension: string | null;
  dimensionKey: string | null;
  registered: boolean;
}

interface DeterministicRule {
  method: 'APPROVED_PROFILE_EXACT' | 'APPROVED_TEMPLATE_EXACT';
  field_code: string;
  scale_factor: number;
  offset_value: number;
  source_unit: string | null;
  target_unit: string | null;
  template_id: string | null;
  template_version: number | null;
}

const REQUIRED_TABLES = [
  'source_profiles',
  'source_profile_mapping_revisions',
  'source_profile_mappings',
  'field_dictionary',
  'field_type_dimensions',
  'unit_conversions',
  'units',
  'cp_graph_nodes',
  'cp_graph_node_metrics',
] as const;

export class AutomaticMappingError extends Error {
  constructor(public readonly errorCode: string, message: string) {
    super(message);
    this.name = 'AutomaticMappingError';
  }
}

function issueMessage(error: z.ZodError): string {
  return error.issues.map(issue => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('；');
}

function normalizeProfileExact(value: string): string {
  return value.normalize('NFKC').trim().toUpperCase();
}

/** 与 industrial-quantity-service 的单位录入口径一致，但保持本服务无 Electron/database 全局初始化依赖。 */
function normalizeUnitCode(value: string | null | undefined): string {
  if (!value) return '';
  return String(value).trim().toLowerCase()
    .replace(/℃/g, 'c').replace(/℉/g, 'f').replace(/°/g, '')
    .replace(/²/g, '2').replace(/³/g, '3');
}

/**
 * 仅用于生成候选，不用于自动应用。吸收大小写、空白和常见位号分隔符漂移。
 */
export function normalizeMappingCandidateToken(value: string): string {
  return value.normalize('NFKC').trim().toUpperCase().replace(/[\s\-_.:/\\]+/gu, '');
}

/** V1.1 OPT-07：单行复合表头拆解结果（保留原表头文本，仅用于候选生成与单位提取，绝不越权自动应用）。 */
export interface DecomposedCompositeHeader {
  original: string;
  tag_prefix: string | null;
  name: string;
  extracted_unit: string | null;
  decomposed: boolean;
}

const KNOWN_UNIT_TOKENS = new Set([
  '%', 'wt%', 'vol%', 'mol%', 'ppm', 'ppb',
  '℃', '℉', '°c', '°f', 'c', 'f', 'k',
  'pa', 'kpa', 'mpa', 'gpa', 'bar', 'mbar', 'atm', 'mmhg', 'psi',
  't/h', 'kg/h', 'kg/s', 'g/s', 'g/h', 't/d', 'kg/d',
  'm3/h', 'm³/h', 'nm3/h', 'nm³/h', 'l/h', 'l/min', 'ml/min', 'm3/min', 'm³/min',
  'mg/l', 'mg/kg', 'ug/g', 'μg/g', 'g/l', 'g/cm3', 'g/cm³', 'kg/m3', 'kg/m³',
  'kw', 'mw', 'kwh', 'mwh', 'w', 'v', 'kv', 'a', 'ma', 'hz', 'khz',
  'rpm', 'r/min', 'mm', 'cm', 'm', 's', 'min', 'h', 'hr', 'd',
  't', 'kg', 'g', 'mg', 'm3', 'm³', 'nm3', 'nm³', 'l', 'ml',
  'ph', 'cp', 'cst', 'mpa·s', 'mpa*s', 'mm2/s', 'mm²/s', 'kj/kg', 'mj/kg', 'kj/h', 'mj/h',
]);

const SINGLE_LETTER_NON_UNITS = new Set(['a', 'b', 'c', 'd', 'e', 'i', 'n', 'o', 'p', 'q', 'r', 'x', 'y', 'z']);

function looksLikeEngineeringUnit(rawInner: string, isRegisteredUnit?: (unit: string) => boolean): boolean {
  const inner = rawInner.trim();
  if (!inner || inner.length > 24) return false;
  // 排除含中文的括号说明（如“反应温度(上段)”、“催化剂(甲)”）
  if (/[\u4e00-\u9fff]/u.test(inner)) return false;
  const lower = inner.normalize('NFKC').toLowerCase();
  if (isRegisteredUnit && isRegisteredUnit(inner)) {
    // 即使单字母在 DB 注册，也避免把“催化剂(A)”这类单字母编号误当安培，仅当不是常见编号字母或带符号时认作单位
    if (/^[A-Za-z]$/.test(inner) && SINGLE_LETTER_NON_UNITS.has(lower)) return false;
    return true;
  }
  if (KNOWN_UNIT_TOKENS.has(lower)) {
    if (/^[A-Za-z]$/.test(inner) && SINGLE_LETTER_NON_UNITS.has(lower)) return false;
    return true;
  }
  // 复合工程单位表达式（含斜杠/乘号/上标/百分号/温度符号，且不含中文）
  if (/^[℃℉°%]$/u.test(inner)) return true;
  if (/^[A-Za-zμµΩ%°℃℉][A-Za-z0-9²³/%·.*^_-]{1,20}$/u.test(inner) && /[/%·.*²³°℃℉]/u.test(inner)) {
    return true;
  }
  return false;
}

const TRAILING_BRACKET_UNIT_RE = /^(.*?)\s*(?:\(([^()]{1,24})\)|（([^（）]{1,24})）|\[([^\[\]]{1,24})\]|【([^【】]{1,24})】)\s*$/u;
const LEADING_TAG_WITH_NAME_RE = /^((?:[0-9]{1,4}[-_])?[A-Za-z]{1,6}[-_.]?\d{1,6}[A-Za-z0-9.-]*)\s*(?:[_:：\-/|]+|\s+)\s*(.+)$/u;
const PURE_TAG_RE = /^(?:[0-9]{1,4}[-_])?[A-Za-z]{1,6}[-_.]?\d{1,6}[A-Za-z0-9.-]*$/u;

/**
 * V1.1 OPT-07：拆解单行复合表头（如 `加热炉出口温度(℃)`、`TI-1001_塔顶压力(MPa)`、`反应压力 [kPa]`）。
 * 保留原始表头文本，剥离尾部括号单位与前导可信位号前缀；对纯位号或中文说明括号不做误拆。
 */
export function decomposeCompositeHeader(
  rawTag: string,
  isRegisteredUnit?: (unit: string) => boolean,
): DecomposedCompositeHeader {
  const original = String(rawTag ?? '');
  const trimmed = original.trim();
  if (!trimmed) {
    return { original, tag_prefix: null, name: '', extracted_unit: null, decomposed: false };
  }

  let body = trimmed;
  let extractedUnit: string | null = null;
  const bracketMatch = TRAILING_BRACKET_UNIT_RE.exec(trimmed);
  if (bracketMatch) {
    const candidateBody = (bracketMatch[1] ?? '').trim();
    const inner = (bracketMatch[2] ?? bracketMatch[3] ?? bracketMatch[4] ?? bracketMatch[5] ?? '').trim();
    if (candidateBody && looksLikeEngineeringUnit(inner, isRegisteredUnit)) {
      body = candidateBody;
      extractedUnit = inner;
    }
  }

  let tagPrefix: string | null = null;
  let name = body;
  const leadingMatch = LEADING_TAG_WITH_NAME_RE.exec(body);
  if (leadingMatch) {
    const prefix = leadingMatch[1].trim();
    const rest = leadingMatch[2].trim();
    // 仅当后缀含中文或至少 2 个字母（排除 TI-1001-A 等纯位号后缀）时才拆离前导位号
    const restLooksLikeName = /[\u4e00-\u9fff]/u.test(rest) || /[A-Za-z]{2,}/.test(rest);
    if (prefix && restLooksLikeName) {
      tagPrefix = prefix;
      name = rest;
    }
  } else if (extractedUnit && PURE_TAG_RE.test(body)) {
    // 例如 `TI-1001(℃)`：保留可信位号前缀用于优先精确匹配，同时带出提取到的单位
    tagPrefix = body;
    name = body;
  }

  const decomposed = extractedUnit !== null || tagPrefix !== null;
  return {
    original,
    tag_prefix: tagPrefix,
    name,
    extracted_unit: extractedUnit,
    decomposed,
  };
}

const UNBOUND_TOPOLOGY_NOTE = '未入图、跳过拓扑/物料衡算校核';

/**
 * 强指纹保留列顺序和重复列；仅执行 NFKC/trim，避免旧的排序签名把列重排视为同一模板。
 */
export function computeAutomaticMappingHeaderFingerprint(headers: string[]): string {
  const normalized = headers.map(header => String(header).normalize('NFKC').trim());
  // 裸摘要而非完整引用：`header_fingerprint_sha256` 列上有 length=64 且非十六进制字符禁入的 CHECK。
  return semanticSha256Hex('mapping.header-fingerprint', normalized);
}

function isSafeFileNameRegex(pattern: string): boolean {
  if (!pattern || pattern.length > 256) return false;
  if (/\(\?/.test(pattern) || /\\[1-9]/.test(pattern) || /\([^)]*[+*][^)]*\)[+*{]/.test(pattern)) return false;
  try {
    new RegExp(pattern, 'u');
    return true;
  } catch {
    return false;
  }
}

function aliasesOf(row: FieldRow): string[] {
  if (!row.aliases_json) return [];
  try {
    const parsed: unknown = JSON.parse(row.aliases_json);
    if (!Array.isArray(parsed) || parsed.some(item => typeof item !== 'string')) return [];
    return parsed.map(item => item.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

function dispositionRank(disposition: AutomaticMappingDisposition): number {
  return disposition === 'BLOCKED' ? 2 : disposition === 'NEEDS_CONFIRMATION' ? 1 : 0;
}

function overallDisposition(decisions: AutomaticMappingDecision[]): AutomaticMappingDisposition {
  return decisions.reduce<AutomaticMappingDisposition>(
    (worst, decision) => dispositionRank(decision.disposition) > dispositionRank(worst)
      ? decision.disposition
      : worst,
    'AUTO_APPLY',
  );
}

function reasonMessage(code: AutomaticMappingReasonCode): string {
  const messages: Record<AutomaticMappingReasonCode, string> = {
    APPROVED_PROFILE_EXACT: '命中已审批来源档案的当前精确映射，可自动应用',
    APPROVED_TEMPLATE_EXACT: '命中已审批受控模板的精确映射，可自动应用',
    NAME_OR_ALIAS_CANDIDATE: '名称、位号或别名只构成候选，需要人工确认',
    PROCESS_FIELD_RANKED_CANDIDATE: '表头与字段名称无直接对应；已按位号类别与样本值范围列出本工艺字段候选，需要人工确认',
    TAG_LIST_CANDIDATE: '工厂位号表登记了这个位号的对应参数与单位，已预先填好，确认一次后同格式报表自动复用',
    TAG_LIST_CONFLICT: '工厂位号表与这份报表此前确认的对应不一致，系统不替你选，需要核对后撤销错的一方',
    NO_CANDIDATE_FIELD: '本工艺字段字典中没有可选的候选字段，需要管理员先补充字段定义',
    IGNORED_BY_OPERATOR: '操作员已确认该列不导入，本次按忽略处理',
    SOURCE_PROFILE_NOT_MATCHED: '没有命中已审批来源档案，不能自动决定来源作用域',
    SOURCE_PROFILE_AMBIGUOUS: '命中多个已审批来源档案，必须先确认来源',
    SOURCE_PROFILE_STRONG_FINGERPRINT_REQUIRED: '来源档案缺少与当前表头一致的强指纹，不能自动应用',
    DETERMINISTIC_RULE_CONFLICT: '来源档案精确映射与受控模板精确映射冲突',
    DUPLICATE_RAW_TAG: '文件中存在重复位号或重复列，不能确定唯一来源列',
    AMBIGUOUS_MATCH: '同一来源列对应多个候选字段，必须阻断后人工处理',
    UNMAPPED_TAG: '没有找到可解释候选，需要管理员配置系统真相',
    TARGET_FIELD_NOT_FOUND: '确定性规则指向不存在的字段',
    UNIT_CONFLICT: '来源单位与受控规则或目标字段单位不兼容',
    DIMENSION_CONFLICT: '来源单位量纲与目标字段量纲不一致',
    PROCESS_CONFLICT: '候选字段属于其他工艺',
    UNBOUND_FIELD: '候选字段尚未绑定当前工艺图谱',
  };
  return messages[code];
}

function evidence(
  kind: AutomaticMappingEvidence['kind'],
  summary: string,
  value?: AutomaticMappingEvidence['value'],
  reference?: string | null,
): AutomaticMappingEvidence {
  return { kind, summary, ...(value !== undefined ? { value } : {}), ...(reference !== undefined ? { reference } : {}) };
}

export class AutomaticMappingDecisionService {
  constructor(
    private readonly database: Database.Database,
    private readonly templateResolver?: ApprovedControlledTemplateResolver,
  ) {
    if (!database) throw new AutomaticMappingError('AUTOMAP_SCHEMA_NOT_READY', '未提供数据库连接');
  }

  /**
   * V6.9 I3b（R34）：「改一列对应」的候选——本工艺全部无冲突字段按线索排序（与首次确认的排序候选同一套），
   * 不受来源档案既有规则、位号表或别名命中影响（那些只给一个候选，改对应时操作员要能看到全部可选字段）。
   */
  changeCandidates(column: AutomaticMappingPreview['columns'][number], processCode: string): AutomaticMappingDecision {
    this.assertSchema();
    const parsed = PreviewColumnSchema.parse(column);
    return this.rankedOrNoCandidate(parsed, processCode, this.readFields(), this.readGraphNodes());
  }

  buildPlan(raw: unknown, options: { operatorConfirmation?: boolean } = {}): AutomaticMappingPlan {
    this.assertSchema();
    const parsed = AutomaticMappingPreviewSchema.safeParse(raw);
    if (!parsed.success) {
      throw new AutomaticMappingError('AUTOMAP_INPUT_INVALID', issueMessage(parsed.error));
    }
    const input = parsed.data;
    const headers = input.headers;
    const headerFingerprint = computeAutomaticMappingHeaderFingerprint(headers);
    const operatorConfirmation = options.operatorConfirmation === true;
    const profileMatch = this.matchSourceProfile(input, headerFingerprint, operatorConfirmation);
    const fields = this.readFields();
    const fieldCandidateIndex = this.buildFieldCandidateIndex(fields);
    const graphNodesByField = this.readGraphNodes();
    const selectedProfile = profileMatch.selected;
    const mappings = selectedProfile ? this.readCurrentMappings(selectedProfile) : [];
    const exactByTag = new Map(mappings.map(mapping => [mapping.raw_tag_normalized, mapping]));
    const ignoredTags = selectedProfile && operatorConfirmation ? this.readIgnoredTags(selectedProfile) : new Set<string>();
    const template = selectedProfile
      ? this.resolveControlledTemplate(selectedProfile, input, headerFingerprint)
      : null;
    const templateByHeader = this.indexTemplate(template);
    const columnChoices = selectedProfile
      ? readColumnMappingChoices(this.database, selectedProfile.profile_id, selectedProfile.version, selectedProfile.current_mapping_revision)
      : new Map();
    const duplicateTags = this.duplicateRawTags(headers);
    // V6.9 I2 / R30：本工艺工厂位号表（化验文件的待映射项是化验项目名，不按位号表）
    const tagList: Map<string, TagListEntry> = input.adapter_kind === 'lims'
      ? new Map<string, TagListEntry>()
      : readTagListMappings(this.database, input.process_code);

    const decisions = input.columns.map(column => this.decideColumn({
      input,
      column,
      selectedProfile,
      profileReason: profileMatch.reason,
      exactRule: exactByTag.get(normalizeProfileExact(column.raw_tag)) ?? null,
      controlledTemplate: template,
      templateRule: columnChoices.has(normalizeProfileExact(column.raw_tag)) ? null : templateByHeader.get(column.raw_tag.normalize('NFKC').trim()) ?? null,
      duplicate: duplicateTags.has(normalizeProfileExact(column.raw_tag)),
      fields,
      fieldCandidateIndex,
      graphNodesByField,
      operatorConfirmation,
      ignored: columnChoices.get(normalizeProfileExact(column.raw_tag)) === 'IGNORED' || ignoredTags.has(normalizeProfileExact(column.raw_tag)),
      deferred: columnChoices.get(normalizeProfileExact(column.raw_tag)) === 'DEFERRED',
      tagEntry: tagList.get(normalizeProfileExact(column.raw_tag)) ?? null,
    }));

    const autoApply = decisions.filter(decision => decision.disposition === 'AUTO_APPLY').length;
    const needsConfirmation = decisions.filter(decision => decision.disposition === 'NEEDS_CONFIRMATION').length;
    const blocked = decisions.filter(decision => decision.disposition === 'BLOCKED').length;
    const ignored = decisions.filter(decision => decision.disposition === 'IGNORED').length;
    return {
      local_only: true,
      tag_list_active: tagList.size > 0,
      header_fingerprint_sha256: headerFingerprint,
      source_profile: selectedProfile ? this.profileRef(selectedProfile) : null,
      source_profile_candidates: profileMatch.candidates.map(candidate => ({
        profile_id: candidate.profile_id,
        version: candidate.version,
        source_system_code: candidate.source_system_code,
        source_system_name: candidate.source_system_name,
      })),
      controlled_template: template
        ? { template_id: template.template_id, template_version: template.template_version }
        : null,
      decisions,
      summary: {
        total: decisions.length,
        auto_apply: autoApply,
        needs_confirmation: needsConfirmation,
        blocked,
        ignored,
        disposition: overallDisposition(decisions),
      },
    };
  }

  private assertSchema(): void {
    const missing = REQUIRED_TABLES.filter(table =>
      !this.database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
    if (missing.length > 0) {
      throw new AutomaticMappingError('AUTOMAP_SCHEMA_NOT_READY', `自动映射 schema 未就绪：${missing.join(', ')}`);
    }
  }

  private profileRef(row: SourceProfileRow): AutomaticMappingSourceProfileRef {
    return {
      profile_id: row.profile_id,
      version: row.version,
      process_code: row.process_code,
      source_system_code: row.source_system_code,
      source_system_name: row.source_system_name,
      current_mapping_revision: row.current_mapping_revision,
      header_fingerprint_sha256: row.header_fingerprint_sha256,
      ...(row.default_timezone ? { default_timezone: row.default_timezone } : {}),
    };
  }

  private matchSourceProfile(
    input: AutomaticMappingPreview,
    headerFingerprint: string,
    operatorConfirmation: boolean,
  ): {
    selected: SourceProfileRow | null;
    candidates: SourceProfileRow[];
    reason: 'MATCHED' | 'NO_MATCH' | 'AMBIGUOUS' | 'FINGERPRINT_REQUIRED';
  } {
    const hasTimezone = (this.database.prepare('PRAGMA table_info(source_profiles)').all() as Array<{ name: string }>)
      .some(column => column.name === 'default_timezone');
    const rows = this.database.prepare(`SELECT profile_id, version, process_code, source_system_code,
      source_system_name, plant_code, unit_code, file_name_regex, sheet_name, adapter_kind, layout,
      header_row, header_fingerprint_sha256, current_mapping_revision,
      ${hasTimezone ? 'default_timezone' : 'NULL AS default_timezone'}
      FROM source_profiles
      WHERE status='approved' AND process_code=? AND adapter_kind=? AND layout=?
      ORDER BY profile_id, version DESC`).all(
      input.process_code, input.adapter_kind, input.layout,
    ) as SourceProfileRow[];
    const metadataMatches = rows.filter(row => {
      if (!isSafeFileNameRegex(row.file_name_regex)) {
        throw new AutomaticMappingError(
          'AUTOMAP_PROFILE_CORRUPT',
          `来源档案 ${row.profile_id}@${row.version} 含不安全文件名规则`,
        );
      }
      if (!new RegExp(row.file_name_regex, 'u').test(input.file_name)) return false;
      if (row.sheet_name !== null && row.sheet_name !== (input.sheet_name ?? null)) return false;
      if (row.header_row !== input.header_row) return false;
      if (input.source_system_code && row.source_system_code !== input.source_system_code) return false;
      if (input.plant_code !== undefined && row.plant_code !== (input.plant_code ?? null)) return false;
      if (input.unit_code !== undefined && row.unit_code !== (input.unit_code ?? null)) return false;
      return true;
    });
    if (metadataMatches.length === 0) {
      return { selected: null, candidates: [], reason: 'NO_MATCH' };
    }
    const strongMatches = metadataMatches.filter(row =>
      row.header_fingerprint_sha256 !== null
      && row.header_fingerprint_sha256.toLowerCase() === headerFingerprint);
    if (strongMatches.length === 1) {
      return { selected: strongMatches[0], candidates: strongMatches, reason: 'MATCHED' };
    }
    if (strongMatches.length > 1) {
      return { selected: null, candidates: strongMatches, reason: 'AMBIGUOUS' };
    }
    if (operatorConfirmation && metadataMatches.length === 1) {
      // A changed fingerprint may add or remove columns. Reuse the unique source scope so exact
      // known headers remain automatic; only new headers return as confirmation candidates.
      return { selected: metadataMatches[0], candidates: metadataMatches, reason: 'MATCHED' };
    }
    if (operatorConfirmation && metadataMatches.length > 1) {
      return { selected: null, candidates: metadataMatches, reason: 'AMBIGUOUS' };
    }
    return { selected: null, candidates: metadataMatches, reason: 'FINGERPRINT_REQUIRED' };
  }

  private readCurrentMappings(profile: SourceProfileRow): MappingRow[] {
    if (profile.current_mapping_revision <= 0) return [];
    const revision = this.database.prepare(`SELECT status
      FROM source_profile_mapping_revisions
      WHERE profile_id=? AND profile_version=? AND mapping_revision=?`).get(
      profile.profile_id, profile.version, profile.current_mapping_revision,
    ) as { status: string } | undefined;
    if (!revision || revision.status !== 'approved') {
      throw new AutomaticMappingError(
        'AUTOMAP_PROFILE_CORRUPT',
        `来源档案 ${profile.profile_id}@${profile.version} 的当前映射 revision 未审批或不存在`,
      );
    }
    return this.database.prepare(`SELECT profile_id, profile_version, mapping_revision, process_code,
      raw_tag, raw_tag_normalized, field_code, scale_factor, offset_value, source_unit, target_unit
      FROM source_profile_mappings
      WHERE profile_id=? AND profile_version=? AND mapping_revision=?
      ORDER BY raw_tag_normalized`).all(
      profile.profile_id, profile.version, profile.current_mapping_revision,
    ) as MappingRow[];
  }

  private resolveControlledTemplate(
    profile: SourceProfileRow,
    input: AutomaticMappingPreview,
    headerFingerprint: string,
  ): ApprovedControlledMappingTemplate | null {
    if (!this.templateResolver) return null;
    const template = this.templateResolver.resolve({
      profile_id: profile.profile_id,
      profile_version: profile.version,
      process_code: input.process_code,
      header_fingerprint_sha256: headerFingerprint,
      headers: input.headers,
    });
    if (!template) return null;
    if (template.status !== 'approved'
      || template.profile_id !== profile.profile_id
      || template.profile_version !== profile.version
      || template.process_code !== input.process_code
      || template.header_fingerprint_sha256.toLowerCase() !== headerFingerprint) {
      throw new AutomaticMappingError(
        'AUTOMAP_TEMPLATE_NOT_CONTROLLED',
        '模板缺少已审批状态，或来源档案、工艺、强指纹与当前预览不一致',
      );
    }
    if (!Number.isInteger(template.template_version) || template.template_version <= 0) {
      throw new AutomaticMappingError('AUTOMAP_TEMPLATE_NOT_CONTROLLED', '模板版本无效');
    }
    for (const mapping of template.mappings) {
      if (!mapping.source_header.trim()
        || !mapping.field_code.trim()
        || !Number.isFinite(mapping.scale_factor)
        || !Number.isFinite(mapping.offset_value)) {
        throw new AutomaticMappingError('AUTOMAP_TEMPLATE_NOT_CONTROLLED', '模板包含无效映射');
      }
    }
    return template;
  }

  private indexTemplate(
    template: ApprovedControlledMappingTemplate | null,
  ): Map<string, ApprovedControlledMappingTemplate['mappings'][number]> {
    const indexed = new Map<string, ApprovedControlledMappingTemplate['mappings'][number]>();
    if (!template) return indexed;
    for (const mapping of template.mappings) {
      const key = mapping.source_header.normalize('NFKC').trim();
      if (indexed.has(key)) {
        throw new AutomaticMappingError(
          'AUTOMAP_TEMPLATE_NOT_CONTROLLED',
          `受控模板对来源列 ${mapping.source_header} 定义了一对多映射`,
        );
      }
      indexed.set(key, mapping);
    }
    return indexed;
  }

  private duplicateRawTags(headers: string[]): Set<string> {
    const seen = new Set<string>();
    const duplicate = new Set<string>();
    for (const header of headers) {
      const normalized = normalizeProfileExact(header);
      if (seen.has(normalized)) duplicate.add(normalized);
      seen.add(normalized);
    }
    return duplicate;
  }

  private readFields(): FieldRow[] {
    // 安全范围只是排序线索：精简/旧 schema 缺这两列时按「无范围」处理，不因可选辅助列缺失而整体失败。
    const columns = new Set((this.database.prepare("PRAGMA table_info(field_dictionary)").all() as Array<{ name: string }>).map(row => row.name));
    const rangeCols = columns.has('safe_range_min') && columns.has('safe_range_max')
      ? 'safe_range_min, safe_range_max'
      : 'NULL AS safe_range_min, NULL AS safe_range_max';
    return this.database.prepare(`SELECT field_code, field_name, unit, standard_field_type,
      process_code, aliases_json, ${rangeCols}
      FROM field_dictionary
      ORDER BY field_code`).all() as FieldRow[];
  }

  private decideColumn(context: {
    input: AutomaticMappingPreview;
    column: AutomaticMappingPreview['columns'][number];
    selectedProfile: SourceProfileRow | null;
    profileReason: 'MATCHED' | 'NO_MATCH' | 'AMBIGUOUS' | 'FINGERPRINT_REQUIRED';
    exactRule: MappingRow | null;
    controlledTemplate: ApprovedControlledMappingTemplate | null;
    templateRule: ApprovedControlledMappingTemplate['mappings'][number] | null;
    duplicate: boolean;
    fields: FieldRow[];
    fieldCandidateIndex: Map<string, CandidateIndexEntry[]>;
    graphNodesByField: Map<string, GraphNodeRow[]>;
    operatorConfirmation: boolean;
    /** 该列在当前来源档案映射版本上被操作员明确忽略（仅操作员确认模式读取）。 */
    ignored?: boolean;
    deferred?: boolean;
    /** V6.9 I2：本工艺工厂位号表对这个位号登记的对应。 */
    tagEntry?: TagListEntry | null;
  }): AutomaticMappingDecision {
    const { input, column, selectedProfile, exactRule, templateRule, fields } = context;
    const suggestions = this.candidateFields(
      column,
      input.process_code,
      context.fieldCandidateIndex,
      context.graphNodesByField,
      context.operatorConfirmation,
    );
    const decomposed = this.decomposeHeader(column.raw_tag);
    if (!selectedProfile) {
      if (context.operatorConfirmation && context.duplicate) {
        return this.blockedDecision(column, suggestions, 'DUPLICATE_RAW_TAG', [
          evidence('RAW_TAG', '规范化后存在重复来源列', normalizeProfileExact(column.raw_tag)),
        ]);
      }
      if (context.operatorConfirmation && context.profileReason === 'NO_MATCH') {
        // V6.9 I2：位号表登记过的位号——候选与单位预先填好，不再让人在全工艺字段里挑
        if (context.tagEntry) {
          return this.tagListDecision(column, input.process_code, fields, context.graphNodesByField, context.tagEntry, true);
        }
        const safeCandidates = suggestions.filter(candidate => candidate.conflicts.length === 0);
        if (safeCandidates.length > 0) {
          return {
            raw_tag: column.raw_tag,
            source_unit: column.source_unit ?? null,
            method: safeCandidates[0].method,
            reason: { code: 'NAME_OR_ALIAS_CANDIDATE', message: reasonMessage('NAME_OR_ALIAS_CANDIDATE') },
            evidence: safeCandidates.flatMap(candidate => candidate.evidence),
            candidates: safeCandidates,
            disposition: 'NEEDS_CONFIRMATION',
            applied_mapping: null,
          };
        }
        // OPT-03 安全边界：表头精确命中跨工艺字段且本工艺无安全同名候选时，严格阻断 PROCESS_CONFLICT，绝不跨工艺串字段
        if (suggestions.length > 0 && suggestions.every(candidate => candidate.conflicts.some(c => c.code === 'PROCESS_CONFLICT'))) {
          return this.blockedDecision(
            column,
            suggestions,
            'PROCESS_CONFLICT',
            suggestions.flatMap(candidate => candidate.evidence),
            suggestions[0].method,
          );
        }
        // V6.8 B3 补：真实 DCS 表头是位号（TI-1001），与字段名/别名对不上是常态。此前这里直接落回
        // 「未匹配来源档案」阻断，操作员被引去登记来源——R3「首次点选确认」对真实报表不可达。
        return this.rankedOrNoCandidate(column, input.process_code, fields, context.graphNodesByField);
      }
      const code: AutomaticMappingReasonCode = context.profileReason === 'AMBIGUOUS'
        ? 'SOURCE_PROFILE_AMBIGUOUS'
        : context.profileReason === 'FINGERPRINT_REQUIRED'
          ? 'SOURCE_PROFILE_STRONG_FINGERPRINT_REQUIRED'
          : 'SOURCE_PROFILE_NOT_MATCHED';
      return this.blockedDecision(column, suggestions, code, [
        evidence('SOURCE_PROFILE', reasonMessage(code)),
      ]);
    }
    if (context.duplicate) {
      return this.blockedDecision(column, suggestions, 'DUPLICATE_RAW_TAG', [
        evidence('RAW_TAG', '规范化后存在重复来源列', normalizeProfileExact(column.raw_tag)),
      ]);
    }

    if (context.deferred) return this.rankedOrNoCandidate(column, input.process_code, fields, context.graphNodesByField);
    const profileRule = exactRule ? this.ruleFromProfile(exactRule) : null;
    const controlledTemplateRule = templateRule && context.controlledTemplate
      ? this.ruleFromTemplate(templateRule, context.controlledTemplate)
      : null;
    if (profileRule && controlledTemplateRule && !this.sameRule(profileRule, controlledTemplateRule)) {
      const candidates = this.uniqueCandidates([
        this.candidateForRule(
          profileRule,
          column,
          input.process_code,
          fields,
          context.graphNodesByField,
        ),
        this.candidateForRule(
          controlledTemplateRule,
          column,
          input.process_code,
          fields,
          context.graphNodesByField,
        ),
      ]);
      return this.blockedDecision(column, candidates, 'DETERMINISTIC_RULE_CONFLICT', [
        evidence('MAPPING_REVISION', '来源档案精确映射目标', profileRule.field_code),
        evidence('CONTROLLED_TEMPLATE', '受控模板精确映射目标', controlledTemplateRule.field_code),
      ]);
    }

    const deterministicRule = profileRule ?? controlledTemplateRule;
    if (deterministicRule) {
      const candidate = this.candidateForRule(
        deterministicRule,
        column,
        input.process_code,
        fields,
        context.graphNodesByField,
      );
      // V6.9 I2：位号表与报表此前确认的对应不一致——停下列出，不自动择一
      if (context.tagEntry && (context.tagEntry.field_code !== deterministicRule.field_code
          || !sameTagConversion(context.tagEntry.scale, context.tagEntry.offset, deterministicRule.scale_factor, deterministicRule.offset_value))) {
        const listed = fields.find(item => item.field_code === context.tagEntry!.field_code);
        return this.blockedDecision(column, [candidate], 'TAG_LIST_CONFLICT', [
          ...candidate.evidence,
          evidence('MAPPING_REVISION', '工厂位号表登记的对应', listed ? `${listed.field_name}（${listed.field_code}）` : context.tagEntry.field_code,
            `${context.tagEntry.profile_id}@${context.tagEntry.profile_version}#${context.tagEntry.mapping_revision}`),
          evidence('MAPPING_REVISION', '报表与工厂位号表的单位换算系数、偏移',
            `${deterministicRule.scale_factor}, ${deterministicRule.offset_value} / ${context.tagEntry.scale}, ${context.tagEntry.offset}`),
        ], deterministicRule.method);
      }
      if (candidate.conflicts.length > 0) {
        const conflict = candidate.conflicts[0];
        return this.blockedDecision(
          column,
          [candidate],
          conflict.code,
          candidate.evidence,
          deterministicRule.method,
        );
      }
      const applied: AutomaticAppliedMapping = {
        field_code: deterministicRule.field_code,
        scale_factor: deterministicRule.scale_factor,
        offset_value: deterministicRule.offset_value,
        source_unit: deterministicRule.source_unit,
        target_unit: deterministicRule.target_unit,
        profile_id: selectedProfile.profile_id,
        profile_version: selectedProfile.version,
        mapping_revision: selectedProfile.current_mapping_revision,
        template_id: deterministicRule.template_id,
        template_version: deterministicRule.template_version,
      };
      const code: AutomaticMappingReasonCode = deterministicRule.method;
      return {
        raw_tag: column.raw_tag,
        source_unit: column.source_unit ?? null,
        method: deterministicRule.method,
        reason: { code, message: reasonMessage(code) },
        evidence: [
          evidence('SOURCE_PROFILE', '已审批来源档案', `${selectedProfile.profile_id}@${selectedProfile.version}`),
          ...(deterministicRule.method === 'APPROVED_PROFILE_EXACT'
            ? [evidence(
              'MAPPING_REVISION',
              '已审批当前映射 revision',
              selectedProfile.current_mapping_revision,
              `${selectedProfile.profile_id}@${selectedProfile.version}#${selectedProfile.current_mapping_revision}`,
            )]
            : [evidence(
              'CONTROLLED_TEMPLATE',
              '已审批受控模板精确命中',
              deterministicRule.template_version,
              deterministicRule.template_id,
            )]),
          ...candidate.evidence,
        ],
        candidates: [candidate],
        disposition: 'AUTO_APPLY',
        applied_mapping: applied,
      };
    }

    if (context.operatorConfirmation && context.ignored) {
      return {
        raw_tag: column.raw_tag,
        source_unit: column.source_unit ?? null,
        method: 'OPERATOR_IGNORED',
        reason: { code: 'IGNORED_BY_OPERATOR', message: reasonMessage('IGNORED_BY_OPERATOR') },
        evidence: [evidence('SOURCE_PROFILE', '来源档案当前映射版本上的操作员忽略记录',
          `${selectedProfile.profile_id}@${selectedProfile.version}#${selectedProfile.current_mapping_revision}`)],
        candidates: [],
        disposition: 'IGNORED',
        applied_mapping: null,
      };
    }
    if (context.tagEntry) {
      return this.tagListDecision(column, input.process_code, fields, context.graphNodesByField, context.tagEntry, context.operatorConfirmation);
    }
    if (suggestions.length === 0) {
      if (context.operatorConfirmation) {
        return this.rankedOrNoCandidate(column, input.process_code, fields, context.graphNodesByField);
      }
      // OPT-07：有已审批来源档案且新表头是单行复合表头时，拆解名称与单位产出 Top-3 候选（仅 NEEDS_CONFIRMATION，不越权自动应用）
      if (decomposed.decomposed) {
        const rankedDecision = this.rankedOrNoCandidate(column, input.process_code, fields, context.graphNodesByField);
        if (rankedDecision.disposition === 'NEEDS_CONFIRMATION') {
          const strongCandidates = rankedDecision.candidates.filter(candidate => (candidate.rank_score ?? 0) > 0);
          if (strongCandidates.length > 0) {
            return {
              ...rankedDecision,
              candidates: strongCandidates.slice(0, 3),
              disposition: 'NEEDS_CONFIRMATION',
              applied_mapping: null,
            };
          }
        }
      }
      return this.blockedDecision(column, [], 'UNMAPPED_TAG', [
        evidence('RAW_TAG', '规范化位号、字段名称和别名均未命中', column.raw_tag),
      ]);
    }
    if (suggestions.length > 1) {
      const safeCandidates = suggestions.filter(candidate => candidate.conflicts.length === 0);
      if (context.operatorConfirmation && safeCandidates.length > 0) {
        return {
          raw_tag: column.raw_tag,
          source_unit: column.source_unit ?? null,
          method: safeCandidates[0].method,
          reason: { code: 'NAME_OR_ALIAS_CANDIDATE', message: reasonMessage('NAME_OR_ALIAS_CANDIDATE') },
          evidence: safeCandidates.flatMap(candidate => candidate.evidence),
          candidates: safeCandidates,
          disposition: 'NEEDS_CONFIRMATION',
          applied_mapping: null,
        };
      }
      // 跨工艺字段冲突导致唯一同工艺候选被伴随冲突项包围时，若仅剩 1 个本工艺无冲突候选则允许人工确认，其余保持 AMBIGUOUS_MATCH
      if (safeCandidates.length === 1) {
        const onlySafe = safeCandidates[0];
        return {
          raw_tag: column.raw_tag,
          source_unit: column.source_unit ?? null,
          method: onlySafe.method,
          reason: { code: 'NAME_OR_ALIAS_CANDIDATE', message: reasonMessage('NAME_OR_ALIAS_CANDIDATE') },
          evidence: onlySafe.evidence,
          candidates: [onlySafe],
          disposition: 'NEEDS_CONFIRMATION',
          applied_mapping: null,
        };
      }
      if (decomposed.decomposed && safeCandidates.length > 1) {
        return {
          raw_tag: column.raw_tag,
          source_unit: column.source_unit ?? null,
          method: safeCandidates[0].method,
          reason: { code: 'NAME_OR_ALIAS_CANDIDATE', message: reasonMessage('NAME_OR_ALIAS_CANDIDATE') },
          evidence: safeCandidates.flatMap(candidate => candidate.evidence),
          candidates: safeCandidates.slice(0, 3),
          disposition: 'NEEDS_CONFIRMATION',
          applied_mapping: null,
        };
      }
      if (safeCandidates.length === 0 && suggestions.every(candidate => candidate.conflicts.some(c => c.code === 'PROCESS_CONFLICT'))) {
        return this.blockedDecision(
          column,
          suggestions,
          'PROCESS_CONFLICT',
          suggestions.flatMap(candidate => candidate.evidence),
          suggestions[0].method,
        );
      }
      return this.blockedDecision(column, suggestions, 'AMBIGUOUS_MATCH', [
        evidence('RAW_TAG', '一个来源列命中多个字段候选', column.raw_tag),
      ]);
    }
    const only = suggestions[0];
    if (only.conflicts.length > 0) {
      const conflict = only.conflicts[0];
      return this.blockedDecision(column, [only], conflict.code, only.evidence, only.method);
    }
    return {
      raw_tag: column.raw_tag,
      source_unit: column.source_unit ?? null,
      method: only.method,
      reason: { code: 'NAME_OR_ALIAS_CANDIDATE', message: reasonMessage('NAME_OR_ALIAS_CANDIDATE') },
      evidence: only.evidence,
      candidates: [only],
      disposition: 'NEEDS_CONFIRMATION',
      applied_mapping: null,
    };
  }

  private ruleFromProfile(mapping: MappingRow): DeterministicRule {
    return {
      method: 'APPROVED_PROFILE_EXACT',
      field_code: mapping.field_code,
      scale_factor: mapping.scale_factor,
      offset_value: mapping.offset_value,
      source_unit: mapping.source_unit,
      target_unit: mapping.target_unit,
      template_id: null,
      template_version: null,
    };
  }

  private ruleFromTemplate(
    mapping: ApprovedControlledMappingTemplate['mappings'][number],
    template: ApprovedControlledMappingTemplate,
  ): DeterministicRule {
    return {
      method: 'APPROVED_TEMPLATE_EXACT',
      field_code: mapping.field_code,
      scale_factor: mapping.scale_factor,
      offset_value: mapping.offset_value,
      source_unit: mapping.source_unit,
      target_unit: mapping.target_unit,
      template_id: template.template_id,
      template_version: template.template_version,
    };
  }

  private sameRule(a: DeterministicRule, b: DeterministicRule): boolean {
    return a.field_code === b.field_code
      && a.scale_factor === b.scale_factor
      && a.offset_value === b.offset_value
      && normalizeUnitCode(a.source_unit) === normalizeUnitCode(b.source_unit)
      && normalizeUnitCode(a.target_unit) === normalizeUnitCode(b.target_unit);
  }

  private decomposeHeader(rawTag: string): DecomposedCompositeHeader {
    return decomposeCompositeHeader(rawTag, unit => this.unitMetadata(unit).registered);
  }

  private candidateFields(
    column: AutomaticMappingPreview['columns'][number],
    processCode: string,
    index: Map<string, CandidateIndexEntry[]>,
    graphNodesByField: Map<string, GraphNodeRow[]>,
    operatorConfirmation: boolean,
  ): AutomaticMappingCandidate[] {
    const token = normalizeMappingCandidateToken(column.raw_tag);
    if (!token) return [];
    let entries = index.get(token) ?? [];
    // V6.9 I2：表头本身对不上时，用描述行里的描述与字段名 / 别名完全一致者作为候选
    if (entries.length === 0 && column.description) {
      entries = index.get(normalizeMappingCandidateToken(column.description)) ?? [];
      if (entries.length) {
        return entries.map(entry => this.buildCandidate(
          entry.field, entry.method, column.description as string, column, processCode, graphNodesByField, undefined, operatorConfirmation,
        )).sort((a, b) => a.field_code.localeCompare(b.field_code));
      }
    }
    // V1.1 OPT-07：可信位号精确匹配与双行描述均未命中时，拆解单行复合名称与括号单位（保留原表头，永不自动应用）
    if (entries.length === 0) {
      const decomposed = this.decomposeHeader(column.raw_tag);
      if (decomposed.decomposed) {
        const byField = new Map<string, { candidate: AutomaticMappingCandidate; priority: number }>();
        const collect = (list: CandidateIndexEntry[], matchedText: string, basePriority: number) => {
          for (const entry of list) {
            const candidate = this.buildCandidate(
              entry.field,
              entry.method,
              matchedText,
              column,
              processCode,
              graphNodesByField,
              undefined,
              operatorConfirmation,
              decomposed,
            );
            const unitBonus = decomposed.extracted_unit && candidate.field_unit
              ? (this.checkUnitCompatibility(decomposed.extracted_unit, candidate.field_unit, entry.field.standard_field_type, entry.field.field_code) === null ? 20 : -20)
              : 0;
            const unboundPenalty = candidate.graph_unbound ? -1 : 0;
            const priority = basePriority + unitBonus + unboundPenalty;
            const prev = byField.get(candidate.field_code);
            if (!prev || priority > prev.priority) {
              byField.set(candidate.field_code, { candidate, priority });
            }
          }
        };
        // 可信位号前缀优先查精确位号，但若提取单位与该字段量纲冲突则让位于名称+单位兼容候选
        if (decomposed.tag_prefix) {
          const tagEntries = index.get(normalizeMappingCandidateToken(decomposed.tag_prefix)) ?? [];
          collect(tagEntries, decomposed.tag_prefix, 100);
        }
        if (decomposed.name) {
          const nameEntries = index.get(normalizeMappingCandidateToken(decomposed.name)) ?? [];
          collect(nameEntries, decomposed.name, 90);
        }
        if (byField.size > 0) {
          return [...byField.values()]
            .sort((a, b) => b.priority - a.priority || a.candidate.field_code.localeCompare(b.candidate.field_code))
            .map(item => item.candidate);
        }
      }
    }
    const matched = entries.map(entry =>
      this.buildCandidate(
        entry.field,
        entry.method,
        entry.matchedValue,
        column,
        processCode,
        graphNodesByField,
        undefined,
        operatorConfirmation,
      ));
    return matched.sort((a, b) => a.field_code.localeCompare(b.field_code));
  }

  private buildFieldCandidateIndex(fields: FieldRow[]): Map<string, CandidateIndexEntry[]> {
    const index = new Map<string, CandidateIndexEntry[]>();
    for (const field of fields) {
      const seen = new Set<string>();
      const values: CandidateIndexEntry[] = [
        { field, method: 'NORMALIZED_TAG', matchedValue: field.field_code },
        { field, method: 'FIELD_NAME', matchedValue: field.field_name },
        ...aliasesOf(field).map(alias => ({ field, method: 'FIELD_ALIAS' as const, matchedValue: alias })),
      ];
      for (const entry of values) {
        const token = normalizeMappingCandidateToken(entry.matchedValue);
        if (!token || seen.has(token)) continue;
        seen.add(token);
        const rows = index.get(token) ?? [];
        rows.push(entry);
        index.set(token, rows);
      }
    }
    return index;
  }

  private candidateForRule(
    rule: DeterministicRule,
    column: AutomaticMappingPreview['columns'][number],
    processCode: string,
    fields: FieldRow[],
    graphNodesByField: Map<string, GraphNodeRow[]>,
  ): AutomaticMappingCandidate {
    const field = fields.find(item => item.field_code === rule.field_code);
    if (!field) {
      return {
        field_code: rule.field_code,
        field_name: rule.field_code,
        field_unit: rule.target_unit,
        field_process_code: null,
        method: rule.method,
        matched_value: column.raw_tag,
        graph_nodes: [],
        sample_values: [...column.sample_values],
        recommended_reason: rule.method === 'APPROVED_PROFILE_EXACT'
          ? '已审批来源档案精确映射'
          : '已审批受控模板精确映射',
        conflicts: [{ code: 'TARGET_FIELD_NOT_FOUND', message: `目标字段不存在：${rule.field_code}` }],
        evidence: [evidence('FIELD_CODE', '规则目标字段不存在', rule.field_code)],
      };
    }
    return this.buildCandidate(
      field,
      rule.method,
      column.raw_tag,
      column,
      processCode,
      graphNodesByField,
      rule,
    );
  }

  private buildCandidate(
    field: FieldRow,
    method: Exclude<AutomaticMappingMethod, 'NONE'>,
    matchedValue: string,
    column: AutomaticMappingPreview['columns'][number],
    processCode: string,
    graphNodesByField: Map<string, GraphNodeRow[]>,
    rule?: DeterministicRule,
    operatorConfirmation = false,
    decomposed?: DecomposedCompositeHeader,
  ): AutomaticMappingCandidate {
    const graphNodes = graphNodesByField.get(field.field_code) ?? [];
    const conflicts: AutomaticMappingConflict[] = [];
    const dimensionless = isDimensionlessField(field);
    const currentProcessNodes = graphNodes.filter(node => node.process_code === processCode);
    const otherProcessNodes = graphNodes.filter(node => node.process_code !== null && node.process_code !== processCode);
    let hasProcessConflict = false;
    if (field.process_code !== null && field.process_code !== processCode) {
      hasProcessConflict = true;
      conflicts.push({
        code: 'PROCESS_CONFLICT',
        message: `字段 ${field.field_code} 属于工艺 ${field.process_code}，当前工艺为 ${processCode}`,
      });
    } else if (field.process_code === null && currentProcessNodes.length === 0 && otherProcessNodes.length > 0) {
      hasProcessConflict = true;
      conflicts.push({
        code: 'PROCESS_CONFLICT',
        message: `字段 ${field.field_code} 已绑定其他工艺图谱（${otherProcessNodes[0].process_code}），不能跨工艺映射到 ${processCode}`,
      });
    }
    // V1.1 OPT-03：同工艺下未绑图字段作为「无拓扑约束的普通工艺参数」放行候选，不再推入 UNBOUND_FIELD 阻断；
    // 显式标注未入图并跳过拓扑/物料衡算校核，绝不伪造 graph_nodes。
    const graphUnbound = currentProcessNodes.length === 0 && !hasProcessConflict;
    const extractedUnit = decomposed?.extracted_unit ?? null;
    const sourceUnit = column.source_unit ?? rule?.source_unit ?? null;
    const unitForCheck = sourceUnit ?? (!operatorConfirmation ? extractedUnit : null);
    const targetUnit = rule?.target_unit ?? field.unit;
    if (rule?.source_unit && column.source_unit
      && normalizeUnitCode(rule.source_unit) !== normalizeUnitCode(column.source_unit)) {
      conflicts.push({
        code: 'UNIT_CONFLICT',
        message: `来源列单位 ${column.source_unit} 与已审批规则单位 ${rule.source_unit} 不一致`,
      });
    } else {
      const unitConflict = unitForCheck === null && operatorConfirmation
        ? null
        : this.checkUnitCompatibility(unitForCheck, targetUnit, field.standard_field_type, field.field_code);
      if (unitConflict) conflicts.push(unitConflict);
    }
    const evidenceList: AutomaticMappingEvidence[] = [
      evidence('RAW_TAG', `来源列以 ${method} 命中`, column.raw_tag),
      ...(decomposed?.decomposed ? [
        evidence('RAW_TAG', '单行复合表头拆解名称', decomposed.name),
        ...(decomposed.tag_prefix ? [evidence('RAW_TAG', '单行复合表头前导位号', decomposed.tag_prefix)] : []),
        ...(extractedUnit ? [evidence('UNIT', '从单行复合表头提取到单位', extractedUnit)] : []),
      ] : []),
      evidence('FIELD_CODE', '候选字段编码', field.field_code),
      evidence('FIELD_NAME', '候选字段名称', field.field_name),
      evidence('PROCESS', '当前工艺与字段工艺', `${processCode} / ${field.process_code ?? 'shared'}`),
      evidence(
        'GRAPH_BINDING',
        currentProcessNodes.length > 0
          ? '已绑定当前工艺图谱'
          : (graphUnbound
            ? `${UNBOUND_TOPOLOGY_NOTE}（作为无拓扑约束的普通工艺参数参与单机分析）`
            : '未绑定当前工艺图谱'),
        currentProcessNodes.length,
      ),
    ];
    if (dimensionless) {
      evidenceList.push(evidence('UNIT', '字段无规范单位且未声明物理量类别，按无量纲恒等映射', null));
    } else if (sourceUnit || extractedUnit || targetUnit) {
      evidenceList.push(evidence('UNIT', '来源单位与目标单位', `${sourceUnit ?? extractedUnit ?? '未提供'} → ${targetUnit ?? '未登记'}`));
    }
    for (const value of column.sample_values) {
      evidenceList.push(evidence('SAMPLE_VALUE', '来源样例值', value));
    }
    const needsSourceUnit = operatorConfirmation && sourceUnit === null && !dimensionless;
    let unitOptions = needsSourceUnit && targetUnit
      ? this.registeredCompatibleUnitOptions(field.field_code, targetUnit)
      : [];
    // V6.8 B3 补：%、g/cm³、μg/g、kWh、Nm³ 等单位在单位表里没有登记量纲或换算关系。此前这里给不出任何选项，
    // 字段被判 UNIT_CONFLICT 排除，操作员根本选不到正确字段。没有换算关系时仍可「按字段规范单位原样导入」——
    // 同一单位就是恒等映射，不需要换算表；换算（CONVERT）仍只允许已登记关系。
    const identityOnly = needsSourceUnit && !!targetUnit && unitOptions.length === 0;
    if (identityOnly && targetUnit) unitOptions = [{ unit_code: targetUnit, display_label: targetUnit }];
    if (identityOnly) {
      evidenceList.push(evidence('UNIT', '该单位未登记换算关系，只能按字段规范单位原样导入', targetUnit));
    }
    // 预选只在「样本值在规范单位下落在安全范围内」「只有这一个已登记单位」或「单行复合表头显式拆出兼容单位」时给出。
    const rangeCheck = sampleWithinSafeRange(field, numericMedian(column.sample_values));
    const canonicalOption = targetUnit
      ? unitOptions.find(option => normalizeUnitCode(option.unit_code) === normalizeUnitCode(targetUnit))
      : undefined;
    let suggestedSourceUnit = canonicalOption && (rangeCheck === true || (rangeCheck === null && unitOptions.length === 1))
      ? canonicalOption.unit_code
      : null;
    if (extractedUnit && targetUnit) {
      const extractedCompat = this.checkUnitCompatibility(extractedUnit, targetUnit, field.standard_field_type, field.field_code);
      if (extractedCompat === null) {
        const matchedOption = unitOptions.find(option => normalizeUnitCode(option.unit_code) === normalizeUnitCode(extractedUnit));
        suggestedSourceUnit = matchedOption?.unit_code
          ?? (normalizeUnitCode(extractedUnit) === normalizeUnitCode(targetUnit) ? targetUnit : extractedUnit);
      }
    }
    if (needsSourceUnit && unitOptions.length === 0) {
      conflicts.push({
        code: 'UNIT_CONFLICT',
        message: `字段 ${field.field_code} 没有可选的已登记来源单位`,
      });
    }
    const baseReason = decomposed?.decomposed
      ? `单行复合表头拆解为「${decomposed.name}」${extractedUnit ? `（提取单位 ${extractedUnit}）` : ''}命中字段，仅为候选，需人工确认`
      : method === 'APPROVED_PROFILE_EXACT'
        ? '已审批来源档案精确映射'
        : method === 'APPROVED_TEMPLATE_EXACT'
          ? '已审批受控模板精确映射'
          : method === 'NORMALIZED_TAG'
            ? '规范化位号与字段编码一致，仅作为候选'
            : method === 'FIELD_NAME'
              ? '来源名称与字段名称一致，仅作为候选'
              : '来源名称与字段别名一致，仅作为候选';
    return {
      field_code: field.field_code,
      field_name: field.field_name,
      field_unit: field.unit,
      field_process_code: field.process_code,
      method,
      matched_value: matchedValue,
      graph_nodes: graphNodes,
      sample_values: [...column.sample_values],
      recommended_reason: graphUnbound ? `${baseReason}；${UNBOUND_TOPOLOGY_NOTE}` : baseReason,
      conflicts,
      evidence: evidenceList,
      ...(decomposed?.decomposed ? {
        decomposed_name: decomposed.name,
        ...(extractedUnit ? { extracted_unit: extractedUnit } : {}),
      } : {}),
      ...(graphUnbound ? {
        graph_unbound: true,
        topology_check_skipped: true,
        topology_check_note: UNBOUND_TOPOLOGY_NOTE,
      } : {}),
      ...(needsSourceUnit ? {
        requires_source_unit_confirmation: true,
        unit_options: unitOptions,
        suggested_source_unit: suggestedSourceUnit,
      } : (extractedUnit && suggestedSourceUnit ? {
        suggested_source_unit: suggestedSourceUnit,
      } : {})),
    };
  }

  private registeredCompatibleUnitOptions(fieldCode: string, targetUnit: string): Array<{ unit_code: string; display_label: string }> {
    const target = this.unitMetadata(targetUnit);
    if (!target.dimension) return [];
    // 量纲族来自实际换算登记，而不是 units.dimension（历史/行业包单位行可为空）。
    // 再用数据落库时相同的工业量值服务逐项验证 source→field→target，避免下拉展示
    // 只有表面同族、却因字段量纲缺失或换算链不完整而无法提交的选项。
    const rows = this.database.prepare(`SELECT c.from_unit AS unit_code, COALESCE(u.display_label, c.from_unit) AS display_label,
        COALESCE(u.sort_order, 2147483647) AS sort_order
      FROM unit_conversions c
      LEFT JOIN units u ON lower(u.unit_code)=lower(c.from_unit)
      WHERE c.dimension=?
      ORDER BY sort_order, c.from_unit`).all(target.dimension) as Array<{
        unit_code: string;
        display_label: string;
        sort_order: number;
      }>;
    const byCode = new Map<string, { unit_code: string; display_label: string }>();
    for (const row of rows) {
      const key = normalizeUnitCode(row.unit_code);
      if (byCode.has(key)) continue;
      if (this.canConvertFieldUnit(fieldCode, row.unit_code, targetUnit)) {
        byCode.set(key, { unit_code: row.unit_code, display_label: row.display_label || row.unit_code });
      }
    }
    return [...byCode.values()];
  }

  /** 与映射提交的仿射系数推导保持同口径：实际用工业量值服务走 0/1 两点，并拒绝非有限结果。 */
  private canConvertFieldUnit(fieldCode: string, sourceUnit: string, targetUnit: string): boolean {
    if (normalizeUnitCode(sourceUnit) === normalizeUnitCode(targetUnit)) return true;
    try {
      const zero = industrialQuantityService.fromField(fieldCode, 0, sourceUnit, this.database);
      const one = industrialQuantityService.fromField(fieldCode, 1, sourceUnit, this.database);
      const convertedZero = industrialQuantityService.toDisplay(zero, targetUnit, this.database).value;
      const convertedOne = industrialQuantityService.toDisplay(one, targetUnit, this.database).value;
      return Number.isFinite(convertedZero) && Number.isFinite(convertedOne - convertedZero);
    } catch { return false; }
  }

  private readGraphNodes(): Map<string, GraphNodeRow[]> {
    const rows = this.database.prepare(`SELECT nm.field_code, n.node_id, n.display_name, n.node_code, n.process_code
      FROM cp_graph_node_metrics nm
      JOIN cp_graph_nodes n ON n.node_id=nm.node_id
      WHERE n.is_active=1
      ORDER BY nm.field_code, n.process_code, n.node_id`).all() as Array<GraphNodeRow & { field_code: string }>;
    const byField = new Map<string, GraphNodeRow[]>();
    for (const row of rows) {
      const { field_code: fieldCode, ...node } = row;
      const nodes = byField.get(fieldCode) ?? [];
      nodes.push(node);
      byField.set(fieldCode, nodes);
    }
    return byField;
  }

  /** V6.9 I2：位号表导入复用同一套单位兼容判定（量纲不一致仍拦）。 */
  assessUnitCompatibility(sourceUnit: string | null, targetUnit: string | null, standardFieldType: string | null): AutomaticMappingConflict | null {
    return this.checkUnitCompatibility(sourceUnit, targetUnit, standardFieldType);
  }

  private checkUnitCompatibility(
    sourceUnit: string | null,
    targetUnit: string | null,
    standardFieldType: string | null,
    fieldCode?: string,
  ): AutomaticMappingConflict | null {
    if (!sourceUnit) {
      return targetUnit || standardFieldType
        ? { code: 'UNIT_CONFLICT', message: '来源列缺少单位，无法证明与目标字段兼容' }
        : null;
    }
    if (!targetUnit) {
      const sourceOnly = this.unitMetadata(sourceUnit);
      const fieldOnlyDimensionKey = this.dimensionKeyForStandardType(standardFieldType);
      if (sourceOnly.dimensionKey && fieldOnlyDimensionKey) {
        return sourceOnly.dimensionKey === fieldOnlyDimensionKey
          ? null
          : {
            code: 'DIMENSION_CONFLICT',
            message: `来源单位 ${sourceUnit} 与字段量纲 ${standardFieldType ?? '未登记'} 不一致`,
          };
      }
      return {
        code: 'UNIT_CONFLICT',
        message: `目标字段缺少单位，无法验证来源单位 ${sourceUnit}`,
      };
    }
    const source = this.unitMetadata(sourceUnit);
    const target = this.unitMetadata(targetUnit);
    const fieldDimensionKey = this.dimensionKeyForStandardType(standardFieldType);
    if (fieldDimensionKey && source.dimensionKey && fieldDimensionKey !== source.dimensionKey) {
      return {
        code: 'DIMENSION_CONFLICT',
        message: `来源单位 ${sourceUnit} 与字段量纲 ${standardFieldType ?? '未登记'} 不一致`,
      };
    }
    if (fieldDimensionKey && target.dimensionKey && fieldDimensionKey !== target.dimensionKey) {
      return {
        code: 'DIMENSION_CONFLICT',
        message: `目标单位 ${targetUnit} 与字段量纲 ${standardFieldType ?? '未登记'} 不一致`,
      };
    }
    if (source.normalized === target.normalized) return null;
    if (source.dimensionKey && target.dimensionKey && source.dimensionKey !== target.dimensionKey) {
      return {
        code: 'DIMENSION_CONFLICT',
        message: `来源单位 ${sourceUnit} 与目标单位 ${targetUnit} 量纲不一致`,
      };
    }
    if (!source.registered || !target.registered || !source.dimension || !target.dimension) {
      return {
        code: 'UNIT_CONFLICT',
        message: `无法证明来源单位 ${sourceUnit} 与目标单位 ${targetUnit} 可兼容`,
      };
    }
    if (source.dimension !== target.dimension) {
      return {
        code: 'DIMENSION_CONFLICT',
        message: `来源单位 ${sourceUnit} 与目标单位 ${targetUnit} 属于不同单位族`,
      };
    }
    if (fieldCode && !this.canConvertFieldUnit(fieldCode, sourceUnit, targetUnit)) {
      return {
        code: 'UNIT_CONFLICT',
        message: `字段 ${fieldCode} 没有可执行的已登记换算：${sourceUnit} → ${targetUnit}`,
      };
    }
    return null;
  }

  private unitMetadata(unit: string): UnitMetadata {
    const normalized = normalizeUnitCode(unit);
    const conversion = this.database.prepare(`SELECT dimension
      FROM unit_conversions
      WHERE lower(from_unit)=?
      ORDER BY (pack_id='builtin') DESC LIMIT 1`).get(normalized) as { dimension: string } | undefined;
    const registered = this.database.prepare(`SELECT dimension
      FROM units
      WHERE lower(unit_code)=?
      ORDER BY (pack_id='builtin') DESC LIMIT 1`).get(normalized) as { dimension: string | null } | undefined;
    const dimension = conversion?.dimension ?? registered?.dimension ?? null;
    return {
      normalized,
      dimension,
      dimensionKey: this.dimensionKeyForStandardType(dimension),
      registered: Boolean(conversion || registered),
    };
  }

  private dimensionKeyForStandardType(standardFieldType: string | null): string | null {
    if (!standardFieldType) return null;
    const row = this.database.prepare(`SELECT m_exp, l_exp, t_exp, theta_exp, dimensionless
      FROM field_type_dimensions
      WHERE standard_field_type=?
      ORDER BY (pack_id='builtin') DESC LIMIT 1`).get(standardFieldType) as {
        m_exp: number;
        l_exp: number;
        t_exp: number;
        theta_exp: number;
        dimensionless: number;
      } | undefined;
    if (!row) return null;
    return row.dimensionless === 1
      ? 'dimensionless'
      : `${row.m_exp}:${row.l_exp}:${row.t_exp}:${row.theta_exp}:${standardFieldType === 'temperature_delta' ? 'delta' : 'absolute'}`;
  }

  /**
   * V6.9 I2 / R30：位号表登记过的位号——唯一候选、来源单位与换算都来自位号表（正式映射版本），
   * 确认一次即固化到这份报表的来源档案；量纲冲突等仍按候选冲突拦下。
   */
  private tagListDecision(
    column: AutomaticMappingPreview['columns'][number],
    processCode: string,
    fields: FieldRow[],
    graphNodesByField: Map<string, GraphNodeRow[]>,
    entry: TagListEntry,
    operatorConfirmation: boolean,
  ): AutomaticMappingDecision {
    const reference = `${entry.profile_id}@${entry.profile_version}#${entry.mapping_revision}`;
    const field = fields.find(item => item.field_code === entry.field_code);
    if (!field) {
      return this.blockedDecision(column, [], 'TARGET_FIELD_NOT_FOUND', [
        evidence('MAPPING_REVISION', '工厂位号表指向的字段不存在', entry.field_code, reference),
      ], 'TAG_LIST_EXACT');
    }
    const rule: DeterministicRule = {
      method: 'APPROVED_PROFILE_EXACT',
      field_code: entry.field_code,
      scale_factor: entry.scale,
      offset_value: entry.offset,
      source_unit: entry.source_unit,
      target_unit: entry.target_unit,
      template_id: null,
      template_version: null,
    };
    const candidate = this.buildCandidate(field, 'TAG_LIST_EXACT', column.raw_tag, column, processCode, graphNodesByField, rule, operatorConfirmation);
    candidate.recommended_reason = `工厂位号表（第 ${entry.mapping_revision} 版）登记的对应${entry.source_unit ? `，来源单位 ${entry.source_unit}` : ''}`;
    candidate.evidence.push(evidence('MAPPING_REVISION', '工厂位号表登记的对应', entry.field_code, reference));
    if (candidate.conflicts.length > 0) {
      const conflict = candidate.conflicts[0];
      return this.blockedDecision(column, [candidate], conflict.code, candidate.evidence, 'TAG_LIST_EXACT');
    }
    return {
      raw_tag: column.raw_tag,
      source_unit: entry.source_unit ?? column.source_unit ?? null,
      method: 'TAG_LIST_EXACT',
      reason: { code: 'TAG_LIST_CANDIDATE', message: reasonMessage('TAG_LIST_CANDIDATE') },
      evidence: candidate.evidence,
      candidates: [candidate],
      disposition: 'NEEDS_CONFIRMATION',
      applied_mapping: null,
    };
  }

  /**
   * V6.8 B3 补 + V1.1 OPT-07/OPT-03：表头与字段名/别名无直接对应时，给出本工艺全部无冲突字段作为候选
   * （含同工艺未绑图普通工艺参数，严守跨工艺隔离），按「单行复合表头拆解名/双行描述相似度」
   * 「提取或声明单位兼容」「位号前缀物理量一致」「样本中位数参考」打分排序（不以分布区间 IoU 作门槛）。
   * 排在第一也只是候选，必须人工确认，绝不越权自动应用。
   */
  private rankedOrNoCandidate(
    column: AutomaticMappingPreview['columns'][number],
    processCode: string,
    fields: FieldRow[],
    graphNodesByField: Map<string, GraphNodeRow[]>,
  ): AutomaticMappingDecision {
    const decomposed = this.decomposeHeader(column.raw_tag);
    const effectiveDesc = column.description || (decomposed.decomposed ? decomposed.name : (/[\u4e00-\u9fff]/u.test(column.raw_tag) ? column.raw_tag.trim() : null));
    const effectiveDeclaredUnit = column.declared_unit || decomposed.extracted_unit;
    const rawHint = tagQuantityHint(column.raw_tag);
    // 若复合表头已拆解出明确的中文描述名或工程单位，且与位号首字母可能矛盾（如 TI-1001_塔顶压力(MPa)），
    // 不让前缀量纲把真正匹配名称和单位的候选排挤掉。
    const hasExplicitCompositeSemantics = decomposed.decomposed && (Boolean(decomposed.extracted_unit) || /[\u4e00-\u9fff]/u.test(decomposed.name));
    const hint = hasExplicitCompositeSemantics ? null : rawHint;
    const median = numericMedian(column.sample_values);
    const tagPrefixToken = decomposed.tag_prefix ? normalizeMappingCandidateToken(decomposed.tag_prefix) : '';

    const ranked = fields
      .filter(field => field.process_code === processCode)
      .map(field => {
        const candidate = this.buildCandidate(
          field, 'PROCESS_FIELD_RANKED', decomposed.decomposed ? decomposed.name : column.raw_tag,
          column, processCode, graphNodesByField, undefined, true, decomposed,
        );
        if (candidate.conflicts.length > 0) return null;
        let score = 0;
        const reasons: string[] = [];
        const kind = fieldQuantityKind(field);
        if (hint && hintMatchesField(hint, kind)) {
          // 未声明单位与类别的字段只对比值类（C 前缀）算强吻合；分析类位号（A 前缀）多为有单位的化验值，只给弱分。
          const weak = kind === 'unknown_dimensionless' && hint !== 'ratio';
          score += weak ? 1 : 3;
          reasons.push(weak ? '位号前缀与该无量纲字段弱相关' : '位号前缀对应的物理量与该字段一致');
        } else if (hint && kind) {
          score -= 1;
        }
        // 样本中位数落在安全范围仅作轻量参考线索，不以分布区间 IoU 作门槛
        const inRange = sampleWithinSafeRange(field, median);
        if (inRange === true) {
          score += 3;
          reasons.push(`样本中位数 ${median} 落在该字段安全范围 [${field.safe_range_min}, ${field.safe_range_max}]`);
        } else if (inRange === false) {
          score -= 1;
        }
        // V6.9 I2 + V1.1 OPT-07：双行描述或单行复合表头拆解名参与打分
        let descSimilarity = 0;
        if (effectiveDesc) {
          descSimilarity = Math.max(
            descriptionSimilarity(effectiveDesc, field.field_name),
            ...aliasesOf(field).map(alias => descriptionSimilarity(effectiveDesc, alias)),
            0,
          );
          const descLabel = column.description ? `表头描述「${effectiveDesc}」` : `复合表头拆解名「${effectiveDesc}」`;
          if (descSimilarity >= 0.999) { score += 8; reasons.push(`${descLabel}与字段名一致`); }
          else if (descSimilarity >= 0.75) { score += 5; reasons.push(`${descLabel}与字段名相近`); }
          else if (descSimilarity >= 0.5) { score += 2; reasons.push(`${descLabel}与字段名部分相似`); }
          else if (descSimilarity >= 0.3) { score += 1; reasons.push(`${descLabel}与字段名弱相似`); }
        }
        let declaredUnitOption: string | null = null;
        let declaredUnitDimensionConflict = false;
        if (effectiveDeclaredUnit && field.unit) {
          const unitConflict = this.checkUnitCompatibility(effectiveDeclaredUnit, field.unit, field.standard_field_type, field.field_code);
          if (!unitConflict) {
            score += 2;
            reasons.push(`${column.declared_unit ? '表头单位' : '复合表头提取单位'} ${effectiveDeclaredUnit} 与该字段单位兼容`);
            declaredUnitOption = (candidate.unit_options ?? [])
              .find(option => normalizeUnitCode(option.unit_code) === normalizeUnitCode(effectiveDeclaredUnit))?.unit_code
              ?? (normalizeUnitCode(effectiveDeclaredUnit) === normalizeUnitCode(field.unit) ? field.unit : effectiveDeclaredUnit);
          } else if (unitConflict.code === 'DIMENSION_CONFLICT') {
            declaredUnitDimensionConflict = true;
            score -= 4;
          }
        }
        // 可信位号前缀精确匹配（仅当提取单位与该字段无量纲冲突时生效）
        if (tagPrefixToken && !declaredUnitDimensionConflict) {
          const fieldTokens = [field.field_code, ...aliasesOf(field)].map(normalizeMappingCandidateToken);
          if (fieldTokens.includes(tagPrefixToken)) {
            score += 10;
            reasons.unshift(`前导位号「${decomposed.tag_prefix}」精确命中该字段`);
          }
        }
        if (candidate.graph_unbound) {
          reasons.push(UNBOUND_TOPOLOGY_NOTE);
        }
        const prefixMatch = hint ? hintMatchesField(hint, kind) && !(kind === 'unknown_dimensionless' && hint !== 'ratio') : undefined;
        return {
          ...candidate,
          ...(declaredUnitOption ? { suggested_source_unit: declaredUnitOption } : {}),
          ...(prefixMatch !== undefined ? { prefix_match: prefixMatch } : {}),
          rank_score: score,
          recommended_reason: (reasons.length ? reasons.join('；') : '本工艺字段，未找到可佐证的线索') + '；仅为候选，需人工确认',
        } as AutomaticMappingCandidate;
      })
      .filter((candidate): candidate is AutomaticMappingCandidate => candidate !== null)
      .sort((a, b) => (b.rank_score ?? 0) - (a.rank_score ?? 0)
        || Number(Boolean(a.graph_unbound)) - Number(Boolean(b.graph_unbound))
        || a.field_code.localeCompare(b.field_code));
    if (ranked.length === 0) {
      return this.blockedDecision(column, [], 'NO_CANDIDATE_FIELD', [
        evidence('PROCESS', '本工艺没有无冲突的候选字段', processCode),
      ]);
    }
    return {
      raw_tag: column.raw_tag,
      source_unit: column.source_unit ?? null,
      method: 'PROCESS_FIELD_RANKED',
      reason: { code: 'PROCESS_FIELD_RANKED_CANDIDATE', message: reasonMessage('PROCESS_FIELD_RANKED_CANDIDATE') },
      evidence: [
        evidence('RAW_TAG', '表头与字段名称、别名均无直接对应', column.raw_tag),
        ...(decomposed.decomposed ? [
          evidence('RAW_TAG', '单行复合表头拆解名称', decomposed.name),
          ...(decomposed.extracted_unit ? [evidence('UNIT', '从单行复合表头提取到单位', decomposed.extracted_unit)] : []),
        ] : []),
      ],
      candidates: ranked,
      disposition: 'NEEDS_CONFIRMATION',
      applied_mapping: null,
    };
  }

  private readIgnoredTags(profile: SourceProfileRow): Set<string> {
    const exists = this.database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='source_profile_ignored_tags'").get();
    if (!exists) return new Set();
    const rows = this.database.prepare(`SELECT raw_tag_normalized FROM source_profile_ignored_tags
      WHERE profile_id=? AND profile_version=? AND mapping_revision=?`).all(
      profile.profile_id, profile.version, profile.current_mapping_revision,
    ) as Array<{ raw_tag_normalized: string }>;
    return new Set(rows.map(row => row.raw_tag_normalized));
  }

  private blockedDecision(
    column: AutomaticMappingPreview['columns'][number],
    candidates: AutomaticMappingCandidate[],
    code: AutomaticMappingReasonCode,
    evidenceList: AutomaticMappingEvidence[],
    method: AutomaticMappingMethod = 'NONE',
  ): AutomaticMappingDecision {
    return {
      raw_tag: column.raw_tag,
      source_unit: column.source_unit ?? null,
      method,
      reason: { code, message: reasonMessage(code) },
      evidence: evidenceList,
      candidates,
      disposition: 'BLOCKED',
      applied_mapping: null,
    };
  }

  private uniqueCandidates(candidates: AutomaticMappingCandidate[]): AutomaticMappingCandidate[] {
    const byField = new Map<string, AutomaticMappingCandidate>();
    for (const candidate of candidates) byField.set(candidate.field_code, candidate);
    return [...byField.values()].sort((a, b) => a.field_code.localeCompare(b.field_code));
  }
}
