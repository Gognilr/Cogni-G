/**
 * What-if 经济层（V6.5 E1 / T1-3 两层拆分的**经济层**，随运行时总开关下线）
 *
 * 方案：`docs/经济模块暂时下线方案.md` §5 T1-3。
 *
 * ── 分层边界 ────────────────────────────────────────────────────────────────
 *   下层 `whatif-predict-service`（核心，留线上）：字段覆盖 → ML 预测 → 预测差
 *   本层（经济）：预测差 → 毛利差 deltaProfit / 能耗成本差 / 经济正式性
 *
 * 本文件保留 What-if 的对外形态与并发去重编排；一切工艺与 ML 侧的逻辑都已下沉到
 * 预测层，**这里只做经济折算**。经济下线后 `econ:whatif` 系 IPC 整体不注册，本层
 * 随之不可达；预测层不受影响，仍在 `tsc` 编译范围内并被 `ml.ts` 复用。
 *
 * 红线：覆盖仍打在嵌套 layer3 metrics[].actual_value——`applyNestedOverrides` 的
 * 唯一实现已随预测层迁移，这里只做兼容再导出，不得另写一份。
 */
import { getDatabase } from '../main/database';
import { economicCalcService, EconCalcResult } from './economic-calc-service';
import { runManifestService } from './run-manifest-service';
import { RuleCheckResult } from '../shared/types';
import {
  whatIfPredictService,
  WhatIfField,
  WhatIfPrediction,
} from './whatif-predict-service';

/** 兼容再导出：`ml.ts` 与既有测试从预测层取用，历史引用点仍可从这里拿到。 */
export { applyNestedOverrides } from './whatif-predict-service';
export type { WhatIfField } from './whatif-predict-service';

export interface WhatIfInput {
  taskId: number;
  overrides: Record<string, number>;
  bookId?: number;
  /** R2：仅由派生重放写入；历史 manifest 本身永不覆盖。 */
  sourceManifestId?: number;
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

interface CoeffRow {
  value: number;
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

  /** 可调字段口径属工艺侧，整段在预测层，这里只转发以保持既有调用形态。 */
  listAdjustableFields(taskIdRaw: number): WhatIfField[] {
    return whatIfPredictService.listAdjustableFields(taskIdRaw);
  }

  private async runNow(input: NormalizedInput, seq: number): Promise<WhatIfResult> {
    const baseEcon = economicCalcService.calcForTask(input.taskId, input.bookId);
    const prediction = await whatIfPredictService.predict({
      taskId: input.taskId,
      overrides: input.overrides,
      isStale: () => this.latestSeq.get(input.taskId) !== seq,
    });
    if (prediction.stale) return this.staleResult(input);
    if (prediction.degraded) return this.coefficientFallback(input, baseEcon, prediction);

    const virtualValues: Record<string, number> = { ...input.overrides, ...prediction.predicted };
    const newEcon = economicCalcService.calcWithOverrides(input.taskId, virtualValues, input.bookId);

    return {
      predicted: prediction.predicted,
      baseEcon,
      newEcon,
      deltaProfit: this.roundMoney(newEcon.gross_margin - baseEcon.gross_margin),
      deltaEnergyCost: this.roundMoney(newEcon.energy_cost - baseEcon.energy_cost),
      deltaYield: prediction.deltaYield,
      oodFlag: prediction.oodFlag,
      confidence: prediction.confidence,
      warnings: this.dedupe([...prediction.warnings, ...newEcon.warnings]),
      ruleCheck: prediction.ruleCheck,
      // GX-14：实时推演也透出经济正式性（依赖 GX-3：calcWithOverrides 已按覆盖缺口重算 status），
      //   前端据此对草稿口径的利润变化加角标，不再与正式口径视觉等价。
      formal_status: newEcon.status,
    };
  }

  /** 预测缺席（无工艺模型 / ML 失败）时，只能按 field_economics 系数做经济差量估算。 */
  private coefficientFallback(
    input: NormalizedInput,
    baseEcon: EconCalcResult,
    prediction: WhatIfPrediction,
  ): WhatIfResult {
    const warnings = [...prediction.warnings, '经济差量为系数估算'];
    const deltaProfit = this.estimateCoefficientDelta(input.overrides, prediction.baseValues, warnings);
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
      ruleCheck: prediction.ruleCheck,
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

  private firstNumber(...values: unknown[]): number | null {
    for (const value of values) {
      if (value === undefined || value === null || value === '') continue;
      const n = parseFloat(String(value));
      if (isFinite(n)) return n;
    }
    return null;
  }

  private roundMoney(value: number): number {
    return Math.round(value * 100) / 100;
  }

  private dedupe(items: string[]): string[] {
    return Array.from(new Set(items.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim())));
  }
}

export const whatIfService = new WhatIfService();
