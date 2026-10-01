/**
 * V6.8 S3-2（S3-b）：数据引擎运行台账与当前状态（迁移 v109 的 ml_engine_runs / ml_engine_state）。
 *
 * 只做读写，不含编排逻辑（编排器是 S3-c）。两条硬规矩写在这里是因为它们靠表结构兜底：
 *  · 单飞：同一工艺同一时刻只能有一行 RUNNING（部分唯一索引），第二次 startRun 抛 EngineRunBusyError；
 *  · 收据：系统账号写的验证记录必须挂在一条本模型、本工艺、未失败的运行上才被资格评估认可（receiptCoversModel）。
 */
import { getDatabase } from '../main/database';

export type EngineRunStatus = 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'INTERRUPTED' | 'SKIPPED';
export type EngineState = 'ACCUMULATING' | 'SHADOW' | 'QUALIFIED' | 'FAILED' | 'RETIRED';

export interface EngineRunRow {
  id: number;
  process_code: string;
  trigger_source: string;
  stage: string;
  status: EngineRunStatus;
  reason_code: string | null;
  reason_text: string | null;
  candidate_id: number | null;
  training_run_id: number | null;
  model_registry_id: number | null;
  started_at: string;
  finished_at: string | null;
}

export interface EngineStateRow {
  process_code: string;
  state: EngineState;
  progress_current: number | null;
  progress_required: number | null;
  reason_text: string | null;
  last_run_id: number | null;
  updated_at: string;
}

export class EngineRunBusyError extends Error {
  readonly errorCode = 'ML_ENGINE_RUN_BUSY';
  constructor(processCode: string) {
    super(`工艺 ${processCode} 的数据引擎正在运行，本次触发已合并`);
    this.name = 'EngineRunBusyError';
  }
}

const RECEIPT_STATUSES: ReadonlySet<string> = new Set(['RUNNING', 'SUCCEEDED']);

export class MlEngineRunRepository {
  startRun(input: { process_code: string; trigger_source: string; stage: string }): number {
    const db = getDatabase();
    try {
      return Number(db.prepare(`INSERT INTO ml_engine_runs (process_code, trigger_source, stage, status, started_at)
        VALUES (?, ?, ?, 'RUNNING', ?)`).run(input.process_code, input.trigger_source, input.stage, new Date().toISOString()).lastInsertRowid);
    } catch (error) {
      if (/UNIQUE constraint failed/i.test((error as Error).message)) throw new EngineRunBusyError(input.process_code);
      throw error;
    }
  }

  /** 推进阶段（仍在 RUNNING）。 */
  setStage(runId: number, stage: string): void {
    getDatabase().prepare("UPDATE ml_engine_runs SET stage=? WHERE id=? AND status='RUNNING'").run(stage, runId);
  }

  /** 登记本次运行产出的候选 / 训练收据 / 注册模型（任一项可空，只覆盖给出的）。 */
  attach(runId: number, ids: { candidate_id?: number; training_run_id?: number; model_registry_id?: number }): void {
    getDatabase().prepare(`UPDATE ml_engine_runs SET
        candidate_id=COALESCE(?, candidate_id), training_run_id=COALESCE(?, training_run_id),
        model_registry_id=COALESCE(?, model_registry_id) WHERE id=?`)
      .run(ids.candidate_id ?? null, ids.training_run_id ?? null, ids.model_registry_id ?? null, runId);
  }

  finishRun(runId: number, outcome: { status: Exclude<EngineRunStatus, 'RUNNING'>; stage?: string; reason_code?: string | null; reason_text?: string | null }): void {
    getDatabase().prepare(`UPDATE ml_engine_runs SET status=?, stage=COALESCE(?, stage), reason_code=?, reason_text=?, finished_at=?
      WHERE id=? AND status='RUNNING'`)
      .run(outcome.status, outcome.stage ?? null, outcome.reason_code ?? null, outcome.reason_text ?? null, new Date().toISOString(), runId);
  }

  /** 启动时把上次遗留的 RUNNING 标为 INTERRUPTED（进程被杀 / 断电），返回受影响行数。 */
  markInterruptedRunning(): number {
    return getDatabase().prepare(`UPDATE ml_engine_runs SET status='INTERRUPTED', finished_at=?,
        reason_text=COALESCE(reason_text, '应用退出时本次运行尚未结束')
      WHERE status='RUNNING'`).run(new Date().toISOString()).changes;
  }

  getRun(runId: number): EngineRunRow | null {
    return (getDatabase().prepare('SELECT * FROM ml_engine_runs WHERE id=?').get(runId) as EngineRunRow | undefined) ?? null;
  }

  latestRun(processCode: string): EngineRunRow | null {
    return (getDatabase().prepare('SELECT * FROM ml_engine_runs WHERE process_code=? ORDER BY id DESC LIMIT 1')
      .get(processCode) as EngineRunRow | undefined) ?? null;
  }

  /**
   * 资格评估认可「系统账号的验证记录」的唯一依据：这条运行存在、属于同一工艺、挂着同一个模型、且没有失败 / 中断。
   * 没有收据的系统账号验证记录不计入（人手往验证表里插一行系统账号的 pass=1 不够）。
   */
  receiptCoversModel(runId: unknown, modelRegistryId: number, processCode: string): boolean {
    const id = Number(runId);
    if (!Number.isSafeInteger(id) || id <= 0) return false;
    const run = this.getRun(id);
    return !!run && run.process_code === processCode && run.model_registry_id === modelRegistryId && RECEIPT_STATUSES.has(run.status);
  }

  upsertState(input: { process_code: string; state: EngineState; progress_current?: number | null; progress_required?: number | null;
    reason_text?: string | null; last_run_id?: number | null }): void {
    getDatabase().prepare(`INSERT INTO ml_engine_state
        (process_code, state, progress_current, progress_required, reason_text, last_run_id, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(process_code) DO UPDATE SET state=excluded.state, progress_current=excluded.progress_current,
        progress_required=excluded.progress_required, reason_text=excluded.reason_text,
        last_run_id=excluded.last_run_id, updated_at=excluded.updated_at`)
      .run(input.process_code, input.state, input.progress_current ?? null, input.progress_required ?? null,
        input.reason_text ?? null, input.last_run_id ?? null, new Date().toISOString());
  }

  getState(processCode: string): EngineStateRow | null {
    return (getDatabase().prepare('SELECT * FROM ml_engine_state WHERE process_code=?').get(processCode) as EngineStateRow | undefined) ?? null;
  }
}

export const mlEngineRunRepository = new MlEngineRunRepository();
