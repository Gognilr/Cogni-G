import { randomUUID } from 'crypto';
import { contentSha256 } from '../shared/contracts/canonical-hash';
import { z } from 'zod';
import { getDatabase } from '../main/database';
import { assertEntityAccess } from '../main/entity-access-guard';
import { capabilityManager } from '../main/ipc-capabilities';
import { getCurrentUser, getIsAuthenticated, type CurrentUser } from '../main/ipc-context';
import { auditRepository } from '../repositories/audit-repository';
import { userRepository } from '../repositories/user-repository';

const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
// 与训练配置使用相同的具名工艺编码域；不 trim、折叠大小写或展开范围。
const code = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/).refine(v => v.toUpperCase() !== 'ALL');
const target = { userId: id, processCode: code };
const token = z.string().uuid();

export const labVerifierManagementSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('list'), userId: id }).strict(),
  z.object({ op: z.literal('describe'), ...target }).strict(),
  z.object({ op: z.literal('grant'), ...target, previousId: z.null(), token }).strict(),
  z.object({ op: z.literal('revoke'), ...target, previousId: z.string().uuid(), token }).strict(),
]);

export class LabVerifierError extends Error {
  constructor(readonly errorCode: string, message: string) { super(message); }
}

function deny(): never {
  throw new LabVerifierError('UNAUTHORIZED', '无法核实当前账号的化验核验权限');
}

// 不缓存授权。仅记住首次核实本次登录对象时的库与账号版本，防止同号会话被移到另一库。
const sessions = new WeakMap<CurrentUser, { db: ReturnType<typeof getDatabase>; revision: string }>();

function currentActor(admin: boolean) {
  const session = getCurrentUser();
  if (!getIsAuthenticated() || !session || !id.safeParse(session.id).success) deny();
  const actual = userRepository.findById(session.id);
  if (!actual || actual.is_active !== 1 || actual.account_kind !== 'human' ||
      actual.username !== session.username || actual.role !== session.role ||
      (admin && actual.role !== 'admin')) deny();
  const db = getDatabase();
  const revision = contentSha256([actual.created_at, actual.password_hash]);
  const original = sessions.get(session);
  if (original && (original.db !== db || original.revision !== revision)) deny();
  if (!original) sessions.set(session, { db, revision });
  return { session, actual };
}

function conflict(): never {
  throw new LabVerifierError('LAB_VERIFIER_CONFLICT', '授权已变化，请刷新后重试');
}

/** 授权不会建立任务、批次、工艺范围或模型资格。未回收记录包括失效但仍需显式撤销的记录。 */
export function manageLabVerifier(raw: unknown) {
  const parsed = labVerifierManagementSchema.safeParse(raw);
  if (!parsed.success) throw new LabVerifierError('SCHEMA_VALIDATION_FAILED', '核验人授权参数不合法');
  const input = parsed.data;
  const db = getDatabase();
  if (input.op === 'grant' || input.op === 'revoke') {
    try { capabilityManager.consume(input.token, 'lab.verifier.manage'); }
    catch { throw new LabVerifierError('CAPABILITY_REQUIRED', '请重新验证管理员身份'); }
  }
  return db.transaction(() => {
    const { actual: admin } = currentActor(true);
    if (db !== getDatabase()) deny();
    const user = userRepository.findById(input.userId);
    if (user?.account_kind !== 'human') deny();
    if (input.op === 'list') {
      const grants = db.prepare(`SELECT process_code AS processCode, grant_id AS grantId
        FROM lab_verifier_grants WHERE user_id=? AND revoked_at IS NULL ORDER BY process_code`)
        .all(user.id) as Array<{ processCode: string; grantId: string }>;
      return { data: { grants } };
    }
    const { processCode } = input;
    const current = db.prepare(`SELECT grant_id FROM lab_verifier_grants
      WHERE user_id=? AND process_code=? AND revoked_at IS NULL`)
      .get(user.id, processCode) as { grant_id: string } | undefined;
    const process = db.prepare('SELECT created_at FROM process_defs WHERE process_code=?')
      .get(processCode) as { created_at: string } | undefined;
    const canGrant = !current && user.is_active === 1 && user.id !== admin.id && !!process?.created_at?.trim();
    if (input.op === 'describe') return { data: { grantId: current?.grant_id ?? null, canGrant } };
    if ((current?.grant_id ?? null) !== input.previousId) conflict();
    const grantId = input.previousId ?? randomUUID();
    const now = new Date().toISOString();
    if (input.op === 'grant') {
      if (!canGrant || !process) deny();
      const created = db.prepare(`INSERT INTO lab_verifier_grants
        (grant_id,user_id,process_code,process_created_at,granted_by,granted_at) VALUES(?,?,?,?,?,?)`)
        .run(grantId, user.id, processCode, process.created_at, admin.id, now);
      if (created.changes !== 1) conflict();
    } else {
      const revoked = db.prepare(`UPDATE lab_verifier_grants SET revoked_at=?, revoked_by=?
        WHERE grant_id=? AND user_id=? AND process_code=? AND revoked_at IS NULL`)
        .run(now, admin.id, grantId, user.id, processCode);
      if (revoked.changes !== 1) conflict();
    }
    const granted = input.op === 'grant';
    const audit = auditRepository.writeAuditLog({
      action_code: granted ? 'LAB_VERIFIER_GRANTED' : 'LAB_VERIFIER_REVOKED',
      action_target_type: 'user', action_target_id: user.id, operator_name: admin.display_name || admin.username,
      detail_json: JSON.stringify({ actorId: admin.id, grantId, processCode }),
    }, db);
    if (!audit || !id.safeParse(audit.id).success || !audit.entry_hash) {
      throw new LabVerifierError('AUDIT_UNAVAILABLE', '无法确认核验人授权审计记录');
    }
    return { data: { granted, grantId }, auditId: audit.id };
  })();
}

const scope = z.object({
  taskId: id, batchId: z.string().min(1).refine(v => v.trim() === v && !v.includes('\0')),
  processCode: code, sourceUserId: id,
}).strict();

/**
 * 在核验业务事务内传入从原始来源、当前任务和批次重新读取的值；不接受页面指定操作者。
 * 只校权限和关联，不代替调用方对原格、申报人出处、值、版本与预测时序的核对。
 */
export function assertLabVerifierScope(input: z.infer<typeof scope>): { userId: number; grantId: string } {
  const parsed = scope.safeParse(input);
  if (!parsed.success) deny();
  const { taskId, batchId, processCode, sourceUserId } = parsed.data;
  const { session } = currentActor(false);
  if (session.id === sourceUserId) deny();
  const db = getDatabase();
  const proof = db.prepare(`SELECT g.grant_id FROM lab_verifier_grants g
    JOIN process_defs p ON p.process_code=g.process_code AND p.created_at=g.process_created_at
    JOIN analysis_tasks t ON t.process_code=p.process_code AND t.id=?
    JOIN production_batches b ON b.process_code=p.process_code AND b.id=t.production_batch_id
    WHERE g.user_id=? AND g.process_code=? AND g.granted_by<>g.user_id AND g.invalidated_at IS NULL
      AND g.revoked_at IS NULL AND g.revoked_by IS NULL AND b.id=? AND b.status='confirmed'
      AND EXISTS (SELECT 1 FROM users WHERE id=? AND account_kind='human')`)
    .get(taskId, session.id, processCode, batchId, sourceUserId) as { grant_id: string } | undefined;
  if (!proof || !z.string().uuid().safeParse(proof.grant_id).success) deny();
  assertEntityAccess(session, 'task', taskId, 'read');
  assertEntityAccess(session, 'production_batch', batchId, 'read');
  return { userId: session.id, grantId: proof.grant_id };
}
