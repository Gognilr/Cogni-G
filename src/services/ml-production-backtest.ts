export interface ProductionBacktestTarget {
  validation_mode: string | null;
  validation_available: boolean;
  train_mean_skill_score: number | null;
  previous_value_skill_score: number | null;
  interval_coverage: number | null;
  interval_coverage_threshold: number | null;
  passed: boolean;
  missing: string[];
}

export interface ProductionBacktestAssessment {
  passed: boolean;
  min_interval_coverage: number | null;
  targets: Record<string, ProductionBacktestTarget>;
  missing: string[];
}

function objectOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** D1 is the server-side promotion predicate; it consumes only immutable training receipt metrics and a frozen threshold. */
export function assessProductionBacktest(
  metricsRaw: unknown,
  targetsRaw: unknown,
  minIntervalCoverageRaw: unknown,
): ProductionBacktestAssessment {
  const metrics = objectOf(metricsRaw);
  const status = objectOf(metrics.status);
  const version = objectOf(metrics.version);
  const intervals = objectOf(version.interval_calibration);
  const minCoverage = finite(minIntervalCoverageRaw);
  const missing: string[] = [];
  if (minCoverage === null || minCoverage <= 0 || minCoverage > 1) {
    missing.push('未冻结有效的区间覆盖率下限（须由负责人根据真实回测基线确定，范围为 0 到 1 之间且大于 0）');
  }
  const targets = Array.isArray(targetsRaw)
    ? Array.from(new Set(targetsRaw.map(value => String(value).trim()).filter(Boolean))): [];
  if (targets.length === 0) missing.push('训练收据未声明预测目标，无法逐目标核验 D1 回测');

  const byTarget: Record<string, ProductionBacktestTarget> = {};
  for (const target of targets) {
    const row = objectOf(status[target]);
    const previous = objectOf(row.previous_value_baseline);
    const interval = objectOf(intervals[target]);
    const mode = typeof row.validation_mode === 'string' ? row.validation_mode : null;
    const meanSkill = finite(row.skill_score);
    const previousSkill = finite(previous.skill_score);
    const coverage = finite(interval.empirical_coverage);
    const targetMissing: string[] = [];
    if (mode !== 'time_rolling_batch') targetMissing.push('必须使用按时间滚动且按生产批次隔离的回测');
    if (row.validation_available !== true) targetMissing.push('时间/批次回测不可用');
    if (meanSkill === null || meanSkill <= 0) targetMissing.push('未胜过训练历史均值基准');
    if (previous.available !== true || previousSkill === null || previousSkill <= 0) targetMissing.push('未胜过上一实测值基准');
    if (interval.status !== 'available' || interval.split_mode !== mode || coverage === null || coverage < 0 || coverage > 1) {
      targetMissing.push('缺少同一时间/批次隔离口径下的有效区间覆盖证据');
    } else if (minCoverage !== null && coverage < minCoverage) {
      targetMissing.push('区间覆盖率未达到负责人预先冻结的下限');
    }
    byTarget[target] = {
      validation_mode: mode,
      validation_available: row.validation_available === true,
      train_mean_skill_score: meanSkill,
      previous_value_skill_score: previousSkill,
      interval_coverage: coverage,
      interval_coverage_threshold: minCoverage,
      passed: targetMissing.length === 0 && minCoverage !== null,
      missing: targetMissing,
    };
    for (const reason of targetMissing) missing.push(`${target}：${reason}`);
  }
  return { passed: missing.length === 0, min_interval_coverage: minCoverage, targets: byTarget, missing };
}
