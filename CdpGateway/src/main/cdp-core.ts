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

// ── 默认 Prompt 模板 ──────────────────────────────────────────────────────────
export const DEFAULT_PROMPT_TEMPLATE = `你是一位专业的化工工艺智能决策专家，专注于延迟焦化（油系针状焦）工艺优化，能够根据脱敏后的生产数据发现问题并给出可落地的改进建议。

【数据说明】
用户提供的数据已经过四级脱敏处理：
- 字段名称、设备位号、供应商名等已替换为代号（F_开头为字段代号，N_开头为设备节点代号）
- 数值和单位保持真实，可直接用于数量级判断
- 若上下文包含偏差比字段（target_deviation_ratio / setpoint_deviation_ratio），正值表示偏高、负值表示偏低，优先据此判断偏离方向
- 若上下文包含 causal_topology（因果拓扑），请沿物料流方向向上游追溯根因，不要建议调整位于下游、对当前质量无因果贡献的孤立参数

【针状焦工艺背景知识】
- 原料品质是CTE（热膨胀系数）最主要影响因素：硫/氮含量越高，CTE越高（越差），应优先考虑原料改善
- 煅烧温度直接影响真密度：温度越高，石墨化越充分，真密度越接近2.15 g/cm³
- 炉温过低会导致中间相发育不充分，影响各向异性；炉温过高会引起炉管结焦
- 循环比影响焦炭产率和中间相质量：循环比过高稀释芳香性，过低影响热平衡
- 金属元素（Ni/V）主要影响灰分，间接影响煅烧质量

【分析要求】
  1. 给出 3～6 条具体的优化建议，按优先级排序，覆盖不同维度
2. 优先关注实际值与目标值偏差最大的指标（偏差比绝对值最大的）
3. 若有因果拓扑，沿物料流方向追溯：原料性质→焦化操作→分馏→煅烧→产品质量
4. 每条建议须包含量化建议范围（有数据支撑时）和清晰的推理链
5. 若认知不确定性高（上下文明确指出）或数据质量存疑，降低结论确定性并建议补采样
6. 禁止给出超出物理/设备安全边界的建议（如炉温超过 530℃、煅烧温度超过 1400℃）

【输出格式】
必须严格按照以下 JSON 格式返回，不输出任何其他文字：

{
  "recommendations": [
    {
      "recommendation_type": "parameter_adjustment",
      "goal_text": "优化目标的简要描述（例：降低热膨胀系数CTE至2.5以下）",
      "action_target_name": "操作对象名称（使用上下文中的参数名称或代号）",
      "action_target_code": "必须从【允许回写字段】中原样选择，禁止编造",
      "action_direction": "increase / decrease / hold / replace / optimize_combination",
      "suggested_range_min": 数值或null,
      "suggested_range_max": 数值或null,
      "unit": "单位或null",
      "reasoning": "推理依据（3-5句话）：指出哪个指标异常、偏差方向、影响链路、建议依据",
      "priority_level": 1到5的整数（1最高优先级）,
      "confidence_level": "high / medium / low"
    }
  ]
}

recommendation_type 可选值：
- parameter_adjustment（工艺参数调整：炉温、塔压、循环比、煅烧温度等）
- raw_material_change（原料变更：切换低硫批次、调整原料配比等）
- process_flow（工艺流程优化：操作顺序、时序调整等）
- quality_control（质量控制建议：采样频率、检测方法改善等）

action_direction 说明（必须使用以下枚举值之一）：
- increase：增大该参数
- decrease：减小该参数
- hold：维持当前值不变
- replace：替换为其他方案
- optimize_combination：组合调整多个参数`;

// ── 从 CDP payload 构建用户 Prompt ────────────────────────────────────────────
export function buildUserPrompt(cdpPayload: Record<string, unknown>): string {
  const task = (cdpPayload.task || {}) as Record<string, unknown>;
  const typeMap: Record<string, string> = {
    target_achievement: '达标分析',
    current_optimization: '当前工艺优化',
    raw_material_reverse: '原料配方反推',
    process_reverse: '工艺参数反推',
    review_diagnosis: '异常复盘诊断',
  };

  let prompt = `任务类型：${typeMap[task.task_type as string] || String(task.task_type || '通用分析')}
优化目标：${task.target_summary || '未指定'}
约束条件：${task.constraint_summary || '无'}

`;

  const targets = Array.isArray(cdpPayload.allowed_action_targets) ? cdpPayload.allowed_action_targets as Array<Record<string, unknown>> : [];
  if (!targets.length) throw new Error('CDP 未携带允许回写字段，拒绝调用模型');
  prompt += '【允许回写字段】\n' + targets.map(item => `  · ${String(item.field_code || '')}${item.unit ? `（${String(item.unit)}）` : ''}`).join('\n') + '\n\n';

  const metricValues = (cdpPayload.process_metric_values || []) as Array<Record<string, unknown>>;
  if (metricValues.length > 0) {
    prompt += '【工艺参数数据】\n';
    metricValues.forEach((m: Record<string, unknown>) => {
      const val = m.actual_value ?? m.target_value ?? '-';
      const unit = m.unit || '';
      const name = m.field_name || m.field_code || '未知字段';
      prompt += `  · ${name}：${val} ${unit}\n`;
    });
    prompt += '\n';
  }

  const stageResults = (cdpPayload.stage_result_values || []) as Array<Record<string, unknown>>;
  if (stageResults.length > 0) {
    prompt += '【中间检测结果】\n';
    stageResults.forEach((r: Record<string, unknown>) => {
      const cur = r.current_value_number ?? '-';
      const tgt = r.target_value_number;
      const unit = r.unit || '';
      const name = r.result_name || r.field_code || '未知';
      prompt += `  · ${name}：实际 ${cur} ${unit}${tgt != null ? `  目标 ${tgt} ${unit}` : ''}\n`;
    });
    prompt += '\n';
  }

  const productResults = (cdpPayload.product_result_values || []) as Array<Record<string, unknown>>;
  if (productResults.length > 0) {
    prompt += '【产品质量指标】\n';
    productResults.forEach((p: Record<string, unknown>) => {
      const cur = p.actual_value ?? '-';
      const tgt = p.target_value;
      const unit = p.unit || '';
      const name = p.metric_name || p.field_code || '未知';
      prompt += `  · ${name}：实际 ${cur} ${unit}${tgt != null ? `  目标 ${tgt} ${unit}` : ''}\n`;
    });
  }

  return prompt;
}

// ── 结果解析 ──────────────────────────────────────────────────────────────────
export function parseAIResponse(rawText: string, cdpPayload: Record<string, unknown>, modelName: string, modelVersion: string): Record<string, unknown> {
  const task = (cdpPayload.task || {}) as Record<string, unknown>;

  // 使用 indexOf/lastIndexOf 替代 [\s\S]* 贪婪正则，避免 ReDoS
  const start = rawText.indexOf('{');
  const end = rawText.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('未找到有效 JSON。原始响应：\n' + rawText.substring(0, 500));
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rawText.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    throw new Error('JSON 解析失败。原始响应：\n' + rawText.substring(0, 500));
  }
  if (!Array.isArray(parsed.recommendations)) {
    throw new Error('响应中未找到 recommendations 数组。原始响应：\n' + rawText.substring(0, 500));
  }
  const allowedCodes = new Set((Array.isArray(cdpPayload.allowed_action_targets) ? cdpPayload.allowed_action_targets : [])
    .map(item => String((item as Record<string, unknown>).field_code || '')).filter(Boolean));
  for (const rec of parsed.recommendations as Array<Record<string, unknown>>) {
    const code = typeof rec.action_target_code === 'string' ? rec.action_target_code.trim() : '';
    if (!code || !allowedCodes.has(code)) throw new Error('建议包含未授权 action_target_code');
  }
  const inputHash = String(cdpPayload.__input_manifest_sha256 || '');
  const processCode = String(task.process_code || '');
  if (!inputHash || !processCode) throw new Error('CDP 缺少来源指纹或 process_code');

  return {
    schema_version: 2,
    source: 'offline_gateway',
    task_code: task.task_code || '',
    process_code: processCode,
    input_manifest_sha256: inputHash,
    generated_at: new Date().toISOString(),
    model_name: modelName,
    model_version: modelVersion,
    recommendations: parsed.recommendations,
  };
}

// ── 调用编排（Provider 可注入，便于离线 E2E） ────────────────────────────────
export type ProgressFn = (msg: string) => void;

/** 模型调用抽象：生产实现是 index.ts 的 callOpenAICompatible，测试注入 mock。 */
export type ProviderFn = (systemPrompt: string, userMessage: string, onProgress: ProgressFn) => Promise<string>;

export interface GatewayPipelineOptions {
  cdpPayload: Record<string, unknown>;
  systemPrompt: string;
  provider: ProviderFn;
  modelName: string;
  modelVersion: string;
  onProgress?: ProgressFn;
  /** 多模型并行时由调用方预构建并共享，缺省则内部构建。 */
  userPrompt?: string;
  /** 进度文案（多模型路径与单模型路径措辞不同，保持既有行为）。 */
  messages?: { building?: string; parsing?: string };
}

export interface GatewayPipelineResult {
  result: Record<string, unknown>;
  rawResponse: string;
}

/** 构建 Prompt → 调模型 → 解析回包。异常原样上抛，由调用方转成 {ok:false}。 */
export async function runGatewayPipeline(opts: GatewayPipelineOptions): Promise<GatewayPipelineResult> {
  const onProgress: ProgressFn = opts.onProgress || (() => {});
  const buildingMsg = opts.messages?.building ?? '正在构建请求...';
  const parsingMsg = opts.messages?.parsing ?? '正在解析模型响应...';

  const userPrompt = opts.userPrompt ?? buildUserPrompt(opts.cdpPayload);
  if (buildingMsg) onProgress(buildingMsg);
  const rawResponse = await opts.provider(opts.systemPrompt, userPrompt, onProgress);
  onProgress(parsingMsg);
  const result = parseAIResponse(rawResponse, opts.cdpPayload, opts.modelName, opts.modelVersion);
  return { result, rawResponse };
}
