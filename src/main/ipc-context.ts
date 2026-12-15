import { BrowserWindow } from 'electron';
import path from 'path';
import { RateLimiter } from './utils/rate-limiter';
import {
  capabilityManager, bindSecurityProfileResolver,
  DEFAULT_SECURITY_PROFILE, SECURITY_PROFILE_SETTING_KEY,
} from './ipc-capabilities';
import { settingsRepository } from '../repositories/settings-repository';
import { assertEntityAccess as assertEntityAccessForActor } from './entity-access-guard';
import type { EntityAccessResult, EntityAction, EntityId, EntityKind } from './entity-access-guard';

// ── 共享上下文接口 ────────────────────────────────────────────────────────────
export interface IpcContext {
  requireAuth(): void;
  /** W-33：要求当前用户为管理员，否则抛出 UNAUTHORIZED */
  requireAdmin(): void;
  /** W-33：返回当前登录用户，未登录时抛出 */
  currentUser(): CurrentUser;
  /**
   * IPC 审计/工作流的唯一可信操作者来源。
   *
   * handler 不得使用渲染进程传入的 operatorName/ownerName 写审计或业务归属；
   * 兼容参数只能作为展示备注，真实身份一律从当前主进程会话取得。
   */
  actor(): IpcActor;
  /**
   * P0 越权修复：校验当前用户是否有权访问指定任务。
   * admin 放行；operator 仅可访问自己创建、负责或执行的任务。
   * 存在性与权限均由统一实体守卫 fail-closed 处理。
   */
  assertTaskAccess(taskId: number): void;
  /** V5.7 S1：由实体自身 ID 反查根实体并按当前主进程用户执行统一访问校验。 */
  assertEntityAccess(kind: EntityKind, id: EntityId, action: EntityAction): EntityAccessResult;
  getMainWindow(): BrowserWindow | null;
  getIsQuitting(): boolean;
  setIsQuitting(v: boolean): void;
  sensitiveIpcLimiter: RateLimiter;
  mainWindowId: number | null;
  assertSafeFilePath(p: unknown): asserts p is string;
  assertPositiveInt(v: unknown, name?: string): asserts v is number;
  assertString(v: unknown, name?: string): asserts v is string;
  assertNonEmptyString(v: unknown, name?: string): asserts v is string;
  validateShape<T>(v: unknown, schema: Record<string, (x: unknown) => boolean>, name: string): T;
}

// ── 模块级可变状态 ────────────────────────────────────────────────────────────

/** 主进程端会话状态：只有成功通过密码验证后才为 true */
let _isAuthenticated = false;
// 只通知主进程内的临时资源，不授予权限。新会话使用独立信号，旧清理不可取消新操作。
let sessionEnd = new AbortController();
export function getSessionEndSignal(): AbortSignal { return sessionEnd.signal; }

function retireSessionResources(): void {
  const previous = sessionEnd;
  sessionEnd = new AbortController();
  previous.abort();
}

let _mainWindow: BrowserWindow | null = null;
let _isQuitting = false;
let _mainWindowId: number | null = null;

// W-33：当前登录用户（null = 未登录）
export interface CurrentUser {
  id: number;
  username: string;
  display_name: string;
  role: 'admin' | 'operator';
}

/** 传递给服务层的最小操作者快照，避免服务层重新读取可变会话状态。 */
export interface IpcActor {
  userId: number;
  username: string;
  displayName: string;
  /** 审计与既有服务使用的稳定展示名。 */
  name: string;
  role: 'admin' | 'operator';
}
let _currentUser: CurrentUser | null = null;
capabilityManager.bindActorUserIdResolver(() => _currentUser?.id ?? null);

// V6.7 K1：把"安全档位"解析器接到 capability 层。
// 惰性求值——注册时数据库尚未就绪也无妨，真正读取发生在第一次高危操作时；
// 读不到（库未初始化/该行不存在）即退到 `DEFAULT_SECURITY_PROFILE`（单机专家档），
// 与产品默认值一致，不会出现"因为读设置失败而突然变严格"的意外摩擦。
bindSecurityProfileResolver(() => {
  // A missing setting uses the documented installation default. Unknown/corrupt values are not a self-approval grant.
  // Let read errors reach the two policy accessors: authorization fails closed, ordinary step-up retains its own fallback.
  const raw=settingsRepository.get(SECURITY_PROFILE_SETTING_KEY);
  if(raw==null||raw==='')return DEFAULT_SECURITY_PROFILE;
  if(raw==='single_user'||raw==='controlled')return raw;
  throw new Error('无法确认安全档位');
});

// DR-4：敏感 IPC 令牌桶限流器（30 次/分钟，整窗口共享）
export const sensitiveIpcLimiter = new RateLimiter({ tokensPerInterval: 30 });

// ── 状态访问器（供 index.ts / bootstrap.ts 使用）─────────────────────────────

export function setIsAuthenticated(v: boolean): void {
  const ended = _isAuthenticated && !v;
  _isAuthenticated = v;
  if (ended) retireSessionResources();
}

export function getIsAuthenticated(): boolean {
  return _isAuthenticated;
}

export function setMainWindow(win: BrowserWindow | null): void {
  _mainWindow = win;
  _mainWindowId = win ? win.webContents.id : null;
}

export function getMainWindow(): BrowserWindow | null {
  return _mainWindow;
}

export function getIsQuitting(): boolean {
  return _isQuitting;
}

export function setIsQuitting(v: boolean): void {
  _isQuitting = v;
}

export function getMainWindowId(): number | null {
  return _mainWindowId;
}

// W-33：当前用户访问器
export function setCurrentUser(user: CurrentUser | null): void {
  // P0-#5：用户切换或登出时，作废全部高危 capability token（防跨会话存活）。
  const changed = (_currentUser?.id ?? null) !== (user?.id ?? null);
  // 核对授权以本次登录对象为界；同一账号重新登录也不能沿用上次的临时表。
  const replaced = _isAuthenticated && _currentUser !== user;
  _currentUser = user;
  if (user) _isAuthenticated = true;
  else _isAuthenticated = false;
  if (changed) capabilityManager.clearAll();
  if (replaced) retireSessionResources();
}

export function getCurrentUser(): CurrentUser | null {
  return _currentUser;
}

// ── 校验 / 工具函数（也以独立导出形式保留，供 handler 文件直接用）────────────

/** 校验渲染进程传入的文件路径：必须是绝对路径且不含路径穿越序列 */
export function assertSafeFilePath(filePath: unknown): asserts filePath is string {
  if (!filePath || typeof filePath !== 'string') throw new Error('无效的文件路径');
  const normalized = path.normalize(filePath);
  if (!path.isAbsolute(normalized)) throw new Error('文件路径必须是绝对路径');
  // path.normalize 在 Windows 会把 ..\ 保留，需额外检查
  const parts = normalized.split(path.sep);
  if (parts.includes('..')) throw new Error('文件路径包含非法的路径穿越字符');
}

export function assertPositiveInt(val: unknown, name = '参数'): asserts val is number {
  if (typeof val !== 'number' || !Number.isInteger(val) || val <= 0) {
    throw new Error(`${name} 必须是正整数，收到：${val}`);
  }
}

export function assertString(val: unknown, name = '参数'): asserts val is string {
  if (typeof val !== 'string') throw new Error(`${name} 必须是字符串，收到：${typeof val}`);
}

export function assertNonEmptyString(val: unknown, name = '参数'): asserts val is string {
  assertString(val, name);
  if (val.trim().length === 0) throw new Error(`${name} 不能为空字符串`);
}

/**
 * 通用对象结构校验：传入 schema 描述符（字段名 → 检查函数），不满足则抛出错误。
 * 用于替代针对每个 handler 手写类型守卫的重复代码。
 */
export function validateShape<T>(val: unknown, schema: Record<string, (v: unknown) => boolean>, name: string): T {
  if (typeof val !== 'object' || val === null || Array.isArray(val)) {
    throw new Error(`${name} 必须是对象`);
  }
  for (const [key, check] of Object.entries(schema)) {
    if (!check((val as Record<string, unknown>)[key])) {
      throw new Error(`${name}.${key} 类型或值不合法`);
    }
  }
  return val as T;
}

// ── 工厂函数 ──────────────────────────────────────────────────────────────────

/** 创建 IpcContext 的具体实例（绑定到模块级状态） */
export function createIpcContext(): IpcContext {
  return {
    requireAuth(): void {
      if (!_isAuthenticated) throw new Error('未认证，请先登录');
    },
    requireAdmin(): void {
      if (!_currentUser) throw new Error('未认证，请先登录');
      if (_currentUser.role !== 'admin') throw new Error('权限不足：此操作需要管理员权限');
    },
    currentUser(): CurrentUser {
      if (!_currentUser) throw new Error('未认证，请先登录');
      return _currentUser;
    },
    actor(): IpcActor {
      if (!_currentUser) throw new Error('未认证，请先登录');
      return {
        userId: _currentUser.id,
        username: _currentUser.username,
        displayName: _currentUser.display_name,
        name: _currentUser.display_name || _currentUser.username,
        role: _currentUser.role,
      };
    },
    assertTaskAccess(taskId: number): void {
      if (!_currentUser) throw new Error('未认证，请先登录');
      try {
        assertEntityAccessForActor(_currentUser, 'task', taskId, 'read');
      } catch (error) {
        // 保持既有不泄露语义：不存在的任务交给下游返回 not-found；真实存在但未获
        // creator/responsible/executor 授权的任务仍由统一实体守卫 fail-closed。
        if ((error as { errorCode?: string }).errorCode === 'ENTITY_NOT_FOUND') return;
        throw error;
      }
    },
    assertEntityAccess(kind: EntityKind, id: EntityId, action: EntityAction): EntityAccessResult {
      if (!_currentUser) throw new Error('未认证，请先登录');
      return assertEntityAccessForActor(_currentUser, kind, id, action);
    },
    getMainWindow(): BrowserWindow | null {
      return _mainWindow;
    },
    getIsQuitting(): boolean {
      return _isQuitting;
    },
    setIsQuitting(v: boolean): void {
      _isQuitting = v;
    },
    get sensitiveIpcLimiter() {
      return sensitiveIpcLimiter;
    },
    get mainWindowId() {
      return _mainWindowId;
    },
    assertSafeFilePath,
    assertPositiveInt,
    assertString,
    assertNonEmptyString,
    validateShape,
  };
}
