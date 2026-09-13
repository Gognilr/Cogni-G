/**
 * V6.0 G1 · 导入回执 + 聚合级血缘接线（方案 G-01）
 *
 * 一切离线文件导入都必须在 `historian_import_batches` 留一条回执：
 *   文件名 / 文件 SHA-256 / 行数 / 时间范围 / 状态 / 导入人。
 * 回执是文件与库内数据之间的唯一凭证（重复导入靠 file_sha256 UNIQUE 阻断）。
 *
 * 来源声明（source_declared_by / source_declared_at）在此收取并校验：
 * FILE 来源的血缘六项证据（sourceSystem/sha256/locator/importBatchId/declaredBy/declaredAt）
 * 缺一不可，否则 C1 的 recordOrigin 与表级 CHECK 都会阻断落库——故在导入入口先行阻断，
 * 给出人话错误，而不是等写库时报约束冲突。
 *
 * 声明值同时落两处（同一事实的两个视角，非平行真相源）：
 *   · `data_lineage_records.source_declared_by/at`（C1 口径，逐字段血缘证据）
 *   · `historian_import_batches.source_declared_by/at`（v48 迁移补的回执列，批次列表可直读）
 * 回执列由 writeImportReceipt 落库；列缺席的老库（迁移未到位）自动退化为不写该两列，不报错。
 */

import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import { recordOrigin } from './data-provenance-service';
import type { QualityGrade, ValueKind, VerificationStatus } from './industrial-data-point';
import { listImportReceiptConsumers } from './ml-lineage-invalidation-service';

export class ImportReceiptError extends Error {
  readonly errorCode: string;
  constructor(errorCode: string, message: string) {
    super(message);
    this.name = 'ImportReceiptError';
    this.errorCode = errorCode;
  }
}

const db = (database?: Database.Database): Database.Database => database ?? getDatabase();

const hasTable = (d: Database.Database, name: string): boolean =>
  !!d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);

/** 契约来源 → 血缘 sourceSystem（业务系统类型，**永不写网络地址**）。 */
export const LINEAGE_SOURCE_SYSTEM: Record<string, string> = {
  historian_export: 'DCS_FILE_EXPORT',
  lab_report: 'LIMS_FILE_EXPORT',
};

export function lineageSourceSystem(contractSource: string | null | undefined): string {
  const key = String(contractSource ?? '').trim();
  return LINEAGE_SOURCE_SYSTEM[key] || 'FILE_EXPORT';
}

// ── 来源声明 ────────────────────────────────────────────────────────────────

export interface SourceDeclarationInput {
  /** 声明该文件来源的人（谁为这份文件的出处负责） */
  sourceDeclaredBy?: string | null;
  /** 声明时间（ISO）；缺省取当前时间 */
  sourceDeclaredAt?: string | null;
  /** 兜底：导入操作人即默认声明人 */
  operatorName?: string | null;
}

export interface SourceDeclaration {
  declaredBy: string;
  declaredAt: string;
}

/**
 * 收取并规范化来源声明。
 * 声明人缺失（且无导入操作人可兜底）→ 阻断，绝不写"未知"占位（来源不明的数据不得入库）。
 */
export function normalizeSourceDeclaration(input: SourceDeclarationInput): SourceDeclaration {
  const declaredBy = String(input?.sourceDeclaredBy ?? input?.operatorName ?? '').trim();
  if (!declaredBy) {
    throw new ImportReceiptError(
      'SOURCE_DECLARATION_REQUIRED',
      '缺少来源声明人（source_declared_by）：文件来源必须由具名人员声明，来源不明的数据不得入库',
    );
  }
  const rawAt = String(input?.sourceDeclaredAt ?? '').trim();
  let declaredAt = rawAt || new Date().toISOString();
  if (rawAt && isNaN(new Date(rawAt).getTime())) {
    throw new ImportReceiptError('SOURCE_DECLARATION_INVALID', `来源声明时间无法解析：${rawAt}`);
  }
  if (rawAt) declaredAt = new Date(rawAt).toISOString();
  return { declaredBy, declaredAt };
}

// ── 回执 ────────────────────────────────────────────────────────────────────

export interface ImportReceiptInput {
  fileName: string;
  fileSha256: string;
  rowCount: number;
  timeFrom?: string | null;
  timeTo?: string | null;
  status?: string;
  importedBy?: string | null;
  processCode?: string | null;
  templateId?: number | null;
  templateName?: string | null;
  /** 来源声明人；缺省时由 importedBy 兜底（两者皆空即阻断，见 normalizeSourceDeclaration） */
  sourceDeclaredBy?: string | null;
  /** 来源声明时间（ISO）；缺省取当前时间 */
  sourceDeclaredAt?: string | null;
}

export interface ImportReceiptRow {
  batch_id: number;
  file_name: string;
  file_sha256: string;
  row_count: number;
  time_from: string | null;
  time_to: string | null;
  status: string;
  imported_by: string | null;
  imported_at: string;
  source_declared_by?: string | null;
  source_declared_at?: string | null;
}

/** 同文件 SHA-256 的既有回执（重复导入阻断依据）。 */
export function findReceiptBySha(fileSha256: string, database?: Database.Database): ImportReceiptRow | null {
  const row = db(database)
    .prepare('SELECT * FROM historian_import_batches WHERE file_sha256 = ?')
    .get(String(fileSha256)) as ImportReceiptRow | undefined;
  return row ?? null;
}

/** 写导入回执，返回 batch_id。字段缺失即报错（回执不允许留白）。 */
export function writeImportReceipt(input: ImportReceiptInput, database?: Database.Database): number {
  const fileName = String(input?.fileName ?? '').trim();
  const sha = String(input?.fileSha256 ?? '').trim();
  if (!fileName) throw new ImportReceiptError('RECEIPT_INVALID', '导入回执缺少文件名');
  if (!/^[0-9a-f]{64}$/i.test(sha)) throw new ImportReceiptError('RECEIPT_INVALID', '导入回执缺少合法的文件 SHA-256');
  const rowCount = parseInt(String(input?.rowCount ?? 0), 10);
  if (!Number.isInteger(rowCount) || rowCount < 0) throw new ImportReceiptError('RECEIPT_INVALID', '导入回执行数非法');
  const importedBy = input.importedBy == null ? null : String(input.importedBy).trim() || null;
  if (!importedBy) throw new ImportReceiptError('RECEIPT_INVALID', '导入回执缺少导入人');
  // 回执必带来源声明：调用方未显式声明时以导入人兜底，两者皆空则阻断（唯一裁决入口）
  const declaration = normalizeSourceDeclaration({
    sourceDeclaredBy: input.sourceDeclaredBy,
    sourceDeclaredAt: input.sourceDeclaredAt,
    operatorName: importedBy,
  });

  const d = db(database);
  // v48 之前的老库没有声明两列：列缺席时退化为不写（迁移到位后新导入自然带上），
  // 绝不因 schema 落后而让导入整条链路失败。
  const batchColumns = (d.prepare('PRAGMA table_info(historian_import_batches)').all() as Array<{ name: string }>)
    .map(c => c.name);
  const hasDeclCols = batchColumns.includes('source_declared_by');

  // ── V6.7 J14：写出这批数据的血缘来源 ──────────────────────────────────
  //
  // `data_origin` 列的默认值是 `LEGACY_EXISTING`（来源不明的历史遗留）。本函数是
  // **真实导入回执的唯一创建入口**，此前从不写这一列，于是每一批经完整治理链
  // （来源档案 + 表头强指纹 + 已审批映射版本 + 回执 + 文件 SHA256）进来的数据，
  // 都被标成了证据最少的那一类——这是最严重的血缘错误：把最可信的说成最不可信的。
  //
  // 首客验收真机实测：导入 3478 个样本点后，批次与样本的 data_origin 全是
  // LEGACY_EXISTING；全库 7 张带该列且非空的表，**没有一张被正确写过**。
  //
  // 老库没有这一列时退化为不写（与上面 source_declared 两列同一口径）：
  // 绝不因 schema 落后而让导入整条链路失败。
  const hasOriginCol = batchColumns.includes('data_origin');

  const originCol = hasOriginCol ? ', data_origin' : '';
  const originVal = hasOriginCol ? ', ?' : '';
  const originArgs = hasOriginCol ? [IMPORT_DATA_ORIGIN] : [];
  const info = hasDeclCols
    ? d.prepare(`
        INSERT INTO historian_import_batches
          (file_name, file_sha256, row_count, time_from, time_to, status, imported_by, process_code, template_id, template_name,
           source_declared_by, source_declared_at${originCol})
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${originVal})
      `).run(
      fileName, sha, rowCount,
      input.timeFrom ?? null, input.timeTo ?? null,
      input.status ?? 'imported', importedBy,
      input.processCode ?? null,
      input.templateId ?? null,
      input.templateName ?? null,
      declaration.declaredBy, declaration.declaredAt,
      ...originArgs,
    )
    : d.prepare(`
        INSERT INTO historian_import_batches
          (file_name, file_sha256, row_count, time_from, time_to, status, imported_by, process_code, template_id, template_name${originCol})
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?${originVal})
      `).run(
      fileName, sha, rowCount,
      input.timeFrom ?? null, input.timeTo ?? null,
      input.status ?? 'imported', importedBy,
      input.processCode ?? null,
      input.templateId ?? null,
      input.templateName ?? null,
      ...originArgs,
    );
  return Number(info.lastInsertRowid);
}

/**
 * V6.7 J14：真实导入通道的血缘来源标记。
 *
 * 取值域见 `src/renderer/human-labels.js` 的 `dataOrigin` 枚举：
 * `IMPORTED: '导入数据'` 早就定义好了，只是从来没有写入方用过它。
 */
export const IMPORT_DATA_ORIGIN = 'IMPORTED';

// ── 聚合级血缘（全局裁定 4）────────────────────────────────────────────────

export interface AggregateLineageField {
  fieldCode: string;
  /** 该字段在源文件中的位号（血缘 source_tag / locator 用） */
  tag?: string | null;
  /** 该字段本批次的首个采样时间 */
  firstTimestamp?: string | null;
}

export interface AggregateLineageInput {
  batchId: number;
  fileName: string;
  fileSha256: string;
  sourceSystem: string;
  declaredBy: string;
  declaredAt: string;
  fields: AggregateLineageField[];
  valueKind?: ValueKind;
  verificationStatus?: VerificationStatus;
  qualityGrade?: QualityGrade;
  /** I3：来源档案/数据契约的原始质量码，沿用 data_lineage_records.quality_code。 */
  qualityCode?: string | null;
}

export interface AggregateLineageResult {
  /** 实际登记的血缘行数（= 参与登记的 field_code 数，绝不逐点建行） */
  records: number;
  /** 未能登记的字段及原因（显式返回，绝不静默吞掉） */
  skipped: { fieldCode: string; reason: string }[];
}

/**
 * 时序导入的血缘接线：按 **import_batch × field_code 聚合级**登记（全局裁定 4）。
 * 每个 field_code 只调一次 recordOrigin —— 逐点建行是明令禁止的。
 *
 * 逐字段点数不在血缘里另存一份（避免平行真相源，全局裁定 5）：
 * 点数的真相在 historian_samples，批次详情按 field_code 聚合即可查。
 */
export function recordAggregateFileLineage(
  input: AggregateLineageInput,
  database?: Database.Database,
): AggregateLineageResult {
  const d = db(database);
  const skipped: { fieldCode: string; reason: string }[] = [];
  if (!hasTable(d, 'data_lineage_records')) {
    return { records: 0, skipped: input.fields.map(f => ({ fieldCode: f.fieldCode, reason: '本库尚未建 data_lineage_records（血缘迁移未到位）' })) };
  }
  const dictHit = d.prepare('SELECT 1 FROM field_dictionary WHERE field_code = ?');
  let records = 0;
  for (const f of input.fields) {
    const fieldCode = String(f.fieldCode || '').trim();
    if (!fieldCode) { skipped.push({ fieldCode: String(f.fieldCode), reason: 'field_code 为空' }); continue; }
    // 字典外键预检：字典无此码时血缘写入必被 FK 拒绝，提前给人话原因而不是抛约束错
    if (!dictHit.get(fieldCode)) {
      skipped.push({ fieldCode, reason: '字段字典中不存在该 field_code，血缘无法挂靠（请先在字典登记）' });
      continue;
    }
    try {
      recordOrigin({
        dataClass: 'TIMESERIES',
        fieldCode,
        importBatchId: input.batchId,
        valueKind: input.valueKind ?? 'OBSERVED',
        acquisitionSource: 'FILE',
        verificationStatus: input.verificationStatus ?? 'UNVERIFIED',
        qualityGrade: input.qualityGrade ?? 'B',
        qualityCode: input.qualityCode ?? null,
        sourceSystem: input.sourceSystem,
        sourceTag: f.tag ?? null,
        sourceFileSha256: input.fileSha256,
        sourceLocator: `${input.fileName}#${f.tag ?? fieldCode}`,
        sourceDeclaredBy: input.declaredBy,
        sourceDeclaredAt: input.declaredAt,
        timestamp: f.firstTimestamp ?? null,
      }, d);
      records++;
    } catch (e) {
      skipped.push({ fieldCode, reason: (e as Error).message });
    }
  }
  return { records, skipped };
}

/** 某导入批次的聚合级血缘行 id 列表。 */
export function listBatchLineageIds(batchId: number, database?: Database.Database): string[] {
  const d = db(database);
  if (!hasTable(d, 'data_lineage_records')) return [];
  return (d.prepare('SELECT id FROM data_lineage_records WHERE import_batch_id = ?').all(batchId) as { id: string }[])
    .map(r => r.id);
}

/**
 * 删除批次前清理其血缘：已被任务/经济/模型消费过的批次**禁止删除**
 * （删了就断链，事实链不可修复）。未被消费时删除血缘行以满足外键。
 */
export function purgeBatchLineage(batchId: number, database?: Database.Database): number {
  const d = db(database);
  const ids = listBatchLineageIds(batchId, d);
  const consumers = listImportReceiptConsumers(batchId, d);
  if (consumers.length > 0) {
    const details = consumers.slice(0, 20)
      .map(item => `${item.consumer_type}:${item.consumer_id}${item.purpose ? `（${item.purpose}）` : ''}`)
      .join('、');
    const more = consumers.length > 20 ? `，另有 ${consumers.length - 20} 个` : '';
    throw new ImportReceiptError(
      'BATCH_LINEAGE_CONSUMED',
      `文件导入回执 #${batchId} 已被 ${consumers.length} 个有效下游消费：${details}${more}；删除会断开事实链，请先撤销或重建这些消费对象`,
    );
  }
  if (ids.length === 0) return 0;
  if (hasTable(d, 'data_transformations')) {
    const placeholders = ids.map(() => '?').join(',');
    const trans = d.prepare(
      `SELECT COUNT(*) AS n FROM data_transformations WHERE input_lineage_id IN (${placeholders}) OR output_lineage_id IN (${placeholders})`,
    ).get(...ids, ...ids) as { n: number };
    if (trans && trans.n > 0) {
      throw new ImportReceiptError(
        'BATCH_LINEAGE_CONSUMED',
        `批次 #${batchId} 的数据已参与 ${trans.n} 次变换，删除会断开事实链；请先撤变换记录`,
      );
    }
  }
  return d.prepare('DELETE FROM data_lineage_records WHERE import_batch_id = ?').run(batchId).changes;
}
