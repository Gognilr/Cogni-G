import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { ipcErr, ipcOk } from '../ipc-result';
import { capabilityManager } from '../ipc-capabilities';
import { experimentService } from '../../services/experiment-service';
import { getDatabase } from '../database';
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
  const requireTrainingToken = (token?: string) => {
    try { capabilityManager.consume(token || '', 'experiment.train'); return null; }
    catch (e) { return ipcErr('CAPABILITY_REQUIRED', (e as Error).message); }
  };
  const object = (value: unknown): Record<string, unknown> | null =>
    value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  const positiveId = (value: unknown, _name: string): number | null => {
    const raw = String(value).trim();
    if (!/^(?:[1-9]\d*)$/.test(raw)) return null;
    const id = parseInt(raw, 10);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  };
  const optionalPositiveId = (value: unknown, name: string): number | null | 'invalid' => {
    if (value === undefined || value === null || String(value).trim() === '') return null;
    return positiveId(value, name) ?? 'invalid';
  };
  const childBelongsToExperiment = (table: 'experiment_samples' | 'experiment_measurements', childId: number, experimentId: number): boolean =>
    Boolean(getDatabase().prepare(`SELECT 1 FROM ${table} WHERE id = ? AND experiment_id = ?`).get(childId, experimentId));
  const accessError = (code: 'ENTITY_NOT_FOUND' | 'ENTITY_ACCESS_DENIED', message: string): Error & { errorCode: string } =>
    Object.assign(new Error(message), { errorCode: code });

  ipcMain.handle('experiment:list', () => {
    try { return ipcOk(experimentService.list(actor())); }
    catch (e) { return ipcErr('LIST_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:get', (_event, id: unknown) => {
    const experimentId = positiveId(id, 'experimentId');
    if (experimentId == null) return ipcErr('INVALID_PARAM', 'experimentId 不合法');
    ctx.assertEntityAccess('experiment', experimentId, 'read');
    try {
      const item = experimentService.get(experimentId, actor());
      return item ? ipcOk(item) : ipcErr('NOT_FOUND', '实验记录不存在');
    } catch (e) { return ipcErr('GET_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:create', (_event, params: unknown, token?: string) => {
    const input = object(params); if (!input) return ipcErr('INVALID_PARAM', '参数不合法');
    const linked: Array<[string, 'task' | 'doe_campaign' | 'doe_run' | 'scaleup_run']> = [
      ['linked_task_id', 'task'], ['linked_doe_campaign_id', 'doe_campaign'],
      ['linked_doe_run_id', 'doe_run'], ['linked_scaleup_run_id', 'scaleup_run'],
    ];
    for (const [field, kind] of linked) {
      const id = optionalPositiveId(input[field], field);
      if (id === 'invalid') return ipcErr('INVALID_PARAM', `${field} 不合法`);
      if (id != null) ctx.assertEntityAccess(kind, id, 'read');
    }
    const auth = requireToken(token); if (auth) return auth;
    try { return ipcOk(experimentService.create(input, actor())); }
    catch (e) { return ipcErr('CREATE_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:addSample', (_event, experimentId: unknown, params: unknown, token?: string) => {
    const input = object(params); if (!input) return ipcErr('INVALID_PARAM', '参数不合法');
    const eid = positiveId(experimentId, 'experimentId'); if (eid == null) return ipcErr('INVALID_PARAM', 'experimentId 不合法');
    ctx.assertEntityAccess('experiment', eid, 'write');
    const parentId = optionalPositiveId(input.parent_sample_id, 'parent_sample_id');
    if (parentId === 'invalid') return ipcErr('INVALID_PARAM', 'parent_sample_id 不合法');
    if (parentId != null && !childBelongsToExperiment('experiment_samples', parentId, eid)) {
      throw accessError('ENTITY_ACCESS_DENIED', '父样品不属于当前实验');
    }
    const auth = requireToken(token); if (auth) return auth;
    try { return ipcOk(experimentService.addSample(eid, input, actor())); }
    catch (e) { return ipcErr('ADD_SAMPLE_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:assign', (_event, experimentId: unknown, userId: unknown, userName: unknown, token?: string) => {
    const eid = positiveId(experimentId, 'experimentId'); if (eid == null) return ipcErr('INVALID_PARAM', 'experimentId 不合法');
    ctx.assertEntityAccess('experiment', eid, 'write');
    const auth = requireToken(token); if (auth) return auth;
    try { ctx.requireAdmin(); return ipcOk(experimentService.assign(eid, userId, userName, actor())); }
    catch (e) { return ipcErr('ASSIGN_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:addMeasurement', (_event, experimentId: unknown, params: unknown, token?: string) => {
    const input = object(params); if (!input) return ipcErr('INVALID_PARAM', '参数不合法');
    const eid = positiveId(experimentId, 'experimentId'); if (eid == null) return ipcErr('INVALID_PARAM', 'experimentId 不合法');
    ctx.assertEntityAccess('experiment', eid, 'write');
    const sampleId = optionalPositiveId(input.sample_id, 'sample_id');
    if (sampleId === 'invalid') return ipcErr('INVALID_PARAM', 'sample_id 不合法');
    if (sampleId != null && !childBelongsToExperiment('experiment_samples', sampleId, eid)) {
      throw accessError('ENTITY_ACCESS_DENIED', '测量样品不属于当前实验');
    }
    const sourceTaskId = optionalPositiveId(input.source_task_id, 'source_task_id');
    if (sourceTaskId === 'invalid') return ipcErr('INVALID_PARAM', 'source_task_id 不合法');
    if (sourceTaskId != null) ctx.assertEntityAccess('task', sourceTaskId, 'read');
    const sourceType = input.source_measurement_type == null ? '' : String(input.source_measurement_type).trim();
    const sourceId = optionalPositiveId(input.source_measurement_id, 'source_measurement_id');
    if (sourceId === 'invalid') return ipcErr('INVALID_PARAM', 'source_measurement_id 不合法');
    if ((sourceType === '') !== (sourceId == null)) return ipcErr('INVALID_PARAM', '来源测量类型和来源测量ID必须同时填写');
    if (sourceId != null) {
      if (sourceType === 'experiment_measurement') {
        ctx.assertEntityAccess('measurement', sourceId, 'read');
      } else if (sourceType === 'task_metric') {
        if (sourceTaskId == null) return ipcErr('EVIDENCE_INCOMPLETE', 'task_metric 来源必须同时提供 source_task_id');
        const fieldCode = String(input.field_code || '').trim();
        const row = getDatabase().prepare(`
          SELECT (
            (SELECT COUNT(*) FROM task_process_metric_values WHERE id=? AND task_id=? AND field_code=?) +
            (SELECT COUNT(*) FROM task_raw_material_metric_values WHERE id=? AND task_id=? AND field_code=?) +
            (SELECT COUNT(*) FROM task_product_result_values WHERE id=? AND task_id=? AND field_code=?)
          ) AS n
        `).get(sourceId, sourceTaskId, fieldCode, sourceId, sourceTaskId, fieldCode, sourceId, sourceTaskId, fieldCode) as { n: number };
        if (Number(row.n) !== 1) return ipcErr('EVIDENCE_INCOMPLETE', '无法唯一证明 task_metric 来源记录');
      } else if (sourceType === 'scaleup_actual') {
        ctx.assertEntityAccess('scaleup_run', sourceId, 'read');
        const row = getDatabase().prepare('SELECT actual_json FROM scaleup_runs WHERE id=?').get(sourceId) as { actual_json: string | null } | undefined;
        let actual: Record<string, unknown> = {};
        try { actual = row?.actual_json ? JSON.parse(row.actual_json) as Record<string, unknown> : {}; } catch { actual = {}; }
        if (!Object.prototype.hasOwnProperty.call(actual, String(input.field_code || '').trim())) {
          return ipcErr('EVIDENCE_INCOMPLETE', 'scaleup_actual 来源中不存在目标字段');
        }
      } else {
        return ipcErr('INVALID_PARAM', 'source_measurement_type 不合法');
      }
    }
    const auth = requireToken(token); if (auth) return auth;
    try { return ipcOk(experimentService.addMeasurement(eid, input, actor())); }
    catch (e) { return ipcErr('ADD_MEASUREMENT_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:reviewMeasurement', (_event, experimentId: unknown, measurementId: unknown, note?: unknown, token?: string) => {
    const eid = positiveId(experimentId, 'experimentId');
    const mid = positiveId(measurementId, 'measurementId');
    if (eid == null || mid == null) return ipcErr('INVALID_PARAM', '参数不合法');
    ctx.assertEntityAccess('experiment', eid, 'write');
    ctx.assertEntityAccess('measurement', mid, 'write');
    if (!childBelongsToExperiment('experiment_measurements', mid, eid)) throw accessError('ENTITY_ACCESS_DENIED', '测量记录不属于当前实验');
    const auth = requireToken(token); if (auth) return auth;
    try { return ipcOk(experimentService.reviewMeasurement(eid, mid, actor(), note == null ? null : String(note))); }
    catch (e) { return ipcErr('REVIEW_MEASUREMENT_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:addAttachment', (_event, experimentId: unknown, params: unknown, token?: string) => {
    const input = object(params); if (!input) return ipcErr('INVALID_PARAM', '参数不合法');
    const eid = positiveId(experimentId, 'experimentId'); if (eid == null) return ipcErr('INVALID_PARAM', 'experimentId 不合法');
    ctx.assertEntityAccess('experiment', eid, 'write');
    const sampleId = optionalPositiveId(input.sample_id, 'sample_id');
    if (sampleId === 'invalid') return ipcErr('INVALID_PARAM', 'sample_id 不合法');
    if (sampleId != null && !childBelongsToExperiment('experiment_samples', sampleId, eid)) {
      throw accessError('ENTITY_ACCESS_DENIED', '附件样品不属于当前实验');
    }
    const auth = requireToken(token); if (auth) return auth;
    try {
      ctx.assertSafeFilePath(input.local_path);
      const stat = fs.statSync(input.local_path);
      if (!stat.isFile()) return ipcErr('INVALID_PARAM', '附件路径不是文件');
      const fileSha256 = createHash('sha256').update(fs.readFileSync(input.local_path)).digest('hex');
      return ipcOk(experimentService.addAttachment(eid, {
        ...input, file_name: input.file_name == null ? require('path').basename(input.local_path) : input.file_name,
        file_sha256: fileSha256, file_size: stat.size,
      }, actor()));
    } catch (e) { return ipcErr('ADD_ATTACHMENT_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:transition', (_event, experimentId: unknown, toStatus: unknown, note?: unknown, token?: string) => {
    const eid = positiveId(experimentId, 'experimentId'); if (eid == null) return ipcErr('INVALID_PARAM', 'experimentId 不合法');
    ctx.assertEntityAccess('experiment', eid, 'execute');
    const status = String(toStatus || '');
    if (!['in_progress', 'completed', 'void'].includes(status)) return ipcErr('INVALID_PARAM', '目标状态不合法');
    const auth = requireToken(token); if (auth) return auth;
    try { return ipcOk(experimentService.transition(eid, status as 'in_progress' | 'completed' | 'void', actor(), note == null ? null : String(note))); }
    catch (e) {
      const err = e as Error & { code?: string };
      return ipcErr(err.code || 'TRANSITION_FAILED', err.message);
    }
  });
  ipcMain.handle('experiment:listFeedbackCandidates', (_event, experimentId: unknown) => {
    const eid = positiveId(experimentId, 'experimentId'); if (eid == null) return ipcErr('INVALID_PARAM', 'experimentId 不合法');
    ctx.assertEntityAccess('experiment', eid, 'read');
    try { return ipcOk(experimentService.listCandidates(eid, actor())); }
    catch (e) { return ipcErr('LIST_CANDIDATES_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:createFeedbackCandidate', (_event, experimentId: unknown, candidateType: unknown, reason: unknown, token?: string) => {
    const eid = positiveId(experimentId, 'experimentId'); if (eid == null) return ipcErr('INVALID_PARAM', 'experimentId 不合法');
    ctx.assertEntityAccess('experiment', eid, 'write');
    const auth = requireToken(token); if (auth) return auth;
    try { return ipcOk(experimentService.createFeedbackCandidate(eid, candidateType, reason, actor())); }
    catch (e) { return ipcErr('CREATE_CANDIDATE_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:decideFeedbackCandidate', (_event, candidateId: unknown, decision: unknown, note?: unknown, token?: string) => {
    const cid = positiveId(candidateId, 'candidateId'); if (cid == null) return ipcErr('INVALID_PARAM', 'candidateId 不合法');
    ctx.assertEntityAccess('experiment_candidate', cid, 'write');
    const auth = requireToken(token); if (auth) return auth;
    try {
      ctx.requireAdmin();
      return ipcOk(experimentService.decideFeedbackCandidate(cid, decision, note == null ? null : String(note), actor()));
    } catch (e) {
      const err = e as Error & { code?: string };
      return ipcErr(err.code || 'DECIDE_CANDIDATE_FAILED', err.message);
    }
  });
  ipcMain.handle('experiment:stageTrainingCandidate', (_event, candidateId: unknown, token?: string) => {
    const cid = positiveId(candidateId, 'candidateId'); if (cid == null) return ipcErr('INVALID_PARAM', 'candidateId 不合法');
    ctx.assertEntityAccess('experiment_candidate', cid, 'write');
    const auth = requireToken(token); if (auth) return auth;
    try { return ipcOk(experimentService.stageTrainingCandidate(cid, actor())); }
    catch (e) { return ipcErr('STAGE_TRAINING_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:createTrainingJob', (_event, stagingItemId: unknown, token?: string) => {
    const sid = positiveId(stagingItemId, 'stagingItemId'); if (sid == null) return ipcErr('INVALID_PARAM', 'stagingItemId 不合法');
    ctx.assertEntityAccess('training_staging_item', sid, 'write');
    const auth = requireToken(token); if (auth) return auth;
    try { return ipcOk(experimentService.createTrainingJob(sid, actor())); }
    catch (e) { return ipcErr('CREATE_TRAINING_JOB_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:validateTrainingJob', (_event, jobId: unknown, token?: string) => {
    const jid = positiveId(jobId, 'jobId'); if (jid == null) return ipcErr('INVALID_PARAM', 'jobId 不合法');
    ctx.assertEntityAccess('training_job', jid, 'execute');
    const auth = requireToken(token); if (auth) return auth;
    try { return ipcOk(experimentService.validateTrainingJob(jid, actor())); }
    catch (e) { return ipcErr('VALIDATE_TRAINING_JOB_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:startTrainingJob', async (_event, jobId: unknown, config: unknown, token?: string) => {
    const jid = positiveId(jobId, 'jobId'); if (jid == null) return ipcErr('INVALID_PARAM', 'jobId 不合法');
    ctx.assertEntityAccess('training_job', jid, 'execute');
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    const auth = requireTrainingToken(token); if (auth) return auth;
    try { return ipcOk(await experimentService.startTrainingJob(jid, config, actor())); }
    catch (e) { return ipcErr('START_TRAINING_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:syncTrainingJob', async (_event, jobId: unknown, token?: string) => {
    const jid = positiveId(jobId, 'jobId'); if (jid == null) return ipcErr('INVALID_PARAM', 'jobId 不合法');
    ctx.assertEntityAccess('training_job', jid, 'write');
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    const auth = requireToken(token); if (auth) return auth;
    try { return ipcOk(await experimentService.syncTrainingJob(jid, actor())); }
    catch (e) { return ipcErr('SYNC_TRAINING_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:trainingState', (_event, experimentId: unknown) => {
    const eid = positiveId(experimentId, 'experimentId'); if (eid == null) return ipcErr('INVALID_PARAM', 'experimentId 不合法');
    ctx.assertEntityAccess('experiment', eid, 'read');
    try { return ipcOk(experimentService.trainingState(eid, actor())); }
    catch (e) { return ipcErr('TRAINING_STATE_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:setControlledProtocol', (_event, experimentId: unknown, input: unknown, token?: string) => {
    const params = object(input); if (!params) return ipcErr('INVALID_PARAM', '参数不合法');
    const eid = positiveId(experimentId, 'experimentId'); if (eid == null) return ipcErr('INVALID_PARAM', 'experimentId 不合法');
    ctx.assertEntityAccess('experiment', eid, 'write');
    const auth = requireToken(token); if (auth) return auth;
    try { return ipcOk(experimentService.setControlledProtocol(eid, params, actor())); } catch (e) { return ipcErr('PROTOCOL_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:recordAcceptanceResult', (_event, experimentId: unknown, result: unknown, deviations: unknown, token?: string) => {
    const params = object(result); if (!params) return ipcErr('INVALID_PARAM', 'result 不合法');
    const eid = positiveId(experimentId, 'experimentId'); if (eid == null) return ipcErr('INVALID_PARAM', 'experimentId 不合法');
    ctx.assertEntityAccess('experiment', eid, 'write');
    const auth = requireToken(token); if (auth) return auth;
    try { return ipcOk(experimentService.recordAcceptanceResult(eid, params, deviations, actor())); } catch (e) { return ipcErr('ACCEPTANCE_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:recordSampleEvent', (_event, experimentId: unknown, input: unknown, token?: string) => {
    const params = object(input); if (!params) return ipcErr('INVALID_PARAM', '参数不合法');
    const eid = positiveId(experimentId, 'experimentId'); if (eid == null) return ipcErr('INVALID_PARAM', 'experimentId 不合法');
    ctx.assertEntityAccess('experiment', eid, 'write');
    const sampleId = optionalPositiveId(params.sample_id, 'sample_id');
    if (sampleId === 'invalid') return ipcErr('INVALID_PARAM', 'sample_id 不合法');
    if (sampleId != null && !childBelongsToExperiment('experiment_samples', sampleId, eid)) {
      throw accessError('ENTITY_ACCESS_DENIED', '样品不属于当前实验');
    }
    const relatedRaw = params.related_sample_ids;
    if (relatedRaw !== undefined && !Array.isArray(relatedRaw)) return ipcErr('INVALID_PARAM', 'related_sample_ids 不合法');
    const relatedIds: number[] = [];
    for (const raw of Array.isArray(relatedRaw) ? relatedRaw : []) {
      const relatedId = positiveId(raw, 'related_sample_id');
      if (relatedId == null) return ipcErr('INVALID_PARAM', 'related_sample_id 不合法');
      relatedIds.push(relatedId);
    }
    const uniqueIds = Array.from(new Set(relatedIds));
    if (uniqueIds.length > 0) {
      const placeholders = uniqueIds.map(() => '?').join(',');
      const row = getDatabase().prepare(
        `SELECT COUNT(*) AS n FROM experiment_samples WHERE experiment_id = ? AND id IN (${placeholders})`,
      ).get(eid, ...uniqueIds) as { n: number };
      if (Number(row.n) !== uniqueIds.length) throw accessError('ENTITY_ACCESS_DENIED', '关联样品不全部属于当前实验');
    }
    const auth = requireToken(token); if (auth) return auth;
    try { return ipcOk(experimentService.recordSampleEvent(eid, params, actor())); } catch (e) { return ipcErr('SAMPLE_EVENT_FAILED', (e as Error).message); }
  });
}
