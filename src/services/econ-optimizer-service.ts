/**
 * V4.0 A6/A7 经济目标自动寻优编排（差分进化 + Pareto 多目标）
 *
 * 职责：从 field_economics 组装经济系数 → 构造 /reverse_infer 的 economic 目标 payload
 *       → 复用 #24 异步三件套（reverseInferSubmit / Status / Cancel）。不新造优化器。
 *
 * ML 契约（§0-E.5，不可违反）：
 *   - payload 必带 process_code；econ_coeffs / feature_bounds 键 = 真实 field_code（小写蛇形，
 *     与训练列一致——见记忆「ML 特征命名必须匹配字段字典」）。
 *   - 前置：该工艺已训 XGBoost 模型，否则优雅降级提示"先训练模型"，不臆造解。
 *   - process_code 为空 → P1-01 安全门：不调 ML，不静默落默认工艺。
 *
 * 安全红线：econ_coeffs 来自 field_economics（C 级），仅发往 localhost ML 服务本地计算，
 *   不进任何外发/云端链路。寻优解必须经规则引擎/物理验证二次校验后才可提示"可执行"
 *   （由消费方决策链路负责，本服务只产出候选解）。
 */
import { getDatabase } from '../main/database';
import { mlBridgeService } from './ml-bridge-service';
import type Database from 'better-sqlite3';

export interface EconOptimizeOptions {
  /** 优化方向；profit 默认 maximize，energy/cost 强制 minimize */
  sense?: 'maximize' | 'minimize';
  targetMetric: 'profit' | 'energy' | 'cost';
  /** 可调参数上下限 {field_code: [min, max]} */
  constraints?: Record<string, [number, number]>;
  /** ≥2 = A7 Pareto 多方案模式（保守/均衡/激进三组权重） */
  numPareto?: number;
}

export interface EconPayloadResult {
  ok: boolean;
  payload?: Record<string, unknown>;
  error?: string;
}

export class EconOptimizerService {
  constructor(private readonly database?: Database.Database) {}

  private db(): Database.Database { return this.database ?? getDatabase(); }

  /**
   * 组装经济寻优 payload（不发请求，供 submit 与测试复用）。
   * 系数选取口径：
   *   profit → 全部 field_economics 系数（正=收益/负=成本），最大化 Σ coeff×value；
   *   energy → 仅绑定到能耗条目（econ_field_links→econ_items.item_type='energy'）的字段，
   *            取 |系数| 作单位能耗成本，最小化；
   *   cost   → 仅成本类系数（field_economics.value < 0），取 |系数|，最小化。
   */
  buildEconomicPayload(processCode: string, opts: EconOptimizeOptions): EconPayloadResult {
    if (!processCode || !processCode.trim()) {
      return { ok: false, error: '未指定工艺，经济寻优已阻断（不调用 ML、不落默认工艺）' };
    }
    const db = this.db();

    let rows: Array<{ field_code: string; value: number }>;
    const fieldDictionaryColumns = new Set(
      (db.prepare("SELECT name FROM pragma_table_info('field_dictionary')").all() as Array<{ name: string }>).map(row => row.name),
    );
    // W-8/O3：field_economics 没有 process_code，必须通过字段字典的工艺作用域过滤。
    // 存量/测试库若尚无 process_code 列，保留兼容读取；正式库一旦存在作用域列，
    // 不允许把另一个工艺的系数带入当前 payload。
    const scopedEconomics = fieldDictionaryColumns.has('process_code');
    const scopedJoin = scopedEconomics
      ? ' LEFT JOIN field_dictionary fd_scope ON fd_scope.field_code = fe.field_code '
      : '';
    const scopedWhere = scopedEconomics
      ? ' AND (fd_scope.field_code IS NULL OR fd_scope.process_code = ? OR fd_scope.process_code IS NULL) '
      : '';
    const scopedArgs = scopedEconomics ? [processCode.trim()] : [];
    if (opts.targetMetric === 'energy') {
      rows = db.prepare(`
        SELECT DISTINCT fe.field_code, fe.value FROM field_economics fe${scopedJoin}
          JOIN econ_field_links l ON l.field_code = fe.field_code
          JOIN econ_items i ON i.item_code = l.item_code AND i.item_type = 'energy'
        WHERE 1=1${scopedWhere}
      `).all(...scopedArgs) as Array<{ field_code: string; value: number }>;
    } else if (opts.targetMetric === 'cost') {
      rows = db.prepare(`SELECT DISTINCT fe.field_code, fe.value FROM field_economics fe${scopedJoin}
        WHERE fe.value < 0${scopedWhere}`).all(...scopedArgs) as Array<{ field_code: string; value: number }>;
    } else {
      rows = db.prepare(`SELECT DISTINCT fe.field_code, fe.value FROM field_economics fe${scopedJoin}
        WHERE 1=1${scopedWhere}`).all(...scopedArgs) as Array<{ field_code: string; value: number }>;
    }

    const econCoeffs: Record<string, number> = {};
    for (const r of rows) {
      const v = parseFloat(String(r.value));
      if (!isFinite(v) || v === 0) continue;
      econCoeffs[r.field_code] = opts.targetMetric === 'profit' ? v : Math.abs(v);
    }
    if (Object.keys(econCoeffs).length === 0) {
      const hint = opts.targetMetric === 'energy'
        ? '请先在工艺组态中心标注能耗字段经济系数，并在价格账套中把该字段绑定到能耗条目'
        : '请先在工艺组态中心为相关字段标注经济系数（field_economics）';
      return { ok: false, error: `未找到可用的经济系数（${opts.targetMetric}），${hint}` };
    }

    const sense: 'maximize' | 'minimize' =
      opts.targetMetric === 'profit' ? (opts.sense || 'maximize') : 'minimize';

    const payload: Record<string, unknown> = {
      process_code: processCode.trim(),
      objective_kind: 'economic',
      econ_sense: sense,
      econ_coeffs: econCoeffs,
      target_values: {},              // economic 模式无目标值，占位保持契约形状
    };
    if (opts.constraints && Object.keys(opts.constraints).length > 0) {
      payload.constraints = opts.constraints;   // submit 侧映射为 feature_bounds
    }
    const np = parseInt(String(opts.numPareto ?? 1), 10);
    if (isFinite(np) && np >= 2) payload.num_pareto_solutions = np;
    return { ok: true, payload };
  }

  /**
   * 提交经济寻优（异步）：返回 job_id，进度/结果复用现有 ml:reverseInferStatus|Cancel 轮询。
   */
  async optimizeEconomic(processCode: string, opts: EconOptimizeOptions): Promise<{ ok: boolean; job_id?: string; error?: string }> {
    const built = this.buildEconomicPayload(processCode, opts);
    if (!built.ok || !built.payload) return { ok: false, error: built.error };

    // 前置门：该工艺已训模型（reverseInfer 仅支持 XGBoost，未训/非 xgb 由 ML 端二次拦截）
    try {
      const st = await mlBridgeService.getTrainStatus(processCode.trim());
      if (!st || !st.model_loaded) {
        return { ok: false, error: '该工艺尚未训练模型，无法经济寻优。请先在 ML 监控页训练 XGBoost 模型' };
      }
    } catch (e) {
      return { ok: false, error: `ML 服务不可用：${(e as Error).message}` };
    }

    try {
      const sub = await mlBridgeService.reverseInferSubmit(built.payload);
      if (!sub || !sub.ok) return { ok: false, error: (sub && sub.error) || '提交经济寻优失败' };
      return { ok: true, job_id: sub.job_id };
    } catch (e) {
      return { ok: false, error: `提交经济寻优失败：${(e as Error).message}` };
    }
  }
}

export const econOptimizerService = new EconOptimizerService();
