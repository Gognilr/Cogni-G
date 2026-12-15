/**
 * local-report-service.ts — 本地化二次报告生成
 *
 * Phase 8 Stage 2 · 8.6
 *
 * 职责：混合模式 (hybrid) 下，云端返回并完成逆向脱敏后，
 * 调用本地 LLM 融合本地语境并进行安全合规兜底，产出最终结构化报告。
 *
 * 文档二阶段四 实现：
 *   云端返回(已逆向脱敏) → 本地 LLM 融合 LocalContextPack + HAZOP 规则 → 最终报告
 *
 * 设计原则：
 *   - 使用非流式 HTTP 调用（离线后处理，不需要实时流式）
 *   - 超时 120s（本地 CPU 32B 模型需要较长时间）
 *   - 失败时降级返回原始云端结果（不阻断主流程）
 *   - 结果附带来源标注：cloud_base + local_enhanced
 */
import http from 'http';
import https from 'https';
import { URL } from 'url';
import type { LocalContextPack } from './local-context-builder';
import { auditRepository } from '../repositories/audit-repository';
import { recommendationRepository } from '../repositories/recommendation-repository';

export interface LocalReportInput {
  task_id: number;
  cloud_analysis_text: string;          // 云端分析结果（已逆向脱敏还原为真实字段名）
  local_context_pack: LocalContextPack | null;
  hazop_rules?: string[];               // 从规则库加载的相关安全约束
  task_objective?: string;              // 任务目标摘要
  /** R12：报告语言必须由调用方显式传入，默认中文兼容旧调用。 */
  language?: 'zh' | 'en';
}

export interface LocalReportResult {
  success: boolean;
  enhanced_report: string;             // 最终融合报告
  source: 'cloud_only' | 'local_enhanced' | 'local_fallback';
  local_model_id: string | null;
  latency_ms: number;
  completion_warning?: string;
  error?: string;
}

const LOCAL_REPORT_SYSTEM_PROMPT = `你是工厂工艺安全专家助理。你的任务是基于云端大模型的分析结果，结合本地工厂实时数据，进行本地化二次校验并生成最终操作建议报告。

要求：
1. 仔细阅读云端分析的核心建议
2. 结合本地实时工艺参数和证据数据，判断建议是否符合当前工况
3. 对照安全约束，标注任何超限或风险点
4. 将建议转化为符合本厂操作规范的具体操作指令
5. 输出格式：结构化 JSON，包含 final_recommendation / risk_level / compliance_check / local_adjustments

输出严格为 JSON，不要有多余的解释文字。`;
const LOCAL_REPORT_SYSTEM_PROMPT_EN = `You are a process-safety assistant. Validate the cloud analysis against local plant evidence and safety constraints. Return strict JSON with final_recommendation, risk_level, compliance_check, and local_adjustments. Use English only.`;

class LocalReportService {
  /**
   * 调用本地 LLM 对云端结果进行二次处理。
   * 返回融合后的最终报告；失败时降级返回原始云端结果。
   */
  async generate(
    input: LocalReportInput,
    localProviderEndpoint: string,
    modelName: string,
  ): Promise<LocalReportResult> {
    const t0 = Date.now();

    // 构建注入 prompt
    const truncatedRecommendations = recommendationRepository.listRecommendationsByTask(input.task_id)
      .filter(row => row.completion_truncated === 1).length;
    const truncatedSnapshot = auditRepository.listDecisionSnapshotsByTask(input.task_id).some(snapshot => {
      try { return JSON.parse(String(snapshot.completion_json ?? '{}'))?.truncated === true; }
      catch { return false; }
    });
    const completionWarning = truncatedRecommendations > 0 || truncatedSnapshot
      ? (input.language === 'en' ? 'The model output was truncated. The results may be incomplete.' : '模型输出截断，分析结果可能不完整。')
      : undefined;
    const userPrompt = [completionWarning, this._buildPrompt(input)].filter(Boolean).join('\n\n');

    try {
      const responseText = await this._callLocalLLM(
        localProviderEndpoint,
        modelName,
        input.language === 'en' ? LOCAL_REPORT_SYSTEM_PROMPT_EN : LOCAL_REPORT_SYSTEM_PROMPT,
        userPrompt,
        120_000,
      );
      return {
        success: true,
        enhanced_report: responseText,
        source: 'local_enhanced',
        local_model_id: modelName,
        latency_ms: Date.now() - t0,
        completion_warning: completionWarning,
      };
    } catch (e) {
      // 降级：返回原始云端结果，附加降级标注
      const fallbackText = input.language === 'en'
        ? `[Local fusion failed; downgraded to the original cloud result]\n\n${input.cloud_analysis_text}`
        : `[本地融合失败，降级为原始云端结果]\n\n${input.cloud_analysis_text}`;
      return {
        success: false,
        enhanced_report: fallbackText,
        source: 'local_fallback',
        local_model_id: modelName,
        latency_ms: Date.now() - t0,
        completion_warning: completionWarning,
        error: (e as Error).message?.slice(0, 200),
      };
    }
  }

  private _buildPrompt(input: LocalReportInput): string {
    const parts: string[] = [];

    if (input.task_objective) {
      parts.push(input.language === 'en' ? `[Task objective]\n${input.task_objective}` : `【分析任务目标】\n${input.task_objective}`);
    }

    parts.push(input.language === 'en' ? `[Cloud analysis (restored field names)]\n${input.cloud_analysis_text}` : `【云端大模型分析结果（已还原真实字段名）】\n${input.cloud_analysis_text}`);

    if (input.local_context_pack) {
      const lcp = input.local_context_pack;
      if (lcp.evidence_block_text) {
        parts.push(lcp.evidence_block_text);
      }
      if (lcp.trend_block_text) {
        parts.push(lcp.trend_block_text);
      }
    }

    if (input.hazop_rules && input.hazop_rules.length > 0) {
      parts.push((input.language === 'en' ? `[Local safety constraints]\n` : `【本地安全约束（HAZOP/规则库）】\n`) + input.hazop_rules.slice(0, 10).map((r, i) => `${i + 1}. ${r}`).join('\n'));
    }

    parts.push(input.language === 'en' ? 'Validate locally and return the final structured report as JSON:' : '请基于以上信息，完成本地化二次校验并输出最终结构化报告（JSON 格式）：');
    return parts.join('\n\n---\n\n');
  }

  private _callLocalLLM(
    endpointUrl: string,
    modelName: string,
    systemPrompt: string,
    userPrompt: string,
    timeoutMs: number,
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      const messages = [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ];
      const body = JSON.stringify({
        model: modelName,
        messages,
        max_tokens: 2048,
        temperature: 0.3,
        stream: false,
      });

      // 推断正确的 chat completions 端点
      const chatEndpoint = this._ensureChatEndpoint(endpointUrl);
      const parsedUrl = new URL(chatEndpoint);
      const transport = parsedUrl.protocol === 'https:' ? https : http;
      const options = {
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || (parsedUrl.protocol === 'https:' ? 443 : 80),
        path: parsedUrl.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
        timeout: timeoutMs,
      };

      const req = transport.request(options, (res) => {
        // 错误页、重定向、无正文均不能作为增强报告，也不要把错误响应正文回显。
        res.on('error', () => reject(new Error('本地报告响应读取失败')));
        res.on('aborted', () => reject(new Error('本地报告响应中断')));
        const status = res.statusCode;
        if (status == null || !Number.isInteger(status) || status < 200 || status >= 300 || status === 204 || status === 205 || status === 206) {
          res.resume();
          reject(new Error('本地报告增强请求失败'));
          return;
        }
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          try {
            const raw = Buffer.concat(chunks).toString('utf8');
            const parsed = JSON.parse(raw);
            const choice = Array.isArray(parsed?.choices) ? parsed.choices[0] : undefined;
            const text = choice?.message?.content;
            if (res.complete === false || parsed?.error != null || typeof text !== 'string' || !text.trim()
                || (choice.finish_reason != null && choice.finish_reason !== 'stop')) {
              reject(new Error('本地报告增强未返回完整正文'));
              return;
            }
            resolve(text.trim());
          } catch {
            reject(new Error('本地 LLM 响应解析失败'));
          }
        });
      });
      req.on('error', reject);
      req.on('timeout', () => { req.destroy(); reject(new Error(`本地 LLM 调用超时 (${timeoutMs}ms)`)); });
      req.write(body);
      req.end();
    });
  }

  private _ensureChatEndpoint(endpoint: string): string {
    if (endpoint.includes('/chat/completions')) return endpoint;
    try {
      const u = new URL(endpoint);
      return `${u.protocol}//${u.host}/v1/chat/completions`;
    } catch {
      return endpoint + '/v1/chat/completions';
    }
  }
}

export const localReportService = new LocalReportService();
