"""TC65-R46-ADAPTIVE-UQ：H5 自适应不确定性校准必须能接受 numpy 数组入参。

`build_adaptive_calibration()` 原本写成 `list(y_values or [])`。调用方
（`training.py` 的 H5 段）传进来的是 **numpy 数组**，`array or []` 会触发 numpy 的
`__bool__`，多元素数组直接抛
`ValueError: The truth value of an array with more than one element is ambiguous`。

该异常被调用点的 `except` 吞成 `ADAPTIVE_CALIBRATION_BUILD_FAILED` 状态位，于是
**整个 H5 自适应不确定性校准从未真正生成过**，每次训练都静默回退到既有区间。之所以
长期没被发现，是因为侧车 stdout 是块缓冲、进程被 kill 时缓冲区丢失——那行
`[ML] H5 adaptive UQ calibration build failed` 告警在测试日志里根本看不到
（要加 `PYTHONUNBUFFERED=1` 才现形）。

反例判据（把修复退回 `list(x or [])`，这些断言必须转红）：
  · S1 numpy 入参会抛 ValueError → 红；
  · S2/S3 的 None 与空数组入参**仍然是绿的**（`None or []` 与 `array([]) or []` 都不抛），
    所以**只测 None/空值抓不住这个 bug**——必须用多元素 numpy 数组。这一条已实测。
"""
import os
import sys
import unittest

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ML_ROOT = os.path.join(REPO_ROOT, 'ml')
if ML_ROOT not in sys.path:
    sys.path.insert(0, ML_ROOT)

import numpy as np  # noqa: E402
from engines.uncertainty import build_adaptive_calibration  # noqa: E402


class AdaptiveUqCalibrationTests(unittest.TestCase):

    def test_s1_numpy_arrays_must_build_not_raise(self):
        """S1：多元素 numpy 数组入参——修复前正是这条抛 ValueError。"""
        y = np.array([1.0, 2.0, 3.0, 4.0, 5.0, 6.0])
        p = np.array([1.1, 2.1, 2.9, 4.2, 5.1, 5.8])
        rows = [{'process_code': 'G1C'}] * 6
        result = build_adaptive_calibration(y, p, rows, nominal_coverage=0.9,
                                            min_group_n=2, process_code='G1C')
        self.assertEqual(result.get('status'), 'available',
                         f'S1 numpy 入参未能生成校准：{result}')
        self.assertEqual(result.get('calibration_n'), 6,
                         f'S1 校准样本数不对：{result.get("calibration_n")}')
        self.assertIsNotNone(result.get('global_margin'), 'S1 未产出全局裕度')
        self.assertIn('process_code', result.get('scope_axes') or [],
                      f'S1 未按 process_code 建立作用域：{result.get("scope_axes")}')

    def test_s2_none_inputs_stay_unavailable(self):
        """S2：None 入参优雅降级为 unavailable，不抛。"""
        result = build_adaptive_calibration(None, None, None)
        self.assertEqual(result.get('status'), 'unavailable', f'S2 实得：{result}')

    def test_s3_empty_arrays_stay_unavailable(self):
        """S3：空 numpy 数组同样优雅降级，不能伪造出校准。"""
        result = build_adaptive_calibration(np.array([]), np.array([]), [])
        self.assertEqual(result.get('status'), 'unavailable', f'S3 实得：{result}')
        self.assertEqual(result.get('calibration_n'), 0)

    def test_s4_length_mismatch_still_raises(self):
        """S4：长度不一致仍必须响亮失败——修复不得顺手放宽这条既有校验。"""
        with self.assertRaises(ValueError):
            build_adaptive_calibration(np.array([1.0, 2.0]), np.array([1.0]), [])

    def test_s5_python_lists_unchanged(self):
        """S5：原本就能用的 list 入参口径不得被改动。"""
        result = build_adaptive_calibration([1.0, 2.0, 3.0, 4.0], [1.1, 2.1, 2.9, 4.2],
                                            [{'process_code': 'G1C'}] * 4,
                                            nominal_coverage=0.9, min_group_n=2)
        self.assertEqual(result.get('status'), 'available')
        self.assertEqual(result.get('calibration_n'), 4)


if __name__ == '__main__':
    runner = unittest.TextTestRunner(verbosity=2)
    suite = unittest.TestLoader().loadTestsFromTestCase(AdaptiveUqCalibrationTests)
    result = runner.run(suite)
    if result.wasSuccessful():
        print('TC65-R46-ADAPTIVE-UQ GREEN')
    sys.exit(0 if result.wasSuccessful() else 1)
