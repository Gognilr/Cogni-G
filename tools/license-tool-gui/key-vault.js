'use strict';

/**
 * 签发私钥口令加密模块（scrypt + AES-256-GCM）。
 * 仅用于个人自用便携版签发工具：内置的永远是密文包，运行时仅在主进程内存中解密解锁。
 */
const crypto = require('crypto');

const VAULT_SCHEMA = 'cogni-g-encrypted-key-v1';
const KDF_PARAMS = { N: 32768, r: 8, p: 1, keyLen: 32 };
const MAX_SCRYPT_MEM = 64 * 1024 * 1024;
const MIN_PASSPHRASE_LENGTH = 16;

// Count Unicode code points, not UTF-16 units. Never trim or normalize a secret.
function assertVaultPassphrase(passphrase) {
  if (typeof passphrase !== 'string' || Array.from(passphrase).length < MIN_PASSPHRASE_LENGTH) {
    throw new Error(`解锁口令长度不得少于 ${MIN_PASSPHRASE_LENGTH} 位`);
  }
}

function buildAad(expectedPublicKey) {
  return Buffer.from(`${VAULT_SCHEMA}:${expectedPublicKey}`, 'utf8');
}

function assertPrivateKeyMatches(privatePem, expectedPublicKey) {
  const key = crypto.createPrivateKey(privatePem);
  const actual = crypto.createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64');
  if (actual !== expectedPublicKey) {
    throw new Error('私钥与当前客户端生产公钥不匹配，已拒绝封装/解锁');
  }
  return actual;
}

function encryptPrivateKey(privatePem, passphrase, expectedPublicKey) {
  if (typeof privatePem !== 'string' || !privatePem.includes('PRIVATE KEY')) {
    throw new Error('待加密的私钥 PEM 内容无效');
  }
  assertVaultPassphrase(passphrase);
  assertPrivateKeyMatches(privatePem, expectedPublicKey);

  const salt = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const derived = crypto.scryptSync(Buffer.from(passphrase, 'utf8'), salt, KDF_PARAMS.keyLen, {
    N: KDF_PARAMS.N,
    r: KDF_PARAMS.r,
    p: KDF_PARAMS.p,
    maxmem: MAX_SCRYPT_MEM,
  });
  const plainBuf = Buffer.from(privatePem, 'utf8');
  try {
    const cipher = crypto.createCipheriv('aes-256-gcm', derived, iv);
    cipher.setAAD(buildAad(expectedPublicKey));
    const ciphertext = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      schema: VAULT_SCHEMA,
      kdf: 'scrypt',
      kdf_params: { ...KDF_PARAMS },
      cipher: 'aes-256-gcm',
      salt: salt.toString('base64'),
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      ciphertext: ciphertext.toString('base64'),
      public_key_b64: expectedPublicKey,
    };
  } finally {
    derived.fill(0);
    plainBuf.fill(0);
  }
}

function decryptPrivateKey(envelope, passphrase, expectedPublicKey) {
  if (!envelope || typeof envelope !== 'object' || envelope.schema !== VAULT_SCHEMA) {
    throw new Error('内置加密密钥格式无效');
  }
  if (envelope.kdf !== 'scrypt' || envelope.cipher !== 'aes-256-gcm') {
    throw new Error('内置加密密钥算法不受支持');
  }
  if (envelope.public_key_b64 !== expectedPublicKey) {
    throw new Error('内置加密密钥对应的公钥与当前客户端不匹配');
  }
  assertVaultPassphrase(passphrase);
  const p = envelope.kdf_params || {};
  const N = Number(p.N);
  const r = Number(p.r);
  const pr = Number(p.p);
  const keyLen = Number(p.keyLen);
  if (!Number.isSafeInteger(N) || !Number.isSafeInteger(r) || !Number.isSafeInteger(pr) || keyLen !== 32) {
    throw new Error('内置加密密钥参数无效');
  }

  const salt = Buffer.from(String(envelope.salt || ''), 'base64');
  const iv = Buffer.from(String(envelope.iv || ''), 'base64');
  const tag = Buffer.from(String(envelope.tag || ''), 'base64');
  const ciphertext = Buffer.from(String(envelope.ciphertext || ''), 'base64');
  if (salt.length < 16 || iv.length !== 12 || tag.length !== 16 || !ciphertext.length) {
    throw new Error('内置加密密钥数据已损坏');
  }

  const derived = crypto.scryptSync(Buffer.from(passphrase, 'utf8'), salt, keyLen, {
    N,
    r,
    p: pr,
    maxmem: MAX_SCRYPT_MEM,
  });
  let plainBuf = null;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', derived, iv);
    decipher.setAAD(buildAad(expectedPublicKey));
    decipher.setAuthTag(tag);
    plainBuf = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    const pem = plainBuf.toString('utf8');
    assertPrivateKeyMatches(pem, expectedPublicKey);
    return pem;
  } catch (e) {
    if (e && e.message && e.message.includes('不匹配')) throw e;
    throw new Error('口令错误或内置密钥数据已损坏，无法解锁');
  } finally {
    derived.fill(0);
    if (plainBuf) plainBuf.fill(0);
  }
}

module.exports = {
  VAULT_SCHEMA,
  MIN_PASSPHRASE_LENGTH,
  encryptPrivateKey,
  decryptPrivateKey,
  assertPrivateKeyMatches,
};
