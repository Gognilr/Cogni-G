/**
 * V6.9 I2 / R30 · 工厂位号表的只读入口（常量与「本工艺当前生效的位号表」）。
 * 单独成模块：自动映射决策服务与位号表服务都要用，放在任一方会形成循环引用。
 */
import type Database from 'better-sqlite3';

export const TAG_LIST_SOURCE_CODE = 'PLANT_TAG_LIST';
/** 位号表档案不认领任何报表文件：文件名规则永远匹配不上真实文件名，避免被当成报表来源档案。 */
export const TAG_LIST_FILE_REGEX = '^__plant_tag_list__$';

export interface TagListEntry {
  field_code: string;
  scale: number;
  offset: number;
  source_unit: string | null;
  target_unit: string | null;
  profile_id: string;
  profile_version: number;
  mapping_revision: number;
}

export function normalizeTagKey(value: string): string {
  return String(value ?? '').normalize('NFKC').trim().toUpperCase();
}

export function sameTagConversion(leftScale: number, leftOffset: number, rightScale: number, rightOffset: number): boolean {
  const close = (a: number, b: number) => a === b || Math.abs(a - b) <= Math.max(Math.abs(a), Math.abs(b)) * 1e-9;
  return close(leftScale, rightScale) && close(leftOffset, rightOffset);
}

/** 本工艺当前生效的位号表（规范化位号 → 对应）；没有位号表时返回空表。 */
export function readTagListMappings(db: Database.Database, processCode: string): Map<string, TagListEntry> {
  const map = new Map<string, TagListEntry>();
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='source_profile_mappings'").get();
  if (!exists || !processCode) return map;
  const rows = db.prepare(`SELECT m.raw_tag_normalized, m.field_code, m.scale_factor, m.offset_value, m.source_unit, m.target_unit,
      p.profile_id, p.version, p.current_mapping_revision
    FROM source_profiles p
    JOIN source_profile_mapping_revisions r
      ON r.profile_id=p.profile_id AND r.profile_version=p.version AND r.mapping_revision=p.current_mapping_revision
    JOIN source_profile_mappings m
      ON m.profile_id=r.profile_id AND m.profile_version=r.profile_version AND m.mapping_revision=r.mapping_revision
    WHERE p.source_system_code=? AND p.process_code=? AND p.status='approved' AND r.status='approved'`).all(
    TAG_LIST_SOURCE_CODE, processCode,
  ) as Array<{ raw_tag_normalized: string; field_code: string; scale_factor: number; offset_value: number; source_unit: string | null;
    target_unit: string | null; profile_id: string; version: number; current_mapping_revision: number }>;
  for (const row of rows) {
    map.set(row.raw_tag_normalized, {
      field_code: row.field_code, scale: row.scale_factor, offset: row.offset_value,
      source_unit: row.source_unit, target_unit: row.target_unit,
      profile_id: row.profile_id, profile_version: row.version, mapping_revision: row.current_mapping_revision,
    });
  }
  return map;
}

/** 描述比对口径：NFKC、小写、去掉空白与常见标点。 */
export const normDesc = (value: string): string => value.normalize('NFKC').toLowerCase().replace(/[\s\-_.:/\\()（）[\]【】,，、]+/g, '');

function bigrams(value: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < value.length - 1; i++) out.push(value.slice(i, i + 2));
  return out.length ? out : [value];
}

/** 描述与字段名的相近程度（Dice 系数，0–1）；一方包含另一方时至少 0.8。 */
export function descriptionSimilarity(a: string, b: string): number {
  const x = normDesc(a), y = normDesc(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const bx = bigrams(x), by = bigrams(y);
  const pool = new Map<string, number>();
  for (const g of by) pool.set(g, (pool.get(g) ?? 0) + 1);
  let hit = 0;
  for (const g of bx) { const n = pool.get(g) ?? 0; if (n > 0) { hit += 1; pool.set(g, n - 1); } }
  const dice = (2 * hit) / (bx.length + by.length);
  return (x.includes(y) || y.includes(x)) ? Math.max(dice, 0.8) : dice;
}

