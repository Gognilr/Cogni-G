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
import { resolveImportDataGroup } from './import-data-group-service';
import type { SteadyWindow } from './historian-import-service';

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
  paired_label_record_count: number | null;
  paired_label_records_by_target: Array<{ field_code: string; count: number }> | null;
  confirmed_production_batch_count: number | null;
  import_data_group_count: number | null;
  /** 上一轮（最近一条已结束运行）的结果；没有则为 null。 */
  last_run: { status: string; reason_code: string | null; finished_at: string | null } | null;
  /** 引擎状态行的最近更新时间。 */
  updated_at: string | null;
  /** 引擎状态行最近一次的原因码（给卡片映射「为什么还没上岗」）。 */
  reason_code: string | null;
  active_model: { model_version: string; activated_at: string | null } | null;
  candidate_in_shadow: boolean;
  sampling_hint?: { field:string; band:'HIGH'|'LOW' };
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
    // 标签记录、训练资格和文件分组是不同事实；任何读取失败均保留未知。
    let labels: Array<{ field_code: string; count: number }> | null = null;
    let productionBatches: number | null = null;
    let importGroups: number | null = null;
    try {
      labels = db.prepare(`SELECT p.label_field_code AS field_code, COUNT(DISTINCT p.id) AS count
        FROM label_pairings p JOIN steady_state_windows w ON w.window_id=p.window_id
        JOIN field_dictionary f ON f.field_code=p.label_field_code
        WHERE w.process_code=? AND (f.process_code=? OR f.process_code IS NULL)
        GROUP BY p.label_field_code ORDER BY p.label_field_code`).all(processCode, processCode) as Array<{ field_code: string; count: number }>;
    } catch { /* 标签记录未知，不改变训练资格 */ }
    try {
      productionBatches = (db.prepare("SELECT COUNT(*) AS n FROM production_batches WHERE process_code=? AND status='confirmed'").get(processCode) as { n: number }).n;
    } catch { /* 生产批次未知 */ }
    try {
      const windows = db.prepare("SELECT * FROM steady_state_windows WHERE process_code=? AND status='confirmed'").all(processCode) as SteadyWindow[];
      const groups = new Set<string>();
      for (const window of windows) { const group = resolveImportDataGroup(db, window); if (group) groups.add(group.id); }
      importGroups = groups.size;
    } catch { /* 文件分组未知，不生成生产批次 */ }
    const hint=options.engineEnabled && options.securityProfile==='single_user' && active
      ? (require('./background-evidence/presentation') as typeof import('./background-evidence/presentation')).latestSamplingHint(processCode)
      : undefined;
    return {
      process_code: processCode,
      phase,
      running,
      engine_enabled: options.engineEnabled,
      security_profile: options.securityProfile === 'single_user' ? 'single_user' : 'controlled',
      progress: progressValid ? { current: Number(state!.progress_current), required: Number(state!.progress_required) } : null,
      paired_sample_count: paired.samples,
      paired_batch_count: paired.batches,
      paired_label_record_count: labels === null ? null : labels.reduce((sum, item) => sum + item.count, 0),
      paired_label_records_by_target: labels,
      confirmed_production_batch_count: productionBatches,
      import_data_group_count: importGroups,
      last_run: lastFinished,
      updated_at: state ? state.updated_at : null,
      reason_code: state && state.last_run_id ? (mlEngineRunRepository.getRun(state.last_run_id)?.reason_code ?? null) : null,
      active_model: active,
      candidate_in_shadow: candidate && !!active,
      ...(hint?{sampling_hint:hint}:{}),
    };
  }
}

export const mlEngineStatusService = new MlEngineStatusService();
