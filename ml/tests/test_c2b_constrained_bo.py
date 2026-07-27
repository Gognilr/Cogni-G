"""C2b 专项：约束必须在采集函数评分前生效，机理区间无法证明时必须 fail-closed。"""
import os
import sys
import unittest

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from engines.gpbo import _constrained_candidate_mask, _mechanism_interval_check


class C2bConstrainedBoTests(unittest.TestCase):
    def test_hard_limit_and_step_limit_are_removed_before_scoring(self):
        candidates = np.asarray([[11.0], [14.0], [18.0]])
        keep, _, error, _ = _constrained_candidate_mask(
            np, candidates, ['temperature'], {'temperature': 10.0},
            {'temperature': [0.0, 15.0]}, {'temperature': 3.0}, {'temperature': 10.0},
            {'temperature': 0.1}, [],
        )
        self.assertIsNone(error)
        self.assertEqual(keep.tolist(), [True, False, False])

    def test_step_limit_requires_explicit_current_value(self):
        keep, _, error, _ = _constrained_candidate_mask(
            np, np.asarray([[11.0]]), ['temperature'], {'temperature': 10.0},
            {}, {'temperature': 3.0}, {}, {'temperature': 0.1}, [],
        )
        self.assertEqual(keep.tolist(), [False])
        self.assertEqual(error, 'MAX_STEP_BASELINE_UNAVAILABLE: temperature')

    def test_range_interval_must_be_wholly_inside_window(self):
        rule = {'id': 1, 'name': '温度窗', 'expr': {'t': 'field', 'code': 'temperature'},
                'criterion_type': 'range', 'range_lo': 10.0, 'range_hi': 12.0}
        passed, evidence, reason = _mechanism_interval_check([rule], {'temperature': (10.2, 11.8)}, {'temperature': (10.0, 10.0)})
        self.assertTrue(passed, reason)
        self.assertTrue(evidence[0]['passed'])
        passed, _, reason = _mechanism_interval_check([rule], {'temperature': (9.9, 11.8)}, {'temperature': (10.0, 10.0)})
        self.assertFalse(passed)
        self.assertIn('MECHANISM_INTERVAL_UNPROVEN', reason)

    def test_missing_precision_for_hard_mechanism_fails_closed(self):
        rule = {'id': 2, 'name': '温度窗', 'expr': {'t': 'field', 'code': 'temperature'},
                'criterion_type': 'range', 'range_lo': 0.0, 'range_hi': 20.0}
        keep, _, error, _ = _constrained_candidate_mask(
            np, np.asarray([[10.0]]), ['temperature'], {'temperature': 10.0}, {}, {}, {}, {}, [rule],
        )
        self.assertEqual(keep.tolist(), [False])
        self.assertIsNone(error)  # 原因按候选记录，调用方不会把它拿去评分。

    def test_ratio_interval_near_baseline_is_provably_safe(self):
        rule = {'id': 3, 'name': '比例保持', 'expr': {'t': 'field', 'code': 'flow'},
                'criterion_type': 'ratio', 'deviation_pct': 10.0}
        passed, evidence, reason = _mechanism_interval_check([rule], {'flow': (100.0, 102.0)}, {'flow': (100.0, 100.0)})
        self.assertTrue(passed, reason)
        self.assertEqual(evidence[0]['ratio_interval'], [1.0, 1.02])


if __name__ == '__main__':
    unittest.main()
