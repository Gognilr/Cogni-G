/**
 * P0-B5 LLM 文本抽取服务
 *
 * 从任意交接班记录/维修日志/操作记录文本中，用本地 LLM 提取结构化的
 * 工况事件（events）和工艺数值（values），供用户确认后写入系统。
 *
 * 安全约束（永久；V6.8 S0-3，负责人 2026-09-29 裁定）：
 *   - **只使用本地模型**（provider_type='local'）。原始交接班文本未经脱敏，也不经过 C1/C2/C3 外发闸，
 *     所以服务端一律拒绝云端路径（无论调用方传什么参数），零 HTTP；恢复云端抽取须另立任务先接入外发闸
 *   - 审计日志（LLM_EXTRACT）不含原始文本内容，仅记录元数据
 */

import { assertLocalEndpoint } from './local-endpoint-policy';
import { z } from 'zod';
import { getDatabase } from '../main/database';
import { routingPolicyRepository } from '../repositories/routing-policy-repository';
import { modelConfigService, normalizeProviderEndpoint } from './model-config-service';
import { buildProviderHeaders, buildProviderRequestBody, normalizeProviderResponseText } from './outbound/provider-protocol';
import {
  evidenceForExtractedText,
  evidenceForReading,
  extractContextualReadingsFromText,
  loadTaskRecognitionScope,
  markConflictingReadings,
  parseExplicitRecognitionReading,
  type ExplicitReading,
  type RecognitionReceipt,
} from './task-recognition-evidence';

// ─── 内置提取 Prompt ─────────────────────────────────────────────────────────

const EXTRACTION_SYSTEM_PROMPT = `你是工业过程数据结构化提取专家。

根据用户提供的文本（交接班记录、维修记录、操作日志等），提取以下结构化信息：
1. 工况事件（events）：切换、调整、故障、启停等操作事件
2. 工艺数值（values）：具体的工艺参数数值（温度、压力、流量等）

只输出如下 JSON，不输出其他文字：
{
  "events": [
    {
      "event_type": "枚举之一：drum_switch/feed_change/steam_adjust/quench/power_dip/shutdown/startup/instrument_fault/other",
      "started_at": "YYYY-MM-DDTHH:mm:ss（无时间则省略）",
      "ended_at": "YYYY-MM-DDTHH:mm:ss（可选）",
      "description": "简洁描述（中文，≤100字）",
      "affected_node_names": ["设备/节点名称，如 T-101、加热炉、焦炭塔A"]
    }
  ],
  "values": [
    {
      "field_name": "字段中文名称（如 加热炉出口温度、塔顶压力）",
      "value": 数值（数字，非字符串）,
      "unit": "单位（可选）",
      "sampled_at": "YYYY-MM-DDTHH:mm:ss（可选）"
    }
  ]
}

规则：
- event_type 必须是枚举值之一；无法判断时用 other
- affected_node_names 使用原文出现的名称，不推断
- 若无相关信息，对应数组为空；只提取明确数值，不推算`;

// ─── Zod 模式验证 ─────────────────────────────────────────────────────────────

const EventSchema = z.object({
  event_type: z.enum(['drum_switch','feed_change','steam_adjust','quench','power_dip',
                       'shutdown','startup','instrument_fault','other']),
  started_at: z.string().optional(),
  ended_at: z.string().optional(),
  description: z.string(),
  affected_node_names: z.array(z.string().max(128)).max(16).default([]),
});

const ValueSchema = z.object({
  field_name: z.string(),
  value: z.number(),
  unit: z.string().optional(),
  sampled_at: z.string().optional(),
});

const ExtractOutputSchema = z.object({
  events: z.array(EventSchema).max(100).default([]),
  values: z.array(ValueSchema).max(1000).default([]),
});

export type ExtractedEvent = z.infer<typeof EventSchema>;
export type ExtractedValue = z.infer<typeof ValueSchema>;

// ─── 返回类型 ─────────────────────────────────────────────────────────────────

export interface NodeMatch {
  node_id: string;
  node_name: string;
  score: number;  // 0-1，越高越好
}

export interface FieldMatch {
  field_code: string;
  field_name: string;
  score: number;  // 0-1
}

export interface EventCandidate {
  event_type: string;
  started_at: string | undefined;
  ended_at: string | undefined;
  description: string;
  raw_node_names: string[];       // 模型提候选，原文再校验
  node_matches: Array<{ raw_name: string; match: NodeMatch | null }>;
  can_apply: boolean;
  source_line: string | null;
  process_code: string | null;
}

export interface ValueCandidate {
  raw_field_name: string;         // LLM 原文
  value: number;
  unit: string | undefined;
  sampled_at: string | undefined;
  field_match: FieldMatch | null;
  evidence: RecognitionReceipt;
}

export interface LlmExtractResult {
  events: EventCandidate[];
  values: ValueCandidate[];
  raw_text: string;               // 原始 LLM 输出（Zod 失败时展示）
  parse_ok: boolean;
  model_used: string;
  source: 'local';
}

export interface LlmExtractParams {
  text: string;
  taskId: number;
  /** 已停用：云端抽取被服务端拒绝。仍保留字段，是为了让传入 true 的旧调用方得到明确拒绝而不是被静默忽略。 */
  allowCloud?: boolean;
}

/** 无可用本地模型时的人话提示（前台原样展示）。 */
export const LLM_EXTRACT_LOCAL_MODEL_REQUIRED_MESSAGE =
  '粘贴日志识别需要本地模型；也可直接手工录入或导入文件。';

type NodeEntry = { node_id: string; node_name: string; node_code: string };

function loadNodeEntries(processCode: string | null): NodeEntry[] {
  return processCode ? getDatabase().prepare(
    'SELECT node_id, display_name AS node_name, node_code FROM cp_graph_nodes WHERE is_active=1 AND process_code=?',
  ).all(processCode) as NodeEntry[] : [];
}

function exactNode(query: string, nodes: NodeEntry[]): NodeMatch | null {
  const name = query.trim().normalize('NFC');
  if (!name || name.length > 128) return null;
  const exact = nodes.filter(node => [node.node_name, node.node_code].some(candidate => candidate?.trim().normalize('NFC') === name));
  if (exact.length !== 1) return null;
  return { node_id: exact[0].node_id, node_name: exact[0].node_name, score: 1 };
}

function explicitEventTime(value: string | undefined, original: string): boolean {
  if (!value || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(value) || !Number.isFinite(Date.parse(value + 'Z'))) return false;
  const date = new Date(value + 'Z');
  if (date.toISOString().slice(0, 19) !== value) return false;
  const pattern = new RegExp('(?:^|[^0-9])' + value.replace('T', '[T ]') + '(?=$|[\\s,，;；。])');
  return pattern.test(original);
}

// A recognition receipt is a transcription, not a summary. Use literal spans for
// every script, including mixed device IDs. Leftover words (e.g. 未 or 第二台)
// could change the meaning or identify a different event: leave them for review.
function exactEventLine(line: string, event: ExtractedEvent, note: string): boolean {
  const start = event.started_at;
  if (!start || !explicitEventTime(start, line) || !/[\p{L}\p{N}]/u.test(note)) return false;
  const timeForms = (value: string): string[] => [value, value.replace('T', ' ')];
  const remaining = [timeForms(start), [note],
    ...event.affected_node_names.map(name => [name.trim().normalize('NFC')])];
  if (event.ended_at) {
    if (event.ended_at < start || !explicitEventTime(event.ended_at, line)) return false;
    remaining.push(timeForms(event.ended_at));
  }

  // Up to 16 names, two times and one description in a line of at most 1000
  // characters. Never treat an identifier as a pattern or split a word in two.
  const separator = /[ \t\u3000,，、:：]/;
  let offset = 0;
  while (remaining.length) {
    let found = -1, end = -1;
    for (let i = 0; i < remaining.length; i++) {
      for (const token of remaining[i]) {
        if (!token || !line.startsWith(token, offset)) continue;
        const next = offset + token.length;
        if (next < line.length && !separator.test(line[next]) &&
            !(remaining.length === 1 && /^[。；;！!]$/.test(line.slice(next)))) continue;
        if (found !== -1) return false;
        found = i;
        end = next;
      }
    }
    if (found === -1) return false;
    remaining.splice(found, 1);
    offset = end;
    if (!remaining.length) return offset === line.length || /^[。；;！!]$/.test(line.slice(offset));
    while (offset < line.length && separator.test(line[offset])) offset++;
  }
  return false;
}

// ─── 模型选择（local_only 优先） ──────────────────────────────────────────────

interface ModelConfig {
  model_name: string;
  model_code: string;
  provider: string;
  endpoint_url: string;
  api_key: string | null;
  timeout_ms: number;
  max_tokens: number;
}

/**
 * 只从「provider_type='local' 且已启用」的 provider 里选。路由里配置的交互/深度本地模型优先，
 * 未配置时退回任一启用的本地 provider（与 ai-orchestrator 同口径）。云端 provider 永远不会被选中。
 */
function selectLocalModel(): ModelConfig | null {
  try {
    const routing = routingPolicyRepository.getConfig();
    const candidates: Array<ReturnType<typeof modelConfigService.getProvider>> = [
      routing.interactive_provider_id ? modelConfigService.getProvider(routing.interactive_provider_id) : null,
      routing.deep_provider_id ? modelConfigService.getProvider(routing.deep_provider_id) : null,
      modelConfigService.findEnabledProviderByType('local'),
    ];
    const found = candidates.find(p => !!p && p.enabled && p.provider_type === 'local');
    if (!found) return null;
    return {
      model_name: found.model_name,
      model_code: found.id,
      provider: found.vendor,
      endpoint_url: normalizeProviderEndpoint(found),
      api_key: found.api_key || null,
      timeout_ms: Math.max(found.timeout_ms || 30_000, 30_000),
      max_tokens: Math.min(found.max_tokens || 2048, 2048),  // 抽取任务不需要太长
    };
  } catch {
    return null;
  }
}

// ─── LLM HTTP 调用 ────────────────────────────────────────────────────────────

async function callLlm(model: ModelConfig, text: string): Promise<string> {
  // RV-1：原始交接班文本未脱敏，端点不在本机或内网就不发（在任何网络动作之前）
  assertLocalEndpoint(model.endpoint_url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), model.timeout_ms);

  const wireConfig = {
    endpoint_url: model.endpoint_url,
    api_key: model.api_key || undefined,
    vendor: model.provider,
    model_type: `${model.provider}:${model.model_name}`,
  };
  const headers = buildProviderHeaders(wireConfig);

  // provider 的 model_name 就是请求里的模型名（Ollama 的 qwen2.5:14b 之类带冒号的标签不能再切）
  const modelName = model.model_name;

  const body = buildProviderRequestBody(wireConfig, {
    model: modelName,
    messages: [
      { role: 'system', content: EXTRACTION_SYSTEM_PROMPT },
      { role: 'user', content: text },
    ],
    maxTokens: model.max_tokens,
    temperature: 0.0,
  });

  try {
    const resp = await fetch(model.endpoint_url, {
      method: 'POST',
      redirect: 'error',
      headers,
      body,
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    const responseText = normalizeProviderResponseText(await resp.text());
    const json = JSON.parse(responseText) as { choices?: Array<{ message?: { content?: string } }> };
    const content = json?.choices?.[0]?.message?.content ?? '';
    return content;
  } finally {
    clearTimeout(timer);
  }
}

// ─── JSON 提取辅助（去 markdown 围栏） ───────────────────────────────────────

function extractJsonFromText(raw: string): string {
  // 去 ```json ... ``` 或 ``` ... ``` 围栏
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenced) return fenced[1].trim();
  // 贪婪匹配最外层 {}
  const objMatch = raw.match(/\{[\s\S]*\}/);
  if (objMatch) return objMatch[0];
  return raw.trim();
}

// ─── 主导出 ───────────────────────────────────────────────────────────────────

/**
 * 从文本中用本地 LLM 提取结构化事件和数值。
 *
 * 只使用本地模型。`allowCloud=true`（旧版「无本地模型时确认改用云端」）一律拒绝，且在选模型、发请求之前拒绝。
 *
 * @throws 调用方要求云端时 throw 'CLOUD_EXTRACT_NOT_ALLOWED'；无可用本地模型时 throw 'NO_MODEL_AVAILABLE'
 */
export async function extractFromText(params: LlmExtractParams): Promise<LlmExtractResult> {
  const { text, allowCloud = false } = params;

  if (allowCloud) {
    throw Object.assign(new Error('CLOUD_EXTRACT_NOT_ALLOWED'), { code: 'CLOUD_EXTRACT_NOT_ALLOWED' });
  }

  // 1. 选模型（仅本地）
  const model = selectLocalModel();
  if (!model) {
    throw Object.assign(new Error('NO_MODEL_AVAILABLE'), { code: 'NO_MODEL_AVAILABLE' });
  }
  const source: 'local' = 'local';

  // 2. 调用 LLM
  const rawText = await callLlm(model, text);

  return { ...buildLocalTextRecognitionPreview(rawText, text, params.taskId), raw_text: rawText,
    model_used: model.model_name, source };
}

/** Parse a local response and bind it to the supplied source and task, with no model or network call. */
export function buildLocalTextRecognitionPreview(
  rawOutput: string, originalText: string, taskId: number,
): Pick<LlmExtractResult, 'events' | 'values' | 'parse_ok'> {
  let parsed: z.infer<typeof ExtractOutputSchema>;
  try {
    parsed = ExtractOutputSchema.parse(JSON.parse(extractJsonFromText(rawOutput)));
  } catch {
    return { events: [], values: [], parse_ok: false };
  }
  const scope = loadTaskRecognitionScope(taskId);
  const original = originalText.normalize('NFC');
  const explicitReadings = original.split(/\r?\n/).map(parseExplicitRecognitionReading).filter((reading): reading is ExplicitReading => !!reading);
  const contextualReadings = extractContextualReadingsFromText(originalText, scope);
  const nodes = loadNodeEntries(scope.processCode);

  const sourceLines = original.split(/\r?\n/).map(line => line.trim()).filter(line => line && line.length <= 1000);
  const events = parsed.events.map((event): EventCandidate => {
    // Never compose a plausible event from different log lines or from an empty device list.
    const note = event.description.trim().normalize('NFC');
    const names = event.affected_node_names;
    const matches = !note || !names.length || names.length > 16 ? [] :
      sourceLines.filter(line => exactEventLine(line, event, note));
    const candidateNodes = names.map(name => ({ raw_name: name, match: matches.length === 1 ? exactNode(name, nodes) : null }));
    const source = matches.length === 1 && candidateNodes.every(node => node.match !== null) ? matches[0] : null;
    const nodeMatches = source ? candidateNodes : names.map(name => ({ raw_name: name, match: null }));
    return {
      event_type: event.event_type, started_at: event.started_at, ended_at: event.ended_at, description: event.description,
      raw_node_names: names, node_matches: nodeMatches, process_code: scope.processCode, source_line: source,
      can_apply: !!scope.processCode && !!source && new Set(nodeMatches.map(n => n.match?.node_id)).size === names.length,
    };
  });

  // Flag contradictions even if the model omitted a conflicting original reading.
  const values = parsed.values.map((value): ValueCandidate => {
    const evidence = evidenceForExtractedText(value, explicitReadings, scope, contextualReadings);
    return {
      raw_field_name: value.field_name, value: value.value, unit: value.unit, sampled_at: value.sampled_at,
      field_match: null, evidence,
    };
  });
  const relatedSourceReceipts = contextualReadings
    .filter(reading => reading.context_flags.length === 0 && reading.value !== null)
    .map(reading => evidenceForReading(scope, {
      label: reading.label,
      value: reading.value as number,
      unit: reading.unit,
      text: reading.text,
      highlight_anchor: reading.highlight_anchor,
      context_flags: [],
    }));
  markConflictingReadings([...values.map(value => value.evidence), ...relatedSourceReceipts]);
  for (const value of values) {
    const target = value.evidence.target;
    if (target && !value.evidence.block_reason) {
      value.field_match = { field_code: target.field_code, field_name: target.field_name, score: 1 };
    } else {
      value.field_match = null;
    }
  }
  return { events, values, parse_ok: true };
}
