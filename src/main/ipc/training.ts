/**
 * V4.0 D1 training:* 命名空间（操作员虚拟推演培训）
 *
 * 红线：D1 只在 H6 沙箱模式可用。沙箱切换由 sandbox:* 完成并重启，
 * 本命名空间不做热切换，不写生产训练记录。
 */
import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { isSandboxActive } from '../sandbox-mode';
import { ipcOk, ipcErr, IpcResult } from '../ipc-result';
import { trainingService } from '../../services/training-service';
import { getDatabase } from '../database';

export function trainingSandboxGuardForTest(): IpcResult<never> | null {
  if (isSandboxActive()) return null;
  return ipcErr('SANDBOX_ONLY', '沙盘演练仅在训练沙箱模式中可用，请先到系统设置进入训练沙箱并重启。');
}

export function registerTrainingHandlers(ctx: IpcContext): void {
  function guard() {
    return trainingSandboxGuardForTest();
  }

  function resolveCaseTaskId(caseRef: string): number | null {
    const exactId = /^(?:case:)?([1-9]\d*)$/.exec(caseRef);
    const row = exactId
      ? getDatabase().prepare('SELECT linked_task_id FROM case_reviews WHERE id = ?')
        .get(Number(exactId[1])) as { linked_task_id: number | null } | undefined
      : getDatabase().prepare('SELECT linked_task_id FROM case_reviews WHERE case_code = ?')
        .get(caseRef) as { linked_task_id: number | null } | undefined;
    const taskId = row?.linked_task_id == null ? NaN : Number(row.linked_task_id);
    return Number.isInteger(taskId) && taskId > 0 ? taskId : null;
  }

  function parseJson(text: string | null, fallback: unknown): unknown {
    if (!text) return fallback;
    try { return JSON.parse(text); } catch { return fallback; }
  }

  ipcMain.handle('training:start', (_event, params: unknown) => {
    const g = guard();
    if (g) return g;
    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    const input = params as { caseRef?: string; taskId?: unknown; trainee?: string | null };
    const explicitTaskId = input.taskId === undefined || input.taskId === null || input.taskId === ''
      ? null
      : Number(input.taskId);
    if (explicitTaskId !== null) {
      ctx.assertPositiveInt(explicitTaskId, 'taskId');
      ctx.assertEntityAccess('task', explicitTaskId, 'execute');
    }
    const caseRef = typeof input.caseRef === 'string' ? input.caseRef.trim() : '';
    const caseTaskId = caseRef ? resolveCaseTaskId(caseRef) : null;
    if (caseRef && caseTaskId === null) {
      return ipcErr('CASE_TASK_UNRESOLVED', '案例未绑定可验证的训练任务');
    }
    if (caseTaskId !== null) {
      ctx.assertEntityAccess('task', caseTaskId, 'execute');
    }
    if (explicitTaskId !== null && caseTaskId !== null && explicitTaskId !== caseTaskId) {
      return ipcErr('CASE_TASK_MISMATCH', 'caseRef 绑定任务与 taskId 不一致');
    }
    const resolvedTaskId = explicitTaskId ?? caseTaskId;
    if (resolvedTaskId === null) return ipcErr('INVALID_PARAM', 'taskId 或 caseRef 不能为空');
    try {
      return ipcOk(trainingService.startSession({ ...input, caseRef: caseRef || undefined, taskId: resolvedTaskId }));
    } catch (e) {
      return ipcErr('START_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('training:action', async (_event, sessionId: unknown, overrides: unknown, bookId?: unknown) => {
    const g = guard();
    if (g) return g;
    const id = Number(sessionId);
    ctx.assertPositiveInt(id, 'sessionId');
    ctx.assertEntityAccess('training_session', id, 'execute');
    try {
      return ipcOk(await trainingService.applyAction(id, overrides, bookId));
    } catch (e) {
      return ipcErr('ACTION_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('training:finish', (_event, sessionId: unknown) => {
    const g = guard();
    if (g) return g;
    const id = Number(sessionId);
    ctx.assertPositiveInt(id, 'sessionId');
    ctx.assertEntityAccess('training_session', id, 'write');
    try {
      return ipcOk(trainingService.finishSession(id));
    } catch (e) {
      return ipcErr('FINISH_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('training:listSessions', (_event, limit?: unknown) => {
    const g = guard();
    if (g) return g;
    try {
      const actor = ctx.currentUser();
      if (actor.role !== 'admin') {
        const parsedLimit = limit === undefined || limit === null || limit === '' ? 50 : parseInt(String(limit), 10);
        if (!Number.isInteger(parsedLimit) || parsedLimit <= 0) return ipcErr('INVALID_PARAM', 'limit 不合法');
        const rows = getDatabase().prepare(`
          SELECT s.*
            FROM training_sessions s
            JOIN analysis_tasks t
              ON t.id = CASE WHEN json_valid(s.scenario_json) = 1
                             THEN CAST(json_extract(s.scenario_json, '$.task_id') AS INTEGER)
                        END
           WHERE json_valid(s.scenario_json) = 1 AND t.creator_user_id = ?
           ORDER BY s.created_at DESC, s.id DESC
           LIMIT ?
        `).all(actor.id, parsedLimit) as Array<Record<string, unknown>>;
        return ipcOk(rows.map(row => ({
          id: row.id,
          trainee: row.trainee || null,
          case_ref: row.case_ref || null,
          scenario: parseJson(row.scenario_json as string | null, null),
          actions: parseJson(row.actions_json as string | null, []),
          score: parseJson(row.score_json as string | null, null),
          report: parseJson(row.report_json as string | null, null),
          created_at: row.created_at,
        })));
      }
      return ipcOk(trainingService.listSessions(limit));
    } catch (e) {
      return ipcErr('LIST_FAILED', (e as Error).message);
    }
  });
}
