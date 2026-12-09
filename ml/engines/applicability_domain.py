"""L1 applicability-domain evidence: SIMCA + leverage + kNN.

The model artefact contains only standardized coordinates and derived limits.
All three detectors deliberately retain their own evidence; the combined level
is not a replacement for an individual diagnostic.
"""
import math


LEVELS = ('IN_DOMAIN', 'NEAR_BOUNDARY', 'OUT_OF_DOMAIN', 'UNKNOWN')
_RANK = {'IN_DOMAIN': 0, 'NEAR_BOUNDARY': 1, 'OUT_OF_DOMAIN': 2, 'UNKNOWN': 3}


def fit_applicability_domain(np, X_scaled, mspc=None):
    """Fit auditable AD statistics on the base (pre-cluster) scaled features.

    kNN limits are empirical leave-one-out 95th/99th percentiles.  We do not
    invent a distance threshold when fewer than two reference observations
    exist; callers then receive explicit UNKNOWN evidence.
    """
    X = np.asarray(X_scaled, dtype=float)
    if X.ndim != 2 or X.shape[0] < 2 or X.shape[1] < 1 or not np.isfinite(X).all():
        return None
    n, d = X.shape
    center = np.mean(X, axis=0)
    design = np.column_stack([np.ones(n), X - center])
    gram_inverse = np.linalg.pinv(design.T @ design)
    p = int(design.shape[1])
    # Exact references are needed for a true nearest-neighbour distance.  They
    # remain in the local model artefact and are never returned by prediction.
    distances = []
    for i in range(n):
        others = np.delete(X, i, axis=0)
        distances.append(float(np.min(np.linalg.norm(others - X[i], axis=1))))
    return {
        'version': 1,
        'n_samples': int(n),
        'n_features': int(d),
        'leverage_center': center.tolist(),
        'leverage_gram_inverse': gram_inverse.tolist(),
        'leverage_threshold': float(3.0 * p / n),
        # Near-boundary is intentionally disclosed as an early-warning band;
        # only h > 3p/n is the formal Williams/QSAR out-of-domain criterion.
        'leverage_near_threshold': float(0.8 * 3.0 * p / n),
        'knn_reference_vectors': X.tolist(),
        'knn_distance_p95': float(np.percentile(distances, 95)),
        'knn_distance_p99': float(np.percentile(distances, 99)),
        'simca_available': bool(mspc),
    }


def _level_from_limits(value, near_limit, out_limit):
    if (not all(isinstance(v, (float, int)) and math.isfinite(v) for v in (value, near_limit, out_limit))
            or near_limit > out_limit):
        return 'UNKNOWN'
    if value > out_limit:
        return 'OUT_OF_DOMAIN'
    if value > near_limit:
        return 'NEAR_BOUNDARY'
    return 'IN_DOMAIN'


def score_applicability_domain(np, artifact, x_scaled, mspc=None, mspc_score=None):
    """Return three independently inspectable pieces of AD evidence.

    SIMCA is scored from the existing T²/SPE PCA model.  A SIMCA result is OUT
    only beyond its 99% control limit; 95–99% is NEAR.  Overall status uses the
    R56 two-vote rule. Missing expected evidence stays UNKNOWN; a factory-declared
    unavailable SIMCA model is not counted as an independent vote.
    """
    if not artifact:
        return {'level': 'UNKNOWN', 'formal_recommendation_allowed': False,
                'reason_codes': ['AD_ARTIFACT_UNAVAILABLE'], 'simca': {'level': 'UNKNOWN'},
                'leverage': {'level': 'UNKNOWN'}, 'knn': {'level': 'UNKNOWN'}}
    x = np.asarray(x_scaled, dtype=float).reshape(-1)
    if not np.isfinite(x).all():
        return {'level': 'UNKNOWN', 'formal_recommendation_allowed': False,
                'reason_codes': ['AD_INPUT_INVALID'], 'simca': {'level': 'UNKNOWN'},
                'leverage': {'level': 'UNKNOWN'}, 'knn': {'level': 'UNKNOWN'}}

    simca = {'level': 'UNKNOWN', 'available': False}
    if mspc is not None and mspc_score is not None:
        try:
            t2, spe, _, _ = mspc_score(np, mspc, x)
            t2_95 = float(mspc.get('t2_limit_95', float('inf')))
            t2_99 = float(mspc.get('t2_limit_99', float('inf')))
            spe_95 = float(mspc.get('spe_limit_95', float('inf')))
            spe_99 = float(mspc.get('spe_limit_99', float('inf')))
            if not all(math.isfinite(v) for v in (t2_95, t2_99, spe_95, spe_99)):
                raise ValueError('SIMCA control limits unavailable')
            if t2 > t2_99 or spe > spe_99:
                level = 'OUT_OF_DOMAIN'
            elif t2 > t2_95 or spe > spe_95:
                level = 'NEAR_BOUNDARY'
            else:
                level = 'IN_DOMAIN'
            simca = {'level': level, 'available': True, 't2': round(float(t2), 8),
                     'spe': round(float(spe), 8), 't2_limit_95': round(t2_95, 8),
                     't2_limit_99': round(t2_99, 8), 'spe_limit_95': round(spe_95, 8),
                     'spe_limit_99': round(spe_99, 8)}
        except Exception:
            pass

    leverage = {'level': 'UNKNOWN', 'available': False}
    try:
        center = np.asarray(artifact['leverage_center'], dtype=float)
        inv = np.asarray(artifact['leverage_gram_inverse'], dtype=float)
        if center.shape != x.shape:
            raise ValueError('feature dimension mismatch')
        z = np.concatenate(([1.0], x - center))
        h = float(z @ inv @ z)
        leverage = {'level': _level_from_limits(h, float(artifact['leverage_near_threshold']),
                                                 float(artifact['leverage_threshold'])),
                    'available': True, 'value': round(h, 8),
                    'near_threshold': round(float(artifact['leverage_near_threshold']), 8),
                    'threshold_3p_over_n': round(float(artifact['leverage_threshold']), 8)}
    except Exception:
        pass

    knn = {'level': 'UNKNOWN', 'available': False}
    try:
        refs = np.asarray(artifact['knn_reference_vectors'], dtype=float)
        if refs.ndim != 2 or refs.shape[0] < 2 or refs.shape[1] != x.shape[0]:
            raise ValueError('kNN reference unavailable')
        distance = float(np.min(np.linalg.norm(refs - x, axis=1)))
        knn = {'level': _level_from_limits(distance, float(artifact['knn_distance_p95']),
                                            float(artifact['knn_distance_p99'])),
               'available': True, 'nearest_distance': round(distance, 8),
               'distance_p95': round(float(artifact['knn_distance_p95']), 8),
               'distance_p99': round(float(artifact['knn_distance_p99']), 8)}
    except Exception:
        pass

    evidence = [simca, leverage, knn]
    names = ('SIMCA', 'LEVERAGE', 'KNN')
    unknown = [name for name, value in zip(names, evidence) if not value['available']]
    known = [value for value in evidence if value['available']]
    # A single sparse kNN outlier is not sufficient to reject a point that is
    # inside both the multivariate SIMCA and leverage domains.  This consensus
    # rule is important for small/regular industrial grids: kNN remains fully
    # visible evidence, while OUT_OF_DOMAIN requires two independent detectors.
    expected = {'LEVERAGE','KNN'}
    if artifact.get('simca_available', False):
        expected.add('SIMCA')
    unavailable = expected.intersection(unknown)
    if unavailable or len(known) < 2 or any(v.get('level') == 'UNKNOWN' for v in known):
        level = 'UNKNOWN'
    else:
        out_count = sum(value.get('level') == 'OUT_OF_DOMAIN' for value in known)
        near_count = sum(value.get('level') == 'NEAR_BOUNDARY' for value in known)
        if out_count >= 2:
            level = 'OUT_OF_DOMAIN'
        elif out_count + near_count >= 2:
            level = 'NEAR_BOUNDARY'
        else:
            level = 'IN_DOMAIN'
    reason_codes = (['AD_EVIDENCE_UNAVAILABLE_' + name for name in unknown] if unknown else [])
    if level == 'OUT_OF_DOMAIN':
        reason_codes.append('OUT_OF_DOMAIN')
    elif any(value.get('level') == 'OUT_OF_DOMAIN' for value in known):
        reason_codes.append('AD_SINGLE_DETECTOR_OUTLIER')
    return {'level': level, 'formal_recommendation_allowed': level == 'IN_DOMAIN' and not unavailable,
            'reason_codes': reason_codes, 'simca': simca, 'leverage': leverage, 'knn': knn}
