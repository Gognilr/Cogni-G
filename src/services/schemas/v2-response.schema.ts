/**
 * T2 AJV JSON Schema：V2 响应结构最小有效性校验
 *
 * 设计原则：
 * - 宽松校验（additionalProperties: true），不拒绝扩展字段
 * - 仅检查必须存在的类型约束，避免因模型输出微小变化导致大量误拒
 * - 每条建议的 suggestion_five_part.goal.goal_text 为必填（用于区分完全无意义的响应）
 */

export const V2_RESPONSE_SCHEMA = {
  type: 'object',
  additionalProperties: true,
  properties: {
    schema_version: { type: 'string' },
    request_id: { type: 'string' },
    result_summary: { type: 'string' },
    recommendations: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: true,
        required: ['suggestion_five_part'],
        properties: {
          recommendation_code: { type: 'string' },
          priority_level: { type: 'string' },
          confidence_level: { type: 'string' },
          suggestion_five_part: {
            type: 'object',
            additionalProperties: true,
            required: ['goal'],
            properties: {
              goal: {
                type: 'object',
                additionalProperties: true,
                required: ['goal_text'],
                properties: {
                  goal_type: { type: 'string' },
                  goal_text: { type: 'string' },
                },
              },
              action: { type: 'object', additionalProperties: true },
              magnitude: { type: 'object', additionalProperties: true },
              constraints_and_risks: { type: 'object', additionalProperties: true },
              evidence: { type: 'object', additionalProperties: true },
            },
          },
        },
      },
    },
    predicted_results: { type: 'array' },
    risk_analysis: { type: 'object', additionalProperties: true },
    explanations: { type: 'object', additionalProperties: true },
    diagnostic_findings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: true,
        properties: {
          finding: { type: 'string' },
          related_fields: { type: 'array', items: { type: 'string' } },
          evidence: { type: 'string' },
          confidence: { type: 'string' },
        },
      },
    },
    self_check: { type: 'object', additionalProperties: true },
  },
} as const;

/** 从 AJV 错误数组生成可读描述 */
export function formatAjvErrors(errors: Array<{ instancePath: string; message?: string }> | null | undefined): string {
  if (!errors || errors.length === 0) return '未知校验错误';
  return errors
    .slice(0, 5)
    .map(e => `${e.instancePath || '/'} ${e.message || ''}`.trim())
    .join('; ');
}
