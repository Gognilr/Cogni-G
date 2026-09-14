# -*- coding: utf-8 -*-
"""V6.1 M9 · 稳态窗任务特征契约（window_feature_schema）Python 镜像。

本文件是 src/shared/ml/window-feature-schema.ts 的逐字镜像：
  - 条目定义、数组顺序、字段值必须与 TS 侧完全一致；
  - canonical_json() 与 TS canonicalizeWindowFeatureSchema() 产出同一字节串
    （对象键递归字典序、数组保序、无空白、ensure_ascii=False、只含 string/bool/null）；
  - schema_hash() 因此与 TS WINDOW_FEATURE_SCHEMA_V1_HASH 相同。
专项 TC61-WINFEAT-001/012 以固定哈希与注册表深比对钉死两端，任何一端漂移都会红。

版本纪律同 TS：改任何条目必须升版本号，不得原地改定义沿用旧版本号。
v2（V6.7 J30）：化验配对样本的特征取值改为"该化验值对应的工况时段"统计，
口径由 quality_lag_configs 的时滞区间与 aggregation 规定；稳态窗样本仍取整窗统计。
"""
import hashlib
import json

SCHEMA_VERSION = 'winfeat.v2'

SCHEMA = {
    'schema_id': 'window_feature_schema',
    'version': SCHEMA_VERSION,
    'entries': [
        {
            'id': 'window.mean',
            'family': 'window_stat',
            'suffix': '',
            'literal_key': None,
            'enabled': True,
            'source': 'steady_state_windows.stats_json.{field}.mean（稳态窗样本） | historian_samples 在 [label_sampled_at − lag_max, label_sampled_at − lag_min] 内按 quality_lag_configs.aggregation 聚合（化验配对样本）',
            'task_column': 'actual_value,current_value,average_value',
            'missing_policy': 'median_fill_report',
            'note': 'J30：特征键 = field_code 本体。**取值时段按样本类型分开**：稳态窗样本取整窗均值；化验配对样本取该化验值对应的工况时段均值（时滞区间由 quality_lag_configs 逐字段规定）。任务落表 actual/current/average 三列同值。',
        },
        {
            'id': 'window.std',
            'family': 'window_stat',
            'suffix': '__std',
            'literal_key': None,
            'enabled': True,
            'source': 'steady_state_windows.stats_json.{field}.std（稳态窗样本） | historian_samples 在 [label_sampled_at − lag_max, label_sampled_at − lag_min] 内的样本标准差，n<2 时不产出（化验配对样本）',
            'task_column': 'fluctuation_value',
            'missing_policy': 'report_degraded',
            'note': 'M9 核心修复点：训练样本与任务值表均有 std，预测侧必须读 fluctuation_value 产出 field__std；模型含该列而输入缺失 → 显式降级，不得静默中位数补齐后宣称等价。J30：化验配对样本按时滞时段计算；**时段内点数 < 2 时不产出该列**（一个点没有波动可言，写 0 是编造"该时段很稳"），按 report_degraded 显式降级。v1 起 source/sink/sample 路由的任务值表无此列，属已声明保留缺口。',
        },
        {
            'id': 'window.slope',
            'family': 'window_stat',
            'suffix': '__slope',
            'literal_key': None,
            'enabled': False,
            'source': 'steady_state_windows.stats_json.{field}.slope',
            'task_column': None,
            'missing_policy': 'declared_off',
            'note': 'v1 保留位：stats_json 有 slope 但任务值表无列、训练/预测均不消费。启用须升版本。',
        },
        {
            'id': 'window.min',
            'family': 'window_stat',
            'suffix': '__min',
            'literal_key': None,
            'enabled': False,
            'source': 'steady_state_windows.stats_json（v1 未计算）',
            'task_column': None,
            'missing_policy': 'declared_off',
            'note': 'v1 保留位：FieldWindowStats 尚无 min/max，声明不等于可用。',
        },
        {
            'id': 'window.max',
            'family': 'window_stat',
            'suffix': '__max',
            'literal_key': None,
            'enabled': False,
            'source': 'steady_state_windows.stats_json（v1 未计算）',
            'task_column': None,
            'missing_policy': 'declared_off',
            'note': 'v1 保留位：同 window.min。',
        },
        {
            'id': 'window.n',
            'family': 'window_stat',
            'suffix': '__n',
            'literal_key': None,
            'enabled': False,
            'source': 'steady_state_windows.stats_json.{field}.n',
            'task_column': None,
            'missing_policy': 'declared_off',
            'note': 'v1 保留位：窗内点数，密度证据而非模型特征。',
        },
        {
            'id': 'deriv.rate',
            'family': 'derivative',
            'suffix': '__rate',
            'literal_key': None,
            'enabled': True,
            'source': '(t0 - t1) / dt；t0=current_value（缺省回退 actual_value），dt=sample_interval_mins（缺省回退 120）',
            'task_column': None,
            'missing_policy': 'median_fill_report',
            'note': 'P6-1 既有契约：TS computeProcessDerivativeFeatures 与 Python _compute_derivative_features 同公式。',
        },
        {
            'id': 'deriv.accel',
            'family': 'derivative',
            'suffix': '__accel',
            'literal_key': None,
            'enabled': True,
            'source': '(t0 - 2*t1 + t2) / dt^2（需 T-2 存在）',
            'task_column': None,
            'missing_policy': 'median_fill_report',
            'note': 'P6-1 既有契约。',
        },
        {
            'id': 'deriv.dev',
            'family': 'derivative',
            'suffix': '__dev',
            'literal_key': None,
            'enabled': True,
            'source': 'setpoint_value - actual_value（两者齐备才产出）',
            'task_column': None,
            'missing_policy': 'median_fill_report',
            'note': 'P6-1 既有契约：设定值偏差。',
        },
        {
            'id': 'cycle.max',
            'family': 'cycle',
            'suffix': '__cyc_max',
            'literal_key': None,
            'enabled': True,
            'source': 'cycle_features.features_json.max',
            'task_column': None,
            'missing_policy': 'median_fill_report',
            'note': 'P0-D2 既有契约：周期轨迹五列，三方逐字对齐。',
        },
        {
            'id': 'cycle.min',
            'family': 'cycle',
            'suffix': '__cyc_min',
            'literal_key': None,
            'enabled': True,
            'source': 'cycle_features.features_json.min',
            'task_column': None,
            'missing_policy': 'median_fill_report',
            'note': 'P0-D2 既有契约。',
        },
        {
            'id': 'cycle.mean',
            'family': 'cycle',
            'suffix': '__cyc_mean',
            'literal_key': None,
            'enabled': True,
            'source': 'cycle_features.features_json.mean',
            'task_column': None,
            'missing_policy': 'median_fill_report',
            'note': 'P0-D2 既有契约。',
        },
        {
            'id': 'cycle.rise_rate',
            'family': 'cycle',
            'suffix': '__cyc_rise_rate',
            'literal_key': None,
            'enabled': True,
            'source': 'cycle_features.features_json.rise_rate',
            'task_column': None,
            'missing_policy': 'median_fill_report',
            'note': 'P0-D2 既有契约。',
        },
        {
            'id': 'cycle.integral',
            'family': 'cycle',
            'suffix': '__cyc_integral',
            'literal_key': None,
            'enabled': True,
            'source': 'cycle_features.features_json.integral',
            'task_column': None,
            'missing_policy': 'median_fill_report',
            'note': 'P0-D2 既有契约。',
        },
        {
            'id': 'scalar.dq_flag_count',
            'family': 'scalar',
            'suffix': None,
            'literal_key': 'dq_flag_count',
            'enabled': True,
            'source': 'task_data_quality_flags 行数 / 上下文 data_quality.flags 长度',
            'task_column': None,
            'missing_policy': 'median_fill_report',
            'note': '人工录入可信度特征，训练/预测同键。',
        },
        {
            'id': 'scalar.cycle_phase_hours',
            'family': 'scalar',
            'suffix': None,
            'literal_key': 'cycle_phase_hours',
            'enabled': True,
            'source': 'cycleRepository.getCycleContext',
            'task_column': None,
            'missing_policy': 'median_fill_report',
            'note': 'P0-A3 工况相位特征。',
        },
        {
            'id': 'scalar.run_length_days',
            'family': 'scalar',
            'suffix': None,
            'literal_key': 'run_length_days',
            'enabled': True,
            'source': 'cycleRepository.getCycleContext',
            'task_column': None,
            'missing_policy': 'median_fill_report',
            'note': 'P0-A3 运行时长特征。',
        },
    ],
}


def canonical_json():
    """规范化 JSON：与 TS canonicalizeWindowFeatureSchema 同字节串。"""
    return json.dumps(SCHEMA, sort_keys=True, separators=(',', ':'), ensure_ascii=False)


def schema_hash():
    return hashlib.sha256(canonical_json().encode('utf-8')).hexdigest()


SCHEMA_HASH = schema_hash()

# 已注册（含禁用保留位）的逐字段后缀，按长度降序——classify 最长匹配优先。
SUFFIXES = sorted(
    [e['suffix'] for e in SCHEMA['entries'] if e['suffix']],
    key=len, reverse=True,
)
# 已启用的逐字段后缀（预测/训练实际会产出的）。
SUFFIXES_ENABLED = [e['suffix'] for e in SCHEMA['entries'] if e['enabled'] and e['suffix']]
# 标量字面键注册表。
LITERAL_KEYS = [e['literal_key'] for e in SCHEMA['entries'] if e['literal_key']]

WINDOW_STD_SUFFIX = '__std'


def window_std_feature_key(field_code):
    return field_code + WINDOW_STD_SUFFIX


def classify_feature_key(key):
    """把模型特征列名拆回 {'field': ..., 'suffix': ..., 'entry_id': ...}。

    逐字段后缀按最长匹配；无后缀命中 → suffix=''（基础均值/实测值特征）。
    标量字面键 → field=None。field_code 命名空间自身可含 '__'（如 pc__temp），
    因此后缀判定锚定字符串末尾，只认注册表内的后缀——绝不按第一个 '__' 劈开。
    """
    if key in LITERAL_KEYS:
        entry = next((e for e in SCHEMA['entries'] if e['literal_key'] == key), None)
        return {'field': None, 'suffix': '', 'entry_id': entry['id'] if entry else 'unknown'}
    for suffix in SUFFIXES:
        if len(key) > len(suffix) and key.endswith(suffix):
            entry = next((e for e in SCHEMA['entries'] if e['suffix'] == suffix), None)
            return {'field': key[:-len(suffix)], 'suffix': suffix,
                    'entry_id': entry['id'] if entry else 'unknown'}
    return {'field': key, 'suffix': '', 'entry_id': 'window.mean'}


def _entry_for_key(key):
    """按键空间归类取回契约条目（未注册的裸键归 window.mean）。"""
    if key in LITERAL_KEYS:
        return next((e for e in SCHEMA['entries'] if e['literal_key'] == key), None)
    entry_id = classify_feature_key(key)['entry_id']
    return next((e for e in SCHEMA['entries'] if e['id'] == entry_id), None)


def is_enabled_window_stat_feature_key(key):
    """是否属于「稳态窗统计家族且已启用」（mean/std——M9 契约核心）。"""
    if key in LITERAL_KEYS:
        return False
    entry = _entry_for_key(key)
    return bool(entry) and entry['family'] == 'window_stat' and entry['enabled']


def is_report_degraded_feature_key(key):
    """该键缺失时是否必须显式降级——**判据是契约自己声明的 missing_policy**。

    不要退回「family=window_stat 且 enabled」那种硬编码族判定：那会把
    window.mean 也算进去，而 mean 声明的是 median_fill_report（填充并如实上报，
    不降级）。族判定与 missing_policy 各说各话，等于让 missing_policy 变成装饰，
    同时让 degraded 在「任何基础特征缺失」这种日常情况下常态误报，
    把 __std 缺失这个真正要举的信号淹掉。
    """
    entry = _entry_for_key(key)
    return bool(entry) and entry['enabled'] and entry['missing_policy'] == 'report_degraded'
