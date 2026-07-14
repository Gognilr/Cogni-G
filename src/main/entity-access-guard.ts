import { getDatabase } from './database';
import type { CurrentUser } from './ipc-context';
import { auditRepository } from '../repositories/audit-repository';

export type EntityKind =
  | 'task'
  | 'recommendation'
  | 'decision_snapshot'
  | 'external_call_audit'
  | 'outbound_approval'
  | 'project'
  | 'scaleup_run'
  | 'doe_campaign'
  | 'doe_run'
  | 'whatif_snapshot'
  | 'run_manifest'
  | 'golden_batch'
  | 'process_event'
  | 'training_session'
  | 'experiment'
  | 'measurement'
  | 'experiment_candidate'
  | 'training_staging_item'
  | 'training_job';

export type EntityAction = 'read' | 'write' | 'execute' | 'delete' | 'export';
export type EntityId = number | string;
export type EntityRootKind = 'task' | 'project' | 'experiment' | 'system';

export interface EntityAccessResult {
  root_kind: EntityRootKind;
  root_id: number;
  owner_user_id: number | null;
  allowed: true;
  reason: 'admin' | 'owner' | 'experiment_assignment' | 'global_authenticated';
}

type EntityResolution = Omit<EntityAccessResult, 'allowed' | 'reason'> & {
  access_scope: 'owned' | 'global_authenticated';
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

type ResolvedRow = { root_id: number; owner_user_id: number | null };

/**
 * S1 实体关系注册表。所有下级实体只信任数据库中的真实外键关系，不接受 renderer
 * 同时传入的 task/project/experiment ID 来证明归属。
 *
 * scaleup_projects 与 doe_campaigns 当前 schema 没有 owner_user_id，且现有产品策略允许
 * 已登录专家使用（高风险写另由 capability/policy 把关）。因此它们明确标记为
 * global_authenticated；不能把 owner_user_id=null 含混地解释为 admin-only。
 */
const ENTITY_RESOLVERS: Record<EntityKind, (id: EntityId) => EntityResolution | null> = {
  task: (id) => resolveOne(
    'SELECT id AS root_id, creator_user_id AS owner_user_id FROM analysis_tasks WHERE id = ?',
    id,
    'task',
    'owned',
  ),
  recommendation: (id) => resolveOne(
    `SELECT t.id AS root_id, t.creator_user_id AS owner_user_id
       FROM recommendations r JOIN analysis_tasks t ON t.id = r.task_id
      WHERE r.id = ?`,
    id,
    'task',
    'owned',
  ),
  decision_snapshot: (id) => resolveOne(
    `SELECT t.id AS root_id, t.creator_user_id AS owner_user_id
       FROM decision_snapshots s JOIN analysis_tasks t ON t.id = s.task_id
      WHERE s.id = ?`,
    id,
    'task',
    'owned',
  ),
  external_call_audit: (id) => resolveOne(
    `SELECT t.id AS root_id, t.creator_user_id AS owner_user_id
       FROM external_call_audits a JOIN analysis_tasks t ON t.id = a.task_id
      WHERE a.id = ?`,
    id,
    'task',
    'owned',
  ),
  outbound_approval: (id) => resolveOne(
    `SELECT t.id AS root_id, t.creator_user_id AS owner_user_id
       FROM outbound_security_audits o JOIN analysis_tasks t ON t.id = o.task_id
      WHERE o.approval_uuid = ?`,
    id,
    'task',
    'owned',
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
  doe_campaign: (id) => resolveOne(
    'SELECT id AS root_id, NULL AS owner_user_id FROM doe_campaigns WHERE id = ?',
    id,
    'system',
    'global_authenticated',
  ),
  doe_run: (id) => resolveOne(
    `SELECT c.id AS root_id, NULL AS owner_user_id
       FROM doe_runs r JOIN doe_campaigns c ON c.id = r.campaign_id
      WHERE r.id = ?`,
    id,
    'system',
    'global_authenticated',
  ),
  whatif_snapshot: (id) => resolveOne(
    `SELECT t.id AS root_id, t.creator_user_id AS owner_user_id
       FROM whatif_runs w JOIN analysis_tasks t ON t.id = w.task_id
      WHERE w.id = ?`,
    id,
    'task',
    'owned',
  ),
  run_manifest: (id) => resolveRunManifest(id),
  golden_batch: (id) => resolveOne(
    `SELECT t.id AS root_id, t.creator_user_id AS owner_user_id
       FROM golden_batches g JOIN analysis_tasks t ON t.id = g.task_id
      WHERE g.id = ?`,
    id,
    'task',
    'owned',
  ),
  process_event: (id) => resolveProcessEvent(id),
  training_session: (id) => resolveTrainingSession(id),
  experiment: (id) => resolveOne(
    'SELECT id AS root_id, owner_user_id FROM experiment_records WHERE id = ?',
    id,
    'experiment',
    'owned',
  ),
  measurement: (id) => resolveOne(
    `SELECT e.id AS root_id, e.owner_user_id
       FROM experiment_measurements m JOIN experiment_records e ON e.id = m.experiment_id
      WHERE m.id = ?`,
    id,
    'experiment',
    'owned',
  ),
  experiment_candidate: (id) => resolveOne(
    `SELECT e.id AS root_id, e.owner_user_id
       FROM experiment_feedback_candidates c
       JOIN experiment_records e ON e.id = c.experiment_id
      WHERE c.id = ?`,
    id,
    'experiment',
    'owned',
  ),
  training_staging_item: (id) => resolveOne(
    `SELECT e.id AS root_id, e.owner_user_id
       FROM training_staging_items s
       JOIN experiment_records e ON e.id = s.experiment_id
      WHERE s.id = ?`,
    id,
    'experiment',
    'owned',
  ),
  training_job: (id) => resolveOne(
    `SELECT e.id AS root_id, e.owner_user_id
       FROM experiment_training_jobs j
       JOIN training_staging_items s ON s.id = j.staging_item_id
       JOIN experiment_records e ON e.id = s.experiment_id
      WHERE j.id = ?`,
    id,
    'experiment',
    'owned',
  ),
};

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
  return resolveOne(
    'SELECT id AS root_id, creator_user_id AS owner_user_id FROM analysis_tasks WHERE id = ?',
    event.task_id,
    'task',
    'owned',
  );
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
    const taskResolution = resolveOne(
      'SELECT id AS root_id, creator_user_id AS owner_user_id FROM analysis_tasks WHERE id = ?',
      taskId,
      'task',
      'owned',
    );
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
    return resolveOne(
      `SELECT t.id AS root_id, t.creator_user_id AS owner_user_id
         FROM whatif_runs w JOIN analysis_tasks t ON t.id = w.task_id
        WHERE w.id = ? AND ? = w.task_id`,
      [manifest.entity_id, manifest.task_id],
      'task',
      'owned',
    );
  }
  if (manifest.entity_type === 'doe_run') {
    if (manifest.task_id != null) return null;
    return resolveOne(
      `SELECT c.id AS root_id, NULL AS owner_user_id
         FROM doe_runs r JOIN doe_campaigns c ON c.id = r.campaign_id
        WHERE r.id = ?`,
      manifest.entity_id,
      'system',
      'global_authenticated',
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

function hasExperimentAssignment(experimentId: number, userId: number): boolean {
  return Boolean(getDatabase().prepare(
    'SELECT 1 FROM experiment_assignments WHERE experiment_id = ? AND user_id = ?',
  ).get(experimentId, userId));
}

function auditRefusal(
  actor: CurrentUser,
  kind: EntityKind,
  id: EntityId,
  action: EntityAction,
  reason: 'not_found' | 'owner_mismatch',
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
  if (actor.role === 'admin') {
    const { access_scope: _, ...publicResolution } = resolution;
    return { ...publicResolution, allowed: true, reason: 'admin' };
  }
  if (resolution.access_scope === 'global_authenticated') {
    const { access_scope: _, ...publicResolution } = resolution;
    return { ...publicResolution, allowed: true, reason: 'global_authenticated' };
  }
  if (resolution.owner_user_id === actor.id) {
    const { access_scope: _, ...publicResolution } = resolution;
    return { ...publicResolution, allowed: true, reason: 'owner' };
  }
  if (resolution.root_kind === 'experiment' && hasExperimentAssignment(resolution.root_id, actor.id)) {
    const { access_scope: _, ...publicResolution } = resolution;
    return { ...publicResolution, allowed: true, reason: 'experiment_assignment' };
  }
  auditRefusal(actor, kind, id, action, 'owner_mismatch');
  throw new EntityAccessError('ENTITY_ACCESS_DENIED', '无权访问目标实体');
}
