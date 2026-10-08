import { getDatabase } from '../main/database';

export interface GoldenBatch {
  id: number;
  task_id: number;
  /** Wave 2 F4: 可空引用；历史任务不补造生产批次。 */
  production_batch_id: string | null;
  label: string | null;
  pinned_at: string;
  is_active: number;
  /** Joined from analysis_tasks */
  task_name?: string;
  task_code?: string;
  task_type?: string;
}

export class GoldenBatchRepository {
  /** 读取所有启用的黄金批次，JOIN 任务基本信息，按 pinned_at 倒序 */
  listActive(): GoldenBatch[] {
    const db = getDatabase();
    return db.prepare(`
      SELECT gb.*, t.task_name, t.task_code, t.task_type
        FROM golden_batches gb
        JOIN analysis_tasks t ON t.id = gb.task_id
       WHERE gb.is_active = 1
       ORDER BY gb.pinned_at DESC
    `).all() as GoldenBatch[];
  }

  /** 钦定任务为黄金批次（活跃上限 5 条；超出不阻断，由 UI 提示） */
  pin(taskId: number, label?: string): GoldenBatch {
    const db = getDatabase();
    const now = new Date().toISOString();
    const task = db.prepare('SELECT production_batch_id, task_type FROM analysis_tasks WHERE id=?').get(taskId) as
      { production_batch_id: string | null; task_type: string | null } | undefined;
    if (!task) throw new Error('关联任务不存在');
    // V6.8 S4-2a（§3.6）：放大推演任务不能当黄金批次（黄金批次是其它任务对照与 SOP 的参照，数值是放大基准不是真实观测）。
    if (task.task_type === 'scale_up_deduction') throw new Error('放大推演任务不能钦定为黄金批次');
    const productionBatchId = task.production_batch_id ?? null;
    if (productionBatchId && !db.prepare('SELECT 1 FROM production_batches WHERE id=?').get(productionBatchId)) {
      throw new Error('任务关联的生产批次不存在');
    }
    // 已存在则重新激活+更新标注
    db.prepare(`
      INSERT INTO golden_batches (task_id, production_batch_id, label, pinned_at, is_active)
      VALUES (?, ?, ?, ?, 1)
      ON CONFLICT(task_id) DO UPDATE SET
        production_batch_id=excluded.production_batch_id,
        is_active=1,
        label=excluded.label,
        pinned_at=excluded.pinned_at
    `).run(taskId, productionBatchId, label ?? null, now);
    return db.prepare('SELECT * FROM golden_batches WHERE task_id = ?').get(taskId) as GoldenBatch;
  }

  /** 停用（不删除）黄金批次 */
  unpin(id: number): void {
    const db = getDatabase();
    db.prepare('UPDATE golden_batches SET is_active = 0 WHERE id = ?').run(id);
  }

  /** 检查任务是否为当前启用的黄金批次 */
  isGolden(taskId: number): boolean {
    const db = getDatabase();
    const row = db.prepare(
      'SELECT 1 FROM golden_batches WHERE task_id = ? AND is_active = 1'
    ).get(taskId);
    return !!row;
  }

  /**
   * 获取任务的扁平字段值映射（field_code → 数值）。
   * 联合三张指标表：工艺参数 / 原料检验 / 产品质量。
   * 仅返回实测值为有限数的行（避免 NULL / 字符串噪音）。
   *
   * ⚠ 三张表的实测值列名各不相同（务必区分，否则 prepare 抛 no such column）：
   *   task_process_metric_values     → actual_value
   *   task_raw_material_metric_values → value_number
   *   task_product_result_values     → actual_value_number
   * 历史 bug：此前三表统一写 `actual_value`，因后两表无该列，db.prepare() 编译期即抛错，
   * 被调用方 buildGoldenDeltaBlock 的 try/catch 静默吞掉 → 黄金批次对照块恒空。
   */
  getFieldValues(taskId: number): Map<string, number> {
    const db = getDatabase();
    const rows = db.prepare(`
      SELECT field_code, actual_value        AS v FROM task_process_metric_values
       WHERE task_id = ? AND actual_value        IS NOT NULL
      UNION ALL
      SELECT field_code, value_number        AS v FROM task_raw_material_metric_values
       WHERE task_id = ? AND value_number        IS NOT NULL
      UNION ALL
      SELECT field_code, actual_value_number AS v FROM task_product_result_values
       WHERE task_id = ? AND actual_value_number IS NOT NULL
    `).all(taskId, taskId, taskId) as { field_code: string; v: unknown }[];

    const map = new Map<string, number>();
    for (const r of rows) {
      const v = Number(r.v);
      if (Number.isFinite(v) && !map.has(r.field_code)) {
        map.set(r.field_code, v);
      }
    }
    return map;
  }

  /** 获取字段名映射（field_code → field_name），用于格式化对照块 */
  getFieldNames(fieldCodes: string[]): Map<string, string> {
    if (fieldCodes.length === 0) return new Map();
    const db = getDatabase();
    const placeholders = fieldCodes.map(() => '?').join(',');
    const rows = db.prepare(
      `SELECT field_code, field_name FROM field_dictionary WHERE field_code IN (${placeholders})`
    ).all(...fieldCodes) as { field_code: string; field_name: string }[];
    const map = new Map<string, string>();
    for (const r of rows) map.set(r.field_code, r.field_name);
    return map;
  }
}

export const goldenBatchRepository = new GoldenBatchRepository();
