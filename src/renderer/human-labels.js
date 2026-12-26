'use strict';
/**
 * V6.7 D1/D2 · 人语标签唯一注册表
 *
 * ── 为什么要有这个文件 ─────────────────────────────────────────────────────
 * 共同工程契约 §二.1 早就写着「人语优先：业务界面优先显示中文名称，编码只作次要标注」，
 * 但映射表一直**散落在各个页面文件里**，于是：
 *   · `REVIEW_COMPLETED: '完成复盘'` 在 page-audit-center.js 里有，任务报告页却直接
 *     `return r.action_code`，上屏就是裸英文码；
 *   · `actionDirectionLabel()` 已经挂在 window 上，报告页还是自己打 `increase`；
 *   · 同一个 `expert_decision_status='rejected'`，界面上有四种呈现：
 *     已拒绝 / 已驳回 / 建议被驳回 / 裸 `rejected`；
 *   · 2026-09-12 实机普查：`audit_logs` 里 **91.7%（6686/7293）的行显示的是裸英文码**，
 *     出现的 17 种动作码只有 2 种被映射；源码里 174 个动作码有 109 个没有中文名。
 * 根因不是"漏了几条"，是**没有单一事实源、也没有门**。本文件就是那个事实源，
 * 配套的门是 `npm run human:label-check`（新增动作码未登记中文名即红）。
 *
 * ── 用法 ───────────────────────────────────────────────────────────────────
 *   HumanLabels.audit('REVIEW_COMPLETED')              → '完成复盘'
 *   HumanLabels.enumLabel('decision', 'rejected')      → '已驳回'
 *   HumanLabels.enumLabel('batchStatus', 'confirmed')  → '已确认'
 * 三个函数都**保底返回原值**（未登记时原样显示代号），不抛异常、不显示空白——
 * 未登记是门要拦的事，不是运行期要炸的事。
 *
 * ── i18n ───────────────────────────────────────────────────────────────────
 * 值是中文，调用方按既有约定包 `t(...)`；英文词条由 `npm run human:label-sync-i18n`
 * 从本文件的 EN 表生成进 `locales/en.js`，门会校验两边一致，杜绝漂移。
 */
(function (root) {
  // ══ 审计动作码 → 中文 ══════════════════════════════════════════════════════
  // 顺序按业务域分组，方便新增时找位置。**新增审计动作码必须同批登记在这里**。
  var AUDIT = {
    // ── 任务主链路 ──
    TASK_CREATED: '创建任务', TASK_UPDATED: '更新任务', TASK_SUBMITTED: '提交任务',
    TASK_ARCHIVED: '任务归档', OUTBOUND_FIELDS_CONFIRMED: '确认外发字段',
      OUTBOUND_PREVIEW_CONFIRMED: '确认完整外发请求',
      OUTBOUND_PREVIEW_AUTO_BOUND: '本轮自动沿用外发确认',
      LOCAL_ENDPOINT_REJECTED: '本地模型地址不在本机或内网，已拒绝发送',
    TASK_FILE_EVIDENCE_DEVIATED: '文件证据快照发生手工偏离',
    ML_FEATURE_SCHEMA_DRIFT_ALERT: '模型特征契约漂移告警',
    EXECUTION_VALUE_CONFIRMED: '确认执行值', FEEDBACK_COMPLETED: '反馈完成',
    execution_feedback_submitted: '提交执行反馈',
    REVIEW_STARTED: '开始复盘', REVIEW_COMPLETED: '完成复盘', EXPERIENCE_CREATED: '创建经验',
    // ── 建议与决策 ──
    RECOMMENDATION_ACCEPTED: '采纳建议', RECOMMENDATION_PARTIALLY_ACCEPTED: '部分采纳',
    RECOMMENDATION_REJECTED: '驳回建议',
    RECOMMENDATION_ACTION_PACKAGE_RECORDED: '记录建议动作包',
    RECOMMENDATION_EFFECTIVENESS_RECORDED: '记录建议有效性',
    RECOMMENDATION_MAX_STEP_CLIPPED: '建议步长超限已截断',
    RECOMMENDATION_MAX_STEP_BASELINE_MISSING: '建议步长缺少基准值',
    RECOMMENDATION_NON_MV_FILTERED: '过滤不可调字段建议',
    RECOMMENDATION_DIRECTION_VS_CURRENT_VALUE_CONFLICT: '建议方向与当前值冲突',
    DECISION_RECEIPT_SEALED: '封存决策回执',
    PRODUCTION_DEGRADED_RECOMMENDATION_BLOCKED: '降级态建议已阻断',
    PRODUCTION_OOD_RECOMMENDATION_BLOCKED: '分布外建议已阻断',
    // ── 大模型调用 ──
    MODEL_CALL_STARTED: '模型调用开始', MODEL_CALL_RETRYING: '模型调用重试',
    MODEL_CALL_SUCCEEDED: '模型调用成功', MODEL_CALL_FAILED: '模型调用失败',
    MODEL_CALL_CANCELLED: '模型调用已取消',
    MULTI_MODEL_DISPATCH_STARTED: '多模型分发开始',
    MODEL_PROVIDER_ACTIVATED: '启用模型服务商',
    ROUTING_CONFIG_UPDATED: '更新路由配置',
    TOOL_ROUND_DONE: '工具轮次完成',
    TWO_STAGE_DEGRADED: '两段式降级', TWO_STAGE_DIAGNOSIS_DONE: '两段式诊断完成',
    // ── 外发与合规 ──
    OUTBOUND_APPROVED: '批准外发', OUTBOUND_REJECTED: '拒绝外发',
    OUTBOUND_APPROVAL_CONSUMED: '核销外发授权',
    OUTBOUND_APPROVAL_CONSUME_FAILED: '核销外发授权失败',
    OUTBOUND_APPROVAL_CREATE_FAILED: '创建外发授权失败',
    OUTBOUND_BUDGET_EXCEEDED: '外发预算超限',
    OUTBOUND_CANARY_MODE_UPDATED: '更新金丝雀模式',
    CANARY_BLOCKED: '金丝雀拦截', CANARY_ERROR_BLOCKED: '金丝雀异常拦截',
    C5_OUTBOUND_CONTEXT_BLOCKED: '外发上下文已阻断',
    C5_OUTBOUND_CONTEXT_COMPILATION_FAILED: '外发上下文编译失败',
    C5_RESPONSE_EVIDENCE_BLOCKED: '响应证据不足已阻断',
    DP_BUDGET_EXHAUSTED: '差分隐私预算耗尽', DP_BUDGET_LIMIT_UPDATED: '更新差分隐私预算上限',
    OUTBOUND_BLOCKED_LOCAL_ONLY: '仅本地分析锁拦截外发',
    // ── 脱敏与分级 ──
    desensitization_restore: '脱敏还原', RESTORE_UNCLASSIFIED_FIELDS: '还原未分级字段',
    NARRATIVE_COORDINATE_REVIEW: '建议说明数值复核',
    DIMENSIONLESS_RESTORED: '无量纲还原', CRITICAL_RECOVERY_OVERFLOW: '关键还原溢出',
    DESEN_RULE_DELETED: '删除脱敏规则', DESENSITIZATION_CONFIG_INVALID: '脱敏配置无效',
    FIELD_CLASSIFICATION_DELETED: '删除字段分级', FIELD_CLASSIFICATION_TOGGLED: '切换字段分级启用',
    // ── 权限与账号 ──
    LOGIN_SUCCESS: '登录成功', LOGIN_FAILED: '登录失败',
    INITIAL_ADMIN_CREATED: '创建初始管理员',
    USER_CREATED: '创建用户', USER_UPDATED: '更新用户', USER_PASSWORD_RESET: '重置用户密码',
    OWN_PASSWORD_CHANGED: '修改本人密码',
    SUPER_DEV_PASSWORD_SET: '设置超级开发密码', BACKUP_PASSWORD_SET: '设置备份密码',
    PROTECTED_SECRET_ROTATED: '轮换受保护密钥',
    capability_request_approved: '高危授权通过', capability_request_failed: '高危授权申请失败',
    capability_auto_granted: '高危授权自动签发（单机档位）',
    SESSION_AUTO_LOCKED: '空闲自动锁屏',
    capability_rejected: '高危授权被拒',
    ACCESS_SCOPE_GRANTED: '授予访问范围', ACCESS_SCOPE_REVOKED: '收回访问范围',
    GOVERNANCE_ACCESS_GRANTED: '授予治理访问权', GOVERNANCE_ACCESS_REVOKED: '收回治理访问权',
    entity_access_refused: '实体访问被拒', entity_access_admin_bypass: '管理员越权访问放行',
    production_batch_scope_admin_bypass: '管理员绕过批次范围',
    IPC_UNAUTHORIZED_SENDER: '非法来源调用拦截', IPC_RATE_LIMIT_HIT: '触发限流',
    // ── 备份与完整性 ──
    // V6.7 J65：这两条此前藏在裸 SQL 字符串里（`VALUES ('OWNERSHIP_BACKFILL_DONE', …)`），
    // 动作码普查扫不到，于是一直没有中文名。审计写入收口到唯一入口、改成对象字面量之后
    // 被普查抓住——不是新增的动作，是本来就该有中文名的两条被照出来了。
    OWNERSHIP_BACKFILL_DONE: '任务归属回填完成',
    PRODUCTION_PROVENANCE_MISSING_BLOCKED: '生产模式阻断：数据来源缺失',
    DATABASE_BACKUP_CREATED: '创建数据库备份', DATABASE_BACKUP_RESTORED: '恢复数据库备份',
    BACKUP_POLICY_UPDATED: '更新备份策略', BACKUP_HISTORY_CLEARED: '清空备份历史',
    BACKUP_RESTORE_PREFLIGHT: '恢复前预检',
    BACKUP_PASSWORD_LEGACY_MIGRATED: '迁移旧备份口令',
    DATABASE_CLEARED: '清空数据库', WATCHDOG_RESET: '看门狗重置',
    // ── 数据接入与映射 ──
    HISTORIAN_BINDING_RECALCULATED: '更正对应后重算',
    HISTORIAN_IMPORT: '导入历史数据', HISTORIAN_DELETE: '删除历史数据',
    HISTORIAN_WINDOW_CONFIRMED: '确认稳态窗', HISTORIAN_LABELS_PAIRED: '时滞配对',
    ENGINE_STEADY_WINDOW_DETECTED: '数据引擎检测稳态窗',
    ENGINE_STEADY_WINDOW_CONFIRMED: '数据引擎确认稳态数据归属',
    FILE_TASK_BATCH_ALIGNMENT_RECORDED: '记录文件来源任务批次对齐',
    TASK_IMPORT_RECEIPT_LINKED: '关联导入回执与分析任务',
    LIMS_FILE_IMPORT: '导入化验文件',
    SCALEUP_DEDUCTION_TASK_CREATED: '创建放大推演任务',
    SCALEUP_DEDUCTION_ML_PRIOR: '放大推演模型先验',
    SCALEUP_DEDUCTION_STEP_RULE_SKIPPED: '放大推演停用单步幅度规则',
    LAB_REPORT_WRITE_TASK: '化验报告写入任务', LAB_REPORT_WRITE_HISTORIAN: '化验报告写入历史库',
    SOURCE_PROFILE_DRAFT_SAVED: '保存来源档案草稿', SOURCE_PROFILE_PUBLISHED: '发布来源档案',
    SOURCE_PROFILE_HEADER_FINGERPRINT_BOUND: '认领来源档案表头',
    SOURCE_PROFILE_DISABLED: '停用来源档案',
    SOURCE_MAPPING_REVISION_PUBLISHED: '发布映射规则版本',
    SOURCE_MAPPING_REVISION_REVOKED: '撤销映射规则版本',
    MAPPING_RECEIPT_FROZEN: '冻结映射回执', MAPPING_BACKFILL_COMPLETED: '映射回填完成',
    MAPPING_EXCEPTION_SUBMITTED: '提交映射异常', MAPPING_EXCEPTION_ASSIGNED: '指派映射异常',
    MAPPING_EXCEPTION_RULE_PROPOSED: '提出映射异常规则',
    MAPPING_EXCEPTION_RULE_APPROVED: '批准映射异常规则',
    MAPPING_EXCEPTION_MATERIALIZED: '落实映射异常规则',
    HANDOVER_FACTS_IMPORTED: '导入交接班事实',
    OFFLINE_CDP_EXPORTED: '导出离线数据包', OFFLINE_RESULT_RECEIVED: '接收离线结果',
    OFFLINE_IMPORT_VERIFIED: '离线导入校验通过', OFFLINE_IMPORT_REJECTED: '离线导入被拒',
    OFFLINE_IMPORT_SOFT_WARNING_PASSED: '离线导入放行软警告建议', OFFLINE_IMPORT_HARD_VIOLATION_DROPPED: '离线导入剔除硬违规建议',
    OFFLINE_IMPORT_VERIFIER_NOT_CORROBORATED: '离线导入未获本地佐证（已放行并留痕）',
    OFFLINE_GRAPH_PARSE_SKIPPED: '离线回包图谱解析跳过', OFFLINE_GRAPH_LOOSE_PARSE_SKIP: '离线回包图谱宽松解析跳过',
    COLLAB_PACK_EXPORTED: '导出协同包', COLLAB_PACK_IMPORTED: '导入协同包',
    INDUSTRY_PACK_EXPORTED: '导出行业包', INDUSTRY_PACK_IMPORTED: '导入行业包',
    // ── 生产批次与证据 ──
    PRODUCTION_BATCH_DRAFT_UPDATED: '更新生产批次草稿',
    PRODUCTION_BATCH_ASSEMBLY_CONFIRMED: '确认批次组装',
    PRODUCTION_BATCH_CONFIRMED: '确认生产批次',
    PRODUCTION_BATCH_TASK_CREATED: '由批次创建任务',
    GRAPH_TASK_FROM_FILE_EVIDENCE: '由图谱子图按文件来源证据创建任务',
    PRODUCTION_BATCH_TASK_ASSIGNED: '指派批次任务',
    PRODUCTION_EVIDENCE_SNAPSHOT_CREATED: '生成生产证据快照',
    PRODUCTION_EVIDENCE_SNAPSHOT_AUTOPUBLISHED: '自动发布生产证据快照',
    PRODUCTION_EVIDENCE_SNAPSHOT_V2_PUBLISHED: '发布生产证据快照（v2）',
    EQUIPMENT_HEALTH_EVIDENCE_RECORDED: '记录设备健康证据',
    BATCH_QUALITY_EVENTS_BOUND: '绑定批次质量事件',
    BATCH_QUALITY_EVENTS_RESOLVED: '处置批次质量事件',
    DATA_QUALITY_EVENTS_RESOLVED: '处置数据质量事件',
    PLANT_CALENDAR_UPSERTED: '保存工厂日历',
    CYCLE_STARTED: '开始运行周期', CYCLE_DELETED: '删除运行周期',
    HEALTH_BASELINE_RESET: '重置设备健康基准',
    MASS_BALANCE_VIOLATION: '质量平衡违规', HYDRAULIC_HEAD_WARNING: '液压头告警',
    RECONCILIATION_EXECUTED: '执行数据协调', RECONCILIATION_MODEL_APPROVED: '批准协调模型',
    // ── 规则与知识 ──
    CONSTRAINT_RULE_CREATED: '新建约束规则', CONSTRAINT_RULE_UPDATED: '更新约束规则',
    CONSTRAINT_RULE_DELETED: '删除约束规则',
    CONSTRAINT_RULE_DRAFT_CONFIRMED: '确认约束规则草稿',
    CONSTRAINT_RULE_DRAFT_IGNORED: '忽略约束规则草稿',
    CONSTRAINT_RULES_EXPORTED: '导出约束规则', CONSTRAINT_RULES_IMPORTED: '导入约束规则',
    CONSTRAINT_RULES_IMPORT_VALIDATION_FAILED: '约束规则导入校验失败',
    EXPRESSION_RULE_DELETED: '删除表达式规则',
    INDUSTRIAL_LIMIT_UPSERT: '保存物理极值', INDUSTRIAL_LIMIT_UPDATE: '更新物理极值',
    INDUSTRIAL_LIMIT_UPDATED: '更新物理极值', INDUSTRIAL_LIMIT_DELETE: '删除物理极值',
    KNOWLEDGE_DOC_ADDED: '新增知识文档', KNOWLEDGE_DOC_DELETED: '删除知识文档',
    EXPERT_EXPERIENCE_DELETED: '删除专家经验', EXPERIENCE_DRAFT_IGNORED: '忽略经验草稿',
    CASE_REVIEW_MARKED_GOLDEN: '标记黄金案例',
    PROMPT_DOMAIN_BLOCK_UPDATED: '更新领域提示词块',
    STRATEGY_TEMPLATE_ACTIVATED: '激活策略模板', STRATEGY_TEMPLATE_DEACTIVATED: '停用策略模板',
    STRATEGY_TEMPLATE_UPDATED: '修改策略模板', STRATEGY_TEMPLATE_DELETED: '删除策略模板',
    // ── 图谱 ──
    GRAPH_NODE_ADDED: '新增图谱节点', GRAPH_NODE_DELETED: '删除图谱节点',
    GRAPH_EDGE_ADDED: '新增图谱连线', GRAPH_EDGE_DELETED: '删除图谱连线',
    GRAPH_NODE_CONSTRAINTS_UPDATED: '修改设备物理约束', GRAPH_EDGE_DESIGN_UPDATED: '修改连线设计参数',
    GRAPH_MODE_ACTIVATED: '启用图谱模式', GRAPH_RESET_TO_BUILTIN: '图谱重置为内置',
    GRAPH_EMPTY_BLOCKED: '空图谱外发拦截', GRAPH_MODE_LOOSE_PARSE_SKIP: '图谱宽松解析跳过',
    GRAPH_MODE_RECOMMENDATION_SAVED: '保存图谱模式建议',
    GRAPH_QUERY_FAILED: '图谱查询失败',
    DXF_IMPORT_COMMITTED: '提交图纸(DXF)导入',
    DAG_TOPOLOGY_FUSION_UPDATED: '更新拓扑融合开关',
    NODE_CODE_RULE_UPDATED: '更新节点编码规则',
    // ── 机器学习 ──
    ML_MODEL_REGISTERED: '注册 ML 模型', ML_MODEL_APPROVED: '批准 ML 模型',
    ML_MODEL_VALIDATED: '验证 ML 模型', ML_MODEL_CARD_GENERATED: '生成模型卡',
    ML_MODEL_INDUSTRIAL_VALIDATION_RECORDED: '记录工业验证结果',
    ML_CHAMPION_DECISION_RECORDED: '记录冠军模型决策',
    ML_EXPERIMENT_PLAN_EXPORTED: '导出试验计划',
    ML_DISCOVERED_FORMULA_TO_KNOWLEDGE: '发现公式入知识库',
    ML_PREDICTION_NOT_USED: '本次未调用 ML 预测',
    ML_PREDICTION_READ_FAILED: 'ML 预测记录读取失败',
    ML_EVIDENCE_NOT_CAPTURED: '未留存 ML 决策证据',
    ML_PREDICT_SKIPPED_NO_PROCESS: '无工艺范围跳过预测',
    MODEL_QUALIFICATION_ASSESSED: '评估模型资格',
    MODEL_VALIDATION_RUN_RECORDED: '记录模型验证运行',
    CANDIDATE_ADMISSION_RECORDED: '记录候选准入',
    TRAINING_ADMISSION_APPROVED: '批准训练准入',
    PREDICTION_OBSERVATION_RECORDED: '记录预测观测',
    PREDICTION_OBSERVATION_ACTUAL_RECORDED: '回录预测实测值',
    PREDICTION_OBSERVATION_AUTO_SKIPPED: '预测台账自动登记被跳过',
    PREDICTION_OBSERVATION_ORIGIN_MARKED: '标记预测台账数据来源',
    LICENSE_IMPORTED: '导入许可证', LICENSE_IMPORT_FAILED: '许可证导入失败', LICENSE_REVOKED: '撤销许可证',
    // V6.7 J40 新增的两个码上一轮漏登记，审计中心会直接上屏裸英文（本轮 J43 收口时补）。
    ML_READINESS_THRESHOLDS_FROZEN: '冻结 ML 生产证据门槛',
    ML_READINESS_THRESHOLDS_SUPERSEDED: '停用旧 ML 证据门槛版本',
    // V6.8 S3-2（S3-b）：数据引擎系统身份与训练前预注册。
    ML_ENGINE_THRESHOLDS_PREREGISTERED: '数据引擎训练前预注册门槛',
    GOV_SYSTEM_ACTOR_FORBIDDEN: '拒绝冒用系统账号',
    TASK_BATCH_ALIGNMENT_AMBIGUOUS: '批次对齐有歧义（样本不入训练）',
    ML_MODEL_RETIRED: '模型退役',
    ML_MODEL_VERSIONS_PRUNED: '清理旧模型版本',
    ML_ENGINE_AUTO_RETIRED_ALERT: '数据引擎自动退回模型（管理员告警）',
    // ── 语料与蒸馏 ──
    CORPUS_VALIDATED: '验证语料', CORPUS_PREFERENCE_SET: '标注语料偏好',
    CORPUS_QUALITY_RECALCULATED: '重算语料质量',
    CORPUS_QUALITY_WEIGHTS_UPDATED: '更新语料质量权重',
    CORPUS_EXPORTED_SFT: '导出语料（SFT）', CORPUS_EXPORTED_DPO: '导出语料（DPO）',
    ORCHESTRATOR_DECISION_APPLIED: '应用编排决策', DPO_JUDGE_STORED: '存储DPO裁判',
    // ── 经济 ──
    ECONOMIC_RESULT_LAYER_RECORDED: '记录经济结果层',
    ECON_CONVERSION_FORMULA_APPROVED: '批准换算公式',
    ECON_FIELD_CONFIDENTIAL_MARKED: '标记经济字段机密',
    // ── 抽取与其他 ──
    OCR_EXTRACT: 'OCR识别', LLM_EXTRACT: '大模型抽取',
    SAFETY_BATCH_IMPORTED: '批量导入安全属性',
    LOCAL_TASK_NOTES_SAVED: '保存本地任务备注',
    // ── 演示语料专用（随 SYNTHETIC_DEMO 种子产生，正式环境不会出现）──
    V65_SYNTHETIC_DEMO_ECON_AUDIT: '演示数据·经济核算留痕',
  };

  // ══ 业务枚举 → 中文 ════════════════════════════════════════════════════════
  // 同一个值在不同页面必须是同一个说法。历史上 `rejected` 有四种呈现，就是缺这张表。
  var ENUMS = {
    // 专家对建议的决策（recommendations.expert_decision_status）
    decision: {
      pending: '待决策', accepted: '已采纳', partially_accepted: '部分采纳',
      rejected: '已驳回', deferred: '暂缓',
    },
    // 建议动作方向（recommendations.action_direction）
    direction: { increase: '升高', decrease: '降低', hold: '维持', maintain: '维持' },
    // 生产批次状态（production_batches.status）
    batchStatus: { draft: '草稿', confirmed: '已确认', locked: '已锁定', cancelled: '已作废' },
    // 决策流水线 / 长任务运行态
    runState: {
      PENDING: '等待中', QUEUED: '排队中', RUNNING: '运行中', COMPLETED: '已完成',
      SUCCEEDED: '已完成', FAILED: '已失败', CANCELLED: '已取消', BLOCKED: '已阻断',
      UNKNOWN: '未知', NOT_STARTED: '未开始',
    },
    // 严重度。两套取值域共用一个键：安全发现/告警用 critical/high/medium/low/info，
    // **数据质量事件用 critical/major/minor/info**（见 data-quality-gate-service 的定级规则）。
    // V6.7 J24：后两个此前没登记，于是「处理质量例外」抽屉里直接上屏 `major` / `minor`
    // 两个英文码——真机实测 200 条例外里 67 条如此。
    severity: {
      critical: '极高危', high: '高', medium: '中', low: '低', info: '提示',
      major: '严重', minor: '轻微',
    },
    // Z1 ㊹：图谱叠加与时间轴回放——此前直接上屏 UNKNOWN / OBSERVED / PARTIAL / NOT_APPLICABLE_FILE_EVIDENCE 等英文码
    // 字段决策角色（field_dictionary.decision_role）
    graphRole: {
      MV: '操纵变量', CV: '被控变量', DV: '扰动变量', QV: '质量变量', STATE: '状态量',
      OTHER: '其他', UNKNOWN: '未声明',
    },
    // 叠加槽位取值状态（graph-data-overlay-service value_status）
    overlayValueStatus: { OBSERVED: '实测', SELECTED_BY_SOURCE_PRECEDENCE: '多来源择优', MISSING: '缺值' },
    // 时间轴回放总状态（GraphReplayStatus）
    replayStatus: { READY: '完整', PARTIAL: '部分可用', BLOCKED: '已阻断' },
    // 回放黄金参照状态（graph-replay-service golden lane）
    replayGoldenStatus: {
      AVAILABLE: '可用', COHORT_AVAILABLE: '可用（同类批次包络）', NOT_REFERENCED: '未引用黄金批次', BLOCKED_SAME_ORIGIN: '与当前批次同源，不作对照',
      INVALID_REFERENCE: '黄金批次引用无效', PROCESS_MISMATCH: '黄金批次工艺不一致',
      NOT_APPLICABLE_FILE_EVIDENCE: '文件来源证据不适用',
    },
    // 外部模型调用结果（external_call_audits.call_status）
    callStatus: { success: '成功', failed: '失败', timeout: '超时', pending: '进行中' },
    // 受控事实文件（模板 02/05/06）的「本次数据来源」——服务端只收 ASCII 受控编码，
    // 界面只显示中文名。两边靠本表连接（V6.7 J18）。
    factSourceSystem: {
      field_manual: '现场人工整理', mes_export: 'MES 导出',
      erp_export: 'ERP 导出', lims_export: '化验室 LIMS 导出',
      historian_export: '历史站导出', lab_report: '化验报告',
    },
    // 数据来源（*.data_origin）—— V6.7 E1：渲染层据此打「演示数据」角标
    dataOrigin: {
      SYNTHETIC_DEMO: '演示数据', V65_SYNTHETIC_DEMO: '演示数据',
      LEGACY_EXISTING: '存量数据', FIELD: '现场数据', IMPORTED: '导入数据',
      // V6.7 J55：取证回环——现场无化验单时，实绩由任务自身历史库实测值经 xlsx 回环回填，
      // 非独立产生，**不计入资格证据**（服务端 NON_EVIDENCE_DATA_ORIGINS）。
      TEST_ROUNDTRIP: '取证回环数据',
      TEST_MANUAL: '测试期人工登记',
    },
    /**
     * 许可特性键 → 中文名（V6.7 J4）。
     *
     * 为什么挪到这里：原先这张表是 `page-license-center.js` 里的**局部变量** `_featureNames`，
     * 只有 8 个键，而旗舰证里有 12 个 ⇒ `econ.advanced` / `scaleup` / `doe` / `graph.retire`
     * 四个**裸机器键直接上屏**（违反契约 §二.1「人语优先」）。
     * 根因是"新增特性键有两个维护点、而第二个没有门"——D1 建这张注册表就是为了消灭这种局部表。
     * 现在 FEAT01 那道门同时校验：旗舰清单里的每个键都必须在本表里有中文名。
     */
    licenseFeature: {
      'ml.train': '本地 ML 训练与预测',
      'offline.cdp': 'CDP 离线数据包',
      'multi.model.dispatch': '多模型并行调度',
      'causal.dag': '贝叶斯 DAG 因果推断',
      'cognigraph.edit': '工艺图谱编辑',
      'graphrag.inference': 'GraphRAG 子图推理',
      'dxf.import': 'DXF/P&ID 图纸导入',
      'active.sampling': '高级主动补采样',
      'econ.advanced': '经济中心进阶功能',
      'scaleup': '研发放大推演',
      'doe': '实验设计 DOE',
      'graph.retire': '工艺图谱退役',
    },
  };

  // ══ 专家诊断码 → 中文 ══════════════════
  // V6.7 H1 口径（负责人 2026-09-12 拍板"定口径做掉"）：
  //   决策流水线向用户吐出的机器文本分三类——
  //     A 状态（runState）        → 纯人语，代号不上屏；
  //     B **诊断原因码**（本表）  → **中文 + 代号双显**；
  //     C 内部标识（hash / run_id / 候选 id） → 原样，它本来就是标识符。
  //   B 类为什么双显而不是只给中文：这批码**同时服务两类读者**——操作员要知道"能不能执行、
  //   下一步做什么"，工程师排障要拿原始码去 grep 日志和审计表。只给中文会丢排障精度
  //   （这正是 V6.7 第一轮明确不动它的理由），只给代号就是负责人投诉的"看不懂"。双显两边都不丢。
  //   **未登记的码照常显示代号**（reason() 保底返回原值），绝不隐藏、绝不显示空白；
  //   覆盖率由 human-label-check 的普查上限看守，只降不升。
  var REASONS = {
    STAGE1_FAILED: '首段诊断未完成',
    STAGE1_COMPLETION_BUDGET_EXHAUSTED: '首段诊断的推理预算已耗尽',
    STAGE1_DIAGNOSIS_PARSE_FAILED: '首段诊断结果无法解析',
    // ── 流水线整体 ──
    CANCELLED_BY_USER: '用户主动取消',
    DECISION_PIPELINE_CANCELLED: '决策流水线已取消',
    DECISION_PIPELINE_FAILED: '决策流水线失败',
    PIPELINE_STEP_FAILED: '流水线步骤失败',
    PIPELINE_NOT_FOUND: '找不到该流水线运行记录',
    CONSTRAINT_COMPILATION_FAILED: '约束编译失败',
    O1_CONSTRAINTS_BLOCKED: '约束检查未通过',
    O2_NO_FEASIBLE_CANDIDATE: '没有可行候选方案',
    O3_NO_ROBUST_CANDIDATE: '没有稳健候选方案',
    O3_ROBUST_WORST_CASE: '按最坏情况取稳健解',
    O5_SAFETY_BLOCKED: '安全盾拦截',
    GLOBAL_CONSTRAINT_VIOLATION: '输入/图谱全局规则命中',
    CONSERVATIVE_O3_INTERVAL_REUSE: '压力测试复用了稳健区间（保守口径）',
    INDEPENDENT_STRESS_EXECUTOR_UNAVAILABLE: '独立压力测试执行器不可用',
    INDEPENDENT_SHADOW_EXECUTOR_UNAVAILABLE: '独立影子执行器不可用',
    // ── 候选准入（O2）──
    NO_FEASIBLE_CANDIDATE: '没有可行候选方案',
    DOMINATED_CANDIDATE: '该候选被其他候选全面优于',
    CANDIDATE_ID_INVALID: '候选编号不合法',
    CANDIDATE_ID_REUSE: '候选编号重复使用',
    DUPLICATE_CANDIDATE_ID: '候选编号重复',
    CANDIDATE_SCOPE_MISMATCH: '候选的工艺范围对不上',
    CANDIDATE_SOURCE_INVALID: '候选来源不合法',
    CANDIDATES_INVALID: '候选集不合法',
    VARIABLES_EMPTY: '没有给出可调变量',
    VARIABLE_FIELD_MISSING: '可调变量缺少字段',
    PREDICTED_OUTCOMES_EMPTY: '没有预测结果',
    PROCESS_CODE_MISSING: '缺少工艺编码',
    SNAPSHOT_ID_MISSING: '缺少证据快照编号',
    INVALID_MANIFEST_ID: '运行清单编号不合法',
    MANIFEST_NOT_FOUND: '找不到该运行清单',
    MANIFEST_SCOPE_INCOMPLETE: '运行清单范围不完整',
    MODEL_REGISTRY_ID_INVALID: '模型注册编号不合法',
    ENVELOPE_CONTRACT_INVALID: '候选信封契约不合法',
    FEATURE_SCHEMA_HASH_INVALID: '特征结构指纹不合法',
    FEATURE_SCHEMA_MISMATCH: '特征结构与模型不一致',
    CONSTRAINT_SET_INVALID: '约束集不合法',
    CONSTRAINT_SET_HASH_INVALID: '约束集指纹不合法',
    CONSTRAINT_SET_HASH_MISMATCH: '约束集指纹与清单不一致',
    CONSTRAINT_PROCESS_SCOPE_MISMATCH: '约束的工艺范围对不上',
    PRODUCTION_EVIDENCE_INVALID: '生产证据不合法',
    PRODUCTION_EVIDENCE_SNAPSHOT_MISMATCH: '生产证据快照对不上',
    ADMISSION_SCHEMA_MISSING: '缺少准入结构定义',
    ADMISSION_RECORD_CORRUPTED: '准入记录已损坏',
    ADMISSION_REJECTED: '准入未通过',
    MV_WHITELIST_MISSING: '该字段不在可调变量白名单里',
    PHYSICAL_MECHANISM: '物理机理约束',
    UNIT_DIMENSION: '单位量纲约束',
    PREDICT_EPHEMERAL_MISSING: '缺少临时预测结果',
    ACTOR_REQUIRED: '缺少操作人身份',
    // ── 分布外与不确定性 ──
    OOD_REJECTED: '输入落在模型适用域之外',
    OOD_OUT_OF_DOMAIN: '输入落在模型适用域之外',
    OOD_NEAR_BOUNDARY: '输入接近模型适用域边界',
    OOD_UNKNOWN: '模型适用域无法判定',
    OOD_STATUS_INVALID: '适用域状态不合法',
    OUT_OF_DOMAIN: '超出适用域',
    ML_PREDICTION_NOT_USED: '本次未调用 ML 预测',
    ML_NO_QUALIFIED_MODEL: '本工艺尚无完成资格核验的模型',
    ML_QUALIFICATION_INCOMPLETE: '模型资格证据尚不完整',
    ML_DEVELOPMENT_UNQUALIFIED_MODEL: '研发/演示模型参考，未经本厂回测',
    ML_DEVELOPMENT_MODEL_NOT_LOADED: '研发模式没有已加载的 ML 模型',
    ML_NON_PRODUCTION_MODEL: '模型训练数据来源不符合生产上岗要求',
    ML_PRODUCTION_BACKTEST_INCOMPLETE: '模型尚未通过本厂按时间/批次隔离回测或区间覆盖门',
    ML_MODEL_ELIGIBILITY_UNAVAILABLE: '当前无法确认模型资格',
    ML_PREDICT_UNAVAILABLE: '本机 ML 服务当前不可用',
    ML_PREDICT_TIMEOUT: '本机 ML 预测超时',
    ML_PREDICTION_READ_FAILED: 'ML 预测记录读取失败',
    ML_EVIDENCE_NOT_CAPTURED: '未留存 ML 决策证据',
    // V6.7 J68：拒答是**模型跑了、证据不足不敢答**，不是服务故障。
    // 这条码此前只在 app.js 里有一段解释文案，没进原因码注册表——因为它当时只出现在
    // 错误对象里、没有进过任何 `reasonCodes` 字段，普查扫不到它（与 J65 那两个动作码同一形态）。
    ML_UQ_ABSTAIN: '模型主动拒答（证据不足）',
    CVAR_NON_FINITE: '风险值（CVaR）不是有限数',
    CVAR_STATUS_INVALID: '风险值状态不合法',
    CVAR_INVALID: '风险值不合法',
    RISK_UNAVAILABLE: '风险度量不可用',
    CONFORMAL_INTERVAL_UNAVAILABLE: '保形预测区间不可用',
    OBJECTIVE_INTERVAL_UNAVAILABLE: '目标区间不可用',
    UNCERTAINTY_SCORE_INVALID: '不确定性评分不合法',
    SAFETY_MARGIN_INVALID: '安全裕度不合法',
    STRATEGY_POINT_INSUFFICIENT_CANDIDATES: '候选数量不足以支撑该策略',
    OBJECTIVES_REQUIRED: '必须给出优化目标',
    DUPLICATE_ENVELOPE: '候选信封重复',
    // ── 安全盾（O5）──
    GATE_EVIDENCE_MISSING: '缺少安全门证据',
    PERMISSION_SCOPE_OR_CAPABILITY_MISSING: '缺少权限范围或高危授权',
    HUMAN_APPROVAL_PENDING_OR_SEPARATION_MISSING: '待人工审批，或未满足双人分离',
    HUMAN_APPROVAL_REJECTED: '人工审批未通过',
    ACTION_SAFETY_INCOMPLETE: '动作的安全属性不完整',
    OBSERVATION_OR_ROLLBACK_CONDITION_MISSING: '缺少观察窗或回退条件',
    CONTROL_WRITE_DETECTED_OR_UNCERTAIN: '检测到（或无法排除）对控制系统的写入',
    RECOMMENDATION_WRITE_DETECTED_OR_UNCERTAIN: '检测到（或无法排除）对建议表的写入',
    FORBIDDEN_WRITE_CHANNEL: '使用了被禁止的写入通道',
    EXECUTION_DISPLAY_BLOCKED: '执行态展示已被阻断',
    RENDERER_EVIDENCE_NOT_ACCEPTED: '渲染层提交的证据不被采信',
    SHADOW_NOT_READ_ONLY_OR_WRITE_DETECTED: '影子运行不是只读，或检测到写入',
    SHADOW_REFERENCE_MISMATCH: '影子运行的参照对不上',
    SHADOW_RESULT_HASH_MISSING: '影子运行结果缺少指纹',
    SHADOW_RUN_NOT_COMPLETED: '影子运行未完成',
    SHADOW_WRITE_MODE_REQUESTED: '影子运行被要求以写入模式执行',
    HASH_INVALID: '指纹校验不通过',
    // ── 机理片段 ──
    MECH_UNAPPROVED: '机理片段未获批准',
    MECH_EQUATION_INVALID: '机理方程不合法',
    MECH_DIMENSION_MISMATCH: '机理量纲不一致',
    MECH_UNIT_MISMATCH: '机理单位不一致',
    MECH_INPUT_MISSING: '机理缺少输入',
    MECH_INPUT_NONFINITE: '机理输入不是有限数',
    MECH_OUTPUT_NONFINITE: '机理输出不是有限数',
    MECH_OUT_OF_DOMAIN: '机理输入超出适用域',
    MECH_PARAMETER_MISSING: '机理缺少参数',
    MECH_PARAMETER_STALE: '机理参数已过期',
    MECH_DOMAIN_FIELD_UNKNOWN: '机理适用域引用了未知字段',
    MECH_DEGRADATION_INCOMPLETE: '机理降级策略不完整',
    MECH_DEGRADATION_ACTION_INVALID: '机理降级动作不合法',
    MECH_FAILURE_CODE_INVALID: '机理失败码不合法',
    DIMENSION_MISMATCH: '量纲不一致',
    UNIT_MISMATCH: '单位不一致',
    EQUATION_INVALID: '方程不合法',
    MISSING_INPUT: '缺少输入',
    MISSING_PARAMETER: '缺少参数',
    NAN_INPUT: '输入不是有效数值',
    NAN_OUTPUT: '输出不是有效数值',
    PARAMETER_OUT_OF_VALIDITY: '参数超出有效期',
    UNAPPROVED_REVISION: '该版本未获批准',
    SPEC_ONLY: '仅有规格声明、无可执行实现',
    // ── 灰箱 / 混合模型 ──
    BASELINE_ONLY: '只有机理基线、无残差修正',
    BASELINE_UNAVAILABLE: '机理基线不可用',
    RESIDUAL_UNAVAILABLE: '残差修正不可用',
    COMPOSITION_NONFINITE: '机理与残差合成结果不是有限数',
    // ── 冠军 / 挑战者与熔断 ──
    CHAMPION_PROMOTION_BLOCKED: '冠军模型晋级被阻断',
    CHALLENGER_PROMOTE: '挑战者模型晋级',
    CIRCUIT_BREAKER_OPEN: '熔断已打开',
    CIRCUIT_BREAKER_ROLLBACK: '熔断触发回滚',
    CIRCUIT_NOT_OPEN: '熔断未打开',
    MANUAL_ROLLBACK: '人工回滚',
    ML_PREDICTION_RECORD_ABSENT: '没有对应的 ML 预测记录',
    ML_PREDICTION_READ_FAILED: 'ML 预测记录读取失败',
    ML_EVIDENCE_NOT_CAPTURED: '未留存 ML 决策证据',
    // ── 稳态与时序 ──
    NO_STEADY_WINDOW: '没有识别到稳态窗口',
    AMBIGUOUS_STEADY_WINDOW: '稳态窗口存在歧义',
    EVENT_OVERLAPS_STEADY_WINDOW: '事件与稳态窗口重叠',
    REQUIRED_STEADY_FIELD_MISSING: '稳态样本缺少必需字段',
    C4_NO_VALID_OBSERVATION: '窗口内没有有效观测',
    C4_DUPLICATE_TIMESTAMP: '存在重复时间戳',
    C4_QUALITY_NOT_USABLE: '数据质量不足以使用',
    C4_UNIT_MISMATCH: '单位不一致',
    C4_FIELD_BLOCKED: '该字段被阻断',
    C4_SLOPE_INSUFFICIENT_POINTS: '点数不足以估计斜率',
    C4_SLOPE_TIME_AXIS_INVALID: '时间轴不合法，无法估计斜率',
    C4_CHANGE_POINT_INSUFFICIENT_POINTS: '点数不足以做变点检测',
    // ── 离线包与外发 ──
    OFFLINE_HASH_VERIFIED: '离线包指纹校验通过',
    OFFLINE_RULES_PASSED: '离线包规则校验通过',
    OFFLINE_VERIFIER_CORROBORATED: '离线包已获独立复核佐证',
    STATE_CONFLICT: '状态冲突',
    DECISION_EVIDENCE_BLOCKED: '决策证据不足，已阻断',
    DECISION_EVIDENCE_DEGRADED: '决策证据降级',
    // ── V6.7 J72/J74/J75/J76：操作失败的原因码 ──
    // 这一族的共同教训是「诊断信息明明存在，却在某一层被丢掉或不翻译」。
    // 登记在这里 = 界面拿得到人话；配 NEXT_STEPS = 还能告诉人下一步去哪。
    BACKUP_PASSWORD_NOT_SET: '尚未设置统一备份密码',
    BACKUP_PASSWORD_REQUIRED: '未提供备份密码',
    NO_ACTIVE_WINDOW: '没有可用的活动窗口',
    USER_CANCELED: '操作已取消',
    RESTORE_JOURNAL_PENDING: '上一次恢复尚未收尾',
    RESTORE_ROLLBACK_INCOMPLETE: '恢复失败且整组回滚未完成',
    ASSET_LOCKED: '目标文件或目录正被其他程序占用',
    FK_CONSTRAINT_FAILED: '还有关联数据挂在这条记录上',
    UNIQUE_CONSTRAINT_FAILED: '已存在相同的记录',
    NOT_NULL_CONSTRAINT_FAILED: '有必填字段为空',
    CHECK_CONSTRAINT_FAILED: '取值不满足数据校验规则',
    DATABASE_BUSY: '数据库正忙',
    DATABASE_READONLY: '数据库当前为只读',
    CASCADE_POLICY_MISSING: '有关联数据表尚未登记名称，已拒绝删除',
    CASCADE_STEP_FAILED: '清理关联数据时失败',
    CASCADE_PLAN_INVALID: '级联删除计划不合法',
    // 挂着不可篡改数据（准入证据快照 / 决策证明收据 / 候选准入记录）的任务在结构上就删不掉。
    // 这是产品早就立好的规则，不是本轮新加的限制——J76 之前它以 `C1_SNAPSHOT_IMMUTABLE` 的形态爆出来。
    TASK_DELETE_BLOCKED_IMMUTABLE: '任务挂着不可篡改的记录，不允许彻底删除',
    OPERATOR_MAPPING_PROFILE_STALE: '来源档案或映射版本已变化，请重新预览',
  };

  /**
   * V6.7 J76 —— 原因码 → **下一步入口**。
   *
   * 「不给下一步」和「不说人话」是同一条账的两半：告诉用户
   * 「FOREIGN KEY constraint failed」固然没用，只告诉他「还有关联数据挂着」
   * 同样没用——他得知道现在该点哪里。
   *
   * ⚠ 每一句都必须指向**界面上确实存在的入口**。写"请联系管理员清理台账"
   * 而产品里没有那个入口，就是把绕过步骤交给用户，等于没修。
   */
  var NEXT_STEPS = {
    BACKUP_PASSWORD_NOT_SET: '请先在本页「备份密码」中设置统一密码；若这份备份用的是另一个密码，展开「该备份使用了不同的密码？点此手动输入」填入后重试。',
    BACKUP_PASSWORD_REQUIRED: '请在本页填写备份密码后重试。',
    RESTORE_JOURNAL_PENDING: '请重启应用，让它完成上一次恢复的整组回滚，然后再试。',
    RESTORE_ROLLBACK_INCOMPLETE: '请立即重启应用完成回滚；在回滚完成前不要再次执行恢复。',
    ASSET_LOCKED: '请关闭正在占用模型文件的程序（运行中的分析任务、杀毒软件扫描、已打开的模型目录），稍后重试。',
    FK_CONSTRAINT_FAILED: '可改用「移入回收站」保留数据，或先处理仍挂在它下面的关联数据。',
    CASCADE_POLICY_MISSING: '这是产品缺陷，请把这条提示反馈给维护方；在此之前可以先用「移入回收站」。',
    CASCADE_STEP_FAILED: '请改用「移入回收站」，并把这条提示连同任务编码反馈给维护方。',
    DATABASE_BUSY: '请等待正在进行的操作结束后重试。',
    TASK_DELETE_BLOCKED_IMMUTABLE: '请改用「移入回收站」——它同样会把任务移出活跃列表，而且保留这些记录、随时可恢复。',
  };

  // 动态前缀码：服务层按字段名 / 规则名拼出来（如 FIELD_SAFE_RANGE_h101_outlet_temp），
  // 不可穷举，故按前缀给人语、后缀原样留在代号里。顺序即匹配优先级（长前缀在前）。
  var REASON_PREFIXES = [
    ['FIELD_SAFE_RANGE_', '超出字段安全区间'],
    ['INDUSTRIAL_LIMIT', '触及物理极值'],
    ['INDUSTRIAL_', '触及工业约束'],
    ['MECHANISM_', '机理校验未通过'],
    ['EXPRESSION_', '表达式规则未通过'],
    ['EQUIPMENT_', '设备约束未通过'],
    ['BALANCE_', '物料/能量平衡未通过'],
    ['MONOTON', '单调性约束未通过'],
    ['SLOPE_', '变化速率约束未通过'],
    ['STEP_RATE', '单步步长约束未通过'],
    ['STEP_', '单步步长约束未通过'],
    ['MV_', '可调变量约束未通过'],
    ['MECH_', '机理校验未通过'],
    ['OOD_', '模型适用域判定'],
    ['C4_', '时序摘要未通过'],
  ];

  // ══ 英文词条（由 npm run human:label-sync-i18n 写进 locales/en.js）══════════
  // 只登记本文件新引入的中文；早已在 en.js 里的旧词条不重复列。
  var EN = {
    // V6.7 J65：审计写入收口后被动作码普查照出来的两条（此前藏在裸 SQL 里，扫不到）。
    '任务归属回填完成': 'Task ownership backfill completed',
    '生产模式阻断：数据来源缺失': 'Production mode blocked: data provenance missing',
    '提交执行反馈': 'Submit execution feedback',
    '记录建议动作包': 'Record recommendation action package',
    '记录建议有效性': 'Record recommendation effectiveness',
    '建议步长超限已截断': 'Recommendation step clipped to max',
    '建议步长缺少基准值': 'Recommendation step baseline missing',
    '过滤不可调字段建议': 'Filter non-adjustable field recommendation',
    '建议方向与当前值冲突': 'Recommendation direction conflicts with current value',
    '封存决策回执': 'Seal decision receipt',
    '确认完整外发请求': 'Confirm full outbound request',
    '研发/演示模型参考，未经本厂回测': 'Development/demo model reference; not backtested on this plant',
    '文件证据快照发生手工偏离': 'File evidence snapshot deviated after a manual edit',
    '模型特征契约漂移告警': 'Model feature contract drift alert',
    '降级态建议已阻断': 'Degraded-mode recommendation blocked',
    '分布外建议已阻断': 'Out-of-distribution recommendation blocked',
    '多模型分发开始': 'Multi-model dispatch started',
    '启用模型服务商': 'Activate model provider',
    '核销外发授权': 'Consume outbound approval',
    '核销外发授权失败': 'Consume outbound approval failed',
    '创建外发授权失败': 'Create outbound approval failed',
    '外发预算超限': 'Outbound budget exceeded',
    '更新金丝雀模式': 'Update canary mode',
    '外发上下文已阻断': 'Outbound context blocked',
    '外发上下文编译失败': 'Outbound context compilation failed',
    '响应证据不足已阻断': 'Response evidence blocked',
    '更新差分隐私预算上限': 'Update differential privacy budget limit',
    '脱敏配置无效': 'Desensitization config invalid',
    '删除字段分级': 'Delete field classification',
    '切换字段分级启用': 'Toggle field classification',
    '创建初始管理员': 'Create initial administrator',
    '创建用户': 'Create user', '更新用户': 'Update user', '重置用户密码': 'Reset user password',
    '修改本人密码': 'Change own password',
    '轮换受保护密钥': 'Rotate protected secret',
    '高危授权通过': 'High-risk authorization approved',
    '授予访问范围': 'Grant access scope', '收回访问范围': 'Revoke access scope',
    '授予治理访问权': 'Grant governance access', '收回治理访问权': 'Revoke governance access',
    '实体访问被拒': 'Entity access refused',
    '管理员越权访问放行': 'Admin access bypass',
    '管理员绕过批次范围': 'Admin bypass of batch scope',
    '更新备份策略': 'Update backup policy', '清空备份历史': 'Clear backup history',
    '恢复前预检': 'Restore preflight', '迁移旧备份口令': 'Migrate legacy backup password',
    '导入化验文件': 'Import LIMS file',
    '创建放大推演任务': 'Create scale-up deduction task',
    '放大推演模型先验': 'Scale-up deduction model prior',
    '放大推演停用单步幅度规则': 'Scale-up deduction: single-step change rule not applied',
    '记录文件来源任务批次对齐': 'Record batch alignment for file-source task',
    '关联导入回执与分析任务': 'Link import receipt to analysis task',
    '化验报告写入任务': 'Write lab report to task',
    '化验报告写入历史库': 'Write lab report to historian',
    '保存来源档案草稿': 'Save source profile draft',
    '认领来源档案表头': 'Claim source profile header',
    '高危授权自动签发（单机档位）': 'High-risk authorization auto-granted (single-user profile)',
    '空闲自动锁屏': 'Auto-locked after idle',
    '发布来源档案': 'Publish source profile', '停用来源档案': 'Disable source profile',
    '发布映射规则版本': 'Publish mapping revision',
    '撤销映射规则版本': 'Revoke mapping revision',
    '冻结映射回执': 'Freeze mapping receipt', '映射回填完成': 'Mapping backfill completed',
    '提交映射异常': 'Submit mapping exception', '指派映射异常': 'Assign mapping exception',
    '提出映射异常规则': 'Propose mapping exception rule',
    '批准映射异常规则': 'Approve mapping exception rule',
    '落实映射异常规则': 'Materialize mapping exception rule',
    '来源档案或映射版本已变化，请重新预览': 'Source profile or mapping revision changed; preview again',
    '导入交接班事实': 'Import handover facts',
    '离线导入校验通过': 'Offline import verified', '离线导入被拒': 'Offline import rejected',
    '离线导入放行软警告建议': 'Offline import passed soft-warning recommendation', '离线导入剔除硬违规建议': 'Offline import dropped hard-violation recommendation',
    '离线导入未获本地佐证（已放行并留痕）': 'Offline import not corroborated locally (passed, audited)',
    '离线回包图谱解析跳过': 'Offline result graph parse skipped', '离线回包图谱宽松解析跳过': 'Offline result graph loose-parse skipped',
    '导出协同包': 'Export collaboration pack', '导入协同包': 'Import collaboration pack',
    '更新生产批次草稿': 'Update production batch draft',
    '确认批次组装': 'Confirm batch assembly',
    '确认生产批次': 'Confirm production batch',
    '由批次创建任务': 'Create task from batch', '由图谱子图按文件来源证据创建任务': 'Create task from graph subgraph (file-source evidence)', '操纵变量': 'Manipulated variable', '被控变量': 'Controlled variable', '扰动变量': 'Disturbance variable', '质量变量': 'Quality variable', '状态量': 'State variable', '实测': 'Observed', '多来源择优': 'Selected by source precedence', '缺值': 'Missing', '完整': 'Complete', '部分可用': 'Partial', '可用': 'Available', '可用（同类批次包络）': 'Available (cohort envelope)', '未引用黄金批次': 'No golden batch referenced', '与当前批次同源，不作对照': 'Same origin as the current batch; not compared', '黄金批次引用无效': 'Golden batch reference is invalid', '黄金批次工艺不一致': 'Golden batch process does not match', '文件来源证据不适用': 'Not applicable to file-source evidence', '指派批次任务': 'Assign batch task',
    '生成生产证据快照': 'Create production evidence snapshot',
    '自动发布生产证据快照': 'Auto-publish production evidence snapshot',
    '发布生产证据快照（v2）': 'Publish production evidence snapshot (v2)',
    '记录设备健康证据': 'Record equipment health evidence',
    '绑定批次质量事件': 'Bind batch quality events',
    '处置批次质量事件': 'Resolve batch quality events',
    '处置数据质量事件': 'Resolve data quality events',
    '保存工厂日历': 'Save plant calendar',
    '执行数据协调': 'Run reconciliation', '批准协调模型': 'Approve reconciliation model',
    '新建约束规则': 'Create constraint rule', '更新约束规则': 'Update constraint rule',
    '忽略约束规则草稿': 'Ignore constraint rule draft',
    '约束规则导入校验失败': 'Constraint rule import validation failed',
    '删除表达式规则': 'Delete expression rule',
    '更新物理极值': 'Update physical limit',
    '标记黄金案例': 'Mark golden case',
    '图谱查询失败': 'Graph query failed',
    '更新拓扑融合开关': 'Update topology fusion switch',
    '更新节点编码规则': 'Update node code rule',
    '注册 ML 模型': 'Register ML model', '批准 ML 模型': 'Approve ML model',
    '验证 ML 模型': 'Validate ML model', '生成模型卡': 'Generate model card',
    '记录工业验证结果': 'Record industrial validation',
    '记录冠军模型决策': 'Record champion model decision',
    '导出试验计划': 'Export experiment plan',
    '发现公式入知识库': 'Discovered formula to knowledge base',
    '本次未调用 ML 预测': 'ML prediction not called for this run',
    '无工艺范围跳过预测': 'Skip prediction: no process scope',
    '评估模型资格': 'Assess model qualification',
    '记录模型验证运行': 'Record model validation run',
    '记录候选准入': 'Record candidate admission',
    '批准训练准入': 'Approve training admission',
    '记录预测观测': 'Record prediction observation',
    '回录预测实测值': 'Record prediction actual value',
    '预测台账自动登记被跳过': 'Prediction ledger auto-registration skipped',
    '标记预测台账数据来源': 'Mark prediction-ledger data origin',
    '导入许可证': 'Import license', '许可证导入失败': 'License import failed', '撤销许可证': 'Revoke license',
    '冻结 ML 生产证据门槛': 'Freeze ML production evidence thresholds',
    '停用旧 ML 证据门槛版本': 'Supersede the previous ML evidence threshold version',
    '数据引擎训练前预注册门槛': 'Data engine pre-registered thresholds before training',
    '拒绝冒用系统账号': 'Refused misuse of the system account',
    '批次对齐有歧义（样本不入训练）': 'Batch alignment ambiguous (sample excluded from training)',
    '模型退役': 'Model retired',
    '清理旧模型版本': 'Pruned old model versions',
    '数据引擎自动退回模型（管理员告警）': 'Data engine auto-retired a model (admin alert)',
    '重算语料质量': 'Recalculate corpus quality',
    '更新语料质量权重': 'Update corpus quality weights',
    '导出语料（SFT）': 'Export corpus (SFT)', '导出语料（DPO）': 'Export corpus (DPO)',
    '记录经济结果层': 'Record economic result layer',
    '批准换算公式': 'Approve conversion formula',
    '标记经济字段机密': 'Mark economic field confidential',
    '演示数据·经济核算留痕': 'Demo data · economics audit trail',
    // 枚举
    '待决策': 'Pending', '已采纳': 'Accepted', '部分采纳': 'Partially accepted',
    '已驳回': 'Rejected', '暂缓': 'Deferred',
    '升高': 'Increase', '降低': 'Decrease', '维持': 'Hold',
    '草稿': 'Draft', '已确认': 'Confirmed', '已锁定': 'Locked', '已作废': 'Cancelled',
    '等待中': 'Pending', '排队中': 'Queued', '运行中': 'Running', '已完成': 'Completed',
    '已失败': 'Failed', '已取消': 'Cancelled', '已阻断': 'Blocked', '未开始': 'Not started',
    '极高危': 'Critical', '提示': 'Info',
    '超时': 'Timeout', '进行中': 'In progress',
    '演示数据': 'Demo data', '存量数据': 'Legacy data', '现场数据': 'Field data',
    '导入数据': 'Imported data',
    '取证回环数据': 'Forensic round-trip data',
    '测试期人工登记': 'Manually entered during testing',
    '本地 ML 训练与预测': 'Local ML training and prediction',
    'CDP 离线数据包': 'CDP offline data package',
    '多模型并行调度': 'Multi-model parallel dispatch',
    '贝叶斯 DAG 因果推断': 'Bayesian DAG causal inference',
    '工艺图谱编辑': 'Process graph editing',
    'GraphRAG 子图推理': 'GraphRAG subgraph inference',
    'DXF/P&ID 图纸导入': 'DXF/P&ID drawing import',
    '高级主动补采样': 'Advanced active sampling',
    '经济中心进阶功能': 'Economics center advanced features',
    '研发放大推演': 'Scale-up simulation',
    '实验设计 DOE': 'Design of experiments (DOE)',
    '工艺图谱退役': 'Process graph retirement',
  };

  // ══ 诊断码的英文词条：由代号自动派生 ══════════════════════════════════════
  // 这批码本身就是英文（CANCELLED_BY_USER），最贴切的英文标签就是它的人话化形式
  // （Cancelled by user）。自动派生有三个好处：131 条不必手工翻译、中英两边不可能漂移、
  // 新增码登记中文的同一刻英文就有了。前缀规则的英文另行显式给出（它们不是完整代号）。
  function _humanizeCode(code) {
    var words = String(code).toLowerCase().split('_').filter(Boolean);
    if (!words.length) return String(code);
    return words[0].charAt(0).toUpperCase() + words[0].slice(1) + (words.length > 1 ? ' ' + words.slice(1).join(' ') : '');
  }
  // V6.7 J72/J76：这一族原因码是**直接给使用者看的整句**，不是诊断代号。
  // `_humanizeCode` 会把 FK_CONSTRAINT_FAILED 派生成 "Fk constraint failed"——
  // 那对排查的人够用，对正在删任务的人不是话。所以这几条必须先手工给英文，
  // 抢在下面的自动派生之前落位（自动派生只在 EN 尚无条目时才写）。
  var _FAILURE_EN = {
    '尚未设置统一备份密码': 'No unified backup password has been set',
    '未提供备份密码': 'No backup password was provided',
    '没有可用的活动窗口': 'No active window is available',
    '操作已取消': 'Operation canceled',
    '上一次恢复尚未收尾': 'The previous restore has not finished',
    '恢复失败且整组回滚未完成': 'The restore failed and the rollback did not complete',
    '目标文件或目录正被其他程序占用': 'The target file or folder is in use by another program',
    '还有关联数据挂在这条记录上': 'Related records are still attached to this item',
    '已存在相同的记录': 'An identical record already exists',
    '有必填字段为空': 'A required field is empty',
    '取值不满足数据校验规则': 'The value does not satisfy a data validation rule',
    '数据库正忙': 'The database is busy',
    '数据库当前为只读': 'The database is currently read-only',
    '有关联数据表尚未登记名称，已拒绝删除': 'Some related data tables have no registered name; deletion was refused',
    '清理关联数据时失败': 'Cleaning up related data failed',
    '级联删除计划不合法': 'The cascade deletion plan is not valid',
    '操作未完成，系统返回的是技术错误信息，详情见运行日志': 'The operation did not complete; the system returned a technical error. See the runtime log for details',
    '任务挂着不可篡改的记录，不允许彻底删除': 'The task carries tamper-proof records and cannot be permanently deleted',
  };
  for (var _fk in _FAILURE_EN) {
    if (Object.prototype.hasOwnProperty.call(_FAILURE_EN, _fk) && !EN[_fk]) EN[_fk] = _FAILURE_EN[_fk];
  }
  for (var _rc in REASONS) {
    if (Object.prototype.hasOwnProperty.call(REASONS, _rc) && !EN[REASONS[_rc]]) {
      EN[REASONS[_rc]] = _humanizeCode(_rc);
    }
  }
  var _PREFIX_EN = {
    '超出字段安全区间': 'Outside field safe range',
    '触及物理极值': 'Hits industrial hard limit',
    '触及工业约束': 'Hits industrial constraint',
    '机理校验未通过': 'Mechanism check failed',
    '表达式规则未通过': 'Expression rule failed',
    '设备约束未通过': 'Equipment constraint failed',
    '物料/能量平衡未通过': 'Mass/energy balance failed',
    '单调性约束未通过': 'Monotonicity constraint failed',
    '变化速率约束未通过': 'Rate-of-change constraint failed',
    '单步步长约束未通过': 'Step-size constraint failed',
    '可调变量约束未通过': 'Manipulated-variable constraint failed',
    '模型适用域判定': 'Applicability-domain verdict',
    '时序摘要未通过': 'Temporal summary failed',
    '该诊断码尚未登记中文名': 'This diagnostic code has no Chinese label yet',
  };
  for (var _pk in _PREFIX_EN) {
    if (Object.prototype.hasOwnProperty.call(_PREFIX_EN, _pk) && !EN[_pk]) EN[_pk] = _PREFIX_EN[_pk];
  }
  // 下一步指路是整句，不能靠 _humanizeCode 那种代号派生，必须逐句给英文。
  var _NEXT_STEPS_EN = {
    BACKUP_PASSWORD_NOT_SET: 'Set a unified password under "Backup password" on this page first. If this backup uses a different password, expand "Does this backup use a different password? Enter it here" and type it in, then retry.',
    BACKUP_PASSWORD_REQUIRED: 'Enter the backup password on this page and retry.',
    RESTORE_JOURNAL_PENDING: 'Restart the application so it can finish rolling back the previous restore, then try again.',
    RESTORE_ROLLBACK_INCOMPLETE: 'Restart the application now to complete the rollback. Do not run another restore until it finishes.',
    ASSET_LOCKED: 'Close whatever is holding the model files (a running analysis task, an antivirus scan, an open model folder) and retry shortly.',
    FK_CONSTRAINT_FAILED: 'Use "Move to recycle bin" to keep the data, or first deal with the related records still attached to it.',
    CASCADE_POLICY_MISSING: 'This is a product defect. Please report this message to the maintainers; in the meantime use "Move to recycle bin".',
    CASCADE_STEP_FAILED: 'Use "Move to recycle bin" instead, and report this message together with the task code to the maintainers.',
    DATABASE_BUSY: 'Wait for the operation in progress to finish, then retry.',
    TASK_DELETE_BLOCKED_IMMUTABLE: 'Use "Move to recycle bin" instead - it also removes the task from the active list, while keeping these records and staying restorable.',
  };
  for (var _nk in _NEXT_STEPS_EN) {
    if (Object.prototype.hasOwnProperty.call(_NEXT_STEPS_EN, _nk) && NEXT_STEPS[_nk] && !EN[NEXT_STEPS[_nk]]) {
      EN[NEXT_STEPS[_nk]] = _NEXT_STEPS_EN[_nk];
    }
  }

  // Each resolver translates only the requested label, at read time (including after a live locale switch).
  // ENUMS remains the original Chinese metadata contract for the dictionary extractor and external callers.
  var deferredEnums = {
    rcaDirection: {
      UPSTREAM: [t => t("上游追溯"), "Upstream trace"],
      DOWNSTREAM: [t => t("下游传播"), "Downstream propagation"],
      POSITIVE: [t => t("正向")],
      NEGATIVE: [t => t("负向")],
      NEUTRAL: [t => t("无方向"), "No direction"],
      UNKNOWN: [t => t("未知")],
    },
    rcaClaimLevel: {
      VALIDATED: [t => t("已验证因果")],
      INFERRED: [t => t("模型推断·未验证")],
      RELATED: [t => t("仅关联·未验证")],
      OBSERVED: [t => t("事件观察")],
      STRUCTURAL: [t => t("物理流向·不是因果")],
    },
    rcaEvidenceType: {
      PHYSICAL_FLOW: [t => t("物料/能量流向")],
      CONTROL_RELATION: [t => t("控制回路关系")],
      MECHANISM_ASSERTION: [t => t("机理断言")],
      STATISTICAL_ASSOCIATION: [t => t("统计关联")],
      CAUSAL_HYPOTHESIS: [t => t("因果假设·待验证")],
      CAUSAL_VALIDATED: [t => t("因果·已验证")],
      EVENT_OBSERVATION: [t => t("事件观察")],
      MODEL_ATTRIBUTION: [t => t("SHAP 模型归因")],
    },
    rcaStatus: {
      AVAILABLE: [t => t("可用"), "Available"],
      PARTIAL: [t => t("部分可用"), "Partial"],
      BLOCKED: [t => t("已阻断"), "Blocked"],
    },
    measureGate: {
      MEASURE_FIELD_NOT_FOUND: [t => t("字段不存在"), "Field not found"],
      MEASURE_PROCESS_MISMATCH: [t => t("字段不属于当前工艺"), "Field does not belong to this process"],
      MEASURE_MAPPING_NOT_APPROVED: [t => t("映射未确认"), "Mapping not confirmed"],
      MEASURE_LOW_CONFIDENCE: [t => t("映射置信度偏低"), "Low mapping confidence"],
      MEASURE_INSTRUMENT_ROLE_MISSING: [t => t("未声明仪表角色"), "Instrument role not specified"],
      MEASURE_INSTALLATION_MISSING: [t => t("缺安装位置"), "Installation location missing"],
      MEASURE_RANGE_MISSING: [t => t("缺仪表量程"), "Instrument range missing"],
      MEASURE_RANGE_INVALID: [t => t("仪表量程无效"), "Invalid instrument range"],
      MEASURE_SAMPLING_PERIOD_MISSING: [t => t("缺采样周期"), "Sampling interval missing"],
      MEASURE_CALIBRATION_MISSING: [t => t("缺标定信息"), "Calibration information missing"],
      MEASURE_CALIBRATION_NOT_YET_VALID: [t => t("标定尚未生效"), "Calibration not yet valid"],
      MEASURE_CALIBRATION_EXPIRED: [t => t("标定已过期"), "Calibration expired"],
      MEASURE_STATUS_NOT_ACTIVE: [t => t("仪表未在用"), "Instrument not in service"],
      MEASURE_SOURCE_POLICY_MISSING: [t => t("缺来源优先级策略"), "Source priority policy missing"],
      MEASURE_SOURCE_POLICY_INVALID: [t => t("来源优先级策略无效"), "Invalid source priority policy"],
      MEASURE_QUALITY_MISSING: [t => t("缺质量码"), "Quality code missing"],
      MEASURE_QUALITY_BAD: [t => t("质量码为坏值"), "Bad quality code"],
      MEASURE_QUALITY_UNKNOWN: [t => t("质量码未知"), "Unknown quality code"],
      MEASURE_SOURCE_CONFLICT_OPEN: [t => t("多来源冲突未处理"), "Unresolved conflict between sources"],
      MEASURE_STALE: [t => t("数据已过期"), "Stale data"],
      MEASURE_FUTURE: [t => t("数据时间在未来"), "Data timestamp is in the future"],
      MEASURE_VALUE_INVALID: [t => t("数值无效"), "Invalid value"],
      MEASURE_VALUE_OUT_OF_RANGE: [t => t("数值超出量程"), "Value outside the instrument range"],
      MEASURE_ABSENT: [t => t("无观测值"), "No observation"],
    },
    processEventType: {
      drum_switch: [t => t("换塔"), "Drum switch"],
      feed_change: [t => t("进料切换"), "Feed change"],
      steam_adjust: [t => t("蒸汽调整"), "Steam adjustment"],
      quench: [t => t("急冷")],
      power_dip: [t => t("电压骤降"), "Power dip"],
      shutdown: [t => t("停车")],
      startup: [t => t("开车")],
      instrument_fault: [t => t("仪表故障")],
      mode_change: [t => t("模式切换"), "Mode change"],
      grade_change: [t => t("牌号切换"), "Grade change"],
      other: [t => t("其他")],
    },
    // B1-6（OPT-16 / OPT-17）：决策页 L2 六格与新封存报告共用状态表（与 src/shared/status-labels.ts 严格同源）
    dataGrade: {
      A: [t => t("A 级"), "Grade A"],
      B: [t => t("B 级"), "Grade B"],
      C: [t => t("C 级"), "Grade C"],
      D: [t => t("D 级"), "Grade D"],
    },
    evidenceStatus: {
      QUALIFIED: [t => t("合格"), "Qualified"],
      CONDITIONAL: [t => t("有条件"), "Conditional"],
      EXPERIMENTAL: [t => t("试运行"), "Experimental"],
      BLOCKED: [t => t("已阻断"), "Blocked"],
    },
    modelStatus: {
      QUALIFIED: [t => t("已获生产资格"), "Production qualified"],
      VALIDATED: [t => t("已通过验证"), "Validated"],
      DEVELOPMENT: [t => t("研发阶段（未验证）"), "Development (unvalidated)"],
      SUSPENDED: [t => t("已暂停使用"), "Suspended"],
      RETIRED: [t => t("已退役"), "Retired"],
      NOT_USED: [t => t("本次无本厂历史数据支撑"), "No plant historical data support this run"],
      EXPLORATORY_ONLY: [t => t("仅限探索参考"), "Exploratory only"],
    },
    oodStatus: {
      IN_DOMAIN: [t => t("适用域内"), "In domain"],
      NEAR_BOUNDARY: [t => t("接近适用边界"), "Near boundary"],
      OUT_OF_DOMAIN: [t => t("超出适用域"), "Out of domain"],
      UNKNOWN: [t => t("适用域未知"), "Domain unknown"],
      in_dist: [t => t("适用域内"), "In domain"],
      near_boundary: [t => t("接近适用边界"), "Near boundary"],
      out_of_dist: [t => t("超出适用域"), "Out of domain"],
    },
    ruleVerdict: {
      corroborated: [t => t("规则佐证通过"), "Corroborated by rules"],
      magnitude_doubt: [t => t("调整幅度存疑"), "Magnitude uncertain"],
      contradicted: [t => t("与规则或机理冲突"), "Contradicted by rules or mechanism"],
      unverifiable: [t => t("当前无法核验"), "Unverifiable"],
    },
    safetyStatus: {
      WITHIN: [t => t("安全限值内"), "Within safety limits"],
      EXCEEDED: [t => t("超出安全限值"), "Exceeds safety limits"],
      // 红线硬约束：NO_LIMIT_DEFINED 严禁译为“安全”或“安全通过”
      NO_LIMIT_DEFINED: [t => t("未配置安全限值"), "No safety limit configured"],
    },
    economicStatus: {
      ACTUAL_COMPLETE: [t => t("实际价格完整"), "Actual pricing complete"],
      ESTIMATED: [t => t("估算口径"), "Estimated"],
      SCENARIO: [t => t("情景假设"), "Scenario assumption"],
      DECLARED_MISSING: [t => t("已声明缺失"), "Declared missing"],
    },
    mvStatus: {
      MV_ACTIONABLE: [t => t("可调操纵变量"), "Actionable MV"],
      NOT_APPLICABLE: [t => t("不适用"), "Not applicable"],
      NON_MV: [t => t("不可调变量"), "Non-adjustable variable"],
      MV_UNCONFIRMED: [t => t("可调性未确认"), "Adjustability unconfirmed"],
    },
    taskType: {
      target_achievement: [t => t("目标达成"), "Target achievement"],
      current_optimization: [t => t("现状优化"), "Current optimization"],
      raw_material_reverse: [t => t("原料反推"), "Raw material reverse"],
      process_reverse: [t => t("工艺反推"), "Process reverse"],
      review_diagnosis: [t => t("复盘诊断"), "Review diagnosis"],
      scale_up_deduction: [t => t("放大推演"), "Scale-up deduction"],
      anomaly_diagnosis: [t => t("异常诊断"), "Anomaly diagnosis"],
      general_analysis: [t => t("综合分析"), "General analysis"],
      process_optimization: [t => t("工艺优化"), "Process optimization"],
    },
    confidentialityLevel: {
      public: [t => t("公开"), "Public"],
      internal: [t => t("内部"), "Internal"],
      normal: [t => t("普通"), "Normal"],
      confidential: [t => t("机密"), "Confidential"],
      secret: [t => t("绝密"), "Secret"],
      restricted: [t => t("受限"), "Restricted"],
    },
    snapshotStatus: {
      VALID: [t => t("有效"), "Valid"],
      ACTIVE: [t => t("生效中"), "Active"],
      STALE: [t => t("已失效"), "Stale"],
      REVOKED: [t => t("已撤销"), "Revoked"],
      SUPERSEDED: [t => t("已被替代"), "Superseded"],
      LEGACY_V1: [t => t("历史版本（v1）"), "Legacy (v1)"],
      UNKNOWN: [t => t("未知"), "Unknown"],
    },
  };
  var originalKey = key => key;
  [
    [AUDIT, 'TASK_STATUS_CHANGED', t => t('任务状态变更'), 'Task status changed'],
    [ENUMS.direction, 'adjust', t => t('调整'), 'Adjust'],
    [ENUMS.direction, 'up', t => t('升高'), 'Increase'],
    [ENUMS.direction, 'down', t => t('降低'), 'Decrease'],
    [AUDIT, 'DECISION_PIPELINE_STARTED', t => t('启动决策比选流水线'), 'Start decision comparison pipeline'],
    [AUDIT, 'LAB_CELL_REVIEW_VERIFIED', t => t('独立化验凭证核验通过'), 'Independent lab evidence verified'],
    [AUDIT, 'PRODUCTION_RECOMMENDATION_MV_CHECKED', t => t('生产建议可调变量校验'), 'Production recommendation MV check'],
    [AUDIT, 'RECONCILIATION_GRAPH_MODEL_APPROVED', t => t('图谱派生衡算模型已核准'), 'Graph-derived balance model approved'],
    [AUDIT, 'RECONCILIATION_GRAPH_MODEL_RETIRED', t => t('图谱派生衡算模型已退役'), 'Graph-derived balance model retired'],
    [AUDIT, 'SECURITY_PROFILE_CHANGED', t => t('切换安全运行档位'), 'Switch security profile'],
    [REASONS, 'ENERGY_BALANCE', t => t('能量平衡校验'), 'Energy balance check'],
    [REASONS, 'MASS_BALANCE', t => t('物料平衡校验'), 'Mass balance check'],
    [REASONS, 'SYSTEM_GRAPH', t => t('图谱自动派生守恒模型'), 'Graph-derived conservation model'],
    [REASONS, 'UNSUPPORTED_CONTROL_BOUNDARIES', t => t('控制边界暂不支持自动核验'), 'Control boundaries not supported for auto-check'],
  ].forEach(function (entry) {
    var zh = entry[2](originalKey);
    entry[0][entry[1]] = zh;
    EN[zh] = entry[3];
  });
  Object.keys(deferredEnums).forEach(function (domain) {
    var table = ENUMS[domain] = {};
    Object.entries(deferredEnums[domain]).forEach(function (pair) {
      var code = pair[0], spec = pair[1], zh = spec[0](originalKey);
      table[code] = zh;
      if (spec[1]) EN[zh] = spec[1];
    });
  });
  function localizedEnum(domain, code, table) {
    var lazy = Object.prototype.hasOwnProperty.call(deferredEnums,domain) && deferredEnums[domain][code];
    return lazy ? lazy[0](_t) : _t(table[code]);
  }

  function _t(zh) { return (typeof root.t === 'function') ? root.t(zh) : zh; }

  var api = {
    AUDIT: AUDIT,
    ENUMS: ENUMS,
    REASONS: REASONS,
    NEXT_STEPS: NEXT_STEPS,
    REASON_PREFIXES: REASON_PREFIXES,
    EN: EN,
    /** 审计动作码 → 人语；未登记时原样返回代号（未登记由门拦，不在运行期炸）。 */
    audit: function (code) {
      var key = String(code == null ? '' : code);
      return AUDIT[key] ? _t(AUDIT[key]) : key;
    },
    /** 业务枚举 → 人语；domain 见 ENUMS 的键。未登记时原样返回。 */
    enumLabel: function (domain, value) {
      var raw = String(value == null ? '' : value);
      var table = ENUMS[domain];
      if (!table) return raw;
      if (Object.prototype.hasOwnProperty.call(table, raw)) return localizedEnum(domain, raw, table);
      var upper = raw.toUpperCase(), lower = raw.toLowerCase();
      if (Object.prototype.hasOwnProperty.call(table, upper)) return localizedEnum(domain, upper, table);
      if (Object.prototype.hasOwnProperty.call(table, lower)) return localizedEnum(domain, lower, table);
      return raw;
    },
    /**
     * 专家诊断码 → { label, code, known }。**中文 + 代号双显**（V6.7 H1 口径，见上方注释）。
     * 未登记时 label 原样等于 code、known=false —— 照常显示，绝不隐藏。
     */
    reason: function (code) {
      var raw = String(code == null ? '' : code).trim();
      if (!raw) return { label: '', code: '', known: false };
      if (REASONS[raw]) return { label: _t(REASONS[raw]), code: raw, known: true };
      for (var i = 0; i < REASON_PREFIXES.length; i++) {
        if (raw.indexOf(REASON_PREFIXES[i][0]) === 0) {
          return { label: _t(REASON_PREFIXES[i][1]), code: raw, known: true };
        }
      }
      return { label: raw, code: raw, known: false };
    },
    /** 诊断码的纯文本呈现：已登记 → 「中文（CODE）」；未登记 → 「CODE」。 */
    reasonText: function (code) {
      var r = api.reason(code);
      if (!r.code) return '';
      return r.known ? r.label + '（' + r.code + '）' : r.code;
    },
    /**
     * V6.7 J72/J76：失败原因码 → `{ label, nextStep, known }`。
     * `nextStep` 是**界面上确实存在的入口**的一句指路；没有登记就是空串，
     * 由调用方决定要不要显示，绝不编一个不存在的入口出来。
     */
    failure: function (code) {
      var raw = String(code == null ? '' : code).trim();
      if (!raw) return { label: '', nextStep: '', code: '', known: false };
      var known = !!REASONS[raw];
      return {
        label: known ? _t(REASONS[raw]) : '',
        nextStep: NEXT_STEPS[raw] ? _t(NEXT_STEPS[raw]) : '',
        code: raw,
        known: known,
      };
    },
    /** 该值是否已登记（供渲染层决定要不要额外标注原始代号）。 */
    hasEnum: function (domain, value) {
      var table = ENUMS[domain];
      if (!table) return false;
      var raw = String(value == null ? '' : value);
      return !!(table[raw] || table[raw.toUpperCase()] || table[raw.toLowerCase()]);
    },
  };

  if (typeof module === 'object' && module.exports) module.exports = api;   // 供 Node 门直接 require
  if (root) root.HumanLabels = api;
})(typeof window !== 'undefined' ? window : globalThis);
