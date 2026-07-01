/**
 * DR-4: IPC 令牌桶限流器（Token Bucket Rate Limiter）
 * 规范来源：工智策 V2.0 落地规划与系统优化规范书（深度执行版）§一.1.B "主进程安全网关拦截器"
 *
 * 设计参数：每分钟最多 30 次敏感接口调用（单窗口维度）。
 * 令牌桶算法：
 *   - 桶容量 = maxTokens（即 tokensPerInterval）
 *   - 每经过 intervalMs 毫秒，桶令牌数重置为 maxTokens（整批重填，非逐 token 漏桶）
 *   - 调用 tryRemoveTokens(1) 消耗 1 个令牌；令牌不足时返回 false（限流触发）
 *
 * 用法：
 *   const limiter = new RateLimiter({ tokensPerInterval: 30 });
 *   if (!limiter.tryRemoveTokens()) {
 *     return ipcErr('IPC_RATE_LIMIT_EXCEEDED', '...');
 *   }
 */
export class RateLimiter {
  private tokens: number;
  private readonly maxTokens: number;
  private lastRefill: number;
  private readonly intervalMs: number;

  constructor(opts: { tokensPerInterval: number; intervalMs?: number }) {
    this.maxTokens = opts.tokensPerInterval;
    this.tokens = this.maxTokens;
    this.intervalMs = opts.intervalMs ?? 60_000; // 默认 1 分钟
    this.lastRefill = Date.now();
  }

  /**
   * 尝试消耗 count 个令牌。
   * @returns true — 令牌充足，调用被允许；false — 令牌耗尽，调用被限流
   */
  tryRemoveTokens(count = 1): boolean {
    this._refill();
    if (this.tokens < count) return false;
    this.tokens -= count;
    return true;
  }

  /** 查询当前剩余令牌数（用于调试/监控） */
  getRemainingTokens(): number {
    this._refill();
    return this.tokens;
  }

  /** 批量重填：当距上次重填已超过 intervalMs 时，重置令牌数为 maxTokens */
  private _refill(): void {
    const now = Date.now();
    const elapsed = now - this.lastRefill;
    if (elapsed >= this.intervalMs) {
      this.tokens = this.maxTokens;
      this.lastRefill = now;
    }
  }
}
