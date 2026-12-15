import { isEconomicsEnabled } from '../shared/economics-flag';
import { economicCalcService } from './economic-calc-service';
import { getDatabase } from '../main/database';
import { goldenBatchRepository } from '../repositories/golden-batch-repository';
import { nextBusinessCode } from './business-code-service';
import { stableContentSha256, workflowService, WorkflowActor } from './workflow-service';
import { ReviewMode, resolveReviewMode, reviewModeLabel } from './review-policy-service';

export interface SopParamRow {
  field_code: string;
  field_name: string;
  target_value: number;
  unit: string | null;
  safe_range: { min: number | null; max: number | null };
  industrial_limit: { min: number | null; max: number | null };
  operation_envelope?: { p10: number | null; p90: number | null; sample_count: number; source: string };
  actions: Array<{ rule_name: string; hit_action: string }>;
}

export interface SopSection {
  heading: string;
  param_rows: SopParamRow[];
  free_text: string;
}

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function parseJson<T>(text: string, fallback: T): T {
  try { return JSON.parse(text) as T; } catch { return fallback; }
}

export class SopService {
  list(processCode?: string): unknown[] {
    const db = getDatabase();
    if (processCode) {
      return db.prepare('SELECT * FROM sop_documents WHERE process_code = ? ORDER BY updated_at DESC, created_at DESC').all(processCode);
    }
    return db.prepare('SELECT * FROM sop_documents ORDER BY updated_at DESC, created_at DESC').all();
  }

  get(id: number): unknown | null {
    return getDatabase().prepare('SELECT * FROM sop_documents WHERE id = ?').get(id) || null;
  }

  generateFromGolden(goldenTaskId: number, actor?: WorkflowActor): { sopId: number } {
    if (!Number.isSafeInteger(goldenTaskId) || goldenTaskId <= 0) throw new Error('goldenTaskId 无效');
    return getDatabase().transaction(() => this.createGoldenDraft(goldenTaskId, actor))();
  }

  private createGoldenDraft(taskId: number, actor?: WorkflowActor): { sopId: number } {
    if (!goldenBatchRepository.isGolden(taskId)) throw new Error('该任务不是启用中的黄金批次');
    const db = getDatabase();
    const task = db.prepare("SELECT id, task_code, task_name, process_code FROM analysis_tasks WHERE id = ? AND task_type <> 'scale_up_deduction'").get(taskId) as
      { id: number; task_code: string; task_name: string; process_code?: string | null } | undefined;
    if (!task) throw new Error('黄金批次任务不存在');
    const processCode = task.process_code?.trim();
    if (!processCode) throw new Error('黄金批次缺少工艺归属');
    if (isEconomicsEnabled() && economicCalcService.calcForTask(taskId).status !== 'complete') {
      throw new Error('经济输入不完整，不能以该批次生成 SOP');
    }
    const fields = this.fieldRows(taskId, processCode);
    if (!fields.length) throw new Error('没有可核对的同工艺实测值，未生成 SOP 草稿');
    const sectionsMap = new Map<string, SopParamRow[]>();
    for (const f of fields) {
      const section = f.area_name || f.node_name || '未分区参数';
      if (!sectionsMap.has(section)) sectionsMap.set(section, []);
      sectionsMap.get(section)!.push(this.buildParamRow(f, processCode));
    }
    const sections: SopSection[] = [...sectionsMap.entries()].map(([heading, rows]) => ({
      heading,
      param_rows: rows,
      free_text: '',
    }));
    const content = {
      source: { golden_task_id: task.id, task_code: task.task_code, task_name: task.task_name },
      sections,
      footer: '本 SOP 由黄金批次数据辅助生成，签发前须工艺负责人审核',
    };
    const title = `${task.task_code || ('TASK-' + task.id)} 标准作业指导书`;
    const code = nextBusinessCode('sop_documents', 'SOP');
    const r = db.prepare(`
        INSERT INTO sop_documents (code, title, process_code, golden_task_id, content_json, version, status, created_by_user_id, created_by_name, updated_at)
        VALUES (?, ?, ?, ?, ?, 1, 'draft', ?, ?, datetime('now'))
      `).run(code, title, processCode, task.id, JSON.stringify(content), actor?.userId == null ? null : actor.userId, actor?.name || null);
    return { sopId: Number(r.lastInsertRowid) };
  }

  updateSop(id: number, contentJson: unknown, actor?: WorkflowActor): { id: number; version: number } {
    const sopId = parseInt(String(id), 10);
    const row = getDatabase().prepare('SELECT status, version FROM sop_documents WHERE id = ?').get(sopId) as { status: string; version: number } | undefined;
    if (!row) throw new Error('SOP 不存在');
    if (row.status !== 'draft') throw new Error('仅草稿 SOP 可修改；已签发版本请创建修订版');
    const text = typeof contentJson === 'string' ? contentJson : JSON.stringify(contentJson);
    const version = Number(row.version || 1) + 1;
    getDatabase().prepare(`UPDATE sop_documents
      SET content_json=?, version=?, created_by_user_id=COALESCE(created_by_user_id, ?), created_by_name=COALESCE(created_by_name, ?), updated_at=datetime('now')
      WHERE id=?`).run(text, version, actor?.userId == null ? null : actor.userId, actor?.name || null, sopId);
    return { id: sopId, version };
  }

  /**
   * 已签发的 SOP 是不可变事实。修订不是覆写，而是从已签发版本复制出一份新草稿；
   * `parent_sop_id` 保留版本谱系，`version` 沿用既有的显示版本号规则。
   */
  createRevision(id: number, actor?: WorkflowActor): { sopId: number; version: number; parentSopId: number } {
    const sourceId = parseInt(String(id), 10);
    if (!Number.isFinite(sourceId) || sourceId <= 0) throw new Error('SOP id 无效');
    const db = getDatabase();
    const source = db.prepare(`
      SELECT id, title, process_code, golden_task_id, content_json, version, status
        FROM sop_documents WHERE id = ?
    `).get(sourceId) as {
      id: number; title: string; process_code: string; golden_task_id: number | null;
      content_json: string; version: number; status: string;
    } | undefined;
    if (!source) throw new Error('SOP 不存在');
    if (source.status !== 'issued') throw new Error('只能从已签发 SOP 创建修订版');
    const revisionVersion = Number(source.version || 1) + 1;
    const result = db.transaction(() => {
      const code = nextBusinessCode('sop_documents', 'SOP');
      const insert = db.prepare(`
        INSERT INTO sop_documents
          (code, title, process_code, golden_task_id, content_json, version, status, parent_sop_id, created_by_user_id, created_by_name, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, datetime('now'))
      `).run(code, source.title, source.process_code, source.golden_task_id, source.content_json, revisionVersion, source.id,
        actor?.userId == null ? null : actor.userId, actor?.name || null);
      const sopId = Number(insert.lastInsertRowid);
      workflowService.transition({
        entityType: 'sop_document', entityId: sopId, action: 'create_revision',
        fromStatus: 'issued', toStatus: 'draft',
        actor: actor || { name: 'system', role: 'system' },
        note: `从 SOP #${source.id} 创建修订草稿`,
        content: { source_sop_id: source.id, content_json: source.content_json, revision_version: revisionVersion },
        update: () => { /* INSERT 已在同一外层 transaction 中完成；此处仅写入审计动作。 */ },
      });
      return { sopId, version: revisionVersion, parentSopId: source.id };
    })();
    return result;
  }

  issue(id: number, actor?: WorkflowActor): { id: number; status: string; contentSha256: string } {
    const sopId = parseInt(String(id), 10);
    if (!Number.isFinite(sopId) || sopId <= 0) throw new Error('SOP id 无效');
    const db = getDatabase();
    const row = db.prepare(`
      SELECT id, code, title, process_code, golden_task_id, content_json, version, status, parent_sop_id, created_by_user_id
        FROM sop_documents WHERE id = ?
    `).get(sopId) as {
      id: number; code: string | null; title: string; process_code: string; golden_task_id: number | null;
      content_json: string; version: number; status: string; parent_sop_id: number | null; created_by_user_id: number | null;
    } | undefined;
    if (!row) throw new Error('SOP 不存在');
    if (row.status !== 'draft') throw new Error('仅草稿 SOP 可签发；已签发版本不可重复签发');
    const content = {
      id: row.id, code: row.code, title: row.title, process_code: row.process_code,
      golden_task_id: row.golden_task_id, version: row.version, parent_sop_id: row.parent_sop_id,
      content_json: parseJson<unknown>(row.content_json, row.content_json),
    };
    const contentSha256 = stableContentSha256(content);
    const actualActor = actor || { name: 'system', role: 'system' };
    const reviewMode = resolveReviewMode('sop', row.created_by_user_id, actualActor);
    workflowService.transition({
      entityType: 'sop_document', entityId: sopId, action: 'issue',
      fromStatus: 'draft', toStatus: 'issued', actor: actualActor, content,
      update: (tx) => {
        const result = tx.prepare(`
          UPDATE sop_documents
             SET status = 'issued', issued_by_user_id = ?, issued_by_name = ?, issued_at = datetime('now'),
                 content_sha256 = ?, review_mode = ?, updated_at = datetime('now')
           WHERE id = ? AND status = 'draft'
        `).run(actualActor.userId == null ? null : actualActor.userId, actualActor.name, contentSha256, reviewMode, sopId);
        if (result.changes !== 1) throw new Error('SOP 状态已被并发修改');
      },
    });
    return { id: sopId, status: 'issued', contentSha256 };
  }

  buildHtml(id: number, lang = 'zh'): string {
    const en = lang === 'en';
    const L = (zh: string, english: string) => en ? english : zh;
    const row = this.get(id) as { title: string; content_json: string; version: number; status: string; review_mode: ReviewMode | null } | null;
    if (!row) throw new Error('SOP 不存在');
    const content = parseJson<{ sections?: SopSection[]; footer?: string }>(row.content_json, { sections: [] });
    const title = row.title;
    const sections = (content.sections || []).map(sec => {
      const rows = (sec.param_rows || []).map(p => `
        <tr><td>${esc(p.field_code)}</td><td>${esc(p.field_name)}</td><td class="num">${esc(p.target_value)}</td><td>${esc(p.unit || '-')}</td>
        <td>${esc(this.rangeText(p.safe_range))}</td><td>${esc(this.rangeText(p.industrial_limit))}</td><td>${esc(this.envelopeText(p.operation_envelope))}</td>
        <td>${esc((p.actions || []).map(a => `${a.rule_name}:${a.hit_action}`).join(en ? '; ' : '；') || L('未设定', 'Not set'))}</td></tr>`).join('');
      return `<h2>${esc(sec.heading)}</h2><table><tr><th>${L('字段编码', 'Field code')}</th><th>${L('字段名', 'Field name')}</th><th>${L('目标值', 'Target')}</th><th>${L('单位', 'Unit')}</th><th>${L('控制区间', 'Control range')}</th><th>${L('安全红线', 'Safety limit')}</th><th>${L('操作包络带', 'Operating envelope')}</th><th>${L('越限处置', 'Out-of-limit action')}</th></tr>${rows || `<tr><td colspan="8">${L('无参数行', 'No parameter rows')}</td></tr>`}</table>${sec.free_text ? `<p>${esc(sec.free_text)}</p>` : ''}`;
    }).join('');
    return `<!doctype html><html lang="${en ? 'en' : 'zh'}"><head><meta charset="utf-8"><title>${esc(title)}</title>
      <style>body{font-family:Arial,"Microsoft YaHei",sans-serif;color:#111827;line-height:1.5}
      h1{font-size:22px}h2{font-size:16px;margin-top:20px}table{width:100%;border-collapse:collapse;margin-top:8px}
      th,td{border:1px solid #d1d5db;padding:6px 8px;text-align:left}.num{font-variant-numeric:tabular-nums}
      .note{color:#6b7280;font-size:12px;margin-top:24px}</style></head><body>
      <h1>${esc(title)}</h1><p>${L('版本', 'Version')}: ${Number(row.version || 1)}　${L('状态', 'Status')}: ${esc(row.status)}　${L('复核', 'Review')}: ${esc(reviewModeLabel(row.review_mode, lang))}</p>
      ${sections || `<p>${L('暂无正文。', 'No content.')}</p>`}
      <p class="note">${esc(content.footer || L('本 SOP 由黄金批次数据辅助生成，签发前须工艺负责人审核', 'This SOP is generated with golden-batch data assistance and requires process-owner review before issue.'))}</p>
      </body></html>`;
  }

  private fieldRows(taskId: number, processCode: string): Array<{ field_code: string; field_name: string; unit: string | null; v: number; area_name: string | null; node_name: string | null }> {
    return getDatabase().prepare(`
      WITH values_union AS (
        SELECT field_code, field_name, unit, actual_value AS v FROM task_process_metric_values
         WHERE task_id = ? AND actual_value IS NOT NULL
        UNION ALL
        SELECT field_code, field_name, unit, value_number AS v FROM task_raw_material_metric_values
         WHERE task_id = ? AND value_number IS NOT NULL
        UNION ALL
        SELECT field_code, field_name, unit, actual_value_number AS v FROM task_product_result_values
         WHERE task_id = ? AND actual_value_number IS NOT NULL
      )
      SELECT vu.field_code,
             COALESCE(fd.field_name, vu.field_name, vu.field_code) AS field_name,
             COALESCE(fd.unit, vu.unit) AS unit,
             vu.v,
             COALESCE(area.display_name, area.node_code) AS area_name,
             COALESCE(node.display_name, node.node_code) AS node_name
        FROM values_union vu
        JOIN field_dictionary fd ON fd.field_code = vu.field_code AND fd.process_code = ?
        LEFT JOIN cp_graph_node_metrics nm ON nm.field_code = vu.field_code
        LEFT JOIN cp_graph_nodes node ON node.node_id = nm.node_id AND node.process_code=fd.process_code
        LEFT JOIN cp_graph_nodes area ON area.node_code = node.parent_area_code AND area.process_code=fd.process_code
       WHERE typeof(vu.v) IN ('integer','real') AND abs(vu.v) <= 1.7976931348623157e308
         AND trim(COALESCE(vu.unit,''))=trim(COALESCE(fd.unit,''))
       ORDER BY area_name, node_name, vu.field_code
    `).all(taskId, taskId, taskId, processCode) as Array<{ field_code: string; field_name: string; unit: string | null; v: number; area_name: string | null; node_name: string | null }>;
  }

  private buildParamRow(f: { field_code: string; field_name: string; unit: string | null; v: number }, processCode: string): SopParamRow {
    const db = getDatabase();
    const dict = db.prepare('SELECT safe_range_min, safe_range_max FROM field_dictionary WHERE field_code = ?').get(f.field_code) as { safe_range_min: number | null; safe_range_max: number | null } | undefined;
    const limit = db.prepare("SELECT min_value, max_value FROM industrial_limits WHERE param_code = ? AND COALESCE(enabled, 1) = 1 AND trim(COALESCE(unit,''))=?").get(f.field_code,f.unit?.trim() || '') as { min_value: number | null; max_value: number | null } | undefined;
    const rules = db.prepare(`
      SELECT rule_name, hit_action
        FROM constraint_rules
       WHERE enabled = 1
         AND (
           (target_scope_type = 'field' AND target_scope_code = ?)
           OR (target_scope_type = 'global' AND target_scope_code = '*')
         )
       ORDER BY CASE WHEN target_scope_code = ? THEN 0 ELSE 1 END, priority_level DESC, id ASC LIMIT 5
    `).all(f.field_code, f.field_code) as Array<{ rule_name: string; hit_action: string }>;
    return {
      field_code: f.field_code,
      field_name: f.field_name,
      target_value: Number(f.v),
      unit: f.unit,
      safe_range: { min: dict?.safe_range_min ?? null, max: dict?.safe_range_max ?? null },
      industrial_limit: { min: limit?.min_value ?? null, max: limit?.max_value ?? null },
      operation_envelope: this.operationEnvelope(processCode, f.field_code, f.unit),
      actions: rules,
    };
  }

  private operationEnvelope(processCode: string, fieldCode: string, unit: string | null): { p10: number | null; p90: number | null; sample_count: number; source: string } {
    const db = getDatabase();
    const rows = db.prepare(`
      WITH ranked_a_events AS (
        SELECT
          t.id,
          t.production_batch_id,
          ROW_NUMBER() OVER (
            PARTITION BY t.production_batch_id
            ORDER BY MAX(COALESCE(f.feedback_time, f.created_at)) DESC, MAX(f.id) DESC, t.id DESC
          ) AS batch_rank
          FROM analysis_tasks t
          JOIN execution_feedbacks f ON f.task_id = t.id
         WHERE t.process_code = ?
           AND f.sample_class = 'A'
           AND t.task_type <> 'scale_up_deduction'
           AND t.production_batch_id IS NOT NULL
         GROUP BY t.id, t.production_batch_id
      ),
      a_tasks AS (
        SELECT id, production_batch_id
        FROM ranked_a_events
        WHERE batch_rank = 1
      ),
      values_union AS (
        SELECT a.production_batch_id, p.actual_value AS v
        FROM task_process_metric_values p
        JOIN a_tasks a ON a.id = p.task_id
        WHERE p.field_code = ? AND typeof(p.actual_value) IN ('integer','real') AND trim(COALESCE(p.unit,''))=?
        UNION ALL
        SELECT a.production_batch_id, r.value_number AS v
        FROM task_raw_material_metric_values r
        JOIN a_tasks a ON a.id = r.task_id
        WHERE r.field_code = ? AND typeof(r.value_number) IN ('integer','real') AND trim(COALESCE(r.unit,''))=?
        UNION ALL
        SELECT a.production_batch_id, q.actual_value_number AS v
        FROM task_product_result_values q
        JOIN a_tasks a ON a.id = q.task_id
        WHERE q.field_code = ? AND typeof(q.actual_value_number) IN ('integer','real') AND trim(COALESCE(q.unit,''))=?
      ),
      batch_values AS (
        SELECT production_batch_id, AVG(v) AS v
        FROM values_union
        GROUP BY production_batch_id
      )
      SELECT v FROM batch_values ORDER BY v
    `).all(processCode, fieldCode, unit?.trim() || '', fieldCode, unit?.trim() || '', fieldCode, unit?.trim() || '') as Array<{ v: number }>;
    const values = rows.map(r => r.v).filter(v => Number.isFinite(v)).sort((a, b) => a - b);
    if (values.length < 3) {
      return {
        p10: null,
        p90: null,
        sample_count: values.length,
        source: '独立生产批次 A 类反馈不足',
      };
    }
    return {
      p10: this.percentile(values, 0.1),
      p90: this.percentile(values, 0.9),
      sample_count: values.length,
      source: '同工艺 A 类执行反馈（按生产批次去重）',
    };
  }

  private percentile(values: number[], p: number): number {
    const idx = (values.length - 1) * p;
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    const w = idx - lo;
    const v = values[lo] * (1 - w) + values[hi] * w;
    return Math.round(v * 1000000) / 1000000;
  }

  private rangeText(r: { min: number | null; max: number | null }): string {
    if (r.min == null && r.max == null) return '未设定';
    return `${r.min == null ? '-∞' : r.min} ~ ${r.max == null ? '+∞' : r.max}`;
  }

  private envelopeText(e?: { p10: number | null; p90: number | null; sample_count: number; source: string }): string {
    if (!e || e.p10 == null || e.p90 == null) return e ? `${e.source}（n=${e.sample_count}）` : '未计算';
    return `P10 ${e.p10} ~ P90 ${e.p90}（n=${e.sample_count}）`;
  }
}

export const sopService = new SopService();
