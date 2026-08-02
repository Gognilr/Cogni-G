/* eslint-disable no-console */
const assert = require('assert');
const { app } = require('electron');

function log(message) { console.log(`[v62-o4-stress] ${message}`); }

app.whenReady().then(() => {
  const { StressScenarioService } = require('../dist/services/stress-scenario-service');
  const service = new StressScenarioService();
  let passed = 0;
  const check = (name, fn) => {
    try {
      fn();
      passed += 1;
      log(`PASS ${name}`);
    } catch (error) {
      console.error(`[v62-o4-stress] FAIL ${name}`, error);
      app.exit(1);
    }
  };

  const matrix = service.buildScenarioMatrix();
  const weightedScenarios = matrix.map((scenario) => ({ ...scenario, weight: 1 }));
  const objectiveSenses = { quality: 'maximize', energy: 'minimize' };
  const evaluate = (candidateId, overrides = {}) => weightedScenarios.map((scenario) => ({
    candidate_id: candidateId,
    scenario_id: scenario.scenario_id,
    objective_values: {
      quality: 90 - scenario.factors.RAW_MATERIAL * 5 - scenario.factors.EQUIPMENT_DECAY * 8,
      energy: 10 + scenario.factors.UTILITY_DISTURBANCE * 3 + scenario.factors.EQUIPMENT_DECAY * 2,
      ...(overrides[scenario.scenario_id]?.objective_values || {}),
    },
    constraint_margins: {
      pressure: 0.6 - scenario.factors.UTILITY_DISTURBANCE * 0.2,
      equipment: 0.7 - scenario.factors.EQUIPMENT_DECAY * 0.3,
      ...(overrides[scenario.scenario_id]?.constraint_margins || {}),
    },
    model_mismatch_score: overrides[scenario.scenario_id]?.model_mismatch_score ?? 0.1 + scenario.factors.MODEL_MISMATCH * 0.2,
    label_delay_hours: overrides[scenario.scenario_id]?.label_delay_hours ?? 1 + scenario.factors.LABEL_DELAY * 3,
    status: 'EVALUATED',
  }));

  check('001 默认矩阵覆盖六类单因子与联合极端', () => {
    assert.strictEqual(matrix.length, 9);
    assert.deepStrictEqual(Object.keys(matrix.find((item) => item.scenario_id === 'joint_extreme').factors).sort(), [
      'EQUIPMENT_DECAY', 'INSTRUMENT_BIAS', 'LABEL_DELAY', 'MODEL_MISMATCH', 'RAW_MATERIAL', 'UTILITY_DISTURBANCE',
    ]);
    assert(matrix.find((item) => item.scenario_id === 'joint_extreme').factors.MODEL_MISMATCH === 1);
  });

  let result;
  check('002 正常策略点输出最坏目标与稳健状态', () => {
    result = service.analyze({
      scenarios: weightedScenarios,
      candidates: [{ candidate_id: 'c-good', strategy_label: 'BALANCED', admission_status: 'ACCEPTED', evaluations: evaluate('c-good') }],
      objective_senses: objectiveSenses,
      max_violation_probability: 0,
      max_model_mismatch_score: 0.6,
      max_label_delay_hours: 8,
    });
    const row = result.candidate_results[0];
    assert.strictEqual(row.status, 'ROBUST');
    assert.strictEqual(row.probability_basis, 'WEIGHTED');
    assert.strictEqual(row.violation_probability, 0);
    assert.strictEqual(row.worst_case_objectives.quality, 77);
    assert.strictEqual(row.worst_case_objectives.energy, 15);
    assert.strictEqual(row.abandonment_reasons.length, 0);
  });

  check('003 联合极端越限输出违例概率与放弃理由', () => {
    const bad = evaluate('c-bad', {
      joint_extreme: {
        constraint_margins: { equipment: -0.4 },
        model_mismatch_score: 0.9,
        label_delay_hours: 12,
      },
    });
    const analyzed = service.analyze({
      scenarios: weightedScenarios,
      candidates: [{ candidate_id: 'c-bad', strategy_label: 'AGGRESSIVE', admission_status: 'ACCEPTED', evaluations: bad }],
      objective_senses: objectiveSenses,
      max_violation_probability: 0.1,
      max_model_mismatch_score: 0.6,
      max_label_delay_hours: 8,
    });
    const row = analyzed.candidate_results[0];
    assert.strictEqual(row.status, 'ABANDONED');
    assert(row.violation_probability > 0.1);
    assert(row.violation_scenario_ids.includes('joint_extreme'));
    assert(row.abandonment_reasons.includes('VIOLATION_PROBABILITY_EXCEEDS_LIMIT'));
    assert(row.abandonment_reasons.includes('MODEL_MISMATCH_EXCEEDS_LIMIT'));
    assert(row.abandonment_reasons.includes('LABEL_DELAY_EXCEEDS_LIMIT'));
  });

  check('004 少量可控违例降为条件结果而非伪造稳健', () => {
    const conditional = evaluate('c-conditional', {
      joint_extreme: { constraint_margins: { equipment: -0.1 } },
    });
    const analyzed = service.analyze({
      scenarios: weightedScenarios,
      candidates: [{ candidate_id: 'c-conditional', strategy_label: 'CONSERVATIVE', admission_status: 'ACCEPTED', evaluations: conditional }],
      objective_senses: objectiveSenses,
      max_violation_probability: 0.2,
      max_model_mismatch_score: 0.6,
      max_label_delay_hours: 8,
    });
    const row = analyzed.candidate_results[0];
    assert.strictEqual(row.status, 'CONDITIONAL');
    assert(row.condition_codes.includes('HARD_CONSTRAINT_VIOLATION_PRESENT'));
    assert(row.condition_codes.includes('VIOLATION_PROBABILITY_WITHIN_LIMIT'));
  });

  check('005 缺场景评估 fail-closed', () => {
    const incomplete = evaluate('c-missing').slice(0, -1);
    const analyzed = service.analyze({
      scenarios: weightedScenarios,
      candidates: [{ candidate_id: 'c-missing', evaluations: incomplete }],
      objective_senses: objectiveSenses,
      max_violation_probability: 0.2,
    });
    const row = analyzed.candidate_results[0];
    assert.strictEqual(row.status, 'ABANDONED');
    assert(row.abandonment_reasons.includes('SCENARIO_EVALUATION_MISSING_OR_FAILED'));
    assert(row.violation_scenario_ids.length === 1);
  });

  check('006 场景/候选重排仍产生相同内容哈希', () => {
    const reversed = service.analyze({
      scenarios: weightedScenarios.slice().reverse(),
      candidates: [{ candidate_id: 'c-good', strategy_label: 'BALANCED', evaluations: evaluate('c-good').reverse() }],
      objective_senses: { energy: 'minimize', quality: 'maximize' },
      max_violation_probability: 0,
      max_model_mismatch_score: 0.6,
      max_label_delay_hours: 8,
    });
    assert.strictEqual(result.content_sha256, reversed.content_sha256);
  });

  check('007 非有限扰动拒绝，避免把场景噪声当证据', () => {
    assert.throws(() => service.analyze({
      scenarios: [{ ...weightedScenarios[0], factors: { ...weightedScenarios[0].factors, RAW_MATERIAL: NaN } }],
      candidates: [{ candidate_id: 'c', evaluations: [] }],
      objective_senses: objectiveSenses,
      max_violation_probability: 0,
    }), /FACTOR_INVALID/);
  });

  log(`总计 ${passed}/7`);
  if (passed !== 7) app.exit(1);
  app.quit();
}).catch((error) => {
  console.error('[v62-o4-stress] fatal', error);
  app.exit(1);
  app.quit();
});
