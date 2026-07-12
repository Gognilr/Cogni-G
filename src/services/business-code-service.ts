import { getDatabase } from '../main/database';

const CODE_WIDTH = 3;

export type BusinessCodePrefix = 'MOC' | 'HAZOP' | 'SOP' | 'DOE' | 'EXP';

export function currentBusinessCodeDay(date = new Date()): string {
  return date.toISOString().slice(0, 10).replace(/-/g, '');
}

export function nextBusinessCode(tableName: string, prefix: BusinessCodePrefix, date = new Date()): string {
  if (!/^[a-z_]+$/.test(tableName)) throw new Error('非法业务表名');
  const day = currentBusinessCodeDay(date);
  const like = `${prefix}-${day}-%`;
  const rows = getDatabase().prepare(
    `SELECT code FROM ${tableName} WHERE code LIKE ? ORDER BY code DESC`
  ).all(like) as Array<{ code: string | null }>;

  let maxSeq = 0;
  const re = new RegExp(`^${prefix}-${day}-(\\d+)$`);
  for (const row of rows) {
    const m = re.exec(String(row.code || ''));
    if (!m) continue;
    const seq = parseInt(m[1], 10);
    if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq;
  }
  return `${prefix}-${day}-${String(maxSeq + 1).padStart(CODE_WIDTH, '0')}`;
}
