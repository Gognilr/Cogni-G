"""B3h local hierarchical batch comparator.

This is an empirical-Bayes mixed-effects approximation, deliberately using
only numpy.  It is a *counter-model*, never a replacement for the primary
model: fixed effects are fitted on process features and batch random
intercepts are shrinkage estimates.  Missing/insufficient batch labels return
an explicit unavailable artifact instead of inventing batch evidence.
"""


MIN_ROWS = 12
MIN_BATCHES = 3
MIN_ROWS_PER_BATCH = 2


def fit_batch_comparator(np, X_scaled, y, batch_ids):
    """Fit fixed effects plus shrunk batch intercepts for one target."""
    if batch_ids is None:
        return {'available': False, 'reason': 'batch_id_missing'}
    ids = [str(v).strip() if v is not None else '' for v in batch_ids]
    if len(ids) != len(y) or any(not v for v in ids):
        return {'available': False, 'reason': 'batch_id_missing'}
    groups = sorted(set(ids))
    counts = {g: ids.count(g) for g in groups}
    if len(y) < MIN_ROWS or len(groups) < MIN_BATCHES or min(counts.values()) < MIN_ROWS_PER_BATCH:
        return {'available': False, 'reason': 'insufficient_batch_coverage',
                'n_rows': int(len(y)), 'n_batches': int(len(groups)),
                'min_rows_per_batch': int(min(counts.values())) if counts else 0}
    # Intercept + standardized process features. pinv makes collinearity an
    # explicit stable approximation rather than an accidental training crash.
    design = np.column_stack([np.ones(len(y)), X_scaled])
    beta = np.linalg.pinv(design).dot(y)
    residual = y - design.dot(beta)
    means = {g: float(np.mean([residual[i] for i, v in enumerate(ids) if v == g])) for g in groups}
    within_ss = sum((residual[i] - means[ids[i]]) ** 2 for i in range(len(y)))
    within_df = max(1, len(y) - len(groups))
    within_var = max(0.0, float(within_ss / within_df))
    raw_between = float(np.var(list(means.values()), ddof=1)) if len(groups) > 1 else 0.0
    mean_n = float(np.mean(list(counts.values())))
    between_var = max(0.0, raw_between - within_var / max(mean_n, 1.0))
    effects = {}
    for g in groups:
        n = counts[g]
        shrink = between_var / (between_var + within_var / n) if (between_var + within_var / n) > 0 else 0.0
        effects[g] = float(shrink * means[g])
    return {
        'available': True, 'method': 'empirical_bayes_random_intercept',
        'beta': [float(v) for v in beta], 'batch_effects': effects,
        'variance': {'between_batch': round(between_var, 8), 'within_batch': round(within_var, 8)},
        'n_rows': int(len(y)), 'n_batches': int(len(groups)), 'batch_field': None,
    }


def compare_prediction(np, artifact, x_scaled, batch_id, primary_value):
    """Return auditable comparison and Conditional recommendation signal."""
    if not artifact or not artifact.get('available'):
        return {'available': False, 'reason': (artifact or {}).get('reason', 'not_trained'),
                'recommendation_status': 'UNAVAILABLE'}
    if batch_id is None or not str(batch_id).strip():
        return {'available': False, 'reason': 'prediction_batch_id_missing',
                'recommendation_status': 'UNAVAILABLE'}
    bid = str(batch_id).strip()
    fixed = float(np.dot(np.asarray(artifact['beta']), np.r_[1.0, x_scaled]))
    # New batch has no observed random effect: use population mean (zero) and
    # say so; it must not borrow an arbitrary historical batch effect.
    known = bid in artifact.get('batch_effects', {})
    comparator = fixed + float(artifact['batch_effects'].get(bid, 0.0))
    between = float((artifact.get('variance') or {}).get('between_batch', 0.0))
    within = float((artifact.get('variance') or {}).get('within_batch', 0.0))
    scale = max((between + within) ** 0.5, abs(float(primary_value)) * 0.05, 1e-6)
    delta = abs(float(primary_value) - comparator)
    disagreement = delta > 1.96 * scale
    return {'available': True, 'method': artifact.get('method'), 'batch_known': known,
            'comparator_value': round(comparator, 4), 'primary_value': round(float(primary_value), 4),
            'absolute_difference': round(delta, 4), 'disagreement': bool(disagreement),
            'recommendation_status': 'Conditional' if disagreement else 'UNCHANGED',
            'variance': artifact.get('variance')}
