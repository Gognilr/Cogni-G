/**
 * R30：建议「携证据」面的服务端装配。
 *
 * 背景：`recommendations` 的 `evidence_rules_json` / `evidence_experiences_json` /
 * `evidence_cases_json` / `evidence_fields_json` / `citations_json` 五列在交付语料上全为
 * NULL——建议侧的携证据面与 R23 修复前的批次侧一样是空的。
 *
 * 这五列此前唯一的写入方是 `v2-protocol-adapter`（把模型五段式输出里的 evidence 块落库）。
 * 本模块是**另一条来源**，语义不同且必须说清楚：
 *
 *   · 模型路径写的是「模型声称自己引用了什么」；
 *   · 本模块写的是「服务端按这条建议的目标与所属任务，检索到哪些**真实存在**的
 *     约束规则 / 专家经验 / 案例复盘 / 事实字段 / 本地知识文档」。
 *
 * 因此本模块严格遵守三条，避免变成"换个地方编造模型输出"：
 *   1. 只引用**能解析回真行**的编码（rule_code / experience_code / case_code / doc）；
 *   2. 经验与案例必须**在时间上先于**这条建议被提出——按其来源任务的业务时刻判定，
 *      不是按 `expert_experiences.created_at`（那是沉淀脚本的运行时刻，不是业务时刻）；
 *   3. 只填空列，且拒绝改写任何**来自模型调用**的建议（带 source_model_name /
 *      source_provider_id 的行）。
 *
 * 明确不做：`trust_score_breakdown_json` 是 `ml/server.py` 的 `_compute_trust_score_5d`
 * 五维计算结果，没有模型调用就没有这份明细；在 TS 侧另写一遍等于给同一个量造第二个
 * 真相源。该列保持为空，与"本包没有模型调用"这一事实一致。
 */
import type Database from 'better-sqlite3';

export class RecommendationEvidenceError extends Error {
  constructor(public readonly errorCode: string, message: string) {
    super(message);
    this.name = 'RecommendationEvidenceError';
  }
}

export interface AssembledRecommendationEvidence {
  rules: Array<{ rule_code: string; rule_summary: string }>;
  experiences: Array<{ experience_code: string; experience_summary: string }>;
  cases: Array<{ case_code: string; case_summary: string }>;
  fields: string[];
  citations: Array<{ doc: string; fragment: string }>;
}

const MAX_EXPERIENCES = 5;
const MAX_CASES = 5;
const MAX_CITATIONS = 4;
const FRAGMENT_LENGTH = 50;

interface RecommendationRow {
  id: number;
  task_id: number;
  action_target_code: string;
  action_target_name: string | null;
  goal_type: string | null;
  created_at: string;
  source_model_name: string | null;
  source_provider_id: string | null;
  evidence_rules_json: string | null;
  evidence_experiences_json: string | null;
  evidence_cases_json: string | null;
  evidence_fields_json: string | null;
  citations_json: string | null;
}

function hasTable(db: Database.Database, table: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
}

function fragmentOf(text: string): string {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, FRAGMENT_LENGTH);
}

/**
 * 这条建议实际立足的事实字段集合（E 集合）：
 *   · 目标字段本身；
 *   · 产品已声明的**质量滞后配对**里、由该目标字段驱动的质量指标（quality_lag_configs
 *     是产品自己的因果声明，不是这里现编的关联）；
 *   · 所属任务已落库的过程 / 产品 / 原料事实字段。
 */
function evidenceFields(db: Database.Database, rec: RecommendationRow): string[] {
  const fields = new Set<string>();
  if (rec.action_target_code) fields.add(rec.action_target_code);
  if (hasTable(db, 'quality_lag_configs')) {
    const paired = db.prepare(`SELECT DISTINCT quality_field_code FROM quality_lag_configs
      WHERE process_field_code=? AND enabled=1 ORDER BY quality_field_code`)
      .all(rec.action_target_code) as Array<{ quality_field_code: string }>;
    for (const row of paired) if (row.quality_field_code) fields.add(row.quality_field_code);
  }
  const sources: Array<{ table: string; column: string }> = [
    { table: 'task_process_metric_values', column: 'field_code' },
    { table: 'task_product_result_values', column: 'field_code' },
    { table: 'task_raw_material_metric_values', column: 'field_code' },
  ];
  for (const source of sources) {
    if (!hasTable(db, source.table)) continue;
    const rows = db.prepare(`SELECT DISTINCT ${source.column} AS field_code
      FROM ${source.table} WHERE task_id=? AND ${source.column} IS NOT NULL
      ORDER BY ${source.column}`).all(rec.task_id) as Array<{ field_code: string }>;
    for (const row of rows) if (row.field_code) fields.add(row.field_code);
  }
  return [...fields].sort();
}

/**
 * 约束规则：目标变量上生效的规则 + 全局规则。这两类都是**评这条建议时真的会被检查**
 * 的规则，不是"库里有什么就抄什么"——按 target_scope 精确取。
 */
function evidenceRules(
  db: Database.Database,
  rec: RecommendationRow,
): AssembledRecommendationEvidence['rules'] {
  if (!hasTable(db, 'constraint_rules')) return [];
  const rows = db.prepare(`SELECT rule_code, rule_name, rule_type, lower_bound, upper_bound, hit_action
    FROM constraint_rules
    WHERE enabled=1
      AND ((target_scope_type='metric' AND target_scope_code=?) OR target_scope_type='global')
    ORDER BY (target_scope_type='metric') DESC, rule_code`).all(rec.action_target_code) as Array<{
      rule_code: string;
      rule_name: string;
      rule_type: string;
      lower_bound: number | null;
      upper_bound: number | null;
      hit_action: string;
    }>;
  return rows.map(row => {
    const bounds = row.lower_bound != null || row.upper_bound != null
      ? `：${row.lower_bound ?? '—'} ~ ${row.upper_bound ?? '—'}`
      : '';
    return {
      rule_code: row.rule_code,
      rule_summary: `${row.rule_name}${bounds}（${row.rule_type}，命中后 ${row.hit_action}）`,
    };
  });
}

/**
 * 专家经验：只取**来源任务业务时刻早于本建议提出时刻**的经验，且经验正文确实提到
 * 本建议的目标字段。来源任务为空的（外部录入的存量经验）视为长期知识，允许引用。
 */
function evidenceExperiences(
  db: Database.Database,
  rec: RecommendationRow,
): AssembledRecommendationEvidence['experiences'] {
  if (!hasTable(db, 'expert_experiences')) return [];
  const like = `%${rec.action_target_code}%`;
  const rows = db.prepare(`SELECT e.experience_code, e.experience_title, e.experience_type,
      e.recommended_action, e.forbidden_action, t.created_at AS source_at
    FROM expert_experiences e
    LEFT JOIN analysis_tasks t ON t.id=e.source_task_id
    WHERE e.enabled=1
      AND (e.experience_body LIKE ? OR e.recommended_action LIKE ? OR e.forbidden_action LIKE ?)
      AND (e.source_task_id IS NULL OR (t.created_at IS NOT NULL AND t.created_at < ?))
    ORDER BY (e.source_task_id IS NULL) DESC, t.created_at DESC, e.experience_code
    LIMIT ${MAX_EXPERIENCES}`).all(like, like, like, rec.created_at) as Array<{
      experience_code: string;
      experience_title: string;
      experience_type: string;
      recommended_action: string;
      forbidden_action: string | null;
      source_at: string | null;
    }>;
  return rows.map(row => ({
    experience_code: row.experience_code,
    experience_summary: `${row.experience_title}（${row.experience_type}）：`
      + `${row.forbidden_action ? `禁忌 ${fragmentOf(row.forbidden_action)}` : fragmentOf(row.recommended_action)}`,
  }));
}

/**
 * 案例复盘：只取**关联任务业务时刻早于本建议**、且该任务下确有同一目标变量建议的案例。
 * 「同目标 + 更早」两个条件都能由数据复算，不靠文字相似度。
 */
function evidenceCases(
  db: Database.Database,
  rec: RecommendationRow,
): AssembledRecommendationEvidence['cases'] {
  if (!hasTable(db, 'case_reviews')) return [];
  const rows = db.prepare(`SELECT c.case_code, c.case_name, c.case_type, c.deviation_summary
    FROM case_reviews c
    JOIN analysis_tasks t ON t.id=c.linked_task_id
    WHERE c.enabled=1 AND t.created_at < ?
      AND t.task_type <> 'scale_up_deduction'
      AND EXISTS (SELECT 1 FROM recommendations r
                   WHERE r.task_id=c.linked_task_id AND r.action_target_code=?)
    ORDER BY t.created_at DESC, c.case_code
    LIMIT ${MAX_CASES}`).all(rec.created_at, rec.action_target_code) as Array<{
      case_code: string;
      case_name: string;
      case_type: string;
      deviation_summary: string | null;
    }>;
  return rows.map(row => ({
    case_code: row.case_code,
    case_summary: `${row.case_name}（${row.case_type}）：${fragmentOf(row.deviation_summary || row.case_name)}`,
  }));
}

/** 知识引用：本地知识库中 related_field_codes 覆盖到 E 集合任一字段的文档。 */
function evidenceCitations(
  db: Database.Database,
  fields: string[],
): AssembledRecommendationEvidence['citations'] {
  if (!hasTable(db, 'local_knowledge_docs') || fields.length === 0) return [];
  const rows = db.prepare(`SELECT doc_uuid, title, citation_label, content_full, related_field_codes
    FROM local_knowledge_docs ORDER BY id`).all() as Array<{
      doc_uuid: string;
      title: string;
      citation_label: string | null;
      content_full: string;
      related_field_codes: string | null;
    }>;
  const wanted = new Set(fields);
  const matched: AssembledRecommendationEvidence['citations'] = [];
  for (const row of rows) {
    const related = String(row.related_field_codes || '').split(',').map(item => item.trim()).filter(Boolean);
    if (!related.some(field => wanted.has(field))) continue;
    matched.push({
      doc: (row.citation_label || row.title).slice(0, 100),
      fragment: fragmentOf(row.content_full),
    });
    if (matched.length >= MAX_CITATIONS) break;
  }
  return matched;
}

/** 纯检索，不写库。供装配入口与门禁复算共用同一份判据。 */
export function assembleRecommendationEvidence(
  db: Database.Database,
  recommendationId: number,
): AssembledRecommendationEvidence {
  const rec = db.prepare(`SELECT id,task_id,action_target_code,action_target_name,goal_type,created_at,
      source_model_name,source_provider_id,evidence_rules_json,evidence_experiences_json,
      evidence_cases_json,evidence_fields_json,citations_json
    FROM recommendations WHERE id=?`).get(recommendationId) as RecommendationRow | undefined;
  if (!rec) throw new RecommendationEvidenceError('NOT_FOUND', `建议不存在：${recommendationId}`);
  const fields = evidenceFields(db, rec);
  return {
    rules: evidenceRules(db, rec),
    experiences: evidenceExperiences(db, rec),
    cases: evidenceCases(db, rec),
    fields,
    citations: evidenceCitations(db, fields),
  };
}

export interface AttachEvidenceResult {
  recommendation_id: number;
  rules: number;
  experiences: number;
  cases: number;
  fields: number;
  citations: number;
  written: boolean;
}

/**
 * 把检索到的证据写进这条建议的五个证据列。
 *
 * 只填空列：任何一列已有内容就整条跳过（`written:false`），绝不覆盖既有证据——
 * 模型路径写下的引用是模型的声明，不能被服务端检索结果悄悄替换掉。
 */
export function attachRecommendationEvidence(
  db: Database.Database,
  recommendationId: number,
): AttachEvidenceResult {
  const rec = db.prepare(`SELECT id,source_model_name,source_provider_id,
      evidence_rules_json,evidence_experiences_json,evidence_cases_json,evidence_fields_json,citations_json
    FROM recommendations WHERE id=?`).get(recommendationId) as RecommendationRow | undefined;
  if (!rec) throw new RecommendationEvidenceError('NOT_FOUND', `建议不存在：${recommendationId}`);
  if (rec.source_model_name || rec.source_provider_id) {
    throw new RecommendationEvidenceError(
      'MODEL_SOURCED_RECOMMENDATION',
      '该建议来自模型调用，其证据引用是模型的声明，不能由服务端检索结果覆盖',
    );
  }
  const evidence = assembleRecommendationEvidence(db, recommendationId);
  const occupied = rec.evidence_rules_json || rec.evidence_experiences_json
    || rec.evidence_cases_json || rec.evidence_fields_json || rec.citations_json;
  const counts = {
    recommendation_id: recommendationId,
    rules: evidence.rules.length,
    experiences: evidence.experiences.length,
    cases: evidence.cases.length,
    fields: evidence.fields.length,
    citations: evidence.citations.length,
  };
  if (occupied) return { ...counts, written: false };
  const json = (value: unknown[]): string | null => (value.length > 0 ? JSON.stringify(value) : null);
  db.prepare(`UPDATE recommendations
    SET evidence_rules_json=?, evidence_experiences_json=?, evidence_cases_json=?,
        evidence_fields_json=?, citations_json=?
    WHERE id=?`).run(
    json(evidence.rules), json(evidence.experiences), json(evidence.cases),
    json(evidence.fields), json(evidence.citations), recommendationId,
  );
  return { ...counts, written: true };
}
