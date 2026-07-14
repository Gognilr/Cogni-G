import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { ipcOk, ipcErr } from '../ipc-result';
import { capabilityManager } from '../ipc-capabilities';
import { licenseService } from '../../services/license-service';
import { doeService } from '../../services/doe-service';
import { executePolicy } from '../ipc-policy';
import { z } from 'zod';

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
    // 显式顺序同时是策略层接管前的兼容安全边界（license → capability）。
    const licErr = requireDoeLicense(); if (licErr) return licErr;
    const authErr = requireDoeToken(token); if (authErr) return authErr;
    return executePolicy(ctx, 'doe:createCampaign', token, params, z.object({ name: z.string().trim().min(1).optional() }).passthrough(),
      data => doeService.createCampaign(data), { licenseGuard: () => { const err = requireDoeLicense(); if (err) throw Object.assign(new Error(err.errorMsg), { errorCode: err.errorCode }); } });
  });

  ipcMain.handle('doe:getCampaign', (_event, id: unknown) => {
    const cid = parseInt(String(id), 10);
    if (!Number.isFinite(cid)) return ipcErr('INVALID_PARAM', 'campaignId 不合法');
    ctx.assertEntityAccess('doe_campaign', cid, 'read');
    const licErr = requireDoeLicense();
    if (licErr) return licErr;
    try {
      const row = doeService.getCampaign(cid);
      if (!row) return ipcErr('NOT_FOUND', 'DOE 战役不存在');
      return ipcOk(row);
    } catch (e) {
      return ipcErr('GET_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('doe:configureFactors', (_event, campaignId: unknown, factors: unknown, token?: string) => {
    const cid = parseInt(String(campaignId), 10);
    if (!Number.isFinite(cid)) return ipcErr('INVALID_PARAM', 'campaignId 不合法');
    ctx.assertEntityAccess('doe_campaign', cid, 'write');
    const licErr = requireDoeLicense(); if (licErr) return licErr;
    const authErr = requireDoeToken(token); if (authErr) return authErr;
    return executePolicy(ctx, 'doe:configureFactors', token, { campaignId, factors }, z.object({ campaignId: z.union([z.number().int().positive(), z.string().regex(/^\d+$/)]), factors: z.array(z.unknown()) }),
      data => { const cid = parseInt(String(data.campaignId), 10); doeService.configureFactors(cid, data.factors as Parameters<typeof doeService.configureFactors>[1]); return { campaign_id: cid }; },
      { licenseGuard: () => { const err = requireDoeLicense(); if (err) throw Object.assign(new Error(err.errorMsg), { errorCode: err.errorCode }); } });
  });

  ipcMain.handle('doe:suggestNext', async (_event, campaignId: unknown, acq?: unknown, topK?: unknown, token?: string) => {
    const cid = parseInt(String(campaignId), 10);
    if (!Number.isFinite(cid)) return ipcErr('INVALID_PARAM', 'campaignId 不合法');
    ctx.assertEntityAccess('doe_campaign', cid, 'execute');
    const licErr = requireDoeLicense();
    if (licErr) return licErr;
    const authErr = requireDoeToken(token);
    if (authErr) return authErr;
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
    const rid = parseInt(String(runId), 10);
    if (!Number.isFinite(rid)) return ipcErr('INVALID_PARAM', 'runId 不合法');
    ctx.assertEntityAccess('doe_run', rid, 'write');
    const licErr = requireDoeLicense();
    if (licErr) return licErr;
    const authErr = requireDoeToken(token);
    if (authErr) return authErr;
    if (!result || typeof result !== 'object' || Array.isArray(result)) return ipcErr('INVALID_PARAM', 'result 不合法');
    try { return ipcOk(doeService.recordResult(rid, result as Record<string, unknown>, note == null ? undefined : String(note))); }
    catch (e) { return ipcErr('RECORD_FAILED', (e as Error).message); }
  });

  ipcMain.handle('doe:cancelRun', (_event, runId: unknown, note?: unknown, token?: string) => {
    const rid = parseInt(String(runId), 10);
    if (!Number.isFinite(rid)) return ipcErr('INVALID_PARAM', 'runId 不合法');
    ctx.assertEntityAccess('doe_run', rid, 'write');
    const licErr = requireDoeLicense();
    if (licErr) return licErr;
    const authErr = requireDoeToken(token);
    if (authErr) return authErr;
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
    const cid = parseInt(String(campaignId), 10);
    if (!Number.isFinite(cid)) return ipcErr('INVALID_PARAM', 'campaignId 不合法');
    ctx.assertEntityAccess('doe_campaign', cid, 'read');
    const licErr = requireDoeLicense();
    if (licErr) return licErr;
    try { return ipcOk(doeService.convergence(cid)); }
    catch (e) { return ipcErr('CONVERGENCE_FAILED', (e as Error).message); }
  });

  ipcMain.handle('doe:completeCampaign', (_event, campaignId: unknown, note?: unknown, token?: string) => {
    const cid = parseInt(String(campaignId), 10);
    if (!Number.isFinite(cid)) return ipcErr('INVALID_PARAM', 'campaignId 不合法');
    ctx.assertEntityAccess('doe_campaign', cid, 'execute');
    const licErr = requireDoeLicense();
    if (licErr) return licErr;
    const authErr = requireDoeToken(token);
    if (authErr) return authErr;
    try {
      const user = ctx.currentUser();
      return ipcOk(doeService.completeCampaign(cid, { userId: user.id, name: user.display_name || user.username, role: user.role }, note == null ? null : String(note)));
    } catch (e) {
      const err = e as Error & { code?: string };
      return ipcErr(err.code || 'COMPLETE_FAILED', err.message);
    }
  });

  ipcMain.handle('doe:reopenCampaign', (_event, campaignId: unknown, note?: unknown, token?: string) => {
    const cid = parseInt(String(campaignId), 10);
    if (!Number.isFinite(cid)) return ipcErr('INVALID_PARAM', 'campaignId 不合法');
    // 即使后续要求 admin，也先稳定区分实体不存在。
    ctx.assertEntityAccess('doe_campaign', cid, 'execute');
    const licErr = requireDoeLicense();
    if (licErr) return licErr;
    const authErr = requireDoeToken(token);
    if (authErr) return authErr;
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    try {
      const user = ctx.currentUser();
      return ipcOk(doeService.reopenCampaign(cid, { userId: user.id, name: user.display_name || user.username, role: user.role }, note == null ? null : String(note)));
    } catch (e) {
      const err = e as Error & { code?: string };
      return ipcErr(err.code || 'REOPEN_FAILED', err.message);
    }
  });
}
