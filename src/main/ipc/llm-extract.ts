/**
 * P0-B5 LLM 文本抽取 IPC（llmExtract:* 命名空间）
 *
 * 鉴权：llmExtract:fromText 为只读预览操作（仅返回候选，不写 DB），免 Capability Token。
 *
 * 安全约束（永久）：
 *   - 默认 local_only；无本地模型时返回 requireCloudConfirm=true，由前端弹二次确认
 *   - 云端路径须前端显式传入 allowCloud:true（代表用户已确认）
 *   - 审计日志（LLM_EXTRACT）不含原始文本内容，仅记录元数据（char_count/event_count/value_count）
 */
import { ipcMain } from 'electron';
import type { IpcContext } from '../ipc-context';
import { extractFromText } from '../../services/llm-extract-service';
import { ipcOk, ipcErr } from '../ipc-result';
import { auditRepository } from '../../repositories/audit-repository';

export function registerLlmExtractHandlers(ctx: IpcContext): void {

  /**
   * llmExtract:fromText
   * 用 LLM 从文本中提取工况事件和工艺数值候选。
   * 默认使用本地模型（local_only）。
   * 若无本地模型且 allowCloud=false，返回 { requireCloudConfirm: true } 让前端弹确认框；
   * 前端确认后以 allowCloud=true 重新调用本 handler。
   */
  ipcMain.handle('llmExtract:fromText',
    async (_event, text: string, taskId: number, allowCloud: boolean = false) => {
      if (typeof text !== 'string' || !text.trim()) {
        return ipcErr('INVALID_INPUT', '文本内容不能为空');
      }
      if (text.length > 20000) {
        return ipcErr('TEXT_TOO_LONG', '文本超过 20000 字符上限，请缩短后重试');
      }
      if (typeof taskId !== 'number' || !Number.isFinite(taskId)) {
        return ipcErr('INVALID_TASK_ID', 'taskId 无效');
      }
      ctx.assertEntityAccess('task', taskId, 'execute');

      let result: Awaited<ReturnType<typeof extractFromText>>;
      try {
        result = await extractFromText({ text, taskId, allowCloud });
      } catch (e: unknown) {
        const err = e as { code?: string; message?: string };
        if (err?.code === 'NO_MODEL_AVAILABLE' && !allowCloud) {
          // 无本地模型 — 告知前端弹云端使用确认框
          return ipcOk({ requireCloudConfirm: true });
        }
        if (err?.code === 'NO_MODEL_AVAILABLE' && allowCloud) {
          return ipcErr('NO_MODEL_AVAILABLE', '未找到可用的模型配置，请在「模型配置中心」完成配置');
        }
        return ipcErr('EXTRACT_FAILED', `抽取失败: ${err?.message ?? String(e)}`);
      }

      // 审计：仅记录元数据，绝不含原始文本内容
      try {
        const actor = ctx.currentUser();
        auditRepository.writeAuditLog({
          action_code: 'LLM_EXTRACT',
          action_target_type: 'analysis_task',
          action_target_uuid: String(taskId),
          operator_name: actor.display_name || actor.username,
          detail_json: JSON.stringify({
            char_count: text.length,
            event_count: result.events.length,
            value_count: result.values.length,
            parse_ok: result.parse_ok,
            model_used: result.model_used,
            source: result.source,
          }),
        });
      } catch { /* 审计失败不阻断主流程 */ }

      return ipcOk(result);
    }
  );
}
