"""P6-5 灰箱混合建模：物理基线（v1 线性式）。

灰箱核心：物理基线给出"可解释的主干预测"，ML 只学**残差** y−baseline(X)。
预测 ŷ = baseline(x) + model(x)；OOD 越界时残差外推不可信，基线兜底主导。

v1 基线类型：
  - 'linear'：在指定特征子集上做 OLS 线性拟合（y = b0 + Σ bi·xi），
    系数训练时回归得到、随 model_meta 持久化（可审计）。特征由用户按"物理意义"勾选。
  - 'none'：无基线（baseline≡0，等价纯 ML 路径）。

所有函数无副作用、np 由调用方传入（复用 server.py 已导入的 numpy 实例）。
基线在**原始特征空间**（未标准化）拟合，系数物理可读；缺失值用训练期列中位数填充，
中位数随基线字典持久化，保证训练/预测口径一致。
"""


def fit_baseline(np, spec, feature_cols, X_raw, y):
    """拟合基线。spec={type, features:[...]}。
    返回可 JSON 序列化的 baseline 字典；type!='linear' / 无可用特征 / 失败 → None（无基线）。"""
    try:
        if not spec or spec.get('type') != 'linear':
            return None
        feats = [f for f in (spec.get('features') or []) if f in feature_cols]
        if not feats:
            return None
        idx = [feature_cols.index(f) for f in feats]
        X = np.asarray(X_raw, dtype=float)[:, idx].copy()
        yv = np.asarray(y, dtype=float)
        medians = []
        for j in range(X.shape[1]):
            col = X[:, j]
            valid = col[~np.isnan(col)]
            med = float(np.median(valid)) if valid.size else 0.0
            medians.append(med)
            X[np.isnan(X[:, j]), j] = med
        # OLS：[1 | X] · coef = y（最小二乘）
        A = np.hstack([np.ones((X.shape[0], 1)), X])
        coef, *_ = np.linalg.lstsq(A, yv, rcond=None)
        if not np.all(np.isfinite(coef)):
            return None
        return {
            'type': 'linear',
            'features': feats,
            'intercept': float(coef[0]),
            'coef': [float(c) for c in coef[1:]],
            'medians': medians,
        }
    except Exception as e:
        print(f'[P6-5 baseline] 拟合失败（跳过基线）: {e}')
        return None


def eval_baseline_batch(np, baseline, feature_cols, X_raw):
    """对原始特征矩阵批量求基线值 (n,)；无基线返回全 0。"""
    n = np.asarray(X_raw).shape[0]
    if not baseline or baseline.get('type') != 'linear':
        return np.zeros(n, dtype=float)
    feats = baseline.get('features', [])
    coef = baseline.get('coef', [])
    medians = baseline.get('medians', [])
    idx = [feature_cols.index(f) for f in feats if f in feature_cols]
    if not idx:
        return np.full(n, float(baseline.get('intercept', 0.0)), dtype=float)
    X = np.asarray(X_raw, dtype=float)[:, idx].copy()
    for j in range(X.shape[1]):
        med = medians[j] if j < len(medians) else 0.0
        X[np.isnan(X[:, j]), j] = med
    c = np.asarray(coef[:len(idx)], dtype=float)
    return float(baseline.get('intercept', 0.0)) + X @ c


def eval_baseline_row(baseline, feat_dict):
    """对单条特征字典 {feature: value} 求基线标量值；缺失/NaN 用训练期中位数。"""
    if not baseline or baseline.get('type') != 'linear':
        return 0.0
    val = float(baseline.get('intercept', 0.0))
    feats = baseline.get('features', [])
    coef = baseline.get('coef', [])
    medians = baseline.get('medians', [])
    for k in range(min(len(feats), len(coef))):
        v = feat_dict.get(feats[k])
        if v is None or (isinstance(v, float) and v != v):
            v = medians[k] if k < len(medians) else 0.0
        try:
            val += float(coef[k]) * float(v)
        except (TypeError, ValueError):
            pass
    return val
