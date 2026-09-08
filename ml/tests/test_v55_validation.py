"""V5.5 M1/M2：工业验证切分与区间校准的最小行为回归。

运行方式（从 ml/ 目录）：
    .venv/Scripts/python.exe tests/test_v55_validation.py
"""
import os
import sys
import tempfile
import shutil
from datetime import datetime, timedelta, timezone
from pathlib import Path

# 直接以脚本路径运行时，Python 只把 ml/tests 放入 sys.path；补回 ml 根目录。
_ML_ROOT = str(Path(__file__).resolve().parents[1])
if _ML_ROOT not in sys.path:
    sys.path.insert(0, _ML_ROOT)

# engines.common 在 import 时锁定 ML_MODEL_DIR；必须在任何 engines import 前隔离。
_TEST_MODEL_DIR = tempfile.mkdtemp(prefix='cogni-g-v55-m1m2-')
os.environ['ML_MODEL_DIR'] = _TEST_MODEL_DIR


def _assert(condition, message):
    if not condition:
        raise AssertionError(message)


def test_split_contract():
    from engines.training import TrainingEngine
    from engines.common import _try_import_ml

    ok, modules = _try_import_ml()
    _assert(ok, '项目 ML 虚拟环境缺少依赖，无法运行验证切分测试')
    np, pd, KFold = modules['np'], modules['pd'], modules['KFold']
    engine = TrainingEngine.__new__(TrainingEngine)

    missing, info = engine._build_validation_splits(
        np, pd, KFold, 20, 'group_batch', 5, group_values=None,
    )
    _assert(not missing and not info['available'], '缺失批次字段不能静默回退为随机 KFold')
    _assert('未提供' in info['warning'], '缺失批次字段必须返回可操作 warning')

    groups = ['B%02d' % (idx // 10) for idx in range(40)]
    splits, info = engine._build_validation_splits(
        np, pd, KFold, 40, 'group_batch', 5, group_values=groups,
    )
    _assert(info['available'] and len(splits) >= 2, '分组验证应产生至少两个折')
    for train_idx, valid_idx in splits:
        train_groups = {groups[idx] for idx in train_idx}
        valid_groups = {groups[idx] for idx in valid_idx}
        _assert(not (train_groups & valid_groups), '同一批次不能同时出现在训练和验证折')

    times = [(datetime(2026, 1, 1, tzinfo=timezone.utc) + timedelta(days=idx)).isoformat()
             for idx in range(40)]
    splits, info = engine._build_validation_splits(
        np, pd, KFold, 40, 'time_rolling', 4, time_values=times,
    )
    _assert(info['available'] and len(splits) >= 2, '时间滚动验证应产生至少两个窗口')
    for train_idx, valid_idx in splits:
        _assert(max(train_idx) < min(valid_idx), '时间滚动验证的验证窗口必须晚于训练窗口')


def test_isolated_conformal_metadata():
    from engines.training import TrainingEngine

    engine = TrainingEngine('v55_validation_fixture')
    configured = engine.set_schema(
        ['x1', 'x2'], ['y'], model_type='random_forest',
        hyperparam_search=False, validation_mode='group_batch',
        validation_group_field='_production_batch_id', validation_folds=5,
    )
    _assert(configured['ok'], '验证 schema 配置应成功')
    # 5 个批次、每批 16 条：保留的校准折/评估折均超过 M2 最低样本门槛。
    engine._data_pool = [
        {
            '_sid': idx + 1,
            'x1': float(idx % 16),
            'x2': float(idx // 16),
            '_production_batch_id': 'B%02d' % (idx // 16),
            'y': float(idx % 16) * 1.7 + float(idx // 16) * 0.4,
        }
        for idx in range(80)
    ]
    engine._train_worker('json_samples')
    _assert(engine._status == engine.STATUS_DONE, '分组训练应完成')
    interval = engine._interval_calibration.get('y')
    _assert(interval and interval['status'] == 'available', '样本充足时区间校准应可用')
    _assert(interval['calibration_n'] >= 10 and interval['evaluation_n'] >= 10,
            '校准和评估样本都必须满足最小门槛')
    _assert(interval['empirical_coverage'] is not None, '必须记录独立评估集的经验覆盖率')
    _assert(engine._conformal_method.get('y') == 'isolated_oof',
            'Conformal 方法必须标记为校准/评估隔离的 OOF')
    _assert(Path(engine.META_FILE).exists(), '训练元数据必须持久化')


if __name__ == '__main__':
    try:
        test_split_contract()
        test_isolated_conformal_metadata()
        print('V5.5 M1/M2 validation tests passed')
    finally:
        shutil.rmtree(_TEST_MODEL_DIR, ignore_errors=True)
