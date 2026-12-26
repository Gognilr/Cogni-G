import { ipcMain, dialog } from 'electron';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { z } from 'zod';
import { UtcTimestamp } from '../../shared/contracts/timestamp';
import { IpcContext } from '../ipc-context';
import { registerAuditStrategyTemplateHandlers } from './audit-strategy-templates';
import { getDatabase } from '../database';
import { auditRepository } from '../../repositories/audit-repository';
import { auditPdfService } from '../../services/audit-pdf-service';
import { desensitizationService } from '../../services/desensitization-service';
import { desensitizationPipeline } from '../../services/desensitization-pipeline';
import { dbReadWorkerService, resolveWorkerDatabasePath } from '../db-read-worker-service';
import { taskRepository } from '../../repositories/task-repository';
import { processRepository } from '../../repositories/process-repository';
import { settingsRepository } from '../../repositories/settings-repository';
import { industrialLimitsRepository } from '../../repositories/industrial-limits-repository';
import { cdpExportService } from '../../services/cdp-export-service';
import { analysisEnrichmentService } from '../../services/analysis-enrichment-service';
import { withTransientOutboundPreview } from '../../services/outbound/preview-context';
import { capabilityManager, CapabilityError, CapabilityExpiredError } from '../ipc-capabilities';
import { consumeCapabilityOrErr } from '../ipc-capability-guard';
import { v2ProtocolAdapter, V2SchemaValidationError } from '../../services/v2-protocol-adapter';
import { ipcOk, ipcErr, IPC_ERROR_CODES } from '../ipc-result';
import { decodeTextBuffer } from '../../services/file-adapters/shared';
import { parseIpcInput } from '../ipc-policy';
import { complianceReportService } from '../../services/compliance-report-service';
import { configurationChangeSetService, ConfigurationDomain } from '../../services/configuration-change-set-service';
import { summarizeReidentificationRisk } from '../../services/reidentification-risk-service';
import { quickClassifyUnclassifiedFieldsToB } from '../../services/outbound/outbound-policy-coverage';
import { pendingOutboundPreviewTask, refreshOutboundPreviewApproval } from '../outbound-preview-approval';

export function registerAuditHandlers(ctx: IpcContext): void {
  const industrialCode = z.string().trim().min(1).max(200).regex(/^[^\u0000-\u001f\u007f]+$/);
  const industrialLimitUpsertSchema = z.object({
    param_code: industrialCode,
    param_name: z.string().trim().min(1).max(200),
    min_value: z.number().finite(),
    max_value: z.number().finite(),
    unit: z.string().trim().max(50).optional(),
  }).strict().refine(value => value.min_value < value.max_value, {
    message: 'min_value 必须小于 max_value',
    path: ['min_value'],
  });
  const industrialLimitDeleteSchema = z.object({ paramCode: industrialCode }).strict();
  const industrialLimitEnabledSchema = z.object({
    paramCode: industrialCode,
    enabled: z.boolean(),
  }).strict();
  // F3：单机版的操作者身份以主进程认证会话为准，renderer 仅能传业务数据。
  const actorName = (): string => {
    const user = ctx.currentUser();
    return user.display_name || user.username;
  };
  // V6.4 R3（负责人 2026-08-13 裁定「高风险配置不走变更集」）：直接编辑是**正式路径**，
  // 由本 handler 的 requireAdmin + 一次性令牌授权；registerAutoApplied 负责补记一条
  // APPLIED 变更集快照留痕。**必须在调用方事务内调用**——补记失败要连带主写入一起回滚，
  // 否则就出现"真相改了、痕迹没留下"的审计黑洞（这也是不 try/catch 吞掉它的原因）。
  const autoRegister = (domain: ConfigurationDomain, targetKey: string, before: unknown, after: unknown): void => {
    configurationChangeSetService.registerAutoApplied(domain, targetKey, before, after, actorName());
  };
  const applyClassificationBatch = (items: Parameters<typeof auditRepository.batchUpsertFieldClassifications>[0]): void => {
    const db = getDatabase();
    db.transaction(() => {
      const getRow = db.prepare(`SELECT field_code, field_category, classification, restore_whitelist,
        external_send_allowed, notes, enabled FROM field_classification WHERE field_code=?`);
      const previous = new Map([...new Set(items.map(item => item.field_code))].map(code => [code, getRow.get(code) ?? null]));
      auditRepository.batchUpsertFieldClassifications(items);
      for (const [code, before] of previous) {
        const after = getRow.get(code) ?? null;
        if (JSON.stringify(before) !== JSON.stringify(after)) autoRegister('FIELD_CLASSIFICATION', code, before, after);
      }
    })();
  };
  const requireAuditAdmin = () => {
    try { ctx.requireAdmin(); return null; }
    catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
  };
  ipcMain.handle('audit:exportPdf', async (_event, taskId: number, outputDir: string, _operatorName: string, language?: unknown) => {
    ctx.assertEntityAccess('task', taskId, 'export');
    // 让用户选择保存位置（与报告导出 report:exportPdf 一致），不再静默落到文档目录
    const task = taskRepository.getTaskById(taskId);
    const safeCode = (task?.task_code || 'task').replace(/[^a-zA-Z0-9一-鿿\-_]/g, '_');
    const timestamp = new Date().toISOString().slice(0, 10);
    // 弹窗本身会泄露导出意图/默认文件名；在打开前重查当前会话权限。
    ctx.assertEntityAccess('task', taskId, 'export');
    const { canceled, filePath } = await dialog.showSaveDialog({
      title: '导出审计报告（PDF）',
      defaultPath: path.join(os.homedir(), 'Documents', `AuditReport_${safeCode}_${timestamp}.pdf`),
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    if (canceled || !filePath) return { success: false, canceled: true };
    // showSaveDialog 期间可能发生登出或用户切换，写文件前必须以当前会话再次授权。
    ctx.assertEntityAccess('task', taskId, 'export');
    return auditPdfService.exportTaskAuditPdf(taskId, outputDir || undefined, actorName(), filePath, language === 'en' ? 'en' : 'zh');
  });

  ipcMain.handle('audit:listExternalCallAudits', (_event, params: any) => {
    const safeParams = params && typeof params === 'object' ? params : {};
    if (safeParams.task_id != null) ctx.assertEntityAccess('task', safeParams.task_id, 'read');
    const user = ctx.currentUser();
    return auditRepository.listExternalCallAudits(safeParams, user.role === 'admin' ? undefined : { ownerUserId: user.id });
  });

  ipcMain.handle('audit:getExternalCallAuditDetail', (_event, auditId: number) => {
    ctx.assertEntityAccess('external_call_audit', auditId, 'read');
    return auditRepository.getExternalCallAuditDetail(auditId);
  });

  ipcMain.handle('audit:listAuditLogsByTask', (_event, taskId: number) => {
    ctx.assertEntityAccess('task', taskId, 'read');
    return auditRepository.listAuditLogsByTask(taskId);
  });

  // 全局操作日志分页查询（审计中心"操作日志"Tab；后端方法早已存在，此处补注册）
  const auditLogFilters = z.object({
    limit: z.number().int().positive().max(500).optional(),
    offset: z.number().int().nonnegative().optional(),
    action_code: z.string().trim().max(200).optional(),
    operator_name: z.string().trim().max(200).optional(),
    from: UtcTimestamp.optional(),
    to: UtcTimestamp.optional(),
  }).strict().refine(value => !value.from || !value.to || Date.parse(value.from) < Date.parse(value.to), {
    message: '开始时间必须早于结束时间', path: ['to'],
  });
  ipcMain.handle('audit:listAuditLogs', (_event, params: unknown = {}) => {
    const adminErr = requireAuditAdmin(); if (adminErr) return adminErr;
    const parsed = parseIpcInput(auditLogFilters, params ?? {});
    return parsed.ok ? auditRepository.listAuditLogs(parsed.data) : parsed.result;
  });

  ipcMain.handle('audit:complianceStats', (_event, fromIso: string, toIso: string) => {
    const adminErr = requireAuditAdmin(); if (adminErr) return adminErr;
    try {
      return ipcOk(complianceReportService.stats(fromIso, toIso));
    } catch (e) {
      return ipcErr('COMPLIANCE_STATS_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('audit:complianceReportHtml', (_event, stats: unknown, lang?: string) => {
    const adminErr = requireAuditAdmin(); if (adminErr) return adminErr;
    try {
      return ipcOk(complianceReportService.buildReportHtml(stats as any, lang || 'zh'));
    } catch (e) {
      return ipcErr('COMPLIANCE_REPORT_FAILED', (e as Error).message);
    }
  });

  // H2 审计哈希链完整性校验
  ipcMain.handle('audit:verifyChain', () => {
    const adminErr = requireAuditAdmin(); if (adminErr) return adminErr;
    return ipcOk(auditRepository.verifyChain());
  });

  ipcMain.handle('audit:listDesensitizationRules', () => {
    return auditRepository.listDesensitizationRules();
  });

  ipcMain.handle('audit:createDesensitizationRule', (_event, data: any) => {
    // I3：脱敏规则决定"哪些数据在外发前被屏蔽/扰动"，属数据外发安全边界配置，仅管理员可改。
    // 审计中心页在 renderer 已对操作员隐藏，此处补服务层硬门（防破解 UI / XSS 直调 IPC 绕过）。
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    ctx.validateShape<typeof data>(data, {
      rule_code:    v => typeof v === 'string' && (v as string).length > 0,
      target_field_code: v => typeof v === 'string',
      target_field_category: v => typeof v === 'string',
      strategy_type: v => typeof v === 'string' && (v as string).length > 0,
    }, 'desensitizationRule');
    return auditRepository.createDesensitizationRule(data);
  });

  ipcMain.handle('audit:updateDesensitizationRule', (_event, id: number, data: any) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    ctx.assertPositiveInt(id, 'id');
    return auditRepository.updateDesensitizationRule(id, data);
  });

  // 问题#14①：删除脱敏规则（需 Capability Token 二次确认）
  ipcMain.handle('audit:deleteDesensitizationRule', (_event, id: number, capabilityToken?: string) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    ctx.assertPositiveInt(id, 'id');
    const capErr = consumeCapabilityOrErr(capabilityToken, 'audit:deleteDesensitizationRule', { targetType: 'desensitization_rule', targetId: id });
    if (capErr) return capErr;
    const ok = auditRepository.deleteDesensitizationRule(id);
    if (!ok) return ipcErr(IPC_ERROR_CODES.NOT_FOUND, `未找到 id=${id} 的脱敏规则`);
    auditRepository.writeAuditLog({ action_code: 'DESEN_RULE_DELETED', action_target_type: 'desensitization_rule', action_target_id: id, operator_name: actorName(), detail_json: JSON.stringify({ id }) });
    return ipcOk({ deleted: true });
  });

  ipcMain.handle('audit:upsertRuleForField', (_event, category: string, fieldCode: string, strategyType: string, allowExternalSend: boolean, configJson?: string, token?: string) => {
    // I3：直接决定单字段 allowExternalSend（是否允许出境），高敏感外发边界，仅管理员。
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    const denied = consumeCapabilityOrErr(token, 'audit:upsertRuleForField', { targetType: 'system' });
    if (denied) return denied;
    return auditRepository.upsertRuleForField(category, fieldCode, strategyType, allowExternalSend, configJson);
  });

  registerAuditStrategyTemplateHandlers(ctx);

  ipcMain.handle('audit:listTaskFieldMappings', (_event, taskId: number) => {
    ctx.assertEntityAccess('task', taskId, 'read');
    return auditRepository.listTaskFieldMappings(taskId);
  });

  // 分析快照版本（决策可追溯）：返回某任务的全部 decision_snapshots
  ipcMain.handle('audit:listDecisionSnapshots', (_event, taskId: number) => {
    ctx.assertEntityAccess('task', taskId, 'read');
    return auditRepository.listDecisionSnapshotsByTask(taskId);
  });

  ipcMain.handle('audit:computeKAnonymity', (_event, taskId: number) => {
    ctx.assertEntityAccess('task', taskId, 'execute');
    return dbReadWorkerService.computeKAnonymity(resolveWorkerDatabasePath(getDatabase()), taskId);
  });

  // G6: DP 预算查询与管理
  ipcMain.handle('audit:getDpBudget', (_event) => {
    const today = new Date().toISOString().slice(0, 10);
    const lastDate = (settingsRepository.get('dp_budget_last_date') as string | null) || '';
    let used = parseInt((settingsRepository.get('dp_budget_used_today') as string | null) || '0', 10);
    if (isNaN(used) || lastDate !== today) used = 0;
    const limit = parseInt((settingsRepository.get('dp_budget_daily_limit') as string | null) || '100', 10);
    const safeLimit = isNaN(limit) || limit <= 0 ? 100 : limit;
    return { used, limit: safeLimit, remaining: Math.max(0, safeLimit - used), reset_date: today };
  });

  ipcMain.handle('audit:setDpBudgetLimit', (_event, newLimit: number) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    const n = parseInt(String(newLimit), 10);
    if (isNaN(n) || n < 1 || n > 10000) throw new Error('预算上限必须为 1-10000 的整数');
    settingsRepository.set('dp_budget_daily_limit', String(n));
    return { ok: true, new_limit: n };
  });

  ipcMain.handle('audit:resetDpBudgetToday', (_event) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    settingsRepository.set('dp_budget_used_today', '0');
    settingsRepository.set('dp_budget_last_date', new Date().toISOString().slice(0, 10));
    return { ok: true };
  });

  ipcMain.handle('audit:computeReidentificationRisk', async (_event, taskId: number) => {
    // 权限错误必须在降级 catch 之外抛出，不能伪装成 low risk。
    ctx.assertEntityAccess('task', taskId, 'execute');
    try {
      const evidence = await dbReadWorkerService.computeKAnonymity(resolveWorkerDatabasePath(getDatabase()), taskId);
      return summarizeReidentificationRisk(evidence);
    } catch (e) {
      return {
        available: false,
        risk_score: 1,
        risk_level: 'high',
        quasi_id_count: 0,
        k_anonymity_estimate: 0,
        evidence_event_count: 0,
        independent_batch_count: 0,
        duplicate_event_count: 0,
        time_span_days: 0,
        explanation: '重识别风险证据读取失败，请稍后重试。',
      };
    }
  });

  // ─── 脱敏 IPC ──────────────────────────────────────────────────────────────

  ipcMain.handle('desensitization:preview', (_event, taskId: number) => {
    ctx.assertEntityAccess('task', taskId, 'read');
    return desensitizationService.previewDesensitizedPayload(taskId);
  });

  ipcMain.handle('desensitization:previewFull', async (_event, taskId: number) => {
    ctx.assertEntityAccess('task', taskId, 'execute');
    const detail = processRepository.getTaskDetail(taskId);
    if (!detail) return null;
    // V7.0 W3-4 底座：预览入口。完整预览内部同样会 ensure；这里先算一次，保证下方回退分支的 build()
    // 也读到同一行增强证据（幂等，已算过只查表；绝不抛错）。
    await analysisEnrichmentService.ensure(taskId);
    let previewError: string | undefined;
    try {
      const preview = await cdpExportService.previewTaskOutbound(taskId, actorName());
      if (preview) return preview;
    } catch (error) {
      previewError = (error as Error).message;
    }

    // 配置或上下文不足时仍允许本机查看规则，完整出境正文留到能够构建实际请求时展示。
    const { taskContextBuilder } = require('../../services/task-context-builder') as typeof import('../../services/task-context-builder');
    const context = taskContextBuilder.build(detail);
    const templateId = auditRepository.getActiveTemplateIdForTaskType(detail.task.task_type) ?? undefined;
    return withTransientOutboundPreview(() => {
      const projected = desensitizationPipeline.desensitize(taskId, context, { templateId });
      let fidelity: ReturnType<typeof desensitizationPipeline.computeFidelityScore> | null = null;
      try { fidelity = desensitizationPipeline.computeFidelityScore(context, projected); }
      catch { /* 保真度为可选说明。 */ }
      const fields = desensitizationService.previewFromPipelineRun(taskId);
      return fields ? { ...fields, prompt_text: null, template_name: null, fidelity, preview_error: previewError } : null;
    });
  });

  ipcMain.handle('desensitization:confirmOutboundFields', (_event, taskId: number, confirmations: any[]) => {
    ctx.assertEntityAccess('task', taskId, 'write');
    desensitizationService.confirmOutboundFields(taskId, confirmations);
    return true;
  });

  ipcMain.handle('desensitization:process', (_event, taskId: number, _operatorName: string, externalCallId?: number) => {
    ctx.assertEntityAccess('task', taskId, 'execute');
    return desensitizationService.desensitizeTaskForExternalCall(taskId, actorName(), externalCallId);
  });

  ipcMain.handle('desensitization:restore', (event, taskId: number, desensitizedResult: any, _operatorName: string, capabilityToken?: string) => {
    const operatorName = actorName();
    // DR-10：先校验 IPC 来源，非法 renderer 不得进入实体解析、token 消费或限流。
    if (ctx.mainWindowId !== null && event.sender.id !== ctx.mainWindowId) {
      auditRepository.writeAuditLog({ action_code: 'IPC_UNAUTHORIZED_SENDER', action_target_type: 'analysis_task', action_target_id: taskId, operator_name: operatorName || '未知', detail_json: JSON.stringify({ op: 'desensitization:restore', senderId: event.sender.id, mainWindowId: ctx.mainWindowId }) });
      return { ok: false, errorCode: 'IPC_UNAUTHORIZED_SENDER', errorMsg: '非法渲染进程来源，请求已拒绝' };
    }
    // 合法 renderer 才进入实体授权；仍须早于 capability、限流与恢复。
    ctx.assertEntityAccess('task', taskId, 'execute');
    // T4 Capability 强制验证（B-4：统一守卫）
    const capErr = consumeCapabilityOrErr(capabilityToken, 'desensitization:restore', { targetType: 'analysis_task', targetId: taskId, operatorName });
    if (capErr) return capErr;
    // DR-4：令牌桶限流
    if (!ctx.sensitiveIpcLimiter.tryRemoveTokens(1)) {
      auditRepository.writeAuditLog({ action_code: 'IPC_RATE_LIMIT_HIT', action_target_type: 'analysis_task', action_target_id: taskId, operator_name: operatorName || '未知', detail_json: JSON.stringify({ op: 'desensitization:restore' }) });
      return { ok: false, errorCode: 'IPC_RATE_LIMIT_EXCEEDED', errorMsg: '调用过于频繁，请稍后再试（每分钟最多 30 次）' };
    }
    // T2：AJV Schema 强校验 — 还原操作的输入必须符合 V2 响应结构
    try {
      v2ProtocolAdapter.assertValidSchema(desensitizedResult);
    } catch (e) {
      if (e instanceof V2SchemaValidationError) {
        return { ok: false, errorCode: 'SCHEMA_VALIDATION_FAILED', errorMsg: e.message };
      }
      throw e;
    }
    return desensitizationService.restoreDesensitizedValues(taskId, desensitizedResult, operatorName);
  });

  ipcMain.handle('desensitization:getMappings', (_event, taskId: number) => {
    ctx.assertEntityAccess('task', taskId, 'read');
    return desensitizationService.getFieldMappingsForTask(taskId);
  });

  ipcMain.handle('desensitization:pipelineProcess', (_event, taskId: number) => {
    ctx.assertEntityAccess('task', taskId, 'execute');
    const { taskContextBuilder } = require('../../services/task-context-builder');
    const taskDetail = processRepository.getTaskDetail(taskId);
    if (!taskDetail) throw new Error('任务详情获取失败');
    const contextPkg = taskContextBuilder.build(taskDetail);
    const templateId = auditRepository.getActiveTemplateIdForTaskType(taskDetail.task.task_type) ?? undefined;
    return withTransientOutboundPreview(() => desensitizationPipeline.desensitize(taskId, contextPkg, { templateId }));
  });

  ipcMain.handle('desensitization:pipelineRestore', (_event, taskId: number, modelResult: any, _operatorName?: string) => {
    ctx.assertEntityAccess('task', taskId, 'execute');
    return desensitizationPipeline.restore(taskId, modelResult, actorName());
  });

  // ─── 字段分级矩阵 IPC ──────────────────────────────────────────────────────
  ipcMain.handle('field:listAll', () => {
    return auditRepository.listFieldClassifications();
  });

  ipcMain.handle('field:getByCode', (_event, fieldCode: string) => {
    if (!fieldCode || typeof fieldCode !== 'string') throw new Error('fieldCode 必须为非空字符串');
    return auditRepository.getFieldClassification(fieldCode);
  });

  ipcMain.handle('field:setClassification', (_event, params: {
    field_code: string; field_category: string; classification: 'A' | 'B' | 'C'; notes?: string;
  }) => {
    // I3：字段分级 A/B/C 驱动 external_send_allowed（把机密字段改成 A 即放行外发），仅管理员。
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    if (!params.field_code) return ipcErr(IPC_ERROR_CODES.INVALID_PARAM, 'field_code 不能为空');
    if (!['A', 'B', 'C'].includes(params.classification)) return ipcErr(IPC_ERROR_CODES.INVALID_PARAM, 'classification 必须为 A、B 或 C');
    try {
      const result = getDatabase().transaction(() => {
        const before = getDatabase().prepare(`SELECT field_code,field_category,classification,restore_whitelist,external_send_allowed,notes FROM field_classification WHERE field_code=?`).get(params.field_code) ?? null;
        auditRepository.upsertFieldClassification(params);
        const after = getDatabase().prepare(`SELECT field_code,field_category,classification,restore_whitelist,external_send_allowed,notes FROM field_classification WHERE field_code=?`).get(params.field_code) ?? null;
        autoRegister('FIELD_CLASSIFICATION', params.field_code, before, after);
        return { field_code: params.field_code, classification: params.classification };
      })();
      return ipcOk(result);
    } catch (e: any) {
      return ipcErr(IPC_ERROR_CODES.INTERNAL_ERROR, e.message || '字段分级设置失败');
    }
  });

  const quickClassifyOutboundBSchema = z.object({
    task_id: z.number().int().positive().nullable().optional(),
    preview_id: z.string().trim().min(1).max(80).nullable().optional(),
    field_codes: z.array(z.string().trim().min(1).max(200)).min(1).max(500),
    note: z.string().trim().max(300).optional(),
  }).strict();

  // B2-2（OPT-12）：外发预览就地「一键批量设 B 类脱敏外发（需二次验密确认）」
  // 遵循服务端鉴权铁律：requireAdmin + 一次性 Capability Token（ALWAYS_STEP_UP_OPS）+ 变更集快照 + 链式审计日志；
  // 若携带当前挂起的外发 preview_id，则同步刷新覆盖率检查、策略版本指纹与挂起预览 canSend 状态。
  ipcMain.handle('field:quickClassifyOutboundB', (event, rawInput: unknown, capabilityToken?: string) => {
    const parsed = parseIpcInput(quickClassifyOutboundBSchema, rawInput);
    if (!parsed.ok) return parsed.result;
    if (ctx.mainWindowId !== null && event.sender.id !== ctx.mainWindowId) {
      auditRepository.writeAuditLog({
        action_code: 'IPC_UNAUTHORIZED_SENDER',
        action_target_type: 'field_classification',
        action_target_id: parsed.data.task_id ?? 0,
        operator_name: 'system',
        detail_json: JSON.stringify({ op: 'field:quickClassifyOutboundB', senderId: event.sender.id, mainWindowId: ctx.mainWindowId }),
      });
      return ipcErr('IPC_UNAUTHORIZED_SENDER', '非法渲染进程来源，请求已拒绝');
    }
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    const taskId = parsed.data.task_id ?? null;
    if (taskId !== null) {
      try { ctx.assertEntityAccess('task', taskId, 'execute'); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    }
    const operator = actorName();
    const capErr = consumeCapabilityOrErr(capabilityToken, 'field:quickClassifyOutboundB', {
      targetType: taskId ? 'analysis_task' : 'field_classification',
      targetId: taskId ?? 0,
      operatorName: operator,
    });
    if (capErr) return capErr;
    try {
      const result = quickClassifyUnclassifiedFieldsToB({
        task_id: taskId,
        field_codes: parsed.data.field_codes,
        operator_name: operator,
        note: parsed.data.note,
      });
      let refreshedPreview: ReturnType<typeof refreshOutboundPreviewApproval> = null;
      const previewId = parsed.data.preview_id ?? null;
      if (previewId && taskId !== null && pendingOutboundPreviewTask(previewId) === taskId) {
        refreshedPreview = refreshOutboundPreviewApproval(previewId, taskId);
      }
      return ipcOk({
        ...result,
        preview_refreshed: refreshedPreview !== null,
        ...(refreshedPreview ? {
          policy_version: refreshedPreview.policy_version,
          can_send: refreshedPreview.can_send,
          coverage_issues: refreshedPreview.coverage_issues,
          material_balance_evidence: refreshedPreview.material_balance_evidence,
          analysis_evidence: refreshedPreview.analysis_evidence,
        } : {}),
      });
    } catch (e) {
      return ipcErr(IPC_ERROR_CODES.INVALID_PARAM, (e as Error).message || '一键批量设 B 类失败');
    }
  });

  ipcMain.handle('field:batchSet', (_event, items: Array<{
    field_code: string; field_category: string; classification: 'A' | 'B' | 'C'; notes?: string;
  }>) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    if (!Array.isArray(items) || items.length === 0) return ipcErr(IPC_ERROR_CODES.INVALID_PARAM, 'items 不能为空数组');
    for (const item of items) {
      if (!item.field_code) return ipcErr(IPC_ERROR_CODES.INVALID_PARAM, '每项 field_code 不能为空');
      if (!['A', 'B', 'C'].includes(item.classification)) return ipcErr(IPC_ERROR_CODES.INVALID_PARAM, `field_code=${item.field_code} 的 classification 必须为 A、B 或 C`);
    }
    try {
      applyClassificationBatch(items);
      return ipcOk({ count: items.length });
    } catch (e: any) {
      return ipcErr(IPC_ERROR_CODES.INTERNAL_ERROR, e.message || '批量字段分级设置失败');
    }
  });

  ipcMain.handle('field:markEconomicConfidential', () => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    try {
      const result = auditRepository.markEconomicFieldsConfidential();
      auditRepository.writeAuditLog({
        action_code: 'ECON_FIELD_CONFIDENTIAL_MARKED',
        action_target_type: 'field_classification',
        action_target_id: 0,
        operator_name: actorName(),
        detail_json: JSON.stringify({ count: result.count, field_codes: result.field_codes }),
      });
      return ipcOk(result);
    } catch (e: any) {
      return ipcErr(IPC_ERROR_CODES.INTERNAL_ERROR, e.message || '经济字段定级失败');
    }
  });

  // V6.4 R3：本通道此前**连审计日志都不写**——删掉一条分级行会改变该字段的外发边界，
  // 却在两张台账上都不留痕。补齐为与 setClassification 同构：事务内取 before 快照 →
  // 删除 → 补记 APPLIED 变更集 → 写审计。
  ipcMain.handle('field:deleteClassification', (_event, fieldCode: string) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    if (!fieldCode || typeof fieldCode !== 'string') return ipcErr(IPC_ERROR_CODES.INVALID_PARAM, 'field_code 不能为空');
    try {
      const deleted = getDatabase().transaction(() => {
        const before = getDatabase().prepare(`SELECT field_code,field_category,classification,restore_whitelist,external_send_allowed,notes FROM field_classification WHERE field_code=?`).get(fieldCode) ?? null;
        const ok = auditRepository.deleteFieldClassification(fieldCode);
        if (!ok) return false;
        autoRegister('FIELD_CLASSIFICATION', fieldCode, before, null);
        auditRepository.writeAuditLog({
          action_code: 'FIELD_CLASSIFICATION_DELETED',
          action_target_type: 'field_classification',
          action_target_id: 0,
          operator_name: actorName(),
          detail_json: JSON.stringify({ field_code: fieldCode, before }),
        });
        return true;
      })();
      if (!deleted) return ipcErr(IPC_ERROR_CODES.NOT_FOUND, '未找到该字段分级记录');
      return ipcOk({ field_code: fieldCode });
    } catch (e: any) {
      return ipcErr(IPC_ERROR_CODES.INTERNAL_ERROR, e.message || '字段分级删除失败');
    }
  });

  ipcMain.handle('field:toggleClassificationEnabled', (_event, fieldCode: string, enabled: boolean) => {
    // I3：禁用 C 类分级行=放行该字段外发（CLAUDE.md 铁律），属外发边界，仅管理员。
    // V6.4 R3：同样补齐 before/after 快照与审计——这条比删除更容易被忽视，
    // 因为它"只是改了个开关"，而那个开关的语义就是允不允许外发。
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    if (!fieldCode || typeof fieldCode !== 'string') return ipcErr(IPC_ERROR_CODES.INVALID_PARAM, 'field_code 不能为空');
    try {
      const changed = getDatabase().transaction(() => {
        const snap = () => getDatabase().prepare(`SELECT field_code,field_category,classification,restore_whitelist,external_send_allowed,notes FROM field_classification WHERE field_code=?`).get(fieldCode) ?? null;
        const before = snap();
        const ok = auditRepository.setFieldClassificationEnabled(fieldCode, !!enabled);
        if (!ok) return false;
        const after = snap();
        autoRegister('FIELD_CLASSIFICATION', fieldCode, before, after);
        auditRepository.writeAuditLog({
          action_code: 'FIELD_CLASSIFICATION_TOGGLED',
          action_target_type: 'field_classification',
          action_target_id: 0,
          operator_name: actorName(),
          detail_json: JSON.stringify({ field_code: fieldCode, enabled: !!enabled }),
        });
        return true;
      })();
      if (!changed) return ipcErr(IPC_ERROR_CODES.NOT_FOUND, '未找到该字段分级记录');
      return ipcOk({ field_code: fieldCode, enabled: !!enabled });
    } catch (e: any) {
      return ipcErr(IPC_ERROR_CODES.INTERNAL_ERROR, e.message || '字段分级启用状态切换失败');
    }
  });

  // T10 还原审计日志 IPC
  ipcMain.handle('field:listRestoreAuditLogs', (_event, taskId: number) => {
    ctx.assertEntityAccess('task', taskId, 'read');
    return auditRepository.listRestoreAuditLogs(taskId);
  });

  // ─── 「填表批量导入」工具：字段分级(A/B/C) + 物理极值 一次性导入 ────────────────
  // 目的：专家用 Excel/CSV 批量填，免去 UI 里逐条点。校验对齐架构铁律——field_code 必须
  // 已存在于 field_dictionary（分级/极值是字段的卫星数据，不允许给不存在字段挂分级/极值）。
  // 全部行先校验、有任一错误整体不写（fail-closed），给非技术用户一份"哪几行要改"的报告。
  const SAFETY_CSV_HEADERS = ['field_code', 'field_name', 'process_code', 'unit', 'classification(A/B/C)', 'limit_min', 'limit_max', 'notes'];

  function csvCell(v: unknown): string {
    const s = v == null ? '' : String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  /** 极简 CSV 解析（支持双引号包裹、引号内逗号/换行、转义双引号）。返回非全空行。 */
  function parseCsvText(text: string): string[][] {
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1); // 剥 BOM
    const rows: string[][] = [];
    let cur: string[] = [];
    let field = '';
    let inQuotes = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (inQuotes) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
        } else field += c;
      } else if (c === '"') inQuotes = true;
      else if (c === ',') { cur.push(field); field = ''; }
      else if (c === '\n') { cur.push(field); rows.push(cur); cur = []; field = ''; }
      else if (c !== '\r') field += c;
    }
    if (field !== '' || cur.length) { cur.push(field); rows.push(cur); }
    return rows.filter(r => r.some(c => c.trim() !== ''));
  }

  // 导出「字段分级 + 物理极值」填表模板：每个字典字段一行，已配置的预填，留空待填。
  ipcMain.handle('field:exportSafetyTemplate', async () => {
    try {
      const db = getDatabase();
      const rows = db.prepare(`
        SELECT d.field_code, d.field_name, d.process_code, d.unit,
               c.classification AS classification,
               l.min_value AS limit_min, l.max_value AS limit_max
          FROM field_dictionary d
          LEFT JOIN field_classification c ON c.field_code = d.field_code
          LEFT JOIN industrial_limits   l ON l.param_code  = d.field_code
         ORDER BY d.process_code, d.field_code
      `).all() as any[];
      const lines = [SAFETY_CSV_HEADERS.join(',')];
      for (const r of rows) {
        lines.push([
          csvCell(r.field_code), csvCell(r.field_name), csvCell(r.process_code), csvCell(r.unit),
          csvCell(r.classification), csvCell(r.limit_min), csvCell(r.limit_max), '',
        ].join(','));
      }
      const text = '﻿' + lines.join('\r\n'); // BOM：Excel 正确识别 UTF-8 中文
      const { canceled, filePath } = await dialog.showSaveDialog({
        title: '导出「字段分级 + 物理极值」填表模板',
        defaultPath: path.join(os.homedir(), 'Desktop', '字段分级与物理极值_填表模板.csv'),
        filters: [{ name: 'CSV 表格', extensions: ['csv'] }],
      });
      if (canceled || !filePath) return ipcOk({ canceled: true });
      fs.writeFileSync(filePath, text, 'utf-8');
      return ipcOk({ filePath, rowCount: rows.length });
    } catch (e) {
      return ipcErr(IPC_ERROR_CODES.INTERNAL_ERROR, (e as Error).message || '导出模板失败');
    }
  });

  // 选择已填好的 CSV → 校验 → 批量写入分级 + 物理极值（全行先校验，有错整体不写）。
  ipcMain.handle('field:importSafetyCsv', async () => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    try {
      const { canceled, filePaths } = await dialog.showOpenDialog({
        title: '选择已填好的「字段分级 + 物理极值」CSV',
        filters: [{ name: 'CSV 表格', extensions: ['csv'] }],
        properties: ['openFile'],
      });
      if (canceled || !filePaths.length) return ipcOk({ canceled: true });
      ctx.assertSafeFilePath(filePaths[0]);
      // V6.9 I0⑤：与数据导入同一套编码判定。Excel「另存为 CSV」在中文 Windows 上默认 GBK，
      // 写死 UTF-8 会把备注列的中文静默变成乱码写进库。两种编码都解不干净时如实拒收。
      const decoded = decodeTextBuffer(fs.readFileSync(filePaths[0]));
      if (decoded.lossy) return ipcErr(IPC_ERROR_CODES.INVALID_PARAM, '无法识别该 CSV 的文字编码（既不是 UTF-8 也不是 GBK），请在 Excel 里另存为「CSV UTF-8」后重试');
      const csv = parseCsvText(decoded.text);
      if (csv.length < 2) return ipcErr(IPC_ERROR_CODES.INVALID_PARAM, 'CSV 为空或仅有表头，无数据行');

      const db = getDatabase();
      const dictMap = new Map<string, { field_name: string; field_category: string; unit: string | null }>();
      for (const d of db.prepare('SELECT field_code, field_name, field_category, unit FROM field_dictionary').all() as any[]) {
        dictMap.set(String(d.field_code), { field_name: d.field_name, field_category: d.field_category || 'process', unit: d.unit ?? null });
      }

      const errors: string[] = [];
      const classRows: Array<{ field_code: string; field_category: string; classification: 'A' | 'B' | 'C'; notes?: string }> = [];
      const limitRows: Array<{ paramCode: string; paramName: string; minValue: number; maxValue: number; unit?: string }> = [];
      for (let i = 1; i < csv.length; i++) { // 跳过表头
        const r = csv[i];
        const ln = i + 1;
        const code = (r[0] || '').trim();
        if (!code) continue; // 容忍空行
        const dict = dictMap.get(code);
        if (!dict) { errors.push(`第 ${ln} 行：字段「${code}」不在字段字典中（请先在工艺图谱/字典创建该字段）`); continue; }
        const cls = (r[4] || '').trim().toUpperCase();
        const minRaw = (r[5] || '').trim();
        const maxRaw = (r[6] || '').trim();
        const notes = (r[7] || '').trim();
        // 字段分级（留空=不动该字段分级）
        if (cls) {
          if (!['A', 'B', 'C'].includes(cls)) errors.push(`第 ${ln} 行：分级「${cls}」非法（只能填 A / B / C 或留空）`);
          else classRows.push({ field_code: code, field_category: dict.field_category, classification: cls as 'A' | 'B' | 'C', notes: notes || undefined });
        }
        // 物理极值（上下限必须同时填或同时空）
        if (minRaw || maxRaw) {
          if (!minRaw || !maxRaw) errors.push(`第 ${ln} 行：物理极值的下限/上限必须同时填写，或都留空`);
          else {
            const mn = parseFloat(minRaw), mx = parseFloat(maxRaw);
            if (isNaN(mn) || isNaN(mx)) errors.push(`第 ${ln} 行：极值上下限必须是数字`);
            else if (mn >= mx) errors.push(`第 ${ln} 行：极值下限(${mn}) 必须小于上限(${mx})`);
            else limitRows.push({ paramCode: code, paramName: dict.field_name, minValue: mn, maxValue: mx, unit: (r[3] || '').trim() || dict.unit || undefined });
          }
        }
      }
      if (errors.length) {
        const shown = errors.slice(0, 30).join('\n');
        return ipcErr(IPC_ERROR_CODES.INVALID_PARAM, '导入校验未通过，未写入任何数据：\n' + shown + (errors.length > 30 ? `\n…共 ${errors.length} 处错误` : ''));
      }
      const limitCount = getDatabase().transaction(() => {
        if (classRows.length) applyClassificationBatch(classRows);
        const count = limitRows.length ? industrialLimitsRepository.batchUpsert(limitRows) : 0;
        auditRepository.writeAuditLog({
          action_code: 'SAFETY_BATCH_IMPORTED',
          action_target_type: 'field_classification',
          action_target_id: 0,
          operator_name: actorName(),
          detail_json: JSON.stringify({ classifications: classRows.length, limits: count }),
        });
        return count;
      })();
      return ipcOk({ classifications: classRows.length, limits: limitCount });
    } catch (e) {
      return ipcErr(IPC_ERROR_CODES.INTERNAL_ERROR, (e as Error).message || '批量导入失败');
    }
  });

  // ─── DR-2：绝对物理极值表（industrial_limits）IPC ───────────────────────────
  // 规范来源：深度执行版 §一.B.2 + §三.1 DimensionlessTransformer
  ipcMain.handle('industrialLimits:list', () => {
    return industrialLimitsRepository.listAllLimits();
  });

  ipcMain.handle('industrialLimits:upsert', (_event, input: unknown, capabilityToken?: string) => {
    // I3：物理极值=规则引擎拦截阈值（安全约束），仅管理员可改。
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    const parsed = industrialLimitUpsertSchema.safeParse(input);
    if (!parsed.success) return ipcErr(IPC_ERROR_CODES.SCHEMA_VALIDATION_FAILED, parsed.error.issues[0]?.message || '参数校验失败');
    const params = parsed.data;
    const capErr = consumeCapabilityOrErr(capabilityToken, 'industrialLimits.edit', {
      targetType: 'industrial_limits',
      operatorName: actorName(),
    });
    if (capErr) return capErr;
    try {
      const result = getDatabase().transaction(() => {
        const before = getDatabase().prepare('SELECT param_code,param_name,min_value,max_value,unit,enabled FROM industrial_limits WHERE param_code=?').get(params.param_code) ?? null;
        const saved = industrialLimitsRepository.upsertLimit(
          params.param_code, params.param_name, params.min_value, params.max_value, params.unit,
        );
        const after = getDatabase().prepare('SELECT param_code,param_name,min_value,max_value,unit,enabled FROM industrial_limits WHERE param_code=?').get(params.param_code) ?? null;
        configurationChangeSetService.registerAutoApplied(
          'INDUSTRIAL_LIMIT', params.param_code, before, after, actorName(),
        );
        auditRepository.writeAuditLog({
          action_code: 'INDUSTRIAL_LIMIT_UPSERT',
          action_target_type: 'industrial_limits',
          action_target_id: 0,
          operator_name: actorName(),
          detail_json: JSON.stringify({ param_code: params.param_code, min: params.min_value, max: params.max_value }),
        });
        return saved;
      })();
      return ipcOk(result);
    } catch (e) {
      return ipcErr('INDUSTRIAL_LIMIT_MUTATION_FAILED', `物理极值保存失败，已回滚：${(e as Error).message}`);
    }
  });

  ipcMain.handle('industrialLimits:delete', (_event, paramCode: unknown, capabilityToken?: string) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    const parsed = industrialLimitDeleteSchema.safeParse({ paramCode });
    if (!parsed.success) return ipcErr(IPC_ERROR_CODES.SCHEMA_VALIDATION_FAILED, parsed.error.issues[0]?.message || '参数校验失败');
    const capErr = consumeCapabilityOrErr(capabilityToken, 'industrialLimits.edit', {
      targetType: 'industrial_limits', operatorName: actorName(),
    });
    if (capErr) return capErr;
    try {
      const deleted = getDatabase().transaction(() => {
        const before = getDatabase().prepare('SELECT param_code,param_name,min_value,max_value,unit,enabled FROM industrial_limits WHERE param_code=?').get(parsed.data.paramCode) ?? null;
        const ok = industrialLimitsRepository.deleteLimit(parsed.data.paramCode);
        if (!ok) return false;
        configurationChangeSetService.registerAutoApplied(
          'INDUSTRIAL_LIMIT', parsed.data.paramCode, before, null, actorName(),
        );
        auditRepository.writeAuditLog({
          action_code: 'INDUSTRIAL_LIMIT_DELETE',
          action_target_type: 'industrial_limits',
          action_target_id: 0,
          operator_name: actorName(),
          detail_json: JSON.stringify({ param_code: parsed.data.paramCode }),
        });
        return true;
      })();
      return deleted
        ? ipcOk({ deleted: true })
        : ipcErr(IPC_ERROR_CODES.NOT_FOUND, `未找到 param_code=${parsed.data.paramCode} 的记录`);
    } catch (error) {
      return ipcErr('INDUSTRIAL_LIMIT_MUTATION_FAILED', `物理极值删除失败，已回滚：${(error as Error).message}`);
    }
  });

  // 问题#9：物理极值启用/禁用（软删除语义，与约束规则页操作对齐）
  ipcMain.handle('industrialLimits:setEnabled', (_event, paramCode: unknown, enabled: unknown, capabilityToken?: string) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    const parsed = industrialLimitEnabledSchema.safeParse({ paramCode, enabled });
    if (!parsed.success) return ipcErr(IPC_ERROR_CODES.SCHEMA_VALIDATION_FAILED, parsed.error.issues[0]?.message || '参数校验失败');
    const capErr = consumeCapabilityOrErr(capabilityToken, 'industrialLimits.edit', {
      targetType: 'industrial_limits', operatorName: actorName(),
    });
    if (capErr) return capErr;
    try {
      const ok = getDatabase().transaction(() => {
        const before = getDatabase().prepare('SELECT param_code,param_name,min_value,max_value,unit,enabled FROM industrial_limits WHERE param_code=?').get(parsed.data.paramCode) ?? null;
        const changed = industrialLimitsRepository.setEnabled(parsed.data.paramCode, parsed.data.enabled);
        if (!changed) return false;
        const after = getDatabase().prepare('SELECT param_code,param_name,min_value,max_value,unit,enabled FROM industrial_limits WHERE param_code=?').get(parsed.data.paramCode) ?? null;
        configurationChangeSetService.registerAutoApplied(
          'INDUSTRIAL_LIMIT', parsed.data.paramCode, before, after, actorName(),
        );
        auditRepository.writeAuditLog({
          action_code: 'INDUSTRIAL_LIMIT_UPDATED',
          action_target_type: 'industrial_limits',
          action_target_id: 0,
          operator_name: actorName(),
          detail_json: JSON.stringify({ param_code: parsed.data.paramCode, enabled: parsed.data.enabled }),
        });
        return true;
      })();
      return ok
        ? ipcOk({ enabled: parsed.data.enabled })
        : ipcErr(IPC_ERROR_CODES.NOT_FOUND, `未找到 param_code=${parsed.data.paramCode} 的记录`);
    } catch (error) {
      return ipcErr('INDUSTRIAL_LIMIT_MUTATION_FAILED', `物理极值状态更新失败，已回滚：${(error as Error).message}`);
    }
  });
}
