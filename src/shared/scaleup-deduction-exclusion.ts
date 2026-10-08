/**
 * V6.8 S4-2a（S4 方案 §3.6）· 放大推演任务的「不得进入训练 / 语料 / 案例 / 统计基线」判据单一来源。
 *
 * 放大推演任务（task_type='scale_up_deduction'）里的数值是**起始规模基准值贴着目标级字段名**，
 * 不是目标装置的真实观测。凡是「跨任务取样」去学习、建基线、找相似、沉淀案例、做语料、回填台账的查询，
 * 都必须把这类任务排除在外；判据只此一处，各查询点要么在 SQL 里写同一个字面量
 * （`task_type <> 'scale_up_deduction'`，便于 grep 与门里的静态扫描），要么调下面的函数。
 *
 * 排除点清单（普查结论）见 docs/V6.8/list.md §8「S4-2a」，机器门是 test:v68-s4-train-exclusion。
 */
import type Database from 'better-sqlite3';

/** 放大推演任务的 task_type（与 TaskType.SCALE_UP_DEDUCTION 同值；此处不引枚举以免共享层反向依赖）。 */
export const SCALEUP_DEDUCTION_TASK_TYPE = 'scale_up_deduction';

/** 该任务类型是否为放大推演。 */
export function isScaleupDeductionTaskType(taskType: unknown): boolean {
  return taskType === SCALEUP_DEDUCTION_TASK_TYPE;
}

/** 该任务（按 id）是否为放大推演任务；任务不存在返回 false。 */
export function isScaleupDeductionTask(db: Database.Database, taskId: number): boolean {
  if (!Number.isSafeInteger(taskId) || taskId <= 0) return false;
  const row = db.prepare('SELECT task_type FROM analysis_tasks WHERE id=?').get(taskId) as { task_type: string | null } | undefined;
  return isScaleupDeductionTaskType(row?.task_type);
}
