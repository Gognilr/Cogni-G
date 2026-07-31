/**
 * W2-3 拆分自 external-model-call-service.ts：协议适配/HTTP 传输簇（2026-07-02 逐字搬运）。
 * 职责：重试配置加载、可重试状态判定、单次 HTTP 尝试执行（含 SSE 流式解析与响应体
 * 大小防护）、token 预算估算与上下文裁剪、外发/核心包提取、sleep。
 */
import { settingsRepository } from '../../repositories/settings-repository';
import { normalizeProviderResponseText } from './provider-protocol';

export const MAX_RESPONSE_BYTES = 50 * 1024 * 1024; // 50 MB — 防止超大响应 OOM
/**
 * V6.1 M8：外发请求体本地字节硬上限（UTF-8）。与 provider 的 Token 上限是两道独立的门——
 * Token 是估算值，字节是事实值；只看 Token 会让超大 payload 以供应商 413 的形式暴露，
 * 那时数据已经出境。8 MB 远高于受控聚合上下文的正常规模，命中即说明装配出了问题。
 */
export const MAX_OUTBOUND_REQUEST_BYTES = 8 * 1024 * 1024;

export type TransportTimeoutStage = 'first_byte' | 'chunk_gap' | 'overall' | null;
export type TransportDiagnostic = {
  ttfbMs: number | null;
  chunkCount: number;
  totalResponseBytes: number;
  durationMs: number;
  failureStage: 'connecting' | 'first_byte' | 'streaming' | 'parsing' | null;
  timeoutStage: TransportTimeoutStage;
  timeouts: { firstByteMs: number; chunkGapMs: number; overallMs: number };
};

  // ─────────────────────────────────────────────────────────────────────────
  // HTTP 重试辅助方法
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * 从 app_settings 读取重试配置；键不存在时使用安全默认值。
   */
export function loadRetryConfig(): { maxRetries: number; baseDelayMs: number } {
    const maxRetriesStr = settingsRepository.get('model_max_retries');
    const baseDelayStr = settingsRepository.get('model_retry_base_delay_ms');
    return {
      maxRetries: maxRetriesStr ? Math.max(0, Math.min(10, parseInt(maxRetriesStr, 10) || 0)) : 3,
      baseDelayMs: baseDelayStr ? Math.max(100, parseInt(baseDelayStr, 10) || 1000) : 1000,
    };
  }

  /**
   * 判断 HTTP 状态码是否属于可重试错误：
   * - 429 Too Many Requests（限流，稍后重试）
   * - 5xx Server Error（服务端临时故障）
   * 4xx（非429）属于客户端错误，重试没有意义，不重试。
   */
export function isRetryableHttpStatus(status: number): boolean {
    return status === 429 || (status >= 500 && status <= 599);
  }

  /**
   * 执行单次 HTTP 流式请求（SSE/stream:true），捕获所有异常并统一返回结构，不抛出。
   *
   * 三层超时防护：
   *   1. 首字节超时（FIRST_BYTE_TIMEOUT_MS=30s）：连接建立后等首个 chunk 的上限
   *   2. Chunk 间隙超时（CHUNK_GAP_TIMEOUT_MS=30s）：任意两个 chunk 之间的最大间隔
   *   3. 整体超时（overallTimeoutMs = max(config.timeout_ms, 60s)）：整个请求的硬上限
   *
   * 为什么用 stream:true：stream:false 在大模型推理期间 TCP 连接空闲
   * 会被中间网络设备 RST，导致 "terminated" 错误。SSE 持续传输 token
   * 可保持连接活跃，彻底规避该问题。
   */
export async function executeHttpAttempt(
    url: string,
    headers: Record<string, string>,
    body: string,
    timeoutMs: number,
    timeoutOverrides?: Partial<{ firstByteMs: number; chunkGapMs: number; overallMs: number }>
  ): Promise<{
    ok: boolean;
    httpStatus: number | null;
    responseText: string | null;
    thrownError: Error | null;
    isTimeout: boolean;
    isRetryable: boolean;
    diag: TransportDiagnostic;
  }> {
    // 三层超时均与用户配置联动（同时保证最小值，避免配置过小导致误判）
    // - 首字节超时：连接建立后等首个 chunk 的上限（与配置值同长）
    // - Chunk 间隙超时：任意两个 chunk 之间的最大间隔（与配置值同长，避免长 prompt 推理中断）
    // - 整体超时：整个请求的硬上限（不小于配置值）
    const configuredTimeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.round(timeoutMs) : 30000;
    const FIRST_BYTE_TIMEOUT_MS = timeoutOverrides?.firstByteMs != null
      ? Math.max(1, Math.round(timeoutOverrides.firstByteMs)) : Math.max(configuredTimeoutMs, 30000);
    const CHUNK_GAP_TIMEOUT_MS = timeoutOverrides?.chunkGapMs != null
      ? Math.max(1, Math.round(timeoutOverrides.chunkGapMs)) : Math.max(configuredTimeoutMs, 30000);
    // 整体时限不能与首包/流间隙时限相同，否则推理模型刚开始输出就会被总计时器截断。
    const overallTimeoutMs = timeoutOverrides?.overallMs != null
      ? Math.max(1, Math.round(timeoutOverrides.overallMs))
      : Math.min(30 * 60 * 1000, Math.max(configuredTimeoutMs * 3, 120000));

    const startMs = Date.now();
    const diag = {
      ttfbMs: null as number | null,
      chunkCount: 0,
      totalResponseBytes: 0,
      durationMs: 0,
      failureStage: null as 'connecting' | 'first_byte' | 'streaming' | 'parsing' | null,
      timeoutStage: null as TransportTimeoutStage,
      timeouts: {
        firstByteMs: FIRST_BYTE_TIMEOUT_MS,
        chunkGapMs: CHUNK_GAP_TIMEOUT_MS,
        overallMs: overallTimeoutMs,
      },
    };

    let didTimeout = false;
    const controller = new AbortController();

    const overallTimer = setTimeout(() => {
      didTimeout = true;
      diag.timeoutStage = 'overall';
      controller.abort();
    }, overallTimeoutMs);

    let firstByteTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      didTimeout = true;
      diag.timeoutStage = 'first_byte';
      controller.abort();
    }, FIRST_BYTE_TIMEOUT_MS);

    let chunkGapTimer: ReturnType<typeof setTimeout> | null = null;
    const resetChunkGap = () => {
      if (chunkGapTimer) clearTimeout(chunkGapTimer);
      chunkGapTimer = setTimeout(() => {
        didTimeout = true;
        diag.timeoutStage = 'chunk_gap';
        controller.abort();
      }, CHUNK_GAP_TIMEOUT_MS);
    };

    const clearAllTimers = () => {
      clearTimeout(overallTimer);
      if (firstByteTimer) { clearTimeout(firstByteTimer); firstByteTimer = null; }
      if (chunkGapTimer) { clearTimeout(chunkGapTimer); chunkGapTimer = null; }
    };

    diag.failureStage = 'connecting';

    try {
      const httpResponse = await fetch(url, {
        method: 'POST',
        headers,
        body,
        signal: controller.signal,
      });

      if (!httpResponse.ok) {
        clearAllTimers();
        const errText = await httpResponse.text().catch(() => '');
        diag.durationMs = Date.now() - startMs;
        return {
          ok: false,
          httpStatus: httpResponse.status,
          responseText: errText,
          thrownError: null,
          isTimeout: false,
          isRetryable: isRetryableHttpStatus(httpResponse.status),
          diag,
        };
      }

      // 已收到响应头，清除首字节计时器，启动 chunk-gap 计时器
      if (firstByteTimer) { clearTimeout(firstByteTimer); firstByteTimer = null; }
      diag.failureStage = 'first_byte';
      diag.ttfbMs = Date.now() - startMs;
      resetChunkGap();

      if (!httpResponse.body) {
        // 不支持流式读取，fallback 到 text()
        const contentLength = parseInt(httpResponse.headers.get('content-length') ?? '0', 10);
        if (contentLength > MAX_RESPONSE_BYTES) {
          throw new Error(`响应体过大（Content-Length: ${contentLength} 字节），已拒绝`);
        }
        const text = await httpResponse.text();
        if (Buffer.byteLength(text, 'utf-8') > MAX_RESPONSE_BYTES) {
          throw new Error(`响应体过大（超过 ${MAX_RESPONSE_BYTES / 1024 / 1024} MB），已拒绝`);
        }
        clearAllTimers();
        diag.failureStage = null;
        diag.durationMs = Date.now() - startMs;
        return {
          ok: true,
          httpStatus: httpResponse.status,
          responseText: normalizeProviderResponseText(text),
          thrownError: null,
          isTimeout: false,
          isRetryable: false,
          diag,
        };
      }

      // Some providers ignore stream:true and return one JSON document.  Do not
      // feed that document to the SSE parser, which would otherwise yield an
      // empty assistant message. Native Anthropic responses are normalized to
      // the application's existing OpenAI-compatible internal envelope.
      const responseContentType = String(httpResponse.headers.get('content-type') || '').toLowerCase();
      if (responseContentType.includes('application/json') && !responseContentType.includes('text/event-stream')) {
        const text = await httpResponse.text();
        diag.totalResponseBytes = Buffer.byteLength(text, 'utf-8');
        if (diag.totalResponseBytes > MAX_RESPONSE_BYTES) {
          throw new Error(`响应体过大（超过 ${MAX_RESPONSE_BYTES / 1024 / 1024} MB），已拒绝`);
        }
        clearAllTimers();
        diag.failureStage = null;
        diag.durationMs = Date.now() - startMs;
        return {
          ok: true,
          httpStatus: httpResponse.status,
          responseText: normalizeProviderResponseText(text),
          thrownError: null,
          isTimeout: false,
          isRetryable: false,
          diag,
        };
      }

      // ── SSE 流读取 ──
      diag.failureStage = 'streaming';
      const reader = httpResponse.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      const contentChunks: string[] = [];
      const processSseLine = (line: string): void => {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) return;
        const dataStr = trimmed.slice(5).trim();
        if (!dataStr || dataStr === '[DONE]') return;
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(dataStr) as Record<string, unknown>;
        } catch {
          return;
        }

        // OpenAI-compatible stream: choices[0].delta.content
        const choices = parsed.choices as Array<{ delta?: { content?: string } }> | undefined;
        if (Array.isArray(choices) && choices.length > 0) {
          const delta = choices[0]?.delta?.content;
          if (typeof delta === 'string') contentChunks.push(delta);
        }

        // Anthropic native /v1/messages stream:
        // content_block_delta.delta = { type: 'text_delta', text: '...' }
        if (parsed.type === 'content_block_delta') {
          const delta = parsed.delta as { type?: string; text?: string } | undefined;
          if (delta?.type === 'text_delta' && typeof delta.text === 'string') {
            contentChunks.push(delta.text);
          }
        }
        if (parsed.type === 'error') {
          const apiError = parsed.error as { message?: string; type?: string } | undefined;
          throw new Error(`Anthropic stream error: ${apiError?.message || apiError?.type || 'unknown error'}`);
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        resetChunkGap();
        diag.chunkCount++;
        diag.totalResponseBytes += value.byteLength;

        if (diag.totalResponseBytes > MAX_RESPONSE_BYTES) {
          reader.cancel().catch(() => undefined);
          clearAllTimers();
          throw new Error(`响应体过大（超过 ${MAX_RESPONSE_BYTES / 1024 / 1024} MB），已中止流读取`);
        }

        buffer += decoder.decode(value, { stream: true });

        // 按行切分解析 SSE
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? ''; // 最后一行可能不完整，留待下次

        for (const line of lines) processSseLine(line);
      }

      buffer += decoder.decode();
      for (const line of buffer.split('\n')) processSseLine(line);

      clearAllTimers();
      diag.failureStage = 'parsing';
      diag.durationMs = Date.now() - startMs;

      // 将拼装好的内容包装成标准 OpenAI 非流式响应格式，供后续代码复用
      const assembledContent = contentChunks.join('');
      const responseText = JSON.stringify({
        choices: [{ message: { role: 'assistant', content: assembledContent } }],
      });

      diag.failureStage = null;
      return {
        ok: true,
        httpStatus: httpResponse.status,
        responseText,
        thrownError: null,
        isTimeout: false,
        isRetryable: false,
        diag,
      };
    } catch (err) {
      clearAllTimers();
      diag.durationMs = Date.now() - startMs;
      const isTimeout = didTimeout || (err as Error).name === 'AbortError';
      return {
        ok: false,
        httpStatus: null,
        responseText: null,
        thrownError: err as Error,
        isTimeout,
        isRetryable: true,
        diag,
      };
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Token 预算工具方法
  // ─────────────────────────────────────────────────────────────────────────

  /** 粗估 token 数量：英文约 4 字符/token，中文约 1.5 字符/token，取保守估计 */
export function estimateTokens(text: string): number {
    let count = 0;
    for (const ch of text) {
      count += ch.charCodeAt(0) > 127 ? 2 : 1;
    }
    return Math.ceil(count / 3);
  }

  /**
   * 按三级优先级裁剪上下文包，使其 token 估算值不超过 budget。
   *
   * 级别 full（默认）：只压缩 null/undefined 值
   * 级别 external_only：只保留 is_external_send=true 的字段
   * 级别 core_only：只保留 task_summary / raw_materials / process_metrics / product_results
   */
export function pruneContextForTokenBudget(
    pkg: Record<string, unknown>,
    budget: number
  ): Record<string, unknown> {
    if (budget <= 0) {
      // 预算耗尽，只保留最核心字段
      return extractCoreOnly(pkg);
    }

    const full = compactObject(pkg);
    if (estimateTokens(JSON.stringify(full)) <= budget) return full;

    const externalOnly = extractExternalOnly(pkg);
    if (estimateTokens(JSON.stringify(externalOnly)) <= budget) return externalOnly;

    return extractCoreOnly(pkg);
  }

  /** 移除对象中所有 null/undefined 值（浅层递归） */
export function compactObject(obj: Record<string, unknown>): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (v === null || v === undefined) continue;
      if (Array.isArray(v)) {
        result[k] = v.filter(item => item !== null && item !== undefined);
      } else if (typeof v === 'object') {
        result[k] = compactObject(v as Record<string, unknown>);
      } else {
        result[k] = v;
      }
    }
    return result;
  }

  /** 只保留标记了 is_external_send 的数组成员 */
export function extractExternalOnly(pkg: Record<string, unknown>): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(pkg)) {
      if (Array.isArray(v)) {
        result[k] = (v as Array<Record<string, unknown>>).filter(
          item => item && (item.is_external_send === true || item.is_external_send === 1)
        );
      } else {
        result[k] = v;
      }
    }
    return result;
  }

  /** 只保留最关键的四层数据 */
export function extractCoreOnly(pkg: Record<string, unknown>): Record<string, unknown> {
    const keys = ['task_summary', 'raw_materials', 'process_metrics', 'product_results'];
    const result: Record<string, unknown> = {};
    for (const k of keys) {
      if (pkg[k] !== undefined) result[k] = pkg[k];
    }
    return result;
  }

  /**
   * 返回一个在指定毫秒后 resolve 的 Promise，用于退避等待。
   */
export function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
