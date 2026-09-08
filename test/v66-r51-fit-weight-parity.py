"""TC66-R51-FIT-WEIGHT-PARITY：CV 折 / holdout / 超参搜索 / 全量必须同一份样本权重。

修复前只有**最终全量 XGBoost 模型**（与 K-Means 簇子模型）吃 `weight=`；CV 折、
holdout 回退、超参搜索一律不吃，RF/LightGBM 连全量都不吃。后果不是"权重弱一点"，
而是 **评估与校准描述的模型不是上线的那个模型**：`metrics.mae/r2`、OOF 残差、
Conformal/CQR 区间、H5 自适应裕度、误差漂移与模型卡证据全部来自未加权估计器。

V6.6 R51 归因实测（两段制程语料 200 条，老样本 500 天前、服从另一个真值函数）：
  · 一次训练共 18 次 `xgb.train`，**只有 3 次带权**（全部是 200 行全量），
    15 次不带权（全部是 160 行 CV 折）；
  · 用**完全相同的数据与参数**把 5 个折各重训一次，带权与不带权在验证折上的预测
    平均相差 8.4–11.2、最大 40.7，而标签跨度只有约 53；
  · 不带权的复刻逐位重现了引擎公布的 CV MAE 17.04614807 / R² -0.11073028
    （自检：复刻忠实），修好之后引擎公布的值变成 17.8157 / -0.3335，
    与"带权复刻"的预测值逐位一致。

口径（本门守的就是这个口径，不是某个实现）：
  · **拟合**加权——折内、回退、搜索、全量四处必须同口径；
  · **评分与 conformal 分位数不加权**——加权 conformal 是另一套统计方法，
    有独立的覆盖率论证，不在本条范围内，不得在这里伪造。

反例判据（回退后必须转红，逐条已实跑）：
  · A 折内 DMatrix 去掉 `weight=` → S1 + S2 红；
  · B RF 折内与全量去掉 `sample_weight=` → S4 红；
  · C `_search_xgb_hyperparams` 去掉 `sample_weight` → S7 红；
  · D 删掉 `metrics.sample_weighting` 声明 → S5 红（S3/S4 同时 ERROR，它们也读这个声明）；
  · E 把验证折也加权（偷改评分口径）→ S3 红。
S6 是防恒真护栏：先证明本夹具的权重**真的能改变估计器**，否则 S1 通过什么也说明不了。
"""
import os
import sys
import time
import unittest
from datetime import datetime, timedelta, timezone

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ML_ROOT = os.path.join(REPO_ROOT, 'ml')
if ML_ROOT not in sys.path:
    sys.path.insert(0, ML_ROOT)

import numpy as np  # noqa: E402
import xgboost as xgb  # noqa: E402
import engines.training as training_mod  # noqa: E402
from engines.training import TrainingEngine  # noqa: E402
from engines.common import _search_xgb_hyperparams  # noqa: E402

try:
    import lightgbm as _lgb_probe  # noqa: F401
    _LIGHTGBM_AVAILABLE = True
except Exception:
    _LIGHTGBM_AVAILABLE = False

FEATURES = ['r51_a', 'r51_b', 'r51_c']
LABEL = 'r51_y'
BASE_TIME = datetime(2026, 9, 1, tzinfo=timezone.utc)


def _lcg(seed):
    state = seed & 0xFFFFFFFF

    def nxt():
        nonlocal state
        state = (state * 1664525 + 1013904223) & 0xFFFFFFFF
        return state / 4294967296.0
    return nxt


def make_pool(n_old=100, n_new=100, old_age_days=500.0):
    """两段制程：老样本与新样本服从**不同**的真值函数。

    时间衰减让新样本权重远高于老样本（500 天 ≈ 0.146），于是"带权"与"不带权"
    是两个明显不同的估计器——S6 会把这一点先证出来，本门其余断言才有意义。
    """
    rand = _lcg(20260907)
    rows = []
    tid = 50000
    for tag, count, age in (('old', n_old, old_age_days), ('new', n_new, 0.0)):
        for _ in range(count):
            a = 100 + rand() * 40
            b = 250 + rand() * 100
            c = 90 + rand() * 20
            noise = (rand() - 0.5) * 0.4
            y = (0.60 * c + 0.15 * a - 0.02 * b + 12 + noise) if tag == 'old' else \
                (0.60 * c - 0.35 * a + 0.06 * b + 12 + noise)
            rows.append({
                'r51_a': round(a, 4), 'r51_b': round(b, 4), 'r51_c': round(c, 4),
                'r51_y': round(y, 4), '_task_id': tid,
                '_recorded_at': (BASE_TIME - timedelta(days=age)).isoformat(),
            })
            tid += 1
    return rows


class _FitSpy:
    """记录训练期每一次拟合调用是否收到样本权重。"""

    def __init__(self):
        self.xgb_calls = []
        self.sk_calls = []
        self._undo = []

    def __enter__(self):
        orig_train = xgb.train
        self._undo.append(lambda: setattr(xgb, 'train', orig_train))

        def spy_train(params, dtrain, num_boost_round=10, *args, **kwargs):
            weight = dtrain.get_weight()
            evals = kwargs.get('evals') or (args[0] if args else None)
            val_weighted = None
            if evals:
                for dmat, name in evals:
                    if name == 'vl':
                        val_weighted = bool(getattr(dmat.get_weight(), 'size', 0))
            self.xgb_calls.append({
                'objective': params.get('objective'),
                'n_rows': int(dtrain.num_row()),
                'n_weights': int(getattr(weight, 'size', 0)),
                'weights': [float(v) for v in weight] if getattr(weight, 'size', 0) else [],
                'val_weighted': val_weighted,
            })
            return orig_train(params, dtrain, num_boost_round, *args, **kwargs)

        xgb.train = spy_train

        for label, cls, takes_weight in self._targets():
            if cls is None:
                continue
            orig_fit = cls.fit
            self._undo.append(lambda c=cls, f=orig_fit: setattr(c, 'fit', f))

            def make(label=label, orig_fit=orig_fit, takes_weight=takes_weight):
                if takes_weight:
                    def spy_fit(inner, X, y, sample_weight=None, **kw):
                        self.sk_calls.append({
                            'estimator': label, 'n_rows': int(np.asarray(X).shape[0]),
                            'n_weights': 0 if sample_weight is None else int(np.asarray(sample_weight).size),
                        })
                        return orig_fit(inner, X, y, sample_weight=sample_weight, **kw)
                else:
                    def spy_fit(inner, X, y, **kw):
                        self.sk_calls.append({
                            'estimator': label, 'n_rows': int(np.asarray(X).shape[0]),
                            'n_weights': 0,
                        })
                        return orig_fit(inner, X, y, **kw)
                return spy_fit

            cls.fit = make()
        return self

    @staticmethod
    def _targets():
        out = []
        try:
            from sklearn.ensemble import RandomForestRegressor
            out.append(('random_forest', RandomForestRegressor, True))
        except Exception:
            out.append(('random_forest', None, True))
        try:
            import lightgbm as lgb
            out.append(('lightgbm', lgb.LGBMRegressor, True))
        except Exception:
            out.append(('lightgbm', None, True))
        try:
            from sklearn.cross_decomposition import PLSRegression
            out.append(('pls', PLSRegression, False))
        except Exception:
            out.append(('pls', None, False))
        try:
            from sklearn.gaussian_process import GaussianProcessRegressor
            out.append(('gaussian_process', GaussianProcessRegressor, False))
        except Exception:
            out.append(('gaussian_process', None, False))
        return out

    def __exit__(self, *_):
        for undo in reversed(self._undo):
            undo()
        return False

    def estimator_calls(self, label):
        return [c for c in self.sk_calls if c['estimator'] == label]


def run_training(model_dir, model_type, pool):
    """在隔离目录里跑一次完整训练，返回 (spy, metrics)。"""
    os.makedirs(model_dir, exist_ok=True)
    training_mod.ML_MODEL_DIR = model_dir
    process_code = f'R51{abs(hash(model_dir)) % 9973}'
    with _FitSpy() as spy:
        engine = TrainingEngine(process_code)
        engine.set_schema(FEATURES, [LABEL], model_type, {}, False, {}, False,
                          'random_kfold', None, None, 5)
        accepted = engine.add_samples(pool, replace_pool=True)
        if not accepted.get('ok'):
            raise AssertionError(f'样本入池被拒：{accepted}')
        deadline = time.time() + 900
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
    return spy, status.get('metrics') or {}


class FitWeightParityTests(unittest.TestCase):

    _tmp_root = None
    _counter = 0
    _cache = {}

    @classmethod
    def setUpClass(cls):
        import tempfile
        cls._tmp_root = tempfile.mkdtemp(prefix='v66r51-')
        cls._orig_model_dir = training_mod.ML_MODEL_DIR

    @classmethod
    def tearDownClass(cls):
        import shutil
        training_mod.ML_MODEL_DIR = cls._orig_model_dir
        shutil.rmtree(cls._tmp_root, ignore_errors=True)

    @classmethod
    def _run(cls, model_type, n_old=100, n_new=100):
        key = (model_type, n_old, n_new)
        if key not in cls._cache:
            cls._counter += 1
            path = os.path.join(cls._tmp_root, f'm{cls._counter}')
            cls._cache[key] = run_training(path, model_type, make_pool(n_old, n_new))
        return cls._cache[key]

    # ── XGBoost 主路径 ────────────────────────────────────────────────────
    def test_s1_every_xgboost_fit_carries_weights(self):
        """S1 反例锚点：训练期**每一次** xgb.train 都必须带满行数的权重。

        修复前实测 18 次调用里只有 3 次带权；折内 DMatrix 去掉 `weight=` 这条必红。
        """
        spy, _ = self._run('xgboost')
        self.assertGreaterEqual(len(spy.xgb_calls), 6, 'S1 夹具没跑出足够的拟合调用')
        fold_calls = [c for c in spy.xgb_calls if c['n_rows'] == 160]
        full_calls = [c for c in spy.xgb_calls if c['n_rows'] == 200]
        self.assertGreaterEqual(len(fold_calls), 5, f'S1 缺 CV 折调用：{len(fold_calls)}')
        self.assertGreaterEqual(len(full_calls), 1, f'S1 缺全量调用：{len(full_calls)}')
        unweighted = [c for c in spy.xgb_calls if c['n_weights'] != c['n_rows']]
        self.assertEqual(unweighted, [], f'S1 存在不带权的训练调用：{unweighted}')

    def test_s2_fold_weights_are_a_subset_of_full_weights(self):
        """S2：折内权重必须是全量权重按折下标取的子集，且**不是全 1**。

        防两种假修：折内塞一份重新算的权重，或者塞一串 1.0 混过 S1。
        """
        spy, _ = self._run('xgboost')
        full = next(c for c in spy.xgb_calls if c['n_rows'] == 200)
        full_values = set(round(v, 9) for v in full['weights'])
        self.assertGreater(len(full_values), 1, 'S2 全量权重退化为常数，夹具无鉴别力')
        for call in spy.xgb_calls:
            if call['n_rows'] != 160:
                continue
            # 先断“真的带了权”——否则权重为空时空集天然是子集，本条会恒真。
            # （实测：反例 A（折内去掉 weight=）下，没有这句时 S2 仍为绿。）
            self.assertEqual(call['n_weights'], call['n_rows'],
                             f'S2 折内调用未带权（行数 {call["n_rows"]}，权重数 {call["n_weights"]}）')
            values = set(round(v, 9) for v in call['weights'])
            self.assertTrue(values.issubset(full_values),
                            f'S2 折内权重不是全量权重的子集：{sorted(values)[:5]}')
            self.assertNotEqual(values, {1.0}, 'S2 折内权重被替换成了全 1')

    def test_s3_validation_fold_stays_unweighted(self):
        """S3：验证折不得带权——评分与 conformal 分位数的口径不许被偷偷改。"""
        spy, metrics = self._run('xgboost')
        weighted_val = [c for c in spy.xgb_calls if c['val_weighted'] is True]
        self.assertEqual(weighted_val, [], f'S3 验证折被加权：{weighted_val}')
        self.assertIs(metrics[LABEL]['sample_weighting']['metric_weighted'], False,
                      'S3 声明与实现不符：metric_weighted 应为 False')

    # ── 其余算法 ──────────────────────────────────────────────────────────
    def _assert_sklearn_family_weighted(self, model_type):
        spy, metrics = self._run(model_type)
        calls = spy.estimator_calls(model_type)
        self.assertGreaterEqual(len(calls), 6,
                                f'S4 {model_type} 拟合调用不足：{len(calls)}（'
                                f'少于 5 折 + 1 全量，说明引擎降级到了另一个算法）')
        bad = [c for c in calls if c['n_weights'] != c['n_rows']]
        self.assertEqual(bad, [], f'S4 {model_type} 存在不带权拟合：{bad}')
        self.assertIs(metrics[LABEL]['sample_weighting']['fit_weighted'], True)

    def test_s4_random_forest_fits_carry_weights(self):
        """S4：RandomForest 的折内与全量拟合都必须收到 sample_weight。

        修复前 RF **连全量都不吃权重**，时间衰减对它完全是摆设。
        """
        self._assert_sklearn_family_weighted('random_forest')

    @unittest.skipUnless(_LIGHTGBM_AVAILABLE,
                         'lightgbm 未安装（ml/requirements.txt 里已注释掉，属惰导入可选依赖）；'
                         '引擎会静默降级为 XGBoost，这里**显式跳过**而不是拿 XGBoost 的结果冒充 LightGBM 的覆盖')
    def test_s4b_lightgbm_fits_carry_weights(self):
        """S4b：LightGBM 同口径。本机未安装 lightgbm 时显式 skip，不伪装成绿。"""
        self._assert_sklearn_family_weighted('lightgbm')

    def test_s5_unsupported_algorithms_declare_instead_of_dropping(self):
        """S5：PLS / GPR 没有 sample_weight 形参——必须**如实声明**，而不是静默丢弃。

        这两个算法折内与全量都不加权，所以不会产生证据/模型错配；本条守的是
        "用户被告知权重生效、实际没生效"这条。
        """
        for model_type in ('pls', 'gaussian_process'):
            with self.subTest(model_type=model_type):
                spy, metrics = self._run(model_type, n_old=45, n_new=45)
                info = metrics[LABEL].get('sample_weighting')
                self.assertIsInstance(info, dict, f'S5 {model_type} 缺 sample_weighting 声明')
                self.assertIs(info.get('fit_weighted'), False,
                              f'S5 {model_type} 声明与实现不符')
                self.assertEqual(info.get('reason'), 'ALGORITHM_DOES_NOT_SUPPORT_SAMPLE_WEIGHT',
                                 f'S5 {model_type} 未给出结构化原因码：{info}')
                calls = spy.estimator_calls(model_type)
                self.assertGreaterEqual(len(calls), 2, f'S5 {model_type} 拟合调用不足')
                self.assertEqual([c for c in calls if c['n_weights']], [],
                                 f'S5 {model_type} 声明不加权却实际传了权重')

    # ── 防恒真护栏 ────────────────────────────────────────────────────────
    def test_s6_weights_actually_change_the_estimator(self):
        """S6 护栏：本夹具的权重必须**真的能改变估计器**，否则 S1 通过说明不了任何事。

        取一折的训练/验证切分，用同一份参数分别带权与不带权拟合，比较验证折预测。
        判据是"差值相对标签跨度"，与量纲无关。
        """
        spy, _ = self._run('xgboost')
        full = next(c for c in spy.xgb_calls if c['n_rows'] == 200)
        weights = np.asarray(full['weights'], dtype=np.float64)
        pool = make_pool()
        X = np.array([[row['r51_a'], row['r51_b'], row['r51_c']] for row in pool], dtype=np.float64)
        y = np.array([row['r51_y'] for row in pool], dtype=np.float64)
        self.assertEqual(len(weights), len(y), 'S6 权重与样本数不一致')
        tr_idx = np.arange(0, 160)
        vl_idx = np.arange(160, 200)
        params = {'objective': 'reg:squarederror', 'max_depth': 4, 'eta': 0.1,
                  'subsample': 0.8, 'colsample_bytree': 0.8, 'min_child_weight': 3,
                  'eval_metric': 'mae', 'verbosity': 0, 'seed': 42}
        # 直接用未打桩的 xgboost.train——本条测的是数据性质，不是引擎行为。
        import xgboost as raw_xgb
        dvl = raw_xgb.DMatrix(X[vl_idx], label=y[vl_idx])
        b_u = raw_xgb.train(params, raw_xgb.DMatrix(X[tr_idx], label=y[tr_idx]), num_boost_round=200)
        b_w = raw_xgb.train(params, raw_xgb.DMatrix(X[tr_idx], label=y[tr_idx],
                                                    weight=weights[tr_idx]), num_boost_round=200)
        delta = float(np.mean(np.abs(b_u.predict(dvl) - b_w.predict(dvl))))
        span = float(np.max(y[vl_idx]) - np.min(y[vl_idx]))
        self.assertGreater(delta / span, 0.05,
                           f'S6 权重几乎不改变估计器（Δ={delta:.4f}，跨度={span:.4f}），'
                           f'夹具无鉴别力，S1/S2 的通过不构成证据')

    # ── 超参搜索 ──────────────────────────────────────────────────────────
    def test_s7_hyperparam_search_uses_the_same_weights(self):
        """S7 反例锚点：超参搜索的每个候选也必须带权拟合。

        搜索期不带权、上线带权，等于把另一个估计器的最优超参套到实际估计器上。
        """
        from sklearn.model_selection import KFold
        pool = make_pool(n_old=40, n_new=40)
        X = np.array([[r['r51_a'], r['r51_b'], r['r51_c']] for r in pool], dtype=np.float32)
        y = np.array([r['r51_y'] for r in pool], dtype=np.float32)
        weights = np.linspace(0.2, 1.0, len(y)).astype(np.float32)
        seen = []
        orig_train = xgb.train

        def spy_train(params, dtrain, num_boost_round=10, *args, **kwargs):
            seen.append((int(dtrain.num_row()), int(getattr(dtrain.get_weight(), 'size', 0))))
            return orig_train(params, dtrain, num_boost_round, *args, **kwargs)

        xgb.train = spy_train
        try:
            _search_xgb_hyperparams(
                np, xgb, X, y, KFold(n_splits=3, shuffle=True, random_state=42),
                lambda a, b: float(np.mean(np.abs(np.asarray(a) - np.asarray(b)))),
                {'objective': 'reg:squarederror', 'max_depth': 3, 'eta': 0.1,
                 'eval_metric': 'mae', 'verbosity': 0, 'seed': 42},
                n_trials=2, time_budget_s=30.0, seed=42, sample_weight=weights,
            )
        finally:
            xgb.train = orig_train
        self.assertGreaterEqual(len(seen), 3, f'S7 搜索未真正执行：{seen}')
        bad = [item for item in seen if item[1] != item[0]]
        self.assertEqual(bad, [], f'S7 搜索期存在不带权的训练调用（行数, 权重数）：{bad}')


if __name__ == '__main__':
    runner = unittest.TextTestRunner(verbosity=2)
    suite = unittest.TestLoader().loadTestsFromTestCase(FitWeightParityTests)
    result = runner.run(suite)
    if result.wasSuccessful():
        print('TC66-R51-FIT-WEIGHT-PARITY GREEN')
    sys.exit(0 if result.wasSuccessful() else 1)
