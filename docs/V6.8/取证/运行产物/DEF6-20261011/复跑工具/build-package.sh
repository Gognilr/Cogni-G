#!/usr/bin/env bash
set -u
cd /e/GitHub/Cogni-G || exit 90
out='/e/GitHub/Cogni-G/docs/V6.8/取证/运行产物/DEF6-20261011'
env -u NODE_ENV node /e/CogniG-scratch/def6-20261011/prepare-package.cjs > "$out/package-prepare.log" 2>&1
code=$?; printf '%s\n' "$code" > "$out/package-prepare.exit"
if [ "$code" -ne 0 ]; then exit "$code"; fi
env -u NODE_ENV node scripts/prepare-fieldtest-ml-staging.js 'E:/CogniG-scratch/fieldtest-staging-20261011-def6' > "$out/ml-staging.log" 2>&1
code=$?; printf '%s\n' "$code" > "$out/ml-staging.exit"
if [ "$code" -ne 0 ]; then exit "$code"; fi
env -u NODE_ENV npm run build > "$out/build-package.log" 2>&1
code=$?; printf '%s\n' "$code" > "$out/build-package.exit"
if [ "$code" -ne 0 ]; then exit "$code"; fi
epoch=$(git show -s --format=%ct HEAD) || exit 92
env -u NODE_ENV COGNIG_FIELD_TEST_BUILD=1 COGNIG_FIELD_TEST_STAGING='E:/CogniG-scratch/fieldtest-staging-20261011-def6' COGNIG_FIELD_TEST_EPOCH="$epoch" COGNIG_FIELD_TEST_SEED_DB='E:/CogniG-scratch/fieldtest-seed-20261011-def6' node node_modules/electron-builder/out/cli/cli.js --win --config 'E:/CogniG-scratch/def6-20261011/fieldtest-config.cjs' > "$out/electron-builder.log" 2>&1
code=$?; printf '%s\n' "$code" > "$out/electron-builder.exit"
exit "$code"
