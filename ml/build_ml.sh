#!/usr/bin/env sh
set -eu

# P0-E：只调用受控发布器。发布器会校验精确 Python/PyInstaller 版本，
# 从 hash lock + wheelhouse 安装到系统临时 venv，并拒绝覆盖既有 staging。
node "$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)/scripts/ml-release-build.js" artifact
