/**
 * 数据工厂 · 流水线 stage ②–⑤（V6.0 DF1）
 *
 * ②CycleScheduler  工厂日历 → 生产周期实例流（含检修剔除、班次）
 * ③BatchComposer   采购批 → 掺混 → 进料批 → 产品批（血缘真值在此出生）
 * ④MechanismEngine 逐周期解稳态工况 → 守恒闭合 → 时序展开（一阶惯性+噪声）
 * ⑤DefectInjector  DF2 扩展点：本期 pass-through + 接口
 *
 * 全部纯数据接口（可 JSON 序列化）；随机源仅来自注入的 Rng（确定性铁律）。
 */

import { evaluateExprNumeric, ExprEvalSkip } from '../../services/expression-ast';
import type { Scenario, TopologyModel, DefectSpec, DefectTarget, DefectWindow, InjectedTruth } from './model';
import { makeRng, sampleNormal, weightedPick, type Rng } from './prng';

// ─── 时间工具（UTC 墙钟，跨机器确定性） ─────────────────────────────────────

/** 解析 epoch（'YYYY-MM-DDTHH:MM:SS' 或空格分隔）为 UTC 毫秒。禁本地时区，保证跨机一致。 */
export function parseEpochMs(epoch: string): number {
  const m = epoch.trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) throw new Error(`epoch 格式非法（需 YYYY-MM-DD HH:MM[:SS]）：${epoch}`);
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], m[6] ? +m[6] : 0);
}

function pad(n: number, w = 2): string { return String(n).padStart(w, '0'); }

/** 格式化 UTC 毫秒为 'YYYY-MM-DD HH:MM'（DCS/化验通用墙钟串）。 */
export function fmtMinute(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** 格式化 UTC 毫秒为 'YYYY-MM-DD'。 */
export function fmtDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

const MIN_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

// ─── stage ② 产物 ───────────────────────────────────────────────────────────

export interface ScheduledCycle {
  cycle_id: string;
  index: number;      // 全局周期序（从 1）
  seq_in_stream: number;
  startMs: number;
  endMs: number;
  shift: string;
  day_index: number;  // 相对 epoch 的生产日序（从 0）
}

// ─── stage ③ 产物 ───────────────────────────────────────────────────────────

export interface PurchaseLot {
  lot_id: string;
  supplier: string;
  material_name: string;
  arrivalMs: number;
  size_t: number;
  assay: Record<string, number>; // field_code → 真值
}

export interface BlendBatch {
  blend_id: string;
  dateMs: number;
  tank_node: string;
  component_lot_ids: string[];
  size_t: number;
  assay: Record<string, number>; // 混合后真值
}

export interface FeedBatch {
  feed_id: string;
  cycle_id: string;
  blend_id: string;
  mass_t: number;
}

// ─── stage ④ 产物 ───────────────────────────────────────────────────────────

export interface ProductStreamResult {
  name: string;
  is_product: boolean;
  batch_type: string | null;
  product_batch_id: string | null;
  mass_t: number;
  yield_fraction: number;
  qualities: Record<string, number>; // field_code → 真值
}

export interface CycleResult {
  cycle_id: string;
  regime_name: string;
  feed_id: string;
  blend_id: string;
  M_in: number;
  setpoints: Record<string, number>;   // field_code → 真值（工况设定）
  streams: ProductStreamResult[];
  closing_name: string;
  balance_residual: number;            // M_in - Σ mass_out（守恒层，应≈0）
}

export interface DcsPoint { ts: number; value: number; }
export interface DcsSeries { field_code: string; tag: string; points: DcsPoint[]; }

export interface PipelineResult {
  cycles: ScheduledCycle[];
  lots: PurchaseLot[];
  blends: BlendBatch[];
  feeds: FeedBatch[];
  results: CycleResult[];
  dcs: DcsSeries[];
  warnings: string[];
  /**
   * DF2 化验时滞抖动覆盖：product_batch_id → 完成时滞（ms）。
   * 缺省（undefined）时 emitter 退回场景常量时滞——保证对 defects:[] 旧场景零行为变化（字节一致）。
   */
  lab_lag_overrides?: Record<string, number>;
}

// ─── stage ② CycleScheduler ─────────────────────────────────────────────────

export function scheduleCycles(scenario: Scenario, epochMs: number): ScheduledCycle[] {
  const { calendar, span_days } = scenario;
  const cycleMs = calendar.cycle_hours * HOUR_MS;
  const shifts = calendar.shifts && calendar.shifts.length ? calendar.shifts : ['白班', '夜班'];
  const maint = calendar.maintenance_windows ?? [];
  const inMaint = (dayIdx: number): boolean => maint.some((w) => dayIdx >= w.start_day && dayIdx <= w.end_day);

  const spanMs = span_days * DAY_MS;
  const cycles: ScheduledCycle[] = [];
  let index = 0;
  let seq = 0;
  for (let start = 0; start + cycleMs <= spanMs + 1; start += cycleMs) {
    const startMs = epochMs + start;
    const dayIdx = Math.floor(start / DAY_MS);
    seq++;
    if (inMaint(dayIdx)) continue; // 检修窗不产周期（seq 仍推进以保留台账连续语义）
    index++;
    const shift = shifts[(index - 1) % shifts.length];
    cycles.push({
      cycle_id: `CYC-${pad(index, 4)}`,
      index,
      seq_in_stream: seq,
      startMs,
      endMs: startMs + cycleMs,
      shift,
      day_index: dayIdx,
    });
  }
  return cycles;
}

// ─── stage ③ BatchComposer ──────────────────────────────────────────────────

export function composeBatches(
  scenario: Scenario,
  cycles: ScheduledCycle[],
  epochMs: number,
  rng: Rng,
): { lots: PurchaseLot[]; blends: BlendBatch[]; feeds: FeedBatch[] } {
  const mat = scenario.materials;
  const lotRng = rng.derive('purchase-lots');
  const assayRng = rng.derive('lot-assay');
  const feedRng = rng.derive('feed-mass');

  // 采购批：按到货节奏覆盖整个 span（多备几批以供最后几个周期掺混）
  const spanDays = scenario.span_days;
  const lotCount = Math.max(mat.blend.lots_per_blend + 1, Math.ceil(spanDays / mat.arrival_every_days) + mat.blend.lots_per_blend);
  const lots: PurchaseLot[] = [];
  const assayCodes = Object.keys(mat.assay_fields).sort();
  for (let i = 0; i < lotCount; i++) {
    const arrivalMs = epochMs + i * mat.arrival_every_days * DAY_MS;
    const supplier = mat.suppliers[i % mat.suppliers.length];
    const assay: Record<string, number> = {};
    for (const code of assayCodes) {
      const d = mat.assay_fields[code];
      assay[code] = round6(sampleNormal(assayRng, d.mean, d.sd ?? 0, d.min, d.max));
    }
    lots.push({
      lot_id: `RM-${pad(i + 1, 4)}`,
      supplier,
      material_name: mat.material_name,
      arrivalMs,
      size_t: round6(sampleNormal(lotRng, mat.lot_size_t, mat.lot_size_t * 0.02)),
      assay,
    });
  }

  // 掺混批：滑动窗把连续 lots_per_blend 批等比混合；每个掺混批服务一段周期
  const perBlend = mat.blend.lots_per_blend;
  const blendCount = lots.length - perBlend + 1;
  const blends: BlendBatch[] = [];
  for (let b = 0; b < blendCount; b++) {
    const comp = lots.slice(b, b + perBlend);
    const assay: Record<string, number> = {};
    for (const code of assayCodes) {
      // 等比（等量）混合 ⇒ 组分真值算术平均
      assay[code] = round6(comp.reduce((s, l) => s + l.assay[code], 0) / comp.length);
    }
    blends.push({
      blend_id: `BL-${pad(b + 1, 4)}`,
      dateMs: comp[comp.length - 1].arrivalMs,
      tank_node: mat.blend.tank_node,
      component_lot_ids: comp.map((l) => l.lot_id),
      size_t: round6(comp.reduce((s, l) => s + l.size_t, 0)),
      assay,
    });
  }

  // 进料批：每周期一个进料批，绑定按周期序轮转的掺混批
  const feeds: FeedBatch[] = cycles.map((c, i) => ({
    feed_id: `FD-${pad(c.index, 4)}`,
    cycle_id: c.cycle_id,
    blend_id: blends[Math.min(i, blends.length - 1)].blend_id,
    mass_t: round6(sampleNormal(feedRng, mat.feed_mass_per_cycle_t.mean, mat.feed_mass_per_cycle_t.sd ?? 0, mat.feed_mass_per_cycle_t.min, mat.feed_mass_per_cycle_t.max)),
  }));

  return { lots, blends, feeds };
}

// ─── stage ④ MechanismEngine ────────────────────────────────────────────────

export function runMechanism(
  scenario: Scenario,
  topo: TopologyModel,
  cycles: ScheduledCycle[],
  blends: BlendBatch[],
  feeds: FeedBatch[],
): { results: CycleResult[]; dcs: DcsSeries[]; warnings: string[] } {
  const warnings: string[] = [];
  const rng = makeRng(scenario.seed).derive('mechanism');
  const regimeRng = rng.derive('regime-pick');
  const setpointRng = rng.derive('setpoints');
  const feedByCycle = new Map(feeds.map((f) => [f.cycle_id, f]));
  const blendById = new Map(blends.map((b) => [b.blend_id, b]));
  const regimeWeights = scenario.regimes.map((r) => r.weight);
  // 每工艺恰好一个转化节点即可闭合本 DF1 模型；多转化节点各自独立求解。
  const results: CycleResult[] = [];

  for (const cyc of cycles) {
    const feed = feedByCycle.get(cyc.cycle_id)!;
    const blend = blendById.get(feed.blend_id)!;
    const regime = scenario.regimes[weightedPick(regimeRng, regimeWeights)];

    // 工况上下文 = 设定点真值 + 进料化验真值
    const ctx: Record<string, number> = { ...blend.assay };
    const setpoints: Record<string, number> = {};
    const spCodes = Object.keys(regime.setpoints).sort();
    for (const code of spCodes) {
      const d = regime.setpoints[code];
      const v = round6(sampleNormal(setpointRng, d.mean, d.sd ?? 0, d.min, d.max));
      setpoints[code] = v;
      ctx[code] = v;
    }

    // 逐转化节点求解；DF1 场景一般单转化节点
    for (const tr of scenario.transforms) {
      const M_in = feed.mass_t;
      // 关联层：非闭合流股收率
      let sumNonClosing = 0;
      const fracByName: Record<string, number> = {};
      let closingCfg = tr.outputs.find((o) => o.closing);
      if (!closingCfg) {
        warnings.push(`transform ${tr.node_id} 缺少 closing 流股，末位流股自动置为闭合流`);
        closingCfg = tr.outputs[tr.outputs.length - 1];
      }
      for (const out of tr.outputs) {
        if (out === closingCfg) continue;
        let frac: number;
        try {
          frac = out.yield_expr ? evaluateExprNumeric(out.yield_expr, ctx) : 0;
        } catch (e) {
          if (e instanceof ExprEvalSkip) {
            warnings.push(`周期 ${cyc.cycle_id} 流股「${out.name}」收率式跳过：${e.reason}，按 0 处理`);
            frac = 0;
          } else throw e;
        }
        if (!Number.isFinite(frac) || frac < 0) frac = 0;
        fracByName[out.name] = frac;
        sumNonClosing += frac;
      }
      // 守恒层：闭合流股吸收残差
      let closingFrac = 1 - sumNonClosing;
      if (closingFrac < 0) {
        // 非闭合收率之和 >1：等比归一到 1，闭合流置 0（loud warning）
        warnings.push(`周期 ${cyc.cycle_id} 转化节点 ${tr.node_id} 非闭合收率之和 ${sumNonClosing.toFixed(4)} > 1，已归一`);
        for (const k of Object.keys(fracByName)) fracByName[k] = fracByName[k] / sumNonClosing;
        closingFrac = 0;
      }
      fracByName[closingCfg.name] = closingFrac;

      // 守恒闭合（数值精确版）：非闭合流股质量按收率四舍五入，闭合流股吸收精确残差，
      // 使 Σmass ≡ M_in（浮点意义下残差 < 1e-9，噪声前）。
      const massByName: Record<string, number> = {};
      let nonClosingMassSum = 0;
      for (const out of tr.outputs) {
        if (out === closingCfg) continue;
        const m = round6(M_in * fracByName[out.name]);
        massByName[out.name] = m;
        nonClosingMassSum += m;
      }
      massByName[closingCfg.name] = M_in - nonClosingMassSum; // 精确闭合

      // 质量层：关联式求真值
      const streams: ProductStreamResult[] = [];
      let productSeq = 0;
      let massSum = 0;
      for (const out of tr.outputs) {
        const frac = fracByName[out.name];
        const mass = massByName[out.name];
        massSum += mass;
        const qualities: Record<string, number> = {};
        if (out.is_product && tr.qualities) {
          // 该产品流关联的质量字段：DF1 简化——所有 qualities 归到首个 is_product 流
          if (out === tr.outputs.find((o) => o.is_product)) {
            for (const q of tr.qualities) {
              try {
                qualities[q.field_code] = round6(evaluateExprNumeric(q.expr, ctx));
              } catch (e) {
                if (e instanceof ExprEvalSkip) {
                  warnings.push(`周期 ${cyc.cycle_id} 质量字段「${q.field_code}」求值跳过：${e.reason}`);
                } else throw e;
              }
            }
          }
        }
        let productBatchId: string | null = null;
        if (out.is_product) {
          productSeq++;
          productBatchId = `${out.batch_type === '煅后焦' ? 'DS' : out.batch_type === '生焦' ? 'GC' : 'PB'}-${pad(cyc.index, 4)}${productSeq > 1 ? `-${productSeq}` : ''}`;
        }
        streams.push({
          name: out.name,
          is_product: !!out.is_product,
          batch_type: out.batch_type ?? null,
          product_batch_id: productBatchId,
          mass_t: mass,
          yield_fraction: round6(frac),
          qualities,
        });
      }
      const residual = round9(M_in - massSum);
      results.push({
        cycle_id: cyc.cycle_id,
        regime_name: regime.name,
        feed_id: feed.feed_id,
        blend_id: feed.blend_id,
        M_in,
        setpoints,
        streams,
        closing_name: closingCfg.name,
        balance_residual: residual,
      });
    }
  }

  const dcs = expandDcsSeries(scenario, topo, cycles, results, warnings);
  return { results, dcs, warnings };
}

// ─── stage ④b 时序展开 ──────────────────────────────────────────────────────

function expandDcsSeries(
  scenario: Scenario,
  topo: TopologyModel,
  cycles: ScheduledCycle[],
  results: CycleResult[],
  warnings: string[],
): DcsSeries[] {
  const interval = Math.max(1, Math.round(scenario.calendar.sample_interval_min));
  const resultByCycle = new Map(results.map((r) => [r.cycle_id, r]));
  const seriesRng = makeRng(scenario.seed).derive('dcs-series');
  const out: DcsSeries[] = [];

  for (const tag of scenario.dcs.tags) {
    const field = topo.fields.get(tag.field_code);
    if (!field) { warnings.push(`DCS 位号「${tag.tag}」绑定的字段 ${tag.field_code} 不在字典中，已跳过`); continue; }
    const measSd = precisionToSd(field.precision_abs);
    const procSd = tag.process_sd ?? 0;
    const tau = tag.tau_min ?? 30;
    const fieldRng = seriesRng.derive(tag.field_code);
    const points: DcsPoint[] = [];
    let prev: number | null = null;

    for (const cyc of cycles) {
      const res = resultByCycle.get(cyc.cycle_id);
      // 该周期该字段的基准值
      let base: number;
      if (tag.source.kind === 'setpoint') {
        base = res?.setpoints[tag.field_code] ?? sampleNormal(fieldRng, 0, 0);
        if (res && res.setpoints[tag.field_code] === undefined) {
          // 未在 regime 声明为设定点，退化为常量 0 —— 记 warning 一次
          warnings.push(`DCS 位号「${tag.tag}」source=setpoint 但字段 ${tag.field_code} 未在任何 regime 设定点中，序列将为 0`);
        }
      } else {
        base = sampleNormal(fieldRng, tag.source.mean, tag.source.sd ?? 0);
      }
      if (prev === null) prev = base;
      const alpha = interval / (interval + tau); // 一阶惯性离散逼近系数
      for (let t = cyc.startMs; t < cyc.endMs; t += interval * MIN_MS) {
        // 一阶惯性向基准逼近 + 过程噪声 + 测量噪声
        prev = prev + alpha * (base - prev) + (procSd > 0 ? procSd * fieldRng.normal() : 0);
        const measured = prev + (measSd > 0 ? measSd * fieldRng.normal() : 0);
        points.push({ ts: t, value: roundToPrecision(measured, field.precision_abs) });
      }
    }
    out.push({ field_code: tag.field_code, tag: tag.tag, points });
  }
  return out;
}

// ─── stage ⑤ DefectInjector（DF2 扩展点） ───────────────────────────────────

export interface DefectInjectionResult {
  result: PipelineResult;
  injectedTruth: InjectedTruth[]; // DF2：注入病理清单（类型/位置/参数/预期签名）
}

/** 病理注入上下文（epoch 用于把 from_day/to_day 折算为 UTC ms；scenario 供化验基准时滞等）。 */
export interface DefectContext { epochMs: number; scenario: Scenario; }

interface ResolvedWindow { startMs: number; endMs: number; hasWindow: boolean; }

/** 归一时间窗：绝对 ms 优先，其次 from_day/to_day×epoch，缺省全程 [-∞,+∞)。 */
function resolveWindow(w: DefectWindow | undefined, epochMs: number): ResolvedWindow {
  if (!w) return { startMs: -Infinity, endMs: Infinity, hasWindow: false };
  const startMs = w.startMs !== undefined ? w.startMs
    : (w.from_day !== undefined ? epochMs + w.from_day * DAY_MS : -Infinity);
  const endMs = w.endMs !== undefined ? w.endMs
    : (w.to_day !== undefined ? epochMs + w.to_day * DAY_MS : Infinity);
  return { startMs, endMs, hasWindow: true };
}

function pnum(params: Record<string, number | string>, key: string, dflt: number): number {
  const v = params[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : dflt;
}

function mustSeries(pipeline: PipelineResult, tag: string | undefined): DcsSeries {
  const s = pipeline.dcs.find((x) => x.tag === tag);
  if (!s) throw new Error(`缺陷注入：找不到 DCS 位号「${tag}」`);
  return s;
}

/**
 * DF2 stage ⑤ 缺陷注入：在 pipeline 结构上就地、**确定性**地造出八类病理，逐处登记 injectedTruth。
 * emitter 忠实渲染变异后的 pipeline，病理由此传导到离线文件。随机源仅来自派生子流 rng（确定性铁律）。
 */
export function injectDefects(
  pipeline: PipelineResult,
  defects: DefectSpec[] | undefined,
  rng: Rng,
  ctx: DefectContext,
): DefectInjectionResult {
  const injectedTruth: InjectedTruth[] = [];
  if (!Array.isArray(defects) || defects.length === 0) return { result: pipeline, injectedTruth };
  const { epochMs, scenario } = ctx;

  for (let i = 0; i < defects.length; i++) {
    const spec = defects[i];
    const target: DefectTarget = spec.target ?? {};
    const params: Record<string, number | string> = spec.params ?? {};
    const win = resolveWindow(spec.window, epochMs);
    // 每条病理派生独立子流（下标+类型作标签），保证注入顺序无关的确定性
    const dRng = rng.derive(`defect:${i}:${spec.type}`);
    const truth = (sig: string): InjectedTruth => ({
      type: spec.type, target, window: spec.window ?? null, params, expected_signature: sig,
    });

    switch (spec.type) {
      case 'flatline': {
        const s = mustSeries(pipeline, target.tag);
        const pts = s.points.filter((p) => p.ts >= win.startMs && p.ts < win.endMs);
        if (pts.length === 0) throw new Error(`flatline 窗内无数据点：${target.tag}`);
        const anchor = pts[0].value;
        for (const p of pts) p.value = anchor;
        injectedTruth.push(truth(`位号 ${target.tag} 在窗内 ${pts.length} 点被锁定为常值 ${anchor}（窗内方差≈0，传感器卡死）`));
        break;
      }
      case 'drift': {
        const s = mustSeries(pipeline, target.tag);
        const pts = s.points.filter((p) => p.ts >= win.startMs && p.ts < win.endMs);
        if (pts.length === 0) throw new Error(`drift 窗内无数据点：${target.tag}`);
        const slope = pnum(params, 'slope_per_hour', 1); // 工程量纲/小时
        const t0 = pts[0].ts;
        for (const p of pts) p.value = round6(p.value + slope * ((p.ts - t0) / HOUR_MS));
        const totalHours = (pts[pts.length - 1].ts - t0) / HOUR_MS;
        injectedTruth.push(truth(`位号 ${target.tag} 窗内叠加线性斜坡 ${slope}/h（累计漂移≈${round6(slope * totalHours)}，窗段均值单调偏移）`));
        break;
      }
      case 'manual_integerization': {
        const s = mustSeries(pipeline, target.tag);
        const pts = s.points.filter((p) => p.ts >= win.startMs && p.ts < win.endMs);
        if (pts.length === 0) throw new Error(`integerization 窗内无数据点：${target.tag}`);
        for (const p of pts) p.value = Math.round(p.value);
        injectedTruth.push(truth(`位号 ${target.tag} 窗内 ${pts.length} 点被整数化（人工誊抄丢精度，该列全为整数）`));
        break;
      }
      case 'clock_skew': {
        const s = mustSeries(pipeline, target.tag);
        const skewMs = params.skew_ms !== undefined ? pnum(params, 'skew_ms', 0)
          : pnum(params, 'skew_minutes', 5) * MIN_MS;
        let n = 0;
        for (const p of s.points) {
          if (p.ts >= win.startMs && p.ts < win.endMs) { p.ts += skewMs; n++; }
        }
        injectedTruth.push(truth(`位号 ${target.tag} 有 ${n} 点时间戳整体平移 ${skewMs}ms（时钟偏差，与其它源不对齐）`));
        break;
      }
      case 'export_gap': {
        const s = mustSeries(pipeline, target.tag);
        const before = s.points.length;
        s.points = s.points.filter((p) => !(p.ts >= win.startMs && p.ts < win.endMs));
        const removed = before - s.points.length;
        if (removed === 0) throw new Error(`export_gap 窗内无点可删：${target.tag}`);
        injectedTruth.push(truth(`位号 ${target.tag} 删除窗内 ${removed} 点（导出断段，该时段时间戳缺失）`));
        break;
      }
      case 'material_step': {
        const field = target.field_code;
        if (!field) throw new Error('material_step 需 target.field_code');
        const delta = pnum(params, 'delta', 0);
        const afterIdxRaw = params.after_lot_index;
        const afterIdx = typeof afterIdxRaw === 'number' ? afterIdxRaw : undefined;
        let stepped = 0;
        pipeline.lots.forEach((l, idx) => {
          const isAfter = afterIdx !== undefined ? idx >= afterIdx : l.arrivalMs >= win.startMs;
          if (isAfter && field in l.assay) { l.assay[field] = round6(l.assay[field] + delta); stepped++; }
        });
        // 传导到掺混批：受影响批次按组分重算该字段真值（等量混合=算术平均）
        const lotById = new Map(pipeline.lots.map((l) => [l.lot_id, l]));
        for (const b of pipeline.blends) {
          if (!(field in b.assay)) continue;
          const comp = b.component_lot_ids.map((id) => lotById.get(id)).filter((x): x is PurchaseLot => !!x);
          if (comp.length) b.assay[field] = round6(comp.reduce((sm, l) => sm + l.assay[field], 0) / comp.length);
        }
        injectedTruth.push(truth(`原料 ${field} 自第 ${afterIdx ?? '按窗'} 批起 assay 均值突跳 ${delta}（${stepped} 批，供应商切换台阶，已传导至掺混批）`));
        break;
      }
      case 'atypical_regime': {
        const ci = target.cycle_index;
        const field = target.field_code;
        if (ci === undefined || !field) throw new Error('atypical_regime 需 target.cycle_index 与 target.field_code');
        const cyc = pipeline.cycles.find((c) => c.index === ci);
        if (!cyc) throw new Error(`atypical_regime 找不到周期序 ${ci}`);
        const res = pipeline.results.find((r) => r.cycle_id === cyc.cycle_id);
        if (!res) throw new Error(`atypical_regime 找不到周期结果 ${cyc.cycle_id}`);
        const value = pnum(params, 'value', 0);
        res.setpoints[field] = value;
        injectedTruth.push(truth(`周期 ${cyc.cycle_id} 设定点 ${field}=${value} 远超正常范围（非典型工况 OOD 样本）`));
        break;
      }
      case 'batch_break': {
        const mode = typeof params.mode === 'string' ? params.mode : 'orphan';
        const dangling = typeof params.dangling_id === 'string' ? params.dangling_id : 'BL-MISSING';
        let feed = target.feed_id ? pipeline.feeds.find((f) => f.feed_id === target.feed_id) : undefined;
        if (!feed && target.cycle_index !== undefined) {
          const cyc = pipeline.cycles.find((c) => c.index === target.cycle_index);
          feed = cyc ? pipeline.feeds.find((f) => f.cycle_id === cyc.cycle_id) : undefined;
        }
        if (!feed) throw new Error('batch_break 需 target.feed_id 或 target.cycle_index 命中进料批');
        const orig = feed.blend_id;
        feed.blend_id = dangling;
        injectedTruth.push(truth(`进料批 ${feed.feed_id}（${mode}）blend_id 由 ${orig} 改指向不存在的 ${dangling}（血缘孤儿，批号断链）`));
        break;
      }
      case 'lab_lag_jitter': {
        const baseLagMs = Math.max(0, scenario.lab.sampling_lag_hours.mean) * HOUR_MS;
        const jitterSdMs = pnum(params, 'jitter_sd_hours', 1) * HOUR_MS;
        const overrides = pipeline.lab_lag_overrides ?? (pipeline.lab_lag_overrides = {});
        let count = 0;
        for (const r of pipeline.results) {
          const cyc = pipeline.cycles.find((c) => c.cycle_id === r.cycle_id);
          if (win.hasWindow && cyc && !(cyc.startMs >= win.startMs && cyc.startMs < win.endMs)) continue;
          for (const s of r.streams) {
            if (!s.is_product || !s.product_batch_id) continue;
            let lag = baseLagMs + jitterSdMs * dRng.normal();
            if (lag < 0) lag = 0;
            overrides[s.product_batch_id] = Math.round(lag);
            count++;
          }
        }
        injectedTruth.push(truth(`${count} 个产品批化验完成时滞在基准 ${scenario.lab.sampling_lag_hours.mean}h 上加确定性抖动（时滞不再恒定）`));
        break;
      }
      default: {
        // 未知类型：validateScenario 应已拦截；此处兜底 loud
        throw new Error(`未知缺陷类型：${(spec as { type?: string }).type}`);
      }
    }
  }
  return { result: pipeline, injectedTruth };
}

// ─── 数值工具 ────────────────────────────────────────────────────────────────

function round6(v: number): number { return Math.round(v * 1e6) / 1e6; }
function round9(v: number): number { return Math.round(v * 1e9) / 1e9; }

/** precision_abs（仪表精度/方法再现性）→ 测量噪声标准差。约定 precision_abs≈2σ ⇒ σ=prec/2。 */
export function precisionToSd(precisionAbs: number | null): number {
  if (precisionAbs === null || !Number.isFinite(precisionAbs) || precisionAbs <= 0) return 0;
  return precisionAbs / 2;
}

/** 按 precision_abs 决定有效小数位对齐上屏值（规则 #17 计量学）。 */
export function roundToPrecision(value: number, precisionAbs: number | null): number {
  if (precisionAbs === null || !Number.isFinite(precisionAbs) || precisionAbs <= 0) return round6(value);
  const decimals = Math.max(0, Math.ceil(-Math.log10(precisionAbs)));
  const f = Math.pow(10, decimals);
  return Math.round(value * f) / f;
}
