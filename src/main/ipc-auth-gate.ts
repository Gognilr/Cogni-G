/**
 * P0 安全网关：全局 IPC 认证闸（纵深防御）。
 *
 * 背景：本应用有 ~393 个 ipcMain.handle，此前仅约 35 个显式 requireAuth。
 * 整个 task / process / graph / rule / historian 等业务命名空间在未认证（登录前
 * 或已锁屏）状态下也可被触达——若渲染进程被注入恶意代码（如某处漏过 escapeHtml
 * 导致 XSS），登录前即可读写业务数据。
 *
 * 本网关在注册阶段临时包裹 ipcMain.handle，对【非白名单】通道统一注入认证检查：
 * 未认证时直接返回结构化 ipcErr（而非抛出，避免未捕获的 promise rejection，符合
 * 代码库"IPC 不跨进程抛异常"的既有风格）。注册完成后恢复原始 ipcMain.handle。
 *
 * 注意：本闸只解决"是否已登录"。任务级归属（operator 仅能访问自己的任务）由
 * ctx.assertTaskAccess 在各 handler 内单独把关。
 */

import { ipcMain } from 'electron';
import { getIsAuthenticated } from './ipc-context';
import { ipcErr, IPC_ERROR_CODES } from './ipc-result';
import { markActivity } from './activity-monitor';
import { referentialIntegrityService } from '../services/referential-integrity-service';
import { HIGH_RISK_DIRECT_MUTATION_CHANNELS } from '../services/governance-service';

/** 登录前仅允许窗口控制；认证通道按精确白名单开放。 */
const PRE_AUTH_PREFIXES = ['window:'];

/** 登录前允许的初始化、登录与只读状态通道。 */
const PRE_AUTH_EXACT = new Set<string>([
  'auth:hasUsers', 'auth:createInitialAdmin', 'auth:login',
  'auth:getLicenseStatus', 'auth:getMachineFingerprint',
  'sandbox:getStatus', 'orchestrator:getStatus',
]);

function isPreAuthAllowed(channel: string): boolean {
  if (PRE_AUTH_EXACT.has(channel)) return true;
  return PRE_AUTH_PREFIXES.some((p) => channel.startsWith(p));
}

const REPAIR_MODE_EXACT = new Set<string>([
  'auth:login', 'auth:hasUsers', 'auth:getCurrentUser', 'auth:lock', 'auth:getLicenseStatus',
  'auth:getMachineFingerprint', 'auth:verifyPassword', 'auth:requestCapability', 'auth:isStepUpRequired',
  'backup:create', 'backup:createWithStored', 'backup:restore', 'backup:verify',
  'backup:listHistory', 'backup:getArchiveStatus', 'backup:hasPassword', 'backup:setPassword',
  'integrity:scanOrphans', 'integrity:orphanReport', 'integrity:getRepairMode', 'integrity:refreshRepairMode',
  'app:relaunch',
]);
const REPAIR_MODE_READ_PREFIXES = [
  'get', 'list', 'status', 'preview', 'scan', 'report', 'verify', 'check', 'compare',
  'history', 'search', 'summary', 'stats', 'read', 'load', 'parse', 'count', 'has', 'is',
];

/** 修复态只允许打开/读取/报告/备份恢复；未知或写语义通道默认拒绝。 */
export function isRepairModeChannelAllowed(channel: string): boolean {
  if (channel.startsWith('window:') || REPAIR_MODE_EXACT.has(channel)) return true;
  const operation = channel.split(':').slice(1).join(':');
  return REPAIR_MODE_READ_PREFIXES.some(prefix => operation.startsWith(prefix));
}

type InvokeListener = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown;

/**
 * 在 register() 执行期间临时替换 ipcMain.handle 为"带认证闸"的版本，
 * 注册结束后恢复原始实现。所有非白名单通道在未认证时返回 UNAUTHORIZED。
 */
export function withAuthGate(register: () => void): void {
  const orig = ipcMain.handle.bind(ipcMain);
  const patched = (channel: string, listener: InvokeListener) => {
    const preAuth = isPreAuthAllowed(channel);
    const wrapped: InvokeListener = (event, ...args) => {
      // P1：任何 IPC 调用都算"用户活跃"——供重维护避开活跃期（见 activity-monitor）。
      markActivity();
      if (!preAuth && !getIsAuthenticated()) {
        return ipcErr(IPC_ERROR_CODES.UNAUTHORIZED, '未认证，请先登录');
      }
      if (referentialIntegrityService.getRepairModeStatus().active && !isRepairModeChannelAllowed(channel)) {
        return ipcErr('DATABASE_REPAIR_MODE', '数据库存在引用孤儿，当前为只读修复模式；请先备份并按完整性报告修复后复检');
      }
      if (HIGH_RISK_DIRECT_MUTATION_CHANNELS.has(channel)) {
        return ipcErr('GOV_CHANGESET_REQUIRED', '高风险配置修改必须通过配置变更集提交、独立复核并生效');
      }
      return listener(event, ...args);
    };
    return orig(channel, wrapped as Parameters<typeof orig>[1]);
  };
  // 临时替换（仅注册期间）
  (ipcMain as unknown as { handle: typeof patched }).handle = patched;
  try {
    register();
  } finally {
    (ipcMain as unknown as { handle: typeof orig }).handle = orig;
  }
}
