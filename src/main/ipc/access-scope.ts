/**
 * access-scope.ts  V6.3 S4
 *
 * `user_access_scopes` 的唯一具名写入面。修复前该表在迁移建立后无任何写入路径，
 * `entity-access-guard.ts` 的 `userHasProductionScope()` fail-closed，导致每个非
 * admin 用户在生产批次上恒被拒绝且产品内无授权入口（docs/V6.3/list.md S4）。
 *
 * 策略矩阵：
 *  - 授予（grant）/回收（revoke）/查询（list*）均要求 `ctx.requireAdmin()`；不复用
 *    `setting:*` 或任何单键写路径，不接受渲染进程自报 actor。
 *  - 授予对象（用户）、厂区、装置、工艺范围一律来自服务端字典
 *    （`accessScope:listDictionary`）：工艺取 `graph_repository.listProcesses()`
 *    的正式工艺定义；厂区/装置取 `production_batches`/`source_profiles` 中已出现的
 *    真实历史编码去重后的下拉集合。三者均不接受自由文本，命中字典之外的值一律
 *    SCHEMA_VALIDATION_FAILED，从服务端强制"选择优于输入"，不仅是 UI 约束。
 *  - 非 admin 用户没有任何授权面自服务：所有写入口一律 `requireAdmin()`。
 *  - admin 本身不需要 scope 行即可访问全部生产批次（entity-access-guard.ts 既有
 *    "admin 全域直通"短路，S4 决定保留，见该文件 `assertProductionBatchScopeAccess`
 *    的记账说明）。
 */
import { ipcMain } from 'electron';
import { z } from 'zod';
import { randomUUID } from 'crypto';
import { getSessionEndSignal, type IpcContext } from '../ipc-context';
import { ipcErr, ipcOk, IPC_ERROR_CODES } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { getDatabase } from '../database';
import { userRepository } from '../../repositories/user-repository';
import { graphRepository } from '../../repositories/graph-repository';
import {
  accessScopeRepository,
  AccessScopeAlreadyExistsError,
} from '../../repositories/access-scope-repository';
import { writeAuthAudit, AuthAuditUnavailableError } from './auth';
import {
  governanceService, GOVERNANCE_DUTIES, GOVERNANCE_ACTIONS, GOVERNED_RESOURCE_TYPES,
} from '../../services/governance-service';

const OptionalCode = z.string().trim().min(1).max(128).nullable().optional();

const GrantScope = z.object({
  userId: z.number().int().positive(),
  plantCode: OptionalCode,
  unitCode: OptionalCode,
  processCode: OptionalCode,
});

/** zod 的 optional() 输出 `undefined`；数据库列与仓储契约一律要求显式 `null`。 */
function normalizeCode(value: string | null | undefined): string | null {
  return value ? value : null;
}

const ScopeId = z.number().int().positive();

function auditUnavailable(error: unknown) {
  if (error instanceof AuthAuditUnavailableError
    || (error && typeof error === 'object' && (error as { errorCode?: string }).errorCode === 'AUDIT_UNAVAILABLE')) {
    return ipcErr(IPC_ERROR_CODES.AUDIT_UNAVAILABLE, '审计记录提交失败，操作已阻断');
  }
  return null;
}

/** 服务端字典：厂区/装置取业务表中已出现的真实历史编码，不接受渲染进程自由文本。 */
function scopeDictionary() {
  const db = getDatabase();
  const distinctCodes = (sql: string): string[] => (db.prepare(sql).all() as Array<{ code: string | null }>)
    .map(row => row.code)
    .filter((code): code is string => typeof code === 'string' && code.trim().length > 0);
  const plants = new Set<string>([
    ...distinctCodes("SELECT DISTINCT plant_code AS code FROM production_batches WHERE plant_code IS NOT NULL"),
    ...distinctCodes("SELECT DISTINCT plant_code AS code FROM source_profiles WHERE plant_code IS NOT NULL"),
  ]);
  const units = new Set<string>([
    ...distinctCodes("SELECT DISTINCT unit_code AS code FROM production_batches WHERE unit_code IS NOT NULL"),
    ...distinctCodes("SELECT DISTINCT unit_code AS code FROM source_profiles WHERE unit_code IS NOT NULL"),
  ]);
  const processes = graphRepository.listProcesses().map(p => ({ code: p.process_code, name: p.process_name }));
  return {
    plants: [...plants].sort(),
    units: [...units].sort(),
    processes,
  };
}

export function registerAccessScopeHandlers(ctx: IpcContext): void {

  /** 授权对象/厂区/装置/工艺下拉字典（管理员专用，不对外暴露原始 SQL 结果之外的字段）。 */
  // 入参标记为可选：既满足 ipc-new-handler-gate 规则②（必须经 parseIpcInput 校验），
  // 又让 ipc-contract-check 的 handlerRequired 归零，与 preload 的零参调用 arity 一致。
  ipcMain.handle('accessScope:listDictionary', (_event, input?: unknown) => {
    const parsed = parseIpcInput(z.undefined(), input);
    if (!parsed.ok) return parsed.result;
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    try {
      const users = userRepository.listAll()
        .filter(u => u.is_active === 1)
        .map(u => ({ id: u.id, username: u.username, display_name: u.display_name, role: u.role }));
      return ipcOk({ ...scopeDictionary(), users });
    } catch (e) {
      return ipcErr('ACCESS_SCOPE_DICTIONARY_FAILED', (e as Error).message);
    }
  });

  /*
   * 全域授权总览（`accessScope:listAll`）在 V6.3 S4 集成阶段被移除：
   * 它没有任何 renderer / 测试 / 文档消费者，属于 R2 明令禁止的
   * UNCLASSIFIED_PRELOAD_EXPOSURE。授权查询由 `accessScope:listForUser`
   * 承担，授予/回收的可审计性由审计日志承担。若后续确需全域总览，
   * 必须连同页面旅程一起提交，不得先挂一个不可达的 API。
   */

  /** 指定用户的授权记录（管理员专用，用于用户管理页的授权抽屉）。 */
  ipcMain.handle('accessScope:listForUser', (_event, userId: unknown) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    const parsed = parseIpcInput(ScopeId, userId);
    if (!parsed.ok) return parsed.result;
    try {
      if (!userRepository.findById(parsed.data)) return ipcErr('NOT_FOUND', '目标用户不存在');
      return ipcOk(accessScopeRepository.listForUser(parsed.data));
    } catch (e) {
      return ipcErr('ACCESS_SCOPE_LIST_FAILED', (e as Error).message);
    }
  });

  /** 授予作用域：具名 admin IPC，字典校验 + 授予与审计同事务。 */
  ipcMain.handle('accessScope:grant', (_event, input: unknown) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    const parsed = parseIpcInput(GrantScope, input);
    if (!parsed.ok) return parsed.result;
    const userId = parsed.data.userId;
    const plantCode = normalizeCode(parsed.data.plantCode);
    const unitCode = normalizeCode(parsed.data.unitCode);
    const processCode = normalizeCode(parsed.data.processCode);
    if (!plantCode && !unitCode && !processCode) {
      return ipcErr('INVALID_PARAM', '至少需要选择厂区、装置或工艺中的一项范围');
    }
    const target = userRepository.findById(userId);
    if (!target) return ipcErr('NOT_FOUND', '目标用户不存在');
    if (target.account_kind === 'system') return ipcErr('FORBIDDEN', '系统账号（数据引擎）不接受作用域授权');
    if (target.is_active !== 1) return ipcErr('INVALID_PARAM', '不能为已停用账户授予作用域');
    const dictionary = scopeDictionary();
    if (plantCode && !dictionary.plants.includes(plantCode)) {
      return ipcErr('INVALID_PARAM', '厂区编码不在可选字典范围内');
    }
    if (unitCode && !dictionary.units.includes(unitCode)) {
      return ipcErr('INVALID_PARAM', '装置编码不在可选字典范围内');
    }
    if (processCode && !dictionary.processes.some(p => p.code === processCode)) {
      return ipcErr('INVALID_PARAM', '工艺编码不在可选字典范围内');
    }
    let actorId: number;
    let actorName: string;
    try {
      const actor = ctx.currentUser();
      actorId = actor.id;
      actorName = actor.display_name || actor.username;
    } catch (e) {
      return ipcErr('UNAUTHORIZED', (e as Error).message);
    }
    try {
      const created = getDatabase().transaction(() => {
        const row = accessScopeRepository.grant({
          user_id: userId,
          plant_code: plantCode,
          unit_code: unitCode,
          process_code: processCode,
          granted_by_user_id: actorId,
        });
        writeAuthAudit({
          action_code: 'ACCESS_SCOPE_GRANTED',
          action_target_type: 'user',
          action_target_id: userId,
          operator_name: actorName,
          detail_json: JSON.stringify({
            scope_id: row.scope_id,
            plant_code: row.plant_code,
            unit_code: row.unit_code,
            process_code: row.process_code,
          }),
        });
        return row;
      })();
      return ipcOk(created);
    } catch (error) {
      if (error instanceof AccessScopeAlreadyExistsError) {
        return ipcErr(error.errorCode, error.message);
      }
      const blocked = auditUnavailable(error);
      if (blocked) return blocked;
      return ipcErr('ACCESS_SCOPE_GRANT_FAILED', (error as Error).message);
    }
  });

  /** 回收作用域：立即生效——`userHasProductionScope()` 每次都直接查库，不存在缓存。 */
  ipcMain.handle('accessScope:revoke', (_event, scopeId: unknown) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    const parsed = parseIpcInput(ScopeId, scopeId);
    if (!parsed.ok) return parsed.result;
    const existing = accessScopeRepository.findById(parsed.data);
    if (!existing) return ipcErr('NOT_FOUND', '授权记录不存在');
    let actorName: string;
    try {
      const actor = ctx.currentUser();
      actorName = actor.display_name || actor.username;
    } catch (e) {
      return ipcErr('UNAUTHORIZED', (e as Error).message);
    }
    try {
      getDatabase().transaction(() => {
        const removed = accessScopeRepository.revoke(parsed.data);
        if (!removed) throw Object.assign(new Error('授权记录不存在'), { errorCode: 'NOT_FOUND', messageCode: 'NOT_FOUND' });
        writeAuthAudit({
          action_code: 'ACCESS_SCOPE_REVOKED',
          action_target_type: 'user',
          action_target_id: existing.user_id,
          operator_name: actorName,
          detail_json: JSON.stringify({
            scope_id: existing.scope_id,
            plant_code: existing.plant_code,
            unit_code: existing.unit_code,
            process_code: existing.process_code,
          }),
        });
      })();
      return ipcOk({ scope_id: parsed.data });
    } catch (error) {
      if (error && typeof error === 'object' && (error as { errorCode?: string }).errorCode === 'NOT_FOUND') {
        return ipcErr('NOT_FOUND', '授权记录不存在');
      }
      const blocked = auditUnavailable(error);
      if (blocked) return blocked;
      return ipcErr('ACCESS_SCOPE_REVOKE_FAILED', (error as Error).message);
    }
  });

  /*
   * V6.4 D1：业务职责授权（governance_acl_grants）。
   *
   * 这一层此前是**死层**：`governanceService.grantAccess()` 在全仓库零调用者，而
   * `assertResourceAccess()` 有十余处调用者且一律 fail-closed——也就是说凡是走业务职责
   * 校验的能力（权威证据快照、决策候选流水线、配置变更集、模型验证……）对**所有用户**
   * 永久不可达，包括管理员，因为该校验没有 admin 旁路。权威证据快照下拉恒空的最后一环
   * 就卡在这里：数据链打通、根锚登记好之后，仍然没有任何路径能把职责授出去。
   *
   * 这里只补授予/回收/查询三个具名 admin 入口，不改授权语义、不加 admin 旁路——
   * 职责分离（自授复核/批准/验证/激活仍被拒）由 governanceService 原样把守。
   */
  const GovernanceGrant = z.object({
    userId: z.number().int().positive(),
    duty: z.enum(GOVERNANCE_DUTIES),
    action: z.enum(GOVERNANCE_ACTIONS),
    resourceType: z.enum(GOVERNED_RESOURCE_TYPES),
    resourceId: z.string().trim().min(1).max(256),
  }).strict();

  ipcMain.handle('governance:grantDuty', (_event, input: unknown) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    const parsed = parseIpcInput(GovernanceGrant, input);
    if (!parsed.ok) return parsed.result;
    let actor: { id: number; display_name?: string; username: string; role: string };
    try { actor = ctx.currentUser(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    try {
      // 作用域由主进程按真实业务关系反查，不接受渲染层自报——自报作用域等于自选管辖范围。
      const scope = governanceService.resolveResourceScope(parsed.data.resourceType, parsed.data.resourceId);
      const grantId = governanceService.grantAccess(
        { userId: actor.id, name: actor.display_name || actor.username, role: 'admin' },
        parsed.data.userId,
        parsed.data.duty,
        {
          action: parsed.data.action,
          resource_type: parsed.data.resourceType,
          resource_id: parsed.data.resourceId,
          scope,
        },
      );
      return ipcOk({ grant_id: grantId });
    } catch (error) {
      return ipcErr((error as { errorCode?: string }).errorCode || 'GOVERNANCE_GRANT_FAILED', (error as Error).message);
    }
  });

  // 原单参调用仍返回最近 200 条（含历史）。职责抽屉只翻阅未回收项，游标留在当前会话、
  // 当前库、同一受权人和同一批授权之内；换人、改权或更换抽屉后须从首页重新核对。
  let nextDutyPage: {
    token: string; session: ReturnType<IpcContext['currentUser']>; ended: AbortSignal;
    db: ReturnType<typeof getDatabase>; userId: number; revision: string;
    time: string; id: string; shown: number;
  } | undefined;
  const dutyCursor = z.string().uuid().nullable().optional();
  ipcMain.handle('governance:listDuties', (_event, userId: unknown, cursor?: unknown) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    const parsed = parseIpcInput(ScopeId, userId);
    if (!parsed.ok) return parsed.result;
    const page = parseIpcInput(dutyCursor, cursor);
    if (!page.ok) return page.result;
    try {
      const db = getDatabase();
      const session = ctx.currentUser();
      const target = parsed.data;
      const stale = () => ipcErr('STATE_CONFLICT', '职责列表已变化，请重新打开');
      const previous = page.data ? nextDutyPage : undefined;
      if (page.data !== undefined) nextDutyPage = undefined;
      return db.transaction(() => {
        const actor = userRepository.findById(session.id);
        if (!actor || actor.is_active !== 1 || actor.role !== 'admin' || actor.account_kind !== 'human' ||
            actor.username !== session.username) {
          nextDutyPage = undefined;
          return ipcErr('UNAUTHORIZED', '请重新验证管理员身份');
        }
        const columns = 'id,business_duty,action,resource_type,resource_id,site_code,plant_code,process_code,batch_id,granted_at,revoked_at';
        if (page.data === undefined) {
          return ipcOk(db.prepare(`SELECT ${columns} FROM governance_acl_grants
            WHERE user_id = ? ORDER BY granted_at DESC, id DESC LIMIT 200`).all(target));
        }
        if (page.data && (!previous || previous.token !== page.data || previous.ended.aborted ||
            previous.session !== session || previous.db !== db || previous.userId !== target)) return stale();
        // 现有合同的授权行不可变，只能新增或终态回收；同事务内核对总数及回收数。
        const size = db.prepare(`SELECT COUNT(*) AS total, COUNT(revoked_at) AS retired
          FROM governance_acl_grants WHERE user_id=?`).get(target) as { total: number; retired: number };
        const revision = size.total + ':' + size.retired;
        if (previous && previous.revision !== revision) return stale();
        const rows = db.prepare(`SELECT ${columns},
            (granted_by_user_id=user_id AND action IN ('REVIEW','APPROVE','VALIDATE','ACTIVATE')) AS self_review
          FROM governance_acl_grants WHERE user_id=? AND revoked_at IS NULL
          ${previous ? 'AND (granted_at,id) < (?,?)' : ''}
          ORDER BY granted_at DESC, id DESC LIMIT 200`)
          .all(target, ...(previous ? [previous.time, previous.id] : [])) as Array<{ granted_at: string; id: string }>;
        const shown = (previous?.shown || 0) + rows.length;
        if (shown < size.total - size.retired) {
          const tail = rows[rows.length - 1];
          if (!tail) return stale();
          nextDutyPage = { token: randomUUID(), session, ended: getSessionEndSignal(), db, userId: target,
            revision, time: tail.granted_at, id: tail.id, shown };
        }
        return ipcOk({ rows, nextCursor: nextDutyPage?.token ?? null });
      })();
    } catch {
      nextDutyPage = undefined;
      return ipcErr('GOVERNANCE_LIST_FAILED', '业务职责读取失败，请重新打开');
    }
  });

  ipcMain.handle('governance:revokeDuty', (_event, input: unknown) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    const parsed = parseIpcInput(z.object({
      grantId: z.string().trim().min(1).max(128),
      reason: z.string().trim().min(1).max(512),
    }).strict(), input);
    if (!parsed.ok) return parsed.result;
    let actor: { id: number; display_name?: string; username: string };
    try { actor = ctx.currentUser(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    try {
      governanceService.revokeAccess(
        { userId: actor.id, name: actor.display_name || actor.username, role: 'admin' },
        parsed.data.grantId, parsed.data.reason,
      );
      return ipcOk({ grant_id: parsed.data.grantId });
    } catch (error) {
      return ipcErr((error as { errorCode?: string }).errorCode || 'GOVERNANCE_REVOKE_FAILED', (error as Error).message);
    }
  });
}
