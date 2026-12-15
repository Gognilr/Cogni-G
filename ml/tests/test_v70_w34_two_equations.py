"""W3-4 Q-010: two independent synthetic graph equations through the real WLS engine."""
import sys
from pathlib import Path

_ML_ROOT = str(Path(__file__).resolve().parents[1])
if _ML_ROOT not in sys.path:
    sys.path.insert(0, _ML_ROOT)

from engines.reconciliation import reconcile


def _run(values, measured):
    # From the same 4-column graph as the topology coverage:
    # feed - middle - bypass = 0; middle - product = 0.
    return reconcile({
        'constraints': [[1, -1, -1, 0], [0, 1, 0, -1]],
        'c': [0, 0],
        'y': values,
        'sigma': [1, 1, 1, 1],
        'measured_mask': measured,
        'labels': ['a-feed', 'b-middle', 'c-bypass', 'd-product'],
    })


def test_two_rows_localize_the_only_25_percent_synthetic_drift():
    healthy = _run([100, 60, 40, 60], [True, True, True, True])
    assert healthy['status'] == 'PASSED'
    assert healthy['chi2']['df'] == 2
    assert healthy['localization_capable'] is True
    assert not healthy['eliminated']

    result = _run([100, 75, 40, 60], [True, True, True, True])
    assert result['status'] == 'PASSED_AFTER_ELIMINATION'
    assert [item['label'] for item in result['eliminated']] == ['b-middle']
    assert result['chi2']['df'] == 1
    assert all(abs(x - expected) < 1e-9 for x, expected in zip(result['x_hat'], [100, 60, 40, 60]))


def test_explicit_latent_stream_can_be_observable_without_a_fake_observation():
    result = _run([100, 0, 40, 60], [True, False, True, True])
    assert result['status'] == 'PASSED'
    assert result['chi2']['df'] == 1
    assert result['localization_capable'] is False
    assert result['adjustments'][1] is None
    assert abs(result['x_hat'][1] - 60) < 1e-9


def test_two_unmeasured_streams_in_one_row_are_unobservable():
    result = _run([0, 60, 0, 60], [False, True, False, True])
    assert result['status'] == 'UNOBSERVABLE'
    assert not result['eliminated']
    assert 'x_hat' not in result


def test_two_independent_unmeasured_streams_do_not_get_a_validation_stamp():
    result = _run([0, 60, 40, 0], [False, True, True, False])
    assert result['status'] == 'NO_REDUNDANCY'
    assert result['chi2'] is None
    assert result['localization_capable'] is False
