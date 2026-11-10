import type Database from 'better-sqlite3';
import { performance } from 'perf_hooks';

/** Cooperative reads must never assemble training evidence across a concurrent write. */
export class PairingReadBudget {
  private readonly changes: number;
  private readonly version: number;
  private lastYield = performance.now();
  constructor(private readonly db: Database.Database) {
    this.changes = this.readChanges();
    this.version = Number(db.pragma('data_version', { simple: true }));
  }
  private readChanges(): number {
    return (this.db.prepare('SELECT total_changes() AS n').get() as {n:number}).n;
  }
  assertCurrent(): void {
    if (this.readChanges() !== this.changes || Number(this.db.pragma('data_version', {simple:true})) !== this.version) {
      throw Object.assign(new Error('配对期间数据已更新，本轮未提交配对；请重试。'), {errorCode:'PAIRING_SOURCE_CHANGED_RETRY'});
    }
  }
  async checkpoint(): Promise<void> {
    if (performance.now() - this.lastYield < 16) return;
    if (this.db.inTransaction) throw new Error('PAIRING_YIELD_INSIDE_TRANSACTION');
    await new Promise<void>(resolve => setImmediate(resolve));
    this.assertCurrent();
    this.lastYield = performance.now();
  }
}
