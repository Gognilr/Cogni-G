/**
 * V6.7 K5：空闲自动锁屏。
 *
 * ── 为什么要有它 ────────────────────────────────────────────────────────
 * K1 把「每个高危操作都输一次密码」降成「登录即授权 + 14 条最小保留集」。
 * 被放弃的那部分防护，针对的其实只有一种风险：**人离开工位，别人碰这台机器**。
 * 逐操作输密码对这种风险的防护效果很差（人在的时候一直被打断，人不在的时候
 * 攻击者同样能看到满屏的机密数据），空闲锁屏才是对症的那一味药。
 *
 * ── 这里修的是一个"设置是死的"缺陷 ───────────────────────────────────────
 * `auto_lock_minutes` 这个设置项**早就存在**：系统设置里有输入框、默认 30、
 * `settings-control-service` 里有 0–240 的取值校验、能正常存进 `app_settings`。
 * 但全仓库**没有任何地方读它**——用户设了"30 分钟自动锁定"，实际永远不锁。
 * 这比没有这个设置更糟：它给了一个假的安全感。
 *
 * ── 为什么用 powerMonitor.getSystemIdleTime() 而不是"最后一次 IPC" ───────
 * `activity-monitor.ts` 的 `idleMs()` 记的是**最后一次 IPC 调用**距今多久，那是给
 * 后台重维护择时用的，用在这里两头都错：
 *   · 人已经离开，但后台任务仍在打点 ⇒ 永远不锁（漏防）；
 *   · 人正在读屏幕上的长报告、一个 IPC 都没发 ⇒ 被锁掉（误锁）。
 * `powerMonitor.getSystemIdleTime()` 给的是**操作系统级的键鼠空闲秒数**，
 * 正好就是"有没有人在碰这台机器"这个问题本身的答案。
 *
 * 另外两个强信号直接锁，不等计时：系统自身锁屏（lock-screen）与挂起（suspend）。
 */

import { powerMonitor } from 'electron';
import type { makeLogger } from './logger';

/**
 * 日志器**惰性获取**：`makeLogger` 在模块加载时就读 `app.isPackaged`，
 * 而本模块的两个判定函数（normalizeAutoLockMinutes / shouldLock）是纯函数，
 * 门禁需要能在普通 node 进程里直接 require 它们来跑边界用例。
 * 顶层就要 Electron 会把这条路堵死，只能改去 electron 下跑——而 Electron
 * 测试段本身就有既有的退出可靠性问题，没必要为一个纯函数把自己搭进去。
 */
let cachedLog: ReturnType<typeof makeLogger> | null = null;
function log(): ReturnType<typeof makeLogger> {
  if (!cachedLog) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    cachedLog = (require('./logger') as typeof import('./logger')).makeLogger('IdleLock');
  }
  return cachedLog;
}

export const AUTO_LOCK_SETTING_KEY = 'auto_lock_minutes';
/** 0 表示关闭自动锁屏；上限与 settings-control-service 的取值域一致。 */
export const AUTO_LOCK_DISABLED = 0;
export const AUTO_LOCK_MAX_MINUTES = 240;
/** 轮询间隔。空闲判定本身不需要秒级精度，30 秒既不拖泥带水也不增加可观察开销。 */
export const IDLE_POLL_MS = 30 * 1000;

export interface IdleLockDeps {
  /** 读当前配置的分钟数。每次检查都重读，改设置后无需重启即刻生效。 */
  readMinutes(): number;
  /** 当前是否处于已登录态。未登录时不重复锁。 */
  isAuthenticated(): boolean;
  /** 执行锁屏。实现方负责清登录态、通知渲染进程、写审计。 */
  lock(reason: IdleLockReason): void;
  /** 仅供测试注入；默认取操作系统键鼠空闲秒数。 */
  systemIdleSeconds?(): number;
}

export type IdleLockReason = 'IDLE_TIMEOUT' | 'SYSTEM_LOCK_SCREEN' | 'SYSTEM_SUSPEND';

/**
 * 归一化分钟数。非法值（NaN / 负数 / 超上限 / 空串）一律按**关闭**处理而不是按默认值，
 * 因为"配置读不出来就自动帮你锁"会造成无法解释的突然锁屏；真正的默认值由设置界面给。
 */
export function normalizeAutoLockMinutes(raw: unknown): number {
  // 字符串必须整体是十进制整数——与 settings-control-service 的 boundedInteger 同一语义。
  // 不能用 parseInt：它对 '1.5' 给 1、对 '30abc' 给 30，会把明显损坏的配置当成合法值使用。
  let value: number;
  if (typeof raw === 'number') {
    value = raw;
  } else {
    const text = String(raw ?? '').trim();
    if (!/^(0|[1-9]\d*)$/.test(text)) return AUTO_LOCK_DISABLED;
    value = Number(text);
  }
  if (!Number.isFinite(value) || !Number.isInteger(value)) return AUTO_LOCK_DISABLED;
  if (value <= AUTO_LOCK_DISABLED) return AUTO_LOCK_DISABLED;
  if (value > AUTO_LOCK_MAX_MINUTES) return AUTO_LOCK_DISABLED;
  return value;
}

/** 纯判定，便于单测：给定配置与空闲秒数，是否应该锁。 */
export function shouldLock(minutes: number, idleSeconds: number, authenticated: boolean): boolean {
  if (!authenticated) return false;
  const normalized = normalizeAutoLockMinutes(minutes);
  if (normalized === AUTO_LOCK_DISABLED) return false;
  if (!Number.isFinite(idleSeconds) || idleSeconds < 0) return false;
  return idleSeconds >= normalized * 60;
}

let timer: NodeJS.Timeout | null = null;

/** 启动监视。重复调用先停旧的，避免热重载/重连时叠出两个计时器。 */
export function startIdleLockWatcher(deps: IdleLockDeps): void {
  stopIdleLockWatcher();
  const idleSeconds = deps.systemIdleSeconds
    || (() => {
      try { return powerMonitor.getSystemIdleTime(); } catch { return -1; }
    });

  const check = (): void => {
    try {
      if (!deps.isAuthenticated()) return;
      const minutes = normalizeAutoLockMinutes(deps.readMinutes());
      if (minutes === AUTO_LOCK_DISABLED) return;
      if (!shouldLock(minutes, idleSeconds(), true)) return;
      log().info(`空闲 ${minutes} 分钟无键鼠操作，自动锁定`);
      deps.lock('IDLE_TIMEOUT');
    } catch (error) {
      // 监视器本身出错绝不能把主进程带崩：锁屏是附加防护，不是运行前提。
      log().error(`空闲检查失败：${(error as Error).message}`);
    }
  };

  timer = setInterval(check, IDLE_POLL_MS);
  // 不阻止进程退出——否则应用关闭时要等一个轮询周期。
  if (typeof timer.unref === 'function') timer.unref();

  const immediate = (reason: IdleLockReason) => (): void => {
    try {
      if (!deps.isAuthenticated()) return;
      if (normalizeAutoLockMinutes(deps.readMinutes()) === AUTO_LOCK_DISABLED) return;
      log().info(`收到系统信号 ${reason}，立即锁定`);
      deps.lock(reason);
    } catch (error) {
      log().error(`系统信号锁定失败：${(error as Error).message}`);
    }
  };

  try {
    powerMonitor.on('lock-screen', immediate('SYSTEM_LOCK_SCREEN'));
    powerMonitor.on('suspend', immediate('SYSTEM_SUSPEND'));
  } catch (error) {
    // 某些环境（无窗口会话 / CI）不提供这两个事件，降级为只靠轮询。
    log().warn(`系统电源事件不可用，仅按空闲时长锁定：${(error as Error).message}`);
  }
}

export function stopIdleLockWatcher(): void {
  if (timer) { clearInterval(timer); timer = null; }
}
