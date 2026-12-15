import type Database from 'better-sqlite3';
import { TaskStatus } from './enums/task';

export class TaskInputsFrozenError extends Error {
  readonly errorCode = 'TASK_INPUTS_FROZEN';

  constructor() {
    super('当前任务的分析输入已锁定。分析中请等本次流程结束；已有结果或已结案的任务，请克隆为新任务后修改。');
    this.name = 'TaskInputsFrozenError';
  }
}

/** 分析输入与执行反馈是两类事实；本门只用于录入、替换或删除分析输入。 */
export function assertTaskInputsWritable(db: Database.Database, taskId: number): void {
  if (!Number.isSafeInteger(taskId) || taskId <= 0) {
    throw Object.assign(new Error('任务编号无效'), { errorCode: 'INVALID_PARAM' });
  }
  const task = db.prepare(`SELECT task_status, is_archived, analysis_completed_at
    FROM analysis_tasks WHERE id=?`).get(taskId) as {
    task_status: TaskStatus;
    is_archived: number | null;
    analysis_completed_at: string | null;
  } | undefined;
  if (!task) throw Object.assign(new Error('任务不存在'), { errorCode: 'ENTITY_NOT_FOUND' });
  // 历史库可能保留已「复活」的草稿：有完成证据不能只看草稿状态后重新开放写入。
  const editable = task.task_status === TaskStatus.DRAFT || task.task_status === TaskStatus.READY_FOR_REVIEW;
  if (!editable || task.is_archived || task.analysis_completed_at != null) {
    throw new TaskInputsFrozenError();
  }
}
