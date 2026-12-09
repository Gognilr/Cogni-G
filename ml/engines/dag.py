# W2-2 拆分自 server.py（2026-07-02 逐字搬运，行为不变）。
# DAG 因果分析引擎。

# ─────────────────────────────────────────────
# 贝叶斯 DAG 因果推断引擎（PC 算法，数据门控）
# ─────────────────────────────────────────────
class DagAnalysisEngine:
    """
    简化版 PC 算法（Constraint-based 因果发现）。
    使用 Fisher-Z 条件独立性检验逐步剪枝完全无向图，
    再用 V-结构 + Meek R1 规则定向剩余边。
    依赖：numpy、scipy（requirements.txt 已有），无需新增依赖。
    启用门控由主进程 IPC 负责（结构化驳回样本 >= 200）；
    本引擎仅做纯数值计算，不访问数据库。
    """

    ALPHA = 0.05   # 条件独立性检验显著性水平

    # ── 偏相关系数（基于回归残差，支持任意条件集大小）───────────────
    @staticmethod
    def _partial_corr(data, x: int, y: int, z_set: frozenset) -> float:
        import numpy as np
        if not z_set:
            r_mat = np.corrcoef(data[:, x], data[:, y])
            return float(r_mat[0, 1])
        z_cols = sorted(z_set)
        Z = np.column_stack([data[:, i] for i in z_cols] + [np.ones(len(data))])
        def residual(col_idx):
            coef, _, _, _ = np.linalg.lstsq(Z, data[:, col_idx], rcond=None)
            return data[:, col_idx] - Z @ coef
        rx, ry = residual(x), residual(y)
        std_x, std_y = float(np.std(rx)), float(np.std(ry))
        if std_x < 1e-10 or std_y < 1e-10:
            return 0.0
        return float(np.dot(rx - rx.mean(), ry - ry.mean()) / (len(rx) * std_x * std_y))

    # ── Fisher-Z 条件独立性检验 ──────────────────────────────────────
    @classmethod
    def _cond_indep(cls, data, x: int, y: int, z_set: frozenset, n: int):
        import math
        from scipy import stats as sp_stats
        r = cls._partial_corr(data, x, y, z_set)
        r = max(-0.9999, min(0.9999, r))
        z_val = 0.5 * math.log((1.0 + r) / (1.0 - r))
        se = 1.0 / max(math.sqrt(max(n - len(z_set) - 3, 1)), 1e-6)
        p_val = 2.0 * (1.0 - sp_stats.norm.cdf(abs(z_val / se)))
        return p_val > cls.ALPHA, float(p_val), abs(r)

    # ── 主分析方法：PC skeleton + V-结构 + Meek R1 ──────────────────
    @classmethod
    def analyze(cls, col_names: list, data_matrix) -> dict:
        """
        col_names : list[str]      特征/目标列名
        data_matrix: np.ndarray   (n_samples, n_cols)
        返回: {ok, nodes, edges, n_edges_total, n_samples, algorithm}
        """
        import numpy as np
        from itertools import combinations

        data_matrix = np.asarray(data_matrix, dtype=float)
        if data_matrix.ndim != 2 or not np.isfinite(data_matrix).all():
            return {'ok':False,'code':'DAG_EVIDENCE_INVALID','error':'输入必须是有限数值的二维矩阵'}
        n, p = data_matrix.shape
        if len(col_names) != p or len(set(col_names)) != p:
            return {'ok':False,'code':'DAG_SCHEMA_MISMATCH','error':'字段数或唯一性与样本不一致'}
        if p < 2:
            return {'ok': False, 'error': '至少需要 2 个特征列'}
        if n < 10:
            return {'ok': False, 'code':'DAG_EVIDENCE_INSUFFICIENT', 'error': f'样本量不足（{n} 行），至少需要 10 行'}

        # 标准化
        std = data_matrix.std(axis=0)
        if np.any(std < 1e-10):
            return {'ok':False,'code':'DAG_EVIDENCE_INSUFFICIENT','error':'常量字段缺少可辨识的统计信息'}
        data = (data_matrix - data_matrix.mean(axis=0)) / std

        # Step 1：完全无向图
        adj = {i: set(range(p)) - {i} for i in range(p)}
        sep_sets = {}   # (i,j) -> frozenset 分离集

        # Step 2：PC skeleton — 按条件集大小从 0 逐步剪枝
        max_depth = min(3, p - 2)   # 最大条件集大小，限制运行时间
        for depth in range(max_depth + 1):
            to_remove = []
            for x in range(p):
                for y in sorted(adj[x]):
                    if y <= x:
                        continue
                    neighbors_x = adj[x] - {y}
                    if len(neighbors_x) < depth:
                        continue
                    for z_tup in combinations(sorted(neighbors_x), depth):
                        z_set = frozenset(z_tup)
                        try:
                            indep, _, _ = cls._cond_indep(data, x, y, z_set, n)
                        except (ValueError, ArithmeticError, np.linalg.LinAlgError):
                            return {'ok':False,'code':'DAG_EVIDENCE_INSUFFICIENT','error':'无法检验条件独立性'}
                        if indep:
                            to_remove.append((x, y))
                            sep_sets[(x, y)] = sep_sets[(y, x)] = z_set
                            break
            for x, y in to_remove:
                adj[x].discard(y)
                adj[y].discard(x)

        # Step 3：V-结构定向（x → z ← y，x 和 y 不相邻）
        oriented = {}   # (i,j): True 表示 i→j
        for z in range(p):
            potential_parents = [v for v in range(p) if z in adj[v]]
            for x, y in combinations(potential_parents, 2):
                if y not in adj[x]:                       # x 与 y 不相邻
                    sep = sep_sets.get((x, y), frozenset())
                    if z not in sep:                       # z 不在分离集中
                        oriented[(x, z)] = True
                        oriented[(y, z)] = True

        # Step 4：Meek R1（z→x，z 不邻接 y → 定向 x→y，避免新 V-结构）
        changed, iters = True, 0
        while changed and iters < 20:
            changed = False
            iters += 1
            for x in range(p):
                for y in sorted(adj[x]):
                    if (x, y) in oriented or (y, x) in oriented:
                        continue
                    for z in range(p):
                        if (z, x) in oriented and y not in adj.get(z, set()):
                            oriented[(x, y)] = True
                            changed = True
                            break

        # Step 5：组装边列表
        edges = []
        seen_pairs = set()
        for x in range(p):
            for y in sorted(adj[x]):
                pair = (min(x, y), max(x, y))
                if pair in seen_pairs:
                    continue
                seen_pairs.add(pair)
                r_abs = abs(cls._partial_corr(data, x, y, frozenset()))
                if (x, y) in oriented:
                    direction, from_n, to_n = 'causal', col_names[x], col_names[y]
                elif (y, x) in oriented:
                    direction, from_n, to_n = 'causal', col_names[y], col_names[x]
                else:
                    direction, from_n, to_n = 'undetermined', col_names[x], col_names[y]
                edges.append({
                    'from': from_n,
                    'to':   to_n,
                    'strength': round(r_abs, 3),
                    'direction': direction,
                })
        edges.sort(key=lambda e: e['strength'], reverse=True)
        return {
            'ok':           True,
            'nodes':        list(col_names),
            'edges':        edges[:50],          # 最多 50 条，避免前端过载
            'n_edges_total': len(edges),
            'n_samples':    int(n),
            'algorithm':    f'PC-simplified (Fisher-Z, alpha={cls.ALPHA}, max_depth={max_depth})',
        }
