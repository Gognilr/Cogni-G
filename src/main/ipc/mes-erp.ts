/** V6.0 G3：MES/ERP 人工导出文件的只读预览 IPC；无网络、无写库。 */
import { ipcMain, dialog } from 'electron';
import { ipcErr, ipcOk } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { mesErpFileAdapter, type MesErpExportKind } from '../../services/file-adapters';
import { IMPORT_BUDGET } from '../../services/file-adapters/shared';
import type { IpcContext } from '../ipc-context';
import { z } from 'zod';
import { assertSelectedFileAccess, grantSelectedFile } from '../selected-file-access';

const KINDS: MesErpExportKind[] = ['material_lot', 'purchase_price', 'production_output', 'settlement_price'];
export function registerMesErpHandlers(_ctx: IpcContext): void {
  ipcMain.handle('mesErp:pickFile', async (event) => {
    const parsed = parseIpcInput(z.undefined(), undefined); if (!parsed.ok) return parsed.result;
    const result = await dialog.showOpenDialog({ title: '选择 MES/ERP 人工导出文件', filters: [{ name: '本地导出文件', extensions: ['csv', 'xlsx', 'json'] }], properties: ['openFile'] });
    if (result.canceled || !result.filePaths[0]) return ipcOk(null);
    grantSelectedFile(event.sender.id, result.filePaths[0]);
    return ipcOk(result.filePaths[0]);
  });
  ipcMain.handle('mesErp:previewFile', async (event, input: unknown) => {
    const inputParsed = parseIpcInput(z.object({ filePath: z.string().trim().min(1).max(4096), exportKind: z.enum(['material_lot', 'purchase_price', 'production_output', 'settlement_price']) }), input); if (!inputParsed.ok) return inputParsed.result;
    const params = inputParsed.data;
    try { const filePath = assertSelectedFileAccess(event.sender.id, params.filePath, ['csv', 'xlsx', 'json'], IMPORT_BUDGET.maxWholeFileBytes); const parsed = await mesErpFileAdapter.parseLocalFile(filePath); const validation = mesErpFileAdapter.validateSchema(parsed, params.exportKind); if (!validation.ok) return ipcOk({ parsed, validation, mapped: null }); const mapped = mesErpFileAdapter.mapFields(parsed, validation); return ipcOk({ parsed, validation, mapped, timeRange: mesErpFileAdapter.extractTimeRange(mapped), quality: mesErpFileAdapter.getImportedQuality(mapped) }); }
    catch (e) { return ipcErr('PREVIEW_FAILED', (e as Error).message); }
  });
}
