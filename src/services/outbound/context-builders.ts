/**
 * W2-3 拆分自 external-model-call-service.ts：外发上下文构建簇（2026-07-02 逐字搬运）。
 * 职责：六层输入上下文、知识上下文、分析选项/安全上下文/分析提示、重采样建议、
 * ML 上下文块构建，以及 G9 知识包 RAG 双块预取（fail-open）。纯构建函数，无服务状态。
 */
import { TaskType } from '../../shared/enums';
import { taskRepository } from '../../repositories/task-repository';
import { processRepository } from '../../repositories/process-repository';
import { mlBridgeService } from '../ml-bridge-service';

export function buildInputContext(taskDetail: ReturnType<typeof processRepository.getTaskDetail>): Record<string, unknown> {
    if (!taskDetail) return {};
    return {
      task_code: taskDetail.task.task_code,
      task_name: taskDetail.task.task_name,
      task_type: taskDetail.task.task_type,
      target_summary: taskDetail.task.target_summary,
      constraint_summary: taskDetail.task.constraint_summary,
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

export function buildKnowledgeContext(
    task: ReturnType<typeof taskRepository.getTaskById>,
    taskDetail?: ReturnType<typeof processRepository.getTaskDetail>,
  ): Record<string, unknown> {
    if (!task) return {};
    try {
      const { ruleRepository } = require('../../repositories/rule-repository');

      // 构建任务代码集合，用于规则相关性判断
      const areaCodes = new Set((taskDetail?.device_areas || []).map((a: { area_code: string }) => a.area_code));
      const stageCodes = new Set((taskDetail?.process_stages || []).map((s: { stage_code: string }) => s.stage_code));
      const unitCodes = new Set((taskDetail?.process_units || []).map((u: { unit_code: string }) => u.unit_code));
      const fieldCodes = new Set([
        ...(taskDetail?.raw_material_metrics || []).map(m => m.field_code),
        ...(taskDetail?.process_metric_values || []).map(m => m.field_code),
        ...(taskDetail?.stage_result_values || []).map(m => m.result_code),
        ...(taskDetail?.product_result_values || []).map(m => m.field_code),
      ]);

      // 与提示词知识段的既有 P2-A 口径一致：平台安全网保留，其余仅取任务实际作用域。
      // 单靠相关性排序会把另一工艺的字段规则塞进在线请求，引发策略未覆盖阻断。
      const allRules: Array<Record<string, unknown>> = ruleRepository.listConstraintRules({ enabled: true })
        .filter((r: Record<string, unknown>) => {
          const scope = String(r['target_scope_code'] || '');
          return r['target_scope_type'] === 'global' || scope === '*'
            || areaCodes.has(scope) || stageCodes.has(scope) || unitCodes.has(scope) || fieldCodes.has(scope);
        });
      const allExps: Array<Record<string, unknown>> = ruleRepository.listExpertExperiences({ enabled: true, process_code: task.process_code ?? null });
      const excludedUnscopedExperienceCount = ruleRepository.countUnscopedManualExperiences({ enabled: true });

      // 规则：优先命中当前任务字段的规则
      const priorityScore: Record<string, number> = { high: 10, medium: 5, low: 1 };
      const scoredRules = allRules
        .map(r => {
          const scopeCode = String(r['target_scope_code'] || '');
          const inTask = areaCodes.has(scopeCode) || stageCodes.has(scopeCode) || unitCodes.has(scopeCode) || fieldCodes.has(scopeCode);
          return { r, score: (priorityScore[String(r['priority_level'])] ?? 1) + (inTask ? 20 : 0) };
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, 20);

      // 经验：过滤与当前任务类型匹配的经验（applicable_goal_type = task_type 或 null）
      const taskType = task.task_type;
      const matchedExps = allExps
        .map(e => {
          const goalType = e['applicable_goal_type'] as string | null;
          if (goalType !== null && goalType !== taskType) return null;
          let score = goalType === taskType ? 3 : 1;
          if (e['applicable_area_code'] && areaCodes.has(String(e['applicable_area_code']))) score += 2;
          if (e['applicable_stage_code'] && stageCodes.has(String(e['applicable_stage_code']))) score += 2;
          if (e['applicable_unit_code'] && unitCodes.has(String(e['applicable_unit_code']))) score += 2;
          return { e, score };
        })
        .filter((x): x is { e: Record<string, unknown>; score: number } => x !== null)
        .sort((a, b) => b.score - a.score)
        .slice(0, 15);

      return {
        task_constraint_note: task.constraint_summary || '',
        matched_rules: scoredRules.map(({ r }) => ({
          type: r['rule_type'], priority: r['priority_level'],
          scope: r['target_scope_code'],
          description: r['rule_description'] || r['trigger_expression'],
          action: r['hit_action'],
        })),
        matched_experiences: matchedExps.map(({ e }) => ({
          type: e['experience_type'], title: e['experience_title'],
          goal_type: e['applicable_goal_type'],
          recommended: e['recommended_action'],
          forbidden: e['forbidden_action'] || null,
        })),
        total_active_rules: allRules.length,
        total_active_experiences: allExps.length,
        matched_experience_count: matchedExps.length,
        excluded_unscoped_experience_count: excludedUnscopedExperienceCount,
        experience_scope_note: `因未指定适用范围排除了 ${excludedUnscopedExperienceCount} 条手工经验。`,
      };
    } catch {
      return { constraint_summary: task.constraint_summary || '', expert_note: task.expert_note || '' };
    }
  }

export function buildAnalysisOptions(taskType: TaskType): Record<string, unknown> {
    return {
      task_type: taskType,
      include_stage_results: true,
      include_product_results: true,
      include_predicted_results: true,
      include_risk_analysis: true,
      include_explanations: true,
    };
  }

export function buildSecurityContext(task: ReturnType<typeof taskRepository.getTaskById>): Record<string, unknown> {
    if (!task) return {};
    return {
      outbound_permission: task.outbound_permission,
      confidentiality_level: task.confidentiality_level,
      desensitized: true,
    };
  }

  /**
   * 构造"分析提示"块，让大模型显式利用上下文中已携带的时滞配置与数据质量元数据，
   * 以及新增的无量纲偏差比字段（target_deviation_ratio / setpoint_deviation_ratio）。
   *
   * 设计依据（化工质量预测方法论）：
   *   1. 上游工况事件对下游成品的影响存在传递时延（停留时间），不能按同一时刻直接归因；
   *   2. 人工录入数据存在质量差异，应按 data_quality 标记调整对异常值的信任度；
   *   3. 无量纲偏差比保留了相对偏离信息，比脱敏后的绝对数值更能反映"偏了多少"。
   *
   * 仅在对应数据存在时输出相应条目；全部为空时返回空字符串（不污染 prompt）。
   */
export function buildAnalysisHints(pkg: Record<string, unknown>): string {
    const hints: string[] = [];

    // 0. 语义摘要：引导模型优先据自然语言摘要快速定位异常（报告 §5.1 TabLLM）
    const semantic = pkg.semantic_summary;
    if (Array.isArray(semantic) && semantic.length > 0) {
      hints.push(
        '- 关键信号摘要：上下文 semantic_summary 已用自然语言概括了本批次的关键异常信号' +
        '（CPK 退化、参数趋势、超限时长、数据质量、工况事件）。请优先据此快速定位问题，再结合明细数据深入分析。'
      );
    }

    // 1. 时滞配置：提示模型按传递时延对齐因果，而非同一时刻直接归因
    const lagConfig = pkg.lag_config;
    if (Array.isArray(lagConfig) && lagConfig.length > 0) {
      hints.push(
        '- 时间传递时延：上下文 lag_config 给出了上游工艺参数对下游质量指标的影响时延区间，' +
        '其中 lag_min_minutes / lag_max_minutes 为数值化的时延边界（分钟）、aggregation 为该窗口内的聚合方式。' +
        '分析参数波动或工况事件对成品质量的影响时，请按 [lag_min_minutes, lag_max_minutes] 区间在时间轴上对齐因果，' +
        '不要将同一时刻的波动与质量结果直接对应；若某因果关系所需的时延窗口缺乏对应数据，请勿给出强因果结论。'
      );
    }

    // 2. 数据质量：提示模型按质量标记调整对异常值的信任度
    const dq = pkg.data_quality as { overall_score?: number; flags?: unknown[] } | undefined;
    if (dq && Array.isArray(dq.flags) && dq.flags.length > 0) {
      const score = typeof dq.overall_score === 'number' ? dq.overall_score : null;
      hints.push(
        '- 数据质量：上下文 data_quality 标记了人工录入数据的质量问题' +
        (score != null ? `（整体可信度评分 ${score}）` : '') +
        '。对被标记为传感器异常/缺失的字段，请谨慎采信其极值，不要将疑似录入误差当作真实工况突变。'
      );
    }

    // 3. 无量纲偏差比：解释新增字段的含义，引导模型据此判断偏离幅度
    hints.push(
      '- 偏差比字段：target_deviation_ratio = 当前值/目标值 - 1，setpoint_deviation_ratio = 实测值/设定值 - 1，' +
      '均为无量纲相对偏差（正值偏高、负值偏低）。请优先依据偏差比判断各指标偏离程度，绝对数值已脱敏仅供参考。'
    );

    // 4. 因果拓扑：引导模型沿真实流向反推根因（报告 §2.1/§6 Do-演算思路）
    const topo = pkg.causal_topology as {
      nodes?: unknown[]; edges?: unknown[]; inferred_edges?: unknown[]; source?: string;
    } | undefined;
    if (topo && Array.isArray(topo.edges) && topo.edges.length > 0) {
      let t = '- 因果拓扑：上下文 causal_topology 给出了脱敏后的工艺流向（nodes 已代号化，'
        + 'edges.type 标明物料/能量/控制流类型，linked_field 关联到具体参数 field_code）。'
        + '做工艺调节反推时，请沿 edges 指示的流向向上游追溯根因，'
        + '不要建议调整位于下游、对当前质量无因果贡献的孤立参数。';
      if (Array.isArray(topo.inferred_edges) && topo.inferred_edges.length > 0) {
        t += ' 另有 inferred_edges 为数据驱动（DAG）发现的因果边，属统计推断、置信度低于人工建模拓扑，'
          + '可作为补充线索但不应作为强结论的唯一依据。';
      }
      hints.push(t);
    }

    if (hints.length === 0) return '';
    return '【分析提示（请在推理中遵循）】\n' + hints.join('\n');
  }

  /**
   * 主动补采样建议（报告 §3.3 / §7.2 Citrine 主动学习闭环，规则版）。
   *
   * 复用分析链路中已计算的信号，不额外调用 ML 服务：
   *   - 认知不确定性 / OOD 状态（来自 ML prediction_json）
   *   - 单点标准化新颖度（来自 prediction_json.standardized_novelty_info；非 PSI）
   *   - 数据质量缺失字段（来自脱敏上下文 data_quality.flags）
   *   - 高严重度工况事件（来自上下文 events）
   *
   * 目的：当信息不足时，让系统主动提示"补什么数据"，而非给出低置信结论。
   * 全部基于字段编码与定性等级，安全外发。无建议时返回空字符串。
   */
export function buildResamplingSuggestions(
    mlPrediction: { prediction_json: string } | null,
    pkg: Record<string, unknown>,
  ): string {
    const suggestions: string[] = [];
    try {
      // 1. ML 不确定性 / OOD / 漂移
      if (mlPrediction) {
        const m = JSON.parse(mlPrediction.prediction_json) as {
          epistemic_uncertainty?: number | null;
          ood_status?: string;
          standardized_novelty_info?: { overall_novelty?: string; high_novelty_features?: string[] };
        };
        if (typeof m.epistemic_uncertainty === 'number' && m.epistemic_uncertainty > 0.5) {
          suggestions.push('当前工况认知不确定性偏高（模型对该区域知识不足），建议在关键工段补采样以缩小外推风险。');
        }
        if (m.ood_status === 'out_of_dist') {
          suggestions.push('当前工况落在训练数据分布之外，建议在该工况点补充实测样本后再重新训练模型。');
        }
        const novelty = m.standardized_novelty_info;
        if (novelty && novelty.overall_novelty === 'high' && Array.isArray(novelty.high_novelty_features) && novelty.high_novelty_features.length > 0) {
          suggestions.push(`以下字段相对训练分布呈现较高标准化新颖度：${novelty.high_novelty_features.slice(0, 5).join('、')}，建议重新标定或针对性补采。`);
        }
      }
      // 2. 数据质量缺失字段
      const dq = pkg.data_quality as { flags?: Array<{ field_code?: string; type?: string }> } | undefined;
      if (dq && Array.isArray(dq.flags)) {
        const missing = dq.flags.filter(f => f.type === 'missing' && f.field_code).map(f => f.field_code as string);
        if (missing.length > 0) {
          suggestions.push(`以下字段本批次数据缺失，建议优先补测：${Array.from(new Set(missing)).slice(0, 5).join('、')}。`);
        }
      }
      // 3. 高严重度事件后建议复采
      const events = pkg.events as Array<{ type?: string; severity?: string; at_minutes?: number }> | undefined;
      if (Array.isArray(events)) {
        const sev = events.filter(e => e.severity === 'high');
        if (sev.length > 0) {
          const e = sev[0];
          suggestions.push(`t=${e.at_minutes ?? '?'}min 发生高严重度工况事件，建议在事件后窗口内补采样，以评估其对成品质量的滞后影响。`);
        }
      }
    } catch { /* 解析失败不阻断主流程 */ }

    if (suggestions.length === 0) return '';
    return '【主动补采样建议（信息不足时请优先建议补数据，而非给出低置信结论）】\n'
      + suggestions.map(s => '- ' + s).join('\n');
  }

  /**
   * 构造发给大模型的 ML 数据参考块。
   *
   * 包含四个部分（均为已脱敏的数值）：
   *   1. SHAP 特征重要性 Top-8：告知模型哪些参数对当前预测结果贡献最大
   *   2. XGBoost 预测值 vs 当前值：提供量化的偏差参考及置信区间
   *   3. 异常检测标记：明确哪些参数已触发异常，需重点关注
   *   4. 规则引擎预检结果：第一道拦截的硬/软违规情况
   *
   * 如 mlPrediction 为 null，则返回空字符串（ML 服务不可用时不影响主流程）。
   */
export function buildMLContextBlock(
    mlPrediction: { prediction_json: string; shap_json: string | null; anomaly_flags_json: string | null; model_version: string | null } | null,
    ruleResult: { passed: boolean; violations: Array<{ field_code: string; violation_level: string; rule_description: string; actual_value: number | null; limit_value: number | null }>; summary: string },
  ): string {
    if (!mlPrediction) return '';

    // 方案① 后 ML 在真实物理空间预测，本块发往【外部大模型】，因此一律以
    // 无量纲/相对指标（贡献占比、相对偏差%、相对区间宽度%、相对超限%）表达，隐去绝对数值，
    // 既不泄露真实量级，又保留供模型推理的相对关系。
    const lines: string[] = ['【机器学习预测参考数据（相对量化指标，绝对数值已隐去，供分析辅助）】'];

    // ── 0. 整体可信度与不确定性（全部为 0-1 无量纲分值或定性等级，安全外发）──
    // 报告 §2.3 核心建议：把局部模型的不确定性传给大模型，让其对低可信数据自动降权。
    try {
      const m = JSON.parse(mlPrediction.prediction_json) as {
        source?: string;
        ood_status?: string;
        confidence_score?: number | null;
        trust_score?: number | null;
        aleatoric_uncertainty?: number | null;
        epistemic_uncertainty?: number | null;
      };
      const oodMap: Record<string, string> = {
        in_dist: '分布内（当前工况落在训练数据覆盖范围内，预测可信）',
        near_boundary: '接近边界（部分偏离训练分布，需谨慎）',
        out_of_dist: '分布外（明显偏离训练数据，外推风险高）',
        unknown: '未知（无模型或信息不足）',
      };
      const pct = (v: number | null | undefined) => (typeof v === 'number' ? Math.round(v * 100) + '%' : '—');
      const uLines: string[] = [];
      if (m.ood_status) uLines.push(`  · 分布状态(OOD)：${oodMap[m.ood_status] || m.ood_status}`);
      if (m.confidence_score != null) uLines.push(`  · 综合可信度：${pct(m.confidence_score)}`);
      if (m.trust_score != null) uLines.push(`  · 信任分(TrustScore)：${pct(m.trust_score)}`);
      if (m.epistemic_uncertainty != null) uLines.push(`  · 认知不确定性：${pct(m.epistemic_uncertainty)}（高=当前工况偏离训练数据、模型知识不足）`);
      if (m.aleatoric_uncertainty != null) uLines.push(`  · 偶然不确定性：${pct(m.aleatoric_uncertainty)}（高=工艺本身波动大）`);
      if (uLines.length > 0) {
        lines.push('\n◆ 整体可信度与不确定性（务必据此调整结论强度）：');
        lines.push(...uLines);
        if (m.source === 'formula') {
          lines.push('  · 注：当前为公式回退预测（无 XGBoost 模型），可信度中性，仅作趋势参考。');
        }
        // 报告 §2.3 推理规则：让 LLM 对不确定性做出明确的保守化响应
        lines.push('  ⮑ 推理规则：认知不确定性或 OOD 偏高时，请降低结论确定性、给出保守区间，'
          + '并在建议中显式标注"建议补充采样验证"；TrustScore 偏低时优先输出'
          + '"信息不足，建议补测关键字段"而非给出强结论。');
      }
    } catch { /* 解析失败，跳过本节 */ }

    // ── 1. SHAP 特征重要性（归一化为贡献占比，不暴露绝对贡献值）──
    try {
      if (mlPrediction.shap_json) {
        const shapData = JSON.parse(mlPrediction.shap_json) as Record<string, unknown>;
        const features = shapData.top_features as Array<{ field_code: string; feature_name?: string; shap_value: number; importance_rank?: number }> | undefined;
        if (Array.isArray(features) && features.length > 0) {
          const totalAbs = features.reduce((s, f) => s + Math.abs(f.shap_value || 0), 0) || 1;
          lines.push('\n◆ SHAP 特征重要性（影响预测的关键参数，按贡献占比排序）：');
          features.slice(0, 8).forEach((f, i) => {
            const name = f.feature_name || f.field_code;
            const dir = f.shap_value >= 0 ? '正向↑' : '负向↓';
            const share = (Math.abs(f.shap_value) / totalAbs * 100).toFixed(1);
            lines.push(`  ${i + 1}. ${name}：贡献占比 ${share}% (${dir})`);
          });
        }
      }
    } catch { /* 解析失败，跳过本节 */ }

    // ── 2. 预测结果（仅相对偏差% + 相对区间宽度%，不暴露绝对预测值）──
    // prediction_target_type 字段区分两条路径的语义：
    //   'product_quality'  — XGBoost 路径，预测产品质量标签（训练时的 label_cols）
    //   'process_parameter'— 公式回退路径，估算工艺参数向设定值的趋近方向
    try {
      const predData = JSON.parse(mlPrediction.prediction_json) as Record<string, unknown>;
      const predictions = predData.predictions as Array<{
        field_code: string;
        field_name?: string;
        predicted_value: number;
        current_value?: number | null;
        q10?: number | null;
        q90?: number | null;
        conf_lo?: number | null;
        conf_hi?: number | null;
        deviation_pct?: number;
        prediction_target_type?: string;
      }> | undefined;
      if (Array.isArray(predictions) && predictions.length > 0) {
        const firstType = predictions[0]?.prediction_target_type;
        const targetLabel = firstType === 'product_quality'
          ? 'XGBoost 产品质量预测'
          : firstType === 'process_parameter'
            ? '工艺参数趋势估算（无 XGBoost 模型，公式回退；目标类型与有模型时不同）'
            : '预测结果';
        lines.push(`\n◆ ${targetLabel}（相对偏差与区间宽度，绝对数值已隐去）：`);
        predictions.slice(0, 12).forEach(p => {
          const name = p.field_name || p.field_code;
          // 相对偏差%：优先用已有 deviation_pct，否则由当前值推算
          let devStr = '';
          if (typeof p.deviation_pct === 'number' && Number.isFinite(p.deviation_pct)) {
            devStr = `  预测偏差: ${p.deviation_pct >= 0 ? '+' : ''}${p.deviation_pct.toFixed(1)}%`;
          } else if (typeof p.current_value === 'number' && p.current_value !== 0 && typeof p.predicted_value === 'number') {
            const dp = (p.predicted_value - p.current_value) / Math.abs(p.current_value) * 100;
            devStr = `  预测偏差: ${dp >= 0 ? '+' : ''}${dp.toFixed(1)}%`;
          }
          // 相对区间宽度%：优先 conformal 区间(conf_lo/hi)，否则分位数(q10/q90)
          let ciStr = '';
          const lo = typeof p.conf_lo === 'number' ? p.conf_lo : (typeof p.q10 === 'number' ? p.q10 : null);
          const hi = typeof p.conf_hi === 'number' ? p.conf_hi : (typeof p.q90 === 'number' ? p.q90 : null);
          if (lo != null && hi != null && typeof p.predicted_value === 'number' && p.predicted_value !== 0) {
            const halfWidthPct = (hi - lo) / 2 / Math.abs(p.predicted_value) * 100;
            ciStr = `  区间相对宽度: ±${Math.abs(halfWidthPct).toFixed(1)}%`;
          }
          if (devStr || ciStr) lines.push(`  • ${name}:${devStr}${ciStr}`);
          else lines.push(`  • ${name}: 已生成预测（绝对数值见本机 ML 监控，未外发）`);
        });
      }
    } catch { /* 解析失败，跳过本节 */ }

    // ── 3. 异常检测标记 ──
    try {
      if (mlPrediction.anomaly_flags_json) {
        const anomalies = JSON.parse(mlPrediction.anomaly_flags_json) as Array<{
          field_code: string;
          field_name?: string;
          anomaly_type?: string;
          severity?: string;
          description?: string;
        }>;
        if (Array.isArray(anomalies) && anomalies.length > 0) {
          lines.push('\n◆ ML 异常检测（已触发异常的参数，需重点关注）：');
          anomalies.forEach(a => {
            const name = a.field_name || a.field_code;
            const sev = a.severity ? `[严重度: ${a.severity}]` : '';
            const desc = a.description ? ` — ${a.description}` : '';
            lines.push(`  ⚠ ${name} ${sev}${a.anomaly_type ? ': ' + a.anomaly_type : ''}${desc}`);
          });
        } else {
          lines.push('\n◆ ML 异常检测：当前工艺状态未发现显著异常');
        }
      }
    } catch { /* 解析失败，跳过本节 */ }

    // ── 4. 规则引擎预检结果（以相对超限% 表达，不暴露绝对实际/限值）──
    if (ruleResult.violations && ruleResult.violations.length > 0) {
      lines.push('\n◆ 规则引擎预检（第一道拦截，建议中务必引用）：');
      ruleResult.violations.forEach(v => {
        const tag = v.violation_level === 'HARD_VIOLATION' ? '❌ 硬约束违规' : '⚠ 软约束警告';
        let exc = '';
        if (typeof v.actual_value === 'number' && typeof v.limit_value === 'number' && v.limit_value !== 0) {
          const e = (v.actual_value - v.limit_value) / Math.abs(v.limit_value) * 100;
          exc = ` | 相对限值 ${e >= 0 ? '超出 +' : '低于 '}${e.toFixed(1)}%`;
        }
        // The local rule description can embed absolute values. Only the category and relative evidence may leave.
        lines.push(`  ${tag} [${v.field_code}]${exc || ' | 无可披露的相对超限值'}`);
      });
    } else {
      lines.push('\n◆ 规则引擎预检：全部通过，无约束违规');
    }

    // ── 元信息 ──
    if (mlPrediction.model_version) {
      lines.push(`\n（ML 模型版本: ${mlPrediction.model_version}）`);
    }
    lines.push('（以上 ML 数据仅供辅助参考，请结合工艺机理和专家经验综合判断；若 ML 结论与规则约束冲突，以规则约束为准）');

    return lines.join('\n');
  }

  // ─────────────────────────────────────────────────────────────────────────
  // G9 知识包 RAG 双块预取
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * G9：预取本厂资料（plant_doc）与行业参考（industry_ref）两块知识，注入 prompt。
   *
   * 设计原则：
   *   - fail-open：RAG 不可用 / 无文档时返回 undefined，主流程不中断
   *   - 后过滤分流：RAG 引擎仅返回 vector_id，通过 getDocsByVectorIds 查 doc_class
   *     （避免修改 ml/server.py，兼容现有 RagEngine 实现）
   *   - 安全：知识库文档 is_local_only=1，仅提取摘要/片段注入 prompt，不暴露完整内容
   *   - 独立：不依赖脱敏管道（文档内容本厂自管，非被分析的生产数据）
   *
   * 查询字符串 = 任务类型关键词 + 六层包摘要关键词（task_summary.description/keywords）
   */
export async function fetchRagBlocks(
    task: { task_type: string; task_name: string } | null | undefined,
    taskDetail: unknown,
  ): Promise<import('../prompt-rendering-service').RagBlocks | undefined> {
    try {
      const { localKnowledgeRepository } = require('../../repositories/local-knowledge-repository') as
        typeof import('../../repositories/local-knowledge-repository');

      // 构造查询字符串：任务类型 + 任务名 + 上下文描述关键词
      const taskTypeCN: Record<string, string> = {
        target_achievement: '目标达成',
        current_optimization: '当前优化',
        raw_material_reverse: '原料反推',
        process_reverse: '工艺反推',
        review_diagnosis: '复盘诊断',
        scale_up_deduction: '放大推演',
      };
      const typeTerm = taskTypeCN[task?.task_type ?? ''] ?? (task?.task_type ?? '');
      const nameTerm = task?.task_name ?? '';
      // 提取 task_summary 中的描述词
      let descTerm = '';
      try {
        const td = taskDetail as Record<string, unknown>;
        const summary = td?.task_summary as Record<string, unknown> | undefined;
        descTerm = String(summary?.description ?? summary?.task_description ?? '').slice(0, 80);
      } catch { /* 忽略 */ }
      const query = [typeTerm, nameTerm, descTerm].filter(Boolean).join(' ').trim().slice(0, 200);
      if (!query) return undefined;

      // 调用 RAG 检索，top_k=6（3 本厂 + 3 行业，按 doc_class 分后各取 ≤3）
      const ragResult = await mlBridgeService.callRag<{
        results: Array<{ vector_id: string; score: number; text?: string }>;
      }>('retrieve', { query, top_k: 6 });

      const vectorIds = (ragResult?.results ?? []).map(r => r.vector_id).filter(Boolean);
      if (vectorIds.length === 0) return undefined;

      const docs = localKnowledgeRepository.getDocsByVectorIds(vectorIds);
      if (docs.length === 0) return undefined;

      const plantDocs = docs.filter(d => d.doc_class === 'plant_doc');
      const industryRefs = docs.filter(d => d.doc_class === 'industry_ref');

      // 格式化每块：引用标注（如有）+ 标题 + 内容摘要（≤200 字）
      const formatDoc = (d: typeof docs[number], idx: number): string => {
        const label = d.citation_label ? `${d.citation_label}` : `[K${idx + 1}]`;
        const excerpt = d.content_full.replace(/\s+/g, ' ').slice(0, 200);
        return `${label} 《${d.title}》\n${excerpt}${d.content_full.length > 200 ? '……' : ''}`;
      };

      const plant_docs = plantDocs.slice(0, 3).map(formatDoc).join('\n\n') ||
        '（本厂资料暂无与当前任务相关的文档）';
      const industry_refs = industryRefs.slice(0, 3).map(formatDoc).join('\n\n') ||
        '（行业参考暂无与当前任务相关的文档）';

      return { plant_docs, industry_refs };
    } catch {
      // fail-open：RAG 不可用不阻断分析
      return undefined;
    }
  }
