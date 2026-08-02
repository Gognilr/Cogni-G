"""V6.2 H5 TC62-UQ deterministic contract tests."""

import os
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
sys.path.insert(0, os.path.join(ROOT, 'ml'))

from engines.uncertainty import (  # noqa: E402
    UQ_CONTRACT,
    apply_trust_policy,
    build_adaptive_calibration,
    calibrate_interval,
    evaluate_uncertainty,
    select_adaptive_margin,
)


def check(condition, message):
    if not condition:
        raise AssertionError(message)


def prediction(value=10.0, low=9.0, high=11.0):
    return {
        'y': {
            'value': value,
            'conf_lo': low,
            'conf_hi': high,
            'interval_calibration': {'status': 'available', 'calibrated': True},
        }
    }


def domain(level):
    return {'level': level, 'formal_recommendation_allowed': level == 'IN_DOMAIN'}


def main():
    rows = [
        {'process_code': 'P1', 'product_code': 'A', 'condition_code': 'steady', 'recorded_at': '2026-08-01T00:00:00Z'}
        for _ in range(12)
    ]
    calibration = build_adaptive_calibration(
        [1 + i * 0.1 for i in range(12)],
        [1 + i * 0.1 - 0.2 for i in range(12)],
        rows,
        min_group_n=10,
        process_code='P1',
    )
    check(calibration['contract'] == UQ_CONTRACT, 'adaptive calibration contract')
    check(calibration['status'] == 'available', 'global OOF calibration available')
    check(select_adaptive_margin(calibration, {'product_code': 'A'}, 'P1')[1] == 'scope:product_code',
          'product scope selection')
    interval = calibrate_interval(10, 9.5, 10.5, calibration, {'product_code': 'A'}, 'P1')
    check(interval['status'] == 'available' and interval['lower'] < interval['upper'],
          'adaptive interval finite')
    print('  PASS TC62-UQ-001 OOF adaptive process/product scope calibration')

    good = evaluate_uncertainty(
        prediction(), 'in_dist', domain('IN_DOMAIN'),
        input_coverage={'covered': 3, 'total': 3},
    )
    check(good['decision'] == 'PREDICT' and good['formal_recommendation_allowed'], 'PREDICT')
    print('  PASS TC62-UQ-002 domain + calibrated interval -> PREDICT')

    boundary = evaluate_uncertainty(
        prediction(low=5, high=15), 'near_boundary', domain('NEAR_BOUNDARY'),
        input_coverage={'covered': 3, 'total': 3},
    )
    check(boundary['decision'] == 'DEGRADED' and 'NEAR_DOMAIN_BOUNDARY' in boundary['reason_codes'], 'DEGRADED')
    print('  PASS TC62-UQ-003 boundary/wide interval -> DEGRADED')

    check_only = evaluate_uncertainty(
        prediction(), 'in_dist', domain('IN_DOMAIN'),
        input_coverage={'covered': 2, 'total': 3},
        hierarchical_disagreement=True,
    )
    check(check_only['decision'] == 'CHECK_ONLY' and 'FEATURES_MISSING' in check_only['reason_codes'], 'CHECK_ONLY')
    print('  PASS TC62-UQ-004 missing evidence/model disagreement -> CHECK_ONLY')

    ood = evaluate_uncertainty(
        prediction(), 'out_of_dist', domain('OUT_OF_DOMAIN'),
        input_coverage={'covered': 3, 'total': 3},
    )
    check(ood['decision'] == 'ABSTAIN' and 'OUT_OF_DOMAIN' in ood['reason_codes'], 'OOD ABSTAIN')
    missing = evaluate_uncertainty(
        prediction(), 'in_dist', domain('IN_DOMAIN'),
        input_coverage={'covered': 1, 'total': 3},
        context={'data_quality': {'grade': 'D'}},
    )
    check(missing['decision'] == 'ABSTAIN' and 'KEY_FEATURES_MISSING' in missing['reason_codes'],
          'missing/data D ABSTAIN')
    invalid_interval = evaluate_uncertainty(
        {'y': {'value': 10, 'conf_lo': None, 'conf_hi': None,
               'interval_calibration': {'status': 'unavailable'}}},
        'in_dist', domain('IN_DOMAIN'), input_coverage={'covered': 3, 'total': 3},
    )
    check(invalid_interval['decision'] == 'ABSTAIN' and 'INTERVAL_INVALID' in invalid_interval['reason_codes'],
          'interval failure ABSTAIN')
    print('  PASS TC62-UQ-005 OOD/data-D/interval failure -> ABSTAIN + supplement path')

    capped = apply_trust_policy({'trust_score': 0.9, 'breakdown': {'d1_ood': 1.0}}, ood)
    check(capped['trust_score'] <= 0.15 and capped['breakdown']['uq_decision'] == 'ABSTAIN',
          'trust score must disclose abstention')
    print('  PASS TC62-UQ-006 legacy trust score is capped by UQ mode')
    print('V6.2 H5 UQ python passed: 6/6')


if __name__ == '__main__':
    main()
