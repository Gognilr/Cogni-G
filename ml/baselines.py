"""P6-5/H2 灰箱混合建模：物理基线（v1 线性式）。

灰箱核心：物理基线给出"可解释的主干预测"，ML 只学**残差** y−baseline(X)。
预测 ŷ = baseline(x) + model(x)；OOD 越界时残差外推不可信，基线兜底主导。

v1 基线类型：
  - 'linear'：在指定特征子集上做 OLS 线性拟合（y = b0 + Σ bi·xi），
    系数训练时回归得到、随 model_meta 持久化（可审计）。特征由用户按"物理意义"勾选。
  - 'none'：无基线（baseline≡0，等价纯 ML 路径）。

所有函数无副作用、np 由调用方传入（复用 server.py 已导入的 numpy 实例）。
基线在**原始特征空间**（未标准化）拟合，系数物理可读；缺失值用训练期列中位数填充，
中位数随基线字典持久化，保证训练/预测口径一致。任何基线异常都抛出明确错误，
不得退回 0；OOD 且有基线时由基线主导，OOD 无基线时阻断。
"""

import math


def validate_baseline_spec(spec, feature_cols, target=None):
    """校验 H2 基线声明；未知字段/空字段不允许在训练时静默跳过。"""
    if not isinstance(spec, dict) or spec.get('type') != 'linear':
        raise ValueError(f'{target or "baseline"} 的 type 必须是 linear')
    features = spec.get('features')
    if not isinstance(features, list) or not features:
        raise ValueError(f'{target or "baseline"} 必须声明非空 features')
    if any(not isinstance(f, str) or not f.strip() for f in features):
        raise ValueError(f'{target or "baseline"} 的 features 必须是非空字符串')
    if len(set(features)) != len(features):
        raise ValueError(f'{target or "baseline"} 的 features 不得重复')
    unknown = [f for f in features if f not in feature_cols]
    if unknown:
        raise ValueError(f'{target or "baseline"} 引用了未声明特征: {unknown}')
    return [f.strip() for f in features]


def fit_baseline(np, spec, feature_cols, X_raw, y, target=None):
    """拟合基线。spec={type, features:[...]}。
    返回可 JSON 序列化的 baseline 字典；配置错误或非有限训练值直接抛错。"""
    try:
        feats = validate_baseline_spec(spec, feature_cols, target)
        idx = [feature_cols.index(f) for f in feats]
        X = np.asarray(X_raw, dtype=float)[:, idx].copy()
        yv = np.asarray(y, dtype=float)
        if not np.isfinite(yv).all():
            raise ValueError('基线目标含 NaN/Infinity，不能拟合')
        if np.isinf(X).any():
            raise ValueError('基线输入含 Infinity，不能用中位数伪装')
        medians = []
        for j in range(X.shape[1]):
            col = X[:, j]
            valid = col[~np.isnan(col)]
            if not valid.size:
                raise ValueError(f'基线特征 {feats[j]} 没有可用观测')
            med = float(np.median(valid))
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
        raise ValueError(f'[H2 baseline] 拟合失败: {e}') from e


def eval_baseline_batch(np, baseline, feature_cols, X_raw):
    """对原始特征矩阵批量求基线值 (n)；缺基线不再返回全 0。"""
    n = np.asarray(X_raw).shape[0]
    if not baseline:
        return None
    feats = validate_baseline_spec(baseline, feature_cols)
    coef = baseline.get('coef', [])
    medians = baseline.get('medians', [])
    if len(coef) != len(feats) or len(medians) != len(feats):
        raise ValueError('基线系数/中位数长度与 features 不一致')
    idx = [feature_cols.index(f) for f in feats]
    X = np.asarray(X_raw, dtype=float)[:, idx].copy()
    if np.isinf(X).any():
        raise ValueError('基线输入含 Infinity，拒绝求值')
    for j in range(X.shape[1]):
        med = medians[j]
        if not math.isfinite(float(med)):
            raise ValueError('基线中位数不是有限数值')
        X[np.isnan(X[:, j]), j] = med
    c = np.asarray(coef[:len(idx)], dtype=float)
    intercept = float(baseline.get('intercept'))
    if not math.isfinite(intercept) or not np.isfinite(c).all():
        raise ValueError('基线系数不是有限数值')
    values = intercept + X @ c
    if not np.isfinite(values).all():
        raise ValueError('基线输出不是有限数值')
    return values


def eval_baseline_row(baseline, feat_dict):
    """对单条特征字典求基线；缺基线返回 None，异常直接抛错。"""
    if not baseline:
        return None
    feats = validate_baseline_spec(baseline, list(feat_dict.keys()))
    val = float(baseline.get('intercept'))
    coef = baseline.get('coef', [])
    medians = baseline.get('medians', [])
    if len(coef) != len(feats) or len(medians) != len(feats):
        raise ValueError('基线系数/中位数长度与 features 不一致')
    if not math.isfinite(val):
        raise ValueError('基线截距不是有限数值')
    for k in range(len(feats)):
        v = feat_dict.get(feats[k])
        if v is None or (isinstance(v, float) and v != v):
            v = medians[k]
        if not math.isfinite(float(v)) or not math.isfinite(float(coef[k])):
            raise ValueError(f'基线字段 {feats[k]} 不是有限数值')
        val += float(coef[k]) * float(v)
    if not math.isfinite(val):
        raise ValueError('基线输出不是有限数值')
    return val


def compose_prediction(baseline_value, residual_value, ood_status,
                       baseline_available, model_version=None,
                       feature_schema_hash=None):
    """H2 的唯一组合语义：正常时 baseline+residual，OOD 时基线主导或阻断。"""
    if residual_value is None or not math.isfinite(float(residual_value)):
        return {
            'status': 'BLOCKED', 'failure_code': 'RESIDUAL_NONFINITE',
            'value': None, 'baseline_value': None, 'residual_value': None,
            'residual_applied': False,
        }
    if baseline_available:
        if baseline_value is None or not math.isfinite(float(baseline_value)):
            return {
                'status': 'BLOCKED', 'failure_code': 'BASELINE_NONFINITE',
                'value': None, 'baseline_value': None,
                'residual_value': float(residual_value), 'residual_applied': False,
            }
        base = float(baseline_value)
        resid = float(residual_value)
        if ood_status == 'out_of_dist':
            return {
                'status': 'BASELINE_ONLY', 'failure_code': None,
                'value': base, 'baseline_value': base,
                'residual_value': resid, 'residual_applied': False,
            }
        if ood_status == 'unknown':
            return {
                'status': 'BLOCKED', 'failure_code': 'OOD_REJECTED',
                'value': None, 'baseline_value': base,
                'residual_value': resid, 'residual_applied': False,
            }
        value = base + resid
        if not math.isfinite(value):
            return {
                'status': 'BLOCKED', 'failure_code': 'COMPOSITION_NONFINITE',
                'value': None, 'baseline_value': base,
                'residual_value': resid, 'residual_applied': False,
            }
        return {
            'status': 'HYBRID', 'failure_code': None,
            'value': value, 'baseline_value': base,
            'residual_value': resid, 'residual_applied': True,
        }
    if ood_status in ('out_of_dist', 'unknown'):
        return {
            'status': 'BLOCKED', 'failure_code': 'BASELINE_UNAVAILABLE',
            'value': None, 'baseline_value': None,
            'residual_value': float(residual_value), 'residual_applied': False,
        }
    return {
        'status': 'ML_ONLY', 'failure_code': None,
        'value': float(residual_value), 'baseline_value': None,
        'residual_value': float(residual_value), 'residual_applied': True,
    }
