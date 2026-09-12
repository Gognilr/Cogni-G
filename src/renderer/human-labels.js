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
    // ── 脱敏与分级 ──
    desensitization_restore: '脱敏还原', RESTORE_UNCLASSIFIED_FIELDS: '还原未分级字段',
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
    capability_rejected: '高危授权被拒',
    ACCESS_SCOPE_GRANTED: '授予访问范围', ACCESS_SCOPE_REVOKED: '收回访问范围',
    GOVERNANCE_ACCESS_GRANTED: '授予治理访问权', GOVERNANCE_ACCESS_REVOKED: '收回治理访问权',
    entity_access_refused: '实体访问被拒', entity_access_admin_bypass: '管理员越权访问放行',
    production_batch_scope_admin_bypass: '管理员绕过批次范围',
    IPC_UNAUTHORIZED_SENDER: '非法来源调用拦截', IPC_RATE_LIMIT_HIT: '触发限流',
    // ── 备份与完整性 ──
    DATABASE_BACKUP_CREATED: '创建数据库备份', DATABASE_BACKUP_RESTORED: '恢复数据库备份',
    BACKUP_POLICY_UPDATED: '更新备份策略', BACKUP_HISTORY_CLEARED: '清空备份历史',
    BACKUP_RESTORE_PREFLIGHT: '恢复前预检',
    BACKUP_PASSWORD_LEGACY_MIGRATED: '迁移旧备份口令',
    DATABASE_CLEARED: '清空数据库', WATCHDOG_RESET: '看门狗重置',
    // ── 数据接入与映射 ──
    HISTORIAN_IMPORT: '导入历史数据', HISTORIAN_DELETE: '删除历史数据',
    HISTORIAN_WINDOW_CONFIRMED: '确认稳态窗', HISTORIAN_LABELS_PAIRED: '时滞配对',
    LIMS_FILE_IMPORT: '导入化验文件',
    LAB_REPORT_WRITE_TASK: '化验报告写入任务', LAB_REPORT_WRITE_HISTORIAN: '化验报告写入历史库',
    SOURCE_PROFILE_DRAFT_SAVED: '保存来源档案草稿', SOURCE_PROFILE_PUBLISHED: '发布来源档案',
    SOURCE_PROFILE_DISABLED: '停用来源档案',
    SOURCE_MAPPING_REVISION_PUBLISHED: '发布映射规则版本',
    MAPPING_RECEIPT_FROZEN: '冻结映射回执', MAPPING_BACKFILL_COMPLETED: '映射回填完成',
    MAPPING_EXCEPTION_SUBMITTED: '提交映射异常', MAPPING_EXCEPTION_ASSIGNED: '指派映射异常',
    MAPPING_EXCEPTION_RULE_PROPOSED: '提出映射异常规则',
    MAPPING_EXCEPTION_RULE_APPROVED: '批准映射异常规则',
    MAPPING_EXCEPTION_MATERIALIZED: '落实映射异常规则',
    HANDOVER_FACTS_IMPORTED: '导入交接班事实',
    OFFLINE_CDP_EXPORTED: '导出离线数据包', OFFLINE_RESULT_RECEIVED: '接收离线结果',
    OFFLINE_IMPORT_VERIFIED: '离线导入校验通过', OFFLINE_IMPORT_REJECTED: '离线导入被拒',
    COLLAB_PACK_EXPORTED: '导出协同包', COLLAB_PACK_IMPORTED: '导入协同包',
    INDUSTRY_PACK_EXPORTED: '导出行业包', INDUSTRY_PACK_IMPORTED: '导入行业包',
    // ── 生产批次与证据 ──
    PRODUCTION_BATCH_DRAFT_UPDATED: '更新生产批次草稿',
    PRODUCTION_BATCH_ASSEMBLY_CONFIRMED: '确认批次组装',
    PRODUCTION_BATCH_CONFIRMED: '确认生产批次',
    PRODUCTION_BATCH_TASK_CREATED: '由批次创建任务',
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
    EXPERT_EXPERIENCE_DELETED: '删除专家经验',
    CASE_REVIEW_MARKED_GOLDEN: '标记黄金案例',
    PROMPT_DOMAIN_BLOCK_UPDATED: '更新领域提示词块',
    STRATEGY_TEMPLATE_ACTIVATED: '激活策略模板', STRATEGY_TEMPLATE_DEACTIVATED: '停用策略模板',
    // ── 图谱 ──
    GRAPH_NODE_ADDED: '新增图谱节点', GRAPH_NODE_DELETED: '删除图谱节点',
    GRAPH_EDGE_ADDED: '新增图谱连线', GRAPH_EDGE_DELETED: '删除图谱连线',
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
    ML_PREDICT_SKIPPED_NO_PROCESS: '无工艺范围跳过预测',
    MODEL_QUALIFICATION_ASSESSED: '评估模型资格',
    MODEL_VALIDATION_RUN_RECORDED: '记录模型验证运行',
    CANDIDATE_ADMISSION_RECORDED: '记录候选准入',
    TRAINING_ADMISSION_APPROVED: '批准训练准入',
    PREDICTION_OBSERVATION_RECORDED: '记录预测观测',
    PREDICTION_OBSERVATION_ACTUAL_RECORDED: '回录预测实测值',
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
    // 严重度（发现/告警/数据质量事件）
    severity: { critical: '极高危', high: '高', medium: '中', low: '低', info: '提示' },
    // 外部模型调用结果（external_call_audits.call_status）
    callStatus: { success: '成功', failed: '失败', timeout: '超时', pending: '进行中' },
    // 数据来源（*.data_origin）—— V6.7 E1：渲染层据此打「演示数据」角标
    dataOrigin: {
      SYNTHETIC_DEMO: '演示数据', V65_SYNTHETIC_DEMO: '演示数据',
      LEGACY_EXISTING: '存量数据', FIELD: '现场数据', IMPORTED: '导入数据',
    },
  };

  // ══ 英文词条（由 npm run human:label-sync-i18n 写进 locales/en.js）══════════
  // 只登记本文件新引入的中文；早已在 en.js 里的旧词条不重复列。
  var EN = {
    '提交执行反馈': 'Submit execution feedback',
    '记录建议动作包': 'Record recommendation action package',
    '记录建议有效性': 'Record recommendation effectiveness',
    '建议步长超限已截断': 'Recommendation step clipped to max',
    '建议步长缺少基准值': 'Recommendation step baseline missing',
    '过滤不可调字段建议': 'Filter non-adjustable field recommendation',
    '建议方向与当前值冲突': 'Recommendation direction conflicts with current value',
    '封存决策回执': 'Seal decision receipt',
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
    '化验报告写入任务': 'Write lab report to task',
    '化验报告写入历史库': 'Write lab report to historian',
    '保存来源档案草稿': 'Save source profile draft',
    '发布来源档案': 'Publish source profile', '停用来源档案': 'Disable source profile',
    '发布映射规则版本': 'Publish mapping revision',
    '冻结映射回执': 'Freeze mapping receipt', '映射回填完成': 'Mapping backfill completed',
    '提交映射异常': 'Submit mapping exception', '指派映射异常': 'Assign mapping exception',
    '提出映射异常规则': 'Propose mapping exception rule',
    '批准映射异常规则': 'Approve mapping exception rule',
    '落实映射异常规则': 'Materialize mapping exception rule',
    '导入交接班事实': 'Import handover facts',
    '离线导入校验通过': 'Offline import verified', '离线导入被拒': 'Offline import rejected',
    '导出协同包': 'Export collaboration pack', '导入协同包': 'Import collaboration pack',
    '更新生产批次草稿': 'Update production batch draft',
    '确认批次组装': 'Confirm batch assembly',
    '确认生产批次': 'Confirm production batch',
    '由批次创建任务': 'Create task from batch', '指派批次任务': 'Assign batch task',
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
    '无工艺范围跳过预测': 'Skip prediction: no process scope',
    '评估模型资格': 'Assess model qualification',
    '记录模型验证运行': 'Record model validation run',
    '记录候选准入': 'Record candidate admission',
    '批准训练准入': 'Approve training admission',
    '记录预测观测': 'Record prediction observation',
    '回录预测实测值': 'Record prediction actual value',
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
  };

  function _t(zh) { return (typeof root.t === 'function') ? root.t(zh) : zh; }

  var api = {
    AUDIT: AUDIT,
    ENUMS: ENUMS,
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
      if (table[raw]) return _t(table[raw]);
      var upper = raw.toUpperCase(), lower = raw.toLowerCase();
      if (table[upper]) return _t(table[upper]);
      if (table[lower]) return _t(table[lower]);
      return raw;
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
