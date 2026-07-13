# W2-2 拆分自 server.py（2026-07-02 逐字搬运，行为不变）。
# GP-BO/DoE 采样建议：LHS + Expected Improvement。
import math
from engines.common import _try_import_ml, _num_finite, _predict_model

def _lhs_unit(np, n_samples, n_dims, rng):
    """拉丁超立方在单位超立方 [0,1]^d 抽样（纯 numpy，分层去重）。"""
    out = np.zeros((n_samples, n_dims))
    for d in range(n_dims):
        perm = rng.permutation(n_samples)
        out[:, d] = (perm + rng.random(n_samples)) / n_samples
    return out


def _expected_improvement(np, mu, sigma, y_best, sp_stats=None, xi=0.01, sense='minimize'):
    """返回指定优化方向的 Expected Improvement。

    minimize：改进 = y_best - mu - xi；maximize：改进 = mu - y_best - xi。
    ``sense`` 缺省为 minimize，以兼容主动采样独立入口的历史语义；DOE
    战役会显式传入其 objective_sense。
    """
    raw_sigma = np.asarray(sigma, dtype=float)
    zero_sigma = raw_sigma <= 1e-9
    sigma = np.maximum(raw_sigma, 1e-9)
    mu = np.asarray(mu, dtype=float)
    imp = (mu - y_best - xi) if sense == 'maximize' else (y_best - mu - xi)
    z = imp / sigma
    if sp_stats is not None:
        cdf = sp_stats.norm.cdf(z); pdf = sp_stats.norm.pdf(z)
    else:
        cdf = 0.5 * (1.0 + np.vectorize(math.erf)(z / math.sqrt(2.0)))
        pdf = np.exp(-0.5 * z * z) / math.sqrt(2.0 * math.pi)
    ei = imp * cdf + sigma * pdf
    ei[zero_sigma] = 0.0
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
    # 独立主动采样入口延续旧版固定最小化语义；DOE 战役显式透传 maximize/minimize。
    sense = 'maximize' if payload.get('sense') == 'maximize' else 'minimize'
    top_k = int(payload.get('top_k', 5) or 5)
    target = payload.get('target')            # 主质量目标（缺省取第一个）
    feature_cols = list(engine._feature_cols)
    # 主目标：DOE 已显式声明 objective 时必须精确命中，绝不可静默回退到首个模型目标。
    # 未带 target 的独立主动采样入口保留历史兼容行为，才可回退第一个可用目标。
    available_targets = sorted(str(key) for key in engine._models.keys())
    if target:
        if target not in engine._models:
            return {
                'ok': False,
                'code': 'TARGET_UNAVAILABLE',
                'error': '指定优化目标不在当前训练模型中',
                'available_targets': available_targets,
            }
        tgt = target
    else:
        tgt = engine._target_cols[0] if engine._target_cols else None
    if tgt is None:
        return {'ok': False, 'code': 'TARGET_UNAVAILABLE', 'error': '当前模型没有可用优化目标', 'available_targets': available_targets}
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
                            y_best = float(np.max(yh)) if sense == 'maximize' else float(np.min(yh))
                            scores = _expected_improvement(
                                np, gp_mu, gp_sigma, y_best, sp_stats=sp_stats, sense=sense
                            )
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
            'target': tgt, 'available_targets': available_targets,
            'n_candidates': int(cand.shape[0]), 'adjustable': adj}
