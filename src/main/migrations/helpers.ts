/**
 * 跨版本共享的结构校验助手。
 *
 * 只收**被两个及以上版本用到**的助手。单版本专用的校验器留在各自模块里。
 */
import Database from 'better-sqlite3';
import { MigrationError } from './types';

export function requireExactColumns(
  db: Database.Database,
  context: string,
  table: string,
  expected: string[]
): void {
  const actual = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(x => x.name);
  if (actual.join('|') !== expected.join('|')) {
    throw new MigrationError(
      `${context} ${table} 结构漂移（实际=${actual.join(',') || '<missing>'}，期望=${expected.join(',')}）`
    );
  }
}

export function requireForeignKeys(
  db: Database.Database,
  context: string,
  table: string,
  expected: Array<{ parent: string; from: string }>
): void {
  const actual = db.prepare(`PRAGMA foreign_key_list(${table})`).all() as Array<{ table: string; from: string }>;
  const missing = expected.filter(item => !actual.some(row => row.table === item.parent && row.from === item.from));
  if (missing.length > 0) {
    throw new MigrationError(
      `${context} ${table} 外键缺失：${missing.map(x => `${x.from}->${x.parent}`).join('、')}`
    );
  }
}

export function requireIndex(db: Database.Database, context: string, table: string, index: string): void {
  const indexes = db.prepare(`PRAGMA index_list(${table})`).all() as Array<{ name: string }>;
  if (!indexes.some(row => row.name === index)) {
    throw new MigrationError(`${context} ${table} 索引 ${index} 缺失`);
  }
}
