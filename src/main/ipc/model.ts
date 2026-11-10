import { makeLogger } from '../logger';
const log = makeLogger('IPC/Model');
import { ipcMain, BrowserWindow, dialog } from 'electron';
import path from 'path';
import os from 'os';
import fs from 'fs';
import crypto from 'crypto';
import { IpcContext } from '../ipc-context';
import { externalModelCallService } from '../../services/external-model-call-service';
import { isProviderOnlineUsable, modelConfigService } from '../../services/model-config-service';
import { cdpExportService } from '../../services/cdp-export-service';
import { taskRepository } from '../../repositories/task-repository';
import { settingsRepository } from '../../repositories/settings-repository';
import { auditRepository } from '../../repositories/audit-repository';
import { capabilityManager, CapabilityError, CapabilityExpiredError } from '../ipc-capabilities';
import { consumeCapabilityOrErr } from '../ipc-capability-guard';
import { licenseService } from '../../services/license-service';
import { ipcOk, ipcErr, IPC_ERROR_CODES } from '../ipc-result';
import { mqEnqueue, mqGetStatus } from '../model-queue';
import { resolveLocalOnlyLock } from '../../services/routing-lock';
import { extendOutboundPreviewApproval, pendingOutboundPreviewTask, resolveOutboundPreviewApproval, setOutboundPreviewWindowProvider } from '../outbound-preview-approval';
import { parseIpcInput } from '../ipc-policy';
import { z } from 'zod';
import { getDatabase } from '../database';
import { taskStateMachine } from '../../services/task-state-machine';
import { TaskStatus } from '../../shared/enums';

export function registerModelHandlers(ctx: IpcContext): void {
  setOutboundPreviewWindowProvider(() => ctx.getMainWindow());
  // F3：审计操作者必须来自主进程会话，绝不采信 renderer 传入姓名。
  const actorName = (): string => {
    const user = ctx.currentUser();
    return user.display_name || user.username;
  };
  // 安全修复：向渲染层返回 provider/config 时永远剥离 api_key 明文。
  // 前端只需知道密钥"是否已配置"，不需要明文——测试连接和实际调用均在主进程完成。
  const maskProvider = (p: unknown) => {
    if (!p) return p;
    const rec = p as Record<string, unknown>;
    const { api_key, ...safe } = rec;
    return { ...safe, api_key_configured: !!(api_key && String(api_key).trim().length > 4) };
  };

  ipcMain.handle('model:resolveOutboundPreview', (event, previewId: unknown, approvedHash: unknown) => {
    if (ctx.mainWindowId === null || event.sender.id !== ctx.mainWindowId) {
      auditRepository.writeAuditLog({ action_code: 'IPC_UNAUTHORIZED_SENDER', action_target_type: 'system', action_target_id: 0,
        operator_name: 'system', detail_json: JSON.stringify({ op: 'model:resolveOutboundPreview', senderId: event.sender.id, mainWindowId: ctx.mainWindowId }) });
      return ipcErr('IPC_UNAUTHORIZED_SENDER', '非法渲染进程来源，请求已拒绝');
    }
    const parsed = parseIpcInput(z.tuple([
      z.string().trim().min(1).max(80),
      z.string().max(128).nullable(),
    ]), [previewId, approvedHash]);
    if (!parsed.ok) return parsed.result;
    const [safePreviewId, safeApprovedHash] = parsed.data;
    const taskId = pendingOutboundPreviewTask(safePreviewId);
    if (taskId == null) return ipcOk(false);
    try {
      ctx.requireAuth();
      ctx.assertEntityAccess('task', taskId, 'execute');
    } catch {
      resolveOutboundPreviewApproval(safePreviewId, taskId, null);
      return ipcOk(true);
    }
    if (safeApprovedHash !== null && !/^semantic-sha256:v1:outbound\.request:[a-f0-9]{64}$/i.test(safeApprovedHash)) {
      resolveOutboundPreviewApproval(safePreviewId, taskId, null);
      return ipcOk(true);
    }
    return ipcOk(resolveOutboundPreviewApproval(safePreviewId, taskId, safeApprovedHash));
  });

  // V6.8 S1-4：延长 C2 完整外发预览的确认窗口（+10 分钟，累计 ≤ 60 分钟）。只认主窗口；
  // 与 resolve 同样校验登录与任务访问权。延长不等于批准——批准仍只能由 resolveOutboundPreview 带指纹完成。
  // V6.8 S1-2（通道在 model.ts：audit.ts 的 handler 数已锁基线，且这条读的正是外发预览确认历史）：该任务所在工艺是否已有过「人工确认的完整外发」（审计 OUTBOUND_PREVIEW_CONFIRMED 关联任务的工艺）。
  // 「开始分析」据此决定要不要先弹脱敏策略预览：从没确认过的工艺一律先弹；查不到（含审计已归档）也按「没确认过」处理。
  ipcMain.handle('desensitization:outboundHistory', (_event, taskId: unknown) => {
    const parsed = parseIpcInput(z.number().int().positive(), taskId);
    if (!parsed.ok) return parsed.result;
    ctx.assertEntityAccess('task', parsed.data, 'execute');
    const row = getDatabase().prepare(`
      SELECT 1 AS hit FROM audit_logs a
      JOIN analysis_tasks t ON t.id = a.action_target_id
      WHERE a.action_code = 'OUTBOUND_PREVIEW_CONFIRMED' AND a.action_target_type = 'analysis_task'
        AND t.process_code IS NOT NULL AND t.process_code = (SELECT process_code FROM analysis_tasks WHERE id = ?)
      LIMIT 1`).get(parsed.data) as { hit: number } | undefined;
    return ipcOk({ confirmed_before: !!row });
  });

  ipcMain.handle('model:extendOutboundPreview', (event, previewId: unknown) => {
    if (ctx.mainWindowId === null || event.sender.id !== ctx.mainWindowId) {
      auditRepository.writeAuditLog({ action_code: 'IPC_UNAUTHORIZED_SENDER', action_target_type: 'system', action_target_id: 0,
        operator_name: 'system', detail_json: JSON.stringify({ op: 'model:extendOutboundPreview', senderId: event.sender.id, mainWindowId: ctx.mainWindowId }) });
      return ipcErr('IPC_UNAUTHORIZED_SENDER', '非法渲染进程来源，请求已拒绝');
    }
    const parsed = parseIpcInput(z.string().trim().min(1).max(80), previewId);
    if (!parsed.ok) return parsed.result;
    const taskId = pendingOutboundPreviewTask(parsed.data);
    if (taskId == null) return ipcOk({ ok: false, reason: 'NOT_FOUND' });
    try {
      ctx.requireAuth();
      ctx.assertEntityAccess('task', taskId, 'execute');
    } catch (e) {
      return ipcErr('UNAUTHORIZED', (e as Error).message);
    }
    return ipcOk(extendOutboundPreviewApproval(parsed.data, taskId));
  });

  ipcMain.handle('model:setConfig', (_event, config: any) => {
    // I3 残余：外发大模型配置=egress 端点/凭据面，模型配置页 admin-only，补服务层硬门。
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    externalModelCallService.setConfig(config);
    return maskProvider(externalModelCallService.getConfig());
  });

  // V5.7 N1：此前整包回传 ModelCallConfig（含内存态 api_key 明文）且无 admin 门，
  // 任何已登录渲染进程可读走云端密钥。与 provider 列表同口径剥离。
  ipcMain.handle('model:getConfig', () => {
    return maskProvider(externalModelCallService.getConfig());
  });

  ipcMain.handle('model:callExternalModel', async (event, taskId: number, _operatorName: string, capabilityToken?: string) => {
    const operatorName = actorName();
    // DR-10：IPC 窗口 ID 来源校验
    if (ctx.mainWindowId !== null && event.sender.id !== ctx.mainWindowId) {
      auditRepository.writeAuditLog({ action_code: 'IPC_UNAUTHORIZED_SENDER', action_target_type: 'system', action_target_id: 0, operator_name: operatorName || '未知', detail_json: JSON.stringify({ op: 'model:callExternalModel', senderId: event.sender.id, mainWindowId: ctx.mainWindowId }) });
      return ipcErr('IPC_UNAUTHORIZED_SENDER', '非法渲染进程来源，请求已拒绝');
    }
    // S2-A：可信 sender 确认后，实体权限必须先于 capability、限流、provider/网络调用。
    ctx.assertEntityAccess('task', taskId, 'execute');
    ctx.requireAuth();
    // T4 Capability 强制验证（B-4：统一守卫）
    const capErr1 = consumeCapabilityOrErr(capabilityToken, 'model:callExternalModel', { targetType: 'analysis_task', targetId: taskId, operatorName });
    if (capErr1) return capErr1;
    // DR-4：令牌桶限流
    if (!ctx.sensitiveIpcLimiter.tryRemoveTokens(1)) {
      auditRepository.writeAuditLog({ action_code: 'IPC_RATE_LIMIT_HIT', action_target_type: 'analysis_task', action_target_id: taskId, operator_name: operatorName || '未知', detail_json: JSON.stringify({ op: 'model:callExternalModel' }) });
      return ipcErr('IPC_RATE_LIMIT_EXCEEDED', '调用过于频繁，请稍后再试（每分钟最多 30 次）');
    }
    const activeConfig = modelConfigService.getActiveProviderConfig();
    if (activeConfig) {
      externalModelCallService.setConfig(activeConfig);
    }
    return externalModelCallService.callExternalModel(taskId, operatorName);
  });

  ipcMain.handle('model:enqueue', (_event, taskId: number, _operatorName: string, capabilityToken?: string, providerIds?: string[]) => {
    // S2-A：越权请求不得进入 capability、许可证、限流或队列路径。
    ctx.assertEntityAccess('task', taskId, 'execute');
    const operatorName = actorName();
    // T4 Capability 强制验证（model:enqueue 是前端实际使用的模型调用入口）（B-4：统一守卫）
    const capErr2 = consumeCapabilityOrErr(capabilityToken, 'model:enqueue', { targetType: 'analysis_task', targetId: taskId, operatorName });
    if (capErr2) return capErr2;
    // F 多模型：仅当勾选 ≥2 个 provider（并行仲裁）时校验许可证；
    // 基础单模型分析不受限制，确保标准版用户可正常使用核心分析功能。
    const _pids = Array.isArray(providerIds) ? providerIds.filter(p => typeof p === 'string' && p) : [];
    if (_pids.length >= 2) {
      try { licenseService.requireFeature('multi.model.dispatch'); } catch (e) {
        return ipcErr('FEATURE_NOT_LICENSED', (e as Error).message);
      }
    }
    // DR-4：令牌桶限流
    if (!ctx.sensitiveIpcLimiter.tryRemoveTokens(1)) {
      auditRepository.writeAuditLog({ action_code: 'IPC_RATE_LIMIT_HIT', action_target_type: 'analysis_task', action_target_id: taskId, operator_name: operatorName || '未知', detail_json: JSON.stringify({ op: 'model:enqueue' }) });
      return ipcErr('IPC_RATE_LIMIT_EXCEEDED', '调用过于频繁，请稍后再试（每分钟最多 30 次）');
    }
    // 仅本地锁（沙箱 / 任务锁定）：显式选了云端模型就在改任务状态之前拒绝；服务层另有同判据的兜底。
    const _localOnlyLock = resolveLocalOnlyLock(taskRepository.getTaskById(taskId));
    for (const id of _pids) {
      const provider = modelConfigService.getProvider(id);
      if (_localOnlyLock && provider && provider.provider_type !== 'local') {
        return ipcErr('ROUTING_LOCAL_ONLY', _localOnlyLock.message);
      }
      if (!provider || !provider.enabled || !isProviderOnlineUsable(provider)) {
        return ipcErr('PROVIDER_ONLINE_UNAVAILABLE', '所选模型在线不可用，请检查启用状态和凭据');
      }
    }
    return mqEnqueue(taskId, operatorName, _pids.length ? _pids : undefined);
  });
  ipcMain.handle('model:queueStatus', () => mqGetStatus());

  ipcMain.handle('model:listProviders', () => {
    return (modelConfigService.listProviders() as unknown as Array<unknown>).map(maskProvider);
  });

  ipcMain.handle('model:getProvider', (_event, id: string) => {
    return maskProvider(modelConfigService.getProvider(id) as unknown);
  });

  ipcMain.handle('model:saveProvider', (_event, config: any) => {
    // I3 残余：Provider 端点/密钥写入=egress 重定向/凭据面，admin-only。
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    // 如果前端没有传入新 api_key（字段缺失或为占位符），保留原来存储的密钥
    const existing = modelConfigService.getProvider(config.id) as Record<string, unknown> | null;
    if (!config.api_key || config.api_key === '••••••••' || config.api_key === '') {
      if (existing && existing['api_key']) {
        config.api_key = existing['api_key'];
      }
    }
    // V5.7 N1：返回值同样剥离——占位符路径会把库中旧密钥填回 config，原样返回等于把已存密钥泄回渲染层。
    return maskProvider(modelConfigService.saveProvider(config));
  });

  // V6.4 B1：这两个通道原本返回**裸布尔**，失败路径返回 `IpcResult`，形成"布尔 or 对象"
  // 的混合契约。渲染层只能靠 `x === false` 猜，而失败对象永远不等于 false —— 于是
  // 「已设为默认」这种假成功提示是必然结果，不是偶发。统一为：成功 ipcOk(true)，
  // 业务性拒绝走 ipcErr + 具体原因码，渲染层不再需要猜返回形态。
  ipcMain.handle('model:deleteProvider', (_event, id: string) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    const deleted = modelConfigService.deleteProvider(id);
    if (!deleted) return ipcErr('PROVIDER_NOT_DELETABLE', '此 Provider 不可删除（内置预设只能重置，不能删除）');
    return ipcOk(true);
  });

  ipcMain.handle('model:setDefaultProvider', (_event, id: string, capabilityToken?: string) => {
    try { ctx.requireAuth(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    const capErr = consumeCapabilityOrErr(capabilityToken, 'model.activate', { targetType: 'system', targetId: 0 });
    if (capErr) return capErr;
    const activated = modelConfigService.setDefaultProvider(id);
    if (!activated) return ipcErr('PROVIDER_NOT_ACTIVATABLE', '该模型不存在，或尚未配置 API Key，无法设为默认');
    // V6.4 B1：`IPC_POLICIES` 早已为本通道声明 audit='MODEL_PROVIDER_ACTIVATED'，但成功路径
    // 从未写过这条审计（全仓库该动作码只出现在策略表那一行）。默认模型决定后续所有外发
    // 请求的去向，属于必须留痕的治理动作，这里补上。
    auditRepository.writeAuditLog({
      action_code: 'MODEL_PROVIDER_ACTIVATED',
      action_target_type: 'system',
      action_target_id: 0,
      operator_name: actorName() || '未知',
      detail_json: JSON.stringify({ provider_id: id }),
    });
    return ipcOk(true);
  });

  ipcMain.handle('model:testConnection', async (_event, id: string) => {
    return modelConfigService.testConnection(id);
  });

  ipcMain.handle('model:diagnoseConnection', async (_event, id: string) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    const parsed = parseIpcInput(z.string().trim().min(1).max(128), id);
    if (!parsed.ok) return parsed.result;
    try {
      return await modelConfigService.diagnoseConnection(parsed.data);
    } catch (e) {
      return ipcErr('DIAGNOSE_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('model:getActiveConfig', () => {
    return modelConfigService.getActiveProviderConfig();
  });

  ipcMain.handle('model:resetProviders', () => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    modelConfigService.resetToPresets();
    return (modelConfigService.listProviders() as unknown as Array<unknown>).map(maskProvider);
  });

  ipcMain.handle('model:listConfigs', () => {
    return settingsRepository.listModelConfigs();
  });

  ipcMain.handle('model:upsertConfig', (_event, config: any) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    settingsRepository.upsertModelConfig(config);
    return true;
  });

  ipcMain.handle('model:deleteConfig', (_event, id: number) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    settingsRepository.deleteModelConfig(id);
    return true;
  });

  // F 真·多模型主流程：每模型仲裁 meta（决策中心分组视图读取）
  ipcMain.handle('model:listArbitration', (_event, taskId: number) => {
    ctx.assertEntityAccess('task', taskId, 'read');
    return taskRepository.listModelArbitration(taskId);
  });

  // ── CDP 离线数据包 IPC ────────────────────────────────────────────────────

  ipcMain.handle('cdp:export', async (event, taskId: number, _exportDir: string, options: any, capabilityToken?: string) => {
    // DR-10：IPC 窗口 ID 来源校验
    if (ctx.mainWindowId !== null && event.sender.id !== ctx.mainWindowId) {
      auditRepository.writeAuditLog({ action_code: 'IPC_UNAUTHORIZED_SENDER', action_target_type: 'analysis_task', action_target_id: taskId, operator_name: '未知', detail_json: JSON.stringify({ op: 'cdp:export', senderId: event.sender.id, mainWindowId: ctx.mainWindowId }) });
      return { ok: false, errorCode: 'IPC_UNAUTHORIZED_SENDER', error: '非法渲染进程来源，请求已拒绝' };
    }
    // S2-A：可信 sender 确认后，导出授权先于 capability、限流和 showSaveDialog。
    ctx.assertEntityAccess('task', taskId, 'export');
    ctx.requireAuth();
    // P3-T1: 许可证功能守卫
    try { licenseService.requireFeature('offline.cdp'); } catch (e) {
      return { ok: false, errorCode: 'FEATURE_NOT_LICENSED', error: (e as Error).message };
    }
    // T4 Capability 强制验证
    try { capabilityManager.consume(capabilityToken || '', 'cdp:export'); } catch (e) {
      const err = e as CapabilityError | CapabilityExpiredError;
      auditRepository.writeAuditLog({ action_code: 'capability_rejected', action_target_type: 'analysis_task', action_target_id: taskId, operator_name: '未知', detail_json: JSON.stringify({ op: 'cdp:export', reason: err.message }) });
      return { ok: false, errorCode: err.errorCode || IPC_ERROR_CODES.CAPABILITY_REQUIRED, error: err.message };
    }
    // DR-4：令牌桶限流
    if (!ctx.sensitiveIpcLimiter.tryRemoveTokens(1)) {
      auditRepository.writeAuditLog({ action_code: 'IPC_RATE_LIMIT_HIT', action_target_type: 'analysis_task', action_target_id: taskId, operator_name: '未知', detail_json: JSON.stringify({ op: 'cdp:export' }) });
      return { ok: false, errorCode: 'IPC_RATE_LIMIT_EXCEEDED', error: '调用过于频繁，请稍后再试（每分钟最多 30 次）' };
    }
    try {
      const task = taskRepository.getTaskById(taskId);
      const safeCode = task
        ? task.task_code.replace(/[^A-Za-z0-9_\u4e00-\u9fff\-]/g, '_')
        : `task_${taskId}`;
      const defaultName = `${safeCode}.cdp`;
      const { canceled, filePath } = await dialog.showSaveDialog({
        title: '导出 CDP 离线文件',
        defaultPath: path.join(os.homedir(), 'Desktop', defaultName),
        filters: [{ name: 'CDP 离线数据包', extensions: ['cdp'] }],
      });
      if (canceled || !filePath) return { canceled: true };
      const operator=ctx.currentUser().display_name || ctx.currentUser().username || '未知';
      const current=taskRepository.getTaskById(taskId);
      if(current?.task_status==='analysis_failed' && !taskStateMachine.transition(taskId,TaskStatus.READY_FOR_REVIEW,operator)) throw new Error('无法将失败任务退回待分析');
      if(taskRepository.getTaskById(taskId)?.task_status!==TaskStatus.READY_FOR_REVIEW || !taskStateMachine.transition(taskId,TaskStatus.AWAITING_OFFLINE_RESULT,operator))
        throw new Error('任务状态不允许离线导出，请刷新后重试');
      try {
        const result = await cdpExportService.exportTaskToPath(taskId, filePath, options || {}, operator);
        return { ok: true, filePath: result.filePath, fileHash: result.fileHash };
      } catch(error) {
        taskStateMachine.transition(taskId,TaskStatus.READY_FOR_REVIEW,operator);
        throw error;
      }
    } catch (e: any) {
      return { ok: false, error: (e as Error).message || '导出失败' };
    }
  });

  ipcMain.handle('cdp:import', (_event, filePath: string) => {
    ctx.requireAuth();
    ctx.assertSafeFilePath(filePath);
    return cdpExportService.importTask(filePath);
  });

  ipcMain.handle('cdp:verify', (_event, filePath: string) => {
    ctx.assertSafeFilePath(filePath);
    return cdpExportService.verifyFile(filePath);
  });

  ipcMain.handle('cdp:listExports', (_event, taskId: number) => {
    ctx.assertEntityAccess('task', taskId, 'read');
    return taskRepository.listExportLogs(taskId);
  });

  // 多选文件版：每个文件单独解析验证，返回 { ok, files:[{fileName,jsonText}], errors:[{fileName,error}] }
  ipcMain.handle('cdp:pickResultFile', async () => {
    try {
      const { canceled, filePaths } = await dialog.showOpenDialog({
        title: '选择离线分析结果文件（可多选）',
        filters: [{ name: 'CDP 离线数据包 / 网关结果', extensions: ['cdp', 'cdpr', 'json'] }],
        properties: ['openFile', 'multiSelections'],
      });
      if (canceled || !filePaths || filePaths.length === 0) return { canceled: true };

      const files: Array<{ fileName: string; jsonText: string }> = [];
      const errors: Array<{ fileName: string; error: string }> = [];

      for (const fp of filePaths) {
        const fileName = path.basename(fp);
        try {
          const buffer = fs.readFileSync(fp);
          let jsonText: string;
          // 检测 CDP1 magic bytes（4B magic + 32B SHA-256 + UTF-8 JSON）
          if (buffer.length >= 4 && buffer.subarray(0, 4).toString('ascii') === 'CDP1') {
            if (buffer.length < 36) { errors.push({ fileName, error: 'CDP 文件损坏：长度不足' }); continue; }
            const checksum = buffer.subarray(4, 36);
            const payload = buffer.subarray(36);
            const expectedHash = crypto.createHash('sha256').update(payload).digest();
            if (!checksum.equals(expectedHash)) { errors.push({ fileName, error: 'CDP 文件校验失败：内容已被篡改' }); continue; }
            jsonText = payload.toString('utf-8');
          } else {
            jsonText = buffer.toString('utf-8');
          }
          JSON.parse(jsonText); // 验证是否为合法 JSON
          files.push({ fileName, jsonText });
        } catch (e: any) {
          log.error(`[model:importProviderConfig] 文件 ${fileName} 解析失败: ${e}`);
          errors.push({ fileName, error: '文件读取或解析失败，请确认文件格式正确' });
        }
      }

      if (files.length === 0) {
        return { ok: false, error: errors.length > 0 ? errors[0].error : '未读取到有效文件', errors };
      }
      return { ok: true, files, errors };
    } catch (e: any) {
      log.error(`[model:importProviderConfig] 文件选择失败: ${e}`);
      return { ok: false, error: '文件选择失败，请重试' };
    }
  });
}
