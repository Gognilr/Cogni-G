#!/usr/bin/env node
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MANIFEST_NAME = 'cognig-ml-trust-manifest.v1.json';
const MANIFEST_SCHEMA = 'cognig.ml.artifact-trust.v1';
const MAX_MANIFEST_FILES = 5000;
const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
const MAX_ARTIFACT_BYTES = 4 * 1024 * 1024 * 1024;
const MAX_TOTAL_ARTIFACT_BYTES = 4 * 1024 * 1024 * 1024;
// V6.8 H10：侧车按 training_run_id 保留的不可覆盖版本目录 <工艺>/versions/<run_id>/。
// 每个版本目录是**独立的信任根**（自带清单、条目数 = 该目录文件数）；工艺目录的清单不再遍历 versions/ 子树。
// 与 ml/engines/safe_artifact_loader.py 的 VERSIONS_DIR_NAME / training.py 的 _VERSION_ID_RE 是同一约定。
const VERSIONS_DIR_NAME = 'versions';
const VERSION_ID_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,126}[A-Za-z0-9_-])?$/;

function fail(message) {
  const error = new Error(message);
  error.code = 'ML_TRUST_MANIFEST_ERROR';
  throw error;
}

function compareUtf8(left, right) {
  return Buffer.compare(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8'));
}

function portablePathKey(value) {
  return value.normalize('NFC').toLocaleLowerCase('en-US');
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort(compareUtf8).map(key => [key, canonicalize(value[key])]));
  }
  return value;
}

function canonicalJson(value) {
  return `${JSON.stringify(canonicalize(value))}\n`;
}

function isWithin(candidate, parent) {
  const relative = path.relative(parent, candidate);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

function assertPlainPath(target, kind, root) {
  let stat;
  try {
    stat = fs.lstatSync(target);
  } catch (_) {
    fail(`${kind}不存在：${target}`);
  }
  const expectedType = kind.includes('目录') ? stat.isDirectory() : stat.isFile();
  if (stat.isSymbolicLink() || !expectedType) fail(`${kind}必须是普通路径，拒绝 symlink/reparse：${target}`);
  const resolved = fs.realpathSync.native(target);
  const expectedReal = path.join(fs.realpathSync.native(path.dirname(target)), path.basename(target));
  const normalize = value => process.platform === 'win32' ? value.toLocaleLowerCase('en-US') : value;
  if (normalize(resolved) !== normalize(expectedReal)) fail(`${kind}经 reparse 后改变路径：${target}`);
  if (root && !isWithin(path.resolve(target), root)) fail(`${kind}越过模型根目录：${target}`);
  return stat;
}

function assertAllowedRelative(relative) {
  if (!relative || relative.includes('\\') || path.posix.isAbsolute(relative)
      || relative.split('/').some(part => !part || part === '.' || part === '..')
      || /^[A-Za-z]:/.test(relative)) {
    fail(`ML 工件路径不安全：${relative}`);
  }
  const name = path.posix.basename(relative);
  const suffix = path.posix.extname(name).toLowerCase();
  if (suffix === '.json') return;
  if (!['.pkl', '.joblib'].includes(suffix)) fail(`ML 工件扩展名不在白名单内：${relative}`);
  if (name === 'feature_scaler.pkl' || name === 'ood_detector.pkl') return;
  if (/^xgb_model_.+\.(?:pkl|joblib)$/.test(name)) return;
  if (relative.startsWith('clusters/') && /^c\d+_.+\.(?:pkl|joblib)$/.test(name)) return;
  fail(`ML 工件路径/用途不在白名单内：${relative}`);
}

function sha256File(file, expectedSize) {
  const digest = crypto.createHash('sha256');
  const handle = fs.openSync(file, 'r');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    const before = fs.fstatSync(handle);
    if (!before.isFile() || before.size !== expectedSize) fail(`ML 工件在哈希前发生变化：${file}`);
    for (;;) {
      const count = fs.readSync(handle, buffer, 0, buffer.length, null);
      if (count === 0) break;
      digest.update(buffer.subarray(0, count));
    }
    const after = fs.fstatSync(handle);
    if (after.size !== expectedSize || after.mtimeMs !== before.mtimeMs) fail(`ML 工件在哈希期间发生变化：${file}`);
  } finally {
    fs.closeSync(handle);
  }
  return digest.digest('hex');
}

function scanProcessDirectory(processRoot, modelsRoot, { isProcessRoot = true } = {}) {
  const records = [];
  const seen = new Set();
  function visit(directory) {
    assertPlainPath(directory, 'ML 工艺目录', modelsRoot);
    const entries = fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => compareUtf8(a.name, b.name));
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      const stat = fs.lstatSync(absolute);
      if (stat.isSymbolicLink()) fail(`ML 模型树包含 symlink/reparse：${absolute}`);
      if (stat.isDirectory()) {
        assertPlainPath(absolute, 'ML 子目录', modelsRoot);
        // H10：工艺目录顶层的 versions/ 由 versionDirectories() 逐个版本独立成清单，不计入工艺目录清单。
        if (isProcessRoot && directory === processRoot && entry.name === VERSIONS_DIR_NAME) continue;
        visit(absolute);
        continue;
      }
      if (!stat.isFile()) fail(`ML 模型树包含非普通文件：${absolute}`);
      assertPlainPath(absolute, 'ML 工件文件', modelsRoot);
      const relative = path.relative(processRoot, absolute).split(path.sep).join('/');
      if (relative === MANIFEST_NAME) continue;
      assertAllowedRelative(relative);
      const key = portablePathKey(relative);
      if (seen.has(key)) fail(`ML 工件路径重复（含大小写/Unicode 等价）：${relative}`);
      seen.add(key);
      if (!Number.isSafeInteger(stat.size) || stat.size < 0 || stat.size > MAX_ARTIFACT_BYTES) {
        fail(`ML 工件单文件体积超过上限：${relative}`);
      }
      records.push({ absolute, rel_path: relative, size: stat.size });
    }
  }
  visit(processRoot);
  records.sort((a, b) => compareUtf8(a.rel_path, b.rel_path));
  if (records.length > MAX_MANIFEST_FILES) fail(`ML 工件数量超过上限：${processRoot}`);
  const total = records.reduce((sum, item) => sum + item.size, 0);
  if (!Number.isSafeInteger(total) || total > MAX_TOTAL_ARTIFACT_BYTES) fail(`ML 工件总体积超过上限：${processRoot}`);
  return records;
}

/** 工艺目录下 versions/<run_id>/ 的全部版本目录（命名不合法 / 夹带松散文件 / 残留临时目录一律拒绝）。 */
function versionDirectories(processRoot, modelsRoot) {
  const versionsRoot = path.join(processRoot, VERSIONS_DIR_NAME);
  if (!fs.existsSync(versionsRoot)) return [];
  assertPlainPath(versionsRoot, 'ML 版本根目录', modelsRoot);
  return fs.readdirSync(versionsRoot, { withFileTypes: true }).sort((a, b) => compareUtf8(a.name, b.name)).map(entry => {
    const absolute = path.join(versionsRoot, entry.name);
    if (entry.isSymbolicLink()) fail(`ML 版本根目录包含 symlink/reparse：${absolute}`);
    if (!entry.isDirectory()) fail(`ML 版本根目录只允许版本子目录：${absolute}`);
    if (!VERSION_ID_RE.test(entry.name)) fail(`ML 版本目录命名不合法（或是残留的临时目录）：${absolute}`);
    assertPlainPath(absolute, 'ML 版本目录', modelsRoot);
    return absolute;
  });
}

function processDirectories(modelsRoot) {
  const root = path.resolve(modelsRoot || '');
  assertPlainPath(root, 'ML 模型根目录');
  return fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => compareUtf8(a.name, b.name)).map(entry => {
    const absolute = path.join(root, entry.name);
    if (entry.isSymbolicLink()) fail(`ML 模型根目录包含 symlink/reparse：${absolute}`);
    if (!entry.isDirectory()) fail(`ML 模型根目录只允许工艺子目录：${absolute}`);
    assertPlainPath(absolute, 'ML 工艺目录', root);
    return absolute;
  });
}

function parseEpoch(value) {
  const text = String(value ?? '');
  if (!/^(?:0|[1-9]\d*)$/.test(text)) fail('SOURCE_DATE_EPOCH 必须是非负整数秒');
  const epoch = Number(text);
  if (!Number.isSafeInteger(epoch) || epoch * 1000 > 8.64e15) fail('SOURCE_DATE_EPOCH 超出可表示范围');
  return epoch;
}

function expectedManifest(records, epoch) {
  return {
    schema: MANIFEST_SCHEMA,
    version: 1,
    generated_at: new Date(epoch * 1000).toISOString(),
    files: records.map(item => ({ rel_path: item.rel_path, size: item.size, sha256: sha256File(item.absolute, item.size) }))
  };
}

function writeExclusive(file, content) {
  if (Buffer.byteLength(content, 'utf8') > MAX_MANIFEST_BYTES) fail(`ML 信任清单体积超过上限：${file}`);
  fs.writeFileSync(file, content, { encoding: 'utf8', flag: 'wx' });
}

function generateTrustManifests({ modelsRoot, sourceDateEpoch }) {
  const epoch = parseEpoch(sourceDateEpoch);
  const generated = [];
  for (const processRoot of processDirectories(modelsRoot)) {
    const records = scanProcessDirectory(processRoot, path.resolve(modelsRoot));
    const hasModel = records.some(item => ['.pkl', '.joblib'].includes(path.posix.extname(item.rel_path).toLowerCase()));
    const manifestPath = path.join(processRoot, MANIFEST_NAME);
    if (!hasModel) {
      if (fs.existsSync(manifestPath)) fail(`无模型资产的目录不得携带信任清单：${processRoot}`);
      if (versionDirectories(processRoot, path.resolve(modelsRoot)).length > 0) {
        fail(`工艺目录没有「最近一次训练」的模型资产却带有版本目录：${processRoot}`);
      }
      continue;
    }
    const content = canonicalJson(expectedManifest(records, epoch));
    writeExclusive(manifestPath, content);
    generated.push(manifestPath);
    // H10：每个版本目录独立成清单；版本目录必须含模型资产（空版本是不合法的）。
    for (const versionRoot of versionDirectories(processRoot, path.resolve(modelsRoot))) {
      const versionRecords = scanProcessDirectory(versionRoot, path.resolve(modelsRoot), { isProcessRoot: false });
      if (!versionRecords.some(item => ['.pkl', '.joblib'].includes(path.posix.extname(item.rel_path).toLowerCase()))) {
        fail(`ML 版本目录没有模型资产：${versionRoot}`);
      }
      const versionManifestPath = path.join(versionRoot, MANIFEST_NAME);
      writeExclusive(versionManifestPath, canonicalJson(expectedManifest(versionRecords, epoch)));
      generated.push(versionManifestPath);
    }
  }
  if (generated.length === 0) fail('staging 中没有可生成信任清单的 ML 模型目录');
  verifyTrustManifests({ modelsRoot, sourceDateEpoch: epoch });
  return generated;
}

function verifyTrustManifests({ modelsRoot, sourceDateEpoch }) {
  const epoch = parseEpoch(sourceDateEpoch);
  const verified = [];
  for (const processRoot of processDirectories(modelsRoot)) {
    const records = scanProcessDirectory(processRoot, path.resolve(modelsRoot));
    const hasModel = records.some(item => ['.pkl', '.joblib'].includes(path.posix.extname(item.rel_path).toLowerCase()));
    const manifestPath = path.join(processRoot, MANIFEST_NAME);
    if (!hasModel) {
      if (fs.existsSync(manifestPath)) fail(`无模型资产的目录不得携带信任清单：${processRoot}`);
      if (versionDirectories(processRoot, path.resolve(modelsRoot)).length > 0) {
        fail(`工艺目录没有「最近一次训练」的模型资产却带有版本目录：${processRoot}`);
      }
      continue;
    }
    const stat = assertPlainPath(manifestPath, 'ML 信任清单', path.resolve(modelsRoot));
    if (stat.size > MAX_MANIFEST_BYTES) fail(`ML 信任清单体积超过上限：${manifestPath}`);
    const actual = fs.readFileSync(manifestPath, 'utf8');
    const expected = canonicalJson(expectedManifest(records, epoch));
    if (actual !== expected) fail(`ML 信任清单非 canonical、重复、篡改或与工件不一致：${manifestPath}`);
    verified.push(manifestPath);
    for (const versionRoot of versionDirectories(processRoot, path.resolve(modelsRoot))) {
      const versionRecords = scanProcessDirectory(versionRoot, path.resolve(modelsRoot), { isProcessRoot: false });
      const versionManifestPath = path.join(versionRoot, MANIFEST_NAME);
      const versionStat = assertPlainPath(versionManifestPath, 'ML 信任清单', path.resolve(modelsRoot));
      if (versionStat.size > MAX_MANIFEST_BYTES) fail(`ML 信任清单体积超过上限：${versionManifestPath}`);
      if (fs.readFileSync(versionManifestPath, 'utf8') !== canonicalJson(expectedManifest(versionRecords, epoch))) {
        fail(`ML 版本信任清单非 canonical、重复、篡改或与工件不一致：${versionManifestPath}`);
      }
      verified.push(versionManifestPath);
    }
  }
  if (verified.length === 0) fail('staging 中没有可验证的 ML 信任清单');
  return verified;
}

function parseArgs(argv) {
  const options = {};
  while (argv.length > 0) {
    const key = argv.shift();
    const value = argv.shift();
    if (!['--models-root', '--source-date-epoch'].includes(key) || !value) fail(`非法参数：${key || ''}`);
    options[key === '--models-root' ? 'modelsRoot' : 'sourceDateEpoch'] = value;
  }
  if (!options.modelsRoot) fail('--models-root 必填');
  options.sourceDateEpoch ??= process.env.SOURCE_DATE_EPOCH;
  return options;
}

if (require.main === module) {
  try {
    const generated = generateTrustManifests(parseArgs(process.argv.slice(2)));
    process.stdout.write(`${JSON.stringify({ generated })}\n`);
  } catch (error) {
    process.stderr.write(`[generate-ml-trust-manifests] ${error.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = {
  MANIFEST_NAME,
  generateTrustManifests,
  verifyTrustManifests
};
