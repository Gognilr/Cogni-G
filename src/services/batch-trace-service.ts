import { getDatabase } from '../main/database';

export type BatchKind = 'material' | 'production' | 'product';

export interface BatchGenealogyEdge {
  id: number;
  parent_kind: BatchKind;
  parent_code: string;
  child_kind: BatchKind;
  child_code: string;
  task_id: number | null;
  source: string;
  note: string | null;
  created_at: string;
}

export interface BatchTraceNode {
  kind: BatchKind;
  code: string;
  depth: number;
  tasks: Array<{ id: number; task_code: string; task_name: string; task_status: string | null; linked_batch_code: string | null }>;
  children: BatchTraceNode[];
}

function normalizeKind(kind: unknown): BatchKind {
  const k = String(kind || '').trim();
  if (k !== 'material' && k !== 'production' && k !== 'product') throw new Error('kind 必须是 material / production / product');
  return k;
}

function normalizeCode(code: unknown): string {
  const c = String(code || '').trim();
  if (!c) throw new Error('批次码不能为空');
  return c;
}

export class BatchTraceService {
  ensureTaskBatchTrace(taskId: number): { inserted: number } {
    try {
      return this.seedFromTask(taskId);
    } catch {
      return { inserted: 0 };
    }
  }

  seedFromTask(taskId: number): { inserted: number } {
    const db = getDatabase();
    const task = db.prepare('SELECT id, linked_batch_code FROM analysis_tasks WHERE id = ?').get(taskId) as { id: number; linked_batch_code: string | null } | undefined;
    if (!task || !task.linked_batch_code) return { inserted: 0 };
    const mats = db.prepare(`
      SELECT DISTINCT material_batch_code
        FROM task_raw_materials
       WHERE task_id = ? AND material_batch_code IS NOT NULL AND TRIM(material_batch_code) <> ''
    `).all(taskId) as { material_batch_code: string }[];
    const stmt = db.prepare(`
      INSERT OR IGNORE INTO batch_genealogy (parent_kind, parent_code, child_kind, child_code, task_id, source)
      VALUES ('material', ?, 'production', ?, ?, 'auto')
    `);
    let inserted = 0;
    db.transaction(() => {
      for (const m of mats) inserted += stmt.run(m.material_batch_code.trim(), task.linked_batch_code, task.id).changes;
    })();
    return { inserted };
  }

  seedFromAllTasks(): { tasks: number; inserted: number } {
    const db = getDatabase();
    const rows = db.prepare(`
      SELECT id FROM analysis_tasks
       WHERE linked_batch_code IS NOT NULL AND TRIM(linked_batch_code) <> ''
    `).all() as { id: number }[];
    let inserted = 0;
    for (const r of rows) inserted += this.seedFromTask(r.id).inserted;
    return { tasks: rows.length, inserted };
  }

  addEdge(p: { parent_kind: string; parent_code: string; child_kind: string; child_code: string; task_id?: number | null; note?: string | null }): BatchGenealogyEdge {
    const parentKind = normalizeKind(p.parent_kind);
    const childKind = normalizeKind(p.child_kind);
    const parentCode = normalizeCode(p.parent_code);
    const childCode = normalizeCode(p.child_code);
    const taskId = p.task_id == null ? null : parseInt(String(p.task_id), 10);
    const res = getDatabase().prepare(`
      INSERT INTO batch_genealogy (parent_kind, parent_code, child_kind, child_code, task_id, source, note)
      VALUES (?, ?, ?, ?, ?, 'manual', ?)
      ON CONFLICT(parent_kind, parent_code, child_kind, child_code)
      DO UPDATE SET task_id=COALESCE(excluded.task_id, batch_genealogy.task_id), note=excluded.note, source='manual'
    `).run(parentKind, parentCode, childKind, childCode, Number.isFinite(taskId) ? taskId : null, p.note ?? null);
    const id = Number(res.lastInsertRowid || 0);
    return (id > 0
      ? getDatabase().prepare('SELECT * FROM batch_genealogy WHERE id = ?').get(id)
      : getDatabase().prepare('SELECT * FROM batch_genealogy WHERE parent_kind=? AND parent_code=? AND child_kind=? AND child_code=?').get(parentKind, parentCode, childKind, childCode)) as BatchGenealogyEdge;
  }

  /**
   * B3：列出某一种类下**库里真实存在**的批次码，供界面做「选择而不是手输」。
   *
   * 手输批次码是问题 6 的第二半：即便枚举收口了，用户也无从知道该输什么，输错只得到一个
   * 空白结果，与「功能坏了」无法区分。候选来源分两路并集：
   *   · 谱系表里已经成边的码（parent/child 两侧都算）；
   *   · 尚未成边、但业务表里已存在的码（原料批次来自 task_raw_materials，生产批次来自
   *     analysis_tasks.linked_batch_code）——否则新库永远选不出东西来，回填按钮也就没得可点。
   * 产品批次目前只存在于谱系边上，无独立业务表，故只走第一路。
   */
  listBatchCodes(kind: string): Array<{ code: string; edge_count: number }> {
    const k = normalizeKind(kind);
    const db = getDatabase();
    const extra = k === 'material'
      ? `SELECT DISTINCT TRIM(material_batch_code) AS code FROM task_raw_materials
          WHERE material_batch_code IS NOT NULL AND TRIM(material_batch_code) <> ''`
      : k === 'production'
        ? `SELECT DISTINCT TRIM(linked_batch_code) AS code FROM analysis_tasks
            WHERE linked_batch_code IS NOT NULL AND TRIM(linked_batch_code) <> ''`
        : null;
    return db.prepare(`
      SELECT code, SUM(edge_count) AS edge_count FROM (
        SELECT parent_code AS code, 1 AS edge_count FROM batch_genealogy WHERE parent_kind = @kind
        UNION ALL
        SELECT child_code AS code, 1 AS edge_count FROM batch_genealogy WHERE child_kind = @kind
        ${extra ? `UNION ALL SELECT code, 0 AS edge_count FROM (${extra})` : ''}
      )
       GROUP BY code ORDER BY edge_count DESC, code ASC LIMIT 500
    `).all({ kind: k }) as Array<{ code: string; edge_count: number }>;
  }

  deleteEdge(id: number): { deleted: boolean } {
    const n = parseInt(String(id), 10);
    if (!Number.isFinite(n) || n <= 0) throw new Error('id 无效');
    const r = getDatabase().prepare('DELETE FROM batch_genealogy WHERE id = ?').run(n);
    return { deleted: r.changes > 0 };
  }

  traceDown(kind: string, code: string): BatchTraceNode {
    return this.trace('down', normalizeKind(kind), normalizeCode(code));
  }

  traceUp(kind: string, code: string): BatchTraceNode {
    return this.trace('up', normalizeKind(kind), normalizeCode(code));
  }

  impactSet(kind: string, code: string): Array<{ kind: BatchKind; code: string; depth: number }> {
    const rows = this.walk('down', normalizeKind(kind), normalizeCode(code));
    return rows.map(r => ({ kind: r.kind, code: r.code, depth: r.depth }));
  }

  private trace(direction: 'up' | 'down', kind: BatchKind, code: string): BatchTraceNode {
    const rows = this.walk(direction, kind, code);
    const nodeMap = new Map<string, BatchTraceNode>();
    for (const r of rows) {
      const key = `${r.kind}|${r.code}`;
      nodeMap.set(key, {
        kind: r.kind,
        code: r.code,
        depth: r.depth,
        tasks: this.tasksFor(r.kind, r.code),
        children: [],
      });
    }
    const root = nodeMap.get(`${kind}|${code}`) || { kind, code, depth: 0, tasks: this.tasksFor(kind, code), children: [] };
    const edges = getDatabase().prepare('SELECT * FROM batch_genealogy').all() as BatchGenealogyEdge[];
    for (const e of edges) {
      const fromKey = direction === 'down' ? `${e.parent_kind}|${e.parent_code}` : `${e.child_kind}|${e.child_code}`;
      const toKey = direction === 'down' ? `${e.child_kind}|${e.child_code}` : `${e.parent_kind}|${e.parent_code}`;
      const from = nodeMap.get(fromKey);
      const to = nodeMap.get(toKey);
      if (from && to && to.depth === from.depth + 1 && !from.children.some(c => c.kind === to.kind && c.code === to.code)) {
        from.children.push(to);
      }
    }
    return root;
  }

  private walk(direction: 'up' | 'down', kind: BatchKind, code: string): Array<{ kind: BatchKind; code: string; depth: number }> {
    const db = getDatabase();
    const sql = direction === 'down'
      ? `WITH RECURSIVE walk(kind, code, depth, path) AS (
           SELECT ? AS kind, ? AS code, 0 AS depth, ? || ':' || ? AS path
           UNION ALL
           SELECT g.child_kind, g.child_code, walk.depth + 1, walk.path || '>' || g.child_kind || ':' || g.child_code
             FROM batch_genealogy g JOIN walk ON g.parent_kind = walk.kind AND g.parent_code = walk.code
            WHERE walk.depth < 6 AND instr(walk.path, g.child_kind || ':' || g.child_code) = 0
         ) SELECT kind, code, MIN(depth) AS depth FROM walk GROUP BY kind, code ORDER BY depth, kind, code`
      : `WITH RECURSIVE walk(kind, code, depth, path) AS (
           SELECT ? AS kind, ? AS code, 0 AS depth, ? || ':' || ? AS path
           UNION ALL
           SELECT g.parent_kind, g.parent_code, walk.depth + 1, walk.path || '>' || g.parent_kind || ':' || g.parent_code
             FROM batch_genealogy g JOIN walk ON g.child_kind = walk.kind AND g.child_code = walk.code
            WHERE walk.depth < 6 AND instr(walk.path, g.parent_kind || ':' || g.parent_code) = 0
         ) SELECT kind, code, MIN(depth) AS depth FROM walk GROUP BY kind, code ORDER BY depth, kind, code`;
    return db.prepare(sql).all(kind, code, kind, code) as Array<{ kind: BatchKind; code: string; depth: number }>;
  }

  private tasksFor(kind: BatchKind, code: string): BatchTraceNode['tasks'] {
    const db = getDatabase();
    if (kind === 'production' || kind === 'product') {
      return db.prepare(`
        SELECT id, task_code, task_name, task_status, linked_batch_code
          FROM analysis_tasks
         WHERE linked_batch_code = ?
         ORDER BY created_at DESC LIMIT 20
      `).all(code) as BatchTraceNode['tasks'];
    }
    return db.prepare(`
      SELECT DISTINCT t.id, t.task_code, t.task_name, t.task_status, t.linked_batch_code
        FROM task_raw_materials rm
        JOIN analysis_tasks t ON t.id = rm.task_id
       WHERE rm.material_batch_code = ?
       ORDER BY t.created_at DESC LIMIT 20
    `).all(code) as BatchTraceNode['tasks'];
  }
}

export const batchTraceService = new BatchTraceService();
