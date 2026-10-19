import crypto from 'crypto';
import { getDatabase } from '../main/database';
import { ConstraintRule, ExpertExperience, CaseReview, type RejectionEvidence } from '../shared/types';
import { RuleType, TargetScopeType, HitAction, ExperienceType, CaseType } from '../shared/enums';
import { recommendationRepository } from './recommendation-repository';

// E-3 安全修复：动态 UPDATE 列名白名单（防 SQL 注入），对齐各表 schema（排除主键 id）
const RULE_UPDATABLE_COLS: Record<string, Set<string>> = {
  constraint_rules: new Set([
    'rule_code', 'rule_name', 'rule_type', 'target_scope_type', 'target_scope_code',
    'trigger_expression', 'lower_bound', 'upper_bound', 'priority_level', 'hit_action', 'rule_description', 'enabled', 'source',
    'binding_form', 'binding_json',
  ]),
  expert_experiences: new Set([
    'enabled', 'experience_title', 'experience_body', 'recommended_action',
    'forbidden_action', 'success_signal', 'risk_signal', 'trigger_condition',
    'applicability_scope', 'applicable_process_code',
  ]),
};

function buildSafeRuleUpdate(table: string, data: Record<string, unknown>): { fields: string[]; values: unknown[] } | null {
  const allowed = RULE_UPDATABLE_COLS[table];
  const fields: string[] = [];
  const values: unknown[] = [];
  for (const [key, val] of Object.entries(data)) {
    if (!allowed || !allowed.has(key)) continue;
    fields.push(`${key} = ?`);
    values.push(typeof val === 'boolean' ? (val ? 1 : 0) : val);
  }
  return fields.length > 0 ? { fields, values } : null;
}

export class RuleRepository {
  /**
   * R18：自动驳回草稿的证据只在读取时聚合。
   * constraint_rule_rejection_sources 保存的是血缘，不是统计快照；因此同一
   * 个草稿在语料增长后仍会返回当前 total/rejected/rate。
   */
  private _withRejectionEvidence(rule: ConstraintRule): ConstraintRule {
    if (rule.source !== 'auto_from_rejection' || rule.enabled) return rule;
    const db = getDatabase();
    const hasSourceTable = db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='constraint_rule_rejection_sources'"
    ).get();
    if (!hasSourceTable) return { ...rule, rejection_evidence: null };
    const source = db.prepare(`
      SELECT rec.action_target_code, rec.action_direction
        FROM constraint_rule_rejection_sources s
        JOIN recommendations rec ON rec.id = s.recommendation_id
       WHERE s.rule_id = ?
       ORDER BY s.recommendation_id
       LIMIT 1
    `).get(rule.id) as { action_target_code: string; action_direction: string } | undefined;
    if (!source) return { ...rule, rejection_evidence: null };
    const current = recommendationRepository.getRejectionEvidence(
      source.action_target_code,
      source.action_direction,
    );
    if (!current) return { ...rule, rejection_evidence: null };
    const sourceCounts = db.prepare(`
      SELECT COUNT(DISTINCT s.recommendation_id) AS source_recommendation_count,
             COUNT(DISTINCT s.task_id) AS source_task_count
        FROM constraint_rule_rejection_sources s
        JOIN recommendations rec ON rec.id = s.recommendation_id
       WHERE s.rule_id = ?
         AND rec.action_target_code = ?
         AND rec.action_direction = ?
    `).get(rule.id, current.action_target_code, current.action_direction) as {
      source_recommendation_count: number;
      source_task_count: number;
    };
    const evidence: RejectionEvidence = {
      ...current,
      source_recommendation_count: Number(sourceCounts?.source_recommendation_count || 0),
      source_task_count: Number(sourceCounts?.source_task_count || 0),
    };
    return { ...rule, rejection_evidence: evidence };
  }

  private _withRejectionEvidenceList(rules: ConstraintRule[]): ConstraintRule[] {
    return rules.map(rule => this._withRejectionEvidence(rule));
  }

  createConstraintRule(data: Omit<ConstraintRule, 'id'>): ConstraintRule {
    const db = getDatabase();
    const result = db.prepare(`
      INSERT INTO constraint_rules (rule_code, rule_name, rule_type, target_scope_type, target_scope_code,
        trigger_expression, lower_bound, upper_bound, priority_level, hit_action, rule_description, enabled, binding_form, binding_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(data.rule_code, data.rule_name, data.rule_type, data.target_scope_type, data.target_scope_code,
      data.trigger_expression, data.lower_bound ?? null, data.upper_bound ?? null,
      data.priority_level, data.hit_action, data.rule_description ?? null, data.enabled ? 1 : 0,
      data.binding_form ?? null, data.binding_json ?? null);
    return db.prepare('SELECT * FROM constraint_rules WHERE id = ?').get(result.lastInsertRowid) as ConstraintRule;
  }

  listConstraintRules(params?: { rule_type?: RuleType; enabled?: boolean }): ConstraintRule[] {
    const db = getDatabase();
    const conditions: string[] = [];
    const values: unknown[] = [];
    if (params?.rule_type) { conditions.push('rule_type = ?'); values.push(params.rule_type); }
    if (params?.enabled !== undefined) { conditions.push('enabled = ?'); values.push(params.enabled ? 1 : 0); }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = db.prepare(`SELECT * FROM constraint_rules ${whereClause} ORDER BY priority_level DESC`).all(...values) as ConstraintRule[];
    return this._withRejectionEvidenceList(rows);
  }

  getConstraintRuleDetail(ruleId: number): ConstraintRule | null {
    const db = getDatabase();
    const row = (db.prepare('SELECT * FROM constraint_rules WHERE id = ?').get(ruleId) as ConstraintRule) || null;
    return row ? this._withRejectionEvidence(row) : null;
  }

  updateConstraintRule(ruleId: number, data: Partial<ConstraintRule>): ConstraintRule | null {
    const db = getDatabase();
    const safe = buildSafeRuleUpdate('constraint_rules', data as Record<string, unknown>);
    if (!safe) return this.getConstraintRuleDetail(ruleId);
    safe.values.push(ruleId);
    db.prepare(`UPDATE constraint_rules SET ${safe.fields.join(', ')} WHERE id = ?`).run(...safe.values);
    return this.getConstraintRuleDetail(ruleId);
  }

  // 问题#9：删除约束规则（与脱敏规则/物理极值页的删除操作对齐，需 Capability Token 二次确认）
  deleteConstraintRule(ruleId: number): boolean {
    const db = getDatabase();
    const result = db.prepare('DELETE FROM constraint_rules WHERE id = ?').run(ruleId);
    return result.changes > 0;
  }

  createExpertExperience(data: Omit<ExpertExperience, 'id'>): ExpertExperience {
    const db = getDatabase();
    const result = db.prepare(`
      INSERT INTO expert_experiences (experience_code, experience_title, experience_type,
        applicable_goal_type, applicable_area_code, applicable_stage_code, applicable_unit_code,
        trigger_condition, recommended_action, forbidden_action, success_signal, risk_signal,
        experience_body, owner_expert_name, enabled, source_task_id, created_at, applicability_scope, applicable_process_code)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(data.experience_code, data.experience_title, data.experience_type,
      data.applicable_goal_type ?? null, data.applicable_area_code ?? null,
      data.applicable_stage_code ?? null, data.applicable_unit_code ?? null,
      data.trigger_condition ?? null, data.recommended_action, data.forbidden_action ?? null,
      data.success_signal ?? null, data.risk_signal ?? null,
      data.experience_body, data.owner_expert_name, data.enabled ? 1 : 0,
      // 经验沉淀闭环：回填来源任务 id（手工录入/存量为 null）
      data.source_task_id ?? null,
      // S-12c：新建经验写入创建时间（存量行 created_at 为 NULL，前端显示「—」）
      new Date().toISOString(),
      ...this.resolveExperienceScope(data));
    return db.prepare('SELECT * FROM expert_experiences WHERE id = ?').get(result.lastInsertRowid) as ExpertExperience;
  }

  listExpertExperiences(params?: { experience_type?: ExperienceType; enabled?: boolean; process_code?: string | null }): ExpertExperience[] {
    const db = getDatabase();
    const conditions: string[] = [];
    const values: unknown[] = [];
    if (params?.experience_type) { conditions.push('experience_type = ?'); values.push(params.experience_type); }
    if (params?.enabled !== undefined) { conditions.push('enabled = ?'); values.push(params.enabled ? 1 : 0); }
    // 来源任务按任务真实工艺；手工经验仅接受显式 PROCESS/ALL，NULL 一律不进入任何工艺分析。
    if (params && 'process_code' in params) {
      if (params.process_code == null) conditions.push(`source_task_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM analysis_tasks source_task WHERE source_task.id=expert_experiences.source_task_id AND source_task.process_code IS NULL)`);
      else {
        conditions.push(`((source_task_id IS NOT NULL AND EXISTS (SELECT 1 FROM analysis_tasks source_task
          WHERE source_task.id=expert_experiences.source_task_id AND source_task.process_code=?)) OR
          (source_task_id IS NULL AND (applicability_scope='ALL' OR
            (applicability_scope='PROCESS' AND applicable_process_code=?))))`);
        values.push(params.process_code, params.process_code);
        conditions.push(`(source_task_id IS NOT NULL OR applicability_scope='ALL' OR
          ((applicable_area_code IS NULL AND applicable_stage_code IS NULL AND applicable_unit_code IS NULL) OR
          EXISTS (SELECT 1 FROM cp_graph_area_defs a WHERE a.area_code=expert_experiences.applicable_area_code AND a.process_code=?) OR
          EXISTS (SELECT 1 FROM cp_graph_stage_defs s WHERE s.stage_code=expert_experiences.applicable_stage_code AND s.process_code=?) OR
          EXISTS (SELECT 1 FROM cp_graph_nodes n WHERE n.process_code=?
            AND (n.node_code=expert_experiences.applicable_unit_code OR n.node_id=expert_experiences.applicable_unit_code))))`);
        values.push(params.process_code, params.process_code, params.process_code);
      }
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    return db.prepare(`SELECT * FROM expert_experiences ${whereClause} ORDER BY id DESC`).all(...values) as ExpertExperience[];
  }

  private resolveExperienceScope(data: Omit<ExpertExperience, 'id'>): [string | null, string | null] {
    const db = getDatabase();
    if (data.source_task_id != null) {
      const task = db.prepare('SELECT process_code FROM analysis_tasks WHERE id=?').get(data.source_task_id) as { process_code: string | null } | undefined;
      if (!task?.process_code) throw new Error('来源任务不存在真实工艺，无法沉淀专家经验');
      return ['PROCESS', task.process_code];
    }
    if (data.applicability_scope === 'ALL') return ['ALL', null];
    if (data.applicability_scope !== 'PROCESS' || !data.applicable_process_code?.trim())
      throw new Error('手工专家经验必须显式选择适用工艺或所有工艺（通用）');
    const processCode = data.applicable_process_code.trim();
    if (!db.prepare('SELECT 1 FROM process_defs WHERE process_code=?').get(processCode)) throw new Error('所选适用工艺不存在');
    return ['PROCESS', processCode];
  }

  countUnscopedManualExperiences(params: { enabled: true }): number {
    if (params?.enabled !== true) throw new Error('仅允许统计启用的未指定范围手工经验');
    return (getDatabase().prepare(`SELECT COUNT(*) n FROM expert_experiences WHERE enabled=1 AND source_task_id IS NULL
      AND applicability_scope IS NULL`).get() as { n: number }).n;
  }

  getExpertExperienceDetail(expId: number): ExpertExperience | null {
    const db = getDatabase();
    return (db.prepare('SELECT * FROM expert_experiences WHERE id = ?').get(expId) as ExpertExperience) || null;
  }

  /** 更新专家经验（支持启用/禁用、编辑内容）*/
  updateExpertExperience(expId: number, data: Partial<Pick<ExpertExperience, 'enabled' | 'experience_title' | 'experience_body' | 'recommended_action' | 'forbidden_action' | 'success_signal' | 'risk_signal' | 'trigger_condition' | 'applicability_scope' | 'applicable_process_code'>>): boolean {
    const db = getDatabase();
    if ('applicability_scope' in data || 'applicable_process_code' in data) {
      const current = db.prepare('SELECT source_task_id FROM expert_experiences WHERE id=?').get(expId) as { source_task_id: number | null } | undefined;
      if (!current) return false;
      if (current.source_task_id != null) throw new Error('来源任务派生经验的适用工艺由来源任务确定，不能手工修改');
      if (data.applicability_scope === 'ALL') data = { ...data, applicable_process_code: null };
      else if (data.applicability_scope !== 'PROCESS' || !data.applicable_process_code?.trim())
        throw new Error('必须选择适用工艺或所有工艺（通用）');
      else {
        const processCode = data.applicable_process_code.trim();
        if (!db.prepare('SELECT 1 FROM process_defs WHERE process_code=?').get(processCode)) throw new Error('所选适用工艺不存在');
        data = { ...data, applicable_process_code: processCode };
      }
    }
    const safe = buildSafeRuleUpdate('expert_experiences', data as Record<string, unknown>);
    if (!safe) return false;
    safe.values.push(expId);
    const result = db.prepare(`UPDATE expert_experiences SET ${safe.fields.join(', ')} WHERE id = ?`).run(...safe.values);
    return result.changes > 0;
  }


  /** 删除专家经验（硬删除；经验为辅助数据，删除不影响已生成的分析任务与建议）。 */
  deleteExpertExperience(expId: number): boolean {
    const db = getDatabase();
    const result = db.prepare('DELETE FROM expert_experiences WHERE id = ?').run(expId);
    return result.changes > 0;
  }

  createCaseReviewFromTask(taskId: number): CaseReview | null {
    const db = getDatabase();
    const task = db.prepare('SELECT * FROM analysis_tasks WHERE id = ?').get(taskId) as Record<string, unknown> | undefined;
    if (!task) return null;
    // V6.8 S4-2a（§3.6）：放大推演任务不沉淀案例（案例会被引用为相似案例 / 打包分享，其数值是放大基准不是真实观测）。
    if (task.task_type === 'scale_up_deduction') return null;

    // W-18 修复：追加时间戳后缀防止 UNIQUE constraint 冲突（同一任务可多次创建复盘）
    const caseCode = `CASE-${(task.task_code as string).replace('AT-', '')}-${Date.now().toString(36).toUpperCase()}`;
    const result = db.prepare(`
      INSERT INTO case_reviews (linked_task_id, case_code, case_name, case_type, golden_flag, result_summary)
      VALUES (?, ?, ?, ?, 0, ?)
    `).run(taskId, caseCode, `${task.task_name} 案例`, CaseType.SUCCESS, task.target_summary as string);
    return db.prepare('SELECT * FROM case_reviews WHERE id = ?').get(result.lastInsertRowid) as CaseReview;
  }

  updateCaseReview(caseId: number, data: { review_summary?: string; deviation_summary?: string; case_type?: CaseType; golden_flag?: boolean; enabled?: boolean }): CaseReview | null {
    const db = getDatabase();
    const fields: string[] = [];
    const values: unknown[] = [];
    if (data.review_summary !== undefined) { fields.push('review_summary = ?'); values.push(data.review_summary); }
    if (data.deviation_summary !== undefined) { fields.push('deviation_summary = ?'); values.push(data.deviation_summary); }
    if (data.case_type !== undefined) { fields.push('case_type = ?'); values.push(data.case_type); }
    // 此前 golden_flag 未被处理（渲染层「取消黄金」实际不生效），一并补上；enabled 供启用/停用。
    if (data.golden_flag !== undefined) { fields.push('golden_flag = ?'); values.push(data.golden_flag ? 1 : 0); }
    if (data.enabled !== undefined) { fields.push('enabled = ?'); values.push(data.enabled ? 1 : 0); }
    if (fields.length === 0) return db.prepare('SELECT * FROM case_reviews WHERE id = ?').get(caseId) as CaseReview;
    values.push(caseId);
    db.prepare(`UPDATE case_reviews SET ${fields.join(', ')} WHERE id = ?`).run(...values);
    return db.prepare('SELECT * FROM case_reviews WHERE id = ?').get(caseId) as CaseReview;
  }

  /** 删除案例复盘（硬删除；案例为派生数据，删除不影响来源任务与已沉淀经验）。 */
  deleteCaseReview(caseId: number): { ok: boolean } {
    const db = getDatabase();
    db.prepare('DELETE FROM case_reviews WHERE id = ?').run(caseId);
    return { ok: true };
  }

  listCaseReviews(params?: { case_type?: CaseType; golden_flag?: boolean }): CaseReview[] {
    const db = getDatabase();
    const conditions: string[] = [];
    const values: unknown[] = [];
    if (params?.case_type) { conditions.push('case_type = ?'); values.push(params.case_type); }
    if (params?.golden_flag !== undefined) { conditions.push('golden_flag = ?'); values.push(params.golden_flag ? 1 : 0); }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    return db.prepare(`SELECT * FROM case_reviews ${whereClause} ORDER BY id DESC`).all(...values) as CaseReview[];
  }

  getCaseReviewDetail(caseId: number): CaseReview | null {
    const db = getDatabase();
    return (db.prepare('SELECT * FROM case_reviews WHERE id = ?').get(caseId) as CaseReview) || null;
  }

  markCaseAsGoldenTask(caseId: number): CaseReview | null {
    const db = getDatabase();
    db.prepare('UPDATE case_reviews SET golden_flag = 1 WHERE id = ?').run(caseId);
    return this.getCaseReviewDetail(caseId);
  }

  // ── P5-3 驳回沉淀 ────────────────────────────────────────────────────────────

  /** P5-3：指纹 = sha256(action_target_code + '|' + action_direction)，用于去重。 */
  private _rejectionFingerprint(actionTargetCode: string, actionDirection: string): string {
    return crypto.createHash('sha256').update(`${actionTargetCode}|${actionDirection}`).digest('hex').slice(0, 16);
  }

  /**
   * P5-3：驳回保存后触发。检查 aggregateRejectionPatterns 中新出现的达标模式
   * （≥3 次且 ≥60%，复用 recommendation-repository 的单一事实来源），若该指纹：
   * 1. constraint_rules 中无 source='auto_from_rejection' 的同指纹规则（tag 存 rule_description）
   * 2. rejected_rule_fingerprints 中未被忽略
   * → 创建 enabled=0 草稿约束规则。
   */
  checkAndSeedRejectionDrafts(patterns: Array<{
    action_target_code: string;
    action_direction: string;
    total_count: number;
    rejected_count: number;
    rejection_rate: number;
    source_recommendation_ids?: number[];
    source_task_ids?: number[];
  }>): number {
    const db = getDatabase();
    let created = 0;
    for (const pat of patterns) {
      const sourceRecommendationIds = [...new Set((pat.source_recommendation_ids || [])
        .filter(id => Number.isInteger(id) && id > 0))];
      const sourceTaskIds = [...new Set((pat.source_task_ids || [])
        .filter(id => Number.isInteger(id) && id > 0))];
      // 没有来源主键就无法建立可验证的沉淀关系；宁可不生成草稿，也不把一条
      // 只靠统计摘要、删除来源后仍会悬空的规则算作沉淀。
      if (sourceRecommendationIds.length === 0 || sourceTaskIds.length === 0) continue;
      const fp = this._rejectionFingerprint(pat.action_target_code, pat.action_direction);

      // 已忽略？
      const ignored = db.prepare('SELECT 1 FROM rejected_rule_fingerprints WHERE fingerprint = ?').get(fp);
      if (ignored) continue;

      // 已有草稿/激活规则？新草稿的指纹在 rule_code 中只作机器去重，用户描述
      // 保持纯人话；旧版本仍兼容 rule_description 中的 [fp:...] 标记。
      const existing = db.prepare(`
        SELECT 1 FROM constraint_rules
         WHERE source = 'auto_from_rejection'
           AND (rule_code GLOB ? OR rule_description LIKE ?)
      `).get(`AUTO_${fp.slice(0, 8).toUpperCase()}_*`, `%[fp:${fp}]%`);
      if (existing) continue;

      // 生成唯一 rule_code
      const ruleCode = `AUTO_${fp.slice(0, 8).toUpperCase()}_${Date.now()}`;
      const dirLabel = pat.action_direction === 'increase' ? '升高' : pat.action_direction === 'decrease' ? '降低' : pat.action_direction;
      // 描述只写人话。来源主键走 constraint_rule_rejection_sources（v92）——
      // rule_description 是用户可见**且可编辑**的自由文本（规则中心详情面板渲染它、
      // 编辑抽屉把它放进 textarea 再原样存回），血缘挂在那里等于让用户一次手滑就
      // 抹掉一条待办；而且这一组的 rejected 主键可能有几百个，糊进人话里没法看。
      const desc = `历史驳回沉淀：对字段 ${pat.action_target_code} 的"${dirLabel}"操作建议曾多次被专家驳回，请确认是否激活此约束。`;

      try {
        // 草稿与来源必须同事务：只落一半就会出现"有草稿但查不到凭什么沉淀"的行。
        db.transaction(() => {
          const inserted = db.prepare(`
            INSERT INTO constraint_rules (rule_code, rule_name, rule_type, target_scope_type, target_scope_code,
              trigger_expression, priority_level, hit_action, rule_description, enabled, source)
            VALUES (?, ?, 'forbidden_adjustment', 'metric', ?, '', 'medium', 'warn', ?, 0, 'auto_from_rejection')
          `).run(ruleCode, `[草稿] ${pat.action_target_code} ${dirLabel}方向历史高驳回`, pat.action_target_code, desc);
          const ruleId = Number(inserted.lastInsertRowid);
          const link = db.prepare(`INSERT OR IGNORE INTO constraint_rule_rejection_sources
            (rule_id, recommendation_id, task_id, created_at) VALUES (?,?,?,?)`);
          const readRec = db.prepare("SELECT task_id FROM recommendations WHERE id=? AND expert_decision_status='rejected'");
          const now = new Date().toISOString();
          let linked = 0;
          for (const recommendationId of sourceRecommendationIds) {
            const row = readRec.get(recommendationId) as { task_id: number } | undefined;
            if (!row) continue;
            link.run(ruleId, recommendationId, row.task_id, now);
            linked++;
          }
          // 一条来源都挂不上就不是沉淀，整笔回退——不留没有依据的草稿。
          if (linked === 0) throw new Error(`草稿 ${ruleCode} 没有任何可验证的驳回来源`);
        })();
        created++;
      } catch (e) {
        console.warn('[P5-3] 创建驳回草稿规则失败（忽略）:', e);
      }
    }
    return created;
  }

  /** P5-3：确认草稿规则（将 enabled=0 的草稿激活，source 改为 manual 表明专家已确认）。 */
  confirmDraftRule(ruleId: number): ConstraintRule | null {
    const db = getDatabase();
    const result = db.prepare(
      `UPDATE constraint_rules SET enabled = 1, source = 'manual'
       WHERE id = ? AND source = 'auto_from_rejection' AND enabled = 0`
    ).run(ruleId);
    if (result.changes !== 1) return null;
    return this.getConstraintRuleDetail(ruleId);
  }

  /** P5-3：忽略草稿规则。将指纹写入 rejected_rule_fingerprints，删除草稿。 */
  ignoreDraftRule(ruleId: number): boolean {
    const db = getDatabase();
    const rule = db.prepare(`SELECT rule_description FROM constraint_rules WHERE id = ? AND source = 'auto_from_rejection'`).get(ruleId) as { rule_description: string } | undefined;
    if (!rule) return false;

    // 新草稿的描述不再承担机器元数据职责；优先从血缘里的当前
    // target/direction 重算指纹，旧草稿再回退到历史 [fp:] 标记。
    const source = db.prepare(`
      SELECT rec.action_target_code, rec.action_direction
        FROM constraint_rule_rejection_sources s
        JOIN recommendations rec ON rec.id = s.recommendation_id
       WHERE s.rule_id = ?
       ORDER BY s.recommendation_id
       LIMIT 1
    `).get(ruleId) as { action_target_code: string; action_direction: string } | undefined;
    const fpMatch = rule.rule_description?.match(/\[fp:([0-9a-f]+)\]/);
    const fingerprint = source
      ? this._rejectionFingerprint(source.action_target_code, source.action_direction)
      : (fpMatch ? fpMatch[1] : null);
    if (fingerprint) {
      db.prepare(`INSERT OR IGNORE INTO rejected_rule_fingerprints (fingerprint) VALUES (?)`).run(fingerprint);
    }
    const result = db.prepare(`DELETE FROM constraint_rules WHERE id = ?`).run(ruleId);
    return result.changes > 0;
  }

  /**
   * P5-3 / R14：仍有依据的待确认草稿 id。
   *
   * 判据是「**至少还有一条**来源驳回仍在、仍是 rejected、且其任务仍在」。取
   * `some` 而不是 `all`：三条驳回里删掉一条，那个模式并没有被推翻，草稿仍然成立；
   * 用 `all` 会让删一条来源就整条待办消失。
   *
   * 这是驳回沉淀的**唯一判据**——驾驶舱计数和规则中心列表都必须读它，否则会出现
   * "驾驶舱说 0、规则中心还列着一条可激活的草稿"这种两个面互相拆台的局面。
   */
  liveDraftRuleIds(): number[] {
    const db = getDatabase();
    return (db.prepare(`
      SELECT r.id AS id
        FROM constraint_rules r
       WHERE r.source = 'auto_from_rejection' AND r.enabled = 0
         AND EXISTS (
           SELECT 1
             FROM constraint_rule_rejection_sources s
             JOIN recommendations rec ON rec.id = s.recommendation_id
             JOIN analysis_tasks t     ON t.id  = rec.task_id
            WHERE s.rule_id = r.id AND rec.expert_decision_status = 'rejected'
         )
       ORDER BY r.id
    `).all() as Array<{ id: number }>).map(row => row.id);
  }

  /** P5-3：待确认草稿数量（= liveDraftRuleIds 的长度，两处共用同一判据）。 */
  countDraftRules(): number {
    return this.liveDraftRuleIds().length;
  }
}

export const ruleRepository = new RuleRepository();
