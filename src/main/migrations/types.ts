/**
 * V6.3 O-7 后续：迁移登记表按版本拆模块后的共享类型与错误。
 *
 * 这里只放**所有版本都要用**的东西。任何只服务单一版本的常量、校验器或 SQL 都必须待在
 * 该版本自己的 `vNNN.ts` 里——否则拆分只是把一个大文件换成一个大文件加一堆小文件。
 */
import Database from 'better-sqlite3';

// ── W1-1 迁移机制（2026-07-02 重构）──────────────────────────────────────────
// PRAGMA user_version 单调版本化：
//   v0 → v1：legacy 基线（runLegacyBaseline 内的 migrations 数组，幂等，整包一个事务，
//            每库只跑一次，不再每次启动重复执行+吞错）
//   v1 → vN：VERSIONED_MIGRATIONS 注册表，每包独立事务，错误不吞、失败回滚并抛出
// ⚠ 追加新迁移的唯一入口 = VERSIONED_MIGRATIONS（legacy 数组已冻结，勿再追加——
//   已 stamp 到 v1 的库不会重跑该数组，追加进去的语句在升级库上会被静默跳过）。
export const LEGACY_BASELINE_VERSION = 1;

export interface VersionedMigration {
  version: number;   // 必须从 LEGACY_BASELINE_VERSION+1 起连续递增
  label: string;     // 一句话描述，进启动日志
  statements: string[];
  // 可选：需条件逻辑的迁移（如加唯一约束前先探测/去重、按存量数据分支），在同一事务内、
  // statements 之后执行；抛错则整包回滚。纯 DDL 迁移不用填。
  run?: (db: Database.Database) => void;
}

/**
 * 迁移专属错误（V5.2 M2 / 审计 R-1）：标记「版本化迁移执行失败」，供 `initDatabase` 区分——
 * 迁移失败必须**硬停并保留原库**，绝不可掉进 fallback 空库路径（会孤儿化真实数据）。
 */
export class MigrationError extends Error {
  constructor(message: string, public readonly cause?: unknown) {
    super(message);
    this.name = 'MigrationError';
  }
}
