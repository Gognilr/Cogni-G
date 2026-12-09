"""S2：受限 ML 工件加载器。

joblib.load/pickle.load 会执行 pickle 内嵌的全局调用，不能直接用于恢复包或
其它不受信任目录。本模块只在应用生成的哈希清单通过后，使用严格的全局类白名单
读取现有 joblib 格式；清单缺失、路径/哈希/扩展名不匹配时 fail closed。
"""
import hashlib
import json
import os
import re
import stat
import tempfile
import types
from pathlib import Path, PurePosixPath

TRUST_MANIFEST_NAME = "cognig-ml-trust-manifest.v1.json"
TRUST_MANIFEST_SCHEMA = "cognig.ml.artifact-trust.v1"

# V6.8 H10：按 training_run_id 保留的不可覆盖版本目录（<工艺目录>/versions/<run_id>/）。
# 每个版本目录是**独立的信任根**：自带一份清单，只登记自己目录内的文件，路径白名单与
# 加载器零改动（目录内相对路径与工艺目录同形）。工艺目录自己的清单因此不再遍历 versions/ 子树——
# 否则一个旧版本被篡改会让「最近一次训练」的恢复一并 fail-closed，且每次重签都要重哈希全部历史版本。
VERSIONS_DIR_NAME = "versions"


class MlArtifactIntegrityError(RuntimeError):
    """V6.5 R33：单个受信工件与清单不一致。

    仍然是 RuntimeError 的子类——所有既有 `except RuntimeError` 和按消息文本断言的
    调用方/回归夹具行为不变。额外携带 `rel_path` 与 `code`，让上层能区分"哪一个
    文件坏了"，从而对**纯数据缓存**做定向处置，而不必把整个目录一律判死或一律放行。
    这不是放宽：判定仍在这里 fail closed，是否可恢复由调用方按文件语义单独论证。
    """

    def __init__(self, message: str, rel_path: str, code: str):
        super().__init__(message)
        self.rel_path = rel_path
        self.code = code


def integrity_cause(exc):
    """沿 __cause__ 链找出被包装的 MlArtifactIntegrityError；没有则返回 None。"""
    seen = 0
    current = exc
    while current is not None and seen < 8:
        if isinstance(current, MlArtifactIntegrityError):
            return current
        current = getattr(current, "__cause__", None)
        seen += 1
    return None

# 只允许仓库训练路径实际持久化的精确全局对象。禁止按 numpy/sklearn 等整个
# 模块前缀放行：这些包内含大量与模型恢复无关的可调用对象，模块归属正确并不
# 等于对象适合反序列化。新增模型族时必须在这里和 _ALLOWED_RESULT_TYPES 同时登记，
# 并用真实 joblib 正向夹具证明兼容性。
_ALLOWED_GLOBALS = frozenset({
    # pickle/joblib/numpy 的纯重建原语
    ("builtins", "bytearray"),
    ("builtins", "bytes"),
    ("builtins", "complex"),
    ("builtins", "dict"),
    ("builtins", "frozenset"),
    ("builtins", "list"),
    ("builtins", "object"),
    ("builtins", "set"),
    ("builtins", "slice"),
    ("builtins", "tuple"),
    ("collections", "OrderedDict"),
    ("copyreg", "_reconstructor"),
    ("joblib.numpy_pickle", "NumpyArrayWrapper"),
    ("numpy", "dtype"),
    ("numpy", "ndarray"),
    ("numpy.core.multiarray", "_reconstruct"),
    ("numpy.core.multiarray", "scalar"),
    ("numpy._core.multiarray", "_reconstruct"),
    ("numpy._core.multiarray", "scalar"),
    ("numpy.random._pickle", "__bit_generator_ctor"),
    ("numpy.random._pickle", "__randomstate_ctor"),
    # 训练引擎明确支持的顶层模型及其内部持久化类型
    ("sklearn.preprocessing._data", "StandardScaler"),
    ("sklearn.ensemble._iforest", "IsolationForest"),
    ("sklearn.ensemble._forest", "RandomForestRegressor"),
    ("sklearn.cross_decomposition._pls", "PLSRegression"),
    ("sklearn.gaussian_process._gpr", "GaussianProcessRegressor"),
    ("sklearn.gaussian_process.kernels", "ConstantKernel"),
    ("sklearn.gaussian_process.kernels", "Product"),
    ("sklearn.gaussian_process.kernels", "RBF"),
    ("sklearn.gaussian_process.kernels", "Sum"),
    ("sklearn.gaussian_process.kernels", "WhiteKernel"),
    ("sklearn.tree._classes", "DecisionTreeRegressor"),
    ("sklearn.tree._classes", "ExtraTreeRegressor"),
    ("sklearn.tree._tree", "Tree"),
    # 现有兼容回归夹具；产品训练路径不据此开放 sklearn 其它模型族。
    ("sklearn.linear_model._base", "LinearRegression"),
    ("xgboost.core", "Booster"),
    ("xgboost.sklearn", "XGBRegressor"),
    ("lightgbm.basic", "Booster"),
    ("lightgbm.sklearn", "LGBMRegressor"),
})

_ALLOWED_RESULT_TYPES = {
    "scaler": frozenset({("sklearn.preprocessing._data", "StandardScaler")}),
    "detector": frozenset({("sklearn.ensemble._iforest", "IsolationForest")}),
    "model": frozenset({
        ("sklearn.ensemble._forest", "RandomForestRegressor"),
        ("sklearn.cross_decomposition._pls", "PLSRegression"),
        ("sklearn.gaussian_process._gpr", "GaussianProcessRegressor"),
        ("sklearn.linear_model._base", "LinearRegression"),
        ("xgboost.core", "Booster"),
        ("xgboost.sklearn", "XGBRegressor"),
        ("lightgbm.basic", "Booster"),
        ("lightgbm.sklearn", "LGBMRegressor"),
    }),
}
_ALLOWED_RESULT_TYPES["cluster"] = _ALLOWED_RESULT_TYPES["model"]

MAX_MANIFEST_FILES = 5000
MAX_MANIFEST_BYTES = 4 * 1024 * 1024
MAX_ARTIFACT_BYTES = 4 * 1024 * 1024 * 1024
MAX_TOTAL_ARTIFACT_BYTES = 4 * 1024 * 1024 * 1024
_IDENTIFIER_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
_FILE_ATTRIBUTE_REPARSE_POINT = getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400)


def _is_reparse_point(path: Path) -> bool:
    """Windows junction/symlink 等 reparse point 判定；其它平台恒为 False。"""
    if os.name != "nt":
        return False
    try:
        attributes = getattr(path.lstat(), "st_file_attributes", 0)
    except OSError:
        return False
    return bool(attributes & _FILE_ATTRIBUTE_REPARSE_POINT)


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _is_allowed_artifact_path(relative_path: str) -> bool:
    if not isinstance(relative_path, str) or not relative_path or "\\" in relative_path:
        return False
    pure = PurePosixPath(relative_path)
    if pure.is_absolute() or any(part in {"", ".", ".."} for part in pure.parts):
        return False
    normalized = pure.as_posix()
    if normalized != relative_path or ":" in pure.parts[0]:
        return False
    suffix = Path(normalized).suffix.lower()
    if suffix == ".json":
        return True
    if suffix not in {".pkl", ".joblib"}:
        return False
    name = Path(normalized).name
    if name in {"feature_scaler.pkl", "ood_detector.pkl"}:
        return True
    if re.fullmatch(r"xgb_model_.+\.(?:pkl|joblib)", name):
        return True
    if re.fullmatch(r"c\d+_.+\.(?:pkl|joblib)", name) and normalized.startswith("clusters/"):
        return True
    return False


def _load_manifest(model_dir: str):
    raw_root = Path(os.path.abspath(model_dir))
    if raw_root.is_symlink() or _is_reparse_point(raw_root):
        raise RuntimeError(f"ML 信任目录不得是符号链接或 reparse point: {raw_root}")
    root = raw_root.resolve()
    manifest_path = root / TRUST_MANIFEST_NAME
    if not manifest_path.is_file():
        raise RuntimeError(f"ML 信任清单缺失: {manifest_path}")
    if manifest_path.is_symlink() or _is_reparse_point(manifest_path) \
            or manifest_path.stat().st_size > MAX_MANIFEST_BYTES:
        raise RuntimeError("ML 信任清单不是普通文件或体积超过上限")
    try:
        with manifest_path.open("r", encoding="utf-8") as handle:
            manifest = json.load(handle)
    except Exception as exc:
        raise RuntimeError(f"ML 信任清单无法解析: {exc}") from exc
    if not isinstance(manifest, dict) or manifest.get("schema") != TRUST_MANIFEST_SCHEMA or manifest.get("version") != 1:
        raise RuntimeError("ML 信任清单 schema 不受支持")
    entries = manifest.get("files")
    if not isinstance(entries, list) or len(entries) > MAX_MANIFEST_FILES:
        raise RuntimeError("ML 信任清单 files 非法")
    by_path = {}
    pending = []
    seen_paths = set()
    total_size = 0
    for item in entries:
        if not isinstance(item, dict):
            raise RuntimeError("ML 信任清单条目非法")
        rel = item.get("rel_path")
        size = item.get("size")
        digest = item.get("sha256")
        if not isinstance(rel, str) or not _is_allowed_artifact_path(rel):
            raise RuntimeError(f"ML 工件路径/类型不在白名单内: {rel}")
        if rel in seen_paths or not isinstance(size, int) or isinstance(size, bool) or size < 0 \
                or size > MAX_ARTIFACT_BYTES or not re.fullmatch(r"[0-9a-f]{64}", str(digest)):
            raise RuntimeError(f"ML 信任清单条目重复或字段非法: {rel}")
        seen_paths.add(rel)
        total_size += size
        if total_size > MAX_TOTAL_ARTIFACT_BYTES:
            raise RuntimeError("ML 信任清单工件总体积超过上限")
        pending.append((rel, size, digest))

    for rel, size, digest in pending:
        normalized = PurePosixPath(rel).as_posix()
        candidate = root.joinpath(*PurePosixPath(normalized).parts)
        target = candidate.resolve()
        if target != candidate or root not in target.parents or target.is_symlink() \
                or _is_reparse_point(candidate) or _is_reparse_point(target) or not target.is_file():
            raise MlArtifactIntegrityError(
                f"ML 工件不在信任目录内或文件缺失: {rel}", normalized, "ARTIFACT_MISSING_OR_ESCAPED")
        if target.stat().st_size != size or _sha256(target) != digest:
            raise MlArtifactIntegrityError(
                f"ML 工件哈希不匹配: {rel}", normalized, "ARTIFACT_HASH_MISMATCH")
        by_path[normalized] = {"path": target, "size": size, "sha256": digest}
    return root, by_path


def verify_ml_artifacts(model_dir: str):
    """校验一个工艺模型目录的清单和全部文件；返回已校验索引。"""
    return _load_manifest(model_dir)


def _is_allowed_global(module: str, name: str) -> bool:
    if not isinstance(module, str) or not isinstance(name, str):
        return False
    if not module or not name:
        return False
    segments = name.split(".")
    for seg in segments:
        if not _IDENTIFIER_RE.fullmatch(seg):
            return False
    if len(segments) > 1:
        return False
    module_segments = module.split(".")
    for seg in module_segments:
        if not _IDENTIFIER_RE.fullmatch(seg):
            return False
    return (module, name) in _ALLOWED_GLOBALS


def _verify_resolved_global(module: str, name: str, obj) -> None:
    """对 super().find_class() 的返回结果做二次核验，防止白名单判断和
    实际解析结果之间存在任何未预料的偏差（例如 __getattr__ 钩子、
    描述符或 C 扩展在取属性时产生的旁路对象）。"""
    home_module = getattr(obj, "__module__", None)
    if home_module is None:
        self_obj = getattr(obj, "__self__", None)
        if isinstance(self_obj, types.ModuleType):
            home_module = self_obj.__name__
        elif self_obj is not None:
            home_module = getattr(type(self_obj), "__module__", None)
    if isinstance(obj, types.ModuleType):
        raise RuntimeError(f"pickle 全局对象解析为模块本身，拒绝: {module}.{name}")
    if home_module is not None and home_module != module:
        # numpy 2 将 numpy.core 的对象归属规范化为 numpy._core；两者已分别精确登记。
        aliases = {"numpy.core.multiarray", "numpy._core.multiarray"}
        if {home_module, module} != aliases:
            raise RuntimeError(f"pickle 全局对象归属与登记不一致，拒绝: {module}.{name} -> {home_module}")


def _verify_result_type(value, artifact_kind: str, relative: str) -> None:
    allowed = _ALLOWED_RESULT_TYPES.get(artifact_kind)
    if allowed is None:
        raise RuntimeError(f"未知 ML 工件用途: {artifact_kind}")
    actual = (type(value).__module__, type(value).__name__)
    if actual not in allowed:
        raise RuntimeError(f"ML 工件顶层类型未登记: {relative}: {actual[0]}.{actual[1]}")


def safe_joblib_load(path: str, model_dir: str = None, artifact_kind: str = "model"):
    """在清单完整校验后，用受限 NumpyUnpickler 载入一个 joblib 工件。"""
    import joblib.numpy_pickle as numpy_pickle

    file_path = Path(path).resolve()
    root, entries = _load_manifest(model_dir or str(file_path.parent))
    try:
        relative = file_path.relative_to(root).as_posix()
    except ValueError as exc:
        raise RuntimeError(f"ML 工件越过信任目录边界: {path}") from exc
    entry = entries.get(relative)
    if entry is None:
        raise RuntimeError(f"ML 工件不在信任清单内: {relative}")
    if file_path.suffix.lower() not in {".pkl", ".joblib"}:
        raise RuntimeError(f"不是允许反序列化的 joblib 工件: {relative}")

    class SafeNumpyUnpickler(numpy_pickle.NumpyUnpickler):
        def find_class(self, module, name):
            if not _is_allowed_global(module, name):
                raise RuntimeError(f"pickle 全局对象不在白名单内: {module}.{name}")
            obj = super().find_class(module, name)
            _verify_resolved_global(module, name, obj)
            return obj

    try:
        with file_path.open("rb") as handle:
            # 对即将反序列化的同一个打开句柄再次核验，避免清单预检与打开文件之间
            # 的替换窗口；哈希完成后 rewind，再由 NumpyUnpickler 消费同一对象。
            stat = os.fstat(handle.fileno())
            if stat.st_size != entry["size"]:
                raise RuntimeError("打开后的 ML 工件体积与清单不一致")
            digest = hashlib.sha256()
            for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                digest.update(chunk)
            if digest.hexdigest() != entry["sha256"]:
                raise RuntimeError("打开后的 ML 工件哈希与清单不一致")
            handle.seek(0)
            value = SafeNumpyUnpickler(str(file_path), handle, mmap_mode=None).load()
    except Exception as exc:
        raise RuntimeError(f"受限 ML 工件加载失败: {relative}: {exc}") from exc

    _verify_result_type(value, artifact_kind, relative)
    return value


def atomic_write_json(path: str, payload, indent=None) -> None:
    """V6.5 R33：纯数据 JSON 工件的原子落盘（同目录临时文件 + fsync + os.replace）。

    直接 `open(path,'w')` 会先把正式名截断为 0 字节再逐块写入；进程在这中间被杀，
    磁盘上就留下一个"半个文件顶着正式名"的状态，而清单里登记的仍是完整文件的
    sha256。原子替换保证任一时刻正式名下要么是旧内容、要么是新内容，绝不是半份。

    注意：临时文件落在同目录（跨盘 rename 不是原子操作），其文件名不在
    `_is_allowed_artifact_path` 白名单内，因此调用方必须与 `write_trust_manifest`
    互斥（training 侧用 `_artifact_lock` 串行化），否则并发的重签会撞见它并报错。
    """
    target = Path(os.path.abspath(path))
    target.parent.mkdir(parents=True, exist_ok=True)
    from engines.training_contract import finite_json
    encoded = json.dumps(finite_json(payload), ensure_ascii=False, indent=indent, allow_nan=False)
    fd, temp_name = tempfile.mkstemp(prefix=target.name + ".", suffix=".tmp", dir=str(target.parent), text=True)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(encoded)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp_name, target)
    finally:
        if os.path.exists(temp_name):
            os.unlink(temp_name)


def write_trust_manifest(model_dir: str, metadata: dict = None):
    """训练完成后写入清单；写入采用同目录临时文件 + replace，避免半文件。"""
    raw_root = Path(os.path.abspath(model_dir))
    if raw_root.is_symlink() or _is_reparse_point(raw_root):
        raise RuntimeError(f"ML 信任目录不得是符号链接或 reparse point: {raw_root}")
    raw_root.mkdir(parents=True, exist_ok=True)
    root = raw_root.resolve()
    files = []
    total_size = 0
    for current, dirs, names in os.walk(root, followlinks=False):
        reparse_dirs = [d for d in dirs if Path(current, d).is_symlink() or _is_reparse_point(Path(current, d))]
        if reparse_dirs:
            raise RuntimeError(f"ML 工件目录包含符号链接或 reparse point: {reparse_dirs[0]}")
        if Path(current) == root:
            # V6.8 H10：版本目录各自是独立信任根，不计入工艺目录清单（上面的 reparse 检查已覆盖它本身）。
            dirs[:] = [d for d in dirs if d != VERSIONS_DIR_NAME]
        dirs[:] = sorted(dirs)
        for name in sorted(names):
            if name == TRUST_MANIFEST_NAME:
                continue
            target = Path(current) / name
            if target.is_symlink() or _is_reparse_point(target) or not target.is_file():
                raise RuntimeError(f"ML 工件不是普通文件: {target}")
            relative = target.relative_to(root).as_posix()
            if not _is_allowed_artifact_path(relative):
                raise RuntimeError(f"ML 工件扩展名/路径不在白名单内: {relative}")
            size = target.stat().st_size
            if size > MAX_ARTIFACT_BYTES:
                raise RuntimeError(f"ML 工件体积超过上限: {relative}")
            files.append({"rel_path": relative, "size": size, "sha256": _sha256(target)})
            total_size += size
            if len(files) > MAX_MANIFEST_FILES or total_size > MAX_TOTAL_ARTIFACT_BYTES:
                raise RuntimeError("ML 工件数量或总体积超过上限")
    manifest = {
        "schema": TRUST_MANIFEST_SCHEMA,
        "version": 1,
        "generated_at": __import__("datetime").datetime.now(__import__("datetime").timezone.utc).isoformat(),
        "files": files,
    }
    if isinstance(metadata, dict):
        manifest["backup_id"] = metadata.get("backup_id")
        manifest["manifest_hash"] = metadata.get("manifest_hash")
    encoded = json.dumps(manifest, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    fd, temp_name = tempfile.mkstemp(prefix=TRUST_MANIFEST_NAME + ".", dir=str(root), text=True)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(encoded)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp_name, root / TRUST_MANIFEST_NAME)
    finally:
        if os.path.exists(temp_name):
            os.unlink(temp_name)
    return manifest
