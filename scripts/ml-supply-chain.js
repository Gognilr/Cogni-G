'use strict';

const fs = require('fs');
const path = require('path');

const REQUIRED_DIRECT = Object.freeze([
  'numpy',
  'pandas',
  'scikit-learn',
  'xgboost',
  'shap',
  'openpyxl',
  'joblib',
  'scipy',
  'pyinstaller'
]);

function supplyChainError(message) {
  const error = new Error(message);
  error.code = 'ML_SUPPLY_CHAIN_ERROR';
  throw error;
}

function readJson(file, label) {
  let value;
  try {
    value = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    supplyChainError(`${label} 不是有效 JSON：${error.message}`);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    supplyChainError(`${label} 必须为 JSON 对象`);
  }
  return value;
}

function canonicalPackageName(name) {
  return String(name).toLowerCase().replace(/[_.]+/g, '-');
}

function logicalRequirementLines(text) {
  const result = [];
  let current = '';
  for (const raw of String(text).replace(/\r\n?/g, '\n').split('\n')) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const continued = trimmed.endsWith('\\');
    const part = continued ? trimmed.slice(0, -1).trim() : trimmed;
    current = current ? `${current} ${part}` : part;
    if (!continued) {
      result.push(current);
      current = '';
    }
  }
  if (current) supplyChainError('requirements.lock 存在未闭合的续行');
  return result;
}

function parsePinnedRequirements(text, options = {}) {
  const requireHashes = options.requireHashes === true;
  const entries = [];
  const seen = new Set();
  for (const line of logicalRequirementLines(text)) {
    if (/^(?:-|https?:|git\+|file:|\.{1,2}[\\/])/i.test(line)) {
      supplyChainError(`依赖锁包含不受控指令、URL 或本地路径：${line}`);
    }
    const hashes = [...line.matchAll(/--hash=sha256:([a-f0-9]{64})(?=\s|$)/gi)]
      .map(match => match[1].toLowerCase());
    const requirement = line.replace(/\s+--hash=sha256:[a-f0-9]{64}(?=\s|$)/gi, '').trim();
    const match = requirement.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)==([A-Za-z0-9][A-Za-z0-9.!+_-]*)$/);
    if (!match) supplyChainError(`依赖必须使用无 marker 的精确 == 版本：${line}`);
    if (requireHashes && hashes.length === 0) supplyChainError(`依赖缺少 SHA256：${match[1]}==${match[2]}`);
    const name = canonicalPackageName(match[1]);
    if (seen.has(name)) supplyChainError(`依赖重复：${name}`);
    seen.add(name);
    entries.push(Object.freeze({
      name,
      version: match[2],
      hashes: Object.freeze([...new Set(hashes)].sort())
    }));
  }
  if (entries.length === 0) supplyChainError('依赖文件为空');
  return Object.freeze(entries.sort((left, right) => left.name.localeCompare(right.name, 'en')));
}

function loadReleaseContract(root) {
  const repository = path.resolve(root);
  const toolchainPath = path.join(repository, 'ml', 'release-toolchain.json');
  const sourcePath = path.join(repository, 'ml', 'requirements.txt');
  const lockPath = path.join(repository, 'ml', 'requirements.lock');
  const toolchain = readJson(toolchainPath, 'ML 发布工具链');
  if (toolchain.schema_version !== 1
      || toolchain.python_version !== '3.11.9'
      || toolchain.python_arch !== 'AMD64'
      || toolchain.pyinstaller_version !== '6.21.0'
      || toolchain.pip_version !== '24.0'
      || toolchain.node_version !== '24.14.1'
      || toolchain.npm_version !== '11.11.0') {
    supplyChainError('发布工具链必须固定为 Python 3.11.9 AMD64 / pip 24.0 / PyInstaller 6.21.0 / Node 24.14.1 / npm 11.11.0');
  }

  const direct = parsePinnedRequirements(fs.readFileSync(sourcePath, 'utf8'));
  const locked = parsePinnedRequirements(fs.readFileSync(lockPath, 'utf8'), { requireHashes: true });
  const directMap = new Map(direct.map(entry => [entry.name, entry]));
  const lockedMap = new Map(locked.map(entry => [entry.name, entry]));
  for (const required of REQUIRED_DIRECT) {
    if (!directMap.has(required)) supplyChainError(`requirements.txt 缺少直接依赖：${required}`);
  }
  for (const entry of direct) {
    const lockedEntry = lockedMap.get(entry.name);
    if (!lockedEntry || lockedEntry.version !== entry.version) {
      supplyChainError(`requirements.lock 与直接依赖不一致：${entry.name}==${entry.version}`);
    }
  }
  if (lockedMap.get('pyinstaller')?.version !== toolchain.pyinstaller_version) {
    supplyChainError('requirements.lock 的 PyInstaller 版本与发布工具链不一致');
  }
  if (locked.length <= direct.length) {
    supplyChainError('requirements.lock 未包含完整传递依赖');
  }
  return Object.freeze({
    toolchain: Object.freeze({ ...toolchain }),
    direct,
    dependencies: locked,
    toolchainPath,
    sourcePath,
    lockPath
  });
}

module.exports = {
  REQUIRED_DIRECT,
  canonicalPackageName,
  loadReleaseContract,
  logicalRequirementLines,
  parsePinnedRequirements,
  supplyChainError
};
