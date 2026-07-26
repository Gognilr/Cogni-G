import os
import sys

_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)

import numpy as np
from engines.model_card_evidence import build_evidence


def _assert(value, message):
    if not value:
        raise AssertionError(message)


def test_k4_uses_held_out_values_and_hides_identifiers():
    x = np.array([[0., 0.], [1., 1.], [2., 2.], [3., 3.], [4., 4.], [5., 5.]])
    actual = np.array([0., 1., 2., 3., 4., 5.])
    prediction = np.array([0., 1., 2., 3., 3.5, 4.5])
    baseline = np.array([2.5] * 6)
    result = build_evidence(np, x, actual, prediction, baseline,
                            np.array([False, False, True, True, True, True]),
                            interval_low=prediction - 0.6, interval_high=prediction + 0.6,
                            regimes=np.array(['A', 'A', 'A', 'B', 'B', 'B'], dtype=object))
    _assert(result['available'], '独立评估样本足够时应可用')
    _assert(result['skill_score']['value'] is not None and result['skill_score']['value'] > 0,
            'Skill Score 必须真实比较模型与折训练均值基线')
    _assert(result['interval_coverage']['by_regime']['A']['n'] == 1, '覆盖率必须按评估折工况分组')
    points = result['williams']['points']
    _assert(len(points) == 4, 'Williams 图只能包含独立评估折')
    _assert(all(set(p).issubset({'leverage', 'standardized_residual', 'regime'}) for p in points),
            'Williams 点不得泄漏样本 ID 或原始特征')
    _assert(result['williams']['leverage_threshold'] > 0, '必须给出 3p/n 杠杆阈值')


def test_k4_refuses_to_invent_when_evaluation_is_insufficient():
    result = build_evidence(np, np.array([[1.], [2.]]), np.array([1., 2.]), np.array([1., 2.]),
                            np.array([1., 1.]), np.array([True, False]))
    _assert(result['available'] is False, '不足两个独立点不得伪造模型卡图证据')


if __name__ == '__main__':
    test_k4_uses_held_out_values_and_hides_identifiers()
    test_k4_refuses_to_invent_when_evaluation_is_insufficient()
    print('K4 model-card evidence tests passed')
