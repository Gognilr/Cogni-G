"""W4-4 主动采样契约：仅合成数值、估计器桩，不启服务、不训练、不调实际求解器。
关联既有专项：test_c2b_constrained_bo.py、test_gpbo_sense.py。旧 H12 裸请求不代表正式凭证。
"""
from pathlib import Path
import sys
from types import SimpleNamespace as NS
import unittest
from unittest.mock import patch

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from engines import gpbo


def request():
    return dict(process_code='proc_a', training_run_id='r1', task_id=1,
                constraint_set_sha256='a' * 64, constraint_status='READY', constraint_failures=[],
                mv_whitelist=['x'], bounds={'x': [0, 3]}, limits={'x': [0, 3], 'z': [-1, 4]},
                current_values={'x': 1.5, 'z': 3}, max_step_change={'x': 1}, uncertainty={},
                mechanism_constraints=[], acquisition='auto', top_k=5)


def engine():
    # 故意令桩的输出只取非 MV 列；泄漏训练中位数会从 3（或实测 0）变成 20。
    return NS(_process_code='proc_a', _loaded_training_run_id='r1', _version_run_id='r1',
              _model_type='xgboost', _scaler=NS(transform=lambda x: x),
              _feature_cols=['x', 'z'], _feature_medians={'x': 2, 'z': 20},
              _models={'y': NS(predict=lambda x: x[:, 1])}, _target_cols=['y'],
              _q10_models={}, _q90_models={}, _chained_enabled=False, _baselines={},
              _calibration_residuals={}, _append_cluster_feature=lambda x: x,
              _ood_detector=NS(decision_function=lambda x: -x[:, 0]),
              _applicability_domain={
                  'leverage_center': [1., 2.], 'leverage_gram_inverse': np.eye(3).tolist(),
                  'leverage_near_threshold': 90., 'leverage_threshold': 100.,
                  'knn_reference_vectors': [[1., 2.], [2., 3.]],
                  'knn_distance_p95': 9., 'knn_distance_p99': 10.,
              }, _mspc=None, _pool_to_dataframe=lambda pd: None)


def sample(p, model=None):
    modules = {'np': np, 'xgb': NS(DMatrix=lambda x: x), 'pd': None}
    with patch.object(gpbo, '_try_import_ml', return_value=(True, modules)):
        return gpbo._suggest_sampling_handler(model or engine(), p)


def rule(left, right):
    return dict(id=1, name='check', criterion_type='boolean', range_lo=None, range_hi=None,
                expr={'t': 'bin', 'op': '<', 'l': left, 'r': right})


class SamplingContract(unittest.TestCase):
    def test_scoped_receipt_and_actual_zero(self):
        for actual, mode in ((0, 'auto'), (3, 'explore')):
            p = dict(request(), current_values={'x': 1.5, 'z': actual}, acquisition=mode)
            if mode == 'explore':
                p.update(target='y', constraint_status='DEGRADED')
            r = sample(p)
            self.assertTrue(r['ok'], r)
            self.assertEqual(r['adjustable'], ['x'])
            self.assertEqual(r['acquisition_used'], 'interval_ood')
            self.assertEqual(bool(r['fallback_reason']), mode == 'explore')
            self.assertNotIn('served_training_run_id', r)  # 版本只能由路由按实际固定引擎盖章
            for key in ('process_code', 'task_id', 'constraint_set_sha256'):
                self.assertEqual(r[key], p[key])
            self.assertEqual(len(r['suggestions']), p['top_k'])
            for item in r['suggestions']:
                self.assertIs(item['optimizer_generated'], True)
                self.assertEqual(set(item['combo']), {'x'})
                self.assertLessEqual(abs(item['combo']['x'] - 1.5), 1)
                self.assertEqual(item['interval_validation'], {'passed': True, 'checks': []})
                self.assertEqual(item['predicted_value'], actual)

    def test_missing_signal_and_legacy_version_only_are_not_authority(self):
        p = request()
        for key in p:
            with self.subTest(key=key):
                self.assertFalse(sample({k: v for k, v in p.items() if k != key}).get('suggestions'))
        old = {k: p[k] for k in ('process_code', 'training_run_id', 'bounds', 'limits')}
        self.assertEqual(sample(old)['code'], 'CONSTRAINT_IDENTITY_MISSING')
        for version in (None, '', 'r2'):
            self.assertEqual(sample(dict(old, training_run_id=version))['code'], 'MODEL_VERSION_UNAVAILABLE')

    def test_invalid_envelope_never_reaches_candidate_generation(self):
        with patch.object(gpbo, '_lhs_unit', side_effect=AssertionError('不得进入候选生成')):
            for change in (
                dict(task_id=True), dict(task_id=2**53), dict(task_id=0), dict(process_code='proc_b'),
                dict(constraint_set_sha256='A' * 64), dict(constraint_set_sha256='a' * 63),
                dict(constraint_status='BLOCKED'), dict(constraint_failures=['missing']),
                dict(mv_whitelist=['x', 'x']), dict(mv_whitelist=[]), dict(top_k=True), dict(top_k=11),
                dict(target='other'), dict(acquisition='ei'), dict(acquisition='ei', sense='invalid'),
                dict(current_values={'x': 1}), dict(current_values={'x': 1, 'z': False}),
                dict(current_values={'x': 1, 'z': float('nan')}), dict(current_values={'x': 1, 'z': 5}),
                dict(bounds={'x': [0, 3], 'z': [2, 4]}), dict(limits={}), dict(limits={'x': [0, 2]}),
                dict(bounds={'x': [1, float('inf')]}), dict(bounds={'x': [2, 1]}),
                dict(max_step_change={'x': -1}), dict(uncertainty={'x': True}),
                dict(mechanism_constraints=[{}]), dict(mechanism_constraints=None),
            ):
                with self.subTest(change=change):
                    self.assertFalse(sample(dict(request(), **change)).get('suggestions'))
            for error in ({'_model_load_failure': object()}, {'_version_run_id': 'r2'}):
                model = engine()
                vars(model).update(error)
                self.assertFalse(sample(request(), model).get('suggestions'))

    def test_only_referenced_precision_and_no_derived_permission(self):
        model = engine()
        model._feature_cols.append('x__std')
        model._applicability_domain.update(leverage_center=[1., 2., 0.],
            leverage_gram_inverse=np.eye(4).tolist(), knn_reference_vectors=[[1., 2., 0.], [2., 3., 0.]])
        check = rule({'t': 'field', 'code': 'x'}, {'t': 'field', 'code': 'z'})
        p = dict(request(), mechanism_constraints=[check], uncertainty={'x': .1, 'z': .1})
        self.assertFalse(sample(p, model).get('suggestions'))  # 缺非 MV 实测不补 0
        p['current_values']['x__std'] = 0
        r = sample(p, model)
        self.assertTrue(r['suggestions'])
        for row in r['suggestions']:
            self.assertEqual(row['interval_validation']['checks'],
                             [{'id': 1, 'name': 'check', 'passed': True, 'result': True}])
        self.assertFalse(sample(dict(p, uncertainty={'x': .1}), model).get('suggestions'))
        p['mv_whitelist'].append('x__std')
        p['bounds']['x__std'] = p['limits']['x__std'] = [0, 1]
        self.assertFalse(sample(p, model).get('suggestions'))

    def test_negative_power_crossing_zero_and_overflow_not_proven(self):
        power = {'t': 'fn', 'name': 'pow', 'args': [{'t': 'field', 'code': 'z'}, {'t': 'const', 'v': -2}]}
        p = dict(request(), mechanism_constraints=[rule(power, {'t': 'const', 'v': 3})],
                 uncertainty={'z': 1})
        self.assertTrue(sample(p)['suggestions'])
        for value in (-1, 0, 1):
            p['current_values']['z'] = value
            self.assertFalse(sample(p).get('suggestions'))
        huge = {'t': 'const', 'v': 1e308}
        p['mechanism_constraints'] = [rule(huge, {'t': 'bin', 'op': '*', 'l': huge, 'r': huge})]
        self.assertFalse(sample(p).get('suggestions'))

    def test_unrounded_point_and_hybrid_prediction(self):
        model = engine()
        model._window_feature_schema = {'hash': 'test'}
        model._baselines['y'] = dict(type='linear', features=['x'], coef=[2], medians=[100], intercept=1)
        lo, hi = 1.000011, 1.000012
        p = dict(request(), bounds={'x': [lo, hi]}, current_values={'x': lo, 'z': 3})
        r = sample(p, model)
        self.assertTrue(r['suggestions'])
        for item in r['suggestions']:
            x = item['combo']['x']
            self.assertTrue(lo <= x <= hi)
            self.assertAlmostEqual(item['predicted_value'], 1 + 2 * x + 3)
        model._window_feature_schema = None
        self.assertFalse(sample(p, model).get('suggestions'))

    def test_no_unverified_prediction_domain_or_ranking(self):
        for prop, value in (('_applicability_domain', None), ('_ood_detector', None),
                            ('_ood_detector', NS(decision_function=lambda x: np.full(len(x), np.nan)))):
            model = engine()
            setattr(model, prop, value)
            self.assertFalse(sample(request(), model).get('suggestions'))
        model = engine()
        model._applicability_domain.update(leverage_center=[40., 40.],
                                          knn_reference_vectors=[[40., 40.], [41., 41.]])
        self.assertFalse(sample(request(), model).get('suggestions'))
        for value in (np.nan, np.inf, True):
            model = engine()
            model._models['y'].predict = lambda x: np.full(len(x), value)
            self.assertFalse(sample(request(), model).get('suggestions'))


if __name__ == '__main__':
    unittest.main()
