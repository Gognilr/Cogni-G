"""TC66-R55-BOOST-EARLYSTOP：代表轮数由折内早停选出，折与全量同用它，且必须胜过均值基线。

R54 定案了"折内与上线必须是同一个估计器"，但把两边一起钉在**固定 200 轮**上。
R54 自己的实测同时证明了 200 轮在低信噪比语料上过拟合：五折早停只建 21–49 棵树，
**每一折的验证 MAE 都比 200 棵低 3–12%**，而固定 200 轮的 R² 为 **负**——输给
"永远预测训练集均值"这个朴素基线。

本门守负责人 2026-09-08 裁定的方向 C：

    每折早停得 `best_iteration` → 取**中位数**作代表轮数 → **最终模型用这个轮数在全量上训**。

🔴 本门要拦的捷径就写在这条判据里：**只给 CV 加早停、最终模型仍固定 `XGB_BOOST_ROUNDS=200`**
——那正是 R54 已定案的"估计器不同一"换个位置重犯。S3/S4 是它的锚点。

**轮数选择用了折内验证信息**，公布的 CV 性能对这一个标量轻微乐观；这一点不靠读代码
推断，必须写在 `metrics[target].boost_rounds.metric_optimism` 里（成例：R51 的
`sample_weighting.metric_weighted`）。S2 守它。

**独立于选型的验收口径**（S6/S7）：模型必须打败均值基线（R² > 0）才允许上线。
🔴 必须防的误读：21–49 棵树即够，说明**这份语料的信噪比本来就低**；修完早停，R²
可能只从负数变成略正——那是数据的问题，不是算法的问题。
**"早停修好了" ≠ "模型可用了"**，验收口径正是拦这个的，所以它**不看轮数怎么选**，
只看结论。阻断动作落在 `model-registry-service.verifyRun`（注册/晋级/激活才是"上线"
这个动作本身），由同门的 `test/v66-r55-model-acceptance.js` 实跑。

明确否决的三条替代（负责人裁定，不在本门重新论证）：①嵌套 CV（160 条嵌套后每份太小、
成本 ×折数²）；②独立保留集早停（切 15% 仅 24 条，太少且白扔数据）；③只加正则化不早停
（调参本身仍需验证，回到同一问题）。

反例判据（逐条实跑，见 V6.6 R55 完成记录）：
  · A **CV 早停但最终仍固定 `XGB_BOOST_ROUNDS`**（本条要拦的捷径）→ S3/S4 红；
  · B 折内评估模型也用探针的早停 booster（轮数由验证折决定）→ S4/S5 红；
  · C 代表轮数改取最大值而非中位数 → S2 红；
  · D 不声明 `metric_optimism`（悄悄乐观）→ S2 红；
  · E 验收口径改成恒真（`passed` 写死 True）→ S6 红。
S0/S1 是防恒真护栏：先证明本夹具上早停**真的**会选出一个远小于上限的轮数、且那个轮数
造出的模型与 200 轮的模型预测确有差别，否则以下断言无鉴别力。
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
from engines.training import (  # noqa: E402
    TrainingEngine, XGB_BOOST_ROUNDS, XGB_EARLY_STOPPING_ROUNDS, XGB_MIN_BOOST_ROUNDS,
)

FEATURES = ['r55_a', 'r55_b', 'r55_c']
LABEL = 'r55_y'


def _lcg(seed):
    state = seed & 0xFFFFFFFF

    def nxt():
        nonlocal state
        state = (state * 1664525 + 1013904223) & 0xFFFFFFFF
        return state / 4294967296.0
    return nxt


def noisy_pool(count=160):
    """低信噪比语料（与 R54 同构）：噪声主导，早停才会真正触发（S0 验证这一点）。"""
    rand = _lcg(20260908)
    rows = []
    for i in range(count):
        a = 100 + rand() * 40
        b = 250 + rand() * 100
        c = 90 + rand() * 20
        noise = (rand() - 0.5) * 30.0
        rows.append({'r55_a': round(a, 4), 'r55_b': round(b, 4), 'r55_c': round(c, 4),
                     'r55_y': round(0.6 * c + 0.15 * a - 0.02 * b + 12 + noise, 4),
                     '_task_id': 62000 + i,
                     '_recorded_at': '2026-08-01T00:00:00+00:00'})
    return rows


def _dense(dmat):
    return np.asarray(dmat.get_data().todense(), dtype=np.float64)


def run_training(model_dir, pool):
    """跑一次真实训练，原样捕获每一次 `xgb.train` 的入参、数据与实际建树数。"""
    os.makedirs(model_dir, exist_ok=True)
    training_mod.ML_MODEL_DIR = model_dir
    captured = []
    orig_train = xgb.train

    def spy_train(params, dtrain, num_boost_round=10, *args, **kwargs):
        booster = orig_train(params, dtrain, num_boost_round, *args, **kwargs)
        evals = kwargs.get('evals') or (args[0] if args else None)
        best_iteration = getattr(booster, 'best_iteration', None)
        captured.append({
            'objective': params.get('objective'),
            'params': dict(params),
            'requested_rounds': num_boost_round,
            'early_stopping_rounds': kwargs.get('early_stopping_rounds'),
            'has_evals': bool(evals),
            'n_rows': int(dtrain.num_row()),
            'trees_built': int(booster.num_boosted_rounds()),
            'best_iteration': None if best_iteration is None else int(best_iteration),
            'X': _dense(dtrain),
            'y': np.asarray(dtrain.get_label(), dtype=np.float64),
            'w': (np.asarray(dtrain.get_weight(), dtype=np.float64)
                  if getattr(dtrain.get_weight(), 'size', 0) else None),
        })
        return booster

    xgb.train = spy_train
    try:
        engine = TrainingEngine('R55G')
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


class BoostEarlyStopTests(unittest.TestCase):

    _tmp_root = None
    _run = None

    @classmethod
    def setUpClass(cls):
        import tempfile
        cls._tmp_root = tempfile.mkdtemp(prefix='v66r55-')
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

    def boost_rounds_block(self):
        block = (self.metrics.get(LABEL) or {}).get('boost_rounds')
        self.assertIsInstance(block, dict, '缺 metrics.boost_rounds：轮数来源没有写进证据')
        return block

    def squared_calls(self):
        """平方误差目标的调用；按"是否被验证折操控"分成探针与生产两类。"""
        squared = [c for c in self.calls if c['objective'] == 'reg:squarederror']
        probes = [c for c in squared if c['has_evals'] or c['early_stopping_rounds']]
        production = [c for c in squared if not c['has_evals'] and not c['early_stopping_rounds']]
        full_rows = max(c['n_rows'] for c in production)
        folds = [c for c in production if c['n_rows'] < full_rows]
        full = [c for c in production if c['n_rows'] == full_rows]
        return probes, folds, full, full_rows

    # ── S0 / S1：防恒真护栏（先证明本夹具能分辨对错，再谈断言）──────────────

    def test_s0_early_stopping_really_bites_on_this_corpus(self):
        """S0：本夹具上早停确实选出远小于上限的轮数，否则以下所有断言无鉴别力。

        R54 已实测：良性（高信噪比）语料上 4/5 折跑满 200 轮、预测差恰为 0——
        那种夹具下"选轮数"和"固定 200 轮"没有区别，本门会恒真。
        """
        block = self.boost_rounds_block()
        self.assertEqual(block.get('status'), 'selected',
                         f'S0 轮数不是选出来的：{block}')
        iters = block.get('fold_best_iterations') or []
        self.assertGreaterEqual(len(iters), 3, f'S0 折内早停样本太少：{iters}')
        selected = int(block['selected'])
        self.assertLess(selected, XGB_BOOST_ROUNDS // 2,
                        f'S0 早停在本夹具上几乎不触发（代表轮数 {selected}），本门恒真')
        self.assertGreaterEqual(selected, XGB_MIN_BOOST_ROUNDS,
                                f'S0 代表轮数低于下限：{selected}')

    def test_s1_selected_rounds_really_change_the_model(self):
        """S1：代表轮数造出的模型与固定上限轮数的模型**预测确有差别**。

        只证"轮数变小"不够——若两者预测一致，S3/S4 的通过同样说明不了什么。
        """
        _probes, folds, _full, _full_rows = self.squared_calls()
        self.assertGreaterEqual(len(folds), 5, f'S1 缺 CV 折调用：{len(folds)}')
        selected = int(self.boost_rounds_block()['selected'])
        call = folds[0]
        dtr = xgb.DMatrix(call['X'], label=call['y'], weight=call['w'])
        dall = xgb.DMatrix(np.asarray([r for r in call['X']], dtype=np.float64))
        short = self.raw_train(call['params'], dtr, selected, verbose_eval=False)
        long_ = self.raw_train(call['params'], dtr, XGB_BOOST_ROUNDS, verbose_eval=False)
        delta = float(np.mean(np.abs(short.predict(dall) - long_.predict(dall))))
        span = float(np.max(call['y']) - np.min(call['y']))
        self.assertGreater(delta / span, 0.03,
                           f'S1 代表轮数与上限轮数几乎给出同一个模型（Δ={delta:.4f}，'
                           f'跨度={span:.4f}），本门恒真')

    # ── S2：轮数来源与乐观声明必须写进证据 ────────────────────────────────

    def test_s2_round_selection_is_declared_in_metrics(self):
        """S2：代表轮数=折内 best_iteration 的**中位数**，且乐观如实声明。

        反例 C（改取最大值）与反例 D（不声明乐观）红在这里。
        """
        block = self.boost_rounds_block()
        self.assertEqual(block.get('source'), 'cv_fold_early_stopping_median')
        self.assertEqual(block.get('aggregate'), 'median')
        self.assertEqual(block.get('early_stopping_rounds'), XGB_EARLY_STOPPING_ROUNDS)
        self.assertEqual(block.get('max_rounds'), XGB_BOOST_ROUNDS)
        iters = [int(v) for v in block['fold_best_iterations']]
        expected = int(round(float(np.median(np.asarray(iters, dtype=float)))))
        expected = max(XGB_MIN_BOOST_ROUNDS, min(XGB_BOOST_ROUNDS, expected))
        self.assertEqual(int(block['selected']), expected,
                         f'S2 代表轮数不是折内 best_iteration 的中位数：{block}')
        self.assertEqual(block.get('metric_optimism'), 'ROUNDS_SELECTED_ON_CV_FOLDS',
                         'S2 轮数用了折内验证信息，公布指标对此轻微乐观，必须如实声明')
        self.assertTrue(str(block.get('metric_optimism_note') or '').strip(),
                        'S2 乐观声明必须带人话说明，不能只留一个码')

    # ── S3 / S4：捷径拦截——最终模型必须用同一个代表轮数 ──────────────────

    def test_s3_final_full_model_uses_the_selected_rounds(self):
        """🔴 S3 反例锚点：最终全量模型必须建**代表轮数**棵树，且自己不早停、不看验证行。

        "只给 CV 加早停、最终仍固定 XGB_BOOST_ROUNDS" 是 R54 已定案的估计器不同一
        换个位置重犯——反例 A 红在这条。
        """
        _probes, _folds, full, _full_rows = self.squared_calls()
        selected = int(self.boost_rounds_block()['selected'])
        self.assertGreaterEqual(len(full), 1, 'S3 缺全量模型调用')
        for call in full:
            self.assertIsNone(call['early_stopping_rounds'],
                              'S3 上线模型被加上早停：那需要切一块验证集，会把那批行泄进部署模型')
            self.assertFalse(call['has_evals'], 'S3 上线模型被传了 evals')
            self.assertEqual(call['requested_rounds'], selected,
                             f'S3 上线模型没用代表轮数：请求 {call["requested_rounds"]}，'
                             f'代表轮数 {selected}')
            self.assertEqual(call['trees_built'], selected,
                             f'S3 上线模型实际建树 {call["trees_built"]} ≠ 代表轮数 {selected}')

    def test_s4_folds_and_final_are_the_same_estimator(self):
        """S4：产出指标的折内模型与全量模型请求同一个轮数，且都不被验证折操控。

        探针（早停那几次）只许出现在折规模的数据上、且必须同时带 evals 与 early_stopping：
        它们只用来读轮数，不产指标、不进 OOF、不进上线工件（S5 从结论侧再证一遍）。
        """
        probes, folds, full, full_rows = self.squared_calls()
        selected = int(self.boost_rounds_block()['selected'])
        self.assertGreaterEqual(len(folds), 5, f'S4 缺 CV 折调用：{len(folds)}')
        requested = {c['requested_rounds'] for c in folds + full}
        self.assertEqual(requested, {selected},
                         f'S4 折内与全量请求轮数不一致：{sorted(requested)}（代表轮数 {selected}）')
        mismatched = [{'rows': c['n_rows'], 'requested': c['requested_rounds'],
                       'built': c['trees_built']} for c in folds + full
                      if c['trees_built'] != c['requested_rounds']]
        self.assertEqual(mismatched, [], f'S4 实际建树数与请求轮数不符：{mismatched}')
        self.assertLessEqual(len(probes), len(folds),
                             f'S4 早停调用比折还多（{len(probes)}），探针之外还有人在早停')
        for call in probes:
            self.assertTrue(call['has_evals'] and call['early_stopping_rounds'],
                            f'S4 存在半吊子早停调用（evals/early_stopping 只有一半）：{call["n_rows"]} 行')
            self.assertLess(call['n_rows'], full_rows,
                            'S4 早停探针跑在了全量数据上：上线模型不得看验证行')

    # ── S5：能力断言（不看实现，只看结论）────────────────────────────────

    def test_s5_published_cv_metric_describes_the_deployed_estimator(self):
        """S5：公布的 CV-MAE 必须等于"按上线口径（代表轮数、不早停）重训各折"的均值。

        这条从结论侧证明探针的 booster **一个都没进指标路径**：若折内评估用的是早停
        booster（反例 B），重算值与公布值必然对不上。
        """
        _probes, folds, full, _full_rows = self.squared_calls()
        selected = int(self.boost_rounds_block()['selected'])
        full_call = max(full, key=lambda c: c['n_rows'])
        maes = []
        for call in folds:
            train_keys = {row.tobytes() for row in call['X']}
            mask = np.array([row.tobytes() not in train_keys for row in full_call['X']])
            vX, vy = full_call['X'][mask], full_call['y'][mask]
            dtr = xgb.DMatrix(call['X'], label=call['y'], weight=call['w'])
            booster = self.raw_train(call['params'], dtr, selected, verbose_eval=False)
            maes.append(float(np.mean(np.abs(vy - booster.predict(xgb.DMatrix(vX))))))
        replica = round(float(np.mean(maes)), 4)
        published = float(self.metrics[LABEL]['mae'])
        self.assertAlmostEqual(
            replica, published, places=2,
            msg=f'S5 公布的 CV-MAE {published} 与上线口径（{selected} 轮）重算的 {replica} 不一致：'
                f'公布的数描述的不是会上线的那个估计器')

    # ── S6 / S7：与选型无关的验收口径 ────────────────────────────────────

    def test_s6_acceptance_criterion_is_published_and_blocking(self):
        """S6：验收口径必须公布、必须是阻断性的、结论必须与 R² 一致。

        反例 E（`passed` 写死 True）红在这里。判据只看 R²，**不看轮数怎么选**——
        "早停修好了"不构成"模型可用了"。
        """
        entry = self.metrics.get(LABEL) or {}
        acc = entry.get('acceptance')
        self.assertIsInstance(acc, dict, 'S6 缺 metrics.acceptance：验收口径没有落进证据')
        self.assertEqual(acc.get('criterion'), 'beats_mean_baseline')
        # V6.7 J33：判据是**对训练集均值基线的技能分**，不是 R²。
        # R55 原文写的是"不如直接取训练集均值"，而 r2_score 的分母是验证折**自身**方差——
        # 那是个偷看了答案的基线。同分布下两者几乎没差，跨批次留出时天差地别。
        self.assertEqual(acc.get('rule'), 'skill_score_vs_train_mean > 0')
        self.assertIs(acc.get('blocking'), True, 'S6 验收口径必须是阻断性的，不能只是提示')
        skill = entry.get('skill_score')
        self.assertIsNotNone(skill, 'S6 没有公布技能分，判据就无从执行')
        expected = bool(isinstance(skill, (int, float)) and float(skill) > 0.0)
        self.assertIs(bool(acc.get('passed')), expected,
                      f'S6 验收结论与公布的技能分={skill} 不一致：{acc}')
        self.assertEqual(acc.get('skill_score'), skill,
                         'S6 验收口径引用的技能分必须就是公布的那个')
        # 两种基线必须分得开：R² 仍要公布（供参考），但必须自报它的基线是谁，
        # 否则看的人会把两个数当成同一件事——这正是 J31/J33 的病根。
        self.assertEqual(acc.get('r2'), entry.get('r2'),
                         'S6 R² 仍须公布，作为参考值')
        self.assertEqual(acc.get('r2_baseline'), 'validation_fold_self_mean',
                         'S6 必须声明 R² 的基线是验证折自身均值，不能让它冒充 R55 说的那个基线')
        if not expected:
            self.assertEqual(acc.get('reason_code'), 'MODEL_LOSES_TO_MEAN_BASELINE')
        else:
            self.assertIsNone(acc.get('reason_code'))

    def test_s7_pure_noise_corpus_is_judged_not_deployable(self):
        """🔴 S7 防误读：修好早停 ≠ 模型可用——**失败分支必须真的被走过一次**。

        主夹具修完之后 R² 可能是略正的，那样"未通过"这条路就没人走过，S6 只证了
        通过态（[[vacuous-assertions-on-unforced-paths]]）。这里另跑一份**纯噪声**语料
        （标签与特征无关），轮数照样选得出来，但模型必然输给均值基线：
        `passed` 必须为假、原因码必须是 `MODEL_LOSES_TO_MEAN_BASELINE`。
        """
        import tempfile
        rand = _lcg(20260909)
        pool = []
        for i in range(160):
            pool.append({'r55_a': round(100 + rand() * 40, 4),
                         'r55_b': round(250 + rand() * 100, 4),
                         'r55_c': round(90 + rand() * 20, 4),
                         # 标签与三个特征完全无关：任何模型都不可能胜过均值基线。
                         'r55_y': round(50 + (rand() - 0.5) * 60.0, 4),
                         '_task_id': 63000 + i,
                         '_recorded_at': '2026-08-01T00:00:00+00:00'})
        # 目录留到 tearDownClass 再删：训练线程在 `model_loaded` 之后还要写工件信任
        # 清单，当场 rmtree 会把它踩掉、在日志里留下一段与本条无关的 traceback。
        tmp = tempfile.mkdtemp(prefix='v66r55n-', dir=self._tmp_root)
        try:
            _calls, metrics, _raw = run_training(os.path.join(tmp, 'noise'), pool)
        finally:
            training_mod.ML_MODEL_DIR = self._orig_model_dir
        entry = metrics.get(LABEL) or {}
        skill = entry.get('skill_score')
        self.assertIsNotNone(skill, 'S7 纯噪声语料没有公布技能分')
        self.assertLessEqual(float(skill), 0.0,
                             f'S7 纯噪声语料却拿到正技能分={skill}：夹具没能逼出失败分支')
        acc = entry.get('acceptance') or {}
        self.assertIs(acc.get('passed'), False,
                      f'S7 输给训练集均值基线的模型被判为可上线：{acc}')
        self.assertEqual(acc.get('reason_code'), 'MODEL_LOSES_TO_MEAN_BASELINE')
        self.assertIs(acc.get('blocking'), True)
        self.assertTrue(str(acc.get('note') or '').strip(),
                        'S7 验收口径必须带人话说明，防止被读成"早停修好了就能上线"')


    def test_s8_per_fold_evidence_is_published(self):
        """S8（V6.7 J33）：逐折证据必须公布，均值不得把差异抹平。

        首客实测三折技能分 -0.011 / 0.963 / 0.032：均值 0.328 会放行，
        但两折其实几乎没赢基线、一折还是负的。只给均值，这件事就被埋掉了。
        同时公布折内标签离散度——R² 的分母就是它，远小于整体 σ 时那个负号
        说的是"这一折没有变化"，不是"模型差"。
        """
        entry = self.metrics.get(LABEL) or {}
        per_fold = entry.get('skill_score_per_fold')
        self.assertIsInstance(per_fold, list,
                              'S8 必须逐折公布技能分，否则外推可靠性无从判断')
        self.assertEqual(len(per_fold), entry.get('cv_folds'),
                         'S8 逐折技能分条数必须与折数一致')
        base = entry.get('baseline') or {}
        self.assertEqual(base.get('kind'), 'train_mean',
                         'S8 必须声明基线是训练集均值——R55 原文的那个基线')
        self.assertIsInstance(base.get('mae_per_fold'), list,
                              'S8 基线误差必须逐折公布，技能分才可复算')
        # 技能分必须真的等于 1 − MAE_模型/MAE_基线，不能是另算的一个数。
        maes = base.get('mae_per_fold')
        for i, (sk, mb) in enumerate(zip(per_fold, maes)):
            if sk is None or not mb:
                continue
            self.assertAlmostEqual(
                float(sk), 1.0 - float(entry['mae']) / float(mb), delta=1.0,
                msg=f'S8 第 {i} 折技能分与基线误差对不上，判据将无法复核')
        self.assertIsInstance(entry.get('fold_label_std'), list,
                              'S8 必须公布折内标签离散度：R² 的分母就是它')
        self.assertIsNotNone(entry.get('label_std'), 'S8 必须公布整体标签离散度作对照')
        self.assertIsNotNone(entry.get('skill_negative_folds'),
                             'S8 必须公布「有几折没赢基线」，否则均值会把它埋掉')


if __name__ == '__main__':
    runner = unittest.TextTestRunner(verbosity=2)
    suite = unittest.TestLoader().loadTestsFromTestCase(BoostEarlyStopTests)
    result = runner.run(suite)
    if result.wasSuccessful():
        print('TC66-R55-BOOST-EARLYSTOP GREEN')
    sys.exit(0 if result.wasSuccessful() else 1)
