/** 两段式图谱诊断沿用同一出境上下文，不新建映射、不还原数值。 */
export function buildGraphDiagnosisMessages(messages: Array<{ role: string; content: string }>, instruction: string): Array<{ role: string; content: string }> {
  const out = messages.map(message => ({ ...message }));
  const stageContract = '\n\n【本阶段仅做图谱工况诊断】\n本阶段只返回下述诊断 JSON；图谱四段建议格式留待下一阶段。所有字段和节点只引用本消息已有的脱敏别名，数值保持当前脱敏坐标。anomalies 最多 12 项，root_cause_ranking 最多 8 项；confidence 必须为 0 至 1 的数字，related_fields 必须为已有别名数组；summary 最多 4000 字符。诊断是待核查的模型假设，不是已确认的生产事实。\n' + instruction;
  const system = out.find(message => message.role === 'system');
  if (system) system.content += stageContract;
  else out.unshift({ role: 'system', content: stageContract });
  return out;
}

export function isGraphDiagnosisInScope(diagnosis: unknown, messages: Array<{ role: string; content: string }>, registeredAliases?: string[]): boolean {
  if (!diagnosis || typeof diagnosis !== 'object') return false;
  const diag = diagnosis as Record<string, unknown>;
  if (!Array.isArray(diag.anomalies) || !Array.isArray(diag.root_cause_ranking) || typeof diag.summary !== 'string') return false;
  if (diag.anomalies.length > 12 || diag.root_cause_ranking.length > 8 || diag.summary.length > 4000) return false;
  const sent = messages.map(message => message.content).join('\n');
  const sentAliases = new Set(sent.match(/\b(?:F_[A-Fa-f0-9]{4,64}|Node_[A-Fa-f0-9]{8})\b/g) || []);
  const candidates = registeredAliases ?? Array.from(sentAliases);
  const aliases = new Set(candidates.filter(alias => sentAliases.has(alias)));
  const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
  for (const row of diag.anomalies) {
    if (!record(row) || typeof row.field !== 'string' || !aliases.has(row.field)
      || typeof row.observation !== 'string' || row.observation.length > 4000
      || !['low', 'medium', 'high'].includes(String(row.severity))) return false;
  }
  for (const row of diag.root_cause_ranking) {
    if (!record(row) || typeof row.cause !== 'string' || row.cause.length > 4000
      || typeof row.confidence !== 'number' || !Number.isFinite(row.confidence) || row.confidence < 0 || row.confidence > 1
      || !Array.isArray(row.related_fields) || row.related_fields.length > 32
      || row.related_fields.some(field => typeof field !== 'string' || !aliases.has(field))) return false;
  }
  return true;
}
