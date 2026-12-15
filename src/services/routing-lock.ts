/**
 * 「仅本地分析」锁的唯一判定：沙箱模式（数据绝不出沙箱）或任务创建时锁定的 local_only。
 *
 * 为什么单独成模块：外发路由有三条落点——编排器决策、显式选择模型（forceProviderId）、
 * 以及路由解析失败 / 找不到本地模型时退回的默认配置。此前只有编排器那条读了这两个锁，
 * 显式选择与退回默认都能把数据发往云端（2026-10-15 复核 OBS-5）。服务层与入队 IPC
 * 都从这里取判据，不各写一份。
 */
import { isSandboxActive } from '../main/sandbox-mode';
import type Database from 'better-sqlite3';
import { checkLocalEndpoint } from './local-endpoint-policy';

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

/** W5-2/03：旧 local 包含内网。只有显式任务锁且没有可外发的过程/原料字段
 * 才进入新增的严格分支；遇到读库故障或记录消失不猜测。绝不以客户端偏好替代。
 */
export function requiresLoopbackOnly(db: Database.Database, taskId: number): boolean {
  const row = db.prepare(`SELECT forced_routing_policy,
      EXISTS(SELECT 1 FROM task_process_metric_values p WHERE p.task_id=a.id AND p.is_external_send=1)
      OR EXISTS(SELECT 1 FROM task_raw_material_metric_values r WHERE r.task_id=a.id AND r.is_external_send=1) AS external_allowed
      FROM analysis_tasks a WHERE a.id=?`).get(taskId) as
        { forced_routing_policy: string | null; external_allowed: number } | undefined;
  if (!row) throw new Error('任务不可用，无法核对本机分析范围');
  return row.forced_routing_policy === 'local_only' && row.external_allowed === 0;
}

/** 限 IP 字面量回环；不把 DNS、本地局域网或自报 provider 类型当作本机。 */
export function isLiteralLoopback(url: unknown): boolean {
  const verdict = checkLocalEndpoint(url);
  if (!verdict.ok || verdict.kind !== 'loopback' || verdict.host === 'localhost') return false;
  const parsed = new URL(String(url));
  return !parsed.username && !parsed.password;
}
