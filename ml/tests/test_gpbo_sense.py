"""Focused regression checks for V5.5 A1 DOE EI direction semantics.

Run from repository root:
    ml/.venv/Scripts/python.exe ml/tests/test_gpbo_sense.py
"""
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import numpy as np
from engines.gpbo import _expected_improvement, _suggest_sampling_handler


def main():
    # For maximize, a point above the incumbent has more EI than one below it.
    maximize = _expected_improvement(
        np, np.array([11.0, 9.0]), np.array([0.2, 0.2]), 10.0, sense='maximize'
    )
    assert maximize[0] > maximize[1], maximize

    # For minimize, the same ordering must reverse.
    minimize = _expected_improvement(
        np, np.array([11.0, 9.0]), np.array([0.2, 0.2]), 10.0, sense='minimize'
    )
    assert minimize[1] > minimize[0], minimize

    # The compatibility default is the historical minimization direction.
    default = _expected_improvement(np, np.array([11.0]), np.array([0.2]), 10.0)
    assert np.allclose(default, minimize[:1])

    # A DOE campaign passes an explicit target. It must never fall back to the
    # first trained target when that target is unavailable.
    class Engine:
        _models = {'available_target': object()}
        _target_cols = ['available_target']
        _scaler = object()
        _feature_cols = ['x']

    unavailable = _suggest_sampling_handler(Engine(), {
        'bounds': {'x': [0.0, 1.0]},
        'target': 'missing_target',
        'sense': 'maximize',
    })
    assert unavailable['ok'] is False
    assert unavailable['code'] == 'TARGET_UNAVAILABLE'
    assert unavailable['available_targets'] == ['available_target']
    print('PASS: gpbo EI honors maximize/minimize and explicit targets fail closed')


if __name__ == '__main__':
    main()
