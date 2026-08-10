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

  /**
   * V6.4 P1：模板段的输入校验。
   *
   * 校验必须落在 service 而不是 IPC handler：模板版本文本最终会**原样进入出境 prompt**，
   * 任何绕过 handler 的调用路径（内部服务、测试夹具、未来新增入口）都得受同一道约束。
   *
   * 未知占位符不是"渲染时替换不到就算了"——`renderSegment` 只替换上下文里存在的键，
   * 写错的 `{{xxx}}` 会以原文形态发给模型（预览页此前正是这样露出 `{{similar_cases}}` 的）。
   * 白名单从渲染上下文的真实键推导，不硬编码；键集合变了，校验自动跟着变。
   */
  private static readonly MAX_SEGMENT_CHARS = 20000;

  private assertValidVersionInput(data: Record<string, unknown>): void {
    const segments = ['role_prompt', 'task_prompt', 'data_prompt', 'reasoning_prompt', 'output_prompt', 'extra_prompt'] as const;
    const allowed = promptRenderingService.knownPlaceholderKeys();
    for (const seg of segments) {
      const value = data[seg];
      if (value === undefined || value === null) continue;
      if (typeof value !== 'string') throw new Error(`模板段 ${seg} 类型错误`);
      if (value.length > PromptManagementService.MAX_SEGMENT_CHARS) {
        throw new Error(`模板段 ${seg} 长度 ${value.length} 超出 ${PromptManagementService.MAX_SEGMENT_CHARS} 字符上限`);
      }
      for (const m of value.matchAll(/\{\{([a-z_][a-z0-9_]*)\}\}/gi)) {
        if (!allowed.has(m[1])) {
          throw new Error(`模板段 ${seg} 引用了未知占位符 {{${m[1]}}}；可用占位符：${[...allowed].join('、')}`);
        }
      }
    }
  }

  createVersion(data: unknown): ReturnType<typeof promptTemplateRepository.createPromptTemplateVersion> {
    if (!data || typeof data !== 'object') throw new Error('模板版本数据无效');
    this.assertValidVersionInput(data as Record<string, unknown>);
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
