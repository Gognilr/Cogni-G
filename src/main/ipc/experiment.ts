import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { ipcErr, ipcOk } from '../ipc-result';
import { capabilityManager } from '../ipc-capabilities';
import { experimentService } from '../../services/experiment-service';
import fs from 'fs';
import { createHash } from 'crypto';

/** V5.5：轻量实验记录底座。读操作按 owner 归属过滤，所有写操作均需 experiment.edit。 */
export function registerExperimentHandlers(ctx: IpcContext): void {
  const actor = () => {
    const user = ctx.currentUser();
    return { userId: user.id, name: user.display_name || user.username, role: user.role } as const;
  };
  const requireToken = (token?: string) => {
    try { capabilityManager.verify(token || '', 'experiment.edit', { reusable: true }); return null; }
    catch (e) { return ipcErr('CAPABILITY_REQUIRED', (e as Error).message); }
  };
  const object = (value: unknown): Record<string, unknown> | null =>
    value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

  ipcMain.handle('experiment:list', () => {
    try { return ipcOk(experimentService.list(actor())); }
    catch (e) { return ipcErr('LIST_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:get', (_event, id: unknown) => {
    try {
      const item = experimentService.get(id, actor());
      return item ? ipcOk(item) : ipcErr('NOT_FOUND', '实验记录不存在');
    } catch (e) { return ipcErr('GET_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:create', (_event, params: unknown, token?: string) => {
    const auth = requireToken(token); if (auth) return auth;
    const input = object(params); if (!input) return ipcErr('INVALID_PARAM', '参数不合法');
    try { return ipcOk(experimentService.create(input, actor())); }
    catch (e) { return ipcErr('CREATE_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:addSample', (_event, experimentId: unknown, params: unknown, token?: string) => {
    const auth = requireToken(token); if (auth) return auth;
    const input = object(params); if (!input) return ipcErr('INVALID_PARAM', '参数不合法');
    try { return ipcOk(experimentService.addSample(experimentId, input, actor())); }
    catch (e) { return ipcErr('ADD_SAMPLE_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:assign', (_event, experimentId: unknown, userId: unknown, userName: unknown, token?: string) => {
    const auth = requireToken(token); if (auth) return auth;
    try { ctx.requireAdmin(); return ipcOk(experimentService.assign(experimentId, userId, userName, actor())); }
    catch (e) { return ipcErr('ASSIGN_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:addMeasurement', (_event, experimentId: unknown, params: unknown, token?: string) => {
    const auth = requireToken(token); if (auth) return auth;
    const input = object(params); if (!input) return ipcErr('INVALID_PARAM', '参数不合法');
    try { return ipcOk(experimentService.addMeasurement(experimentId, input, actor())); }
    catch (e) { return ipcErr('ADD_MEASUREMENT_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:reviewMeasurement', (_event, experimentId: unknown, measurementId: unknown, note?: unknown, token?: string) => {
    const auth = requireToken(token); if (auth) return auth;
    try { return ipcOk(experimentService.reviewMeasurement(experimentId, measurementId, actor(), note == null ? null : String(note))); }
    catch (e) { return ipcErr('REVIEW_MEASUREMENT_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:addAttachment', (_event, experimentId: unknown, params: unknown, token?: string) => {
    const auth = requireToken(token); if (auth) return auth;
    const input = object(params); if (!input) return ipcErr('INVALID_PARAM', '参数不合法');
    try {
      ctx.assertSafeFilePath(input.local_path);
      const stat = fs.statSync(input.local_path);
      if (!stat.isFile()) return ipcErr('INVALID_PARAM', '附件路径不是文件');
      const fileSha256 = createHash('sha256').update(fs.readFileSync(input.local_path)).digest('hex');
      return ipcOk(experimentService.addAttachment(experimentId, {
        ...input, file_name: input.file_name == null ? require('path').basename(input.local_path) : input.file_name,
        file_sha256: fileSha256, file_size: stat.size,
      }, actor()));
    } catch (e) { return ipcErr('ADD_ATTACHMENT_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:transition', (_event, experimentId: unknown, toStatus: unknown, note?: unknown, token?: string) => {
    const auth = requireToken(token); if (auth) return auth;
    const status = String(toStatus || '');
    if (!['in_progress', 'completed', 'void'].includes(status)) return ipcErr('INVALID_PARAM', '目标状态不合法');
    try { return ipcOk(experimentService.transition(experimentId, status as 'in_progress' | 'completed' | 'void', actor(), note == null ? null : String(note))); }
    catch (e) {
      const err = e as Error & { code?: string };
      return ipcErr(err.code || 'TRANSITION_FAILED', err.message);
    }
  });
  ipcMain.handle('experiment:listFeedbackCandidates', (_event, experimentId: unknown) => {
    try { return ipcOk(experimentService.listCandidates(experimentId, actor())); }
    catch (e) { return ipcErr('LIST_CANDIDATES_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:createFeedbackCandidate', (_event, experimentId: unknown, candidateType: unknown, reason: unknown, token?: string) => {
    const auth = requireToken(token); if (auth) return auth;
    try { return ipcOk(experimentService.createFeedbackCandidate(experimentId, candidateType, reason, actor())); }
    catch (e) { return ipcErr('CREATE_CANDIDATE_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:decideFeedbackCandidate', (_event, candidateId: unknown, decision: unknown, note?: unknown, token?: string) => {
    const auth = requireToken(token); if (auth) return auth;
    try {
      ctx.requireAdmin();
      return ipcOk(experimentService.decideFeedbackCandidate(candidateId, decision, note == null ? null : String(note), actor()));
    } catch (e) {
      const err = e as Error & { code?: string };
      return ipcErr(err.code || 'DECIDE_CANDIDATE_FAILED', err.message);
    }
  });
  ipcMain.handle('experiment:stageTrainingCandidate', (_event, candidateId: unknown, token?: string) => {
    const auth = requireToken(token); if (auth) return auth;
    try { return ipcOk(experimentService.stageTrainingCandidate(candidateId, actor())); }
    catch (e) { return ipcErr('STAGE_TRAINING_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:createTrainingJob', (_event, stagingItemId: unknown, token?: string) => {
    const auth = requireToken(token); if (auth) return auth;
    try { return ipcOk(experimentService.createTrainingJob(stagingItemId, actor())); }
    catch (e) { return ipcErr('CREATE_TRAINING_JOB_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:validateTrainingJob', (_event, jobId: unknown, token?: string) => {
    const auth = requireToken(token); if (auth) return auth;
    try { return ipcOk(experimentService.validateTrainingJob(jobId, actor())); }
    catch (e) { return ipcErr('VALIDATE_TRAINING_JOB_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:trainingState', (_event, experimentId: unknown) => {
    try { return ipcOk(experimentService.trainingState(experimentId, actor())); }
    catch (e) { return ipcErr('TRAINING_STATE_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:setControlledProtocol', (_event, experimentId: unknown, input: unknown, token?: string) => {
    const auth = requireToken(token); if (auth) return auth; const params = object(input); if (!params) return ipcErr('INVALID_PARAM', '参数不合法');
    try { return ipcOk(experimentService.setControlledProtocol(experimentId, params, actor())); } catch (e) { return ipcErr('PROTOCOL_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:recordAcceptanceResult', (_event, experimentId: unknown, result: unknown, deviations: unknown, token?: string) => {
    const auth = requireToken(token); if (auth) return auth; const params = object(result); if (!params) return ipcErr('INVALID_PARAM', 'result 不合法');
    try { return ipcOk(experimentService.recordAcceptanceResult(experimentId, params, deviations, actor())); } catch (e) { return ipcErr('ACCEPTANCE_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:recordSampleEvent', (_event, experimentId: unknown, input: unknown, token?: string) => {
    const auth = requireToken(token); if (auth) return auth; const params = object(input); if (!params) return ipcErr('INVALID_PARAM', '参数不合法');
    try { return ipcOk(experimentService.recordSampleEvent(experimentId, params, actor())); } catch (e) { return ipcErr('SAMPLE_EVENT_FAILED', (e as Error).message); }
  });
}
