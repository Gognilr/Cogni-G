"""V6.3 S2：恶意 pickle、未知扩展和清单篡改必须在反序列化前 fail closed。"""
import hashlib
import json
import os
import pickle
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
