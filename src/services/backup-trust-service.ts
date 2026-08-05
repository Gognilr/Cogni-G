import crypto from 'crypto';
import { settingsRepository } from '../repositories/settings-repository';
import { decryptLocalSecret, encryptLocalSecret } from './local-secret-protection';

/**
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
  private loadAnchor(): StoredTrustAnchor | null {
    const stored = settingsRepository.get(TRUST_ANCHOR_SETTING_KEY);
    if (!stored) return null;
    try {
      const plain = decryptLocalSecret(stored, TRUST_ANCHOR_SECRET_PURPOSE);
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
    settingsRepository.set(TRUST_ANCHOR_SETTING_KEY, stored.value);
    return anchor;
  }

  private getOrCreateAnchor(): StoredTrustAnchor {
    const existing = this.loadAnchor();
    if (existing) return existing;
    // 只有“从未设置”才是首次安装。已经存在但无法解密、结构非法或密钥对不匹配
    // 表示本机信任根损坏；此时生成新锚会让所有历史备份无提示地永久失信。
    if (settingsRepository.get(TRUST_ANCHOR_SETTING_KEY) !== null) {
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
