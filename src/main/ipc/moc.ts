import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { ipcOk, ipcErr } from '../ipc-result';
import { capabilityManager } from '../ipc-capabilities';
import { mocService } from '../../services/moc-service';

// V5.0 V5-2：MOC 变更管理（moc:* 命名空间）。
// 写操作走 moc.edit token；approve 额外校验 admin 角色。只读通道免 token。
export function registerMocHandlers(ctx: IpcContext): void {
  function requireMocToken(token?: string) {
    try {
      capabilityManager.verify(token || '', 'moc.edit', { reusable: true });
      return null;
    } catch (e) {
      return ipcErr('CAPABILITY_REQUIRED', (e as Error).message);
    }
  }

  ipcMain.handle('moc:list', () => {
    try { return ipcOk(mocService.listAll()); }
    catch (e) { return ipcErr('LIST_FAILED', (e as Error).message); }
  });

  ipcMain.handle('moc:get', (_event, id: unknown) => {
    const mid = parseInt(String(id), 10);
    if (!Number.isFinite(mid)) return ipcErr('INVALID_PARAM', 'id 不合法');
    try {
      const row = mocService.get(mid);
      if (!row) return ipcErr('NOT_FOUND', '变更单不存在');
      return ipcOk(row);
    } catch (e) {
      return ipcErr('GET_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('moc:create', (_event, params: unknown, token?: string) => {
    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    const p = params as Record<string, unknown>;
    const economicBasis = p.economic_basis && typeof p.economic_basis === 'object'
      ? p.economic_basis as { task_id?: number; after_overrides: Record<string, number>; book_id?: number | null }
      : null;
    if (economicBasis?.task_id != null) {
      ctx.assertEntityAccess('task', economicBasis.task_id, 'read');
    }
    const authErr = requireMocToken(token);
    if (authErr) return authErr;
    try {
      // 职责分离必须依赖稳定用户主键，MOC 发起禁止由前端伪造姓名或匿名降级。
      const user = ctx.currentUser();
      return ipcOk(mocService.createRequest({
        title: String(p.title || ''),
        process_code: String(p.process_code || ''),
        requester: user.display_name || user.username,
        requesterUserId: user.id,
        reason: p.reason == null ? null : String(p.reason),
        economicBasis: economicBasis as { task_id: number; after_overrides: Record<string, number>; book_id?: number | null } | null,
      }));
    } catch (e) {
      return ipcErr('CREATE_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('moc:assess', (_event, id: unknown, token?: string) => {
    const authErr = requireMocToken(token);
    if (authErr) return authErr;
    const mid = parseInt(String(id), 10);
    if (!Number.isFinite(mid)) return ipcErr('INVALID_PARAM', 'id 不合法');
    try { return ipcOk(mocService.assess(mid)); }
    catch (e) {
      const err = e as Error & { code?: string };
      return ipcErr(err.code || 'ASSESS_FAILED', err.message);
    }
  });

  ipcMain.handle('moc:approve', (_event, id: unknown, verdict: unknown, note?: unknown, token?: string) => {
    const authErr = requireMocToken(token);
    if (authErr) return authErr;
    // admin-only：审批变更单是管理动作，operator 一律拒绝
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    const mid = parseInt(String(id), 10);
    if (!Number.isFinite(mid)) return ipcErr('INVALID_PARAM', 'id 不合法');
    try {
      const user = ctx.currentUser();
      return ipcOk(mocService.approve(
        mid,
        String(verdict || ''),
        note == null ? null : String(note),
        user.display_name || user.username,
        user.id,
      ));
    } catch (e) {
      const err = e as Error & { code?: string };
      return ipcErr(err.code || 'APPROVE_FAILED', err.message);
    }
  });

  ipcMain.handle('moc:reportHtml', (_event, id: unknown, lang?: unknown) => {
    const mid = parseInt(String(id), 10);
    if (!Number.isFinite(mid)) return ipcErr('INVALID_PARAM', 'id 不合法');
    try { return ipcOk(mocService.buildReportHtml(mid, String(lang || 'zh'))); }
    catch (e) { return ipcErr('REPORT_FAILED', (e as Error).message); }
  });
}
