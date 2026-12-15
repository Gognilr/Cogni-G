import type { VersionedMigration } from './types';

// v78 自行补表的旧库缺此索引，已有正确索引的库无需重建。
export const migration: VersionedMigration = {
  version: 120,
  label: 'V7.0：补齐设备运行周期的节点时间索引',
  statements: ['CREATE INDEX IF NOT EXISTS idx_op_cycles_node ON operation_cycles(node_id, started_at)'],
};

export const V120_REVERSE_SQL = 'DROP INDEX IF EXISTS idx_op_cycles_node';
