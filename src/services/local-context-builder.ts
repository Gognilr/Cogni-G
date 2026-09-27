/**
 * local-context-builder.ts — 本地上下文包构建器
 *
 * Phase 8 Stage 1 · 8.3
 *
 * 铁律：本服务输出的 LocalContextPack 只在 provider_type=local 时使用。
 *       永不进入脱敏管道、永不出网。
 *
 * 已实现：
 *   ✅ 证据块：XGBoost 预测 + SHAP Top-K + 置信区间（含真实字段名）
 *   ✅ 真实原料名（不脱敏）
 *   ✅ 时序趋势文本化（当前快照→趋势描述）
 *   ✅ 设备状态（从 cp_graph_nodes 读取，含节点类型/关联字段/物理约束）
 *   ✅ SOP/HAZOP 文档片段（从 local_knowledge_docs + RAG 检索）
 *   ⬜ 班组上下文（需扩展 analysis_tasks 表新增班次字段，推迟）
 */

export interface EvidenceItem {
  field_code: string;
  field_name_real: string;   // 真实字段名（含化学品/设备真实名）
  predicted_value: number | null;
  unit: string | null;
  shap_contribution_pct: number | null;  // SHAP 贡献占比 %
  shap_direction: 'positive' | 'negative' | 'neutral';
  confidence_interval_low: number | null;
  confidence_interval_high: number | null;
  relative_deviation_pct: number | null; // 相对于当前实测值的偏差 %
}

export interface TrendItem {
  field_code: string;
  field_name_real: string;
  current_value: number | null;
  unit: string | null;
  trend_text: string;      // 自然语言趋势描述（供 LLM 直接读）
  deviation_from_setpoint_pct: number | null;
}

export interface DeviceStateItem {
  node_id: string;
  display_name: string;
  node_type: string;
  linked_field_code: string | null;
  physical_constraints_summary: string | null;  // 物理约束 JSON 摘要
  z_level: number | null;
}

export interface LocalContextPack {
  task_id: number;
  /** XGBoost+SHAP 证据块（含真实字段名和绝对预测值） */
  evidence_items: EvidenceItem[];
  /** 当前工艺参数的趋势文本化描述 */
  trend_items: TrendItem[];
  /** 真实原料名（脱敏时被替代，本地直接展示） */
  real_material_names: Array<{ code: string; real_name: string; spec_summary: string }>;
  /** 设备状态（cp_graph_nodes，含物理约束摘要）*/
  device_states: DeviceStateItem[];
  /** SOP/HAZOP 文档片段（RAG 检索，最多 3 条）*/
  hazop_excerpts: Array<{ title: string; doc_type: string; excerpt: string }>;
  /** 物质安全参考（按图谱边介质归一匹配 substance_safety_props，LEL/UEL/闪点/自燃点/TLV·本地不出网）*/
  substance_safety_refs: Array<{
    fluid: string; matched_medium: string;
    lel_vol_pct: number | null; uel_vol_pct: number | null;
    flash_point_c: number | null; autoignition_c: number | null;
    tlv_ppm: number | null; hazard_class: string | null;
  }>;
  /** 证据块文本（组装好的文本块，直接注入 prompt） */
  evidence_block_text: string;
  /** 趋势文本块（直接注入 prompt） */
  trend_block_text: string;
}

interface MLPrediction {
  prediction_json: string;
  shap_json: string | null;
  anomaly_flags_json: string | null;
  model_version: string | null;
}

interface ContextProcessMetricValue {
  field_code: string;
  field_name?: string;
  value_number?: number | null;
  unit?: string | null;
  setpoint?: number | null;
  setpoint_deviation_ratio?: number | null;
}

/**
 * 构建本地专属上下文包。
 * 调用方（ExternalModelCallService）负责确保 isLocalProvider=true 时才调用此方法。
 */
export function buildLocalContextPack(
  taskId: number,
  mlPrediction: MLPrediction | null,
  rawMaterials: Array<{ material_type_name?: string; material_type_code?: string; metrics?: Array<{ field_name?: string; value_number?: number | null; unit?: string | null }> }>,
  processMetricValues: ContextProcessMetricValue[],
): LocalContextPack {

  // V6.2 C3：本地上下文也必须通过统一检索器取得过程作用域图，缺 process_code 时不退化为全库。
  let scopedGraph: import('./context-retrieval-service').GraphRetrievalResult | null = null;
  try {
    const db = require('../main/database').getDatabase();
    const task = db.prepare('SELECT process_code FROM analysis_tasks WHERE id=?').get(taskId) as { process_code?: string | null } | undefined;
    const processCode = typeof task?.process_code === 'string' && task.process_code.trim() ? task.process_code.trim() : null;
    if (processCode) {
      const { contextRetrievalService } = require('./context-retrieval-service') as typeof import('./context-retrieval-service');
      scopedGraph = contextRetrievalService.retrieve({ processCode, budget: { max_nodes: 20, max_edges: 100 } });
    }
  } catch { /* 缺作用域或图谱不可用时保持空图，不能跨工艺降级 */ }

  // ── 1. 解析 XGBoost 预测 + SHAP ──────────────────────────────────────────
  const evidenceItems: EvidenceItem[] = [];

  if (mlPrediction) {
    try {
      const predParsed = JSON.parse(mlPrediction.prediction_json || '{}') as {
        predictions?: Array<{
          field_code: string;
          field_name?: string;
          predicted_value?: number;
          unit?: string;
          interval_low?: number;
          interval_high?: number;
        }>;
        source?: string;
      };

      // SHAP 解析（贡献占比计算）
      let shapMap: Map<string, { shap_value: number; feature_name?: string }> = new Map();
      try {
        if (mlPrediction.shap_json) {
          const shapParsed = JSON.parse(mlPrediction.shap_json) as {
            shap_values?: Array<{ field_code: string; feature_name?: string; shap_value: number }>;
            top_features?: Array<{ field_code: string; feature_name?: string; shap_value: number }>;
          };
          const shapArray = shapParsed.shap_values || shapParsed.top_features || [];
          for (const s of shapArray) {
            shapMap.set(s.field_code, { shap_value: s.shap_value, feature_name: s.feature_name });
          }
        }
      } catch { /* SHAP 解析失败，忽略 */ }

      const totalShapAbs = Array.from(shapMap.values()).reduce((s, v) => s + Math.abs(v.shap_value), 0) || 1;

      // 找到当前实测值（用于计算相对偏差）
      const metricMap = new Map(processMetricValues.map(m => [m.field_code, m]));

      for (const pred of (predParsed.predictions || [])) {
        const shapEntry = shapMap.get(pred.field_code);
        const shapPct = shapEntry ? Math.abs(shapEntry.shap_value) / totalShapAbs * 100 : null;
        const shapDir = shapEntry
          ? (shapEntry.shap_value > 0 ? 'positive' : shapEntry.shap_value < 0 ? 'negative' : 'neutral')
          : 'neutral';

        // 相对于当前实测值的偏差
        const current = metricMap.get(pred.field_code)?.value_number ?? null;
        let relDevPct: number | null = null;
        if (current !== null && current !== 0 && pred.predicted_value !== undefined) {
          relDevPct = +((pred.predicted_value - current) / Math.abs(current) * 100).toFixed(1);
        }

        evidenceItems.push({
          field_code: pred.field_code,
          field_name_real: shapEntry?.feature_name || pred.field_name || pred.field_code,
          predicted_value: pred.predicted_value ?? null,
          unit: pred.unit ?? metricMap.get(pred.field_code)?.unit ?? null,
          shap_contribution_pct: shapPct !== null ? +shapPct.toFixed(1) : null,
          shap_direction: shapDir,
          confidence_interval_low: pred.interval_low ?? null,
          confidence_interval_high: pred.interval_high ?? null,
          relative_deviation_pct: relDevPct,
        });
      }
    } catch { /* 解析失败，证据块为空 */ }
  }

  // ── 2. 工艺参数时序趋势文本化 ──────────────────────────────────────────────
  const trendItems: TrendItem[] = processMetricValues.slice(0, 20).map(m => {
    const dev = m.setpoint_deviation_ratio;
    let trendText = '';
    if (dev !== undefined && dev !== null) {
      const absDev = Math.abs(dev * 100);
      if (absDev < 1) trendText = '当前值稳定在设定点附近（偏差 < 1%）';
      else if (absDev < 5) trendText = `偏离设定点 ${absDev.toFixed(1)}%（${dev > 0 ? '高于' : '低于'}设定，轻微偏离）`;
      else if (absDev < 10) trendText = `偏离设定点 ${absDev.toFixed(1)}%（${dev > 0 ? '超调' : '欠调'}，需关注）`;
      else trendText = `严重偏离设定点 ${absDev.toFixed(1)}%（${dev > 0 ? '明显过高' : '明显过低'}，建议立即处理）`;
    } else {
      trendText = '无设定点参考，无法计算偏差';
    }

    return {
      field_code: m.field_code,
      field_name_real: m.field_name || m.field_code,
      current_value: m.value_number ?? null,
      unit: m.unit ?? null,
      trend_text: trendText,
      deviation_from_setpoint_pct: m.setpoint_deviation_ratio !== null && m.setpoint_deviation_ratio !== undefined
        ? +(m.setpoint_deviation_ratio * 100).toFixed(1)
        : null,
    };
  });

  // ── 3. 真实原料名 ──────────────────────────────────────────────────────────
  const realMaterialNames = rawMaterials.map(rm => {
    const metrics = rm.metrics || [];
    const specParts = metrics.slice(0, 3).map(m =>
      `${m.field_name || ''}:${m.value_number ?? '-'}${m.unit ? m.unit : ''}`
    ).filter(s => s.length > 2);
    return {
      code: rm.material_type_code || '',
      real_name: rm.material_type_name || rm.material_type_code || '未知',
      spec_summary: specParts.join('，') || '无规格数据',
    };
  });

  // ── 4. 设备状态（cp_graph_nodes，含物理约束）────────────────────────────────
  const deviceStates: import('./local-context-builder').DeviceStateItem[] = [];
  try {
    const nodes = scopedGraph?.nodes ?? [];
    for (const n of nodes.slice(0, 20)) {  // 最多 20 个节点
      let constraintsSummary: string | null = null;
      if (n.physical_constraints_json) {
        try {
          const c = JSON.parse(n.physical_constraints_json) as Record<string, unknown>;
          const keys = Object.keys(c).slice(0, 3);
          constraintsSummary = keys.map(k => `${k}:${String(c[k]).slice(0, 20)}`).join(', ');
        } catch { /* 解析失败忽略 */ }
      }
      deviceStates.push({
        node_id: n.node_id,
        display_name: n.display_name,
        node_type: n.node_type,
        linked_field_code: n.linked_field_code ?? null,
        physical_constraints_summary: constraintsSummary,
        z_level: n.z ?? null,
      });
    }
  } catch { /* 图谱服务不可用时忽略 */ }

  // ── 5. SOP/HAZOP 文档片段（local_knowledge_docs + RAG 检索）──────────────────
  const hazopExcerpts: Array<{ title: string; doc_type: string; excerpt: string }> = [];
  try {
    const { localKnowledgeRepository } = require('../repositories/local-knowledge-repository') as typeof import('../repositories/local-knowledge-repository');
    // 取 hazop 和 sop 类型文档，截取前 300 字作为摘要
    const docs = localKnowledgeRepository.listDocs();
    const relevantDocs = docs
      .filter(d => ['hazop', 'sop', 'incident_review'].includes(d.doc_type))
      .slice(0, 3);
    for (const d of relevantDocs) {
      const full = localKnowledgeRepository.getDocByUuid(d.doc_uuid);
      if (full) {
        hazopExcerpts.push({
          title: full.title,
          doc_type: full.doc_type,
          excerpt: full.content_full.slice(0, 300),
        });
      }
    }
  } catch { /* 知识库不可用时忽略 */ }

  // ── 5.5 物质安全参考（图谱边介质 → substance_safety_props，本地不出网）──────────
  // 平台级恒真物性（LEL/UEL/闪点/自燃点/TLV），按介质别名归一匹配，给本地模型安全基线。
  // 仅本地路径调用（铁律：LocalContextPack 永不进脱敏管道/出网），故可携真实物质名。
  const substanceSafetyRefs: LocalContextPack['substance_safety_refs'] = [];
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const db = require('../main/database').getDatabase();
    const subs = db.prepare(
      `SELECT fluid, aliases_json, lel_vol_pct AS lel, uel_vol_pct AS uel,
              flash_point_c AS flash, autoignition_c AS autoign, tlv_ppm AS tlv, hazard_class
       FROM substance_safety_props WHERE enabled = 1`
    ).all() as Array<{ fluid: string; aliases_json: string | null; lel: number | null; uel: number | null; flash: number | null; autoign: number | null; tlv: number | null; hazard_class: string | null }>;
    if (subs.length > 0) {
      const { mediumContainsAlias } = require('../shared/substance-medium-match') as typeof import('../shared/substance-medium-match');
      const normKey = (s: string): string => s.toLowerCase().replace(/\s+/g, '');
      const aliasIndex = new Map<string, typeof subs[number]>();
      for (const s of subs) {
        aliasIndex.set(normKey(s.fluid), s);
        let aliases: string[] = [];
        try { const a = JSON.parse(s.aliases_json || '[]'); if (Array.isArray(a)) aliases = a; } catch { /* 损坏忽略 */ }
        for (const al of aliases) if (al) aliasIndex.set(normKey(String(al)), s);
      }
      const matchMedium = (medium: string): typeof subs[number] | null => {
        const k = normKey(medium);
        if (!k) return null;
        if (aliasIndex.has(k)) return aliasIndex.get(k)!;
        // Z1 ㊲：英文短别名按词边界（「LCO」不得命中 CO）
        for (const [ak, row] of aliasIndex) { if (ak.length >= 2 && mediumContainsAlias(k, ak)) return row; }
        return null;
      };
      const edges = (scopedGraph?.edges ?? [])
        .filter(edge => typeof edge.medium === 'string' && edge.medium.trim())
        .map(edge => ({ medium: edge.medium as string }));
      const seen = new Set<string>();
      for (const e of edges) {
        const m = matchMedium(e.medium);
        if (m && !seen.has(m.fluid)) {
          seen.add(m.fluid);
          substanceSafetyRefs.push({
            fluid: m.fluid, matched_medium: e.medium,
            lel_vol_pct: m.lel, uel_vol_pct: m.uel,
            flash_point_c: m.flash, autoignition_c: m.autoign,
            tlv_ppm: m.tlv, hazard_class: m.hazard_class,
          });
        }
      }
    }
  } catch { /* 安全属性库不可用时忽略 */ }

  // ── 6. 组装证据块文本（供直接注入 prompt）────────────────────────────────────
  const evidenceBlockLines: string[] = [];
  evidenceBlockLines.push('【本地专属·ML 预测证据块（含真实参数名与预测绝对值·不出网）】');

  if (evidenceItems.length > 0) {
    evidenceBlockLines.push('\n◆ XGBoost 预测 + SHAP 特征贡献（按贡献度降序，含置信区间）：');
    evidenceItems
      .sort((a, b) => (b.shap_contribution_pct ?? 0) - (a.shap_contribution_pct ?? 0))
      .slice(0, 12)
      .forEach((item, i) => {
        const valStr = item.predicted_value !== null
          ? `${item.predicted_value}${item.unit ? ' ' + item.unit : ''}`
          : '无预测值';
        const ciStr = (item.confidence_interval_low !== null && item.confidence_interval_high !== null)
          ? ` [${item.confidence_interval_low}~${item.confidence_interval_high}]`
          : '';
        const devStr = item.relative_deviation_pct !== null
          ? `，偏实测 ${item.relative_deviation_pct > 0 ? '+' : ''}${item.relative_deviation_pct}%`
          : '';
        const shapStr = item.shap_contribution_pct !== null
          ? `，SHAP贡献 ${item.shap_contribution_pct}%(${item.shap_direction === 'positive' ? '↑正' : item.shap_direction === 'negative' ? '↓负' : '─中'})`
          : '';
        evidenceBlockLines.push(`  ${i + 1}. ${item.field_name_real}：预测 ${valStr}${ciStr}${devStr}${shapStr}`);
      });
  }

  if (trendItems.length > 0) {
    evidenceBlockLines.push('\n◆ 关键工艺参数当前状态（含设定点偏差分析）：');
    trendItems.slice(0, 8).forEach(t => {
      const valStr = t.current_value !== null ? `${t.current_value}${t.unit ? ' ' + t.unit : ''}` : '无数据';
      evidenceBlockLines.push(`  · ${t.field_name_real}：当前值 ${valStr}，${t.trend_text}`);
    });
  }

  if (realMaterialNames.length > 0) {
    evidenceBlockLines.push('\n◆ 原料规格（真实品名·本地原始数据）：');
    realMaterialNames.forEach(rm => {
      evidenceBlockLines.push(`  · ${rm.real_name}：${rm.spec_summary}`);
    });
  }

  // 追加设备状态到证据块
  if (deviceStates.length > 0) {
    evidenceBlockLines.push('\n◆ 工艺图谱设备状态（本地原始·含物理约束）：');
    deviceStates.slice(0, 10).forEach(d => {
      const constraintsStr = d.physical_constraints_summary ? `，约束：${d.physical_constraints_summary}` : '';
      const zStr = d.z_level !== null ? `，高程 z=${d.z_level}m` : '';
      evidenceBlockLines.push(`  · ${d.display_name}（${d.node_type}）${constraintsStr}${zStr}`);
    });
  }

  // 追加 SOP/HAZOP 摘要
  if (hazopExcerpts.length > 0) {
    evidenceBlockLines.push('\n◆ 相关安全规程摘要（本地知识库·HAZOP/SOP）：');
    hazopExcerpts.forEach(h => {
      evidenceBlockLines.push(`  【${h.title}】${h.excerpt}…`);
    });
  }

  // 追加物质安全参考（平台级恒真物性，本地不出网）
  if (substanceSafetyRefs.length > 0) {
    evidenceBlockLines.push('\n◆ 介质安全属性参考（平台燃爆/毒性库·LEL/UEL/闪点/自燃点/TLV）：');
    substanceSafetyRefs.forEach(s => {
      const parts: string[] = [];
      if (s.lel_vol_pct != null && s.uel_vol_pct != null) parts.push(`爆炸极限 ${s.lel_vol_pct}~${s.uel_vol_pct} vol%`);
      if (s.flash_point_c != null) parts.push(`闪点 ${s.flash_point_c}℃`);
      if (s.autoignition_c != null) parts.push(`自燃点 ${s.autoignition_c}℃`);
      if (s.tlv_ppm != null) parts.push(`TLV ${s.tlv_ppm}ppm`);
      const hz = s.hazard_class ? `[${s.hazard_class}]` : '';
      evidenceBlockLines.push(`  · ${s.fluid}${hz}（介质「${s.matched_medium}」）：${parts.join('，') || '无数值'}`);
    });
  }

  const evidenceBlockText = evidenceBlockLines.join('\n');

  const trendBlockLines = trendItems.length > 0
    ? ['【当前工艺参数偏差概览】', ...trendItems.map(t =>
        `  · ${t.field_name_real}${t.deviation_from_setpoint_pct !== null ? '（偏设定点 ' + (t.deviation_from_setpoint_pct > 0 ? '+' : '') + t.deviation_from_setpoint_pct + '%）' : ''}：${t.trend_text}`
      )]
    : [];

  return {
    task_id: taskId,
    evidence_items: evidenceItems,
    trend_items: trendItems,
    real_material_names: realMaterialNames,
    device_states: deviceStates,
    hazop_excerpts: hazopExcerpts,
    substance_safety_refs: substanceSafetyRefs,
    evidence_block_text: evidenceBlockText,
    trend_block_text: trendBlockLines.join('\n'),
  };
}
