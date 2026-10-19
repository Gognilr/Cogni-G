/**
 * V6.1 M9 · 稳态窗任务特征契约（window_feature_schema）唯一权威定义。
 *
 * 背景（F-54/F-56/PLAN §8.7-8.8，逐条读源码核实）：
 *   - 训练侧 historian 配对/稳态窗入池装配 `field`（mean）+ `field__std`（std）两列；
 *   - 预测侧 `_extract_feature_row` 只取 actual/value 与 T-2/T-1 导数，从不产出 `__std`；
 *   - 稳态窗任务落表把 std 写进 `task_process_metric_values.fluctuation_value`，
 *     但任务训练特征（buildFeatureContextForTask）与预测特征此前都不读该列。
 *   三侧各写各的，训练有 `__std` 而预测静默中位数补齐——结果不能宣称等价预测。
 *
 * 本模块是 TS 侧唯一事实来源；Python 镜像 `ml/engines/window_feature_schema.py`
 * 必须与本文件逐字同构（专项 TC61-WINFEAT-001/012 以哈希与注册表深比对钉死）。
 *
 * 版本纪律：
 *   - 改任何条目（含启用位、后缀、缺失策略）必须升版本号（winfeat.v2…），
 *     不得在原地改定义后沿用旧版本号——哈希会变，迁移守卫会 loud fail。
 *   - 模型工件（model_meta.json）、训练快照、稳态窗任务均记录本哈希；
 *     预测运行时模型哈希与运行时不一致 → 结构化 blocker，不得静默对齐。
 */

// ─────────────────────────────────────────────────────────────────────────────
// 类型
// ─────────────────────────────────────────────────────────────────────────────

/** 缺失策略：median_fill_report=中位数填充并如实上报；report_degraded=填充且显式降级标记；declared_off=v1 未启用（保留位）。 */
export type WindowFeatureMissingPolicy = 'median_fill_report' | 'report_degraded' | 'declared_off';

export interface WindowFeatureSchemaEntry {
  /** 条目 ID（稳定标识，如 'window.std'）。 */
  id: string;
  /** 家族：window_stat=稳态窗统计；derivative=时序导数；cycle=周期轨迹；scalar=标量上下文。 */
  family: 'window_stat' | 'derivative' | 'cycle' | 'scalar';
  /** 逐字段后缀（'' = 基础均值/实测值特征）；标量条目为 null。 */
  suffix: string | null;
  /** 标量字面特征键（如 dq_flag_count）；逐字段条目为 null。 */
  literal_key: string | null;
  /** v1 是否启用（禁用的条目是已声明保留位，不产生/不消费）。 */
  enabled: boolean;
  /** 事实来源（数据列/派生公式描述）。 */
  source: string;
  /** 任务值表落点（仅 window_stat 家族；source/sink/sample 路由 v1 不落 std——见 note）。 */
  task_column: string | null;
  missing_policy: WindowFeatureMissingPolicy;
  note: string;
}

export interface WindowFeatureSchemaDefinition {
  schema_id: 'window_feature_schema';
  version: string;
  entries: WindowFeatureSchemaEntry[];
}

// ─────────────────────────────────────────────────────────────────────────────
// v1 定义（数组顺序固定——规范化 JSON 与哈希依赖该顺序，追加新条目只能升版本）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * v1 定版（**冻结，不得再改**）。迁移 v68 把它的规范化 JSON 与哈希种进
 * `ml_window_feature_schemas`，并在每次迁移时逐字节复验——原地改 v1 会让所有存量库炸在迁移上。
 */
export const WINDOW_FEATURE_SCHEMA_V1_VERSION = 'winfeat.v1';

export const WINDOW_FEATURE_SCHEMA_V1: WindowFeatureSchemaDefinition = {
  schema_id: 'window_feature_schema',
  version: WINDOW_FEATURE_SCHEMA_V1_VERSION,
  entries: [
    {
      id: 'window.mean',
      family: 'window_stat',
      suffix: '',
      literal_key: null,
      enabled: true,
      source: 'steady_state_windows.stats_json.{field}.mean',
      task_column: 'actual_value,current_value,average_value',
      missing_policy: 'median_fill_report',
      note: '窗均值是基础特征：特征键 = field_code 本体。任务落表 actual/current/average 三列同值。',
    },
    {
      id: 'window.std',
      family: 'window_stat',
      suffix: '__std',
      literal_key: null,
      enabled: true,
      source: 'steady_state_windows.stats_json.{field}.std',
      task_column: 'fluctuation_value',
      missing_policy: 'report_degraded',
      note: 'M9 核心修复点：训练样本与任务值表均有 std，预测侧必须读 fluctuation_value 产出 ' +
        'field__std；模型含该列而输入缺失 → 显式降级，不得静默中位数补齐后宣称等价。' +
        'v1 仅在工艺参数路由落 std；source/sink/sample 路由的任务值表无此列，属已声明保留缺口。',
    },
    {
      id: 'window.slope',
      family: 'window_stat',
      suffix: '__slope',
      literal_key: null,
      enabled: false,
      source: 'steady_state_windows.stats_json.{field}.slope',
      task_column: null,
      missing_policy: 'declared_off',
      note: 'v1 保留位：stats_json 有 slope 但任务值表无列、训练/预测均不消费。启用须升版本。',
    },
    {
      id: 'window.min',
      family: 'window_stat',
      suffix: '__min',
      literal_key: null,
      enabled: false,
      source: 'steady_state_windows.stats_json（v1 未计算）',
      task_column: null,
      missing_policy: 'declared_off',
      note: 'v1 保留位：FieldWindowStats 尚无 min/max，声明不等于可用。',
    },
    {
      id: 'window.max',
      family: 'window_stat',
      suffix: '__max',
      literal_key: null,
      enabled: false,
      source: 'steady_state_windows.stats_json（v1 未计算）',
      task_column: null,
      missing_policy: 'declared_off',
      note: 'v1 保留位：同 window.min。',
    },
    {
      id: 'window.n',
      family: 'window_stat',
      suffix: '__n',
      literal_key: null,
      enabled: false,
      source: 'steady_state_windows.stats_json.{field}.n',
      task_column: null,
      missing_policy: 'declared_off',
      note: 'v1 保留位：窗内点数，密度证据而非模型特征。',
    },
    {
      id: 'deriv.rate',
      family: 'derivative',
      suffix: '__rate',
      literal_key: null,
      enabled: true,
      source: '(t0 - t1) / dt；t0=current_value（缺省回退 actual_value），dt=sample_interval_mins（缺省回退 120）',
      task_column: null,
      missing_policy: 'median_fill_report',
      note: 'P6-1 既有契约：TS computeProcessDerivativeFeatures 与 Python _compute_derivative_features 同公式。',
    },
    {
      id: 'deriv.accel',
      family: 'derivative',
      suffix: '__accel',
      literal_key: null,
      enabled: true,
      source: '(t0 - 2*t1 + t2) / dt^2（需 T-2 存在）',
      task_column: null,
      missing_policy: 'median_fill_report',
      note: 'P6-1 既有契约。',
    },
    {
      id: 'deriv.dev',
      family: 'derivative',
      suffix: '__dev',
      literal_key: null,
      enabled: true,
      source: 'setpoint_value - actual_value（两者齐备才产出）',
      task_column: null,
      missing_policy: 'median_fill_report',
      note: 'P6-1 既有契约：设定值偏差。',
    },
    {
      id: 'cycle.max',
      family: 'cycle',
      suffix: '__cyc_max',
      literal_key: null,
      enabled: true,
      source: 'cycle_features.features_json.max',
      task_column: null,
      missing_policy: 'median_fill_report',
      note: 'P0-D2 既有契约：周期轨迹五列，三方逐字对齐。',
    },
    {
      id: 'cycle.min',
      family: 'cycle',
      suffix: '__cyc_min',
      literal_key: null,
      enabled: true,
      source: 'cycle_features.features_json.min',
      task_column: null,
      missing_policy: 'median_fill_report',
      note: 'P0-D2 既有契约。',
    },
    {
      id: 'cycle.mean',
      family: 'cycle',
      suffix: '__cyc_mean',
      literal_key: null,
      enabled: true,
      source: 'cycle_features.features_json.mean',
      task_column: null,
      missing_policy: 'median_fill_report',
      note: 'P0-D2 既有契约。',
    },
    {
      id: 'cycle.rise_rate',
      family: 'cycle',
      suffix: '__cyc_rise_rate',
      literal_key: null,
      enabled: true,
      source: 'cycle_features.features_json.rise_rate',
      task_column: null,
      missing_policy: 'median_fill_report',
      note: 'P0-D2 既有契约。',
    },
    {
      id: 'cycle.integral',
      family: 'cycle',
      suffix: '__cyc_integral',
      literal_key: null,
      enabled: true,
      source: 'cycle_features.features_json.integral',
      task_column: null,
      missing_policy: 'median_fill_report',
      note: 'P0-D2 既有契约。',
    },
    {
      id: 'scalar.dq_flag_count',
      family: 'scalar',
      suffix: null,
      literal_key: 'dq_flag_count',
      enabled: true,
      source: 'task_data_quality_flags 行数 / 上下文 data_quality.flags 长度',
      task_column: null,
      missing_policy: 'median_fill_report',
      note: '人工录入可信度特征，训练/预测同键。',
    },
    {
      id: 'scalar.cycle_phase_hours',
      family: 'scalar',
      suffix: null,
      literal_key: 'cycle_phase_hours',
      enabled: true,
      source: 'cycleRepository.getCycleContext',
      task_column: null,
      missing_policy: 'median_fill_report',
      note: 'P0-A3 工况相位特征。',
    },
    {
      id: 'scalar.run_length_days',
      family: 'scalar',
      suffix: null,
      literal_key: 'run_length_days',
      enabled: true,
      source: 'cycleRepository.getCycleContext',
      task_column: null,
      missing_policy: 'median_fill_report',
      note: 'P0-A3 运行时长特征。',
    },
  ],
};

// ─────────────────────────────────────────────────────────────────────────────
// 规范化与哈希（与 Python 镜像必须字节级一致）
// 规则：对象键递归字典序；数组保持声明顺序；无空白；只含 string/boolean/null。
//   JSON.stringify(sortedObj) 与 json.dumps(sort_keys=True, separators=(',',':'),
//   ensure_ascii=False) 对该子集产出同一字节串——专项以固定哈希钉死两端。
// ─────────────────────────────────────────────────────────────────────────────

type JsonValue = string | number | boolean | null | JsonValue[] | { [k: string]: JsonValue };

function sortKeysDeep(v: JsonValue): JsonValue {
  if (Array.isArray(v)) return v.map(sortKeysDeep);
  if (v !== null && typeof v === 'object') {
    const out: { [k: string]: JsonValue } = {};
    for (const k of Object.keys(v).sort()) out[k] = sortKeysDeep(v[k]);
    return out;
  }
  return v;
}

export function canonicalizeWindowFeatureSchema(def: WindowFeatureSchemaDefinition): string {
  return JSON.stringify(sortKeysDeep(def as unknown as JsonValue));
}

export function computeWindowFeatureSchemaHash(canonicalJson: string): string {
  // 延迟 require，避免在纯渲染/脚本环境加载 crypto 失败（本模块主进程与 Python 对齐校验专用）。
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { createHash } = require('crypto') as typeof import('crypto');
  return createHash('sha256').update(canonicalJson, 'utf8').digest('hex');
}

export const WINDOW_FEATURE_SCHEMA_V1_JSON = canonicalizeWindowFeatureSchema(WINDOW_FEATURE_SCHEMA_V1);
export const WINDOW_FEATURE_SCHEMA_V1_HASH = computeWindowFeatureSchemaHash(WINDOW_FEATURE_SCHEMA_V1_JSON);

// ─────────────────────────────────────────────────────────────────────────────
// v2 定义（V6.7 J30）
// ─────────────────────────────────────────────────────────────────────────────
/**
 * V6.7 J30 · winfeat.v2：**特征取值口径按样本类型分开声明**。
 *
 * v1 把 `{field}` / `{field}__std` 的来源一律写成"整窗统计"
 * （`steady_state_windows.stats_json`）。化验配对样本照此执行的后果是：
 * 同一个稳态窗内的每条化验值各生成一行，而特征全部取整窗均值 ⇒ **同窗上千行特征逐位相同**，
 * 模型只能学出常数（首客真机 11 个目标 R² 全部 ≈ −0.001），有效样本量实为窗数，
 * 而随机 K 折还会把同窗样本切进不同折。
 *
 * v2 把两类样本的口径分开写清楚，并让化验配对样本执行 `quality_lag_configs` 那条
 * **早就存在、却从未被训练装配执行**的契约：
 *   · 稳态窗样本（`confirmWindows('ml_pool')`）：整窗统计——该窗整体工况对该窗整体质量，口径自洽；
 *   · 化验配对样本（`pairLabelsWithFeatures`）：**该化验值对应的工况时段**统计——
 *     时段 = [采样时刻 − lag_minutes_max, 采样时刻 − lag_minutes_min]，按 `aggregation` 聚合。
 *
 * 同时把 std 的缺失口径写实：时段内点数 < 2 时**不产出** `__std`（一个点没有波动可言，
 * 写 0 是编造"该时段很稳"），由既有 `report_degraded` 策略显式降级。
 *
 * 为什么必须升版本而不是原地改 v1：同名特征列换语义、而契约文本不变，等于骗过所有
 * 下游一致性检查（模型工件、训练快照、稳态窗任务、预测运行时比对都按哈希认口径）。
 * 升版后用 v1 训出来的模型会在预测时被判契约不一致——**这是对的**，它们正是用重复特征训的。
 */
export const WINDOW_FEATURE_SCHEMA_VERSION = 'winfeat.v2';

// 冻结的 winfeat.v2 契约文本保留历史来源标签以保持模型哈希；当前读取实现经统一字段读口。
const V2_SOURCE_MEAN = 'steady_state_windows.stats_json.{field}.mean（稳态窗样本）'
  + ' | historian_samples 在 [label_sampled_at − lag_max, label_sampled_at − lag_min] 内按'
  + ' quality_lag_configs.aggregation 聚合（化验配对样本）';
const V2_SOURCE_STD = 'steady_state_windows.stats_json.{field}.std（稳态窗样本）'
  + ' | historian_samples 在 [label_sampled_at − lag_max, label_sampled_at − lag_min] 内的样本标准差，'
  + 'n<2 时不产出（化验配对样本）';

export const WINDOW_FEATURE_SCHEMA_V2: WindowFeatureSchemaDefinition = {
  schema_id: 'window_feature_schema',
  version: WINDOW_FEATURE_SCHEMA_VERSION,
  entries: WINDOW_FEATURE_SCHEMA_V1.entries.map(entry => {
    if (entry.id === 'window.mean') {
      return {
        ...entry,
        source: V2_SOURCE_MEAN,
        note: 'J30：特征键 = field_code 本体。**取值时段按样本类型分开**：稳态窗样本取整窗均值；'
          + '化验配对样本取该化验值对应的工况时段均值（时滞区间由 quality_lag_configs 逐字段规定）。'
          + '任务落表 actual/current/average 三列同值。',
      };
    }
    if (entry.id === 'window.std') {
      return {
        ...entry,
        source: V2_SOURCE_STD,
        note: 'M9 核心修复点：训练样本与任务值表均有 std，预测侧必须读 fluctuation_value 产出 '
          + 'field__std；模型含该列而输入缺失 → 显式降级，不得静默中位数补齐后宣称等价。'
          + 'J30：化验配对样本按时滞时段计算；**时段内点数 < 2 时不产出该列**（一个点没有波动可言，'
          + '写 0 是编造"该时段很稳"），按 report_degraded 显式降级。'
          + 'v1 起 source/sink/sample 路由的任务值表无此列，属已声明保留缺口。',
      };
    }
    return { ...entry };
  }),
};

export const WINDOW_FEATURE_SCHEMA_V2_JSON = canonicalizeWindowFeatureSchema(WINDOW_FEATURE_SCHEMA_V2);
export const WINDOW_FEATURE_SCHEMA_V2_HASH = computeWindowFeatureSchemaHash(WINDOW_FEATURE_SCHEMA_V2_JSON);

/** 当前生效契约（写模型工件、训练快照、稳态窗任务、预测比对都用它）。 */
export const WINDOW_FEATURE_SCHEMA_CURRENT: WindowFeatureSchemaDefinition = WINDOW_FEATURE_SCHEMA_V2;
export const WINDOW_FEATURE_SCHEMA_CURRENT_JSON = WINDOW_FEATURE_SCHEMA_V2_JSON;
export const WINDOW_FEATURE_SCHEMA_CURRENT_HASH = WINDOW_FEATURE_SCHEMA_V2_HASH;

// ─────────────────────────────────────────────────────────────────────────────
// 键空间工具（训练/预测/对齐三侧共用）
// ─────────────────────────────────────────────────────────────────────────────

/** 已注册（含禁用保留位）的逐字段后缀，按长度降序——classify 时最长匹配优先。 */
export const WINDOW_FEATURE_SUFFIXES: readonly string[] = WINDOW_FEATURE_SCHEMA_V1.entries
  .filter(e => e.suffix !== null && e.suffix.length > 0)
  .map(e => e.suffix as string)
  .sort((a, b) => b.length - a.length);

/** 已启用的逐字段后缀（预测/训练实际会产出的）。 */
export const WINDOW_FEATURE_SUFFIXES_ENABLED: readonly string[] = WINDOW_FEATURE_SCHEMA_V1.entries
  .filter(e => e.enabled && e.suffix !== null && e.suffix.length > 0)
  .map(e => e.suffix as string);

/** 标量字面键注册表。 */
export const WINDOW_FEATURE_LITERAL_KEYS: readonly string[] = WINDOW_FEATURE_SCHEMA_V1.entries
  .filter(e => e.literal_key !== null)
  .map(e => e.literal_key as string);

export const WINDOW_STD_SUFFIX = '__std';

export function windowStdFeatureKey(fieldCode: string): string {
  return fieldCode + WINDOW_STD_SUFFIX;
}

/**
 * 把模型特征列名拆回 {field, suffix}。逐字段后缀按最长匹配；
 * 无后缀命中 → suffix=''（基础均值/实测值特征，window.mean 家族）。
 * 标量字面键 → field=null（不属于任何字段）。
 *
 * 注意：field_code 命名空间自身可含 '__'（如 pc__temp），因此后缀判定必须
 * 锚定字符串末尾，且只认注册表内的后缀——绝不按第一个 '__' 劈开。
 */
export function classifyWindowFeatureKey(key: string): { field: string | null; suffix: string; entryId: string } {
  if (WINDOW_FEATURE_LITERAL_KEYS.includes(key)) {
    const entry = WINDOW_FEATURE_SCHEMA_V1.entries.find(e => e.literal_key === key);
    return { field: null, suffix: '', entryId: entry ? entry.id : 'unknown' };
  }
  for (const suffix of WINDOW_FEATURE_SUFFIXES) {
    if (key.length > suffix.length && key.endsWith(suffix)) {
      const entry = WINDOW_FEATURE_SCHEMA_V1.entries.find(e => e.suffix === suffix);
      return { field: key.slice(0, key.length - suffix.length), suffix, entryId: entry ? entry.id : 'unknown' };
    }
  }
  return { field: key, suffix: '', entryId: 'window.mean' };
}

/**
 * 该特征键是否属于「稳态窗统计家族且已启用」（mean/std——M9 契约核心）。
 * 模型要求此类列而输入缺失时，预测必须显式降级而不是静默补齐后宣称等价。
 */
export function isEnabledWindowStatFeatureKey(key: string): boolean {
  if (WINDOW_FEATURE_LITERAL_KEYS.includes(key)) return false;
  const entry = entryForFeatureKey(key);
  return !!entry && entry.family === 'window_stat' && entry.enabled;
}

/** 按键空间归类取回契约条目（未注册的裸键归 window.mean）。 */
export function entryForFeatureKey(key: string): WindowFeatureSchemaEntry | undefined {
  if (WINDOW_FEATURE_LITERAL_KEYS.includes(key)) {
    return WINDOW_FEATURE_SCHEMA_V1.entries.find(e => e.literal_key === key);
  }
  const { entryId } = classifyWindowFeatureKey(key);
  return WINDOW_FEATURE_SCHEMA_V1.entries.find(e => e.id === entryId);
}

/**
 * 该键缺失时是否必须显式降级——**判据是契约自己声明的 `missing_policy`**。
 *
 * 不要退回「family=window_stat 且 enabled」的硬编码族判定：那会把 window.mean
 * 一并算进去，而 mean 声明的是 `median_fill_report`（填充并如实上报，不降级）。
 * 族判定与 `missing_policy` 各说各话，等于让 `missing_policy` 沦为装饰，
 * 并让 degraded 在「任何基础特征缺失」这种日常情况下常态误报，
 * 把 `__std` 缺失这个真正要举的信号淹掉。Python 镜像 is_report_degraded_feature_key 同义。
 */
export function isReportDegradedFeatureKey(key: string): boolean {
  const entry = entryForFeatureKey(key);
  return !!entry && entry.enabled && entry.missing_policy === 'report_degraded';
}
