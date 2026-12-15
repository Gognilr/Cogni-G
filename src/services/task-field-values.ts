/**
 * 任务事实数值读取（中性位置，与经济无关）
 *
 * 起因（V6.5 E1 / T1-1）：`readTaskNumericValues` 一直挂在 `economic-calc-service`
 * 上，于是 `rule-engine-service`（规则拦截）与 `whatif-service`（预测层）**只为取一次
 * 任务实测值**就把整个经济核算服务拖进依赖图。这是一处纯粹的假依赖——本函数不读价格、
 * 不算成本、不碰任何 econ_* 表，与经济模块在不在线毫无关系。
 *
 * 数值读取契约（架构书 §3.2，BUG-1 教训）：三张任务值表的值列名各不相同——
 *   task_process_metric_values.actual_value / task_raw_material_metric_values.value_number /
 *   task_product_result_values.actual_value_number（回退 current_value_number）。
 *   本模块是该读取口径的唯一实现，不得在别处另写一份。
 */
import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';

interface TaskValueRow {
  field_code: string;
  v: unknown;
}

/** 显式解析：非有限值一律丢弃，不依赖隐式转换（共同契约一·4）。 */
function toFiniteNumber(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = parseFloat(String(value));
  return Number.isFinite(n) ? n : null;
}

/** 读取一个任务的全部数值型事实，键为 `field_code`。 */
export function readTaskValueMap(taskId: number, db: Database.Database = getDatabase()): Map<string, number> {
  const rows = db.prepare(`
    SELECT field_code, actual_value AS v
      FROM task_process_metric_values
     WHERE task_id = ? AND actual_value IS NOT NULL
    UNION ALL
    SELECT field_code, value_number AS v
      FROM task_raw_material_metric_values
     WHERE task_id = ? AND value_number IS NOT NULL
    UNION ALL
    SELECT field_code, COALESCE(actual_value_number, current_value_number) AS v
      FROM task_product_result_values
     WHERE task_id = ? AND COALESCE(actual_value_number, current_value_number) IS NOT NULL
  `).all(taskId, taskId, taskId) as TaskValueRow[];
  const out = new Map<string, number>();
  for (const row of rows) {
    const v = toFiniteNumber(row.v);
    if (v !== null) out.set(row.field_code, v);
  }
  return out;
}

/** 同 `readTaskValueMap`，返回普通对象形态。 */
export function readTaskNumericValues(taskId: number, db: Database.Database = getDatabase()): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [fieldCode, value] of readTaskValueMap(taskId, db).entries()) out[fieldCode] = value;
  return out;
}

export const taskFieldValues = { readTaskValueMap, readTaskNumericValues };
