/**
 * V6.8 S3-6（复审 F11）：文件建任务默认取**文件末段最近一段稳态时段**作为证据时段。
 *
 * 此前交接把整份文件的时间范围一锅平均：文件里工况变过（升降负荷、切换原料）时，均值描述的是一个不存在的工况。
 * 现在默认从文件最后时刻往前，按 4 小时起逐小时扩到 min(24 小时, 文件时长一半)，取「所有稳态判定关键字段都判为稳态」的最短可用一段；
 * 找不到 / 文件不足 4 小时 / 没有设关键字段 → 退回整份文件，并给出人话提示。使用者可在建任务卡上改为整份文件。
 *
 * 判稳口径与 `historian-import-service.detectSteadyWindows` 一致：Cao–Rhinehart R 统计量判稳，且窗内无 PELT 变点。
 * 选中的只是**证据时段**，不写 steady_state_windows、不冒充已确认的稳态窗（B5 边界不变）。
 * 本模块的选窗函数是纯函数；读库函数只读。时间一律 Date.parse（与配对 / 识别同口径）。
 */
import type Database from 'better-sqlite3';
import { DenseLevelMoments, hasSeparatedLevels, isSteadySeries, peltChangePoints } from './steady-state-detector';

export type EvidenceWindowMode = 'auto' | 'whole_file';
export type EvidenceWindowReason = 'TAIL_STEADY' | 'USER_WHOLE_FILE' | 'FILE_TOO_SHORT' | 'NO_STEADY_KEYS' | 'NO_TAIL_STEADY' | 'KEY_FIELDS_SPARSE';

export interface EvidenceWindowSelection {
  kind: 'tail_steady' | 'whole_file';
  reason: EvidenceWindowReason;
  start: string;
  end: string;
  hours: number;
  key_fields: string[];
  /** 给建任务卡的人话说明 */
  hint: string;
}

export interface SeriesPoint { t: number; at: string; v: number }

export const TAIL_WINDOW_MAX_HOURS = 24;
export const TAIL_WINDOW_MIN_HOURS = 4;
/** Include a fractional final cap so both the pure and paged readers use identical windows. */
export function tailWindowCandidateHours(fileSpanMs: number): number[] {
  const cap = Math.min(TAIL_WINDOW_MAX_HOURS, fileSpanMs / 3_600_000 / 2);
  if (cap < TAIL_WINDOW_MIN_HOURS) return [];
  const hours = Array.from({length: Math.floor(cap) - TAIL_WINDOW_MIN_HOURS + 1}, (_, i) => TAIL_WINDOW_MIN_HOURS + i);
  if (cap > Math.floor(cap)) hours.push(cap);
  return hours;
}

/** 每个关键字段在窗内至少要有这么多点才判（少于则这一档窗长不算稳态，不放宽） */
export const TAIL_WINDOW_MIN_POINTS = 10;
/**
 * R 和 PELT 最多检查 600 个等时长桶；另用原始点复核双平台，避免桶内台阶被均值抹平。
 * S3-6 独立复核 F1：1 秒一点的文件不降采样时 PELT 近 O(n²)，10 个关键字段 × 12 小时要 30 多秒，
 * 打开建任务卡 / 切换方式 / 提交都卡主进程。点数下限（TAIL_WINDOW_MIN_POINTS）仍按原始点数判。
 */
export const STEADY_CHECK_MAX_POINTS = 600;

export interface EvidenceWindowSummaryField {
  fieldCode: string;
  lastAt: string;
  lastT: number;
  firstT?: number;
  count?: number;
}
export interface EvidenceWindowSummaryCandidate {
  hours: number;
  rawCounts: Record<string, number>;
  bucketSums: Record<string, number[]>;
  bucketCounts: Record<string, number[]>;
  rawValues: Record<string, number[]>;
  denseMoments?: Map<string, DenseLevelMoments>;
  minPoint: SeriesPoint | null;
  maxPoint: SeriesPoint | null;
}
/** Evaluate a paged two-pass summary using the same thresholds and detector as selectEvidenceWindow. */
export function selectEvidenceWindowFromSummaries(args: {
  mode: EvidenceWindowMode; fileStart: SeriesPoint | null; fileEnd: SeriesPoint | null;
  fields: EvidenceWindowSummaryField[]; steadyKeyFields: readonly string[];
  candidates: EvidenceWindowSummaryCandidate[];
  replayDense?: (visit: (field: string, item: SeriesPoint) => void) => void;
}): EvidenceWindowSelection | null {
  const { fileStart, fileEnd } = args;
  if (!fileStart || !fileEnd) return null;
  const keys = args.steadyKeyFields.filter(code => args.fields.some(field => field.fieldCode === code)).sort();
  if (args.mode === 'whole_file') return { kind: 'whole_file', reason: 'USER_WHOLE_FILE', start: fileStart.at, end: fileEnd.at,
    hours: (fileEnd.t - fileStart.t) / HOUR, key_fields: keys, hint: HINTS.USER_WHOLE_FILE };
  if (keys.length === 0) return { kind: 'whole_file', reason: 'NO_STEADY_KEYS', start: fileStart.at, end: fileEnd.at,
    hours: (fileEnd.t - fileStart.t) / HOUR, key_fields: keys, hint: HINTS.NO_STEADY_KEYS };
  const tailEnd = keys.reduce((latest, code) => Math.max(latest, args.fields.find(field => field.fieldCode === code)!.lastT), -Infinity);
  if (fileEnd.t - fileStart.t < TAIL_WINDOW_MIN_HOURS * HOUR) return { kind: 'whole_file', reason: 'FILE_TOO_SHORT', start: fileStart.at, end: fileEnd.at,
    hours: (fileEnd.t - fileStart.t) / HOUR, key_fields: keys, hint: HINTS.FILE_TOO_SHORT };
  let sparseAtShortest = false;
  const maxHours=Math.min(TAIL_WINDOW_MAX_HOURS,(fileEnd.t-fileStart.t)/HOUR/2);
  let unverified = false;
  // 仅当密集候选通过原分桶门后，按需一次回读；所有窗和字段共享同一遍分页。
  const checks = new Map<EvidenceWindowSummaryCandidate, Map<string, ReturnType<DenseLevelMoments['replay']>>>();
  function rawClear(candidate: EvidenceWindowSummaryCandidate, field: string): boolean {
    const n = candidate.rawCounts[field];
    const raw = candidate.rawValues[field];
    if (raw?.length === n) return raw.every(Number.isFinite) && !hasSeparatedLevels(raw);
    if (!checks.size && args.replayDense) {
      for (const c of args.candidates) {
        const byField = new Map<string, ReturnType<DenseLevelMoments['replay']>>();
        for (const [code, moments] of c.denseMoments ?? []) {
          if (c.rawCounts[code] > STEADY_CHECK_MAX_POINTS) byField.set(code, moments.replay(c.rawCounts[code]));
        }
        checks.set(c, byField);
      }
      args.replayDense((code, item) => {
        if (item.t > tailEnd) return;
        for (const [c, byField] of checks) {
          if (item.t >= tailEnd - c.hours * HOUR) byField.get(code)?.visit(item.v);
        }
      });
    }
    const result = checks.get(candidate)?.get(field)?.verdict() ?? 'unknown';
    if (result === 'unknown') unverified = true;
    return result === 'clear';
  }
  for (const candidate of [...args.candidates].sort((a,b)=>a.hours-b.hours)) {
    const hours = candidate.hours;
    if (hours>maxHours) continue;
    if (tailEnd - hours * HOUR < fileStart.t) continue;
    const steady = keys.every(code => {
      const rawCount = candidate.rawCounts[code] ?? 0;
      if (rawCount < TAIL_WINDOW_MIN_POINTS) { if (hours === TAIL_WINDOW_MIN_HOURS) sparseAtShortest = true; return false; }
      const sums = candidate.bucketSums[code] ?? [];
      const counts = candidate.bucketCounts[code] ?? [];
      const values: number[] = [];
      if (rawCount <= STEADY_CHECK_MAX_POINTS) {
        if (candidate.rawValues[code]?.length !== rawCount) { unverified = true; return false; }
        values.push(...(candidate.rawValues[code] ?? []));
      } else {
        for (let i = 0; i < sums.length; i++) if (counts[i] > 0) values.push(sums[i] / counts[i]);
      }
      return isSteadySeries(values).steady && peltChangePoints(values).length === 0 &&
        (rawCount <= STEADY_CHECK_MAX_POINTS || rawClear(candidate, code));
    });
    if (steady && candidate.minPoint && candidate.maxPoint) return { kind: 'tail_steady', reason: 'TAIL_STEADY', start: candidate.minPoint.at,
      end: candidate.maxPoint.at, hours, key_fields: keys, hint: HINTS.TAIL_STEADY };
  }
  const reason = sparseAtShortest ? 'KEY_FIELDS_SPARSE' : 'NO_TAIL_STEADY';
  const interval=Math.max(0,...args.fields.filter(field=>keys.includes(field.fieldCode)).map(field=>field.count && field.count>1 && field.firstT!==undefined ? (field.lastT-field.firstT)/(field.count-1) : 0));
  return { kind: 'whole_file', reason, start: fileStart.at, end: fileEnd.at, hours: (fileEnd.t - fileStart.t) / HOUR, key_fields: keys, hint: unverified ? '密集采样的原始读数无法复核，不能确认末段稳态，已按整份文件汇总。' :
      reason==='KEY_FIELDS_SPARSE'?sparseHint(interval,maxHours):HINTS[reason] };
}

const HOUR = 3_600_000;

const HINTS: Record<EvidenceWindowReason, string> = {
  TAIL_STEADY: '已取文件末段最近一段稳态时段的数据汇总；如需按整份文件汇总，可改为整份文件。',
  USER_WHOLE_FILE: '已按整份文件的时间范围汇总。',
  FILE_TOO_SHORT: '文件时长不足 4 小时，已按整份文件汇总。',
  NO_STEADY_KEYS: '这份文件里没有设置稳态判定关键字段的测点，已按整份文件汇总（可在「工艺组态 → 字典管理」勾选关键字段）。',
  NO_TAIL_STEADY: '文件内工况有明显变化，末段找不到 4 小时以上的稳态时段，已按整份文件汇总。',
  KEY_FIELDS_SPARSE: '稳态判定关键字段在可用末段的数据点太少（不足 10 个），无法判断是否稳定，已按整份文件汇总。',
};

function sparseHint(intervalMs:number,maxHours:number): string {
  return HINTS.KEY_FIELDS_SPARSE+`平均采样间隔约 ${Math.round(intervalMs/HOUR*1000)/1000} 小时，需要至少 ${TAIL_WINDOW_MIN_POINTS} 个点；可用末段上限 ${Math.round(maxHours*1000)/1000} 小时。`;
}

function wholeFile(series: Record<string, SeriesPoint[]>, reason: EvidenceWindowReason, keyFields: string[]): EvidenceWindowSelection | null {
  const all = Object.values(series).flat();
  if (all.length === 0) return null;
  let first = all[0];
  let last = all[0];
  for (const p of all) { if (p.t < first.t) first = p; if (p.t > last.t) last = p; }
  return { kind: 'whole_file', reason, start: first.at, end: last.at, hours: (last.t - first.t) / HOUR, key_fields: keyFields, hint: HINTS[reason] };
}

/**
 * 纯函数：给定各字段时间序列与稳态关键字段，选证据时段。
 * mode='whole_file' → 整份文件（USER_WHOLE_FILE）；没有任何样本 → null。
 */
export function selectEvidenceWindow(
  series: Record<string, SeriesPoint[]>,
  steadyKeyFields: readonly string[],
  mode: EvidenceWindowMode = 'auto',
): EvidenceWindowSelection | null {
  const keys = steadyKeyFields.filter(code => (series[code] || []).length > 0).sort();
  if (mode === 'whole_file') return wholeFile(series, 'USER_WHOLE_FILE', keys);
  if (keys.length === 0) return wholeFile(series, 'NO_STEADY_KEYS', keys);
  const all = Object.values(series).flat();
  if (all.length === 0) return null;
  // 单次循环求极值：不得用 Math.min(...arr) 展开——样本超过约 12.5 万点即超出 V8 参数上限抛 RangeError
  // （20 测点 × 1 分钟 × 5 天就会撞上，S3-6 复核 R1）。
  let fileStart = Infinity;
  let fileEnd = -Infinity;
  for (const p of all) { if (p.t < fileStart) fileStart = p.t; if (p.t > fileEnd) fileEnd = p.t; }
  if (fileEnd - fileStart < TAIL_WINDOW_MIN_HOURS * HOUR) return wholeFile(series, 'FILE_TOO_SHORT', keys);
  let tailEnd = -Infinity;
  for (const code of keys) tailEnd = Math.max(tailEnd, series[code][series[code].length - 1].t);
  let sparseAtShortest = false;   // 最短一档里有关键字段点数不足：原因是数据太稀，不是工况变化
  const maxHours=Math.min(TAIL_WINDOW_MAX_HOURS,(fileEnd-fileStart)/HOUR/2);
  for (const hours of tailWindowCandidateHours(fileEnd - fileStart)) {
    const from = tailEnd - hours * HOUR;
    if (from < fileStart) continue;   // 文件不够这么长：试更短的
    const steady = keys.every(code => {
      const points = series[code].filter(p => p.t >= from && p.t <= tailEnd);
      if (points.length < TAIL_WINDOW_MIN_POINTS) {
        if (hours === TAIL_WINDOW_MIN_HOURS) sparseAtShortest = true;
        return false;
      }
      const values = bucketMeans(points, from, tailEnd, STEADY_CHECK_MAX_POINTS);
      if (!isSteadySeries(values).steady) return false;
      if (peltChangePoints(values).length) return false;
      // 桶均值可能抹平桶内的短平台；原值只线性检查，不跑全量 PELT。
      if (points.length <= STEADY_CHECK_MAX_POINTS) return true;
      const moments = new DenseLevelMoments();
      for (const p of points) moments.add(p.v);
      const check = moments.replay(points.length);
      for (const p of points) check.visit(p.v);
      return check.verdict() === 'clear';
    });
    if (steady) {
      const inWindow = all.filter(p => p.t >= from && p.t <= tailEnd);
      const startPoint = inWindow.reduce((a, b) => (b.t < a.t ? b : a), inWindow[0]);
      const endPoint = inWindow.reduce((a, b) => (b.t > a.t ? b : a), inWindow[0]);
      return { kind: 'tail_steady', reason: 'TAIL_STEADY', start: startPoint.at, end: endPoint.at, hours, key_fields: keys, hint: HINTS.TAIL_STEADY };
    }
  }
  const fallback=wholeFile(series, sparseAtShortest ? 'KEY_FIELDS_SPARSE' : 'NO_TAIL_STEADY', keys);
  if(fallback && sparseAtShortest) fallback.hint=sparseHint(Math.max(...keys.map(code=>{const list=series[code];return list.length>1?(list[list.length-1].t-list[0].t)/(list.length-1):0;})),maxHours);
  return fallback;
}

/** 等时长分桶取均值，桶数 ≤ max；点数不超过 max 时原样返回（不改变现有口径）。 */
function bucketMeans(points: SeriesPoint[], from: number, to: number, max: number): number[] {
  if (points.length <= max) return points.map(p => p.v);
  const width = (to - from) / max;
  const sums = new Array<number>(max).fill(0);
  const counts = new Array<number>(max).fill(0);
  for (const p of points) {
    const i = Math.min(max - 1, Math.max(0, Math.floor((p.t - from) / width)));
    sums[i] += p.v;
    counts[i] += 1;
  }
  const out: number[] = [];
  for (let i = 0; i < max; i++) if (counts[i] > 0) out.push(sums[i] / counts[i]);
  return out;
}

/**
 * 所选时段内一个样本都没有的字段——汇总只取所选时段，这些字段不会进任务（S3-6 复核 R2：此前静默丢弃）。
 * 整份文件时恒为空。时间口径与汇总一致（Date.parse，闭区间）。
 */
export function fieldsOutsideWindow(series: Record<string, SeriesPoint[]>, selection: EvidenceWindowSelection): string[] {
  if (selection.kind !== 'tail_steady') return [];
  const from = Date.parse(selection.start);
  const to = Date.parse(selection.end);
  return Object.keys(series).filter(code => !series[code].some(p => p.t >= from && p.t <= to)).sort();
}

/** 该工艺（含无归属的共享字段）里勾了 is_steady_key 的字段。 */
export function steadyKeyFieldsFor(db: Database.Database, processCode: string): string[] {
  return (db.prepare(`SELECT field_code FROM field_dictionary
    WHERE is_steady_key=1 AND (process_code=? OR process_code IS NULL) ORDER BY field_code`).all(processCode) as Array<{ field_code: string }>)
    .map(row => row.field_code);
}

/** 建任务卡用的趋势条：取第一个关键字段（没有则取样本最多的字段），等间隔抽 ≤60 点，标出是否在所选时段内。 */
export function trendForCard(series: Record<string, SeriesPoint[]>, selection: EvidenceWindowSelection, maxPoints = 60): {
  field_code: string | null; points: Array<{ v: number; in_window: boolean }>;
} {
  const code = selection.key_fields[0]
    || Object.keys(series).sort((a, b) => series[b].length - series[a].length)[0]
    || null;
  if (!code) return { field_code: null, points: [] };
  const list = series[code];
  const step = Math.max(1, Math.ceil(list.length / maxPoints));
  const from = Date.parse(selection.start);
  const to = Date.parse(selection.end);
  const points: Array<{ v: number; in_window: boolean }> = [];
  for (let i = 0; i < list.length; i += step) points.push({ v: list[i].v, in_window: list[i].t >= from && list[i].t <= to });
  return { field_code: code, points };
}
