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
) -> Dict[str, Any]:
    pc = validate_process_code(process_code)
    clean_features = [f for f in feature_names if f and f != target_name]
    if not clean_features or not target_name:
        return _stamp({"ok": False, "error": "缺少有效特征列或目标列"})

    total_rows = len(rows or [])
    parsed_rows: List[Tuple[List[float], float]] = []
    for row in rows or []:
        if not isinstance(row, dict):
            continue
        try:
            y = float(row[target_name])
            xs = [float(row[f]) for f in clean_features]
        except (KeyError, TypeError, ValueError):
            continue
        if not (math.isfinite(y) and all(math.isfinite(v) for v in xs)):
            continue
        parsed_rows.append((xs, y))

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

    # 标准化设计矩阵 Z
    z_rows = [[(parsed_rows[i][0][j] - x_means[j]) / x_stds[j] for j in range(p)] for i in range(n)]
    y_centered = [y - y_mean for y in y_vals]

    # (Z^T Z + alpha I) beta = Z^T y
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
    # 还原到原始量纲
    coefs = [beta_std[j] / x_stds[j] for j in range(p)]
    intercept = y_mean - sum(coefs[j] * x_means[j] for j in range(p))

    preds = [intercept + sum(coefs[j] * parsed_rows[i][0][j] for j in range(p)) for i in range(n)]
    ss_res = sum((y_vals[i] - preds[i]) ** 2 for i in range(n))
    ss_tot = sum((y_vals[i] - y_mean) ** 2 for i in range(n))
    r2 = 0.0 if ss_tot < 1e-12 else max(-1.0, min(1.0, 1.0 - ss_res / ss_tot))

    abs_sum = sum(abs(b) for b in beta_std) or 1.0
    shap_ranking = sorted(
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
        "method": "ridge_standardized_coef",
        "evaluation_scope": "in_sample",
        "content_hash": content_hash,
        "dataset_fingerprint": effective_fingerprint,
        "r2": round(r2, 4),
        "intercept": intercept,
        "coefs": coefs,
        "x_means": x_means,
        "x_stds": x_stds,
        "x_mins": x_mins,
        "x_maxs": x_maxs,
        "y_mean": y_mean,
        "y_std": y_std,
        "shap_ranking": shap_ranking,
        "samples": [
            {"x": parsed_rows[i][0], "y": parsed_rows[i][1]}
            for i in range(min(n, 200))
        ],
    })

    out_dir = resolve_exploratory_dir(pc, base_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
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
        "method": "ridge_standardized_coef",
        "evaluation_scope": "in_sample",
        "content_hash": content_hash,
        "dataset_fingerprint": effective_fingerprint,
        "r2": artifact["r2"],
        "shap_ranking": shap_ranking,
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
    contributions: List[Dict[str, Any]] = []
    pred = float(art["intercept"])
    for j, fname in enumerate(features):
        raw_val = inputs.get(fname, means[j]) if isinstance(inputs, dict) else means[j]
        try:
            x_val = float(raw_val)
        except (TypeError, ValueError):
            x_val = means[j]
        if not math.isfinite(x_val):
            x_val = means[j]
        used_x.append(x_val)
        pred += coefs[j] * x_val
        delta = coefs[j] * (x_val - means[j])
        contributions.append({
            "feature": fname,
            "value": round(x_val, 4),
            "baseline": round(means[j], 4),
            "effect": round(delta, 4),
        })

    reverse_hint: Optional[Dict[str, Any]] = None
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
        "method": art.get("method", "ridge_standardized_coef"),
        "evaluation_scope": art.get("evaluation_scope", "in_sample"),
        "predicted": round(pred, 4),
        "contributions": sorted(contributions, key=lambda c: abs(c["effect"]), reverse=True),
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
