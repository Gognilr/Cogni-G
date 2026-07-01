import { mlBridgeService } from './ml-bridge-service';

/**
 * P2-2 ML 交叉验证（本地裁判）
 *
 * 目标：每条建议盖"复核章"——把建议动作施加到当前特征行后用本地 XGBoost **反事实复算**，
 * 与基线预测对照，判断该建议的真实效果方向是否朝目标规格收敛。
 *
 * 四级判级（spec §P2-2）：
 *   - corroborated  ✅ 本地佐证：施加动作后 ML 预测目标显著朝其规格（target_value）改善
 *   - magnitude_doubt ⚠ 幅度存疑：方向无碍但 ML 预测效果可忽略（< 显著阈值）——模型没看到声称的效果
 *   - contradicted  ❌ 本地数据不支持：ML 预测目标显著**偏离**规格（动作适得其反）
 *   - unverifiable  ◌ 无法佐证：修改行 OOD 越界 / 模型未训练该目标 / 无目标规格 / ML 离线
 *                    （**明确不给绿章——模型没见过的工况不背书**）
 *
 * 设计取舍（务实且稳健，已记入 CLAUDE.md）：
 *   spec 原文的"幅度带 |ml_delta − llm_delta| ≤ 0.5|llm_delta|"需要 LLM predicted_results 的
 *   真实空间增量，但该字段在响应里是**脱敏未还原**的（量纲/比率歧义大，强行解析极脆弱）。
 *   故采用"方向为主 + ML 显著性"判级：把"LLM 宣称的效果"稳健地落为**每条优化建议的普适隐含主张
 *   ——动作应使目标朝其规格 target_value 收敛**；ML 反事实复算给出真实空间的目标增量，据此核验。
 *   这忠实于 spec 意图（"LLM 宣称效果用本地复算对照"），且全程真实空间、无脱敏单位陷阱。
 */

export type Verdict = 'corroborated' | 'magnitude_doubt' | 'contradicted' | 'unverifiable';

export interface VerificationTargetDetail {
  target: string;
  ml_delta: number | null;
  goal_direction: 'up' | 'down' | 'flat';
  ml_direction: 'up' | 'down' | 'flat';
  ood_flag: boolean;
  verdict: Verdict;
}

export interface VerificationResult {
  verdict: Verdict;                  // 全局：取最差级
  detail: VerificationTargetDetail[];
  verification_score: number | null; // 供 P2-4 聚合：corroborated=1 / magnitude_doubt=0.5 / contradicted=0 / unverifiable=null
  note?: string;
}

const sign = (x: number): 'up' | 'down' | 'flat' => (x > 0 ? 'up' : x < 0 ? 'down' : 'flat');

/** verdict → 数值分（供 P2-4 加权聚合；unverifiable 不计入 → null） */
export function verdictToScore(v: Verdict): number | null {
  switch (v) {
    case 'corroborated': return 1.0;
    case 'magnitude_doubt': return 0.5;
    case 'contradicted': return 0.0;
    default: return null; // unverifiable
  }
}

/** 全局取最差级：contradicted > magnitude_doubt > unverifiable > corroborated（不给绿章给可疑） */
export function worstVerdict(verdicts: Verdict[]): Verdict {
  if (verdicts.length === 0) return 'unverifiable';
  const rank: Record<Verdict, number> = { contradicted: 3, magnitude_doubt: 2, unverifiable: 1, corroborated: 0 };
  return verdicts.reduce((worst, v) => (rank[v] > rank[worst] ? v : worst), 'corroborated' as Verdict);
}

/**
 * 纯判级函数（无副作用，单元可测——ML 离线也能验四级）。
 * @param mlDelta       施加动作后该目标的 ML 预测真实增量；null = 模型未预测该目标（未训练）
 * @param goalDir       目标朝规格的"改善方向" sign(target_value − current_value)；'flat' = 无规格/已达标 → 无法定义改善
 * @param targetBaseMag 目标量级（用于显著性阈值，取 |target_value| 或 |current|）
 * @param modifiedOod   修改行是否 OOD 越界
 */
export function judgeTargetVerdict(args: {
  mlDelta: number | null;
  goalDir: 'up' | 'down' | 'flat';
  targetBaseMag: number;
  modifiedOod: boolean;
}): Verdict {
  const { mlDelta, goalDir, targetBaseMag, modifiedOod } = args;
  if (mlDelta === null || !isFinite(mlDelta)) return 'unverifiable'; // 未训练该目标
  if (modifiedOod) return 'unverifiable';                            // 模型没见过的工况不背书
  if (goalDir === 'flat') return 'unverifiable';                     // 无规格/已达标，无法定义"改善"
  // 显著性阈值：目标量级的 1%（无可靠 σ 时的真实空间相对阈，记入文档）
  const sig = Math.max(Math.abs(targetBaseMag) * 0.01, 1e-9);
  if (Math.abs(mlDelta) < sig) return 'magnitude_doubt';            // ML 看不到有意义的效果
  const mlDir = sign(mlDelta);
  return mlDir === goalDir ? 'corroborated' : 'contradicted';
}

interface RecForVerify {
  action_target_code?: string | null;
  suggested_range_min?: number | null;
  suggested_range_max?: number | null;
}

export class RecommendationVerifier {
  /** 在 layer2/layer3 中把指定 field_code 的主值替换为 newVal（actual_value + current_value 同步），返回是否命中 */
  private applyActionToContext(ctx: Record<string, unknown>, fieldCode: string, newVal: number): boolean {
    let hit = false;
    const l2 = ctx.layer2_raw_material as Array<Record<string, unknown>> | undefined;
    if (Array.isArray(l2)) {
      for (const mat of l2) {
        const metrics = mat.metrics as Array<Record<string, unknown>> | undefined;
        if (!Array.isArray(metrics)) continue;
        for (const m of metrics) if (m.field_code === fieldCode) { m.value = newVal; hit = true; }
      }
    }
    const l3 = ctx.layer3_process_dynamic as Array<Record<string, unknown>> | undefined;
    if (Array.isArray(l3)) {
      for (const area of l3) {
        const stages = area.stages as Array<Record<string, unknown>> | undefined;
        if (!Array.isArray(stages)) continue;
        for (const stage of stages) {
          const units = stage.units as Array<Record<string, unknown>> | undefined;
          if (!Array.isArray(units)) continue;
          for (const unit of units) {
            const metrics = unit.metrics as Array<Record<string, unknown>> | undefined;
            if (!Array.isArray(metrics)) continue;
            for (const m of metrics) if (m.field_code === fieldCode) {
              m.actual_value = newVal; m.current_value = newVal; hit = true;
            }
          }
        }
      }
    }
    return hit;
  }

  /** 从 layer4/layer5 取目标的真实 current_value / target_value（用于 goalDir 与显著性量级） */
  private targetBaseline(ctx: Record<string, unknown>, targetCode: string): { current: number | null; target: number | null } {
    const num = (v: unknown): number | null => (typeof v === 'number' && isFinite(v) ? v : null);
    for (const key of ['layer4_intermediate', 'layer5_product_quality']) {
      const arr = ctx[key] as Array<Record<string, unknown>> | undefined;
      if (!Array.isArray(arr)) continue;
      for (const r of arr) {
        const code = (r.result_code ?? r.field_code) as string | undefined;
        if (code === targetCode) {
          return { current: num(r.current_value ?? r.actual_value), target: num(r.target_value) };
        }
      }
    }
    return { current: null, target: null };
  }

  private parsePredictions(predictionJson: string | null | undefined): Map<string, number> {
    const map = new Map<string, number>();
    try {
      const preds = (JSON.parse(predictionJson || '{}').predictions ?? []) as Array<{ field_code?: string; predicted_value?: number }>;
      for (const p of preds) if (p.field_code && typeof p.predicted_value === 'number' && isFinite(p.predicted_value)) map.set(p.field_code, p.predicted_value);
    } catch { /* ignore */ }
    return map;
  }

  /**
   * 对任务的全部建议做 ML 交叉验证。基线预测来自主管线已算的 baselinePrediction（避免重复 + 不落库）。
   * ML 离线 / 无基线 → 整体 unverifiable，**不抛错、不阻断主管线**（验证是增强不是闸门）。
   * 为控制 ML 调用次数，至多复算前 maxRecs 条建议。
   */
  async verifyRecommendations(
    taskId: number,
    recommendations: RecForVerify[],
    rawContext: Record<string, unknown>,
    baselinePrediction: { prediction_json?: string; ood_status?: string } | null,
    maxRecs = 8,
  ): Promise<VerificationResult> {
    const detail: VerificationTargetDetail[] = [];
    try {
      const predBase = this.parsePredictions(baselinePrediction?.prediction_json);
      if (predBase.size === 0) {
        return { verdict: 'unverifiable', detail, verification_score: null, note: 'ML 未提供基线预测（离线或未训练）' };
      }

      const recs = recommendations.filter(r => r.action_target_code).slice(0, maxRecs);
      for (const rec of recs) {
        const fc = rec.action_target_code as string;
        const lo = typeof rec.suggested_range_min === 'number' ? rec.suggested_range_min : null;
        const hi = typeof rec.suggested_range_max === 'number' ? rec.suggested_range_max : null;
        const newVal = lo !== null && hi !== null ? (lo + hi) / 2 : (lo ?? hi);
        if (newVal === null || !isFinite(newVal)) continue;

        const modCtx = JSON.parse(JSON.stringify(rawContext)) as Record<string, unknown>;
        if (!this.applyActionToContext(modCtx, fc, newVal)) continue; // 动作字段不在上下文 → 跳过该建议

        let modPred: { prediction_json?: string; ood_status?: string };
        try {
          modPred = await mlBridgeService.predictEphemeral({ task_id: taskId, context_json: modCtx });
        } catch {
          // ML 离线/异常：该建议所有目标 unverifiable，不阻断
          for (const [target] of predBase) {
            detail.push({ target, ml_delta: null, goal_direction: 'flat', ml_direction: 'flat', ood_flag: false, verdict: 'unverifiable' });
          }
          continue;
        }
        const modOod = modPred.ood_status === 'out_of_dist';
        const predMod = this.parsePredictions(modPred.prediction_json);

        for (const [target, base] of predBase) {
          const modVal = predMod.get(target);
          const mlDelta = typeof modVal === 'number' ? modVal - base : null;
          const { current, target: spec } = this.targetBaseline(rawContext, target);
          const goalDir: 'up' | 'down' | 'flat' = (spec !== null && current !== null)
            ? sign(spec - current) : 'flat';
          const baseMag = Math.abs(spec ?? current ?? base);
          const verdict = judgeTargetVerdict({ mlDelta, goalDir, targetBaseMag: baseMag, modifiedOod: modOod });
          detail.push({
            target, ml_delta: mlDelta === null ? null : Math.round(mlDelta * 10000) / 10000,
            goal_direction: goalDir, ml_direction: mlDelta === null ? 'flat' : sign(mlDelta),
            ood_flag: modOod, verdict,
          });
        }
      }

      if (detail.length === 0) {
        return { verdict: 'unverifiable', detail, verification_score: null, note: '无可复算的建议动作' };
      }
      const overall = worstVerdict(detail.map(d => d.verdict));
      return { verdict: overall, detail, verification_score: verdictToScore(overall) };
    } catch (e) {
      // 验证全程失败 → 退化为 unverifiable，绝不阻断主管线
      return { verdict: 'unverifiable', detail, verification_score: null, note: `验证异常: ${(e as Error).message}` };
    }
  }
}

export const recommendationVerifier = new RecommendationVerifier();
