/**
 * local-model-health-service.ts — 本地 LLM 服务健康检查
 *
 * Phase 8 Stage 1 · 8.2
 * 支持 Ollama / LM Studio / vLLM / LocalAI 四种本地运行时。
 * 通过 HTTP 探测：连通性 / 模型清单 / 响应延迟。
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
  /** Model listing responded with complete 2xx JSON, not proof of inference or a loaded model. */
  reachable: boolean;
  listing_verified?: boolean;
  failure_kind?: 'http' | 'invalid_listing' | 'transport';
  http_status?: number;
  latency_ms: number | null;
  loaded_models: LocalModelInfo[];
  error?: string;
  checked_at: string;
}

interface CacheEntry {
  result: LocalHealthResult;
  expires_at: number;
}

class ListingHttpError extends Error {
  constructor(readonly status: number) { super('HTTP ' + status); }
}

const CACHE_TTL_MS = 30_000;  // 30s 缓存
const PROBE_TIMEOUT_MS = 5_000;

class LocalModelHealthService {
  private _cache = new Map<string, CacheEntry>();
  private _pending = new Map<string, symbol>();

  /**
   * 检查单个 local provider 的连通性与模型列表。
   * 结果缓存 30s；expired 后重新探测。
   */
  async ping(providerId: string, endpointUrl: string): Promise<LocalHealthResult> {
    const cached = this._cache.get(providerId);
    if (cached && cached.result.endpoint === endpointUrl && Date.now() < cached.expires_at) {
      return cached.result;
    }

    // Switching endpoint or invalidating a provider also invalidates any earlier pending read.
    this._cache.delete(providerId);
    const token = Symbol();
    this._pending.set(providerId, token);
    try {
      const result = await this._probe(providerId, endpointUrl);
      if (this._pending.get(providerId) === token && result.listing_verified) {
        this._cache.set(providerId, { result, expires_at: Date.now() + CACHE_TTL_MS });
      }
      return result;
    } finally {
      if (this._pending.get(providerId) === token) this._pending.delete(providerId);
    }
  }

  /** 清除指定 provider 的缓存（配置变更时调用）。 */
  clearCache(providerId?: string): void {
    if (providerId) { this._pending.delete(providerId); this._cache.delete(providerId); }
    else { this._pending.clear(); this._cache.clear(); }
  }

  private async _probe(providerId: string, endpointUrl: string): Promise<LocalHealthResult> {
    const checkedAt = new Date().toISOString();
    const t0 = Date.now();

    try {
      // 推断运行时类型并选择模型列表端点
      const modelsEndpoint = this._resolveModelsEndpoint(endpointUrl);

      const { body, status } = await this._httpGet(modelsEndpoint, PROBE_TIMEOUT_MS);
      const latency = Date.now() - t0;
      const models = this._parseModels(body);
      if (models === null) {
        return { provider_id: providerId, endpoint: endpointUrl, checked_at: checkedAt, reachable: false,
          listing_verified: false, failure_kind: 'invalid_listing', http_status: status, latency_ms: null, loaded_models: [] };
      }

      return {
        provider_id: providerId,
        endpoint: endpointUrl,
        reachable: true, listing_verified: true, http_status: status,
        latency_ms: latency,
        loaded_models: models,
        checked_at: checkedAt,
      };
    } catch (e) {
      return {
        provider_id: providerId,
        endpoint: endpointUrl,
        reachable: false, listing_verified: false,
        failure_kind: e instanceof ListingHttpError ? 'http' : 'transport',
        http_status: e instanceof ListingHttpError ? e.status : undefined,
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

  private _parseModels(body: string): LocalModelInfo[] | null {
    try {
      const parsed = JSON.parse(body);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.error != null) return null;
      const ollama = Array.isArray(parsed.models);
      if (ollama === Array.isArray(parsed.data)) return null;
      const rows: unknown[] = ollama ? parsed.models : parsed.data;
      const models: LocalModelInfo[] = [];
      for (const item of rows) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
        const row = item as Record<string, unknown>;
        const name = ollama ? row.name : row.id;
        if (typeof name !== 'string' || !name.trim()) return null;
        models.push({
          model_name: name,
          size_gb: ollama && typeof row.size === 'number' && Number.isFinite(row.size) && row.size >= 0
            ? +(row.size / 1e9).toFixed(1) : null,
          modified_at: ollama && typeof row.modified_at === 'string' ? row.modified_at : null,
        });
      }
      return models;
    } catch { return null; }
  }

  private _httpGet(url: string, timeoutMs: number): Promise<{ body: string; status: number }> {
    return new Promise((resolve, reject) => {
      const parsedUrl = new URL(url);
      const transport = parsedUrl.protocol === 'https:' ? https : http;
      const req = transport.get(url, { timeout: timeoutMs }, (res) => {
        const status = res.statusCode;
        res.on('error', reject);
        res.on('aborted', () => reject(new Error('Incomplete response')));
        if (typeof status !== 'number' || !Number.isInteger(status) || status < 200 || status >= 300 || status === 206) {
          reject(typeof status === 'number' && Number.isInteger(status) ? new ListingHttpError(status) : new Error('Invalid HTTP status'));
          res.destroy();
          return;
        }
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          if (!res.complete) { reject(new Error('Incomplete response')); return; }
          resolve({ body: Buffer.concat(chunks).toString('utf8'), status });
        });
      });
      req.on('error', reject);
      req.on('timeout', () => { req.destroy(); reject(new Error(`探测超时（${timeoutMs}ms）`)); });
    });
  }
}

export const localModelHealthService = new LocalModelHealthService();
