"""TC66-R53-WINDOWED-METRICS：按时间窗分层报告，组内仍是标准 split conformal。

R51 只把**拟合**改成同口径，评分与 conformal 分位数仍不带权（`metric_weighted=false`）。
于是 `mae/r2` 与"区间覆盖 90%"回答的都是"在**历史混合分布**上"的问题，而使用方想知道的是
"在**最近这批制程**上"。负责人 2026-09-08 裁定走**方向 D：不加权，改按时间窗分层报告**。

本门守的四件事：

1. **组内仍是标准 split conformal**。时间窗只是换了一条分组轴喂给既有的
   `build_mondrian_calibration`；每个窗的边际必须等于**用同一 `finite_sample_quantile`
   在本窗 conformity scores 上独立重算**的值。S2 逐窗重算比对，不看实现。
2. 🔴 **覆盖率保证不得退化**——这是本门要拦的失败模式，三条各有锚点：
   · 窗口**必须互斥**（S1）。嵌套窗（"最近 3 个月" ⊂ "最近 6 个月"）会让同一个校准点
     被多个组重复使用，组内的有限样本论证当场失效；
   · 分位点**必须是有限样本修正**的第 ⌈(n+1)(1-α)⌉ 个（S2/S3）。换成经验分位数
     （`np.quantile` 之类）在小样本上系统性偏窄，正是"保证被削弱"的典型；
   · 样本不足的窗**必须 unavailable**（S4），沿用既有 `min_group_n` 与 `select_margin`
     的回退全局逻辑，并把 `margin_source` 如实写成 `global_fallback_group_unavailable`，
     不把全局保证冒充成近期保证。
3. **这是现成机制的延伸，不是新建校准框架**：报告 `purpose='REPORT_ONLY'`，不参与区间
   生成——预测期的边际选择仍走工况（regime）分组（S5/S6）。
4. `metric_weighted=false` **保持不变**，但含义必须**写成人话**（S8），并给出近期视图的
   去处；分层评分本身要真的按新旧切开（S7 用一份带制程漂移的语料把它逼出来）。

明确否决的两条（负责人已裁定，不在本门重新论证）：①只加权评分不动 conformal——评分报
"近期误差"而区间仍是"历史覆盖"，两个数字互相打架；②weighted conformal（Tibshirani 2019）
——它要求权重是似然比 `dP_test/dP_train`，而时间衰减 `exp(-λd)` 是启发式，硬套等于用高成本
把精确有限样本保证换成依赖无法验证漂移假设的近似。

反例判据（逐条已实跑）：
  · A conformal 分窗改用**嵌套**窗口（组重叠）→ S1 红；
  · B 组边际改用**经验分位数**（丢掉 (n+1) 有限样本修正）→ S2 红；
  · C 忽略 `min_group_n`，样本不足的窗照样出边际 → S3/S4 红；
  · D 组边际改用**全局** conformity scores（冒充本窗保证）→ S2 红；
  · E 时间窗报告参与区间生成（改变部署行为）→ S5 红；
  · F 分层评分不按窗过滤（用全量冒充近期）→ S7 红；
  · G 删掉 `metric_weighted` 的人话说明 → S8 红。
S0 是防恒真护栏：先证明这份语料真的跨越了多个时间窗、且**恰好**造出"有的窗够样本、
有的窗不够"的两种分支，否则 S3/S4 无论实现对错都可能碰巧通过。
"""
import math
import os
import sys
import tempfile
import time
import unittest
from datetime import datetime, timedelta, timezone

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ML_ROOT = os.path.join(REPO_ROOT, 'ml')
if ML_ROOT not in sys.path:
    sys.path.insert(0, ML_ROOT)

import numpy as np  # noqa: E402
import engines.training as training_mod  # noqa: E402
from engines.conformal import (  # noqa: E402
    build_time_window_coverage_report, cqr_scores, finite_sample_quantile,
)
from engines.training import (  # noqa: E402
    TIME_WINDOW_EDGES_DAYS, TrainingEngine, compute_sample_age_days, time_window_group,
)

FEATURES = ['r53_a', 'r53_b', 'r53_c']
LABEL = 'r53_y'
BASE_TIME = datetime(2026, 9, 1, tzinfo=timezone.utc)
# 语料分布：三个近窗各 70 条、最老的窗只有 6 条——刻意让 W12M_PLUS 达不到
# min_group_n，把"样本不足必须 unavailable + 回退全局"那条分支真正走一遍。
AGE_PLAN = ((0, 90, 70), (95, 180, 70), (190, 360, 70), (400, 540, 6))
# 190 天前的制程发生过一次台阶漂移（特征里没有这个变量），于是老样本的误差必然更大。
# S7 靠它证明分层评分**真的**在按新旧切行，而不是把全量数字抄四遍。
DRIFT_AFTER_DAYS = 200.0
DRIFT_MAGNITUDE = 25.0


def _lcg(seed):
    state = seed & 0xFFFFFFFF

    def nxt():
        nonlocal state
        state = (state * 1664525 + 1013904223) & 0xFFFFFFFF
        return state / 4294967296.0
    return nxt


def drifting_pool():
    rand = _lcg(20260909)
    rows = []
    index = 0
    for low, high, count in AGE_PLAN:
        for k in range(count):
            age = low + (high - low) * (k / max(1, count - 1))
            a = 100 + rand() * 40
            b = 250 + rand() * 100
            c = 90 + rand() * 20
            drift = DRIFT_MAGNITUDE if age >= DRIFT_AFTER_DAYS else 0.0
            rows.append({
                'r53_a': round(a, 4), 'r53_b': round(b, 4), 'r53_c': round(c, 4),
                'r53_y': round(0.6 * c + 0.15 * a - 0.02 * b + 12 + drift + (rand() - 0.5) * 4, 4),
                '_task_id': 70000 + index,
                '_recorded_at': (BASE_TIME - timedelta(days=age)).isoformat(),
            })
            index += 1
    return rows


def run_training(model_dir, pool):
    os.makedirs(model_dir, exist_ok=True)
    training_mod.ML_MODEL_DIR = model_dir
    engine = TrainingEngine('R53G')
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
    return engine, (status.get('metrics') or {})


class WindowedMetricsTests(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        cls._tmp_root = tempfile.mkdtemp(prefix='v66r53-')
        cls._orig_model_dir = training_mod.ML_MODEL_DIR
        cls._pool = drifting_pool()
        cls._engine, cls._metrics = run_training(os.path.join(cls._tmp_root, 'm1'), cls._pool)

    @classmethod
    def tearDownClass(cls):
        import shutil
        training_mod.ML_MODEL_DIR = cls._orig_model_dir
        shutil.rmtree(cls._tmp_root, ignore_errors=True)

    @property
    def calibration(self):
        cal = (self._engine._interval_calibration or {}).get(LABEL) or {}
        self.assertEqual(cal.get('method'), 'cqr_mondrian_oof',
                         f'夹具没走到 CQR Mondrian 路径，本门无从谈起：{cal.get("method")}')
        return cal

    @property
    def report(self):
        report = self.calibration.get('time_windows')
        self.assertIsInstance(report, dict, '缺 interval_calibration.time_windows：分层覆盖率报告没生成')
        self.assertNotEqual(report.get('status'), 'unavailable',
                            f'分层报告构建失败：{report.get("reason")}')
        return report

    # ── S0：防恒真护栏 ────────────────────────────────────────────────

    def test_s0_corpus_really_spans_windows_and_forces_both_branches(self):
        """S0：语料真的跨多个时间窗，且**同时**造出"够样本"与"不够样本"两种窗。

        只有一种分支被走过时，S3/S4 的通过说明不了什么。
        """
        ages = compute_sample_age_days([row['_recorded_at'] for row in self._pool])
        labels = {}
        for age in ages:
            labels[time_window_group(age)] = labels.get(time_window_group(age), 0) + 1
        self.assertGreaterEqual(len(labels), 3, f'S0 语料只落在 {len(labels)} 个窗里：{labels}')
        windows = self.report['windows']
        available = [k for k, v in windows.items() if v.get('status') == 'available']
        unavailable = [k for k, v in windows.items() if v.get('status') != 'available']
        self.assertGreaterEqual(len(available), 2, f'S0 可用窗不足：{windows}')
        self.assertGreaterEqual(len(unavailable), 1,
                                f'S0 没有任何"样本不足"的窗，回退分支从未被走过：{windows}')

    # ── S1：窗口必须互斥（覆盖率保证不退化的结构性前提）──────────────

    def test_s1_windows_partition_the_calibration_set(self):
        """🔴 S1：时间窗必须是校准集的一个**划分**——每个校准点恰好进一个窗。

        嵌套窗会让同一个点被多个组重复使用，组内的有限样本覆盖论证当场失效。
        反例 A（改用嵌套窗）红在这里。
        """
        report = self.report
        self.assertIs(report.get('windows_are_mutually_exclusive'), True)
        # ⚠ 判据必须以**未经分组的入参行数**为基准。拿分组结果里的计数去证分组本身
        # （grouped_n vs global_n）是恒真的：同一个点进两个组时，两个数会一起变大。
        inputs = int(report['input_calibration_n'])
        grouped = int(report['grouped_calibration_n'])
        summed = sum(int(v.get('calibration_n') or 0) for v in report['windows'].values())
        self.assertEqual(summed, grouped, f'S1 报告自身计数不自洽：{summed} vs {grouped}')
        self.assertEqual(grouped, inputs,
                         f'S1 各窗样本数之和 {grouped} ≠ 入参校准行数 {inputs}：'
                         f'窗口重叠（有点被收了两次）或有点没被任何窗收走')
        self.assertLessEqual(int(report['global_n']), inputs,
                             'S1 全局校准点数不得超过入参行数：分组阶段把行复制了')
        # 标签函数本身也必须是单值映射（同一个年龄只可能得到一个标签）。
        for age in (0.0, 45.0, 91.0, 120.0, 182.0, 300.0, 365.0, 900.0, None):
            label = time_window_group(age)
            self.assertIsInstance(label, str)
            self.assertEqual(label, time_window_group(age))

    # ── S2 / S3：组内仍是标准 split conformal，逐窗独立重算 ─────────────

    def test_s2_each_window_margin_is_a_standard_split_conformal_quantile(self):
        """🔴 S2：逐窗独立重算——本窗边际必须等于本窗 scores 的 ⌈(n+1)(1-α)⌉ 分位点。

        反例 B（换成经验分位数，丢掉有限样本修正）与反例 D（拿全局 scores 冒充本窗）
        都红在这里。这条不看实现，只用 `finite_sample_quantile` 在本窗数据上重算。
        """
        rng = _lcg(20261001)
        cal_y, cal_lo, cal_hi, cal_win = [], [], [], []
        # 三个窗：0-3M 给 40 条、3-6M 给 25 条、12M+ 只给 4 条（不足 min_group_n）。
        # 区间刻意偏窄：一部分点落在区间外，conformity score 才有非零分布——
        # 全是 0 的话有限样本分位点与经验分位数都等于 0，S2 对反例 B 就没有鉴别力。
        for label, count, err in (('W0_3M', 40, 3.0), ('W3_6M', 25, 5.0), ('W12M_PLUS', 4, 9.0)):
            for _ in range(count):
                y = 50 + rng() * 10
                center = y + (rng() - 0.5) * 2 * err       # 预测偏差
                half = 1.0                                  # 半宽固定且偏窄
                cal_y.append(y)
                cal_lo.append(center - half)
                cal_hi.append(center + half)
                cal_win.append(label)
        report = build_time_window_coverage_report(
            cal_y, cal_lo, cal_hi, cal_win, cal_y, cal_lo, cal_hi, cal_win,
            coverage=0.90, min_group_n=10)
        for label in ('W0_3M', 'W3_6M'):
            rows = [(y, lo, hi) for y, lo, hi, w in zip(cal_y, cal_lo, cal_hi, cal_win) if w == label]
            replica = finite_sample_quantile(
                cqr_scores([r[0] for r in rows], [r[1] for r in rows], [r[2] for r in rows]), 0.90)
            self.assertIsNotNone(replica)
            self.assertAlmostEqual(
                float(report['windows'][label]['margin']), float(replica), places=9,
                msg=f'S2 {label} 的边际不是本窗 scores 的有限样本分位点：'
                    f'报告 {report["windows"][label]["margin"]} vs 重算 {replica}')
            # 与"经验分位数"必须可区分，否则本条对反例 B 无鉴别力。
            scores = sorted(cqr_scores([r[0] for r in rows], [r[1] for r in rows], [r[2] for r in rows]))
            naive = float(np.quantile(np.asarray(scores), 0.90))
            self.assertNotAlmostEqual(
                float(replica), naive, places=6,
                msg=f'S2 本夹具上有限样本分位点与经验分位数恰好相等（{label}），无法分辨反例 B')
            self.assertGreaterEqual(float(replica), naive,
                                    'S2 有限样本修正只会让边际更宽，不会更窄')

    def test_s3_insufficient_window_gets_no_margin(self):
        """S3：达不到 `min_group_n` 的窗**不得**有边际——保证不能凭空发给小样本。

        反例 C（忽略 min_group_n）红在这里。
        """
        rng = _lcg(20261002)
        cal_y, cal_lo, cal_hi, cal_win = [], [], [], []
        for label, count in (('W0_3M', 30), ('W12M_PLUS', 4)):
            for _ in range(count):
                y = 50 + rng() * 10
                center = y + (rng() - 0.5) * 6.0
                cal_y.append(y)
                cal_lo.append(center - 1.0)
                cal_hi.append(center + 1.0)
                cal_win.append(label)
        report = build_time_window_coverage_report(
            cal_y, cal_lo, cal_hi, cal_win, cal_y, cal_lo, cal_hi, cal_win,
            coverage=0.90, min_group_n=10)
        thin = report['windows']['W12M_PLUS']
        self.assertEqual(thin['status'], 'unavailable', f'S3 4 条样本的窗被判为可用：{thin}')
        self.assertIsNone(thin['margin'], 'S3 样本不足的窗不得给出本窗边际')
        self.assertEqual(thin['margin_source'], 'global_fallback_group_unavailable',
                         'S3 回退必须如实标注来源，不得把全局保证冒充成本窗保证')
        self.assertTrue(str(thin.get('warning') or '').strip(), 'S3 不可用必须带原因文本')

    def test_s4_real_run_falls_back_honestly(self):
        """S4：真实训练里那个样本不足的窗，同样走到 unavailable + 如实标注来源。"""
        windows = self.report['windows']
        thin = [v for v in windows.values() if v.get('status') != 'available']
        self.assertTrue(thin, 'S4 真实运行里没有样本不足的窗（S0 应已拦住）')
        for entry in thin:
            self.assertIsNone(entry['margin'])
            self.assertEqual(entry['margin_source'], 'global_fallback_group_unavailable')
        for entry in windows.values():
            if entry.get('status') == 'available':
                self.assertEqual(entry['margin_source'], 'mondrian')
                self.assertIsNotNone(entry['margin'])

    # ── S5 / S6：报告不改变部署行为 ──────────────────────────────────

    def test_s5_report_does_not_participate_in_interval_generation(self):
        """🔴 S5：分层报告是只读的——区间生成仍走工况分组，时间窗不得挤进去。

        反例 E（让时间窗边际参与区间生成）红在这里。
        """
        report = self.report
        self.assertEqual(report.get('purpose'), 'REPORT_ONLY',
                         'S5 报告必须自曝只读用途')
        deployment_groups = set((self.calibration.get('groups') or {}).keys())
        window_labels = set(report['windows'].keys())
        self.assertEqual(deployment_groups & window_labels, set(),
                         f'S5 时间窗标签混进了部署用的分组轴：{deployment_groups & window_labels}')
        # 部署侧的全局边际不得被报告改写。
        self.assertEqual(self.calibration.get('global_margin'), report.get('global_margin'),
                         'S5 两侧读的应是同一个全局边际（同一份校准集），不是各算各的')

    def test_s6_reuses_the_existing_mondrian_machinery(self):
        """S6：复用既有机制，不新建校准框架——契约、名义覆盖与 min_group_n 都对齐既有值。"""
        report = self.report
        self.assertEqual(report.get('contract'), 'windowed_coverage_report.v1')
        self.assertEqual(report.get('method'), 'cqr_mondrian_oof_time_windows')
        self.assertEqual(float(report['nominal_coverage']),
                         float(self.calibration['nominal_coverage']),
                         'S6 分层报告的名义覆盖率必须与部署侧同一个值')
        self.assertEqual(int(report['min_group_n']), 10,
                         'S6 最小组样本量必须沿用既有 min_group_n')

    # ── S7：分层评分真的按新旧切行 ───────────────────────────────────

    def test_s7_windowed_scores_really_slice_by_recency(self):
        """🔴 S7：分层评分必须真的按样本新旧取行。

        语料在 200 天前有一次台阶漂移（特征里没有这个变量），所以近窗误差**必然**
        明显低于全量。若实现忽略了年龄过滤（反例 F），四个窗会给出同一个数字。
        """
        payload = (self._metrics.get(LABEL) or {}).get('windowed_metrics')
        self.assertIsInstance(payload, dict, 'S7 缺 metrics.windowed_metrics')
        self.assertEqual(payload.get('guarantee'), 'DESCRIPTIVE_ONLY',
                         'S7 累计窗只作描述性对比，必须自曝不承载覆盖保证')
        self.assertIs(payload.get('weighted'), False, 'S7 分层评分仍然不加权')
        by_label = {w['window']: w for w in payload['windows']}
        for label in ('RECENT_3M', 'RECENT_6M', 'RECENT_12M', 'ALL'):
            self.assertIn(label, by_label, f'S7 缺 {label} 窗')
        counts = [by_label[k]['n'] for k in ('RECENT_3M', 'RECENT_6M', 'RECENT_12M', 'ALL')]
        self.assertEqual(counts, sorted(counts), f'S7 累计窗的样本数必须单调不减：{counts}')
        self.assertLess(counts[0], counts[-1], 'S7 近窗与全量样本数相同，说明没真的过滤')
        recent_mae = float(by_label['RECENT_3M']['mae'])
        all_mae = float(by_label['ALL']['mae'])
        self.assertLess(recent_mae, all_mae * 0.8,
                        f'S7 近窗 MAE {recent_mae} 与全量 {all_mae} 没有拉开差距：'
                        f'漂移语料下这说明窗口过滤没生效')

    # ── S8：metric_weighted=false 的含义必须是人话 ──────────────────

    def test_s8_metric_weighted_meaning_is_plain_language(self):
        """S8：`metric_weighted` 仍为 false，但它的含义必须写成人话并指出近期视图去处。

        反例 G（删掉人话说明）红在这里。
        """
        weighting = (self._metrics.get(LABEL) or {}).get('sample_weighting') or {}
        self.assertIs(weighting.get('metric_weighted'), False,
                      'S8 本条不改加权口径，metric_weighted 必须仍是 false')
        meaning = str(weighting.get('metric_weighted_meaning') or '')
        self.assertTrue(meaning.strip(), 'S8 缺 metric_weighted 的人话说明')
        self.assertIn('历史混合分布', meaning, 'S8 说明必须点破"这是历史混合分布上的数"')
        self.assertIn('windowed_metrics', str(weighting.get('recent_view') or ''),
                      'S8 必须指出近期视图从哪读')
        self.assertTrue(str(weighting.get('weighted_conformal_rejected') or '').strip(),
                        'S8 必须留下"为什么不用 weighted conformal"的书面理由')
        self.assertTrue(str(self.report.get('declaration') or '').strip(),
                        'S8 分层覆盖率报告也要带人话声明')


if __name__ == '__main__':
    runner = unittest.TextTestRunner(verbosity=2)
    suite = unittest.TestLoader().loadTestsFromTestCase(WindowedMetricsTests)
    result = runner.run(suite)
    if result.wasSuccessful():
        print('TC66-R53-WINDOWED-METRICS GREEN')
    sys.exit(0 if result.wasSuccessful() else 1)
