/**
 * 主进程活动监视器（P1：重维护避开活跃期）。
 *
 * better-sqlite3 同步查询跑在主进程线程，重维护操作（VACUUM 重写整库 / WAL TRUNCATE
 * checkpoint）一旦执行会在其全程阻塞 IPC 事件循环 → 用户感知为"界面突然假死几秒"。
 * 旧逻辑每 4 小时无条件尝试，可能正好撞上用户操作。
 *
 * 方案：用"最近一次 IPC 调用时间"作为用户活跃度代理（每个 ipcMain.handle 经认证网关
 * 包裹时打点）。重维护仅在空闲（≥ IDLE_THRESHOLD_MS 无 IPC）时执行，否则跳过、留待
 * 下次空闲扫描——把无人值守的卡顿挪到用户真正离开时。
 *
 * 失败安全：若应用始终活跃（罕见，如长期停在轮询页），VACUUM 长期不执行只会让库文件
 * 略大（碎片增长），不影响功能/正确性；用户仍可在系统设置「存储维护」手动触发。
 */

let lastActivityTs = Date.now();

/** 打点：有 IPC 调用即视为用户活跃。由 ipc-auth-gate 对每个通道统一调用。 */
export function markActivity(): void {
  lastActivityTs = Date.now();
}

/** 距最近一次 IPC 活动的毫秒数。 */
export function idleMs(): number {
  return Date.now() - lastActivityTs;
}

/** 空闲阈值：连续 5 分钟无 IPC 活动视为空闲，方可执行重维护。 */
export const IDLE_THRESHOLD_MS = 5 * 60 * 1000;

/** 当前是否处于空闲（≥ 阈值无 IPC）。 */
export function isIdle(): boolean {
  return idleMs() >= IDLE_THRESHOLD_MS;
}
