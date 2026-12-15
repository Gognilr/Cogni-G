"""Small real CPU GBDT release probe; no corpus, optional services or external network."""
import pathlib,sys
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[1]))

def test_heldout_cqr_survives_real_gbdt_publication_and_reload(tmp_path,monkeypatch):
    import numpy as np,pandas as pd,joblib,xgboost as xgb
    from scipy import stats
    from sklearn.preprocessing import StandardScaler
    from sklearn.ensemble import IsolationForest
    from sklearn.model_selection import KFold
    from sklearn.metrics import mean_absolute_error,r2_score
    from engines import training
    from engines.uncertainty import calibrate_interval
    monkeypatch.setattr(training,'ML_MODEL_DIR',str(tmp_path))
    te=training.TrainingEngine('tree_fixture')
    te._ml_modules=dict(np=np,pd=pd,joblib=joblib,xgb=xgb,sp_stats=stats,
        StandardScaler=StandardScaler,IsolationForest=IsolationForest,KFold=KFold,
        mae=mean_absolute_error,r2=r2_score)
    te._ml_available=True;te._dependency_state='ready'
    rng=np.random.default_rng(301)
    cols=['a','b','c','d']
    cfg=dict(feature_cols=cols,label_cols=['score'],model_type='xgboost',
        validation_mode='time_rolling',validation_time_field='_clock',validation_folds=3,
        baselines={'score':{'type':'linear','features':['a']}},config_revision=1,hyperparam_search=False,
        window_feature_schema={'version':training._WF_SCHEMA_VERSION,'hash':training._WF_SCHEMA_HASH})
    assert te.set_schema(**cfg)['ok']
    for i in range(180):
        v=rng.normal(size=4)
        te._data_pool.append({**dict(zip(cols,map(float,v))),'score':float(2*v[0]+v[1]**2+.2*rng.normal()),
            '_sid':i,'_clock':str(pd.Timestamp('2020-01-01',tz='UTC')+pd.Timedelta(hours=i))})
    te._train_worker('pool',training_run_id='tree-v1',schema_snapshot=te._schema_override)
    assert te._status==te.STATUS_DONE,te._message
    assert te._feature_gains['source']=='observed_model_gain'
    assert te._last_metrics['score']['preprocessing_fit']=='training_partition_only'
    cal=te._cqr_calibration['score']
    assert cal['status']=='available' and 0<cal['calibration_n']<180 and cal['evaluation_n']>0
    context={'feature_row':{'a':.1,'b':.6,'c':.3,'d':.7}}
    def check(engine):
        item=engine.pin_for_inference().predict_with_model(context)['predictions']['score']
        ev=item['interval_calibration']
        assert ev['score_family']=='quantile_nonconformity'
        wanted=calibrate_interval(item['value'],item['q10'],item['q90'],ev['adaptive'],context=context,process_code='tree_fixture')
        assert np.isclose(wanted['lower'],item['conf_lo'],atol=.00011)
        assert np.isclose(wanted['upper'],item['conf_hi'],atol=.00011)
        return item['value'],item['conf_lo'],item['conf_hi']
    expected=check(te)
    cold=training.TrainingEngine('tree_fixture');cold._ml_modules=te._ml_modules
    cold._ml_available=True;cold._dependency_state='ready'
    cold._restore_persisted_model(cold._ml_modules,cold._model_state_epoch)
    assert cold._loaded_training_run_id=='tree-v1' and check(cold)==expected
