"""Probe a staged ml_server with an exact child PID and emit stable capabilities JSON."""

from __future__ import annotations

import json
import os
import secrets
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request


def fail(message: str) -> None:
    raise RuntimeError(message)


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def main() -> None:
    if len(sys.argv) != 4:
        fail("usage: probe-ml-artifact.py <executable> <model-dir> <output>")
    executable, model_dir, output = map(os.path.abspath, sys.argv[1:])
    if not os.path.isfile(executable):
        fail(f"ML executable missing: {executable}")
    if not os.path.isdir(model_dir):
        fail(f"ML model directory missing: {model_dir}")
    if os.path.exists(output):
        fail(f"capabilities output already exists: {output}")

    port = free_port()
    token = secrets.token_hex(32)
    environment = os.environ.copy()
    environment.update({
        "ML_PORT": str(port),
        "ML_AUTH_TOKEN": token,
        "ML_MODEL_DIR": model_dir,
        "ML_PARENT_PID": str(os.getpid()),
        "PYTHONUTF8": "1",
    })
    process = subprocess.Popen(
        [executable],
        cwd=os.path.dirname(executable),
        env=environment,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
    )
    try:
        deadline = time.monotonic() + 180.0
        last_error = "not started"
        body = b"{}"
        while time.monotonic() < deadline:
            if process.poll() is not None:
                fail(f"staged ML process exited before health probe: {process.returncode}")
            request = urllib.request.Request(
                f"http://127.0.0.1:{port}/health",
                data=b"{}",
                method="POST",
                headers={"Content-Type": "application/json", "X-ML-Token": token},
            )
            try:
                with urllib.request.urlopen(request, timeout=5) as response:
                    body = response.read()
                    if response.status == 200:
                        break
                    last_error = f"HTTP {response.status}"
            except (OSError, urllib.error.URLError) as error:
                last_error = str(error)
            time.sleep(0.5)
        else:
            fail(f"staged ML health timeout: {last_error}")

        health = json.loads(body.decode("utf-8"))
        capabilities = health.get("capabilities")
        if not isinstance(capabilities, dict):
            fail("staged ML health response has no capabilities object")
        evidence = {
            "schema_version": 1,
            "probe": "staged-ml-server",
            "reachable": True,
            "ml_version": health.get("version"),
            "model_loaded": bool(health.get("model_loaded")),
            "capabilities": capabilities,
        }
        with open(output, "x", encoding="utf-8", newline="\n") as stream:
            json.dump(evidence, stream, ensure_ascii=False, sort_keys=True, indent=2)
            stream.write("\n")
    finally:
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=10)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"[probe-ml-artifact] {error}", file=sys.stderr)
        raise SystemExit(1)
