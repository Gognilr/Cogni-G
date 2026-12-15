import { getDatabase } from '../main/database';
import { processRepository } from '../repositories/process-repository';
import { settingsRepository } from '../repositories/settings-repository';
import { whatIfService, WhatIfResult } from './whatif-service';
import { whatIfPredictService, WhatIfPrediction } from './whatif-predict-service';
import { isEconomicsEnabled } from '../shared/economics-flag';

/**
 * 经济下线（默认关）时培训只走 What-if 预测层：没有利润/能耗成本（null=未计算，不是 0），
 * 评分也只在安全与质量两维上归一。此前培训直调经济层，是绕过总开关的第二条路（Z1 装机普查）。
 */
export type TrainingWhatIfResult = WhatIfResult | (WhatIfPrediction & { deltaProfit: null; deltaEnergyCost: null });

interface TrainingSessionRow {
  id: number;
  trainee: string | null;
  case_ref: string | null;
  scenario_json: string | null;
  actions_json: string | null;
  score_json: string | null;
  report_json: string | null;
  created_at: string;
}

export interface TrainingScenario {
  task_id: number;
  task_code: string;
  task_name: string;
  task_type: string;
  process_code: string | null;
  target_summary: string | null;
  adjustable_fields: Array<{
    fieldCode: string;
    fieldName: string;
    unit: string;
    currentValue: number;
    minValue: number;
    maxValue: number;
    step: number;
    rangeSource: string;
  }>;
}

export interface TrainingAction {
  at: string;
  overrides: Record<string, number>;
  result: {
    /** 经济下线时为 null（未计算）。 */
    deltaProfit: number | null;
    deltaEnergyCost: number | null;
    deltaYield: Record<string, number>;
    oodFlag: boolean;
    confidence: number | null;
    warnings: string[];
    /** 旧会话缺少这些依据时不能补猜。 */
    qualityProgress?: number | null;
    rulesDeterminate?: boolean;
    hardViolation?: boolean;
    ruleConsequences: Array<{
      fieldCode: string;
      level: 'HARD_VIOLATION' | 'SOFT_WARNING' | 'PASS';
      description: string;
      descriptionEn?: string;
      actualValue: number | null;
      limitValue: number | null;
    }>;
  };
}

export interface TrainingScore {
  safety: number | null;
  quality: number | null;
  hardSteps?: number[];
  /** 经济下线时为 null：该维不参与评分。 */
  economy: number | null;
  energy: number | null;
  total: number | null;
  weights: { safety: number; quality: number; economy: number; energy: number };
}

export interface TrainingReport {
  session_id: number;
  trainee: string | null;
  case_ref: string | null;
  task_id: number;
  task_name: string;
  action_count: number;
  score: TrainingScore;
  key_decisions: TrainingAction[];
  generated_at: string;
  boundary: string;
}

export interface TrainingSessionDetail {
  id: number;
  trainee: string | null;
  case_ref: string | null;
  scenario: TrainingScenario | null;
  actions: TrainingAction[];
  score: TrainingScore | null;
  report: TrainingReport | null;
  created_at: string;
}

export class TrainingService {
  startSession(params: { caseRef?: string; taskId?: unknown; trainee?: string | null }): { sessionId: number; scenario: TrainingScenario } {
    const taskId = this.resolveTaskId(params);
    const detail = processRepository.getTaskDetail(taskId);
    if (!detail) throw new Error(`任务 ${taskId} 不存在`);
    const fields = whatIfPredictService.listAdjustableFields(taskId).slice(0, 12);
    const scenario: TrainingScenario = {
      task_id: taskId,
      task_code: String(detail.task.task_code || ''),
      task_name: String(detail.task.task_name || ''),
      task_type: String(detail.task.task_type || ''),
      process_code: detail.task.process_code || null,
      target_summary: detail.task.target_summary || null,
      adjustable_fields: fields,
    };
    const trainee = this.cleanOptional(params.trainee);
    const caseRef = this.cleanOptional(params.caseRef) || `task:${taskId}`;
    const db = getDatabase();
    const r = db.prepare(`
      INSERT INTO training_sessions (trainee, case_ref, scenario_json, actions_json, score_json, report_json, created_at)
      VALUES (?, ?, ?, '[]', NULL, NULL, datetime('now'))
    `).run(trainee, caseRef, JSON.stringify(scenario));
    return { sessionId: Number(r.lastInsertRowid), scenario };
  }

  async applyAction(sessionIdRaw: unknown, overridesRaw: unknown, bookIdRaw?: unknown): Promise<{ sessionId: number; result: TrainingWhatIfResult; action: TrainingAction }> {
    const sessionId = this.parsePositiveInt(sessionIdRaw, 'sessionId');
    const session = this.getRequiredSession(sessionId);
    const scenario = this.parseJson<TrainingScenario | null>(session.scenario_json, null);
    if (!scenario || !scenario.task_id) throw new Error(`训练会话 ${sessionId} 缺少任务工况`);
    const overrides = this.normalizeOverrides(overridesRaw);
    const bookId = this.parseOptionalPositiveInt(bookIdRaw, 'bookId');
    const detail = processRepository.getTaskDetail(scenario.task_id);
    const result: TrainingWhatIfResult = isEconomicsEnabled()
      ? await whatIfService.run({ taskId: scenario.task_id, overrides, bookId })
      : { ...(await whatIfPredictService.predict({ taskId: scenario.task_id, overrides })), deltaProfit: null, deltaEnergyCost: null };
    const action: TrainingAction = {
      at: new Date().toISOString(),
      overrides,
      result: this.summarizeResult(result),
    };
    if (result.stale) throw new Error('推演已过期，请重新推演');
    const changed = scenario.adjustable_fields.some(field =>
      Number.isFinite(overrides[field.fieldCode]) && overrides[field.fieldCode] !== field.currentValue);
    try {
      action.result.qualityProgress = changed ? this.qualityProgress(scenario, detail, result) : null;
    } catch {
      // 参照缺失时不能丢掉本次违规，也不能用默认分代替。
      action.result.qualityProgress = null;
    }
    // 推演是异步的；从最新回执同步追加，不能用旧数组覆盖并发完成的违规步骤。
    const latest = this.getRequiredSession(sessionId);
    if (latest.scenario_json !== session.scenario_json) {
      throw new Error('训练工况已变化，请重新推演');
    }
    const actions = this.parseActions(latest.actions_json);
    actions.push(action);
    getDatabase().prepare('UPDATE training_sessions SET actions_json = ?, score_json = NULL, report_json = NULL WHERE id = ?')
      .run(JSON.stringify(actions), sessionId);
    return { sessionId, result, action };
  }

  finishSession(sessionIdRaw: unknown): { sessionId: number; score: TrainingScore; report: TrainingReport } {
    const sessionId = this.parsePositiveInt(sessionIdRaw, 'sessionId');
    const session = this.getRequiredSession(sessionId);
    const scenario = this.parseJson<TrainingScenario | null>(session.scenario_json, null);
    if (!scenario || !scenario.task_id) throw new Error(`训练会话 ${sessionId} 缺少任务工况`);
    const actions = this.parseActions(session.actions_json);
    const score = this.scoreActions(actions);
    const report: TrainingReport = {
      session_id: sessionId,
      trainee: session.trainee || null,
      case_ref: session.case_ref || null,
      task_id: scenario.task_id,
      task_name: scenario.task_name,
      action_count: actions.length,
      score,
      key_decisions: actions.slice(-5),
      generated_at: new Date().toISOString(),
      boundary: '沙箱培训报告，仅用于操作员演练复盘，不写回生产数据。',
    };
    getDatabase().prepare('UPDATE training_sessions SET score_json = ?, report_json = ? WHERE id = ?')
      .run(JSON.stringify(score), JSON.stringify(report), sessionId);
    return { sessionId, score, report };
  }

  listSessions(limitRaw?: unknown): TrainingSessionDetail[] {
    const limit = this.parseOptionalPositiveInt(limitRaw, 'limit') || 50;
    const rows = getDatabase().prepare('SELECT * FROM training_sessions ORDER BY created_at DESC, id DESC LIMIT ?').all(limit) as TrainingSessionRow[];
    return rows.map(r => this.toDetail(r));
  }

  getSession(sessionIdRaw: unknown): TrainingSessionDetail {
    const row = this.getRequiredSession(this.parsePositiveInt(sessionIdRaw, 'sessionId'));
    return this.toDetail(row);
  }

  private resolveTaskId(params: { caseRef?: string; taskId?: unknown }): number {
    const direct = this.parseOptionalPositiveInt(params.taskId, 'taskId');
    if (direct) return direct;
    const ref = this.cleanOptional(params.caseRef);
    if (!ref) throw new Error('taskId 或 caseRef 不能为空');
    const db = getDatabase();
    const numericRef = parseInt(ref.replace(/^case:/, ''), 10);
    const row = isFinite(numericRef)
      ? db.prepare('SELECT linked_task_id FROM case_reviews WHERE id = ?').get(numericRef) as { linked_task_id: number | null } | undefined
      : db.prepare('SELECT linked_task_id FROM case_reviews WHERE case_code = ?').get(ref) as { linked_task_id: number | null } | undefined;
    if (!row || !row.linked_task_id) throw new Error(`案例 ${ref} 未绑定可演练任务`);
    return this.parsePositiveInt(row.linked_task_id, 'linked_task_id');
  }

  // 只比较本次推演前已有的明确产品点目标。保存归一后的进展，不在结算时用新配置反算旧行动。
  private qualityProgress(
    scenario: TrainingScenario,
    detail: ReturnType<typeof processRepository.getTaskDetail>,
    result: TrainingWhatIfResult,
  ): number | null {
    if (!detail || detail.task.id !== scenario.task_id || !scenario.process_code ||
        detail.task.process_code !== scenario.process_code || result.degraded || result.stale ||
        result.oodFlag !== false || (result.oodState && result.oodState !== 'in_dist')) return null;
    const rows = detail.product_result_values;
    const targets = rows.filter(row => row.target_value_number != null || row.target_value_text?.trim());
    if (!targets.length) return null;
    const lookup = getDatabase().prepare(
      'SELECT unit, safe_range_min, safe_range_max FROM field_dictionary WHERE field_code = ?'
    );
    let sum = 0;
    for (const row of targets) {
      const code = row.field_code;
      const target = row.target_value_number;
      const base = row.actual_value_number ?? row.current_value_number;
      const predicted = result.predicted[code];
      // 数值零是合法目标。文本、同码多行、跨来源碰撞、缺失预测都不能靠猜测补齐。
      if (!code || row.task_id !== scenario.task_id || row.target_value_text?.trim() ||
          row.evidence_state === 'mismatch' || row.evidence_state === 'scaleup_basis' ||
          rows.filter(other => other.field_code === code).length !== 1 ||
          detail.raw_material_metrics.some(other => other.field_code === code) ||
          detail.process_metric_values.some(other => other.field_code === code) ||
          typeof target !== 'number' || !Number.isFinite(target) ||
          typeof base !== 'number' || !Number.isFinite(base) || !Number.isFinite(predicted) ||
          !Number.isFinite(result.deltaYield[code]) ||
          result.deltaYield[code] !== whatIfPredictService.round4(predicted - base) ||
          ('baseValues' in result && result.baseValues[code] !== base)) return null;
      const meta = lookup.get(code) as { unit: string | null; safe_range_min: number | null; safe_range_max: number | null } | undefined;
      if (!meta || !row.unit?.trim() || meta.unit?.trim() !== row.unit.trim()) return null;
      const lo = meta.safe_range_min, hi = meta.safe_range_max;
      if (typeof lo !== 'number' || typeof hi !== 'number' || !Number.isFinite(hi - lo) || hi <= lo ||
          target < lo || target > hi || predicted < lo || predicted > hi || base < lo || base > hi) return null;
      sum += (Math.abs(base - target) - Math.abs(predicted - target)) / (hi - lo);
    }
    return sum / targets.length;
  }

  private scoreActions(actions: TrainingAction[]): TrainingScore {
    if (!actions.length || actions.some(action => !action?.result || !action.overrides ||
        !Object.entries(action.overrides).some(([key, value]) => key.trim() && Number.isFinite(value)))) {
      throw new Error('请先完成有效推演再评分');
    }
    const weights = this.scoreWeights();
    const last = actions[actions.length - 1].result;
    const hardSteps: number[] = [];
    let worstPenalty = 0;
    let checked = true;
    actions.forEach(({ result }, index) => {
      const consequences = result.ruleConsequences || [];
      const hard = result.hardViolation || consequences.some(item => item.level === 'HARD_VIOLATION');
      if (hard) hardSteps.push(index + 1);
      if (result.rulesDeterminate !== true) checked = false;
      const warnings = result.warnings || [];
      const soft = consequences.some(item => item.level === 'SOFT_WARNING');
      const penalty = Math.max(warnings.length, soft ? 1 : 0) * 10 + (result.oodFlag ? 20 : 0);
      worstPenalty = Math.max(worstPenalty, penalty);
    });
    // 不按步数均摊，否则在违规后反复推演即可抹平扣分。未完整校核不假报安全。
    const safety = checked ? this.clampScore(100 - worstPenalty - hardSteps.length * 25) : null;
    const progress = last.qualityProgress;
    const quality = typeof progress === 'number' && Number.isFinite(progress) && Math.abs(progress) <= 1
      ? this.clampScore(50 + 50 * progress) : null;
    const economy = weights.economy > 0 && last.deltaProfit !== null && Number.isFinite(last.deltaProfit)
      ? this.deltaScore(last.deltaProfit, 200) : null;
    const energy = weights.energy > 0 && last.deltaEnergyCost !== null && Number.isFinite(last.deltaEnergyCost)
      ? this.deltaScore(-last.deltaEnergyCost, 100) : null;
    const total = safety === null || quality === null || (weights.economy > 0 && economy === null) ||
      (weights.energy > 0 && energy === null) || (hardSteps.length && !weights.safety) ? null :
      this.clampScore(safety * weights.safety + quality * weights.quality +
        (economy ?? 0) * weights.economy + (energy ?? 0) * weights.energy);
    return { safety, quality, economy, energy, total, weights, hardSteps };
  }

  private scoreWeights(): TrainingScore['weights'] {
    const weights = this.configuredWeights();
    if (isEconomicsEnabled()) return weights;
    // 经济下线：经济与能耗成本两维不计分，剩余权重在安全/质量上重新归一
    const kept = weights.safety + weights.quality;
    if (!(kept > 0)) return { safety: 0.5, quality: 0.5, economy: 0, energy: 0 };
    return {
      safety: this.round4(weights.safety / kept),
      quality: this.round4(weights.quality / kept),
      economy: 0,
      energy: 0,
    };
  }

  private configuredWeights(): TrainingScore['weights'] {
    const fallback = { safety: 0.4, quality: 0.3, economy: 0.2, energy: 0.1 };
    const raw = settingsRepository.get('training_score_weights');
    if (!raw) return fallback;
    const parsed = this.parseJson<Partial<TrainingScore['weights']>>(raw, {});
    const next = {
      safety: this.positiveWeight(parsed.safety, fallback.safety),
      quality: this.positiveWeight(parsed.quality, fallback.quality),
      economy: this.positiveWeight(parsed.economy, fallback.economy),
      energy: this.positiveWeight(parsed.energy, fallback.energy),
    };
    const total = next.safety + next.quality + next.economy + next.energy;
    if (!isFinite(total) || total <= 0) return fallback;
    return {
      safety: this.round4(next.safety / total),
      quality: this.round4(next.quality / total),
      economy: this.round4(next.economy / total),
      energy: this.round4(next.energy / total),
    };
  }

  private summarizeResult(result: TrainingWhatIfResult): TrainingAction['result'] {
    return {
      deltaProfit: result.deltaProfit === null ? null : this.round2(result.deltaProfit),
      // GX-7：能耗差量可能为 null（降级路径"未知"），round2 只接受 number，null 透传保留语义。
      deltaEnergyCost: result.deltaEnergyCost === null ? null : this.round2(result.deltaEnergyCost),
      deltaYield: result.deltaYield || {},
      oodFlag: !!result.oodFlag,
      confidence: typeof result.confidence === 'number' && isFinite(result.confidence) ? this.round4(result.confidence) : null,
      warnings: Array.isArray(result.warnings) ? result.warnings.slice(0, 8) : [],
      hardViolation: result.ruleCheck?.violations?.some(item => item.violation_level === 'HARD_VIOLATION') === true,
      rulesDeterminate: result.ruleCheck?.determinate === true &&
        Array.isArray(result.ruleCheck.violations) &&
        (result.ruleCheck.passed === true || result.ruleCheck.violations.some(item => item.violation_level !== 'PASS')),
      ruleConsequences: Array.isArray(result.ruleCheck?.violations) ? result.ruleCheck.violations
        .slice().sort((a, b) => Number(b.violation_level === 'HARD_VIOLATION') - Number(a.violation_level === 'HARD_VIOLATION'))
        .slice(0, 12).map(item => ({
        fieldCode: item.field_code,
        level: item.violation_level,
        description: item.rule_description,
        descriptionEn: item.rule_description_en,
        actualValue: item.actual_value,
        limitValue: item.limit_value,
      })) : [],
    };
  }

  private getRequiredSession(sessionId: number): TrainingSessionRow {
    const row = getDatabase().prepare('SELECT * FROM training_sessions WHERE id = ?').get(sessionId) as TrainingSessionRow | undefined;
    if (!row) throw new Error(`训练会话 ${sessionId} 不存在`);
    return row;
  }

  private toDetail(row: TrainingSessionRow): TrainingSessionDetail {
    return {
      id: row.id,
      trainee: row.trainee || null,
      case_ref: row.case_ref || null,
      scenario: this.parseJson<TrainingScenario | null>(row.scenario_json, null),
      actions: this.parseActions(row.actions_json),
      score: this.parseJson<TrainingScore | null>(row.score_json, null),
      report: this.parseJson<TrainingReport | null>(row.report_json, null),
      created_at: row.created_at,
    };
  }

  private parseActions(text: string | null): TrainingAction[] {
    const parsed = this.parseJson<TrainingAction[]>(text, []);
    return Array.isArray(parsed) ? parsed : [];
  }

  private normalizeOverrides(raw: unknown): Record<string, number> {
    if (!raw || typeof raw !== 'object') throw new Error('overrides 不合法');
    const out: Record<string, number> = {};
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      const fc = String(key || '').trim();
      const n = parseFloat(String(value));
      if (fc && isFinite(n)) out[fc] = n;
    }
    if (Object.keys(out).length === 0) throw new Error('至少需要一个有效参数调整');
    return out;
  }

  private parsePositiveInt(raw: unknown, label: string): number {
    const n = parseInt(String(raw), 10);
    if (!isFinite(n) || n <= 0) throw new Error(`${label} 不合法`);
    return n;
  }

  private parseOptionalPositiveInt(raw: unknown, label: string): number | undefined {
    if (raw === undefined || raw === null || raw === '') return undefined;
    return this.parsePositiveInt(raw, label);
  }

  private cleanOptional(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const s = raw.trim();
    return s ? s : null;
  }

  private parseJson<T>(text: string | null, fallback: T): T {
    if (!text) return fallback;
    try { return JSON.parse(text) as T; } catch { return fallback; }
  }

  private positiveWeight(raw: unknown, fallback: number): number {
    const n = parseFloat(String(raw));
    return isFinite(n) && n >= 0 ? n : fallback;
  }

  private deltaScore(delta: number, scale: number): number {
    const n = this.num(delta);
    if (n >= 0) return this.clampScore(80 + Math.min(20, n / scale));
    return this.clampScore(80 + n / scale);
  }

  private clampScore(v: number): number {
    return this.round2(Math.max(0, Math.min(100, this.num(v))));
  }

  private num(v: unknown): number {
    const n = parseFloat(String(v));
    return isFinite(n) ? n : 0;
  }

  private round2(v: number): number {
    return Math.round(v * 100) / 100;
  }

  private round4(v: number): number {
    return Math.round(v * 10000) / 10000;
  }
}

export const trainingService = new TrainingService();
