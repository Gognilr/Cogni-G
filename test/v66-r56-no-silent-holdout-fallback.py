"""TC66-R56-NO-SILENT-HOLDOUT-FALLBACK：结构化验证不可用时，不得伪造一个可用的验证指标。

`training.py` 原有三段并列的 `metrics[target]` 赋值：

  1. `if cv_maes:`                                          → 正常 CV 指标
  2. `if target not in metrics and not validation_info['available']:`
                                                            → 如实报 available=False + 原因
  3. `if target not in metrics:`                            → **holdout 回退**：取末尾 20% 跑一次，
                                                               写成 `validation_mode:'holdout',
                                                               validation_available: True`

第 3 段被 R56 **退役删除**，两个理由都是实测得来的：

① **不可达**。`available` 只由 `_build_validation_splits` 末尾的 `bool(splits)` 置真
   （所有早退分支都保持初始 `False`），所以 `available=True ⟹ splits 非空 ⟹ 每折无条件
   追加 `cv_maes` ⟹ 第 1 段已填上 metrics`；`available=False` 则由第 2 段填上。两边夹死。
   实测 26 组配置（n=5…120 跨 <10 边界、五种算法、random_kfold / group_batch /
   time_rolling 的字段缺失与不可解析变体）**无一产出** `validation_mode:'holdout'`。

② **即使接进来也不该要**。第 2 段的注释已经定了调子：结构化验证不可用时仍允许训练
   最终模型，**但不能把一次普通 holdout 当作 group/time 验证结果**。第 3 段做的恰恰是
   这件事，还会把 `validation_available` 写成 `True`——接进链等于制造虚假的工业验证证据。
   所以是"命题不成立"而不是"工作量不够"。

本门守的是**能力**，不是"那几行被删掉了"：验证不可用时必须如实报 `available=False`
＋ 结构化原因，且全流程不得出现 `validation_mode:'holdout'`；同时最终模型仍要训练出来
（不得把"拒绝伪造验证"做成"拒绝训练"）。

反例两组，均已实跑：
  · **B：把第 3 段加回来并让它可达**（同时删掉第 2 段）→ exit `1`，
    S2/S3（各 3 个 subTest）与 S5/S6 全红。
  · **A：把第 3 段加回来但保留第 2 段（仍不可达）** → exit `0`，全绿。

🔴 **A 全绿是有意为之的覆盖边界，不是漏网**：本门守的是"不得产出 holdout
验证结论"这个**能力**，不是"那几行代码在不在"。死代码本身不产生错误结论，
所以不该红；一旦有人把它**接通**，危害当场出现，B 就会把它拦下。代价是：
"有人把死代码加回去但不接通"本门拓不住——如实声明，不拿源码正则去补。

S5 是防恒真护栏：先证明夹具真的走进了"验证不可用"分支，否则 S2/S3 恒真。
"""
import os
import sys
import time
import unittest

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ML_ROOT = os.path.join(REPO_ROOT, 'ml')
if ML_ROOT not in sys.path:
    sys.path.insert(0, ML_ROOT)

import engines.training as training_mod  # noqa: E402
from engines.training import TrainingEngine  # noqa: E402

FEATURES = ['r56_a', 'r56_b', 'r56_c']
LABEL = 'r56_y'


def _lcg(seed):
    state = seed & 0xFFFFFFFF

    def nxt():
        nonlocal state
        state = (state * 1664525 + 1013904223) & 0xFFFFFFFF
        return state / 4294967296.0
    return nxt


def make_pool(count, time_field=None, time_kind='ok'):
    rand = _lcg(20260909)
    rows = []
    for i in range(count):
        a = 100 + rand() * 40
        b = 250 + rand() * 100
        c = 90 + rand() * 20
        noise = (rand() - 0.5) * 2.0
        row = {'r56_a': round(a, 4), 'r56_b': round(b, 4), 'r56_c': round(c, 4),
               'r56_y': round(0.6 * c + 0.15 * a - 0.02 * b + 12 + noise, 4),
               '_task_id': 70000 + i,
               '_recorded_at': '2026-08-01T00:00:00+00:00'}
        if time_field:
            row[time_field] = None if (time_kind == 'bad' and i % 9 == 0) else 20260800 + i
        rows.append(row)
    return rows


def run_training(model_dir, pool, mode='random_kfold', time_field=None, folds=5):
    """跑一次完整训练，返回 (metrics[LABEL], 是否产出了模型)。"""
    os.makedirs(model_dir, exist_ok=True)
    training_mod.ML_MODEL_DIR = model_dir
    engine = TrainingEngine('R56G')
    schema = engine.set_schema(FEATURES, [LABEL], 'xgboost', {}, False, {}, False,
                               mode, None, time_field, folds)
    if schema.get('ok') is False:
        raise AssertionError(f'schema 被拒，本用例无法构成证据：{schema}')
    accepted = engine.add_samples(pool, replace_pool=True)
    if not accepted.get('ok'):
        raise AssertionError(f'样本入池被拒：{accepted}')
    deadline = time.time() + 600
    while time.time() < deadline:
        status = engine.get_status()
        if status.get('status') in ('ready', 'error') or status.get('model_loaded'):
            break
        time.sleep(0.2)
    status = engine.get_status()
    if status.get('status') == 'error':
        raise AssertionError(f'训练失败：{status}')
    return (status.get('metrics') or {}).get(LABEL) or {}, bool(engine._models)


class NoSilentHoldoutFallbackTests(unittest.TestCase):

    _tmp_root = None
    _counter = 0
    _cache = {}

    # "结构化验证不可用"的真实触发方式（均已实测能走到那条分支）。
    # ⚠ 原先还有第三种「time_rolling 不声明时间字段」：训练引擎后来改成在 set_schema 就
    # fail-closed 拒收（更早、更强），它已走不到"验证不可用"分支——改由 S7 断言那次拒收，
    # 不能留在这里，否则整组用例在遍历时一起崩（2026-09-27 夜间链照出）。
    UNAVAILABLE_CASES = {
        'sample_below_kfold_floor': dict(count=9, mode='random_kfold', time_field=None),
        'time_rolling_unparsable': dict(count=40, mode='time_rolling', time_field='sample_at',
                                        time_kind='bad'),
    }

    @classmethod
    def setUpClass(cls):
        import tempfile
        cls._tmp_root = tempfile.mkdtemp(prefix='v66r56-')
        cls._orig_model_dir = training_mod.ML_MODEL_DIR

    @classmethod
    def tearDownClass(cls):
        import shutil
        training_mod.ML_MODEL_DIR = cls._orig_model_dir
        shutil.rmtree(cls._tmp_root, ignore_errors=True)

    @classmethod
    def _run(cls, key, count, mode, time_field, time_kind='ok', folds=5):
        if key not in cls._cache:
            cls._counter += 1
            path = os.path.join(cls._tmp_root, f'm{cls._counter}')
            pool = make_pool(count, time_field, time_kind)
            cls._cache[key] = run_training(path, pool, mode, time_field, folds)
        return cls._cache[key]

    def _unavailable_runs(self):
        for name, spec in self.UNAVAILABLE_CASES.items():
            metric, trained = self._run(name, spec['count'], spec['mode'],
                                        spec.get('time_field'), spec.get('time_kind', 'ok'))
            yield name, metric, trained

    # ── 正常路径不受影响 ──────────────────────────────────────────────────
    def test_s1_normal_cv_path_is_unchanged(self):
        """S1：CV 可用时仍如实报结构化验证，退役 holdout 不得改变正常路径。"""
        metric, trained = self._run('normal', 40, 'random_kfold', None)
        self.assertTrue(trained, 'S1 正常路径未产出模型')
        self.assertIs(metric.get('validation_available'), True)
        self.assertEqual(metric.get('validation_mode'), 'random_kfold')
        self.assertGreaterEqual(int(metric.get('cv_folds') or 0), 2,
                                f'S1 折数异常：{metric.get("cv_folds")}')
        self.assertIsNotNone(metric.get('mae'), 'S1 正常路径应给出 MAE')

    # ── 核心能力 ──────────────────────────────────────────────────────────
    def test_s2_unavailable_validation_never_reports_holdout(self):
        """S2 反例锚点：验证不可用时，绝不能出现 `validation_mode:'holdout'`。

        把 holdout 回退段加回来并让它可达，这条必红——它会把一次普通末尾切分
        报成一个"可用"的验证结果。
        """
        for name, metric, _ in self._unavailable_runs():
            with self.subTest(case=name):
                self.assertNotEqual(metric.get('validation_mode'), 'holdout',
                                    f'S2 {name} 用 holdout 冒充了结构化验证：{metric}')

    def test_s3_unavailable_validation_is_declared_not_faked(self):
        """S3 反例锚点：必须如实报 available=False、折数 0、指标为空，并给出原因文本。

        "指标为空"是关键——给出一个数就等于给出了一个可被引用的验证结论。
        """
        for name, metric, _ in self._unavailable_runs():
            with self.subTest(case=name):
                self.assertIs(metric.get('validation_available'), False,
                              f'S3 {name} 未如实声明验证不可用：{metric}')
                self.assertEqual(metric.get('cv_folds'), 0,
                                 f'S3 {name} 折数应为 0：{metric.get("cv_folds")}')
                self.assertIsNone(metric.get('mae'), f'S3 {name} 不得给出 MAE：{metric}')
                self.assertIsNone(metric.get('r2'), f'S3 {name} 不得给出 R²：{metric}')
                warning = metric.get('validation_warning')
                self.assertTrue(isinstance(warning, str) and warning.strip(),
                                f'S3 {name} 缺少结构化原因文本：{warning!r}')

    def test_s4_model_is_still_trained_when_validation_unavailable(self):
        """S4：拒绝伪造验证 ≠ 拒绝训练。最终模型仍须产出，否则是把缺陷修过头。"""
        for name, metric, trained in self._unavailable_runs():
            with self.subTest(case=name):
                self.assertTrue(trained, f'S4 {name} 验证不可用时连模型都没训出来')
                self.assertGreaterEqual(int(metric.get('samples') or 0), 1,
                                        f'S4 {name} 未记录样本量：{metric}')

    # ── 防恒真护栏 ────────────────────────────────────────────────────────
    def test_s5_fixture_really_enters_the_unavailable_branch(self):
        """S5 护栏：每个不可用用例都必须真的走进"验证不可用"分支，否则 S2/S3 恒真。

        若哪天切分逻辑放宽、这些配置重新变成"验证可用"，本条会转红，提示夹具失效——
        而不是让 S2/S3 悄悄变成不测任何东西。
        """
        entered = []
        for name, metric, _ in self._unavailable_runs():
            if metric.get('validation_available') is False and metric.get('cv_folds') == 0:
                entered.append(name)
        self.assertEqual(sorted(entered), sorted(self.UNAVAILABLE_CASES),
                         f'S5 只有 {entered} 走进了不可用分支，其余用例已失效')

    def test_s6_no_reachable_path_produces_a_holdout_metric(self):
        """S6：跨"可用/不可用"两类路径统一复核，全局不得出现 holdout 指标。

        与 S2 的区别：S2 只看不可用用例，本条把正常路径也纳进来，守的是
        "整条训练链上不存在任何产出 holdout 验证结论的出口"。
        """
        modes = [('normal', self._run('normal', 40, 'random_kfold', None)[0])]
        modes += [(name, metric) for name, metric, _ in self._unavailable_runs()]
        offenders = [name for name, metric in modes if metric.get('validation_mode') == 'holdout']
        self.assertEqual(offenders, [],
                         f'S6 以下路径产出了 holdout 验证结论：{offenders}')

    def test_s7_time_rolling_without_time_field_is_rejected_at_schema(self):
        """S7：time_rolling 不声明时间字段，必须在 set_schema 就被拒收，训练根本不开始。

        这是比"训完再如实报验证不可用"更早的一道闸；它若退回可训练，本条转红，
        那时应把该触发方式放回 UNAVAILABLE_CASES 让 S2–S6 继续看守。
        """
        path = os.path.join(self._tmp_root, 's7')
        os.makedirs(path, exist_ok=True)
        training_mod.ML_MODEL_DIR = path
        engine = TrainingEngine('R56S7')
        schema = engine.set_schema(FEATURES, [LABEL], 'xgboost', {}, False, {}, False,
                                   'time_rolling', None, None, 5)
        self.assertIs(schema.get('ok'), False, f'S7 未声明时间字段的 time_rolling 被接受了：{schema}')
        self.assertIn('时间字段', str(schema.get('error') or ''), f'S7 拒收原因未点名时间字段：{schema}')


if __name__ == '__main__':
    runner = unittest.TextTestRunner(verbosity=2)
    suite = unittest.TestLoader().loadTestsFromTestCase(NoSilentHoldoutFallbackTests)
    result = runner.run(suite)
    if result.wasSuccessful():
        print('TC66-R56-NO-SILENT-HOLDOUT-FALLBACK GREEN')
    sys.exit(0 if result.wasSuccessful() else 1)
