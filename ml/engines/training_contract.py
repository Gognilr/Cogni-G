"""Pure boundaries for process-scoped schema and finite numerical evidence."""
import copy
import math
import re

MODEL_CONTRACT = 'cogni.model.v7.r56.1'
_CODE = re.compile(r'[A-Za-z0-9][A-Za-z0-9_-]{0,63}\Z')

def valid_process(code):
    return (isinstance(code,str) and _CODE.fullmatch(code) is not None and
            code.upper() not in {'CON','PRN','AUX','NUL',*(f'COM{i}' for i in range(1,10)),*(f'LPT{i}' for i in range(1,10))})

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
    if (cfg.get('validation_mode') not in ('group_batch','time_rolling_batch') or override.get('mode')!='time_rolling' or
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

def admit_observations(np, matrix, columns):
    """Retain the configured denominator even for entirely unobserved columns."""
    mask=np.isfinite(matrix)
    admitted=mask.sum(axis=1)*2 >= len(columns)
    return admitted, {
        'rows_input':len(matrix),'rows_included':int(admitted.sum()),
        'rows_excluded':int((~admitted).sum()),'min_coverage':0.5,
        'column_coverage':{c:float(mask[:,i].mean()) if len(matrix) else None for i,c in enumerate(columns)}}

def feature_gain_weights(columns, models, permutation):
    """Normalize each trained target's physical-column gain before averaging targets."""
    target_weights=[]
    for target,model in (models or {}).items():
        values=[]
        try:
            if callable(getattr(model,'get_score',None)):
                gains=model.get_score(importance_type='gain')
                values=[gains.get(c,gains.get('f'+str(i),0.0)) for i,c in enumerate(columns)]
            elif hasattr(model,'feature_importances_'):
                values=list(model.feature_importances_)[:len(columns)]
            else:
                entry=(permutation or {}).get(target,{})
                gain_map=dict(zip(entry.get('feature_cols',[]),entry.get('importances_mean',[])))
                values=[gain_map.get(c,0.0) for c in columns]
            values=[max(0.0,float(v)) if math.isfinite(float(v)) else 0.0 for v in values]
        except (AttributeError,TypeError,ValueError):
            continue
        if len(values)==len(columns) and sum(values)>0:
            den=sum(values); target_weights.append([v/den for v in values])
    if not target_weights:
        return {'source':'equal_no_model_gains','weights':{c:1/len(columns) for c in columns}}
    return {'source':'observed_model_gain','weights':{
        c:sum(w[i] for w in target_weights)/len(target_weights) for i,c in enumerate(columns)}}

def observed_coverage(row, columns, gain):
    missing=[c for c in columns if type(row.get(c)) not in (float,int) or not math.isfinite(float(row[c]))]
    n=len(columns); weights=(gain or {}).get('weights') or {}
    usable = set(weights)==set(columns) and n and all(type(v) in (int,float) and math.isfinite(v) and v>=0 for v in weights.values()) and sum(weights.values())>0
    rate=sum(weights[c] for c in missing)/sum(weights.values()) if usable else (len(missing)/n if n else None)
    return {'covered':n-len(missing),'total':n,'coverage':(n-len(missing))/n if n else None,
            'missing_rate':rate,'unweighted_missing_rate':len(missing)/n if n else None,
            'weight_source':gain.get('source') if usable else 'equal_no_model_gains','filled_cols':missing}

def compose_attribution(columns, raw_values, ref, base, residual_contributions, baseline=None, baseline_only=False):
    """Add the linear physical baseline in original units; no artificial residual importance."""
    all_values=[float(v) for v in residual_contributions]
    if baseline_only:
        base=0.; all_values=[0.]*len(all_values)
    if len(all_values)<len(columns): raise ValueError('ATTRIBUTION_WIDTH')
    base=float(base)
    if baseline:
        base+=float(baseline['intercept'])
        for c,k in zip(baseline['features'],baseline['coef']):
            observed=(ref.get(c) or {}).get('mean')
            if observed is None: raise ValueError('ATTRIBUTION_REFERENCE_MISSING')
            i=columns.index(c)
            base+=float(k)*observed
            all_values[i]+=float(k)*(float(raw_values[i])-observed)
    visible=sorted(zip(columns,all_values[:len(columns)]),key=lambda kv:-abs(kv[1]))[:5]
    return {'base_value':base,'shap_value':sum(all_values),'abs_shap_total':sum(abs(v) for v in all_values),
            'top_features':[{'feature':c,'contribution':v} for c,v in visible],
            'omitted_contribution':sum(all_values)-sum(v for _,v in visible)}
