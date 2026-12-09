"""Pure boundaries for process-scoped schema and finite numerical evidence."""
import copy
import math
import re

MODEL_CONTRACT = 'cogni.model.v7.r56.1'
_CODE = re.compile(r'[A-Za-z0-9][A-Za-z0-9_-]{0,127}\Z')

def valid_process(code):
    return isinstance(code,str) and _CODE.fullmatch(code) is not None

def valid_revision(revision):
    return type(revision) is int and revision >= 1

def run_config(schema, override=None):
    cfg=copy.deepcopy(schema or {})
    if override is None:
        return cfg
    if not isinstance(override,dict) or not set(override)<= {'mode','group_field','time_field','folds'}:
        raise ValueError('VALIDATION_OVERRIDE_INVALID')
    folds=override.get('folds',cfg.get('validation_folds'))
    clock=override.get('time_field')
    if (cfg.get('validation_mode')!='group_batch' or override.get('mode')!='time_rolling' or
            override.get('group_field') is not None or not isinstance(clock,str) or not clock.strip() or
            type(folds) is not int or not 2 <= folds <= 10):
        raise ValueError('VALIDATION_OVERRIDE_INVALID')
    cfg.update(validation_mode='time_rolling',validation_group_field=None,validation_time_field=clock,
               validation_folds=folds,validation_override_reason='INSUFFICIENT_BATCH_GROUPS')
    return cfg

def finite_json(value):
    if isinstance(value, dict): return {k:finite_json(v) for k,v in value.items()}
    if isinstance(value, (list,tuple)): return [finite_json(v) for v in value]
    if isinstance(value,float) and not math.isfinite(value): return None
    return value

def observed_stats(np, matrix, columns):
    # Use only real observations in original physical units. No imputations.
    result={}
    for i, col in enumerate(columns):
        vals=matrix[:,i]
        vals=vals[np.isfinite(vals)]
        if len(vals):
            result[col]={'n':int(len(vals)), 'mean':float(np.mean(vals,dtype=np.float64)),
                         'std':float(np.std(vals,dtype=np.float64)),
                         'percentiles':[float(v) for v in np.percentile(vals,[10,25,50,75,90])]}
    return result
