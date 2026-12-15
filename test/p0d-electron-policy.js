'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const rootDir = path.resolve(__dirname, '..');
const targetElectron = '43.2.0';
const targetMajor = '43';

function readJson(relativePath) {
  return JSON.parse(fs.readFileSync(path.join(rootDir, relativePath), 'utf8'));
}

function readText(relativePath) {
  return fs.readFileSync(path.join(rootDir, relativePath), 'utf8');
}

function installedVersion(lock, packageName) {
  const entry = lock.packages && lock.packages[`node_modules/${packageName}`];
  assert.ok(entry && entry.version, `lockfile 缺少 ${packageName} 安装记录`);
  return entry.version;
}

function assertWebPreferences(source, label) {
  assert.match(source, /nodeIntegration\s*:\s*false/, `${label} 必须关闭 nodeIntegration`);
  assert.match(source, /contextIsolation\s*:\s*true/, `${label} 必须启用 contextIsolation`);
  assert.match(source, /sandbox\s*:\s*true/, `${label} 必须启用 sandbox`);
  assert.doesNotMatch(source, /nodeIntegration\s*:\s*true/, `${label} 不得重新启用 nodeIntegration`);
  assert.doesNotMatch(source, /contextIsolation\s*:\s*false/, `${label} 不得关闭 contextIsolation`);
  assert.doesNotMatch(source, /sandbox\s*:\s*false/, `${label} 不得关闭 sandbox`);
}

function assertNavigationGuards(source, label) {
  assert.match(
    source,
    /\.setWindowOpenHandler\s*\(\s*\(\s*\)\s*=>\s*\(\s*\{\s*action\s*:\s*['"]deny['"]\s*\}\s*\)\s*\)/,
    `${label} 新窗口处理器必须返回 deny`,
  );
  assert.match(source, /\.on\s*\(\s*['"]will-navigate['"]/, `${label} 必须拦截意外导航`);
  assert.match(source, /\.on\s*\(\s*['"]will-redirect['"]/, `${label} 必须拦截重定向`);
  assert.match(source, /\.preventDefault\s*\(\s*\)/, `${label} 导航处理器必须阻止非预期导航`);
}

function assertCsp(html, label) {
  assert.match(html, /Content-Security-Policy/i, `${label} 缺少 CSP`);
  assert.match(html, /object-src\s+'none'/i, `${label} CSP 必须禁用 object`);
  assert.match(html, /base-uri\s+'none'/i, `${label} CSP 必须禁用 base URI`);
}

const rootPackage = readJson('package.json');
const gatewayPackage = readJson('CdpGateway/package.json');
const rootLock = readJson('package-lock.json');
const gatewayLock = readJson('CdpGateway/package-lock.json');
const expectedEngines = { node: '24.14.1', npm: '11.11.0' };

assert.equal(rootPackage.devDependencies.electron, targetElectron, '主应用 Electron 必须精确锁定');
assert.equal(gatewayPackage.devDependencies.electron, targetElectron, 'Gateway Electron 必须精确锁定');
assert.equal(installedVersion(rootLock, 'electron'), targetElectron, '主应用 lockfile Electron 漂移');
assert.equal(installedVersion(gatewayLock, 'electron'), targetElectron, 'Gateway lockfile Electron 漂移');
assert.equal(targetElectron.split('.')[0], targetMajor);

assert.equal(rootPackage.devDependencies['electron-builder'], '26.15.3');
assert.equal(gatewayPackage.devDependencies['electron-builder'], '26.15.3');
assert.equal(installedVersion(rootLock, 'electron-builder'), '26.15.3');
assert.equal(installedVersion(gatewayLock, 'electron-builder'), '26.15.3');
assert.equal(rootPackage.devDependencies['@electron/rebuild'], '4.2.0');
assert.equal(installedVersion(rootLock, '@electron/rebuild'), '4.2.0');
assert.equal(rootPackage.dependencies['better-sqlite3'], '13.0.1');
assert.equal(installedVersion(rootLock, 'better-sqlite3'), '13.0.1');
assert.equal(rootPackage.devDependencies['electron-rebuild'], undefined, '不得保留停更的 electron-rebuild');
assert.deepEqual(rootPackage.engines, expectedEngines, '主应用 Node/npm 前置必须精确锁定');
assert.deepEqual(gatewayPackage.engines, expectedEngines, 'Gateway Node/npm 前置必须精确锁定');
assert.deepEqual(rootLock.packages[''].engines, expectedEngines, '主应用 lockfile engines 漂移');
assert.deepEqual(gatewayLock.packages[''].engines, expectedEngines, 'Gateway lockfile engines 漂移');
assert.equal(process.version, `v${expectedEngines.node}`, '当前 Node 与发布前置不一致');
const npmCli = process.env.npm_execpath
  || path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
assert.ok(fs.existsSync(npmCli), `无法定位 npm CLI: ${npmCli}`);
const npmVersion = spawnSync(process.execPath, [npmCli, '--version'], { encoding: 'utf8' });
assert.equal(npmVersion.status, 0, '无法读取 npm 版本');
assert.equal(npmVersion.stdout.trim(), expectedEngines.npm, '当前 npm 与发布前置不一致');
assert.match(rootPackage.scripts.postinstall, /ensure-electron-binary\.js/);
assert.match(rootPackage.scripts.postinstall, /rebuild-electron-native\.js/);
assert.match(gatewayPackage.scripts.postinstall, /ensure-electron-binary\.js/);
assert.match(rootPackage.scripts['verify:body'], /test:p0d-electron-runtime/);
assert.match(rootPackage.scripts['verify:nightly'], /npm run verify/);

for (const [relativePath, label] of [
  ['node_modules/electron', '主应用'],
  ['CdpGateway/node_modules/electron', 'Gateway'],
]) {
  assert.ok(fs.existsSync(path.join(rootDir, relativePath, 'path.txt')), `${label} Electron path.txt 缺失`);
  assert.ok(
    fs.existsSync(path.join(rootDir, relativePath, 'dist', 'electron.exe')),
    `${label} Electron 可执行文件缺失`,
  );
}

// P0-B 固定依赖属于同一发布基线，Electron 升级不得冲掉。
assert.equal(rootPackage.dependencies.xlsx, 'https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz');
assert.equal(rootPackage.dependencies['adm-zip'], '0.6.1');
assert.equal(installedVersion(rootLock, 'adm-zip'), '0.6.1');
assert.equal(rootPackage.dependencies.zod, '4.6.7');
assert.equal(installedVersion(rootLock, 'zod'), '4.6.7');
assert.equal(rootPackage.dependencies.uuid, '11.1.1');
assert.equal(installedVersion(rootLock, 'fast-uri'), '3.1.9');
assert.equal(installedVersion(gatewayLock, 'fast-uri'), '3.1.9');

const rootMain = readText('src/main/index.ts');
const reportWindow = readText('src/main/ipc/system.ts');
const gatewayMain = readText('CdpGateway/src/main/index.ts');
const ensureElectronScript = readText('scripts/ensure-electron-binary.js');
const rebuildNativeScript = readText('scripts/rebuild-electron-native.js');

assertWebPreferences(rootMain, '主应用主窗口');
assertWebPreferences(reportWindow, '主应用报告窗口');
assertWebPreferences(gatewayMain, 'Gateway 主窗口');
assert.match(rootMain, /preload\s*:\s*path\.join\(__dirname,\s*['"]preload\.js['"]\)/);
assert.match(gatewayMain, /preload\s*:\s*path\.join\(__dirname,\s*['"]preload\.js['"]\)/);
assertNavigationGuards(rootMain, '主应用主窗口');
assertNavigationGuards(reportWindow, '主应用报告窗口');
assertNavigationGuards(gatewayMain, 'Gateway 主窗口');
assert.match(rootMain, /fileURLToPath\s*\(\s*url\s*\)/, '主应用必须把 URL 转为本地路径后比较');
assert.match(rootMain, /_normPath\s*\(\s*targetPath\s*\)\s*===\s*_entryNorm/, '主应用必须只放行规范化入口');
assert.match(rootMain, /if\s*\(\s*!allowed\s*\)\s*\{[\s\S]*?preventDefault\s*\(\s*\)/, '主应用非 allowlist 导航必须阻止');
assert.match(gatewayMain, /parsed\.protocol\s*!==\s*['"]file:['"]/, 'Gateway 必须拒绝非 file 协议');
assert.match(gatewayMain, /fileURLToPath\s*\(\s*parsed\s*\)/, 'Gateway 必须把 URL 转为本地路径');
assert.match(gatewayMain, /candidate\.toLowerCase\(\)\s*===\s*expected\.toLowerCase\(\)/, 'Gateway 必须只放行本地入口');
assert.match(gatewayMain, /if\s*\(\s*!isGatewayEntryUrl\([^)]*\)\s*\)\s*event\.preventDefault\(\)/, 'Gateway 非 allowlist 导航必须阻止');
assertCsp(readText('src/renderer/index.html'), '主应用');
assertCsp(readText('CdpGateway/src/renderer/index.html'), 'Gateway');
assert.match(ensureElectronScript, /node_modules['"],\s*['"]electron['"]/);
assert.match(ensureElectronScript, /install\.js/);
assert.match(ensureElectronScript, /checksums\.json/);
assert.match(ensureElectronScript, /reinstallFromPinnedArchive\(\)/);
assert.match(ensureElectronScript, /delete env\[key\]/);
assert.match(ensureElectronScript, /electron_use_remote_checksums/);
assert.match(ensureElectronScript, /electron_mirror/);
assert.match(rebuildNativeScript, /const targetPlatform\s*=\s*['"]win32['"]/);
assert.match(rebuildNativeScript, /const targetArch\s*=\s*['"]x64['"]/);
assert.match(rebuildNativeScript, /fs\.realpathSync\(tempRoot\)/);
assert.match(rebuildNativeScript, /isSymbolicLink\s*\(\s*\)/);
assert.match(rebuildNativeScript, /AggregateError/);
assert.match(rebuildNativeScript, /atomicReplaceFile\(nativeBinary,\s*sourcePrebuild,\s*hash\)/);
assert.match(rebuildNativeScript, /atomicReplaceBuild\([^;]+sourceBuildDir,\s*hash\)/);

function writeEnsureFixture(root, options = {}) {
  const version = process.version.replace(/^v/, '');
  const electronDir = path.join(root, 'node_modules', 'electron');
  fs.mkdirSync(electronDir, { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ devDependencies: { electron: version } }));
  fs.writeFileSync(path.join(electronDir, 'package.json'), JSON.stringify({ version }));
  const checksumName = `electron-v${version}-${process.platform}-${process.arch}.zip`;
  fs.writeFileSync(path.join(electronDir, 'checksums.json'), JSON.stringify(
    options.badChecksum ? {} : { [checksumName]: 'a'.repeat(64) },
  ));
  const binary = path.join(electronDir, 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
  fs.mkdirSync(path.dirname(binary), { recursive: true });
  fs.copyFileSync(process.execPath, binary);
  if (process.platform !== 'win32') fs.chmodSync(binary, 0o755);
  fs.writeFileSync(path.join(electronDir, 'path.txt'), path.basename(binary));
  fs.writeFileSync(path.join(electronDir, 'install.js'), `
    const fs = require('node:fs');
    const path = require('node:path');
    if (process.env.electron_use_remote_checksums || process.env.npm_config_electron_use_remote_checksums || process.env.ELECTRON_MIRROR) process.exit(23);
    const dir = path.join(__dirname, 'dist');
    fs.mkdirSync(dir, { recursive: true });
    const binary = path.join(dir, process.platform === 'win32' ? 'electron.exe' : 'electron');
    fs.copyFileSync(process.execPath, binary);
    if (process.platform !== 'win32') fs.chmodSync(binary, 0o755);
    fs.writeFileSync(path.join(__dirname, 'path.txt'), path.basename(binary));
    fs.writeFileSync(path.join(__dirname, 'installed-from-pinned-checksum'), 'yes');
  `);
  return electronDir;
}

// Behavioural fixture: an existing same-version runtime must still be replaced;
// inherited checksum-bypass variables must not reach install.js.
const ensureScript = path.join(rootDir, 'scripts', 'ensure-electron-binary.js');
const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-p0d-ensure-'));
try {
  const fixtureElectron = writeEnsureFixture(fixtureRoot);
  const result = spawnSync(process.execPath, [ensureScript, fixtureRoot], {
    encoding: 'utf8',
    env: {
      ...process.env,
      electron_use_remote_checksums: '1',
      npm_config_electron_use_remote_checksums: '1',
      ELECTRON_MIRROR: 'https://untrusted.invalid',
      ELECTRON_USE_REMOTE_CHECKSUMS: '1',
    },
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.ok(fs.existsSync(path.join(fixtureElectron, 'installed-from-pinned-checksum')),
    '同版本现存 binary 仍必须经过受信安装器替换');

  const badRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-p0d-checksum-'));
  try {
    writeEnsureFixture(badRoot, { badChecksum: true });
    const bad = spawnSync(process.execPath, [ensureScript, badRoot], { encoding: 'utf8' });
    assert.notEqual(bad.status, 0, '缺失固定 checksum 必须硬失败');
    assert.match(`${bad.stderr}\n${bad.stdout}`, /checksums\.json/);
  } finally {
    fs.rmSync(badRoot, { recursive: true, force: true });
  }
} finally {
  fs.rmSync(fixtureRoot, { recursive: true, force: true });
}

console.log('P0-D Electron 43 版本锁与安全策略契约通过');

// T7 capability: execute the policy compiled from each actual entry-point module.
for (const prefix of ['', 'CdpGateway/']) {
  const policyPath = path.join(rootDir, prefix, 'src/main/packaged-debug-policy.ts');
  const compiled = require('typescript').transpileModule(fs.readFileSync(policyPath, 'utf8'), {compilerOptions:{module:1,target:9}}).outputText;
  const policyModule = {exports:{}};
  require('vm').runInNewContext(compiled,{exports:policyModule.exports,module:policyModule,process:{env:{COGNIG_ALLOW_DEBUG:'1'}}});
  const switches = ['remote-debugging-port','remote-debugging-pipe','remote-debugging-address','inspect','inspect-brk','inspect-port','debug','debug-brk','js-flags'];
  for (const name of switches) for (const arg of ['--'+name,'-'+name,'/'+name,'--'+name.toUpperCase(),'--'+name+'=9333','/'+name.toUpperCase()+'=9333']) {
    assert.equal(policyModule.exports.blockedPackagedDebugArgument(true,['app',arg]),arg,'T7_PACKAGED_DEBUG_REJECTED '+prefix+arg);
    assert.equal(policyModule.exports.blockedPackagedDebugArgument(false,['app',arg]),null,'T7_DEVELOPMENT_UNCHANGED');
  }
  for (const name of switches) assert.ok(policyModule.exports.blockedPackagedDebugArgument(true,['app'],key=>key===name),'T7_CHROMIUM_PARSED_SWITCH_REJECTED '+prefix+name);
  const guard=readText(prefix+'src/main/packaged-debug-guard.ts');
  assert.match(guard,/name\s*=>\s*app\.commandLine\.hasSwitch\(name\)/,'T7_NATIVE_SWITCH_QUERY_WIRED');
  assert.equal(policyModule.exports.blockedPackagedDebugArgument(true,['app','--user-data-dir=fixture']),null,'T7_NORMAL_START_ALLOWED');
  const entry=fs.readFileSync(path.join(rootDir,prefix,'src/main/index.ts'),'utf8');
  assert.ok(entry.startsWith("import './packaged-debug-guard';"),'T7_GUARD_BEFORE_BUSINESS_IMPORTS');
  const fuses=JSON.parse(fs.readFileSync(path.join(rootDir,prefix,'package.json'),'utf8')).build.electronFuses;
  assert.equal(fuses.enableNodeCliInspectArguments,false,'T7_INSPECT_FUSE_DISABLED');
  assert.equal(fuses.enableNodeOptionsEnvironmentVariable,false,'T7_NO_ENVIRONMENT_BYPASS');
}
console.log('PASS T7_PACKAGED_DEBUG_REJECTED; T7_NORMAL_START_ALLOWED; T7_NO_ENVIRONMENT_BYPASS');
