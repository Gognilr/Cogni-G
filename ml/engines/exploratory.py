"""
Batch 2（P1）：探索轨 ML 独立引擎（物理隔离目录 models_exploratory/<process_code>/）。

安全与隔离铁律：
1. 绝不读写生产目录 models/<process_code>/；
2. 进程内任何产物与响应均强制附带 track='exploratory'、qualification='EXPLORATORY_ONLY'、production_eligible=False；
3. 进程码严格白名单校验 + relative_to 防止路径穿越；
4. 零重型三方依赖（纯 Python 标准库实现 Ridge 线性回归、特征贡献排行、What-if 反推与相似批次检索）。
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

SAFE_PROCESS_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
DEFAULT_EXPLORATORY_ROOT = Path(__file__).resolve().parent.parent / "models_exploratory"
DEFAULT_PRODUCTION_ROOT = Path(__file__).resolve().parent.parent / "models"

# B3-1（OPT-15 远期）：非线性树模型评估门槛常量（严格跨批/时间留出验证）
MIN_NONLINEAR_SAMPLES = 24
MIN_HOLDOUT_SAMPLES = 6
MIN_TREE_VAL_R2 = 0.15
MIN_RMSE_IMPROVEMENT_RATIO = 0.08
MIN_R2_IMPROVEMENT = 0.05
SHAP_IDENTITY_TOL = 1e-4


def _production_root() -> Path:
    configured = os.environ.get("ML_MODEL_DIR", "").strip()
    if configured:
        return Path(os.path.expanduser(configured)).resolve()
    return DEFAULT_PRODUCTION_ROOT.resolve()


def _default_exploratory_root() -> Path:
    # 打包态（PyInstaller）与沙箱/测试隔离下，包内目录可能位于只读 Program Files；
    # 优先读 ML_EXPLORATORY_DIR，其次派生自 ML_MODEL_DIR 的同级兄弟目录 models_exploratory，
    # 既保证可写与沙箱隔离，又物理隔离于生产 models/ 目录之外。
    explicit = os.environ.get("ML_EXPLORATORY_DIR", "").strip()
    if explicit:
        return Path(os.path.expanduser(explicit)).resolve()
    prod_env = os.environ.get("ML_MODEL_DIR", "").strip()
    if prod_env:
        prod_path = Path(os.path.expanduser(prod_env)).resolve()
        return (prod_path.parent / "models_exploratory").resolve()
    return DEFAULT_EXPLORATORY_ROOT.resolve()


def _stamp(payload: Dict[str, Any]) -> Dict[str, Any]:
    out = dict(payload)
    out["track"] = "exploratory"
    out["qualification"] = "EXPLORATORY_ONLY"
    out["production_eligible"] = False
    return out


def validate_process_code(process_code: Optional[str]) -> str:
    pc = (process_code or "default").strip()
    if not SAFE_PROCESS_RE.match(pc):
        raise ValueError("EXPLORATORY_PROCESS_CODE_INVALID")
    return pc


def resolve_exploratory_dir(process_code: Optional[str], base_dir: Optional[Path] = None) -> Path:
    pc = validate_process_code(process_code)
    root = (Path(base_dir) if base_dir is not None else _default_exploratory_root()).resolve()
    prod_roots = {DEFAULT_PRODUCTION_ROOT.resolve(), _production_root()}
    # 物理隔离硬防线：探索根目录绝不能位于任何生产根目录内或与之重叠
    for prod_root in prod_roots:
        if root == prod_root or prod_root in root.parents or root in prod_root.parents:
            raise ValueError("EXPLORATORY_ROOT_OVERLAPS_PRODUCTION")
    target = (root / pc).resolve()
    target.relative_to(root)  # 若发生穿越则抛 ValueError
    return target


def _model_file(process_code: Optional[str], base_dir: Optional[Path] = None) -> Path:
    return resolve_exploratory_dir(process_code, base_dir) / "model.json"


def _tree_model_file(process_code: Optional[str], base_dir: Optional[Path] = None) -> Path:
    return resolve_exploratory_dir(process_code, base_dir) / "tree_model.joblib"


def _parse_strict_finite_float(val: Any) -> Optional[float]:
    if isinstance(val, bool) or val is None:
        return None
    if isinstance(val, str):
        return None
    try:
        num = float(val)
    except (TypeError, ValueError):
        return None
    return num if math.isfinite(num) else None


def _fit_ridge_params(
    parsed_rows: List[Tuple[List[float], float]],
    ridge_alpha: float = 0.1,
) -> Dict[str, Any]:
    n = len(parsed_rows)
    p = len(parsed_rows[0][0])
    x_cols = [[parsed_rows[i][0][j] for i in range(n)] for j in range(p)]
    y_vals = [parsed_rows[i][1] for i in range(n)]

    x_means: List[float] = []
    x_stds: List[float] = []
    x_mins: List[float] = []
    x_maxs: List[float] = []
    for j in range(p):
        m, s = _mean_std(x_cols[j])
        x_means.append(m)
        x_stds.append(s)
        x_mins.append(min(x_cols[j]))
        x_maxs.append(max(x_cols[j]))
    y_mean, y_std = _mean_std(y_vals)

    z_rows = [[(parsed_rows[i][0][j] - x_means[j]) / x_stds[j] for j in range(p)] for i in range(n)]
    y_centered = [y - y_mean for y in y_vals]

    alpha = max(1e-6, float(ridge_alpha))
    ztz = [[0.0] * p for _ in range(p)]
    zty = [0.0] * p
    for i in range(n):
        zi = z_rows[i]
        yi = y_centered[i]
        for j in range(p):
            zty[j] += zi[j] * yi
            for k in range(p):
                ztz[j][k] += zi[j] * zi[k]
    for j in range(p):
        ztz[j][j] += alpha

    beta_std = _solve_linear_system(ztz, zty)
    coefs = [beta_std[j] / x_stds[j] for j in range(p)]
    intercept = y_mean - sum(coefs[j] * x_means[j] for j in range(p))
    return {
        "beta_std": beta_std,
        "coefs": coefs,
        "intercept": intercept,
        "x_means": x_means,
        "x_stds": x_stds,
        "x_mins": x_mins,
        "x_maxs": x_maxs,
        "y_mean": y_mean,
        "y_std": y_std,
    }


def _eval_metrics(y_true: List[float], y_pred: List[float]) -> Tuple[float, float]:
    n = len(y_true)
    if n == 0:
        return 0.0, 0.0
    mse = sum((y_true[i] - y_pred[i]) ** 2 for i in range(n)) / n
    rmse = math.sqrt(mse)
    y_mean = sum(y_true) / n
    ss_tot = sum((y - y_mean) ** 2 for y in y_true)
    ss_res = sum((y_true[i] - y_pred[i]) ** 2 for i in range(n))
    r2 = 0.0 if ss_tot < 1e-12 else max(-1.0, min(1.0, 1.0 - ss_res / ss_tot))
    return rmse, r2


def _build_holdout_split(
    n: int,
    batch_ids: List[Optional[str]],
) -> Tuple[List[int], List[int], str]:
    """构建跨批留出（优先）或按时间顺序留出验证集，防止同批数据泄漏。"""
    valid_batches: List[str] = []
    seen = set()
    for b in batch_ids:
        sb = str(b).strip() if b is not None else ""
        if sb and sb not in seen:
            seen.add(sb)
            valid_batches.append(sb)

    # 优先按批次先后顺序切分（保留末尾若干完整批次作留出集）
    if len(valid_batches) >= 2 and all(b is not None and str(b).strip() != "" for b in batch_ids):
        min_val = max(MIN_HOLDOUT_SAMPLES, int(math.ceil(n * 0.2)))
        val_batches = set()
        val_idx: List[int] = []
        for b in reversed(valid_batches[1:]):
            val_batches.add(b)
            val_idx = [i for i in range(n) if str(batch_ids[i]).strip() in val_batches]
            if len(val_idx) >= min_val:
                break
        train_idx = [i for i in range(n) if i not in set(val_idx)]
        if len(val_idx) >= MIN_HOLDOUT_SAMPLES and len(train_idx) >= max(12, int(n * 0.5)):
            return train_idx, val_idx, "cross_batch_holdout"

    # 回退为按时间/录入顺序切分：前 75% 训练，后 25%（至少 6 条）留出
    val_size = max(MIN_HOLDOUT_SAMPLES, int(round(n * 0.25)))
    split_at = max(12, n - val_size)
    train_idx = list(range(0, split_at))
    val_idx = list(range(split_at, n))
    return train_idx, val_idx, "temporal_holdout"


def _evaluate_nonlinear_tree_candidate(
    parsed_rows: List[Tuple[List[float], float]],
    clean_features: List[str],
    batch_ids: List[Optional[str]],
    ridge_alpha: float,
) -> Dict[str, Any]:
    """
    评估非线性树模型在跨批/时间留出验证上是否显著优于岭回归基线；
    仅在显著胜出且 TreeSHAP 恒等式 (base_value + sum(shap) == pred) 闭合时启用。
    """
    n = len(parsed_rows)
    base_eval: Dict[str, Any] = {
        "nonlinear_evaluated": False,
        "selected_model": "ridge_linear",
        "split_strategy": None,
        "train_count": n,
        "val_count": 0,
        "min_samples_required": MIN_NONLINEAR_SAMPLES,
        "linear_val_r2": None,
        "linear_val_rmse": None,
        "tree_val_r2": None,
        "tree_val_rmse": None,
        "rmse_improvement_ratio": None,
        "r2_improvement": None,
        "fallback_reason": None,
        "shap_verified": False,
        "max_shap_identity_error": None,
    }
    if n < MIN_NONLINEAR_SAMPLES:
        base_eval["fallback_reason"] = "insufficient_samples"
        return {"selected": False, "evaluation": base_eval}

    train_idx, val_idx, split_strategy = _build_holdout_split(n, batch_ids)
    base_eval["split_strategy"] = split_strategy
    base_eval["train_count"] = len(train_idx)
    base_eval["val_count"] = len(val_idx)
    if len(val_idx) < MIN_HOLDOUT_SAMPLES or len(train_idx) < 12:
        base_eval["fallback_reason"] = "insufficient_holdout_samples"
        return {"selected": False, "evaluation": base_eval}

    # 1. 留出集线性基线（Ridge）
    train_rows = [parsed_rows[i] for i in train_idx]
    val_rows = [parsed_rows[i] for i in val_idx]
    ridge_tr = _fit_ridge_params(train_rows, ridge_alpha=ridge_alpha)
    ridge_val_preds = [
        ridge_tr["intercept"] + sum(ridge_tr["coefs"][j] * r[0][j] for j in range(len(clean_features)))
        for r in val_rows
    ]
    y_val = [r[1] for r in val_rows]
    linear_val_rmse, linear_val_r2 = _eval_metrics(y_val, ridge_val_preds)
    base_eval["linear_val_rmse"] = round(linear_val_rmse, 6)
    base_eval["linear_val_r2"] = round(linear_val_r2, 4)

    # 2. 延迟导入树模型与 TreeSHAP 运行时（无则诚实回退）
    try:
        import numpy as np  # type: ignore
        from sklearn.ensemble import GradientBoostingRegressor, RandomForestRegressor  # type: ignore
        import shap  # type: ignore
        import joblib  # type: ignore
    except Exception:
        base_eval["fallback_reason"] = "nonlinear_runtime_unavailable"
        return {"selected": False, "evaluation": base_eval}

    base_eval["nonlinear_evaluated"] = True
    X_train = np.array([r[0] for r in train_rows], dtype=float)
    y_train_np = np.array([r[1] for r in train_rows], dtype=float)
    X_val = np.array([r[0] for r in val_rows], dtype=float)

    candidates = [
        ("gradient_boosting", lambda: GradientBoostingRegressor(
            n_estimators=60, max_depth=3, learning_rate=0.08, min_samples_leaf=3, random_state=42
        )),
        ("random_forest", lambda: RandomForestRegressor(
            n_estimators=60, max_depth=5, min_samples_leaf=3, random_state=42
        )),
    ]

    best_name = None
    best_factory = None
    best_rmse = float("inf")
    best_r2 = -float("inf")
    for cname, factory in candidates:
        try:
            m = factory()
            m.fit(X_train, y_train_np)
            preds = [float(v) for v in m.predict(X_val)]
            rmse, r2 = _eval_metrics(y_val, preds)
            if rmse < best_rmse:
                best_rmse = rmse
                best_r2 = r2
                best_name = cname
                best_factory = factory
        except Exception:
            continue

    if best_factory is None or not math.isfinite(best_rmse):
        base_eval["fallback_reason"] = "tree_fit_failed"
        return {"selected": False, "evaluation": base_eval}

    rmse_impr = 0.0 if linear_val_rmse <= 1e-12 else (linear_val_rmse - best_rmse) / linear_val_rmse
    r2_impr = best_r2 - linear_val_r2
    base_eval["tree_val_rmse"] = round(best_rmse, 6)
    base_eval["tree_val_r2"] = round(best_r2, 4)
    base_eval["rmse_improvement_ratio"] = round(rmse_impr, 4)
    base_eval["r2_improvement"] = round(r2_impr, 4)

    significantly_better = (
        best_r2 >= MIN_TREE_VAL_R2
        and linear_val_rmse > 1e-12
        and rmse_impr >= MIN_RMSE_IMPROVEMENT_RATIO
        and r2_impr >= MIN_R2_IMPROVEMENT
    )
    if not significantly_better:
        base_eval["fallback_reason"] = "no_significant_gain_over_linear"
        return {"selected": False, "evaluation": base_eval}

    # 3. 在全量有效样本上拟合最终树模型并计算真实逐样本 TreeSHAP + 严格恒等式校验
    try:
        X_all = np.array([r[0] for r in parsed_rows], dtype=float)
        y_all_np = np.array([r[1] for r in parsed_rows], dtype=float)
        final_model = best_factory()
        final_model.fit(X_all, y_all_np)
        all_preds = [float(v) for v in final_model.predict(X_all)]

        explainer = shap.TreeExplainer(final_model)
        raw_expected = explainer.expected_value
        if isinstance(raw_expected, (list, tuple)):
            base_value = float(raw_expected[0])
        elif hasattr(raw_expected, "ndim") and getattr(raw_expected, "ndim", 0) > 0:
            base_value = float(np.asarray(raw_expected).reshape(-1)[0])
        else:
            base_value = float(raw_expected)

        shap_matrix = np.asarray(explainer.shap_values(X_all), dtype=float)
        if shap_matrix.ndim != 2 or shap_matrix.shape != X_all.shape:
            base_eval["fallback_reason"] = "shap_shape_mismatch"
            return {"selected": False, "evaluation": base_eval}

        max_err = 0.0
        for i in range(n):
            recon = base_value + float(np.sum(shap_matrix[i]))
            err = abs(recon - all_preds[i])
            tol = max(SHAP_IDENTITY_TOL, SHAP_IDENTITY_TOL * max(1.0, abs(all_preds[i])))
            if not math.isfinite(err) or err > tol:
                base_eval["fallback_reason"] = "shap_identity_check_failed"
                base_eval["max_shap_identity_error"] = round(err, 6) if math.isfinite(err) else None
                return {"selected": False, "evaluation": base_eval}
            if err > max_err:
                max_err = err

        # 计算全局 mean(|SHAP|) 重要度与方向（特征值与 SHAP 值协方差符号）
        p = len(clean_features)
        mean_abs = [float(np.mean(np.abs(shap_matrix[:, j]))) for j in range(p)]
        total_abs = sum(mean_abs) or 1.0
        x_means = [float(np.mean(X_all[:, j])) for j in range(p)]
        x_mins = [float(np.min(X_all[:, j])) for j in range(p)]
        x_maxs = [float(np.max(X_all[:, j])) for j in range(p)]

        shap_ranking = []
        for j in range(p):
            col_x = X_all[:, j]
            col_s = shap_matrix[:, j]
            cov = float(np.mean((col_x - np.mean(col_x)) * (col_s - np.mean(col_s))))
            shap_ranking.append({
                "feature": clean_features[j],
                "importance": round(mean_abs[j] / total_abs, 4),
                "direction": "positive" if cov >= 0 else "negative",
                "coef": round(mean_abs[j], 6),
                "mean": round(x_means[j], 4),
                "min": round(x_mins[j], 4),
                "max": round(x_maxs[j], 4),
            })
        shap_ranking.sort(key=lambda item: item["importance"], reverse=True)

        # 取最新一条样本（n - 1）作为默认展示的真实逐样本 SHAP 分解
        last_i = n - 1
        last_contribs = sorted(
            [
                {
                    "feature": clean_features[j],
                    "value": round(float(X_all[last_i, j]), 4),
                    "shap_value": round(float(shap_matrix[last_i, j]), 6),
                }
                for j in range(p)
            ],
            key=lambda c: abs(c["shap_value"]),
            reverse=True,
        )
        last_sum = base_value + sum(float(shap_matrix[last_i, j]) for j in range(p))
        sample_decomp = {
            "verified": True,
            "sample_index": last_i + 1,
            "base_value": round(base_value, 6),
            "predicted": round(all_preds[last_i], 6),
            "identity_error": round(abs(last_sum - all_preds[last_i]), 8),
            "contributions": last_contribs,
        }

        _, in_sample_r2 = _eval_metrics([r[1] for r in parsed_rows], all_preds)
        base_eval["selected_model"] = best_name
        base_eval["shap_verified"] = True
        base_eval["max_shap_identity_error"] = round(max_err, 8)
        base_eval["fallback_reason"] = None

        return {
            "selected": True,
            "model_kind": best_name,
            "model": final_model,
            "joblib": joblib,
            "base_value": base_value,
            "in_sample_r2": round(in_sample_r2, 4),
            "val_r2": round(best_r2, 4),
            "shap_ranking": shap_ranking,
            "sample_shap_decomposition": sample_decomp,
            "evaluation": base_eval,
        }
    except Exception:
        base_eval["fallback_reason"] = "shap_computation_failed"
        return {"selected": False, "evaluation": base_eval}


def _mean_std(vals: List[float]) -> Tuple[float, float]:
    n = len(vals)
    if n == 0:
        return 0.0, 1.0
    m = sum(vals) / n
    var = sum((x - m) ** 2 for x in vals) / n
    std = math.sqrt(var)
    return m, (std if std > 1e-12 else 1.0)


def _solve_linear_system(a: List[List[float]], b: List[float]) -> List[float]:
    """纯 Python 高斯消元（部分主元）求解 Ax = b。"""
    n = len(b)
    mat = [row[:] + [b[i]] for i, row in enumerate(a)]
    for col in range(n):
        pivot = max(range(col, n), key=lambda r: abs(mat[r][col]))
        if abs(mat[pivot][col]) < 1e-12:
            continue
        mat[col], mat[pivot] = mat[pivot], mat[col]
        div = mat[col][col]
        for j in range(col, n + 1):
            mat[col][j] /= div
        for r in range(n):
            if r == col:
                continue
            factor = mat[r][col]
            if abs(factor) < 1e-15:
                continue
            for j in range(col, n + 1):
                mat[r][j] -= factor * mat[col][j]
    return [mat[i][n] for i in range(n)]


def _canonical_num(val: float) -> str:
    if val == 0.0:
        return "0"
    return format(val, ".10g")


def compute_dataset_fingerprint(
    process_code: str,
    target_name: str,
    feature_names: List[str],
    parsed_rows: List[Tuple[List[float], float]],
) -> str:
    """计算探索轨训练集内容指纹（纳入工艺码、目标列、排序特征集与全部规范化样本值）。"""
    sorted_idx = sorted(range(len(feature_names)), key=lambda i: feature_names[i])
    sorted_features = [feature_names[i] for i in sorted_idx]
    canonical_rows = sorted(
        [_canonical_num(y)] + [_canonical_num(xs[i]) for i in sorted_idx]
        for xs, y in parsed_rows
    )
    payload = json.dumps(
        {
            "v": 1,
            "process_code": process_code,
            "target_name": target_name,
            "feature_names": sorted_features,
            "sample_count": len(parsed_rows),
            "rows": canonical_rows,
        },
        ensure_ascii=False,
        separators=(",", ":"),
        sort_keys=True,
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def train_exploratory(
    process_code: Optional[str],
    rows: List[Dict[str, Any]],
    feature_names: List[str],
    target_name: str,
    ridge_alpha: float = 0.1,
    base_dir: Optional[Path] = None,
    dataset_fingerprint: Optional[str] = None,
    batch_ids: Optional[List[Optional[str]]] = None,
) -> Dict[str, Any]:
    pc = validate_process_code(process_code)
    clean_features = [f for f in feature_names if f and f != target_name]
    if not clean_features or not target_name:
        return _stamp({"ok": False, "error": "缺少有效特征列或目标列"})

    total_rows = len(rows or [])
    parsed_rows: List[Tuple[List[float], float]] = []
    parsed_batch_ids: List[Optional[str]] = []
    for idx, row in enumerate(rows or []):
        if not isinstance(row, dict):
            continue
        y = _parse_strict_finite_float(row.get(target_name))
        if y is None:
            continue
        xs: List[float] = []
        ok_row = True
        for f in clean_features:
            v = _parse_strict_finite_float(row.get(f))
            if v is None:
                ok_row = False
                break
            xs.append(v)
        if not ok_row:
            continue
        parsed_rows.append((xs, y))
        bid: Optional[str] = None
        if isinstance(batch_ids, list) and idx < len(batch_ids) and batch_ids[idx] is not None:
            bid = str(batch_ids[idx]).strip() or None
        elif "_batch_id" in row and row["_batch_id"] is not None:
            bid = str(row["_batch_id"]).strip() or None
        parsed_batch_ids.append(bid)

    dropped_count = max(0, total_rows - len(parsed_rows))
    if len(parsed_rows) < 3:
        return _stamp({
            "ok": False,
            "error": f"有效样本不足（当前 {len(parsed_rows)} 条，已剔除 {dropped_count} 条，至少需要 3 条）",
            "total_rows": total_rows,
            "dropped_count": dropped_count,
            "sample_count": len(parsed_rows),
        })

    n = len(parsed_rows)
    p = len(clean_features)
    y_vals = [parsed_rows[i][1] for i in range(n)]

    ridge = _fit_ridge_params(parsed_rows, ridge_alpha=ridge_alpha)
    beta_std = ridge["beta_std"]
    coefs = ridge["coefs"]
    intercept = ridge["intercept"]
    x_means = ridge["x_means"]
    x_stds = ridge["x_stds"]
    x_mins = ridge["x_mins"]
    x_maxs = ridge["x_maxs"]
    y_mean = ridge["y_mean"]
    y_std = ridge["y_std"]

    preds = [intercept + sum(coefs[j] * parsed_rows[i][0][j] for j in range(p)) for i in range(n)]
    _, r2_linear = _eval_metrics(y_vals, preds)

    abs_sum = sum(abs(b) for b in beta_std) or 1.0
    linear_ranking = sorted(
        [
            {
                "feature": clean_features[j],
                "importance": round(abs(beta_std[j]) / abs_sum, 4),
                "direction": "positive" if beta_std[j] >= 0 else "negative",
                "coef": round(coefs[j], 6),
                "mean": round(x_means[j], 4),
                "min": round(x_mins[j], 4),
                "max": round(x_maxs[j], 4),
            }
            for j in range(p)
        ],
        key=lambda item: item["importance"],
        reverse=True,
    )

    # B3-1（OPT-15 远期）：跨批/时间留出评估非线性树模型与真实逐样本 TreeSHAP
    nl_result = _evaluate_nonlinear_tree_candidate(parsed_rows, clean_features, parsed_batch_ids, ridge_alpha)
    model_eval = nl_result["evaluation"]

    out_dir = resolve_exploratory_dir(pc, base_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    tmf = out_dir / "tree_model.joblib"

    use_tree = False
    if nl_result.get("selected") is True:
        try:
            nl_result["joblib"].dump(nl_result["model"], tmf)
            use_tree = True
        except Exception:
            model_eval["selected_model"] = "ridge_linear"
            model_eval["shap_verified"] = False
            model_eval["fallback_reason"] = "tree_artifact_save_failed"
            use_tree = False

    if not use_tree and tmf.is_file():
        try:
            tmf.unlink()
        except Exception:
            pass

    method = "tree_shap_verified" if use_tree else "ridge_standardized_coef"
    evaluation_scope = "temporal_or_batch_holdout" if use_tree else "in_sample"
    final_r2 = nl_result["val_r2"] if use_tree else round(r2_linear, 4)
    final_ranking = nl_result["shap_ranking"] if use_tree else linear_ranking
    sample_decomp = nl_result["sample_shap_decomposition"] if use_tree else None

    content_hash = compute_dataset_fingerprint(pc, target_name, clean_features, parsed_rows)
    effective_fingerprint = (
        str(dataset_fingerprint).strip()
        if dataset_fingerprint and str(dataset_fingerprint).strip()
        else content_hash
    )

    artifact = _stamp({
        "process_code": pc,
        "target_name": target_name,
        "feature_names": clean_features,
        "sample_count": n,
        "total_rows": total_rows,
        "dropped_count": dropped_count,
        "method": method,
        "evaluation_scope": evaluation_scope,
        "model_evaluation": model_eval,
        "shap_decomposition": sample_decomp,
        "tree_model_file": "tree_model.joblib" if use_tree else None,
        "content_hash": content_hash,
        "dataset_fingerprint": effective_fingerprint,
        "r2": final_r2,
        "in_sample_r2": nl_result["in_sample_r2"] if use_tree else round(r2_linear, 4),
        "intercept": intercept,
        "coefs": coefs,
        "x_means": x_means,
        "x_stds": x_stds,
        "x_mins": x_mins,
        "x_maxs": x_maxs,
        "y_mean": y_mean,
        "y_std": y_std,
        "shap_ranking": final_ranking,
        "samples": [
            {"x": parsed_rows[i][0], "y": parsed_rows[i][1]}
            for i in range(min(n, 200))
        ],
    })

    mf = out_dir / "model.json"
    mf.write_text(json.dumps(artifact, ensure_ascii=False, indent=2), encoding="utf-8")

    return _stamp({
        "ok": True,
        "process_code": pc,
        "target_name": target_name,
        "feature_names": clean_features,
        "model_path": str(mf),
        "sample_count": n,
        "total_rows": total_rows,
        "dropped_count": dropped_count,
        "method": method,
        "evaluation_scope": evaluation_scope,
        "model_evaluation": model_eval,
        "shap_decomposition": sample_decomp,
        "content_hash": content_hash,
        "dataset_fingerprint": effective_fingerprint,
        "r2": artifact["r2"],
        "shap_ranking": final_ranking,
    })


def _load_artifact(process_code: Optional[str], base_dir: Optional[Path] = None) -> Optional[Dict[str, Any]]:
    mf = _model_file(process_code, base_dir)
    if not mf.is_file():
        return None
    data = json.loads(mf.read_text(encoding="utf-8"))
    if data.get("qualification") != "EXPLORATORY_ONLY":
        raise ValueError("EXPLORATORY_QUALIFICATION_TAMPERED")
    return _stamp(data)


def exploratory_status(process_code: Optional[str], base_dir: Optional[Path] = None) -> Dict[str, Any]:
    pc = validate_process_code(process_code)
    mf = _model_file(pc, base_dir)
    art = _load_artifact(pc, base_dir)
    if art is None:
        return _stamp({
            "ok": True,
            "process_code": pc,
            "trained": False,
            "model_dir": str(mf.parent),
            "sample_count": 0,
            "r2": None,
            "shap_ranking": [],
        })
    return _stamp({
        "ok": True,
        "process_code": pc,
        "trained": True,
        "model_dir": str(mf.parent),
        "target_name": art.get("target_name"),
        "feature_names": art.get("feature_names", []),
        "sample_count": art.get("sample_count", 0),
        "total_rows": art.get("total_rows", art.get("sample_count", 0)),
        "dropped_count": art.get("dropped_count", 0),
        "method": art.get("method", "ridge_standardized_coef"),
        "evaluation_scope": art.get("evaluation_scope", "in_sample"),
        "model_evaluation": art.get("model_evaluation"),
        "shap_decomposition": art.get("shap_decomposition"),
        "content_hash": art.get("content_hash"),
        "dataset_fingerprint": art.get("dataset_fingerprint"),
        "r2": art.get("r2"),
        "shap_ranking": art.get("shap_ranking", []),
    })


def explain_shap(process_code: Optional[str], base_dir: Optional[Path] = None) -> Dict[str, Any]:
    art = _load_artifact(process_code, base_dir)
    if art is None:
        return _stamp({"ok": False, "error": "探索模型尚未训练", "shap_ranking": []})
    return _stamp({
        "ok": True,
        "process_code": art["process_code"],
        "target_name": art["target_name"],
        "feature_names": art.get("feature_names", []),
        "sample_count": art["sample_count"],
        "total_rows": art.get("total_rows", art["sample_count"]),
        "dropped_count": art.get("dropped_count", 0),
        "method": art.get("method", "ridge_standardized_coef"),
        "evaluation_scope": art.get("evaluation_scope", "in_sample"),
        "model_evaluation": art.get("model_evaluation"),
        "shap_decomposition": art.get("shap_decomposition"),
        "content_hash": art.get("content_hash"),
        "dataset_fingerprint": art.get("dataset_fingerprint"),
        "r2": art["r2"],
        "shap_ranking": art["shap_ranking"],
    })


def whatif_simulate(
    process_code: Optional[str],
    inputs: Dict[str, float],
    target_value: Optional[float] = None,
    base_dir: Optional[Path] = None,
) -> Dict[str, Any]:
    art = _load_artifact(process_code, base_dir)
    if art is None:
        return _stamp({"ok": False, "error": "探索模型尚未训练"})
    features = art["feature_names"]
    coefs = art["coefs"]
    means = art["x_means"]
    mins = art["x_mins"]
    maxs = art["x_maxs"]

    used_x: List[float] = []
    for j, fname in enumerate(features):
        raw_val = inputs.get(fname, means[j]) if isinstance(inputs, dict) else means[j]
        try:
            x_val = float(raw_val)
        except (TypeError, ValueError):
            x_val = means[j]
        if not math.isfinite(x_val):
            x_val = means[j]
        used_x.append(x_val)

    # 若当前探索轨启用了经留出验证通过的非线性树模型，使用 TreeSHAP 计算实时逐样本贡献并做恒等式闭合校验
    if art.get("method") == "tree_shap_verified" and art.get("tree_model_file"):
        tmf = _tree_model_file(art["process_code"], base_dir)
        if tmf.is_file():
            try:
                import numpy as np  # type: ignore
                import joblib  # type: ignore
                import shap  # type: ignore

                model = joblib.load(tmf)
                x_arr = np.array([used_x], dtype=float)
                pred = float(model.predict(x_arr)[0])
                explainer = shap.TreeExplainer(model)
                raw_exp = explainer.expected_value
                if isinstance(raw_exp, (list, tuple)):
                    base_val = float(raw_exp[0])
                elif hasattr(raw_exp, "ndim") and getattr(raw_exp, "ndim", 0) > 0:
                    base_val = float(np.asarray(raw_exp).reshape(-1)[0])
                else:
                    base_val = float(raw_exp)
                sv = np.asarray(explainer.shap_values(x_arr), dtype=float).reshape(-1)
                id_err = abs((base_val + float(np.sum(sv))) - pred)
                tol = max(SHAP_IDENTITY_TOL, SHAP_IDENTITY_TOL * max(1.0, abs(pred)))
                if len(sv) == len(features) and math.isfinite(id_err) and id_err <= tol:
                    contributions = [
                        {
                            "feature": features[j],
                            "value": round(used_x[j], 4),
                            "baseline": round(means[j], 4),
                            "effect": round(float(sv[j]), 6),
                        }
                        for j in range(len(features))
                    ]
                    shap_decomp = {
                        "verified": True,
                        "base_value": round(base_val, 6),
                        "predicted": round(pred, 6),
                        "identity_error": round(id_err, 8),
                        "contributions": sorted(
                            [
                                {
                                    "feature": features[j],
                                    "value": round(used_x[j], 4),
                                    "shap_value": round(float(sv[j]), 6),
                                }
                                for j in range(len(features))
                            ],
                            key=lambda c: abs(c["shap_value"]),
                            reverse=True,
                        ),
                    }
                    reverse_hint: Optional[Dict[str, Any]] = None
                    if target_value is not None and math.isfinite(float(target_value)) and features:
                        tv = float(target_value)
                        ranking = art.get("shap_ranking") or []
                        top_feat = ranking[0]["feature"] if ranking else features[0]
                        best_j = features.index(top_feat) if top_feat in features else 0
                        lo, hi = mins[best_j], maxs[best_j]
                        if hi > lo:
                            grid = [lo + (hi - lo) * k / 24.0 for k in range(25)]
                            batch_x = []
                            for cand in grid:
                                row_c = used_x[:]
                                row_c[best_j] = cand
                                batch_x.append(row_c)
                            grid_preds = [float(v) for v in model.predict(np.array(batch_x, dtype=float))]
                            best_idx = min(range(len(grid)), key=lambda idx: abs(grid_preds[idx] - tv))
                            reverse_hint = {
                                "feature": features[best_j],
                                "current": round(used_x[best_j], 4),
                                "suggested": round(grid[best_idx], 4),
                                "clamped_to_history": best_idx in (0, len(grid) - 1),
                                "target_value": round(tv, 4),
                            }
                    return _stamp({
                        "ok": True,
                        "process_code": art["process_code"],
                        "target_name": art["target_name"],
                        "method": "tree_shap_verified",
                        "evaluation_scope": art.get("evaluation_scope", "temporal_or_batch_holdout"),
                        "model_evaluation": art.get("model_evaluation"),
                        "predicted": round(pred, 4),
                        "contributions": sorted(contributions, key=lambda c: abs(c["effect"]), reverse=True),
                        "shap_decomposition": shap_decomp,
                        "reverse_hint": reverse_hint,
                    })
            except Exception:
                # 树推理或 TreeSHAP 恒等校验异常时诚实回退线性公式，不返回伪造分解
                pass

    contributions = []
    pred = float(art["intercept"])
    for j, fname in enumerate(features):
        x_val = used_x[j]
        pred += coefs[j] * x_val
        delta = coefs[j] * (x_val - means[j])
        contributions.append({
            "feature": fname,
            "value": round(x_val, 4),
            "baseline": round(means[j], 4),
            "effect": round(delta, 4),
        })

    reverse_hint = None
    if target_value is not None and math.isfinite(float(target_value)) and features:
        gap = float(target_value) - pred
        # 按 |coef| 最大且可调的特征给出单变量反推建议（裁剪至历史范围）
        best_j = max(range(len(features)), key=lambda j: abs(coefs[j]))
        if abs(coefs[best_j]) > 1e-12:
            raw_suggest = used_x[best_j] + gap / coefs[best_j]
            clamped = max(mins[best_j], min(maxs[best_j], raw_suggest))
            reverse_hint = {
                "feature": features[best_j],
                "current": round(used_x[best_j], 4),
                "suggested": round(clamped, 4),
                "clamped_to_history": clamped != raw_suggest,
                "target_value": round(float(target_value), 4),
            }

    return _stamp({
        "ok": True,
        "process_code": art["process_code"],
        "target_name": art["target_name"],
        "method": "ridge_standardized_coef",
        "evaluation_scope": "in_sample",
        "model_evaluation": art.get("model_evaluation"),
        "predicted": round(pred, 4),
        "contributions": sorted(contributions, key=lambda c: abs(c["effect"]), reverse=True),
        "shap_decomposition": None,
        "reverse_hint": reverse_hint,
    })


def find_similar_batches(
    process_code: Optional[str],
    inputs: Dict[str, float],
    top_k: int = 5,
    base_dir: Optional[Path] = None,
) -> Dict[str, Any]:
    art = _load_artifact(process_code, base_dir)
    if art is None:
        return _stamp({"ok": False, "error": "探索模型尚未训练", "matches": []})
    features = art["feature_names"]
    means = art["x_means"]
    stds = art["x_stds"]
    samples = art.get("samples", [])
    q = [float(inputs.get(f, means[j])) if isinstance(inputs, dict) and f in inputs else means[j] for j, f in enumerate(features)]

    scored: List[Tuple[float, Dict[str, Any]]] = []
    for idx, s in enumerate(samples):
        sx = s["x"]
        dist_sq = sum(((q[j] - sx[j]) / stds[j]) ** 2 for j in range(len(features)))
        dist = math.sqrt(dist_sq)
        sim = round(1.0 / (1.0 + dist), 4)
        scored.append((dist, {
            "rank": 0,
            "sample_index": idx + 1,
            "distance": round(dist, 4),
            "similarity": sim,
            "outcome": round(float(s["y"]), 4),
            "inputs": {features[j]: round(float(sx[j]), 4) for j in range(len(features))},
        }))

    scored.sort(key=lambda item: item[0])
    limit = max(1, min(int(top_k or 5), 20))
    matches = []
    for rank, (_, item) in enumerate(scored[:limit], start=1):
        item["rank"] = rank
        matches.append(item)
    return _stamp({
        "ok": True,
        "process_code": art["process_code"],
        "target_name": art["target_name"],
        "method": art.get("method", "ridge_standardized_coef"),
        "evaluation_scope": art.get("evaluation_scope", "in_sample"),
        "matches": matches,
    })
