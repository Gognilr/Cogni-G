/**
 * P0-B1：历史数据离线文件导入网关 IPC（historian:* 命名空间）
 *
 * 鉴权：全部写操作要求 Capability Token（op = historian.import，reusable + 8h
 * 会话级 TTL，与 graph.edit 同语义——前端进入数据导入中心验证一次，停留期间
 * 复用，离开页面清缓存）。读操作免 token。
 *
 * 审计：导入/删除批次写 audit_logs（HISTORIAN_IMPORT / HISTORIAN_DELETE，
 * 记 file_sha256 与行数）。
 */
import { mlEngineOrchestrator } from '../../services/ml-engine-orchestrator';
import { ipcMain, dialog } from 'electron';
import { z } from 'zod';
import { IpcContext } from '../ipc-context';
import { parseIpcInput } from '../ipc-policy';
import { historianImportService, DuplicateImportError } from '../../services/historian-import-service';
import type { ImportOptions, SteadyWindowOptions } from '../../services/historian-import-service';
import { supportedExtensions } from '../../services/file-adapters';
import { taskRepository } from '../../repositories/task-repository';
import { TaskType, TaskSource, ConfidentialityLevel } from '../../shared/enums';
import { auditRepository } from '../../repositories/audit-repository';
import { ipcOk, ipcErr, type IpcResult } from '../ipc-result';
import { capabilityManager } from '../ipc-capabilities';
import { getDatabase } from '../database';
import { productionBatchAccessService } from '../../services/production-batch-access-service';

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function registerHistorianHandlers(_ctx: IpcContext): void {
  const actorName = (): string => {
    const user = _ctx.currentUser();
    return user.display_name || user.username;
  };

  function requireImportToken(capabilityToken?: string): IpcResult<never> | null {
    try {
      capabilityManager.verify(capabilityToken || '', 'historian.import', { reusable: true });
      return null;
    } catch (e) {
      return ipcErr('CAPABILITY_REQUIRED', (e as Error).message);
    }
  }

  function requireAdmin(): IpcResult<never> | null {
    try {
      _ctx.requireAdmin();
      return null;
    } catch (error) {
      return ipcErr('UNAUTHORIZED', (error as Error).message);
    }
  }

  // ── 文件选择 + 预览（读操作，免 token）─────────────────────────────────────

  ipcMain.handle('historian:pickFile', async () => {
    const result = await dialog.showOpenDialog({
      title: '选择 DCS 历史导出文件',
      // G1：文件类型清单以适配器注册表为唯一事实源（新增适配器自动出现在过滤器里）
      filters: [
        { name: 'DCS 历史导出 (CSV / Excel / JSON)', extensions: supportedExtensions().map(e => e.replace(/^\./, '')) },
      ],
      properties: ['openFile'],
    });
    if (result.canceled || result.filePaths.length === 0) return ipcOk(null);
    return ipcOk(result.filePaths[0]);
  });

  ipcMain.handle('historian:pickMappingCsv', async () => {
    const result = await dialog.showOpenDialog({
      title: '选择位号映射 CSV（列：tag_name, field_code[, scale_factor, offset_value]）',
      filters: [{ name: 'CSV', extensions: ['csv'] }],
      properties: ['openFile'],
    });
    if (result.canceled || result.filePaths.length === 0) return ipcOk(null);
    return ipcOk(result.filePaths[0]);
  });

  /**
   * V6.1 P6：透传 `automaticMapping` 受控选择上下文，让操作员面板能拿到服务端算出的
   * 映射决策计划（自动处理 / 需确认 / 已阻断 三类计数与逐项理由）。
   *
   * 安全边界：这里只接受**服务端可自行核验**的选择上下文（工艺、来源系统、厂区、装置、布局），
   * 表头指纹、模板命中和字段映射一律由服务端从文件本体重新计算。B6 完成记录里
   * "不向 renderer 暴露由前端自报文件指纹的 matchPreview" 针对的是前端自报指纹的接口，
   * 与本入参无关；前端在此报不了指纹，也报不了映射结论。
   */
  const PreviewAutomaticMapping = z.object({
    processCode: z.string().trim().min(1).max(64),
    layout: z.enum(['wide', 'long']).optional(),
    sourceSystemCode: z.string().trim().min(1).max(64).optional(),
    plantCode: z.string().trim().min(1).max(64).nullable().optional(),
    unitCode: z.string().trim().min(1).max(64).nullable().optional(),
    operatorConfirmation: z.boolean().optional(),
  });
  const PreviewOpts = z.object({
    adapterKind: z.enum(['csv', 'excel', 'json']).optional(),
    sheet: z.union([z.string().trim().min(1).max(256), z.number().int().min(0).max(4096)]).optional(),
    automaticMapping: PreviewAutomaticMapping.optional(),
    /** V6.9 I1 / R37：年份在后的日期有歧义时操作员选的日月顺序。 */
    dateOrder: z.enum(['DMY', 'MDY']).optional(),
  }).optional();

  ipcMain.handle('historian:previewFile', async (_event, filePath: string, opts?: unknown) => {
    if (!filePath || typeof filePath !== 'string') return ipcErr('INVALID_PARAM', 'filePath 不能为空');
    const parsed = parseIpcInput(PreviewOpts, opts);
    if (!parsed.ok) return parsed.result;
    try {
      if (parsed.data?.automaticMapping) {
        productionBatchAccessService.assertProcessScope(
          _ctx.currentUser(),
          parsed.data.automaticMapping.processCode,
        );
      }
      return ipcOk(await historianImportService.previewFile(filePath, parsed.data));
    } catch (e) {
      return ipcErr('PREVIEW_FAILED', (e as Error).message);
    }
  });

  // ── 导入（写操作，token）──────────────────────────────────────────────────

  // Q1：导入在途防重——同一文件路径的并发导入只执行一次，后续调用收到 IMPORT_IN_FLIGHT。
  // 这不替代服务层的 SHA256 去重（那是真正的幂等保证），只是避免重复解析大文件的开销。
  const _inflightImports = new Set<string>();

  ipcMain.handle('historian:importFile', async (_event, opts: ImportOptions, capabilityToken?: string) => {
    const authErr = requireImportToken(capabilityToken);
    if (authErr) return authErr;
    if (!opts?.filePath || typeof opts.filePath !== 'string') return ipcErr('INVALID_PARAM', 'filePath 不能为空');
    if (opts.layout !== 'wide' && opts.layout !== 'long') return ipcErr('INVALID_PARAM', 'layout 必须是 wide 或 long');
    if (!opts.dataContract || typeof opts.dataContract !== 'object') return ipcErr('INVALID_PARAM', '缺少工业数据准入契约；来源、质量、时区和单位确认均为必填');
    // V6.9 I0：界面导入一律按已确认的表头对应（映射计划）进行。不带计划会落到无作用域的旧全局映射表，
    // 那条路没有来源档案、版本与审批证据，正式入口不再开放。
    if (!opts.mappingPlan || typeof opts.mappingPlan !== 'object') {
      return ipcErr('INVALID_PARAM', '缺少表头对应确认：请先在三步导入里确认这份文件各列对应的参数，再导入');
    }
    // Q1：在途防重
    if (_inflightImports.has(opts.filePath)) {
      return ipcErr('IMPORT_IN_FLIGHT', '该文件正在导入中，请等待当前导入完成');
    }
    _inflightImports.add(opts.filePath);
    try {
      productionBatchAccessService.assertProcessScope(_ctx.currentUser(), opts.processCode);
      // G1 来源声明：声明人一律服务端权威（当前登录用户），渲染进程传入不作数；
      // 声明时间可由前端给（现场补录旧文件的场景），缺省为当前时间。
      // V6.1 B8：映射版本冻结的操作者 userId 一律服务端权威取自登录态，
      // 渲染进程传入不作数（与 operatorName / sourceDeclaredBy 同口径）。
      const importActor = (() => { try { return _ctx.currentUser(); } catch { return null; } })();
      const report = await historianImportService.importFile({
        ...opts,
        operatorName: actorName(),
        operatorUserId: importActor?.id ?? undefined,
        sourceDeclaredBy: actorName(),
        sourceDeclaredAt: opts.sourceDeclaredAt ?? null,
      });
      auditRepository.writeAuditLog({
        action_code: 'HISTORIAN_IMPORT',
        action_target_type: 'historian_batch',
        action_target_id: report.batchId,
        operator_name: actorName(),
        detail_json: JSON.stringify({
          batch_id: report.batchId,
          file_name: opts.filePath.split(/[\\/]/).pop(),
          file_sha256: report.fileSha256,
          adapter_kind: report.adapterKind,
          total_rows: report.totalDataRows,
          inserted: report.insertedSamples,
          conflict_samples: report.conflictSamples,
          collapsed_samples: report.collapsedSamples,
          unmapped_tags: report.unmappedTags.length,
          bad_rows: report.badRows,
          source_declared_by: report.sourceDeclaredBy,
          source_declared_at: report.sourceDeclaredAt,
          lineage_records: report.lineageRecords,
          lineage_skipped: report.lineageSkipped,
          industrial_data_contract: report.dataContract,
        }),
      });
      // V6.8 S3-c：导入提交成功后让数据引擎排一轮（只排队不等待；非生产 / 沙盘 / 受控档内部直接忽略）。
      mlEngineOrchestrator.nudge(opts.processCode || '', 'historian_import');
      return ipcOk(report);
    } catch (e) {
      // V6.8 Z1 ㉑：重复文件带回原回执编号，界面据此接回那份回执的完成页。
      if (e instanceof DuplicateImportError) {
        return { ...ipcErr('IMPORT_DUPLICATE_FILE', e.message), duplicateBatchId: e.batchId, duplicateImportedAt: e.importedAt };
      }
      return ipcErr('IMPORT_FAILED', (e as Error).message);
    } finally {
      _inflightImports.delete(opts.filePath);
    }
  });

  // ── 批次管理 ──────────────────────────────────────────────────────────────

  ipcMain.handle('historian:listBatches', () => {
    try {
      const rows = historianImportService.listBatches() as Array<{ process_code?: string | null }>;
      return ipcOk(productionBatchAccessService.filterImportBatches(_ctx.currentUser(), rows));
    } catch (e) {
      return ipcErr('LIST_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('historian:getBatchDetail', (_event, batchId: number) => {
    const id = parseInt(String(batchId), 10);
    if (!id || id <= 0) return ipcErr('INVALID_PARAM', 'batchId 无效');
    try {
      productionBatchAccessService.assertImportBatch(_ctx.currentUser(), id);
      const db = getDatabase();
      const batch = db.prepare('SELECT * FROM historian_import_batches WHERE batch_id = ?').get(id) as Record<string, unknown> | undefined;
      if (!batch) return ipcErr('NOT_FOUND', '批次不存在');
      const processCode = typeof batch.process_code === 'string' ? batch.process_code : '';
      if (!processCode) return ipcErr('PROCESS_SCOPE_REQUIRED', '回执缺少明确工艺范围');
      productionBatchAccessService.assertProcessScope(_ctx.currentUser(), processCode);
      const fields = historianImportService.receiptSampleSummary(id, processCode).map(row => {
        const meta = db.prepare('SELECT field_name FROM field_dictionary WHERE field_code=?').get(row.field_code) as { field_name: string | null } | undefined;
        return { ...row, field_name: meta?.field_name ?? '' };
      });
      const unmapped = (db.prepare('SELECT COUNT(*) AS n FROM historian_unmapped_rows WHERE batch_id = ?').get(id) as { n: number } | undefined)?.n ?? 0;
      const conflicts = (db.prepare(`SELECT COUNT(*) AS n FROM historian_observation_conflicts c
        JOIN historian_import_batches a ON a.batch_id=c.existing_batch
        JOIN historian_import_batches b ON b.batch_id=c.incoming_batch
        WHERE c.status='OPEN' AND (c.existing_batch=? OR c.incoming_batch=?)
          AND a.process_code=? AND b.process_code=?`).get(id, id, processCode, processCode) as { n: number }).n;
      return ipcOk({ batch, fields, unmapped_count: unmapped, conflict_samples: conflicts });
    } catch (e) {
      return ipcErr('DETAIL_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('historian:deleteBatch', (_event, batchId: number, capabilityToken?: string) => {
    const adminErr = requireAdmin();
    if (adminErr) return adminErr;
    const authErr = requireImportToken(capabilityToken);
    if (authErr) return authErr;
    const id = parseInt(String(batchId), 10);
    if (!id || id <= 0) return ipcErr('INVALID_PARAM', 'batchId 无效');
    try {
      const res = historianImportService.deleteBatch(id);
      auditRepository.writeAuditLog({
        action_code: 'HISTORIAN_DELETE',
        action_target_type: 'historian_batch',
        action_target_id: id,
        operator_name: '系统',
        detail_json: JSON.stringify({ batch_id: id, deleted_samples: res.deletedSamples, deleted_lineage: res.deletedLineage }),
      });
      return ipcOk(res);
    } catch (e) {
      return ipcErr('DELETE_FAILED', (e as Error).message);
    }
  });

  // ── 位号映射 CRUD ─────────────────────────────────────────────────────────

  ipcMain.handle('historian:listMappings', () => {
    try {
      return ipcOk(historianImportService.listMappings());
    } catch (e) {
      return ipcErr('LIST_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('historian:listUnmappedTags', (_event, processCode?: unknown) => {
    try {
      const scope = typeof processCode === 'string' && processCode.trim() ? processCode.trim().slice(0, 128) : null;
      return ipcOk(historianImportService.listUnmappedTags(scope));
    } catch (e) {
      return ipcErr('LIST_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('historian:upsertMapping', (_event, params: { tag_name: string; field_code: string; scale_factor?: number; offset_value?: number; enabled?: number }, capabilityToken?: string) => {
    const adminErr = requireAdmin();
    if (adminErr) return adminErr;
    const authErr = requireImportToken(capabilityToken);
    if (authErr) return authErr;
    if (!params?.tag_name?.trim() || !params?.field_code?.trim()) {
      return ipcErr('INVALID_PARAM', 'tag_name 和 field_code 不能为空');
    }
    try {
      return ipcOk(historianImportService.upsertMapping(params));
    } catch (e) {
      return ipcErr('MAPPING_UPSERT_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('historian:deleteMapping', (_event, id: number, capabilityToken?: string) => {
    const adminErr = requireAdmin();
    if (adminErr) return adminErr;
    const authErr = requireImportToken(capabilityToken);
    if (authErr) return authErr;
    const mid = parseInt(String(id), 10);
    if (!mid || mid <= 0) return ipcErr('INVALID_PARAM', 'id 无效');
    try {
      const ok = historianImportService.deleteMapping(mid);
      return ok ? ipcOk({ id: mid }) : ipcErr('NOT_FOUND', `映射 #${mid} 不存在`);
    } catch (e) {
      return ipcErr('MAPPING_DELETE_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('historian:importMappingsCsv', (_event, filePath: string, capabilityToken?: string) => {
    const adminErr = requireAdmin();
    if (adminErr) return adminErr;
    const authErr = requireImportToken(capabilityToken);
    if (authErr) return authErr;
    if (!filePath || typeof filePath !== 'string') return ipcErr('INVALID_PARAM', 'filePath 不能为空');
    try {
      return ipcOk(historianImportService.importMappingsCsv(filePath));
    } catch (e) {
      return ipcErr('MAPPING_CSV_FAILED', (e as Error).message);
    }
  });

  // ── V5-8：导入映射模板记忆 ───────────────────────────────────────────────

  ipcMain.handle('historian:computeHeaderSig', (_event, headers: string[]) => {
    try {
      return ipcOk({ header_sig: historianImportService.computeHeaderSig(headers) });
    } catch (e) {
      return ipcErr('TEMPLATE_SIG_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('historian:listMappingTemplates', () => {
    try {
      return ipcOk(historianImportService.listMappingTemplates());
    } catch (e) {
      return ipcErr('TEMPLATE_LIST_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('historian:matchTemplate', (_event, headerSig: string, processCode?: string | null) => {
    try {
      const tpl = historianImportService.findTemplateBySig(headerSig, processCode);
      if (tpl) historianImportService.touchTemplate(tpl.template_id);
      return ipcOk(tpl);
    } catch (e) {
      return ipcErr('TEMPLATE_MATCH_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('historian:saveMappingTemplate', (_event, params: any, capabilityToken?: string) => {
    const adminErr = requireAdmin();
    if (adminErr) return adminErr;
    const authErr = requireImportToken(capabilityToken);
    if (authErr) return authErr;
    try {
      return ipcOk(historianImportService.saveMappingTemplate(params));
    } catch (e) {
      return ipcErr('TEMPLATE_SAVE_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('historian:deleteMappingTemplate', (_event, templateId: number, capabilityToken?: string) => {
    const adminErr = requireAdmin();
    if (adminErr) return adminErr;
    const authErr = requireImportToken(capabilityToken);
    if (authErr) return authErr;
    try {
      return ipcOk(historianImportService.disableMappingTemplate(templateId));
    } catch (e) {
      return ipcErr('TEMPLATE_DELETE_FAILED', (e as Error).message);
    }
  });

  // ── 稳态窗 ────────────────────────────────────────────────────────────────

  ipcMain.handle('historian:detectWindows', async (_event, batchId: number, opts: SteadyWindowOptions | undefined, capabilityToken?: string, processScope?: string | null) => {
    const authErr = requireImportToken(capabilityToken);
    if (authErr) return authErr;
    const id = parseInt(String(batchId), 10);
    if (!id || id <= 0) return ipcErr('INVALID_PARAM', 'batchId 无效');
    try {
      productionBatchAccessService.assertImportBatch(_ctx.currentUser(), id);
      return ipcOk(await historianImportService.detectSteadyWindowsInBackground(id, opts, processScope ?? null));
    } catch (e) {
      return ipcErr('DETECT_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('historian:listWindows', (_event, batchId?: number, status?: string, processCode?: string | null) => {
    try {
      const id = batchId ? parseInt(String(batchId), 10) : undefined;
      if (id) productionBatchAccessService.assertImportBatch(_ctx.currentUser(), id);
      else if (_ctx.currentUser().role !== 'admin') {
        return ipcErr('ENTITY_ACCESS_DENIED', '操作员只能查看授权文件导入回执内的稳态窗');
      }
      return ipcOk(historianImportService.listWindows(
        id,
        status && typeof status === 'string' ? status : undefined,
        processCode && typeof processCode === 'string' ? processCode : undefined,
      ));
    } catch (e) {
      return ipcErr('LIST_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('historian:confirmWindows', async (_event, windowIds: number[], mode: 'ml_pool' | 'task' | 'file_task', extra: { labels?: Record<number, Record<string, number>>; operatorName?: string } | undefined, capabilityToken?: string) => {
    const authErr = requireImportToken(capabilityToken);
    if (authErr) return authErr;
    if (!Array.isArray(windowIds) || windowIds.length === 0) return ipcErr('INVALID_PARAM', 'windowIds 不能为空');
    if (mode !== 'ml_pool' && mode !== 'task' && mode !== 'file_task') return ipcErr('INVALID_PARAM', 'mode 必须是 ml_pool、task 或 file_task');
    try {
      const ids = windowIds.map(i => parseInt(String(i), 10)).filter(i => i > 0);
      productionBatchAccessService.assertSteadyWindows(_ctx.currentUser(), ids);
      if (mode === 'file_task') {
        const db = getDatabase();
        const processCodes = db.prepare(`SELECT DISTINCT w.process_code
          FROM steady_state_windows w WHERE w.window_id IN (${ids.map(() => '?').join(',')})`)
          .all(...ids) as Array<{ process_code: string | null }>;
        for (const row of processCodes) productionBatchAccessService.assertProcessScope(_ctx.currentUser(), row.process_code);
      }
      // P0-#2：归属服务端权威——注入当前用户 id/display_name（覆盖渲染进程传入）
      const cu = (() => { try { return _ctx.currentUser(); } catch { return null; } })();
      const extraAuth = { ...(extra || {}), operatorName: cu?.display_name || cu?.username || actorName(), operatorUserId: cu?.id ?? null };
      const res = await historianImportService.confirmWindows(ids, mode, extraAuth);
      auditRepository.writeAuditLog({
        action_code: 'HISTORIAN_WINDOW_CONFIRMED',
        action_target_type: 'steady_window',
        operator_name: cu?.display_name || cu?.username || actorName(),
        detail_json: JSON.stringify({ window_ids: ids, mode, confirmed: res.confirmed, task_ids: res.taskIds ?? null }),
      });
      return ipcOk(res);
    } catch (e) {
      return ipcErr('CONFIRM_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('historian:rejectWindow', (_event, windowId: number, capabilityToken?: string) => {
    const authErr = requireImportToken(capabilityToken);
    if (authErr) return authErr;
    const id = parseInt(String(windowId), 10);
    if (!id || id <= 0) return ipcErr('INVALID_PARAM', 'windowId 无效');
    try {
      productionBatchAccessService.assertSteadyWindows(_ctx.currentUser(), [id]);
      const ok = historianImportService.rejectWindow(id);
      return ok ? ipcOk({ windowId: id }) : ipcErr('NOT_FOUND', `稳态窗 #${id} 不存在或已处理`);
    } catch (e) {
      return ipcErr('REJECT_FAILED', (e as Error).message);
    }
  });

  // ── 数据浏览（读操作，免 token）─────────────────────────────────────────────
  // V6.8 RV2 补：原 `historian:queryTemporal` 已退役——任务回填改由
  // `process:backfillFromHistorian` 在服务端取样本、写值并挂血缘，渲染层不再需要读值出口。

  const HistorianFieldReadInput = z.object({
    processCode: z.string().trim().min(1).max(64),
    fieldCode: z.string().trim().min(1).max(128),
    fromIso: z.string().trim().min(1).max(64).optional(),
    toIso: z.string().trim().min(1).max(64).optional(),
    limit: z.number().int().min(1).max(50_000).optional(),
  });
  ipcMain.handle('historian:querySamples', (_event, input: unknown) => {
    const parsed = parseIpcInput(HistorianFieldReadInput, input);
    if (!parsed.ok) return parsed.result;
    try {
      productionBatchAccessService.assertProcessScope(_ctx.currentUser(), parsed.data.processCode);
      const { fieldCode, fromIso, toIso, limit, processCode } = parsed.data;
      return ipcOk(historianImportService.querySamples(fieldCode, fromIso, toIso, limit, processCode));
    } catch (e) {
      return ipcErr('QUERY_FAILED', (e as Error).message);
    }
  });

  const HistorianProcessReadInput = z.object({ processCode: z.string().trim().min(1).max(64) });
  ipcMain.handle('historian:listSampleFields', (_event, input: unknown) => {
    const parsed = parseIpcInput(HistorianProcessReadInput, input);
    if (!parsed.ok) return parsed.result;
    try {
      productionBatchAccessService.assertProcessScope(_ctx.currentUser(), parsed.data.processCode);
      return ipcOk(historianImportService.listSampleFields(parsed.data.processCode));
    } catch (e) {
      return ipcErr('LIST_FAILED', (e as Error).message);
    }
  });

  // ── H3 越限回放 ────────────────────────────────────────────────────────────

  const HistorianViolationReadInput = z.object({
    processCode: z.string().trim().min(1).max(64),
    batchId: z.number().int().positive().optional(),
    fromIso: z.string().trim().min(1).max(64).optional(),
    toIso: z.string().trim().min(1).max(64).optional(),
    fieldCodes: z.array(z.string().trim().min(1).max(128)).max(500).optional(),
    gapMins: z.number().finite().positive().max(1440).optional(),
  });
  ipcMain.handle('historian:replayViolations', (_event, input: unknown) => {
    const parsed = parseIpcInput(HistorianViolationReadInput, input);
    if (!parsed.ok) return parsed.result;
    try {
      productionBatchAccessService.assertProcessScope(_ctx.currentUser(), parsed.data.processCode);
      if (parsed.data.batchId != null) {
        productionBatchAccessService.assertImportBatch(_ctx.currentUser(), parsed.data.batchId);
        const batch = getDatabase().prepare('SELECT process_code FROM historian_import_batches WHERE batch_id=?').get(parsed.data.batchId) as
          { process_code: string | null } | undefined;
        if (!batch || batch.process_code !== parsed.data.processCode) return ipcErr('PROCESS_SCOPE_MISMATCH', '回执不属于所选工艺');
      }
      return ipcOk(historianImportService.replayViolations(parsed.data));
    } catch (e) {
      return ipcErr('REPLAY_FAILED', (e as Error).message);
    }
  });

  const ViolationTaskInput = z.object({
    task_name: z.string().trim().min(1).max(256),
    target_summary: z.string().max(100_000).optional(),
    process_code: z.string().trim().min(1).max(64),
  }).strict();
  /** 从已授权的工艺越限摘要创建复盘草稿。 */
  ipcMain.handle('historian:createViolationTask', (_event, params: unknown) => {
    const parsed = parseIpcInput(ViolationTaskInput, params);
    if (!parsed.ok) return parsed.result;
    try {
      _ctx.requireAuth();
      const user = _ctx.currentUser();
      productionBatchAccessService.assertProcessScope(user, parsed.data.process_code);
      const task = taskRepository.createTask({
        task_name: parsed.data.task_name,
        task_type: TaskType.REVIEW_DIAGNOSIS,
        task_source: TaskSource.MANUAL_CREATE,
        confidentiality_level: ConfidentialityLevel.SENSITIVE,
        target_summary: parsed.data.target_summary ?? '',
        constraint_summary: '',
        expert_note: '',
        creator_name: user.display_name || user.username,
        creator_user_id: user.id,
        process_code: parsed.data.process_code,
        forced_routing_policy: null,
      });
      return ipcOk(task);
    } catch (e) {
      const error = e as Error & { errorCode?: string };
      return ipcErr(error.errorCode ?? 'CREATE_TASK_FAILED', error.message);
    }
  });

  // ── P0-D3 多速率时滞对齐 ────────────────────────────────────────────────────

  // 预览配对（只读，无副作用）：返回 paired / unpaired 队列
  ipcMain.handle('historian:previewLabelPairing', async () => {
    try {
      return ipcOk(await historianImportService.pairLabelsWithFeatures({ commit: false }));
    } catch (e) {
      return ipcErr('PAIR_PREVIEW_FAILED', (e as Error).message);
    }
  });

  // 提交配对（写数据池 + label_pairings）：需 Capability Token（同历史导入写操作语义）
  const PairingSelection = z.array(z.object({ field_code: z.string().trim().min(1).max(128), sampled_at: z.string().min(1).max(64) }).strict()).min(1);
  ipcMain.handle('historian:commitLabelPairing', async (_event, capabilityToken?: string, selection?: unknown) => {
    const parsed = parseIpcInput(PairingSelection, selection);
    if (!parsed.ok) return parsed.result;
    const authErr = requireImportToken(capabilityToken);
    if (authErr) return authErr;
    try {
      // V6.7 J39：这条入口会开一张正式训练收据，**发起人必须是真人**。
      // 身份从主进程的 currentUser 取（渲染层自报不算数，与 confirmWindows 同规矩）；
      // 此前这里谁也没传，收据于是恒为「系统」+ created_by_user_id NULL，
      // 模型晋级的职责分离判据只好拿注册人顶替训练者。
      const cu = (() => { try { return _ctx.currentUser(); } catch { return null; } })();
      const res = await historianImportService.pairLabelsWithFeatures({
        commit: true, selected: parsed.data,
        actor: { userId: cu?.id ?? null, name: cu?.display_name || cu?.username || undefined },
      });
      auditRepository.writeAuditLog({
        action_code: 'HISTORIAN_LABELS_PAIRED',
        action_target_type: 'ml_pool',
        // J39：审计也不能再记「系统」——这条操作是有人点出来的。
        operator_name: (() => { try { const u = _ctx.currentUser(); return u.display_name || u.username; } catch { return '系统'; } })(),
        detail_json: JSON.stringify({ committed: res.committed, ml_total: res.mlTotal ?? null, unpaired: res.unpaired.length }),
      });
      return ipcOk(res);
    } catch (e) {
      return ipcErr('PAIR_COMMIT_FAILED', (e as Error).message);
    }
  });

  // 滞留时间估算（只读）：供字典 lag 输入旁一键填入
  ipcMain.handle('historian:estimateResidence', (_event, fieldCode: string, processCode?: string | null) => {
    if (!fieldCode || typeof fieldCode !== 'string') return ipcErr('INVALID_PARAM', 'fieldCode 不能为空');
    try {
      const scope = typeof processCode === 'string' && processCode.trim() ? processCode.trim() : undefined;
      return ipcOk(historianImportService.estimateResidenceTime(fieldCode, scope));
    } catch (e) {
      return ipcErr('ESTIMATE_FAILED', (e as Error).message);
    }
  });

  // G8 历史相似工况检索（只读，需 ML 在线做 MASS）
  const SimilarEpisodesInput = z.object({ processCode: z.string().trim().min(1).max(64), fieldCode: z.string().trim().min(1).max(128),
    tFrom: z.string().trim().min(1).max(64), tTo: z.string().trim().min(1).max(64), topK: z.number().int().min(1).max(10).optional() });
  ipcMain.handle('historian:findSimilarEpisodes', async (_event, input: unknown) => {
    const parsed = parseIpcInput(SimilarEpisodesInput, input);
    if (!parsed.ok) return parsed.result;
    try {
      productionBatchAccessService.assertProcessScope(_ctx.currentUser(), parsed.data.processCode);
      const k = parsed.data.topK ?? 3;
      return ipcOk(await historianImportService.findSimilarEpisodes(parsed.data.processCode, parsed.data.fieldCode, parsed.data.tFrom, parsed.data.tTo, k));
    } catch (e) {
      return ipcErr('SIMILAR_FAILED', (e as Error).message);
    }
  });
}
