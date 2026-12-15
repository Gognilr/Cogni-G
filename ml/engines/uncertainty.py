"""V6.2 H5 adaptive uncertainty and abstention policy.

The module is deliberately dependency-light.  It owns the decision contract
and calibration selection, while model training supplies the observed OOF
residuals and prediction code supplies the current evidence.  No missing
evidence is converted into a positive confidence signal.
"""

import math
from datetime import datetime, timezone


UQ_CONTRACT = 'adaptive_uq.v1'
DECISIONS = ('PREDICT', 'DEGRADED', 'CHECK_ONLY', 'ABSTAIN')
_SEVERITY = {'PREDICT': 0, 'DEGRADED': 1, 'CHECK_ONLY': 2, 'ABSTAIN': 3}
_SCOPE_AXES = (
    'process_code', 'product_code', 'condition_code', 'load_code',
    'regime_index', 'cycle_bucket', 'time_bucket',
)


def _finite(value):
    try:
        return math.isfinite(float(value))
    except (TypeError, ValueError):
        return False


def _text(value):
    if value is None or isinstance(value, bool):
        return None
    value = str(value).strip()
    return value or None


def _time_bucket(value):
    """Return a stable UTC day bucket without accepting an invented timestamp."""
    text = _text(value)
    if not text:
        return None
    try:
        parsed = datetime.fromisoformat(text.replace('Z', '+00:00'))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.astimezone(timezone.utc).strftime('%Y-%m-%d')
    except (TypeError, ValueError):
        return None


def scope_values(context=None, process_code=None):
    """Normalize the scope keys used by calibration selection.

    Aliases are accepted at the boundary, but the returned keys are fixed and
    auditable.  A missing product/condition/time is left missing; it is never
    replaced with a global value and labelled as a scoped calibration.
    """
    context = context if isinstance(context, dict) else {}
    quality = context.get('condition') if isinstance(context.get('condition'), dict) else {}
    values = {
        'process_code': _text(process_code) or _text(context.get('process_code')),
        'product_code': (_text(context.get('product_code')) or _text(context.get('product_id'))
                         or _text(context.get('product_grade')) or _text(context.get('grade'))),
        'condition_code': (_text(context.get('condition_code')) or _text(context.get('operating_condition'))
                           or _text(quality.get('code'))),
        'load_code': (_text(context.get('load_code')) or _text(context.get('load_class'))
                      or _text(context.get('load'))),
        'regime_index': _text(context.get('regime_index')),
        'cycle_bucket': (_text(context.get('cycle_bucket')) or _text(context.get('cycle_index'))
                         or _text(context.get('cycle'))),
        'time_bucket': (_time_bucket(context.get('recorded_at'))
                        or _time_bucket(context.get('_recorded_at'))
                        or _time_bucket(context.get('event_time'))
                        or _time_bucket(context.get('timestamp'))),
    }
    return {key: value for key, value in values.items() if value is not None}


def _finite_sample_quantile(values, coverage):
    ordered = sorted(float(value) for value in values if _finite(value))
    if not ordered:
        return None
    index = int(math.ceil((len(ordered) + 1) * float(coverage))) - 1
    if index >= len(ordered): return None
    return float(ordered[max(0, index)])


def _scope_row_values(row, process_code=None):
    row = row if isinstance(row, dict) else {}
    return scope_values(row, process_code=process_code)


def build_adaptive_calibration(y_values, prediction_values, group_rows=None,
                               nominal_coverage=0.90, min_group_n=10,
                               process_code=None):
    """Build a global plus sparse-scope residual calibration artifact.

    Scope-specific margins are created only when the calibration sample count
    reaches ``min_group_n``.  This gives process/product/condition/cycle/time
    rolling selection a real finite-sample boundary rather than a fabricated
    subgroup guarantee.  ``group_rows`` may be omitted; global calibration is
    still explicit and auditable.
    """
    # ⚠ 不得写成 `list(x or [])`：调用方（training.py 的 H5 段）传进来的是 numpy
    # 数组，`array or []` 会触发 numpy 的 `__bool__`，多元素数组直接抛
    # `ValueError: The truth value of an array with more than one element is ambiguous`。
    # 该异常被调用点的 except 吞成 `ADAPTIVE_CALIBRATION_BUILD_FAILED` 状态位，
    # 于是**整个 H5 自适应不确定性校准从未真正生成过**，一直静默回退到既有区间；
    # 又因为侧车 stdout 是块缓冲、进程被 kill 时丢失，那行告警在测试里也看不到。
    # 显式与 None 比较，不依赖真值性。
    ys = list(y_values) if y_values is not None else []
    ps = list(prediction_values) if prediction_values is not None else []
    rows = list(group_rows) if group_rows is not None else []
    if len(ys) != len(ps):
        raise ValueError('y_values and prediction_values must have equal length')
    residuals = []
    valid_rows = []
    for index, (actual, predicted) in enumerate(zip(ys, ps)):
        if not (_finite(actual) and _finite(predicted)):
            continue
        residuals.append(abs(float(actual) - float(predicted)))
        valid_rows.append(index)
    calibration = {
        'contract': UQ_CONTRACT,
        'method': 'adaptive_abs_residual_oof',
        'nominal_coverage': float(nominal_coverage),
        'min_group_n': int(min_group_n),
        'calibration_n': len(residuals),
        'global_margin': _finite_sample_quantile(residuals, nominal_coverage),
        'status': 'available' if _finite_sample_quantile(residuals, nominal_coverage) is not None else 'unavailable',
        'scope_axes': [],
        'scopes': {},
        'rolling': {
            'time_bucket': 'UTC_DAY',
            'source': 'OOF residuals only',
            'fallback': 'global_margin',
        },
    }
    if not residuals:
        return calibration

    for axis in _SCOPE_AXES:
        grouped = {}
        for pos, row_index in enumerate(valid_rows):
            row = rows[row_index] if row_index < len(rows) else {}
            value = _scope_row_values(row, process_code=process_code).get(axis)
            if value is not None:
                grouped.setdefault(value, []).append(residuals[pos])
        entries = {}
        for key, scores in sorted(grouped.items()):
            if len(scores) < int(min_group_n):
                entries[key] = {
                    'status': 'unavailable',
                    'calibration_n': len(scores),
                    'margin': None,
                    'reason': 'INSUFFICIENT_SCOPE_CALIBRATION',
                }
            else:
                margin = _finite_sample_quantile(scores, nominal_coverage)
                entries[key] = {
                    'status': 'available' if margin is not None else 'unavailable',
                    'calibration_n': len(scores),
                    'margin': margin,
                }
        if entries:
            calibration['scope_axes'].append(axis)
            calibration['scopes'][axis] = entries
    return calibration


def _calibration_container(calibration):
    if not isinstance(calibration, dict):
        return None
    nested = calibration.get('adaptive')
    return nested if isinstance(nested, dict) else calibration


def select_adaptive_margin(calibration, context=None, process_code=None):
    """Select the most specific available finite-sample margin."""
    calibration = _calibration_container(calibration)
    if not calibration:
        return None, 'unavailable', None
    values = scope_values(context, process_code=process_code)
    scopes = calibration.get('scopes') if isinstance(calibration.get('scopes'), dict) else {}
    # Prefer condition/product/time evidence over the always-present process
    # label, then use process as the stable fallback before global calibration.
    order = ('product_code', 'condition_code', 'load_code', 'regime_index',
             'cycle_bucket', 'time_bucket', 'process_code')
    for axis in order:
        key = values.get(axis)
        entry = (scopes.get(axis) or {}).get(key) if key is not None else None
        if isinstance(entry, dict) and entry.get('status') == 'available' and _finite(entry.get('margin')):
            return float(entry['margin']), f'scope:{axis}', key
    margin = calibration.get('global_margin', calibration.get('margin'))
    if _finite(margin):
        return float(margin), ('global_fallback_scope_unavailable' if values else 'global'), None
    return None, 'unavailable', None


def calibrate_interval(prediction, lower, upper, calibration, context=None, process_code=None):
    """Calibrate a point/quantile interval and return explicit status evidence."""
    if not _finite(prediction):
        return {'status': 'invalid', 'reason': 'PREDICTION_NONFINITE', 'lower': None, 'upper': None}
    margin, source, scope_key = select_adaptive_margin(calibration, context, process_code)
    if margin is None:
        return {'status': 'unavailable', 'reason': 'CALIBRATION_UNAVAILABLE', 'lower': None, 'upper': None}
    base_lower = float(lower) if _finite(lower) else float(prediction)
    base_upper = float(upper) if _finite(upper) else float(prediction)
    low = min(base_lower, base_upper) - margin
    high = max(base_lower, base_upper) + margin
    if not (_finite(low) and _finite(high) and low <= high):
        return {'status': 'invalid', 'reason': 'INTERVAL_NONFINITE', 'lower': None, 'upper': None}
    return {
        'status': 'available',
        'calibrated': True,
        'method': (_calibration_container(calibration) or {}).get('method','adaptive_abs_residual_oof'),
        'source': source,
        'scope_key': scope_key,
        'margin': round(float(margin), 8),
        'lower': round(float(low), 8),
        'upper': round(float(high), 8),
    }


def _quality_evidence(context, input_coverage, feature_alignment):
    context = context if isinstance(context, dict) else {}
    quality = context.get('data_quality')
    if not isinstance(quality, dict):
        quality = context.get('quality') if isinstance(context.get('quality'), dict) else {}
    grade = (quality.get('grade') or quality.get('data_grade') or context.get('data_grade')
             or context.get('quality_grade'))
    grade = str(grade).strip().upper() if grade is not None else None
    quality_score = quality.get('score', quality.get('quality_score', context.get('quality_score')))
    coverage = input_coverage if isinstance(input_coverage, dict) else {}
    total = coverage.get('total')
    covered = coverage.get('covered')
    missing_rate = coverage.get('missing_rate')
    if missing_rate is None and _finite(total) and _finite(covered) and float(total) > 0:
        missing_rate = 1.0 - float(covered) / float(total)
    alignment = feature_alignment if isinstance(feature_alignment, dict) else {}
    if missing_rate is None:
        missing_rate = alignment.get('missing_rate')
    missing = list(alignment.get('missing_features') or coverage.get('filled_cols') or [])
    blockers = list(alignment.get('blockers') or [])
    evidence = {
        'grade': grade,
        'quality_score': float(quality_score) if _finite(quality_score) else None,
        'coverage': (round(float(covered) / float(total), 4)
                     if _finite(total) and _finite(covered) and float(total) > 0 else None),
        'missing_rate': float(missing_rate) if _finite(missing_rate) else None,
        'missing_features': missing[:50],
        'alignment_degraded': bool(alignment.get('degraded')),
        'blockers': blockers[:20],
    }
    return evidence


def positive_target_scale(value):
    """W4-2: target_ref_stats.std is a JSON number, never a flag or display text."""
    if type(value) not in (float, int):
        return None
    try:
        scale = float(value)
    except OverflowError:
        return None
    return scale if math.isfinite(scale) and scale > 0 else None


def _interval_evidence(predictions):
    items = []
    invalid = []
    wide = []
    for target, item in (predictions or {}).items() if isinstance(predictions, dict) else []:
        item = item if isinstance(item, dict) else {'value': item}
        value = item.get('value', item.get('predicted_value'))
        low = item.get('conf_lo')
        high = item.get('conf_hi')
        calibration = item.get('interval_calibration')
        calibrated = isinstance(calibration, dict) and calibration.get('status') == 'available'
        if not (_finite(value) and _finite(low) and _finite(high) and float(low) <= float(high) and calibrated):
            invalid.append(target)
            items.append({'target': target, 'status': 'invalid', 'calibrated': calibrated})
            continue
        width = float(high) - float(low)
        scale = positive_target_scale(item.get('target_scale'))
        if scale is None:
            invalid.append(target); items.append({'target':target,'status':'target_scale_unavailable'}); continue
        relative = width / scale
        item_evidence = {
            'target': target,
            'status': 'available',
            'calibrated': True,
            'width': round(width, 8),
            'relative_width': round(relative, 8),
        }
        items.append(item_evidence)
        if relative >= 1.5:
            wide.append((target, 'extreme'))
        elif relative >= 0.5:
            wide.append((target, 'wide'))
    return {'targets': items, 'invalid_targets': invalid, 'wide_targets': wide}


def _mechanism_evidence(predictions):
    blocked = []
    baseline_only = []
    conflict = []
    for target, item in (predictions or {}).items() if isinstance(predictions, dict) else []:
        item = item if isinstance(item, dict) else {}
        evidence = item.get('hybrid_evidence')
        if not isinstance(evidence, dict):
            continue
        status = str(evidence.get('status') or '').upper()
        if status == 'BLOCKED':
            blocked.append(target)
        elif status == 'BASELINE_ONLY':
            baseline_only.append(target)
        residual = evidence.get('residual_value', evidence.get('residual_correction'))
        low, high = item.get('conf_lo'), item.get('conf_hi')
        if _finite(residual) and _finite(low) and _finite(high):
            scale = positive_target_scale(item.get('target_scale'))
            if scale is None:
                continue
            half_width = max((float(high) - float(low)) / 2.0, 0.0)
            if abs(float(residual)) > max(3.0 * half_width, scale):
                conflict.append(target)
    return {
        'blocked_targets': blocked,
        'baseline_only_targets': baseline_only,
        'conflict_targets': conflict,
    }


def evaluate_uncertainty(predictions, ood_status=None, applicability_domain=None,
                         feature_alignment=None, input_coverage=None,
                         hierarchical_disagreement=False, hierarchical_comparator=None,
                         context=None):
    """Fuse evidence into the four H5 operational modes.

    Priority is intentionally fail-closed: hard evidence failure/OOD/data-D
    outranks disagreement, which outranks boundary/wide intervals.
    """
    reasons = []
    supplement = []
    observations = []
    severity = 0

    def add(level, code, message, path=None):
        nonlocal severity
        severity = max(severity, _SEVERITY[level])
        reasons.append(code)
        observations.append(message)
        if path:
            supplement.append(path)

    quality = _quality_evidence(context, input_coverage, feature_alignment)
    grade = quality.get('grade')
    score = quality.get('quality_score')
    if grade == 'D' or (score is not None and score < 0.5):
        add('ABSTAIN', 'DATA_QUALITY_D', '数据质量为 D 或质量分低于 0.5', '补采原始测点并完成质量复核')
    if quality.get('blockers'):
        add('ABSTAIN', 'FEATURE_CONTRACT_BLOCKED', '运行时特征契约存在阻断项', '重新编译/发布匹配的特征 schema')
    missing_rate = quality.get('missing_rate')
    if missing_rate is not None and missing_rate > 0.5:
        add('ABSTAIN', 'KEY_FEATURES_MISSING', '缺失特征累计重要度超过 50%，当前数值不可作为预测', '补齐缺失特征后重新执行')
    elif missing_rate is not None and missing_rate > 0.1:
        add('CHECK_ONLY', 'FEATURES_MISSING', '缺失特征累计重要度超过 10%，只允许核查', '补齐缺失特征并重新校准')
    if quality.get('alignment_degraded') and not quality.get('blockers'):
        add('CHECK_ONLY', 'FEATURE_ALIGNMENT_DEGRADED', '特征契约要求显式降级', '补齐契约声明的窗口特征')

    ad = applicability_domain if isinstance(applicability_domain, dict) else {}
    ad_level = str(ad.get('level') or 'UNKNOWN').upper()
    if ad_level == 'OUT_OF_DOMAIN' or str(ood_status or '').lower() == 'out_of_dist':
        add('ABSTAIN', 'OUT_OF_DOMAIN', '输入超出训练应用域', '补充同工艺/产品/负荷/周期的域内批次')
    elif ad_level == 'UNKNOWN' or str(ood_status or '').lower() == 'unknown':
        add('ABSTAIN', 'OOD_EVIDENCE_UNAVAILABLE', '应用域证据不可用，不能把输入当作域内', '重新生成完整应用域工件并补充域内样本')
    elif ad_level == 'NEAR_BOUNDARY' or str(ood_status or '').lower() == 'near_boundary':
        add('DEGRADED', 'NEAR_DOMAIN_BOUNDARY', '输入处于应用域边界', '扩大观察窗并限制动作幅度')
    observations.append({'applicability_domain': ad_level})

    interval = _interval_evidence(predictions)
    if interval['invalid_targets']:
        add('ABSTAIN', 'INTERVAL_INVALID', '至少一个目标缺少有效且已校准的预测区间', '补齐独立 OOF 校准样本后重算区间')
    extreme = [target for target, kind in interval['wide_targets'] if kind == 'extreme']
    wide = [target for target, kind in interval['wide_targets'] if kind == 'wide']
    if extreme:
        add('ABSTAIN', 'INTERVAL_TOO_WIDE', f'目标区间极宽: {extreme}', '增加同工况校准样本或扩大观测窗')
    elif wide:
        add('DEGRADED', 'INTERVAL_WIDE', f'目标区间偏宽: {wide}', '扩大观察窗并限制动作幅度')

    comparator = hierarchical_comparator if isinstance(hierarchical_comparator, dict) else {}
    disagreement = bool(hierarchical_disagreement) or any(
        isinstance(value, dict) and value.get('disagreement') for value in comparator.values())
    if disagreement:
        add('CHECK_ONLY', 'MODEL_DISAGREEMENT', '主模型与批次/层级对照模型发生显著分歧', '核查批次身份、工况和标签延迟')

    mechanism = _mechanism_evidence(predictions)
    if mechanism['blocked_targets']:
        add('ABSTAIN', 'MECHANISM_COMPOSITION_BLOCKED', '机理+残差组合被阻断', '补齐机理基线、单位和 schema hash')
    if mechanism['baseline_only_targets']:
        add('DEGRADED', 'MECHANISM_BASELINE_ONLY', '部分目标只能使用机理基线', '复核残差模型适用域并限制动作')
    if mechanism['conflict_targets']:
        add('CHECK_ONLY', 'MECHANISM_RESIDUAL_CONFLICT', '机理基线与 ML 残差出现显著冲突', '核查机理参数、单位和测量质量')

    hard_conflict = False
    context = context if isinstance(context, dict) else {}
    for key in ('hard_constraint_conflict', 'constraint_conflict'):
        if context.get(key) is True:
            hard_conflict = True
    constraints = context.get('constraints')
    if isinstance(constraints, dict) and str(constraints.get('status', '')).upper() in {'CONFLICT', 'BLOCKED'}:
        hard_conflict = True
    if hard_conflict:
        add('ABSTAIN', 'HARD_CONSTRAINT_CONFLICT', '硬安全/守恒/不可操纵约束冲突', '修复约束冲突后重新编译输入')

    # Preserve order while removing duplicate reason codes and supplement paths.
    reasons = list(dict.fromkeys(reasons))
    supplement = list(dict.fromkeys(supplement))
    decision = DECISIONS[severity] if severity < len(DECISIONS) else 'ABSTAIN'
    if decision == 'PREDICT':
        supplement = ['保留当前预测、区间和证据快照']
    return {
        'contract': UQ_CONTRACT,
        'decision': decision,
        'formal_recommendation_allowed': decision == 'PREDICT',
        'display_prediction_allowed': decision in {'PREDICT', 'DEGRADED'},
        'action_limit': ('NONE' if decision == 'PREDICT' else
                         'CONSERVATIVE' if decision == 'DEGRADED' else 'NO_ACTION'),
        'reason_codes': reasons,
        'observations': observations,
        'supplement_evidence': supplement,
        'quality': quality,
        'applicability_domain': ad,
        'interval': interval,
        'model_disagreement': disagreement,
        'mechanism': mechanism,
    }


def apply_trust_policy(trust_result, decision_result):
    """Cap legacy trust/confidence scores so the new mode cannot be hidden."""
    result = dict(trust_result or {})
    breakdown = dict(result.get('breakdown') or {})
    decision = (decision_result or {}).get('decision', 'ABSTAIN')
    caps = {'PREDICT': 1.0, 'DEGRADED': 0.75, 'CHECK_ONLY': 0.45, 'ABSTAIN': 0.15}
    old = result.get('trust_score')
    cap = caps.get(decision, 0.15)
    result['trust_score'] = round(min(float(old), cap), 4) if _finite(old) else None
    breakdown['uq_decision'] = decision
    breakdown['uq_cap'] = cap
    breakdown['uq_reason_codes'] = list((decision_result or {}).get('reason_codes') or [])
    result['breakdown'] = breakdown
    result['confidence_cap'] = cap
    return result
