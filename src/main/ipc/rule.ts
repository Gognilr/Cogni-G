import { makeLogger } from '../logger';
const log = makeLogger('IPC/Rule');
import { ipcMain, BrowserWindow, dialog } from 'electron';
import { IpcContext } from '../ipc-context';
import { ruleRepository } from '../../repositories/rule-repository';
import { recommendationRepository } from '../../repositories/recommendation-repository';
import { mlBridgeService } from '../../services/ml-bridge-service';
import { ruleEngineService } from '../../services/rule-engine-service';
import { expressionRuleService } from '../../services/expression-rule-service';
import { closedLoopService } from '../../services/closed-loop-service';
import { auditRepository } from '../../repositories/audit-repository';
import { getDatabase } from '../database';
import { capabilityManager, CapabilityError, CapabilityExpiredError } from '../ipc-capabilities';
import { consumeCapabilityOrErr } from '../ipc-capability-guard';
import { ipcOk, ipcErr, IPC_ERROR_CODES } from '../ipc-result';
import { EntityAccessError } from '../entity-access-guard';
import { executionFeedbackWorkflowService, FeedbackWorkflowError } from '../../services/execution-feedback-workflow-service';
import { recommendationDecisionWorkflowService, DecisionWorkflowError } from '../../services/recommendation-decision-workflow-service';
import { configurationChangeSetService } from '../../services/configuration-change-set-service';

export function registerRuleHandlers(ctx: IpcContext): void {
  const RULE_EDIT_CAPABILITY = 'rule.expression.edit';
  const KNOWLEDGE_EDIT_CAPABILITY = 'rule:deleteExpertExperience';
  const actorName = (): string => {
    const user = ctx.currentUser();
    return user.display_name || user.username;
  };
  ipcMain.handle('rule:listConstraintRules', (_event, params: any) => {
    return ruleRepository.listConstraintRules(params);
  });

  ipcMain.handle('rule:createConstraintRule', (_event, data: any, capabilityToken?: string) => {
    ctx.requireAdmin();
    const capErr = consumeCapabilityOrErr(capabilityToken, RULE_EDIT_CAPABILITY, { targetType: 'constraint_rule' });
    if (capErr) return capErr;
    return ruleRepository.createConstraintRule(data);
  });

  ipcMain.handle('rule:getConstraintRuleDetail', (_event, ruleId: number) => {
    return ruleRepository.getConstraintRuleDetail(ruleId);
  });

  ipcMain.handle('rule:updateConstraintRule', (_event, ruleId: number, data: any, capabilityToken?: string) => {
    ctx.requireAdmin();
    ctx.assertPositiveInt(ruleId, 'ruleId');
    const capErr = consumeCapabilityOrErr(capabilityToken, RULE_EDIT_CAPABILITY, { targetType: 'constraint_rule', targetId: ruleId });
    if (capErr) return capErr;
    return ruleRepository.updateConstraintRule(ruleId, data);
  });

  // 问题#9：删除约束规则（需 Capability Token 二次确认，与脱敏规则/任务删除一致）
  ipcMain.handle('rule:deleteConstraintRule', (_event, ruleId: number, capabilityToken?: string) => {
    const capErr = consumeCapabilityOrErr(capabilityToken, 'rule:deleteConstraintRule', { targetType: 'constraint_rule', targetId: ruleId });
    if (capErr) return capErr;
    const ok = ruleRepository.deleteConstraintRule(ruleId);
    if (!ok) return ipcErr(IPC_ERROR_CODES.NOT_FOUND, `未找到 id=${ruleId} 的约束规则`);
    auditRepository.writeAuditLog({ action_code: 'CONSTRAINT_RULE_DELETED', action_target_type: 'constraint_rule', action_target_id: ruleId, operator_name: actorName(), detail_json: JSON.stringify({ ruleId }) });
    return ipcOk({ deleted: true });
  });

  // P5-3 驳回沉淀：确认激活草稿规则（需 Capability Token）
  ipcMain.handle('rule:confirmDraftRule', (_event, ruleId: number, capabilityToken?: string) => {
    try { capabilityManager.consume(capabilityToken || '', 'rule:confirmDraftRule'); } catch (e) {
      const err = e as CapabilityError | CapabilityExpiredError;
      return ipcErr(err.errorCode || IPC_ERROR_CODES.CAPABILITY_REQUIRED, err.message);
    }
    const rule = ruleRepository.confirmDraftRule(ruleId);
    if (!rule) return ipcErr(IPC_ERROR_CODES.NOT_FOUND, `未找到 id=${ruleId} 的草稿规则`);
    auditRepository.writeAuditLog({ action_code: 'CONSTRAINT_RULE_DRAFT_CONFIRMED', action_target_type: 'constraint_rule', action_target_id: ruleId, operator_name: actorName(), detail_json: JSON.stringify({ ruleId, rule_code: rule.rule_code }) });
    return ipcOk(rule);
  });

  // P5-3 驳回沉淀：忽略草稿规则（指纹入忽略表，不再重复生成）
  ipcMain.handle('rule:ignoreDraftRule', (_event, ruleId: number) => {
    const ok = ruleRepository.ignoreDraftRule(ruleId);
    if (!ok) return ipcErr(IPC_ERROR_CODES.NOT_FOUND, `未找到 id=${ruleId} 的草稿规则`);
    return ipcOk({ ignored: true });
  });

  // P5-3 驳回沉淀：统计待确认草稿数量（Tab 徽标用）
  ipcMain.handle('rule:countDraftRules', () => {
    return ipcOk({ count: ruleRepository.countDraftRules() });
  });

  // 约束规则导出为 Excel（规则中心"📤 导出"按钮）
  ipcMain.handle('rule:exportConstraintRules', async () => {
    const win = BrowserWindow.getFocusedWindow();
    if (!win) return { ok: false, error: '无法获取活动窗口' };
    try {
      const rules = ruleRepository.listConstraintRules();
      const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const dlg = await dialog.showSaveDialog(win, {
        title: '导出约束规则',
        defaultPath: `gongzhice-constraint-rules-${ts}.xlsx`,
        filters: [{ name: 'Excel 文件', extensions: ['xlsx'] }],
      });
      if (dlg.canceled || !dlg.filePath) return { ok: false, canceled: true };
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const XLSX = require('xlsx');
      const rows = rules.map((r: any) => ({
        rule_code: r.rule_code,
        rule_name: r.rule_name,
        rule_type: r.rule_type,
        target_scope_type: r.target_scope_type,
        target_scope_code: r.target_scope_code,
        trigger_expression: r.trigger_expression,
        lower_bound: r.lower_bound ?? '',
        upper_bound: r.upper_bound ?? '',
        priority_level: r.priority_level,
        hit_action: r.hit_action,
        rule_description: r.rule_description ?? '',
        enabled: r.enabled ? 1 : 0,
      }));
      const ws = XLSX.utils.json_to_sheet(rows);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'ConstraintRules');
      XLSX.writeFile(wb, dlg.filePath);
      auditRepository.writeAuditLog({
        action_code: 'CONSTRAINT_RULES_EXPORTED',
        action_target_type: 'system', action_target_id: 0, operator_name: actorName(),
        detail_json: JSON.stringify({ count: rules.length, file: dlg.filePath }),
      });
      return { ok: true, count: rules.length, filePath: dlg.filePath };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });

  // 从 Excel 批量导入约束规则（规则中心"📥 导入"按钮；rule_code 已存在则跳过）
  ipcMain.handle('rule:importConstraintRules', async () => {
    const win = BrowserWindow.getFocusedWindow();
    if (!win) return { ok: false, error: '无法获取活动窗口' };
    try {
      const dlg = await dialog.showOpenDialog(win, {
        title: '导入约束规则',
        filters: [{ name: 'Excel 文件', extensions: ['xlsx', 'xls'] }],
        properties: ['openFile'],
      });
      if (dlg.canceled || dlg.filePaths.length === 0) return { ok: false, canceled: true };
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const XLSX = require('xlsx');
      const wb = XLSX.readFile(dlg.filePaths[0]);
      const ws = wb.Sheets[wb.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json(ws) as Array<Record<string, unknown>>;
      const existing = new Set(ruleRepository.listConstraintRules().map((r: any) => r.rule_code));
      let imported = 0, skipped = 0;
      const parseBound = (v: unknown): number | null => {
        if (v === '' || v === null || v === undefined) return null;
        const n = parseFloat(String(v));
        return isNaN(n) ? null : n;
      };
      for (const row of rows) {
        const code = String(row.rule_code ?? '').trim();
        if (!code || existing.has(code)) { skipped++; continue; }
        try {
          ruleRepository.createConstraintRule({
            rule_code: code,
            rule_name: String(row.rule_name ?? code),
            rule_type: String(row.rule_type ?? 'hard_constraint') as any,
            target_scope_type: String(row.target_scope_type ?? 'field') as any,
            target_scope_code: String(row.target_scope_code ?? ''),
            trigger_expression: String(row.trigger_expression ?? ''),
            lower_bound: parseBound(row.lower_bound),
            upper_bound: parseBound(row.upper_bound),
            priority_level: String(row.priority_level ?? 'medium') as any,
            hit_action: String(row.hit_action ?? 'block') as any,
            rule_description: row.rule_description ? String(row.rule_description) : null,
            enabled: String(row.enabled ?? '1') === '1' || String(row.enabled).toLowerCase() === 'true',
          } as any);
          existing.add(code);
          imported++;
        } catch { skipped++; }
      }
      auditRepository.writeAuditLog({
        action_code: 'CONSTRAINT_RULES_IMPORTED',
        action_target_type: 'system', action_target_id: 0, operator_name: actorName(),
        detail_json: JSON.stringify({ imported, skipped, file: dlg.filePaths[0] }),
      });
      return { ok: true, imported, skipped };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });

  ipcMain.handle('rule:listExpertExperiences', (_event, params: any) => {
    return ruleRepository.listExpertExperiences(params);
  });

  ipcMain.handle('rule:createExpertExperience', (_event, data: any, capabilityToken?: string) => {
    ctx.requireAdmin();
    const capErr = consumeCapabilityOrErr(capabilityToken, KNOWLEDGE_EDIT_CAPABILITY, { targetType: 'expert_experience' });
    if (capErr) return capErr;
    return ruleRepository.createExpertExperience(data);
  });

  ipcMain.handle('rule:getExpertExperienceDetail', (_event, expId: number) => {
    return ruleRepository.getExpertExperienceDetail(expId);
  });

  ipcMain.handle('rule:updateExpertExperience', (_event, expId: number, data: any, capabilityToken?: string) => {
    ctx.requireAdmin();
    ctx.assertPositiveInt(expId, 'expId');
    const capErr = consumeCapabilityOrErr(capabilityToken, KNOWLEDGE_EDIT_CAPABILITY, { targetType: 'expert_experience', targetId: expId });
    if (capErr) return capErr;
    return ruleRepository.updateExpertExperience(expId, data);
  });

  // 问题#12：删除专家经验（需 Capability Token 二次确认，与约束规则/脱敏规则删除一致）
  ipcMain.handle('rule:deleteExpertExperience', (_event, expId: number, capabilityToken?: string) => {
    const capErr = consumeCapabilityOrErr(capabilityToken, 'rule:deleteExpertExperience', { targetType: 'expert_experience', targetId: expId });
    if (capErr) return capErr;
    const ok = ruleRepository.deleteExpertExperience(expId);
    if (!ok) return ipcErr(IPC_ERROR_CODES.NOT_FOUND, `未找到 id=${expId} 的专家经验`);
    auditRepository.writeAuditLog({ action_code: 'EXPERT_EXPERIENCE_DELETED', action_target_type: 'expert_experience', action_target_id: expId, operator_name: actorName(), detail_json: JSON.stringify({ expId }) });
    return ipcOk({ deleted: true });
  });

  ipcMain.handle('rule:listCaseReviews', (_event, params: any) => {
    return ruleRepository.listCaseReviews(params);
  });

  ipcMain.handle('rule:createCaseReviewFromTask', (_event, taskId: number) => {
    ctx.assertPositiveInt(taskId, 'taskId');
    ctx.assertEntityAccess('task', taskId, 'write');
    return closedLoopService.createCaseReviewFromTask(taskId);
  });

  ipcMain.handle('rule:updateCaseReview', (_event, caseId: number, data: any, capabilityToken?: string) => {
    ctx.requireAdmin();
    ctx.assertPositiveInt(caseId, 'caseId');
    const capErr = consumeCapabilityOrErr(capabilityToken, KNOWLEDGE_EDIT_CAPABILITY, { targetType: 'case_review', targetId: caseId });
    if (capErr) return capErr;
    return ruleRepository.updateCaseReview(caseId, data);
  });

  ipcMain.handle('rule:getCaseReviewDetail', (_event, caseId: number) => {
    return ruleRepository.getCaseReviewDetail(caseId);
  });

  ipcMain.handle('rule:markCaseAsGoldenTask', (_event, caseId: number) => {
    return ruleRepository.markCaseAsGoldenTask(caseId);
  });

  ipcMain.handle('rule:deleteCaseReview', (_event, caseId: number, capabilityToken?: string) => {
    ctx.requireAdmin();
    ctx.assertPositiveInt(caseId, 'caseId');
    const capErr = consumeCapabilityOrErr(capabilityToken, KNOWLEDGE_EDIT_CAPABILITY, { targetType: 'case_review', targetId: caseId });
    if (capErr) return capErr;
    return ruleRepository.deleteCaseReview(caseId);
  });

  // ── V5.3 E1 表达式约束规则 CRUD（规则引擎 2.0，跨字段关系）──────────────────
  // list/save 无 token（对齐 createConstraintRule/updateConstraintRule 同级别）；
  // delete 需 Capability Token 二次确认（对齐 deleteConstraintRule）。
  ipcMain.handle('rule:listExpressionRules', (_event, processCode?: string | null) => {
    try {
      return ipcOk(expressionRuleService.list(processCode));
    } catch (e) {
      return ipcErr(IPC_ERROR_CODES.INTERNAL_ERROR, (e as Error).message);
    }
  });

  ipcMain.handle('rule:saveExpressionRule', (_event, input: any, capabilityToken?: string) => {
    try {
      ctx.requireAuth();
      const capErr = consumeCapabilityOrErr(capabilityToken, 'rule.expression.edit', { targetType: 'expression_rule', targetId: typeof input?.id === 'number' ? input.id : 0 });
      if (capErr) return capErr;
      const before = typeof input?.id === 'number' ? (getDatabase().prepare(`SELECT id,name,process_code,expr_json,severity,enabled FROM expression_rules WHERE id=?`).get(input.id) ?? null) : null;
      const view = expressionRuleService.save(input);
      auditRepository.writeAuditLog({ action_code: input?.id ? 'EXPRESSION_RULE_UPDATED' : 'EXPRESSION_RULE_CREATED', action_target_type: 'expression_rule', action_target_id: view.id, operator_name: actorName(), detail_json: JSON.stringify({ id: view.id, name: view.name, severity: view.severity, process_code: view.process_code }) });
      // G3c §3.3①：规则直接编辑落库后补记 auto-applied 变更集（防审计黑洞）。
      try { const after = getDatabase().prepare(`SELECT id,name,process_code,expr_json,severity,enabled FROM expression_rules WHERE id=?`).get(view.id) ?? null; configurationChangeSetService.registerAutoApplied('RULE', String(view.id), before, after, actorName()); } catch { /* 登记失败不阻断 */ }
      return ipcOk(view);
    } catch (e) {
      return ipcErr(IPC_ERROR_CODES.SCHEMA_VALIDATION_FAILED, (e as Error).message);
    }
  });

  ipcMain.handle('rule:deleteExpressionRule', (_event, ruleId: number, capabilityToken?: string) => {
    const capErr = consumeCapabilityOrErr(capabilityToken, 'rule:deleteExpressionRule', { targetType: 'expression_rule', targetId: ruleId });
    if (capErr) return capErr;
    const beforeRule = getDatabase().prepare(`SELECT id,name,process_code,expr_json,severity,enabled FROM expression_rules WHERE id=?`).get(ruleId) ?? null;
    const ok = expressionRuleService.delete(ruleId);
    if (!ok) return ipcErr(IPC_ERROR_CODES.NOT_FOUND, `未找到 id=${ruleId} 的表达式约束规则`);
    auditRepository.writeAuditLog({ action_code: 'EXPRESSION_RULE_DELETED', action_target_type: 'expression_rule', action_target_id: ruleId, operator_name: actorName(), detail_json: JSON.stringify({ ruleId }) });
    try { configurationChangeSetService.registerAutoApplied('RULE', String(ruleId), beforeRule, null, actorName()); } catch { /* 登记失败不阻断 */ }
    return ipcOk({ deleted: true });
  });

  ipcMain.handle('rule:checkMLOutput', (_event, taskId: number, mlPrediction: any) => {
    ctx.assertPositiveInt(taskId, 'taskId');
    ctx.assertEntityAccess('task', taskId, 'execute');
    return ruleEngineService.checkMLOutput(taskId, mlPrediction);
  });

  ipcMain.handle('rule:checkRestored', (_event, taskId: number, restoredResult: any) => {
    ctx.assertPositiveInt(taskId, 'taskId');
    ctx.assertEntityAccess('task', taskId, 'execute');
    return ruleEngineService.checkRestoredRecommendations(taskId, restoredResult);
  });

  // ── 推荐与决策 IPC ────────────────────────────────────────────────────────

  ipcMain.handle('recommendation:listByTask', (_event, taskId: number) => {
    ctx.assertPositiveInt(taskId, 'taskId');
    ctx.assertEntityAccess('task', taskId, 'read');
    return recommendationRepository.listRecommendationsByTask(taskId);
  });

  ipcMain.handle('recommendation:getDetail', (_event, recommendationId: number) => {
    ctx.assertPositiveInt(recommendationId, 'recommendationId');
    ctx.assertEntityAccess('recommendation', recommendationId, 'read');
    return recommendationRepository.getRecommendationDetail(recommendationId);
  });

  ipcMain.handle('recommendation:decide', async (_event, firstArg: any, secondArg?: any) => {
    if (firstArg === null || firstArg === undefined) throw new Error('recommendation:decide 缺少参数');
    // 兼容两种调用方式：
    //   新版（单对象）：decide({ recommendation_id, expert_decision_status, ... })
    //   旧版（两参数，Trae 回退后可能出现）：decide(recommendationId, params)
    let recommendation_id: number;
    let rest: Record<string, unknown>;
    if (firstArg !== null && typeof firstArg === 'object' && 'recommendation_id' in firstArg) {
      const { recommendation_id: rid, ...r } = firstArg;
      recommendation_id = rid;
      rest = r;
    } else {
      // 旧版：firstArg 是 number，secondArg 是 params 对象
      recommendation_id = firstArg;
      rest = secondArg ?? {};
    }
    ctx.assertPositiveInt(recommendation_id, 'recommendation_id');
    ctx.assertEntityAccess('recommendation', recommendation_id, 'write');
    const user = ctx.currentUser();
    const workflowResult = recommendationDecisionWorkflowService.decide({ recommendation_id, ...(rest as any) }, {
      userId: user.id, name: user.display_name || user.username, role: user.role,
    });
    const decideResult = Object.assign(workflowResult.recommendation, {
      idempotent: workflowResult.idempotent, idempotency_key: workflowResult.idempotencyKey,
    });

    // DR-8：驳回路径 → 解析 rejection_tags_json，异步触发 BBN CPT 增量更新
    // 仅当 expert_decision_status === 'rejected' 且有 rejection_tags 时触发
    const status = (rest.expert_decision_status ?? (rest as any).status) as string | undefined;
    if (status === 'rejected' && !workflowResult.idempotent) {
      const tagsRaw = rest.rejection_tags_json as string | undefined;
      if (tagsRaw) {
        try {
          const tags: Array<{ parent?: string; child?: string; label?: string; category?: string; field_code?: string }> = JSON.parse(tagsRaw);
          // 每条标签 = {label: 子项, category: 大类}；以 category→label 构建 BBN 边
          for (const tag of tags) {
            const parent = tag.parent ?? tag.category ?? '';
            const child  = tag.child  ?? tag.label    ?? '';
            const fieldCode = typeof tag.field_code === 'string' && tag.field_code.trim() ? tag.field_code.trim() : null;
            if (parent && child) {
              // 异步触发，不阻塞主 decide 响应
              mlBridgeService.updateBbn(parent, child, 'expert_rejection').then(async mlResult => {
                if (mlResult.ok && mlResult.new_p_value !== undefined) {
                  const db = getDatabase();
                  db.prepare(`
                    INSERT INTO causal_edges (parent, child, p_value, sample_count, edge_type, field_code, updated_at)
                    VALUES (?, ?, ?, ?, 'inferred', ?, datetime('now'))
                    ON CONFLICT(parent, child) DO UPDATE SET
                      p_value      = excluded.p_value,
                      sample_count = excluded.sample_count,
                      field_code   = COALESCE(excluded.field_code, causal_edges.field_code),
                      updated_at   = excluded.updated_at
                  `).run(parent, child, mlResult.new_p_value, mlResult.new_sample_count ?? 1, fieldCode);
                }
              }).catch(err => {
                log.warn(`[BBN] 异步 CPT 更新失败（忽略）: ${err}`);
              });
            }
          }
        } catch (parseErr) {
          log.warn(`[BBN] rejection_tags_json 解析失败（忽略）: ${parseErr}`);
        }
      }
    }

    // P5-3 驳回沉淀：每次驳回后异步检查是否需生成草稿规则（不阻塞主响应）
    if (status === 'rejected' && !workflowResult.idempotent) {
      Promise.resolve().then(() => {
        try {
          const patterns = recommendationRepository.aggregateRejectionPatterns(20);
          ruleRepository.checkAndSeedRejectionDrafts(patterns);
        } catch (e) {
          log.warn(`[P5-3] 驳回沉淀检查失败（忽略）: ${e}`);
        }
      });
    }

    return decideResult;
  });

  ipcMain.handle('recommendation:decideBatch', (_event, inputs: any[]) => {
    if (!Array.isArray(inputs) || inputs.length === 0) return ipcErr('INVALID_PARAM', '批量决策不能为空');
    const user = ctx.currentUser();
    for (const input of inputs) {
      ctx.assertPositiveInt(input?.recommendation_id, 'recommendation_id');
      ctx.assertEntityAccess('recommendation', input.recommendation_id, 'write');
    }
    return ipcOk(recommendationDecisionWorkflowService.decideBatch(inputs, {
      userId: user.id, name: user.display_name || user.username, role: user.role,
    }));
  });

  const submitExecutionFeedback = (params: any) => {
    ctx.assertPositiveInt(params?.task_id, 'task_id');
    const taskAccess = ctx.assertEntityAccess('task', params.task_id, 'write');
    if (params.recommendation_id !== null && params.recommendation_id !== undefined) {
      ctx.assertPositiveInt(params.recommendation_id, 'recommendation_id');
      const recommendationAccess = ctx.assertEntityAccess('recommendation', params.recommendation_id, 'write');
      if (recommendationAccess.root_kind !== 'task' || recommendationAccess.root_id !== taskAccess.root_id) {
        const actor = ctx.currentUser();
        auditRepository.writeAuditLog({
          action_code: 'entity_access_refused',
          action_target_type: 'recommendation',
          action_target_id: params.recommendation_id,
          operator_name: actor.username,
          detail_json: JSON.stringify({
            actor_user_id: actor.id,
            operation: 'write',
            target_type: 'recommendation',
            target_id: params.recommendation_id,
            reason: 'root_mismatch',
          }),
        });
        throw new EntityAccessError('ENTITY_ACCESS_DENIED', '反馈任务与建议不属于同一任务');
      }
    }
    const user = ctx.currentUser();
    return executionFeedbackWorkflowService.submit(params, {
      userId: user.id, name: user.display_name || user.username, role: user.role,
    });
  };

  ipcMain.handle('workflow:submitExecutionFeedback', (_event, params: any) => {
    try { return ipcOk(submitExecutionFeedback(params)); }
    catch (e) {
      if (e instanceof FeedbackWorkflowError) return ipcErr(e.errorCode, e.message);
      throw e;
    }
  });

  // 兼容旧调用方，但不再保留可绕过状态推进、审计与回滚的独立写路径。
  ipcMain.handle('recommendation:saveFeedback', (_event, params: any) => submitExecutionFeedback(params));

  ipcMain.handle('recommendation:getFeedbacks', (_event, taskId: number) => {
    ctx.assertPositiveInt(taskId, 'taskId');
    ctx.assertEntityAccess('task', taskId, 'read');
    return recommendationRepository.getExecutionFeedbacksByTask(taskId);
  });

  // ── 闭环服务 IPC ──────────────────────────────────────────────────────────

  ipcMain.handle('loop:generateDeviationSummary', (_event, taskId: number) => {
    ctx.assertPositiveInt(taskId, 'taskId');
    ctx.assertEntityAccess('task', taskId, 'read');
    return closedLoopService.generateDeviationSummary(taskId);
  });

  ipcMain.handle('loop:generateExperienceDrafts', (_event, taskId: number) => {
    ctx.assertPositiveInt(taskId, 'taskId');
    ctx.assertEntityAccess('task', taskId, 'read');
    return closedLoopService.generateExperienceDrafts(taskId);
  });

  ipcMain.handle('loop:completeReview', (_event, taskId: number, _operatorName: string) => {
    ctx.assertPositiveInt(taskId, 'taskId');
    ctx.assertEntityAccess('task', taskId, 'execute');
    return closedLoopService.completeReview(taskId, actorName());
  });

  ipcMain.handle('loop:convertDraftToExperience', (_event, draft: any, _ownerName: string) => {
    ctx.assertPositiveInt(draft?.source_task_id, 'source_task_id');
    ctx.assertEntityAccess('task', draft.source_task_id, 'read');
    return closedLoopService.convertDraftToExperience(draft, actorName());
  });
}
