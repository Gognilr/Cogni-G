/**
 * V6.1 P1：流水线状态聚合器 IPC。
 *
 * `pipeline:getState` 是纯聚合读取，登录态即可调用，不验 Capability Token
 * ——与既有只读 IPC（historian:listBatches/getBatchDetail、batchLineage:list/card）同惯例。
 */
import { ipcMain } from 'electron';
import { z } from 'zod';
import { IpcContext } from '../ipc-context';
import { ipcErr, ipcOk } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { PipelineStateError, pipelineStateService } from '../../services/pipeline-state-service';
import { productionBatchAccessService } from '../../services/production-batch-access-service';
import { decisionPipelineOrchestrator, DecisionPipelineError } from '../../services/decision-pipeline-orchestrator';
import { governanceService } from '../../services/governance-service';
import { getDatabase } from '../database';

const GetStateInput = z.object({ batchId: z.number().int().positive() });
const DecisionPipelineStartInput = z.object({
  manifest_id: z.number().int().positive(),
  idempotency_key: z.string().trim().min(8).max(128),
  intent: z.object({
    goal: z.string().trim().min(1).max(1000),
    preferred_strategy: z.enum(['CONSERVATIVE', 'BALANCED', 'AGGRESSIVE']).nullable().optional(),
  }).strict(),
  candidates: z.array(z.record(z.string(), z.unknown())).min(1).max(100),
  objective_senses: z.record(z.string(), z.enum(['maximize', 'minimize'])),
  supersedes_run_id: z.string().trim().min(8).max(128).nullable().optional(),
}).strict();
const DecisionPipelineRunInput = z.object({ run_id: z.string().trim().min(8).max(128) }).strict();
const DecisionPipelineRetryInput = DecisionPipelineRunInput.extend({ idempotency_key: z.string().trim().min(8).max(128) }).strict();
const DecisionPipelineOptionsInput = z.object({ task_id: z.number().int().positive() }).strict();

export function registerPipelineHandlers(ctx: IpcContext): void {
  ipcMain.handle('pipeline:getState', (_event, raw: unknown) => {
    const parsed = parseIpcInput(GetStateInput, raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
    } catch (error) {
      return ipcErr('UNAUTHORIZED', (error as Error).message);
    }
    try {
      productionBatchAccessService.assertImportBatch(ctx.currentUser(), parsed.data.batchId);
      return ipcOk(pipelineStateService.getState(parsed.data.batchId));
    } catch (error) {
      if (error instanceof PipelineStateError) return ipcErr(error.errorCode, error.message);
      return ipcErr('PIPELINE_STATE_FAILED', (error as Error).message);
    }
  });

  // R2：选择器只返回当前会话真正可执行的 manifest/model 组合。未知任务与越权任务
  // 统一返回不可用，避免通过候选数量、工艺或模型版本探测其他用户的任务事实。
  ipcMain.handle('decisionPipeline:options', (_event, raw: unknown) => {
    const parsed = parseIpcInput(DecisionPipelineOptionsInput, raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      ctx.assertTaskAccess(parsed.data.task_id);
      const db = getDatabase();
      const task = db.prepare(`SELECT t.id,t.process_code,p.model_version
        FROM analysis_tasks t
        LEFT JOIN ml_prediction_results p ON p.task_id=t.id
        WHERE t.id=?`).get(parsed.data.task_id) as { id: number; process_code: string | null; model_version: string | null } | undefined;
      if (!task) throw new Error('任务不可用或无权访问');
      const { readLocalComparisons } = require('../../services/decision-result-binding') as typeof import('../../services/decision-result-binding');
      const comparisons = readLocalComparisons(task.id, (manifestId) => {
        ctx.assertEntityAccess('run_manifest', manifestId, 'read');
        governanceService.assertResourceAccess(ctx.actor(), {
          action: 'READ', resource_type: 'DECISION_CANDIDATE', resource_id: String(manifestId),
        });
      });
      const reference = comparisons.length ? { comparisons } : {};
      if (!task.process_code || !task.model_version) {
        return ipcOk({ task_id: parsed.data.task_id, manifests: [], models: [], ...reference });
      }

      const actor = ctx.actor();
      const manifestRows = db.prepare(`SELECT m.id,m.model_version,m.evidence_snapshot_id,m.created_at
        FROM decision_run_manifests m
        INNER JOIN production_evidence_snapshots s ON s.id=m.evidence_snapshot_id
        WHERE m.task_id=? AND s.task_id=? AND s.snapshot_status='VALID'
          AND s.process_code=? AND m.model_version=?
          AND COALESCE(m.algorithm_version,'') <> 'decision-local-four.v1'
        ORDER BY m.created_at DESC,m.id DESC`).all(
        task.id, task.id, task.process_code, task.model_version,
      ) as Array<{ id: number; model_version: string; evidence_snapshot_id: string; created_at: string }>;
      const manifests = manifestRows.filter((manifest) => {
        try {
          ctx.assertEntityAccess('run_manifest', manifest.id, 'execute');
          const scope = governanceService.resolveResourceScope('DECISION_CANDIDATE', String(manifest.id));
          governanceService.assertAccess({ userId: actor.userId, name: actor.name, role: actor.role }, {
            action: 'CREATE', resource_type: 'DECISION_CANDIDATE', resource_id: String(manifest.id), scope,
          });
          return true;
        } catch (_) {
          return false;
        }
      });
      // 没有可执行清单时不返回模型枚举，避免把“有模型但没有可执行证据”的
      // 内部事实暴露给 renderer；页面也会因 optionsReady=false 保持阻断。
      const models = manifests.length === 0 ? [] : db.prepare(`SELECT id,model_version,process_code,status
        FROM ml_model_registry
        WHERE process_code=? AND model_version=? AND status IN ('active','approved')
        ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END,id DESC`).all(
          task.process_code, task.model_version,
        ) as Array<{ id: number; model_version: string; process_code: string; status: 'active' | 'approved' }>;
      // R2 页面恢复：只把已经通过同一受权筛选的 manifest 最近状态交给 renderer。
      // 这样刷新/重新进入页面时，RUNNING 可取消、FAILED/CANCELLED 可重试，
      // 同时不暴露未授权 manifest 的 run_id 或审计细节。
      const latestRuns = manifests.map((manifest) => {
        try { return decisionPipelineOrchestrator.getLatestForManifest(manifest.id); }
        catch (_) { return null; }
      }).filter((state): state is NonNullable<typeof state> => Boolean(state));
      const activeRun = latestRuns.find((state) => ['RUNNING', 'FAILED', 'CANCELLED'].includes(state.status))
        || latestRuns[0]
        || null;
      return ipcOk({ task_id: task.id, process_code: task.process_code, model_version: task.model_version, manifests, models, latest_runs: latestRuns, active_run: activeRun, ...reference });
    } catch (_) {
      return ipcErr('DECISION_PIPELINE_OPTIONS_UNAVAILABLE', '任务不可用或无权访问');
    }
  });

  // V6.3 R1：唯一决策编排入口。renderer 只提交 manifest/意图/候选；actor、
  // scope、治理授权、版本和各门结论均由当前主进程会话及权威事实重算。
  ipcMain.handle('decisionPipeline:start', async (_event, raw: unknown) => {
    const parsed = parseIpcInput(DecisionPipelineStartInput, raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      if (!ctx.sensitiveIpcLimiter.tryRemoveTokens(1)) return ipcErr('IPC_RATE_LIMIT_EXCEEDED', '决策编排调用过于频繁');
      const actor = ctx.actor();
      ctx.assertEntityAccess('run_manifest', parsed.data.manifest_id, 'execute');
      const scope = governanceService.resolveResourceScope('DECISION_CANDIDATE', String(parsed.data.manifest_id));
      const grant = governanceService.assertAccess({ userId: actor.userId, name: actor.name, role: actor.role }, {
        action: 'CREATE', resource_type: 'DECISION_CANDIDATE', resource_id: String(parsed.data.manifest_id), scope,
      });
      const frozenUserId = actor.userId;
      const result = await decisionPipelineOrchestrator.start(parsed.data as never, actor, { ...grant, scope }, () => {
        if (ctx.actor().userId !== frozenUserId) throw Object.assign(new Error('编排期间主进程会话已切换'), { code: 'SESSION_ACTOR_CHANGED' });
      });
      return ipcOk(result);
    } catch (error) {
      const value = error as DecisionPipelineError & { errorCode?: string };
      return ipcErr(value.code || value.errorCode || 'DECISION_PIPELINE_FAILED', value.message);
    }
  });

  ipcMain.handle('decisionPipeline:get', (_event, raw: unknown) => {
    const parsed = parseIpcInput(DecisionPipelineRunInput, raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      const state = decisionPipelineOrchestrator.get(parsed.data.run_id);
      if (!state) return ipcErr('PIPELINE_NOT_FOUND', '流水线不存在');
      ctx.assertEntityAccess('run_manifest', state.manifest_id, 'read');
      return ipcOk(state);
    } catch (error) {
      const value = error as DecisionPipelineError & { errorCode?: string };
      return ipcErr(value.code || value.errorCode || 'DECISION_PIPELINE_READ_FAILED', value.message);
    }
  });

  ipcMain.handle('decisionPipeline:cancel', (_event, raw: unknown) => {
    const parsed = parseIpcInput(DecisionPipelineRunInput, raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      const current = decisionPipelineOrchestrator.get(parsed.data.run_id);
      if (!current) return ipcErr('PIPELINE_NOT_FOUND', '流水线不存在');
      ctx.assertEntityAccess('run_manifest', current.manifest_id, 'execute');
      return ipcOk(decisionPipelineOrchestrator.cancel(parsed.data.run_id, ctx.actor()));
    } catch (error) {
      const value = error as DecisionPipelineError & { errorCode?: string };
      return ipcErr(value.code || value.errorCode || 'DECISION_PIPELINE_CANCEL_FAILED', value.message);
    }
  });

  ipcMain.handle('decisionPipeline:retry', async (_event, raw: unknown) => {
    const parsed = parseIpcInput(DecisionPipelineRetryInput, raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      const current = decisionPipelineOrchestrator.get(parsed.data.run_id);
      if (!current) return ipcErr('PIPELINE_NOT_FOUND', '流水线不存在');
      const actor = ctx.actor();
      ctx.assertEntityAccess('run_manifest', current.manifest_id, 'execute');
      const scope = governanceService.resolveResourceScope('DECISION_CANDIDATE', String(current.manifest_id));
      const grant = governanceService.assertAccess({ userId: actor.userId, name: actor.name, role: actor.role }, {
        action: 'CREATE', resource_type: 'DECISION_CANDIDATE', resource_id: String(current.manifest_id), scope,
      });
      const frozenUserId = actor.userId;
      return ipcOk(await decisionPipelineOrchestrator.retry(parsed.data.run_id, parsed.data.idempotency_key, actor, { ...grant, scope }, () => {
        if (ctx.actor().userId !== frozenUserId) throw Object.assign(new Error('重试期间主进程会话已切换'), { code: 'SESSION_ACTOR_CHANGED' });
      }));
    } catch (error) {
      const value = error as DecisionPipelineError & { errorCode?: string };
      return ipcErr(value.code || value.errorCode || 'DECISION_PIPELINE_RETRY_FAILED', value.message);
    }
  });
}
