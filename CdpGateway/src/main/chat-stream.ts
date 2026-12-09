// ── OpenAI 兼容接口的流式调用与汇总 ──────────────────────────────────────────
//
// 为什么必须流式（V6.9 G12，N1 第二轮 G1 实测）：非流式请求要等模型把整段回答生成完才回正文，
// 期间连接上一个字节都没有。实测 DeepSeek 在生成超过约 12 秒时，会在 200 响应头之后、正文
// 0 字节时被 ECONNRESET（11.9 s / 12.4 s 两次），而同样的输入改流式 19.8 s 正常完成。
// 真实分析动辄几分钟，所以非流式的网关离线链路在这条网络路径上每次都必挂；主程序一直用
// stream:true，这是两边一个成功一个失败的全部原因。
//
// 汇总时 finish_reason / usage 必须带出去：推理型模型把预算烧在思维链上时，正文为空或被截断，
// finish_reason=length 是唯一能说明"不是模型没话说"的证据（J50、D9 同一形态）。
import { StringDecoder } from 'string_decoder';
import type { OutboundMessage, ProviderCompletion } from './cdp-core';

// 本文件不引入 http/https：真正的 request 函数由 index.ts 注入（生产是 https.request + publicOnlyLookup），
// 出站点只有 index.ts 一处，外发白名单门据此锁定。下面是注入所需的最小结构类型。
interface StreamResponse {
  statusCode?: number;
  headers?: Record<string, string | string[] | undefined>;
  on(event: string, listener: (...args: any[]) => void): unknown;
}
interface StreamClientRequest {
  on(event: string, listener: (...args: any[]) => void): unknown;
  write(chunk: string): unknown;
  end(): unknown;
  destroy(error?: Error): unknown;
}

/** 汇总后正文上限（与改流式前的整包上限同一数值）。 */
export const MAX_STREAM_TEXT_CHARS = 2 * 1024 * 1024;
/** 原始字节上限：SSE 每个片段都包一层 JSON，原始字节约是正文的几十倍，故单独放宽。 */
export const MAX_STREAM_RAW_BYTES = 64 * 1024 * 1024;
/** 总时长上限：空闲超时管"卡死"，这里只防一个永远在吐字节的连接。 */
export const MAX_STREAM_TOTAL_MS = 30 * 60 * 1000;
/** 非 2xx 时最多读多少字节的错误正文用来说明原因。 */
const MAX_ERROR_BODY_BYTES = 64 * 1024;

export interface ChatRequestConfig {
  model: string;
  temperature?: number;
  maxTokens?: number;
}

/** 请求体：messages / temperature / max_tokens 由主程序在包里给定，网关不改一个字，只加 stream。 */
export function buildChatRequestBody(messages: OutboundMessage[], config: ChatRequestConfig): string {
  return JSON.stringify({
    model: config.model,
    messages,
    temperature: typeof config.temperature === 'number' ? config.temperature : 0.3,
    // ⚠ max_tokens 必须带上：不带的话，推理型模型会把输出预算全烧在思维链上（J50 形态）。
    ...(typeof config.maxTokens === 'number' && config.maxTokens > 0 ? { max_tokens: config.maxTokens } : {}),
    stream: true,
  });
}

/** 从 OpenAI 兼容的错误对象里取一句人话；取不到就返回空串。 */
function errorMessageOf(json: unknown): string {
  if (!json || typeof json !== 'object') return '';
  const err = (json as Record<string, unknown>).error;
  if (typeof err === 'string') return err;
  if (err && typeof err === 'object' && typeof (err as Record<string, unknown>).message === 'string') {
    return String((err as Record<string, unknown>).message);
  }
  return '';
}

/**
 * SSE 汇总器：按行处理 `data:` 事件，拼接 choices[0].delta.content，记下 finish_reason 与 usage。
 * 服务端无视 stream 直接回整段 JSON 时，finish() 会按非流式响应解析——不因对方实现差异而失败。
 */
export class ChatStreamAggregator {
  private buffer = '';
  private parts: string[] = [];
  private chars = 0;
  private finishReason: string | null = null;
  private usage: Record<string, unknown> | null = null;
  private sawEvent = false;
  private sawDone = false;

  constructor(private format: 'auto' | 'json' | 'sse' = 'auto') {}

  get receivedChars(): number { return this.chars; }

  push(chunk: string): void {
    this.buffer += chunk;
    if (this.format === 'auto') {
      const first = this.buffer.trimStart()[0];
      if (first) this.format = first === '{' || first === '[' ? 'json' : 'sse';
    }
    if (this.format !== 'sse') {
      if (this.buffer.length > MAX_STREAM_TEXT_CHARS * 4) throw new Error('模型响应格式异常：JSON 超过上限');
      return;
    }
    let nl = this.buffer.indexOf('\n');
    while (nl !== -1) {
      this.handleLine(this.buffer.slice(0, nl));
      this.buffer = this.buffer.slice(nl + 1);
      nl = this.buffer.indexOf('\n');
    }
    // 限制没有换行的 SSE 残段，防止半个事件持续增长。
    if (this.buffer.length > MAX_STREAM_TEXT_CHARS * 4) throw new Error('模型响应格式异常：单行超过上限');
  }

  private handleLine(raw: string): void {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (!line || line.startsWith(':')) return;           // 空行是事件分隔，冒号开头是保活注释
    if (!line.startsWith('data:')) return;                // event: / id: / retry: 与正文无关
    const data = line.slice(5).trim();
    if (!data) return;
    this.sawEvent = true;
    if (data === '[DONE]') { this.sawDone = true; return; }
    let json: Record<string, unknown>;
    try { json = JSON.parse(data) as Record<string, unknown>; }
    catch { throw new Error('模型流式响应中有无法解析的片段'); }
    const errMsg = errorMessageOf(json);
    if (errMsg) throw new Error('模型返回错误：' + errMsg);
    this.absorbChoice(json, 'delta');
  }

  private absorbChoice(json: Record<string, unknown>, field: 'delta' | 'message'): void {
    if (json.usage && typeof json.usage === 'object') this.usage = json.usage as Record<string, unknown>;
    const choices = Array.isArray(json.choices) ? json.choices : [];
    const choice = (choices[0] || null) as Record<string, unknown> | null;
    if (!choice) return;
    const part = choice[field] as Record<string, unknown> | undefined;
    // reasoning_content（思维链）不进正文：主程序要的是 JSON 结论，思维链只是让连接保持有字节。
    const content = part && typeof part.content === 'string' ? part.content : '';
    if (content) {
      this.chars += content.length;
      if (this.chars > MAX_STREAM_TEXT_CHARS) throw new Error('模型响应超过 2 MiB 限制');
      this.parts.push(content);
    }
    if (typeof choice.finish_reason === 'string' && choice.finish_reason) this.finishReason = choice.finish_reason;
  }

  finish(): ProviderCompletion {
    const rest = this.buffer.trim();
    this.buffer = '';
    if (this.format === 'json' && rest) {
      // 服务端无视 stream:true，回了整段非流式 JSON
      let json: Record<string, unknown>;
      try { json = JSON.parse(rest) as Record<string, unknown>; }
      catch (e) { throw new Error('响应解析失败: ' + (e as Error).message); }
      const errMsg = errorMessageOf(json);
      if (errMsg) throw new Error('模型返回错误：' + errMsg);
      this.absorbChoice(json, 'message');
      return { text: this.parts.join(''), finishReason: this.finishReason, usage: this.usage };
    }
    if (rest) this.handleLine(rest);
    if (!this.sawEvent) throw new Error('模型响应为空');
    // 既没有 [DONE] 也没有 finish_reason：流在半路断了。不能把半截正文当成完整结果交回去。
    if (!this.sawDone && !this.finishReason) {
      throw new Error(`模型流式响应在结束前中断（已收到 ${this.chars} 字），未生成回包`);
    }
    return { text: this.parts.join(''), finishReason: this.finishReason, usage: this.usage };
  }
}

export interface StreamRequestOptions {
  /** https.request（生产）或 http.request（测试本地桩）。 */
  request: (options: any, callback: (res: StreamResponse) => void) => StreamClientRequest;
  requestOptions: Record<string, unknown>;
  body: string;
  /** 连续多久收不到任何字节就判超时（原「超时」配置的新语义）。 */
  idleTimeoutMs: number;
  totalTimeoutMs?: number;
  signal?: AbortSignal;
  onStatus?: (status: number | null) => void;
  onProgress?: (message: string) => void;
}

/** 发出流式请求并汇总。任何失败都 reject 一个带人话的 Error；只 settle 一次。 */
export function requestChatCompletionStream(opts: StreamRequestOptions): Promise<ProviderCompletion> {
  return new Promise<ProviderCompletion>((resolve, reject) => {
    let settled = false;
    let req: StreamClientRequest | null = null;
    let idleTimer: NodeJS.Timeout | null = null;
    const totalMs = opts.totalTimeoutMs ?? MAX_STREAM_TOTAL_MS;
    const totalTimer = setTimeout(() => fail(new Error(`模型调用超过总时长上限 ${Math.round(totalMs / 1000)} 秒，已中止`)), totalMs);

    const cleanup = () => {
      clearTimeout(totalTimer);
      if (idleTimer) clearTimeout(idleTimer);
      if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (req) req.destroy();
      reject(error);
    };
    const succeed = (value: ProviderCompletion) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const touch = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => fail(new Error(
        `模型连续 ${Math.round(opts.idleTimeoutMs / 1000)} 秒没有任何输出，已中止`)), opts.idleTimeoutMs);
    };
    const onAbort = () => fail(new Error('请求已中止'));

    if (opts.signal) {
      if (opts.signal.aborted) { onAbort(); return; }
      opts.signal.addEventListener('abort', onAbort);
    }

    touch();
    req = opts.request(opts.requestOptions, (res) => {
      touch();
      const status = res.statusCode ?? null;
      if (opts.onStatus) opts.onStatus(status);
      const decoder = new StringDecoder('utf8');   // 多字节汉字可能被切在两个分块之间

      if (!status || status < 200 || status >= 300) {
        let errBody = '';
        res.on('data', (chunk: Buffer) => { touch(); if (errBody.length < MAX_ERROR_BODY_BYTES) errBody += decoder.write(chunk); });
        res.on('end', () => {
          let detail = '';
          try { detail = errorMessageOf(JSON.parse(errBody)); } catch { /* 非 JSON 错误页 */ }
          fail(new Error(`模型服务返回 HTTP ${status}${detail ? '：' + detail : ''}；已拒绝重定向和非成功响应`));
        });
        res.on('error', (e: Error) => fail(e));
        return;
      }

      if (opts.onProgress) opts.onProgress(`已连接，正在接收模型输出... (HTTP ${status})`);
      const header = res.headers?.['content-type'];
      const mime = (Array.isArray(header) ? header[0] : header)?.split(';')[0]?.trim().toLowerCase();
      const format = mime === 'text/event-stream' ? 'sse'
        : (mime === 'application/json' || mime?.endsWith('+json')) ? 'json' : 'auto';
      const agg = new ChatStreamAggregator(format);
      let raw = 0;
      let lastReport = Date.now();
      res.on('data', (chunk: Buffer) => {
        if (settled) return;
        touch();
        raw += chunk.length;
        if (raw > MAX_STREAM_RAW_BYTES) { fail(new Error('模型响应超过原始字节上限')); return; }
        try { agg.push(decoder.write(chunk)); }
        catch (e) { fail(e as Error); return; }
        if (opts.onProgress && Date.now() - lastReport > 2000) {
          lastReport = Date.now();
          opts.onProgress(`正在接收模型输出... 已收到 ${agg.receivedChars} 字`);
        }
      });
      res.on('end', () => {
        if (settled) return;
        try { agg.push(decoder.end()); succeed(agg.finish()); }
        catch (e) { fail(e as Error); }
      });
      // 连接在正文中途被重置：Node 先发 aborted/error，end 不会到来
      res.on('aborted', () => fail(new Error(`模型流式响应在结束前中断（已收到 ${agg.receivedChars} 字），未生成回包`)));
      res.on('error', (e: Error) => fail(e));
    });
    req.on('error', (e: Error) => fail(e));
    req.write(opts.body);
    req.end();
  });
}
