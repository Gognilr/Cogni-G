/* V6.0 O1：LLM 输出用途边界与数值自造启发式回归。 */
const assert = require('assert');
const path = require('path');
const root = path.resolve(__dirname, '..');
const { applyLlmOutputPolicy, markAiHypothesis, LLM_OUTPUT_CLASSIFICATIONS } = require(path.join(root, 'dist', 'services', 'llm-output-policy-service'));

const factualContext = { layer3_process: { temperature: 350, pressure: 1.2 }, layer5_economics: { verified_cost: 88 } };
const payload = {
  result_summary: '建议把温度改到 390，成本将降至 66。',
  explanations: { sensitivity_analysis: '350 为已导入事实。', model_reasoning_summary: '390 是模型猜测。' },
  recommendations: [{ suggestion_five_part: { evidence: { model_reasoning_summary: '设定 390 后可能改善。' } } }],
  diagnostic_findings: [{ finding: '预计收率 92.5%', evidence: '缺少本地证据', confidence: 'medium' }],
};
const result = applyLlmOutputPolicy(payload, factualContext);
assert.strictEqual(result.policy.classification, 'HYPOTHESIS', '含建议的未声明输出必须保守归为 HYPOTHESIS');
assert.strictEqual(result.policy.ai_hypothesis, true, '候选假设必须明确标记');
assert.strictEqual(result.policy.fact_layer_write_allowed, false, 'LLM 输出不得取得事实层写权限');
assert(result.policy.fabricated_value_flags.some(flag => flag.value === '390'), '未在事实包中的数值必须被启发式标记');
assert(result.policy.fabricated_value_flags.some(flag => flag.value === '66'), '成本自造数值必须被启发式标记');
assert(String(result.payload.result_summary).includes('[AI Hypothesis]'), '候选摘要必须带 AI Hypothesis 强标');
assert(String(result.payload.result_summary).includes('[待本地证据复核]'), '未核验叙述数值必须脱离原文展示');
assert(String(result.payload.explanations.sensitivity_analysis).includes('350'), '已存在于事实包的数值不得误删');
assert.strictEqual(payload.result_summary, '建议把温度改到 390，成本将降至 66。', '策略层不得篡改调用方原始对象');
for (const category of LLM_OUTPUT_CLASSIFICATIONS) {
  assert.strictEqual(applyLlmOutputPolicy({ output_classification: category, result_summary: '无数值' }, factualContext).policy.classification, category, `四分类应接受 ${category}`);
}
// Z1 ㊴：出境代号里「数字接数字」的片段（E03C）不得被当成数值劈开，否则回程还原认不出代号；
// 本条建议自己的结构化区间在叙述里复述不算自造，区间外的新数值仍须标记。
{
  const alias = 'F_E9BFE03C5BF8AF1DAFC8';
  const out = applyLlmOutputPolicy({
    recommendations: [{ suggestion_five_part: {
      magnitude: { suggested_range_min: 506, suggested_range_max: 509 },
      evidence: { model_reasoning_summary: `当前${alias}为350℃，采用506–509℃保守区间，极限可到 520。` },
    } }],
  }, factualContext);
  const text = out.payload.recommendations[0].suggestion_five_part.evidence.model_reasoning_summary;
  assert(text.includes(alias), `代号必须原样保留，实际：${text}`);
  assert(text.includes('506–509℃'), `本条建议自己的区间不得被标记，实际：${text}`);
  assert(text.includes('350℃'), `事实包数值不得被标记，实际：${text}`);
  assert.deepStrictEqual(out.policy.fabricated_value_flags.map(flag => flag.value), ['520'], '只有区间外的自造数值被标记');
}
assert.strictEqual(markAiHypothesis('候选方向'), '[AI Hypothesis] 候选方向');
assert.strictEqual(markAiHypothesis('[AI Hypothesis] 候选方向'), '[AI Hypothesis] 候选方向', '标签必须幂等');
console.log('V6.0 O1 LLM output policy regression passed');
