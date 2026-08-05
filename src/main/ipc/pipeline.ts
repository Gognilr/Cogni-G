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
