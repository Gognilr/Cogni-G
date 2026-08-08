/**
 * V6.4 Q1-B：放大推演的**级别间字段映射**服务（表由迁移 v89 建立）。
 *
 * 为什么需要这层：`field_code` 全局唯一，跨工艺撞码由 `graph-repository.upsertField` 自动
 * 命名空间化成 `${process_code}__${raw}`。因此两个装置里的"同一个参数"必然是两个不同的
 * `field_code`，系统天然不认为它们是同一个量。要让 `to` 级口径能被表达出来，就必须有一张
 * 显式映射表——而不是在推演时按字符串相似度当场猜。
 *
 * ⚠ 本服务的核心纪律：**建议 ≠ 绑定**。
 *   · `suggestMappings()` 只写 `SUGGESTED` 行，它们**绝不进入任何计算**；
 *   · 只有 `CONFIRMED`（DB 层强制带确认人与确认时刻）才被 `resolveConfirmedMappings()` 取出；
 *   · `REJECTED` 用于抑制重复建议——被人否掉的候选再冒出来是骚扰。
 *
 * 同量判定用到的 `field_dictionary` 列，以及为什么是这几列（不是"名字像"）：
 *   1. `quantity_kind`——量类。**硬条件**，且两侧都不能是 `UNKNOWN`：D3 明确保留了 4 个
 *      `UNKNOWN` 字段，对它们建议就是在猜，而猜错的后果是"不该合并的量被合并"。
 *   2. `value_semantics`——值语义。**硬条件**：一个在线瞬时值（`INSTANT`）和一个化验结果
 *      （`LAB_RESULT`）即使量类相同也不是同一个量，把它们对齐会让化验值被当作实时可控量。
 *   3. `basis_mass_or_molar`——质量基/摩尔基。**硬条件**（相等或两侧都未声明）：质量分数与
 *      摩尔分数数值上不可互换。
 *   4. `basis_actual_or_standard` + `basis_ref_temperature_c` + `basis_ref_pressure_kpa`
 *      ——工况态/标准态与参比温压。**硬条件**：20℃ 密度与 0℃ 密度是两个口径，参比不同就
 *      不是同一个量。
 *   5. `canonical_unit`——规范单位。**不作硬条件，但不同即标注"需人工确认换算"**：同量不同
 *      单位是正常的；本服务不做自动换算，因为静默换算与静默绑定是同一类错误。
 *   6. `medium` / `phase` / `decision_role` / `instrument_role`——只用于**在多个合格候选间排序**，
 *      不单独构成同量条件。
 *
 * 唯一性：`UNIQUE(from_process_code, to_process_code, from_field_code)` 决定一个 from 字段
 * 最多有一条映射。若最高分出现**并列**，本服务**什么都不写**并把该字段登记为"候选歧义"——
 * 从并列候选里挑一个就是替用户断言了一件它没证据的事。
 */
import { getDatabase } from '../main/database';
import { SCALEUP_FIELD_MAPPING_TABLE } from '../main/migrations/v089';

export type ScaleupMappingStatus = 'SUGGESTED' | 'CONFIRMED' | 'REJECTED';

export interface ScaleupFieldMappingRow {
  id: number;
  from_process_code: string;
  to_process_code: string;
  from_field_code: string;
  to_field_code: string;
  mapping_status: ScaleupMappingStatus;
  suggested_by: 'semantic_auto' | 'manual';
  suggestion_reason: string | null;
  quantity_kind: string | null;
  unit_conversion_note: string | null;
  confirmed_by_user_id: number | null;
  confirmed_by_name: string | null;
  confirmed_at: string | null;
  created_at: string;
  updated_at: string;
}

/** 只有 CONFIRMED 才进入推演口径换算。 */
export interface ResolvedFieldMapping {
  to_field_code: string;
  to_field_name: string | null;
  to_unit: string | null;
  quantity_kind: string | null;
  /** 两侧规范单位不同：本服务不自动换算，值按 from 级口径原样带出并要求人工确认。 */
  unit_conversion_required: boolean;
  unit_conversion_note: string | null;
}

export interface ScaleupMappingSuggestResult {
  from_process_code: string;
  to_process_code: string;
  /** 本次新写入的 SUGGESTED 行数。 */
  inserted: number;
  /** 已存在任意状态的行（含被 REJECTED 抑制的）而跳过的 from 字段数。 */
  skipped_existing: number;
  /** 语义不足（任一侧 quantity_kind 为 UNKNOWN/空）而无法判定的 from 字段。 */
  unresolved_semantics: string[];
  /** 最高分并列、无唯一答案，故一条都不写的 from 字段。 */
  ambiguous: Array<{ from_field_code: string; candidates: string[] }>;
}

interface SemanticRow {
  field_code: string;
  field_name: string | null;
  unit: string | null;
  quantity_kind: string | null;
  canonical_unit: string | null;
  value_semantics: string | null;
  instrument_role: string | null;
  decision_role: string | null;
  medium: string | null;
  phase: string | null;
  basis_mass_or_molar: string | null;
  basis_actual_or_standard: string | null;
  basis_ref_temperature_c: number | null;
  basis_ref_pressure_kpa: number | null;
}

const SEMANTIC_COLUMNS = `fd.field_code, fd.field_name, fd.unit, fd.quantity_kind, fd.canonical_unit,
  fd.value_semantics, fd.instrument_role, fd.decision_role, fd.medium, fd.phase,
  fd.basis_mass_or_molar, fd.basis_actual_or_standard, fd.basis_ref_temperature_c, fd.basis_ref_pressure_kpa`;

/** 去掉跨工艺撞码时自动加的 `${process_code}__` 命名空间前缀，只用于人读的相似度打分。 */
function localFieldName(fieldCode: string): string {
  const idx = fieldCode.indexOf('__');
  return (idx > 0 ? fieldCode.slice(idx + 2) : fieldCode).toLowerCase();
}

function tokenOverlapScore(a: string, b: string): number {
  const split = (s: string) => new Set(s.split(/[^a-z0-9一-龥]+/).filter((x) => x.length > 1));
  const sa = split(a), sb = split(b);
  if (sa.size === 0 || sb.size === 0) return 0;
  let hit = 0;
  for (const token of sa) if (sb.has(token)) hit += 1;
  return hit / Math.max(sa.size, sb.size);
}

function nullableEqual(a: unknown, b: unknown): boolean {
  const na = a === undefined || a === '' ? null : a;
  const nb = b === undefined || b === '' ? null : b;
  return na === nb;
}

export class ScaleupFieldMappingService {
  /**
   * 某工艺的字段集合。取两处并集：
   *   ① 该工艺活跃图谱节点上绑定的测点（`cp_graph_node_metrics`，权威工艺归属）；
   *   ② 该工艺任务三张值表里出现过的字段（产品结果/原料指标未必挂在节点上）。
   * 两处都不出现的字典行与该工艺无关，不参与建议。
   */
  processFieldCodes(processCode: string): string[] {
    const db = getDatabase();
    const rows = db.prepare(`
      SELECT DISTINCT m.field_code AS field_code
        FROM cp_graph_node_metrics m
        JOIN cp_graph_nodes n ON n.node_id = m.node_id AND n.is_active = 1
       WHERE n.process_code = ?
      UNION
      SELECT DISTINCT v.field_code AS field_code FROM (
        SELECT field_code, task_id FROM task_process_metric_values
        UNION ALL SELECT field_code, task_id FROM task_raw_material_metric_values
        UNION ALL SELECT field_code, task_id FROM task_product_result_values
      ) v JOIN analysis_tasks t ON t.id = v.task_id
       WHERE t.process_code = ?
    `).all(processCode, processCode) as Array<{ field_code: string }>;
    return rows.map((r) => r.field_code).filter((code) => !!code);
  }

  private semanticRows(fieldCodes: string[]): Map<string, SemanticRow> {
    const out = new Map<string, SemanticRow>();
    if (fieldCodes.length === 0) return out;
    const db = getDatabase();
    const placeholders = fieldCodes.map(() => '?').join(',');
    const rows = db.prepare(`SELECT ${SEMANTIC_COLUMNS} FROM field_dictionary fd WHERE fd.field_code IN (${placeholders})`)
      .all(...fieldCodes) as SemanticRow[];
    for (const row of rows) out.set(row.field_code, row);
    return out;
  }

  /** 硬条件：两侧必须是同一个量。任一条不满足即不是候选。 */
  private sameQuantity(from: SemanticRow, to: SemanticRow): { ok: boolean; reason: string } {
    const kind = from.quantity_kind;
    if (!kind || kind === 'UNKNOWN') return { ok: false, reason: 'from 侧量类未标注（UNKNOWN），无从判定同量' };
    if (!to.quantity_kind || to.quantity_kind === 'UNKNOWN') return { ok: false, reason: 'to 侧量类未标注（UNKNOWN），无从判定同量' };
    if (from.quantity_kind !== to.quantity_kind) return { ok: false, reason: `量类不同：${from.quantity_kind} vs ${to.quantity_kind}` };
    if (!nullableEqual(from.value_semantics, to.value_semantics)) {
      return { ok: false, reason: `值语义不同：${from.value_semantics} vs ${to.value_semantics}（瞬时值与化验值不是同一个量）` };
    }
    if (!nullableEqual(from.basis_mass_or_molar, to.basis_mass_or_molar)) {
      return { ok: false, reason: `质量基/摩尔基不同：${from.basis_mass_or_molar} vs ${to.basis_mass_or_molar}` };
    }
    if (!nullableEqual(from.basis_actual_or_standard, to.basis_actual_or_standard)) {
      return { ok: false, reason: `工况态/标准态不同：${from.basis_actual_or_standard} vs ${to.basis_actual_or_standard}` };
    }
    if (from.basis_actual_or_standard === 'STANDARD'
      && (!nullableEqual(from.basis_ref_temperature_c, to.basis_ref_temperature_c)
        || !nullableEqual(from.basis_ref_pressure_kpa, to.basis_ref_pressure_kpa))) {
      return { ok: false, reason: '同为标准态但参比温压不同，属两个口径' };
    }
    return { ok: true, reason: `同量类 ${kind}、同值语义 ${from.value_semantics}、基准口径一致` };
  }

  /** 排序分：只在已通过硬条件的候选之间比较，用于挑唯一答案。 */
  private rankScore(from: SemanticRow, to: SemanticRow): number {
    let score = 0;
    if (nullableEqual(from.canonical_unit, to.canonical_unit)) score += 3;
    if (from.medium && nullableEqual(from.medium, to.medium)) score += 3;
    if (nullableEqual(from.phase, to.phase)) score += 2;
    if (nullableEqual(from.decision_role, to.decision_role)) score += 2;
    if (nullableEqual(from.instrument_role, to.instrument_role)) score += 1;
    score += 4 * tokenOverlapScore(localFieldName(from.field_code), localFieldName(to.field_code));
    score += 2 * tokenOverlapScore(String(from.field_name || ''), String(to.field_name || ''));
    return Math.round(score * 1000) / 1000;
  }

  private unitNote(from: SemanticRow, to: SemanticRow): string | null {
    const a = from.canonical_unit || from.unit || null;
    const b = to.canonical_unit || to.unit || null;
    if (nullableEqual(a, b)) return null;
    return `规范单位不同（${a || '未登记'} → ${b || '未登记'}），本系统不自动换算，须人工确认换算关系后再据此判断可实现性`;
  }

  /**
   * 按语义生成建议。**只写 `SUGGESTED`**，不改任何已存在的行（含 `REJECTED`——那是抑制重复建议的用途）。
   */
  suggestMappings(fromProcessCode: string, toProcessCode: string): ScaleupMappingSuggestResult {
    const fromPc = String(fromProcessCode || '').trim();
    const toPc = String(toProcessCode || '').trim();
    if (!fromPc || !toPc) throw new Error('from/to 工艺编码不能为空');
    if (fromPc === toPc) throw new Error('同一工艺无需建立字段映射（字段天然对齐）');
    const db = getDatabase();
    const result: ScaleupMappingSuggestResult = {
      from_process_code: fromPc, to_process_code: toPc,
      inserted: 0, skipped_existing: 0, unresolved_semantics: [], ambiguous: [],
    };
    const fromCodes = this.processFieldCodes(fromPc);
    const toCodes = this.processFieldCodes(toPc);
    const fromRows = this.semanticRows(fromCodes);
    const toRows = this.semanticRows(toCodes);

    const existing = new Set((db.prepare(
      `SELECT from_field_code FROM ${SCALEUP_FIELD_MAPPING_TABLE} WHERE from_process_code=? AND to_process_code=?`
    ).all(fromPc, toPc) as Array<{ from_field_code: string }>).map((r) => r.from_field_code));
    // 一个 to 字段已经被别的 from 字段确认占用时，仍可作为候选：多对一是允许的
    // （UNIQUE 只约束 from 侧）。这里不做额外排除。
    const insert = db.prepare(`
      INSERT INTO ${SCALEUP_FIELD_MAPPING_TABLE}
        (from_process_code, to_process_code, from_field_code, to_field_code,
         mapping_status, suggested_by, suggestion_reason, quantity_kind, unit_conversion_note)
      VALUES (?, ?, ?, ?, 'SUGGESTED', 'semantic_auto', ?, ?, ?)`);

    const tx = db.transaction(() => {
      for (const code of fromCodes) {
        if (existing.has(code)) { result.skipped_existing += 1; continue; }
        const from = fromRows.get(code);
        if (!from || !from.quantity_kind || from.quantity_kind === 'UNKNOWN') {
          result.unresolved_semantics.push(code);
          continue;
        }
        const candidates: Array<{ row: SemanticRow; score: number; reason: string }> = [];
        for (const toCode of toCodes) {
          const to = toRows.get(toCode);
          if (!to) continue;
          const same = this.sameQuantity(from, to);
          if (!same.ok) continue;
          candidates.push({ row: to, score: this.rankScore(from, to), reason: same.reason });
        }
        if (candidates.length === 0) continue;
        candidates.sort((a, b) => b.score - a.score);
        const top = candidates[0];
        const tied = candidates.filter((c) => c.score === top.score);
        if (tied.length > 1) {
          // 并列即无唯一答案。挑一个等于替用户断言"就是这个"，而这正是本项要根治的病。
          result.ambiguous.push({ from_field_code: code, candidates: tied.map((c) => c.row.field_code) });
          continue;
        }
        insert.run(fromPc, toPc, code, top.row.field_code,
          `${top.reason}；排序分 ${top.score}`, from.quantity_kind, this.unitNote(from, top.row));
        result.inserted += 1;
      }
    });
    tx();
    return result;
  }

  listMappings(fromProcessCode: string, toProcessCode: string): ScaleupFieldMappingRow[] {
    const db = getDatabase();
    return db.prepare(`SELECT * FROM ${SCALEUP_FIELD_MAPPING_TABLE}
        WHERE from_process_code=? AND to_process_code=?
        ORDER BY CASE mapping_status WHEN 'CONFIRMED' THEN 1 WHEN 'SUGGESTED' THEN 2 ELSE 3 END, from_field_code`)
      .all(String(fromProcessCode || '').trim(), String(toProcessCode || '').trim()) as ScaleupFieldMappingRow[];
  }

  /**
   * 人工确认。**确认人与确认时刻由服务端会话决定**（DDL 也强制它们非空）——
   * 没有这条，"人工确认"可以被一条 UPDATE 伪造出来。
   */
  confirmMapping(idRaw: unknown, actor: { userId: number; name?: string | null }): ScaleupFieldMappingRow {
    const id = parseInt(String(idRaw), 10);
    if (!Number.isFinite(id) || id <= 0) throw new Error('映射 id 不合法');
    if (!actor || !Number.isFinite(Number(actor.userId)) || Number(actor.userId) <= 0) {
      throw new Error('缺少确认人身份，无法确认字段映射');
    }
    const db = getDatabase();
    const row = db.prepare(`SELECT * FROM ${SCALEUP_FIELD_MAPPING_TABLE} WHERE id=?`).get(id) as ScaleupFieldMappingRow | undefined;
    if (!row) throw new Error(`字段映射 #${id} 不存在`);
    db.prepare(`UPDATE ${SCALEUP_FIELD_MAPPING_TABLE}
        SET mapping_status='CONFIRMED', confirmed_by_user_id=?, confirmed_by_name=?,
            confirmed_at=datetime('now'), updated_at=datetime('now')
      WHERE id=?`).run(Number(actor.userId), actor.name ? String(actor.name) : null, id);
    return db.prepare(`SELECT * FROM ${SCALEUP_FIELD_MAPPING_TABLE} WHERE id=?`).get(id) as ScaleupFieldMappingRow;
  }

  /** 人工否决：保留行用于抑制重复建议，并清空确认痕迹（否掉的行不该留着确认人）。 */
  rejectMapping(idRaw: unknown, actor: { userId: number; name?: string | null }): ScaleupFieldMappingRow {
    const id = parseInt(String(idRaw), 10);
    if (!Number.isFinite(id) || id <= 0) throw new Error('映射 id 不合法');
    const db = getDatabase();
    const row = db.prepare(`SELECT id FROM ${SCALEUP_FIELD_MAPPING_TABLE} WHERE id=?`).get(id);
    if (!row) throw new Error(`字段映射 #${id} 不存在`);
    db.prepare(`UPDATE ${SCALEUP_FIELD_MAPPING_TABLE}
        SET mapping_status='REJECTED', confirmed_by_user_id=NULL, confirmed_by_name=NULL,
            confirmed_at=NULL, updated_at=datetime('now')
      WHERE id=?`).run(id);
    void actor;
    return db.prepare(`SELECT * FROM ${SCALEUP_FIELD_MAPPING_TABLE} WHERE id=?`).get(id) as ScaleupFieldMappingRow;
  }

  /**
   * 人工新建/改写一条映射并直接置为已确认。用于自动建议给不出唯一答案（并列/无候选）的字段。
   * 同一 from 字段已有行时整体覆盖——UNIQUE 决定一个 from 字段只能有一个答案。
   */
  upsertManualMapping(params: {
    from_process_code: string; to_process_code: string;
    from_field_code: string; to_field_code: string;
    note?: string | null;
  }, actor: { userId: number; name?: string | null }): ScaleupFieldMappingRow {
    const fromPc = String(params.from_process_code || '').trim();
    const toPc = String(params.to_process_code || '').trim();
    const fromFc = String(params.from_field_code || '').trim();
    const toFc = String(params.to_field_code || '').trim();
    if (!fromPc || !toPc || !fromFc || !toFc) throw new Error('工艺与字段编码均不能为空');
    if (fromPc === toPc) throw new Error('同一工艺无需建立字段映射（字段天然对齐）');
    if (!actor || !Number.isFinite(Number(actor.userId)) || Number(actor.userId) <= 0) {
      throw new Error('缺少确认人身份，无法建立字段映射');
    }
    const db = getDatabase();
    const dict = db.prepare(`SELECT ${SEMANTIC_COLUMNS} FROM field_dictionary fd WHERE fd.field_code IN (?, ?)`)
      .all(fromFc, toFc) as SemanticRow[];
    const from = dict.find((r) => r.field_code === fromFc);
    const to = dict.find((r) => r.field_code === toFc);
    if (!from) throw new Error(`字段 ${fromFc} 不在字段字典中`);
    if (!to) throw new Error(`字段 ${toFc} 不在字段字典中`);
    const reason = params.note && String(params.note).trim()
      ? `人工指定：${String(params.note).trim()}`
      : '人工指定（未给出理由）';
    db.prepare(`INSERT INTO ${SCALEUP_FIELD_MAPPING_TABLE}
        (from_process_code, to_process_code, from_field_code, to_field_code, mapping_status,
         suggested_by, suggestion_reason, quantity_kind, unit_conversion_note,
         confirmed_by_user_id, confirmed_by_name, confirmed_at)
      VALUES (?, ?, ?, ?, 'CONFIRMED', 'manual', ?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(from_process_code, to_process_code, from_field_code) DO UPDATE SET
        to_field_code = excluded.to_field_code,
        mapping_status = 'CONFIRMED',
        suggested_by = 'manual',
        suggestion_reason = excluded.suggestion_reason,
        quantity_kind = excluded.quantity_kind,
        unit_conversion_note = excluded.unit_conversion_note,
        confirmed_by_user_id = excluded.confirmed_by_user_id,
        confirmed_by_name = excluded.confirmed_by_name,
        confirmed_at = excluded.confirmed_at,
        updated_at = datetime('now')`)
      .run(fromPc, toPc, fromFc, toFc, reason, from.quantity_kind || null, this.unitNote(from, to),
        Number(actor.userId), actor.name ? String(actor.name) : null);
    return db.prepare(`SELECT * FROM ${SCALEUP_FIELD_MAPPING_TABLE}
        WHERE from_process_code=? AND to_process_code=? AND from_field_code=?`)
      .get(fromPc, toPc, fromFc) as ScaleupFieldMappingRow;
  }

  /**
   * 推演口径换算的**唯一取数入口**：只取 `CONFIRMED`。
   * `SUGGESTED` 一条都不返回——建议参与计算就等于静默自动绑定。
   */
  resolveConfirmedMappings(fromProcessCode: string, toProcessCode: string): Map<string, ResolvedFieldMapping> {
    const db = getDatabase();
    const out = new Map<string, ResolvedFieldMapping>();
    const fromPc = String(fromProcessCode || '').trim();
    const toPc = String(toProcessCode || '').trim();
    if (!fromPc || !toPc || fromPc === toPc) return out;
    let rows: Array<ScaleupFieldMappingRow & { to_field_name: string | null; to_unit: string | null; to_canonical_unit: string | null; from_canonical_unit: string | null }>;
    try {
      rows = db.prepare(`
        SELECT m.*, tf.field_name AS to_field_name, tf.unit AS to_unit,
               tf.canonical_unit AS to_canonical_unit, ff.canonical_unit AS from_canonical_unit
          FROM ${SCALEUP_FIELD_MAPPING_TABLE} m
     LEFT JOIN field_dictionary tf ON tf.field_code = m.to_field_code
     LEFT JOIN field_dictionary ff ON ff.field_code = m.from_field_code
         WHERE m.from_process_code=? AND m.to_process_code=? AND m.mapping_status='CONFIRMED'
           AND m.confirmed_by_user_id IS NOT NULL AND m.confirmed_at IS NOT NULL
      `).all(fromPc, toPc) as typeof rows;
    } catch {
      return out;   // 老库尚未迁到 v89：无映射能力，调用方据此如实标注
    }
    for (const row of rows) {
      out.set(row.from_field_code, {
        to_field_code: row.to_field_code,
        to_field_name: row.to_field_name ?? null,
        to_unit: row.to_unit ?? null,
        quantity_kind: row.quantity_kind ?? null,
        unit_conversion_required: !nullableEqual(row.from_canonical_unit, row.to_canonical_unit),
        unit_conversion_note: row.unit_conversion_note ?? null,
      });
    }
    return out;
  }

  /** 统计（供 UI 与推演披露用）。 */
  countByStatus(fromProcessCode: string, toProcessCode: string): Record<ScaleupMappingStatus, number> {
    const counts: Record<ScaleupMappingStatus, number> = { SUGGESTED: 0, CONFIRMED: 0, REJECTED: 0 };
    try {
      for (const row of this.listMappings(fromProcessCode, toProcessCode)) {
        if (row.mapping_status in counts) counts[row.mapping_status] += 1;
      }
    } catch { /* 表不存在时按全 0 返回，调用方据此如实标注 */ }
    return counts;
  }
}

export const scaleupFieldMappingService = new ScaleupFieldMappingService();
