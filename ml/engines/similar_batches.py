"""C4s：严格离线的相似批次检索。

静态工艺/原料特征使用 SHAP 重要性加权 Mahalanobis 距离；动态曲线只比较
z-normalized 形状的 DTW。调用方必须显式提供批次特征和（可选）轨迹，模块不
访问网络、不持久化，也不会把缺失证据伪装成完整相似度。
"""
from engines.common import _try_import_ml
from engines.training_contract import valid_process


def _finite_number(value):
    if isinstance(value, bool):
        return None
    try:
        value = float(value)
        return value if value == value and abs(value) != float('inf') else None
    except (TypeError, ValueError, OverflowError):
        return None


def _normalise_shap(raw, fields):
    """Return non-negative normalized weights and an evidence note.

    SHAP values are signed contributions; distance weighting deliberately uses their
    absolute values. Missing/invalid SHAP is an explicit uniform fallback, not a
    claim of model attribution.
    """
    raw = raw if isinstance(raw, dict) else {}
    weights = {field: abs(_finite_number(raw.get(field)) or 0.0) for field in fields}
    total = sum(weights.values())
    if total <= 0:
        return ({field: 1.0 / len(fields) for field in fields},
                'SHAP_IMPORTANCE_UNAVAILABLE_UNIFORM_FALLBACK')
    return ({field: value / total for field, value in weights.items() if value > 0}, None)


def _z_norm(np, values):
    if not isinstance(values, (list, tuple)) or any(_finite_number(v) is None for v in values):
        return None
    arr = np.asarray(values, dtype=float)
    if arr.ndim != 1 or arr.size < 4 or not np.isfinite(arr).all():
        return None
    std = float(arr.std())
    if std < 1e-12:
        return None
    return (arr - float(arr.mean())) / std


def _dtw_shape_distance(np, left, right):
    """Classic O(n*m) DTW on normalized one-dimensional curves.

    Batch trajectories are normally short imported windows. Keeping this implementation
    dependency-free is preferable to adding an online/compiled DTW package.
    """
    left, right = _z_norm(np, left), _z_norm(np, right)
    if left is None or right is None:
        return None
    prev = np.full(right.size + 1, np.inf)
    prev[0] = 0.0
    for x in left:
        curr = np.full(right.size + 1, np.inf)
        for j, y in enumerate(right, start=1):
            curr[j] = abs(float(x - y)) + min(prev[j], curr[j - 1], prev[j - 1])
        prev = curr
    # Normalize path cost, so longer windows do not automatically look less similar.
    return float(prev[-1] / (left.size + right.size))


def _batch_key(value):
    if type(value) is int and 0 < value < 2**53:
        return str(value)
    if isinstance(value, str) and value and value == value.strip():
        return value
    return None


def find_similar_batches(payload):
    """Rank candidate batches without external state.

    Contract:
      process_code: str
      query: {process_code, batch_id, features: {field: number}, trajectory?: number[]}
      candidates: [{process_code, batch_id, features: {...}, trajectory?: number[]}]
      shap_importance: {field: signed-or-absolute importance} (optional)

    Output always carries evidence_status/reasons. A candidate with neither usable
    static nor trajectory evidence is omitted rather than assigned a synthetic score.
    """
    payload = payload if isinstance(payload, dict) else {}
    query = payload.get('query') if isinstance(payload.get('query'), dict) else {}
    pc = payload.get('process_code')
    query_id = _batch_key(query.get('batch_id'))
    if not valid_process(pc) or query.get('process_code') != pc or query_id is None:
        return {'ok': False, 'error': 'Batch identity or process missing', 'reason': 'BATCH_SCOPE_MISMATCH'}
    query_features = query.get('features') if isinstance(query.get('features'), dict) else {}
    supplied = payload.get('candidates')
    top_k = payload.get('top_k', 5)
    if not query_features or not isinstance(supplied, list) or type(top_k) is not int or not 1 <= top_k <= 100:
        return {'ok': False, 'error': 'Invalid comparison request'}
    # 先隔离再估计协方差与归一化尺度；同批不自匹配，重复批次不能重复加权或任意选一条。
    scoped = {}
    for row in supplied:
        if not isinstance(row, dict) or row.get('process_code') != pc:
            continue
        key = _batch_key(row.get('batch_id'))
        if key is None or key == query_id:
            continue
        scoped[key] = None if key in scoped else row
    candidates = [c for c in scoped.values() if c is not None]
    if not candidates:
        return {'ok': True, 'available': False, 'process_code': pc, 'matches': [],
                'reason': 'NO_COMPARABLE_BATCH_EVIDENCE', 'feature_count': 0}
    ok, modules = _try_import_ml()
    if not ok:
        return {'ok': False, 'error': 'ML dependencies unavailable (numpy required)'}
    np = modules['np']

    # A feature enters covariance only if query + at least three historical batches have it.
    fields = []
    for field, value in query_features.items():
        if _finite_number(value) is None:
            continue
        available = sum(1 for c in candidates
                        if isinstance(c, dict) and isinstance(c.get('features'), dict)
                        and _finite_number(c['features'].get(field)) is not None)
        if available >= 3:
            fields.append(str(field))
    shap_weights, shap_note = _normalise_shap(payload.get('shap_importance'), fields) if fields else ({}, None)

    # Reference covariance is historical-only. Regularization is documented in output.
    covariance_inverse = None
    reference_rows = []
    if fields:
        for candidate in candidates:
            features = candidate.get('features') if isinstance(candidate, dict) else None
            row = [_finite_number(features.get(field)) if isinstance(features, dict) else None for field in fields]
            if all(value is not None for value in row):
                reference_rows.append(row)
        if len(reference_rows) >= max(3, len(fields) + 1):
            matrix = np.asarray(reference_rows, dtype=float)
            cov = np.atleast_2d(np.cov(matrix, rowvar=False, ddof=1))
            scale = max(float(np.trace(cov)) / max(1, len(fields)), 1e-9)
            covariance_inverse = np.linalg.pinv(cov + np.eye(len(fields)) * scale * 1e-6)

    raw = []
    for index, candidate in enumerate(candidates):
        if not isinstance(candidate, dict):
            continue
        features = candidate.get('features') if isinstance(candidate.get('features'), dict) else {}
        usable = [field for field in fields if field in shap_weights
                  and _finite_number(features.get(field)) is not None]
        static_distance = None
        reasons = []
        if covariance_inverse is not None and len(usable) == len(fields):
            delta = np.asarray([_finite_number(query_features[field]) - _finite_number(features[field]) for field in fields])
            weights = np.sqrt(np.asarray([shap_weights[field] for field in fields]))
            static_distance = float(np.sqrt(max(0.0, (delta * weights) @ covariance_inverse @ (delta * weights))))
        elif fields:
            reasons.append('STATIC_FEATURE_EVIDENCE_INCOMPLETE')
        else:
            reasons.append('STATIC_FEATURE_EVIDENCE_INSUFFICIENT')
        if shap_note:
            reasons.append(shap_note)

        dtw_distance = _dtw_shape_distance(np, query.get('trajectory'), candidate.get('trajectory'))
        if dtw_distance is None:
            reasons.append('TRAJECTORY_SHAPE_UNAVAILABLE')
        if static_distance is None and dtw_distance is None:
            continue
        raw.append({'candidate': candidate, 'index': index, 'static_distance': static_distance,
                    'dtw_distance': dtw_distance, 'reasons': reasons})

    if not raw:
        return {'ok': True, 'available': False, 'process_code': pc, 'matches': [],
                'reason': 'NO_COMPARABLE_BATCH_EVIDENCE', 'feature_count': len(fields)}

    # Normalize each evidence channel by its median to combine heterogeneous units.
    static_values = [r['static_distance'] for r in raw if r['static_distance'] is not None]
    dtw_values = [r['dtw_distance'] for r in raw if r['dtw_distance'] is not None]
    static_scale = max(float(np.median(static_values)), 1e-9) if static_values else None
    dtw_scale = max(float(np.median(dtw_values)), 1e-9) if dtw_values else None
    matches = []
    for row in raw:
        parts = []
        if row['static_distance'] is not None:
            parts.append(row['static_distance'] / static_scale)
        if row['dtw_distance'] is not None:
            parts.append(row['dtw_distance'] / dtw_scale)
        combined = float(sum(parts) / len(parts))
        complete = row['static_distance'] is not None and row['dtw_distance'] is not None and not row['reasons']
        candidate = row['candidate']
        matches.append({
            'process_code': pc, 'batch_id': candidate['batch_id'],
            'similarity': round(1.0 / (1.0 + combined), 6),
            'static_mahalanobis_distance': None if row['static_distance'] is None else round(row['static_distance'], 6),
            'trajectory_dtw_distance': None if row['dtw_distance'] is None else round(row['dtw_distance'], 6),
            'evidence_status': 'COMPLETE' if complete else 'PARTIAL',
            'evidence_reasons': row['reasons'],
        })
    matches.sort(key=lambda item: item['similarity'], reverse=True)
    return {'ok': True, 'available': True, 'process_code': pc, 'matches': matches[:top_k],
            'feature_count': len(fields), 'covariance_reference_count': len(reference_rows),
            'method': {'static': 'SHAP_WEIGHTED_MAHALANOBIS', 'trajectory': 'Z_NORMALIZED_DTW'},
            'warnings': [shap_note] if shap_note else []}
