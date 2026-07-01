/**
 * local-model-health-service.ts — 本地 LLM 服务健康检查
 *
 * Phase 8 Stage 1 · 8.2
 * 支持 Ollama / LM Studio / vLLM / LocalAI 四种本地运行时。
 * 通过 HTTP 探测：连通性 / 已加载模型列表 / 响应延迟。
 *
 * 设计原则：
 *   - 纯 HTTP 探测，不通过 window.api（主进程直接调用）
 *   - 超时 5s，不阻断主流程
 *   - 结果缓存 30s，减少重复探测
 */
import http from 'http';
import https from 'https';
import { URL } from 'url';

export interface LocalModelInfo {
  model_name: string;
  size_gb: number | null;
  modified_at: string | null;
}

export interface LocalHealthResult {
  provider_id: string;
  endpoint: string;
  reachable: boolean;
  latency_ms: number | null;
  loaded_models: LocalModelInfo[];
  error?: string;
  checked_at: string;
}

interface CacheEntry {
  result: LocalHealthResult;
  expires_at: number;
}

const CACHE_TTL_MS = 30_000;  // 30s 缓存
const PROBE_TIMEOUT_MS = 5_000;

class LocalModelHealthService {
  private _cache = new Map<string, CacheEntry>();

  /**
   * 检查单个 local provider 的连通性与模型列表。
   * 结果缓存 30s；expired 后重新探测。
   */
  async ping(providerId: string, endpointUrl: string): Promise<LocalHealthResult> {
    const cached = this._cache.get(providerId);
    if (cached && Date.now() < cached.expires_at) {
      return cached.result;
    }

    const result = await this._probe(providerId, endpointUrl);
    this._cache.set(providerId, { result, expires_at: Date.now() + CACHE_TTL_MS });
    return result;
  }

  /** 清除指定 provider 的缓存（配置变更时调用）。 */
  clearCache(providerId?: string): void {
    if (providerId) this._cache.delete(providerId);
    else this._cache.clear();
  }

  private async _probe(providerId: string, endpointUrl: string): Promise<LocalHealthResult> {
    const checkedAt = new Date().toISOString();
    const t0 = Date.now();

    try {
      // 推断运行时类型并选择模型列表端点
      const modelsEndpoint = this._resolveModelsEndpoint(endpointUrl);

      const rawBody = await this._httpGet(modelsEndpoint, PROBE_TIMEOUT_MS);
      const latency = Date.now() - t0;
      const models = this._parseModels(rawBody, endpointUrl);

      return {
        provider_id: providerId,
        endpoint: endpointUrl,
        reachable: true,
        latency_ms: latency,
        loaded_models: models,
        checked_at: checkedAt,
      };
    } catch (e) {
      return {
        provider_id: providerId,
        endpoint: endpointUrl,
        reachable: false,
        latency_ms: null,
        loaded_models: [],
        error: (e as Error).message?.slice(0, 200) || '连接失败',
        checked_at: checkedAt,
      };
    }
  }

  /**
   * 根据 chat/completions 端点推断对应的模型列表 API。
   * Ollama:  /v1/chat/completions  → /api/tags
   * vLLM:   /v1/chat/completions  → /v1/models
   * LM Studio: /v1/chat/completions → /v1/models
   * LocalAI: /v1/chat/completions → /v1/models
   */
  private _resolveModelsEndpoint(endpoint: string): string {
    try {
      const u = new URL(endpoint);
      // Ollama 的 completions 是 /v1/chat/completions，tags API 是 /api/tags
      if (u.port === '11434' || u.pathname.includes('/v1/chat')) {
        if (u.port === '11434') {
          return `${u.protocol}//${u.host}/api/tags`;
        }
        return `${u.protocol}//${u.host}/v1/models`;
      }
      return `${u.protocol}//${u.host}/v1/models`;
    } catch {
      return endpoint.replace('/chat/completions', '/models').replace('/v1/chat', '/v1/models');
    }
  }

  private _parseModels(body: string, endpointUrl: string): LocalModelInfo[] {
    try {
      const parsed = JSON.parse(body);
      // Ollama format: { models: [{ name, size, modified_at }] }
      if (parsed.models && Array.isArray(parsed.models)) {
        return parsed.models.map((m: { name?: string; size?: number; modified_at?: string }) => ({
          model_name: m.name || '未知',
          size_gb: m.size ? +(m.size / 1e9).toFixed(1) : null,
          modified_at: m.modified_at || null,
        }));
      }
      // OpenAI /v1/models format: { data: [{ id }] }
      if (parsed.data && Array.isArray(parsed.data)) {
        return parsed.data.map((m: { id?: string }) => ({
          model_name: m.id || '未知',
          size_gb: null,
          modified_at: null,
        }));
      }
      return [];
    } catch {
      return [];
    }
  }

  private _httpGet(url: string, timeoutMs: number): Promise<string> {
    return new Promise((resolve, reject) => {
      const parsedUrl = new URL(url);
      const transport = parsedUrl.protocol === 'https:' ? https : http;
      const req = transport.get(url, { timeout: timeoutMs }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        res.on('error', reject);
      });
      req.on('error', reject);
      req.on('timeout', () => { req.destroy(); reject(new Error(`探测超时（${timeoutMs}ms）`)); });
    });
  }
}

export const localModelHealthService = new LocalModelHealthService();
