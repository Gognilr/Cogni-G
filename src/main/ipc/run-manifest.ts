import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { ipcErr, ipcOk } from '../ipc-result';
import { runManifestService, ManifestEntityType } from '../../services/run-manifest-service';
import type { EntityKind } from '../entity-access-guard';

const TYPES: ManifestEntityType[] = ['doe_run', 'scaleup_run', 'whatif_snapshot', 'offline_import'];
const ENTITY_KINDS: Record<ManifestEntityType, EntityKind> = {
  doe_run: 'doe_run',
  scaleup_run: 'scaleup_run',
  whatif_snapshot: 'whatif_snapshot',
  offline_import: 'task',
};

/** R3：只读运行清单与差异查看；不提供任何 UPDATE，历史签封不可被覆盖。 */
export function registerRunManifestHandlers(ctx: IpcContext): void {
  const validType = (value: unknown): value is ManifestEntityType => TYPES.includes(String(value) as ManifestEntityType);
  ipcMain.handle('manifest:get', (_event, entityType: unknown, entityId: unknown) => {
    if (!validType(entityType)) return ipcErr('INVALID_PARAM', 'entity_type 不合法');
    ctx.assertPositiveInt(entityId, 'entityId');
    ctx.assertEntityAccess(ENTITY_KINDS[entityType], entityId, 'read');
    try {
      const item = runManifestService.get(entityType, entityId);
      return item ? ipcOk(item) : ipcErr('NOT_FOUND', '运行清单不存在');
    } catch (e) { return ipcErr('GET_FAILED', (e as Error).message); }
  });
  ipcMain.handle('manifest:compare', (_event, manifestId: unknown, current: unknown) => {
    if (!current || typeof current !== 'object' || Array.isArray(current)) return ipcErr('INVALID_PARAM', '当前环境参数不合法');
    ctx.assertPositiveInt(manifestId, 'manifestId');
    ctx.assertEntityAccess('run_manifest', manifestId, 'read');
    try {
      // R3 只接受当前环境的摘要/hash 输入，服务端重新稳定哈希；不允许客户端替换历史 manifest。
      return ipcOk(runManifestService.compare(manifestId, current as Parameters<typeof runManifestService.compare>[1]));
    } catch (e) { return ipcErr('COMPARE_FAILED', (e as Error).message); }
  });
}
