import { randomUUID } from 'crypto';
import { getDatabase } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';
import { securityProfileForAuthorization } from '../main/ipc-capabilities';
import { isDataEngineContextActive } from '../main/data-engine-identity';

export const GOVERNANCE_DUTIES = [
  'PROCESS_ENGINEER', 'ANALYST', 'MODEL_TRAINER', 'MODEL_VALIDATOR',
  'MODEL_ACTIVATOR', 'SAFETY_REVIEWER', 'DECISION_APPROVER', 'AUDITOR',
] as const;
export type GovernanceDuty = typeof GOVERNANCE_DUTIES[number];

export const GOVERNANCE_ACTIONS = [
  'READ', 'CREATE', 'EDIT', 'SUBMIT', 'REVIEW', 'APPROVE',
  'VALIDATE', 'ACTIVATE', 'EXECUTE', 'EXPORT', 'DELETE',
] as const;
export type GovernanceAction = typeof GOVERNANCE_ACTIONS[number];

// Z1 ㊿：拒绝原因须指名缺哪项职责、去哪里补（与「系统设置 → 用户管理 → 业务职责」下拉同名）。
// 此前一律报「缺少匹配 action、resource 与生产作用域的业务授权」——管理员在模型门点「注册为候选模型」只看到这句，
// 不知道要授「模型训练员」、也不知道在哪授。
const DUTY_LABELS: Record<string, string> = {
  PROCESS_ENGINEER: '工艺工程师', ANALYST: '分析员', MODEL_TRAINER: '模型训练员', MODEL_VALIDATOR: '模型验证员',
  MODEL_ACTIVATOR: '模型激活员', SAFETY_REVIEWER: '安全复核员', DECISION_APPROVER: '决策批准人', AUDITOR: '审计员',
};
const ACTION_LABELS: Record<string, string> = {
  READ: '查看', CREATE: '创建', EDIT: '编辑', SUBMIT: '提交', REVIEW: '复核', APPROVE: '批准',
  VALIDATE: '验证', ACTIVATE: '激活', EXECUTE: '执行', EXPORT: '导出', DELETE: '删除',
};

export const GOVERNED_RESOURCE_TYPES = [
  'PRODUCTION_BATCH', 'GRAPH_REVISION', 'FIELD_SEMANTIC',
  'MECHANISM_ASSERTION', 'CAUSAL_ASSERTION', 'MODEL_VALIDATION',
  'RECONCILIATION_MODEL', 'DECISION_CANDIDATE', 'DECISION', 'EXPORT',
  // R14（2026-09-29）：CONFIGURATION_CHANGE_SET 随变更集审核流程下线移出受管资源（库 CHECK 仍含旧值，不再授出）
] as const;
export type GovernedResourceType = typeof GOVERNED_RESOURCE_TYPES[number];
/**
 * V6.8 S3-2（R22 / R28）：数据引擎系统账号在模型链上唯一被放行的动作（注册、验证记录、资格评估、批准、激活 / 退回）。
 * 其余资源与动作一律拒绝；放行本身还要求调用链由 `runAsDataEngine` 进入（见 data-engine-identity）。
 */
const SYSTEM_ENGINE_ALLOWED_ACTIONS: ReadonlySet<string> = new Set(['READ', 'CREATE', 'VALIDATE', 'REVIEW', 'APPROVE', 'ACTIVATE']);
/** 系统账号放行时返回的 grant_id 固定标记（随调用方审计落账，可追溯为「系统自动（数据引擎）」）。 */
export const SYSTEM_DATA_ENGINE_GRANT_ID = 'system:data-engine';
/** 单机档管理员的隐式业务职责标记（不对应 governance_acl_grants 行）。 */
export const SINGLE_USER_IMPLICIT_GRANT_ID = 'single_user:implicit-admin';
const REVIEW_ACTIONS: ReadonlySet<string> = new Set(['REVIEW', 'APPROVE', 'VALIDATE', 'ACTIVATE']);
/** R13/R14：单机产品不设第二审批人，这些资源允许本人授予自己复核类职责（审计与界面如实标「本人复核」）。 */
const SELF_REVIEW_RESOURCE_TYPES: ReadonlySet<string> = new Set(['MODEL_VALIDATION', 'RECONCILIATION_MODEL']);

export interface GovernanceScope {
  site_code?: string | null;
  plant_code?: string | null;
  process_code?: string | null;
  batch_id?: string | null;
}

export interface GovernanceActor {
  userId: number;
  name: string;
  role: 'admin' | 'operator';
}

export interface GovernanceAccessRequest {
  action: GovernanceAction;
  resource_type: GovernedResourceType;
  resource_id: string;
  scope: GovernanceScope;
}

export class GovernanceError extends Error {
  readonly errorCode: string;
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'GovernanceError';
    this.errorCode = code;
    this.code = code;
  }
}

const POLICY: Readonly<Record<GovernedResourceType, Partial<Record<GovernanceAction, readonly GovernanceDuty[]>>>> = {
  PRODUCTION_BATCH: {
    READ: ['PROCESS_ENGINEER', 'ANALYST', 'AUDITOR'], EDIT: ['PROCESS_ENGINEER'],
    EXECUTE: ['PROCESS_ENGINEER'], EXPORT: ['AUDITOR', 'DECISION_APPROVER'], DELETE: ['DECISION_APPROVER'],
  },
  GRAPH_REVISION: {
    READ: ['PROCESS_ENGINEER', 'ANALYST', 'AUDITOR'], CREATE: ['PROCESS_ENGINEER'],
    EDIT: ['PROCESS_ENGINEER'], SUBMIT: ['PROCESS_ENGINEER'], REVIEW: ['SAFETY_REVIEWER'],
    APPROVE: ['SAFETY_REVIEWER'],
  },
  FIELD_SEMANTIC: {
    READ: ['PROCESS_ENGINEER', 'ANALYST', 'AUDITOR'], EDIT: ['PROCESS_ENGINEER'],
    SUBMIT: ['PROCESS_ENGINEER'], REVIEW: ['SAFETY_REVIEWER'], APPROVE: ['SAFETY_REVIEWER'],
  },
  MECHANISM_ASSERTION: {
    READ: ['PROCESS_ENGINEER', 'ANALYST', 'AUDITOR'], CREATE: ['PROCESS_ENGINEER'],
    EDIT: ['PROCESS_ENGINEER'], REVIEW: ['SAFETY_REVIEWER'], APPROVE: ['SAFETY_REVIEWER'],
  },
  CAUSAL_ASSERTION: {
    READ: ['PROCESS_ENGINEER', 'ANALYST', 'AUDITOR'], CREATE: ['ANALYST', 'PROCESS_ENGINEER'],
    EDIT: ['ANALYST', 'PROCESS_ENGINEER'], REVIEW: ['SAFETY_REVIEWER'], APPROVE: ['SAFETY_REVIEWER'],
  },
  MODEL_VALIDATION: {
    READ: ['MODEL_TRAINER', 'MODEL_VALIDATOR', 'MODEL_ACTIVATOR', 'AUDITOR'],
    CREATE: ['MODEL_TRAINER'], VALIDATE: ['MODEL_VALIDATOR'], REVIEW: ['MODEL_VALIDATOR'],
    APPROVE: ['MODEL_VALIDATOR'], ACTIVATE: ['MODEL_ACTIVATOR'],
  },
  RECONCILIATION_MODEL: {
    READ: ['PROCESS_ENGINEER', 'ANALYST', 'SAFETY_REVIEWER', 'AUDITOR'],
    CREATE: ['PROCESS_ENGINEER'], EDIT: ['PROCESS_ENGINEER'], SUBMIT: ['PROCESS_ENGINEER'],
    REVIEW: ['SAFETY_REVIEWER'], APPROVE: ['SAFETY_REVIEWER'], EXECUTE: ['PROCESS_ENGINEER'],
  },
  DECISION_CANDIDATE: {
    READ: ['ANALYST', 'PROCESS_ENGINEER', 'DECISION_APPROVER', 'AUDITOR'],
    CREATE: ['ANALYST', 'PROCESS_ENGINEER'], EDIT: ['ANALYST', 'PROCESS_ENGINEER'],
    REVIEW: ['DECISION_APPROVER'], APPROVE: ['DECISION_APPROVER'],
  },
  DECISION: {
    READ: ['PROCESS_ENGINEER', 'ANALYST', 'DECISION_APPROVER', 'AUDITOR'],
    REVIEW: ['DECISION_APPROVER'], APPROVE: ['DECISION_APPROVER'],
    EXECUTE: ['DECISION_APPROVER'], EXPORT: ['AUDITOR', 'DECISION_APPROVER'],
  },
  EXPORT: { READ: ['AUDITOR'], EXPORT: ['AUDITOR', 'DECISION_APPROVER'] },
};

/**
 * 全局闸的"必须走配置变更集"黑名单。**当前为空 —— 这是裁定结果，不是遗漏。**
 *
 * V6.4 R3（负责人 2026-08-13 裁定）：高风险配置**不强制走配置变更集**。
 *
 * 此前这里登记了 18 个通道（字段分级 6 + 工业限值 3 + 规则 8 + 账套 1），由
 * `ipc-auth-gate.ts` 无条件返回 `GOV_CHANGESET_REQUIRED`。实际后果是**这些配置在产品里
 * 整体不可写**：18 个通道每一个都还有活的 UI 入口，用户过完二次验证弹窗后必定失败，
 * 而变更集页面只覆盖 4 个域、且没有 `CONSTRAINT_RULE` 的编辑表单——约束规则于是只剩
 * 行业包导入一条写入路径。
 *
 * **解封不等于没有管控**：这些 handler 各自的 `requireAdmin` + zod 校验 +
 * 一次性 Capability Token + 事务内 before/after 快照 + 审计日志一律保留，
 * 并由 `configurationChangeSetService.registerAutoApplied()` 补记一条 APPLIED 变更集
 * 快照（`status='APPLIED'`、`reviewed_by` 为空、`review_note` 明写未经复核）——
 * 改了什么、谁改的、改前改后是什么，全都留痕，只是不再前置阻断。
 *
 * **机制刻意保留而不是删除**：将来若要把某个通道重新纳管，往这个集合里加回通道名即可，
 * `ipc-auth-gate.ts` 的判断分支原样还在。删掉机制会让下次想拦时无处可挂。
 * 反例门 `test/v64-r3-highrisk-direct.js` 会在此集合被重新填入时转红。
 */
export const HIGH_RISK_DIRECT_MUTATION_CHANNELS: ReadonlySet<string> = new Set([]);

const normalized = (value: string | null | undefined): string | null => {
  const text = typeof value === 'string' ? value.trim() : '';
  return text || null;
};

function scopeContains(grant: GovernanceScope, requested: GovernanceScope): boolean {
  for (const key of ['site_code', 'plant_code', 'process_code', 'batch_id'] as const) {
    const g = normalized(grant[key]);
    const r = normalized(requested[key]);
    if (g !== null && g !== r) return false;
  }
  return true;
}

export class GovernanceService {
  grantAccess(
    grantor: GovernanceActor,
    granteeUserId: number,
    duty: GovernanceDuty,
    request: GovernanceAccessRequest,
  ): string {
    if (grantor.role !== 'admin') throw new GovernanceError('GOV_GRANT_ADMIN_REQUIRED', '仅管理员可授予业务职责');
    if (!Number.isSafeInteger(granteeUserId) || granteeUserId <= 0) throw new GovernanceError('GOV_INVALID_USER', '被授权用户无效');
    if (!GOVERNANCE_DUTIES.includes(duty) || !GOVERNANCE_ACTIONS.includes(request.action)
      || !GOVERNED_RESOURCE_TYPES.includes(request.resource_type)) {
      throw new GovernanceError('GOV_INVALID_GRANT', '授权职责、动作或资源类型无效');
    }
    const resourceId = normalized(request.resource_id);
    if (!resourceId) throw new GovernanceError('GOV_RESOURCE_REQUIRED', '资源标识不能为空');
    if (!POLICY[request.resource_type]?.[request.action]?.includes(duty)) {
      throw new GovernanceError('GOV_DUTY_ACTION_MISMATCH', '业务职责不能执行该资源动作');
    }
    // R13（2026-09-28 负责人裁定，R12 推广到模型治理）：单机产品不设第二审批人——模型验证类资源允许给自己授权
    // （单人装机时唯一的管理员必须能让自己成为验证 / 激活人），本人复核照样在审计与界面如实标注。
    // R14（2026-09-29）：正式衡算模型同理——发起人本人可批准，界面标「本人复核」。
    // 其余资源类型（生产批次、导出等）不在裁定范围，仍禁止自授复核类职责。
    // R53：上述例外只属于明确的单机档。受控档不再给自己授予复核类职责。
    const controlledReview = REVIEW_ACTIONS.has(request.action) && securityProfileForAuthorization() !== 'single_user';
    if (grantor.userId === granteeUserId && REVIEW_ACTIONS.has(request.action) &&
        (controlledReview || !SELF_REVIEW_RESOURCE_TYPES.has(request.resource_type))) {
      throw new GovernanceError('GOV_SELF_GRANT_REVIEW_FORBIDDEN', '不得给自己授予复核、批准、验证或激活职责');
    }
    const db = getDatabase();
    if (controlledReview && !db.prepare(
      "SELECT 1 FROM users WHERE id=? AND role='admin' AND is_active=1 AND account_kind='human'").get(grantor.userId)) {
      throw new GovernanceError('GOV_GRANT_ADMIN_REQUIRED', '当前账号已不具备授予复核职责的权限');
    }
    if(request.resource_type==='FIELD_SEMANTIC'&&resourceId.startsWith('mapping:')){
      const live=db.prepare("SELECT 1 FROM users WHERE id=? AND role='admin' AND is_active=1 AND account_kind<>'system'").get(grantor.userId);
      if(!live)throw new GovernanceError('GOV_GRANT_ADMIN_REQUIRED','当前账号已不具备授予映射审批职责的权限');
      const sourceScope=this.resolveResourceScope('FIELD_SEMANTIC',resourceId);
      if(!sourceScope.process_code||sourceScope.process_code!==request.scope?.process_code)throw new GovernanceError('GOV_ACCESS_DENIED','来源版本与授权工艺不一致');
    }
    const user = db.prepare('SELECT is_active, account_kind FROM users WHERE id=?').get(granteeUserId) as { is_active: number; account_kind: string } | undefined;
    if (!user || user.is_active !== 1) throw new GovernanceError('GOV_INVALID_USER', '被授权用户不存在或已停用');
    // 系统账号的职责只来自数据引擎的执行凭据，不接受人工授权（否则授权行本身就成了绕开凭据的后门）。
    if (user.account_kind === 'system') throw new GovernanceError('GOV_SYSTEM_ACCOUNT_NOT_GRANTABLE', '系统账号（数据引擎）不接受业务职责授权');
    const id = randomUUID();
    const scope = request.scope || {};
    // V6.7 J38：同一条授权重复授予会撞唯一索引 ux_governance_acl_active，
    // 而那句 SQLite 原话（UNIQUE constraint failed: index …）此前被原样甩到界面上
    // （装机实测原话）。重复授予不是故障，是「已经有了」——先查一次，用人话说清楚。
    const duplicate = db.prepare(
      "SELECT id,granted_by_user_id FROM governance_acl_grants"
      + " WHERE user_id=? AND business_duty=? AND action=? AND resource_type=? AND resource_id=?"
      + " AND COALESCE(site_code,'')=COALESCE(?,'') AND COALESCE(plant_code,'')=COALESCE(?,'')"
      + " AND COALESCE(process_code,'')=COALESCE(?,'') AND COALESCE(batch_id,'')=COALESCE(?,'')"
      + " AND revoked_at IS NULL",
    ).get(
      granteeUserId, duty, request.action, request.resource_type, resourceId,
      normalized(scope.site_code), normalized(scope.plant_code),
      normalized(scope.process_code), normalized(scope.batch_id),
    ) as { id: string; granted_by_user_id: number } | undefined;
    if (duplicate) {
      if (controlledReview && duplicate.granted_by_user_id === granteeUserId) {
        throw new GovernanceError('GOV_GRANT_DUPLICATE', '原有本人授权在受控档不生效；请先人工回收原授权，再由其他管理员授予');
      }
      throw new GovernanceError('GOV_GRANT_DUPLICATE',
        '该用户已经有这条业务职责授权（同一资源、同一动作、同一作用域），无需重复授予');
    }
    db.transaction(() => {
      db.prepare(`INSERT INTO governance_acl_grants
        (id,user_id,business_duty,action,resource_type,resource_id,site_code,plant_code,process_code,batch_id,granted_by_user_id,granted_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        id, granteeUserId, duty, request.action, request.resource_type, resourceId,
        normalized(scope.site_code), normalized(scope.plant_code), normalized(scope.process_code), normalized(scope.batch_id),
        grantor.userId, new Date().toISOString(),
      );
      auditRepository.writeAuditLog({
        action_code: 'GOVERNANCE_ACCESS_GRANTED', action_target_type: request.resource_type,
        action_target_uuid: request.resource_id, operator_name: grantor.name,
        detail_json: JSON.stringify({ grant_id: id, user_id: granteeUserId, duty, action: request.action, scope }),
      });
    })();
    return id;
  }

  assertAccess(actor: GovernanceActor, request: GovernanceAccessRequest): { allowed: true; duty: GovernanceDuty; grant_id: string } {
    if (!GOVERNANCE_ACTIONS.includes(request.action) || !GOVERNED_RESOURCE_TYPES.includes(request.resource_type)) {
      throw new GovernanceError('GOV_INVALID_REQUEST', '治理动作或资源类型无效');
    }
    const resourceId = normalized(request.resource_id);
    if (!resourceId) throw new GovernanceError('GOV_RESOURCE_REQUIRED', '资源标识不能为空');
    const allowedDuties = POLICY[request.resource_type]?.[request.action];
    if (!allowedDuties || allowedDuties.length === 0) {
      throw new GovernanceError('GOV_ACTION_NOT_ALLOWED', '该资源不允许此动作');
    }
    const db = getDatabase();
    const user = db.prepare('SELECT is_active, role, account_kind FROM users WHERE id=?').get(actor.userId) as
      { is_active: number; role: string; account_kind: string } | undefined;
    if (!user || user.is_active !== 1) throw new GovernanceError('GOV_ACCESS_DENIED', '用户不存在或已停用');
    // V6.8 S3-2：系统账号（数据引擎）——身份取库里的真实 account_kind，不信调用方传入的 name / role。
    // 没有 runAsDataEngine 进入的执行凭据一律拒绝并留痕；有凭据也只放行模型链的固定动作，且不吃 R16 单机隐式职责。
    if (user.account_kind === 'system') {
      if (!isDataEngineContextActive()) {
        try {
          auditRepository.writeAuditLog({
            action_code: 'GOV_SYSTEM_ACTOR_FORBIDDEN', action_target_type: request.resource_type,
            action_target_uuid: resourceId, operator_name: actor.name,
            detail_json: JSON.stringify({ action: request.action, user_id: actor.userId }),
          });
        } catch { /* 审计不可用时仍须拒绝：拒绝不能因为留痕失败而放行 */ }
        throw new GovernanceError('GOV_SYSTEM_ACTOR_FORBIDDEN', '系统账号只能由数据引擎在其执行上下文内使用，已拒绝');
      }
      if (request.resource_type !== 'MODEL_VALIDATION' || !SYSTEM_ENGINE_ALLOWED_ACTIONS.has(request.action)) {
        throw new GovernanceError('GOV_SYSTEM_ACTOR_OUT_OF_SCOPE', '数据引擎只能执行模型链的注册、验证、评估、批准与激活，不能做其它操作');
      }
      return { allowed: true, duty: allowedDuties[0], grant_id: SYSTEM_DATA_ENGINE_GRANT_ID };
    }
    const singleUser = securityProfileForAuthorization() === 'single_user';
    const rows = db.prepare(`SELECT id,granted_by_user_id,business_duty,site_code,plant_code,process_code,batch_id
      FROM governance_acl_grants
      WHERE user_id=? AND action=? AND resource_type=? AND resource_id IN (?, '*') AND revoked_at IS NULL`)
      .all(actor.userId, request.action, request.resource_type, resourceId) as Array<{
        id: string; granted_by_user_id: number; business_duty: GovernanceDuty; site_code: string | null; plant_code: string | null;
        process_code: string | null; batch_id: string | null;
      }>;
    // 不覆盖/撤销历史行；受控档只匹配由他人授予的复核类职责，仍须满足原有作用域。
    const match = rows.find(row => allowedDuties.includes(row.business_duty)
      && (singleUser || !REVIEW_ACTIONS.has(request.action) || row.granted_by_user_id !== actor.userId)
      && scopeContains(row, request.scope || {}));
    // V6.8 单机单人（负责人 2026-09-29 裁定，R12/R13/R14 的收口）：单机档（single_user）下管理员本人
    // 隐式具备全部业务职责，不再要求逐资源给自己授权——那只是一个人给自己点确认的仪式。
    // 身份取库里的真实角色（不信调用方传入的 role）；显式授权仍优先（保留其作用域与 grant id）；
    // 受控档（controlled）保持逐项授权。grant_id 固定标记，随调用方审计落账，可追溯为「单机隐式职责」。
    // 档位读取失败按受控档处理（RV-2）：读不到就不放行隐式职责。
    if (!match && user.role === 'admin' && singleUser) {
      return { allowed: true, duty: allowedDuties[0], grant_id: SINGLE_USER_IMPLICIT_GRANT_ID };
    }
    if (!match) {
      const duties = allowedDuties.map(duty => DUTY_LABELS[duty] || duty).join(' / ');
      const scopeText = request.scope && request.scope.process_code ? `，工艺 ${request.scope.process_code}` : '';
      throw new GovernanceError('GOV_ACCESS_DENIED',
        `当前账号还没有「${duties}」业务职责（${ACTION_LABELS[request.action] || request.action}${scopeText}）。请到「系统设置 → 用户管理 → 业务职责」为该账号授予后再操作。`);
    }
    return { allowed: true, duty: match.business_duty, grant_id: match.id };
  }

  /**
   * 已落地实体必须由主进程按真实关系反查作用域；renderer/handler 传入的 scope 不作为授权事实。
   * 尚未有业务表的机理、因果、候选和导出实体保持 fail-closed，等各任务落表后补 resolver。
   */
  resolveResourceScope(resourceType: GovernedResourceType, resourceId: string): GovernanceScope {
    const db = getDatabase();
    const id = normalized(resourceId);
    if (!id) throw new GovernanceError('GOV_RESOURCE_REQUIRED', '资源标识不能为空');
    if (resourceType === 'PRODUCTION_BATCH') {
      const row = db.prepare(`SELECT plant_code,process_code,id AS batch_id FROM production_batches WHERE id=?`).get(id) as GovernanceScope | undefined;
      if (!row) throw new GovernanceError('GOV_RESOURCE_NOT_FOUND', '生产批次不存在');
      return row;
    }
    if (resourceType === 'GRAPH_REVISION') {
      const row = db.prepare(`SELECT scope_key AS process_code FROM artifact_versions
        WHERE artifact_uid=? AND kind='GRAPH_REVISION'`).get(id) as GovernanceScope | undefined;
      if (!row) throw new GovernanceError('GOV_RESOURCE_NOT_FOUND', '图谱版本不存在');
      return row;
    }
    if (resourceType === 'FIELD_SEMANTIC') {
      // R59: an opt-in, exact resource in the existing field review UI; unrelated historical field grants do not approve mapping changes.
      if(id.startsWith('mapping:')){
        const parsed=/^mapping:([0-9a-f-]{36})@([1-9][0-9]{0,8}):(.{1,128})$/.exec(id);
        if(!parsed)throw new GovernanceError('GOV_RESOURCE_NOT_FOUND','来源映射授权键格式错误');
        const profile=db.prepare("SELECT process_code FROM source_profiles WHERE profile_id=? AND version=? AND status='approved'").get(parsed[1],Number(parsed[2])) as {process_code:string}|undefined;
        if(!profile)throw new GovernanceError('GOV_RESOURCE_NOT_FOUND','来源档案未审批或不存在');
        if(parsed[3]!=='*'&&!db.prepare('SELECT 1 FROM field_dictionary WHERE field_code=? AND (process_code IS NULL OR process_code=?)').get(parsed[3],profile.process_code))throw new GovernanceError('GOV_RESOURCE_NOT_FOUND','授权字段不属于来源工艺');
        return {process_code:profile.process_code};
      }
      const row = db.prepare(`SELECT process_code FROM field_dictionary
        WHERE semantic_id=? OR field_code=? LIMIT 1`).get(id, id) as GovernanceScope | undefined;
      if (!row) throw new GovernanceError('GOV_RESOURCE_NOT_FOUND', '字段语义不存在');
      return row;
    }
    if (resourceType === 'MODEL_VALIDATION') {
      // V6.7 J38：这个资源类型有**两种标识形态**，因为注册前后指的根本不是同一个东西：
      //   · `training:<训练收据 id>` —— 注册候选（CREATE）时模型还不存在，被授权的对象是那份训练收据，
      //     model-registry-service.registerCandidate 断言的正是这个形态；
      //   · `<注册表行 id>` —— 验证 / 批准 / 激活时模型已经在注册表里。
      // 此前只认后者，于是**注册要的那条权限在产品里根本授不出去**：管理员在设置页照着
      // 提示填 training:9，界面回的是「模型不存在」（装机复验实测原话）。
      // ⚠ 夹具没照出来是因为它用 resource_id:'*' 且自带 scope 直接调 grantAccess——
      // 那是产品的授权入口**产不出**的形状（反事实夹具），门因此一直绿。
      const trainingMatch = /^training:([1-9][0-9]*)$/.exec(id);
      if (trainingMatch) {
        const row = db.prepare('SELECT process_code FROM model_training_runs WHERE id=?')
          .get(Number(trainingMatch[1])) as GovernanceScope | undefined;
        if (!row) throw new GovernanceError('GOV_RESOURCE_NOT_FOUND', '训练收据不存在');
        return row;
      }
      const numericId = Number(id);
      if (!Number.isSafeInteger(numericId) || numericId <= 0) {
        throw new GovernanceError('GOV_RESOURCE_NOT_FOUND',
          '模型验证资源标识只接受两种形态：注册前用 training:<训练收据 id>，注册后用模型注册表行 id');
      }
      const row = db.prepare('SELECT process_code FROM ml_model_registry WHERE id=?').get(numericId) as GovernanceScope | undefined;
      if (!row) throw new GovernanceError('GOV_RESOURCE_NOT_FOUND', '模型不存在');
      return row;
    }
    if (resourceType === 'RECONCILIATION_MODEL') {
      const row = db.prepare('SELECT process_code FROM reconciliation_models WHERE id=?').get(id) as GovernanceScope | undefined;
      if (!row) throw new GovernanceError('GOV_RESOURCE_NOT_FOUND', '正式衡算模型不存在');
      return row;
    }
    if (resourceType === 'DECISION') {
      const numericId = Number(id);
      if (!Number.isSafeInteger(numericId) || numericId <= 0) throw new GovernanceError('GOV_RESOURCE_NOT_FOUND', '决策不存在');
      const row = db.prepare(`SELECT t.process_code,b.plant_code,t.production_batch_id AS batch_id
        FROM recommendations r JOIN analysis_tasks t ON t.id=r.task_id
        LEFT JOIN production_batches b ON b.id=t.production_batch_id WHERE r.id=?`).get(numericId) as GovernanceScope | undefined;
      if (!row) throw new GovernanceError('GOV_RESOURCE_NOT_FOUND', '决策不存在');
      return row;
    }
    if (resourceType === 'DECISION_CANDIDATE') {
      const numericId = Number(id);
      if (!Number.isSafeInteger(numericId) || numericId <= 0) throw new GovernanceError('GOV_RESOURCE_NOT_FOUND', '候选运行清单不存在');
      const row = db.prepare(`SELECT
          COALESCE(b.plant_code,t.plant_code) AS plant_code,
          t.process_code,
          COALESCE(s.batch_id,t.production_batch_id) AS batch_id
        FROM decision_run_manifests m
        JOIN analysis_tasks t ON t.id=m.task_id
        JOIN production_evidence_snapshots s ON s.id=m.evidence_snapshot_id
          AND s.task_id=m.task_id AND s.process_code=t.process_code AND s.snapshot_status='VALID'
        LEFT JOIN production_batches b ON b.id=COALESCE(s.batch_id,t.production_batch_id)
        WHERE m.id=?`).get(numericId) as GovernanceScope | undefined;
      if (!row) throw new GovernanceError('GOV_RESOURCE_NOT_FOUND', '候选运行清单不存在或生产证据作用域无效');
      return row;
    }
    throw new GovernanceError('GOV_RESOURCE_NOT_IMPLEMENTED', '该治理资源尚无权威业务实体，拒绝授权');
  }

  assertResourceAccess(
    actor: GovernanceActor,
    request: Omit<GovernanceAccessRequest, 'scope'>,
  ): { allowed: true; duty: GovernanceDuty; grant_id: string } {
    return this.assertAccess(actor, { ...request, scope: this.resolveResourceScope(request.resource_type, request.resource_id) });
  }

  revokeAccess(grantor: GovernanceActor, grantId: string, reason: string): void {
    if (grantor.role !== 'admin') throw new GovernanceError('GOV_GRANT_ADMIN_REQUIRED', '仅管理员可撤销业务职责');
    const id = normalized(grantId); const note = normalized(reason);
    if (!id || !note) throw new GovernanceError('GOV_REVOKE_REASON_REQUIRED', '授权与撤销原因不能为空');
    const db = getDatabase();
    db.transaction(() => {
      const changed = db.prepare(`UPDATE governance_acl_grants SET revoked_at=?,revoke_reason=?
        WHERE id=? AND revoked_at IS NULL`).run(new Date().toISOString(), note, id);
      if (changed.changes !== 1) throw new GovernanceError('GOV_GRANT_NOT_FOUND', '有效授权不存在');
      auditRepository.writeAuditLog({
        action_code: 'GOVERNANCE_ACCESS_REVOKED', action_target_type: 'governance_acl_grant',
        action_target_uuid: id, operator_name: grantor.name, detail_json: JSON.stringify({ reason: note }),
      });
    })();
  }

  /**
   * R13（2026-09-28 负责人裁定）：R12「单机产品不设第二审批人」推广到模型治理。
   * 模型链上「训练者 ≠ 验证 / 资格评估 / 批准 / 激活 / 定门槛 / 登记验证记录的人」不再拒绝，
   * 改为如实给出这一步是不是本人复核，由调用方写进审计、界面据此标注「本人复核（单机，未经第二人）」。
   * 训练者身份本身仍须真实（身份缺失照旧 fail-closed，见各处 GOV_TRAINER_IDENTITY_REQUIRED），
   * 否则「是不是本人」这句话就是编的。
   */
  reviewIndependence(trainerUserId: number | null | undefined, actorUserId: number): 'SELF_REVIEW' | 'INDEPENDENT' | 'TRAINER_UNKNOWN' {
    if (trainerUserId == null || !Number.isSafeInteger(Number(trainerUserId)) || Number(trainerUserId) <= 0) return 'TRAINER_UNKNOWN';
    return Number(trainerUserId) === actorUserId ? 'SELF_REVIEW' : 'INDEPENDENT';
  }

  assertDifferentActors(firstUserId: number | null | undefined, secondUserId: number, code: string, message: string): void {
    if (firstUserId != null && Number(firstUserId) === secondUserId) throw new GovernanceError(code, message);
  }
}

export const governanceService = new GovernanceService();
