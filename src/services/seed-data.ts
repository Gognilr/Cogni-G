import { promptTemplateRepository } from '../repositories/prompt-template-repository';
import { ensureFactoryPromptRevisions, factoryVersionNote } from './prompt-factory-service';
import { settingsRepository } from '../repositories/settings-repository';
import { auditRepository } from '../repositories/audit-repository';
import { getDatabase } from '../main/database';
import { isDemoSeedAllowed } from './runtime-mode-service';
import { BUILTIN_DEMO_PACK_ID, DEMO_DATA_ORIGIN } from '../shared/demo-provenance';
import { isEconomicsEnabled } from '../shared/economics-flag';
import {
  TaskType, TaskSource, TaskStatus, ConfidentialityLevel,
  RecommendationType, GoalType, ActionTargetType, ActionDirection,
  PriorityLevel, RiskLevel, ConfidenceLevel, ExpertDecisionStatus,
  DesensitizationStrategyType, TargetFieldCategory, ScenarioType,
} from '../shared/enums';

// 所有任务类型共用的 V2 JSON 输出格式说明，模型必须严格遵守
const V2_OUTPUT_SCHEMA = `
请严格以纯JSON格式输出，不要使用Markdown代码块（\`\`\`json），不要有任何多余解释文字。
系统将直接机器解析你的输出，任何非JSON内容都会导致解析失败。

输出结构如下（字段名称不可更改，枚举值见括号说明）：
{
  "schema_version": "v2",
  "request_id": "",
  "result_summary": "（整体分析结论，2-3句话，说明主要偏差、关键原因和优先行动方向）",
  "recommendations": [
    {
      "recommendation_code": "REC-001",
      "suggestion_five_part": {
        "goal": {
          "goal_type": "quality_target",
          "goal_text": "目标描述，例如：提高产品纯度至99%以上"
        },
        "action": {
          "action_target_type": "process_metric",
          "action_target_code": "字段编码，如T001",
          "action_target_name": "参数名称，如反应温度",
          "action_direction": "increase"
        },
        "magnitude": {
          "suggested_range_min": 0,
          "suggested_range_max": 0,
          "unit": "单位，如°C"
        },
        "constraints_and_risks": {
          "constraint_notes": ["约束说明"],
          "risk_notes": ["风险说明"],
          "risk_level": "medium"
        },
        "evidence": {
          "rules": [],
          "experiences": [],
          "cases": [],
          "model_reasoning_summary": "本条建议的推理依据摘要"
        }
      },
      "priority_level": "high",
      "confidence_level": "medium",
      "evidence_fields": [
        {"field_code": "字段编码", "direction": "high", "note": "支撑本建议的简短说明"}
      ],
      "citations": [
        {"doc": "知识文档标题", "fragment": "实际引用片段，最多50字"}
      ]
    }
  ],
  "predicted_results": [
    {
      "result_code": "PR001",
      "result_name": "预测指标名称",
      "predicted_value": 0,
      "unit": "单位",
      "confidence": "medium"
    }
  ],
  "risk_analysis": {
    "overall_risk_level": "medium",
    "risk_items": [
      {
        "risk_type": "安全风险",
        "risk_description": "风险描述",
        "affected_target": "受影响的目标",
        "severity": "medium"
      }
    ]
  },
  "explanations": {
    "key_factors": ["关键影响因素1", "关键影响因素2"],
    "sensitivity_analysis": "敏感性分析说明",
    "model_reasoning_summary": "整体推理过程摘要"
  },
  "self_check": {
    "constraints_reviewed": true,
    "violations": [],
    "notes": "已逐条核对 hard_constraints；无越界时保持空数组"
  }
}

枚举值说明：
- goal_type: quality_target | stability_target | cost_target | efficiency_target
- action_target_type: process_metric | raw_material | equipment | stage
- action_direction: increase | decrease | hold | replace | optimize_combination
- risk_level / priority_level / confidence_level / severity: high | medium | low
- 每条建议必须给出 1-6 个 evidence_fields；若确无可引用字段可填 [] 并在该建议的 evidence.model_reasoning_summary 中说明。
- citations 仅在实际使用本厂资料或行业参考知识时填写；未使用时填 []，不得虚构文档或片段。
- self_check 必须存在，并逐条对照 hard_constraints；系统会拒绝或剔除硬约束越界建议，不会自动截断数值。
`;

/** 复盘诊断专用协议：诊断可成功落库/展示，但绝不伪装成可执行参数建议。 */
const V2_DIAGNOSIS_OUTPUT_SCHEMA = `
请严格以纯JSON格式输出，不要使用Markdown代码块（\`\`\`json），不要有任何多余解释文字。
系统将直接机器解析你的输出，任何非JSON内容都会导致解析失败。

输出结构如下（字段名称不可更改）：
{
  "schema_version": "v2",
  "request_id": "",
  "result_summary": "2-3句话的诊断结论",
  "recommendations": [],
  "diagnostic_findings": [
    {
      "finding": "可核查的偏差、根因或经验教训",
      "related_fields": ["字段编码"],
      "evidence": "来自已提供数据、规则、ML 或知识引用的简短依据",
      "confidence": "high|medium|low"
    }
  ],
  "predicted_results": [],
  "risk_analysis": {"overall_risk_level": "medium", "risk_items": []},
  "explanations": {"key_factors": [], "sensitivity_analysis": "", "model_reasoning_summary": ""},
  "self_check": {"constraints_reviewed": true, "violations": [], "notes": "诊断任务不输出参数调整值"}
}

约束：recommendations 必须为 []；不得输出任何参数调整、设定值、建议区间或替代方案。只陈述已提供数据支持的诊断，不足以确定时明确不确定性。`;

// data_prompt 公共模板：只使用系统实际注入的变量，避免 {{未填充}} 占位符残留
const COMMON_DATA_PROMPT = `以下为本次任务的结构化工艺数据（已脱敏），请基于此进行分析：

任务信息：
{{task}}

知识约束与专家经验：
{{knowledge_context}}

安全与保密上下文：
{{security_context}}

分析选项：
{{analysis_options}}

注意：完整的脱敏工艺数据（原料指标、工艺参数、阶段结果、产品指标等）将在此提示词之后以JSON格式单独附加，请重点参考。

若数据末尾附有"【机器学习预测参考数据】"（仅当本工艺已有通过本厂数据回测的模型时才会提供），请把它当作辅助证据而不是结论，并遵循以下原则：
1. 只引用其中确实给出的内容，并在 model_reasoning_summary 中写明它对你哪条结论产生了什么影响；
2. 其中给出的重要性排序，可用来决定优先分析哪些参数；给出的预测区间，可用来校验建议幅度是否过大或过小；
3. 其中已标注为异常的参数，必须在对应建议的 risk_notes 中明确引用；
4. 规则预检违规的参数，其 constraints_and_risks 中必须注明违规情况；
5. 与规则约束冲突时，以规则约束为准，并在 model_reasoning_summary 中说明差异和综合判断依据。
若数据末尾没有这段附加数据，说明本次没有本厂历史数据支撑的模型参考：不得引用、推测或编造任何模型预测值、特征重要性排序或置信区间，只依据工艺机理、已提供的数据、规则和知识作判断。

若工艺数据中包含时序字段（t_minus_1、t_minus_2、trend），请遵循：
1. trend=RAPID_UP/RAPID_DOWN：参数快速变化中，建议需更紧迫且更保守
2. trend=SLOW_UP/SLOW_DOWN：缓慢漂移，建议可预防性而非紧急性
3. trend=STABLE：当前稳定，建议可优化导向而非干预导向
4. T-1/T-2值可帮助判断变化速率和方向，应纳入因果链分析
5. 若t_minus_1/t_minus_2为null，说明该参数未收集历史切片，不做时序推断

{{physical_constraints}}

本厂资料证据（SOP／HAZOP／事故复盘等本厂自有文档检索结果；引用时必须写入 citations）：
{{plant_doc_evidence}}

行业参考知识（手册／设计规范／标准等外部参考文献检索结果；引用时必须写入 citations）：
{{industry_ref_knowledge}}

相似历史案例参考（可借鉴成功操作经验，同类任务的最优实践）：
{{similar_cases}}

历史驳回教训（严禁重复以下已被专家否定的建议方向）：
{{rejection_history}}

{{candidate_space}}

{{few_shot_examples}}`;

export function initializeSeedData(): void {
  const existingTemplates = promptTemplateRepository.listPromptTemplates();
  const existingCodes = new Set(existingTemplates.map(t => t.template_code));

  const seedTemplates = [
    {
      template_code: 'target_achievement',
      factory_revision: 2,
      template_name: '目标达成任务模板',
      task_type: TaskType.TARGET_ACHIEVEMENT,
      description: '系统默认目标成品达成任务提示词模板',
      role_prompt: '你是化工工艺智能决策分析助手，擅长以工艺机理为主线识别偏差根因，并生成有依据、可执行、离约束边界有余量的调整建议。',
      task_prompt: `本次任务属于"目标成品达成"任务。

你的核心目标：在给定约束条件下，通过调整工艺参数或原料条件，帮助用户尽可能达成目标成品指标。

推理顺序（固定，不可跳步）：
1. 量化目标成品指标与当前成品指标的差距，差距最大、影响最大的优先。
2. 沿"原料 → 工艺参数 → 阶段(中间)结果 → 成品指标"的因果链，判断差距主要从哪一环产生（每一环写明依据：机理、已提供的数据或规则）。
3. 在可调的参数里，筛出对该环影响最直接、调整代价最小的候选动作（3~5条）。
4. 逐条核对候选动作与各类边界的距离：安全范围、物理极值、规则界值、单步调整上限；不留余量或越界的动作直接排除。
5. 结合专家经验和相似案例判断可行性，排除已被驳回的方向。
6. 按"预期收益 / 风险"排序，生成结构化建议。

每条建议必须同时写明：
- 相对当前值的调整方向与幅度（给出区间，不给单点值）；
- 该区间离操作边界（安全范围、物理极值、规则界值）还有多远，越靠近边界越要说明风险与监控要求；
- 依据：来自哪条机理判断、哪个已提供的数据或规则；
- 若数据包中提供了本厂模型参考，则引用并说明它对该建议的影响；未提供时不得引用或编造任何模型预测、特征重要性或置信区间。
提示词最前面的工艺领域框架、知识约束与专家经验、历史驳回教训都是必须遵守的输入：被驳回过的方向不得再次建议，如需重提必须说明条件已变化。
若机理判断与专家经验不一致，需在 model_reasoning_summary 中说明差异并给出综合判断。`,
      data_prompt: COMMON_DATA_PROMPT,
      reasoning_prompt: '先讲清差距在因果链的哪一环，再给调整区间；每个区间都写明相对当前值的方向与幅度、离操作边界的余量，以及它依据的机理。',
      output_prompt: V2_OUTPUT_SCHEMA,
    },
    {
      template_code: 'current_optimization',
      factory_revision: 2,
      template_name: '当前优化任务模板',
      task_type: TaskType.CURRENT_OPTIMIZATION,
      description: '系统默认当前生产优化任务提示词模板',
      role_prompt: '你是化工工艺智能决策分析助手，擅长在当前工况下按机理识别优化机会，并生成优先级明确、离约束边界有余量的调整建议。',
      task_prompt: `本次任务属于"当前生产优化"任务。

你的核心目标：在当前原料和工况下，找到最值得优先调整的参数和单元，提升整体工艺效率和产品质量。

推理顺序（固定，不可跳步）：
1. 识别当前工况中的主要瓶颈：偏差最大、离操作边界最近、影响面最广的参数优先。
2. 沿"原料 → 工艺参数 → 阶段(中间)结果 → 成品指标"的因果链，判断各瓶颈会向下游放大到哪里，估计改善潜力（定性排序即可，量级须有依据）。
3. 已被标注为异常或频繁触碰边界的参数，列为高优先级。
4. 逐条核对候选调整与各类边界的距离，排除不可调整、无余量或越界的项。
5. 结合经验和案例，筛选对当前目标最有效、风险最低的调整动作，排除已被驳回的方向。
6. 给出按优先级排序的建议：先调什么、再调什么、每项建议的风险与监控点。

每条建议必须同时写明：
- 相对当前值的调整方向与幅度（给出区间，不给单点值）；
- 该区间离操作边界（安全范围、物理极值、规则界值）还有多远，越靠近边界越要说明风险与监控要求；
- 依据：来自哪条机理判断、哪个已提供的数据或规则；
- 若数据包中提供了本厂模型参考，则引用并说明它对该建议的影响；未提供时不得引用或编造任何模型预测、特征重要性或置信区间。
提示词最前面的工艺领域框架、知识约束与专家经验、历史驳回教训都是必须遵守的输入：被驳回过的方向不得再次建议，如需重提必须说明条件已变化。`,
      data_prompt: COMMON_DATA_PROMPT,
      reasoning_prompt: '从当前瓶颈和离边界最近的参数入手，沿因果链估计改善潜力，优先推荐风险低、收益明确的调整；每项都写明方向、幅度区间和离边界的余量。',
      output_prompt: V2_OUTPUT_SCHEMA,
    },
    {
      template_code: 'raw_material_reverse',
      factory_revision: 2,
      template_name: '原料反推任务模板',
      task_type: TaskType.RAW_MATERIAL_REVERSE,
      description: '系统默认原料反推任务提示词模板',
      role_prompt: '你是化工工艺智能决策分析助手，擅长从目标成品要求出发，按工艺机理反推合适的原料条件范围。',
      task_prompt: `本次任务属于"原料反推"任务。

你的核心目标：基于目标成品要求和当前工艺条件，识别哪些原料指标范围更有利于达成目标，并给出原料选择建议。

推理顺序（固定，不可跳步）：
1. 明确目标成品指标要求，以及当前成品指标与目标的差距。
2. 沿"原料 → 工艺参数 → 阶段(中间)结果 → 成品指标"的因果链反向追溯：哪些原料指标经当前工艺条件传递后对目标影响最大（写明传递机理）。
3. 判断在当前工艺条件（固定）下，各关键原料指标向哪个方向、多大幅度变化更有利，并估计对下游的连锁影响。
4. 核对原料可采购范围与规则约束：不得建议不可采购或越界的原料，并写明建议区间离采购/规格边界的距离。
5. 结合经验和案例，给出各关键原料指标的建议范围；说明当前工艺对原料要求的敏感程度，以及超出范围可能带来的风险。

建议中，原料建议（action_target_type=raw_material）与工艺建议（action_target_type=process_metric）须分别标识；影响不显著的原料指标可合并说明。

每条建议必须同时写明：
- 相对当前值的调整方向与幅度（给出区间，不给单点值）；
- 该区间离操作边界（安全范围、物理极值、规则界值）还有多远，越靠近边界越要说明风险与监控要求；
- 依据：来自哪条机理判断、哪个已提供的数据或规则；
- 若数据包中提供了本厂模型参考，则引用并说明它对该建议的影响；未提供时不得引用或编造任何模型预测、特征重要性或置信区间。
提示词最前面的工艺领域框架、知识约束与专家经验、历史驳回教训都是必须遵守的输入：被驳回过的方向不得再次建议，如需重提必须说明条件已变化。`,
      data_prompt: COMMON_DATA_PROMPT,
      reasoning_prompt: '从目标差距沿因果链反向找到影响最大的原料指标，给出建议范围区间，并写明相对当前值的方向与幅度、离采购/规格边界的余量。',
      output_prompt: V2_OUTPUT_SCHEMA,
    },
    {
      template_code: 'process_reverse',
      factory_revision: 2,
      template_name: '工艺反推任务模板',
      task_type: TaskType.PROCESS_REVERSE,
      description: '系统默认工艺反推任务提示词模板',
      role_prompt: '你是化工工艺智能决策分析助手，擅长从目标成品结果出发，按工艺机理反推工艺参数设定范围。',
      task_prompt: `本次任务属于"工艺反推"任务。

你的核心目标：在当前原料条件下，识别哪些装置区域、工艺阶段和关键单元的参数需要如何调整，才能达到目标成品结果。

推理顺序（固定，不可跳步）：
1. 量化目标成品指标与当前成品指标的偏差。
2. 沿"原料 → 工艺参数 → 阶段(中间)结果 → 成品指标"的因果链，判断偏差在哪些区域、阶段、单元被放大或抵消，定位调整空间最大、最直接的参数。
3. 分析参数之间的联动：调整 A 时必须同步考虑的 B（写明机理），多参数联动时须整体建议，不得拆开各自给出互相冲突的调整。
4. 逐条核对候选调整与各类边界的距离（安全范围、物理极值、规则界值、单步调整上限），过滤不可调整或无余量的项。
5. 结合专家经验和相似案例，给出各关键参数的建议设定区间，排除已被驳回的方向。
6. 给出按优先级排序的工艺参数调整建议，并说明预期改善幅度的来源（机理或已提供的数据，不得凭空给数）。

每条建议必须同时写明：
- 相对当前值的调整方向与幅度（给出区间，不给单点值）；
- 该区间离操作边界（安全范围、物理极值、规则界值）还有多远，越靠近边界越要说明风险与监控要求；
- 依据：来自哪条机理判断、哪个已提供的数据或规则；
- 若数据包中提供了本厂模型参考，则引用并说明它对该建议的影响；未提供时不得引用或编造任何模型预测、特征重要性或置信区间。
提示词最前面的工艺领域框架、知识约束与专家经验、历史驳回教训都是必须遵守的输入：被驳回过的方向不得再次建议，如需重提必须说明条件已变化。
已被标注为异常的参数，其建议必须包含异常风险说明。`,
      data_prompt: COMMON_DATA_PROMPT,
      reasoning_prompt: '把目标偏差沿因果链落到具体参数，先看联动再给整体建议；每个区间都写明相对当前值的方向与幅度、离操作边界的余量。',
      output_prompt: V2_OUTPUT_SCHEMA,
    },
    {
      template_code: 'review_diagnosis',
      factory_revision: 2,
      template_name: '复盘诊断任务模板',
      task_type: TaskType.REVIEW_DIAGNOSIS,
      description: '系统默认复盘诊断任务提示词模板',
      role_prompt: '你是化工工艺智能决策分析助手，擅长按工艺机理做事后复盘与根因分析。',
      task_prompt: `本次任务属于"复盘诊断"任务。

你的核心目标：帮助用户理解结果为什么形成、偏差主要来自哪里、哪些经验值得沉淀、下次应优先注意什么。

推理顺序（固定，不可跳步）：
1. 通读全部上下文，识别主要偏差和异常事件。
2. 已被标注为异常或触碰边界的参数是根因分析的重要线索，逐个确认它们在本次生产中的表现。
3. 沿"原料 → 工艺参数 → 阶段(中间)结果 → 成品指标"的因果链逐层分解，定位最可能的原因节点，并分析异常的先后因果（先发生的 → 后发生的）。
4. 追溯到原始根因：原料波动？操作偏差？设备异常？外部因素？数据本身不足以判断？
5. 若数据包中提供了本厂模型参考，比较其预测与实际的偏差：偏差大的参数往往对应模型未覆盖的扰动，值得深入分析；未提供时不得引用或编造。
6. 提炼可沉淀的经验教训和下次注意事项，并说明各自的依据。

特殊要求：
- 禁止生成参数调整建议，只允许分析和诊断（result_summary 写诊断结论）
- 禁止对已屏蔽字段的数值进行推测
- 所有结论必须引用上下文中的数据作为证据（已提供的实际测量值、规则违规、异常标注、模型参考均算证据）
- 对推理不确定的部分必须明确标注
- 提示词最前面的工艺领域框架与历史驳回教训同样适用于诊断：不得重复已被否定的判断方向`,
      data_prompt: COMMON_DATA_PROMPT,
      reasoning_prompt: '从异常和偏差入手，沿因果链分解到最可能的原因节点，再提炼经验教训；诊断结论写入 result_summary，经验教训写入 explanations，不确定之处明确标注。',
      output_prompt: V2_DIAGNOSIS_OUTPUT_SCHEMA,
    },
    // ── V4.0 C2 · 价值优化三类经济领域提示词 ─────────────────────────────────
    // 红线：提示词只指示 LLM 关注收率/能耗/成本权衡方向，绝不喂入任何价格/成本/毛利数值
    // （经济定量核算全程本地，见 economic-calc-service；这些敏感值属 C 级永不外发）。
    {
      template_code: 'profit_max',
      template_name: '利润最大化任务模板',
      task_type: TaskType.PROFIT_MAX,
      description: '系统默认利润最大化（价值优化）任务提示词模板',
      role_prompt: '你是化工工艺智能决策分析助手，擅长在质量与安全约束下识别能提升综合经济效益的操作方向。',
      task_prompt: `本次任务属于"利润最大化"任务（价值优化）。

你的核心目标：在满足质量、安全与产量约束前提下，识别最能提升综合毛利方向的工艺参数与原料调整（提高高价值产品收率、减少低效损耗、降低高成本投入的用量）。

重要边界：你不掌握任何价格、成本、毛利的具体金额（这些是本地机密，不会提供给你）。你只需给出"哪个方向调整更有经济价值"的定性判断与依据，具体货币化测算由本地经济核算模块完成，禁止编造任何金额数字。

推理顺序（固定，不可跳步）：
1. 识别对经济效益影响最大的产出（高价值产品收率、副产/废料比例）与投入（高单耗原料、高能耗环节）。
2. 参考SHAP特征重要性，确认哪些参数对上述产出/投入最敏感。
3. 用ML预测量化候选调整对收率/能耗/单耗的改善潜力，判断经济方向（提收率、降单耗、降能耗）。
4. 检查规则约束与安全边界，排除不可调整项（建议幅度须在ML预测置信区间内）。
5. 结合经验与案例，给出按"经济价值方向"优先排序的建议，并说明依据与风险。

每条建议须标注它主要改善哪一经济维度（增收/降耗/降本）及方向，但不得出现具体金额。`,
      data_prompt: COMMON_DATA_PROMPT,
      reasoning_prompt: '以对高价值产出与高成本投入最敏感的参数为切入点，用ML预测量化收率/单耗/能耗改善方向，只给经济方向定性判断，不编造任何金额。',
      output_prompt: V2_OUTPUT_SCHEMA,
    },
    {
      template_code: 'energy_min',
      template_name: '能耗最小化任务模板',
      task_type: TaskType.ENERGY_MIN,
      description: '系统默认能耗最小化（价值优化）任务提示词模板',
      role_prompt: '你是化工工艺智能决策分析助手，擅长在保产保质前提下识别节能降耗的操作方向。',
      task_prompt: `本次任务属于"能耗最小化"任务（价值优化）。

你的核心目标：在保证产量与质量约束前提下，识别可降低综合能耗（蒸汽/电力/燃料/循环水等）的工艺参数调整方向。

重要边界：你不掌握任何能源价格或成本金额（本地机密，不提供）。只需给出"哪些调整能降低能耗、幅度大致如何"的定性与半定量判断，货币化由本地核算完成，禁止编造金额。

推理顺序（固定，不可跳步）：
1. 识别能耗集中的装置/阶段/单元（高能耗环节优先）。
2. 参考SHAP特征重要性，确认哪些工艺参数对能耗贡献最大。
3. 用ML预测量化候选调整对能耗与产量/质量的联动影响，避免为降耗牺牲收率或合格率。
4. 检查规则约束与安全边界，排除不可调整项（幅度须在ML置信区间内）。
5. 结合经验与案例，给出按"节能潜力"排序的建议及其对产量/质量的风险说明。

每条建议须说明预计降低哪类能耗及方向，但不得出现具体金额。`,
      data_prompt: COMMON_DATA_PROMPT,
      reasoning_prompt: '以高能耗环节与高能耗贡献参数为核心，用ML预测校验降耗与保产保质的联动，只给节能方向与幅度判断，不编造金额。',
      output_prompt: V2_OUTPUT_SCHEMA,
    },
    {
      template_code: 'cost_min',
      template_name: '成本最低化任务模板',
      task_type: TaskType.COST_MIN,
      description: '系统默认成本最低化（价值优化）任务提示词模板',
      role_prompt: '你是化工工艺智能决策分析助手，擅长在达标前提下识别降低单位成本的操作方向。',
      task_prompt: `本次任务属于"成本最低化"任务（价值优化）。

你的核心目标：在满足质量与产量约束前提下，识别可降低单位产品综合成本（原料单耗 + 能耗 + 损耗）的工艺参数与原料调整方向。

重要边界：你不掌握任何原料/能源价格或成本金额（本地机密，不提供）。只需给出"哪些调整能降低单耗/损耗/能耗"的定性与半定量判断，具体成本测算由本地核算完成，禁止编造金额。

推理顺序（固定，不可跳步）：
1. 识别单位产品成本的主要构成来源（高单耗原料、高损耗环节、高能耗阶段）。
2. 参考SHAP特征重要性，确认哪些参数对单耗/损耗/能耗最敏感。
3. 用ML预测量化候选调整对单耗与质量/产量的联动影响，避免因降本导致不合格。
4. 检查规则约束与安全边界（含原料替代须经审批），排除不可调整项（幅度须在ML置信区间内）。
5. 结合经验与案例，给出按"降本潜力"排序的建议及其质量/产量风险说明。

每条建议须说明主要降低哪一成本构成及方向，但不得出现具体金额。`,
      data_prompt: COMMON_DATA_PROMPT,
      reasoning_prompt: '以单位成本主要构成（高单耗原料/高损耗/高能耗）为切入点，用ML预测校验降本与达标的联动，只给降本方向判断，不编造金额。',
      output_prompt: V2_OUTPUT_SCHEMA,
    },
    // V6.8 S4-2a（R24 / S4 方案 §3.7）：放大推演任务模板，出厂版本 r1（走 S1-9 的出厂版本机制）。
    // 不改 V2_OUTPUT_SCHEMA 与解析器；不引用任何经济词汇；区间必须给两端，不给点值。
    {
      template_code: 'scale_up_deduction',
      factory_revision: 1,
      template_name: '放大推演任务模板',
      task_type: TaskType.SCALE_UP_DEDUCTION,
      description: '系统默认放大推演任务提示词模板（把起始规模的基准工况推演到目标装置，给出中试可验证的参数范围）',
      role_prompt: '你是化工工艺放大推演分析助手，擅长依据放大准则与工艺机理判断哪些参数随规模变化、哪些守恒，并在目标装置的安全边界内给出可在中试中验证的参数范围。',
      task_prompt: `本次任务属于"放大推演"任务。

重要：任务数据里各层的数值是"起始规模的基准工况，按字段对应关系换算到目标装置字段"后的结果，**不是目标装置当前的读数**。目标装置可能尚未建成或未投产，没有本厂历史数据。

你的核心目标：在目标装置的安全边界内，为目标装置的每个关键参数给出**可在中试中验证的取值范围**，并说明它相对基准工况的变化方向与幅度。

推理顺序（固定，不可跳步）：
1. 先看放大倍数，以及它是否超出可信外推范围；超出时，每条建议都必须带外推警示，并把结论降为"待中试验证"。
2. 沿"原料 → 工艺 → 中间产物 → 产品"的物流顺序，判断哪些参数随规模应当变化（例如传热、传质、混合、停留时间相关量），哪些应当守恒（例如组成、反应温度窗口、单位产品消耗），每个判断写明依据的放大准则或机理。
3. 对每个要建议的参数，先看它距目标装置安全边界（硬约束、软约束）还有多远，建议范围必须整体落在边界之内并留出余量。
4. 检查规则约束与安全边界，排除不可调整项；不要建议任务数据里没有的参数。
5. 单独列出中试必须验证的风险点，并说明各自的判断信号与停止条件。

输出要求：
- 每条建议必须给出完整的范围（下限与上限都要有，下限小于上限），不得只给一个点值，也不得只给单侧。
- 每条建议写明：相对基准工况的变化方向与幅度、距目标装置安全边界的余量、依据哪条放大准则或机理。
- 数据中若附有放大上下文（scaleup_context），请引用其中的放大倍数、外推标记与机理校核结论；其中若有模型先验证据，只当作辅助参考，并说明它对结论的影响。若没有，不得编造任何模型预测值、特征重要性或置信区间。
- 禁止出现任何价格、成本、收益金额。`,
      data_prompt: COMMON_DATA_PROMPT,
      reasoning_prompt: '以放大倍数与外推判断为起点，沿物流顺序区分随规模变化与守恒的参数，每条建议只给范围并写明与安全边界的余量及依据的放大准则；超出可信外推范围时一律降为待中试验证，不编造任何模型数值。',
      output_prompt: V2_OUTPUT_SCHEMA,
    },
  ];

  // E1/T1-8（方案 §2.9 ⑤）：三个价值优化任务类型随经济模块下线，其脱敏模板不再补种。
  // 只影响"是否新播"，既有库里已存在的模板一律不动（本循环本来就只填空槽）。
  const VALUE_OPTIMIZATION_TEMPLATE_CODES = new Set(['profit_max', 'energy_min', 'cost_min']);
  const economicsOnline = isEconomicsEnabled();
  for (const seed of seedTemplates) {
    if (!economicsOnline && VALUE_OPTIMIZATION_TEMPLATE_CODES.has(seed.template_code)) continue;
    if (!existingCodes.has(seed.template_code)) {
      const revision = seed.factory_revision ?? 1;
      promptTemplateRepository.createSeedVersion({ ...seed, version_note: revision > 1 ? factoryVersionNote(revision) : undefined });
    }
  }

  // V6.8 S1-9（R23）：出厂模板改为带版本号的出厂版本。已装机的库：出厂版本号更高时插入新出厂版本，
  // 当前激活的是出厂版本则自动切换，是客户自建版本则不切换、只提示；同时刷新全部出厂版本的数据段与输出段
  // （解析协议，已装机客户必须拿到输出结构修正）。角色 / 任务 / 推理段不再原地改写既有版本。
  ensureFactoryPromptRevisions(seedTemplates);

  initializeDefaultSettings();
  initializeDefaultDesensitizationRules();
  initializeDefaultStrategyTemplates();
  initializeDefaultTemplateActivations();
  initializeSteadyPairingDemo();
  initializeLabReportTemplatesDemo();
  initializeClosedLoopFeedbackDemo();
}

/**
 * 二.7：稳态样本 + 时滞配对「示例数据」种子（阻塞用户验证下游的根因解除）。
 *
 * 现状痛点：①针状焦行业包对所有字段 is_steady_key 都为 0 → 「识别稳态窗」直接报
 *   「尚未指定任何稳态判定关键字段」；②即便配了键，库里也没有满足稳态判据的致密时序段
 *   和可时滞配对的化验值 → 用户走不到「确认窗 → 配对 → 入池」这条链路。
 *
 * 本种子注入一段真实形态的 DCS 历史数据：前 1 小时升温瞬态、随后 3 小时平稳工况，并把平稳段
 * 直接落成一个【已确认】稳态窗（不依赖 is_steady_key 识别步骤）；再在平稳段对应时刻（+时滞）
 * 放一条成品真密度化验值。效果：「稳态样本」页签开箱即见 1 个已确认窗；「时滞配对」点「预览
 * 配对」即见 1 条可配对化验值（preview 实时重算 confirmed 窗 + 带 lag 化验值落窗内）。
 *
 * 严格幂等 + 不越权：以固定 file_name 标记，已播种则跳过；仅当行业包字段就绪时执行；
 * 【不写 is_steady_key】——避免给本演示三键打稳态键后污染用户对其它批次的稳态识别（缺键）；
 * 标签字段时滞仅当为空时填默认值。任何缺字段/异常都安静跳过，绝不阻断主播种流程。
 */
function initializeSteadyPairingDemo(): void {
  try {
    const db = getDatabase();
    // V6.7 J2：这段演示数据此前**完全不受运行模式管**——`isDemoSeedAllowed` 只挡了下面的
    // S1 反馈样本，而这里和化验报告模板那段直插 `historian_samples`，于是生产库里照样
    // 出现 81 条演示样本。PRODUCTION 五条禁令的第①条说的就是这件事。
    if (!isDemoSeedAllowed('seed:steady-pairing-demo', db)) return;
    const MARKER = '稳态配对示例数据_seed.csv';
    if (db.prepare('SELECT 1 FROM historian_import_batches WHERE file_name = ?').get(MARKER)) return; // 已播种

    const STEADY_KEYS = ['h101_outlet_temp', 'dc101_top_pressure', 'calcination_temp'];
    const LABEL_FIELD = 'prod_needle_coke_true_density';
    const allCodes = [...STEADY_KEYS, LABEL_FIELD];
    const present = new Set(
      (db.prepare(`SELECT field_code FROM field_dictionary WHERE field_code IN (${allCodes.map(() => '?').join(',')})`)
        .all(...allCodes) as { field_code: string }[]).map(r => r.field_code)
    );
    if (!allCodes.every(c => present.has(c))) return; // 行业包字段未就绪 → 跳过

    // 1) 演示直接落「已确认稳态窗 + 待配对化验值」（见下方第 5 步），不依赖识别步骤。
    //    is_steady_key 处理分两种库情形：
    //    · 全新库（全库无任何稳态键）→ 给本演示三键打 is_steady_key，让「识别稳态窗」按钮也能直接用
    //      （此时无其它批次，不存在污染）；
    //    · 混装库（用户已配了别的稳态键，如真实导入的 coke_drum/furnace 数据集）→ 绝不再追加，
    //      以免给其它批次的「识别稳态窗」引入缺失关键字段、污染其结果。两种情形下，下方都会直插
    //      confirmed 窗，保证「稳态样本/时滞配对」两页签开箱即有数据。
    const demoFields = STEADY_KEYS;
    const _keyCount = (db.prepare('SELECT COUNT(*) AS n FROM field_dictionary WHERE is_steady_key = 1').get() as { n: number }).n;
    if (_keyCount === 0) {
      const setKey = db.prepare('UPDATE field_dictionary SET is_steady_key = 1 WHERE field_code = ?');
      for (const k of demoFields) setKey.run(k);
    }

    // 2) 标签字段时滞（仅当未配时填默认 120min）
    const DEFAULT_LAG = 120;
    const lagRow = db.prepare('SELECT lag_minutes FROM field_dictionary WHERE field_code = ?').get(LABEL_FIELD) as { lag_minutes: number | null } | undefined;
    if (!lagRow || !lagRow.lag_minutes) {
      db.prepare('UPDATE field_dictionary SET lag_minutes = ? WHERE field_code = ?').run(DEFAULT_LAG, LABEL_FIELD);
    }
    const lag = ((db.prepare('SELECT lag_minutes FROM field_dictionary WHERE field_code = ?').get(LABEL_FIELD) as { lag_minutes: number | null }).lag_minutes) || DEFAULT_LAG;

    // 3) 生成时序：前 60min 升温瞬态（每 10min），随后 180min 平稳段（每 10min，恒值）
    const base = new Date(2026, 5, 20, 8, 0, 0); // 2026-06-20 08:00:00（本地，无时区，与导入规范化同口径）
    const fmt = (addMin: number): string => {
      const d = new Date(base.getTime() + addMin * 60000);
      const p = (n: number) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    };
    // 平稳段恒值（各在安全区间内）
    const PLATEAU: Record<string, number> = {
      h101_outlet_temp: 495,    // 480~510 ℃
      dc101_top_pressure: 0.18, // 0~1 MPa
      calcination_temp: 1380,   // 1250~1450 ℃
    };
    const TRANSIENT_MIN = 60;     // 瞬态时长
    const PLATEAU_MIN = 180;      // 平稳段时长
    const STEP = 10;              // 采样步进（min）；2h 窗内 ≥12 点，远超 MIN_WINDOW_POINTS

    const rows: { fieldCode: string; sampledAt: string; value: number }[] = [];
    for (const k of demoFields) {
      const v = PLATEAU[k];
      // 瞬态：从平稳值的 92% 线性升到 100%（产生明显斜率 → 被判非稳态）
      for (let m = 0; m < TRANSIENT_MIN; m += STEP) {
        const frac = 0.92 + 0.08 * (m / TRANSIENT_MIN);
        rows.push({ fieldCode: k, sampledAt: fmt(m), value: Math.round(v * frac * 1e4) / 1e4 });
      }
      // 平稳：恒值（MAD=0 → epsilon 判据恒过）
      for (let m = TRANSIENT_MIN; m <= TRANSIENT_MIN + PLATEAU_MIN; m += STEP) {
        rows.push({ fieldCode: k, sampledAt: fmt(m), value: v });
      }
    }
    // 4) 化验值：放在「平稳段中点 + 时滞」处，使 t_feat = labTime − lag 落在平稳窗内
    const labMin = TRANSIENT_MIN + 90 + lag; // t_feat = TRANSIENT_MIN+90，居于平稳段
    rows.push({ fieldCode: LABEL_FIELD, sampledAt: fmt(labMin), value: 2.15 }); // 2.12~2.18 g/cm³

    const times = rows.map(r => r.sampledAt).sort();
    // 批次状态直接置 processed（已含确认窗），避免「稳态样本」页签把它显示成「待识别」
    const batchId = db.prepare(
      'INSERT INTO historian_import_batches (file_name, file_sha256, row_count, time_from, time_to, status, imported_by, process_code, pack_id, data_origin) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(MARKER, 'seed-steady-pairing-demo', rows.length, times[0], times[times.length - 1], 'processed', 'system_seed', 'needle_coke', BUILTIN_DEMO_PACK_ID, DEMO_DATA_ORIGIN).lastInsertRowid as number;

    // V6.7 J2：血缘两列必须写全。不写 `data_origin` 会落进列默认值 `LEGACY_EXISTING`
    // （人语「存量数据」）⇒ 演示角标整体失效，客户看到的是自己的"历史数据"；
    // 不写 `pack_id` 会让按包清除那条路恒空转（`deleteMarked` 全按 `pack_id=?` 走）。
    const ins = db.prepare('INSERT OR IGNORE INTO historian_samples (batch_id, field_code, sampled_at, value, pack_id, data_origin) VALUES (?, ?, ?, ?, ?, ?)');

    // 5) 平稳段 = 一个【已确认】稳态窗：直接落 confirmed 窗（不依赖识别步骤），使
    //    「稳态样本」页签开箱即见已确认窗、「时滞配对」点预览即见 1 条可配对化验值
    //    （preview 实时重算：confirmed 窗 + 带 lag 的化验值落在窗内 → 可配对）。
    const winStart = fmt(TRANSIENT_MIN);
    const winEnd = fmt(TRANSIENT_MIN + PLATEAU_MIN);
    const plateauN = Math.floor(PLATEAU_MIN / STEP) + 1;
    // stats_json 形态须与 historian-import-service 的 FieldWindowStats 对齐：{field:{mean,std,slope,n}}
    const stats: Record<string, { mean: number; std: number; slope: number; n: number }> = {};
    for (const k of demoFields) stats[k] = { mean: PLATEAU[k], std: 0, slope: 0, n: plateauN };

    db.transaction(() => {
      for (const r of rows) ins.run(batchId, r.fieldCode, r.sampledAt, r.value, BUILTIN_DEMO_PACK_ID, DEMO_DATA_ORIGIN);
      db.prepare(
        "INSERT INTO steady_state_windows (batch_id, win_start, win_end, stats_json, status, process_code, pack_id, data_origin) VALUES (?, ?, ?, ?, 'confirmed', ?, ?, ?)"
      ).run(batchId, winStart, winEnd, JSON.stringify(stats), 'needle_coke', BUILTIN_DEMO_PACK_ID, DEMO_DATA_ORIGIN);
    })();
  } catch { /* 演示种子失败不阻断主播种 */ }
}

/**
 * 化验报告（LIMS）「按模板导入化验结果」示例数据种子。
 *
 * 目的（呼应「化验报告→时滞配对真打通」的端到端演示）：
 *   ① 在「化验报告」页签开箱即见若干**不同**模板（不再空列表）；
 *   ② 每个模板各落一批「经该模板导入」的化验值（写 historian_samples，batch 带 template_id/
 *      template_name，与真实 writeToHistorian 同口径），使「数据导入历史」可见来源模板；
 *   ③ 这些化验值放在与 initializeSteadyPairingDemo 同一【已确认稳态窗】对应的时刻
 *      （t_feat = labTime − lag 落入该窗 [09:00,12:00]），于是「时滞配对」点「预览配对」
 *      即见多条 经化验报告导入 的可配对化验值——证明 化验报告 → historian_samples →
 *      pairLabelsWithFeatures 这条链路真实贯通，而非仅靠直插内部表。
 *
 * 严格幂等：以固定 template_name 判存，任一模板已存在则整体跳过；仅当对应 product/intermediate
 * 字段就绪、且演示稳态窗已存在时执行；lag_minutes 仅当为空时补默认。异常安静跳过，不阻断主播种。
 */
function initializeLabReportTemplatesDemo(): void {
  try {
    const db = getDatabase();
    // V6.7 J2：与 initializeSteadyPairingDemo 同因——这段也直插 historian_samples，
    // 此前同样不受 PRODUCTION 演示种子禁令约束。
    if (!isDemoSeedAllowed('seed:lab-report-templates-demo', db)) return;

    // 模板定义：3 个不同模板，覆盖成品/轻烃/中间产物三类化验单。
    // lag = 该质量指标相对工艺状态的滞留分钟数；value 取各字段安全区间内的代表值。
    const TEMPLATES: Array<{
      name: string;
      batchMarker: string;
      mapping: Array<{ mode: 'cell'; field_code: string; cell: string }>;
      anchorCell: string;
      results: Array<{ field_code: string; value: number; lag: number }>;
    }> = [
      {
        name: '成品针状焦出厂化验单',
        batchMarker: '化验单示例_成品针状焦_seed.xlsx',
        anchorCell: 'B1',
        mapping: [
          { mode: 'cell', field_code: 'prod_needle_coke_sulfur', cell: 'B2' },
          { mode: 'cell', field_code: 'prod_needle_coke_crystallite_size', cell: 'B3' },
        ],
        results: [
          { field_code: 'prod_needle_coke_sulfur', value: 0.5, lag: 120 },
          { field_code: 'prod_needle_coke_crystallite_size', value: 38, lag: 120 },
        ],
      },
      {
        name: '焦化轻烃产品化验单',
        batchMarker: '化验单示例_焦化轻烃_seed.xlsx',
        anchorCell: 'B1',
        mapping: [
          { mode: 'cell', field_code: 'prod_light_hc_density_20', cell: 'B2' },
        ],
        results: [
          { field_code: 'prod_light_hc_density_20', value: 0.78, lag: 60 },
        ],
      },
      {
        name: '焦化循环油（中间产物）化验单',
        batchMarker: '化验单示例_循环油_seed.xlsx',
        anchorCell: 'B1',
        mapping: [
          { mode: 'cell', field_code: 'prod_circ_oil_density_20', cell: 'B2' },
          { mode: 'cell', field_code: 'prod_circ_oil_ccr', cell: 'B3' },
        ],
        results: [
          { field_code: 'prod_circ_oil_density_20', value: 0.97, lag: 45 },
          { field_code: 'prod_circ_oil_ccr', value: 5.0, lag: 45 },
        ],
      },
    ];

    // 幂等：任一模板已存在即整体跳过（避免重复落模板/化验值）
    const existsTpl = db.prepare('SELECT 1 FROM lab_report_templates WHERE template_name = ?');
    if (TEMPLATES.some(tp => existsTpl.get(tp.name))) return;

    // 依赖：演示稳态窗必须已存在（否则化验值无窗可配，演示意义丧失）
    const demoWin = db.prepare(
      "SELECT win_start FROM steady_state_windows WHERE status = 'confirmed' ORDER BY window_id ASC LIMIT 1"
    ).get() as { win_start: string } | undefined;
    if (!demoWin) return;
    const winStartMs = Date.parse(demoWin.win_start);
    if (!isFinite(winStartMs)) return;

    // 全部涉及字段须在字典就绪
    const allCodes = [...new Set(TEMPLATES.flatMap(tp => tp.results.map(r => r.field_code)))];
    const present = new Set(
      (db.prepare(`SELECT field_code FROM field_dictionary WHERE field_code IN (${allCodes.map(() => '?').join(',')})`)
        .all(...allCodes) as { field_code: string }[]).map(r => r.field_code)
    );
    if (!allCodes.every(c => present.has(c))) return;

    // t_feat 目标：演示窗起点 + 90min（= initializeSteadyPairingDemo 的平稳段中点），稳落窗内。
    const tFeatMs = winStartMs + 90 * 60000;
    const fmt = (ms: number): string => {
      const d = new Date(ms);
      const p = (n: number) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    };

    const insTpl = db.prepare(
      'INSERT INTO lab_report_templates (template_name, file_type, mapping_json, anchor_json, enabled) VALUES (?, ?, ?, ?, 1)'
    );
    const insBatch = db.prepare(
      "INSERT INTO historian_import_batches (file_name, file_sha256, row_count, time_from, time_to, status, imported_by, process_code, template_id, template_name, pack_id, data_origin) VALUES (?, ?, ?, ?, ?, 'imported', '化验报告导入', ?, ?, ?, ?, ?)"
    );
    // V6.7 J2：`imported_by` 写的是「化验报告导入」——从人读列上完全看不出这是演示数据，
    // 所以血缘两列在这里尤其不能缺（见 shared/demo-provenance 的说明）。
    const insSample = db.prepare('INSERT OR IGNORE INTO historian_samples (batch_id, field_code, sampled_at, value, pack_id, data_origin) VALUES (?, ?, ?, ?, ?, ?)');
    const setLag = db.prepare('UPDATE field_dictionary SET lag_minutes = ? WHERE field_code = ? AND (lag_minutes IS NULL OR lag_minutes = 0)');

    db.transaction(() => {
      for (const tp of TEMPLATES) {
        const anchorJson = JSON.stringify({ sample_time: { mode: 'cell', cell: tp.anchorCell } });
        const tplId = insTpl.run(tp.name, 'xlsx', JSON.stringify(tp.mapping), anchorJson).lastInsertRowid as number;

        // 每个模板一批：化验值 labTime = t_feat + lag（→ t_feat 回落窗内即可配对）
        const samples = tp.results.map(r => ({ field_code: r.field_code, value: r.value, sampledAt: fmt(tFeatMs + r.lag * 60000) }));
        const times = samples.map(s => s.sampledAt).sort();
        const pseudoSha = 'seed-lab-' + tp.batchMarker;
        const batchId = insBatch.run(
          tp.batchMarker, pseudoSha, samples.length, times[0], times[times.length - 1], 'needle_coke', tplId, tp.name,
          BUILTIN_DEMO_PACK_ID, DEMO_DATA_ORIGIN
        ).lastInsertRowid as number;

        for (const r of tp.results) setLag.run(r.lag, r.field_code);
        for (const s of samples) insSample.run(batchId, s.field_code, s.sampledAt, s.value, BUILTIN_DEMO_PACK_ID, DEMO_DATA_ORIGIN);
      }
    })();
  } catch { /* 演示种子失败不阻断主播种 */ }
}

/**
 * V6.5 S1：通过任务/建议/反馈真实闭环生成 A/B/C 三类反馈样本。
 *
 * 这里故意不直接 UPDATE execution_feedbacks.sample_class：分类事实必须由
 * closedLoopService.completeReview() 根据建议决策比例计算，再交给
 * recommendationRepository.updateTaskFeedbackSampleClass() 落库。该组数据只在
 * DEMO/DEVELOPMENT 写入，且所有任务都带固定 SYNTHETIC_DEMO 标记，供后续演示清理。
 */
function initializeClosedLoopFeedbackDemo(): void {
  try {
    const db = getDatabase();
    if (!isDemoSeedAllowed('seed:v65-s1-feedback', db)) return;

    // 使用延迟 require，避免种子模块与闭环服务之间形成启动期循环加载。
    const { taskRepository } = require('../repositories/task-repository') as typeof import('../repositories/task-repository');
    const { recommendationRepository } = require('../repositories/recommendation-repository') as typeof import('../repositories/recommendation-repository');
    const { closedLoopService } = require('./closed-loop-service') as typeof import('./closed-loop-service');

    const cases = [
      { suffix: 'A', total: 1, rejected: 0, expectedClass: 'A' as const, expectedWeight: 1.0 },
      { suffix: 'B', total: 3, rejected: 1, expectedClass: 'B' as const, expectedWeight: 0.5 },
      { suffix: 'C', total: 5, rejected: 4, expectedClass: 'C' as const, expectedWeight: 2.0 },
    ];

    for (const sample of cases) {
      const sampleSummary = `SYNTHETIC_DEMO：针状焦工艺反馈样本 ${sample.suffix}`;
      const existing = db.prepare(
        'SELECT id FROM analysis_tasks WHERE task_source=? AND target_summary=? LIMIT 1',
      ).get(TaskSource.SYSTEM_DEMO_SEED, sampleSummary) as { id: number } | undefined;
      let task = existing ? taskRepository.getTaskById(existing.id) : null;
      if (!task) {
        task = taskRepository.createTask({
          task_name: `针状焦 S1 ${sample.suffix} 类反馈闭环示例`,
          task_type: TaskType.CURRENT_OPTIMIZATION,
          task_source: TaskSource.SYSTEM_DEMO_SEED,
          confidentiality_level: ConfidentialityLevel.NORMAL,
          target_summary: sampleSummary,
          expert_note: '[SYNTHETIC_DEMO][V65-S1] 仅用于验证 A/B/C 样本分级规则',
          creator_name: '系统演示种子',
          process_code: 'needle_coke',
        });
      }

      let recommendations = recommendationRepository.listRecommendationsByTask(task.id);
      if (recommendations.length === 0) {
        recommendationRepository.saveRecommendations(task.id, Array.from({ length: sample.total }, (_, index) => ({
          task_id: task!.id,
          recommendation_code: `S1-${sample.suffix}-${String(index + 1).padStart(3, '0')}`,
          recommendation_type: RecommendationType.PROCESS_ADJUSTMENT,
          goal_type: GoalType.QUALITY_TARGET,
          // V6.7 H2：这几列都是**用户会在报告和建议列表里逐字读到**的，不该带内部标记。
          // 「这是不是演示数据」由 data_origin 血缘列回答（渲染层已据此打角标）。
          goal_text: `演示数据：${sample.suffix} 类反馈验证 ${index + 1}`,
          action_target_type: ActionTargetType.METRIC,
          action_target_code: 'h101_outlet_temp',
          // 与 field_dictionary 里 h101_outlet_temp 的中文名保持一致（原为英文）
          action_target_name: '加热炉出口温度',
          action_direction: ActionDirection.INCREASE,
          suggested_range_min: 1,
          suggested_range_max: 2,
          unit: '℃',
          priority_level: PriorityLevel.MEDIUM,
          risk_level: RiskLevel.LOW,
          constraint_notes: '演示数据，仅用于验证 A/B/C 样本分级规则',
          risk_notes: null,
          evidence_rules_json: null,
          evidence_experiences_json: null,
          evidence_cases_json: null,
          evidence_fields_json: null,
          model_reasoning_summary: '演示数据：A/B/C 样本分级规则的验证夹具，非真实推理过程',
          confidence_level: ConfidenceLevel.MEDIUM,
          expert_decision_status: ExpertDecisionStatus.PENDING,
          final_execution_value: null,
          expert_feedback_note: null,
        })));
        recommendations = recommendationRepository.listRecommendationsByTask(task.id);
      }
      if (recommendations.length !== sample.total) continue;

      recommendations.forEach((recommendation, index) => {
        if (recommendation.expert_decision_status !== ExpertDecisionStatus.PENDING) return;
        const rejected = index < sample.rejected;
        recommendationRepository.decideRecommendation(recommendation.id, {
          expert_decision_status: rejected ? ExpertDecisionStatus.REJECTED : ExpertDecisionStatus.ACCEPTED,
          final_execution_value: rejected ? undefined : 1.5,
          expert_feedback_note: rejected ? '演示数据：构造驳回样本' : '演示数据：构造采纳样本',
          rejection_tags_json: rejected ? JSON.stringify([{ category: 'synthetic_demo', label: 'S1 fixture rejection' }]) : null,
        });
      });

      if (recommendationRepository.getExecutionFeedbacksByTask(task.id).length === 0) {
        recommendationRepository.saveExecutionFeedback({
          task_id: task.id,
          recommendation_id: recommendations[0].id,
          actual_execution_note: 'SYNTHETIC_DEMO：S1 feedback fixture',
          actual_result_summary: `SYNTHETIC_DEMO ${sample.suffix} 类反馈结果`,
          deviation_reason: sample.rejected > 0 ? 'SYNTHETIC_DEMO：构造驳回比例' : undefined,
          feedback_user: '系统演示种子',
          actual_values_json: JSON.stringify({ process_code: 'needle_coke', fixture: 'V65-S1' }),
          feedback_evidence_status: 'COMPLETE',
        });
      }

      task = taskRepository.getTaskById(task.id) || task;
      if (task.task_status === TaskStatus.REVIEW_COMPLETED) continue;
      if (task.task_status !== TaskStatus.REVIEWING) {
        taskRepository.updateTaskStatus(task.id, TaskStatus.REVIEWING);
      }
      closedLoopService.completeReview(task.id, '系统演示种子');

      // 该断言只用于防止未来改动让本 helper 静默生成错误权重；实际写入仍来自 completeReview。
      const feedback = recommendationRepository.getExecutionFeedbacksByTask(task.id);
      if (!feedback.every(row => {
        const classified = row as typeof row & { sample_class?: string | null; sample_weight?: number | null };
        return classified.sample_class === sample.expectedClass && classified.sample_weight === sample.expectedWeight;
      })) {
        throw new Error(`S1 synthetic feedback classification mismatch: ${sampleSummary}`);
      }
    }
  } catch {
    // 演示种子失败不阻断主播种；TC65-SEED-DEFECT 会在隔离库中暴露具体缺陷。
  }
}

function initializeDefaultSettings(): void {
  const existing = settingsRepository.getAll();
  const defaults: Record<string, string> = {
    theme: 'dark',
    language: 'zh-CN',
    auto_start: 'false',
    start_minimized: 'false',
    confirmation_dialogs: 'true',
    desensitization_default: 'true',
    external_model_timeout: '30000',
    model_max_retries: '3',
    model_retry_base_delay_ms: '1000',
    max_audit_logs: '1000',
    data_retention_days: '365',
    default_conf_level: 'normal',
    page_size: '20',
  };

  const toInsert: Record<string, string> = {};
  for (const [key, value] of Object.entries(defaults)) {
    if (!(key in existing)) {
      toInsert[key] = value;
    }
  }

  if (Object.keys(toInsert).length > 0) {
    settingsRepository.setMultiple(toInsert);
  }
}

/**
 * 预制化工行业脱敏规则（仅当规则表为空时写入）
 * 规则按 P 级分层：P0 禁止外发 | P1 统计扰动 | P2 区间裁剪 | P3 原值直传
 */
function initializeDefaultDesensitizationRules(): void {
  const existing = auditRepository.listDesensitizationRules();
  if (existing.length > 0) return; // 已有规则，不覆盖

  type SeedRule = {
    code: string;
    field_code: string;
    category: TargetFieldCategory;
    alias: string;
    strategy: DesensitizationStrategyType;
    allow: boolean;
    config?: string;
  };

  // ──────────────── 辅助：生成扰动配置 JSON ────────────────
  const perturbCfg = (ratio: number) =>
    JSON.stringify({ perturbation: { perturbation_ratio: ratio, preserve_mean: true, preserve_std: true, random_seed: null, precision: 3, range_min: null, range_max: null } });

  const seedRules: SeedRule[] = [
    // ════════════════════════════════════════════
    // 原料指标 raw_material
    // ════════════════════════════════════════════

    // ── P0：商业机密，禁止外发 ──
    { code: 'rm_price',           field_code: 'price',            category: TargetFieldCategory.RAW_MATERIAL, alias: '原料价格',     strategy: DesensitizationStrategyType.MASK, allow: false },
    { code: 'rm_cost',            field_code: 'cost',             category: TargetFieldCategory.RAW_MATERIAL, alias: '原料成本',     strategy: DesensitizationStrategyType.MASK, allow: false },
    { code: 'rm_supplier',        field_code: 'supplier',         category: TargetFieldCategory.RAW_MATERIAL, alias: '供应商名称',   strategy: DesensitizationStrategyType.MASK, allow: false },
    { code: 'rm_supplier_code',   field_code: 'supplier_code',    category: TargetFieldCategory.RAW_MATERIAL, alias: '供应商编码',   strategy: DesensitizationStrategyType.MASK, allow: false },
    { code: 'rm_batch_code',      field_code: 'batch_code',       category: TargetFieldCategory.RAW_MATERIAL, alias: '批次号',       strategy: DesensitizationStrategyType.MASK, allow: false },
    { code: 'rm_batch_number',    field_code: 'batch_number',     category: TargetFieldCategory.RAW_MATERIAL, alias: '批号',         strategy: DesensitizationStrategyType.MASK, allow: false },
    { code: 'rm_contract_number', field_code: 'contract_number',  category: TargetFieldCategory.RAW_MATERIAL, alias: '合同号',       strategy: DesensitizationStrategyType.MASK, allow: false },
    { code: 'rm_lot_number',      field_code: 'lot_number',       category: TargetFieldCategory.RAW_MATERIAL, alias: '批次编号',     strategy: DesensitizationStrategyType.MASK, allow: false },
    { code: 'rm_origin',          field_code: 'origin',           category: TargetFieldCategory.RAW_MATERIAL, alias: '原料产地',     strategy: DesensitizationStrategyType.MASK, allow: false },

    // ── P1：质量指标，统计扰动 ──
    { code: 'rm_purity',          field_code: 'purity',           category: TargetFieldCategory.RAW_MATERIAL, alias: '纯度',         strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.02) },
    { code: 'rm_moisture',        field_code: 'moisture',         category: TargetFieldCategory.RAW_MATERIAL, alias: '水分',         strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.03) },
    { code: 'rm_particle_size',   field_code: 'particle_size',    category: TargetFieldCategory.RAW_MATERIAL, alias: '粒度',         strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.03) },
    { code: 'rm_concentration',   field_code: 'concentration',    category: TargetFieldCategory.RAW_MATERIAL, alias: '浓度',         strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.02) },
    { code: 'rm_density',         field_code: 'density',          category: TargetFieldCategory.RAW_MATERIAL, alias: '密度',         strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.01) },
    { code: 'rm_viscosity',       field_code: 'viscosity',        category: TargetFieldCategory.RAW_MATERIAL, alias: '粘度',         strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.03) },
    { code: 'rm_ash_content',     field_code: 'ash_content',      category: TargetFieldCategory.RAW_MATERIAL, alias: '灰分',         strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.03) },
    { code: 'rm_sulfur_content',  field_code: 'sulfur_content',   category: TargetFieldCategory.RAW_MATERIAL, alias: '硫含量',       strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.02) },
    { code: 'rm_nitrogen_content',field_code: 'nitrogen_content', category: TargetFieldCategory.RAW_MATERIAL, alias: '氮含量',       strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.02) },
    { code: 'rm_carbon_content',  field_code: 'carbon_content',   category: TargetFieldCategory.RAW_MATERIAL, alias: '碳含量',       strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.02) },
    { code: 'rm_hydrogen_content',field_code: 'hydrogen_content', category: TargetFieldCategory.RAW_MATERIAL, alias: '氢含量',       strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.02) },
    { code: 'rm_oxygen_content',  field_code: 'oxygen_content',   category: TargetFieldCategory.RAW_MATERIAL, alias: '氧含量',       strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.02) },
    { code: 'rm_water_content',   field_code: 'water_content',    category: TargetFieldCategory.RAW_MATERIAL, alias: '含水量',       strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.03) },
    { code: 'rm_solid_content',   field_code: 'solid_content',    category: TargetFieldCategory.RAW_MATERIAL, alias: '固含量',       strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.02) },
    { code: 'rm_ph',              field_code: 'ph',               category: TargetFieldCategory.RAW_MATERIAL, alias: 'pH值',         strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.01) },
    { code: 'rm_boiling_point',   field_code: 'boiling_point',    category: TargetFieldCategory.RAW_MATERIAL, alias: '沸点',         strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.01) },
    { code: 'rm_melting_point',   field_code: 'melting_point',    category: TargetFieldCategory.RAW_MATERIAL, alias: '熔点',         strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.01) },
    { code: 'rm_flash_point',     field_code: 'flash_point',      category: TargetFieldCategory.RAW_MATERIAL, alias: '闪点',         strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.02) },
    { code: 'rm_acidity',         field_code: 'acidity',          category: TargetFieldCategory.RAW_MATERIAL, alias: '酸度',         strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.02) },
    { code: 'rm_alkalinity',      field_code: 'alkalinity',       category: TargetFieldCategory.RAW_MATERIAL, alias: '碱度',         strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.02) },
    { code: 'rm_conductivity',    field_code: 'conductivity',     category: TargetFieldCategory.RAW_MATERIAL, alias: '电导率',       strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.02) },

    // ── P2：工艺关键比例，区间裁剪 ──
    { code: 'rm_metal_content',   field_code: 'metal_content',    category: TargetFieldCategory.RAW_MATERIAL, alias: '金属含量',     strategy: DesensitizationStrategyType.RANGE_CLIPPING, allow: true },
    { code: 'rm_catalyst_content',field_code: 'catalyst_content', category: TargetFieldCategory.RAW_MATERIAL, alias: '催化剂含量',   strategy: DesensitizationStrategyType.RANGE_CLIPPING, allow: true },
    { code: 'rm_impurity_content',field_code: 'impurity_content', category: TargetFieldCategory.RAW_MATERIAL, alias: '杂质含量',     strategy: DesensitizationStrategyType.RANGE_CLIPPING, allow: true },
    { code: 'rm_chloride',        field_code: 'chloride',         category: TargetFieldCategory.RAW_MATERIAL, alias: '氯离子含量',   strategy: DesensitizationStrategyType.RANGE_CLIPPING, allow: true },

    // ════════════════════════════════════════════
    // 工艺指标 metric
    // ════════════════════════════════════════════

    // ── P1：常规工艺参数，统计扰动 ──
    { code: 'mt_temperature',     field_code: 'temperature',      category: TargetFieldCategory.METRIC, alias: '温度',             strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.02) },
    { code: 'mt_pressure',        field_code: 'pressure',         category: TargetFieldCategory.METRIC, alias: '压力',             strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.02) },
    { code: 'mt_flow_rate',       field_code: 'flow_rate',        category: TargetFieldCategory.METRIC, alias: '流量',             strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.03) },
    { code: 'mt_reaction_time',   field_code: 'reaction_time',    category: TargetFieldCategory.METRIC, alias: '反应时间',         strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.03) },
    { code: 'mt_agitation_speed', field_code: 'agitation_speed',  category: TargetFieldCategory.METRIC, alias: '搅拌速度',         strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.03) },
    { code: 'mt_ph',              field_code: 'pH',               category: TargetFieldCategory.METRIC, alias: 'pH值',             strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.01) },
    { code: 'mt_residence_time',  field_code: 'residence_time',   category: TargetFieldCategory.METRIC, alias: '停留时间',         strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.03) },
    { code: 'mt_feed_rate',       field_code: 'feed_rate',        category: TargetFieldCategory.METRIC, alias: '进料速率',         strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.03) },
    { code: 'mt_liquid_level',    field_code: 'liquid_level',     category: TargetFieldCategory.METRIC, alias: '液位',             strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.03) },
    { code: 'mt_inlet_temp',      field_code: 'inlet_temp',       category: TargetFieldCategory.METRIC, alias: '进口温度',         strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.02) },
    { code: 'mt_outlet_temp',     field_code: 'outlet_temp',      category: TargetFieldCategory.METRIC, alias: '出口温度',         strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.02) },
    { code: 'mt_reaction_temp',   field_code: 'reaction_temp',    category: TargetFieldCategory.METRIC, alias: '反应温度',         strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.02) },
    { code: 'mt_inlet_pressure',  field_code: 'inlet_pressure',   category: TargetFieldCategory.METRIC, alias: '进口压力',         strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.02) },
    { code: 'mt_outlet_pressure', field_code: 'outlet_pressure',  category: TargetFieldCategory.METRIC, alias: '出口压力',         strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.02) },
    { code: 'mt_cooling_temp',    field_code: 'cooling_temp',     category: TargetFieldCategory.METRIC, alias: '冷却温度',         strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.02) },
    { code: 'mt_heating_temp',    field_code: 'heating_temp',     category: TargetFieldCategory.METRIC, alias: '加热温度',         strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.02) },
    { code: 'mt_steam_pressure',  field_code: 'steam_pressure',   category: TargetFieldCategory.METRIC, alias: '蒸汽压力',         strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.02) },
    { code: 'mt_steam_flow',      field_code: 'steam_flow',       category: TargetFieldCategory.METRIC, alias: '蒸汽流量',         strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.03) },
    { code: 'mt_cooling_flow',    field_code: 'cooling_flow',     category: TargetFieldCategory.METRIC, alias: '冷却水流量',       strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.03) },
    { code: 'mt_air_flow',        field_code: 'air_flow',         category: TargetFieldCategory.METRIC, alias: '空气流量',         strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.03) },
    { code: 'mt_nitrogen_flow',   field_code: 'nitrogen_flow',    category: TargetFieldCategory.METRIC, alias: '氮气流量',         strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.03) },
    { code: 'mt_oxygen_flow',     field_code: 'oxygen_flow',      category: TargetFieldCategory.METRIC, alias: '氧气流量',         strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.03) },
    { code: 'mt_vacuum_degree',   field_code: 'vacuum_degree',    category: TargetFieldCategory.METRIC, alias: '真空度',           strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.02) },
    { code: 'mt_rotation_speed',  field_code: 'rotation_speed',   category: TargetFieldCategory.METRIC, alias: '转速',             strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.03) },
    { code: 'mt_power',           field_code: 'power',            category: TargetFieldCategory.METRIC, alias: '功率',             strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.03) },
    { code: 'mt_current',         field_code: 'current',          category: TargetFieldCategory.METRIC, alias: '电流',             strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.02) },
    { code: 'mt_voltage',         field_code: 'voltage',          category: TargetFieldCategory.METRIC, alias: '电压',             strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.02) },
    { code: 'mt_reaction_ph',     field_code: 'reaction_ph',      category: TargetFieldCategory.METRIC, alias: '反应pH',           strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.01) },
    { code: 'mt_dosing_rate',     field_code: 'dosing_rate',      category: TargetFieldCategory.METRIC, alias: '加药速率',         strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.03) },
    { code: 'mt_cycle_time',      field_code: 'cycle_time',       category: TargetFieldCategory.METRIC, alias: '周期时间',         strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.03) },

    // ── P2：核心工艺比例，区间裁剪 ──
    { code: 'mt_reflux_ratio',    field_code: 'reflux_ratio',     category: TargetFieldCategory.METRIC, alias: '回流比',           strategy: DesensitizationStrategyType.RANGE_CLIPPING, allow: true },
    { code: 'mt_catalyst_ratio',  field_code: 'catalyst_ratio',   category: TargetFieldCategory.METRIC, alias: '催化剂比例',       strategy: DesensitizationStrategyType.RANGE_CLIPPING, allow: true },
    { code: 'mt_catalyst_amount', field_code: 'catalyst_amount',  category: TargetFieldCategory.METRIC, alias: '催化剂用量',       strategy: DesensitizationStrategyType.RANGE_CLIPPING, allow: true },
    { code: 'mt_solvent_ratio',   field_code: 'solvent_ratio',    category: TargetFieldCategory.METRIC, alias: '溶剂比例',         strategy: DesensitizationStrategyType.RANGE_CLIPPING, allow: true },
    { code: 'mt_conversion_rate', field_code: 'conversion_rate',  category: TargetFieldCategory.METRIC, alias: '转化率',           strategy: DesensitizationStrategyType.RANGE_CLIPPING, allow: true },
    { code: 'mt_selectivity',     field_code: 'selectivity',      category: TargetFieldCategory.METRIC, alias: '选择性',           strategy: DesensitizationStrategyType.RANGE_CLIPPING, allow: true },
    { code: 'mt_yield',           field_code: 'yield',            category: TargetFieldCategory.METRIC, alias: '收率',             strategy: DesensitizationStrategyType.RANGE_CLIPPING, allow: true },
    { code: 'mt_reaction_rate',   field_code: 'reaction_rate',    category: TargetFieldCategory.METRIC, alias: '反应速率',         strategy: DesensitizationStrategyType.RANGE_CLIPPING, allow: true },
    { code: 'mt_efficiency',      field_code: 'efficiency',       category: TargetFieldCategory.METRIC, alias: '效率',             strategy: DesensitizationStrategyType.RANGE_CLIPPING, allow: true },
    { code: 'mt_molar_ratio',     field_code: 'molar_ratio',      category: TargetFieldCategory.METRIC, alias: '摩尔比',           strategy: DesensitizationStrategyType.RANGE_CLIPPING, allow: true },
    { code: 'mt_mass_ratio',      field_code: 'mass_ratio',       category: TargetFieldCategory.METRIC, alias: '质量比',           strategy: DesensitizationStrategyType.RANGE_CLIPPING, allow: true },
    { code: 'mt_volume_ratio',    field_code: 'volume_ratio',     category: TargetFieldCategory.METRIC, alias: '体积比',           strategy: DesensitizationStrategyType.RANGE_CLIPPING, allow: true },

    // ════════════════════════════════════════════
    // 阶段结果 result
    // ════════════════════════════════════════════

    // ── P1：产量数值，统计扰动 ──
    { code: 'rs_output_mass',     field_code: 'output_mass',      category: TargetFieldCategory.RESULT, alias: '产量(质量)',       strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.02) },
    { code: 'rs_output_volume',   field_code: 'output_volume',    category: TargetFieldCategory.RESULT, alias: '产量(体积)',       strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.02) },
    { code: 'rs_waste_volume',    field_code: 'waste_volume',     category: TargetFieldCategory.RESULT, alias: '废料量',           strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.03) },
    { code: 'rs_byproduct_mass',  field_code: 'byproduct_mass',   category: TargetFieldCategory.RESULT, alias: '副产品量',         strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.03) },

    // ── P2：关键质量指标，区间裁剪 ──
    { code: 'rs_yield',           field_code: 'yield',            category: TargetFieldCategory.RESULT, alias: '收率',             strategy: DesensitizationStrategyType.RANGE_CLIPPING, allow: true },
    { code: 'rs_conversion',      field_code: 'conversion',       category: TargetFieldCategory.RESULT, alias: '转化率',           strategy: DesensitizationStrategyType.RANGE_CLIPPING, allow: true },
    { code: 'rs_purity',          field_code: 'purity',           category: TargetFieldCategory.RESULT, alias: '阶段纯度',         strategy: DesensitizationStrategyType.RANGE_CLIPPING, allow: true },
    { code: 'rs_selectivity',     field_code: 'selectivity',      category: TargetFieldCategory.RESULT, alias: '阶段选择性',       strategy: DesensitizationStrategyType.RANGE_CLIPPING, allow: true },
    { code: 'rs_efficiency',      field_code: 'efficiency',       category: TargetFieldCategory.RESULT, alias: '阶段效率',         strategy: DesensitizationStrategyType.RANGE_CLIPPING, allow: true },
    { code: 'rs_reaction_heat',   field_code: 'reaction_heat',    category: TargetFieldCategory.RESULT, alias: '反应热',           strategy: DesensitizationStrategyType.RANGE_CLIPPING, allow: true },

    // ════════════════════════════════════════════
    // 产品指标 product
    // ════════════════════════════════════════════

    // ── P0：商业机密，禁止外发 ──
    { code: 'pd_grade',           field_code: 'grade',            category: TargetFieldCategory.PRODUCT, alias: '产品等级/牌号',   strategy: DesensitizationStrategyType.MASK, allow: false },
    { code: 'pd_batch_code',      field_code: 'batch_code',       category: TargetFieldCategory.PRODUCT, alias: '产品批次号',      strategy: DesensitizationStrategyType.MASK, allow: false },
    { code: 'pd_customer_code',   field_code: 'customer_code',    category: TargetFieldCategory.PRODUCT, alias: '客户编码',        strategy: DesensitizationStrategyType.MASK, allow: false },
    { code: 'pd_sales_price',     field_code: 'sales_price',      category: TargetFieldCategory.PRODUCT, alias: '销售价格',        strategy: DesensitizationStrategyType.MASK, allow: false },
    { code: 'pd_certification_no',field_code: 'certification_no', category: TargetFieldCategory.PRODUCT, alias: '认证编号',        strategy: DesensitizationStrategyType.MASK, allow: false },
    { code: 'pd_certificate_no',  field_code: 'certificate_no',   category: TargetFieldCategory.PRODUCT, alias: '合格证号',        strategy: DesensitizationStrategyType.MASK, allow: false },
    { code: 'pd_order_number',    field_code: 'order_number',     category: TargetFieldCategory.PRODUCT, alias: '订单号',          strategy: DesensitizationStrategyType.MASK, allow: false },

    // ── P1：通用物性参数，统计扰动 ──
    { code: 'pd_moisture',        field_code: 'moisture',         category: TargetFieldCategory.PRODUCT, alias: '产品水分',        strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.02) },
    { code: 'pd_density',         field_code: 'density',          category: TargetFieldCategory.PRODUCT, alias: '产品密度',        strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.01) },
    { code: 'pd_viscosity',       field_code: 'viscosity',        category: TargetFieldCategory.PRODUCT, alias: '产品粘度',        strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.02) },
    { code: 'pd_temperature',     field_code: 'temperature',      category: TargetFieldCategory.PRODUCT, alias: '产品温度',        strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.02) },
    { code: 'pd_ph',              field_code: 'pH',               category: TargetFieldCategory.PRODUCT, alias: '产品pH',          strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.01) },
    { code: 'pd_conductivity',    field_code: 'conductivity',     category: TargetFieldCategory.PRODUCT, alias: '产品电导率',      strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.02) },
    { code: 'pd_ash_content',     field_code: 'ash_content',      category: TargetFieldCategory.PRODUCT, alias: '产品灰分',        strategy: DesensitizationStrategyType.STATISTICAL_PERTURBATION, allow: true, config: perturbCfg(0.02) },

    // ── P2：核心质量指标，区间裁剪 ──
    { code: 'pd_purity',          field_code: 'purity',           category: TargetFieldCategory.PRODUCT, alias: '产品纯度',        strategy: DesensitizationStrategyType.RANGE_CLIPPING, allow: true },
    { code: 'pd_yield',           field_code: 'yield',            category: TargetFieldCategory.PRODUCT, alias: '产品收率',        strategy: DesensitizationStrategyType.RANGE_CLIPPING, allow: true },
    { code: 'pd_concentration',   field_code: 'concentration',    category: TargetFieldCategory.PRODUCT, alias: '产品浓度',        strategy: DesensitizationStrategyType.RANGE_CLIPPING, allow: true },
    { code: 'pd_purity_index',    field_code: 'purity_index',     category: TargetFieldCategory.PRODUCT, alias: '纯度指数',        strategy: DesensitizationStrategyType.RANGE_CLIPPING, allow: true },
    { code: 'pd_quality_index',   field_code: 'quality_index',    category: TargetFieldCategory.PRODUCT, alias: '质量指数',        strategy: DesensitizationStrategyType.RANGE_CLIPPING, allow: true },

    // ── P3：外观描述，原值直传 ──
    { code: 'pd_color',           field_code: 'color',            category: TargetFieldCategory.PRODUCT, alias: '颜色/色号',       strategy: DesensitizationStrategyType.NO_CHANGE, allow: true },
    { code: 'pd_appearance',      field_code: 'appearance',       category: TargetFieldCategory.PRODUCT, alias: '外观',            strategy: DesensitizationStrategyType.NO_CHANGE, allow: true },
    { code: 'pd_odor',            field_code: 'odor',             category: TargetFieldCategory.PRODUCT, alias: '气味',            strategy: DesensitizationStrategyType.NO_CHANGE, allow: true },
    { code: 'pd_state',           field_code: 'state',            category: TargetFieldCategory.PRODUCT, alias: '物态',            strategy: DesensitizationStrategyType.NO_CHANGE, allow: true },
  ];

  for (const r of seedRules) {
    try {
      auditRepository.createDesensitizationRule({
        rule_code: r.code,
        target_field_code: r.field_code,
        target_field_category: r.category as any,
        alias_field_name: r.alias,
        strategy_type: r.strategy as any,
        allow_external_send: r.allow,
        strategy_config_json: r.config || null,
        enabled: true,
      });
    } catch {
      // 忽略重复插入（rule_code 唯一约束）
    }
  }
}

/**
 * 预制脱敏策略模板（仅当模板表为空时写入）
 * 五套模板覆盖常见化工分析场景，引用已播种的脱敏规则
 */
function initializeDefaultStrategyTemplates(): void {
  const existingTemplates = auditRepository.listStrategyTemplates();
  if (existingTemplates.length > 0) return; // 已有模板，不覆盖

  // 按 rule_code 建立查找表
  const allRules = auditRepository.listDesensitizationRules();
  const ruleByCode = new Map<string, number>();
  for (const r of allRules) {
    ruleByCode.set(r.rule_code, r.id);
  }

  // 辅助：按 rule_code 数组取对应 ID（忽略不存在的规则）
  const pick = (...codes: string[]): number[] =>
    codes.map(c => ruleByCode.get(c)).filter((id): id is number => id !== undefined);

  const templates: Array<{
    template_code: string;
    template_name: string;
    scenario_type: ScenarioType;
    description: string;
    enabled: boolean;
    rule_ids: number[];
  }> = [
    // ─── 模板1：化工通用标准 ───────────────────────────────────────
    {
      template_code: 'general_standard',
      template_name: '化工通用标准模板',
      scenario_type: ScenarioType.GENERAL,
      description: '适用于一般化工分析场景的均衡脱敏策略。供应商、批次号、价格等商业信息屏蔽（P0）；核心质量指标使用统计扰动（P1）；关键比例参数使用区间裁剪（P2）；产品外观描述原值传递（P3）。适合内部分析和日常决策支持。',
      enabled: true,
      rule_ids: pick(
        // 原料 P1
        'rm_purity', 'rm_moisture', 'rm_concentration', 'rm_density', 'rm_ph',
        'rm_acidity', 'rm_alkalinity', 'rm_conductivity', 'rm_viscosity',
        // 原料 P2
        'rm_metal_content', 'rm_catalyst_content', 'rm_impurity_content',
        // 工艺 P1
        'mt_temperature', 'mt_pressure', 'mt_flow_rate', 'mt_reaction_time',
        'mt_ph', 'mt_residence_time', 'mt_feed_rate', 'mt_reaction_temp',
        // 工艺 P2
        'mt_reflux_ratio', 'mt_catalyst_ratio', 'mt_conversion_rate',
        'mt_yield', 'mt_molar_ratio', 'mt_selectivity',
        // 阶段结果 P1
        'rs_output_mass', 'rs_output_volume',
        // 阶段结果 P2
        'rs_yield', 'rs_purity', 'rs_efficiency',
        // 产品 P1
        'pd_moisture', 'pd_density', 'pd_ph',
        // 产品 P2
        'pd_purity', 'pd_concentration', 'pd_quality_index',
        // 产品 P3
        'pd_color', 'pd_appearance', 'pd_state',
      ),
    },

    // ─── 模板2：高保密模式 ────────────────────────────────────────
    {
      template_code: 'high_security',
      template_name: '高保密模式模板',
      scenario_type: ScenarioType.GENERAL,
      description: '适用于高度敏感场景（外部合作商、监管审计）。几乎所有原料指标屏蔽或高噪声扰动，工艺参数仅保留温度/压力/流量的扰动值，比例类参数全部区间裁剪，产品核心指标区间裁剪，商业信息全面屏蔽。最大程度防止信息泄露。',
      enabled: true,
      rule_ids: pick(
        // 原料商业信息 P0（全部屏蔽）
        'rm_price', 'rm_cost', 'rm_supplier', 'rm_supplier_code',
        'rm_batch_code', 'rm_batch_number', 'rm_contract_number', 'rm_lot_number', 'rm_origin',
        // 原料质量 P1（高噪声扰动）
        'rm_purity', 'rm_moisture', 'rm_concentration', 'rm_density',
        // 原料比例 P2
        'rm_metal_content', 'rm_catalyst_content', 'rm_impurity_content', 'rm_chloride',
        // 工艺基础参数 P1
        'mt_temperature', 'mt_pressure', 'mt_flow_rate',
        // 工艺关键比例 P2
        'mt_reflux_ratio', 'mt_catalyst_ratio', 'mt_conversion_rate',
        'mt_yield', 'mt_molar_ratio',
        // 阶段结果 P2
        'rs_yield', 'rs_conversion', 'rs_purity',
        // 产品商业信息 P0
        'pd_grade', 'pd_batch_code', 'pd_customer_code',
        'pd_sales_price', 'pd_certification_no', 'pd_certificate_no', 'pd_order_number',
        // 产品质量 P2
        'pd_purity', 'pd_concentration', 'pd_quality_index',
      ),
    },

    // ─── 模板3：质量预测分析 ──────────────────────────────────────
    {
      template_code: 'quality_prediction',
      template_name: '质量预测分析模板',
      scenario_type: ScenarioType.QUALITY_PREDICTION,
      description: '专用于产品质量预测任务。原料各项质量指标全面开放（统计扰动），工艺参数保留关键温度/压力/催化剂监控项，阶段结果全面展示，产品质量指标使用区间裁剪保护绝对数值，外观描述原值传递。为ML质量预测模型提供最丰富的特征数据。',
      enabled: true,
      rule_ids: pick(
        // 原料质量全系列 P1
        'rm_purity', 'rm_moisture', 'rm_particle_size', 'rm_concentration', 'rm_density',
        'rm_viscosity', 'rm_ash_content', 'rm_sulfur_content', 'rm_nitrogen_content',
        'rm_carbon_content', 'rm_ph', 'rm_acidity', 'rm_alkalinity', 'rm_conductivity',
        // 原料比例 P2
        'rm_metal_content', 'rm_impurity_content', 'rm_catalyst_content',
        // 工艺关键参数 P1
        'mt_temperature', 'mt_pressure', 'mt_reaction_time', 'mt_ph',
        'mt_reaction_temp', 'mt_agitation_speed', 'mt_inlet_temp', 'mt_outlet_temp',
        // 工艺关键比例 P2
        'mt_catalyst_ratio', 'mt_conversion_rate', 'mt_yield', 'mt_selectivity', 'mt_molar_ratio',
        // 阶段结果全系列
        'rs_output_mass', 'rs_output_volume', 'rs_waste_volume', 'rs_byproduct_mass',
        'rs_yield', 'rs_conversion', 'rs_purity', 'rs_selectivity', 'rs_efficiency', 'rs_reaction_heat',
        // 产品物性 P1
        'pd_moisture', 'pd_density', 'pd_viscosity', 'pd_ph', 'pd_conductivity', 'pd_ash_content',
        // 产品质量 P2
        'pd_purity', 'pd_yield', 'pd_concentration', 'pd_purity_index', 'pd_quality_index',
        // 产品外观 P3
        'pd_color', 'pd_appearance', 'pd_odor', 'pd_state',
      ),
    },

    // ─── 模板4：原料分析专用 ──────────────────────────────────────
    {
      template_code: 'raw_material_analysis',
      template_name: '原料分析专用模板',
      scenario_type: ScenarioType.RAW_MATERIAL_ANALYSIS,
      description: '专用于原料反推分析任务。原料各项质量指标全面开放（统计扰动），重点展示成分、物性、纯度等影响工艺的关键指标；工艺参数仅保留与原料直接相关的约束指标；产品指标使用区间裁剪；供应商、批次号、价格等商业信息全面屏蔽。',
      enabled: true,
      rule_ids: pick(
        // 原料质量全系列 P1（核心开放项）
        'rm_purity', 'rm_moisture', 'rm_particle_size', 'rm_concentration', 'rm_density',
        'rm_viscosity', 'rm_ash_content', 'rm_sulfur_content', 'rm_nitrogen_content',
        'rm_carbon_content', 'rm_hydrogen_content', 'rm_oxygen_content',
        'rm_water_content', 'rm_solid_content',
        'rm_ph', 'rm_boiling_point', 'rm_melting_point', 'rm_flash_point',
        'rm_acidity', 'rm_alkalinity', 'rm_conductivity',
        // 原料比例 P2
        'rm_metal_content', 'rm_catalyst_content', 'rm_impurity_content', 'rm_chloride',
        // 工艺约束参数 P1（与原料相关）
        'mt_temperature', 'mt_pressure', 'mt_flow_rate', 'mt_feed_rate', 'mt_reaction_temp',
        // 工艺比例约束 P2
        'mt_catalyst_ratio', 'mt_molar_ratio', 'mt_mass_ratio', 'mt_volume_ratio',
        // 阶段结果 P1+P2
        'rs_output_mass', 'rs_yield', 'rs_conversion', 'rs_purity',
        // 产品质量 P2
        'pd_purity', 'pd_concentration', 'pd_quality_index', 'pd_yield',
      ),
    },

    // ─── 模板5：工艺优化分析 ──────────────────────────────────────
    {
      template_code: 'process_adjustment',
      template_name: '工艺优化分析模板',
      scenario_type: ScenarioType.PROCESS_ADJUSTMENT,
      description: '专用于工艺参数调优和工艺反推任务。工艺参数全面开放（统计扰动），覆盖温度/压力/流量/时间/转速等全系列监控点；关键比例参数区间裁剪；产品质量全面展示；原料仅保留影响工艺的质量相关指标。为工艺寻优提供最完整的参数视图。',
      enabled: true,
      rule_ids: pick(
        // 原料质量核心 P1
        'rm_purity', 'rm_moisture', 'rm_concentration', 'rm_density', 'rm_ph',
        // 原料比例约束 P2
        'rm_catalyst_content', 'rm_impurity_content',
        // 工艺参数全系列 P1（全面开放）
        'mt_temperature', 'mt_pressure', 'mt_flow_rate', 'mt_reaction_time',
        'mt_agitation_speed', 'mt_ph', 'mt_residence_time', 'mt_feed_rate', 'mt_liquid_level',
        'mt_inlet_temp', 'mt_outlet_temp', 'mt_reaction_temp',
        'mt_inlet_pressure', 'mt_outlet_pressure',
        'mt_cooling_temp', 'mt_heating_temp', 'mt_steam_pressure', 'mt_steam_flow',
        'mt_cooling_flow', 'mt_air_flow', 'mt_nitrogen_flow', 'mt_oxygen_flow',
        'mt_vacuum_degree', 'mt_rotation_speed', 'mt_power', 'mt_current',
        'mt_reaction_ph', 'mt_dosing_rate', 'mt_cycle_time',
        // 工艺关键比例 P2
        'mt_reflux_ratio', 'mt_catalyst_ratio', 'mt_catalyst_amount', 'mt_solvent_ratio',
        'mt_conversion_rate', 'mt_selectivity', 'mt_yield', 'mt_reaction_rate',
        'mt_efficiency', 'mt_molar_ratio', 'mt_mass_ratio', 'mt_volume_ratio',
        // 阶段结果全系列
        'rs_output_mass', 'rs_output_volume', 'rs_waste_volume', 'rs_byproduct_mass',
        'rs_yield', 'rs_conversion', 'rs_purity', 'rs_selectivity', 'rs_efficiency', 'rs_reaction_heat',
        // 产品物性 P1
        'pd_moisture', 'pd_density', 'pd_viscosity', 'pd_ph', 'pd_conductivity',
        // 产品质量 P2
        'pd_purity', 'pd_yield', 'pd_concentration', 'pd_purity_index', 'pd_quality_index',
        // 产品外观 P3
        'pd_color', 'pd_appearance', 'pd_state',
      ),
    },
  ];

  for (const t of templates) {
    try {
      auditRepository.createStrategyTemplate(t);
    } catch {
      // 忽略重复插入（template_code 唯一约束）
    }
  }
}

/**
 * 三.3：开箱即用的「任务类型 → 策略模板」默认激活映射。
 * 任务类型枚举（target_achievement 等）与模板 scenario_type 命名不对齐，
 * 若不预置映射，所有任务类型槽位都显示「未激活」、统一回退 global，
 * 用户会感到「策略模板跟任务类型不对应」。此处按语义为每个任务类型预绑一套最贴切模板。
 * 仅在激活表为空时写入（首次播种或老库尚未配置），绝不覆盖用户后续的手动激活选择，
 * 故独立于 initializeDefaultStrategyTemplates 的「模板已存在即早返回」之外单独执行。
 */
function initializeDefaultTemplateActivations(): void {
  try {
    const created = auditRepository.listStrategyTemplates();
    if (created.length === 0) return; // 尚无模板可绑
    const idByCode = new Map<string, number>();
    for (const tpl of created) idByCode.set(tpl.template_code, tpl.id);
    // 策略模板存在两套种子码：本文件 initializeDefaultStrategyTemplates 的语义码
    //（general_standard 等）与 db-migrations 早期空表种子的 tpl_* 码。全新库上后者
    // 先落库、前者因表非空跳过，故每类按候选链依次解析，两套码任一存在都能绑上。
    const GENERAL = ['general_standard', 'tpl_general_desens'];
    const QUALITY = ['quality_prediction', 'tpl_quality_pred'];
    const PROCESS = ['process_adjustment', 'tpl_process_adj'];
    const RAW     = ['raw_material_analysis', 'tpl_raw_material'];
    const resolve = (codes: string[]): number | null => {
      for (const c of codes) {
        const id = idByCode.get(c);
        if (id != null) return id;
      }
      return null;
    };
    const activate = (taskType: string, codes: string[]): void => {
      const tid = resolve(codes) ?? resolve(GENERAL);
      if (tid != null) {
        try { auditRepository.activateTemplateForTaskType(taskType, tid, 'system_seed'); } catch { /* 忽略 */ }
      }
    };

    const existingTypes = new Set(auditRepository.listTemplateActivations().map(a => a.task_type));

    // 经典 5 类 + global：仅激活表全空时播默认映射（用户/系统已有映射不动）
    if (existingTypes.size === 0) {
      activate('target_achievement', QUALITY);    // 目标达成 → 质量预测分析
      activate('current_optimization', PROCESS);  // 当前优化 → 工艺优化分析
      activate('raw_material_reverse', RAW);      // 原料反推 → 原料分析专用
      activate('process_reverse', PROCESS);       // 工艺反推 → 工艺优化分析
      activate('review_diagnosis', GENERAL);      // 复盘诊断 → 化工通用标准
      activate('global', GENERAL);                // 全局兜底 → 化工通用标准
    }

    // V6.8 S4-2b（S4-2a 复核移交④）：放大推演预绑「工艺优化」脱敏模板，不再回退 global 兜底。
    // 与经济 3 类同一做法：一次性补种（settings 标记），老库升级也能拿到默认绑定；只填空槽、不覆盖
    // 用户已有的手动激活，补过之后用户改绑 / 停用均不再重播。放大推演的外发内容本质是参数调整方向类任务。
    const SCALEUP_FLAG = 'seed_scaleup_deduction_strategy_activation_done';
    if (settingsRepository.get(SCALEUP_FLAG) !== '1') {
      if (!existingTypes.has('scale_up_deduction')) activate('scale_up_deduction', PROCESS);
      settingsRepository.set(SCALEUP_FLAG, '1');
    }

    // V4.0 C2 经济 3 类 → 工艺优化模板（价值优化外发内容本质是参数调整方向类任务）。
    // 一次性补种（settings 标记），老库升级也能拿到默认绑定；仅填空槽不覆盖，
    // 补过之后用户改绑/停用均不再重播。
    const ECON_FLAG = 'seed_econ_strategy_activation_done';
    // E1/T1-8（方案 §2.9 ⑥）：经济下线时不再补种价值优化三类的策略激活映射。
    // 不写 settings 标记——开关翻回来时这一次性补种还要能补上。
    if (isEconomicsEnabled() && settingsRepository.get(ECON_FLAG) !== '1') {
      for (const tt of ['profit_max', 'energy_min', 'cost_min']) {
        if (!existingTypes.has(tt)) activate(tt, PROCESS);
      }
      settingsRepository.set(ECON_FLAG, '1');
    }
  } catch { /* 激活映射播种失败不阻断主流程 */ }
}
