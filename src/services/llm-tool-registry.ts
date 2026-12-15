/**
 * G7：LLM 本地工具调用回路——只读工具白名单 + 执行器。
 *
 * 安全模型（与脱敏坐标系一致，全程不向云端泄漏真实空间数值）：
 *  - 工具全部**只读**，绝不写库、绝不触发外发；入参显式类型/范围校验（等价 schema 校验）。
 *  - 标准（非图谱）路径下，字段编码本就是真实编码（既有基线行为，未额外暴露）；
 *    工具结果中**与字段绑定的真实空间数值**必须经 `desensitizationPipeline.desensitizeFieldValue`
 *    脱敏到与该字段外发值同一坐标系后才回灌大模型；无干净映射的字段**整项剔除**（保守不泄漏）。
 *  - 本地模式（isLocalProvider=true）数据不出机器，工具返回真实值（全保真）。
 *  - 三类安全原型：
 *      unit_convert       —— 纯函数，输入为大模型自带数值，不引入任何新真实数据；
 *      mass_balance_check —— 仅返回无量纲残差比（|Σ入−Σ出|/Σ入）+ 字段编码/方向，不返回 f_in/f_out 绝对流量；
 *      hist_stats         —— 历史分位数经字段变换通道脱敏（云端）/原值（本地）。
 *  - 出境前还有 H1 金丝雀（与本模块独立）兜底扫描每一轮工具结果块。
 *
 * 扩展位（v1 未实现，框架已就绪）：prop_lookup(G6) / gain_lookup(G3) / similar_episodes(G8)——
 *   这三者各有真实空间数值/时间戳泄漏面（需物性/增益/时间戳脱敏），留待 v1.1 接入。
 */

import { getDatabase } from '../main/database';
import { projectOutboundIdentityPayload, restoreOutboundIdentityPayload } from './outbound/outbound-identity-projection';

export interface ToolContext {
  taskId: number;
  /** true=本地 provider（数据不出机器，返回真实值）；false=云端（结果须脱敏） */
  isLocalProvider: boolean;
  allowedEvidenceFieldCodes?: readonly string[];
}

export interface ToolResult {
  ok: boolean;
  /** 可 JSON 序列化的结果对象（已脱敏，可安全回灌大模型） */
  result?: Record<string, unknown>;
  error?: string;
}

/** 工具规格（用于构造给大模型的工具说明指令） */
export interface ToolSpec {
  name: string;
  description: string;
  /** 参数说明（人类可读，写进 prompt 指令） */
  args: string;
}

/** 白名单工具规格（顺序即 prompt 中展示顺序） */
export const TOOL_SPECS: ToolSpec[] = [
  {
    name: 'unit_convert',
    description: '单位换算（温度/压力/流量等常见量纲）。输入为你已掌握的数值。',
    args: '{"value": number, "from": "源单位", "to": "目标单位"}（如 from="MPa", to="kPa"）',
  },
  {
    name: 'mass_balance_check',
    description: '对当前任务的工艺拓扑做物料衡算，返回各中间节点的无量纲残差比（不返回绝对流量）。无需参数。',
    args: '{}（可选 {"node_code": "节点编码"} 只看某节点）',
  },
  {
    name: 'hist_stats',
    description: '查询某测点字段的历史分位数（p10/p50/p90 等）与样本量，用于判断当前值在历史分布中的相对位置。',
    args: '{"field": "字段编码"}',
  },
];

/** 单位归一：小写、去空白、℃→c、℉→f、去度符 `°`、`²`→`2`、`³`→`3`（如 'MPa'→'mpa'、'°C'/'℃'→'c'、'm³'→'m3'、'cm²'→'cm2'）。 */
function normUnit(u: string): string {
  return u.trim().toLowerCase().replace(/℃/g, 'c').replace(/℉/g, 'f').replace(/°/g, '').replace(/²/g, '2').replace(/³/g, '3');
}

/**
 * unit_convert：单位换算（同族内线性换算；跨族返回错误）。
 * 阶段三：换算因子从平台表 `unit_conversions`（单一事实来源）读取，每行存 from_unit→base 的
 * 线性式 base = value*factor + offset；本函数取 from/to 两行，先折到 base 再反折到 to。
 */
function convertUnit(value: number, from: string, to: string): { value: number; unit: string } | { error: string } {
  const f = normUnit(from);
  const t = normUnit(to);
  if (f === t) return { value, unit: to };

  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const db = getDatabase();
  // 方案B：不再限 pack_id='builtin'——行业包自带的换算单位（pack_id=包）也参与换算；
  // 同 from_unit 跨来源时优先 builtin（ORDER BY），避免包覆盖内置歧义。
  const lookup = db.prepare(
    `SELECT factor, offset, dimension FROM unit_conversions WHERE from_unit = ? ORDER BY (pack_id='builtin') DESC LIMIT 1`
  );
  const rf = lookup.get(f) as { factor: number; offset: number; dimension: string } | undefined;
  const rt = lookup.get(t) as { factor: number; offset: number; dimension: string } | undefined;
  if (!rf || !rt) return { error: `不支持的单位换算：${from} → ${to}` };
  if (rf.dimension !== rt.dimension) return { error: `跨量纲不可换算：${from}(${rf.dimension}) → ${to}(${rt.dimension})` };

  // from → base → to：base = value*factor_f + offset_f；to = (base − offset_t) / factor_t
  const base = value * rf.factor + rf.offset;
  const out = (base - rt.offset) / rt.factor;
  return { value: round6(out), unit: to };
}

function round6(x: number): number {
  return Math.round(x * 1e6) / 1e6;
}

/**
 * 执行单个工具。失败（未知工具/入参非法/后端异常）返回 {ok:false,error}，
 * 由调用方把 error 回传给大模型自行处理（降级哲学，不阻断主管线）。
 */
export function executeTool(name: string, rawArgs: unknown, ctx: ToolContext): ToolResult {
  const args = (rawArgs && typeof rawArgs === 'object') ? rawArgs as Record<string, unknown> : {};
  try {
    switch (name) {
      case 'unit_convert': {
        const value = Number(args.value);
        const from = typeof args.from === 'string' ? args.from : '';
        const to = typeof args.to === 'string' ? args.to : '';
        if (!isFinite(value) || !from || !to) {
          return { ok: false, error: 'unit_convert 入参非法：需 {value:number, from:string, to:string}' };
        }
        const r = convertUnit(value, from, to);
        if ('error' in r) return { ok: false, error: r.error };
        return { ok: true, result: { value: r.value, unit: r.unit } };
      }

      case 'mass_balance_check': {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { graphRagService } = require('./graph-rag-service') as typeof import('./graph-rag-service');
        const bal = graphRagService.validateTaskBalance(ctx.taskId, { writeFlags: false });
        const requestedNode = typeof args.node_code === 'string' ? args.node_code : null;
        const nodeFilter = requestedNode && !ctx.isLocalProvider ? restoreOutboundIdentityPayload(ctx.taskId, requestedNode) : requestedNode;
        // 只暴露无量纲残差 + 字段编码/方向，绝不返回 f_in/f_out 绝对流量
        const violations = bal.violations
          .filter(v => !nodeFilter || v.node_id === nodeFilter || v.display_name === nodeFilter)
          .map(v => ({
            node: v.display_name,
            residual_ratio: round6(v.residual),
            fields: (v.fields || []).map((bf: { field_code: string; direction: string }) => ({
              field: bf.field_code, direction: bf.direction,
            })),
          }));
        const result = {
            tolerance: round6(bal.tol),
            checked_nodes: bal.checked_nodes,
            imbalanced: violations,
            cyclic_skipped: bal.skipped_cyclic.map(s => s.display_name),
            note: violations.length === 0
              ? '所有可衡算节点均在容差内（或无可衡算节点）'
              : '残差比为无量纲（|Σ入−Σ出|/Σ入），未返回绝对流量',
        };
        return { ok: true, result: ctx.isLocalProvider ? result : projectOutboundIdentityPayload(ctx.taskId, result) };
      }

      case 'hist_stats': {
        const requestedField = typeof args.field === 'string' ? args.field.trim() : '';
        if (!requestedField) return { ok: false, error: 'hist_stats 入参非法：需 {field:string}' };
        let field = requestedField;
        if (!ctx.isLocalProvider) {
          if (!/^F_[A-F0-9]{20}$/.test(requestedField) || !ctx.allowedEvidenceFieldCodes?.includes(requestedField)) {
            return { ok: false, error: '该字段不在本次出境证据白名单内' };
          }
          const mapping = getDatabase().prepare(`SELECT original_field_code FROM task_field_mappings
            WHERE task_id=? AND strategy_type='FIELD_ALIAS' AND desensitized_value=? ORDER BY id DESC LIMIT 1`)
            .get(ctx.taskId, requestedField) as { original_field_code: string } | undefined;
          if (!mapping) return { ok: false, error: '未找到本次出境字段代号的反查记录' };
          field = mapping.original_field_code;
        }
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { processRepository } = require('../repositories/process-repository') as typeof import('../repositories/process-repository');
        const p = processRepository.getFieldHistoricalPercentiles(field);
        if (!p) return { ok: false, error: `字段 ${requestedField} 历史样本不足（无法给出统计）` };

        if (ctx.isLocalProvider) {
          // 本地：数据不出机器，返回真实分位数
          return {
            ok: true,
            result: {
              field, n: p.n,
              p10: p.p10, p25: p.p25, p50: p.p50, p75: p.p75, p90: p.p90, recent_mean: p.recent_mean,
              space: 'real',
            },
          };
        }

        // 云端：分位数经字段变换通道脱敏到与该字段外发值同坐标系；无干净映射则整项剔除
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { desensitizationPipeline } = require('./desensitization-pipeline') as typeof import('./desensitization-pipeline');
        const ds = (x: number) => desensitizationPipeline.desensitizeFieldValue(ctx.taskId, field, x);
        const m10 = ds(p.p10), m50 = ds(p.p50), m90 = ds(p.p90), mMean = ds(p.recent_mean);
        if (!m10 || !m50 || !m90) {
          // 该字段无干净脱敏映射（P0屏蔽/扰动等）→ 拒绝外发其历史统计
          return { ok: false, error: `字段 ${requestedField} 的历史统计不可外发（该字段无干净脱敏映射，已按保密策略拒绝）` };
        }
        const m25 = ds(p.p25), m75 = ds(p.p75);
        return {
          ok: true,
          result: {
            field: requestedField, n: p.n,
            p10: round6(m10.value), p50: round6(m50.value), p90: round6(m90.value),
            ...(m25 ? { p25: round6(m25.value) } : {}),
            ...(m75 ? { p75: round6(m75.value) } : {}),
            ...(mMean ? { recent_mean: round6(mMean.value) } : {}),
            space: 'desensitized',
            note: '统计量已脱敏到与该字段外发值同一坐标系（与上下文一致，非真实物理量）',
          },
        };
      }

      default:
        return { ok: false, error: `未知工具：${name}（可用：${TOOL_SPECS.map(s => s.name).join(', ')}）` };
    }
  } catch (e) {
    return { ok: false, error: `工具 ${name} 执行异常：${(e as Error).message}` };
  }
}
