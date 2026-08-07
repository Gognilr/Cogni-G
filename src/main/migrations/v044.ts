/**
 * 迁移 v44：V6.0 A1 运行模式：system_runtime_profiles（唯一 active 部分索引）
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration, MigrationError } from './types';
import { makeLogger } from '../logger';

const log = makeLogger('Migration');

export const migration: VersionedMigration = {
  // V6.0 A1（Wave 0）：运行模式档案表（DEMO / DEVELOPMENT / PRODUCTION）。
  // 规格源 = DB 改造清单 §3.1（其 "v43 production_runtime_mode" 编号已作废，本战线迁移阶梯为 v44）。
  // 纯建表 + 唯一 active 部分索引；**不塞数据**——默认 active 档案由
  // runtime-mode-service.ensureRuntimeProfile 在启动时幂等补种（新库/升级库同一条路径）。
  version: 44,
  label: 'V6.0 A1 运行模式：system_runtime_profiles（唯一 active 部分索引）',
  // DDL 放在 run 内（成例见 v3）而非 statements：框架契约是「run 在 statements **之后**执行」，
  // 若把建表留在 statements，则 run 里的 "fkBefore" 实测于 DDL 之后，与 fkAfter 恒等——
  // 全局裁定 2 要求的「前后 foreign_key_check」会退化成永不触发的装饰性断言。
  statements: [],
  run: (db) => {
    // 全局裁定 2：包内前后各执行一次 foreign_key_check。前值仅记录（存量库可能自带历史孤儿，
    // 不由本包负责），后值必须不劣于前值。本包为纯新增表（零外键），预期两值相等。
    const fkBefore = (db.pragma('foreign_key_check') as unknown[]).length;

    db.exec(`CREATE TABLE IF NOT EXISTS system_runtime_profiles (
      id INTEGER PRIMARY KEY,
      mode TEXT NOT NULL CHECK(mode IN ('DEMO','DEVELOPMENT','PRODUCTION')),
      is_active INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      created_by TEXT,
      activated_at TEXT,
      activated_by TEXT
    )`);
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_runtime_profile_one_active
       ON system_runtime_profiles(is_active) WHERE is_active = 1`);

    const fkAfter = (db.pragma('foreign_key_check') as unknown[]).length;
    if (fkAfter > fkBefore) {
      throw new MigrationError(`[v44] 建表后 foreign_key_check 由 ${fkBefore} 升至 ${fkAfter}，已中止`);
    }
    const ok = db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_runtime_profile_one_active'"
    ).get();
    if (!ok) throw new MigrationError('[v44] 唯一 active 部分索引未建立');
    log.info(`[v44] system_runtime_profiles 就位（foreign_key_check=${fkAfter}）`);
  },
};
