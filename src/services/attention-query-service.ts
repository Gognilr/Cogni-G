import Database from 'better-sqlite3';

export type AttentionSeverity = 'critical' | 'high' | 'medium';
export type AttentionAckState = 'open' | 'acknowledged' | 'muted' | 'claimed';

export interface AttentionQueryActor { id: number; role: string; }

export interface AttentionQueryResult {
  findings: Array<{
    findingKey: string;
    severity: AttentionSeverity;
    category: string;
    title: string;
    detail: string;
    taskId: number;
    taskCode: string;
    taskName: string;
    gotoPage: string;
    createdAt: string;
    ackState: AttentionAckState;
    ackUserName: string | null;
  }>;
  total: number;
  counts: { total: number; critical: number; high: number; medium: number; muted: number };
  limit: number;
  offset: number;
}

interface AttentionQueryParams { limit?: unknown; offset?: unknown; severity?: unknown; showMuted?: unknown; }

interface CandidateRow {
  id: number;
  task_id: number;
  goal_text: string | null;
  action_target_name: string | null;
  task_code: string;
  task_name: string;
  created_at: string;
  severity: AttentionSeverity;
  category: string;
  ack_state: AttentionAckState;
  ack_user_name: string | null;
}

const CANDIDATE_CTE = `
  WITH candidates AS (
    SELECT r.id, r.task_id, r.goal_text, r.action_target_name,
           r.created_at, t.task_code, t.task_name,
           CASE
             WHEN r.physics_check_passed = 0
               OR (r.block_reason IS NOT NULL AND r.block_reason != '') THEN 'critical'
             WHEN r.self_check_flag = 1 OR r.verification_verdict = 'contradicted' THEN 'high'
             ELSE 'medium'
           END AS severity,
           CASE
             WHEN r.physics_check_passed = 0
               OR (r.block_reason IS NOT NULL AND r.block_reason != '') THEN 'physics_block'
             WHEN r.verification_verdict = 'contradicted' THEN 'contradicted'
             WHEN r.self_check_flag = 1 THEN 'self_check'
             ELSE 'pending'
           END AS category,
           CASE WHEN a.ack_state IN ('open','acknowledged','muted','claimed')
                THEN a.ack_state ELSE 'open' END AS ack_state,
           a.ack_user_name
      FROM recommendations r
      JOIN analysis_tasks t ON t.id = r.task_id
 LEFT JOIN attention_acks a ON a.finding_key = ('rec:' || r.id)
     WHERE t.is_archived = 0
       AND (? = 1 OR t.creator_user_id = ?)
       AND (r.physics_check_passed = 0
         OR (r.block_reason IS NOT NULL AND r.block_reason != '')
         OR r.expert_decision_status = 'pending')
  )`;

function normalizeParams(rawParams?: unknown): {
  limit: number; offset: number; severity: AttentionSeverity | ''; showMuted: boolean;
} {
  const params = rawParams && typeof rawParams === 'object' ? rawParams as AttentionQueryParams : {};
  const requestedLimit = parseInt(String(params.limit == null ? 20 : params.limit), 10);
  const requestedOffset = parseInt(String(params.offset == null ? 0 : params.offset), 10);
  const severityValue = String(params.severity == null ? '' : params.severity);
  return {
    limit: Number.isFinite(requestedLimit) ? Math.max(5, Math.min(requestedLimit, 100)) : 20,
    offset: Number.isFinite(requestedOffset) ? Math.max(0, requestedOffset) : 0,
    severity: severityValue === 'critical' || severityValue === 'high' || severityValue === 'medium'
      ? severityValue : '',
    showMuted: params.showMuted === true,
  };
}

/** 权限、筛选均在 SQL 中完成后再分页，避免全量读取和内存切片。 */
export function queryAttentionOutstanding(
  db: Database.Database,
  actor: AttentionQueryActor,
  rawParams?: unknown,
): AttentionQueryResult {
  const normalized = normalizeParams(rawParams);
  const adminScope = actor.role === 'admin' ? 1 : 0;
  const filterArgs = [adminScope, actor.id, normalized.severity, normalized.severity, normalized.showMuted ? 1 : 0];

  const countRow = db.prepare(`${CANDIDATE_CTE}
    SELECT COUNT(*) AS total FROM candidates
     WHERE (? = '' OR severity = ?)
       AND (? = 1 OR ack_state != 'muted')
  `).get(...filterArgs) as { total: number };

  const counts = db.prepare(`${CANDIDATE_CTE}
    SELECT
      COALESCE(SUM(CASE WHEN ack_state NOT IN ('muted','acknowledged') THEN 1 ELSE 0 END), 0) AS total,
      COALESCE(SUM(CASE WHEN severity = 'critical' AND ack_state NOT IN ('muted','acknowledged') THEN 1 ELSE 0 END), 0) AS critical,
      COALESCE(SUM(CASE WHEN severity = 'high' AND ack_state NOT IN ('muted','acknowledged') THEN 1 ELSE 0 END), 0) AS high,
      COALESCE(SUM(CASE WHEN severity = 'medium' AND ack_state NOT IN ('muted','acknowledged') THEN 1 ELSE 0 END), 0) AS medium,
      COALESCE(SUM(CASE WHEN ack_state = 'muted' THEN 1 ELSE 0 END), 0) AS muted
      FROM candidates
  `).get(adminScope, actor.id) as AttentionQueryResult['counts'];

  const rows = db.prepare(`${CANDIDATE_CTE}
    SELECT id, task_id, goal_text, action_target_name, created_at,
           task_code, task_name, severity, category, ack_state, ack_user_name
      FROM candidates
     WHERE (? = '' OR severity = ?)
       AND (? = 1 OR ack_state != 'muted')
  ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 ELSE 2 END,
           created_at DESC, id DESC
     LIMIT ? OFFSET ?
  `).all(...filterArgs, normalized.limit, normalized.offset) as CandidateRow[];

  const findings = rows.map((row) => {
    let title: string;
    if (row.category === 'physics_block') title = '物理验证拦截：建议未通过安全/守恒校验';
    else if (row.category === 'contradicted') title = 'ML 交叉验证存疑：本地裁判与建议相悖';
    else if (row.category === 'self_check') title = '模型自检告警：建议可能触碰约束';
    else title = '待专家决策：分析建议等待二次博弈审批';
    return {
      findingKey: `rec:${row.id}`,
      severity: row.severity,
      category: row.category,
      title,
      detail: (row.goal_text || '') + (row.action_target_name ? ` · ${row.action_target_name}` : ''),
      taskId: row.task_id,
      taskCode: row.task_code,
      taskName: row.task_name,
      gotoPage: 'page-decision-center',
      createdAt: row.created_at,
      ackState: row.ack_state,
      ackUserName: row.ack_user_name || null,
    };
  });

  return { findings, total: countRow.total, counts, limit: normalized.limit, offset: normalized.offset };
}
