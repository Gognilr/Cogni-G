/**
 * V6.1 M10：任务标准证据时间窗——「这批数据发生在什么时候」的唯一实现。
 *
 * 背景（PLAN §8.9 末段 / 裁定 34）：
 *   稳态窗任务与生产批次任务的数据全部来自历史时间窗，任务本身却只有 `created_at`。
 *   历史上下文（事件、趋势包络）因此以「任务什么时候被创建」为参考时间去查库——
 *   一个 2026-06-27 的稳态窗今天落库，查出来的是今天前后的工况事件，与该批数据无关。
 *
 * 本模块提供两件事，读写共用同一口径：
 *   · persistTaskEvidenceWindow  写侧：建任务的同一事务内把窗落列；
 *   · resolveTaskEvidenceWindow  读侧：列 → 稳态窗 → 生产批次过程窗 逐级解析。
 *
 * 一条硬红线：**任何分支都不得回落到 `analysis_tasks.created_at`**。
 *   解析不出窗时如实返回 source='none'，由调用方决定降级行为（缩小查询范围并说明），
 *   而不是拿一个语义完全不同的时间戳冒充证据窗。这正是 M10 要消灭的缺陷本身。
 */
import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';

/** 证据窗来源。派生分支（steady_window / batch_process_window）表示列未落但可从事实推出。 */
export type EvidenceWindowSource = 'steady_window' | 'batch_process_window' | 'file_import_range' | 'historian_backfill';

export interface TaskEvidenceWindow {
  start: string | null;
  end: string | null;
  source: EvidenceWindowSource | 'none';
  /** true = 窗由上游事实现场推导，任务列尚未落值（存量任务或写侧遗漏）。 */
  derived: boolean;
}

const NO_WINDOW: TaskEvidenceWindow = { start: null, end: null, source: 'none', derived: false };

/** 时间戳必须是非空字符串；越界/空串一律当作没有窗，绝不半窗放行。 */
function pair(start: unknown, end: unknown): { start: string; end: string } | null {
  if (typeof start !== 'string' || typeof end !== 'string') return null;
  const s = start.trim();
  const e = end.trim();
  if (!s || !e) return null;
  if (s > e) return null; // 倒挂窗无法用于任何区间查询
  return { start: s, end: e };
}

function tableExists(db: Database.Database, name: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}

/**
 * 写侧：把证据窗落到 analysis_tasks。必须在建任务的同一事务内调用。
 *
 * 只在三列为空时写入（`WHERE evidence_window_start IS NULL`）：T1 的幂等重放会再次
 * 走到这里，已落窗的任务不能被第二次调用悄悄改写证据时间——那等于改证据。
 */
export function persistTaskEvidenceWindow(
  db: Database.Database,
  taskId: number,
  start: unknown,
  end: unknown,
  source: EvidenceWindowSource,
): boolean {
  const win = pair(start, end);
  if (!win) return false;
  if (!Number.isInteger(taskId) || taskId <= 0) return false;
  const res = db.prepare(`UPDATE analysis_tasks
       SET evidence_window_start=?, evidence_window_end=?, evidence_window_source=?
     WHERE id=? AND evidence_window_start IS NULL`)
    .run(win.start, win.end, source, taskId);
  return res.changes > 0;
}

/**
 * 读侧：解析任务的证据窗。
 *
 * 顺序：
 *   ① 任务列（写侧已落）——最权威，直接返回；
 *   ② steady_state_windows.task_id 命中的稳态窗（MIN/MAX，防御历史多窗数据）；
 *   ③ production_batch_id 对应批次的过程窗，选窗规则与
 *      production-batch-task-service.prepare() 逐字一致（confidence DESC,
 *      window_end DESC, id DESC），保证读出来的就是当初取数用的那个窗；
 *   ④ 都不命中 → source='none'。
 */
export function resolveTaskEvidenceWindow(
  taskId: number,
  database?: Database.Database,
): TaskEvidenceWindow {
  if (!Number.isInteger(taskId) || taskId <= 0) return NO_WINDOW;
  let db: Database.Database;
  try {
    db = database ?? getDatabase();
  } catch {
    return NO_WINDOW;
  }
  try {
    const task = db.prepare(`SELECT evidence_window_start AS s, evidence_window_end AS e,
             evidence_window_source AS src, production_batch_id AS pb
        FROM analysis_tasks WHERE id=?`).get(taskId) as
      { s: string | null; e: string | null; src: string | null; pb: string | null } | undefined;
    if (!task) return NO_WINDOW;

    const stored = pair(task.s, task.e);
    if (stored) {
      const src: EvidenceWindowSource = task.src === 'batch_process_window'
        ? 'batch_process_window'
        : task.src === 'file_import_range' ? 'file_import_range'
          : task.src === 'historian_backfill' ? 'historian_backfill' : 'steady_window';
      return { start: stored.start, end: stored.end, source: src, derived: false };
    }

    if (tableExists(db, 'steady_state_windows')) {
      const row = db.prepare(`SELECT MIN(win_start) AS s, MAX(win_end) AS e
          FROM steady_state_windows WHERE task_id=?`).get(taskId) as { s: string | null; e: string | null };
      const win = pair(row?.s, row?.e);
      if (win) return { start: win.start, end: win.end, source: 'steady_window', derived: true };
    }

    if (task.pb && tableExists(db, 'batch_process_windows') && tableExists(db, 'production_batches')) {
      const row = db.prepare(`SELECT w.window_start AS s, w.window_end AS e
          FROM batch_process_windows w
          JOIN production_batches b ON b.id = w.batch_id
         WHERE w.batch_id=? AND w.process_code=b.process_code
         ORDER BY w.confidence DESC, w.window_end DESC, w.id DESC LIMIT 1`)
        .get(task.pb) as { s: string | null; e: string | null } | undefined;
      const win = pair(row?.s, row?.e);
      if (win) return { start: win.start, end: win.end, source: 'batch_process_window', derived: true };
    }

    return NO_WINDOW;
  } catch {
    // 解析失败绝不猜：返回「无窗」让调用方走显式降级，不要退回 created_at。
    return NO_WINDOW;
  }
}

/**
 * 把「本地朴素时间戳」（`YYYY-MM-DDTHH:MM:SS`，无时区）按本地时区解析成毫秒。
 *
 * 证据窗的两个来源都写的是本地朴素时间：稳态窗由 historian-import-service 的
 * `toLocalIso()` 用 `getFullYear()/getHours()` 拼出，批次过程窗同源于 historian 采样时间。
 * 用 `Date.parse()` 读它们会按运行时规则解释（ES 规范对无时区的 date-time 形式按本地时区，
 * 但对纯日期形式按 UTC），跨形态不一致。这里显式按本地字段构造，与写侧严格对称。
 * 带 `Z` 或显式偏移的历史值退回 `Date.parse()`（本身就是绝对时刻，无歧义）。
 */
function parseLocalNaive(value: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (m) {
    return new Date(
      Number(m[1]), Number(m[2]) - 1, Number(m[3]),
      Number(m[4]), Number(m[5]), Number(m[6] ?? '0'),
    ).getTime();
  }
  return Date.parse(value);
}

/** 反向：毫秒 → 本地朴素 `YYYY-MM-DD HH:MM:SS`（空格分隔，与查询侧归一化形式一致）。 */
function formatLocalNaive(ms: number): string {
  const d = new Date(ms);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} `
    + `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/**
 * 把证据窗按分钟数向两侧扩边，得到查询区间（本地朴素、空格分隔）。窗缺失或不可解析时返回 null。
 *
 * 输出刻意用空格分隔：事件查询侧对 `started_at` 做同样的 `replace('T',' ')` 归一化后再比较，
 * 两边同形才能用字符串比较。'T'(0x54) > ' '(0x20)，混形比较会静默错筛。
 */
export function expandEvidenceWindow(
  win: TaskEvidenceWindow,
  marginMinutes: number,
): { fromTime: string; toTime: string } | null {
  if (!win.start || !win.end) return null;
  const s = parseLocalNaive(win.start);
  const e = parseLocalNaive(win.end);
  if (!Number.isFinite(s) || !Number.isFinite(e)) return null;
  const m = Number.isFinite(marginMinutes) && marginMinutes > 0 ? marginMinutes * 60 * 1000 : 0;
  return { fromTime: formatLocalNaive(s - m), toTime: formatLocalNaive(e + m) };
}
