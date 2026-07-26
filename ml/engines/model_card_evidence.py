"""K4 model-card evaluation evidence.

All values are calculated from held-out/OOF observations.  The returned
Williams points deliberately contain no row identifier or raw feature value.
"""

def build_evidence(np, X, actual, predicted, baseline, evaluation_mask,
                   interval_low=None, interval_high=None, regimes=None):
    mask = np.asarray(evaluation_mask, dtype=bool) & np.isfinite(actual) & np.isfinite(predicted)
    if int(mask.sum()) < 2:
        return {'available': False, 'reason': '独立评估样本不足，不能生成模型卡评估证据'}
    y = np.asarray(actual, dtype=float)
    pred = np.asarray(predicted, dtype=float)
    base = np.asarray(baseline, dtype=float)
    model_mae = float(np.mean(np.abs(y[mask] - pred[mask])))
    baseline_mae = float(np.mean(np.abs(y[mask] - base[mask])))
    skill = None if baseline_mae <= 0 else (1.0 - model_mae / baseline_mae)

    # Hat diagonal on standardized training coordinates.  pinv is intentional:
    # collinear process variables must not crash the audit report.
    x = np.asarray(X, dtype=float)
    centered = x - np.mean(x, axis=0)
    scale = np.std(centered, axis=0)
    scale[scale <= 1e-12] = 1.0
    design = np.column_stack([np.ones(x.shape[0]), centered / scale])
    leverage = np.einsum('ij,jk,ik->i', design, np.linalg.pinv(design.T @ design), design)
    p = int(design.shape[1]); n = int(design.shape[0])
    resid = y - pred
    mse = float(np.sum((resid[mask]) ** 2) / max(1, int(mask.sum()) - p))
    denom = np.sqrt(max(mse, 1e-18) * np.maximum(1.0 - leverage, 1e-12))
    std_resid = resid / denom
    points = []
    regime_values = np.asarray(regimes, dtype=object) if regimes is not None else None
    for i in np.flatnonzero(mask):
        point = {'leverage': round(float(leverage[i]), 8), 'standardized_residual': round(float(std_resid[i]), 8)}
        if regime_values is not None and regime_values.shape[0] == n and regime_values[i] is not None:
            point['regime'] = str(regime_values[i])
        points.append(point)

    coverage = {'available': False, 'reason': '训练未生成独立预测区间'}
    if interval_low is not None and interval_high is not None:
        lo = np.asarray(interval_low, dtype=float); hi = np.asarray(interval_high, dtype=float)
        covered_mask = mask & np.isfinite(lo) & np.isfinite(hi)
        if int(covered_mask.sum()) > 0:
            inside = (y >= np.minimum(lo, hi)) & (y <= np.maximum(lo, hi))
            by_regime = {}
            values = regime_values if regime_values is not None and regime_values.shape[0] == n else np.array(['global'] * n, dtype=object)
            for regime in sorted({str(values[i]) for i in np.flatnonzero(covered_mask)}):
                group = covered_mask & np.array([str(v) == regime for v in values])
                by_regime[regime] = {'n': int(group.sum()), 'coverage': round(float(np.mean(inside[group])), 6)}
            coverage = {'available': True, 'nominal_coverage': 0.90,
                        'empirical_coverage': round(float(np.mean(inside[covered_mask])), 6),
                        'by_regime': by_regime}
    return {
        'available': True,
        'evaluation_n': int(mask.sum()),
        'skill_score': {'available': skill is not None, 'model_mae': round(model_mae, 8),
                        'baseline_mae': round(baseline_mae, 8),
                        'value': None if skill is None else round(float(skill), 8),
                        'baseline': 'fold_training_mean'},
        'interval_coverage': coverage,
        'williams': {'points': points, 'leverage_threshold': round(3.0 * p / n, 8),
                     'standardized_residual_threshold': 3.0, 'feature_dimension_with_intercept': p},
    }
