/**
 * 本机临时核对的独立发布契约。由正式发布审核钉住专用 Ed25519 公钥和签名清单摘要。
 * 无审批即不打包、不运行；没有用户设置、环境变量、开发档或命令行方式可放宽。
 * 许可/具名授权另由 WorkbookReviewAccess 逐次检查，发布审批不等于用户授权。
 */
import * as fs from 'fs';
import * as path from 'path';
import { createHash, createPublicKey, verify } from 'crypto';
import { z } from 'zod';

export interface ApprovalPin { readonly spkiBase64: string; readonly envelopeSha256: string }
export const WORKBOOK_RELEASE_PIN: ApprovalPin | null = null;
export const WORKBOOK_RUNTIME_DIR = 'workbook-review';
export const RUNTIME_FILES = ['review-job.exe', 'node.exe', 'review-parser.cjs', 'NODE-LICENSE.txt', 'THIRD-PARTY-NOTICES.txt'] as const;
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const integer = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const schema = z.object({
  protocol: z.literal('cogni-review.v1'), platform: z.literal('win32-x64'),
  appVersion: z.string().min(1).max(80), nodeVersion: z.literal('24.14.1'),
  approvalId: z.string().trim().min(1).max(120), platformEvidenceSha256: hash,
  minWindowsBuild: integer, minPhysicalBytes: integer, jobCommitBytes: integer,
  expiresAt: z.string().datetime(),
  files: z.object({ 'review-job.exe': hash, 'node.exe': hash, 'review-parser.cjs': hash,
    'NODE-LICENSE.txt': hash, 'THIRD-PARTY-NOTICES.txt': hash }).strict(),
}).strict();
export type ReviewPolicy = z.infer<typeof schema>;
export const unavailable = (): Error => Object.assign(new Error('当前未具备受限工作簿核对条件'), {
  errorCode: 'REVIEW_HOST_UNAVAILABLE',
});

function regular(file: string, maxBytes = Number.MAX_SAFE_INTEGER): void {
  const info = fs.lstatSync(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size < 1 || info.size > maxBytes) throw unavailable();
}

/** Build and installed app share the same strict, small, source-pinned manifest. */
export function readReviewPolicy(dir: string, version: string, pin: ApprovalPin | null): ReviewPolicy {
  if (!pin || !path.isAbsolute(dir) || !fs.lstatSync(dir).isDirectory()) throw unavailable();
  const file = path.join(dir, 'approval.json');
  regular(file, 16 * 1024);
  const bytes = fs.readFileSync(file);
  if (createHash('sha256').update(bytes).digest('hex') !== pin.envelopeSha256) throw unavailable();
  const envelope = z.object({ payload: z.string(), signature: z.string() }).strict().parse(JSON.parse(bytes.toString('utf8')));
  const body = Buffer.from(envelope.payload, 'base64');
  const signature = Buffer.from(envelope.signature, 'base64');
  const key = createPublicKey({ key: Buffer.from(pin.spkiBase64, 'base64'), format: 'der', type: 'spki' });
  if (key.asymmetricKeyType !== 'ed25519' || signature.length !== 64 ||
      !verify(null, body, key, signature)) throw unavailable();
  const policy = schema.parse(JSON.parse(body.toString('utf8')));
  if (policy.appVersion !== version || !(Date.parse(policy.expiresAt) > Date.now()) ||
      policy.jobCommitBytes % 4096 !== 0 || policy.jobCommitBytes >= policy.minPhysicalBytes) throw unavailable();
  for (const name of RUNTIME_FILES) regular(path.join(dir, name));
  return policy;
}

export async function verifyReviewFiles(dir: string, policy: ReviewPolicy, signal?: AbortSignal): Promise<void> {
  for (const name of RUNTIME_FILES) {
    const file = path.join(dir, name);
    regular(file);
    const digest = createHash('sha256');
    const stream = fs.createReadStream(file, { signal });
    for await (const bytes of stream) digest.update(bytes);
    if (digest.digest('hex') !== policy.files[name]) throw unavailable();
  }
}
