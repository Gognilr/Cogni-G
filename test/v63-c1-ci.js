'use strict';

const assert = require('assert');
const childProcess = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { verify } = require('../scripts/verify-ci-evidence');

const root = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const workflowDir = path.join(root, '.github', 'workflows');
const workflows = ['ci-pr.yml', 'ci-nightly.yml', 'release-windows.yml']
  .map(name => ({ name, text: fs.readFileSync(path.join(workflowDir, name), 'utf8') }));

function occurrences(text, needle) {
  return text.split(needle).length - 1;
}

function runNode(args, cwd = root) {
  return childProcess.spawnSync(process.execPath, args, { cwd, encoding: 'utf8', windowsHide: true });
}

assert.match(workflows[0].text, /pull_request:/, 'PR 快门必须响应 pull_request');
assert.match(workflows[0].text, /push:[\s\S]*branches:/, 'PR 快门必须响应受控 push 分支');
assert.match(workflows[0].text, /npm\.cmd run ci:pr/, 'PR 快门必须走具名仓库脚本');
assert.match(pkg.scripts['ci:pr'], /build/);
assert.match(pkg.scripts['ci:pr'], /test:docs-truth/);
assert.match(pkg.scripts['ci:pr'], /ipc:contract/);
assert.match(pkg.scripts['ci:pr'], /secret-scan/);
assert.match(pkg.scripts['ci:pr'], /test:p0-e-release/);

assert.match(workflows[1].text, /schedule:[\s\S]*cron:/, 'nightly 必须有 schedule');
for (const gate of ['npm run verify', 'coverage:gate', 'performance:gate', 'test:ui', 'test:v57-q1-online', 'CdpGateway test']) {
  assert(pkg.scripts['verify:nightly'].includes(gate), `nightly 缺少 ${gate}`);
}
assert.match(workflows[1].text, /ml:wheelhouse:prepare/);
assert.match(workflows[1].text, /verify:nightly/);

const release = workflows[2].text;
assert.strictEqual(occurrences(release, 'npm.cmd run verify:nightly'), 1, 'release commit 完整层只能执行一次');
assert.strictEqual(occurrences(release, 'npm.cmd run verify:release'), 1, 'release-only 层只能执行一次');
assert(!pkg.scripts['verify:release'].includes('npm run verify'), 'verify:release 不得再次调用完整 verify');
assert(!pkg.scripts['verify:release'].includes('coverage:gate'), 'release-only 不得重复 nightly coverage');
assert(release.indexOf('verify-ci-evidence.js') < release.indexOf('Build manifest-sealed ML artifact'), '生成发布 staging 前必须绑定成功证据');
assert(release.indexOf('Verify Authenticode signatures') < release.indexOf('Upload signed client'), '正式 artifact 上传前必须验证签名');

for (const workflow of workflows) {
  const uses = [...workflow.text.matchAll(/^\s*uses:\s*([^\s#]+)/gm)].map(match => match[1]);
  assert(uses.length > 0, `${workflow.name} 必须使用固定 action`);
  for (const action of uses) assert.match(action, /@[0-9a-f]{40}$/i, `${workflow.name} action 未固定完整 SHA：${action}`);
  assert.match(workflow.text, /ci-evidence-runner\.js/, `${workflow.name} 必须保存结构化执行证据`);
  assert.match(workflow.text, /ci-artifact-inventory\.js/, `${workflow.name} 必须保存 artifact hash`);
  assert.match(workflow.text, /if:\s*always\(\)[\s\S]*upload-artifact@/i, `${workflow.name} 失败日志必须仍可上传`);
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-c1-ci-'));
try {
  const runner = path.join(root, 'scripts', 'ci-evidence-runner.js');
  const goodEvidence = path.join(temp, 'good.json');
  const good = runNode([runner, '--layer', 'fixture', '--output', goodEvidence, '--', process.execPath, '-e', 'process.stdout.write("ok\\n")']);
  assert.strictEqual(good.status, 0, good.stderr);
  const parsed = JSON.parse(fs.readFileSync(goodEvidence, 'utf8'));
  assert.strictEqual(parsed.schema, 'cognig-ci-evidence-v1');
  assert.strictEqual(parsed.result.exit_code, 0);
  assert(Number.isInteger(parsed.duration_ms) && parsed.duration_ms >= 0);
  assert.match(parsed.log.sha256, /^[0-9a-f]{64}$/);
  verify(['--evidence', goodEvidence, '--layer', 'fixture', '--commit', parsed.git_commit]);

  const npmEvidence = path.join(temp, 'npm-version.json');
  const npmExecutable = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const npmProbe = runNode([runner, '--layer', 'fixture', '--output', npmEvidence, '--', npmExecutable, '--version']);
  assert.strictEqual(npmProbe.status, 0, npmProbe.stderr);
  assert.match(fs.readFileSync(path.join(temp, 'npm-version.log'), 'utf8'), /^\d+\.\d+\.\d+/);

  const missingEvidence = path.join(temp, 'missing-command.json');
  const missing = runNode([runner, '--layer', 'fixture', '--output', missingEvidence, '--', path.join(temp, 'not-a-command')]);
  assert.strictEqual(missing.status, 1, missing.stderr);
  const spawnFailure = JSON.parse(fs.readFileSync(missingEvidence, 'utf8'));
  assert.match(spawnFailure.result.spawn_error, /ENOENT/);

  const badEvidence = path.join(temp, 'bad.json');
  const bad = runNode([runner, '--layer', 'fixture', '--output', badEvidence, '--', process.execPath, '-e', 'process.stderr.write("failed\\n");process.exit(7)']);
  assert.strictEqual(bad.status, 7, '失败 exit code 必须原样透传');
  const failed = JSON.parse(fs.readFileSync(badEvidence, 'utf8'));
  assert.strictEqual(failed.result.exit_code, 7);
  assert(fs.readFileSync(path.join(temp, 'bad.log'), 'utf8').includes('failed'));
  assert.throws(() => verify(['--evidence', badEvidence, '--layer', 'fixture', '--commit', failed.git_commit]), /前置门未成功/);

  const inventoryPath = path.join(temp, 'inventory.json');
  const inventory = runNode([
    path.join(root, 'scripts', 'ci-artifact-inventory.js'),
    '--output', inventoryPath,
    '--', goodEvidence, path.join(temp, 'good.log')
  ]);
  assert.strictEqual(inventory.status, 0, inventory.stderr);
  const inventoryJson = JSON.parse(fs.readFileSync(inventoryPath, 'utf8'));
  assert.strictEqual(inventoryJson.schema, 'cognig-artifact-inventory-v1');
  assert.strictEqual(inventoryJson.git_commit, parsed.git_commit);
  assert.strictEqual(inventoryJson.files.length, 2);
  assert(inventoryJson.files.every(file => /^[0-9a-f]{64}$/.test(file.sha256)), 'artifact 必须逐文件保存 SHA-256');

  fs.appendFileSync(path.join(temp, 'good.log'), 'tamper');
  assert.throws(() => verify(['--evidence', goodEvidence, '--layer', 'fixture', '--commit', parsed.git_commit]), /日志哈希不匹配/);
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}

console.log('TC63-CI: layered triggers, single-pass release, pinned actions and evidence contracts passed');
