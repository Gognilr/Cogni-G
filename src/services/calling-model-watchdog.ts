import type Database from 'better-sqlite3';

export interface CallingWatchdogOptions {
  startedAt: number;
  now: number;
  timeoutMs: number;
  startup: boolean;
  /** 本进程持有的处理/排队任务；由 main 注入，启动孤儿恢复不使用。 */
  activeTaskIds?: readonly number[];
}

/** 队列仅在内存中保存请求；重启前的调用不能恢复。与审计封链共用事务。 */
export function resetInterruptedCalls(db: Database.Database, options: CallingWatchdogOptions,
  audit: (taskId: number, taskCode: string, reasonCode: string, threshold: string) => void): number {
  const timeout = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 60_000;
  const threshold = new Date(options.startup ? options.startedAt : options.now - Math.max(timeout + 60_000, 600_000)).toISOString();
  const reason = options.startup ? 'PREVIOUS_RUN_INTERRUPTED' : 'MODEL_CALL_STALLED';
  const message = options.startup ? '上次运行中断，请重新分析。' : '分析长时间没有进展，请重新分析。';
  const activeTaskIds = options.startup ? [] : options.activeTaskIds ?? [];
  return db.transaction(() => {
    const tasks = db.prepare(`SELECT id, task_code FROM analysis_tasks WHERE task_status='calling_model'
      AND julianday(updated_at) < julianday(?)
      AND id NOT IN (SELECT value FROM json_each(?))`).all(threshold, JSON.stringify(activeTaskIds)) as Array<{ id: number; task_code: string }>;
    for (const task of tasks) {
      db.prepare(`UPDATE analysis_tasks SET task_status='analysis_failed', updated_at=datetime('now') WHERE id=? AND task_status='calling_model'`).run(task.id);
      db.prepare(`UPDATE external_call_audits SET call_status='timeout', error_message=? WHERE task_id=? AND call_status='sending'`).run(message, task.id);
      audit(task.id, task.task_code, reason, threshold);
    }
    return tasks.length;
  })();
}

/** 注入调度器供假时钟验证；生产默认每分钟巡检，句柄不阻止退出。 */
export function scheduleCallingWatchdog(check: () => void,
  schedule: typeof setInterval = setInterval): ReturnType<typeof setInterval> {
  const timer = schedule(check, 60_000);
  timer.unref?.();
  return timer;
}

/** 只展示当前失败所对应的最近恢复事件，不把历史中断归给后续失败。 */
export function callingInterruptionReason(db: Database.Database, taskId: number): string | null {
  const event = db.prepare(`SELECT a.detail_json FROM audit_logs a JOIN analysis_tasks t ON t.id=a.action_target_id
    WHERE t.id=? AND t.task_status='analysis_failed' AND a.action_code='WATCHDOG_RESET'
      AND a.action_target_type='analysis_task' AND julianday(a.created_at)>=julianday(t.updated_at)
    ORDER BY a.id DESC LIMIT 1`).get(taskId) as { detail_json: string } | undefined;
  if (!event) return null;
  try { return JSON.parse(event.detail_json).reason_code === 'PREVIOUS_RUN_INTERRUPTED' ? 'PREVIOUS_RUN_INTERRUPTED' : null; }
  catch { return null; }
}
