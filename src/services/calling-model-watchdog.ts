import type Database from 'better-sqlite3';
import { AsyncLocalStorage } from 'async_hooks';

const CHECK_INTERVAL_MS = 60_000;
const PREPARATION_TIMEOUT_MS = 10 * 60_000;

interface ModelCallActivity {
  taskId: number;
  controller: AbortController;
  deadline: number;
}

const modelCallScope = new AsyncLocalStorage<ModelCallActivity>();
const runningCalls = new Map<number, ModelCallActivity>();

export async function runWatchedModelCall<T>(taskId: number, call: () => Promise<T>): Promise<T> {
  const existing = modelCallScope.getStore();
  if (existing?.taskId === taskId) {
    existing.controller.signal.throwIfAborted();
    return call();
  }
  if (runningCalls.has(taskId)) throw new Error('该任务已有分析正在进行');
  const controller = new AbortController();
  const activity = { taskId, controller, deadline: Date.now() + PREPARATION_TIMEOUT_MS };
  let rejectInterrupted: (reason: unknown) => void = () => {};
  const interrupted = new Promise<never>((_resolve, reject) => { rejectInterrupted = reject; });
  const abort = () => rejectInterrupted(controller.signal.reason);
  controller.signal.addEventListener('abort', abort, { once: true });
  runningCalls.set(taskId, activity);
  try {
    return await Promise.race([interrupted, modelCallScope.run(activity, async () => call())]);
  } finally {
    controller.signal.removeEventListener('abort', abort);
    if (runningCalls.get(taskId) === activity) runningCalls.delete(taskId);
  }
}

export function currentModelCallSignal(taskId: number): AbortSignal | undefined {
  const active = modelCallScope.getStore();
  return active?.taskId === taskId ? active.controller.signal : undefined;
}

/** Use the same deadlines as the transport and renew the idle deadline on each received chunk. */
export function trackModelHttpAttempt(taskId: number, timeouts: { firstByteMs: number; chunkGapMs: number; overallMs: number }): {
  signal: AbortSignal; heartbeat(): void; finish(): void;
} | null {
  const active = modelCallScope.getStore();
  if (!active || active.taskId !== taskId) return null;
  const now = Date.now();
  const overallDeadline = now + timeouts.overallMs;
  const setDeadline = (activityAt: number, idleMs: number): void => {
    active.deadline = Math.min(activityAt + idleMs, overallDeadline) + CHECK_INTERVAL_MS;
  };
  setDeadline(now, timeouts.firstByteMs);
  return {
    signal: active.controller.signal,
    heartbeat: () => setDeadline(Date.now(), timeouts.chunkGapMs),
    finish: () => { active.deadline = Date.now() + PREPARATION_TIMEOUT_MS; },
  };
}

export interface CallingWatchdogOptions {
  startedAt: number;
  now: number;
  timeoutMs: number;
  startup: boolean;
  /** 尚未开始处理的队列成员；正在处理的调用由上面的活动窗口管理。 */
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
  const recovered = db.transaction(() => {
    const candidates = db.prepare(`SELECT id, task_code, julianday(updated_at) < julianday(?) AS expired
      FROM analysis_tasks WHERE task_status='calling_model'
      AND id NOT IN (SELECT value FROM json_each(?))`).all(threshold, JSON.stringify(activeTaskIds)) as Array<{ id: number; task_code: string; expired: number }>;
    const tasks = candidates.filter(task => {
      const active = options.startup ? undefined : runningCalls.get(task.id);
      return active ? active.deadline < options.now : task.expired === 1;
    });
    for (const task of tasks) {
      db.prepare(`UPDATE analysis_tasks SET task_status='analysis_failed', updated_at=datetime('now') WHERE id=? AND task_status='calling_model'`).run(task.id);
      db.prepare(`UPDATE external_call_audits SET call_status='timeout', error_message=? WHERE task_id=? AND call_status='sending'`).run(message, task.id);
      audit(task.id, task.task_code, reason, threshold);
    }
    return tasks;
  })();
  if (!options.startup) {
    for (const task of recovered) runningCalls.get(task.id)?.controller.abort(new Error(`MODEL_CALL_STALLED：${message}`));
  }
  return recovered.length;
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
  try {
    const reason = JSON.parse(event.detail_json).reason_code;
    return reason === 'PREVIOUS_RUN_INTERRUPTED' || reason === 'MODEL_CALL_STALLED' ? reason : null;
  }
  catch { return null; }
}
