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
import { assertTaskInputsWritable } from './task-input-lifecycle';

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

// ── V6.8 S4-2c（S4-2a 复核移交③）· 放大推演任务的值行只读 ─────────────────────────────────
// 放大任务的值行是「基准任务经已确认映射换算出来的」，来源是建任务那一刻冻结的基准，不是手工录入。
// 在数据编辑器里手改会让值和 data_source / 血缘 / 映射快照哈希对不上，所以服务端一律拒写（不只是前端隐藏）。
// 只放行两类不改数值的编辑：是否允许外发、专家备注（外发清单由使用者在脱敏预览里决定）。

export const SCALEUP_DEDUCTION_VALUES_READONLY_CODE = 'SCALEUP_DEDUCTION_VALUES_READONLY';
export const SCALEUP_DEDUCTION_VALUES_READONLY_MESSAGE = '放大基准值来自基准任务，如需调整请改基准任务后重新发起';

export class ScaleupDeductionValuesReadonlyError extends Error {
  readonly errorCode = SCALEUP_DEDUCTION_VALUES_READONLY_CODE;
  constructor() {
    super(SCALEUP_DEDUCTION_VALUES_READONLY_MESSAGE);
    this.name = 'ScaleupDeductionValuesReadonlyError';
  }
}

/** 放大任务允许改的非数值列（外发标记、专家备注）。 */
const DEDUCTION_EDITABLE_NON_VALUE_COLS = new Set(['is_external_send', 'expert_comment']);

/** 放大基准始终只读；普通任务录入仍需通过分析输入状态门。 */
export function assertTaskValuesWritable(db: Database.Database, taskId: number): void {
  if (isScaleupDeductionTask(db, taskId)) throw new ScaleupDeductionValuesReadonlyError();
  assertTaskInputsWritable(db, taskId);
}

/** 只允许改外发标记 / 专家备注时放行，其余任何列（含数值、单位、字段码）都视为改值。 */
export function isNonValueOnlyUpdate(data: Record<string, unknown> | null | undefined): boolean {
  const keys = Object.keys(data || {});
  return keys.length > 0 && keys.every(k => DEDUCTION_EDITABLE_NON_VALUE_COLS.has(k));
}

const VALUE_ROW_TABLES = new Set([
  'task_raw_material_metric_values', 'task_process_metric_values', 'task_stage_result_values', 'task_product_result_values',
  'task_raw_materials', 'task_device_areas',
]);

/** 按值行 / 结构行 id 反查所属任务并校验；行不存在则放行（下游自然 no-op）。table 只接受固定白名单。 */
export function assertValueRowWritable(db: Database.Database, table: string, id: number, data?: Record<string, unknown>): void {
  if (!VALUE_ROW_TABLES.has(table)) throw new Error(`未知值表: ${table}`);
  const row = db.prepare(`SELECT task_id FROM ${table} WHERE id=?`).get(id) as { task_id: number | null } | undefined;
  if (!row || row.task_id == null) return;
  if (data && isNonValueOnlyUpdate(data)) {
    assertTaskInputsWritable(db, row.task_id);
    return;
  }
  assertTaskValuesWritable(db, row.task_id);
}
