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

// Historical summaries may omit these descriptors. An explicit contradiction
// is not equivalent to an absent descriptor; never coerce counts or flags.
function claims(row: Record<string, unknown>, key: string, expected: unknown): boolean {
  return !Object.prototype.hasOwnProperty.call(row, key) || row[key] === expected;
}

function validCount(row: Record<string, unknown>, key: string): boolean {
  if (!Object.prototype.hasOwnProperty.call(row,key)) return true;
  const count = row[key];
  return typeof count === 'number' && Number.isSafeInteger(count) && count > 0;
}

/** D1 is the server-side promotion predicate; it consumes only immutable training receipt metrics and a frozen threshold. */
export function assessProductionBacktest(
  metricsRaw: unknown,
  targetsRaw: unknown,
  minIntervalCoverageRaw: unknown,
  scope?: { registeredTargets: unknown },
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
  // Do not turn a partial declaration into a smaller, apparently successful model.
  // A three-argument call evaluates an isolated receipt; product callers must
  // also supply the independently frozen declaration, even if it is missing.
  const validCode = (value: unknown): value is string =>
    typeof value === 'string' && value.length > 0 && value === value.trim();
  const targets: string[] = Array.isArray(targetsRaw)
    ? Array.from(new Set<string>(targetsRaw.filter(validCode))) : [];
  const targetSet = new Set(targets);
  const sameTargets = (raw: unknown): boolean => Array.isArray(raw)
    && raw.length === targets.length && new Set(raw).size === targets.length
    && raw.every(value => validCode(value) && targetSet.has(value));
  if (targets.length === 0) missing.push('训练收据未声明预测目标，无法逐目标核验 D1 回测');
  if (!sameTargets(targetsRaw)) missing.push('训练目标有缺项、重复或无效字段');
  if (scope && !sameTargets(scope.registeredTargets)) missing.push('预登记与训练目标不一致');
  if (version.target_count !== undefined && version.target_count !== targets.length) {
    missing.push('版本声明的目标数量与训练目标不一致');
  }
  if ([...Object.keys(status), ...Object.keys(intervals)].some(key => !targetSet.has(key))) {
    missing.push('指标或校准证据包含未声明的目标');
  }
  const commonFailures = [...missing];

  const byTarget: Record<string, ProductionBacktestTarget> = Object.create(null);
  for (const target of targets) {
    const row = objectOf(Object.prototype.hasOwnProperty.call(status, target) ? status[target] : null);
    const previous = objectOf(row.previous_value_baseline);
    const interval = objectOf(Object.prototype.hasOwnProperty.call(intervals, target) ? intervals[target] : null);
    const mode = typeof row.validation_mode === 'string' ? row.validation_mode : null;
    const meanDeclared = claims(objectOf(row.baseline),'kind','train_mean');
    const previousDeclared = claims(previous,'kind','previous_observed_value') &&
      claims(previous,'forecast_horizon','one_step_ahead');
    const calibrationDeclared = claims(interval,'calibrated',true) &&
      validCount(interval,'calibration_n') && validCount(interval,'evaluation_n');
    const meanSkill = meanDeclared ? finite(row.skill_score) : null;
    const previousSkill = previousDeclared ? finite(previous.skill_score) : null;
    const coverage = calibrationDeclared ? finite(interval.empirical_coverage) : null;
    const targetMissing: string[] = [];
    if (mode !== 'time_rolling_batch') targetMissing.push('必须使用按时间滚动且按生产批次隔离的回测');
    if (version.validation_mode !== undefined && version.validation_mode !== mode) {
      targetMissing.push('训练版本与目标回测口径不一致');
    }
    if (row.validation_available !== true) targetMissing.push('时间/批次回测不可用');
    if (!meanDeclared) targetMissing.push('训练历史均值基准类型不符');
    else if (meanSkill === null || meanSkill <= 0 || meanSkill > 1) targetMissing.push('未胜过训练历史均值基准');
    if (!previousDeclared) targetMissing.push('上一实测值基准类型或预测步长不符');
    else if (previous.available !== true || previousSkill === null || previousSkill <= 0 || previousSkill > 1) targetMissing.push('未胜过上一实测值基准');
    if (!calibrationDeclared) targetMissing.push('区间未校准或校准、评估样本数无效');
    else if (interval.status !== 'available' || interval.split_mode !== mode || coverage === null || coverage < 0 || coverage > 1) {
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
      passed: targetMissing.length === 0 && commonFailures.length === 0,
      missing: [...commonFailures, ...targetMissing],
    };
    for (const reason of targetMissing) missing.push(`${target}：${reason}`);
  }
  return { passed: missing.length === 0, min_interval_coverage: minCoverage, targets: byTarget, missing };
}
