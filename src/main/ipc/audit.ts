import { ipcMain, dialog } from 'electron';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { z } from 'zod';
import { IpcContext } from '../ipc-context';
import { getDatabase } from '../database';
import { auditRepository } from '../../repositories/audit-repository';
import { auditPdfService } from '../../services/audit-pdf-service';
import { desensitizationService } from '../../services/desensitization-service';
import { desensitizationPipeline } from '../../services/desensitization-pipeline';
import { dbReadWorkerService, resolveWorkerDatabasePath } from '../db-read-worker-service';
import { taskRepository } from '../../repositories/task-repository';
import { processRepository } from '../../repositories/process-repository';
import { promptTemplateRepository } from '../../repositories/prompt-template-repository';
import { settingsRepository } from '../../repositories/settings-repository';
import { industrialLimitsRepository } from '../../repositories/industrial-limits-repository';
import { promptRenderingService } from '../../services/prompt-rendering-service';
import { capabilityManager, CapabilityError, CapabilityExpiredError } from '../ipc-capabilities';
import { consumeCapabilityOrErr } from '../ipc-capability-guard';
import { v2ProtocolAdapter, V2SchemaValidationError } from '../../services/v2-protocol-adapter';
import { ipcOk, ipcErr, IPC_ERROR_CODES } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { complianceReportService } from '../../services/compliance-report-service';
import { configurationChangeSetService, ConfigurationDomain } from '../../services/configuration-change-set-service';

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
  ipcMain.handle('audit:listAuditLogs', (_event, params: { limit?: number; offset?: number } = {}) => {
    const adminErr = requireAuditAdmin(); if (adminErr) return adminErr;
    return auditRepository.listAuditLogs(params || {});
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
    ctx.assertPositiveInt(id, 'id');
    const capErr = consumeCapabilityOrErr(capabilityToken, 'audit:deleteDesensitizationRule', { targetType: 'desensitization_rule', targetId: id });
    if (capErr) return capErr;
    const ok = auditRepository.deleteDesensitizationRule(id);
    if (!ok) return ipcErr(IPC_ERROR_CODES.NOT_FOUND, `未找到 id=${id} 的脱敏规则`);
    auditRepository.writeAuditLog({ action_code: 'DESEN_RULE_DELETED', action_target_type: 'desensitization_rule', action_target_id: id, operator_name: actorName(), detail_json: JSON.stringify({ id }) });
    return ipcOk({ deleted: true });
  });

  ipcMain.handle('audit:upsertRuleForField', (_event, category: string, fieldCode: string, strategyType: string, allowExternalSend: boolean, configJson?: string) => {
    // I3：直接决定单字段 allowExternalSend（是否允许出境），高敏感外发边界，仅管理员。
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    return auditRepository.upsertRuleForField(category, fieldCode, strategyType, allowExternalSend, configJson);
  });

  ipcMain.handle('audit:listStrategyTemplates', () => {
    return auditRepository.listStrategyTemplates();
  });

  ipcMain.handle('audit:createStrategyTemplate', (_event, data: any) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    return auditRepository.createStrategyTemplate(data);
  });

  ipcMain.handle('audit:updateStrategyTemplate', (_event, id: number, data: any) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    return auditRepository.updateStrategyTemplate(id, data);
  });

  // F6：策略模板按任务类型激活映射 IPC
  ipcMain.handle('audit:listTemplateActivations', () => {
    return auditRepository.listTemplateActivations();
  });

  ipcMain.handle('audit:activateTemplateForTaskType', (_event, taskType: string, templateId: number, _operator: string) => {
    ctx.requireAdmin(); // I3：脱敏策略模板按任务类型激活=外发脱敏边界配置，管理员限定（原仅 requireAuth）
    const operator = actorName();
    auditRepository.activateTemplateForTaskType(taskType, templateId, operator);
    auditRepository.writeAuditLog({
      action_code: 'STRATEGY_TEMPLATE_ACTIVATED',
      action_target_type: 'system', action_target_id: 0, operator_name: operator || '未知',
      detail_json: JSON.stringify({ task_type: taskType, template_id: templateId }),
    });
    return { ok: true };
  });

  ipcMain.handle('audit:deactivateTemplateForTaskType', (_event, taskType: string, _operator: string) => {
    ctx.requireAdmin(); // I3：同 activate，管理员限定
    const operator = actorName();
    const changed = auditRepository.deactivateTemplateForTaskType(taskType);
    if (changed) auditRepository.writeAuditLog({
      action_code: 'STRATEGY_TEMPLATE_DEACTIVATED',
      action_target_type: 'system', action_target_id: 0, operator_name: operator || '未知',
      detail_json: JSON.stringify({ task_type: taskType }),
    });
    return { ok: true, changed };
  });

  ipcMain.handle('audit:getActiveTemplateForTaskType', (_event, taskType: string) => {
    return { template_id: auditRepository.getActiveTemplateIdForTaskType(taskType) };
  });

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

  // G7: 组合重识别风险计算（基于外发字段数的 k-匿名性估算）
  ipcMain.handle('audit:computeReidentificationRisk', (_event, taskId: number) => {
    // 权限错误必须在降级 catch 之外抛出，不能伪装成 low risk。
    ctx.assertEntityAccess('task', taskId, 'execute');
    try {
      const { auditRepository: ar } = require('../../repositories/audit-repository');
      const mappings = ar.listTaskFieldMappings(taskId) as Array<{ strategy_type: string }>;
      // 外发字段数 = 非 P0_BLOCK 的映射数
      const externalCount = mappings.filter(m => m.strategy_type !== 'P0_BLOCK').length;
      return desensitizationPipeline.computeReidentificationRisk(taskId, externalCount);
    } catch (e) {
      return {
        available: false,
        risk_score: 1,
        risk_level: 'high',
        quasi_id_count: 0,
        k_anonymity_estimate: 1,
        evidence_event_count: 0,
        independent_batch_count: 0,
        duplicate_event_count: 0,
        time_span_days: 0,
        explanation: `重识别风险证据计算失败，已按高风险处理：${String(e)}`,
      };
    }
  });

  // ─── 脱敏 IPC ──────────────────────────────────────────────────────────────

  ipcMain.handle('desensitization:preview', (_event, taskId: number) => {
    ctx.assertEntityAccess('task', taskId, 'read');
    return desensitizationService.previewDesensitizedPayload(taskId);
  });

  // V6.8 S1-2：该任务所在工艺是否已有过「人工确认的完整外发」（审计 OUTBOUND_PREVIEW_CONFIRMED 关联任务的工艺）。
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

  ipcMain.handle('desensitization:previewFull', (_event, taskId: number) => {
    // 在读取任务详情、构建 prompt 和运行脱敏管线前完成实体授权。
    ctx.assertEntityAccess('task', taskId, 'execute');
    const task = taskRepository.getTaskById(taskId);
    const taskDetail = processRepository.getTaskDetail(taskId);

    let promptText: string | null = null;
    let templateName: string | null = null;

    if (task && taskDetail) {
      const activeTemplate = promptTemplateRepository.getActiveTemplate(task.task_type as any);
      if (activeTemplate) {
        templateName = (activeTemplate as any).template_name || activeTemplate.template_code;
        const activeVersion = promptTemplateRepository.getPromptTemplateVersionDetail(
          activeTemplate.template_code,
          activeTemplate.active_version_no
        );
        if (activeVersion) {
          try {
            const rendered = promptRenderingService.renderTemplate(activeVersion, taskDetail);
            promptText = rendered.rendered_text;
          } catch { /* ignore */ }
        }
      }
    }

    // P4-2: 保真度评分 — 构建上下文包、运行脱敏、计算三分量保真度分
    // V6.8 Z1（R5）：逐项预览取自本次真实管线运行写下的映射，与实际出境同一口径。
    // 管线跑不起来时不再退回模拟算法——那会把「从未算过的值」当成将要发出去的值展示。
    let fidelity: import('../../services/desensitization-pipeline').FidelityScoreResult | null = null;
    if (!taskDetail) return null;
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { taskContextBuilder } = require('../../services/task-context-builder') as
      { taskContextBuilder: { build(d: typeof taskDetail): import('../../shared/types').TaskContextPackage } };
    const contextPkg = taskContextBuilder.build(taskDetail);
    const desensitizedPkg = desensitizationPipeline.desensitize(taskId, contextPkg);
    try {
      fidelity = desensitizationPipeline.computeFidelityScore(contextPkg, desensitizedPkg);
    } catch { /* ignore — fidelity 是增强信息，不影响主流程 */ }

    const fieldPreview = desensitizationService.previewFromPipelineRun(taskId);
    return fieldPreview ? { ...fieldPreview, prompt_text: promptText, template_name: templateName, fidelity } : null;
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
    const { settingsRepository: sr } = require('../../repositories/settings-repository');
    const taskDetail = processRepository.getTaskDetail(taskId);
    if (!taskDetail) throw new Error('任务详情获取失败');
    const contextPkg = taskContextBuilder.build(taskDetail);
    // 读取激活的脱敏策略模板
    const storedTemplateId = sr.get('active_strategy_template_id');
    const templateId = (storedTemplateId && storedTemplateId.trim() !== '')
      ? parseInt(storedTemplateId, 10) || undefined
      : undefined;
    return desensitizationPipeline.desensitize(taskId, contextPkg, { templateId });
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

  /**
   * V6.4 R3 · 批量分级通道的留痕范围（**明确声明，不是遗漏**）。
   *
   * `field:batchSet` / `field:markEconomicConfidential` / `field:importSafetyCsv` 三个
   * **批量**通道只写 `audit_logs`，**不补记 APPLIED 变更集逐行快照**。单条通道
   * （setClassification / deleteClassification / toggleClassificationEnabled）则两者都有。
   *
   * 取舍理由：这三个通道的 repository 方法是整批写入的，要拿到逐条 before/after 必须改
   * 其签名（返回逐行前后值），属独立改动面；而按整批登记一条汇总快照又会让
   * `before_json`/`after_json` 失去"这一行改前改后是什么"的语义——那正是快照的全部价值。
   *
   * **已知代价**：`audit_logs` 会被归档服务按 90 天清理，因此这三个通道的痕迹是**有期限的**，
   * 而变更集台账不归档。若将来需要长期可追溯的批量分级历史，正确做法是改 repository
   * 取逐行前后值后补记，而不是给归档开豁免。
   */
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
      auditRepository.batchUpsertFieldClassifications(items);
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
      const csv = parseCsvText(fs.readFileSync(filePaths[0], 'utf-8'));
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
      if (classRows.length) auditRepository.batchUpsertFieldClassifications(classRows);
      const limitCount = limitRows.length ? industrialLimitsRepository.batchUpsert(limitRows) : 0;
      let operator = '系统';
      try { operator = ctx.currentUser().username; } catch { /* 未登录回落 */ }
      auditRepository.writeAuditLog({
        action_code: 'SAFETY_BATCH_IMPORTED',
        action_target_type: 'field_classification',
        action_target_id: 0,
        operator_name: operator,
        detail_json: JSON.stringify({ classifications: classRows.length, limits: limitCount }),
      });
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
