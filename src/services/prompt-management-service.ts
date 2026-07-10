import { promptTemplateRepository } from '../repositories/prompt-template-repository';
import { promptRenderingService } from './prompt-rendering-service';
import { processRepository } from '../repositories/process-repository';
import { taskContextBuilder } from './task-context-builder';
import { TaskType } from '../shared/enums';
import { getDatabase } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';

export interface ProcessDomainBlockRow {
  process_code: string;
  process_name: string;
  prompt_domain_block: string | null;
}

export class PromptManagementService {
  listTemplates(params: unknown): ReturnType<typeof promptTemplateRepository.listPromptTemplates> {
    return promptTemplateRepository.listPromptTemplates(params as { task_type?: TaskType; model_type?: string } | undefined);
  }

  getTemplateDetail(templateCode: string): ReturnType<typeof promptTemplateRepository.getPromptTemplateDetail> {
    return promptTemplateRepository.getPromptTemplateDetail(templateCode);
  }

  listVersions(templateCode: string): ReturnType<typeof promptTemplateRepository.listPromptTemplateVersions> {
    return promptTemplateRepository.listPromptTemplateVersions(templateCode);
  }

  getVersionWinRates(templateCode: string): ReturnType<typeof promptTemplateRepository.getVersionWinRates> {
    return promptTemplateRepository.getVersionWinRates(templateCode);
  }

  getVersionDetail(templateCode: string, versionNo: string): ReturnType<typeof promptTemplateRepository.getPromptTemplateVersionDetail> {
    return promptTemplateRepository.getPromptTemplateVersionDetail(templateCode, versionNo);
  }

  createVersion(data: unknown): ReturnType<typeof promptTemplateRepository.createPromptTemplateVersion> {
    return promptTemplateRepository.createPromptTemplateVersion(data as Parameters<typeof promptTemplateRepository.createPromptTemplateVersion>[0]);
  }

  activateVersion(templateCode: string, versionNo: string): ReturnType<typeof promptTemplateRepository.activatePromptTemplateVersion> {
    return promptTemplateRepository.activatePromptTemplateVersion(templateCode, versionNo);
  }

  rollbackVersion(templateCode: string, targetVersionNo: string): ReturnType<typeof promptTemplateRepository.rollbackPromptTemplateVersion> {
    return promptTemplateRepository.rollbackPromptTemplateVersion(templateCode, targetVersionNo);
  }

  getActiveTemplate(taskType: string, modelType?: string): ReturnType<typeof promptTemplateRepository.getActiveTemplate> {
    return promptTemplateRepository.getActiveTemplate(taskType as TaskType, modelType);
  }

  getUsageByTask(taskId: number): ReturnType<typeof promptTemplateRepository.getPromptTemplateUsageByTask> {
    return promptTemplateRepository.getPromptTemplateUsageByTask(taskId);
  }

  renderPreview(templateCode: string, versionNo: string, taskType: string): ReturnType<typeof promptRenderingService.renderPreview> | null {
    const version = promptTemplateRepository.getPromptTemplateVersionDetail(templateCode, versionNo);
    if (!version) return null;
    return promptRenderingService.renderPreview(version, taskType as TaskType);
  }

  renderTemplate(templateCode: string, versionNo: string, taskId: number, modelType?: string): ReturnType<typeof promptRenderingService.renderTemplate> | null {
    const version = promptTemplateRepository.getPromptTemplateVersionDetail(templateCode, versionNo);
    if (!version) return null;
    const detail = processRepository.getTaskDetail(taskId);
    if (!detail) return null;
    return promptRenderingService.renderTemplate(version, detail, modelType);
  }

  isSeedVersion(templateCode: string, versionNo: string): boolean {
    return promptTemplateRepository.isSeedVersion(templateCode, versionNo);
  }

  canDeleteVersion(templateCode: string, versionNo: string): boolean {
    return promptTemplateRepository.canDeleteVersion(templateCode, versionNo);
  }

  deleteVersion(templateCode: string, versionNo: string): boolean {
    return promptTemplateRepository.deleteVersion(templateCode, versionNo);
  }

  listProcessDomainBlocks(): ProcessDomainBlockRow[] {
    return getDatabase()
      .prepare('SELECT process_code, process_name, prompt_domain_block FROM process_defs ORDER BY sort_order, process_code')
      .all() as ProcessDomainBlockRow[];
  }

  setProcessDomainBlock(processCode: string, text: string, operatorName: string): boolean {
    const info = getDatabase()
      .prepare("UPDATE process_defs SET prompt_domain_block = ?, updated_at = datetime('now') WHERE process_code = ?")
      .run(text, processCode);
    if (info.changes === 0) return false;
    auditRepository.writeAuditLog({
      action_code: 'PROMPT_DOMAIN_BLOCK_UPDATED',
      action_target_type: 'process',
      action_target_id: 0,
      operator_name: operatorName,
      detail_json: JSON.stringify({ process_code: processCode, len: text.length }),
    });
    return true;
  }

  buildContext(taskId: number): ReturnType<typeof taskContextBuilder.build> {
    const taskDetail = processRepository.getTaskDetail(taskId);
    if (!taskDetail) throw new Error('任务详情获取失败');
    return taskContextBuilder.build(taskDetail);
  }
}

export const promptManagementService = new PromptManagementService();
