/**
 * scaleup_runs 结果 JSON 的轻量落库断言。
 *
 * 仅校验会被既有下游消费方直接读取的最小关键键；允许业务后续附加字段，
 * 也不用于历史行的读取或修复。
 */
export type ScaleupResultJsonKind = 'predict_json' | 'risk_json' | 'econ_json' | 'actual_json' | 'mechanism_json';

const KIND_LABEL: Record<ScaleupResultJsonKind, string> = {
  predict_json: '预测 JSON',
  risk_json: '风险 JSON',
  econ_json: '经济性 JSON',
  actual_json: '实测 JSON',
  mechanism_json: '机理校核 JSON',
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requireKeys(kind: ScaleupResultJsonKind, value: Record<string, unknown>, keys: readonly string[], path = ''): void {
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) {
      const fullKey = path ? `${path}.${key}` : key;
      throw new Error(`scaleup_runs ${KIND_LABEL[kind]}缺少关键键：${fullKey}`);
    }
  }
}

/**
 * 在写入 scaleup_runs 前断言结果 JSON 的最小结构。
 *
 * 此函数刻意不做类型/数值范围校验：上游服务已有自己的业务校验，
 * 此处只阻断关键键缺失造成的下游读取崩溃或静默错值。
 */
export function assertScaleupResultJson(kind: ScaleupResultJsonKind, value: unknown): void {
  if (kind === 'mechanism_json') {
    if (!Array.isArray(value)) {
      throw new Error(`scaleup_runs ${KIND_LABEL[kind]}必须是数组`);
    }
    for (let index = 0; index < value.length; index += 1) {
      const item = value[index];
      if (!isPlainObject(item)) {
        throw new Error(`scaleup_runs ${KIND_LABEL[kind]}缺少关键键：${index}`);
      }
      requireKeys(kind, item, ['name', 'passed', 'criterion', 'severity', 'description'], String(index));
    }
    return;
  }
  if (!isPlainObject(value)) {
    throw new Error(`scaleup_runs ${KIND_LABEL[kind]}必须是对象`);
  }

  if (kind === 'predict_json') {
    const fields = Object.entries(value);
    if (fields.length === 0) throw new Error('scaleup_runs 预测 JSON缺少关键键：至少一个目标字段');
    for (const [fieldCode, prediction] of fields) {
      if (!isPlainObject(prediction)) {
        throw new Error(`scaleup_runs 预测 JSON缺少关键键：${fieldCode}.mean`);
      }
      requireKeys(kind, prediction, ['mean', 'ci_low', 'ci_high'], fieldCode);
    }
    return;
  }

  if (kind === 'risk_json') {
    requireKeys(kind, value, ['run_id', 'risk_screening_index', 'risk_screening_method', 'calibrated', 'target_boundary_risks', 'equipment_risks', 'warnings']);
    return;
  }

  if (kind === 'econ_json') {
    requireKeys(kind, value, ['run_id', 'calc', 'vsCurrentMargin', 'roi', 'paybackHint', 'warnings']);
    if (!isPlainObject(value['calc'])) {
      throw new Error('scaleup_runs 经济性 JSON缺少关键键：calc');
    }
    requireKeys(kind, value['calc'], ['currency', 'gross_margin', 'product_revenue', 'raw_cost', 'energy_cost'], 'calc');
    return;
  }

  const fields = Object.entries(value);
  if (fields.length === 0) throw new Error('scaleup_runs 实测 JSON缺少关键键：至少一个字段');
  for (const [fieldCode, actual] of fields) {
    if (!isPlainObject(actual)) {
      throw new Error(`scaleup_runs 实测 JSON缺少关键键：${fieldCode}.value`);
    }
    requireKeys(kind, actual, ['value'], fieldCode);
  }
}
