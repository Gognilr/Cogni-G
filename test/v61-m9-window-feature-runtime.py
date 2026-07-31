# -*- coding: utf-8 -*-
"""V6.1 M9 · 稳态窗特征契约 Python 运行时专项（TC61-WINFEAT-009～012）。

与 JS 侧 test/v61-m9-window-feature-contract.js 配对：
  - 两端各自断言 schema 哈希 == 同一钉死字面量 → 等价于跨端深比对（TS canonicalize
    与 Python canonical_json 任一字符漂移都会让哈希偏离钉值，双侧同时红）。
  - 010/011/012 走真实 _extract_feature_row / compute_feature_alignment /
    predict_with_model 入口，不抄实现自证。
运行：.\\ml\\.venv\\Scripts\\python.exe test\\v61-m9-window-feature-runtime.py（仓库根目录）。
"""
import json
import os
import sys
import tempfile

# 模型目录必须在导入 engines 之前指向临时目录（common.py 导入期读 ML_MODEL_DIR）。
os.environ['ML_MODEL_DIR'] = tempfile.mkdtemp(prefix='m9-model-')
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'ml'))

PINNED_HASH = 'a54d2891711b48561cd57b661eb40da869bcdf31c919604cec883d396e1a4347'


def tc009():
    """镜像哈希与注册表钉死（跨端一致性锚）。"""
    from engines import window_feature_schema as w
    assert w.SCHEMA_VERSION == 'winfeat.v1', f'009: 契约版本必须是 winfeat.v1，实际 {w.SCHEMA_VERSION}'
    assert w.schema_hash() == PINNED_HASH, (
        f'009: Python 契约哈希必须等于钉死值（实际 {w.schema_hash()}）；'
        '两端任一字符漂移都会偏航——改了定义必须升版本并同步钉值')
    assert w.SUFFIXES_ENABLED == ['__std', '__rate', '__accel', '__dev',
                                  '__cyc_max', '__cyc_min', '__cyc_mean',
                                  '__cyc_rise_rate', '__cyc_integral'], \
        f'009: 启用后缀注册表不符: {w.SUFFIXES_ENABLED}'
    assert '__slope' in w.SUFFIXES and '__min' in w.SUFFIXES and '__max' in w.SUFFIXES and '__n' in w.SUFFIXES, \
        '009: 保留位后缀必须仍在注册表（声明≠启用，但键空间要认得）'
    assert set(w.LITERAL_KEYS) == {'dq_flag_count', 'cycle_phase_hours', 'run_length_days'}, \
        f'009: 标量字面键注册表不符: {w.LITERAL_KEYS}'
    # 键空间：field_code 自带 __ 不得被劈错；后缀锚定末尾。
    c = w.classify_feature_key('pc__temp__std')
    assert (c['field'], c['suffix'], c['entry_id']) == ('pc__temp', '__std', 'window.std'), \
        f'009: pc__temp__std 拆分错误: {c}'
    c2 = w.classify_feature_key('pc__temp')
    assert (c2['field'], c2['suffix'], c2['entry_id']) == ('pc__temp', '', 'window.mean'), \
        f'009: 裸字段码归类错误: {c2}'
    assert w.is_enabled_window_stat_feature_key('pc__temp__std') is True
    assert w.is_enabled_window_stat_feature_key('pc__temp__slope') is False
    assert w.is_enabled_window_stat_feature_key('dq_flag_count') is False
    # 降级判据必须取自契约的 missing_policy，而不是「窗统计族且启用」——
    # 后者会把 window.mean（median_fill_report）也算成降级。
    assert w.is_report_degraded_feature_key('pc__temp__std') is True, \
        '009: __std 声明 report_degraded，缺失必须降级'
    assert w.is_report_degraded_feature_key('pc__temp') is False, \
        '009: 基础均值列声明 median_fill_report，缺失不得置 degraded'
    assert w.is_report_degraded_feature_key('pc__temp__rate') is False
    assert w.is_report_degraded_feature_key('dq_flag_count') is False
    print('TC61-WINFEAT-009 通过：Python 镜像哈希/注册表/键空间与 TS 钉值一致')


def _ctx_with_std():
    return {
        'layer3_process_dynamic': [{
            'area_name': '历史导入', 'stages': [{
                'stage_name': '默认工序', 'units': [{
                    'unit_name': '稳态窗 #1', 'metrics': [{
                        'field_code': 'M9_TEMP', 'field_name': 'M9温度', 'unit': '℃',
                        'actual_value': 520.5, 'current_value': 520.5,
                        'fluctuation_value': 1.2,
                    }],
                }],
            }],
        }],
        'historian_observations': [],
        'cycle_features': [],
    }


def tc010():
    """_extract_feature_row 必须读 fluctuation_value 产出 {fc}__std（预测侧对齐）。"""
    from engines.common import _extract_feature_row
    row = _extract_feature_row(_ctx_with_std())
    assert row.get('M9_TEMP') == 520.5, f'010: 基础特征 = actual_value，实际 {row.get("M9_TEMP")}'
    assert row.get('M9_TEMP__std') == 1.2, (
        f'010: 预测特征必须产出 M9_TEMP__std（实际 {row.get("M9_TEMP__std")}）——'
        '训练侧带 __std 而预测不产出就是 TC61-NEG-032 点名的契约断点')
    # 缺 fluctuation_value 时不得编造（缺失交回给对齐层如实上报）。
    ctx = _ctx_with_std()
    del ctx['layer3_process_dynamic'][0]['stages'][0]['units'][0]['metrics'][0]['fluctuation_value']
    row2 = _extract_feature_row(ctx)
    assert 'M9_TEMP__std' not in row2, '010: payload 无 fluctuation_value 时不得编造 __std'
    print('TC61-WINFEAT-010 通过：预测特征同源产出 __std，缺失如实不编造')


def _engine(feature_cols, medians, model_schema):
    import numpy as _np
    import xgboost as _xgb
    from engines.training import TrainingEngine
    te = TrainingEngine('m9-test')
    te._models = {'M9_SOFT': object()}     # 只需非空过模型存在闸；blockers 在 transform 前返回
    te._scaler = object()
    te._feature_cols = feature_cols
    te._feature_medians = medians
    te._window_feature_schema = model_schema
    # predict_with_model 从实例延迟模块表取 np/xgb（真实模块；blockers 判定在 transform 前返回）
    te._ml_modules = {'np': _np, 'xgb': _xgb}
    return te


def tc011():
    """compute_feature_alignment：__std 缺失显式降级；payload 齐备不降级。"""
    te = _engine(['M9_TEMP', 'M9_TEMP__std'], {'M9_TEMP': 500.0, 'M9_TEMP__std': 0.9},
                 {'version': 'winfeat.v1', 'hash': PINNED_HASH})
    # payload 带 fluctuation_value → 不降级
    fa = te.compute_feature_alignment(_ctx_with_std())
    assert fa['degraded'] is False, f'011: payload 齐备时不得误标 degraded: {fa}'
    assert fa['missing_window_features'] == [], f'011: 齐备时不得报窗特征缺失: {fa}'
    assert fa['schema_match'] is True, f'011: 同版本同哈希必须 schema_match: {fa}'
    assert fa['missing_rate'] == 0.0, f'011: 齐备时 missing_rate 必须 0: {fa}'
    # payload 缺 fluctuation_value → 显式降级，M9_TEMP__std 进 missing_window_features
    ctx = _ctx_with_std()
    del ctx['layer3_process_dynamic'][0]['stages'][0]['units'][0]['metrics'][0]['fluctuation_value']
    fa2 = te.compute_feature_alignment(ctx)
    assert fa2['degraded'] is True, f'011: __std 缺失必须显式降级，不许静默补齐: {fa2}'
    assert 'M9_TEMP__std' in fa2['missing_window_features'], \
        f'011: 缺失的 __std 必须点名列出: {fa2["missing_window_features"]}'
    assert 'window_feature_median_filled' in fa2['degrade_reasons'], f'011: 降级原因必须钉死: {fa2}'
    assert fa2['missing_rate'] == 0.5, f'011: 2 列缺 1 → missing_rate 0.5，实际 {fa2["missing_rate"]}'
    assert fa2['missing_degrade_features'] == ['M9_TEMP__std'], \
        f'011: 触发降级的列必须点名且只含 report_degraded 列: {fa2}'
    # 基础均值列缺失：如实计入 missing/missing_rate/missing_window，但**不置 degraded**。
    # mean 声明的是 median_fill_report；若这里也降级，日常缺一列就报降级，
    # __std 缺失这个真信号会被淹掉（族判定 vs missing_policy 各说各话）。
    ctx_no_mean = _ctx_with_std()
    del ctx_no_mean['layer3_process_dynamic'][0]['stages'][0]['units'][0]['metrics'][0]['actual_value']
    del ctx_no_mean['layer3_process_dynamic'][0]['stages'][0]['units'][0]['metrics'][0]['current_value']
    fa4 = te.compute_feature_alignment(ctx_no_mean)
    assert 'M9_TEMP' in fa4['missing_features'], f'011: 基础列缺失必须如实计入 missing: {fa4}'
    assert 'M9_TEMP' in fa4['missing_window_features'], f'011: 窗统计族信息项仍应收录 mean: {fa4}'
    assert fa4['missing_degrade_features'] == [], f'011: mean 缺失不得进降级列表: {fa4}'
    assert fa4['degraded'] is False, \
        f'011: mean 声明 median_fill_report，缺失不得置 degraded（否则降级信号常态误报）: {fa4}'
    assert fa4['degrade_reasons'] == [], f'011: 无降级时原因列表必须为空: {fa4}'
    # legacy 模型（无契约记录）→ schema_match 如实 False，但不构成 blocker
    te_legacy = _engine(['M9_TEMP'], {'M9_TEMP': 500.0}, None)
    fa3 = te_legacy.compute_feature_alignment(_ctx_with_std())
    assert fa3['schema_match'] is False and fa3['blockers'] == [], \
        f'011: legacy 模型不得伪造对齐也不得有 blocker: {fa3}'
    assert fa3['model_schema_version'] is None, f'011: legacy 契约版本必须如实 None: {fa3}'
    print('TC61-WINFEAT-011 通过：__std 缺失显式降级+点名，齐备不降级，legacy 如实标记')


def tc012():
    """契约漂移 → 结构化 blocker，predict_with_model 阻断且绝不回退公式预测。"""
    from engines.predict import PredictionEngine
    # 版本不支持（未来契约模型被旧运行时读）
    te = _engine(['M9_TEMP', 'M9_TEMP__std'], {'M9_TEMP': 500.0, 'M9_TEMP__std': 0.9},
                 {'version': 'winfeat.v999', 'hash': PINNED_HASH})
    fa = te.compute_feature_alignment(_ctx_with_std())
    assert fa['blockers'] == ['window_feature_schema_version_unsupported'], \
        f'012: 版本漂移必须 blocker: {fa}'
    res = te.predict_with_model(_ctx_with_std())
    assert isinstance(res, dict) and res.get('blocked') is True, \
        f'012: 契约漂移时 predict_with_model 必须结构化阻断: {res}'
    out = PredictionEngine(te).predict(_ctx_with_std())
    assert out.get('blocked') is True, f'012: predict() 必须向上传递阻断: {list(out.keys())}'
    assert out.get('error'), '012: 阻断必须带错误说明'
    pj = json.loads(out['prediction_json'])
    assert pj.get('source') == 'blocked' and pj.get('predictions') == [], \
        f'012: 阻断响应不得夹带任何预测值（回退公式=换路静默出数，比失败更危险）: {pj}'
    # 哈希漂移（同版本不同哈希 = 原地改定义）
    te2 = _engine(['M9_TEMP'], {'M9_TEMP': 500.0}, {'version': 'winfeat.v1', 'hash': 'f' * 64})
    fa2 = te2.compute_feature_alignment(_ctx_with_std())
    assert fa2['blockers'] == ['window_feature_schema_hash_mismatch'], \
        f'012: 哈希漂移必须 blocker: {fa2}'
    assert te2.predict_with_model(_ctx_with_std()).get('blocked') is True, '012: 哈希漂移同样阻断'
    print('TC61-WINFEAT-012 通过：版本/哈希漂移结构化阻断，不回退公式预测')


if __name__ == '__main__':
    try:
        tc009()
        tc010()
        tc011()
        tc012()
        print('\nV6.1 M9 Python 运行时专项全部通过（TC61-WINFEAT-009～012）')
        sys.exit(0)
    except AssertionError as e:
        print(f'V6.1 M9 Python 运行时专项失败: {e}', file=sys.stderr)
        sys.exit(1)
    except Exception as e:
        import traceback
        traceback.print_exc()
        sys.exit(1)
