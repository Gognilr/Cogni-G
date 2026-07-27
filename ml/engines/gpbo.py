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


# C2b：受限 BO 的机理关联式区间校核。这里刻意不复用字符串表达式或 eval：
# 只消费 TS 端已经校验/解析过的受限 AST，且任一无法证明安全的 hard 约束都会拒绝候选。
def _interval_ast(node, values):
    """计算受限 AST 的保守区间；数值为 (lo, hi)，布尔为 True/False/None（未能证明）。"""
    if not isinstance(node, dict):
        raise ValueError('关联式 AST 节点无效')
    typ = node.get('t')
    if typ == 'const':
        v = float(node.get('v'))
        if not math.isfinite(v):
            raise ValueError('关联式常量非有限数')
        return (v, v)
    if typ == 'field':
        code = str(node.get('code') or '')
        value = values.get(code)
        if not (isinstance(value, (list, tuple)) and len(value) == 2):
            raise ValueError('缺少字段区间: ' + code)
        lo, hi = float(value[0]), float(value[1])
        if not (math.isfinite(lo) and math.isfinite(hi) and lo <= hi):
            raise ValueError('字段区间无效: ' + code)
        return (lo, hi)
    if typ == 'not':
        result = _interval_ast(node.get('x'), values)
        return None if result is None else not result
    if typ == 'fn':
        name = node.get('name'); args = [_interval_ast(x, values) for x in (node.get('args') or [])]
        if any(not isinstance(x, tuple) for x in args):
            raise ValueError('数值函数包含未证明的布尔表达式')
        a = args[0]
        if name == 'abs':
            return (0.0, max(abs(a[0]), abs(a[1]))) if a[0] <= 0 <= a[1] else (min(abs(a[0]), abs(a[1])), max(abs(a[0]), abs(a[1])))
        if name == 'sqrt':
            if a[0] < 0: raise ValueError('sqrt 区间跨越负数')
            return (math.sqrt(a[0]), math.sqrt(a[1]))
        if name == 'exp': return (math.exp(a[0]), math.exp(a[1]))
        if name == 'ln':
            if a[0] <= 0: raise ValueError('ln 区间包含非正数')
            return (math.log(a[0]), math.log(a[1]))
        if name in ('min', 'max'):
            b = args[1]
            return (min(a[0], b[0]), min(a[1], b[1])) if name == 'min' else (max(a[0], b[0]), max(a[1], b[1]))
        if name == 'pow':
            b = args[1]
            if b[0] != b[1]: raise ValueError('pow 指数必须是确定常量')
            p = b[0]
            if a[0] < 0 and abs(p - round(p)) > 1e-12: raise ValueError('负数区间不能作非整数幂')
            points = [a[0] ** p, a[1] ** p]
            if a[0] <= 0 <= a[1] and p > 0: points.append(0.0)
            return (min(points), max(points))
        raise ValueError('不支持的函数: ' + str(name))
    if typ != 'bin': raise ValueError('未知关联式 AST 节点')
    op = node.get('op'); l = _interval_ast(node.get('l'), values); r = _interval_ast(node.get('r'), values)
    if op in ('and', 'or'):
        if not isinstance(l, (bool, type(None))) or not isinstance(r, (bool, type(None))): raise ValueError('逻辑表达式操作数无效')
        if op == 'and': return False if l is False or r is False else (True if l is True and r is True else None)
        return True if l is True or r is True else (False if l is False and r is False else None)
    if not isinstance(l, tuple) or not isinstance(r, tuple): raise ValueError('算术表达式操作数无效')
    if op == '+': return (l[0] + r[0], l[1] + r[1])
    if op == '-': return (l[0] - r[1], l[1] - r[0])
    if op == '*':
        xs = (l[0]*r[0], l[0]*r[1], l[1]*r[0], l[1]*r[1]); return (min(xs), max(xs))
    if op == '/':
        if r[0] <= 0 <= r[1]: raise ValueError('除数区间跨越零')
        xs = (l[0]/r[0], l[0]/r[1], l[1]/r[0], l[1]/r[1]); return (min(xs), max(xs))
    if op == '>': return True if l[0] > r[1] else (False if l[1] <= r[0] else None)
    if op == '>=': return True if l[0] >= r[1] else (False if l[1] < r[0] else None)
    if op == '<': return True if l[1] < r[0] else (False if l[0] >= r[1] else None)
    if op == '<=': return True if l[1] <= r[0] else (False if l[0] > r[1] else None)
    if op == '==': return True if l == r and l[0] == l[1] else (False if l[1] < r[0] or r[1] < l[0] else None)
    if op == '!=': return True if l[1] < r[0] or r[1] < l[0] else (False if l == r and l[0] == l[1] else None)
    raise ValueError('不支持的运算符: ' + str(op))


def _mechanism_interval_check(mechanisms, intervals, basis_intervals):
    """所有 hard 关联式都必须被区间算术证明成立；返回可审计的失败首因。"""
    evidence = []
    for rule in mechanisms or []:
        name = str(rule.get('name') or ('机制关联式#' + str(rule.get('id', '?'))))
        try:
            output = _interval_ast(rule.get('expr'), intervals)
            criterion = rule.get('criterion_type')
            if criterion == 'boolean': passed = output is True; detail = {'result': output}
            elif not isinstance(output, tuple): raise ValueError('数值关联式返回了布尔值')
            elif criterion == 'range':
                lo, hi = rule.get('range_lo'), rule.get('range_hi')
                passed = (lo is None or output[0] >= float(lo)) and (hi is None or output[1] <= float(hi))
                detail = {'interval': [output[0], output[1]], 'range': [lo, hi]}
            elif criterion == 'ratio':
                basis = _interval_ast(rule.get('expr'), basis_intervals)
                if not isinstance(basis, tuple): raise ValueError('机理基准表达式不是数值')
                blo, bhi = float(basis[0]), float(basis[1])
                if blo <= 0 <= bhi: raise ValueError('机理基准区间跨越零')
                values = (output[0]/blo, output[0]/bhi, output[1]/blo, output[1]/bhi)
                rlo, rhi = min(values), max(values); limit = abs(float(rule.get('deviation_pct') or 0)) / 100.0
                passed = rlo >= 1.0 - limit and rhi <= 1.0 + limit
                detail = {'target_interval': [output[0], output[1]], 'basis_interval': [blo, bhi], 'ratio_interval': [rlo, rhi], 'limit_pct': limit * 100.0}
            else: raise ValueError('未知机制判据')
            evidence.append({'id': rule.get('id'), 'name': name, 'passed': passed, **detail})
            if not passed: return False, evidence, 'MECHANISM_INTERVAL_UNPROVEN: ' + name
        except Exception as exc:
            evidence.append({'id': rule.get('id'), 'name': name, 'passed': False, 'error': str(exc)})
            return False, evidence, 'MECHANISM_INTERVAL_UNAVAILABLE: ' + name + ' (' + str(exc) + ')'
    return True, evidence, None


def _constrained_candidate_mask(np, cand, adj, medians, limits, step_limits, current_values, uncertainty, mechanisms):
    """在采集函数评分前应用硬极值、步限与 hard 机理区间约束。"""
    keep = np.ones(cand.shape[0], dtype=bool)
    reasons = {}
    baseline = dict(medians or {})
    supplied_current = {
        k: v for k, v in (current_values or {}).items()
        if isinstance(v, (int, float)) and math.isfinite(v)
    }
    baseline.update(supplied_current)
    for j, field in enumerate(adj):
        if field in limits:
            lo, hi = float(limits[field][0]), float(limits[field][1])
            bad = (cand[:, j] < lo) | (cand[:, j] > hi)
            for i in np.where(bad)[0]: reasons[int(i)] = 'HARD_LIMIT_EXCEEDED: ' + field
            keep &= ~bad
        if field in step_limits:
            # max_step_change 的基准必须来自本次明确传入的当前值。训练中位数仅可用于
            # 填充非可调特征，不能冒充设备当前工况，否则会放行超步长建议。
            base = supplied_current.get(field); maximum = step_limits[field]
            if not isinstance(base, (int, float)) or not math.isfinite(base):
                keep[:] = False
                return keep, reasons, 'MAX_STEP_BASELINE_UNAVAILABLE: ' + field, []
            bad = np.abs(cand[:, j] - float(base)) > float(maximum)
            for i in np.where(bad)[0]: reasons[int(i)] = 'MAX_STEP_EXCEEDED: ' + field
            keep &= ~bad
    interval_evidence = []
    if mechanisms:
        for i in np.where(keep)[0]:
            target_intervals = {}; basis_intervals = {}
            for field, base in baseline.items():
                if not isinstance(base, (int, float)) or not math.isfinite(base): continue
                radius = uncertainty.get(field)
                if not isinstance(radius, (int, float)) or not math.isfinite(radius) or radius < 0:
                    reasons[int(i)] = 'MECHANISM_INTERVAL_UNAVAILABLE: 缺少精度区间 ' + field
                    keep[i] = False; break
                basis_intervals[field] = (float(base) - float(radius), float(base) + float(radius))
                target_intervals[field] = basis_intervals[field]
            if not keep[i]: continue
            for j, field in enumerate(adj):
                radius = uncertainty.get(field)
                if not isinstance(radius, (int, float)) or not math.isfinite(radius) or radius < 0:
                    reasons[int(i)] = 'MECHANISM_INTERVAL_UNAVAILABLE: 缺少精度区间 ' + field
                    keep[i] = False; break
                value = float(cand[i, j]); target_intervals[field] = (value - float(radius), value + float(radius))
            if not keep[i]: continue
            passed, evidence, reason = _mechanism_interval_check(mechanisms, target_intervals, basis_intervals)
            interval_evidence.append((int(i), evidence))
            if not passed:
                keep[i] = False; reasons[int(i)] = reason
    return keep, reasons, None, interval_evidence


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
    step_limits = payload.get('max_step_change') or {}  # {field: max delta}，缺当前值时回退训练中位数
    current_values = payload.get('current_values') or {} # 可选实时基准，保持旧 API 兼容
    uncertainty = payload.get('uncertainty') or {}       # {field: precision_abs}，hard 机理约束缺失即 fail-closed
    mechanisms = payload.get('mechanism_constraints') or []  # TS 端仅下发 enabled=1 且 severity=hard 的已解析 AST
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
    # C2b：硬极值 / max_step_change / 机理式区间约束在采集函数评分之前过滤，
    # 违规区域不会参与 EI、探索或回退评分；硬机制无法证明安全时同样 fail-closed。
    keep, reject_reasons, constraint_error, interval_evidence = _constrained_candidate_mask(
        np, cand, adj, engine._feature_medians or {}, limits, step_limits, current_values,
        uncertainty, mechanisms,
    )
    cand = cand[keep]
    if cand.shape[0] == 0:
        reason = constraint_error or next(iter(reject_reasons.values()), '所有候选均未通过约束校核')
        return {'ok': True, 'suggestions': [], 'note': '所有候选均未通过约束校核，已全部剔除',
                'acquisition_used': 'none', 'constraint_blocked': True, 'constraint_reason': reason}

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
    kept_original_indices = list(np.where(keep)[0])
    evidence_by_original = {idx: evidence for idx, evidence in interval_evidence}
    suggestions = []
    for idx in order:
        combo = {adj[j]: round(float(cand[idx, j]), 4) for j in range(len(adj))}
        suggestions.append({
            'optimizer_generated': True,
            'combo': combo,
            'score': round(float(scores[idx]), 6),
            'predicted_value': (round(float(pred_vals[idx]), 4) if pred_vals is not None else None),
            'interval_width': (round(float(pred_width[idx]), 4) if pred_width is not None else None),
            'gp_mean': (round(float(gp_mu[idx]), 4) if gp_mu is not None else None),
            'gp_std': (round(float(gp_sigma[idx]), 4) if gp_sigma is not None else None),
            # 每条建议都有硬机制的区间证据（无 hard 机制时为空数组，仍是显式证据）。
            'interval_validation': {'passed': True, 'checks': evidence_by_original.get(kept_original_indices[idx], [])},
        })
    return {'ok': True, 'suggestions': suggestions, 'acquisition_used': acq_used,
            'fallback_reason': fallback_reason,
            'target': tgt, 'available_targets': available_targets,
            'n_candidates': int(cand.shape[0]), 'adjustable': adj}
