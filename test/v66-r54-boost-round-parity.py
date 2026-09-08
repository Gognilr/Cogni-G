"""TC66-R54-BOOST-ROUND-PARITY：折内与上线模型必须是同一个提升轮数口径。

修复前：CV 折 `num_boost_round=200 + early_stopping_rounds=20`（轮数由验证折决定），
超参搜索 `100 + early_stopping_rounds=15`，而**最终全量模型固定 200 轮、不早停**。
这是与 R51 同型的第二条估计器身份缝，且早停轮数由验证折决定、同一批验证折残差
又被 `_calibration_mask` 当作 conformal 校准集（轻度泄漏）。

V6.6 R54 归因实测（同一份引擎、两种语料，spy 住 `xgb.train` 逐次记录）：

| 语料 | 折内实际建树 | 全量建树 | 公布 MAE | 公布 R² |
|---|---|---|---|---|
| 良性（高信噪比，120 条） | 200/200/200/**110**/200 | 200 | 0.6896 → 0.6912 | 0.9558 → 0.9558 |
| 低信噪比（160 条） | **36/47/21/49/24** | 200 | 7.8716 → **8.5961** | **0.0109 → -0.1697** |

  · `Booster.predict` 实测**不按 best_iteration 截断**（用全部已建的树），所以早停的
    唯一效果就是"少建树"；
  · 低信噪比语料上，折内模型（21–49 棵）的验证 MAE 比固定 200 轮的模型**低 3–12%**
    ——公布的 CV 指标系统性地优于真正会上线的那个模型；
  · 🔴 **后果不止是数字偏乐观**：R² 从 `0.0109` 翻到 `-0.1697`，跨过了"是否胜过均值
    基线"这条线。共同契约 §四-8 要求"复杂模型必须胜过基线"，修复前这条判据可能被
    一个实际上输给基线的模型通过。
  · 良性语料上 4/5 折跑满 200 轮、预测差恰为 0.0——**这个缺陷只在低信噪比数据上显形**，
    所以夹具必须用低信噪比语料，S5 会先把这一点证出来。

口径：折内、holdout 回退、超参搜索、全量四处统一用 `XGB_BOOST_ROUNDS`，**都不早停**。
不给最终模型加早停——那需要从训练数据里切一块验证集，无论切哪块都会把验证行泄进
上线模型；"是否该给上线模型加正则化/早停"是另一个命题（实测 200 轮在低信噪比语料上
确实过拟合），已另立任务。

反例判据（逐条已实跑）：
  · A 折内恢复 `early_stopping_rounds=20` + `evals` → S1/S2/S6 红；
  · B 折内轮数改回与全量不同的值 → S2/S6 红；
  · C 搜索恢复 `100 轮 + 早停` → S4 红；
  · D 把最终全量模型也改成早停（反向假修，会把验证行泄进上线模型）→ S3 红。
S5 是防恒真护栏：先证明本夹具上早停**真的**会造出另一个模型，否则 S1/S2 通过说明不了什么。

覆盖缺口（如实声明）：holdout 回退段（`if target not in metrics:`）实测**不可达**——
CV 不可用时前一个分支已经把 metrics 填上了。本门不为它写断言，也不假装覆盖；
该段已另立任务处理。
"""
import os
import sys
import time
import unittest

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ML_ROOT = os.path.join(REPO_ROOT, 'ml')
if ML_ROOT not in sys.path:
    sys.path.insert(0, ML_ROOT)

import numpy as np  # noqa: E402
import xgboost as xgb  # noqa: E402
import engines.training as training_mod  # noqa: E402
from engines.training import TrainingEngine, XGB_BOOST_ROUNDS  # noqa: E402
from engines.common import _search_xgb_hyperparams  # noqa: E402

FEATURES = ['r54_a', 'r54_b', 'r54_c']
LABEL = 'r54_y'


def _lcg(seed):
    state = seed & 0xFFFFFFFF

    def nxt():
        nonlocal state
        state = (state * 1664525 + 1013904223) & 0xFFFFFFFF
        return state / 4294967296.0
    return nxt


def noisy_pool(count=160):
    """低信噪比语料：噪声占主导，早停才会真正触发（S5 会验证这一点）。"""
    rand = _lcg(20260908)
    rows = []
    for i in range(count):
        a = 100 + rand() * 40
        b = 250 + rand() * 100
        c = 90 + rand() * 20
        noise = (rand() - 0.5) * 30.0
        rows.append({'r54_a': round(a, 4), 'r54_b': round(b, 4), 'r54_c': round(c, 4),
                     'r54_y': round(0.6 * c + 0.15 * a - 0.02 * b + 12 + noise, 4),
                     '_task_id': 61000 + i,
                     '_recorded_at': '2026-08-01T00:00:00+00:00'})
    return rows


def _dense(dmat):
    return np.asarray(dmat.get_data().todense(), dtype=np.float64)


def run_training(model_dir, pool):
    """跑一次真实训练，原样捕获每一次 xgb.train 的入参、数据与实际建树数。"""
    os.makedirs(model_dir, exist_ok=True)
    training_mod.ML_MODEL_DIR = model_dir
    captured = []
    orig_train = xgb.train

    def spy_train(params, dtrain, num_boost_round=10, *args, **kwargs):
        booster = orig_train(params, dtrain, num_boost_round, *args, **kwargs)
        evals = kwargs.get('evals') or (args[0] if args else None)
        record = {
            'objective': params.get('objective'),
            'params': dict(params),
            'requested_rounds': num_boost_round,
            'early_stopping_rounds': kwargs.get('early_stopping_rounds'),
            'has_evals': bool(evals),
            'n_rows': int(dtrain.num_row()),
            'trees_built': int(booster.num_boosted_rounds()),
            'X': _dense(dtrain),
            'y': np.asarray(dtrain.get_label(), dtype=np.float64),
            'w': (np.asarray(dtrain.get_weight(), dtype=np.float64)
                  if getattr(dtrain.get_weight(), 'size', 0) else None),
            'vX': None, 'vy': None,
        }
        if evals:
            for dmat, name in evals:
                if name == 'vl':
                    record['vX'] = _dense(dmat)
                    record['vy'] = np.asarray(dmat.get_label(), dtype=np.float64)
        captured.append(record)
        return booster

    xgb.train = spy_train
    try:
        engine = TrainingEngine('R54G')
        engine.set_schema(FEATURES, [LABEL], 'xgboost', {}, False, {}, False,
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
    finally:
        xgb.train = orig_train
    return captured, (status.get('metrics') or {}), orig_train


class BoostRoundParityTests(unittest.TestCase):

    _tmp_root = None
    _run = None

    @classmethod
    def setUpClass(cls):
        import tempfile
        cls._tmp_root = tempfile.mkdtemp(prefix='v66r54-')
        cls._orig_model_dir = training_mod.ML_MODEL_DIR
        cls._pool = noisy_pool()
        cls._run = run_training(os.path.join(cls._tmp_root, 'm1'), cls._pool)

    @classmethod
    def tearDownClass(cls):
        import shutil
        training_mod.ML_MODEL_DIR = cls._orig_model_dir
        shutil.rmtree(cls._tmp_root, ignore_errors=True)

    @property
    def calls(self):
        return self._run[0]

    @property
    def metrics(self):
        return self._run[1]

    @property
    def raw_train(self):
        return self._run[2]

    def deployed_rounds(self):
        """上线口径的轮数：R55 起由折内早停选出的代表轮数，如实从公布的指标里读。

        ⚠ 本门守的是**折与全量必须是同一个估计器**，不是"那个数必须等于 200"
        （守实现不守能力，见 V6.6 R55）。R55 落地后 `XGB_BOOST_ROUNDS` 只剩上限
        语义，代表轮数由 `metrics.boost_rounds.selected` 公布。
        """
        block = ((self.metrics.get(LABEL) or {}).get('boost_rounds') or {})
        rounds = block.get('selected')
        self.assertIsInstance(rounds, int, f'缺 metrics.boost_rounds.selected：{block}')
        self.assertLessEqual(rounds, XGB_BOOST_ROUNDS, '代表轮数不得超过上限')
        return int(rounds)

    def _production_calls(self):
        """产出指标 / OOF / 上线工件的调用（reg:squarederror 且不被验证折操控）。

        R55 起引擎会先跑一遍**只用来读 best_iteration 的早停探针**：它们带 evals +
        early_stopping，其 booster 不产任何指标、不进 OOF、不落工件（该性质由
        TC66-R55 的 S4/S5 从结论侧证）。本门只对生产调用断言身份同一。
        """
        squared = [c for c in self.calls if c['objective'] == 'reg:squarederror']
        probes = [c for c in squared if c['has_evals'] or c['early_stopping_rounds']]
        production = [c for c in squared if not c['has_evals'] and not c['early_stopping_rounds']]
        full_rows = max(c['n_rows'] for c in production)
        folds = [c for c in production if c['n_rows'] < full_rows]
        full = [c for c in production if c['n_rows'] == full_rows]
        return probes, folds, full, full_rows

    def _fold_calls(self):
        """折内主模型调用（生产口径）与全量行数。"""
        _probes, folds, _full, full_rows = self._production_calls()
        return folds, full_rows

    def test_s1_no_metric_producing_call_is_steered_by_a_validation_fold(self):
        """S1 反例锚点：产出指标 / OOF / 上线工件的调用都不得早停、不得传 evals。

        轮数一旦由验证折**直接**决定，折内模型就不再是上线的那个估计器，而且那批
        验证折行随后又被当作 conformal 校准集。R55 之后允许存在**只读轮数的早停
        探针**，但它必须跑在折规模的数据上、必须同时带 evals 与 early_stopping，
        且不得多于折数——半吊子早停与全量早停一律视为回归。
        """
        self.assertGreaterEqual(len(self.calls), 6, 'S1 夹具没跑出足够的训练调用')
        probes, folds, _full, full_rows = self._production_calls()
        stopped = [{'obj': c['objective'], 'rows': c['n_rows'],
                    'es': c['early_stopping_rounds'], 'evals': c['has_evals']}
                   for c in self.calls
                   if (c['early_stopping_rounds'] or c['has_evals'])
                   and c['objective'] != 'reg:squarederror']
        self.assertEqual(stopped, [], f'S1 非平方误差目标出现了早停调用：{stopped}')
        self.assertLessEqual(len(probes), max(1, len(folds)),
                             f'S1 早停调用（{len(probes)}）多于折数（{len(folds)}）：'
                             f'轮数探针之外还有人在被验证折操控')
        for call in probes:
            self.assertTrue(call['has_evals'] and call['early_stopping_rounds'],
                            f'S1 半吊子早停调用：{call["n_rows"]} 行')
            self.assertLess(call['n_rows'], full_rows,
                            'S1 早停探针跑在全量数据上：上线模型不得看验证行')

    def test_s2_every_call_uses_the_same_round_count(self):
        """S2：折内与全量必须请求同一个轮数，且实际建树数等于请求轮数（没有隐式截断）。"""
        probes, folds, full, _full_rows = self._production_calls()
        rounds = self.deployed_rounds()
        self.assertGreaterEqual(len(folds), 5, f'S2 缺 CV 折调用：{len(folds)}')
        requested = {c['requested_rounds'] for c in folds + full}
        self.assertEqual(requested, {rounds},
                         f'S2 折内与全量请求轮数不一致：{sorted(requested)}（上线口径 {rounds}）')
        mismatched = [{'rows': c['n_rows'], 'requested': c['requested_rounds'],
                       'built': c['trees_built']}
                      for c in folds + full if c['trees_built'] != c['requested_rounds']]
        self.assertEqual(mismatched, [], f'S2 实际建树数与请求轮数不符：{mismatched}')

    def test_s3_final_full_model_never_sees_a_validation_fold(self):
        """S3：最终全量模型必须建满上线口径的轮数、且自己不早停、不看验证行。

        防反向假修——给上线模型也加早停能让 S1/S2 之外的差异消失，但那会把
        一批验证行泄进真正部署的模型。轮数**可以**由折内探针选出（R55），
        但那是一个标量，不是把验证行喂给部署模型。
        """
        _probes, _folds, full, _full_rows = self._production_calls()
        rounds = self.deployed_rounds()
        self.assertGreaterEqual(len(full), 1, 'S3 缺全量模型调用')
        for call in full:
            self.assertIsNone(call['early_stopping_rounds'], 'S3 全量模型被加上了早停')
            self.assertFalse(call['has_evals'], 'S3 全量模型被传了 evals')
            self.assertEqual(call['trees_built'], rounds,
                             f'S3 全量模型建树 {call["trees_built"]} ≠ 上线口径 {rounds}')

    def test_s4_hyperparam_search_uses_the_same_round_count(self):
        """S4 反例锚点：超参搜索的候选也必须同轮数、不早停。

        搜索期 100 轮早停、上线 200 轮不早停，选出来的是"另一个估计器的最优超参"。
        """
        from sklearn.model_selection import KFold
        pool = noisy_pool(60)
        X = np.array([[r['r54_a'], r['r54_b'], r['r54_c']] for r in pool], dtype=np.float32)
        y = np.array([r[LABEL] for r in pool], dtype=np.float32)
        seen = []
        orig_train = xgb.train

        def spy_train(params, dtrain, num_boost_round=10, *args, **kwargs):
            seen.append({'rounds': num_boost_round,
                         'es': kwargs.get('early_stopping_rounds'),
                         'evals': bool(kwargs.get('evals') or (args[0] if args else None))})
            return orig_train(params, dtrain, num_boost_round, *args, **kwargs)

        xgb.train = spy_train
        try:
            _search_xgb_hyperparams(
                np, xgb, X, y, KFold(n_splits=3, shuffle=True, random_state=42),
                lambda a, b: float(np.mean(np.abs(np.asarray(a) - np.asarray(b)))),
                {'objective': 'reg:squarederror', 'max_depth': 3, 'eta': 0.1,
                 'eval_metric': 'mae', 'verbosity': 0, 'seed': 42},
                n_trials=2, time_budget_s=30.0, seed=42,
                num_boost_round=XGB_BOOST_ROUNDS,
            )
        finally:
            xgb.train = orig_train
        self.assertGreaterEqual(len(seen), 3, f'S4 搜索未真正执行：{seen}')
        bad = [item for item in seen
               if item['rounds'] != XGB_BOOST_ROUNDS or item['es'] or item['evals']]
        self.assertEqual(bad, [], f'S4 搜索期口径与上线不一致：{bad}')

    def test_s5_early_stopping_would_really_change_the_model(self):
        """S5 护栏：本夹具上早停**确实**会造出另一个模型，否则 S1/S2 无鉴别力。

        良性语料上 4/5 折会跑满 200 轮、预测差恰为 0——那种夹具下本门恒真。
        """
        _probes, folds, full_calls, _full_rows = self._production_calls()
        call = folds[0]
        dtr = xgb.DMatrix(call['X'], label=call['y'], weight=call['w'])
        # 折的验证行：全量行里不属于本折训练集的那些。
        full = max(full_calls, key=lambda c: c['n_rows'])
        train_keys = {row.tobytes() for row in call['X']}
        mask = np.array([row.tobytes() not in train_keys for row in full['X']])
        self.assertGreaterEqual(int(mask.sum()), 10, 'S5 无法还原验证折')
        vX, vy = full['X'][mask], full['y'][mask]
        dvl = xgb.DMatrix(vX, label=vy)
        stopped = self.raw_train(call['params'], dtr, XGB_BOOST_ROUNDS,
                                 evals=[(dtr, 'tr'), (dvl, 'vl')],
                                 early_stopping_rounds=20, verbose_eval=False)
        fixed = self.raw_train(call['params'], dtr, XGB_BOOST_ROUNDS, verbose_eval=False)
        self.assertLess(stopped.num_boosted_rounds(), XGB_BOOST_ROUNDS // 2,
                        f'S5 早停在本夹具上几乎不触发（建树 {stopped.num_boosted_rounds()}），'
                        f'S1/S2 的通过不构成证据')
        delta = float(np.mean(np.abs(stopped.predict(dvl) - fixed.predict(dvl))))
        span = float(np.max(vy) - np.min(vy))
        self.assertGreater(delta / span, 0.03,
                           f'S5 早停几乎不改变预测（Δ={delta:.4f}，跨度={span:.4f}）')

    def test_s6_published_cv_metric_describes_the_deployed_procedure(self):
        """S6：公布的 CV-MAE 必须等于"用上线口径重训各折"算出来的值。

        本条不看实现，只看结论：把每个折按**上线口径**（固定轮数、不早停、不传 evals）
        独立重训一次，平均 MAE 必须与引擎公布的 `metrics.mae` 一致。修复前引擎公布
        7.8716、上线口径实为 8.5961，这条必红。
        """
        _probes, folds, full_calls, _full_rows = self._production_calls()
        rounds = self.deployed_rounds()
        full = max(full_calls, key=lambda c: c['n_rows'])
        maes = []
        for call in folds:
            train_keys = {row.tobytes() for row in call['X']}
            mask = np.array([row.tobytes() not in train_keys for row in full['X']])
            vX, vy = full['X'][mask], full['y'][mask]
            dtr = xgb.DMatrix(call['X'], label=call['y'], weight=call['w'])
            booster = self.raw_train(call['params'], dtr, rounds, verbose_eval=False)
            maes.append(float(np.mean(np.abs(vy - booster.predict(xgb.DMatrix(vX))))))
        replica = round(float(np.mean(maes)), 4)
        published = float(self.metrics[LABEL]['mae'])
        self.assertAlmostEqual(
            replica, published, places=2,
            msg=f'S6 公布的 CV-MAE {published} 与上线口径重算的 {replica} 不一致：'
                f'公布的数描述的不是会上线的那个估计器')


if __name__ == '__main__':
    runner = unittest.TextTestRunner(verbosity=2)
    suite = unittest.TestLoader().loadTestsFromTestCase(BoostRoundParityTests)
    result = runner.run(suite)
    if result.wasSuccessful():
        print('TC66-R54-BOOST-ROUND-PARITY GREEN')
    sys.exit(0 if result.wasSuccessful() else 1)
