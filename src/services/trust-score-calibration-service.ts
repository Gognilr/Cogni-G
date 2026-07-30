/**
 * V5.5 M3：执行反馈下的 TrustScore 分箱事实报告。
 *
 * TrustScore 是可信度指标而非事件概率；本模块只按已闭环任务分层汇总“严格区间命中”
 * 与专家采纳事实，绝不将命中率解释为概率校准曲线。
 */
export type TrustScoreCalibrationSourceRow = {
  task_id: number;
  production_batch_id?: string | null;
  event_time?: string | null;
  prediction_json: string | null;
  actual_values_json: string | null;
  adopted: number | null;
};

export type TrustScoreCalibrationBin = {
  lower: number;
  upper: number;
  label: string;
  sample_count: number;
  mean_trust_score: number | null;
  outcome_n: number;
  strict_interval_hit_rate: number | null;
  adoption_n: number;
  adoption_rate: number | null;
};

export type TrustScoreCalibrationReport = {
  ok: true;
  available: boolean;
  reason: string | null;
  score_field: 'trust_score';
  score_semantics: 'trust_indicator';
  is_probability_calibration: false;
  outcome_definition: string;
  adoption_definition: string;
  minimum_recommended_sample_count: number;
  adequate_sample_size: boolean;
  scored_task_count: number;
  independent_batch_count: number;
  duplicate_event_count: number;
  time_span_days: number;
  outcome_task_count: number;
  adoption_task_count: number;
  bins: TrustScoreCalibrationBin[];
};

type ParsedPrediction = {
  trust_score: number | null;
  predictions: Array<{ field_code: string; lo: number | null; hi: number | null }>;
};

function finite01(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) && n >= 0 && n <= 1 ? n : null;
}

function finiteNumber(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function parsePrediction(raw: string | null): ParsedPrediction | null {
  if (!raw) return null;
  try {
    const payload = JSON.parse(raw) as Record<string, unknown> | unknown[];
    if (!payload || typeof payload !== 'object') return null;
    const objectPayload = Array.isArray(payload) ? {} : payload as Record<string, unknown>;
    const rawPredictions = Array.isArray(payload)
      ? payload
      : (Array.isArray(objectPayload.predictions) ? objectPayload.predictions : []);
    const predictions: ParsedPrediction['predictions'] = [];
    for (const item of rawPredictions) {
      if (!item || typeof item !== 'object') continue;
      const row = item as Record<string, unknown>;
      const field = typeof row.field_code === 'string' ? row.field_code :
        (typeof row.field_name === 'string' ? row.field_name : '');
      if (!field) continue;
      // q10/q90 与 Conformal conf_lo/conf_hi 都是存档预测产生时的区间事实；
      // 只在下界/上界完整且有限时用于“严格区间命中”。
      const lo = finiteNumber(row.q10 ?? row.conf_lo);
      const hi = finiteNumber(row.q90 ?? row.conf_hi);
      predictions.push({ field_code: field, lo, hi });
    }
    return { trust_score: finite01(objectPayload.trust_score), predictions };
  } catch {
    return null;
  }
}

function parseActualValues(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

/** 纯函数：供 IPC 与独立测试复用。 */
export function buildTrustScoreCalibrationReport(rows: TrustScoreCalibrationSourceRow[]): TrustScoreCalibrationReport {
  const bins: TrustScoreCalibrationBin[] = Array.from({ length: 5 }, (_, index) => ({
    lower: index / 5,
    upper: (index + 1) / 5,
    label: index === 4 ? '0.80–1.00' : `${(index / 5).toFixed(2)}–${((index + 1) / 5).toFixed(2)}`,
    sample_count: 0,
    mean_trust_score: null,
    outcome_n: 0,
    strict_interval_hit_rate: null,
    adoption_n: 0,
    adoption_rate: null,
  }));
  const scoreSums = Array(5).fill(0) as number[];
  const hitSums = Array(5).fill(0) as number[];
  const adoptedSums = Array(5).fill(0) as number[];
  let scoredTaskCount = 0;
  let outcomeTaskCount = 0;
  let adoptionTaskCount = 0;
  let duplicateEventCount = 0;
  const seenEvidence = new Set<string>();
  const independentBatches = new Set<string>();
  const eventTimes: number[] = [];

  const orderedRows = rows.map((row, index) => ({ row, index })).sort((a, b) => {
    const aTime = a.row.event_time ? Date.parse(a.row.event_time) : NaN;
    const bTime = b.row.event_time ? Date.parse(b.row.event_time) : NaN;
    if (Number.isFinite(aTime) && Number.isFinite(bTime) && aTime !== bTime) return bTime - aTime;
    if (Number.isFinite(aTime) !== Number.isFinite(bTime)) return Number.isFinite(bTime) ? 1 : -1;
    return a.index - b.index;
  });
  for (const { row } of orderedRows) {
    const prediction = parsePrediction(row.prediction_json);
    const score = prediction?.trust_score ?? null;
    if (score === null) continue;
    const evidenceKey = row.production_batch_id
      ? `batch:${row.production_batch_id}`
      : `legacy-task:${row.task_id}`;
    if (seenEvidence.has(evidenceKey)) {
      duplicateEventCount++;
      continue;
    }
    seenEvidence.add(evidenceKey);
    if (row.production_batch_id) independentBatches.add(row.production_batch_id);
    const eventTime = row.event_time ? Date.parse(row.event_time) : NaN;
    if (Number.isFinite(eventTime)) eventTimes.push(eventTime);
    const binIndex = Math.min(4, Math.floor(score * 5));
    const bin = bins[binIndex];
    bin.sample_count++;
    scoreSums[binIndex] += score;
    scoredTaskCount++;

    const actuals = parseActualValues(row.actual_values_json);
    if (actuals && prediction) {
      const evaluable = prediction.predictions.filter((p) => {
        const actual = finiteNumber(actuals[p.field_code]);
        return actual !== null && p.lo !== null && p.hi !== null && p.lo <= p.hi;
      });
      if (evaluable.length > 0) {
        const allCovered = evaluable.every((p) => {
          const actual = finiteNumber(actuals[p.field_code])!;
          return actual >= p.lo! && actual <= p.hi!;
        });
        bin.outcome_n++;
        hitSums[binIndex] += allCovered ? 1 : 0;
        outcomeTaskCount++;
      }
    }

    if (row.adopted === 0 || row.adopted === 1) {
      bin.adoption_n++;
      adoptedSums[binIndex] += row.adopted;
      adoptionTaskCount++;
    }
  }

  for (let index = 0; index < bins.length; index++) {
    const bin = bins[index];
    bin.mean_trust_score = bin.sample_count ? Number((scoreSums[index] / bin.sample_count).toFixed(4)) : null;
    bin.strict_interval_hit_rate = bin.outcome_n ? Number((hitSums[index] / bin.outcome_n).toFixed(4)) : null;
    bin.adoption_rate = bin.adoption_n ? Number((adoptedSums[index] / bin.adoption_n).toFixed(4)) : null;
  }

  const available = scoredTaskCount > 0;
  eventTimes.sort((a, b) => a - b);
  const timeSpanDays = eventTimes.length < 2
    ? 0
    : Number(((eventTimes[eventTimes.length - 1] - eventTimes[0]) / 86_400_000).toFixed(3));
  return {
    ok: true,
    available,
    reason: available ? null : '没有同时具备已保存 TrustScore 与执行反馈关联的任务；当前无法生成可信度分箱事实报告',
    score_field: 'trust_score',
    score_semantics: 'trust_indicator',
    is_probability_calibration: false,
    outcome_definition: '严格区间命中：任务内所有具有实测值且具有完整预测区间的目标，均落入其存档预测区间',
    adoption_definition: '专家采纳：该任务至少一条建议为 accepted/partially_accepted；存在专家决策但无采纳时为未采纳',
    minimum_recommended_sample_count: 20,
    adequate_sample_size: outcomeTaskCount >= 20,
    scored_task_count: scoredTaskCount,
    independent_batch_count: independentBatches.size,
    duplicate_event_count: duplicateEventCount,
    time_span_days: timeSpanDays,
    outcome_task_count: outcomeTaskCount,
    adoption_task_count: adoptionTaskCount,
    bins,
  };
}
