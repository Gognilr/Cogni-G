import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { promptTemplateRepository } from '../../repositories/prompt-template-repository';
import { promptRenderingService } from '../../services/prompt-rendering-service';
import { processRepository } from '../../repositories/process-repository';
import { taskContextBuilder } from '../../services/task-context-builder';
import { TaskType } from '../../shared/enums';
import { getDatabase } from '../database';
import { ipcOk, ipcErr } from '../ipc-result';
import { auditRepository } from '../../repositories/audit-repository';

export function registerPromptHandlers(ctx: IpcContext): void {

  ipcMain.handle('prompt:listTemplates', (_event, params: any) => {
    return promptTemplateRepository.listPromptTemplates(params);
  });

  ipcMain.handle('prompt:getTemplateDetail', (_event, templateCode: string) => {
    return promptTemplateRepository.getPromptTemplateDetail(templateCode);
  });

  ipcMain.handle('prompt:listVersions', (_event, templateCode: string) => {
    return promptTemplateRepository.listPromptTemplateVersions(templateCode);
  });

  ipcMain.handle('prompt:getVersionWinRates', (_event, templateCode: string) => {
    return promptTemplateRepository.getVersionWinRates(templateCode);
  });

  ipcMain.handle('prompt:getVersionDetail', (_event, templateCode: string, versionNo: string) => {
    return promptTemplateRepository.getPromptTemplateVersionDetail(templateCode, versionNo);
  });

  ipcMain.handle('prompt:createVersion', (_event, data: any) => {
    return promptTemplateRepository.createPromptTemplateVersion(data);
  });

  ipcMain.handle('prompt:activateVersion', (_event, templateCode: string, versionNo: string) => {
    return promptTemplateRepository.activatePromptTemplateVersion(templateCode, versionNo);
  });

  ipcMain.handle('prompt:rollbackVersion', (_event, templateCode: string, targetVersionNo: string) => {
    return promptTemplateRepository.rollbackPromptTemplateVersion(templateCode, targetVersionNo);
  });

  ipcMain.handle('prompt:getActiveTemplate', (_event, taskType: string, modelType?: string) => {
    return promptTemplateRepository.getActiveTemplate(taskType as any, modelType);
  });

  ipcMain.handle('prompt:getUsageByTask', (_event, taskId: number) => {
    return promptTemplateRepository.getPromptTemplateUsageByTask(taskId);
  });

  ipcMain.handle('prompt:renderPreview', (_event, templateCode: string, versionNo: string, taskType: string) => {
    const version = promptTemplateRepository.getPromptTemplateVersionDetail(templateCode, versionNo);
    if (!version) return null;
    return promptRenderingService.renderPreview(version, taskType as TaskType);
  });

  ipcMain.handle('prompt:renderTemplate', (_event, templateCode: string, versionNo: string, taskId: number, modelType?: string) => {
    const version = promptTemplateRepository.getPromptTemplateVersionDetail(templateCode, versionNo);
    if (!version) return null;
    const detail = processRepository.getTaskDetail(taskId);
    if (!detail) return null;
    return promptRenderingService.renderTemplate(version, detail, modelType);
  });

  ipcMain.handle('prompt:isSeedVersion', (_event, templateCode: string, versionNo: string) => {
    return promptTemplateRepository.isSeedVersion(templateCode, versionNo);
  });

  ipcMain.handle('prompt:canDeleteVersion', (_event, templateCode: string, versionNo: string) => {
    return promptTemplateRepository.canDeleteVersion(templateCode, versionNo);
  });

  ipcMain.handle('prompt:deleteVersion', (_event, templateCode: string, versionNo: string) => {
    return promptTemplateRepository.deleteVersion(templateCode, versionNo);
  });

  // ── 工艺领域提示词块 IPC ─────────────────────────────────────────────────

  ipcMain.handle('prompt:getProcessDomainBlock', () => {
    try {
      const db = getDatabase();
      const rows = db.prepare(
        'SELECT process_code, process_name, prompt_domain_block FROM process_defs ORDER BY sort_order, process_code'
      ).all() as { process_code: string; process_name: string; prompt_domain_block: string | null }[];
      return ipcOk(rows);
    } catch (e) {
      return ipcErr('DB_ERROR', (e as Error).message);
    }
  });

  ipcMain.handle('prompt:setProcessDomainBlock', async (_event, processCode: unknown, text: unknown) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    if (typeof processCode !== 'string' || !processCode.trim()) return ipcErr('INVALID_PARAM', 'processCode 不能为空');
    if (typeof text !== 'string') return ipcErr('INVALID_PARAM', 'text 类型错误');
    if (text.length > 8000) return ipcErr('INVALID_PARAM', '领域块文本超出 8000 字符上限');
    try {
      const db = getDatabase();
      const info = db.prepare(
        "UPDATE process_defs SET prompt_domain_block = ?, updated_at = datetime('now') WHERE process_code = ?"
      ).run(text, processCode);
      if (info.changes === 0) return ipcErr('NOT_FOUND', `工艺 ${processCode} 不存在`);
      let operatorName = '系统';
      try { operatorName = ctx.currentUser().username; } catch { /* ignore */ }
      auditRepository.writeAuditLog({
        action_code: 'PROMPT_DOMAIN_BLOCK_UPDATED',
        action_target_type: 'process',
        action_target_id: 0,
        operator_name: operatorName,
        detail_json: JSON.stringify({ process_code: processCode, len: text.length }),
      });
      return ipcOk({ updated: true });
    } catch (e) {
      return ipcErr('DB_ERROR', (e as Error).message);
    }
  });

  // ── 上下文构建 IPC ────────────────────────────────────────────────────────

  ipcMain.handle('context:build', (_event, taskId: number) => {
    const taskDetail = processRepository.getTaskDetail(taskId);
    if (!taskDetail) throw new Error('任务详情获取失败');
    return taskContextBuilder.build(taskDetail);
  });
}
