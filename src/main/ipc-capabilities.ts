/**
 * T4 高风险 IPC Capability 控制
 *
 * 工作原理：
 * 1. 前端通过 `auth:requestCapability(password, op)` 二次验证密码后获取一次性 capability token
 * 2. 高危 handler 消费 token（`requireCapability(token, op)`）：
 *    - 无效 token → 抛出 CapabilityError → 拒绝并记审计日志
 *    - 有效 token → 消费（删除）后放行
 * 3. Token 有效期 30 秒，同一 op 的 token 同时只允许一个（前端再次申请时旧 token 作废）
 *
 * 高危操作（op）列表：
 *   task:delete / task:deleteWithCascade / backup:create / backup:restore /
 *   model:callExternalModel / model:enqueue /
 *   desensitization:restore / cdp:export / ml:trainFromArchived
 */

import { v4 as uuidv4 } from 'uuid';

const TOKEN_TTL_MS = 30 * 1000; // 默认 30 秒

/** V5.6 F2：单机专家同会话二次确认的声明式 IPC 策略。 */
export interface IpcPolicy {
  auth: 'login' | 'admin';
  stepUp?: 'session' | 'single_use';
  capabilityOp?: string;
  entity?: 'task' | 'project' | 'system';
  audit?: string;
}

/** 仅列出真正改变全局约束、外发模型或历史证据的操作；普通录入不在此表。 */
export const IPC_POLICIES: Readonly<Record<string, IpcPolicy>> = Object.freeze({
  'labVerifier:manage': { auth: 'admin', stepUp: 'single_use', capabilityOp: 'lab.verifier.manage', entity: 'system', audit: 'LAB_VERIFIER_GRANTED_OR_REVOKED' },
  'historian:manageWorkbookReview': { auth: 'admin', stepUp: 'single_use', capabilityOp: 'workbook.review.manage', entity: 'system', audit: 'WORKBOOK_READ_GRANTED_OR_REVOKED' },
  'backup:create': { auth: 'admin', stepUp: 'single_use', capabilityOp: 'backup:create', entity: 'system', audit: 'BACKUP_CREATE' },
  'backup:createWithStored': { auth: 'admin', stepUp: 'single_use', capabilityOp: 'backup:createWithStored', entity: 'system', audit: 'BACKUP_CREATE' },
  'backup:setPassword': { auth: 'admin', stepUp: 'single_use', capabilityOp: 'backup:setPassword', entity: 'system', audit: 'BACKUP_PASSWORD_SET' },
  'backup:restore': { auth: 'admin', stepUp: 'single_use', capabilityOp: 'backup:restore', entity: 'system', audit: 'BACKUP_RESTORE' },
  'setting:setMultiple': { auth: 'login', stepUp: 'single_use', capabilityOp: 'setting.setMultiple', entity: 'system', audit: 'GLOBAL_SETTINGS_BATCH_UPDATED' },
  'settingsControl:setSecurityProfile': { auth: 'admin', stepUp: 'single_use', capabilityOp: 'settings.securityProfile.switch', entity: 'system', audit: 'SECURITY_PROFILE_CHANGED' },
  'settingsControl:setBackupPolicy': { auth: 'admin', stepUp: 'single_use', capabilityOp: 'settings.control.admin', entity: 'system', audit: 'BACKUP_POLICY_UPDATED' },
  'settingsControl:setDpBudgetLimit': { auth: 'admin', stepUp: 'single_use', capabilityOp: 'settings.control.admin', entity: 'system', audit: 'DP_BUDGET_LIMIT_UPDATED' },
  'settingsControl:setCanaryMode': { auth: 'admin', stepUp: 'single_use', capabilityOp: 'settings.control.admin', entity: 'system', audit: 'OUTBOUND_CANARY_MODE_UPDATED' },
  'settingsControl:setCorpusQualityWeights': { auth: 'admin', stepUp: 'single_use', capabilityOp: 'settings.control.admin', entity: 'system', audit: 'CORPUS_QUALITY_WEIGHTS_UPDATED' },
  'settingsControl:setDagFusionEnabled': { auth: 'admin', stepUp: 'single_use', capabilityOp: 'settings.control.admin', entity: 'system', audit: 'DAG_TOPOLOGY_FUSION_UPDATED' },
  'settingsControl:setNodeCodeRule': { auth: 'admin', stepUp: 'single_use', capabilityOp: 'settings.control.admin', entity: 'system', audit: 'NODE_CODE_RULE_UPDATED' },
  'rule:saveExpressionRule': { auth: 'login', stepUp: 'single_use', capabilityOp: 'rule.expression.edit', entity: 'system', audit: 'EXPRESSION_RULE_SAVED' },
  'rule:createConstraintRule': { auth: 'admin', stepUp: 'single_use', capabilityOp: 'rule.expression.edit', entity: 'system', audit: 'CONSTRAINT_RULE_CREATED' },
  'rule:updateConstraintRule': { auth: 'admin', stepUp: 'single_use', capabilityOp: 'rule.expression.edit', entity: 'system', audit: 'CONSTRAINT_RULE_UPDATED' },
  'rule:deleteExpertExperience': { auth: 'admin', stepUp: 'single_use', capabilityOp: 'rule:deleteExpertExperience', entity: 'system', audit: 'EXPERT_EXPERIENCE_DELETED' },
  'rule:deleteExpressionRule': { auth: 'admin', stepUp: 'single_use', capabilityOp: 'rule:deleteExpressionRule', entity: 'system', audit: 'EXPRESSION_RULE_DELETED' },
  'rule:markCaseAsGoldenTask': { auth: 'admin', stepUp: 'single_use', capabilityOp: 'rule:markCaseAsGoldenTask', entity: 'system', audit: 'CASE_REVIEW_MARKED_GOLDEN' },
  'rule:deleteConstraintRule': { auth: 'admin', stepUp: 'single_use', capabilityOp: 'rule:deleteConstraintRule', entity: 'system', audit: 'CONSTRAINT_RULE_DELETED' },
  'rule:confirmDraftRule': { auth: 'admin', stepUp: 'single_use', capabilityOp: 'rule:confirmDraftRule', entity: 'system', audit: 'CONSTRAINT_RULE_DRAFT_CONFIRMED' },
  'rule:ignoreDraftRule': { auth: 'admin', stepUp: 'single_use', capabilityOp: 'rule:ignoreDraftRule', entity: 'system', audit: 'CONSTRAINT_RULE_DRAFT_IGNORED' },
  'rule:importConstraintRules': { auth: 'admin', stepUp: 'single_use', capabilityOp: 'rule:importConstraintRules', entity: 'system', audit: 'CONSTRAINT_RULES_IMPORTED' },
  'model:setDefaultProvider': { auth: 'login', stepUp: 'single_use', capabilityOp: 'model.activate', entity: 'system', audit: 'MODEL_PROVIDER_ACTIVATED' },
  'prompt:activateVersion': { auth: 'login', stepUp: 'single_use', capabilityOp: 'prompt.activate', entity: 'system', audit: 'PROMPT_VERSION_ACTIVATED' },
  'prompt:rollbackVersion': { auth: 'login', stepUp: 'single_use', capabilityOp: 'prompt.activate', entity: 'system', audit: 'PROMPT_VERSION_ROLLED_BACK' },
  // 单位维护沿用已有 graph.edit 会话 token，避免同一组态工作中重复弹窗。
  'unit:add': { auth: 'login', stepUp: 'session', capabilityOp: 'graph.edit', entity: 'system', audit: 'UNIT_ADDED' },
  'unit:delete': { auth: 'login', stepUp: 'session', capabilityOp: 'graph.edit', entity: 'system', audit: 'UNIT_DELETED' },
  'industrialLimits:upsert': { auth: 'admin', stepUp: 'single_use', capabilityOp: 'industrialLimits.edit', entity: 'system', audit: 'INDUSTRIAL_LIMIT_UPSERT' },
  'industrialLimits:delete': { auth: 'admin', stepUp: 'single_use', capabilityOp: 'industrialLimits.edit', entity: 'system', audit: 'INDUSTRIAL_LIMIT_DELETE' },
  'industrialLimits:setEnabled': { auth: 'admin', stepUp: 'single_use', capabilityOp: 'industrialLimits.edit', entity: 'system', audit: 'INDUSTRIAL_LIMIT_UPDATED' },
  'pack:import': { auth: 'login', stepUp: 'single_use', capabilityOp: 'pack.import', entity: 'system', audit: 'INDUSTRY_PACK_IMPORTED' },
  'pack:importBundled': { auth: 'login', stepUp: 'single_use', capabilityOp: 'pack.import', entity: 'system', audit: 'INDUSTRY_PACK_IMPORTED' },
  // G1：核心实体写入统一经 executePolicy（认证、Zod、许可证与会话 token）。
  'scaleup:createProject': { auth: 'login', stepUp: 'session', capabilityOp: 'scaleup.edit', entity: 'project', audit: 'SCALEUP_PROJECT_CREATED' },
  'scaleup:upsertLevel': { auth: 'login', stepUp: 'session', capabilityOp: 'scaleup.edit', entity: 'project', audit: 'SCALEUP_LEVEL_UPSERTED' },
  'scaleup:run': { auth: 'login', stepUp: 'session', capabilityOp: 'scaleup.edit', entity: 'project', audit: 'SCALEUP_RUN_CREATED' },
  // V6.4 Q1-B：级别间字段映射的人工确认是"这两个装置的这两个参数是同一个量"这一断言的
  // 唯一来源，只有它允许进入推演口径换算，故与其余放大写操作同级鉴权。
  // 不声明 audit：确认人/确认时刻是映射表自身的一等列（DDL 强制非空），不随 audit_logs
  // 的 90 天归档消失；再往审计表写一份反而制造两个可能不一致的真相源。
  'scaleup:suggestFieldMappings': { auth: 'login', stepUp: 'session', capabilityOp: 'scaleup.edit', entity: 'project' },
  'scaleup:confirmFieldMapping': { auth: 'login', stepUp: 'session', capabilityOp: 'scaleup.edit', entity: 'project' },
  'scaleup:rejectFieldMapping': { auth: 'login', stepUp: 'session', capabilityOp: 'scaleup.edit', entity: 'project' },
  'scaleup:setFieldMapping': { auth: 'login', stepUp: 'session', capabilityOp: 'scaleup.edit', entity: 'project' },
  // V6.8 S4-2a（R24）：放大推演任务。建任务会同事务落基准值并写放大档案，与其余放大写操作同级鉴权；
  // 就绪判定与清单只读，但同样要登录 + 许可门 + 项目归属。任务建出后的「开始分析」走通用任务通道。
  'scaleupDeduction:create': { auth: 'login', stepUp: 'session', capabilityOp: 'scaleup.edit', entity: 'project', audit: 'SCALEUP_DEDUCTION_TASK_CREATED' },
  'scaleupDeduction:assess': { auth: 'login', entity: 'project' },
  'scaleupDeduction:list': { auth: 'login', entity: 'project' },
  // V6.8 S4-2c：报告与实测只读；按项目取列表、按任务取单个（反馈弹窗用），导出另走任务导出口径。
  'scaleupDeduction:basisTasks': { auth: 'login', entity: 'project' },
  'scaleupDeduction:report': { auth: 'login' },
  'scaleupDeduction:exportReport': { auth: 'login', entity: 'task' },
  // Batch 1（P0）：一拖即喂分诊、自由汇总表确认导入、.cdpr 自动归位、本地 6 章报告
  'historian:triageDroppedFile': { auth: 'login', entity: 'system' },
  'historian:profileSummaryTable': { auth: 'login', entity: 'system' },
  'historian:importSummaryTable': { auth: 'login', entity: 'system', audit: 'SUMMARY_TABLE_IMPORTED' },
  'historian:createDraftTaskFromSummaryRow': { auth: 'login', entity: 'system', audit: 'SUMMARY_ROW_DRAFT_CREATED' },
  'task:autoRouteCdpr': { auth: 'login', entity: 'task', audit: 'CDPR_AUTO_ROUTED' },
  'task:generateLocalEngineReport': { auth: 'login', entity: 'task' },
  // Batch 2（P1）：探索轨 ML（EXPLORATORY_ONLY）与就地补填 r
  'ml:exploratoryOverview': { auth: 'login', entity: 'system' },
  'ml:exploratoryWhatIf': { auth: 'login', entity: 'system' },
  'ml:exploratorySimilar': { auth: 'login', entity: 'system' },
  'ml:saveRepeatabilityR': { auth: 'login', entity: 'system', audit: 'REPEATABILITY_R_SAVED' },
  // Batch 3（P2）：字典宽表批量更新、红线原地保存与试检
  'graph:batchUpsertFields': { auth: 'login', stepUp: 'session', capabilityOp: 'graph.edit', entity: 'system', audit: 'DICT_BATCH_UPDATED' },
  'rule:applyInlineBoundaryUpdate': { auth: 'admin', stepUp: 'single_use', capabilityOp: 'rule.expression.edit', entity: 'system', audit: 'BOUNDARY_INLINE_UPDATED' },
  'rule:dryRunBoundaryOnRecentTasks': { auth: 'login', entity: 'system' },
  // B2-2（OPT-12）：外发预览就地一键批量将未分级字段设为 B 类脱敏外发（强制二次验密）
  'field:quickClassifyOutboundB': { auth: 'admin', stepUp: 'single_use', capabilityOp: 'field:quickClassifyOutboundB', entity: 'system', audit: 'FIELD_CLASSIFICATION_QUICK_SET_B' },
});

/**
 * 按操作覆盖 token 有效期。
 * graph.edit：工艺组态中心内的图谱/字典编辑为"连续高频写操作"，用户要求
 * "验证一次后，只要不退出工艺组态中心就不再重复验证"。该 token 已是 reusable
 * （验证通过不消费），此处给一个工作会话级长 TTL；前端在离开工艺组态中心页面时
 * 主动清除缓存的 token，因此"离开再进入"仍需重新验证，安全语义不被削弱。
 */
const OP_TTL_OVERRIDES: Record<string, number> = {
  'graph.edit': 8 * 60 * 60 * 1000, // 8 小时（覆盖一个工作会话）
  // P0-B1：数据导入中心的写操作（导入/映射/确认窗）同属"连续高频写操作"
  // 场景，复用 graph.edit 的会话级语义：验证一次，停留期间复用，离开页面清缓存。
  'historian.import': 8 * 60 * 60 * 1000,
  // #11：工况事件记录（创建/编辑/删除）是日常高频轻量写操作，不应复用 graph.edit
  // 这一图谱拓扑级高危 token。给独立会话级 TTL：验证一次，停留期间复用。
  'event.edit': 8 * 60 * 60 * 1000,
  // V4.0：经济中心/放大中心的新表写操作——独立于 graph.edit（离开工艺组态中心即失效），
  // 各自在新页取得、停留期间复用、离页清缓存（复核方案 §5.0.2）。
  'econ.edit': 8 * 60 * 60 * 1000,
  'econ.formula.approve': 10 * 60 * 1000,
  'scaleup.edit': 8 * 60 * 60 * 1000,
  'trace.edit': 8 * 60 * 60 * 1000,
  'sop.edit': 8 * 60 * 60 * 1000,
  // V6.0 C1：血缘补录同属"停留页面内连续轻量写"，与 trace.edit 同口径给会话级 TTL。
  'provenance.edit': 8 * 60 * 60 * 1000,
  // V5.0 V5-9：协作包导出/导入（admin-only）。刻意不给 8h 会话级——外来文件导入=攻击面，
  // 10 分钟窗口 + 一次性消费（consume），每次导出/提交导入都需重新二次验证。
  'collab.import': 10 * 60 * 1000,
};

interface CapabilityEntry {
  token: string;
  op: string;
  expiresAt: number;
  /** P0-#5：签发该 token 的用户 id，绑定会话（锁屏/登出/换人时整体作废）*/
  userId: number | null;
  /** 切档与具名核验人授撤：二验后的同账号重登、改密、降权等都要拒绝。 */
  profileProof?: () => boolean;
}

function profileProofValid(entry: CapabilityEntry): boolean {
  if (entry.op !== 'settings.securityProfile.switch' && entry.op !== 'lab.verifier.manage') return true;
  try { return entry.profileProof?.() === true; } catch { return false; }
}

/** 高危操作白名单（仅此列表中的 op 可申请 capability token）*/
export const HIGH_RISK_OPS = new Set([
  'task:delete',
  'task:deleteWithCascade',
  'backup:create',
  'backup:createWithStored',
  'backup:setPassword',
  'backup:restore',
  'model:callExternalModel',
  'model:enqueue',
  'desensitization:restore',
  'cdp:export',
  'ml:trainFromArchived',
  'ml:trainFromExcel',
  'graph.edit',          // 工艺图谱拓扑编辑（修改节点/边影响分析结果）
  'graph.reset',         // #3：重置为内置图谱（破坏性，graph:resetToBuiltin 消费，一次性）
  'event.edit',          // #11：工况事件记录写操作（轻量，独立于 graph.edit，会话级 reusable）
  'rule:deleteConstraintRule', // 问题#9：删除约束规则（影响规则引擎拦截，需二次确认）
  'rule:confirmDraftRule',     // P5-3：确认激活驳回沉淀草稿规则（激活后影响规则拦截）
  'rule:ignoreDraftRule',      // P0-A：忽略草稿会永久写入指纹并删除候选规则
  'rule:importConstraintRules', // P0-A：原子导入全局约束规则
  'rule:deleteExpertExperience', // 问题#12：删除专家经验（影响经验复用与建议生成，需二次确认）
  'rule:deleteExpressionRule',   // V5.3 E1：删除表达式约束规则（影响规则引擎双道拦截，需二次确认）
  'rule:markCaseAsGoldenTask',   // P0-A：黄金案例会进入知识复用，需管理员二次确认
  'audit:deleteDesensitizationRule', // 问题#14①：删除脱敏规则（影响数据外发脱敏，需二次确认）
  'audit:manageStrategyTemplate',
  'audit:upsertRuleForField',
  'field:quickClassifyOutboundB',    // B2-2（OPT-12）：外发预览就地一键批量设为 B 类脱敏外发（一次性二次验密）
  'lab.verifier.manage',
  'workbook.review.manage', // 独立于导入、生产职责与普通设置
  'mapping.change.approve', // R59 approval is not an import grant; single-use token.
  'historian.import',    // P0-B1：历史数据导入网关写操作（导入/删批次/映射/确认稳态窗）
  'pack.import',         // G0：行业包导入（整段写入十余张行业知识表，高危）
  'sandbox.wipe',        // H6：退出沙箱并清空沙箱目录（破坏性，删除整个沙箱数据，需二次确认）
  'datadir.change',      // V6.4 A2：变更数据目录（整棵 userData 子树搬到别的盘 + 重启，admin-only 一次性消费）
  'setting.setSuperDevPassword', // #14：设置/更改超级开发者密码（高危，影响清库权限）
  'setting.clearDatabase',       // #14：一键清库（极高危，批量删除数据，需超级密码 + 二次确认）
  'license.revoke',
  'setting.setMultiple',         // V5.6 F2：全局设置批量修改
  'settings.securityProfile.switch',
  'settings.control.admin',      // V6.3 S1：具名设置控制面（秘密、备份、DP 与系统参数）
  'rule.expression.edit',        // V5.6 F2：表达式规则会改变规则引擎拦截语义
  'model.activate',              // V5.6 F2：切换默认外部模型
  'model.registry.approve',      // V5.7 M3：审批可追溯训练制品进入发布候选
  'model.registry.activate',     // V5.7 M3：激活/回滚工艺模型注册版本
  'model.qualification.assess', // V6.0 K3：写入正式资格评估记录，影响正式建议准入
  'model.champion.evaluate', // V6.2 H6：写入不可变 Champion/Challenger 判定账
  'model.champion.promote', // V6.2 H6：通过预注册门和人工二次认证后晋级 Challenger
  'model.champion.rollback', // V6.2 H6：已验证版本回退/熔断回退
  'model.validation.record', // V6.3 S5：写入 model_validation_runs 唯一入口，直接影响晋级门可通过性
  'prediction.observation.edit', // V6.0 M1：预测—实绩事实回录，影响模型真实绩效口径
  'recommendation.effectiveness.edit', // V6.0 M2：建议兑现事实回录，影响训练候选口径
  'causal.attribution.run', // V6.0 C3a：写入配对批次因果归因证据
  'prompt.activate',             // V5.6 F2：激活/回滚提示词版本
  'industrialLimits.edit',       // V5.6 F2：绝对物理极值会改变安全硬约束
  'econ.edit',           // V4.0 A 模块：经济新表写操作（账套/条目/快照，会话级 reusable）
  'econ.formula.approve', // V6.0 外部审查 B5：转换公式独立审批（admin-only，一次性）
  'scaleup.edit',        // V4.0 B 模块：放大项目/推演写操作（会话级 reusable）
  'trace.edit',          // V5.0：批次谱系手动补录/回填写操作（会话级 reusable）
  'sop.edit',            // V5.0：SOP 文档生成/编辑/签发写操作（会话级 reusable）
  'collab.import',       // V5.0 V5-9：协作包导出/导入（admin-only，10 分钟一次性消费）
  'runtime.switchMode',  // V6.0 A1：切换运行模式（DEMO/DEVELOPMENT/PRODUCTION，改变全系统证据门严格度，admin-only 一次性消费）
  'training.admission.approve', // V6.0 H2：专家批准 B 级数据进正式训练（放行数据质量门，admin-only 一次性消费）
  'data.quality.event.resolve', // V6.5 R30：处理质量例外（改写"未解决例外"计数，进而影响批次等级与训练准入口径，admin-only 一次性消费）
  'provenance.edit',     // V6.0 C1：数据血缘补录（原始来源/变换/消费），会话级 reusable
  'production.evidence.snapshot', // V6.0 N1：写入生产证据门联判快照（影响正式建议准入），会话级 reusable
  'demo.manage',         // O2：演示数据一键载入/清除（admin-only，破坏性——清除按标记批量删演示行，默认 30s 一次性消费，不给会话级复用）
]);

// ── V6.7 K1：安全档位（二次验证的执行强度）───────────────────────────────────
//
// 背景（负责人 2026-09-13 裁定）：本产品是**单机离线**的专家/研发工具，使用者就是
// 数据所有者本人，登录已经用同一套凭据验证过同一个人。对每一次日常写操作再问一次
// 密码，不增加任何身份信息量，只制造摩擦——而摩擦会诱发代偿行为（弱口令、便签、
// 疲劳点击），**净安全性反而下降**。首客验收实测：走完"导入一份 DCS 文件"要输 4 次
// 密码，其中 3 次是同一个 8h reusable 的 `historian.import`。
//
// 但"全部取消"同样不对。真正值得拦一道的只有三类，且理由各不相同：
//
//   ① **破坏性且不可逆**——清库、恢复备份、重置图谱、清沙箱、搬数据目录、级联删除。
//      这类拦的是**误操作**，不是身份冒用。
//   ② **数据离开本机**——调用云端模型、导出离线包、还原脱敏、删脱敏规则。
//      这与本产品"本地保密"的核心定位直接相关：数据一旦出站就收不回来，
//      多一次确认是对"绝密数据"四个字负责，而不是不信任使用者。
//   ③ **改变全局安全/证据边界**——超级开发者密码、运行模式切换。
//
// 其余约 47 个高危 op（建规则、改限值、切提示词版本、导工艺包、导历史数据、
// 模型注册与晋级、变更集流程…）全部是**专家的日常工作**，登录即授权。
//
// ⚠ 两条硬边界，改本段前必须读：
//   · 本档位**只影响"做之前拦不拦"，绝不影响审计**。所有操作照常写 audit_logs，
//     "什么时候做了什么"完全可追溯——审计才是安全性的真正载体。
//   · 本档位**不替代登录**。`ctx.requireAuth()` 在 `executePolicy` 里独立执行，
//     未登录一律拒绝，与档位无关。
//
// 对"离开工位被他人操作"这一真实风险，正确手段是**空闲自动锁屏**（见 K2），
// 而不是逐操作输密码——后者在 8h TTL 窗口内对攻击者毫无阻挡，却天天折磨本人。
export type SecurityProfile =
  | 'single_user'   // 默认：单机专家模式，登录即授权，仅下方保留集要求二次验证
  | 'controlled';   // 受控模式：恢复 V6.7 之前的行为，全部高危 op 均要求二次验证

export const DEFAULT_SECURITY_PROFILE: SecurityProfile = 'single_user';

/** 档位在 `app_settings` 中的键名。缺行即按默认档（单机专家）处理。 */
export const SECURITY_PROFILE_SETTING_KEY = 'security_profile';

/**
 * `single_user` 档位下**仍然**要求二次验证的最小保留集。
 *
 * 硬编码在代码里、不经过任何设置项——设置只能把档位切得更严（`controlled`），
 * 不能把这里的任何一条放开。
 */
export const ALWAYS_STEP_UP_OPS: ReadonlySet<string> = new Set([
  'lab.verifier.manage',
  'workbook.review.manage',
  'ml:trainFromExcel',
  'mapping.change.approve',
  'model:enqueue',
  // ① 破坏性且不可逆
  'setting.clearDatabase',        // 一键清库
  'backup:restore',               // 恢复备份＝整库被覆盖
  'backup:setPassword',           // 改了就解不开所有既有备份
  'sandbox.wipe',                 // 清空整个沙箱目录
  'graph.reset',                  // 重置为内置图谱，抹掉用户自建拓扑
  'datadir.change',               // 整棵数据目录搬盘并重启
  'task:deleteWithCascade',       // 级联删除，连带面远超单条
  'demo.manage',                  // 按标记批量删演示行

  // ② 数据离开本机（"本地保密"定位的直接体现）
  'model:callExternalModel',      // 把工艺数据发往云端模型
  'cdp:export',                   // 导出离线数据包
  'desensitization:restore',      // 还原脱敏＝在界面上暴露原始敏感值
  'audit:deleteDesensitizationRule', // 删脱敏规则＝此后外发不再脱敏
  'audit:manageStrategyTemplate',    // 修改或删除外发脱敏策略模板
  'audit:upsertRuleForField',
  'field:quickClassifyOutboundB',    // 外发预览就地批量将未分级字段设为 B 类脱敏外发（任何档位均须二次验密）

  // ③ 改变全局安全/证据边界
  'settings.securityProfile.switch',
  'setting.setSuperDevPassword',  // 超级开发者密码，控制清库权限
  'license.revoke',               // 撤销本机激活状态
  'runtime.switchMode',           // 切换运行模式，改变全系统证据门严格度
]);

/**
 * 当前档位的解析器。由 `bootstrap` 注入（读 app_settings），
 * 与 `bindActorUserIdResolver` 同样采用注入而非反向 import，避免循环依赖。
 * 未注入或读取失败时一律退到默认档位——默认值本身就是宽松档，语义一致。
 */
let securityProfileResolver: () => SecurityProfile = () => DEFAULT_SECURITY_PROFILE;

export function bindSecurityProfileResolver(resolver: () => SecurityProfile): void {
  securityProfileResolver = resolver;
}

/** 当前安全档位；读取失败按默认档（单机专家）处理，与 isStepUpRequired 同口径。 */
export function currentSecurityProfile(): SecurityProfile {
  try { return securityProfileResolver() === 'controlled' ? 'controlled' : 'single_user'; } catch { return DEFAULT_SECURITY_PROFILE; }
}

/**
 * 业务职责**授权**用的档位（V6.8 第三轮复核 RV-2）：读取失败按受控档处理（fail-closed）。
 * 与 `currentSecurityProfile()` 的区别只在异常分支——二次验证沿用「读不到按默认档」的既有口径，
 * 但单机隐式职责（R16）是放行条件，读档异常时不得据此放行。
 */
export function securityProfileForAuthorization(): SecurityProfile {
  try { return securityProfileResolver() === 'single_user' ? 'single_user' : 'controlled'; } catch { return 'controlled'; }
}

/** 该 op 在当前档位下是否仍要求二次验证。 */
export function isStepUpRequired(op: string): boolean {
  if (currentSecurityProfile() === 'controlled') return true;
  return ALWAYS_STEP_UP_OPS.has(op);
}

export class CapabilityError extends Error {
  readonly errorCode = 'CAPABILITY_REQUIRED';
  constructor(op: string) {
    super(`操作 "${op}" 需要有效的 capability token，请先通过二次验证`);
    this.name = 'CapabilityError';
  }
}

export class CapabilityExpiredError extends Error {
  readonly errorCode = 'CAPABILITY_EXPIRED';
  constructor(op: string) {
    super(`操作 "${op}" 的 capability token 已过期或无效，请重新验证`);
    this.name = 'CapabilityExpiredError';
  }
}

export class CapabilityActorMismatchError extends Error {
  readonly errorCode = 'CAPABILITY_ACTOR_MISMATCH';
  constructor(op: string) {
    super(`操作 "${op}" 的 capability token 不属于当前登录用户，请重新验证`);
    this.name = 'CapabilityActorMismatchError';
  }
}

class CapabilityManager {
  /** key = op，value = token 条目（同一 op 同时只有一个有效 token）*/
  private store = new Map<string, CapabilityEntry>();
  private actorUserIdResolver: () => number | null = () => null;

  /** 由 ipc-context 注入主进程会话解析器，避免 capability 层反向导入形成循环依赖。 */
  bindActorUserIdResolver(resolver: () => number | null): void {
    this.actorUserIdResolver = resolver;
  }

  /**
   * 签发一次性 capability token（签发新 token 时旧 token 自动作废）
   * @param op 操作名称（必须在 HIGH_RISK_OPS 中）
   * @returns UUID token 字符串
   */
  issue(op: string, userId: number | null = null, profileProof?: () => boolean): string {
    if (!HIGH_RISK_OPS.has(op)) {
      throw new Error(`未知的高危操作: ${op}`);
    }
    const token = uuidv4();
    const boundUserId = userId ?? this.actorUserIdResolver();
    const ttl = OP_TTL_OVERRIDES[op] ?? TOKEN_TTL_MS;
    this.store.set(op, {
      token,
      op,
      expiresAt: Date.now() + ttl,
      userId: boundUserId, profileProof,
    });
    return token;
  }

  /** 该 op 的有效 TTL（毫秒）——供 auth:requestCapability 如实回报前端，避免 TTL 失配。*/
  ttlFor(op: string): number {
    return OP_TTL_OVERRIDES[op] ?? TOKEN_TTL_MS;
  }

  /**
   * P0-#5：清空全部 capability token。锁屏 / 登出 / 切换用户时调用，
   * 确保高危令牌绝不跨会话存活（尤其 graph.edit / historian.import 的 8h reusable 长 TTL）。
   */
  clearAll(): void {
    this.store.clear();
  }

  /**
   * 消费 capability token（消费后立即删除，防止重放攻击）
   * 验证失败时抛出 CapabilityError 或 CapabilityExpiredError
   */
  consume(token: string, op: string): void {
    this.verify(token, op, { reusable: false });
  }

  /**
   * 验证 capability token，可选是否在通过后立即删除（一次性消费）。
   *
   * 背景（W-2 / 图谱编辑会话复用修复）：前端对 graph.edit 这类"连续高频写操作"
   * 场景（如批量绑定测点）会在 TTL 窗口内缓存并复用同一个 token（见
   * page-process-graph.js `_pgRequestEditToken`，缓存 25 秒，留 5 秒余量对齐后端
   * 30 秒 TTL），避免逐次弹窗输入密码的体验灾难。若仍按一次性消费处理，第二次
   * 复用时 store 中条目已被删除，会抛出 "需要有效的 capability token" 的误报。
   * 因此对显式声明 reusable=true 的操作（目前仅 graph.edit），验证通过后保留
   * 条目直到自然过期，在 TTL 窗口内允许多次复用；其余高危操作（task:delete 等）
   * 维持严格一次性消费语义不变。
   *
   * 验证失败时抛出 CapabilityError 或 CapabilityExpiredError。
   */
  verify(token: string, op: string, opts?: { reusable?: boolean }): void {
    // ⚠ V6.7 K1 的档位放宽**不在这里实现**。
    //
    // 初版曾在此处直接 `if (!isStepUpRequired(op)) return;`，确实达到了"不弹密码框"的
    // 效果，但代价是把整套令牌语义——一次性消费、防重放、actor 绑定——在宽松档位下
    // **全部旁路**了，远超"少输一次密码"这一个诉求；`p0a-rule-governance` 等 P0 测试里
    // 几十处「错令牌拒绝／重放拒绝／跨用户拒绝」的断言也会随之集体失效。
    //
    // 现行做法是**免密签发**而不是免校验：档位放宽只作用于 `auth:requestCapability`
    // ——该 op 无需再输一次密码即可拿到一枚**真令牌**，而本方法的校验逻辑一字未动。
    // 于是安全语义完整保留，既有测试也不受影响。
    const entry = this.store.get(op);
    if (!entry || entry.token !== token) {
      throw new CapabilityError(op);
    }
    if (Date.now() > entry.expiresAt) {
      this.store.delete(op);
      throw new CapabilityExpiredError(op);
    }
    const actorUserId = this.actorUserIdResolver();
    if (entry.userId == null || actorUserId == null || entry.userId !== actorUserId) {
      throw new CapabilityActorMismatchError(op);
    }
    if (!profileProofValid(entry)) {
      this.store.delete(op);
      throw new CapabilityExpiredError(op);
    }
    if (!opts?.reusable || op === 'settings.securityProfile.switch' || op === 'lab.verifier.manage') {
      this.store.delete(op); // 一次性操作：验证通过后立即删除，防重放
    }
  }

  /**
   * 检查 token 是否有效（不消费，供前端状态查询使用）
   */
  isValid(token: string, op: string): boolean {
    const entry = this.store.get(op);
    const actorUserId = this.actorUserIdResolver();
    return !!(entry && entry.token === token && Date.now() <= entry.expiresAt &&
      entry.userId != null && actorUserId != null && entry.userId === actorUserId && profileProofValid(entry));
  }

  /**
   * 清理所有过期 token（可定期调用，防内存泄漏）
   */
  purgeExpired(): void {
    const now = Date.now();
    for (const [op, entry] of this.store) {
      if (now > entry.expiresAt) this.store.delete(op);
    }
  }
}

export const capabilityManager = new CapabilityManager();

// 每 60 秒清理一次过期 token（防内存泄漏）
// N-02：unref 防止本模块被测试/工具脚本 import 后，定时器阻止进程自然退出
const capabilityPurgeTimer = setInterval(() => capabilityManager.purgeExpired(), 60 * 1000);
if (typeof capabilityPurgeTimer.unref === 'function') capabilityPurgeTimer.unref();
