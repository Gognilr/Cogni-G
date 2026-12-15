# W2-2 拆分自 server.py（2026-07-02 逐字搬运，行为不变）。
import math
# OOD/MSPC：PCA 子空间控制限（T2/SPE）拟合与打分。

# ─────────────────────────────────────────────
# G1 MSPC（多变量统计过程控制）：PCA T²/SPE 控制限 + 贡献图
# 比 IsolationForest 更可解释的线性多变量异常诊断（SIMCA 工业标准）。
# 在标准化后的特征矩阵上做 PCA，保留 var_keep 方差；
#   T² 控制限用 F 分布，SPE（Q 统计量）控制限用 Jackson-Mudholkar 公式。
# ─────────────────────────────────────────────
def _mspc_fit(np, X_scaled, var_keep=0.90, sp_stats=None):
    """对标准化特征矩阵拟合 MSPC 模型，返回可 JSON 序列化的字典（失败返回 None）。"""
    try:
        X = np.asarray(X_scaled, dtype=float)
        n, d = X.shape
        if n < 8 or d < 2:
            return None  # 样本/变量过少，控制限不稳，不启用
        C = np.cov(X, rowvar=False)                 # d×d 协方差（X 已标准化，均值≈0）
        eigvals, eigvecs = np.linalg.eigh(C)        # 升序
        order = np.argsort(eigvals)[::-1]
        eigvals = np.clip(eigvals[order], 0.0, None)
        eigvecs = eigvecs[:, order]
        total = float(eigvals.sum())
        if total <= 1e-12:
            return None
        cum = np.cumsum(eigvals) / total
        k = int(np.searchsorted(cum, var_keep) + 1)
        # Keep a residual direction and a positive F denominator. A rank-one
        # point cloud cannot establish independent SIMCA control limits.
        tol = max(n, d) * np.finfo(float).eps * float(eigvals[0])
        rank = int(np.count_nonzero(eigvals > tol))
        max_k = min(d - 1, n - 2, rank - 1)
        if max_k < 1 or sp_stats is None:
            return None
        k = max(1, min(k, max_k))
        P = eigvecs[:, :k]                          # d×k 载荷
        lam = eigvals[:k]                          # 保留特征值
        lam_res = eigvals[k:]                      # 残差特征值（SPE 限用）

        def t2_lim(alpha):
            if sp_stats is None or n <= k:
                return float('inf')                 # 无 scipy → 不设 T² 限（exceeded 恒 False）
            f_val = float(sp_stats.f.ppf(alpha, k, n - k))
            return float(k * (n - 1) * (n + 1) / (n * (n - k)) * f_val)

        def spe_lim(alpha):
            th1 = float(lam_res.sum()); th2 = float((lam_res ** 2).sum()); th3 = float((lam_res ** 3).sum())
            if th1 <= 1e-12 or th2 <= 1e-12:
                return float('inf')                 # 无残差维 → 不设 SPE 限
            h0 = 1.0 - (2.0 * th1 * th3) / (3.0 * th2 ** 2)
            if abs(h0) < 1e-6:
                h0 = 1e-6 if h0 >= 0 else -1e-6
            za = float(sp_stats.norm.ppf(alpha)) if sp_stats is not None else (1.645 if alpha < 0.96 else 2.326)
            term = (za * math.sqrt(2.0 * th2 * h0 * h0)) / th1 + 1.0 + (th2 * h0 * (h0 - 1.0)) / (th1 ** 2)
            if term <= 0:
                return float('inf')
            return float(th1 * (term ** (1.0 / h0)))

        lims = [t2_lim(0.95), t2_lim(0.99), spe_lim(0.95), spe_lim(0.99)]
        if not all(math.isfinite(v) and v > 0 for v in lims):
            return None  # no valid independent evidence; never publish Infinity
        return {
            'components': P.tolist(), 'eigenvalues': lam.tolist(),
            'residual_eigenvalues': lam_res.tolist(),
            'n_components': int(k), 'n_samples': int(n), 'n_features': int(d),
            'var_explained': round(float(cum[k - 1]), 4),
            't2_limit_95': lims[0], 't2_limit_99': lims[1],
            'spe_limit_95': lims[2], 'spe_limit_99': lims[3],
        }
    except Exception as e:
        print(f'[ML MSPC] 拟合失败（跳过）: {e}')
        return None
def _mspc_score(np, mspc, x_vec):
    """对单条标准化特征向量计算 (t2, spe, t2_contrib[], spe_contrib[])。"""
    P = np.asarray(mspc['components'], dtype=float)        # d×k
    lam = np.asarray(mspc['eigenvalues'], dtype=float)     # k
    x = np.asarray(x_vec, dtype=float).reshape(-1)
    lam_safe = np.where(lam > 1e-12, lam, 1e-12)
    t = x @ P                                              # 得分 (k,)
    t2 = float(np.sum((t ** 2) / lam_safe))
    x_hat = P @ t                                          # 重构 (d,)
    resid = x - x_hat
    spe = float(np.sum(resid ** 2))
    spe_contrib = (resid ** 2).tolist()                    # SPE 各变量贡献=残差平方
    coef = t / lam_safe                                    # (k,)
    t2_contrib = (x * (P @ coef)).tolist()                 # T² 各变量贡献
    return t2, spe, t2_contrib, spe_contrib
