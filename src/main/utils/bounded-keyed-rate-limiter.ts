import { RateLimiter } from './rate-limiter';

interface Entry { limiter: RateLimiter; lastSeen: number }

export class BoundedKeyedRateLimiter {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly maxKeys: number,
    private readonly ttlMs: number,
    private readonly tokensPerInterval: number,
    private readonly intervalMs: number,
  ) {}

  tryRemoveToken(rawKey: string, now = Date.now()): boolean {
    const key = rawKey.trim().toLowerCase().slice(0, 128);
    this.prune(now);
    let entry = this.entries.get(key);
    if (!entry) {
      if (this.entries.size >= this.maxKeys) this.evictOldest();
      entry = { limiter: new RateLimiter({ tokensPerInterval: this.tokensPerInterval, intervalMs: this.intervalMs }), lastSeen: now };
      this.entries.set(key, entry);
    }
    entry.lastSeen = now;
    return entry.limiter.tryRemoveTokens();
  }

  size(): number { return this.entries.size; }

  private prune(now: number): void {
    for (const [key, entry] of this.entries) {
      if (now - entry.lastSeen >= this.ttlMs) this.entries.delete(key);
    }
  }

  private evictOldest(): void {
    let oldestKey: string | null = null;
    let oldest = Number.POSITIVE_INFINITY;
    for (const [key, entry] of this.entries) {
      if (entry.lastSeen < oldest) { oldest = entry.lastSeen; oldestKey = key; }
    }
    if (oldestKey != null) this.entries.delete(oldestKey);
  }
}
