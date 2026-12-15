/**
 * V6.9 I2 / R30 · 工厂位号表（DCS 点表）。
 *
 * 2026-10-15 负责人新机器实测：报表表头只有 `TI-1001` 这类裸位号，首份文件 31 列全部要人逐列 29 选 1，
 * 而「TI-1001 是哪个参数」这道题的答案根本不在屏幕上——它在工厂现成的位号表里。本服务把这份事实一次收进系统：
 *
 *   · 读点表（CSV / Excel，列名自动识别：位号 / 描述 / 单位，可选字段编码列）；
 *   · 每个位号按「字段编码列 → 描述与字段名 / 别名完全一致 → 位号本身就是字段编码或别名」确定对应，
 *     描述只是相近时列出候选让实施人员挑（题目带着描述，答得出来）；不在本工艺字典里的位号如实标出、不导入；
 *   · 单位：点表写的工程单位与字段规范单位同单位直接用，可换算的按已登记换算，量纲不一致的**仍然拦下**；
 *   · 与报表此前已确认的对应冲突时**停下列出，不自动择一**；
 *   · 发布为本工艺「工厂位号表」来源档案的一个正式映射版本（R30）：复用来源档案的版本、署名、审计与撤销，
 *     不新增表，也不碰报表自己的来源档案。之后任何报表在这个工艺里遇到表内位号，候选与单位都已预先填好。
 */

import * as path from 'path';
import type Database from 'better-sqlite3';
import { semanticHashRef } from '../shared/contracts/canonical-hash';
import { resolveAdapter } from './file-adapters';
import type { CellValue } from './file-adapters/types';
import { industrialQuantityService } from './industrial-quantity-service';
import { AutomaticMappingDecisionService, normalizeMappingCandidateToken } from './automatic-mapping-decision-service';
import type { MappingRevisionService } from './mapping-revision-service';
import type { SourceMappingView, SourceProfileActor, SourceProfileService, SourceProfileView } from './source-profile-service';
import { TAG_LIST_FILE_REGEX, TAG_LIST_SOURCE_CODE, descriptionSimilarity, normDesc, normalizeTagKey, sameTagConversion } from './tag-list-registry';
import { retainedHandoverExampleRow } from './handover-template-service';

export { TAG_LIST_FILE_REGEX, TAG_LIST_SOURCE_CODE, descriptionSimilarity, normalizeTagKey, readTagListMappings, type TagListEntry } from './tag-list-registry';

export class TagListError extends Error {
  constructor(public readonly errorCode: string, message: string) {
    super(message);
    this.name = 'TagListError';
  }
}

interface FieldRow {
  field_code: string;
  field_name: string;
  unit: string | null;
  standard_field_type: string | null;
  aliases_json: string | null;
}

export type TagListRowStatus = 'RESOLVED' | 'NEEDS_CHOICE' | 'NOT_IN_PROCESS' | 'BLOCKED';

export interface TagListRow {
  /** 点表里的行号（1 起，含表头前的行）。 */
  row: number;
  tag: string;
  description: string | null;
  unit: string | null;
  status: TagListRowStatus;
  /** 如何确定的：FIELD_CODE / DESCRIPTION / TAG / CHOSEN。 */
  method: string | null;
  field_code: string | null;
  field_name: string | null;
  field_unit: string | null;
  candidates: Array<{ field_code: string; field_name: string; field_unit: string | null; score: number }>;
  source_unit: string | null;
  scale: number;
  offset: number;
  /** 人话说明（为什么要选、为什么拦下、单位怎么处理）。 */
  note: string | null;
}

export interface TagListPreview {
  file_name: string;
  columns: { header_row: number; tag: string; description: string | null; unit: string | null; field_code: string | null };
  rows: TagListRow[];
  summary: { total: number; resolved: number; needs_choice: number; not_in_process: number; blocked: number };
  current: { profile_id: string; version: number; mapping_revision: number; count: number } | null;
}

export interface TagListChoice { row: number; field_code?: string; skip?: boolean }

const TAG_HEADERS = ['位号', '位号名', '位号名称', 'tag', 'tagname', 'tag_name', 'tag名', '点名', '点号', '测点', '测点名', 'point', 'pointname', 'point_name', 'name'];
const DESC_HEADERS = ['描述', '说明', '中文名', '中文描述', '名称', '测点描述', '位号描述', 'description', 'desc', 'descriptor', 'comment'];
const UNIT_HEADERS = ['单位', '工程单位', '量纲', 'eu', 'unit', 'units', 'engunits', 'eng_units', 'engineeringunit', 'engineeringunits'];
const FIELD_HEADERS = ['field_code', 'fieldcode', '字段编码', '字段代码', '参数编码'];

const headerKey = (value: CellValue): string => String(value ?? '').normalize('NFKC').trim().toLowerCase().replace(/[\s()（）]/g, '');
const text = (value: CellValue | undefined): string => String(value ?? '').trim();
function aliasesOf(field: FieldRow): string[] {
  if (!field.aliases_json) return [];
  try { const parsed = JSON.parse(field.aliases_json); return Array.isArray(parsed) ? parsed.map(String) : []; } catch { return []; }
}

function findColumn(header: CellValue[], names: string[]): number | null {
  const keys = header.map(headerKey);
  for (const name of names) {
    const index = keys.indexOf(name.toLowerCase());
    if (index >= 0) return index;
  }
  for (let i = 0; i < keys.length; i++) {
    if (names.some(name => name.length >= 2 && keys[i].includes(name.toLowerCase()))) return i;
  }
  return null;
}

export class TagListService {
  private readonly decisions: AutomaticMappingDecisionService;

  constructor(
    private readonly database: Database.Database,
    private readonly sourceProfiles?: SourceProfileService,
    private readonly mappingRevisions?: MappingRevisionService,
  ) {
    this.decisions = new AutomaticMappingDecisionService(database);
  }

  private fields(processCode: string): FieldRow[] {
    return this.database.prepare(`SELECT field_code, field_name, unit, standard_field_type, aliases_json
      FROM field_dictionary WHERE process_code=? ORDER BY field_code`).all(processCode) as FieldRow[];
  }

  currentProfile(processCode: string): SourceProfileView | null {
    if (!this.sourceProfiles) return null;
    const list = this.sourceProfiles.list({ process_code: processCode, status: 'approved', source_system_code: TAG_LIST_SOURCE_CODE });
    return list.sort((x, y) => y.version - x.version)[0] ?? null;
  }

  /** 单位处理：同单位直接用；可换算的按已登记换算；量纲不一致或无从换算时拦下。 */
  private resolveUnit(field: FieldRow, declared: string | null): { ok: true; source: string | null; scale: number; offset: number; note: string | null } | { ok: false; note: string } {
    const target = field.unit && field.unit.trim() ? field.unit.trim() : null;
    if (!target) return { ok: true, source: null, scale: 1, offset: 0, note: declared ? `参数没有规范单位，按原值导入（点表写的是 ${declared}）` : null };
    if (!declared) return { ok: true, source: target, scale: 1, offset: 0, note: `点表没写单位，按参数规范单位 ${target}` };
    const conflict = this.decisions.assessUnitCompatibility(declared, target, field.standard_field_type);
    const same = declared.normalize('NFKC').trim().toLowerCase().replace(/℃/g, 'c').replace(/°/g, '')
      === target.normalize('NFKC').trim().toLowerCase().replace(/℃/g, 'c').replace(/°/g, '');
    if (same) return { ok: true, source: declared, scale: 1, offset: 0, note: null };
    if (conflict && conflict.code === 'DIMENSION_CONFLICT') return { ok: false, note: `单位 ${declared} 与参数「${field.field_name}」的单位 ${target} 量纲不一致` };
    try {
      const zero = industrialQuantityService.fromField(field.field_code, 0, declared, this.database);
      const one = industrialQuantityService.fromField(field.field_code, 1, declared, this.database);
      const z = industrialQuantityService.toDisplay(zero, target, this.database).value;
      const o = industrialQuantityService.toDisplay(one, target, this.database).value;
      const scale = o - z;
      if (!Number.isFinite(scale) || !Number.isFinite(z)) throw new Error('换算结果不是有限数');
      return { ok: true, source: declared, scale, offset: z, note: `按已登记换算 ${declared} → ${target}` };
    } catch {
      return { ok: false, note: `单位 ${declared} 与参数「${field.field_name}」的单位 ${target} 之间没有已登记的换算` };
    }
  }

  async preview(filePath: string, processCode: string): Promise<TagListPreview> {
    const code = String(processCode ?? '').trim();
    if (!code) throw new TagListError('TAG_LIST_PROCESS_REQUIRED', '请先选择位号表所属的工艺');
    const adapter = resolveAdapter(filePath);
    const parsed = await adapter.parseLocalFile(filePath, { maxRows: 20_000 });
    if (parsed.encodingLossy) throw new TagListError('TAG_LIST_ENCODING_UNRESOLVED', '无法识别位号表的文字编码，请另存为 UTF-8 或 Excel 后重试');
    const headerRow = parsed.headerRowIndex;
    const header = parsed.rows[headerRow] ?? [];
    const tagCol = findColumn(header, TAG_HEADERS);
    if (tagCol === null) throw new TagListError('TAG_LIST_NO_TAG_COLUMN', '没有找到位号列：请确认点表有一列标题是「位号」或「Tag」');
    const descCol = findColumn(header, DESC_HEADERS.filter(name => headerKey(header[tagCol]) !== name));
    const unitCol = findColumn(header, UNIT_HEADERS);
    const fieldCol = findColumn(header, FIELD_HEADERS);
    const fields = this.fields(code);
    if (fields.length === 0) throw new TagListError('TAG_LIST_NO_FIELDS', '本工艺还没有字段字典，请先在向导里装配工艺包');
    const byCode = new Map(fields.map(f => [f.field_code.toLowerCase(), f]));
    const byExactName = new Map<string, FieldRow[]>();
    for (const field of fields) {
      for (const name of [field.field_name, ...aliasesOf(field)]) {
        const key = normDesc(name);
        if (!key) continue;
        const list = byExactName.get(key) ?? [];
        if (!list.includes(field)) list.push(field);
        byExactName.set(key, list);
      }
    }
    const byToken = new Map<string, FieldRow[]>();
    for (const field of fields) {
      for (const name of [field.field_code, ...aliasesOf(field)]) {
        const key = normalizeMappingCandidateToken(name);
        if (!key) continue;
        const list = byToken.get(key) ?? [];
        if (!list.includes(field)) list.push(field);
        byToken.set(key, list);
      }
    }

    const rows: TagListRow[] = [];
    const exampleRow = retainedHandoverExampleRow(parsed, ['tag-register']);
    for (let r = headerRow + 1; r < parsed.rows.length; r++) {
      if (r === exampleRow) continue;
      const cells = parsed.rows[r];
      const tag = text(cells[tagCol]);
      if (!tag) continue;
      const description = descCol === null ? null : (text(cells[descCol]) || null);
      const unit = unitCol === null ? null : (text(cells[unitCol]) || null);
      const base: TagListRow = {
        row: r + 1, tag, description, unit, status: 'NOT_IN_PROCESS', method: null,
        field_code: null, field_name: null, field_unit: null, candidates: [], source_unit: null, scale: 1, offset: 0, note: null,
      };
      let field: FieldRow | null = null;
      let method: string | null = null;
      const explicit = fieldCol === null ? '' : text(cells[fieldCol]);
      if (explicit) {
        field = byCode.get(explicit.toLowerCase()) ?? null;
        if (!field) { rows.push({ ...base, status: 'BLOCKED', note: `字段编码 ${explicit} 不在本工艺字段字典里` }); continue; }
        method = 'FIELD_CODE';
      }
      if (!field && description) {
        const exact = byExactName.get(normDesc(description)) ?? [];
        if (exact.length === 1) { field = exact[0]; method = 'DESCRIPTION'; }
      }
      if (!field) {
        const byTag = byToken.get(normalizeMappingCandidateToken(tag)) ?? [];
        if (byTag.length === 1) { field = byTag[0]; method = 'TAG'; }
      }
      if (!field) {
        const candidates = description
          ? fields.map(f => ({ f, score: Math.max(descriptionSimilarity(description, f.field_name), ...aliasesOf(f).map(a => descriptionSimilarity(description, a)), 0) }))
            .filter(item => item.score >= 0.5).sort((a, b) => b.score - a.score).slice(0, 6)
          : [];
        if (candidates.length) {
          rows.push({ ...base, status: 'NEEDS_CHOICE',
            candidates: candidates.map(item => ({ field_code: item.f.field_code, field_name: item.f.field_name, field_unit: item.f.unit, score: Math.round(item.score * 100) / 100 })),
            note: '描述与本工艺参数名称相近但不完全一致，请选对应的参数，或选不导入' });
        } else {
          rows.push({ ...base, note: '本工艺字段字典里没有这个参数，不导入（以后补了字段可以再导一次位号表）' });
        }
        continue;
      }
      const resolved = this.resolveUnit(field, unit);
      if (!resolved.ok) {
        rows.push({ ...base, status: 'BLOCKED', method, field_code: field.field_code, field_name: field.field_name, field_unit: field.unit, note: resolved.note });
        continue;
      }
      rows.push({ ...base, status: 'RESOLVED', method, field_code: field.field_code, field_name: field.field_name, field_unit: field.unit,
        source_unit: resolved.source, scale: resolved.scale, offset: resolved.offset, note: resolved.note });
    }
    this.markConflicts(code, rows);
    const current = this.currentProfile(code);
    const currentCount = current && current.current_mapping_revision > 0
      ? (this.database.prepare(`SELECT COUNT(*) n FROM source_profile_mappings WHERE profile_id=? AND profile_version=? AND mapping_revision=?`)
        .get(current.profile_id, current.version, current.current_mapping_revision) as { n: number }).n
      : 0;
    return {
      file_name: path.basename(filePath),
      columns: {
        header_row: headerRow + 1,
        tag: text(header[tagCol]),
        description: descCol === null ? null : text(header[descCol]),
        unit: unitCol === null ? null : text(header[unitCol]),
        field_code: fieldCol === null ? null : text(header[fieldCol]),
      },
      rows,
      summary: {
        total: rows.length,
        resolved: rows.filter(row => row.status === 'RESOLVED').length,
        needs_choice: rows.filter(row => row.status === 'NEEDS_CHOICE').length,
        not_in_process: rows.filter(row => row.status === 'NOT_IN_PROCESS').length,
        blocked: rows.filter(row => row.status === 'BLOCKED').length,
      },
      current: current ? { profile_id: current.profile_id, version: current.version, mapping_revision: current.current_mapping_revision, count: currentCount } : null,
    };
  }

  /**
   * 冲突一律停下列出、不自动择一：
   *   · 点表里同一位号出现多次且对应不同参数；
   *   · 与本工艺报表来源档案此前已确认的参数或单位换算不一致。
   */
  private markConflicts(processCode: string, rows: TagListRow[]): void {
    const byTag = new Map<string, TagListRow[]>();
    for (const row of rows) {
      const key = normalizeTagKey(row.tag);
      byTag.set(key, [...(byTag.get(key) ?? []), row]);
    }
    for (const list of byTag.values()) {
      const target = list.find(row => row.field_code);
      if (target && list.some(row => row.field_code && (row.field_code !== target.field_code || !sameTagConversion(row.scale, row.offset, target.scale, target.offset)))) {
        for (const row of list) {
          row.status = 'BLOCKED';
          row.note = `位号 ${row.tag} 在点表里出现了 ${list.length} 次且对应参数或单位换算不同，请先在点表里改成唯一`;
        }
      }
    }
    const confirmed = this.database.prepare(`SELECT m.raw_tag_normalized, m.field_code, m.scale_factor, m.offset_value, p.source_system_name, f.field_name
      FROM source_profiles p
      JOIN source_profile_mapping_revisions r
        ON r.profile_id=p.profile_id AND r.profile_version=p.version AND r.mapping_revision=p.current_mapping_revision
      JOIN source_profile_mappings m
        ON m.profile_id=r.profile_id AND m.profile_version=r.profile_version AND m.mapping_revision=r.mapping_revision
      LEFT JOIN field_dictionary f ON f.field_code=m.field_code
      WHERE p.process_code=? AND p.status='approved' AND r.status='approved' AND p.source_system_code<>?`).all(processCode, TAG_LIST_SOURCE_CODE) as
      Array<{ raw_tag_normalized: string; field_code: string; scale_factor: number; offset_value: number; source_system_name: string; field_name: string | null }>;
    const confirmedByTag = new Map<string, typeof confirmed>();
    for (const item of confirmed) confirmedByTag.set(item.raw_tag_normalized, [...(confirmedByTag.get(item.raw_tag_normalized) ?? []), item]);
    for (const row of rows) {
      if (row.status !== 'RESOLVED' || !row.field_code) continue;
      const clash = (confirmedByTag.get(normalizeTagKey(row.tag)) ?? []).find(item => item.field_code !== row.field_code
        || !sameTagConversion(item.scale_factor, item.offset_value, row.scale, row.offset));
      if (clash) {
        row.status = 'BLOCKED';
        row.note = `与报表「${clash.source_system_name}」此前确认的对应不一致：${row.tag} 在报表对应「${clash.field_name ?? clash.field_code}」（系数 ${clash.scale_factor}，偏移 ${clash.offset_value}），点表对应「${row.field_name}」（系数 ${row.scale}，偏移 ${row.offset}）。请核对后在「数据源接入配置」撤销错的一方再导入`;
      }
    }
  }

  async publish(
    input: { file_path: string; process_code: string; choices: TagListChoice[] },
    actor: SourceProfileActor,
  ): Promise<{ mapping_revision: number; published: number; skipped: number; not_in_process: number; blocked: TagListRow[] }> {
    if (!this.sourceProfiles || !this.mappingRevisions) throw new TagListError('TAG_LIST_NOT_READY', '位号表服务未就绪');
    const preview = await this.preview(input.file_path, input.process_code);
    const choiceByRow = new Map(input.choices.map(choice => [choice.row, choice]));
    const fieldsByCode = new Map(this.fields(input.process_code).map(f => [f.field_code, f]));
    const blocked: TagListRow[] = preview.rows.filter(row => row.status === 'BLOCKED');
    let skipped = 0;
    const accepted: TagListRow[] = preview.rows.filter(row => row.status === 'RESOLVED');
    for (const row of preview.rows.filter(item => item.status === 'NEEDS_CHOICE')) {
      const choice = choiceByRow.get(row.row);
      if (!choice) throw new TagListError('TAG_LIST_CHOICES_INCOMPLETE', `第 ${row.row} 行（${row.tag}）还没有选对应的参数或选不导入`);
      if (choice.skip) { skipped += 1; continue; }
      const field = choice.field_code ? fieldsByCode.get(choice.field_code) : undefined;
      if (!field || !row.candidates.some(candidate => candidate.field_code === field.field_code)) {
        throw new TagListError('TAG_LIST_CHOICE_INVALID', `第 ${row.row} 行（${row.tag}）选的参数不在候选里`);
      }
      const unit = this.resolveUnit(field, row.unit);
      if (!unit.ok) { blocked.push({ ...row, status: 'BLOCKED', field_code: field.field_code, field_name: field.field_name, note: unit.note }); continue; }
      accepted.push({ ...row, status: 'RESOLVED', method: 'CHOSEN', field_code: field.field_code, field_name: field.field_name, field_unit: field.unit,
        source_unit: unit.source, scale: unit.scale, offset: unit.offset, note: unit.note });
    }
    // 人工选择也会产生新的冲突：必须在写入任何档案/版本之前按最终选择再检查一遍。
    this.markConflicts(input.process_code, accepted);
    const finalBlocked = [...blocked, ...accepted.filter(row => row.status === 'BLOCKED')];
    if (finalBlocked.length > 0) {
      throw new TagListError('TAG_LIST_BLOCKED', finalBlocked.map(row =>
        `第 ${row.row} 行（${row.tag}）：${row.note ?? '对应存在冲突'}`).join('；'));
    }
    // 同一位号只取一行（点表重复且对应相同参数时去重）
    const byTag = new Map<string, TagListRow>();
    for (const row of accepted) if (!byTag.has(normalizeTagKey(row.tag))) byTag.set(normalizeTagKey(row.tag), row);
    if (byTag.size === 0) throw new TagListError('TAG_LIST_EMPTY', '没有可以导入的位号（都不在本工艺里、被拦下或选了不导入）');

    const prefix = `tag-list.${semanticHashRef('tag-list.publish', { actor: actor.userId, input, rows: [...byTag.keys()] })}`;
    return this.database.transaction(() => {
      let profile = this.currentProfile(input.process_code);
      if (!profile) {
        const draft = this.sourceProfiles!.saveDraft({
          idempotency_key: `${prefix}.draft`,
          profile: {
            source_system_code: TAG_LIST_SOURCE_CODE,
            source_system_name: '工厂位号表',
            plant_code: null,
            unit_code: null,
            process_code: input.process_code,
            file_name_regex: TAG_LIST_FILE_REGEX,
            sheet_name: null,
            adapter_kind: 'csv',
            layout: 'wide',
            header_row: 1,
            unit_row: null,
            header_fingerprint_sha256: null,
            default_timezone: 'Asia/Shanghai',
            quality_code_convention: {},
            unit_convention: {},
            applicable_scope: '工厂位号表：按位号为本工艺的报表预先给出对应参数与单位；不认领任何报表文件',
          },
        }, actor);
        profile = this.sourceProfiles!.publish({ idempotency_key: `${prefix}.profile`, profile_id: draft.profile_id, version: draft.version, expected_revision: draft.revision }, actor);
      }
      type Mapping = Pick<SourceMappingView, 'raw_tag' | 'field_code' | 'scale_factor' | 'offset_value' | 'source_unit' | 'target_unit' | 'legacy_mapping_id' | 'authority_rank' | 'substitution_order'>;
      const existing = this.database.prepare(`SELECT raw_tag, field_code, scale_factor, offset_value,
        source_unit, target_unit, legacy_mapping_id, authority_rank, substitution_order FROM source_profile_mappings
        WHERE profile_id=? AND profile_version=? AND mapping_revision=?`)
        .all(profile.profile_id, profile.version, profile.current_mapping_revision) as Mapping[];
      const merged = new Map(existing.map(mapping => [normalizeTagKey(mapping.raw_tag), mapping]));
      for (const [key, row] of byTag) {
        merged.set(key, {
          raw_tag: row.tag,
          field_code: row.field_code as string,
          scale_factor: row.scale,
          offset_value: row.offset,
          source_unit: row.source_unit,
          target_unit: row.field_unit && row.source_unit ? row.field_unit : null,
          legacy_mapping_id: null,
          authority_rank: 1000,
          substitution_order: 0,
        });
      }
      const proposed = [...merged.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, mapping]) => mapping);
      const impact = this.mappingRevisions!.previewRevisionImpact({
        profile_id: profile.profile_id,
        profile_version: profile.version,
        expected_mapping_revision: profile.current_mapping_revision,
        proposed_mappings: proposed,
      });
      const published = this.sourceProfiles!.publishMappingRevision({
        idempotency_key: `tag-list.${semanticHashRef('tag-list.revision', { prefix, revision: profile.current_mapping_revision, proposed })}`,
        profile_id: profile.profile_id,
        profile_version: profile.version,
        process_code: profile.process_code,
        expected_mapping_revision: profile.current_mapping_revision,
        mappings: proposed,
        governance: {
          change_summary: `导入工厂位号表 ${preview.file_name}（本次 ${byTag.size} 个位号，合并后 ${proposed.length} 个）`,
          approval_reason: '实施时导入工厂点表：位号对应按字段编码、描述或实施人员逐行选择确定；单位按点表工程单位与已登记换算，量纲不一致的已拦下。',
          expected_impact_scope_sha256: impact.impact_scope_sha256,
        },
      }, actor);
      return {
        mapping_revision: published.mapping_revision,
        published: byTag.size,
        skipped,
        not_in_process: preview.summary.not_in_process,
        blocked,
      };
    })();
  }
}
