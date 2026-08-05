"""V6.3 S2：恶意 pickle、未知扩展和清单篡改必须在反序列化前 fail closed。"""
import hashlib
import json
import os
import pickle
import shutil
import stat
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "ml"))
from engines.safe_artifact_loader import safe_joblib_load, verify_ml_artifacts  # noqa: E402


class Evil:
    def __reduce__(self):
        return (os.system, (f'echo S2_PWNED > "{MARKER}"',))


with tempfile.TemporaryDirectory(prefix="cogni-v63-s2-ml-") as tmp:
    root = Path(tmp)
    evil_path = root / "xgb_model_evil.pkl"
    MARKER = root / "pwned.txt"
    with evil_path.open("wb") as handle:
        pickle.dump(Evil(), handle)

    digest = hashlib.sha256(evil_path.read_bytes()).hexdigest()
    manifest = {
        "schema": "cognig.ml.artifact-trust.v1",
        "version": 1,
        "generated_at": "2026-08-04T00:00:00.000Z",
        "files": [{"rel_path": evil_path.name, "size": evil_path.stat().st_size, "sha256": digest}],
    }
    (root / "cognig-ml-trust-manifest.v1.json").write_text(json.dumps(manifest), encoding="utf-8")
    try:
        safe_joblib_load(str(evil_path), str(root), "model")
        raise AssertionError("恶意 pickle 意外成功加载")
    except RuntimeError as exc:
        assert "白名单" in str(exc) or "加载失败" in str(exc)
    assert not MARKER.exists(), "恶意 pickle 不得执行 os.system"

    # 未知扩展不得进入受信清单；不能用“签名过”绕过工件类型白名单。
    bad = root / "payload.exe"
    bad.write_bytes(b"not a model")
    bad_manifest = dict(manifest)
    bad_manifest["files"] = [{"rel_path": bad.name, "size": bad.stat().st_size, "sha256": hashlib.sha256(bad.read_bytes()).hexdigest()}]
    (root / "cognig-ml-trust-manifest.v1.json").write_text(json.dumps(bad_manifest), encoding="utf-8")
    try:
        verify_ml_artifacts(str(root))
        raise AssertionError("未知扩展意外通过 ML 信任清单")
    except RuntimeError as exc:
        assert "白名单" in str(exc)

print("V6.3 S2 safe artifact loader regression passed")


def _build_stack_global_pickle(module: str, name: str) -> bytes:
    """手工构造 protocol>=4 的 STACK_GLOBAL 载荷：不经过 pickle.dump 的
    save_global 逻辑（那会正常写出真实的 __module__/__qualname__），
    而是直接拼 opcode，模拟攻击者能完全控制 (module, name) 两个字符串的场景。
    module/name 都必须 <=255 字节，测试用例足够短。
    """
    out = bytearray()
    out += pickle.PROTO + bytes([4])

    def push_str(s: str) -> bytes:
        raw = s.encode("utf-8")
        assert len(raw) < 256
        return pickle.SHORT_BINUNICODE + bytes([len(raw)]) + raw

    out += push_str(module)
    out += push_str(name)
    out += pickle.STACK_GLOBAL
    out += pickle.STOP
    return bytes(out)


def _assert_dotted_chain_rejected(root: Path, module: str, name: str, marker: Path) -> None:
    """构造一条点号属性链载荷（STACK_GLOBAL 穿透白名单模块借道危险对象），
    断言 safe_joblib_load 拒绝加载且不产生任何副作用文件。载荷本身不含
    REDUCE/调用步骤——find_class 必须在对象被解析出来的那一刻就拒绝，
    根本不会走到"调用它"这一步，所以不需要真的执行命令也能验证漏洞已堵死。
    """
    payload_path = root / f"xgb_model_chain_{abs(hash((module, name)))}.pkl"
    payload = _build_stack_global_pickle(module, name)
    payload_path.write_bytes(payload)

    digest = hashlib.sha256(payload).hexdigest()
    chain_manifest = {
        "schema": "cognig.ml.artifact-trust.v1",
        "version": 1,
        "generated_at": "2026-08-04T00:00:00.000Z",
        "files": [{"rel_path": payload_path.name, "size": len(payload), "sha256": digest}],
    }
    (root / "cognig-ml-trust-manifest.v1.json").write_text(json.dumps(chain_manifest), encoding="utf-8")

    try:
        safe_joblib_load(str(payload_path), str(root), "model")
        raise AssertionError(f"点号属性链载荷意外加载成功: module={module} name={name}")
    except RuntimeError as exc:
        assert "白名单" in str(exc) or "加载失败" in str(exc) or "归属" in str(exc), str(exc)
    assert not marker.exists(), f"点号属性链载荷不得产生任何副作用: module={module} name={name}"
    payload_path.unlink()


with tempfile.TemporaryDirectory(prefix="cogni-v63-s2-ml-chain-") as tmp2:
    root2 = Path(tmp2)
    marker2 = root2 / "pwned_chain.txt"

    # numpy 白名单前缀下，用 name 里的点号属性链穿透到 os.system。
    # （这是本次修复对应的原始实测坐实用例：
    #  _is_allowed_global('numpy', '_distributor_init.os.system') 曾经返回 True）
    _assert_dotted_chain_rejected(root2, "numpy", "_distributor_init.os.system", marker2)

    # sklearn 顶层模块自身在 __init__.py 里 import 了 os，同样可以被 name 里的
    # 点号链借道：module="sklearn", name="os.system"。
    _assert_dotted_chain_rejected(root2, "sklearn", "os.system", marker2)

    # scipy 内部（_lib._testutils）同样间接持有 os 模块引用。
    _assert_dotted_chain_rejected(root2, "scipy._lib._testutils", "os.system", marker2)

    # 额外覆盖：module 本身合法、name 的第一段就是危险标识符（builtins 借道）。
    _assert_dotted_chain_rejected(root2, "numpy", "_builtins.exec", marker2)

print("V6.3 S2 dotted STACK_GLOBAL chain rejection passed")


# 正向用例：真实 joblib 保存的 sklearn 模型必须仍能被受限加载器正常加载，
# 证明本次修复没有把合法路径也一并堵死。
with tempfile.TemporaryDirectory(prefix="cogni-v63-s2-ml-positive-") as tmp3:
    import joblib
    from sklearn.linear_model import LinearRegression
    import numpy as np

    root3 = Path(tmp3)
    model = LinearRegression()
    x = np.array([[1.0], [2.0], [3.0], [4.0]])
    y = np.array([2.0, 4.0, 6.0, 8.0])
    model.fit(x, y)

    model_path = root3 / "xgb_model_positive.pkl"
    joblib.dump(model, model_path)

    digest3 = hashlib.sha256(model_path.read_bytes()).hexdigest()
    manifest3 = {
        "schema": "cognig.ml.artifact-trust.v1",
        "version": 1,
        "generated_at": "2026-08-04T00:00:00.000Z",
        "files": [{
            "rel_path": model_path.name,
            "size": model_path.stat().st_size,
            "sha256": digest3,
        }],
    }
    (root3 / "cognig-ml-trust-manifest.v1.json").write_text(json.dumps(manifest3), encoding="utf-8")

    loaded_model = safe_joblib_load(str(model_path), str(root3), "model")
    prediction = loaded_model.predict(np.array([[5.0]]))
    assert abs(float(prediction[0]) - 10.0) < 1e-6, f"合法工件加载后预测值异常: {prediction}"

print("V6.3 S2 legitimate joblib artifact still loads correctly")


# 产品未登记的 sklearn 模型即使具备 predict，也不得靠 sklearn 模块前缀和
# duck typing 混入。该夹具只训练/序列化普通 KNN，无任何副作用。
with tempfile.TemporaryDirectory(prefix="cogni-v63-s2-ml-unregistered-") as tmp4:
    from sklearn.neighbors import KNeighborsRegressor

    root4 = Path(tmp4)
    unknown_model = KNeighborsRegressor(n_neighbors=1).fit([[1.0], [2.0]], [1.0, 2.0])
    unknown_path = root4 / "xgb_model_unregistered.pkl"
    joblib.dump(unknown_model, unknown_path)
    unknown_manifest = {
        "schema": "cognig.ml.artifact-trust.v1",
        "version": 1,
        "files": [{
            "rel_path": unknown_path.name,
            "size": unknown_path.stat().st_size,
            "sha256": hashlib.sha256(unknown_path.read_bytes()).hexdigest(),
        }],
    }
    (root4 / "cognig-ml-trust-manifest.v1.json").write_text(
        json.dumps(unknown_manifest), encoding="utf-8")
    try:
        safe_joblib_load(str(unknown_path), str(root4), "model")
        raise AssertionError("未登记的 sklearn KNN 模型意外通过显式类型白名单")
    except RuntimeError as exc:
        assert "白名单" in str(exc) or "未登记" in str(exc), str(exc)

print("V6.3 S2 unregistered sklearn model rejected")


# 路径必须使用唯一的规范 POSIX 表示；同一文件的 ./ 别名不能形成重复路径旁路。
with tempfile.TemporaryDirectory(prefix="cogni-v63-s2-ml-paths-") as tmp5:
    root5 = Path(tmp5)
    cluster_dir = root5 / "clusters"
    cluster_dir.mkdir()
    duplicate_path = cluster_dir / "c0_duplicate.pkl"
    duplicate_path.write_bytes(b"not-deserialized")
    duplicate_digest = hashlib.sha256(duplicate_path.read_bytes()).hexdigest()
    duplicate_manifest = {
        "schema": "cognig.ml.artifact-trust.v1",
        "version": 1,
        "files": [
            {"rel_path": "clusters/c0_duplicate.pkl", "size": duplicate_path.stat().st_size,
             "sha256": duplicate_digest},
            {"rel_path": "clusters/./c0_duplicate.pkl", "size": duplicate_path.stat().st_size,
             "sha256": duplicate_digest},
        ],
    }
    (root5 / "cognig-ml-trust-manifest.v1.json").write_text(
        json.dumps(duplicate_manifest), encoding="utf-8")
    try:
        verify_ml_artifacts(str(root5))
        raise AssertionError("同一工件的非规范重复路径意外通过")
    except RuntimeError as exc:
        assert "路径" in str(exc) or "重复" in str(exc), str(exc)

    traversal_manifest = {
        "schema": "cognig.ml.artifact-trust.v1",
        "version": 1,
        "files": [{"rel_path": "../xgb_model_escape.pkl", "size": 0,
                   "sha256": "0" * 64}],
    }
    (root5 / "cognig-ml-trust-manifest.v1.json").write_text(
        json.dumps(traversal_manifest), encoding="utf-8")
    try:
        verify_ml_artifacts(str(root5))
        raise AssertionError("路径穿越条目意外通过")
    except RuntimeError as exc:
        assert "路径" in str(exc) or "白名单" in str(exc), str(exc)

print("V6.3 S2 duplicate/canonical/traversal path checks passed")


# 根目录本身不得通过 junction/symlink 绕过信任目录身份。Windows 使用目录
# junction 动态执行且创建失败即测试失败；其它平台执行等价目录 symlink 反例。
with tempfile.TemporaryDirectory(prefix="cogni-v63-s2-ml-reparse-") as tmp_reparse:
    reparse_parent = Path(tmp_reparse)
    ordinary_root = reparse_parent / "ordinary"
    ordinary_root.mkdir()
    (ordinary_root / "cognig-ml-trust-manifest.v1.json").write_text(json.dumps({
        "schema": "cognig.ml.artifact-trust.v1",
        "version": 1,
        "files": [],
    }), encoding="utf-8")
    verified_root, verified_entries = verify_ml_artifacts(str(ordinary_root))
    assert verified_root == ordinary_root.resolve() and verified_entries == {}, "普通目录正向校验失败"

    linked_root = reparse_parent / "linked-root"
    if os.name == "nt":
        created = subprocess.run(
            ["cmd", "/c", "mklink", "/J", str(linked_root), str(ordinary_root)],
            capture_output=True, text=True, encoding="utf-8", errors="replace", check=False)
        assert created.returncode == 0 and linked_root.exists(), \
            f"Windows junction 动态夹具创建失败: {created.stdout} {created.stderr}"
        junction_attributes = getattr(linked_root.lstat(), "st_file_attributes", 0)
        assert junction_attributes & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400), \
            "Windows 动态夹具未带 FILE_ATTRIBUTE_REPARSE_POINT"
    else:
        linked_root.symlink_to(ordinary_root, target_is_directory=True)
    try:
        try:
            verify_ml_artifacts(str(linked_root))
            raise AssertionError("junction/symlink 根目录意外通过信任校验")
        except RuntimeError as exc:
            assert "reparse point" in str(exc) or "符号链接" in str(exc), str(exc)
    finally:
        if linked_root.exists() or linked_root.is_symlink():
            linked_root.rmdir() if os.name == "nt" else linked_root.unlink()

print("V6.3 S2 ordinary root accepted and reparse root rejected")


# schema 版本、数量、总体积与逐文件哈希均在反序列化前 fail closed。
with tempfile.TemporaryDirectory(prefix="cogni-v63-s2-ml-limits-") as tmp_limits:
    limits_root = Path(tmp_limits)
    limits_manifest_path = limits_root / "cognig-ml-trust-manifest.v1.json"
    base_limits_manifest = {"schema": "cognig.ml.artifact-trust.v1", "version": 1, "files": []}

    cases = [
        ({**base_limits_manifest, "version": 2}, "schema"),
        ({**base_limits_manifest, "files": [{}] * 5001}, "files"),
        ({**base_limits_manifest, "files": [
            {"rel_path": "xgb_model_large_a.pkl", "size": 3 * 1024**3, "sha256": "0" * 64},
            {"rel_path": "xgb_model_large_b.pkl", "size": 3 * 1024**3, "sha256": "1" * 64},
        ]}, "总体积"),
    ]
    for invalid_manifest, expected_message in cases:
        limits_manifest_path.write_text(json.dumps(invalid_manifest), encoding="utf-8")
        try:
            verify_ml_artifacts(str(limits_root))
            raise AssertionError(f"非法清单意外通过: {expected_message}")
        except RuntimeError as exc:
            assert expected_message in str(exc), str(exc)

    tampered_path = limits_root / "xgb_model_tampered.pkl"
    tampered_path.write_bytes(b"before")
    limits_manifest_path.write_text(json.dumps({
        **base_limits_manifest,
        "files": [{
            "rel_path": tampered_path.name,
            "size": tampered_path.stat().st_size,
            "sha256": hashlib.sha256(tampered_path.read_bytes()).hexdigest(),
        }],
    }), encoding="utf-8")
    tampered_path.write_bytes(b"after!")
    try:
        verify_ml_artifacts(str(limits_root))
        raise AssertionError("逐文件内容篡改意外通过")
    except RuntimeError as exc:
        assert "哈希" in str(exc), str(exc)

print("V6.3 S2 manifest version/count/volume/hash checks passed")


# 当前仓库随附的真实 StandardScaler、IsolationForest 与 XGBoost Booster 必须
# 仍能读取；这比只验证新建 LinearRegression 更直接地覆盖存量兼容性。
existing_root = ROOT / "ml" / "models" / "needle_coke"
existing_files = [
    existing_root / "feature_scaler.pkl",
    existing_root / "ood_detector.pkl",
    existing_root / "xgb_model_prod_light_hc_density_20.pkl",
]
missing_existing = [str(path) for path in existing_files if not path.is_file()]
assert not missing_existing, f"仓库合法 ML 工件缺失，无法验证兼容性: {missing_existing}"
with tempfile.TemporaryDirectory(prefix="cogni-v63-s2-ml-existing-") as tmp6:
    root6 = Path(tmp6)
    entries6 = []
    for source in existing_files:
        target = root6 / source.name
        shutil.copyfile(source, target)
        entries6.append({
            "rel_path": target.name,
            "size": target.stat().st_size,
            "sha256": hashlib.sha256(target.read_bytes()).hexdigest(),
        })
    (root6 / "cognig-ml-trust-manifest.v1.json").write_text(json.dumps({
        "schema": "cognig.ml.artifact-trust.v1",
        "version": 1,
        "files": entries6,
    }), encoding="utf-8")

    existing_scaler = safe_joblib_load(str(root6 / existing_files[0].name), str(root6), "scaler")
    existing_detector = safe_joblib_load(str(root6 / existing_files[1].name), str(root6), "detector")
    existing_model = safe_joblib_load(str(root6 / existing_files[2].name), str(root6), "model")
    assert type(existing_scaler).__name__ == "StandardScaler"
    assert type(existing_detector).__name__ == "IsolationForest"
    assert type(existing_model).__name__ == "Booster"

print("V6.3 S2 current repository joblib artifacts remain compatible")
