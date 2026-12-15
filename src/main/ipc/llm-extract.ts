/**
 * P0-B5 LLM 文本抽取 IPC（llmExtract:* 命名空间）
 *
 * 鉴权：llmExtract:fromText 为只读预览操作（仅返回候选，不写 DB），免 Capability Token。
 *
 * 安全约束（永久；V6.8 S0-3，负责人 2026-09-29 裁定）：
 *   - 只使用本地模型：原始交接班文本未脱敏、不经 C1/C2/C3 外发闸，服务端一律拒绝云端路径
 *   - 第三个参数 allowCloud 已停用：传 true 直接拒绝（不选模型、不发请求）；无本地模型时给出人话提示
 *   - 审计日志（LLM_EXTRACT）不含原始文本内容，仅记录元数据（char_count/event_count/value_count）
 */
import { ipcMain } from 'electron';
import type { IpcContext } from '../ipc-context';
import { extractFromText, LLM_EXTRACT_LOCAL_MODEL_REQUIRED_MESSAGE } from '../../services/llm-extract-service';
import { ipcOk, ipcErr } from '../ipc-result';
import { auditRepository } from '../../repositories/audit-repository';

export function registerLlmExtractHandlers(ctx: IpcContext): void {

  /**
   * llmExtract:fromText
   * 用 LLM 从文本中提取工况事件和工艺数值候选。
   * 只使用本地模型。无本地模型 → NO_MODEL_AVAILABLE（人话提示，不再有「改用云端」的确认路径）；
   * 调用方要求云端（allowCloud=true）→ CLOUD_EXTRACT_NOT_ALLOWED。
   */
  ipcMain.handle('llmExtract:fromText',
    async (_event, text: string, taskId: number, allowCloud: boolean = false) => {
      if (typeof text !== 'string' || !text.trim()) {
        return ipcErr('INVALID_INPUT', '文本内容不能为空');
      }
      if (text.length > 20000) {
        return ipcErr('TEXT_TOO_LONG', '文本超过 20000 字符上限，请缩短后重试');
      }
      if (typeof taskId !== 'number' || !Number.isSafeInteger(taskId) || taskId <= 0) {
        return ipcErr('INVALID_TASK_ID', 'taskId 无效');
      }
      ctx.assertEntityAccess('task', taskId, 'execute');

      const requestUser = ctx.currentUser();
      let result: Awaited<ReturnType<typeof extractFromText>>;
      try {
        result = await extractFromText({ text, taskId, allowCloud });
      } catch (e: unknown) {
        const err = e as { code?: string; message?: string };
        if (err?.code === 'CLOUD_EXTRACT_NOT_ALLOWED') {
          return ipcErr('CLOUD_EXTRACT_NOT_ALLOWED', '粘贴日志识别只使用本地模型，不会把原始文本发往云端。');
        }
        if (err?.code === 'NO_MODEL_AVAILABLE') {
          return ipcErr('NO_MODEL_AVAILABLE', LLM_EXTRACT_LOCAL_MODEL_REQUIRED_MESSAGE);
        }
        if (err?.code === 'LOCAL_ENDPOINT_NOT_PRIVATE') {
          return ipcErr('LOCAL_ENDPOINT_NOT_PRIVATE', err.message || '本地模型的服务地址必须在本机或内网');
        }
        return ipcErr('EXTRACT_FAILED', `抽取失败: ${err?.message ?? String(e)}`);
      }

      // 模型等候期间可能已退出、切号或撤销任务。旧回包不得交给新会话。
      if (ctx.currentUser() !== requestUser) return ipcErr('UNAUTHORIZED', '会话已切换，请重新核对');
      ctx.assertEntityAccess('task', taskId, 'execute');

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
