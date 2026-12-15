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
            'target_scale': 8.0,  # Synthetic training std, deliberately distinct from the point.
            'interval_calibration': {'status': 'available', 'calibrated': True},
        }
    }


def domain(level):
    return {'level': level, 'formal_recommendation_allowed': level == 'IN_DOMAIN'}


def check_abstention(result, reason, label):
    check(result['decision'] == 'ABSTAIN' and result['reason_codes'] == [reason],
          f"{label}: {result['decision']} {result['reason_codes']}")
    check(not result['formal_recommendation_allowed'] and not result['display_prediction_allowed']
          and result['action_limit'] == 'NO_ACTION' and result['supplement_evidence'],
          f'{label}: block prediction and provide a supplement path')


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

    def in_domain(predictions, grade='A', covered=3):
        return evaluate_uncertainty(
            predictions, 'in_dist', domain('IN_DOMAIN'),
            input_coverage={'covered': covered, 'total': 3},
            context={'data_quality': {'grade': grade}},
        )

    good = in_domain(prediction())
    check(good['decision'] == 'PREDICT' and good['formal_recommendation_allowed'], 'PREDICT')
    check(good['interval']['targets'][0]['relative_width'] == 0.25, 'width / training std')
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
    check_abstention(ood, 'OUT_OF_DOMAIN', 'out of domain')
    check_abstention(in_domain(prediction(), covered=1), 'KEY_FEATURES_MISSING', 'low coverage')
    check_abstention(in_domain(prediction(), grade='D'), 'DATA_QUALITY_D', 'grade D, full coverage')
    check_abstention(in_domain(prediction(low=None, high=None)), 'INTERVAL_INVALID', 'missing bounds')
    uncalibrated = prediction()
    uncalibrated['y']['interval_calibration'] = {'status': 'unavailable'}
    check_abstention(in_domain(uncalibrated), 'INTERVAL_INVALID', 'uncalibrated')

    # V7 Q-078: otherwise valid bounds must not mask a missing/invalid training scale.
    missing = object()
    for scale in (missing, None, 0, -1, 'bad', float('nan'), float('inf'), -float('inf')):
        sample = prediction()
        if scale is missing:
            del sample['y']['target_scale']
        else:
            sample['y']['target_scale'] = scale
        result = in_domain(sample)
        label = 'missing scale' if scale is missing else f'scale {scale!r}'
        check_abstention(result, 'INTERVAL_INVALID', label)
        check(result['interval']['targets'][0]['status'] == 'target_scale_unavailable',
              f'wrong scale diagnosis: {label}')
    print('  PASS TC62-UQ-005 OOD/coverage/data-D/bounds/calibration/scale -> ABSTAIN + supplement path')

    capped = apply_trust_policy({'trust_score': 0.9, 'breakdown': {'d1_ood': 1.0}}, ood)
    check(capped['trust_score'] <= 0.15 and capped['breakdown']['uq_decision'] == 'ABSTAIN',
          'trust score must disclose abstention')
    print('  PASS TC62-UQ-006 legacy trust score is capped by UQ mode')
    print('V6.2 H5 UQ python passed: 6/6')


if __name__ == '__main__':
    main()
