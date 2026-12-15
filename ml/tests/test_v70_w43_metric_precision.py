"""06-K: dimensionless synthetic folds. No training, networking or model registration."""
import json
from pathlib import Path
import sys
import unittest

import numpy as np
from sklearn.metrics import r2_score
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from engines.training import _defined_fold_r2, _validation_error_summary


class MetricPrecision(unittest.TestCase):
    def test_cv_summary(self):
        tiny = _validation_error_summary(np, [1.e-9, 3.e-9], [0., -0.5])
        self.assertAlmostEqual(tiny['mae'], 2.e-9, places=18)
        self.assertGreater(tiny['mae_std'], 0)
        self.assertEqual(tiny['r2'], -0.25)
        self.assertEqual(_validation_error_summary(np, [0.], [1.])['mae'], 0.)
        with self.assertRaises(ValueError):
            _validation_error_summary(np, [float('nan')], [1.])

    def test_no_fabricated_r2(self):
        for y in [[1.], [2., 2.], [1., np.nan]]:
            self.assertIsNone(_defined_fold_r2(np, r2_score, y, y))
        self.assertEqual(_defined_fold_r2(np, r2_score, [1.,2.], [1.,2.]), 1.)
        for missing in [None, float('nan'), float('inf')]:
            metrics = _validation_error_summary(np, [0.1, 0.3], [0.9, missing])
            self.assertIsNone(metrics['r2'])
            self.assertIsNone(metrics['r2_std'])
            self.assertGreater(metrics['mae'], 0)
            json.dumps(metrics, allow_nan=False)


if __name__ == '__main__':
    run = unittest.main(exit=False)
    if not run.result.wasSuccessful() or run.result.testsRun != 2:
        sys.exit(1)
    print('PASS Q072 PRECISION AND UNDEFINED R2')
