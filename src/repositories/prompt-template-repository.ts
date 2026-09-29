import { getDatabase } from '../main/database';
import { PromptTemplate, PromptTemplateVersion, PromptTemplateUsage, RenderedPromptMetadata } from '../shared/types';
import { TaskType, CallStatus } from '../shared/enums';
import { v4 as uuidv4 } from 'uuid';
import crypto from 'crypto';

export class PromptTemplateRepository {
  listPromptTemplates(params?: { task_type?: TaskType; model_type?: string }): PromptTemplate[] {
    const db = getDatabase();
    const conditions: string[] = [];
    const values: unknown[] = [];
    if (params?.task_type) { conditions.push('task_type = ?'); values.push(params.task_type); }
    if (params?.model_type) { conditions.push('model_type = ?'); values.push(params.model_type); }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    return db.prepare(`SELECT * FROM prompt_templates ${whereClause} ORDER BY is_default DESC, template_name ASC`).all(...values) as PromptTemplate[];
  }

  getPromptTemplateDetail(templateCode: string): PromptTemplate | null {
    const db = getDatabase();
    return (db.prepare('SELECT * FROM prompt_templates WHERE template_code = ?').get(templateCode) as PromptTemplate) || null;
  }

  createPromptTemplate(data: Omit<PromptTemplate, 'id' | 'created_at' | 'updated_at'>): PromptTemplate {
    const db = getDatabase();
    const now = new Date().toISOString();
    const result = db.prepare(`
      INSERT OR IGNORE INTO prompt_templates (template_code, template_name, task_type, model_type, is_default, active_version_no, enabled, description, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(data.template_code, data.template_name, data.task_type, data.model_type || null,
      data.is_default ? 1 : 0, data.active_version_no, data.enabled ? 1 : 0, data.description || null, now, now);
    return db.prepare('SELECT * FROM prompt_templates WHERE id = ?').get(result.lastInsertRowid) as PromptTemplate;
  }

  updatePromptTemplateActiveVersion(templateCode: string, versionNo: string): PromptTemplate | null {
    const db = getDatabase();
    const now = new Date().toISOString();
    db.prepare('UPDATE prompt_templates SET active_version_no = ?, updated_at = ? WHERE template_code = ?').run(versionNo, now, templateCode);
    return this.getPromptTemplateDetail(templateCode);
  }

  getActiveTemplate(taskType: TaskType, modelType?: string): PromptTemplate | null {
    const db = getDatabase();
    const row = db.prepare(
      'SELECT * FROM prompt_templates WHERE task_type = ? AND enabled = 1 AND (model_type = ? OR model_type IS NULL) ORDER BY is_default DESC LIMIT 1'
    ).get(taskType, modelType || null) as PromptTemplate | undefined;
    return row || null;
  }

  listPromptTemplateVersions(templateCode: string): PromptTemplateVersion[] {
    const db = getDatabase();
    return db.prepare(
      'SELECT * FROM prompt_template_versions WHERE template_code = ? ORDER BY created_at DESC'
    ).all(templateCode) as PromptTemplateVersion[];
  }

  getPromptTemplateVersionDetail(templateCode: string, versionNo: string): PromptTemplateVersion | null {
    const db = getDatabase();
    return (db.prepare(
      'SELECT * FROM prompt_template_versions WHERE template_code = ? AND version_no = ?'
    ).get(templateCode, versionNo) as PromptTemplateVersion) || null;
  }

  isSeedVersion(templateCode: string, versionNo: string): boolean {
    const version = this.getPromptTemplateVersionDetail(templateCode, versionNo);
    return version ? version.is_system_seed : false;
  }

  /**
   * P5-1：按模板版本聚合胜率统计。
   * 返回每个版本的：调用数（生成建议数）/ 采纳率（adopted/partial 算采纳）/ 平均聚合置信度。
   * n<10 时 win_rate/avg_confidence 返回 null（小样本保护，防误导）。
   */
  getVersionWinRates(templateCode: string): Array<{
    version_no: string;
    call_count: number;
    win_rate: number | null;
    avg_confidence: number | null;
  }> {
    const db = getDatabase();
    const rows = db.prepare(`
      SELECT
        r.template_version_id                                                AS version_no,
        COUNT(*)                                                             AS call_count,
        SUM(CASE WHEN r.expert_decision_status IN ('adopted','partial') THEN 1 ELSE 0 END) AS adopted_count,
        AVG(r.aggregated_confidence)                                        AS avg_agg_conf
      FROM recommendations r
      WHERE r.template_version_id IS NOT NULL
        AND r.template_version_id IN (
          SELECT version_no FROM prompt_template_versions WHERE template_code = ?
        )
      GROUP BY r.template_version_id
    `).all(templateCode) as Array<{
      version_no: string; call_count: number; adopted_count: number; avg_agg_conf: number | null;
    }>;
    return rows.map(row => ({
      version_no: row.version_no,
      call_count: row.call_count,
      win_rate: row.call_count >= 10 ? Math.round(row.adopted_count / row.call_count * 1000) / 10 : null,
      avg_confidence: (row.call_count >= 10 && row.avg_agg_conf != null)
        ? Math.round(row.avg_agg_conf * 1000) / 10 : null,
    }));
  }

  canDeleteVersion(templateCode: string, versionNo: string): boolean {
    return !this.isSeedVersion(templateCode, versionNo);
  }

  deleteVersion(templateCode: string, versionNo: string): boolean {
    if (!this.canDeleteVersion(templateCode, versionNo)) return false;
    const db = getDatabase();
    db.prepare('DELETE FROM prompt_template_versions WHERE template_code = ? AND version_no = ?').run(templateCode, versionNo);
    return true;
  }

  createPromptTemplateVersion(data: {
    template_code: string;
    role_prompt: string;
    task_prompt: string;
    data_prompt: string;
    reasoning_prompt: string;
    output_prompt: string;
    extra_prompt?: string;
    version_note?: string;
    created_by: string;
    source_version_no?: string;
  }): PromptTemplateVersion {
    const db = getDatabase();
    const now = new Date().toISOString();

    const versions = this.listPromptTemplateVersions(data.template_code);
    const maxVersion = versions.reduce((max, v) => {
      const num = parseInt(v.version_no.replace('v', ''), 10);
      return num > max ? num : max;
    }, 0);
    const newVersionNo = `v${maxVersion + 1}`;

    const isSystemSeed = false;

    const result = db.prepare(`
      INSERT INTO prompt_template_versions (template_code, version_no, role_prompt, task_prompt, data_prompt,
        reasoning_prompt, output_prompt, extra_prompt, version_note, created_by, created_at,
        is_system_seed, source_version_no, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      data.template_code, newVersionNo, data.role_prompt, data.task_prompt, data.data_prompt,
      data.reasoning_prompt, data.output_prompt, data.extra_prompt || null,
      data.version_note || null, data.created_by, now,
      isSystemSeed ? 1 : 0, data.source_version_no || null, now
    );
    return db.prepare('SELECT * FROM prompt_template_versions WHERE id = ?').get(result.lastInsertRowid) as PromptTemplateVersion;
  }

  activatePromptTemplateVersion(templateCode: string, versionNo: string): PromptTemplate | null {
    const version = this.getPromptTemplateVersionDetail(templateCode, versionNo);
    if (!version) return null;
    return this.updatePromptTemplateActiveVersion(templateCode, versionNo);
  }

  rollbackPromptTemplateVersion(templateCode: string, targetVersionNo: string): PromptTemplate | null {
    return this.activatePromptTemplateVersion(templateCode, targetVersionNo);
  }

  createSeedVersion(data: {
    template_code: string;
    template_name: string;
    task_type: TaskType;
    model_type?: string;
    description?: string;
    role_prompt: string;
    task_prompt: string;
    data_prompt: string;
    reasoning_prompt: string;
    output_prompt: string;
    extra_prompt?: string;
    /** V6.8 S1-9：出厂版本号标记（「出厂版本 rN」）；缺省为历史首版说明。 */
    version_note?: string;
  }): { template: PromptTemplate; version: PromptTemplateVersion } {
    const db = getDatabase();
    const now = new Date().toISOString();

    const template = this.createPromptTemplate({
      template_code: data.template_code,
      template_name: data.template_name,
      task_type: data.task_type,
      model_type: data.model_type || null,
      is_default: true,
      active_version_no: 'v1',
      enabled: true,
      description: data.description || null,
    });

    const versionResult = db.prepare(`
      INSERT INTO prompt_template_versions (template_code, version_no, role_prompt, task_prompt, data_prompt,
        reasoning_prompt, output_prompt, extra_prompt, version_note, created_by, created_at,
        is_system_seed, source_version_no, updated_at)
      VALUES (?, 'v1', ?, ?, ?, ?, ?, ?, ?, 'system', ?, 1, NULL, ?)
    `).run(
      data.template_code, data.role_prompt, data.task_prompt, data.data_prompt,
      data.reasoning_prompt, data.output_prompt, data.extra_prompt || null,
      data.version_note || '系统默认首版模板', now, now
    );

    const version = db.prepare('SELECT * FROM prompt_template_versions WHERE id = ?').get(versionResult.lastInsertRowid) as PromptTemplateVersion;
    return { template, version };
  }

  recordPromptTemplateUsage(params: {
    task_id: number;
    request_id: string;
    template_code: string;
    template_version_no: string;
    model_type?: string;
    schema_version: string;
    rendered_prompt_hash: string;
    request_payload_summary?: string;
    response_payload_summary?: string;
    call_status: CallStatus;
  }): PromptTemplateUsage {
    const db = getDatabase();
    const now = new Date().toISOString();
    const result = db.prepare(`
      INSERT INTO prompt_template_usages (task_id, request_id, template_code, template_version_no,
        model_type, schema_version, rendered_prompt_hash, request_payload_summary,
        response_payload_summary, call_status, called_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      params.task_id, params.request_id, params.template_code, params.template_version_no,
      params.model_type || null, params.schema_version, params.rendered_prompt_hash,
      params.request_payload_summary || null, params.response_payload_summary || null,
      params.call_status, now
    );
    return db.prepare('SELECT * FROM prompt_template_usages WHERE id = ?').get(result.lastInsertRowid) as PromptTemplateUsage;
  }

  getPromptTemplateUsageByTask(taskId: number): PromptTemplateUsage[] {
    const db = getDatabase();
    return db.prepare(
      'SELECT * FROM prompt_template_usages WHERE task_id = ? ORDER BY called_at DESC'
    ).all(taskId) as PromptTemplateUsage[];
  }

  computeRenderedPromptHash(text: string): string {
    return `sha256:${crypto.createHash('sha256').update(text).digest('hex').slice(0, 16)}`;
  }

  buildRenderedPromptMetadata(params: {
    template_code: string;
    template_version_no: string;
    task_type: TaskType;
    model_type?: string;
  }): RenderedPromptMetadata {
    return {
      template_code: params.template_code,
      template_version_no: params.template_version_no,
      task_type: params.task_type,
      model_type: params.model_type || null,
      rendered_at: new Date().toISOString(),
    };
  }
}

export const promptTemplateRepository = new PromptTemplateRepository();