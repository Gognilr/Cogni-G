import { readAffectedTasks } from './source-mapping-affected-tasks';
import crypto from 'crypto';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import type { SourceProfileActor } from './source-profile-service';
import { semanticSha256Hex } from '../shared/contracts/canonical-hash';
import { enqueueRebindJob } from './historian-rebind-service';

export const RevokeMappingRevisionSchema = z.object({
  profile_id: z.string().uuid(),
  profile_version: z.number().int().positive(),
  mapping_revision: z.number().int().positive(),
  reason: z.string().trim().min(4).max(1_000),
}).strict();

export const ListMappingRevocationsSchema = z.object({
  profile_id: z.string().uuid(),
  profile_version: z.number().int().positive(),
}).strict();

export interface MappingRevocationSummary {
  revocation_id: string;
  profile_id: string;
  profile_version: number;
  mapping_revision: number;
  reason: string;
  actor_user_id: number;
  actor_name: string;
  affected_receipt_count: number;
  affected_task_count: number;
  affected_receipts_sha256: string;
  affected_tasks_sha256: string;
  created_at: string;
}

export interface SourceMappingRevocationAuditEvent {
  actionCode: 'SOURCE_MAPPING_REVISION_REVOKED';
  targetType: 'source_mapping_revision';
  targetId: string;
  actor: SourceProfileActor;
  detail: Record<string, unknown>;
}

export class SourceMappingRevocationError extends Error {
  constructor(public readonly errorCode: string, message: string) {
    super(message);
    this.name = 'SourceMappingRevocationError';
  }
}

export class SourceMappingRevocationService {
  constructor(
    private readonly database: Database.Database,
    private readonly auditSink: { write(event: SourceMappingRevocationAuditEvent): void },
  ) {}

  list(raw: unknown): MappingRevocationSummary[] {
    const input = ListMappingRevocationsSchema.parse(raw);
    return this.database.prepare(`SELECT revocation_id, profile_id, profile_version, mapping_revision,
      reason, actor_user_id, actor_name, affected_receipt_count, affected_task_count,
      affected_receipts_sha256, affected_tasks_sha256, created_at
      FROM source_mapping_revision_revocations
      WHERE profile_id=? AND profile_version=? ORDER BY mapping_revision DESC`).all(
      input.profile_id, input.profile_version,
    ) as MappingRevocationSummary[];
  }

  revoke(raw: unknown, rawActor: SourceProfileActor): MappingRevocationSummary {
    const input = RevokeMappingRevisionSchema.parse(raw);
    const actor = z.object({ userId: z.number().int().positive(), operatorName: z.string().trim().min(1).max(128) }).strict().parse(rawActor);
    const transaction = this.database.transaction(() => {
      const existing = this.readOne(input.profile_id, input.profile_version, input.mapping_revision);
      if (existing) return existing;
      const revision = this.database.prepare(`SELECT status FROM source_profile_mapping_revisions
        WHERE profile_id=? AND profile_version=? AND mapping_revision=?`).get(
        input.profile_id, input.profile_version, input.mapping_revision,
      ) as { status: string } | undefined;
      if (!revision) throw new SourceMappingRevocationError('MAPPING_REVOCATION_NOT_FOUND', '映射版本不存在');
      if (revision.status !== 'approved') {
        throw new SourceMappingRevocationError('MAPPING_REVOCATION_STATE_INVALID', '只有当前仍有效的已批准映射版本可以撤销');
      }

      const receiptRows = this.database.prepare(`SELECT batch_id FROM historian_import_mapping_receipts
        WHERE profile_id=? AND profile_version=? AND mapping_revision=? ORDER BY batch_id`).all(
        input.profile_id, input.profile_version, input.mapping_revision,
      ) as Array<{ batch_id: number }>;
      const batchIds = [...new Set(receiptRows.map(row => Number(row.batch_id)))].sort((a, b) => a - b);
      const taskRows = this.readAffectedTasks(batchIds);
      const receiptHash = this.hash('source-mapping-revocation.receipts', batchIds);
      const taskIdentity = taskRows.map(row => ({ task_id: row.task_id, batch_id: row.batch_id })).sort((a, b) =>
        a.task_id - b.task_id || a.batch_id - b.batch_id);
      const uniqueTaskCount = new Set(taskRows.map(row => row.task_id)).size;
      const taskHash = this.hash('source-mapping-revocation.tasks', taskIdentity);
      const now = new Date().toISOString();
      const revocationId = crypto.randomUUID();
      this.database.prepare(`INSERT INTO source_mapping_revision_revocations (
        revocation_id, profile_id, profile_version, mapping_revision, reason,
        actor_user_id, actor_name, affected_receipt_count, affected_task_count,
        affected_receipts_sha256, affected_tasks_sha256, created_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        revocationId, input.profile_id, input.profile_version, input.mapping_revision, input.reason,
        actor.userId, actor.operatorName, batchIds.length, uniqueTaskCount, receiptHash, taskHash, now,
      );
      const insertReceipt = this.database.prepare(`INSERT INTO source_mapping_revision_revocation_receipts
        (revocation_id,batch_id,status) VALUES (?,?,'MAPPING_REVOKED')`);
      for (const batchId of batchIds) insertReceipt.run(revocationId, batchId);
      const insertTask = this.database.prepare(`INSERT INTO source_mapping_revision_revocation_tasks
        (revocation_id,task_id,task_name,batch_id,status) VALUES (?,?,?,?,'MAPPING_REVOKED')`);
      for (const task of taskRows) insertTask.run(revocationId, task.task_id, task.task_name, task.batch_id);
      const disabled = this.database.prepare(`UPDATE source_profile_mapping_revisions SET status='disabled'
        WHERE profile_id=? AND profile_version=? AND mapping_revision=? AND status='approved'`).run(
        input.profile_id, input.profile_version, input.mapping_revision,
      );
      if (disabled.changes !== 1) throw new SourceMappingRevocationError('MAPPING_REVOCATION_CONFLICT', '映射版本状态已变化，请重新加载');
      // V6.9 I3b（G7）：撤销的是档案当前版本时，指针退回此前最近一个仍为已批准的版本；没有就回到 0（未确认，
      // 下次导入同格式文件重新确认）。此前只停用不退指针，之后读当前对应恒报「未审批」，该格式从此导不进。
      const profile = this.database.prepare(`SELECT current_mapping_revision FROM source_profiles
        WHERE profile_id=? AND version=?`).get(input.profile_id, input.profile_version) as { current_mapping_revision: number } | undefined;
      let fallbackRevision = profile?.current_mapping_revision ?? 0;
      if (profile && profile.current_mapping_revision === input.mapping_revision) {
        fallbackRevision = (this.database.prepare(`SELECT COALESCE(MAX(mapping_revision),0) AS m FROM source_profile_mapping_revisions
          WHERE profile_id=? AND profile_version=? AND status='approved' AND mapping_revision<?`).get(
          input.profile_id, input.profile_version, input.mapping_revision,
        ) as { m: number }).m;
        this.database.prepare(`UPDATE source_profiles SET current_mapping_revision=?, revision=revision+1, updated_at=?
          WHERE profile_id=? AND version=? AND current_mapping_revision=?`).run(
          fallbackRevision, now, input.profile_id, input.profile_version, input.mapping_revision,
        );
      }
      // 该档案名下回执按退回后的当前版本重算（被撤销版本推出的字段数据清掉）；与撤销同一事务排队
      const rebindJobId = enqueueRebindJob(this.database, {
        profileId: input.profile_id,
        profileVersion: input.profile_version,
        fromRevision: input.mapping_revision,
        toRevision: fallbackRevision,
        reason: 'REVOKE',
        actorName: actor.operatorName,
      });
      this.auditSink.write({
        actionCode: 'SOURCE_MAPPING_REVISION_REVOKED',
        targetType: 'source_mapping_revision',
        targetId: `${input.profile_id}@${input.profile_version}#${input.mapping_revision}`,
        actor,
        detail: {
          profile_id: input.profile_id,
          profile_version: input.profile_version,
          mapping_revision: input.mapping_revision,
          reason: input.reason,
          affected_receipt_count: batchIds.length,
          affected_receipts_sha256: receiptHash,
          affected_task_count: uniqueTaskCount,
          affected_tasks_sha256: taskHash,
          fallback_mapping_revision: fallbackRevision,
          rebind_job_id: rebindJobId,
        },
      });
      return this.readOne(input.profile_id, input.profile_version, input.mapping_revision) as MappingRevocationSummary;
    });
    return transaction();
  }

  private readOne(profileId: string, version: number, mappingRevision: number): MappingRevocationSummary | undefined {
    return this.database.prepare(`SELECT revocation_id, profile_id, profile_version, mapping_revision,
      reason, actor_user_id, actor_name, affected_receipt_count, affected_task_count,
      affected_receipts_sha256, affected_tasks_sha256, created_at
      FROM source_mapping_revision_revocations WHERE profile_id=? AND profile_version=? AND mapping_revision=?`).get(
      profileId, version, mappingRevision,
    ) as MappingRevocationSummary | undefined;
  }

  readAffectedTasks(batchIds: number[]): Array<{ task_id: number; task_name: string; batch_id: number }> {
    return readAffectedTasks(this.database, batchIds);
  }

  private hash(domain: string, value: unknown): string {
    return semanticSha256Hex(domain, value);
  }
}
