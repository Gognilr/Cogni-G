/**
 * O1：LLM 只能生成非事实性文本。此策略层位于协议解析之后、restore/持久化之前，
 * 用显式类别和可审计标记把模型文本与本地事实层隔离开。
 */

export const LLM_OUTPUT_CLASSIFICATIONS = ['EXPLANATION', 'HYPOTHESIS', 'SUMMARY', 'REPORT'] as const;
export type LlmOutputClassification = typeof LLM_OUTPUT_CLASSIFICATIONS[number];

export interface FabricatedValueFlag {
  path: string;
  value: string;
  reason: 'UNVERIFIED_NUMERIC_CLAIM';
}

export interface LlmOutputPolicy {
  classification: LlmOutputClassification;
  ai_hypothesis: boolean;
  /** 恒为 false：本服务绝不把 LLM 文本当作生产事实写入。 */
  fact_layer_write_allowed: false;
  fabricated_value_flags: FabricatedValueFlag[];
}

export interface PolicyAppliedPayload {
  payload: Record<string, unknown>;
  policy: LlmOutputPolicy;
}

const AI_HYPOTHESIS_LABEL = '[AI Hypothesis]';
// Z1 ㊴：先整体吞掉标识符形态的词（出境代号 F_E9BFE03C…、ROT2 等），数字只在词外匹配。
// 旧式只有「前一字符非字母」的回看，会从 "E03C" 的 3 起匹配、把代号劈开，回程再也还原不了。
const NUMBER_RE = /[A-Za-z_][A-Za-z0-9_]*|(?<![\d.])[-+]?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi;
const IDENTIFIER_RE = /^[A-Za-z_]/;

function isClassification(value: unknown): value is LlmOutputClassification {
  return typeof value === 'string' && (LLM_OUTPUT_CLASSIFICATIONS as readonly string[]).includes(value);
}

function defaultClassification(payload: Record<string, unknown>): LlmOutputClassification {
  if (Array.isArray(payload.recommendations) && payload.recommendations.length > 0) return 'HYPOTHESIS';
  if (Array.isArray(payload.diagnostic_findings) && payload.diagnostic_findings.length > 0) return 'HYPOTHESIS';
  if (payload.explanations && typeof payload.explanations === 'object') return 'EXPLANATION';
  return 'SUMMARY';
}

function collectFactNumbers(value: unknown, out: number[] = []): number[] {
  if (typeof value === 'number' && Number.isFinite(value)) out.push(value);
  else if (Array.isArray(value)) value.forEach(item => collectFactNumbers(item, out));
  else if (value && typeof value === 'object') Object.values(value as Record<string, unknown>).forEach(item => collectFactNumbers(item, out));
  return out;
}

function isKnownFact(token: string, facts: number[]): boolean {
  const numeric = Number(token);
  return Number.isFinite(numeric) && facts.some(fact => Math.abs(fact - numeric) <= Math.max(1e-9, Math.abs(fact) * 1e-6));
}

function sanitizeNarrative(value: unknown, path: string, facts: number[], flags: FabricatedValueFlag[]): unknown {
  if (typeof value === 'string') {
    return value.replace(NUMBER_RE, token => {
      if (IDENTIFIER_RE.test(token) || isKnownFact(token, facts)) return token;
      flags.push({ path, value: token, reason: 'UNVERIFIED_NUMERIC_CLAIM' });
      return '[待本地证据复核]';
    });
  }
  return value;
}

function markHypothesis(value: unknown): unknown {
  if (typeof value !== 'string' || value.startsWith(AI_HYPOTHESIS_LABEL)) return value;
  return `${AI_HYPOTHESIS_LABEL} ${value}`;
}

/**
 * 仅处理自由文本叙述；结构化 recommendation magnitude 仍会经过既有 restore 白名单、
 * 第二道规则与专家审批，且本函数明确声明其不得成为事实层写入源。
 */
export function applyLlmOutputPolicy(rawPayload: Record<string, unknown>, factualContext: unknown): PolicyAppliedPayload {
  const payload = structuredClone(rawPayload) as Record<string, unknown>;
  const facts = collectFactNumbers(factualContext);
  const flags: FabricatedValueFlag[] = [];
  const classification = isClassification(payload.output_classification)
    ? payload.output_classification
    : defaultClassification(payload);

  payload.result_summary = sanitizeNarrative(payload.result_summary, 'result_summary', facts, flags);
  const explanations = payload.explanations;
  if (explanations && typeof explanations === 'object' && !Array.isArray(explanations)) {
    const copy = { ...(explanations as Record<string, unknown>) };
    copy.sensitivity_analysis = sanitizeNarrative(copy.sensitivity_analysis, 'explanations.sensitivity_analysis', facts, flags);
    copy.model_reasoning_summary = sanitizeNarrative(copy.model_reasoning_summary, 'explanations.model_reasoning_summary', facts, flags);
    payload.explanations = copy;
  }
  if (Array.isArray(payload.diagnostic_findings)) {
    payload.diagnostic_findings = payload.diagnostic_findings.map((finding, index) => {
      if (!finding || typeof finding !== 'object') return finding;
      const copy = { ...(finding as Record<string, unknown>) };
      copy.finding = sanitizeNarrative(copy.finding, `diagnostic_findings[${index}].finding`, facts, flags);
      copy.evidence = sanitizeNarrative(copy.evidence, `diagnostic_findings[${index}].evidence`, facts, flags);
      return copy;
    });
  }
  if (Array.isArray(payload.recommendations)) {
    payload.recommendations = payload.recommendations.map((recommendation, index) => {
      if (!recommendation || typeof recommendation !== 'object') return recommendation;
      const copy = structuredClone(recommendation) as Record<string, unknown>;
      const fivePart = copy.suggestion_five_part;
      if (fivePart && typeof fivePart === 'object') {
        const fp = fivePart as Record<string, unknown>;
        const evidence = fp.evidence;
        if (evidence && typeof evidence === 'object') {
          const evidenceCopy = { ...(evidence as Record<string, unknown>) };
          // Z1 ㊴：本条建议自己的结构化数值（建议区间等）不是事实声明，叙述里复述它不算自造；
          // 这些数值本身照样经过规则复核与专家审批。
          const ownNumbers = collectFactNumbers(recommendation);
          evidenceCopy.model_reasoning_summary = sanitizeNarrative(evidenceCopy.model_reasoning_summary, `recommendations[${index}].evidence.model_reasoning_summary`, facts.concat(ownNumbers), flags);
          fp.evidence = evidenceCopy;
        }
      }
      return copy;
    });
  }

  const policy: LlmOutputPolicy = {
    classification,
    ai_hypothesis: classification === 'HYPOTHESIS',
    fact_layer_write_allowed: false,
    fabricated_value_flags: flags,
  };
  payload.output_classification = classification;
  payload.output_policy = policy;
  if (classification === 'HYPOTHESIS') {
    payload.result_summary = markHypothesis(payload.result_summary);
    const explanation = payload.explanations;
    if (explanation && typeof explanation === 'object' && !Array.isArray(explanation)) {
      const copy = { ...(explanation as Record<string, unknown>) };
      copy.model_reasoning_summary = markHypothesis(copy.model_reasoning_summary);
      payload.explanations = copy;
    }
  }
  return { payload, policy };
}

/** 模型产生的可执行候选永远以假设标签落库，避免被误读为生产事实。 */
export function markAiHypothesis(text: string | null | undefined): string {
  return typeof text === 'string' && text.startsWith(AI_HYPOTHESIS_LABEL)
    ? text
    : `${AI_HYPOTHESIS_LABEL}${text ? ` ${text}` : ''}`;
}
