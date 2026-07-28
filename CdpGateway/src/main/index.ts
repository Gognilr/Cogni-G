import { app, BrowserWindow, ipcMain, dialog, safeStorage } from 'electron';
import path from 'path';
import fs from 'fs';
import https from 'https';
import { fileURLToPath } from 'url';
import { CdpFileTokenStore, publicOnlyLookup, assertPublicHttpsDestination } from './security-boundaries';
import {
  DEFAULT_PROMPT_TEMPLATE,
  parseCdpBuffer,
  buildUserPrompt,
  runGatewayPipeline,
} from './cdp-core';

// ── 加密配置存储（JSON + safeStorage 加密 API Key） ──────────────────────────
const CONFIG_FILE = path.join(app.getPath('userData'), 'gateway-config.json');
const ENC_PREFIX = 'ENC:';

// 最大并行模型数，防止 DoS
const MAX_CONCURRENT_MODELS = 10;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

function encryptApiKey(plaintext: string): string {
  if (!plaintext) return '';
  if (!safeStorage.isEncryptionAvailable()) throw new Error('系统安全存储不可用，拒绝保存 API Key');
  return ENC_PREFIX + safeStorage.encryptString(plaintext).toString('base64');
}

function decryptApiKey(stored: string): string {
  if (!stored) return '';
  if (!stored.startsWith(ENC_PREFIX)) return ''; // 旧明文配置禁止继续使用，要求用户重新保存。
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return safeStorage.decryptString(Buffer.from(stored.slice(ENC_PREFIX.length), 'base64'));
    }
  } catch { /* 解密失败返回空串，避免崩溃 */ }
  return '';
}

function loadConfig(): Record<string, unknown> {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8')) as Record<string, unknown>;
      if (Array.isArray(raw.models)) {
        raw.models = (raw.models as Record<string, unknown>[]).map(m => ({
          ...m,
          apiKey: decryptApiKey(String(m.apiKey || '')),
        }));
      }
      return raw;
    }
  } catch { /* ignore */ }
  return {};
}

function saveConfig(data: Record<string, unknown>): void {
  const toSave = { ...data };
  if (Array.isArray(toSave.models)) {
    toSave.models = (toSave.models as Record<string, unknown>[]).map(m => ({
      ...m,
      apiKey: encryptApiKey(String((m as Record<string, unknown>).apiKey || '')),
    }));
  }
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(toSave, null, 2), 'utf-8');
}

// ── Prompt 模板存取（CDP 解析 / Prompt 构建 / 回包解析见 cdp-core.ts） ────────

const PROMPT_FILE = path.join(app.getPath('userData'), 'prompt-template.txt');

function getPromptTemplate(): string {
  try {
    if (fs.existsSync(PROMPT_FILE)) return fs.readFileSync(PROMPT_FILE, 'utf-8');
  } catch { /* ignore */ }
  return DEFAULT_PROMPT_TEMPLATE;
}

// ── 供应商预设 ────────────────────────────────────────────────────────────────
const PROVIDER_PRESETS = [
  { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1/chat/completions', defaultModel: 'gpt-4o' },
  { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/chat/completions', defaultModel: 'deepseek-chat' },
  { id: 'qwen', name: '通义千问（阿里云）', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', defaultModel: 'qwen-plus' },
  { id: 'zhipu', name: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4/chat/completions', defaultModel: 'glm-4' },
  { id: 'moonshot', name: 'Moonshot Kimi', baseUrl: 'https://api.moonshot.cn/v1/chat/completions', defaultModel: 'moonshot-v1-8k' },
  { id: 'custom', name: '自定义', baseUrl: '', defaultModel: '' },
];

// ── AI 调用（OpenAI 兼容格式） ────────────────────────────────────────────────
let abortController: AbortController | null = null;

async function callOpenAICompatible(
  systemPrompt: string,
  userMessage: string,
  config: { baseUrl: string; apiKey: string; model: string; timeout?: number },
  onProgress: (msg: string) => void,
  controllerRegistry?: AbortController[]   // 多模型并行时由调用方提供，用于外部 abort
): Promise<string> {
  if (!config.apiKey) throw new Error('未配置 API Key');
  const url = await assertPublicHttpsDestination(config.baseUrl);
  const localController = new AbortController();
  abortController = localController;   // 单模型 abort 兼容
  if (controllerRegistry) controllerRegistry.push(localController);
  const timeout = (config.timeout || 120) * 1000;
  const timeoutId = setTimeout(() => localController.abort(), timeout);

  const body = JSON.stringify({
    model: config.model,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userMessage },
    ],
    temperature: 0.3,
    stream: false,
  });

  onProgress('正在连接 AI 服务...');

  try {
    const isHttps = true;
    const lib = https;

    return await new Promise<string>((resolve, reject) => {
      const req = lib.request(
        {
          hostname: url.hostname,
          port: url.port || String(isHttps ? 443 : 80),
          path: url.pathname + url.search,
          method: 'POST',
          lookup: publicOnlyLookup as any,
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${config.apiKey}`,
            'Content-Length': Buffer.byteLength(body),
          },
        },
        (res) => {
          onProgress(`已连接，等待响应... (HTTP ${res.statusCode})`);
          if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
            res.resume();
            clearTimeout(timeoutId);
            reject(new Error(`模型服务返回 HTTP ${res.statusCode}；已拒绝重定向和非成功响应`));
            return;
          }
          let data = '';
          let received = 0;
          res.on('data', (chunk: Buffer) => {
            received += chunk.length;
            if (received > MAX_RESPONSE_BYTES) { req.destroy(new Error('模型响应超过 2 MiB 限制')); return; }
            data += chunk.toString('utf8');
          });
          res.on('end', () => {
            clearTimeout(timeoutId);
            try {
              const json = JSON.parse(data);
              if (json.error) { reject(new Error(json.error.message || '模型返回错误')); return; }
              const content = json.choices?.[0]?.message?.content;
              if (!content) { reject(new Error('模型未返回有效内容')); return; }
              resolve(content);
            } catch (e: any) {
              reject(new Error('响应解析失败: ' + e.message));
            }
          });
        }
      );
      req.on('error', (e: Error) => { clearTimeout(timeoutId); reject(e); });
      localController.signal.addEventListener('abort', () => {
        clearTimeout(timeoutId);
        req.destroy();
        reject(new Error('请求已中止'));
      });
      req.write(body);
      req.end();
      onProgress('已发送请求，等待模型响应...');
    });
  } finally {
    abortController = null;
  }
}

// ── Electron 主进程 ───────────────────────────────────────────────────────────
let mainWindow: BrowserWindow | null = null;

function isGatewayEntryUrl(rawUrl: string, entryPath: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'file:') return false;
    const candidate = path.resolve(fileURLToPath(parsed));
    const expected = path.resolve(entryPath);
    return process.platform === 'win32'
      ? candidate.toLowerCase() === expected.toLowerCase()
      : candidate === expected;
  } catch {
    return false;
  }
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 960,
    height: 700,
    minWidth: 800,
    minHeight: 600,
    title: '工智策·外发网关',
    // 运行时任务栏 / 桌面图标（Linux 必须用 .png；Windows 推荐 .png 或 .ico）
    icon: path.join(__dirname, '../../assets/icons/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const entryPath = path.join(__dirname, '../../src/renderer/index.html');
  // 网关不需要新窗口或页面跳转。即便渲染层被注入，也不得借 file:// 或外部 URL
  // 取得另一个拥有 preload 的文档上下文。
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const denyUnexpectedNavigation = (event: Electron.Event, url: string): void => {
    if (!isGatewayEntryUrl(url, entryPath)) event.preventDefault();
  };
  mainWindow.webContents.on('will-navigate', denyUnexpectedNavigation);
  mainWindow.webContents.on('will-redirect', denyUnexpectedNavigation);
  mainWindow.loadFile(entryPath);
  mainWindow.setMenuBarVisibility(false);
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

// ── IPC 注册 ──────────────────────────────────────────────────────────────────

const cdpFileTokens = new CdpFileTokenStore();

ipcMain.handle('cdp:openFile', async () => {
  if (!mainWindow) return { ok: false };
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择 .cdp 文件',
    filters: [{ name: '化工决策数据包', extensions: ['cdp'] }],
    properties: ['openFile'],
  });
  if (result.canceled || !result.filePaths.length) return { ok: false, canceled: true };
  try {
    const filePath = result.filePaths[0];
    return { ok: true, token: cdpFileTokens.issue(filePath), fileName: path.basename(filePath) };
  } catch (e: any) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('cdp:loadSelectedFile', (_ev, token: unknown) => {
  try {
    const snapshot = cdpFileTokens.consume(token);
    return { ok: true, fileName: snapshot.fileName, payload: parseCdpBuffer(snapshot.content) };
  } catch (e: any) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('cdp:exportResult', async (_ev, result: Record<string, unknown>) => {
  if (!mainWindow) return { ok: false };
  const taskCode = String(result.task_code || 'result').replace(/[^A-Za-z0-9_-]/g, '_');
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 16);
  const saveResult = await dialog.showSaveDialog(mainWindow, {
    title: '保存分析结果',
    defaultPath: path.join(require('os').homedir(), 'Desktop', `${taskCode}_result_${timestamp}.cdpr`),
    filters: [{ name: 'CDP 分析结果', extensions: ['cdpr'] }, { name: 'JSON 文件', extensions: ['json'] }],
  });
  if (saveResult.canceled || !saveResult.filePath) return { ok: false, canceled: true };
  fs.writeFileSync(saveResult.filePath, JSON.stringify(result, null, 2), 'utf-8');
  return { ok: true, filePath: saveResult.filePath };
});

ipcMain.handle('config:getAll', () => loadConfig());

ipcMain.handle('config:save', (_ev, data: Record<string, unknown>) => {
  try { saveConfig(data); return { ok: true }; } catch (e: any) { return { ok: false, error: e.message }; }
});

// 多模型列表存取（存入 config 的 models 字段）
ipcMain.handle('config:getModels', () => {
  const cfg = loadConfig();
  return Array.isArray(cfg.models) ? cfg.models : [];
});

ipcMain.handle('config:saveModels', (_ev, models: unknown[]) => {
  try {
    const cfg = loadConfig();
    cfg.models = models;
    saveConfig(cfg);
    return { ok: true };
  } catch (e: any) { return { ok: false, error: e.message }; }
});

ipcMain.handle('config:listPresets', () => PROVIDER_PRESETS);

ipcMain.handle('config:testConnection', async (_ev, data: Record<string, unknown>) => {
  try {
    const result = await callOpenAICompatible(
      '你是一个助手，只需回复"连接正常"。',
      '测试连接，请回复"连接正常"。',
      {
        baseUrl: String(data.baseUrl),
        apiKey: String(data.apiKey),
        model: String(data.model),
        timeout: 15,
      },
      () => {}
    );
    return { ok: true, message: '连接成功，模型已响应：' + result.substring(0, 50) };
  } catch (e: any) {
    return { ok: false, error: e.message };
  }
});

// 单模型发送（保留向后兼容）
ipcMain.handle('gateway:send', async (event, cdpPayload: Record<string, unknown>, config: Record<string, unknown>, promptTemplate: string) => {
  const onProgress = (msg: string) => event.sender.send('gateway:progress', msg);
  try {
    const { result, rawResponse } = await runGatewayPipeline({
      cdpPayload,
      systemPrompt: promptTemplate || getPromptTemplate(),
      provider: (sys, user, progress) => callOpenAICompatible(
        sys, user,
        { baseUrl: String(config.baseUrl), apiKey: String(config.apiKey), model: String(config.model), timeout: Number(config.timeout) || 120 },
        progress
      ),
      modelName: String(config.model),
      modelVersion: String(config.model),
      onProgress,
    });
    return { ok: true, result, rawResponse };
  } catch (e: any) {
    return { ok: false, error: e.message };
  }
});

// 多模型并行发送：返回每个模型的独立结果
// 用局部数组跟踪每个模型的 AbortController，供 gateway:abort 正确中止全部
const activeMultiControllers: AbortController[] = [];

ipcMain.handle('gateway:sendMulti', async (event, cdpPayload: Record<string, unknown>, models: Record<string, unknown>[], promptTemplate: string) => {
  if (!Array.isArray(models) || models.length === 0) {
    return { ok: false, error: '请至少选择一个模型' };
  }
  if (models.length > MAX_CONCURRENT_MODELS) {
    return { ok: false, error: `最多同时发送 ${MAX_CONCURRENT_MODELS} 个模型，当前选择了 ${models.length} 个` };
  }

  const systemPrompt = promptTemplate || getPromptTemplate();
  const userPrompt = buildUserPrompt(cdpPayload);
  const total = models.length;

  // 清空并注册本次调用的所有 controller
  activeMultiControllers.length = 0;

  // 并行调用，各自独立上报进度
  const tasks = models.map(async (cfg, idx) => {
    const label = String(cfg.label || cfg.model || `模型${idx + 1}`);
    const sendProgress = (msg: string) =>
      event.sender.send('gateway:progress', `[${label}] ${msg}`);
    try {
      const { result, rawResponse } = await runGatewayPipeline({
        cdpPayload,
        systemPrompt,
        userPrompt,               // 共用外层预构建的 Prompt（构建失败仍在外层整体抛出）
        provider: (sys, user, progress) => callOpenAICompatible(
          sys, user,
          { baseUrl: String(cfg.baseUrl), apiKey: String(cfg.apiKey), model: String(cfg.model), timeout: Number(cfg.timeout) || 120 },
          progress,
          activeMultiControllers   // 传入共享数组，函数内部 push 自己的 controller
        ),
        modelName: label,
        modelVersion: String(cfg.model),
        onProgress: sendProgress,
        messages: { building: '开始调用...', parsing: '解析响应...' },
      });
      return { ok: true as const, label, result, rawResponse };
    } catch (e: any) {
      return { ok: false as const, label, error: (e as Error).message };
    }
  });

  const results = await Promise.all(tasks);
  activeMultiControllers.length = 0;  // 调用结束后清空
  const succeeded = results.filter(r => r.ok);
  const failed    = results.filter(r => !r.ok);
  event.sender.send('gateway:progress',
    `全部完成：${succeeded.length}/${total} 个模型成功${failed.length ? '，' + failed.length + ' 个失败' : ''}`
  );
  return { ok: true, results, successCount: succeeded.length, failCount: failed.length };
});

// 批量导出多个结果文件（每个模型一个文件）
ipcMain.handle('cdp:exportMultiResults', async (_ev, results: Record<string, unknown>[]) => {
  if (!mainWindow) return { ok: false, error: '窗口不存在' };
  const dir = await dialog.showOpenDialog(mainWindow, {
    title: '选择导出目录（将生成多个结果文件）',
    properties: ['openDirectory'],
  });
  if (dir.canceled || !dir.filePaths.length) return { ok: false, canceled: true };
  const outDir = dir.filePaths[0];
  const exported: string[] = [];
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 16);
  for (const result of results) {
    const taskCode = String(result.task_code || 'result').replace(/[^A-Za-z0-9_-]/g, '_');
    const label    = String(result.model_name || 'model').replace(/[^A-Za-z0-9_\u4e00-\u9fff-]/g, '_');
    const fileName = `${taskCode}_${label}_${timestamp}.json`;
    const filePath = path.join(outDir, fileName);
    fs.writeFileSync(filePath, JSON.stringify(result, null, 2), 'utf-8');
    exported.push(filePath);
  }
  return { ok: true, files: exported, dir: outDir };
});

ipcMain.handle('gateway:abort', () => {
  // 单模型：中止模块级 abortController
  abortController?.abort();
  // 多模型并行：中止 activeMultiControllers 中所有正在运行的 controller
  activeMultiControllers.forEach(c => c.abort());
  activeMultiControllers.length = 0;
  return { ok: true };
});

ipcMain.handle('prompt:getDefault', () => DEFAULT_PROMPT_TEMPLATE);

// 返回已保存的模板（如有），否则返回默认值
ipcMain.handle('prompt:getSaved', () => getPromptTemplate());

ipcMain.handle('prompt:save', (_ev, template: string) => {
  try {
    fs.writeFileSync(PROMPT_FILE, template, 'utf-8');
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: e.message };
  }
});
