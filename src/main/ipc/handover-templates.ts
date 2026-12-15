/** V6.0 G7 · 交接模板包：导出是本地文件写入，识别仅解析本地 Excel。 */
import { dialog, ipcMain } from 'electron';
import * as path from 'path';
import * as os from 'os';
import { IpcContext } from '../ipc-context';
import { ipcErr, ipcOk } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { handoverTemplateService } from '../../services/handover-template-service';
import {
  HandoverBatchIngestionError,
  HandoverBatchIngestionService,
} from '../../services/handover-batch-ingestion-service';
import { auditRepository } from '../../repositories/audit-repository';
import { getDatabase } from '../database';
import { capabilityManager } from '../ipc-capabilities';
import { z } from 'zod';
import { TimestampWithOffset } from '../../shared/contracts/timestamp';
import { productionBatchAccessService } from '../../services/production-batch-access-service';

const IdentifierSchema = z.string().trim().min(1).max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);
const SourceSystemSchema = z.string().trim().min(1).max(128)
  .regex(/^[^\u0000-\u001F\u007F]+$/u);
const DraftCorrectionSchema = z.object({
  businessKey: z.string().trim().min(1).max(256)
    .regex(/^[^\u0000-\u001F\u007F]+$/u),
  expectedUpdatedAt: TimestampWithOffset,
  reason: z.string().trim().min(1).max(500)
    .regex(/^[^\u0000-\u001F\u007F]+$/u),
}).strict();
const FactPreviewSchema = z.object({
  filePath: z.string().trim().min(1).max(4096),
  processCode: IdentifierSchema.nullable().optional(),
  sourceSystem: SourceSystemSchema,
  sourceDeclaredAt: TimestampWithOffset.nullable().optional(),
  draftCorrections: z.array(DraftCorrectionSchema).max(50_000).optional(),
}).strict();
const FactCommitSchema = FactPreviewSchema.extend({
  expectedSha256: z.string().regex(/^[0-9a-f]{64}$/i),
  expectedPlanHash: z.string().regex(/^[0-9a-f]{64}$/i),
  acceptedRows: z.array(z.number().int().positive()).max(50_000),
  sourceDeclaredAt: TimestampWithOffset,
}).strict();

export function registerHandoverTemplateHandlers(ctx: IpcContext): void {
  const actorName = (): string => ctx.actor().name;
  const factService = (): HandoverBatchIngestionService => new HandoverBatchIngestionService(
    getDatabase(),
    {
      write(event): void {
        auditRepository.writeAuditLog({
          action_code: event.actionCode,
          action_target_type: event.targetType,
          action_target_id: event.targetId,
          operator_name: event.operatorName,
          detail_json: JSON.stringify(event.detail),
        });
      },
    },
  );
  const factError = (error: unknown, fallbackCode: string) => error instanceof HandoverBatchIngestionError
    ? ipcErr(error.errorCode, error.message)
    : ipcErr(fallbackCode, (error as Error).message);

  ipcMain.handle('handoverTemplate:exportAll', async () => {
    const parsed = parseIpcInput(z.undefined(), undefined); if (!parsed.ok) return parsed.result;
    ctx.requireAuth();
    const result = await dialog.showOpenDialog({
      title: '选择交接模板包保存位置',
      defaultPath: path.join(os.homedir(), 'Desktop'),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) return ipcOk(null);
    try {
      return ipcOk(handoverTemplateService.generateAll(result.filePaths[0]));
    } catch (e) {
      return ipcErr('HANDOVER_TEMPLATE_EXPORT_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('handoverTemplate:recognize', async (_event, input: unknown) => {
    const parsed = parseIpcInput(z.string().trim().min(1).max(4096), input); if (!parsed.ok) return parsed.result;
    ctx.requireAuth();
    try {
      ctx.assertSafeFilePath(parsed.data);
      return ipcOk(await handoverTemplateService.recognizeFile(parsed.data));
    } catch (e) {
      return ipcErr('HANDOVER_TEMPLATE_RECOGNIZE_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('handoverTemplate:previewFacts', async (_event, input: unknown) => {
    const parsed = parseIpcInput(FactPreviewSchema, input); if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      productionBatchAccessService.assertProcessScope(ctx.currentUser(), parsed.data.processCode);
      ctx.assertSafeFilePath(parsed.data.filePath);
      const operatorName = actorName();
      return ipcOk(await factService().preview({
        ...parsed.data,
        operatorName,
        sourceDeclaredBy: operatorName,
      }));
    } catch (error) {
      return factError(error, 'HANDOVER_FACT_PREVIEW_FAILED');
    }
  });

  ipcMain.handle('handoverTemplate:commitFacts', async (
    _event,
    input: unknown,
    capabilityToken?: string,
  ) => {
    const parsed = parseIpcInput(FactCommitSchema, input); if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      productionBatchAccessService.assertProcessScope(ctx.currentUser(), parsed.data.processCode);
      try {
        capabilityManager.verify(capabilityToken || '', 'historian.import', { reusable: true });
      } catch (error) {
        return ipcErr('CAPABILITY_REQUIRED', (error as Error).message);
      }
      ctx.assertSafeFilePath(parsed.data.filePath);
      const operatorName = actorName();
      return ipcOk(await factService().commit({
        ...parsed.data,
        operatorName,
        sourceDeclaredBy: operatorName,
      }));
    } catch (error) {
      return factError(error, 'HANDOVER_FACT_COMMIT_FAILED');
    }
  });
}
