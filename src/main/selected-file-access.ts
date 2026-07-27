import fs from 'fs';
import path from 'path';
import { assertSafeFilePath } from './ipc-context';

interface FileGrant {
  realPath: string;
  expiresAt: number;
}

const grants = new Map<number, Map<string, FileGrant>>();
const GRANT_TTL_MS = 10 * 60 * 1000;

function canonical(filePath: string): string {
  return process.platform === 'win32' ? filePath.toLowerCase() : filePath;
}

function inspectRegularFile(filePath: string, extensions: ReadonlySet<string>, maxBytes: number): string {
  assertSafeFilePath(filePath);
  if (process.platform === 'win32' && /^\\\\[.?]\\/.test(filePath)) {
    throw new Error('不允许访问设备路径');
  }
  const linkStat = fs.lstatSync(filePath);
  if (linkStat.isSymbolicLink()) throw new Error('不允许通过符号链接读取文件');
  const realPath = fs.realpathSync.native(filePath);
  const stat = fs.statSync(realPath);
  if (!stat.isFile()) throw new Error('所选路径不是普通文件');
  if (stat.size > maxBytes) throw new Error(`文件不得超过 ${maxBytes} 字节`);
  const ext = path.extname(realPath).toLowerCase();
  if (!extensions.has(ext)) throw new Error(`不支持的文件扩展名：${ext || '<none>'}`);
  return realPath;
}

/** 仅由主进程文件选择器调用，把真实路径绑定到发起选择的 renderer。 */
export function grantSelectedFile(senderId: number, filePath: string): void {
  assertSafeFilePath(filePath);
  const realPath = fs.realpathSync.native(filePath);
  const now = Date.now();
  let senderGrants = grants.get(senderId);
  if (!senderGrants) {
    senderGrants = new Map();
    grants.set(senderId, senderGrants);
  }
  for (const [key, grant] of senderGrants) {
    if (grant.expiresAt <= now) senderGrants.delete(key);
  }
  senderGrants.set(canonical(realPath), { realPath, expiresAt: now + GRANT_TTL_MS });
}

/** 校验路径确由同一 renderer 的主进程选择器授权，并同时收紧类型、链接与大小。 */
export function assertSelectedFileAccess(
  senderId: number,
  filePath: string,
  extensions: readonly string[],
  maxBytes: number,
): string {
  const allowed = new Set(extensions.map(ext => ext.startsWith('.') ? ext.toLowerCase() : `.${ext.toLowerCase()}`));
  const realPath = inspectRegularFile(filePath, allowed, maxBytes);
  const grant = grants.get(senderId)?.get(canonical(realPath));
  if (!grant || grant.expiresAt <= Date.now()) {
    if (grant) grants.get(senderId)?.delete(canonical(realPath));
    throw new Error('文件未由当前窗口选择或授权已过期，请重新选择');
  }
  return realPath;
}
