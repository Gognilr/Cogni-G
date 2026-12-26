"""
化工智能决策系统 - Python ML 服务
提供预测、相似任务检索、异常检测、模型训练功能
启动: python server.py
默认端口: 17765（由环境变量 ML_PORT 覆盖；见下方 ML_PORT，主进程 bootstrap.ts 注入 17765）
"""
import hmac
import json
import math
import os
import time
import threading
import traceback
from http.server import HTTPServer, ThreadingHTTPServer, BaseHTTPRequestHandler

# 问题#9/R57：Windows 中文控制台默认 stdout 编码为 GBK(cp936)，训练日志里若含 GBK 之外的
# 字符（如上标 ²/°C/特征名等）会触发 UnicodeEncodeError（"'gbk' codec can't encode
# character"），该异常会冒泡成"训练失败"——尽管训练其实已成功。唯一入口下沉到
# engines.common.ensure_utf8_stdio（R57：该函数在模块加载时即自动执行一次，覆盖
# server.py 以外直接 import engines.training/common 的路径，例如测试），这里显式再
# 调一次只为让 server.py 自己更早的输出也受保护，调用是幂等的。
from engines.common import ensure_utf8_stdio
ensure_utf8_stdio()

# 默认 17765：避开 Windows 动态/Hyper-V 保留端口段（6944–8380 等会令 bind 报 WinError 10013）。
# 主进程（bootstrap.ts）会通过 ML_PORT 环境变量注入同一端口，此默认值仅用于手动直跑。
ML_PORT = int(os.environ.get('ML_PORT', '17765'))

# P6-5 灰箱混合建模：物理基线（同目录模块，无重型依赖）
import baselines as _baselines

# G6：CoolProp 可选依赖（缺失时降级为主进程关联式）
try:
    import CoolProp.CoolProp as _CP
    COOLPROP_AVAILABLE = True
except ImportError:
    _CP = None
    COOLPROP_AVAILABLE = False

# 本地鉴权 token（由主进程启动时通过环境变量注入，空字符串表示开发模式不鉴权）
ML_AUTH_TOKEN = os.environ.get('ML_AUTH_TOKEN', '')

# 父进程（Electron 主进程）PID，由 bootstrap.ts 注入。用于父进程被强杀后自毁退出，
# 避免残留 Python 进程占用端口/显存（修复僵尸进程隐患）。
ML_PARENT_PID = int(os.environ.get('ML_PARENT_PID', '0') or '0')


def _is_pid_alive(pid: int) -> bool:
    """跨平台检测指定 PID 是否仍存活。"""
    if pid <= 0:
        return True  # 未提供父 PID（开发模式直接运行），视为存活，不自毁
    try:
        if os.name == 'nt':
            import ctypes
            PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
            STILL_ACTIVE = 259
            handle = ctypes.windll.kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
            if not handle:
                return False
            code = ctypes.c_ulong()
            ctypes.windll.kernel32.GetExitCodeProcess(handle, ctypes.byref(code))
            ctypes.windll.kernel32.CloseHandle(handle)
            return code.value == STILL_ACTIVE
        else:
            os.kill(pid, 0)  # 进程不存在则抛 OSError
            return True
    except Exception:
        return False


def _start_parent_watchdog():
    """父进程存活看门狗：每 10 秒检测一次 Electron 主进程，
    若其已退出（含被任务管理器强杀），则 ML 服务自毁退出。"""
    if ML_PARENT_PID <= 0:
        return  # 未注入父 PID，跳过（开发模式手动启动时不自毁）

    def _watch():
        while True:
            time.sleep(10)
            if not _is_pid_alive(ML_PARENT_PID):
                print(f'[ML Service] 父进程 {ML_PARENT_PID} 已退出，ML 服务自毁退出', flush=True)
                os._exit(0)

    threading.Thread(target=_watch, daemon=True).start()


# ── W2-2 拆分（2026-07-02）：引擎实现已移至 engines/ 包（逐字搬运），────────────
# 此处统一导入保持原引用名不变；ML_MODEL_DIR 语义与拆分前一致（ml/models）。
from engines.common import (ML_MODEL_DIR, _now_iso, _try_import_ml, _predict_model, _num_finite,
    _compute_derivative_features, _spearman_rho, _select_pls_components,
    _search_xgb_hyperparams, _extract_feature_row)
from engines.ood import _mspc_fit, _mspc_score
from engines.mass import _mass_distance, _similar_episodes_handler
from engines.similar_batches import find_similar_batches
from engines.gpbo import _lhs_unit, _expected_improvement, _suggest_sampling_handler
from engines.sindy import _build_feature_library, _discover_correlations_handler, _data_pool_columns_handler, _format_formula
from engines.training import TrainingEngine, ModelVersionUnavailable
from engines.predict import PredictionEngine
from engines.reverse import ReverseInferenceEngine, _ReverseCancelled
from engines.bbn import BayesianBeliefUpdater
from engines.dag import DagAnalysisEngine
from engines.rag import RagEngine
from engines.reconciliation import reconcile
from engines import exploratory as exploratory_engine
# ─────────────────────────────────────────────
# HTTP 处理器
# ─────────────────────────────────────────────

# ─────────────────────────────────────────────
# #18/#25 P2：工艺隔离引擎注册表
# ─────────────────────────────────────────────
# 每个工艺一束引擎（training + 绑定其上的 prediction/reverse），独立 models/<process_code>/。
# similarity/anomaly/rag 无训练状态（按请求数据计算），全局共用。
_DEFAULT_PROCESS = TrainingEngine.DEFAULT_PROCESS_CODE
_engine_bundles = {}                   # process_code -> {'training','prediction','reverse'}
_engine_registry_lock = threading.Lock()
_service_accepting_requests = False    # HTTP 监听建立后才允许启动后台预热

def _bundle_for(process_code: str = None):
    """按工艺返回（惰性创建并缓存）引擎束。process_code 缺省/空 → 默认工艺（needle_coke）。"""
    from engines.training_contract import valid_process
    pc = _DEFAULT_PROCESS if process_code is None else process_code
    if not valid_process(pc): raise ValueError('PROCESS_CODE_INVALID')
    with _engine_registry_lock:
        b = _engine_bundles.get(pc)
        if b is None:
            t = TrainingEngine(pc)
            b = {'training': t, 'prediction': PredictionEngine(t), 'reverse': ReverseInferenceEngine(t)}
            _engine_bundles[pc] = b
            # 默认引擎在模块导入期创建，此时尚未监听端口；其它工艺在服务运行期
            # 惰性创建后立即异步预热，避免其首次 train_status 再做重型 import。
            if _service_accepting_requests:
                t.prewarm_dependencies_async()
        return b

def _engine_for(process_code: str = None):
    return _bundle_for(process_code)['training']

def _predict_engine_for(process_code: str = None):
    return _bundle_for(process_code)['prediction']

def _reverse_engine_for(process_code: str = None):
    return _bundle_for(process_code)['reverse']

# 全局引擎实例（向后兼容：默认工艺束。P3 各端点改按请求 process_code 路由后，
# 仍保留这些别名供未迁移的代码路径使用，指向默认工艺。）
_default_bundle = _bundle_for(_DEFAULT_PROCESS)
_training_engine = _default_bundle['training']
_prediction_engine = _default_bundle['prediction']
_reverse_engine = _default_bundle['reverse']
_rag_engine = RagEngine()              # Phase 8 Stage 3 · 8.9

# ─────────────────────────────────────────────
# V6.8 H10：按 training_run_id 加载的「版本引擎」缓存（LRU，有上限）
# ─────────────────────────────────────────────
# /predict 带 training_run_id 时，从 <工艺目录>/versions/<run_id>/ 加载该版本的只读引擎（自带信任清单、
# 全量校验后才反序列化），缓存复用。版本不存在 / 工件不全 / 校验失败 / 身份对不上 → ModelVersionUnavailable
# → HTTP 409，**绝不回退到「最近一次训练」或别的版本**。缓存命中时先比目录指纹：加载之后目录被改动 → 作废重载
# （重载会重新校验，被篡改的版本因此在下一次预测就被拒，而不是靠缓存继续放行）。
ML_VERSION_CACHE_MAX = 6
_version_cache = {}                    # (process_code, run_id) -> {'engine','prediction','fingerprint'}（插入序 = LRU 序）
_version_cache_lock = threading.Lock()
_version_load_locks = {}               # (process_code, run_id) -> Lock（同一版本并发加载只做一次）


def _version_cache_evict(process_code: str = None, run_ids=None) -> int:
    """作废缓存：给定 run_ids 只清这些，否则清该工艺全部（process_code 为 None 则清全部）。返回清掉的条数。"""
    pc = (process_code or _DEFAULT_PROCESS) if process_code is not None else None
    wanted = set(run_ids) if run_ids is not None else None
    removed = 0
    with _version_cache_lock:
        for key in list(_version_cache.keys()):
            if pc is not None and key[0] != pc:
                continue
            if wanted is not None and key[1] not in wanted:
                continue
            del _version_cache[key]
            lock = _version_load_locks.get(key)
            if lock is not None and not lock.locked():
                _version_load_locks.pop(key, None)
            removed += 1
    return removed


def _versioned_bundle(process_code: str, run_id):
    """取（必要时加载）某工艺某版本的版本引擎束；失败一律抛 ModelVersionUnavailable。"""
    pc = process_code or _DEFAULT_PROCESS
    vid = TrainingEngine.normalize_version_id(run_id)
    if vid is None:
        raise ModelVersionUnavailable('VERSION_ID_INVALID', f'模型版本号不合法：{run_id!r}')
    key = (pc, vid)
    with _version_cache_lock:
        key_lock = _version_load_locks.setdefault(key, threading.Lock())
    with key_lock:
        # 指纹先于加载取：取完到加载校验之间目录若被改动，下一次命中就会发现并重载。
        try:
            fingerprint = TrainingEngine.fingerprint_dir(TrainingEngine.version_dir_path(pc, vid))
        except FileNotFoundError:  # pruning raced with the stat walk
            fingerprint = ()
        with _version_cache_lock:
            entry = _version_cache.get(key)
            if entry is not None and entry['fingerprint'] == fingerprint and fingerprint:
                _version_cache[key] = _version_cache.pop(key)
            else:
                _version_cache.pop(key, None)
                entry = None
        if entry is not None:
            # clear may revoke the catalog without deleting the already cached files.
            TrainingEngine.assert_version_committed(pc, vid)
            return entry
        engine = TrainingEngine.load_version(pc, vid)
        entry = {'engine': engine, 'prediction': PredictionEngine(engine), 'fingerprint': fingerprint}
        with _version_cache_lock:
            _version_cache[key] = entry
            while len(_version_cache) > ML_VERSION_CACHE_MAX:
                evicted_key = next(iter(_version_cache))
                _version_cache.pop(evicted_key)     # 淘汰最久未用
                evicted_lock = _version_load_locks.get(evicted_key)
                if evicted_lock is not None and not evicted_lock.locked():
                    _version_load_locks.pop(evicted_key, None)
        return entry


def _version_entry_or_none(process_code: str, payload):
    """V6.8 H12：其余推断端点的版本入口。请求体带 training_run_id（非 null）→ 与 /predict 同一套加载与信任校验
    （_versioned_bundle → TrainingEngine.load_version），失败抛 ModelVersionUnavailable → HTTP 409，绝不回退；
    缺省或 null → 返回 None，调用方沿用「最近一次训练」的现行为。"""
    requested = payload.get('training_run_id') if isinstance(payload, dict) else None
    if requested is None:
        return None
    return _versioned_bundle(process_code, requested)


def _verify_training_snapshot(engine, row, history):
    """Read the producer's phase-2 receipt, not just a potentially reused numeric filename."""
    import hashlib
    import re
    from engines.safe_artifact_loader import verify_ml_artifacts
    from engines.training_contract import finite_json

    def require(condition):
        if not condition:
            raise ModelVersionUnavailable('VERSION_RECEIPT_MISMATCH', '训练数据快照与版本回执不一致')

    # Phase 1 publishes artifacts.snapshot_path before the snapshot write. Only phase 2
    # publishes the two top-level fields. Require that phase to have reached disk, too.
    art = row['artifacts']
    paths = row.get('artifact_paths')
    require(row.get('snapshot_path') == art['snapshot_path'] and isinstance(paths, dict)
            and paths.get('model_meta') == art['model_meta'] and paths.get('scaler') == art['scaler']
            and isinstance(paths.get('models'), list) and sorted(paths['models']) == art['models'])
    try:
        root, inventory = verify_ml_artifacts(engine._model_dir)
    except RuntimeError as exc:
        raise ModelVersionUnavailable('VERSION_EVIDENCE_INVALID', '训练快照清单无效') from exc
    require(os.path.realpath(str(root)) == os.path.realpath(str(engine._generation_store.process_dir)))

    def verified_json(relative):
        entry = inventory[relative]
        data = entry['path'].read_bytes()
        require(hashlib.sha256(data).hexdigest() == entry['sha256'])
        return json.loads(data)

    def canonical(value):
        return json.dumps(value, sort_keys=True, allow_nan=False)

    require(canonical(verified_json('version_log.json')) == canonical(finite_json(history)))
    snapshot = verified_json(f"version_snapshots/{row['version_id']}.json")
    # The legacy snapshot has no run ID. Only accept the unique link through the
    # process manifest's run-specific log, including time AND the frozen data digest.
    require(isinstance(snapshot, dict) and isinstance(row.get('trained_at'), str) and row['trained_at'].strip()
            and isinstance(row.get('pool_sha256'), str) and re.fullmatch(r'[0-9a-f]{64}', row['pool_sha256'])
            and snapshot.get('process_code', engine._process_code) == engine._process_code
            and snapshot.get('training_run_id', row['training_run_id']) == row['training_run_id'])
    keys = ('version_id', 'trained_at', 'pool_sha256', 'sample_count', 'source')
    require(all(canonical(snapshot[k]) == canonical(row[k]) for k in keys))
    require(sum(1 for r in history if isinstance(r, dict)
                and all(r.get(k) == row[k] for k in keys)) == 1)


def _archived_training_receipt(engine, process_code, run_id):
    """Q209: one committed generation, not the mutable /train_status projection."""
    from engines.model_generation import GenerationUnavailable

    def require(value):
        if not value:
            raise ModelVersionUnavailable('VERSION_RECEIPT_MISMATCH', '训练版本与归档证据不一致')

    require(process_code == engine._process_code and engine.normalize_version_id(run_id) is not None)
    history = engine.get_versions()
    matches = [row for row in history if isinstance(row, dict) and row.get('training_run_id') == run_id]
    require(len(matches) == 1)
    row = matches[0]
    require(row.get('process_code', process_code) == process_code)
    require(all(type(row.get(k)) is int and row[k] > 0 for k in ('version_id', 'sample_count', 'target_count')))
    # A numeric snapshot slot may be reused when the rolling history reaches its cap.
    # Never attach the later run's snapshot to an older generation.
    require(next(r for r in reversed(history) if isinstance(r, dict)
                 and r.get('version_id') == row['version_id']) is row)
    try:
        # Same lock order as version pruning; the worker holds _lock for both log phases.
        with engine._lock, engine._artifact_lock, engine._generation_store.open_version(run_id) as generation:
            # open_version pins the committed manifest and validates identity, schema and inventory.
            # Read only the verified metadata while the lock is held; never deserialize a model.
            directory = generation.directory
            with (directory / 'model_meta.json').open(encoding='utf-8') as handle:
                meta = json.load(handle)
            identity = meta['model_generation']
            require(identity['generation_id'] == meta['training_run_id'] == run_id
                    and identity['process_code'] == process_code
                    and identity['schema_hash'] == generation.schema_hash
                    and identity['schema_revision'] == generation.schema_revision)
            targets = generation.targets
            require(type(meta['sample_count']) is int and row['sample_count'] == meta['sample_count']
                    and row['target_count'] == len(targets))
            metrics, intervals = meta['metrics'], meta['interval_calibration']
            require(isinstance(metrics, dict) and isinstance(intervals, dict)
                    and set(metrics) == set(intervals) == set(targets))
            mode = row['validation_mode']
            require(mode in ('random_kfold', 'group_batch', 'time_rolling', 'time_rolling_batch'))
            for key in targets:
                require(metrics[key]['validation_mode'] == intervals[key]['split_mode'] == mode
                        and 'r2' in metrics[key] and type(intervals[key]['calibrated']) is bool)
                interval = intervals[key]
                require(all(type(interval[k]) is int and interval[k] >= 0 for k in ('calibration_n', 'evaluation_n')))
                coverage = interval['empirical_coverage']
                if interval['calibrated']:
                    require(interval['status'] == 'available' and type(coverage) in (int, float) and 0 <= coverage <= 1)
                else:
                    require(interval['status'] == 'unavailable' and coverage is None)
            require(json.dumps(row['interval_calibration'], sort_keys=True, allow_nan=False)
                    == json.dumps(intervals, sort_keys=True, allow_nan=False))
            artifacts = row['artifacts']
            rp = os.path.realpath
            require(rp(artifacts['model_meta']) == rp(str(directory / 'model_meta.json'))
                    and rp(artifacts['scaler']) == rp(str(directory / 'feature_scaler.pkl'))
                    and [rp(p) for p in artifacts['models']] == [rp(str(directory / f'xgb_model_{k}.pkl')) for k in sorted(targets)]
                    and rp(artifacts['snapshot_path']) == rp(os.path.join(engine.VERSION_SNAPSHOTS_DIR,
                                                                    f"{row['version_id']}.json"))
                    and os.path.isfile(artifacts['snapshot_path']))
            _verify_training_snapshot(engine, row, history)
            return {'process_code': process_code, 'training_run_id': run_id,
                    'version_id': row['version_id'], 'sample_count': meta['sample_count'],
                    'target_count': len(targets), 'validation_mode': mode, 'model_generation': identity,
                    'metrics': metrics, 'interval_calibration': intervals, 'artifacts': artifacts}
    except GenerationUnavailable as exc:
        raise ModelVersionUnavailable(exc.code, str(exc)) from exc
    except (OSError, ValueError, TypeError, KeyError) as exc:
        raise ModelVersionUnavailable('VERSION_EVIDENCE_INVALID', '该训练代的归档证据缺失或无效') from exc


def _version_reverse_engine(entry):
    """版本引擎束上的反算引擎（惰性建，随缓存条目存活；反算任务状态因此按版本隔离，不会串到别的版本）。"""
    with _version_cache_lock:
        if entry.get('reverse') is None:
            entry['reverse'] = ReverseInferenceEngine(entry['engine'])
        return entry['reverse']


def _stamp_served_version(result, entry, training_engine):
    """回传实际服务的版本身份（与 /predict 同口径）：主进程据此核对「请求版本 = 服务版本」。"""
    if isinstance(result, dict):
        result.setdefault('served_training_run_id',
                          (entry['engine'] if entry is not None else training_engine)._loaded_training_run_id)
    return result


def _reverse_job_receipt(result, entry, payload):
    """空作业没有作业版本；仅确认这次查询实际绑定的引擎，不给其他回执补签。"""
    if (entry is not None and isinstance(result, dict) and result.get('ok') is True
            and result == {'ok': True, 'status': 'idle', 'served_training_run_id': None}):
        engine = entry['engine']
        loaded = engine._loaded_training_run_id
        scope = payload.get('process_code')
        if (isinstance(scope, str) and scope.strip() and scope == engine._process_code
                and isinstance(loaded, str) and loaded and loaded == payload.get('training_run_id')):
            return dict(result, served_training_run_id=loaded)
    return result


def _health_payload(training_engine: TrainingEngine) -> dict:
    """只读服务生命周期快照；不得触发依赖导入或模型加载。

    V6.5 R33：`status` 不再无条件是 'ok'。预热失败（service_state=='failed'）时
    模型未恢复、依赖句柄为空，业务路径已经承接不了；此时仍报 'ok' 会让健康探针、
    页面和排障的人都只能从"业务端点断连"里反推真相。

    'degraded' 仍报 'ok'：依赖缺失时的公式降级是设计内的可用形态，且主进程
    `ml-bridge-service.getHealthStatus()` 已经单独按 service_state 判定
    （ready/degraded 才算可用），这里不改变它对 degraded 的既有结论。
    """
    training_status = training_engine.get_status()
    return {
        'status': 'error' if training_status['service_state'] == 'failed' else 'ok',
        'version': 'v2.0.0',
        # 保持字面量形态：test/p0-c-ml-cold-start-contract.js 以源码正则断言这一行。
        'service_state': training_status['service_state'],
        'readiness_code': training_status['readiness_code'],
        'readiness_message': training_status['readiness_message'],
        'retryable': training_status['retryable'],
        'ml_available': training_status['ml_available'],
        'model_loaded': training_status['model_loaded'],
        'sample_count': training_status['sample_count'],
        # R33：结构化原因，供主进程/页面把故障说成人话而不是 ERR_EMPTY_RESPONSE。
        'artifact_integrity': training_status.get('artifact_integrity'),
        'artifact_recovery': training_status.get('artifact_recovery'),
    }


def _parse_historian_xlsx(file_path: str, max_rows: int = 0) -> dict:
    """P0-B1：解析 DCS 历史导出 xlsx 首个 sheet 为行数组。

    - datetime/date 单元格转 ISO 字符串（无时区，本地墙钟时间，主进程统一规范化）
    - 其余单元格原样返回（数值/字符串/None）
    - 业务逻辑（布局识别/位号映射）全部在主进程做，此处只做纯文件读取
    """
    if not file_path or not os.path.exists(file_path):
        return {'ok': False, 'error': f'文件不存在: {file_path}'}
    try:
        import openpyxl
        from datetime import datetime, date
    except ImportError as e:
        return {'ok': False, 'error': f'openpyxl 未安装: {e}'}
    try:
        wb = openpyxl.load_workbook(file_path, read_only=True, data_only=True)
        ws = wb.worksheets[0]
        rows = []
        total = 0
        for row in ws.iter_rows(values_only=True):
            total += 1
            if max_rows and len(rows) >= max_rows:
                continue  # 继续数总行数但不再收集
            cells = []
            for c in row:
                if isinstance(c, datetime):
                    cells.append(c.strftime('%Y-%m-%dT%H:%M:%S'))
                elif isinstance(c, date):
                    cells.append(c.strftime('%Y-%m-%d'))
                else:
                    cells.append(c)
            rows.append(cells)
        wb.close()
        return {'ok': True, 'rows': rows, 'total_rows': total}
    except Exception as e:
        return {'ok': False, 'error': f'xlsx 解析失败: {e}'}


##############################################################################
# P0-B2 OCR 录入（PaddleOCR 可选依赖）
##############################################################################

_paddleocr_instance = None   # 懒加载单例，避免 import 时阻塞启动

def _ocr_extract_handler(payload: dict) -> dict:
    """P0-B2 OCR 录入：把 base64 图像送 PaddleOCR 识别，返回文本块列表。
    PaddleOCR 未安装时返回 {available:false, error}，主进程据此显示提示而非崩溃。
    安全约束：
      - 临时文件写入后立即删除（PaddleOCR 只接受文件路径）
      - 审计日志由主进程写，本函数不返回图像内容本身
    """
    global _paddleocr_instance
    image_base64 = payload.get('image_base64', '')
    if not image_base64:
        return {'available': True, 'results': []}
    # 懒加载，首次调用才 import（避免未安装时影响其他功能）
    if _paddleocr_instance is None:
        try:
            from paddleocr import PaddleOCR  # noqa: PLC0415
        except ImportError as e:
            return {'available': False, 'error': f'PaddleOCR 未安装: {e}'}
        # PaddleOCR 3.x 删除了 show_log，并把 use_angle_cls 改名为 use_textline_orientation；
        # 2.x 不认识新名。逐个 kwargs 组合尝试，兼容两代版本。
        _last_err = None
        # enable_mkldnn=False：规避部分 CPU 上 paddle oneDNN 推理崩溃
        # (ConvertPirAttribute2RuntimeAttribute not support)。
        for _kwargs in (
            {'use_textline_orientation': True, 'lang': 'ch', 'enable_mkldnn': False},  # 3.x
            {'use_angle_cls': True, 'lang': 'ch', 'show_log': False},                  # 2.x
            {'lang': 'ch'},                                                            # 兜底
        ):
            try:
                _paddleocr_instance = PaddleOCR(**_kwargs)
                break
            except Exception as e:  # noqa: BLE001 — 参数不被认可时换下一组
                _last_err = e
        if _paddleocr_instance is None:
            return {'available': False, 'error': f'PaddleOCR 初始化失败: {_last_err}'}
    import base64
    import tempfile
    try:
        img_bytes = base64.b64decode(image_base64)
    except Exception as e:
        return {'available': True, 'results': [], 'error': f'图像解码失败: {e}'}
    tmp_path = None
    try:
        with tempfile.NamedTemporaryFile(suffix='.png', delete=False) as tmp:
            tmp.write(img_bytes)
            tmp_path = tmp.name
        # 3.x 移除了 ocr() 的 cls 参数；先按新签名调，TypeError 再回退旧签名。
        try:
            raw = _paddleocr_instance.ocr(tmp_path)
        except TypeError:
            raw = _paddleocr_instance.ocr(tmp_path, cls=True)
    except Exception as e:
        return {'available': True, 'results': [], 'error': f'OCR 识别失败: {e}'}
    finally:
        if tmp_path:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
    results = _parse_ocr_raw(raw)
    return {'available': True, 'results': results}


def _parse_ocr_raw(raw) -> list:
    """兼容 PaddleOCR 2.x / 3.x 两种返回结构，统一成 [{text, box, confidence}]。
      - 2.x：raw[0] 为 [[box, (text, conf)], ...]
      - 3.x：raw[0] 为 dict（含 rec_texts / rec_scores / rec_polys|dt_polys）
    """
    results = []
    if not raw:
        return results
    first = raw[0]
    # 3.x：dict 结构
    if isinstance(first, dict):
        texts = first.get('rec_texts') or []
        scores = first.get('rec_scores') or []
        polys = first.get('rec_polys')
        if polys is None:
            polys = first.get('dt_polys') or []
        for i, text in enumerate(texts):
            conf = float(scores[i]) if i < len(scores) else 0.0
            box = polys[i] if i < len(polys) else []
            # numpy 数组转普通 list，保证 JSON 可序列化
            if hasattr(box, 'tolist'):
                box = box.tolist()
            results.append({'text': text, 'box': box, 'confidence': conf})
        return results
    # 2.x：[[box, (text, conf)], ...]
    for line in first:
        try:
            box, (text, conf) = line
        except (ValueError, TypeError):
            continue
        if hasattr(box, 'tolist'):
            box = box.tolist()
        results.append({'text': text, 'box': box, 'confidence': float(conf)})
    return results


def _parse_lab_xlsx(file_path: str) -> dict:
    """P0-B3 化验报告（LIMS）模板解析：openpyxl 读 xlsx 首个 sheet，
    返回所有非空单元格坐标列表 [[row_idx, col_idx, value], ...]，
    供主进程按模板映射（固定坐标/表头定位两种模式）提取字段值。
    """
    if not file_path or not os.path.exists(file_path):
        return {'ok': False, 'error': f'文件不存在: {file_path}'}
    try:
        import openpyxl
        from datetime import datetime, date
    except ImportError as e:
        return {'ok': False, 'error': f'openpyxl 未安装: {e}'}
    try:
        wb = openpyxl.load_workbook(file_path, read_only=True, data_only=True)
        ws = wb.worksheets[0]
        cells = []
        for r_idx, row in enumerate(ws.iter_rows(values_only=True), start=1):
            for c_idx, val in enumerate(row, start=1):
                if val is None:
                    continue
                if isinstance(val, datetime):
                    cells.append([r_idx, c_idx, val.strftime('%Y-%m-%dT%H:%M:%S')])
                elif isinstance(val, date):
                    cells.append([r_idx, c_idx, val.strftime('%Y-%m-%d')])
                else:
                    cells.append([r_idx, c_idx, val])
        row_count = ws.max_row or 0
        col_count = ws.max_column or 0
        wb.close()
        return {'ok': True, 'cells': cells, 'row_count': row_count, 'col_count': col_count}
    except Exception as e:
        return {'ok': False, 'error': f'xlsx 解析失败: {e}'}


class MLHandler(BaseHTTPRequestHandler):

    _MAX_BODY_SIZE = 50 * 1024 * 1024  # 50 MB

    # 单连接读写超时（秒）：防止某个客户端只发了 Content-Length 却不发 body
    # （或读到一半断开）时，处理线程在 rfile.read() 上无限阻塞、泄漏线程。
    # BaseHTTPRequestHandler 会用此值给底层 socket 设 settimeout，超时即抛错并断连。
    timeout = 60

    # ── V6.5 R33：任何请求都必须收到一个响应 ───────────────────────────────
    # 缺陷（实测）：`do_POST` 的 try/except 只包住路由分发本身，鉴权、
    # Content-Length 解析、body 读取、JSON 解析和引擎束创建都在它**外面**；
    # `do_GET` 更是完全没有 try。这些位置抛异常时 socketserver 只在服务端打印
    # 一段 traceback 就关闭连接，客户端拿到 **0 字节**——curl 报 `000`、Electron
    # 侧报 `net::ERR_EMPTY_RESPONSE`，没有任何原因码可显示，而 /health 一路正常，
    # 于是排障方向被完全带偏。实测反例：`Content-Length: abc` 即触发
    # `ValueError: invalid literal for int()`，响应体为 b''。
    # 这里统一兜底：只要还没开始写响应，就回一个结构化 500。

    def _response_started(self) -> bool:
        return getattr(self, '_cognig_response_started', False)

    def _mark_response_started(self) -> None:
        self._cognig_response_started = True

    def _guard(self, label: str, handler) -> None:
        try:
            handler()
        except Exception as exc:
            traceback.print_exc()
            if self._response_started():
                # 已经写出过响应头/体，再追加只会污染报文；如实断开由客户端超时处理。
                self.close_connection = True
                return
            try:
                self._send_error(500, f'{label} 处理失败（{type(exc).__name__}）: {exc}')
            except Exception:
                self.close_connection = True

    def do_POST(self):
        self._guard('POST ' + str(getattr(self, 'path', '')), self._handle_post)

    def do_GET(self):
        self._guard('GET ' + str(getattr(self, 'path', '')), self._handle_get)

    def _handle_post(self):
        # 本地鉴权：token 不匹配则拒绝（开发模式下 ML_AUTH_TOKEN 为空则跳过）
        if ML_AUTH_TOKEN:
            token = self.headers.get('X-ML-Token', '')
            if not hmac.compare_digest(token, ML_AUTH_TOKEN):
                self._send_error(403, 'Unauthorized: invalid or missing X-ML-Token')
                return

        content_length = int(self.headers.get('Content-Length', 0))
        if content_length > self._MAX_BODY_SIZE:
            self._send_error(413, f'请求体过大（最大 {self._MAX_BODY_SIZE // 1024 // 1024} MB）')
            return
        body = self.rfile.read(content_length)
        try:
            payload = json.loads(body) if body else {}
        except json.JSONDecodeError:
            self._send_error(400, 'Invalid JSON')
            return

        # #18/#25 P3：按请求 process_code 路由到对应工艺引擎束（缺省→默认工艺 needle_coke）。
        # 下方 do_POST 内一律用 _te/_pe/_re 局部变量（do_GET 仍用默认全局，互不影响）。
        _pc = payload.get('process_code') if isinstance(payload, dict) else None
        from engines.training_contract import valid_process, valid_revision
        scoped_write = self.path in ('/train', '/set_schema', '/clear_data',
                                     '/train_from_excel', '/validate_excel', '/excel_training_outcome')
        if (_pc is not None or scoped_write) and not valid_process(_pc):
            self._send_error(400,'工艺编码不合法或为空',{'code':'PROCESS_CODE_INVALID'})
            return
        if self.path in ('/set_schema','/train') and not valid_revision(payload.get('config_revision')):
            self._send_error(400,'需要主进程已保存的配置版本',{'code':'TRAINING_CONFIG_REVISION_REQUIRED'})
            return
        if self.path == '/training_versions' and (not isinstance(payload, dict) or
                ('training_run_id' in payload and not valid_process(_pc))):
            self._send_error(400, '指定训练版本必须明确工艺')
            return
        if self.path == '/suggest_sampling':
            # 主动采样与其他 H12 端点不同：包括调试在内均须明确版本。
            if not isinstance(payload, dict) or payload.get('training_run_id') is None:
                self._send_json({'ok': False, 'code': 'MODEL_VERSION_UNAVAILABLE',
                                 'error': '请先明确选择主动采样的模型版本'})
                return
        if self.path == '/training_activity':
            # 仅返回全进程是否繁忙，不暴露工艺、模型或样本，也不创建缺省实例。
            with _engine_registry_lock:
                engines = [bundle['training'] for bundle in _engine_bundles.values()]
            states = [engine.get_status().get('training_code') for engine in engines]
            if not states or any(code not in ('TRAINING_IN_PROGRESS', 'TRAINING_IDLE', 'TRAINING_FAILED')
                                 for code in states):
                self._send_json({'ok': False})
            else:
                self._send_json({'ok': True, 'active': 'TRAINING_IN_PROGRESS' in states})
            return
        _te = _engine_for(_pc)
        _pe = _predict_engine_for(_pc)
        _re = _reverse_engine_for(_pc)

        try:
            if self.path == '/predict':
                # V6.8 H10：带 training_run_id → 只用该版本的工件预测（加载 / 校验失败即 409，不回退）；
                # 不带（缺省 / null）→ 保持现行为：工艺目录里「最近一次训练」的模型。
                _ctx = payload.get('task_context', payload)
                _requested_run = payload.get('training_run_id') if isinstance(payload, dict) else None
                if _requested_run is not None:
                    _entry = _versioned_bundle(_pc, _requested_run)
                    result = _entry['prediction'].predict(_ctx)
                else:
                    result = _pe.predict(_ctx)
                # Use the model identity from the same pinned prediction/explanation.
                if isinstance(result, dict):
                    result['served_training_run_id'] = result.get('model_version')

            elif self.path == '/model_version_status':
                # V6.8 H10：核对某版本侧车是否可加载（并预热缓存）。不可加载 → 409 + 结构化原因，不回退。
                _entry = _versioned_bundle(_pc, payload.get('training_run_id'))
                result = {'ok': True, 'loadable': True, **_entry['engine'].version_summary()}

            elif self.path == '/prune_versions':
                # V6.8 H10：清理旧版本目录。keep_recent 个最近的 + protected_run_ids（上岗 / 影子期 / 已批准，
                # 主进程点名）+ 工艺当前「最近一次训练」一律不删；返回 removed / kept 供主进程写审计。
                _keep = payload.get('keep_recent', 5)
                if isinstance(_keep, bool) or not isinstance(_keep, int) or _keep < 0:
                    result = {'ok': False, 'error': 'keep_recent 必须是非负整数'}
                else:
                    _prot = payload.get('protected_run_ids') or []
                    if not isinstance(_prot, list):
                        result = {'ok': False, 'error': 'protected_run_ids 必须是数组'}
                    else:
                        result = {'ok': True, **_te.prune_versions(_keep, _prot)}
                        if result['removed']:
                            _version_cache_evict(_pc, result['removed'])

            elif self.path == '/reconcile':
                # V6 I1: pure numpy data-reconciliation engine.  It is deliberately
                # stateless; model construction and reconciliation_runs persistence
                # remain in the TypeScript boundary.
                result = reconcile(payload)

            elif self.path == '/health':
                # P1-2：健康端点如实上报本进程实际可用能力清单，供主进程/页面/发布验收区分
                #   「完整可用 / 已降级 / 不可用」，杜绝功能承诺与安装包实际能力偏差。
                #   find_spec 只探测模块是否可导入（不触发 PaddleOCR 的重初始化）。
                import importlib.util as _ilu
                def _has_mod(mod):
                    try:
                        return _ilu.find_spec(mod) is not None
                    except Exception:
                        return False
                result = {
                    **_health_payload(_te),
                    'capabilities': {
                        'coolprop': COOLPROP_AVAILABLE,
                        'paddleocr': _has_mod('paddleocr'),
                        'xgboost': _has_mod('xgboost'),
                        'sklearn': _has_mod('sklearn'),
                        'model': len(_te._models) > 0,
                        'rag_backend': getattr(_rag_engine, '_backend', 'none'),
                    },
                }

            elif self.path == '/train':
                # 接收 JSON 样本列表: { "samples": [...] }
                samples = payload.get('samples', [])
                result = _te.add_samples(
                    samples,
                    payload.get('training_run_id'),
                    bool(payload.get('replace_pool', False)),
                    # V6.7 J30：本批样本的稳态窗特征契约哈希；引擎据此拒收混口径入池。
                    payload.get('window_feature_schema_hash'),
                    config_revision=payload.get('config_revision'), validation_override=payload.get('validation_override'),
                )

            elif self.path == '/train_from_excel':
                result = _te.train_from_excel(payload.get('file_path', ''), payload.get('expected_sha256'),
                                              payload.get('excel_config'), payload.get('training_run_id'))

            elif self.path == '/validate_excel':
                result = _te.validate_excel(payload.get('file_path', ''), payload.get('expected_sha256'),
                                            payload.get('excel_config'))

            elif self.path == '/excel_training_outcome':
                result = _te.excel_training_outcome(payload.get('training_run_id'))

            elif self.path == '/parse_historian_xlsx':
                # P0-B1 历史数据导入网关：openpyxl 读 DCS 历史导出 xlsx 首个 sheet，
                # 返回行数组（datetime 单元格转 ISO 字符串，业务解析在主进程做）。
                # max_rows=0 表示不限（仍受调用方上限约束）。
                result = _parse_historian_xlsx(
                    payload.get('file_path', ''),
                    int(payload.get('max_rows', 0) or 0),
                )

            elif self.path == '/parse_lab_xlsx':
                # P0-B3 化验报告模板解析：返回所有非空单元格坐标 [[r,c,v],...]，
                # 供主进程按模板映射（固定坐标/表头定位两种模式）提取字段值。
                result = _parse_lab_xlsx(payload.get('file_path', ''))

            elif self.path == '/ocr_extract':
                # P0-B2 OCR 录入：PaddleOCR 可选依赖，未安装时返回 {available:false}。
                # 接收 base64 编码图像，返回识别文本块列表。
                # 安全：图像数据临时落磁盘（PaddleOCR 要求文件输入），立即删除；审计日志不含图像内容。
                result = _ocr_extract_handler(payload)

            elif self.path == '/prop_lookup':
                # G6：热力学物性查询（CoolProp 可选，缺失时 source='none'，主进程回退关联式）。
                # 输入：{fluid, T_C, P_MPa}；输出：{rho,mu,cp,h,psat,tsat,source}
                result = _prop_lookup_handler(payload)

            elif self.path == '/similar_episodes':
                # G8：MASS 历史相似工况检索（纯 numpy FFT）。主进程供 query/series 数组，
                # 本端点只做 z-规格化距离计算 + top-k 排序（无 DB 访问）。
                result = _similar_episodes_handler(payload)

            elif self.path == '/similar_batches':
                result = find_similar_batches(payload)

            elif self.path == '/export_template':
                output_path = payload.get('output_path') or os.path.join(ML_MODEL_DIR, 'training_template.xlsx')
                result = _te.export_template(output_path, payload.get('feature_cols'), payload.get('label_cols'), payload.get('col_meta'))

            elif self.path == '/set_schema':
                feature_cols = payload.get('feature_cols', [])
                label_cols   = payload.get('label_cols', [])
                model_type   = payload.get('model_type', 'xgboost')
                monotonic    = payload.get('monotonic') or {}   # P6-2 单调约束
                hyperparam_search = payload.get('hyperparam_search', True)  # P6-3 超参搜索开关
                baselines    = payload.get('baselines') or {}    # P6-5 灰箱物理基线
                chained_targets = payload.get('chained_targets', False)  # P6-6 链式多目标
                validation_mode = payload.get('validation_mode', 'random_kfold')
                validation_group_field = payload.get('validation_group_field')
                validation_time_field = payload.get('validation_time_field')
                validation_folds = payload.get('validation_folds', 5)
                result = _te.set_schema(
                    feature_cols, label_cols, model_type, monotonic, hyperparam_search, baselines, chained_targets,
                    validation_mode, validation_group_field, validation_time_field, validation_folds,
                    config_revision=payload.get('config_revision'),
                    window_feature_schema=payload.get('window_feature_schema')  # V6.1 M9：特征契约声明
                )

            elif self.path == '/reverse_infer':
                # V6.8 H12：带 training_run_id → 用该版本的权重反算（不可加载即 409，不回退）；不带 → 最近一次训练
                _ve = _version_entry_or_none(_pc, payload)
                _rv = _version_reverse_engine(_ve) if _ve is not None else _re
                result = _stamp_served_version(_rv.infer(payload), _ve, _te)

            elif self.path == '/reverse_infer_submit':
                # #24：异步反算——提交后立即返回 job_id，真正计算在后台线程跑（H12：可按版本）
                _ve = _version_entry_or_none(_pc, payload)
                _rv = _version_reverse_engine(_ve) if _ve is not None else _re
                result = _stamp_served_version(_rv.submit(payload), _ve, _te)

            elif self.path == '/reverse_infer_status':
                # #24：轮询反算任务状态（进度 / 完成结果 / 错误）（H12：按版本的任务状态随版本引擎存活）
                _ve = _version_entry_or_none(_pc, payload)
                _rv = _version_reverse_engine(_ve) if _ve is not None else _re
                result = _reverse_job_receipt(_rv.get_job(), _ve, payload)

            elif self.path == '/reverse_infer_cancel':
                # #24：请求中断当前反算
                _ve = _version_entry_or_none(_pc, payload)
                _rv = _version_reverse_engine(_ve) if _ve is not None else _re
                result = _reverse_job_receipt(_rv.cancel_job(), _ve, payload)

            elif self.path == '/suggest_sampling':
                # P5-4/G4：主动采样建议（LHS 候选 + GP(EI/纯探索) 或 区间宽+OOD 评分 + 物理极限过滤）
                # 固定所选版本，仅使用该任务已编译的工况和可调变量。
                _ve = _versioned_bundle(_pc, payload['training_run_id'])
                _view = _ve['engine'].pin_for_inference()
                result = _stamp_served_version(_suggest_sampling_handler(_view, payload), _ve, _view)

            elif self.path == '/discover_correlations':
                # G5：符号回归机理发现（SINDy，特征库 + LASSO/BIC 稀疏拟合 + 可读工程公式）
                # V6.8 H12：机理发现拟合的是工艺**数据池**（不含模型权重，版本目录也不存数据池）。带 training_run_id 时
                # 只做同一套加载与信任校验（版本不可加载 → 409，不回退），并回报服务版本；拟合数据仍取工艺数据池。
                _ve = _version_entry_or_none(_pc, payload)
                result = _stamp_served_version(_discover_correlations_handler(_te, payload), _ve, _te)

            elif self.path == '/data_pool_columns':
                # R14 ⑤：当前工艺数据池各字段的有效数值条数（机理发现下拉只列有数据的字段），只读
                result = _data_pool_columns_handler(_te, payload)

            elif self.path == '/drift_status':
                context = payload.get('context', payload)
                # W3-6：可选 error_stream = 按时间序的绝对误差数组（实时误差漂移检测）
                # V6.8 H12：带 training_run_id → 用该版本训练期固化的参考分布 / 误差漂移结论
                _ve = _version_entry_or_none(_pc, payload)
                _view = (_ve['engine'] if _ve is not None else _te).pin_for_inference()
                result = _stamp_served_version(
                    _view.compute_drift_status(context, error_stream=payload.get('error_stream')), _ve, _view)

            elif self.path == '/training_versions':
                if 'training_run_id' in payload:
                    versions = [_archived_training_receipt(_te, _pc, payload['training_run_id'])]
                else:
                    versions = _te.get_versions()  # monitoring history, not a formal receipt
                result = {'ok': True, 'versions': versions}

            elif self.path == '/get_version_snapshot':
                # P6-8：读取训练集版本快照文件
                version_id = int(payload.get('version_id', 0))
                snap_path = os.path.join(_te.VERSION_SNAPSHOTS_DIR,
                                          f'{version_id}.json')
                if os.path.exists(snap_path):
                    with open(snap_path, 'r', encoding='utf-8') as _sf:
                        result = {'ok': True, 'snapshot': json.load(_sf)}
                else:
                    result = {'ok': False, 'error': f'快照文件不存在（版本 v{version_id}）'}

            elif self.path == '/clear_data':
                result = _te.clear_data()
                _version_cache_evict(_pc)   # V6.8 H10：版本目录随清空一并删除，缓存同步作废

            elif self.path == '/train_status':
                result = _te.get_status()

            elif self.path == '/cluster_info' and isinstance(payload, dict) and any(
                    k in payload for k in ('training_run_id', 'task_id', 'prediction_context')):
                # Formal requests must not fall through to the legacy monitor. Derive
                # the assignment in the pinned predictor's own normalized space.
                _tid, _run = payload.get('task_id'), payload.get('training_run_id')
                _ctx = payload.get('prediction_context')
                if (not valid_process(_pc) or type(_tid) is not int or _tid < 1
                        or not isinstance(_run, str) or not _run.strip() or _run.strip() != _run
                        or not isinstance(_ctx, dict) or _ctx.get('process_code') != _pc
                        or type(_ctx.get('task_id')) is not int or _ctx.get('task_id') != _tid
                        or not isinstance(_ctx.get('feature_row'), dict)):
                    self._send_error(400, '任务工况簇需要完整的本次任务、工艺和版本')
                    return
                _entry = _versioned_bundle(_pc, _run)
                _view = _entry['engine'].pin_for_inference()
                _row = _ctx['feature_row']
                _valid = (_view._loaded_training_run_id == _run and _view._process_code == _pc
                          and bool(_view._feature_cols)
                          and all(type(_row.get(c)) in (int, float) and math.isfinite(_row[c])
                                  for c in _view._feature_cols))
                _result = (_view.predict_with_model(_ctx) or {}) if _valid else {}
                _cluster, _count = _result.get('cluster_id'), _result.get('n_clusters')
                _ready = (_result.get('ood_status') == 'in_dist' and not _result.get('blocked')
                          and not _result.get('baseline_dominant')
                          and _result.get('uncertainty_decision') == 'PREDICT'
                          and type(_count) is int and type(_cluster) is int and 0 <= _cluster < _count)
                result = {'ok': _ready, 'process_code': _view._process_code, 'task_id': _tid,
                          'served_training_run_id': _view._loaded_training_run_id,
                          'cluster_id': _cluster if _ready else None,
                          'n_clusters': _count if _ready else None}

            elif self.path == '/cluster_info':
                # Read all clustering fields from one generation.
                _view = _te.pin_for_inference()
                result = {
                    'ok': True,
                    'n_clusters': _view._n_clusters,
                    'cluster_sample_counts': _view._cluster_sample_counts,
                    'cluster_centers': _view._cluster_centers,
                    'has_cluster_models': len(_view._cluster_models) > 0,
                    'min_samples_required': _te.KMEANS_MIN_SAMPLES,
                    'current_sample_count': len(_te._data_pool),
                }

            elif self.path == '/model_card_evidence':
                # K4：仅返回训练时已固化的脱敏 OOF 评估工件；绝不以当前数据临时重算。
                # V6.8 H12：带 training_run_id → 读该版本训练时固化的证据（meta 内），不是最近一次训练的
                _ve = _version_entry_or_none(_pc, payload)
                _view = (_ve['engine'] if _ve is not None else _te).pin_for_inference()
                result = _stamp_served_version(_view.get_model_card_evidence(), _ve, _view)

            elif self.path == '/dag_analysis':
                # 接收 {col_names: [...], data: [[...], ...]}
                # 数据由主进程从 DB 聚合后传入；本端点只做纯数值计算
                col_names = payload.get('col_names', [])
                data_rows = payload.get('data', [])
                if not col_names or not data_rows:
                    result = {'ok': False, 'error': '缺少 col_names 或 data 字段'}
                else:
                    try:
                        import numpy as np
                        data_matrix = np.array(data_rows, dtype=np.float64)
                        result = DagAnalysisEngine.analyze(col_names, data_matrix)
                    except Exception as dag_err:
                        traceback.print_exc()
                        result = {'ok': False, 'error': f'DAG 分析失败: {dag_err}'}

            elif self.path == '/update_bbn':
                # DR-8：贝叶斯 BBN 条件概率增量更新
                # 接收 {parent, child, rejection_type, current_p_value, current_sample_count}
                # 返回 {ok, parent, child, new_p_value, new_sample_count, delta_p}
                # 主进程负责持久化到 causal_edges 表，本端点只做 Laplace 平滑计算
                parent = payload.get('parent', '')
                child  = payload.get('child', '')
                rejection_type = payload.get('rejection_type', 'generic')
                current_p   = float(payload.get('current_p_value', 0.5))
                current_cnt = int(payload.get('current_sample_count', 0))

                if not parent or not child:
                    result = {'ok': False, 'error': 'parent 和 child 不能为空'}
                else:
                    try:
                        cpt = BayesianBeliefUpdater.compute_new_cpt(
                            current_p=current_p,
                            current_count=current_cnt,
                            expert_rejection_type=rejection_type
                        )
                        result = {
                            'ok': True,
                            'parent': parent,
                            'child': child,
                            'new_p_value': cpt['new_p_value'],
                            'new_sample_count': cpt['new_sample_count'],
                            'delta_p': cpt['delta_p'],
                            'rejection_type': cpt['rejection_type'],
                        }
                    except Exception as bbn_err:
                        traceback.print_exc()
                        result = {'ok': False, 'error': f'BBN 更新计算失败: {bbn_err}'}

            # ── Phase 8 Stage 3 · 8.9 RAG 规则蒸馏端点 ──────────────────────
            # 仅未提供工艺字段的旧调用可访问旧域。显式 null 不能回落。
            elif (self.path in ('/rag/embed', '/rag/retrieve', '/rag/rebuild')
                  and (not isinstance(payload, dict) or ('process_code' in payload and _pc is None))):
                self._send_error(400, '工艺编码不合法或为空', {'code': 'PROCESS_CODE_INVALID'})
                return
            elif self.path == '/rag/embed':
                # 嵌入并持久化一条规则文本
                # 入参: {vector_id: str, text: str, process_code?: str}
                vector_id = payload.get('vector_id', '')
                text      = payload.get('text', '')
                if not vector_id or not text:
                    result = {'ok': False, 'error': 'vector_id 和 text 不能为空'}
                else:
                    result = _rag_engine.embed(vector_id, text, process_code=_pc)

            elif self.path == '/rag/retrieve':
                # 语义检索最相近规则
                # 入参: {query: str, top_k?: int, process_code?: str}
                query = payload.get('query', '')
                top_k = min(int(payload.get('top_k', 5)), 20)
                if not query:
                    result = {'ok': False, 'error': 'query 不能为空'}
                else:
                    hits  = _rag_engine.retrieve(query, top_k, process_code=_pc)
                    result = {'ok': True, 'hits': hits, 'total': len(hits)}

            elif self.path == '/rag/rebuild':
                # 仅重建当前工艺或旧域；缺少 items 时不得清空索引
                # 入参: {items: [{vector_id, text}], process_code?: str}
                items = payload.get('items')
                result = _rag_engine.rebuild(items, process_code=_pc)
            # ── Batch 2（P1）：探索轨物理隔离路由（models_exploratory/<pc>/） ──
            elif self.path == '/exploratory/status':
                result = exploratory_engine.exploratory_status(_pc)
            elif self.path == '/exploratory/train':
                result = exploratory_engine.train_exploratory(
                    _pc,
                    payload.get('rows') or [],
                    payload.get('feature_names') or [],
                    payload.get('target_name') or '',
                    ridge_alpha=payload.get('ridge_alpha', 0.1),
                    dataset_fingerprint=payload.get('dataset_fingerprint'),
                    batch_ids=payload.get('batch_ids'),
                )
            elif self.path == '/exploratory/shap':
                result = exploratory_engine.explain_shap(_pc)
            elif self.path == '/exploratory/whatif':
                result = exploratory_engine.whatif_simulate(
                    _pc,
                    payload.get('inputs') or {},
                    target_value=payload.get('target_value'),
                )
            elif self.path == '/exploratory/similar':
                result = exploratory_engine.find_similar_batches(
                    _pc,
                    payload.get('inputs') or {},
                    top_k=payload.get('top_k', 5),
                )
            # ──────────────────────────────────────────────────────────────────

            else:
                self._send_error(404, 'Not Found')
                return

            self._send_json(result)

        except ModelVersionUnavailable as e:
            # V6.8 H10：请求的版本不可用——明确 409 + 结构化原因码，不是 500，更不是回退别的版本。
            print(f'[ML] H10 模型版本不可用 {e.code}: {e}')
            self._send_error(409, str(e), {'code': 'ML_VERSION_UNAVAILABLE', 'reason_code': e.code})
        except Exception as e:
            traceback.print_exc()
            self._send_error(500, str(e))

    def _handle_get(self):
        # 本地鉴权
        if ML_AUTH_TOKEN:
            token = self.headers.get('X-ML-Token', '')
            if not hmac.compare_digest(token, ML_AUTH_TOKEN):
                self._send_error(403, 'Unauthorized: invalid or missing X-ML-Token')
                return

        if self.path == '/health':
            self._send_json(_health_payload(_training_engine))
        elif self.path == '/train_status':
            self._send_json(_training_engine.get_status())
        elif self.path == '/rag/status':
            # Phase 8 Stage 3 · 8.9 RAG 状态（规则数 / 向量后端 / 索引目录）
            self._send_json(_rag_engine.status())
        else:
            self._send_error(404, 'Not Found')

    def _send_json(self, data: dict):
        response = json.dumps(data, ensure_ascii=False).encode('utf-8')
        self._mark_response_started()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(response)))
        self.end_headers()
        self.wfile.write(response)

    def _send_error(self, code: int, message: str, extra: dict = None):
        # R33：错误响应带上当前 readiness，让调用方不必再猜"是不是 ML 没起来"。
        payload = {'error': message}
        if isinstance(extra, dict):
            payload.update(extra)   # V6.8 H10：结构化原因码（如 ML_VERSION_UNAVAILABLE）
        # 只在服务端故障（5xx）时附带；鉴权失败等 4xx 不向未通过鉴权的调用方吐露状态。
        if code >= 500:
            try:
                snapshot = _training_engine._readiness_snapshot()
                payload['service_state'] = snapshot.get('service_state')
                payload['readiness_code'] = snapshot.get('readiness_code')
                payload['readiness_message'] = snapshot.get('readiness_message')
            except Exception:
                pass  # readiness 取不到不得反过来吃掉这次错误响应
        response = json.dumps(payload, ensure_ascii=False).encode('utf-8')
        self._mark_response_started()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(response)))
        self.end_headers()
        self.wfile.write(response)

    def log_message(self, format, *args):
        path = getattr(self, 'path', '<no-path>')
        if path in ('/health', '/train_status'):
            return
        print(f'[ML] {path} {args[0]}')


class MLThreadingHTTPServer(ThreadingHTTPServer):
    # P0-C：默认 TCPServer backlog 仅 5，冷启动时 UI/bridge/发布门并发探测可能在
    # handler 创建前就被内核拒绝。扩大本机监听队列，实际并发仍由按请求短线程处理。
    request_queue_size = 64


# ─────────────────────────────────────────────
# 工具函数
# ─────────────────────────────────────────────


def _prop_lookup_coolprop(fluid: str, T_C: float, P_MPa: float) -> dict:
    """G6：通过 CoolProp 查询热力学物性。

    输入：流体名（CoolProp 标准名，如 'Water'/'Propane'）、温度（°C）、压力（MPa）。
    输出：密度 rho(kg/m³)、动力粘度 mu(Pa·s)、等压热容 cp(J/kg/K)、
          比焓 h(J/kg)、饱和压力 psat(MPa)、饱和温度 tsat(°C)。
    任一属性查询失败则对应键缺失，不整体报错。
    """
    CP = _CP  # 模块级别已导入
    T_K = T_C + 273.15
    P_Pa = P_MPa * 1e6
    result = {'source': 'coolprop', 'ok': True}

    # 主要工况热力学属性（在临界点附近可能报错，单独 try）
    for key, prop in [('rho', 'D'), ('mu', 'V'), ('cp', 'C'), ('h', 'H')]:
        try:
            val = CP.PropsSI(prop, 'T', T_K, 'P', P_Pa, fluid)
            if math.isfinite(val):
                result[key] = round(val, 6)
        except Exception:
            pass

    # 饱和压力（饱和液相，Q=0）
    try:
        psat_pa = CP.PropsSI('P', 'Q', 0, 'T', T_K, fluid)
        if math.isfinite(psat_pa) and psat_pa > 0:
            result['psat'] = round(psat_pa / 1e6, 8)  # 转 MPa，高精度保留
    except Exception:
        pass

    # 饱和温度（饱和液相，Q=0）
    try:
        tsat_k = CP.PropsSI('T', 'Q', 0, 'P', P_Pa, fluid)
        if math.isfinite(tsat_k):
            result['tsat'] = round(tsat_k - 273.15, 4)
    except Exception:
        pass

    return result


def _prop_lookup_handler(payload: dict) -> dict:
    """G6：/prop_lookup 路由处理器。优先 CoolProp，CoolProp 缺失时返回 source='none'。

    前端（主进程）在收到 source='none' 时会自动回退到 prop-correlation-service 的
    关联式注册表（Antoine / polynomial），两层配合实现"CoolProp 缺失路径独立可用"。
    """
    fluid  = payload.get('fluid', '')
    T_C    = payload.get('T_C')
    P_MPa  = payload.get('P_MPa')

    if not fluid:
        return {'ok': False, 'error': 'fluid 参数不能为空'}
    if T_C is None or not math.isfinite(float(T_C)):
        return {'ok': False, 'error': 'T_C 无效（需为有限数，单位 °C）'}
    if P_MPa is None or not math.isfinite(float(P_MPa)):
        return {'ok': False, 'error': 'P_MPa 无效（需为有限数，单位 MPa）'}

    T_C = float(T_C)
    P_MPa = float(P_MPa)

    if COOLPROP_AVAILABLE:
        try:
            return _prop_lookup_coolprop(fluid, T_C, P_MPa)
        except Exception as e:
            return {'ok': False, 'source': 'coolprop', 'error': str(e)}
    else:
        return {'ok': True, 'source': 'none',
                'message': 'CoolProp 未安装；主进程将回退到关联式注册表',
                'coolprop_available': False}


def main():
    global _service_accepting_requests
    _start_parent_watchdog()  # 父进程被强杀后自毁，防僵尸进程残留
    # ThreadingHTTPServer：每个连接独立线程处理。
    # 旧版用单线程 HTTPServer 存在致命缺陷——任一慢请求（/train、/dag_analysis、
    # 大数据 /predict）或一个卡住的客户端连接（只发请求头不发 body）都会独占唯一线程，
    # 导致 /health 健康检查超时 → Electron 误判服务"离线"→ kill + 重启 → 反复重启死循环。
    # 改为多线程后，健康检查与长任务互不阻塞，从根本上消除"假死触发重启"问题。
    # daemon_threads=True：主进程退出时工作线程随之结束，不残留僵尸线程。
    server = MLThreadingHTTPServer(('127.0.0.1', ML_PORT), MLHandler)
    server.daemon_threads = True
    # 先 bind/listen，再异步加载 numpy/pandas/xgboost/shap 及持久化模型。
    # 因此 /health 与 /train_status 能稳定返回 alive/warming，而不会被冷导入堵死。
    _service_accepting_requests = True
    _training_engine.prewarm_dependencies_async()
    print(f'[ML Service] 启动成功，端口: {ML_PORT}'
          + (f'（父进程看门狗已启用，PID={ML_PARENT_PID}）' if ML_PARENT_PID > 0 else ''))
    print(f'[ML Service] 端点: POST /predict /reconcile /train /train_from_excel /clear_data /train_status /similar_episodes /similar_batches')
    print(f'[ML Service] 端点: POST /set_schema /reverse_infer /drift_status /training_versions /export_template')
    print(f'[ML Service] 端点: POST /prop_lookup (G6, CoolProp={COOLPROP_AVAILABLE})')
    print(f'[ML Service] 端点: GET  /health /train_status')
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print('\n[ML Service] 停止')
        server.server_close()


if __name__ == '__main__':
    main()
