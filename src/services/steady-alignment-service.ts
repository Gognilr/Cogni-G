import { createHash } from 'crypto';
import type Database from 'better-sqlite3';
import {
  WINDOW_FEATURE_SCHEMA_CURRENT_HASH,
  WINDOW_FEATURE_SCHEMA_V1_HASH,
} from '../shared/ml/window-feature-schema';

/**
 * V6.7 J30：**稳态窗统计口径的兼容哈希集合**。
 *
 * winfeat.v2 只改了一件事：化验配对样本的特征从"整窗统计"改成"该化验值对应的
 * 工况时段统计"。**稳态窗样本那一半口径逐字未变**（window.mean/std 对稳态窗的
 * 定义在 v1 与 v2 里一致），所以按 v1 算出来的窗在 v2 下依然有效，
 * 不能因为契约升版就把存量窗一律判成"契约不一致"——那是制造假冲突。
 *
 * 这里是**显式列举**而不是放宽比较：新写入一律用 CURRENT；集合里每多一个版本，
 * 都必须像这样写清楚"它与当前口径在窗统计上等价"的理由。
 */
const STEADY_WINDOW_COMPATIBLE_SCHEMA_HASHES: readonly string[] = [
  WINDOW_FEATURE_SCHEMA_CURRENT_HASH,
  WINDOW_FEATURE_SCHEMA_V1_HASH,
];
const isCompatibleWindowSchemaHash = (hash: unknown): boolean =>
  typeof hash === 'string' && STEADY_WINDOW_COMPATIBLE_SCHEMA_HASHES.includes(hash);

/**
 * V6.2 I4：稳态、批次、事件和化验时滞的统一对齐契约。
 *
 * 这里不计算 R/PELT 本身；它只负责回答“哪些字段必须存在、这个时间窗是否
 * 被事件污染、多个采样速率是否有明确对齐政策、标签是否有可复现的时滞口径”。
 * 判稳算法和 ML 特征生成都必须消费同一份结果，不能各自猜测。
 */
export const STEADY_ALIGNMENT_CONTRACT = 'steady_alignment.v1';
export const STEADY_ALIGNMENT_POLICY_VERSION = 'steady_alignment_policy.v1';

export type AlignmentStatus = 'READY' | 'DEGRADED' | 'BLOCKED';
export type RequirementSource = 'EXPLICIT_PROFILE' | 'FIELD_DICTIONARY_FALLBACK';

export interface MultiRatePolicy {
  mode: 'SAME_RATE_ONLY' | 'RESAMPLE_TO_SLOWEST' | 'EXPLICIT_GRID';
  grid_seconds?: number;
  tolerance_seconds?: number;
  max_gap_factor?: number;
}

export interface LagPolicy {
  resolution: 'FIXED' | 'ALLOWED_RANGE';
  aggregation: 'mean' | 'median' | 'nearest' | 'window_mean';
}

export interface SteadyRequirementProfile {
  profile_id: string;
  process_code: string;
  product_field_code: string;
  operating_condition_key: string;
  required_fields: string[];
  multi_rate_policy: MultiRatePolicy | null;
  lag_policy: LagPolicy | null;
  feature_schema_hash: string;
  policy_sha256: string;
  enabled: number;
}

export interface AlignmentIssue {
  code: string;
  detail: string;
  blocking: boolean;
}

export interface RequirementResolution {
  source: RequirementSource;
  process_code: string | null;
  product_field_code: string | null;
  operating_condition_key: string;
  profile_id: string | null;
  required_fields: string[];
  multi_rate_policy: MultiRatePolicy | null;
  lag_policy: LagPolicy | null;
  feature_schema_hash: string;
  policy_sha256: string;
  issues: AlignmentIssue[];
}

export interface WindowAlignmentAssessment {
  status: AlignmentStatus;
  requirement: RequirementResolution;
  issues: AlignmentIssue[];
  event_ids: number[];
  event_blockers: Array<{ event_id: number; event_type: string; severity: string; started_at: string; ended_at: string | null }>;
  observed_field_codes: string[];
  sampling_periods_s: Record<string, number | null>;
  alignment_policy_sha256: string;
}

export interface LabelWindowCandidate {
  window_id: number;
  startMs: number;
  endMs: number;
  lagMinutes: number;
  legacyUnverified: boolean;
}

export interface LabelAlignmentResult {
  status: AlignmentStatus;
  candidates: LabelWindowCandidate[];
  lag_minutes_min: number | null;
  lag_minutes_max: number | null;
  aggregation: LagPolicy['aggregation'] | null;
  policy_source: 'QUALITY_LAG_CONFIG' | 'FIELD_DICTIONARY_LEGACY' | 'NONE';
  reason_codes: string[];
  reason_detail: string[];
  policy_sha256: string;
}

interface ProfileRow {
  profile_id: string;
  process_code: string;
  product_field_code: string;
  operating_condition_key: string;
  required_fields_json: string;
  multi_rate_policy_json: string;
  lag_policy_json: string;
  feature_schema_hash: string;
  policy_sha256: string;
  enabled: number;
}

interface EventRow {
  event_id: number;
  task_id: number | null;
  event_type: string;
  severity: string;
  started_at: string;
  ended_at: string | null;
  affected_node_ids_json: string | null;
}

interface WindowLike {
  window_id: number;
  win_start: string;
  win_end: string;
  stats_json: string;
  process_code?: string | null;
}

const BLOCKING_EVENT_TYPES = new Set([
  'drum_switch', 'feed_change', 'steam_adjust', 'quench', 'power_dip',
  'shutdown', 'startup', 'instrument_fault', 'mode_change', 'grade_change',
]);

const ALLOWED_AGGREGATIONS = new Set<LagPolicy['aggregation']>(['mean', 'median', 'nearest', 'window_mean']);

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => [key, stableValue(item)]));
  }
  return value;
}

function stableJson(value: unknown): string {
  return JSON.stringify(stableValue(value));
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function computeSteadyRequirementPolicySha256(input: {
  process_code: string;
  product_field_code?: string | null;
  operating_condition_key?: string | null;
  required_fields: string[];
  multi_rate_policy?: MultiRatePolicy | null;
  lag_policy?: LagPolicy | null;
  feature_schema_hash?: string;
}): string {
  return sha256(stableJson({
    contract: STEADY_ALIGNMENT_CONTRACT,
    policy_version: STEADY_ALIGNMENT_POLICY_VERSION,
    process_code: input.process_code,
    product_field_code: input.product_field_code || '',
    operating_condition_key: input.operating_condition_key || 'DEFAULT',
    required_fields: [...input.required_fields].sort(),
    multi_rate_policy: input.multi_rate_policy || null,
    lag_policy: input.lag_policy || null,
    feature_schema_hash: input.feature_schema_hash || WINDOW_FEATURE_SCHEMA_CURRENT_HASH,
  }));
}

function issue(code: string, detail: string, blocking: boolean): AlignmentIssue {
  return { code, detail, blocking };
}

function parseJsonObject<T>(raw: string | null | undefined, fallback: T): T {
  try {
    const parsed = JSON.parse(raw || '');
    return parsed && typeof parsed === 'object' ? parsed as T : fallback;
  } catch {
    return fallback;
  }
}

function parseFieldList(raw: string): string[] | null {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const values = parsed.map(value => typeof value === 'string' ? value.trim() : '').filter(Boolean);
    return values.length === parsed.length ? [...new Set(values)].sort() : null;
  } catch {
    return null;
  }
}

function isFinitePositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function parsePolicy<T extends MultiRatePolicy | LagPolicy>(raw: string, kind: 'multi' | 'lag'): { value: T | null; error: string | null } {
  const value = parseJsonObject<T | null>(raw, null);
  if (value == null) return { value: null, error: null };
  if (kind === 'multi') {
    const multi = value as MultiRatePolicy;
    if (!['SAME_RATE_ONLY', 'RESAMPLE_TO_SLOWEST', 'EXPLICIT_GRID'].includes(multi.mode)) {
      return { value: null, error: 'MULTI_RATE_POLICY_INVALID_MODE' };
    }
    if (multi.mode === 'EXPLICIT_GRID' && !isFinitePositive(multi.grid_seconds)) {
      return { value: null, error: 'MULTI_RATE_POLICY_MISSING_GRID' };
    }
    if (multi.tolerance_seconds != null && !isFinitePositive(multi.tolerance_seconds)) {
      return { value: null, error: 'MULTI_RATE_POLICY_INVALID_TOLERANCE' };
    }
    if (multi.max_gap_factor != null && !isFinitePositive(multi.max_gap_factor)) {
      return { value: null, error: 'MULTI_RATE_POLICY_INVALID_GAP_FACTOR' };
    }
  } else {
    const lag = value as LagPolicy;
    if (!['FIXED', 'ALLOWED_RANGE'].includes(lag.resolution) || !ALLOWED_AGGREGATIONS.has(lag.aggregation)) {
      return { value: null, error: 'LAG_POLICY_INVALID' };
    }
  }
  return { value, error: null };
}

function rangesOverlap(startMs: number, endMs: number, otherStartMs: number, otherEndMs: number): boolean {
  return startMs <= otherEndMs && otherStartMs <= endMs;
}

export class SteadyAlignmentService {
  constructor(private readonly db: Database.Database) {}

  listProfiles(): SteadyRequirementProfile[] {
    if (!this.tableExists('steady_state_requirement_profiles')) return [];
    const rows = this.db.prepare(
      `SELECT profile_id, process_code, product_field_code, operating_condition_key,
              required_fields_json, multi_rate_policy_json, lag_policy_json,
              feature_schema_hash, policy_sha256, enabled
         FROM steady_state_requirement_profiles
        WHERE enabled = 1 ORDER BY process_code, product_field_code, operating_condition_key, profile_id`
    ).all() as ProfileRow[];
    return rows.map(row => this.parseProfile(row));
  }

  resolveRequirement(processCode: string | null, productFieldCode?: string | null, operatingConditionKey = 'DEFAULT'): RequirementResolution {
    const process = processCode?.trim() || null;
    const product = productFieldCode?.trim() || '';
    const condition = operatingConditionKey?.trim() || 'DEFAULT';
    const profile = this.findProfile(process, product, condition);
    if (profile) {
      const issues = this.profileIssues(profile);
      return {
        source: 'EXPLICIT_PROFILE',
        process_code: process,
        product_field_code: product || null,
        operating_condition_key: condition,
        profile_id: profile.profile_id,
        required_fields: profile.required_fields,
        multi_rate_policy: profile.multi_rate_policy,
        lag_policy: profile.lag_policy,
        feature_schema_hash: profile.feature_schema_hash,
        policy_sha256: profile.policy_sha256,
        issues,
      };
    }

    const fields = process
      ? this.db.prepare(
        `SELECT field_code FROM field_dictionary
          WHERE is_steady_required = 1 AND (process_code = ? OR process_code IS NULL)
          ORDER BY field_code`
      ).all(process).map((r: unknown) => (r as { field_code: string }).field_code)
      : this.db.prepare(
        `SELECT field_code FROM field_dictionary
          WHERE is_steady_required = 1 AND process_code IS NULL ORDER BY field_code`
      ).all().map((r: unknown) => (r as { field_code: string }).field_code);
    return {
      source: 'FIELD_DICTIONARY_FALLBACK',
      process_code: process,
      product_field_code: product || null,
      operating_condition_key: condition,
      profile_id: null,
      required_fields: fields,
      multi_rate_policy: null,
      lag_policy: null,
      feature_schema_hash: WINDOW_FEATURE_SCHEMA_CURRENT_HASH,
      policy_sha256: sha256(stableJson({ contract: STEADY_ALIGNMENT_CONTRACT, source: 'field_dictionary', process, fields })),
      issues: [],
    };
  }

  assessWindow(input: {
    processCode: string | null;
    productFieldCode?: string | null;
    operatingConditionKey?: string;
    startIso: string;
    endIso: string;
    observedFieldCodes: string[];
    fieldPoints?: Record<string, number>;
  }): WindowAlignmentAssessment {
    const requirement = this.resolveRequirement(input.processCode, input.productFieldCode, input.operatingConditionKey || 'DEFAULT');
    const issues = [...requirement.issues];
    const observed = new Set(input.observedFieldCodes);
    const points = input.fieldPoints || {};
    const missing = requirement.required_fields.filter(field => !observed.has(field) || (points[field] != null && points[field] < 5));
    if (missing.length > 0) {
      issues.push(issue('REQUIRED_STEADY_FIELD_MISSING', `缺少必需稳态字段或窗口内样本不足：${missing.join(',')}`, true));
    }

    const eventResult = this.overlappingEvents(input.processCode, input.startIso, input.endIso);
    for (const blocker of eventResult.blockers) {
      // 没有显式 I4 profile 的存量识别只记录事件并降级，避免把历史上的开放事件
      // 误当成已配置的工艺阻断规则；显式 profile 才能把事件阻断作为新窗口硬门。
      issues.push(issue(
        'EVENT_OVERLAPS_STEADY_WINDOW',
        `事件 ${blocker.event_id}/${blocker.event_type} ${blocker.started_at} 与稳态窗重叠`,
        requirement.source === 'EXPLICIT_PROFILE',
      ));
    }

    const rate = this.assessSamplingRates(requirement, requirement.required_fields);
    issues.push(...rate.issues);
    const blocking = issues.some(item => item.blocking);
    const status: AlignmentStatus = blocking ? 'BLOCKED' : rate.degraded ? 'DEGRADED' : 'READY';
    return {
      status,
      requirement,
      issues,
      event_ids: eventResult.events.map(event => event.event_id),
      event_blockers: eventResult.blockers,
      observed_field_codes: [...observed].sort(),
      sampling_periods_s: rate.periods,
      alignment_policy_sha256: sha256(stableJson({
        contract: STEADY_ALIGNMENT_CONTRACT,
        requirement_policy_sha256: requirement.policy_sha256,
        sampling_periods_s: rate.periods,
        feature_schema_hash: requirement.feature_schema_hash,
      })),
    };
  }

  alignLabelToWindows(input: {
    labelFieldCode: string;
    processCode: string | null;
    labelSampledAt: string;
    windows: WindowLike[];
  }): LabelAlignmentResult {
    const labelMs = Date.parse(input.labelSampledAt);
    if (!Number.isFinite(labelMs)) {
      return this.labelBlocked('INVALID_LABEL_TIMESTAMP', '化验标签时间戳无法解析');
    }
    const requirement = this.resolveRequirement(input.processCode, input.labelFieldCode, 'DEFAULT');
    const lag = this.resolveLagPolicy(input.labelFieldCode, input.processCode, requirement);
    if (lag.blocked) return this.labelBlocked(lag.code, lag.detail, lag.min, lag.max, lag.aggregation, lag.source, lag.policySha256);
    if (lag.min == null || lag.max == null) return this.labelBlocked('LAG_POLICY_MISSING', '没有可复现的标签时滞配置');

    const candidates: LabelWindowCandidate[] = [];
    const reasonCodes: string[] = [];
    const reasonDetail: string[] = [];
    // 大批量配对时，窗口通常按时间升序且互不重叠。先把候选范围裁到
    // [label-lag.max, label-lag.min]，避免每个标签都重新扫描整段历史窗口。
    // 若调用方传入的窗口不是单调序列，则退回原来的全量扫描语义。
    let candidateStart = 0;
    let candidateEnd = input.windows.length;
    const ordered = input.windows.length < 2 || input.windows.every((window, index) => {
      if (index === 0) return true;
      const previous = input.windows[index - 1];
      return Date.parse(previous.win_start) <= Date.parse(window.win_start)
        && Date.parse(previous.win_end) <= Date.parse(window.win_end);
    });
    if (ordered) {
      const upperBoundMs = labelMs - lag.min * 60_000;
      let low = 0;
      let high = input.windows.length;
      while (low < high) {
        const mid = (low + high) >> 1;
        if (Date.parse(input.windows[mid].win_start) <= upperBoundMs) low = mid + 1;
        else high = mid;
      }
      candidateEnd = low;
      const lowerBoundMs = labelMs - lag.max * 60_000;
      low = 0;
      high = candidateEnd;
      while (low < high) {
        const mid = (low + high) >> 1;
        if (Date.parse(input.windows[mid].win_end) < lowerBoundMs) low = mid + 1;
        else high = mid;
      }
      candidateStart = low;
    }
    for (let windowIndex = candidateStart; windowIndex < candidateEnd; windowIndex++) {
      const window = input.windows[windowIndex];
      const startMs = Date.parse(window.win_start);
      const endMs = Date.parse(window.win_end);
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) continue;
      if (input.processCode && window.process_code !== input.processCode) continue;
      if (!input.processCode && window.process_code) continue;

      const parsed = parseJsonObject<Record<string, unknown>>(window.stats_json, {});
      const meta = parsed.__meta && typeof parsed.__meta === 'object' ? parsed.__meta as Record<string, unknown> : null;
      const isI4Window = meta?.i4_contract === STEADY_ALIGNMENT_CONTRACT;
      let legacyUnverified = !isI4Window;
      // 存量窗口可能没有 I4 元数据：允许只读兼容，但明确标为 DEGRADED。
      // 新窗口必须携带 I4 元数据，才能消费 profile、事件和多速率对齐结论。
      if (isI4Window) {
        if (requirement.issues.length > 0) {
          reasonCodes.push(...requirement.issues.map(item => item.code));
          reasonDetail.push(...requirement.issues.map(item => item.detail));
          continue;
        }
        const observed = Object.keys(parsed).filter(key => !key.startsWith('__'));
        const fieldPoints: Record<string, number> = {};
        for (const field of observed) {
          const item = parsed[field];
          if (item && typeof item === 'object' && typeof (item as { n?: unknown }).n === 'number') {
            fieldPoints[field] = Number((item as { n: number }).n);
          }
        }
        const assessment = this.assessWindow({
          processCode: input.processCode,
          productFieldCode: input.labelFieldCode,
          startIso: window.win_start,
          endIso: window.win_end,
          observedFieldCodes: observed,
          fieldPoints,
        });
        // 存量字段字典可能只有 is_steady_key、尚未声明 I4 必需字段/采样周期。
        // 检测器仍会写入 I4 元数据，但这种窗口只能按降级兼容路径读取，不能冒充 READY。
        // 显式 profile 的 DEGRADED/BLOCKED 仍严格拒绝，避免新契约绕过完整性门。
        const legacyFallbackDegraded = requirement.source === 'FIELD_DICTIONARY_FALLBACK';
        if (assessment.status !== 'READY' && !legacyFallbackDegraded) {
          reasonCodes.push(...assessment.issues.filter(item => item.blocking || assessment.status === 'DEGRADED').map(item => item.code));
          reasonDetail.push(...assessment.issues.filter(item => item.blocking || assessment.status === 'DEGRADED').map(item => item.detail));
          continue;
        }
        if (assessment.issues.some(item => item.blocking)) {
          reasonCodes.push(...assessment.issues.filter(item => item.blocking).map(item => item.code));
          reasonDetail.push(...assessment.issues.filter(item => item.blocking).map(item => item.detail));
          continue;
        }
        if (assessment.status !== 'READY') legacyUnverified = true;
        if (meta?.feature_schema_hash && !isCompatibleWindowSchemaHash(meta.feature_schema_hash)) {
          reasonCodes.push('FEATURE_SCHEMA_MISMATCH');
          reasonDetail.push(`稳态窗 feature schema=${String(meta.feature_schema_hash)}，期望=${STEADY_WINDOW_COMPATIBLE_SCHEMA_HASHES.join(" 或 ")}`);
          continue;
        }
      }

      const eventResult = this.overlappingEvents(input.processCode, window.win_start, window.win_end);
      if (eventResult.blockers.length > 0) {
        reasonCodes.push('EVENT_OVERLAPS_STEADY_WINDOW');
        reasonDetail.push(...eventResult.blockers.map(item => `事件 ${item.event_id}/${item.event_type} 阻断标签配对`));
        continue;
      }

      // 允许 lag 配置为一个范围，但不猜值：选择落在唯一窗口内的最小合法整数 lag，
      // 该选择是确定性的，且范围/策略会随配对记录落库。
      const allowedWindowLagMin = Math.ceil((labelMs - endMs) / 60_000);
      const allowedWindowLagMax = Math.floor((labelMs - startMs) / 60_000);
      const chosenMin = Math.max(lag.min, allowedWindowLagMin);
      const chosenMax = Math.min(lag.max, allowedWindowLagMax);
      if (chosenMin <= chosenMax) {
        candidates.push({ window_id: window.window_id, startMs, endMs, lagMinutes: chosenMin, legacyUnverified });
      }
    }

    const dedupCodes = [...new Set(reasonCodes)];
    const status: AlignmentStatus = candidates.length > 0
      ? (candidates.some(candidate => !candidate.legacyUnverified) ? 'READY' : 'DEGRADED')
      : (dedupCodes.length > 0 ? 'BLOCKED' : 'DEGRADED');
    return {
      status,
      candidates,
      lag_minutes_min: lag.min,
      lag_minutes_max: lag.max,
      aggregation: lag.aggregation,
      policy_source: lag.source,
      reason_codes: dedupCodes,
      reason_detail: [...new Set(reasonDetail)],
      policy_sha256: lag.policySha256,
    };
  }

  private labelBlocked(
    code: string,
    detail: string,
    min: number | null = null,
    max: number | null = null,
    aggregation: LagPolicy['aggregation'] | null = null,
    source: LabelAlignmentResult['policy_source'] = 'NONE',
    policySha256 = '',
  ): LabelAlignmentResult {
    return {
      status: 'BLOCKED', candidates: [], lag_minutes_min: min, lag_minutes_max: max,
      aggregation, policy_source: source, reason_codes: [code], reason_detail: [detail], policy_sha256: policySha256,
    };
  }

  private resolveLagPolicy(labelFieldCode: string, processCode: string | null, requirement: RequirementResolution): {
    min: number | null; max: number | null; aggregation: LagPolicy['aggregation'] | null;
    source: LabelAlignmentResult['policy_source']; policySha256: string; blocked: boolean; code: string; detail: string;
  } {
    const processFields = processCode
      ? new Set((this.db.prepare('SELECT field_code FROM field_dictionary WHERE process_code = ?').all(processCode) as Array<{ field_code: string }>).map(row => row.field_code))
      : null;
    const configs = this.tableExists('quality_lag_configs')
      ? this.db.prepare(
        `SELECT quality_field_code, process_field_code, lag_minutes_min, lag_minutes_max, aggregation
           FROM quality_lag_configs
          WHERE quality_field_code = ? AND enabled = 1 ORDER BY id`
      ).all(labelFieldCode) as Array<{ quality_field_code: string; process_field_code: string; lag_minutes_min: number; lag_minutes_max: number; aggregation: string }>
      : [];
    const scoped = processFields ? configs.filter(row => processFields.has(row.process_field_code)) : configs;
    if (scoped.length > 0) {
      const signatures = new Set(scoped.map(row => `${row.lag_minutes_min}|${row.lag_minutes_max}|${row.aggregation}`));
      if (signatures.size !== 1) {
        return { min: null, max: null, aggregation: null, source: 'QUALITY_LAG_CONFIG', policySha256: '', blocked: true, code: 'AMBIGUOUS_LAG_POLICY', detail: `字段 ${labelFieldCode} 存在多个互相冲突的启用时滞策略` };
      }
      const row = scoped[0];
      const min = Number(row.lag_minutes_min), max = Number(row.lag_minutes_max);
      if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max < min || !ALLOWED_AGGREGATIONS.has(row.aggregation as LagPolicy['aggregation'])) {
        return { min: null, max: null, aggregation: null, source: 'QUALITY_LAG_CONFIG', policySha256: '', blocked: true, code: 'LAG_POLICY_INVALID', detail: `字段 ${labelFieldCode} 的时滞范围或聚合方式无效` };
      }
      const policy = { source: 'quality_lag_configs', labelFieldCode, processFieldCodes: scoped.map(row => row.process_field_code).sort(), min, max, aggregation: row.aggregation };
      return { min, max, aggregation: row.aggregation as LagPolicy['aggregation'], source: 'QUALITY_LAG_CONFIG', policySha256: sha256(stableJson(policy)), blocked: false, code: '', detail: '' };
    }

    const field = this.db.prepare('SELECT lag_minutes FROM field_dictionary WHERE field_code = ?').get(labelFieldCode) as { lag_minutes: number | null } | undefined;
    const legacy = Number(field?.lag_minutes);
    if (!Number.isInteger(legacy) || legacy < 0) {
      return { min: null, max: null, aggregation: null, source: 'NONE', policySha256: '', blocked: true, code: 'LAG_POLICY_MISSING', detail: `字段 ${labelFieldCode} 没有质量时滞策略，legacy lag_minutes 也不可用` };
    }
    const policy = { source: 'field_dictionary.lag_minutes', labelFieldCode, processCode, legacy };
    return { min: legacy, max: legacy, aggregation: 'mean', source: 'FIELD_DICTIONARY_LEGACY', policySha256: sha256(stableJson(policy)), blocked: false, code: '', detail: '' };
  }

  private assessSamplingRates(requirement: RequirementResolution, fields: string[]): {
    periods: Record<string, number | null>; degraded: boolean; issues: AlignmentIssue[];
  } {
    const periods: Record<string, number | null> = {};
    // 旧版字段字典可能只有 is_steady_key 而尚未配置 I4 必需字段；保留识别/展示兼容，
    // 但明确降级，不把“尚未配置”伪装成 READY。显式 profile 的空字段仍由 profileIssues 阻断。
    if (fields.length === 0) return { periods, degraded: true, issues: [issue('NO_REQUIRED_STEADY_FIELDS', '没有可用于对齐的必需稳态字段', false)] };
    const rows = this.tableExists('field_dictionary')
      ? this.db.prepare(`SELECT field_code, sampling_period_s FROM field_dictionary WHERE field_code IN (${fields.map(() => '?').join(',')})`).all(...fields) as Array<{ field_code: string; sampling_period_s: number | null }>
      : [];
    for (const field of fields) periods[field] = null;
    for (const row of rows) periods[row.field_code] = isFinitePositive(row.sampling_period_s) ? row.sampling_period_s : null;
    const known = [...new Set(Object.values(periods).filter((value): value is number => isFinitePositive(value)))];
    const hasUnknown = Object.values(periods).some(value => value == null);
    if (known.length <= 1 && !hasUnknown) return { periods, degraded: false, issues: [] };

    const policy = requirement.multi_rate_policy;
    if (known.length > 1 && policy?.mode === 'SAME_RATE_ONLY') {
      return { periods, degraded: false, issues: [issue('MULTI_RATE_NOT_ALLOWED', `采样周期不一致（${known.join(',')}s），当前 profile 只允许同速率`, true)] };
    }
    if (known.length > 1 && !policy) {
      return { periods, degraded: true, issues: [issue('MULTI_RATE_POLICY_MISSING', `采样周期不一致（${known.join(',')}s），未提供显式多速率对齐策略`, false)] };
    }
    if (hasUnknown) {
      return { periods, degraded: true, issues: [issue('SAMPLING_PERIOD_MISSING', '至少一个必需字段没有声明 sampling_period_s，无法证明多速率网格完整', false)] };
    }
    if (policy?.mode === 'EXPLICIT_GRID' && !isFinitePositive(policy.grid_seconds)) {
      return { periods, degraded: false, issues: [issue('MULTI_RATE_POLICY_MISSING_GRID', 'EXPLICIT_GRID 缺少有效 grid_seconds', true)] };
    }
    return { periods, degraded: false, issues: [] };
  }

  private overlappingEvents(processCode: string | null, startIso: string, endIso: string): {
    events: EventRow[]; blockers: WindowAlignmentAssessment['event_blockers'];
  } {
    if (!this.tableExists('process_events')) return { events: [], blockers: [] };
    const rows = this.db.prepare(
      `SELECT event_id, task_id, event_type, severity, started_at, ended_at, affected_node_ids_json
         FROM process_events
        WHERE started_at <= ? AND (ended_at IS NULL OR ended_at >= ?)
        ORDER BY started_at, event_id`
    ).all(endIso, startIso) as EventRow[];
    const taskProcess = new Map<number, string | null>();
    const nodeProcess = new Map<string, string | null>();
    for (const row of rows) {
      if (row.task_id != null && this.tableExists('analysis_tasks') && !taskProcess.has(row.task_id)) {
        const task = this.db.prepare('SELECT process_code FROM analysis_tasks WHERE id = ?').get(row.task_id) as { process_code: string | null } | undefined;
        taskProcess.set(row.task_id, task?.process_code ?? null);
      }
      if (row.affected_node_ids_json) {
        const ids = parseJsonObject<unknown[]>(row.affected_node_ids_json, []);
        for (const id of ids) {
          if (typeof id !== 'string' || nodeProcess.has(id) || !this.tableExists('cp_graph_nodes')) continue;
          const node = this.db.prepare('SELECT process_code FROM cp_graph_nodes WHERE node_id = ?').get(id) as { process_code: string | null } | undefined;
          nodeProcess.set(id, node?.process_code ?? null);
        }
      }
    }
    const relevant: EventRow[] = [];
    for (const row of rows) {
      const scopes = new Set<string>();
      if (row.task_id != null) {
        const process = taskProcess.get(row.task_id);
        if (process) scopes.add(process);
      }
      for (const id of parseJsonObject<unknown[]>(row.affected_node_ids_json, [])) {
        if (typeof id === 'string') {
          const process = nodeProcess.get(id);
          if (process) scopes.add(process);
        }
      }
      if (processCode && scopes.size > 0 && !scopes.has(processCode)) continue;
      // 无工艺归属的事件是装置级事件，对所有工艺生效；未指定工艺时也保留它。
      relevant.push(row);
    }
    const blockers = relevant
      .filter(row => BLOCKING_EVENT_TYPES.has(String(row.event_type).toLowerCase()) || String(row.severity).toLowerCase() !== 'info')
      .map(row => ({ event_id: row.event_id, event_type: row.event_type, severity: row.severity, started_at: row.started_at, ended_at: row.ended_at }));
    return { events: relevant, blockers };
  }

  private parseProfile(row: ProfileRow): SteadyRequirementProfile {
    const fields = parseFieldList(row.required_fields_json) || [];
    const multi = parsePolicy<MultiRatePolicy>(row.multi_rate_policy_json, 'multi');
    const lag = parsePolicy<LagPolicy>(row.lag_policy_json, 'lag');
    return {
      profile_id: row.profile_id,
      process_code: row.process_code,
      product_field_code: row.product_field_code || '',
      operating_condition_key: row.operating_condition_key || 'DEFAULT',
      required_fields: fields,
      multi_rate_policy: multi.value,
      lag_policy: lag.value,
      feature_schema_hash: row.feature_schema_hash || WINDOW_FEATURE_SCHEMA_CURRENT_HASH,
      policy_sha256: row.policy_sha256,
      enabled: row.enabled,
    };
  }

  private profileIssues(profile: SteadyRequirementProfile): AlignmentIssue[] {
    const issues: AlignmentIssue[] = [];
    if (profile.required_fields.length === 0) issues.push(issue('REQUIRED_PROFILE_EMPTY', `profile ${profile.profile_id} 没有 required_fields`, true));
    const fields = this.tableExists('field_dictionary') && profile.required_fields.length > 0
      ? this.db.prepare(`SELECT field_code FROM field_dictionary WHERE field_code IN (${profile.required_fields.map(() => '?').join(',')})`).all(...profile.required_fields) as Array<{ field_code: string }>
      : [];
    const existing = new Set(fields.map(row => row.field_code));
    const missing = profile.required_fields.filter(field => !existing.has(field));
    if (missing.length > 0) issues.push(issue('PROFILE_FIELD_NOT_FOUND', `profile ${profile.profile_id} 引用了不存在的字段：${missing.join(',')}`, true));
    const multi = parsePolicy<MultiRatePolicy>(JSON.stringify(profile.multi_rate_policy), 'multi');
    const lag = parsePolicy<LagPolicy>(JSON.stringify(profile.lag_policy), 'lag');
    if (multi.error) issues.push(issue(multi.error, `profile ${profile.profile_id} 的多速率策略无效`, true));
    if (lag.error) issues.push(issue(lag.error, `profile ${profile.profile_id} 的时滞策略无效`, true));
    const expectedHash = computeSteadyRequirementPolicySha256(profile);
    if (!/^[0-9a-f]{64}$/i.test(profile.policy_sha256) || profile.policy_sha256.toLowerCase() !== expectedHash.toLowerCase()) {
      issues.push(issue('PROFILE_POLICY_HASH_MISMATCH', `profile ${profile.profile_id} 的 policy_sha256 与配置内容不一致`, true));
    }
    if (!isCompatibleWindowSchemaHash(profile.feature_schema_hash)) {
      issues.push(issue('FEATURE_SCHEMA_MISMATCH', `profile ${profile.profile_id} 未绑定当前窗口特征 schema`, true));
    }
    return issues;
  }

  private findProfile(processCode: string | null, productFieldCode: string, condition: string): SteadyRequirementProfile | null {
    if (!processCode || !this.tableExists('steady_state_requirement_profiles')) return null;
    const rows = this.db.prepare(
      `SELECT profile_id, process_code, product_field_code, operating_condition_key,
              required_fields_json, multi_rate_policy_json, lag_policy_json,
              feature_schema_hash, policy_sha256, enabled
         FROM steady_state_requirement_profiles
        WHERE enabled = 1 AND process_code = ?
          AND ((product_field_code = ? AND operating_condition_key = ?)
            OR (product_field_code = ? AND operating_condition_key = 'DEFAULT')
            OR (product_field_code = '' AND operating_condition_key = ?)
            OR (product_field_code = '' AND operating_condition_key = 'DEFAULT'))
        ORDER BY CASE
          WHEN product_field_code = ? AND operating_condition_key = ? THEN 1
          WHEN product_field_code = ? AND operating_condition_key = 'DEFAULT' THEN 2
          WHEN product_field_code = '' AND operating_condition_key = ? THEN 3
          ELSE 4 END, profile_id LIMIT 1`
    ).all(processCode, productFieldCode, condition, productFieldCode, condition, productFieldCode, condition, productFieldCode, condition) as ProfileRow[];
    return rows.length > 0 ? this.parseProfile(rows[0]) : null;
  }

  private tableExists(table: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
  }
}
