import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { ipcOk, ipcErr } from '../ipc-result';
import { capabilityManager } from '../ipc-capabilities';
import { licenseService } from '../../services/license-service';
import { doeService } from '../../services/doe-service';

export function registerDoeHandlers(ctx: IpcContext): void {
  // V5.2 C2：DOE 整页是版本档位卖点（旗舰）。服务层硬阻断——演示态（无证）放行以保持 V5.1「全显可用」，
  // 持有效/宽限期许可证但未含 'doe' 键则挡下（堵"破解 UI/直调 IPC 白嫖旗舰功能"，审计风险 #2）。
  // 读写全部 handler 一律先过此门（整页级授权），再走 doe.edit 密码令牌（写）与参数校验。
  function requireDoeLicense() {
    try {
      licenseService.requireFeatureIfLicensed('doe');
      return null;
    } catch (e) {
      return ipcErr('LICENSE_REQUIRED', (e as Error).message);
    }
  }

  function requireDoeToken(token?: string) {
    try {
      capabilityManager.verify(token || '', 'doe.edit', { reusable: true });
      return null;
    } catch (e) {
      return ipcErr('CAPABILITY_REQUIRED', (e as Error).message);
    }
  }

  ipcMain.handle('doe:listCampaigns', () => {
    const licErr = requireDoeLicense();
    if (licErr) return licErr;
    try { return ipcOk(doeService.listCampaigns()); }
    catch (e) { return ipcErr('LIST_FAILED', (e as Error).message); }
  });

  ipcMain.handle('doe:createCampaign', (_event, params: unknown, token?: string) => {
    const licErr = requireDoeLicense();
    if (licErr) return licErr;
    const authErr = requireDoeToken(token);
    if (authErr) return authErr;
    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    try { return ipcOk(doeService.createCampaign(params as Parameters<typeof doeService.createCampaign>[0])); }
    catch (e) { return ipcErr('CREATE_FAILED', (e as Error).message); }
  });

  ipcMain.handle('doe:getCampaign', (_event, id: unknown) => {
    const licErr = requireDoeLicense();
    if (licErr) return licErr;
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

  ipcMain.handle('doe:configureFactors', (_event, campaignId: unknown, factors: unknown, token?: string) => {
    const licErr = requireDoeLicense(); if (licErr) return licErr;
    const authErr = requireDoeToken(token); if (authErr) return authErr;
    const cid = parseInt(String(campaignId), 10);
    if (!Number.isFinite(cid) || !Array.isArray(factors)) return ipcErr('INVALID_PARAM', '战役或因子参数不合法');
    try { doeService.configureFactors(cid, factors as Parameters<typeof doeService.configureFactors>[1]); return ipcOk({ campaign_id: cid }); }
    catch (e) { return ipcErr('CONFIGURE_FACTORS_FAILED', (e as Error).message); }
  });

  ipcMain.handle('doe:suggestNext', async (_event, campaignId: unknown, acq?: unknown, topK?: unknown, token?: string) => {
    const licErr = requireDoeLicense();
    if (licErr) return licErr;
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
    const licErr = requireDoeLicense();
    if (licErr) return licErr;
    const authErr = requireDoeToken(token);
    if (authErr) return authErr;
    const rid = parseInt(String(runId), 10);
    if (!Number.isFinite(rid)) return ipcErr('INVALID_PARAM', 'runId 不合法');
    if (!result || typeof result !== 'object' || Array.isArray(result)) return ipcErr('INVALID_PARAM', 'result 不合法');
    try { return ipcOk(doeService.recordResult(rid, result as Record<string, unknown>, note == null ? undefined : String(note))); }
    catch (e) { return ipcErr('RECORD_FAILED', (e as Error).message); }
  });

  ipcMain.handle('doe:cancelRun', (_event, runId: unknown, note?: unknown, token?: string) => {
    const licErr = requireDoeLicense();
    if (licErr) return licErr;
    const authErr = requireDoeToken(token);
    if (authErr) return authErr;
    const rid = parseInt(String(runId), 10);
    if (!Number.isFinite(rid)) return ipcErr('INVALID_PARAM', 'runId 不合法');
    const reason = String(note || '').trim();
    if (!reason) return ipcErr('INVALID_PARAM', '取消 DOE 轮次必须填写原因');
    try {
      const user = ctx.currentUser();
      return ipcOk(doeService.cancelRun(rid, { userId: user.id, name: user.display_name || user.username, role: user.role }, reason));
    } catch (e) {
      return ipcErr('CANCEL_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('doe:convergence', (_event, campaignId: unknown) => {
    const licErr = requireDoeLicense();
    if (licErr) return licErr;
    const cid = parseInt(String(campaignId), 10);
    if (!Number.isFinite(cid)) return ipcErr('INVALID_PARAM', 'campaignId 不合法');
    try { return ipcOk(doeService.convergence(cid)); }
    catch (e) { return ipcErr('CONVERGENCE_FAILED', (e as Error).message); }
  });

  ipcMain.handle('doe:completeCampaign', (_event, campaignId: unknown, note?: unknown, token?: string) => {
    const licErr = requireDoeLicense();
    if (licErr) return licErr;
    const authErr = requireDoeToken(token);
    if (authErr) return authErr;
    const cid = parseInt(String(campaignId), 10);
    if (!Number.isFinite(cid)) return ipcErr('INVALID_PARAM', 'campaignId 不合法');
    try {
      const user = ctx.currentUser();
      return ipcOk(doeService.completeCampaign(cid, { userId: user.id, name: user.display_name || user.username, role: user.role }, note == null ? null : String(note)));
    } catch (e) {
      const err = e as Error & { code?: string };
      return ipcErr(err.code || 'COMPLETE_FAILED', err.message);
    }
  });

  ipcMain.handle('doe:reopenCampaign', (_event, campaignId: unknown, note?: unknown, token?: string) => {
    const licErr = requireDoeLicense();
    if (licErr) return licErr;
    const authErr = requireDoeToken(token);
    if (authErr) return authErr;
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    const cid = parseInt(String(campaignId), 10);
    if (!Number.isFinite(cid)) return ipcErr('INVALID_PARAM', 'campaignId 不合法');
    try {
      const user = ctx.currentUser();
      return ipcOk(doeService.reopenCampaign(cid, { userId: user.id, name: user.display_name || user.username, role: user.role }, note == null ? null : String(note)));
    } catch (e) {
      const err = e as Error & { code?: string };
      return ipcErr(err.code || 'REOPEN_FAILED', err.message);
    }
  });
}
