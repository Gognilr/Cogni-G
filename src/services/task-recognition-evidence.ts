/** Local recognition receipts are read-only and bound to a concrete observation row of a task. */
import { getDatabase } from '../main/database';
import {
  parseNumericDetail,
  type IndustrialValueState,
} from './file-adapters/shared';
import { industrialQuantityService } from './industrial-quantity-service';

export type RecognitionKind = 'metric' | 'stage' | 'product' | 'raw';

export interface RecognitionTarget {
  kind: RecognitionKind;
  row_id: number;
  field_code: string;
  field_name: string;
  unit: string | null;
}

export type RecognitionBlockReason =
  | 'UNRECOGNIZED_READING'
  | 'NO_TASK_SCOPE'
  | 'NO_FIELD'
  | 'AMBIGUOUS_FIELD'
  | 'MISSING_UNIT'
  | 'UNIT_MISMATCH'
  | 'UNVERIFIED_UNIT'
  | 'LOW_OCR_CONFIDENCE'
  | 'NO_SOURCE_EVIDENCE'
  | 'CONFLICTING_READINGS'
  | 'NON_EXACT_VALUE'
  | 'NEGATED_CONTEXT'
  | 'NON_ACTUAL_CONTEXT'
  | 'CROSS_PARAMETER_VALUE';

export type RecognitionReviewStatus = 'ready_for_manual_approval' | 'blocked';

export type RecognitionContextFlag =
  | 'negated'
  | 'historical'
  | 'target_or_plan'
  | 'limit_or_alarm'
  | 'relative_delta'
  | 'non_exact_value'
  | 'cross_parameter'
  | 'unit_mismatch';

export interface EvidenceHighlightAnchor {
  /** 完整原文中的字符起止偏移（UTF-16，0-based，左闭右开 [start, end)） */
  start: number;
  end: number;
  /** 锚点对应的原文精确切片（originalText.slice(start, end)） */
  text: string;
  /** 所在子句在完整原文中的字符起止偏移 */
  clause_start: number;
  clause_end: number;
  /** 所在子句原文 */
  clause_text: string;
  /** 1-based 原文行号 */
  line_number: number;
  /** 数值（含单位）在完整原文中的字符起止偏移 */
  value_start?: number;
  value_end?: number;
  /** 参数名在完整原文中的字符起止偏移 */
  label_start?: number;
  label_end?: number;
}

export interface RecognitionReceipt {
  task_id: number;
  raw_label: string;
  source_text: string;
  value: number | null;
  source_unit: string | null;
  target: RecognitionTarget | null;
  block_reason: RecognitionBlockReason | null;
  /** 所有识别候选均须人工核准，绝不越权自动写库 */
  requires_manual_approval?: boolean;
  review_status?: RecognitionReviewStatus;
  highlight_anchor?: EvidenceHighlightAnchor | null;
  context_flags?: RecognitionContextFlag[];
  industrial_value?: IndustrialValueState | null;
}

export interface RecognitionFieldRow extends RecognitionTarget {
  dictionary_name: string;
  aliases_json: string | null;
}

export interface TaskRecognitionScope {
  taskId: number;
  processCode: string | null;
  fields: RecognitionFieldRow[];
}

export interface ExplicitReading {
  label: string;
  value: number;
  unit: string | null;
  text: string;
  highlight_anchor?: EvidenceHighlightAnchor | null;
  context_flags?: RecognitionContextFlag[];
}

export interface ContextualReading {
  label: string;
  matched_fields: RecognitionFieldRow[];
  value: number | null;
  unit: string | null;
  raw_value_text: string;
  text: string;
  highlight_anchor: EvidenceHighlightAnchor;
  context_flags: RecognitionContextFlag[];
  industrial_value: IndustrialValueState | null;
}

export interface ParsedValueToken {
  kind: 'exact' | 'value_unit' | 'non_exact';
  value: number | null;
  unit: string | null;
  rawNumber: string;
  industrial: IndustrialValueState;
}

export const labelKey = (value: string): string => value.trim().normalize('NFC');

export const hasMatchingUnit = (left: string, right: string): boolean => {
  const key = (unit: string): string => {
    const symbol = unit.trim().normalize('NFC').replace(/³/g, '3').replace(/²/g, '2').replace(/％/g, '%');
    if (['℃', '°C'].includes(symbol)) return 'celsius';
    if (['℉', '°F'].includes(symbol)) return 'fahrenheit';
    return symbol;
  };
  // Do not lowercase every symbol: MPa and mPa are different quantities.
  return key(left) === key(right);
};

const KNOWN_CHINESE_UNITS = new Set([
  '摄氏度', '华氏度', '开尔文', '兆帕', '千帕', '帕', '巴',
  '吨/时', '吨/小时', '千克/时', '公斤/时', '立方米/时', '标方/时',
  '米/秒', '毫米', '厘米', '米', '吨', '千克', '公斤', '克', '毫克',
  '升', '毫升', '小时', '分钟', '秒', '度', '转/分', '百分点',
]);

const NON_UNIT_ENGLISH_WORDS = new Set([
  'nd', 'n.d', 'n.d.', 'na', 'n/a', 'bad', 'ok', 'off', 'on', 'err', 'error',
  'null', 'none', 'yes', 'no', 'true', 'false', 'max', 'min', 'avg', 'std',
  'ol', 'ovr', 'uvr', 'bdl', 'blq', 'lod', 'loq', 'dl', 'mdl', 'fault',
  'nan', 'inf', 'infinity', 'timeout', 'pass', 'fail', 'normal', 'high', 'low',
]);

const RE_ASCII_UNIT_TOKEN = /^(?:[%％‰℃℉°Ωμµ]|[a-zA-ZμµΩ][a-zA-Z0-9/%°℃℉·.*\-\u00B2\u00B3\u2070-\u2079\u207BμµΩ]{0,18})$/u;
const RE_TAG_CODE_LIKE = /^[A-Za-z]{1,6}-\d+[A-Za-z0-9-]*$/;

const NON_EXACT_INDUSTRIAL_STATUSES = new Set<IndustrialValueState['status']>([
  'below_lod',
  'not_detected',
  'sensor_fault',
  'out_of_range',
  'uncertain_reading',
  'ambiguous_decimal_comma',
  'invalid_comma_grouping',
]);

const NON_OBSERVATION_BLOCK_REASONS = new Set<RecognitionBlockReason>([
  'NEGATED_CONTEXT',
  'NON_ACTUAL_CONTEXT',
  'CROSS_PARAMETER_VALUE',
  'NON_EXACT_VALUE',
  'NO_SOURCE_EVIDENCE',
  'UNRECOGNIZED_READING',
]);

/** 显式单行读数：禁止逗号小数、范围与复句；精确数值经 parseStrictFiniteNumber / parseNumericDetail 守卫。 */
const READOUT = /^(.{1,160}?)(?:\s*[:：=]\s*|\s+)([+\-−]?(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)(?:\s*([^,\uFF0C\d.\s+\-−][^\s,\uFF0C]{0,31}))?\s*$/u;

function hasNumericUnderflow(numText: string, value: number): boolean {
  const normalized = numText.replace(/−/g, '-').replace(/,/g, '');
  return value === 0 && /[1-9]/.test(normalized.split(/[eE]/)[0]);
}

export function parseExplicitRecognitionReading(raw: string): ExplicitReading | null {
  const text = raw.trim();
  if (!text || text.length > 240 || /[\r\n]/.test(text)) return null;
  const found = READOUT.exec(text);
  if (!found) return null;
  const rawNum = found[2].replace(/−/g, '-');
  const detail = parseNumericDetail(rawNum);
  if (!detail.trainable_numeric || detail.value === null) return null;
  if (hasNumericUnderflow(rawNum, detail.value)) return null;
  const label = labelKey(found[1]);
  if (!label || /[=：:]/.test(label)) return null;
  const unit = found[3] ? found[3].replace(/％/g, '%') : null;
  return { label, value: detail.value, unit, text };
}

const FIELD_QUERIES = [
  ['metric', 'task_process_metric_values', 'field_code', 'field_name'],
  ['stage', 'task_stage_result_values', 'result_code', 'result_name'],
  ['product', 'task_product_result_values', 'field_code', 'field_name'],
  ['raw', 'task_raw_material_metric_values', 'field_code', 'field_name'],
] as const;

export function loadTaskRecognitionScope(taskId: number): TaskRecognitionScope {
  const db = getDatabase();
  const task = db.prepare('SELECT process_code FROM analysis_tasks WHERE id=?').get(taskId) as { process_code: string | null } | undefined;
  const processCode = task?.process_code?.trim() || null;
  if (!processCode) return { taskId, processCode, fields: [] };
  const fields: RecognitionFieldRow[] = [];
  for (const [kind, table, column, label] of FIELD_QUERIES) {
    // All interpolated identifiers are the fixed list above, not input.
    const rows = db.prepare(
      'SELECT t.id AS row_id, d.field_code, t.' + label + ' AS field_name, t.unit, d.field_name AS dictionary_name, d.aliases_json ' +
      'FROM ' + table + ' t JOIN field_dictionary d ON d.field_code = t.' + column + ' ' +
      'WHERE t.task_id=? AND d.process_code=?'
    ).all(taskId, processCode) as Omit<RecognitionFieldRow, 'kind'>[];
    fields.push(...rows.map(row => ({ ...row, kind })));
  }
  return { taskId, processCode, fields };
}

function aliases(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const decoded: unknown = JSON.parse(raw);
    return Array.isArray(decoded) ? decoded.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch { return []; }
}

export function fieldNameVariants(field: RecognitionFieldRow): string[] {
  const names = [field.field_code, field.field_name, field.dictionary_name, ...aliases(field.aliases_json)];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of names) {
    if (typeof item !== 'string') continue;
    const key = labelKey(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

export function findMatchingScopeFields(scope: TaskRecognitionScope, rawLabel: string): RecognitionFieldRow[] {
  const targetKey = labelKey(rawLabel);
  if (!targetKey) return [];
  return scope.fields.filter(field => fieldNameVariants(field).some(name => name === targetKey));
}

export function isPlausibleUnitToken(raw: string, scope?: TaskRecognitionScope): boolean {
  const text = raw.trim().normalize('NFC');
  if (!text || text.length > 24) return false;
  if (/[\r\n。；;，,！!？?：:=()（）\[\]【】]/.test(text)) return false;
  if (scope && findMatchingScopeFields(scope, text).length > 0) return false;
  if (scope && scope.fields.some(f => f.unit && hasMatchingUnit(text, f.unit))) return true;
  if (KNOWN_CHINESE_UNITS.has(text)) return true;
  if (RE_TAG_CODE_LIKE.test(text)) return false;
  if (NON_UNIT_ENGLISH_WORDS.has(text.toLowerCase())) return false;
  if (RE_ASCII_UNIT_TOKEN.test(text)) {
    // 排除纯数字或纯符号（如 "-" / "/" / "."）
    if (/^[\d.\-/]+$/.test(text)) return false;
    return true;
  }
  return false;
}

const RE_COMPOUND_VALUE_UNIT = /^([<>＜＞≤≥=]*\s*[+-]?(?:\d+(?:[.,]\d+)?|\.\d+)(?:,\d+)*(?:[eE][+-]?\d+)?(?:\s*(?:±|\+\/-|\+-)\s*\+?(?:\d+(?:\.\d+)?|\.\d+))?)\s*(.+)$/;

/**
 * 统一解析独立数值/特殊值/数值+单位词元（供 OCR 分离框聚类与自然语言识别共用）。
 * 严格复用 B2-3 `parseNumericDetail` / `parseIndustrialValue` 守卫：
 * 绝不将 `<0.01`、`ND`、`Bad`、`12,5`、`12.4±0.2` 冒充为精确有限读数。
 */
export function parseRecognitionValueToken(raw: string, scope?: TaskRecognitionScope): ParsedValueToken | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64 || /[\r\n]/.test(trimmed)) return null;
  const normalized = trimmed.replace(/−/g, '-');

  // 排除时间戳/日期/设备编号（如 2026-06-01、08:30、1#炉、TI-1001）
  if (/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/.test(normalized) || /^\d{1,2}:\d{2}(?::\d{2})?$/.test(normalized)) {
    return null;
  }

  const direct = parseNumericDetail(normalized);
  if (direct.trainable_numeric && direct.value !== null && !hasNumericUnderflow(normalized, direct.value)) {
    return { kind: 'exact', value: direct.value, unit: null, rawNumber: normalized, industrial: direct.industrial };
  }
  if (direct.industrial.status === 'percent' && direct.industrial.nominalValue !== null) {
    const numOnly = normalized.slice(0, -1).trim();
    if (!hasNumericUnderflow(numOnly, direct.industrial.nominalValue)) {
      return {
        kind: 'value_unit',
        value: direct.industrial.nominalValue,
        unit: '%',
        rawNumber: numOnly,
        industrial: direct.industrial,
      };
    }
  }
  if (NON_EXACT_INDUSTRIAL_STATUSES.has(direct.industrial.status)) {
    return {
      kind: 'non_exact',
      value: null,
      unit: direct.industrial.unitHint,
      rawNumber: normalized,
      industrial: direct.industrial,
    };
  }

  // 尝试拆解 "<数值或特殊值><可选空格><单位>"（如 "485.2 ℃"、"1.25MPa"、"12,5 ℃"）
  const compound = RE_COMPOUND_VALUE_UNIT.exec(normalized);
  if (compound) {
    const numPart = compound[1].trim();
    const unitPart = compound[2].trim().replace(/％/g, '%');
    if (!unitPart || /^[-:#.,/年月日号]/.test(unitPart)) return null;
    if (!isPlausibleUnitToken(unitPart, scope)) return null;
    const partDetail = parseNumericDetail(numPart);
    if (partDetail.trainable_numeric && partDetail.value !== null && !hasNumericUnderflow(numPart, partDetail.value)) {
      return {
        kind: 'value_unit',
        value: partDetail.value,
        unit: unitPart,
        rawNumber: numPart,
        industrial: partDetail.industrial,
      };
    }
    if (NON_EXACT_INDUSTRIAL_STATUSES.has(partDetail.industrial.status)) {
      return {
        kind: 'non_exact',
        value: null,
        unit: partDetail.industrial.unitHint || unitPart,
        rawNumber: numPart,
        industrial: partDetail.industrial,
      };
    }
  }

  return null;
}

export function evidenceForReading(scope: TaskRecognitionScope, reading: ExplicitReading): RecognitionReceipt {
  const receipt: RecognitionReceipt = {
    task_id: scope.taskId,
    raw_label: reading.label,
    source_text: reading.text,
    value: reading.value,
    source_unit: reading.unit,
    target: null,
    block_reason: null,
    requires_manual_approval: true,
    review_status: 'ready_for_manual_approval',
    highlight_anchor: reading.highlight_anchor ?? null,
    context_flags: reading.context_flags ? [...reading.context_flags] : [],
    industrial_value: null,
  };
  if (!scope.processCode) {
    return { ...receipt, block_reason: 'NO_TASK_SCOPE', review_status: 'blocked' };
  }
  const candidates = findMatchingScopeFields(scope, reading.label);
  if (!candidates.length) {
    return { ...receipt, block_reason: 'NO_FIELD', review_status: 'blocked' };
  }
  if (candidates.length > 1) {
    return { ...receipt, block_reason: 'AMBIGUOUS_FIELD', review_status: 'blocked' };
  }
  const { kind, row_id, field_code, field_name, unit } = candidates[0];
  const target: RecognitionTarget = { kind, row_id, field_code, field_name, unit };
  if (!reading.unit || !unit) {
    return { ...receipt, target, block_reason: 'MISSING_UNIT', review_status: 'blocked' };
  }
  if (!hasMatchingUnit(reading.unit, unit)) {
    const flags = Array.from(new Set([...(receipt.context_flags || []), 'unit_mismatch' as const]));
    return { ...receipt, target, block_reason: 'UNIT_MISMATCH', review_status: 'blocked', context_flags: flags };
  }
  // Readings are only copied as entered (no conversion), after validation against registered quantity.
  try { industrialQuantityService.fromField(field_code, reading.value, reading.unit); }
  catch {
    return { ...receipt, target, block_reason: 'UNVERIFIED_UNIT', review_status: 'blocked' };
  }
  return { ...receipt, target, review_status: 'ready_for_manual_approval' };
}

export function markConflictingReadings(receipts: RecognitionReceipt[]): void {
  const grouped = new Map<string, RecognitionReceipt[]>();
  for (const item of receipts) {
    if (!item.target) continue;
    // 非实测/被反例阻断的条目（如历史值、目标值、否定句、跨参数串用、非精确值）不应与有效当前实测值误判冲突
    if (item.block_reason && NON_OBSERVATION_BLOCK_REASONS.has(item.block_reason)) continue;
    const key = item.target.kind + ':' + item.target.row_id;
    const entries = grouped.get(key) || [];
    entries.push(item);
    grouped.set(key, entries);
  }
  for (const entries of grouped.values()) {
    if (entries.length < 2) continue;
    const first = entries[0];
    const conflict = entries.some(item => item.value !== first.value ||
      (item.source_unit && first.source_unit ? !hasMatchingUnit(item.source_unit, first.source_unit) : item.source_unit !== first.source_unit));
    if (conflict) {
      for (const candidate of entries) {
        if (!candidate.block_reason) {
          candidate.block_reason = 'CONFLICTING_READINGS';
          candidate.review_status = 'blocked';
        }
      }
    }
  }
}

// ─── 自然语言复句与工单日志上下文证据抽取（OPT-10）────────────────────────────

interface ClauseSlice {
  text: string;
  start: number;
  end: number;
  lineNumber: number;
}

interface FieldMention {
  start: number;
  end: number;
  label: string;
  fields: RecognitionFieldRow[];
}

interface TokenMatch {
  start: number;
  end: number;
  rawText: string;
  parsed: ParsedValueToken;
}

const RE_BENIGN_ALL_CLEAR = /(?:未见|未发现|未出现|未发生|无)(?:明显|任何)?(?:异常|故障|报警|告警|泄漏|波动|超标|问题)/g;

const RE_NEGATION_STRONG = /(?:未调至|未调整至|未调整|未调|未升至|未降至|未达到|未达|未执行|未投入|未设定|未控制|未恢复|未启用|未开启|未将|未把|未对|未按|未进行|未开展|未完成|未实施|未曾|尚未|暂未|未能|并未|并非|不是|没有|没调|没升|没降|没达|不得|不可|不能|禁止|严禁|切勿|切忌|不要|无需|不必|不需|不建议|不允许|不高于|不低于|不超过|不小于|不大于|不少于|不超|取消|撤销|作废|放弃|暂缓|推迟|拒绝|驳回|\b(?:not|never|cannot|can't|won't|don't|didn't|do\s+not|did\s+not|must\s+not|cancel(?:led|ed)?|abort(?:ed)?|failed\s+to)\b)/i;
const RE_NEGATION_PREFIX_SINGLE = /(?:^|[\s,，、:：；;（(])(?:未|没|勿)(?=[^\s,，。；;])/;
const RE_NEGATION_SUFFIX = /^[\s（(【\[]*(?:未执行|已取消|取消|作废|未达标|未实现|未生效|未调整|未调|未达到|未完成|禁止|不得|not\s+applied|cancelled|canceled|aborted)/i;

const RE_HISTORICAL = /(?:昨日|昨天|前日|前天|上周|上月|去年|上次|上一班|上班|上一批|上批|此前|之前|先前|前期|历史|原值|原为|原来|原本|原有|旧值|基线|基准值|同期|昨天同期|\b(?:yesterday|previous(?:ly)?|prior|historical|last\s+shift|originally|baseline)\b)/i;
const RE_TRANSITION_FROM = /(?:由|从|\bfrom)\s*$/i;
const RE_CURRENT_OVERRIDE = /(?:今日|今天|目前|当前|现在|现为|本班|实测|实际|最新|已升至|已降至|已调至|已调整至|升至|降至|调至|调整至|变为|\b(?:today|now|currently|actual(?:ly)?|measured)\b)/i;

const RE_TARGET_OR_PLAN = /(?:目标|计划|拟(?:调|控|升|降|设|提|减|改|将|为|定)|打算|准备(?:调|控|升|降|设|将)|预计|预期|预测|期望|希望|建议|推荐|设计值|设计为|额定|理论值|考核指标|控制指标|指标要求|待调至|待调整|将调至|将调整至|下班(?:调|控|计划)|明日(?:调|控|计划)|\b(?:target|plan(?:ned)?|goal|expected|forecast|recommended|design\s+value|nominal|rated)\b)/i;

const RE_LIMIT_OR_ALARM = /(?:上限|下限|高限|低限|高报|低报|高高报|低低报|报警|告警|预警|联锁|安全限|安全上限|安全下限|极限|极值|阈值|限值|红线|允许范围|控制范围|控制区间|工艺卡片|操作范围|最高(?:不超|为|限|允许)|最低(?:不低|为|限|允许)|最大允许|最小允许|\b(?:upper\s+limit|lower\s+limit|alarm|high\s+limit|low\s+limit|interlock|threshold|spec\s+limit|max(?:imum)?\s*limit|min(?:imum)?\s*limit)\b)/i;

const RE_RELATIVE_DELTA = /(?:升高|上升|增加|提高|降低|下降|减少|回落|上涨|下跌|波动|偏差|偏高|偏低|高于|低于|超出|增大|减小|上调|下调|加减)(?:了|约|约莫|达)?\s*$/;

const STANDARD_INLINE_UNITS = [
  'Nm³/h', 'Nm3/h', 'nm3/h', 'm³/h', 'm3/h', 'mPa·s', 'mg/L', 'g/cm3', 'g/cm³', 'kg/m3', 'kg/m³',
  'kg/h', 'kg/s', 't/h', 't/d', 'L/min', 'mL/min', 'wt%', 'vol%', 'mol%',
  'MPa', 'kPa', 'mPa', 'Pa', 'mbar', 'bar', 'atm', 'ppm', 'ppb', 'pH',
  '℃', '°C', '℉', '°F', '‰', '%', '％',
  'kW', 'MW', 'kJ', 'MJ', 'Hz', 'rpm', 'cP', 'mm', 'cm', 'km', 'mg', 'kg', 'mL', 'Nm3', 'Nm³', 'm3', 'm³',
  'min', 'K', 'A', 'V', 'Ω', 'L', 'm', 'g', 't', 'h', 's',
  ...Array.from(KNOWN_CHINESE_UNITS),
];

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isAsciiIdentChar(ch: string | undefined): boolean {
  return !!ch && /[A-Za-z0-9_]/.test(ch);
}

function splitOriginalTextToClauses(originalText: string): ClauseSlice[] {
  const clauses: ClauseSlice[] = [];
  let pos = 0;
  let lineNumber = 1;

  while (pos <= originalText.length) {
    let lineEnd = originalText.indexOf('\n', pos);
    const hasNewline = lineEnd !== -1;
    if (!hasNewline) lineEnd = originalText.length;
    const contentEnd = lineEnd > pos && originalText[lineEnd - 1] === '\r' ? lineEnd - 1 : lineEnd;

    // 按子句边界切分单行，保留千分位/逗号小数内的数字间英文逗号
    let segStart = pos;
    for (let i = pos; i <= contentEnd; i++) {
      const ch = i < contentEnd ? originalText[i] : '';
      const isEnd = i === contentEnd;
      let isDelimiter = isEnd;
      if (!isEnd) {
        if ('。；;！!？?，|\t'.includes(ch)) {
          isDelimiter = true;
        } else if (ch === ',') {
          const prevDigit = i > pos && /\d/.test(originalText[i - 1]);
          const nextDigit = i + 1 < contentEnd && /\d/.test(originalText[i + 1]);
          if (!(prevDigit && nextDigit)) isDelimiter = true;
        }
      }
      if (isDelimiter) {
        let s = segStart;
        let e = i;
        while (s < e && /\s/.test(originalText[s])) s++;
        while (e > s && /\s/.test(originalText[e - 1])) e--;
        if (e > s) {
          clauses.push({ text: originalText.slice(s, e), start: s, end: e, lineNumber });
        }
        segStart = i + 1;
      }
    }

    if (!hasNewline) break;
    pos = lineEnd + 1;
    lineNumber++;
  }

  return clauses;
}

function findScopeFieldMentions(clauseText: string, scope: TaskRecognitionScope): FieldMention[] {
  const termToFields = new Map<string, RecognitionFieldRow[]>();
  for (const field of scope.fields) {
    for (const term of fieldNameVariants(field)) {
      const list = termToFields.get(term) || [];
      if (!list.includes(field)) list.push(field);
      termToFields.set(term, list);
    }
  }
  const sortedTerms = Array.from(termToFields.keys()).sort((a, b) => b.length - a.length);
  if (!sortedTerms.length) return [];

  const occupied = new Uint8Array(clauseText.length);
  const mentions: FieldMention[] = [];

  for (const term of sortedTerms) {
    const isAsciiTerm = /^[A-Za-z0-9_.\-]+$/.test(term);
    let idx = 0;
    while (idx <= clauseText.length - term.length) {
      const found = clauseText.indexOf(term, idx);
      if (found === -1) break;
      const end = found + term.length;
      idx = found + 1;

      if (isAsciiTerm) {
        if (isAsciiIdentChar(clauseText[found - 1]) || isAsciiIdentChar(clauseText[end])) continue;
      }
      let overlaps = false;
      for (let k = found; k < end; k++) {
        if (occupied[k]) { overlaps = true; break; }
      }
      if (overlaps) continue;
      for (let k = found; k < end; k++) occupied[k] = 1;
      mentions.push({
        start: found,
        end,
        label: clauseText.slice(found, end),
        fields: termToFields.get(term) || [],
      });
    }
  }

  return mentions.sort((a, b) => a.start - b.start);
}

function buildInlineUnitRegex(scope: TaskRecognitionScope): RegExp {
  const unitSet = new Set<string>(STANDARD_INLINE_UNITS);
  for (const field of scope.fields) {
    if (field.unit && field.unit.trim()) unitSet.add(field.unit.trim());
  }
  const knownAlternation = Array.from(unitSet)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map(escapeRegex)
    .join('|');
  // 优先匹配已知单位，其次匹配紧凑 ASCII 单位（遇到中文或标点立即停止，不吞后续正文）
  return new RegExp(`^(?:\\s*)(${knownAlternation}|[a-zA-ZμµΩ][a-zA-Z0-9/%·.\\-\\u00B2\\u00B3μµΩ]{0,14})`, 'u');
}

function isProtectedSpan(clauseText: string, start: number, end: number, fieldMentions: FieldMention[]): boolean {
  for (const m of fieldMentions) {
    if (start < m.end && end > m.start) return true;
  }
  // 跳过日期/时刻、设备编号与序号（如 2026-06-01、08:30、T-101、1#炉、第2台）
  const before = clauseText.slice(Math.max(0, start - 6), start);
  const after = clauseText.slice(end, Math.min(clauseText.length, end + 6));
  if (/[A-Za-z]-$/.test(before)) return true;
  if (/^#/.test(after)) return true;
  if (/^第$/.test(before.slice(-1)) && /^[台套座个次班组条行项号]/.test(after)) return true;
  return false;
}

const RE_TIMESTAMP_OR_DATE = /\b\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}(?:日)?(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?|\b\d{1,2}:\d{2}(?::\d{2})?|\d{1,2}时\d{1,2}分(?:\d{1,2}秒)?/g;
const RE_INLINE_TOKEN = /(?:<=?|＜=?|≤|>=?|＞=?|≥)\s*(?:lod|loq|dl|mdl|检出限|定量限|max|min|上限|下限|[+-]?(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)|[+-]?(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?\s*(?:±|\+\/-|\+-)\s*\+?(?:\d+(?:\.\d+)?|\.\d+)|[+-]?\d+,\d+(?:,\d+)*(?:\.\d+)?|[+\-−]?(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?|#{3,}|-{3,}|\b(?:ND|N\.D\.|BDL|BLQ|Bad(?:\s+(?:Input|Quality|Value|Data))?|I\/?O\s*Timeout|OverRange|UnderRange)\b|未检出|低于检出限|超量程|坏点|传感器故障/giu;

function findValueTokensInClause(
  clauseText: string,
  scope: TaskRecognitionScope,
  fieldMentions: FieldMention[],
): TokenMatch[] {
  const skipMask = new Uint8Array(clauseText.length);
  RE_TIMESTAMP_OR_DATE.lastIndex = 0;
  let tsMatch: RegExpExecArray | null;
  while ((tsMatch = RE_TIMESTAMP_OR_DATE.exec(clauseText)) !== null) {
    for (let k = tsMatch.index; k < tsMatch.index + tsMatch[0].length; k++) skipMask[k] = 1;
  }
  for (const m of fieldMentions) {
    for (let k = m.start; k < m.end; k++) skipMask[k] = 1;
  }

  const unitRegex = buildInlineUnitRegex(scope);
  const tokens: TokenMatch[] = [];
  RE_INLINE_TOKEN.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = RE_INLINE_TOKEN.exec(clauseText)) !== null) {
    const start = match.index;
    let end = start + match[0].length;
    if (start > 0 && /[A-Za-z0-9_.]/.test(clauseText[start - 1])) continue;
    let skipped = false;
    for (let k = start; k < end; k++) {
      if (skipMask[k]) { skipped = true; break; }
    }
    if (skipped) continue;
    if (isProtectedSpan(clauseText, start, end, fieldMentions)) continue;

    // 紧跟其后的潜在单位
    const trailing = clauseText.slice(end);
    const unitMatch = unitRegex.exec(trailing);
    let combinedEnd = end;
    let candidateText = clauseText.slice(start, end);
    if (unitMatch) {
      const unitCandidate = unitMatch[1];
      const unitStartInClause = end + unitMatch[0].length - unitCandidate.length;
      const unitEndInClause = end + unitMatch[0].length;
      let unitHitsField = false;
      for (let k = unitStartInClause; k < unitEndInClause; k++) {
        if (skipMask[k]) { unitHitsField = true; break; }
      }
      // ASCII 单位不得紧接另一个 ASCII 字母/数字（如 "100mA" 完整匹配，但避免把 "100max" 拆成 "m"+"ax"）
      const asciiBoundaryOk = !/^[A-Za-z]/.test(unitCandidate) || !isAsciiIdentChar(clauseText[unitEndInClause]);
      if (!unitHitsField && asciiBoundaryOk && isPlausibleUnitToken(unitCandidate, scope)) {
        combinedEnd = unitEndInClause;
        candidateText = clauseText.slice(start, combinedEnd);
      }
    }

    const parsed = parseRecognitionValueToken(candidateText, scope);
    if (!parsed) continue;
    // 确保 token 区间不重叠（推进正则游标跳过已消费的单位）
    if (combinedEnd > RE_INLINE_TOKEN.lastIndex) RE_INLINE_TOKEN.lastIndex = combinedEnd;
    tokens.push({ start, end: combinedEnd, rawText: candidateText, parsed });
  }

  return tokens;
}

function detectContextFlags(
  clausePrefix: string,
  betweenText: string,
  suffixText: string,
  parsed: ParsedValueToken,
): RecognitionContextFlag[] {
  const flags = new Set<RecognitionContextFlag>();
  const cleanClausePrefix = clausePrefix.replace(RE_BENIGN_ALL_CLEAR, '');
  const cleanBetween = betweenText.replace(RE_BENIGN_ALL_CLEAR, '');

  if (
    RE_NEGATION_STRONG.test(cleanBetween) ||
    RE_NEGATION_PREFIX_SINGLE.test(cleanBetween) ||
    RE_NEGATION_STRONG.test(cleanClausePrefix) ||
    RE_NEGATION_PREFIX_SINGLE.test(cleanClausePrefix) ||
    RE_NEGATION_SUFFIX.test(suffixText)
  ) {
    flags.add('negated');
  }

  const localHasHistorical = RE_HISTORICAL.test(betweenText) || RE_TRANSITION_FROM.test(betweenText) || RE_HISTORICAL.test(suffixText);
  const clauseHasHistorical = RE_HISTORICAL.test(clausePrefix);
  const localCurrentOverride = RE_CURRENT_OVERRIDE.test(betweenText) && !localHasHistorical;
  if (localHasHistorical || (clauseHasHistorical && !localCurrentOverride)) {
    flags.add('historical');
  }

  if (RE_TARGET_OR_PLAN.test(clausePrefix) || RE_TARGET_OR_PLAN.test(betweenText) || RE_TARGET_OR_PLAN.test(suffixText)) {
    flags.add('target_or_plan');
  }

  if (RE_LIMIT_OR_ALARM.test(clausePrefix) || RE_LIMIT_OR_ALARM.test(betweenText) || RE_LIMIT_OR_ALARM.test(suffixText)) {
    flags.add('limit_or_alarm');
  }

  if (RE_RELATIVE_DELTA.test(betweenText)) {
    flags.add('relative_delta');
  }

  if (parsed.kind === 'non_exact') {
    flags.add('non_exact_value');
  }

  return Array.from(flags);
}

const RE_FALLBACK_LABEL = /([\p{Script=Han}A-Za-z][\p{Script=Han}A-Za-z0-9_\-]{0,24})(?:\s*(?:[:：=]|稳定在|保持在|维持在|调整至|调至|升至|降至|控制到|控制在|实测为|实测|测得|读数为|读数|显示为|显示|录得|约为|为|是|达|达到)\s*|\s+)$/u;

/**
 * 从原始自然语言/工单日志中提取带精确字符偏移与上下文语义标记的候选读数。
 * 同一子句内严格按参数归属绑定，绝不跨行、跨子句或跨参数借用数值。
 */
export function extractContextualReadingsFromText(
  originalText: string,
  scope: TaskRecognitionScope,
): ContextualReading[] {
  const readings: ContextualReading[] = [];
  const clauses = splitOriginalTextToClauses(originalText);

  for (const clause of clauses) {
    const fieldMentions = findScopeFieldMentions(clause.text, scope);
    const valueTokens = findValueTokensInClause(clause.text, scope, fieldMentions);
    if (!valueTokens.length) continue;

    let lastEndByMention = new Map<number, number>();

    for (let tIdx = 0; tIdx < valueTokens.length; tIdx++) {
      const token = valueTokens[tIdx];

      // 寻找同一子句内位于该数值之前、距离最近的已知字段提及
      let ownerIdx = -1;
      for (let mIdx = 0; mIdx < fieldMentions.length; mIdx++) {
        if (fieldMentions[mIdx].end <= token.start) ownerIdx = mIdx;
        else break;
      }

      let label = '';
      let labelStartInClause = -1;
      let labelEndInClause = -1;
      let matchedFields: RecognitionFieldRow[] = [];
      let clausePrefix = '';
      let betweenText = '';

      if (ownerIdx !== -1) {
        const owner = fieldMentions[ownerIdx];
        const prevEnd = lastEndByMention.get(ownerIdx) ?? owner.end;
        betweenText = clause.text.slice(prevEnd, token.start);

        // 若 owner 与当前数值之间夹带了另一个显式 "其它参数:" 标签，则该数值不归属 owner
        const explicitOther = /(?:^|[\s、])([\p{Script=Han}A-Za-z][\p{Script=Han}A-Za-z0-9_\-]{1,24})\s*[:：=]\s*$/u.exec(betweenText);
        if (explicitOther) {
          const otherLabel = labelKey(explicitOther[1]);
          const ownerMatchesOther = owner.fields.some(f => fieldNameVariants(f).includes(otherLabel));
          if (!ownerMatchesOther && !/^(?:实测|当前|目前|目标|计划|上限|下限|报警|昨日|上次|读数|数值|结果|记录|巡检)$/u.test(otherLabel)) {
            ownerIdx = -1;
          }
        }
      }

      if (ownerIdx !== -1) {
        const owner = fieldMentions[ownerIdx];
        const prevEnd = lastEndByMention.get(ownerIdx) ?? owner.end;
        label = labelKey(owner.label);
        labelStartInClause = owner.start;
        labelEndInClause = owner.end;
        matchedFields = owner.fields;
        clausePrefix = clause.text.slice(0, owner.start);
        betweenText = clause.text.slice(prevEnd, token.start);
        lastEndByMention.set(ownerIdx, token.end);
      } else {
        // 兜底提取未在任务字典内的相邻参数显式标签（用于识别跨参数同值串用）
        const prevTokenEnd = tIdx > 0 ? valueTokens[tIdx - 1].end : 0;
        const head = clause.text.slice(prevTokenEnd, token.start);
        const fb = RE_FALLBACK_LABEL.exec(head);
        if (!fb) continue;
        label = labelKey(fb[1]);
        labelStartInClause = prevTokenEnd + fb.index;
        labelEndInClause = labelStartInClause + fb[1].length;
        matchedFields = findMatchingScopeFields(scope, label);
        clausePrefix = clause.text.slice(0, labelStartInClause);
        betweenText = clause.text.slice(labelEndInClause, token.start);
      }

      const nextMentionStart = fieldMentions.find(m => m.start >= token.end)?.start ?? clause.text.length;
      const nextTokenStart = tIdx + 1 < valueTokens.length ? valueTokens[tIdx + 1].start : clause.text.length;
      const suffixLimit = Math.min(clause.text.length, nextMentionStart, nextTokenStart, token.end + 20);
      const suffixText = clause.text.slice(token.end, suffixLimit);

      const contextFlags = detectContextFlags(clausePrefix, betweenText, suffixText, token.parsed);
      const anchorStart = clause.start + (labelStartInClause >= 0 ? labelStartInClause : token.start);
      const anchorEnd = clause.start + token.end;
      const anchor: EvidenceHighlightAnchor = {
        start: anchorStart,
        end: anchorEnd,
        text: originalText.slice(anchorStart, anchorEnd),
        clause_start: clause.start,
        clause_end: clause.end,
        clause_text: clause.text,
        line_number: clause.lineNumber,
        value_start: clause.start + token.start,
        value_end: clause.start + token.end,
        label_start: labelStartInClause >= 0 ? clause.start + labelStartInClause : undefined,
        label_end: labelEndInClause >= 0 ? clause.start + labelEndInClause : undefined,
      };

      readings.push({
        label,
        matched_fields: matchedFields,
        value: token.parsed.value,
        unit: token.parsed.unit,
        raw_value_text: token.rawText,
        text: clause.text.slice(0, 240),
        highlight_anchor: anchor,
        context_flags: contextFlags,
        industrial_value: token.parsed.kind === 'non_exact' ? token.parsed.industrial : null,
      });
    }
  }

  return readings;
}

function readingMatchesClaimedParam(
  reading: ContextualReading,
  claimedLabel: string,
  claimedFields: RecognitionFieldRow[],
): boolean {
  if (labelKey(reading.label) === labelKey(claimedLabel)) return true;
  if (claimedFields.length && reading.matched_fields.length) {
    return reading.matched_fields.some(rf =>
      claimedFields.some(cf => cf.kind === rf.kind && cf.row_id === rf.row_id),
    );
  }
  return false;
}

function toTarget(fields: RecognitionFieldRow[]): RecognitionTarget | null {
  if (fields.length !== 1) return null;
  const { kind, row_id, field_code, field_name, unit } = fields[0];
  return { kind, row_id, field_code, field_name, unit };
}

function nonExactMatchesClaimedValue(industrial: IndustrialValueState, claimedValue: number): boolean {
  if (industrial.detectionLimit !== null && industrial.detectionLimit === claimedValue) return true;
  if (industrial.nominalValue !== null && industrial.nominalValue === claimedValue) return true;
  if (industrial.lowerBound !== null && industrial.lowerBound === claimedValue) return true;
  if (industrial.upperBound !== null && industrial.upperBound === claimedValue) return true;
  if (industrial.status === 'ambiguous_decimal_comma') {
    const asDot = Number.parseFloat(industrial.raw.replace(',', '.'));
    const asStrip = Number.parseFloat(industrial.raw.replace(/,/g, ''));
    if ((Number.isFinite(asDot) && asDot === claimedValue) || (Number.isFinite(asStrip) && asStrip === claimedValue)) {
      return true;
    }
  }
  return false;
}

function blockReasonFromContextFlags(flags: RecognitionContextFlag[]): RecognitionBlockReason | null {
  if (flags.includes('negated')) return 'NEGATED_CONTEXT';
  if (
    flags.includes('historical') ||
    flags.includes('target_or_plan') ||
    flags.includes('limit_or_alarm') ||
    flags.includes('relative_delta')
  ) {
    return 'NON_ACTUAL_CONTEXT';
  }
  if (flags.includes('non_exact_value')) return 'NON_EXACT_VALUE';
  return null;
}

export function evidenceForExtractedText(
  value: { field_name: string; value: number; unit?: string },
  explicitLines: ExplicitReading[],
  scope: TaskRecognitionScope,
  contextualReadings?: ContextualReading[],
): RecognitionReceipt {
  const claimedFields = scope.processCode ? findMatchingScopeFields(scope, value.field_name) : [];
  const claimedTarget = toTarget(claimedFields);

  if (!Number.isFinite(value.value)) {
    return {
      task_id: scope.taskId,
      raw_label: value.field_name,
      source_text: '',
      value: null,
      source_unit: value.unit || null,
      target: claimedTarget,
      block_reason: 'NON_EXACT_VALUE',
      requires_manual_approval: true,
      review_status: 'blocked',
      highlight_anchor: null,
      context_flags: ['non_exact_value'],
      industrial_value: null,
    };
  }

  // 优先走上下文语义证据链（支持自然语言复句 + 原文高亮锚点 + 四类反例防线）
  if (Array.isArray(contextualReadings)) {
    const sameParamReadings = contextualReadings.filter(r =>
      readingMatchesClaimedParam(r, value.field_name, claimedFields),
    );

    const sameValueReadings = sameParamReadings.filter(r => r.value !== null && r.value === value.value);
    if (sameValueReadings.length > 0) {
      // 优先挑选无反例且单位一致的有效实测读数；若仅有被反例标记的读数，则按反例阻断并给出高亮锚点
      const ranked = [...sameValueReadings].sort((a, b) => {
        const aClean = a.context_flags.length === 0 ? 0 : 1;
        const bClean = b.context_flags.length === 0 ? 0 : 1;
        if (aClean !== bClean) return aClean - bClean;
        const aUnitOk = a.unit && value.unit && hasMatchingUnit(a.unit, value.unit) ? 0 : 1;
        const bUnitOk = b.unit && value.unit && hasMatchingUnit(b.unit, value.unit) ? 0 : 1;
        return aUnitOk - bUnitOk;
      });
      const chosen = ranked[0];
      const contextBlock = blockReasonFromContextFlags(chosen.context_flags);
      if (contextBlock) {
        return {
          task_id: scope.taskId,
          raw_label: value.field_name,
          source_text: chosen.text,
          value: value.value,
          source_unit: chosen.unit,
          target: claimedTarget,
          block_reason: contextBlock,
          requires_manual_approval: true,
          review_status: 'blocked',
          highlight_anchor: chosen.highlight_anchor,
          context_flags: [...chosen.context_flags],
          industrial_value: chosen.industrial_value,
        };
      }

      // 原文未带单位：绝不采信模型凭空补造的单位
      if (!chosen.unit) {
        return {
          task_id: scope.taskId,
          raw_label: value.field_name,
          source_text: chosen.text,
          value: chosen.value,
          source_unit: null,
          target: claimedTarget,
          block_reason: !scope.processCode
            ? 'NO_TASK_SCOPE'
            : claimedFields.length === 0
              ? 'NO_FIELD'
              : claimedFields.length > 1
                ? 'AMBIGUOUS_FIELD'
                : 'MISSING_UNIT',
          requires_manual_approval: true,
          review_status: 'blocked',
          highlight_anchor: chosen.highlight_anchor,
          context_flags: [],
          industrial_value: null,
        };
      }

      // 模型声称的单位与原文实际单位不符：阻断为 UNIT_MISMATCH
      if (value.unit && !hasMatchingUnit(chosen.unit, value.unit)) {
        return {
          task_id: scope.taskId,
          raw_label: value.field_name,
          source_text: chosen.text,
          value: chosen.value,
          source_unit: chosen.unit,
          target: claimedTarget,
          block_reason: 'UNIT_MISMATCH',
          requires_manual_approval: true,
          review_status: 'blocked',
          highlight_anchor: chosen.highlight_anchor,
          context_flags: ['unit_mismatch'],
          industrial_value: null,
        };
      }

      return evidenceForReading(scope, {
        label: chosen.label,
        value: chosen.value as number,
        unit: chosen.unit,
        text: chosen.text,
        highlight_anchor: chosen.highlight_anchor,
        context_flags: [],
      });
    }

    // 反例 1：原文该参数为半定量/坏点/逗号小数，模型强行剥离符号或误改小数（如 <0.01 -> 0.01，12,5 -> 125）
    const nonExactHit = sameParamReadings.find(r =>
      r.industrial_value !== null && nonExactMatchesClaimedValue(r.industrial_value, value.value),
    );
    if (nonExactHit) {
      return {
        task_id: scope.taskId,
        raw_label: value.field_name,
        source_text: nonExactHit.text,
        value: null,
        source_unit: nonExactHit.unit,
        target: claimedTarget,
        block_reason: 'NON_EXACT_VALUE',
        requires_manual_approval: true,
        review_status: 'blocked',
        highlight_anchor: nonExactHit.highlight_anchor,
        context_flags: Array.from(new Set([...nonExactHit.context_flags, 'non_exact_value' as const])),
        industrial_value: nonExactHit.industrial_value,
      };
    }

    // 反例 2：原文该参数存在其他单位的实测值，但模型做了未经声明的私自换算（如 1250 kPa -> 1.25 MPa）
    const unitMismatchSource = sameParamReadings.find(r =>
      r.unit !== null &&
      ((claimedTarget?.unit && !hasMatchingUnit(r.unit, claimedTarget.unit)) ||
        (value.unit && !hasMatchingUnit(r.unit, value.unit))),
    );
    if (unitMismatchSource) {
      return {
        task_id: scope.taskId,
        raw_label: value.field_name,
        source_text: unitMismatchSource.text,
        value: value.value,
        source_unit: unitMismatchSource.unit,
        target: claimedTarget,
        block_reason: 'UNIT_MISMATCH',
        requires_manual_approval: true,
        review_status: 'blocked',
        highlight_anchor: unitMismatchSource.highlight_anchor,
        context_flags: Array.from(new Set([...unitMismatchSource.context_flags, 'unit_mismatch' as const])),
        industrial_value: null,
      };
    }

    // 反例 3：相邻行/相邻参数同值串用（原文存在相同数值，但归属其他参数）
    const otherParamSameValue = contextualReadings.find(r =>
      !readingMatchesClaimedParam(r, value.field_name, claimedFields) &&
      r.value !== null &&
      r.value === value.value,
    );
    if (otherParamSameValue) {
      return {
        task_id: scope.taskId,
        raw_label: value.field_name,
        source_text: otherParamSameValue.text,
        value: value.value,
        source_unit: value.unit || null,
        target: claimedTarget,
        block_reason: 'CROSS_PARAMETER_VALUE',
        requires_manual_approval: true,
        review_status: 'blocked',
        highlight_anchor: otherParamSameValue.highlight_anchor,
        context_flags: ['cross_parameter'],
        industrial_value: null,
      };
    }
  }

  // 兼容旧签名（直接传入 explicitLines 且未传 contextualReadings）
  const source = explicitLines.find(line =>
    labelKey(line.label) === labelKey(value.field_name) &&
    line.value === value.value &&
    (line.unit && value.unit ? hasMatchingUnit(line.unit, value.unit) : !line.unit && !value.unit),
  );
  if (!source) {
    return {
      task_id: scope.taskId,
      raw_label: value.field_name,
      source_text: '',
      value: Number.isFinite(value.value) ? value.value : null,
      source_unit: value.unit || null,
      target: claimedTarget,
      block_reason: 'NO_SOURCE_EVIDENCE',
      requires_manual_approval: true,
      review_status: 'blocked',
      highlight_anchor: null,
      context_flags: [],
      industrial_value: null,
    };
  }
  return evidenceForReading(scope, source);
}
