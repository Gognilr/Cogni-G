import crypto from 'crypto';
import dns from 'dns';
import fs from 'fs';
import path from 'path';

export const MAX_CDP_FILE_BYTES = 50 * 1024 * 1024;
const FILE_TOKEN_TTL_MS = 60_000;
const MAX_PENDING_FILE_TOKENS = 2;
const MAX_PENDING_SNAPSHOT_BYTES = 100 * 1024 * 1024;

export type CdpFileSnapshot = Readonly<{
  content: Buffer;
  fileName: string;
  byteLength: number;
}>;

type FileToken = CdpFileSnapshot & { expiresAt: number };

/** A short-lived, single-use capability for a file chosen by the native dialog. */
export class CdpFileTokenStore {
  private readonly tokens = new Map<string, FileToken>();

  private pruneExpired(now = Date.now()): void {
    for (const [token, entry] of this.tokens) {
      if (entry.expiresAt < now) this.tokens.delete(token);
    }
  }

  private pendingSnapshotBytes(): number {
    let total = 0;
    for (const entry of this.tokens.values()) total += entry.byteLength;
    return total;
  }

  issue(filePath: string): string {
    // Native dialog 返回后立即固定内容。token 消费只交付该快照，解析阶段不再
    // 按路径重新打开可能已被替换的文件。
    this.pruneExpired();
    if (this.tokens.size >= MAX_PENDING_FILE_TOKENS) {
      throw new Error(`待消费文件过多，最多保留 ${MAX_PENDING_FILE_TOKENS} 个选择结果`);
    }
    const snapshot = readCdpFileSnapshot(filePath);
    if (this.pendingSnapshotBytes() + snapshot.byteLength > MAX_PENDING_SNAPSHOT_BYTES) {
      throw new Error('待消费文件快照总量超过 100 MiB 限制');
    }
    const token = crypto.randomBytes(32).toString('base64url');
    this.tokens.set(token, { ...snapshot, expiresAt: Date.now() + FILE_TOKEN_TTL_MS });
    return token;
  }

  consume(token: unknown): CdpFileSnapshot {
    if (typeof token !== 'string' || !token) throw new Error('文件选择凭证无效');
    const entry = this.tokens.get(token);
    this.tokens.delete(token);
    if (!entry || entry.expiresAt < Date.now()) throw new Error('文件选择凭证已过期或已使用');
    return { content: entry.content, fileName: entry.fileName, byteLength: entry.byteLength };
  }
}

export function validateCdpFile(filePath: string): void {
  if (path.extname(filePath).toLowerCase() !== '.cdp') throw new Error('仅支持 .cdp 文件');
  const stat = fs.lstatSync(filePath);
  if (stat.isSymbolicLink()) throw new Error('不允许选择符号链接文件');
  if (!stat.isFile()) throw new Error('仅允许选择普通文件');
  if (stat.size > MAX_CDP_FILE_BYTES) throw new Error(`文件超过 ${MAX_CDP_FILE_BYTES / 1024 / 1024} MiB 限制`);
}

function sameFileIdentity(left: fs.Stats, right: fs.Stats): boolean {
  // NTFS 提供 dev/ino；少数没有稳定 inode 的文件系统退回到元数据比较。读取始终
  // 通过同一个 FD 完成，因此路径被替换也无法改变正在读取的对象。
  const inodeComparable = Number(left.dev) !== 0 || Number(left.ino) !== 0 || Number(right.dev) !== 0 || Number(right.ino) !== 0;
  return left.isFile() && right.isFile() && left.size === right.size &&
    (!inodeComparable || (left.dev === right.dev && left.ino === right.ino)) &&
    left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs;
}

/** 通过单个 FD 读取受限且稳定的快照，避免路径型 TOCTOU。 */
export function readCdpFileSnapshot(filePath: string): CdpFileSnapshot {
  validateCdpFile(filePath);
  const initial = fs.lstatSync(filePath);
  const fd = fs.openSync(filePath, 'r');
  try {
    const opened = fs.fstatSync(fd);
    if (!sameFileIdentity(initial, opened) || opened.size > MAX_CDP_FILE_BYTES) {
      throw new Error('文件在选择确认期间发生变化，已拒绝读取');
    }
    const content = Buffer.allocUnsafe(opened.size);
    let offset = 0;
    while (offset < content.length) {
      const read = fs.readSync(fd, content, offset, content.length - offset, offset);
      if (read <= 0) throw new Error('文件在读取期间被截断');
      offset += read;
    }
    const final = fs.fstatSync(fd);
    if (!sameFileIdentity(opened, final) || final.size !== content.length) {
      throw new Error('文件在读取期间发生变化，已拒绝使用');
    }
    return Object.freeze({ content, fileName: path.basename(filePath), byteLength: content.length });
  } finally {
    fs.closeSync(fd);
  }
}

function isBlockedIp(address: string): boolean {
  const normalized = address.toLowerCase();
  if (normalized.startsWith('::ffff:')) {
    const mapped = normalized.slice('::ffff:'.length);
    if (mapped.includes('.')) return isBlockedIp(mapped);
    // IPv4-mapped IPv6 also permits hexadecimal form, e.g. ::ffff:7f00:1.
    // Convert its two 16-bit groups before applying the exact IPv4 policy.
    const groups = mapped.split(':');
    if (groups.length === 2 && groups.every(group => /^[0-9a-f]{1,4}$/i.test(group))) {
      const high = Number.parseInt(groups[0], 16);
      const low = Number.parseInt(groups[1], 16);
      return isBlockedIp(`${(high >>> 8) & 255}.${high & 255}.${(low >>> 8) & 255}.${low & 255}`);
    }
    // A malformed mapped representation is never a public destination.
    return true;
  }
  if (normalized === '::1' || normalized === '::' || normalized.startsWith('fe80:') || normalized.startsWith('fc') || normalized.startsWith('fd') || normalized.startsWith('ff')) return true;
  const parts = normalized.split('.').map(Number);
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b] = parts;
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19));
}

async function publicAddresses(hostname: string): Promise<{ address: string; family: number }[]> {
  const records = await dns.promises.lookup(hostname, { all: true, verbatim: true });
  if (!records.length || records.some(record => isBlockedIp(record.address))) throw new Error('目的地址解析到受限网络，已阻断外发');
  return records;
}

/** Validates both the URL syntax and the DNS destination before every outbound call. */
export async function assertPublicHttpsDestination(rawUrl: string): Promise<URL> {
  const url = new URL(rawUrl);
  if (url.protocol !== 'https:') throw new Error('仅允许 HTTPS 模型服务地址');
  if (!url.hostname || url.username || url.password) throw new Error('模型服务地址无效');
  await publicAddresses(url.hostname);
  return url;
}

/**
 * Re-resolves at connect time so DNS changes cannot bypass the preflight check.
 *
 * ⚠ 必须按 `options.all` 返回对应形态。Node 20 起 `autoSelectFamily`（Happy Eyeballs）
 * 默认开启，net 层是用 `{ all: true }` 调自定义 lookup 并等待**数组**的；早先这里无视
 * options 恒回单值 `(address, family)`，Node 拿到 undefined 的 address 后抛
 * `Invalid IP address: undefined` ⇒ **网关的每一次外发都失败，与目的地无关**。
 * 安全性不受影响：两条形态都先过 `publicAddresses()`，任一记录落在私网即整体拒绝。
 */
export function publicOnlyLookup(
  hostname: string,
  options: unknown,
  callback: (error: Error | null, address: string | { address: string; family: number }[], family?: number) => void
): void {
  const wantsAll = !!(options && typeof options === 'object' && (options as { all?: unknown }).all);
  publicAddresses(hostname).then(
    records => {
      if (wantsAll) callback(null, records.map(record => ({ address: record.address, family: record.family })));
      else callback(null, records[0].address, records[0].family);
    },
    error => callback(error instanceof Error ? error : new Error(String(error)), '', 0)
  );
}
