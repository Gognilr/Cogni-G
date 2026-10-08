/**
 * V6.8 S3-4（R18）：驾驶舱「本厂数据引擎」只读卡的状态源。
 *
 * 只读、无写通道：把 S3-c 的 ml_engine_state / ml_engine_runs 与模型注册表（谁在岗）、
 * 既有冷启动计数（已配对样本 / 批次）合成一个按工艺的状态。这里只给**事实与分类**，
 * 不拼用户文案——文案在渲染层按 phase 与 reason_code 映射成人话（reason_text 里有窗口号、字段编码，
 * 属于审计口径，不直接上卡片）。
 *
 * phase 判定顺序（与卡片文案一一对应）：
 *  1. 该工艺此刻有一条 RUNNING 运行            → TRAINING（正在整理样本 / 训练）
 *  2. 注册表里有 active 模型                    → QUALIFIED（已上岗；若另有候选在影子期，candidate_in_shadow=true）
 *  3. ml_engine_state 有行                      → 照 state（ACCUMULATING / SHADOW / FAILED / RETIRED；QUALIFIED 但已无在岗模型按 NOT_STARTED）
 *  4. 其余                                      → NOT_STARTED
 */
import { getDatabase } from '../main/database';
import { mlEngineRunRepository } from '../repositories/ml-engine-run-repository';
import { mlReadinessService } from './ml-readiness-service';

export type EnginePhase = 'NOT_STARTED' | 'ACCUMULATING' | 'TRAINING' | 'SHADOW' | 'QUALIFIED' | 'FAILED' | 'RETIRED';

export interface EngineStatus {
  process_code: string;
  phase: EnginePhase;
  /** 当前运行是否在跑（phase=TRAINING 时恒为 true）。 */
  running: boolean;
  /** 本环境是否会自动运行引擎（受控档 / 非正式模式 / 沙盘 / 冒烟为 false）。 */
  engine_enabled: boolean;
  /** 当前安全档位（读不到按受控档）：受控档不跑引擎、模型靠人工治理，卡片据此给出「模型治理」入口。 */
  security_profile: 'single_user' | 'controlled';
  progress: { current: number; required: number } | null;
  paired_sample_count: number | null;
  paired_batch_count: number | null;
  /** 上一轮（最近一条已结束运行）的结果；没有则为 null。 */
  last_run: { status: string; reason_code: string | null; finished_at: string | null } | null;
  /** 引擎状态行的最近更新时间。 */
  updated_at: string | null;
  /** 引擎状态行最近一次的原因码（给卡片映射「为什么还没上岗」）。 */
  reason_code: string | null;
  active_model: { model_version: string; activated_at: string | null } | null;
  candidate_in_shadow: boolean;
}

interface StateRow { state: string; progress_current: number | null; progress_required: number | null; updated_at: string; last_run_id: number | null }

class MlEngineStatusService {
  getStatus(processCodeRaw: unknown, options: { engineEnabled: boolean; securityProfile?: 'single_user' | 'controlled' }): EngineStatus {
    const processCode = typeof processCodeRaw === 'string' ? processCodeRaw.trim() : '';
    if (!processCode || processCode.length > 128) throw new Error('process_code 不合法');
    const db = getDatabase();

    const running = !!db.prepare("SELECT 1 FROM ml_engine_runs WHERE process_code=? AND status='RUNNING' LIMIT 1").get(processCode);
    const active = (db.prepare("SELECT model_version, activated_at FROM ml_model_registry WHERE process_code=? AND status='active' ORDER BY id DESC LIMIT 1")
      .get(processCode) as { model_version: string; activated_at: string | null } | undefined) ?? null;
    const candidate = !!db.prepare("SELECT 1 FROM ml_model_registry WHERE process_code=? AND status IN ('candidate','validated') LIMIT 1").get(processCode);
    const state = (mlEngineRunRepository.getState(processCode) as StateRow | null) ?? null;
    const lastFinished = (db.prepare("SELECT status, reason_code, finished_at FROM ml_engine_runs WHERE process_code=? AND status<>'RUNNING' ORDER BY id DESC LIMIT 1")
      .get(processCode) as { status: string; reason_code: string | null; finished_at: string | null } | undefined) ?? null;

    let phase: EnginePhase;
    if (running) phase = 'TRAINING';
    else if (active) phase = 'QUALIFIED';
    else if (state && state.state !== 'QUALIFIED') phase = state.state as EnginePhase;
    else phase = 'NOT_STARTED';

    let paired: { samples: number | null; batches: number | null } = { samples: null, batches: null };
    try {
      const cold = mlReadinessService.getProductionColdStartStatus(processCode);
      paired = { samples: cold.paired_sample_count ?? null, batches: cold.paired_batch_count ?? null };
    } catch { /* 冷启动计数读不到只是少两个数字，不影响引擎卡 */ }

    const progressValid = state && state.progress_current !== null && state.progress_required !== null && state.progress_required > 0;
    return {
      process_code: processCode,
      phase,
      running,
      engine_enabled: options.engineEnabled,
      security_profile: options.securityProfile === 'single_user' ? 'single_user' : 'controlled',
      progress: progressValid ? { current: Number(state!.progress_current), required: Number(state!.progress_required) } : null,
      paired_sample_count: paired.samples,
      paired_batch_count: paired.batches,
      last_run: lastFinished,
      updated_at: state ? state.updated_at : null,
      reason_code: state && state.last_run_id ? (mlEngineRunRepository.getRun(state.last_run_id)?.reason_code ?? null) : null,
      active_model: active,
      candidate_in_shadow: candidate && !!active,
    };
  }
}

export const mlEngineStatusService = new MlEngineStatusService();
