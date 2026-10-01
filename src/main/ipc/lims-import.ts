/** V6.0 G2：表格型 LIMS 本地文件入口（独立于旧的单报告模板 labReport:*）。 */
import { mlEngineOrchestrator } from '../../services/ml-engine-orchestrator';
import { dialog, ipcMain } from 'electron';
import { z } from 'zod';
import type { IpcContext } from '../ipc-context';
import { capabilityManager } from '../ipc-capabilities';
import { ipcErr, ipcOk } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { limsImportService } from '../../services/lims-import-service';
import { auditRepository } from '../../repositories/audit-repository';
import { assertSelectedFileAccess, grantSelectedFile } from '../selected-file-access';

const Mapping = z.object({ field_code: z.string().trim().min(1).max(128), scale: z.number().finite().optional(), offset: z.number().finite().optional() });
const PickInput = z.undefined();
const PreviewInput = z.object({
  file_path: z.string().trim().min(1).max(4096),
  mappings: z.record(z.string().trim().min(1).max(256), Mapping),
  process_code: z.string().trim().min(1).max(64).nullable().optional(),
});
const ImportInput = PreviewInput.extend({ source_declared_at: z.string().trim().min(1).max(64).nullable().optional(), process_code: z.string().trim().min(1).max(64).nullable().optional(), capabilityToken: z.string().trim().min(1).max(4096).optional() });
const AlignmentInput = z.object({ process_code: z.string().trim().min(1).max(64).nullable().optional(), limit: z.number().int().min(1).max(500).optional() }).optional();
type PreviewData = {
  file_path: string;
  mappings: Record<string, { field_code: string; scale?: number; offset?: number }>;
  process_code?: string | null;
};
type ImportData = PreviewData & { source_declared_at?: string | null; process_code?: string | null; capabilityToken?: string };
type AlignmentData = { process_code?: string | null; limit?: number } | undefined;

export function registerLimsImportHandlers(ctx: IpcContext): void {
  const actor = (): string => {
    const user = ctx.currentUser();
    return user.display_name || user.username;
  };
  const requireImportToken = (token?: string) => {
    try { capabilityManager.verify(token || '', 'historian.import', { reusable: true }); return null; }
    catch (e) { return ipcErr('CAPABILITY_REQUIRED', (e as Error).message); }
  };

  ipcMain.handle('limsImport:pickFile', async (event, raw: unknown) => {
    const parsed = parseIpcInput(PickInput, raw); if (!parsed.ok) return parsed.result;
    const result = await dialog.showOpenDialog({
      title: '选择 LIMS 化验导出文件',
      filters: [{ name: 'LIMS 导出（Excel / CSV / JSON）', extensions: ['xlsx', 'csv', 'json'] }],
      properties: ['openFile'],
    });
    if (result.canceled || !result.filePaths.length) return ipcOk(null);
    grantSelectedFile(event.sender.id, result.filePaths[0]);
    return ipcOk(result.filePaths[0]);
  });

  ipcMain.handle('limsImport:preview', async (event, raw: unknown) => {
    const parsed = parseIpcInput(PreviewInput, raw); if (!parsed.ok) return parsed.result;
    const data = parsed.data as PreviewData;
    if (Object.keys(data.mappings).length > 1000) return ipcErr('INVALID_PARAM', '单次最多 1000 条化验项目映射');
    try {
      const filePath = assertSelectedFileAccess(
        event.sender.id, data.file_path, ['xlsx', 'csv', 'json'], 25 * 1024 * 1024,
      );
      return ipcOk(await limsImportService.preview(filePath, data.mappings, data.process_code));
    }
    catch (e) { return ipcErr('LIMS_PREVIEW_FAILED', (e as Error).message); }
  });

  ipcMain.handle('limsImport:importFile', async (event, raw: unknown) => {
    const parsed = parseIpcInput(ImportInput, raw); if (!parsed.ok) return parsed.result;
    const data = parsed.data as ImportData;
    if (Object.keys(data.mappings).length > 1000) return ipcErr('INVALID_PARAM', '单次最多 1000 条化验项目映射');
    const auth = requireImportToken(data.capabilityToken); if (auth) return auth;
    try {
      const filePath = assertSelectedFileAccess(
        event.sender.id, data.file_path, ['xlsx', 'csv', 'json'], 25 * 1024 * 1024,
      );
      const result = await limsImportService.importFile({
        filePath, mappings: data.mappings, operatorName: actor(),
        sourceDeclaredAt: data.source_declared_at, processCode: data.process_code,
      });
      auditRepository.writeAuditLog({
        action_code: 'LIMS_FILE_IMPORT', action_target_type: 'historian_batch', action_target_id: result.batchId,
        operator_name: actor(),
        detail_json: JSON.stringify({ batch_id: result.batchId, file_sha256: result.fileSha256, inserted: result.inserted, lineage_records: result.lineageRecorded, time_range: result.timeRange, process_code: data.process_code ?? null }),
      });
      // V6.8 S3-c：化验导入提交成功后让数据引擎排一轮（只排队不等待）。
      mlEngineOrchestrator.nudge(data.process_code || '', 'lims_import');
      return ipcOk(result);
    } catch (e) {
      const error = e as Error & { errorCode?: string };
      return ipcErr(error.errorCode ?? 'LIMS_IMPORT_FAILED', error.message);
    }
  });

  ipcMain.handle('limsImport:listForAlignment', (_event, raw?: unknown) => {
    const parsed = parseIpcInput(AlignmentInput, raw); if (!parsed.ok) return parsed.result;
    const data = parsed.data as AlignmentData;
    try { return ipcOk(limsImportService.listForAlignment(data?.process_code, data?.limit)); }
    catch (e) { return ipcErr('LIMS_ALIGNMENT_LIST_FAILED', (e as Error).message); }
  });
}
