/**
 * 网关核心逻辑：CDP 解析 / Prompt 构建 / 回包解析 / 调用编排。
 *
 * 本文件**不得** import electron —— 只依赖 Node 内置模块，以便在无 Electron 运行时
 * 的测试进程中直接 require（P1-6 网关 E2E）。所有 Electron 相关的路径、配置存储、
 * 窗口与 IPC 注册保留在 index.ts。
 */
import fs from 'fs';
import crypto from 'crypto';

// ── CDP 二进制格式解析 ────────────────────────────────────────────────────────
export const CDP_MAGIC = Buffer.from('CDP1');

/** 解析 .cdp 字节流（校验魔数 + SHA256），返回带来源指纹的 payload。 */
export function parseCdpBuffer(buf: Buffer): Record<string, unknown> {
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

export function parseCdpFile(filePath: string): Record<string, unknown> {
  return parseCdpBuffer(fs.readFileSync(filePath));
}

// ── 外发内容：由主程序在包里给定，网关不得自拼 ──────────────────────────────
//
// 2026-09-18 之前这里有一份写死的**延迟焦化针状焦**系统提示词，以及一个从 CDP
// 现拼用户消息的 buildUserPrompt()。阶段 6 验收实测到两个后果：
//   ① 一个 FCC 任务拿回来的建议在拿针状焦的 CTE、中间相说事（模板与工艺无关）；
//   ② buildUserPrompt 只读三张值表，而主程序的导出包刻意不带它们
//      ⇒ 送出去的 Prompt 只有 858 字、零工艺数据，模型每条建议都写着
//      「上下文未提供具体数值，无法判断偏离方向」。
//
// 产品意图（负责人 2026-09-18 确认）：**网关只是物理隔离的搬运通道，
// 结果应当与主程序直连一致。** 因此提示词、脱敏、出境门全部由主程序负责，
// 网关只负责"把包里给定的 messages 原样发出去，把响应原样带回来"。
//
// ⚠ 这里**刻意不留任何回退**：包里没有 request.messages 就直接拒绝调用。
// 留一条"回退到内置模板"的后路，等于让两条路重新分叉，而且分叉时悄无声息。

// ── 从 CDP payload 取出主程序已经组装好的 messages ──────────────────────────
export interface OutboundMessage { role: string; content: string }

/**
 * 读出主程序放进包里的外发消息。网关**只做取用，不做组装**。
 *
 * 包里没有、形状不对、或是旧格式包（还带着 allowed_action_targets 却没有 request）
 * 一律当场拒绝——旧包的内容没过脱敏与出境门，发出去就是一次未受控外发。
 */
export function extractOutboundMessages(cdpPayload: Record<string, unknown>): OutboundMessage[] {
  const request = cdpPayload.request as Record<string, unknown> | undefined;
  if (!request || typeof request !== 'object') {
    throw new Error('该 .cdp 不含外发消息（request）。它可能是旧版导出包——旧包的内容未经脱敏与出境门校验，网关拒绝发送。请在主程序里重新导出。');
  }
  const messages = request.messages;
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new Error('该 .cdp 的 request.messages 为空，拒绝调用模型');
  }
  const out: OutboundMessage[] = [];
  for (const item of messages) {
    const m = item as Record<string, unknown>;
    const role = typeof m.role === 'string' ? m.role : '';
    const content = typeof m.content === 'string' ? m.content : '';
    if (!role || !content) throw new Error('该 .cdp 的 request.messages 里有条目缺 role 或 content，拒绝调用模型');
    out.push({ role, content });
  }
  return out;
}

// ── 回包封装：只封装，不解析 ──────────────────────────────────────────────────
//
// 旧实现在这里自己解析模型响应：找 JSON、校验 recommendations 数组、比对
// allowed_action_targets。那是把"理解业务契约"的职责放在了搬运通道上——
// 于是同一份响应，直连路径与网关路径会用两套解析、两套校验，结果不可能一致。
//
// 现在网关只做一件事：把**原始响应文本**连同来源指纹一起封回去，由主程序用它
// 自己那套（C5 响应校验 → 脱敏还原 → 第二道规则 → parseRecommendations）解析。
// 解析只发生在一个地方，两条路的结果才谈得上一致。

export interface GatewayResultEnvelope extends Record<string, unknown> {
  schema_version: 2;
  source: 'offline_gateway';
  task_code: string;
  process_code: string;
  input_manifest_sha256: string;
  generated_at: string;
  model_name: string;
  model_version: string;
  /** 模型原始响应正文，逐字不动。主程序按自己的契约解析。 */
  raw_completion: string;
  /** 归因用的形态字段。推理模型正文为空时，靠它们区分"预算耗尽"与"真的解析不出"。 */
  finish_reason: string | null;
  usage: Record<string, unknown> | null;
}

export function buildResultEnvelope(
  rawText: string,
  cdpPayload: Record<string, unknown>,
  modelName: string,
  modelVersion: string,
  meta?: { finishReason?: string | null; usage?: Record<string, unknown> | null },
): GatewayResultEnvelope {
  const task = (cdpPayload.task || {}) as Record<string, unknown>;
  const inputHash = String(cdpPayload.__input_manifest_sha256 || '');
  const processCode = String(task.process_code || '');
  if (!inputHash || !processCode) throw new Error('CDP 缺少来源指纹或 process_code');
  // 空正文不在这里判死：它可能是推理模型把输出预算烧光了（finish_reason=length），
  // 也可能是真的没话说。网关如实带回形态，归因留给主程序——把证据销毁在传输层，
  // 后面谁也查不出来（这正是 J50 的教训）。
  return {
    schema_version: 2,
    source: 'offline_gateway',
    task_code: String(task.task_code || ''),
    process_code: processCode,
    input_manifest_sha256: inputHash,
    generated_at: new Date().toISOString(),
    model_name: modelName,
    model_version: modelVersion,
    raw_completion: rawText,
    finish_reason: meta?.finishReason ?? null,
    usage: meta?.usage ?? null,
  };
}

// ── 调用编排（Provider 可注入，便于离线 E2E） ────────────────────────────────
export type ProgressFn = (msg: string) => void;

export interface ProviderCompletion {
  text: string;
  finishReason?: string | null;
  usage?: Record<string, unknown> | null;
}

/** 模型调用抽象：生产实现是 index.ts 的 callOpenAICompatible，测试注入 mock。 */
export type ProviderFn = (messages: OutboundMessage[], onProgress: ProgressFn) => Promise<ProviderCompletion>;

export interface GatewayPipelineOptions {
  cdpPayload: Record<string, unknown>;
  provider: ProviderFn;
  modelName: string;
  modelVersion: string;
  onProgress?: ProgressFn;
  /** 多模型并行时由调用方预取并共享，缺省则内部从包里取。 */
  messagesOverride?: OutboundMessage[];
  /** 进度文案（多模型路径与单模型路径措辞不同，保持既有行为）。 */
  messages?: { building?: string; parsing?: string };
}

export interface GatewayPipelineResult {
  result: GatewayResultEnvelope;
  rawResponse: string;
}

/** 取包内 messages → 调模型 → 封回包。异常原样上抛，由调用方转成 {ok:false}。 */
export async function runGatewayPipeline(opts: GatewayPipelineOptions): Promise<GatewayPipelineResult> {
  const onProgress: ProgressFn = opts.onProgress || (() => {});
  const buildingMsg = opts.messages?.building ?? '正在读取外发内容...';
  const parsingMsg = opts.messages?.parsing ?? '正在封装回包...';

  const outboundMessages = opts.messagesOverride ?? extractOutboundMessages(opts.cdpPayload);
  if (buildingMsg) onProgress(buildingMsg);
  const completion = await opts.provider(outboundMessages, onProgress);
  onProgress(parsingMsg);
  const result = buildResultEnvelope(completion.text, opts.cdpPayload, opts.modelName, opts.modelVersion, {
    finishReason: completion.finishReason ?? null,
    usage: completion.usage ?? null,
  });
  return { result, rawResponse: completion.text };
}
