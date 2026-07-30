import { getDatabase } from '../main/database';
import { stableContentSha256 } from './workflow-service';
import crypto from 'crypto';

export type ReportFormat = 'pdf' | 'doc';

export interface ReportRegistration {
  entity_type?: string;
  entity_id?: number | string | null;
  manifest_id?: number | null;
  report_type?: string;
  supersedes_report_id?: number | null;
  metadata?: Record<string, unknown>;
}

/**
 * R3 的报告事实账本。文件系统导出结果可以被用户移动，故注册的是生成内容的
 * 规范 hash，而不是不可靠的临时路径。登记失败应让导出失败，避免“已导出但无证据”。
 */
export class ReportRegistryService {
  register(html: string, format: ReportFormat, actor: { userId?: number | null; name?: string | null }, input?: ReportRegistration): number {
    const entityType = String(input?.entity_type || 'system_report').trim() || 'system_report';
    const rawEntityId = input?.entity_id == null ? 0 : input.entity_id;
    const entityId = entityType === 'production_batch'
      ? String(rawEntityId).trim()
      : Number(rawEntityId);
    const manifestId = input?.manifest_id == null ? null : Number(input.manifest_id);
    const supersedes = input?.supersedes_report_id == null ? null : Number(input.supersedes_report_id);
    if (entityType === 'production_batch') {
      if (typeof entityId !== 'string' || !entityId || entityId.length > 128) {
        throw new Error('生产批次报告实体 id 不合法');
      }
    } else if (typeof entityId !== 'number' || !Number.isInteger(entityId) || entityId < 0) {
      throw new Error('报告实体 id 不合法');
    }
    if (manifestId != null && (!Number.isInteger(manifestId) || manifestId <= 0)) throw new Error('manifest_id 不合法');
    if (supersedes != null && (!Number.isInteger(supersedes) || supersedes <= 0)) throw new Error('supersedes_report_id 不合法');
    const reportType = String(input?.report_type || `${format}_export`).trim() || `${format}_export`;
    const contentSha = stableContentSha256({ html: String(html), format, report_type: reportType });
    const db = getDatabase();
    return db.transaction(() => {
      if (manifestId != null && !db.prepare('SELECT 1 FROM decision_run_manifests WHERE id = ?').get(manifestId)) {
        throw new Error('报告关联的 manifest 不存在');
      }
      if (supersedes != null && !db.prepare('SELECT 1 FROM report_registry WHERE id = ?').get(supersedes)) {
        throw new Error('被替代报告不存在');
      }
      if (supersedes != null) db.prepare("UPDATE report_registry SET status='superseded' WHERE id=? AND status='active'").run(supersedes);
      const result = db.prepare(`INSERT INTO report_registry
        (entity_type, entity_id, manifest_id, report_type, content_sha256, generated_by_user_id, generated_by_name, supersedes_report_id, metadata_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(entityType, entityId, manifestId, reportType, contentSha, actor.userId == null ? null : actor.userId,
          actor.name || null, supersedes, JSON.stringify({ ...(input?.metadata || {}), format }));
      return Number(result.lastInsertRowid);
    })();
  }

  list(entityType?: string, entityId?: number | string): unknown[] {
    const db = getDatabase();
    if (entityType && entityId != null) return db.prepare('SELECT * FROM report_registry WHERE entity_type=? AND entity_id=? ORDER BY id DESC').all(entityType, entityId);
    return db.prepare('SELECT * FROM report_registry ORDER BY id DESC LIMIT 200').all();
  }

  recordArtifact(reportId: number, bytes: Buffer): string {
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    const db = getDatabase(); const row = db.prepare('SELECT metadata_json FROM report_registry WHERE id=?').get(reportId) as { metadata_json: string } | undefined;
    if (!row) throw new Error('报告登记不存在，无法绑定文件工件');
    let metadata: Record<string, unknown> = {}; try { metadata = JSON.parse(row.metadata_json) as Record<string, unknown>; } catch { /* keep a safe new envelope */ }
    db.prepare('UPDATE report_registry SET metadata_json=? WHERE id=?').run(JSON.stringify({ ...metadata, artifact_sha256: sha256, artifact_bytes: bytes.length }), reportId);
    return sha256;
  }

  verifyArtifact(bytes: Buffer): Record<string, unknown> {
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    const rows = getDatabase().prepare('SELECT id, entity_type, entity_id, report_type, content_sha256, generated_at, metadata_json FROM report_registry ORDER BY id DESC').all() as Array<Record<string, unknown>>;
    const match = rows.find(row => { try { return (JSON.parse(String(row.metadata_json || '{}')) as Record<string, unknown>).artifact_sha256 === sha256; } catch { return false; } });
    return { sha256, registered: !!match, report: match ? { ...match, metadata_json: undefined } : null };
  }
}

export const reportRegistryService = new ReportRegistryService();
