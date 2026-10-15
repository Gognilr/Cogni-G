#!/usr/bin/env bash
set -u
cd /e/GitHub/Cogni-G || exit 90
out='/e/GitHub/Cogni-G/docs/V6.8/取证/运行产物/DEF6-20261011'
epoch=$(git show -s --format=%ct HEAD) || exit 92
env -u NODE_ENV COGNIG_FIELD_TEST_BUILD=1 COGNIG_FIELD_TEST_STAGING='E:/CogniG-scratch/fieldtest-staging-20261011-def6' COGNIG_FIELD_TEST_EPOCH="$epoch" COGNIG_FIELD_TEST_SEED_DB='E:/CogniG-scratch/fieldtest-seed-20261011-def6' node node_modules/electron-builder/out/cli/cli.js --win --config 'E:/CogniG-scratch/def6-20261011/fieldtest-config.cjs' > "$out/electron-builder.log" 2>&1
code=$?; printf '%s\n' "$code" > "$out/electron-builder.exit"
[ "$code" -eq 0 ] || exit "$code"
env -u NODE_ENV node /e/CogniG-scratch/def6-20261011/verify-package.cjs > "$out/package-validation.log" 2>&1
code=$?; printf '%s\n' "$code" > "$out/package-validation.exit"
[ "$code" -eq 0 ] || exit "$code"
bash /e/CogniG-scratch/def6-20261011/after-package.sh
exit $?
