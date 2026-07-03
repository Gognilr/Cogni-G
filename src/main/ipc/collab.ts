/**
 * V5.0 V5-9：离线协作包（collab:* 命名空间）
 *
 * 鉴权：
 *  - collab:export / collab:commitImport：管理员 + Capability Token（op='collab.import'，
 *    10 分钟一次性消费）——导出=知识资产出机、导入=外来文件写库，均属高危。
 *  - collab:parse / collab:preview / collab:log：只读免 token（认证网关内）。
 * 审计：导出/导入写 audit_logs + collab_exchange_log 台账（后者由服务在事务内写）。
 */
import { ipcMain, dialog } from 'electron';
import path from 'path';
import os from 'os';
import { IpcContext } from '../ipc-context';
import { ipcOk, ipcErr } from '../ipc-result';
import { capabilityManager } from '../ipc-capabilities';
import { auditRepository } from '../../repositories/audit-repository';
import {
  collabPackService, CollabError,
  type CgxKind, type ImportResolutions,
} from '../../services/collab-pack-service';

function errOf(e: unknown, fallback: string) {
  const err = e as CollabError;
  return ipcErr(err instanceof CollabError ? err.code : fallback, (e as Error).message);
}

export function registerCollabHandlers(ctx: IpcContext): void {

  function operator(): string {
    try { return ctx.currentUser().username; } catch { return '系统'; }
  }

  // ── 导出协作包（管理员 + token 一次性消费；主进程弹保存对话框）────────────────
  ipcMain.handle('collab:export', async (_e, opts: unknown, capabilityToken?: string) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    if (!opts || typeof opts !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    const o = opts as { kinds?: unknown; processCode?: unknown; machineLabel?: unknown; passphrase?: unknown };
    const kinds = Array.isArray(o.kinds) ? o.kinds.map(String) as CgxKind[] : [];
    if (kinds.length === 0) return ipcErr('INVALID_PARAM', '请至少选择一个导出段');
    const { canceled, filePath } = await dialog.showSaveDialog({
      title: '导出协作包（知识资产出机，请按保密规定流转）',
      defaultPath: path.join(os.homedir(), 'Desktop', `collab_${new Date().toISOString().slice(0, 10)}.cgxpack`),
      filters: [{ name: 'CogniG 协作包', extensions: ['cgxpack'] }],
    });
    if (canceled || !filePath) return ipcOk({ canceled: true });
    // token 在对话框确认后、真正写盘前消费（取消不消费，可重试免重复输密）
    try { capabilityManager.consume(capabilityToken || '', 'collab.import'); }
    catch (e) { return ipcErr('CAPABILITY_REQUIRED', (e as Error).message); }
    try {
      const result = collabPackService.exportPack({
        kinds,
        processCode: o.processCode == null ? null : String(o.processCode),
        machineLabel: o.machineLabel == null ? '' : String(o.machineLabel),
        passphrase: typeof o.passphrase === 'string' && o.passphrase.length > 0 ? o.passphrase : undefined,
        outPath: filePath,
      });
      auditRepository.writeAuditLog({
        action_code: 'COLLAB_PACK_EXPORTED',
        action_target_type: 'collab_pack',
        action_target_id: 0,
        operator_name: operator(),
        detail_json: JSON.stringify({ pack_uuid: result.packUuid, sha256: result.sha256, kinds, summary: result.summary }),
      });
      return ipcOk(result);
    } catch (e) {
      return errOf(e, 'EXPORT_FAILED');
    }
  });

  // ── 选择并解析协作包（只读；path 为空时弹打开对话框）─────────────────────────
  ipcMain.handle('collab:parse', async (_e, filePath?: unknown, passphrase?: unknown) => {
    try {
      let fp = typeof filePath === 'string' && filePath.trim() ? filePath : '';
      if (!fp) {
        const { canceled, filePaths } = await dialog.showOpenDialog({
          title: '选择协作包文件',
          filters: [{ name: 'CogniG 协作包', extensions: ['cgxpack'] }],
          properties: ['openFile'],
        });
        if (canceled || !filePaths.length) return ipcOk({ canceled: true });
        fp = filePaths[0];
      }
      ctx.assertSafeFilePath(fp);
      const result = collabPackService.parsePack(
        fp,
        typeof passphrase === 'string' && passphrase.length > 0 ? passphrase : undefined,
      );
      return ipcOk({ filePath: fp, ...result });
    } catch (e) {
      return errOf(e, 'PARSE_FAILED');
    }
  });

  // ── 导入预览（只读，不写库）─────────────────────────────────────────────────
  ipcMain.handle('collab:preview', (_e, filePath: unknown) => {
    try {
      ctx.assertSafeFilePath(filePath);
      return ipcOk(collabPackService.previewImport(filePath));
    } catch (e) {
      return errOf(e, 'PREVIEW_FAILED');
    }
  });

  // ── 提交导入（管理员 + token 一次性消费；服务层单事务，中途抛错零残留）─────────
  ipcMain.handle('collab:commitImport', (_e, filePath: unknown, resolutions?: unknown, capabilityToken?: string) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    try { ctx.assertSafeFilePath(filePath); } catch (e) { return ipcErr('INVALID_PARAM', (e as Error).message); }
    try { capabilityManager.consume(capabilityToken || '', 'collab.import'); }
    catch (e) { return ipcErr('CAPABILITY_REQUIRED', (e as Error).message); }
    try {
      const res = (resolutions && typeof resolutions === 'object' ? resolutions : {}) as ImportResolutions;
      const result = collabPackService.commitImport(filePath as string, res);
      auditRepository.writeAuditLog({
        action_code: 'COLLAB_PACK_IMPORTED',
        action_target_type: 'collab_pack',
        action_target_id: result.logId || 0,
        operator_name: operator(),
        detail_json: JSON.stringify({ sections: result.sections, graphProcessCode: result.graphProcessCode }),
      });
      return ipcOk(result);
    } catch (e) {
      return errOf(e, 'IMPORT_FAILED');
    }
  });

  // ── 交换台账（只读免 token）─────────────────────────────────────────────────
  ipcMain.handle('collab:log', () => {
    try { return ipcOk(collabPackService.listExchangeLog()); }
    catch (e) { return ipcErr('LOG_FAILED', (e as Error).message); }
  });
}
