"""
化工智能决策系统 - Python ML 服务
提供预测、相似任务检索、异常检测、模型训练功能
启动: python server.py
默认端口: 7765
"""
import json
import math
import os
import sys
import time
import threading
import traceback
from http.server import HTTPServer, ThreadingHTTPServer, BaseHTTPRequestHandler

# 问题#9：Windows 中文控制台默认 stdout 编码为 GBK(cp936)，训练日志里若含 GBK 之外的字符
# （如上标 ²/°C/特征名等）会触发 UnicodeEncodeError（"'gbk' codec can't encode character"），
# 该异常会冒泡成"训练失败"——尽管训练其实已成功。这里把 stdout/stderr 强制为 UTF-8 并对
# 不可编码字符降级处理，杜绝日志打印掀翻训练流程。
for _stream in ('stdout', 'stderr'):
    try:
        getattr(sys, _stream).reconfigure(encoding='utf-8', errors='backslashreplace')
    except Exception:
        pass

# 默认 17765：避开 Windows 动态/Hyper-V 保留端口段（6944–8380 等会令 bind 报 WinError 10013）。
# 主进程（bootstrap.ts）会通过 ML_PORT 环境变量注入同一端口，此默认值仅用于手动直跑。
ML_PORT = int(os.environ.get('ML_PORT', '17765'))
ML_MODEL_DIR = os.path.join(os.path.dirname(__file__), 'models')
os.makedirs(ML_MODEL_DIR, exist_ok=True)

# P6-5 灰箱混合建模：物理基线（同目录模块，无重型依赖）
import baselines as _baselines

# G6：CoolProp 可选依赖（缺失时降级为主进程关联式）
try:
    import CoolProp.CoolProp as _CP
    COOLPROP_AVAILABLE = True
except ImportError:
    _CP = None
    COOLPROP_AVAILABLE = False

# 本地鉴权 token（由主进程启动时通过环境变量注入，空字符串表示开发模式不鉴权）
ML_AUTH_TOKEN = os.environ.get('ML_AUTH_TOKEN', '')

# 父进程（Electron 主进程）PID，由 bootstrap.ts 注入。用于父进程被强杀后自毁退出，
# 避免残留 Python 进程占用端口/显存（修复僵尸进程隐患）。
ML_PARENT_PID = int(os.environ.get('ML_PARENT_PID', '0') or '0')


def _is_pid_alive(pid: int) -> bool:
    """跨平台检测指定 PID 是否仍存活。"""
    if pid <= 0:
        return True  # 未提供父 PID（开发模式直接运行），视为存活，不自毁
    try:
        if os.name == 'nt':
            import ctypes
            PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
            STILL_ACTIVE = 259
            handle = ctypes.windll.kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
            if not handle:
                return False
            code = ctypes.c_ulong()
            ctypes.windll.kernel32.GetExitCodeProcess(handle, ctypes.byref(code))
            ctypes.windll.kernel32.CloseHandle(handle)
            return code.value == STILL_ACTIVE
        else:
            os.kill(pid, 0)  # 进程不存在则抛 OSError
            return True
    except Exception:
        return False


def _start_parent_watchdog():
    """父进程存活看门狗：每 10 秒检测一次 Electron 主进程，
    若其已退出（含被任务管理器强杀），则 ML 服务自毁退出。"""
    if ML_PARENT_PID <= 0:
        return  # 未注入父 PID，跳过（开发模式手动启动时不自毁）

    def _watch():
        while True:
            time.sleep(10)
            if not _is_pid_alive(ML_PARENT_PID):
                print(f'[ML Service] 父进程 {ML_PARENT_PID} 已退出，ML 服务自毁退出', flush=True)
                os._exit(0)

    threading.Thread(target=_watch, daemon=True).start()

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


# ─────────────────────────────────────────────
# G1 MSPC（多变量统计过程控制）：PCA T²/SPE 控制限 + 贡献图
# 比 IsolationForest 更可解释的线性多变量异常诊断（SIMCA 工业标准）。
# 在标准化后的特征矩阵上做 PCA，保留 var_keep 方差；
#   T² 控制限用 F 分布，SPE（Q 统计量）控制限用 Jackson-Mudholkar 公式。
# ─────────────────────────────────────────────
def _mspc_fit(np, X_scaled, var_keep=0.90, sp_stats=None):
    """对标准化特征矩阵拟合 MSPC 模型，返回可 JSON 序列化的字典（失败返回 None）。"""
    try:
        X = np.asarray(X_scaled, dtype=float)
        n, d = X.shape
        if n < 8 or d < 2:
            return None  # 样本/变量过少，控制限不稳，不启用
        C = np.cov(X, rowvar=False)                 # d×d 协方差（X 已标准化，均值≈0）
        eigvals, eigvecs = np.linalg.eigh(C)        # 升序
        order = np.argsort(eigvals)[::-1]
        eigvals = np.clip(eigvals[order], 0.0, None)
        eigvecs = eigvecs[:, order]
        total = float(eigvals.sum())
        if total <= 1e-12:
            return None
        cum = np.cumsum(eigvals) / total
        k = int(np.searchsorted(cum, var_keep) + 1)
        k = max(1, min(k, d - 1))                   # 至少留 1 个残差维给 SPE
        P = eigvecs[:, :k]                          # d×k 载荷
        lam = eigvals[:k]                          # 保留特征值
        lam_res = eigvals[k:]                      # 残差特征值（SPE 限用）

        def t2_lim(alpha):
            if sp_stats is None or n <= k:
                return float('inf')                 # 无 scipy → 不设 T² 限（exceeded 恒 False）
            f_val = float(sp_stats.f.ppf(alpha, k, n - k))
            return float(k * (n - 1) * (n + 1) / (n * (n - k)) * f_val)

        def spe_lim(alpha):
            th1 = float(lam_res.sum()); th2 = float((lam_res ** 2).sum()); th3 = float((lam_res ** 3).sum())
            if th1 <= 1e-12 or th2 <= 1e-12:
                return float('inf')                 # 无残差维 → 不设 SPE 限
            h0 = 1.0 - (2.0 * th1 * th3) / (3.0 * th2 ** 2)
            if abs(h0) < 1e-6:
                h0 = 1e-6 if h0 >= 0 else -1e-6
            za = float(sp_stats.norm.ppf(alpha)) if sp_stats is not None else (1.645 if alpha < 0.96 else 2.326)
            term = (za * math.sqrt(2.0 * th2 * h0 * h0)) / th1 + 1.0 + (th2 * h0 * (h0 - 1.0)) / (th1 ** 2)
            if term <= 0:
                return float('inf')
            return float(th1 * (term ** (1.0 / h0)))

        return {
            'components': P.tolist(), 'eigenvalues': lam.tolist(),
            'residual_eigenvalues': lam_res.tolist(),
            'n_components': int(k), 'n_samples': int(n), 'n_features': int(d),
            'var_explained': round(float(cum[k - 1]), 4),
            't2_limit_95': t2_lim(0.95), 't2_limit_99': t2_lim(0.99),
            'spe_limit_95': spe_lim(0.95), 'spe_limit_99': spe_lim(0.99),
        }
    except Exception as e:
        print(f'[ML MSPC] 拟合失败（跳过）: {e}')
        return None


def _mass_distance(np, query, series):
    """G8：MASS（Mueen's Algorithm for Similarity Search）。
    返回 query 与 series 中每个等长滑窗的 **z-规格化欧氏距离** 数组（长度 n-m+1）。
    用 FFT 求滑动点积，O(n log n)；query z-规格化后 mean=0/std=1，距离公式简化为
        d[i]² = 2m(1 − QT[i] / (m·σ_T[i]))。
    """
    q = np.asarray(query, dtype=float)
    t = np.asarray(series, dtype=float)
    m = q.shape[0]; n = t.shape[0]
    if m < 2 or n < m:
        return np.array([], dtype=float)
    q_mean = float(q.mean()); q_std = float(q.std())
    if q_std < 1e-8:
        q_std = 1e-8
    qn = (q - q_mean) / q_std                       # z-规格化 query
    # 滑窗均值/标准差（前缀和，O(n)）
    cs = np.concatenate([[0.0], np.cumsum(t)])
    cs2 = np.concatenate([[0.0], np.cumsum(t * t)])
    sum_t = cs[m:] - cs[:n - m + 1]
    sum_t2 = cs2[m:] - cs2[:n - m + 1]
    mean_t = sum_t / m
    var_t = sum_t2 / m - mean_t * mean_t
    std_t = np.sqrt(np.maximum(var_t, 1e-12))
    # 滑动点积 QT[i] = Σ_j qn[j]·t[i+j]，FFT 互相关（卷积 t 与反转 qn）
    fft_len = 1
    while fft_len < n + m:
        fft_len <<= 1
    conv = np.fft.irfft(np.fft.rfft(t, fft_len) * np.fft.rfft(qn[::-1], fft_len), fft_len)
    QT = conv[m - 1: m - 1 + (n - m + 1)]
    dist2 = 2.0 * m * (1.0 - QT / (m * std_t))
    return np.sqrt(np.maximum(dist2, 0.0))


def _lhs_unit(np, n_samples, n_dims, rng):
    """拉丁超立方在单位超立方 [0,1]^d 抽样（纯 numpy，分层去重）。"""
    out = np.zeros((n_samples, n_dims))
    for d in range(n_dims):
        perm = rng.permutation(n_samples)
        out[:, d] = (perm + rng.random(n_samples)) / n_samples
    return out


def _expected_improvement(np, mu, sigma, y_best, sp_stats=None, xi=0.01):
    """EI（最小化方向）：改进 = y_best − μ − xi；EI = imp·Φ(z) + σ·φ(z)。
    GP 用于"朝质量目标进步最快"——以历史最优 y_best 为基准找期望改进最大的工况。"""
    sigma = np.maximum(np.asarray(sigma, dtype=float), 1e-9)
    imp = y_best - np.asarray(mu, dtype=float) - xi
    z = imp / sigma
    if sp_stats is not None:
        cdf = sp_stats.norm.cdf(z); pdf = sp_stats.norm.pdf(z)
    else:
        cdf = 0.5 * (1.0 + np.vectorize(math.erf)(z / math.sqrt(2.0)))
        pdf = np.exp(-0.5 * z * z) / math.sqrt(2.0 * math.pi)
    ei = imp * cdf + sigma * pdf
    ei[sigma < 1e-9] = 0.0
    return ei


def _suggest_sampling_handler(engine, payload):
    """P5-4/G4：主动采样建议。主进程供 bounds(safe_range) / limits(industrial_limits) /
    可调字段，本端点做 LHS 候选 + GP(EI/纯探索) 或 区间宽+OOD 评分 + 物理极限过滤 + Top-K。"""
    ok, mods = _try_import_ml()
    if not ok:
        return {'ok': False, 'error': 'ML 依赖未安装'}
    np = mods['np']
    sp_stats = mods.get('sp_stats')
    if not engine._models or not engine._scaler or not engine._feature_cols:
        return {'ok': False, 'error': '模型未训练，无法生成采样建议'}
    bounds = payload.get('bounds') or {}      # {field:[lo,hi]} 安全操作区间
    limits = payload.get('limits') or {}      # {field:[lo,hi]} 物理极值（越界剔除）
    acquisition = payload.get('acquisition', 'auto')  # ei | explore | auto
    top_k = int(payload.get('top_k', 5) or 5)
    target = payload.get('target')            # 主质量目标（缺省取第一个）
    feature_cols = list(engine._feature_cols)
    # 可调字段 = feature_cols ∩ bounds（主进程已交工艺类 ∩ schema 特征）
    adj = [f for f in feature_cols if f in bounds and float(bounds[f][1]) > float(bounds[f][0])]
    if not adj:
        return {'ok': False, 'error': '无可调参数字段（需有 safe_range 的工艺特征列）'}

    rng = np.random.RandomState(42)
    n_cand = 200
    lhs = _lhs_unit(np, n_cand, len(adj), rng)
    cand = np.zeros((n_cand, len(adj)))
    for j, f in enumerate(adj):
        lo, hi = float(bounds[f][0]), float(bounds[f][1])
        cand[:, j] = lo + lhs[:, j] * (hi - lo)
    # 物理极限过滤
    keep = np.ones(n_cand, dtype=bool)
    for j, f in enumerate(adj):
        if f in limits:
            lo, hi = float(limits[f][0]), float(limits[f][1])
            keep &= (cand[:, j] >= lo) & (cand[:, j] <= hi)
    cand = cand[keep]
    if cand.shape[0] == 0:
        return {'ok': True, 'suggestions': [], 'note': '所有候选均越物理极限，已全部剔除', 'acquisition_used': 'none'}

    # 构造完整特征行（非可调列用训练期中位数填充）→ 标准化 + 簇特征
    medians = engine._feature_medians or {}
    adj_idx = {f: j for j, f in enumerate(adj)}
    full = np.zeros((cand.shape[0], len(feature_cols)), dtype=float)
    for i, f in enumerate(feature_cols):
        full[:, i] = cand[:, adj_idx[f]] if f in adj_idx else float(medians.get(f, 0.0))
    X_scaled = engine._scaler.transform(full)
    X_aug = engine._append_cluster_feature(X_scaled)

    # 主目标
    tgt = target if (target in engine._models) else (engine._target_cols[0] if engine._target_cols else None)
    # P6-6：链式时主目标的 booster/分位模型输入需追加前序链特征（OOD 仍用 base 的 X_aug）
    X_tgt = (engine._chain_augment_batch(X_aug, tgt, raw_unscaled=full)
             if (tgt is not None and getattr(engine, '_chained_enabled', False)) else X_aug)

    # ── 评分 ──
    acq_used = 'interval_ood'
    scores = None
    gp_mu = gp_sigma = None
    # #23①：用户选了 EI/纯探索 但因数据不足/GP 失败而静默回退 interval_ood 时，
    #        记录回退原因回传前端，避免「选了纯探索却和自动同结果」无从解释。
    fallback_reason = None
    if acquisition in ('ei', 'explore'):
        if tgt is None:
            fallback_reason = '无可用质量目标列（模型未含目标），已回退「区间宽+边缘度」评分'
        else:
            try:
                pd = mods['pd']
                df = engine._pool_to_dataframe(pd)
                if df is None or tgt not in df.columns:
                    fallback_reason = '数据池为空或缺该目标历史，无法拟合高斯过程，已回退「区间宽+边缘度」评分'
                else:
                    yv = df[tgt].values.astype(float)
                    vm = ~np.isnan(yv)
                    Xh = df[adj].values.astype(float)[vm]
                    yh = yv[vm]
                    # 缺失填充（adj 子集）
                    for j in range(Xh.shape[1]):
                        col = Xh[:, j]; mm = col[~np.isnan(col)]
                        Xh[np.isnan(Xh[:, j]), j] = float(np.median(mm)) if mm.size else 0.0
                    if Xh.shape[0] < 30:
                        fallback_reason = ('数据池有效历史样本不足 30（当前 %d 条），高斯过程不可靠，'
                                           '已回退「区间宽+边缘度」评分') % int(Xh.shape[0])
                    else:
                        GPR = mods['GaussianProcessRegressor']; RBF = mods['RBF']
                        CK = mods['ConstantKernel']; WK = mods['WhiteKernel']
                        sc = mods['StandardScaler']().fit(Xh)
                        Xh_s = sc.transform(Xh)
                        y_mean = float(np.mean(yh)); y_std = float(np.std(yh)) or 1.0
                        gp = GPR(kernel=CK(1.0) * RBF(length_scale=1.0) + WK(noise_level=0.1),
                                 normalize_y=False, n_restarts_optimizer=2, random_state=42)
                        gp.fit(Xh_s, (yh - y_mean) / y_std)
                        cand_s = sc.transform(cand)
                        mu_n, sig_n = gp.predict(cand_s, return_std=True)
                        gp_mu = mu_n * y_std + y_mean
                        gp_sigma = sig_n * y_std
                        if acquisition == 'explore':
                            scores = gp_sigma.copy(); acq_used = 'explore'
                        else:
                            y_best = float(np.min(yh))   # 最小化方向（朝更优质量进步）
                            scores = _expected_improvement(np, gp_mu, gp_sigma, y_best, sp_stats)
                            acq_used = 'ei'
            except Exception as _ge:
                print(f'[P5-4] GP 评分失败，回退区间+OOD: {_ge}')
                scores = None
                fallback_reason = '高斯过程评分异常，已回退「区间宽+边缘度」评分'

    # 区间宽 + OOD 距离 评分（base / GP 不可用回退）
    if scores is None:
        # 区间宽：分位模型（仅 xgboost）→ q90−q10；否则用 conformal margin 近似
        width = np.zeros(cand.shape[0])
        try:
            if engine._model_type == 'xgboost' and tgt in engine._q10_models and tgt in engine._q90_models:
                xgb = mods['xgb']; dm = xgb.DMatrix(X_tgt)
                width = np.abs(engine._q90_models[tgt].predict(dm) - engine._q10_models[tgt].predict(dm))
            else:
                cal = engine._calibration_residuals.get(tgt, [])
                if cal:
                    width = np.full(cand.shape[0], 2.0 * float(cal[min(int(math.ceil((len(cal)+1)*0.9)), len(cal)) - 1]))
        except Exception:
            pass
        ood = np.zeros(cand.shape[0])
        try:
            if engine._ood_detector is not None:
                ood = -engine._ood_detector.decision_function(X_aug)  # 越大越离群
        except Exception:
            pass

        def _norm(a):
            a = np.asarray(a, dtype=float); rng_ = a.max() - a.min()
            return (a - a.min()) / rng_ if rng_ > 1e-12 else np.zeros_like(a)
        scores = 0.6 * _norm(width) + 0.4 * _norm(ood)
        acq_used = 'interval_ood'

    # 候选点的模型预测 + 区间宽（展示用）
    pred_vals = None; pred_width = None
    try:
        if tgt is not None:
            pv = _predict_model(engine._models[tgt], X_tgt, engine._model_type, mods['xgb'])
            pred_vals = np.asarray(pv, dtype=float)
            if engine._model_type == 'xgboost' and tgt in engine._q10_models and tgt in engine._q90_models:
                xgb = mods['xgb']; dm = xgb.DMatrix(X_tgt)
                pred_width = np.abs(engine._q90_models[tgt].predict(dm) - engine._q10_models[tgt].predict(dm))
    except Exception:
        pass

    order = list(np.argsort(-np.asarray(scores))[:max(1, top_k)])
    suggestions = []
    for idx in order:
        combo = {adj[j]: round(float(cand[idx, j]), 4) for j in range(len(adj))}
        suggestions.append({
            'combo': combo,
            'score': round(float(scores[idx]), 6),
            'predicted_value': (round(float(pred_vals[idx]), 4) if pred_vals is not None else None),
            'interval_width': (round(float(pred_width[idx]), 4) if pred_width is not None else None),
            'gp_mean': (round(float(gp_mu[idx]), 4) if gp_mu is not None else None),
            'gp_std': (round(float(gp_sigma[idx]), 4) if gp_sigma is not None else None),
        })
    return {'ok': True, 'suggestions': suggestions, 'acquisition_used': acq_used,
            'fallback_reason': fallback_reason,
            'target': tgt, 'n_candidates': int(cand.shape[0]), 'adjustable': adj}


def _build_feature_library(np, X, input_names, max_terms=120):
    """G5：构造候选项库 {x, x², ln(x), 1/x, x_i·x_j, x_i/x_j}（库大小守卫 ≤max_terms）。
    返回 (F 矩阵 n×p, term_names, term_eval)；term_eval[k] 是把单行特征字典映射到该项值的 (lambda)。"""
    n, k = X.shape
    cols = []        # 每列 (name, values[n], eval_fn(row_dict))
    eps = 1e-9
    for i in range(k):
        xi = X[:, i]; nm = input_names[i]
        cols.append((nm, xi.copy(), (lambda d, nm=nm: float(d.get(nm, 0.0)))))
        cols.append((f'{nm}^2', xi * xi, (lambda d, nm=nm: float(d.get(nm, 0.0)) ** 2)))
        if np.all(xi > eps):
            cols.append((f'ln({nm})', np.log(np.maximum(xi, eps)),
                         (lambda d, nm=nm: math.log(max(float(d.get(nm, eps)), eps)))))
        if np.all(np.abs(xi) > eps):
            cols.append((f'1/{nm}', 1.0 / xi,
                         (lambda d, nm=nm: 1.0 / float(d.get(nm, eps)) if abs(float(d.get(nm, eps))) > eps else 0.0)))
    for i in range(k):
        for j in range(i + 1, k):
            ni, nj = input_names[i], input_names[j]
            cols.append((f'{ni}*{nj}', X[:, i] * X[:, j],
                         (lambda d, ni=ni, nj=nj: float(d.get(ni, 0.0)) * float(d.get(nj, 0.0)))))
            if np.all(np.abs(X[:, j]) > eps):
                cols.append((f'{ni}/{nj}', X[:, i] / X[:, j],
                             (lambda d, ni=ni, nj=nj: float(d.get(ni, 0.0)) / float(d.get(nj, eps)) if abs(float(d.get(nj, eps))) > eps else 0.0)))
            if np.all(np.abs(X[:, i]) > eps):
                cols.append((f'{nj}/{ni}', X[:, j] / X[:, i],
                             (lambda d, ni=ni, nj=nj: float(d.get(nj, 0.0)) / float(d.get(ni, eps)) if abs(float(d.get(ni, eps))) > eps else 0.0)))
    cols = cols[:max_terms]   # 库大小守卫
    names = [c[0] for c in cols]
    F = np.column_stack([c[1] for c in cols]) if cols else np.zeros((n, 0))
    evals = [c[2] for c in cols]
    return F, names, evals


def _discover_correlations_handler(engine, payload):
    """G5：符号回归机理发现（SINDy 工业裁剪）。从数据池取 (X=候选输入, y=目标)，
    构造候选项库 → 标准化 LASSO(LassoLarsIC, BIC/AIC) 稀疏拟合 → 反标准化为可读工程公式。
    门控 n≥100。返回 1~3 候选式（每个 ≤4 项）+ 训练/CV R² + 显著性警示。"""
    ok, mods = _try_import_ml()
    if not ok:
        return {'ok': False, 'error': 'ML 依赖未安装'}
    np = mods['np']; pd = mods['pd']
    try:
        from sklearn.linear_model import LassoLarsIC
        from sklearn.linear_model import LinearRegression
        from sklearn.model_selection import KFold
        from sklearn.metrics import r2_score
    except Exception as e:
        return {'ok': False, 'error': f'sklearn 缺失: {e}'}

    target = payload.get('target')
    inputs = payload.get('inputs') or []
    if not target or not inputs:
        return {'ok': False, 'error': '需指定 target 与 inputs（候选输入字段）'}
    df = engine._pool_to_dataframe(pd)
    # 问题#8：把笼统的"数据池为空或目标列缺失"拆成两种可自助排查的情形
    if df is None or len(df) == 0:
        return {'ok': False, 'error': '数据池为空：请先在「数据导入中心」导入历史数据，或在 ML 监控中心从归档/Excel 训练样本入池后再运行机理发现'}
    if target not in df.columns:
        _avail = [c for c in df.columns if not str(c).startswith('_')]
        _hint = ('，数据池可用列：' + '、'.join(_avail[:20]) + ('…' if len(_avail) > 20 else '')) if _avail else ''
        return {'ok': False, 'error': f'目标列「{target}」不在数据池中{_hint}'}
    inputs = [c for c in inputs if c in df.columns]
    if not inputs:
        return {'ok': False, 'error': '候选输入字段均不在数据池中'}
    sub = df[[target] + inputs].apply(pd.to_numeric, errors='coerce').dropna()
    n = len(sub)
    if n < 100:
        return {'ok': False, 'error': f'样本不足（{n} < 100），机理发现门控未达标'}
    y = sub[target].values.astype(float)
    X = sub[inputs].values.astype(float)

    F, names, _ = _build_feature_library(np, X, inputs)
    if F.shape[1] == 0:
        return {'ok': False, 'error': '候选项库为空（输入数据范围导致 ln/倒数项全被排除）'}

    # 标准化（项库 + 目标）
    fmean = F.mean(axis=0); fstd = F.std(axis=0); fstd[fstd < 1e-12] = 1.0
    Fs = (F - fmean) / fstd
    ymean = float(y.mean()); ystd = float(y.std()) or 1.0
    ys = (y - ymean) / ystd

    def _to_engineering(coef_std, intercept_std, idx):
        """把标准化系数还原为工程单位可读公式的 (terms, intercept)。"""
        terms = []
        inter = ymean + ystd * intercept_std
        for k in idx:
            c_eng = ystd * coef_std[k] / fstd[k]
            inter -= c_eng * fmean[k]
            terms.append({'term': names[k], 'coef': round(float(c_eng), 6)})
        return terms, round(float(inter), 6)

    def _cv_r2(idx):
        if not idx:
            return None
        Fi = F[:, idx]
        kf = KFold(n_splits=min(5, max(2, n // 30)), shuffle=True, random_state=42)
        r2s = []
        for tr, vl in kf.split(Fi):
            lr = LinearRegression().fit(Fi[tr], y[tr])
            r2s.append(float(r2_score(y[vl], lr.predict(Fi[vl]))))
        return round(float(np.mean(r2s)), 4)

    candidates = []
    seen = set()
    for crit in ('bic', 'aic'):
        try:
            m = LassoLarsIC(criterion=crit)
            m.fit(Fs, ys)
            nz = [k for k in range(len(names)) if abs(m.coef_[k]) > 1e-8]
            # 按 |标准化系数| 降序取前 4 项（每式 ≤4 项）
            nz = sorted(nz, key=lambda k: -abs(m.coef_[k]))[:4]
            if not nz:
                continue
            key = tuple(sorted(nz))
            if key in seen:
                continue
            seen.add(key)
            # 用所选项做 OLS（工程单位）拟合，得干净系数 + 训练 R²
            lr = LinearRegression().fit(F[:, nz], y)
            train_r2 = round(float(r2_score(y, lr.predict(F[:, nz]))), 4)
            terms = [{'term': names[k], 'coef': round(float(c), 6)} for k, c in zip(nz, lr.coef_)]
            candidates.append({
                'criterion': crit, 'terms': terms, 'intercept': round(float(lr.intercept_), 6),
                'train_r2': train_r2, 'cv_r2': _cv_r2(nz),
                'formula': _format_formula(target, terms, float(lr.intercept_)),
            })
        except Exception as _ce:
            print(f'[G5] {crit} 拟合失败: {_ce}')

    # 第三候选：在 BIC 解基础上保留 top-2 项（更稀疏的"机理骨架"）
    if candidates and len(candidates[0]['terms']) > 2:
        nz2_names = [t['term'] for t in candidates[0]['terms'][:2]]
        nz2 = [names.index(nm) for nm in nz2_names if nm in names]
        if nz2 and tuple(sorted(nz2)) not in seen:
            lr = LinearRegression().fit(F[:, nz2], y)
            terms = [{'term': names[k], 'coef': round(float(c), 6)} for k, c in zip(nz2, lr.coef_)]
            candidates.append({
                'criterion': 'top2', 'terms': terms, 'intercept': round(float(lr.intercept_), 6),
                'train_r2': round(float(r2_score(y, lr.predict(F[:, nz2]))), 4), 'cv_r2': _cv_r2(nz2),
                'formula': _format_formula(target, terms, float(lr.intercept_)),
            })

    return {
        'ok': True, 'target': target, 'n_samples': n,
        'candidates': candidates[:3],
        'small_sample_warning': bool(n < 200),
        'library_size': len(names),
    }


def _format_formula(target, terms, intercept):
    """生成可读公式字符串：target ≈ b0 + c1·term1 + c2·term2 …"""
    parts = [f'{round(intercept, 4)}']
    for t in terms:
        c = t['coef']; sign = '+' if c >= 0 else '−'
        parts.append(f'{sign} {abs(round(c, 4))}·{t["term"]}')
    return f'{target} ≈ ' + ' '.join(parts)


def _similar_episodes_handler(payload):
    """G8：在 series 中检索与 query 最相似的 top_k 个片段（含自匹配/重叠排除）。
    入参：{query:[...], series:[...], top_k, exclude_start, exclude_radius}
    出参：{ok, episodes:[{start_idx, distance}], m, n}
    """
    ok, mods = _try_import_ml()
    if not ok:
        return {'ok': False, 'error': 'ML 依赖未安装（numpy）'}
    np = mods['np']
    query = payload.get('query') or []
    series = payload.get('series') or []
    top_k = int(payload.get('top_k', 3) or 3)
    m = len(query); n = len(series)
    if m < 4 or n < m:
        return {'ok': False, 'error': f'数据不足：query={m}, series={n}（query≥4 且 series≥query）'}
    dist = _mass_distance(np, query, series)
    if dist.size == 0:
        return {'ok': False, 'error': '距离计算失败'}
    dist = dist.copy()
    # 排除查询自身位置 ± exclude_radius（避免 trivial match）；默认排除半径=m/2
    excl_start = payload.get('exclude_start')
    excl_radius = int(payload.get('exclude_radius', max(1, m // 2)) or 0)
    if excl_start is not None:
        lo = max(0, int(excl_start) - excl_radius)
        hi = min(dist.size, int(excl_start) + m + excl_radius)
        dist[lo:hi] = np.inf
    episodes = []
    for _ in range(min(top_k, dist.size)):
        idx = int(np.argmin(dist))
        if not np.isfinite(dist[idx]):
            break
        episodes.append({'start_idx': idx, 'distance': round(float(dist[idx]), 6)})
        # 排除该命中 ± m（防止 top-k 全挤在同一片段）
        lo = max(0, idx - m); hi = min(dist.size, idx + m)
        dist[lo:hi] = np.inf
    return {'ok': True, 'episodes': episodes, 'm': m, 'n': n}


def _select_pls_components(np, PLSRegression, KFold, mae_fn, X_t, y_t):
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
        for tr, vl in kf.split(X_t):
            if len(tr) <= k:   # 成分数不能超过训练样本
                continue
            try:
                m = PLSRegression(n_components=k)
                m.fit(X_t[tr], y_t[tr])
                p = np.asarray(m.predict(X_t[vl])).ravel()
                maes.append(float(mae_fn(y_t[vl], p)))
            except Exception:
                pass
        if maes:
            mu = float(np.mean(maes))
            if mu < best_mae:
                best_mae, best_k = mu, k
    return best_k


def _mspc_score(np, mspc, x_vec):
    """对单条标准化特征向量计算 (t2, spe, t2_contrib[], spe_contrib[])。"""
    P = np.asarray(mspc['components'], dtype=float)        # d×k
    lam = np.asarray(mspc['eigenvalues'], dtype=float)     # k
    x = np.asarray(x_vec, dtype=float).reshape(-1)
    lam_safe = np.where(lam > 1e-12, lam, 1e-12)
    t = x @ P                                              # 得分 (k,)
    t2 = float(np.sum((t ** 2) / lam_safe))
    x_hat = P @ t                                          # 重构 (d,)
    resid = x - x_hat
    spe = float(np.sum(resid ** 2))
    spe_contrib = (resid ** 2).tolist()                    # SPE 各变量贡献=残差平方
    coef = t / lam_safe                                    # (k,)
    t2_contrib = (x * (P @ coef)).tolist()                 # T² 各变量贡献
    return t2, spe, t2_contrib, spe_contrib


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
                             mono_constraints=None, n_trials=30, time_budget_s=60.0, seed=42):
    """P6-3 超参轻量搜索：random search + KFold CV-MAE 选优（仅 XGBoost）。

    复用调用方传入的 kf（KFold(shuffle=True, random_state=整数) 在重复 .split()
    时产生完全相同的折分），使搜索阶段与正式 CV 阶段评估口径一致、可比。
    每个候选用较小的 num_boost_round=100/early_stopping_rounds=15 评估以控速。
    时间预算 60s：每轮试验前检查累计耗时，超出则提前结束并返回当前最优。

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
        for tr_idx, vl_idx in kf.split(X_t):
            _dtr = xgb.DMatrix(X_t[tr_idx], label=y_t[tr_idx])
            _dvl = xgb.DMatrix(X_t[vl_idx], label=y_t[vl_idx])
            _b = xgb.train(params, _dtr, num_boost_round=100,
                           evals=[(_dtr, 'tr'), (_dvl, 'vl')],
                           early_stopping_rounds=15, verbose_eval=False)
            fold_maes.append(float(mae_fn(y_t[vl_idx], _b.predict(_dvl))))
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
    与训练样本的扁平 key 命名空间一致，保证训练/预测特征列可对齐。
    """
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
                    # P6-1：时序导数特征（即便 actual_value 缺失，只要有 current_value/T-1
                    # 也能产出 rate/accel；公式见 _compute_derivative_features 契约说明）。
                    row.update(_compute_derivative_features(fc, metric))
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


# ─────────────────────────────────────────────
# 训练引擎
# ─────────────────────────────────────────────
class TrainingEngine:
    """XGBoost 多目标回归训练引擎，支持从 JSON 样本或 Excel 文件训练"""

    # 训练状态
    STATUS_IDLE = 'idle'
    STATUS_TRAINING = 'training'
    STATUS_DONE = 'done'
    STATUS_FAILED = 'failed'

    # #18/#25 P2：每个 TrainingEngine 实例的持久化路径在 __init__ 中按工艺子目录
    # （models/<process_code>/）设置为实例属性（self.DATA_POOL_FILE 等）。以下 LEGACY_*
    # 类常量是旧版"扁平"路径（models/ 根目录下，工艺隔离前的单池单模型），仅用于
    # __init__ 中把存量文件一次性迁入 needle_coke 子目录（_migrate_legacy_flat_files）。
    LEGACY_DATA_POOL_FILE = os.path.join(ML_MODEL_DIR, 'data_pool.json')
    LEGACY_VERSION_SNAPSHOTS_DIR = os.path.join(ML_MODEL_DIR, 'version_snapshots')
    LEGACY_MODEL_FILE_PREFIX = os.path.join(ML_MODEL_DIR, 'xgb_model_')
    LEGACY_SCALER_FILE = os.path.join(ML_MODEL_DIR, 'feature_scaler.pkl')
    LEGACY_META_FILE = os.path.join(ML_MODEL_DIR, 'model_meta.json')
    LEGACY_OOD_DETECTOR_FILE = os.path.join(ML_MODEL_DIR, 'ood_detector.pkl')
    LEGACY_CLUSTER_DIR = os.path.join(ML_MODEL_DIR, 'clusters')

    # 工艺隔离前的默认工艺（存量单池单模型归属此工艺）
    DEFAULT_PROCESS_CODE = 'needle_coke'

    # ADV-4: K-Means 分群最小样本量门控
    KMEANS_MIN_SAMPLES = 300

    # ⚠ G0 行业包平台化（2026-06-12）：以下两个列表【仅】用于旧版"固定 Excel 模板"
    # 导入路径（train_from_excel / _load_excel，针状焦专属模板，按列位置重命名）。
    # 平台主路径（数据池 / 历史归档训练）【不再】把它们当作"未配置 Schema 时的默认列"——
    # 见 _train_worker 第 2 节：无 schema 的数据池/归档训练已改为阻断报错，不静默猜测列，
    # 避免在其它装置（非针状焦）上误用针状焦字段。请通过 /set_schema 配置特征/标签列。
    # Excel 固定模板期望的特征列（原料 + 工艺参数）
    EXCEL_FEATURE_COLS = [
        'density_20', 'sulfur_content', 'nitrogen_content', 'acid_value',
        'flash_point', 'viscosity_50', 'distillation_ibp', 'distillation_50pct',
        'distillation_ep', 'metal_ni', 'metal_v', 'carbon_residue', 'wax_content',
    ]
    # Excel 固定模板期望的标签列（成品质量）
    EXCEL_LABEL_COLS = [
        'true_density', 'sulfur_content_product', 'CTE_value',
        'microstrength', 'ash_content', 'volatile_matter',
    ]
    # #9：特征/标签列 code → 中文名的单一映射（预测 field_name 与 Excel 导出共用）。
    # 预测路径（XGBoost）此前把 field_name 直接设成英文 label code（如 CTE_value），
    # 致前端反馈弹窗/SHAP 目标列显示英文代号难分辨；此处统一供 field_name 解析（缺失回退 code）。
    CN_LABEL_NAMES = {
        'density_20': '20℃密度', 'sulfur_content': '硫含量', 'nitrogen_content': '氮含量',
        'acid_value': '酸值', 'flash_point': '闪点', 'viscosity_50': '50℃黏度',
        'distillation_ibp': '初馏点', 'distillation_50pct': '50%馏出温度', 'distillation_ep': '终馏点',
        'metal_ni': '镍含量', 'metal_v': '钒含量', 'carbon_residue': '残炭值', 'wax_content': '蜡含量',
        'true_density': '真密度', 'sulfur_content_product': '产品硫含量',
        'CTE_value': 'CTE值', 'microstrength': '微强度', 'ash_content': '灰分', 'volatile_matter': '挥发分',
    }

    def __init__(self, process_code: str = None):
        # #18/#25 P2：工艺隔离——每个工艺一个独立引擎实例 + 独立 models/<process_code>/ 目录。
        self._process_code = process_code or self.DEFAULT_PROCESS_CODE
        self._model_dir = os.path.join(ML_MODEL_DIR, self._process_code)
        os.makedirs(self._model_dir, exist_ok=True)
        # 实例级持久化路径（覆盖旧扁平路径，按工艺隔离）
        self.DATA_POOL_FILE = os.path.join(self._model_dir, 'data_pool.json')
        self.VERSION_LOG_FILE = os.path.join(self._model_dir, 'version_log.json')
        self.VERSION_SNAPSHOTS_DIR = os.path.join(self._model_dir, 'version_snapshots')
        self.MODEL_FILE_PREFIX = os.path.join(self._model_dir, 'xgb_model_')
        self.SCALER_FILE = os.path.join(self._model_dir, 'feature_scaler.pkl')
        self.META_FILE = os.path.join(self._model_dir, 'model_meta.json')
        self.OOD_DETECTOR_FILE = os.path.join(self._model_dir, 'ood_detector.pkl')
        self.CLUSTER_DIR = os.path.join(self._model_dir, 'clusters')
        # 存量扁平文件一次性迁入默认工艺子目录（幂等：已迁移/无源文件则跳过）
        self._migrate_legacy_flat_files()
        self._lock = threading.Lock()
        self._status = self.STATUS_IDLE
        self._progress = 0          # 0-100
        self._message = ''
        self._last_metrics = {}     # 最新训练指标
        self._models = {}           # target_name -> xgb.Booster
        self._scaler = None
        self._feature_cols = []
        self._target_cols = []
        self._data_pool = []        # list of sample dicts
        self._next_sid = 1          # P6-8：数据池样本稳定自增 ID（_sid），入池时分配
        self._ml_available = None   # None=未检测, True/False
        self._ml_modules = {}
        self._q10_models = {}             # target -> q10 booster（预测区间下界）
        self._q90_models = {}             # target -> q90 booster（预测区间上界）
        self._feature_medians = {}        # feature -> median（缺失值中位数填充）
        self._calibration_residuals = {}  # target -> sorted residuals（Conformal 校准）
        self._training_ref_stats = {}     # feature -> {mean,std,...}（PSI 参考分布）
        self._schema_override = None      # {feature_cols, label_cols, model_type}（动态 schema）
        self._model_type = 'xgboost'      # 当前训练使用的算法：xgboost | random_forest | lightgbm
        self._version_log = []            # 训练版本历史（最近 20 条）
        self._ood_detector = None         # IsolationForest OOD 检测器（随主模型同时训练）
        self._mspc = None                 # G1：MSPC（PCA T²/SPE 控制限），随主模型同时训练，model_type 无关
        self._baselines = {}              # P6-5：{target: baseline 字典}（灰箱物理基线，预测时 ŷ=baseline+残差）
        # ADV-4: K-Means 工况分群
        self._cluster_centers = None      # list of lists（K×F，scaled 空间，F=feature_cols 维度，不含 _cluster_id）
        self._cluster_models = {}         # {cluster_id: {target: xgb.Booster}}（仅 cluster_submodels_enabled=True 时非空）
        self._n_clusters = 0             # 当前启用的簇数（0=未分群）
        self._cluster_sample_counts = [] # 各簇样本量
        # P6-4: K-Means 分群改造（防小样本退化）
        self._cluster_feature_active = False     # _cluster_id 是否已作为序数特征训练进全量模型（默认路径）
        self._cluster_submodels_enabled = False  # 簇子模型开关（默认 False；True=旧版 ADV-4 簇子模型路径）
        self._gp_feature_importances = {}        # P6-7：{target: {importances_mean, feature_cols}}（GPR permutation importance）
        # P6-6: 链式多目标（默认关闭）。开启后训练按缺失率升序链式，前序目标的 OOF 预测
        # 作为后续目标的附加特征（列名 __chain_{target}）；预测/SHAP/反推按链序逐目标推。
        self._chained_enabled = False     # 是否启用链式多目标
        self._chain_order = []            # 实际训练成功的目标链序（预测时按此顺序）
        self._chain_cols_for = {}         # target -> [其训练时实际使用的前序链特征目标名]
        self._load_persisted_state()

    def _migrate_legacy_flat_files(self):
        """#18/#25 P2：把工艺隔离前的扁平持久化文件（models/ 根目录）一次性迁入默认工艺子目录。
        仅默认工艺（needle_coke）执行；幂等——目标已存在或源不存在则跳过，绝不覆盖已隔离文件。"""
        if self._process_code != self.DEFAULT_PROCESS_CODE:
            return
        try:
            import shutil
            for src, dst in [
                (self.LEGACY_DATA_POOL_FILE, self.DATA_POOL_FILE),
                (self.LEGACY_SCALER_FILE, self.SCALER_FILE),
                (self.LEGACY_META_FILE, self.META_FILE),
                (self.LEGACY_OOD_DETECTOR_FILE, self.OOD_DETECTOR_FILE),
            ]:
                if os.path.exists(src) and not os.path.exists(dst):
                    shutil.move(src, dst)
            for f in os.listdir(ML_MODEL_DIR):
                if f.startswith('xgb_model_') and f.endswith('.pkl'):
                    s = os.path.join(ML_MODEL_DIR, f)
                    d = os.path.join(self._model_dir, f)
                    if os.path.isfile(s) and not os.path.exists(d):
                        shutil.move(s, d)
            for src_dir, dst_dir in [
                (self.LEGACY_CLUSTER_DIR, self.CLUSTER_DIR),
                (self.LEGACY_VERSION_SNAPSHOTS_DIR, self.VERSION_SNAPSHOTS_DIR),
            ]:
                if os.path.isdir(src_dir) and not os.path.exists(dst_dir):
                    shutil.move(src_dir, dst_dir)
        except Exception as e:
            print(f'[ML] 旧模型文件迁移跳过（非致命）: {e}')

    # ── 公开接口 ──────────────────────────────

    def check_ml_available(self) -> bool:
        if self._ml_available is None:
            ok, modules = _try_import_ml()
            self._ml_available = ok
            self._ml_modules = modules
        return self._ml_available

    def get_status(self) -> dict:
        with self._lock:
            return {
                'status': self._status,
                'progress': self._progress,
                'message': self._message,
                'sample_count': len(self._data_pool),
                'model_loaded': len(self._models) > 0,
                'targets': self._target_cols,
                'feature_count': len(self._feature_cols),
                'metrics': self._last_metrics,
                'ml_available': self._ml_available if self._ml_available is not None else self.check_ml_available(),
            }

    def add_samples(self, samples: list) -> dict:
        """追加 JSON 样本到数据池，异步触发训练"""
        if not samples:
            return {'ok': False, 'error': '样本列表为空'}
        # 时间衰减：为每条新样本打上采集时间戳（_recorded_at），供训练时计算权重衰减
        from datetime import datetime, timezone
        now_iso = datetime.now(timezone.utc).isoformat()
        stamped = []
        for s in samples:
            if '_recorded_at' not in s:
                s = dict(s)
                s['_recorded_at'] = now_iso
            stamped.append(s)
        with self._lock:
            # 按 _task_id 去重：带任务 ID 的样本覆盖池中同 ID 旧样本，使"从归档训练"幂等，
            # 避免重复点击导致同一归档任务样本不断累积、污染训练分布。
            # （Excel 样本无 _task_id，不参与去重，原样保留。）
            incoming_ids = {s.get('_task_id') for s in stamped if s.get('_task_id') is not None}
            if incoming_ids:
                self._data_pool = [p for p in self._data_pool if p.get('_task_id') not in incoming_ids]
            # P6-8：为没有 _sid 的新样本分配稳定自增 ID（入池时唯一，快照可复现）
            for s in stamped:
                if '_sid' not in s:
                    s['_sid'] = self._next_sid
                    self._next_sid += 1
            self._data_pool.extend(stamped)
            self._save_data_pool()
            count = len(self._data_pool)
        self._start_training_async('json_samples')
        return {'ok': True, 'added': len(samples), 'total': count}

    def train_from_excel(self, file_path: str) -> dict:
        """从 Excel 文件加载样本并异步训练"""
        if not self.check_ml_available():
            return {'ok': False, 'error': f'ML 依赖未安装: {self._ml_modules.get("error", "unknown")}'}
        if not os.path.exists(file_path):
            return {'ok': False, 'error': f'文件不存在: {file_path}'}
        with self._lock:
            if self._status == self.STATUS_TRAINING:
                return {'ok': False, 'error': '正在训练中，请稍后'}
        self._start_training_async('excel', file_path=file_path)
        return {'ok': True, 'message': '已启动 Excel 训练任务'}

    def clear_data(self) -> dict:
        """清空数据池并删除所有模型文件"""
        with self._lock:
            if self._status == self.STATUS_TRAINING:
                return {'ok': False, 'error': '训练进行中，无法清空'}
            self._data_pool = []
            self._models = {}
            self._scaler = None
            self._feature_cols = []
            self._target_cols = []
            self._last_metrics = {}
            self._status = self.STATUS_IDLE
            self._progress = 0
            self._message = '数据池已清空'
            # 同步清空训练版本历史（否则会残留指向已删除模型的过期记录）
            self._version_log = []
        # 清空内存中的 OOD 检测器
        self._ood_detector = None
        # 删除持久化文件
        for path in [self.DATA_POOL_FILE, self.VERSION_LOG_FILE, self.SCALER_FILE, self.META_FILE, self.OOD_DETECTOR_FILE]:
            try:
                if os.path.exists(path):
                    os.remove(path)
            except Exception:
                pass
        # 删除本工艺模型文件（#18/#25 P2：仅清本工艺子目录，不影响其它工艺）
        try:
            for f in os.listdir(self._model_dir):
                if f.startswith('xgb_model_') and f.endswith('.pkl'):
                    try:
                        os.remove(os.path.join(self._model_dir, f))
                    except Exception:
                        pass
        except Exception:
            pass
        return {'ok': True, 'message': '数据池和模型已全部清空'}

    def export_template(self, output_path: str, feature_cols=None, label_cols=None, col_meta=None) -> dict:
        """生成训练样本 Excel 模板文件。

        #4：模板列按当前工艺动态生成。主进程按该工艺 field_dictionary 传入
        feature_cols/label_cols 与 col_meta（{field_code:{cn,unit}}）。缺省则回退针状焦硬编码模板。
        """
        if not self.check_ml_available():
            return {'ok': False, 'error': f'ML 依赖未安装: {self._ml_modules.get("error", "unknown")}'}

        try:
            from openpyxl import Workbook
            from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
            from openpyxl.utils import get_column_letter

            cn_labels = {
                'density_20': '20℃密度', 'sulfur_content': '硫含量', 'nitrogen_content': '氮含量',
                'acid_value': '酸值', 'flash_point': '闪点', 'viscosity_50': '50℃黏度',
                'distillation_ibp': '初馏点', 'distillation_50pct': '50%馏出温度', 'distillation_ep': '终馏点',
                'metal_ni': '镍含量', 'metal_v': '钒含量', 'carbon_residue': '残炭值', 'wax_content': '蜡含量',
                'true_density': '真密度', 'sulfur_content_product': '产品硫含量',
                'CTE_value': 'CTE值', 'microstrength': '微强度', 'ash_content': '灰分', 'volatile_matter': '挥发分',
            }
            format_hints = {
                'density_20': 'g/cm³（如 1.02）', 'sulfur_content': '%（如 0.5）',
                'nitrogen_content': '%（如 0.3）', 'acid_value': 'mgKOH/g（如 1.2）',
                'flash_point': '℃（如 95）', 'viscosity_50': 'mm²/s（如 50）',
                'distillation_ibp': '℃（如 280）', 'distillation_50pct': '℃（如 380）',
                'distillation_ep': '℃（如 520）', 'metal_ni': 'mg/kg（如 5）',
                'metal_v': 'mg/kg（如 8）', 'carbon_residue': '%（如 12）',
                'wax_content': '%（如 4）', 'true_density': 'g/cm³（如 2.08）',
                'sulfur_content_product': '%（如 0.4）', 'CTE_value': '×10⁻⁶/℃（如 4.5）',
                'microstrength': '%（如 95）', 'ash_content': '%（如 0.3）', 'volatile_matter': '%（如 8）',
            }
            sample_rows = [
                [1.02, 0.5, 0.3, 1.2, 95, 50, 280, 380, 520, 5, 8, 12, 4, 2.08, 0.4, 4.5, 95, 0.3, 8],
                [1.01, 0.6, 0.35, 1.5, 92, 55, 285, 385, 525, 6, 9, 13, 4.5, 2.07, 0.45, 4.4, 94, 0.32, 8.5],
                [1.03, 0.45, 0.28, 1.1, 98, 48, 275, 375, 515, 4.5, 7.5, 11.5, 3.8, 2.09, 0.38, 4.6, 95.5, 0.28, 7.5],
            ]

            # ── #4：有效列（优先级：已应用 schema_override > 调用方传入 field_dictionary 列 > 针状焦硬编码）──
            # 若该工艺尚未应用 schema 但传入了动态列，则顺带写入 _schema_override，
            # 保证「导出模板→填数→train_from_excel」往返时 _load_excel / 训练用同一套列。
            _ov = self._schema_override or {}
            if _ov.get('feature_cols') or _ov.get('label_cols'):
                eff_features = list(_ov.get('feature_cols') or [])
                eff_labels = list(_ov.get('label_cols') or [])
                is_dynamic = True
            elif feature_cols or label_cols:
                eff_features = list(feature_cols or [])
                eff_labels = list(label_cols or [])
                is_dynamic = True
                self._schema_override = {
                    'feature_cols': eff_features, 'label_cols': eff_labels, 'model_type': 'xgboost',
                }
            else:
                eff_features = list(self.EXCEL_FEATURE_COLS)
                eff_labels = list(self.EXCEL_LABEL_COLS)
                is_dynamic = False

            # 中文名/单位提示：内置针状焦表打底，调用方 col_meta 覆盖（动态列据此显示中文名/单位）
            if col_meta:
                for _fc, _m in col_meta.items():
                    if not isinstance(_m, dict):
                        continue
                    if _m.get('cn'):
                        cn_labels[_fc] = _m['cn']
                    _u = _m.get('unit')
                    if _u:
                        format_hints[_fc] = str(_u) + '（数值）'

            # 动态列无法编造合理示例 → 仅保留表头 3 行；针状焦默认模板保留示例数据
            if is_dynamic:
                sample_rows = []

            wb = Workbook()
            ws = wb.active
            ws.title = '训练样本模板'

            all_cols = eff_features + eff_labels
            n_feat = len(eff_features)

            header_font = Font(bold=True, color='FFFFFF', size=11)
            feature_fill = PatternFill('solid', fgColor='1976D2')
            label_fill = PatternFill('solid', fgColor='66BB6A')
            cn_fill = PatternFill('solid', fgColor='E3F2FD')
            hint_font = Font(italic=True, color='666666', size=10)
            hint_fill = PatternFill('solid', fgColor='FFF8E1')
            sample_font = Font(color='9E9E9E', size=10, italic=True)
            border = Border(
                left=Side(style='thin', color='CCCCCC'),
                right=Side(style='thin', color='CCCCCC'),
                top=Side(style='thin', color='CCCCCC'),
                bottom=Side(style='thin', color='CCCCCC'),
            )
            center = Alignment(horizontal='center', vertical='center')

            # 第1行: 英文字段名
            for i, col in enumerate(all_cols):
                cell = ws.cell(row=1, column=i + 1, value=col)
                cell.font = header_font
                cell.fill = feature_fill if i < n_feat else label_fill
                cell.alignment = center
                cell.border = border

            # 第2行: 中文标签
            for i, col in enumerate(all_cols):
                cell = ws.cell(row=2, column=i + 1, value=cn_labels.get(col, col))
                cell.fill = cn_fill
                cell.alignment = center
                cell.border = border
                cell.font = Font(bold=True, size=10)

            # 第3行: 格式提示
            for i, col in enumerate(all_cols):
                cell = ws.cell(row=3, column=i + 1, value=format_hints.get(col, '数值'))
                cell.font = hint_font
                cell.fill = hint_fill
                cell.alignment = center
                cell.border = border

            # 第4-6行: 示例数据
            for row_idx, sample in enumerate(sample_rows):
                for col_idx, val in enumerate(sample):
                    cell = ws.cell(row=4 + row_idx, column=col_idx + 1, value=val)
                    cell.font = sample_font
                    cell.alignment = center
                    cell.border = border

            # 标记示例行（仅当有示例数据时）
            if sample_rows:
                ws.cell(row=4, column=len(all_cols) + 1, value='← 示例数据，请删除后填入真实数据').font = Font(color='F44336', italic=True, size=10)

            # 列宽自适应
            for i, col in enumerate(all_cols):
                ws.column_dimensions[get_column_letter(i + 1)].width = max(14, len(cn_labels.get(col, col)) + 4)
            ws.column_dimensions[get_column_letter(len(all_cols) + 1)].width = 32

            # 冻结前 3 行
            ws.freeze_panes = 'A4'

            # 第二个 sheet: 使用说明
            ws2 = wb.create_sheet('使用说明')
            instructions = [
                ['工智策 — ML 训练样本模板使用说明'],
                [''],
                ['一、文件结构'],
                ['  第 1 行 (蓝/绿底)：英文字段名（导入时按此识别，请勿修改）'],
                ['  第 2 行 (浅蓝底)：中文标签（仅供阅读，导入时跳过）'],
                ['  第 3 行 (浅黄底)：数据格式提示（仅供阅读，导入时跳过）'],
                ['  第 4 行起：训练样本数据（示例数据请删除后填入真实数据）'],
                [''],
                ['二、列含义'],
                ['  前 ' + str(n_feat) + ' 列（蓝色表头）：特征列 — 原料指标 + 工艺参数 = 模型输入'],
                ['  后 ' + str(len(eff_labels)) + ' 列（绿色表头）：标签列 — 产品质量指标 = 模型输出'],
                [''],
                ['三、数据要求'],
                ['  1. 至少 5 条有效样本才能启动训练'],
                ['  2. 建议 30 条以上以获得稳定的模型（R² ≥ 0.7）'],
                ['  3. 推荐 100 条以上以获得高质量模型（R² ≥ 0.85）'],
                ['  4. 缺失值留空即可（系统将按训练集中位数填充）'],
                ['  5. 单位需与"格式提示"一致，否则模型将产生量纲错误'],
                [''],
                ['四、特征列详细说明'],
            ]
            for k in eff_features:
                instructions.append(['  ' + k + '  =  ' + cn_labels.get(k, k) + '  (' + format_hints.get(k, '数值') + ')'])
            instructions.append([''])
            instructions.append(['五、标签列详细说明'])
            for k in eff_labels:
                instructions.append(['  ' + k + '  =  ' + cn_labels.get(k, k) + '  (' + format_hints.get(k, '数值') + ')'])
            instructions.append([''])
            instructions.append(['六、保存格式'])
            instructions.append(['  请保存为 .xlsx 格式（Excel 2007+）'])
            instructions.append(['  不要修改第 1 行的英文字段名，否则导入会失败'])

            for row in instructions:
                ws2.append(row)
            ws2.column_dimensions['A'].width = 80
            ws2.cell(row=1, column=1).font = Font(bold=True, size=14, color='1976D2')

            # 保存
            output_dir = os.path.dirname(output_path)
            if output_dir:
                os.makedirs(output_dir, exist_ok=True)
            wb.save(output_path)

            return {
                'ok': True,
                'file_path': output_path,
                'feature_count': n_feat,
                'label_count': len(eff_labels),
                'sample_count': len(sample_rows),
                'message': '模板已生成',
            }
        except Exception as e:
            traceback.print_exc()
            return {'ok': False, 'error': f'模板生成失败: {str(e)}'}

    def _append_cluster_feature(self, X_scaled):
        """P6-4：若训练时已将 _cluster_id 作为序数特征加入（cluster_feature_active），
        按已保存的簇中心（self._cluster_centers，N 维 scaled 空间，N=len(self._feature_cols)）
        为每行最近邻归簇，追加为第 N+1 列；否则原样返回（向后兼容：未分群 / 簇子模型路径无需此列）。
        ⚠ 契约：训练侧 X_scaled 在 K-Means 之后、section 4 训练与 OOD 拟合之前完成同样的列追加，
        本方法是 predict/SHAP/reverse_infer 三处的唯一对应实现，维度必须与训练时一致。"""
        if not self._cluster_feature_active or not self._cluster_centers:
            return X_scaled
        np = self._ml_modules['np']
        centers = np.array(self._cluster_centers, dtype=np.float32)
        cluster_ids = np.array([
            [float(np.argmin(np.sum((centers - row) ** 2, axis=1)))]
            for row in X_scaled
        ], dtype=np.float32)
        return np.hstack([np.asarray(X_scaled, dtype=np.float32), cluster_ids])

    def _chain_augment_batch(self, X_base_cluster, target, raw_unscaled=None):
        """P6-6：为 batch 矩阵 X_base_cluster（M×D=base(+cluster) 维）按链序前向预测 target
        所需的 chain 特征列并追加，返回 (M×(D+k)) 矩阵（k=该 target 的前序链特征数）。
        chain 值 = 前序目标的完整预测（残差 + 基线，raw_unscaled 提供且该前序目标有基线时）。
        仅 _chained_enabled 时有意义；非链式或无前序时原样返回。
        ⚠ 契约：列追加顺序必须与训练侧 chain_cols_for[target] 一致（均为 chain_order 前缀）。
        供 reverse_infer / suggest_sampling 等 batch 路径使用（predict/SHAP 走各自的单行实现）。"""
        if not self._chained_enabled or not self._chain_order:
            return X_base_cluster
        cc = self._chain_cols_for.get(target, [])
        if not cc:
            return X_base_cluster
        np = self._ml_modules['np']
        xgb = self._ml_modules.get('xgb')
        base = np.asarray(X_base_cluster, dtype=np.float32)
        raw = np.asarray(raw_unscaled, dtype=np.float32) if raw_unscaled is not None else None
        vals = {}   # earlier target -> np.array(M) 完整预测值
        for et in self._chain_order:
            if et == target:
                break
            if et not in self._models:
                continue
            et_cc = self._chain_cols_for.get(et, [])
            if et_cc and all(c in vals for c in et_cc):
                extra = np.column_stack([vals[c] for c in et_cc]).astype(np.float32)
                X_et = np.hstack([base, extra])
            else:
                X_et = base
            resid = np.asarray(_predict_model(self._models[et], X_et, self._model_type, xgb), dtype=np.float32)
            bl = self._baselines.get(et)
            if bl and raw is not None:
                try:
                    bvals = _baselines.eval_baseline_batch(np, bl, self._feature_cols, raw)
                    resid = resid + np.asarray(bvals, dtype=np.float32)
                except Exception:
                    pass
            vals[et] = resid
        usable = [c for c in cc if c in vals]
        if not usable:
            return base
        extra_t = np.column_stack([vals[c] for c in usable]).astype(np.float32)
        return np.hstack([base, extra_t])

    def predict_with_model(self, context: dict):
        """使用已训练模型预测，包含分位数区间和 Conformal 置信区间"""
        if not self._models or not self._scaler or not self._feature_cols:
            return None
        try:
            np  = self._ml_modules['np']
            xgb = self._ml_modules['xgb']
            features = self._extract_features_from_context(context)
            if features is None:
                return None
            X_scaled = self._scaler.transform(np.array([features]))
            _mspc_input = X_scaled[0].copy()  # G1：N 维基础特征（追加 _cluster_id 之前），供 MSPC 评分

            # ── ADV-4/P6-4: 最近邻工况簇判定（基于追加 _cluster_id 列前的 N 维 scaled 特征）──
            cluster_id_used = None
            if self._cluster_centers:
                try:
                    x_vec = X_scaled[0]
                    dists_to_centers = [
                        float(np.sum((x_vec - np.array(c)) ** 2))
                        for c in self._cluster_centers
                    ]
                    cluster_id_used = int(np.argmin(dists_to_centers))
                except Exception:
                    cluster_id_used = None

            # P6-4: 若训练时 _cluster_id 已作为序数特征加入全量模型，此处追加该列（N -> N+1 维）
            X_scaled = self._append_cluster_feature(X_scaled)

            # P6-5：基线求值用的原始特征字典（基线在原始空间拟合）
            _feat_dict = {self._feature_cols[i]: features[i] for i in range(len(self._feature_cols))} if features is not None else {}
            _baseline_active = False

            results = {}
            # ── P6-6 链式多目标：按链序逐目标推，前序目标预测值作为后续 chain 特征 ──
            _chain_on = bool(self._chained_enabled and self._chain_order)
            _chain_vals = {}   # target -> 完整预测值（供后续链特征）
            if _chain_on:
                _iter_targets = [(t, self._models[t]) for t in self._chain_order if t in self._models]
                # 兜底：未在链序中的模型（理论不应出现）追加在末尾，不参与链
                for _t, _b in self._models.items():
                    if _t not in self._chain_order:
                        _iter_targets.append((_t, _b))
            else:
                _iter_targets = list(self._models.items())
            for target, booster in _iter_targets:
                # P6-6：构造该目标的输入（base+cluster 后追加前序链特征列）
                if _chain_on:
                    _cc = self._chain_cols_for.get(target, [])
                    if _cc:
                        _extra = np.array([[_chain_vals.get(et, 0.0) for et in _cc]], dtype=np.float32)
                        X_in = np.hstack([np.asarray(X_scaled, dtype=np.float32), _extra])
                    else:
                        X_in = X_scaled
                else:
                    X_in = X_scaled
                _residual = float(_predict_model(booster, X_in, self._model_type, xgb)[0])
                # ── P6-5 灰箱：ŷ = 物理基线(x) + ML 残差(x) ──
                _bl = self._baselines.get(target)
                _baseline_val = float(_baselines.eval_baseline_row(_bl, _feat_dict)) if _bl else 0.0
                if _bl:
                    _baseline_active = True
                pred = _baseline_val + _residual
                if _chain_on:
                    _chain_vals[target] = pred   # 完整预测值供后续目标作为链特征
                # 分位数区间（仅 XGBoost 有分位数子模型）；残差空间 → 加回基线
                q10 = q90 = None
                if self._model_type == 'xgboost':
                    dmat = xgb.DMatrix(X_in)
                    if target in self._q10_models:
                        q10 = float(self._q10_models[target].predict(dmat)[0]) + _baseline_val
                    if target in self._q90_models:
                        q90 = float(self._q90_models[target].predict(dmat)[0]) + _baseline_val
                elif self._model_type == 'gaussian_process':
                    # P6-7：GPR σ 直接生成 90% 预测区间（mean ± 1.645σ，残差空间 → 加回基线）
                    try:
                        _gp_mean, _gp_std = booster.predict(X_in, return_std=True)
                        _gp_std_val = float(_gp_std[0])
                        q10 = round(_residual - 1.645 * _gp_std_val + _baseline_val, 4)
                        q90 = round(_residual + 1.645 * _gp_std_val + _baseline_val, 4)
                    except Exception:
                        pass  # 保留 q10/q90=None，由 conformal 兜底
                # Conformal prediction 区间（margin 基于完整预测误差校准，pred 已含基线）
                cal = self._calibration_residuals.get(target, [])
                if cal:
                    n_cal = len(cal)
                    idx = min(int(__import__('math').ceil((n_cal + 1) * 0.9)), n_cal) - 1
                    margin = cal[idx]
                    conf_lo = round(pred - margin, 4)
                    conf_hi = round(pred + margin, 4)
                else:
                    conf_lo = conf_hi = None
                results[target] = {
                    'value':   round(pred, 4),
                    'q10':     round(q10, 4) if q10 is not None else None,
                    'q90':     round(q90, 4) if q90 is not None else None,
                    'conf_lo': conf_lo,
                    'conf_hi': conf_hi,
                    # P6-5：灰箱分解（无基线时 null）
                    'baseline_value':      round(_baseline_val, 4) if _bl else None,
                    'residual_correction': round(_residual, 4) if _bl else None,
                }

            # ── ADV-4: 工况簇子模型精化点预测（仅 cluster_submodels_enabled=True 时 self._cluster_models 非空）──
            if self._cluster_models and cluster_id_used is not None:
                try:
                    c_models = self._cluster_models.get(cluster_id_used, {})
                    for target, c_booster in c_models.items():
                        # P6-5：簇子模型在原始 y 上训练，与灰箱残差路径范式不一致 → 该目标跳过精化
                        if target in self._baselines:
                            continue
                        if target in results:
                            c_pred = float(c_booster.predict(xgb.DMatrix(X_scaled))[0])
                            # 使用簇模型的预测值（点估计），保留全局模型的分位数区间
                            results[target]['value'] = round(c_pred, 4)
                            results[target]['cluster_refined'] = True
                except Exception as _ce:
                    pass  # 簇预测失败时保留全局模型结果

            # ── OOD 检测 ──
            ood_status = 'unknown'
            ood_score = None
            if self._ood_detector is not None:
                try:
                    score = float(self._ood_detector.score_samples(X_scaled)[0])
                    ood_score = round(score, 4)
                    # 阈值分类：score_samples 越大越正常（最大约 0），越小越异常（最小约 -0.7）
                    if score >= -0.1:
                        ood_status = 'in_dist'
                    elif score >= -0.3:
                        ood_status = 'near_boundary'
                    else:
                        ood_status = 'out_of_dist'
                except Exception as e:
                    print(f'[ML OOD] 评分失败: {e}')

            # ── G1 MSPC：T²/SPE 多变量监控 + 超限贡献图（与 OOD 并列，线性可解释口径）──
            mspc_result = None
            if self._mspc is not None:
                try:
                    t2, spe, t2c, spec = _mspc_score(np, self._mspc, _mspc_input)
                    t2_lim = float(self._mspc.get('t2_limit_95', float('inf')))
                    spe_lim = float(self._mspc.get('spe_limit_95', float('inf')))
                    t2_exc = t2 > t2_lim
                    spe_exc = spe > spe_lim
                    contributions = []
                    if t2_exc or spe_exc:
                        # 超限时输出各变量贡献排序（SPE 超限用残差贡献，否则用 T² 贡献）
                        base = spec if spe_exc else t2c
                        fcols = self._mspc.get('feature_cols') or self._feature_cols
                        order = sorted(range(min(len(base), len(fcols))), key=lambda j: -abs(base[j]))[:8]
                        contributions = [{'feature': fcols[j], 'contribution': round(float(base[j]), 4)} for j in order]
                    mspc_result = {
                        't2': round(t2, 4), 'spe': round(spe, 4),
                        't2_limit': (round(t2_lim, 4) if math.isfinite(t2_lim) else None),
                        'spe_limit': (round(spe_lim, 4) if math.isfinite(spe_lim) else None),
                        't2_limit_99': (round(float(self._mspc.get('t2_limit_99', float('inf'))), 4)
                                        if math.isfinite(float(self._mspc.get('t2_limit_99', float('inf')))) else None),
                        'spe_limit_99': (round(float(self._mspc.get('spe_limit_99', float('inf'))), 4)
                                         if math.isfinite(float(self._mspc.get('spe_limit_99', float('inf')))) else None),
                        't2_exceeded': bool(t2_exc), 'spe_exceeded': bool(spe_exc),
                        'exceeded': bool(t2_exc or spe_exc),
                        'n_components': self._mspc.get('n_components'),
                        'contributions': contributions,
                    }
                except Exception as _me:
                    print(f'[ML MSPC] 评分失败: {_me}')

            # ── G4: 认知 vs 偶然不确定性分解 ──────────────────────────
            # aleatoric = 数据自身不可消除的噪声，用分位数区间宽度估计
            # epistemic = 模型知识缺口，用 OOD 偏离程度估计
            aleatoric_uncertainty = None
            epistemic_uncertainty = None
            try:
                widths = []
                for t_data in results.values():
                    q10v, q90v, val = t_data.get('q10'), t_data.get('q90'), t_data.get('value', 0.0)
                    if q10v is not None and q90v is not None:
                        scale = max(abs(val), 1e-6)
                        widths.append((q90v - q10v) / scale)
                if widths:
                    # 相对区间宽度映射到 [0,1]：宽度 >= 0.5 表示高偶然不确定性
                    aleatoric_uncertainty = round(min(1.0, float(np.mean(widths)) / 0.5), 4)
                if ood_score is not None:
                    # OOD score 范围约 [-0.7, 0]；分数越小认知不确定性越高
                    # score = 0 → epi=0，score = -0.5 → epi=1
                    epistemic_uncertainty = round(min(1.0, max(0.0, -ood_score / 0.5)), 4)
                else:
                    # 回退：从 ood_status 映射
                    _epi_map = {'in_dist': 0.1, 'near_boundary': 0.5, 'out_of_dist': 0.9, 'unknown': 0.5}
                    epistemic_uncertainty = _epi_map.get(ood_status, 0.5)
            except Exception as _ue:
                print(f'[ML Uncertainty] 分解计算失败: {_ue}')

            return {
                'predictions': results,
                'ood_status': ood_status,
                'ood_score': ood_score,
                'aleatoric_uncertainty': aleatoric_uncertainty,  # G4: 偶然不确定性
                'epistemic_uncertainty': epistemic_uncertainty,  # G4: 认知不确定性
                'cluster_id': cluster_id_used,                  # ADV-4: 所属工况簇（None=未分群）
                'n_clusters': self._n_clusters,                 # ADV-4: 训练时的总簇数
                'mspc': mspc_result,                            # G1: MSPC T²/SPE + 贡献图（None=未拟合）
                # P6-5: 灰箱退化语义——OOD 越界且有基线时，残差外推不可信，物理基线主导
                'baseline_dominant': bool(_baseline_active and ood_status == 'out_of_dist'),
            }
        except Exception as e:
            print(f'[ML Predict] {e}')
            return None

    # ── 异步训练 ──────────────────────────────

    def _start_training_async(self, source: str, **kwargs):
        # 并发门：已在训练时不再 spawn 第二个 worker 线程，避免两线程同时改
        # self._models/_scaler/_progress 等共享态导致竞争、卡死或模型损坏。
        with self._lock:
            if self._status == self.STATUS_TRAINING:
                self._message = '已有训练进行中，本次追加样本将在下次训练时纳入'
                return
            self._status = self.STATUS_TRAINING  # 抢占状态，防止并发 spawn 竞态
        t = threading.Thread(target=self._train_worker, args=(source,), kwargs=kwargs, daemon=True)
        t.start()

    def _train_worker(self, source: str, file_path: str = None):
        with self._lock:
            self._status = self.STATUS_TRAINING
            self._progress = 0
            self._message = '准备训练数据…'

        try:
            if not self.check_ml_available():
                raise RuntimeError(f'ML 依赖未安装: {self._ml_modules.get("error", "")}')

            pd  = self._ml_modules['pd']
            np  = self._ml_modules['np']
            joblib = self._ml_modules['joblib']
            xgb = self._ml_modules['xgb']
            lgb = self._ml_modules.get('lgb')  # 可能为 None
            RandomForestRegressor = self._ml_modules.get('RandomForestRegressor')
            PLSRegression = self._ml_modules.get('PLSRegression')  # G1
            sp_stats = self._ml_modules.get('sp_stats')            # G1（MSPC 控制限，可选）
            StandardScaler = self._ml_modules['StandardScaler']
            KFold   = self._ml_modules.get('KFold')
            mae_fn  = self._ml_modules['mae']
            r2_fn   = self._ml_modules['r2']

            # 读取本次训练使用的算法
            schema = self._schema_override or {}
            _model_type = schema.get('model_type', 'xgboost')
            if _model_type == 'lightgbm' and lgb is None:
                print('[ML] LightGBM 未安装，降级为 XGBoost')
                _model_type = 'xgboost'
            if _model_type == 'random_forest' and RandomForestRegressor is None:
                print('[ML] RandomForestRegressor 未找到，降级为 XGBoost')
                _model_type = 'xgboost'
            if _model_type == 'pls' and PLSRegression is None:
                print('[ML] PLSRegression 未找到，降级为 XGBoost')
                _model_type = 'xgboost'
            GaussianProcessRegressor = self._ml_modules.get('GaussianProcessRegressor')
            if _model_type == 'gaussian_process' and GaussianProcessRegressor is None:
                print('[ML] GaussianProcessRegressor 未找到，降级为 XGBoost')
                _model_type = 'xgboost'

            # ── 1. 加载数据 ──
            self._set_progress(5, '加载数据…')
            # P6-8：训练开始时对当前数据池做快照 SHA256（用于版本可复现性审计）
            import hashlib as _hashlib
            _pool_snapshot_list = sorted(self._data_pool, key=lambda s: s.get('_sid', 0))
            _pool_bytes = json.dumps(_pool_snapshot_list, sort_keys=True, ensure_ascii=False).encode('utf-8')
            _pool_sha256 = _hashlib.sha256(_pool_bytes).hexdigest()
            # 轻量化样本 ID 列表（_sid + _task_id），供快照文件记录，避免写入完整样本数据
            _snap_sample_ids = [{'_sid': s.get('_sid'), '_task_id': s.get('_task_id')}
                                 for s in self._data_pool]
            if source == 'excel' and file_path:
                df = self._load_excel(file_path, pd)
            else:
                df = self._pool_to_dataframe(pd)

            if df is None or len(df) < 5:
                raise ValueError(f'有效样本不足（当前 {len(df) if df is not None else 0} 条，至少需要 5 条）')

            self._set_progress(15, f'已加载 {len(df)} 条样本，提取特征…')

            # ── 2. 特征 / 标签分离（支持动态 schema 覆盖）──
            # G0 行业包平台化：删除"未配置 schema 时静默回退针状焦专属硬编码列"的行为。
            #   · 已配置 schema.label_cols → 用配置列（平台主路径，set_schema 写入）
            #   · source=='excel' 且无 schema → 旧版固定 Excel 模板（针状焦专属）按模板契约列解析
            #   · 其余（数据池/历史归档且无 schema）→ 阻断，不静默猜测标签列（避免误用其它装置的列）
            schema = self._schema_override or {}  # noqa: F841（已在上方重新赋值）
            # 容错：已配置 schema 但其列与本次数据完全不匹配（如用字段字典 schema 训练内置/导出模板 Excel，
            # 两套列名不同）→ 本次训练视为无 schema，回退自动检测，避免 0 特征/0 标签崩溃。
            _schema_fell_back = False   # 是否发生「Schema 与数据不匹配 → 回退自动检测」（供完成消息提示用户）
            if schema and source == 'excel':
                _sf = [c for c in (schema.get('feature_cols') or []) if c in df.columns]
                _sl = [c for c in (schema.get('label_cols') or []) if c in df.columns]
                if not _sf or not _sl:
                    print('[ML] 已配置的 Schema 与本次 Excel 列不匹配，本次训练回退自动检测（不改动已保存 Schema）')
                    schema = {}
                    _schema_fell_back = True
            if schema.get('label_cols'):
                label_cols = [c for c in schema['label_cols'] if c in df.columns]
            elif source == 'excel':
                label_cols = [c for c in self.EXCEL_LABEL_COLS if c in df.columns]
            else:
                raise ValueError(
                    '未配置 Schema（特征/标签列）。请先在「ML 服务监控 → 指标角色配置」中'
                    '选择标签列（产品/中间产物质量指标）与特征列后再训练——本平台不再使用'
                    '任何装置专属的硬编码默认列，以免在非针状焦装置上误用针状焦字段。'
                )

            if schema.get('feature_cols'):
                feature_cols = [c for c in schema['feature_cols'] if c in df.columns]
            else:
                # 仅 excel 固定模板路径会走到这里（数据池/归档无 schema 已在上方阻断）
                feature_cols = [c for c in df.columns if c not in label_cols and not c.startswith('_')]

            if not label_cols:
                raise ValueError('未找到任何标签列：本次数据的列与已配置的「指标 Schema」不匹配。'
                                 '若用内置或导出的训练模板，请到「ML 服务监控 → 高级分析 → 指标 Schema」点'
                                 '「恢复自动检测」清除手动 Schema 后重试；或改用与该 Schema 字段一致的数据。')
            if not feature_cols:
                raise ValueError('未找到任何特征列：本次数据的列与已配置的「指标 Schema」不匹配。'
                                 '若用内置或导出的训练模板，请到「ML 服务监控 → 高级分析 → 指标 Schema」点'
                                 '「恢复自动检测」清除手动 Schema 后重试；或改用与该 Schema 字段一致的数据。')

            # P2-T9: 提取样本权重（_sample_weight 列，以 _ 开头不会被当成特征）
            if '_sample_weight' in df.columns:
                sample_weights_raw = df['_sample_weight'].fillna(1.0).values.astype(np.float32)
            else:
                sample_weights_raw = None

            X_raw = df[feature_cols].values.astype(np.float32)

            # ── 3. 中位数填充 + 标准化 ──
            self._set_progress(22, '计算中位数填充缺失值，标准化特征…')
            feature_medians = {}
            for i, col in enumerate(feature_cols):
                col_vals = X_raw[:, i]
                valid = col_vals[~np.isnan(col_vals)]
                median = float(np.median(valid)) if len(valid) > 0 else 0.0
                feature_medians[col] = median
                X_raw[np.isnan(X_raw[:, i]), i] = median

            scaler = StandardScaler()
            X_scaled = scaler.fit_transform(X_raw)
            # G1 MSPC：在 N 维基础特征（标准化、追加 _cluster_id 之前）上拟合，
            # 保证 T²/SPE 贡献可一一映射回 feature_cols。下方 P6-4 簇块会 reassign
            # X_scaled 为 N+1 维（hstack 新数组），_X_base_scaled 仍引用 N 维原矩阵。
            _X_base_scaled = X_scaled

            # PSI 参考分布（用于漂移检测）
            psi_ref_stats = {}
            for i, col in enumerate(feature_cols):
                col_sc = X_scaled[:, i]
                psi_ref_stats[col] = {
                    'mean': float(np.mean(col_sc)),
                    'std': float(np.std(col_sc)),
                    'percentiles': [float(np.percentile(col_sc, p)) for p in [10, 25, 50, 75, 90]],
                }

            # XGBoost 基础超参（K-Means 簇子模型与逐目标全量模型共用，须在 K-Means 块之前定义）
            xgb_base_params = {
                'objective': 'reg:squarederror',
                'max_depth': 4, 'eta': 0.1,
                'subsample': 0.8, 'colsample_bytree': 0.8,
                'min_child_weight': 3, 'eval_metric': 'mae',
                'verbosity': 0, 'seed': 42,
            }

            # ── P6-2 单调性约束：按 feature_cols 顺序逐目标构造 monotone_constraints 元组 ──
            # ⚠ 契约不变量：元组下标 i ↔ feature_cols[i]，错序会"静默生效且方向全错"。
            #   故一律以本次 feature_cols 的真实顺序重建，绝不依赖任何外部顺序。
            #   mono_map = {feature_code: {target_field_code: 1|-1}}（主进程从 field_dictionary 装配）。
            mono_map = (schema.get('monotonic') or {}) if isinstance(schema, dict) else {}
            _mono_supported = _model_type in ('xgboost', 'lightgbm')  # rf/GP 不支持→忽略并在版本日志注明
            target_mono = {}          # target -> tuple(int)（仅含非零方向的目标才入表）
            target_mono_count = {}    # target -> 非零约束数
            for _t in label_cols:
                _tup = tuple(
                    (1 if mono_map.get(fc, {}).get(_t, 0) == 1
                     else -1 if mono_map.get(fc, {}).get(_t, 0) == -1
                     else 0)
                    for fc in feature_cols
                )
                _nz = sum(1 for v in _tup if v != 0)
                if _nz > 0:
                    target_mono[_t] = _tup
                    target_mono_count[_t] = _nz
            total_mono_constraints = sum(target_mono_count.values())

            # ── P6-3 超参轻量搜索：开关读取 + 结果容器（按目标填充，搜索关闭/不适用时保持为空）──
            hyperparam_search_enabled = bool(schema.get('hyperparam_search', True))
            chosen_hyperparams = {}    # target -> {max_depth/eta/min_child_weight/subsample/colsample_bytree}
            hyperparam_search_info = {}  # target -> {chosen, cv_mae, n_trials, elapsed_s}

            # ── P6-5 灰箱混合建模：物理基线配置 {target: {type, features}} ──
            # 启用的目标：先拟合基线，ML 改为拟合残差 y−baseline(X)，预测时再加回。
            baseline_specs = (schema.get('baselines') or {}) if isinstance(schema, dict) else {}
            target_baselines = {}      # target -> 已拟合基线字典（仅成功拟合的目标入表）

            # ── P6-4 K-Means 分群改造：簇子模型开关读取（默认 False）──
            # False（默认）：_cluster_id 作为序数特征加入全量模型（防小样本退化）
            # True：保留 ADV-4 旧版簇子模型路径（样本 >1500 时可人工开启）
            cluster_submodels_enabled = bool(schema.get('cluster_submodels_enabled', False))

            def _xgb_params_for(target):
                """返回某目标的 XGBoost 参数（P6-3 超参覆盖 + 按 feature_cols 对齐的单调约束元组）。"""
                p = dict(xgb_base_params)
                if target in chosen_hyperparams:
                    p.update(chosen_hyperparams[target])
                if target in target_mono:
                    p['monotone_constraints'] = target_mono[target]
                return p

            def _lgb_mono_for(target):
                """返回某目标的 LightGBM monotone_constraints 列表（无约束返回 None）。"""
                return list(target_mono[target]) if target in target_mono else None

            if total_mono_constraints > 0:
                print(f'[ML] P6-2 单调约束：{len(target_mono)} 个目标共 {total_mono_constraints} 项'
                      + ('' if _mono_supported else f'（当前算法 {_model_type} 不支持，将忽略）'))

            # ── 3.5 ADV-4: K-Means 工况分群（≥ KMEANS_MIN_SAMPLES 样本启用）──
            cluster_models_new = {}
            cluster_centers_new = None
            cluster_labels_arr = None
            n_clusters_new = 0
            cluster_sample_counts_new = []
            if len(df) >= self.KMEANS_MIN_SAMPLES:
                try:
                    from sklearn.cluster import KMeans as _KMeans
                    self._set_progress(28, f'ADV-4 K-Means 自适应分群（样本量={len(df)}）…')
                    os.makedirs(self.CLUSTER_DIR, exist_ok=True)

                    # 肘部法则自动选 K（范围 3-8，上限 sqrt(N/30)）
                    k_max = min(8, max(3, int((len(df) / 30) ** 0.5)))
                    k_range = list(range(3, k_max + 1))
                    inertias = []
                    for k in k_range:
                        km_test = _KMeans(n_clusters=k, random_state=42, n_init=5, max_iter=100)
                        km_test.fit(X_scaled)
                        inertias.append(km_test.inertia_)

                    # 找到边际收益 < 15% 的拐点
                    best_k = k_range[0]
                    for idx in range(1, len(inertias)):
                        if inertias[0] < 1e-9:
                            break
                        reduction = (inertias[idx - 1] - inertias[idx]) / inertias[0]
                        if reduction < 0.15:
                            break
                        best_k = k_range[idx]

                    # 最终 K-Means 拟合
                    kmeans = _KMeans(n_clusters=best_k, random_state=42, n_init=10, max_iter=300)
                    cluster_labels_arr = kmeans.fit_predict(X_scaled)
                    cluster_centers_new = kmeans.cluster_centers_.tolist()
                    n_clusters_new = best_k

                    # P6-4：簇子模型训练默认关闭（cluster_submodels_enabled=False）——
                    # cluster_sample_counts_new 仍对全部簇采集（/cluster_info 展示用），
                    # 但子模型训练循环体仅在显式开启时执行（样本 >1500 时可人工开启）。
                    if cluster_submodels_enabled:
                        self._set_progress(35, f'ADV-4 为 {best_k} 个工况簇分别训练子模型…')
                    else:
                        self._set_progress(35, f'P6-4 已识别 {best_k} 个工况簇，将作为序数特征加入全量模型…')
                    for c in range(best_k):
                        mask = cluster_labels_arr == c
                        n_c = int(mask.sum())
                        cluster_sample_counts_new.append(n_c)
                        if not cluster_submodels_enabled:
                            continue
                        if n_c < 10:
                            print(f'[ML] ADV-4 簇 {c} 样本量不足 ({n_c} < 10)，跳过子模型')
                            continue
                        X_c = X_scaled[mask]
                        cluster_models_new[c] = {}
                        for target in label_cols:
                            y_c = df[target].values.astype(np.float32)[mask]
                            valid_c = ~np.isnan(y_c)
                            if valid_c.sum() < 5:
                                continue
                            w_c = sample_weights_raw[mask][valid_c] if sample_weights_raw is not None else None
                            dm_c = xgb.DMatrix(X_c[valid_c], label=y_c[valid_c], weight=w_c)
                            # P6-2：簇子模型恒用 xgb，按目标施加单调约束（feature_cols 顺序对齐）
                            m_c = xgb.train(_xgb_params_for(target), dm_c, num_boost_round=60, verbose_eval=False)
                            cluster_models_new[c][target] = m_c
                            # 持久化到 clusters/ 目录
                            joblib.dump(m_c, os.path.join(self.CLUSTER_DIR, f'c{c}_{target}.pkl'))

                    print(f'[ML] ADV-4 K-Means: {best_k} 簇，各簇样本量: {cluster_sample_counts_new}'
                          + ('（子模型已训练）' if cluster_submodels_enabled else '（子模型未训练，按 P6-4 走特征路径）'))
                except Exception as _e:
                    print(f'[ML] ADV-4 K-Means 分群失败，使用全局模型: {_e}')
                    cluster_models_new = {}
                    cluster_centers_new = None
                    cluster_labels_arr = None
                    n_clusters_new = 0
                    cluster_sample_counts_new = []

            # ── P6-4 默认路径（cluster_submodels_enabled=False）：_cluster_id 序数特征 ──
            # ⚠ 契约：必须在此处（K-Means 之后、section 4 训练 / OOD 训练之前）一次性追加，
            #   使训练矩阵 X_t（含 OOD fit）与 predict 侧 _append_cluster_feature() 维度严格一致。
            #   self._feature_cols（N 维）保持不变——scaler/PSI/drift/reverse_infer 均按
            #   self._feature_cols 寻址，_cluster_id 列不在其中，自动被各处忽略。
            cluster_feature_active = (cluster_labels_arr is not None) and (not cluster_submodels_enabled)
            if cluster_feature_active:
                X_scaled = np.hstack([X_scaled, cluster_labels_arr.reshape(-1, 1).astype(np.float32)])
                # target_mono 元组同步追加 0（_cluster_id 不参与单调约束，P6-2 契约：长度=特征维度）
                for _t in list(target_mono.keys()):
                    target_mono[_t] = target_mono[_t] + (0,)
                print(f'[ML] P6-4: _cluster_id 序数特征已加入（{n_clusters_new} 簇），'
                      f'训练特征维度 {len(feature_cols)} -> {X_scaled.shape[1]}')

            # ── 4. 逐目标训练（K-Fold CV 评估 + 全量最终模型 + 分位数模型）──
            models = {}
            q10_models = {}
            q90_models = {}
            calibration_residuals = {}
            metrics = {}
            gp_feature_importances = {}  # P6-7：GPR permutation importance，{target: {importances_mean, feature_cols}}
            n_targets = len(label_cols)

            # ── P6-6 链式多目标：开关 + 链序（按缺失率升序，少缺失先训）+ OOF 容器 ──
            # ⚠ 防泄漏铁律：链特征用的是前序目标的 out-of-fold CV 预测（折外预测），
            #   绝不能用 in-sample 预测——否则后续目标会"看到答案"，CV 指标虚高、上线崩盘。
            chained_targets_enabled = bool(schema.get('chained_targets', False))
            chain_oof = {}          # target -> np.array(len(df))，完整空间 OOF 预测（无效行 NaN）
            chain_cols_for = {}     # target -> [其实际使用的前序链特征目标名（仅成功训练的）]
            _chain_done = []        # 已成功训练的目标（链序），后续目标取其为链特征
            if chained_targets_enabled:
                _miss = {}
                for _t in label_cols:
                    _yv = df[_t].values.astype(np.float32)
                    _miss[_t] = float(np.isnan(_yv).mean())
                _train_order = sorted(label_cols, key=lambda c: (_miss[c], label_cols.index(c)))
                print(f'[ML] P6-6 链式多目标已启用，链序（缺失率升序）= {_train_order}')
            else:
                _train_order = list(label_cols)

            for i, target in enumerate(_train_order):
                y = df[target].values.astype(np.float32)
                valid_mask = ~np.isnan(y)
                n_valid = int(valid_mask.sum())
                if n_valid < 5:
                    continue

                X_t = X_scaled[valid_mask]
                y_t = y[valid_mask]
                # ── P6-6 链式多目标：追加前序目标的 OOF 预测列（防泄漏，列名 __chain_{target}）──
                # ⚠ 契约：追加顺序 = _chain_cols_used（chain_order 前缀，仅含已成功训练的前序目标），
                #   与预测/SHAP/反推侧 _chain_cols_for[target] 严格一致。
                _chain_cols_used = []
                _oof_this = None
                if chained_targets_enabled:
                    _chain_cols_used = list(_chain_done)   # 前序已训练目标
                    if _chain_cols_used:
                        _cm = np.zeros((n_valid, len(_chain_cols_used)), dtype=np.float32)
                        for _ci, _et in enumerate(_chain_cols_used):
                            _col = chain_oof[_et][valid_mask]            # 该目标有效行上的前序 OOF
                            _vv = _col[~np.isnan(_col)]
                            _med = float(np.median(_vv)) if _vv.size else 0.0  # 前序无值的行用中位数填充
                            _cm[:, _ci] = np.where(np.isnan(_col), _med, _col)
                        X_t = np.hstack([X_t, _cm]).astype(np.float32)
                        # P6-2 契约：单调约束元组追加 0（链特征不参与单调约束）
                        if target in target_mono:
                            target_mono[target] = target_mono[target] + (0,) * len(_chain_cols_used)
                    _oof_this = np.full(n_valid, np.nan, dtype=np.float32)   # 本目标 OOF 累积器
                # ── P6-5 灰箱：若该目标配置物理基线，拟合基线 → 训练改为拟合残差 ──
                # _y_eval_t 保留真值（CV/holdout/conformal 用 ŷ=baseline+残差 对照真值）；
                # _base_t 为各样本基线值（无基线时全 0），y_t 改写为残差。
                _y_eval_t = y_t
                _base_t = np.zeros(n_valid, dtype=np.float32)
                if target in baseline_specs:
                    _bl = _baselines.fit_baseline(np, baseline_specs[target], feature_cols, X_raw[valid_mask], y_t)
                    if _bl is not None:
                        target_baselines[target] = _bl
                        _base_t = _baselines.eval_baseline_batch(np, _bl, feature_cols, X_raw[valid_mask]).astype(np.float32)
                        y_t = (y_t - _base_t).astype(np.float32)   # 残差成为训练目标
                # G1：PLS 成分数（CV 自动选 2~min(10, n/5, 特征数)）
                _pls_ncomp = _select_pls_components(np, PLSRegression, KFold, mae_fn, X_t, y_t) if _model_type == 'pls' else None
                self._set_progress(25 + int(55 * i / n_targets),
                                   f'[{_model_type}] 训练目标 [{i+1}/{n_targets}]: {target}（{n_valid} 样本）'
                                   + (f'，PLS 成分 {_pls_ncomp}' if _pls_ncomp else ''))
                # P6-7：小样本提示（n<150 且非 GPR 时建议切换算法）
                if n_valid < 150 and _model_type != 'gaussian_process':
                    print(f'[ML] P6-7 提示：目标 {target} 样本量 {n_valid} < 150，'
                          f'可考虑在指标角色配置中切换为 gaussian_process 算法以获得更好的小样本性能')

                # ── K-Fold CV 评估（算法无关）──
                n_folds = min(5, max(2, n_valid // 3))
                cv_maes, cv_r2s = [], []
                if KFold and n_valid >= 10:
                    kf = KFold(n_splits=n_folds, shuffle=True, random_state=42)

                    # ── P6-3：超参轻量搜索（仅 xgboost，样本 > 50，hyperparam_search 默认开）──
                    if _model_type == 'xgboost' and hyperparam_search_enabled and n_valid > 50:
                        try:
                            _ov, _best_mae, _n_eval, _elapsed = _search_xgb_hyperparams(
                                np, xgb, X_t, y_t, kf, mae_fn, xgb_base_params,
                                mono_constraints=target_mono.get(target),
                                n_trials=30, time_budget_s=60.0, seed=42,
                            )
                            if _ov:
                                chosen_hyperparams[target] = _ov
                                hyperparam_search_info[target] = {
                                    'chosen': _ov, 'cv_mae': round(_best_mae, 4),
                                    'n_trials': _n_eval, 'elapsed_s': round(_elapsed, 1),
                                }
                                print(f'[ML] P6-3 超参搜索[{target}]: {_ov}'
                                      f'（CV-MAE={round(_best_mae, 4)}, {_n_eval} 组, {round(_elapsed, 1)}s）')
                        except Exception as _se:
                            print(f'[ML] P6-3 超参搜索[{target}]失败（跳过，使用默认参数）: {_se}')

                    for tr_idx, vl_idx in kf.split(X_t):
                        if _model_type == 'xgboost':
                            _dtr = xgb.DMatrix(X_t[tr_idx], label=y_t[tr_idx])
                            _dvl = xgb.DMatrix(X_t[vl_idx], label=y_t[vl_idx])
                            # P6-2：CV 折也施加约束，使 CV-R² 如实反映"约束 vs 数据"匹配度（验收依据）
                            _b = xgb.train(_xgb_params_for(target), _dtr, num_boost_round=200,
                                           evals=[(_dtr, 'tr'), (_dvl, 'vl')],
                                           early_stopping_rounds=20, verbose_eval=False)
                            _p = _b.predict(_dvl)
                        elif _model_type == 'random_forest':
                            _b = RandomForestRegressor(n_estimators=100, max_depth=8, random_state=42, n_jobs=-1)
                            _b.fit(X_t[tr_idx], y_t[tr_idx])
                            _p = _b.predict(X_t[vl_idx])
                        elif _model_type == 'lightgbm':
                            _b = lgb.LGBMRegressor(n_estimators=200, max_depth=4, learning_rate=0.1,
                                                    subsample=0.8, colsample_bytree=0.8, random_state=42, verbose=-1,
                                                    monotone_constraints=_lgb_mono_for(target))
                            _b.fit(X_t[tr_idx], y_t[tr_idx])
                            _p = _b.predict(X_t[vl_idx])
                        elif _model_type == 'pls':
                            _k = min(_pls_ncomp or 2, max(1, len(tr_idx) - 1))
                            _b = PLSRegression(n_components=max(1, _k))
                            _b.fit(X_t[tr_idx], y_t[tr_idx])
                            _p = np.asarray(_b.predict(X_t[vl_idx])).ravel()
                        elif _model_type == 'gaussian_process':
                            # P6-7：GPR CV 折（n_restarts_optimizer=3 兼顾速度与精度）
                            _b = GaussianProcessRegressor(
                                kernel=ConstantKernel(1.0) * RBF(length_scale=1.0) + WhiteKernel(noise_level=0.1),
                                normalize_y=True, random_state=42, n_restarts_optimizer=3,
                            )
                            _b.fit(X_t[tr_idx], y_t[tr_idx])
                            _p = _b.predict(X_t[vl_idx])
                        else:
                            break
                        # P6-5：残差预测 + 基线 = 完整预测，对照真值算 CV 指标（无基线时 _base_t=0）
                        _p_full = _p + _base_t[vl_idx]
                        # P6-6：折外预测累积为本目标 OOF（供后续链目标作为防泄漏特征）
                        if _oof_this is not None:
                            _oof_this[vl_idx] = _p_full
                        cv_maes.append(float(mae_fn(_y_eval_t[vl_idx], _p_full)))
                        cv_r2s.append(float(r2_fn(_y_eval_t[vl_idx], _p_full)))
                    if cv_maes:
                        metrics[target] = {
                            'mae': round(float(np.mean(cv_maes)), 4),
                            'mae_std': round(float(np.std(cv_maes)), 4),
                            'r2':  round(float(np.mean(cv_r2s)), 4),
                            'r2_std': round(float(np.std(cv_r2s)), 4),
                            'samples': n_valid, 'cv_folds': n_folds,
                            'model_type': _model_type,
                        }
                if target not in metrics:
                    split = max(1, int(n_valid * 0.2))
                    if _model_type == 'xgboost':
                        _dtr = xgb.DMatrix(X_t[:-split], label=y_t[:-split])
                        _dvl = xgb.DMatrix(X_t[-split:], label=y_t[-split:])
                        _b2 = xgb.train(_xgb_params_for(target), _dtr, num_boost_round=100,
                                        evals=[(_dtr, 'tr'), (_dvl, 'vl')],
                                        early_stopping_rounds=15, verbose_eval=False)
                        _p2 = _b2.predict(_dvl)
                    elif _model_type == 'random_forest':
                        _b2 = RandomForestRegressor(n_estimators=100, random_state=42, n_jobs=-1)
                        _b2.fit(X_t[:-split], y_t[:-split])
                        _p2 = _b2.predict(X_t[-split:])
                    elif _model_type == 'pls':
                        _k = min(_pls_ncomp or 2, max(1, (n_valid - split) - 1))
                        _b2 = PLSRegression(n_components=max(1, _k))
                        _b2.fit(X_t[:-split], y_t[:-split])
                        _p2 = np.asarray(_b2.predict(X_t[-split:])).ravel()
                    elif _model_type == 'gaussian_process':
                        # P6-7：GPR holdout 回退（样本不足 KFold 时）
                        _b2 = GaussianProcessRegressor(
                            kernel=ConstantKernel(1.0) * RBF(length_scale=1.0) + WhiteKernel(noise_level=0.1),
                            normalize_y=True, random_state=42, n_restarts_optimizer=3,
                        )
                        _b2.fit(X_t[:-split], y_t[:-split])
                        _p2 = _b2.predict(X_t[-split:])
                    else:
                        _b2 = lgb.LGBMRegressor(n_estimators=100, random_state=42, verbose=-1,
                                                monotone_constraints=_lgb_mono_for(target))
                        _b2.fit(X_t[:-split], y_t[:-split])
                        _p2 = _b2.predict(X_t[-split:])
                    metrics[target] = {
                        'mae': round(float(mae_fn(_y_eval_t[-split:], _p2 + _base_t[-split:])), 4), 'mae_std': 0.0,
                        'r2':  round(float(r2_fn(_y_eval_t[-split:],  _p2 + _base_t[-split:])), 4), 'r2_std': 0.0,
                        'samples': n_valid, 'cv_folds': 1, 'model_type': _model_type,
                    }

                # ── 全量最终主模型 ──
                if _model_type == 'xgboost':
                    # P2-T9: 样本权重分层（有效掩码下的权重子集）
                    _w_all = sample_weights_raw[valid_mask] if sample_weights_raw is not None else None
                    dtrain_all = xgb.DMatrix(X_t, label=y_t, weight=_w_all)
                    # P6-2：持久化的全量主模型施加单调约束（预测路径以此为准）
                    booster = xgb.train(_xgb_params_for(target), dtrain_all, num_boost_round=200, verbose_eval=False)
                    # 分位数模型（仅 XGBoost 支持 quantileerror）——同施约束保持区间单调一致
                    for q_alpha, q_label, q_dict in [(0.1, 'q10', q10_models), (0.9, 'q90', q90_models)]:
                        try:
                            q_params = {**_xgb_params_for(target), 'objective': 'reg:quantileerror',
                                        'quantile_alpha': q_alpha, 'eval_metric': 'quantile'}
                            q_dict[target] = xgb.train(q_params, dtrain_all, num_boost_round=200, verbose_eval=False)
                        except Exception as qe:
                            print(f'[ML] 分位数模型跳过 ({q_label}/{target}): {qe}')
                    # Conformal calibration
                    cal_n = max(3, int(n_valid * 0.2))
                    d_cal = xgb.DMatrix(X_t[-cal_n:])
                    p_cal = booster.predict(d_cal)
                elif _model_type == 'random_forest':
                    booster = RandomForestRegressor(n_estimators=200, max_depth=8, random_state=42, n_jobs=-1)
                    booster.fit(X_t, y_t)
                    cal_n = max(3, int(n_valid * 0.2))
                    p_cal = booster.predict(X_t[-cal_n:])
                elif _model_type == 'pls':
                    # G1：全量 PLS 主模型（成分数 CV 选定，≤样本-1）
                    _k = min(_pls_ncomp or 2, max(1, n_valid - 1))
                    booster = PLSRegression(n_components=max(1, _k))
                    booster.fit(X_t, y_t)
                    cal_n = max(3, int(n_valid * 0.2))
                    p_cal = np.asarray(booster.predict(X_t[-cal_n:])).ravel()
                elif _model_type == 'gaussian_process':
                    # P6-7：全量 GPR 主模型（n_restarts_optimizer=5 更充分优化核超参）
                    booster = GaussianProcessRegressor(
                        kernel=ConstantKernel(1.0) * RBF(length_scale=1.0) + WhiteKernel(noise_level=0.1),
                        normalize_y=True, random_state=42, n_restarts_optimizer=5,
                    )
                    booster.fit(X_t, y_t)
                    # GPR σ 直接生成预测区间，无需分位数子模型（q10/q90_models 保持空）
                    cal_n = max(3, int(n_valid * 0.2))
                    p_cal = booster.predict(X_t[-cal_n:])
                    # P6-7：permutation importance 替代 SHAP（GPR 不支持 TreeSHAP）
                    try:
                        from sklearn.inspection import permutation_importance as _pi_fn
                        _pi_result = _pi_fn(booster, X_t, y_t, n_repeats=5, random_state=42)
                        gp_feature_importances[target] = {
                            'importances_mean': _pi_result.importances_mean.tolist(),
                            'feature_cols': list(feature_cols),
                        }
                    except Exception as _pie:
                        print(f'[ML] P6-7 GPR permutation importance 计算失败（{target}）: {_pie}')
                else:  # lightgbm
                    booster = lgb.LGBMRegressor(n_estimators=200, max_depth=4, learning_rate=0.1,
                                                subsample=0.8, colsample_bytree=0.8, random_state=42, verbose=-1,
                                                monotone_constraints=_lgb_mono_for(target))
                    booster.fit(X_t, y_t)
                    cal_n = max(3, int(n_valid * 0.2))
                    p_cal = booster.predict(X_t[-cal_n:])

                models[target] = booster
                # Conformal prediction 校准残差（算法无关）；P6-5：用完整预测(残差+基线)对照真值
                calibration_residuals[target] = sorted(
                    [abs(float(_y_eval_t[-cal_n + j]) - float(p_cal[j] + _base_t[-cal_n + j])) for j in range(cal_n)])

                # ── P6-6 链式：固化本目标 OOF（完整空间）+ 登记链特征列，供后续目标使用 ──
                if chained_targets_enabled:
                    _oof_full = np.full(len(df), np.nan, dtype=np.float32)
                    if _oof_this is not None and bool(np.any(~np.isnan(_oof_this))):
                        # KFold 折外预测覆盖全部有效行
                        _oof_full[valid_mask] = _oof_this
                    else:
                        # 小样本（n<10）未跑 CV：用全量模型预测填充（轻微泄漏，小样本可接受，已注明）
                        try:
                            _fp = np.asarray(_predict_model(booster, X_t, _model_type, xgb), dtype=np.float32)
                            _oof_full[valid_mask] = _fp + _base_t
                        except Exception as _oe:
                            print(f'[ML] P6-6 OOF 回退填充失败（{target}）: {_oe}')
                    chain_oof[target] = _oof_full
                    chain_cols_for[target] = _chain_cols_used
                    _chain_done.append(target)

            if not models:
                raise ValueError('所有目标训练失败，请检查数据质量')

            # ── P6-2 专家校验闸：数据隐含单调方向 vs 专家约束方向冲突告警 ──
            # 约束错了比没有约束更糟——若数据强烈表现为相反方向，必须显式告警让专家复核。
            monotonic_warnings = []
            try:
                _GATE_RHO = 0.3      # Spearman 强度阈值（弱于此不告警，避免噪声误报）
                _GATE_MIN_N = 20     # 样本下限（小样本秩相关不稳，不告警）
                for _t, _tup in target_mono.items():
                    if _t not in models:
                        continue
                    _yv = df[_t].values.astype(np.float32)
                    _vm = ~np.isnan(_yv)
                    if int(_vm.sum()) < _GATE_MIN_N:
                        continue
                    _yvalid = _yv[_vm]
                    for _fi, _dir in enumerate(_tup):
                        if _dir == 0:
                            continue
                        _rho, _n = _spearman_rho(np, X_scaled[_vm, _fi], _yvalid)
                        # 数据方向与约束方向显著相反（rho 与 dir 异号且强度达阈值）
                        if _n >= _GATE_MIN_N and abs(_rho) >= _GATE_RHO and (_rho > 0) != (_dir > 0):
                            _arrow = '正向' if _dir > 0 else '负向'
                            monotonic_warnings.append(
                                f'约束[{feature_cols[_fi]} → {_t} {_arrow}]与数据表现冲突'
                                f'（Spearman={round(_rho, 2)}，方向相反），请复核工艺知识或数据质量'
                            )
            except Exception as _ge:
                print(f'[ML] P6-2 单调约束校验闸异常（跳过）: {_ge}')
            for _w in monotonic_warnings:
                print(f'[ML] ⚠ P6-2 {_w}')

            # ── 4.5 训练 OOD 异常检测器 (IsolationForest) ──
            self._set_progress(85, '训练 OOD 异常检测器…')
            ood_detector = None
            try:
                IsolationForest = self._ml_modules.get('IsolationForest')
                if IsolationForest is not None:
                    ood_detector = IsolationForest(
                        n_estimators=100,
                        contamination=0.05,
                        random_state=42,
                        n_jobs=-1,
                    )
                    ood_detector.fit(X_scaled)
            except Exception as ood_err:
                print(f'[ML] OOD 检测器训练失败（跳过）: {ood_err}')
                ood_detector = None

            # ── 4.6 G1 MSPC：在 N 维基础特征上拟合 PCA T²/SPE 控制限（model_type 无关）──
            self._set_progress(87, '拟合 MSPC 多变量控制限…')
            mspc_model = _mspc_fit(np, _X_base_scaled, var_keep=0.90, sp_stats=sp_stats)
            if mspc_model is not None:
                mspc_model['feature_cols'] = list(feature_cols)  # 贡献图变量名映射
                print(f'[ML] G1 MSPC 已拟合：{mspc_model["n_components"]} 主成分'
                      f'（解释 {mspc_model["var_explained"]*100:.0f}% 方差）')

            # ── 5. 持久化 ──
            self._set_progress(88, '保存模型文件…')
            for target, b in models.items():
                joblib.dump(b, self.MODEL_FILE_PREFIX + target + '.pkl')
            for target, b in q10_models.items():
                joblib.dump(b, self.MODEL_FILE_PREFIX + target + '_q10.pkl')
            for target, b in q90_models.items():
                joblib.dump(b, self.MODEL_FILE_PREFIX + target + '_q90.pkl')
            joblib.dump(scaler, self.SCALER_FILE)
            if ood_detector is not None:
                try:
                    joblib.dump(ood_detector, self.OOD_DETECTOR_FILE)
                except Exception as e:
                    print(f'[ML] OOD 检测器保存失败: {e}')

            avg_r2 = round(sum(m['r2'] for m in metrics.values()) / len(metrics), 4)
            meta = {
                'feature_cols': feature_cols,
                'target_cols': list(models.keys()),
                'metrics': metrics,
                'sample_count': len(df),
                'trained_at': _now_iso(),
                'feature_medians': feature_medians,
                'psi_ref_stats': psi_ref_stats,
                'calibration_residuals': calibration_residuals,
                'model_type': _model_type,
                # ADV-4: 簇信息（可选，无分群时 null）
                'kmeans_info': {
                    'n_clusters': n_clusters_new,
                    'cluster_centers': cluster_centers_new,
                    'cluster_sample_counts': cluster_sample_counts_new,
                    'cluster_feature_active': cluster_feature_active,  # P6-4: _cluster_id 是否已作为序数特征训练
                } if cluster_centers_new is not None else None,
                # P6-4: 簇子模型开关状态（独立于 kmeans_info，分群失败时仍需恢复该开关）
                'cluster_submodels_enabled': cluster_submodels_enabled,
                # P6-2：单调约束信息（无约束时 null）
                'monotonic_info': {
                    'total_constraints': total_mono_constraints,
                    'constrained_targets': target_mono_count,      # {target: 非零约束数}
                    'supported': _mono_supported,
                    'ignored_model_type': (None if _mono_supported else _model_type),
                    'warnings': monotonic_warnings,
                } if total_mono_constraints > 0 else None,
                # P6-3：超参轻量搜索（开关状态 + 各目标最优超参覆盖 + 搜索过程信息）
                'hyperparam_search_enabled': hyperparam_search_enabled,
                'chosen_params': chosen_hyperparams,
                'hyperparam_search_info': hyperparam_search_info,
                # G1：MSPC 多变量控制限（载荷/特征值/T²/SPE 限，无则 null）
                'mspc_info': mspc_model,
                # P6-5：灰箱物理基线（系数/形式可审计，无则空 dict）
                'baselines': target_baselines,
                # P6-7：GPR permutation importance（GPR 算法时各目标特征重要性，其余算法为空 dict）
                'gp_feature_importances': gp_feature_importances,
                # P6-6：链式多目标（链序 + 各目标使用的前序链特征列），未启用时 None
                'chained_info': ({
                    'enabled': True,
                    'chain_order': list(_chain_done),
                    'chain_cols_for': {t: list(chain_cols_for.get(t, [])) for t in _chain_done},
                } if chained_targets_enabled and _chain_done else None),
            }
            with open(self.META_FILE, 'w', encoding='utf-8') as f:
                json.dump(meta, f, ensure_ascii=False, indent=2)

            # ── 6. 更新内存状态 + 版本日志 ──
            with self._lock:
                self._models       = models
                self._q10_models   = q10_models
                self._q90_models   = q90_models
                self._scaler       = scaler
                self._feature_cols = feature_cols
                self._target_cols  = list(models.keys())
                self._last_metrics = metrics
                self._feature_medians     = feature_medians
                self._training_ref_stats  = psi_ref_stats
                self._calibration_residuals = calibration_residuals
                self._model_type = _model_type
                if ood_detector is not None:
                    self._ood_detector = ood_detector
                self._mspc = mspc_model  # G1：MSPC 控制限（None=未拟合）
                self._baselines = target_baselines  # P6-5：灰箱物理基线
                # ADV-4: 更新簇状态
                if cluster_centers_new is not None:
                    self._cluster_centers = cluster_centers_new
                    self._cluster_models = cluster_models_new
                    self._n_clusters = n_clusters_new
                    self._cluster_sample_counts = cluster_sample_counts_new
                else:
                    self._cluster_centers = None
                    self._cluster_models = {}
                    self._n_clusters = 0
                    self._cluster_sample_counts = []
                # P6-4: 更新分群特征/子模型开关状态
                self._cluster_feature_active = cluster_feature_active
                self._cluster_submodels_enabled = cluster_submodels_enabled
                self._gp_feature_importances = gp_feature_importances  # P6-7：GPR permutation importance
                # P6-6：链式多目标状态（预测/SHAP/反推按此链序与列定义推断）
                if chained_targets_enabled and _chain_done:
                    self._chained_enabled = True
                    self._chain_order = list(_chain_done)
                    self._chain_cols_for = {t: list(chain_cols_for.get(t, [])) for t in _chain_done}
                else:
                    self._chained_enabled = False
                    self._chain_order = []
                    self._chain_cols_for = {}
                self._status   = self.STATUS_DONE
                self._progress = 100
                self._message  = (f'[{_model_type}] 训练完成，{len(models)} 个目标，'
                                  f'CV-R²={avg_r2}（±{round(sum(m.get("r2_std",0) for m in metrics.values())/len(metrics),3)}）'
                                  + (f'，{n_clusters_new} 个工况簇' if n_clusters_new > 0 else ''))
                # P6-2：训练消息附加单调约束生效情况
                if total_mono_constraints > 0:
                    if _mono_supported:
                        self._message += f'，单调约束 {total_mono_constraints} 项'
                        if monotonic_warnings:
                            self._message += f'（⚠{len(monotonic_warnings)} 项与数据冲突）'
                    else:
                        self._message += f'，单调约束 {total_mono_constraints} 项（当前算法 {_model_type} 不支持，已忽略）'
                # P6-3：训练消息附加超参搜索生效情况
                if chosen_hyperparams:
                    self._message += f'，{len(chosen_hyperparams)} 个目标超参已优化'
                # P6-6：训练消息附加链式多目标生效情况
                if chained_targets_enabled and _chain_done:
                    self._message += f'，链式多目标（链序 {len(_chain_done)} 项）'
                # 提示用户：已配置的 Schema 与本数据列不匹配，本次按数据自动检测训练（Schema 未改动）
                if _schema_fell_back:
                    self._message += '（⚠ 已配置的「指标 Schema」与本数据列不匹配，本次已按数据列自动检测训练；如需改用该 Schema，请用与其字段一致的数据）'
                _vid = len(self._version_log) + 1
                version_entry = {
                    'version_id': _vid,
                    'trained_at': _now_iso(),
                    'source': source,
                    'sample_count': len(df),
                    'target_count': len(models),
                    'avg_r2': avg_r2,
                    'model_type': _model_type,
                    'n_clusters': n_clusters_new,  # ADV-4
                    'cluster_feature_active': cluster_feature_active,  # P6-4
                    # P6-2：单调约束（生效项数 / 涉及目标数 / 冲突告警 / 是否因算法不支持被忽略）
                    'monotonic_constraints': total_mono_constraints,
                    'monotonic_targets': len(target_mono_count),
                    'monotonic_warnings': monotonic_warnings,
                    'monotonic_ignored': (not _mono_supported) and total_mono_constraints > 0,
                    # P6-3：超参轻量搜索（开关状态 + 各目标最优超参覆盖）
                    'hyperparam_search_enabled': hyperparam_search_enabled,
                    'chosen_params': chosen_hyperparams,
                    # P6-8：数据池哈希（可复现性审计）
                    'pool_sha256': _pool_sha256,
                    # G1：MSPC 主成分数（无则 0）
                    'mspc_components': (mspc_model['n_components'] if mspc_model else 0),
                    # P6-5：启用灰箱基线的目标数 + 各目标基线类型（可审计）
                    'baseline_targets': len(target_baselines),
                    'baselines': {t: {'type': b.get('type'), 'features': b.get('features', [])} for t, b in target_baselines.items()},
                    # P6-6：链式多目标（链序，未启用时空）
                    'chained_targets': bool(chained_targets_enabled and _chain_done),
                    'chain_order': list(_chain_done) if (chained_targets_enabled and _chain_done) else [],
                }
                self._version_log.append(version_entry)
                if len(self._version_log) > 20:
                    self._version_log = self._version_log[-20:]
                # 持久化训练版本历史：ML 服务重启后不再丢失（仿 _save_data_pool）
                self._save_version_log()
                # P6-8：写训练集版本快照文件（轻量化，只含 ID/哈希/特征列/标签列/超参）
                try:
                    os.makedirs(self.VERSION_SNAPSHOTS_DIR, exist_ok=True)
                    _snap = {
                        'version_id': _vid,
                        'trained_at': version_entry['trained_at'],
                        'source': source,
                        'pool_sha256': _pool_sha256,
                        'sample_count': len(df),
                        'sample_ids': _snap_sample_ids,
                        'feature_cols': list(feature_cols),
                        'label_cols': list(label_cols),
                        'chosen_params': chosen_hyperparams,
                        'schema': {k: v for k, v in (schema or {}).items()
                                   if k in ('model_type', 'hyperparam_search',
                                            'cluster_submodels_enabled', 'chained_targets')},
                        'chain_order': list(_chain_done) if (chained_targets_enabled and _chain_done) else [],
                    }
                    _snap_path = os.path.join(self.VERSION_SNAPSHOTS_DIR, f'{_vid}.json')
                    with open(_snap_path, 'w', encoding='utf-8') as _sf:
                        json.dump(_snap, _sf, ensure_ascii=False, indent=2)
                except Exception as _se:
                    print(f'[ML] P6-8 写快照文件失败（不影响训练）: {_se}')

            # 五.6 修复：数据池持久化不得只限 json_samples 源。
            # excel / 种子文件等源训练时 _data_pool 已在加载阶段被填充（见 _load_excel 末尾
            # self._data_pool.extend(pool_records)），但此前仅 json_samples 落盘，导致 excel/种子
            # 训练后一旦重启 ML 服务，data_pool.json 缺失 → sample_count=0 → 工况分群/机理发现/
            # 主动采样等"按样本量解锁"的功能被误锁（用户现象：训练当时解锁、重启后又锁）。
            # 改为无条件持久化当前内存数据池（写盘幂等，内容恒为本次训练实际使用的样本）。
            self._save_data_pool()

            print(f'[ML] 训练完成: {list(models.keys())} 样本={len(df)} CV-R²={avg_r2}')

        except Exception as e:
            print(f'[ML Training] 失败: {e}')
            traceback.print_exc()
            with self._lock:
                self._status  = self.STATUS_FAILED
                self._message = f'训练失败: {e}'

    # ── Excel 加载 ────────────────────────────

    def _parse_excel_df(self, file_path: str, pd):
        """
        纯解析样本 Excel（【无副作用】——不写数据池；供 _load_excel 与 validate_excel 共用）：
          Row 0 = 英文字段名（header）
          Row 1 = 中文标签（跳过）
          Row 2 = 格式提示（跳过）
          Row 3+ = 数据
        返回 (df, report)；report 含列匹配诊断与 df 内的特征/标签列名，供校验做行级判定。
        """
        try:
            # 读取所有行，用第 0 行作为列名
            df_raw = pd.read_excel(file_path, header=0, skiprows=[1, 2])
            df_raw.columns = [str(c).strip() for c in df_raw.columns]

            # ── #4：期望列按 schema 感知（有 _schema_override 用其列，否则针状焦硬编码）──
            # 与 export_template 同源，保证「动态模板导出→填数→导入」表头按工艺对齐。
            # ⚠ Excel 自描述优先：仅当 schema 列与本 Excel 表头确有交集时才采用 schema；
            #   否则（如用「字段字典 schema」去训练「内置/导出模板 Excel」，两套列名不同）
            #   回退用模板固定列，避免 schema 列与表头全不匹配导致后续 0 特征。
            _ov = self._schema_override or {}
            _ov_feats = list(_ov.get('feature_cols') or [])
            _ov_labels = list(_ov.get('label_cols') or [])
            _hdr = set(str(c).strip() for c in df_raw.columns)
            if (any(c in _hdr for c in _ov_feats)) or (any(c in _hdr for c in _ov_labels)):
                exp_features = _ov_feats or list(self.EXCEL_FEATURE_COLS)
                exp_labels = _ov_labels or list(self.EXCEL_LABEL_COLS)
            else:
                exp_features = list(self.EXCEL_FEATURE_COLS)
                exp_labels = list(self.EXCEL_LABEL_COLS)
            _n_feat_exp = len(exp_features)
            _n_all_exp = _n_feat_exp + len(exp_labels)

            # ── 列名匹配（三级容错策略）──────────────────────────────────────────
            # Level-1：精确匹配
            available_features = [c for c in exp_features if c in df_raw.columns]
            available_labels   = [c for c in exp_labels   if c in df_raw.columns]

            # Level-2：模糊匹配——对期望列中尚未命中的列，
            #   尝试去掉尾部 _数字 后缀再匹配（如 density_20 → density）。
            #   目的：兼容任务实际 field_code 命名（density）与 Excel 模板命名（density_20）
            #   之间的惯用差异，无需强制用户改表头。
            import re as _re
            col_set = set(df_raw.columns)
            rename_fuzzy: dict = {}   # Excel列名 → 标准列名
            matched_fuzzy_features = []
            for std in exp_features:
                if std in col_set:
                    continue  # 已精确命中，跳过
                stem = _re.sub(r'_\d+$', '', std)   # density_20 → density
                if stem != std and stem in col_set:
                    rename_fuzzy[stem] = std          # 将 Excel 列 'density' 重命名为 'density_20'
                    matched_fuzzy_features.append(std)
            matched_fuzzy_labels = []
            for std in exp_labels:
                if std in col_set:
                    continue
                stem = _re.sub(r'_\d+$', '', std)
                if stem != std and stem in col_set:
                    rename_fuzzy[stem] = std
                    matched_fuzzy_labels.append(std)
            if rename_fuzzy:
                df_raw = df_raw.rename(columns=rename_fuzzy)
                col_set = set(df_raw.columns)
                available_features = [c for c in exp_features if c in col_set]
                available_labels   = [c for c in exp_labels   if c in col_set]

            # Level-3：列名完全不匹配时按位置推断（最后兜底，按期望列数切分）
            if not available_features:
                numeric_cols = df_raw.select_dtypes(include='number').columns.tolist()
                available_features = numeric_cols[:_n_feat_exp]
                available_labels = numeric_cols[_n_feat_exp:_n_all_exp] if len(numeric_cols) > _n_feat_exp else []

            # ── 匹配报告（方便用户诊断契约问题）───────────────────────────────────
            missing_features = [c for c in exp_features if c not in col_set]
            missing_labels   = [c for c in exp_labels   if c not in col_set]
            fuzzy_applied = list(rename_fuzzy.values())
            if missing_features or missing_labels:
                print(f'[ML] Excel 列名匹配报告 — 精确命中特征: {available_features}, '
                      f'精确命中标签: {available_labels}, '
                      f'模糊匹配（去尾缀）: {fuzzy_applied}, '
                      f'未匹配特征（将被忽略）: {missing_features}, '
                      f'未匹配标签（将被忽略）: {missing_labels}')
                print(f'[ML] 提示: 如未匹配列较多，请检查 Excel 表头是否使用了以下期望名称（或其去掉_数字后缀的形式）:')
                print(f'  特征列期望: {exp_features}')
                print(f'  标签列期望: {exp_labels}')

            keep_cols = available_features + available_labels
            df = df_raw[keep_cols].copy()

            # 重命名到标准标签列名（仅位置兜底命中时需要；精确/模糊命中时 orig 已是标准名）
            rename_map = {}
            for i, orig in enumerate(available_labels):
                if i < len(exp_labels):
                    rename_map[orig] = exp_labels[i]
            df.rename(columns=rename_map, inplace=True)

            # 数值化，删除全空行
            df = df.apply(pd.to_numeric, errors='coerce')
            df.dropna(how='all', inplace=True)

            # df 内最终的特征/标签列名（标签已 rename 到标准名；特征保持原名）
            feat_cols_in_df = list(available_features)
            label_cols_in_df = [rename_map.get(c, c) for c in available_labels]
            report = {
                'feat_cols': feat_cols_in_df,
                'label_cols': label_cols_in_df,
                'missing_features': missing_features,
                'missing_labels': missing_labels,
                'fuzzy_applied': fuzzy_applied,
            }
            return df, report

        except Exception as e:
            raise ValueError(f'Excel 解析失败: {e}')

    def _load_excel(self, file_path: str, pd):
        """解析 Excel 并【写入数据池】（训练路径用）；解析逻辑复用 _parse_excel_df。"""
        df, _report = self._parse_excel_df(file_path, pd)
        with self._lock:
            self._data_pool.extend(df.to_dict(orient='records'))
        return df

    def validate_excel(self, file_path: str) -> dict:
        """
        训练前【只读】预检：解析 Excel（不写数据池），返回列匹配 + 行级有效性 + 与池内重复统计，
        供前端在真正训练前弹确认卡。任何缺列/无标签/全重复都不在此阻断，由用户看清后决定是否训。
        """
        if not self.check_ml_available():
            return {'ok': False, 'error': f'ML 依赖未安装: {self._ml_modules.get("error", "unknown")}'}
        if not os.path.exists(file_path):
            return {'ok': False, 'error': f'文件不存在: {file_path}'}
        try:
            pd = self._ml_modules['pd']
            df, report = self._parse_excel_df(file_path, pd)
            df = df.reset_index(drop=True)   # dropna 后索引可能不连续，重置以对齐回退 Series
            feat_cols = report['feat_cols']
            label_cols = report['label_cols']
            total = int(len(df))

            # 行级有效性：可训练 = 至少 1 个特征值 + 至少 1 个标签值（非 NaN）
            if total > 0 and feat_cols:
                feat_has = df[feat_cols].notna().any(axis=1)
            else:
                feat_has = pd.Series([False] * total)
            if total > 0 and label_cols:
                label_has = df[label_cols].notna().any(axis=1)
            else:
                label_has = pd.Series([False] * total)
            trainable_mask = (feat_has & label_has)
            trainable = int(trainable_mask.sum())
            missing_label_rows = int((~label_has).sum())
            missing_feature_rows = int((feat_has.eq(False) & label_has).sum())  # 有标签但无特征

            # 文件内重复（按特征+标签列签名）
            sig_cols = feat_cols + label_cols
            dup_in_file = int(df[sig_cols].duplicated().sum()) if (total > 0 and sig_cols) else 0

            # 与池内重复：按相同列签名比对当前数据池
            dup_in_pool = 0
            if total > 0 and sig_cols:
                def _sig(rec):
                    vals = []
                    for c in sig_cols:
                        v = rec.get(c, None)
                        try:
                            v = round(float(v), 6)
                        except (TypeError, ValueError):
                            v = None
                        vals.append(v)
                    return tuple(vals)
                with self._lock:
                    pool_sigs = set()
                    for s in self._data_pool:
                        pool_sigs.add(_sig(s))
                for rec in df.to_dict(orient='records'):
                    if _sig(rec) in pool_sigs:
                        dup_in_pool += 1

            # 新样本估算（可训练且不与池内重复）
            new_trainable = max(0, trainable - dup_in_pool)
            return {
                'ok': True,
                'total': total,
                'trainable': trainable,
                'missing_label_rows': missing_label_rows,
                'missing_feature_rows': missing_feature_rows,
                'dup_in_file': dup_in_file,
                'dup_in_pool': dup_in_pool,
                'new_trainable': new_trainable,
                'feat_cols': feat_cols,
                'label_cols': label_cols,
                'missing_features': report['missing_features'],
                'missing_labels': report['missing_labels'],
                'fuzzy_applied': report['fuzzy_applied'],
                'pool_size': len(self._data_pool),
                'enough': trainable >= 5,
            }
        except Exception as e:
            return {'ok': False, 'error': f'预检失败: {e}'}

    # ── 数据池 <-> DataFrame ──────────────────

    def _pool_to_dataframe(self, pd):
        with self._lock:
            pool = list(self._data_pool)
        if not pool:
            return None

        # ── 时间衰减权重：半衰期 180 天，叠加到 _sample_weight ──────────────
        # 逻辑：新样本权重不变（decay≈1.0），180 天前的样本权重减半，360 天前减为 0.25。
        # 向后兼容：旧样本无 _recorded_at 时 decay=1.0（不惩罚），逐步过渡。
        import math
        from datetime import datetime, timezone
        HALF_LIFE_DAYS = 180.0
        DECAY_K = math.log(2.0) / HALF_LIFE_DAYS  # λ = ln2 / T½
        now_utc = datetime.now(timezone.utc)

        processed = []
        for s in pool:
            s = dict(s)
            recorded_at_str = s.pop('_recorded_at', None)
            time_decay = 1.0
            if recorded_at_str:
                try:
                    recorded_dt = datetime.fromisoformat(recorded_at_str)
                    if recorded_dt.tzinfo is None:
                        recorded_dt = recorded_dt.replace(tzinfo=timezone.utc)
                    days_old = max(0.0, (now_utc - recorded_dt).total_seconds() / 86400.0)
                    time_decay = math.exp(-DECAY_K * days_old)
                except Exception:
                    pass  # 时间戳解析失败时退化为无衰减
            # 将衰减因子叠加到现有采纳权重（_sample_weight 由 P2-T9 按 A/B/C 类设置）
            base_w = float(s.get('_sample_weight', 1.0) or 1.0)
            s['_sample_weight'] = round(base_w * time_decay, 6)
            processed.append(s)

        df = pd.DataFrame(processed)
        df = df.apply(pd.to_numeric, errors='coerce')
        df.dropna(how='all', inplace=True)
        return df

    # ── 特征提取（从 context JSON）────────────

    def _extract_features_from_context(self, context: dict):
        """从运行时 context JSON 中提取与训练时相同的特征向量"""
        if not self._feature_cols:
            return None
        np = self._ml_modules['np']
        # 统一特征提取（原料扁平+嵌套、工艺参数 actual_value、数据质量计数），与训练列对齐
        row = _extract_feature_row(context)

        # 按训练时的列顺序组装
        import math
        features = []
        for col in self._feature_cols:
            val = row.get(col)
            if isinstance(val, (int, float)) and not math.isnan(float(val)):
                features.append(float(val))
            else:
                features.append(self._feature_medians.get(col, 0.0))
        return features

    # ── 持久化辅助 ────────────────────────────

    def _load_persisted_state(self):
        """启动时恢复已训练的模型（如果存在）"""
        # 【修复 #23】数据池加载必须独立于模型存在性：机理发现 / 采样建议 / DAG 等只需数据池、
        #   不需已训练模型。此前数据池加载放在本方法末尾，而方法开头「无 META_FILE / 无 SCALER_FILE」
        #   会 return 整个方法 → 有 data_pool.json 但尚未训练模型的工艺，其 324 条样本永不入内存，
        #   机理发现误报「数据池为空」。故先无条件加载数据池，再恢复模型。
        try:
            if os.path.exists(self.DATA_POOL_FILE):
                with open(self.DATA_POOL_FILE, 'r', encoding='utf-8') as f:
                    self._data_pool = json.load(f)
                print(f'[ML] 已恢复数据池: {len(self._data_pool)} 条')
                existing_sids = [s['_sid'] for s in self._data_pool if isinstance(s.get('_sid'), int)]
                if existing_sids:
                    self._next_sid = max(existing_sids) + 1
        except Exception:
            pass

        # 恢复训练版本历史（重启后不再清零；仅保留最近 20 条）
        try:
            if os.path.exists(self.VERSION_LOG_FILE):
                with open(self.VERSION_LOG_FILE, 'r', encoding='utf-8') as f:
                    _vlog = json.load(f)
                if isinstance(_vlog, list):
                    self._version_log = _vlog[-20:]
                    print(f'[ML] 已恢复训练版本历史: {len(self._version_log)} 条')
        except Exception as e:
            print(f'[ML] 恢复训练版本历史失败（跳过）: {e}')
        try:
            if not os.path.exists(self.META_FILE):
                return
            with open(self.META_FILE, 'r', encoding='utf-8') as f:
                meta = json.load(f)

            ok, modules = _try_import_ml()
            if not ok:
                return
            self._ml_available = True
            self._ml_modules = modules
            joblib = modules['joblib']

            if not os.path.exists(self.SCALER_FILE):
                return
            scaler = joblib.load(self.SCALER_FILE)

            models = {}
            for target in meta.get('target_cols', []):
                model_path = self.MODEL_FILE_PREFIX + target + '.pkl'
                if os.path.exists(model_path):
                    models[target] = joblib.load(model_path)

            if models:
                self._models = models
                self._scaler = scaler
                self._feature_cols = meta.get('feature_cols', [])
                self._target_cols = meta.get('target_cols', [])
                self._last_metrics = meta.get('metrics', {})
                self._feature_medians = meta.get('feature_medians', {})
                self._training_ref_stats = meta.get('psi_ref_stats', {})
                self._calibration_residuals = meta.get('calibration_residuals', {})
                # Load quantile models
                q10_models = {}
                q90_models = {}
                for target in meta.get('target_cols', []):
                    q10_path = self.MODEL_FILE_PREFIX + target + '_q10.pkl'
                    q90_path = self.MODEL_FILE_PREFIX + target + '_q90.pkl'
                    if os.path.exists(q10_path):
                        q10_models[target] = joblib.load(q10_path)
                    if os.path.exists(q90_path):
                        q90_models[target] = joblib.load(q90_path)
                self._q10_models = q10_models
                self._q90_models = q90_models
                self._model_type = meta.get('model_type', 'xgboost')
                # G1：恢复 MSPC 控制限（存于 meta，无需独立文件）
                self._mspc = meta.get('mspc_info')
                if self._mspc:
                    print(f'[ML] G1 已恢复 MSPC（{self._mspc.get("n_components")} 主成分）')
                # P6-5：恢复灰箱物理基线（系数随 meta 持久化）
                self._baselines = meta.get('baselines') or {}
                if self._baselines:
                    print(f'[ML] P6-5 已恢复 {len(self._baselines)} 个目标的物理基线')
                # 加载 OOD 检测器（可选）
                if os.path.exists(self.OOD_DETECTOR_FILE):
                    try:
                        self._ood_detector = joblib.load(self.OOD_DETECTOR_FILE)
                        print('[ML] 已恢复 OOD 检测器')
                    except Exception as e:
                        print(f'[ML] OOD 检测器加载失败（跳过）: {e}')
                # ADV-4: 恢复 K-Means 分群信息
                kmeans_info = meta.get('kmeans_info')
                # P6-4: 恢复簇特征/子模型开关状态（cluster_centers/n_clusters/sample_counts 由下方既有逻辑恢复）
                self._cluster_submodels_enabled = bool(meta.get('cluster_submodels_enabled', False))
                self._cluster_feature_active = bool(kmeans_info.get('cluster_feature_active', False)) if kmeans_info else False
                if kmeans_info and kmeans_info.get('n_clusters', 0) > 0:
                    try:
                        n_c = kmeans_info['n_clusters']
                        self._cluster_centers = kmeans_info.get('cluster_centers')
                        self._cluster_sample_counts = kmeans_info.get('cluster_sample_counts', [])
                        self._n_clusters = n_c
                        if os.path.exists(self.CLUSTER_DIR):
                            for c in range(n_c):
                                c_models = {}
                                for target in meta.get('target_cols', []):
                                    c_path = os.path.join(self.CLUSTER_DIR, f'c{c}_{target}.pkl')
                                    if os.path.exists(c_path):
                                        c_models[target] = joblib.load(c_path)
                                if c_models:
                                    self._cluster_models[c] = c_models
                        if self._cluster_feature_active:
                            print(f'[ML] P6-4 已恢复 {n_c} 个工况簇中心（_cluster_id 序数特征路径）')
                        else:
                            print(f'[ML] ADV-4 已恢复 {n_c} 个工况簇子模型')
                    except Exception as _ce:
                        print(f'[ML] ADV-4/P6-4 簇信息恢复失败（跳过）: {_ce}')
                # P6-7：恢复 GPR permutation importance（存于 meta）
                self._gp_feature_importances = meta.get('gp_feature_importances') or {}
                if self._gp_feature_importances:
                    print(f'[ML] P6-7 已恢复 GPR permutation importance（{len(self._gp_feature_importances)} 个目标）')
                # P6-6：恢复链式多目标链序与链特征列定义（meta.chained_info）
                _ci = meta.get('chained_info')
                if _ci and _ci.get('enabled') and _ci.get('chain_order'):
                    self._chained_enabled = True
                    self._chain_order = list(_ci.get('chain_order') or [])
                    self._chain_cols_for = {k: list(v) for k, v in (_ci.get('chain_cols_for') or {}).items()}
                    print(f'[ML] P6-6 已恢复链式多目标（链序 {len(self._chain_order)} 项）')
                else:
                    self._chained_enabled = False
                    self._chain_order = []
                    self._chain_cols_for = {}
                self._status = self.STATUS_DONE
                self._message = f'已恢复 [{self._model_type}] 模型（训练于 {meta.get("trained_at", "未知")}）'
                print(f'[ML] 已恢复 {len(models)} 个 {self._model_type} 模型: {list(models.keys())}')
        except Exception as e:
            print(f'[ML] 恢复模型失败（跳过）: {e}')
        # 数据池已在方法开头无条件加载（修复 #23），此处不再重复加载。

    def _save_data_pool(self):
        try:
            with open(self.DATA_POOL_FILE, 'w', encoding='utf-8') as f:
                json.dump(self._data_pool, f, ensure_ascii=False)
        except Exception as e:
            print(f'[ML] 保存数据池失败: {e}')

    def _save_version_log(self):
        """持久化训练版本历史（最近 20 条）。调用方已持有 self._lock，本方法不再重入加锁。"""
        try:
            with open(self.VERSION_LOG_FILE, 'w', encoding='utf-8') as f:
                json.dump(self._version_log, f, ensure_ascii=False)
        except Exception as e:
            print(f'[ML] 保存训练版本历史失败: {e}')

    def _set_progress(self, pct: int, msg: str):
        with self._lock:
            self._progress = pct
            self._message = msg

    def set_schema(self, feature_cols: list, label_cols: list, model_type: str = 'xgboost',
                   monotonic: dict = None, hyperparam_search: bool = True, baselines: dict = None,
                   chained_targets: bool = False) -> dict:
        """
        动态设置训练特征、标签列和算法类型。
        model_type 可选值：xgboost（默认）| random_forest | lightgbm | pls（G1 潜变量回归）
        两者均为空则恢复自动检测并重置为 xgboost。

        P6-2：monotonic = {feature_code: {target_field_code: 1|-1}}（单调约束）。
        训练时由 _train_worker 按本次 feature_cols 顺序逐目标重建 monotone_constraints
        元组（元组下标 ↔ 特征列严格对应，由本函数透传、训练侧重建以保证顺序对齐）。

        P6-3：hyperparam_search（默认 True）控制是否在训练时对每个目标做
        XGBoost 随机搜索（仅样本 > 50 时实际执行，60s 时间预算/目标）。
        """
        valid_types = {'xgboost', 'random_forest', 'lightgbm', 'pls', 'gaussian_process'}
        if model_type not in valid_types:
            return {'ok': False, 'error': f'不支持的 model_type: {model_type}，可选: {sorted(valid_types)}'}
        with self._lock:
            if not feature_cols or not label_cols:
                self._schema_override = None
                self._model_type = 'xgboost'
            else:
                self._schema_override = {
                    'feature_cols': feature_cols,
                    'label_cols': label_cols,
                    'model_type': model_type,
                    'monotonic': monotonic or {},
                    'hyperparam_search': bool(hyperparam_search),
                    'baselines': baselines or {},   # P6-5：{target: {type, features}}
                    'chained_targets': bool(chained_targets),   # P6-6：链式多目标开关
                }
                self._model_type = model_type
        return {'ok': True, 'feature_count': len(feature_cols), 'label_count': len(label_cols),
                'model_type': model_type,
                'monotonic_features': len(monotonic or {}),
                'hyperparam_search': bool(hyperparam_search),
                'baseline_targets': len(baselines or {}),
                'chained_targets': bool(chained_targets)}

    def get_versions(self) -> list:
        """获取训练版本历史"""
        with self._lock:
            return list(self._version_log)

    def compute_drift_status(self, context: dict) -> dict:
        """计算数据漂移状态（独立调用接口）"""
        if not self._training_ref_stats:
            return {'ok': False, 'error': '尚未训练模型', 'drift': 'unknown'}
        try:
            row = _extract_feature_row(context)
            scores = {}
            flags = {}
            for col in self._feature_cols:
                ref = self._training_ref_stats.get(col)
                val = row.get(col)
                if ref is None or val is None:
                    continue
                std = max(ref.get('std', 1.0), 1e-6)
                z = abs(float(val) - ref.get('mean', 0.0)) / std
                scores[col] = round(float(z), 3)
                flags[col] = 'high' if z > 3 else ('medium' if z > 2 else 'low')
            max_z = max(scores.values()) if scores else 0.0
            return {
                'ok': True,
                'psi_scores': scores,
                'drift_flags': flags,
                'overall_drift': 'high' if max_z > 3 else ('medium' if max_z > 2 else 'low'),
                'high_drift_features': [k for k, v in flags.items() if v == 'high'],
                'feature_count_checked': len(scores),
            }
        except Exception as e:
            return {'ok': False, 'error': str(e), 'drift': 'unknown'}


# ─────────────────────────────────────────────
# 预测引擎（优先使用 XGBoost，回退到公式）
# ─────────────────────────────────────────────
class PredictionEngine:
    def __init__(self, training_engine: TrainingEngine):
        self._training = training_engine

    def predict(self, context: dict) -> dict:
        # 优先尝试 XGBoost 模型
        ml_result = self._training.predict_with_model(context)
        if ml_result is not None:
            return self._format_ml_prediction(ml_result, context)
        # 回退：公式预测（无训练模型）。审查 P2-01 修复：
        #   ① 不再输出编造的 SHAP top_features（旧 _compute_shap 的「设定值偏差/历史趋势/原料波动」
        #      是写死归因，会被前端当真实贡献展示）→ top_features 一律置空；
        #   ② confidence_score / trust_score / breakdown 一律输出 null（旧值 0.5/0.48 是写死数），
        #      让前端按 source='formula' 显示「无模型，结果仅供参考」，不伪装可信度。
        predictions = self._extract_predictions(context)
        shap_vals = [
            {
                'field_code': p.get('field_code'),
                'field_name': p.get('field_name'),
                'base_value': p.get('current_value'),
                'shap_value': None,
                'top_features': [],  # P2-01：无模型时不编造特征归因
            }
            for p in predictions
        ]
        return {
            'prediction_json': json.dumps({'predictions': predictions, 'source': 'formula',
                                           'ood_status': 'unknown', 'ood_score': None,
                                           'confidence_score': None,
                                           'trust_score': None,
                                           'trust_score_breakdown': None,
                                           'no_model_note': '当前工艺无训练模型，预测为公式估算，置信度不可用'},
                                          ensure_ascii=False),
            'shap_json': json.dumps(shap_vals, ensure_ascii=False),
            'anomaly_flags_json': json.dumps(self._detect_anomalies(context), ensure_ascii=False),
            'model_version': 'formula-v1.0.0',
            'ood_status': 'unknown',
            'ood_score': None,
            'confidence_score': None,
            'trust_score': None,
            'trust_score_breakdown': None,
        }

    def _format_ml_prediction(self, ml_result: dict, context: dict) -> dict:
        # ml_result 格式: {'predictions': {target: {...}}, 'ood_status': str, 'ood_score': float|None,
        #                  'aleatoric_uncertainty': float|None, 'epistemic_uncertainty': float|None}
        raw_predictions = ml_result.get('predictions', ml_result)  # 兼容旧格式
        ood_status = ml_result.get('ood_status', 'unknown')
        ood_score  = ml_result.get('ood_score', None)
        aleatoric_uncertainty = ml_result.get('aleatoric_uncertainty', None)  # G4
        epistemic_uncertainty = ml_result.get('epistemic_uncertainty', None)  # G4
        mspc = ml_result.get('mspc', None)  # G1: MSPC T²/SPE + 贡献图
        baseline_dominant = bool(ml_result.get('baseline_dominant', False))  # P6-5

        predictions = []
        for target, result in raw_predictions.items():
            if isinstance(result, dict):
                value   = result.get('value', 0)
                q10     = result.get('q10')
                q90     = result.get('q90')
                conf_lo = result.get('conf_lo')
                conf_hi = result.get('conf_hi')
                baseline_value = result.get('baseline_value')          # P6-5
                residual_correction = result.get('residual_correction')  # P6-5
            else:
                value = result
                q10 = q90 = conf_lo = conf_hi = None
                baseline_value = residual_correction = None
            predictions.append({
                'field_code': target, 'field_name': self._training.CN_LABEL_NAMES.get(target, target),
                'predicted_value': value,
                'q10': q10, 'q90': q90,
                'conf_lo': conf_lo, 'conf_hi': conf_hi,
                'current_value': None, 'unit': '',
                # XGBoost 路径：预测目标是产品质量指标（训练时的 label_cols）
                'prediction_target_type': 'product_quality',
                # P6-5：灰箱分解（基线值 + 残差修正，无基线时 null）
                'baseline_value': baseline_value,
                'residual_correction': residual_correction,
            })
        anomalies = self._detect_anomalies(context)
        # PSI 漂移检测
        psi_info = self._compute_psi(context)
        shap_values = self._compute_real_shap(context, list(raw_predictions.keys()))
        if not shap_values:
            shap_values = [
                {
                    'field_code': p['field_code'], 'field_name': p['field_name'],
                    'base_value': 0, 'shap_value': p['predicted_value'], 'top_features': [],
                }
                for p in predictions
            ]
        # P2-T2 综合可信度评分（3 维兼容）
        confidence_score = self._compute_confidence_score(ood_status, predictions, shap_values)
        # ADV-1: 5 维 TrustScore 几何平均
        trust_result = self._compute_trust_score_5d(
            ood_status, ood_score, predictions, shap_values, context
        )
        return {
            'prediction_json': json.dumps(
                {'predictions': predictions, 'source': 'xgboost',
                 'psi_info': psi_info, 'ood_status': ood_status, 'ood_score': ood_score,
                 'confidence_score': confidence_score,
                 'trust_score': trust_result['trust_score'],                  # ADV-1: 5 维综合
                 'trust_score_breakdown': trust_result['breakdown'],          # ADV-1: 各维度明细
                 'aleatoric_uncertainty': aleatoric_uncertainty,   # G4: 偶然不确定性
                 'epistemic_uncertainty': epistemic_uncertainty,   # G4: 认知不确定性
                 'mspc': mspc,   # G1: MSPC 多变量监控（T²/SPE + 贡献图）
                 'baseline_dominant': baseline_dominant},   # P6-5: OOD 越界灰箱退化标注
                ensure_ascii=False),
            'shap_json': json.dumps(shap_values, ensure_ascii=False),
            'anomaly_flags_json': json.dumps(anomalies, ensure_ascii=False),
            'model_version': f'{self._training._model_type}-v2.0.0',
            # OOD 检测结果也在顶层暴露，便于下游直接读取（无需解析 prediction_json）
            'ood_status': ood_status,
            'ood_score': ood_score,
            'confidence_score': confidence_score,
            'trust_score': trust_result['trust_score'],              # ADV-1 顶层
            'trust_score_breakdown': trust_result['breakdown'],      # ADV-1 顶层
            'aleatoric_uncertainty': aleatoric_uncertainty,  # G4: 偶然不确定性（顶层）
            'epistemic_uncertainty': epistemic_uncertainty,  # G4: 认知不确定性（顶层）
        }

    def _compute_confidence_score(
        self,
        ood_status: str,
        predictions: list,
        shap_values: list,
    ) -> float:
        """
        P2-T2 综合可信度评分（0-1）

        公式：
          confidence = 0.40 × ood_component
                     + 0.40 × interval_component
                     + 0.20 × shap_component

        - ood_component:       in_dist=1.0 / near_boundary=0.6 / out_of_dist=0.2 / unknown=0.5
        - interval_component:  基于 (q90-q10)/|predicted| 相对区间宽度，越窄越高
        - shap_component:      Top-3 abs SHAP 占总量比例（集中度越高越可信）
        """
        # ── OOD 分量 ──
        ood_map = {'in_dist': 1.0, 'near_boundary': 0.6, 'out_of_dist': 0.2, 'unknown': 0.5}
        ood_component = ood_map.get(ood_status, 0.5)

        # ── 预测区间分量 ──
        rel_widths = []
        for p in predictions:
            q10 = p.get('q10')
            q90 = p.get('q90')
            pred = p.get('predicted_value') or p.get('value')
            if q10 is not None and q90 is not None and pred is not None and abs(pred) > 1e-6:
                width = abs(float(q90) - float(q10))
                rel_widths.append(width / abs(float(pred)))
        if rel_widths:
            avg_width = sum(rel_widths) / len(rel_widths)
            # 宽度 0 → score 1.0；宽度 2 (200%) → score 0.0；线性截断
            interval_component = max(0.0, 1.0 - avg_width / 2.0)
        else:
            interval_component = 0.5  # 无区间时中立

        # ── SHAP 集中度分量 ──
        try:
            all_abs = []
            for sv in shap_values:
                top_feats = sv.get('top_features', [])
                for tf in top_feats:
                    v = abs(float(tf.get('shap_value', 0) or 0))
                    all_abs.append(v)
            if all_abs:
                sorted_desc = sorted(all_abs, reverse=True)
                top3_sum = sum(sorted_desc[:3])
                total_sum = sum(all_abs)
                shap_component = top3_sum / total_sum if total_sum > 0 else 0.5
            else:
                shap_component = 0.5
        except Exception:
            shap_component = 0.5

        score = 0.40 * ood_component + 0.40 * interval_component + 0.20 * shap_component
        return round(max(0.0, min(1.0, score)), 4)

    # ── ADV-1: 5 维 TrustScore 几何平均 ───────────────────────────────────────

    def _compute_physics_align_score(
        self,
        predictions: list,
    ) -> float:
        """
        ADV-1 维度4: Physics Align Score（物理合规度）

        计算预测目标值是否在训练集观测范围内（ ±σ 归一化距离）：
        - |z| ≤ 1: 1.0 — 在1σ以内，预测物理合理
        - 1 < |z| ≤ 2: 0.7 — 在2σ以内，边界合理
        - 2 < |z| ≤ 3: 0.4 — 在3σ以内，偏差较大
        - |z| > 3: 0.1 — 极值区域，物理合规存疑
        若无训练参考统计则返回 0.7（中立值）。
        """
        ref_stats = self._training._training_ref_stats
        target_cols = self._training._target_cols
        if not ref_stats or not target_cols or not predictions:
            return 0.7

        scores = []
        for p in predictions:
            fc = p.get('field_code', '')
            val = p.get('predicted_value')
            if val is None:
                continue
            # 优先精确匹配，其次遍历目标列
            ref = ref_stats.get(fc)
            if ref is None:
                # 尝试在 target_cols 中匹配（target 可能与 field_code 不一致）
                for tc in target_cols:
                    if tc in ref_stats:
                        ref = ref_stats[tc]
                        break
            if ref is None:
                continue
            mean = ref.get('mean', 0)
            std  = ref.get('std', 0)
            if std < 1e-8:
                continue
            z = abs(float(val) - float(mean)) / float(std)
            if z <= 1.0:
                scores.append(1.0)
            elif z <= 2.0:
                scores.append(0.7)
            elif z <= 3.0:
                scores.append(0.4)
            else:
                scores.append(0.1)

        return round(sum(scores) / len(scores), 4) if scores else 0.7

    def _compute_feedback_accumulation_score(
        self,
        ood_status: str,
        ood_score,
    ) -> float:
        """
        ADV-1 维度5: Feedback Accumulation Score（反馈样本密度）

        使用 OOD 检测分数和样本量综合估计当前工况附近的样本密度：
        - OOD score 越高（越靠近训练分布核心），说明该区域样本密集
        - 绝对样本量补偿：小样本即使 in_dist 也降分

        映射规则：
          ood_score  ≥ -0.1 且样本量 ≥ 50 : 0.9
          ood_score  ≥ -0.1 且样本量 < 50  : 0.6
          ood_score in [-0.3, -0.1]        : 0.6
          ood_score  < -0.3                 : 0.3
          无 OOD 检测器时：按样本量映射
        """
        sample_count = len(self._training._data_pool)

        if ood_score is not None:
            score_val = float(ood_score)
            if score_val >= -0.1:
                base = 0.9 if sample_count >= 50 else 0.6
            elif score_val >= -0.3:
                base = 0.6
            else:
                base = 0.3
        else:
            # 无 OOD 检测器时按样本量代理
            if sample_count >= 200:
                base = 0.8
            elif sample_count >= 50:
                base = 0.6
            else:
                base = 0.3
        return round(base, 4)

    def _compute_trust_score_5d(
        self,
        ood_status: str,
        ood_score,
        predictions: list,
        shap_values: list,
        context: dict,
    ) -> dict:
        """
        ADV-1: 5 维 TrustScore 加权几何平均

        5 个维度（各 0-1）：
          D1 OOD 适配度        (w=0.25)
          D2 预测区间收紧度     (w=0.25)
          D3 SHAP 集中度        (w=0.20)
          D4 物理合规度         (w=0.15)
          D5 反馈样本密度       (w=0.15)

        加权几何平均：
          log(T) = Σ wᵢ × log(max(0.01, Dᵢ))
          T = exp(log(T))

        返回 {trust_score: float, breakdown: {d1,d2,d3,d4,d5}}
        """
        import math

        # D1: OOD 适配度
        ood_map = {'in_dist': 1.0, 'near_boundary': 0.6, 'out_of_dist': 0.2, 'unknown': 0.5}
        d1 = ood_map.get(ood_status, 0.5)

        # D2: 预测区间收紧度（与 _compute_confidence_score 保持一致）
        rel_widths = []
        for p in predictions:
            q10 = p.get('q10')
            q90 = p.get('q90')
            pred = p.get('predicted_value') or p.get('value')
            if q10 is not None and q90 is not None and pred is not None and abs(float(pred)) > 1e-6:
                width = abs(float(q90) - float(q10))
                rel_widths.append(width / abs(float(pred)))
        d2 = max(0.0, 1.0 - sum(rel_widths) / len(rel_widths) / 2.0) if rel_widths else 0.5

        # D3: SHAP 集中度
        try:
            all_abs = []
            for sv in shap_values:
                for tf in sv.get('top_features', []):
                    all_abs.append(abs(float(tf.get('shap_value', 0) or 0)))
            if all_abs:
                sorted_d = sorted(all_abs, reverse=True)
                d3 = sorted_d[0] / sum(all_abs) * 3 if sum(all_abs) > 0 else 0.5  # top3 / total * 3
                d3 = min(1.0, d3)
            else:
                d3 = 0.5
        except Exception:
            d3 = 0.5

        # D4: 物理合规度
        d4 = self._compute_physics_align_score(predictions)

        # D5: 反馈样本密度
        d5 = self._compute_feedback_accumulation_score(ood_status, ood_score)

        # 加权几何平均
        weights = [0.25, 0.25, 0.20, 0.15, 0.15]
        dims    = [d1, d2, d3, d4, d5]
        log_sum = sum(w * math.log(max(0.01, d)) for w, d in zip(weights, dims))
        trust   = round(max(0.0, min(1.0, math.exp(log_sum))), 4)

        return {
            'trust_score': trust,
            'breakdown': {
                'd1_ood': round(d1, 4),
                'd2_interval': round(d2, 4),
                'd3_shap': round(d3, 4),
                'd4_physics': round(d4, 4),
                'd5_feedback': round(d5, 4),
            }
        }

    def _compute_psi(self, context: dict) -> dict:
        """计算当前上下文特征与训练集的 PSI 漂移指标"""
        te = self._training
        if not te._training_ref_stats or not te._feature_cols:
            return {}
        try:
            row = _extract_feature_row(context)

            high_drift = []
            psi_scores = {}
            for col in te._feature_cols:
                ref = te._training_ref_stats.get(col)
                val = row.get(col)
                if ref is None or val is None:
                    continue
                std = max(ref.get('std', 1.0), 1e-6)
                z = abs(float(val) - ref.get('mean', 0.0)) / std
                psi_scores[col] = round(float(z), 3)
                if z > 2.5:
                    high_drift.append(col)

            if not psi_scores:
                return {}
            max_z = max(psi_scores.values())
            return {
                'overall_drift': 'high' if max_z > 3 else ('medium' if max_z > 2 else 'low'),
                'high_drift_features': high_drift,
                'max_z_score': round(max_z, 3),
            }
        except Exception:
            return {}

    def _compute_real_shap(self, context: dict, target_order: list) -> list:
        """使用 shap.TreeExplainer 计算真实特征贡献（支持 XGBoost/RF/LGB），失败时返回空列表"""
        try:
            import shap as shap_lib
            te = self._training
            np = te._ml_modules.get('np')
            xgb = te._ml_modules.get('xgb')   # P6-6：链式前向预测需用（_predict_model）
            if not np or not te._models or not te._scaler or not te._feature_cols:
                return []
            features = te._extract_features_from_context(context)
            if features is None:
                return []
            X_scaled = te._scaler.transform(np.array([features]))
            X_scaled = te._append_cluster_feature(X_scaled)
            # P6-7：GPR 不支持 TreeSHAP，使用 permutation importance 替代
            if te._model_type == 'gaussian_process':
                result = []
                gp_fi = getattr(te, '_gp_feature_importances', {})
                for target in target_order:
                    fi = gp_fi.get(target)
                    if not fi:
                        result.append({
                            'field_code': target, 'field_name': target,
                            'base_value': 0.0, 'shap_value': 0.0,
                            'top_features': [],
                            'note': 'GPR 不支持 TreeSHAP，特征重要性使用 permutation importance',
                        })
                        continue
                    means = fi.get('importances_mean', [])
                    fcols = fi.get('feature_cols', [])
                    indexed = sorted(enumerate(means), key=lambda x: abs(x[1]), reverse=True)
                    top_features = []
                    for idx, imp in indexed[:5]:
                        if idx < len(fcols):
                            top_features.append({'feature': fcols[idx], 'contribution': round(float(imp), 4)})
                    result.append({
                        'field_code': target, 'field_name': target,
                        'base_value': 0.0,
                        'shap_value': round(float(sum(abs(m) for m in means)), 4),
                        'top_features': top_features,
                        'note': 'permutation importance（GPR，口径与 SHAP 不同）',
                    })
                return result
            # P6-6：链式多目标——booster 训练时含前序链特征列，SHAP 输入须按链序逐目标补齐
            # 这些列（与 _cluster_id 同理）落在 te._feature_cols 之外，下方 idx<len(feature_cols)
            # 守卫自然将其排除出 Top 展示，但仍计入 np.sum(sv_row) 总量（预测=base+Σshap 不变量保持）。
            _shap_chain_xin = {}
            if getattr(te, '_chained_enabled', False) and getattr(te, '_chain_order', None):
                _sx_feat_dict = {te._feature_cols[k]: features[k] for k in range(len(te._feature_cols))}
                _sx_vals = {}
                for _st in te._chain_order:
                    if _st not in te._models:
                        continue
                    _scc = te._chain_cols_for.get(_st, [])
                    if _scc:
                        _sx_extra = np.array([[_sx_vals.get(_e, 0.0) for _e in _scc]], dtype=np.float32)
                        _sx_in = np.hstack([np.asarray(X_scaled, dtype=np.float32), _sx_extra])
                    else:
                        _sx_in = X_scaled
                    _shap_chain_xin[_st] = _sx_in
                    try:
                        _sx_resid = float(_predict_model(te._models[_st], _sx_in, te._model_type, xgb)[0])
                        _sx_bl = te._baselines.get(_st)
                        _sx_bval = float(_baselines.eval_baseline_row(_sx_bl, _sx_feat_dict)) if _sx_bl else 0.0
                        _sx_vals[_st] = _sx_bval + _sx_resid
                    except Exception:
                        _sx_vals[_st] = 0.0
            result = []
            for target in target_order:
                booster = te._models.get(target)
                if booster is None:
                    continue
                _shap_x = _shap_chain_xin.get(target, X_scaled)
                explainer = shap_lib.TreeExplainer(booster)
                sv = explainer.shap_values(_shap_x)   # shape (1, n_features)
                sv_row = sv[0] if hasattr(sv[0], '__len__') else sv
                indexed = sorted(enumerate(sv_row), key=lambda x: abs(x[1]), reverse=True)
                top_features = []
                for idx, contrib in indexed[:5]:
                    if idx < len(te._feature_cols):
                        top_features.append({
                            'feature': te._feature_cols[idx],
                            'contribution': round(float(contrib), 4),
                        })
                base_val = explainer.expected_value
                if hasattr(base_val, '__len__'):
                    base_val = float(base_val[0])
                else:
                    base_val = float(base_val)
                result.append({
                    'field_code': target,
                    'field_name': target,
                    'base_value': round(base_val, 4),
                    'shap_value': round(float(np.sum(sv_row)), 4),
                    'top_features': top_features,
                })
            return result
        except Exception as e:
            print(f'[SHAP] TreeExplainer 计算失败，将使用占位数据: {e}')
            return []

    def _extract_predictions(self, context: dict) -> list:
        results = []
        layer3 = context.get('layer3_process_dynamic', [])
        for area in layer3:
            for stage in area.get('stages', []):
                for unit in stage.get('units', []):
                    for metric in unit.get('metrics', []):
                        if not metric.get('is_external_send'):
                            continue
                        actual = metric.get('actual_value')
                        setpoint = metric.get('setpoint_value')
                        if isinstance(actual, (int, float)) and isinstance(setpoint, (int, float)):
                            predicted = actual + (setpoint - actual) * 0.3
                            cpk = metric.get('cpk')
                            if cpk and isinstance(cpk, (int, float)):
                                predicted += (1.33 - cpk) * 0.1
                            results.append({
                                'field_code': metric.get('field_code'),
                                'field_name': metric.get('field_name'),
                                'current_value': actual,
                                'predicted_value': round(predicted, 4),
                                'unit': metric.get('unit'),
                                # 公式回退路径：预测目标是工艺参数（向设定值趋近的估算）
                                # 与 XGBoost 路径的产品质量目标（product_quality）语义不同，
                                # 下游消费方应据此字段区别显示。
                                'prediction_target_type': 'process_parameter',
                            })
        return results

    def _compute_shap(self, predictions: list, context: dict) -> list:
        shap_values = []
        for pred in predictions:
            shap_values.append({
                'field_code': pred.get('field_code'),
                'field_name': pred.get('field_name'),
                'base_value': round(pred.get('current_value', 0), 2),
                'shap_value': round(pred.get('predicted_value', 0) - pred.get('current_value', 0), 4),
                'top_features': [
                    {'feature': '设定值偏差', 'contribution': round((pred.get('predicted_value', 0) - pred.get('current_value', 0)) * 0.5, 4)},
                    {'feature': '历史趋势', 'contribution': round((pred.get('predicted_value', 0) - pred.get('current_value', 0)) * 0.3, 4)},
                    {'feature': '原料波动', 'contribution': round((pred.get('predicted_value', 0) - pred.get('current_value', 0)) * 0.2, 4)},
                ],
            })
        return shap_values

    def _detect_anomalies(self, context: dict) -> list:
        anomalies = []
        layer3 = context.get('layer3_process_dynamic', [])
        for area in layer3:
            for stage in area.get('stages', []):
                for unit in stage.get('units', []):
                    for metric in unit.get('metrics', []):
                        actual = metric.get('actual_value')
                        setpoint = metric.get('setpoint_value')
                        if isinstance(actual, (int, float)) and isinstance(setpoint, (int, float)):
                            deviation = abs(actual - setpoint) / (abs(setpoint) + 1e-6)
                            if deviation > 0.15:
                                anomalies.append({
                                    'field_code': metric.get('field_code'),
                                    'field_name': metric.get('field_name'),
                                    'actual_value': actual,
                                    'setpoint_value': setpoint,
                                    'deviation_ratio': round(deviation, 4),
                                    'severity': 'high' if deviation > 0.3 else 'medium',
                                })
        return anomalies


# 审查 P3-01：SimilarityEngine（/similar，hash 编造相似度）与 AnomalyEngine（/anomaly，
#   写死阈值 ±10 / z=actual/3）为假数据端点，渲染层无任何调用（相似案例用真实 CBR
#   findSimilarArchived；异常用 OOD/MSPC），已整体删除以杜绝假数据回流。真实相似工况
#   检索见 /similar_episodes（MASS FFT）。


# ─────────────────────────────────────────────
# 原料反推引擎（贝叶斯优化）
# ─────────────────────────────────────────────
class _ReverseCancelled(Exception):
    """#24：用户中断反算时由进度回调抛出，用于从优化深处快速退栈。"""
    pass


class ReverseInferenceEngine:
    """
    给定目标产品质量指标，通过全局优化反推原料配方和工艺参数。
    使用 scipy.optimize.differential_evolution（梯度无关全局优化）。
    """
    def __init__(self, training_engine: TrainingEngine):
        self._training = training_engine
        # #24 异步任务状态机：把原本同步阻塞 10-60s 的反算改为「提交→后台线程跑→前端轮询」，
        # 使其支持进度条 / 可中断 / 离开页面再回来仍能看到进度与结果（状态驻留服务端，按工艺隔离）。
        self._job_lock = threading.Lock()
        self._job = None   # None=从未运行；否则 dict（结构见 submit）

    # ── #24 异步反算：提交 / 轮询 / 取消 ───────────────────────────────
    def submit(self, payload: dict) -> dict:
        """提交一次反算任务，立即返回 job_id；实际计算在后台线程进行。
        同一工艺同时只允许一个反算在跑（重复提交直接拒绝，避免共享态竞争）。"""
        with self._job_lock:
            if self._job and self._job.get('status') == 'running':
                return {'ok': False, 'errorCode': 'REVERSE_BUSY',
                        'error': '已有反算任务进行中，请等待其完成或先取消'}
            import uuid as _uuid
            job_id = _uuid.uuid4().hex[:12]
            num_pareto = int(payload.get('num_pareto_solutions', 1) or 1)
            mode = 'pareto' if num_pareto >= 2 else (payload.get('method') or 'differential_evolution')
            self._job = {
                'id': job_id,
                'status': 'running',          # running / done / failed / cancelled
                'progress': 0,
                'message': '正在排队…',
                'result': None,
                'error': None,
                'errorCode': None,
                'cancel': False,
                'mode': mode,
                # 回看用：回显本次提交的目标 / 约束，供前端离开再回来时复原表单展示
                'target_values': dict(payload.get('target_values') or {}),
                'constraints': dict(payload.get('constraints') or {}),
                'started_at': time.time(),
                'finished_at': None,
            }
        threading.Thread(target=self._job_worker, args=(job_id, payload), daemon=True).start()
        return {'ok': True, 'job_id': job_id, 'status': 'running'}

    def _job_worker(self, job_id: str, payload: dict):
        def _prog(pct, msg):
            with self._job_lock:
                j = self._job
                if not j or j.get('id') != job_id:
                    raise _ReverseCancelled()   # 任务已被覆盖/清理，停止
                if j.get('cancel'):
                    raise _ReverseCancelled()
                j['progress'] = int(max(0, min(99, pct)))
                if msg:
                    j['message'] = msg
        try:
            # constraints {field:[min,max]} → feature_bounds（infer 内部约定 key）
            cons = payload.get('constraints')
            if cons and 'feature_bounds' not in payload:
                payload = dict(payload)
                payload['feature_bounds'] = cons
            res = self.infer(payload, progress_cb=_prog)
            with self._job_lock:
                j = self._job
                if not j or j.get('id') != job_id:
                    return
                if res and res.get('ok'):
                    j['status'] = 'done'; j['progress'] = 100; j['message'] = '反算完成'
                    j['result'] = res
                else:
                    j['status'] = 'failed'; j['message'] = '反算失败'
                    j['error'] = (res or {}).get('error') or '反算失败'
                    j['errorCode'] = (res or {}).get('errorCode')
                    j['result'] = res   # 保留结构化错误（available_targets 等）供前端映射
                j['finished_at'] = time.time()
        except _ReverseCancelled:
            with self._job_lock:
                j = self._job
                if j and j.get('id') == job_id:
                    j['status'] = 'cancelled'; j['message'] = '已取消'; j['finished_at'] = time.time()
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            with self._job_lock:
                j = self._job
                if j and j.get('id') == job_id:
                    j['status'] = 'failed'; j['message'] = '反算失败'
                    j['error'] = f'反算异常: {e}'; j['finished_at'] = time.time()

    def get_job(self) -> dict:
        """轮询当前反算任务状态（含进度 / 完成结果 / 错误）。无任务时返回 idle。"""
        with self._job_lock:
            j = self._job
            if not j:
                return {'ok': True, 'status': 'idle'}
            out = {
                'ok': True, 'job_id': j['id'], 'status': j['status'],
                'progress': j['progress'], 'message': j['message'], 'mode': j['mode'],
                'target_values': j['target_values'], 'constraints': j['constraints'],
            }
            if j['status'] == 'done':
                out['result'] = j['result']
            elif j['status'] == 'failed':
                out['error'] = j['error']; out['errorCode'] = j.get('errorCode')
                if j.get('result'):
                    out['result'] = j['result']
            return out

    def cancel_job(self) -> dict:
        """请求中断当前反算（下一次进度回调时退栈）。"""
        with self._job_lock:
            j = self._job
            if not j or j.get('status') != 'running':
                return {'ok': True, 'status': (j or {}).get('status', 'idle')}
            j['cancel'] = True; j['message'] = '正在取消…'
            return {'ok': True, 'status': 'cancelling'}

    def infer(self, payload: dict, progress_cb=None) -> dict:
        te = self._training
        # #24：进度回调（同步路径下 progress_cb 为 None → 静默空操作；异步任务下用于刷新进度/响应取消）
        def _prog(pct, msg=''):
            if progress_cb is not None:
                progress_cb(pct, msg)
        _prog(2, '校验模型与目标…')
        if not te._models or not te._scaler or not te._feature_cols:
            return {'ok': False, 'error': '模型未训练，请先提交训练数据'}
        if not te.check_ml_available():
            return {'ok': False, 'error': 'ML 依赖未安装'}
        # 反推引擎基于 XGBoost booster（DMatrix）实现；非 xgboost 算法（rf/lgb/pls）
        # 不支持反推，给出明确提示而非晦涩崩溃（G1：PLS 用户走 MSPC/正向预测路径）。
        if te._model_type != 'xgboost':
            return {'ok': False, 'error': f'反向推断暂仅支持 XGBoost 模型（当前为 {te._model_type}）。如需反推请切换算法重训。'}

        np         = te._ml_modules['np']
        xgb        = te._ml_modules['xgb']
        sp_optimize = te._ml_modules.get('sp_optimize')
        if sp_optimize is None:
            return {'ok': False, 'error': 'scipy 未安装，请执行: pip install scipy'}

        target_values        = payload.get('target_values', {}) or {}
        feature_bounds_input = payload.get('feature_bounds', {})
        fixed_features       = payload.get('fixed_features', {})
        method               = payload.get('method', 'differential_evolution')
        # P2-T3: 物理约束（质量守恒 / 单调性对）
        physical_constraints = payload.get('physical_constraints', {})

        # ── V4.0 A6/A7 经济目标模式 ─────────────────────────────────────────
        # objective_kind='economic' 时目标函数替换为经济价值（利润最大/能耗成本最低），
        # econ_coeffs 来自主进程本地 field_economics（C 级，仅 localhost 传输不出境），
        # 键必须是真实 field_code（与训练列一致）；'target'（默认）保持原行为完全不变。
        objective_kind = payload.get('objective_kind') or 'target'
        econ_sense     = payload.get('econ_sense') or 'maximize'
        econ_coeffs = {}
        for _k, _v in (payload.get('econ_coeffs') or {}).items():
            try:
                _fv = float(_v)
            except (TypeError, ValueError):
                continue
            if _fv != 0 and (_k in te._feature_cols or _k in te._models):
                econ_coeffs[_k] = _fv

        valid_targets = {k: float(v) for k, v in target_values.items() if k in te._models}
        if objective_kind == 'economic':
            if not econ_coeffs:
                return {
                    'ok': False,
                    'error': '经济寻优缺少有效经济系数（econ_coeffs 的键必须是已训练模型的特征/目标列名）',
                    'errorCode': 'ECON_COEFFS_EMPTY',
                    'known_features': list(te._feature_cols),
                    'known_targets': list(te._target_cols),
                }
        elif not valid_targets:
            return {
                'ok': False,
                'error': f'目标指标不在模型覆盖范围内，可反推目标: {te._target_cols}',
                # 结构化返回可反推目标列表，供前端映射为中文名展示（避免前端解析 Python repr 串）
                'available_targets': list(te._target_cols),
                'errorCode': 'TARGET_NOT_IN_MODEL',
            }

        # 构建搜索边界
        bounds = []
        for col in te._feature_cols:
            if col in fixed_features:
                v = float(fixed_features[col])
                bounds.append((v, v))
            elif col in feature_bounds_input and feature_bounds_input[col]:
                lo, hi = feature_bounds_input[col]
                bounds.append((float(lo), float(hi)))
            else:
                # 从 StandardScaler 逆推 ±3σ 范围
                idx = te._feature_cols.index(col)
                mu  = float(te._scaler.mean_[idx]) if hasattr(te._scaler, 'mean_') else 0.0
                sig = float(te._scaler.scale_[idx]) if hasattr(te._scaler, 'scale_') else 1.0
                bounds.append((mu - 3 * sig, mu + 3 * sig))

        # P2-T6: Pareto 方案数量（>=2 时启动多目标模式）
        num_pareto = int(payload.get('num_pareto_solutions', 1))

        # ── 基准参数（各特征中位数）──
        baselines = [te._feature_medians.get(col, (b[0] + b[1]) / 2)
                     for col, b in zip(te._feature_cols, bounds)]
        # ── 各特征归一化尺度（用于计算偏差惩罚）──
        scales = [max(abs(b[1] - b[0]) * 0.1, 1e-6) for b in bounds]

        # ── V4.0 economic：经济项拆解 + 归一尺度（把 CNY 量级折到 O(1)，与偏差惩罚
        #    可比，Pareto 三组权重 2.0/0.5/0.0 才有真实的保守/均衡/激进语义）──
        econ_feat_terms   = [(i, econ_coeffs[col]) for i, col in enumerate(te._feature_cols) if col in econ_coeffs]
        econ_target_terms = [(t, econ_coeffs[t]) for t in te._target_cols if t in econ_coeffs and t in te._models]
        if objective_kind == 'economic':
            _scale_acc = 0.0
            for _i, _c in econ_feat_terms:
                _scale_acc += abs(_c) * abs(bounds[_i][1] - bounds[_i][0])
            for _t, _c in econ_target_terms:
                _scale_acc += abs(_c) * (te._last_metrics.get(_t, {}).get('mae', 1.0) or 1.0)
            econ_scale = max(_scale_acc, 1e-6)
        else:
            econ_scale = 1.0

        def make_objective(deviation_penalty_weight: float):
            """生成带偏差惩罚权重的目标函数"""
            def objective(x_unscaled):
                x = np.array([x_unscaled], dtype=np.float32)
                x_sc = te._scaler.transform(x)
                x_sc = te._append_cluster_feature(x_sc)
                dmat = xgb.DMatrix(x_sc)   # 非链式：所有目标共用
                target_loss = 0.0
                if objective_kind == 'economic':
                    # 经济价值 = Σ coeff[target]×预测值 + Σ coeff[feature]×x[i]
                    econ_value = 0.0
                    for t_col, coeff in econ_target_terms:
                        _dm_t = (xgb.DMatrix(te._chain_augment_batch(x_sc, t_col, raw_unscaled=x))
                                 if te._chained_enabled else dmat)
                        econ_value += coeff * float(te._models[t_col].predict(_dm_t)[0])
                    for _fi, coeff in econ_feat_terms:
                        econ_value += coeff * float(x_unscaled[_fi])
                    # maximize（利润）→ 最小化 −value；minimize（能耗/成本，系数为正代价）→ 最小化 +value
                    target_loss = (-econ_value if econ_sense == 'maximize' else econ_value) / econ_scale
                else:
                    for t_col, t_val in valid_targets.items():
                        if t_col in te._models:
                            # P6-6：链式时该目标输入需追加前序链特征（按当前 x 前向推算）
                            _dm_t = (xgb.DMatrix(te._chain_augment_batch(x_sc, t_col, raw_unscaled=x))
                                     if te._chained_enabled else dmat)
                            pred = float(te._models[t_col].predict(_dm_t)[0])
                            mae_ref = te._last_metrics.get(t_col, {}).get('mae', 1.0) or 1.0
                            target_loss += ((pred - t_val) / mae_ref) ** 2
                if deviation_penalty_weight > 0:
                    dev_penalty = sum(
                        ((float(x_unscaled[i]) - baselines[i]) / scales[i]) ** 2
                        for i in range(len(baselines))
                    ) / max(len(baselines), 1)
                    return target_loss + deviation_penalty_weight * dev_penalty
                return target_loss
            return objective

        def _run_opt(objective_fn, seed=42, prog_band=None):
            """运行 DE + SLSQP 优化，返回 (x_opt, result, refinement_converged)。
            prog_band=(base, span)：把本次优化的进度映射到 [base, base+span] 区间（#24）。"""
            nonlocal physical_constraints
            _base, _span = (prog_band or (8, 62))
            # 进度由「目标函数评估次数」驱动，而非 DE 的逐代回调——实测每代要评估上百个慢 xgb 目标，
            # 单代耗时可达数十秒，逐代回调几乎不触发，进度条会长时间僵在起点。改为：每次目标评估计数，
            # frac = 1 - exp(-nevals/1500) 平滑逼近（封顶 0.97，留尾段给 SLSQP/构建），既全程可见移动，
            # 又能在目标函数内即时响应取消（比逐代回调更快退栈）。
            import math as _math
            _neval = [0]
            def _obj_wrapped(x):
                _neval[0] += 1
                if _neval[0] % 16 == 0:
                    # 实测一次完整反算约 6 万次目标评估（每次毫秒级、约 500 次/秒）：用评估次数的渐近爬升
                    # 驱动进度条，frac = 1 - exp(-n/25000)（封顶 0.97，留尾段给精化/构建）——典型整段跑完
                    # frac≈0.9，全程平滑可见、即时响应取消；早收敛的短跑也单调上行不倒退。
                    frac = min(1.0 - _math.exp(-_neval[0] / 25000.0), 0.97)
                    _prog(_base + _span * frac, '差分进化全局搜索…')   # 取消时抛 _ReverseCancelled 退栈
                return objective_fn(x)
            # 第一阶段：差分进化
            if method == 'differential_evolution':
                de_res = sp_optimize.differential_evolution(
                    _obj_wrapped, bounds,
                    maxiter=300, tol=1e-6, seed=seed,
                    popsize=10, mutation=(0.5, 1.0), recombination=0.7,
                    workers=1,
                )
                x0 = de_res.x
            else:
                x0 = np.array([te._feature_medians.get(col, (b[0] + b[1]) / 2)
                               for col, b in zip(te._feature_cols, bounds)], dtype=np.float64)
                de_res = sp_optimize.minimize(
                    _obj_wrapped, x0, method='L-BFGS-B', bounds=bounds,
                    options={'maxiter': 800, 'ftol': 1e-9},
                )
            # 第二阶段：SLSQP 物理约束精化（T3）
            res = de_res
            refined = False
            if physical_constraints:
                _prog(_base + _span, '物理约束精化…')
                slsqp_cons = []
                feat_idx = {col: i for i, col in enumerate(te._feature_cols)}
                for mc in physical_constraints.get('mass_balance', []):
                    idxs = [feat_idx[f] for f in mc.get('features', []) if f in feat_idx]
                    total_ = float(mc.get('total', 100.0))
                    tol_ = float(mc.get('tolerance', 0.5))
                    if idxs:
                        slsqp_cons += [
                            {'type': 'ineq', 'fun': lambda x, idxs=idxs, total_=total_, tol_=tol_:
                                sum(x[i] for i in idxs) - (total_ - tol_)},
                            {'type': 'ineq', 'fun': lambda x, idxs=idxs, total_=total_, tol_=tol_:
                                (total_ + tol_) - sum(x[i] for i in idxs)},
                        ]
                for mp in physical_constraints.get('monotone_pairs', []):
                    gi, li = feat_idx.get(mp.get('greater', ''), -1), feat_idx.get(mp.get('less', ''), -1)
                    if gi >= 0 and li >= 0:
                        slsqp_cons.append({'type': 'ineq', 'fun': lambda x, gi=gi, li=li: x[gi] - x[li]})
                if slsqp_cons:
                    try:
                        slsqp_res = sp_optimize.minimize(
                            objective_fn, x0, method='SLSQP', bounds=bounds,
                            constraints=slsqp_cons, options={'maxiter': 400, 'ftol': 1e-8})
                        if slsqp_res.success:
                            res = slsqp_res
                            refined = True
                    except Exception:
                        pass
            return np.array(res.x, dtype=np.float32), res, refined

        def _build_solution(x_opt, result, refinement_converged, solution_type: str, target_loss_fn):
            """从优化结果构建标准化返回结构"""
            _x_raw_opt = x_opt.reshape(1, -1).astype(np.float32)
            x_sc_opt = te._scaler.transform(_x_raw_opt)
            x_sc_opt = te._append_cluster_feature(x_sc_opt)
            dmat_opt = xgb.DMatrix(x_sc_opt)   # 非链式：所有目标共用
            pred_at_opt, interval_at_opt = {}, {}
            for t_col in te._target_cols:
                if t_col in te._models:
                    # P6-6：链式时该目标（含分位模型）输入需追加前序链特征
                    _dm_opt_t = (xgb.DMatrix(te._chain_augment_batch(x_sc_opt, t_col, raw_unscaled=_x_raw_opt))
                                 if te._chained_enabled else dmat_opt)
                    p = float(te._models[t_col].predict(_dm_opt_t)[0])
                    pred_at_opt[t_col] = round(p, 4)
                    q10 = (float(te._q10_models[t_col].predict(_dm_opt_t)[0])
                           if t_col in te._q10_models else None)
                    q90 = (float(te._q90_models[t_col].predict(_dm_opt_t)[0])
                           if t_col in te._q90_models else None)
                    interval_at_opt[t_col] = {
                        'value': round(p, 4),
                        'q10': round(q10, 4) if q10 is not None else None,
                        'q90': round(q90, 4) if q90 is not None else None,
                    }
            recommendations = [
                {
                    'feature': col,
                    'recommended_value': round(float(v), 4),
                    'bound_min': round(float(b[0]), 4),
                    'bound_max': round(float(b[1]), 4),
                    'is_fixed': col in fixed_features,
                    'baseline': round(te._feature_medians.get(col, float(v)), 4),
                    'deviation_from_baseline': round(float(v) - te._feature_medians.get(col, float(v)), 4),
                }
                for col, v, b in zip(te._feature_cols, x_opt.tolist(), bounds)
            ]
            # 计算 Pareto 指标（economic 模式 loss 可为负——利润越高越负，clamp 到 0 防止分母失真；
            # target 模式 loss 恒 ≥0，行为不变）
            raw_target_loss = target_loss_fn(x_opt.tolist())
            expected_gain_score = round(1.0 / (1.0 + max(raw_target_loss, 0.0)), 4)
            avg_rel_dev = sum(
                abs(float(r['deviation_from_baseline'])) / max(scales[i], 1e-6)
                for i, r in enumerate(recommendations)
            ) / max(len(recommendations), 1)
            risk_score = round(min(1.0, avg_rel_dev / 3.0), 4)  # 归一化到0-1
            changed = sum(1 for r in recommendations if abs(r['deviation_from_baseline']) > scales[recommendations.index(r)] * 0.1)
            execution_complexity = round(changed / max(len(recommendations), 1), 4)
            return {
                'solution_type': solution_type,
                'converged': bool(getattr(result, 'success', True)),
                'refinement_converged': refinement_converged,
                'optimization_loss': round(float(result.fun), 6),
                'expected_gain_score': expected_gain_score,
                'risk_score': risk_score,
                'execution_complexity': execution_complexity,
                'feature_recommendations': recommendations,
                'predicted_at_optimum': pred_at_opt,
                'interval_at_optimum': interval_at_opt,
                'target_requested': valid_targets,
            }

        try:
            # 纯目标损失函数（用于计算指标）
            pure_loss_fn = make_objective(0.0)

            # V4.0 economic：最优点经济价值（CNY 原量纲，供前端展示"预期毛利/成本"）
            def _econ_value_at(x_list):
                x = np.array([x_list], dtype=np.float32)
                x_sc = te._scaler.transform(x)
                x_sc = te._append_cluster_feature(x_sc)
                dmat = xgb.DMatrix(x_sc)
                val = 0.0
                for t_col, coeff in econ_target_terms:
                    _dm_t = (xgb.DMatrix(te._chain_augment_batch(x_sc, t_col, raw_unscaled=x))
                             if te._chained_enabled else dmat)
                    val += coeff * float(te._models[t_col].predict(_dm_t)[0])
                for _fi, coeff in econ_feat_terms:
                    val += coeff * float(x_list[_fi])
                return val

            if num_pareto >= 2:
                # ── P2-T6 Pareto 三方案模式 ──
                configs = [
                    ('conservative', 2.0, 43),   # 强偏差惩罚，保守调整
                    ('balanced',     0.5, 42),    # 中等惩罚，均衡
                    ('aggressive',   0.0, 41),    # 无惩罚，激进追求目标
                ]
                _labels = {'conservative': '保守方案', 'balanced': '均衡方案', 'aggressive': '激进方案'}
                pareto_solutions = []
                # #24：三个方案各占进度 [8,70] 的三分之一段
                for _i, (sol_type, w, seed) in enumerate(configs):
                    _band = (8 + _i * 62.0 / 3, 62.0 / 3)
                    _prog(_band[0], f'求解{_labels.get(sol_type, sol_type)}…')
                    obj_fn = make_objective(w)
                    try:
                        x_opt_s, res_s, refined_s = _run_opt(obj_fn, seed=seed, prog_band=_band)
                        sol = _build_solution(x_opt_s, res_s, refined_s, sol_type, pure_loss_fn)
                        if objective_kind == 'economic':
                            sol['econ_value_at_optimum'] = round(_econ_value_at(x_opt_s.tolist()), 2)
                            sol['econ_sense'] = econ_sense
                        pareto_solutions.append(sol)
                    except _ReverseCancelled:
                        raise
                    except Exception as se:
                        print(f'[ML Pareto] {sol_type} 方案失败（跳过）: {se}')
                _prog(95, '生成方案对比…')
                return {
                    'ok': True,
                    'pareto_solutions': pareto_solutions,
                    'target_requested': valid_targets,
                    'method_used': method,
                    'objective_kind': objective_kind,
                }
            else:
                # ── 原有单方案模式 ──
                _prog(8, '差分进化全局搜索…')
                obj_fn = make_objective(0.0)
                x_opt, result, refinement_converged = _run_opt(obj_fn, seed=42, prog_band=(8, 62))
                _prog(92, '生成参数建议…')
                sol = _build_solution(x_opt, result, refinement_converged, 'single', pure_loss_fn)
                if objective_kind == 'economic':
                    sol['econ_value_at_optimum'] = round(_econ_value_at(x_opt.tolist()), 2)
                    sol['econ_sense'] = econ_sense
                return {
                    'ok': True,
                    **sol,
                    'iterations': int(getattr(result, 'nit', 0) or getattr(result, 'nfev', 0)),
                    'objective_kind': objective_kind,
                }

        except _ReverseCancelled:
            raise   # #24：取消信号需穿透外层 except，交由 _job_worker 标记 cancelled
        except Exception as e:
            traceback.print_exc()
            return {'ok': False, 'error': f'反推优化失败: {e}'}


# ─────────────────────────────────────────────
# 贝叶斯 BBN 条件概率增量更新器
# ─────────────────────────────────────────────
class BayesianBeliefUpdater:
    """
    Laplace 平滑增量更新贝叶斯信念网络（BBN）条件概率表（CPT）。

    规范来源：深度执行版 §四.2 "贝叶斯 BBN 条件概率增量更新伪代码"

    设计：此类为纯计算工具，不直接访问持久化数据库。
    主进程（TypeScript）负责读取当前 p_value / sample_count，传入本类计算，
    再将新值写回主数据库 causal_edges 表，保证数据一致性。
    """

    # Laplace 平滑系数（alpha = 1 对应 add-one 平滑，防止概率塌陷到 0/1）
    LAPLACE_ALPHA: float = 1.0

    @staticmethod
    def compute_new_cpt(
        current_p: float,
        current_count: int,
        expert_rejection_type: str = 'generic'
    ) -> dict:
        """
        给定当前条件概率和样本数，计算一次专家驳回后的新 CPT 参数。

        公式（Laplace 增量）：
            new_count = current_count + 1
            new_p     = (current_p * current_count + 1.0 + alpha) / (new_count + 2 * alpha)

        参数：
            current_p     -- 当前条件概率 P(child|parent)，缺省先验 0.5
            current_count -- 当前累积观测次数，首次为 0
            expert_rejection_type -- 驳回类型（用于记录，不影响计算）

        返回：
            {
              'new_p_value':      float（4 位小数精度）,
              'new_sample_count': int,
              'delta_p':          float（概率变化量，可用于监控）,
              'rejection_type':   str
            }
        """
        alpha = BayesianBeliefUpdater.LAPLACE_ALPHA
        new_count = current_count + 1
        # 分子：历史概率贡献 + 本次正例 + 拉普拉斯平滑先验
        new_p_raw = (current_p * current_count + 1.0 + alpha) / (new_count + 2 * alpha)
        new_p = round(new_p_raw, 6)
        delta_p = round(new_p - current_p, 6)
        return {
            'new_p_value': new_p,
            'new_sample_count': new_count,
            'delta_p': delta_p,
            'rejection_type': expert_rejection_type,
        }


# ─────────────────────────────────────────────
# 贝叶斯 DAG 因果推断引擎（PC 算法，数据门控）
# ─────────────────────────────────────────────
class DagAnalysisEngine:
    """
    简化版 PC 算法（Constraint-based 因果发现）。
    使用 Fisher-Z 条件独立性检验逐步剪枝完全无向图，
    再用 V-结构 + Meek R1 规则定向剩余边。
    依赖：numpy、scipy（requirements.txt 已有），无需新增依赖。
    启用门控由主进程 IPC 负责（结构化驳回样本 >= 200）；
    本引擎仅做纯数值计算，不访问数据库。
    """

    ALPHA = 0.05   # 条件独立性检验显著性水平

    # ── 偏相关系数（基于回归残差，支持任意条件集大小）───────────────
    @staticmethod
    def _partial_corr(data, x: int, y: int, z_set: frozenset) -> float:
        import numpy as np
        if not z_set:
            r_mat = np.corrcoef(data[:, x], data[:, y])
            return float(r_mat[0, 1])
        z_cols = sorted(z_set)
        Z = np.column_stack([data[:, i] for i in z_cols] + [np.ones(len(data))])
        def residual(col_idx):
            coef, _, _, _ = np.linalg.lstsq(Z, data[:, col_idx], rcond=None)
            return data[:, col_idx] - Z @ coef
        rx, ry = residual(x), residual(y)
        std_x, std_y = float(np.std(rx)), float(np.std(ry))
        if std_x < 1e-10 or std_y < 1e-10:
            return 0.0
        return float(np.dot(rx - rx.mean(), ry - ry.mean()) / (len(rx) * std_x * std_y))

    # ── Fisher-Z 条件独立性检验 ──────────────────────────────────────
    @classmethod
    def _cond_indep(cls, data, x: int, y: int, z_set: frozenset, n: int):
        import math
        from scipy import stats as sp_stats
        r = cls._partial_corr(data, x, y, z_set)
        r = max(-0.9999, min(0.9999, r))
        z_val = 0.5 * math.log((1.0 + r) / (1.0 - r))
        se = 1.0 / max(math.sqrt(max(n - len(z_set) - 3, 1)), 1e-6)
        p_val = 2.0 * (1.0 - sp_stats.norm.cdf(abs(z_val / se)))
        return p_val > cls.ALPHA, float(p_val), abs(r)

    # ── 主分析方法：PC skeleton + V-结构 + Meek R1 ──────────────────
    @classmethod
    def analyze(cls, col_names: list, data_matrix) -> dict:
        """
        col_names : list[str]      特征/目标列名
        data_matrix: np.ndarray   (n_samples, n_cols)
        返回: {ok, nodes, edges, n_edges_total, n_samples, algorithm}
        """
        import numpy as np
        from itertools import combinations

        n, p = data_matrix.shape
        if p < 2:
            return {'ok': False, 'error': '至少需要 2 个特征列'}
        if n < 10:
            return {'ok': False, 'error': f'样本量不足（{n} 行），至少需要 10 行'}

        # 标准化
        std = data_matrix.std(axis=0)
        std[std < 1e-10] = 1.0
        data = (data_matrix - data_matrix.mean(axis=0)) / std

        # Step 1：完全无向图
        adj = {i: set(range(p)) - {i} for i in range(p)}
        sep_sets = {}   # (i,j) -> frozenset 分离集

        # Step 2：PC skeleton — 按条件集大小从 0 逐步剪枝
        max_depth = min(3, p - 2)   # 最大条件集大小，限制运行时间
        for depth in range(max_depth + 1):
            to_remove = []
            for x in range(p):
                for y in sorted(adj[x]):
                    if y <= x:
                        continue
                    neighbors_x = adj[x] - {y}
                    if len(neighbors_x) < depth:
                        continue
                    found_sep = False
                    for z_tup in combinations(sorted(neighbors_x), depth):
                        z_set = frozenset(z_tup)
                        try:
                            indep, _, _ = cls._cond_indep(data, x, y, z_set, n)
                        except Exception:
                            indep = False
                        if indep:
                            to_remove.append((x, y))
                            sep_sets[(x, y)] = sep_sets[(y, x)] = z_set
                            found_sep = True
                            break
                    if found_sep:
                        break
            for x, y in to_remove:
                adj[x].discard(y)
                adj[y].discard(x)

        # Step 3：V-结构定向（x → z ← y，x 和 y 不相邻）
        oriented = {}   # (i,j): True 表示 i→j
        for z in range(p):
            potential_parents = [v for v in range(p) if z in adj[v]]
            for x, y in combinations(potential_parents, 2):
                if y not in adj[x]:                       # x 与 y 不相邻
                    sep = sep_sets.get((x, y), frozenset())
                    if z not in sep:                       # z 不在分离集中
                        oriented[(x, z)] = True
                        oriented[(y, z)] = True

        # Step 4：Meek R1（z→x，z 不邻接 y → 定向 x→y，避免新 V-结构）
        changed, iters = True, 0
        while changed and iters < 20:
            changed = False
            iters += 1
            for x in range(p):
                for y in sorted(adj[x]):
                    if (x, y) in oriented or (y, x) in oriented:
                        continue
                    for z in range(p):
                        if (z, x) in oriented and y not in adj.get(z, set()):
                            oriented[(x, y)] = True
                            changed = True
                            break

        # Step 5：组装边列表
        edges = []
        seen_pairs = set()
        for x in range(p):
            for y in sorted(adj[x]):
                pair = (min(x, y), max(x, y))
                if pair in seen_pairs:
                    continue
                seen_pairs.add(pair)
                r_abs = abs(cls._partial_corr(data, x, y, frozenset()))
                if (x, y) in oriented:
                    direction, from_n, to_n = 'causal', col_names[x], col_names[y]
                elif (y, x) in oriented:
                    direction, from_n, to_n = 'causal', col_names[y], col_names[x]
                else:
                    direction, from_n, to_n = 'undetermined', col_names[x], col_names[y]
                edges.append({
                    'from': from_n,
                    'to':   to_n,
                    'strength': round(r_abs, 3),
                    'direction': direction,
                })
        edges.sort(key=lambda e: e['strength'], reverse=True)
        return {
            'ok':           True,
            'nodes':        list(col_names),
            'edges':        edges[:50],          # 最多 50 条，避免前端过载
            'n_edges_total': len(edges),
            'n_samples':    int(n),
            'algorithm':    f'PC-simplified (Fisher-Z, alpha={cls.ALPHA}, max_depth={max_depth})',
        }


# ─────────────────────────────────────────────
# Phase 8 Stage 3 · 8.9 RAG 规则蒸馏引擎
# ─────────────────────────────────────────────
# 向量后端策略：
#   1. 优先使用 sentence-transformers bge-m3（安装时自动启用）
#   2. 降级：scikit-learn TF-IDF（无额外依赖，已在 requirements.txt）
# 存储：ml/models/rag_index/ 目录下 .npy 文件（numpy 格式）+ id_map.json
# ─────────────────────────────────────────────

class RagEngine:
    INDEX_DIR = os.path.join(os.path.dirname(__file__), 'models', 'rag_index')
    BGE_MODEL_NAME = 'BAAI/bge-m3'

    def __init__(self):
        self._st_model = None      # sentence-transformers 模型（懒加载）
        self._tfidf    = None      # TF-IDF 降级模型
        self._vectors: list = []   # [(vector_id: str, vec: np.ndarray)]
        self._id_map:  dict = {}   # {index: vector_id}
        self._backend  = 'none'    # 'bge-m3' | 'tfidf' | 'none'
        self._load_index()

    # ── 公开接口 ──────────────────────────────────────────────────────
    def embed(self, vector_id: str, text: str) -> dict:
        """嵌入一条规则文本并持久化到索引。"""
        vec = self._encode(text)
        if vec is None:
            return {'ok': False, 'error': '向量化失败（无可用后端）'}
        # 去重：若 vector_id 已存在则更新
        self._vectors = [(vid, v) for vid, v in self._vectors if vid != vector_id]
        self._vectors.append((vector_id, vec))
        self._save_index()
        return {'ok': True, 'vector_id': vector_id, 'backend': self._backend}

    def retrieve(self, query: str, top_k: int = 5) -> list:
        """按语义相似度检索最相近规则。"""
        if not self._vectors:
            return []
        q_vec = self._encode(query)
        if q_vec is None:
            return []
        import numpy as _np
        vecs = _np.stack([v for _, v in self._vectors])   # (N, D)
        sims = vecs.dot(q_vec)                              # cosine sim（已归一化）
        top_idx = _np.argsort(sims)[::-1][:top_k]
        return [
            {'vector_id': self._vectors[i][0], 'similarity': float(sims[i])}
            for i in top_idx if sims[i] > 0.01
        ]

    def rebuild(self, items: list) -> dict:
        """从外部传入 [{vector_id, text}] 重建完整索引。"""
        self._vectors = []
        failed = []
        for item in items:
            vec = self._encode(item.get('text', ''))
            if vec is not None:
                self._vectors.append((item['vector_id'], vec))
            else:
                failed.append(item.get('vector_id', '?'))
        self._save_index()
        return {'ok': True, 'count': len(self._vectors), 'failed': failed, 'backend': self._backend}

    def status(self) -> dict:
        return {
            'rule_count': len(self._vectors),
            'backend':    self._backend,
            'embed_model': self.BGE_MODEL_NAME if self._backend == 'bge-m3' else 'tfidf',
            'index_dir':  self.INDEX_DIR,
        }

    # ── 内部方法 ──────────────────────────────────────────────────────
    def _encode(self, text: str):
        """向量化文本（先尝试 bge-m3，降级到 TF-IDF）。"""
        import numpy as _np
        # 尝试 bge-m3
        if self._st_model is not None or self._backend == 'bge-m3':
            try:
                model = self._get_st_model()
                if model:
                    vec = model.encode(text, normalize_embeddings=True)
                    return _np.array(vec, dtype=_np.float32)
            except Exception:
                pass

        # TF-IDF 降级
        try:
            tfidf = self._get_tfidf(text)
            if tfidf is not None:
                mat = tfidf.transform([text])
                vec = _np.asarray(mat.todense(), dtype=_np.float32).flatten()
                norm = _np.linalg.norm(vec)
                return vec / norm if norm > 0 else vec
        except Exception:
            pass
        return None

    def _get_st_model(self):
        if self._st_model is not None:
            return self._st_model
        try:
            from sentence_transformers import SentenceTransformer
            self._st_model = SentenceTransformer(self.BGE_MODEL_NAME, device='cpu')
            self._backend  = 'bge-m3'
            return self._st_model
        except Exception:
            return None

    def _get_tfidf(self, new_text: str = ''):
        """惰性初始化 TF-IDF：用已有语料 + 新文本拟合。"""
        from sklearn.feature_extraction.text import TfidfVectorizer
        corpus = [text for _, vec in self._vectors]  # 已有语料（重建时可能为空）
        if new_text:
            corpus.append(new_text)
        if not corpus:
            return None
        if self._tfidf is None or new_text:
            self._tfidf = TfidfVectorizer(
                analyzer='char_wb', ngram_range=(2, 4), max_features=4096
            )
            self._tfidf.fit(corpus)
            self._backend = 'tfidf'
        return self._tfidf

    def _save_index(self):
        try:
            import numpy as _np, json as _json
            os.makedirs(self.INDEX_DIR, exist_ok=True)
            ids = [vid for vid, _ in self._vectors]
            vecs = [v.tolist() for _, v in self._vectors]
            with open(os.path.join(self.INDEX_DIR, 'rag_index.json'), 'w', encoding='utf-8') as f:
                _json.dump({'ids': ids, 'vectors': vecs, 'backend': self._backend}, f)
        except Exception as e:
            print(f'[RagEngine] 索引保存失败: {e}', flush=True)

    def _load_index(self):
        idx_file = os.path.join(self.INDEX_DIR, 'rag_index.json')
        if not os.path.exists(idx_file):
            return
        try:
            import numpy as _np, json as _json
            with open(idx_file, encoding='utf-8') as f:
                data = _json.load(f)
            ids  = data.get('ids', [])
            vecs = data.get('vectors', [])
            self._backend = data.get('backend', 'tfidf')
            self._vectors = [
                (vid, _np.array(v, dtype=_np.float32))
                for vid, v in zip(ids, vecs)
            ]
        except Exception as e:
            print(f'[RagEngine] 索引加载失败: {e}', flush=True)


# ─────────────────────────────────────────────
# HTTP 处理器
# ─────────────────────────────────────────────

# ─────────────────────────────────────────────
# #18/#25 P2：工艺隔离引擎注册表
# ─────────────────────────────────────────────
# 每个工艺一束引擎（training + 绑定其上的 prediction/reverse），独立 models/<process_code>/。
# similarity/anomaly/rag 无训练状态（按请求数据计算），全局共用。
_DEFAULT_PROCESS = TrainingEngine.DEFAULT_PROCESS_CODE
_engine_bundles = {}                   # process_code -> {'training','prediction','reverse'}
_engine_registry_lock = threading.Lock()

def _bundle_for(process_code: str = None):
    """按工艺返回（惰性创建并缓存）引擎束。process_code 缺省/空 → 默认工艺（needle_coke）。"""
    pc = process_code or _DEFAULT_PROCESS
    with _engine_registry_lock:
        b = _engine_bundles.get(pc)
        if b is None:
            t = TrainingEngine(pc)
            b = {'training': t, 'prediction': PredictionEngine(t), 'reverse': ReverseInferenceEngine(t)}
            _engine_bundles[pc] = b
        return b

def _engine_for(process_code: str = None):
    return _bundle_for(process_code)['training']

def _predict_engine_for(process_code: str = None):
    return _bundle_for(process_code)['prediction']

def _reverse_engine_for(process_code: str = None):
    return _bundle_for(process_code)['reverse']

# 全局引擎实例（向后兼容：默认工艺束。P3 各端点改按请求 process_code 路由后，
# 仍保留这些别名供未迁移的代码路径使用，指向默认工艺。）
_default_bundle = _bundle_for(_DEFAULT_PROCESS)
_training_engine = _default_bundle['training']
_prediction_engine = _default_bundle['prediction']
_reverse_engine = _default_bundle['reverse']
_rag_engine = RagEngine()              # Phase 8 Stage 3 · 8.9


def _parse_historian_xlsx(file_path: str, max_rows: int = 0) -> dict:
    """P0-B1：解析 DCS 历史导出 xlsx 首个 sheet 为行数组。

    - datetime/date 单元格转 ISO 字符串（无时区，本地墙钟时间，主进程统一规范化）
    - 其余单元格原样返回（数值/字符串/None）
    - 业务逻辑（布局识别/位号映射）全部在主进程做，此处只做纯文件读取
    """
    if not file_path or not os.path.exists(file_path):
        return {'ok': False, 'error': f'文件不存在: {file_path}'}
    try:
        import openpyxl
        from datetime import datetime, date
    except ImportError as e:
        return {'ok': False, 'error': f'openpyxl 未安装: {e}'}
    try:
        wb = openpyxl.load_workbook(file_path, read_only=True, data_only=True)
        ws = wb.worksheets[0]
        rows = []
        total = 0
        for row in ws.iter_rows(values_only=True):
            total += 1
            if max_rows and len(rows) >= max_rows:
                continue  # 继续数总行数但不再收集
            cells = []
            for c in row:
                if isinstance(c, datetime):
                    cells.append(c.strftime('%Y-%m-%dT%H:%M:%S'))
                elif isinstance(c, date):
                    cells.append(c.strftime('%Y-%m-%d'))
                else:
                    cells.append(c)
            rows.append(cells)
        wb.close()
        return {'ok': True, 'rows': rows, 'total_rows': total}
    except Exception as e:
        return {'ok': False, 'error': f'xlsx 解析失败: {e}'}


##############################################################################
# P0-B2 OCR 录入（PaddleOCR 可选依赖）
##############################################################################

_paddleocr_instance = None   # 懒加载单例，避免 import 时阻塞启动

def _ocr_extract_handler(payload: dict) -> dict:
    """P0-B2 OCR 录入：把 base64 图像送 PaddleOCR 识别，返回文本块列表。
    PaddleOCR 未安装时返回 {available:false, error}，主进程据此显示提示而非崩溃。
    安全约束：
      - 临时文件写入后立即删除（PaddleOCR 只接受文件路径）
      - 审计日志由主进程写，本函数不返回图像内容本身
    """
    global _paddleocr_instance
    image_base64 = payload.get('image_base64', '')
    if not image_base64:
        return {'available': True, 'results': []}
    # 懒加载，首次调用才 import（避免未安装时影响其他功能）
    if _paddleocr_instance is None:
        try:
            from paddleocr import PaddleOCR  # noqa: PLC0415
        except ImportError as e:
            return {'available': False, 'error': f'PaddleOCR 未安装: {e}'}
        # PaddleOCR 3.x 删除了 show_log，并把 use_angle_cls 改名为 use_textline_orientation；
        # 2.x 不认识新名。逐个 kwargs 组合尝试，兼容两代版本。
        _last_err = None
        # enable_mkldnn=False：规避部分 CPU 上 paddle oneDNN 推理崩溃
        # (ConvertPirAttribute2RuntimeAttribute not support)。
        for _kwargs in (
            {'use_textline_orientation': True, 'lang': 'ch', 'enable_mkldnn': False},  # 3.x
            {'use_angle_cls': True, 'lang': 'ch', 'show_log': False},                  # 2.x
            {'lang': 'ch'},                                                            # 兜底
        ):
            try:
                _paddleocr_instance = PaddleOCR(**_kwargs)
                break
            except Exception as e:  # noqa: BLE001 — 参数不被认可时换下一组
                _last_err = e
        if _paddleocr_instance is None:
            return {'available': False, 'error': f'PaddleOCR 初始化失败: {_last_err}'}
    import base64
    import tempfile
    try:
        img_bytes = base64.b64decode(image_base64)
    except Exception as e:
        return {'available': True, 'results': [], 'error': f'图像解码失败: {e}'}
    tmp_path = None
    try:
        with tempfile.NamedTemporaryFile(suffix='.png', delete=False) as tmp:
            tmp.write(img_bytes)
            tmp_path = tmp.name
        # 3.x 移除了 ocr() 的 cls 参数；先按新签名调，TypeError 再回退旧签名。
        try:
            raw = _paddleocr_instance.ocr(tmp_path)
        except TypeError:
            raw = _paddleocr_instance.ocr(tmp_path, cls=True)
    except Exception as e:
        return {'available': True, 'results': [], 'error': f'OCR 识别失败: {e}'}
    finally:
        if tmp_path:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
    results = _parse_ocr_raw(raw)
    return {'available': True, 'results': results}


def _parse_ocr_raw(raw) -> list:
    """兼容 PaddleOCR 2.x / 3.x 两种返回结构，统一成 [{text, box, confidence}]。
      - 2.x：raw[0] 为 [[box, (text, conf)], ...]
      - 3.x：raw[0] 为 dict（含 rec_texts / rec_scores / rec_polys|dt_polys）
    """
    results = []
    if not raw:
        return results
    first = raw[0]
    # 3.x：dict 结构
    if isinstance(first, dict):
        texts = first.get('rec_texts') or []
        scores = first.get('rec_scores') or []
        polys = first.get('rec_polys')
        if polys is None:
            polys = first.get('dt_polys') or []
        for i, text in enumerate(texts):
            conf = float(scores[i]) if i < len(scores) else 0.0
            box = polys[i] if i < len(polys) else []
            # numpy 数组转普通 list，保证 JSON 可序列化
            if hasattr(box, 'tolist'):
                box = box.tolist()
            results.append({'text': text, 'box': box, 'confidence': conf})
        return results
    # 2.x：[[box, (text, conf)], ...]
    for line in first:
        try:
            box, (text, conf) = line
        except (ValueError, TypeError):
            continue
        if hasattr(box, 'tolist'):
            box = box.tolist()
        results.append({'text': text, 'box': box, 'confidence': float(conf)})
    return results


def _parse_lab_xlsx(file_path: str) -> dict:
    """P0-B3 化验报告（LIMS）模板解析：openpyxl 读 xlsx 首个 sheet，
    返回所有非空单元格坐标列表 [[row_idx, col_idx, value], ...]，
    供主进程按模板映射（固定坐标/表头定位两种模式）提取字段值。
    """
    if not file_path or not os.path.exists(file_path):
        return {'ok': False, 'error': f'文件不存在: {file_path}'}
    try:
        import openpyxl
        from datetime import datetime, date
    except ImportError as e:
        return {'ok': False, 'error': f'openpyxl 未安装: {e}'}
    try:
        wb = openpyxl.load_workbook(file_path, read_only=True, data_only=True)
        ws = wb.worksheets[0]
        cells = []
        for r_idx, row in enumerate(ws.iter_rows(values_only=True), start=1):
            for c_idx, val in enumerate(row, start=1):
                if val is None:
                    continue
                if isinstance(val, datetime):
                    cells.append([r_idx, c_idx, val.strftime('%Y-%m-%dT%H:%M:%S')])
                elif isinstance(val, date):
                    cells.append([r_idx, c_idx, val.strftime('%Y-%m-%d')])
                else:
                    cells.append([r_idx, c_idx, val])
        row_count = ws.max_row or 0
        col_count = ws.max_column or 0
        wb.close()
        return {'ok': True, 'cells': cells, 'row_count': row_count, 'col_count': col_count}
    except Exception as e:
        return {'ok': False, 'error': f'xlsx 解析失败: {e}'}


class MLHandler(BaseHTTPRequestHandler):

    _MAX_BODY_SIZE = 50 * 1024 * 1024  # 50 MB

    # 单连接读写超时（秒）：防止某个客户端只发了 Content-Length 却不发 body
    # （或读到一半断开）时，处理线程在 rfile.read() 上无限阻塞、泄漏线程。
    # BaseHTTPRequestHandler 会用此值给底层 socket 设 settimeout，超时即抛错并断连。
    timeout = 60

    def do_POST(self):
        # 本地鉴权：token 不匹配则拒绝（开发模式下 ML_AUTH_TOKEN 为空则跳过）
        if ML_AUTH_TOKEN:
            token = self.headers.get('X-ML-Token', '')
            if token != ML_AUTH_TOKEN:
                self._send_error(403, 'Unauthorized: invalid or missing X-ML-Token')
                return

        content_length = int(self.headers.get('Content-Length', 0))
        if content_length > self._MAX_BODY_SIZE:
            self._send_error(413, f'请求体过大（最大 {self._MAX_BODY_SIZE // 1024 // 1024} MB）')
            return
        body = self.rfile.read(content_length)
        try:
            payload = json.loads(body) if body else {}
        except json.JSONDecodeError:
            self._send_error(400, 'Invalid JSON')
            return

        # #18/#25 P3：按请求 process_code 路由到对应工艺引擎束（缺省→默认工艺 needle_coke）。
        # 下方 do_POST 内一律用 _te/_pe/_re 局部变量（do_GET 仍用默认全局，互不影响）。
        _pc = payload.get('process_code') if isinstance(payload, dict) else None
        _te = _engine_for(_pc)
        _pe = _predict_engine_for(_pc)
        _re = _reverse_engine_for(_pc)

        try:
            if self.path == '/predict':
                result = _pe.predict(payload.get('task_context', payload))

            elif self.path == '/health':
                result = {
                    'status': 'ok',
                    'version': 'v2.0.0',
                    'model_loaded': len(_te._models) > 0,
                    'sample_count': len(_te._data_pool),
                }

            elif self.path == '/train':
                # 接收 JSON 样本列表: { "samples": [...] }
                samples = payload.get('samples', [])
                result = _te.add_samples(samples)

            elif self.path == '/train_from_excel':
                # 接收文件路径: { "file_path": "..." }
                file_path = payload.get('file_path', '')
                result = _te.train_from_excel(file_path)

            elif self.path == '/validate_excel':
                # 训练前只读预检：{ "file_path": "..." } → 列匹配/行有效性/池内重复统计
                file_path = payload.get('file_path', '')
                result = _te.validate_excel(file_path)

            elif self.path == '/parse_historian_xlsx':
                # P0-B1 历史数据导入网关：openpyxl 读 DCS 历史导出 xlsx 首个 sheet，
                # 返回行数组（datetime 单元格转 ISO 字符串，业务解析在主进程做）。
                # max_rows=0 表示不限（仍受调用方上限约束）。
                result = _parse_historian_xlsx(
                    payload.get('file_path', ''),
                    int(payload.get('max_rows', 0) or 0),
                )

            elif self.path == '/parse_lab_xlsx':
                # P0-B3 化验报告模板解析：返回所有非空单元格坐标 [[r,c,v],...]，
                # 供主进程按模板映射（固定坐标/表头定位两种模式）提取字段值。
                result = _parse_lab_xlsx(payload.get('file_path', ''))

            elif self.path == '/ocr_extract':
                # P0-B2 OCR 录入：PaddleOCR 可选依赖，未安装时返回 {available:false}。
                # 接收 base64 编码图像，返回识别文本块列表。
                # 安全：图像数据临时落磁盘（PaddleOCR 要求文件输入），立即删除；审计日志不含图像内容。
                result = _ocr_extract_handler(payload)

            elif self.path == '/prop_lookup':
                # G6：热力学物性查询（CoolProp 可选，缺失时 source='none'，主进程回退关联式）。
                # 输入：{fluid, T_C, P_MPa}；输出：{rho,mu,cp,h,psat,tsat,source}
                result = _prop_lookup_handler(payload)

            elif self.path == '/similar_episodes':
                # G8：MASS 历史相似工况检索（纯 numpy FFT）。主进程供 query/series 数组，
                # 本端点只做 z-规格化距离计算 + top-k 排序（无 DB 访问）。
                result = _similar_episodes_handler(payload)

            elif self.path == '/export_template':
                output_path = payload.get('output_path') or os.path.join(ML_MODEL_DIR, 'training_template.xlsx')
                result = _te.export_template(output_path)

            elif self.path == '/set_schema':
                feature_cols = payload.get('feature_cols', [])
                label_cols   = payload.get('label_cols', [])
                model_type   = payload.get('model_type', 'xgboost')
                monotonic    = payload.get('monotonic') or {}   # P6-2 单调约束
                hyperparam_search = payload.get('hyperparam_search', True)  # P6-3 超参搜索开关
                baselines    = payload.get('baselines') or {}    # P6-5 灰箱物理基线
                chained_targets = payload.get('chained_targets', False)  # P6-6 链式多目标
                result = _te.set_schema(feature_cols, label_cols, model_type, monotonic, hyperparam_search, baselines, chained_targets)

            elif self.path == '/reverse_infer':
                result = _re.infer(payload)

            elif self.path == '/reverse_infer_submit':
                # #24：异步反算——提交后立即返回 job_id，真正计算在后台线程跑
                result = _re.submit(payload)

            elif self.path == '/reverse_infer_status':
                # #24：轮询反算任务状态（进度 / 完成结果 / 错误）
                result = _re.get_job()

            elif self.path == '/reverse_infer_cancel':
                # #24：请求中断当前反算
                result = _re.cancel_job()

            elif self.path == '/suggest_sampling':
                # P5-4/G4：主动采样建议（LHS 候选 + GP(EI/纯探索) 或 区间宽+OOD 评分 + 物理极限过滤）
                result = _suggest_sampling_handler(_te, payload)

            elif self.path == '/discover_correlations':
                # G5：符号回归机理发现（SINDy，特征库 + LASSO/BIC 稀疏拟合 + 可读工程公式）
                result = _discover_correlations_handler(_te, payload)

            elif self.path == '/drift_status':
                context = payload.get('context', payload)
                result  = _te.compute_drift_status(context)

            elif self.path == '/training_versions':
                result = {'ok': True, 'versions': _te.get_versions()}

            elif self.path == '/get_version_snapshot':
                # P6-8：读取训练集版本快照文件
                version_id = int(payload.get('version_id', 0))
                snap_path = os.path.join(_te.VERSION_SNAPSHOTS_DIR,
                                          f'{version_id}.json')
                if os.path.exists(snap_path):
                    with open(snap_path, 'r', encoding='utf-8') as _sf:
                        result = {'ok': True, 'snapshot': json.load(_sf)}
                else:
                    result = {'ok': False, 'error': f'快照文件不存在（版本 v{version_id}）'}

            elif self.path == '/clear_data':
                result = _te.clear_data()

            elif self.path == '/train_status':
                result = _te.get_status()

            elif self.path == '/cluster_info':
                # ADV-4: 返回当前 K-Means 分群信息
                result = {
                    'ok': True,
                    'n_clusters': _te._n_clusters,
                    'cluster_sample_counts': _te._cluster_sample_counts,
                    'cluster_centers': _te._cluster_centers,
                    'has_cluster_models': len(_te._cluster_models) > 0,
                    'min_samples_required': _te.KMEANS_MIN_SAMPLES,
                    'current_sample_count': len(_te._data_pool),
                }

            elif self.path == '/dag_analysis':
                # 接收 {col_names: [...], data: [[...], ...]}
                # 数据由主进程从 DB 聚合后传入；本端点只做纯数值计算
                col_names = payload.get('col_names', [])
                data_rows = payload.get('data', [])
                if not col_names or not data_rows:
                    result = {'ok': False, 'error': '缺少 col_names 或 data 字段'}
                else:
                    try:
                        import numpy as np
                        data_matrix = np.array(data_rows, dtype=np.float64)
                        result = DagAnalysisEngine.analyze(col_names, data_matrix)
                    except Exception as dag_err:
                        traceback.print_exc()
                        result = {'ok': False, 'error': f'DAG 分析失败: {dag_err}'}

            elif self.path == '/update_bbn':
                # DR-8：贝叶斯 BBN 条件概率增量更新
                # 接收 {parent, child, rejection_type, current_p_value, current_sample_count}
                # 返回 {ok, parent, child, new_p_value, new_sample_count, delta_p}
                # 主进程负责持久化到 causal_edges 表，本端点只做 Laplace 平滑计算
                parent = payload.get('parent', '')
                child  = payload.get('child', '')
                rejection_type = payload.get('rejection_type', 'generic')
                current_p   = float(payload.get('current_p_value', 0.5))
                current_cnt = int(payload.get('current_sample_count', 0))

                if not parent or not child:
                    result = {'ok': False, 'error': 'parent 和 child 不能为空'}
                else:
                    try:
                        cpt = BayesianBeliefUpdater.compute_new_cpt(
                            current_p=current_p,
                            current_count=current_cnt,
                            expert_rejection_type=rejection_type
                        )
                        result = {
                            'ok': True,
                            'parent': parent,
                            'child': child,
                            'new_p_value': cpt['new_p_value'],
                            'new_sample_count': cpt['new_sample_count'],
                            'delta_p': cpt['delta_p'],
                            'rejection_type': cpt['rejection_type'],
                        }
                    except Exception as bbn_err:
                        traceback.print_exc()
                        result = {'ok': False, 'error': f'BBN 更新计算失败: {bbn_err}'}

            # ── Phase 8 Stage 3 · 8.9 RAG 规则蒸馏端点 ──────────────────────
            elif self.path == '/rag/embed':
                # 嵌入并持久化一条规则文本
                # 入参: {vector_id: str, text: str}
                vector_id = payload.get('vector_id', '')
                text      = payload.get('text', '')
                if not vector_id or not text:
                    result = {'ok': False, 'error': 'vector_id 和 text 不能为空'}
                else:
                    result = _rag_engine.embed(vector_id, text)

            elif self.path == '/rag/retrieve':
                # 语义检索最相近规则
                # 入参: {query: str, top_k?: int}
                query = payload.get('query', '')
                top_k = min(int(payload.get('top_k', 5)), 20)
                if not query:
                    result = {'ok': False, 'error': 'query 不能为空'}
                else:
                    hits  = _rag_engine.retrieve(query, top_k)
                    result = {'ok': True, 'hits': hits, 'total': len(hits)}

            elif self.path == '/rag/rebuild':
                # 从外部语料重建完整索引
                # 入参: {items: [{vector_id, text}]}
                items = payload.get('items', [])
                result = _rag_engine.rebuild(items)
            # ──────────────────────────────────────────────────────────────────

            else:
                self._send_error(404, 'Not Found')
                return

            self._send_json(result)

        except Exception as e:
            traceback.print_exc()
            self._send_error(500, str(e))

    def do_GET(self):
        # 本地鉴权
        if ML_AUTH_TOKEN:
            token = self.headers.get('X-ML-Token', '')
            if token != ML_AUTH_TOKEN:
                self._send_error(403, 'Unauthorized: invalid or missing X-ML-Token')
                return

        if self.path == '/health':
            self._send_json({
                'status': 'ok',
                'version': 'v2.0.0',
                'model_loaded': len(_training_engine._models) > 0,
            })
        elif self.path == '/train_status':
            self._send_json(_training_engine.get_status())
        elif self.path == '/rag/status':
            # Phase 8 Stage 3 · 8.9 RAG 状态（规则数 / 向量后端 / 索引目录）
            self._send_json(_rag_engine.status())
        else:
            self._send_error(404, 'Not Found')

    def _send_json(self, data: dict):
        response = json.dumps(data, ensure_ascii=False).encode('utf-8')
        self.send_response(200)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(response)))
        self.end_headers()
        self.wfile.write(response)

    def _send_error(self, code: int, message: str):
        response = json.dumps({'error': message}, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(response)))
        self.end_headers()
        self.wfile.write(response)

    def log_message(self, format, *args):
        path = getattr(self, 'path', '<no-path>')
        print(f'[ML] {path} {args[0]}')


# ─────────────────────────────────────────────
# 工具函数
# ─────────────────────────────────────────────
def _now_iso() -> str:
    from datetime import datetime, timezone
    return datetime.now(timezone.utc).isoformat()


def _prop_lookup_coolprop(fluid: str, T_C: float, P_MPa: float) -> dict:
    """G6：通过 CoolProp 查询热力学物性。

    输入：流体名（CoolProp 标准名，如 'Water'/'Propane'）、温度（°C）、压力（MPa）。
    输出：密度 rho(kg/m³)、动力粘度 mu(Pa·s)、等压热容 cp(J/kg/K)、
          比焓 h(J/kg)、饱和压力 psat(MPa)、饱和温度 tsat(°C)。
    任一属性查询失败则对应键缺失，不整体报错。
    """
    CP = _CP  # 模块级别已导入
    T_K = T_C + 273.15
    P_Pa = P_MPa * 1e6
    result = {'source': 'coolprop', 'ok': True}

    # 主要工况热力学属性（在临界点附近可能报错，单独 try）
    for key, prop in [('rho', 'D'), ('mu', 'V'), ('cp', 'C'), ('h', 'H')]:
        try:
            val = CP.PropsSI(prop, 'T', T_K, 'P', P_Pa, fluid)
            if math.isfinite(val):
                result[key] = round(val, 6)
        except Exception:
            pass

    # 饱和压力（饱和液相，Q=0）
    try:
        psat_pa = CP.PropsSI('P', 'Q', 0, 'T', T_K, fluid)
        if math.isfinite(psat_pa) and psat_pa > 0:
            result['psat'] = round(psat_pa / 1e6, 8)  # 转 MPa，高精度保留
    except Exception:
        pass

    # 饱和温度（饱和液相，Q=0）
    try:
        tsat_k = CP.PropsSI('T', 'Q', 0, 'P', P_Pa, fluid)
        if math.isfinite(tsat_k):
            result['tsat'] = round(tsat_k - 273.15, 4)
    except Exception:
        pass

    return result


def _prop_lookup_handler(payload: dict) -> dict:
    """G6：/prop_lookup 路由处理器。优先 CoolProp，CoolProp 缺失时返回 source='none'。

    前端（主进程）在收到 source='none' 时会自动回退到 prop-correlation-service 的
    关联式注册表（Antoine / polynomial），两层配合实现"CoolProp 缺失路径独立可用"。
    """
    fluid  = payload.get('fluid', '')
    T_C    = payload.get('T_C')
    P_MPa  = payload.get('P_MPa')

    if not fluid:
        return {'ok': False, 'error': 'fluid 参数不能为空'}
    if T_C is None or not math.isfinite(float(T_C)):
        return {'ok': False, 'error': 'T_C 无效（需为有限数，单位 °C）'}
    if P_MPa is None or not math.isfinite(float(P_MPa)):
        return {'ok': False, 'error': 'P_MPa 无效（需为有限数，单位 MPa）'}

    T_C = float(T_C)
    P_MPa = float(P_MPa)

    if COOLPROP_AVAILABLE:
        try:
            return _prop_lookup_coolprop(fluid, T_C, P_MPa)
        except Exception as e:
            return {'ok': False, 'source': 'coolprop', 'error': str(e)}
    else:
        return {'ok': True, 'source': 'none',
                'message': 'CoolProp 未安装；主进程将回退到关联式注册表',
                'coolprop_available': False}


def main():
    _start_parent_watchdog()  # 父进程被强杀后自毁，防僵尸进程残留
    # ThreadingHTTPServer：每个连接独立线程处理。
    # 旧版用单线程 HTTPServer 存在致命缺陷——任一慢请求（/train、/dag_analysis、
    # 大数据 /predict）或一个卡住的客户端连接（只发请求头不发 body）都会独占唯一线程，
    # 导致 /health 健康检查超时 → Electron 误判服务"离线"→ kill + 重启 → 反复重启死循环。
    # 改为多线程后，健康检查与长任务互不阻塞，从根本上消除"假死触发重启"问题。
    # daemon_threads=True：主进程退出时工作线程随之结束，不残留僵尸线程。
    server = ThreadingHTTPServer(('127.0.0.1', ML_PORT), MLHandler)
    server.daemon_threads = True
    print(f'[ML Service] 启动成功，端口: {ML_PORT}'
          + (f'（父进程看门狗已启用，PID={ML_PARENT_PID}）' if ML_PARENT_PID > 0 else ''))
    print(f'[ML Service] 端点: POST /predict /train /train_from_excel /clear_data /train_status /similar_episodes')
    print(f'[ML Service] 端点: POST /set_schema /reverse_infer /drift_status /training_versions /export_template')
    print(f'[ML Service] 端点: POST /prop_lookup (G6, CoolProp={COOLPROP_AVAILABLE})')
    print(f'[ML Service] 端点: GET  /health /train_status')
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print('\n[ML Service] 停止')
        server.server_close()


if __name__ == '__main__':
    main()
