"""V6.2 H2 · Python residual architecture 的最小 fail-closed 门。"""

import math
import os
import sys
import tempfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
sys.path.insert(0, os.path.join(ROOT, 'ml'))

import baselines


def check(condition, message):
    if not condition:
        raise AssertionError(message)


def main():
    np = __import__('numpy')
    feature_cols = ['temperature', 'flow']
    X = np.array([[100.0, 10.0], [110.0, 12.0], [120.0, 14.0], [130.0, 16.0]])
    y = np.array([50.0, 55.0, 60.0, 65.0])
    spec = {'type': 'linear', 'features': ['temperature', 'flow']}
    fitted = baselines.fit_baseline(np, spec, feature_cols, X, y, 'product_temperature')
    check(fitted['type'] == 'linear', '基线类型')
    value = float(baselines.eval_baseline_row(fitted, {'temperature': 115.0, 'flow': 13.0}))
    check(math.isfinite(value), '基线输出必须有限')
    check(baselines.eval_baseline_batch(np, fitted, feature_cols, X).shape == (4,), '批量基线维度')
    print('  PASS TC62-HYBRID-PY-001 baseline fit/eval')

    hybrid = baselines.compose_prediction(value, 2.5, 'in_dist', True)
    check(hybrid['status'] == 'HYBRID' and hybrid['value'] == value + 2.5, 'baseline + residual')
    print('  PASS TC62-HYBRID-PY-002 baseline + residual')

    baseline_only = baselines.compose_prediction(value, 200.0, 'out_of_dist', True)
    check(baseline_only['status'] == 'BASELINE_ONLY', 'OOD 基线主导状态')
    check(baseline_only['value'] == value and not baseline_only['residual_applied'], 'OOD 不应用残差')
    print('  PASS TC62-HYBRID-PY-003 OOD baseline dominant')

    rejected = baselines.compose_prediction(None, 2.5, 'out_of_dist', False)
    check(rejected['status'] == 'BLOCKED' and rejected['failure_code'] == 'BASELINE_UNAVAILABLE', '缺基线 OOD 阻断')
    check(rejected['value'] is None, '缺基线不得补零')
    print('  PASS TC62-HYBRID-PY-004 missing baseline blocks')

    nonfinite = baselines.compose_prediction(float('nan'), 2.5, 'in_dist', True)
    check(nonfinite['status'] == 'BLOCKED' and nonfinite['failure_code'] == 'BASELINE_NONFINITE', 'NaN 基线阻断')
    print('  PASS TC62-HYBRID-PY-005 NaN baseline blocks')

    residual_bad = baselines.compose_prediction(value, float('inf'), 'in_dist', True)
    check(residual_bad['status'] == 'BLOCKED' and residual_bad['failure_code'] == 'RESIDUAL_NONFINITE', '非有限残差阻断')
    print('  PASS TC62-HYBRID-PY-006 nonfinite residual blocks')

    check(baselines.eval_baseline_row(None, {'temperature': 1, 'flow': 2}) is None,
          '无基线求值必须显式 None')
    try:
        baselines.validate_baseline_spec({'type': 'linear', 'features': ['unknown']}, feature_cols)
    except ValueError:
        pass
    else:
        raise AssertionError('未知特征基线应拒绝')
    print('  PASS TC62-HYBRID-PY-007 missing/unknown baseline fails')

    with tempfile.TemporaryDirectory(prefix='v62-h2-python-') as model_dir:
        os.environ['ML_MODEL_DIR'] = model_dir
        from engines.training import TrainingEngine
        engine = TrainingEngine('H2PY')
        missing_schema = engine.set_schema(
            ['temperature'], ['product_temperature'],
            baselines={'product_temperature': {'type': 'linear', 'features': ['temperature']}},
        )
        check(missing_schema['ok'] is False, '灰箱训练必须声明 schema')
        accepted = engine.set_schema(
            ['temperature'], ['product_temperature'],
            baselines={'product_temperature': {'type': 'linear', 'features': ['temperature']}},
            window_feature_schema={'version': 'winfeat.v1', 'hash': 's' * 64},
        )
        check(accepted['ok'] is True and accepted['baseline_targets'] == 1, '灰箱 schema 配置')
        print('  PASS TC62-HYBRID-PY-008 training schema requires explicit feature hash')
    print('V6.2 H2 python passed: 8/8')


if __name__ == '__main__':
    main()
