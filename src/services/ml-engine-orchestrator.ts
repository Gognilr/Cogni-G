import { refreshProcessDag } from './background-evidence/dag';
import { graphBalanceRuntime } from './graph-balance-runtime';
import { graphBalanceFacts } from './graph-balance-facts';
import { analysisEnrichmentService } from './analysis-enrichment-service';
import { reconciliationService } from './reconciliation-service';
/**
 * V6.8 S3-2（R22 / R28）· S3-c：数据引擎编排器——本厂数据 → 样本 → 训练 → 注册候选 → 验证记录 → 影子期 →
 * 资格评估 / 批准 / 激活 → 自动退回，全程后台、全程留审计、全程不弹窗不进待办。
 *
 * 这是 `runAsDataEngine` 的唯一允许调用方（S3-b 静态门）。三条纪律：
 *  1. **凭据只包同步治理段**：注册 / 冻结 / 验证记录 / 评估 / 批准 / 激活 / 退回各自在一次同步的
 *     `asEngine(() => …)` 里完成；训练、配对、影子预测这些 await 工作不需要凭据，一律在上下文外。
 *     编排器因此不在上下文内创建定时器 / 监听器 / 懒单例（S3-b 复核点名的泄漏面）；
 *     定时器与 nudge 排队另经 `runOutsideDataEngineContext` 启动，且 `runAsDataEngine` 结束即吊销凭据。
 *  2. **每步失败停在该步**：写人话原因 + reason_code 到 ml_engine_runs / ml_engine_state，不弹窗、不进待办。
 *  3. **按工艺单飞**：进程内 Map + ml_engine_runs 的 RUNNING 部分唯一索引；启动时 markInterruptedRunning。
 * 只在 PRODUCTION、非沙盘、非冒烟、非受控档（R28-Q6）运行。训练在侧车里跑，主进程只 await，不阻塞界面。
 */
import { getDatabase } from '../main/database';
import {
  runAsDataEngine, runOutsideDataEngineContext, currentDataEngineActor,
  DATA_ENGINE_USER_ID, DATA_ENGINE_DISPLAY_NAME,
} from '../main/data-engine-identity';
import { makeLogger } from '../main/logger';
import { auditRepository } from '../repositories/audit-repository';
import { mlEngineRunRepository, EngineRunBusyError, type EngineState } from '../repositories/ml-engine-run-repository';
import { mlEngineThresholdRegistry, type RegisteredThresholds } from './ml-engine-threshold-registry';
import { toleranceForTargets } from './lab-repeatability-service';
import { classifyCandidateWindows, confirmEligibleWindows, detectPendingEngineWindows } from './ml-engine-sample-service';
import { historianImportService } from './historian-import-service';
import { modelRegistryService, type RegisteredModelVersion } from './model-registry-service';
import { mlReadinessConfigService } from './ml-readiness-config-service';
import { championChallengerService } from './champion-challenger-service';
import { modelQualificationService } from './model-qualification-service';
import { predictionObservationService } from './prediction-observation-service';
import { mlReadinessService } from './ml-readiness-service';
import { assessProductionBacktest } from './ml-production-backtest';
import { mlBridgeService } from './ml-bridge-service';
import { isProductionMode } from './runtime-mode-service';
import { securityProfileForAuthorization } from '../main/ipc-capabilities';
import { DEFAULT_CHAMPION_CRITERIA } from '../shared/contracts/champion-challenger';
import {
  ENGINE_ADMITTED_DATA_ORIGINS, SHADOW_MIN_OBSERVATIONS_PER_TARGET, SHADOW_MIN_DISTINCT_BATCHES, RETIRE_RECENT_OBSERVATIONS,
} from './ml-engine-contract';

const log = makeLogger('Service/MlEngine');
const CAP = 'model_qualification' as const;
const AUTO_APPROVAL_NOTE = 'R22 系统自动准入（B 级）';
/** H10：每工艺侧车保留的最近版本数（另加上岗 / 影子期 / 已批准的被点名保护的版本）。 */
export const ML_VERSION_KEEP_RECENT = 5;

export type EngineTrigger = string;
export interface EngineRunOutcome {
  coalesced: boolean;
  skipped?: boolean;
  run_id: number | null;
  status: 'SUCCEEDED' | 'FAILED' | 'SKIPPED' | 'COALESCED';
  stage: string;
  reason_code: string | null;
  reason_text: string | null;
}

/** 是否启动编排器的唯一判定（bootstrap 与门共用）：沙盘 / 冒烟 / 非 PRODUCTION / 受控档一律不启动。 */
export function engineStartDecision(input: { productionMode: boolean; sandbox: boolean; smoke: boolean; securityProfile: string }): { start: boolean; reason: string } {
  if (input.sandbox) return { start: false, reason: '沙盘实例不启动数据引擎' };
  if (input.smoke) return { start: false, reason: '冒烟实例不启动数据引擎' };
  if (!input.productionMode) return { start: false, reason: '非生产模式不启动数据引擎' };
  if (input.securityProfile !== 'single_user') return { start: false, reason: '受控档保留人工模型治理，不启动数据引擎' };
  return { start: true, reason: '' };
}

class StageFailure extends Error {
  constructor(readonly stage: string, readonly reasonCode: string, readonly reasonText: string, readonly state: EngineState = 'FAILED') {
    super(reasonText);
  }
}

/** 同步治理段：只在这里持有执行凭据（不得在其内 await / 建定时器 / 注册监听）。 */
function asEngine<T>(fn: (actor: ReturnType<typeof currentDataEngineActor>) => T): T {
  return runAsDataEngine(() => fn(currentDataEngineActor()));
}

const sysActor = { name: DATA_ENGINE_DISPLAY_NAME, userId: DATA_ENGINE_USER_ID };

function pretty(error: unknown): string { return error instanceof Error ? error.message : String(error); }

export class MlEngineOrchestrator {
  private running = new Map<string, Promise<EngineRunOutcome>>();
  private pending = new Map<string, EngineTrigger>();
  private shadowQueue: Array<{ taskId: number; processCode: string; rawPackage: Record<string, unknown> }> = [];
  private shadowDraining = false;
  private queuedNudges = 0;

  /** 只检查，不取消任何任务。nudge 在 setTimeout 与 runOnce 之间也属已排队。 */
  busyForSecurityProfileChange(): boolean {
    return this.queuedNudges > 0 || this.running.size > 0 || this.pending.size > 0 ||
      this.shadowDraining || this.shadowQueue.length > 0;
  }

  private timers: ReturnType<typeof setTimeout>[] = [];
  private started = false;
  /** 训练步的全局串行链：所有工艺共用一个侧车，训练提交与等待结果不得重叠（其余步骤各工艺可并行）。 */
  private trainChain: Promise<unknown> = Promise.resolve();
  private stopped = false;
  /** 门注入：改写「是否允许运行」判定（缺省取真实运行时）。 */
  gateOverride: (() => boolean) | null = null;

  // ───────────────────────── 启停与触发 ─────────────────────────
  enabled(): boolean {
    if (this.stopped) return false;
    if (this.gateOverride) return this.gateOverride();
    try {
      return engineStartDecision({ productionMode: isProductionMode(), sandbox: false, smoke: false, securityProfile: securityProfileForAuthorization() }).start;
    } catch { return false; }
  }

  /** The real main-process composition root registers this in every profile;
   * a disabled configuration produces explicit SKIPPED rather than false evidence. */
  registerGraphBalanceProvider(): void {
    analysisEnrichmentService.registerProvider({
      kind: 'material_balance', applicable: () => true,
      dependencies: d => graphBalanceFacts(d.task.id).fingerprint,
      readyCurrent: (d,payload) => reconciliationService.currentGraphReceipt(d.task.id,payload),
      compute: async view => {
        const facts = graphBalanceFacts(view.taskId);
        if (!facts.ok) return {status:'SKIPPED',reasonCode:facts.reason};
        if (view.signal.aborted) return {status:'SKIPPED',reasonCode:'BUDGET'};
        const modelId=this.ensureAutoBalanceModel(facts.value.processCode);
        if (!modelId) return {status:'SKIPPED',reasonCode:'AUTO_MODEL_UNAVAILABLE'};
        return reconciliationService.runGraphV2(view.taskId,modelId,view.signal);
      },
    });
    const { registerBackgroundProviders } = require('./background-evidence/provider') as typeof import('./background-evidence/provider');
    registerBackgroundProviders(analysisEnrichmentService);
  }

  /** There is no generic approval handle; derive from the current process only. */
  ensureAutoBalanceModel(pc:string):string|null {
    if (!pc.trim() || graphBalanceRuntime() !== 'ENABLED') return null;
    return asEngine(() => reconciliationService.ensureSystemGraphModel(pc));
  }

  /** bootstrap 调用（已按 engineStartDecision 判定过）：标 INTERRUPTED、安排首轮空闲运行与每日一次。 */
  start(): void {
    if (this.started) return;
    this.started = true; this.stopped = false;
    try { mlEngineRunRepository.markInterruptedRunning(); } catch (error) { log.warn(`标记遗留运行失败：${pretty(error)}`); }
    runOutsideDataEngineContext(() => {
      const sweep = (): void => { void this.sweepAll('SCHEDULE'); };
      const first = setTimeout(sweep, 5 * 60 * 1000);
      const daily = setInterval(sweep, 24 * 60 * 60 * 1000);
      first.unref?.(); daily.unref?.();
      this.timers.push(first, daily as unknown as ReturnType<typeof setTimeout>);
    });
  }

  /** 退出时调用：停止排队、清定时器、把 RUNNING 标 INTERRUPTED。 */
  stop(): void {
    this.stopped = true; this.started = false;
    for (const timer of this.timers) { clearTimeout(timer); clearInterval(timer as unknown as ReturnType<typeof setInterval>); }
    this.timers = [];
    this.pending.clear(); this.shadowQueue = [];
    try { mlEngineRunRepository.markInterruptedRunning(); } catch { /* 退出阶段库可能已关 */ }
  }

  /** 只排队、不等待、不抛错；返回是否排上。排队用的定时器在上下文外创建。 */
  nudge(processCode: string, trigger: EngineTrigger): boolean {
    const pc = String(processCode || '').trim();
    if (!pc || !this.enabled()) return false;
    runOutsideDataEngineContext(() => {
      const timer = setTimeout(() => {
        this.queuedNudges--;
        void this.runOnce(pc, trigger).catch(error => log.warn(`引擎运行异常：${pretty(error)}`));
      }, 0);
      this.queuedNudges++;
      timer.unref?.();
    });
    return true;
  }

  /** 分析链调用：对候选模型做影子观测（只排队；预测在上下文外异步执行）。 */
  queueShadowObservation(taskId: number, processCode: string, rawPackage: Record<string, unknown>): boolean {
    const pc = String(processCode || '').trim();
    if (!pc || !this.enabled()) return false;
    if (this.shadowQueue.length >= 50) this.shadowQueue.shift();
    this.shadowQueue.push({ taskId, processCode: pc, rawPackage });
    runOutsideDataEngineContext(() => {
      const timer = setTimeout(() => { void this.drainShadow(); }, 0);
      timer.unref?.();
    });
    return true;
  }

  async drainShadow(): Promise<number> {
    if (this.shadowDraining) return 0;
    this.shadowDraining = true; let done = 0;
    try {
      while (this.shadowQueue.length > 0 && this.enabled()) {
        const item = this.shadowQueue.shift()!;
        const candidate = this.shadowCandidate(item.processCode);
        if (!candidate) continue;
        try {
          await mlBridgeService.predictShadow(candidate.id, { task_id: item.taskId, context_json: item.rawPackage });
          done += 1;
        } catch (error) { log.warn(`影子预测未写入（任务 #${item.taskId}）：${pretty(error)}`); }
      }
    } finally { this.shadowDraining = false; }
    return done;
  }

  private async sweepAll(trigger: string): Promise<void> {
    if (!this.enabled()) return;
    const rows = getDatabase().prepare("SELECT DISTINCT process_code FROM steady_state_windows WHERE process_code IS NOT NULL AND trim(process_code)<>'' UNION SELECT process_code FROM cp_graph_nodes WHERE is_active=1 AND process_code IS NOT NULL").all() as Array<{ process_code: string }>;
    for (const row of rows) await this.runOnce(row.process_code, trigger).catch(error => log.warn(`引擎运行异常：${pretty(error)}`));
  }

  /** 把训练步排进全局单条 Promise 链：前一个（成功或失败）结束后才开始下一个。 */
  private serialTraining<T>(job: () => Promise<T>): Promise<T> {
    const run = this.trainChain.then(job, job);
    this.trainChain = run.catch(() => undefined);
    return run;
  }

  // ───────────────────────── 单飞入口 ─────────────────────────
  /** 同工艺并发触发只跑一次：运行中再来的触发合并成「跑完再补一轮」。 */
  runOnce(processCode: string, trigger: EngineTrigger): Promise<EngineRunOutcome> {
    const pc = String(processCode || '').trim();
    if (!this.enabled()) {
      return Promise.resolve({ coalesced: false, skipped: true, run_id: null, status: 'SKIPPED', stage: 'DISABLED', reason_code: 'ENGINE_DISABLED', reason_text: '当前运行环境不启动数据引擎' });
    }
    const inFlight = this.running.get(pc);
    if (inFlight) {
      this.pending.set(pc, trigger);
      return Promise.resolve({ coalesced: true, run_id: null, status: 'COALESCED', stage: 'COALESCED', reason_code: null, reason_text: '同工艺已有一轮在运行，本次触发已合并' });
    }
    // 每轮结束（成败皆然）整理一次旧版本目录：留最近 N 个 + 上岗 / 影子期 / 已批准，其余清理并写审计。
    const promise = this.execute(pc, trigger).then(async outcome => { await this.pruneVersions(pc); return outcome; }).finally(() => {
      this.running.delete(pc);
      const again = this.pending.get(pc);
      if (again !== undefined) { this.pending.delete(pc); void this.runOnce(pc, again).catch(() => undefined); }
    });
    this.running.set(pc, promise);
    return promise;
  }

  /**
   * H10：旧模型版本目录清理（体积上限）。保护集 = 本工艺所有未退役的已注册模型（候选 / 已验证 = 影子期、已批准、上岗）
   * 的 training_run_id，再加最近 `ML_VERSION_KEEP_RECENT` 个版本（含已退役的，供审计 / 回退）；侧车另外永远不删
   * 「最近一次训练」。有清理才写审计 `ML_MODEL_VERSIONS_PRUNED`（操作者「数据引擎」，详情带被删与保留的版本号）。
   * 清理失败只记日志，绝不影响引擎主流程。
   */
  private async pruneVersions(pc: string): Promise<void> {
    try {
      const rows = getDatabase().prepare(
        "SELECT training_run_id FROM ml_model_registry WHERE process_code=? AND status IN ('candidate','validated','approved','active') AND training_run_id IS NOT NULL AND trim(training_run_id)<>''",
      ).all(pc) as Array<{ training_run_id: string }>;
      const protectedIds = Array.from(new Set(rows.map(r => String(r.training_run_id).trim())));
      const result = await mlBridgeService.pruneModelVersions(pc, ML_VERSION_KEEP_RECENT, protectedIds);
      if (result?.ok && Array.isArray(result.removed) && result.removed.length > 0) {
        auditRepository.writeAuditLog({
          action_code: 'ML_MODEL_VERSIONS_PRUNED', action_target_type: 'process', action_target_id: 0,
          operator_name: DATA_ENGINE_DISPLAY_NAME,
          detail_json: JSON.stringify({ process_code: pc, keep_recent: ML_VERSION_KEEP_RECENT, removed: result.removed, kept: result.kept, protected_run_ids: protectedIds }),
        });
      }
    } catch (error) { log.warn(`[${pc}] 旧模型版本清理未完成：${pretty(error)}`); }
  }

  private async execute(pc: string, trigger: EngineTrigger): Promise<EngineRunOutcome> {
    let runId: number;
    try { runId = mlEngineRunRepository.startRun({ process_code: pc, trigger_source: trigger, stage: 'COLD_START' }); }
    catch (error) {
      if (error instanceof EngineRunBusyError) return { coalesced: true, run_id: null, status: 'COALESCED', stage: 'COALESCED', reason_code: 'ML_ENGINE_RUN_BUSY', reason_text: error.message };
      throw error;
    }
    let stage = 'COLD_START';
    const setStage = (next: string): void => { stage = next; mlEngineRunRepository.setStage(runId, next); };
    try {
      const outcome = await this.pipeline(pc, runId, setStage);
      mlEngineRunRepository.finishRun(runId, { status: 'SUCCEEDED', stage, reason_code: outcome.code, reason_text: outcome.text });
      mlEngineRunRepository.upsertState({ process_code: pc, state: outcome.state, progress_current: outcome.current ?? null, progress_required: outcome.required ?? null, reason_text: outcome.text, last_run_id: runId });
      return { coalesced: false, run_id: runId, status: 'SUCCEEDED', stage, reason_code: outcome.code, reason_text: outcome.text };
    } catch (error) {
      const failure = error instanceof StageFailure ? error : new StageFailure(stage, 'ENGINE_UNEXPECTED_ERROR', `数据引擎在「${stage}」出现意外错误：${pretty(error)}`);
      log.warn(`[${pc}] ${failure.stage} 失败：${failure.reasonText}`);
      mlEngineRunRepository.finishRun(runId, { status: 'FAILED', stage: failure.stage, reason_code: failure.reasonCode, reason_text: failure.reasonText });
      mlEngineRunRepository.upsertState({ process_code: pc, state: failure.state, reason_text: failure.reasonText, last_run_id: runId });
      return { coalesced: false, run_id: runId, status: 'FAILED', stage: failure.stage, reason_code: failure.reasonCode, reason_text: failure.reasonText };
    }
  }

  // ───────────────────────── 主流程 ─────────────────────────
  private async pipeline(pc: string, runId: number, setStage: (s: string) => void): Promise<{ state: EngineState; code: string | null; text: string; current?: number; required?: number }> {
    // R49 is independent of ML weights, readiness and the rest of the training pipeline.
    try { this.ensureAutoBalanceModel(pc); } catch (e) { log.warn(`[${pc}] 图谱衡算跳过：${pretty(e)}`); }
    // 步骤 8（先做，便宜）：已上岗模型自动退回
    setStage('WATCH');
    const retired = this.watchActiveModel(pc, runId);
    refreshProcessDag(pc);
    if (retired) return { state: 'RETIRED', code: retired.code, text: retired.text };

    // 有在影子期的候选 → 推进它（步骤 6–7）；没有才开新一轮（步骤 1–5）
    const candidate = this.shadowCandidate(pc);
    if (candidate) return this.advanceShadow(pc, runId, candidate, setStage);
    // H10：侧车按 training_run_id 保留并加载多个版本，候选训练不再顶掉上岗模型的权重——
    // 已有上岗模型时照常训练新候选进入影子期，与上岗模型并存（正式分析仍请求上岗版本）。
    return this.newCycle(pc, runId, setStage);
  }

  /** 工艺内有化验方法重复性、可作为目标的标签字段（目标集的候选，缺 r 的目标不进）。 */
  private labelFieldsWithTolerance(pc: string): { withR: string[]; missing: string[] } {
    const codes = (getDatabase().prepare(`SELECT DISTINCT f.field_code FROM field_dictionary f WHERE f.field_category='product' AND
      (f.process_code=? OR (f.process_code IS NULL AND EXISTS (SELECT 1 FROM cp_graph_node_metrics m
       JOIN cp_graph_nodes n ON n.node_id=m.node_id WHERE m.field_code=f.field_code AND n.process_code=?)))`)
      .all(pc,pc) as Array<{ field_code: string }>).map(r => r.field_code);
    const got = toleranceForTargets(codes);
    return { withR: Object.keys(got.tolerances).sort(), missing: got.missing.map(m => m.field_code) };
  }

  private async newCycle(pc: string, runId: number, setStage: (s: string) => void) {
    // ① 冷启动计数 + S3-3 稳态窗自动确认
    setStage('COLD_START');
    const notes = await detectPendingEngineWindows(pc);
    const classification = classifyCandidateWindows(pc, { allowImportReceiptGroups: true });
    if (classification.ambiguous.length > 0) {
      notes.push(`${classification.ambiguous.length} 个稳态窗有歧义未确认（${classification.ambiguous.map(v => `#${v.window_id} ${v.detail}`).join('；')}）`);
    }
    const confirmed = await confirmEligibleWindows(classification.eligible, sysActor, AUTO_APPROVAL_NOTE, { allowImportReceiptGroups: true });
    if (confirmed.error) notes.push(`稳态窗确认被拦：${confirmed.error}`);
    const { withR, missing } = this.labelFieldsWithTolerance(pc);
    if (withR.length === 0) {
      throw new StageFailure('PREREGISTER', 'ML_ENGINE_NO_REPEATABILITY', `未提供化验方法重复性：没有任何目标能确定工程精度门的容差${missing.length ? `（还差：${missing.join('、')}）` : ''}`);
    }
    const preview = await historianImportService.pairLabelsWithFeatures({
      commit: false, admittedDataOrigins: ENGINE_ADMITTED_DATA_ORIGINS, restrictProcessCode: pc, restrictLabelFields: withR, allowImportReceiptGroups: true,
    });
    const pooled = mlReadinessService.getProductionColdStartStatus(pc).paired_sample_count ?? 0;
    const need = 30;
    const fresh = preview.paired.length;
    if (fresh === 0 || pooled + fresh < need) {
      const text = `数据积累中：已有 ${pooled} 条、本轮可新增 ${fresh} 条配对样本，至少需要 ${need} 条${notes.length ? '；' + notes.join('；') : ''}`;
      return { state: 'ACCUMULATING' as EngineState, code: 'ACCUMULATING', text, current: pooled + fresh, required: need };
    }
    const targets = Array.from(new Set(preview.paired.map(p => p.field_code))).sort();

    // ② 预注册（训练前）
    setStage('PREREGISTER');
    const registered = asEngine(() => mlEngineThresholdRegistry.register(pc, CAP, targets));
    if (!registered.registration) throw new StageFailure('PREREGISTER', 'ML_ENGINE_NO_REPEATABILITY', registered.blocked_reason || '未提供化验方法重复性');
    const config = registered.registration.config;

    // ③④ 样本与准入 + 训练（A 自动、B 系统自动准入、C/D 被闸门拒）
    setStage('TRAIN');
    let paired;
    try {
      paired = await this.serialTraining(() => historianImportService.pairLabelsWithFeatures({
        commit: true, actor: sysActor, trainingApproval: { approvedBy: sysActor.name, note: AUTO_APPROVAL_NOTE },
        admittedDataOrigins: ENGINE_ADMITTED_DATA_ORIGINS, restrictProcessCode: pc, restrictLabelFields: config.target_fields,
        allowImportReceiptGroups: true,
      }));
    } catch (error) {
      throw new StageFailure('TRAIN', 'ML_ENGINE_TRAINING_BLOCKED', `样本准入或训练被拦：${pretty(error)}`);
    }
    const runs = paired.training_runs || [];
    if (runs.length > 1 || runs.some(row => row.process_code !== pc)) {
      throw new StageFailure('TRAIN', 'ML_ENGINE_TRAINING_SCOPE_MISMATCH', '训练收据不唯一或归属另一工艺，拒绝注册');
    }
    const [run] = runs;
    if (!run) throw new StageFailure('TRAIN', 'ML_ENGINE_NO_TRAINING_RUN', '本轮没有产生训练收据');
    if (!run.trained) throw new StageFailure('TRAIN', 'ML_ENGINE_TRAINING_FAILED', `训练未成功：${run.failure_reason || '未知原因'}`);

    // ⑤ 注册候选 → 冻结门槛（兑现预注册）→ 验证记录
    setStage('REGISTER');
    let model: RegisteredModelVersion;
    try { model = asEngine(actor => modelRegistryService.registerCandidate(run.run_db_id, actor)); }
    catch (error) { throw new StageFailure('REGISTER', 'ML_ENGINE_REGISTER_BLOCKED', `候选模型未能注册：${pretty(error)}`); }
    mlEngineRunRepository.attach(runId, { training_run_id: run.run_db_id, model_registry_id: model.id });
    try {
      asEngine(actor => mlReadinessConfigService.freeze(model.id, { ...(config as unknown as Record<string, number>), reason: 'R22 数据引擎：兑现训练前预注册' } as never, actor, CAP));
    } catch (error) { throw new StageFailure('REGISTER', 'ML_ENGINE_FREEZE_REFUSED', `门槛冻结被拒：${pretty(error)}`); }
    this.recordBacktestValidations(pc, model, config, runId);
    return { state: 'SHADOW' as EngineState, code: 'SHADOW_STARTED', text: `候选模型已注册，进入影子期（每个目标至少 ${SHADOW_MIN_OBSERVATIONS_PER_TARGET} 条观测、跨 ${SHADOW_MIN_DISTINCT_BATCHES} 个批次）`, current: 0, required: SHADOW_MIN_OBSERVATIONS_PER_TARGET };
  }

  /** 由训练收据的时间滚动回测生成 TIME / BATCH / 工程精度三条验证记录（OOD 与影子待影子期）。 */
  private recordBacktestValidations(pc: string, model: RegisteredModelVersion, config: RegisteredThresholds, runId: number): void {
    const db = getDatabase();
    const verified = modelRegistryService.verifyRegisteredModel(model.id);
    const targets = config.target_fields || [];
    const status = (verified.evidence.metrics.status || {}) as Record<string, Record<string, unknown>>;
    const mae: Record<string, number> = {};
    const p95: Record<string, number> = {};
    const p95Missing: string[] = [];
    for (const t of targets) {
      const v = Number(status[t]?.mae); if (Number.isFinite(v) && v >= 0) mae[t] = v;
      const q = status[t]?.abs_error_p95;
      if (typeof q === 'number' && Number.isFinite(q) && q >= 0) p95[t] = q; else p95Missing.push(t);
    }
    let trainingTargets: unknown;
    try {
      const declaration = JSON.parse(verified.evidence.job.training_config_json || '{}') as Record<string, unknown>;
      trainingTargets = declaration?.target_field_codes;
    } catch { trainingTargets = null; }
    const d1 = assessProductionBacktest(verified.evidence.metrics, trainingTargets, config.min_interval_coverage,
      { registeredTargets: config.target_fields });
    const tol = config.engineering_tolerance_by_target || {};
    // 工程精度门：化验重复性 r 是「两次测量差的 95% 界」，所以拿时间滚动绝对误差的 P95 去比，不用更宽松的平均误差；
    // P95 缺失（样本不足 / 旧侧车没给）一律 fail-closed：该记录 pass=false 且原因明示，绝不用 MAE 顶替。
    const within = targets.length > 0 && p95Missing.length === 0 && targets.every(t => p95[t] <= tol[t]);
    const sha = verified.evidence.job.dataset_sha256;
    const base = { model_registry_id: model.id, process_code: pc, dataset_snapshot_id: sha };
    const rec = (type: string, metrics: Record<string, unknown>, pass: boolean): void => {
      asEngine(actor => championChallengerService.recordValidationRun({ ...base, validation_type: type, metrics: { ...metrics, engine_run_id: runId }, pass }, actor));
    };
    const common = { mae_by_target: mae, basis: 'training_receipt_time_rolling_batch', d1_missing: d1.missing };
    rec('TIME_HOLDOUT', common, d1.passed && Object.keys(mae).length === targets.length);
    rec('BATCH_HOLDOUT', common, d1.passed && Object.keys(mae).length === targets.length);
    if (Object.keys(p95).length === 0) {
      throw new StageFailure('REGISTER', 'ML_ENGINE_ABS_ERROR_P95_MISSING', `训练收据没有给出任何目标的时间滚动绝对误差 P95（样本不足或侧车版本过旧），工程精度门无法评估，已停止：${targets.join('、')}`);
    }
    rec('ENGINEERING_TOLERANCE', {
      abs_error_p95_by_target: p95, tolerance_by_target: tol, error_statistic: 'time_rolling_abs_error_p95',
      p95_missing_targets: p95Missing, reason: p95Missing.length ? `以下目标缺时间滚动绝对误差 P95：${p95Missing.join('、')}` : null,
    }, within);
    void db;
  }

  // ───────────────────────── 影子期 ─────────────────────────
  private shadowCandidate(pc: string): RegisteredModelVersion | null {
    return (getDatabase().prepare(`SELECT r.* FROM ml_model_registry r JOIN model_training_runs run ON run.id=r.training_run_evidence_id
      WHERE r.process_code=? AND r.status IN ('candidate','validated') AND run.created_by_user_id=? ORDER BY r.id DESC LIMIT 1`)
      .get(pc, DATA_ENGINE_USER_ID) as RegisteredModelVersion | undefined) ?? null;
  }

  private async advanceShadow(pc: string, runId: number, model: RegisteredModelVersion, setStage: (s: string) => void) {
    setStage('SHADOW');
    mlEngineRunRepository.attach(runId, { model_registry_id: model.id });
    const frozen = mlReadinessConfigService.activeConfig(model.id, CAP);
    if (!frozen) throw new StageFailure('SHADOW', 'ML_ENGINE_NO_FROZEN_THRESHOLDS', '候选模型没有冻结门槛，无法评估影子期');
    const th = frozen.thresholds as unknown as RegisteredThresholds;
    const targets = th.target_fields || [];
    const stats = predictionObservationService.shadowStats(model.id, targets);
    const worst = Math.min(...stats.map(s => s.observed), Number.POSITIVE_INFINITY);
    const minBatches = Math.min(...stats.map(s => s.batches), Number.POSITIVE_INFINITY);
    const short = stats.filter(s => s.observed < SHADOW_MIN_OBSERVATIONS_PER_TARGET || s.batches < SHADOW_MIN_DISTINCT_BATCHES);
    if (short.length > 0) {
      const text = `影子期观测中：${short.map(s => `${s.target_field_code} 已有 ${s.observed} 条、${s.batches} 个批次`).join('；')}（每目标至少 ${SHADOW_MIN_OBSERVATIONS_PER_TARGET} 条、跨 ${SHADOW_MIN_DISTINCT_BATCHES} 个批次）`;
      return { state: 'SHADOW' as EngineState, code: 'SHADOW_ACCUMULATING', text, current: Number.isFinite(worst) ? worst : 0, required: SHADOW_MIN_OBSERVATIONS_PER_TARGET };
    }
    void minBatches;
    const minCov = Number(th.min_interval_coverage);
    const tol = th.engineering_tolerance_by_target || {};
    const attempts = stats.reduce((n, s) => n + s.attempts, 0);
    const failed = stats.reduce((n, s) => n + s.failed, 0);
    const failureRate = attempts ? failed / attempts : 1;
    const covOk = stats.every(s => s.coverage !== null && s.coverage >= minCov);
    const judged = stats.reduce((n, s) => n + s.ood_judged, 0);
    const flagged = stats.reduce((n, s) => n + s.ood_flagged, 0);
    const oodRate = judged ? flagged / judged : null;
    const sha = modelRegistryService.verifyRegisteredModel(model.id).evidence.job.dataset_sha256;
    const have = new Set((getDatabase().prepare('SELECT validation_type FROM model_validation_runs WHERE model_registry_id=?').all(model.id) as Array<{ validation_type: string }>).map(r => r.validation_type));
    const base = { model_registry_id: model.id, process_code: pc, dataset_snapshot_id: sha };
    const rec = (type: string, metrics: Record<string, unknown>, pass: boolean): void => {
      asEngine(actor => championChallengerService.recordValidationRun({ ...base, validation_type: type, metrics: { ...metrics, engine_run_id: runId }, pass }, actor));
    };
    if (!have.has('OOD')) {
      if (oodRate === null) return { state: 'SHADOW' as EngineState, code: 'SHADOW_NO_OOD_JUDGEMENT', text: '影子观测里没有检测器的超出应用域判定，暂不能评估 OOD', current: worst, required: SHADOW_MIN_OBSERVATIONS_PER_TARGET };
      rec('OOD', { observed_ood_rate: oodRate, max_ood_rate: th.max_ood_rate, sample_count: judged }, oodRate <= Number(th.max_ood_rate));
    }
    if (!have.has('SHADOW')) {
      rec('SHADOW', {
        sample_count: worst, failure_rate: failureRate, constraint_violation_rate: 0, same_snapshot: true, recommendations_written: 0,
        note: '影子预测从不产生建议，约束违规与建议写入按定义为 0（门另有「影子不写 ml_prediction_results」的反例）',
        per_target: Object.fromEntries(stats.map(s => [s.target_field_code, { observed: s.observed, batches: s.batches, coverage: s.coverage, mae: s.mae, tolerance: tol[s.target_field_code] ?? null }])),
      }, covOk && failureRate <= DEFAULT_CHAMPION_CRITERIA.max_shadow_failure_rate);
    }
    // ⑦ 资格评估 → 批准 → 激活
    setStage('QUALIFY');
    const gate = { evidence_reference: sha };
    const assessed = asEngine(actor => modelQualificationService.assess(model.id, {
      actor_name: actor.name, actor_user_id: actor.userId, actor_role: actor.role,
      data_gate: gate, time_holdout: gate, batch_holdout: gate, ood: gate, engineering_tolerance: gate, shadow: gate,
    }));
    if (assessed.qualification_status !== 'QUALIFIED') {
      const text = `资格评估未通过（${assessed.qualification_status}）：${assessed.missing_evidence.join('；') || '证据不全'}`;
      return { state: 'SHADOW' as EngineState, code: 'QUALIFICATION_NOT_MET', text, current: worst, required: Number(th.min_verified_labels_per_target) };
    }
    setStage('ACTIVATE');
    const previous = (getDatabase().prepare("SELECT id FROM ml_model_registry WHERE process_code=? AND status='active' LIMIT 1").get(pc) as { id: number } | undefined)?.id ?? null;
    asEngine(actor => {
      modelRegistryService.validate(model.id, actor);
      modelRegistryService.approve(model.id, '数据引擎自动：全部客观门通过', actor);
      modelRegistryService.activate(model.id, `数据引擎自动上岗${previous ? `，替换旧模型 #${previous}` : ''}`, actor);
    });
    refreshProcessDag(pc);
    return { state: 'QUALIFIED' as EngineState, code: 'ACTIVATED', text: `全部客观门通过，已自动上岗${previous ? `（旧模型 #${previous} 已退役）` : ''}` };
  }

  // ───────────────────────── 自动退回 ─────────────────────────
  private watchActiveModel(pc: string, runId: number): { code: string; text: string } | null {
    const db = getDatabase();
    const active = db.prepare("SELECT id, activated_at FROM ml_model_registry WHERE process_code=? AND status='active' ORDER BY id DESC LIMIT 1").get(pc) as { id: number; activated_at: string | null } | undefined;
    if (!active) return null;
    let code: string | null = null; let text = '';
    const drift = db.prepare(`SELECT id FROM audit_logs WHERE action_code='ML_FEATURE_SCHEMA_DRIFT_ALERT'
      AND detail_json LIKE ? AND created_at>=COALESCE(?, '') LIMIT 1`).get(`%"model_registry_id":${active.id}%`, active.activated_at ? active.activated_at.replace('T', ' ').slice(0, 19) : null);
    if (drift) { code = 'ML_FEATURE_SCHEMA_DRIFT'; text = '已上岗模型出现特征契约漂移，已自动退回；分析回到「本次无本厂历史数据支撑」，请重训'; }
    if (!code) {
      const th = mlReadinessConfigService.activeConfig(active.id, CAP)?.thresholds as { min_interval_coverage?: number } | undefined;
      const min = Number(th?.min_interval_coverage);
      if (Number.isFinite(min)) {
        const recent = predictionObservationService.recentCoverage(active.id, RETIRE_RECENT_OBSERVATIONS);
        if (recent.coverage !== null && recent.coverage < min) {
          code = 'COVERAGE_BELOW_THRESHOLD';
          text = `已上岗模型最近 ${recent.n} 条观测的区间覆盖率 ${(recent.coverage * 100).toFixed(0)}% 低于冻结门槛 ${(min * 100).toFixed(0)}%，已自动退回`;
        }
      }
    }
    if (!code) return null;
    mlEngineRunRepository.attach(runId, { model_registry_id: active.id });
    asEngine(actor => modelRegistryService.retire(active.id, `${code}：${text}`, actor));
    auditRepository.writeAuditLog({
      action_code: 'ML_ENGINE_AUTO_RETIRED_ALERT', action_target_type: 'ml_model_registry', action_target_id: active.id,
      operator_name: DATA_ENGINE_DISPLAY_NAME, detail_json: JSON.stringify({ process_code: pc, reason_code: code, reason: text, engine_run_id: runId }),
    });
    return { code, text };
  }
}

export const mlEngineOrchestrator = new MlEngineOrchestrator();
