import { makeLogger } from '../logger';
const log = makeLogger('IPC/Auth');
import { ipcMain, app } from 'electron';
import { z } from 'zod';
import { argon2Verify } from 'hash-wasm';
import { hashArgon2idPassword } from '../auth-password';
import { IpcContext } from '../ipc-context';
import { setIsAuthenticated, setCurrentUser, getCurrentUser, setIsQuitting, getIsAuthenticated, getSessionEndSignal } from '../ipc-context';
import { settingsRepository } from '../../repositories/settings-repository';
import { auditRepository } from '../../repositories/audit-repository';
import { capabilityManager } from '../ipc-capabilities';
import { licenseService } from '../../services/license-service';
import tierFeatures from '../../shared/license-tier-features.json';
import { isSandboxActive } from '../sandbox-mode';
import { ipcOk, ipcErr, IPC_ERROR_CODES } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { HIGH_RISK_OPS, isStepUpRequired } from '../ipc-capabilities';
import { userRepository, type User } from '../../repositories/user-repository';
import { RateLimiter } from '../utils/rate-limiter';
import { BoundedKeyedRateLimiter } from '../utils/bounded-keyed-rate-limiter';
import { getDatabase } from '../database';
import { validateAccountPassword } from '../utils/account-password-policy';

// 对外保留原有命名位置；实现参数由 auth-password.ts 单一来源维护。
export { ARGON2_PARAMS } from '../auth-password';

// 全局配置、行业包与破坏性系统操作不属于 operator 的任务级操作面；UI 隐藏不是授权边界。
const ADMIN_ONLY_CAPABILITY_OPS = new Set([
  'lab.verifier.manage',
  'workbook.review.manage',
  'graph.edit', 'graph.reset', 'pack.import', 'collab.import', 'demo.manage', 'model.qualification.assess',
  'model.champion.evaluate', 'model.champion.promote', 'model.champion.rollback',
  'setting.setSuperDevPassword', 'setting.clearDatabase', 'datadir.change',
  'license.revoke',
  'audit:manageStrategyTemplate',
  'audit:upsertRuleForField',
  'field:quickClassifyOutboundB',
  'settings.control.admin', 'settings.securityProfile.switch',
  'backup:create', 'backup:createWithStored', 'backup:setPassword', 'backup:restore',
  'rule.expression.edit', 'rule:deleteConstraintRule', 'rule:confirmDraftRule',
  'rule:ignoreDraftRule', 'rule:importConstraintRules',
  'rule:deleteExpertExperience', 'rule:deleteExpressionRule', 'rule:markCaseAsGoldenTask',
  'industrialLimits.edit',
]);
// 登录属于独立攻击面：不与其它高风险操作共用令牌桶，避免正常维护操作影响认证。
const loginLimiter = new RateLimiter({ tokensPerInterval: 10, intervalMs: 60_000 });
const loginLimitersByUsername = new BoundedKeyedRateLimiter(1_000, 10 * 60_000, 5, 60_000);
const SYSTEM_ACCOUNT_UNMANAGEABLE = '系统账号（数据引擎）由系统自动使用，不能修改、重置密码或停用';
const AUDIT_UNAVAILABLE_MESSAGE = '审计服务不可用，认证或高危授权已阻断';

export class AuthAuditUnavailableError extends Error {
  readonly errorCode = 'AUDIT_UNAVAILABLE';

  constructor(cause: unknown) {
    super(AUDIT_UNAVAILABLE_MESSAGE);
    this.name = 'AuthAuditUnavailableError';
    (this as Error & { cause?: unknown }).cause = cause;
  }
}

export function writeAuthAudit(entry: Parameters<typeof auditRepository.writeAuditLog>[0]): ReturnType<typeof auditRepository.writeAuditLog> {
  try {
    return auditRepository.writeAuditLog(entry);
  } catch (error) {
    log.error(`[Auth] 认证审计写入失败，操作已阻断: ${(error as Error).message}`);
    throw new AuthAuditUnavailableError(error);
  }
}

function authCommitError(error: unknown) {
  if (error instanceof AuthAuditUnavailableError ||
      (error && typeof error === 'object' && (error as { errorCode?: string }).errorCode === 'AUDIT_UNAVAILABLE')) {
    return ipcErr(IPC_ERROR_CODES.AUDIT_UNAVAILABLE, AUDIT_UNAVAILABLE_MESSAGE);
  }
  log.error(`[Auth] 认证事务提交失败: ${(error as Error).message}`);
  return ipcErr(IPC_ERROR_CODES.INTERNAL_ERROR, '认证记录提交失败，操作已阻断');
}

// ── 辅助：对密码进行 Argon2id 哈希 ──────────────────────────────────────────
async function hashPassword(password: string): Promise<string> {
  return hashArgon2idPassword(password);
}

function passwordPolicyError(password: unknown) {
  const validation = validateAccountPassword(password);
  return validation.valid ? null : ipcErr('WEAK_PASSWORD', validation.message);
}

// ── 辅助：迁移旧版单密码到 admin 用户 ────────────────────────────────────────
async function migrateOldPasswordToAdmin(): Promise<void> {
  if (userRepository.countAll() > 0) return; // 已有用户，无需迁移

  const hashV2 = settingsRepository.get('password_hash_v2');
  const hashV1 = settingsRepository.get('password_hash');
  const saltV1 = settingsRepository.get('password_salt');

  if (hashV2) {
    // v2 为 Argon2 编码哈希，可直接迁入用户表。
    const passwordHash = hashV2;
    userRepository.create({ username: 'admin', display_name: '管理员', password_hash: passwordHash, role: 'admin' });
    log.info('[Auth] 已将旧密码迁移为 admin 用户');
    // 清理旧键
    settingsRepository.delete('password_hash_v2');
    settingsRepository.delete('password_hash');
    settingsRepository.delete('password_salt');
  } else if (hashV1) {
    // PBKDF2 旧哈希不能安全地转换为 Argon2。不能创建一个用户无法获知密码的 admin，
    // 改为保持“无用户”状态，让首次管理员向导明确设置新密码。
    settingsRepository.set('legacy_password_reset_required', '1');
    log.warn('[Auth] 检测到旧 PBKDF2 密码，需通过首次管理员向导重设密码');
  }
  // 若既无用户也无旧密码：首次安装，等待前端调用 auth:createInitialAdmin
}

/** K1：step-up 探测入参——只接受一个 op 字符串。 */
const StepUpProbeSchema = z.string().trim().min(1).max(128);

/** 只绑定二验时的主进程登录对象与账户版本，不持有明文密码。 */
function profileProofFor(user: User, ended: AbortSignal): () => boolean {
  return () => {
    if (ended.aborted || !getIsAuthenticated()) return false;
    const current = getCurrentUser();
    const live = userRepository.findById(user.id);
    return current?.id === user.id && current.username === user.username && current.role === 'admin' &&
      live?.username === user.username && live.role === 'admin' && live.account_kind === 'human' &&
      live.is_active === 1 && live.password_hash === user.password_hash && live.created_at === user.created_at;
  };
}

// 同号同名的另一库也不是本次强二验所针对的会话；不允许重新打开库后沿用令牌。
function labVerifierProofFor(user: User, ended: AbortSignal): () => boolean {
  const session = getCurrentUser();
  const db = getDatabase();
  const stillAdmin = profileProofFor(user, ended);
  return () => {
    try {
      return db.open && db === getDatabase() && getCurrentUser() === session && stillAdmin();
    } catch { return false; }
  };
}

export function registerAuthHandlers(ctx: IpcContext): void {

  // 启动时自动迁移
  migrateOldPasswordToAdmin().catch(e => log.error(`[Auth] 迁移失败: ${e}`));

  // ── W-33 新接口 ─────────────────────────────────────────────────────────

  /** 检查系统是否已有用户（决定显示登录页还是初始化页） */
  ipcMain.handle('auth:hasUsers', () => userRepository.countAll() > 0);

  /** 首次安装：创建初始管理员账户 */
  ipcMain.handle('auth:createInitialAdmin', async (_event, params: { username: string; displayName: string; password: string }) => {
    if (userRepository.countAll() > 0) return ipcErr('ALREADY_EXISTS', '系统已有用户，不能重复初始化');
    if (!params?.username || !params?.displayName || !params?.password) return ipcErr('INVALID_PARAM', '参数不完整');
    const passwordError = passwordPolicyError(params.password);
    if (passwordError) return passwordError;
    const hash = await hashPassword(params.password);
    let user: ReturnType<typeof userRepository.create>;
    try {
      user = getDatabase().transaction(() => {
        if (userRepository.countAll() > 0) throw Object.assign(new Error('系统已有用户，不能重复初始化'), { errorCode: 'ALREADY_EXISTS' });
        const created = userRepository.create({ username: params.username, display_name: params.displayName, password_hash: hash, role: 'admin' });
        settingsRepository.delete('password_hash_v2');
        settingsRepository.delete('password_hash');
        settingsRepository.delete('password_salt');
        settingsRepository.delete('legacy_password_reset_required');
        writeAuthAudit({
          action_code: 'INITIAL_ADMIN_CREATED',
          action_target_type: 'user',
          action_target_id: created.id,
          operator_name: created.display_name,
        });
        return created;
      })();
    } catch (error) {
      if (error && typeof error === 'object' && (error as { errorCode?: string }).errorCode === 'ALREADY_EXISTS') {
        return ipcErr('ALREADY_EXISTS', '系统已有用户，不能重复初始化');
      }
      return authCommitError(error);
    }
    setCurrentUser({ id: user.id, username: user.username, display_name: user.display_name, role: 'admin' });
    return ipcOk({ id: user.id, username: user.username, display_name: user.display_name, role: user.role });
  });

  /** 用户名 + 密码登录 */
  ipcMain.handle('auth:login', async (_event, username: string, password: string) => {
    if (!username || !password) return ipcErr('INVALID_PARAM', '用户名和密码不能为空');
    if (!loginLimiter.tryRemoveTokens() || !loginLimitersByUsername.tryRemoveToken(username)) return ipcErr('IPC_RATE_LIMIT_EXCEEDED', '登录尝试过于频繁，请稍后再试');
    const found = userRepository.findByUsername(username);
    // V6.8 S3-2：系统账号（数据引擎）永不可登录——在校验密码之前就按「不存在」处理，
    // 对外同一句「用户名或密码错误」，不暴露这个账号存在；审计里如实记原因。
    const systemAccount = !!found && found.account_kind === 'system';
    const user = systemAccount ? null : found;
    // 不存在用户也执行同量级 Argon2id 工作，避免通过响应时差枚举用户名。
    const ok = user
      ? await argon2Verify({ password, hash: user.password_hash })
      : false;
    if (!user) {
      await hashPassword(password);
      try {
        writeAuthAudit({ action_code: 'LOGIN_FAILED', action_target_type: 'user', operator_name: username, detail_json: JSON.stringify({ reason: systemAccount ? 'system_account_login_refused' : 'unknown_username' }) });
      } catch (error) {
        return authCommitError(error);
      }
      return ipcErr('UNAUTHORIZED', '用户名或密码错误');
    }
    if (!ok) {
      try {
        writeAuthAudit({ action_code: 'LOGIN_FAILED', action_target_type: 'user', action_target_id: user.id, operator_name: username });
      } catch (error) {
        return authCommitError(error);
      }
      return ipcErr('UNAUTHORIZED', '用户名或密码错误');
    }
    const currentUser = { id: user.id, username: user.username, display_name: user.display_name, role: user.role };
    try {
      // P1-06：最后登录时间与正式审计同事务；只有持久化成功后才建立内存会话。
      getDatabase().transaction(() => {
        userRepository.touchLastLogin(user.id);
        writeAuthAudit({ action_code: 'LOGIN_SUCCESS', action_target_type: 'user', action_target_id: user.id, operator_name: user.display_name });
      })();
    } catch (error) {
      return authCommitError(error);
    }
    setCurrentUser(currentUser);
    return ipcOk(currentUser);
  });

  /** 获取当前登录用户信息 */
  ipcMain.handle('auth:getCurrentUser', () => {
    const u = getCurrentUser();
    return u ? ipcOk(u) : ipcErr('UNAUTHORIZED', '未登录');
  });

  /** 注销（锁屏）*/
  ipcMain.handle('auth:lock', () => {
    setCurrentUser(null);
    setIsAuthenticated(false);
    // 注意：不再回发 'app:lock' 给渲染进程。该 IPC 的唯一调用方是渲染进程的
    // lockApp()，它已自行锁定 UI；若再回发 app:lock，渲染进程 onLockApp 监听器
    // 会再次调用 lockApp() → 再调 auth:lock → 再回发 …… 形成无限锁屏回环，
    // 导致登录框「光标闪但打不进字」。主进程主动锁屏（空闲超时，index.ts）走独立
    // 的 webContents.send('app:lock') 路径，不受影响。
    return true;
  });

  /** 修改自己的密码 */
  ipcMain.handle('auth:changeOwnPassword', async (_event, oldPassword: string, newPassword: string) => {
    const cu = getCurrentUser();
    if (!cu) return ipcErr('UNAUTHORIZED', '未登录');
    const user = userRepository.findById(cu.id);
    if (!user) return ipcErr('NOT_FOUND', '用户不存在');
    const ok = await argon2Verify({ password: oldPassword, hash: user.password_hash });
    if (!ok) return ipcErr('UNAUTHORIZED', '旧密码错误');
    const passwordError = passwordPolicyError(newPassword);
    if (passwordError) return passwordError;
    const newHash = await hashPassword(newPassword);
    try {
      getDatabase().transaction(() => {
        if (!userRepository.updatePasswordHash(cu.id, newHash)) {
          throw Object.assign(new Error('用户不存在'), { errorCode: 'NOT_FOUND' });
        }
        writeAuthAudit({
          action_code: 'OWN_PASSWORD_CHANGED',
          action_target_type: 'user',
          action_target_id: cu.id,
          operator_name: cu.display_name,
        });
      })();
    } catch (error) {
      if (error && typeof error === 'object' && (error as { errorCode?: string }).errorCode === 'NOT_FOUND') {
        return ipcErr('NOT_FOUND', '用户不存在');
      }
      return authCommitError(error);
    }
    return ipcOk(true);
  });

  // ── 用户管理（管理员专用）────────────────────────────────────────────────

  ipcMain.handle('auth:listUsers', () => {
    try { ctx.requireAdmin(); } catch(e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    return ipcOk(userRepository.listAll());
  });

  ipcMain.handle('auth:createUser', async (_event, params: { username: string; displayName: string; password: string; role: 'admin' | 'operator' }) => {
    try { ctx.requireAdmin(); } catch(e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    if (!params?.username || !params?.displayName || !params?.password) return ipcErr('INVALID_PARAM', '参数不完整');
    const passwordError = passwordPolicyError(params.password);
    if (passwordError) return passwordError;
    if (params.role !== 'admin' && params.role !== 'operator') return ipcErr('INVALID_PARAM', '用户角色无效');
    if (/^system\./i.test(String(params.username).trim())) return ipcErr('INVALID_PARAM', '「system.」开头的用户名为系统保留');
    if (userRepository.findByUsername(params.username)) return ipcErr('ALREADY_EXISTS', '用户名已存在');
    const hash = await hashPassword(params.password);
    let user: ReturnType<typeof userRepository.create>;
    try {
      user = getDatabase().transaction(() => {
        if (userRepository.findByUsername(params.username)) {
          throw Object.assign(new Error('用户名已存在'), { errorCode: 'ALREADY_EXISTS' });
        }
        const created = userRepository.create({
          username: params.username,
          display_name: params.displayName,
          password_hash: hash,
          role: params.role,
        });
        const actor = getCurrentUser()!;
        writeAuthAudit({
          action_code: 'USER_CREATED',
          action_target_type: 'user',
          action_target_id: created.id,
          operator_name: actor.display_name,
          detail_json: JSON.stringify({ role: created.role }),
        });
        return created;
      })();
    } catch (error) {
      if (error && typeof error === 'object' && (error as { errorCode?: string }).errorCode === 'ALREADY_EXISTS') {
        return ipcErr('ALREADY_EXISTS', '用户名已存在');
      }
      return authCommitError(error);
    }
    return ipcOk({ id: user.id, username: user.username, display_name: user.display_name, role: user.role });
  });

  ipcMain.handle('auth:updateUser', (_event, id: number, data: { display_name?: string; role?: 'admin' | 'operator' }) => {
    try { ctx.requireAdmin(); } catch(e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    if (!id) return ipcErr('INVALID_PARAM', 'id 不能为空');
    if (userRepository.isSystemAccount(id)) return ipcErr('FORBIDDEN', SYSTEM_ACCOUNT_UNMANAGEABLE);
    if (data.role !== undefined && data.role !== 'admin' && data.role !== 'operator') {
      return ipcErr('INVALID_PARAM', '用户角色无效');
    }
    try {
      const ok = getDatabase().transaction(() => {
        const target = userRepository.findById(id);
        if (!target) return false;
        // 检查与写入在同一写事务中，避免并发降级最后一个 admin 的 TOCTOU。
        if (data.role === 'operator' && target.role === 'admin' && userRepository.countAdmins() <= 1) {
          throw Object.assign(new Error('系统至少需要保留一个管理员'), { errorCode: 'LAST_ADMIN' });
        }
        const changed = userRepository.updateProfile(id, data);
        if (!changed) return false;
        const actor = getCurrentUser()!;
        writeAuthAudit({
          action_code: 'USER_UPDATED',
          action_target_type: 'user',
          action_target_id: id,
          operator_name: actor.display_name,
          detail_json: JSON.stringify({
            display_name_changed: data.display_name !== undefined,
            role: data.role ?? target.role,
          }),
        });
        return true;
      })();
      return ok ? ipcOk({ id }) : ipcErr('NOT_FOUND', '用户不存在');
    } catch (error) {
      if (error && typeof error === 'object' && (error as { errorCode?: string }).errorCode === 'LAST_ADMIN') {
        return ipcErr('FORBIDDEN', '系统至少需要保留一个管理员');
      }
      return authCommitError(error);
    }
  });

  ipcMain.handle('auth:resetPassword', async (_event, id: number, newPassword: string) => {
    try { ctx.requireAdmin(); } catch(e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    if (!id || !newPassword) return ipcErr('INVALID_PARAM', '参数不完整');
    if (userRepository.isSystemAccount(id)) return ipcErr('FORBIDDEN', SYSTEM_ACCOUNT_UNMANAGEABLE);
    const passwordError = passwordPolicyError(newPassword);
    if (passwordError) return passwordError;
    const hash = await hashPassword(newPassword);
    try {
      const ok = getDatabase().transaction(() => {
        if (!userRepository.updatePasswordHash(id, hash)) return false;
        const actor = getCurrentUser()!;
        writeAuthAudit({
          action_code: 'USER_PASSWORD_RESET',
          action_target_type: 'user',
          action_target_id: id,
          operator_name: actor.display_name,
        });
        return true;
      })();
      if (!ok) return ipcErr('NOT_FOUND', '用户不存在');
    } catch (error) {
      return authCommitError(error);
    }
    return ipcOk(true);
  });

  ipcMain.handle('auth:setUserActive', (_event, id: number, active: boolean) => {
    try { ctx.requireAdmin(); } catch(e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    if (!id) return ipcErr('INVALID_PARAM', 'id 不能为空');
    if (userRepository.isSystemAccount(id)) return ipcErr('FORBIDDEN', SYSTEM_ACCOUNT_UNMANAGEABLE);
    try {
      const ok = getDatabase().transaction(() => {
        const target = userRepository.findById(id);
        if (!target) return false;
        if (!active && target.role === 'admin' && userRepository.countAdmins() <= 1) {
          throw Object.assign(new Error('系统至少需要保留一个活跃管理员'), { errorCode: 'LAST_ADMIN' });
        }
        const changed = userRepository.setActive(id, active);
        if (!changed) return false;
        const actor = getCurrentUser()!;
        writeAuthAudit({
          action_code: active ? 'USER_ACTIVATED' : 'USER_DEACTIVATED',
          action_target_type: 'user',
          action_target_id: id,
          operator_name: actor.display_name,
        });
        return true;
      })();
      return ok ? ipcOk({ id, active }) : ipcErr('NOT_FOUND', '用户不存在');
    } catch (error) {
      if (error && typeof error === 'object' && (error as { errorCode?: string }).errorCode === 'LAST_ADMIN') {
        return ipcErr('FORBIDDEN', '系统至少需要保留一个活跃管理员');
      }
      return authCommitError(error);
    }
  });

  // ── 向后兼容：仅保留仍有调用方的密码验证接口 ─────────────────────────────
  // verifyPassword：验证当前登录用户的密码（供前端 adminAuthPwd 守卫使用）
  ipcMain.handle('auth:verifyPassword', async (_event, password: string) => {
    const cu = getCurrentUser();
    if (!cu || !password) return false;
    const user = userRepository.findById(cu.id);
    if (!user) return false;
    try { return await argon2Verify({ password, hash: user.password_hash }); } catch { return false; }
  });

  // P3-T1: 许可证管理 IPC
  ipcMain.handle('auth:getLicenseStatus', () => {
    return { ...licenseService.getLicenseStatus(), tier_features: tierFeatures };
  });

  ipcMain.handle('auth:importLicense', (_event, licenseJson: string) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr(IPC_ERROR_CODES.UNAUTHORIZED, (e as Error).message); }
    if (isSandboxActive()) {
      return { ok: false, error: '沙箱模式下禁止许可证写操作' };
    }
    if (!licenseJson || typeof licenseJson !== 'string') {
      return { ok: false, error: '许可证内容不能为空' };
    }
    // V6.7 J5：许可证导入**改变系统能力边界**，必须留痕。此前成功与失败都零审计——
    // 对照组（建管理员、演示种子阻断）都有审计，说明机制本身是好的，只是这条路没接。
    // ⚠ 只记可复核的**结论性字段**，不落许可证原文（含签名，且对追溯无用）。
    const actor = ctx.actor().name;
    try {
      const status = licenseService.importLicense(licenseJson);
      auditRepository.writeAuditLog({
        action_code: 'LICENSE_IMPORTED', action_target_type: 'license', operator_name: actor,
        detail_json: JSON.stringify({
          tier: status.tier ?? null, valid: status.valid, in_grace_period: status.in_grace_period,
          licensee: status.licensee ?? null, expires_at: status.expires_at ?? null,
          feature_count: Array.isArray(status.features) ? status.features.length : 0,
          features: Array.isArray(status.features) ? status.features : [],
        }),
      });
      return { ok: true, status };
    } catch (e: unknown) {
      // 失败同样要留痕：没通过验签/过期的证被谁在什么时候试着导入过，是安全线索。
      auditRepository.writeAuditLog({
        action_code: 'LICENSE_IMPORT_FAILED', action_target_type: 'license', operator_name: actor,
        detail_json: JSON.stringify({ reason: (e as Error).message }),
      });
      return { ok: false, error: (e as Error).message };
    }
  });

  ipcMain.handle('auth:revokeLicense', (_event, token?: string) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr(IPC_ERROR_CODES.UNAUTHORIZED, (e as Error).message); }
    if (isSandboxActive()) {
      return { ok: false, error: '沙箱模式下禁止许可证写操作' };
    }
    try { capabilityManager.consume(token || '', 'license.revoke'); }
    catch (error) {
      const result = error as { errorCode?: string; message: string };
      return ipcErr(result.errorCode || IPC_ERROR_CODES.CAPABILITY_REQUIRED, result.message);
    }
    const before = licenseService.getLicenseStatus();
    try {
      getDatabase().transaction(() => {
        licenseService.revokeLicense();
        writeAuthAudit({
          action_code: 'LICENSE_REVOKED', action_target_type: 'license', operator_name: ctx.actor().name,
          detail_json: JSON.stringify({ revoked_tier: before.tier ?? null, revoked_licensee: before.licensee ?? null }),
        });
      })();
      return { ok: true };
    } catch (error) {
      return authCommitError(error);
    }
  });

  ipcMain.handle('auth:getMachineFingerprint', () => {
    return { fingerprint: licenseService.getMachineFingerprint() };
  });

  /**
   * V6.7 K1：查询某个 op 在当前安全档位下是否**仍然**需要二次验证。
   *
   * 为什么必须有这个查询：K1 把判断放在后端 `CapabilityManager.verify()` 里，
   * 后端确实不再要令牌了——但**前端并不知道**，仍会照旧弹密码框，用户体验一点没变。
   * 首客验收真机实测就撞到这一幕：门全绿、后端放行，密码框照弹。
   *
   * 因此前端唯一入口 `requestCapabilityToken()` 在弹框**之前**先问这里；
   * 返回 false 就直接放行、连框都不弹。判据仍然只在后端一处（`isStepUpRequired`），
   * 前端不做任何本地推断，避免两边各写一套迟早跑偏。
   */
  ipcMain.handle('auth:isStepUpRequired', (_event, raw: unknown) => {
    const parsed = parseIpcInput(StepUpProbeSchema, raw);
    // 形态不合法或不是已知高危 op，一律按"需要"回答：
    // 宁可多问一次，也不能因为拼错名字而静默放行。
    if (!parsed.ok || !HIGH_RISK_OPS.has(parsed.data)) return ipcOk({ required: true });
    return ipcOk({ required: isStepUpRequired(parsed.data) });
  });

  // T4 Capability Token：二次验证当前用户密码后签发一次性 capability token（30s TTL）
  ipcMain.handle('auth:requestCapability', async (_event, password: string, op: string) => {
    if (!HIGH_RISK_OPS.has(op)) {
      return ipcErr(IPC_ERROR_CODES.INVALID_PARAM, `未知的高危操作: ${op}`);
    }
    const cu = getCurrentUser();
    if (!cu) return ipcErr(IPC_ERROR_CODES.UNAUTHORIZED, '未登录，无法申请 capability token');
    if (ADMIN_ONLY_CAPABILITY_OPS.has(op) && cu.role !== 'admin') {
      try {
        writeAuthAudit({
          action_code: 'capability_request_failed',
          action_target_type: 'user',
          action_target_id: cu.id,
          operator_name: cu.display_name,
          detail_json: JSON.stringify({ op, reason: 'admin_required' }),
        });
      } catch (error) {
        return authCommitError(error);
      }
      return ipcErr(IPC_ERROR_CODES.UNAUTHORIZED, `操作 ${op} 仅限管理员申请 capability token`);
    }
    const user = userRepository.findById(cu.id);
    if (!user) return ipcErr(IPC_ERROR_CODES.UNAUTHORIZED, '用户不存在');

    // V6.7 K1：单机专家档位下，**非保留集**操作免密签发。
    //
    // 省掉的只是"再输一次刚刚登录用过的那个密码"——令牌本身照常签发，
    // 后续 `verify()` 的一次性消费、防重放、actor 绑定**一字未改**。
    // 因此这里不是"关掉了安全检查"，而是"不再重复索取同一份身份证明"。
    // 管理员限定（ADMIN_ONLY_CAPABILITY_OPS）在上方已先行判过，本分支不绕过它。
    // 审计照常写入，只是用独立动作码标明这一枚令牌是按档位自动授予的。
    if (!isStepUpRequired(op)) {
      try {
        writeAuthAudit({
          action_code: 'capability_auto_granted',
          action_target_type: 'user',
          action_target_id: cu.id,
          operator_name: cu.display_name,
          detail_json: JSON.stringify({ op, profile: 'single_user' }),
        });
      } catch (error) {
        return authCommitError(error);
      }
      // 返回结构与下方正常签发路径**逐字段一致**，免得调用方要分两种情况解析。
      return ipcOk({ token: capabilityManager.issue(op, cu.id), op, expires_in_ms: capabilityManager.ttlFor(op) });
    }

    const ended = getSessionEndSignal();
    const proof = op === 'lab.verifier.manage' ? labVerifierProofFor(user, ended)
      : op === 'settings.securityProfile.switch' ? profileProofFor(user, ended) : undefined;
    if (proof && !proof()) return ipcErr(IPC_ERROR_CODES.UNAUTHORIZED, '请重新验证管理员身份');
    const passwordOk = typeof password === 'string' && password.length > 0 &&
      await argon2Verify({ password, hash: user.password_hash }).catch(() => false);
    // 密码计算可能跨过锁屏、同人重登或切档；回收后不允许迟到的异步请求补发令牌。
    if (ended.aborted || !getIsAuthenticated() || getCurrentUser() !== cu || (proof && !proof())) {
      return ipcErr(IPC_ERROR_CODES.UNAUTHORIZED, '账号或会话已变化，请重新验证');
    }
    if (!passwordOk) {
      try {
        writeAuthAudit({
          action_code: 'capability_request_failed',
          action_target_type: 'user',
          action_target_id: cu.id,
          operator_name: cu.display_name,
          detail_json: JSON.stringify({ op, reason: 'wrong_password' }),
        });
      } catch (error) {
        return authCommitError(error);
      }
      return ipcErr(IPC_ERROR_CODES.UNAUTHORIZED, '密码错误，capability token 签发失败');
    }
    try {
      writeAuthAudit({
        action_code: 'capability_request_approved',
        action_target_type: 'user',
        action_target_id: cu.id,
        operator_name: cu.display_name,
        detail_json: JSON.stringify({ op }),
      });
    } catch (error) {
      return authCommitError(error);
    }
    // P0-#5：token 绑定签发用户（会话切换/登出时整体作废），并如实回报该 op 的真实 TTL
    const token = capabilityManager.issue(op, cu.id, proof);
    return ipcOk({ token, op, expires_in_ms: capabilityManager.ttlFor(op) });
  });

  // ── UI-4：无边框窗口控制 ─────────────────────────────────────────────────

  ipcMain.handle('window:minimize', () => { ctx.getMainWindow()?.minimize(); });
  ipcMain.handle('window:maximize', () => { const w = ctx.getMainWindow(); w?.isMaximized() ? w.restore() : w?.maximize(); });
  // 修复：不预先 setIsQuitting(true)，让 index.ts 的 close 事件读取 tray_on_close 设置
  // 若 tray_on_close=minimize（默认）→ e.preventDefault() + hide() 最小化到托盘
  // 若 tray_on_close=exit → index.ts 里 setIsQuitting(true) + return 真正退出
  ipcMain.handle('window:close',    () => { ctx.getMainWindow()?.close(); });

  // ML 引擎打包完成后的「自动重启应用」。延迟一拍让本次 IPC 回执先刷出，
  // 再走优雅退出钩子（stopMlService + closeDatabase），与沙箱切换重启同一范式。
  ipcMain.handle('app:relaunch', () => {
    setTimeout(() => {
      try { setIsQuitting(true); } catch { /* 忽略 */ }
      try { app.relaunch(); } catch { /* 忽略 */ }
      try { app.quit(); } catch { /* 忽略 */ }
    }, 400);
    return ipcOk({ relaunching: true });
  });
}
