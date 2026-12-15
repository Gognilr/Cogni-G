"""W4-2: atomic per-process publication of locally trained model generations.

Only the publication record makes a sealed directory visible. Readers never scan
for a replacement, fall back to a flat model, or re-sign restored files.
"""
import errno
import hashlib
import json
import os
import re
import shutil
import tempfile
import time
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from types import MappingProxyType
from uuid import uuid4

from engines.safe_artifact_loader import (
    TRUST_MANIFEST_NAME, VERSIONS_DIR_NAME, _is_reparse_point,
    verify_ml_artifacts, write_trust_manifest,
)

CONTRACT_VERSION = 2
_MARKER = 'model_generation.json'
_PUBLISH_NAME = 'active.json'
_ID = re.compile(r'[A-Za-z0-9](?:[A-Za-z0-9._-]{0,126}[A-Za-z0-9_-])?')
_HEX = re.compile(r'[0-9a-f]{64}')
_TARGET_BAD = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_MAX_RECORD = 4 * 1024 * 1024
_MAX_MODEL_META = 64 * 1024 * 1024
_WINDOWS_RESERVED = {'con', 'prn', 'aux', 'nul', *(f'com{i}' for i in range(1, 10)),
                     *(f'lpt{i}' for i in range(1, 10))}


class GenerationUnavailable(RuntimeError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


@dataclass(frozen=True)
class Generation:
    directory: Path
    generation_id: str
    schema_revision: int
    schema_hash: str
    targets: tuple


def _freeze(value):
    if isinstance(value, dict):
        return MappingProxyType({key: _freeze(item) for key, item in value.items()})
    if isinstance(value, (list, tuple)):
        return tuple(_freeze(item) for item in value)
    if isinstance(value, set):
        return frozenset(_freeze(item) for item in value)
    return value  # estimators/ndarrays are owned by the generation; do not deepcopy/refit


@dataclass(frozen=True)
class LoadedModelBundle:
    """Capture detached model state once. Dict/list-shaped metadata becomes read-only."""

    _state: object

    @classmethod
    def capture(cls, **state):
        return cls(_freeze(state))

    @classmethod
    def from_read_only(cls, fields):
        return cls(MappingProxyType(dict(fields)))

    def fields(self):
        return self._state

    def __getattr__(self, name):
        try:
            return object.__getattribute__(self, '_state')[name]
        except KeyError:
            raise AttributeError(name) from None


def _encode(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, sort_keys=True,
                      separators=(',', ':')).encode('utf-8')


def _decode(raw):
    def reject_constant(term):
        raise ValueError(f'JSON 不允许 {term}')

    return json.loads(raw.decode('utf-8'), parse_constant=reject_constant)


def _digest(raw):
    return hashlib.sha256(raw).hexdigest()


def _validate_id(value):
    if (not isinstance(value, str) or not _ID.fullmatch(value)
            or value.split('.')[0].lower() in _WINDOWS_RESERVED):
        raise ValueError('训练模型代号不合法')
    return value


def _revision(value):
    if type(value) is not int or value < 0:
        raise ValueError('训练配置修订号不合法')
    return value


def _targets(value):
    if isinstance(value, (str, bytes)) or not isinstance(value, (list, tuple)):
        raise ValueError('模型目标清单不合法')
    if not value or any(not isinstance(t, str) or not t.strip()
                        or _TARGET_BAD.search(t) for t in value):
        raise ValueError('模型目标为空或工件文件名不合法')
    names = {t.casefold() for t in value}
    if len(names) != len(value) or any(t + s in names for t in names for s in ('_q10', '_q90')):
        raise ValueError('模型目标文件名冲突（含分位模型名）')
    return tuple(value)


def _read(path, limit):
    if path.is_symlink() or _is_reparse_point(path) or not path.is_file():
        raise ValueError('模型发布记录不是普通文件或缺失')
    with path.open('rb') as handle:
        data = handle.read(limit + 1)
    if len(data) > limit:
        raise ValueError('模型发布记录超过大小限制')
    return data


def _sync_directory(directory):
    # Standard Python has no Windows directory flush. File contents are synced
    # before rename; a missing naming update after power loss fails closed.
    if os.name != 'nt':
        fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)


def _replace(src, dest):
    # Windows may transiently deny a same-volume rename if another program
    # (e.g. antivirus) has an incompatible handle. Never unlink the destination.
    for pause in (0.02, 0.04, 0.08, 0.16, 0.32, None):
        try:
            os.replace(src, dest)
            return
        except PermissionError as exc:
            if pause is None or os.name != 'nt' or getattr(exc, 'winerror', None) not in (5, 32, 33):
                raise
            time.sleep(pause)


def _write_record(path, data):
    fd, name = tempfile.mkstemp(prefix='.pointer-', dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        _replace(name, path)
    finally:
        # After a successful rename the temp pathname no longer exists.
        Path(name).unlink(missing_ok=True)


def _regular_directory(path):
    if path.is_symlink() or _is_reparse_point(path) or not path.is_dir():
        raise ValueError('模型代目录不是普通目录')


class GenerationStore:
    def __init__(self, process_dir, process_code):
        self.process_code = _validate_id(process_code)
        self.process_dir = Path(os.path.abspath(process_dir))
        self.versions = self.process_dir / VERSIONS_DIR_NAME
        self.control = self.versions / '.generations'
        self.pointer = self.control / _PUBLISH_NAME

    @contextmanager
    def locked(self):
        """Process-wide file lock: use around loading/pruning, never nest this lock."""
        self.control.mkdir(parents=True, exist_ok=True)
        for directory in (self.process_dir, self.versions, self.control):
            _regular_directory(directory)
        lock_path = self.control / 'publication.lock'
        if lock_path.is_symlink() or _is_reparse_point(lock_path):
            raise ValueError('模型发布锁文件不合法')
        with lock_path.open('a+b') as handle:
            if os.name == 'nt':
                import msvcrt

                # Byte-range locks may extend beyond EOF. The lock is released
                # by the OS even on an interrupted/killed publisher.
                deadline = time.monotonic() + 30
                while True:
                    try:
                        handle.seek(0)
                        msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
                        break
                    except OSError as exc:
                        if exc.errno not in (errno.EACCES, errno.EAGAIN, errno.EDEADLK) \
                                or time.monotonic() >= deadline:
                            raise
                        time.sleep(0.02)
                try:
                    yield
                finally:
                    handle.seek(0)
                    msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl

                fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
                try:
                    yield
                finally:
                    fcntl.flock(handle.fileno(), fcntl.LOCK_UN)

    def _raw_locked(self):
        if not os.path.lexists(self.pointer):
            return None
        try:
            return _read(self.pointer, _MAX_RECORD)
        except (OSError, ValueError) as exc:
            raise GenerationUnavailable('MODEL_RETRAIN_REQUIRED',
                                        '无法读取模型发布记录；检查本地工件后请重新训练') from exc

    def _state_locked(self, raw=None):
        if raw is None:
            raw = self._raw_locked()
        if raw is None:
            return {'contract_version': CONTRACT_VERSION, 'process_code': self.process_code,
                    'epoch': uuid4().hex, 'active': None, 'committed': {}}
        try:
            state = _decode(raw)
            if (not isinstance(state, dict) or state.get('contract_version') != CONTRACT_VERSION
                    or state.get('process_code') != self.process_code):
                raise ValueError('模型发布记录版本或工艺不匹配')
            committed = state['committed']
            if not isinstance(committed, dict):
                raise ValueError('模型发布清单不合法')
            for key, digest in committed.items():
                _validate_id(key)
                if not isinstance(digest, str) or not _HEX.fullmatch(digest):
                    raise ValueError('模型清单摘要不合法')
            active = state['active']
            if active is not None and _validate_id(active) not in committed:
                raise ValueError('活动模型不在已发布的清单中')
            return state
        except (KeyError, TypeError, ValueError) as exc:
            raise GenerationUnavailable('MODEL_RETRAIN_REQUIRED',
                                        '模型发布记录不受支持或已损坏，请重新训练') from exc

    def _set_state_locked(self, state):
        data = _encode(state)
        if len(data) > _MAX_RECORD:
            raise ValueError('模型发布清单已达上限，请先清理历史版本')
        _write_record(self.pointer, data)
        _sync_directory(self.control)

    def token(self):
        """Record before training; a publish or clear in the meantime will supersede it."""
        with self.locked():
            raw = self._raw_locked()
            return _digest(raw) if raw is not None else None

    def active_id_locked(self):
        return self._state_locked()['active']

    def forget_locked(self, removed):
        """Forget pruned, non-active archives. Caller holds the publication lock."""
        state = self._state_locked()
        old_count = len(state['committed'])
        for generation_id in removed:
            if generation_id != state['active']:
                state['committed'].pop(generation_id, None)
        if len(state['committed']) != old_count:
            self._set_state_locked(state)

    def _next_state_locked(self, raw=None):
        try:
            return self._state_locked(raw)
        except GenerationUnavailable:
            # Explicit retraining/clear replaces a broken control record, but
            # never rediscovers and promotes a formerly untrusted loose directory.
            return {'contract_version': CONTRACT_VERSION, 'process_code': self.process_code,
                    'epoch': uuid4().hex, 'active': None, 'committed': {}}

    def deactivate(self, *, revoke_archives=False):
        """Publish a tombstone without deleting any generation or archive."""
        with self.locked():
            state = self._next_state_locked()
            state.update(active=None, epoch=uuid4().hex)
            if revoke_archives:
                state['committed'] = {}
            self._set_state_locked(state)

    def committed_ids_locked(self):
        return frozenset(self._state_locked()['committed'])

    def assert_committed(self, generation_id):
        """Quick catalog membership check for an already integrity-checked cache entry."""
        generation_id = _validate_id(generation_id)
        if not os.path.lexists(self.control):
            raise GenerationUnavailable('MODEL_RETRAIN_REQUIRED', '旧模型或未发布的模型，请重新训练')
        with self.locked():
            if generation_id not in self.committed_ids_locked():
                raise GenerationUnavailable('MODEL_RETRAIN_REQUIRED', '模型不再可用，请重新训练')

    def publish(self, schema_revision, schema, targets, write, *, generation_id, expected_token):
        """Stage beside final directory, verify/seal, then make one atomic commit."""
        generation_id = _validate_id(generation_id if generation_id is not None else uuid4().hex)
        schema_revision = _revision(schema_revision)
        if not isinstance(schema, dict):
            raise ValueError('模型训练配置不合法')
        schema_bytes = _encode(schema)
        schema_hash = _digest(schema_bytes)
        targets = _targets(targets)
        with self.locked():
            # Create the versions/control namespace before making the isolated staging directory.
            _sync_directory(self.process_dir)
            _sync_directory(self.versions)

        stage = Path(tempfile.mkdtemp(prefix='.stage-', dir=self.versions))
        try:
            write(stage)
            meta_path = stage / 'model_meta.json'
            meta = _decode(_read(meta_path, _MAX_MODEL_META))
            if not isinstance(meta, dict) or _targets(meta.get('target_cols')) != targets:
                raise ValueError('模型元数据的目标与本次训练不一致')
            if meta.get('training_run_id') not in (None, generation_id):
                raise ValueError('模型元数据的训练代号不一致')
            identity = {'contract_version': CONTRACT_VERSION, 'process_code': self.process_code,
                        'generation_id': generation_id, 'schema_revision': schema_revision,
                        'schema_hash': schema_hash}
            meta.update(training_run_id=generation_id, model_generation=identity)
            meta_path.write_bytes(_encode(meta))
            (stage / _MARKER).write_bytes(_encode({
                **identity, 'schema': _decode(schema_bytes), 'targets': list(targets),
            }))
            manifest = write_trust_manifest(str(stage))
            root, index = verify_ml_artifacts(str(stage))
            self._verify_inventory(root, index, targets)
            for entry in (*index.values(), {'path': stage / TRUST_MANIFEST_NAME}):
                with entry['path'].open('r+b') as handle:
                    os.fsync(handle.fileno())
            if (stage / 'clusters').is_dir():
                _sync_directory(stage / 'clusters')
            _sync_directory(stage)
            manifest_hash = _digest(_encode(manifest))
            if _digest(_read(stage / TRUST_MANIFEST_NAME, _MAX_RECORD)) != manifest_hash:
                raise ValueError('生成的模型清单摘要不一致')

            final_dir = self.versions / generation_id
            with self.locked():
                raw = self._raw_locked()
                actual_token = _digest(raw) if raw is not None else None
                if actual_token != expected_token:
                    raise GenerationUnavailable('MODEL_PUBLICATION_SUPERSEDED',
                                                '训练期间另有训练发布或清空，请重新开始训练')
                state = self._next_state_locked(raw)
                if generation_id in state['committed'] or os.path.lexists(final_dir):
                    raise GenerationUnavailable('MODEL_GENERATION_EXISTS', '同一训练版本不能覆盖')
                _replace(stage, final_dir)
                _sync_directory(self.versions)
                state['committed'][generation_id] = manifest_hash
                state.update(active=generation_id, epoch=uuid4().hex)
                self._set_state_locked(state)
            # The trusted loader canonicalizes its root (including Windows 8.3
            # temp aliases). Return the same identity after the sibling rename,
            # without resolving an unverified caller-supplied directory.
            return Generation(root.parent / generation_id, generation_id, schema_revision, schema_hash, targets)
        finally:
            # Only remove the private staging directory we created. A complete
            # uncommitted directory cannot be loaded and is left for inspection.
            if stage.is_dir():
                shutil.rmtree(stage)

    @staticmethod
    def _verify_inventory(root, index, targets):
        actual = set()
        for entry in root.iterdir():
            if entry.name == 'clusters':
                _regular_directory(entry)
                for model in entry.iterdir():
                    rel = f'clusters/{model.name}'
                    if rel not in index:
                        raise ValueError('模型代含未登记的工况工件')
                    actual.add(rel)
            elif entry.name != TRUST_MANIFEST_NAME:
                if entry.name not in index:
                    raise ValueError('模型代含未登记的工件')
                actual.add(entry.name)
        if actual != set(index):
            raise ValueError('模型代工件清单不完整')
        expected = {_MARKER, 'model_meta.json', 'feature_scaler.pkl'}
        primary = {f'xgb_model_{target}.pkl' for target in targets}
        expected.update(primary)
        if not expected <= set(index) or any(index[p]['size'] == 0 for p in expected):
            raise ValueError('模型代缺少必需工件或工件为空')
        known = expected | {'ood_detector.pkl'}
        for target in targets:
            lower, upper = (f'xgb_model_{target}{suffix}.pkl' for suffix in ('_q10', '_q90'))
            if (lower in index) != (upper in index):
                raise ValueError('模型分位工件必须成对')
            known.update((lower, upper))
        for rel, entry in index.items():
            if entry['size'] == 0:
                raise ValueError('模型代工件为空')
            if rel in known:
                continue
            cluster = re.fullmatch(r'clusters/c\d+_(.+)\.pkl', rel)
            if not cluster or cluster[1] not in targets:
                raise ValueError('模型代含未声明目标或多余工件')

    def _load_locked(self, state, generation_id, schema_revision, schema):
        generation_id = _validate_id(generation_id)
        directory = self.versions / generation_id
        digest = state['committed'].get(generation_id)
        if digest is None:
            if os.path.lexists(directory):
                raise GenerationUnavailable('MODEL_RETRAIN_REQUIRED',
                                            '模型版本未发布或为旧格式，请重新训练')
            raise GenerationUnavailable('MODEL_GENERATION_NOT_FOUND', '模型版本不存在')
        try:
            _regular_directory(directory)
            if _digest(_read(directory / TRUST_MANIFEST_NAME, _MAX_RECORD)) != digest:
                raise ValueError('已发布模型清单摘要不匹配')
            root, index = verify_ml_artifacts(str(directory))
            if _MARKER not in index or 'model_meta.json' not in index:
                raise ValueError('模型代标记或元数据缺失')
            marker = _decode(_read(root / _MARKER, _MAX_RECORD))
            required_revision = _revision(marker['schema_revision'])
            required_hash = _digest(_encode(marker['schema']))
            identity = {'contract_version': CONTRACT_VERSION, 'process_code': self.process_code,
                        'generation_id': generation_id, 'schema_revision': required_revision,
                        'schema_hash': required_hash}
            if not isinstance(marker['schema'], dict) or any(marker.get(k) != v for k, v in identity.items()):
                raise ValueError('模型代身份或训练配置指纹不匹配')
            if schema_revision is not None and _revision(schema_revision) != required_revision:
                raise ValueError('模型训练配置修订号不匹配')
            if schema is not None and _digest(_encode(schema)) != required_hash:
                raise ValueError('模型训练配置指纹不匹配')
            targets = _targets(marker['targets'])
            self._verify_inventory(root, index, targets)
            meta = _decode(_read(root / 'model_meta.json', _MAX_MODEL_META))
            if (meta.get('training_run_id') != generation_id or meta.get('model_generation') != identity
                    or _targets(meta.get('target_cols')) != targets):
                raise ValueError('模型元数据的训练身份或目标不匹配')
            return Generation(root, generation_id, required_revision, required_hash, targets)
        except (AttributeError, KeyError, OSError, RuntimeError, TypeError, ValueError) as exc:
            raise GenerationUnavailable('MODEL_RETRAIN_REQUIRED',
                                        '模型代损坏或训练配置不匹配，请重新训练') from exc

    @contextmanager
    def open_current(self, schema_revision=None, schema=None):
        """Pin the active generation until its complete in-memory load is finished."""
        if not os.path.lexists(self.control):
            yield self._empty_or_legacy()
            return
        with self.locked():
            raw = self._raw_locked()
            if raw is None:
                yield self._empty_or_legacy()
                return
            state = self._state_locked(raw)
            active = state['active']
            yield self._load_locked(state, active, schema_revision, schema) if active else None

    def _empty_or_legacy(self):
        if (os.path.lexists(self.process_dir / 'model_meta.json')
                or os.path.lexists(self.process_dir / 'feature_scaler.pkl')
                or any(self.process_dir.glob('xgb_model_*.pkl'))):
            raise GenerationUnavailable('MODEL_RETRAIN_REQUIRED', '旧模型格式不受支持，请重新训练')
        return None

    @contextmanager
    def open_version(self, generation_id, schema_revision=None, schema=None):
        """Pin an explicitly committed archived version; never fall back to current."""
        generation_id = _validate_id(generation_id)
        if not os.path.lexists(self.control):
            code = ('MODEL_RETRAIN_REQUIRED' if os.path.lexists(self.versions / generation_id)
                    else 'MODEL_GENERATION_NOT_FOUND')
            raise GenerationUnavailable(code, '未找到已发布模型；旧模型需重新训练')
        with self.locked():
            yield self._load_locked(self._state_locked(), generation_id, schema_revision, schema)

    def current(self, schema_revision=None, schema=None):
        with self.open_current(schema_revision, schema) as generation:
            return generation

    def load(self, generation_id, schema_revision=None, schema=None):
        with self.open_version(generation_id, schema_revision, schema) as generation:
            return generation
