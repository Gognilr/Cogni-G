import crypto from 'crypto';
import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import type { IpcActor } from '../main/ipc-context';
import { auditRepository } from '../repositories/audit-repository';
import { decryptLocalSecret, encryptLocalSecret } from './local-secret-protection';
import { licenseService } from './license-service';

export type ProtectedSettingSecretName = 'collab_machine_signing_key_v1' | 'desens_hmac_key';

interface ProtectedSecretVersion {
  version: number;
  ciphertext: string;
  created_at: string;
}

interface ProtectedSecretEnvelope {
  schema: 'cognig.protected-setting-secret.v1';
  name: ProtectedSettingSecretName;
  active_version: number;
  versions: ProtectedSecretVersion[];
}

/** 明文材料仅可进入以备份密码加密的载荷。 */
export interface BackupKeyring {
  name: ProtectedSettingSecretName;
  active_version: number;
  versions: Array<Omit<ProtectedSecretVersion, 'ciphertext'> & { material: string }>;
}

export interface CollabMachineSigningKey {
  version: number;
  privateKeyPem: string;
  publicKeyPem: string;
  fingerprint: string;
}

const PROTECTED_PREFIX = 'protected_secret.v1.';
const SECRET_NAMES: readonly ProtectedSettingSecretName[] = [
  'collab_machine_signing_key_v1',
  'desens_hmac_key',
];

function protectedKey(name: ProtectedSettingSecretName): string {
  return `${PROTECTED_PREFIX}${name}`;
}

function purpose(name: ProtectedSettingSecretName, version: number): string {
  return `protected-setting-secret-v1:${name}:${version}`;
}

function readSetting(db: Database.Database, key: string): string | null {
  const row = db.prepare('SELECT setting_value FROM app_settings WHERE setting_key=?').get(key) as { setting_value: string } | undefined;
  return row?.setting_value ?? null;
}

function writeSetting(db: Database.Database, key: string, value: string): void {
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO app_settings (setting_key,setting_value,updated_at) VALUES (?,?,?)
    ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_at=excluded.updated_at`)
    .run(key, value, now);
}

function parseEnvelope(raw: string, expectedName: ProtectedSettingSecretName): ProtectedSecretEnvelope {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new Error(`受保护秘密 ${expectedName} 的版本记录已损坏`); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`受保护秘密 ${expectedName} 的版本记录无效`);
  const envelope = value as Partial<ProtectedSecretEnvelope>;
  if (envelope.schema !== 'cognig.protected-setting-secret.v1' || envelope.name !== expectedName
      || typeof envelope.active_version !== 'number' || !Number.isInteger(envelope.active_version)
      || !Array.isArray(envelope.versions) || envelope.versions.length === 0) {
    throw new Error(`受保护秘密 ${expectedName} 的版本记录无效`);
  }
  const seen = new Set<number>();
  for (const item of envelope.versions) {
    if (!item || !Number.isInteger(item.version) || item.version < 1 || seen.has(item.version)
        || typeof item.ciphertext !== 'string' || typeof item.created_at !== 'string') {
      throw new Error(`受保护秘密 ${expectedName} 的版本项无效`);
    }
    seen.add(item.version);
  }
  if (!seen.has(envelope.active_version)) throw new Error(`受保护秘密 ${expectedName} 的 active_version 不存在`);
  return envelope as ProtectedSecretEnvelope;
}

function collabMaterial(): string {
  const pair = crypto.generateKeyPairSync('ed25519');
  const privateKeyPem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  return JSON.stringify({
    privateKeyPem,
    publicKeyPem,
    // 保持协作包既有 fingerprint 口径：对 PEM 文本做 SHA-256 并截取前 16 位。
    // 该值已写入历史 manifest，不能因密钥材料迁入 protected envelope 而静默换算法。
    fingerprint: crypto.createHash('sha256').update(publicKeyPem, 'utf-8').digest('hex').slice(0, 16),
    machine_fingerprint: licenseService.getMachineFingerprint(),
  });
}

function validateCollabMaterial(raw: string): Omit<CollabMachineSigningKey, 'version'> {
  let parsed: { privateKeyPem?: string; publicKeyPem?: string; fingerprint?: string };
  try { parsed = JSON.parse(raw); } catch { throw new Error('协作包签名私钥材料不是合法 JSON'); }
  if (!parsed.privateKeyPem || !parsed.publicKeyPem) throw new Error('协作包签名密钥对不完整');
  const privateKey = crypto.createPrivateKey(parsed.privateKeyPem);
  const publicKey = crypto.createPublicKey(parsed.publicKeyPem);
  const probe = crypto.randomBytes(32);
  if (!crypto.verify(null, probe, publicKey, crypto.sign(null, probe, privateKey))) throw new Error('协作包签名密钥对不匹配');
  const fingerprint = crypto.createHash('sha256').update(parsed.publicKeyPem, 'utf-8').digest('hex').slice(0, 16);
  if (parsed.fingerprint && parsed.fingerprint !== fingerprint) throw new Error('协作包签名密钥指纹不匹配');
  return { privateKeyPem: parsed.privateKeyPem, publicKeyPem: parsed.publicKeyPem, fingerprint };
}

function validateHmacMaterial(raw: string): Buffer {
  const value = Buffer.from(raw, 'base64');
  if (value.length !== 32 || value.toString('base64') !== raw) throw new Error('脱敏 HMAC 密钥必须是 32 字节规范 Base64');
  return value;
}

export class ProtectedSettingsSecretService {
  private decryptedCache = new Map<string, string>();

  private generate(name: ProtectedSettingSecretName): string {
    return name === 'collab_machine_signing_key_v1' ? collabMaterial() : crypto.randomBytes(32).toString('base64');
  }

  private validate(name: ProtectedSettingSecretName, material: string): void {
    if (name === 'collab_machine_signing_key_v1') validateCollabMaterial(material);
    else validateHmacMaterial(material);
  }

  private decryptVersion(name: ProtectedSettingSecretName, item: ProtectedSecretVersion): string {
    const cacheKey = `${name}:${item.version}:${item.ciphertext}`;
    const cached = this.decryptedCache.get(cacheKey);
    if (cached) return cached;
    const plain = decryptLocalSecret(item.ciphertext, purpose(name, item.version));
    this.validate(name, plain);
    this.decryptedCache.set(cacheKey, plain);
    return plain;
  }

  exportBackupKeyrings(db: Database.Database): BackupKeyring[] {
    return SECRET_NAMES.flatMap(name => {
      const raw = readSetting(db, protectedKey(name));
      if (!raw) return [];
      const envelope = parseEnvelope(raw, name);
      return [{ name, active_version: envelope.active_version, versions: envelope.versions.map(item => {
        const material = decryptLocalSecret(item.ciphertext, purpose(name, item.version));
        this.validate(name, material);
        return { version: item.version, created_at: item.created_at, material };
      }) }];
    });
  }

  restoreBackupKeyrings(db: Database.Database, keyrings: unknown): void {
    if (!Array.isArray(keyrings)) throw new Error('备份的密钥环记录无效');
    let restored = 0;
    for (const name of SECRET_NAMES) {
      const raw = readSetting(db, protectedKey(name));
      if (!raw) continue;
      const saved = parseEnvelope(raw, name);
      const portable = keyrings.find((item): item is BackupKeyring => !!item && item.name === name);
      if (!portable || portable.active_version !== saved.active_version || !Array.isArray(portable.versions)
          || portable.versions.length !== saved.versions.length) throw new Error('备份的密钥环与主库快照不匹配');
      const versions = saved.versions.map((item, index) => {
        const input = portable.versions[index];
        if (!input || input.version !== item.version || input.created_at !== item.created_at || typeof input.material !== 'string') {
          throw new Error('备份的密钥版本与主库快照不匹配');
        }
        this.validate(name, input.material);
        return { ...item, ciphertext: encryptLocalSecret(input.material, purpose(name, item.version)).value };
      });
      writeSetting(db, protectedKey(name), JSON.stringify({ ...saved, versions }));
      restored++;
    }
    if (restored !== keyrings.length) throw new Error('备份含有重复或未识别的密钥环');
  }

  private ensureOne(db: Database.Database, name: ProtectedSettingSecretName, actorName: string): ProtectedSecretEnvelope {
    const existing = readSetting(db, protectedKey(name));
    if (existing) {
      const envelope = parseEnvelope(existing, name);
      envelope.versions.forEach(item => this.decryptVersion(name, item));
      // 中断重放：新记录已经提交而 legacy 删除未发生时，仅删除已验证的冗余旧副本。
      if (readSetting(db, name) !== null) db.prepare('DELETE FROM app_settings WHERE setting_key=?').run(name);
      return envelope;
    }

    const legacy = readSetting(db, name);
    const material = legacy ?? this.generate(name);
    this.validate(name, material);
    const encrypted = encryptLocalSecret(material, purpose(name, 1)).value;
    const envelope: ProtectedSecretEnvelope = {
      schema: 'cognig.protected-setting-secret.v1', name, active_version: 1,
      versions: [{ version: 1, ciphertext: encrypted, created_at: new Date().toISOString() }],
    };
    writeSetting(db, protectedKey(name), JSON.stringify(envelope));
    db.prepare('DELETE FROM app_settings WHERE setting_key=?').run(name);
    auditRepository.writeAuditLog({
      action_code: legacy === null ? 'PROTECTED_SECRET_INITIALIZED' : 'PROTECTED_SECRET_MIGRATED',
      action_target_type: 'protected_setting_secret', action_target_id: 0,
      operator_name: actorName,
      detail_json: JSON.stringify({ name, active_version: 1, source: legacy === null ? 'generated' : 'legacy_app_settings' }),
    }, db);
    return envelope;
  }

  migrateLegacySecrets(actor: IpcActor): { migrated: ProtectedSettingSecretName[]; active_versions: Record<string, number> } {
    if (actor.role !== 'admin') throw new Error('权限不足：秘密迁移仅限管理员');
    const db = getDatabase();
    const before = new Set(SECRET_NAMES.filter(name => readSetting(db, protectedKey(name)) !== null));
    const result = db.transaction(() => {
      const active_versions: Record<string, number> = {};
      for (const name of SECRET_NAMES) active_versions[name] = this.ensureOne(db, name, actor.name).active_version;
      return { migrated: SECRET_NAMES.filter(name => !before.has(name)), active_versions };
    })();
    this.decryptedCache.clear();
    return result;
  }

  rotate(names: ProtectedSettingSecretName[], actor: IpcActor): { active_versions: Record<string, number> } {
    if (actor.role !== 'admin') throw new Error('权限不足：密钥轮换仅限管理员');
    if (!Array.isArray(names) || names.length === 0 || new Set(names).size !== names.length
        || names.some(name => !SECRET_NAMES.includes(name))) throw new Error('密钥轮换名称无效或重复');
    const db = getDatabase();
    const result = db.transaction(() => {
      const active_versions: Record<string, number> = {};
      for (const name of names) {
        const current = this.ensureOne(db, name, actor.name);
        const nextVersion = Math.max(...current.versions.map(item => item.version)) + 1;
        const material = this.generate(name);
        this.validate(name, material);
        const next: ProtectedSecretEnvelope = {
          ...current,
          active_version: nextVersion,
          versions: [...current.versions, {
            version: nextVersion,
            ciphertext: encryptLocalSecret(material, purpose(name, nextVersion)).value,
            created_at: new Date().toISOString(),
          }],
        };
        writeSetting(db, protectedKey(name), JSON.stringify(next));
        auditRepository.writeAuditLog({
          action_code: 'PROTECTED_SECRET_ROTATED', action_target_type: 'protected_setting_secret', action_target_id: 0,
          operator_name: actor.name,
          detail_json: JSON.stringify({ name, previous_version: current.active_version, active_version: nextVersion }),
        }, db);
        active_versions[name] = nextVersion;
      }
      return { active_versions };
    })();
    this.decryptedCache.clear();
    return result;
  }

  getCollabMachineSigningKey(): CollabMachineSigningKey {
    const db = getDatabase();
    const envelope = db.transaction(() => this.ensureOne(db, 'collab_machine_signing_key_v1', 'system:settings-secret-migration'))();
    const item = envelope.versions.find(value => value.version === envelope.active_version)!;
    return { version: item.version, ...validateCollabMaterial(this.decryptVersion(envelope.name, item)) };
  }

  verifyCollabMachineSignature(payload: Buffer, signature: Buffer): { valid: boolean; version: number | null } {
    const db = getDatabase();
    const envelope = db.transaction(() => this.ensureOne(db, 'collab_machine_signing_key_v1', 'system:settings-secret-migration'))();
    for (const item of envelope.versions) {
      const key = validateCollabMaterial(this.decryptVersion(envelope.name, item));
      try {
        if (crypto.verify(null, payload, key.publicKeyPem, signature)) return { valid: true, version: item.version };
      } catch { /* 继续尝试旧版本。 */ }
    }
    return { valid: false, version: null };
  }

  getHmacKeyring(): Array<{ version: number; key: Buffer; active: boolean }> {
    const db = getDatabase();
    const envelope = db.transaction(() => this.ensureOne(db, 'desens_hmac_key', 'system:settings-secret-migration'))();
    return envelope.versions.map(item => ({
      version: item.version,
      key: validateHmacMaterial(this.decryptVersion(envelope.name, item)),
      active: item.version === envelope.active_version,
    }));
  }

  verifyHmacPseudonym(fieldCode: string, value: string, pseudonym: string): { valid: boolean; version: number | null } {
    for (const item of this.getHmacKeyring()) {
      const candidate = 'P_' + crypto.createHmac('sha256', item.key).update(`${fieldCode}:${value}`).digest().subarray(0, 6).toString('hex').toUpperCase();
      if (candidate.length === pseudonym.length && crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(pseudonym))) {
        return { valid: true, version: item.version };
      }
    }
    return { valid: false, version: null };
  }
}

export const protectedSettingsSecretService = new ProtectedSettingsSecretService();
