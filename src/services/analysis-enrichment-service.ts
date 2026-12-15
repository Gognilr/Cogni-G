/**
 * V7.0 W3-4 共用底座：后台增强证据「先算好、落库、构建时只读」。
 *
 * 为什么：`taskContextBuilder.build()` 是同步函数，被预览、离线导出、在线直连等十余处调用；
 * 物料衡算、反推、灵敏度、样本盲区都要异步调侧车，没法在 build() 里现算。各入口自己临时算
 * 会破坏 W2-1「预览 / 直连 / .cdp 三路同源」，同一任务还会被算两遍、结果可能不同。
 *
 * 做法：
 *   1. 四个异步入口（`desensitization:previewFull` → cdp-export-service 预览、`cdp:export`、
 *      在线直连 external-model-call-service、`model:enqueue` 队列）在调 build() **之前**
 *      `await analysisEnrichmentService.ensure(taskId)`；
 *   2. ensure 按 kind 调已注册提供者，结果写 `task_analysis_enrichments`（v122）；
 *      相同输入复用有效 READY 与确定性 SKIPPED，物料衡算的暂时失败按持久时间退避；
 *   3. build() 只同步调 `getReadyEnrichments()`，取 input_sha256 等于当前任务输入哈希的 READY 行，
 *      按 `ENRICHMENT_BLOCK_KEYS` 装成顶层块（例如 `material_balance_evidence`）；
 *   4. 块内只放本地原始值；出境前由 `outbound/context-projection.ts` 的注册投影函数逐块投影，
 *      没有注册投影函数的块一律删除（R54 ②）。
 *
 * 铁律（R54 ①）：提供者异常、超时、超出整体预算都只写一行 SKIPPED + 原因码，**ensure 绝不外抛**，
 * 不阻断核心分析链。依赖本地 ML 权重的提供者第一行调 `qualifiedLocalModel()`
 * （`ml-model-eligibility.ts`），取不到即 SKIPPED(NO_QUALIFIED_MODEL)。
 */
import { makeLogger } from '../main/logger';
import { getDatabase } from '../main/database';
import { processRepository } from '../repositories/process-repository';
import { semanticSha256Hex } from '../shared/contracts/canonical-hash';
import type { TaskDetail } from '../shared/types';
import type { AnalysisTask } from '../shared/types/task';
// kind 与块名的唯一约定表在纯常量文件里（出境投影模块也读它，不能拖入数据库依赖）。
import { ENRICHMENT_BLOCK_KEYS, type EnrichmentKind } from './analysis-enrichment-kinds';

export { ENRICHMENT_BLOCK_KEYS, type EnrichmentKind };

const log = makeLogger('Svc/enrichment');

/** 原因码（SKIPPED / FAILED 行的 reason_code；提供者可另返回自己的原因码）。 */
export const ENRICHMENT_REASON = Object.freeze({
  NOT_APPLICABLE: 'NOT_APPLICABLE',
  APPLICABLE_ERROR: 'APPLICABLE_ERROR',
  PROVIDER_ERROR: 'PROVIDER_ERROR',
  TIMEOUT: 'TIMEOUT',
  BUDGET: 'BUDGET',
  PAYLOAD_INVALID: 'PAYLOAD_INVALID',
  NO_QUALIFIED_MODEL: 'NO_QUALIFIED_MODEL',
});

/** 默认整体时间预算。无提供者注册时 ensure 只做一次哈希与查表，远低于此值。 */
export const DEFAULT_ENRICHMENT_BUDGET_MS = 10_000;

/** 交给提供者的任务视图（只读）。 */
export interface EnrichmentTask {
  taskId: number;
  task: AnalysisTask;
  detail: TaskDetail;
  processCode: string | null;
  /** 当前任务输入哈希（= 本次落库行的 input_sha256）。 */
  inputSha256: string;
  /** 超时或超出整体预算时触发；提供者应据此中止侧车请求。 */
  signal: AbortSignal;
}

export type EnrichmentResult =
  | { status: 'READY'; payload: unknown; modelVersionId?: string | null }
  | { status: 'SKIPPED' | 'FAILED'; reasonCode: string };

/**
 * 提供者接口。`applicable` 同步、轻量；`compute` 可异步调侧车。
 *   · 返回 READY + payload（本地原始结果，不出境；须可 JSON 序列化）；
 *   · 返回 SKIPPED + 原因码（缺测点、无合格模型等，同一输入不再重算）；
 *   · 返回 FAILED + 原因码（暂时性失败，下次 ensure 会重算）；
 *   · 抛错 / 超时都由 ensure 兜成 SKIPPED，提供者无需自己 try/catch。
 */
export interface EnrichmentProvider {
  kind: EnrichmentKind;
  /** Fingerprint external facts actually consumed by this provider (no writes or sidecar). */
  dependencies?(detail: TaskDetail, shared?: Map<string, unknown>): unknown;
  retryTransient?: boolean;
  /** Verify the model/solver receipt still exists and is approved, independently of identical input facts. */
  readyCurrent?(detail: TaskDetail, payload: unknown, version?: string|null, input?: string): boolean;
  applicable(task: EnrichmentTask): boolean;
  compute(task: EnrichmentTask): Promise<EnrichmentResult> | EnrichmentResult;
  /** 单提供者超时（毫秒）；缺省为整体预算剩余时间。 */
  timeoutMs?: number;
}

export interface EnsureOptions {
  budgetMs?: number;
}

export interface EnsureItem {
  kind: EnrichmentKind;
  status: 'READY' | 'SKIPPED' | 'FAILED';
  reasonCode: string | null;
  /** true = 命中既有 READY / SKIPPED 行，未调提供者。 */
  cached: boolean;
}

export interface EnsureReport {
  taskId: number;
  inputSha256: string | null;
  items: EnsureItem[];
}

export interface ReadyEnrichment {
  kind: EnrichmentKind;
  blockKey: string;
  payload: unknown;
  modelVersionId: string | null;
}

// Persisted receipt times prevent a burst from preview, queue and direct-send paths.
// Retry happens on the next normal ensure only; no timer, polling or background retry loop.
export const BALANCE_TRANSIENT_RETRY_MS = 60_000;
function retryBalanceSkip(kind:EnrichmentKind, row:StoredRow, now:number, optIn=false):boolean {
  if ((kind!=='material_balance' && !optIn) || row.status!=='SKIPPED' ||
    !['TIMEOUT','BUDGET','PROVIDER_ERROR'].includes(row.reason_code ?? '')) return false;
  const last=Date.parse(row.computed_at);
  return !Number.isFinite(last) || now-last>=BALANCE_TRANSIENT_RETRY_MS || last-now>BALANCE_TRANSIENT_RETRY_MS;
}

const VOLATILE_KEYS = new Set(['created_at', 'updated_at']);

/**
 * 任务输入哈希：只覆盖「会改变分析输入」的内容——任务的目标 / 约束 / 工艺 / 周期 / 批次锚点，
 * 以及六层包的全部取值行；排除任务状态、外发授权、时间戳等预览→发送之间必然变化的字段，
 * 否则预览与发送永远落在两个哈希上，同源无从谈起。
 *
 * 说明：仓库现有的 `input_manifest_sha256`（v099 / cdp-export-service）是**导出包正文**的哈希，
 * 正文本身要包含增强块，拿它当增强证据的输入键会成环，所以这里另立「任务输入」口径，
 * 哈希计算仍走唯一实现 `semanticSha256Hex`（canonical-hash），不另写规范化。
 */
export function computeTaskInputSha256(detail: TaskDetail): string {
  const t = detail.task;
  const input = {
    task: {
      id: t.id,
      task_type: t.task_type,
      process_code: t.process_code ?? null,
      target_summary: t.target_summary ?? null,
      constraint_summary: t.constraint_summary ?? null,
      cycle_id: t.cycle_id ?? null,
      cycle_phase_hours: t.cycle_phase_hours ?? null,
      production_batch_id: t.production_batch_id ?? null,
      linked_batch_code: t.linked_batch_code ?? null,
    },
    raw_materials: detail.raw_materials,
    raw_material_metrics: detail.raw_material_metrics,
    process_metric_values: detail.process_metric_values,
    stage_result_values: detail.stage_result_values,
    product_result_values: detail.product_result_values,
  };
  // JSON 往返：把 NaN / Date 等非 JSON 值收敛成 JSON 数据模型，并剔除行级时间戳。
  const normalized = JSON.parse(JSON.stringify(input, (key, value) => (VOLATILE_KEYS.has(key) ? undefined : value)));
  return semanticSha256Hex('analysis-enrichment.task-input', normalized);
}

interface StoredRow {
  computed_at:string;
  kind: string;
  status: 'READY' | 'SKIPPED' | 'FAILED';
  reason_code: string | null;
  payload_json: string | null;
  model_version_id: string | null;
}

function tableExists(): boolean {
  return !!getDatabase().prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_analysis_enrichments'").get();
}

class TimeoutSignal extends Error {
  constructor(readonly reasonCode: string) { super(reasonCode); }
}

export class AnalysisEnrichmentService {
  constructor(private readonly receiptClock:()=>number = Date.now) {}
  private readonly providers = new Map<EnrichmentKind, EnrichmentProvider>();
  private readonly inflight = new Map<string, Promise<EnsureReport>>();

  private inputKeys(detail: TaskDetail, taskHash: string, only?: EnrichmentKind): Map<EnrichmentKind, string> {
    const keys = new Map<EnrichmentKind, string>();
    const shared = new Map<string,unknown>();
    for (const p of this.providers.values()) {
      if (only && p.kind !== only) continue;
      if (!p.dependencies) { keys.set(p.kind, taskHash); continue; }
      // A failed dependency read must never authorize reuse of a previously cached result.
      try { keys.set(p.kind, semanticSha256Hex('analysis-enrichment.provider-input', { taskHash, kind: p.kind, facts: p.dependencies(detail,shared) })); }
      catch (error) { log.warn(`[enrichment] ${p.kind} dependency read failed; omit this provider: ${(error as Error).message}`); }
    }
    return keys;
  }

  /** 注册（或替换）某 kind 的提供者。返回注销函数，供测试复位。 */
  registerProvider(provider: EnrichmentProvider): () => void {
    if (!Object.prototype.hasOwnProperty.call(ENRICHMENT_BLOCK_KEYS, provider.kind)) {
      throw new Error(`未知的增强证据类别：${provider.kind}（先在 ENRICHMENT_BLOCK_KEYS 登记块名）`);
    }
    this.providers.set(provider.kind, provider);
    return () => { if (this.providers.get(provider.kind) === provider) this.providers.delete(provider.kind); };
  }

  listProviderKinds(): EnrichmentKind[] {
    return [...this.providers.keys()];
  }

  /**
   * 在 build() 之前调用。绝不抛错；返回本次各 kind 的处置（供诊断，调用方通常忽略）。
   * 同一任务同一输入的并发调用合并为一次（多模型并行分发时不会重复调侧车）。
   */
  ensure(taskId: number, options: EnsureOptions = {}): Promise<EnsureReport> {
    const empty: EnsureReport = { taskId, inputSha256: null, items: [] };
    if (this.providers.size === 0) return Promise.resolve(empty);
    const {referentialIntegrityService}=require('./referential-integrity-service') as typeof import('./referential-integrity-service');
    if (referentialIntegrityService.getRepairModeStatus().active) return Promise.resolve({...empty,items:[...this.providers.keys()]
      .map(kind=>({kind,status:'SKIPPED',reasonCode:'READ_ONLY_REPAIR',cached:false}))});
    let detail: TaskDetail | null;
    let inputSha256: string;
    try {
      detail = processRepository.getTaskDetail(taskId);
      if (!detail) return Promise.resolve(empty);
      inputSha256 = computeTaskInputSha256(detail);
      if (!tableExists()) return Promise.resolve({ ...empty, inputSha256 });
    } catch (error) {
      log.warn(`[enrichment] 任务 ${taskId} 输入读取失败，跳过后台增强（不阻断）:: ${(error as Error).message}`);
      return Promise.resolve(empty);
    }
    const inputKeys = this.inputKeys(detail, inputSha256);
    const key = JSON.stringify([taskId, inputSha256, [...inputKeys]]);
    const running = this.inflight.get(key);
    if (running) return running;
    const work = this.run(taskId, detail, inputSha256, inputKeys, options)
      .catch(error => {
        log.warn(`[enrichment] 任务 ${taskId} 后台增强异常（不阻断）:: ${(error as Error).message}`);
        return { taskId, inputSha256, items: [] } as EnsureReport;
      })
      .finally(() => { this.inflight.delete(key); });
    this.inflight.set(key, work);
    return work;
  }

  /**
   * build() 的同步读取口：只返回 input_sha256 等于当前任务输入哈希的 READY 行，按 kind 排序。
   * 表不存在、读取失败一律返回空数组（不阻断构建）。
   */
  getReadyEnrichments(taskId: number, detail?: TaskDetail | null): ReadyEnrichment[] {
    try {
      const current = detail ?? processRepository.getTaskDetail(taskId);
      if (!current || current.task.id !== taskId || !tableExists()) return [];
      const inputSha256 = computeTaskInputSha256(current);
      const currentKeys = this.inputKeys(current, inputSha256);
      const rows = getDatabase().prepare(`SELECT kind, input_sha256, status, reason_code, payload_json, model_version_id, computed_at
          FROM task_analysis_enrichments WHERE task_id=? AND status='READY' ORDER BY kind`).all(taskId) as (StoredRow & { input_sha256: string })[];
      const out: ReadyEnrichment[] = [];
      for (const row of rows) {
        if (currentKeys.get(row.kind as EnrichmentKind) !== row.input_sha256) continue;
        if (!Object.prototype.hasOwnProperty.call(ENRICHMENT_BLOCK_KEYS, row.kind) || row.payload_json == null) continue;
        try {
          const payload=JSON.parse(row.payload_json);
          const provider=this.providers.get(row.kind as EnrichmentKind);
          if (provider?.readyCurrent && !provider.readyCurrent(current,payload,row.model_version_id,row.input_sha256)) continue;
          out.push({
            kind: row.kind as EnrichmentKind,
            blockKey: ENRICHMENT_BLOCK_KEYS[row.kind as EnrichmentKind],
            payload,
            modelVersionId: row.model_version_id,
          });
        } catch { /* 损坏行不进上下文 */ }
      }
      return out;
    } catch (error) {
      log.warn(`[enrichment] 任务 ${taskId} 增强证据读取失败（按无证据构建）:: ${(error as Error).message}`);
      return [];
    }
  }

  private readStored(taskId: number, inputSha256: string): Map<string, StoredRow> {
    const rows = getDatabase().prepare(`SELECT kind, status, reason_code, payload_json, model_version_id, computed_at
        FROM task_analysis_enrichments WHERE task_id = ? AND input_sha256 = ?`).all(taskId, inputSha256) as StoredRow[];
    return new Map(rows.map(row => [row.kind, row]));
  }

  private write(taskId: number, kind: EnrichmentKind, inputSha256: string, result: EnrichmentResult): EnsureItem {
    let status = result.status;
    let reasonCode: string | null = result.status === 'READY' ? null : (String(result.reasonCode || '').trim() || ENRICHMENT_REASON.PROVIDER_ERROR);
    let payloadJson: string | null = null;
    let modelVersionId: string | null = null;
    if (result.status === 'READY') {
      try {
        payloadJson = JSON.stringify(result.payload);
        if (typeof payloadJson !== 'string') throw new Error('payload 不可序列化');
        modelVersionId = result.modelVersionId == null ? null : String(result.modelVersionId);
      } catch {
        status = 'SKIPPED';
        reasonCode = ENRICHMENT_REASON.PAYLOAD_INVALID;
        payloadJson = null;
      }
    }
    try {
      const db = getDatabase();
      db.transaction(() => {
        db.prepare(`INSERT INTO task_analysis_enrichments
            (task_id, kind, input_sha256, model_version_id, status, reason_code, payload_json, computed_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(task_id, kind, input_sha256) DO UPDATE SET
            model_version_id = excluded.model_version_id, status = excluded.status,
            reason_code = excluded.reason_code, payload_json = excluded.payload_json,
            computed_at = excluded.computed_at`)
          .run(taskId, kind, inputSha256, modelVersionId, status, reasonCode, payloadJson, new Date(this.receiptClock()).toISOString());
        // 旧输入的同类证据已不可能被读到（build 只认当前哈希），随手清掉，避免台账无限增长。
        db.prepare('DELETE FROM task_analysis_enrichments WHERE task_id = ? AND kind = ? AND input_sha256 <> ?')
          .run(taskId, kind, inputSha256);
      })();
    } catch (error) {
      log.warn(`[enrichment] 任务 ${taskId} ${kind} 证据写入失败（不阻断）:: ${(error as Error).message}`);
    }
    return { kind, status, reasonCode, cached: false };
  }

  private async run(taskId: number, detail: TaskDetail, taskHash: string, inputKeys: Map<EnrichmentKind, string>, options: EnsureOptions): Promise<EnsureReport> {
    const budgetMs = Number.isFinite(options.budgetMs) && (options.budgetMs as number) >= 0
      ? (options.budgetMs as number) : DEFAULT_ENRICHMENT_BUDGET_MS;
    const deadline = Date.now() + budgetMs;
    const items: EnsureItem[] = [];
    const pending: Array<Promise<EnsureItem>> = [];
    const processCode = typeof detail.task.process_code === 'string' && detail.task.process_code.trim()
      ? detail.task.process_code.trim() : null;

    for (const provider of this.providers.values()) {
      const inputSha256 = inputKeys.get(provider.kind);
      if (!inputSha256) {
        items.push({ kind: provider.kind, status: 'SKIPPED', reasonCode: 'DEPENDENCY_UNAVAILABLE', cached: false });
        continue;
      }
      const hit = this.readStored(taskId, inputSha256).get(provider.kind);
      let fresh = hit?.status === 'READY';
      if (fresh && provider.readyCurrent) {
        try { fresh = !!hit?.payload_json && provider.readyCurrent(detail,JSON.parse(hit.payload_json),hit.model_version_id,inputSha256); } catch { fresh=false; }
      }
      if (hit && (fresh || (hit.status === 'SKIPPED' && !retryBalanceSkip(provider.kind,hit,this.receiptClock(),provider.retryTransient)))) {
        items.push({ kind: provider.kind, status: hit.status, reasonCode: hit.reason_code, cached: true });
        continue;
      }
      const controller = new AbortController();
      const view: EnrichmentTask = {
        taskId, task: detail.task, detail, processCode, inputSha256, signal: controller.signal,
      };
      let applicable = false;
      try {
        applicable = provider.applicable(view) === true;
      } catch (error) {
        log.warn(`[enrichment] ${provider.kind} applicable() 抛错，按跳过处理:: ${(error as Error).message}`);
        items.push(this.write(taskId, provider.kind, inputSha256, { status: 'SKIPPED', reasonCode: ENRICHMENT_REASON.APPLICABLE_ERROR }));
        continue;
      }
      if (!applicable) {
        items.push(this.write(taskId, provider.kind, inputSha256, { status: 'SKIPPED', reasonCode: ENRICHMENT_REASON.NOT_APPLICABLE }));
        continue;
      }
      pending.push(this.runProvider(provider, view, controller, deadline));
    }
    items.push(...await Promise.all(pending));
    return { taskId, inputSha256: taskHash, items };
  }

  private async runProvider(
    provider: EnrichmentProvider, view: EnrichmentTask, controller: AbortController, deadline: number,
  ): Promise<EnsureItem> {
    const remaining = Math.max(0, deadline - Date.now());
    const ownTimeout = Number.isFinite(provider.timeoutMs) && (provider.timeoutMs as number) > 0
      ? Math.min(provider.timeoutMs as number, remaining) : remaining;
    // 剩余预算先于提供者自身超时耗尽时记 BUDGET，否则记 TIMEOUT。
    const timeoutCode = ownTimeout < remaining ? ENRICHMENT_REASON.TIMEOUT : ENRICHMENT_REASON.BUDGET;
    let timer: NodeJS.Timeout | null = null;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new TimeoutSignal(timeoutCode)), ownTimeout);
    });
    let result: EnrichmentResult;
    try {
      if (remaining <= 0) throw new TimeoutSignal(ENRICHMENT_REASON.BUDGET);
      const computed = Promise.resolve().then(() => provider.compute(view));
      computed.catch(() => { /* 超时后迟到的拒绝不得成为未处理拒绝 */ });
      result = await Promise.race([computed, timeout]);
      if (!result || (result.status !== 'READY' && result.status !== 'SKIPPED' && result.status !== 'FAILED')) {
        result = { status: 'SKIPPED', reasonCode: ENRICHMENT_REASON.PAYLOAD_INVALID };
      }
    } catch (error) {
      if (error instanceof TimeoutSignal) {
        result = { status: 'SKIPPED', reasonCode: error.reasonCode };
      } else {
        log.warn(`[enrichment] ${provider.kind} 计算失败，按跳过处理（不阻断）:: ${(error as Error)?.message ?? error}`);
        result = { status: 'SKIPPED', reasonCode: ENRICHMENT_REASON.PROVIDER_ERROR };
      }
    } finally {
      if (timer) clearTimeout(timer);
      if (!controller.signal.aborted) controller.abort();
    }
    // Never let an older, slower run replace evidence for newer process measurements.
    try {
      const current = processRepository.getTaskDetail(view.taskId);
      if (current && this.inputKeys(current, computeTaskInputSha256(current),provider.kind).get(provider.kind) === view.inputSha256) {
        return this.write(view.taskId, provider.kind, view.inputSha256, result);
      }
    } catch { /* input changed/unavailable; old proof must not be persisted */ }
    return { kind: provider.kind, status: 'SKIPPED', reasonCode: 'INPUT_CHANGED', cached: false };
  }
}

export const analysisEnrichmentService = new AnalysisEnrichmentService();
