import { createHash, randomUUID } from 'crypto';

export interface GatewayRequestPreview { label: string; target: string; model: string; body: string; bodySha256: string }
interface Pending { sender: number; fingerprint: string; requests: GatewayRequestPreview[]; expires: number }
export const bodySha256 = (body: string): string => createHash('sha256').update(body, 'utf8').digest('hex');

/** 主进程持有一次性精确内容确认，不以渲染层传来的 confirmed=true 作为授权。 */
export class GatewayOutboundConfirmations {
  private readonly pending = new Map<string, Pending>();
  constructor(private readonly now: () => number = Date.now) {}
  prepare(sender: number, input: unknown, requests: GatewayRequestPreview[]): { token: string; expiresAt: string; requests: GatewayRequestPreview[] } {
    for (const [token, entry] of this.pending) if (entry.expires <= this.now()) this.pending.delete(token);
    if (this.pending.size >= 100) throw new Error('待确认请求过多，请稍后重试');
    if (!requests.length) throw new Error('请至少选择一个模型');
    const token = randomUUID(), expires = this.now() + 600_000;
    this.pending.set(token, {sender, fingerprint:bodySha256(JSON.stringify(input)), requests:structuredClone(requests), expires});
    return {token, expiresAt:new Date(expires).toISOString(), requests:structuredClone(requests)};
  }
  consume(sender: number, token: unknown, input: unknown, hashes: unknown): { requests: GatewayRequestPreview[]; confirmedAt: string } {
    const entry = typeof token === 'string' ? this.pending.get(token) : undefined;
    if (!entry || entry.sender !== sender) throw new Error('尚未确认完整出境内容，未发送请求');
    this.pending.delete(String(token));
    if (entry.expires <= this.now()) throw new Error('出境内容确认已过期，请重新预览');
    if (entry.fingerprint !== bodySha256(JSON.stringify(input)) || !Array.isArray(hashes) ||
      hashes.length !== entry.requests.length || entry.requests.some((request, i) => request.bodySha256 !== hashes[i]))
      throw new Error('出境内容与确认预览不一致，已拒绝发送');
    return {requests:entry.requests, confirmedAt:new Date(this.now()).toISOString()};
  }
}

/** 最后一刻对实际序列化的字节复验；本地 HTTP 专项与正式 HTTPS 使用同一个门。 */
export async function sendConfirmedBody<T>(body: string, expected: string, send: (body: string) => Promise<T>): Promise<T> {
  if (!expected || bodySha256(body) !== expected) throw new Error('实际请求体与确认哈希不一致，已拒绝发送');
  return send(body);
}
