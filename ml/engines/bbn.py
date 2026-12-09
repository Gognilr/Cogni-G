# W2-2 拆分自 server.py（2026-07-02 逐字搬运，行为不变）。
# 贝叶斯信念更新：专家驳回 → CPT 增量更新。

# ─────────────────────────────────────────────
# 贝叶斯 BBN 条件概率增量更新器
# ─────────────────────────────────────────────
class BayesianBeliefUpdater:
    """
    Laplace 平滑增量更新贝叶斯信念网络（BBN）条件概率表（CPT）。

    规范来源：深度执行版 §四.2 "贝叶斯 BBN 条件概率增量更新伪代码"

    设计：此类为纯计算工具，不直接访问持久化数据库。
    主进程（TypeScript）负责读取当前 p_value / sample_count，传入本类计算，
    再将新值写回主数据库 causal_edges 表，保证数据一致性。
    """

    # Laplace 平滑系数（alpha = 1 对应 add-one 平滑，防止概率塌陷到 0/1）
    LAPLACE_ALPHA: float = 1.0

    @staticmethod
    def compute_new_cpt(
        current_p: float,
        current_count: int,
        expert_rejection_type: str = 'generic'
    ) -> dict:
        """
        给定当前条件概率和样本数，计算一次专家驳回后的新 CPT 参数。

        公式（Laplace 增量）：
            new_count = current_count + 1
            new_p     = current_p * (current_count + 2 * alpha) / (new_count + 2 * alpha)

        参数：
            current_p     -- 当前条件概率 P(child|parent)，缺省先验 0.5
            current_count -- 当前累积观测次数，首次为 0
            expert_rejection_type -- 驳回类型（用于记录，不影响计算）

        返回：
            {
              'new_p_value':      float（4 位小数精度）,
              'new_sample_count': int,
              'delta_p':          float（概率变化量，可用于监控）,
              'rejection_type':   str
            }
        """
        import math
        if (isinstance(current_p, bool) or not isinstance(current_p,(float,int)) or
                not math.isfinite(current_p) or not 0 <= current_p <= 1 or type(current_count) is not int or current_count < 0):
            raise ValueError('Invalid BBN probability/count')
        alpha = BayesianBeliefUpdater.LAPLACE_ALPHA
        new_count = current_count + 1
        # current_p is the *stored posterior*, not an unsmoothed frequency.
        # A rejection contributes zero successes and one additional observation.
        new_p_raw = current_p * (current_count + 2 * alpha) / (new_count + 2 * alpha)
        new_p = round(new_p_raw, 6)
        delta_p = round(new_p - current_p, 6)
        return {
            'new_p_value': new_p,
            'new_sample_count': new_count,
            'delta_p': delta_p,
            'rejection_type': expert_rejection_type,
        }
