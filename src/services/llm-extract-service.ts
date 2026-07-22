/**
 * P0-B5 LLM 文本抽取服务
 *
 * 从任意交接班记录/维修日志/操作记录文本中，用本地 LLM 提取结构化的
 * 工况事件（events）和工艺数值（values），供用户确认后写入系统。
 *
 * 安全约束（永久）：
 *   - 默认使用本地模型（local_only），原始文本不脱敏，不允许直接外发云端
 *   - 云端路径需调用方显式传入 allowCloud:true，且由 IPC 层弹二次确认
 *   - 审计日志（LLM_EXTRACT）不含原始文本内容，仅记录元数据
 */

import { z } from 'zod';
import { getDatabase } from '../main/database';
import { settingsRepository } from '../repositories/settings-repository';
import { routingPolicyRepository } from '../repositories/routing-policy-repository';
import { buildProviderHeaders, buildProviderRequestBody, normalizeProviderResponseText } from './outbound/provider-protocol';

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
  affected_node_names: z.array(z.string()).default([]),
});

const ValueSchema = z.object({
  field_name: z.string(),
  value: z.number(),
  unit: z.string().optional(),
  sampled_at: z.string().optional(),
});

const ExtractOutputSchema = z.object({
  events: z.array(EventSchema).default([]),
  values: z.array(ValueSchema).default([]),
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
  raw_node_names: string[];       // LLM 原文
  node_matches: Array<{ raw_name: string; match: NodeMatch | null }>;
}

export interface ValueCandidate {
  raw_field_name: string;         // LLM 原文
  value: number;
  unit: string | undefined;
  sampled_at: string | undefined;
  field_match: FieldMatch | null;
}

export interface LlmExtractResult {
  events: EventCandidate[];
  values: ValueCandidate[];
  raw_text: string;               // 原始 LLM 输出（Zod 失败时展示）
  parse_ok: boolean;
  model_used: string;
  source: 'local' | 'cloud';
}

export interface LlmExtractParams {
  text: string;
  taskId: number;
  allowCloud?: boolean;           // 默认 false；true = 调用方已确认可走云端
}

// ─── Levenshtein 编辑距离 ─────────────────────────────────────────────────────

function levenshtein(a: string, b: string): number {
  const m = a.length, n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, (_, i) =>
    Array.from({ length: n + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0))
  );
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1]
        : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
    }
  }
  return dp[m][n];
}

// ─── 字段匹配（复用 OCR 匹配逻辑） ───────────────────────────────────────────

interface FieldEntry {
  field_code: string;
  field_name: string;
  aliases: string[];
}

function loadFieldEntries(): FieldEntry[] {
  const db = getDatabase();
  const rows = db.prepare(
    `SELECT field_code, field_name, aliases_json FROM field_dictionary WHERE field_name IS NOT NULL`
  ).all() as Array<{ field_code: string; field_name: string; aliases_json: string | null }>;
  return rows.map(r => ({
    field_code: r.field_code,
    field_name: r.field_name,
    aliases: r.aliases_json ? (JSON.parse(r.aliases_json) as string[]) : [],
  }));
}

function matchFieldName(query: string, fields: FieldEntry[]): FieldMatch | null {
  const q = query.trim();
  let best: FieldEntry | null = null;
  let bestDist = 2;  // 门限：距离 ≤ 1 才采纳
  for (const f of fields) {
    for (const cand of [f.field_name, ...f.aliases]) {
      const dist = levenshtein(q, cand);
      if (dist < bestDist) { bestDist = dist; best = f; }
      if (bestDist === 0) break;
    }
    if (bestDist === 0) break;
  }
  if (!best) return null;
  return { field_code: best.field_code, field_name: best.field_name, score: 1 - bestDist };
}

// ─── 节点匹配 ─────────────────────────────────────────────────────────────────

interface NodeEntry {
  node_id: string;
  node_name: string;
  node_code: string;
}

function loadNodeEntries(): NodeEntry[] {
  const db = getDatabase();
  const rows = db.prepare(
    `SELECT node_id, node_name, node_code FROM cp_graph_nodes WHERE is_active = 1`
  ).all() as Array<{ node_id: string; node_name: string; node_code: string }>;
  return rows;
}

function matchNodeName(query: string, nodes: NodeEntry[]): NodeMatch | null {
  const q = query.trim();
  if (!q) return null;
  let best: NodeEntry | null = null;
  let bestDist = 3;  // 节点名稍宽松（代码如 T-101 较短，允许距离 ≤ 2）
  for (const n of nodes) {
    for (const cand of [n.node_name, n.node_code]) {
      if (!cand) continue;
      // 子串匹配优先（完全包含则距离视为 0）
      if (cand.includes(q) || q.includes(cand)) {
        const dist = 0;
        if (dist < bestDist) { bestDist = dist; best = n; }
      } else {
        const dist = levenshtein(q, cand);
        if (dist < bestDist) { bestDist = dist; best = n; }
      }
      if (bestDist === 0) break;
    }
    if (bestDist === 0) break;
  }
  if (!best) return null;
  const score = Math.max(0, 1 - bestDist / 3);
  return { node_id: best.node_id, node_name: best.node_name, score };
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

function selectLocalModel(): ModelConfig | null {
  try {
    const routing = routingPolicyRepository.getConfig();
    const localCode = routing.interactive_provider_id ?? routing.deep_provider_id;
    const all = settingsRepository.getEnabledModelConfigs();
    if (!localCode) return null;
    const found = all.find(m => m.model_code === localCode);
    if (!found) return null;
    return {
      model_name: found.model_name,
      model_code: found.model_code,
      provider: found.provider,
      endpoint_url: found.endpoint_url,
      api_key: found.api_key_encrypted,      // already decrypted by getEnabledModelConfigs
      timeout_ms: found.timeout_seconds * 1000,
      max_tokens: Math.min(found.max_tokens, 2048),  // 抽取任务不需要太长
    };
  } catch {
    return null;
  }
}

function selectCloudModel(): ModelConfig | null {
  try {
    const routing = routingPolicyRepository.getConfig();
    const cloudCode = routing.cloud_provider_id;
    const all = settingsRepository.getEnabledModelConfigs();
    if (!cloudCode) return null;
    const found = all.find(m => m.model_code === cloudCode);
    if (!found) return null;
    return {
      model_name: found.model_name,
      model_code: found.model_code,
      provider: found.provider,
      endpoint_url: found.endpoint_url,
      api_key: found.api_key_encrypted,
      timeout_ms: found.timeout_seconds * 1000,
      max_tokens: Math.min(found.max_tokens, 2048),
    };
  } catch {
    return null;
  }
}

// ─── LLM HTTP 调用 ────────────────────────────────────────────────────────────

async function callLlm(model: ModelConfig, text: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), model.timeout_ms);

  const wireConfig = {
    endpoint_url: model.endpoint_url,
    api_key: model.api_key || undefined,
    vendor: model.provider,
    model_type: model.model_name,
  };
  const headers = buildProviderHeaders(wireConfig);

  // 从 endpoint_url 中推断 model_name 参数（OpenAI-compatible）
  const modelName = model.model_name.includes(':')
    ? model.model_name.split(':').slice(1).join(':')
    : model.model_name;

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
      headers,
      body,
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(`HTTP ${resp.status}: ${errText.slice(0, 200)}`);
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
 * 从文本中用 LLM 提取结构化事件和数值。
 *
 * 默认使用本地模型（local_only）。
 * 若 allowCloud=true 且无可用本地模型，则改用云端模型
 * （调用方有责任先弹二次确认，并确保文本已脱敏或用户明确知情）。
 *
 * @throws 无可用模型时 throw 'NO_MODEL_AVAILABLE'
 */
export async function extractFromText(params: LlmExtractParams): Promise<LlmExtractResult> {
  const { text, allowCloud = false } = params;

  // 1. 选模型
  let model = selectLocalModel();
  let source: 'local' | 'cloud' = 'local';

  if (!model) {
    if (!allowCloud) {
      throw Object.assign(new Error('NO_MODEL_AVAILABLE'), { code: 'NO_MODEL_AVAILABLE' });
    }
    model = selectCloudModel();
    if (!model) {
      throw Object.assign(new Error('NO_MODEL_AVAILABLE'), { code: 'NO_MODEL_AVAILABLE' });
    }
    source = 'cloud';
  }

  // 2. 调用 LLM
  const rawText = await callLlm(model, text);

  // 3. 解析 + Zod 验证
  let parseOk = false;
  let events: EventCandidate[] = [];
  let values: ValueCandidate[] = [];

  try {
    const jsonStr = extractJsonFromText(rawText);
    const parsed = JSON.parse(jsonStr);
    const validated = ExtractOutputSchema.parse(parsed);
    parseOk = true;

    // 4. 字段匹配
    const fieldEntries = loadFieldEntries();
    const nodeEntries = loadNodeEntries();

    events = validated.events.map((e: ExtractedEvent): EventCandidate => ({
      event_type: e.event_type,
      started_at: e.started_at,
      ended_at: e.ended_at,
      description: e.description,
      raw_node_names: e.affected_node_names,
      node_matches: e.affected_node_names.map(name => ({
        raw_name: name,
        match: matchNodeName(name, nodeEntries),
      })),
    }));

    values = validated.values.map((v: ExtractedValue): ValueCandidate => ({
      raw_field_name: v.field_name,
      value: v.value,
      unit: v.unit,
      sampled_at: v.sampled_at,
      field_match: matchFieldName(v.field_name, fieldEntries),
    }));
  } catch {
    // Zod/JSON 解析失败 — 返回 parse_ok=false，前端展示原始文本
    parseOk = false;
  }

  return {
    events,
    values,
    raw_text: rawText,
    parse_ok: parseOk,
    model_used: model.model_name,
    source,
  };
}
