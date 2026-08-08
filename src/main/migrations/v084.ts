/**
 * 迁移 v84：V6.4 B2 —— 删除外发审计的 Token 计价列。
 *
 * 负责人 2026-08-07 裁定删除 Token 计价整维：本产品的"决策边际经济"指的是**工艺经济**
 * （收率、能耗、原料单耗），一次模型调用几毛钱不构成要管理的成本项；把 LLM API 花费
 * 做成 C5 门、还用它硬拦主链路，是用副线卡死主线。
 *
 * 复查确认 `payload_cost_estimate` 自建列起**从未被任何地方读回**——全仓库只有 DDL、
 * 写入参数、类型定义三处，无 SELECT、无 UI、不进经济核算。留着它只会让后来者再给它
 * 接消费者，等于把这次判断的成本推给下一轮，故整列删除而非停止写入。
 *
 * 边界：本迁移只删"钱"这一列。`payload_token_estimate`（外发体量的安全度量）与
 * DP 次数预算都必须保留——删的是"把 token 折算成钱当门"，不是"token 计量"。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

const CONTEXT = '[v84]';

/**
 * SQLite 3.35+ 支持 `ALTER TABLE … DROP COLUMN`，但列若被索引/触发器/视图引用会拒绝。
 * 这里先探测列是否存在（老库可能因分支差异本就没有），再删；删完复验。
 * 探测而非无条件执行，是为避免"列本来就不在"时整包迁移在老库上回滚。
 */
function migrateV84DropPayloadCostEstimate(db: Database.Database): void {
  const columns = db.prepare("SELECT name FROM pragma_table_info('outbound_security_audits')")
    .all() as Array<{ name: string }>;
  if (!columns.length) {
    // 老库升级链（M4 的 v1/v2 fixture）里这张表由 legacy-baseline 建出，而 baseline 只对
    // version=0 的库跑；停在 v1/v2 的历史库根本没有这张表。此时"没有要删的列"是事实，
    // 不是 schema 漂移——照原样抛错会让整条 v1→LATEST 升级链卡死在 v84（成例 v47）。
    // 本迁移是纯删列，缺表即无事可做，直接跳过；新库路径由 db-schema 建表，不受影响。
    return;
  }
  const names = new Set(columns.map(c => c.name));
  if (names.has('payload_cost_estimate')) {
    db.exec('ALTER TABLE outbound_security_audits DROP COLUMN payload_cost_estimate');
  }
  const after = new Set((db.prepare("SELECT name FROM pragma_table_info('outbound_security_audits')")
    .all() as Array<{ name: string }>).map(c => c.name));
  if (after.has('payload_cost_estimate')) {
    throw new MigrationError(`${CONTEXT} payload_cost_estimate 列删除失败`);
  }
  // 反向保障：token 计量列不得被一起删掉。没有这条断言，本迁移写错表名或列名时
  // 会静默"成功"，而外发体量护栏的证据链已经断了。
  if (!after.has('payload_token_estimate')) {
    throw new MigrationError(`${CONTEXT} payload_token_estimate 不应被删除——本迁移只删计价，不删计量`);
  }
}

export const migration: VersionedMigration = {
  version: 84,
  label: 'V6.4 B2：删除外发审计 Token 计价列（payload_cost_estimate）',
  statements: [],
  run: migrateV84DropPayloadCostEstimate,
};

/** 供测试直调（与其它版本一致的对外入口）。 */
export function migrateV84ForTest(db: Database.Database): void {
  migrateV84DropPayloadCostEstimate(db);
}

/**
 * 反向 SQL：把列加回来（值不可恢复，因为原值本就没有消费者，回滚只需恢复形状）。
 */
export const V84_REVERSE_SQL: string[] = [
  'ALTER TABLE outbound_security_audits ADD COLUMN payload_cost_estimate REAL',
];
