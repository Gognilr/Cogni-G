# W2-2 拆分自 server.py（2026-07-02 逐字搬运，行为不变）。
# GP-BO/DoE 采样建议：LHS + Expected Improvement。
import math
import re

import baselines
from engines.applicability_domain import score_applicability_domain
from engines.ood import _mspc_score
from engines.training_contract import valid_process
from engines.window_feature_schema import classify_feature_key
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
    函数默认值仅供历史调用。采样入口必须明确验证方向，不以默认值代替。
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
    result = _interval_node(node, values)
    if isinstance(result, tuple) and not (math.isfinite(result[0]) and
            math.isfinite(result[1]) and result[0] <= result[1]):
        raise ValueError('关联式区间无效')
    return result


def _interval_node(node, values):
    if not isinstance(node, dict):
        raise ValueError('关联式 AST 节点无效')
    typ = node.get('t')
    if typ == 'const':
        v = _num_finite(node.get('v'))
        if v is None:
            raise ValueError('关联式常量非有限数')
        return (v, v)
    if typ == 'field':
        code = node.get('code')
        if not isinstance(code, str) or not code:
            raise ValueError('关联式字段无效')
        value = values.get(code)
        if not (isinstance(value, (list, tuple)) and len(value) == 2):
            raise ValueError('缺少字段区间: ' + code)
        lo, hi = float(value[0]), float(value[1])
        if not (math.isfinite(lo) and math.isfinite(hi) and lo <= hi):
            raise ValueError('字段区间无效: ' + code)
        return (lo, hi)
    if typ == 'not':
        result = _interval_ast(node.get('x'), values)
        if isinstance(result, tuple): raise ValueError('逻辑非操作数无效')
        return None if result is None else not result
    if typ == 'fn':
        name = node.get('name'); args = [_interval_ast(x, values) for x in (node.get('args') or [])]
        if len(args) != (2 if name in ('min', 'max', 'pow') else 1):
            raise ValueError('函数参数个数无效')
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
            if p < 0 and a[0] <= 0 <= a[1]: raise ValueError('负幂底数区间包含零')
            if a[0] < 0 and not float(p).is_integer(): raise ValueError('负数区间不能作非整数幂')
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
    keep = np.isfinite(cand).all(axis=1)
    reasons = {}
    # 保留旧助手签名，但训练中位数不构成任务观测，也不是区间基准。
    supplied_current = {k: v for k, v in (current_values or {}).items() if _num_finite(v) is not None}
    for j, field in enumerate(adj):
        if field in limits:
            lo, hi = float(limits[field][0]), float(limits[field][1])
            bad = (cand[:, j] < lo) | (cand[:, j] > hi)
            for i in np.where(bad)[0]: reasons[int(i)] = 'HARD_LIMIT_EXCEEDED: ' + field
            keep &= ~bad
        if field in step_limits:
            base = supplied_current.get(field); maximum = step_limits[field]
            if not isinstance(base, (int, float)) or not math.isfinite(base):
                keep[:] = False
                return keep, reasons, 'MAX_STEP_BASELINE_UNAVAILABLE: ' + field, []
            bad = np.abs(cand[:, j] - float(base)) > float(maximum)
            for i in np.where(bad)[0]: reasons[int(i)] = 'MAX_STEP_EXCEEDED: ' + field
            keep &= ~bad
    interval_evidence = []
    if mechanisms:
        # 仅为有实测值和精度的字段建区间。表达式读到缺失字段时 _interval_ast 会阻断。
        radii = {k: r for k, r in uncertainty.items() if _num_finite(r) is not None and r >= 0}
        basis_intervals = {k: (v - radii[k], v + radii[k])
                           for k, v in supplied_current.items() if k in radii}
        for i in np.where(keep)[0]:
            target_intervals = basis_intervals.copy()
            for j, field in enumerate(adj):
                if field in radii:
                    value = float(cand[i, j])
                    target_intervals[field] = (value - radii[field], value + radii[field])
            passed, evidence, reason = _mechanism_interval_check(mechanisms, target_intervals, basis_intervals)
            interval_evidence.append((int(i), evidence))
            if not passed:
                keep[i] = False; reasons[int(i)] = reason
    return keep, reasons, None, interval_evidence


def _sampling_box(engine, payload):
    """只核本次已编译投影与固定引擎的一致性。原始约束集重算、资格和实测来源由主进程核验。"""
    pc = payload.get('process_code')
    run = payload.get('training_run_id')
    if not valid_process(pc) or pc != getattr(engine, '_process_code', None):
        raise ValueError('PROCESS_CODE_MISMATCH')
    if (not isinstance(run, str) or not run.strip() or run != getattr(engine, '_loaded_training_run_id', None)
            or getattr(engine, '_version_run_id', run) != run
            or getattr(engine, '_model_load_failure', None) is not None):
        raise ValueError('MODEL_VERSION_UNAVAILABLE')
    task = payload.get('task_id')
    digest = payload.get('constraint_set_sha256')
    if (type(task) is not int or not 0 < task < 2**53 or not isinstance(digest, str)
            or not re.fullmatch('[a-f0-9]{64}', digest)):
        raise ValueError('CONSTRAINT_IDENTITY_MISSING')
    if payload.get('constraint_status') not in ('READY', 'DEGRADED') or payload.get('constraint_failures') != []:
        raise ValueError('CONSTRAINT_COMPILATION_FAILED')

    def code(k):
        return isinstance(k, str) and k and k == k.strip()

    if not all(map(code, engine._feature_cols)) or len(set(engine._feature_cols)) != len(engine._feature_cols):
        raise ValueError('FEATURE_SCHEMA_INVALID')
    mv = payload.get('mv_whitelist')
    if (not isinstance(mv, list) or not mv or not all(map(code, mv)) or len(mv) != len(set(mv))
            or any(classify_feature_key(k)['entry_id'] != 'window.mean' for k in mv)):
        raise ValueError('MV_WHITELIST_INVALID')
    for key in ('bounds', 'limits', 'current_values', 'max_step_change', 'uncertainty'):
        if not isinstance(payload.get(key), dict) or not all(map(code, payload[key])):
            raise ValueError('SAMPLING_CONTEXT_INVALID')
    bounds, limits = payload['bounds'], payload['limits']
    if set(bounds) != set(mv) or not set(mv) <= limits.keys():
        raise ValueError('MV_BOUNDS_MISMATCH')
    for ranges in (bounds, limits):
        for pair in ranges.values():
            if (not isinstance(pair, list) or len(pair) != 2 or any(_num_finite(v) is None for v in pair)
                    or pair[0] > pair[1] or not math.isfinite(float(pair[1]) - float(pair[0]))):
                raise ValueError('BOUNDS_INVALID')
    current, steps = payload['current_values'], payload['max_step_change']
    if (not (set(engine._feature_cols) | set(mv)) <= current.keys()
            or any(_num_finite(v) is None for v in current.values())):
        raise ValueError('CURRENT_VALUES_MISSING')
    if any(not limits[k][0] <= current[k] <= limits[k][1] for k in current.keys() & limits.keys()):
        raise ValueError('CURRENT_VALUES_OUT_OF_RANGE')
    if any(_num_finite(v) is None or v < 0 for values in (steps, payload['uncertainty']) for v in values.values()):
        raise ValueError('INVALID_STEP_OR_UNCERTAINTY')
    rules = payload.get('mechanism_constraints')
    if not isinstance(rules, list) or any(
            not isinstance(rule, dict) or type(rule.get('id')) is not int or rule['id'] != i
            or not code(rule.get('name')) or not isinstance(rule.get('expr'), dict)
            or rule.get('criterion_type') != 'boolean' or rule.get('invalid_reason')
            for i, rule in enumerate(rules, 1)):
        raise ValueError('INVALID_MECHANISM')
    # 全量 limits 只能收缩范围，不授权任何非白名单列。零步长或不在模型中的 MV 固定。
    box = {}
    for name in mv:
        lo, hi = bounds[name]
        if not limits[name][0] <= lo < hi <= limits[name][1]:
            raise ValueError('MV_BOUNDS_MISMATCH')
        if not lo <= current[name] <= hi:
            raise ValueError('CURRENT_VALUES_OUT_OF_RANGE')
        if name in steps:
            lo, hi = max(lo, current[name] - steps[name]), min(hi, current[name] + steps[name])
        if name in engine._feature_cols and lo < hi:
            box[name] = (lo, hi)
    if not box:
        raise ValueError('NO_ADJUSTABLE_FIELDS')
    return box


def _suggest_sampling_handler(engine, payload):
    """版本固定的受限采样。无编译身份或缺少同任务实测时不提供兼容裸请求。"""
    if not isinstance(payload, dict) or not engine._models or not engine._scaler or not engine._feature_cols:
        return {'ok': False, 'error': '模型或采样参数不可用'}
    feature_cols = list(engine._feature_cols)
    available_targets = sorted(engine._models)
    tgt = payload.get('target', engine._target_cols[0] if engine._target_cols else None)
    if not isinstance(tgt, str) or not tgt.strip() or tgt not in engine._models:
        return {'ok': False, 'code': 'TARGET_UNAVAILABLE', 'error': '指定优化目标不可用',
                'available_targets': available_targets}
    try:
        bounds = _sampling_box(engine, payload)
    except ValueError as exc:
        return {'ok': False, 'code': str(exc), 'error': '无法核实采样工况或约束'}
    except (TypeError, OverflowError):
        return {'ok': False, 'code': 'INVALID_SAMPLING_CONTEXT', 'error': '采样工况无效'}
    acquisition, top_k = payload.get('acquisition'), payload.get('top_k')
    if acquisition not in ('auto', 'explore', 'ei') or type(top_k) is not int or not 1 <= top_k <= 10:
        return {'ok': False, 'code': 'INVALID_SAMPLING_CONTEXT', 'error': '采样参数无效'}
    if acquisition == 'ei' and payload.get('sense') not in ('maximize', 'minimize'):
        return {'ok': False, 'code': 'OBJECTIVE_SENSE_REQUIRED', 'error': '缺少有效优化方向'}
    current_values = payload['current_values']
    step_limits = payload['max_step_change']
    uncertainty = payload['uncertainty']
    mechanisms = payload['mechanism_constraints']
    adj = [f for f in feature_cols if f in bounds]
    ok, mods = _try_import_ml()
    if not ok:
        return {'ok': False, 'error': 'ML 依赖未安装'}
    np = mods['np']
    sp_stats = mods.get('sp_stats')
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
        np, cand, adj, {}, bounds, step_limits, current_values,
        uncertainty, mechanisms,
    )
    cand = cand[keep]
    if cand.shape[0] == 0:
        reason = constraint_error or next(iter(reject_reasons.values()), '所有候选均未通过约束校核')
        return {'ok': True, 'suggestions': [], 'note': '所有候选均未通过约束校核，已全部剔除',
                'acquisition_used': 'none', 'constraint_blocked': True, 'constraint_reason': reason}

    # 固定列与规则共用本任务实测；候选以未加簇的标准化向量核验适用域。
    adj_idx = {f: j for j, f in enumerate(adj)}
    full = np.empty((len(cand), len(feature_cols)), dtype=float)
    for i, f in enumerate(feature_cols):
        full[:, i] = cand[:, adj_idx[f]] if f in adj_idx else current_values[f]
    try:
        def allowed(row):
            evidence = score_applicability_domain(
                np, getattr(engine, '_applicability_domain', None), row,
                getattr(engine, '_mspc', None), _mspc_score)
            return evidence.get('formal_recommendation_allowed') is True

        current = np.asarray([[current_values[f] for f in feature_cols]], dtype=float)
        scaled = engine._scaler.transform(np.vstack((current, full)))
        if scaled.shape != (len(cand) + 1, len(feature_cols)):
            raise ValueError('INVALID_SCALED_INPUT')
        in_domain = np.array([allowed(row) for row in scaled[1:]], dtype=bool)
        if not allowed(scaled[0]) or not in_domain.any():
            return {'ok': True, 'suggestions': [], 'constraint_blocked': True,
                    'constraint_reason': 'APPLICATION_DOMAIN_UNPROVEN', 'acquisition_used': 'none'}
        keep[keep] = in_domain
        full, cand = full[in_domain], cand[in_domain]
        X_aug = engine._append_cluster_feature(scaled[1:][in_domain])
        X_tgt = (engine._chain_augment_batch(X_aug, tgt, raw_unscaled=full)
                 if getattr(engine, '_chained_enabled', False) else X_aug)
        if not np.isfinite(X_tgt).all():
            raise ValueError('NONFINITE_FEATURES')
    except Exception:
        return {'ok': False, 'code': 'FEATURE_EVIDENCE_UNAVAILABLE', 'error': '候选特征证据不可用'}

    def valid_vector(values):
        return (np.shape(values) == (len(cand),) and np.asarray(values).dtype.kind in 'iuf'
                and np.isfinite(values).all())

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
                            sense = 'maximize' if payload.get('sense') == 'maximize' else 'minimize'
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
            a = np.asarray(a, dtype=float)
            span = a.max() - a.min()
            return (a - a.min()) / span if span > 1e-12 else np.zeros_like(a)

        if not valid_vector(width) or not valid_vector(ood):
            return {'ok': False, 'code': 'INVALID_SCORE', 'error': '采样评分依据无效'}
        scores = 0.6 * _norm(width) + 0.4 * _norm(ood)
        acq_used = 'interval_ood'

    # 无法区分候选、模型返回缺失/不可信证据时，不能把随机顺序包装成建议。
    try:
        if (not valid_vector(scores) or any(v is not None and not valid_vector(v) for v in (gp_mu, gp_sigma))
                or (gp_sigma is not None and np.any(gp_sigma < 0))):
            raise ValueError('INVALID_SCORE')
        if np.max(scores) == np.min(scores):
            return {'ok': True, 'suggestions': [], 'acquisition_used': 'none',
                    'note': '缺少可区分候选的区间或适用域证据'}
        residuals = _predict_model(engine._models[tgt], X_tgt, engine._model_type, mods.get('xgb'))
        if not valid_vector(residuals):
            raise ValueError('INVALID_PREDICTION')
        pred_vals = residuals
        if tgt in engine._baselines:
            schema_hash = (engine._window_feature_schema or {}).get('hash')
            if not isinstance(schema_hash, str) or not schema_hash.strip():
                raise ValueError('SCHEMA_MISMATCH')
            base = baselines.eval_baseline_batch(np, engine._baselines[tgt], feature_cols, full)
            pred_vals = [baselines.compose_prediction(b, r, 'in_dist', True,
                         f'{engine._model_type}-v2.0.0', schema_hash)['value']
                         for b, r in zip(base, residuals)]
            if not valid_vector(pred_vals):
                raise ValueError('HYBRID_COMPOSITION_BLOCKED')
        pred_width = None
        if engine._model_type == 'xgboost' and tgt in engine._q10_models and tgt in engine._q90_models:
            dm = mods['xgb'].DMatrix(X_tgt)
            pred_width = np.abs(engine._q90_models[tgt].predict(dm) - engine._q10_models[tgt].predict(dm))
            if not valid_vector(pred_width):
                raise ValueError('INTERVAL_UNAVAILABLE')
    except Exception:
        return {'ok': False, 'code': 'PREDICTION_UNAVAILABLE', 'error': '候选预测证据不可用'}
    order = np.argsort(-np.asarray(scores))[:top_k]
    kept_original_indices = list(np.where(keep)[0])
    evidence_by_original = {idx: evidence for idx, evidence in interval_evidence}
    suggestions = []
    for idx in order:
        # 区间证据必须对应未舍入的同一个点，不允许在窄框上舍入越界。
        checks = evidence_by_original.get(kept_original_indices[idx], [])
        if len(checks) != len(mechanisms) or any(
                c.get('passed') is not True or c.get('id') != rule['id'] or c.get('name') != rule['name']
                for c, rule in zip(checks, mechanisms)):
            return {'ok': False, 'code': 'MECHANISM_INTERVAL_VALIDATION_MISSING', 'error': '候选区间证据缺失'}
        combo = {name: float(cand[idx, j]) for j, name in enumerate(adj)}
        suggestions.append({
            'optimizer_generated': True,
            'combo': combo,
            'score': round(float(scores[idx]), 6),
            'predicted_value': float(pred_vals[idx]),
            'interval_width': (round(float(pred_width[idx]), 4) if pred_width is not None else None),
            'gp_mean': (round(float(gp_mu[idx]), 4) if gp_mu is not None else None),
            'gp_std': (round(float(gp_sigma[idx]), 4) if gp_sigma is not None else None),
            # 每条建议都有硬机制的区间证据（无 hard 机制时为空数组，仍是显式证据）。
            'interval_validation': {'passed': True, 'checks': checks},
        })
    return {'ok': True, 'suggestions': suggestions, 'acquisition_used': acq_used,
            'process_code': engine._process_code, 'task_id': payload['task_id'],
            'constraint_set_sha256': payload['constraint_set_sha256'],
            'fallback_reason': fallback_reason,
            'target': tgt, 'available_targets': available_targets,
            'n_candidates': int(cand.shape[0]), 'adjustable': adj}
