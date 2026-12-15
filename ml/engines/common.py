# W2-2 拆分自 server.py（2026-07-02 逐字搬运，行为不变）。
# 共享层：ML 依赖导入、统一预测包装、PLS 组件选择、数值工具、特征行提取。
import math
import os
import sys
import time


def ensure_utf8_stdio():
    """R57：Windows 中文控制台默认 stdout/stderr 编码为 GBK(cp936)，训练日志里若含
    GBK 之外的字符（如上标 `²`、`°C`、特殊符号等）会触发 UnicodeEncodeError，该异常
    冒泡后把真实提示吞掉、只留一段 traceback（问题#9 曾在 server.py 顶部单独修过一次，
    但 engines.training / engines.common 会被 server.py 以外的入口直接导入——例如本仓库
    的 test/v66-r47-uq-determinism.py 直接 `import engines.training`，从不加载
    server.py——那些入口此前没有这层保护）。

    engines.common 是 training / predict / server 等入口共同的最早导入点，唯一入口
    放在这里、在模块加载时立即执行一次，覆盖所有直接或间接导入路径。errors='backslashreplace'
    只降级不可编码的单个字符，不吞整条日志、不改动日志文本本身。"""
    for _stream in ('stdout', 'stderr'):
        try:
            getattr(sys, _stream).reconfigure(encoding='utf-8', errors='backslashreplace')
        except Exception:
            pass


ensure_utf8_stdio()

# 模型目录：engines/ 上一级 = ml/（与拆分前 server.py 同目录语义一致；
# PyInstaller 冻结模式下 dirname(dirname(__file__)) 同样解析到解包根目录）。
#
# M5：在线回归不能污染已部署模型。测试启动 ML 服务前可设置 ML_MODEL_DIR
# 到一个新建的临时目录；未设置或只含空白时严格保持历史默认 ml/models。
# 该常量是训练、载入和服务初始化的唯一目录来源，禁止各引擎自行读取该环境变量，
# 否则同一进程可能发生“训练写临时目录、载入读生产目录”的静默错配。
_DEFAULT_ML_MODEL_DIR = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'models'
)
_configured_model_dir = os.environ.get('ML_MODEL_DIR', '').strip()
ML_MODEL_DIR = os.path.abspath(os.path.expanduser(_configured_model_dir or _DEFAULT_ML_MODEL_DIR))
os.makedirs(ML_MODEL_DIR, exist_ok=True)

# ─────────────────────────────────────────────
# 延迟导入：仅在使用训练功能时才导入重型依赖
# ─────────────────────────────────────────────
def _try_import_ml():
    """尝试导入 ML 依赖，返回 (ok: bool, modules: dict)"""
    try:
        import numpy as np
        import pandas as pd
        import joblib
        import xgboost as xgb
        import shap
        from sklearn.preprocessing import StandardScaler
        from sklearn.model_selection import train_test_split, KFold
        from sklearn.metrics import mean_absolute_error, r2_score
        from sklearn.ensemble import RandomForestRegressor, IsolationForest
        from sklearn.gaussian_process import GaussianProcessRegressor
        from sklearn.gaussian_process.kernels import RBF, ConstantKernel, WhiteKernel
        # G1：PLS 潜变量回归（化学计量学标准方法，sklearn 原生）
        from sklearn.cross_decomposition import PLSRegression
        try:
            from scipy import optimize as sp_optimize
        except ImportError:
            sp_optimize = None
        # G1：MSPC 控制限需 F 分布 / 正态分位数（scipy.stats，可选——缺失时降级近似）
        try:
            from scipy import stats as sp_stats
        except ImportError:
            sp_stats = None
        # LightGBM 可选：未安装时降级为 XGBoost
        try:
            import lightgbm as lgb
        except ImportError:
            lgb = None
        return True, {
            'np': np, 'pd': pd, 'joblib': joblib,
            'xgb': xgb, 'shap': shap,
            'lgb': lgb,
            'StandardScaler': StandardScaler,
            'train_test_split': train_test_split,
            'KFold': KFold,
            'RandomForestRegressor': RandomForestRegressor,
            'IsolationForest': IsolationForest,
            'GaussianProcessRegressor': GaussianProcessRegressor,
            'RBF': RBF, 'ConstantKernel': ConstantKernel, 'WhiteKernel': WhiteKernel,
            'PLSRegression': PLSRegression,
            'sp_optimize': sp_optimize,
            'sp_stats': sp_stats,
            'mae': mean_absolute_error,
            'r2': r2_score,
        }
    except ImportError as e:
        return False, {'error': str(e)}


# ─────────────────────────────────────────────
# 模型统一预测包装器（屏蔽 XGBoost / sklearn / LGB 接口差异）
# ─────────────────────────────────────────────
def _predict_model(model, X_scaled, model_type: str, xgb_module=None):
    """统一调用各类模型的 predict 接口。"""
    if model_type == 'xgboost' and xgb_module is not None:
        dmat = xgb_module.DMatrix(X_scaled)
        return model.predict(dmat)
    elif model_type == 'pls':
        # G1：PLSRegression.predict 返回 (n, 1) 二维数组，展平为 (n,) 与其它算法一致
        import numpy as _np
        return _np.asarray(model.predict(X_scaled)).ravel()
    elif model_type == 'gaussian_process':
        # P6-7：GaussianProcessRegressor.predict 默认返回均值（mean only），与其它 sklearn 模型一致
        # σ 区间在 predict_with_model 中单独调用 booster.predict(return_std=True) 获取
        return model.predict(X_scaled)
    else:
        # sklearn RandomForestRegressor 和 LightGBM 均支持 numpy array 直接预测
        return model.predict(X_scaled)
def _select_pls_components(np, PLSRegression, KFold, mae_fn, X_t, y_t, prepared=None):
    """G1：CV 自动选 PLS 成分数（候选 2~min(10, n/5, n_features)，KFold CV-MAE 最小者）。
    样本/特征过少时退化为 1~2 成分。"""
    n, d = X_t.shape
    hi = int(min(10, max(1, n // 5), d))
    if hi <= 1:
        return 1
    candidates = list(range(2, hi + 1)) or [1]
    n_folds = min(3, max(2, n // 10)) if n >= 4 else 0
    if n_folds < 2 or KFold is None:
        return min(2, hi)
    kf = KFold(n_splits=n_folds, shuffle=True, random_state=42)
    best_k, best_mae = candidates[0], float('inf')
    for k in candidates:
        maes = []
        splits=([(p.train_indices,p.valid_indices,p) for p in prepared] if prepared is not None else [(tr,vl,None) for tr,vl in kf.split(X_t)])
        for tr, vl, fold in splits:
            if len(tr) <= k:   # 成分数不能超过训练样本
                continue
            try:
                m = PLSRegression(n_components=k)
                m.fit(fold.train_x if fold else X_t[tr], fold.train_y if fold else y_t[tr])
                p = np.asarray(m.predict(fold.valid_x if fold else X_t[vl])).ravel()
                maes.append(float(mae_fn(fold.valid_y if fold else y_t[vl], p)))
            except Exception:
                pass
        if maes:
            mu = float(np.mean(maes))
            if mu < best_mae:
                best_mae, best_k = mu, k
    return best_k
def _num_finite(x):
    """仅接受有限实数（拒绝 bool/NaN/±inf），否则返回 None。"""
    if isinstance(x, bool):
        return None
    if isinstance(x, (int, float)) and math.isfinite(float(x)):
        return float(x)
    return None


# P0-D2：周期轨迹特征列名后缀（特征契约·预测侧）。
# ⚠ 必须与训练侧 src/repositories/task-repository.ts（archiveTask 合并 cycle_features）
#   及 src/services/task-context-builder.ts（buildCycleTrajectoryFeatures）的
#   {field_code}__cyc_* 后缀逐字一致，三方对齐，永不改名。
_CYC_TRAJ_SUFFIXES = ('__cyc_max', '__cyc_min', '__cyc_mean', '__cyc_rise_rate', '__cyc_integral')

# V6.1 M9：稳态窗统计特征后缀由特征契约镜像模块统一定义（winfeat.v1 · window.std）。
from engines.window_feature_schema import WINDOW_STD_SUFFIX as _WINDOW_STD_SUFFIX


def _compute_derivative_features(fc: str, metric: dict) -> dict:
    """P6-1 时序导数特征（特征契约·预测侧）。

    ⚠ 公式必须与训练侧 src/repositories/task-repository.ts 的
      computeProcessDerivativeFeatures 逐字一致（训练/预测同提交对齐，错位是静默精度灾难）：
        {fc}__rate  = (t0 - t1) / dt
        {fc}__accel = (t0 - 2*t1 + t2) / dt^2
        {fc}__dev   = setpoint - actual           （有设定值与实测值时）
    其中：
      t0 = current_value（缺失回退 actual_value）；t1/t2 = T-1/T-2 历史切片；
      dt = sample_interval_mins（缺失/非正回退 120 分钟，与 DB 列默认一致）。
    任一输入缺失/非有限则不产出对应列——由 schema 对齐时中位数填充（新旧模型混用守卫已覆盖）。
    """
    out = {}
    cur = _num_finite(metric.get('current_value'))
    av = _num_finite(metric.get('actual_value'))
    t0 = cur if cur is not None else av
    t1 = _num_finite(metric.get('t_minus_1'))
    t2 = _num_finite(metric.get('t_minus_2'))
    sp = _num_finite(metric.get('setpoint_value'))
    dt = _num_finite(metric.get('sample_interval_mins'))
    if dt is None or dt <= 0:
        dt = 120.0
    if t0 is not None and t1 is not None:
        out[fc + '__rate'] = (t0 - t1) / dt
        if t2 is not None:
            out[fc + '__accel'] = (t0 - 2.0 * t1 + t2) / (dt * dt)
    if sp is not None and av is not None:
        out[fc + '__dev'] = sp - av
    return out


def _spearman_rho(np, a, b):
    """Spearman 秩相关系数（纯 numpy 实现，无 scipy 依赖）。

    P6-2 专家校验闸用：以"数据隐含单调方向"对照专家配置的约束方向。
    秩相关对单调非线性关系稳健，其符号等价于未约束模型对该特征的边际 SHAP 方向，
    且不会被已生效的约束"自证一致"污染（在约束模型上算 SHAP 是同义反复，故不可用）。
    返回 (rho, n)；样本不足/退化方差为 0 时返回 (0.0, n)。a/b 需等长、无 NaN。
    """
    n = len(a)
    if n < 3:
        return (0.0, n)
    ra = np.argsort(np.argsort(a)).astype(float)
    rb = np.argsort(np.argsort(b)).astype(float)
    ra -= ra.mean()
    rb -= rb.mean()
    denom = float(np.sqrt((ra * ra).sum()) * np.sqrt((rb * rb).sum()))
    if denom < 1e-12:
        return (0.0, n)
    return (float((ra * rb).sum() / denom), n)


def _search_xgb_hyperparams(np, xgb, X_t, y_t, kf, mae_fn, base_params,
                             mono_constraints=None, n_trials=30, time_budget_s=60.0, seed=42,
                             sample_weight=None, num_boost_round=200, prepared=None):
    """P6-3 超参轻量搜索：random search + KFold CV-MAE 选优（仅 XGBoost）。

    复用调用方传入的 kf（KFold(shuffle=True, random_state=整数) 在重复 .split()
    时产生完全相同的折分），使搜索阶段与正式 CV 阶段评估口径一致、可比。

    R54：候选评估原来用 `num_boost_round=100 + early_stopping_rounds=15` 控速，
    而上线模型是 200 轮不早停——于是选出来的超参是“另一个估计器的最优”。
    现在轮数由调用方传入、与最终模型同值，且不早停。控速改由时间预算承担：
    每轮试验前检查累计耗时，超出则提前结束并返回当前最优（实际评估了几组由
    `n_evaluated` 如实上报）。**宁可少评几组，不能评错对象。**

    R51：`sample_weight` 必须与正式 CV 折及最终全量模型同口径。搜索期不带权、
    上线带权，等于把另一个估计器的最优超参套到实际估计器上。评分（mae_fn）
    仍不带权，与调用方的口径一致。

    返回 (best_overrides, best_mae, n_evaluated, elapsed_s)；
    best_overrides 为空 dict 表示未找到/未执行搜索（调用方应保持 base_params 不变）。
    """
    rng = np.random.RandomState(seed)
    grid = {
        'max_depth': [3, 4, 5, 6],
        'eta': [0.05, 0.1, 0.15, 0.2],
        'min_child_weight': [1, 2, 3, 4, 5, 6],
        'subsample': [0.7, 0.8, 0.9],
        'colsample_bytree': [0.7, 0.8, 0.9],
    }
    start = time.time()
    best_overrides = {}
    best_mae = None
    n_evaluated = 0
    for _ in range(n_trials):
        if time.time() - start > time_budget_s:
            break
        overrides = {
            'max_depth': int(rng.choice(grid['max_depth'])),
            'eta': float(rng.choice(grid['eta'])),
            'min_child_weight': int(rng.choice(grid['min_child_weight'])),
            'subsample': float(rng.choice(grid['subsample'])),
            'colsample_bytree': float(rng.choice(grid['colsample_bytree'])),
        }
        params = dict(base_params)
        params.update(overrides)
        if mono_constraints is not None:
            params['monotone_constraints'] = mono_constraints
        fold_maes = []
        splits=([(p.train_indices,p.valid_indices,p) for p in prepared] if prepared is not None else [(tr,vl,None) for tr,vl in kf.split(X_t)])
        for tr_idx, vl_idx, fold in splits:
            _dtr = xgb.DMatrix(fold.train_x if fold else X_t[tr_idx], label=fold.train_y if fold else y_t[tr_idx],
                               weight=None if sample_weight is None else sample_weight[tr_idx])
            _dvl = xgb.DMatrix(fold.valid_x if fold else X_t[vl_idx], label=fold.valid_y if fold else y_t[vl_idx])
            _b = xgb.train(params, _dtr, num_boost_round=num_boost_round, verbose_eval=False)
            fold_maes.append(float(mae_fn(fold.valid_y if fold else y_t[vl_idx], _b.predict(_dvl))))
        n_evaluated += 1
        trial_mae = float(np.mean(fold_maes))
        if best_mae is None or trial_mae < best_mae:
            best_mae = trial_mae
            best_overrides = overrides
    return best_overrides, best_mae, n_evaluated, time.time() - start


def _extract_feature_row(context: dict) -> dict:
    """从上下文包提取扁平特征行 {field_code: value}，供 预测/PSI/漂移 统一使用。

    设计要点（修复历史特征契约缺陷）：
      1. 原料指标兼容两种结构——raw_material 扁平字典（旧/Excel 路径）+
         layer2_raw_material 嵌套列表（真实任务上下文包结构）。
         此前仅读 raw_material，导致真实任务的原料特征永远取不到。
      2. 工艺参数取 layer3 各单元 metrics 的 actual_value（field_code 为键）。
      3. 附加 data_quality 标记计数 dq_flag_count，作为人工录入可信度特征，
         与训练侧（ml:trainFromArchived 注入的 dq_flag_count）严格对齐。
      4. V6.7 J49：窗统计的 `{field}__std` **四层都要读**。此前只在 layer3 读
         fluctuation_value，而窗统计落任务是按图谱节点类型分流的——原料走 layer2、
         中间产物走 layer4、产品走 layer5。真机实测（首客 FCC）47 个特征列里
         20 列取不到，其中 18 列正是这三层的 __std，另 2 列是 layer4 的均值
         （这一层运行时压根没读）⇒ 模型对每个生产任务恒判 KEY_FEATURES_MISSING 并拒答。
         layer4 的键是 result_code + current_value，layer5 是 field_code + actual_value/current_value。
    与训练样本的扁平 key 命名空间一致，保证训练/预测特征列可对齐。
    """
    # The desktop host builds task rows once from database facts. The empty
    # dictionary is meaningful; do not refill it with synthetic post-prediction flags.
    if 'feature_row' in context:
        raw = context.get('feature_row')
        if not isinstance(raw, dict): return {}
        return {k:float(v) for k,v in raw.items() if isinstance(k,str) and _num_finite(v) is not None}
    row = {}
    # 原料指标：扁平字典（旧/Excel 路径）
    rm_flat = context.get('raw_material', {})
    if isinstance(rm_flat, dict):
        for k, v in rm_flat.items():
            if isinstance(v, (int, float)) and not isinstance(v, bool):
                row[k] = v
    # 原料指标：嵌套列表（真实任务上下文包结构）
    for rm in (context.get('layer2_raw_material', []) or []):
        for metric in (rm.get('metrics', []) or []):
            fc = metric.get('field_code', '')
            val = metric.get('value')
            if fc and isinstance(val, (int, float)) and not isinstance(val, bool):
                row[fc] = val
            # J49：窗统计 std 与均值同源（脱敏侧一律剥离该键，故只有本机原始包里有）。
            _std = metric.get('fluctuation_value')
            if fc and isinstance(_std, (int, float)) and not isinstance(_std, bool):
                row[fc + _WINDOW_STD_SUFFIX] = _std
    # 工艺参数：layer3 各单元 metrics 的 actual_value
    for area in (context.get('layer3_process_dynamic', []) or []):
        for stage in area.get('stages', []):
            for unit in stage.get('units', []):
                for metric in unit.get('metrics', []):
                    fc = metric.get('field_code', '')
                    if not fc:
                        continue
                    av = metric.get('actual_value')
                    if isinstance(av, (int, float)) and not isinstance(av, bool):
                        row[fc] = av
                    # V6.1 M9（winfeat.v1 · window.std）：稳态窗落表把 std 写在
                    # fluctuation_value 列。训练侧（historian 配对/任务特征上下文）均产出
                    # {fc}__std 列，预测侧必须同源产出——此前不读该列，导致带 __std 特征
                    # 的模型在预测时静默中位数填充（TC61-NEG-032 点名的契约断点）。
                    flv = metric.get('fluctuation_value')
                    if isinstance(flv, (int, float)) and not isinstance(flv, bool):
                        row[fc + _WINDOW_STD_SUFFIX] = flv
                    # P6-1：时序导数特征（即便 actual_value 缺失，只要有 current_value/T-1
                    # 也能产出 rate/accel；公式见 _compute_derivative_features 契约说明）。
                    row.update(_compute_derivative_features(fc, metric))
    # J49：中间产物层（layer4，sample 节点落表）——键是 result_code，值是 current_value。
    for r in (context.get('layer4_intermediate', []) or []):
        fc = r.get('result_code', '')
        if not fc:
            continue
        val = r.get('current_value')
        if isinstance(val, (int, float)) and not isinstance(val, bool):
            row[fc] = val
        _std = r.get('fluctuation_value')
        if isinstance(_std, (int, float)) and not isinstance(_std, bool):
            row[fc + _WINDOW_STD_SUFFIX] = _std
    # J49：产品层（layer5，sink 节点落表）——实测值优先，回退当前值。
    for pq in (context.get('layer5_product_quality', []) or []):
        fc = pq.get('field_code', '')
        if not fc:
            continue
        val = pq.get('actual_value')
        if not (isinstance(val, (int, float)) and not isinstance(val, bool)):
            val = pq.get('current_value')
        if isinstance(val, (int, float)) and not isinstance(val, bool):
            row[fc] = val
        _std = pq.get('fluctuation_value')
        if isinstance(_std, (int, float)) and not isinstance(_std, bool):
            row[fc + _WINDOW_STD_SUFFIX] = _std
    # 数据质量标记计数（与训练侧 dq_flag_count 对齐）
    dq = context.get('data_quality', {})
    if isinstance(dq, dict):
        flags = dq.get('flags', [])
        row['dq_flag_count'] = len(flags) if isinstance(flags, list) else 0
    # P0-A3：工况相位特征（与训练侧 ml:trainFromArchived 注入的列名严格一致：
    # cycle_phase_hours / run_length_days）。缺失则不写该列，由 schema 对齐时中位数填充。
    cyc = context.get('cycle_context', {})
    if isinstance(cyc, dict):
        for _k in ('cycle_phase_hours', 'run_length_days'):
            _v = cyc.get(_k)
            if isinstance(_v, (int, float)) and not isinstance(_v, bool):
                row[_k] = _v
        # P0-D2：周期轨迹特征（{field_code}__cyc_max/__cyc_min/__cyc_mean/
        # __cyc_rise_rate/__cyc_integral，与训练侧 archiveTask 合并入 features 的列名
        # 严格一致）。按后缀匹配避免误拾取 cycle_type/node_id 等非数值上下文字段。
        for _k, _v in cyc.items():
            if isinstance(_v, (int, float)) and not isinstance(_v, bool) and _k.endswith(_CYC_TRAJ_SUFFIXES):
                row[_k] = _v
    return row


def _now_iso() -> str:
    from datetime import datetime, timezone
    return datetime.now(timezone.utc).isoformat()
