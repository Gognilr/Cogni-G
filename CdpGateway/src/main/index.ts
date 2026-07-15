import { app, BrowserWindow, ipcMain, dialog, safeStorage } from 'electron';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import https from 'https';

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

// ── CDP 二进制格式解析 ────────────────────────────────────────────────────────
const CDP_MAGIC = Buffer.from('CDP1');

function parseCdpFile(filePath: string): Record<string, unknown> {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 36) throw new Error('文件损坏：长度不足');
  if (!buf.subarray(0, 4).equals(CDP_MAGIC)) throw new Error('格式错误：不是有效的 .cdp 文件');
  const storedChecksum = buf.subarray(4, 36);
  const jsonBuf = buf.subarray(36);
  const computed = crypto.createHash('sha256').update(jsonBuf).digest();
  if (!storedChecksum.equals(computed)) throw new Error('校验失败：文件可能已损坏或被篡改');
  const payload = JSON.parse(jsonBuf.toString('utf-8')) as Record<string, unknown>;
  const header = payload.header as Record<string, unknown> | undefined;
  if (!header || header.magic !== 'CDP1') throw new Error('文件头不正确');
  // 该指纹来自通过校验的 CDP 内容，输出回包时用于主程序的来源绑定。
  payload.__input_manifest_sha256 = storedChecksum.toString('hex');
  return payload;
}

// ── 默认 Prompt 模板 ──────────────────────────────────────────────────────────
const DEFAULT_PROMPT_TEMPLATE = `你是一位专业的化工工艺智能决策专家，专注于延迟焦化（油系针状焦）工艺优化，能够根据脱敏后的生产数据发现问题并给出可落地的改进建议。

【数据说明】
用户提供的数据已经过四级脱敏处理：
- 字段名称、设备位号、供应商名等已替换为代号（F_开头为字段代号，N_开头为设备节点代号）
- 数值和单位保持真实，可直接用于数量级判断
- 若上下文包含偏差比字段（target_deviation_ratio / setpoint_deviation_ratio），正值表示偏高、负值表示偏低，优先据此判断偏离方向
- 若上下文包含 causal_topology（因果拓扑），请沿物料流方向向上游追溯根因，不要建议调整位于下游、对当前质量无因果贡献的孤立参数

【针状焦工艺背景知识】
- 原料品质是CTE（热膨胀系数）最主要影响因素：硫/氮含量越高，CTE越高（越差），应优先考虑原料改善
- 煅烧温度直接影响真密度：温度越高，石墨化越充分，真密度越接近2.15 g/cm³
- 炉温过低会导致中间相发育不充分，影响各向异性；炉温过高会引起炉管结焦
- 循环比影响焦炭产率和中间相质量：循环比过高稀释芳香性，过低影响热平衡
- 金属元素（Ni/V）主要影响灰分，间接影响煅烧质量

【分析要求】
  1. 给出 3～6 条具体的优化建议，按优先级排序，覆盖不同维度
2. 优先关注实际值与目标值偏差最大的指标（偏差比绝对值最大的）
3. 若有因果拓扑，沿物料流方向追溯：原料性质→焦化操作→分馏→煅烧→产品质量
4. 每条建议须包含量化建议范围（有数据支撑时）和清晰的推理链
5. 若认知不确定性高（上下文明确指出）或数据质量存疑，降低结论确定性并建议补采样
6. 禁止给出超出物理/设备安全边界的建议（如炉温超过 530℃、煅烧温度超过 1400℃）

【输出格式】
必须严格按照以下 JSON 格式返回，不输出任何其他文字：

{
  "recommendations": [
    {
      "recommendation_type": "parameter_adjustment",
      "goal_text": "优化目标的简要描述（例：降低热膨胀系数CTE至2.5以下）",
      "action_target_name": "操作对象名称（使用上下文中的参数名称或代号）",
      "action_target_code": "必须从【允许回写字段】中原样选择，禁止编造",
      "action_direction": "increase / decrease / hold / replace / optimize_combination",
      "suggested_range_min": 数值或null,
      "suggested_range_max": 数值或null,
      "unit": "单位或null",
      "reasoning": "推理依据（3-5句话）：指出哪个指标异常、偏差方向、影响链路、建议依据",
      "priority_level": 1到5的整数（1最高优先级）,
      "confidence_level": "high / medium / low"
    }
  ]
}

recommendation_type 可选值：
- parameter_adjustment（工艺参数调整：炉温、塔压、循环比、煅烧温度等）
- raw_material_change（原料变更：切换低硫批次、调整原料配比等）
- process_flow（工艺流程优化：操作顺序、时序调整等）
- quality_control（质量控制建议：采样频率、检测方法改善等）

action_direction 说明（必须使用以下枚举值之一）：
- increase：增大该参数
- decrease：减小该参数
- hold：维持当前值不变
- replace：替换为其他方案
- optimize_combination：组合调整多个参数`;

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
  const url = new URL(config.baseUrl);
  if (url.protocol !== 'https:') throw new Error('仅允许 HTTPS 模型服务地址');
  if (!url.hostname) throw new Error('模型服务地址缺少主机名');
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
          port: url.port || (isHttps ? 443 : 80),
          path: url.pathname + url.search,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${config.apiKey}`,
            'Content-Length': Buffer.byteLength(body),
          },
        },
        (res) => {
          onProgress(`已连接，等待响应... (HTTP ${res.statusCode})`);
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

// ── 从 CDP payload 构建用户 Prompt ────────────────────────────────────────────
function buildUserPrompt(cdpPayload: Record<string, unknown>): string {
  const task = (cdpPayload.task || {}) as Record<string, unknown>;
  const typeMap: Record<string, string> = {
    target_achievement: '达标分析',
    current_optimization: '当前工艺优化',
    raw_material_reverse: '原料配方反推',
    process_reverse: '工艺参数反推',
    review_diagnosis: '异常复盘诊断',
  };

  let prompt = `任务类型：${typeMap[task.task_type as string] || String(task.task_type || '通用分析')}
优化目标：${task.target_summary || '未指定'}
约束条件：${task.constraint_summary || '无'}

`;

  const targets = Array.isArray(cdpPayload.allowed_action_targets) ? cdpPayload.allowed_action_targets as Array<Record<string, unknown>> : [];
  if (!targets.length) throw new Error('CDP 未携带允许回写字段，拒绝调用模型');
  prompt += '【允许回写字段】\n' + targets.map(item => `  · ${String(item.field_code || '')}${item.unit ? `（${String(item.unit)}）` : ''}`).join('\n') + '\n\n';

  const metricValues = (cdpPayload.process_metric_values || []) as Array<Record<string, unknown>>;
  if (metricValues.length > 0) {
    prompt += '【工艺参数数据】\n';
    metricValues.forEach((m: Record<string, unknown>) => {
      const val = m.actual_value ?? m.target_value ?? '-';
      const unit = m.unit || '';
      const name = m.field_name || m.field_code || '未知字段';
      prompt += `  · ${name}：${val} ${unit}\n`;
    });
    prompt += '\n';
  }

  const stageResults = (cdpPayload.stage_result_values || []) as Array<Record<string, unknown>>;
  if (stageResults.length > 0) {
    prompt += '【中间检测结果】\n';
    stageResults.forEach((r: Record<string, unknown>) => {
      const cur = r.current_value_number ?? '-';
      const tgt = r.target_value_number;
      const unit = r.unit || '';
      const name = r.result_name || r.field_code || '未知';
      prompt += `  · ${name}：实际 ${cur} ${unit}${tgt != null ? `  目标 ${tgt} ${unit}` : ''}\n`;
    });
    prompt += '\n';
  }

  const productResults = (cdpPayload.product_result_values || []) as Array<Record<string, unknown>>;
  if (productResults.length > 0) {
    prompt += '【产品质量指标】\n';
    productResults.forEach((p: Record<string, unknown>) => {
      const cur = p.actual_value ?? '-';
      const tgt = p.target_value;
      const unit = p.unit || '';
      const name = p.metric_name || p.field_code || '未知';
      prompt += `  · ${name}：实际 ${cur} ${unit}${tgt != null ? `  目标 ${tgt} ${unit}` : ''}\n`;
    });
  }

  return prompt;
}

// ── 结果解析 ──────────────────────────────────────────────────────────────────
function parseAIResponse(rawText: string, cdpPayload: Record<string, unknown>, modelName: string, modelVersion: string): Record<string, unknown> {
  const task = (cdpPayload.task || {}) as Record<string, unknown>;

  // 使用 indexOf/lastIndexOf 替代 [\s\S]* 贪婪正则，避免 ReDoS
  const start = rawText.indexOf('{');
  const end = rawText.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('未找到有效 JSON。原始响应：\n' + rawText.substring(0, 500));
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rawText.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    throw new Error('JSON 解析失败。原始响应：\n' + rawText.substring(0, 500));
  }
  if (!Array.isArray(parsed.recommendations)) {
    throw new Error('响应中未找到 recommendations 数组。原始响应：\n' + rawText.substring(0, 500));
  }
  const allowedCodes = new Set((Array.isArray(cdpPayload.allowed_action_targets) ? cdpPayload.allowed_action_targets : [])
    .map(item => String((item as Record<string, unknown>).field_code || '')).filter(Boolean));
  for (const rec of parsed.recommendations as Array<Record<string, unknown>>) {
    const code = typeof rec.action_target_code === 'string' ? rec.action_target_code.trim() : '';
    if (!code || !allowedCodes.has(code)) throw new Error('建议包含未授权 action_target_code');
  }
  const inputHash = String(cdpPayload.__input_manifest_sha256 || '');
  const processCode = String(task.process_code || '');
  if (!inputHash || !processCode) throw new Error('CDP 缺少来源指纹或 process_code');

  return {
    schema_version: 2,
    source: 'offline_gateway',
    task_code: task.task_code || '',
    process_code: processCode,
    input_manifest_sha256: inputHash,
    generated_at: new Date().toISOString(),
    model_name: modelName,
    model_version: modelVersion,
    recommendations: parsed.recommendations,
  };
}

// ── Electron 主进程 ───────────────────────────────────────────────────────────
let mainWindow: BrowserWindow | null = null;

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

  mainWindow.loadFile(path.join(__dirname, '../../src/renderer/index.html'));
  mainWindow.setMenuBarVisibility(false);
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

// ── IPC 注册 ──────────────────────────────────────────────────────────────────

ipcMain.handle('cdp:openFile', async () => {
  if (!mainWindow) return { ok: false };
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择 .cdp 文件',
    filters: [{ name: '化工决策数据包', extensions: ['cdp'] }],
    properties: ['openFile'],
  });
  if (result.canceled || !result.filePaths.length) return { ok: false, canceled: true };
  try {
    const payload = parseCdpFile(result.filePaths[0]);
    return { ok: true, filePath: result.filePaths[0], payload };
  } catch (e: any) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('cdp:parseFile', (_ev, filePath: string) => {
  try {
    return { ok: true, payload: parseCdpFile(filePath) };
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
    const systemPrompt = promptTemplate || getPromptTemplate();
    const userPrompt = buildUserPrompt(cdpPayload);
    onProgress('正在构建请求...');
    const rawResponse = await callOpenAICompatible(
      systemPrompt, userPrompt,
      { baseUrl: String(config.baseUrl), apiKey: String(config.apiKey), model: String(config.model), timeout: Number(config.timeout) || 120 },
      onProgress
    );
    onProgress('正在解析模型响应...');
    const parsed = parseAIResponse(rawResponse, cdpPayload, String(config.model), String(config.model));
    return { ok: true, result: parsed, rawResponse };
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
    sendProgress('开始调用...');
    try {
      const raw = await callOpenAICompatible(
        systemPrompt, userPrompt,
        { baseUrl: String(cfg.baseUrl), apiKey: String(cfg.apiKey), model: String(cfg.model), timeout: Number(cfg.timeout) || 120 },
        sendProgress,
        activeMultiControllers   // 传入共享数组，函数内部 push 自己的 controller
      );
      sendProgress('解析响应...');
      const parsed = parseAIResponse(raw, cdpPayload, label, String(cfg.model));
      return { ok: true as const, label, result: parsed, rawResponse: raw };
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
