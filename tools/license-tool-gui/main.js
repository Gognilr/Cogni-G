'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, powerMonitor } = require('electron');

// 在开发态直接引用仓库里的 scripts/license-issuer.js；在打包态使用构建时随包打入的副本。
const issuer = fs.existsSync(path.join(__dirname, 'license-issuer.js'))
  ? require('./license-issuer.js')
  : require(path.resolve(__dirname, '../../scripts/license-issuer.js'));
const keyVault = require('./key-vault.js');

const EMBEDDED_KEY_PATH = process.env.COGNIG_EMBEDDED_KEY_PATH
  ? path.resolve(process.env.COGNIG_EMBEDDED_KEY_PATH)
  : path.join(__dirname, 'data/embedded-key.enc');

const FEATURE_LABELS_PATH = fs.existsSync(path.join(__dirname, 'data/feature-labels.json'))
  ? path.join(__dirname, 'data/feature-labels.json')
  : null;

const INDUSTRY_PACKS_PATH = fs.existsSync(path.join(__dirname, 'data/industry-packs.json'))
  ? path.join(__dirname, 'data/industry-packs.json')
  : null;

const APP_ICON_PATH = fs.existsSync(path.join(__dirname, 'assets/icon.ico'))
  ? path.join(__dirname, 'assets/icon.ico')
  : path.resolve(__dirname, '../../img/gongzhice_windows_icon.ico');

const DEFAULT_FEATURE_LABELS = {
  'ml.train': '本地 ML 训练与预测',
  'offline.cdp': 'CDP 离线数据包',
  'multi.model.dispatch': '多模型并行调度',
  'causal.dag': '贝叶斯 DAG 因果推断',
  'cognigraph.edit': '工艺图谱编辑',
  'graphrag.inference': 'GraphRAG 子图推理',
  'dxf.import': 'DXF/P&ID 图纸导入',
  'active.sampling': '高级主动补采样',
  'econ.advanced': '经济中心进阶功能',
  'scaleup': '研发放大推演',
  'doe': '实验设计 DOE',
  'graph.retire': '工艺图谱退役',
};

const TIER_META = {
  standard: { label: '标准版', desc: '基础本地分析与离线数据包能力' },
  enterprise: { label: '企业版', desc: '覆盖图谱编辑、因果推断与进阶分析' },
  flagship: { label: '旗舰版', desc: '当前全部授权功能与放大推演' },
};

function readJsonSafe(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function loadFeatureLabels() {
  if (FEATURE_LABELS_PATH) {
    const loaded = readJsonSafe(FEATURE_LABELS_PATH, null);
    if (loaded && typeof loaded === 'object') return { ...DEFAULT_FEATURE_LABELS, ...loaded };
  }
  return DEFAULT_FEATURE_LABELS;
}

function cleanPackName(rawName, code) {
  const base = String(rawName || '').trim();
  if (!base) return code;
  return base
    .replace(/\s*标准装置（预制模板）\s*$/, '')
    .replace(/（含经济\/放大段，不含价格）\s*$/, '')
    .trim() || base;
}

function loadIndustryPacks() {
  if (INDUSTRY_PACKS_PATH) {
    const loaded = readJsonSafe(INDUSTRY_PACKS_PATH, null);
    if (Array.isArray(loaded)) return loaded;
  }
  // 开发态兜底：直接扫仓库 resources/industry-packs/
  const packsDir = path.resolve(__dirname, '../../resources/industry-packs');
  if (!fs.existsSync(packsDir)) return [];
  const items = [];
  for (const name of fs.readdirSync(packsDir).filter(f => f.endsWith('.cgpack')).sort()) {
    const raw = readJsonSafe(path.join(packsDir, name), null);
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

function resolveExeDir() {
  if (process.env.PORTABLE_EXECUTABLE_DIR) return process.env.PORTABLE_EXECUTABLE_DIR;
  if (app.isPackaged) return path.dirname(process.execPath);
  return path.resolve(__dirname, '../../scripts');
}

function getSettingsPath() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function loadSavedKeyDir() {
  try {
    const data = JSON.parse(fs.readFileSync(getSettingsPath(), 'utf8'));
    if (data && typeof data.keyDir === 'string' && data.keyDir.trim()) {
      return path.resolve(data.keyDir.trim());
    }
  } catch { /* 首次运行无配置 */ }
  return null;
}

function saveKeyDir(dir) {
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(getSettingsPath(), JSON.stringify({ keyDir: path.resolve(dir) }, null, 2) + '\n', 'utf8');
  } catch { /* 忽略只读环境 */ }
}

function clearSavedKeyDir() {
  try {
    const file = getSettingsPath();
    if (fs.existsSync(file)) fs.unlinkSync(file);
  } catch { /* ignore */ }
}

function hasPrivateKey(dir) {
  return Boolean(dir && fs.existsSync(path.join(dir, 'license_private.pem')));
}

function hasEmbeddedKey() {
  return fs.existsSync(EMBEDDED_KEY_PATH);
}

function isDirWritable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, '.write-probe-' + process.pid);
    fs.writeFileSync(probe, '');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

function resolveDefaultRecordsDirForEmbedded() {
  const exeDir = resolveExeDir();
  const preferred = path.join(exeDir, 'license-records');
  if (isDirWritable(preferred)) return preferred;
  const fallback = path.join(app.getPath('userData'), 'records');
  fs.mkdirSync(fallback, { recursive: true });
  return fallback;
}

function resolveDefaultKeyDir() {
  // portable exe 解压到临时目录，必须优先使用 electron-builder 提供的 PORTABLE_EXECUTABLE_DIR
  const exeDir = resolveExeDir();
  const sibling = path.join(exeDir, '.keys');
  if (hasPrivateKey(sibling)) return sibling;

  const saved = loadSavedKeyDir();
  if (hasPrivateKey(saved)) return saved;

  // 在开发仓库的 release/<子目录>/ 下直接运行时的安全探测，不将私钥复制到发布目录
  const repoKeys = path.resolve(exeDir, '..', '..', 'scripts', '.keys');
  if (hasPrivateKey(repoKeys)) return repoKeys;

  return app.isPackaged ? sibling : path.resolve(__dirname, '../../scripts/.keys');
}

// 支持测试或高级场景通过环境变量覆盖默认目录，不改变默认路径。
const AUTO_LOCK_IDLE_MS = 15 * 60 * 1000;
let currentKeyDir = '';
let keySourceMode = 'external'; // 'embedded' | 'external'
let unlockedPrivatePem = null;
let autoLockTimer = null;
let idleDeadline = 0; // monotonic, independent of changes to the system clock

function clearAutoLockTimer() {
  if (autoLockTimer) {
    clearTimeout(autoLockTimer);
    autoLockTimer = null;
  }
}

function clearUnlockedKey() {
  clearAutoLockTimer();
  unlockedPrivatePem = null;
  idleDeadline = 0;
}

function lockEmbeddedKey(reason) {
  const wasUnlocked = Boolean(unlockedPrivatePem);
  clearUnlockedKey();
  if (wasUnlocked && reason && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('lt:keyAutoLocked', {
      reason,
      env: inspectEnvironment(currentKeyDir),
    });
  }
}

function activeEmbeddedPem() {
  if (unlockedPrivatePem && performance.now() >= idleDeadline) lockEmbeddedKey('idle');
  return unlockedPrivatePem;
}

// This guard also runs synchronously before each privileged write. A delayed
// timer (sleep or a busy event loop) must never grant an extra signing window.
function keyForSigning(mode) {
  if (mode !== 'embedded') return null; // the explicit external-key workflow
  const pem = activeEmbeddedPem();
  if (!pem) throw new Error('签发私钥已锁定，请重新输入口令。');
  return pem;
}

function armIdleLock() {
  idleDeadline = performance.now() + AUTO_LOCK_IDLE_MS;
  clearAutoLockTimer();
  autoLockTimer = setTimeout(() => {
    lockEmbeddedKey('idle');
  }, AUTO_LOCK_IDLE_MS);
  if (typeof autoLockTimer.unref === 'function') autoLockTimer.unref();
}

function touchUnlockedActivity() {
  if (keySourceMode === 'embedded' && activeEmbeddedPem()) armIdleLock();
}

function initCurrentKeyDir() {
  if (process.env.COGNIG_LICENSE_KEY_DIR) {
    keySourceMode = 'external';
    currentKeyDir = path.resolve(process.env.COGNIG_LICENSE_KEY_DIR);
    return;
  }
  if (hasEmbeddedKey()) {
    keySourceMode = 'embedded';
    const saved = loadSavedKeyDir();
    currentKeyDir = saved && isDirWritable(saved) ? saved : resolveDefaultRecordsDirForEmbedded();
    return;
  }
  keySourceMode = 'external';
  currentKeyDir = resolveDefaultKeyDir();
}

function inspectEnvironment(keyDir) {
  const embeddedAvailable = hasEmbeddedKey();
  const usingEmbedded = keySourceMode === 'embedded'; // never silently fall back to an external key
  const dirExists = fs.existsSync(keyDir);
  const privateFile = path.join(keyDir, 'license_private.pem');
  const privateExists = usingEmbedded ? embeddedAvailable : fs.existsSync(privateFile);
  let keyMatched = false;
  let keyLocked = false;
  let keyError = '';
  let actualPublicKey = '';

  if (usingEmbedded) {
    if (!embeddedAvailable) clearUnlockedKey();
    const pem = activeEmbeddedPem();
    if (pem) {
      try {
        actualPublicKey = keyVault.assertPrivateKeyMatches(pem, issuer.PRODUCTION_PUBLIC_KEY_B64);
        keyMatched = true;
      } catch (e) {
        clearUnlockedKey();
        keyLocked = true;
        keyError = e instanceof Error ? e.message : String(e);
      }
    } else {
      keyLocked = true;
      keyError = '私钥已加密内置，请输入解锁口令后再签发或补发许可证。';
    }
  } else if (!privateExists) {
    keyError = '未找到原签发私钥 license_private.pem，请将原配套 .keys 目录放在工具旁边，或点击“更换目录”。';
  } else {
    try {
      const priv = crypto.createPrivateKey(fs.readFileSync(privateFile, 'utf8'));
      actualPublicKey = crypto.createPublicKey(priv).export({ type: 'spki', format: 'der' }).toString('base64');
      if (actualPublicKey === issuer.PRODUCTION_PUBLIC_KEY_B64) {
        keyMatched = true;
      } else {
        keyError = '当前私钥与客户端生产公钥不匹配，已拒绝签发；请恢复原配套密钥，切勿生成新密钥。';
      }
    } catch (e) {
      keyError = '私钥文件读取或解析失败：' + (e instanceof Error ? e.message : String(e));
    }
  }

  let recordsOk = false;
  let recordCount = 0;
  let recordsError = '';
  try {
    const records = issuer.loadRecords(keyDir);
    recordsOk = true;
    recordCount = records.length;
  } catch (e) {
    recordsError = e instanceof Error ? e.message : String(e);
  }

  return {
    keyDir,
    exeDir: resolveExeDir(),
    keyMode: usingEmbedded ? 'embedded' : 'external',
    embeddedAvailable,
    keyLocked,
    autoLockMinutes: Math.round(AUTO_LOCK_IDLE_MS / 60000),
    dirExists,
    privateExists,
    keyMatched,
    keyError,
    expectedPublicKey: issuer.PRODUCTION_PUBLIC_KEY_B64,
    actualPublicKey: keyMatched ? actualPublicKey : '',
    recordsOk,
    recordCount,
    recordsError,
    recordsFile: path.join(keyDir, 'issued_licenses.json'),
  };
}

function summarizeRecord(record) {
  const fileExists = typeof record.file === 'string' && fs.existsSync(record.file);
  const now = Date.now();
  const expiresMs = Date.parse(record.expires_at);
  const graceDays = Number.isFinite(Number(record.grace_days)) ? Number(record.grace_days) : 7;
  const graceEndMs = Number.isFinite(expiresMs) ? expiresMs + graceDays * 86400000 : NaN;
  let status = 'valid';
  let daysRemaining = null;
  if (Number.isFinite(expiresMs)) {
    if (now > graceEndMs) {
      status = 'expired';
      daysRemaining = Math.floor((expiresMs - now) / 86400000);
    } else if (now > expiresMs) {
      status = 'grace';
      daysRemaining = -Math.ceil((now - expiresMs) / 86400000);
    } else {
      daysRemaining = Math.ceil((expiresMs - now) / 86400000);
      status = daysRemaining <= 30 ? 'expiring' : 'valid';
    }
  }
  return {
    ...record,
    fileExists,
    status,
    daysRemaining,
  };
}

function readAndVerifyLicenseFile(filePath) {
  const cleaned = String(filePath || '').trim().replace(/^"|"$/g, '');
  if (!cleaned) throw new Error('请选择许可证 JSON 文件');
  if (!fs.existsSync(cleaned)) throw new Error('找不到文件：' + cleaned);
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(cleaned, 'utf8'));
  } catch {
    throw new Error('文件不是有效的 JSON 格式');
  }
  const payload = issuer.verifyLicense(doc, issuer.PRODUCTION_PUBLIC_KEY_B64);
  const now = Date.now();
  const expiresMs = Date.parse(payload.expires_at);
  const graceDays = Number.isFinite(Number(payload.grace_days)) ? Number(payload.grace_days) : 7;
  const graceEndMs = Number.isFinite(expiresMs) ? expiresMs + graceDays * 86400000 : NaN;
  let timeStatus = 'valid';
  let daysRemaining = null;
  if (Number.isFinite(expiresMs)) {
    if (now > graceEndMs) {
      timeStatus = 'expired';
      daysRemaining = Math.floor((expiresMs - now) / 86400000);
    } else if (now > expiresMs) {
      timeStatus = 'grace';
      daysRemaining = -Math.ceil((now - expiresMs) / 86400000);
    } else {
      daysRemaining = Math.ceil((expiresMs - now) / 86400000);
      timeStatus = daysRemaining <= 30 ? 'expiring' : 'valid';
    }
  }
  return { file: cleaned, payload, timeStatus, daysRemaining, canKeepExpiry: Number.isFinite(expiresMs) && expiresMs > now };
}

function assertLocalEntry(targetUrl, entryUrl) {
  return targetUrl === entryUrl || targetUrl.split('#')[0] === entryUrl.split('#')[0];
}

let mainWindow = null;

function createWindow() {
  const entryPath = path.join(__dirname, 'index.html');
  const entryUrl = pathToFileURL(entryPath).toString();

  mainWindow = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 980,
    minHeight: 650,
    title: '工智策 · 许可证签发工具',
    backgroundColor: '#12151C',
    icon: fs.existsSync(APP_ICON_PATH) ? APP_ICON_PATH : undefined,
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      spellcheck: false,
    },
  });

  mainWindow.setMenuBarVisibility(false);
  // Only input delivered to this native window refreshes its deadline; reads,
  // background rendering and synthetic DOM events do not count as use.
  mainWindow.webContents.on('before-input-event', (_event, input) => {
    if (input.type === 'keyDown' && !input.isAutoRepeat) touchUnlockedActivity();
  });
  mainWindow.webContents.on('before-mouse-event', (_event, mouse) => {
    if (mouse.type === 'mouseDown') touchUnlockedActivity();
  });
  mainWindow.webContents.on('render-process-gone', clearUnlockedKey);
  mainWindow.once('closed', clearUnlockedKey);
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!assertLocalEntry(url, entryUrl)) event.preventDefault();
  });
  mainWindow.webContents.on('will-redirect', (event, url) => {
    if (!assertLocalEntry(url, entryUrl)) event.preventDefault();
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  mainWindow.loadFile(entryPath);
}

function registerIpc() {
  ipcMain.handle('lt:getBootstrap', () => {
    return {
      ok: true,
      data: {
        version: '2.0',
        tiers: issuer.TIER_FEATURES,
        tierMeta: TIER_META,
        featureLabels: loadFeatureLabels(),
        industryPacks: loadIndustryPacks(),
        env: inspectEnvironment(currentKeyDir),
      },
    };
  });

  ipcMain.handle('lt:checkEnv', () => {
    return { ok: true, data: inspectEnvironment(currentKeyDir) };
  });

  ipcMain.handle('lt:unlockEmbeddedKey', (_event, passphrase) => {
    try {
      if (!hasEmbeddedKey()) throw new Error('当前版本未内置加密私钥');
      const envelope = JSON.parse(fs.readFileSync(EMBEDDED_KEY_PATH, 'utf8'));
      const pem = keyVault.decryptPrivateKey(envelope, passphrase, issuer.PRODUCTION_PUBLIC_KEY_B64);
      unlockedPrivatePem = pem;
      keySourceMode = 'embedded';
      armIdleLock();
      return { ok: true, data: inspectEnvironment(currentKeyDir) };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });

  ipcMain.handle('lt:lockEmbeddedKey', () => {
    clearUnlockedKey();
    return { ok: true, data: inspectEnvironment(currentKeyDir) };
  });

  ipcMain.handle('lt:chooseKeyDir', async () => {
    const usingEmbedded = keySourceMode === 'embedded' && hasEmbeddedKey();
    const res = await dialog.showOpenDialog(mainWindow, {
      title: usingEmbedded
        ? '选择颁发记录与许可证输出目录'
        : '选择包含 license_private.pem 的 .keys 目录',
      defaultPath: fs.existsSync(currentKeyDir) ? currentKeyDir : resolveExeDir(),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths.length) return { ok: true, data: { canceled: true } };
    let chosen = path.resolve(res.filePaths[0]);
    if (!usingEmbedded) {
      // 若误选了父目录（如 scripts），自动进入其下的 .keys 子目录
      const nested = path.join(chosen, '.keys');
      if (!hasPrivateKey(chosen) && hasPrivateKey(nested)) {
        chosen = nested;
      }
      if (hasPrivateKey(chosen)) saveKeyDir(chosen);
    } else if (isDirWritable(chosen)) {
      saveKeyDir(chosen);
    }
    currentKeyDir = chosen;
    return { ok: true, data: { canceled: false, env: inspectEnvironment(currentKeyDir) } };
  });

  ipcMain.handle('lt:resetKeyDir', () => {
    clearSavedKeyDir();
    initCurrentKeyDir();
    return { ok: true, data: inspectEnvironment(currentKeyDir) };
  });

  ipcMain.handle('lt:openKeyDir', async () => {
    if (!fs.existsSync(currentKeyDir)) {
      return { ok: false, error: '目录不存在：' + currentKeyDir };
    }
    const err = await shell.openPath(currentKeyDir);
    if (err) return { ok: false, error: err };
    return { ok: true };
  });

  ipcMain.handle('lt:revealFile', (_event, filePath) => {
    const cleaned = String(filePath || '').trim();
    if (!cleaned || !fs.existsSync(cleaned)) {
      return { ok: false, error: '找不到该许可证文件，可能已被移动或删除。' };
    }
    shell.showItemInFolder(cleaned);
    return { ok: true };
  });

  ipcMain.handle('lt:saveCopy', async (_event, filePath) => {
    const cleaned = String(filePath || '').trim();
    if (!cleaned || !fs.existsSync(cleaned)) {
      return { ok: false, error: '找不到源许可证文件，可能已被移动或删除。' };
    }
    const res = await dialog.showSaveDialog(mainWindow, {
      title: '另存许可证 JSON 副本',
      defaultPath: path.basename(cleaned),
      filters: [{ name: '许可证文件 (*.json)', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePath) return { ok: true, data: { canceled: true } };
    fs.copyFileSync(cleaned, res.filePath);
    return { ok: true, data: { canceled: false, dest: res.filePath } };
  });

  ipcMain.handle('lt:copyText', (_event, text) => {
    clipboard.writeText(String(text ?? ''));
    return { ok: true };
  });

  ipcMain.handle('lt:readClipboard', () => {
    return { ok: true, data: clipboard.readText() };
  });

  ipcMain.handle('lt:listRecords', () => {
    try {
      const records = issuer.loadRecords(currentKeyDir);
      const list = records.map(summarizeRecord).reverse();
      return { ok: true, data: list };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });

  ipcMain.handle('lt:pickLicenseFile', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择许可证 JSON 文件',
      defaultPath: fs.existsSync(currentKeyDir) ? currentKeyDir : resolveExeDir(),
      filters: [{ name: '许可证文件 (*.json)', extensions: ['json'] }],
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths.length) return { ok: true, data: { canceled: true } };
    try {
      return { ok: true, data: { canceled: false, ...readAndVerifyLicenseFile(res.filePaths[0]) } };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });

  ipcMain.handle('lt:verifyLicenseFile', (_event, filePath) => {
    try {
      return { ok: true, data: readAndVerifyLicenseFile(filePath) };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });

  ipcMain.handle('lt:verifyLicenseContent', (_event, payloadObj) => {
    try {
      const rawText = String(payloadObj && payloadObj.content || '');
      const name = String(payloadObj && payloadObj.name || '已选择文件.json');
      let doc;
      try {
        doc = JSON.parse(rawText);
      } catch {
        throw new Error('文件不是有效的 JSON 格式');
      }
      const payload = issuer.verifyLicense(doc, issuer.PRODUCTION_PUBLIC_KEY_B64);
      const now = Date.now();
      const expiresMs = Date.parse(payload.expires_at);
      const graceDays = Number.isFinite(Number(payload.grace_days)) ? Number(payload.grace_days) : 7;
      const graceEndMs = Number.isFinite(expiresMs) ? expiresMs + graceDays * 86400000 : NaN;
      let timeStatus = 'valid';
      let daysRemaining = null;
      if (Number.isFinite(expiresMs)) {
        if (now > graceEndMs) {
          timeStatus = 'expired';
          daysRemaining = Math.floor((expiresMs - now) / 86400000);
        } else if (now > expiresMs) {
          timeStatus = 'grace';
          daysRemaining = -Math.ceil((now - expiresMs) / 86400000);
        } else {
          daysRemaining = Math.ceil((expiresMs - now) / 86400000);
          timeStatus = daysRemaining <= 30 ? 'expiring' : 'valid';
        }
      }
      return { ok: true, data: { file: name, payload, timeStatus, daysRemaining, canKeepExpiry: Number.isFinite(expiresMs) && expiresMs > now } };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });

  ipcMain.handle('lt:issueLicense', (_event, input) => {
    try {
      const env = inspectEnvironment(currentKeyDir);
      if (!env.keyMatched) throw new Error(env.keyError || '签发密钥不可用');
      if (!input || typeof input !== 'object') throw new Error('签发参数无效');
      if (env.keyMode === 'embedded') fs.mkdirSync(currentKeyDir, { recursive: true });
      const notes = typeof input.notes === 'string' ? input.notes.trim().slice(0, 500) : '';
      const payload = issuer.createPayload({
        tier: input.tier,
        licensee: input.licensee,
        days: input.days,
        graceDays: input.graceDays,
        machineFingerprint: input.machineFingerprint,
        allowUnbound: input.allowUnbound === true,
        authorizedPacks: input.authorizedPacks,
      });
      const result = issuer.saveLicense({
        keyDir: currentKeyDir,
        payload,
        expectedPublicKey: issuer.PRODUCTION_PUBLIC_KEY_B64,
        notes,
        privatePem: keyForSigning(env.keyMode),
      });
      return {
        ok: true,
        data: {
          file: result.file,
          record: summarizeRecord(result.record),
          env: inspectEnvironment(currentKeyDir),
        },
      };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });

  ipcMain.handle('lt:reissueLicense', (_event, input) => {
    try {
      const env = inspectEnvironment(currentKeyDir);
      if (!env.keyMatched) throw new Error(env.keyError || '签发密钥不可用');
      if (!input || typeof input !== 'object') throw new Error('补发参数无效');
      if (env.keyMode === 'embedded') fs.mkdirSync(currentKeyDir, { recursive: true });

      let oldDoc;
      let defaultNotes = '';
      if (input.sourceFile) {
        const cleaned = String(input.sourceFile).trim().replace(/^"|"$/g, '');
        if (!fs.existsSync(cleaned)) throw new Error('找不到原许可证文件：' + cleaned);
        oldDoc = JSON.parse(fs.readFileSync(cleaned, 'utf8'));
        defaultNotes = input.sourceRecordId
          ? '换机/续期，原记录 ' + input.sourceRecordId
          : '依据已验签原许可证换机/续期';
      } else if (input.sourceContent) {
        oldDoc = JSON.parse(String(input.sourceContent));
        defaultNotes = '依据已验签原许可证换机/续期';
      } else {
        throw new Error('请先选择原许可证记录或 JSON 文件');
      }

      const old = issuer.verifyLicense(oldDoc, issuer.PRODUCTION_PUBLIC_KEY_B64);
      const userNotes = typeof input.notes === 'string' ? input.notes.trim().slice(0, 500) : '';
      const notes = userNotes || defaultNotes;
      const payload = issuer.reissuePayload(old, {
        machineFingerprint: input.machineFingerprint,
        allowUnbound: input.allowUnbound === true,
        days: input.renewMode === 'renew' ? input.days : undefined,
      });
      const result = issuer.saveLicense({
        keyDir: currentKeyDir,
        payload,
        expectedPublicKey: issuer.PRODUCTION_PUBLIC_KEY_B64,
        notes,
        privatePem: keyForSigning(env.keyMode),
      });
      return {
        ok: true,
        data: {
          file: result.file,
          record: summarizeRecord(result.record),
          env: inspectEnvironment(currentKeyDir),
        },
      };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });
}

app.whenReady().then(() => {
  initCurrentKeyDir();
  registerIpc();
  createWindow();
  powerMonitor.on('lock-screen', () => lockEmbeddedKey('screen-lock'));
  powerMonitor.on('suspend', () => lockEmbeddedKey('suspend'));
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  clearUnlockedKey();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
