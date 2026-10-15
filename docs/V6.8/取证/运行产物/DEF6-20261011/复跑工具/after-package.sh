#!/usr/bin/env bash
set -u
cd /e/GitHub/Cogni-G || exit 90
out='/e/GitHub/Cogni-G/docs/V6.8/取证/运行产物/DEF6-20261011'
pwsh.exe -NoProfile -ExecutionPolicy Bypass -File 'E:/CogniG-scratch/def6-20261011/install.ps1' > "$out/install.log" 2>&1
code=$?; printf '%s\n' "$code" > "$out/install-runner.exit"
[ "$code" -eq 0 ] || exit "$code"
env -u NODE_ENV node /e/CogniG-scratch/def6-20261011/run-installed.cjs > "$out/installed-startup-runner.log" 2>&1
code=$?; printf '%s\n' "$code" > "$out/installed-startup-runner.exit"
exit "$code"
