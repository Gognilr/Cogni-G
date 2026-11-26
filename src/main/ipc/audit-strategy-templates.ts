import { ipcMain } from 'electron';
import { z } from 'zod';
import { auditRepository } from '../../repositories/audit-repository';
import { getDatabase } from '../database';
import { consumeCapabilityOrErr } from '../ipc-capability-guard';
import { IpcContext } from '../ipc-context';
import { parseIpcInput } from '../ipc-policy';
import { ipcErr, ipcOk } from '../ipc-result';

export function registerAuditStrategyTemplateHandlers(ctx: IpcContext): void {
  const actorName = (): string => {
    const actor = ctx.currentUser();
    return actor.display_name || actor.username;
  };

  ipcMain.handle('audit:listStrategyTemplates', () => {
    return auditRepository.listStrategyTemplates();
  });

  ipcMain.handle('audit:createStrategyTemplate', (_event, data: any) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    return auditRepository.createStrategyTemplate(data);
  });

  const strategyTemplatePatch = z.object({
    template_name: z.string().trim().min(1).max(200).optional(),
    scenario_type: z.string().trim().min(1).max(100).optional(),
    description: z.string().max(2000).optional(),
    rule_ids: z.array(z.number().int().positive()).max(5000).optional(),
  }).strict();
  ipcMain.handle('audit:updateStrategyTemplate', (_event, id: unknown, data: unknown, token?: string) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    const input = parseIpcInput(z.tuple([z.number().int().positive(), strategyTemplatePatch]), [id, data]);
    if (!input.ok) return input.result;
    const [templateId, patch] = input.data;
    const capErr = consumeCapabilityOrErr(token, 'audit:manageStrategyTemplate', { targetType: 'system', targetId: templateId });
    if (capErr) return capErr;
    return getDatabase().transaction(() => {
      const result = auditRepository.updateStrategyTemplate(templateId, patch);
      if (!result) return ipcErr('NOT_FOUND', '策略模板已不存在');
      auditRepository.writeAuditLog({ action_code: 'STRATEGY_TEMPLATE_UPDATED', action_target_type: 'system',
        action_target_id: templateId, operator_name: actorName() });
      return ipcOk(result);
    })();
  });

  ipcMain.handle('audit:deleteStrategyTemplate', (_event, id: unknown, token?: string) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    const input = parseIpcInput(z.number().int().positive(), id);
    if (!input.ok) return input.result;
    const capErr = consumeCapabilityOrErr(token, 'audit:manageStrategyTemplate', { targetType: 'system', targetId: input.data });
    if (capErr) return capErr;
    const db = getDatabase();
    return db.transaction(() => {
      if (db.prepare('SELECT 1 FROM strategy_template_activations WHERE template_id=? LIMIT 1').get(input.data)) {
        return ipcErr('TEMPLATE_IN_USE', '请先停用此模板在任务类型上的激活配置');
      }
      const result = db.prepare('DELETE FROM desensitization_strategy_templates WHERE id=?').run(input.data);
      if (!result.changes) return ipcErr('NOT_FOUND', '策略模板已不存在');
      auditRepository.writeAuditLog({ action_code: 'STRATEGY_TEMPLATE_DELETED', action_target_type: 'system',
        action_target_id: input.data, operator_name: actorName() });
      return ipcOk(true);
    })();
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

}
