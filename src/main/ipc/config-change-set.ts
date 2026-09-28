/**
 * 配置修改记录 IPC（沿用 configChangeSet:* 命名空间，只读）
 *
 * R14（负责人 2026-09-29 裁定）：配置变更集的审核流程下线——createDraft / addItem / removeItem /
 * previewImpact / submit / approve / reject / apply / cancel / cloneAsDraft 通道一并撤除。
 * 修改记录由受管域的直接编辑在同事务内补记（见 configuration-change-set-service.registerAutoApplied），
 * 这里只提供两个只读通道给「配置修改记录」页。
 */
import { ipcMain } from 'electron';
import { z } from 'zod';
import { IpcContext } from '../ipc-context';
import { ipcOk, ipcErr } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { configurationChangeSetService } from '../../services/configuration-change-set-service';

const Id = z.string().trim().min(1).max(128);

export function registerConfigChangeSetHandlers(_ctx: IpcContext): void {
  ipcMain.handle('configChangeSet:list', (_e, raw?: unknown) => {
    const parsed = parseIpcInput(z.object({ limit: z.number().int().min(1).max(1000).optional() }).optional(), raw); if (!parsed.ok) return parsed.result;
    try { return ipcOk(configurationChangeSetService.listRecords(parsed.data?.limit)); } catch (e) { return ipcErr('CONFIG_CHANGESET_LIST_FAILED', (e as Error).message); }
  });
  ipcMain.handle('configChangeSet:get', (_e, raw: unknown) => {
    const parsed = parseIpcInput(z.object({ id: Id }), raw); if (!parsed.ok) return parsed.result;
    try {
      const detail = configurationChangeSetService.getRecord(parsed.data.id);
      return detail ? ipcOk(detail) : ipcErr('CONFIG_CHANGESET_NOT_FOUND', '该修改记录不存在');
    } catch (e) { return ipcErr('CONFIG_CHANGESET_READ_FAILED', (e as Error).message); }
  });
}
