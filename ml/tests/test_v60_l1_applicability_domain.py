import os
import sys

_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)

import numpy as np
from engines.applicability_domain import fit_applicability_domain, score_applicability_domain


def _assert(value, message):
    if not value:
        raise AssertionError(message)


def _mspc_score(np_module, _mspc, x):
    # Stable deterministic SIMCA fixture: T² is first-coordinate squared.
    return float(x[0] ** 2), float(x[1] ** 2), [], []


def _mspc():
    return {'t2_limit_95': 4., 't2_limit_99': 9., 'spe_limit_95': 4., 'spe_limit_99': 9.}


def test_l1_triple_evidence_and_three_levels():
    # Dense, regular training cloud keeps the 2.5 SIMCA boundary point within
    # leverage/kNN limits, so this test proves the 95%~99% SIMCA near band.
    X = np.array([[float(a), float(b)] for a in range(-2, 3) for b in range(-2, 3)])
    artifact = fit_applicability_domain(np, X, _mspc())
    inside = score_applicability_domain(np, artifact, np.array([0., 0.]), _mspc(), _mspc_score)
    _assert(inside['level'] == 'IN_DOMAIN', '中心点必须为 IN_DOMAIN')
    _assert(all(inside[key]['available'] for key in ('simca', 'leverage', 'knn')), '三重证据必须都真实给出')
    near = score_applicability_domain(np, artifact, np.array([2.5, 0.]), _mspc(), _mspc_score)
    _assert(near['level'] == 'NEAR_BOUNDARY', '95%~99% SIMCA 区间必须为 NEAR_BOUNDARY')
    outside = score_applicability_domain(np, artifact, np.array([10., 0.]), _mspc(), _mspc_score)
    _assert(outside['level'] == 'OUT_OF_DOMAIN', '明显超界必须 OUT_OF_DOMAIN')
    _assert(not outside['formal_recommendation_allowed'] and 'OUT_OF_DOMAIN' in outside['reason_codes'],
            'OUT 必须阻断正式建议')


def test_l1_refuses_to_invent_missing_evidence():
    result = score_applicability_domain(np, None, np.array([0., 0.]), None, None)
    _assert(result['level'] == 'UNKNOWN' and not result['formal_recommendation_allowed'],
            '缺少AD工件必须显式 UNKNOWN，不能假称域内')


if __name__ == '__main__':
    test_l1_triple_evidence_and_three_levels()
    test_l1_refuses_to_invent_missing_evidence()
    print('L1 applicability-domain tests passed')
