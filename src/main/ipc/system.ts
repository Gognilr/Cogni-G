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
import { getDatabase } from '../database';
import { argon2id, argon2Verify } from 'hash-wasm';
import crypto from 'crypto';
import { reportRegistryService, ReportRegistration } from '../../services/report-registry-service';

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

export function registerSystemHandlers(ctx: IpcContext): void {

  // ── 备份 IPC ──────────────────────────────────────────────────────────────

  ipcMain.handle('backup:create', async (_event, password: string, operatorName: string) => {
    ctx.requireAuth();
    return backupService.createBackup(password, operatorName);
  });

  ipcMain.handle('backup:restore', async (event, password: string, operatorName: string, capabilityToken?: string) => {
    // DR-10：IPC 窗口 ID 来源校验
    if (ctx.mainWindowId !== null && event.sender.id !== ctx.mainWindowId) {
      auditRepository.writeAuditLog({ action_code: 'IPC_UNAUTHORIZED_SENDER', action_target_type: 'system', action_target_id: 0, operator_name: operatorName || '未知', detail_json: JSON.stringify({ op: 'backup:restore', senderId: event.sender.id, mainWindowId: ctx.mainWindowId }) });
      return ipcErr('IPC_UNAUTHORIZED_SENDER', '非法渲染进程来源，请求已拒绝');
    }
    ctx.requireAuth();
    // T4 Capability 强制验证（B-4：统一守卫）
    const capErr = consumeCapabilityOrErr(capabilityToken, 'backup:restore', { targetType: 'system', targetId: 0, operatorName });
    if (capErr) return capErr;
    // DR-4：令牌桶限流
    if (!ctx.sensitiveIpcLimiter.tryRemoveTokens(1)) {
      auditRepository.writeAuditLog({ action_code: 'IPC_RATE_LIMIT_HIT', action_target_type: 'system', action_target_id: 0, operator_name: operatorName || '未知', detail_json: JSON.stringify({ op: 'backup:restore' }) });
      return ipcErr('IPC_RATE_LIMIT_EXCEEDED', '调用过于频繁，请稍后再试（每分钟最多 30 次）');
    }
    // 问题#16：未显式传密码时回退到已存储的统一备份密码
    const effectivePwd = (password && password.length > 0) ? password : (backupService.getStoredPassword() || '');
    if (!effectivePwd) return ipcErr(IPC_ERROR_CODES.INVALID_PARAM, '未设置统一备份密码，请先设置备份密码或手动输入该备份的密码');
    return backupService.restoreBackup(effectivePwd, operatorName);
  });

  ipcMain.handle('backup:verify', (_event, filePath: string) => {
    return backupService.verifyBackupIntegrity(filePath);
  });

  // ── 问题#16：统一备份密码（创建/恢复/自动备份共用，safeStorage 加密存储）────────
  ipcMain.handle('backup:hasPassword', () => {
    return { ok: true, data: { hasPassword: backupService.hasStoredPassword() } };
  });

  ipcMain.handle('backup:setPassword', (_event, password: string) => {
    ctx.requireAuth();
    const r = backupService.setStoredPassword(password);
    if (!r.success) return ipcErr(IPC_ERROR_CODES.INVALID_PARAM, r.error || '保存失败');
    return { ok: true, data: { hasPassword: true } };
  });

  // 创建备份（使用已存储的统一密码，无需每次输入）
  ipcMain.handle('backup:createWithStored', async (_event, operatorName: string) => {
    ctx.requireAuth();
    const password = backupService.getStoredPassword();
    if (!password) return ipcErr(IPC_ERROR_CODES.INVALID_PARAM, '尚未设置统一备份密码，请先在上方设置备份密码');
    return backupService.createBackup(password, operatorName);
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
    ctx.requireAuth();
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const XLSX = require('xlsx') as typeof import('xlsx');
      if (!taskRepository.getTaskById(taskId)) return { ok: false, error: '任务不存在' };

      const { canceled, filePaths } = await dialog.showOpenDialog({
        title: '选择任务数据模板文件',
        filters: [{ name: 'Excel 工作簿', extensions: ['xlsx', 'xls'] }],
        properties: ['openFile'],
      });
      if (canceled || !filePaths.length) return { canceled: true };
      ctx.assertSafeFilePath(filePaths[0]);

      const wb = XLSX.readFile(filePaths[0]);
      let metricCount = 0, stageResultCount = 0, productCount = 0, rawCount = 0;

      const toNum = (v: unknown): number | null => {
        if (v === null || v === undefined || v === '') return null;
        const n = Number(v);
        return Number.isFinite(n) ? n : null;
      };

      // Sheet 1: 工艺参数 → setpoint_value / actual_value
      const ws1 = wb.Sheets['工艺参数'];
      if (ws1) {
        const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws1, { defval: '' });
        for (const row of rows) {
          const id = Number(row['id']);
          if (!Number.isInteger(id) || id <= 0) continue;
          const upd: Record<string, number | null> = {};
          const sv = toNum(row['设定值']); if (sv !== null) upd.setpoint_value = sv;
          const av = toNum(row['实测值']); if (av !== null) upd.actual_value = av;
          if (Object.keys(upd).length) { processRepository.updateTaskProcessMetricValue(id, upd); metricCount++; }
        }
      }

      // Sheet 2: 中间检测 → current_value_number / target_value_number
      const ws2 = wb.Sheets['中间检测'];
      if (ws2) {
        const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws2, { defval: '' });
        for (const row of rows) {
          const id = Number(row['id']);
          if (!Number.isInteger(id) || id <= 0) continue;
          const upd: Record<string, number | null> = {};
          const cv = toNum(row['当前值']); if (cv !== null) upd.current_value_number = cv;
          const tv = toNum(row['目标值']); if (tv !== null) upd.target_value_number = tv;
          if (Object.keys(upd).length) { processRepository.updateTaskStageResultValue(id, upd); stageResultCount++; }
        }
      }

      // Sheet 3: 产品指标 → current/target/actual _value_number
      const ws3 = wb.Sheets['产品指标'];
      if (ws3) {
        const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws3, { defval: '' });
        for (const row of rows) {
          const id = Number(row['id']);
          if (!Number.isInteger(id) || id <= 0) continue;
          const upd: Record<string, number | null> = {};
          const cv = toNum(row['当前值']); if (cv !== null) upd.current_value_number = cv;
          const tv = toNum(row['目标值']); if (tv !== null) upd.target_value_number = tv;
          const av = toNum(row['实际值']); if (av !== null) upd.actual_value_number = av;
          if (Object.keys(upd).length) { processRepository.updateTaskProductResultValue(id, upd); productCount++; }
        }
      }

      // Sheet 4: 原料参数 → value_number
      const ws4 = wb.Sheets['原料参数'];
      if (ws4) {
        const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws4, { defval: '' });
        for (const row of rows) {
          const id = Number(row['id']);
          if (!Number.isInteger(id) || id <= 0) continue;
          const vn = toNum(row['数值']);
          if (vn !== null) { processRepository.updateTaskRawMaterialMetricValue(id, { value_number: vn }); rawCount++; }
        }
      }

      const total = metricCount + stageResultCount + productCount + rawCount;
      return {
        ok: true,
        summary: `工艺参数 ${metricCount} 条，中间检测 ${stageResultCount} 条，产品指标 ${productCount} 条，原料参数 ${rawCount} 条（共 ${total} 条）`,
      };
    } catch (e: any) {
      log.error(`[template:importTaskData]: ${(e as Error).message}`);
      return { ok: false, error: '导入失败，请检查文件格式是否正确' };
    }
  });

  // ── 报告导出 IPC ──────────────────────────────────────────────────────────

  ipcMain.handle('report:exportPdf', async (_event, html: string, taskCode: string, registration?: ReportRegistration) => {
    ctx.requireAuth();
    try {
      const safeName = (taskCode || 'report').replace(/[^A-Za-z0-9_\u4e00-\u9fff\-]/g, '_');
      const { canceled, filePath } = await dialog.showSaveDialog({
        title: 'Export Analysis Report (PDF)',
        defaultPath: path.join(os.homedir(), 'Desktop', `${safeName}_report.pdf`),
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
      });
      if (canceled || !filePath) return { canceled: true };
      // 使用隐藏 BrowserWindow 渲染 HTML 并导出 PDF
      const win = new BrowserWindow({
        show: false,
        webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
      });
      const safeHtml = sanitizeReportHtml(html);
      const controlledHtml = '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; font-src data:; base-uri \'none\'; form-action \'none\'; frame-src \'none\';">' + safeHtml;
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('will-navigate', (event) => event.preventDefault());
      const dataUrl = 'data:text/html;charset=utf-8,' + encodeURIComponent(controlledHtml);
      await win.loadURL(dataUrl);
      // S3 报告精装：统一页眉（公司/报告名）+ 页脚（保密标识 · 日期 · 页码 X/Y），对外门面一致。
      const genDate = new Date().toLocaleDateString('zh-CN');
      const hdrFtrStyle = 'font-size:8px;width:100%;padding:0 14mm;color:#9aa3b2;display:flex;justify-content:space-between;align-items:center;';
      const headerTemplate =
        `<div style="${hdrFtrStyle}"><span>工智策 · 智能分析报告 · ${PRODUCT_VERSION_LABEL}</span><span>${safeName}</span></div>`;
      const footerTemplate =
        `<div style="${hdrFtrStyle}"><span>本地保密 · ${PRODUCT_VERSION_LABEL} · 生成于 ${genDate}</span>` +
        `<span>第 <span class="pageNumber"></span> / <span class="totalPages"></span> 页</span></div>`;
      const pdfData = await win.webContents.printToPDF({
        printBackground: true,
        pageSize: 'A4',
        displayHeaderFooter: true,
        headerTemplate,
        footerTemplate,
        margins: { top: 18, bottom: 16, left: 15, right: 15 },
      });
      win.destroy();
      fs.writeFileSync(filePath, pdfData);
      const user = ctx.currentUser();
      const reportId = reportRegistryService.register(safeHtml, 'pdf', { userId: user.id, name: user.display_name || user.username }, registration);
      return { ok: true, filePath, reportId };
    } catch (e: any) {
      log.error(`[report:exportPdf]: ${(e as Error).message}`);
      return { ok: false, error: 'PDF 导出失败，请检查磁盘空间或文件权限' };
    }
  });

  ipcMain.handle('report:exportDoc', async (_event, html: string, taskCode: string, registration?: ReportRegistration) => {
    ctx.requireAuth();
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
      const genDate = new Date().toLocaleDateString('zh-CN');
      const safeHtml = sanitizeReportHtml(html);
      const docHtml = `<!DOCTYPE html><html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word"><head><meta charset="utf-8">
<style>
@page{size:A4;margin:2cm 2cm 2cm 2cm;mso-header-margin:1cm;mso-footer-margin:1cm;
  mso-header:h1;mso-footer:f1;}
div.Section1{page:Section1;}
body{font-family:SimSun,"宋体",serif;font-size:12pt;line-height:1.6;color:#1a2332;}
h1,h2,h3{font-family:SimHei,"黑体",sans-serif;color:#1a2332;}
h1{font-size:18pt;} h2{font-size:14pt;} h3{font-size:12pt;}
table{border-collapse:collapse;width:100%;margin:8pt 0;}
td,th{border:0.5pt solid #c8d0db;padding:4px 8px;font-size:10.5pt;}
th{background:#f2f5f9;font-weight:bold;text-align:left;}
.num,.mono{font-family:"Consolas","Courier New",monospace;}
</style></head><body><div class="Section1">${safeHtml}
<div style="mso-element:header" id="h1"><p style="font-size:8pt;color:#9aa3b2">工智策 · 智能分析报告 · ${PRODUCT_VERSION_LABEL}</p></div>
<div style="mso-element:footer" id="f1"><p style="font-size:8pt;color:#9aa3b2">本地保密 · ${PRODUCT_VERSION_LABEL} · 生成于 ${genDate} · 第 <span style="mso-field-code:PAGE"></span> 页</p></div>
</div></body></html>`;
      fs.writeFileSync(filePath, docHtml, 'utf-8');
      const user = ctx.currentUser();
      const reportId = reportRegistryService.register(safeHtml, 'doc', { userId: user.id, name: user.display_name || user.username }, registration);
      return { ok: true, filePath, reportId };
    } catch (e: any) {
      log.error(`[report:exportDoc]: ${(e as Error).message}`);
      return { ok: false, error: 'Word 导出失败，请检查磁盘空间或文件权限' };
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
    return settingsRepository.get(key);
  });

  ipcMain.handle('setting:getAll', () => {
    return settingsRepository.getAll();
  });

  ipcMain.handle('setting:set', (_event, key: string, value: string) => {
    ctx.assertNonEmptyString(key, 'key');
    ctx.assertString(value, 'value');
    if (key.length > 128) throw new Error('设置键名过长');
    if (value.length > 65536) throw new Error('设置值过长');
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
      audit_logs:       ['external_call_audits', 'outbound_security_audits', 'restore_audit_logs', 'audit_logs'],
      // 备份历史实际存于 audit_logs.detail_json；不删除磁盘备份文件。
      backup_history:   [],
    };

    const cleared: string[] = [];
    const tableExists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?");
    const clearSelected = db.transaction(() => {
      for (const section of sections) {
        const tables = sectionTableMap[section] || [];
        for (const tbl of tables) {
          if (!tableExists.get(tbl)) continue; // 兼容旧版本库中尚不存在的可选表
          db.prepare(`DELETE FROM ${tbl}`).run();
          cleared.push(tbl);
        }
        if (section === 'backup_history') {
          db.prepare("DELETE FROM audit_logs WHERE action_target_type = 'system' AND detail_json LIKE '%database_backup%'").run();
          cleared.push('backup_history:audit_logs');
        }
      }
    });
    clearSelected();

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
    return { ok: true, sections, cleared, mlPoolWarning };
  });
}
