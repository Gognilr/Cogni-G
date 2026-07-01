import { TaskDetail } from '../shared/types';
import { TaskType } from '../shared/enums';
import { promptTemplateRepository } from '../repositories/prompt-template-repository';
import { taskRepository } from '../repositories/task-repository';
import { recommendationRepository } from '../repositories/recommendation-repository';
import { processRepository } from '../repositories/process-repository';
import { settingsRepository } from '../repositories/settings-repository';
import { PromptTemplateVersion, RenderedPromptMetadata } from '../shared/types';

export interface RenderedPrompt {
  rendered_text: string;
  rendered_hash: string;
  metadata: RenderedPromptMetadata;
  segments: {
    role_prompt: string;
    task_prompt: string;
    data_prompt: string;
    reasoning_prompt: string;
    output_prompt: string;
    extra_prompt: string | null;
  };
}

/**
 * P1-4：约束界值脱敏上下文。云端路径传入；本地路径不传（界值明文，数据不出机）。
 * transform(fieldCode, rawBound) → 脱敏后界值；返回 null 表示该字段约束应整条剔除
 * （P0 屏蔽字段 / 无干净线性映射），渲染时跳过该行——满足 spec §P1-4 验收②。
 */
export interface BoundDesensContext {
  transform: (fieldCode: string, rawValue: number) => number | null;
}

/** G9：RAG 双区块预取结果（由 external-model-call-service 异步获取后传入） */
export interface RagBlocks {
  plant_docs: string;      // 本厂资料证据（SOP/HAZOP/事故复盘等）
  industry_refs: string;   // 行业参考知识（手册/设计规范/标准等）
}

export class PromptRenderingService {
  renderTemplate(version: PromptTemplateVersion, taskDetail: TaskDetail, modelType?: string, desensitizedContext?: Record<string, unknown>, boundCtx?: BoundDesensContext, ragBlocks?: RagBlocks): RenderedPrompt {
    const context = this.buildRenderContext(taskDetail, modelType, desensitizedContext, boundCtx, ragBlocks);

    const segments = {
      role_prompt: this.renderSegment(version.role_prompt, context),
      task_prompt: this.renderSegment(version.task_prompt, context),
      data_prompt: this.renderSegment(version.data_prompt, context),
      reasoning_prompt: this.renderSegment(version.reasoning_prompt, context),
      output_prompt: this.renderSegment(version.output_prompt, context),
      extra_prompt: version.extra_prompt ? this.renderSegment(version.extra_prompt, context) : null,
    };

    const baseText = [
      segments.role_prompt,
      '',
      segments.task_prompt,
      '',
      segments.data_prompt,
      '',
      segments.reasoning_prompt,
      '',
      segments.output_prompt,
      segments.extra_prompt ? `\n${segments.extra_prompt}` : '',
    ].join('\n').trim();

    // P2-1: 每条建议必须声明 evidence_fields（依据字段集合），容错降级但鼓励声明
    const evidenceInstruction = `\n\n[P2-1 证据引用要求] 每条 recommendations 中必须新增 evidence_fields 字段（数组，1-6 项），声明支撑该建议的关键测点编码：\n` +
      `evidence_fields: [{field_code: "<字段编码>", direction: "high"|"low"|"trend", note: "<简短说明（可选）>"}]\n` +
      `若实在无法引用具体字段，可留空数组 evidence_fields: []，但请尽量声明依据。\n\n` +
      `[G9 知识引用要求] 若建议依据了「本厂资料证据」或「行业参考知识」区块中的内容，请在每条 recommendation 中新增可选字段：\n` +
      `citations: [{doc: "<文档标题或引用标注>", fragment: "<引用的关键片段（≤50字）>"}]\n` +
      `无知识文档可引时可省略 citations 字段。`;
    // P3-2：自检段——生成全部建议后对照 physical_constraints 逐条自查，将越界项列入 violations
    const selfCheckInstruction = `\n\n[P3-2 自检要求] 生成全部 recommendations 后，在 JSON 顶层新增：\n` +
      `"self_check": {\n` +
      `  "constraints_reviewed": true,\n` +
      `  "violations": [\n` +
      `    {"field_code": "<action_target_code>", "suggested_value": <数值>, "violated_constraint": "<所违反的约束区间描述>"}\n` +
      `  ],\n` +
      `  "notes": "<可选补充说明>"\n` +
      `}\n` +
      `请逐条对照 hard_constraints（physical_constraints 块）复查每条建议的推荐值是否在约束区间内。若全部合规，violations 填空数组 []；若发现越界，列出对应 field_code 与原因。此字段是信号而非自动驳回，专家将据此裁决。`;
    // i18n 阶段三：EN 模式下追加输出语言指令，保持 prompt 主体中文（化工调优质量）
    // 修复（P1-4 测试期发现）：ui_language 权威值存 app_settings（i18n setLang 写此表），
    // 原 getSetting() 读的是从未建表的 settings → 真机上 EN 指令从未触发（恒回退 zh），
    // 全新库上更会抛 "no such table: settings"。改用 get()（app_settings）。
    // B4 行业包·按工艺隔离的领域提示词段：由 task.process_code 解析
    // process_defs.prompt_domain_block，置于 prompt 最前给 LLM 行业领域框架。
    // 无回退到全局键（D4 定稿：软件未落地真实生产，无老单工艺装机需兼容）——
    // 命中即用、无则空。多工艺装机下各工艺领域块互不串味。
    const domainBlock = this._resolveDomainBlock(taskDetail.task.process_code ?? null);
    const framedBase = domainBlock ? `${domainBlock}\n\n${baseText}` : baseText;

    const uiLang = settingsRepository.get('ui_language') ?? 'zh';
    const renderedText = uiLang === 'en'
      ? `${framedBase}${evidenceInstruction}${selfCheckInstruction}\n\n[Language instruction] Please write all conclusions, recommendations, and reasoning in English. Field codes, chemical formulas, and numeric values should remain unchanged.`
      : `${framedBase}${evidenceInstruction}${selfCheckInstruction}`;

    const renderedHash = promptTemplateRepository.computeRenderedPromptHash(renderedText);

    const metadata = promptTemplateRepository.buildRenderedPromptMetadata({
      template_code: version.template_code,
      template_version_no: version.version_no,
      task_type: taskDetail.task.task_type,
      model_type: modelType,
    });

    return { rendered_text: renderedText, rendered_hash: renderedHash, metadata, segments };
  }

  renderPreview(version: PromptTemplateVersion, taskType: TaskType): string {
    const context = this.buildPreviewContext(taskType);
    const segments = {
      role_prompt: this.renderSegment(version.role_prompt, context),
      task_prompt: this.renderSegment(version.task_prompt, context),
      data_prompt: this.renderSegment(version.data_prompt, context),
      reasoning_prompt: this.renderSegment(version.reasoning_prompt, context),
      output_prompt: this.renderSegment(version.output_prompt, context),
      extra_prompt: version.extra_prompt ? this.renderSegment(version.extra_prompt, context) : null,
    };

    return [
      segments.role_prompt,
      '',
      segments.task_prompt,
      '',
      segments.data_prompt,
      '',
      segments.reasoning_prompt,
      '',
      segments.output_prompt,
      segments.extra_prompt ? `\n${segments.extra_prompt}` : '',
    ].join('\n').trim();
  }

  private buildRenderContext(taskDetail: TaskDetail, modelType?: string, desensitizedContext?: Record<string, unknown>, boundCtx?: BoundDesensContext, ragBlocks?: RagBlocks): Record<string, string> {
    const task = taskDetail.task;

    const contextData = desensitizedContext ?? this.buildInputContext(taskDetail);

    // 从规则中心和经验中心读取真实数据，并按当前任务类型 + 装置区/工段精确匹配
    const knowledgeContext = this.buildKnowledgeContextFromDB(taskDetail);

    const securityContext = {
      outbound_permission: task.outbound_permission,
      confidentiality: task.confidentiality_level,
      desensitized: !!desensitizedContext,
    };

    const analysisOptions = {
      model_type: modelType || 'default',
      include_stage_results: true,
      include_product_results: true,
    };

    // P2-T4 CBR：注入相似历史案例（{{similar_cases}} 占位符）
    let similarCasesText = '（无相似历史案例）';
    let similar: Array<{ task_id: number; task_name: string; task_code: string; similarity: number; goal_summary?: string }> = [];
    try {
      similar = taskRepository.findSimilarArchivedTasks(task.id, 3);
      if (similar.length > 0) {
        similarCasesText = similar.map((c, i) =>
          `[${i + 1}] ${c.task_name}（${c.task_code}，相似度 ${c.similarity}）\n    任务目标：${c.goal_summary || '—'}`
        ).join('\n');
      }
    } catch { /* 检索失败不阻断主流程 */ }

    // P2-T8 Few-Shot：从相似案例中提取历史驳回教训（{{rejection_history}} 占位符）
    let rejectionHistoryText = '（无历史驳回教训）';
    try {
      if (similar.length > 0) {
        const similarTaskIds = similar.map(c => c.task_id);
        const rejectedRecs = recommendationRepository.getRejectedRecommendationsForTasks(similarTaskIds, 10);
        if (rejectedRecs.length > 0) {
          rejectionHistoryText = rejectedRecs.slice(0, 3).map((r, i) => {
            let tagsStr = '—';
            try {
              const tagArr = JSON.parse(r.rejection_tags_json || '[]');
              if (Array.isArray(tagArr)) {
                // 兼容两种格式：字符串数组 ["material.quality"] 或对象数组 [{id, label}]
                tagsStr = tagArr.map((t: unknown) =>
                  typeof t === 'string' ? t : (t as { label?: string; id?: string }).label || (t as { id?: string }).id || ''
                ).filter(Boolean).join('、') || '—';
              }
            } catch { /* skip */ }
            const lines: string[] = [
              `[${i + 1}] 任务「${r.task_name}」（${r.task_code}）`,
              `    操作目标：${r.action_target_name || '—'}（${r.goal_text || '—'}）`,
              `    驳回原因：${tagsStr}`,
            ];
            if (r.expert_feedback_note) {
              lines.push(`    专家备注：${r.expert_feedback_note}`);
            }
            return lines.join('\n');
          }).join('\n\n');
        }
      }
    } catch { /* 查询失败不阻断主流程 */ }

    // G3 + P1-4: 物理安全槽位约束注入（{{physical_constraints}} 占位符）
    // 读取当前任务所有工艺参数的 safe_range_min/max，生成强制性约束指令注入 System Prompt。
    // ── P1-4 约束前置披露 ──
    //   ① 云端路径（boundCtx 非空）：界值按字段值同一线性变换脱敏（与脱敏值同坐标系，
    //      不再泄露真实量级）；transform 返回 null 的字段（P0 屏蔽/无干净映射）整条剔除。
    //   ② 本地路径（boundCtx 为空）：界值明文（数据不出机，与现状一致）。
    //   ③ 追加 G1-G5 全局通用守则（相对量/百分比，无绝对界值，无泄漏）。
    let physicalConstraintsText = '（当前任务无已配置的物理安全约束）';
    try {
      const cloud = !!boundCtx;
      // 界值脱敏/剔除：返回 { lo, hi, dropped }
      const mapBound = (fc: string, raw: number | null): { v: number | null; drop: boolean } => {
        if (raw === null) return { v: null, drop: false };
        if (!cloud) return { v: raw, drop: false };
        const t = boundCtx!.transform(fc, raw);
        return t === null ? { v: null, drop: true } : { v: t, drop: false };
      };
      const constraintLines: string[] = [];
      // getFieldSafeRange 已内置 industrial_limits 兜底（见 process-repository.ts）
      const pmvFields = (taskDetail.process_metric_values ?? []).filter(m => m.is_external_send);
      for (const pmv of pmvFields) {
        const fc = pmv.field_code;
        if (!fc) continue;
        const sr = processRepository.getFieldSafeRange(fc);
        if (sr.safe_range_min === null && sr.safe_range_max === null) continue;
        const loR = mapBound(fc, sr.safe_range_min);
        const hiR = mapBound(fc, sr.safe_range_max);
        // 云端：任一界值因屏蔽被剔除 → 整条约束剔除（界值泄露量级，spec §P1-4 验收②）
        if (loR.drop || hiR.drop) continue;
        const lo = loR.v !== null ? String(loR.v) : '-∞';
        const hi = hiR.v !== null ? String(hiR.v) : '+∞';
        constraintLines.push(`  - ${pmv.field_name ?? fc}（${fc}）推荐值必须在 [${lo}, ${hi}] 区间内`);
      }

      // 源③：G1-G5 全局通用元规则（相对/百分比守则，无绝对界值 → 无泄漏，云端本地一致披露）
      const globalRuleLines: string[] = [];
      try {
        const gdb = require('../main/database').getDatabase();
        const grows = gdb.prepare(
          "SELECT rule_name FROM constraint_rules WHERE target_scope_type = 'global' AND enabled = 1 ORDER BY priority_level DESC, rule_code ASC"
        ).all() as Array<{ rule_name: string }>;
        for (const g of grows) if (g.rule_name) globalRuleLines.push(`  - ${g.rule_name}`);
      } catch { /* 全局规则查询失败忽略 */ }

      const parts: string[] = [];
      if (constraintLines.length > 0) {
        parts.push('以下参数的推荐值受' + (cloud ? '安全阈值（已随数据同步脱敏，区间相对关系保留）' : '物理安全阈值') +
          '限制，超出区间的推荐值将被系统自动截断并标记为异常：\n' + constraintLines.join('\n'));
      }
      if (globalRuleLines.length > 0) {
        parts.push('通用安全守则（建议不得违反）：\n' + globalRuleLines.join('\n'));
      }
      if (parts.length > 0) {
        physicalConstraintsText = '【系统安全约束指令 — 强制执行】\n' + parts.join('\n\n');
      }
    } catch { /* 查询失败不阻断主流程 */ }

    // Phase 5.4 GraphRAG：构建工艺图谱上下文（{{process_graph}} 占位符）
    // 同时触发质量守恒 + 液压头物理验证，违规写入审计日志
    let processGraphText = '（工艺图谱为空，尚未在"工艺图谱"页面配置节点）';
    try {
      const { graphRagService } = require('./graph-rag-service') as typeof import('./graph-rag-service');
      processGraphText = graphRagService.buildProcessGraphContext(task.id);
    } catch { /* 图谱服务异常不阻断主流程 */ }

    return {
      task: JSON.stringify({
        task_code: task.task_code,
        task_name: task.task_name,
        task_type: task.task_type,
        target_summary: task.target_summary,
        constraint_summary: task.constraint_summary || '',
      }, null, 2),
      input_context: JSON.stringify(contextData, null, 2),
      knowledge_context: JSON.stringify(knowledgeContext, null, 2),
      security_context: JSON.stringify(securityContext, null, 2),
      analysis_options: JSON.stringify(analysisOptions, null, 2),
      similar_cases: similarCasesText,
      rejection_history: rejectionHistoryText,
      physical_constraints: physicalConstraintsText,
      process_graph: processGraphText,
      candidate_space: this._buildCandidateSpaceText(taskDetail, boundCtx),
      // Phase 8 Stage 3 · 8.10 Few-Shot 范例银行（P5-2 升级为余弦相似度检索）
      // 仅在本地 LLM 路径（provider_type=local）注入，云端路径为空字符串保持现状
      few_shot_examples: this._buildFewShotBlock(task.task_type, task.id),
      // G9：本厂资料证据区块（plant_doc 类文档 RAG 检索结果）
      plant_doc_evidence: ragBlocks?.plant_docs ?? '（暂无本厂资料知识库文档，或 RAG 服务未就绪）',
      // G9：行业参考知识区块（industry_ref 类文档 RAG 检索结果）
      industry_ref_knowledge: ragBlocks?.industry_refs ?? '（暂无行业参考文献，或 RAG 服务未就绪）',
    };
  }

  /**
   * Phase 8 Stage 3 · 8.10 Few-Shot 范例银行注入（P5-2 升级）。
   * P5-2：优先按余弦相似度检索；pool 空或最高相似度<0.3 时回退任务类型+时间排序。
   * 云端路径返回空字符串，不改变现有行为（GD-6 零回归）。
   */
  /**
   * B4：按工艺解析领域提示词块（process_defs.prompt_domain_block）。
   * processCode 为 null（未分类任务）或查不到 → 返回空串（无回退到全局键）。
   */
  private _resolveDomainBlock(processCode: string | null): string {
    if (!processCode) return '';
    try {
      const db = require('../main/database').getDatabase();
      const row = db.prepare('SELECT prompt_domain_block FROM process_defs WHERE process_code = ?').get(processCode) as { prompt_domain_block: string | null } | undefined;
      return (row?.prompt_domain_block || '').trim();
    } catch {
      return '';
    }
  }

  private _buildFewShotBlock(taskType: string, taskId?: number): string {
    try {
      const { fewShotBankService } = require('./few-shot-bank-service') as typeof import('./few-shot-bank-service');
      const block = fewShotBankService.retrieve(taskType, 3, taskId);
      return block.block_text; // 无验证示例时返回空字符串，不影响 prompt 结构
    } catch {
      return '';
    }
  }

  /**
   * ADV-3: 候选值约束空间注入。
   * 计算每个可调参数的"安全候选槽位" = 工艺设计安全范围 ∩ industrial_limits 物理极值。
   * 向 LLM 注入强制性候选空间指令，减少推荐值超出物理安全区间的幻觉。
   */
  private _buildCandidateSpaceText(taskDetail: TaskDetail, boundCtx?: BoundDesensContext): string {
    try {
      const { industrialLimitsRepository } = require('../repositories/industrial-limits-repository') as typeof import('../repositories/industrial-limits-repository');
      const allLimitsRaw = industrialLimitsRepository.listAllLimits() as Array<{ param_code: string; param_name?: string; min_value: number | null; max_value: number | null; unit?: string; enabled?: number }>;
      // 问题#9：禁用的极值视同未配置，不进入候选空间约束
      const allLimits = (allLimitsRaw || []).filter((l) => l.enabled !== 0);
      if (!allLimits || allLimits.length === 0) {
        return '（工业极值表（industrial_limits）暂未配置，候选空间约束不启用）';
      }
      const limitsMap = new Map<string, typeof allLimits[0]>();
      for (const lim of allLimits) limitsMap.set(lim.param_code, lim);

      // 从任务的工艺指标值获取 field_code（直接用 taskDetail.process_metric_values，不依赖 context_data）
      const pmvList: Array<{ field_code: string; field_name?: string; actual_value?: number | null; unit?: string }> = [];
      for (const pmv of (taskDetail.process_metric_values ?? [])) {
        if (pmv.field_code && pmv.is_external_send) {
          pmvList.push({ field_code: pmv.field_code, field_name: pmv.field_name, actual_value: pmv.actual_value, unit: pmv.unit ?? undefined });
        }
      }

      const lines: string[] = [];
      for (const pmv of pmvList) {
        const fc = pmv.field_code;
        const lim = limitsMap.get(fc);
        if (!lim) continue; // 无对应工业极值则跳过

        // 工程设计范围
        const sr = processRepository.getFieldSafeRange(fc);
        const designMin = sr?.safe_range_min ?? null;
        const designMax = sr?.safe_range_max ?? null;

        // 候选空间 = 取更严格的边界
        let lo = designMin !== null && lim.min_value !== null
          ? Math.max(designMin, lim.min_value)
          : (designMin ?? lim.min_value);
        let hi = designMax !== null && lim.max_value !== null
          ? Math.min(designMax, lim.max_value)
          : (designMax ?? lim.max_value);

        // P1-4：云端路径界值按字段值同一变换脱敏；transform 返回 null（P0/无映射）→ 整条剔除。
        // ⚠ 必须在矛盾检测之前完成变换：脱敏前用原始 lo/hi 判 lo>hi 矛盾，避免脱敏空间符号误判。
        const rawConflict = lo !== null && hi !== null && lo > hi;
        if (boundCtx) {
          if (lo !== null) { const t = boundCtx.transform(fc, lo); if (t === null) continue; lo = t; }
          if (hi !== null) { const t = boundCtx.transform(fc, hi); if (t === null) continue; hi = t; }
        }

        const loStr = lo !== null ? String(lo) : '−∞';
        const hiStr = hi !== null ? String(hi) : '+∞';
        const fieldLabel = pmv.field_name ?? fc;
        const warning = rawConflict ? '⚠ 设计范围与工业极值矛盾' : '';
        lines.push(`  - ${fieldLabel}（${fc}）候选值槽位: [${loStr}, ${hiStr}]${warning ? ' (' + warning + ')' : ''}`);
      }

      if (lines.length === 0) {
        return '（当前任务工艺参数与工业极值表无交叉条目，候选空间约束不启用）';
      }

      return '【候选值安全槽位 — 强制要求】\n' +
        '以下参数的推荐值必须严格落在候选槽位内（工艺设计范围 ∩ 工业物理极值）：\n' +
        lines.join('\n') + '\n' +
        '注意：输出超出任何槽位的推荐值将被系统自动截断，请勿生成槽位范围以外的调整建议。';
    } catch {
      return '（候选空间计算失败，约束不启用）';
    }
  }

  private buildPreviewContext(taskType: TaskType): Record<string, string> {
    const taskTypeLabels: Record<string, string> = {
      target_achievement: '目标成品达成',
      current_optimization: '当前生产优化',
      raw_material_reverse: '原料反推',
      process_reverse: '工艺反推',
      review_diagnosis: '复盘诊断',
    };

    const sampleInput = {
      task_code: 'AT-20260516-XXXXXXXX',
      task_name: '示例任务',
      task_type: taskType,
      target_summary: '（示例目标描述）',
      constraint_summary: '（示例约束描述）',
      raw_materials: [{ type: '原料A', code: 'RM001', batch: 'BATCH001' }],
      raw_material_metrics: [{ field: '指标1', code: 'M001', value: 85.5, unit: '%' }],
      process_metrics: [{ field: '温度', code: 'T001', setpoint: 120, actual: 118.5, average: 119.2, max: 122, min: 117, unit: '°C' }],
      stage_results: [{ result: '阶段产出率', code: 'SR001', current: 92.3, target: 95.0, deviation: -2.7, unit: '%' }],
      product_results: [{ field: '成品纯度', code: 'PR001', current: 98.2, target: 99.0, unit: '%' }],
    };

    return {
      task: JSON.stringify({
        task_code: 'AT-20260516-XXXXXXXX',
        task_name: '示例任务',
        task_type: taskType,
        target_summary: '（示例目标描述）',
        constraint_summary: '（示例约束描述）',
      }, null, 2),
      input_context: JSON.stringify(sampleInput, null, 2),
      knowledge_context: JSON.stringify({
        rules: '（示例规则约束摘要）',
        experiences: '（示例专家经验摘要）',
      }, null, 2),
      security_context: JSON.stringify({
        outbound_permission: true,
        confidentiality: 'normal',
        desensitized: true,
      }, null, 2),
      analysis_options: JSON.stringify({
        model_type: 'default',
        include_stage_results: true,
        include_product_results: true,
      }, null, 2),
      // P2-T8：预览占位（正式渲染时由 CBR 驳回记录填充）
      rejection_history: '[1] 任务「示例历史任务」（AT-EXAMPLE）\n    操作目标：进料量（提升产品收率）\n    驳回原因：设备产能受限\n\n[2] 任务「示例历史任务 2」（AT-EXAMPLE2）\n    操作目标：反应温度（优化选择性）\n    驳回原因：操作安全风险过高',
      // G3：预览占位（正式渲染时由 process_metric_definitions 安全范围填充）
      physical_constraints: '【系统安全约束指令 — 强制执行】\n以下参数的推荐值受物理安全阈值限制：\n  - 反应温度（示例 T001）推荐值必须在 [120.0, 200.0] 区间内\n  - 进料流量（示例 F002）推荐值必须在 [0.5, 10.0] 区间内',
      // Phase 5.4：预览占位（正式渲染时由 GraphRagService 填充真实工艺图谱）
      process_graph: 'process_graph:\n  nodes:\n    - id: "node-001"\n      name: "进料预热器"\n      type: "heat-exchanger"\n      z_level: 10.0\n    - id: "node-002"\n      name: "主反应器"\n      type: "reactor"\n      z_level: 5.0\n  edges:\n    - from: "进料预热器"\n      to: "主反应器"\n      type: "material"\n      flow: "120.5 kg/h"',
      // ADV-3：预览占位（正式渲染时由 _buildCandidateSpaceText 计算工艺设计范围∩工业极值）
      candidate_space: '【候选值安全槽位 — 强制要求】\n以下参数的推荐值必须严格落在候选槽位内：\n  - 反应温度（T001）候选值槽位: [130.0, 195.0]\n  - 进料流量（F002）候选值槽位: [0.8, 9.0]\n注意：输出超出任何槽位的推荐值将被系统自动截断。',
    };
  }

  private buildInputContext(taskDetail: TaskDetail): Record<string, unknown> {
    return {
      task_code: taskDetail.task.task_code,
      task_name: taskDetail.task.task_name,
      task_type: taskDetail.task.task_type,
      target_summary: taskDetail.task.target_summary,
      constraint_summary: taskDetail.task.constraint_summary || '无',
      confidentiality_level: taskDetail.task.confidentiality_level,
      raw_materials: taskDetail.raw_materials.map(m => ({
        type: m.material_type_name,
        code: m.material_type_code,
        batch: m.material_batch_code || '-',
      })),
      raw_material_metrics: taskDetail.raw_material_metrics
        .filter(m => m.is_external_send)
        .map(m => ({ field: m.field_name, code: m.field_code, value: m.value_number ?? m.value_text ?? '-', unit: m.unit || '' })),
      process_metrics: taskDetail.process_metric_values
        .filter(m => m.is_external_send)
        .map(m => ({
          field: m.field_name,
          code: m.field_code,
          setpoint: m.setpoint_value ?? '-',
          actual: m.actual_value ?? '-',
          average: m.average_value ?? '-',
          max: m.max_value ?? '-',
          min: m.min_value ?? '-',
          unit: m.unit || '',
        })),
      stage_results: taskDetail.stage_result_values.map(r => ({
        result: r.result_name,
        code: r.result_code,
        current: r.current_value_number ?? r.current_value_text ?? '-',
        target: r.target_value_number ?? r.target_value_text ?? '-',
        deviation: r.deviation_value ?? '-',
        unit: r.unit || '',
      })),
      product_results: taskDetail.product_result_values.map(p => ({
        field: p.field_name,
        code: p.field_code,
        current: p.current_value_number ?? p.current_value_text ?? '-',
        target: p.target_value_number ?? p.target_value_text ?? '-',
        unit: p.unit || '',
      })),
    };
  }

  /**
   * 从 constraint_rules / expert_experiences 表读取已启用数据，
   * 并按当前任务的 task_type、装置区、工段、单元代码做精确相关性匹配。
   *
   * 专家经验优先级：
   *   3分 applicable_goal_type = task_type（类型精确匹配）
   *   1分 applicable_goal_type IS NULL（通用，不限任务类型）
   *   -∞  applicable_goal_type = 其他类型（直接排除）
   * 附加加分：applicable_area/stage/unit_code 与当前任务中的代码吻合各+2分
   *
   * 约束规则无任务类型字段，全取已启用规则按优先级+任务字段相关性排序。
   */
  private buildKnowledgeContextFromDB(taskDetail: TaskDetail): { rules: string; experiences: string; task_constraint_note: string } {
    const task = taskDetail.task;
    let rulesText = '无已启用的约束规则';
    let expText = '无已启用的专家经验';

    try {
      const { ruleRepository } = require('../repositories/rule-repository');

      // ── 构建任务中实际存在的区/工段/单元/字段代码集合 ──
      const taskAreaCodes = new Set(taskDetail.device_areas.map((a: { area_code: string }) => a.area_code));
      const taskStageCodes = new Set((taskDetail.process_stages || []).map((s: { stage_code: string }) => s.stage_code));
      const taskUnitCodes = new Set((taskDetail.process_units || []).map((u: { unit_code: string }) => u.unit_code));
      const taskFieldCodes = new Set((taskDetail.process_metric_values || []).map((m: { field_code: string }) => m.field_code));

      // ── 约束规则：全取已启用，按「命中任务字段」优先，再按优先级排序，最多30条 ──
      const allRules: Array<{
        priority_level: string; rule_type: string; rule_name: string;
        rule_description: string | null; trigger_expression: string;
        hit_action: string; lower_bound: number | null; upper_bound: number | null;
        target_scope_type: string; target_scope_code: string;
      }> = ruleRepository.listConstraintRules({ enabled: true });

      if (allRules.length > 0) {
        const priorityScore: Record<string, number> = { high: 10, medium: 5, low: 1 };
        const scored = allRules.map(r => {
          // 若规则的 target_scope_code 与任务中的区/工段/单元/字段吻合则加分
          const inTask = taskAreaCodes.has(r.target_scope_code)
            || taskStageCodes.has(r.target_scope_code)
            || taskUnitCodes.has(r.target_scope_code)
            || taskFieldCodes.has(r.target_scope_code);
          return { r, score: (priorityScore[r.priority_level] ?? 1) + (inTask ? 20 : 0) };
        });
        scored.sort((a, b) => b.score - a.score);
        rulesText = scored.slice(0, 30).map(({ r }) => {
          const bound = (r.lower_bound !== null || r.upper_bound !== null)
            ? ` [${r.lower_bound ?? '-∞'}, ${r.upper_bound ?? '+∞'}]`
            : '';
          const desc = r.rule_description || r.trigger_expression || '';
          return `[${r.priority_level}|${r.rule_type}] ${r.target_scope_code}: ${desc}${bound} → ${r.hit_action}`;
        }).join('\n');
      }

      // ── 专家经验：按任务类型 + 装置/工段/单元精确相关性评分，排除无关类型 ──
      const allExps: Array<{
        experience_type: string; experience_title: string;
        applicable_goal_type: string | null;
        applicable_area_code: string | null;
        applicable_stage_code: string | null;
        applicable_unit_code: string | null;
        recommended_action: string; forbidden_action: string | null;
        trigger_condition: string | null; experience_body: string;
        owner_expert_name: string;
      }> = ruleRepository.listExpertExperiences({ enabled: true });

      if (allExps.length > 0) {
        const taskType = task.task_type;
        const scoredExps = allExps
          .map(e => {
            let score = 0;
            // 任务类型匹配（核心过滤）
            if (e.applicable_goal_type === null) {
              score += 1; // 通用经验，不限任务类型
            } else if (e.applicable_goal_type === taskType) {
              score += 3; // 精确匹配当前任务类型
            } else {
              return null; // 其他任务类型，直接排除
            }
            // 位置维度加分：与任务实际存在的代码吻合
            if (e.applicable_area_code && taskAreaCodes.has(e.applicable_area_code)) score += 2;
            if (e.applicable_stage_code && taskStageCodes.has(e.applicable_stage_code)) score += 2;
            if (e.applicable_unit_code && taskUnitCodes.has(e.applicable_unit_code)) score += 2;
            return { e, score };
          })
          .filter((x): x is { e: typeof allExps[0]; score: number } => x !== null)
          .sort((a, b) => b.score - a.score)
          .slice(0, 20); // 最多20条，已按相关性排序

        if (scoredExps.length > 0) {
          expText = scoredExps.map(({ e, score }) => {
            const scopeTag = [
              e.applicable_goal_type ? `任务类型:${e.applicable_goal_type}` : '通用',
              e.applicable_area_code ? `区:${e.applicable_area_code}` : '',
              e.applicable_stage_code ? `段:${e.applicable_stage_code}` : '',
              e.applicable_unit_code ? `单元:${e.applicable_unit_code}` : '',
            ].filter(Boolean).join('|');
            const trigger = e.trigger_condition ? `触发: ${e.trigger_condition}\n  ` : '';
            const forbidden = e.forbidden_action ? `\n  禁止: ${e.forbidden_action}` : '';
            const body = e.experience_body ? `\n  详细: ${e.experience_body.slice(0, 200)}` : '';
            return `[${e.experience_type}|相关度${score}分|${scopeTag}] 《${e.experience_title}》(${e.owner_expert_name})\n  ${trigger}推荐: ${e.recommended_action}${forbidden}${body}`;
          }).join('\n\n');
        } else {
          expText = `无与任务类型「${taskType}」匹配的专家经验`;
        }
      }
    } catch (_err) {
      // 查询失败时退化为任务字段文本，不阻断调用
      rulesText = task.constraint_summary || '无特定规则约束';
      expText = task.expert_note || '无相关专家经验';
    }

    return {
      rules: rulesText,
      experiences: expText,
      task_constraint_note: task.constraint_summary || '', // 任务级补充说明保留
    };
  }

  private renderSegment(template: string, context: Record<string, string>): string {
    let result = template;
    for (const [key, value] of Object.entries(context)) {
      const placeholder = `{{${key}}}`;
      result = result.replaceAll(placeholder, value);
    }
    return result;
  }
}

export const promptRenderingService = new PromptRenderingService();