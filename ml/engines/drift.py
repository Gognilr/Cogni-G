# W3-6 在线漂移检测（2026-07-02 新增）。
# ADWIN（ADaptive WINdowing，Bifet & Gavaldà 2007）：自适应窗口变点检测，
# 指数直方图桶压缩（内存 O(M·log n)），方差敏感 Hoeffding 型切割界。
# 用途：对「预测误差流」（训练期 CV 袋外残差按样本行序 ≈ 时间序）检测误差水平突变；
# 亦可对 /drift_status 传入的实时 error_stream 运行。
# 注：DDM 为分类错误率设计（Bernoulli 流），不适用于回归误差流，故选 ADWIN。
import math


class Adwin:
    """自适应窗口均值变点检测器。

    add(x) 逐样本喂入，返回本次是否发生切割（True = 检测到分布均值变化，
    旧数据已从窗口丢弃）。窗口始终只保留与当前分布一致的最近数据。
    delta：置信参数（误报率上界），默认 0.002（社区常用默认）。
    """

    def __init__(self, delta: float = 0.002, max_buckets: int = 5):
        self.delta = float(delta)
        self.M = int(max_buckets)
        # levels[i] = 桶列表（每桶覆盖 2^i 个样本），列表内按时间旧→新
        self.levels = [[]]  # 每桶 = [sum, sq_sum]
        self.n = 0          # 当前窗口样本数
        self.total = 0.0
        self.sq_total = 0.0
        self.n_cuts = 0

    def add(self, x) -> bool:
        x = float(x)
        self.levels[0].append([x, x * x])
        self.n += 1
        self.total += x
        self.sq_total += x * x
        self._compress()
        return self._detect_and_cut()

    def mean(self) -> float:
        return self.total / self.n if self.n else 0.0

    def variance(self) -> float:
        if self.n < 2:
            return 0.0
        v = (self.sq_total - self.total * self.total / self.n) / self.n
        return max(v, 0.0)

    def _compress(self):
        i = 0
        while i < len(self.levels):
            if len(self.levels[i]) > self.M:
                # 合并最旧两桶升级到 i+1 层
                a = self.levels[i].pop(0)
                b = self.levels[i].pop(0)
                if i + 1 >= len(self.levels):
                    self.levels.append([])
                self.levels[i + 1].append([a[0] + b[0], a[1] + b[1]])
            else:
                i += 1

    def _iter_buckets_old_to_new(self):
        """按时间旧→新产出 (sum, sq_sum, count)。层级越高越旧。"""
        for i in range(len(self.levels) - 1, -1, -1):
            cnt = 1 << i
            for s, ss in self.levels[i]:
                yield s, ss, cnt

    def _detect_and_cut(self) -> bool:
        """枚举桶边界切点，方差敏感界判显著则丢弃旧侧最旧桶；重复至无切割。"""
        if self.n < 2:
            return False
        cut_happened = False
        again = True
        while again:
            again = False
            buckets = list(self._iter_buckets_old_to_new())
            if len(buckets) < 2:
                break
            v = self.variance()
            # delta' = delta / ln n（论文建议的多重检验校正）
            log_n = math.log(max(self.n, 2))
            dd = math.log(2.0 * log_n / self.delta)
            n0 = 0.0
            s0 = 0.0
            # 切点只取桶边界；最新一桶不可整体切走（保证两侧非空）
            for k in range(len(buckets) - 1):
                s, ss, cnt = buckets[k]
                n0 += cnt
                s0 += s
                n1 = self.n - n0
                if n0 < 1 or n1 < 1:
                    continue
                mean0 = s0 / n0
                mean1 = (self.total - s0) / n1
                m = 1.0 / (1.0 / n0 + 1.0 / n1)  # 调和均值/2
                eps = math.sqrt((2.0 / m) * v * dd) + (2.0 / (3.0 * m)) * dd
                if abs(mean0 - mean1) > eps:
                    # 显著变化：丢弃窗口最旧一桶（渐进收缩，标准做法），重新检测
                    self._drop_oldest_bucket()
                    self.n_cuts += 1
                    cut_happened = True
                    again = self.n >= 2
                    break
        return cut_happened

    def _drop_oldest_bucket(self):
        for i in range(len(self.levels) - 1, -1, -1):
            if self.levels[i]:
                s, ss = self.levels[i].pop(0)
                cnt = 1 << i
                self.n -= cnt
                self.total -= s
                self.sq_total -= ss
                return


def detect_error_drift(errors, delta: float = 0.002, min_n: int = 12) -> dict:
    """对按时间序排列的误差序列（绝对误差）运行 ADWIN，返回漂移结论。

    errors：chronological 数值序列（NaN/inf 自动剔除）。
    结论字段：drift_detected / n_cuts / window_kept（ADWIN 判定与当前分布一致的
    最近样本数）/ baseline_mae vs recent_mae（被丢弃旧段 vs 保留窗口）/ direction。
    """
    clean = []
    for e in errors:
        try:
            f = float(e)
        except (TypeError, ValueError):
            continue
        if math.isfinite(f):
            clean.append(abs(f))
    n = len(clean)
    if n < min_n:
        return {'method': 'adwin', 'n': n, 'insufficient_data': True,
                'drift_detected': False, 'min_n': min_n}
    ad = Adwin(delta=delta)
    first_cut_index = None
    for i, e in enumerate(clean):
        if ad.add(e) and first_cut_index is None:
            first_cut_index = i
    kept = max(ad.n, 1)
    recent = clean[-kept:]
    base = clean[:n - kept] if n > kept else clean
    recent_mae = sum(recent) / len(recent)
    baseline_mae = sum(base) / len(base)
    return {
        'method': 'adwin', 'delta': delta, 'n': n,
        'drift_detected': ad.n_cuts > 0,
        'n_cuts': ad.n_cuts,
        'first_cut_index': first_cut_index,
        'window_kept': kept,
        'baseline_mae': round(baseline_mae, 6),
        'recent_mae': round(recent_mae, 6),
        'mae_ratio': round(recent_mae / max(baseline_mae, 1e-12), 4),
        'direction': ('degrading' if recent_mae > baseline_mae * 1.05
                      else ('improving' if recent_mae < baseline_mae * 0.95 else 'stable')),
        'note': '误差序列按训练样本行序（≈时间序）；window_kept=与当前误差分布一致的最近样本数',
    }
