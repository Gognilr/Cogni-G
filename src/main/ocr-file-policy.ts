import path from 'path';

const APPROVAL_TTL_MS = 5 * 60_000;

export class OcrFileApprovalRegistry {
  private readonly approvals = new Map<string, number>();

  approve(webContentsId: number, filePath: string, now = Date.now()): void {
    this.prune(now);
    this.approvals.set(this.key(webContentsId, filePath), now + APPROVAL_TTL_MS);
  }

  consume(webContentsId: number, filePath: string, now = Date.now()): boolean {
    this.prune(now);
    const key = this.key(webContentsId, filePath);
    const expiresAt = this.approvals.get(key);
    if (expiresAt == null || expiresAt < now) return false;
    this.approvals.delete(key);
    return true;
  }

  private prune(now: number): void {
    for (const [key, expiresAt] of this.approvals) {
      if (expiresAt < now) this.approvals.delete(key);
    }
  }

  private key(webContentsId: number, filePath: string): string {
    return `${webContentsId}:${path.resolve(filePath).toLowerCase()}`;
  }
}

export function isSupportedImageSignature(buffer: Buffer, extension: string): boolean {
  const ext = extension.toLowerCase();
  if (ext === '.png') return buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (ext === '.jpg' || ext === '.jpeg') return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (ext === '.bmp') return buffer.length >= 2 && buffer[0] === 0x42 && buffer[1] === 0x4d;
  if (ext === '.webp') return buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP';
  if (ext === '.tif' || ext === '.tiff') {
    return buffer.length >= 4 && ((buffer[0] === 0x49 && buffer[1] === 0x49 && buffer[2] === 0x2a && buffer[3] === 0x00)
      || (buffer[0] === 0x4d && buffer[1] === 0x4d && buffer[2] === 0x00 && buffer[3] === 0x2a));
  }
  return false;
}
