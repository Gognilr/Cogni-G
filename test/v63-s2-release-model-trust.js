#!/usr/bin/env node
'use strict';

const assert = require('assert');
const childProcess = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  MANIFEST_NAME,
  generateTrustManifests,
  verifyTrustManifests
} = require('../scripts/generate-ml-trust-manifests');

const ROOT = path.resolve(__dirname, '..');
let passed = 0;

function test(name, fn) {
  fn();
  passed += 1;
  process.stdout.write(`  ✓ ${name}\n`);
}

function expectReject(fn, pattern) {
  assert.throws(fn, pattern);
}

function git(args, options = {}) {
  return childProcess.execFileSync('git', args, {
    cwd: ROOT,
    encoding: options.buffer ? undefined : 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

// V6.4：受跟踪文件里现在**包含**已发布的信任清单本身（`ml/models/needle_coke/` 下那一份）。
// 它是生成器的**产物**而不是输入：连它一起拷进临时 staging，`writeExclusive`（flag 'wx'，
// 故意不覆盖既有清单）必然 EEXIST，本用例因此 100% 失败。拷贝时排除产物，
// 生成器"不静默覆盖既有清单"这条安全性质保持原样不动。
function copyTrackedModels(modelsRoot) {
  const files = git(['ls-files', '-z', '--', 'ml/models']).split('\0')
    .filter(Boolean)
    .filter(relative => path.posix.basename(relative) !== MANIFEST_NAME);
  assert(files.length > 0, '仓库必须有受跟踪模型');
  for (const relative of files) {
    const target = path.join(modelsRoot, ...relative.slice('ml/models/'.length).split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, git(['show', `HEAD:${relative}`], { buffer: true }), { flag: 'wx' });
  }
  return files;
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))).map(key => [key, canonical(value[key])]));
  }
  return value;
}

function writeCanonical(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(canonical(value))}\n`, 'utf8');
}

function pythonVerify(modelDirectory, shouldPass) {
  const code = [
    'import sys',
    `sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'ml', 'engines'))})`,
    'from safe_artifact_loader import verify_ml_artifacts',
    `verify_ml_artifacts(${JSON.stringify(modelDirectory)})`
  ].join(';');
  const result = childProcess.spawnSync(process.platform === 'win32' ? 'python.exe' : 'python3', ['-c', code], {
    cwd: ROOT,
    encoding: 'utf8',
    windowsHide: true
  });
  if (shouldPass) assert.strictEqual(result.status, 0, result.stderr || result.stdout);
  else assert.notStrictEqual(result.status, 0, 'safe loader 必须拒绝非法清单/工件');
}

function makeSparse(file, size) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const handle = fs.openSync(file, 'wx');
  try { fs.ftruncateSync(handle, size); } finally { fs.closeSync(handle); }
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v63-s2-release-trust-'));
try {
  const epoch = Number.parseInt(git(['show', '-s', '--format=%ct', 'HEAD']).trim(), 10);
  const firstRoot = path.join(temp, 'first', 'ml_models');
  const secondRoot = path.join(temp, 'second', 'ml_models');
  const tracked = copyTrackedModels(firstRoot);
  copyTrackedModels(secondRoot);

  test('受跟踪的既有模型按工艺生成确定性 canonical 清单', () => {
    const first = generateTrustManifests({ modelsRoot: firstRoot, sourceDateEpoch: epoch });
    const second = generateTrustManifests({ modelsRoot: secondRoot, sourceDateEpoch: epoch });
    assert.strictEqual(first.length, 1);
    assert.strictEqual(second.length, 1);
    const firstManifest = fs.readFileSync(first[0]);
    const secondManifest = fs.readFileSync(second[0]);
    assert(firstManifest.equals(secondManifest), '同 commit/epoch 必须逐字节可复现');
    const parsed = JSON.parse(firstManifest.toString('utf8'));
    const expectedNeedleFiles = tracked.filter(item => item.startsWith('ml/models/needle_coke/')).length;
    assert.strictEqual(parsed.files.length, expectedNeedleFiles);
    assert.strictEqual(parsed.generated_at, new Date(epoch * 1000).toISOString());
    assert(!fs.existsSync(path.join(firstRoot, 'alkylation', MANIFEST_NAME)), '仅 JSON 的工艺不得伪装成模型目录');
  });

  test('safe loader 验证当前既有模型目录及全部 size/sha256', () => {
    verifyTrustManifests({ modelsRoot: firstRoot, sourceDateEpoch: epoch });
    pythonVerify(path.join(firstRoot, 'needle_coke'), true);
  });

  test('工件篡改同时被 release verifier 与 safe loader fail-closed', () => {
    const target = path.join(firstRoot, 'needle_coke', 'model_meta.json');
    fs.appendFileSync(target, ' ');
    expectReject(() => verifyTrustManifests({ modelsRoot: firstRoot, sourceDateEpoch: epoch }), /篡改|不一致/);
    pythonVerify(path.join(firstRoot, 'needle_coke'), false);
    fs.truncateSync(target, fs.statSync(target).size - 1);
  });

  test('重复 manifest 路径被 release verifier 与 safe loader 拒绝', () => {
    const manifestPath = path.join(firstRoot, 'needle_coke', MANIFEST_NAME);
    const valid = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    valid.files.push({ ...valid.files[0] });
    writeCanonical(manifestPath, valid);
    expectReject(() => verifyTrustManifests({ modelsRoot: firstRoot, sourceDateEpoch: epoch }), /重复|不一致|canonical/);
    pythonVerify(path.join(firstRoot, 'needle_coke'), false);
    fs.rmSync(manifestPath);
    generateTrustManifests({ modelsRoot: firstRoot, sourceDateEpoch: epoch });
  });

  test('未知扩展与未登记 pickle 用途均拒绝生成', () => {
    const unknownRoot = path.join(temp, 'unknown', 'ml_models', 'process_a');
    fs.mkdirSync(unknownRoot, { recursive: true });
    fs.writeFileSync(path.join(unknownRoot, 'xgb_model_ok.pkl'), Buffer.from('x'));
    fs.writeFileSync(path.join(unknownRoot, 'notes.txt'), Buffer.from('x'));
    expectReject(() => generateTrustManifests({ modelsRoot: path.dirname(unknownRoot), sourceDateEpoch: epoch }), /扩展名/);
    fs.rmSync(path.join(unknownRoot, 'notes.txt'));
    fs.writeFileSync(path.join(unknownRoot, 'arbitrary.pkl'), Buffer.from('x'));
    expectReject(() => generateTrustManifests({ modelsRoot: path.dirname(unknownRoot), sourceDateEpoch: epoch }), /路径\/用途/);
  });

  test('junction/reparse 路径在生成前拒绝', () => {
    const modelsRoot = path.join(temp, 'reparse', 'ml_models');
    const processRoot = path.join(modelsRoot, 'process_a');
    const outside = path.join(temp, 'reparse-target');
    fs.mkdirSync(processRoot, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(processRoot, 'xgb_model_ok.pkl'), Buffer.from('x'));
    fs.writeFileSync(path.join(outside, 'payload.json'), '{}');
    fs.symlinkSync(outside, path.join(processRoot, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
    expectReject(() => generateTrustManifests({ modelsRoot, sourceDateEpoch: epoch }), /symlink|reparse/);
  });

  test('数量、单文件与总体积上限在哈希前阻断', () => {
    const countRoot = path.join(temp, 'count', 'ml_models', 'process_a');
    fs.mkdirSync(countRoot, { recursive: true });
    fs.writeFileSync(path.join(countRoot, 'xgb_model_ok.pkl'), Buffer.from('x'));
    for (let index = 0; index < 5000; index += 1) fs.writeFileSync(path.join(countRoot, `m${index}.json`), '');
    expectReject(() => generateTrustManifests({ modelsRoot: path.dirname(countRoot), sourceDateEpoch: epoch }), /数量/);

    const singleRoot = path.join(temp, 'single', 'ml_models', 'process_a');
    makeSparse(path.join(singleRoot, 'xgb_model_large.pkl'), 4 * 1024 * 1024 * 1024 + 1);
    expectReject(() => generateTrustManifests({ modelsRoot: path.dirname(singleRoot), sourceDateEpoch: epoch }), /单文件体积/);

    const totalRoot = path.join(temp, 'total', 'ml_models', 'process_a');
    makeSparse(path.join(totalRoot, 'xgb_model_a.pkl'), 2 * 1024 * 1024 * 1024 + 1);
    makeSparse(path.join(totalRoot, 'xgb_model_b.pkl'), 2 * 1024 * 1024 * 1024 + 1);
    expectReject(() => generateTrustManifests({ modelsRoot: path.dirname(totalRoot), sourceDateEpoch: epoch }), /总体积/);
  });

  test('H10 版本目录各自独立成清单（条目数 = 该目录文件数），工艺目录清单不含 versions/，篡改版本只拒该版本', () => {
    const modelsRoot = path.join(temp, 'versions', 'ml_models');
    const processRoot = path.join(modelsRoot, 'process_v');
    const versionRoot = path.join(processRoot, 'versions', 'run-a');
    fs.mkdirSync(path.join(versionRoot, 'clusters'), { recursive: true });
    for (const name of ['xgb_model_y.pkl', 'model_meta.json']) fs.writeFileSync(path.join(processRoot, name), 'root-' + name);
    const versionFiles = ['xgb_model_y.pkl', 'feature_scaler.pkl', 'model_meta.json', 'clusters/c0_y.pkl'];
    for (const name of versionFiles) fs.writeFileSync(path.join(versionRoot, ...name.split('/')), 'v-' + name);
    const generated = generateTrustManifests({ modelsRoot, sourceDateEpoch: epoch });
    assert.strictEqual(generated.length, 2, '工艺目录 1 份 + 版本目录 1 份');
    const processManifest = JSON.parse(fs.readFileSync(path.join(processRoot, MANIFEST_NAME), 'utf8'));
    assert.deepStrictEqual(processManifest.files.map(item => item.rel_path).sort(), ['model_meta.json', 'xgb_model_y.pkl'], '工艺目录清单不得含 versions/ 子树');
    const versionManifest = JSON.parse(fs.readFileSync(path.join(versionRoot, MANIFEST_NAME), 'utf8'));
    assert.strictEqual(versionManifest.files.length, versionFiles.length, '版本清单条目数 = 版本目录文件数');
    assert.deepStrictEqual(versionManifest.files.map(item => item.rel_path).sort(), [...versionFiles].sort());
    verifyTrustManifests({ modelsRoot, sourceDateEpoch: epoch });
    pythonVerify(processRoot, true);
    pythonVerify(versionRoot, true);
    // 篡改版本里的一个 pkl：release verifier 与 safe loader 都拒该版本；工艺目录清单不受牵连（各自独立信任根）
    const target = path.join(versionRoot, 'xgb_model_y.pkl');
    fs.appendFileSync(target, ' ');
    expectReject(() => verifyTrustManifests({ modelsRoot, sourceDateEpoch: epoch }), /篡改|不一致/);
    pythonVerify(versionRoot, false);
    pythonVerify(processRoot, true);
    fs.truncateSync(target, fs.statSync(target).size - 1);
    verifyTrustManifests({ modelsRoot, sourceDateEpoch: epoch });
    // 版本目录里缺清单 / 夹带残留临时目录 / 命名不合法 → 生成与校验都拒
    fs.rmSync(path.join(versionRoot, MANIFEST_NAME));
    expectReject(() => verifyTrustManifests({ modelsRoot, sourceDateEpoch: epoch }), /ML 信任清单不存在|不存在/);
    fs.mkdirSync(path.join(processRoot, 'versions', '.tmp-leftover'));
    expectReject(() => verifyTrustManifests({ modelsRoot, sourceDateEpoch: epoch }), /命名不合法/);
    fs.rmSync(path.join(processRoot, 'versions', '.tmp-leftover'), { recursive: true });
    fs.writeFileSync(path.join(processRoot, 'versions', 'stray.json'), '{}');
    expectReject(() => verifyTrustManifests({ modelsRoot, sourceDateEpoch: epoch }), /只允许版本子目录/);
    fs.rmSync(path.join(processRoot, 'versions', 'stray.json'));
  });

  test('release 顺序先生成清单再 probe，普通 bootstrap 不补签 userData', () => {
    const releaseSource = fs.readFileSync(path.join(ROOT, 'scripts', 'ml-release-build.js'), 'utf8');
    const bootstrapSource = fs.readFileSync(path.join(ROOT, 'src', 'main', 'bootstrap.ts'), 'utf8');
    assert(releaseSource.indexOf('generateTrustManifests({') < releaseSource.indexOf("path.join(ROOT, 'scripts', 'probe-ml-artifact.py')"));
    assert(!bootstrapSource.includes('generateTrustManifests'));
    assert(!bootstrapSource.includes('write_trust_manifest'));
  });

  process.stdout.write(`TC63-BACKUP-TRUST release model manifests: ${passed}/9 passed\n`);
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
