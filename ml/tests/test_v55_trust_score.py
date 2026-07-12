"""V5.5 M3：TrustScore D3 的 Top-3 绝对 SHAP 占比回归。"""
import os
import sys
from pathlib import Path

_ML_ROOT = str(Path(__file__).resolve().parents[1])
if _ML_ROOT not in sys.path:
    sys.path.insert(0, _ML_ROOT)

from engines.predict import PredictionEngine


class _TrainingStub:
    _data_pool = []


def main():
    engine = PredictionEngine(_TrainingStub())
    engine._compute_physics_align_score = lambda _predictions: 1.0
    engine._compute_feedback_accumulation_score = lambda _status, _score: 1.0
    result = engine._compute_trust_score_5d(
        'in_dist', None, [],
        [{
            # 总绝对贡献 = 20；Top-3 = 10 + 6 + 2 = 18，故 D3=0.9。
            'abs_shap_total': 20.0,
            'top_features': [
                {'contribution': 10.0}, {'contribution': -6.0},
                {'contribution': 2.0}, {'contribution': 1.0},
            ],
        }],
        {},
    )
    assert result['breakdown']['d3_shap'] == 0.9, result

    # 无全量总量时兼容旧载荷：按现有可见贡献计算 Top-3/总量，不能再乘 3。
    legacy = engine._compute_trust_score_5d(
        'in_dist', None, [],
        [{'top_features': [{'contribution': 4.0}, {'contribution': 3.0}, {'contribution': 1.0}, {'contribution': 2.0}]}],
        {},
    )
    assert legacy['breakdown']['d3_shap'] == 0.9, legacy
    print('V5.5 M3 TrustScore tests passed')


if __name__ == '__main__':
    main()
