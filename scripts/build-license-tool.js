'use strict';
// 固定打包器：默认构建 Windows 可视化单文件 GUI 注册机（Electron portable，不内置私钥）；
// 传 --embed-key 可用口令加密（scrypt + AES-256-GCM）将私钥密文内置到自用私有包；
// 传 --cli 可按旧逻辑构建离线 CLI。绝不把明文私钥或 .keys 目录纳入构建输入。
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const cp = require('child_process');

const root = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const useCli = args.includes('--cli');
const embedKey = args.includes('--embed-key');
const outputIndex = args.indexOf('--output');
const keyFileIndex = args.indexOf('--key-file');
const defaultOutput = embedKey
  ? (process.platform === 'win32' && fs.existsSync('E:\\')
      ? 'E:\\CogniG-private\\license-tool.exe'
      : path.join(os.homedir(), 'CogniG-private', 'license-tool.exe'))
  : path.join(__dirname, 'license-tool.exe');
const output = outputIndex < 0 ? defaultOutput : path.resolve(args[outputIndex + 1]);
const keyFilePath = keyFileIndex < 0
  ? path.join(__dirname, '.keys', 'license_private.pem')
  : path.resolve(args[keyFileIndex + 1]);

if (embedKey && /[\\/]release([\\/]|$)/i.test(output)) {
  throw new Error('安全拦截：--embed-key 私有包禁止输出到 release/ 交付目录，请输出到独立私有目录（如 E:\\CogniG-private\\license-tool.exe）。');
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

if (useCli) {
  const npmCli = process.env.npm_execpath || path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
  if (!fs.existsSync(npmCli)) throw new Error('找不到npm-cli.js，请通过 npm run build:license-tool -- --cli 执行');
  const result = cp.spawnSync(process.execPath, [npmCli, 'exec', '--yes', '--package=pkg@5.8.1', '--', 'pkg',
    path.join(__dirname, 'license-tool.js'), '--targets', 'node18-win-x64', '--output', output],
  { cwd: root, stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}

function cleanPackName(rawName, code) {
  const base = String(rawName || '').trim();
  if (!base) return code;
  return base
    .replace(/\s*标准装置（预制模板）\s*$/, '')
    .replace(/（含经济\/放大段，不含价格）\s*$/, '')
    .trim() || base;
}

function extractIndustryPacks() {
  const packsDir = path.join(root, 'resources', 'industry-packs');
  if (!fs.existsSync(packsDir)) return [];
  const items = [];
  for (const name of fs.readdirSync(packsDir).filter(f => f.endsWith('.cgpack')).sort()) {
    const raw = JSON.parse(fs.readFileSync(path.join(packsDir, name), 'utf8'));
    const m = raw && (raw.manifest || raw);
    const code = m && typeof m.process_code === 'string' ? m.process_code.trim() : '';
    if (!code) continue;
    items.push({
      code,
      name: cleanPackName(m.pack_name || m.process_name, code),
      file: name,
    });
  }
  return items;
}

function extractFeatureLabels() {
  const srcPath = path.join(root, 'src', 'services', 'license-service.ts');
  const text = fs.readFileSync(srcPath, 'utf8');
  const blockMatch = text.match(/export const LICENSE_FEATURE_LABELS[^=]*=\s*\{([\s\S]*?)\};/);
  if (!blockMatch) throw new Error('无法从 src/services/license-service.ts 提取 LICENSE_FEATURE_LABELS');
  const labels = {};
  const pairRe = /['"]([^'"]+)['"]\s*:\s*['"]([^'"]+)['"]/g;
  let m;
  while ((m = pairRe.exec(blockMatch[1])) !== null) {
    labels[m[1]] = m[2];
  }
  return labels;
}

function createStagingDir() {
  const scratchBase = process.platform === 'win32' && fs.existsSync('E:\\')
    ? 'E:\\CogniG-scratch'
    : os.tmpdir();
  fs.mkdirSync(scratchBase, { recursive: true });
  return fs.mkdtempSync(path.join(scratchBase, 'license-tool-gui-build-'));
}

function promptPassphraseWindows() {
  const psScript = [
    'Add-Type -AssemblyName System.Windows.Forms',
    'Add-Type -AssemblyName System.Drawing',
    '$f = New-Object System.Windows.Forms.Form',
    '$f.Text = "设置私钥加密口令（至少 16 位）"',
    '$f.Size = New-Object System.Drawing.Size(420, 235)',
    '$f.StartPosition = "CenterScreen"',
    '$f.FormBorderStyle = "FixedDialog"',
    '$f.MaximizeBox = $false; $f.MinimizeBox = $false; $f.TopMost = $true',
    '$l1 = New-Object System.Windows.Forms.Label; $l1.Text = "解锁口令（仅用于加密内置，不写入磁盘）："; $l1.Location = New-Object System.Drawing.Point(18, 16); $l1.Size = New-Object System.Drawing.Size(370, 20)',
    '$t1 = New-Object System.Windows.Forms.TextBox; $t1.PasswordChar = "*"; $t1.Location = New-Object System.Drawing.Point(18, 38); $t1.Size = New-Object System.Drawing.Size(366, 24)',
    '$l2 = New-Object System.Windows.Forms.Label; $l2.Text = "再次输入以确认："; $l2.Location = New-Object System.Drawing.Point(18, 74); $l2.Size = New-Object System.Drawing.Size(370, 20)',
    '$t2 = New-Object System.Windows.Forms.TextBox; $t2.PasswordChar = "*"; $t2.Location = New-Object System.Drawing.Point(18, 96); $t2.Size = New-Object System.Drawing.Size(366, 24)',
    '$err = New-Object System.Windows.Forms.Label; $err.ForeColor = [System.Drawing.Color]::Crimson; $err.Location = New-Object System.Drawing.Point(18, 126); $err.Size = New-Object System.Drawing.Size(366, 20)',
    '$ok = New-Object System.Windows.Forms.Button; $ok.Text = "确认并开始打包"; $ok.Location = New-Object System.Drawing.Point(190, 154); $ok.Size = New-Object System.Drawing.Size(110, 30)',
    '$cancel = New-Object System.Windows.Forms.Button; $cancel.Text = "取消"; $cancel.Location = New-Object System.Drawing.Point(308, 154); $cancel.Size = New-Object System.Drawing.Size(76, 30)',
    '$cancel.Add_Click({ $f.DialogResult = [System.Windows.Forms.DialogResult]::Cancel; $f.Close() })',
    '$ok.Add_Click({ if (([regex]::Replace($t1.Text, "[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]", "x")).Length -lt 16) { $err.Text = "口令长度至少 16 位"; return }; if (-not [string]::Equals($t1.Text, $t2.Text, [StringComparison]::Ordinal)) { $err.Text = "两次输入的口令不一致"; return }; $f.DialogResult = [System.Windows.Forms.DialogResult]::OK; $f.Close() })',
    '$f.AcceptButton = $ok; $f.CancelButton = $cancel',
    '$f.Controls.AddRange(@($l1,$t1,$l2,$t2,$err,$ok,$cancel))',
    'if ($f.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { exit 2 }',
    '$b = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($t1.Text))',
    '[Console]::Out.Write($b)',
  ].join('; ');
  const res = cp.spawnSync('powershell.exe', ['-NoProfile', '-STA', '-Command', psScript], {
    encoding: 'utf8',
    windowsHide: false,
  });
  if (res.status === 2) throw new Error('已取消设置口令，打包中止。');
  if (res.status !== 0 || !res.stdout) {
    throw new Error('无法获取加密口令：' + (res.stderr || '未知错误'));
  }
  return Buffer.from(res.stdout.trim(), 'base64').toString('utf8');
}

function getEmbedPassphrase() {
  if (process.env.COGNIG_KEY_PASSPHRASE) {
    return process.env.COGNIG_KEY_PASSPHRASE;
  }
  if (process.platform === 'win32') {
    return promptPassphraseWindows();
  }
  throw new Error('非 Windows 环境请通过环境变量 COGNIG_KEY_PASSPHRASE 传入加密口令。');
}

const rootPkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const electronVersion = rootPkg.devDependencies.electron;
const electronDist = path.join(root, 'node_modules', 'electron', 'dist');
const builderBin = path.join(root, 'node_modules', 'electron-builder', 'cli.js');
if (!fs.existsSync(electronDist)) throw new Error('找不到本地 Electron dist 目录，请先安装依赖。');
if (!fs.existsSync(builderBin)) throw new Error('找不到本地 electron-builder，请先安装依赖。');

const staging = createStagingDir();
const appDir = path.join(staging, 'app');
const outDir = path.join(staging, 'out');
const keepStaging = args.includes('--keep-staging');

try {
  fs.mkdirSync(path.join(appDir, 'data'), { recursive: true });
  fs.mkdirSync(path.join(appDir, 'assets', 'fonts'), { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });

  // 复制 GUI 源码
  const guiSrcDir = path.join(root, 'tools', 'license-tool-gui');
  for (const file of ['main.js', 'preload.js', 'key-vault.js', 'index.html', 'styles.css', 'app.js']) {
    fs.copyFileSync(path.join(guiSrcDir, file), path.join(appDir, file));
  }

  // 复制单一真相源签发核心，仅在暂存副本中调整 JSON 相对路径
  const issuerSrc = fs.readFileSync(path.join(__dirname, 'license-issuer.js'), 'utf8');
  const patchedIssuer = issuerSrc.replace(
    "require('../src/shared/license-tier-features.json')",
    "require('./data/license-tier-features.json')"
  );
  if (patchedIssuer === issuerSrc) {
    throw new Error('scripts/license-issuer.js 中的 TIER_FEATURES 引用路径已变化，请同步更新 build-license-tool.js');
  }
  fs.writeFileSync(path.join(appDir, 'license-issuer.js'), patchedIssuer, 'utf8');

  // 写入元数据 JSON
  fs.copyFileSync(
    path.join(root, 'src', 'shared', 'license-tier-features.json'),
    path.join(appDir, 'data', 'license-tier-features.json')
  );
  fs.writeFileSync(
    path.join(appDir, 'data', 'feature-labels.json'),
    JSON.stringify(extractFeatureLabels(), null, 2) + '\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(appDir, 'data', 'industry-packs.json'),
    JSON.stringify(extractIndustryPacks(), null, 2) + '\n',
    'utf8'
  );

  // 复制品牌图标与离线字体
  fs.copyFileSync(path.join(root, 'img', 'gongzhice_windows_icon.ico'), path.join(appDir, 'assets', 'icon.ico'));
  fs.copyFileSync(path.join(root, 'img', 'gongzhice_app_icon.png'), path.join(appDir, 'assets', 'logo.png'));
  const fontsDir = path.join(root, 'src', 'renderer', 'assets', 'fonts');
  for (const fontFile of fs.readdirSync(fontsDir).filter(f => f.endsWith('.woff2'))) {
    fs.copyFileSync(path.join(fontsDir, fontFile), path.join(appDir, 'assets', 'fonts', fontFile));
  }

  // 如显式传入 --embed-key，使用口令加密后仅写入密文包 embedded-key.enc
  if (embedKey) {
    if (!fs.existsSync(keyFilePath)) {
      throw new Error('找不到待加密的私钥文件：' + keyFilePath);
    }
    const issuerModule = require(path.join(__dirname, 'license-issuer.js'));
    const vaultModule = require(path.join(guiSrcDir, 'key-vault.js'));
    const passphrase = getEmbedPassphrase();
    const pem = fs.readFileSync(keyFilePath, 'utf8');
    const envelope = vaultModule.encryptPrivateKey(pem, passphrase, issuerModule.PRODUCTION_PUBLIC_KEY_B64);
    // 立即自检一次解密，确保密文包完好可用
    vaultModule.decryptPrivateKey(envelope, passphrase, issuerModule.PRODUCTION_PUBLIC_KEY_B64);
    fs.writeFileSync(
      path.join(appDir, 'data', 'embedded-key.enc'),
      JSON.stringify(envelope, null, 2) + '\n',
      'utf8'
    );
    console.log('[build:license-tool] 已使用 scrypt + AES-256-GCM 封装私钥密文（未写入任何明文私钥）。');
  }

  // 安全闸：确认暂存目录绝对不含任何明文私钥或 .keys 文件
  const walkCheck = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.keys' || entry.name.endsWith('.pem') || entry.name.startsWith('license_')) {
        throw new Error('构建暂存目录检测到敏感密钥文件，已中止：' + entry.name);
      }
      if (entry.name === 'embedded-key.enc') {
        if (!embedKey) throw new Error('非 --embed-key 构建严禁包含 embedded-key.enc');
        const raw = fs.readFileSync(path.join(dir, entry.name), 'utf8');
        if (raw.includes('PRIVATE KEY')) throw new Error('embedded-key.enc 检测到明文私钥标记，已中止！');
        const parsed = JSON.parse(raw);
        if (parsed.schema !== 'cogni-g-encrypted-key-v1' || parsed.cipher !== 'aes-256-gcm') {
          throw new Error('embedded-key.enc 格式校验失败，已中止！');
        }
      }
      if (entry.isDirectory()) walkCheck(path.join(dir, entry.name));
    }
  };
  walkCheck(appDir);

  fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({
    name: 'cogni-g-license-tool',
    version: '2.0.0',
    productName: '工智策许可证签发工具',
    description: '工智策离线许可证签发工具（Windows 可视化桌面版）',
    main: 'main.js',
    author: '工智策',
  }, null, 2) + '\n', 'utf8');

  const builderConfigPath = path.join(staging, 'electron-builder.json');
  fs.writeFileSync(builderConfigPath, JSON.stringify({
    appId: 'com.gongzhice.license-tool',
    productName: '工智策许可证签发工具',
    electronVersion,
    electronDist,
    asar: true,
    electronFuses: {
      runAsNode: false,
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false,
    },
    directories: {
      output: outDir,
    },
    files: [
      '**/*',
    ],
    win: {
      icon: path.join(appDir, 'assets', 'icon.ico'),
      executableName: 'license-tool',
      target: [
        {
          target: 'portable',
          arch: ['x64'],
        },
      ],
    },
    portable: {
      artifactName: 'license-tool.exe',
      requestExecutionLevel: 'user',
    },
  }, null, 2) + '\n', 'utf8');

  const result = cp.spawnSync(process.execPath, [
    builderBin,
    '--win', 'portable',
    '--x64',
    '--config', builderConfigPath,
    '--publish', 'never',
  ], {
    cwd: appDir,
    stdio: 'inherit',
    windowsHide: true,
    env: {
      ...process.env,
      CSC_IDENTITY_AUTO_DISCOVERY: 'false',
    },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);

  const builtExe = path.join(outDir, 'license-tool.exe');
  if (!fs.existsSync(builtExe)) throw new Error('构建完成但未找到输出文件：' + builtExe);

  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.copyFileSync(builtExe, output);
  const stat = fs.statSync(output);
  console.log(`\n[build:license-tool] GUI 单文件 exe 构建完成：${output}`);
  console.log(`  大小: ${stat.size} B`);
  console.log(`  SHA-256: ${sha256File(output)}`);
} finally {
  if (!keepStaging && fs.existsSync(staging)) {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}
