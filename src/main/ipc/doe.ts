import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { ipcOk, ipcErr } from '../ipc-result';
import { capabilityManager } from '../ipc-capabilities';
import { doeService } from '../../services/doe-service';

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function registerDoeHandlers(_ctx: IpcContext): void {
  function requireDoeToken(token?: string) {
    try {
      capabilityManager.verify(token || '', 'doe.edit', { reusable: true });
      return null;
    } catch (e) {
      return ipcErr('CAPABILITY_REQUIRED', (e as Error).message);
    }
  }

  ipcMain.handle('doe:listCampaigns', () => {
    try { return ipcOk(doeService.listCampaigns()); }
    catch (e) { return ipcErr('LIST_FAILED', (e as Error).message); }
  });

  ipcMain.handle('doe:createCampaign', (_event, params: unknown, token?: string) => {
    const authErr = requireDoeToken(token);
    if (authErr) return authErr;
    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    try { return ipcOk(doeService.createCampaign(params as Parameters<typeof doeService.createCampaign>[0])); }
    catch (e) { return ipcErr('CREATE_FAILED', (e as Error).message); }
  });

  ipcMain.handle('doe:getCampaign', (_event, id: unknown) => {
    const cid = parseInt(String(id), 10);
    if (!Number.isFinite(cid)) return ipcErr('INVALID_PARAM', 'campaignId 不合法');
    try {
      const row = doeService.getCampaign(cid);
      if (!row) return ipcErr('NOT_FOUND', 'DOE 战役不存在');
      return ipcOk(row);
    } catch (e) {
      return ipcErr('GET_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('doe:suggestNext', async (_event, campaignId: unknown, acq?: unknown, topK?: unknown, token?: string) => {
    const authErr = requireDoeToken(token);
    if (authErr) return authErr;
    const cid = parseInt(String(campaignId), 10);
    if (!Number.isFinite(cid)) return ipcErr('INVALID_PARAM', 'campaignId 不合法');
    const acquisition = acq === 'ei' || acq === 'explore' ? acq : 'auto';
    const k = parseInt(String(topK ?? 5), 10) || 5;
    try {
      return ipcOk(await doeService.suggestNextRound(cid, acquisition, k));
    } catch (e) {
      const err = e as Error & { code?: string };
      return ipcErr(err.code || 'SUGGEST_FAILED', err.message);
    }
  });

  ipcMain.handle('doe:recordResult', (_event, runId: unknown, result: unknown, note?: unknown, token?: string) => {
    const authErr = requireDoeToken(token);
    if (authErr) return authErr;
    const rid = parseInt(String(runId), 10);
    if (!Number.isFinite(rid)) return ipcErr('INVALID_PARAM', 'runId 不合法');
    if (!result || typeof result !== 'object' || Array.isArray(result)) return ipcErr('INVALID_PARAM', 'result 不合法');
    try { return ipcOk(doeService.recordResult(rid, result as Record<string, unknown>, note == null ? undefined : String(note))); }
    catch (e) { return ipcErr('RECORD_FAILED', (e as Error).message); }
  });

  ipcMain.handle('doe:convergence', (_event, campaignId: unknown) => {
    const cid = parseInt(String(campaignId), 10);
    if (!Number.isFinite(cid)) return ipcErr('INVALID_PARAM', 'campaignId 不合法');
    try { return ipcOk(doeService.convergence(cid)); }
    catch (e) { return ipcErr('CONVERGENCE_FAILED', (e as Error).message); }
  });
}
