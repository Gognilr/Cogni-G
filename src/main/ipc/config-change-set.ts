/**
 * V6.0 G3c 配置变更集 IPC（configChangeSet:* 命名空间）
 *
 * 读操作 + DRAFT 明细编辑 = 普通登录写（不弹二次验证，连续编辑体验）；
 * submit / approve / reject / apply = 高危写，各消费独立一次性 Capability Token。
 * 双人复核（批准≠发起）硬约束在服务层阻断，IPC 仅做鉴权与入参校验。
 */
import { ipcMain } from 'electron';
import { z } from 'zod';
import { IpcContext } from '../ipc-context';
import { ipcOk, ipcErr } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { capabilityManager } from '../ipc-capabilities';
import { configurationChangeSetService } from '../../services/configuration-change-set-service';
import { boundedJsonRecord } from '../ipc-json-limits';

const Id = z.string().trim().min(1).max(128);
const Domain = z.enum([
  'RULE', 'CONSTRAINT_RULE', 'INDUSTRIAL_LIMIT', 'FIELD_CLASSIFICATION', 'ECONOMIC_PRICE_BOOK',
  'GRAPH_REVISION', 'FIELD_SEMANTIC', 'MECHANISM_ASSERTION', 'CAUSAL_ASSERTION', 'MODEL_QUALIFICATION',
]);
const AddItem = z.object({
  changeSetId: Id,
  configuration_domain: Domain,
  target_key: z.string().trim().min(1).max(128),
  after: boundedJsonRecord({ maxBytes: 32 * 1024, maxDepth: 6, maxKeys: 256, maxArrayItems: 500 }).nullable(),
});
const Token = z.string().trim().min(1);

export function registerConfigChangeSetHandlers(ctx: IpcContext): void {
  const actor = () => ctx.actor();
  const consume = (token: string, op: string): ReturnType<typeof ipcErr> | null => {
    try { capabilityManager.consume(token, op); return null; } catch (e) { return ipcErr('CAPABILITY_REQUIRED', (e as Error).message); }
  };
  const failure = (error: unknown, fallback: string) => {
    const value = error as { errorCode?: unknown; message?: unknown };
    return ipcErr(typeof value?.errorCode === 'string' ? value.errorCode : fallback, String(value?.message || '配置变更操作失败'));
  };

  ipcMain.handle('configChangeSet:list', (_e, raw?: unknown) => {
    const parsed = parseIpcInput(z.object({ status: Id.optional() }).optional(), raw); if (!parsed.ok) return parsed.result;
    try { return ipcOk(configurationChangeSetService.listChangeSets(parsed.data?.status, actor())); } catch (e) { return ipcErr('CONFIG_CHANGESET_LIST_FAILED', (e as Error).message); }
  });
  ipcMain.handle('configChangeSet:get', (_e, raw: unknown) => {
    const parsed = parseIpcInput(z.object({ id: Id }), raw); if (!parsed.ok) return parsed.result;
    try { return ipcOk(configurationChangeSetService.getDetail(parsed.data.id, actor())); } catch (e) { return ipcErr('CONFIG_CHANGESET_READ_FAILED', (e as Error).message); }
  });
  ipcMain.handle('configChangeSet:createDraft', (_e, raw: unknown) => {
    const parsed = parseIpcInput(z.object({ title: z.string().trim().min(1).max(256) }), raw); if (!parsed.ok) return parsed.result;
    try { return ipcOk(configurationChangeSetService.createDraft(parsed.data.title, actor())); } catch (e) { return ipcErr('CONFIG_CHANGESET_CREATE_FAILED', (e as Error).message); }
  });
  ipcMain.handle('configChangeSet:addItem', (_e, raw: unknown) => {
    const parsed = parseIpcInput(AddItem, raw); if (!parsed.ok) return parsed.result;
    try {
      const { changeSetId, ...item } = parsed.data;
      return ipcOk(configurationChangeSetService.addItem(changeSetId, { configuration_domain: item.configuration_domain, target_key: item.target_key, after: item.after as Record<string, unknown> | null }, actor()));
    } catch (e) { return ipcErr('CONFIG_CHANGESET_ADD_FAILED', (e as Error).message); }
  });
  ipcMain.handle('configChangeSet:removeItem', (_e, raw: unknown) => {
    const parsed = parseIpcInput(z.object({ changeSetId: Id, itemId: Id }), raw); if (!parsed.ok) return parsed.result;
    try { return ipcOk(configurationChangeSetService.removeItem(parsed.data.changeSetId, parsed.data.itemId, actor())); } catch (e) { return ipcErr('CONFIG_CHANGESET_REMOVE_FAILED', (e as Error).message); }
  });
  ipcMain.handle('configChangeSet:previewImpact', (_e, raw: unknown) => {
    const parsed = parseIpcInput(z.object({ id: Id }), raw); if (!parsed.ok) return parsed.result;
    try { return ipcOk(configurationChangeSetService.previewImpact(parsed.data.id, actor())); } catch (e) { return ipcErr('CONFIG_CHANGESET_IMPACT_FAILED', (e as Error).message); }
  });

  ipcMain.handle('configChangeSet:submit', (_e, raw: unknown) => {
    const parsed = parseIpcInput(z.object({ id: Id, capabilityToken: Token }), raw); if (!parsed.ok) return parsed.result;
    const capErr = consume(parsed.data.capabilityToken, 'config.changeset.submit'); if (capErr) return capErr;
    try { return ipcOk(configurationChangeSetService.submitForReview(parsed.data.id, actor())); } catch (e) { return ipcErr('CONFIG_CHANGESET_SUBMIT_FAILED', (e as Error).message); }
  });
  ipcMain.handle('configChangeSet:approve', (_e, raw: unknown) => {
    const parsed = parseIpcInput(z.object({ id: Id, note: z.string().max(512).optional(), capabilityToken: Token }), raw); if (!parsed.ok) return parsed.result;
    const capErr = consume(parsed.data.capabilityToken, 'config.changeset.approve'); if (capErr) return capErr;
    try { return ipcOk(configurationChangeSetService.approve(parsed.data.id, actor(), parsed.data.note)); } catch (e) { return failure(e, 'CONFIG_CHANGESET_APPROVE_FAILED'); }
  });
  ipcMain.handle('configChangeSet:reject', (_e, raw: unknown) => {
    const parsed = parseIpcInput(z.object({ id: Id, note: z.string().max(512).optional(), capabilityToken: Token }), raw); if (!parsed.ok) return parsed.result;
    const capErr = consume(parsed.data.capabilityToken, 'config.changeset.reject'); if (capErr) return capErr;
    try { return ipcOk(configurationChangeSetService.reject(parsed.data.id, actor(), parsed.data.note)); } catch (e) { return failure(e, 'CONFIG_CHANGESET_REJECT_FAILED'); }
  });
  ipcMain.handle('configChangeSet:apply', (_e, raw: unknown) => {
    const parsed = parseIpcInput(z.object({ id: Id, capabilityToken: Token }), raw); if (!parsed.ok) return parsed.result;
    const capErr = consume(parsed.data.capabilityToken, 'config.changeset.apply'); if (capErr) return capErr;
    try { return ipcOk(configurationChangeSetService.apply(parsed.data.id, actor())); } catch (e) { return failure(e, 'CONFIG_CHANGESET_APPLY_FAILED'); }
  });
  ipcMain.handle('configChangeSet:cancel', (_e, raw: unknown) => {
    const parsed = parseIpcInput(z.object({ id: Id }), raw); if (!parsed.ok) return parsed.result;
    try { return ipcOk(configurationChangeSetService.cancel(parsed.data.id, actor())); } catch (e) { return ipcErr('CONFIG_CHANGESET_CANCEL_FAILED', (e as Error).message); }
  });
  ipcMain.handle('configChangeSet:cloneAsDraft', (_e, raw: unknown) => {
    const parsed = parseIpcInput(z.object({ id: Id }), raw); if (!parsed.ok) return parsed.result;
    try { return ipcOk(configurationChangeSetService.cloneAsDraft(parsed.data.id, actor())); } catch (e) { return ipcErr('CONFIG_CHANGESET_CLONE_FAILED', (e as Error).message); }
  });
}
