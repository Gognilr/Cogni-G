"""Synthetic, dimensionless fixtures for W4-2 numerical release gates."""
import json, pathlib, sys
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[1]))
import numpy as np
from engines.training_contract import observed_stats,admit_observations,feature_gain_weights,observed_coverage
from engines.uncertainty import build_adaptive_calibration,calibrate_interval,_interval_evidence,evaluate_uncertainty
from engines.conformal import build_mondrian_calibration,select_margin
from engines.safe_artifact_loader import atomic_write_json
from engines.predict import PredictionEngine
from types import SimpleNamespace

def test_observed_rows_gain_and_target_scale():
    X=np.array([[480.,1.,np.nan],[500.,2.,np.nan],[520.,np.nan,1.],[900.,np.nan,np.nan]])
    keep,receipt=admit_observations(np,X,['x','z','w'])
    assert keep.tolist()==[True,True,True,False] and receipt['rows_excluded']==1 and receipt['column_coverage']['w']==.25
    assert observed_stats(np,X[keep],['x','z','w'])['x']['mean']==500.
    gains=feature_gain_weights(['x','z','w'],{'y':SimpleNamespace(get_score=lambda **kw:{'f0':.92,'f1':.08})},{})
    cov=observed_coverage({'x':1,'w':2},['x','z','w'],gains)
    assert cov['covered']==2 and cov['missing_rate']==.08 and cov['filled_cols']==['z']
    predictions={'y':{'value':.3,'conf_lo':.1,'conf_hi':.5,'target_scale':.5,'interval_calibration':{'status':'available'}}}
    assert _interval_evidence(predictions)['wide_targets']==[('y','wide')]
    for rate,want in [(0.1,None),(.10001,'FEATURES_MISSING'),(.5,'FEATURES_MISSING'),(.50001,'KEY_FEATURES_MISSING')]:
        res=evaluate_uncertainty(context={},predictions=predictions,ood_status='in_dist',
             applicability_domain={'level':'IN_DOMAIN'},input_coverage={'covered':2,'total':3,'missing_rate':rate})
        assert ('KEY_FEATURES_MISSING' in res['reason_codes'])==(want=='KEY_FEATURES_MISSING')
        assert ('FEATURES_MISSING' in res['reason_codes'])==(want=='FEATURES_MISSING')
    assert observed_coverage({},[],{})['missing_rate'] is None

def test_target_scale_must_be_a_positive_number_without_disguising_data_quality():
    # A narrow, calibrated interval would be accepted if True silently became 1.0.
    te = SimpleNamespace(_target_cols=['y'], _training_ref_stats={}, CN_LABEL_NAMES={},
                         _loaded_training_run_id='synthetic', support_sample_count=lambda: 12,
                         compute_input_coverage=lambda ctx: {'covered': 1, 'total': 1})
    engine = PredictionEngine(te)
    engine._compute_real_shap = lambda *args: []
    ctx = {'data_quality': {'grade': 'A'}}
    item = {'value': 10., 'conf_lo': 9.9, 'conf_hi': 10.1, 'q10': 9.9, 'q90': 10.1,
            'interval_calibration': {'status': 'available'}}
    raw = {'predictions': {'y': item}, 'ood_status': 'in_dist',
           'applicability_domain': {'level': 'IN_DOMAIN'}}
    item['hybrid_evidence'] = {'residual_value': 2.}  # Invalid scale cannot support a conflict.
    for scale in (True, False, '1', 'bad', None, 0, -1, float('nan'), float('inf'), -float('inf'), 10**400):
        item['target_scale'] = scale
        te._target_ref_stats = {'y': {'mean': 10., 'std': scale}}
        reply = engine._format_ml_prediction(raw, ctx)
        assert reply['uncertainty_decision'] == 'ABSTAIN'
        assert reply['abstain_reasons'] == ['INTERVAL_INVALID']
        assert reply['uncertainty']['interval']['targets'][0]['status'] == 'target_scale_unavailable'
        assert json.loads(reply['prediction_json'])['predictions'] == []
        assert reply['trust_score_breakdown']['d4_training_domain'] is None
    del item['hybrid_evidence']
    for scale in (1, 1.0):
        item['target_scale'] = scale
        te._target_ref_stats = {'y': {'mean': 10., 'std': scale}}
        reply = engine._format_ml_prediction(raw, ctx)
        assert reply['uncertainty_decision'] == 'PREDICT' and not reply['abstain_reasons']
        assert reply['trust_score_breakdown']['d4_training_domain'] == 1.
        assert json.loads(reply['prediction_json'])['predictions'][0]['predicted_value'] == 10.


def test_unseen_homoscedastic_coverage_single_score_family():
    rng=np.random.default_rng(42)
    cal=rng.normal(size=900); hold=rng.normal(size=4000)
    lo,hi=-.8,.8
    scores=np.maximum(np.maximum(lo-cal,cal-hi),0.)
    calidx=build_adaptive_calibration(scores,np.zeros(len(cal)),[],process_code='unit_fixture')
    actual=calibrate_interval(0.,lo,hi,calidx,context={},process_code='unit_fixture')
    direct=build_mondrian_calibration(cal,[lo]*len(cal),[hi]*len(cal),[None]*len(cal))
    assert np.isclose(actual['lower'],lo-direct['global_margin']) and np.isclose(actual['upper'],hi+direct['global_margin'])
    coverage=np.mean((actual['lower']<=hold)&(hold<=actual['upper']))
    assert .86<coverage<.94
    sparse=build_mondrian_calibration([1]*8,[0]*8,[2]*8,[None]*8)
    assert select_margin(sparse,'absent')==(None,'global_fallback_group_unavailable')
    assert build_adaptive_calibration([1]*8,[0]*8)['status']=='unavailable'

def test_no_model_zero_setpoint_and_strict_json(tmp_path):
    te=SimpleNamespace(predict_with_model=lambda c:None)
    te.pin_for_inference=lambda:te
    engine=PredictionEngine(te)
    ctx={'layer3_process_dynamic':[{'stages':[{'units':[{'metrics':[{'field_code':'x','actual_value':.1,'setpoint_value':0},
        {'field_code':'y','actual_value':3,'setpoint_value':0},
        {'field_code':'no_bounds','actual_value':999,'setpoint_value':0}]}]}]}]}
    ctx['layer6_constraint_boundary']=[{'field_code':c,'safe_range':{'min':0.,'max':10.}} for c in ('x','y')]
    reply=engine.predict(ctx)
    assert json.loads(reply['prediction_json'])['predictions']==[] and reply['model_version'] is None
    assert [m['field_code'] for m in json.loads(reply['anomaly_flags_json'])]==['y']
    te._feature_cols=['temp']; te._training_ref_stats={'temp':{'mean':500.,'std':10.}}
    assert engine._compute_standardized_novelty({'feature_row':{'temp':500.}})['overall_novelty']=='low'
    te._target_ref_stats={'y':{'mean':.3,'std':.1}};te._target_cols=['y']
    assert engine._compute_physics_align_score([{'field_code':'y','predicted_value':.3}])==1.
    assert engine._compute_physics_align_score([{'field_code':'other','predicted_value':.3}]) is None
    p=tmp_path/'fixture.json';atomic_write_json(p,{'n':[float('inf'),float('nan'),3.]})
    assert json.loads(p.read_text(),parse_constant=lambda v:(_ for _ in ()).throw(ValueError(v)))=={'n':[None,None,3.]}
