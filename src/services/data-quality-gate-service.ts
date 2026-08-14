/**
 * V6.0 Wave 2 · H1「数据质量门」（开发任务清单 §九 H-01/H-02 + 跃迁书 §D2）。
 *
 * 一个**确定性、可解释**的传感器/化验时序数据质量评估服务：对一条字段时序序列做
 *   ① 八维检查（H-01）  ② §D2 四探测器  → ③ 评级 A/B/C/D（H-02）  → ④ 落 v46 质量 2 表。
 *
 * ── 设计红线（本文件严守，违反即返工）─────────────────────────────────────────
 *  · assessQuality 是**纯函数**：同输入 → 同输出（grade + 事件逐条一致）。不在纯函数内
 *    调用 Date.now()/randomUUID——assessed_at、事件 id 等时钟/随机值一律由落库边界注入。
 *  · **不 import `src/tools/data-factory`**（dev 工具、不进安装包；产品代码依赖它会打包失败）。
 *    只有**测试**可同时 import 二者搭桥，把 pipeline.dcs 喂进本门。
 *  · 复用 field_dictionary v46 列 / industrial_limits / units（禁平行元数据，全局裁定 5）。
 *  · **工程账≠证据账**（全局裁定 1）：本门只判定“序列的数据质量逻辑”，事件文案不得宣称
 *    “某真实数据已被验证”。
 *  · **范围边界（严守）**：H1 只做**轻量占位**的物料平衡（无平衡数据时标 N-A，不编造）；
 *    全量数据协调（WLS/χ²/Measurement Test）是 I1，本门绝不实现。训练准入门（H-03）与
 *    质量看板 UI（H-04）是 H2，本门不碰渲染层、不做准入闸。
 *
 * ── 八维 + 四探测器 → 5 个持久化 score 列的映射（写库时 documented，见 persistAssessment）──
 *   data_quality_assessments 只有 5 个分维 score 列 + overall_score，八维+四探测器如下折叠：
 *     completeness_score  ← ①完整性
 *     timing_score        ← ②时间一致性（单调/重复/乱序/时钟相位偏移）
 *     range_score         ← ③数值范围（软 normal_range / 硬 industrial_limits；N-A→NULL）
 *     balance_score       ← ⑧物料平衡（H1 恒轻量占位，无数据→NULL）
 *     consistency_score   ← 复合承载：④变化率 + ⑤仪表质量码 + ⑥校准 + ⑦单位
 *                            + 四探测器（flatline/量化分辨率/MAD突跳/缺失模式）
 *     overall_score       ← 上述有效维度的等权平均
 *
 * 评级（H-02，纯事件驱动、确定性阈值）：任一 critical→D/BLOCKED；否则任一 major→C/RESTRICTED；
 *   否则任一 minor→B/WARN；否则 A/PASS。分数为解释性辅助信息，不参与定级（避免浮点抖动改判）。
 */
import crypto from 'crypto';
import type Database from 'better-sqlite3';

// ─── 规则版本（写入 assessments.rule_version，便于回溯定级规则） ───────────────
export const QUALITY_RULE_VERSION = 'H1-v1';

// ─── 输入契约（H1 自有，与数据工厂 DcsSeries 解耦；结构上贴近但不 import 它） ─────
export interface QualityPoint {
  /** ISO 时间戳（UTC 建议）。落库/解析用 Date.parse → 绝对毫秒。 */
  ts: string;
  /** 数值；缺失点传 null（完整性/缺失模式据此判定）。 */
  value: number | null;
  /** 可选仪表质量码：good/suspect/bad（大小写不敏感）。 */
  qualityCode?: string;
}

export interface QualitySeriesInput {
  fieldCode: string;
  /** 本序列携带的单位（如 DCS 位号单位）；与字典单位比对做一致性检查。 */
  unit?: string | null;
  points: QualityPoint[];
}

/** 字段质量元数据（复用 field_dictionary v46 列 + industrial_limits + units；由 loadFieldMeta 填）。 */
export interface FieldQualityMeta {
  fieldCode: string;
  /** 字典登记单位（field_dictionary.unit）。 */
  unit?: string | null;
  /** 软区间（field_dictionary.normal_range_min/max）；缺失→不做软范围判定。 */
  normalRangeMin?: number | null;
  normalRangeMax?: number | null;
  /** 绝对物理极值（industrial_limits.min_value/max_value，enabled=1）；缺失→不做硬范围判定。 */
  hardMin?: number | null;
  hardMax?: number | null;
  /** 相邻点最大允许变化（field_dictionary.max_step_change）；缺失→不做变化率判定。 */
  maxStepChange?: number | null;
  /** 绝对精度/方法再现性（field_dictionary.precision_abs）；供量化分辨率判定参考。 */
  precisionAbs?: number | null;
  /** 单位是否为平台已登记单位（units 表命中）；undefined=未查。 */
  unitRegistered?: boolean;
  /**
   * 校准状态（元数据驱动）。**无校准信息时传 undefined → 标 Unknown/N-A，绝不编造**
   * （工程账≠证据账）。已知的合法值约定：'ok' | 'due' | 'overdue' | 'expired'。
   */
  calibrationStatus?: string | null;
}

// ─── 事件 / 评估结果 ──────────────────────────────────────────────────────────
export type QualitySeverity = 'info' | 'minor' | 'major' | 'critical';

export interface QualityEvent {
  fieldCode: string | null;
  /** 事件类型 slug（kebab/snake），如 completeness_gap / range_hard_violation / detector_flatline。 */
  eventType: string;
  severity: QualitySeverity;
  /** 逐条可解释中文（可直接上屏/入报告）。 */
  message: string;
  /** 触发该事件的原始值/上下文（写库 raw_value_json）。 */
  rawValue?: unknown;
}

export type QualityGrade = 'A' | 'B' | 'C' | 'D';
export type QualityGateStatus = 'PASS' | 'WARN' | 'RESTRICTED' | 'BLOCKED';

/** 八维分数（0..1；N-A 维度为 null，绝不用 0/1 冒充“已判定”）。 */
export interface QualityDimensionScores {
  completeness: number;
  timing: number;
  range: number | null;
  rate: number | null;
  qualityCode: number | null;
  calibration: number | null;
  unit: number;
  balance: number | null;
}

/** 写库用的 5 列 + overall（八维+探测器折叠结果）。 */
export interface QualityPersistScores {
  completeness: number;
  timing: number;
  range: number | null;
  consistency: number;
  balance: number | null;
  overall: number;
}

export interface QualityAssessment {
  grade: QualityGrade;
  gateStatus: QualityGateStatus;
  ruleVersion: string;
  /** 5 列 + overall（落 data_quality_assessments）。 */
  scores: QualityPersistScores;
  /** 完整八维（解释用，不全部落库）。 */
  dimensionScores: QualityDimensionScores;
  events: QualityEvent[];
  /** 逐维/探测器摘要计数（解释用）。 */
  summary: {
    total: number;
    valid: number;
    missing: number;
    counts: Record<QualitySeverity, number>;
  };
}

/** 探测器/阈值配置（全部有确定性默认值；测试可覆写以精调）。 */
export interface QualityGateConfig {
  /**
   * flatline：连续相等点数达到此值即判卡死（默认 20）。
   * 阈值取 20 的依据：粗精度四舍五入的**真实稳定信号**（如低方差压力，precision 0.01）
   * 自然会出现最长约 8–10 点的等值游程；把冻结阈值抬到 20 才能把“工艺真稳”与“传感器卡死”
   * 分开，避免对平稳工况“狼来了”。
   */
  flatlineMinRun: number;
  /** MAD 稳健离群阈值（修正 z 分数，默认 3.5）；|z|≥ madMajorThreshold 记 major。 */
  madThreshold: number;
  madMajorThreshold: number;
  /** 量化分辨率：全整数序列达到此长度才判分辨率不足（默认 10）。 */
  quantMinLen: number;
  /** 量化分辨率：n≥quantDistinctMinLen 且不同取值数≤quantMaxDistinct 记档位过少（默认 20 / 3）。 */
  quantDistinctMinLen: number;
  quantMaxDistinct: number;
  /** 缺失模式：单段连续缺失点数≥此值判“成段缺失”（major），否则“随机缺失”（minor）（默认 3）。 */
  segmentGapMinRun: number;
  /** 时间戳间隔大于 gapFactor×主间隔即判为断段缺口（默认 3）。 */
  gapFactor: number;
  ruleVersion: string;
}

export const DEFAULT_QUALITY_CONFIG: QualityGateConfig = {
  flatlineMinRun: 20,
  madThreshold: 3.5,
  madMajorThreshold: 5,
  quantMinLen: 10,
  quantDistinctMinLen: 20,
  quantMaxDistinct: 3,
  segmentGapMinRun: 3,
  gapFactor: 3,
  ruleVersion: QUALITY_RULE_VERSION,
};

// ─── 数值工具 ────────────────────────────────────────────────────────────────
function median(sorted: number[]): number {
  const n = sorted.length;
  if (n === 0) return NaN;
  const mid = n >> 1;
  return n % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function clamp01(x: number): number {
  if (!Number.isFinite(x)) return 0;
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

/** 数值型：接受 number（其余按缺失处理），字符串按规则 4 走 parseFloat。 */
function toNum(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const p = parseFloat(String(v));
  return Number.isFinite(p) ? p : null;
}

/** 众数（返回出现最多的值；并列取先出现者）。用于时钟相位判定。 */
function mode(values: number[]): number | null {
  if (values.length === 0) return null;
  const counts = new Map<number, number>();
  let best: number | null = null;
  let bestC = 0;
  for (const v of values) {
    const c = (counts.get(v) ?? 0) + 1;
    counts.set(v, c);
    if (c > bestC) { bestC = c; best = v; }
  }
  return best;
}

// ─── 核心：八维 + 四探测器纯评估 ──────────────────────────────────────────────
/**
 * 评估一条序列的数据质量（纯函数、确定性）。不查库、不取时钟。
 * @param input 待评估序列
 * @param meta  字段质量元数据（缺项对应维度自动降级为 N-A，不编造）
 * @param cfg   探测器/阈值配置（默认 DEFAULT_QUALITY_CONFIG）
 */
export function assessQuality(
  input: QualitySeriesInput,
  meta: FieldQualityMeta = { fieldCode: input.fieldCode },
  cfg: QualityGateConfig = DEFAULT_QUALITY_CONFIG,
): QualityAssessment {
  const fc = input.fieldCode;
  const events: QualityEvent[] = [];
  const push = (e: Omit<QualityEvent, 'fieldCode'>): void => { events.push({ fieldCode: fc, ...e }); };

  const points = Array.isArray(input.points) ? input.points : [];
  // 解析时间与数值
  const parsed = points.map((p) => ({
    ms: Date.parse(p.ts),
    value: toNum(p.value),
    rawTs: p.ts,
    qc: p.qualityCode ? String(p.qualityCode).toLowerCase() : undefined,
  }));
  const validTimePoints = parsed.filter((p) => Number.isFinite(p.ms));
  const invalidTimeCount = parsed.length - validTimePoints.length;
  const presentVals = validTimePoints.filter((p) => p.value !== null).map((p) => p.value as number);
  const nullCount = validTimePoints.filter((p) => p.value === null).length;
  if (parsed.length === 0) {
    push({ eventType: 'quality_no_data', severity: 'critical', message: '序列没有任何数据点，无法评估质量', rawValue: { total: 0 } });
  }
  if (invalidTimeCount > 0) {
    const severity: QualitySeverity = validTimePoints.length === 0 ? 'critical' : 'major';
    push({ eventType: 'timing_invalid_timestamp', severity,
      message: `${invalidTimeCount} 个时间戳无法解析，相关读数已从有效样本中剔除`,
      rawValue: { invalidTimeCount, total: parsed.length } });
  }
  if (validTimePoints.length < 2) {
    push({ eventType: 'quality_insufficient_timestamps', severity: 'critical',
      message: `有效时间点仅 ${validTimePoints.length} 个，低于质量评估最小样本数 2`,
      rawValue: { validTimeCount: validTimePoints.length, minimum: 2 } });
  }

  // ── ② 时间一致性（先算主间隔，供缺口/相位复用） ───────────────────────────
  const msSeq = validTimePoints.map((p) => p.ms);
  const deltas: number[] = [];
  let outOfOrder = 0, duplicates = 0;
  for (let i = 1; i < validTimePoints.length; i++) {
    const d = validTimePoints[i].ms - validTimePoints[i - 1].ms;
    if (Number.isFinite(d)) deltas.push(d);
    if (Number.isFinite(d)) {
      if (d < 0) outOfOrder++;
      else if (d === 0) duplicates++;
    }
  }
  const posDeltas = deltas.filter((d) => d > 0);
  const cadenceMs = posDeltas.length ? median([...posDeltas].sort((a, b) => a - b)) : 0;

  let timingScore = validTimePoints.length >= 2 ? 1 : 0;
  if (outOfOrder > 0) {
    timingScore -= 0.5;
    push({ eventType: 'timing_out_of_order', severity: 'major',
      message: `时间戳非单调递增：检出 ${outOfOrder} 处时间倒退，破坏时序分析前提`, rawValue: { outOfOrder } });
  }
  if (duplicates > 0) {
    timingScore -= 0.15;
    push({ eventType: 'timing_duplicate_ts', severity: 'minor',
      message: `检出 ${duplicates} 处重复时间戳（同一时刻多点）`, rawValue: { duplicates } });
  }
  // 时钟相位偏移（clock skew 启发式）：规整采样应对齐整点/半点等主间隔栅格；
  // 若整条序列时间戳相对绝对栅格存在一致的非零相位偏移，疑为时钟偏差/未对齐采样。
  // 仅对**高频规整采样**（主间隔 1 分钟–2 小时）适用；日/批级序列（如化验到货）间隔天然
  // 不对齐整点栅格，不做相位判定（否则误报）。
  if (cadenceMs >= 60_000 && cadenceMs <= 7_200_000 && msSeq.length >= 5) {
    const cadenceMin = Math.round(cadenceMs / 60_000);
    if (cadenceMin >= 1) {
      const residues = msSeq.map((m) => {
        const wallMin = Math.round(m / 60_000);
        return ((wallMin % cadenceMin) + cadenceMin) % cadenceMin;
      });
      const modeRes = mode(residues);
      const consistent = modeRes !== null && residues.filter((r) => r === modeRes).length >= residues.length * 0.8;
      if (modeRes !== null && modeRes !== 0 && consistent) {
        timingScore -= 0.25;
        push({ eventType: 'timing_clock_phase_offset', severity: 'minor',
          message: `采样时刻整体偏离 ${cadenceMin} 分钟栅格约 ${modeRes} 分钟（疑时钟偏差/未对齐采样栅格，需与其它数据源核对时基）`,
          rawValue: { cadenceMin, phaseOffsetMin: modeRes } });
      }
    }
  }
  timingScore = clamp01(timingScore);

  // ── ① 完整性（null 占比 + 时间缺口隐含缺失） ─────────────────────────────
  // 缺口 = 相邻间隔远大于主间隔；据主间隔折算缺失点数，并区分成段/随机（缺失模式探测器）。
  let gapMissing = 0;
  let maxGapRun = 0;
  let gapCount = 0;
  if (cadenceMs > 0) {
    for (const d of posDeltas) {
      if (d > cfg.gapFactor * cadenceMs) {
        const miss = Math.max(0, Math.round(d / cadenceMs) - 1);
        gapMissing += miss;
        gapCount++;
        if (miss > maxGapRun) maxGapRun = miss;
      }
    }
  }
  const totalExpected = parsed.length + gapMissing;
  const missing = nullCount + invalidTimeCount + gapMissing;
  const completeness = totalExpected > 0 ? clamp01(1 - missing / totalExpected) : 0;
  if (nullCount > 0) {
    const r = nullCount / Math.max(1, parsed.length);
    const sev: QualitySeverity = r >= 0.5 ? 'critical' : r >= 0.2 ? 'major' : 'minor';
    push({ eventType: 'completeness_null', severity: sev,
      message: `缺失点占比 ${(r * 100).toFixed(1)}%（${nullCount}/${parsed.length} 点为空值）`, rawValue: { nullCount, total: parsed.length } });
  }
  if (gapMissing > 0) {
    push({ eventType: 'completeness_gap', severity: 'major',
      message: `按 ${Math.round(cadenceMs / 60_000)} 分钟采样节奏推算，时间轴缺失约 ${gapMissing} 点（${gapCount} 处断段，导出/采集断段）`,
      rawValue: { gapMissing, gapCount } });
  }

  // ── §D2 探测器 ④ 缺失模式：区分成段 vs 随机 ──────────────────────────────
  // 成段缺失：存在单段连续缺失（时间缺口折算点数）≥ segmentGapMinRun。
  // 随机缺失：仅零散 null（无大段缺口）。
  if (maxGapRun >= cfg.segmentGapMinRun) {
    push({ eventType: 'detector_missing_segmented', severity: 'major',
      message: `缺失模式=成段缺失：最长单段缺口约 ${maxGapRun} 点连续缺失（非随机丢点，疑整段导出/采集中断）`,
      rawValue: { maxGapRun } });
  } else if (nullCount > 0 && gapMissing === 0) {
    push({ eventType: 'detector_missing_random', severity: 'minor',
      message: `缺失模式=随机缺失：${nullCount} 个零散空值散布，无连续大段缺失`, rawValue: { nullCount } });
  }

  // ── ③ 数值范围（软 normal_range / 硬 industrial_limits） ──────────────────
  let rangeScore: number | null = null;
  const hasSoft = meta.normalRangeMin != null || meta.normalRangeMax != null;
  const hasHard = meta.hardMin != null || meta.hardMax != null;
  if ((hasSoft || hasHard) && presentVals.length > 0) {
    let softViol = 0, hardViol = 0;
    let softExample: number | null = null, hardExample: number | null = null;
    for (const v of presentVals) {
      const hardBad = (meta.hardMin != null && v < meta.hardMin) || (meta.hardMax != null && v > meta.hardMax);
      const softBad = (meta.normalRangeMin != null && v < meta.normalRangeMin) || (meta.normalRangeMax != null && v > meta.normalRangeMax);
      if (hardBad) { hardViol++; if (hardExample === null) hardExample = v; }
      else if (softBad) { softViol++; if (softExample === null) softExample = v; }
    }
    rangeScore = clamp01(1 - (hardViol + softViol) / presentVals.length);
    if (hardViol > 0) {
      push({ eventType: 'range_hard_violation', severity: 'critical',
        message: `${hardViol} 点越过绝对物理极值 [${meta.hardMin ?? '-∞'}, ${meta.hardMax ?? '+∞'}]（如 ${hardExample}），数据不可信或工况异常`,
        rawValue: { hardViol, hardExample, hardMin: meta.hardMin, hardMax: meta.hardMax } });
    }
    if (softViol > 0) {
      push({ eventType: 'range_soft_violation', severity: 'major',
        message: `${softViol} 点越出正常区间 [${meta.normalRangeMin ?? '-∞'}, ${meta.normalRangeMax ?? '+∞'}]（如 ${softExample}），疑漂移/非典型工况(OOD)`,
        rawValue: { softViol, softExample, normalMin: meta.normalRangeMin, normalMax: meta.normalRangeMax } });
    }
  }

  // ── ④ 变化率（相邻 |Δ| vs max_step_change） ──────────────────────────────
  let rateScore: number | null = null;
  if (meta.maxStepChange != null && meta.maxStepChange > 0 && presentVals.length >= 2) {
    let viol = 0, maxJump = 0;
    for (let i = 1; i < validTimePoints.length; i++) {
      const a = validTimePoints[i - 1].value, b = validTimePoints[i].value;
      if (a === null || b === null) continue;
      const j = Math.abs(b - a);
      if (j > meta.maxStepChange) { viol++; if (j > maxJump) maxJump = j; }
    }
    rateScore = clamp01(1 - viol / Math.max(1, presentVals.length - 1));
    if (viol > 0) {
      push({ eventType: 'rate_step_exceeded', severity: 'major',
        message: `${viol} 处相邻点跳变超过允许变化率 ${meta.maxStepChange}（最大跳变 ${maxJump.toFixed(3)}），疑突跳/误录`,
        rawValue: { viol, maxJump, maxStepChange: meta.maxStepChange } });
    }
  }

  // ── ⑤ 仪表质量码（good/suspect/bad 计数） ────────────────────────────────
  let qcScore: number | null = null;
  const codedPts = parsed.filter((p) => p.qc !== undefined);
  if (codedPts.length > 0) {
    const bad = codedPts.filter((p) => p.qc === 'bad').length;
    const suspect = codedPts.filter((p) => p.qc === 'suspect').length;
    const badRatio = bad / codedPts.length;
    qcScore = clamp01(1 - (bad + suspect * 0.3) / codedPts.length);
    if (bad > 0) {
      const sev: QualitySeverity = badRatio >= 0.2 ? 'major' : 'minor';
      push({ eventType: 'quality_code_bad', severity: sev,
        message: `仪表质量码 bad ${bad} 点（占 ${(badRatio * 100).toFixed(1)}%），该时段测值不可信`, rawValue: { bad, suspect, total: codedPts.length } });
    } else if (suspect > 0) {
      push({ eventType: 'quality_code_suspect', severity: 'minor',
        message: `仪表质量码 suspect ${suspect} 点，测值存疑需复核`, rawValue: { suspect, total: codedPts.length } });
    }
  }

  // ── ⑥ 校准状态（元数据驱动；无信息=N-A，绝不编造） ───────────────────────
  let calibrationScore: number | null = null;
  const calib = meta.calibrationStatus ? String(meta.calibrationStatus).toLowerCase() : undefined;
  if (calib === undefined || calib === '' || calib === 'unknown' || calib === 'n/a') {
    push({ eventType: 'calibration_unknown', severity: 'info',
      message: '校准信息缺失，标记为 Unknown/N-A（不编造校准结论；工程账≠证据账）', rawValue: { calibrationStatus: meta.calibrationStatus ?? null } });
    calibrationScore = null;
  } else if (calib === 'overdue' || calib === 'expired') {
    calibrationScore = 0;
    push({ eventType: 'calibration_expired', severity: 'major',
      message: `仪表校准已过期（状态=${meta.calibrationStatus}），测值系统偏差风险高`, rawValue: { calibrationStatus: meta.calibrationStatus } });
  } else if (calib === 'due') {
    calibrationScore = 0.6;
    push({ eventType: 'calibration_due', severity: 'minor',
      message: `仪表校准临近到期（状态=${meta.calibrationStatus}），建议尽快复校`, rawValue: { calibrationStatus: meta.calibrationStatus } });
  } else {
    calibrationScore = 1;
  }

  // ── ⑦ 单位（存在性 + 一致性） ────────────────────────────────────────────
  let unitScore = 1;
  const seriesUnit = input.unit != null && String(input.unit).trim() !== '' ? String(input.unit).trim() : null;
  const dictUnit = meta.unit != null && String(meta.unit).trim() !== '' ? String(meta.unit).trim() : null;
  if (!seriesUnit && !dictUnit) {
    unitScore = 0.7;
    push({ eventType: 'unit_missing', severity: 'minor',
      message: '单位缺失：序列与字段字典均未提供单位，无法核对量纲', rawValue: {} });
  } else if (seriesUnit && dictUnit && seriesUnit !== dictUnit) {
    unitScore = 0.4;
    push({ eventType: 'unit_mismatch', severity: 'major',
      message: `单位不一致：序列单位「${seriesUnit}」≠ 字典单位「${dictUnit}」，需换算或纠错`, rawValue: { seriesUnit, dictUnit } });
  } else if (meta.unitRegistered === false && (seriesUnit || dictUnit)) {
    unitScore = 0.85;
    push({ eventType: 'unit_unregistered', severity: 'minor',
      message: `单位「${seriesUnit ?? dictUnit}」未在平台单位表登记，量纲换算能力受限`, rawValue: { unit: seriesUnit ?? dictUnit } });
  }

  // ── ⑧ 物料平衡（H1 轻量占位：无平衡数据 → N-A，不编造；全量协调是 I1） ────
  const balanceScore: number | null = null;
  // 说明：H1 输入契约不含进出料同量纲配对，故恒 N-A（写库 balance_score=NULL）。
  // 需要平衡核算时走 I1 数据协调服务，本门不做（范围红线）。

  // ── §D2 探测器 ① flatline 卡死 ───────────────────────────────────────────
  {
    let run = 1, maxRun = 1, flatValue = presentVals.length ? presentVals[0] : NaN;
    for (let i = 1; i < presentVals.length; i++) {
      if (presentVals[i] === presentVals[i - 1]) { run++; if (run > maxRun) { maxRun = run; flatValue = presentVals[i]; } }
      else run = 1;
    }
    if (presentVals.length >= cfg.flatlineMinRun && maxRun >= cfg.flatlineMinRun) {
      push({ eventType: 'detector_flatline', severity: 'major',
        message: `探测器[卡死]：连续 ${maxRun} 点数值恒为 ${flatValue}（窗内方差=0），疑传感器卡死/信号冻结`,
        rawValue: { maxRun, flatValue } });
    }
  }

  // ── §D2 探测器 ② 量化分辨率不足 ──────────────────────────────────────────
  if (presentVals.length >= cfg.quantMinLen) {
    const allInteger = presentVals.every((v) => Number.isInteger(v));
    const distinct = new Set(presentVals).size;
    if (allInteger && (meta.precisionAbs == null || meta.precisionAbs < 1)) {
      push({ eventType: 'detector_quantization_integer', severity: 'minor',
        message: `探测器[量化分辨率]：${presentVals.length} 点数值全为整数（精度 ${meta.precisionAbs ?? '未台账化'} 应含小数），疑变送器分辨率不足/人工整数化丢精度`,
        rawValue: { count: presentVals.length, precisionAbs: meta.precisionAbs ?? null } });
    } else if (presentVals.length >= cfg.quantDistinctMinLen && distinct <= cfg.quantMaxDistinct) {
      push({ eventType: 'detector_quantization_levels', severity: 'minor',
        message: `探测器[量化分辨率]：${presentVals.length} 点仅在 ${distinct} 个离散档位跳变，疑分辨率不足`,
        rawValue: { count: presentVals.length, distinct } });
    }
  }

  // ── §D2 探测器 ③ MAD 稳健突跳 ────────────────────────────────────────────
  if (presentVals.length >= 5) {
    const sorted = [...presentVals].sort((a, b) => a - b);
    const med = median(sorted);
    const devs = presentVals.map((v) => Math.abs(v - med)).sort((a, b) => a - b);
    const mad = median(devs);
    if (mad > 0) {
      let outliers = 0, maxZ = 0, exampleV: number | null = null;
      for (const v of presentVals) {
        const z = Math.abs(0.6745 * (v - med) / mad);
        if (z >= cfg.madThreshold) { outliers++; if (z > maxZ) { maxZ = z; exampleV = v; } }
      }
      if (outliers > 0) {
        const sev: QualitySeverity = maxZ >= cfg.madMajorThreshold ? 'major' : 'minor';
        push({ eventType: 'detector_mad_outlier', severity: sev,
          message: `探测器[MAD突跳]：${outliers} 点稳健离群（修正 z 最大 ${maxZ.toFixed(1)}，如 ${exampleV}，中位数 ${med}），疑突跳/台阶/异常值`,
          rawValue: { outliers, maxZ, exampleV, median: med } });
      }
    }
  }

  // ── 分数折叠 → 5 列 + overall ─────────────────────────────────────────────
  const detectorEventTypes = new Set(events.filter((e) => e.eventType.startsWith('detector_')).map((e) => e.eventType)).size;
  const detectorScore = clamp01(1 - 0.2 * detectorEventTypes);
  const consistencyParts = [rateScore, qcScore, calibrationScore, unitScore, detectorScore].filter((x): x is number => x !== null);
  const consistency = consistencyParts.length ? consistencyParts.reduce((s, x) => s + x, 0) / consistencyParts.length : 1;

  const overallParts = [completeness, timingScore, rangeScore, consistency, balanceScore].filter((x): x is number => x !== null);
  const overall = overallParts.length ? overallParts.reduce((s, x) => s + x, 0) / overallParts.length : 1;

  const dimensionScores: QualityDimensionScores = {
    completeness, timing: timingScore, range: rangeScore, rate: rateScore,
    qualityCode: qcScore, calibration: calibrationScore, unit: unitScore, balance: balanceScore,
  };
  const persistScores: QualityPersistScores = {
    completeness, timing: timingScore, range: rangeScore, consistency, balance: balanceScore, overall,
  };

  // ── 评级（纯事件驱动、确定性） ────────────────────────────────────────────
  const counts: Record<QualitySeverity, number> = { info: 0, minor: 0, major: 0, critical: 0 };
  for (const e of events) counts[e.severity]++;
  let grade: QualityGrade; let gateStatus: QualityGateStatus;
  if (counts.critical > 0) { grade = 'D'; gateStatus = 'BLOCKED'; }
  else if (counts.major > 0) { grade = 'C'; gateStatus = 'RESTRICTED'; }
  else if (counts.minor > 0) { grade = 'B'; gateStatus = 'WARN'; }
  else { grade = 'A'; gateStatus = 'PASS'; }

  return {
    grade, gateStatus, ruleVersion: cfg.ruleVersion,
    scores: persistScores, dimensionScores, events,
    summary: { total: parsed.length, valid: presentVals.length, missing, counts },
  };
}

// ─── 元数据加载（复用现有表，禁平行元数据） ──────────────────────────────────
/**
 * 从 field_dictionary（v46 列）+ industrial_limits（enabled=1）+ units 装配字段质量元数据。
 * 字段未台账化时对应项留空 → assessQuality 自动把相关维度降级为 N-A（不编造）。
 */
export function loadFieldMeta(database: Database.Database, fieldCode: string): FieldQualityMeta {
  const meta: FieldQualityMeta = { fieldCode };
  const fd = database.prepare(
    'SELECT unit, normal_range_min, normal_range_max, max_step_change, precision_abs FROM field_dictionary WHERE field_code = ?'
  ).get(fieldCode) as Record<string, unknown> | undefined;
  if (fd) {
    meta.unit = (fd.unit as string | null) ?? null;
    meta.normalRangeMin = toNum(fd.normal_range_min);
    meta.normalRangeMax = toNum(fd.normal_range_max);
    meta.maxStepChange = toNum(fd.max_step_change);
    meta.precisionAbs = toNum(fd.precision_abs);
  }
  const lim = database.prepare(
    'SELECT min_value, max_value FROM industrial_limits WHERE param_code = ? AND enabled = 1'
  ).get(fieldCode) as Record<string, unknown> | undefined;
  if (lim) {
    meta.hardMin = toNum(lim.min_value);
    meta.hardMax = toNum(lim.max_value);
  }
  const unitStr = meta.unit;
  if (unitStr) {
    // units.unit_code 使用平台归一编码（例如 ℃ -> c），而 field_dictionary.unit
    // 保留现场显示单位。两者都命中才表示单位已登记；不能把显示单位误报为未登记。
    const u = database.prepare(
      'SELECT 1 FROM units WHERE unit_code = ? OR display_label = ? LIMIT 1'
    ).get(unitStr, unitStr);
    meta.unitRegistered = !!u;
  }
  return meta;
}

// ─── 落库（时钟/随机注入边界；纯函数结果 → data_quality_* 两表） ───────────────
export interface PersistContext {
  entityType: string;
  entityId: string;
  batchId?: string | null;
  assessedBy?: string | null;
  /** 落库时间（ISO）；不传则由本函数取 new Date().toISOString()（唯一时钟边界）。 */
  assessedAt?: string;
}

/**
 * 写入一次评估：data_quality_assessments 一行（八维+探测器折叠到 5 列，见文件头映射）
 * + 逐事件 data_quality_events。返回 assessment id（uuid）。
 *
 * ⚠ FK：events.field_code → field_dictionary、assessment_id → data_quality_assessments。
 *   若序列 field_code 未在字典登记，为避免 FK 阻断，事件 field_code 落 NULL（本表 field_code 可空）。
 */
export function persistAssessment(
  database: Database.Database,
  assessment: QualityAssessment,
  ctx: PersistContext,
): string {
  const id = crypto.randomUUID();
  const assessedAt = ctx.assessedAt ?? new Date().toISOString();
  const s = assessment.scores;

  // F2：质量事件的 batch_id 只能是生产批次主键。v49 会把 events 升为硬 FK；
  // 这里先在应用层给出可读错误，避免将任意导入批次号继续写成自由文本。
  if (ctx.batchId != null) {
    const productionBatch = database.prepare('SELECT 1 FROM production_batches WHERE id=?').get(ctx.batchId);
    if (!productionBatch) throw new Error(`质量评估 batchId 必须引用 production_batches.id：${ctx.batchId}`);
  }

  // field_code 是否可安全写入 events（FK 到 field_dictionary）
  const fieldCode = assessment.events.find((e) => e.fieldCode)?.fieldCode ?? null;
  let fkSafeField: string | null = null;
  if (fieldCode) {
    const exists = database.prepare('SELECT 1 FROM field_dictionary WHERE field_code = ?').get(fieldCode);
    fkSafeField = exists ? fieldCode : null;
  }

  const tx = database.transaction(() => {
    database.prepare(`
      INSERT INTO data_quality_assessments (
        id, entity_type, entity_id, batch_id, grade,
        completeness_score, consistency_score, range_score, timing_score, balance_score, overall_score,
        gate_status, rule_version, assessed_at, assessed_by
      ) VALUES (
        @id, @entity_type, @entity_id, @batch_id, @grade,
        @completeness_score, @consistency_score, @range_score, @timing_score, @balance_score, @overall_score,
        @gate_status, @rule_version, @assessed_at, @assessed_by
      )
    `).run({
      id,
      entity_type: ctx.entityType,
      entity_id: ctx.entityId,
      batch_id: ctx.batchId ?? null,
      grade: assessment.grade,
      completeness_score: s.completeness,
      consistency_score: s.consistency,
      range_score: s.range,
      timing_score: s.timing,
      balance_score: s.balance,
      overall_score: s.overall,
      gate_status: assessment.gateStatus,
      rule_version: assessment.ruleVersion,
      assessed_at: assessedAt,
      assessed_by: ctx.assessedBy ?? null,
    });

    const insEvt = database.prepare(`
      INSERT INTO data_quality_events (
        id, assessment_id, batch_id, field_code, event_type, severity, message, raw_value_json, resolved, created_at
      ) VALUES (
        @id, @assessment_id, @batch_id, @field_code, @event_type, @severity, @message, @raw_value_json, 0, @created_at
      )
    `);
    for (const e of assessment.events) {
      insEvt.run({
        id: crypto.randomUUID(),
        assessment_id: id,
        batch_id: ctx.batchId ?? null,
        field_code: e.fieldCode && e.fieldCode === fkSafeField ? fkSafeField : null,
        event_type: e.eventType,
        severity: e.severity,
        message: e.message,
        raw_value_json: e.rawValue !== undefined ? JSON.stringify(e.rawValue) : null,
        created_at: assessedAt,
      });
    }
  });
  tx();
  return id;
}

/** 便捷读回：某评估的 grade + 事件数（测试/往返用）。 */
export function getAssessment(database: Database.Database, assessmentId: string): {
  grade: string; gateStatus: string; eventCount: number;
} | null {
  const row = database.prepare(
    'SELECT grade, gate_status FROM data_quality_assessments WHERE id = ?'
  ).get(assessmentId) as { grade: string; gate_status: string } | undefined;
  if (!row) return null;
  const cnt = database.prepare(
    'SELECT COUNT(*) AS c FROM data_quality_events WHERE assessment_id = ?'
  ).get(assessmentId) as { c: number };
  return { grade: row.grade, gateStatus: row.gate_status, eventCount: Number(cnt.c) };
}
