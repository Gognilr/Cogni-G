/**
 * P0-B3 化验报告（LIMS）模板解析 IPC（labReport:* 命名空间）
 *
 * 鉴权：模板写操作（upsert/delete）+ 写入任务/历史库 均需 Capability Token
 *       (op = historian.import，reusable + 8h TTL，与数据导入中心共用)。
 *       读操作（list/parse/applyPreview）免 token。
 */
import { ipcMain, dialog } from 'electron';
import { z } from 'zod';
import { parseIpcInput } from '../ipc-policy';
import { productionBatchAccessService } from '../../services/production-batch-access-service';
import type { IpcContext } from '../ipc-context';
import { labReportService } from '../../services/lab-report-service';
import type { LabFieldMapping, LabAnchorConfig } from '../../services/lab-report-service';
import { ipcOk, ipcErr } from '../ipc-result';
import { assertTaskInputsWritable, TaskInputsFrozenError } from '../../shared/task-input-lifecycle';
import { getDatabase } from '../database';
import { capabilityManager } from '../ipc-capabilities';
import type { IndustrialDataContractInput } from '../../services/industrial-data-contract-service';
import { auditRepository } from '../../repositories/audit-repository';

export function registerLabReportHandlers(ctx: IpcContext): void {

  function requireImportToken(capabilityToken?: string) {
    try {
      capabilityManager.verify(capabilityToken || '', 'historian.import', { reusable: true });
      return null;
    } catch (e) {
      return ipcErr('CAPABILITY_REQUIRED', (e as Error).message);
    }
  }

  // ── 文件选择（读操作，免 token）────────────────────────────────────────────

  ipcMain.handle('labReport:pickFile', async () => {
    const result = await dialog.showOpenDialog({
      title: '选择化验报告文件（Excel）',
      filters: [
        { name: 'Excel 化验报告', extensions: ['xlsx'] },
      ],
      properties: ['openFile'],
    });
    if (result.canceled || result.filePaths.length === 0) return ipcOk(null);
    return ipcOk(result.filePaths[0]);
  });

  // ── 模板 CRUD ──────────────────────────────────────────────────────────────

  ipcMain.handle('labReport:listTemplates', async () => {
    try {
      return ipcOk(labReportService.listTemplates());
    } catch (e) {
      return ipcErr('DB_ERROR', (e as Error).message);
    }
  });

  ipcMain.handle('labReport:upsertTemplate', async (_event, params: {
    template_id?: number;
    template_name: string;
    file_type?: string;
    mapping_json: string;
    anchor_json?: string | null;
    enabled?: number;
    capabilityToken?: string;
  }) => {
    const guard = requireImportToken(params.capabilityToken);
    if (guard) return guard;
    try {
      const id = labReportService.upsertTemplate(params);
      return ipcOk({ template_id: id });
    } catch (e) {
      return ipcErr('UPSERT_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('labReport:deleteTemplate', async (_event, params: {
    template_id: number;
    capabilityToken?: string;
  }) => {
    const guard = requireImportToken(params.capabilityToken);
    if (guard) return guard;
    if (!params.template_id || typeof params.template_id !== 'number') {
      return ipcErr('INVALID_PARAM', 'template_id 无效');
    }
    try {
      const ok = labReportService.deleteTemplate(params.template_id);
      return ipcOk({ deleted: ok });
    } catch (e) {
      return ipcErr('DELETE_FAILED', (e as Error).message);
    }
  });


  ipcMain.handle('labReport:applyAndPreview', async (_event, params: {
    file_path: string;
    mapping: LabFieldMapping[];
    anchor?: LabAnchorConfig | null;
  }) => {
    if (!params.file_path) return ipcErr('INVALID_PARAM', 'file_path 不能为空');
    try {
      const parsed = await labReportService.parseLabFile(params.file_path);
      const result = labReportService.applyMapping(parsed.cells, params.mapping, params.anchor);
      return ipcOk(result);
    } catch (e) {
      return ipcErr('APPLY_FAILED', (e as Error).message);
    }
  });

  // ── 写入操作（均需 token）──────────────────────────────────────────────────

  ipcMain.handle('labReport:writeToTask', async (_event, params: {
    task_id: number;
    file_path: string;
    template_id: number;
    data_contract?: IndustrialDataContractInput;
    capabilityToken?: string;
  }) => {
    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    ctx.assertPositiveInt(params.task_id, 'task_id');
    ctx.assertEntityAccess('task', params.task_id, 'write');
    const guard = requireImportToken(params.capabilityToken);
    if (guard) return guard;
    if (!params.task_id || !params.file_path || !params.template_id) {
      return ipcErr('INVALID_PARAM', 'task_id / file_path / template_id 均不能为空');
    }
    try {
      const session = ctx.currentUser();
      // 先挡已冻结输入，避免晚到文件被无谓解析；事务内仍须再验，防止等待读取期间结案。
      assertTaskInputsWritable(getDatabase(), params.task_id);
      const tpl = labReportService.getTemplate(params.template_id);
      if (!tpl) return ipcErr('NOT_FOUND', `模板 ${params.template_id} 不存在`);
      const mapping: LabFieldMapping[] = JSON.parse(tpl.mapping_json);
      const anchor: LabAnchorConfig | null = tpl.anchor_json ? JSON.parse(tpl.anchor_json) : null;
      const parsed = await labReportService.parseLabFile(params.file_path);
      if (ctx.currentUser() !== session) return ipcErr('UNAUTHORIZED', '会话已切换，请重新选择');
      const recheck = requireImportToken(params.capabilityToken);
      if (recheck) return recheck;
      ctx.assertEntityAccess('task', params.task_id, 'write');
      const applied = labReportService.applyMapping(parsed.cells, mapping, anchor);
      // V6.7 J53：回录人由主进程注入——台账的实绩回填要记真名，服务层不自己找替身。
      const operatorName = ctx.currentUser().display_name || ctx.currentUser().username;
      // V6.8 RV2 补：带上文件来源，写入任务的每个格子都落 LAB_RESULT/FILE 逐值血缘。
      const result = labReportService.writeToTask(params.task_id, applied.fieldValues, applied.sampledAt, params.data_contract, operatorName, {
        filePath: params.file_path,
        templateId: params.template_id,
        templateName: tpl.template_name ?? null,
        actorUserId: ctx.currentUser().id,
      });
      auditRepository.writeAuditLog({
        action_code: 'LAB_REPORT_WRITE_TASK', action_target_type: 'task', action_target_id: params.task_id,
        operator_name: operatorName,
        detail_json: JSON.stringify({
          written: result.written, not_found: result.notFound, industrial_data_contract: result.dataContract,
          lineage_recorded: result.lineageRecorded,
          prediction_ledger_filled: result.ledger.filled, prediction_ledger_skipped: result.ledger.skipped,
        }),
      });
      return ipcOk({ ...result, failures: applied.failures });
    } catch (e) {
      return ipcErr(e instanceof TaskInputsFrozenError ? e.errorCode : 'WRITE_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('labReport:writeToHistorian', async (_event, raw: unknown) => {
    const parsedInput = parseIpcInput(z.object({ file_path: z.string().trim().min(1).max(4096),
      template_id: z.number().int().positive(), process_code: z.string().trim().min(1).max(128),
      data_contract: z.unknown().optional(), capabilityToken: z.string().optional() }).strict(), raw);
    if (!parsedInput.ok) return parsedInput.result;
    const params = parsedInput.data;
    const guard = requireImportToken(params.capabilityToken);
    if (guard) return guard;
    try {
      productionBatchAccessService.assertProcessScope(ctx.currentUser(), params.process_code);
      const tpl = labReportService.getTemplate(params.template_id);
      if (!tpl) return ipcErr('NOT_FOUND', `模板 ${params.template_id} 不存在`);
      const mapping: LabFieldMapping[] = JSON.parse(tpl.mapping_json);
      const anchor: LabAnchorConfig | null = tpl.anchor_json ? JSON.parse(tpl.anchor_json) : null;
      const parsed = await labReportService.parseLabFile(params.file_path);
      const applied = labReportService.applyMapping(parsed.cells, mapping, anchor);
      // G1：导入人写进回执（服务端权威，勿信渲染进程传入）
      const importer = ctx.currentUser().display_name || ctx.currentUser().username;
      const result = labReportService.writeToHistorian(params.file_path, applied.fieldValues, applied.sampledAt, tpl.template_id, tpl.template_name, params.data_contract as IndustrialDataContractInput, importer, params.process_code);
      auditRepository.writeAuditLog({
        action_code: 'LAB_REPORT_WRITE_HISTORIAN', action_target_type: 'historian_batch', action_target_id: result.batchId,
        operator_name: ctx.currentUser().display_name || ctx.currentUser().username,
        detail_json: JSON.stringify({ count: result.count, template_id: tpl.template_id, industrial_data_contract: result.dataContract }),
      });
      return ipcOk({ ...result, failures: applied.failures });
    } catch (e) {
      return ipcErr('WRITE_FAILED', (e as Error).message);
    }
  });
}
