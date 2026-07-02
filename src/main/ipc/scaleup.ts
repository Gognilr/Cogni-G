/**
 * V4.0 scaleup:* 命名空间（研发放大推演中心，B1–B5 承载）
 *
 * 本文件当前承载 B2：scaleup:run（写 scaleup_runs，需 scaleup.edit token）/ scaleup:listRuns（免）。
 * B1 项目/三级档案 CRUD、B3 风险、B4 经济、B5 拓扑差异由后续卡片在此续写。
 *
 * 鉴权：写操作走独立会话级 op `scaleup.edit`（仿 event.edit，8h reusable），
 *   不复用离页即失效的 graph.edit（复核方案 §5.0.2）。
 */
import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { capabilityManager } from '../ipc-capabilities';
import { scaleupService } from '../../services/scaleup-service';
import { ipcOk, ipcErr } from '../ipc-result';

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function registerScaleupHandlers(_ctx: IpcContext): void {

  function requireScaleupToken(token?: string) {
    try {
      capabilityManager.verify(token || '', 'scaleup.edit', { reusable: true });
      return null;
    } catch (e) {
      return ipcErr('CAPABILITY_REQUIRED', (e as Error).message);
    }
  }

  /** B2：执行放大推演（写 scaleup_runs，✔ scaleup.edit） */
  ipcMain.handle('scaleup:run', async (_event, params: unknown, token?: string) => {
    const authErr = requireScaleupToken(token);
    if (authErr) return authErr;

    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    const p = params as { project_id?: unknown; from_level?: string; to_level?: string; operating_point?: Record<string, unknown> };
    const projectId = parseInt(String(p.project_id), 10);
    if (!isFinite(projectId)) return ipcErr('INVALID_PARAM', 'project_id 不合法');
    const fromLevel = typeof p.from_level === 'string' ? p.from_level.trim() : '';
    const toLevel = typeof p.to_level === 'string' ? p.to_level.trim() : '';
    if (!fromLevel || !toLevel || fromLevel === toLevel) return ipcErr('INVALID_PARAM', 'from_level/to_level 不合法');

    const operatingPoint: Record<string, number> = {};
    if (p.operating_point && typeof p.operating_point === 'object') {
      for (const [fc, v] of Object.entries(p.operating_point)) {
        const num = parseFloat(String(v));
        if (fc && isFinite(num)) operatingPoint[fc] = num;
      }
    }

    try {
      const res = await scaleupService.runScaleup(projectId, fromLevel, toLevel, operatingPoint);
      if (!res.ok) return ipcErr('SCALEUP_FAILED', res.error || '放大推演失败');
      return ipcOk(res);
    } catch (e) {
      return ipcErr('SCALEUP_FAILED', (e as Error).message);
    }
  });

  /** B2：推演记录回看（只读，免 token） */
  ipcMain.handle('scaleup:listRuns', (_event, projectId: unknown) => {
    const pid = parseInt(String(projectId), 10);
    if (!isFinite(pid)) return ipcErr('INVALID_PARAM', 'projectId 不合法');
    try {
      return ipcOk(scaleupService.listRuns(pid));
    } catch (e) {
      return ipcErr('LIST_FAILED', (e as Error).message);
    }
  });
}
