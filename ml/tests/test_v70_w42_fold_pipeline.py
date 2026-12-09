"""Synthetic numerical integration of fold state, stacking and additive evidence."""
import sys, pathlib
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[1]))
import numpy as np
from engines.fold_pipeline import prepare,encode_centers,stable_centers
from engines.chain_evidence import ScopedChain
from engines.training_contract import compose_attribution

def test_fold_invariance_time_drift_and_onehot():
    rng=np.random.default_rng(7)
    X=rng.normal(size=(90,3)); X[::9,1]=np.nan
    y=np.nan_to_num(X[:,0])*(1.+np.arange(90)/40.)
    a=prepare(X,y,np.arange(30),np.arange(30,50),['a','b','c'],'y',{'type':'linear','features':['a']},10,8)
    X2=X.copy();X2[30:50]=1.e7;y2=y.copy();y2[30:50]=-1.e7
    b=prepare(X2,y2,np.arange(30),np.arange(30,50),['a','b','c'],'y',{'type':'linear','features':['a']},10,8)
    assert np.array_equal(a.medians,b.medians) and np.array_equal(a.mean,b.mean)
    assert np.allclose(a.centers,b.centers) and np.array_equal(a.train_x,b.train_x)
    assert a.baseline==b.baseline and np.allclose(a.train_y,b.train_y)
    future=prepare(X,y,np.arange(60),np.arange(60,80),['a','b','c'],'y',{'type':'linear','features':['a']},10,8)
    assert abs(a.baseline['coef'][0]-future.baseline['coef'][0])>.1
    assert np.all(a.valid_x[:,-8:].sum(axis=1)==1)
    assert np.all(encode_centers(X[:3],[],8)[:,-8:]==0)

def test_chain_never_reads_outer_validation_or_own_target():
    ids=np.arange(48); labels={'a':ids*1.,'b':ids*2.}
    calls=[]
    def splits(rows):
        k=len(rows)//3
        return [(np.arange(k),np.arange(k,2*k)),(np.arange(2*k),np.arange(2*k,len(rows)))] if k>=2 else []
    def fit(target,tr,q,tx,vx):
        assert not set(tr)&set(q)
        calls.append((target,tr,q))
        return np.full(len(q),labels[target][tr].mean())
    chain=ScopedChain(['a','b'],labels,splits,fit)
    v=chain.matrix(['a','b'],ids[:36],ids[36:])
    assert np.isfinite(v).all() and all(np.max(tr)<36 for _,tr,_ in calls)
    o=chain.oof(['a'],ids[:36]);assert np.isnan(o[:12]).all() and np.isfinite(o[12:]).all()
    y2={c:vals.copy() for c,vals in labels.items()}
    for val in y2.values(): val[36:]=1.e8
    replica=ScopedChain(['a','b'],y2,splits,lambda t,tr,q,tx,vx:np.full(len(q),y2[t][tr].mean()))
    assert np.array_equal(v,replica.matrix(['a','b'],ids[:36],ids[36:]))
    import pytest
    with pytest.raises(ValueError,match='OVERLAP'): chain.one('a',np.arange(10),np.arange(3,6))

def test_baseline_and_shap_reconstruct_including_omitted_columns():
    fc=['x','z','q','w','s','r']; raw=[8,0,0,0,0,0]
    values=compose_attribution(fc,raw,{'x':{'mean':5}},2.,[.5,.4,.3,.2,.1,.05,10.],{'intercept':3.,'coef':[2.],'features':['x']})
    assert np.isclose(values['base_value']+values['shap_value'],2+11.55+3+16)
    assert len(values['top_features'])==5 and values['top_features'][0]['feature']=='x'
    assert np.isclose(sum(v['contribution'] for v in values['top_features'])+values['omitted_contribution'],values['shap_value'])
    pure=compose_attribution(fc,raw,{'x':{'mean':5}},2.,[.5]*7,{'intercept':3.,'coef':[2.],'features':['x']},True)
    assert pure['base_value']+pure['shap_value']==19.

import pytest
@pytest.mark.parametrize('chain',[False,True])
def test_worker_real_pls_fold_receipt(tmp_path,monkeypatch,chain):
    # Use real sklearn PLS, NumPy, pandas and joblib, no unused XGBoost/SHAP install required.
    from engines import training
    import pandas as pd,joblib
    from scipy import stats
    from sklearn.preprocessing import StandardScaler
    from sklearn.cross_decomposition import PLSRegression
    from sklearn.model_selection import KFold
    from sklearn.metrics import mean_absolute_error,r2_score
    from sklearn.ensemble import IsolationForest
    monkeypatch.setattr(training,'ML_MODEL_DIR',str(tmp_path))
    te=training.TrainingEngine('synthetic')
    te._ml_modules=dict(np=np,pd=pd,joblib=joblib,xgb=None,sp_stats=stats,
        StandardScaler=StandardScaler,PLSRegression=PLSRegression,KFold=KFold,IsolationForest=IsolationForest,
        mae=mean_absolute_error,r2=r2_score)
    te._ml_available=True;te._dependency_state='ready'
    rng=np.random.default_rng(22)
    for i in range(120):
        x,z,w=rng.normal(size=3)
        te._data_pool.append({'x':x,'z':z,'w':w,'y':x*(1+i/60)+z*.1+rng.normal(scale=.1),
            '_sid':i,'_when':pd.Timestamp('2020-01-01',tz='UTC')+pd.Timedelta(hours=i)})
        te._data_pool[-1]['_when']=str(te._data_pool[-1]['_when'])
        te._data_pool[-1]['later']=2.*x+.5*z+w+rng.normal(scale=.1)
    for i in range(30): te._data_pool.append({'x':1,'y':2,'_sid':120+i})
    cfg={'feature_cols':['x','z','w'],'label_cols':['y'],'model_type':'pls','validation_mode':'time_rolling',
        'validation_time_field':'_when','validation_folds':3,'baselines':{'y':{'type':'linear','features':['x']}},
        'config_revision':1,'window_feature_schema':{'version':training._WF_SCHEMA_VERSION,'hash':training._WF_SCHEMA_HASH}}
    if chain: cfg.update(label_cols=['y','later'],chained_targets=True)
    canonical=te.set_schema(**cfg)
    assert canonical['ok'] and canonical['config_revision']==1
    te._train_worker('pool',training_run_id='synthetic-fold-evidence',schema_snapshot=te._schema_override)
    assert te._status==te.STATUS_DONE,te._message
    assert te._training_coverage['rows_excluded']==30 and te._training_coverage['rows_included']==120
    m=te._last_metrics['y'];assert m['validation_available'] and m['preprocessing_fit']=='training_partition_only'
    coeff=[item['coef'][0] for item in m['fold_baselines']]
    assert len(set(np.round(coeff,3)))>=2
    from engines.predict import PredictionEngine
    import json
    reply=PredictionEngine(te).predict({'feature_row':{'x':.3,'z':0.,'w':.1},'data_quality':{'grade':'A','score':1.}})
    assert reply['model_version']=='synthetic-fold-evidence'
    assert json.loads(reply['shap_json'])==[]  # PLS has no TreeSHAP, do not invent feature contributions
    recovered=training.TrainingEngine('synthetic')
    recovered._ml_modules=te._ml_modules
    recovered._ml_available=True; recovered._dependency_state='ready'
    recovered._restore_persisted_model(recovered._ml_modules,recovered._model_state_epoch)
    assert recovered._loaded_training_run_id==reply['model_version']
    ctx={'feature_row':{'x':.3,'z':0.,'w':.1},'data_quality':{'grade':'A','score':1.}}
    expected=te.pin_for_inference().predict_with_model(ctx)['predictions']
    restored=recovered.pin_for_inference().predict_with_model(ctx)['predictions']
    assert set(restored)==set(expected) and set(expected)==set(cfg['label_cols'])
    assert all(restored[t]['value']==expected[t]['value'] for t in expected)

    if chain:
        assert te._chain_cols_for['later']==['y'] and te._last_metrics['later']['cv_folds']>=2
