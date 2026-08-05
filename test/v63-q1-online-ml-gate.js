'use strict';

const assert = require('assert');
const childProcess = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runTests = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const onlineRunner = fs.readFileSync(path.join(root, 'test', 'v57-q1-isolated-ml-e2e.js'), 'utf8');
const nightly = fs.readFileSync(path.join(root, '.github', 'workflows', 'ci-nightly.yml'), 'utf8');

assert.match(runTests, /COGNIG_REQUIRE_ONLINE_ML\s*===\s*'1'/,
  '主回归必须提供显式在线模式，且默认离线语义保持不变');
assert.match(runTests, /ML_REQUIRED_BUT_OFFLINE/,
  '显式在线模式不得把 ml_server 离线继续记作普通 skip');

assert.match(onlineRunner, /cognig-online-ml-gate-v1/,
  '在线运行器必须输出版本化结构化门证据');
assert.match(onlineRunner, /writeGateEvidence\('BLOCKED',\s*'NO_GO'/,
  'ML 启动或健康失败必须有 BLOCKED 状态');
assert.match(onlineRunner, /writeGateEvidence\('BLOCKED',\s*'NO_GO'/,
  'ML 门阻断必须明确记录 NO_GO');
assert.match(onlineRunner, /writeGateEvidence\('FAILED',\s*'NO_GO'/,
  '在线矩阵或主回归失败不得伪装成环境阻断');
assert.match(onlineRunner, /COGNIG_REQUIRE_ONLINE_ML:\s*'1'/,
  '隔离在线运行器必须激活主回归的严格 ML skip 语义');
assert.match(onlineRunner, /test\/run-tests\.js/,
  '在线门必须覆盖主回归中原先会离线跳过的 ML 段');

assert.match(nightly, /COGNIG_ONLINE_ML_GATE_EVIDENCE:\s*\.ci-evidence\\online-ml-gate\.json/,
  'nightly 必须为在线 ML 门指定独立结构化证据文件');
assert.match(nightly, /online-ml-gate\.json/,
  'nightly artifact inventory 必须包含在线 ML 门证据');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-q1-ml-gate-'));
try {
  const evidencePath = path.join(temp, 'blocked.json');
  const blocked = childProcess.spawnSync(process.execPath, [path.join(root, 'test', 'v57-q1-isolated-ml-e2e.js')], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    env: {
      ...process.env,
      COGNIG_TEST_ML_PYTHON: path.join(temp, 'missing-python.exe'),
      COGNIG_ONLINE_ML_GATE_EVIDENCE: evidencePath,
    },
  });
  assert.strictEqual(blocked.status, 1, 'ML 前置/启动失败必须以非零退出阻断在线门');
  const evidence = JSON.parse(fs.readFileSync(evidencePath, 'utf8'));
  assert.strictEqual(evidence.schema, 'cognig-online-ml-gate-v1');
  assert.strictEqual(evidence.gate_status, 'BLOCKED');
  assert.strictEqual(evidence.decision, 'NO_GO');
  assert.strictEqual(evidence.phase, 'preflight');
  assert.match(`${blocked.stdout}\n${blocked.stderr}`, /\[Q1_GATE\].*"gate_status":"BLOCKED"/,
    'blocked 结果必须同时写入日志，不能被普通 warning 吞掉');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}

console.log('TC63-Q1-ONLINE-ML-GATE: strict-online skip semantics and structured blocked evidence passed');
