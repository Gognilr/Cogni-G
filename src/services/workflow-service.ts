import Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import { contentSha256 } from '../shared/contracts/canonical-hash';

/** 可审计动作的操作者快照；名称/角色落库，避免后续用户资料变更篡改历史阅读口径。 */
export interface WorkflowActor {
  userId?: number | null;
  name: string;
  role?: string | null;
}

export interface WorkflowActionLog {
  id: number;
  entity_type: string;
  entity_id: number;
  action: string;
  from_status: string | null;
  to_status: string;
  actor_user_id: number | null;
  actor_name: string;
  actor_role: string | null;
  note: string | null;
  content_sha256: string | null;
  created_at: string;
}

export interface WorkflowTransitionParams {
  entityType: string;
  entityId: number;
  action: string;
  fromStatus: string | null;
  toStatus: string;
  actor: WorkflowActor;
  note?: string | null;
  /** 审批/签发时传入业务内容快照；稳定序列化后计算 SHA-256。 */
  content?: unknown;
  /**
   * 内部历史回放使用的业务发生时间；普通 IPC 不暴露该字段，省略时继续使用数据库当前时间。
   * 该值与业务状态更新、工作流日志 INSERT 处于同一事务。
   */
  createdAt?: string | null;
  /**
   * 业务状态更新。此回调与日志 INSERT 同处一个 SQLite transaction：任一步失败都不留下半成品。
   * 调用方应在 UPDATE 中带当前状态谓词，并在受影响行数为 0 时抛错。
   */
  update: (db: Database.Database) => void;
}

/** Historical unversioned workflow digest. New semantic protocols must use semanticHashRef(). */
export function stableContentSha256(value: unknown): string {
  return contentSha256(value);
}

function positiveInt(value: unknown, label: string): number {
  const id = parseInt(String(value), 10);
  if (!Number.isFinite(id) || id <= 0) throw new Error(`${label} 必须是正整数`);
  return id;
}

/**
 * 通用工作流审计服务。它不擅自定义业务状态机；各领域服务显式校验允许跳转，再委托这里原子写入。
 */
export class WorkflowService {
  transition(params: WorkflowTransitionParams): void {
    const entityType = String(params.entityType || '').trim();
    const action = String(params.action || '').trim();
    const toStatus = String(params.toStatus || '').trim();
    const actorName = String(params.actor?.name || '').trim();
    const entityId = positiveInt(params.entityId, 'entityId');
    if (!entityType || !action || !toStatus || !actorName) {
      throw new Error('工作流实体、动作、目标状态和操作者不能为空');
    }
    if (typeof params.update !== 'function') throw new Error('工作流状态更新回调不能为空');
    const actorUserId = params.actor.userId == null ? null : positiveInt(params.actor.userId, 'actor.userId');
    const contentSha = params.content === undefined ? null : stableContentSha256(params.content);
    const createdAt = params.createdAt == null ? null : String(params.createdAt).trim();
    if (params.createdAt != null && (!createdAt || !Number.isFinite(Date.parse(createdAt)))) {
      throw new Error('工作流业务时间必须是有效时间');
    }
    const db = getDatabase();
    db.transaction(() => {
      params.update(db);
      db.prepare(`
        INSERT INTO workflow_action_logs
          (entity_type, entity_id, action, from_status, to_status,
           actor_user_id, actor_name, actor_role, note, content_sha256, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))
      `).run(
        entityType, entityId, action, params.fromStatus == null ? null : String(params.fromStatus), toStatus,
        actorUserId, actorName, params.actor.role == null ? null : String(params.actor.role),
        params.note == null ? null : String(params.note), contentSha, createdAt,
      );
    })();
  }

  list(entityType: string, entityId: number): WorkflowActionLog[] {
    const type = String(entityType || '').trim();
    const id = positiveInt(entityId, 'entityId');
    if (!type) throw new Error('entityType 不能为空');
    return getDatabase().prepare(`
      SELECT * FROM workflow_action_logs
       WHERE entity_type = ? AND entity_id = ?
       ORDER BY created_at ASC, id ASC
    `).all(type, id) as WorkflowActionLog[];
  }
}

export const workflowService = new WorkflowService();
