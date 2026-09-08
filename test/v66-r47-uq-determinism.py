"""TC66-R47-UQ-DETERMINISM：训练必须与墙上时钟无关，同一份数据池重训得到同一个模型。

R46 让 H5 自适应校准第一次真正参与计算之后，V6.5 记下的现象是：同一份未变化的数据池
连训三轮，两两相差 28/29 个字段，全部集中在预测期及其下游。V6.6 R47 的归因实测
（同进程连训四轮，每轮间隔 30 秒）把变量收窄到了唯一一个：

  · `_sample_weight` 逐轮为 0.865991 / 0.865990 / 0.865988 / 0.865987；
  · **只有**吃权重的三个工件变——主模型、q10、q90 的 `save_raw` 哈希每轮都变；
  · **不吃权重**的 CV/OOF 工件逐位不变——`train_metrics`、`calibration_residuals`、
    `cqr_calibration`、`interval_calibration`、`feature_medians` 四轮完全相同
    （CV 折的 `xgb.DMatrix` 不传 weight，最终全量模型传）。

根因在 `_pool_to_dataframe` 的时间衰减权重：`decay = exp(-λ·(now - recorded))`，
再 `round(w, 6)`。以当前时刻为基准，每过约 26 秒（1e-6 量化步）全体权重就整体挪一格。
而这个基准**没有业务含义**——衰减语义只由样本之间的相对新旧决定，基准时刻只是给所有
权重乘一个公共常数；它之所以能改变模型，是因为 XGBoost 的 `reg_lambda` /
`min_child_weight` 是绝对量（叶值 = -G/(H+λ)）。

修法：基准改为「池内最新样本」（`compute_time_decay_factors`），全程不读时钟。

反例判据（把基准退回 `datetime.now()`，下列断言必须转红）：
  · S2 时间戳整体平移 → 因子逐位不变。旧实现下平移改变 `now - recorded`，必红。
  · S5 端到端：两次训练之间把池内时间戳整体平移 +5 天 → 三个 booster 哈希逐位相同。
    旧实现下必红。**平移全体时间戳与拨动 now 在数学上等价**，所以这条不依赖 sleep、
    不依赖机器快慢，也不会随夹具里的固定日期到期而失效。
  · S6 是防「把功能删掉换取确定性」的护栏：权重必须真的进入最终模型。若有人直接不传
    weight，S2/S5 会恒真而 S6 转红。
"""
import hashlib
import os
import sys
import time
import unittest
from datetime import datetime, timedelta, timezone

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ML_ROOT = os.path.join(REPO_ROOT, 'ml')
if ML_ROOT not in sys.path:
    sys.path.insert(0, ML_ROOT)

import engines.training as training_mod  # noqa: E402
from engines.training import (  # noqa: E402
    TrainingEngine, compute_time_decay_factors, TIME_DECAY_HALF_LIFE_DAYS,
)

PROCESS_CODE = 'R47D'
FEATURES = ['r47_temp_c', 'r47_press_kpa', 'r47_f_in']
LABEL = 'r47_f_out'
BASE_TIME = datetime(2026, 8, 1, tzinfo=timezone.utc)


def _lcg(seed):
    state = seed & 0xFFFFFFFF

    def nxt():
        nonlocal state
        state = (state * 1664525 + 1013904223) & 0xFFFFFFFF
        return state / 4294967296.0
    return nxt


def make_samples(count=90, shift_days=0.0, spread_days=0.0):
    """确定性样本；`shift_days` 整体平移全部时间戳，`spread_days` 拉开样本间新旧差。"""
    rand = _lcg(20260801)
    base = BASE_TIME + timedelta(days=shift_days)
    out = []
    for i in range(count):
        temp = 100 + rand() * 40
        press = 250 + rand() * 100
        fin = 90 + rand() * 20
        noise = (rand() - 0.5) * 0.8
        fout = 0.6 * fin + 0.15 * temp - 0.02 * press + 12 + noise
        recorded = base - timedelta(days=spread_days * (i / max(1, count - 1)))
        out.append({
            'r47_temp_c': round(temp, 4),
            'r47_press_kpa': round(press, 4),
            'r47_f_in': round(fin, 4),
            'r47_f_out': round(fout, 4),
            '_task_id': 40000 + i,
            '_recorded_at': recorded.isoformat(),
        })
    return out


def _booster_hash(booster):
    return hashlib.sha256(bytes(booster.save_raw('json'))).hexdigest()


def train_once(model_dir, samples):
    """在隔离目录里跑一次完整训练，返回可逐位比对的工件指纹。"""
    os.makedirs(model_dir, exist_ok=True)
    training_mod.ML_MODEL_DIR = model_dir
    engine = TrainingEngine(PROCESS_CODE)
    engine.set_schema(FEATURES, [LABEL], 'xgboost', {}, False, {}, False,
                      'random_kfold', None, None, 5)
    accepted = engine.add_samples(samples, replace_pool=True)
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
    if not engine._models:
        raise AssertionError(f'训练未产出模型：{status}')
    return {
        'main': {t: _booster_hash(b) for t, b in engine._models.items()},
        'q10': {t: _booster_hash(b) for t, b in engine._q10_models.items()},
        'q90': {t: _booster_hash(b) for t, b in engine._q90_models.items()},
        'interval_calibration': repr(engine._interval_calibration),
        'calibration_residuals': repr(engine._calibration_residuals),
    }


class TimeDecayDeterminismTests(unittest.TestCase):

    _tmp_root = None
    _counter = 0

    @classmethod
    def setUpClass(cls):
        import tempfile
        cls._tmp_root = tempfile.mkdtemp(prefix='v66r47-')
        cls._orig_model_dir = training_mod.ML_MODEL_DIR

    @classmethod
    def tearDownClass(cls):
        import shutil
        training_mod.ML_MODEL_DIR = cls._orig_model_dir
        shutil.rmtree(cls._tmp_root, ignore_errors=True)

    def _fresh_dir(self):
        type(self)._counter += 1
        return os.path.join(self._tmp_root, f'm{type(self)._counter}')

    # ── 纯函数层 ──────────────────────────────────────────────────────────
    def test_s1_same_pool_same_factors(self):
        """S1：同一份时间戳重复计算，因子逐位相同（确定性的最低要求）。"""
        stamps = [s['_recorded_at'] for s in make_samples(30, spread_days=200)]
        first = compute_time_decay_factors(stamps)
        second = compute_time_decay_factors(stamps)
        self.assertEqual(first, second, 'S1 同一入参两次计算结果不一致')

    def test_s2_factors_are_translation_invariant(self):
        """S2 反例锚点：全体时间戳平移，因子必须逐位不变。

        平移全体时间戳 ≡ 拨动 `now`。旧实现以 `now` 为基准，平移会改变 days_old，
        这条必红。
        """
        stamps_a = [s['_recorded_at'] for s in make_samples(30, spread_days=200)]
        stamps_b = [s['_recorded_at'] for s in make_samples(30, shift_days=-3650, spread_days=200)]
        self.assertNotEqual(stamps_a, stamps_b, 'S2 夹具没真的平移时间戳，断言会恒真')
        self.assertEqual(compute_time_decay_factors(stamps_a),
                         compute_time_decay_factors(stamps_b),
                         'S2 时间衰减因子随时间戳整体平移而变——基准仍挂在墙上时钟')

    def test_s3_relative_semantics_preserved(self):
        """S3：修复不得改变加权语义——半衰期仍是 180 天，比值与旧公式一致。"""
        stamps = [
            BASE_TIME.isoformat(),
            (BASE_TIME - timedelta(days=TIME_DECAY_HALF_LIFE_DAYS)).isoformat(),
            (BASE_TIME - timedelta(days=2 * TIME_DECAY_HALF_LIFE_DAYS)).isoformat(),
        ]
        factors = compute_time_decay_factors(stamps)
        self.assertAlmostEqual(factors[0], 1.0, places=12, msg='S3 最新样本因子应为 1.0')
        self.assertAlmostEqual(factors[1], 0.5, places=12, msg='S3 半衰期处应减半')
        self.assertAlmostEqual(factors[2], 0.25, places=12, msg='S3 两个半衰期处应为 0.25')

    def test_s4_unknown_timestamp_is_treated_as_newest(self):
        """S4：缺失/不可解析时间戳按「最新」处理（因子 1.0），与原实现口径一致。"""
        stamps = [BASE_TIME.isoformat(), None, 'not-a-timestamp',
                  (BASE_TIME - timedelta(days=TIME_DECAY_HALF_LIFE_DAYS)).isoformat()]
        factors = compute_time_decay_factors(stamps)
        self.assertEqual(factors[1], 1.0, 'S4 缺失时间戳不得被当作最旧样本惩罚')
        self.assertEqual(factors[2], 1.0, 'S4 不可解析时间戳不得被当作最旧样本惩罚')
        self.assertAlmostEqual(factors[3], 0.5, places=12)
        self.assertEqual(compute_time_decay_factors([None, None]), [1.0, 1.0],
                         'S4 全部缺失时应整体退化为无衰减')

    # ── 端到端行为层 ──────────────────────────────────────────────────────
    def test_s5_training_is_reproducible_across_clock_shift(self):
        """S5 反例锚点：两次训练之间把池内时间戳整体平移 +5 天，模型必须逐位相同。

        旧实现下 `now - recorded` 相差 5 天，权重整体改变，主模型与 q10/q90
        三个 booster 的哈希必然全变——这正是 R47 现象本身。
        """
        samples_a = make_samples(90, spread_days=120)
        samples_b = make_samples(90, shift_days=5, spread_days=120)
        self.assertNotEqual([s['_recorded_at'] for s in samples_a],
                            [s['_recorded_at'] for s in samples_b],
                            'S5 夹具没真的平移时间戳，断言会恒真')
        first = train_once(self._fresh_dir(), samples_a)
        second = train_once(self._fresh_dir(), samples_b)
        self.assertEqual(first['main'], second['main'], 'S5 主模型随时钟漂移')
        self.assertEqual(first['q10'], second['q10'], 'S5 q10 分位数模型随时钟漂移')
        self.assertEqual(first['q90'], second['q90'], 'S5 q90 分位数模型随时钟漂移')
        self.assertEqual(first['interval_calibration'], second['interval_calibration'],
                         'S5 区间校准随时钟漂移')
        self.assertEqual(first['calibration_residuals'], second['calibration_residuals'],
                         'S5 Conformal 校准残差随时钟漂移')

    def test_s6_sample_weights_still_reach_the_final_model(self):
        """S6 护栏：时间衰减必须**仍然生效**——不得靠「不传权重」换取确定性。

        同一批特征/标签，只把样本新旧差从 0 拉到 400 天；若权重真的进入最终模型，
        主模型哈希必须不同。这条转红说明有人为了让 S2/S5 变绿而把加权删掉了。
        """
        flat = make_samples(90, spread_days=0)
        spread = make_samples(90, spread_days=400)
        flat_factors = compute_time_decay_factors([s['_recorded_at'] for s in flat])
        spread_factors = compute_time_decay_factors([s['_recorded_at'] for s in spread])
        self.assertEqual(set(flat_factors), {1.0}, 'S6 同刻样本应全为 1.0')
        self.assertLess(min(spread_factors), 0.3, 'S6 400 天跨度应产生显著衰减')
        first = train_once(self._fresh_dir(), flat)
        second = train_once(self._fresh_dir(), spread)
        self.assertNotEqual(first['main'], second['main'],
                            'S6 时间衰减权重未进入最终模型：不同新旧分布训出同一个模型')


if __name__ == '__main__':
    runner = unittest.TextTestRunner(verbosity=2)
    suite = unittest.TestLoader().loadTestsFromTestCase(TimeDecayDeterminismTests)
    result = runner.run(suite)
    if result.wasSuccessful():
        print('TC66-R47-UQ-DETERMINISM GREEN')
    sys.exit(0 if result.wasSuccessful() else 1)
