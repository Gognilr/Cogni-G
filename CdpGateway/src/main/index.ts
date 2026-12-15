import './packaged-debug-guard';
import { app, BrowserWindow, ipcMain, dialog, safeStorage } from 'electron';
import path from 'path';
import fs from 'fs';
import https from 'https';
import { createHash, randomUUID } from 'crypto';
import { fileURLToPath } from 'url';
import { CdpFileTokenStore, publicOnlyLookup, assertPublicHttpsDestination } from './security-boundaries';
import {

  parseCdpBuffer,
  extractOutboundMessages,
  type OutboundMessage,
  type ProviderCompletion,
  runGatewayPipeline,
} from './cdp-core';
import { buildChatRequestBody, requestChatCompletionStream } from './chat-stream';
import { GatewayOutboundConfirmations, bodySha256, sendConfirmedBody } from './outbound-confirmation';
import { gatewayDictionary, gatewayText, setGatewayLanguage } from './gateway-locale';
const outboundConfirmations = new GatewayOutboundConfirmations();

// ── 加密配置存储（JSON + safeStorage 加密 API Key） ──────────────────────────
const CONFIG_FILE = path.join(app.getPath('userData'), 'gateway-config.json');
const ENC_PREFIX = 'ENC:';

// 最大并行模型数，防止 DoS
const MAX_CONCURRENT_MODELS = 10;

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

function credentialRef(model: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify([model.baseUrl, model.model, model.label])).digest('hex');
}

function configuredModels(config = loadConfig()): Record<string, unknown>[] {
  return Array.isArray(config.models) ? config.models as Record<string, unknown>[] : [];
}

function publicModel(model: Record<string, unknown>): Record<string, unknown> {
  const { apiKey, ...rest } = model;
  return { ...rest, credentialRef: apiKey ? credentialRef(model) : undefined, apiKeyConfigured: Boolean(apiKey) };
}

function resolveApiKey(config: Record<string, unknown>, stored = configuredModels()): string {
  if (typeof config.apiKey === 'string' && config.apiKey) return config.apiKey;
  if (typeof config.credentialRef !== 'string') return '';
  const match = stored.find(model => model.baseUrl === config.baseUrl && model.model === config.model
    && credentialRef(model) === config.credentialRef);
  return typeof match?.apiKey === 'string' ? match.apiKey : '';
}

function saveConfig(data: Record<string, unknown>, stored = configuredModels()): void {
  const { apiKey: _legacyKey, ...toSave } = data;
  if (Array.isArray(toSave.models)) {
    toSave.models = (toSave.models as Record<string, unknown>[]).map(model => {
      const { apiKey: _key, credentialRef: ref, apiKeyConfigured: _configured, ...details } = model;
      const apiKey = resolveApiKey(model, stored);
      if (ref && !apiKey) throw new Error('接口地址或模型已变更，请重新填写 API Key');
      return { ...details, apiKey: encryptApiKey(apiKey) };
    });
  }
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(toSave, null, 2), 'utf-8');
}

// ── 统一出网审计台账（J59）────────────────────────────────────────────────────
//
// 网关的产品定位里写着「API Key 只落网关一处 + 出网请求有统一审计出口」。
// 2026-09-18 阶段 6 实测：第一半是真的，**第二半是空的**——源码零审计语义、
// 10 次外发之后 userData 零新增文件、界面零入口。于是"联网客户为什么选网关"
// 这条理由当时不成立。这里把它补上。
//
// ⚠ 只记**形态**，不记正文：目标地址、模型、任务码、来源指纹前缀、耗时、
//   HTTP 状态、成败原因、响应字节数、finish_reason。
//   **绝不记** messages、API Key、模型回答正文——那些一旦落盘，网关就从
//   "不落业务数据的通道"变成了又一个数据副本。
const AUDIT_FILE = path.join(app.getPath('userData'), 'outbound-audit.jsonl');
const MAX_AUDIT_BYTES = 8 * 1024 * 1024;

interface OutboundAuditEntry {
  event?: 'confirmed' | 'request';
  confirmed_at?: string;
  request_body_sha256?: string;
  ts: string;
  target: string;
  model: string;
  label: string;
  task_code: string;
  input_manifest_prefix: string;
  duration_ms: number;
  ok: boolean;
  http_status: number | null;
  finish_reason: string | null;
  response_chars: number | null;
  error: string | null;
}

function appendOutboundAudit(entry: OutboundAuditEntry, required = false): void {
  try {
    // 追加式：台账记的是"已经发生的事"，任何形式的改写都是篡改。
    // 超过上限时滚存一份 .1，不静默丢——丢了就查不到当初发生过什么。
    if (fs.existsSync(AUDIT_FILE) && fs.statSync(AUDIT_FILE).size > MAX_AUDIT_BYTES) {
      fs.renameSync(AUDIT_FILE, AUDIT_FILE + '.1');
    }
    fs.appendFileSync(AUDIT_FILE, JSON.stringify(entry) + '\n', 'utf-8');
  } catch (e) {
    if (required) throw e;
    // 审计写失败不能掩盖外发本身，但必须留下痕迹
    console.error('[outbound-audit] 写入失败：' + (e as Error).message);
  }
}

/** 从包与配置里取台账要记的那几项形态字段（不碰 messages 与密钥）。 */
function auditContext(cdpPayload: Record<string, unknown>, config: Record<string, unknown>, model: string):
  Omit<OutboundAuditEntry, 'ts' | 'duration_ms' | 'ok' | 'http_status' | 'finish_reason' | 'response_chars' | 'error'> {
  const task = (cdpPayload.task || {}) as Record<string, unknown>;
  const manifest = String(cdpPayload.__input_manifest_sha256 || '');
  let target = String(config.baseUrl || '');
  try {
    const u = new URL(target);
    target = u.origin + u.pathname;   // 去掉 query：那里有可能带凭据
  } catch { /* 地址不合法时原样记，反正它也发不出去 */ }
  return {
    target,
    model,
    label: String(config.label || model || ''),
    task_code: String(task.task_code || ''),
    input_manifest_prefix: manifest ? manifest.slice(0, 16) : '',
  };
}

function readOutboundAudit(limit = 200): OutboundAuditEntry[] {
  try {
    if (!fs.existsSync(AUDIT_FILE)) return [];
    const lines = fs.readFileSync(AUDIT_FILE, 'utf-8').split('\n').filter(Boolean);
    return lines.slice(-limit).reverse()
      .map(line => { try { return JSON.parse(line) as OutboundAuditEntry; } catch { return null; } })
      .filter((x): x is OutboundAuditEntry => x !== null);
  } catch { return []; }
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
/** 最近一次 HTTP 响应状态，供出网台账记录（只记状态码，不记正文）。 */
let lastHttpStatus: number | null = null;

async function callOpenAICompatible(
  messages: OutboundMessage[],
  config: { baseUrl: string; apiKey: string; model: string; timeout?: number; temperature?: number; maxTokens?: number; approvedBodySha256?: string; connectionTest?: boolean },
  onProgress: (msg: string) => void,
  controllerRegistry?: AbortController[]   // 多模型并行时由调用方提供，用于外部 abort
): Promise<ProviderCompletion> {
  if (!config.apiKey) throw new Error('未配置 API Key');
  const url = await assertPublicHttpsDestination(config.baseUrl);
  const localController = new AbortController();
  abortController = localController;   // 单模型 abort 兼容
  if (controllerRegistry) controllerRegistry.push(localController);
  lastHttpStatus = null;

  // V6.9 G12：改流式接收并汇总（为什么见 chat-stream.ts 文件头）。
  // 「超时」配置改为空闲超时：连续这么久没有任何字节才判卡死；真实分析常要几分钟，
  // 按总时长算会把正常的长回答掐断。总时长另有 30 分钟上限。
  const body = buildChatRequestBody(messages, {
    model: config.model, temperature: config.temperature, maxTokens: config.maxTokens,
  });

  onProgress('正在连接 AI 服务...');
  try {
    return await sendConfirmedBody(body, config.connectionTest === true ? bodySha256(body) : config.approvedBodySha256 || '', () => requestChatCompletionStream({
      request: https.request,
      requestOptions: {
        hostname: url.hostname,
        port: url.port || '443',
        path: url.pathname + url.search,
        method: 'POST',
        lookup: publicOnlyLookup as any,
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'text/event-stream',
          'Authorization': `Bearer ${config.apiKey}`,
          'Content-Length': Buffer.byteLength(body),
        },
      },
      body,
      idleTimeoutMs: (config.timeout || 120) * 1000,
      signal: localController.signal,
      onStatus: (status) => { lastHttpStatus = status; },
      onProgress,
    }));
  } finally {
    abortController = null;
  }
}

/** 从包的 request 段读数值参数（主程序给定；缺省交给调用处兜底）。 */
function readRequestNumber(cdpPayload: Record<string, unknown>, key: string): number | undefined {
  const request = cdpPayload.request as Record<string, unknown> | undefined;
  const value = request && typeof request === 'object' ? request[key] : undefined;
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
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
ipcMain.handle('locale:dictionary', () => gatewayDictionary());
ipcMain.handle('locale:setLanguage', (event,language:unknown) => {
  if(!mainWindow || event.sender.id!==mainWindow.webContents.id) return {ok:false};
  setGatewayLanguage(language);mainWindow.setTitle(gatewayText('工智策 · 外发网关'));return {ok:true};
});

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
    return { ok: false, error: gatewayText(e.message) };
  }
});

ipcMain.handle('cdp:loadSelectedFile', (_ev, token: unknown) => {
  try {
    const snapshot = cdpFileTokens.consume(token);
    return { ok: true, fileName: snapshot.fileName, payload: parseCdpBuffer(snapshot.content) };
  } catch (e: any) {
    return { ok: false, error: gatewayText(e.message) };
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

ipcMain.handle('config:getAll', () => {
  const { apiKey: _legacyKey, ...config } = loadConfig();
  return { ...config, models: configuredModels(config).map(publicModel) };
});

ipcMain.handle('config:save', (_ev, data: Record<string, unknown>) => {
  try { saveConfig(data); return { ok: true }; } catch (e: any) { return { ok: false, error: gatewayText(e.message) }; }
});

// 多模型列表存取（存入 config 的 models 字段）
ipcMain.handle('config:getModels', () => {
  return configuredModels().map(publicModel);
});

ipcMain.handle('config:saveModels', (_ev, models: unknown[]) => {
  try {
    const cfg = loadConfig();
    saveConfig({ ...cfg, models }, configuredModels(cfg));
    return { ok: true };
  } catch (e: any) { return { ok: false, error: gatewayText(e.message) }; }
});

ipcMain.handle('config:listPresets', () => PROVIDER_PRESETS);

ipcMain.handle('config:testConnection', async (_ev, data: Record<string, unknown>) => {
  try {
    const result = await callOpenAICompatible(
      [
        { role: 'system', content: '你是一个助手，只需回复"连接正常"。' },
        { role: 'user', content: '测试连接，请回复"连接正常"。' },
      ],
      {
        baseUrl: String(data.baseUrl),
        apiKey: resolveApiKey(data),
        model: String(data.model),
        timeout: 15,
        connectionTest: true,
      },
      () => {}
    );
    return { ok: true, message: '连接成功，模型已响应：' + (result.text || '（正文为空，finish_reason=' + (result.finishReason || '未知') + '）').substring(0, 50) };
  } catch (e: any) {
    return { ok: false, error: gatewayText(e.message) };
  }
});

function consumeGatewayApproval(sender: number, payload: Record<string, unknown>, models: Record<string, unknown>[], approval: {token?:unknown; hashes?:unknown} | undefined) {
  if (!mainWindow || mainWindow.webContents.id !== sender) throw new Error('非法窗口来源');
  const confirmed = outboundConfirmations.consume(sender, approval?.token, {payload,models}, approval?.hashes);
  confirmed.requests.forEach((request, index) => appendOutboundAudit({ ...auditContext(payload, models[index], request.model),
    ts:confirmed.confirmedAt, confirmed_at:confirmed.confirmedAt, request_body_sha256:request.bodySha256,
    event:'confirmed', duration_ms:0, ok:true, http_status:null, finish_reason:null, response_chars:null, error:null }, true));
  return confirmed;
}

ipcMain.handle('gateway:prepare', (event, payload: Record<string, unknown>, models: Record<string, unknown>[]) => {
  try {
    if (!mainWindow || mainWindow.webContents.id !== event.sender.id) throw new Error('非法窗口来源');
    if (!Array.isArray(models) || !models.length || models.length>MAX_CONCURRENT_MODELS) throw new Error('请选择有效的模型数量');
    const messages=extractOutboundMessages(payload);
    const requests=models.map(config => {
      const target = new URL(String(config.baseUrl));
      if (target.protocol !== 'https:' || target.username || target.password) throw new Error('只允许不含凭据的 HTTPS 地址');
      const body=buildChatRequestBody(messages,{model:String(config.model),temperature:readRequestNumber(payload,'temperature'),maxTokens:readRequestNumber(payload,'max_tokens')});
      return {label:String(config.label || config.model),target:target.href,model:String(config.model),body,bodySha256:bodySha256(body)};
    });
    return {ok:true,...outboundConfirmations.prepare(event.sender.id,{payload,models},requests)};
  } catch(e) { return {ok:false,error:gatewayText((e as Error).message)}; }
});

// 单模型发送同样必须经过完整内容确认。
ipcMain.handle('gateway:send', async (event, cdpPayload: Record<string, unknown>, config: Record<string, unknown>, approval?: {token?:unknown;hashes?:unknown}) => {
  const onProgress = (msg: string) => event.sender.send('gateway:progress', msg);
  const auditStarted = Date.now();
  const auditBase = auditContext(cdpPayload, config, String(config.model || ''));
  try {
    const approved=consumeGatewayApproval(event.sender.id,cdpPayload,[config],approval);
    const { result, rawResponse } = await runGatewayPipeline({
      cdpPayload,

      provider: (messages, progress) => callOpenAICompatible(
        messages,
        {
          baseUrl: String(config.baseUrl), apiKey: resolveApiKey(config), model: String(config.model),
          timeout: Number(config.timeout) || 120,
          temperature: readRequestNumber(cdpPayload, 'temperature'),
          maxTokens: readRequestNumber(cdpPayload, 'max_tokens'),
          approvedBodySha256:approved.requests[0].bodySha256,
        },
        progress
      ),
      modelName: String(config.model),
      modelVersion: String(config.model),
      onProgress,
    });
    appendOutboundAudit({ ...auditBase, event: 'request', ts: new Date().toISOString(), duration_ms: Date.now() - auditStarted,
      ok: true, http_status: lastHttpStatus, finish_reason: (result.finish_reason as string | null) ?? null,
      response_chars: rawResponse.length, error: null });
    return { ok: true, result, rawResponse };
  } catch (e: any) {
    appendOutboundAudit({ ...auditBase, event: 'request', ts: new Date().toISOString(), duration_ms: Date.now() - auditStarted,
      ok: false, http_status: lastHttpStatus, finish_reason: null, response_chars: null, error: String(e.message || e) });
    return { ok: false, error: gatewayText(e.message) };
  }
});

// 多模型并行发送：返回每个模型的独立结果
// 用局部数组跟踪每个模型的 AbortController，供 gateway:abort 正确中止全部
const activeMultiControllers: AbortController[] = [];

ipcMain.handle('gateway:sendMulti', async (event, cdpPayload: Record<string, unknown>, models: Record<string, unknown>[], approval?: {token?:unknown;hashes?:unknown}) => {
  if (!Array.isArray(models) || models.length === 0) {
    return { ok: false, error: gatewayText('请至少选择一个模型') };
  }
  if (models.length > MAX_CONCURRENT_MODELS) {
    return { ok: false, error: gatewayText(`最多同时发送 ${MAX_CONCURRENT_MODELS} 个模型，当前选择了 ${models.length} 个`) };
  }

  // 包内消息只取一次，多个模型共用同一份——"同一份内容发给 N 个模型"是这里的语义，
  // 各模型自己再拼一份会让它们收到的东西悄悄不同。
  let sharedMessages: OutboundMessage[];
  try { sharedMessages = extractOutboundMessages(cdpPayload); }
  catch (e: any) { return { ok: false, error: gatewayText(e.message) }; }
  const total = models.length;
  let approved: ReturnType<typeof consumeGatewayApproval>;
  try { approved=consumeGatewayApproval(event.sender.id,cdpPayload,models,approval); }
  catch(e) { return {ok:false,error:gatewayText((e as Error).message),results:[]}; }

  // 清空并注册本次调用的所有 controller
  activeMultiControllers.length = 0;

  // 并行调用，各自独立上报进度
  const tasks = models.map(async (cfg, idx) => {
    const label = String(cfg.label || cfg.model || `模型${idx + 1}`);
    const request = approved.requests[idx];
    const modelId = createHash('sha256').update(JSON.stringify([request.target, request.model, label, idx]))
      .digest('hex').slice(0, 12);
    const sendProgress = (msg: string) =>
      event.sender.send('gateway:progress', `[${label}] ${msg}`);
    // 并行时每个模型各记一条：台账要能回答"这一次到底发给了谁、各自什么结果"。
    // ⚠ lastHttpStatus 是模块级的，并行下会串——所以这里只记 null，
    //   宁可少记一个字段，也不记一个可能张冠李戴的状态码。
    const auditStarted = Date.now();
    const auditBase = auditContext(cdpPayload, cfg, String(cfg.model || ''));
    try {
      const { result, rawResponse } = await runGatewayPipeline({
        cdpPayload,
        messagesOverride: sharedMessages,
        provider: (messages, progress) => callOpenAICompatible(
          messages,
          {
            baseUrl: String(cfg.baseUrl), apiKey: resolveApiKey(cfg), model: String(cfg.model),
            timeout: Number(cfg.timeout) || 120,
            temperature: readRequestNumber(cdpPayload, 'temperature'),
            maxTokens: readRequestNumber(cdpPayload, 'max_tokens'),
            approvedBodySha256: request.bodySha256,
          },
          progress,
          activeMultiControllers   // 传入共享数组，函数内部 push 自己的 controller
        ),
        modelName: label,
        modelVersion: String(cfg.model),
        onProgress: sendProgress,
        messages: { building: '开始调用...', parsing: '解析响应...' },
      });
      appendOutboundAudit({ ...auditBase, event: 'request', ts: new Date().toISOString(), duration_ms: Date.now() - auditStarted,
        ok: true, http_status: null, finish_reason: (result.finish_reason as string | null) ?? null,
        response_chars: rawResponse.length, error: null });
      return { ok: true as const, label, modelId, result, rawResponse };
    } catch (e: any) {
      appendOutboundAudit({ ...auditBase, event: 'request', ts: new Date().toISOString(), duration_ms: Date.now() - auditStarted,
        ok: false, http_status: null, finish_reason: null, response_chars: null, error: String((e as Error).message || e) });
      return { ok: false as const, label, error: gatewayText((e as Error).message) };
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
ipcMain.handle('cdp:exportMultiResults', async (_ev, results: Array<{ modelId: string; result: Record<string, unknown> }>) => {
  if (!mainWindow) return { ok: false, error: gatewayText('窗口不存在') };
  if (!Array.isArray(results) || !results.length || results.some(entry => !entry || !/^[a-f0-9]{12}$/.test(entry.modelId) || !entry.result)) {
    return { ok: false, error: gatewayText('没有可导出的成功结果') };
  }
  const dir = await dialog.showOpenDialog(mainWindow, {
    title: '选择导出目录（将生成多个结果文件）',
    properties: ['openDirectory'],
  });
  if (dir.canceled || !dir.filePaths.length) return { ok: false, canceled: true };
  const outDir = dir.filePaths[0];
  const exported: string[] = [];
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  for (const { modelId, result } of results) {
    const taskCode = String(result.task_code || 'result').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 45);
    const label = String(result.model_name || 'model').replace(/[^A-Za-z0-9_\u4e00-\u9fff-]/g, '_').slice(0, 45);
    const fileName = `${taskCode}_${label}_${modelId}_${timestamp}_${randomUUID().slice(0, 8)}.cdpr`;
    const filePath = path.join(outDir, fileName);
    try {
      fs.writeFileSync(filePath, JSON.stringify(result, null, 2), { encoding: 'utf-8', flag: 'wx' });
      exported.push(filePath);
    } catch (error) {
      return { ok: false, files: exported, error: gatewayText((error as Error).message) };
    }
  }
  return { ok: true, files: exported, dir: outDir };
});

ipcMain.handle('audit:list', (_ev, limit?: number) => readOutboundAudit(typeof limit === 'number' ? limit : 200));
ipcMain.handle('audit:path', () => AUDIT_FILE);

ipcMain.handle('gateway:abort', () => {
  // 单模型：中止模块级 abortController
  abortController?.abort();
  // 多模型并行：中止 activeMultiControllers 中所有正在运行的 controller
  activeMultiControllers.forEach(c => c.abort());
  activeMultiControllers.length = 0;
  return { ok: true };
});

// ── Prompt 模板：整组下线 ────────────────────────────────────────────────────
//
// 网关曾经有自己的提示词模板（还是写死的针状焦工艺），用户还能在界面上改它。
// 那是"结果不一致"的直接来源：同一个任务，主程序直连用产品模板，走网关用另一份。
// 2026-09-18 起提示词只由主程序生成并放进 .cdp，网关一个字都不碰。
//
// 三个 handler 保留但只回明确的拒绝，而不是直接删掉：旧版界面若还在调它们，
// 得到的是一句能读懂的话，而不是 "No handler registered" 这种看不出所以然的报错。
const PROMPT_FEATURE_RETIRED = '外发网关不再持有提示词模板：提示词由主程序在导出 .cdp 时生成，网关只负责原样转发。';
ipcMain.handle('prompt:getDefault', () => ({ ok: false, retired: true, error: PROMPT_FEATURE_RETIRED }));
ipcMain.handle('prompt:getSaved', () => ({ ok: false, retired: true, error: PROMPT_FEATURE_RETIRED }));
ipcMain.handle('prompt:save', () => ({ ok: false, retired: true, error: PROMPT_FEATURE_RETIRED }));
