/**
 * V6.8 S3-5：化验文件进入「三步导入」（复审 F5 后半）。
 *
 * 与时序文件走同一套 B3 口径：
 *  · 第一次见到的化验项目由操作员在服务端给出的候选里点选（字段编码、换算公式一律由主进程生成与核验，
 *    渲染层既不能新建字段定义，也不能传字段编码）；
 *  · 确认后写进「来源档案 + 映射版本」，同格式文件再来时零询问、可撤销（撤销后受影响回执 / 任务被标记）；
 *  · 导入时服务端**自己重新解析文件并重建计划**——渲染层只给文件与工艺，不给映射。
 *
 * 化验文件的「待映射列」是数据行里的化验项目名而不是表头，所以计划入参带 raw_tag_origin='cell_value'
 * （仅 lims 适配器允许），表头指纹仍取完整表头，与 LimsImportService 的来源档案匹配同一口径。
 * 写库复用 LimsImportService（逐值 LAB_RESULT 血缘、重复文件 / 同字段同时刻冲突守卫原样生效）。
 */
import * as path from 'path';
import { duplicateImportPreview, type DuplicateImportPreview } from './duplicate-import-preview';
import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';
import { MappingRevisionRepository } from '../repositories/mapping-revision-repository';
import type { AutomaticMappingPlan } from '../shared/types/automatic-mapping';
import type { MappingRevisionAuditEvent } from '../shared/types/mapping-revision';
import {
  AutomaticMappingDecisionService,
  AutomaticMappingError,
} from './automatic-mapping-decision-service';
import {
  limsFileAdapter,
  type IndustrialValueCategory,
  type LabItemMapping,
  type LimsMappedResult,
  type LimsTableFormat,
} from './file-adapters';
import { limsImportService, LimsImportError, type LimsImportResult, type LimsImportInput } from './lims-import-service';
import { MappingRevisionService } from './mapping-revision-service';
import {
  OperatorMappingConfirmationError,
  OperatorMappingConfirmationService,
  type ConfirmOperatorMappingsInput,
} from './operator-mapping-confirmation-service';
import { SourceProfileService, type SourceProfileActor, type SourceProfileAuditEvent } from './source-profile-service';

export interface LimsOperatorPreview {
  duplicate?: DuplicateImportPreview;
  fileName: string;
  fileSha256: string;
  adapterKind: 'lims';
  /** B1-5：自动识别的化验表形态（lims-long / lims-wide） */
  limsFormat?: LimsTableFormat;
  headerRowIndex: number;
  sheetName: null;
  /** 给操作员看的文件概况（人话计数，不含内部标识） */
  summary: {
    recordCount: number;
    itemCount: number;
    sampleCount: number;
    timeRange: { from: string | null; to: string | null };
    /** B1-5 / B2-3：保留的原值缺失与工业特殊值/半定量标记数（不静默转 0） */
    missingMarkerCount?: number;
    /** B2-3：按工业五类特殊值大类汇总的计数（未检出/检出限、坏点、超量程、带不确定度、百分比） */
    specialValueCounts?: Partial<Record<IndustrialValueCategory, number>>;
    /** B1-5：宽表缺方法号/审核状态降级记为 UNVERIFIED 的记录数 */
    degradedRecordCount?: number;
  };
  warnings: string[];
  /** 与时序预览同形，面板可复用同一套「识别摘要 / 逐项确认」渲染 */
  automaticMapping: {
    status: 'READY' | 'BLOCKED';
    layout: 'table';
    plan: AutomaticMappingPlan | null;
    blockReason: string | null;
    errorCode: string | null;
  };
}

interface ItemGroup {
  /** 同一化验项目的所有原文写法（NFKC + 大小写归一后相同的归为一组） */
  names: string[];
  unit: string | null;
  samples: number[];
}

function normalizeItem(name: string): string {
  return String(name).normalize('NFKC').trim().toUpperCase();
}

function groupItems(rows: LimsMappedResult['unmapped']): Map<string, ItemGroup> {
  const groups = new Map<string, ItemGroup>();
  for (const row of rows) {
    const key = normalizeItem(row.itemName);
    const group = groups.get(key) ?? { names: [], unit: null, samples: [] };
    if (!group.names.includes(row.itemName)) group.names.push(row.itemName);
    if (group.unit === null) group.unit = row.unit;
    if (group.samples.length < 8) group.samples.push(row.value);
    groups.set(key, group);
  }
  return groups;
}

function blocked(base: Omit<LimsOperatorPreview, 'automaticMapping'>, reason: string, errorCode: string): LimsOperatorPreview {
  return {
    ...base,
    automaticMapping: { status: 'BLOCKED', layout: 'table', plan: null, blockReason: reason, errorCode },
  };
}

function revisionService(db: Database.Database): MappingRevisionService {
  return new MappingRevisionService(new MappingRevisionRepository(db), {
    write(event: MappingRevisionAuditEvent): void {
      auditRepository.writeAuditLog({
        action_code: event.actionCode,
        action_target_type: event.targetType,
        action_target_uuid: event.targetId,
        operator_name: event.actor.operatorName,
        detail_json: JSON.stringify(event.detail),
      });
    },
  });
}

export class LimsOperatorImportService {
  /** 解析文件、生成「化验项目 → 字段」的逐项决策计划（只读，不写库）。 */
  async preview(filePath: string, processCode: string, db: Database.Database = getDatabase()): Promise<LimsOperatorPreview> {
    const parsed = await limsFileAdapter.parseLocalFile(filePath);
    const validation = limsFileAdapter.validateSchema(parsed);
    const probe = validation.ok ? limsFileAdapter.mapFields(parsed, new Map(), { validation }) : null;
    const base: Omit<LimsOperatorPreview, 'automaticMapping'> = {
      fileName: path.basename(filePath),
      fileSha256: parsed.sha256,
      adapterKind: 'lims',
      limsFormat: validation.format,
      headerRowIndex: parsed.headerRowIndex,
      sheetName: null,
      summary: {
        recordCount: probe ? probe.unmapped.length : 0,
        itemCount: probe ? probe.unmappedItemCounts.length : 0,
        sampleCount: probe ? new Set(probe.unmapped.map(row => row.sampleNo)).size : 0,
        timeRange: probe
          ? probe.unmapped.reduce((range, row) => ({
            from: range.from === null || row.sampledAt < range.from ? row.sampledAt : range.from,
            to: range.to === null || row.sampledAt > range.to ? row.sampledAt : range.to,
          }), { from: null as string | null, to: null as string | null })
          : { from: null, to: null },
        ...(probe && (validation.format === 'lims-wide' || probe.missingMarkers.length > 0) ? {
          missingMarkerCount: probe.missingMarkers.length,
        } : {}),
        ...(probe?.specialValueCounts && Object.keys(probe.specialValueCounts).length > 0 ? {
          specialValueCounts: probe.specialValueCounts,
        } : {}),
        ...(probe && validation.format === 'lims-wide' ? {
          degradedRecordCount: probe.degradedRecords,
        } : {}),
      },
      warnings: [...validation.warnings],
    };
    const code = String(processCode ?? '').trim();
    if (!code) return blocked(base, '请选择本次文件所属工艺', 'AUTOMAP_PREVIEW_UNSAFE');
    const duplicate = duplicateImportPreview(db, parsed.sha256, code);
    if (duplicate) return { ...base, duplicate, automaticMapping: { status: 'READY', layout:'table', plan:null, blockReason:null, errorCode:null } };
    if (!validation.ok || !probe) return blocked(base, validation.errors.join('；'), 'LIMS_SCHEMA_INVALID');
    if (validation.format === 'lims-wide') {
      base.warnings = [...base.warnings,
        `已自动识别为化验宽表（lims-wide）并逆透视展开为 ${probe.unmapped.length} 条记录（${probe.unmappedItemCounts.length} 个指标）`];
      if (probe.degradedRecords > 0) {
        base.warnings = [...base.warnings,
          `有 ${probe.degradedRecords} 条记录缺少方法号或审核状态，已按 UNVERIFIED 降级保留`];
      }
    }
    if (probe.missingMarkers.length > 0) {
      const catText: string[] = [];
      const sc = probe.specialValueCounts ?? {};
      if (sc.below_lod) catText.push(`未检出/检出限 ${sc.below_lod} 处`);
      if (sc.sensor_fault) catText.push(`传感器/采集坏点 ${sc.sensor_fault} 处`);
      if (sc.out_of_range) catText.push(`超量程 ${sc.out_of_range} 处`);
      if (sc.uncertain_reading) catText.push(`带不确定度读数 ${sc.uncertain_reading} 处`);
      if (sc.percent) catText.push(`百分比量纲值 ${sc.percent} 处`);
      const detailText = catText.length > 0 ? `（含${catText.join('、')}）` : '（如 <LOD、ND、空值）';
      base.warnings = [...base.warnings,
        `保留了 ${probe.missingMarkers.length} 处空值或工业特殊值/半定量标记${detailText}，不会静默转成 0 或作为精确读数入库`];
    }
    // V6.9 R40：无效 / 信息不全的记录不再整份阻断，预览里如实告知「这些不会导入」，其余照常确认与导入。
    if (probe.badRows > 0 || probe.incompleteRecords > 0) {
      base.warnings = [...base.warnings,
        `文件里有 ${probe.badRows} 条无法解析、${probe.incompleteRecords} 条信息不全（缺化验完成时间、审核状态或检测方法）的记录，这些记录不会导入，其余记录照常导入`];
    }
    if (probe.unmapped.length === 0) return blocked(base, '未得到可导入的化验记录', 'LIMS_NO_RECORDS');
    const mixed = probe.mixedUnitItems[0];
    if (mixed) return blocked(base, `化验项目「${mixed.itemName}」含多个来源单位（${mixed.units.join('、')}），请按来源单位拆成不同文件后导入`, 'LIMS_ITEM_MIXED_UNITS');
    const emptyHeader = parsed.header.findIndex(header => !String(header).trim());
    if (emptyHeader >= 0) return blocked(base, `第 ${emptyHeader + 1} 列表头为空，请先修正源文件`, 'AUTOMAP_PREVIEW_UNSAFE');

    const groups = groupItems(probe.unmapped);
    const columns = [...groups.values()].map(group => ({
      raw_tag: group.names[0],
      source_unit: group.unit,
      sample_values: group.samples,
    }));
    try {
      const plan = new AutomaticMappingDecisionService(db).buildPlan({
        file_name: parsed.fileName,
        process_code: code,
        adapter_kind: 'lims',
        layout: 'table',
        sheet_name: null,
        header_row: parsed.headerRowIndex + 1,
        raw_tag_origin: 'cell_value',
        headers: [...parsed.header],
        columns,
      }, { operatorConfirmation: true });
      return { ...base, automaticMapping: { status: 'READY', layout: 'table', plan, blockReason: null, errorCode: null } };
    } catch (error) {
      if (error instanceof AutomaticMappingError) return blocked(base, error.message, error.errorCode);
      return blocked(base, (error as Error).message || '自动映射服务不可用', 'AUTOMAP_PREVIEW_FAILED');
    }
  }

  /** 操作员逐项确认：字段 / 单位 / 换算全部由服务端候选与已登记单位表生成，渲染层不传字段编码。 */
  async confirmMappings(
    input: ConfirmOperatorMappingsInput,
    actor: SourceProfileActor,
    db: Database.Database = getDatabase(),
  ): Promise<{ mapping_revision: number; confirmed_columns: number; reused_columns: number; ignored_columns: number; preview: LimsOperatorPreview }> {
    const preview = await this.preview(input.file_path, input.process_code, db);
    const automatic = preview.automaticMapping;
    if (!automatic.plan || automatic.status !== 'READY') {
      throw new OperatorMappingConfirmationError(automatic.errorCode || 'OPERATOR_MAPPING_PREVIEW_BLOCKED', automatic.blockReason || '本次文件无法生成安全的映射确认计划。');
    }
    const revisionRepository = new MappingRevisionRepository(db);
    const profiles = new SourceProfileService(db, {
      write(event: SourceProfileAuditEvent): void {
        auditRepository.writeAuditLog({
          action_code: event.actionCode,
          action_target_type: event.targetType,
          action_target_uuid: event.targetId,
          operator_name: event.actor.operatorName,
          detail_json: JSON.stringify(event.detail),
        });
      },
    }, revisionRepository);
    const confirmation = new OperatorMappingConfirmationService(db, profiles, revisionService(db));
    const result = confirmation.confirm(input, automatic.plan, {
      fileName: preview.fileName,
      processCode: input.process_code,
      adapterKind: 'lims',
      layout: 'table',
      headerRow: preview.headerRowIndex + 1,
      sheetName: null,
    }, actor);
    return { ...result, preview: await this.preview(input.file_path, input.process_code, db) };
  }

  /**
   * 导入：服务端重新生成计划；仍有待确认 / 已阻断项即拒绝（渲染层不能绕过确认步）。
   * 回执、样本、逐值血缘与「映射版本冻结」同一事务提交，冻结的就是驱动本次导入的那份计划。
   */
  async importFile(input: {
    filePath: string;
    processCode: string;
    operatorName: string;
    operatorUserId?: number;
    operatorEvidence?: LimsImportInput['operatorEvidence'];
    sourceDeclaredAt?: string | null;
  }, db: Database.Database = getDatabase()): Promise<LimsImportResult> {
    const preview = await this.preview(input.filePath, input.processCode, db);
    input.operatorEvidence?.assertCurrent();
    if (input.operatorEvidence && input.operatorEvidence.expectedFileSha256 !== preview.fileSha256) {
      throw new LimsImportError('LIMS_FILE_CHANGED', '预览后化验文件已变化，请重新预览确认');
    }
    if (preview.duplicate) throw Object.assign(new LimsImportError('LIMS_FILE_ALREADY_IMPORTED', '该化验文件已导入过'), {
      duplicateBatchId:preview.duplicate.batchId, duplicateImportedAt:preview.duplicate.importedAt,
    });
    const automatic = preview.automaticMapping;
    const plan = automatic.plan;
    if (!plan || automatic.status !== 'READY') {
      throw new LimsImportError(automatic.errorCode || 'LIMS_OPERATOR_PREVIEW_BLOCKED', automatic.blockReason || '本次文件无法自动处理');
    }
    if (plan.summary.blocked > 0 || plan.summary.needs_confirmation > 0) {
      throw new LimsImportError('LIMS_OPERATOR_MAPPING_PENDING', '仍有化验项目没有完成确认，请先在第二步逐项确认后再导入');
    }
    const parsed = await limsFileAdapter.parseLocalFile(input.filePath);
    input.operatorEvidence?.assertCurrent();
    if (parsed.sha256 !== preview.fileSha256) throw new LimsImportError('LIMS_FILE_CHANGED', '预览后化验文件已变化，请重新预览确认');
    const validation = limsFileAdapter.validateSchema(parsed);
    const groups = groupItems(limsFileAdapter.mapFields(parsed, new Map(), { validation }).unmapped);
    const mappings: Record<string, LabItemMapping> = {};
    const ignoredItems: string[] = [];
    for (const decision of plan.decisions) {
      const group = groups.get(normalizeItem(decision.raw_tag));
      const names = group ? group.names : [decision.raw_tag];
      if (decision.disposition === 'AUTO_APPLY' && decision.applied_mapping) {
        const applied = decision.applied_mapping;
        for (const name of names) {
          mappings[name] = { field_code: applied.field_code, scale: applied.scale_factor, offset: applied.offset_value };
        }
      } else if (decision.disposition === 'IGNORED') {
        ignoredItems.push(...names);
      }
    }
    return limsImportService.importFile({
      filePath: input.filePath,
      expectedFileSha256: preview.fileSha256,
      mappings,
      operatorName: input.operatorName,
      sourceDeclaredAt: input.sourceDeclaredAt,
      operatorUserId: input.operatorUserId,
      operatorEvidence: input.operatorEvidence,
      processCode: input.processCode,
      ignoredItems,
      onCommitted: (batchId: number) => {
        revisionService(db).freezeImportReceipt({
          idempotency_key: `import-batch-${preview.fileSha256}`,
          mapping_scope: 'SCOPED',
          batch_id: batchId,
          mapping_plan: plan,
        }, { userId: Number.isInteger(input.operatorUserId) && (input.operatorUserId as number) > 0 ? (input.operatorUserId as number) : null, operatorName: input.operatorName });
        db.prepare(`INSERT INTO historian_receipt_bindings(batch_id,profile_id,profile_version,mapping_revision,reason,actor_name,created_at)
          VALUES(?,?,?,?,'IMPORT',?,?)`).run(batchId, plan.source_profile?.profile_id ?? null, plan.source_profile?.version ?? null,
            plan.source_profile?.current_mapping_revision ?? null, input.operatorName, new Date().toISOString());
      },
    });
  }
}

export const limsOperatorImportService = new LimsOperatorImportService();
