import pathlib, sys
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from engines.training import TrainingEngine
from engines import training
from engines.training_contract import run_config, valid_process, valid_revision

def test_cache_is_scoped_and_restart_needs_canonical_reack(tmp_path, monkeypatch):
    monkeypatch.setattr(training,'ML_MODEL_DIR',str(tmp_path))
    a=TrainingEngine('fixture_a')
    res=a.set_schema(['x'],['y'],model_type='pls',config_revision=2)
    assert (res['ok'],res['process_code'],res['config_revision'])==(True,'fixture_a',2)
    assert not a.set_schema(['other'],['y'],config_revision=2)['ok']
    assert not a.set_schema(['x'],['y'],config_revision=1)['ok']
    b=TrainingEngine('fixture_b')
    assert b._schema_override is None
    reloaded=TrainingEngine('fixture_a')
    assert reloaded._schema_override['model_type']=='pls' and not reloaded._config_confirmed
    samples=[{'x':1,'y':2}]
    assert reloaded.add_samples(samples,config_revision=2)['code']=='TRAINING_CONFIG_REVISION_MISMATCH'
    assert reloaded._data_pool==[]
    assert reloaded.set_schema(['x'],['y'],model_type='pls',config_revision=2)['ok']
    assert not valid_process('cOn') and not valid_process('LPT9') and valid_process('control_1')
    assert not valid_process('') and valid_process('fixture_a') and not valid_revision(True)

def test_runtime_validation_override_does_not_change_authoritative_schema():
    cached={'validation_mode':'group_batch','validation_folds':4,'validation_group_field':'_production_batch_id','feature_cols':['x']}
    run=run_config(cached,{'mode':'time_rolling','time_field':'_sample_at','folds':4})
    assert run['validation_group_field'] is None and cached['validation_group_field']=='_production_batch_id'
    assert run['feature_cols']==['x'] and run['validation_mode']=='time_rolling'
    import pytest
    with pytest.raises(ValueError): run_config(cached,{'mode':'random_kfold'})

def test_shared_task_feature_row_has_no_fallback_or_synthetic_flags():
    from engines.common import _extract_feature_row
    context={'data_quality':{'flags':['prior_prediction']},'raw_material':{'noise':9}}
    assert _extract_feature_row({**context,'feature_row':{'x':2,'bool':True,'bad':float('nan')}})=={'x':2}
    assert _extract_feature_row({**context,'feature_row':{}})=={}
