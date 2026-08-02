import {
  STRESS_DIMENSIONS,
  STRESS_PROBABILITY_BASES,
  STRESS_SCENARIO_CONTRACT,
  STRESS_SCENARIO_KINDS,
  stressScenarioSha256,
  type StressAnalysisInput,
  type StressAnalysisResult,
  type StressCandidateInput,
  type StressCandidateResult,
  type StressDimension,
  type StressMatrixOptions,
  type StressScenario,
  type StressScenarioEvaluation,
  type StressVector,
} from '../shared/contracts/stress-scenario';
import type { ObjectiveSense, StrategyLabel } from '../shared/contracts/robust-strategy';

export class StressScenarioError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = 'StressScenarioError';
    this.code = code;
  }
}

const EMPTY_VECTOR: StressVector = {
  RAW_MATERIAL: 0,
  UTILITY_DISTURBANCE: 0,
  INSTRUMENT_BIAS: 0,
  EQUIPMENT_DECAY: 0,
  LABEL_DELAY: 0,
  MODEL_MISMATCH: 0,
};

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function sortedUnique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))].sort();
}

function cloneVector(overrides: Partial<StressVector> = {}): StressVector {
  return { ...EMPTY_VECTOR, ...overrides };
}

function factorKey(dimension: StressDimension): keyof StressVector {
  return dimension;
}

function objectiveWorse(a: number, b: number, sense: ObjectiveSense): boolean {
  return sense === 'maximize' ? a < b : a > b;
}

function validateObjectiveSenses(input: Record<string, ObjectiveSense>): Record<string, ObjectiveSense> {
  const senses: Record<string, ObjectiveSense> = {};
  for (const [key, sense] of Object.entries(input || {})) {
    if (key.trim() && (sense === 'maximize' || sense === 'minimize')) senses[key.trim()] = sense;
  }
  if (Object.keys(senses).length === 0) throw new StressScenarioError('OBJECTIVES_REQUIRED', '至少需要一个目标及优化方向');
  return Object.fromEntries(Object.entries(senses).sort(([a], [b]) => a.localeCompare(b)));
}

function validateScenario(scenario: StressScenario): void {
  if (!scenario || typeof scenario.scenario_id !== 'string' || !scenario.scenario_id.trim()) {
    throw new StressScenarioError('SCENARIO_ID_INVALID', '场景必须有非空 scenario_id');
  }
  if (!STRESS_SCENARIO_KINDS.includes(scenario.kind)) {
    throw new StressScenarioError('SCENARIO_KIND_INVALID', `场景 ${scenario.scenario_id} 的 kind 无效`);
  }
  for (const dimension of STRESS_DIMENSIONS) {
    const value = scenario.factors?.[factorKey(dimension)];
    if (!finite(value) || value < 0 || value > 1) {
      throw new StressScenarioError('FACTOR_INVALID', `场景 ${scenario.scenario_id} 的 ${dimension} 必须为 0–1 有限数`);
    }
  }
  if (scenario.weight != null && (!finite(scenario.weight) || scenario.weight < 0)) {
    throw new StressScenarioError('SCENARIO_WEIGHT_INVALID', `场景 ${scenario.scenario_id} 的 weight 无效`);
  }
}

function validateThreshold(name: string, value: number, high = 1): void {
  if (!finite(value) || value < 0 || value > high) throw new StressScenarioError('THRESHOLD_INVALID', `${name} 超出范围`);
}

function minMargin(evaluation: StressScenarioEvaluation): number | null {
  const margins = Object.values(evaluation.constraint_margins || {});
  if (margins.length === 0 || margins.some(value => !finite(value))) return null;
  return Math.min(...margins);
}

function hasConstraintViolation(evaluation: StressScenarioEvaluation): boolean {
  const margins = evaluation.constraint_margins || {};
  return Object.keys(margins).length === 0 || Object.values(margins).some(value => !finite(value) || value < 0);
}

function missingObjective(evaluation: StressScenarioEvaluation, senses: Record<string, ObjectiveSense>): boolean {
  return Object.keys(senses).some(key => !finite(evaluation.objective_values?.[key]));
}

function compareScenarioSeverity(
  a: { scenario: StressScenario; evaluation: StressScenarioEvaluation | null; violation: boolean },
  b: { scenario: StressScenario; evaluation: StressScenarioEvaluation | null; violation: boolean },
  senses: Record<string, ObjectiveSense>,
): number {
  if (a.violation !== b.violation) return a.violation ? -1 : 1;
  const aMargin = a.evaluation ? minMargin(a.evaluation) : null;
  const bMargin = b.evaluation ? minMargin(b.evaluation) : null;
  if (aMargin == null && bMargin != null) return -1;
  if (aMargin != null && bMargin == null) return 1;
  if (aMargin != null && bMargin != null && aMargin !== bMargin) return aMargin - bMargin;
  for (const key of Object.keys(senses)) {
    const av = a.evaluation?.objective_values?.[key];
    const bv = b.evaluation?.objective_values?.[key];
    if (finite(av) && finite(bv) && av !== bv) return objectiveWorse(av, bv, senses[key]) ? -1 : 1;
    if (!finite(av) && finite(bv)) return -1;
    if (finite(av) && !finite(bv)) return 1;
  }
  return a.scenario.scenario_id.localeCompare(b.scenario.scenario_id);
}

export class StressScenarioService {
  /** 构造固定的基线、单因子、联合中等和联合极端场景；不引入随机采样。 */
  buildScenarioMatrix(options: StressMatrixOptions = {}): StressScenario[] {
    const moderate = options.moderate_level ?? 0.5;
    const extreme = options.extreme_level ?? 1;
    validateThreshold('moderate_level', moderate);
    validateThreshold('extreme_level', extreme);
    const includeSingle = options.include_single_factor !== false;
    const scenarios: StressScenario[] = [{
      scenario_id: 'baseline',
      kind: 'BASELINE',
      factors: cloneVector(),
      weight: null,
      evidence_ref: null,
    }];
    if (includeSingle) {
      for (const dimension of STRESS_DIMENSIONS) {
        scenarios.push({
          scenario_id: `single_${dimension.toLowerCase()}_moderate`,
          kind: 'SINGLE_FACTOR',
          factors: cloneVector({ [factorKey(dimension)]: moderate }),
          weight: null,
          evidence_ref: null,
        });
      }
    }
    scenarios.push(
      { scenario_id: 'joint_moderate', kind: 'JOINT', factors: cloneVector(Object.fromEntries(STRESS_DIMENSIONS.map(d => [factorKey(d), moderate])) as Partial<StressVector>), weight: null, evidence_ref: null },
      { scenario_id: 'joint_extreme', kind: 'JOINT', factors: cloneVector(Object.fromEntries(STRESS_DIMENSIONS.map(d => [factorKey(d), extreme])) as Partial<StressVector>), weight: null, evidence_ref: null },
    );
    return scenarios;
  }

  analyze(input: StressAnalysisInput): StressAnalysisResult {
    if (!input || !Array.isArray(input.scenarios) || input.scenarios.length === 0 || input.scenarios.length > 1000) {
      throw new StressScenarioError('SCENARIOS_INVALID', '压力测试场景必须为 1–1000 个');
    }
    if (!Array.isArray(input.candidates) || input.candidates.length === 0 || input.candidates.length > 1000) {
      throw new StressScenarioError('CANDIDATES_INVALID', '压力测试候选必须为 1–1000 个');
    }
    const senses = validateObjectiveSenses(input.objective_senses);
    validateThreshold('max_violation_probability', input.max_violation_probability);
    if (input.max_model_mismatch_score != null) validateThreshold('max_model_mismatch_score', input.max_model_mismatch_score);
    if (input.max_label_delay_hours != null) validateThreshold('max_label_delay_hours', input.max_label_delay_hours, Number.MAX_SAFE_INTEGER);

    const scenarios = input.scenarios.slice().sort((a, b) => a.scenario_id.localeCompare(b.scenario_id));
    const scenarioIds = new Set<string>();
    for (const scenario of scenarios) {
      validateScenario(scenario);
      if (scenarioIds.has(scenario.scenario_id)) throw new StressScenarioError('SCENARIO_DUPLICATE', `场景 ${scenario.scenario_id} 重复`);
      scenarioIds.add(scenario.scenario_id);
    }
    const weighted = scenarios.some(scenario => scenario.weight != null);
    if (weighted && scenarios.some(scenario => scenario.weight == null)) {
      throw new StressScenarioError('SCENARIO_WEIGHT_INCOMPLETE', '使用加权概率时每个场景都必须提供 weight');
    }
    const weightTotal = scenarios.reduce((sum, scenario) => sum + (scenario.weight ?? 0), 0);
    if (weighted && weightTotal <= 0) throw new StressScenarioError('SCENARIO_WEIGHT_EMPTY', '场景权重总和必须大于 0');

    const candidateIds = new Set<string>();
    const candidateResults = input.candidates.map(candidate => {
      if (!candidate || typeof candidate.candidate_id !== 'string' || !candidate.candidate_id.trim()) {
        throw new StressScenarioError('CANDIDATE_ID_INVALID', '候选必须有非空 candidate_id');
      }
      if (candidateIds.has(candidate.candidate_id)) throw new StressScenarioError('CANDIDATE_DUPLICATE', `候选 ${candidate.candidate_id} 重复`);
      candidateIds.add(candidate.candidate_id);
      return this.analyzeCandidate(candidate, scenarios, senses, input, weighted, weightTotal);
    }).sort((a, b) => a.candidate_id.localeCompare(b.candidate_id));

    const feasibleStrategyLabels = candidateResults
      .filter(result => result.status !== 'ABANDONED' && result.strategy_label != null)
      .map(result => result.strategy_label as StrategyLabel)
      .sort();
    const warnings = sortedUnique([
      ...(weighted ? [] : ['SCENARIO_WEIGHTS_UNAVAILABLE_EMPIRICAL_ONLY']),
      ...(candidateResults.some(result => result.condition_codes.includes('MODEL_MISMATCH_UNAVAILABLE')) ? ['MODEL_MISMATCH_UNAVAILABLE'] : []),
      ...(candidateResults.some(result => result.condition_codes.includes('LABEL_DELAY_UNAVAILABLE')) ? ['LABEL_DELAY_UNAVAILABLE'] : []),
      ...(candidateResults.some(result => result.status === 'ABANDONED') ? [] : ['NO_CANDIDATE_ABANDONED_BY_STRESS']),
    ]);
    const base = {
      contract: STRESS_SCENARIO_CONTRACT,
      scenario_count: scenarios.length,
      candidate_count: candidateResults.length,
      candidate_results: candidateResults,
      feasible_strategy_labels: feasibleStrategyLabels,
      abandoned_candidate_ids: candidateResults.filter(result => result.status === 'ABANDONED').map(result => result.candidate_id),
      warnings,
    };
    return { ...base, content_sha256: stressScenarioSha256(base) };
  }

  private analyzeCandidate(
    candidate: StressCandidateInput,
    scenarios: StressScenario[],
    senses: Record<string, ObjectiveSense>,
    input: StressAnalysisInput,
    weighted: boolean,
    weightTotal: number,
  ): StressCandidateResult {
    const evaluations = new Map<string, StressScenarioEvaluation>();
    const duplicateEvaluationIds = new Set<string>();
    for (const evaluation of candidate.evaluations || []) {
      if (!evaluation || evaluation.candidate_id !== candidate.candidate_id || !scenarios.some(scenario => scenario.scenario_id === evaluation.scenario_id)) continue;
      if (duplicateEvaluationIds.has(evaluation.scenario_id)) throw new StressScenarioError('EVALUATION_DUPLICATE', `${candidate.candidate_id}/${evaluation.scenario_id} 重复`);
      duplicateEvaluationIds.add(evaluation.scenario_id);
      evaluations.set(evaluation.scenario_id, evaluation);
    }
    const evaluated = scenarios.map(scenario => evaluations.get(scenario.scenario_id) || null);
    const scenarioRows = evaluated.map((evaluation, index) => {
      const scenario = scenarios[index];
      const invalidStatus = evaluation == null || (evaluation.status != null && evaluation.status !== 'EVALUATED');
      const invalidObjective = evaluation != null && missingObjective(evaluation, senses);
      const invalidMargins = evaluation != null && (Object.keys(evaluation.constraint_margins || {}).length === 0 || Object.values(evaluation.constraint_margins).some(value => !finite(value)));
      const violation = invalidStatus || invalidObjective || invalidMargins || (evaluation != null && hasConstraintViolation(evaluation));
      return { scenario, evaluation, violation, invalidStatus, invalidObjective, invalidMargins };
    });
    const violationCount = scenarioRows.filter(row => row.violation).length;
    const violationProbability = weighted
      ? scenarioRows.reduce((sum, row) => sum + (row.violation ? (row.scenario.weight ?? 0) : 0), 0) / weightTotal
      : violationCount / scenarios.length;
    const validRows = scenarioRows.filter(row => row.evaluation != null && !row.invalidStatus && !row.invalidObjective && !row.invalidMargins);
    const worstRow = scenarioRows.slice().sort((a, b) => compareScenarioSeverity(a, b, senses))[0] || null;
    const worstCaseObjectives: Record<string, number> = {};
    for (const key of Object.keys(senses)) {
      const values = validRows.map(row => row.evaluation?.objective_values[key]).filter(finite);
      if (values.length > 0) worstCaseObjectives[key] = senses[key] === 'maximize' ? Math.min(...values) : Math.max(...values);
    }
    const margins = validRows.flatMap(row => Object.values(row.evaluation?.constraint_margins || {})).filter(finite);
    const mismatchValues = validRows.map(row => row.evaluation?.model_mismatch_score).filter(finite);
    const delayValues = validRows.map(row => row.evaluation?.label_delay_hours).filter(finite);
    const reasons: string[] = [];
    const conditions: string[] = [];
    if (candidate.admission_status === 'REJECTED') reasons.push('ADMISSION_REJECTED');
    if (scenarioRows.some(row => row.invalidStatus)) reasons.push('SCENARIO_EVALUATION_MISSING_OR_FAILED');
    if (scenarioRows.some(row => row.invalidObjective)) reasons.push('OBJECTIVE_VALUE_MISSING_OR_NONFINITE');
    if (scenarioRows.some(row => row.invalidMargins)) reasons.push('CONSTRAINT_MARGINS_MISSING_OR_NONFINITE');
    if (violationCount > 0) conditions.push('HARD_CONSTRAINT_VIOLATION_PRESENT');
    if (violationProbability > input.max_violation_probability) reasons.push('VIOLATION_PROBABILITY_EXCEEDS_LIMIT');
    if (input.max_model_mismatch_score == null || mismatchValues.length < validRows.length) conditions.push('MODEL_MISMATCH_UNAVAILABLE');
    const maxMismatch = mismatchValues.length > 0 ? Math.max(...mismatchValues) : null;
    if (maxMismatch != null && input.max_model_mismatch_score != null && maxMismatch > input.max_model_mismatch_score) reasons.push('MODEL_MISMATCH_EXCEEDS_LIMIT');
    if (input.max_label_delay_hours == null || delayValues.length < validRows.length) conditions.push('LABEL_DELAY_UNAVAILABLE');
    const maxDelay = delayValues.length > 0 ? Math.max(...delayValues) : null;
    if (maxDelay != null && input.max_label_delay_hours != null && maxDelay > input.max_label_delay_hours) reasons.push('LABEL_DELAY_EXCEEDS_LIMIT');
    if (violationProbability > 0 && violationProbability <= input.max_violation_probability) conditions.push('VIOLATION_PROBABILITY_WITHIN_LIMIT');
    if (!weighted) conditions.push('EMPIRICAL_PROBABILITY_ONLY');
    const abandonmentReasons = sortedUnique(reasons);
    const conditionCodes = sortedUnique(conditions);
    const status = abandonmentReasons.length > 0
      ? 'ABANDONED'
      : conditionCodes.length > 0
        ? 'CONDITIONAL'
        : 'ROBUST';
    return {
      candidate_id: candidate.candidate_id,
      strategy_label: candidate.strategy_label ?? null,
      status,
      scenario_count: scenarios.length,
      evaluated_count: validRows.length,
      violation_count: violationCount,
      violation_probability: Number(violationProbability.toFixed(12)),
      probability_basis: weighted ? STRESS_PROBABILITY_BASES[1] : STRESS_PROBABILITY_BASES[0],
      worst_case_scenario_id: worstRow?.scenario.scenario_id ?? null,
      worst_case_objectives: worstCaseObjectives,
      min_constraint_margin: margins.length > 0 ? Math.min(...margins) : null,
      max_model_mismatch_score: maxMismatch,
      max_label_delay_hours: maxDelay,
      violation_scenario_ids: scenarioRows.filter(row => row.violation).map(row => row.scenario.scenario_id).sort(),
      abandonment_reasons: abandonmentReasons,
      condition_codes: conditionCodes,
    };
  }
}

export const stressScenarioService = new StressScenarioService();
