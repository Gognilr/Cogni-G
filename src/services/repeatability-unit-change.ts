import type Database from 'better-sqlite3';

/**
 * r is a difference in the previous field unit, not an absolute reading. A unit edit
 * and a lab approval are separate operations. Invalidate rather than guess a scale/
 * gas basis or treat the old form's prefilled r as newly confirmed.
 */
export function invalidatedRepeatabilityNote(db: Database.Database, fieldCode: string, newUnit: string | null | undefined): string | null {
  if (newUnit === undefined) return null;
  if (!(db.prepare('PRAGMA table_info(field_dictionary)').all() as Array<{name: string}>).some(c => c.name === 'repeatability_r')) return null;
  const row = db.prepare('SELECT unit, repeatability_r, repeatability_note FROM field_dictionary WHERE field_code=?').get(fieldCode) as
    {unit: string | null; repeatability_r: number | null; repeatability_note: string | null} | undefined;
  if (!row || row.repeatability_r == null || (row.unit ?? '').trim() === (newUnit ?? '').trim()) return null;
  return [`单位由「${row.unit || '未设置'}」改为「${newUnit || '未设置'}」，旧重复性 r=${row.repeatability_r} 已失效；请按新单位重新确认。`,
    row.repeatability_note].filter(Boolean).join(' ').slice(0, 500);
}
