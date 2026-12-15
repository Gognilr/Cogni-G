#!/usr/bin/env node
'use strict';

const childProcess = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { generateArtifactManifest, verifyArtifactManifest } = require('./ml-artifact-manifest');
const { assertNoBundledModels } = require('./bundled-models-policy');
const { loadReleaseContract } = require('./ml-supply-chain');

const ROOT = path.resolve(__dirname, '..');
const TEMP_PREFIX = 'cognig-ml-release-';

function pythonUtf8Env() {
  return {
    ...process.env,
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8'
  };
}

function releaseError(message) {
  const error = new Error(message);
  error.code = 'ML_RELEASE_BUILD_ERROR';
  throw error;
}

function parseArgs(argv) {
  const command = argv.shift();
  if (!['check', 'prepare-wheelhouse', 'artifact', 'release'].includes(command)) {
    releaseError('用法：ml-release-build.js <check|prepare-wheelhouse|artifact|release> [--python <绝对路径>] [--wheelhouse <绝对路径>] [--staging <绝对路径>]');
  }
  const options = {};
  while (argv.length > 0) {
    const key = argv.shift();
    const value = argv.shift();
    if (!/^--(?:python|wheelhouse|staging)$/.test(key || '') || !value) releaseError(`非法参数：${key || ''}`);
    options[key.slice(2)] = value;
  }
  return { command, options };
}

function assertPlainFile(file, label) {
  if (!file || !path.isAbsolute(file)) releaseError(`${label} 必须是绝对路径`);
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch (_) {
    releaseError(`${label} 不存在：${file}`);
  }
  if (!stat.isFile() || stat.isSymbolicLink()) releaseError(`${label} 必须是普通文件：${file}`);
  return path.resolve(file);
}

function assertPlainDirectory(directory, label) {
  if (!directory || !path.isAbsolute(directory)) releaseError(`${label} 必须是绝对路径`);
  let stat;
  try {
    stat = fs.lstatSync(directory);
  } catch (_) {
    releaseError(`${label} 不存在：${directory}`);
  }
  if (!stat.isDirectory() || stat.isSymbolicLink()) releaseError(`${label} 必须是普通目录：${directory}`);
  return path.resolve(directory);
}

function run(executable, args, options = {}) {
  const capture = options.capture || options.sensitive;
  const result = childProcess.spawnSync(executable, args, {
    cwd: options.cwd || ROOT,
    env: options.env || process.env,
    encoding: 'utf8',
    windowsHide: true,
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit'
  });
  if (result.error) releaseError(`命令启动失败：${executable} ${result.error.message}`);
  if (result.status !== 0) {
    const detail = options.capture && !options.sensitive ? `${result.stdout || ''}\n${result.stderr || ''}`.trim() : '';
    const command = options.sensitive ? executable : `${executable} ${args.join(' ')}`;
    releaseError(`命令失败（exit ${result.status}）：${command}${detail ? `\n${detail}` : ''}`);
  }
  return options.capture ? String(result.stdout || '').trim() : '';
}

/**
 * Windows 上**不能**直接 spawn `.cmd`：Node 20+ 为缓解命令注入（CVE-2024-27980）
 * 禁止了不带 shell 的批处理启动，`spawnSync('npm.cmd')` 直接 EINVAL。
 * 本脚本原先三处走 `npm.cmd` / `electron-builder.cmd`，因此在**当前锁定的 Node 24
 * 工具链上 `npm run dist` 一次都跑不起来**（`check` 子命令读的是契约常量、不真的起 npm，
 * 所以它一直是绿的，掩盖了这件事）。
 *
 * 修法是绕开批处理外壳、直接用当前 Node 跑对应的 JS 入口，**不是加 `shell: true`**——
 * 那等于把刚被缓解掉的注入面重新打开，而这里是发布路径。
 */
function nodeScript(...segments) {
  return path.join(...segments);
}

/** npm 的 JS 入口。POSIX 上 `npm` 本身就是可执行文件，无需绕道。 */
function npmCommand() {
  if (process.platform !== 'win32') return { executable: 'npm', prefix: [] };
  const cli = nodeScript(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (!fs.existsSync(cli)) releaseError(`未找到 npm CLI 入口：${cli}`);
  return { executable: process.execPath, prefix: [cli] };
}

function runNpm(args, options = {}) {
  const { executable, prefix } = npmCommand();
  return run(executable, [...prefix, ...args], options);
}

function assertPython(python, contract) {
  const executable = assertPlainFile(python, 'COGNIG_PYTHON_EXE');
  const probe = run(executable, ['-c', 'import json,platform,sys; print(json.dumps({"version":platform.python_version(),"arch":platform.machine(),"prefix":sys.prefix}))'], { capture: true });
  let actual;
  try {
    actual = JSON.parse(probe);
  } catch (_) {
    releaseError(`Python 探针输出非法：${probe}`);
  }
  if (actual.version !== contract.toolchain.python_version || actual.arch.toUpperCase() !== contract.toolchain.python_arch) {
    releaseError(`Python 工具链不匹配：需要 ${contract.toolchain.python_version} ${contract.toolchain.python_arch}，实际 ${actual.version} ${actual.arch}`);
  }
  const pipVersion = run(executable, ['-m', 'pip', '--version'], { capture: true }).match(/^pip\s+([^\s]+)/)?.[1];
  if (pipVersion !== contract.toolchain.pip_version) {
    releaseError(`基础 Python 必须内置 pip ${contract.toolchain.pip_version}，实际 ${pipVersion || 'unknown'}`);
  }
  return executable;
}

function assertWheelhouse(directory) {
  const wheelhouse = assertPlainDirectory(directory, 'COGNIG_ML_WHEELHOUSE');
  const entries = fs.readdirSync(wheelhouse, { withFileTypes: true });
  if (entries.length === 0) releaseError('受控 wheelhouse 为空');
  for (const entry of entries) {
    if (!entry.isFile() || !/\.whl$/i.test(entry.name)) {
      releaseError(`受控 wheelhouse 只能包含普通 wheel 文件：${entry.name}`);
    }
  }
  return wheelhouse;
}

function assertCleanRepository() {
  const status = run('git', ['status', '--porcelain=v1', '--untracked-files=all'], { capture: true });
  if (status) releaseError('正式 ML/Electron 发布必须从完全 clean 的 commit 构建');
}

function assertNodeToolchain(contract) {
  const nodeVersion = process.version.replace(/^v/, '');
  if (nodeVersion !== contract.toolchain.node_version) {
    releaseError(`Node 版本不匹配：需要 ${contract.toolchain.node_version}，实际 ${nodeVersion}`);
  }
  const npmVersion = runNpm(['--version'], { capture: true });
  if (npmVersion !== contract.toolchain.npm_version) {
    releaseError(`npm 版本不匹配：需要 ${contract.toolchain.npm_version}，实际 ${npmVersion}`);
  }
}

function createTempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), TEMP_PREFIX));
}

function safeRemoveTemp(directory) {
  const resolved = path.resolve(directory);
  const relative = path.relative(path.resolve(os.tmpdir()), resolved);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !path.basename(resolved).startsWith(TEMP_PREFIX)) {
    releaseError(`拒绝清理非本次系统临时目录：${resolved}`);
  }
  fs.rmSync(resolved, { recursive: true, force: true });
}

function resolveInputs(options, contract) {
  const python = assertPython(path.resolve(options.python || process.env.COGNIG_PYTHON_EXE || ''), contract);
  const wheelhouse = assertWheelhouse(path.resolve(options.wheelhouse || process.env.COGNIG_ML_WHEELHOUSE || ''));
  return { python, wheelhouse };
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function writeJsonExclusive(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
}

function packageNameFromLockPath(lockPath) {
  const normalized = String(lockPath).split('\\').join('/');
  const marker = '/node_modules/';
  const offset = normalized.lastIndexOf(marker);
  const tail = offset >= 0 ? normalized.slice(offset + marker.length) : normalized.replace(/^node_modules\//, '');
  const parts = tail.split('/');
  return parts[0].startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0];
}

function writeReleaseEvidence(staging, contract) {
  const evidence = path.join(staging, 'release-evidence');
  fs.mkdirSync(evidence);
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  const nodeComponents = Object.entries(lock.packages || {})
    .filter(([lockPath, entry]) => /(?:^|[\\/])node_modules[\\/]/.test(lockPath) && entry && entry.version)
    .map(([lockPath, entry]) => ({
      ecosystem: 'npm',
      name: packageNameFromLockPath(lockPath),
      version: String(entry.version),
      integrity: entry.integrity || null,
      development: entry.dev === true
    }))
    .sort((left, right) => `${left.name}@${left.version}`.localeCompare(`${right.name}@${right.version}`, 'en'));
  const pythonComponents = contract.dependencies.map(entry => ({
    ecosystem: 'pypi',
    name: entry.name,
    version: entry.version,
    sha256: [...entry.hashes]
  }));
  writeJsonExclusive(path.join(evidence, 'release-sbom.json'), {
    schema: 'cognig-release-sbom-v1',
    components: [...nodeComponents, ...pythonComponents]
  });

  const commit = run('git', ['rev-parse', 'HEAD'], { capture: true });
  const tree = run('git', ['rev-parse', 'HEAD^{tree}'], { capture: true });
  const sourceDateEpoch = run('git', ['show', '-s', '--format=%ct', 'HEAD'], { capture: true });
  writeJsonExclusive(path.join(evidence, 'release-provenance.json'), {
    schema: 'cognig-release-provenance-v1',
    git_commit: commit,
    git_tree: tree,
    source_date_epoch: Number.parseInt(sourceDateEpoch, 10),
    builder: {
      node: contract.toolchain.node_version,
      npm: contract.toolchain.npm_version,
      python: contract.toolchain.python_version,
      python_arch: contract.toolchain.python_arch,
      pip: contract.toolchain.pip_version,
      pyinstaller: contract.toolchain.pyinstaller_version
    },
    inputs: {
      package_lock_sha256: sha256File(path.join(ROOT, 'package-lock.json')),
      requirements_lock_sha256: sha256File(contract.lockPath)
    }
  });
  return evidence;
}

function writeReleaseArtifactChecksums(releaseOutput) {
  const releaseDirectory = assertPlainDirectory(releaseOutput, 'Electron release 输出');
  const checksumPath = path.join(releaseDirectory, 'release-artifacts.json');
  if (fs.existsSync(checksumPath)) releaseError('release-artifacts.json 已存在，拒绝混入历史发布证据');
  const files = fs.readdirSync(releaseDirectory, { withFileTypes: true })
    .filter(entry => entry.isFile() && /\.(?:exe|msi|blockmap|ya?ml)$/i.test(entry.name))
    .map(entry => ({
      path: entry.name,
      size: fs.statSync(path.join(releaseDirectory, entry.name)).size,
      sha256: sha256File(path.join(releaseDirectory, entry.name))
    }))
    .sort((left, right) => left.path.localeCompare(right.path, 'en'));
  if (!files.some(file => /\.(?:exe|msi)$/i.test(file.path))) {
    releaseError('Electron release 未生成 Windows 安装包');
  }
  writeJsonExclusive(checksumPath, {
    schema: 'cognig-release-artifacts-v1',
    git_commit: run('git', ['rev-parse', 'HEAD'], { capture: true }),
    files
  });
}

function copyDirectoryStrict(source, destination, label) {
  const root = assertPlainDirectory(source, label);
  fs.cpSync(root, destination, {
    recursive: true,
    errorOnExist: true,
    force: false,
    filter: candidate => {
      const stat = fs.lstatSync(candidate);
      if (stat.isSymbolicLink()) releaseError(`${label} 包含符号链接或 reparse point：${candidate}`);
      return stat.isDirectory() || stat.isFile();
    }
  });
}

// R14（2026-09-29 负责人裁定）：正式包同样不带随包模型与数据池（仓库 ml/models 全是种子合成数据训练的，
// 按 R6/R1 永不上岗、契约已停用）。staging 只放空的 ml_models，唯一判据见 scripts/bundled-models-policy.js。

function prepareWheelhouse(options, contract) {
  const python = assertPython(path.resolve(options.python || process.env.COGNIG_PYTHON_EXE || ''), contract);
  const destination = path.resolve(options.wheelhouse || process.env.COGNIG_ML_WHEELHOUSE || '');
  if (!path.isAbsolute(options.wheelhouse || process.env.COGNIG_ML_WHEELHOUSE || '')) {
    releaseError('prepare-wheelhouse 必须指定绝对输出目录');
  }
  if (fs.existsSync(destination)) releaseError('wheelhouse 输出目录必须不存在，拒绝混入历史 wheel');
  fs.mkdirSync(destination, { recursive: false });
  try {
    run(python, [
      '-m', 'pip', 'download',
      '--require-hashes',
      '--only-binary=:all:',
      '--dest', destination,
      '-r', contract.lockPath
    ], { env: pythonUtf8Env() });
    assertWheelhouse(destination);
  } catch (error) {
    fs.rmSync(destination, { recursive: true, force: true });
    throw error;
  }
  return destination;
}

function findWindowsSignTool() {
  const kitsRoot = process.env['ProgramFiles(x86)']
    ? path.join(process.env['ProgramFiles(x86)'], 'Windows Kits', '10', 'bin')
    : 'C:\\Program Files (x86)\\Windows Kits\\10\\bin';
  if (!fs.existsSync(kitsRoot)) return null;
  const versions = fs.readdirSync(kitsRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^\d+\.\d+\.\d+\.\d+$/.test(entry.name))
    .map(entry => entry.name)
    .sort()
    .reverse();
  for (const ver of versions) {
    const candidate = path.join(kitsRoot, ver, 'x64', 'signtool.exe');
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function signWindowsExecutableIfConfigured(executable, tempRoot) {
  if (process.platform !== 'win32') return false;
  const cscLink = String(process.env.CSC_LINK || '').trim();
  const cscPassword = String(process.env.CSC_KEY_PASSWORD || '');
  if (!cscLink) return false;
  if (!cscPassword) releaseError('已设置 CSC_LINK 但缺少 CSC_KEY_PASSWORD，无法在封签前对 ml_server.exe 签名');
  const signtool = findWindowsSignTool();
  if (!signtool) releaseError('未找到 Windows SDK signtool.exe，无法在封签前对 ml_server.exe 签名');
  let pfxPath = cscLink;
  let tempPfx = null;
  if (!fs.existsSync(cscLink)) {
    const normalized = cscLink.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
    tempPfx = path.join(tempRoot, 'csc-signing.pfx');
    fs.writeFileSync(tempPfx, Buffer.from(normalized, 'base64'), { mode: 0o600 });
    pfxPath = tempPfx;
  }
  try {
    run(signtool, [
      'sign', '/fd', 'SHA256', '/td', 'SHA256',
      '/tr', process.env.COGNIG_SIGN_TIMESTAMP_URL || 'http://timestamp.digicert.com',
      '/f', pfxPath, '/p', cscPassword, executable
    ], { sensitive: true });
    const verifyStatus = run('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      `(Get-AuthenticodeSignature -LiteralPath '${executable.replace(/'/g, "''")}').Status`
    ], { capture: true });
    if (verifyStatus !== 'Valid') {
      releaseError(`ml_server.exe 签名校验未通过：status=${verifyStatus}`);
    }
    return true;
  } finally {
    if (tempPfx && fs.existsSync(tempPfx)) fs.rmSync(tempPfx, { force: true });
  }
}

function buildArtifactInTemp(options, contract) {
  const { python, wheelhouse } = resolveInputs(options, contract);
  assertNodeToolchain(contract);
  assertCleanRepository();
  const tempRoot = createTempRoot();
  try {
    const venv = path.join(tempRoot, 'venv');
    run(python, ['-m', 'venv', venv]);
    const isolatedPython = path.join(venv, process.platform === 'win32' ? 'Scripts' : 'bin', process.platform === 'win32' ? 'python.exe' : 'python');
    assertPython(isolatedPython, contract);
    run(isolatedPython, [
      '-m', 'pip', 'install',
      '--no-index',
      '--find-links', wheelhouse,
      '--require-hashes',
      '--only-binary=:all:',
      '--no-cache-dir',
      '-r', contract.lockPath
    ], { env: pythonUtf8Env() });
    run(isolatedPython, ['-m', 'pip', 'check']);
    const pyinstallerVersion = run(isolatedPython, ['-m', 'PyInstaller', '--version'], { capture: true });
    if (pyinstallerVersion !== contract.toolchain.pyinstaller_version) {
      releaseError(`隔离环境 PyInstaller 版本不匹配：${pyinstallerVersion}`);
    }

    const dist = path.join(tempRoot, 'pyinstaller-dist');
    const work = path.join(tempRoot, 'pyinstaller-work');
    run(isolatedPython, [
      '-m', 'PyInstaller',
      '--clean',
      '--noconfirm',
      '--distpath', dist,
      '--workpath', work,
      path.join(ROOT, 'ml', 'ml_server.spec')
    ], { cwd: path.join(ROOT, 'ml') });
    const pyinstallerOutput = assertPlainDirectory(path.join(dist, 'ml_server'), 'PyInstaller 输出');
    const staging = path.join(tempRoot, 'staging');
    fs.mkdirSync(staging);
    copyDirectoryStrict(pyinstallerOutput, path.join(staging, 'ml_server'), 'PyInstaller 输出');
    const stagedModels = path.join(staging, 'ml_models');
    fs.mkdirSync(stagedModels);
    assertNoBundledModels(stagedModels, releaseError);
    const executable = assertPlainFile(
      path.join(staging, 'ml_server', process.platform === 'win32' ? 'ml_server.exe' : 'ml_server'),
      'ML 入口程序'
    );
    // Q-237：必须在生成 ml-artifact.manifest.json 哈希封签之前完成 ml_server.exe 数字签名，
    // 否则事后补签会破坏清单哈希，不签则导致已发布客户端携带未签名侧车二进制。
    signWindowsExecutableIfConfigured(executable, tempRoot);
    const evidence = writeReleaseEvidence(staging, contract);
    // R14：探针启动侧车时可能创建工艺子目录，不能让运行时写入待封签的 ml_models。
    const probeModels = path.join(tempRoot, 'probe-models');
    fs.mkdirSync(probeModels);
    run(isolatedPython, [
      path.join(ROOT, 'scripts', 'probe-ml-artifact.py'),
      executable,
      probeModels,
      path.join(evidence, 'ml-capabilities.json')
    ]);
    assertNoBundledModels(stagedModels, releaseError);
    const generated = generateArtifactManifest({ root: ROOT, staging });
    verifyArtifactManifest({ root: ROOT, staging, manifest: generated.manifestPath });
    return { tempRoot, staging, manifest: generated.manifestPath };
  } catch (error) {
    safeRemoveTemp(tempRoot);
    throw error;
  }
}

function publishArtifact(options, contract) {
  const requested = options.staging || process.env.COGNIG_ML_STAGING;
  if (!requested || !path.isAbsolute(requested)) releaseError('artifact 必须指定不存在的绝对 staging 输出目录');
  const output = path.resolve(requested);
  if (fs.existsSync(output)) releaseError('artifact staging 已存在，拒绝覆盖历史工件');
  const built = buildArtifactInTemp(options, contract);
  try {
    fs.cpSync(built.staging, output, { recursive: true, errorOnExist: true, force: false });
    verifyArtifactManifest({
      root: ROOT,
      staging: output,
      manifest: path.join(output, 'ml-artifact.manifest.json')
    });
    return output;
  } catch (error) {
    fs.rmSync(output, { recursive: true, force: true });
    throw error;
  } finally {
    safeRemoveTemp(built.tempRoot);
  }
}

function buildRelease(options, contract) {
  assertNodeToolchain(contract);
  let built;
  const suppliedStaging = options.staging || process.env.COGNIG_ML_STAGING;
  if (suppliedStaging) {
    assertCleanRepository();
    const staging = assertPlainDirectory(path.resolve(suppliedStaging), 'COGNIG_ML_STAGING');
    const manifest = assertPlainFile(path.join(staging, 'ml-artifact.manifest.json'), 'ML artifact manifest');
    assertNoBundledModels(path.join(staging, 'ml_models'), releaseError);
    verifyArtifactManifest({ root: ROOT, staging, manifest });
    built = { tempRoot: null, staging, manifest };
  } else {
    built = buildArtifactInTemp(options, contract);
  }
  try {
    runNpm(['run', 'build']);
    // 同上：不走 `node_modules/.bin/electron-builder.cmd`，直接跑它的 JS 入口。
    const builder = path.join(ROOT, 'node_modules', 'electron-builder', 'out', 'cli', 'cli.js');
    assertPlainFile(builder, 'electron-builder');
    const packageJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const commit = run('git', ['rev-parse', 'HEAD'], { capture: true });
    const releaseOutput = path.join(ROOT, 'release', `${packageJson.version}-${commit.slice(0, 12)}`);
    if (fs.existsSync(releaseOutput)) releaseError(`提交对应 release 输出已存在，拒绝混入历史产物：${releaseOutput}`);
    const releaseEnv = {
      ...process.env,
      COGNIG_ML_ARTIFACT_STAGING: built.staging,
      COGNIG_ML_ARTIFACT_MANIFEST: built.manifest,
      COGNIG_RELEASE_OUTPUT: releaseOutput
    };
    verifyArtifactManifest({ root: ROOT, staging: built.staging, manifest: built.manifest });
    assertNoBundledModels(path.join(built.staging, 'ml_models'), releaseError);
    run(process.execPath, [builder, '--config', path.join(ROOT, 'scripts', 'electron-builder-release.cjs')], { env: releaseEnv });
    verifyArtifactManifest({ root: ROOT, staging: built.staging, manifest: built.manifest });
    assertNoBundledModels(path.join(built.staging, 'ml_models'), releaseError);
    writeReleaseArtifactChecksums(releaseOutput);
  } finally {
    if (built.tempRoot) safeRemoveTemp(built.tempRoot);
  }
}

function main(argv) {
  const { command, options } = parseArgs(argv);
  const contract = loadReleaseContract(ROOT);
  if (command === 'check') {
    process.stdout.write(`${JSON.stringify({
      python_version: contract.toolchain.python_version,
      python_arch: contract.toolchain.python_arch,
      pyinstaller_version: contract.toolchain.pyinstaller_version,
      node_version: contract.toolchain.node_version,
      npm_version: contract.toolchain.npm_version,
      dependency_count: contract.dependencies.length
    })}\n`);
  } else if (command === 'prepare-wheelhouse') {
    process.stdout.write(`${prepareWheelhouse(options, contract)}\n`);
  } else if (command === 'artifact') {
    process.stdout.write(`${publishArtifact(options, contract)}\n`);
  } else {
    buildRelease(options, contract);
  }
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`[ml-release-build] ${error.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = {
  assertPython,
  assertWheelhouse,
  buildArtifactInTemp,
  buildRelease,
  parseArgs,
  prepareWheelhouse,
  publishArtifact,
  safeRemoveTemp,
  signWindowsExecutableIfConfigured,
};
