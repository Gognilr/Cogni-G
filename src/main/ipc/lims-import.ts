/** V6.0 G2：表格型 LIMS 本地文件入口（独立于旧的单报告模板 labReport:*）。 */
import { mlEngineOrchestrator } from '../../services/ml-engine-orchestrator';
import { dialog, ipcMain } from 'electron';
import { z } from 'zod';
import type { IpcContext } from '../ipc-context';
import { capabilityManager } from '../ipc-capabilities';
import { ipcErr, ipcOk } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { kickRebindJobs } from '../rebind-scheduler';
import { limsImportService } from '../../services/lims-import-service';
import { limsOperatorImportService } from '../../services/lims-operator-import-service';
import { ConfirmOperatorMappingsSchema, OperatorMappingConfirmationError } from '../../services/operator-mapping-confirmation-service';
import { IMPORT_BUDGET } from '../../services/file-adapters/shared';
import { productionBatchAccessService } from '../../services/production-batch-access-service';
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
// V6.8 S3-5：化验文件三步导入——渲染层只给「文件 + 工艺」，映射一律由主进程重新解析与生成。
const OperatorPreviewInput = z.object({
  file_path: z.string().trim().min(1).max(4096),
  process_code: z.string().trim().min(1).max(64),
}).strict();
const OperatorImportInput = OperatorPreviewInput.extend({
  source_declared_at: z.string().trim().min(1).max(64).nullable().optional(),
}).strict();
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
        event.sender.id, data.file_path, ['xlsx', 'csv', 'json'], IMPORT_BUDGET.maxWholeFileBytes,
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
        event.sender.id, data.file_path, ['xlsx', 'csv', 'json'], IMPORT_BUDGET.maxWholeFileBytes,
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

  // V6.8 S3-5：化验文件三步导入——第二步预览（逐项决策计划，只读）。
  ipcMain.handle('limsImport:previewOperator', async (event, raw: unknown) => {
    const parsed = parseIpcInput(OperatorPreviewInput, raw); if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      productionBatchAccessService.assertProcessScope(ctx.currentUser(), parsed.data.process_code);
      const filePath = assertSelectedFileAccess(event.sender.id, parsed.data.file_path, ['xlsx', 'csv', 'json'], IMPORT_BUDGET.maxWholeFileBytes);
      return ipcOk(await limsOperatorImportService.preview(filePath, parsed.data.process_code));
    } catch (e) {
      return ipcErr((e as { errorCode?: string }).errorCode || 'LIMS_PREVIEW_FAILED', (e as Error).message);
    }
  });

  // V6.8 S3-5：操作员逐项确认「化验项目 → 字段」（候选索引 + 已登记单位，字段编码与换算由服务端生成）。
  ipcMain.handle('limsImport:confirmOperatorMappings', async (event, raw: unknown, capabilityToken?: string) => {
    const parsed = parseIpcInput(ConfirmOperatorMappingsSchema, raw); if (!parsed.ok) return parsed.result;
    // V6.9 I0：「以后再说」只用于时序文件（原值可暂存后补）。化验导入对未对应项目整份拒收，开放它只会造出新的死路。
    if (parsed.data.choices.some(choice => choice.defer === true)) {
      return ipcErr('LIMS_DEFER_UNSUPPORTED', '化验项目不能选择「以后再说」：请选择对应的参数，或选择不导入此项目');
    }
    try {
      ctx.requireAuth();
      capabilityManager.verify(capabilityToken || '', 'historian.import', { reusable: true });
      productionBatchAccessService.assertProcessScope(ctx.currentUser(), parsed.data.process_code);
      const filePath = assertSelectedFileAccess(event.sender.id, parsed.data.file_path, ['xlsx', 'csv', 'json'], IMPORT_BUDGET.maxWholeFileBytes);
      const current = ctx.actor();
      const confirmed = await limsOperatorImportService.confirmMappings(
        { ...parsed.data, file_path: filePath },
        { userId: current.userId, operatorName: current.name },
      );
      kickRebindJobs(); // V6.9 I3b：确认发布新版本时同事务排的重算作业（化验回执无原值块，作业如实列为跳过）
      return ipcOk(confirmed);
    } catch (e) {
      if (e instanceof OperatorMappingConfirmationError) return ipcErr(e.errorCode, e.message);
      return ipcErr((e as { errorCode?: string }).errorCode || 'OPERATOR_MAPPING_CONFIRM_FAILED', (e as Error).message);
    }
  });

  // V6.8 S3-5：化验文件三步导入——第三步确认导入（服务端重建计划；仍有待确认项即拒绝）。
  ipcMain.handle('limsImport:importOperator', async (event, raw: unknown, capabilityToken?: string) => {
    const parsed = parseIpcInput(OperatorImportInput, raw); if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      capabilityManager.verify(capabilityToken || '', 'historian.import', { reusable: true });
      productionBatchAccessService.assertProcessScope(ctx.currentUser(), parsed.data.process_code);
      const filePath = assertSelectedFileAccess(event.sender.id, parsed.data.file_path, ['xlsx', 'csv', 'json'], IMPORT_BUDGET.maxWholeFileBytes);
      const current = ctx.actor();
      const result = await limsOperatorImportService.importFile({
        filePath, processCode: parsed.data.process_code, operatorName: current.name, operatorUserId: current.userId,
        sourceDeclaredAt: parsed.data.source_declared_at ?? new Date().toISOString(),
      });
      auditRepository.writeAuditLog({
        action_code: 'LIMS_FILE_IMPORT', action_target_type: 'historian_batch', action_target_id: result.batchId,
        operator_name: current.name,
        detail_json: JSON.stringify({ batch_id: result.batchId, file_sha256: result.fileSha256, inserted: result.inserted, lineage_records: result.lineageRecorded, time_range: result.timeRange, process_code: parsed.data.process_code, entry: 'operator_three_step' }),
      });
      // V6.8 S3-c：化验导入提交成功后让数据引擎排一轮（只排队不等待）；三步导入与原入口保持同一触发。
      mlEngineOrchestrator.nudge(parsed.data.process_code, 'lims_import');
      return ipcOk(result);
    } catch (e) {
      const error = e as Error & { errorCode?: string; duplicateBatchId?: number; duplicateImportedAt?: string };
      if (error.errorCode === 'LIMS_FILE_ALREADY_IMPORTED' && error.duplicateBatchId) {
        return { ...ipcErr(error.errorCode, error.message), duplicateBatchId: error.duplicateBatchId, duplicateImportedAt: error.duplicateImportedAt };
      }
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
