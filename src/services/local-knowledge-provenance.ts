import { existsSync } from 'node:fs';
import type Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import { computeAuditEntryHash, getArchiveDatabase, getArchiveDatabasePath, latestAuditArchiveAnchor, AUDIT_CHAIN_GENESIS, getDatabase } from '../main/database';
import { assertEntityAccess } from '../main/entity-access-guard';
import { getCurrentUser, getIsAuthenticated, type CurrentUser } from '../main/ipc-context';
import { auditRepository } from '../repositories/audit-repository';
import { assertTaskInputsWritable } from '../shared/task-input-lifecycle';

type Note = { taskId: number; notes: string; noteType?: string; allowTaskModel?: boolean };
type RestrictedNote = { note_text: string; note_type: string; revision: string; audit_id: number };
type Receipt = { prev_hash: string; entry_hash: string; created_at: string; operator_name: string };

const positive = (id: number): boolean => Number.isSafeInteger(id) && id > 0;

// 保持旧三参的审计正文不变。revision 仅记录请求，绝不单凭此字段认定许可。
// 同一提交的受限记录必须另行存在且与封链回执完全匹配，才有本机引用资格。
function detail(notes: string, type: string, userId: number, revision?: string): string {
  return JSON.stringify({ notes, note_type: type, operator_user_id: userId, task_model_request: revision });
}

function activeActor(db: Database.Database, userId: number): CurrentUser | null {
  const user = getCurrentUser();
  if (!getIsAuthenticated() || !user || user.id !== userId || !positive(userId)) return null;
  const live = db.prepare(`SELECT 1 FROM users WHERE id=? AND username=? AND role=?
    AND is_active=1 AND account_kind='human'`).get(user.id, user.username, user.role);
  return live ? user : null;
}

// 只为阻止编辑框回填旧笔记后原样补权，比对上一条；不从审计正文构造任何模型输入。
// 热库仅归档连续前缀；若本任务无热记录，还须考虑已归档的上一条。
function newBody(db: Database.Database, taskId: number, text: string): boolean {
  const where = ` WHERE action_target_type='analysis_task' AND action_target_id=?
    AND action_code='LOCAL_TASK_NOTES_SAVED' ORDER BY id DESC LIMIT 1`;
  let last = db.prepare('SELECT detail_json FROM audit_logs' + where).get(taskId) as
    { detail_json: string | null } | undefined;
  if (!last) {
    const anchor = latestAuditArchiveAnchor(db);
    // A first opt-in must not create a cold database. Never interpret a missing archive as consent.
    if (!existsSync(getArchiveDatabasePath())) return !anchor;
    const archive = getArchiveDatabase();
    if (anchor && (!anchor.archive_last_hash || !archive.prepare(
        'SELECT 1 FROM archived_audit_logs WHERE id=? AND entry_hash=?'
      ).get(anchor.archive_last_id, anchor.archive_last_hash))) return false;
    last = archive.prepare('SELECT detail_json FROM archived_audit_logs' + where).get(taskId) as
      { detail_json: string | null } | undefined;
  }
  if (!last) return true;
  const previous: unknown = JSON.parse(last.detail_json || '{}').notes;
  return typeof previous === 'string' && previous.trim() !== text;
}

/** 仅由已校验 DTO、任务写权和输入状态的 task:saveLocalNotes 同步事务调用。 */
export function saveTaskNoteReceipt(db: Database.Database, actor: CurrentUser, note: Note) {
  if (!db.inTransaction || !positive(actor.id)) throw new Error('TASK_NOTE_TRANSACTION_REQUIRED');
  const type = note.noteType ?? 'other';
  let revision: string | undefined;
  if (note.allowTaskModel === true) {
    try {
      const session = activeActor(db, actor.id);
      if (session && session.username === actor.username && session.role === actor.role
          && db.pragma('foreign_keys', { simple: true }) === 1 && newBody(db, note.taskId, note.notes)) {
        assertTaskInputsWritable(db, note.taskId);
        revision = randomUUID();
      }
    } catch { /* 无法证明是一次新许可：保留普通笔记，绝不推断引用权。 */ }
  }
  const writeReceipt = (request?: string) => {
    const row = auditRepository.writeAuditLog({
      action_code: 'LOCAL_TASK_NOTES_SAVED', action_target_type: 'analysis_task',
      action_target_id: note.taskId, operator_name: actor.display_name || actor.username,
      detail_json: detail(note.notes, type, actor.id, request),
    }, db);
    if (!positive(row?.id)) throw new Error('TASK_NOTE_RECEIPT_MISSING');
    return row.id;
  };

  if (revision) {
    const unavailable = new Error('TASK_REFERENCE_UNCONFIRMED');
    const request = revision;
    try {
      return db.transaction(() => {
        const auditId = writeReceipt(request);
        try {
          const result = db.prepare(`INSERT INTO task_knowledge_notes
            (task_id,user_id,audit_id,revision,note_type,note_text) VALUES (?,?,?,?,?,?)`)
            .run(note.taskId, actor.id, auditId, request, type, note.notes);
          const stored = readTaskLocalReference(note.taskId, actor.id);
          if (result.changes !== 1 || !stored || stored.revision !== request || stored.text !== note.notes) {
            throw unavailable;
          }
        } catch { throw unavailable; }
        return { auditId, taskModelAllowed: true };
      })();
    } catch (err) {
      // 仅可降级附属引用失败；审计失败、事务中断一律上抛。撤销本次请求后，
      // 同一外层事务改写普通回执，其 INSERT 仍会撤销上次授权，不遗留伪成功凭证。
      if (err !== unavailable || !db.inTransaction) throw err;
    }
  }
  return { auditId: writeReceipt(), taskModelAllowed: false };
}

/** 只向同一用户、同一任务的本机发送边界返回专用表的正文。无缓存，不查共享知识库。 */
export function readTaskLocalReference(taskId: number, userId: number): { text: string; revision: string } | null {
  if (!positive(taskId) || !positive(userId)) return null;
  try {
    const db = getDatabase();
    return db.transaction(() => {
      const actor = activeActor(db, userId);
      if (!actor || db.pragma('foreign_keys', { simple: true }) !== 1) return null;
      assertEntityAccess(actor, 'task', taskId, 'read');
      const ref = db.prepare(`SELECT n.note_text,n.note_type,n.revision,n.audit_id
        FROM task_knowledge_notes n JOIN analysis_tasks t ON t.id=n.task_id
        WHERE n.task_id=? AND n.user_id=? AND t.is_archived=0 AND t.analysis_completed_at IS NULL
          AND t.task_type<>'scale_up_deduction'
          AND t.task_status IN ('draft','ready_for_review','calling_model','analysis_failed')`)
        .get(taskId, userId) as RestrictedNote | undefined;
      if (!ref || !positive(ref.audit_id) || !ref.note_text.trim() || ref.note_text.length > 20000
          || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(ref.revision)) return null;
      const expected = detail(ref.note_text, ref.note_type, userId, ref.revision);
      const proof = db.prepare(`SELECT prev_hash,entry_hash,created_at,operator_name FROM audit_logs
        WHERE id=? AND action_code='LOCAL_TASK_NOTES_SAVED' AND action_target_type='analysis_task'
        AND action_target_id=? AND action_target_uuid IS NULL AND detail_json=?
        AND NOT EXISTS (SELECT 1 FROM audit_logs newer WHERE newer.action_target_type='analysis_task'
          AND newer.action_target_id=? AND newer.action_code='LOCAL_TASK_NOTES_SAVED' AND newer.id>?)`)
        .get(ref.audit_id, taskId, expected, taskId, ref.audit_id) as Receipt | undefined;
      if (!proof || !proof.prev_hash || !proof.entry_hash || proof.entry_hash !== computeAuditEntryHash(
        proof.prev_hash, ref.audit_id, 'LOCAL_TASK_NOTES_SAVED', 'analysis_task', taskId,
        null, proof.operator_name, expected, proof.created_at,
      )) return null;
      const prior = db.prepare('SELECT entry_hash FROM audit_logs WHERE id<? ORDER BY id DESC LIMIT 1')
        .get(ref.audit_id) as { entry_hash: string | null } | undefined;
      const anchor = latestAuditArchiveAnchor(db);
      if ((anchor && anchor.archive_last_id >= ref.audit_id) ||
          proof.prev_hash !== (prior ? prior.entry_hash : anchor ? anchor.archive_last_hash : AUDIT_CHAIN_GENESIS)) return null;
      return { text: ref.note_text, revision: ref.revision };
    })();
  } catch { return null; }
}
