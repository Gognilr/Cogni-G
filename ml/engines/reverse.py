# W2-2 拆分自 server.py（2026-07-02 逐字搬运，行为不变）。
# 反向推理引擎：目标→操作参数反算（DE/Pareto）。
import copy
import math
import re
import baselines
from engines.training_contract import valid_process
from engines.window_feature_schema import classify_feature_key
import time
import threading
import traceback
from engines.common import _num_finite, _predict_model
from engines.training import TrainingEngine

# ─────────────────────────────────────────────
# 原料反推引擎（贝叶斯优化）
# ─────────────────────────────────────────────
class _ReverseCancelled(Exception):
    """#24：用户中断反算时由进度回调抛出，用于从优化深处快速退栈。"""
    pass


def compute_economic_cvar(np, predicted_by_target, q10_by_target, q90_by_target,
                          target_coeffs, feature_value, calibration, sense='maximize'):
    """C1r：从 OOF 标准化尾部残差与候选点 q10/q90 计算经济 CVaR(5%)。

    返回 unavailable 而非臆造数值：每个进入经济目标的随机目标都必须有
    独立 OOF 尾部校准和非退化分位预测。feature 项是确定项，直接进入期望和尾部值。
    """
    expected = float(feature_value)
    tail = float(feature_value)
    missing = []
    if not target_coeffs:
        return {
            'status': 'unavailable', 'expected_return': expected,
            'reason': '经济目标没有可量化的不确定性目标项，不能计算 CVaR',
            'tail_probability': 0.05,
        }
    for target, coeff in target_coeffs:
        point = predicted_by_target.get(target)
        q10 = q10_by_target.get(target)
        q90 = q90_by_target.get(target)
        evidence = (calibration or {}).get(target) or {}
        if (not isinstance(point, (int, float)) or not isinstance(q10, (int, float))
                or not isinstance(q90, (int, float)) or evidence.get('status') != 'available'):
            missing.append(target)
            continue
        half_width = abs(float(q90) - float(q10)) / 2.0
        if half_width <= 1e-8:
            missing.append(target)
            continue
        # maximize 取收益的下尾；minimize 取成本的上尾。系数符号决定目标值的坏方向。
        use_lower = (coeff >= 0) == (sense == 'maximize')
        factor_key = 'lower_tail_factor' if use_lower else 'upper_tail_factor'
        factor = evidence.get(factor_key)
        if not isinstance(factor, (int, float)) or not np.isfinite(float(factor)):
            missing.append(target)
            continue
        expected += float(coeff) * float(point)
        tail += float(coeff) * (float(point) + float(factor) * half_width)
    if missing:
        return {
            'status': 'unavailable', 'expected_return': expected,
            'reason': '缺少 OOF 尾部校准或有效 q10/q90：' + ', '.join(sorted(set(missing))),
            'tail_probability': 0.05,
        }
    return {
        'status': 'available', 'expected_return': expected, 'cvar_5': tail,
        'tail_probability': 0.05,
        'method': 'OOF standardized residual tail scaled by q10-q90 half-width',
    }


# 正式提供者的任何一个身份键都足以禁止退回旧的离线诊断协议。
_FORMAL_KEYS = frozenset({
    'task_id', 'current_values', 'mv_whitelist', 'prediction_context',
    'constraint_set_sha256', 'constraint_status', 'constraint_failures',
    'mechanism_constraints', 'max_step_change', 'limits', 'contract',
})


class _ReverseRefusal(Exception):
    """结构化拒绝；不回传原始上下文、底层异常或未通过审核的建议。"""


def _require(condition, reason):
    if not condition:
        raise _ReverseRefusal(reason)


def _scoped_contract(te, payload):
    """主进程核验许可、原始任务与编译回执；此处交叉检查同版只读投影。"""
    pc, run = payload.get('process_code'), payload.get('training_run_id')
    _require(valid_process(pc) and pc == te._process_code, 'PROCESS_CODE_MISMATCH')
    _require(isinstance(run, str) and run.strip() == run and run
             and run == te._loaded_training_run_id == te._version_run_id
             and te._model_load_failure is None, 'MODEL_VERSION_UNAVAILABLE')
    tid, digest = payload.get('task_id'), payload.get('constraint_set_sha256')
    _require(type(tid) is int and 0 < tid < 2**53 and isinstance(digest, str)
             and re.fullmatch('[a-f0-9]{64}', digest), 'CONSTRAINT_IDENTITY_MISSING')
    _require(type(payload.get('num_pareto_solutions', 1)) is int
             and payload.get('objective_kind', 'target') == 'target'
             and payload.get('method', 'differential_evolution') == 'differential_evolution'
             and payload.get('contract', 'reverse_range.v1') == 'reverse_range.v1'
             and payload.get('num_pareto_solutions', 1) == 1,
             'UNSUPPORTED_REVERSE_MODE')
    # 上游须把安全范围和最大步长取交集；不能悄悄忽略未编译的规则。
    _require(payload.get('constraint_status', 'READY') in ('READY', 'DEGRADED')
             and payload.get('constraint_failures', []) == []
             and not any(payload.get(k) for k in ('mechanism_constraints', 'max_step_change',
                                                    'limits', 'constraints')),
             'UNSUPPORTED_CONSTRAINT')
    targets = payload.get('target_values')
    _require(isinstance(targets, dict) and targets and all(
        k in te._models and k in te._target_cols and _num_finite(v) is not None
        for k, v in targets.items()), 'TARGET_NOT_IN_MODEL')
    error = {k: _num_finite((te._last_metrics.get(k) or {}).get('mae')) for k in targets}
    _require(all(v is not None and v > 0 for v in error.values()), 'TARGET_ERROR_UNAVAILABLE')
    ctx, current = payload.get('prediction_context'), payload.get('current_values')
    cols, mv = te._feature_cols, payload.get('mv_whitelist')
    _require(isinstance(ctx, dict) and isinstance(ctx.get('feature_row'), dict)
             and ctx.get('process_code', pc) == pc and type(ctx.get('task_id', tid)) is int
             and ctx.get('task_id', tid) == tid
             and isinstance(current, dict) and len(cols) == len(set(cols))
             and all(_num_finite(current.get(c)) is not None
                     and _num_finite(ctx['feature_row'].get(c)) == current[c] for c in cols),
             'CURRENT_CONTEXT_MISMATCH')
    _require(isinstance(mv, list) and mv and all(
        isinstance(c, str) and c and c == c.strip() and c in cols and c not in targets
        and classify_feature_key(c)['entry_id'] == 'window.mean' for c in mv)
        and len(set(mv)) == len(mv), 'MV_WHITELIST_INVALID')
    fixed, box = payload.get('fixed_features', {}), payload.get('feature_bounds')
    _require(isinstance(fixed, dict) and all(
        c not in mv and _num_finite(v) is not None and _num_finite(current.get(c)) == v
        for c, v in fixed.items()), 'FIXED_FEATURE_MISMATCH')
    _require(isinstance(box, dict) and set(box) == set(mv), 'MV_BOUNDS_MISMATCH')
    for c, pair in box.items():
        _require(isinstance(pair, list) and len(pair) == 2
                 and all(_num_finite(v) is not None for v in pair)
                 and pair[0] < pair[1] and pair[0] <= current[c] <= pair[1]
                 and math.isfinite(pair[1] - pair[0]), 'MV_BOUNDS_MISMATCH')
    return targets, error, ctx, current, mv, box


def _constraint_margins(spec, current):
    """表达式只引用任务内的已知字段，不推定总量、单位或容差。"""
    _require(isinstance(spec, dict) and set(spec) <= {'mass_balance', 'monotone_pairs'}
             and all(isinstance(group, list) for group in spec.values()), 'UNSUPPORTED_CONSTRAINT')
    margins = []

    def known(key):
        return isinstance(key, str) and _num_finite(current.get(key)) is not None

    for item in spec.get('mass_balance', []):
        _require(isinstance(item, dict) and set(item) == {'features', 'total', 'tolerance'},
                 'INVALID_MASS_BALANCE')
        fields, total, tol = item['features'], item['total'], item['tolerance']
        _require(isinstance(fields, list) and fields and all(map(known, fields))
                 and len(set(fields)) == len(fields) and _num_finite(total) is not None
                 and _num_finite(tol) is not None and tol >= 0, 'INVALID_MASS_BALANCE')
        margins.extend((
            lambda r, f=fields, b=total-tol: sum(r[k] for k in f) - b,
            lambda r, f=fields, b=total+tol: b - sum(r[k] for k in f)))
    for item in spec.get('monotone_pairs', []):
        _require(isinstance(item, dict) and set(item) == {'greater', 'less'}
                 and all(map(known, item.values())) and item['greater'] != item['less'],
                 'INVALID_MONOTONE_PAIR')
        margins.append(lambda r, a=item['greater'], b=item['less']: r[a] - r[b])
    return margins


def _formal_predictions(te, ctx, row, targets):
    # feature_row 是主进程生成的正式读源；同步更新嵌套层，不能原地改用户任务。
    overlay = copy.deepcopy(ctx)
    overlay['feature_row'].update({c: row[c] for c in te._feature_cols})
    for area in overlay.get('layer3_process_dynamic') or []:
        for stage in area.get('stages') or []:
            for unit in stage.get('units') or []:
                for metric in unit.get('metrics') or []:
                    c = metric.get('field_code')
                    if c in te._feature_cols:
                        metric['actual_value'] = row[c]
    result = te.predict_with_model(overlay)
    _require(isinstance(result, dict) and not result.get('blocked'), 'PREDICTION_BLOCKED')
    domain = result.get('applicability_domain') or {}
    _require(domain.get('level') == 'IN_DOMAIN'
             and domain.get('formal_recommendation_allowed') is True, 'APPLICATION_DOMAIN_UNPROVEN')
    _require(result.get('uncertainty_decision') == 'PREDICT'
             and (result.get('uncertainty') or {}).get('formal_recommendation_allowed') is True
             and not result.get('baseline_dominant'), 'PREDICTION_ABSTAINED')
    pred = {c: _num_finite((result.get('predictions', {}).get(c) or {}).get('value')) for c in targets}
    _require(all(v is not None for v in pred.values()), 'TARGET_PREDICTION_UNAVAILABLE')
    return pred


def _scoped_reverse(te, payload, progress):
    """已授权任务的目标反推。只产出已逐点核验的参考点，不把整个安全框伪装成可达范围。"""
    targets, error, ctx, current, mv, box = _scoped_contract(te, payload)
    margins = _constraint_margins(payload.get('physical_constraints', {}), current)
    np, xgb, opt = (te._ml_modules[k] for k in ('np', 'xgb', 'sp_optimize'))
    initial = _formal_predictions(te, ctx, current, targets)

    def predict(row):
        raw = np.asarray([[row[c] for c in te._feature_cols]], dtype=float)
        scaled = te._append_cluster_feature(te._scaler.transform(raw))
        values = {}
        for target in targets:
            data = (te._chain_augment_batch(scaled, target, raw_unscaled=raw)
                    if te._chained_enabled else scaled)
            base = te._baselines.get(target)
            baseline = (baselines.eval_baseline_row(base, {c: row[c] for c in te._feature_cols})
                        if base else 0.0)
            values[target] = baseline + float(_predict_model(te._models[target], data, te._model_type, xgb)[0])
            _require(math.isfinite(values[target]), 'TARGET_PREDICTION_UNAVAILABLE')
        return values

    # 保守局部可辨识检查：沿各自授权区间独立探测，不可分辨者固定，不向其分配随机动作。
    origin = predict(current)
    movable, frozen = [], []
    for code in mv:
        lo, hi = box[code]
        progress(5, '核对可调变量…')
        distinguishable = False
        for probe in (lo, hi, lo + (hi-lo)/2, lo + (hi-lo)/4, hi - (hi-lo)/4):
            value = predict({**current, code: probe})
            if any(not math.isclose(value[t], origin[t], rel_tol=1e-12, abs_tol=1e-12) for t in targets):
                distinguishable = True
                break
        (movable if distinguishable else frozen).append(code)
    if not movable:
        return {'ok': False, 'errorCode': 'NO_IDENTIFIABLE_MV', 'error': '没有可辨识的可调变量',
                'unidentifiable_features': frozen, 'reference_ranges': []}

    bounds = [tuple(box[c]) for c in movable]

    def expand(point):
        _require(len(point) == len(movable) and all(math.isfinite(float(v)) for v in point),
                 'INVALID_SOLUTION')
        return {**current, **{c: float(v) for c, v in zip(movable, point)}}

    calls = 0

    def objective(point):
        nonlocal calls
        calls += 1
        if calls % 16 == 0:
            progress(8 + 75 * (1 - math.exp(-calls / 25000)), '求解已约束的目标…')
        row = expand(point)
        estimate = predict(row)
        loss = sum(((estimate[t] - targets[t]) / error[t])**2 for t in targets)
        deviation = sum(((row[c] - current[c]) / (box[c][1] - box[c][0]))**2 for c in movable)
        distances = [fn(row) for fn in margins]
        _require(all(map(math.isfinite, distances)), 'INVALID_CONSTRAINT')
        penalty = sum(min(0.0, d)**2 for d in distances)
        value = loss + 0.01 * deviation / len(movable) + 1e6 * penalty
        _require(math.isfinite(value), 'INVALID_SOLUTION')
        return value

    # 禁用 scipy 的默认 L-BFGS-B polish；约束参与全局搜索，之后必须精化并复核。
    de = opt.differential_evolution(objective, bounds, maxiter=300, tol=1e-6, seed=42,
                                    popsize=10, workers=1, polish=False,
                                    x0=[current[c] for c in movable])
    _require(de.success and math.isfinite(float(de.fun)), 'GLOBAL_SOLVER_FAILED')
    constraints = [{'type': 'ineq', 'fun': lambda point, f=fn: f(expand(point))} for fn in margins]
    refined = opt.minimize(objective, de.x, method='SLSQP', bounds=bounds, constraints=constraints,
                           options={'maxiter': 400, 'ftol': 1e-8})
    _require(refined.success and math.isfinite(float(refined.fun)), 'REFINEMENT_FAILED')
    row = expand(refined.x)
    _require(all(box[c][0] <= row[c] <= box[c][1] for c in movable)
             and all(math.isfinite(fn(row)) and fn(row) >= 0 for fn in margins),
             'INFEASIBLE_SOLUTION')
    global_row = expand(de.x)
    if all(fn(global_row) >= 0 for fn in margins):
        _require(refined.fun <= de.fun or math.isclose(refined.fun, de.fun, rel_tol=1e-7, abs_tol=1e-8),
                 'REFINEMENT_DEGRADED')
    progress(94, '复核终点与预测证据…')
    final = _formal_predictions(te, ctx, row, targets)
    # 一倍该目标独立验证 MAE 是分辨率，不用组合损失或求解器状态代替逐目标判定。
    gaps = {}
    for name, requested in targets.items():
        gap = abs(final[name] - requested)
        ratio = gap / error[name]
        _require(math.isfinite(ratio), 'TARGET_GAP_NONFINITE')
        gaps[name] = {'gap': gap, 'gap_over_mae': ratio, 'mae': error[name],
                      'within_mae': ratio <= 1, 'below_resolution': abs(requested-initial[name]) < error[name]}
    reached = all(g['within_mae'] for g in gaps.values())
    result = {'ok': reached, 'converged': True, 'refinement_converged': True, 'in_domain': True,
              'reached': reached, 'target_gaps': gaps, 'predicted_at_optimum': final,
              'target_requested': targets, 'unidentifiable_features': frozen,
              'reference_ranges': [], 'warnings': [
                  {'target': name, 'code': 'TARGET_CHANGE_BELOW_MAE'}
                  for name, g in gaps.items() if g['below_resolution']]}
    if not reached:
        result.update(errorCode='TARGET_UNREACHABLE', error='本次未找到误差范围内的可达解')
        return result
    result['reference_ranges'] = [{'feature': c, 'lower': row[c], 'upper': row[c]} for c in movable]
    return result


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
            pin_fn = getattr(self._training, 'pin_for_inference', None)
            pinned = pin_fn() if callable(pin_fn) else self._training
            served = getattr(pinned, '_loaded_training_run_id', None)
            num_pareto = int(payload.get('num_pareto_solutions', 1) or 1)
            mode = 'pareto' if num_pareto >= 2 else (payload.get('method') or 'differential_evolution')
            self._job = {
                'id': job_id,
                'served_training_run_id':served,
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
        threading.Thread(target=self._job_worker, args=(job_id,payload,pinned), daemon=True).start()
        return {'ok': True, 'job_id': job_id, 'status': 'running','served_training_run_id':served}

    def _job_worker(self, job_id: str, payload: dict, pinned):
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
            res=self._infer_pinned(pinned,payload,progress_cb=_prog)
            res['served_training_run_id'] = getattr(pinned, '_loaded_training_run_id', None)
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
                return {'ok': True, 'status': 'idle','served_training_run_id':None}
            out = {
                'ok': True, 'job_id': j['id'], 'status': j['status'],'served_training_run_id':j['served_training_run_id'],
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
                return {'ok': True, 'status': (j or {}).get('status', 'idle'),'served_training_run_id':(j or {}).get('served_training_run_id')}
            j['cancel'] = True; j['message'] = '正在取消…'
            return {'ok': True, 'status': 'cancelling','served_training_run_id':j['served_training_run_id']}

    def infer(self, payload: dict, progress_cb=None) -> dict:
        te=self._training.pin_for_inference()
        result=self._infer_pinned(te,payload,progress_cb)
        result['served_training_run_id']=te._loaded_training_run_id
        return result

    def _infer_pinned(self, te, payload: dict, progress_cb=None) -> dict:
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

        if _FORMAL_KEYS.intersection(payload):
            try:
                response = _scoped_reverse(te, payload, _prog)
            except _ReverseCancelled:
                raise
            except _ReverseRefusal as exc:
                response = {'ok': False, 'errorCode': str(exc), 'error': '反推条件或证据不足'}
            except Exception:
                response = {'ok': False, 'errorCode': 'REVERSE_COMPUTATION_FAILED', 'error': '反推计算未完成'}
            return {**response, 'contract': 'reverse_range.v1', 'diagnostic_only': False,
                    'process_code': te._process_code, 'task_id': payload.get('task_id'),
                    'constraint_set_sha256': payload.get('constraint_set_sha256')}

        # 原裸请求仅供历史诊断，绝不产生正式区间或任务证据。经济目标协议保持原状。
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
        if objective_kind == 'economic' and method in ('minimize', 'maximize'):
            # economic 的优化方向由 econ_sense 表达；method 只表示优化器。
            # 兼容早期前端/测试传入 method=minimize 的 payload，避免误走局部优化停在中位数。
            method = 'differential_evolution'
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

        def _economic_risk_return_at(x_unscaled):
            """候选点的期望经济值与 CVaR；无 OOF 尾证据时保持显式 unavailable。"""
            x = np.array([x_unscaled], dtype=np.float32)
            x_sc = te._append_cluster_feature(te._scaler.transform(x))
            dmat = xgb.DMatrix(x_sc)
            deterministic = sum(coeff * float(x_unscaled[i]) for i, coeff in econ_feat_terms)
            predicted, q10s, q90s = {}, {}, {}
            for t_col, _coeff in econ_target_terms:
                dm_t = (xgb.DMatrix(te._chain_augment_batch(x_sc, t_col, raw_unscaled=x))
                        if te._chained_enabled else dmat)
                predicted[t_col] = float(te._models[t_col].predict(dm_t)[0])
                if t_col in te._q10_models and t_col in te._q90_models:
                    q10s[t_col] = float(te._q10_models[t_col].predict(dm_t)[0])
                    q90s[t_col] = float(te._q90_models[t_col].predict(dm_t)[0])
            return compute_economic_cvar(
                np, predicted, q10s, q90s, econ_target_terms, deterministic,
                getattr(te, '_cvar_calibration', {}), sense=econ_sense)

        def make_objective(deviation_penalty_weight: float, cvar_weight: float = 0.0):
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
                    # C1r：只有 OOF 尾部证据齐全时 CVaR 才进入目标；否则退回既有点估计，
                    # 并在结果中明示“不可用”，不能伪造一条风险前沿。
                    risk_return = _economic_risk_return_at(x_unscaled)
                    if risk_return.get('status') == 'available' and cvar_weight > 0:
                        econ_value = ((1.0 - cvar_weight) * float(risk_return['expected_return'])
                                      + cvar_weight * float(risk_return['cvar_5']))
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
                return float(_economic_risk_return_at(x_list)['expected_return'])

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
                    # C1r：三档偏好同样映射到 CVaR 权重；无尾部证据时目标函数会显式退回点估计。
                    cvar_weight = {'conservative': 1.0, 'balanced': 0.5, 'aggressive': 0.0}.get(sol_type, 0.0)
                    _band = (8 + _i * 62.0 / 3, 62.0 / 3)
                    _prog(_band[0], f'求解{_labels.get(sol_type, sol_type)}…')
                    obj_fn = make_objective(w, cvar_weight)
                    try:
                        x_opt_s, res_s, refined_s = _run_opt(obj_fn, seed=seed, prog_band=_band)
                        sol = _build_solution(x_opt_s, res_s, refined_s, sol_type, pure_loss_fn)
                        if objective_kind == 'economic':
                            _rr = _economic_risk_return_at(x_opt_s.tolist())
                            sol['econ_value_at_optimum'] = round(float(_rr['expected_return']), 2)
                            sol['risk_return'] = _rr
                            sol['cvar_weight'] = cvar_weight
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
                    **({'diagnostic_only': True} if objective_kind == 'target' else {}),
                }
            else:
                # ── 原有单方案模式 ──
                _prog(8, '差分进化全局搜索…')
                obj_fn = make_objective(0.0)
                x_opt, result, refinement_converged = _run_opt(obj_fn, seed=42, prog_band=(8, 62))
                _prog(92, '生成参数建议…')
                sol = _build_solution(x_opt, result, refinement_converged, 'single', pure_loss_fn)
                if objective_kind == 'economic':
                    _rr = _economic_risk_return_at(x_opt.tolist())
                    sol['econ_value_at_optimum'] = round(float(_rr['expected_return']), 2)
                    sol['risk_return'] = _rr
                    sol['econ_sense'] = econ_sense
                return {
                    'ok': True,
                    **sol,
                    'iterations': int(getattr(result, 'nit', 0) or getattr(result, 'nfev', 0)),
                    'objective_kind': objective_kind,
                    **({'diagnostic_only': True} if objective_kind == 'target' else {}),
                }

        except _ReverseCancelled:
            raise   # #24：取消信号需穿透外层 except，交由 _job_worker 标记 cancelled
        except Exception as e:
            traceback.print_exc()
            return {'ok': False, 'error': f'反推优化失败: {e}'}
