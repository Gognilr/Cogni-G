/**
 * 「仅本地分析」锁的唯一判定：沙箱模式（数据绝不出沙箱）或任务创建时锁定的 local_only。
 *
 * 为什么单独成模块：外发路由有三条落点——编排器决策、显式选择模型（forceProviderId）、
 * 以及路由解析失败 / 找不到本地模型时退回的默认配置。此前只有编排器那条读了这两个锁，
 * 显式选择与退回默认都能把数据发往云端（2026-10-15 复核 OBS-5）。服务层与入队 IPC
 * 都从这里取判据，不各写一份。
 */
import { isSandboxActive } from '../main/sandbox-mode';

export type LocalOnlyLockReason = 'SANDBOX' | 'TASK_LOCKED';
export interface LocalOnlyLock { reason: LocalOnlyLockReason; message: string }

export function resolveLocalOnlyLock(task: { forced_routing_policy?: string | null } | null | undefined): LocalOnlyLock | null {
  if (isSandboxActive()) {
    return { reason: 'SANDBOX', message: '沙箱模式禁止数据外发，只能使用本地模型分析' };
  }
  if (task?.forced_routing_policy === 'local_only') {
    return { reason: 'TASK_LOCKED', message: '本任务已锁定为仅本地分析，不能发往云端模型' };
  }
  return null;
}
