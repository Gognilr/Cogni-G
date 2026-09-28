#!/usr/bin/env node
'use strict';

/**
 * Deterministic manifest for an already-built ML onedir artifact.  This script
 * deliberately does not build Python or invoke PyInstaller: the release
 * builder supplies an explicit, clean staging directory and calls this as a
 * verification boundary before Electron packages it.
 */
const childProcess = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { loadReleaseContract } = require('./ml-supply-chain');

const SCHEMA_VERSION = 2;
const DEFAULT_MANIFEST_NAME = 'ml-artifact.manifest.json';
const REQUIRED_ARTIFACT_FILES = Object.freeze([
  'ml_server/ml_server.exe',
  'release-evidence/ml-capabilities.json',
  'release-evidence/release-sbom.json',
  'release-evidence/release-provenance.json'
]);
const REPO_INPUTS = Object.freeze({
  release_toolchain: 'ml/release-toolchain.json',
  requirements_source: 'ml/requirements.txt',
  requirements_lock: 'ml/requirements.lock',
  pyinstaller_spec: 'ml/ml_server.spec',
  ml_server_source: 'ml/server.py',
  capabilities_contract: 'scripts/ml-capabilities.js',
  artifact_probe: 'scripts/probe-ml-artifact.py',
  trust_manifest_generator: 'scripts/generate-ml-trust-manifests.js',
  release_builder: 'scripts/ml-release-build.js',
  package_json: 'package.json',
  package_lock: 'package-lock.json'
});

function fail(message) {
  const error = new Error(message);
  error.code = 'ML_ARTIFACT_MANIFEST_ERROR';
  throw error;
}

function sha256(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function stableCompare(left, right) {
  return Buffer.compare(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8'));
}

function canonicalJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function runGit(root, args) {
  try {
    return childProcess.execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim();
  } catch (error) {
    const detail = error.stderr ? String(error.stderr).trim() : error.message;
    fail(`Git 命令失败（git ${args.join(' ')}）：${detail}`);
  }
}

function runGitBuffer(root, args) {
  try {
    return childProcess.execFileSync('git', args, {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe']
    });
  } catch (error) {
    const detail = error.stderr ? String(error.stderr).trim() : error.message;
    fail(`Git 命令失败（git ${args.join(' ')}）：${detail}`);
  }
}

function repositoryRoot(directory) {
  return path.resolve(runGit(directory, ['rev-parse', '--show-toplevel']));
}

function assertCleanRepository(root) {
  const status = runGit(root, ['status', '--porcelain=v1', '--untracked-files=all']);
  if (status) fail('发布仓库必须完全 clean（含 staged、unstaged 和 untracked 文件）');
}

function isWithin(candidate, parent) {
  const relative = path.relative(parent, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function assertSafeRelative(relative, label) {
  if (!relative || path.isAbsolute(relative) || relative.includes('\\') || relative.split('/').includes('..')) {
    fail(`${label} 路径不安全：${relative}`);
  }
}

function assertPlainDirectory(directory, label) {
  let stat;
  try {
    stat = fs.lstatSync(directory);
  } catch (_) {
    fail(`${label} 不存在：${directory}`);
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) fail(`${label} 必须是普通目录，拒绝符号链接或 reparse point：${directory}`);
}

function assertPlainFile(file, label) {
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch (_) {
    fail(`${label} 不存在：${file}`);
  }
  if (stat.isSymbolicLink() || !stat.isFile()) fail(`${label} 必须是普通文件，拒绝符号链接或 reparse point：${file}`);
  return stat;
}

function normalizeRelative(root, absolute, label) {
  const relative = path.relative(root, absolute);
  if (relative === '' || !isWithin(absolute, root)) fail(`${label} 位于 staging 外：${absolute}`);
  const posix = relative.split(path.sep).join('/');
  assertSafeRelative(posix, label);
  return posix;
}

function listArtifactFiles(staging, manifestPath) {
  const root = path.resolve(staging);
  assertPlainDirectory(root, 'staging 目录');
  const manifestRelative = normalizeRelative(root, path.resolve(manifestPath), 'manifest');
  const files = [];

  function visit(directory) {
    const entries = fs.readdirSync(directory, { withFileTypes: true })
      .sort((left, right) => stableCompare(left.name, right.name));
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      const stat = fs.lstatSync(absolute);
      if (stat.isSymbolicLink()) fail(`ML 工件包含符号链接或 reparse point：${absolute}`);
      if (stat.isDirectory()) {
        visit(absolute);
      } else if (stat.isFile()) {
        const relative = normalizeRelative(root, absolute, 'ML 工件');
        // The manifest lives in the staging tree but cannot contain itself.
        if (relative !== manifestRelative) {
          const content = fs.readFileSync(absolute);
          files.push({ path: relative, size: content.length, sha256: sha256(content) });
        }
      } else {
        fail(`ML 工件包含非普通文件：${absolute}`);
      }
    }
  }

  visit(root);
  files.sort((left, right) => stableCompare(left.path, right.path));
  if (files.length === 0) fail('ML staging 为空，拒绝生成或验证空工件');
  const paths = new Set(files.map(file => file.path));
  for (const required of REQUIRED_ARTIFACT_FILES) {
    if (!paths.has(required)) fail(`ML staging 缺少发布必需文件：${required}`);
  }
  // R14（2026-09-29）：安装包不带随包模型，ml_models 为空是正确形态；是否带模型由
  // scripts/bundled-models-policy.js 在打包侧判定，本工具只负责逐文件清单。
  return files;
}

// 工作区那份文件是不是就是 commit 里那一份。
//
// **不能比原始字节**：core.autocrlf=true 的机器上检出会把 LF 换成 CRLF，以 LF 入库的
// package.json / package-lock.json 工作区字节必然多出 CR，于是**完全 clean 的工作区**
// 被判成与 HEAD 不一致——同一份内容，git status 说 clean、这道门说不一致，
// 门的结论取决于机器的 git 配置而不是内容本身。2026-09-08 出正式包时实测卡在这里，
// 而且是在隔离环境冻结完侧车之后才炸，代价极高。
//
// git hash-object 会按该路径应有的 clean 过滤器折算出「提交这份工作区文件会得到的
// blob id」，判据仍是「工作区这份就是 commit 那份」（真改了内容照样红），但与
// core.autocrlf 无关。与 ml-release-build.js 的 copyTrackedModels() 同一写法。
function workingMatchesCommittedBlob(root, commit, relative, absolute) {
  return runGit(root, ['hash-object', '--', absolute]) === runGit(root, ['rev-parse', `${commit}:${relative}`]);
}

function readRepoInputs(root, commit) {
  const result = {};
  for (const [key, relative] of Object.entries(REPO_INPUTS)) {
    assertSafeRelative(relative, `仓库输入 ${key}`);
    const absolute = path.join(root, relative);
    assertPlainFile(absolute, `仓库输入 ${relative}`);
    const committed = runGitBuffer(root, ['show', `${commit}:${relative}`]);
    if (!workingMatchesCommittedBlob(root, commit, relative, absolute)) {
      fail(`仓库输入与 ${commit} 中 blob 不一致：${relative}`);
    }
    // 记录的始终是 blob 字节的 sha256（不是工作区字节），保证跨机器可复现。
    result[key] = { path: relative, sha256: sha256(committed) };
  }
  return result;
}

function currentProvenance(root) {
  const repository = repositoryRoot(root);
  assertPlainDirectory(repository, '仓库根目录');
  assertCleanRepository(repository);
  const commit = runGit(repository, ['rev-parse', 'HEAD']);
  return {
    git_commit: commit,
    git_tree: runGit(repository, ['rev-parse', 'HEAD^{tree}']),
    inputs: readRepoInputs(repository, commit)
  };
}

function validateVersion(value, label) {
  if (typeof value !== 'string' || !/^[0-9]+(?:\.[0-9A-Za-z.+-]+)+$/.test(value)) {
    fail(`${label} 必须是明确的版本号`);
  }
  return value;
}

function manifestBody({ provenance, contract, files }) {
  return {
    schema_version: SCHEMA_VERSION,
    artifact_type: 'ml-pyinstaller-onedir',
    git_commit: provenance.git_commit,
    git_tree: provenance.git_tree,
    python_target_version: contract.toolchain.python_version,
    python_target_arch: contract.toolchain.python_arch,
    pyinstaller_version: contract.toolchain.pyinstaller_version,
    python_dependencies: contract.dependencies.map(entry => ({
      name: entry.name,
      version: entry.version
    })),
    inputs: provenance.inputs,
    files
  };
}

function sealManifest(body) {
  return { ...body, manifest_sha256: sha256(Buffer.from(canonicalJson(body), 'utf8')) };
}

function assertManifestShape(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) fail('manifest 必须为 JSON 对象');
  const { manifest_sha256: seal, ...body } = manifest;
  if (body.schema_version !== SCHEMA_VERSION || body.artifact_type !== 'ml-pyinstaller-onedir') fail('manifest schema 或 artifact_type 不受支持');
  if (typeof seal !== 'string' || !/^[a-f0-9]{64}$/.test(seal)) fail('manifest_sha256 非法');
  if (sha256(Buffer.from(canonicalJson(body), 'utf8')) !== seal) fail('manifest 封签校验失败，文件可能已被改动');
  if (!Array.isArray(body.files) || body.files.length === 0) fail('manifest files 不能为空');
  validateVersion(body.python_target_version, 'manifest Python 目标版本');
  validateVersion(body.pyinstaller_version, 'manifest PyInstaller 版本');
  if (body.python_target_arch !== 'AMD64') fail('manifest Python 目标架构非法');
  if (!Array.isArray(body.python_dependencies) || body.python_dependencies.length === 0) fail('manifest Python 依赖清单缺失');
  const dependencyNames = new Set();
  for (const dependency of body.python_dependencies) {
    if (!dependency || typeof dependency !== 'object'
        || !/^[a-z0-9][a-z0-9-]*$/.test(dependency.name || '')
        || typeof dependency.version !== 'string' || dependency.version.length === 0) {
      fail('manifest Python 依赖条目非法');
    }
    if (dependencyNames.has(dependency.name)) fail(`manifest Python 依赖重复：${dependency.name}`);
    dependencyNames.add(dependency.name);
  }
  if (!/^[0-9a-f]{40,64}$/i.test(body.git_commit) || !/^[0-9a-f]{40,64}$/i.test(body.git_tree)) fail('manifest Git commit/tree 非法');
  if (!body.inputs || typeof body.inputs !== 'object') fail('manifest inputs 缺失');
  const seen = new Set();
  for (const file of body.files) {
    if (!file || typeof file !== 'object' || typeof file.path !== 'string' || !Number.isSafeInteger(file.size) || file.size < 0 || !/^[a-f0-9]{64}$/.test(file.sha256)) fail('manifest 文件条目非法');
    assertSafeRelative(file.path, 'manifest 文件');
    if (seen.has(file.path)) fail(`manifest 文件路径重复：${file.path}`);
    seen.add(file.path);
  }
  if (!body.files.every((file, index, list) => index === 0 || stableCompare(list[index - 1].path, file.path) < 0)) fail('manifest 文件必须按字节序严格排序');
  return body;
}

function writeAtomically(destination, content) {
  const temporary = `${destination}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(temporary, content, { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(temporary, destination);
  } finally {
    try { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); } catch (_) { /* best effort */ }
  }
}

function generateArtifactManifest(options = {}) {
  const root = repositoryRoot(options.root || process.cwd());
  const staging = path.resolve(options.staging || '');
  if (!options.staging) fail('--staging 必填');
  const output = path.resolve(options.output || path.join(staging, DEFAULT_MANIFEST_NAME));
  if (!isWithin(output, staging) || path.dirname(output) !== staging) fail('manifest 必须位于 staging 根目录，且不能使用路径穿越');
  assertPlainDirectory(staging, 'staging 目录');
  const provenance = currentProvenance(root);
  const contract = loadReleaseContract(root);
  if (options.pythonTarget && options.pythonTarget !== contract.toolchain.python_version) fail('调用方 Python 版本与受控工具链不一致');
  if (options.pyinstallerVersion && options.pyinstallerVersion !== contract.toolchain.pyinstaller_version) fail('调用方 PyInstaller 版本与受控工具链不一致');
  const body = manifestBody({
    provenance,
    contract,
    files: listArtifactFiles(staging, output)
  });
  const manifest = sealManifest(body);
  writeAtomically(output, canonicalJson(manifest));
  return { manifestPath: output, manifest, manifest_sha256: manifest.manifest_sha256 };
}

function verifyArtifactManifest(options = {}) {
  if (!options.staging || !options.manifest) fail('--staging 和 --manifest 必填');
  const root = repositoryRoot(options.root || process.cwd());
  const staging = path.resolve(options.staging);
  const manifestPath = path.resolve(options.manifest);
  if (!isWithin(manifestPath, staging) || path.dirname(manifestPath) !== staging) fail('manifest 必须位于 staging 根目录');
  assertPlainFile(manifestPath, 'manifest');
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    fail(`manifest 不是有效 JSON：${error.message}`);
  }
  const body = assertManifestShape(manifest);
  const provenance = currentProvenance(root);
  const contract = loadReleaseContract(root);
  const expected = manifestBody({
    provenance,
    contract,
    files: listArtifactFiles(staging, manifestPath)
  });
  if (canonicalJson(expected) !== canonicalJson(body)) fail('ML 工件 manifest 与当前仓库或 staging 内容不一致');
  return { manifestPath, file_count: body.files.length, manifest_sha256: manifest.manifest_sha256 };
}

function parseArgs(argv) {
  const result = {};
  const command = argv.shift();
  if (command !== 'generate' && command !== 'verify') fail('用法：ml-artifact-manifest.js <generate|verify> --staging <目录> [参数]');
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!key.startsWith('--')) fail(`未知参数：${key}`);
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) fail(`${key} 必须指定值`);
    result[key.slice(2).replace(/-([a-z])/g, (_, char) => char.toUpperCase())] = value;
    index += 1;
  }
  return { command, options: result };
}

if (require.main === module) {
  try {
    const { command, options } = parseArgs(process.argv.slice(2));
    const result = command === 'generate' ? generateArtifactManifest(options) : verifyArtifactManifest(options);
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    process.stderr.write(`[ml-artifact-manifest] ${error.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = { generateArtifactManifest, verifyArtifactManifest, listArtifactFiles, sha256, workingMatchesCommittedBlob };
