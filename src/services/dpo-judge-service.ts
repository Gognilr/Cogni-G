/**
 * dpo-judge-service.ts — DPO 偏好对采集（本地模型当裁判）
 *
 * Phase 8 Stage 4 · 8.12
 *
 * 职责：
 *   多模型产出两个候选建议后，交给**本地** LLM 进行偏好评估，
 *   将偏好结果（chosen/rejected + 理由）存入 T4 distillation_corpus，
 *   为未来 DPO 微调积累高质量偏好对。
 *
 * 触发时机（均为可选，不阻断主流程）：
 *   1. 多模型仲裁后：排名第一 vs 排名第二
 *   2. 本地 vs 云端：两条建议同时存在时
 *   3. 用户手动触发：在决策中心选择两条建议发起比较
 *
 * 安全保证（V6.8 S0-3，负责人 2026-09-29 裁定）：
 *   - 裁判**只允许本地模型**（provider_type='local'）。候选文本是决策页拼出的、已还原的真实建议
 *     （真实参数名与建议摘要），并未经过 C1 身份投影 / C2 完整预览 / C3 覆盖检查，因此绝不发往云端；
 *     云端 provider 一律拒绝，零 HTTP。恢复云端评判须另立任务先接入外发闸。
 *   - 不主动触发模型调用，由调用方决定是否发起
 */
import { checkLocalEndpoint, localEndpointRejectedMessage } from './local-endpoint-policy';
import crypto from 'crypto';
import http from 'http';
import https from 'https';
import { URL } from 'url';
import { distillationCorpusRepository } from '../repositories/distillation-corpus-repository';
import { modelConfigService, normalizeProviderEndpoint, type ModelProviderConfig } from './model-config-service';
import { buildProviderHeaders, buildProviderRequestBody, normalizeProviderResponseText } from './outbound/provider-protocol';

/** 云端 provider / 无本地模型时的人话原因（前台原样展示，不含内部码）。 */
export const DPO_LOCAL_JUDGE_REQUIRED_MESSAGE =
  '方案优选对比需要本地大模型：候选建议含真实参数名与数值，不会交给云端模型评判。请先在「系统设置 → 大模型」启用本地模型。';

export interface DPOJudgeInput {
  task_id: number;
  task_type: string;
  /** 问题描述（原始 prompt） */
  desensitized_prompt: string;
  /** 候选方案 A（建议文本；只交给本地裁判） */
  candidate_a: string;
  /** 候选方案 B（建议文本；只交给本地裁判） */
  candidate_b: string;
  /** 方案 A 来源（如 'local_qwen14b'） */
  source_a?: string;
  /** 方案 B 来源（如 'deepseek-v3'） */
  source_b?: string;
}

export interface DPOJudgeResult {
  ok: boolean;
  corpus_uuid?: string;
  preferred: 'a' | 'b' | null;
  preference_reason?: string;
  error?: string;
}

const JUDGE_PROMPT_TEMPLATE = `你是化工工艺优化领域的资深专家评审。请评估以下两个工艺调整建议，选出更优方案。

【问题背景】
{PROMPT}

【方案 A】
{CANDIDATE_A}

【方案 B】
{CANDIDATE_B}

请严格按以下 JSON 格式输出你的评审结论：
{
  "preferred": "a" 或 "b",
  "reason": "选择理由（50-100字，聚焦于安全性、可行性、经济性的综合评估）",
  "confidence": 0.0-1.0
}

只输出 JSON，不要有额外说明。`;

class DPOJudgeService {
  /**
   * 调用**本地** LLM 对两个候选建议进行偏好评估，结果存入 T4。
   * @param input     DPO 评审输入
   * @param operatorName 操作人
   */
  async judgeAndStore(input: DPOJudgeInput, operatorName = '系统'): Promise<DPOJudgeResult> {
    try {
      // 调用本地 LLM 进行评审（云端一律拒绝，见 _callLocalJudge）
      const judgeResult = await this._callLocalJudge(input);
      if (!judgeResult.ok) {
        return { ok: false, preferred: null, error: judgeResult.error };
      }

      // 存入 T4 distillation_corpus
      const entry = distillationCorpusRepository.create({
        task_id: input.task_id,
        task_type: input.task_type,
        usable_for_dpo: true,
        usable_for_fewshot: true,
        desensitized_prompt: input.desensitized_prompt,
        candidate_a: input.candidate_a,
        candidate_b: input.candidate_b,
        preferred_label: judgeResult.preferred ?? undefined,
        preference_reason: judgeResult.preference_reason,
        preference_judge: judgeResult.judge_model || 'unknown',
        desens_state: 'desensitized',
      });

      return {
        ok: true,
        corpus_uuid: entry.corpus_uuid,
        preferred: judgeResult.preferred,
        preference_reason: judgeResult.preference_reason,
      };
    } catch (e) {
      return { ok: false, preferred: null, error: (e as Error).message };
    }
  }

  /** 批量获取已存储的 DPO 偏好对（按任务类型过滤）。 */
  getDPOPairs(taskType?: string, limit = 50): ReturnType<typeof distillationCorpusRepository.list>['entries'] {
    const { entries } = distillationCorpusRepository.list({
      usable_for_dpo: true,
      task_type: taskType,
      limit,
    });
    return entries;
  }

  // ── 私有方法 ──────────────────────────────────────────────────────────────

  /** S0-3：裁判只取启用的本地 provider（默认本地优先）。云端 provider 永远不会被选中。 */
  private _resolveLocalJudgeProvider(): ModelProviderConfig | null {
    const provider = modelConfigService.findEnabledProviderByType('local');
    return provider && provider.provider_type === 'local' ? provider : null;
  }

  private async _callLocalJudge(input: DPOJudgeInput): Promise<{
    ok: boolean;
    preferred: 'a' | 'b' | null;
    preference_reason?: string;
    error?: string;
    judge_model?: string;
  }> {
    const provider = this._resolveLocalJudgeProvider();
    if (!provider) {
      return { ok: false, preferred: null, error: DPO_LOCAL_JUDGE_REQUIRED_MESSAGE };
    }
    // 发请求前再断言一次：任何路径都不能让非本地 provider 走到 _httpPost。
    if (provider.provider_type !== 'local') {
      return { ok: false, preferred: null, error: DPO_LOCAL_JUDGE_REQUIRED_MESSAGE };
    }

    const prompt = JUDGE_PROMPT_TEMPLATE
      .replace('{PROMPT}', input.desensitized_prompt.slice(0, 500))
      .replace('{CANDIDATE_A}', input.candidate_a.slice(0, 800))
      .replace('{CANDIDATE_B}', input.candidate_b.slice(0, 800));

    const apiModelName = provider.model_name || 'gpt-3.5-turbo';
    const messages = [
      { role: 'system', content: '你是化工工艺专家评审，请给出客观的方案比较结论。' },
      { role: 'user', content: prompt },
    ];
    const body = buildProviderRequestBody(provider, {
      model: apiModelName,
      messages,
      maxTokens: 300,
      temperature: 0.1,
      stream: false,
    });

    // RV-1：「本地」是自报类型——端点不在本机或内网就不发（候选文本是还原后的真实建议）
    const endpointVerdict = checkLocalEndpoint(normalizeProviderEndpoint(provider));
    if (!endpointVerdict.ok) return { ok: false, preferred: null, error: localEndpointRejectedMessage(endpointVerdict) };

    try {
      const responseText = await this._httpPost(
        normalizeProviderEndpoint(provider),
        body,
        buildProviderHeaders(provider),
        Math.max(provider.timeout_ms || 30_000, 30_000)
      );
      const rawJson = JSON.parse(responseText);
      const content = rawJson?.choices?.[0]?.message?.content ?? '';
      return { ...this._parseJudgeResponse(content), judge_model: provider.model_name || 'unknown' };
    } catch (e) {
      return { ok: false, preferred: null, error: `本地裁判调用失败: ${(e as Error).message}` };
    }
  }

  private _parseJudgeResponse(text: string): {
    ok: boolean;
    preferred: 'a' | 'b' | null;
    preference_reason?: string;
    error?: string;
  } {
    if (!text || !text.trim()) {
      return { ok: false, preferred: null, error: '裁判返回空响应' };
    }
    // 去除 markdown 代码围栏（云端模型常用 ```json ... ``` 包裹）
    const cleaned = text.replace(/```(?:json)?/gi, '').trim();
    let preferred = '';
    let reason = '';
    let parsedOk = false;

    // 1) 贪婪匹配最外层 JSON 对象（容忍前导/尾随说明文字）
    const greedy = cleaned.match(/\{[\s\S]*\}/);
    if (greedy) {
      try {
        const parsed = JSON.parse(greedy[0]) as Record<string, unknown>;
        preferred = String(parsed.preferred || '').toLowerCase().trim();
        reason = String(parsed.reason || '');
        parsedOk = true;
      } catch { /* 落入下方正则兜底 */ }
    }

    // 2) 正则直抓 preferred/reason 字段（整体 JSON 不完整或被 max_tokens 截断时）
    if (!parsedOk || (preferred !== 'a' && preferred !== 'b')) {
      const pm = cleaned.match(/"?preferred"?\s*[:：]\s*"?\s*([abAB])\b/);
      if (pm) preferred = pm[1].toLowerCase();
      const rm = cleaned.match(/"?reason"?\s*[:：]\s*"([^"]*)"/);
      if (rm && !reason) reason = rm[1];
    }

    if (preferred !== 'a' && preferred !== 'b') {
      return {
        ok: false,
        preferred: null,
        error: '无法从裁判响应中识别偏好（a/b），可能是模型未按格式输出或响应被截断',
      };
    }
    return {
      ok: true,
      preferred: preferred as 'a' | 'b',
      preference_reason: reason.slice(0, 500),
    };
  }

  private _httpPost(url: string, body: string, headers: Record<string, string>, timeoutMs: number): Promise<string> {
    return new Promise((resolve, reject) => {
      const parsedUrl = new URL(url);
      const transport = parsedUrl.protocol === 'https:' ? https : http;
      const options = {
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || (parsedUrl.protocol === 'https:' ? 443 : 80),
        path: parsedUrl.pathname + parsedUrl.search,
        method: 'POST',
        headers: {
          ...headers,
          'Content-Length': Buffer.byteLength(body),
        },
        timeout: timeoutMs,
      };
      const req = transport.request(options, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve(normalizeProviderResponseText(Buffer.concat(chunks).toString('utf8'))));
        res.on('error', reject);
      });
      req.on('error', reject);
      req.on('timeout', () => { req.destroy(); reject(new Error(`DPO judge timeout (${timeoutMs}ms)`)); });
      req.write(body);
      req.end();
    });
  }
}

// ── 防止循环导入警告 ──────────────────────────────────────────────────────────
void crypto;

export const dpoJudgeService = new DPOJudgeService();
