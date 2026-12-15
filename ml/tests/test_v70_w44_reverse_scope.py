"""Formal, task-bound reverse entry. No model artifacts, I/O or actual training."""
from copy import deepcopy
from pathlib import Path
import sys
from types import SimpleNamespace

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from engines.reverse import ReverseInferenceEngine


def _fixture():
    features = {'x': 0.0, 'independent': 2.0, 'x__std': 0.25}
    body = dict(process_code='pc1', task_id=7, training_run_id='v1',
                target_values={'y': 4.0}, current_values=features,
                constraint_set_sha256='d' * 64, mv_whitelist=['x', 'independent'],
                feature_bounds={'x': [-1, 2], 'independent': [1, 3]},
                fixed_features={'x__std': 0.25}, prediction_context={
                    'feature_row': dict(features), 'layer3_process_dynamic': [
                        {'stages': [{'units': [{'metrics': [{'field_code': 'x', 'actual_value': 0.0}]}]}]}]})
    state = dict(point=1.0, global_ok=True, refined=True, final='PREDICT', domain=True, calls=0)

    def de(objective, bounds, **kwargs):
        state['calls'] += 1
        assert kwargs['polish'] is False and bounds == [(-1, 2)]
        # Constant residual and a fitted linear baseline: target is 4 at x=1.
        assert objective([1.0]) < objective([0.0])
        return SimpleNamespace(success=state['global_ok'], fun=objective([1.0]), x=[1.0])

    def slsqp(objective, point, **kwargs):
        assert kwargs['method'] == 'SLSQP'
        x = [state['point']]
        return SimpleNamespace(success=state['refined'], fun=objective(x), x=x)

    def forward(ctx):
        row = ctx['feature_row']
        assert row['independent'] == 2.0 and row['x__std'] == 0.25
        assert ctx['layer3_process_dynamic'][0]['stages'][0]['units'][0]['metrics'][0]['actual_value'] == row['x']
        accepted = row['x'] == 0 or state['domain']
        status = 'PREDICT' if row['x'] == 0 else state['final']
        return {'predictions': {'y': {'value': 3.0 + row['x']}},
                'applicability_domain': {'formal_recommendation_allowed': accepted,
                                         'level': 'IN_DOMAIN' if accepted else 'UNKNOWN'},
                'uncertainty_decision': status,
                'uncertainty': {'formal_recommendation_allowed': status == 'PREDICT'}}

    te = SimpleNamespace(
        _process_code='pc1', _loaded_training_run_id='v1', _version_run_id='v1',
        _model_load_failure=None, _feature_cols=list(features), _target_cols=['y'],
        _models={'y': SimpleNamespace(predict=lambda data: [1.0])}, _model_type='xgboost',
        _last_metrics={'y': {'mae': 0.125}}, _chained_enabled=False,
        _baselines={'y': {'type': 'linear', 'features': ['x'], 'coef': [1.0],
                          'medians': [0.0], 'intercept': 2.0}},
        _scaler=SimpleNamespace(transform=lambda rows: rows), _append_cluster_feature=lambda rows: rows,
        _ml_modules={'np': np, 'xgb': SimpleNamespace(DMatrix=lambda a: a),
                     'sp_optimize': SimpleNamespace(differential_evolution=de, minimize=slsqp)},
        check_ml_available=lambda: True, predict_with_model=forward)
    return ReverseInferenceEngine(SimpleNamespace(pin_for_inference=lambda: te)), body, state


def test_reverse_pinned_mv_and_point_evidence():
    engine, request, _ = _fixture()
    copy = deepcopy(request)
    result = engine.infer(request)
    assert result['ok'] and result['reached'] and result['in_domain'] and result['refinement_converged']
    assert result['contract'] == 'reverse_range.v1' and result['diagnostic_only'] is False
    assert result['served_training_run_id'] == 'v1' and result['task_id'] == 7
    assert result['reference_ranges'] == [{'feature': 'x', 'lower': 1.0, 'upper': 1.0}]
    assert result['unidentifiable_features'] == ['independent']
    assert result['target_gaps']['y']['gap_over_mae'] == 0
    assert request == copy


@pytest.mark.parametrize('change', [
    {'process_code': 'pc2'}, {'training_run_id': None}, {'training_run_id': 'v2'},
    {'task_id': True}, {'constraint_set_sha256': 'old'}, {'constraint_failures': ['x']},
    {'target_values': {'absent': 10, 'y': 4}}, {'target_values': {'y': float('nan')}},
    {'prediction_context': {'feature_row': {'x': 1.0}}}, {'mv_whitelist': ['x__std']},
    {'fixed_features': {'x': 0}}, {'feature_bounds': {'x': [-1, 2]}},
    {'method': 'minimize'}, {'physical_constraints': {'mass_balance': [{'features': ['missing']}]}}
])
def test_identity_or_constraint_mismatch_never_falls_back(change):
    engine, request, state = _fixture()
    result = engine.infer({**request, **change})
    assert not result['ok'] and not result.get('reference_ranges')
    assert state['calls'] == 0


@pytest.mark.parametrize('change,reason', [
    ({'global_ok': False}, 'GLOBAL_SOLVER_FAILED'), ({'refined': False}, 'REFINEMENT_FAILED'),
    ({'point': 3}, 'INFEASIBLE_SOLUTION'), ({'domain': False}, 'APPLICATION_DOMAIN_UNPROVEN'),
    ({'final': 'ABSTAIN'}, 'PREDICTION_ABSTAINED'), ({'final': 'CHECK_ONLY'}, 'PREDICTION_ABSTAINED')
])
def test_ineligible_solution_cannot_produce_advice(change, reason):
    engine, request, state = _fixture()
    state.update(change)
    result = engine.infer(request)
    assert not result['ok'] and result['errorCode'] == reason and not result.get('reference_ranges')


def test_solver_success_cannot_override_hard_constraints():
    engine, request, _ = _fixture()
    request['physical_constraints'] = {'mass_balance': [{'features': ['x'], 'total': 2.0, 'tolerance': 0.0}]}
    result = engine.infer(request)
    assert not result['ok'] and result['errorCode'] == 'INFEASIBLE_SOLUTION'


def test_unreachable_reports_individual_error_but_no_recommendation():
    engine, request, _ = _fixture()
    request['target_values']['y'] = 100
    result = engine.infer(request)
    assert result['errorCode'] == 'TARGET_UNREACHABLE' and not result['ok']
    assert not result['reference_ranges'] and not result['reached']
    assert result['target_gaps']['y']['gap_over_mae'] == 768
