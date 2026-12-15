import { assertLocalEndpoint, checkLocalEndpoint, localEndpointRejectedMessage } from './local-endpoint-policy';
import { makeLogger } from '../main/logger';
const log = makeLogger('Svc/service');
import { settingsRepository } from '../repositories/settings-repository';
import crypto from 'crypto';
import os from 'os';
import { executeHttpAttempt, TransportDiagnostic } from './outbound/http-transport';
import { buildProviderHeaders, buildProviderRequestBody, isAnthropicNative } from './outbound/provider-protocol';

export type ModelProviderType = 'local' | 'cloud';

/** Online routing and default activation share one credential usability rule. */
export function isProviderOnlineUsable(provider: Pick<ModelProviderConfig, 'provider_type' | 'api_key'>): boolean {
  return provider.provider_type === 'local'
    || (typeof provider.api_key === 'string' && provider.api_key.trim().length > 4);
}

export interface ModelProviderConfig {
  id: string;
  name: string;
  provider_type: ModelProviderType;
  vendor: string;
  endpoint_url: string;
  api_key: string;
  model_name: string;
  temperature: number;
  max_tokens: number;
  input_token_limit: number;
  top_p: number;
  frequency_penalty: number;
  presence_penalty: number;
  timeout_ms: number;
  system_prompt_prefix: string;
  enabled: boolean;
  is_default: boolean;
  created_at: string;
  updated_at: string;

  // ── Phase 8 Stage 4 · GD-7 热插拔字段（全部可选，缺省=现状）──────────────
  // 微调模型注册时填写；基础模型无需填写（缺省即为基础模型行为）
  /** 模型角色：interactive=交互14B / deep=离线32B / finetuned=微调版 / cloud=云端 */
  model_role?: 'interactive' | 'deep' | 'finetuned' | 'cloud';
  /** 是否为微调模型（true 时编排器在血缘中标注 finetune_info） */
  is_finetuned?: boolean;
  /** 微调基础模型名称（如 'qwen2.5-14b-instruct'） */
  base_model?: string;
  /** 微调方法（lora / sft / dpo） */
  finetune_method?: 'lora' | 'sft' | 'dpo' | null;
  /** 训练语料范围（如 'corpus_uuid#1-#5000'，用于溯源） */
  finetune_corpus_range?: string;
  /** 微调完成日期 ISO8601 */
  finetune_date?: string;
}

export type ModelConnectionDiagnosticResult = {
  success: boolean;
  message: string;
  latency_ms: number;
  diagnostic: TransportDiagnostic;
  configured_timeout_ms: number;
  recommended_timeout_ms: number;
};

/**
 * 是不是"先想后说"的推理型模型。
 *
 * 这类模型把 completion 预算先花在思维链上（应答里的 `delta.reasoning_content`），
 * 预算不够时 `finish_reason='length'` 而正文是空串——症状与"模型答非所问"完全同形。
 * 2026-09-18 实测 `deepseek-v4-pro` 就是推理型（同一道工艺题光思维链就 5746 token），
 * 但旧正则只认 reason/r1/o1/o3，把它漏了：超时按 vendor 兜住了，输出预算没人兜。
 * ⚠ 名单必然滞后于厂商发版，所以它只用来定**默认值**；真正的判据是运行时
 * 观测到的 `reasoning_content`（见 `http-transport.ts` 的 CompletionShape）。
 */
export function isReasoningModel(provider: Pick<ModelProviderConfig, 'model_name'>): boolean {
  const model = String(provider.model_name || '').toLowerCase();
  return /reason|\br1\b|(^|[-_])o[13](?:[-_]|$)|deepseek-v4/.test(model);
}

export function recommendedProviderTimeoutMs(provider: Pick<ModelProviderConfig, 'provider_type' | 'vendor' | 'model_name'>): number {
  const vendor = String(provider.vendor || '').toLowerCase();
  if (isReasoningModel(provider)) return 300000;
  if (provider.provider_type === 'local') return 120000;
  if (vendor === 'anthropic' || vendor === 'deepseek') return 180000;
  return 90000;
}

export function normalizeProviderEndpoint(provider: Pick<ModelProviderConfig, 'provider_type' | 'endpoint_url'>): string {
  const raw = String(provider.endpoint_url || '').trim();
  if (provider.provider_type !== 'local' || /chat\/completions(?:[/?#]|$)/.test(raw)) return raw;
  const base = raw.replace(/\/+$/, '');
  return /\/v\d+$/.test(base) ? `${base}/chat/completions` : `${base}/v1/chat/completions`;
}

export const PRESET_PROVIDERS: Omit<ModelProviderConfig, 'id' | 'api_key' | 'created_at' | 'updated_at'>[] = [
  {
    name: 'Ollama (本地 / Local)',
    provider_type: 'local',
    vendor: 'ollama',
    endpoint_url: 'http://localhost:11434/v1/chat/completions',
    model_name: 'qwen2.5:7b',
    temperature: 0.7,
    max_tokens: 4096,
    input_token_limit: 32768,
    top_p: 0.9,
    frequency_penalty: 0,
    presence_penalty: 0,
    timeout_ms: 60000,
    system_prompt_prefix: '',
    enabled: false,
    is_default: false,
  },
  {
    name: 'LM Studio (本地 / Local)',
    provider_type: 'local',
    vendor: 'lmstudio',
    endpoint_url: 'http://localhost:1234/v1/chat/completions',
    model_name: 'local-model',
    temperature: 0.7,
    max_tokens: 4096,
    input_token_limit: 32768,
    top_p: 0.9,
    frequency_penalty: 0,
    presence_penalty: 0,
    timeout_ms: 60000,
    system_prompt_prefix: '',
    enabled: false,
    is_default: false,
  },
  {
    name: 'LocalAI (本地 / Local)',
    provider_type: 'local',
    vendor: 'localai',
    endpoint_url: 'http://localhost:8080/v1/chat/completions',
    model_name: 'ggml-model',
    temperature: 0.7,
    max_tokens: 4096,
    input_token_limit: 32768,
    top_p: 0.9,
    frequency_penalty: 0,
    presence_penalty: 0,
    timeout_ms: 60000,
    system_prompt_prefix: '',
    enabled: false,
    is_default: false,
  },
  {
    name: 'vLLM (自托管)',
    provider_type: 'local',
    vendor: 'vllm',
    endpoint_url: 'http://localhost:8000/v1/chat/completions',
    model_name: 'default',
    temperature: 0.7,
    max_tokens: 4096,
    input_token_limit: 32768,
    top_p: 0.9,
    frequency_penalty: 0,
    presence_penalty: 0,
    timeout_ms: 120000,
    system_prompt_prefix: '',
    enabled: false,
    is_default: false,
  },
  {
    name: 'OpenAI GPT-4o',
    provider_type: 'cloud',
    vendor: 'openai',
    endpoint_url: 'https://api.openai.com/v1/chat/completions',
    model_name: 'gpt-4o',
    temperature: 0.7,
    max_tokens: 8192,
    input_token_limit: 128000,
    top_p: 0.9,
    frequency_penalty: 0,
    presence_penalty: 0,
    timeout_ms: 30000,
    system_prompt_prefix: '',
    enabled: false,
    is_default: false,
  },
  {
    name: 'OpenAI GPT-4o-mini',
    provider_type: 'cloud',
    vendor: 'openai',
    endpoint_url: 'https://api.openai.com/v1/chat/completions',
    model_name: 'gpt-4o-mini',
    temperature: 0.7,
    max_tokens: 4096,
    input_token_limit: 128000,
    top_p: 0.9,
    frequency_penalty: 0,
    presence_penalty: 0,
    timeout_ms: 30000,
    system_prompt_prefix: '',
    enabled: false,
    is_default: false,
  },
  {
    name: 'Anthropic Claude 3.5 Sonnet',
    provider_type: 'cloud',
    vendor: 'anthropic',
    endpoint_url: 'https://api.anthropic.com/v1/messages',
    model_name: 'claude-3-5-sonnet-20241022',
    temperature: 0.7,
    max_tokens: 8192,
    input_token_limit: 200000,
    top_p: 0.9,
    frequency_penalty: 0,
    presence_penalty: 0,
    timeout_ms: 30000,
    system_prompt_prefix: '',
    enabled: false,
    is_default: false,
  },
  {
    name: 'Anthropic Claude 3 Opus',
    provider_type: 'cloud',
    vendor: 'anthropic',
    endpoint_url: 'https://api.anthropic.com/v1/messages',
    model_name: 'claude-3-opus-20240229',
    temperature: 0.7,
    max_tokens: 4096,
    input_token_limit: 200000,
    top_p: 0.9,
    frequency_penalty: 0,
    presence_penalty: 0,
    timeout_ms: 180000, // Opus 是 Claude 系列中最慢的，需要长超时
    system_prompt_prefix: '',
    enabled: false,
    is_default: false,
  },
  {
    name: 'DeepSeek-V4-Pro',
    provider_type: 'cloud',
    vendor: 'deepseek',
    // 官方原生端点（新版模型 v4-pro/v4-flash 仅在此路径可用）
    endpoint_url: 'https://api.deepseek.com/chat/completions',
    model_name: 'deepseek-v4-pro',
    temperature: 0.7,
    // 推理型：思维链先吃预算，4096 会让正文一个字都轮不上（2026-09-18 首客实测）。
    max_tokens: 16384,
    input_token_limit: 65536,
    top_p: 0.9,
    frequency_penalty: 0,
    presence_penalty: 0,
    timeout_ms: 180000, // V4-Pro 推理较慢，stream:false 需等全部 token 生成完才返回
    system_prompt_prefix: '',
    enabled: false,
    is_default: false,
  },
  {
    name: 'DeepSeek-V4-Flash',
    provider_type: 'cloud',
    vendor: 'deepseek',
    endpoint_url: 'https://api.deepseek.com/chat/completions',
    model_name: 'deepseek-v4-flash', // 轻量快速版，适合高并发低延迟场景
    temperature: 0.7,
    // 推理型：思维链先吃预算，4096 会让正文一个字都轮不上（2026-09-18 首客实测）。
    max_tokens: 16384,
    input_token_limit: 65536,
    top_p: 0.9,
    frequency_penalty: 0,
    presence_penalty: 0,
    timeout_ms: 90000,
    system_prompt_prefix: '',
    enabled: false,
    is_default: false,
  },
  {
    name: 'DeepSeek-R1 (推理模式)',
    provider_type: 'cloud',
    vendor: 'deepseek',
    endpoint_url: 'https://api.deepseek.com/chat/completions',
    model_name: 'deepseek-reasoner', // 思维链推理模型
    temperature: 0.7,
    // 推理型：思维链先吃预算，4096 会让正文一个字都轮不上（2026-09-18 首客实测）。
    max_tokens: 16384,
    input_token_limit: 65536,
    top_p: 0.9,
    frequency_penalty: 0,
    presence_penalty: 0,
    timeout_ms: 300000, // R1 是 CoT 思维链模型，输出前会先产生大量推理 token，5 分钟保险
    system_prompt_prefix: '',
    enabled: false,
    is_default: false,
  },
  {
    name: 'Moonshot Kimi',
    provider_type: 'cloud',
    vendor: 'moonshot',
    endpoint_url: 'https://api.moonshot.cn/v1/chat/completions',
    model_name: 'moonshot-v1-8k',
    temperature: 0.7,
    max_tokens: 4096,
    input_token_limit: 8000,
    top_p: 0.9,
    frequency_penalty: 0,
    presence_penalty: 0,
    timeout_ms: 30000,
    system_prompt_prefix: '',
    enabled: false,
    is_default: false,
  },
  {
    name: '智谱 GLM-4',
    provider_type: 'cloud',
    vendor: 'zhipu',
    endpoint_url: 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
    model_name: 'glm-4',
    temperature: 0.7,
    max_tokens: 4096,
    input_token_limit: 128000,
    top_p: 0.9,
    frequency_penalty: 0,
    presence_penalty: 0,
    timeout_ms: 30000,
    system_prompt_prefix: '',
    enabled: false,
    is_default: false,
  },
  {
    name: '通义千问 Qwen-Max',
    provider_type: 'cloud',
    vendor: 'qwen',
    endpoint_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    model_name: 'qwen-max',
    temperature: 0.7,
    max_tokens: 4096,
    input_token_limit: 32768,
    top_p: 0.9,
    frequency_penalty: 0,
    presence_penalty: 0,
    timeout_ms: 30000,
    system_prompt_prefix: '',
    enabled: false,
    is_default: false,
  },
  {
    name: '百度文心 ERNIE-4.0',
    provider_type: 'cloud',
    vendor: 'baidu',
    endpoint_url: 'https://aip.baidubce.com/rpc/2.0/ai_custom/v1/wenxinworkshop/chat/completions_pro',
    model_name: 'ernie-4.0-8k',
    temperature: 0.7,
    max_tokens: 4096,
    input_token_limit: 8192,
    top_p: 0.9,
    frequency_penalty: 0,
    presence_penalty: 0,
    timeout_ms: 30000,
    system_prompt_prefix: '',
    enabled: false,
    is_default: false,
  },
];

const STORAGE_KEY = 'model_providers_config';

export class ModelConfigService {
  private providers: ModelProviderConfig[] = [];
  private initialized = false;

  private loadFromStorage(): void {
    try {
      const stored = settingsRepository.get(STORAGE_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed) && parsed.length > 0) {
          // 加载时解密API Key
          this.providers = parsed.map((p: ModelProviderConfig) => ({
            ...p,
            api_key: this.decryptApiKey(p.api_key),
          }));

          // 迁移：更新已保存的 DeepSeek 旧版配置
          let needsSave = false;
          this.providers = this.providers.map(p => {
            if (p.vendor !== 'deepseek') return p;
            let updated = { ...p };
            // 名称迁移：DeepSeek-V3 → DeepSeek-V4-Pro
            if (updated.name === 'DeepSeek-V3') {
              updated = { ...updated, name: 'DeepSeek-V4-Pro' };
              needsSave = true;
            }
            // model_name 迁移：DeepSeek-V4-Pro 使用的 deepseek-chat 迁移至正式名 deepseek-v4-pro
            // 仅限 V4-Pro，不影响 R1（deepseek-reasoner）等其他 DeepSeek 供应商
            if (updated.name === 'DeepSeek-V4-Pro' && updated.model_name === 'deepseek-chat') {
              updated = { ...updated, model_name: 'deepseek-v4-pro' };
              needsSave = true;
            }
            // endpoint_url 迁移：/v1/chat/completions → /chat/completions
            // 新版模型（v4-pro/v4-flash）只在官方原生端点注册，/v1 兼容层返回 404
            if (updated.endpoint_url === 'https://api.deepseek.com/v1/chat/completions') {
              updated = { ...updated, endpoint_url: 'https://api.deepseek.com/chat/completions' };
              needsSave = true;
            }
            // max_tokens 迁移：旧预置 4096 对推理型模型不够用——思维链先吃预算，
            // 耗尽时 finish_reason='length'、正文空串，产品从前把它误报成"解析不出建议"。
            // 只抬旧预置值本身，动过这个数的配置一律不碰（那是使用者自己的选择）。
            if (isReasoningModel(updated) && updated.max_tokens === 4096) {
              updated = { ...updated, max_tokens: 16384 };
              needsSave = true;
            }
            return updated;
          });

          // 名称双语化迁移（幂等）：本地预设 provider 名称末尾的「(本地)」补成「(本地 / Local)」，
          // 使英文界面也能看懂（此处刻意不走 i18n，直接双语硬编码，因为是极少改动的预设名）。
          this.providers = this.providers.map(p => {
            if (p.provider_type === 'local' && typeof p.name === 'string' && /\(本地\)$/.test(p.name)) {
              needsSave = true;
              return { ...p, name: p.name.replace(/\(本地\)$/, '(本地 / Local)') };
            }
            return p;
          });

          // X2：预设 id 归一 + 重复行清理（幂等）。放在其余迁移之后，
          // 因为它按 vendor+model_name 认领，需要上面的 model_name 迁移先跑完。
          if (this.normalizePresetIds()) needsSave = true;

          if (needsSave) {
            this.saveToStorage();
          }

          return;
        }
      }
    } catch {
      // 首次使用，初始化预设
    }
    this.initPresets();
  }

  /**
   * X2：预设 provider 的**稳定标识**。
   *
   * 原实现是 `provider_${vendor}_${下标}`——下标是数组里的位置，预设数组一改顺序或长度，
   * 同一个预设就换了 id，与库里已存的旧行对不上，于是两套预设并存（实机已出现 20 个
   * provider，含 `provider_ollama_0`/`_1`、`provider_deepseek_9`/`_0`）。
   * 现按 vendor + 模型名归一化生成，**与下标无关**：预设怎么排、加几个删几个，
   * 同一个预设的 id 恒定。
   */
  private static presetId(p: { vendor: string; model_name: string }): string {
    const normalize = (value: string): string => String(value || '')
      .trim().toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
    return `provider_${normalize(p.vendor)}_${normalize(p.model_name)}`;
  }

  private initPresets(): void {
    const now = new Date().toISOString();
    this.providers = PRESET_PROVIDERS.map(p => ({
      ...p,
      id: ModelConfigService.presetId(p),
      api_key: '',
      created_at: now,
      updated_at: now,
    }));
    this.saveToStorage();
  }

  /**
   * X2：把已落库的旧式下标 id 归一到稳定 id，并清理由此产生的重复行。
   *
   * 幂等；只处理"能在 PRESET_PROVIDERS 里按 vendor+model_name 认领回来"的行——认不回来的
   * 是用户自建 provider，一律原样保留（用户自建的 id 不归本规则管，动它就是丢用户配置）。
   * 同一稳定 id 出现多行时保留**信息最全**的那行（有 api_key > 已启用 > 更早创建），
   * 而不是简单保留第一行：第一行可能恰好是那个从没配过 key 的空壳。
   */
  private normalizePresetIds(): boolean {
    const presetKey = new Map<string, string>();
    for (const p of PRESET_PROVIDERS) {
      presetKey.set(`${p.vendor}|${p.model_name}`, ModelConfigService.presetId(p));
    }
    let changed = false;
    const remapped = this.providers.map(p => {
      const stable = presetKey.get(`${p.vendor}|${p.model_name}`);
      if (!stable || stable === p.id) return p;
      changed = true;
      return { ...p, id: stable };
    });

    const byId = new Map<string, ModelProviderConfig>();
    const score = (p: ModelProviderConfig): number =>
      (p.api_key ? 4 : 0) + (p.enabled ? 2 : 0) + (p.is_default ? 1 : 0);
    for (const p of remapped) {
      const existing = byId.get(p.id);
      if (!existing) { byId.set(p.id, p); continue; }
      changed = true;
      const keep = score(p) > score(existing) ? p : existing;
      const drop = keep === p ? existing : p;
      // 合并而不是丢弃：被淘汰那行若独有 api_key / 启用状态，仍应保留下来。
      byId.set(p.id, {
        ...keep,
        api_key: keep.api_key || drop.api_key,
        enabled: keep.enabled || drop.enabled,
        is_default: keep.is_default || drop.is_default,
        created_at: (keep.created_at < drop.created_at ? keep.created_at : drop.created_at),
      });
    }
    if (changed) this.providers = Array.from(byId.values());
    return changed;
  }

  private saveToStorage(): void {
    // 严重问题1.3：保存前加密 API Key
    const toSave = this.providers.map(p => ({
      ...p,
      api_key: this.encryptApiKey(p.api_key),
    }));
    settingsRepository.set(STORAGE_KEY, JSON.stringify(toSave));
  }

  /** 严重问题1.3：API Key加密 */
  /**
   * P2 加固：API key 不再以裸明文落库。
   * 首选 OS keystore（safeStorage/DPAPI，前缀 `enc:`）；当其不可用时**回退到机器绑定的
   * AES-256-GCM 混淆**（前缀 `aes:`），而非旧的裸明文。说明：回退密钥派生自本机标识，
   * 在同机有代码访问者面前并非强加密（与 DPAPI 的 OS 级保护不同），但能消除"DB 里
   * grep 即得 API key"的明文落盘问题，是无 UX 代价的纯增益。解密向后兼容历史无前缀明文。
   */
  private fallbackKey(): Buffer {
    return crypto.createHash('sha256')
      .update('gongzhice-apikey-fallback-v1|' + os.hostname() + '|' + (os.userInfo().username || ''))
      .digest();
  }

  private encryptApiKey(plain: string): string {
    if (!plain) return '';
    try {
      const { safeStorage } = require('electron');
      if (safeStorage && safeStorage.isEncryptionAvailable && safeStorage.isEncryptionAvailable()) {
        return 'enc:' + safeStorage.encryptString(plain).toString('base64');
      }
    } catch (e) {
      log.warn(`[ModelConfigService] safeStorage 不可用，回退机器绑定 AES 混淆: ${(e as Error).message}`);
    }
    // 回退：机器绑定 AES-256-GCM（绝不裸明文落库）
    try {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', this.fallbackKey(), iv);
      const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return 'aes:' + Buffer.concat([iv, tag, enc]).toString('base64');
    } catch (e) {
      log.error(`[ModelConfigService] AES 回退加密失败，拒绝以明文落库: ${(e as Error).message}`);
      return ''; // 宁可不保存（用户需重输），也不裸明文落库
    }
  }

  private decryptApiKey(stored: string): string {
    if (!stored) return '';
    if (stored.startsWith('enc:')) {
      try {
        const { safeStorage } = require('electron');
        return safeStorage.decryptString(Buffer.from(stored.substring(4), 'base64'));
      } catch (e) {
        log.error(`[ModelConfigService] safeStorage 解密失败: ${(e as Error).message}`);
        return '';
      }
    }
    if (stored.startsWith('aes:')) {
      try {
        const buf = Buffer.from(stored.substring(4), 'base64');
        const iv = buf.subarray(0, 12);
        const tag = buf.subarray(12, 28);
        const enc = buf.subarray(28);
        const decipher = crypto.createDecipheriv('aes-256-gcm', this.fallbackKey(), iv);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
      } catch (e) {
        log.error(`[ModelConfigService] AES 回退解密失败: ${(e as Error).message}`);
        return '';
      }
    }
    return stored; // 向后兼容：历史无前缀明文
  }

  private ensureInitialized(): void {
    if (!this.initialized) {
      this.loadFromStorage();
      this.initialized = true;
    }
  }

  listProviders(): ModelProviderConfig[] {
    this.ensureInitialized();
    return [...this.providers];
  }

  /** 仅使用配置页已经载入的单一条目；冷启动会初始化或迁移预设，预览绝不触发。 */
  peekFinetunePreview(id: string) {
    if (!this.initialized || typeof id !== 'string' || !id || id.trim() !== id) return null;
    const matches = this.providers.filter(p => p.id === id);
    const p = matches[0];
    if (matches.length !== 1 || p.provider_type !== 'local' || p.is_finetuned !== true
        || typeof p.enabled !== 'boolean' || typeof p.model_name !== 'string' || !p.model_name.trim()
        || typeof p.endpoint_url !== 'string' || !p.endpoint_url.trim()) return null;
    return {
      provider_id: id,
      provider_name: (typeof p.name === 'string' && p.name.trim()) ? p.name.trim() : id,
      is_finetuned: true,
      provider_enabled: p.enabled,
      finetune_info: {
        base_model: typeof p.base_model === 'string' ? p.base_model : null,
        finetune_method: typeof p.finetune_method === 'string' ? p.finetune_method : null,
      },
    };
  }

  getProvider(id: string): ModelProviderConfig | null {
    this.ensureInitialized();
    return this.providers.find(p => p.id === id) || null;
  }

  getDefaultProvider(): ModelProviderConfig | null {
    this.ensureInitialized();
    return this.providers.find(p => p.enabled && p.is_default) ||
           this.providers.find(p => p.enabled) ||
           null;
  }

  saveProvider(config: Partial<ModelProviderConfig> & { id?: string }): ModelProviderConfig {
    this.ensureInitialized();
    const now = new Date().toISOString();

    if (config.id) {
      const idx = this.providers.findIndex(p => p.id === config.id);
      if (idx >= 0) {
        this.assertLocalEndpointOnSave({ ...this.providers[idx], ...config }, config);
        if (config.is_default) {
          this.providers.forEach(p => { if (p.id !== config.id) p.is_default = false; });
        }
        this.providers[idx] = { ...this.providers[idx], ...config, updated_at: now };
        this.saveToStorage();
        return { ...this.providers[idx] };
      }
    }

    this.assertLocalEndpointOnSave({ provider_type: config.provider_type || 'cloud', endpoint_url: config.endpoint_url || '', enabled: config.enabled ?? false }, config);
    const id = config.id || `provider_custom_${Date.now()}`;
    const newProvider: ModelProviderConfig = {
      id,
      name: config.name || '自定义模型',
      provider_type: config.provider_type || 'cloud',
      vendor: config.vendor || 'custom',
      endpoint_url: config.endpoint_url || '',
      api_key: config.api_key || '',
      model_name: config.model_name || '',
      temperature: config.temperature ?? 0.7,
      max_tokens: config.max_tokens ?? 4096,
      input_token_limit: config.input_token_limit ?? 32768,
      top_p: config.top_p ?? 0.9,
      frequency_penalty: config.frequency_penalty ?? 0,
      presence_penalty: config.presence_penalty ?? 0,
      timeout_ms: config.timeout_ms ?? 30000,
      system_prompt_prefix: config.system_prompt_prefix || '',
      enabled: config.enabled ?? false,
      is_default: config.is_default ?? false,
      created_at: now,
      updated_at: now,
      // GD-7 微调热插拔可选字段（全部 undefined 时不出现在 JSON 中）
      ...(config.model_role !== undefined       && { model_role:            config.model_role }),
      ...(config.is_finetuned !== undefined     && { is_finetuned:          config.is_finetuned }),
      ...(config.base_model !== undefined       && { base_model:            config.base_model }),
      ...(config.finetune_method !== undefined  && { finetune_method:       config.finetune_method }),
      ...(config.finetune_corpus_range !== undefined && { finetune_corpus_range: config.finetune_corpus_range }),
      ...(config.finetune_date !== undefined    && { finetune_date:         config.finetune_date }),
    };

    if (newProvider.is_default) {
      this.providers.forEach(p => { p.is_default = false; });
    }

    this.providers.push(newProvider);
    this.saveToStorage();
    return { ...newProvider };
  }

  /**
   * RV-1（2026-09-30 负责人裁定）：本地 provider 的端点必须在本机或内网。
   * 提交了端点、或要启用它时校验；只是停用则放行（坏配置必须能被关掉）。调用前各处还会再校验一次。
   */
  private assertLocalEndpointOnSave(
    merged: Pick<ModelProviderConfig, 'provider_type' | 'endpoint_url' | 'enabled'>,
    submitted: Partial<ModelProviderConfig>,
  ): void {
    if (merged.provider_type !== 'local') return;
    const touchesEndpoint = submitted.endpoint_url !== undefined || submitted.provider_type !== undefined;
    if (!merged.enabled && (!touchesEndpoint || !String(merged.endpoint_url || '').trim())) return;
    assertLocalEndpoint(merged.endpoint_url);
  }

  deleteProvider(id: string): boolean {
    this.ensureInitialized();
    const idx = this.providers.findIndex(p => p.id === id);
    if (idx < 0) return false;
    if (this.providers[idx].vendor !== 'custom') return false;
    this.providers.splice(idx, 1);
    this.saveToStorage();
    return true;
  }

  setDefaultProvider(id: string): boolean {
    this.ensureInitialized();
    const provider = this.providers.find(p => p.id === id);
    if (!provider) return false;
    // V6.8 Z1：此前只翻 is_default、不看也不改 enabled，IPC 仍照记 MODEL_PROVIDER_ACTIVATED。
    // 装机实测：填好 Key 点「设为默认」后库里是 enabled=false/is_default=true，选模型弹窗报
    // 「暂无已启用的大模型」。「设为默认」即激活：可用（本地或已配 Key 的云端）就一并启用，
    // 不可用则拒绝——不留下「默认却未启用」的状态。
    const usable = isProviderOnlineUsable(provider);
    if (!usable) return false;
    provider.enabled = true;
    this.providers.forEach(p => { p.is_default = (p.id === id); });
    this.saveToStorage();
    return true;
  }

  async testConnection(id: string): Promise<{ success: boolean; message: string; latency_ms?: number }> {
    this.ensureInitialized();
    const provider = this.providers.find(p => p.id === id);
    if (!provider) {
      return { success: false, message: '供应商不存在' };
    }
    if (!provider.endpoint_url) {
      return { success: false, message: '未配置端点URL' };
    }
    if (provider.provider_type === 'local') {
      const verdict = checkLocalEndpoint(provider.endpoint_url);
      if (!verdict.ok) return { success: false, message: localEndpointRejectedMessage(verdict) };
    }

    const startTime = Date.now();
    // #26⑤：测试超时此前硬编码 10s，无视 provider.timeout_ms（本地模型预设 60–120s）。
    // 本地模型首次「ping」常因冷启动/加载权重 >10s → 误报「连接超时」。改为尊重配置超时，
    // 下限 10s 保证云端快速失败、上限 60s 避免测试卡死（实际推理仍用各自 timeout_ms）。
    const testTimeoutMs = Math.max(10000, Math.min(provider.timeout_ms || 30000, 60000));
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), testTimeoutMs);

      const headers = buildProviderHeaders(provider);
      const body = buildProviderRequestBody(provider, {
        model: provider.model_name,
        messages: [{ role: 'user', content: 'ping' }],
        maxTokens: 10,
        temperature: isAnthropicNative(provider) ? undefined : provider.temperature,
      });

      // #27①：本地模型（Ollama 等）的 endpoint 常配成基址或 /v1（与「服务检测」探活同源），
      // 直接 POST chat 报文会命中非 chat 路径 → HTTP 405。这里把本地 endpoint 规整到 OpenAI
      // 兼容的 chat/completions 路径再发；已含该路径则原样用。云端不受影响。
      const testUrl = normalizeProviderEndpoint(provider);
      const response = await fetch(testUrl, {
        method: 'POST',
        headers,
        body,
        signal: controller.signal,
      });

      clearTimeout(timeoutId);
      const latency = Date.now() - startTime;

      if (response.ok) {
        return { success: true, message: `轻量连接成功 (${response.status})，不代表正式分析负载可用`, latency_ms: latency };
      }

      const errText = await response.text().catch(() => '');
      const errPreview = errText.length > 200 ? errText.slice(0, 200) + '...' : errText;
      return { success: false, message: `HTTP ${response.status}: ${errPreview}`, latency_ms: latency };
    } catch (err) {
      const latency = Date.now() - startTime;
      if ((err as Error).name === 'AbortError') {
        return { success: false, message: `连接超时 (${Math.round(testTimeoutMs / 1000)}s)`, latency_ms: latency };
      }
      return { success: false, message: `连接失败: ${(err as Error).message}`, latency_ms: latency };
    }
  }

  /**
   * 不携带任何任务/业务数据的正式负载诊断。使用流式协议、较长合成提示和 256 token
   * 输出，以暴露轻量 ping 无法发现的首包、chunk 间隙及整体超时问题。
   */
  async diagnoseConnection(id: string): Promise<ModelConnectionDiagnosticResult> {
    this.ensureInitialized();
    const provider = this.providers.find(p => p.id === id);
    if (!provider) throw new Error('供应商不存在');
    if (!provider.endpoint_url) throw new Error('未配置端点 URL');
    if (provider.provider_type === 'local') assertLocalEndpoint(provider.endpoint_url);   // RV-1

    const headers = buildProviderHeaders(provider);
    const syntheticPrompt = [
      'This is a synthetic capacity diagnostic. It contains no user or business data.',
      'Return a JSON object with keys status, checks, and summary.',
      'For checks, provide exactly 12 short generic connectivity observations.',
      'Do not use tools and do not mention any confidential information.',
      'Padding for realistic request framing: ' + 'diagnostic '.repeat(160),
    ].join('\n');
    const body = buildProviderRequestBody(provider, {
      model: provider.model_name,
      messages: [{ role: 'user', content: syntheticPrompt }],
      maxTokens: 256,
      temperature: isAnthropicNative(provider) ? undefined : 0.1,
      stream: true,
    });
    const configuredTimeout = Math.max(10000, provider.timeout_ms || 30000);
    const result = await executeHttpAttempt(normalizeProviderEndpoint(provider), headers, body, configuredTimeout);
    const recommended = recommendedProviderTimeoutMs(provider);
    const timeoutLabel: Record<string, string> = {
      first_byte: '首响应超时', chunk_gap: '流式分块间隙超时', overall: '整体请求超时',
    };
    const message = result.ok
      ? `真实负载诊断通过；首响应 ${result.diag.ttfbMs ?? '-'}ms，${result.diag.chunkCount} 个分块，总耗时 ${result.diag.durationMs}ms`
      : result.isTimeout
        ? `${timeoutLabel[result.diag.timeoutStage || ''] || '请求超时'}；建议超时不少于 ${Math.round(recommended / 1000)} 秒`
        : `真实负载诊断失败${result.httpStatus ? `（HTTP ${result.httpStatus}）` : ''}：${result.thrownError?.message || '模型未返回有效响应'}`;
    return {
      success: result.ok,
      message,
      latency_ms: result.diag.durationMs,
      diagnostic: result.diag,
      configured_timeout_ms: configuredTimeout,
      recommended_timeout_ms: recommended,
    };
  }

  /**
   * 将任意 Provider 映射为 callExternalModel 使用的 ModelCallConfig 形状。
   * GD-3：编排器路由决策后，用此方法为本次调用绑定指定 provider（不改全局默认）。
   */
  buildProviderCallConfig(provider: ModelProviderConfig): {
    endpoint_url: string;
    api_key?: string;
    timeout_ms: number;
    model_type?: string;
    temperature?: number;
    max_tokens?: number;
    input_token_limit?: number;
    system_prompt_prefix?: string;
  } {
    return {
      endpoint_url: normalizeProviderEndpoint(provider),
      api_key: provider.api_key || undefined,
      // 正式分析负载远大于 10-token ping；已知供应商/推理模型采用安全下限，
      // 用户配置更长时尊重用户值，避免短默认值导致稳定误超时。
      timeout_ms: Math.max(provider.timeout_ms || 30000, recommendedProviderTimeoutMs(provider)),
      model_type: `${provider.vendor}:${provider.model_name}`,
      temperature: provider.temperature,
      max_tokens: provider.max_tokens,
      input_token_limit: provider.input_token_limit || 32768,
      system_prompt_prefix: provider.system_prompt_prefix || undefined,
    };
  }

  getActiveProviderConfig(): ReturnType<ModelConfigService['buildProviderCallConfig']> | null {
    this.ensureInitialized();
    const provider = this.getDefaultProvider();
    if (!provider) return null;
    return this.buildProviderCallConfig(provider);
  }

  /** GD-3：按 id 取指定 provider 的调用配置（供编排器绑定本次调用）。 */
  getProviderCallConfig(id: string): ReturnType<ModelConfigService['buildProviderCallConfig']> | null {
    this.ensureInitialized();
    const provider = this.getProvider(id);
    if (!provider) return null;
    return this.buildProviderCallConfig(provider);
  }

  /**
   * GD-3：按类型查找一个启用的 provider（默认 provider 优先）。
   * 当 ai_routing_config 未显式指定本地/云端 provider id 时用作回退，
   * 使「只要有启用的本地模型，选 local_only 即可用」无需额外配置。
   */
  findEnabledProviderByType(type: ModelProviderType): ModelProviderConfig | null {
    this.ensureInitialized();
    return this.providers.find(p => p.enabled && p.is_default && p.provider_type === type) ||
           this.providers.find(p => p.enabled && p.provider_type === type) ||
           null;
  }

  resetToPresets(): void {
    this.initialized = false;
    settingsRepository.set(STORAGE_KEY, '');
    this.initPresets();
    this.initialized = true;
  }
}

export const modelConfigService = new ModelConfigService();
