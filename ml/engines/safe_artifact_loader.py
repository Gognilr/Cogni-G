"""S2：受限 ML 工件加载器。

joblib.load/pickle.load 会执行 pickle 内嵌的全局调用，不能直接用于恢复包或
其它不受信任目录。本模块只在应用生成的哈希清单通过后，使用严格的全局类白名单
读取现有 joblib 格式；清单缺失、路径/哈希/扩展名不匹配时 fail closed。
"""
import hashlib
import json
import os
import re
import tempfile
import types
from pathlib import Path

TRUST_MANIFEST_NAME = "cognig-ml-trust-manifest.v1.json"
TRUST_MANIFEST_SCHEMA = "cognig.ml.artifact-trust.v1"

_ALLOWED_MODULE_PREFIXES = (
    "builtins",
    "collections",
    "copyreg",
    "math",
    "operator",
    "numpy",
    "scipy",
    "sklearn",
    "xgboost",
    "lightgbm",
    "joblib.numpy_pickle",
)
_BLOCKED_GLOBALS = {
    "eval", "exec", "compile", "__import__", "open", "input", "globals", "locals",
    "getattr", "setattr", "delattr", "system", "popen", "spawn", "call", "check_call",
    "check_output", "run", "loads", "load_module",
}
_ALLOWED_BUILTIN_GLOBALS = {
    "bool", "bytearray", "bytes", "complex", "dict", "enumerate", "filter",
    "float", "frozenset", "int", "len", "list", "map", "max", "min",
    "object", "range", "reversed", "set", "slice", "sorted", "str", "sum",
    "tuple", "type", "zip",
}
# pickle protocol >= 4 的 STACK_GLOBAL 允许 name 是一条以点号分隔的属性链，
# find_class 会用 pickle._getattribute 逐级 getattr 穿透，可以从白名单模块
# （如 numpy）内部"借道"取出其间接 import 的 os/sys/builtins 等危险对象
# （例如 module="numpy", name="_distributor_init.os.system"）。
# 本白名单里没有任何合法工件需要嵌套/点号属性链，因此一律拒绝含点号的 name，
# 从根上堵死这条穿透路径；不做"只挡中间层是 module"的部分放行。
_DANGEROUS_MODULES = {
    "os", "posix", "nt", "subprocess", "sys", "importlib", "builtins",
    "io", "ctypes", "pickle", "pickletools", "shutil", "socket", "code",
    "codecs", "marshal", "runpy", "platform", "webbrowser",
}
_IDENTIFIER_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _is_allowed_artifact_path(relative_path: str) -> bool:
    normalized = relative_path.replace("\\", "/").strip("/")
    if not normalized or normalized.startswith("../") or "/../" in normalized:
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
    root = Path(model_dir).resolve()
    manifest_path = root / TRUST_MANIFEST_NAME
    if not manifest_path.is_file():
        raise RuntimeError(f"ML 信任清单缺失: {manifest_path}")
    try:
        with manifest_path.open("r", encoding="utf-8") as handle:
            manifest = json.load(handle)
    except Exception as exc:
        raise RuntimeError(f"ML 信任清单无法解析: {exc}") from exc
    if not isinstance(manifest, dict) or manifest.get("schema") != TRUST_MANIFEST_SCHEMA:
        raise RuntimeError("ML 信任清单 schema 不受支持")
    entries = manifest.get("files")
    if not isinstance(entries, list) or len(entries) > 5000:
        raise RuntimeError("ML 信任清单 files 非法")
    by_path = {}
    for item in entries:
        if not isinstance(item, dict):
            raise RuntimeError("ML 信任清单条目非法")
        rel = item.get("rel_path")
        size = item.get("size")
        digest = item.get("sha256")
        if not isinstance(rel, str) or not _is_allowed_artifact_path(rel):
            raise RuntimeError(f"ML 工件路径/类型不在白名单内: {rel}")
        if rel in by_path or not isinstance(size, int) or size < 0 or not re.fullmatch(r"[0-9a-f]{64}", str(digest)):
            raise RuntimeError(f"ML 信任清单条目重复或字段非法: {rel}")
        normalized = rel.replace("\\", "/")
        target = (root / Path(normalized)).resolve()
        if root not in target.parents or not target.is_file():
            raise RuntimeError(f"ML 工件不在信任目录内或文件缺失: {rel}")
        if target.stat().st_size != size or _sha256(target) != digest:
            raise RuntimeError(f"ML 工件哈希不匹配: {rel}")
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
    # 逐段核验：即便后面统一拒绝多段 name，这里仍对每一段做黑名单比对，
    # 防止 _BLOCKED_GLOBALS 只做整串比较而漏掉某一段本身就是危险名字。
    segments = name.split(".")
    for seg in segments:
        if not _IDENTIFIER_RE.fullmatch(seg):
            return False
        if seg in _BLOCKED_GLOBALS or seg.lower() in _BLOCKED_GLOBALS:
            return False
    if len(segments) > 1:
        # 本白名单没有任何合法工件依赖点号属性链（嵌套类/子属性）；
        # protocol>=4 的 STACK_GLOBAL 点号穿透正是本函数要堵死的攻击面。
        return False
    if module in _DANGEROUS_MODULES:
        return False
    module_segments = module.split(".")
    for seg in module_segments:
        if not _IDENTIFIER_RE.fullmatch(seg):
            return False
    if module == "builtins":
        return name in _ALLOWED_BUILTIN_GLOBALS
    return any(module == prefix or module.startswith(prefix + ".") for prefix in _ALLOWED_MODULE_PREFIXES)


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
    if home_module is not None:
        top = home_module.split(".", 1)[0]
        if top in _DANGEROUS_MODULES:
            raise RuntimeError(f"pickle 全局对象归属危险模块，拒绝: {module}.{name} -> {home_module}")
        if not any(home_module == prefix or home_module.startswith(prefix + ".") for prefix in _ALLOWED_MODULE_PREFIXES) and home_module != "builtins":
            raise RuntimeError(f"pickle 全局对象归属不在白名单内，拒绝: {module}.{name} -> {home_module}")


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
            value = SafeNumpyUnpickler(str(file_path), handle, mmap_mode=None).load()
    except Exception as exc:
        raise RuntimeError(f"受限 ML 工件加载失败: {relative}: {exc}") from exc

    if artifact_kind == "scaler" and not callable(getattr(value, "transform", None)):
        raise RuntimeError(f"缩放器类型不符合预期: {relative}")
    if artifact_kind in {"model", "detector", "cluster"} and not callable(getattr(value, "predict", None)):
        raise RuntimeError(f"模型类型不符合预期: {relative}")
    return value


def write_trust_manifest(model_dir: str, metadata: dict = None):
    """训练完成后写入清单；写入采用同目录临时文件 + replace，避免半文件。"""
    root = Path(model_dir).resolve()
    root.mkdir(parents=True, exist_ok=True)
    files = []
    for current, dirs, names in os.walk(root, followlinks=False):
        dirs[:] = sorted(d for d in dirs if not os.path.islink(os.path.join(current, d)))
        for name in sorted(names):
            if name == TRUST_MANIFEST_NAME:
                continue
            target = Path(current) / name
            if target.is_symlink() or not target.is_file():
                raise RuntimeError(f"ML 工件不是普通文件: {target}")
            relative = target.relative_to(root).as_posix()
            if not _is_allowed_artifact_path(relative):
                raise RuntimeError(f"ML 工件扩展名/路径不在白名单内: {relative}")
            files.append({"rel_path": relative, "size": target.stat().st_size, "sha256": _sha256(target)})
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
