'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const rootDir = path.resolve(__dirname, '..');
const packageJson = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const electronVersion = packageJson.devDependencies.electron;
const betterSqliteVersion = packageJson.dependencies['better-sqlite3'];
const targetPlatform = 'win32';
const targetArch = 'x64';
const sourceModuleDir = path.join(rootDir, 'node_modules', 'better-sqlite3');
const nodeAddonApiDir = path.join(rootDir, 'node_modules', 'node-addon-api');
const rebuildCli = path.join(rootDir, 'node_modules', '@electron', 'rebuild', 'lib', 'cli.js');

if (!fs.existsSync(sourceModuleDir) || !fs.existsSync(nodeAddonApiDir) || !fs.existsSync(rebuildCli)) {
  throw new Error('原生模块重建依赖不完整，请先执行 npm ci');
}
if (process.platform !== targetPlatform || process.arch !== targetArch) {
  throw new Error(`发布原生模块只允许在 ${targetPlatform}/${targetArch} 构建，当前为 ${process.platform}/${process.arch}`);
}
for (const modulePath of [sourceModuleDir, nodeAddonApiDir]) {
  if (fs.lstatSync(modulePath).isSymbolicLink()) {
    throw new Error(`拒绝从 reparse/junction 模块目录重建: ${modulePath}`);
  }
  const realProjectRoot = fs.realpathSync(rootDir);
  const realModulePath = fs.realpathSync(modulePath);
  if (!realModulePath.startsWith(`${realProjectRoot}${path.sep}`)) {
    throw new Error(`拒绝从项目 realpath 外的模块目录重建: ${realModulePath}`);
  }
}
const installedBetterSqliteVersion = JSON.parse(
  fs.readFileSync(path.join(sourceModuleDir, 'package.json'), 'utf8'),
).version;
if (installedBetterSqliteVersion !== betterSqliteVersion) {
  throw new Error(`better-sqlite3 声明/安装版本不一致: ${betterSqliteVersion}/${installedBetterSqliteVersion}`);
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-electron-rebuild-'));
const tempModules = path.join(tempRoot, 'node_modules');
const tempModuleDir = path.join(tempModules, 'better-sqlite3');
const sourceBuildDir = path.join(sourceModuleDir, 'build');
const sourcePrebuild = path.join(sourceModuleDir, 'prebuilds', `${targetPlatform}-${targetArch}.node`);

const realTempRoot = fs.realpathSync(tempRoot);
if (realTempRoot.startsWith('\\\\')) {
  fs.rmSync(tempRoot, { recursive: true, force: true });
  throw new Error(`原生模块临时构建目录必须是本地路径，当前为 ${realTempRoot}`);
}

function assertInsideModule(candidate) {
  const resolved = path.resolve(candidate);
  const prefix = `${path.resolve(sourceModuleDir)}${path.sep}`;
  if (!resolved.startsWith(prefix)) {
    throw new Error(`拒绝在 better-sqlite3 目录外回填: ${resolved}`);
  }
}

function atomicReplaceFile(source, target, expectedHash) {
  assertInsideModule(target);
  const nonce = `${process.pid}-${crypto.randomUUID()}`;
  const staging = `${target}.stage-${nonce}`;
  const backup = `${target}.backup-${nonce}`;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  try {
    fs.copyFileSync(source, staging);
    const stagingHash = crypto.createHash('sha256').update(fs.readFileSync(staging)).digest('hex');
    if (stagingHash !== expectedHash) throw new Error('原生模块 staging 文件哈希不一致');
    if (fs.existsSync(target)) fs.renameSync(target, backup);
    try {
      fs.renameSync(staging, target);
    } catch (error) {
      try {
        if (fs.existsSync(backup)) fs.renameSync(backup, target);
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          `原生模块文件替换及回滚均失败；保留备份供人工恢复: ${backup}`,
        );
      }
      throw new Error(`原生模块文件替换失败，已恢复旧文件: ${target}`, { cause: error });
    }
    fs.rmSync(backup, { force: true });
  } finally {
    fs.rmSync(staging, { force: true });
  }
}

function atomicReplaceBuild(source, target, expectedHash) {
  assertInsideModule(target);
  const nonce = `${process.pid}-${crypto.randomUUID()}`;
  const staging = `${target}.stage-${nonce}`;
  const backup = `${target}.backup-${nonce}`;
  try {
    fs.cpSync(source, staging, { recursive: true });
    const stagedBinary = path.join(staging, 'Release', 'better_sqlite3.node');
    const stagingHash = crypto.createHash('sha256').update(fs.readFileSync(stagedBinary)).digest('hex');
    if (stagingHash !== expectedHash) throw new Error('原生模块 build staging 哈希不一致');
    if (fs.existsSync(target)) fs.renameSync(target, backup);
    try {
      fs.renameSync(staging, target);
    } catch (error) {
      try {
        if (fs.existsSync(backup)) fs.renameSync(backup, target);
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          `原生模块 build 替换及回滚均失败；保留备份供人工恢复: ${backup}`,
        );
      }
      throw new Error(`原生模块 build 替换失败，已恢复旧目录: ${target}`, { cause: error });
    }
    fs.rmSync(backup, { recursive: true, force: true });
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

try {
  fs.mkdirSync(tempModules, { recursive: true });
  fs.cpSync(sourceModuleDir, tempModuleDir, { recursive: true });
  fs.cpSync(nodeAddonApiDir, path.join(tempModules, 'node-addon-api'), { recursive: true });

  // better-sqlite3 13 自带 N-API 预编译件；临时副本中删掉它和 build，
  // 让 binding.gyp 确实走 Electron headers 的源码编译，成功后再原子回填。
  fs.rmSync(path.join(tempModuleDir, 'build'), { recursive: true, force: true });
  fs.rmSync(path.join(tempModuleDir, 'prebuilds'), { recursive: true, force: true });
  fs.writeFileSync(path.join(tempRoot, 'package.json'), JSON.stringify({
    private: true,
    dependencies: {
      'better-sqlite3': betterSqliteVersion,
      'node-addon-api': JSON.parse(
        fs.readFileSync(path.join(nodeAddonApiDir, 'package.json'), 'utf8'),
      ).version,
    },
  }, null, 2));

  const result = spawnSync(process.execPath, [
    rebuildCli,
    '--version', electronVersion,
    '--module-dir', tempRoot,
    '--platform', targetPlatform,
    '--arch', targetArch,
    '--force',
    '--only', 'better-sqlite3',
    '--build-from-source',
  ], {
    cwd: tempRoot,
    stdio: 'inherit',
    shell: false,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`@electron/rebuild 退出码 ${result.status}`);
  }

  const nativeBinary = path.join(tempModuleDir, 'build', 'Release', 'better_sqlite3.node');
  if (!fs.existsSync(nativeBinary)) {
    throw new Error('重建成功但未找到 better_sqlite3.node');
  }

  const hash = crypto.createHash('sha256').update(fs.readFileSync(nativeBinary)).digest('hex');
  // lib/binding.js 优先加载 prebuilds，因此先原子替换该文件，再替换 build 目录。
  // 任一步骤中断都不会暴露半复制的可加载路径。
  atomicReplaceFile(nativeBinary, sourcePrebuild, hash);
  atomicReplaceBuild(path.join(tempModuleDir, 'build'), sourceBuildDir, hash);
  console.log(`Electron ${electronVersion} 原生模块重建完成: better-sqlite3 ${betterSqliteVersion}, sha256=${hash}`);
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
