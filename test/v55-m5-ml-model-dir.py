"""V5.5 M5 独立回归：ML_MODEL_DIR 只改变当前 ML 进程的工件根目录。

运行方式（从仓库根目录）：
  ml/.venv/Scripts/python.exe test/v55-m5-ml-model-dir.py
该脚本不启动 ML 服务、不训练模型，也不会在默认 ml/models 中写入模型文件。
"""
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[1]
ML_ROOT = REPO_ROOT / 'ml'
PROBE = (
    "import json; from engines.common import ML_MODEL_DIR; "
    "print(json.dumps({'model_dir': ML_MODEL_DIR}))"
)


def probe(model_dir=None):
    env = os.environ.copy()
    if model_dir is None:
        env.pop('ML_MODEL_DIR', None)
    else:
        env['ML_MODEL_DIR'] = str(model_dir)
    result = subprocess.run(
        [sys.executable, '-c', PROBE], cwd=str(ML_ROOT), env=env,
        check=True, capture_output=True, text=True,
    )
    return Path(json.loads(result.stdout)['model_dir'])


with tempfile.TemporaryDirectory(prefix='cogni-g-ml-test-') as temporary_dir:
    isolated_dir = Path(temporary_dir) / 'artifacts'
    actual_isolated_dir = probe(isolated_dir)
    assert isolated_dir.is_dir(), '配置目录必须由 ML 进程初始化创建'
    # Windows 可能把长路径规范化为 8.3 短路径，samefile 才是稳定的物理目录判定。
    assert os.path.samefile(actual_isolated_dir, isolated_dir)

expected_default = (ML_ROOT / 'models').resolve()
assert os.path.samefile(probe(), expected_default), '未设置 ML_MODEL_DIR 时必须保持历史默认目录'
print('V5.5 M5 ML_MODEL_DIR isolation PASS')
