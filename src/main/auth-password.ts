import crypto from 'crypto';
import { argon2id } from 'hash-wasm';

/**
 * 应用登录与交付演示账号共用的 Argon2id 参数。
 *
 * 该常量是密码哈希的唯一参数来源；交付种子只能调用下面的封装，不能
 * 另行写入占位串或使用一套不兼容的参数，避免“库里有用户但登录必败”。
 */
export const ARGON2_PARAMS = {
  parallelism: 1,
  iterations: 3,
  memorySize: 65536,
  hashLength: 32,
} as const;

export function hashArgon2idPassword(password: string): Promise<string> {
  return argon2id({
    password,
    salt: crypto.randomBytes(16),
    ...ARGON2_PARAMS,
    outputType: 'encoded',
  });
}
