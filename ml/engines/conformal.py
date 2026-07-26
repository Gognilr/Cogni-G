"""B1c：CQR 与 Mondrian 分组校准的无状态数学内核。

这里刻意不训练模型，也不猜测工况；调用方必须提供 OOF 分位数预测和来自
A3s 的 ``regime_index``。分组样本不足时返回 unavailable，而不是把全局结果
伪装成逐工况覆盖保证。
"""
import math


def finite_sample_quantile(sorted_scores, coverage=0.90):
    """Split conformal 的有限样本分位点（第 ceil((n+1)*(1-alpha)) 个）。"""
    if not sorted_scores:
        return None
    index = min(int(math.ceil((len(sorted_scores) + 1) * coverage)), len(sorted_scores)) - 1
    return float(sorted_scores[index])


def cqr_scores(y_values, lower_values, upper_values):
    """CQR conformity score: max(q_lo-y, y-q_hi, 0)。"""
    scores = []
    for y, lo, hi in zip(y_values, lower_values, upper_values):
        if not (math.isfinite(float(y)) and math.isfinite(float(lo)) and math.isfinite(float(hi))):
            continue
        scores.append(max(float(lo) - float(y), float(y) - float(hi), 0.0))
    return sorted(scores)


def build_mondrian_calibration(y_values, lower_values, upper_values, groups,
                               coverage=0.90, min_group_n=10):
    """从校准集建立全局与各工况 CQR 边际。

返回的 group 状态是审计契约：不满足最小样本量的分组不会得到校准边际。
"""
    global_scores = cqr_scores(y_values, lower_values, upper_values)
    result = {
        'method': 'cqr_mondrian_oof',
        'nominal_coverage': float(coverage),
        'global_margin': finite_sample_quantile(global_scores, coverage),
        'global_n': len(global_scores),
        'groups': {},
    }
    grouped = {}
    for y, lo, hi, group in zip(y_values, lower_values, upper_values, groups):
        if group is None or str(group).strip() == '':
            continue
        key = str(group)
        grouped.setdefault(key, [[], [], []])
        grouped[key][0].append(y)
        grouped[key][1].append(lo)
        grouped[key][2].append(hi)
    for key, (ys, los, his) in grouped.items():
        scores = cqr_scores(ys, los, his)
        available = len(scores) >= min_group_n
        result['groups'][key] = {
            'calibration_n': len(scores),
            'margin': finite_sample_quantile(scores, coverage) if available else None,
            'status': 'available' if available else 'unavailable',
            'warning': None if available else '工况校准样本不足，未声明该工况覆盖保证',
        }
    return result


def select_margin(calibration, group=None):
    """优先返回可用工况边际；未知/不足工况回退全局并明确来源。"""
    if not calibration:
        return None, 'unavailable'
    if group is not None:
        entry = (calibration.get('groups') or {}).get(str(group))
        if entry and entry.get('status') == 'available':
            return entry.get('margin'), 'mondrian'
        if entry:
            return calibration.get('global_margin'), 'global_fallback_group_unavailable'
    return calibration.get('global_margin'), 'global'
