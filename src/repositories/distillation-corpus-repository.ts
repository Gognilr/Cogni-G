/**
 * distillation-corpus-repository.ts — T4 distillation_corpus 数据访问层
 *
 * Phase 8 Stage 0 · GD-4：反哺语料超集
 *
 * 一张表服务四种下游：RAG 规则蒸馏 / Few-Shot 范例银行 / SFT 监督微调 / DPO 偏好优化。
 * 从第一天全保真采集，将来微调零字段缺失。
 *
 * contains_raw_check：系统自动扫描疑似原始敏感词（应为 0；> 0 需人工复核才可入训练集）。
 * Q163：库内 validated/by/at 仅保留历史人工复核，返回的 validated 为当前可用资格。
 * rule_vector_id = corpus_uuid，指向 Python 向量库（向量与明文分离）。
 */
import crypto from 'crypto';
import { getDatabase } from '../main/database';
import { contentSha256 } from '../shared/contracts/canonical-hash';

export interface CorpusEntry {
  id: number;
  corpus_uuid: string;
  task_id: number | null;
  snapshot_id: string | null;
  outbound_approval_uuid: string | null;
  usable_for_rag: number;
  usable_for_fewshot: number;
  usable_for_sft: number;
  usable_for_dpo: number;
  system_prompt: string | null;
  desensitized_prompt: string | null;
  logic_skeleton: string | null;
  cloud_response_full: string | null;
  cloud_cot: string | null;
  candidate_a: string | null;
  candidate_b: string | null;
  preferred_label: string | null;
  preference_reason: string | null;
  preference_judge: string | null;
  distilled_rule: string | null;
  rule_vector_id: string | null;
  rule_category: string | null;
  fewshot_question: string | null;
  fewshot_answer: string | null;
  fewshot_task_type: string | null;
  cloud_model_id: string | null;
  cloud_model_version: string | null;
  local_model_id: string | null;
  local_model_version: string | null;
  prompt_template_code: string | null;
  prompt_version_no: number | null;
  desens_state: string;
  contains_raw_check: number;
  quality_score: number | null;
  quality_scored_at: string | null;
  validated: number;
  validated_by: string | null;
  validated_at: string | null;
  task_type: string | null;
  /** P3-1：调用阶段标记。single=单段；diagnosis=两段式诊断段；solution=两段式开方段。 */
  call_stage: string | null;
  /** P5-2：源任务过程参数归一化余弦向量 JSON，入库时计算存储，检索时用余弦相似度匹配。NULL=旧条目，回退排序策略。 */
  feature_vector_json: string | null;
  created_at: string;
}

export interface CreateCorpusParams {
  task_id?: number;
  snapshot_id?: string;
  outbound_approval_uuid?: string;
  usable_for_rag?: boolean;
  usable_for_fewshot?: boolean;
  usable_for_sft?: boolean;
  usable_for_dpo?: boolean;
  system_prompt?: string;
  desensitized_prompt?: string;
  logic_skeleton?: string;
  cloud_response_full?: string;
  cloud_cot?: string;
  candidate_a?: string;
  candidate_b?: string;
  preferred_label?: 'a' | 'b';
  preference_reason?: string;
  preference_judge?: string;
  distilled_rule?: string;
  rule_category?: string;
  fewshot_question?: string;
  fewshot_answer?: string;
  fewshot_task_type?: string;
  cloud_model_id?: string;
  cloud_model_version?: string;
  local_model_id?: string;
  local_model_version?: string;
  prompt_template_code?: string;
  prompt_version_no?: number;
  desens_state?: string;
  task_type?: string;
  quality_score?: number;
  /** P3-1：'single' | 'diagnosis' | 'solution'（默认 single）。 */
  call_stage?: string;
}

export interface CorpusFilter {
  usable_for_rag?: boolean;
  usable_for_fewshot?: boolean;
  usable_for_sft?: boolean;
  usable_for_dpo?: boolean;
  validated_only?: boolean;
  task_type?: string;
  limit?: number;
  offset?: number;
  /**
   * B4 工艺隔离：传入对象即启用按源任务工艺过滤（仅召回源任务 process_code 与 code 一致的语料，
   * null-safe；NULL 查询只配 NULL 源任务，task_id 无法解析工艺的语料一律排除——安全侧）。
   * 不传 = 不隔离（语料管理 UI 等场景全量）。
   */
  process_isolation?: { code: string | null };
}

/** SFT 导出行（LlamaFactory instruction-response 格式） */
export interface SFTExportRow {
  corpus_uuid: string;
  instruction: string;   // system_prompt + desensitized_prompt
  input: string;         // 恒为空（CoT 在 output 中）
  output: string;        // cloud_response_full（含 CoT）
}

/** DPO 导出行 */
export interface DPOExportRow {
  corpus_uuid: string;
  prompt: string;
  chosen: string;
  rejected: string;
}

export interface CorpusQualityWeights {
  base: number;
  adopted: number;
  rejected: number;
  class_a: number;
  class_b: number;
  class_c: number;
  verified: number;
}

export const DEFAULT_CORPUS_QUALITY_WEIGHTS: CorpusQualityWeights = {
  base: 50, adopted: 20, rejected: -15, class_a: 15, class_b: 5, class_c: -5, verified: 10,
};

/** 仅接纳有限数，避免设置中的异常值污染批量评分。 */
export function normalizeCorpusQualityWeights(value: unknown): CorpusQualityWeights {
  const source = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const result = { ...DEFAULT_CORPUS_QUALITY_WEIGHTS };
  for (const key of Object.keys(result) as Array<keyof CorpusQualityWeights>) {
    const candidate = source[key];
    if (typeof candidate === 'number' && Number.isFinite(candidate)) result[key] = candidate;
  }
  return result;
}

/** V6.8 S4-2a（§3.6）：语料读取口径统一排除放大推演任务的行（写入处另有拦截；这里兜住演示种子等旁路写入）。 */
const CORPUS_NOT_DEDUCTION = "(distillation_corpus.task_id IS NULL OR distillation_corpus.task_id NOT IN (SELECT id FROM analysis_tasks WHERE task_type = 'scale_up_deduction'))";

// Q163 与提交入口共用 I7 的 COMPLETE 结论，不按人工勾选、样本分级、质量分猜反馈。
// 在同一条查询中按提交协议重建内容摘要并对照工作流回执（独立于会转冷的审计库）。
// 不缓存资格；回收、重开、补交、改判或证据被修改后，不得沿用旧结果。
const registered = new WeakSet<ReturnType<typeof getDatabase>>();
function corpusDatabase(): ReturnType<typeof getDatabase> {
  const db = getDatabase();
  if (!registered.has(db)) {
    db.function('corpus_feedback_matches', { deterministic: true, directOnly: true },
      (digest, actor_user_id, task_id, recommendation_id, actual_execution_note, actual_result_summary,
        deviation_reason, actual_values_json, production_batch_id, trajectory, executed_at,
        observation_started_at, observation_ended_at, windowJson, snapshot, quality, energy,
        actual_revenue, abort_reason, feedback_evidence_status, feedback_evidence_sha256) => {
        try {
          const evidence = {
            task_id, production_batch_id, execution_trajectory: JSON.parse(trajectory), executed_at,
            observation_started_at, observation_ended_at, observation_window: JSON.parse(windowJson),
            operating_snapshot: JSON.parse(snapshot), actual_quality: JSON.parse(quality),
            actual_energy: JSON.parse(energy), actual_revenue, abort_reason, feedback_evidence_status,
          };
          return Number(contentSha256(evidence) === feedback_evidence_sha256 && digest === contentSha256({
            ...evidence, recommendation_id, actual_execution_note, actual_result_summary,
            deviation_reason, actual_values_json, feedback_evidence_sha256, actor_user_id,
          }));
        } catch { return 0; } // 损坏的一行不阻断其它历史记录的查阅
      });
    registered.add(db);
  }
  return db;
}

// 资格在分页、统计、导出及两条 Few-Shot 路径之前判定。任务级反馈允许未指定建议；
// 指定时只认同一任务的已采纳建议。决策快照已提供时不得借用别的任务或上一轮。
const ELIGIBLE = `(
  (usable_for_sft=1 OR usable_for_dpo=1 OR usable_for_fewshot=1)
  AND contains_raw_check=0 AND desens_state='desensitized' AND data_origin<>'SYNTHETIC_DEMO'
  AND EXISTS (
    SELECT 1 FROM analysis_tasks t
    JOIN execution_feedbacks f ON f.id=(
      SELECT MAX(id) FROM execution_feedbacks WHERE task_id=t.id)
    JOIN workflow_action_logs w ON w.id=(
      SELECT MAX(id) FROM workflow_action_logs WHERE entity_type='task'
        AND entity_id=t.id AND action='submit_execution_feedback')
    WHERE t.id=distillation_corpus.task_id AND COALESCE(t.is_archived,0)=0
      AND t.task_type<>'scale_up_deduction' AND t.data_origin<>'SYNTHETIC_DEMO'
      AND t.task_status IN ('feedback_completed','reviewing','review_completed','archived')
      AND t.feedback_status='completed' AND f.feedback_status='completed'
      AND f.data_origin<>'SYNTHETIC_DEMO' AND f.feedback_evidence_status='COMPLETE'
      AND f.production_batch_id=t.production_batch_id AND f.abort_reason IS NULL
      AND (distillation_corpus.snapshot_id IS NULL OR distillation_corpus.snapshot_id=(
        SELECT snapshot_id FROM decision_snapshots WHERE task_id=t.id ORDER BY id DESC LIMIT 1))
      AND EXISTS (SELECT 1 FROM recommendations r WHERE r.task_id=t.id
        AND r.expert_decision_status IN ('accepted','partially_accepted')
        AND r.data_origin<>'SYNTHETIC_DEMO' AND (f.recommendation_id IS NULL OR r.id=f.recommendation_id))
      AND NOT EXISTS (SELECT 1 FROM recommendations p WHERE p.task_id=t.id
        AND (p.expert_decision_status IS NULL OR p.expert_decision_status='pending'))
      AND w.from_status='awaiting_feedback' AND w.to_status='feedback_completed'
      AND w.actor_name=f.feedback_user AND corpus_feedback_matches(
        w.content_sha256,w.actor_user_id,f.task_id,f.recommendation_id,f.actual_execution_note,
        f.actual_result_summary,f.deviation_reason,f.actual_values_json,f.production_batch_id,
        f.execution_trajectory_json,f.executed_at,f.observation_started_at,f.observation_ended_at,
        f.observation_window_json,f.operating_snapshot_json,f.actual_quality_json,f.actual_energy_json,
        f.actual_revenue,f.abort_reason,f.feedback_evidence_status,f.feedback_evidence_sha256)=1
  )
)`;
const SFT_READY = `usable_for_sft=1 AND length(trim(cloud_response_full))>0`;
const DPO_READY = `usable_for_dpo=1 AND preferred_label IN ('a','b')
  AND length(trim(candidate_a))>0 AND length(trim(candidate_b))>0`;
const PROJECT_ENTRY = `*, CASE WHEN ${ELIGIBLE} THEN 1 ELSE 0 END AS eligible`;
type Projected = CorpusEntry & { eligible: number };
function currentEntry({ eligible, ...entry }: Projected): CorpusEntry {
  return { ...entry, validated: eligible };
}

export class DistillationCorpusRepository {
  /** 驾驶舱统计独立来源批次：同任务多条语料、同批次多个任务只计一次，不计仅供 Few-Shot 的条目。 */
  countEligibleForProcess(processCode: string): number {
    const row = corpusDatabase().prepare(`SELECT COUNT(DISTINCT src.production_batch_id) AS cnt
      FROM analysis_tasks src WHERE src.process_code IS ? AND EXISTS (
        SELECT 1 FROM distillation_corpus WHERE task_id=src.id
          AND ((${SFT_READY}) OR (${DPO_READY})) AND ${ELIGIBLE}
      )`).get(processCode) as { cnt: number };
    return row.cnt;
  }

  /**
   * 新增语料条目（全保真采集，corpus_uuid 自动生成）。
   */
  create(params: CreateCorpusParams): CorpusEntry {
    const db = getDatabase();
    // V6.8 S4-2a（§3.6）：放大推演任务不得进入蒸馏语料（写入处一刀切；读取处另有同口径排除兜底）。
    if (params.task_id != null && db.prepare("SELECT 1 FROM analysis_tasks WHERE id=? AND task_type='scale_up_deduction'").get(params.task_id)) {
      throw Object.assign(new Error('放大推演任务不进入蒸馏语料'), { errorCode: 'SCALEUP_DEDUCTION_CORPUS_FORBIDDEN' });
    }
    const uuid = crypto.randomUUID();
    db.prepare(`
      INSERT INTO distillation_corpus
        (corpus_uuid, task_id, snapshot_id, outbound_approval_uuid,
         usable_for_rag, usable_for_fewshot, usable_for_sft, usable_for_dpo,
         system_prompt, desensitized_prompt, logic_skeleton, cloud_response_full, cloud_cot,
         candidate_a, candidate_b, preferred_label, preference_reason, preference_judge,
         distilled_rule, rule_vector_id, rule_category,
         fewshot_question, fewshot_answer, fewshot_task_type,
         cloud_model_id, cloud_model_version, local_model_id, local_model_version,
         prompt_template_code, prompt_version_no,
         desens_state, contains_raw_check, quality_score, task_type, call_stage, created_at)
      VALUES
        (?, ?, ?, ?,
         ?, ?, ?, ?,
         ?, ?, ?, ?, ?,
         ?, ?, ?, ?, ?,
         ?, ?, ?,
         ?, ?, ?,
         ?, ?, ?, ?,
         ?, ?,
         ?, 0, ?, ?, ?, datetime('now'))
    `).run(
      uuid,
      params.task_id ?? null,
      params.snapshot_id ?? null,
      params.outbound_approval_uuid ?? null,
      params.usable_for_rag ? 1 : 0,
      params.usable_for_fewshot ? 1 : 0,
      params.usable_for_sft ? 1 : 0,
      params.usable_for_dpo ? 1 : 0,
      params.system_prompt ?? null,
      params.desensitized_prompt ?? null,
      params.logic_skeleton ?? null,
      params.cloud_response_full ?? null,
      params.cloud_cot ?? null,
      params.candidate_a ?? null,
      params.candidate_b ?? null,
      params.preferred_label ?? null,
      params.preference_reason ?? null,
      params.preference_judge ?? null,
      params.distilled_rule ?? null,
      uuid,                              // rule_vector_id = corpus_uuid（Python 侧引用）
      params.rule_category ?? null,
      params.fewshot_question ?? null,
      params.fewshot_answer ?? null,
      params.fewshot_task_type ?? null,
      params.cloud_model_id ?? null,
      params.cloud_model_version ?? null,
      params.local_model_id ?? null,
      params.local_model_version ?? null,
      params.prompt_template_code ?? null,
      params.prompt_version_no ?? null,
      params.desens_state ?? 'desensitized',
      params.quality_score ?? null,
      params.task_type ?? null,
      params.call_stage ?? 'single',
    );
    return this.getByUuid(uuid)!;
  }

  /** 按 corpus_uuid 查询单条。 */
  getByUuid(corpusUuid: string): CorpusEntry | null {
    const db = corpusDatabase();
    const row = db.prepare(
      `SELECT ${PROJECT_ENTRY} FROM distillation_corpus WHERE corpus_uuid = ?`
    ).get(corpusUuid) as Projected | undefined;
    return row ? currentEntry(row) : null;
  }

  /** 带过滤的列表查询（默认不含 full-text 字段，减少内存）。 */
  list(filter: CorpusFilter = {}): { entries: CorpusEntry[]; total: number } {
    const db = corpusDatabase();
    const conds: string[] = [];
    const vals: unknown[] = [];
    if (filter.usable_for_rag)    { conds.push('usable_for_rag=1'); }
    if (filter.usable_for_fewshot){ conds.push('usable_for_fewshot=1'); }
    if (filter.usable_for_sft)    { conds.push('usable_for_sft=1'); }
    if (filter.usable_for_dpo)    { conds.push('usable_for_dpo=1'); }
    if (filter.validated_only)    { conds.push(ELIGIBLE); }
    if (filter.task_type)         { conds.push('task_type=?'); vals.push(filter.task_type); }
    conds.push(CORPUS_NOT_DEDUCTION);
    // B4 工艺隔离：源任务 process_code 须与目标工艺一致（null-safe IS）
    if (filter.process_isolation) {
      conds.push('EXISTS (SELECT 1 FROM analysis_tasks at WHERE at.id = distillation_corpus.task_id AND at.process_code IS ?)');
      vals.push(filter.process_isolation.code);
    }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const total = (db.prepare(`SELECT COUNT(*) as n FROM distillation_corpus ${where}`).get(...vals) as { n: number }).n;
    const limit = filter.limit ?? 50;
    const offset = filter.offset ?? 0;
    const entries = db.prepare(
      `SELECT ${PROJECT_ENTRY} FROM distillation_corpus ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`
    ).all(...vals, limit, offset) as Projected[];
    return { entries: entries.map(currentEntry), total };
  }

  /**
   * 仅对当前达标条目记录人工复核；人工标注不能改变准入。
   * 操作人记录在 validated_by。
   */
  validate(corpusUuid: string, operator: string): boolean {
    const db = corpusDatabase();
    const result = db.prepare(
      `UPDATE distillation_corpus
       SET validated=1, validated_by=?, validated_at=datetime('now')
       WHERE corpus_uuid=? AND ${ELIGIBLE}`
    ).run(operator, corpusUuid);
    return result.changes > 0;
  }

  /**
   * Python 侧嵌入后回写向量 ID（通常 = corpus_uuid，但允许覆盖）。
   */
  updateVectorId(corpusUuid: string, vectorId: string): boolean {
    const db = getDatabase();
    const result = db.prepare(
      'UPDATE distillation_corpus SET rule_vector_id=? WHERE corpus_uuid=?'
    ).run(vectorId, corpusUuid);
    return result.changes > 0;
  }

  /**
   * P5-2：存储源任务特征向量（JSON 序列化的 {field_code: normalized_value} 映射）。
   * 在 validateEntry 时由 few-shot-bank-service 调用，计算一次持久存储，检索时无需重算。
   */
  setFeatureVector(corpusUuid: string, vectorJson: string): boolean {
    const db = getDatabase();
    const result = db.prepare(
      'UPDATE distillation_corpus SET feature_vector_json=? WHERE corpus_uuid=?'
    ).run(vectorJson, corpusUuid);
    return result.changes > 0;
  }

  /**
   * P5-2：读取所有 已达标、usable_for_fewshot=1 且有特征向量的条目
   * （仅返回余弦检索所需的最小字段集，减少内存传输）。
   */
  listFewShotWithVectors(processIsolation?: { code: string | null }): Array<{
    corpus_uuid: string;
    task_type: string | null;
    fewshot_question: string | null;
    fewshot_answer: string | null;
    quality_score: number | null;
    feature_vector_json: string;
    created_at: string;
  }> {
    const db = corpusDatabase();
    // B4 工艺隔离：传入即按源任务 process_code 过滤（null-safe IS）；不传 = 全量（兼容旧调用）。
    const isoClause = processIsolation
      ? 'AND EXISTS (SELECT 1 FROM analysis_tasks at WHERE at.id = distillation_corpus.task_id AND at.process_code IS ?)'
      : '';
    const stmt = db.prepare(`
      SELECT corpus_uuid, task_type, fewshot_question, fewshot_answer,
             quality_score, feature_vector_json, created_at
      FROM distillation_corpus
      WHERE usable_for_fewshot=1 AND ${ELIGIBLE}
        AND feature_vector_json IS NOT NULL
        AND ${CORPUS_NOT_DEDUCTION}
        ${isoClause}
      ORDER BY created_at DESC
    `);
    const rows = processIsolation ? stmt.all(processIsolation.code) : stmt.all();
    return rows as Array<{
      corpus_uuid: string;
      task_type: string | null;
      fewshot_question: string | null;
      fewshot_answer: string | null;
      quality_score: number | null;
      feature_vector_json: string;
      created_at: string;
    }>;
  }

  /**
   * 导出 SFT 训练集（达标且具备有效响应）。
   * 格式兼容 LlamaFactory instruction-response。
   */
  exportSFT(minScore?: number): SFTExportRow[] {
    const db = corpusDatabase();
    const scoreFilter = typeof minScore === 'number' && Number.isFinite(minScore)
      ? ' AND (quality_score IS NULL OR quality_score >= ?)' : '';
    const rows = db.prepare(
      `SELECT corpus_uuid, system_prompt, desensitized_prompt, cloud_response_full
       FROM distillation_corpus WHERE ${SFT_READY} AND ${ELIGIBLE}${scoreFilter} ORDER BY created_at`
    ).all(...(scoreFilter ? [minScore] : [])) as Array<{
      corpus_uuid: string;
      system_prompt: string | null;
      desensitized_prompt: string | null;
      cloud_response_full: string;
    }>;
    return rows.map(r => ({
      corpus_uuid: r.corpus_uuid,
      instruction: [r.system_prompt, r.desensitized_prompt].filter(Boolean).join('\n\n'),
      input: '',
      output: r.cloud_response_full,
    }));
  }

  /**
   * 导出 DPO 偏好对（达标、两项齐全且偏好有效）。
   */
  exportDPO(minScore?: number): DPOExportRow[] {
    const db = corpusDatabase();
    const scoreFilter = typeof minScore === 'number' && Number.isFinite(minScore)
      ? ' AND (quality_score IS NULL OR quality_score >= ?)' : '';
    const rows = db.prepare(
      `SELECT corpus_uuid, desensitized_prompt, candidate_a, candidate_b, preferred_label
       FROM distillation_corpus
       WHERE ${DPO_READY} AND ${ELIGIBLE}
       ${scoreFilter} ORDER BY created_at`
    ).all(...(scoreFilter ? [minScore] : [])) as Array<{
      corpus_uuid: string;
      desensitized_prompt: string | null;
      candidate_a: string;
      candidate_b: string;
      preferred_label: string;
    }>;
    return rows.map(r => {
      const chosen   = r.preferred_label === 'a' ? r.candidate_a : r.candidate_b;
      const rejected = r.preferred_label === 'a' ? r.candidate_b : r.candidate_a;
      return { corpus_uuid: r.corpus_uuid, prompt: r.desensitized_prompt ?? '', chosen, rejected };
    });
  }

  /**
   * 标记一条条目为 RAG 规则（usable_for_rag=1），并写入规则文本和类别。
   * 由 RuleDistillationService.distillRule() 在嵌入成功后调用。
   */
  markAsRagRule(corpusUuid: string, ruleText: string, category: string): boolean {
    const db = getDatabase();
    const result = db.prepare(`
      UPDATE distillation_corpus
      SET usable_for_rag=1, distilled_rule=?, rule_category=?, rule_vector_id=?
      WHERE corpus_uuid=?
    `).run(ruleText, category, corpusUuid, corpusUuid);
    return result.changes > 0;
  }

  /**
   * 人工标注 DPO 偏好对：设置 preferred_label（'a' 或 'b'），可选原因。
   * 仅对 usable_for_dpo=1 的条目生效，返回 true 表示更新成功。
   */
  updatePreference(
    corpusUuid: string,
    label: 'a' | 'b',
    reason?: string,
    judge?: string,
  ): boolean {
    const db = getDatabase();
    const result = db.prepare(
      `UPDATE distillation_corpus
       SET preferred_label=?, preference_reason=?, preference_judge=?
       WHERE corpus_uuid=? AND usable_for_dpo=1`
    ).run(label, reason ?? null, judge ?? null, corpusUuid);
    return result.changes > 0;
  }

  /**
   * 按任务最终决策和任务级执行样本分类重算全部语料质量分。
   * 每条建议分别计入采纳/驳回；同一任务的反馈分类只取一种（A > B > C），
   * 避免 completeReview 写入多条反馈时重复加权。
   */
  recalcQualityScores(weights: CorpusQualityWeights): { count: number } {
    const db = getDatabase();
    const selectRows = db.prepare('SELECT corpus_uuid, task_id, preferred_label FROM distillation_corpus');
    const decisions = db.prepare(`
      SELECT
        SUM(CASE WHEN expert_decision_status IN ('accepted', 'partially_accepted') THEN 1 ELSE 0 END) AS adopted_count,
        SUM(CASE WHEN expert_decision_status = 'rejected' THEN 1 ELSE 0 END) AS rejected_count
      FROM recommendations WHERE task_id=?
    `);
    const sampleClass = db.prepare(`
      SELECT sample_class FROM execution_feedbacks
      WHERE task_id=? AND sample_class IN ('A', 'B', 'C')
      ORDER BY CASE sample_class WHEN 'A' THEN 1 WHEN 'B' THEN 2 ELSE 3 END
      LIMIT 1
    `);
    const update = db.prepare(`
      UPDATE distillation_corpus SET quality_score=?, quality_scored_at=datetime('now') WHERE corpus_uuid=?
    `);
    const run = db.transaction(() => {
      const rows = selectRows.all() as Array<{ corpus_uuid: string; task_id: number | null; preferred_label: string | null }>;
      for (const row of rows) {
        let score = weights.base;
        if (row.task_id !== null) {
          const d = decisions.get(row.task_id) as { adopted_count: number | null; rejected_count: number | null };
          score += (d.adopted_count || 0) * weights.adopted + (d.rejected_count || 0) * weights.rejected;
          const feedback = sampleClass.get(row.task_id) as { sample_class: 'A' | 'B' | 'C' } | undefined;
          if (feedback?.sample_class === 'A') score += weights.class_a;
          if (feedback?.sample_class === 'B') score += weights.class_b;
          if (feedback?.sample_class === 'C') score += weights.class_c;
        }
        if (row.preferred_label) score += weights.verified;
        update.run(Math.max(0, Math.min(100, score)), row.corpus_uuid);
      }
      return rows.length;
    });
    return { count: run() };
  }

  /** 按任务查询该任务的语料条目。 */
  listByTask(taskId: number): CorpusEntry[] {
    const db = corpusDatabase();
    const rows = db.prepare(
      `SELECT ${PROJECT_ENTRY} FROM distillation_corpus WHERE task_id=? ORDER BY created_at DESC`
    ).all(taskId) as Projected[];
    return rows.map(currentEntry);
  }

  /** 统计各用途的语料数量（供 UI 展示）。 */
  getStats(): {
    total: number;
    rag: number;
    fewshot: number;
    sft: number;
    sft_validated: number;
    dpo: number;
    dpo_validated: number;
  } {
    const db = corpusDatabase();
    const r = db.prepare(`
      SELECT
        COUNT(*) as total,
        SUM(usable_for_rag) as rag,
        SUM(usable_for_fewshot) as fewshot,
        SUM(usable_for_sft) as sft,
        COUNT(CASE WHEN ${SFT_READY} AND ${ELIGIBLE} THEN 1 END) as sft_validated,
        SUM(usable_for_dpo) as dpo,
        COUNT(CASE WHEN ${DPO_READY} AND ${ELIGIBLE} THEN 1 END) as dpo_validated
      FROM distillation_corpus
    `).get() as {
      total: number; rag: number; fewshot: number;
      sft: number; sft_validated: number; dpo: number; dpo_validated: number;
    };
    return r;
  }

  /** F2：飞轮健康度聚合——30 天周分桶增速 / 验证率 / 分数四段分布。只读聚合，不写库。 */
  flywheelStats(): {
    weekly_buckets: Array<{ bucket_start: string; count: number }>;
    total: number;
    validated: number;
    validation_rate: number | null;
    score_distribution: { high: number; mid: number; low: number; unscored: number };
  } {
    const db = corpusDatabase();
    const BUCKET_COUNT = 5;
    const BUCKET_DAYS = 6; // 5 * 6 = 30 天窗口
    const DAY_MS = 24 * 3600 * 1000;
    const now = Date.now();

    const rows = db.prepare(
      'SELECT created_at FROM distillation_corpus WHERE created_at IS NOT NULL'
    ).all() as Array<{ created_at: string }>;

    // buckets[0] = 最早（29~24 天前）… buckets[4] = 最近（5~0 天前），前端按此顺序绘制增速趋势
    const counts = new Array(BUCKET_COUNT).fill(0);
    for (const row of rows) {
      const t = Date.parse(row.created_at);
      if (!isFinite(t)) continue;
      const ageMs = now - t;
      if (ageMs < 0 || ageMs >= BUCKET_COUNT * BUCKET_DAYS * DAY_MS) continue;
      const ageDays = Math.floor(ageMs / DAY_MS);
      let idxFromNow = Math.floor(ageDays / BUCKET_DAYS);
      if (idxFromNow >= BUCKET_COUNT) idxFromNow = BUCKET_COUNT - 1;
      counts[BUCKET_COUNT - 1 - idxFromNow]++;
    }
    const weekly_buckets = counts.map((count, i) => {
      const daysAgoStart = (BUCKET_COUNT - 1 - i) * BUCKET_DAYS + BUCKET_DAYS - 1;
      const bucketStartDate = new Date(now - daysAgoStart * DAY_MS);
      return { bucket_start: bucketStartDate.toISOString().slice(0, 10), count };
    });

    const totalRow = db.prepare(
      `SELECT COUNT(*) as total, COUNT(CASE WHEN ${ELIGIBLE} THEN 1 END) as validated FROM distillation_corpus`
    ).get() as { total: number; validated: number | null };
    const total = totalRow.total || 0;
    const validated = totalRow.validated || 0;
    const validation_rate = total > 0 ? validated / total : null;

    const scoreRow = db.prepare(`
      SELECT
        SUM(CASE WHEN quality_score IS NOT NULL AND quality_score >= 70 THEN 1 ELSE 0 END) as high,
        SUM(CASE WHEN quality_score IS NOT NULL AND quality_score >= 40 AND quality_score < 70 THEN 1 ELSE 0 END) as mid,
        SUM(CASE WHEN quality_score IS NOT NULL AND quality_score < 40 THEN 1 ELSE 0 END) as low,
        SUM(CASE WHEN quality_score IS NULL THEN 1 ELSE 0 END) as unscored
      FROM distillation_corpus
    `).get() as { high: number | null; mid: number | null; low: number | null; unscored: number | null };

    return {
      weekly_buckets,
      total,
      validated,
      validation_rate,
      score_distribution: {
        high: scoreRow.high || 0,
        mid: scoreRow.mid || 0,
        low: scoreRow.low || 0,
        unscored: scoreRow.unscored || 0,
      },
    };
  }
}

export const distillationCorpusRepository = new DistillationCorpusRepository();
