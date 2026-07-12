"""Focused regression checks for V5.5 A1 DOE EI direction semantics.

Run from repository root:
    ml/.venv/Scripts/python.exe ml/tests/test_gpbo_sense.py
"""
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import numpy as np
from engines.gpbo import _expected_improvement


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
    print('PASS: gpbo EI honors maximize/minimize and defaults to minimize')


if __name__ == '__main__':
    main()
