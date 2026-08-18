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
  'backup:create': { auth: 'admin', stepUp: 'single_use', capabilityOp: 'backup:create', entity: 'system', audit: 'BACKUP_CREATE' },
  'backup:createWithStored': { auth: 'admin', stepUp: 'single_use', capabilityOp: 'backup:createWithStored', entity: 'system', audit: 'BACKUP_CREATE' },
  'backup:setPassword': { auth: 'admin', stepUp: 'single_use', capabilityOp: 'backup:setPassword', entity: 'system', audit: 'BACKUP_PASSWORD_SET' },
  'backup:restore': { auth: 'admin', stepUp: 'single_use', capabilityOp: 'backup:restore', entity: 'system', audit: 'BACKUP_RESTORE' },
  'setting:setMultiple': { auth: 'login', stepUp: 'single_use', capabilityOp: 'setting.setMultiple', entity: 'system', audit: 'GLOBAL_SETTINGS_BATCH_UPDATED' },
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
  // V6.0 G3c：配置变更集四关口（submit/approve/reject/apply 各消费独立一次性 token）。
  'configChangeSet:submit': { auth: 'login', stepUp: 'single_use', capabilityOp: 'config.changeset.submit', entity: 'system', audit: 'CONFIG_CHANGESET_SUBMITTED' },
  'configChangeSet:approve': { auth: 'login', stepUp: 'single_use', capabilityOp: 'config.changeset.approve', entity: 'system', audit: 'CONFIG_CHANGESET_APPROVED' },
  'configChangeSet:reject': { auth: 'login', stepUp: 'single_use', capabilityOp: 'config.changeset.reject', entity: 'system', audit: 'CONFIG_CHANGESET_REJECTED' },
  'configChangeSet:apply': { auth: 'login', stepUp: 'single_use', capabilityOp: 'config.changeset.apply', entity: 'system', audit: 'CONFIG_CHANGESET_APPLIED' },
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
  'historian.import',    // P0-B1：历史数据导入网关写操作（导入/删批次/映射/确认稳态窗）
  'pack.import',         // G0：行业包导入（整段写入十余张行业知识表，高危）
  'sandbox.wipe',        // H6：退出沙箱并清空沙箱目录（破坏性，删除整个沙箱数据，需二次确认）
  'datadir.change',      // V6.4 A2：变更数据目录（整棵 userData 子树搬到别的盘 + 重启，admin-only 一次性消费）
  'setting.setSuperDevPassword', // #14：设置/更改超级开发者密码（高危，影响清库权限）
  'setting.clearDatabase',       // #14：一键清库（极高危，批量删除数据，需超级密码 + 二次确认）
  'setting.setMultiple',         // V5.6 F2：全局设置批量修改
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
  'config.changeset.submit',  // V6.0 G3c：提交配置变更集进入复核
  'config.changeset.approve', // V6.0 G3c：批准配置变更集（双人复核门在服务层：批准≠发起）
  'config.changeset.reject',  // V6.0 外部审查 B2：否决也必须由具备复核权限的二次认证用户执行
  'config.changeset.apply',   // V6.0 G3c：生效配置变更集（原子写回真相表 + 打配置版本号）
]);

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
  issue(op: string, userId: number | null = null): string {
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
      userId: boundUserId,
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
    if (!opts?.reusable) {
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
      entry.userId != null && actorUserId != null && entry.userId === actorUserId);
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
