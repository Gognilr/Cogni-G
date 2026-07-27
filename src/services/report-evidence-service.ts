import { getDatabase } from '../main/database';
import { stableContentSha256 } from './workflow-service';

type Row = Record<string, unknown>;

function esc(value: unknown): string {
  return String(value ?? '—').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function json(value: unknown): Record<string, unknown> {
  try { return typeof value === 'string' ? JSON.parse(value) as Record<string, unknown> : (value as Record<string, unknown>) || {}; } catch { return {}; }
}
function optionalGet(sql: string, ...params: unknown[]): Row | undefined {
  try { return getDatabase().prepare(sql).get(...params) as Row | undefined; } catch { return undefined; }
}
function optionalAll(sql: string, ...params: unknown[]): Row[] {
  try { return getDatabase().prepare(sql).all(...params) as Row[]; } catch { return []; }
}

/** G4r：正式任务报告的本地证据页。它陈述已登记事实，缺失即明确标为未知，绝不把工程测试冒充生产证据。 */
export class ReportEvidenceService {
  buildTaskAppendix(taskId: number, locale: 'zh' | 'en'): { html: string; evidence_sha256: string; evidence: Record<string, unknown> } {
    const db = getDatabase();
    const task = db.prepare('SELECT id, task_code FROM analysis_tasks WHERE id=?').get(taskId) as Row | undefined;
    if (!task) throw new Error('报告任务不存在');
    const manifest = optionalGet(`SELECT m.*, s.payload_sha256 AS snapshot_payload_sha256, s.payload_json, s.encryption_mode
      FROM decision_run_manifests m LEFT JOIN decision_run_snapshots s ON s.manifest_id=m.id
      WHERE m.task_id=? ORDER BY m.created_at DESC, m.id DESC LIMIT 1`, taskId);
    const files = optionalAll(`SELECT DISTINCT l.source_file_sha256 AS sha256, l.source_system, l.import_batch_id,
        b.file_name, b.imported_by, b.source_declared_by, b.source_declared_at
      FROM data_lineage_records l LEFT JOIN historian_import_batches b ON b.batch_id=l.import_batch_id
      WHERE l.source_file_sha256 IS NOT NULL AND (
        (l.entity_type='task' AND l.entity_id=?) OR
        l.id IN (SELECT lineage_id FROM data_usage_links WHERE consumer_type='task' AND consumer_id=?)
      ) ORDER BY l.source_file_sha256`, String(taskId), String(taskId));
    const evidenceSnapshot = optionalGet(`SELECT evidence_status, data_grade, model_status, ood_status, rule_status, safety_status, economic_status, created_at
      FROM production_evidence_snapshots WHERE task_id=? ORDER BY created_at DESC LIMIT 1`, taskId);
    const decision = optionalGet('SELECT snapshot_id, raw_input_hash, created_at FROM decision_snapshots WHERE task_id=? ORDER BY created_at DESC, id DESC LIMIT 1', taskId);
    const modelVersion = manifest?.model_version == null ? null : String(manifest.model_version);
    const qualification = modelVersion ? optionalGet(`SELECT r.model_version, r.status AS registry_status, q.qualification_status, q.engineering_complete, q.evidence_complete
      FROM ml_model_registry r LEFT JOIN model_qualifications q ON q.model_registry_id=r.id
      WHERE r.model_version=? ORDER BY q.updated_at DESC, q.rowid DESC LIMIT 1`, modelVersion) : undefined;
    const settings = manifest ? json(manifest.settings_json) : {};
    const evidence = {
      schema: 'gongzhice-report-evidence-v1', task_id: taskId, task_code: task.task_code,
      files: files.map(row => ({ sha256: row.sha256, source_system: row.source_system, import_batch_id: row.import_batch_id, file_name: row.file_name,
        imported_by: row.imported_by, source_declared_by: row.source_declared_by, source_declared_at: row.source_declared_at })),
      model: qualification ? { model_version: qualification.model_version, registry_status: qualification.registry_status,
        qualification_status: qualification.qualification_status, engineering_complete: qualification.engineering_complete, evidence_complete: qualification.evidence_complete }
        : { model_version: modelVersion, qualification_status: null },
      rules: { rule_set_sha256: manifest?.rule_set_sha256 ?? null, configuration_version: settings.config_version ?? null },
      snapshots: { manifest_sha256: manifest?.manifest_sha256 ?? null, run_snapshot_sha256: manifest?.snapshot_payload_sha256 ?? null,
        decision_snapshot_id: decision?.snapshot_id ?? null, decision_input_sha256: decision?.raw_input_hash ?? null },
      evidence_gate: evidenceSnapshot || null,
    };
    const evidenceSha = stableContentSha256(evidence);
    const zh = locale !== 'en'; const T = (a: string, b: string): string => zh ? a : b;
    const fileRows = files.length ? files.map(f => `<tr><td class="mono">${esc(f.sha256)}</td><td>${esc(f.file_name)}</td><td>${esc(f.source_system)}</td><td>${esc(f.import_batch_id)}</td></tr>`).join('')
      : `<tr><td colspan="4">${T('未找到可关联的源文件哈希；这表示本报告不能据此证明外部来源。', 'No linked source-file hash was found; this report does not prove external provenance.')}</td></tr>`;
    const q = qualification || {};
    const html = `<section class="report-evidence-page" style="break-before:page;page-break-before:always;margin-top:24px">
<h2>${T('报告证据页', 'Report Evidence Appendix')}</h2>
<p>${T('本页是本机登记证据的摘要：文件哈希证明文件字节未变，不能单独证明其业务来源；工程能力完成不等于真实生产证据完成。', 'This page summarizes locally registered evidence. A file hash proves unchanged bytes, not business provenance; engineering completion is not production evidence completion.')}</p>
<h3>${T('一、源文件 SHA-256 清单', '1. Source-file SHA-256')}</h3><table><thead><tr><th>SHA-256</th><th>${T('文件名','File')}</th><th>${T('来源系统','Source')}</th><th>${T('导入批次','Import batch')}</th></tr></thead><tbody>${fileRows}</tbody></table>
<h3>${T('二、模型版本与资格', '2. Model version and qualification')}</h3><table><tbody><tr><th>${T('模型版本','Model version')}</th><td>${esc(q.model_version || modelVersion)}</td><th>${T('注册状态','Registry status')}</th><td>${esc(q.registry_status)}</td></tr><tr><th>${T('资格状态','Qualification')}</th><td>${esc(q.qualification_status)}</td><th>${T('证据完成','Evidence complete')}</th><td>${q.evidence_complete === 1 ? T('是','Yes') : q.evidence_complete === 0 ? T('否','No') : T('未知','Unknown')}</td></tr></tbody></table>
<h3>${T('三、规则、配置与快照', '3. Rules, configuration and snapshots')}</h3><table><tbody><tr><th>${T('规则集 SHA-256','Rule-set SHA-256')}</th><td class="mono">${esc(manifest?.rule_set_sha256)}</td></tr><tr><th>${T('配置版本','Configuration version')}</th><td>${esc(settings.config_version)}</td></tr><tr><th>${T('运行清单 SHA-256','Run-manifest SHA-256')}</th><td class="mono">${esc(manifest?.manifest_sha256)}</td></tr><tr><th>${T('运行快照 SHA-256','Run-snapshot SHA-256')}</th><td class="mono">${esc(manifest?.snapshot_payload_sha256)}</td></tr><tr><th>${T('决策输入 SHA-256','Decision-input SHA-256')}</th><td class="mono">${esc(decision?.raw_input_hash)}</td></tr></tbody></table>
<p class="mono">${T('证据页摘要 SHA-256：','Evidence appendix SHA-256: ')}${esc(evidenceSha)}</p></section>`;
    return { html, evidence_sha256: evidenceSha, evidence };
  }
}
export const reportEvidenceService = new ReportEvidenceService();
