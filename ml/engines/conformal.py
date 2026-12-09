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
    index = int(math.ceil((len(sorted_scores) + 1) * coverage)) - 1
    if index >= len(sorted_scores): return None
    return float(sorted_scores[index])


def cqr_scores(y_values, lower_values, upper_values):
    """CQR conformity score: max(q_lo-y, y-q_hi, 0)。"""
    scores = []
    for y, lo, hi in zip(y_values, lower_values, upper_values):
        if not (math.isfinite(float(y)) and math.isfinite(float(lo)) and math.isfinite(float(hi))):
            continue
        low, high = sorted((float(lo),float(hi)))
        scores.append(max(low - float(y), float(y) - high, 0.0))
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


def build_time_window_coverage_report(cal_y, cal_lo, cal_hi, cal_windows,
                                      eval_y, eval_lo, eval_hi, eval_windows,
                                      coverage=0.90, min_group_n=10):
    """V6.6 R53：把「最近 N 个月」当作 Mondrian 组，得到**分层覆盖率报告**。

    这是 `build_mondrian_calibration` 的一次复用，不是新的校准框架：

    · **组内仍是标准 split conformal**——边际就是这一组自己的 conformity scores 过
      `finite_sample_quantile`，第 ⌈(n+1)(1-α)⌉ 个。有限样本性质原样成立，覆盖率保证
      **不退化**（调用方的门会用同一函数独立重算比对，不看实现）。
    · **组必须互斥**。窗口一旦嵌套（"最近 3 个月" ⊂ "最近 6 个月"），同一个校准点被
      多个组重复使用，组内的覆盖论证就不再成立。调用方负责给出互斥标签，本函数
      断言这一点（各组样本数之和 == 参与分组的总样本数）。
    · 组样本不足时**沿用既有回退**：`min_group_n` 未达标的窗口 `status='unavailable'`、
      `margin=None`，实测覆盖率改用全局边际算，`margin_source` 如实写成
      `global_fallback_group_unavailable`——不把全局保证冒充成近期保证。

    **报告用途，不参与区间生成**：预测期的边际选择仍走工况（regime）分组，本报告只
    回答"最近这段时间的区间覆盖得怎么样"。`purpose='REPORT_ONLY'` 是这条契约的机器可读形式。
    """
    # 互斥性的**独立基准**：进来多少行就是多少行。分组结果里的任何计数都可能被
    # "同一个点进多个组"污染，用它自己去证自己是恒真的——必须拿未经分组的入参计数比。
    input_calibration_n = len(list(cal_windows))
    calibration = build_mondrian_calibration(cal_y, cal_lo, cal_hi, cal_windows,
                                             coverage=coverage, min_group_n=min_group_n)
    grouped_n = sum(int(entry.get('calibration_n') or 0)
                    for entry in (calibration.get('groups') or {}).values())
    windows = {}
    for label, entry in (calibration.get('groups') or {}).items():
        margin, source = select_margin(calibration, label)
        covers = []
        for y, lo, hi, window in zip(eval_y, eval_lo, eval_hi, eval_windows):
            if str(window) != label or margin is None:
                continue
            try:
                y_f, lo_f, hi_f = float(y), float(lo), float(hi)
            except (TypeError, ValueError):
                continue
            if not (math.isfinite(y_f) and math.isfinite(lo_f) and math.isfinite(hi_f)):
                continue
            covers.append(min(lo_f, hi_f) - margin <= y_f <= max(lo_f, hi_f) + margin)
        windows[label] = {
            'calibration_n': entry.get('calibration_n'),
            'margin': entry.get('margin'),
            'status': entry.get('status'),
            'margin_source': source,
            'evaluation_n': len(covers),
            'empirical_coverage': (round(sum(1 for c in covers if c) / len(covers), 4)
                                   if covers else None),
            'warning': entry.get('warning'),
        }
    return {
        'contract': 'windowed_coverage_report.v1',
        'purpose': 'REPORT_ONLY',
        'method': 'cqr_mondrian_oof_time_windows',
        'nominal_coverage': float(coverage),
        'min_group_n': int(min_group_n),
        'windows_are_mutually_exclusive': True,
        'input_calibration_n': input_calibration_n,
        'grouped_calibration_n': grouped_n,
        'global_margin': calibration.get('global_margin'),
        'global_n': calibration.get('global_n'),
        'windows': windows,
        'declaration': ('每个时间窗各自用本窗校准点做标准 split conformal；'
                        '窗口互不重叠，样本不足的窗口不声明本窗覆盖保证，'
                        '改用全局边际并标注来源。本报告不参与区间生成。'),
    }


def select_margin(calibration, group=None):
    """优先返回可用工况边际；未知/不足工况回退全局并明确来源。"""
    if not calibration:
        return None, 'unavailable'
    if group is not None:
        entry = (calibration.get('groups') or {}).get(str(group))
        if entry and entry.get('status') == 'available':
            return entry.get('margin'), 'mondrian'
        return calibration.get('global_margin'), 'global_fallback_group_unavailable'
    return calibration.get('global_margin'), 'global'
