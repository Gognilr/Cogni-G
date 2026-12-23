import { makeLogger } from '../logger';
const log = makeLogger('IPC/Rule');
import { mlEngineOrchestrator } from '../../services/ml-engine-orchestrator';
import { ipcMain, BrowserWindow, dialog } from 'electron';
import { inputQualityGradeByField } from '../../services/task-value-evidence-service';
import { z, type ZodType } from 'zod';
import { IpcContext } from '../ipc-context';
import { ruleRepository } from '../../repositories/rule-repository';
import { recommendationRepository } from '../../repositories/recommendation-repository';
import { readRejectionReasons } from '../../shared/contracts/rejection-reasons';
import { ruleEngineService } from '../../services/rule-engine-service';
import { expressionRuleService } from '../../services/expression-rule-service';
import { closedLoopService } from '../../services/closed-loop-service';
import { experienceDraftService, ExperienceDraftError } from '../../services/experience-draft-service';
import { auditRepository } from '../../repositories/audit-repository';
import { getDatabase } from '../database';
import { IPC_POLICIES } from '../ipc-capabilities';
import { consumeCapabilityOrErr } from '../ipc-capability-guard';
import { ipcOk, ipcErr, IPC_ERROR_CODES, type IpcResult } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { applyInlineBoundaryUpdate, dryRunBoundaryOnRecentTasks } from '../../services/boundary-inline-update-service';
import { EntityAccessError } from '../entity-access-guard';
import { executionFeedbackWorkflowService, FeedbackWorkflowError } from '../../services/execution-feedback-workflow-service';
import { recommendationDecisionWorkflowService, DecisionWorkflowError } from '../../services/recommendation-decision-workflow-service';
import { recommendationActionService, RecommendationActionError } from '../../services/recommendation-action-service';
import { ACTION_DIRECTIONS } from '../../shared/contracts/recommendation-action';
import { configurationChangeSetService } from '../../services/configuration-change-set-service';
import {
  constraintRuleGovernanceService,
  ConstraintRuleMutationSchema,
  ConstraintRulePatchSchema,
  RuleGovernanceError,
} from '../../services/constraint-rule-governance-service';
import { safeXlsxIngestionService, xlsxRowsToRecords } from '../../services/safe-xlsx-ingestion-service';
import { parameterBoundaryCardService } from '../../services/parameter-boundary-card-service';
import { boundaryConflictService } from '../../services/boundary-conflict-service';
import { productionBatchAccessService } from '../../services/production-batch-access-service';
import { ExperienceType } from '../../shared/enums';

const RecommendationActionPackageSchema = z.object({
  recommendation_id: z.number().int().positive(),
  target_value: z.number().finite().nullable().optional(),
  target_min: z.number().finite().nullable().optional(),
  target_max: z.number().finite().nullable().optional(),
  unit: z.string().trim().max(128).nullable().optional(),
  direction: z.enum(ACTION_DIRECTIONS).optional(),
  step_limit: z.number().finite().positive().nullable().optional(),
  max_rate: z.number().finite().positive().nullable().optional(),
  steps: z.array(z.record(z.string(), z.unknown())).min(1).max(64),
  observation: z.object({
    duration_minutes: z.number().finite().positive(),
    monitor_field_codes: z.array(z.string().trim().min(1).max(128)).min(1).max(128),
  }).strict(),
  stop_conditions: z.array(z.record(z.string(), z.unknown())).min(1).max(64),
  rollback_conditions: z.array(z.record(z.string(), z.unknown())).min(1).max(64),
  prerequisites: z.object({
    interlocks: z.array(z.string().trim().min(1).max(256)).max(64),
    permits: z.array(z.string().trim().min(1).max(256)).max(64),
  }).strict(),
  owner: z.object({
    user_id: z.number().int().positive().nullable().optional(),
    name: z.string().trim().min(1).max(128),
    role: z.string().trim().max(128).nullable().optional(),
  }).strict(),
  approval_evidence: z.object({
    decision_id: z.string().trim().min(1).max(256),
    evidence_snapshot_id: z.string().trim().max(256).nullable().optional(),
    proof_receipt_id: z.string().trim().max(256).nullable().optional(),
  }).strict(),
}).strict();

export function registerRuleHandlers(ctx: IpcContext): void {
  const MAX_RULE_IMPORT_FILE_BYTES = 10 * 1024 * 1024;
  const KNOWLEDGE_EDIT_CAPABILITY = 'rule:deleteExpertExperience';
  const positiveRuleIdSchema = z.object({ ruleId: z.number().int().positive() }).strict();
  const positiveExperienceIdSchema = z.object({ expId: z.number().int().positive() }).strict();
  const positiveCaseIdSchema = z.object({ caseId: z.number().int().positive() }).strict();
  const importPreviewIdSchema = z.object({
    previewId: z.guid(),
    skipRows: z.array(z.number().int().min(2).max(1_001)).max(1_000).optional(),
  }).strict();
  const actorName = (): string => {
    const user = ctx.currentUser();
    return user.display_name || user.username;
  };
  const requireAdminOrErr = () => {
    try {
      ctx.requireAdmin();
      return null;
    } catch (error) {
      return ipcErr(IPC_ERROR_CODES.UNAUTHORIZED, (error as Error).message);
    }
  };
  /**
   * V6.4 R3：约束规则直改的 before/after 快照。
   *
   * **列必须与 `configuration-change-set-service.readTruth()` 的 CONSTRAINT_RULE 分支逐字一致**——
   * 两处取不同列会让同一条规则的"直改快照"和"变更集快照"形状不同，
   * 后续任何 before/after 比对都会把这种差异误判成真实改动。
   */
  const readConstraintTruth = (ruleCode: string): Record<string, unknown> | null => {
    return (getDatabase().prepare(
      `SELECT rule_code,rule_name,rule_type,target_scope_type,target_scope_code,
              trigger_expression,lower_bound,upper_bound,priority_level,hit_action,
              rule_description,enabled,pack_id,source
         FROM constraint_rules WHERE rule_code=?`,
    ).get(ruleCode) as Record<string, unknown> | undefined) ?? null;
  };
  const authorizeConstraintMutation = <T>(
    channel: string,
    schema: ZodType<T>,
    input: unknown,
    capabilityToken: string | undefined,
    targetId = 0,
  ): { ok: true; data: T } | { ok: false; result: IpcResult<never> } => {
    const adminErr = requireAdminOrErr();
    if (adminErr) return { ok: false, result: adminErr };
    const parsed = parseIpcInput(schema, input);
    if (!parsed.ok) return { ok: false, result: parsed.result };
    const policy = IPC_POLICIES[channel];
    if (!policy || policy.auth !== 'admin' || !policy.capabilityOp) {
      return {
        ok: false,
        result: ipcErr(IPC_ERROR_CODES.INTERNAL_ERROR, `IPC policy 未登记: ${channel}`),
      };
    }
    const capErr = consumeCapabilityOrErr(capabilityToken, policy.capabilityOp, {
      targetType: 'constraint_rule',
      targetId,
      operatorName: actorName(),
    });
    if (capErr) return { ok: false, result: capErr };
    return { ok: true, data: parsed.data };
  };
  const governanceFailure = (error: unknown, fallbackCode: string) => {
    const typed = error as RuleGovernanceError | (Error & { errorCode?: string });
    return ipcErr(typed.errorCode || fallbackCode, typed.message || '规则治理操作失败');
  };
  ipcMain.handle('rule:listConstraintRules', (_event, params: any) => {
    return ruleRepository.listConstraintRules(params);
  });

  ipcMain.handle('rule:createConstraintRule', (_event, data: unknown, capabilityToken?: string) => {
    const auth = authorizeConstraintMutation(
      'rule:createConstraintRule', ConstraintRuleMutationSchema, data, capabilityToken,
    );
    if (!auth.ok) return auth.result;
    try {
      // V6.4 R3：约束规则此前只写 audit_logs、不留变更集台账（`audit_logs` 会被 90 天归档
      // 清理，台账不会）。这里在外层再包一个事务——service 内部的 db.transaction 会因此
      // 降级为 SAVEPOINT，补记与主写入仍在同一事务，"规则改了、痕迹没留下"不可能发生。
      const saved = getDatabase().transaction(() => {
        const created = constraintRuleGovernanceService.createConstraintRule(auth.data, ctx.actor());
        configurationChangeSetService.registerAutoApplied(
          'CONSTRAINT_RULE', created.rule_code, null, readConstraintTruth(created.rule_code), actorName(),
        );
        return created;
      })();
      return ipcOk(saved);
    } catch (error) {
      return governanceFailure(error, 'RULE_MUTATION_FAILED');
    }
  });

  ipcMain.handle('rule:getConstraintRuleDetail', (_event, ruleId: number) => {
    return ruleRepository.getConstraintRuleDetail(ruleId);
  });

  ipcMain.handle('rule:updateConstraintRule', (_event, ruleId: number, data: unknown, capabilityToken?: string) => {
    const adminErr = requireAdminOrErr();
    if (adminErr) return adminErr;
    const structural = parseIpcInput(
      z.object({ ruleId: z.number().int().positive(), patch: ConstraintRulePatchSchema }).strict(),
      { ruleId, patch: data },
    );
    if (!structural.ok) return structural.result;
    try {
      constraintRuleGovernanceService.validateUpdateInput(structural.data.ruleId, structural.data.patch);
    } catch (error) {
      return governanceFailure(error, 'RULE_MUTATION_FAILED');
    }
    const auth = authorizeConstraintMutation(
      'rule:updateConstraintRule',
      z.object({ ruleId: z.number().int().positive(), patch: ConstraintRulePatchSchema }).strict(),
      structural.data,
      capabilityToken,
      ruleId,
    );
    if (!auth.ok) return auth.result;
    try {
      const updated = getDatabase().transaction(() => {
        const prevCode = (ruleRepository.getConstraintRuleDetail(auth.data.ruleId) || {}).rule_code || null;
        const before = prevCode ? readConstraintTruth(prevCode) : null;
        const result = constraintRuleGovernanceService.updateConstraintRule(
          auth.data.ruleId,
          auth.data.patch,
          ctx.actor(),
        );
        const code = (ruleRepository.getConstraintRuleDetail(auth.data.ruleId) || {}).rule_code || prevCode;
        if (code) {
          configurationChangeSetService.registerAutoApplied(
            'CONSTRAINT_RULE', code, before, readConstraintTruth(code), actorName(),
          );
        }
        return result;
      })();
      return ipcOk(updated);
    } catch (error) {
      return governanceFailure(error, 'RULE_MUTATION_FAILED');
    }
  });

  // P0-A：全局约束规则 mutation 统一走 admin + Zod + 声明式 capability policy。
  ipcMain.handle('rule:deleteConstraintRule', (_event, ruleId: number, capabilityToken?: string) => {
    const auth = authorizeConstraintMutation(
      'rule:deleteConstraintRule', positiveRuleIdSchema, { ruleId }, capabilityToken, ruleId,
    );
    if (!auth.ok) return auth.result;
    try {
      const removed = getDatabase().transaction(() => {
        const code = (ruleRepository.getConstraintRuleDetail(auth.data.ruleId) || {}).rule_code || null;
        const before = code ? readConstraintTruth(code) : null;
        const result = constraintRuleGovernanceService.deleteConstraintRule(auth.data.ruleId, ctx.actor());
        if (code) {
          configurationChangeSetService.registerAutoApplied('CONSTRAINT_RULE', code, before, null, actorName());
        }
        return result;
      })();
      return ipcOk(removed);
    } catch (error) {
      return governanceFailure(error, 'RULE_MUTATION_FAILED');
    }
  });

  // P0-A / P5-3：确认激活草稿规则。
  ipcMain.handle('rule:confirmDraftRule', (_event, ruleId: number, capabilityToken?: string) => {
    const auth = authorizeConstraintMutation(
      'rule:confirmDraftRule', positiveRuleIdSchema, { ruleId }, capabilityToken, ruleId,
    );
    if (!auth.ok) return auth.result;
    try {
      return ipcOk(constraintRuleGovernanceService.confirmDraftRule(auth.data.ruleId, ctx.actor()));
    } catch (error) {
      return governanceFailure(error, 'RULE_MUTATION_FAILED');
    }
  });

  // P0-A / P5-3：忽略草稿规则（指纹入忽略表，不再重复生成）。
  ipcMain.handle('rule:ignoreDraftRule', (_event, ruleId: number, capabilityToken?: string) => {
    const auth = authorizeConstraintMutation(
      'rule:ignoreDraftRule', positiveRuleIdSchema, { ruleId }, capabilityToken, ruleId,
    );
    if (!auth.ok) return auth.result;
    try {
      return ipcOk(constraintRuleGovernanceService.ignoreDraftRule(auth.data.ruleId, ctx.actor()));
    } catch (error) {
      return governanceFailure(error, 'RULE_MUTATION_FAILED');
    }
  });

  // P5-3 驳回沉淀：统计待确认草稿数量（Tab 徽标用）。
  // R14：同一响应里带回 live_draft_rule_ids——规则中心据此判定"哪些还算草稿"，
  // 和驾驶舱徽标共用 liveDraftRuleIds() 这一个判据，两个面不会各说各话。
  ipcMain.handle('rule:countDraftRules', () => {
    const ids = ruleRepository.liveDraftRuleIds();
    return ipcOk({ count: ids.length, live_draft_rule_ids: ids });
  });

  // V6.8 S6-1（R26）：「规则与约束 → 参数边界」页签的只读汇总。按参数把字段安全范围 / 物理极值 / 约束规则 /
  // 表达式规则 / 节点物理约束 / 连线设计参数并排给出；只读、无写通道，不改任何读取方，编辑仍走各自原编辑器。
  ipcMain.handle('rule:getParameterBoundaryCards', (_event, raw: unknown) => {
    const parsed = parseIpcInput(z.object({ process_code: z.string().trim().min(1).max(128) }).strict(), raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      productionBatchAccessService.assertProcessScope(ctx.currentUser(), parsed.data.process_code);
      return ipcOk(parameterBoundaryCardService.getCards(parsed.data.process_code));
    } catch (error) {
      const err = error as { code?: string; errorCode?: string; message?: string };
      return ipcErr(err.code || err.errorCode || 'PARAMETER_BOUNDARY_CARDS_FAILED', err.message || '参数边界读取失败');
    }
  });

  // V6.8 S6-2（R26）：边界矛盾检查——只读、提示不阻断。参数边界页签与工艺组态的「组态检查」共用。
  ipcMain.handle('rule:getBoundaryConflicts', (_event, raw: unknown) => {
    const parsed = parseIpcInput(z.object({ process_code: z.string().trim().min(1).max(128) }).strict(), raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      productionBatchAccessService.assertProcessScope(ctx.currentUser(), parsed.data.process_code);
      return ipcOk(boundaryConflictService.check(parsed.data.process_code));
    } catch (error) {
      const err = error as { code?: string; errorCode?: string; message?: string };
      return ipcErr(err.code || err.errorCode || 'BOUNDARY_CONFLICTS_FAILED', err.message || '边界矛盾检查失败');
    }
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
        binding_form: r.binding_form ?? '',
        binding_json: r.binding_json ?? '',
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

  // P0-A：解析 → 全量校验 → 服务端预览快照。此阶段只读，但仍限管理员。
  ipcMain.handle('rule:previewConstraintRulesImport', async () => {
    const parsedInput = parseIpcInput(z.undefined(), undefined);
    if (!parsedInput.ok) return parsedInput.result;
    const adminErr = requireAdminOrErr();
    if (adminErr) return adminErr;
    const win = BrowserWindow.getFocusedWindow();
    if (!win) return ipcErr('RULE_IMPORT_WINDOW_UNAVAILABLE', '无法获取活动窗口');
    try {
      const dlg = await dialog.showOpenDialog(win, {
        title: '导入约束规则',
        filters: [{ name: 'Excel 文件', extensions: ['xlsx'] }],
        properties: ['openFile'],
      });
      if (dlg.canceled || dlg.filePaths.length === 0) return ipcOk({ canceled: true });
      const filePath = dlg.filePaths[0];
      ctx.assertSafeFilePath(filePath);
      const parsed = await safeXlsxIngestionService.parseFile(filePath, {
        maxFileBytes: MAX_RULE_IMPORT_FILE_BYTES,
        maxRows: 1_001,
        maxColumns: 32,
        maxCells: 32_032,
        maxCellChars: 4_096,
        maxTotalStringChars: 2 * 1024 * 1024,
        timeoutMs: 8_000,
      });
      const sheet = parsed.sheets[0];
      if (!sheet) return ipcErr('RULE_IMPORT_INVALID_FILE', '工作簿没有工作表');
      const rows = xlsxRowsToRecords(sheet.rows);
      return ipcOk(constraintRuleGovernanceService.previewRows(
        rows,
        { name: parsed.fileName, sha256: parsed.sha256 },
        ctx.actor(),
      ));
    } catch (error) {
      return governanceFailure(error, 'RULE_IMPORT_PREVIEW_FAILED');
    }
  });

  // P0-A：一次性确认后单事务提交；业务写与哈希链审计同成同败。
  ipcMain.handle('rule:importConstraintRules', (
    _event,
    previewId: string,
    capabilityToken?: string,
    skipRows?: number[],
  ) => {
    const auth = authorizeConstraintMutation(
      'rule:importConstraintRules', importPreviewIdSchema, { previewId, skipRows }, capabilityToken,
    );
    if (!auth.ok) return auth.result;
    try {
      return ipcOk(constraintRuleGovernanceService.commitPreview(auth.data.previewId, ctx.actor(), auth.data.skipRows));
    } catch (error) {
      return governanceFailure(error, 'RULE_IMPORT_FAILED');
    }
  });

  ipcMain.handle('rule:listExpertExperiences', (_event, params: any) => {
    const parsed = parseIpcInput(z.object({
      experience_type: z.nativeEnum(ExperienceType).optional(), enabled: z.boolean().optional(),
      process_code: z.string().trim().min(1).max(128).nullable().optional(),
    }).strict().optional(), params);
    if (!parsed.ok) return parsed.result;
    try { ctx.requireAuth(); }
    catch (error) { return ipcErr(IPC_ERROR_CODES.UNAUTHORIZED, (error as Error).message || '需要先登录'); }
    try {
      const actor = ctx.currentUser();
      const explicitProcessCode = typeof parsed.data?.process_code === 'string' ? parsed.data.process_code.trim() : '';
      const hasExplicitProcessScope = Boolean(explicitProcessCode);
      if (hasExplicitProcessScope) productionBatchAccessService.assertProcessScope(actor, explicitProcessCode);
      const experiences = ruleRepository.listExpertExperiences(parsed.data);
      if (hasExplicitProcessScope) return experiences;

      // 管理列表可以显示显式 ALL 与历史空范围记录，但 PROCESS 和来源任务记录
      // 只暴露当前账号有权访问工艺的数据。来源任务的工艺以任务本身为准。
      const sourceTaskIds = [...new Set(experiences
        .map(experience => experience.source_task_id)
        .filter((taskId): taskId is number => taskId != null))];
      const taskProcessById = new Map<number, string | null>();
      if (sourceTaskIds.length > 0) {
        const placeholders = sourceTaskIds.map(() => '?').join(',');
        const taskProcesses = getDatabase().prepare(
          `SELECT id,process_code FROM analysis_tasks WHERE id IN (${placeholders})`,
        ).all(...sourceTaskIds) as Array<{ id: number; process_code: string | null }>;
        for (const task of taskProcesses) taskProcessById.set(task.id, task.process_code);
      }

      const processAccess = new Map<string, boolean>();
      const canReadProcess = (processCode: string | null | undefined): boolean => {
        const normalized = typeof processCode === 'string' ? processCode.trim() : '';
        if (!normalized) return false;
        const cached = processAccess.get(normalized);
        if (cached !== undefined) return cached;
        try {
          productionBatchAccessService.assertProcessScope(actor, normalized);
          processAccess.set(normalized, true);
          return true;
        } catch (error) {
          if ((error as any)?.code !== 'ENTITY_ACCESS_DENIED') throw error;
          processAccess.set(normalized, false);
          return false;
        }
      };

      return experiences.filter(experience => {
        if (experience.source_task_id != null) {
          return canReadProcess(taskProcessById.get(experience.source_task_id));
        }
        if (experience.applicability_scope === 'PROCESS') {
          return canReadProcess(experience.applicable_process_code);
        }
        return experience.applicability_scope === 'ALL' || experience.applicability_scope == null;
      });
    } catch (error) { return ipcErr((error as any)?.code || 'EXPERIENCE_READ_FAILED', (error as Error).message || '专家经验读取失败'); }
  });

  ipcMain.handle('rule:createExpertExperience', (_event, data: any, capabilityToken?: string) => {
    try { ctx.requireAdmin(); }
    catch (error) { return ipcErr((error as any)?.code || 'UNAUTHORIZED', (error as Error).message || '仅管理员可维护专家经验'); }
    const schema = z.object({
      experience_code: z.string().trim().min(1).max(128), experience_title: z.string().trim().min(1).max(512),
      experience_type: z.nativeEnum(ExperienceType), applicable_goal_type: z.string().max(128).nullable().optional(),
      applicable_area_code: z.string().max(128).nullable().optional(), applicable_stage_code: z.string().max(128).nullable().optional(),
      applicable_unit_code: z.string().max(128).nullable().optional(), applicability_scope: z.enum(['PROCESS','ALL']),
      applicable_process_code: z.string().trim().min(1).max(128).nullable().optional(), trigger_condition: z.string().max(4000).nullable().optional(),
      recommended_action: z.string().trim().min(1).max(8000), forbidden_action: z.string().max(8000).nullable().optional(),
      success_signal: z.string().max(4000).nullable().optional(), risk_signal: z.string().max(4000).nullable().optional(),
      experience_body: z.string().trim().min(1).max(20000), owner_expert_name: z.string().trim().min(1).max(256), enabled: z.boolean(),
    }).strict().superRefine((value, ctx) => {
      if (value.applicability_scope === 'PROCESS' && !value.applicable_process_code) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'PROCESS 必须指定工艺', path: ['applicable_process_code'] });
      if (value.applicability_scope === 'ALL' && value.applicable_process_code != null) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'ALL 不得带工艺代码', path: ['applicable_process_code'] });
    });
    const parsed = parseIpcInput(schema, data);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAdmin();
      if (parsed.data.applicability_scope === 'PROCESS') productionBatchAccessService.assertProcessScope(ctx.currentUser(), parsed.data.applicable_process_code!);
      const capErr = consumeCapabilityOrErr(capabilityToken, KNOWLEDGE_EDIT_CAPABILITY, { targetType: 'expert_experience' });
      if (capErr) return capErr;
      return ipcOk(ruleRepository.createExpertExperience({
        ...parsed.data,
        applicable_goal_type: parsed.data.applicable_goal_type ?? null,
        applicable_area_code: parsed.data.applicable_area_code ?? null,
        applicable_stage_code: parsed.data.applicable_stage_code ?? null,
        applicable_unit_code: parsed.data.applicable_unit_code ?? null,
        trigger_condition: parsed.data.trigger_condition ?? null,
        forbidden_action: parsed.data.forbidden_action ?? null,
        success_signal: parsed.data.success_signal ?? null,
        risk_signal: parsed.data.risk_signal ?? null,
        applicable_process_code: parsed.data.applicability_scope === 'ALL' ? null : parsed.data.applicable_process_code ?? null,
        source_task_id: null,
      }));
    } catch (error) { return ipcErr((error as any)?.code || 'EXPERIENCE_WRITE_FAILED', (error as Error).message || '专家经验创建失败'); }
  });

  ipcMain.handle('rule:getExpertExperienceDetail', (_event, expId: number) => {
    return ruleRepository.getExpertExperienceDetail(expId);
  });

  ipcMain.handle('rule:updateExpertExperience', (_event, expId: number, data: any, capabilityToken?: string) => {
    try { ctx.requireAdmin(); }
    catch (error) { return ipcErr((error as any)?.code || 'UNAUTHORIZED', (error as Error).message || '仅管理员可维护专家经验'); }
    const dataSchema = z.object({
      enabled: z.union([z.boolean(), z.literal(0), z.literal(1)]).optional(), experience_title: z.string().trim().min(1).max(512).optional(),
      experience_body: z.string().trim().min(1).max(20000).optional(), recommended_action: z.string().trim().min(1).max(8000).optional(),
      forbidden_action: z.string().max(8000).nullable().optional(), success_signal: z.string().max(4000).nullable().optional(),
      risk_signal: z.string().max(4000).nullable().optional(), trigger_condition: z.string().max(4000).nullable().optional(),
      applicability_scope: z.enum(['PROCESS','ALL']).optional(), applicable_process_code: z.string().trim().min(1).max(128).nullable().optional(),
    }).strict().refine(value => Object.keys(value).length > 0, '更新内容不能为空');
    const parsed = parseIpcInput(z.object({ expId: z.number().int().positive(), data: dataSchema }).strict(), { expId, data });
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAdmin();
      const scope = parsed.data.data.applicability_scope;
      if (scope === 'PROCESS') {
        if (!parsed.data.data.applicable_process_code) return ipcErr('INVALID_PARAM', 'PROCESS 必须指定工艺');
        productionBatchAccessService.assertProcessScope(ctx.currentUser(), parsed.data.data.applicable_process_code);
      }
      if (scope === 'ALL' && parsed.data.data.applicable_process_code != null) return ipcErr('INVALID_PARAM', 'ALL 不得带工艺代码');
      const capErr = consumeCapabilityOrErr(capabilityToken, KNOWLEDGE_EDIT_CAPABILITY, { targetType: 'expert_experience', targetId: parsed.data.expId });
      if (capErr) return capErr;
      const { enabled, ...rest } = parsed.data.data;
      const updateData = { ...rest, ...(enabled === undefined ? {} : { enabled: Boolean(enabled) }) };
      return ipcOk(ruleRepository.updateExpertExperience(parsed.data.expId, updateData));
    } catch (error) { return ipcErr((error as any)?.code || 'EXPERIENCE_WRITE_FAILED', (error as Error).message || '专家经验修改失败'); }
  });

  // 问题#12：删除专家经验（需 Capability Token 二次确认，与约束规则/脱敏规则删除一致）
  ipcMain.handle('rule:deleteExpertExperience', (_event, expId: number, capabilityToken?: string) => {
    const auth = authorizeConstraintMutation(
      'rule:deleteExpertExperience', positiveExperienceIdSchema, { expId }, capabilityToken, expId,
    );
    if (!auth.ok) return auth.result;
    try {
      const deleted = getDatabase().transaction(() => {
        const ok = ruleRepository.deleteExpertExperience(auth.data.expId);
        if (!ok) return false;
        auditRepository.writeAuditLog({
          action_code: 'EXPERT_EXPERIENCE_DELETED',
          action_target_type: 'expert_experience',
          action_target_id: auth.data.expId,
          operator_name: actorName(),
          detail_json: JSON.stringify({ expId: auth.data.expId }),
        });
        return true;
      })();
      return deleted
        ? ipcOk({ deleted: true })
        : ipcErr(IPC_ERROR_CODES.NOT_FOUND, `未找到 id=${auth.data.expId} 的专家经验`);
    } catch (error) {
      return ipcErr('RULE_MUTATION_FAILED', `删除专家经验失败，已回滚：${(error as Error).message}`);
    }
  });

  ipcMain.handle('rule:listCaseReviews', (_event, params: any) => {
    return ruleRepository.listCaseReviews(params);
  });

  ipcMain.handle('rule:createCaseReviewFromTask', (_event, taskId: number) => {
    ctx.assertPositiveInt(taskId, 'taskId');
    if (!Number.isSafeInteger(taskId) || taskId <= 0) throw new Error('无效任务编号');
    const user = ctx.currentUser();
    if (!getDatabase().prepare("SELECT 1 FROM users WHERE id=? AND role=? AND username=? AND is_active=1 AND account_kind='human'")
      .get(user.id, user.role, user.username)) throw new Error('当前账号不可用');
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

  ipcMain.handle('rule:markCaseAsGoldenTask', (_event, caseId: number, capabilityToken?: string) => {
    const auth = authorizeConstraintMutation(
      'rule:markCaseAsGoldenTask', positiveCaseIdSchema, { caseId }, capabilityToken, caseId,
    );
    if (!auth.ok) return auth.result;
    try {
      const marked = getDatabase().transaction(() => {
        const result = ruleRepository.markCaseAsGoldenTask(auth.data.caseId);
        if (!result) return null;
        auditRepository.writeAuditLog({
          action_code: 'CASE_REVIEW_MARKED_GOLDEN',
          action_target_type: 'case_review',
          action_target_id: auth.data.caseId,
          operator_name: actorName(),
          detail_json: JSON.stringify({ caseId: auth.data.caseId }),
        });
        return result;
      })();
      return marked
        ? ipcOk(marked)
        : ipcErr(IPC_ERROR_CODES.NOT_FOUND, `未找到 id=${auth.data.caseId} 的案例复盘`);
    } catch (error) {
      return ipcErr('RULE_MUTATION_FAILED', `标记黄金案例失败，已回滚：${(error as Error).message}`);
    }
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
      const view = getDatabase().transaction(() => {
        const before = typeof input?.id === 'number' ? (getDatabase().prepare(`SELECT id,name,process_code,expr_json,severity,enabled FROM expression_rules WHERE id=?`).get(input.id) ?? null) : null;
        const saved = expressionRuleService.save(input);
        auditRepository.writeAuditLog({ action_code: input?.id ? 'EXPRESSION_RULE_UPDATED' : 'EXPRESSION_RULE_CREATED', action_target_type: 'expression_rule', action_target_id: saved.id, operator_name: actorName(), detail_json: JSON.stringify({ id: saved.id, name: saved.name, severity: saved.severity, process_code: saved.process_code }) });
        const after = getDatabase().prepare(`SELECT id,name,process_code,expr_json,severity,enabled FROM expression_rules WHERE id=?`).get(saved.id) ?? null;
        configurationChangeSetService.registerAutoApplied('RULE', String(saved.id), before, after, actorName());
        return saved;
      })();
      return ipcOk(view);
    } catch (e) {
      // V6.4 R3：此处原有一个 GOV_HIGH_RISK_AUTO_APPLY_BLOCKED 分支，随
      // registerAutoApplied 恢复正常语义后已不可达，一并删除（保留会让读代码的人
      // 以为这条路还可能被治理拦截）。
      return ipcErr(IPC_ERROR_CODES.SCHEMA_VALIDATION_FAILED, (e as Error).message);
    }
  });

  ipcMain.handle('rule:deleteExpressionRule', (_event, ruleId: number, capabilityToken?: string) => {
    const auth = authorizeConstraintMutation(
      'rule:deleteExpressionRule', positiveRuleIdSchema, { ruleId }, capabilityToken, ruleId,
    );
    if (!auth.ok) return auth.result;
    try {
      const deleted = getDatabase().transaction(() => {
        const beforeRule = getDatabase().prepare(
          'SELECT id,name,process_code,expr_json,severity,enabled FROM expression_rules WHERE id=?'
        ).get(auth.data.ruleId) ?? null;
        const ok = expressionRuleService.delete(auth.data.ruleId);
        if (!ok) return false;
        auditRepository.writeAuditLog({
          action_code: 'EXPRESSION_RULE_DELETED',
          action_target_type: 'expression_rule',
          action_target_id: auth.data.ruleId,
          operator_name: actorName(),
          detail_json: JSON.stringify({ ruleId: auth.data.ruleId }),
        });
        configurationChangeSetService.registerAutoApplied(
          'RULE', String(auth.data.ruleId), beforeRule, null, actorName(),
        );
        return true;
      })();
      return deleted
        ? ipcOk({ deleted: true })
        : ipcErr(IPC_ERROR_CODES.NOT_FOUND, `未找到 id=${auth.data.ruleId} 的表达式约束规则`);
    } catch (error) {
      return ipcErr('RULE_MUTATION_FAILED', `删除表达式约束规则失败，已回滚：${(error as Error).message}`);
    }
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

  // Batch 3（P2）：红线总表跨表原地保存 + 最近 5 任务试检
  const InlineBoundarySchema = z.object({
    targetKind: z.enum(['dict', 'industrial_limit', 'constraint_rule']),
    fieldCode: z.string().trim().min(1).max(128),
    processCode: z.string().trim().max(64).nullable().optional(),
    targetId: z.number().int().positive().nullable().optional(),
    min: z.number().finite().nullable().optional(),
    max: z.number().finite().nullable().optional(),
    unit: z.string().max(64).nullable().optional(),
    repeatabilityR: z.number().finite().positive().nullable().optional(),
    note: z.string().max(500).nullable().optional(),
  }).strict();
  ipcMain.handle('rule:applyInlineBoundaryUpdate', (_event, input: unknown, capabilityToken?: string) => {
    const adminErr = requireAdminOrErr();
    if (adminErr) return adminErr;
    const structural = parseIpcInput(InlineBoundarySchema, input);
    if (!structural.ok) return structural.result;
    const auth = authorizeConstraintMutation(
      'rule:applyInlineBoundaryUpdate',
      InlineBoundarySchema,
      structural.data,
      capabilityToken,
    );
    if (!auth.ok) return auth.result;
    try {
      return ipcOk(applyInlineBoundaryUpdate(auth.data, { username: actorName() }));
    } catch (e) {
      return ipcErr('BOUNDARY_INLINE_UPDATE_FAILED', (e as Error).message);
    }
  });

  const DryRunBoundarySchema = z.object({
    fieldCode: z.string().trim().min(1).max(128),
    processCode: z.string().trim().max(64).nullable().optional(),
    min: z.number().finite().nullable().optional(),
    max: z.number().finite().nullable().optional(),
  }).strict();
  ipcMain.handle('rule:dryRunBoundaryOnRecentTasks', (_event, input: unknown) => {
    const parsed = parseIpcInput(DryRunBoundarySchema, input);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      return ipcOk(dryRunBoundaryOnRecentTasks(parsed.data));
    } catch (e) {
      return ipcErr('BOUNDARY_DRYRUN_FAILED', (e as Error).message);
    }
  });

  // ── 推荐与决策 IPC ────────────────────────────────────────────────────────

  ipcMain.handle('recommendation:listByTask', (_event, taskId: number) => {
    ctx.assertPositiveInt(taskId, 'taskId');
    ctx.assertEntityAccess('task', taskId, 'read');
    // Z1 ㉟：附带该建议目标字段的输入数据最差等级，决策卡「数据等级」格据此显示（没有则留空=未评估）
    const grades = inputQualityGradeByField(taskId);
    return recommendationRepository.listRecommendationsByTask(taskId).map(row => Object.assign(row, {
      input_quality_grade: (row.action_target_code && grades[row.action_target_code]) || null,
    }));
  });

  ipcMain.handle('recommendation:getDetail', (_event, recommendationId: number) => {
    ctx.assertPositiveInt(recommendationId, 'recommendationId');
    ctx.assertEntityAccess('recommendation', recommendationId, 'read');
    return recommendationRepository.getRecommendationDetail(recommendationId);
  });

  ipcMain.handle('recommendation:buildActionPackage', (_event, raw: unknown) => {
    const parsed = parseIpcInput(RecommendationActionPackageSchema, raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.assertEntityAccess('recommendation', parsed.data.recommendation_id, 'write');
      const user = ctx.currentUser();
      return ipcOk(recommendationActionService.build(parsed.data as any, user.display_name || user.username));
    } catch (error) {
      if (error instanceof RecommendationActionError) return ipcErr(error.errorCode, error.message);
      throw error;
    }
  });

  ipcMain.handle('recommendation:getActionPackage', (_event, raw: unknown) => {
    const parsed = parseIpcInput(z.object({ recommendation_id: z.number().int().positive() }).strict(), raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.assertEntityAccess('recommendation', parsed.data.recommendation_id, 'read');
      return ipcOk(recommendationActionService.get(parsed.data.recommendation_id));
    } catch (error) {
      if (error instanceof RecommendationActionError) return ipcErr(error.errorCode, error.message);
      throw error;
    }
  });

  /**
   * `decision_at` 只供合成工厂/内部历史回放锚定业务时间，它写的是
   * `recommendations.updated_at`——专家决策发生的时刻。渲染进程不得伪造该时刻：
   * preload 的 `decide(params: unknown)` 是整包透传，handler 这里若原样展开，
   * 任何渲染层调用方都能把"专家什么时候驳回的"改成任意值。
   * 与 `task:create` 剥离内部 `business_at` 是同一条纪律。
   */
  const stripInternalDecisionFields = (params: unknown): Record<string, unknown> => {
    if (!params || typeof params !== 'object') return {};
    const { decision_at: _decisionAt, ...safe } = params as Record<string, unknown>;
    return safe;
  };

  // 单条和批量都只处理本次实际提交成功的驳回。目录原因不是因果字段对，不更新因果边。
  function scheduleRejectionDrafts(ids: number[]): void {
    if (!ids.length) return;
    Promise.resolve().then(() => {
      try { recommendationDecisionWorkflowService.sedimentRejectionDrafts(20, ids); }
      catch (e) { log.warn(`[P5-3] 驳回沉淀检查失败（忽略）: ${e}`); }
    });
  }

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
    const workflowResult = recommendationDecisionWorkflowService.decide({ ...(stripInternalDecisionFields(rest) as any), recommendation_id }, {
      userId: user.id, name: user.display_name || user.username, role: user.role,
    });
    const decideResult = Object.assign(workflowResult.recommendation, {
      idempotent: workflowResult.idempotent, idempotency_key: workflowResult.idempotencyKey,
    });

    // 专家选择的是原因目录（至多关联一个字段），不是经核准的因果字段对。
    // 仅按已落库的证据区分目录与旧记录；不得把调用方的 parent/child 或驳回次数写成 CPT。
    if (workflowResult.recommendation.expert_decision_status === 'rejected' && !workflowResult.idempotent) {
      const row = workflowResult.recommendation as { rejection_tags_json?: string | null };
      const { reasons } = readRejectionReasons(row.rejection_tags_json);
      log.debug(`[BBN] 驳回原因仅作决策记录；目录项 ${reasons.length}，未生成因果边`);

      scheduleRejectionDrafts([recommendation_id]);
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
    // 批量入口同样剥离——只堵单条的话，绕道 decideBatch 就能伪造决策时刻。
    const safeInputs = inputs.map(input => ({
      ...stripInternalDecisionFields(input),
      recommendation_id: input.recommendation_id,
    })) as typeof inputs;
    const batch = recommendationDecisionWorkflowService.decideBatch(safeInputs, {
      userId: user.id, name: user.display_name || user.username, role: user.role,
    });
    scheduleRejectionDrafts(batch.results.filter((item, i) => item.ok && !item.idempotent &&
      safeInputs[i].expert_decision_status === 'rejected').map(item => item.recommendation_id));
    return ipcOk(batch);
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
    const submitted = executionFeedbackWorkflowService.submit(params, {
      userId: user.id, name: user.display_name || user.username, role: user.role,
    });
    // 重提只返回已登记的回执；不会再触发一次后台处理。
    if (submitted.idempotent) return submitted;
    // V6.8 S3-c：反馈保存成功后让数据引擎排一轮（只排队不等待；失败不影响反馈本身）。
    try {
      const row = getDatabase().prepare('SELECT process_code FROM analysis_tasks WHERE id=?').get(params.task_id) as { process_code?: string | null } | undefined;
      if (row?.process_code) mlEngineOrchestrator.nudge(row.process_code, 'feedback_saved');
    } catch { /* 触发失败不影响业务 */ }
    return submitted;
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

  // 复盘仅可确认持久化且仍待办的草稿，不接受渲染层自报的来源任务与完整正文。

  // V6.8 H14：待确认经验草稿（驾驶舱待办第五类与决策页「沉淀为专家经验」卡读同一份数据）。
  // 确认一次即入经验库；忽略后不再出现。操作者一律取主进程会话，不信渲染进程传入的名字。
  const draftIdSchema = z.object({ draft_id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER) }).strict();
  const draftError = (error: unknown) => {
    const err = error as { code?: string; errorCode?: string; message?: string };
    if (error instanceof ExperienceDraftError) return ipcErr(error.errorCode, error.message);
    return ipcErr(err.code || err.errorCode || 'EXPERIENCE_DRAFT_FAILED', err.message || '经验草稿操作失败');
  };
  ipcMain.handle('experienceDraft:list', (_event, raw?: unknown) => {
    const parsed = parseIpcInput(z.object({ task_id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional() }).strict().optional(), raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      const taskId = parsed.data?.task_id;
      if (taskId !== undefined) {
        ctx.assertEntityAccess('task', taskId, 'read');
        const items = experienceDraftService.listPendingForTask(taskId);
        return ipcOk({ count: items.length, items });
      }
      const items = experienceDraftService.listPending().filter(item => {
        try { ctx.assertEntityAccess('task', item.source_task_id, 'read'); return true; } catch { return false; }
      });
      return ipcOk({ count: items.length, items });
    } catch (error) {
      return draftError(error);
    }
  });
  ipcMain.handle('experienceDraft:confirm', (_event, raw: unknown) => {
    const parsed = parseIpcInput(draftIdSchema.extend({
      experience_title: z.string().max(200).nullable().optional(),
      action_text: z.string().max(2000).nullable().optional(),
      signal_text: z.string().max(1000).nullable().optional(),
    }).strict(), raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      const taskId = experienceDraftService.getSourceTaskId(parsed.data.draft_id);
      if (taskId === null) return ipcErr('NOT_FOUND', '这条经验草稿不存在');
      ctx.assertEntityAccess('task', taskId, 'execute');
      const { draft_id, ...edits } = parsed.data;
      return ipcOk(experienceDraftService.confirm(draft_id, actorName(), edits));
    } catch (error) {
      return draftError(error);
    }
  });
  ipcMain.handle('experienceDraft:ignore', (_event, raw: unknown) => {
    const parsed = parseIpcInput(draftIdSchema, raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      const taskId = experienceDraftService.getSourceTaskId(parsed.data.draft_id);
      if (taskId === null) return ipcErr('NOT_FOUND', '这条经验草稿不存在');
      ctx.assertEntityAccess('task', taskId, 'execute');
      experienceDraftService.ignore(parsed.data.draft_id, actorName());
      return ipcOk({ ignored: true });
    } catch (error) {
      return draftError(error);
    }
  });
}
