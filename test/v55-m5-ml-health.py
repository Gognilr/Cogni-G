"""V5.5 M5：以临时模型目录启动真实 ML HTTP 服务并验证健康端点。

不训练、不写仓库 ml/models；无论成功或失败均终止子进程并删除临时目录。
运行：ml/.venv/Scripts/python.exe test/v55-m5-ml-health.py
"""
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
ML_ROOT = REPO_ROOT / 'ml'
PYTHON = REPO_ROOT / 'ml' / '.venv' / 'Scripts' / 'python.exe'


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]


with tempfile.TemporaryDirectory(prefix='cogni-g-v55-online-') as temporary_dir:
    port = free_port()
    environment = os.environ.copy()
    environment.update({
        'ML_MODEL_DIR': str(Path(temporary_dir) / 'models'),
        'ML_PORT': str(port),
        'ML_AUTH_TOKEN': '',
    })
    environment.pop('ML_PARENT_PID', None)
    process = subprocess.Popen(
        [str(PYTHON), 'server.py'], cwd=str(ML_ROOT), env=environment,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    try:
        deadline = time.time() + 35
        payload = None
        while time.time() < deadline:
            try:
                with urllib.request.urlopen(f'http://127.0.0.1:{port}/health', timeout=2) as response:
                    payload = json.loads(response.read().decode('utf-8'))
                break
            except Exception:
                if process.poll() is not None:
                    raise RuntimeError(f'ML 服务提前退出，exit={process.returncode}')
                time.sleep(0.25)
        assert payload and payload.get('status') == 'ok', '临时 ML 服务健康端点未就绪'
        assert payload.get('model_loaded') is False, '空临时目录不应加载仓库模型'
        assert Path(environment['ML_MODEL_DIR']).is_dir(), 'ML 服务必须仅初始化临时模型目录'
        print(f'V5.5 M5 temporary ML health PASS (port={port})')
    finally:
        process.terminate()
        try:
            process.wait(timeout=8)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=8)
