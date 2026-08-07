/**
 * 迁移 v13：V5.0 V5-2 MOC 变更管理：图谱快照 + 变更单表
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 13,
  label: 'V5.0 V5-2 MOC 变更管理：图谱快照 + 变更单表',
  statements: [
    // 图谱全量快照（graphRepository.listAll 范式序列化：节点+边+测点绑定），
    // MOC 发起自动拍改前快照、影响分析拍改后快照，sha256 防篡改，作变更证据链锚点。
    `CREATE TABLE IF NOT EXISTS graph_snapshots (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      process_code  TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      sha256        TEXT NOT NULL,
      reason        TEXT,
      created_at    TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_graph_snapshots_process ON graph_snapshots(process_code, created_at)`,
    // 变更单：状态机 draft→assessed→approved/rejected→implemented（单向）。
    // before/after_snapshot_id → graph_snapshots.id；diff/规则重检/经济影响以 JSON 落库。
    `CREATE TABLE IF NOT EXISTS moc_requests (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      title              TEXT NOT NULL,
      process_code       TEXT NOT NULL,
      requester          TEXT NOT NULL,
      reason             TEXT,
      before_snapshot_id INTEGER,
      after_snapshot_id  INTEGER,
      diff_json          TEXT,
      rule_check_json    TEXT,
      econ_impact_json   TEXT,
      status             TEXT NOT NULL DEFAULT 'draft',
      approver           TEXT,
      approved_at        TEXT,
      approve_note       TEXT,
      created_at         TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_moc_requests_process ON moc_requests(process_code, status)`,
  ],
};
