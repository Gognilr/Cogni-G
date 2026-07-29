'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const projectDir = path.resolve(process.argv[2] || process.cwd());
const projectPackage = JSON.parse(fs.readFileSync(path.join(projectDir, 'package.json'), 'utf8'));
const expectedVersion = projectPackage.devDependencies && projectPackage.devDependencies.electron;
if (!/^\d+\.\d+\.\d+$/.test(expectedVersion || '')) {
  throw new Error('package.json 必须精确锁定 Electron 版本');
}

const electronDir = path.join(projectDir, 'node_modules', 'electron');
const electronPackage = JSON.parse(fs.readFileSync(path.join(electronDir, 'package.json'), 'utf8'));
if (electronPackage.version !== expectedVersion) {
  throw new Error(`Electron 声明/安装版本不一致: ${expectedVersion}/${electronPackage.version}`);
}

const platform = process.platform;
const arch = process.arch;
const installScript = path.join(electronDir, 'install.js');
const pathFile = path.join(electronDir, 'path.txt');
const distDir = path.join(electronDir, 'dist');
const expectedBinary = path.join(distDir, platform === 'win32' ? 'electron.exe' : 'electron');
const checksumFile = path.join(electronDir, 'checksums.json');

function assertPinnedArchiveChecksum() {
  const archiveName = `electron-v${expectedVersion}-${platform}-${arch}.zip`;
  const checksums = JSON.parse(fs.readFileSync(checksumFile, 'utf8'));
  if (!/^[0-9a-f]{64}$/i.test(String(checksums[archiveName] || ''))) {
    throw new Error(`Electron 官方 checksums.json 缺少固定工件: ${archiveName}`);
  }
}

function binaryIsReady() {
  if (!fs.existsSync(pathFile) || !fs.existsSync(expectedBinary)) return false;
  const relativeBinary = fs.readFileSync(pathFile, 'utf8').trim();
  const resolvedBinary = path.resolve(electronDir, 'dist', relativeBinary);
  if (resolvedBinary !== path.resolve(expectedBinary)) return false;
  const version = spawnSync(expectedBinary, ['--version'], {
    // Windows 首次启动刚落盘的签名二进制时，Defender/磁盘扫描可能超过 30 秒；
    // 这里只放宽探测预算，版本、路径与固定 checksum 断言保持不变。
    encoding: 'utf8', windowsHide: true, timeout: 60_000,
  });
  return version.status === 0 && version.stdout.trim().replace(/^v/, '') === expectedVersion;
}

function officialInstallEnvironment() {
  const env = { ...process.env, ELECTRON_SKIP_BINARY_DOWNLOAD: '' };
  // Electron install.js treats either variable as permission to omit its pinned
  // checksums.json. Never inherit that bypass, nor a mirror/override that could
  // make a matching --version binary appear to be an official artifact.
  const forbidden = new Set([
    'electron_use_remote_checksums',
    'npm_config_electron_use_remote_checksums',
    'electron_mirror',
    'npm_config_electron_mirror',
    'electron_custom_dir',
    'npm_config_electron_custom_dir',
    'electron_custom_filename',
    'npm_config_electron_custom_filename',
    'electron_override_dist_path',
  ]);
  for (const key of Object.keys(env)) {
    if (forbidden.has(key.toLowerCase())) delete env[key];
  }
  return env;
}

function restoreBackup(backupDir) {
  if (!fs.existsSync(backupDir)) return;
  fs.rmSync(distDir, { recursive: true, force: true });
  fs.renameSync(backupDir, distDir);
}

function reinstallFromPinnedArchive() {
  assertPinnedArchiveChecksum();
  const backupDir = `${distDir}.untrusted-${process.pid}`;
  fs.rmSync(backupDir, { recursive: true, force: true });
  if (fs.existsSync(distDir)) fs.renameSync(distDir, backupDir);
  fs.rmSync(pathFile, { force: true });
  try {
    const install = spawnSync(process.execPath, [installScript], {
      cwd: electronDir,
      env: officialInstallEnvironment(),
      stdio: 'inherit',
      shell: false,
      timeout: 10 * 60_000,
    });
    if (install.error) throw install.error;
    if (install.status !== 0) throw new Error(`Electron 官方 install.js 退出码 ${install.status}`);
    if (!binaryIsReady()) throw new Error(`Electron ${expectedVersion} dist/path/version 校验失败`);
    fs.rmSync(backupDir, { recursive: true, force: true });
  } catch (error) {
    restoreBackup(backupDir);
    throw error;
  }
}

// Version output alone is not provenance. Always replace the existing runtime
// through Electron's pinned-checksum installer, which uses a verified cache when
// available and otherwise downloads the exact archive for this version/platform.
reinstallFromPinnedArchive();
console.log(`Electron ${expectedVersion} 官方固定 checksum 运行时校验通过: ${expectedBinary}`);

module.exports = { officialInstallEnvironment };
