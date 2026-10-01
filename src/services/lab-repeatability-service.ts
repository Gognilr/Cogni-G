/**
 * V6.8 S3-1（R21 / R28-Q2）：工程精度门的容差来源——字段字典里的化验方法重复性 r。
 *
 * 数据引擎（S3-2）在训练前按工艺预注册门槛时，从这里取每个目标的容差：
 *   · 有有限正数 r 的目标 → tolerance = r（与字段同单位）；
 *   · 没有 r（NULL、0、负数、非数字、字段不存在）的目标 → 列进 missing，原因写人话，
 *     **不当 0、不当无穷大、不给默认值**：该目标不能作为上岗目标（fail-closed），引擎卡如实显示「还差什么」。
 * 本服务只读，不写库。
 */
import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';

export interface ToleranceMissing { field_code: string; field_name: string | null; reason: string }
export interface TargetTolerances {
  /** field_code → r（只含有效值） */
  tolerances: Record<string, number>;
  /** 没有可用容差的目标（这些目标不能上岗） */
  missing: ToleranceMissing[];
  /** r 的说明里含「参考值」「未经化验室确认」的目标——可以用，但引擎卡要提示待化验室确认 */
  unconfirmed: string[];
}

const UNCONFIRMED_RE = /参考值|未经化验室确认|待化验室/;

function hasRepeatabilityColumns(db: Database.Database): boolean {
  return (db.prepare('PRAGMA table_info(field_dictionary)').all() as Array<{ name: string }>).some(c => c.name === 'repeatability_r');
}

export function toleranceForTargets(targetCodes: readonly string[], database?: Database.Database): TargetTolerances {
  const db = database ?? getDatabase();
  const out: TargetTolerances = { tolerances: {}, missing: [], unconfirmed: [] };
  const codes = Array.from(new Set((targetCodes || []).map(code => String(code || '').trim()).filter(Boolean)));
  if (!hasRepeatabilityColumns(db)) {
    for (const code of codes) out.missing.push({ field_code: code, field_name: null, reason: '数据库尚未升级到含化验方法重复性的版本' });
    return out;
  }
  const stmt = db.prepare('SELECT field_code, field_name, repeatability_r, repeatability_note FROM field_dictionary WHERE field_code = ?');
  for (const code of codes) {
    const row = stmt.get(code) as { field_code: string; field_name: string | null; repeatability_r: unknown; repeatability_note: string | null } | undefined;
    if (!row) { out.missing.push({ field_code: code, field_name: null, reason: '字段字典里没有这个字段' }); continue; }
    const r = typeof row.repeatability_r === 'number' ? row.repeatability_r : Number.NaN;
    if (!(Number.isFinite(r) && r > 0)) {
      out.missing.push({
        field_code: code, field_name: row.field_name,
        reason: `未提供化验方法重复性（请在「工艺图谱 → 字典管理」里为「${row.field_name || code}」填写方法重复性 r）`,
      });
      continue;
    }
    out.tolerances[code] = r;
    if (row.repeatability_note && UNCONFIRMED_RE.test(row.repeatability_note)) out.unconfirmed.push(code);
  }
  return out;
}

/**
 * 字典写入（隔离更新）：undefined = 不改该列；null / 空串 = 清空；r 只接受有限正数，0 / 负数 / 非数字直接拒绝——
 * 静默当成「未提供」会让人以为已经填好了。库层另有 v108 触发器兜底。
 */
export function setFieldRepeatability(db: Database.Database, fieldCode: string, rRaw: unknown, noteRaw: unknown): void {
  let r: number | null | undefined;
  if (rRaw !== undefined) {
    r = rRaw === null || rRaw === '' ? null : (typeof rRaw === 'number' ? rRaw : parseFloat(String(rRaw)));
    if (r !== null && !(Number.isFinite(r) && r > 0)) {
      throw new Error('化验方法重复性 r 必须是大于 0 的数值（与字段同单位）；不知道时请留空');
    }
  }
  const note = noteRaw === undefined ? undefined : (noteRaw == null ? null : String(noteRaw).trim().slice(0, 500) || null);
  db.prepare(`UPDATE field_dictionary SET
      repeatability_r = CASE WHEN ? THEN ? ELSE repeatability_r END,
      repeatability_note = CASE WHEN ? THEN ? ELSE repeatability_note END
    WHERE field_code = ?`).run(r === undefined ? 0 : 1, r ?? null, note === undefined ? 0 : 1, note ?? null, fieldCode);
}
