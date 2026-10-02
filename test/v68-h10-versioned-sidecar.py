"""V6.8 H10：侧车按 training_run_id 保留不可覆盖的版本目录，并按版本加载预测（Python 侧单测）。

覆盖（每条都有变异反例，见 docs/V6.8/取证/运行产物/H10-20261002/）：
  ① 训练产物落在 versions/<run_id>/，自带信任清单；版本条目 artifacts 指向版本目录内的绝对路径
  ② 工艺目录的清单不含 versions/ 子树（版本目录各自独立信任根）；「最近一次训练」兼容入口仍在
  ③ 再训练一个候选后，按旧版本预测的结果与训练候选前逐值一致（含「样本支持度」不随数据池增长而变）
  ④ 按候选版本预测得到候选结果（与旧版本不同）
  ⑤ 不存在 / 非法版本号 / 工件被篡改 / 工件缺失 / meta 身份对不上 → ModelVersionUnavailable，绝不回退
  ⑥ 同一 training_run_id 重复训练 → 训练失败，旧版本目录与「最近一次训练」入口都不被改动
  ⑦ 不带 training_run_id 的旧调用方：不建版本目录，行为不变
  ⑧ prune_versions：保留最近 N + 点名保护 + 当前最近一次训练，其余删除；返回审计所需名单
  ⑨ server 版本引擎缓存：LRU 有上限、命中复用、加载之后被篡改 → 下一次即拒绝（不靠缓存放行）
"""
import json
import os
import shutil
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ML_ROOT = ROOT / 'ml'
sys.path.insert(0, str(ML_ROOT))
TEMP_MODEL_DIR = tempfile.mkdtemp(prefix='cogni-v68-h10-')
os.environ['ML_MODEL_DIR'] = TEMP_MODEL_DIR


def _pool(n, slope_a, slope_b, offset=0.0):
    rows = []
    for i in range(n):
        x1 = 1.0 + (i % 17) * 0.37
        x2 = 3.0 + (i % 11) * 0.51
        rows.append({'_sid': i + 1, 'x1': x1, 'x2': x2, 'y': slope_a * x1 + slope_b * x2 + offset + (i % 5) * 0.01})
    return rows


CTX = {'raw_material': {'x1': 4.2, 'x2': 6.1}}


def _train(engine, run_id, n, a, b, offset=0.0):
    engine._data_pool = _pool(n, a, b, offset)
    engine._train_worker('json_samples', None, run_id)
    return engine._status == engine.STATUS_DONE


def _predict_json(prediction_engine):
    out = prediction_engine.predict(CTX)
    assert not out.get('blocked'), out
    return json.dumps(out, sort_keys=True, ensure_ascii=False)


def _expect_unavailable(callable_, code, label):
    from engines.training import ModelVersionUnavailable
    try:
        callable_()
    except ModelVersionUnavailable as exc:
        assert exc.code == code, f'{label}: 期望 {code}，实际 {exc.code}（{exc}）'
        return
    raise AssertionError(f'{label}: 必须抛 ModelVersionUnavailable({code})，却成功了——静默回退或放行')


def main():
    from engines.training import TrainingEngine, ModelVersionUnavailable
    from engines.predict import PredictionEngine
    from engines.safe_artifact_loader import verify_ml_artifacts, TRUST_MANIFEST_NAME

    engine = TrainingEngine('h10_versioned')
    assert engine.set_schema(['x1', 'x2'], ['y'], model_type='random_forest', hyperparam_search=False)['ok']
    pe = PredictionEngine(engine)
    process_dir = Path(TEMP_MODEL_DIR) / 'h10_versioned'

    # ── ① 训练 A（样本 60 ≥ 50：「样本支持度」在 50 处分档，A 与 B 才分得出来）─────────────────────────────────────────────
    assert _train(engine, 'run-aaa', 60, 2.0, 1.0), engine._message
    version_a = process_dir / 'versions' / 'run-aaa'
    assert version_a.is_dir(), '训练产物必须落在 versions/run-aaa/'
    assert (version_a / TRUST_MANIFEST_NAME).is_file(), '版本目录必须自带信任清单'
    names = sorted(p.name for p in version_a.iterdir())
    assert 'model_meta.json' in names and 'feature_scaler.pkl' in names and 'xgb_model_y.pkl' in names, names
    verify_ml_artifacts(str(version_a))
    entry = engine.get_versions()[-1]
    assert entry['training_run_id'] == 'run-aaa'
    for key in ('model_meta', 'scaler'):
        assert os.path.abspath(entry['artifacts'][key]).startswith(str(version_a)), f'artifacts.{key} 必须指向版本目录内: {entry["artifacts"]}'
    assert all(os.path.isabs(p) and p.startswith(str(version_a)) for p in entry['artifacts']['models']), entry['artifacts']
    assert os.path.abspath(entry['artifact_paths']['scaler']).startswith(str(version_a))
    assert entry['version_dir'] == str(version_a)

    # ② 工艺目录清单不含 versions/ 子树；兼容入口（最近一次训练）仍在
    root_manifest = json.loads((process_dir / TRUST_MANIFEST_NAME).read_text(encoding='utf-8'))
    rel_paths = [f['rel_path'] for f in root_manifest['files']]
    assert not any(p.startswith('versions/') for p in rel_paths), rel_paths
    assert 'model_meta.json' in rel_paths and 'feature_scaler.pkl' in rel_paths and 'xgb_model_y.pkl' in rel_paths
    verify_ml_artifacts(str(process_dir))
    on_disk = [str(p.relative_to(version_a)).replace('\\', '/') for p in version_a.rglob('*') if p.is_file() and p.name != TRUST_MANIFEST_NAME]
    manifest_a = json.loads((version_a / TRUST_MANIFEST_NAME).read_text(encoding='utf-8'))
    assert sorted(f['rel_path'] for f in manifest_a['files']) == sorted(on_disk), '版本清单条目数必须等于版本目录文件数'

    # ── ③ 记录 A 的预测（版本引擎），再训练候选 B（样本 250 ≥ 200，关系完全不同）──
    engine_a_before = TrainingEngine.load_version('h10_versioned', 'run-aaa')
    assert engine_a_before.support_sample_count() == 60
    pred_a_before = _predict_json(PredictionEngine(engine_a_before))
    legacy_a = _predict_json(pe)
    # A 此刻就是「最近一次训练」：按版本预测与旧入口逐值一致（版本引擎复现训练当时的数据池规模，而不是它自己的空池）
    assert pred_a_before == legacy_a, '按版本预测与当时「最近一次训练」入口必须逐值一致'
    assert _train(engine, 'run-bbb', 250, -3.0, 4.0, 50.0), engine._message
    assert (process_dir / 'versions' / 'run-bbb').is_dir()
    engine_a_after = TrainingEngine.load_version('h10_versioned', 'run-aaa')
    pred_a_after = _predict_json(PredictionEngine(engine_a_after))
    assert pred_a_before == pred_a_after, '训练候选之后，按上岗版本预测必须与训练前逐值一致'
    # 「样本支持度」（无 OOD 分数时按样本规模分档：≥200 → 0.8、≥50 → 0.6）：版本引擎取训练当时的 60 条，
    # 不受之后入池的样本影响；而「最近一次训练」入口用的是当前数据池（此刻 250 条）
    support_a = PredictionEngine(engine_a_after)._compute_feedback_accumulation_score('in_dist', None)
    assert support_a == 0.6, ('版本引擎的样本支持度必须取训练当时的数据池规模（60 条 → 0.6）', support_a)
    assert pe._compute_feedback_accumulation_score('in_dist', None) == 0.8, '前提：最近一次训练入口用当前数据池（250 条 → 0.8）'
    # 没带版本的旧入口现在是「最近一次训练」= B，结果不同于 A（这正是需要按版本加载的原因）
    legacy_b = _predict_json(pe)
    assert legacy_b != legacy_a, '前提：最近一次训练已是候选 B，旧入口结果应已变化'

    # ── ④ 按候选版本预测得到候选结果（与 A 不同，且与旧入口——此刻就是 B——一致）──
    engine_b = TrainingEngine.load_version('h10_versioned', 'run-bbb')
    pred_b = _predict_json(PredictionEngine(engine_b))
    assert pred_b != pred_a_after
    # 取值差异直接读引擎层的预测值
    pj_a = engine_a_after.predict_with_model(CTX)['predictions']['y']['value']
    pj_b = engine_b.predict_with_model(CTX)['predictions']['y']['value']
    assert abs(pj_a - pj_b) > 1.0, (pj_a, pj_b)
    assert engine_b.support_sample_count() == 250
    assert engine_b._loaded_training_run_id == 'run-bbb'
    # 旧入口（最近一次训练）与按候选版本预测逐值一致
    assert pe._training.predict_with_model(CTX)['predictions'] == engine_b.predict_with_model(CTX)['predictions']
    assert json.loads(legacy_b) == json.loads(pred_b), '候选版本 B 的整份预测与旧入口（此刻就是 B）逐值一致'

    # ── ⑤ 拒绝矩阵 ────────────────────────────────────────────────────────
    _expect_unavailable(lambda: TrainingEngine.load_version('h10_versioned', 'run-nope'), 'VERSION_NOT_FOUND', '不存在的版本')
    for bad in ('../run-aaa', 'run-aaa/..', 'a b', '', 'run-aaa.', '.hidden', 'x' * 200, 'run:aaa', 123):
        _expect_unavailable(lambda b=bad: TrainingEngine.load_version('h10_versioned', b), 'VERSION_ID_INVALID', f'非法版本号 {bad!r}')

    # 篡改一个 pkl（追加字节）→ 哈希不匹配
    tamper_dir = process_dir / 'versions' / 'run-tamper'
    shutil.copytree(version_a, tamper_dir)
    with open(tamper_dir / 'xgb_model_y.pkl', 'ab') as handle:
        handle.write(b'\x00tampered')
    _expect_unavailable(lambda: TrainingEngine.load_version('h10_versioned', 'run-tamper'), 'VERSION_INTEGRITY_FAILED', '篡改 pkl')
    # 篡改 meta（JSON 也在清单里）
    meta_dir = process_dir / 'versions' / 'run-meta'
    shutil.copytree(version_a, meta_dir)
    meta = json.loads((meta_dir / 'model_meta.json').read_text(encoding='utf-8'))
    meta['feature_cols'] = ['x2', 'x1']
    (meta_dir / 'model_meta.json').write_text(json.dumps(meta), encoding='utf-8')
    _expect_unavailable(lambda: TrainingEngine.load_version('h10_versioned', 'run-meta'), 'VERSION_INTEGRITY_FAILED', '篡改 meta')
    # 缺清单
    nomf_dir = process_dir / 'versions' / 'run-nomanifest'
    shutil.copytree(version_a, nomf_dir)
    (nomf_dir / TRUST_MANIFEST_NAME).unlink()
    _expect_unavailable(lambda: TrainingEngine.load_version('h10_versioned', 'run-nomanifest'), 'VERSION_INTEGRITY_FAILED', '缺清单')
    # 清单登记的模型文件被删
    miss_dir = process_dir / 'versions' / 'run-missing'
    shutil.copytree(version_a, miss_dir)
    (miss_dir / 'xgb_model_y.pkl').unlink()
    _expect_unavailable(lambda: TrainingEngine.load_version('h10_versioned', 'run-missing'), 'VERSION_INTEGRITY_FAILED', '清单内文件被删')
    # 目录名与工件记录的身份对不上（把 A 的整套工件连同合法清单复制成另一个名字）
    swap_dir = process_dir / 'versions' / 'run-swapped'
    shutil.copytree(version_a, swap_dir)
    _expect_unavailable(lambda: TrainingEngine.load_version('h10_versioned', 'run-swapped'), 'VERSION_RUN_ID_MISMATCH', '版本目录身份对不上')
    # 缺 scaler（清单也同步去掉，模拟「工件不全」而非「被篡改」）
    inc_dir = process_dir / 'versions' / 'run-incomplete'
    shutil.copytree(version_a, inc_dir)
    (inc_dir / 'feature_scaler.pkl').unlink()
    _expect_unavailable(lambda: TrainingEngine.load_version('h10_versioned', 'run-incomplete'), 'VERSION_ARTIFACTS_INCOMPLETE', '缺 scaler')
    # 版本目录是符号链接 / reparse point 的情形不在此测（Windows 创建需要特权）；加载器对其 fail-closed 由 v63-s2 门覆盖
    for name in ('run-tamper', 'run-meta', 'run-nomanifest', 'run-missing', 'run-swapped', 'run-incomplete'):
        shutil.rmtree(process_dir / 'versions' / name)

    # ── ⑥ 同一 training_run_id 重复训练 → 失败且什么都不动 ────────────────────
    root_meta_before = (process_dir / 'model_meta.json').read_bytes()
    a_hashes = {p.name: p.read_bytes() for p in version_a.iterdir() if p.is_file()}
    assert not _train(engine, 'run-aaa', 60, 9.0, 9.0, 99.0), '重复 run_id 必须训练失败'
    assert '拒绝覆盖' in engine._message, engine._message
    assert (process_dir / 'model_meta.json').read_bytes() == root_meta_before, '重复训练不得改写「最近一次训练」入口'
    assert {p.name: p.read_bytes() for p in version_a.iterdir() if p.is_file()} == a_hashes, '已发布版本目录必须逐字节不变'

    # ── ⑦ 旧调用方（不带 training_run_id）：不建版本目录，行为不变 ──────────────
    before_dirs = sorted(p.name for p in (process_dir / 'versions').iterdir())
    assert _train(engine, None, 50, 1.0, 1.0)
    assert sorted(p.name for p in (process_dir / 'versions').iterdir()) == before_dirs, '无 training_run_id 不建版本目录'
    assert engine.get_versions()[-1]['version_dir'] is None
    assert os.path.abspath(engine.get_versions()[-1]['artifacts']['model_meta']) == str(process_dir / 'model_meta.json')
    assert engine.predict_with_model(CTX) is not None
    # 非法 training_run_id（含路径分隔符）：训练成功、不建版本目录（兼容旧调用方），也绝不穿越
    assert _train(engine, '../evil', 50, 1.0, 2.0)
    assert not (process_dir / 'evil').exists() and not (Path(TEMP_MODEL_DIR) / 'evil').exists()
    assert sorted(p.name for p in (process_dir / 'versions').iterdir()) == before_dirs

    # ── ⑧ prune ──────────────────────────────────────────────────────────
    for i in range(1, 6):   # 再造 5 个版本：run-p1..run-p5
        assert _train(engine, f'run-p{i}', 40 + i, 1.0 + i, 1.0)
    all_ids = [e['training_run_id'] for e in engine.list_version_dirs()]
    assert all_ids[:2] == ['run-aaa', 'run-bbb'] and all_ids[-1] == 'run-p5', all_ids
    result = engine.prune_versions(2, ['run-aaa'])
    assert 'run-aaa' in result['kept'], '点名保护的版本不得删除'
    assert 'run-p5' in result['kept'] and 'run-p4' in result['kept'], '最近 N 个不得删除'
    assert 'run-bbb' in result['removed'] and 'run-p1' in result['removed'] and 'run-p3' in result['removed'], result
    assert set(result['removed']) == {'run-bbb', 'run-p1', 'run-p2', 'run-p3'}, result
    remaining = sorted(p.name for p in (process_dir / 'versions').iterdir())
    assert remaining == ['run-aaa', 'run-p4', 'run-p5'], remaining
    # 保护 + 最近一次训练：keep_recent=0 时，当前最近一次训练（run-p5）仍不删
    result0 = engine.prune_versions(0, [])
    assert sorted(p.name for p in (process_dir / 'versions').iterdir()) == ['run-p5'], ('最近一次训练的版本不得被清理', result0)
    # 非法保护名 / 路径穿越名不会被当成目录名使用
    assert engine.prune_versions(5, ['../x', '..'])['removed'] == []
    # 已删版本：加载 → VERSION_NOT_FOUND（不回退）
    _expect_unavailable(lambda: TrainingEngine.load_version('h10_versioned', 'run-aaa'), 'VERSION_NOT_FOUND', '被清理的版本')

    # ── ⑨ server 层：缓存 LRU / 命中复用 / 加载后篡改即拒 ────────────────────
    import server
    pc = 'h10_versioned'
    # 先造三个可用版本（run-p5 已存在）
    for i in range(1, 4):
        assert _train(engine, f'run-c{i}', 45 + i, 2.0 * i, 1.0)
    server._version_cache.clear()
    first = server._versioned_bundle(pc, 'run-c1')
    assert server._versioned_bundle(pc, 'run-c1') is first, '命中缓存必须复用同一个版本引擎'
    old_max = server.ML_VERSION_CACHE_MAX
    server.ML_VERSION_CACHE_MAX = 2
    try:
        server._versioned_bundle(pc, 'run-c2')
        server._versioned_bundle(pc, 'run-c1')       # c1 变为最近使用
        server._versioned_bundle(pc, 'run-c3')       # 超限 → 淘汰最久未用的 c2
        keys = [k[1] for k in server._version_cache.keys()]
        assert keys == ['run-c1', 'run-c3'], f'LRU 淘汰顺序不对: {keys}'
        assert len(server._version_cache) <= 2
    finally:
        server.ML_VERSION_CACHE_MAX = old_max
    # 加载之后被篡改：下一次预测（缓存命中路径）就要拒绝
    target = process_dir / 'versions' / 'run-c1' / 'xgb_model_y.pkl'
    with open(target, 'ab') as handle:
        handle.write(b'\x00late-tamper')
    _expect_unavailable(lambda: server._versioned_bundle(pc, 'run-c1'), 'VERSION_INTEGRITY_FAILED', '缓存命中后才被篡改')
    assert (pc, 'run-c1') not in server._version_cache, '被拒的版本不得留在缓存里'
    # 版本被清理后缓存同步作废
    server._versioned_bundle(pc, 'run-c3')
    assert server._version_cache_evict(pc, ['run-c3']) == 1
    # clear_data 同时清掉版本目录
    assert engine.clear_data()['ok']
    assert not (process_dir / 'versions').exists()

    print('v68-h10-versioned-sidecar.py: 版本目录/清单/按版本预测一致/拒绝矩阵/重复训练/旧调用方/prune/缓存 全部通过')


if __name__ == '__main__':
    try:
        main()
    finally:
        shutil.rmtree(TEMP_MODEL_DIR, ignore_errors=True)
