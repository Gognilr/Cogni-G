/** 仅单机、仅本机选表的独立授予；不走生产 scope、通配职责或管理员隐式授权。 */
import { createHash, randomUUID } from 'crypto';
import { z } from 'zod';
import { getDatabase } from '../main/database';
import type { IpcContext } from '../main/ipc-context';
import { capabilityManager, SECURITY_PROFILE_SETTING_KEY } from '../main/ipc-capabilities';
import { settingsRepository } from '../repositories/settings-repository';
import { userRepository, type User } from '../repositories/user-repository';
import { auditRepository } from '../repositories/audit-repository';
import { LicenseService, licenseService } from './license-service';
import { WorkbookReviewError } from './workbook-review-service';

const digest = (text: string): string => createHash('sha256').update(text).digest('hex');
const binding = (user: User): string => digest(JSON.stringify([user.id, user.username, user.created_at]));
const key = (id: number): string => 'security.workbook_read.v1.' + id;
const record = z.object({
  id: z.string().uuid(), user: z.string().length(64), device: z.string().length(64),
  issuer: z.number().int().positive(), issuedAt: z.string().datetime(),
}).strict();

export interface ReviewLicense {
  current(): { valid: boolean; in_grace_period: boolean; expires_at: string | null };
  device(): string;
}

function productionLicense(): ReviewLicense {
  let previous: string | undefined;
  let verifier = new LicenseService();
  return {
    current() {
      // 生命周期内重新核对授权文件指纹，不接受旧缓存跨换证/撤销。
      const revision = digest(settingsRepository.get('license_file') || '');
      if (revision !== previous) { verifier = new LicenseService(); previous = revision; }
      return verifier.getLicenseStatus();
    },
    device: () => licenseService.getMachineFingerprint(),
  };
}

function deny(): never { throw new WorkbookReviewError('REVIEW_DENIED', '账号没有本机核对授权'); }
function unavailable(): never { throw new WorkbookReviewError('REVIEW_UNAVAILABLE', '暂时无法核实本机核对权限'); }

export class WorkbookReviewAccess {
  constructor(private readonly ctx: IpcContext, private readonly license: ReviewLicense = productionLicense()) {}

  private actor(admin = false) {
    this.ctx.requireAuth();
    const session = this.ctx.currentUser();
    const user = userRepository.findById(session.id);
    if (!user || user.account_kind !== 'human' || user.is_active !== 1 || user.role !== session.role ||
        user.username !== session.username || (admin && user.role !== 'admin')) deny();
    if (admin) this.ctx.requireAdmin();
    return { user, session };
  }

  private device(): string {
    const profile = settingsRepository.get(SECURITY_PROFILE_SETTING_KEY);
    if (profile === 'controlled') deny();
    // 无独立确认的安全档位时不以默认管理员或免二次验证推断任何读权。
    if (profile !== 'single_user') unavailable();
    const status = this.license.current();
    if (!status.valid || status.in_grace_period !== false || !status.expires_at ||
        !(Date.parse(status.expires_at) > Date.now())) deny();
    const machine = this.license.device();
    if (!machine || machine === 'unknown') unavailable();
    return digest(machine);
  }

  private grant(userId: number) {
    const raw = settingsRepository.get(key(userId));
    if (raw === null) return null;
    const value = record.safeParse(JSON.parse(raw));
    if (!value.success) unavailable();
    return value.data;
  }

  /** 每次访问实时验库。撤销再授予产生新 ID，不能复活旧请求。 */
  permit() {
    const { user, session } = this.actor();
    const device = this.device();
    const grant = this.grant(user.id);
    if (!grant || grant.device !== device || grant.user !== binding(user)) deny();
    return { session, grantId: grant.id };
  }

  describe(userId: number) {
    this.actor(true);
    const target = userRepository.findById(userId);
    if (!target || target.account_kind !== 'human') deny();
    const grant = this.grant(userId);
    // 失效、已停用或换机时依旧允许管理员回收，但不产生新权限。
    if (grant) return { grantId: grant.id, canGrant: false };
    this.device();
    return { grantId: null, canGrant: target.is_active === 1 };
  }

  change(userId: number, previousId: string | null, token: string) {
    const db = getDatabase();
    const actor = this.actor(true);
    try { capabilityManager.consume(token, 'workbook.review.manage'); }
    catch { throw new WorkbookReviewError('CAPABILITY_REQUIRED', '请重新验证管理员身份'); }
    return db.transaction(() => {
      const current = this.describe(userId);
      if (current.grantId !== previousId) {
        throw new WorkbookReviewError('REVIEW_CONFLICT', '授权已变化，请刷新后重试');
      }
      const user = userRepository.findById(userId);
      if (!user || user.account_kind !== 'human') deny();
      const id = previousId || randomUUID();
      if (previousId) {
        settingsRepository.delete(key(userId));
      } else {
        if (!current.canGrant) deny();
        settingsRepository.set(key(userId), JSON.stringify(record.parse({
          id, user: binding(user), device: this.device(), issuer: actor.user.id, issuedAt: new Date().toISOString(),
        })));
      }
      auditRepository.writeAuditLog({
        action_code: previousId ? 'WORKBOOK_READ_REVOKED' : 'WORKBOOK_READ_GRANTED',
        action_target_type: 'user', action_target_id: userId, operator_name: actor.user.display_name || actor.user.username,
        detail_json: JSON.stringify({ actorId: actor.user.id, grantId: id }),
      });
      return { granted: !previousId };
    })();
  }
}
