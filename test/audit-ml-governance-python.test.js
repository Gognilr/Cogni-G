'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
// 同一 Python 解释器复用已具名数值反例，不加载现场模型、权重或语料。
// 每项单独回执，进口异常、缺少解释器或被优化掉的 assert 一律失败。
const python = String.raw`
import os, sys, pathlib, json, traceback, tempfile, importlib
assert __debug__
sys.path[:0] = [str(pathlib.Path('ml').resolve()),str(pathlib.Path('ml/tests').resolve())]
receipts = {}
def check(key, fn):
    try:
        value = fn()
        receipts[key] = {"ok": True, "result": value}
    except Exception:
        receipts[key] = {"ok": False, "error": traceback.format_exc()}
def run(suite, case, *args):
    return getattr(importlib.import_module('test_v70_w42_' + suite), 'test_' + case)(*args)
def quality():
    from engines.uncertainty import evaluate_uncertainty
    def verify(grade):
        return evaluate_uncertainty(predictions={'y':{'value':10.,'conf_lo':9.9,'conf_hi':10.1,
            'target_scale':1.,'interval_calibration':{'status':'available'}}},
            ood_status='in_dist',applicability_domain={'level':'IN_DOMAIN'},
            context={'data_quality':{'grade':grade}})
    bad = verify('D')
    assert bad['decision']=='ABSTAIN' and 'DATA_QUALITY_D' in bad['reason_codes'], bad
    assert verify('A')['decision']=='PREDICT'
def center():
    from engines.predict import PredictionEngine
    from types import SimpleNamespace
    te = SimpleNamespace(_feature_cols=['temp'],_training_ref_stats={'temp':{'mean':500.,'std':10.}},
        _target_cols=['y'],_target_ref_stats={'y':{'mean':2.08,'std':.02}})
    model = PredictionEngine(te)
    assert model._compute_standardized_novelty({'feature_row':{'temp':500.}})['overall_novelty']=='low'
    assert model._compute_physics_align_score([{'field_code':'y','predicted_value':2.08}])==1.
    run('numerical_evidence','target_scale_must_be_a_positive_number_without_disguising_data_quality')
def high_dim():
    from engines.ood import _mspc_fit, _mspc_score
    import numpy as np
    from scipy import stats
    X=np.random.default_rng(42).normal(size=(12,25))
    X=(X-X.mean(0))/X.std(0)
    model = _mspc_fit(np,X,sp_stats=stats)
    assert model and all(model[k]>0 for k in ['t2_limit_95','spe_limit_95','t2_limit_99','spe_limit_99'])
    t2,spe,*_= _mspc_score(np,model,X.mean(0))
    assert t2 < model['t2_limit_95'] and spe < model['spe_limit_95']
    assert _mspc_fit(np,X,sp_stats=None) is None
    return model
def rag():
    sys.modules['sentence_transformers']=None
    from engines.rag import RagEngine
    with tempfile.TemporaryDirectory() as tmp:
        class Offline(RagEngine):
            INDEX_DIR = tmp
        engine=Offline()
        for i,text in enumerate(['温度偏高','压力变化','流量读数']):
            result=engine.embed(str(i),text)
            assert result['ok'] and result['backend']=='tfidf',result
        again=Offline()
        assert again.status()['rule_count']==3,again.status()
        for i,text in enumerate(['温度偏高','压力变化','流量读数']):
            hits=again.retrieve(text,top_k=1)
            assert hits and hits[0]['vector_id']==str(i),hits
# 以 test_v70_w42_fold_pipeline 的确定性样本为准；运行环境不要求 pytest。
def schema():
    from engines.training_contract import run_config
    run('schema_contract','shared_task_feature_row_has_no_fallback_or_synthetic_flags')
    saved={'validation_mode':'group_batch','validation_folds':4,'validation_group_field':'batch','feature_cols':['x']}
    requested=run_config(saved,{'mode':'time_rolling','time_field':'time','folds':4})
    assert requested['validation_group_field'] is None and saved['validation_group_field']=='batch'
    assert requested['feature_cols']==['x'] and requested['validation_mode']=='time_rolling'
def drift():
    import numpy as np
    from engines.fold_pipeline import prepare,encode_centers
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
def shap():
    import numpy as np
    from engines.training_contract import compose_attribution
    fc=['x','z','q','w','s','r']; raw=[8,0,0,0,0,0]
    values=compose_attribution(fc,raw,{'x':{'mean':5}},2.,[.5,.4,.3,.2,.1,.05,10.],{'intercept':3.,'coef':[2.],'features':['x']})
    assert np.isclose(values['base_value']+values['shap_value'],2+11.55+3+16)
    assert len(values['top_features'])==5 and values['top_features'][0]['feature']=='x'
    assert np.isclose(sum(v['contribution'] for v in values['top_features'])+values['omitted_contribution'],values['shap_value'])
    pure=compose_attribution(fc,raw,{'x':{'mean':5}},2.,[.5]*7,{'intercept':3.,'coef':[2.],'features':['x']},True)
    assert pure['base_value']+pure['shap_value']==19.


check(14,schema)
check(15,drift)
check(16,shap)
check(18,lambda: run('numerical_evidence','observed_rows_gain_and_target_scale'))
check(19,quality)
check(20,lambda: run('numerical_evidence','unseen_homoscedastic_coverage_single_score_family'))
check(41,center)
check(42,high_dim)
check(43,rag)
print('W63='+json.dumps(receipts,ensure_ascii=True,allow_nan=False))
`;
let cache;
function pythonReceipt(id) {
  if (!cache) {
    const proc = spawnSync(process.env.COGNIG_PYTHON || 'python', ['-B','-X','utf8','-c',python], {
      cwd:path.join(__dirname,'..'), encoding:'utf8', timeout:30000, windowsHide:true,
      env:{...process.env,PYTHONOPTIMIZE:'0',PYTHONDONTWRITEBYTECODE:'1',HF_HUB_OFFLINE:'1',OPENBLAS_NUM_THREADS:'1',OMP_NUM_THREADS:'1'}
    });
    if (proc.error) throw proc.error;
    assert.equal(proc.status,0,proc.stderr);
    const lines = proc.stdout.split(/\r?\n/).filter(s=>s.startsWith('W63='));
    assert.equal(lines.length,1,proc.stderr);
    cache = JSON.parse(lines[0].slice(4));
  }
  assert.equal(cache[id]?.ok,true,cache[id]?.error || 'missing Python receipt '+id);
  return cache[id].result;
}
for (const [key,label] of Object.entries({
  14:'Q-054/060/074/075 特征行不采信旧预测标记、运行参数不改规范配置',
  15:'Q-055 漂移数据分折拟合不受留出段标签影响',
  16:'Q-058 基线加全部贡献含省略项还原预测',
  18:'Q-078 小量级宽区间和缺失权重',
  19:'Q-080 D 级数据拒答及 A 级正对照',
  20:'Q-081 同方差留出集校准和覆盖率',
  41:'Q-223 原量纲中心新颖度和 D4 对照',
  42:'Q-224 12×25 有限控制限及训练中心',
  43:'Q-226 三条中文规则 TF-IDF 离线重启检索'
})) test('P'+key+' '+label, () => {
  const result = pythonReceipt(key);
  if (key==='42') assert.equal(result.n_features,25);
});
// 每个入口在独立 node:test 子进程中执行，禁止读取真实应用目录。
const stub = (name,exports) => {
  const id = require.resolve('../dist/'+name);
  require.cache[id] = {id, filename:id, loaded:true, exports};
};
stub('main/logger',{makeLogger:()=>({info(){},debug(){},warn(){},error(){}})});
let currentDb;
stub('main/database',{getDatabase:()=>currentDb});
stub('main/sandbox-mode',{isSandboxActive:()=>false});

test('P35 Q-209 回测读取当次版本校准，拒绝跨运行回执和缺失校准', () => {
  const {registrableMetrics} = require('../dist/services/formal-training-run-service');
  const {assessProductionBacktest} = require('../dist/services/ml-production-backtest');
  const mode = 'time_rolling_batch';
  const quality = {r2:0,validation_mode:mode,validation_available:true,skill_score:.1,
    previous_value_baseline:{kind:'previous_observed_value',available:true,skill_score:.2}};
  const version = {version_id:4,training_run_id:'a',process_code:'qa',validation_mode:mode,
    sample_count:40,target_count:1,metrics:{quality},
    artifacts:{snapshot_path:'fixture/s',model_meta:'fixture/m',scaler:'fixture/c',models:['fixture/a']},
    model_generation:{contract_version:2,generation_id:'a',process_code:'qa',schema_revision:1,schema_hash:'e'.repeat(64)},
    interval_calibration:{quality:{status:'available',calibrated:true,split_mode:mode,calibration_n:10,evaluation_n:10,empirical_coverage:.95}}};
  const shape = id=>registrableMetrics({targetMetrics:{quality},version,trainingRunId:id,sampleCount:40});
  const good = shape('a');
  assert.deepEqual(good.metrics.version.interval_calibration,version.interval_calibration);
  assert.equal(assessProductionBacktest(good.metrics,['quality'],.9).passed,true);
  assert.equal(shape('b').artifactPaths,null);
  version.interval_calibration = {};
  assert.equal(shape('a').artifactPaths,null);
});

// 真实 IPC 处理器，内存用户/任务、无网络侧车应答和启动器替身。绝不启动模型。
function handlers(t) {
  const db = currentDb = new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(`CREATE TABLE users(id,username,is_active,role,account_kind);
    INSERT INTO users VALUES(1,'fixture',1,'admin','human');
    CREATE TABLE field_dictionary(field_code,field_name,unit,safe_range_min,safe_range_max,monotonic_json);
    INSERT INTO field_dictionary VALUES('x','输入','u',0,10,NULL),('y','目标','u',0,100,NULL);`);
  const calls = new Map(), admin = {id:1,username:'fixture'};
  const electron = require.resolve('electron');
  require.cache[electron] = {id:electron,filename:electron,loaded:true,exports:{
    ipcMain:{handle:(topic,fn)=>calls.set(topic,fn)}
  }};
  const prediction = x => ({
    prediction_json:JSON.stringify({predictions:[{field_code:'y',predicted_value:12+x,q10:11+x,q90:13+x}]}),
    shap_json:JSON.stringify([{field_code:'y',top_features:[{feature:'x',contribution:-.5}]}])
  });
  const metrics = [{field_code:'x',actual_value:5}];
  stub('repositories/process-repository',{processRepository:{
    getTaskDetail:()=>({process_metric_values:metrics}), getMLPrediction:()=>prediction(5)
  }});
  stub('services/task-context-builder',{taskContextBuilder:{build:()=>({layer3_process_dynamic:[{stages:[{units:[{metrics}]}]}]})}});
  stub('services/ml-bridge-service',{mlBridgeService:{
    withManualLifecycle:fn=>fn(),getHealthStatus:async()=>({status:'ok',service_state:'ready'}),
    predictEphemeral:async({context_json:ctx})=>prediction(ctx.layer3_process_dynamic[0].stages[0].units[0].metrics[0].actual_value)
  }});
  const state = {running:false,restored:0,allowRestore:true};
  stub('main/bootstrap',{getMlStatus:()=>({running:state.running}),resetMlRestartCount(){},setMlUserStopped(){},
    stopMlService(){state.running=false;},startMlService(){state.running=true;},
    restoreMlOrchestrator(){state.restored++;return state.allowRestore;}});
  stub('main/ipc/ml-training',{registerMlTrainingHandlers(){}});
  stub('main/ipc-capabilities',{});
  stub('services/license-service',{});
  stub('services/archive-training-service',{});
  require('../dist/main/ipc/ml').registerMlHandlers({requireAdmin(){},currentUser:()=>admin,requireAuth(){},
    assertEntityAccess:(type,id,mode)=>assert.deepEqual([type,id,mode],['task',1,'execute'])});
  return {state,invoke:(topic,...args)=>calls.get('ml:'+topic)({},...args)};
}
test('ML IPC 合成回放',async t=>{
  const {state,invoke}=handlers(t);
  await t.test('P21 Q-140 启动就绪后恢复编排器，恢复失败不得报成功', async()=>{
    assert.equal((await invoke('restart')).ok,true);
    assert.equal(state.restored,1);
    state.allowRestore=false;
    state.running=false;
    assert.equal((await invoke('restart')).code,'ML_ORCHESTRATOR_RESTORE_FAILED');
  });
  await t.test('P40 Q-222 侧车数组单点预测按目标码显示', async()=>{
    const reply = await invoke('whatIfPoint',1,{x:6});
    assert.equal(reply.ok,true);
    assert.deepEqual(Object.keys(reply.predictions),['y']);
    assert.equal(reply.predictions.y.value,18);
  });
  await t.test('P40 Q-222 20 点扫描读取真实非零预测', async()=>{
    const reply = await invoke('whatIfSweep',1,'x');
    assert.equal(reply.ok,true);
    assert.equal(reply.results.length,20);
    for (const p of reply.results) assert.equal(p.predictions.y?.pred,12+p.value);
  });
  await t.test('P40 Q-222 增益读取二维 SHAP 贡献的方向', async()=>{
    const reply = await invoke('computeGainMatrix',1);
    assert.equal(reply.ok,true);
    assert.equal(reply.targets[0].fieldCode,'y');
    assert.equal(reply.params[0].shapSign,-1);
  });
});
