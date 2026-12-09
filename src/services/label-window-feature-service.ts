/**
 * V6.7 J30 · 化验标签的**过程特征装配唯一入口**。
 *
 * ── 为什么要有这个文件 ─────────────────────────────────────────────────────
 * 首客真机训练出的模型，11 个目标的 R² 全部 ≈ −0.001——什么也没学到。
 * 根因不是算法，是**训练样本的特征取错了时段**：
 * `pairLabelsWithFeatures` 为同一个稳态窗内的**每一条化验值**各生成一行样本，
 * 而特征取的是 `steady_state_windows.stats_json` 的**整窗统计**（首客窗长 4.7 天）。
 * 于是同窗 1351 行的特征向量**逐位相同**，只有标签不同：
 *   · 模型看到的是"同一个 x 对应一千多个不同的 y" ⇒ 只能学出常数，R²≈0；
 *   · 有效样本量实际等于窗数（2），而收据把 `samples` 记作 1353；
 *   · 默认 `random_kfold` 还会把同窗样本切进不同折——**同一个特征向量同时出现在
 *     训练集和验证集里**，本次因 R²≈0 没显形，换一份数据就会给出虚高的 R²。
 *
 * ── 这不是设计取舍，是实现没有执行既有契约 ────────────────────────────────
 * `quality_lag_configs` 早就逐字段规定了这条化验值对应哪一段工况：
 *   特征时段 = [采样时刻 − lag_minutes_max, 采样时刻 − lag_minutes_min]，按 `aggregation` 聚合。
 * `SteadyAlignmentService.alignLabelToWindows()` 也一直把 `lag_minutes_min/max` 和
 * `aggregation` 原样返回；`task-context-builder` 甚至把这句话（"批次前 0min 至 30min 均值"）
 * 写进提示词讲给大模型听。**唯独训练样本装配从没用过它**，直接拿了整窗统计。
 *
 * 本模块把那条契约真正执行起来：**特征 = 该化验值对应工况时段内的过程值统计**。
 * 窗仍是准入边界（时段必须落在已确认稳态窗内），但不再是取值口径。
 *
 * ── 缺失如实声明，不编造 ──────────────────────────────────────────────────
 *  · 时段内 ≥2 点 → mean/median 按契约聚合，`__std` 给真实标准差；
 *  · 时段内 = 1 点 → 给 mean，**不写 `__std`**（一个点没有波动可言，写 0 是编造
 *    "该时段很稳"，而 winfeat 契约对 std 缺失的策略本就是 `report_degraded`）；
 *  · 时段内 = 0 点 → 退到最近的一个点，且必须落在稳态窗内、与时段的距离不超过容差
 *    （容差 = 该字段在窗内的中位采样间隔）；再取不到就是取不到，由调用方把这条标签
 *    落进未配对队列，**绝不用整窗均值顶替**——那正是本缺陷本身。
 */
import type Database from 'better-sqlite3';
import { createDemoHistorianReader, createProcessHistorianReader } from './authorized-historian-reader';
import { formatLocalIso } from './file-adapters/shared';

/** `window_mean` 是历史配置别名，与 `mean` 同为时滞时段内的均值。 */
export type LabelFeatureAggregation = 'mean' | 'median' | 'nearest' | 'window_mean';

export interface LabelFeatureWindow {
  /** 特征时段左端（含），本地 ISO。 */
  fromIso: string;
  /** 特征时段右端（含），本地 ISO。 */
  toIso: string;
  fromMs: number;
  toMs: number;
}

export interface LabelFeatureValue {
  /** 按 aggregation 聚合后的代表值（特征键 = field_code 本体）。 */
  value: number;
  /** 时段内标准差；点数 < 2 时为 null（未知，不写该特征键）。 */
  std: number | null;
  /** 参与聚合的点数。 */
  n: number;
  /** true = 时段内无点、退到了最近点（诊断用，样本里不出现）。 */
  nearestFallback: boolean;
}

export interface LabelFeatureRow {
  /** field_code → 取值。时段内完全取不到的字段不出现在这里。 */
  features: Map<string, LabelFeatureValue>;
  window: LabelFeatureWindow;
  aggregation: LabelFeatureAggregation;
  /** 取到值的字段数 / 该窗参与统计的字段数（覆盖率证据）。 */
  covered: number;
  expected: number;
}

interface SamplePoint { t: number; v: number }

/** 一条时间序列的中位采样间隔（毫秒）；点数 < 2 时返回 null。 */
function medianIntervalMs(points: readonly SamplePoint[]): number | null {
  if (points.length < 2) return null;
  const gaps: number[] = [];
  for (let i = 1; i < points.length; i++) gaps.push(points[i].t - points[i - 1].t);
  gaps.sort((a, b) => a - b);
  const mid = gaps.length >> 1;
  return gaps.length % 2 === 1 ? gaps[mid] : Math.round((gaps[mid - 1] + gaps[mid]) / 2);
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function sampleStd(values: readonly number[]): number | null {
  if (values.length < 2) return null;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

/**
 * 一个稳态窗内全部过程点的内存索引。
 *
 * 为什么要缓存：一次配对会处理上千条化验标签 × 几十个字段，逐条逐字段发 SQL 是
 * 几万次查询。窗内点数本身很小（首客窗 113 小时 × 29 字段 ≈ 3.3k 点），
 * 一次读进来按字段排好序，之后每条标签只做二分，既快又不改变取值语义。
 */
export class SteadyWindowSampleIndex {
  private readonly byField = new Map<string, SamplePoint[]>();
  private readonly intervalCache = new Map<string, number | null>();

  constructor(
    db: Database.Database,
    public readonly windowId: number,
    windowStartIso: string,
    windowEndIso: string,
    fieldCodes: readonly string[],
    demoPackId?: string,
  ) {
    const fields = [...new Set(fieldCodes)].filter(code => typeof code === 'string' && code.trim() !== '');
    if (fields.length === 0) return;
    const startMs = Date.parse(windowStartIso);
    const endMs = Date.parse(windowEndIso);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return;
    const window = db.prepare('SELECT process_code FROM steady_state_windows WHERE window_id=?').get(windowId) as { process_code: string | null } | undefined;
    const processCode = typeof window?.process_code === 'string' ? window.process_code.trim() : '';
    if (!processCode) return;
    const reader = demoPackId
      ? createDemoHistorianReader(db, { processCode, packId: demoPackId, purpose: 'training' })
      : createProcessHistorianReader(db, { processCode, purpose: 'training' });
    const allowedFields = new Set(fields);
    let cursor: string | undefined;
    do {
      const page = reader.readProcessWindow({ start: windowStartIso, end: windowEndIso, pageSize: 2000, ...(cursor ? { cursor } : {}) });
      for (const point of page.points) {
        if (!allowedFields.has(point.fieldCode)) continue;
        const t = Date.parse(point.sampledAt);
        const v = Number(point.value);
        if (!Number.isFinite(t) || !Number.isFinite(v)) continue;
        let list = this.byField.get(point.fieldCode);
        if (!list) { list = []; this.byField.set(point.fieldCode, list); }
        list.push({ t, v });
      }
      if (page.hasMore && (!page.nextCursor || page.nextCursor === cursor)) throw new Error('训练字段数据分页游标无效');
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    for (const list of this.byField.values()) {
      list.sort((a, b) => a.t - b.t);
    }
  }

  fieldCodes(): string[] { return [...this.byField.keys()]; }

  private points(field: string): SamplePoint[] { return this.byField.get(field) || []; }

  private intervalOf(field: string): number | null {
    if (!this.intervalCache.has(field)) this.intervalCache.set(field, medianIntervalMs(this.points(field)));
    return this.intervalCache.get(field) ?? null;
  }

  /** 取某字段在 [fromMs, toMs] 内的点；无点时返回空数组。 */
  private inRange(field: string, fromMs: number, toMs: number): SamplePoint[] {
    const points = this.points(field);
    if (points.length === 0) return [];
    let low = 0, high = points.length;
    while (low < high) { const mid = (low + high) >> 1; if (points[mid].t < fromMs) low = mid + 1; else high = mid; }
    const out: SamplePoint[] = [];
    for (let i = low; i < points.length && points[i].t <= toMs; i++) out.push(points[i]);
    return out;
  }

  /** 取离时段最近的一个点（时段中点为基准）；超出容差返回 null。 */
  private nearest(field: string, fromMs: number, toMs: number): SamplePoint | null {
    const points = this.points(field);
    if (points.length === 0) return null;
    const anchor = Math.round((fromMs + toMs) / 2);
    let best: SamplePoint | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const point of points) {
      const distance = point.t < fromMs ? fromMs - point.t : (point.t > toMs ? point.t - toMs : 0);
      if (distance < bestDistance || (distance === bestDistance && best && Math.abs(point.t - anchor) < Math.abs(best.t - anchor))) {
        best = point; bestDistance = distance;
      }
    }
    if (!best) return null;
    // 容差 = 该字段的中位采样间隔：比它还远就不是"这条化验值对应的工况"了。
    // 取不到间隔（窗内只有一个点）时退到时段宽度，仍是有界的，不是无限外推。
    const tolerance = this.intervalOf(field) ?? Math.max(toMs - fromMs, 0);
    return bestDistance <= tolerance ? best : null;
  }

  /**
   * 按契约为一条化验标签装配特征。
   *
   * @param labelSampledAtMs 化验采样时刻
   * @param lagMinutesMin/Max 该字段的时滞区间（`quality_lag_configs`）
   * @param aggregation 聚合口径（同表）
   * @param excluded 不得进特征的字段（质量门判定不可用于训练的那些）
   */
  buildFeatureRow(input: {
    labelSampledAtMs: number;
    lagMinutesMin: number;
    lagMinutesMax: number;
    aggregation: LabelFeatureAggregation;
    excluded?: ReadonlySet<string>;
    fieldFilter?: (fieldCode: string) => boolean;
  }): LabelFeatureRow {
    const lagMin = Math.min(input.lagMinutesMin, input.lagMinutesMax);
    const lagMax = Math.max(input.lagMinutesMin, input.lagMinutesMax);
    const fromMs = input.labelSampledAtMs - lagMax * 60_000;
    const toMs = input.labelSampledAtMs - lagMin * 60_000;
    const window: LabelFeatureWindow = {
      fromMs, toMs,
      fromIso: formatLocalIso(new Date(fromMs)),
      toIso: formatLocalIso(new Date(toMs)),
    };
    const features = new Map<string, LabelFeatureValue>();
    let expected = 0;
    for (const field of this.byField.keys()) {
      if (input.excluded?.has(field)) continue;
      if (input.fieldFilter && !input.fieldFilter(field)) continue;
      expected += 1;
      const points = this.inRange(field, fromMs, toMs);
      if (points.length > 0) {
        const values = points.map(point => point.v);
        // 'nearest' 在有点可选时取离时段中点最近的那个；其余口径按均值/中位数聚合。
        let value: number;
        if (input.aggregation === 'median') value = median(values);
        else if (input.aggregation === 'nearest') {
          const anchor = Math.round((fromMs + toMs) / 2);
          value = points.reduce((best, point) =>
            Math.abs(point.t - anchor) < Math.abs(best.t - anchor) ? point : best, points[0]).v;
        } else value = values.reduce((sum, v) => sum + v, 0) / values.length;
        features.set(field, { value, std: sampleStd(values), n: values.length, nearestFallback: false });
        continue;
      }
      const nearest = this.nearest(field, fromMs, toMs);
      if (nearest) features.set(field, { value: nearest.v, std: null, n: 1, nearestFallback: true });
    }
    return { features, window, aggregation: input.aggregation, covered: features.size, expected };
  }
}
