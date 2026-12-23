import { makeLogger } from '../main/logger';
const log = makeLogger('Svc/adapter');
import { TaskType, RecommendationType, GoalType, ActionTargetType, ActionDirection, PriorityLevel, RiskLevel, ConfidenceLevel } from '../shared/enums';
import { Recommendation } from '../shared/types';
import { v4 as uuidv4 } from 'uuid';
import Ajv from 'ajv';
import { V2_RESPONSE_SCHEMA, formatAjvErrors } from './schemas/v2-response.schema';
import { LlmOutputClassification, LlmOutputPolicy } from './llm-output-policy-service';

/** AJV 实例（单例，全局共享编译缓存）*/
const ajv = new Ajv({ allErrors: true, strict: false });
const validateV2Response = ajv.compile(V2_RESPONSE_SCHEMA);

export interface V2RequestPayload {
  schema_version: string;
  request_id: string;
  task_type: TaskType;
  model_type: string | null;
  task: Record<string, unknown>;
  input_context: Record<string, unknown>;
  knowledge_context: Record<string, unknown>;
  analysis_options: Record<string, unknown>;
  security_context: Record<string, unknown>;
  ml_context?: Record<string, unknown>;
}

/** P3-2：模型自检段（顶层可选字段，缺失时优雅降级） */
export interface V2SelfCheck {
  constraints_reviewed: boolean;
  violations: Array<{
    field_code: string;       // 对应 recommendation.action_target_code
    suggested_value?: string | number;
    violated_constraint: string;
  }>;
  notes?: string;
}

export interface V2ResponsePayload {
  truncated?: boolean;
  salvaged_count?: number;
  finish_reason?: string | null;
  schema_version: string;
  request_id: string;
  result_summary: string;
  recommendations: V2ResponseRecommendation[];
  predicted_results: V2ResponsePredictedResult[];
  risk_analysis: V2RiskAnalysis;
  explanations: V2Explanations;
  /** review_diagnosis 专用：不生成可执行建议时的结构化诊断发现。 */
  diagnostic_findings: V2DiagnosticFinding[];
  // P3-2：模型自检结果（可缺失，缺失时视为 constraints_reviewed=false）
  self_check?: V2SelfCheck;
  /** O1：模型文本的受限用途类别；缺失时由输出策略层保守推断。 */
  output_classification?: LlmOutputClassification;
  /** O1：只读策略审计元数据，明确不得写入事实层。 */
  output_policy?: LlmOutputPolicy;
}

export interface V2DiagnosticFinding {
  finding: string;
  related_fields: string[];
  evidence: string;
  confidence: 'high' | 'medium' | 'low';
}

export interface V2ResponseRecommendation {
  recommendation_code: string;
  suggestion_five_part: {
    goal: {
      goal_type: string;
      goal_text: string;
    };
    action: {
      action_target_type: string;
      action_target_code: string;
      action_target_name: string;
      action_direction: string;
    };
    magnitude: {
      suggested_range_min: number | null;
      suggested_range_max: number | null;
      unit: string;
    };
    constraints_and_risks: {
      constraint_notes: string[];
      risk_notes: string[];
      risk_level: string;
    };
    evidence: {
      rules: Array<{ rule_code: string; rule_summary: string }>;
      experiences: Array<{ experience_code: string; experience_summary: string }>;
      cases: Array<{ case_code: string; case_summary: string }>;
      model_reasoning_summary: string;
    };
  };
  priority_level: string;
  confidence_level: string;
  // P2-1 证据引用：AI 实际引用的字段集合（可缺失，缺失时 evidence_missing=true）
  evidence_fields?: Array<{ field_code: string; direction: 'high' | 'low' | 'trend'; note?: string }>;
  evidence_missing?: boolean;
  // G9 知识引用：建议所引用的知识库文档片段（可选）
  citations?: Array<{ doc: string; fragment: string }>;
}

export interface V2ResponsePredictedResult {
  result_code: string;
  result_name: string;
  predicted_value: number;
  unit: string;
  confidence: string;
}

export interface V2RiskAnalysis {
  overall_risk_level: string;
  risk_items: Array<{
    risk_type: string;
    risk_description: string;
    affected_target: string;
    severity: string;
  }>;
}

export interface V2Explanations {
  key_factors: string[];
  sensitivity_analysis: string;
  model_reasoning_summary: string;
}

/** 专用校验错误类型，供 IPC handler 区分并返回 SCHEMA_VALIDATION_FAILED */
export class V2SchemaValidationError extends Error {
  readonly errorCode = 'SCHEMA_VALIDATION_FAILED';
  readonly validationDetails: string;
  constructor(details: string) {
    super(`V2 响应 Schema 校验失败: ${details}`);
    this.name = 'V2SchemaValidationError';
    this.validationDetails = details;
  }
}

export class V2ProtocolAdapter {
  /**
   * T2 Schema 校验：验证已解析的对象是否符合 V2 响应结构。
   * 通过返回 { valid: true }；失败时返回 { valid: false, errors }（不抛出）。
   * 调用方可根据需要决定是否抛出 V2SchemaValidationError。
   */
  validateSchema(data: unknown): { valid: boolean; errors?: string } {
    const ok = validateV2Response(data);
    if (ok) return { valid: true };
    return { valid: false, errors: formatAjvErrors(validateV2Response.errors as any) };
  }

  /**
   * T2 严格校验：调用 validateSchema，不通过则抛出 V2SchemaValidationError。
   * 用于 IPC handler 的入口点（desensitization:restore / task:receiveOfflineResult）。
   */
  assertValidSchema(data: unknown): void {
    const result = this.validateSchema(data);
    if (!result.valid) {
      throw new V2SchemaValidationError(result.errors || '结构不合规');
    }
  }

  assembleRequestPayload(params: {
    task_type: TaskType;
    model_type?: string;
    rendered_prompt: string;
    task_context: Record<string, unknown>;
    input_context: Record<string, unknown>;
    knowledge_context: Record<string, unknown>;
    analysis_options: Record<string, unknown>;
    security_context: Record<string, unknown>;
    ml_context?: Record<string, unknown>;
  }): V2RequestPayload {
    return {
      schema_version: 'v2',
      request_id: uuidv4(),
      task_type: params.task_type,
      model_type: params.model_type || null,
      task: params.task_context,
      input_context: params.input_context,
      knowledge_context: params.knowledge_context,
      analysis_options: params.analysis_options,
      security_context: params.security_context,
      ml_context: params.ml_context,
    };
  }

  parseResponsePayload(responseText: string): V2ResponsePayload | null {
    if (!responseText) return null;
    // 中优先级3.3：多重容错JSON解析
    // 1. 先尝试直接解析
    try {
      const parsed = JSON.parse(responseText);
      // T2：AJV 校验（软警告，不阻断正常流程，但记录详情供调试）
      const schemaResult = this.validateSchema(parsed);
      if (!schemaResult.valid) {
        log.warn(`[V2ProtocolAdapter] AJV Schema 警告（直接解析路径）: ${JSON.stringify(schemaResult.errors)}`);
      }
      return this.validateAndNormalizeResponse(parsed);
    } catch { /* 直接 JSON.parse 失败，回退至 Markdown 代码块清理路径 */ }
    // 2. 移除常见 markdown 代码块标记
    const cleaned = responseText
      .replace(/```\s*json\s*\n?/gi, '')
      .replace(/```\s*\n?/g, '')
      .trim();
    if (cleaned !== responseText) {
      try {
        const parsed = JSON.parse(cleaned);
        const schemaResult = this.validateSchema(parsed);
        if (!schemaResult.valid) {
          log.warn(`[V2ProtocolAdapter] AJV Schema 警告（Markdown 清理路径）: ${JSON.stringify(schemaResult.errors)}`);
        }
        return this.validateAndNormalizeResponse(parsed);
      } catch { /* 清理 Markdown 后仍非纯 JSON，回退至文本提取路径 */ }
    }
    // 3. 尝试用正则提取第一个完整JSON对象
    const extracted = this.extractFromText(responseText);
    if (extracted) return extracted;
    // 3.5 救援：模型输出可能因 max_tokens 配额不足在生成中途被截断，导致整体JSON
    //     不完整（缺少收尾的 ] / } ），上述三种"整体解析"策略全部失败。
    //     但截断点通常落在 recommendations 数组之后的 predicted_results/risk_analysis/
    //     explanations 等收尾字段中——数组本身靠前的若干条建议往往已经完整生成。
    //     这里定位 "recommendations": [ 后逐个做括号平衡扫描，抢救已完整的建议对象，
    //     避免"模型其实生成了有效建议，仅因尾部被截断就被整体丢弃"的问题
    //     （对应用户反馈"测试了一个任务，大模型没有返回数据"——实为截断丢弃，而非未返回）。
    const salvaged = this.salvagePartialRecommendations(responseText);
    if (salvaged) return salvaged;
    // 正式分析依赖可复核的结构化响应。纯文本拒答或报错不能生成决策快照。
    return null;
  }

  parseRecommendations(response: V2ResponsePayload): Omit<Recommendation, 'id' | 'created_at' | 'updated_at'>[] {
    // P3-2：构建 violations 索引（按 field_code 查找违规详情），容错
    const violationMap = new Map<string, string>();
    if (response.self_check?.violations?.length) {
      for (const v of response.self_check.violations) {
        if (v.field_code) {
          const detail = v.violated_constraint + (v.suggested_value !== undefined ? `（建议值 ${v.suggested_value}）` : '');
          violationMap.set(v.field_code, detail);
        }
      }
    }

    return response.recommendations.map((rec) => {
      const fivePart = rec.suggestion_five_part;
      const targetCode = fivePart.action.action_target_code;

      // P3-2：若 action_target_code 出现在自检 violations 中，打标
      const violation = violationMap.get(targetCode);
      const selfCheckFlag = violation !== undefined ? 1 : 0;

      return {
        task_id: 0,
        recommendation_code: rec.recommendation_code || `REC-${uuidv4().slice(0, 8)}`,
        recommendation_type: this.mapGoalTypeToRecommendationType(fivePart.goal.goal_type),
        goal_type: fivePart.goal.goal_type as GoalType,
        goal_text: fivePart.goal.goal_text,
        action_target_type: fivePart.action.action_target_type as ActionTargetType,
        action_target_code: targetCode,
        action_target_name: fivePart.action.action_target_name,
        action_direction: fivePart.action.action_direction as ActionDirection,
        suggested_range_min: fivePart.magnitude.suggested_range_min,
        suggested_range_max: fivePart.magnitude.suggested_range_max,
        unit: fivePart.magnitude.unit || null,
        priority_level: (rec.priority_level || 'medium') as PriorityLevel,
        risk_level: (fivePart.constraints_and_risks.risk_level || 'medium') as RiskLevel,
        constraint_notes: fivePart.constraints_and_risks.constraint_notes?.join('; ') || null,
        risk_notes: fivePart.constraints_and_risks.risk_notes?.join('; ') || null,
        evidence_rules_json: fivePart.evidence.rules?.length ? JSON.stringify(fivePart.evidence.rules) : null,
        evidence_experiences_json: fivePart.evidence.experiences?.length ? JSON.stringify(fivePart.evidence.experiences) : null,
        evidence_cases_json: fivePart.evidence.cases?.length ? JSON.stringify(fivePart.evidence.cases) : null,
        model_reasoning_summary: fivePart.evidence.model_reasoning_summary || null,
        // P2-1: 证据字段集合（有则 JSON 化；缺失/空时写 null）
        evidence_fields_json: (rec.evidence_fields && rec.evidence_fields.length > 0) ? JSON.stringify(rec.evidence_fields) : null,
        // G9: 知识引用脚注（citations 可选字段，容错解析）
        citations_json: this.parseCitations(rec.citations),
        confidence_level: (rec.confidence_level || 'medium') as ConfidenceLevel,
        expert_decision_status: 'pending' as any,
        final_execution_value: null,
        expert_feedback_note: null,
        // P3-2: 模型自检标记
        self_check_flag: selfCheckFlag,
        self_check_violation: violation ?? null,
      };
    });
  }

  private validateAndNormalizeResponse(raw: Record<string, unknown>): V2ResponsePayload | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.error != null) return null;
    const recommendations = this.filterValidRecommendations(raw.recommendations);
    const diagnosticFindings = this.parseDiagnosticFindings(raw.diagnostic_findings);
    const summary = typeof raw.result_summary === 'string' ? raw.result_summary.trim() : '';
    if (!summary && !recommendations.length && !diagnosticFindings.length) return null;
    // P3-2：解析顶层 self_check 块（容错）
    const selfCheck = this.parseSelfCheck(raw.self_check);
    return {
      truncated: raw.truncated === true ? true : undefined,
      salvaged_count: typeof raw.salvaged_count === 'number' ? raw.salvaged_count : undefined,
      finish_reason: typeof raw.finish_reason === 'string' ? raw.finish_reason : undefined,
      schema_version: (raw.schema_version as string) || 'v2',
      request_id: (raw.request_id as string) || '',
      result_summary: summary,
      recommendations,
      predicted_results: (raw.predicted_results as V2ResponsePredictedResult[]) || [],
      risk_analysis: (raw.risk_analysis as V2RiskAnalysis) || { overall_risk_level: 'medium', risk_items: [] },
      explanations: (raw.explanations as V2Explanations) || { key_factors: [], sensitivity_analysis: '', model_reasoning_summary: '' },
      diagnostic_findings: diagnosticFindings,
      self_check: selfCheck,
      output_classification: typeof raw.output_classification === 'string'
        ? raw.output_classification as LlmOutputClassification : undefined,
    };
  }

  private parseDiagnosticFindings(raw: unknown): V2DiagnosticFinding[] {
    if (!Array.isArray(raw)) return [];
    const out: V2DiagnosticFinding[] = [];
    for (const item of raw.slice(0, 12)) {
      if (!item || typeof item !== 'object') continue;
      const r = item as Record<string, unknown>;
      const finding = typeof r.finding === 'string' ? r.finding.trim() : '';
      if (!finding) continue;
      const relatedFields = Array.isArray(r.related_fields)
        ? r.related_fields.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).slice(0, 8)
        : [];
      const confidence = r.confidence === 'high' || r.confidence === 'low' ? r.confidence : 'medium';
      out.push({
        finding: finding.slice(0, 1000),
        related_fields: relatedFields,
        evidence: typeof r.evidence === 'string' ? r.evidence.slice(0, 1000) : '',
        confidence,
      });
    }
    return out;
  }

  // G9：容错解析 citations 数组（缺失/格式错误 → null，不阻断主流程）
  private parseCitations(raw: unknown): string | null {
    if (!Array.isArray(raw) || raw.length === 0) return null;
    const valid: Array<{ doc: string; fragment: string }> = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const r = item as Record<string, unknown>;
      if (typeof r.doc === 'string' && r.doc && typeof r.fragment === 'string') {
        valid.push({ doc: r.doc.slice(0, 100), fragment: r.fragment.slice(0, 50) });
      }
    }
    return valid.length > 0 ? JSON.stringify(valid) : null;
  }

  // P3-2：容错解析 self_check 块（缺失/格式错误时返回 undefined，不阻断主流程）
  private parseSelfCheck(raw: unknown): V2SelfCheck | undefined {
    if (!raw || typeof raw !== 'object') return undefined;
    const r = raw as Record<string, unknown>;
    const violations: V2SelfCheck['violations'] = [];
    if (Array.isArray(r.violations)) {
      for (const v of r.violations as unknown[]) {
        if (!v || typeof v !== 'object') continue;
        const vr = v as Record<string, unknown>;
        if (typeof vr.field_code !== 'string' || !vr.field_code) continue;
        violations.push({
          field_code: vr.field_code,
          suggested_value: (vr.suggested_value as string | number | undefined),
          violated_constraint: (typeof vr.violated_constraint === 'string' ? vr.violated_constraint : ''),
        });
      }
    }
    return {
      constraints_reviewed: r.constraints_reviewed === true,
      violations,
      notes: typeof r.notes === 'string' ? r.notes : undefined,
    };
  }

  private filterValidRecommendations(raw: unknown): V2ResponseRecommendation[] {
    if (!Array.isArray(raw)) return [];
    const valid: V2ResponseRecommendation[] = [];
    let skipped = 0;
    for (const item of raw) {
      if (!item || typeof item !== 'object') { skipped++; continue; }
      const r = item as Record<string, unknown>;
      const fp = r.suggestion_five_part as Record<string, unknown> | undefined;
      if (!fp || typeof fp !== 'object') { skipped++; continue; }
      const action = fp.action as Record<string, unknown> | undefined;
      const goal = fp.goal as Record<string, unknown> | undefined;
      if (!action || !goal || typeof goal.goal_text !== 'string') { skipped++; continue; }
      // 补齐缺失的可选字段，避免下游 parseRecommendations 报 undefined
      const magnitude = (fp.magnitude as Record<string, unknown> | undefined) || {};
      const cr = (fp.constraints_and_risks as Record<string, unknown> | undefined) || {};
      const evidence = (fp.evidence as Record<string, unknown> | undefined) || {};
      valid.push({
        recommendation_code: (r.recommendation_code as string) || `REC-${uuidv4().slice(0, 8)}`,
        suggestion_five_part: {
          goal: {
            goal_type: (goal.goal_type as string) || 'quality_target',
            goal_text: goal.goal_text as string,
          },
          action: {
            action_target_type: (action.action_target_type as string) || 'process_parameter',
            action_target_code: (action.action_target_code as string) || '',
            action_target_name: (action.action_target_name as string) || '',
            action_direction: (action.action_direction as string) || 'maintain',
          },
          magnitude: {
            suggested_range_min: (magnitude.suggested_range_min as number | null) ?? null,
            suggested_range_max: (magnitude.suggested_range_max as number | null) ?? null,
            unit: (magnitude.unit as string) || '',
          },
          constraints_and_risks: {
            constraint_notes: Array.isArray(cr.constraint_notes) ? cr.constraint_notes as string[] : [],
            risk_notes: Array.isArray(cr.risk_notes) ? cr.risk_notes as string[] : [],
            risk_level: (cr.risk_level as string) || 'medium',
          },
          evidence: {
            rules: Array.isArray(evidence.rules) ? evidence.rules as any[] : [],
            experiences: Array.isArray(evidence.experiences) ? evidence.experiences as any[] : [],
            cases: Array.isArray(evidence.cases) ? evidence.cases as any[] : [],
            model_reasoning_summary: (evidence.model_reasoning_summary as string) || '',
          },
        },
        priority_level: (r.priority_level as string) || 'medium',
        confidence_level: (r.confidence_level as string) || 'medium',
        // P2-1: 容错提取 evidence_fields；缺失/空数组均标记 evidence_missing=true
        evidence_fields: (() => {
          const raw = r.evidence_fields;
          if (!Array.isArray(raw) || raw.length === 0) return [];
          return (raw as unknown[]).flatMap(x => {
            if (!x || typeof x !== 'object') return [];
            const ef = x as Record<string, unknown>;
            const fc = typeof ef.field_code === 'string' ? ef.field_code : String(ef.field_code ?? '');
            if (!fc) return [];
            const dir = (['high', 'low', 'trend'] as const).includes(ef.direction as 'high' | 'low' | 'trend')
              ? ef.direction as 'high' | 'low' | 'trend'
              : 'trend';
            return [{ field_code: fc, direction: dir, note: ef.note ? String(ef.note) : undefined }];
          });
        })(),
        evidence_missing: !Array.isArray(r.evidence_fields) || (r.evidence_fields as unknown[]).length === 0,
      });
    }
    if (skipped > 0) {
      log.warn(`[V2ProtocolAdapter] 部分解析：跳过 ${skipped} 条结构不完整的建议，保留 ${valid.length} 条`);
    }
    return valid;
  }

  private extractFromText(text: string): V2ResponsePayload | null {
    // 中优先级3.3：多策略提取JSON
    // 策略1：贪婪匹配第一个 { 到最后一个 }
    const firstBrace = text.indexOf('{');
    const lastBrace = text.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      const candidate = text.substring(firstBrace, lastBrace + 1);
      try {
        return this.validateAndNormalizeResponse(JSON.parse(candidate));
      } catch { /* 贪婪花括号截取失败，回退至正则与括号平衡提取 */ }
    }
    // 策略2：原有正则匹配
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    try {
      return this.validateAndNormalizeResponse(JSON.parse(jsonMatch[0]));
    } catch {
      // 策略3：尝试逐字符平衡括号
      try {
        const balanced = this.extractBalancedJson(text);
        if (balanced) return this.validateAndNormalizeResponse(JSON.parse(balanced));
      } catch { /* 平衡括号提取仍失败，交由上层截断救援策略处理 */ }
      return null;
    }
  }

  /** 中优先级3.3：通过括号平衡逐字符提取JSON */
  private extractBalancedJson(text: string): string | null {
    const start = text.indexOf('{');
    if (start === -1) return null;
    return this.extractBalancedJsonFrom(text, start);
  }

  /** 从指定起始下标（必须是 '{'）做括号平衡逐字符扫描，返回完整的 {...} 子串；不完整（被截断）则返回 null */
  private extractBalancedJsonFrom(text: string, start: number): string | null {
    if (text[start] !== '{') return null;
    let depth = 0;
    let inString = false;
    let escape = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (escape) { escape = false; continue; }
      if (ch === '\\') { escape = true; continue; }
      if (ch === '"') { inString = !inString; continue; }
      if (inString) continue;
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) return text.substring(start, i + 1);
      }
    }
    return null;
  }

  /**
   * 救援性解析：当整体JSON因模型输出截断（命中 max_tokens 配额）而无法解析时，
   * 尝试定位 "recommendations": [ 之后逐个用括号平衡扫描提取已完整生成的建议对象。
   * 数组中越靠前的元素越可能完整（截断点几乎总是落在数组收尾或之后的字段），
   * 一旦遇到不完整（无法平衡闭合）的对象即停止抢救——它就是截断发生的位置。
   * 抢救到 ≥1 条有效建议即返回部分结果（仍会经过 filterValidRecommendations 二次校验），
   * 让专家至少能看到、处置这些已生成的建议，而不是因尾部截断导致全部数据丢弃。
   */
  private salvagePartialRecommendations(text: string): V2ResponsePayload | null {
    const keyIdx = text.indexOf('"recommendations"');
    if (keyIdx === -1) return null;
    const arrStart = text.indexOf('[', keyIdx);
    if (arrStart === -1) return null;

    const items: Record<string, unknown>[] = [];
    let i = arrStart + 1;
    while (i < text.length) {
      while (i < text.length && /[\s,]/.test(text[i])) i++; // 跳过空白/逗号分隔符
      if (i >= text.length || text[i] === ']') break; // 数组正常收尾
      if (text[i] !== '{') break; // 非对象起点 → 截断点已到达
      const objStr = this.extractBalancedJsonFrom(text, i);
      if (!objStr) break; // 括号未闭合 → 此对象正是被截断的那一个，停止抢救
      try {
        items.push(JSON.parse(objStr) as Record<string, unknown>);
      } catch { break; }
      i += objStr.length;
    }
    if (items.length === 0) return null;

    log.warn(`[V2ProtocolAdapter] 检测到模型输出疑似因 max_tokens 配额不足在中途被截断（整体JSON不完整）；已从 recommendations 数组抢救出 ${items.length} 条已完整生成的建议，将作为部分结果保存`);
    return this.validateAndNormalizeResponse({
      recommendations: items,
      truncated: true,
      salvaged_count: this.filterValidRecommendations(items).length,
      finish_reason: 'length',
      result_summary: `本次模型输出被截断，已收到 ${items.length} 条完整建议，结果可能不全。`,
    });
  }

  private mapGoalTypeToRecommendationType(goalType: string): RecommendationType {
    const map: Record<string, RecommendationType> = {
      quality_target: RecommendationType.PROCESS_ADJUSTMENT,
      stability_target: RecommendationType.PROCESS_ADJUSTMENT,
      cost_target: RecommendationType.RAW_MATERIAL_ADJUSTMENT,
      efficiency_target: RecommendationType.PROCESS_ADJUSTMENT,
    };
    return map[goalType] || RecommendationType.PROCESS_ADJUSTMENT;
  }
}

export const v2ProtocolAdapter = new V2ProtocolAdapter();
