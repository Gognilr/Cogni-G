import { getDatabase } from './database';
import type { CurrentUser } from './ipc-context';
import { auditRepository } from '../repositories/audit-repository';
import { governanceService } from '../services/governance-service';

export type EntityKind =
  | 'task'
  | 'production_batch'
  | 'recommendation'
  | 'decision_snapshot'
  | 'external_call_audit'
  | 'outbound_approval'
  | 'project'
  | 'scaleup_run'
  | 'whatif_snapshot'
  | 'run_manifest'
  | 'golden_batch'
  | 'process_event'
  | 'prediction_observation'
  | 'training_session';
// V6.0 Q4：experiment/measurement/experiment_candidate/training_staging_item/training_job
// 五个下级实体随 experiment_* 表退役（v43）一并摘除——其解析器只依赖已删表，且已无活跃调用点
// （scaleup 的 measurement 校验已在 Q4 前置 A 摘除，实验中心 IPC 于 Q3 退役）。
// 注意 training_session（操作员培训会话，training_sessions 表）与实验训练无关，保留。

export type EntityAction = 'read' | 'write' | 'execute' | 'delete' | 'export';
export type EntityId = number | string;
export type EntityRootKind = 'task' | 'production_batch' | 'project' | 'system';

export interface EntityAccessResult {
  root_kind: EntityRootKind;
  root_id: EntityId;
  owner_user_id: number | null;
  allowed: true;
  reason: 'admin' | 'owner' | 'assignment' | 'scope' | 'global_authenticated' | 'governance';
}

type EntityResolution = Omit<EntityAccessResult, 'allowed' | 'reason'> & {
  access_scope: 'owned' | 'scope' | 'global_authenticated';
  authorized_user_ids?: number[];
  production_scope?: ProductionBatchScope;
};

/** 可被 IPC policy 稳定映射为 IpcResult.errorCode 的实体访问错误。 */
export class EntityAccessError extends Error {
  readonly errorCode: 'ENTITY_NOT_FOUND' | 'ENTITY_ACCESS_DENIED';
  readonly code: 'ENTITY_NOT_FOUND' | 'ENTITY_ACCESS_DENIED';

  constructor(errorCode: 'ENTITY_NOT_FOUND' | 'ENTITY_ACCESS_DENIED', message: string) {
    super(message);
    this.name = 'EntityAccessError';
    this.errorCode = errorCode;
    this.code = errorCode;
  }
}

type ResolvedRow = { root_id: EntityId; owner_user_id: number | null };

export interface ProductionBatchScope {
  plant_code: string | null;
  unit_code: string | null;
  process_code: string;
}

/**
 * S1 实体关系注册表。所有下级实体只信任数据库中的真实外键关系，不接受 renderer
 * 同时传入的 task/project ID 来证明归属。
 *
 * scaleup_projects 当前 schema 没有 owner_user_id，且现有产品策略允许
 * 已登录专家使用（高风险写另由 capability/policy 把关）。因此它明确标记为
 * global_authenticated；不能把 owner_user_id=null 含混地解释为 admin-only。
 */
const ENTITY_RESOLVERS: Record<EntityKind, (id: EntityId) => EntityResolution | null> = {
  task: (id) => resolveTask(id),
  production_batch: (id) => resolveProductionBatch(id),
  recommendation: (id) => resolveTaskRelation(
    'SELECT task_id FROM recommendations WHERE id = ?',
    id,
  ),
  decision_snapshot: (id) => resolveTaskRelation(
    'SELECT task_id FROM decision_snapshots WHERE id = ?',
    id,
  ),
  external_call_audit: (id) => resolveTaskRelation(
    'SELECT task_id FROM external_call_audits WHERE id = ?',
    id,
  ),
  outbound_approval: (id) => resolveTaskRelation(
    'SELECT task_id FROM outbound_security_audits WHERE approval_uuid = ?',
    id,
  ),
  project: (id) => resolveOne(
    'SELECT id AS root_id, NULL AS owner_user_id FROM scaleup_projects WHERE id = ?',
    id,
    'project',
    'global_authenticated',
  ),
  scaleup_run: (id) => resolveOne(
    `SELECT p.id AS root_id, NULL AS owner_user_id
       FROM scaleup_runs r JOIN scaleup_projects p ON p.id = r.project_id
      WHERE r.id = ?`,
    id,
    'project',
    'global_authenticated',
  ),
  whatif_snapshot: (id) => resolveTaskRelation(
    'SELECT task_id FROM whatif_runs WHERE id = ?',
    id,
  ),
  run_manifest: (id) => resolveRunManifest(id),
  golden_batch: (id) => resolveTaskRelation(
    'SELECT task_id FROM golden_batches WHERE id = ?',
    id,
  ),
  process_event: (id) => resolveProcessEvent(id),
  prediction_observation: (id) => resolvePredictionObservation(id),
  training_session: (id) => resolveTrainingSession(id),
};

function resolveTask(id: EntityId): EntityResolution | null {
  const row = getDatabase().prepare(`SELECT id,creator_user_id,responsible_user_id,executor_user_id
    FROM analysis_tasks WHERE id=?`).get(id) as {
      id: number;
      creator_user_id: number | null;
      responsible_user_id: number | null;
      executor_user_id: number | null;
    } | undefined;
  if (!row) return null;
  const authorized = [row.creator_user_id, row.responsible_user_id, row.executor_user_id]
    .filter((value): value is number => Number.isInteger(value) && Number(value) > 0);
  return {
    root_kind: 'task',
    root_id: row.id,
    owner_user_id: row.responsible_user_id ?? row.creator_user_id ?? null,
    authorized_user_ids: [...new Set(authorized)],
    access_scope: 'owned',
  };
}

function resolveTaskRelation(
  sql: string,
  id: EntityId | Array<EntityId | null>,
): EntityResolution | null {
  const row = (Array.isArray(id)
    ? getDatabase().prepare(sql).get(...id)
    : getDatabase().prepare(sql).get(id)) as { task_id: number | null } | undefined;
  return row?.task_id == null ? null : resolveTask(row.task_id);
}

function resolveProductionBatch(id: EntityId): EntityResolution | null {
  const row = getDatabase().prepare(`SELECT id,created_by_user_id,plant_code,unit_code,process_code
    FROM production_batches WHERE id=?`).get(id) as {
      id: string;
      created_by_user_id: number | null;
      plant_code: string | null;
      unit_code: string | null;
      process_code: string;
    } | undefined;
  if (!row) return null;
  return {
    root_kind: 'production_batch',
    root_id: row.id,
    owner_user_id: row.created_by_user_id,
    access_scope: 'scope',
    production_scope: {
      plant_code: row.plant_code,
      unit_code: row.unit_code,
      process_code: row.process_code,
    },
  };
}

function normalizedScopeCode(value: string | null | undefined): string | null {
  const text = typeof value === 'string' ? value.trim() : '';
  return text || null;
}

function userHasProductionScope(userId: number, scope: ProductionBatchScope): boolean {
  const normalized = {
    plant_code: normalizedScopeCode(scope.plant_code),
    unit_code: normalizedScopeCode(scope.unit_code),
    process_code: normalizedScopeCode(scope.process_code),
  };
  if (!normalized.process_code) return false;
  return Boolean(getDatabase().prepare(`SELECT 1
    FROM users u
    JOIN user_access_scopes s ON s.user_id=u.id
    WHERE u.id=? AND u.is_active=1
      AND (s.plant_code IS NULL OR s.plant_code=?)
      AND (s.unit_code IS NULL OR s.unit_code=?)
      AND (s.process_code IS NULL OR s.process_code=?)
    LIMIT 1`).get(
    userId,
    normalized.plant_code,
    normalized.unit_code,
    normalized.process_code,
  ));
}

/**
 * S4 策略矩阵：admin 保留既有全域直通（不因缺少显式 scope 行而被拒绝）；
 * 非 admin 必须命中 `user_access_scopes` 中的真实授权行，否则 fail-closed。
 *
 * S4 记账决定：admin 直通短路本身予以保留（详见 docs/V6.3/list.md S4 与
 * src/main/ipc/access-scope.ts 顶部注释）——收紧它是系统级架构变更，超出
 * S4 的有界任务范围。但在本函数这一具名生产批次范围判定入口，若 admin
 * 并无匹配的显式 scope 行（即真正吃到了直通，而非恰好持有授权），
 * 尽力记一笔审计（失败不阻断，保持"不能因记账反而削弱既有 admin 直通"）。
 * 这一记账刻意只做在 S4 直接拥有的这个函数上，不改动 `assertEntityAccess`
 * 里覆盖全部实体种类的通用 admin 早退分支，避免把行为变更扩散到本任务
 * 文件所有权之外的模块。
 */
export function assertProductionBatchScopeAccess(
  actor: CurrentUser,
  scope: ProductionBatchScope,
  action: EntityAction,
): void {
  if (actor.role === 'admin') {
    if (!userHasProductionScope(actor.id, scope)) {
      auditAdminScopeBypass(actor, scope, action);
    }
    return;
  }
  if (userHasProductionScope(actor.id, scope)) return;
  auditRefusal(actor, 'production_batch', '<new>', action, 'owner_mismatch');
  throw new EntityAccessError('ENTITY_ACCESS_DENIED', '无权访问该厂区、装置或工艺范围');
}

function auditAdminScopeBypass(
  actor: CurrentUser,
  scope: ProductionBatchScope,
  action: EntityAction,
): void {
  try {
    auditRepository.writeAuditLog({
      action_code: 'production_batch_scope_admin_bypass',
      action_target_type: 'production_batch',
      action_target_id: 0,
      operator_name: actor.username,
      detail_json: JSON.stringify({
        actor_user_id: actor.id,
        operation: action,
        scope,
      }),
    });
  } catch {
    // 记账失败不得削弱既有 admin 全域直通；仅尽力留痕。
  }
}

export function assertUserAssignableToProductionBatch(userId: number, batchId: string): void {
  const user = getDatabase().prepare(
    "SELECT id,role,is_active FROM users WHERE id=?",
  ).get(userId) as { id: number; role: string; is_active: number } | undefined;
  if (!user || user.is_active !== 1) {
    throw new EntityAccessError('ENTITY_ACCESS_DENIED', '责任人或执行人不存在或已停用');
  }
  if (user.role === 'admin') return;
  const batch = resolveProductionBatch(batchId);
  if (!batch?.production_scope || !userHasProductionScope(userId, batch.production_scope)) {
    throw new EntityAccessError('ENTITY_ACCESS_DENIED', '责任人或执行人不在生产批次授权范围内');
  }
}

export function listAccessibleProductionBatchIds(
  actor: CurrentUser,
  processCode?: string,
  limit = 500,
): string[] {
  const bounded = Math.max(1, Math.min(limit, 500));
  if (actor.role === 'admin') {
    return (getDatabase().prepare(`SELECT id FROM production_batches
      ${processCode ? 'WHERE process_code=?' : ''}
      ORDER BY start_time DESC,created_at DESC LIMIT ?`).all(
      ...(processCode ? [processCode, bounded] : [bounded]),
    ) as Array<{ id: string }>).map(row => row.id);
  }
  let processFilter = '';
  if (processCode) {
    processFilter = 'AND b.process_code=?';
  }
  return (getDatabase().prepare(`SELECT b.id
    FROM production_batches b
    WHERE ${processFilter ? processFilter.slice(4) : '1=1'}
      AND EXISTS (
        SELECT 1 FROM users u
        JOIN user_access_scopes s ON s.user_id=u.id
        WHERE u.id=? AND u.is_active=1
          AND (s.plant_code IS NULL OR s.plant_code=b.plant_code)
          AND (s.unit_code IS NULL OR s.unit_code=b.unit_code)
          AND (s.process_code IS NULL OR s.process_code=b.process_code)
      )
    ORDER BY b.start_time DESC,b.created_at DESC LIMIT ?`).all(
    ...(processCode ? [processCode, actor.id, bounded] : [actor.id, bounded]),
  ) as Array<{ id: string }>).map(row => row.id);
}

function resolvePredictionObservation(id: EntityId): EntityResolution | null {
  const row = getDatabase().prepare(
    'SELECT id, task_id, model_registry_id FROM prediction_observations WHERE id = ?',
  ).get(id) as { id: string; task_id: number | null; model_registry_id: number } | undefined;
  if (!row) return null;
  if (row.task_id != null) {
    return resolveTask(row.task_id);
  }
  // 无任务归属的全局模型观察无法证明 operator 所有权，仅 admin 可访问。
  return {
    root_kind: 'system',
    root_id: Number(row.model_registry_id),
    owner_user_id: null,
    access_scope: 'owned',
  };
}

function resolveProcessEvent(id: EntityId): EntityResolution | null {
  const event = getDatabase().prepare(
    'SELECT event_id, task_id FROM process_events WHERE event_id = ?',
  ).get(id) as { event_id: number; task_id: number | null } | undefined;
  if (!event) return null;
  if (event.task_id == null) {
    return {
      root_kind: 'system',
      root_id: Number(event.event_id),
      owner_user_id: null,
      access_scope: 'global_authenticated',
    };
  }
  return resolveTask(event.task_id);
}

function resolveTrainingSession(id: EntityId): EntityResolution | null {
  const session = getDatabase().prepare(
    'SELECT id, scenario_json FROM training_sessions WHERE id = ?',
  ).get(id) as { id: number; scenario_json: string | null } | undefined;
  if (!session) return null;

  let taskId: number | null = null;
  try {
    const scenario = session.scenario_json ? JSON.parse(session.scenario_json) as { task_id?: unknown } : null;
    const candidate = scenario && typeof scenario === 'object' ? Number(scenario.task_id) : NaN;
    if (Number.isInteger(candidate) && candidate > 0) taskId = candidate;
  } catch {
    taskId = null;
  }
  if (taskId !== null) {
    const taskResolution = resolveTask(taskId);
    if (taskResolution) return taskResolution;
  }

  // Existing but malformed/orphaned sessions are not "not found": admins may inspect them,
  // while non-admin users fail closed because no task ownership can be proven.
  return {
    root_kind: 'system',
    root_id: Number(session.id),
    owner_user_id: null,
    access_scope: 'owned',
  };
}

/**
 * 运行清单是多态下级实体：必须同时验证 manifest 声明与真实业务表关系。
 * 不认识的 entity_type、孤儿 entity_id、what-if task 不一致、或放大运行的
 * basis_task_id 与 manifest.task_id 不一致时一律返回 null，由上层 fail-closed。
 */
function resolveRunManifest(id: EntityId): EntityResolution | null {
  const manifest = getDatabase().prepare(
    'SELECT entity_type, entity_id, task_id FROM decision_run_manifests WHERE id = ?',
  ).get(id) as { entity_type: string; entity_id: number; task_id: number | null } | undefined;
  if (!manifest) return null;
  if (manifest.entity_type === 'whatif_snapshot') {
    return resolveTaskRelation(
      `SELECT w.task_id
         FROM whatif_runs w
        WHERE w.id = ? AND ? = w.task_id`,
      [manifest.entity_id, manifest.task_id],
    );
  }
  if (manifest.entity_type === 'scaleup_run') {
    return resolveOne(
      `SELECT p.id AS root_id, NULL AS owner_user_id
         FROM scaleup_runs r JOIN scaleup_projects p ON p.id = r.project_id
        WHERE r.id = ? AND (? IS NULL OR r.basis_task_id = ?)`,
      [manifest.entity_id, manifest.task_id, manifest.task_id],
      'project',
      'global_authenticated',
    );
  }
  return null;
}

function resolveOne(
  sql: string,
  id: EntityId | Array<EntityId | null>,
  rootKind: EntityRootKind,
  accessScope: EntityResolution['access_scope'],
): EntityResolution | null {
  const row = (Array.isArray(id)
    ? getDatabase().prepare(sql).get(...id)
    : getDatabase().prepare(sql).get(id)) as ResolvedRow | undefined;
  if (!row) return null;
  return {
    root_kind: rootKind,
    root_id: Number(row.root_id),
    owner_user_id: row.owner_user_id == null ? null : Number(row.owner_user_id),
    access_scope: accessScope,
  };
}

function auditRefusal(
  actor: CurrentUser,
  kind: EntityKind,
  id: EntityId,
  action: EntityAction,
  reason: 'not_found' | 'owner_mismatch' | 'action_not_allowed',
): void {
  // 最小披露：不写实体内容、根实体 ID、owner 或数据库查询结果。
  try {
    auditRepository.writeAuditLog({
      action_code: 'entity_access_refused',
      action_target_type: kind,
      action_target_id: typeof id === 'number' ? id : 0,
      operator_name: actor.username,
      detail_json: JSON.stringify({
        actor_user_id: actor.id,
        operation: action,
        target_type: kind,
        target_id: id,
        reason,
      }),
    });
  } catch {
    // 审计介质异常不得把拒绝路径变成放行；上层仍收到稳定的权限错误码。
  }
}

export function assertEntityAccess(
  actor: CurrentUser,
  kind: EntityKind,
  id: EntityId,
  action: EntityAction,
): EntityAccessResult {
  const validId = kind === 'outbound_approval'
    || kind === 'prediction_observation'
    || kind === 'production_batch'
    ? typeof id === 'string' && id.trim().length > 0
    : typeof id === 'number' && Number.isInteger(id) && id > 0;
  if (!validId) {
    auditRefusal(actor, kind, id, action, 'not_found');
    throw new EntityAccessError('ENTITY_NOT_FOUND', '目标实体不存在');
  }
  const resolution = ENTITY_RESOLVERS[kind](id);
  if (!resolution) {
    auditRefusal(actor, kind, id, action, 'not_found');
    throw new EntityAccessError('ENTITY_NOT_FOUND', '目标实体不存在');
  }
  if (kind === 'production_batch' && (action === 'export' || action === 'delete')) {
    governanceService.assertResourceAccess(
      { userId: actor.id, name: actor.display_name || actor.username, role: actor.role },
      { action: action === 'export' ? 'EXPORT' : 'DELETE', resource_type: 'PRODUCTION_BATCH', resource_id: String(id) },
    );
    const { access_scope: _, authorized_user_ids: __, production_scope: ___, ...publicResolution } = resolution;
    return { ...publicResolution, allowed: true, reason: 'governance' };
  }
  if (actor.role === 'admin') {
    const { access_scope: _, authorized_user_ids: __, production_scope: ___, ...publicResolution } = resolution;
    return { ...publicResolution, allowed: true, reason: 'admin' };
  }
  // G4：action 必须参与判定。保留现有低风险日常流程；生产批次导出/删除以及共享放大项目删除
  // 不再因“已登录”或仅有生产作用域而自动放行，正式路径应走资源级治理授权。
  if ((kind === 'project' || kind === 'scaleup_run') && action === 'delete') {
    auditRefusal(actor, kind, id, action, 'action_not_allowed');
    throw new EntityAccessError('ENTITY_ACCESS_DENIED', '该资源动作需要独立的业务职责授权');
  }
  if (resolution.access_scope === 'global_authenticated') {
    const { access_scope: _, authorized_user_ids: __, production_scope: ___, ...publicResolution } = resolution;
    return { ...publicResolution, allowed: true, reason: 'global_authenticated' };
  }
  if (resolution.access_scope === 'scope' && resolution.production_scope
    && userHasProductionScope(actor.id, resolution.production_scope)) {
    const { access_scope: _, authorized_user_ids: __, production_scope: ___, ...publicResolution } = resolution;
    return { ...publicResolution, allowed: true, reason: 'scope' };
  }
  if (resolution.authorized_user_ids?.includes(actor.id)) {
    const { access_scope: _, authorized_user_ids: __, production_scope: ___, ...publicResolution } = resolution;
    return {
      ...publicResolution,
      allowed: true,
      reason: resolution.owner_user_id === actor.id ? 'owner' : 'assignment',
    };
  }
  if (resolution.owner_user_id === actor.id) {
    const { access_scope: _, authorized_user_ids: __, production_scope: ___, ...publicResolution } = resolution;
    return { ...publicResolution, allowed: true, reason: 'owner' };
  }
  auditRefusal(actor, kind, id, action, 'owner_mismatch');
  throw new EntityAccessError('ENTITY_ACCESS_DENIED', '无权访问目标实体');
}
