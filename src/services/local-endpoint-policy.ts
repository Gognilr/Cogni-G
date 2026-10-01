/**
 * V6.8 第三轮复核 RV-1（负责人 2026-09-30 裁定「按建议改，端点限回环和内网」）：
 * 「本地」provider 的端点必须真的在本机或内网。
 *
 * 为什么必须：`provider_type='local'` 是使用者在模型配置里自报的类型。主分析链对本地 provider
 * 走**明文、不脱敏、不经 C2 外发预览**的路径（`external-model-call-service` 的 isLocalProvider 分支），
 * DPO 评判与日志抽取也只认本地模型——只要把云端地址登记成「本地」，这些原始数据就直接出境。
 *
 * 判据（只认 IP 字面量与 localhost，不做 DNS 解析）：
 *   · 回环：`localhost`、127.0.0.0/8、::1；
 *   · 私网：10.0.0.0/8、172.16.0.0/12、192.168.0.0/16；IPv6 唯一本地地址 fc00::/7；
 *   · IPv4 映射的 IPv6（::ffff:a.b.c.d）按其 IPv4 判定；
 *   · 其它主机名一律拒绝——名字解析到哪里由 DNS 决定，本地判定无法证明它在内网（也防 DNS 重绑定）。
 *     内网服务器请直接填 IP 地址。
 * 协议只允许 http / https；0.0.0.0、链路本地、组播等都不算。
 */
import net from 'net';

export type LocalEndpointVerdict =
  | { ok: true; host: string; kind: 'loopback' | 'private' }
  | { ok: false; host: string; reason: string };

export const LOCAL_ENDPOINT_REJECTED_CODE = 'LOCAL_ENDPOINT_NOT_PRIVATE';

function ipv4Kind(ip: string): 'loopback' | 'private' | null {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  const [a, b] = parts;
  if (a === 127) return 'loopback';
  if (a === 10) return 'private';
  if (a === 172 && b >= 16 && b <= 31) return 'private';
  if (a === 192 && b === 168) return 'private';
  return null;
}

function ipv6Kind(ip: string): 'loopback' | 'private' | null {
  const lower = ip.toLowerCase();
  // IPv4 映射：点分形式（::ffff:10.0.0.1）或 URL 规整后的十六进制形式（::ffff:a00:1）
  const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(lower);
  if (dotted) return ipv4Kind(dotted[1]);
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (hex) {
    const hi = parseInt(hex[1], 16); const lo = parseInt(hex[2], 16);
    return ipv4Kind([hi >> 8, hi & 0xff, lo >> 8, lo & 0xff].join('.'));
  }
  if (lower === '::1') return 'loopback';
  const first = lower.split(':')[0];
  if (first.length > 0) {
    const value = parseInt(first, 16);
    if (Number.isFinite(value) && (value & 0xfe00) === 0xfc00) return 'private'; // fc00::/7
  }
  return null;
}

/** 判定一个端点地址是否在本机或内网。空地址、无法解析、非 http(s) 一律不通过。 */
export function checkLocalEndpoint(rawUrl: unknown): LocalEndpointVerdict {
  const text = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!text) return { ok: false, host: '', reason: '端点地址为空' };
  let url: URL;
  try { url = new URL(text); } catch { return { ok: false, host: '', reason: '端点地址格式无效' }; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, host: url.hostname, reason: '只支持 http / https 地址' };
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (host === 'localhost') return { ok: true, host, kind: 'loopback' };
  const family = net.isIP(host);
  const kind = family === 4 ? ipv4Kind(host) : family === 6 ? ipv6Kind(host) : null;
  if (kind) return { ok: true, host, kind };
  return {
    ok: false, host,
    reason: family === 0
      ? `「${host}」不是本机或内网 IP 地址（本地模型请填 localhost、127.0.0.1 或 10.x / 172.16–31.x / 192.168.x 内网 IP）`
      : `「${host}」不是本机或内网地址`,
  };
}

/** 人话提示：本地模型端点不在本机或内网时的统一说法。 */
export function localEndpointRejectedMessage(verdict: LocalEndpointVerdict): string {
  const reason = verdict.ok ? '' : verdict.reason;
  return `本地模型的服务地址必须在本机或内网：${reason}。数据会以明文交给本地模型，因此不接受外网地址；外网模型请按「云端」类型登记，走脱敏与外发确认。`;
}

/** 不通过即抛错（带 code），供保存配置与各调用点在发请求前使用。 */
export function assertLocalEndpoint(rawUrl: unknown): void {
  const verdict = checkLocalEndpoint(rawUrl);
  if (!verdict.ok) {
    throw Object.assign(new Error(localEndpointRejectedMessage(verdict)), { code: LOCAL_ENDPOINT_REJECTED_CODE });
  }
}
