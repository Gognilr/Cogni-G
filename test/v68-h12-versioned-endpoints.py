"""V6.8 H12：侧车其余推断端点按 training_run_id 加载（Python 侧单测，进程内起真实 HTTP 处理器）。

覆盖（每条都有变异反例，见 docs/V6.8/取证/运行产物/H12-20261009/）：
  ① 训练候选之后，/drift_status、/reverse_infer、/reverse_infer_submit|status|cancel、/suggest_sampling、
     /model_card_evidence 按上岗版本的结果与候选之前逐值一致（回应带 served_training_run_id = 上岗版本）
  ② 指定候选版本得到候选结果：除主动采样外与「最近一次训练」（此刻就是候选）逐值一致，且不同于上岗版本的结果
  ③ /discover_correlations 拟合工艺数据池（不含权重）：带版本只做同一套加载与信任校验并回报服务版本，拟合数据不变
  ④ 版本不存在 / 版本号非法 / 加载并缓存之后才被篡改 → HTTP 409 ML_VERSION_UNAVAILABLE + 原因码，每个端点都不回退
  ⑤ 旧调用（不带 / null）：主动采样明确拒绝；其余端点取最近一次训练且不触发版本加载
  ⑥ 反算任务状态按版本隔离：对上岗版本提交的任务，不带版本轮询看不到
"""
import json
import os
import shutil
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'ml'))
TEMP_MODEL_DIR = tempfile.mkdtemp(prefix='cogni-v68-h12-')
os.environ['ML_MODEL_DIR'] = TEMP_MODEL_DIR
os.environ['ML_AUTH_TOKEN'] = ''

PC = 'h12_endpoints'
CTX = {'raw_material': {'x1': 4.2, 'x2': 6.1}}
BOUNDS = {'x1': [1.0, 6.0], 'x2': [3.0, 8.0]}


def _sampling_fixture():
    # 与 JS 同一编译输入，工艺为 h12_endpoints。摘要取实际编译器的输出，不是授权凭证。
    # 使用探索策略，不默认 EI 方向；单任务的当前实测与 CTX 保持一致。
    return {
        'process_code': PC, 'task_id': 1201, 'acquisition': 'explore', 'top_k': 5, 'target': 'y',
        'uncertainty': {}, 'bounds': BOUNDS, 'limits': BOUNDS, 'max_step_change': {},
        'mechanism_constraints': [], 'current_values': CTX['raw_material'], 'mv_whitelist': ['x1', 'x2'],
        'constraint_set_sha256': 'a42d3af15c41d102d09835abacd46fb6d0683b7ff9139e812b06fef85a502974',
        'constraint_status': 'READY', 'constraint_failures': [],
    }


def _pool(n, a, b, offset=0.0, shift=0.0):
    rows = []
    for i in range(n):
        x1 = 1.0 + shift + (i % 17) * 0.37
        x2 = 3.0 + shift + (i % 11) * 0.51
        rows.append({'_sid': i + 1, 'x1': x1, 'x2': x2, 'y': a * x1 + b * x2 + offset + (i % 5) * 0.01})
    return rows


def main():
    import server

    httpd = server.MLThreadingHTTPServer(('127.0.0.1', 0), server.MLHandler)
    httpd.daemon_threads = True
    port = httpd.server_address[1]
    threading.Thread(target=httpd.serve_forever, daemon=True).start()

    def post(path, payload):
        req = urllib.request.Request(f'http://127.0.0.1:{port}{path}', data=json.dumps(payload).encode('utf-8'),
                                     headers={'Content-Type': 'application/json'})
        try:
            with urllib.request.urlopen(req, timeout=120) as resp:
                return resp.status, json.loads(resp.read())
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read() or b'{}')

    engine = server._engine_for(PC)
    assert engine.set_schema(['x1', 'x2'], ['y'], model_type='xgboost', hyperparam_search=False)['ok']

    def train(run_id, n, a, b, offset=0.0, shift=0.0):
        engine._data_pool = _pool(n, a, b, offset, shift)
        engine._train_worker('json_samples', None, run_id)
        assert engine._status == engine.STATUS_DONE, engine._message

    def calls(run):
        """每个读端点一份请求体；run=False 表示不带版本键，None 表示 training_run_id: null。"""
        extra = {} if run is False else {'training_run_id': run}
        base = {'process_code': PC, **extra}
        return {
            '/drift_status': {**base, 'context': CTX},
            '/reverse_infer': {**base, 'target_values': {'y': 10.0}, 'feature_bounds': BOUNDS},
            '/suggest_sampling': {**_sampling_fixture(), **extra},
            '/model_card_evidence': base,
        }

    def run_all(run):
        out = {}
        for path, body in calls(run).items():
            status, resp = post(path, body)
            assert status == 200, (path, run, status, resp)
            out[path] = resp
        return out

    def strip(resp):
        return {k: v for k, v in resp.items() if k != 'served_training_run_id'}

    # ── 训练 V1（上岗）→ 记录基线 ───────────────────────────────────────────
    train('run-v1', 120, 2.0, 1.0)
    base_v1 = run_all('run-v1')
    for path, resp in base_v1.items():
        assert resp.get('served_training_run_id') == 'run-v1', (path, resp.get('served_training_run_id'))
    assert base_v1['/reverse_infer'].get('ok') is True, base_v1['/reverse_infer']
    assert base_v1['/suggest_sampling'].get('ok') is True and base_v1['/suggest_sampling'].get('suggestions'), base_v1['/suggest_sampling']
    assert base_v1['/model_card_evidence'].get('available') is True, base_v1['/model_card_evidence']
    assert base_v1['/drift_status'].get('ok') is True
    # 将原裸形状保留为反例；版本本身有效，也不能越过单任务约束。
    st, bare = post('/suggest_sampling', {'process_code': PC, 'training_run_id': 'run-v1',
                                         'bounds': BOUNDS, 'limits': {'x1': [0, 20], 'x2': [0, 20]}, 'target': 'y'})
    assert st == 200 and bare.get('ok') is False and bare.get('code') == 'CONSTRAINT_IDENTITY_MISSING', bare
    assert not bare.get('suggestions'), bare
    st, discover_v1_pool = post('/discover_correlations', {'process_code': PC, 'target': 'y', 'inputs': ['x1', 'x2']})
    assert st == 200 and discover_v1_pool.get('ok') is True, discover_v1_pool
    # 反算任务：对 V1 提交，并按 V1 轮询到完成
    st, sub = post('/reverse_infer_submit', {'process_code': PC, 'training_run_id': 'run-v1', 'target_values': {'y': 10.0}, 'feature_bounds': BOUNDS})
    assert st == 200 and sub.get('ok') and sub.get('served_training_run_id') == 'run-v1', sub
    job_v1 = None
    for _ in range(600):
        st, job_v1 = post('/reverse_infer_status', {'process_code': PC, 'training_run_id': 'run-v1'})
        assert st == 200, job_v1
        if job_v1.get('status') in ('done', 'failed', 'cancelled'):
            break
        time.sleep(0.2)
    assert job_v1 and job_v1.get('status') == 'done', job_v1
    assert job_v1.get('served_training_run_id') == 'run-v1'

    # ── 训练候选 V2：特征分布与关系都不同；「最近一次训练」入口现在是 V2 ──────────────
    train('run-v2', 260, -3.0, 4.0, 50.0, shift=2.0)
    assert engine._loaded_training_run_id == 'run-v2'

    # ① 按上岗版本：与候选之前逐值一致
    after_v1 = run_all('run-v1')
    assert after_v1 == base_v1, '训练候选之后，按上岗版本的各端点结果必须与训练前逐值一致'

    # ② 按候选版本：除主动采样外，候选结果 == 最近一次训练入口；且不同于上岗版本
    cand = run_all('run-v2')
    legacy = run_all(False)            # 不带版本键
    legacy_null = run_all(None)        # training_run_id: null
    for path in cand:
        assert cand[path].get('served_training_run_id') == 'run-v2', path
        if path == '/suggest_sampling':
            assert cand[path].get('ok') is True and cand[path].get('suggestions'), cand[path]
            for refusal in (legacy[path], legacy_null[path]):
                assert refusal.get('ok') is False and refusal.get('code') == 'MODEL_VERSION_UNAVAILABLE', refusal
                assert '版本' in refusal.get('error', '')
                assert 'served_training_run_id' not in refusal and 'suggestions' not in refusal
            continue
        assert legacy[path].get('served_training_run_id') == 'run-v2', (path, '旧调用取最近一次训练')
        assert legacy_null[path].get('served_training_run_id') == 'run-v2', (path, 'null 等同没给')
        assert strip(cand[path]) == strip(legacy[path]) == strip(legacy_null[path]), (path, '候选版本结果 = 最近一次训练入口')
    for path in ('/drift_status', '/reverse_infer', '/suggest_sampling', '/model_card_evidence'):
        assert strip(cand[path]) != strip(base_v1[path]), (path, '候选结果必须不同于上岗版本，否则本门分辨不出读的是哪一版')

    # ③ 机理发现拟合工艺数据池：带版本只校验并回报版本，结果与不带版本逐值一致（池此刻已被 V2 替换）
    st, discover_now = post('/discover_correlations', {'process_code': PC, 'target': 'y', 'inputs': ['x1', 'x2']})
    st1, discover_v1 = post('/discover_correlations', {'process_code': PC, 'training_run_id': 'run-v1', 'target': 'y', 'inputs': ['x1', 'x2']})
    assert st == 200 and st1 == 200, (discover_now, discover_v1)
    assert discover_v1.get('served_training_run_id') == 'run-v1' and discover_now.get('served_training_run_id') == 'run-v2', \
        ('机理发现带版本必须回报并校验该版本', discover_v1.get('served_training_run_id'), discover_now.get('served_training_run_id'))
    assert strip(discover_v1) == strip(discover_now), '机理发现的拟合数据是工艺数据池，不随版本变化'
    assert strip(discover_now) != strip(discover_v1_pool), '前提：数据池已随 V2 替换，结果应与 V1 时不同'

    # ⑥ 反算任务按版本隔离
    st, idle = post('/reverse_infer_status', {'process_code': PC})
    assert st == 200 and idle.get('status') == 'idle', ('不带版本轮询看不到 V1 的任务', idle)
    st, job_again = post('/reverse_infer_status', {'process_code': PC, 'training_run_id': 'run-v1'})
    assert job_again.get('job_id') == job_v1.get('job_id') and job_again.get('status') == 'done', job_again
    st, cancel = post('/reverse_infer_cancel', {'process_code': PC, 'training_run_id': 'run-v1'})
    assert st == 200 and cancel.get('served_training_run_id') == 'run-v1', cancel

    # ⑤ 旧调用不触发版本加载：缓存里不会因旧调用多出条目
    server._version_cache.clear()
    run_all(False)
    assert not server._version_cache, '不带版本的旧调用不得走版本加载'

    # ④ 拒绝矩阵：不存在 / 非法 / 加载并缓存之后才篡改 —— 每个端点都 409，且不带任何结果、不回退
    all_paths = list(calls(False).keys()) + ['/discover_correlations', '/reverse_infer_submit', '/reverse_infer_status', '/reverse_infer_cancel']

    def body_for(path, run):
        if path in calls(run):
            return calls(run)[path]
        base = {'process_code': PC, 'training_run_id': run}
        if path == '/discover_correlations':
            return {**base, 'target': 'y', 'inputs': ['x1', 'x2']}
        if path == '/reverse_infer_submit':
            return {**base, 'target_values': {'y': 10.0}, 'feature_bounds': BOUNDS}
        return base

    def expect_409(path, run, reason):
        st, resp = post(path, body_for(path, run))
        assert st == 409, (path, run, '必须 409，不得回退到最近一次训练', st, resp)
        assert resp.get('code') == 'ML_VERSION_UNAVAILABLE' and resp.get('reason_code') == reason, (path, run, resp)
        assert 'served_training_run_id' not in resp and 'suggestions' not in resp and 'predictions' not in resp, (path, resp)

    for path in all_paths:
        expect_409(path, 'run-nope', 'VERSION_NOT_FOUND')
        expect_409(path, '../evil', 'VERSION_ID_INVALID')
        expect_409(path, 7, 'VERSION_ID_INVALID')

    # V1 已被加载并缓存（上面 run_all 之后），此时篡改工件 → 下一次任何端点都拒绝
    run_all('run-v1')
    target = Path(TEMP_MODEL_DIR) / PC / 'versions' / 'run-v1' / 'xgb_model_y.pkl'
    original = target.read_bytes()
    try:
        with open(target, 'ab') as handle:
            handle.write(b'\x00h12-late-tamper')
        for path in all_paths:
            expect_409(path, 'run-v1', 'VERSION_INTEGRITY_FAILED')
        # 候选版本不受影响（各版本目录独立信任根），旧调用也不受影响
        assert run_all('run-v2')
        assert run_all(False)
    finally:
        target.write_bytes(original)

    httpd.shutdown()
    print('v68-h12-versioned-endpoints.py: 各端点按版本一致/候选版本/机理发现校验/拒绝矩阵/旧调用/反算任务隔离 全部通过')


if __name__ == '__main__':
    try:
        main()
    finally:
        shutil.rmtree(TEMP_MODEL_DIR, ignore_errors=True)
