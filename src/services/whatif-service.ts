import { getDatabase } from '../main/database';
import { processRepository } from '../repositories/process-repository';
import { taskContextBuilder } from './task-context-builder';
import { mlBridgeService } from './ml-bridge-service';
import { economicCalcService, EconCalcResult } from './economic-calc-service';
import { ruleEngineService } from './rule-engine-service';
import { RuleCheckResult } from '../shared/types';
import { runManifestService } from './run-manifest-service';

export interface WhatIfInput {
  taskId: number;
  overrides: Record<string, number>;
  bookId?: number;
  /** R2：仅由派生重放写入；历史 manifest 本身永不覆盖。 */
  sourceManifestId?: number;
}

export interface WhatIfField {
  fieldCode: string;
  fieldName: string;
  unit: string;
  currentValue: number;
  minValue: number;
  maxValue: number;
  step: number;
  rangeSource: 'industrial_limits' | 'field_dictionary' | 'history_3sigma' | 'local_window';
}

export interface WhatIfResult {
  predicted: Record<string, number>;
  baseEcon: EconCalcResult;
  newEcon: EconCalcResult;
  deltaProfit: number;
  /** GX-7：系数回退/降级路径无法给出能耗差量时为 null（"未知"），禁止用 0 伪装"无变化"。 */
  deltaEnergyCost: number | null;
  deltaYield: Record<string, number>;
  /** GX-7：本次结果来自系数估算/降级路径（非工艺模型推演），前端须显式标注。 */
  degraded?: boolean;
  oodFlag: boolean;
  /** A4：系数回退没有模型分布依据，OOD 只能标记为 unknown。 */
  oodState?: 'in_dist' | 'out_of_dist' | 'unknown';
  confidence: number | null;
  warnings: string[];
  /** What-if 工况（覆盖值 + 预测值）经第一道规则拦截后的结果，供结果面板直接透出。 */
  ruleCheck: RuleCheckResult;
  stale?: boolean;
  /** R10：What-if 继承经济核算正式性，草稿不得被当作正式比较基线。 */
  formal_status?: 'complete' | 'draft_incomplete';
}

interface NormalizedInput {
  taskId: number;
  overrides: Record<string, number>;
  bookId?: number;
  sourceManifestId?: number;
}

interface FieldMetaRow {
  field_name: string | null;
  unit: string | null;
  safe_range_min: number | null;
  safe_range_max: number | null;
}

interface LimitRow {
  min_value: number | null;
  max_value: number | null;
  unit: string | null;
}

interface CoeffRow {
  value: number;
}

/**
 * R1 / TC64-WHATIF-OVERRIDE：What-if 只允许覆盖 ML 特征实际读取的工艺拓扑。
 *
 * TaskContextPackage 没有扁平 process_metric_values；工艺指标位于
 * layer3_process_dynamic[].stages[].units[].metrics[]。未命中的字段必须如实
 * 返回，不能伪造一条 ML 不会读取的顶层记录来掩盖覆盖失败。
 */
export function applyNestedOverrides(
  modCtx: Record<string, unknown>,
  overrides: Record<string, number>,
): string[] {
  const hit = new Set<string>();
  const layer3 = modCtx['layer3_process_dynamic'];
  if (Array.isArray(layer3)) {
    for (const area of layer3 as Array<Record<string, unknown>>) {
      const stages = Array.isArray(area['stages'])
        ? area['stages'] as Array<Record<string, unknown>>
        : [];
      for (const stage of stages) {
        const units = Array.isArray(stage['units'])
          ? stage['units'] as Array<Record<string, unknown>>
          : [];
        for (const unit of units) {
          const metrics = Array.isArray(unit['metrics'])
            ? unit['metrics'] as Array<Record<string, unknown>>
            : [];
          for (const metric of metrics) {
            const fc = typeof metric['field_code'] === 'string' ? metric['field_code'] as string : '';
            if (!fc || !Object.prototype.hasOwnProperty.call(overrides, fc)) continue;
            const value = parseFloat(String(overrides[fc]));
            if (!isFinite(value)) continue;
            metric['actual_value'] = value;
            metric['current_value'] = value;
            hit.add(fc);
          }
        }
      }
    }
  }
  return Object.keys(overrides).filter((fc) => !hit.has(fc));
}

export class WhatIfService {
  private latestSeq = new Map<number, number>();
  private inFlight = new Map<number, Promise<WhatIfResult>>();

  async run(input: WhatIfInput): Promise<WhatIfResult> {
    const normalized = this.normalizeInput(input);
    const seq = (this.latestSeq.get(normalized.taskId) || 0) + 1;
    this.latestSeq.set(normalized.taskId, seq);

    const active = this.inFlight.get(normalized.taskId);
    if (active) {
      await active.catch(() => undefined);
      if (this.latestSeq.get(normalized.taskId) !== seq) return this.staleResult(normalized);
    }

    const promise = this.runNow(normalized, seq);
    this.inFlight.set(normalized.taskId, promise);
    try {
      return await promise;
    } finally {
      if (this.inFlight.get(normalized.taskId) === promise) {
        this.inFlight.delete(normalized.taskId);
      }
    }
  }

  /** 用户显式保存时才持久化 What-if；滑杆预览始终保持临时，不污染审计与训练数据。 */
  async saveRun(input: WhatIfInput): Promise<{ runId: number; manifestId: number; result: WhatIfResult }> {
    const normalized = this.normalizeInput(input);
    const result = await this.run(input);
    if (result.stale) throw new Error('What-if 结果已过期，不能签封');
    result.formal_status = result.newEcon.status;
    const db = getDatabase();
    let runId = 0;
    let manifestId = 0;
    db.transaction(() => {
      if (result.formal_status !== 'complete') throw new Error('经济输入不完整，草稿 What-if 不能签封为正式比较基线');
      const row = db.prepare(`INSERT INTO whatif_runs (task_id, overrides_json, result_json, book_id) VALUES (?, ?, ?, ?)`)
        .run(normalized.taskId, JSON.stringify(normalized.overrides), JSON.stringify(result), normalized.bookId == null ? null : normalized.bookId);
      runId = Number(row.lastInsertRowid);
      manifestId = runManifestService.createOn(db, {
        entityType: 'whatif_snapshot', entityId: runId, taskId: normalized.taskId,
        inputSnapshot: { task_id: normalized.taskId, overrides: normalized.overrides, book_id: normalized.bookId || null },
        settings: { ood: result.oodFlag, rule_passed: result.ruleCheck?.passed ?? null }, algorithmVersion: 'v5.5-whatif-v1',
        sourceManifestId: normalized.sourceManifestId || null,
      });
    })();
    return { runId, manifestId, result };
  }

  /** R2：从签封 What-if manifest 创建新运行和新 manifest，旧证据绝不原地覆盖。 */
  async replaySavedRun(manifestIdRaw: unknown): Promise<{ runId: number; manifestId: number; result: WhatIfResult }> {
    const manifestId = parseInt(String(manifestIdRaw), 10);
    if (!Number.isFinite(manifestId) || manifestId <= 0) throw new Error('source_manifest_id 必须是正整数');
    const source = runManifestService.getById(manifestId);
    if (!source) throw new Error('来源运行清单不存在');
    if (source.entity_type !== 'whatif_snapshot') throw new Error('当前仅支持从 What-if 运行清单派生重放');
    if (!source.snapshot) throw new Error('来源运行清单仅有摘要，不可完整重放');
    if (!source.snapshot.integrity_ok) throw new Error('来源运行清单内容校验失败，拒绝重放');
    const input = source.snapshot.payload.input as Record<string, unknown> | undefined;
    const taskId = parseInt(String(input?.task_id), 10);
    if (!Number.isFinite(taskId) || taskId <= 0 || !input?.overrides || typeof input.overrides !== 'object' || Array.isArray(input.overrides)) {
      throw new Error('来源运行清单缺少可重放的 What-if 输入');
    }
    const overrides: Record<string, number> = {};
    for (const [fieldCode, raw] of Object.entries(input.overrides as Record<string, unknown>)) {
      const value = parseFloat(String(raw));
      if (!fieldCode || !Number.isFinite(value)) throw new Error(`来源运行清单包含无效覆盖值：${fieldCode || '未知字段'}`);
      overrides[fieldCode] = value;
    }
    const bookId = input.book_id == null ? undefined : parseInt(String(input.book_id), 10);
    return this.saveRun({ taskId, overrides, bookId: Number.isFinite(bookId) && bookId! > 0 ? bookId : undefined, sourceManifestId: manifestId });
  }

  listAdjustableFields(taskIdRaw: number): WhatIfField[] {
    const taskId = parseInt(String(taskIdRaw), 10);
    if (!isFinite(taskId)) throw new Error('taskId 不合法');
    const detail = processRepository.getTaskDetail(taskId);
    if (!detail) throw new Error(`任务 ${taskId} 不存在`);

    const db = getDatabase();
    const metaStmt = db.prepare(
      'SELECT field_name, unit, safe_range_min, safe_range_max FROM field_dictionary WHERE field_code = ?'
    );
    const limitStmt = db.prepare(
      'SELECT min_value, max_value, unit FROM industrial_limits WHERE param_code = ? AND COALESCE(enabled, 1) = 1 LIMIT 1'
    );
    const seen = new Set<string>();
    const fields: WhatIfField[] = [];

    for (const metric of detail.process_metric_values || []) {
      const fc = (metric.field_code || '').trim();
      if (!fc || seen.has(fc) || this.isDerivedField(fc)) continue;
      const current = this.firstNumber(metric.actual_value, metric.current_value, metric.average_value, metric.setpoint_value);
      if (current === null) continue;
      seen.add(fc);

      const meta = metaStmt.get(fc) as FieldMetaRow | undefined;
      const limit = limitStmt.get(fc) as LimitRow | undefined;
      let lo: number | null = null;
      let hi: number | null = null;
      let source: WhatIfField['rangeSource'] = 'local_window';

      if (limit && this.isFiniteNumber(limit.min_value) && this.isFiniteNumber(limit.max_value) && limit.max_value! > limit.min_value!) {
        lo = parseFloat(String(limit.min_value));
        hi = parseFloat(String(limit.max_value));
        source = 'industrial_limits';
      } else if (meta && this.isFiniteNumber(meta.safe_range_min) && this.isFiniteNumber(meta.safe_range_max) && meta.safe_range_max! > meta.safe_range_min!) {
        lo = parseFloat(String(meta.safe_range_min));
        hi = parseFloat(String(meta.safe_range_max));
        source = 'field_dictionary';
      } else {
        const hist = processRepository.getHistoricalParamStats(fc);
        if (hist && isFinite(hist.std) && hist.std > 0) {
          lo = hist.mean - 3 * hist.std;
          hi = hist.mean + 3 * hist.std;
          source = 'history_3sigma';
        }
      }

      if (lo === null || hi === null || !isFinite(lo) || !isFinite(hi) || hi <= lo) {
        const span = Math.max(Math.abs(current) * 0.3, 1);
        lo = current - span;
        hi = current + span;
        source = 'local_window';
      }
      if (current < lo) lo = current;
      if (current > hi) hi = current;
      if (hi <= lo) {
        lo = current - 1;
        hi = current + 1;
      }
      const span = hi - lo;
      fields.push({
        fieldCode: fc,
        fieldName: (meta && meta.field_name) || metric.field_name || fc,
        unit: (meta && meta.unit) || metric.unit || (limit && limit.unit) || '',
        currentValue: this.round4(current),
        minValue: this.round4(lo),
        maxValue: this.round4(hi),
        step: this.round4(Math.max(span / 100, 0.0001)),
        rangeSource: source,
      });
    }

    return fields;
  }

  private async runNow(input: NormalizedInput, seq: number): Promise<WhatIfResult> {
    const detail = processRepository.getTaskDetail(input.taskId);
    if (!detail) throw new Error(`任务 ${input.taskId} 不存在`);

    const baseEcon = economicCalcService.calcForTask(input.taskId, input.bookId);
    const baseValues = economicCalcService.readTaskNumericValues(input.taskId);
    const warnings: string[] = [];
    const processCode = (detail.task.process_code || '').trim();

    if (!processCode) {
      warnings.push('无工艺模型，经济差量为系数估算');
      return this.coefficientFallback(input, baseEcon, baseValues, warnings);
    }

    const contextPkg = taskContextBuilder.build(detail) as unknown as Record<string, unknown>;
    const modCtx = JSON.parse(JSON.stringify(contextPkg)) as Record<string, unknown>;
    const unmatched = applyNestedOverrides(modCtx, input.overrides);
    for (const fc of unmatched) warnings.push(`字段 ${fc} 未命中六层包工艺参数，覆盖未生效`);

    let out;
    try {
      out = await mlBridgeService.predictEphemeral({ task_id: input.taskId, context_json: modCtx });
    } catch (e) {
      warnings.push(`ML 推演失败：${(e as Error).message}`);
      // H5 拒答仍携带 GX-6 输入覆盖证据。拒答本身必须保留，同时把“真实数据只覆盖
      // N/M 特征”披露给操作员；不能因 fail-closed 提前返回而把补证路径吞掉。
      const coverage = e && typeof e === 'object'
        ? (e as { inputCoverage?: { coverage?: number; covered?: number; total?: number } }).inputCoverage
        : null;
      if (coverage && typeof coverage.coverage === 'number' && coverage.coverage < 0.8) {
        warnings.push(`模型输入仅 ${coverage.covered}/${coverage.total} 个特征来自真实数据（覆盖率 ${Math.round(coverage.coverage * 100)}%），其余按训练中位数填充；H5 已拒答，请补齐关键参数后重试`);
      }
      return this.coefficientFallback(input, baseEcon, baseValues, warnings);
    }

    if (this.latestSeq.get(input.taskId) !== seq) return this.staleResult(input);

    const predictionRoot = this.parseObject(out.prediction_json);
    if (predictionRoot && predictionRoot.source === 'formula') {
      warnings.push('工艺模型尚未训练，预测结果为公式回退');
    }
    // GX-6：输入完整率过低（大量特征被中位数填充）时显式提示——预测与其经济差量建立在
    //   部分真实数据 + 填充值之上，可靠性下降，不得当作全量数据的分析结论。
    const _cov = predictionRoot && (predictionRoot as { input_coverage?: { coverage?: number; covered?: number; total?: number } }).input_coverage;
    if (_cov && typeof _cov.coverage === 'number' && _cov.coverage < 0.8) {
      warnings.push(`模型输入仅 ${_cov.covered}/${_cov.total} 个特征来自真实数据（覆盖率 ${Math.round(_cov.coverage * 100)}%），其余按训练中位数填充，预测及经济差量可靠性下降，请补齐关键参数后重试`);
    }
    const predicted = this.normalizePredictions(predictionRoot || out.prediction_json);
    const virtualValues: Record<string, number> = { ...input.overrides, ...predicted };
    const ruleCheck = this.checkRules(input.taskId, virtualValues);
    const newEcon = economicCalcService.calcWithOverrides(input.taskId, virtualValues, input.bookId);
    const deltaYield = this.computeDeltaYield(predicted, baseValues);
    const oodFlag = out.ood_status !== 'in_dist';
    if (oodFlag) warnings.push('已超出模型训练域，推演仅供参考');

    return {
      predicted,
      baseEcon,
      newEcon,
      deltaProfit: this.roundMoney(newEcon.gross_margin - baseEcon.gross_margin),
      deltaEnergyCost: this.roundMoney(newEcon.energy_cost - baseEcon.energy_cost),
      deltaYield,
      oodFlag,
      confidence: typeof out.confidence_score === 'number' && isFinite(out.confidence_score) ? out.confidence_score : null,
      warnings: this.dedupe([...warnings, ...newEcon.warnings]),
      ruleCheck,
      // GX-14：实时推演也透出经济正式性（依赖 GX-3：calcWithOverrides 已按覆盖缺口重算 status），
      //   前端据此对草稿口径的利润变化加角标，不再与正式口径视觉等价。
      formal_status: newEcon.status,
    };
  }

  private coefficientFallback(
    input: NormalizedInput,
    baseEcon: EconCalcResult,
    baseValues: Record<string, number>,
    warnings: string[],
  ): WhatIfResult {
    const deltaProfit = this.estimateCoefficientDelta(input.overrides, baseValues, warnings);
    const newEcon: EconCalcResult = {
      ...baseEcon,
      raw_lines: baseEcon.raw_lines.map((x) => ({ ...x })),
      energy_lines: baseEcon.energy_lines.map((x) => ({ ...x })),
      product_lines: baseEcon.product_lines.map((x) => ({ ...x })),
      gross_margin: this.roundMoney(baseEcon.gross_margin + deltaProfit),
      warnings: this.dedupe([...baseEcon.warnings, ...warnings]),
    };
    return {
      predicted: {},
      baseEcon,
      newEcon,
      deltaProfit,
      // GX-7：系数回退无工艺模型，无法推演能耗变化——改 null（"未知"），不再谎报 0。
      deltaEnergyCost: null,
      deltaYield: {},
      degraded: true,
      oodFlag: false,
      oodState: 'unknown',
      confidence: null,
      warnings: this.dedupe(warnings),
      ruleCheck: this.checkRules(input.taskId, input.overrides),
      formal_status: newEcon.status,
    };
  }

  private staleResult(input: NormalizedInput): WhatIfResult {
    const baseEcon = economicCalcService.calcForTask(input.taskId, input.bookId);
    const msg = '请求已被更新推演覆盖，当前结果已丢弃';
    return {
      predicted: {},
      baseEcon,
      newEcon: baseEcon,
      deltaProfit: 0,
      deltaEnergyCost: 0,
      deltaYield: {},
      oodFlag: false,
      confidence: null,
      warnings: [msg],
      ruleCheck: { passed: false, determinate: false, violations: [], summary: msg },
      stale: true,
    };
  }

  private normalizeInput(input: WhatIfInput): NormalizedInput {
    const taskId = parseInt(String(input && input.taskId), 10);
    if (!isFinite(taskId)) throw new Error('taskId 不合法');
    const overrides: Record<string, number> = {};
    const rawOverrides = input && input.overrides && typeof input.overrides === 'object' ? input.overrides : {};
    for (const [fieldCode, rawValue] of Object.entries(rawOverrides)) {
      const fc = String(fieldCode || '').trim();
      const value = parseFloat(String(rawValue));
      if (fc && isFinite(value)) overrides[fc] = value;
    }
    const bookId = input.bookId === undefined || input.bookId === null
      ? undefined
      : parseInt(String(input.bookId), 10);
    if (bookId !== undefined && !isFinite(bookId)) throw new Error('bookId 不合法');
    const sourceManifestId = input.sourceManifestId === undefined || input.sourceManifestId === null
      ? undefined : parseInt(String(input.sourceManifestId), 10);
    if (sourceManifestId !== undefined && (!isFinite(sourceManifestId) || sourceManifestId <= 0)) throw new Error('sourceManifestId 不合法');
    return { taskId, overrides, bookId, sourceManifestId };
  }

  /**
   * E3：What-if 不自行求值；把调参覆盖值及预测值作为第一道拦截的预测载荷复用。
   * rule-engine-service 会补齐任务当前值，并消费表达式规则及其 loud 跳过警示。
   */
  private checkRules(taskId: number, values: Record<string, number>): RuleCheckResult {
    return ruleEngineService.checkMLOutput(taskId, {
      predictions: Object.entries(values).map(([field_code, predicted_value]) => ({ field_code, predicted_value })),
    });
  }

  private normalizePredictions(raw: unknown): Record<string, number> {
    const root = typeof raw === 'string' ? this.parseObject(raw) : raw;
    const out: Record<string, number> = {};
    if (!root || typeof root !== 'object') return out;
    const record = root as Record<string, unknown>;
    const source = record.predictions !== undefined ? record.predictions : record;

    if (Array.isArray(source)) {
      for (const item of source) {
        if (!item || typeof item !== 'object') continue;
        const row = item as Record<string, unknown>;
        const fc = this.firstString(row.field_code, row.fieldCode, row.param_code, row.target, row.code, row.field);
        const value = this.firstNumber(row.predicted_value, row.value, row.pred, row.mean, row.y);
        if (fc && value !== null) out[fc] = this.round4(value);
      }
      return out;
    }

    if (source && typeof source === 'object') {
      for (const [fieldCode, valueRaw] of Object.entries(source as Record<string, unknown>)) {
        if (['source', 'model_version', 'warnings'].includes(fieldCode)) continue;
        if (typeof valueRaw === 'number' && isFinite(valueRaw)) {
          out[fieldCode] = this.round4(valueRaw);
        } else if (valueRaw && typeof valueRaw === 'object') {
          const row = valueRaw as Record<string, unknown>;
          const value = this.firstNumber(row.predicted_value, row.value, row.pred, row.mean, row.y);
          if (value !== null) out[fieldCode] = this.round4(value);
        }
      }
    }
    return out;
  }

  private estimateCoefficientDelta(
    overrides: Record<string, number>,
    baseValues: Record<string, number>,
    warnings: string[],
  ): number {
    const db = getDatabase();
    const coeffStmt = db.prepare('SELECT value FROM field_economics WHERE field_code = ?');
    let total = 0;
    for (const [fieldCode, nextValueRaw] of Object.entries(overrides)) {
      const nextValue = parseFloat(String(nextValueRaw));
      if (!isFinite(nextValue)) continue;
      const current = this.firstNumber(baseValues[fieldCode]);
      const coeff = coeffStmt.get(fieldCode) as CoeffRow | undefined;
      if (current === null) {
        warnings.push(`字段 ${fieldCode} 缺少当前任务值，无法估算经济差量`);
        continue;
      }
      if (!coeff || !isFinite(coeff.value)) {
        warnings.push(`字段 ${fieldCode} 未配置经济系数，已跳过差量估算`);
        continue;
      }
      total += (nextValue - current) * coeff.value;
    }
    return this.roundMoney(total);
  }

  private computeDeltaYield(predicted: Record<string, number>, baseValues: Record<string, number>): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [fieldCode, value] of Object.entries(predicted)) {
      const base = this.firstNumber(baseValues[fieldCode]);
      if (base !== null) out[fieldCode] = this.round4(value - base);
    }
    return out;
  }

  private firstNumber(...values: unknown[]): number | null {
    for (const value of values) {
      if (value === undefined || value === null || value === '') continue;
      const n = parseFloat(String(value));
      if (isFinite(n)) return n;
    }
    return null;
  }

  private firstString(...values: unknown[]): string | null {
    for (const value of values) {
      if (typeof value !== 'string') continue;
      const trimmed = value.trim();
      if (trimmed) return trimmed;
    }
    return null;
  }

  private parseObject(raw: string): Record<string, unknown> | null {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
    } catch {
      return null;
    }
  }

  private isFiniteNumber(value: unknown): value is number {
    const n = parseFloat(String(value));
    return isFinite(n);
  }

  private isDerivedField(fieldCode: string): boolean {
    const suffixes = ['__rate', '__accel', '__dev', '__std', '__cyc_max', '__cyc_min', '__cyc_mean', '__cyc_rise_rate', '__cyc_integral'];
    return suffixes.some((suffix) => fieldCode.endsWith(suffix));
  }

  private roundMoney(value: number): number {
    return Math.round(value * 100) / 100;
  }

  private round4(value: number): number {
    return Math.round(value * 10000) / 10000;
  }

  private dedupe(items: string[]): string[] {
    return Array.from(new Set(items.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim())));
  }
}

export const whatIfService = new WhatIfService();
