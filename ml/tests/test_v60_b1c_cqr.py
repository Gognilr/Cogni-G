"""V6.0 B1c：CQR/Mondrian 校准数学契约。"""
import sys
import os
import tempfile
import shutil
from pathlib import Path

_ML_ROOT = str(Path(__file__).resolve().parents[1])
if _ML_ROOT not in sys.path:
    sys.path.insert(0, _ML_ROOT)

from engines.conformal import build_mondrian_calibration, cqr_scores, select_margin


def _assert(condition, message):
    if not condition:
        raise AssertionError(message)


def test_cqr_score_and_mondrian_contract():
    # 两组各 10 条：A 需要 2 的边际，B 需要 10 的边际，证明不是全局平均掩盖 B。
    y = [12.0] * 10 + [20.0] * 10
    lo = [10.0] * 20
    hi = [10.0] * 20
    groups = ['0'] * 10 + ['1'] * 10
    _assert(cqr_scores([12], [10], [10]) == [2.0], 'CQR score 必须是 max(qlo-y, y-qhi, 0)')
    cal = build_mondrian_calibration(y, lo, hi, groups, coverage=0.90, min_group_n=10)
    _assert(cal['groups']['0']['margin'] == 2.0, '工况 0 必须独立得到边际 2')
    _assert(cal['groups']['1']['margin'] == 10.0, '工况 1 必须独立得到边际 10，不能混成全局平均')
    margin, source = select_margin(cal, '1')
    _assert(margin == 10.0 and source == 'mondrian', '已校准工况必须优先使用自身边际')


def test_insufficient_group_is_honest():
    cal = build_mondrian_calibration([1.0] * 11, [0.0] * 11, [0.0] * 11,
                                     ['known'] * 10 + ['sparse'], min_group_n=10)
    _assert(cal['groups']['sparse']['status'] == 'unavailable', '样本不足工况不得伪称已校准')
    margin, source = select_margin(cal, 'sparse')
    _assert(margin is not None and source == 'global_fallback_group_unavailable',
            '不足工况只能明确回退全局边际')


def test_training_persists_regime_cqr_evidence():
    """真实 XGBoost OOF 路径：校准证据必须随模型元数据保存。"""
    model_dir = tempfile.mkdtemp(prefix='cogni-g-b1c-')
    os.environ['ML_MODEL_DIR'] = model_dir
    try:
        from engines.training import TrainingEngine
        engine = TrainingEngine('b1c_fixture')
        configured = engine.set_schema(['x1'], ['y'], model_type='xgboost',
                                       validation_mode='group_batch',
                                       validation_group_field='_production_batch_id', validation_folds=4,
                                       hyperparam_search=False)
        _assert(configured['ok'], 'B1c fixture schema 应配置成功')
        engine._data_pool = [
            {'_sid': i + 1, 'x1': float(i % 20), 'y': float(i % 20) + (8 if i % 2 else -2),
             '_production_batch_id': 'B%02d' % (i // 20), 'regime_index': i % 2}
            for i in range(80)
        ]
        engine._train_worker('json_samples')
        _assert(engine._status == engine.STATUS_DONE, 'B1c XGBoost fixture 应训练成功')
        cqr = engine._cqr_calibration.get('y')
        _assert(cqr and cqr['status'] == 'available', 'OOF q10/q90 存在时必须产出 CQR 校准证据')
        _assert(cqr['groups']['0']['status'] == 'available', 'A3s regime_index=0 应有独立校准证据')
        _assert(cqr['groups']['1']['status'] == 'available', 'A3s regime_index=1 应有独立校准证据')
    finally:
        shutil.rmtree(model_dir, ignore_errors=True)


if __name__ == '__main__':
    test_cqr_score_and_mondrian_contract()
    test_insufficient_group_is_honest()
    test_training_persists_regime_cqr_evidence()
    print('V6.0 B1c CQR/Mondrian tests passed')
