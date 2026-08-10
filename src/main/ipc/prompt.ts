import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { ipcOk, ipcErr } from '../ipc-result';
import { promptManagementService } from '../../services/prompt-management-service';
import { consumeCapabilityOrErr } from '../ipc-capability-guard';

export function registerPromptHandlers(ctx: IpcContext): void {

  ipcMain.handle('prompt:listTemplates', (_event, params: any) => {
    return promptManagementService.listTemplates(params);
  });

  ipcMain.handle('prompt:getTemplateDetail', (_event, templateCode: string) => {
    return promptManagementService.getTemplateDetail(templateCode);
  });

  ipcMain.handle('prompt:listVersions', (_event, templateCode: string) => {
    return promptManagementService.listVersions(templateCode);
  });

  ipcMain.handle('prompt:getVersionWinRates', (_event, templateCode: string) => {
    return promptManagementService.getVersionWinRates(templateCode);
  });

  ipcMain.handle('prompt:getVersionDetail', (_event, templateCode: string, versionNo: string) => {
    return promptManagementService.getVersionDetail(templateCode, versionNo);
  });

  // V6.4 P1：创建版本会把任意文本写进最终出境 prompt，此前该入口既不鉴权也不校验，
  // 与同文件 activateVersion（capability token）、setProcessDomainBlock（requireAdmin +
  // 字符上限）的门槛明显不一致。UI 虽把 output_prompt 设为 readonly 并标注"系统固定"，
  // 但前端只读不等于服务端拒绝。
  // 这里只加 requireAuth 而不要 capability token：高危动作是**激活**（已由 token 守住），
  // 创建的是未激活草稿版本；再加一道 step-up 会打断提示词中心的正常编辑流，收益不抵成本。
  // 输入校验（长度、未知占位符）落在 service 层，覆盖所有调用路径。
  ipcMain.handle('prompt:createVersion', (_event, data: any) => {
    try { ctx.requireAuth(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    try {
      return promptManagementService.createVersion(data);
    } catch (e) {
      return ipcErr('INVALID_PARAM', (e as Error).message);
    }
  });

  ipcMain.handle('prompt:activateVersion', (_event, templateCode: string, versionNo: string, capabilityToken?: string) => {
    try { ctx.requireAuth(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    const capErr = consumeCapabilityOrErr(capabilityToken, 'prompt.activate', { targetType: 'prompt_template', targetId: 0 });
    if (capErr) return capErr;
    return promptManagementService.activateVersion(templateCode, versionNo);
  });

  ipcMain.handle('prompt:rollbackVersion', (_event, templateCode: string, targetVersionNo: string, capabilityToken?: string) => {
    try { ctx.requireAuth(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    const capErr = consumeCapabilityOrErr(capabilityToken, 'prompt.activate', { targetType: 'prompt_template', targetId: 0 });
    if (capErr) return capErr;
    return promptManagementService.rollbackVersion(templateCode, targetVersionNo);
  });

  ipcMain.handle('prompt:getActiveTemplate', (_event, taskType: string, modelType?: string) => {
    return promptManagementService.getActiveTemplate(taskType, modelType);
  });

  ipcMain.handle('prompt:getUsageByTask', (_event, taskId: number) => {
    ctx.assertPositiveInt(taskId, 'taskId');
    ctx.assertEntityAccess('task', taskId, 'read');
    return promptManagementService.getUsageByTask(taskId);
  });

  ipcMain.handle('prompt:renderPreview', (_event, templateCode: string, versionNo: string, taskType: string) => {
    return promptManagementService.renderPreview(templateCode, versionNo, taskType);
  });

  ipcMain.handle('prompt:renderTemplate', (_event, templateCode: string, versionNo: string, taskId: number, modelType?: string) => {
    ctx.assertPositiveInt(taskId, 'taskId');
    ctx.assertEntityAccess('task', taskId, 'execute');
    return promptManagementService.renderTemplate(templateCode, versionNo, taskId, modelType);
  });

  ipcMain.handle('prompt:isSeedVersion', (_event, templateCode: string, versionNo: string) => {
    return promptManagementService.isSeedVersion(templateCode, versionNo);
  });

  ipcMain.handle('prompt:canDeleteVersion', (_event, templateCode: string, versionNo: string) => {
    return promptManagementService.canDeleteVersion(templateCode, versionNo);
  });

  ipcMain.handle('prompt:deleteVersion', (_event, templateCode: string, versionNo: string) => {
    return promptManagementService.deleteVersion(templateCode, versionNo);
  });

  // ── 工艺领域提示词块 IPC ─────────────────────────────────────────────────

  ipcMain.handle('prompt:getProcessDomainBlock', () => {
    try {
      return ipcOk(promptManagementService.listProcessDomainBlocks());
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
      let operatorName = '系统';
      try { operatorName = ctx.currentUser().username; } catch { /* ignore */ }
      const updated = promptManagementService.setProcessDomainBlock(processCode, text, operatorName);
      if (!updated) return ipcErr('NOT_FOUND', `工艺 ${processCode} 不存在`);
      return ipcOk({ updated: true });
    } catch (e) {
      return ipcErr('DB_ERROR', (e as Error).message);
    }
  });

  // ── 上下文构建 IPC ────────────────────────────────────────────────────────

  ipcMain.handle('context:build', (_event, taskId: number) => {
    ctx.assertPositiveInt(taskId, 'taskId');
    ctx.assertEntityAccess('task', taskId, 'read');
    return promptManagementService.buildContext(taskId);
  });
}
