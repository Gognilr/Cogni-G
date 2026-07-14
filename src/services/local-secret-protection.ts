import crypto from 'crypto';
import os from 'os';
import { safeStorage } from 'electron';

/**
 * 本机秘密值的统一退化边界：优先 OS keystore；不可用时使用带用途隔离的
 * AES-256-GCM 信封。这里的回退仅用于本机静态数据防护，不能替代 OS 帐户、
 * 全盘加密或企业级密钥管理。
 */
function fallbackKey(purpose: string): Buffer {
  return crypto.createHash('sha256')
    .update(`gongzhice-local-secret-v1|${purpose}|${os.hostname()}|${os.userInfo().username || ''}`)
    .digest();
}

function aad(purpose: string): Buffer {
  return Buffer.from(`gongzhice-local-secret-aad-v1|${purpose}`, 'utf8');
}

export type LocalSecretStorageMode = 'safeStorage' | 'aes-gcm';

export function encryptLocalSecret(value: string, purpose: string): { value: string; mode: LocalSecretStorageMode } {
  if (!value) throw new Error('不能加密空秘密值');
  try {
    if (safeStorage && safeStorage.isEncryptionAvailable && safeStorage.isEncryptionAvailable()) {
      return { value: `enc:${safeStorage.encryptString(value).toString('base64')}`, mode: 'safeStorage' };
    }
  } catch {
    // 继续使用认证加密回退；绝不可退化为 plain/Base64。
  }

  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', fallbackKey(purpose), iv);
  cipher.setAAD(aad(purpose));
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return { value: `aes:v1:${Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64')}`, mode: 'aes-gcm' };
}

export function decryptLocalSecret(stored: string, purpose: string): string {
  if (stored.startsWith('enc:')) {
    if (!safeStorage || !safeStorage.isEncryptionAvailable || !safeStorage.isEncryptionAvailable()) {
      throw new Error('OS 安全存储不可用，无法解密已有秘密值');
    }
    return safeStorage.decryptString(Buffer.from(stored.slice(4), 'base64'));
  }
  if (!stored.startsWith('aes:v1:')) throw new Error('未知的秘密值加密格式');
  const payload = Buffer.from(stored.slice('aes:v1:'.length), 'base64');
  if (payload.length <= 28) throw new Error('AES-GCM 密文格式无效');
  const decipher = crypto.createDecipheriv('aes-256-gcm', fallbackKey(purpose), payload.subarray(0, 12));
  decipher.setAAD(aad(purpose));
  decipher.setAuthTag(payload.subarray(12, 28));
  return Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString('utf8');
}
