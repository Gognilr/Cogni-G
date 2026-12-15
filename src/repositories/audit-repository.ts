import { getDatabase, getArchiveDatabase, AUDIT_CHAIN_GENESIS, computeAuditEntryHash, appendChainedAuditRow, latestAuditArchiveAnchor } from '../main/database';
import { AuditLog, ExternalCallAudit, DesensitizationRule, DesensitizationStrategyTemplate, TaskFieldMapping } from '../shared/types';
import { AuditActionCode, CallStatus, DesensitizationStrategyType, TargetFieldCategory, TaskType } from '../shared/enums';
import type Database from 'better-sqlite3';

/** 策略模板可激活的合法 task_type 白名单 = 权威 TaskType 全集 ∪ 'global'（全局兜底）。
 *  随 TaskType 枚举自动扩展（V4.0 C2 起含 profit_max/energy_min/cost_min 价值优化 3 类）；
 *  与 app.js taskTypeLabels / 前端激活面板对齐，越界值阻断式报错，杜绝脏 task_type 落库。 */
const VALID_ACTIVATION_TASK_TYPES: ReadonlySet<string> = new Set<string>([...Object.values(TaskType), 'global']);

/** V6.7 J65：审计链断点的成因分型——只报 id 等于没报（照着修永远修不好）。 */
export type AuditChainBreakReason =
  | 'MISSING_CHAIN_FIELDS'
  | 'FORKED_FROM_GENESIS'
  | 'PREV_HASH_MISMATCH'
  | 'ENTRY_HASH_MISMATCH'
  | 'ARCHIVE_ANCHOR_MISMATCH';

export interface AuditChainVerification {
  ok: boolean;
  first_broken_id: number | null;
  total: number;
  verified: number;
  legacy_unverifiable?: number;
  broken_reason: AuditChainBreakReason | null;
  broken_action_code?: string;
  broken_created_at?: string;
  broken_detail?: string;
}

const auditReadStatements = new WeakMap<Database.Database, Map<string, Database.Statement>>();

function auditStatement(db: Database.Database, sql: string): Database.Statement {
  let statements = auditReadStatements.get(db);
  if (!statements) {
    statements = new Map();
    auditReadStatements.set(db, statements);
  }
  let statement = statements.get(sql);
  if (!statement) {
    statement = db.prepare(sql);
    statements.set(sql, statement);
  }
  return statement;
}

const AUDIT_COLUMNS = 'id, action_code, action_target_type, action_target_id, action_target_uuid, operator_name, detail_json, created_at, prev_hash, entry_hash';

/** 归档自愈完成前可能存在重叠，对用户查询以主库原件为准。 */
function auditReadSources() {
  const main = getDatabase();
  const archive = getArchiveDatabase();
  const firstMain = (auditStatement(main, 'SELECT MIN(id) AS id FROM audit_logs').get() as { id: number | null }).id;
  return [
    { db: main, table: 'audit_logs', conditions: [] as string[], parameters: [] as unknown[] },
    { db: archive, table: 'archived_audit_logs', conditions: firstMain === null ? [] : ['id < ?'],
      parameters: firstMain === null ? [] : [firstMain] },
  ];
}

function orderAuditLogs(left: AuditLog, right: AuditLog): number {
  return left.created_at === right.created_at ? right.id - left.id : left.created_at < right.created_at ? 1 : -1;
}

export class AuditRepository {
  /** F4：旧归档缺链字段时只出具只读迁移报告，绝不重写或伪造历史哈希。 */
  getArchiveVerificationReport(): { status: 'verifiable' | 'legacy_unverifiable'; archived_total: number; missing_chain_fields: number } {
    const row = getArchiveDatabase().prepare(`SELECT COUNT(*) AS total,
      SUM(CASE WHEN prev_hash IS NULL OR entry_hash IS NULL THEN 1 ELSE 0 END) AS missing
      FROM archived_audit_logs`).get() as { total: number; missing: number | null };
    const missing = Number(row.missing || 0);
    return { status: missing > 0 ? 'legacy_unverifiable' : 'verifiable', archived_total: Number(row.total || 0), missing_chain_fields: missing };
  }

  writeAuditLog(params: {
    action_code: AuditActionCode | string;
    action_target_type: string;
    /** 整数型实体传入真实 ID；UUID 实体（如图谱节点/边）可省略，默认 0 */
    action_target_id?: number;
    /** UUID 实体的标识符（图谱节点/边等用 UUID 作主键的对象） */
    action_target_uuid?: string | null;
    operator_name: string;
    detail_json?: string;
    /** 仅供合成历史审计种子使用；普通业务调用省略后取当前时间。 */
    created_at?: string;
  }, database?: Database.Database): AuditLog {
    // C6 等服务可能在注入的 SQLite 事务中写收据；允许显式传连接，
    // 保持既有调用默认走全局连接，且保证业务行与审计链同一事务提交。
    const db = database ?? getDatabase();
    // V6.7 J65：链的维护收在 `appendChainedAuditRow` 一处（`main/database.ts`）。
    // 此前本方法自带一份链实现，而另有四处旁路直接 INSERT 不写链字段——
    // 两份实现 + 四处旁路，正是审计链断掉几百次的原因。本方法现在只负责
    // 参数整形与返回完整行，不再自己算哈希。
    const written = appendChainedAuditRow(db, {
      action_code: params.action_code,
      action_target_type: params.action_target_type,
      action_target_id: params.action_target_id ?? 0,
      action_target_uuid: params.action_target_uuid ?? null,
      operator_name: params.operator_name,
      detail_json: params.detail_json || null,
      created_at: params.created_at,
    });
    return auditStatement(db, 'SELECT * FROM audit_logs WHERE id = ?').get(written.id) as AuditLog;
  }

  /** H2：全链校验，返回首个断裂点（正常则 first_broken_id = null）
   *  N-04：流式 iterate 替代全量 .all() 物化——审计行仅追加，长期可达数十万行，
   *  内存模型从 O(n) 物化改为 O(1) 逐行处理；total 由 COUNT(*) 单独获取。 */
  verifyChain(): AuditChainVerification {
    const db = getDatabase();
    const archiveDb = getArchiveDatabase();
    const SELECT_COLS = 'SELECT ' + AUDIT_COLUMNS + ' FROM';
    const { c: archiveTotal, lastId } = archiveDb.prepare('SELECT COUNT(*) AS c, COALESCE(MAX(id), 0) AS lastId FROM archived_audit_logs')
      .get() as { c: number; lastId: number };
    const mainTotal = (db.prepare('SELECT COUNT(*) AS c FROM audit_logs WHERE id > ?').get(lastId) as { c: number }).c;
    const total = archiveTotal + mainTotal;
    let prevHash = AUDIT_CHAIN_GENESIS;
    let verified = 0;
    // V6.7 J65：断点必须**指名真因**。只回一个 id 时，看的人无从判断是"这一行被改过"
    // 还是"上一行没封链导致本行从创世重新起链"——两者的修法完全不同。
    const broken = (
      row: AuditLog, reason: AuditChainBreakReason, extra?: Partial<AuditChainVerification>,
    ): AuditChainVerification => ({
      ok: false, first_broken_id: row.id, total, verified,
      broken_reason: reason,
      broken_action_code: row.action_code,
      broken_created_at: row.created_at,
      broken_detail: reason === 'FORKED_FROM_GENESIS'
        ? '本行的 prev_hash 等于创世锚，但它不是第一行——说明写它时链尾是未封链行，写入方从创世重新起链'
        : reason === 'MISSING_CHAIN_FIELDS'
          ? '本行没有 prev_hash / entry_hash——写入方绕过了 appendChainedAuditRow'
          : reason === 'PREV_HASH_MISMATCH'
            ? '本行的 prev_hash 与上一行的 entry_hash 对不上——链在此处被改写或被插入过行'
            : '本行内容重算出的 entry_hash 与存档不一致——该行的字段被改过',
      ...extra,
    });
    const classify = (row: AuditLog): AuditChainBreakReason => (
      row.prev_hash === AUDIT_CHAIN_GENESIS ? 'FORKED_FROM_GENESIS' : 'PREV_HASH_MISMATCH');

    const archivedById = archiveDb.prepare(SELECT_COLS + ' archived_audit_logs WHERE id=?');
    const anchor = latestAuditArchiveAnchor(db);
    if (anchor) {
      const archived = archivedById.get(anchor.archive_last_id) as AuditLog | undefined;
      if (!archived || archived.entry_hash !== anchor.archive_last_hash) {
        return {
          ok: false, first_broken_id: anchor.archive_last_id, total, verified,
          broken_reason: 'ARCHIVE_ANCHOR_MISMATCH', broken_detail: '主库记录的归档锚点在归档库中缺失或哈希不一致',
        };
      }
    }
    for (const row of archiveDb.prepare(`${SELECT_COLS} archived_audit_logs ORDER BY id ASC`).iterate() as unknown as Iterable<AuditLog>) {
      if (!row.prev_hash || !row.entry_hash) {
        return broken(row, 'MISSING_CHAIN_FIELDS', { legacy_unverifiable: archiveTotal - verified });
      }
      if (row.prev_hash !== prevHash) return broken(row, classify(row));
      const expected = computeAuditEntryHash(prevHash, row.id, row.action_code, row.action_target_type, row.action_target_id, row.action_target_uuid, row.operator_name, row.detail_json, row.created_at);
      if (row.entry_hash !== expected) return broken(row, 'ENTRY_HASH_MISMATCH');
      prevHash = row.entry_hash; verified++;
    }
    for (const row of db.prepare(`${SELECT_COLS} audit_logs ORDER BY id ASC`).iterate() as unknown as Iterable<AuditLog>) {
      if (row.id <= lastId) {
        const archived = archivedById.get(row.id) as AuditLog | undefined;
        if (!archived || (Object.keys(archived) as Array<keyof AuditLog>).some(key => archived[key] !== row[key])) {
          return broken(row, 'ARCHIVE_ANCHOR_MISMATCH', { broken_detail: '归档与主库中的重叠记录内容不一致' });
        }
        continue;
      }
      if (!row.prev_hash || !row.entry_hash) return broken(row, 'MISSING_CHAIN_FIELDS');
      // prev_hash 字段本身也需要一致
      if (row.prev_hash !== prevHash) return broken(row, classify(row));
      const expected = computeAuditEntryHash(
        prevHash, row.id, row.action_code, row.action_target_type,
        row.action_target_id, row.action_target_uuid, row.operator_name, row.detail_json, row.created_at,
      );
      if (row.entry_hash !== expected) return broken(row, 'ENTRY_HASH_MISMATCH');
      prevHash = row.entry_hash as string;
      verified++;
    }
    return { ok: true, first_broken_id: null, total, verified, broken_reason: null };
  }

  listAuditLogsByTask(taskId: number): AuditLog[] {
    // 归档先追加连续前缀，再从主库删除。分界和主库明细必须在同一读事务内；
    // 已在结案或导出事务内时沿用它，不另取时点。仍只读 analysis_task：
    // task 同时承载拒绝访问、管理员直通等不属于任务明细的审计。
    const main = getDatabase();
    const read = () => auditReadSources().flatMap(({ db, table, conditions, parameters }) => {
      if (table === 'archived_audit_logs' && !conditions.length &&
          auditStatement(main, "SELECT 1 FROM sqlite_master WHERE type='table' AND name='sqlite_sequence'").get()) {
        // 主库已全部搬空时没有 MIN(id)。以本次快照的自增高水位为界，不能带入
        // 快照之后新写入又被搬走的行；老库无高水位时保留原有历史可见性。
        const last = auditStatement(main, "SELECT seq FROM sqlite_sequence WHERE name='audit_logs'").get() as { seq: number } | undefined;
        if (last) {
          conditions.push('id <= ?');
          parameters.push(last.seq);
        }
      }
      conditions.push("action_target_type = 'analysis_task'", 'action_target_id = ?');
      return auditStatement(db, `SELECT ${AUDIT_COLUMNS} FROM ${table} WHERE ${conditions.join(' AND ')}`)
        .all(...parameters, taskId) as AuditLog[];
    });
    return (main.inTransaction ? read() : main.transaction(read)()).sort(orderAuditLogs);
  }

  countHighRiskAuditActions(from: string, to: string): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const { db, table, conditions, parameters } of auditReadSources()) {
      conditions.push('created_at >= ?', 'created_at <= ?', `(action_code LIKE 'capability!_%' ESCAPE '!'
        OR action_code IN ('GRAPH_NODE_ADDED','GRAPH_NODE_DELETED','GRAPH_EDGE_ADDED','GRAPH_EDGE_DELETED',
                          'HISTORIAN_IMPORT','HISTORIAN_DELETE','INDUSTRY_PACK_IMPORTED',
                          'CONSTRAINT_RULE_DELETED','DESEN_RULE_DELETED','DATABASE_BACKUP_RESTORED',
                          'DATABASE_CLEARED','OFFLINE_CDP_EXPORTED','LAB_REPORT_WRITE_TASK','execution_feedback_submitted',
                          'HANDOVER_FACTS_IMPORTED','SOURCE_MAPPING_REVISION_PUBLISHED'))`);
      const rows = auditStatement(db, `SELECT action_code, COUNT(*) AS n FROM ${table}
        WHERE ${conditions.join(' AND ')} GROUP BY action_code`)
        .all(...parameters, from, to) as Array<{ action_code: string; n: number }>;
      for (const { action_code, n } of rows) counts[action_code] = (counts[action_code] ?? 0) + n;
    }
    return counts;
  }

  hasConfirmedOutboundForTaskProcess(taskId: number): boolean {
    const ids = new Set((auditStatement(getDatabase(), `SELECT id FROM analysis_tasks
      WHERE process_code = (SELECT process_code FROM analysis_tasks WHERE id = ?)`)
      .all(taskId) as Array<{ id: number }>).map(task => task.id));
    if (!ids.size) return false;
    for (const { db, table, conditions, parameters } of auditReadSources()) {
      conditions.push("action_code = 'OUTBOUND_PREVIEW_CONFIRMED'", "action_target_type = 'analysis_task'");
      for (const row of auditStatement(db, `SELECT DISTINCT action_target_id FROM ${table} WHERE ${conditions.join(' AND ')}`)
        .iterate(...parameters) as Iterable<{ action_target_id: number }>) {
        if (ids.has(row.action_target_id)) return true;
      }
    }
    return false;
  }

  listAuditLogs(params: {
    limit?: number;
    offset?: number;
    action_code?: string;
    operator_name?: string;
    from?: string;
    to?: string;
  }): { logs: AuditLog[]; total: number } {
    const conditions: string[] = [];
    const values: unknown[] = [];
    if (params.action_code) { conditions.push('action_code = ?'); values.push(params.action_code); }
    if (params.operator_name && params.operator_name.trim()) {
      conditions.push('operator_name LIKE ?');
      values.push('%' + params.operator_name.trim() + '%');
    }
    if (params.from) { conditions.push('julianday(created_at) >= julianday(?)'); values.push(params.from); }
    if (params.to) { conditions.push('julianday(created_at) < julianday(?)'); values.push(params.to); }
    const limit = Math.max(1, params.limit || 30);
    const offset = Math.max(0, params.offset || 0);
    let total = 0;
    const rows = auditReadSources().flatMap(source => {
      const filters = [...source.conditions, ...conditions];
      const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
      const args = [...source.parameters, ...values];
      total += (auditStatement(source.db, `SELECT COUNT(*) AS count FROM ${source.table} ${where}`).get(...args) as { count: number }).count;
      return auditStatement(source.db, `SELECT ${AUDIT_COLUMNS} FROM ${source.table} ${where} ORDER BY created_at DESC, id DESC LIMIT ?`)
        .all(...args, limit + offset) as AuditLog[];
    });
    return { logs: rows.sort(orderAuditLogs).slice(offset, offset + limit), total };
  }

  /**
   * QW1：「清除备份历史」的仅追加实现。
   *
   * 备份历史并非独立表，而是 audit_logs 里 detail_json 含 database_backup 的审计行。此前的实现直接
   * `DELETE FROM audit_logs …`，会从哈希链中间挖掉若干行 → verifyChain 永久报断裂（用户清一次备份
   * 历史就把自己的审计链"证伪"了）。改为**追加一条清除标记**并由 listBackupHistory 按标记时间过滤：
   * 用户意图（历史不再展示）得到满足，链一字未动，且"谁在何时清了历史"本身进入审计。
   */
  clearBackupHistory(operatorName: string): { cleared_before: string } {
    const cutoff = new Date().toISOString();
    // 标记行的 detail_json 刻意不含 'database_backup' 字样，否则会被 listBackupHistory 当成备份事件展示。
    this.writeAuditLog({
      action_code: 'BACKUP_HISTORY_CLEARED',
      action_target_type: 'system',
      action_target_id: 0,
      operator_name: operatorName,
      detail_json: JSON.stringify({ event: 'backup_history_cleared', cleared_before: cutoff }),
    });
    return { cleared_before: cutoff };
  }

  /**
   * QW1：最近一次「清除备份历史」标记的行 id（无标记则 null）。
   * 刻意用 id 而非 created_at 作分界——created_at 走 `datetime('now')` 为**秒级**粒度，
   * 同一秒内清除后立即产生的备份事件会与标记时间戳字符串相等，被 strict `>` 过滤误删而静默不可见。
   * id 单调自增，插入晚于标记的行 id 必更大，边界稳健不受时钟粒度影响。
   */
  private getBackupHistoryCutoffId(): number | null {
    return Math.max(0, ...auditReadSources().map(({ db, table, conditions, parameters }) => {
      conditions.push("action_code = 'BACKUP_HISTORY_CLEARED'");
      const row = auditStatement(db, `SELECT MAX(id) AS cutoff_id FROM ${table} WHERE ${conditions.join(' AND ')}`)
        .get(...parameters) as { cutoff_id: number | null };
      return row.cutoff_id ?? 0;
    })) || null;
  }

  listBackupHistory(limit = 1000): Array<{ event: string; file: string; operator: string; created_at: string }> {
    // 取全量备份事件（按时间倒序），再在内存里施加保留策略，避免 SQL LIMIT 过早截断手动备份。
    // QW1：早于最近一次清除标记的事件不再展示（审计行本身仍在链上，仅不展示）。
    const cutoffId = this.getBackupHistoryCutoffId();
    const rows = auditReadSources().flatMap(({ db, table, conditions, parameters }) => {
      conditions.push("action_target_type = 'system'", "detail_json LIKE '%database_backup%'", 'id > ?');
      return auditStatement(db, `SELECT id, operator_name, detail_json, created_at FROM ${table}
        WHERE ${conditions.join(' AND ')} ORDER BY id DESC LIMIT ?`)
        .all(...parameters, cutoffId ?? 0, limit) as AuditLog[];
    }).sort((left, right) => right.id - left.id).slice(0, limit);
    const mapped = rows.map(r => {
      try {
        const d = JSON.parse(r.detail_json || '{}');
        return { event: d.event || 'backup', file: d.backup_file || '-', operator: r.operator_name, created_at: r.created_at };
      } catch {
        return { event: 'backup', file: '-', operator: r.operator_name, created_at: r.created_at };
      }
    });
    // 【#B3-2 保留策略】自动备份（文件名前缀 auto-backup- 或操作人含「自动备份」）仅保留最新 10 条；
    // 手动备份/恢复事件全保留。mapped 已按 created_at 倒序，顺序扫描即保留最近的自动备份。
    const AUTO_BACKUP_KEEP = 10;
    let autoSeen = 0;
    const result: Array<{ event: string; file: string; operator: string; created_at: string }> = [];
    for (const r of mapped) {
      const isAuto = (typeof r.file === 'string' && r.file.startsWith('auto-backup-')) ||
                     (typeof r.operator === 'string' && r.operator.indexOf('自动备份') >= 0);
      if (isAuto) {
        if (autoSeen >= AUTO_BACKUP_KEEP) continue;
        autoSeen++;
      }
      result.push(r);
    }
    return result;
  }

  createExternalCallAudit(params: {
    task_id: number;
    request_id: string;
    endpoint_name: string;
    request_payload_hash: string;
    request_payload_preview?: string;
    call_status: CallStatus;
    prompt_template_code?: string;
    prompt_template_version?: string;
    rendered_prompt_hash?: string;
  }): ExternalCallAudit {
    const db = getDatabase();
    const now = new Date().toISOString();
    const result = db.prepare(`
      INSERT INTO external_call_audits (task_id, request_id, endpoint_name, request_payload_hash,
        request_payload_preview, call_status, prompt_template_code, prompt_template_version, rendered_prompt_hash, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      params.task_id, params.request_id, params.endpoint_name, params.request_payload_hash,
      params.request_payload_preview || null, params.call_status,
      params.prompt_template_code || null, params.prompt_template_version || null,
      params.rendered_prompt_hash || null, now
    );
    return db.prepare('SELECT * FROM external_call_audits WHERE id = ?').get(result.lastInsertRowid) as ExternalCallAudit;
  }

  updateExternalCallAudit(auditId: number, updates: {
    response_payload_preview?: string;
    http_status?: number;
    call_status?: CallStatus;
    error_message?: string;
    duration_ms?: number;
  }): ExternalCallAudit | null {
    const db = getDatabase();
    const fields: string[] = [];
    const values: unknown[] = [];

    if (updates.response_payload_preview !== undefined) { fields.push('response_payload_preview = ?'); values.push(updates.response_payload_preview); }
    if (updates.http_status !== undefined) { fields.push('http_status = ?'); values.push(updates.http_status); }
    if (updates.call_status !== undefined) { fields.push('call_status = ?'); values.push(updates.call_status); }
    if (updates.error_message !== undefined) { fields.push('error_message = ?'); values.push(updates.error_message); }
    if (updates.duration_ms !== undefined) { fields.push('duration_ms = ?'); values.push(updates.duration_ms); }

    if (fields.length === 0) return db.prepare('SELECT * FROM external_call_audits WHERE id = ?').get(auditId) as ExternalCallAudit;
    values.push(auditId);
    db.prepare(`UPDATE external_call_audits SET ${fields.join(', ')} WHERE id = ?`).run(...values);
    return db.prepare('SELECT * FROM external_call_audits WHERE id = ?').get(auditId) as ExternalCallAudit;
  }

  listExternalCallAudits(params: {
    task_id?: number;
    call_status?: CallStatus;
    date_from?: string;
    date_to?: string;
    limit?: number;
    offset?: number;
  }, access?: { ownerUserId?: number }): { audits: Array<ExternalCallAudit & { task_code: string | null }>; total: number } {
    const db = getDatabase();
    const conditions: string[] = [];
    const values: unknown[] = [];

    // #15②：JOIN analysis_tasks 以回带 task_code（用户在任务中心只见 task_code，内部自增 id 无法核对）。
    if (params.task_id) { conditions.push('a.task_id = ?'); values.push(params.task_id); }
    if (params.call_status) { conditions.push('a.call_status = ?'); values.push(params.call_status); }
    if (params.date_from) { conditions.push('a.created_at >= ?'); values.push(params.date_from); }
    if (params.date_to) { conditions.push('a.created_at <= ?'); values.push(params.date_to); }
    // S4：operator 的外发审计集合只能读取本人任务。ownerUserId 只由主进程 IPC
    // 会话注入，绝不采用 renderer 可伪造的筛选字段；无 task 关联的孤儿行也不向 operator 暴露。
    if (access?.ownerUserId != null) { conditions.push('t.creator_user_id = ?'); values.push(access.ownerUserId); }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = params.limit || 50;
    const offset = params.offset || 0;

    const countRow = db.prepare(`
      SELECT COUNT(*) as count
        FROM external_call_audits a
   LEFT JOIN analysis_tasks t ON t.id = a.task_id
        ${whereClause}
    `).get(...values) as { count: number };
    const rows = db.prepare(
      `SELECT a.*, t.task_code AS task_code
         FROM external_call_audits a
         LEFT JOIN analysis_tasks t ON t.id = a.task_id
         ${whereClause} ORDER BY a.created_at DESC LIMIT ? OFFSET ?`
    ).all(...values, limit, offset) as Array<ExternalCallAudit & { task_code: string | null }>;

    return { audits: rows, total: countRow.count };
  }

  getExternalCallAuditDetail(auditId: number): ExternalCallAudit | null {
    const db = getDatabase();
    return (db.prepare('SELECT * FROM external_call_audits WHERE id = ?').get(auditId) as ExternalCallAudit) || null;
  }

  createDesensitizationRule(data: Omit<DesensitizationRule, 'id' | 'created_at' | 'updated_at'> & { match_mode?: string; match_standard_type?: string; match_sensitivity_level?: string }): DesensitizationRule {
    const db = getDatabase();
    const now = new Date().toISOString();
    const result = db.prepare(`
      INSERT INTO desensitization_rules (rule_code, target_field_code, target_field_category, alias_field_name,
        strategy_type, allow_external_send, strategy_config_json, enabled, created_at, updated_at,
        match_mode, match_standard_type, match_sensitivity_level)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(data.rule_code, data.target_field_code || '', data.target_field_category || '',
      data.alias_field_name || null, data.strategy_type,
      data.allow_external_send ? 1 : 0, data.strategy_config_json || null, data.enabled ? 1 : 0, now, now,
      data.match_mode || 'field_exact', data.match_standard_type || null, data.match_sensitivity_level || null);
    return db.prepare('SELECT * FROM desensitization_rules WHERE id = ?').get(result.lastInsertRowid) as DesensitizationRule;
  }

  listDesensitizationRules(): DesensitizationRule[] {
    const db = getDatabase();
    return db.prepare('SELECT * FROM desensitization_rules ORDER BY target_field_category, target_field_code').all() as DesensitizationRule[];
  }

  updateDesensitizationRule(id: number, data: Partial<DesensitizationRule>): DesensitizationRule | null {
    // 安全修复：显式字段白名单，防止动态列名注入（审计报告 #8）
    // P4-1 增补 strategy_config_json（基准来源等策略配置）；同时补齐 match_mode 三列——
    // 编辑表单一直在提交这三列但此前被白名单静默跳过（匹配模式修改不持久化的预存缺陷）
    const ALLOWED_RULE_COLS = new Set([
      'target_field_category', 'target_field_code', 'alias_field_name',
      'strategy_type', 'replacement_value', 'allow_external_send', 'enabled', 'notes',
      'strategy_config_json', 'match_mode', 'match_standard_type', 'match_sensitivity_level',
    ]);
    const db = getDatabase();
    const now = new Date().toISOString();
    const fields: string[] = [];
    const values: unknown[] = [];
    for (const [key, val] of Object.entries(data)) {
      if (!ALLOWED_RULE_COLS.has(key)) continue;  // 非白名单列直接跳过
      fields.push(`${key} = ?`);
      values.push(['allow_external_send', 'enabled'].includes(key) ? (val ? 1 : 0) : val);
    }
    if (fields.length === 0) return db.prepare('SELECT * FROM desensitization_rules WHERE id = ?').get(id) as DesensitizationRule;
    fields.push('updated_at = ?');
    values.push(now, id);
    db.prepare(`UPDATE desensitization_rules SET ${fields.join(', ')} WHERE id = ?`).run(...values);
    return db.prepare('SELECT * FROM desensitization_rules WHERE id = ?').get(id) as DesensitizationRule;
  }

  // 问题#14①：删除脱敏规则（列表新增删除按钮，需 Capability Token 二次确认在 IPC 层校验）
  deleteDesensitizationRule(id: number): boolean {
    const db = getDatabase();
    const result = db.prepare('DELETE FROM desensitization_rules WHERE id = ?').run(id);
    return result.changes > 0;
  }

  createStrategyTemplate(data: Omit<DesensitizationStrategyTemplate, 'id' | 'created_at' | 'updated_at'>): DesensitizationStrategyTemplate {
    const db = getDatabase();
    const now = new Date().toISOString();
    const result = db.prepare(`
      INSERT INTO desensitization_strategy_templates (template_code, template_name, scenario_type, description, enabled, rule_ids_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      data.template_code, data.template_name, data.scenario_type, data.description,
      data.enabled ? 1 : 0, JSON.stringify(data.rule_ids), now, now
    );
    const row = db.prepare('SELECT * FROM desensitization_strategy_templates WHERE id = ?').get(result.lastInsertRowid) as any;
    return {
      ...row,
      rule_ids: JSON.parse(row.rule_ids_json || '[]'),
      enabled: !!row.enabled
    };
  }

  getStrategyTemplateById(id: number): DesensitizationStrategyTemplate | null {
    const db = getDatabase();
    const row = db.prepare('SELECT * FROM desensitization_strategy_templates WHERE id = ?').get(id) as any;
    if (!row) return null;
    return { ...row, rule_ids: JSON.parse(row.rule_ids_json || '[]'), enabled: !!row.enabled };
  }

  listStrategyTemplates(): DesensitizationStrategyTemplate[] {
    const db = getDatabase();
    const rows = db.prepare('SELECT * FROM desensitization_strategy_templates ORDER BY template_name').all() as any[];
    return rows.map(row => ({
      ...row,
      rule_ids: JSON.parse(row.rule_ids_json || '[]'),
      enabled: !!row.enabled
    }));
  }

  updateStrategyTemplate(id: number, data: Partial<Omit<DesensitizationStrategyTemplate, 'id' | 'created_at' | 'updated_at'>>): DesensitizationStrategyTemplate | null {
    // 安全修复：显式字段白名单，防止动态列名注入（审计报告 #8）
    const ALLOWED_TMPL_COLS = new Set([
      'template_code', 'template_name', 'scenario_type', 'description', 'enabled', 'rule_ids',
    ]);
    const db = getDatabase();
    const now = new Date().toISOString();
    const fields: string[] = [];
    const values: unknown[] = [];
    for (const [key, val] of Object.entries(data)) {
      if (!ALLOWED_TMPL_COLS.has(key)) continue;  // 非白名单列直接跳过
      if (key === 'rule_ids') {
        fields.push('rule_ids_json = ?');
        values.push(JSON.stringify(val));
      } else if (key === 'enabled') {
        fields.push('enabled = ?');
        values.push(val ? 1 : 0);
      } else {
        fields.push(`${key} = ?`);
        values.push(val);
      }
    }
    if (fields.length === 0) {
      const row = db.prepare('SELECT * FROM desensitization_strategy_templates WHERE id = ?').get(id) as any;
      return row ? { ...row, rule_ids: JSON.parse(row.rule_ids_json || '[]'), enabled: !!row.enabled } : null;
    }
    fields.push('updated_at = ?');
    values.push(now, id);
    db.prepare(`UPDATE desensitization_strategy_templates SET ${fields.join(', ')} WHERE id = ?`).run(...values);
    const row = db.prepare('SELECT * FROM desensitization_strategy_templates WHERE id = ?').get(id) as any;
    return row ? { ...row, rule_ids: JSON.parse(row.rule_ids_json || '[]'), enabled: !!row.enabled } : null;
  }

  /**
   * 按字段 upsert 脱敏规则：已存在则更新策略，不存在则新建
   */
  upsertRuleForField(
    category: string,
    fieldCode: string,
    strategyType: string,
    allowExternalSend: boolean,
    configJson?: string
  ): DesensitizationRule {
    const db = getDatabase();
    const now = new Date().toISOString();
    const existing = db.prepare(
      'SELECT * FROM desensitization_rules WHERE target_field_category = ? AND target_field_code = ?'
    ).get(category, fieldCode) as DesensitizationRule | undefined;

    if (existing) {
      db.prepare(
        `UPDATE desensitization_rules SET strategy_type = ?, allow_external_send = ?, strategy_config_json = ?, enabled = 1, updated_at = ? WHERE id = ?`
      ).run(strategyType, allowExternalSend ? 1 : 0, configJson || null, now, existing.id);
      return db.prepare('SELECT * FROM desensitization_rules WHERE id = ?').get(existing.id) as DesensitizationRule;
    } else {
      const ruleCode = `field_${category}_${fieldCode}`;
      const result = db.prepare(`
        INSERT INTO desensitization_rules (rule_code, target_field_code, target_field_category, alias_field_name,
          strategy_type, allow_external_send, strategy_config_json, enabled, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
      `).run(ruleCode, fieldCode, category, null, strategyType, allowExternalSend ? 1 : 0, configJson || null, now, now);
      return db.prepare('SELECT * FROM desensitization_rules WHERE id = ?').get(result.lastInsertRowid) as DesensitizationRule;
    }
  }

  createTaskFieldMapping(data: Omit<TaskFieldMapping, 'id' | 'created_at'>): TaskFieldMapping {
    const db = getDatabase();
    const now = new Date().toISOString();
    const result = db.prepare(`
      INSERT INTO task_field_mappings (task_id, external_call_id, target_field_category, original_field_code,
        original_field_name, original_value, desensitized_value, strategy_type, strategy_params_json, correlation_group_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      data.task_id, data.external_call_id, data.target_field_category, data.original_field_code,
      data.original_field_name, data.original_value, data.desensitized_value, data.strategy_type,
      data.strategy_params_json, data.correlation_group_id, now
    );
    return db.prepare('SELECT * FROM task_field_mappings WHERE id = ?').get(result.lastInsertRowid) as TaskFieldMapping;
  }

  createTaskFieldMappings(mappings: Omit<TaskFieldMapping, 'id' | 'created_at'>[]): void {
    const db = getDatabase();
    const stmt = db.prepare(`
      INSERT INTO task_field_mappings (task_id, external_call_id, target_field_category, original_field_code,
        original_field_name, original_value, desensitized_value, strategy_type, strategy_params_json, correlation_group_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const now = new Date().toISOString();
    for (const data of mappings) {
      stmt.run(
        data.task_id, data.external_call_id, data.target_field_category, data.original_field_code,
        data.original_field_name, data.original_value, data.desensitized_value, data.strategy_type,
        data.strategy_params_json, data.correlation_group_id, now
      );
    }
  }

  listTaskFieldMappings(taskId: number): TaskFieldMapping[] {
    const db = getDatabase();
    return db.prepare(
      'SELECT * FROM task_field_mappings WHERE task_id = ? ORDER BY created_at DESC'
    ).all(taskId) as TaskFieldMapping[];
  }

  deleteTaskFieldMappings(taskId: number): void {
    const db = getDatabase();
    db.prepare('DELETE FROM task_field_mappings WHERE task_id = ?').run(taskId);
  }

  /**
   * 严重问题1.2：清理同任务的旧映射记录
   * @param taskId 任务ID
   * @param externalCallId 指定调用ID则只清理该调用产生的；不指定则清理 external_call_id IS NULL 的（即新一轮调用前的孤儿记录）
   */
  clearTaskFieldMappings(taskId: number, externalCallId?: number): void {
    const db = getDatabase();
    if (externalCallId !== undefined && externalCallId !== null) {
      db.prepare('DELETE FROM task_field_mappings WHERE task_id = ? AND external_call_id = ?').run(taskId, externalCallId);
    } else {
      // 清理本任务下尚未关联到具体调用的映射（即上次失败/中途残留的）
      db.prepare('DELETE FROM task_field_mappings WHERE task_id = ? AND external_call_id IS NULL').run(taskId);
    }
  }
  // ─── 字段分级矩阵（field_classification）────────────────────────────────

  listFieldClassifications(): Array<{
    id: number; field_code: string; field_category: string;
    classification: string; restore_whitelist: number;
    external_send_allowed: number; notes: string | null; updated_at: string;
    enabled: number;
    is_economic_secret: number;
    field_name?: string | null; unit?: string | null;
  }> {
    const db = getDatabase();
    // LEFT JOIN field_dictionary 取可读字段名/单位（字段分级矩阵 UI 用 field_name 展示，
    // 否则只能回退显示 field_code 两列；JOIN 不影响无字典记录的字段，name 为 null 即回退）
    return db.prepare(`
      SELECT fc.*, fd.field_name AS field_name, fd.unit AS unit,
             CASE WHEN
               EXISTS (SELECT 1 FROM field_economics fe WHERE fe.field_code = fc.field_code)
               OR EXISTS (SELECT 1 FROM econ_field_links efl WHERE efl.field_code = fc.field_code)
             THEN 1 ELSE 0 END AS is_economic_secret
      FROM field_classification fc
      LEFT JOIN field_dictionary fd ON fd.field_code = fc.field_code
      ORDER BY fc.field_code
    `).all() as any[];
  }

  getFieldClassification(fieldCode: string): {
    id: number; field_code: string; field_category: string;
    classification: string; restore_whitelist: number;
    external_send_allowed: number; notes: string | null; updated_at: string;
    enabled: number;
  } | null {
    const db = getDatabase();
    // 仅返回启用中的分级：禁用行在脱敏管道里视为"未配置"，回退默认策略
    //（与脱敏规则禁用语义一致）。UI 列表用 listFieldClassifications 仍可见禁用行。
    return (db.prepare('SELECT * FROM field_classification WHERE field_code = ? AND (enabled IS NULL OR enabled = 1)').get(fieldCode) as any) || null;
  }

  /** 启用/禁用某字段分级。返回是否真的更新了一行。 */
  setFieldClassificationEnabled(fieldCode: string, enabled: boolean): boolean {
    const db = getDatabase();
    if (!enabled && this.isEconomicConfidentialField(fieldCode)) {
      throw new Error('经济机密字段必须保持启用，禁用会绕过 P0 强制屏蔽');
    }
    const info = db.prepare('UPDATE field_classification SET enabled = ?, updated_at = ? WHERE field_code = ?')
      .run(enabled ? 1 : 0, new Date().toISOString(), fieldCode);
    return info.changes > 0;
  }

  /** C1：field_economics / econ_field_links 涉及字段均视为经济机密字段。 */
  isEconomicConfidentialField(fieldCode: string): boolean {
    if (!fieldCode) return false;
    const db = getDatabase();
    try {
      const row = db.prepare(`
        SELECT 1 AS hit
        WHERE EXISTS (SELECT 1 FROM field_economics WHERE field_code = ?)
           OR EXISTS (SELECT 1 FROM econ_field_links WHERE field_code = ?)
      `).get(fieldCode, fieldCode) as { hit: number } | undefined;
      return !!row;
    } catch {
      return false;
    }
  }

  /**
   * C1：一键把经济字段标为 C 类并强制 enabled=1。
   * 来源包括字段级经济系数（field_economics）与价格账套字段绑定（econ_field_links）。
   */
  markEconomicFieldsConfidential(): { count: number; field_codes: string[] } {
    const db = getDatabase();
    const rows = db.prepare(`
      SELECT DISTINCT src.field_code,
             COALESCE(NULLIF(fd.field_category, ''), 'process_metric') AS field_category
      FROM (
        SELECT field_code FROM field_economics
        UNION
        SELECT field_code FROM econ_field_links
      ) src
      LEFT JOIN field_dictionary fd ON fd.field_code = src.field_code
      WHERE src.field_code IS NOT NULL AND trim(src.field_code) <> ''
      ORDER BY src.field_code
    `).all() as Array<{ field_code: string; field_category: string }>;

    const stmt = db.prepare(`
      INSERT INTO field_classification
        (field_code, field_category, classification, restore_whitelist, external_send_allowed, notes, updated_at, enabled)
      VALUES (?, ?, 'C', 0, 0, ?, ?, 1)
      ON CONFLICT(field_code) DO UPDATE SET
        field_category = excluded.field_category,
        classification = 'C',
        restore_whitelist = 0,
        external_send_allowed = 0,
        notes = excluded.notes,
        updated_at = excluded.updated_at,
        enabled = 1
    `);
    const note = 'V4.0 C1：经济字段，本地核算，永不出境';
    const now = new Date().toISOString();
    const tx = db.transaction((items: typeof rows) => {
      for (const r of items) stmt.run(r.field_code, r.field_category || 'process_metric', note, now);
    });
    tx(rows);
    return { count: rows.length, field_codes: rows.map(r => r.field_code) };
  }

  upsertFieldClassification(params: {
    field_code: string;
    field_category: string;
    classification: 'A' | 'B' | 'C';
    notes?: string;
  }): void {
    const db = getDatabase();
    // A: 必须可还原，可外发 | B: 仅标签，可外发 | C: 绝不外发
    const restoreWhitelist = params.classification === 'A' ? 1 : 0;
    const externalSendAllowed = params.classification === 'C' ? 0 : 1;
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO field_classification (field_code, field_category, classification, restore_whitelist, external_send_allowed, notes, updated_at, enabled)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1)
      ON CONFLICT(field_code) DO UPDATE SET
        field_category = excluded.field_category,
        classification = excluded.classification,
        restore_whitelist = excluded.restore_whitelist,
        external_send_allowed = excluded.external_send_allowed,
        notes = excluded.notes,
        updated_at = excluded.updated_at,
        enabled = CASE WHEN excluded.external_send_allowed = 0 THEN 1 ELSE field_classification.enabled END
    `).run(
      params.field_code, params.field_category, params.classification,
      restoreWhitelist, externalSendAllowed, params.notes || null, now
    );
  }

  batchUpsertFieldClassifications(items: Array<{
    field_code: string;
    field_category: string;
    classification: 'A' | 'B' | 'C';
    notes?: string;
  }>): void {
    const db = getDatabase();
    const stmt = db.prepare(`
      INSERT INTO field_classification (field_code, field_category, classification, restore_whitelist, external_send_allowed, notes, updated_at, enabled)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1)
      ON CONFLICT(field_code) DO UPDATE SET
        field_category = excluded.field_category,
        classification = excluded.classification,
        restore_whitelist = excluded.restore_whitelist,
        external_send_allowed = excluded.external_send_allowed,
        notes = excluded.notes,
        updated_at = excluded.updated_at,
        enabled = CASE WHEN excluded.external_send_allowed = 0 THEN 1 ELSE field_classification.enabled END
    `);
    const insertMany = db.transaction((rows: typeof items) => {
      const now = new Date().toISOString();
      for (const p of rows) {
        const restoreWhitelist = p.classification === 'A' ? 1 : 0;
        const externalSendAllowed = p.classification === 'C' ? 0 : 1;
        stmt.run(p.field_code, p.field_category, p.classification, restoreWhitelist, externalSendAllowed, p.notes || null, now);
      }
    });
    insertMany(items);
  }

  /** 删除单条字段分级（#29 可编辑：增删改的「删」）。返回是否真的删除了一行。 */
  deleteFieldClassification(fieldCode: string): boolean {
    const db = getDatabase();
    const info = db.prepare('DELETE FROM field_classification WHERE field_code = ?').run(fieldCode);
    return info.changes > 0;
  }

  /** 查询字段是否允许外发（供脱敏管道使用） */
  isExternalSendAllowed(fieldCode: string): boolean {
    const row = this.getFieldClassification(fieldCode);
    if (!row) return true; // 未配置视为允许
    return row.external_send_allowed === 1;
  }

  /** 查询字段是否在还原白名单（供 restore 使用） */
  isRestoreWhitelisted(fieldCode: string): boolean {
    const row = this.getFieldClassification(fieldCode);
    if (!row) return false; // 未配置视为不还原
    return row.restore_whitelist === 1;
  }

  // ─── T10 逐字段恢复审计日志（restore_audit_logs）────────────────────────

  writeRestoreAuditLog(params: {
    task_id: number;
    snapshot_id?: string;
    field_code: string;
    restore_mode: 'FULL_RESTORE' | 'LABEL_ONLY' | 'REDACTED';
    operator_name?: string;
  }): void {
    const db = getDatabase();
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO restore_audit_logs (task_id, snapshot_id, field_code, restore_mode, operator_name, restored_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      params.task_id,
      params.snapshot_id || null,
      params.field_code,
      params.restore_mode,
      params.operator_name || '系统',
      now
    );
  }

  batchWriteRestoreAuditLogs(logs: Array<{
    task_id: number;
    snapshot_id?: string;
    field_code: string;
    restore_mode: 'FULL_RESTORE' | 'LABEL_ONLY' | 'REDACTED';
    operator_name?: string;
  }>): void {
    const db = getDatabase();
    const stmt = db.prepare(`
      INSERT INTO restore_audit_logs (task_id, snapshot_id, field_code, restore_mode, operator_name, restored_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const insertMany = db.transaction((rows: typeof logs) => {
      const now = new Date().toISOString();
      for (const p of rows) {
        stmt.run(p.task_id, p.snapshot_id || null, p.field_code, p.restore_mode, p.operator_name || '系统', now);
      }
    });
    insertMany(logs);
  }

  listRestoreAuditLogs(taskId: number): Array<{
    id: number; task_id: number; snapshot_id: string | null;
    field_code: string; restore_mode: string; operator_name: string; restored_at: string;
  }> {
    const db = getDatabase();
    return db.prepare(
      'SELECT * FROM restore_audit_logs WHERE task_id = ? ORDER BY restored_at DESC'
    ).all(taskId) as any[];
  }

  // ── P2-T5 分析快照 CRUD ───────────────────────────────────────────────────

  createDecisionSnapshot(params: {
    snapshot_id: string;
    task_id: number;
    desens_version?: string | null;
    prompt_template_code?: string | null;
    prompt_version_no?: number | null;
    rule_version?: string | null;
    ml_model_version?: string | null;
    ood_status?: string | null;
    confidence_score?: number | null;
    // DR-7：规范书 §一.A.1 补充字段
    raw_input_hash?: string | null;
    physics_corrected_value?: number | null;
    triggered_rules?: string | null;        // JSON 数组字符串
    llm_explanation?: string | null;
    // P3-1：两段式调用的诊断结论 JSON（Stage 1 输出，供决策中心诊断卡 + 快照验证）
    diagnosis_json?: string | null;
    // G7：LLM 工具调用轨迹 JSON（每轮调了什么工具、回了什么，供决策中心审查）
    tool_trace_json?: string | null;
    completion_json?: string | null;
  }): void {
    const db = getDatabase();
    db.prepare(`
      INSERT INTO decision_snapshots
        (snapshot_id, task_id, desens_version, prompt_template_code, prompt_version_no,
         rule_version, ml_model_version, ood_status, confidence_score,
         raw_input_hash, physics_corrected_value, triggered_rules, llm_explanation,
         diagnosis_json, tool_trace_json, completion_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    `).run(
      params.snapshot_id,
      params.task_id,
      params.desens_version ?? null,
      params.prompt_template_code ?? null,
      params.prompt_version_no ?? null,
      params.rule_version ?? null,
      params.ml_model_version ?? null,
      params.ood_status ?? null,
      params.confidence_score ?? null,
      params.raw_input_hash ?? null,
      params.physics_corrected_value ?? null,
      params.triggered_rules ?? null,
      params.llm_explanation ?? null,
      params.diagnosis_json ?? null,
      params.tool_trace_json ?? null,
      params.completion_json ?? null,
    );
  }

  /**
   * DR-7：更新已创建快照的后置字段（triggered_rules / llm_explanation 等）。
   * 用于 callExternalModel() 获得 LLM 响应后回填快照记录。
   */
  updateDecisionSnapshot(snapshotId: string, updates: {
    raw_input_hash?: string | null;
    physics_corrected_value?: number | null;
    triggered_rules?: string | null;
    llm_explanation?: string | null;
  }): void {
    const db = getDatabase();
    const setClauses: string[] = [];
    const values: unknown[] = [];

    if (updates.raw_input_hash !== undefined) {
      setClauses.push('raw_input_hash = ?');
      values.push(updates.raw_input_hash ?? null);
    }
    if (updates.physics_corrected_value !== undefined) {
      setClauses.push('physics_corrected_value = ?');
      values.push(updates.physics_corrected_value ?? null);
    }
    if (updates.triggered_rules !== undefined) {
      setClauses.push('triggered_rules = ?');
      values.push(updates.triggered_rules ?? null);
    }
    if (updates.llm_explanation !== undefined) {
      setClauses.push('llm_explanation = ?');
      values.push(updates.llm_explanation ?? null);
    }
    if (setClauses.length === 0) return;

    values.push(snapshotId);
    db.prepare(
      `UPDATE decision_snapshots SET ${setClauses.join(', ')} WHERE snapshot_id = ?`
    ).run(...values);
  }

  getDecisionSnapshot(snapshotId: string): Record<string, unknown> | null {
    const db = getDatabase();
    return db.prepare(
      'SELECT * FROM decision_snapshots WHERE snapshot_id = ?'
    ).get(snapshotId) as Record<string, unknown> | null;
  }

  listDecisionSnapshotsByTask(taskId: number): Array<Record<string, unknown>> {
    const db = getDatabase();
    return db.prepare(
      'SELECT * FROM decision_snapshots WHERE task_id = ? ORDER BY created_at DESC, id DESC'
    ).all(taskId) as Array<Record<string, unknown>>;
  }

  // ── F6：策略模板按任务类型激活映射 ────────────────────────────────────────────

  /** 获取全部激活映射（JOIN 模板名称） */
  listTemplateActivations(): Array<{task_type: string; template_id: number; template_name: string; template_code: string; activated_at: string; activated_by: string | null}> {
    const db = getDatabase();
    return db.prepare(`
      SELECT a.task_type, a.template_id, a.activated_at, a.activated_by,
             t.template_name, t.template_code
      FROM strategy_template_activations a
      JOIN desensitization_strategy_templates t ON t.id = a.template_id
      ORDER BY a.task_type
    `).all() as any[];
  }

  /** 激活某任务类型（UPSERT），task_type = 'global' 时为全局兜底 */
  activateTemplateForTaskType(taskType: string, templateId: number, operator: string): void {
    // 白名单阻断：只允许激活给权威任务类型（TaskType 枚举全集，V4.0 C2 起含价值优化 3 类）或 global，
    // 非法值直接报错（不静默落库脏数据）。白名单随 TaskType 枚举自动扩展。
    if (!VALID_ACTIVATION_TASK_TYPES.has(taskType)) {
      throw new Error(`非法任务类型「${taskType}」：策略模板仅能激活给 ${[...VALID_ACTIVATION_TASK_TYPES].join('、')} 之一`);
    }
    const db = getDatabase();
    db.prepare(`
      INSERT INTO strategy_template_activations (task_type, template_id, activated_at, activated_by)
      VALUES (?, ?, datetime('now'), ?)
      ON CONFLICT(task_type) DO UPDATE SET
        template_id  = excluded.template_id,
        activated_at = excluded.activated_at,
        activated_by = excluded.activated_by
    `).run(taskType, templateId, operator);
  }

  /** 停用某任务类型的激活映射 */
  deactivateTemplateForTaskType(taskType: string): boolean {
    const db = getDatabase();
    return db.prepare('DELETE FROM strategy_template_activations WHERE task_type = ?').run(taskType).changes > 0;
  }

  /** 查询某任务类型当前激活的模板 ID（先精确匹配，再回退 global 全局兜底） */
  getActiveTemplateIdForTaskType(taskType: string): number | null {
    const db = getDatabase();
    const exact = db.prepare(
      'SELECT template_id FROM strategy_template_activations WHERE task_type = ?'
    ).get(taskType) as {template_id: number} | undefined;
    if (exact) return exact.template_id;
    const global = db.prepare(
      "SELECT template_id FROM strategy_template_activations WHERE task_type = 'global'"
    ).get() as {template_id: number} | undefined;
    return global ? global.template_id : null;
  }
}

export const auditRepository = new AuditRepository();
