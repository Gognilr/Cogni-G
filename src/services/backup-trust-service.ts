import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { app } from 'electron';
import { settingsRepository } from '../repositories/settings-repository';
import { decryptLocalSecret, encryptLocalSecret } from './local-secret-protection';

/**
 * ⚠⚠ **已退役（V6.7 J71 / D2 = ④，2026-09-20）。本文件已无任何调用方，等待 `git rm`。** ⚠⚠
 *
 * 退役原因：这一层用**本机**生成的 Ed25519 锚给备份 manifest 签名、再用同一个本机锚验签。
 * 锚（`backup-trust-anchor.v1.enc`）与解密它所需的 `Local State`（Chromium os_crypt 主密钥）
 * 都在 userData 里，清数据卸载一起删掉 ⇒ **换机 / 重装这个唯一有意义的灾备场景下，
 * 备份永远恢复不了**（阶段 8 二元对照钉死：只补锚仍报签名验证失败，补上 Local State 立刻过签）。
 *
 * 裁定按产品实际形态做减法：本产品**不分发、不外流**，拿到备份而没有软件也没有用处，
 * 因此不需要「谁签发的」这一层。备份的机密性仍由 `aes-256-gcm` + 用户密码保证；
 * 真正会出事的那一类（文件截断、拷贝不全、三个文件版本不配套）改由 manifest 的
 * sha256 交叉校验拦住，见 `backup-service.ts` 的 `BackupTrustMetadata` 注释。
 *
 * **不要在新代码里引用本文件。** 需要"备份完整性"时用 manifest 的 sha256 绑定，
 * 不要复活一套看起来像安全机制、实际不保证什么的东西。
 *
 * ── 以下为退役前的原始实现，仅供追溯 ──────────────────────────────────────
 *
 * S2：本机备份发布者信任锚。
 *
 * 私钥只以本机受保护 envelope 形式落库，签名验证只接受本机锚定的发布者、
 * key id 和公钥指纹。备份文件本身不携带一个“见到即信”的公钥，避免外来
 * 工件把自己的密钥同时伪装成信任根。
 */
const TRUST_ANCHOR_SETTING_KEY = 'backup_trust_anchor_v1';
const TRUST_ANCHOR_SECRET_PURPOSE = 'backup-trust-anchor-v1';
const PUBLISHER_ID = 'cognig-local-backup-publisher';
const ANCHOR_VERSION = 1;
const TRUST_ANCHOR_FILE_NAME = 'backup-trust-anchor.v1.enc';
const MAX_ANCHOR_FILE_SIZE = 128 * 1024;

export interface BackupPublisherIdentity {
  publisherId: string;
  keyId: string;
  fingerprint: string;
}

interface StoredTrustAnchor {
  version: number;
  publisherId: string;
  keyId: string;
  fingerprint: string;
  privateKeyPem: string;
  publicKeyPem: string;
}

export interface SignedBackupManifest extends BackupPublisherIdentity {
  manifestHash: string;
  signature: string;
}

function publicKeyFingerprint(publicKeyPem: string): string {
  const der = crypto.createPublicKey(publicKeyPem).export({ type: 'spki', format: 'der' });
  return crypto.createHash('sha256').update(der).digest('hex');
}

function isValidAnchor(value: unknown): value is StoredTrustAnchor {
  if (!value || typeof value !== 'object') return false;
  const anchor = value as Partial<StoredTrustAnchor>;
  return anchor.version === ANCHOR_VERSION
    && anchor.publisherId === PUBLISHER_ID
    && typeof anchor.keyId === 'string' && /^[a-z0-9:-]{8,160}$/i.test(anchor.keyId)
    && typeof anchor.fingerprint === 'string' && /^[0-9a-f]{64}$/.test(anchor.fingerprint)
    && typeof anchor.privateKeyPem === 'string' && anchor.privateKeyPem.includes('PRIVATE KEY')
    && typeof anchor.publicKeyPem === 'string' && anchor.publicKeyPem.includes('PUBLIC KEY');
}

export class BackupTrustService {
  private anchorFilePath(): string {
    return path.join(app.getPath('userData'), TRUST_ANCHOR_FILE_NAME);
  }

  private persistAnchorEnvelope(value: string): void {
    const target = this.anchorFilePath();
    const temporary = `${target}.next`;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    let fd: number | null = null;
    try {
      fd = fs.openSync(temporary, 'w', 0o600);
      fs.writeFileSync(fd, value, 'utf8');
      fs.fsyncSync(fd);
      fs.closeSync(fd); fd = null;
      fs.renameSync(temporary, target);
      try { fs.chmodSync(target, 0o600); } catch { /* Windows ACL 由 userData/safeStorage 边界承接 */ }
    } finally {
      if (fd !== null) try { fs.closeSync(fd); } catch { /* no-op */ }
      try { fs.rmSync(temporary, { force: true }); } catch { /* no-op */ }
    }
  }

  private readAnchorEnvelope(): { value: string; source: 'file' | 'setting' } | null {
    const target = this.anchorFilePath();
    if (fs.existsSync(target)) {
      const stat = fs.lstatSync(target);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size <= 0 || stat.size > MAX_ANCHOR_FILE_SIZE) {
        throw new Error('外置备份信任锚文件类型或体积非法');
      }
      return { value: fs.readFileSync(target, 'utf8'), source: 'file' };
    }
    const legacy = settingsRepository.get(TRUST_ANCHOR_SETTING_KEY);
    return legacy === null ? null : { value: legacy, source: 'setting' };
  }

  private loadAnchor(): StoredTrustAnchor | null {
    let envelope: { value: string; source: 'file' | 'setting' } | null;
    try { envelope = this.readAnchorEnvelope(); } catch { return null; }
    if (!envelope) return null;
    try {
      const plain = decryptLocalSecret(envelope.value, TRUST_ANCHOR_SECRET_PURPOSE);
      const parsed = JSON.parse(plain) as unknown;
      if (!isValidAnchor(parsed)) return null;
      const publicFingerprint = publicKeyFingerprint(parsed.publicKeyPem);
      const privateFingerprint = publicKeyFingerprint(
        crypto.createPublicKey(crypto.createPrivateKey(parsed.privateKeyPem))
          .export({ type: 'spki', format: 'pem' })
          .toString(),
      );
      if (publicFingerprint !== parsed.fingerprint || privateFingerprint !== parsed.fingerprint
        || parsed.keyId !== `backup-v1:${parsed.fingerprint.slice(0, 24)}`) return null;
      // 旧版本锚位于将被 restore swap 的主库中；首次成功读取后迁到外置 userData 文件，
      // 保证恢复替换主库不会同时替换其验证根。
      if (envelope.source === 'setting') this.persistAnchorEnvelope(envelope.value);
      // 单向迁移：外置文件已经 fsync + 原子落盘后才删除旧 setting；删除失败时本次
      // 加载 fail-closed，后续读取外置锚时会继续重试清除旧副本。
      if (settingsRepository.get(TRUST_ANCHOR_SETTING_KEY) !== null) settingsRepository.delete(TRUST_ANCHOR_SETTING_KEY);
      return parsed;
    } catch {
      return null;
    }
  }

  private createAnchor(): StoredTrustAnchor {
    const pair = crypto.generateKeyPairSync('ed25519');
    const privateKeyPem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const fingerprint = publicKeyFingerprint(publicKeyPem);
    const anchor: StoredTrustAnchor = {
      version: ANCHOR_VERSION,
      publisherId: PUBLISHER_ID,
      keyId: `backup-v1:${fingerprint.slice(0, 24)}`,
      fingerprint,
      privateKeyPem,
      publicKeyPem,
    };
    const stored = encryptLocalSecret(JSON.stringify(anchor), TRUST_ANCHOR_SECRET_PURPOSE);
    this.persistAnchorEnvelope(stored.value);
    return anchor;
  }

  private getOrCreateAnchor(): StoredTrustAnchor {
    const existing = this.loadAnchor();
    if (existing) return existing;
    // 只有“从未设置”才是首次安装。已经存在但无法解密、结构非法或密钥对不匹配
    // 表示本机信任根损坏；此时生成新锚会让所有历史备份无提示地永久失信。
    if (fs.existsSync(this.anchorFilePath()) || settingsRepository.get(TRUST_ANCHOR_SETTING_KEY) !== null) {
      throw new Error('备份发布者信任锚已存在但损坏；已拒绝静默生成新信任根');
    }
    return this.createAnchor();
  }

  getPublisherIdentity(): BackupPublisherIdentity {
    const anchor = this.getOrCreateAnchor();
    return {
      publisherId: anchor.publisherId,
      keyId: anchor.keyId,
      fingerprint: anchor.fingerprint,
    };
  }

  signManifest(manifestHash: string): SignedBackupManifest {
    if (!/^[0-9a-f]{64}$/.test(manifestHash)) throw new Error('备份 manifest hash 格式非法');
    const anchor = this.getOrCreateAnchor();
    const signature = crypto.sign(null, Buffer.from(manifestHash, 'utf8'), anchor.privateKeyPem).toString('base64');
    return {
      publisherId: anchor.publisherId,
      keyId: anchor.keyId,
      fingerprint: anchor.fingerprint,
      manifestHash,
      signature,
    };
  }

  verifyManifest(signed: SignedBackupManifest): boolean {
    if (!signed || !/^[0-9a-f]{64}$/.test(signed.manifestHash)) return false;
    const anchor = this.loadAnchor();
    if (!anchor) return false;
    if (signed.publisherId !== anchor.publisherId
      || signed.keyId !== anchor.keyId
      || signed.fingerprint !== anchor.fingerprint
      || typeof signed.signature !== 'string' || signed.signature.length < 16) {
      return false;
    }
    try {
      return crypto.verify(
        null,
        Buffer.from(signed.manifestHash, 'utf8'),
        anchor.publicKeyPem,
        Buffer.from(signed.signature, 'base64'),
      );
    } catch {
      return false;
    }
  }
}

export const backupTrustService = new BackupTrustService();
