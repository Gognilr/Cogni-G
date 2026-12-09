/**
 * What-if 预测层（V6.5 E1 / T1-3 两层拆分的**核心层**）
 *
 * 方案：`docs/经济模块暂时下线方案.md` §5 T1-3。
 *
 * ── 分层边界 ────────────────────────────────────────────────────────────────
 *   本层（whatif-predict，核心，留线上）：字段覆盖 → ML 预测 → 预测差 deltaYield
 *   上层（whatif-service，经济，随开关下线）：预测差 → 毛利差 deltaProfit
 *
 * **本文件不得 import 任何经济模块**（economic-* / econ-* / carbon-* /
 * material-substitution 等），也不读 `field_economics` / `econ_*` 任何表。
 * E1 隐藏完整性门对此做静态断言：一旦有人把经济依赖加回来门立刻变红——
 * 这条边界就是「经济可摘」的全部含义。
 *
 * ── 不可回退的红线（V6.4 R1 已修过一次）────────────────────────────────────
 * 覆盖必须打在嵌套 `layer3_process_dynamic[].stages[].units[].metrics[].actual_value`，
 * **不得改回扁平数组**。`applyNestedOverrides` 是该行为的唯一实现，`ml.ts` 的三处
 * 反算/扫描覆盖同样复用它。
 */
import { getDatabase } from '../main/database';
import { recordLocalFeatureOverrides } from './ml-task-feature-context';
import { processRepository } from '../repositories/process-repository';
import { taskContextBuilder } from './task-context-builder';
import { mlBridgeService } from './ml-bridge-service';
import { ruleEngineService } from './rule-engine-service';
import { readTaskNumericValues } from './task-field-values';
import { RuleCheckResult } from '../shared/types';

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

export interface WhatIfPredictInput {
  taskId: number;
  overrides: Record<string, number>;
  /** 并发去重：ML 往返期间被更新请求顶掉时返回 stale，由上层决定如何呈现。 */
  isStale?: () => boolean;
}

/** 纯预测结果：没有任何货币量，也不含经济正式性。 */
export interface WhatIfPrediction {
  /** 覆盖后 ML 给出的预测值（field_code → value）。 */
  predicted: Record<string, number>;
  /** 任务当前实测值，供上层复用（读任务事实表，不读经济表）。 */
  baseValues: Record<string, number>;
  /** 预测差：predicted − baseValues，只对两侧都有值的字段给出。 */
  deltaYield: Record<string, number>;
  oodFlag: boolean;
  oodState?: 'in_dist' | 'out_of_dist' | 'unknown';
  confidence: number | null;
  warnings: string[];
  ruleCheck: RuleCheckResult;
  /** ML 不可用/无工艺模型：预测缺席，上层只能走降级路径。 */
  degraded: boolean;
  /** 本次结果已被更新请求顶掉，内容应当丢弃。 */
  stale?: boolean;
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
  taskId?: number,
): string[] {
  const hit = new Set<string>();
  const touched: Record<string, number> = Object.create(null);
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
            touched[fc] = value;
          }
        }
      }
    }
  }
  if (taskId !== undefined) recordLocalFeatureOverrides(modCtx, taskId, touched);
  return Object.keys(overrides).filter((fc) => !hit.has(fc));
}

export class WhatIfPredictService {
  /** 可调字段与取值区间。纯工艺口径：industrial_limits → 字典安全区 → 3σ → 局部窗。 */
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

  /** 任务当前实测值（不经经济服务，见 task-field-values 的假依赖切除说明）。 */
  readBaseValues(taskId: number): Record<string, number> {
    return readTaskNumericValues(taskId);
  }

  /**
   * 覆盖 → ML 预测 → 预测差。
   * 无工艺模型或 ML 失败时返回 degraded=true 且 predicted 为空，由上层决定降级
   * 呈现，**本层不编造预测值**。
   */
  async predict(input: WhatIfPredictInput): Promise<WhatIfPrediction> {
    const detail = processRepository.getTaskDetail(input.taskId);
    if (!detail) throw new Error(`任务 ${input.taskId} 不存在`);

    const baseValues = this.readBaseValues(input.taskId);
    const warnings: string[] = [];
    const processCode = (detail.task.process_code || '').trim();

    if (!processCode) {
      warnings.push('无工艺模型，无法进行 ML 推演');
      return this.degradedPrediction(input, baseValues, warnings);
    }

    const contextPkg = taskContextBuilder.build(detail) as unknown as Record<string, unknown>;
    const modCtx = JSON.parse(JSON.stringify(contextPkg)) as Record<string, unknown>;
    const unmatched = applyNestedOverrides(modCtx, input.overrides, input.taskId);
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
      return this.degradedPrediction(input, baseValues, warnings);
    }

    if (input.isStale && input.isStale()) {
      const msg = '请求已被更新推演覆盖，当前结果已丢弃';
      return {
        predicted: {}, baseValues, deltaYield: {}, oodFlag: false, confidence: null,
        warnings: [msg],
        ruleCheck: { passed: false, determinate: false, violations: [], summary: msg },
        degraded: false, stale: true,
      };
    }

    const predictionRoot = this.parseObject(out.prediction_json);
    if (predictionRoot && predictionRoot.source === 'formula') {
      warnings.push('工艺模型尚未训练，预测结果为公式回退');
    }
    // GX-6：输入完整率过低（大量特征被中位数填充）时显式提示——预测与其下游差量建立
    //   在部分真实数据 + 填充值之上，可靠性下降，不得当作全量数据的分析结论。
    const cov = predictionRoot && (predictionRoot as { input_coverage?: { coverage?: number; covered?: number; total?: number } }).input_coverage;
    if (cov && typeof cov.coverage === 'number' && cov.coverage < 0.8) {
      warnings.push(`模型输入仅 ${cov.covered}/${cov.total} 个特征来自真实数据（覆盖率 ${Math.round(cov.coverage * 100)}%），其余按训练中位数填充，预测及其下游差量可靠性下降，请补齐关键参数后重试`);
    }
    const predicted = this.normalizePredictions(predictionRoot || out.prediction_json);
    const virtualValues: Record<string, number> = { ...input.overrides, ...predicted };
    const ruleCheck = this.checkRules(input.taskId, virtualValues);
    const oodFlag = out.ood_status !== 'in_dist';
    if (oodFlag) warnings.push('已超出模型训练域，推演仅供参考');

    return {
      predicted,
      baseValues,
      deltaYield: this.computeDeltaYield(predicted, baseValues),
      oodFlag,
      confidence: typeof out.confidence_score === 'number' && isFinite(out.confidence_score) ? out.confidence_score : null,
      warnings,
      ruleCheck,
      degraded: false,
    };
  }

  /** 无预测可用时的诚实空结果：不编造预测值；OOD 标 unknown（A4：无模型分布依据）。 */
  private degradedPrediction(
    input: WhatIfPredictInput,
    baseValues: Record<string, number>,
    warnings: string[],
  ): WhatIfPrediction {
    return {
      predicted: {},
      baseValues,
      deltaYield: {},
      oodFlag: false,
      oodState: 'unknown',
      confidence: null,
      warnings,
      ruleCheck: this.checkRules(input.taskId, input.overrides),
      degraded: true,
    };
  }

  /**
   * E3：What-if 不自行求值；把调参覆盖值及预测值作为第一道拦截的预测载荷复用。
   * rule-engine-service 会补齐任务当前值，并消费表达式规则及其 loud 跳过警示。
   */
  checkRules(taskId: number, values: Record<string, number>): RuleCheckResult {
    return ruleEngineService.checkMLOutput(taskId, {
      predictions: Object.entries(values).map(([field_code, predicted_value]) => ({ field_code, predicted_value })),
    });
  }

  normalizePredictions(raw: unknown): Record<string, number> {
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

  computeDeltaYield(predicted: Record<string, number>, baseValues: Record<string, number>): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [fieldCode, value] of Object.entries(predicted)) {
      const base = this.firstNumber(baseValues[fieldCode]);
      if (base !== null) out[fieldCode] = this.round4(value - base);
    }
    return out;
  }

  firstNumber(...values: unknown[]): number | null {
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

  round4(value: number): number {
    return Math.round(value * 10000) / 10000;
  }
}

export const whatIfPredictService = new WhatIfPredictService();
