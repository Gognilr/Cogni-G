/**
 * B-4：高危操作 capability token 消费的统一守卫。
 *
 * 此前 ~10 个 handler（task/model/audit/ml/rule/system/cdp 等）各自逐字抄写
 * 同一段「try consume → catch 写 capability_rejected 审计 → 返回 ipcErr」样板。
 * 重复带来两个问题：①一致性漂移（operator_name 有的写 '未知'、有的 operatorName||'未知'）
 * ②安全关键逻辑散落、难统一审计/修改。本守卫把它收敛到单点，行为完全等价。
 *
 * 用法：
 *   const capErr = consumeCapabilityOrErr(token, 'task:delete', { targetType: 'analysis_task', targetId: taskId });
 *   if (capErr) return capErr;   // 失败：直接把结构化错误返回给渲染进程
 *   // …放行后的高危操作…
 *
 * 返回 null = 消费成功（一次性，已删除 token）放行；返回 IpcResult = 失败。
 */

import {
  capabilityManager,
  CapabilityActorMismatchError,
  CapabilityError,
  CapabilityExpiredError,
} from './ipc-capabilities';
import { auditRepository } from '../repositories/audit-repository';
import { ipcErr, IPC_ERROR_CODES, type IpcResult } from './ipc-result';

export function consumeCapabilityOrErr(
  token: string | undefined,
  op: string,
  audit: { targetType: string; targetId?: number; operatorName?: string },
): IpcResult<never> | null {
  try {
    capabilityManager.consume(token || '', op);
    return null;
  } catch (e) {
    const err = e as CapabilityError | CapabilityExpiredError | CapabilityActorMismatchError;
    auditRepository.writeAuditLog({
      action_code: 'capability_rejected',
      action_target_type: audit.targetType,
      action_target_id: audit.targetId ?? 0,
      operator_name: audit.operatorName || '未知',
      detail_json: JSON.stringify({ op, reason: err.message }),
    });
    return ipcErr(err.errorCode || IPC_ERROR_CODES.CAPABILITY_REQUIRED, err.message);
  }
}
