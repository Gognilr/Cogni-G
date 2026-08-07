/**
 * V6.1 M8 · 批次外发上下文信封（Token + 字节双硬门，递归白名单，超限 fail-closed）。
 *
 * 被测缺陷（读源码实测确认，非文档转述）——旧 `pruneContextForTokenBudget` 的两级
 * 降级**都是空转**，而且降级后照发不误：
 *
 *  · `extractExternalOnly` 只对**顶层数组的直接成员**看 `is_external_send`。
 *    六层包的 `layer3_process_dynamic` 成员是"区域"，区域上没有这个标记，
 *    于是整层被判为不合格**全部丢掉**——它不是"只留外发字段"，是"删掉整层"。
 *    真正需要过滤的 `metrics[]` 藏在 区域→工段→装置→测点 四层之下，从未被看过。
 *  · `extractCoreOnly` 取的四个键 `task_summary/raw_materials/process_metrics/
 *    product_results` 里，后三个在当前 DTO 中**根本不存在**（真实键是
 *    `layer1_static`…`layer6_constraint_boundary`）。core_only 的结果只剩
 *    一个 `task_summary`。
 *  · 两级降级后**没有任何终止条件**：仍然超预算也照样发；也从不检查字节数。
 *
 * 合起来就是：上下文一旦超预算，发给云端模型的是一份近乎空白的包，模型据此
 * "分析"出建议，而本地看不出任何异常——比直接报错危险得多。
 *
 * 本模块的纪律：
 *  1. 递归到 `metrics[]` 过滤 `is_external_send`，不看顶层成员；
 *  2. core_only 用真实键，且**核心约束/目标/单位/质量警告/血缘引用永不丢**；
 *  3. Token 与 UTF-8 字节双门，core_only 仍超即 `blocked`——由调用方阻断，不许发；
 *  4. 预算按整个会话累计（两段式诊断、工具轮、最终开方共用一个账本）；
 *  5. 裁剪顺序确定且可解释，逐条给出原因与数量，随审计落库。
 */
import { semanticHashRef } from '../../shared/contracts/canonical-hash';
import { estimateTokens, compactObject } from './http-transport';

/** 六层包里"永不裁剪"的键：丢了它们，模型看到的就是没有边界的世界。 */
export const PROTECTED_KEYS: readonly string[] = [
  'task_summary',              // 目标与约束摘要
  'layer6_constraint_boundary', // 安全边界/约束
  'data_quality',              // 质量警告
  'lag_config',                // 时滞口径（单位语义的一部分）
  'desensitization_note',      // 脱敏说明（血缘可解释性）
];

/** core_only 保留的层（PLAN §8.6-2 点名的真实键 + 受保护键）。 */
const CORE_LAYER_KEYS: readonly string[] = [
  'layer2_raw_material',
  'layer3_process_dynamic',
  'layer5_product_quality',
];

export type EnvelopeLevel = 'full' | 'external_only' | 'core_only';

export interface EnvelopeLimits {
  /** 上下文可用 Token 预算（已扣除 system/prompt/回复预留）。 */
  tokenBudget: number;
  /** 本地请求体字节硬上限（UTF-8）。 */
  maxRequestBytes: number;
  /** 每千 Token 成本（可选，仅用于费用等级估算，不参与判定）。 */
  costPerKiloToken?: number;
}

export interface EnvelopeDrop {
  reason: string;
  count: number;
}

export interface EnvelopeReport {
  level: EnvelopeLevel;
  /** true = core_only 仍超预算/超字节，必须由调用方阻断，不得发送。 */
  blocked: boolean;
  blockReason: string | null;
  metricsBefore: number;
  metricsAfter: number;
  drops: EnvelopeDrop[];
  tokenEstimate: number;
  byteSize: number;
  payloadSha256: string;
  costEstimate: number | null;
  costTier: 'low' | 'medium' | 'high';
}

export interface EnvelopeResult {
  payload: Record<string, unknown>;
  report: EnvelopeReport;
}

// ─── 计数与递归过滤 ──────────────────────────────────────────────────────────

function isMetricLike(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
    && typeof (v as Record<string, unknown>).field_code === 'string';
}

/**
 * 统计包内**带 `field_code` 的条目数**（外发面的真实规模，不是顶层键数）。
 *
 * 口径如实说明：约束边界与时滞配置条目也带 `field_code`，因此会被计入。
 * 它们属受保护键、从不被裁，在 before/after 里是同一个常数，不影响"裁掉了多少"的解读；
 * 逐条裁剪量以 `drops[]` 为准。
 */
export function countMetrics(value: unknown): number {
  if (Array.isArray(value)) return value.reduce<number>((n, item) => n + countMetrics(item), 0);
  if (value && typeof value === 'object') {
    let n = isMetricLike(value) ? 1 : 0;
    for (const v of Object.values(value as Record<string, unknown>)) n += countMetrics(v);
    return n;
  }
  return 0;
}

/**
 * 递归白名单：任意深度上遇到"测点样对象"就按 `is_external_send` 判定。
 *
 * 与旧实现的关键差别：**不看数组成员在第几层**。区域/工段/装置这些容器自身
 * 没有外发标记，只负责被递归；容器里所有测点都被剔除后，容器本身才随之移除
 * （空容器只会浪费 Token 又暗示"这里有东西"）。
 */
function filterExternalDeep(value: unknown, dropped: { count: number }): unknown {
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) {
      if (isMetricLike(item)) {
        const flag = (item as Record<string, unknown>).is_external_send;
        if (flag === true || flag === 1) out.push(item); else dropped.count++;
        continue;
      }
      const kept = filterExternalDeep(item, dropped);
      if (kept !== undefined) out.push(kept);
    }
    return out.length > 0 ? out : undefined;
  }
  if (value && typeof value === 'object') {
    const src = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    let kept = 0;
    for (const [k, v] of Object.entries(src)) {
      const r = filterExternalDeep(v, dropped);
      if (r !== undefined) { out[k] = r; kept++; }
    }
    // 容器空壳必须整个移除：一个装置只剩 `unit_name` 而测点全被剔除，
    // 留着既费 Token 又对模型暗示"这里有数据只是没给你"——比不发更坏。
    // 判据是"原来有测点、现在一个都不剩"，而不是"对象是否为空"（名称字段总在）。
    if (countMetrics(src) > 0 && countMetrics(out) === 0) return undefined;
    return kept > 0 ? out : undefined;
  }
  return value;
}

/** 只留外发测点；受保护键原样保留（它们不是测点，不参与外发面裁剪）。 */
export function extractExternalOnlyDeep(pkg: Record<string, unknown>): {
  payload: Record<string, unknown>; dropped: number;
} {
  const dropped = { count: 0 };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(pkg)) {
    if (PROTECTED_KEYS.includes(k)) { out[k] = v; continue; }
    const r = filterExternalDeep(v, dropped);
    if (r !== undefined) out[k] = r;
  }
  return { payload: out, dropped: dropped.count };
}

/** core_only：真实层键 + 受保护键。约束、目标、单位、质量警告、血缘一条不丢。 */
export function extractCoreOnlyDeep(pkg: Record<string, unknown>): Record<string, unknown> {
  const externalOnly = extractExternalOnlyDeep(pkg).payload;
  const out: Record<string, unknown> = {};
  for (const k of PROTECTED_KEYS) if (externalOnly[k] !== undefined) out[k] = externalOnly[k];
  for (const k of CORE_LAYER_KEYS) if (externalOnly[k] !== undefined) out[k] = externalOnly[k];
  return out;
}

// ─── 信封构建 ────────────────────────────────────────────────────────────────

function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

function costTierOf(tokens: number): 'low' | 'medium' | 'high' {
  if (tokens <= 4000) return 'low';
  if (tokens <= 16000) return 'medium';
  return 'high';
}

/**
 * 按确定顺序裁剪并给出可解释报告：full → external_only → core_only → 阻断。
 *
 * `blocked=true` 时 `payload` 仍返回 core_only 结果**仅供审计与界面解释**，
 * 调用方必须据 `blocked` 阻断发送——绝不能"既然还有内容就发出去"。
 */
export function buildOutboundEnvelope(
  pkg: Record<string, unknown>,
  limits: EnvelopeLimits,
): EnvelopeResult {
  const metricsBefore = countMetrics(pkg);
  const drops: EnvelopeDrop[] = [];

  const finalize = (payload: Record<string, unknown>, level: EnvelopeLevel): EnvelopeResult => {
    const json = JSON.stringify(payload);
    const tokenEstimate = estimateTokens(json);
    const byteSize = utf8Bytes(json);
    const overToken = tokenEstimate > limits.tokenBudget;
    const overBytes = byteSize > limits.maxRequestBytes;
    // 只有降到最后一级仍超，才算阻断；前面的级别由调用链继续降级。
    const blocked = level === 'core_only' ? (overToken || overBytes) : overBytes;
    const blockReason = blocked
      ? (overToken
        ? `最小上下文仍超 Token 预算（估算 ${tokenEstimate} > 预算 ${limits.tokenBudget}）`
        : `请求体超本地字节硬上限（${byteSize} > ${limits.maxRequestBytes}）`)
      : null;
    return {
      payload,
      report: {
        level, blocked, blockReason,
        metricsBefore, metricsAfter: countMetrics(payload), drops,
        tokenEstimate, byteSize,
        // 摘要对准**实际外发的那串字节**（json），域分隔与版本标记走 semanticHashRef。
        payloadSha256: semanticHashRef('outbound.context-envelope-payload', json),
        costEstimate: typeof limits.costPerKiloToken === 'number'
          ? Number(((tokenEstimate / 1000) * limits.costPerKiloToken).toFixed(6)) : null,
        costTier: costTierOf(tokenEstimate),
      },
    };
  };

  // 预算非正数时不做"先发再说"，直接进最小级并如实判定。
  if (limits.tokenBudget <= 0) {
    drops.push({ reason: 'token_budget_exhausted', count: metricsBefore });
    return finalize(extractCoreOnlyDeep(pkg), 'core_only');
  }

  // ① full：只压掉 null/undefined（空值既占 Token 又不携带信息）。
  const full = compactObject(pkg);
  const fullResult = finalize(full, 'full');
  if (!fullResult.report.blocked && fullResult.report.tokenEstimate <= limits.tokenBudget) {
    return fullResult;
  }

  // ② external_only：递归剔除非外发测点。
  const ext = extractExternalOnlyDeep(full);
  if (ext.dropped > 0) drops.push({ reason: 'non_external_metric', count: ext.dropped });
  const extResult = finalize(ext.payload, 'external_only');
  if (!extResult.report.blocked && extResult.report.tokenEstimate <= limits.tokenBudget) {
    return extResult;
  }

  // ③ core_only：只留核心层与受保护键；仍超即阻断。
  const core = extractCoreOnlyDeep(full);
  const droppedByCore = countMetrics(ext.payload) - countMetrics(core);
  if (droppedByCore > 0) drops.push({ reason: 'non_core_layer', count: droppedByCore });
  return finalize(core, 'core_only');
}

// ─── 会话累计预算（两段式 + 工具轮共用一个账本） ─────────────────────────────

/**
 * 一次外发会话的 Token 账本。两段式诊断、工具轮和最终开方都记在同一本账上——
 * 只看单条消息的预算，等于允许把同一次会话拆成 N 段绕过上限。
 */
export class OutboundSessionBudget {
  private consumed = 0;
  private readonly rounds: Array<{ label: string; tokens: number }> = [];
  constructor(readonly totalTokenBudget: number) {}

  get used(): number { return this.consumed; }
  get remaining(): number { return Math.max(0, this.totalTokenBudget - this.consumed); }
  get history(): ReadonlyArray<{ label: string; tokens: number }> { return this.rounds; }

  /** 本轮是否还发得起 `tokens`；发不起返回 false，由调用方阻断后续轮次。 */
  canAfford(tokens: number): boolean {
    return this.consumed + tokens <= this.totalTokenBudget;
  }

  /** 记账。**已发生的外发必须记**，即便它导致超支——账本要反映真实消耗。 */
  consume(label: string, tokens: number): void {
    const t = Number.isFinite(tokens) && tokens > 0 ? Math.ceil(tokens) : 0;
    this.consumed += t;
    this.rounds.push({ label, tokens: t });
  }
}
