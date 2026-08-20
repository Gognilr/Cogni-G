"""TC65-R45-UNCERTAINTY-BOUNDS：不确定性分解的取值域必须闭合在 [0, 1]。

`aleatoric_uncertainty` 与 `epistemic_uncertainty` 都是方差量纲的归一化量，
**负值无物理意义**。此前 aleatoric 只夹上界（`min(1.0, …)`），而紧邻的 epistemic
两端都夹（`min(1.0, max(0.0, …))`）——不对称即漏写。分位数交叉（q90 < q10）时
裸差值 `q90 - q10` 为负，实测在 G1 在线基线上产出过 `-0.0027`。

本门直接调用 `engines.training.decompose_uncertainty`，用构造的交叉输入行使
边界，不做源码文本匹配——源码正则守的是"代码里有没有这几个字符串"，不是行为。

**各条断言的鉴别力已实测，不要凭直觉理解**：
  · 反例 A（把 `abs(q90v - q10v)` 改回 `(q90v - q10v)`，保留 clamp）→ **只有 S3 转红**。
    S1/S4 这两条"不得为负"**抓不住它**——`max(0.0, …)` 会把负值夹回 `0.0`，断言照样通过。
    真正有鉴别力的是 S3 断的**具体值**：裸差值下正负宽度互相抵消得 `0.0`（伪装成"零噪声"），
    取绝对值才得 `0.08`。**只断区间不断值，这个 bug 就漏过去了。**
  · 反例 B（保留 `abs`，摘掉 `max(0.0, …)`）→ **6 条全绿，无一转红**。
    即 `abs()` 在位时 clamp 是**不可达的防御**，没有任何输入能逼出它。它是有意保留的
    纵深防御（防止日后有人改动宽度算法时静默重新引入负值），**但本门无法证明它必要**——
    如实标注，不假装 S1/S4 在守它。S1/S4 的价值是函数**输出域契约**：日后若有人用别的
    途径重新引入负值，它们能拦住。

不加载 numpy 之外的任何重依赖，不起服务，不碰模型目录。
"""
import os
import sys
import unittest

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ML_ROOT = os.path.join(REPO_ROOT, 'ml')
if ML_ROOT not in sys.path:
    sys.path.insert(0, ML_ROOT)

import numpy as np  # noqa: E402
from engines.training import decompose_uncertainty  # noqa: E402


def q(value, q10, q90):
    return {'value': value, 'q10': q10, 'q90': q90}


class UncertaintyBoundsTests(unittest.TestCase):

    def test_s1_crossed_quantiles_must_not_produce_negative(self):
        """S1：单目标分位数交叉——修复前正是这条产出 -0.0027。"""
        results = {'t_out': q(100.0, 82.0, 78.0)}   # q90 < q10
        aleatoric, _ = decompose_uncertainty(np, results, ood_score=-0.1, ood_status='in_dist')
        self.assertIsNotNone(aleatoric, 'S1 有可用分位数时不应返回 None')
        self.assertGreaterEqual(aleatoric, 0.0, f'S1 偶然不确定性为负：{aleatoric}')
        self.assertLessEqual(aleatoric, 1.0, f'S1 偶然不确定性越上界：{aleatoric}')

    def test_s2_normal_quantiles_unchanged(self):
        """S2：未交叉时数值口径不得被本次修复改变（abs 对正差值是恒等的）。"""
        results = {'t_out': q(100.0, 78.0, 82.0)}   # 宽度 4/100=0.04 → 0.04/0.5=0.08
        aleatoric, _ = decompose_uncertainty(np, results, ood_score=-0.1, ood_status='in_dist')
        self.assertAlmostEqual(aleatoric, 0.08, places=4,
                               msg=f'S2 正常区间的取值口径被改动了：{aleatoric}')

    def test_s3_mixed_targets_negative_width_cannot_cancel(self):
        """S3：混合目标——交叉项若按裸差值参与均值，会把正常项的宽度抵消掉。

        裸差值下：(+0.04 与 -0.04) 的均值为 0 → aleatoric=0（假装"零噪声"）；
        取绝对值后两项均为 0.04 → 0.08。**0.0 与 0.08 都在 [0,1] 内，所以只断非负
        抓不住这条**，必须断具体值。
        """
        results = {'a': q(100.0, 78.0, 82.0), 'b': q(100.0, 82.0, 78.0)}
        aleatoric, _ = decompose_uncertainty(np, results, ood_score=-0.1, ood_status='in_dist')
        self.assertAlmostEqual(aleatoric, 0.08, places=4,
                               msg=f'S3 交叉项抵消了正常项，实际={aleatoric}（裸差值会得 0.0）')

    def test_s4_all_crossed_must_stay_nonnegative(self):
        """S4：全部目标都交叉——夹下界这一层的独立证据。"""
        results = {'a': q(50.0, 30.0, 10.0), 'b': q(50.0, 40.0, 20.0)}
        aleatoric, _ = decompose_uncertainty(np, results, ood_score=None, ood_status='unknown')
        self.assertGreaterEqual(aleatoric, 0.0, f'S4 偶然不确定性为负：{aleatoric}')

    def test_s5_epistemic_bounds_and_fallback(self):
        """S5：认知不确定性两端夹紧，且 ood_score 缺失时走状态映射。"""
        for score, expected in ((0.0, 0.0), (-0.25, 0.5), (-0.5, 1.0), (-9.9, 1.0), (0.9, 0.0)):
            _, epistemic = decompose_uncertainty(np, {}, ood_score=score, ood_status='in_dist')
            self.assertAlmostEqual(epistemic, expected, places=4,
                                   msg=f'S5 ood_score={score} 得 {epistemic}，期望 {expected}')
        for status, expected in (('in_dist', 0.1), ('near_boundary', 0.5),
                                 ('out_of_dist', 0.9), ('unknown', 0.5), ('乱写', 0.5)):
            _, epistemic = decompose_uncertainty(np, {}, ood_score=None, ood_status=status)
            self.assertAlmostEqual(epistemic, expected, places=4,
                                   msg=f'S5 回退 {status} 得 {epistemic}，期望 {expected}')

    def test_s6_missing_quantiles_return_none_not_zero(self):
        """S6：没有分位数时必须返回 None（缺证），不能伪造成 0（零噪声）。"""
        results = {'a': {'value': 100.0, 'q10': None, 'q90': None}}
        aleatoric, _ = decompose_uncertainty(np, results, ood_score=-0.1, ood_status='in_dist')
        self.assertIsNone(aleatoric, f'S6 缺分位数时把缺证伪造成了数值：{aleatoric}')


if __name__ == '__main__':
    runner = unittest.TextTestRunner(verbosity=2)
    suite = unittest.TestLoader().loadTestsFromTestCase(UncertaintyBoundsTests)
    result = runner.run(suite)
    if result.wasSuccessful():
        print('TC65-R45-UNCERTAINTY-BOUNDS GREEN')
    sys.exit(0 if result.wasSuccessful() else 1)
