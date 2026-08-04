import { makeLogger } from '../logger';
const log = makeLogger('IPC/System');
import { ipcMain, BrowserWindow, dialog } from 'electron';
import path from 'path';
import os from 'os';
import fs from 'fs';
import { IpcContext } from '../ipc-context';
import { settingsRepository } from '../../repositories/settings-repository';
import { backupService } from '../../services/backup-service';
import { archiveMaintenanceService } from '../../services/archive-maintenance-service';
import { offlineUpdateService } from '../../services/offline-update-service';
import { PRODUCT_VERSION_LABEL } from '../../shared/product-version';
import { auditRepository } from '../../repositories/audit-repository';
import { taskRepository } from '../../repositories/task-repository';
import { processRepository } from '../../repositories/process-repository';
import { capabilityManager, CapabilityError, CapabilityExpiredError } from '../ipc-capabilities';
import { consumeCapabilityOrErr } from '../ipc-capability-guard';
import { ipcErr, IPC_ERROR_CODES } from '../ipc-result';
import { ipcOk } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { z } from 'zod';
import { getDatabase } from '../database';
import { argon2id, argon2Verify } from 'hash-wasm';
import crypto from 'crypto';
import { reportRegistryService, ReportRegistration } from '../../services/report-registry-service';
import { reportEvidenceService } from '../../services/report-evidence-service';
import { getSharedUiPreference, setSharedUiPreference } from '../sandbox-mode';
import { safeXlsxIngestionService, xlsxRowsToRecords } from '../../services/safe-xlsx-ingestion-service';

/** R3：报告只接受本地静态标记；移除可执行/远程资源，隐藏窗口再由 CSP 与导航拦截双重约束。 */
function sanitizeReportHtml(raw: unknown): string {
  const html = String(raw || '');
  return html
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<iframe\b[\s\S]*?<\/iframe\s*>/gi, '')
    .replace(/<(?:base|link|meta|object|embed)\b[^>]*>/gi, '')
    .replace(/\son\w+\s*=\s*(['"]).*?\1/gi, '')
    .replace(/\son\w+\s*=\s*[^\s>]+/gi, '')
    .replace(/\s(?:src|href|srcset)\s*=\s*(['"])(?:https?:|file:|javascript:)[\s\S]*?\1/gi, '')
    .replace(/\s(?:src|href|srcset)\s*=\s*(?:https?:|file:|javascript:)[^\s>]*/gi, '');
}

/**
 * 报告导出窗口不会加载 renderer 的 styles.css。这里提供打印所需的最小、自包含样式，
 * 避免任务报告中的 CSS 变量失效，以及长表格在页边界被裁断。
 */
const REPORT_PRINT_STYLE = `<style>
  :root{
    --font-scale:1;--color-legacy-1a1a1a:#1a1a1a;--color-legacy-333:#333;
    --color-legacy-666:#666;--color-legacy-888:#888;--color-legacy-999:#999;
    --color-legacy-ccc:#ccc;--color-legacy-ddd:#ddd;--color-legacy-e0e0e0:#e0e0e0;
    --color-legacy-f5f5f5:#f5f5f5;--color-legacy-f8f8f8:#f8f8f8;
    --color-legacy-f9f9f9:#f9f9f9;--color-legacy-3498db:#3498db;
    --color-legacy-27ae60:#27ae60;--color-legacy-f39c12:#f39c12;
    --color-legacy-e74c3c:#e74c3c;--color-legacy-8b5cf6:#8b5cf6;
  }
  *{box-sizing:border-box}
  html,body{margin:0;padding:0;background:#fff;color:#1a2332;
    font-family:Arial,"Microsoft YaHei","Microsoft JhengHei",sans-serif;
    font-size:12px;line-height:1.55;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .report-toolbar{display:none!important}
  .report-content-wrap{position:relative!important;z-index:2!important;max-width:none!important;
    width:100%!important;margin:0!important;padding:0!important}
  .report-scroll{width:100%!important;max-width:none!important;overflow:visible!important}
  table{width:100%!important;max-width:100%!important;border-collapse:collapse!important;
    table-layout:auto;page-break-inside:auto;break-inside:auto}
  thead{display:table-header-group}tfoot{display:table-footer-group}
  tr{page-break-inside:avoid;break-inside:avoid}
  th,td{padding:6px 8px;vertical-align:top;white-space:normal!important;
    overflow:visible!important;overflow-wrap:anywhere;word-break:break-word}
  h1,h2,h3{page-break-after:avoid;break-after:avoid-page}
  .rec-card{page-break-inside:avoid;break-inside:avoid-page}
  img,svg,canvas{max-width:100%;height:auto}
  @page{size:A4}
</style>`;

export function buildControlledReportHtml(html: unknown): { html: string; safeHtml: string } {
  const safeHtml = sanitizeReportHtml(html);
  const csp = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; font-src data:; base-uri \'none\'; form-action \'none\'; frame-src \'none\';">';
  return {
    safeHtml,
    html: '<!doctype html><html><head><meta charset="utf-8">' + csp + REPORT_PRINT_STYLE +
      '</head><body>' + safeHtml + '</body></html>',
  };
}

export interface RenderReportPdfOptions {
  safeName: string;
  locale: 'zh' | 'en';
  words: { brand: string; report: string; confidential: string; generated: string; page: string };
}

/** 生产 IPC 与真实渲染测试共用同一条 Chromium HTML→PDF 路径。 */
export async function renderReportPdf(html: unknown, options: RenderReportPdfOptions): Promise<{ pdfData: Buffer; safeHtml: string }> {
  let reportWindow: BrowserWindow | null = null;
  try {
    reportWindow = new BrowserWindow({
      show: false,
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
    });
    const controlled = buildControlledReportHtml(html);
    reportWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const denyReportNavigation = (event: Electron.Event): void => event.preventDefault();
    reportWindow.webContents.on('will-navigate', denyReportNavigation);
    reportWindow.webContents.on('will-redirect', denyReportNavigation);
    // data: URL 在 Chromium 中有长度上限，大型任务/审计表会 ERR_FAILED。先加载空白页再
    // 通过隔离 world 写入受控 HTML，既绕过 URL 限制，也避免保密报告正文落到临时磁盘。
    await reportWindow.loadURL('about:blank');
    await reportWindow.webContents.executeJavaScript(
      `document.open();document.write(${JSON.stringify(controlled.html)});document.close();true`,
    );
    await reportWindow.webContents.executeJavaScript('document.fonts && document.fonts.ready ? document.fonts.ready.then(function(){return true}) : true');

    const genDate = new Date().toLocaleDateString(options.locale === 'en' ? 'en-CA' : 'zh-CN');
    const hdrFtrStyle = 'font-size:8px;width:100%;padding:0 14mm;color:#9aa3b2;display:flex;justify-content:space-between;align-items:center;';
    const headerTemplate =
      `<div style="${hdrFtrStyle}"><span>${options.words.brand} · ${options.words.report} · ${PRODUCT_VERSION_LABEL}</span><span>${options.safeName}</span></div>`;
    const footerTemplate =
      `<div style="${hdrFtrStyle}"><span>${options.words.confidential} · ${PRODUCT_VERSION_LABEL} · ${options.words.generated} ${genDate}</span>` +
      `<span>${options.words.page} <span class="pageNumber"></span> / <span class="totalPages"></span>${options.locale === 'en' ? '' : ' 页'}</span></div>`;
    const pdfData = await reportWindow.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      displayHeaderFooter: true,
      headerTemplate,
      footerTemplate,
      margins: { top: 0.65, bottom: 0.6, left: 0.5, right: 0.5 },
    });
    return { pdfData, safeHtml: controlled.safeHtml };
  } finally {
    if (reportWindow && !reportWindow.isDestroyed()) reportWindow.destroy();
  }
}

export function registerSystemHandlers(ctx: IpcContext): void {
  type ReportEntityId = number | string;
  type ReportAccessRoot = { rootKey: string; bindingKey: string };
  type CodedError = Error & { errorCode?: string };

  const reportError = (errorCode: string, message: string): CodedError =>
    Object.assign(new Error(message), { errorCode });

  const positiveReportId = (value: unknown, name: string): number => {
    const text = String(value ?? '').trim();
    if (!/^\d+$/.test(text)) throw reportError('ENTITY_NOT_FOUND', `${name} 对应实体不存在`);
    const id = parseInt(text, 10);
    if (!Number.isInteger(id) || id <= 0) throw reportError('ENTITY_NOT_FOUND', `${name} 对应实体不存在`);
    return id;
  };

  const reportEntityId = (entityType: string, value: unknown): ReportEntityId => {
    if (entityType === 'production_batch') {
      const id = typeof value === 'string' ? value.trim() : '';
      if (!id || id.length > 128) throw reportError('ENTITY_NOT_FOUND', '生产批次报告实体不存在');
      return id;
    }
    return positiveReportId(value, '报告');
  };

  /** 报告多态实体只按服务端可证明的 schema 关系解析，禁止信任 renderer 拼接的根 ID。 */
  const resolveReportEntity = (entityTypeRaw: unknown, entityIdRaw: unknown): ReportAccessRoot => {
    const entityType = String(entityTypeRaw || '').trim();
    const entityId = reportEntityId(entityType, entityIdRaw);
    const directKinds: Record<string, Parameters<IpcContext['assertEntityAccess']>[0]> = {
      task: 'task', analysis_task: 'task', recommendation: 'recommendation',
      decision_snapshot: 'decision_snapshot', external_call_audit: 'external_call_audit',
      project: 'project', scaleup_project: 'project', scaleup_run: 'scaleup_run',
      production_batch: 'production_batch',
    };
    const directKind = directKinds[entityType];
    if (directKind) {
      const access = ctx.assertEntityAccess(directKind, entityId, 'export');
      return { rootKey: `${access.root_kind}:${access.root_id}`, bindingKey: `${entityType}:${entityId}` };
    }

    const db = getDatabase();
    if (entityType === 'whatif_snapshot') {
      const row = db.prepare('SELECT task_id FROM whatif_runs WHERE id = ?').get(entityId) as { task_id: number } | undefined;
      if (!row) throw reportError('ENTITY_NOT_FOUND', '报告实体不存在');
      const access = ctx.assertEntityAccess('task', Number(row.task_id), 'export');
      return { rootKey: `${access.root_kind}:${access.root_id}`, bindingKey: `${entityType}:${entityId}` };
    }
    if (entityType === 'sop_document') {
      const row = db.prepare('SELECT golden_task_id FROM sop_documents WHERE id = ?').get(entityId) as { golden_task_id: number | null } | undefined;
      if (!row) throw reportError('ENTITY_NOT_FOUND', '报告实体不存在');
      if (row.golden_task_id == null) throw reportError('EVIDENCE_INCOMPLETE', 'SOP 未关联可验证的来源任务，已阻断报告登记');
      const access = ctx.assertEntityAccess('task', Number(row.golden_task_id), 'export');
      return { rootKey: `${access.root_kind}:${access.root_id}`, bindingKey: `${entityType}:${entityId}` };
    }
    throw reportError('EVIDENCE_INCOMPLETE', '不支持或无法证明的报告实体类型');
  };

  const resolveManifestRoot = (manifestIdRaw: unknown): { root: ReportAccessRoot; entityType: string; entityId: ReportEntityId } => {
    const manifestId = positiveReportId(manifestIdRaw, 'manifest');
    const row = getDatabase().prepare(
      'SELECT entity_type, entity_id, task_id FROM decision_run_manifests WHERE id = ?',
    ).get(manifestId) as { entity_type: string; entity_id: number; task_id: number | null } | undefined;
    if (!row) throw reportError('ENTITY_NOT_FOUND', '报告关联的 manifest 不存在');
    const root = resolveReportEntity(row.entity_type, row.entity_id);
    if (row.task_id != null) {
      const taskAccess = ctx.assertEntityAccess('task', Number(row.task_id), 'export');
      const taskRoot = `${taskAccess.root_kind}:${taskAccess.root_id}`;
      if (row.entity_type === 'whatif_snapshot' && root.rootKey !== taskRoot) {
        throw reportError('EVIDENCE_INCOMPLETE', 'manifest 的运行实体与任务根不一致');
      }
    }
    return { root, entityType: row.entity_type, entityId: Number(row.entity_id) };
  };

  const assertSameReportRoot = (
    left: { root: ReportAccessRoot; entityType: string; entityId: ReportEntityId },
    right: { root: ReportAccessRoot; entityType: string; entityId: ReportEntityId },
    name: string,
  ): void => {
    const sameBinding = left.entityType === right.entityType
      ? left.entityId === right.entityId
      : left.root.rootKey === right.root.rootKey;
    if (!sameBinding) throw reportError('ENTITY_ACCESS_DENIED', `${name} 与报告实体不属于同一访问根`);
  };

  const validateReportRegistration = (input: ReportRegistration | undefined, taskCode: string): ReportRegistration | undefined => {
    if (input == null) {
      // 兼容平台/审计等无业务实体的本地静态报告；若文件名恰为真实 task_code，
      // 必须由服务端反查并保护该任务，不能把 renderer 的 taskCode 当归属证明。
      const task = getDatabase().prepare('SELECT id FROM analysis_tasks WHERE task_code = ?').get(String(taskCode || '')) as { id: number } | undefined;
      if (task) ctx.assertEntityAccess('task', Number(task.id), 'export');
      return undefined;
    }
    const entityType = String(input.entity_type || '').trim();
    if (!entityType) throw reportError('EVIDENCE_INCOMPLETE', '报告登记缺少实体类型');
    const entityId = reportEntityId(entityType, input.entity_id);
    const entityRoot = resolveReportEntity(entityType, entityId);
    const current = { root: entityRoot, entityType, entityId };
    if (input.manifest_id != null) {
      assertSameReportRoot(current, resolveManifestRoot(input.manifest_id), 'manifest');
    }
    if (input.supersedes_report_id != null) {
      const reportId = positiveReportId(input.supersedes_report_id, '被替代报告');
      const old = getDatabase().prepare(
        'SELECT entity_type, entity_id, manifest_id FROM report_registry WHERE id = ?',
      ).get(reportId) as { entity_type: string; entity_id: number | string; manifest_id: number | null } | undefined;
      if (!old) throw reportError('ENTITY_NOT_FOUND', '被替代报告不存在');
      const oldRoot = resolveReportEntity(old.entity_type, old.entity_id);
      const previous = {
        root: oldRoot,
        entityType: old.entity_type,
        entityId: old.entity_type === 'production_batch' ? String(old.entity_id) : Number(old.entity_id),
      };
      assertSameReportRoot(current, previous, '被替代报告');
      if (old.manifest_id != null) assertSameReportRoot(previous, resolveManifestRoot(old.manifest_id), '历史报告 manifest');
    }
    return { ...input, entity_type: entityType, entity_id: entityId };
  };

  // ── 备份 IPC ──────────────────────────────────────────────────────────────

  ipcMain.handle('backup:create', async (_event, password: string, capabilityToken?: string) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr(IPC_ERROR_CODES.UNAUTHORIZED, (e as Error).message); }
    const actor = ctx.actor();
    const capErr = consumeCapabilityOrErr(capabilityToken, 'backup:create', { targetType: 'system', targetId: 0, operatorName: actor.name });
    if (capErr) return capErr;
    return backupService.createBackup(password, actor.name);
  });

  ipcMain.handle('backup:restore', async (event, password: string, capabilityToken?: string) => {
    // DR-10：IPC 窗口 ID 来源校验；操作者不再从渲染进程参数读取。
    if (ctx.mainWindowId !== null && (!event?.sender || event.sender.id !== ctx.mainWindowId)) {
      auditRepository.writeAuditLog({ action_code: 'IPC_UNAUTHORIZED_SENDER', action_target_type: 'system', action_target_id: 0, operator_name: '未知', detail_json: JSON.stringify({ op: 'backup:restore', senderId: event?.sender?.id, mainWindowId: ctx.mainWindowId }) });
      return ipcErr('IPC_UNAUTHORIZED_SENDER', '非法渲染进程来源，请求已拒绝');
    }
    try { ctx.requireAdmin(); } catch (e) { return ipcErr(IPC_ERROR_CODES.UNAUTHORIZED, (e as Error).message); }
    const actor = ctx.actor();
    const capErr = consumeCapabilityOrErr(capabilityToken, 'backup:restore', { targetType: 'system', targetId: 0, operatorName: actor.name });
    if (capErr) return capErr;
    if (!ctx.sensitiveIpcLimiter.tryRemoveTokens(1)) {
      auditRepository.writeAuditLog({ action_code: 'IPC_RATE_LIMIT_HIT', action_target_type: 'system', action_target_id: 0, operator_name: actor.name, detail_json: JSON.stringify({ op: 'backup:restore' }) });
      return ipcErr('IPC_RATE_LIMIT_EXCEEDED', '调用过于频繁，请稍后再试（每分钟最多 30 次）');
    }
    const effectivePwd = (password && password.length > 0) ? password : (backupService.getStoredPassword() || '');
    if (!effectivePwd) return ipcErr(IPC_ERROR_CODES.INVALID_PARAM, '未设置统一备份密码，请先设置备份密码或手动输入该备份的密码');
    return backupService.restoreBackup(effectivePwd, actor.name);
  });

  ipcMain.handle('backup:verify', (_event, filePath: string) => {
    return backupService.verifyBackupIntegrity(filePath);
  });

  // ── 问题#16：统一备份密码（创建/恢复/自动备份共用，safeStorage 加密存储）────────
  ipcMain.handle('backup:hasPassword', () => {
    return { ok: true, data: { hasPassword: backupService.hasStoredPassword() } };
  });

  ipcMain.handle('backup:setPassword', (_event, password: string, capabilityToken?: string) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr(IPC_ERROR_CODES.UNAUTHORIZED, (e as Error).message); }
    const actor = ctx.actor();
    const capErr = consumeCapabilityOrErr(capabilityToken, 'backup:setPassword', { targetType: 'system', targetId: 0, operatorName: actor.name });
    if (capErr) return capErr;
    const r = backupService.setStoredPassword(password, actor.name);
    if (!r.success) return ipcErr(IPC_ERROR_CODES.INVALID_PARAM, r.error || '保存失败');
    return { ok: true, data: { hasPassword: true } };
  });

  // 创建备份（使用已存储的统一密码，无需每次输入）
  ipcMain.handle('backup:createWithStored', async (_event, capabilityToken?: string) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr(IPC_ERROR_CODES.UNAUTHORIZED, (e as Error).message); }
    const actor = ctx.actor();
    const capErr = consumeCapabilityOrErr(capabilityToken, 'backup:createWithStored', { targetType: 'system', targetId: 0, operatorName: actor.name });
    if (capErr) return capErr;
    const password = backupService.getStoredPassword();
    if (!password) return ipcErr(IPC_ERROR_CODES.INVALID_PARAM, '尚未设置统一备份密码，请先在上方设置备份密码');
    return backupService.createBackup(password, actor.name);
  });

  ipcMain.handle('backup:listHistory', () => {
    return auditRepository.listBackupHistory();
  });

  // P2-T10：SQLite 冷热分离运维状态（只读，供系统设置页展示）
  ipcMain.handle('backup:getArchiveStatus', () => {
    return archiveMaintenanceService.getMaintenanceStatus();
  });

  // ── 任务数据 Excel 模板导出/导入 ──────────────────────────────────────────────

  ipcMain.handle('template:exportTaskData', async (_event, taskId: number) => {
    ctx.assertEntityAccess('task', taskId, 'export');
    ctx.requireAuth();
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const XLSX = require('xlsx') as typeof import('xlsx');
      const task = taskRepository.getTaskById(taskId);
      if (!task) return { ok: false, error: '任务不存在' };
      const detail = processRepository.getTaskDetail(taskId);
      if (!detail) return { ok: false, error: '无工艺数据' };

      // #31：未从工艺图谱导入任何结构前禁止导出模板（防止导出空/不准的模板）。
      // 服务端硬守卫，前端守卫不可被绕过。
      const hasImported =
        (detail.device_areas || []).length > 0 ||
        (detail.raw_materials || []).length > 0 ||
        (detail.process_metric_values || []).length > 0 ||
        (detail.stage_result_values || []).length > 0 ||
        (detail.product_result_values || []).length > 0;
      if (!hasImported) {
        return { ok: false, error: '任务尚未从工艺图谱导入数据，无法导出模板。请先从图谱导入装置结构与指标。' };
      }

      const stageMap = new Map<number, string>((detail.process_stages || []).map(s => [s.id, s.stage_name]));
      const unitMap  = new Map<number, string>((detail.process_units  || []).map(u => [u.id, u.unit_name]));
      const matMap   = new Map<number, string>((detail.raw_materials   || []).map(m => [m.id, m.material_type_name]));

      const wb = XLSX.utils.book_new();

      // Sheet 1: 工艺参数
      const s1: unknown[][] = [['id', 'field_code', '字段名', '设定值', '实测值', '单位', '所属阶段', '所属设备']];
      for (const m of (detail.process_metric_values || [])) {
        s1.push([m.id, m.field_code, m.field_name,
          m.setpoint_value ?? '', m.actual_value ?? '', m.unit ?? '',
          stageMap.get(m.task_process_stage_id) ?? '', unitMap.get(m.task_process_unit_id) ?? '']);
      }
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(s1), '工艺参数');

      // Sheet 2: 中间检测
      const s2: unknown[][] = [['id', 'result_code', '检测项名', '当前值', '目标值', '单位', '所属阶段']];
      for (const r of (detail.stage_result_values || [])) {
        s2.push([r.id, r.result_code, r.result_name,
          r.current_value_number ?? '', r.target_value_number ?? '', r.unit ?? '',
          stageMap.get(r.task_process_stage_id) ?? '']);
      }
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(s2), '中间检测');

      // Sheet 3: 产品指标
      const s3: unknown[][] = [['id', 'field_code', '指标名', '当前值', '目标值', '实际值', '单位']];
      for (const p of (detail.product_result_values || [])) {
        s3.push([p.id, p.field_code, p.field_name,
          p.current_value_number ?? '', p.target_value_number ?? '', p.actual_value_number ?? '', p.unit ?? '']);
      }
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(s3), '产品指标');

      // Sheet 4: 原料参数
      const s4: unknown[][] = [['id', 'field_code', '参数名', '数值', '单位', '原料名称']];
      for (const rm of (detail.raw_material_metrics || [])) {
        s4.push([rm.id, rm.field_code, rm.field_name,
          rm.value_number ?? '', rm.unit ?? '', matMap.get(rm.task_raw_material_id) ?? '']);
      }
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(s4), '原料参数');

      const safeName = (task.task_code || 'task').replace(/[^A-Za-z0-9_\u4e00-\u9fff\-]/g, '_');
      const { canceled, filePath } = await dialog.showSaveDialog({
        title: '导出任务数据模板',
        defaultPath: path.join(os.homedir(), 'Desktop', `${safeName}_数据模板.xlsx`),
        filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }],
      });
      if (canceled || !filePath) return { canceled: true };
      XLSX.writeFile(wb, filePath);
      return { ok: true, filePath };
    } catch (e: any) {
      log.error(`[template:exportTaskData]: ${(e as Error).message}`);
      return { ok: false, error: '导出失败，请检查磁盘空间或文件权限' };
    }
  });

  ipcMain.handle('template:importTaskData', async (_event, taskId: number) => {
    ctx.assertEntityAccess('task', taskId, 'write');
    ctx.requireAuth();
    try {
      if (!taskRepository.getTaskById(taskId)) return { ok: false, error: '任务不存在' };

      const { canceled, filePaths } = await dialog.showOpenDialog({
        title: '选择任务数据模板文件',
        filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }],
        properties: ['openFile'],
      });
      if (canceled || !filePaths.length) return { canceled: true };
      ctx.assertSafeFilePath(filePaths[0]);

      const workbook = await safeXlsxIngestionService.parseFile(filePaths[0], {
        sheetNames: ['工艺参数', '中间检测', '产品指标', '原料参数'],
        maxRows: 50_001,
        maxColumns: 64,
        maxCells: 500_000,
        maxCellChars: 4_096,
        maxTotalStringChars: 8 * 1024 * 1024,
        timeoutMs: 10_000,
      });
      const sheets = new Map(workbook.sheets.map(sheet => [sheet.name, sheet.rows] as const));
      const db = getDatabase();
      type ImportTable = 'task_process_metric_values' | 'task_stage_result_values' | 'task_product_result_values' | 'task_raw_material_metric_values';
      type PendingUpdate = { table: ImportTable; id: number; values: Record<string, number | null> };
      const pending: PendingUpdate[] = [];

      const toNum = (v: unknown): number | null => {
        if (v === null || v === undefined || v === '') return null;
        const n = parseFloat(String(v));
        return Number.isFinite(n) ? n : null;
      };
      const rowId = (value: unknown, sheetName: string): number | null => {
        if (value === null || value === undefined || value === '') return null;
        const text = String(value).trim();
        if (!/^\d+$/.test(text)) throw reportError('SCHEMA_VALIDATION_FAILED', `${sheetName} 包含非法行 id`);
        const id = parseInt(text, 10);
        if (!Number.isInteger(id) || id <= 0) throw reportError('SCHEMA_VALIDATION_FAILED', `${sheetName} 包含非法行 id`);
        return id;
      };
      const stageUpdate = (table: ImportTable, id: number, values: Record<string, number | null>): void => {
        if (Object.keys(values).length === 0) return;
        const found = db.prepare(`SELECT task_id FROM ${table} WHERE id = ?`).get(id) as { task_id: number } | undefined;
        if (!found) throw reportError('ENTITY_NOT_FOUND', '模板包含不存在的任务数据行');
        if (Number(found.task_id) !== taskId) throw reportError('ENTITY_ACCESS_DENIED', '模板包含无权修改的任务数据行');
        pending.push({ table, id, values });
      };

      // Sheet 1: 工艺参数 → setpoint_value / actual_value
      const ws1 = sheets.get('工艺参数');
      if (ws1) {
        const rows = xlsxRowsToRecords(ws1);
        for (const row of rows) {
          const id = rowId(row['id'], '工艺参数');
          if (id == null) continue;
          const upd: Record<string, number | null> = {};
          const sv = toNum(row['设定值']); if (sv !== null) upd.setpoint_value = sv;
          const av = toNum(row['实测值']); if (av !== null) upd.actual_value = av;
          stageUpdate('task_process_metric_values', id, upd);
        }
      }

      // Sheet 2: 中间检测 → current_value_number / target_value_number
      const ws2 = sheets.get('中间检测');
      if (ws2) {
        const rows = xlsxRowsToRecords(ws2);
        for (const row of rows) {
          const id = rowId(row['id'], '中间检测');
          if (id == null) continue;
          const upd: Record<string, number | null> = {};
          const cv = toNum(row['当前值']); if (cv !== null) upd.current_value_number = cv;
          const tv = toNum(row['目标值']); if (tv !== null) upd.target_value_number = tv;
          stageUpdate('task_stage_result_values', id, upd);
        }
      }

      // Sheet 3: 产品指标 → current/target/actual _value_number
      const ws3 = sheets.get('产品指标');
      if (ws3) {
        const rows = xlsxRowsToRecords(ws3);
        for (const row of rows) {
          const id = rowId(row['id'], '产品指标');
          if (id == null) continue;
          const upd: Record<string, number | null> = {};
          const cv = toNum(row['当前值']); if (cv !== null) upd.current_value_number = cv;
          const tv = toNum(row['目标值']); if (tv !== null) upd.target_value_number = tv;
          const av = toNum(row['实际值']); if (av !== null) upd.actual_value_number = av;
          stageUpdate('task_product_result_values', id, upd);
        }
      }

      // Sheet 4: 原料参数 → value_number
      const ws4 = sheets.get('原料参数');
      if (ws4) {
        const rows = xlsxRowsToRecords(ws4);
        for (const row of rows) {
          const id = rowId(row['id'], '原料参数');
          if (id == null) continue;
          const vn = toNum(row['数值']);
          if (vn !== null) stageUpdate('task_raw_material_metric_values', id, { value_number: vn });
        }
      }

      // 全文件先验证归属，再在单事务执行；任一越权/不存在/并发变化均不得部分写入。
      db.transaction(() => {
        for (const item of pending) {
          const fields = Object.keys(item.values);
          const values = fields.map((field) => item.values[field]);
          const result = db.prepare(
            `UPDATE ${item.table} SET ${fields.map((field) => `${field} = ?`).join(', ')} WHERE id = ? AND task_id = ?`,
          ).run(...values, item.id, taskId);
          if (result.changes !== 1) throw reportError('STATE_CONFLICT', '任务数据行已被并发修改');
        }
      })();
      const count = (table: ImportTable): number => pending.filter((item) => item.table === table).length;
      const metricCount = count('task_process_metric_values');
      const stageResultCount = count('task_stage_result_values');
      const productCount = count('task_product_result_values');
      const rawCount = count('task_raw_material_metric_values');
      const total = metricCount + stageResultCount + productCount + rawCount;
      return {
        ok: true,
        summary: `工艺参数 ${metricCount} 条，中间检测 ${stageResultCount} 条，产品指标 ${productCount} 条，原料参数 ${rawCount} 条（共 ${total} 条）`,
      };
    } catch (e: any) {
      if ((e as CodedError).errorCode) throw e;
      log.error(`[template:importTaskData]: ${(e as Error).message}`);
      return { ok: false, error: '导入失败，请检查文件格式是否正确' };
    }
  });

  // ── 报告导出 IPC ──────────────────────────────────────────────────────────

  const reportLang = (html: string, lang?: unknown): 'zh' | 'en' => lang === 'en' || (!lang && /<html[^>]+lang=["']en["']/i.test(html || '')) ? 'en' : 'zh';
  const reportText = (lang: 'zh' | 'en') => lang === 'en'
    ? { brand: 'Cogni-G', report: 'Intelligent Analysis Report', confidential: 'Local Confidential', generated: 'Generated', page: 'Page', pdfFail: 'PDF export failed. Check disk space or file permissions.', docFail: 'Word export failed. Check disk space or file permissions.' }
    : { brand: '工智策', report: '智能分析报告', confidential: '本地保密', generated: '生成于', page: '第', pdfFail: 'PDF 导出失败，请检查磁盘空间或文件权限', docFail: 'Word 导出失败，请检查磁盘空间或文件权限' };

  const appendFormalEvidence = (html: string, registration: ReportRegistration | undefined, locale: 'zh' | 'en'): { html: string; metadata: Record<string, unknown> } => {
    if (!registration || registration.entity_type !== 'task' || registration.entity_id == null) return { html, metadata: {} };
    const appendix = reportEvidenceService.buildTaskAppendix(Number(registration.entity_id), locale);
    return { html: html + appendix.html, metadata: { report_evidence_sha256: appendix.evidence_sha256, evidence_schema: 'gongzhice-report-evidence-v1' } };
  };

  ipcMain.handle('report:pickAndVerify', async (_event, raw: unknown) => {
    ctx.requireAuth();
    const parsed = parseIpcInput(z.object({ lang: z.enum(['zh', 'en']).optional() }).strict(), raw ?? {}); if (!parsed.ok) return parsed.result;
    try {
      const selected = await dialog.showOpenDialog({ title: parsed.data.lang === 'en' ? 'Select a report file to verify' : '选择要验证的报告文件', properties: ['openFile'], filters: [{ name: 'Reports', extensions: ['pdf', 'doc'] }] });
      if (selected.canceled || !selected.filePaths[0]) return ipcOk({ canceled: true });
      const filePath = selected.filePaths[0];
      const verification = reportRegistryService.verifyArtifact(fs.readFileSync(filePath));
      const matched = verification.report as { entity_type?: unknown; entity_id?: unknown } | null;
      if (verification.registered && matched && String(matched.entity_type || '') !== 'system_report') {
        try { resolveReportEntity(matched.entity_type, matched.entity_id); }
        catch { return ipcErr('REPORT_VERIFY_FORBIDDEN', '无权验证该报告登记'); }
      }
      return ipcOk({ filePath, ...verification });
    } catch (e) { return ipcErr('REPORT_VERIFY_FAILED', (e as Error).message); }
  });

  ipcMain.handle('report:exportPdf', async (_event, html: string, taskCode: string, registration?: ReportRegistration, lang?: unknown) => {
    ctx.requireAuth();
    const locale = reportLang(html, lang); const words = reportText(locale);
    const validatedRegistration = validateReportRegistration(registration, taskCode);
    try {
      const safeName = (taskCode || 'report').replace(/[^A-Za-z0-9_\u4e00-\u9fff\-]/g, '_');
      const { canceled, filePath } = await dialog.showSaveDialog({
        title: 'Export Analysis Report (PDF)',
        defaultPath: path.join(os.homedir(), 'Desktop', `${safeName}_report.pdf`),
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
      });
      if (canceled || !filePath) return { canceled: true };
      const formal = appendFormalEvidence(html, validatedRegistration, locale);
      const rendered = await renderReportPdf(formal.html, { safeName, locale, words });
      fs.writeFileSync(filePath, rendered.pdfData);
      const user = ctx.currentUser();
      const reportId = reportRegistryService.register(rendered.safeHtml, 'pdf', { userId: user.id, name: user.display_name || user.username }, validatedRegistration ? { ...validatedRegistration, metadata: { ...(validatedRegistration.metadata || {}), ...formal.metadata } } : undefined);
      const artifactSha256 = reportRegistryService.recordArtifact(reportId, rendered.pdfData);
      return { ok: true, filePath, reportId, artifactSha256 };
    } catch (e: any) {
      log.error(`[report:exportPdf]: ${(e as Error).message}`);
      return { ok: false, errorCode: 'REPORT_EXPORT_PDF_FAILED', messageCode: 'REPORT_EXPORT_PDF_FAILED', error: words.pdfFail };
    }
  });

  ipcMain.handle('report:exportDoc', async (_event, html: string, taskCode: string, registration?: ReportRegistration, lang?: unknown) => {
    ctx.requireAuth();
    const locale = reportLang(html, lang); const words = reportText(locale);
    const validatedRegistration = validateReportRegistration(registration, taskCode);
    try {
      const safeName = (taskCode || 'report').replace(/[^A-Za-z0-9_\u4e00-\u9fff\-]/g, '_');
      const { canceled, filePath } = await dialog.showSaveDialog({
        title: 'Export Analysis Report (Word)',
        defaultPath: path.join(os.homedir(), 'Desktop', `${safeName}_report.doc`),
        filters: [{ name: 'Word Document', extensions: ['doc'] }],
      });
      if (canceled || !filePath) return { canceled: true };
      // S3 报告精装：HTML-in-Word（Word/WPS 直接打开）。@page 设页边距 + 页眉页脚（mso 域），
      // 表格发丝线（0.5pt 淡灰）、字体统一（正文宋体 / 标题黑体 / 数字等宽）、表头浅底，对外门面专业一致。
      const genDate = new Date().toLocaleDateString(locale === 'en' ? 'en-CA' : 'zh-CN');
      const formal = appendFormalEvidence(html, validatedRegistration, locale);
      const safeHtml = sanitizeReportHtml(formal.html);
      const docHtml = `<!DOCTYPE html><html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word"><head><meta charset="utf-8">
<style>
@page{size:A4;margin:2cm 2cm 2cm 2cm;mso-header-margin:1cm;mso-footer-margin:1cm;
  mso-header:h1;mso-footer:f1;}
div.Section1{page:Section1;}
body{font-family:${locale === 'en' ? 'Arial,"Segoe UI",sans-serif' : 'SimSun,"宋体",serif'};font-size:12pt;line-height:1.6;color:#1a2332;}
h1,h2,h3{font-family:${locale === 'en' ? 'Arial,"Segoe UI",sans-serif' : 'SimHei,"黑体",sans-serif'};color:#1a2332;}
h1{font-size:18pt;} h2{font-size:14pt;} h3{font-size:12pt;}
table{border-collapse:collapse;width:100%;margin:8pt 0;}
td,th{border:0.5pt solid #c8d0db;padding:4px 8px;font-size:10.5pt;}
th{background:#f2f5f9;font-weight:bold;text-align:left;}
.num,.mono{font-family:"Consolas","Courier New",monospace;}
</style></head><body><div class="Section1">${safeHtml}
<div style="mso-element:header" id="h1"><p style="font-size:8pt;color:#9aa3b2">${words.brand} · ${words.report} · ${PRODUCT_VERSION_LABEL}</p></div>
<div style="mso-element:footer" id="f1"><p style="font-size:8pt;color:#9aa3b2">${words.confidential} · ${PRODUCT_VERSION_LABEL} · ${words.generated} ${genDate} · ${words.page} <span style="mso-field-code:PAGE"></span>${locale === 'en' ? '' : ' 页'}</p></div>
</div></body></html>`;
      const docBytes = Buffer.from(docHtml, 'utf8');
      fs.writeFileSync(filePath, docBytes);
      const user = ctx.currentUser();
      const reportId = reportRegistryService.register(safeHtml, 'doc', { userId: user.id, name: user.display_name || user.username }, validatedRegistration ? { ...validatedRegistration, metadata: { ...(validatedRegistration.metadata || {}), ...formal.metadata } } : undefined);
      const artifactSha256 = reportRegistryService.recordArtifact(reportId, docBytes);
      return { ok: true, filePath, reportId, artifactSha256 };
    } catch (e: any) {
      log.error(`[report:exportDoc]: ${(e as Error).message}`);
      return { ok: false, errorCode: 'REPORT_EXPORT_DOC_FAILED', messageCode: 'REPORT_EXPORT_DOC_FAILED', error: words.docFail };
    }
  });

  // ── 离线更新 IPC ──────────────────────────────────────────────────────────

  ipcMain.handle('update:getVersion', () => {
    return offlineUpdateService.getCurrentVersion();
  });

  ipcMain.handle('update:getDisplayVersion', () => {
    return offlineUpdateService.getDisplayVersion();
  });

  ipcMain.handle('update:verify', (_event, filePath: string) => {
    return offlineUpdateService.verifyUpdatePackage(filePath);
  });

  ipcMain.handle('update:apply', async (_event, filePath: string, operatorName?: string) => {
    return offlineUpdateService.applyUpdate(filePath, operatorName);
  });

  ipcMain.handle('update:rollback', (_event, targetVersion?: string) => {
    return offlineUpdateService.rollback(targetVersion);
  });

  ipcMain.handle('update:listHistory', () => {
    return offlineUpdateService.listHistory();
  });

  // ── 设置 IPC ──────────────────────────────────────────────────────────────

  ipcMain.handle('setting:get', (_event, key: string) => {
    if (key === 'theme') {
      const shared = getSharedUiPreference('theme');
      if (shared) return shared;
      const legacy = settingsRepository.get(key);
      if (legacy && ['dark', 'light', 'system'].includes(legacy)) setSharedUiPreference('theme', legacy);
      return legacy;
    }
    return settingsRepository.get(key);
  });

  ipcMain.handle('setting:getAll', () => {
    const settings = settingsRepository.getAll();
    const sharedTheme = getSharedUiPreference('theme');
    if (sharedTheme) settings.theme = sharedTheme;
    else if (settings.theme && ['dark', 'light', 'system'].includes(settings.theme)) setSharedUiPreference('theme', settings.theme);
    return settings;
  });

  ipcMain.handle('setting:set', (_event, key: string, value: string) => {
    ctx.assertNonEmptyString(key, 'key');
    ctx.assertString(value, 'value');
    if (key.length > 128) throw new Error('设置键名过长');
    if (value.length > 65536) throw new Error('设置值过长');
    if (key === 'theme') setSharedUiPreference('theme', value);
    settingsRepository.set(key, value);
    return true;
  });

  ipcMain.handle('setting:setMultiple', (_event, settings: Record<string, string>, capabilityToken?: string) => {
    ctx.requireAuth();
    const capErr = consumeCapabilityOrErr(capabilityToken, 'setting.setMultiple', { targetType: 'system', targetId: 0 });
    if (capErr) return capErr;
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('settings 必须是对象');
    for (const [k, v] of Object.entries(settings)) {
      ctx.assertNonEmptyString(k, '设置键名');
      ctx.assertString(v, `设置值[${k}]`);
    }
    settingsRepository.setMultiple(settings);
    return true;
  });

  // 选择目录（备份中心"浏览"按钮等使用）；返回目录绝对路径或 null
  ipcMain.handle('setting:selectDirectory', async () => {
    const win = BrowserWindow.getFocusedWindow();
    if (!win) return null;
    const result = await dialog.showOpenDialog(win, {
      title: '选择目录',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  // ── 超级开发者密码 + 一键清库 IPC ────────────────────────────────────────

  // 查询超级密码是否已设置
  ipcMain.handle('setting:getSuperDevPasswordStatus', () => {
    ctx.requireAuth();
    const hash = settingsRepository.get('super_dev_password_hash');
    return { isSet: !!hash };
  });

  // 设置/更改超级密码（需要 Capability Token + 当前登录密码）
  ipcMain.handle('setting:setSuperDevPassword', async (_event, params: {
    newPassword: string;
    currentPassword: string;
    capabilityToken: string;
  }) => {
    ctx.requireAuth();
    const capErr1 = consumeCapabilityOrErr(params.capabilityToken, 'setting.setSuperDevPassword', { targetType: 'system' });
    if (capErr1) return capErr1;

    if (!params.newPassword || params.newPassword.length < 8)
      return ipcErr('INVALID_PARAMS', '超级密码不得少于 8 位');

    // 用当前登录用户密码二次验证
    const { argon2Verify: av2 } = await import('hash-wasm');
    const { userRepository } = await import('../../repositories/user-repository');
    const { getCurrentUser } = await import('../ipc-context');
    const user = getCurrentUser();
    if (!user) return ipcErr('NOT_AUTHENTICATED', '请先登录');
    const dbUser = userRepository.findByUsername(user.username);
    if (!dbUser) return ipcErr('NOT_AUTHENTICATED', '用户不存在');
    const pwOk = await av2({ password: params.currentPassword, hash: dbUser.password_hash });
    if (!pwOk) return ipcErr('INVALID_PASSWORD', '当前登录密码错误');

    const salt = crypto.randomBytes(16);
    const hash = await argon2id({ password: params.newPassword, salt, parallelism: 1, iterations: 3, memorySize: 65536, hashLength: 32, outputType: 'encoded' });
    settingsRepository.set('super_dev_password_hash', hash);
    auditRepository.writeAuditLog({ action_code: 'SUPER_DEV_PASSWORD_SET', action_target_type: 'system', action_target_id: 0, operator_name: user.username, detail_json: JSON.stringify({ op: 'setSuperDevPassword' }) });
    return { ok: true };
  });

  // 一键清库（需要超级密码 + Capability Token；自动先备份再清）
  ipcMain.handle('setting:clearDatabase', async (_event, params: {
    superPassword: string;
    sections: string[];
    capabilityToken: string;
  }) => {
    ctx.requireAuth();
    const capErr2 = consumeCapabilityOrErr(params.capabilityToken, 'setting.clearDatabase', { targetType: 'system' });
    if (capErr2) return capErr2;

    const hash = settingsRepository.get('super_dev_password_hash');
    if (!hash) return ipcErr('SUPER_PASSWORD_NOT_SET', '超级密码尚未设置，请先在「危险操作」页面配置');
    const pwOk = await argon2Verify({ password: params.superPassword, hash });
    if (!pwOk) return ipcErr('INVALID_PASSWORD', '超级密码错误');

    const allowedSections = ['analysis_tasks', 'ml_training', 'corpus', 'prompt_templates',
      'knowledge_docs', 'desens_rules', 'expert_rules', 'case_reviews',
      'feedback', 'audit_logs', 'backup_history'];
    const sections = (params.sections || []).filter((s: string) => allowedSections.includes(s));
    if (sections.length === 0) return ipcErr('INVALID_PARAMS', '未选择任何清除项');

    const { getCurrentUser } = await import('../ipc-context');
    const user = getCurrentUser();
    const opName = user?.username || 'unknown';

    // 自动备份（跳过备份密码：使用内置操作者备份）
    try { await backupService.createBackup('', opName + '_cleardb_autobackup'); } catch { /* 不阻断 */ }

    const db = getDatabase();
    const sectionTableMap: Record<string, string[]> = {
      // 任务主表必须最后删除；列表按外键叶子→父表排列，覆盖当前 schema 的任务派生数据。
      analysis_tasks: [
        'task_raw_material_metric_values', 'task_process_metric_values', 'task_stage_result_values',
        'execution_feedbacks', 'recommendations', 'task_raw_materials', 'task_process_units',
        'task_process_stages', 'task_device_areas', 'task_product_result_values', 'task_process_events',
        'process_events', 'task_data_quality_flags', 'task_field_mappings', 'ml_prediction_results',
        'rule_check_logs', 'task_model_results', 'task_model_arbitration', 'task_export_logs',
        'external_call_audits', 'outbound_security_audits', 'decision_snapshots', 'restore_audit_logs',
        'prompt_template_usages', 'dimensionless_refs',
        'ai_inference_lineage', 'distillation_corpus', 'econ_calc_snapshots', 'golden_batches',
        'case_reviews', 'batch_genealogy', 'task_similarity_cache', 'analysis_tasks_archive', 'analysis_tasks'
      ],
      // P1-02 修复：ML 训练样本池/模型是 Python 文件持久化（ml/models/<process_code>/），不在 SQLite。
      //   SQLite 端仅 ml_prediction_results（预测缓存）。真实文件池由下方 clearMLData(pc) 逐工艺清。
      //   原映射含 ml_training_pool/ml_training_jobs/ml_models 三张不存在的表（DELETE 静默失败），
      //   导致勾选「清除 ML 训练数据」时真实训练池纹丝不动——故移除死表名。
      ml_training:      ['ml_prediction_results'],
      corpus:           ['distillation_corpus'],
      prompt_templates: ['prompt_template_versions', 'prompt_template_usages', 'prompt_templates'],
      knowledge_docs:   ['local_knowledge_docs'],
      desens_rules:     ['desensitization_rules', 'strategy_template_activations', 'desensitization_strategy_templates'],
      expert_rules:     ['expert_experiences', 'constraint_rules'],
      case_reviews:     ['case_reviews'],
      feedback:         ['execution_feedbacks', 'recommendations'],
      // QW1：主审计链表 audit_logs **不在清除列表内**——它是仅追加哈希链（v45 触发器 DB 层强制），
      //   删任意一行都会让 verifyChain 永久报断裂。此处只清三张非链审计表；主链的体量治理走
      //   归档路径（archive-maintenance-service：先写 audit_archive_anchors 锚点再删，链可续接）。
      audit_logs:       ['external_call_audits', 'outbound_security_audits', 'restore_audit_logs'],
      // 备份历史实际存于 audit_logs.detail_json；不删除磁盘备份文件。
      backup_history:   [],
    };

    const cleared: string[] = [];
    const auditChainNotices: string[] = [];
    const tableExists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?");
    const clearSelected = db.transaction(() => {
      for (const section of sections) {
        const tables = sectionTableMap[section] || [];
        for (const tbl of tables) {
          if (!tableExists.get(tbl)) continue; // 兼容旧版本库中尚不存在的可选表
          db.prepare(`DELETE FROM ${tbl}`).run();
          cleared.push(tbl);
        }
        if (section === 'audit_logs') {
          auditChainNotices.push('主审计日志为仅追加哈希链，未删除；已清除外发调用/外发安全/还原审计三类记录');
        }
      }
    });
    clearSelected();

    // QW1：「清除备份历史」改为仅追加实现——追加一条清除标记（后续列表按标记时间过滤），
    //   绝不再从 audit_logs 中间挖行（那会让 verifyChain 永久断裂）。故置于清除事务之外。
    if (sections.includes('backup_history')) {
      const { cleared_before } = auditRepository.clearBackupHistory(opName);
      cleared.push('backup_history:marker@' + cleared_before);
      auditChainNotices.push('备份历史已按仅追加方式清除（审计链未被删改，历史记录不再展示）');
    }

    // P1-02 修复：勾选「清除 ML 训练数据」时，逐工艺清真实 Python 文件池（data_pool.json + 模型 + OOD/MSPC/快照）。
    //   ML 服务离线时非阻断（与自动备份同语义），cleared 标记 ml_pool:<pc> 便于审计与前端提示。
    let mlPoolWarning: string | null = null;
    if (sections.includes('ml_training')) {
      try {
        const { mlBridgeService } = require('../../services/ml-bridge-service') as typeof import('../../services/ml-bridge-service');
        const { graphRepository } = require('../../repositories/graph-repository') as typeof import('../../repositories/graph-repository');
        // 所有已定义工艺 + 默认工艺（needle_coke）各清一次；去重防漏。
        const procs = new Set<string>(['needle_coke']);
        try { for (const p of graphRepository.listProcesses()) if (p.process_code) procs.add(p.process_code); } catch { /* 无工艺表则仅清默认 */ }
        let anyOk = false;
        for (const pc of procs) {
          const r = await mlBridgeService.clearMLData(pc);
          if (r && r.ok) { cleared.push(`ml_pool:${pc}`); anyOk = true; }
        }
        if (!anyOk) mlPoolWarning = 'ML 服务离线，训练样本文件池未清除，请启动 ML 服务后重试';
      } catch (e) {
        mlPoolWarning = `ML 训练文件池清除失败（${(e as Error).message}），SQLite 预测缓存已清`;
      }
    }

    auditRepository.writeAuditLog({ action_code: 'DATABASE_CLEARED', action_target_type: 'system', action_target_id: 0, operator_name: opName, detail_json: JSON.stringify({ sections, cleared, mlPoolWarning }) });
    return { ok: true, sections, cleared, mlPoolWarning, auditChainNotice: auditChainNotices.join('；') || null };
  });
}
