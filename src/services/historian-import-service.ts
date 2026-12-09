import { PairingReadBudget } from './pairing-read-budget';
import { historianReadingKey } from './historian-reading-identity';
import { createAuthorizedHistorianReader } from './authorized-historian-reader';
import { collectLongTableEvidence } from './file-adapters/long-table-evidence';
/**
 * P0-B1：历史数据离线文件导入网关（核心能力提升总体开发方案 · 全方案性价比之王）
 *
 * 职责链：DCS 历史站人工导出的 CSV/Excel（U 盘摆渡）
 *   → 文件解析（宽表/长表两种布局）
 *   → 位号映射（historian_tag_mappings，含线性单位换算）
 *   → 批量入库（historian_samples，UNIQUE 幂等去重；SHA256 防同文件重复导入）
 *   → 稳态窗识别（MAD 尺度化滑窗线性回归，量纲无关判据）
 *   → 候选确认（生成 ML 训练样本 / 生成 draft 任务）
 *
 * 设计约束：
 * - 单文件上限 50 万数据行（超出阻断报错，提示分文件导出）
 * - 批量写入按 1 万行一批事务，避免单一巨事务锁库
 * - 未映射位号的行存入 historian_unmapped_rows（不静默丢弃），补录映射后可
 *   "仅重跑映射"二次入库（同文件 SHA 重导被 UNIQUE 阻断的替代通道）
 * - 时间戳统一规范化为本地 ISO（YYYY-MM-DDTHH:mm:ss，不做时区换算——DCS 导出
 *   即本地时间，全链路同一规范化路径保证可比性）
 */

import { isCorrectedWindow } from './rebind-downstream';
import { effectiveValidationForSamples, validationReceiptFields, type EffectiveValidation } from './ml-validation-policy';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { Worker } from 'worker_threads';
import { semanticHashRef } from '../shared/contracts/canonical-hash';
import * as os from 'os';
import Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import { createDemoHistorianReader, createProcessHistorianReader, type HistorianReader } from './authorized-historian-reader';
import { assertDemoSeedAllowed } from './runtime-mode-service';
import { WINDOW_FEATURE_SCHEMA_CURRENT_HASH, WINDOW_FEATURE_SCHEMA_VERSION } from '../shared/ml/window-feature-schema';
import { splitTrainingSchemaColumns } from './training-schema-columns';
import { SteadyWindowSampleIndex, type LabelFeatureAggregation } from './label-window-feature-service';
import { makeLogger } from '../main/logger';
import { duplicateImportPreview, type DuplicateImportPreview } from './duplicate-import-preview';
import { mlBridgeService } from './ml-bridge-service';
import { graphRepository } from '../repositories/graph-repository';
import { batchTraceService } from './batch-trace-service';
import { validateIndustrialDataContract, type IndustrialDataContract, type IndustrialDataContractInput } from './industrial-data-contract-service';
import type { ServiceMessageItem } from './service-messages';
import {
  isSteadySeries, isSteadySeriesDensityInvariant, steadyChangeTimesByField, segmentOperatingRegimes, regimeIndexAt,
  CR_LAMBDA1, CR_LAMBDA2, CR_LAMBDA3, CR_R_CRITICAL,
  MIN_STEADY_SERIES_POINTS,
  STEADY_METHOD_ID, SEGMENT_METHOD_ID, LEGACY_METHOD_ID, STEADY_META_KEY,
  type OperatingRegime, type SteadyWindowMeta,
} from './steady-state-detector';
// V6.0 G1：文件解析五签名唯一入口（CSV/Excel/JSON 三适配器），本服务不再自建解析路径
import {
  resolveAdapter,
  FileAdapterError,
  type FileAdapterKind,
  type MappedSample,
  type ParsedFile,
  type TagMappingEntry,
  type UnmappedSampleRow,
} from './file-adapters';
import { formatLocalIso, normalizeTimestamp, parseCsvLine, IMPORT_BUDGET, type DateOrder } from './file-adapters/shared';
import {
  describeRecipe,
  recipeProblem,
  sniffTimeSeriesRecipe,
  type TimeSeriesRecipe,
} from './file-adapters/read-recipe';
import { settingsRepository } from '../repositories/settings-repository';
import {
  findReceiptBySha,
  lineageSourceSystem,
  normalizeSourceDeclaration,
  purgeBatchLineage,
  recordAggregateFileLineage,
  writeImportReceipt,
} from './import-receipt-service';
import {
  AutomaticMappingDecisionService,
  AutomaticMappingError,
} from './automatic-mapping-decision-service';
import {
  bindingFromFrozenPlan,
  bindingFromLegacyMap,
  deriveReceiptFields,
  removeReceiptContribution,
  writeRawColumn,
} from './historian-raw-layer';
import {
  recordWindowAggregateLineage,
  type WindowAggregateFactInput,
  type WindowAggregateLineageResult,
} from './window-aggregate-lineage-service';
import {
  openGatedTrainingRun,
  freezeTrainingCandidate,
  startTrainingRun,
  finishTrainingRun,
  datasetValidationReceipt,
  registrableMetrics,
  assessableEntitiesForFeatureKeys,
  mergeTrainingDataOrigins,
} from './formal-training-run-service';
import { approveTrainingCandidateWithAudit } from './training-admission-service';
import {
  findContainingProductionBatch,
  linkSteadyWindowToProductionBatch,
  type SteadyWindowLinkResult,
} from './steady-window-batch-link-service';
import { assessQuality, loadFieldMeta, persistAssessment } from './data-quality-gate-service';
import type { AutomaticMappingPlan } from '../shared/types/automatic-mapping';
// V6.1 B8：正式导入路径的映射版本冻结（接线；服务本身不在本文件重写）
import { MappingRevisionRepository } from '../repositories/mapping-revision-repository';
import {
  MappingRevisionService,
  MappingRevisionServiceError,
  validateAutomaticMappingPlan,
} from './mapping-revision-service';
import type { MappingReceiptFreezeActor, MappingRevisionAuditSink } from '../shared/types/mapping-revision';
import { auditRepository } from '../repositories/audit-repository';
import { resolveImportDataGroup, resolveImportDataGroupCooperatively, type ImportDataGroup } from './import-data-group-service';
import {
  streamHistorianFile,
  type HistorianStreamMetadata,
  type HistorianStreamResult,
} from './historian-stream-ingestion-service';
import { SteadyAlignmentService, STEADY_ALIGNMENT_CONTRACT } from './steady-alignment-service';
import { isProductionMode } from './runtime-mode-service';
import { TaskLayerPlacement, lookupFieldBinding, layerForBinding, type BoundInfo } from './task-layer-placement';

const log = makeLogger('HistorianImport');

function readHistorianProcessPages(
  reader: HistorianReader,
  options: { start?: string; end?: string; pageSize?: number; order?: 'asc' | 'desc'; fieldCode?: string },
): ReturnType<HistorianReader['readProcessWindow']>['points'][number][] {
  const points: ReturnType<HistorianReader['readProcessWindow']>['points'][number][] = [];
  let cursor: string | undefined;
  do {
    const request = { ...options, pageSize: options.pageSize ?? 10_000, ...(cursor ? { cursor } : {}) };
    const page = options.fieldCode
      ? reader.readFieldSeries({ ...request, fieldCode: options.fieldCode })
      : reader.readProcessWindow(request);
    points.push(...page.points);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return points;
}

function* iterateHistorianReceiptPages(
  reader: HistorianReader, batchId: number,
  options: { start?: string; end?: string; pageSize?: number; order?: 'asc' | 'desc' } = {},
): Generator<ReturnType<HistorianReader['readProcessWindow']>['points'][number]> {
  let cursor: string | undefined;
  do {
    const page = reader.readReceiptContribution({ ...options, pageSize: options.pageSize ?? 1000, batchId,
      ...(cursor ? { cursor } : {}) });
    yield* page.points;
    if(page.hasMore&&!page.nextCursor)throw new Error('HISTORIAN_RECEIPT_CURSOR_MISSING');
    cursor=page.hasMore ? page.nextCursor ?? undefined : undefined;
  } while(cursor);
}
function readHistorianReceiptPages(
  reader: HistorianReader, batchId: number,
  options: { start?: string; end?: string; pageSize?: number; order?: 'asc' | 'desc' } = {},
): ReturnType<HistorianReader['readProcessWindow']>['points'][number][] {
  return [...iterateHistorianReceiptPages(reader,batchId,options)];
}

// 历史调用点/测试沿用本模块导出的两个纯工具，实现已迁至 file-adapters/shared（唯一实现）
export { normalizeTimestamp, parseCsvLine };

// ── 类型 ─────────────────────────────────────────────────────────────────────

export type HistorianLayout = 'wide' | 'long';
export type HistorianAutomaticMappingLayout = HistorianLayout | 'table';

/**
 * 自动映射只接受用于收窄已审批来源档案的上下文。
 * 文件指纹、表头、待映射列、样例值和 profile 身份均不属于调用方输入。
 */
export interface HistorianAutomaticMappingPreviewOptions {
  processCode: string;
  layout?: HistorianAutomaticMappingLayout;
  sourceSystemCode?: string;
  plantCode?: string | null;
  unitCode?: string | null;
  /** B3：启用操作员逐列确认候选；默认路径保持原 fail-closed 语义。 */
  operatorConfirmation?: boolean;
}

export interface HistorianPreviewOptions {
  adapterKind?: FileAdapterKind;
  sheet?: string | number;
  automaticMapping?: HistorianAutomaticMappingPreviewOptions;
  /** V6.9 I1 / R37：年份在后的日期有歧义时操作员选的日月顺序。 */
  dateOrder?: DateOrder | null;
}

/** V6.9 I1：预览透给界面的读法（与正式导入同一判定）。 */
export interface PreviewReadRecipe extends TimeSeriesRecipe {
  encoding: 'utf8' | 'gbk' | null;
  /** 一行人话摘要，如「GBK 编码 · 第 3 行是位号 · 第 4 行是单位 · 第一行时间 …」。 */
  summary: string;
  /** 会拦下正式导入的读法问题（认不出的时间写法、未选的日月顺序）；null = 可以导入。 */
  problem: { code: string; message: string } | null;
}

/** 来源档案记住的日月顺序（R37）：随档案版本存放在系统设置表，键不含任何文件内容。 */
function dateOrderSettingKey(profileId: string, version: number): string {
  return `historian.read_recipe.date_order.${profileId}@${version}`;
}

export function rememberedDateOrder(profile: { profile_id: string; version: number } | null | undefined): DateOrder | null {
  if (!profile) return null;
  const value = settingsRepository.get(dateOrderSettingKey(profile.profile_id, profile.version));
  return value === 'DMY' || value === 'MDY' ? value : null;
}

export interface HistorianAutomaticMappingPreviewResult {
  status: 'READY' | 'BLOCKED';
  layout: HistorianAutomaticMappingLayout;
  plan: AutomaticMappingPlan | null;
  blockReason: string | null;
  errorCode: string | null;
}

export interface PreviewResult {
  rows: (string | number | null)[][];     // 前 50 行原始数据（含表头）
  columnCount: number;
  inferredLayout: HistorianLayout;
  totalRowsHint: number | null;           // xlsx/json 可知总行数；csv 截断读取时为 null
  // ── V6.0 G1 追加（可选，旧调用方忽略即可）──
  adapterKind?: FileAdapterKind;          // 命中的适配器：csv/excel/json
  header?: string[];                      // 表头文本
  headerRowIndex?: number;                // 表头行下标（Excel 交接模板有前置说明行）
  sheetName?: string | null;              // Excel 实际读取的 sheet
  fileSha256?: string;                    // 文件指纹（预览即可见，与导入回执同源）
  /** V6.1 B7：仅在调用方提供受控 process/source 选择上下文时返回。 */
  automaticMapping?: HistorianAutomaticMappingPreviewResult;
  duplicate?: DuplicateImportPreview;
  /**
   * V6.7 J15：本次实际采用的文本编码；`null` 表示非文本适配器（xlsx 自带编码）。
   * 必须一路透到界面——换了编码不告诉人，和悄悄改了个单位是同一类危险。
   */
  encoding?: 'utf8' | 'gbk' | null;
  /** V6.7 J15：两种编码都解不干净，界面须提示另存为 UTF-8。 */
  encodingLossy?: boolean;
  /** V6.9 I1：本次读法（与正式导入同一判定）。 */
  readRecipe?: PreviewReadRecipe;
  /** V6.9 F6：Excel 工作簿里全部工作表名（多于一张时界面让人选）。 */
  sheetNames?: string[];
}

export interface ImportOptions {
  filePath: string;
  layout: HistorianLayout;
  /** R4：IPC 操作员路径显式提交已授权工艺；服务层仍从实际字段独立派生回执 process_code。 */
  processCode?: string;
  operatorName?: string;
  /** IPC 边界必须提供；服务直调的历史测试可使用受控适配器默认值。 */
  dataContract?: IndustrialDataContractInput;
  /** V6.0 G1 来源声明：谁为这份文件的出处负责（缺省取导入操作人，两者皆空则阻断）。 */
  sourceDeclaredBy?: string | null;
  /** V6.0 G1 来源声明时间（ISO，缺省为当前时间）。 */
  sourceDeclaredAt?: string | null;
  /** 强制指定适配器（默认按扩展名解析）。 */
  adapterKind?: FileAdapterKind;
  /** Excel 专用：工作表名或序号。 */
  sheet?: string | number;
  /** V6.9 I1 / R37：年份在后的日期有歧义时操作员选的日月顺序；缺省时按来源档案记住的选择。 */
  dateOrder?: DateOrder | null;
  /**
   * V6.1 B8：本次导入实际采纳的自动映射计划——取自同一份文件此前
   * `previewFile(..., { automaticMapping })` 返回的 `plan`（status === 'READY'）原样提交。
   * 不得在导入时重新生成：冻结的映射版本事实必须与用户审阅过的计划完全一致。
   * 提供时：① AUTO_APPLY 决策直接驱动本次样本的位号映射（替代旧 historian_tag_mappings）；
   * ② 导入成功后在同一事务内调用 mappingRevisionService.freezeImportReceipt() 冻结回执。
   */
  mappingPlan?: AutomaticMappingPlan | null;
  /** V6.1 B8：冻结回执的操作者数据库主键。IPC 边界一律从当前登录用户注入；
   *  服务层直连调用（脚本、回归、离线工具）无登录态时留空，回执记 operator_user_id=null，
   *  身份底线由 NOT NULL 的 operator_name 承担（v61 已把该列放开为可空）。 */
  operatorUserId?: number;
  /** B5：长导入进度只报告计数，不跨边界暴露原始样本。 */
  onProgress?: (progress: HistorianImportProgress) => void;
  /** B5：取消仅在最终原子提交前生效；取消后 staging 会清理且不产生可见回执。 */
  signal?: AbortSignal;
}

export interface HistorianImportProgress {
  phase: 'parsing' | 'mapping' | 'writing' | 'committing';
  processedRows: number;
  totalRows: number;
  badRows: number;
  duplicateSamples: number;
  conflictSamples: number;
  cancellable: boolean;
}

export interface ImportReport {
  /** V6.9 I1：正式导入实际采用的读法（与预览对照）。 */
  readRecipe?: TimeSeriesRecipe & { encoding: 'utf8' | 'gbk' | null };
  batchId: number;
  totalDataRows: number;     // 文件中的数据行数（不含表头）
  insertedSamples: number;   // 新建 canonical observation 的样本点数
  duplicateSamples: number;  // 同键同值复用（追加来源）的样本点数
  conflictSamples: number;   // M7：同键异值进入冲突队列的样本点数（人工裁决，不静默吞）
  collapsedSamples: number;  // 同位号列同一秒保留文件末值，合并的原值数
  unmappedTags: { tag: string; count: number }[];
  unmappedRowsStored: number;
  badRows: number;           // 时间戳/数值解析失败的行（计数不静默丢弃）
  badRowExamples: string[];  // 最多 20 条失败行示例
  timeFrom: string | null;
  timeTo: string | null;
  // P2-02：数据质量评分（0-1）= 位号映射覆盖率 × 行解析有效率，附分量供前端展开。
  qualityScore: number;
  qualityBreakdown: { mappingCoverage: number; rowValidity: number };
  dataContract: IndustrialDataContract;
  // ── V6.0 G1 追加 ──
  adapterKind: FileAdapterKind;       // 本次使用的文件适配器
  fileSha256: string;                 // 回执中的文件指纹
  sourceDeclaredBy: string;           // 来源声明人
  sourceDeclaredAt: string;           // 来源声明时间（ISO）
  lineageRecords: number;             // 聚合级血缘行数（= 字段数，绝不逐点建行）
  lineageSkipped: { fieldCode: string; reason: string }[]; // 未登记血缘的字段与原因（不静默）
  // ── V6.1 B8 追加：映射版本冻结事实（v60 起每次导入都真实落一条冻结记录，不再有
  //    "声明但不落库"的降级路径；schema 缺失现在是阻断式真故障，不是静默降级）──
  mappingFreeze: {
    /** v60 后恒为 true——冻结失败会使整个导入事务回滚并抛错，不会以 frozen:false 的形式返回。 */
    frozen: true;
    /** 本次冻结的作用域：SCOPED=有已发布 source profile + 映射计划；
     *  LEGACY_UNSCOPED=旧兼容路径（无 profile/无计划），仍真实落库、三元组为 NULL。 */
    scope: 'SCOPED' | 'LEGACY_UNSCOPED';
    /** 保留字段以兼容既有调用方结构；v60 后冻结失败即抛错，故恒为 null。 */
    reason: null;
  };
  /** M7：H1 质量评估失败时的错误信息（评估失败不阻断导入，但如实标记）。 */
  qualityAssessmentError?: string;
}

export interface TagMapping {
  id: number;
  tag_name: string;
  field_code: string;
  scale_factor: number;
  offset_value: number;
  enabled: number;
  created_at: string;
}

export interface HistorianMappingTemplate {
  template_id: number;
  template_name: string;
  header_sig: string;
  mapping_json: string;
  source_hint: string | null;
  process_code: string | null;
  enabled: number;
  created_at: string;
  last_used_at: string | null;
}

/**
 * #13 测试/生产同源工具：求扁平样本键归属工艺。
 * 支持 `{field}__std` 派生列，且只剥最后一段 `__suffix`，避免误伤 `pc__field` 命名空间。
 */
export function keyProcessForTest(key: string, fp: Map<string, string | null>): string | null {
  if (fp.has(key)) return fp.get(key) ?? null;
  const idx = key.lastIndexOf('__');
  if (idx > 0) {
    const base = key.slice(0, idx);
    if (fp.has(base)) return fp.get(base) ?? null;
  }
  return null;
}

/**
 * #13 测试/生产同源工具：将一条样本按字段工艺分桶。
 * 跨工艺时，NULL 归属字段视为共享字段并入每个工艺桶。
 */
export function splitSampleByProcessForTest(
  sample: Record<string, unknown>,
  fp: Map<string, string | null>
): Map<string | undefined, Record<string, unknown>> {
  const meta: Record<string, unknown> = {};
  const dataKeys: string[] = [];
  for (const k of Object.keys(sample)) {
    if (k.startsWith('_')) meta[k] = sample[k];
    else dataKeys.push(k);
  }
  const procs = new Set<string>();
  for (const k of dataKeys) {
    const p = keyProcessForTest(k, fp);
    if (p) procs.add(p);
  }
  const buckets = new Map<string | undefined, Record<string, unknown>>();
  if (procs.size <= 1) {
    const only = procs.size === 1 ? [...procs][0] : undefined;
    buckets.set(only, { ...sample });
    return buckets;
  }
  for (const p of procs) {
    const b: Record<string, unknown> = { ...meta };
    for (const k of dataKeys) {
      const kp = keyProcessForTest(k, fp);
      if (kp === p || kp === null) b[k] = sample[k];
    }
    buckets.set(p, b);
  }
  return buckets;
}

export interface HistorianMappingTemplateInput {
  template_name: string;
  header_sig?: string;
  headers?: string[];
  mapping: Array<{ source_header: string; field_code: string; unit?: string | null }>;
  source_hint?: string | null;
  process_code?: string | null;
}

export interface SteadyWindowOptions {
  windowHours?: number;   // 滑窗长度，默认 2h
  stepMinutes?: number;   // 步进，默认 30min
  slopeTol?: number;      // 斜率容差（× MAD/h），默认 0.5
  stdTol?: number;        // 标准差容差（× MAD），默认 1.0
}

export interface SteadyWindow {
  window_id: number;
  batch_id: number | null;
  win_start: string;
  win_end: string;
  stats_json: string;     // {field_code: {mean,std,slope,n}}
  status: string;         // candidate|confirmed|rejected
  task_id: number | null;
  created_at: string;
  process_code?: string | null; // 工艺隔离根治：窗所属工艺（NULL=未分类/共享），按工艺分区识别时落定
  data_origin?: string | null; // V6.7 J86：训练来源沿稳态窗继续向候选/运行传播
}

export interface FieldWindowStats {
  mean: number;
  std: number;
  slope: number;          // 单位/小时
  n: number;
  /** A3s：Cao–Rhinehart R 统计量（判稳门字段才算，非门字段为 undefined；null=样本不足无法判） */
  r_stat?: number | null;
  /** A3s：该字段在本窗是否判稳（R 判据结论） */
  r_steady?: boolean;
}

/** A3s：`stats_json` 解析结果（字段统计与方法学元数据分离，见 parseWindowStats）。 */
export interface ParsedWindowStats {
  /** 引擎确认的独立回执分组；不计作字段或生产批次。 */
  importDataGroup?: ImportDataGroup;
  /** 逐字段统计（**已剔除 `__meta` 等保留键**，可安全按 field_code 迭代） */
  fields: Record<string, FieldWindowStats>;
  /** 方法学元数据；`null` = 老记录（A3s 之前写入），**不是错误状态** */
  meta: SteadyWindowMeta | null;
  /** 判稳方法标识：新记录取 meta.method，老记录回填 LEGACY_METHOD_ID */
  method: string;
  /** true = 老口径记录（无 `__meta`）。调用方据此决定是否展示 R 统计量证据，**不得据此报错** */
  legacy: boolean;
}

/**
 * 稳态窗确认入池的训练闸门：人工路径 = 原 openGatedTrainingRun（B 级须专家批准，未批准即抛 TRAINING_ADMISSION_BLOCKED）；
 * 数据引擎路径（R22 / R28）= 冻结 → B 级按系统自动准入留审计批准 → 开训练收据。C / D / 未评估照旧被闸门拒绝，
 * A 级无需批准（APPROVAL_NOT_NEEDED 不算失败）。与 pairLabelsWithFeatures 的 trainingApproval 同一口径。
 */
function openGateForConfirm(
  db: ReturnType<typeof getDatabase>,
  approval: { approvedBy: string; note: string } | undefined,
  input: Parameters<typeof openGatedTrainingRun>[1],
): ReturnType<typeof openGatedTrainingRun> {
  // 与 openGatedTrainingRun 同一实现（冻结 → 开收据）；人工路径不带批准，B 级照旧被闸门拒。
  const candidate = freezeTrainingCandidate(db, input);
  if (approval) try {
    approveTrainingCandidateWithAudit(db, { candidateId: candidate.candidateId, approvedBy: approval.approvedBy, note: approval.note });
  } catch (error) {
    if ((error as { errorCode?: string }).errorCode !== 'APPROVAL_NOT_NEEDED') throw error;
  }
  const run = startTrainingRun(db, {
    candidateId: candidate.candidateId, purpose: input.purpose, actorName: input.createdBy,
    actorUserId: input.actorUserId ?? null, trainingConfig: input.trainingConfig,
  });
  return { candidate, run };
}

/**
 * A3s：稳态窗 `stats_json` 的**唯一解析入口**（向后兼容）。
 *
 * 两条纪律：
 * 1. **老记录不是坏记录**：A3s 之前写入的窗没有 `__meta` 键，一律按 legacy 口径解读
 *    （`method = LEGACY_METHOD_ID`、`meta = null`），既不抛错也不标记异常状态。
 * 2. **保留键不得混进字段空间**：新记录的 `__meta` 与 field_code 并列存放，任何"按
 *    field_code 迭代 stats"的下游（入 ML 池 / 落任务测点 / 反推工艺归属）都必须走本函数
 *    取 `fields`，否则会出现 `__meta` / `__meta__std` 这类幻影特征列与幻影测点。
 *
 * 坏 JSON / 空串 → 空 fields + legacy（读取端一律降级，不阻断）。
 */
export function parseWindowStats(statsJson: string | null | undefined): ParsedWindowStats {
  let raw: Record<string, unknown> = {};
  try { raw = (JSON.parse(statsJson || '{}') as Record<string, unknown>) || {}; } catch { raw = {}; }
  const metaRaw = raw[STEADY_META_KEY];
  const meta = (metaRaw && typeof metaRaw === 'object') ? metaRaw as SteadyWindowMeta : null;
  const fields: Record<string, FieldWindowStats> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k.startsWith('__')) continue;                    // 保留键空间（field_code 命名空间前缀是 `pc__`，不以 `__` 打头）
    if (!v || typeof v !== 'object') continue;
    fields[k] = v as FieldWindowStats;
  }
  const group = raw.__import_data_group;
  return { fields, meta, method: meta?.method || LEGACY_METHOD_ID, legacy: meta === null,
    ...(group && typeof group === 'object' && !Array.isArray(group) ? { importDataGroup: group as ImportDataGroup } : {}) };
}

/** 单字段稳态诊断（解释「为什么 0 候选」：纯结构化数据，人话提示由前端 t() 组装） */
export interface SteadyFieldDiagnostic {
  field_code: string;
  points: number;               // 该字段全批次样本点数
  span_hours: number;           // 该字段首尾时间跨度（h）
  est_points_per_window: number;// 估计每窗点数 = points × winMs / spanMs（向下取整）
  pass_windows: number;         // 该字段「独立」判定通过的窗数
  fail_insufficient: number;    // 窗内点数 < MIN_WINDOW_POINTS 的窗数
  fail_volatile: number;        // 点数够但斜率/标准差超容差的窗数
  is_blocker: boolean;          // pass_windows === 0：该字段一票否决整批（AND 判据下必为 0 候选）
}

/** 稳态识别诊断包（始终随结果返回；windows 为空时前端据此给可执行引导） */
export interface SteadyDiagnostics {
  windows_total: number;        // 扫描的总窗数
  min_window_points: number;    // MIN_WINDOW_POINTS（前端文案用）
  missing_keys: string[];       // 关键字段中该批次完全无数据者
  fields: SteadyFieldDiagnostic[];
  field_labels: Record<string, string>; // field_code → 人类可读名（中文显示名；缺名回退 code），前端提示前缀用
}

/** P0-D3：成功配对的化验值（含命中的稳态窗信息） */
export interface PairedLabel {
  field_code: string;
  field_name: string;
  label_value: number;
  label_sampled_at: string;
  lag_minutes: number;
  t_feat: string;          // sampled_at − lag（ISO）
  window_id: number;
  win_start: string;
  win_end: string;
  alignment_status?: 'READY' | 'DEGRADED' | 'BLOCKED';
  alignment_policy_sha256?: string;
  /** J30：这条化验值对应的工况时段（按 quality_lag_configs 的时滞区间界定），本地 ISO。 */
  feature_window_start?: string;
  feature_window_end?: string;
  /** 该时段内真正取到值的字段数 / 该窗参与统计的字段数——覆盖率是配对质量证据。 */
  feature_covered_fields?: number;
  feature_expected_fields?: number;
}

/** P0-D3：未找到稳态窗的化验值（数据导入中心展示为待处理队列） */
export interface UnpairedLabel {
  field_code: string;
  field_name: string;
  label_value: number;
  label_sampled_at: string;
  lag_minutes: number;
  t_feat: string;
  reason_code?: string;
  reason_detail?: string;
  alignment_status?: 'READY' | 'DEGRADED' | 'BLOCKED';
}

export interface LabelPairingResult {
  paired: PairedLabel[];
  unpaired: UnpairedLabel[];
  already_paired: number;   // 已在 label_pairings 中、本次跳过的化验值数
  committed: number;        // 本次入池的样本数（仅 commit）
  mlTotal?: number;         // 入池后数据池总样本数（仅 commit）
  /**
   * J30：按**旧特征契约**配过、本次需要重做的化验值数。
   * >0 意味着两件事都会发生，且必须让用户看见：
   *   ① 这些化验值会重新配对（旧配对行被覆盖）；
   *   ② 入池时整池替换——Python 池里按旧口径装配的样本会被逐出，不与新口径混训。
   */
  stale_contract_pairings?: number;
  /** 本次入池是否整池替换（仅 commit）。 */
  pool_replaced?: boolean;
  /**
   * V6.8 S3-c：本次提交实际开出的训练收据（逐工艺一条）。数据引擎凭它找到训练证据行去注册候选，
   * 不靠「取最新一条」猜——并发 / 重试时最新一条可能是别人的训练。仅 commit 有值。
   */
  training_runs?: Array<{ process_code: string; run_db_id: number; training_run_id: string; trained: boolean; failure_reason: string | null }>;
}

// 解析产物类型统一由文件适配器层给出（勿在本文件另立一份，避免口径漂移）
type ParsedSample = MappedSample;
type UnmappedSample = UnmappedSampleRow;

const MAX_DATA_ROWS = 500_000;
/**
 * 导入提交阶段从暂存库分页读样本的页大小（B5 有界内存门）。
 * 与流式解析 worker 的 chunkReadings 同量级：主进程任一时刻只驻留一页。
 */
const STAGE_PAGE_ROWS = 5_000;
export const MIN_WINDOW_POINTS = MIN_STEADY_SERIES_POINTS;
const TEMPORAL_TOLERANCE_MS = 15 * 60 * 1000; // queryTemporal 最近邻容差 ±15min

/** 最近邻命中的历史样本身份（样本 id + 所属导入回执），任务回填据此挂血缘。 */
export interface TemporalSampleHit {
  reading_key: string;
  import_batch_id: number;
  import_batch_ids: number[];
  sampled_at: string;
  value: number;
}

// ── 工具函数 ─────────────────────────────────────────────────────────────────

/** 中位数（输入会被排序副本处理） */
function median(values: number[]): number {
  if (values.length === 0) return 0;
  const a = [...values].sort((x, y) => x - y);
  const mid = Math.floor(a.length / 2);
  return a.length % 2 === 0 ? (a[mid - 1] + a[mid]) / 2 : a[mid];
}

/** 中位绝对偏差（MAD）：稳健尺度估计，使稳态判据量纲无关 */
function medianAbsDeviation(values: number[]): number {
  if (values.length === 0) return 0;
  const m = median(values);
  return median(values.map(v => Math.abs(v - m)));
}

/** 最小二乘线性回归：x 单位为小时，返回 {slope（单位/小时）, std（残差以外的原始 std）} */
function linregStats(points: { tMs: number; v: number }[]): FieldWindowStats {
  const n = points.length;
  const xs = points.map(pt => pt.tMs / 3_600_000); // 小时
  const ys = points.map(pt => pt.v);
  const xMean = xs.reduce((a, b) => a + b, 0) / n;
  const yMean = ys.reduce((a, b) => a + b, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xs[i] - xMean) * (ys[i] - yMean);
    sxx += (xs[i] - xMean) * (xs[i] - xMean);
    syy += (ys[i] - yMean) * (ys[i] - yMean);
  }
  const slope = sxx > 0 ? sxy / sxx : 0;
  const std = Math.sqrt(syy / n);
  return { mean: yMean, std, slope, n };
}

// ── 服务 ─────────────────────────────────────────────────────────────────────

/** Q3：一次确认里"稳态窗 → 生产批次"链接的分类计数与待办明细。 */
export interface SteadyLinkSummary {
  linked: number;
  already_linked: number;
  /** 同时落在多个生产批次生产周期内 → 拒绝自动归属（不是 0 个，而是不能选）。 */
  ambiguous: number;
  /** 没有任何生产周期完整包含该窗 → 该窗暂不属于任何生产批次。 */
  unmatched: number;
  /** 已链接窗的批次去重清单（供调用方直接展示"这次确认关联了哪些生产批次"）。 */
  production_batch_ids: string[];
  /** 歧义窗明细：window_id → 候选批次，供操作员消歧。 */
  ambiguous_windows: Array<{ window_id: number; candidate_batch_ids: string[] }>;
}

export function summarizeSteadyLinks(results: readonly SteadyWindowLinkResult[]): SteadyLinkSummary {
  const batches = new Set<string>();
  const ambiguousWindows: Array<{ window_id: number; candidate_batch_ids: string[] }> = [];
  let linked = 0, already = 0, ambiguous = 0, unmatched = 0;
  for (const r of results) {
    if (r.status === 'LINKED') { linked++; if (r.productionBatchId) batches.add(r.productionBatchId); }
    else if (r.status === 'ALREADY_LINKED') { already++; if (r.productionBatchId) batches.add(r.productionBatchId); }
    else if (r.status === 'AMBIGUOUS') { ambiguous++; ambiguousWindows.push({ window_id: r.windowId, candidate_batch_ids: r.candidateBatchIds }); }
    else unmatched++;
  }
  return {
    linked, already_linked: already, ambiguous, unmatched,
    production_batch_ids: [...batches].sort(),
    ambiguous_windows: ambiguousWindows,
  };
}

/**
 * V6.7 J34：把"本次训练的特征列/目标列"算成收据里的事实。
 *
 * 角色判定**不在这里做**——它只有 `splitTrainingSchemaColumns` 一个入口（J29 收的），
 * 这里只负责取值和摆成注册闸要的形状。两边同源，收据与送给侧车的 schema 才不会说两套话。
 * 判不出角色（没有标签或没有特征）时返回空对象：宁可让注册闸如实报"未声明"，
 * 也不编一个看起来合规的空列表糊过去。
 */
function trainingSchemaFacts(
  db: ReturnType<typeof getDatabase>,
  samples: Record<string, unknown>[],
): { feature_field_codes?: string[]; target_field_codes?: string[] } {
  try {
    const { featureCols, labelCols } = splitTrainingSchemaColumns(db, samples.flatMap(s => Object.keys(s)));
    if (featureCols.length === 0 || labelCols.length === 0) return {};
    return { feature_field_codes: featureCols, target_field_codes: labelCols };
  } catch {
    return {};
  }
}
/**
 * V6.8 Z1 ㉑：同一文件（同 SHA-256）已导入过。带上原回执编号，让界面直接接回那份回执的
 * 完成页（建任务 / 补进已有任务），而不是只闪一条提示、把人晾在原地。
 */
export class DuplicateImportError extends Error {
  constructor(readonly batchId: number, readonly importedAt: string) {
    super(`该文件已于 ${importedAt} 导入（批次 #${batchId}）。如需补齐未对应的列，请在回执中修改对应，系统会自动更新字段数据。`);
    this.name = 'DuplicateImportError';
  }
}

export class HistorianImportService {
  constructor(
    private readonly databaseProvider: () => ReturnType<typeof getDatabase> = getDatabase,
  ) {}

  // ════ 文件解析（V6.0 G1：一律走文件适配器五签名，本服务不再自建解析路径）════

  /** 解析本地文件 → ParsedFile（CSV/Excel/JSON 由扩展名或显式 adapterKind 路由）。 */
  private async parse(filePath: string, maxRows: number, opts?: HistorianPreviewOptions): Promise<{ adapter: ReturnType<typeof resolveAdapter>; parsed: ParsedFile }> {
    const adapter = resolveAdapter(filePath, opts?.adapterKind);
    // V6.9 F3：CSV 预览只读文件开头（与正式导入的读法判定同一窗口），不按文件大小拒收
    const parsed = await adapter.parseLocalFile(filePath, {
      maxRows,
      sheet: opts?.sheet,
      ...(adapter.kind === 'csv' ? { headBytes: IMPORT_BUDGET.previewHeadBytes } : {}),
    });
    return { adapter, parsed };
  }

  /** V6.9 F6：同一工艺已有来源档案认领过工作簿里的某张表时，预览默认读那张表（选择随来源档案记住）。 */
  private rememberedSheet(processCode: string, sheetNames: string[]): string | null {
    if (sheetNames.length === 0) return null;
    const placeholders = sheetNames.map(() => '?').join(',');
    const row = this.databaseProvider().prepare(`SELECT sheet_name FROM source_profiles
      WHERE status='approved' AND process_code=? AND adapter_kind='excel' AND sheet_name IN (${placeholders})
      ORDER BY updated_at DESC LIMIT 1`).get(processCode, ...sheetNames) as { sheet_name: string } | undefined;
    return row?.sheet_name ?? null;
  }

  /** 导入向导第一步：预览开头若干行 + 读法 + 布局推断（含文件指纹，便于导入前判重）。 */
  async previewFile(filePath: string, opts?: HistorianPreviewOptions): Promise<PreviewResult> {
    let { adapter, parsed } = await this.parse(filePath, IMPORT_BUDGET.recipeHeadRows, opts);
    const processCode = opts?.automaticMapping?.processCode;
    if (opts?.sheet === undefined && processCode && parsed.sheetNames && parsed.sheetNames.length > 1) {
      const remembered = this.rememberedSheet(processCode, parsed.sheetNames);
      if (remembered && remembered !== parsed.sheetName) {
        ({ adapter, parsed } = await this.parse(filePath, IMPORT_BUDGET.recipeHeadRows, { ...opts, sheet: remembered }));
      }
    }
    if (parsed.rows.length === 0) throw new Error('文件为空或无法解析出任何行');
    // V6.9 I1：读法与正式导入同一判定函数、同一开头窗口
    let recipe = sniffTimeSeriesRecipe(parsed.rows, parsed.headerRowIndex, { dateOrder: opts?.dateOrder ?? null });
    parsed.dataStartIndex = recipe.dataStartIndex;
    parsed.tagStartColumn = recipe.tagStartColumn;
    const validation = adapter.validateSchema(parsed);
    if (validation.layout === 'long' && parsed.kind !== 'csv' && parsed.truncated) {
      parsed = await adapter.parseLocalFile(filePath,{maxRows:IMPORT_BUDGET.maxRows,sheet:parsed.sheetName ?? undefined});
      recipe = sniffTimeSeriesRecipe(parsed.rows.slice(0,IMPORT_BUDGET.recipeHeadRows),parsed.headerRowIndex,{dateOrder:opts?.dateOrder ?? null});
      parsed.dataStartIndex=recipe.dataStartIndex;
    }
    const result: PreviewResult = {
      rows: parsed.rows.slice(0, 60),
      sheetNames: parsed.sheetNames,
      columnCount: parsed.header.length || parsed.rows[0].length,
      inferredLayout: validation.layout,
      totalRowsHint: parsed.totalRowsHint,
      adapterKind: parsed.kind,
      header: parsed.header,
      headerRowIndex: parsed.headerRowIndex,
      sheetName: parsed.sheetName,
      fileSha256: parsed.sha256,
      // J15：实际采用的文本编码必须一路透到界面——换了编码不告诉人，
      // 和悄悄改了个单位是同一类危险。
      encoding: parsed.encoding ?? null,
      encodingLossy: parsed.encodingLossy ?? false,
    };
    if (processCode && parsed.sha256) {
      const duplicate = duplicateImportPreview(this.databaseProvider(), parsed.sha256, processCode);
      if (duplicate) {
        result.duplicate = duplicate;
        return result;
      }
    }
    if (opts?.automaticMapping) {
      result.automaticMapping = await this.buildAutomaticMappingPreview(
        adapter,
        parsed,
        validation.layout,
        opts.automaticMapping,
        recipe,
      );
      // R37：日月顺序有歧义、这次没选，而同一来源以前选过——按记住的选择读
      const profile = result.automaticMapping.plan?.source_profile;
      if (recipe.time.ambiguous && !opts.dateOrder && profile) {
        const remembered = rememberedDateOrder(profile);
        if (remembered) recipe = sniffTimeSeriesRecipe(parsed.rows, parsed.headerRowIndex, { dateOrder: remembered });
      }
    }
    const encoding = parsed.encoding ?? null;
    result.readRecipe = { ...recipe, encoding, summary: describeRecipe(recipe, encoding), problem: recipeProblem(recipe) };
    return result;
  }

  /**
   * B7 运行时安全边界：AutomaticMappingDecisionService 的所有文件证据均从同一个
   * ParsedFile 派生。调用方只能提供工艺/来源选择上下文，不能注入 fingerprint、
   * headers、columns、sample values 或 profile id。
   */
  private async buildAutomaticMappingPreview(
    adapter: ReturnType<typeof resolveAdapter>,
    parsed: ParsedFile,
    inferredLayout: HistorianLayout,
    context: HistorianAutomaticMappingPreviewOptions,
    recipe?: TimeSeriesRecipe,
  ): Promise<HistorianAutomaticMappingPreviewResult> {
    const layout = context.layout ?? inferredLayout;
    const block = (reason: string, errorCode = 'AUTOMAP_PREVIEW_UNSAFE'): HistorianAutomaticMappingPreviewResult => ({
      status: 'BLOCKED',
      layout,
      plan: null,
      blockReason: `无法安全生成自动映射计划：${reason}`,
      errorCode,
    });

    const processCode = typeof context.processCode === 'string' ? context.processCode.trim() : '';
    if (!processCode) return block('请选择本次文件所属工艺');
    if (parsed.header.length === 0) return block('服务端解析未得到表头');
    const emptyHeaderIndex = parsed.header.findIndex(header => !String(header).trim());
    if (emptyHeaderIndex >= 0) {
      return block(`第 ${emptyHeaderIndex + 1} 列表头为空，请先修正源文件`);
    }
    if (parsed.dataRowCount < 1) return block('文件不含可用于取样的数据行');

    let longEvidence: Awaited<ReturnType<typeof collectLongTableEvidence>> | null = null;
    if (layout === 'long') {
      const validation = adapter.validateSchema(parsed, { layout: 'long' });
      if (!validation.ok) return block(validation.errors.join('；'));
      try { longEvidence = await collectLongTableEvidence(parsed, recipe ?? sniffTimeSeriesRecipe(parsed.rows, parsed.headerRowIndex)); }
      catch (error) { return block((error as Error).message, (error as Error & {errorCode?:string}).errorCode ?? 'AUTOMAP_LONG_LAYOUT_INVALID'); }
    }

    let columnIndexes: Array<{ col: number; rawTag: string }> = [];
    if (layout === 'wide') {
      const validation = adapter.validateSchema(parsed, { layout: 'wide' });
      if (!validation.ok) return block(validation.errors.join('；'));
      columnIndexes = validation.tagColumns.map(column => ({
        col: column.col,
        rawTag: column.tag,
      }));
      if (columnIndexes.length === 0) return block('宽表未解析出任何位号列');
    } else if (layout === 'table') {
      columnIndexes = parsed.header.map((rawTag, col) => ({ col, rawTag }));
    } else if (layout !== 'long') {
      return block('无法判定文件布局，请核对宽表或时间、位号、数值三列的长表');
    }

    const columns = longEvidence?.columns ?? columnIndexes.map(column => {
      const sampleValues: Array<string | number | null> = [];
      for (let rowIndex = parsed.dataStartIndex ?? parsed.headerRowIndex + 1;
        rowIndex < parsed.rows.length && sampleValues.length < 8;
        rowIndex++) {
        const value = parsed.rows[rowIndex]?.[column.col];
        if (value === undefined || value === null) continue;
        if (typeof value === 'string' && value.trim() === '') continue;
        sampleValues.push(value);
      }
      // V6.9 I2：读法读出的描述行 / 单位行随列带给决策服务（只作候选与排序线索）
      const meta = recipe?.columns.find(item => item.col === column.col);
      return {
        raw_tag: column.rawTag,
        source_unit: null,
        sample_values: sampleValues,
        ...(meta?.description ? { description: meta.description.slice(0, 256) } : {}),
        ...(meta?.unit ? { declared_unit: meta.unit.slice(0, 64) } : {}),
      };
    });

    try {
      // 此处故意不注入旧 historian_mapping_templates resolver：
      // enabled 旧模板没有 approved/profile/version/强指纹治理证据，不能冒充受控模板。
      const service = new AutomaticMappingDecisionService(this.databaseProvider());
      const plan = service.buildPlan({
        file_name: parsed.fileName,
        process_code: processCode,
        adapter_kind: parsed.kind,
        layout,
        sheet_name: parsed.sheetName,
        header_row: parsed.headerRowIndex + 1,
        ...(typeof context.sourceSystemCode === 'string' && context.sourceSystemCode.trim()
          ? { source_system_code: context.sourceSystemCode.trim() }
          : {}),
        ...(context.plantCode !== undefined ? { plant_code: context.plantCode } : {}),
        ...(context.unitCode !== undefined ? { unit_code: context.unitCode } : {}),
        headers: longEvidence?.headers ?? [...parsed.header],
        columns,
      }, { operatorConfirmation: context.operatorConfirmation === true });
      return {
        status: 'READY',
        layout,
        plan,
        blockReason: null,
        errorCode: null,
      };
    } catch (error) {
      if (error instanceof AutomaticMappingError) {
        return block(error.message, error.errorCode);
      }
      return block((error as Error).message || '自动映射服务不可用', 'AUTOMAP_PREVIEW_FAILED');
    }
  }

  // ════ V5-8：导入映射模板记忆 ═════════════════════════════════════════════

  computeHeaderSig(headers: string[]): string {
    if (!Array.isArray(headers) || headers.length === 0) throw new Error('headers 不能为空');
    const normalized = headers
      .map(h => String(h ?? '').trim().toLowerCase())
      .filter(Boolean)
      .sort();
    if (normalized.length === 0) throw new Error('headers 不能为空');
    return semanticHashRef('historian.mapping-header-signature', normalized);
  }

  listMappingTemplates(): HistorianMappingTemplate[] {
    return getDatabase().prepare(`
      SELECT * FROM historian_mapping_templates
       ORDER BY enabled DESC, COALESCE(last_used_at, created_at) DESC, template_id DESC
    `).all() as HistorianMappingTemplate[];
  }

  findTemplateBySig(sig: string, processCode?: string | null): HistorianMappingTemplate | null {
    const s = String(sig || '').trim();
    if (!s) throw new Error('header_sig 不能为空');
    const pc = processCode ? String(processCode).trim() : null;
    const row = getDatabase().prepare(`
      SELECT * FROM historian_mapping_templates
       WHERE header_sig = ? AND enabled = 1
         AND (process_code IS NULL OR process_code = '' OR process_code = ?)
       ORDER BY CASE WHEN process_code = ? THEN 0 ELSE 1 END, COALESCE(last_used_at, created_at) DESC
       LIMIT 1
    `).get(s, pc, pc) as HistorianMappingTemplate | undefined;
    return row || null;
  }

  saveMappingTemplate(input: HistorianMappingTemplateInput): HistorianMappingTemplate {
    const name = String(input?.template_name || '').trim();
    if (!name) throw new Error('template_name 不能为空');
    const sig = input.header_sig ? String(input.header_sig).trim() : this.computeHeaderSig(input.headers || []);
    if (!Array.isArray(input.mapping) || input.mapping.length === 0) throw new Error('mapping 不能为空');
    const mapping = input.mapping.map(m => ({
      source_header: String(m.source_header || '').trim(),
      field_code: String(m.field_code || '').trim(),
      unit: m.unit == null ? null : String(m.unit),
    })).filter(m => m.source_header && m.field_code);
    if (mapping.length === 0) throw new Error('mapping 无有效项');
    const db = getDatabase();
    const r = db.prepare(`
      INSERT INTO historian_mapping_templates (template_name, header_sig, mapping_json, source_hint, process_code)
      VALUES (?, ?, ?, ?, ?)
    `).run(name, sig, JSON.stringify(mapping), input.source_hint ?? null, input.process_code || null);
    return db.prepare('SELECT * FROM historian_mapping_templates WHERE template_id = ?').get(r.lastInsertRowid) as HistorianMappingTemplate;
  }

  disableMappingTemplate(templateId: number): { template_id: number; enabled: number } {
    const id = parseInt(String(templateId), 10);
    if (!id || id <= 0) throw new Error('template_id 无效');
    const r = getDatabase().prepare('UPDATE historian_mapping_templates SET enabled = 0 WHERE template_id = ?').run(id);
    if (r.changes === 0) throw new Error('模板不存在');
    return { template_id: id, enabled: 0 };
  }

  touchTemplate(templateId: number): void {
    const id = parseInt(String(templateId), 10);
    if (id > 0) getDatabase().prepare("UPDATE historian_mapping_templates SET last_used_at = datetime('now') WHERE template_id = ?").run(id);
  }

  // ════ 导入 ════════════════════════════════════════════════════════════════

  /**
   * V6.1 B6：旧 historian_tag_mappings 没有来源/工艺作用域，全部视为待归属，
   * 不得继续在正式导入或回灌路径自动应用。B7 将以服务端受控预览命中的
   * approved source profile + mapping revision 注入确定性映射。
   *
   * 主回归仍覆盖 V6.0 以前的导入算法，因此仅在测试运行时读取旧映射。
   * 主套件显式设置 NODE_ENV=test；独立 Electron 专项则以 test/ 下脚本作为入口。
   * 生产包既不设置该环境变量，也不会以仓库 test/ 脚本启动。
   */
  /**
   * 旧全局位号映射（`historian_tag_mappings`，无来源档案作用域）。
   *
   * V6.9 I0 / R36：此前这里按「是否测试运行时」分叉——测试里读表、正式环境恒返回空表，
   * 于是测试一直是绿的，正式环境里重跑映射、批量入库全部恒失效。现在所有运行时同一行为；
   * 正式入口不再走到这里：`historian:importFile` 必须带映射计划，重跑映射对三步导入产生的
   * 映射更正由持久重算作业接管；只剩显式旧口径服务调用会用它。
   */
  private loadMappingMap(): Map<string, TagMappingEntry> {
    const rows = this.databaseProvider().prepare(`SELECT
      h.tag_name AS raw_tag, h.field_code AS target_field_code,
      h.scale_factor AS value_scale, h.offset_value AS value_offset
      FROM historian_tag_mappings h
      WHERE h.enabled=1`).all() as Array<{
        raw_tag: string;
        target_field_code: string;
        value_scale: number;
        value_offset: number;
      }>;
    return new Map(rows.map(row => [row.raw_tag.trim(), {
      field_code: row.target_field_code,
      scale: row.value_scale,
      offset: row.value_offset,
    }]));
  }

  /**
   * V6.1 B8：以当前导入使用的数据库连接构造映射治理服务，审计事件复用全局 audit_logs
   * （与其余服务同一写入器，见 constraint-rule-governance-service 等既有用法）。
   */
  private mappingRevisionService(db: ReturnType<typeof getDatabase>): MappingRevisionService {
    const repository = new MappingRevisionRepository(db);
    const auditSink: MappingRevisionAuditSink = {
      write(event): void {
        auditRepository.writeAuditLog({
          action_code: event.actionCode,
          action_target_type: event.targetType,
          action_target_uuid: event.targetId,
          operator_name: event.actor.operatorName,
          detail_json: JSON.stringify(event.detail),
        });
      },
    };
    return new MappingRevisionService(repository, auditSink);
  }

  /**
   * V6.1 B8：把已批准计划的 AUTO_APPLY 决策转换成 mapFields 可用的位号映射表。
   * 键与 shared.mapTableFields 的查表键同口径（原始位号 trim，不做大小写/NFKC 归一——
   * 那是治理侧 revision 精确匹配用的另一套归一，两者刻意分离，见 mapping-revision-repository）。
   */
  private mappingMapFromPlan(plan: AutomaticMappingPlan): Map<string, TagMappingEntry> {
    const map = new Map<string, TagMappingEntry>();
    for (const decision of plan.decisions) {
      if (decision.disposition !== 'AUTO_APPLY' || !decision.applied_mapping) continue;
      map.set(decision.raw_tag.trim(), {
        field_code: decision.applied_mapping.field_code,
        scale: decision.applied_mapping.scale_factor,
        offset: decision.applied_mapping.offset_value,
      });
    }
    return map;
  }

  /**
   * 主导入流程（V6.0 G1 收口版）。返回结果报告（含未映射位号汇总、失败行计数——不静默丢弃）。
   *
   * 顺序固定为文件适配器五签名 + 回执 + 血缘：
   *   parseLocalFile → validateSchema → mapFields → extractTimeRange → getImportedQuality
   *   → 来源声明校验 → 契约准入 → SHA 判重 → 写回执 → 落样本 → 聚合级血缘
   */
  async importFile(opts: ImportOptions): Promise<ImportReport> {
    const { filePath, layout } = opts;
    const db = this.databaseProvider();
    // R30：计划的合法性与可用性必须在**解析之前**判定。
    //
    // 原实现只在事务里冻结回执时才 validate，而映射集合在此处已被 plan 整体替换。
    // 于是「计划一列都不能自动应用」这种情况会先把整份文件解析完、一条也映射不上，
    // 最后死在契约校验的 `eventTime 不能为空` 上——报错指向时间戳，真实原因是映射。
    // 这里改为先 validate（拿到 MAPREV_* 原因码），再要求计划至少能驱动一列，
    // 并把逐列阻断原因一起给出，让操作员知道该去处理哪一列。
    const validatedPlan = opts.mappingPlan ? validateAutomaticMappingPlan(opts.mappingPlan) : null;
    const mappings = validatedPlan
      ? this.mappingMapFromPlan(validatedPlan)
      : this.loadMappingMap();
    // V6.8 B3 补：操作员已确认「不导入」的列不产生样本，也不进入未映射例外（否则每次导入都制造同一批噪音）。
    const ignoredTags = new Set((validatedPlan?.decisions ?? [])
      .filter(decision => decision.disposition === 'IGNORED')
      .map(decision => decision.raw_tag.trim()));
    let ignoredReadings = 0;
    if (validatedPlan && mappings.size === 0) {
      const reasons = [...new Set(validatedPlan.decisions
        .filter(decision => decision.disposition !== 'AUTO_APPLY')
        .map(decision => decision.reason.code))].slice(0, 5);
      throw Object.assign(
        new Error(`本次采纳的映射计划没有任何可自动应用的来源列（共 ${validatedPlan.summary.total} 列：`
          + `待确认 ${validatedPlan.summary.needs_confirmation} / 阻断 ${validatedPlan.summary.blocked}`
          + `${reasons.length ? `；原因：${reasons.join('、')}` : ''}）。`
          + '导入不会产生任何样本，已在解析前阻断——请先在映射预览中处理这些列。'),
        { errorCode: 'HISTORIAN_IMPORT_PLAN_NO_AUTO_APPLY' },
      );
    }
    const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-g-historian-'));
    const stagePath = path.join(stageDir, 'staging.sqlite');
    const stage = new Database(stagePath);
    let metadata: HistorianStreamMetadata | null = null;
    let streamResult: HistorianStreamResult | null = null;
    let stageClosed = false;
    const reportProgress = (phase: HistorianImportProgress['phase'], processedRows: number, totalRows: number): void => {
      opts.onProgress?.({
        phase,
        processedRows,
        totalRows,
        badRows: streamResult?.badRows ?? 0,
        duplicateSamples: 0,
        conflictSamples: 0,
        cancellable: phase !== 'committing',
      });
    };
    try {
      stage.exec(`
        -- Disposable staging is rebuilt from the source and never accepted as
        -- receipt evidence. Keep per-chunk rollback, without durable disk syncs.
        -- The final application transaction retains its normal WAL durability.
        PRAGMA journal_mode=MEMORY;
        PRAGMA synchronous=OFF;
        CREATE TABLE raw (
          col INTEGER NOT NULL, tag TEXT NOT NULL, sampled_at TEXT NOT NULL, value REAL NOT NULL
        );
      `);
      // V6.9 I3：暂存只放原始读数（全部位号列）；字段数据在提交事务里由统一推导函数写入
      const insertStageRaw = stage.prepare(
        'INSERT INTO raw(col,tag,sampled_at,value) VALUES (?,?,?,?)',
      );
      let progressTotal = 0;
      streamResult = await streamHistorianFile({
        filePath,
        adapterKind: opts.adapterKind,
        sheet: opts.sheet,
        layout,
        maxDataRows: MAX_DATA_ROWS,
        dateOrder: opts.dateOrder ?? rememberedDateOrder(validatedPlan?.source_profile ?? null),
        mappings,
        signal: opts.signal,
        onMetadata(value) {
          metadata = value;
          progressTotal = value.dataRowCount;
          reportProgress('parsing', 0, progressTotal);
        },
        onChunk(chunk) {
          stage.transaction(() => {
            for (const reading of chunk.raw) {
              insertStageRaw.run(reading.col, reading.tag, reading.sampledAt, reading.value);
              const key = String(reading.tag).trim();
              if (!mappings.has(key) && ignoredTags.has(key)) ignoredReadings += 1;
            }
          })();
          reportProgress('writing', chunk.processedRows, progressTotal);
        },
      });
      if (!metadata || !streamResult) throw new Error('流式导入未返回完整文件元数据');
      stage.exec('CREATE INDEX raw_col ON raw(col)');
      stage.close();
      stageClosed = true;

      const facts = metadata as HistorianStreamMetadata;
      const result = streamResult as HistorianStreamResult;
      if (ignoredTags.size > 0) {
        result.unmappedTagCounts = result.unmappedTagCounts.filter(item => !ignoredTags.has(String(item.tag).trim()));
        result.unmappedReadings = Math.max(0, result.unmappedReadings - ignoredReadings);
      }
      // R30：`timeFrom`/`timeTo` 只由**已映射**读数产生（见 historian-stream-worker 的 take()）。
      // 一条位号都没映射上时它们为 null，下游 `validateIndustrialDataContract` 收到空串后报
      // `eventTime 不能为空`——把一次映射失败说成时间戳缺失，操作员会去查源文件的时间列。
      // 这里在原地把真实原因说清楚：本次映射覆盖率为 0，并列出文件里实际出现的位号。
      if (!result.timeFrom || !result.timeTo) {
        const seen = result.unmappedTagCounts.slice(0, 8).map(item => item.tag);
        throw Object.assign(
          new Error('本次导入没有任何来源列被映射到字段（映射覆盖率 0），因此无法确定数据时间范围。'
            + `文件中出现的位号：${seen.length ? seen.join('、') : '（无）'}`
            + `${result.unmappedTagCounts.length > seen.length ? ' 等' : ''}。`
            + '请先确认本次采纳的映射计划或位号映射覆盖了这些列。'),
          { errorCode: 'HISTORIAN_IMPORT_NO_MAPPED_READING' },
        );
      }
      const declaration = normalizeSourceDeclaration({
        sourceDeclaredBy: opts.sourceDeclaredBy,
        sourceDeclaredAt: opts.sourceDeclaredAt,
        operatorName: opts.operatorName,
      });
      const legacyContract: IndustrialDataContractInput = {
        sourceSystem: 'historian_export',
        sourceRecord: facts.fileName,
        sourceTimezone: 'Asia/Shanghai',
        qualityCode: 'good',
        unitsConfirmed: true,
      };
      const dataContract = validateIndustrialDataContract(
        opts.dataContract ?? legacyContract,
        'historian_export',
        result.timeFrom || '',
        facts.sha256,
      );
      const duplicate = findReceiptBySha(facts.sha256, db);
      if (duplicate) {
        throw new DuplicateImportError(Number(duplicate.batch_id), String(duplicate.imported_at));
      }
      const fieldProcesses = this.fieldProcessMap();
      const batchProcesses = new Set<string>();
      for (const field of result.lineageFields) {
        const processCode = fieldProcesses.get(field.fieldCode) ?? null;
        if (processCode) batchProcesses.add(processCode);
      }
      const selectedProcess = opts.processCode?.trim() || null;
      if (selectedProcess && [...batchProcesses].some(processCode => processCode !== selectedProcess)) {
        throw Object.assign(new Error('映射后的部分参数不属于本次所选工艺，未创建导入回执'), { errorCode: 'HISTORIAN_IMPORT_PROCESS_MISMATCH' });
      }
      const batchProcessCode = selectedProcess ?? (batchProcesses.size === 1 ? [...batchProcesses][0] : null);
      const attachment = `hist_stage_${crypto.randomBytes(6).toString('hex')}`;
      db.prepare(`ATTACH DATABASE ? AS ${attachment}`).run(stagePath);
      let report: ImportReport;
      try {
        reportProgress('committing', facts.dataRowCount, facts.dataRowCount);
        report = db.transaction((): ImportReport => {
          // R33: overlap is resolved per reading by the canonical contribution writer.
          const batchId = writeImportReceipt({
            fileName: facts.fileName,
            fileSha256: facts.sha256,
            rowCount: facts.dataRowCount,
            timeFrom: result.timeFrom,
            timeTo: result.timeTo,
            status: 'imported',
            importedBy: opts.operatorName ?? declaration.declaredBy,
            processCode: batchProcessCode,
            sourceDeclaredBy: declaration.declaredBy,
            sourceDeclaredAt: declaration.declaredAt,
          }, db);
          const actor: MappingReceiptFreezeActor = {
            userId: Number.isInteger(opts.operatorUserId) && (opts.operatorUserId as number) > 0
              ? (opts.operatorUserId as number)
              : null,
            operatorName: opts.operatorName ?? declaration.declaredBy,
          };
          let mappingFreeze: ImportReport['mappingFreeze'];
          try {
            if (validatedPlan) {
              this.mappingRevisionService(db).freezeImportReceipt({
                idempotency_key: `import-batch-${facts.sha256}`,
                mapping_scope: 'SCOPED',
                batch_id: batchId,
                // 冻结的是入口处已校验的**同一个**计划对象，不重新读 opts，
                // 避免"驱动本次映射的计划"与"被冻结的计划"出现两条路径。
                mapping_plan: validatedPlan,
              }, actor);
              mappingFreeze = { frozen: true, scope: 'SCOPED', reason: null };
            } else {
              const usedTags = new Set(result.usedTags);
              const appliedMappings = [...mappings.entries()]
                .filter(([tag]) => usedTags.has(tag))
                .map(([tag, mapping]) => ({
                  raw_tag: tag,
                  field_code: mapping.field_code,
                  scale_factor: mapping.scale,
                  offset_value: mapping.offset,
                }));
              this.mappingRevisionService(db).freezeImportReceipt({
                idempotency_key: `import-batch-${facts.sha256}`,
                mapping_scope: 'LEGACY_UNSCOPED',
                batch_id: batchId,
                mapping_plan: {
                  local_only: true,
                  scope: 'LEGACY_UNSCOPED',
                  applied_mappings: appliedMappings,
                  summary: {
                    total: appliedMappings.length + result.unmappedTagCounts.length,
                    auto_apply: appliedMappings.length,
                    needs_confirmation: 0,
                    blocked: result.unmappedTagCounts.length,
                  },
                },
              }, actor);
              mappingFreeze = { frozen: true, scope: 'LEGACY_UNSCOPED', reason: null };
            }
          } catch (error) {
            throw error instanceof MappingRevisionServiceError
              ? new Error(`映射版本冻结失败（${error.errorCode}）：${error.message}`)
              : error;
          }
          // V6.9 I3：先把全部位号列的原值按列写成原值块（只写不改），再用统一推导函数按本次冻结的对应关系
          // 写入字段数据（规范观测 + 来源 + 兼容投影 + 未映射暂存）。改对应后的重算走同一个函数。
          // 暂存按列、按 rowid 分页读，常驻行数封顶 STAGE_PAGE_ROWS（B5 有界内存门；不能对整表 .all()，也不能 .iterate()）。
          const columnMeta = new Map((facts.recipe?.columns ?? []).map(column => [column.col, column]));
          const cols = db.prepare(`SELECT col, MIN(rowid) AS first FROM ${attachment}.raw GROUP BY col ORDER BY col`).all() as Array<{ col: number; first: number }>;
          const tagOf = db.prepare(`SELECT tag FROM ${attachment}.raw WHERE rowid=?`);
          const pageStmt = db.prepare(
            `SELECT rowid AS rid, sampled_at, value FROM ${attachment}.raw
              WHERE col = ? AND rowid > ? ORDER BY rowid LIMIT ${STAGE_PAGE_ROWS}`
          );
          for (const { col, first } of cols) {
            const tag = (tagOf.get(first) as { tag: string }).tag;
            const meta = layout === 'wide' ? columnMeta.get(col) : undefined;
            writeRawColumn(db, batchId, { tag, columnIndex: col, declaredUnit: meta?.unit ?? null, description: meta?.description ?? null }, (function* () {
              let cursor = 0;
              for (;;) {
                const page = pageStmt.all(col, cursor) as Array<{ rid: number; sampled_at: string; value: number }>;
                if (page.length === 0) return;
                for (const row of page) yield { sampledAt: row.sampled_at, value: row.value };
                cursor = page[page.length - 1].rid;
              }
            })());
          }
          const binding = validatedPlan ? bindingFromFrozenPlan(validatedPlan) : bindingFromLegacyMap(mappings);
          for (const tag of ignoredTags) binding.ignored.add(tag.normalize('NFKC').trim().toUpperCase());
          const ingest = deriveReceiptFields(db, batchId, binding);
          // 推导结果必须与工作线程按同一对应关系的统计一致；不一致说明两边对应口径分家了，整份回滚
          const accountedReadings = ingest.created + ingest.reused + ingest.conflicts + ingest.rejected + ingest.collapsed;
          if (accountedReadings !== result.mappedReadings
            || ingest.unmappedStored !== result.unmappedReadings) {
            throw Object.assign(new Error(`原值推导与解析统计不一致（推导 ${accountedReadings} / 统计 ${result.mappedReadings}；`
              + `未映射 ${ingest.unmappedStored} / ${result.unmappedReadings}），已整份回滚`), { errorCode: 'HISTORIAN_DERIVE_MISMATCH' });
          }
          db.prepare(`INSERT INTO historian_receipt_bindings
            (batch_id, profile_id, profile_version, mapping_revision, reason, job_id, actor_name, created_at)
            VALUES (?,?,?,?, 'IMPORT', NULL, ?, ?)`).run(
            batchId,
            validatedPlan?.source_profile?.profile_id ?? null,
            validatedPlan?.source_profile?.version ?? null,
            validatedPlan?.source_profile?.current_mapping_revision ?? null,
            actor.operatorName ?? null,
            new Date().toISOString(),
          );
          const inserted = ingest.created;
          const lineage = recordAggregateFileLineage({
            batchId,
            fileName: facts.fileName,
            fileSha256: facts.sha256,
            sourceSystem: lineageSourceSystem(dataContract.sourceSystem),
            declaredBy: declaration.declaredBy,
            declaredAt: declaration.declaredAt,
            qualityCode: dataContract.qualityCode,
            fields: result.lineageFields,
          }, db);
          // R37：操作员这次为有歧义的日期选了顺序，随来源档案记住；同一来源以后不再问
          if (opts.dateOrder && validatedPlan?.source_profile && result.recipe.time.dateOrderSource === 'chosen') {
            settingsRepository.set(
              dateOrderSettingKey(validatedPlan.source_profile.profile_id, validatedPlan.source_profile.version),
              opts.dateOrder,
            );
          }
          return {
            readRecipe: { ...result.recipe, encoding: result.encoding },
            batchId,
            totalDataRows: facts.dataRowCount,
            insertedSamples: inserted,
            duplicateSamples: ingest.reused,
            conflictSamples: ingest.conflicts,
            collapsedSamples: ingest.collapsed,
            unmappedTags: result.unmappedTagCounts,
            unmappedRowsStored: result.unmappedReadings,
            badRows: result.badRows,
            badRowExamples: result.badRowExamples,
            timeFrom: result.timeFrom,
            timeTo: result.timeTo,
            qualityScore: result.qualityScore,
            qualityBreakdown: {
              mappingCoverage: result.mappingCoverage,
              rowValidity: result.rowValidity,
            },
            dataContract,
            adapterKind: facts.kind,
            fileSha256: facts.sha256,
            sourceDeclaredBy: declaration.declaredBy,
            sourceDeclaredAt: declaration.declaredAt,
            lineageRecords: lineage.records,
            lineageSkipped: lineage.skipped,
            mappingFreeze,
          };
        })();
      } finally {
        db.exec(`DETACH DATABASE ${attachment}`);
      }
      // M7：导入事务提交后接 H1 八维质量评估（PLAN §8.3-11）。
      // 对该回执的每个已映射字段序列执行 assessQuality 并持久化到 data_quality_assessments；
      // 适配器的「映射覆盖率/行有效率」仅称解析质量，正式质量等级由本步产生。
      // 评估失败不阻断导入（数据已入库），但会在报告中标记 qualityAssessmentError。
      try {
        this.runImportQualityAssessment(report.batchId, opts.operatorName ?? declaration.declaredBy);
      } catch (qErr) {
        report.qualityAssessmentError = qErr instanceof Error ? qErr.message : String(qErr);
      }
      return report;
    } finally {
      if (!stageClosed) {
        try { stage.close(); } catch { /* cleanup below is best effort after authoritative rollback */ }
      }
      try { fs.rmSync(stageDir, { recursive: true, force: true }); } catch { /* startup temp cleanup handles crash residue */ }
    }
  }

  /**
   * M7：导入后 H1 质量评估。逐字段 assessQuality → persistAssessment。
   *
   * 序列来源必须是 canonical 观测层（经 historian_observation_sources 关联本回执），
   * 不能读 historian_samples：samples 是「canonical 值 × 首个回执」的兼容投影，
   * 一个与既有数据完全重叠的回执在投影里一行都没有，按投影取序列会让它评不出任何质量，
   * 进而在批次聚合里表现为「未评估 → 永久阻断确认」。
   *
   * 身份取 `entity_type='import_receipt_field'` + `entity_id='<回执ID>#<字段码>'`：
   * 评估是逐字段做的，若整个回执共用一个 entity_id，同回执各字段会互相覆盖，
   * 批次聚合的「每实体取最新一条」也就只剩最后一个字段，最差字段被抹掉。
   * 导入时尚不存在生产批次，故 batch_id 只能留空，由 batch-quality-summary 经
   * 生产批次→工艺窗→回执的血缘把这些评估纳入受控范围。
   */
  runImportQualityAssessment(batchId: number, assessedBy: string): void {
    const db = getDatabase();
    const receipt = db.prepare('SELECT process_code FROM historian_import_batches WHERE batch_id=?').get(batchId) as
      { process_code: string | null } | undefined;
    if (!receipt?.process_code) throw new Error('回执缺少明确工艺，无法进行质量评估');
    const reader = createProcessHistorianReader(db, { processCode: receipt.process_code, purpose: 'receipt' });
    // The read boundary orders by field then time. Keep one field's scalar series,
    // never the entire receipt's source/conflict DTOs or every field at once.
    let fieldCode: string | null = null;
    let points: Array<{ts:string;value:number}> = [];
    const flush = ():void => {
      if(!fieldCode || !points.length)return;
      const assessment=assessQuality({fieldCode,points},loadFieldMeta(db,fieldCode));
      persistAssessment(db,assessment,{entityType:'import_receipt_field',entityId:batchId+'#'+fieldCode,assessedBy});
      points=[];
    };
    for(const point of iterateHistorianReceiptPages(reader,batchId)) {
      if(!point.receiptContributions?.some(item=>item.receiptId===batchId&&item.supportsCanonical))continue;
      if(fieldCode!==point.fieldCode){flush();fieldCode=point.fieldCode;}
      points.push({ts:point.sampledAt,value:point.value});
    }
    flush();
  }

  /** 聚合血缘的字段清单：每个 field_code 一项（首个位号 + 首个采样时间作定位证据）。 */
  private lineageFieldsOf(samples: ParsedSample[]): { fieldCode: string; tag: string | null; firstTimestamp: string | null }[] {
    const byField = new Map<string, { fieldCode: string; tag: string | null; firstTimestamp: string | null }>();
    for (const s of samples) {
      const hit = byField.get(s.fieldCode);
      if (!hit) {
        byField.set(s.fieldCode, { fieldCode: s.fieldCode, tag: s.tag ?? null, firstTimestamp: s.sampledAt });
      } else if (hit.firstTimestamp === null || s.sampledAt < hit.firstTimestamp) {
        hit.firstTimestamp = s.sampledAt;
      }
    }
    return [...byField.values()];
  }

  // ════ 批次管理 ═══════════════════════════════════════════════════════════

  listBatches(): unknown[] {
    const db = getDatabase();
    const rows = db.prepare(`
      SELECT b.*,
        (SELECT COUNT(*) FROM historian_unmapped_rows u WHERE u.batch_id = b.batch_id) AS unmapped_count
      FROM historian_import_batches b
      WHERE COALESCE(b.status,'') <> 'task_file_imported'
      ORDER BY b.batch_id DESC
    `).all() as Array<Record<string, unknown> & { batch_id: number; process_code: string | null }>;
    return rows.map(batch => {
      let sampleCount = 0;
      if (batch.process_code) {
        const reader = createProcessHistorianReader(db, { processCode: batch.process_code, purpose: 'display' });
        for(const point of iterateHistorianReceiptPages(reader,Number(batch.batch_id)))
          if(point.receiptContributions?.some(item=>item.receiptId===Number(batch.batch_id)&&item.supportsCanonical))sampleCount++;
      }
      return { ...batch, sample_count: sampleCount };
    });
  }

  /** 服务端回执详情：仅统计该回执当前仍支持规范值的贡献。 */
  receiptSampleSummary(batchId: number, processCode: string): { field_code: string; sample_count: number; time_from: string; time_to: string }[] {
    const db = getDatabase();
    const reader = createProcessHistorianReader(db, { processCode, purpose: 'display' });
    const byField = new Map<string, {sample_count:number;time_from:string;time_to:string}>();
    for (const point of iterateHistorianReceiptPages(reader, batchId)) {
      if (!point.receiptContributions?.some(item => item.receiptId === batchId && item.supportsCanonical)) continue;
      const current=byField.get(point.fieldCode);
      if(current){current.sample_count++;current.time_to=point.sampledAt;}
      else byField.set(point.fieldCode,{sample_count:1,time_from:point.sampledAt,time_to:point.sampledAt});
    }
    return [...byField].map(([field_code, summary]) => ({field_code,...summary})).sort((a, b) => b.sample_count - a.sample_count || a.field_code.localeCompare(b.field_code));
  }

  /** 级联删除批次（samples + unmapped + 该批次 candidate 状态稳态窗；confirmed/rejected 保留以保审计链） */
  deleteBatch(batchId: number): { deletedSamples: number; deletedLineage: number } {
    const db = getDatabase();
    let deletedSamples = 0;
    let deletedLineage = 0;
    db.transaction(() => {
      // G1：批次血缘随批次一并回收；已被下游消费过的批次由 purgeBatchLineage 阻断删除
      deletedLineage = purgeBatchLineage(batchId, db);
      const receipt = db.prepare('SELECT process_code FROM historian_import_batches WHERE batch_id=?').get(batchId) as
        { process_code: string | null } | undefined;
      if (receipt?.process_code) {
        const reader = createProcessHistorianReader(db, { processCode: receipt.process_code, purpose: 'receipt' });
        for(const point of iterateHistorianReceiptPages(reader,batchId))
          if(point.receiptContributions?.some(item=>item.receiptId===batchId&&item.supportsCanonical))deletedSamples++;
      }
      // Rejudge from remaining valid receipt candidates before deleting the parent receipt.
      removeReceiptContribution(db,batchId);
      db.prepare('DELETE FROM historian_unmapped_rows WHERE batch_id = ?').run(batchId);
      // insufficient_data 与 candidate 同属「本次探测的产物」，一并回收；
      // 漏掉它会在回执删除后留下指向死回执的孤儿窗（该表 batch_id 无外键，不会报错）。
      db.prepare("DELETE FROM steady_state_windows WHERE batch_id = ? AND status IN ('candidate','insufficient_data')").run(batchId);
      // V6.1 B8：冻结回执以外键指向本回执，且导入现在一律冻结，
      // 因此必须在删父行之前回收，否则 deleteBatch 必然撞 FOREIGN KEY constraint。
      // 注：historian_mapping_exceptions.import_batch_id 刻意无外键（例外事实需在
      // 回执撤销后仍可追溯），故不在此清理。
      db.prepare('DELETE FROM historian_import_mapping_receipts WHERE batch_id = ?').run(batchId);
      // G11: Keep resolved conflict rows and their original receipt identifiers as immutable audit history.
      // V6.9 I3：原值块与绑定台账随回执回收（原值块只禁止修改，不禁止随回执删除）
      db.prepare('DELETE FROM historian_raw_blocks WHERE batch_id = ?').run(batchId);
      db.prepare('DELETE FROM historian_receipt_bindings WHERE batch_id = ?').run(batchId);
      db.prepare('DELETE FROM historian_import_batches WHERE batch_id = ?').run(batchId);
    })();
    return { deletedSamples, deletedLineage };
  }

  // ════ 位号映射 CRUD ═══════════════════════════════════════════════════════

  listMappings(): TagMapping[] {
    return getDatabase().prepare('SELECT * FROM historian_tag_mappings ORDER BY tag_name').all() as TagMapping[];
  }

  /**
   * 列出仍未建立映射的 DCS 位号（来自导入暂存 historian_unmapped_rows，去重 + 计数）。
   * 供「位号映射」录入时快速下拉选择，免去逐字手敲。已建过映射的位号自动排除。
   */
  listUnmappedTags(processCode?: string | null): { tag_name: string; count: number }[] {
    const db = getDatabase();
    // Q-105：选定工艺时只算该工艺回执暂存的位号，不再把其它工艺的计入
    const scope = processCode ? 'AND u.batch_id IN (SELECT batch_id FROM historian_import_batches WHERE process_code = ?)' : '';
    return db.prepare(`
      SELECT u.tag_name AS tag_name, COUNT(*) AS count
      FROM historian_unmapped_rows u
      WHERE u.tag_name NOT IN (SELECT tag_name FROM historian_tag_mappings) ${scope}
      GROUP BY u.tag_name
      ORDER BY count DESC, u.tag_name
    `).all(...(processCode ? [processCode] : [])) as { tag_name: string; count: number }[];
  }

  upsertMapping(params: { tag_name: string; field_code: string; scale_factor?: number; offset_value?: number; enabled?: number }): TagMapping {
    const db = getDatabase();
    const tag = params.tag_name.trim();
    if (!tag) throw new Error('tag_name 不能为空');
    if (!params.field_code?.trim()) throw new Error('field_code 不能为空');
    // field_code 必须存在于字段字典（阻断式，防脏映射落库）
    const fd = db.prepare('SELECT field_code FROM field_dictionary WHERE field_code = ?').get(params.field_code.trim());
    if (!fd) throw new Error(`字段 ${params.field_code} 不存在于字段字典，请先在字典管理中创建`);
    db.prepare(`
      INSERT INTO historian_tag_mappings (tag_name, field_code, scale_factor, offset_value, enabled)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(tag_name) DO UPDATE SET
        field_code   = excluded.field_code,
        scale_factor = excluded.scale_factor,
        offset_value = excluded.offset_value,
        enabled      = excluded.enabled
    `).run(tag, params.field_code.trim(), params.scale_factor ?? 1, params.offset_value ?? 0, params.enabled ?? 1);
    return db.prepare('SELECT * FROM historian_tag_mappings WHERE tag_name = ?').get(tag) as TagMapping;
  }

  deleteMapping(id: number): boolean {
    return getDatabase().prepare('DELETE FROM historian_tag_mappings WHERE id = ?').run(id).changes > 0;
  }

  /** 映射表 CSV 批量导入：列 = tag_name, field_code[, scale_factor, offset_value]。返回 {imported, errors[]}。 */
  importMappingsCsv(filePath: string): { imported: number; errors: string[] } {
    if (!fs.existsSync(filePath)) throw new Error(`文件不存在: ${filePath}`);
    let text = fs.readFileSync(filePath).toString('utf8');
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    const lines = text.split(/\r\n|\n|\r/).filter(l => l.trim());
    const errors: string[] = [];
    let imported = 0;
    for (let i = 0; i < lines.length; i++) {
      const cols = parseCsvLine(lines[i]).map(c => c.trim());
      if (i === 0 && cols[0].toLowerCase().includes('tag')) continue; // 表头
      if (cols.length < 2 || !cols[0] || !cols[1]) { errors.push(`第 ${i + 1} 行: 至少需要 tag_name 和 field_code 两列`); continue; }
      try {
        this.upsertMapping({
          tag_name: cols[0],
          field_code: cols[1],
          scale_factor: cols[2] !== undefined && cols[2] !== '' ? parseFloat(cols[2]) : 1,
          offset_value: cols[3] !== undefined && cols[3] !== '' ? parseFloat(cols[3]) : 0,
        });
        imported++;
      } catch (e) {
        errors.push(`第 ${i + 1} 行 (${cols[0]}): ${(e as Error).message}`);
      }
    }
    return { imported, errors };
  }

  // ════ 稳态窗识别 ═══════════════════════════════════════════════════════════

  /**
   * 滑窗稳态识别（V6.0 A3s：判据已由「MAD 尺度化 slope/std 双人工容差」升级为
   * **Cao–Rhinehart R 统计量 + PELT 变点**，算法实现见 `steady-state-detector.ts`）。
   *
   * 判据（免调参、无量纲）：某关键字段在某窗判稳 ⟺
   *   ① 窗内 R 统计量（自相关归一化后）中位数 ≤ 临界值 —— 方差比法，稳态时 ≈1；且
   *   ② 窗内不含该字段的 PELT 变点 —— 兜住"窗中间一次台阶"这类中位数表决宽容的情形。
   * 所有 is_steady_key=1 字段同时满足 → 稳态窗；相邻/重叠稳态窗合并为最大连续段。
   *
   * 兼容性：窗长/步进仍来自 opts/app_settings（这是**扫描粒度**不是容差）；
   *   `opts.slopeTol/stdTol` 保留在签名里但**不再参与判定**（旧调用方传值无害），
   *   老窗记录（stats_json 无 `__meta`）按旧口径解读，不作错误处理——见 parseWindowStats。
   * 重跑幂等：先删除该批次既有 candidate 窗（confirmed/rejected 保留）。
   */
  detectSteadyWindows(batchId: number, opts?: SteadyWindowOptions, processScope?: string | null): { windows: SteadyWindow[]; keyFields: string[]; diagnostics: SteadyDiagnostics } {
    const context = this.prepareSteadyDetection(batchId, opts, processScope);
    return this.saveSteadyDetection(batchId, context, steadyChangeTimesByField(context.keySeries));
  }

  async detectSteadyWindowsInBackground(batchId: number, opts?: SteadyWindowOptions, processScope?: string | null) {
    const context = this.prepareSteadyDetection(batchId, opts, processScope);
    const stamp = (db: Database.Database) => (
      `${(db.prepare('SELECT total_changes() AS n').get() as { n: number }).n}:${db.pragma('data_version', { simple: true })}`
    );
    const initial = stamp(context.db);
    const changes = await new Promise<Map<string, number[]>>((resolve, reject) => {
      const worker = new Worker(path.join(__dirname, 'steady-change-worker.js'), { workerData: context.keySeries });
      const timer = setTimeout(() => {
        void worker.terminate();
        reject(new Error('稳态变点检测超时，当前回执没有产生新稳态窗'));
      }, 60_000);
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', code => {
        clearTimeout(timer);
        reject(new Error(`稳态变点线程没有返回结果（退出码 ${code}）`));
      });
    });
    if (getDatabase() !== context.db) throw new Error('数据库位置已更换，请重新检测稳态窗');
    if (stamp(context.db) === initial) return this.saveSteadyDetection(batchId, context, changes);

    // 后台等候期间可能有其他回执或档案改动。更新读取结果，只有关键序列实际改变才重做变点分析。
    const current = this.prepareSteadyDetection(batchId, opts, processScope);
    const sameSeries = context.keySeries.size === current.keySeries.size && [...context.keySeries].every(([field, before]) => {
      const after = current.keySeries.get(field);
      return after?.length === before.length && before.every((point, index) => point.tMs === after[index].tMs && point.v === after[index].v);
    });
    if (!sameSeries) throw new Error('回执的关键字段读数已变化，请重新检测稳态窗');
    return this.saveSteadyDetection(batchId, current, changes);
  }

  private prepareSteadyDetection(batchId: number, opts?: SteadyWindowOptions, processScope?: string | null) {
    const db = getDatabase();
    const receiptProcess = db.prepare('SELECT process_code FROM historian_import_batches WHERE batch_id=?').get(batchId) as
      { process_code: string | null } | undefined;
    if (!receiptProcess?.process_code) throw new Error(`批次 #${batchId} 缺少明确工艺，不能跨工艺识别稳态窗`);
    if (processScope && processScope.trim() !== receiptProcess.process_code) throw new Error('稳态识别工艺范围与回执工艺不一致');
    const alignmentService = new SteadyAlignmentService(db);
    const windowHours = opts?.windowHours ?? this.getConfiguredSteadyWindowHours();
    const stepMinutes = opts?.stepMinutes ?? parseFloat(this.getSetting('steady_step_minutes') ?? '30');
    if (!(windowHours > 0) || !(stepMinutes > 0)) throw new Error('稳态窗参数无效（窗长/步进必须 > 0）');

    // 后补对应由持久化重算作业接管，判稳不再运行旧映射回灌。

    // 工艺隔离根治：识别按工艺分区。每个字段经 field_dictionary.process_code 归属唯一工艺，
    //   process_code IS NULL 的字段视作「共享」（如全厂公用仪表），并入每个工艺桶的判稳门 + stats。
    const fpMap = this.fieldProcessMap(); // field_code → process_code|null
    // 1. 关键字段集 K（为空 → 阻断提示，不静默全选）
    const configuredProfiles = alignmentService.listProfiles();
    const profileRequiredFields = configuredProfiles.flatMap(profile => profile.required_fields);
    const allKeyFields = [...new Set([
      ...(db.prepare('SELECT field_code FROM field_dictionary WHERE is_steady_key = 1').all() as { field_code: string }[])
        .map(r => r.field_code),
      ...profileRequiredFields,
    ])].sort();
    if (allKeyFields.length === 0) {
      throw new Error('尚未指定任何稳态判定关键字段。请先在「工艺组态 → 字典管理 → 字段字典」中勾选参与稳态判定的关键字段（is_steady_key）');
    }
    // M7：按工艺必需稳态键（is_steady_required=1）。缺任一必需键 → 该工艺桶状态为
    //   INSUFFICIENT_DATA，不得生成 candidate 稳态窗（PLAN §8.3-12）。
    const requiredKeyFields = (db.prepare('SELECT field_code FROM field_dictionary WHERE is_steady_required = 1').all() as { field_code: string }[])
      .map(r => r.field_code);

    // 2. 加载该批次全部样本（按字段分组，时间升序）
    // Fresh detection consumes current receipt facts; the old confirmed window remains excluded downstream.
    const reader = createProcessHistorianReader(db, { processCode: receiptProcess.process_code, purpose: 'receipt' });
    const byField = new Map<string, { tMs: number; v: number }[]>();
    let tMinMs = Infinity, tMaxMs = -Infinity;
    for (const point of iterateHistorianReceiptPages(reader, batchId)) {
      if (!point.receiptContributions?.some(item => item.receiptId === batchId && item.supportsCanonical)) continue;
      const tMs = new Date(point.sampledAt).getTime();
      if (!Number.isFinite(tMs)) continue;
      const series = byField.get(point.fieldCode);
      if (series) series.push({ tMs, v: point.value });
      else byField.set(point.fieldCode, [{ tMs, v: point.value }]);
      if (tMs < tMinMs) tMinMs = tMs;
      if (tMs > tMaxMs) tMaxMs = tMs;
    }
    if (byField.size === 0) {
      // #17：区分"位号尚未映射"与"已映射但确无数据"，给可执行引导（已在上方自动回灌过一次）。
      const unmappedN = (db.prepare('SELECT COUNT(*) AS n FROM historian_unmapped_rows WHERE batch_id = ?')
        .get(batchId) as { n: number }).n;
      if (unmappedN > 0) {
        throw new Error(`批次 #${batchId} 仍有 ${unmappedN} 行数据的 DCS 位号未建立映射。请在「数据接入 → 导入流水线」打开本次回执，处理待对应位号；对应生效后重新识别稳态窗。`);
      }
      throw new Error(`批次 #${batchId} 没有任何已映射样本数据。请在「数据接入 → 导入流水线」核对本次回执是否已成功导入并完成位号对应，再重新识别稳态窗。`);
    }

    const missingKeys = allKeyFields.filter(k => !byField.has(k));
    if (missingKeys.length === allKeyFields.length) {
      throw new Error(`批次 #${batchId} 不含任何关键字段（${allKeyFields.join('、')}）的数据，无法做稳态判定`);
    }

    const keySeries = new Map(allKeyFields.flatMap(key => {
      const series = byField.get(key);
      return series ? [[key, series] as const] : [];
    }));
    return { db, alignmentService, configuredProfiles, windowHours, stepMinutes, fpMap, allKeyFields,
      requiredKeyFields, byField, keySeries, missingKeys, tMinMs, tMaxMs, scope: receiptProcess.process_code };
  }

  private saveSteadyDetection(batchId: number, context: ReturnType<HistorianImportService['prepareSteadyDetection']>, cpMsByField: Map<string, number[]>) {
    const { db, alignmentService, configuredProfiles, windowHours, stepMinutes, fpMap, allKeyFields,
      requiredKeyFields, byField, missingKeys, tMinMs, tMaxMs, scope } = context;
    const procOf = (f: string): string | null => fpMap.get(f) ?? null;
    const winMs = windowHours * 3_600_000;
    const stepMs = stepMinutes * 60_000;
    const toLocalIso = (ms: number) => formatLocalIso(new Date(ms));

    // 4. 解析目标工艺桶。共享键（process IS NULL）并入每个工艺桶门。
    const sharedKeys = allKeyFields.filter(k => procOf(k) === null);
    const procKeyMap = new Map<string, string[]>(); // process → 该工艺的关键字段
    for (const k of allKeyFields) { const p = procOf(k); if (p) { const a = procKeyMap.get(p) ?? []; a.push(k); procKeyMap.set(p, a); } }
    let targets: Array<string | null>;
    if (scope) targets = [scope];
    else {
      targets = [...new Set([...procKeyMap.keys(), ...configuredProfiles.map(profile => profile.process_code)])];
      if (targets.length === 0) targets = [null];
    } // 仅共享键 → 单一未分类桶

    // 单桶判稳扫描（双指针，每字段独立游标 + 失败归因诊断）。返回稳态合并段 + 字段诊断。
    const scanBucket = (gateKeysPresent: string[]): {
      merged: { startMs: number; endMs: number }[];
      diagFields: SteadyFieldDiagnostic[];
      windowsTotal: number;
    } => {
      const steadyFlags: { startMs: number; endMs: number }[] = [];
      const cursors = new Map<string, number>(gateKeysPresent.map(k => [k, 0]));
      const diag = new Map<string, { pass: number; insufficient: number; volatile: number; changepoint: number }>(
        gateKeysPresent.map(k => [k, { pass: 0, insufficient: 0, volatile: 0, changepoint: 0 }])
      );
      let windowsTotal = 0;
      for (let wStart = tMinMs; wStart + winMs <= tMaxMs + 1; wStart += stepMs) {
        const wEnd = wStart + winMs;
        windowsTotal++;
        let allSteady = gateKeysPresent.length > 0;
        for (const k of gateKeysPresent) {
          const arr = byField.get(k)!;
          const d = diag.get(k)!;
          let lo = cursors.get(k)!;
          while (lo < arr.length && arr[lo].tMs < wStart) lo++;
          cursors.set(k, lo);
          let hi = lo;
          while (hi < arr.length && arr[hi].tMs <= wEnd) hi++;
          const pts = arr.slice(lo, hi);
          if (pts.length < MIN_WINDOW_POINTS) { d.insufficient++; allSteady = false; continue; }
          // A3s 判据②：窗内（严格内部）含该字段的 PELT 变点 → 工况在窗中切换，非稳。
          //   放在 R 之前：变点信息更强，且 R 的中位数表决对"单次台阶"本就宽容。
          const cps = cpMsByField.get(k);
          if (cps && cps.some(c => c > wStart && c < wEnd)) { d.changepoint++; allSteady = false; continue; }
          // A3s 判据①：Cao–Rhinehart R 统计量（无量纲、免调参，见 steady-state-detector.ts）
          if (!isSteadySeries(pts.map(p => p.v)).steady) { d.volatile++; allSteady = false; continue; }
          d.pass++;
        }
        if (allSteady) steadyFlags.push({ startMs: wStart, endMs: wEnd });
      }
      const diagFields: SteadyFieldDiagnostic[] = gateKeysPresent.map(k => {
        const arr = byField.get(k)!;
        const d = diag.get(k)!;
        const fSpanMs = arr.length >= 2 ? arr[arr.length - 1].tMs - arr[0].tMs : 0;
        const estPerWin = fSpanMs > 0 ? Math.floor(arr.length * winMs / fSpanMs) : arr.length;
        return {
          field_code: k, points: arr.length,
          span_hours: Math.round((fSpanMs / 3_600_000) * 100) / 100,
          est_points_per_window: estPerWin, pass_windows: d.pass,
          fail_insufficient: d.insufficient, fail_volatile: d.volatile,
          fail_changepoint: d.changepoint,
          is_blocker: windowsTotal > 0 && d.pass === 0,
        };
      });
      const merged: { startMs: number; endMs: number }[] = [];
      for (const f of steadyFlags) {
        const last = merged[merged.length - 1];
        if (last && f.startMs <= last.endMs + stepMs) last.endMs = Math.max(last.endMs, f.endMs);
        else merged.push({ ...f });
      }
      return { merged, diagFields, windowsTotal };
    };

    // 5. 重跑幂等：删除目标工艺的既有 candidate 与 insufficient_data（指定工艺时同时清理历史遗留的 NULL）
    if (scope) db.prepare("DELETE FROM steady_state_windows WHERE batch_id = ? AND status IN ('candidate','insufficient_data') AND (process_code = ? OR process_code IS NULL)").run(batchId, scope);
    else db.prepare("DELETE FROM steady_state_windows WHERE batch_id = ? AND status IN ('candidate','insufficient_data')").run(batchId);

    // V6.7 J14：稳态窗的血缘来源**从它所属的导入回执继承**。
    // 与 historian_samples 同一口径：「这批数据什么来源」是回执的属性，
    // 不在这里写字面量（写了迟早与回执分家）。取不到时退回列默认值，绝不因血缘缺失而失败。
    const insert = db.prepare(`INSERT INTO steady_state_windows
      (batch_id, win_start, win_end, stats_json, status, process_code, data_origin)
      VALUES (?, ?, ?, ?, ?, ?,
        COALESCE((SELECT data_origin FROM historian_import_batches WHERE batch_id = ?), 'LEGACY_EXISTING'))`);
    const findRejectedWindow = db.prepare(`SELECT 1 FROM steady_state_windows
      WHERE status='rejected' AND batch_id=? AND win_start=? AND win_end=? AND process_code IS ? LIMIT 1`);
    const out: SteadyWindow[] = [];
    const allDiagFields: SteadyFieldDiagnostic[] = [];
    const missingUnion = new Set<string>(missingKeys);
    let windowsTotalAgg = 0;
    const activeKeysUnion = new Set<string>();

    const regimesByBucket = new Map<string | null, OperatingRegime[]>();

    db.transaction(() => {
      for (const P of targets) {
        // 本桶判稳门：本工艺关键字段 + 共享键（P=null 桶仅用共享键）
        const profileRequirement = alignmentService.resolveRequirement(P, null, 'DEFAULT');
        const gateKeys = (P === null)
          ? sharedKeys
          : [...new Set([...(procKeyMap.get(P) ?? []), ...sharedKeys, ...profileRequirement.required_fields])];
        const gatePresent = gateKeys.filter(k => byField.has(k));
        for (const k of gatePresent) activeKeysUnion.add(k);
        for (const k of gateKeys) if (!byField.has(k)) missingUnion.add(k);
        if (gatePresent.length === 0) continue; // 本桶无任何关键字段数据 → 跳过
        // M7：本桶必需键（is_steady_required=1 且属于本工艺或共享）缺任一条 →
        //   生成 INSUFFICIENT_DATA 状态窗，不继续用剩余字段判稳形成候选（F-32）。
        const bucketRequired = profileRequirement.source === 'EXPLICIT_PROFILE'
          ? profileRequirement.required_fields
          : requiredKeyFields.filter(k => {
            const p = procOf(k);
            return P === null ? p === null : (p === P || p === null);
          });
        const missingRequired = bucketRequired.filter(k => !byField.has(k));
        const profileBlockingIssues = profileRequirement.issues.filter(item => item.blocking);
        if (missingRequired.length > 0 || profileBlockingIssues.length > 0) {
          const insStats: Record<string, unknown> = {
            [STEADY_META_KEY]: {
              method: STEADY_METHOD_ID,
              status_reason: 'INSUFFICIENT_DATA',
              i4_contract: STEADY_ALIGNMENT_CONTRACT,
              alignment_status: 'BLOCKED',
              requirement_profile_id: profileRequirement.profile_id,
              missing_required_keys: missingRequired,
              required_keys: bucketRequired,
              alignment_reason_codes: [
                ...(missingRequired.length > 0 ? ['REQUIRED_STEADY_FIELD_MISSING'] : []),
                ...profileBlockingIssues.map(item => item.code),
              ],
              alignment_reason_detail: [
                ...(missingRequired.length > 0 ? [`缺少必需稳态字段：${missingRequired.join(',')}`] : []),
                ...profileBlockingIssues.map(item => item.detail),
              ],
              window_hours: windowHours,
              detected_at: new Date().toISOString(),
            },
          };
          insert.run(batchId, toLocalIso(tMinMs), toLocalIso(tMaxMs), JSON.stringify(insStats), 'insufficient_data', P, batchId);
          continue; // 不生成 candidate 窗
        }
        const { merged, diagFields, windowsTotal } = scanBucket(gatePresent);
        allDiagFields.push(...diagFields);
        if (windowsTotal > windowsTotalAgg) windowsTotalAgg = windowsTotal;
        // A3s：本桶工况分段（多字段变点归并到同一时间轴），窗记录其所属工况序号，
        //   供 Wave 4 Mondrian 分组 conformal 与模型资格门的"工况覆盖"证据取用。
        const bucketSeries = new Map<string, { tMs: number; v: number }[]>();
        for (const k of gatePresent) bucketSeries.set(k, byField.get(k)!);
        const regimes = segmentOperatingRegimes(bucketSeries, { changesByField: cpMsByField });
        regimesByBucket.set(P, regimes);
        const blockedSegments: Array<{ startMs: number; endMs: number; assessment: ReturnType<SteadyAlignmentService['assessWindow']> }> = [];
        for (const seg of merged) {
          const fieldPoints: Record<string, number> = {};
          for (const field of gatePresent) {
            fieldPoints[field] = byField.get(field)?.filter(point => point.tMs >= seg.startMs && point.tMs <= seg.endMs).length ?? 0;
          }
          const assessment = alignmentService.assessWindow({
            processCode: P,
            startIso: toLocalIso(seg.startMs),
            endIso: toLocalIso(seg.endMs),
            observedFieldCodes: gatePresent,
            fieldPoints,
          });
          if (assessment.status === 'BLOCKED') {
            blockedSegments.push({ startMs: seg.startMs, endMs: seg.endMs, assessment });
            continue;
          }
          // stats 仅纳入本工艺字段 + 共享字段（杜绝跨工艺字段串入同一窗）
          const stats: Record<string, FieldWindowStats | SteadyWindowMeta> = {};
          for (const [field, arr] of byField) {
            const fp = procOf(field);
            if (P === null ? fp !== null : (fp !== P && fp !== null)) continue;
            const pts = arr.filter(p => p.tMs >= seg.startMs && p.tMs <= seg.endMs);
            if (pts.length < 2) continue;
            const st: FieldWindowStats = linregStats(pts);
            if (gatePresent.includes(field)) {
              // 判稳门字段附带 R 统计量证据（三层披露 L2 用；非门字段不重复算）
              const v = isSteadySeriesDensityInvariant(pts.map(p => p.v));
              st.r_stat = v.r_norm !== null ? Math.round(v.r_norm * 1000) / 1000 : null;
              st.r_steady = v.steady;
            }
            stats[field] = st;
          }
          // A3s 方法标识（向后兼容：老记录无 __meta，读取端按 legacy 口径解读，不报错）
          stats[STEADY_META_KEY] = {
            method: STEADY_METHOD_ID,
            segmentation: SEGMENT_METHOD_ID,
            r_critical: CR_R_CRITICAL,
            lambda: [CR_LAMBDA1, CR_LAMBDA2, CR_LAMBDA3],
            regime_index: regimeIndexAt(regimes, seg.startMs),
            regime_total: regimes.length,
            window_hours: windowHours,
            detected_at: new Date().toISOString(),
            i4_contract: STEADY_ALIGNMENT_CONTRACT,
            alignment_status: assessment.status,
            alignment_policy_sha256: assessment.alignment_policy_sha256,
            requirement_profile_id: assessment.requirement.profile_id,
            required_fields: assessment.requirement.required_fields,
            missing_required_fields: [],
            event_ids: assessment.event_ids,
            event_blockers: assessment.event_blockers,
            sampling_periods_s: assessment.sampling_periods_s,
            lag_policy_sha256: null,
            feature_schema_hash: WINDOW_FEATURE_SCHEMA_CURRENT_HASH,
            alignment_reason_codes: assessment.issues.map(item => item.code),
            alignment_reason_detail: assessment.issues.map(item => item.detail),
          };
          const winStart = toLocalIso(seg.startMs);
          const winEnd = toLocalIso(seg.endMs);
          // Rechecking must not resurrect an operator-rejected interval; identity includes
          // receipt, exact bounds, and process bucket so unrelated windows remain eligible.
          if (findRejectedWindow.get(batchId, winStart, winEnd, P)) continue;
          const info = insert.run(batchId, winStart, winEnd, JSON.stringify(stats), 'candidate', P, batchId);
          out.push({
            window_id: info.lastInsertRowid as number,
            batch_id: batchId, win_start: winStart, win_end: winEnd,
            stats_json: JSON.stringify(stats), status: 'candidate',
            task_id: null, created_at: new Date().toISOString(), process_code: P,
          });
        }
        for (const blocked of blockedSegments) {
          const assessment = blocked.assessment;
          const blockedStats = {
            [STEADY_META_KEY]: {
              method: STEADY_METHOD_ID,
              segmentation: SEGMENT_METHOD_ID,
              r_critical: CR_R_CRITICAL,
              lambda: [CR_LAMBDA1, CR_LAMBDA2, CR_LAMBDA3] as [number, number, number],
              regime_index: regimeIndexAt(regimes, blocked.startMs),
              regime_total: regimes.length,
              window_hours: windowHours,
              detected_at: new Date().toISOString(),
              i4_contract: STEADY_ALIGNMENT_CONTRACT,
              alignment_status: 'BLOCKED' as const,
              alignment_policy_sha256: assessment.alignment_policy_sha256,
              requirement_profile_id: assessment.requirement.profile_id,
              required_fields: assessment.requirement.required_fields,
              missing_required_fields: [],
              event_ids: assessment.event_ids,
              event_blockers: assessment.event_blockers,
              sampling_periods_s: assessment.sampling_periods_s,
              lag_policy_sha256: null,
              feature_schema_hash: WINDOW_FEATURE_SCHEMA_CURRENT_HASH,
              alignment_reason_codes: assessment.issues.map(item => item.code),
              alignment_reason_detail: assessment.issues.map(item => item.detail),
            },
          };
          insert.run(batchId, toLocalIso(blocked.startMs), toLocalIso(blocked.endMs), JSON.stringify(blockedStats), 'insufficient_data', P, batchId);
        }
      }
      db.prepare("UPDATE historian_import_batches SET status = 'processed' WHERE batch_id = ?").run(batchId);
    })();

    // 关键字段 code → 中文显示名映射（前端 0 候选提示前缀展示人话名）
    const fieldLabels: Record<string, string> = {};
    for (const r of db.prepare(
      `SELECT field_code, field_name FROM field_dictionary WHERE field_code IN (${allKeyFields.map(() => '?').join(',')})`
    ).all(...allKeyFields) as { field_code: string; field_name: string | null }[]) {
      fieldLabels[r.field_code] = r.field_name || r.field_code;
    }
    const diagnostics: SteadyDiagnostics = {
      windows_total: windowsTotalAgg,
      min_window_points: MIN_WINDOW_POINTS,
      missing_keys: [...missingUnion],
      fields: allDiagFields,
      field_labels: fieldLabels,
    };

    return { windows: out, keyFields: [...activeKeysUnion], diagnostics };
  }

  /**
   * 工艺隔离根治：回填存量稳态窗的 process_code（启动时调用，仅触 process_code IS NULL 行）。
   * 据 stats_json 中字段的 field_dictionary.process_code 反推：唯一非空工艺 → 回填；
   * 跨工艺/全未分类 → 保持 NULL（不臆断）。返回回填条数。幂等：已回填行不再触及。
   */
  backfillSteadyWindowProcess(): number {
    const db = getDatabase();
    let n = 0;
    try {
      const fpMap = this.fieldProcessMap();
      const rows = db.prepare("SELECT window_id, stats_json FROM steady_state_windows WHERE process_code IS NULL").all() as { window_id: number; stats_json: string }[];
      const upd = db.prepare('UPDATE steady_state_windows SET process_code = ? WHERE window_id = ?');
      db.transaction(() => {
        for (const r of rows) {
          // A3s：走统一解析（老窗无 __meta 照常回填；新窗的 __meta 不参与工艺反推）
          const { fields: stats } = parseWindowStats(r.stats_json);
          const procs = new Set<string>();
          for (const f of Object.keys(stats)) { const p = fpMap.get(f) ?? null; if (p) procs.add(p); }
          if (procs.size === 1) { upd.run([...procs][0], r.window_id); n++; }
        }
      })();
    } catch { /* 回填失败不阻断启动 */ }
    return n;
  }

  getConfiguredSteadyWindowHours(): number {
    return parseFloat(this.getSetting('steady_window_hours') ?? '2');
  }

  private getSetting(key: string): string | null {
    try {
      const row = getDatabase().prepare('SELECT setting_value FROM app_settings WHERE setting_key = ?').get(key) as { setting_value: string } | undefined;
      return row?.setting_value ?? null;
    } catch { return null; }
  }

  // ════ #13 历史库取数按工艺隔离 ════════════════════════════════════════════════
  // historian_samples.field_code 全局唯一，每个字段经 field_dictionary.process_code 归属
  // 唯一工艺。稳态窗/配对样本入 ML 池时若不按工艺路由，全部落入默认 needle_coke 池且
  // 特征行跨工艺串味（与 #18/#25 P4 ML 按工艺隔离同源）。以下两件工具支撑分桶路由。

  /** 字段 → 所属工艺（process_code，NULL=未分类）映射，单次查全表 */
  private fieldProcessMap(): Map<string, string | null> {
    const m = new Map<string, string | null>();
    for (const r of this.databaseProvider().prepare('SELECT field_code, process_code FROM field_dictionary').all() as { field_code: string; process_code: string | null }[]) {
      m.set(r.field_code, r.process_code ?? null);
    }
    return m;
  }

  /**
   * 求数据键（含 `{field}__std` 等派生列）的归属工艺：先按全键查字典；查不到再剥离
   * 末段 `__suffix`（如 `__std`）按基字段查（兼容 #8 改名前缀 `pc__field` 含 `__` 的情形）。
   */
  private keyProcess(key: string, fp: Map<string, string | null>): string | null {
    return keyProcessForTest(key, fp);
  }

  /**
   * 将一条扁平样本（field→value，含 `_` 前缀元字段）按字段所属工艺分桶。
   * 单一（或零）非空工艺 → 原样单桶（key=该工艺或 undefined），与历史行为一致；
   * 跨工艺 → 每工艺一桶，仅纳入本工艺字段 + 未分类(NULL)字段（NULL 视作共享，并入各桶）。
   * 桶 key=undefined → ML 默认 needle_coke 池（沿用既有兜底）。
   */
  private splitSampleByProcess(
    sample: Record<string, unknown>,
    fp: Map<string, string | null>
  ): Map<string | undefined, Record<string, unknown>> {
    return splitSampleByProcessForTest(sample, fp);
  }

  listWindows(batchId?: number, status?: string, processCode?: string | null): SteadyWindow[] {
    const db = getDatabase();
    const conds: string[] = [];
    const args: unknown[] = [];
    if (batchId) { conds.push('batch_id = ?'); args.push(batchId); }
    if (status) { conds.push('status = ?'); args.push(status); }
    // 工艺隔离根治：指定工艺时只返回本工艺窗 + 历史遗留未分类窗（process_code IS NULL），
    //   后者经 backfillSteadyWindowProcess 已尽量回填；仍 NULL 者为跨工艺/无归属，作共享展示。
    if (processCode && String(processCode).trim()) { conds.push('(process_code = ? OR process_code IS NULL)'); args.push(String(processCode).trim()); }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    return db.prepare(`SELECT * FROM steady_state_windows ${where} ORDER BY win_start DESC`).all(...args) as SteadyWindow[];
  }

  rejectWindow(windowId: number): boolean {
    return getDatabase().prepare("UPDATE steady_state_windows SET status = 'rejected' WHERE window_id = ? AND status = 'candidate'").run(windowId).changes > 0;
  }

  // ════ 候选确认 → 样本/任务生成 ═══════════════════════════════════════════════

  /**
   * 确认稳态窗。
   * mode='ml_pool'：窗 stats → ML 训练样本（特征 = 各字段 mean + `{field}__std`），
   *   经 mlBridgeService.trainFromSamples（/train → add_samples）进数据池；
   *   labels 可选（{windowId: {labelField: value}}，等化验数据 P0-D3 配对前可手填）。
   * mode='task'：每窗生成一条 draft 任务，按图谱节点绑定（cp_graph_node_metrics）
   *   分组写入六层任务表（importSubgraph 同构），actual=mean；无绑定字段归入
   *   "历史导入"兜底装置区域。
   */

  /**
   * V6.7 J29：**入池训练前必须声明特征/标签列。**
   *
   * G0 行业包平台化时删掉了 Python 侧"无 schema 就按针状焦硬编码列猜"的回退（那是对的），
   * 但删掉之后只有「从归档任务训练」那条路补上了 `setSchema`；
   * 数据接入这两条入池路径（稳态窗确认、化验时滞配对）**一条都没有**。
   * 于是首客真机上 1351 条配对样本入池后训练直接失败：
   *   「未配置 Schema（特征/标签列）。请先在「ML 服务监控 → 指标角色配置」中选择…」
   * ——而客户点的是数据接入里的「提交配对入池」，界面上从未提过还要先去另一个页面配 Schema，
   * 「指标角色配置」卡片本身还写着"不手动配置就会自动检测"（那句话已经不成立）。
   *
   * 角色判定不靠猜：标签 = 字段字典里 `field_category` 为 product/intermediate 的字段
   * （与 `pairLabelsWithFeatures` 选标签的口径同源），其余入选字段为特征。
   * 下划线开头的血缘/治理键不是测点，一律不进 schema。
   */
  private async declareTrainingSchema(
    db: ReturnType<typeof getDatabase>,
    processCode: string | undefined,
    samples: Record<string, unknown>[],
  ): Promise<EffectiveValidation | null> {
    const keys = samples.flatMap(sample => Object.keys(sample));
    const { featureCols, labelCols } = splitTrainingSchemaColumns(db, keys);
    // 说不清角色（没有标签或没有特征）就不声明：让下游如实报"未配置 Schema"，
    // 而不是随便凑一个 schema 把训练糊过去。
    if (labelCols.length === 0 || featureCols.length === 0) return null;
    const { buildMonotonicMap, getConfiguredMlValidation } =
      require('../main/ipc/ml-training') as typeof import('../main/ipc/ml-training');
    // Z1 D1 第六堵墙（负责人裁定）：按批次留出遇到无批次样本（文件导入不绑批次）时本次改用时间滚动留出
    const validation = effectiveValidationForSamples(getConfiguredMlValidation(processCode), samples);
    await mlBridgeService.setSchema(
      featureCols, labelCols, buildMonotonicMap(featureCols, labelCols),
      undefined, undefined, undefined, processCode, validation,
      { version: WINDOW_FEATURE_SCHEMA_VERSION, hash: WINDOW_FEATURE_SCHEMA_CURRENT_HASH },
    );
    return validation;
  }

  async confirmWindows(
    windowIds: number[],
    mode: 'ml_pool' | 'task' | 'file_task',
    extra?: {
      labels?: Record<number, Record<string, number>>; operatorName?: string; operatorUserId?: number | null;
      /** V6.8 S3-c（R22）：仅数据引擎传——B 级数据按 R28 由系统自动准入并审计（A 自动，C / D 照旧拒）。 */
      trainingApproval?: { approvedBy: string; note: string };
    }
  ): Promise<{
    confirmed: number; taskIds?: number[]; mlTotal?: number;
    /** J28：入池成功但训练没成的逐工艺记录（界面据此给下一步，不再静默）。 */
    training_shortfalls?: Array<{ processCode: string | null; message: string; timedOut: boolean }>;
    warning?: string; warning_item?: ServiceMessageItem;
    /** Q3：稳态窗 → 生产批次链接结果汇总（歧义/无匹配都是操作员待办，不是静默丢弃）。 */
    batch_link?: SteadyLinkSummary;
  }> {
    if (!Array.isArray(windowIds) || windowIds.length === 0) throw new Error('未选择任何稳态窗');
    const db = getDatabase();
    const windows = windowIds
      .map(id => db.prepare("SELECT * FROM steady_state_windows WHERE window_id = ? AND status = 'candidate'").get(id) as SteadyWindow | undefined)
      .filter((w): w is SteadyWindow => !!w);
    if (windows.length === 0) throw new Error('所选窗均不存在或已处理（仅 candidate 状态可确认）');

    // B1 的普通任务入口与 J85 的批次确认门保持分离：文件来源任务必须由单独按钮显式选择，
    // 其值仍只走 fillTaskFromWindowStats 与同事务派生血缘，不伪造成已确认批次事实。
    if (mode === 'file_task') return this.createFileSourceTasksFromWindows(db, windows, extra);

    if (mode === 'ml_pool') {
      // #13：按字段所属工艺分桶路由（杜绝全部落默认 needle_coke 池 + 特征行跨工艺串味）
      const fp = this.fieldProcessMap();
      // P2-03：标签字段集（产品/中间产物）。ml_pool 样本若无任一标签列 → 入池只有特征、训不出目标模型，
      //   形成「导入成功但训练样本为空（无目标）」的隐性缺口，确认后回传 warning 提示用户先做时滞配对。
      const labelFieldSet = new Set<string>(
        (db.prepare("SELECT field_code FROM field_dictionary WHERE field_category IN ('product','intermediate')")
          .all() as { field_code: string }[]).map(r => r.field_code)
      );
      let anyLabel = false;
      const byProcess = new Map<string | undefined, Record<string, unknown>[]>();
      // J30：窗 → 所属生产批次。分组验证（group_batch）要的就是这个身份；
      // 没有它，稳态窗样本在分组列上是空值，而 Python 侧**只要有一条空分组就判整批验证不可用**
      //（那条严格是对的：空分组会让"同批次不得跨训练/验证集"的判定失效）。
      //
      // 判据必须**现算**，不能查 batch_process_windows 的链接行：链接行是在本次确认的
      // 后续事务里才写的，此刻还查不到——第一版就这么写的，结果窗样本分组键是 null，
      // 整批 2724 条样本的交叉验证全部不可用（真机实测 validation_available=false）。
      // 与链接服务共用同一个包含关系判据，避免同一判据写两遍迟早分家。
      const windowBatchIds = new Map<number, string | null>();
      for (const w of windows) {
        windowBatchIds.set(w.window_id, findContainingProductionBatch(db, w).batchId);
      }
      for (const w of windows) {
        const { fields: stats, meta } = parseWindowStats(w.stats_json); // A3s：剔除 __meta，老窗按 legacy 口径正常读
        const sample: Record<string, unknown> = {
          _sample_weight: 1,
          _source: 'historian',
          _data_origin: w.data_origin || 'LEGACY_EXISTING',
          _steady_state_window_id: w.window_id,
          _production_batch_id: windowBatchIds.get(w.window_id) ?? null,
          // Z1 D1 第六堵墙：无批次样本按时间滚动留出验证，窗结束时刻即样本时间
          _sampled_at: w.win_end,
          _sampled_at_source: 'steady_window',
          _window_start: w.win_start,
          _window_end: w.win_end,
        };
        // B1c：将 A3s 的 PELT 分段带入训练池，供 Mondrian CQR 逐工况校准。
        if (typeof meta?.regime_index === 'number') sample.regime_index = meta.regime_index;
        for (const [field, st] of Object.entries(stats)) {
          sample[field] = st.mean;
          sample[`${field}__std`] = st.std;
          if (labelFieldSet.has(field)) anyLabel = true;
        }
        const labels = extra?.labels?.[w.window_id];
        if (labels) {
          for (const [k, v] of Object.entries(labels)) {
            const num = parseFloat(String(v));
            if (!isNaN(num)) { sample[k] = num; anyLabel = true; }
          }
        }
        for (const [pc, sub] of this.splitSampleByProcess(sample, fp)) {
          let arr = byProcess.get(pc);
          if (!arr) { arr = []; byProcess.set(pc, arr); }
          arr.push(sub);
        }
      }
      // 逐工艺写入对应模型池；任一桶失败即抛错（不落 confirmed，可重试）
      // V6.1 M6：入池即训练（Python /train 收样本并训练），因此必须过统一正式训练闸门——
      // 冻结数据集 candidate → 质量准入 → 原子消费 → model_training_runs 收据，再调 ML。
      let mlTotal = 0;
      /** J28：入池成功但训练没成的如实记录，返回给界面提示下一步。 */
      const trainingShortfalls: Array<{ processCode: string | null; message: string; timedOut: boolean }> = [];
      for (const [pc, subs] of byProcess) {
        const gate = openGateForConfirm(db, extra?.trainingApproval, {
          processCode: pc || 'needle_coke',
          sourceKind: 'steady_window',
          sourceReference: `steady_window:${windows.map(w => w.window_id).sort((a, b) => a - b).join(',')}`,
          // J21：质量准入按**本数据集真正用到的导入回执**去查等级；稳态窗自带回执号。
          entities: assessableEntitiesForFeatureKeys(
            db, subs.flatMap(s => Object.keys(s)), windows.map(w => w.batch_id)),
          facts: {
            sample_count: subs.length,
            window_ids: windows.map(w => w.window_id).sort((a, b) => a - b),
            import_receipt_ids: [...new Set(windows.map(w => w.batch_id).filter(id => id != null))]
              .sort((a, b) => Number(a) - Number(b)),
          },
          createdBy: extra?.operatorName || '系统',
          // J86：候选来源必须继承稳态窗/导入回执的实际来源，不能让新导入数据
          // 因训练闸门未显式传值而回落成 LEGACY_EXISTING。
          dataOrigin: mergeTrainingDataOrigins(subs.map(sample => sample._data_origin)),
          // V6.7 J39：**训练发起人必须进收据**。IPC 早就把 operatorUserId 注进 extra 了
          // （P0-#2 归属服务端权威），这里却没往下传 ⇒ 收据的 created_by_user_id 恒为 NULL、
          // created_by_name 恒为「系统」。后果不是少记一个字段：模型晋级的职责分离判据
          // （训练者 ≠ 验证者）拿不到训练者，只能回退到**注册人**头上——判据对的不是真人。
          actorUserId: extra?.operatorUserId ?? null,
          purpose: 'FORMAL',
          // V6.7 J34：收据必须声明**本次训练用的特征列与目标列**。
          // 注册闸第一步就查它（`训练配置未声明特征/目标字段，注册已阻断`），
          // 而数据接入的两条入池路径原先只写 entry/purpose/admission_*，
          // ⇒ **走数据接入链训出来的模型永远注册不了**，M6 在真实客户环境不可达。
          // 列表用 J29 那个唯一入口现算，和随后 declareTrainingSchema 送给侧车的是同一份，
          // 免得收据说一套、侧车训另一套。
          trainingConfig: { entry: "confirmWindows('ml_pool')", ...trainingSchemaFacts(db, subs) },
        });
        let res;
        // Z1 D1 第六堵墙：本次实际采用的验证口径（无批次样本时改用时间滚动留出），写进收据
        let effectiveValidation: EffectiveValidation | null = null;
        try {
          // V6.7 J30 现场：侧车冷启动的 prewarm 会在 import xgboost 之后去"恢复已持久化模型"，
          // 那一步要按信任清单校验 data_pool.json。若此时我们正好在写新池（整池替换 8.3MB），
          // 读侧就会撞上"池已换、清单还没重签完"的一瞬，训练直接失败在
          // 「ML 工件哈希不匹配: data_pool.json」——而事后磁盘上池与清单其实逐位一致。
          // 侧车侧已把读写互斥补上（training.py 的 _restore_persisted_model 持 _artifact_lock），
          // 这里再加一道顺序防护：**预热没结束就不往池里写**。两者都不是"放宽校验"。
          // 只在"确实正在预热"时等：先探一次状态。
          // 直接无条件 waitForTrainStatusReady 会在侧车根本没起来时走满整个冷启动预算
          // （240s），让入池白卡四分钟——而那种情况下等待毫无意义，训练那侧会如实报错。
          try {
            const warmState = await mlBridgeService.getTrainStatus(pc);
            if (warmState.service_state === 'alive' || warmState.service_state === 'warming') {
              await mlBridgeService.waitForTrainStatusReady(pc);
            }
          } catch (warmError) {
            log.warn(`[J30] 工艺 ${pc || '-'} 预热状态探测失败，仍继续入池：${warmError instanceof Error ? warmError.message : String(warmError)}`);
          }
          // J29：声明失败不得打断入池——与 ipc/ml.ts 同口径（log 后继续），
          // 训练那一侧会如实报「未配置 Schema」，由 J28 的收据带给用户。
          try {
            effectiveValidation = await this.declareTrainingSchema(db, pc, subs);
          } catch (schemaError) {
            log.warn(`[J29] 工艺 ${pc || '-'} 声明训练 Schema 失败，继续入池：${schemaError instanceof Error ? schemaError.message : String(schemaError)}`);
          }
          res = await mlBridgeService.trainFromSamples(subs, pc, gate.run.trainingRunId, false,
            WINDOW_FEATURE_SCHEMA_CURRENT_HASH);
        } catch (e) {
          finishTrainingRun(db, { runId: gate.run.runId, ok: false, actorName: extra?.operatorName || '系统',
            failureReason: e instanceof Error ? e.message : String(e) });
          throw e;
        }
        if (!res.ok) {
          finishTrainingRun(db, {
            runId: gate.run.runId, ok: false, actorName: extra?.operatorName || '系统',
            metrics: { added: res.added ?? null, total: res.total ?? null },
            failureReason: res.error || 'ML 数据池写入失败',
          });
          throw new Error(`ML 数据池写入失败${pc ? `（工艺 ${pc}）` : ''}: ${res.error || '未知错误'}（请确认 ML 服务在线）`);
        }
        // J28：`/train` 只保证**入池**成功，训练在侧车后台线程里跑。
        // 收据必须写训练的真实结果，否则"样本不足根本没训"会被记成 validated。
        const outcome = await mlBridgeService.awaitTrainingOutcome(pc);
        // J36：训练成功才有工件；失败时不去要，免得把上一次训练的工件当成这次的。
        const trainingVersion = outcome.trained
          ? await mlBridgeService.trainingVersionFor(gate.run.trainingRunId, pc)
          : null;
        finishTrainingRun(db, {
          runId: gate.run.runId, ok: outcome.trained, actorName: extra?.operatorName || '系统',
          // V6.7 J36：训练产物清单从侧车取回（只有它知道工件在哪），
          // 指标按注册闸要的 status/version 两层摆好；取不到就保持平铺、由注册闸如实报缺。
          ...(() => {
            const shaped = registrableMetrics({
              targetMetrics: { added: res.added ?? null, total: res.total ?? null, ...outcome.metrics },
              version: trainingVersion, trainingRunId: gate.run.trainingRunId, sampleCount: subs.length,
            });
            return { metrics: shaped.metrics, artifactPaths: shaped.artifactPaths ?? undefined };
          })(),
          // V6.7 J35：把"这份数据集过了训练准入闸"如实写成数据集验证收据。
          // 不写它，模型注册第一关就断在「数据集验证收据与训练数据哈希不一致」——
          // 而这个形状此前**只有测试夹具造过**，产品三条入口一条都没产出过。
          validation: { ...datasetValidationReceipt(db, gate.run.runId, gate.run.admission), ...validationReceiptFields(effectiveValidation) },
          failureReason: outcome.trained ? null
            : (outcome.timedOut ? `训练未在预算内完成：${outcome.message}` : outcome.message || '训练未完成'),
        });
        if (!outcome.trained) trainingShortfalls.push({ processCode: pc || null, message: outcome.message, timedOut: outcome.timedOut });
        mlTotal = res.total ?? mlTotal;
      }
      // ML 写入成功后才落 confirmed 标记。
      // Q3：确认与"稳态窗 → 生产批次"链接必须同事务——链接是化验配对、六步状态、
      // 批次质量摘要和就绪度四条下游链的唯一依据，确认成功而链接丢失会让它们全部静默恒空。
      const links: SteadyWindowLinkResult[] = [];
      db.transaction(() => {
        for (const w of windows) {
          db.prepare("UPDATE steady_state_windows SET status = 'confirmed' WHERE window_id = ?").run(w.window_id);
          links.push(linkSteadyWindowToProductionBatch(db, w.window_id));
        }
      })();
      const batch_link = summarizeSteadyLinks(links);
      // 归属歧义比"没有标签"更要紧：它意味着这些窗的训练样本无法证明批次隔离，
      // 因此优先提示，且**不**自动选一个批次了事。
      const shortfallTpl = '样本已入训练数据池，但本次没有训练出模型：{reason}。继续确认更多稳态窗或补做化验时滞配对，样本量达标后会自动训练。';
      const ambiguousTpl = '有稳态窗同时落在多个生产批次的生产周期内，已拒绝自动归属。请先在「批次组装」把生产周期边界改准，否则这些窗无法用于按批次分组的训练。';
      const noLabelTpl = '这些稳态窗未包含任何产品质量标签（产品/中间产物字段），仅特征入池不会训练出预测目标。建议先在「化验时滞配对」补标签后再训练。';
      // J28：训练没成是**最要紧**的一条，优先于归属歧义与无标签提示——
      // 用户点的就是"确认为训练样本"，结果没训出模型，这件事不能只写进日志。
      // H13：**没有任何产品质量标签时，训练没成的根因就是缺标签**——此时「样本不足 / 无目标」只是它的后果，
      // 更具体、可操作的提示是 noLabelTpl（去做化验时滞配对）。J28 把 shortfall 无条件排第一，
      // 使 P2-03 的无标签提示在实际流程里永远不可达（无标签必训不成 → 总被 shortfall 盖住）。
      // 有标签却训不成（样本量不够等）才按 J28 优先报 shortfall；shortfall 本身仍完整随 training_shortfalls 返回。
      const shortfallReason = trainingShortfalls.length > 0 && anyLabel
        ? (trainingShortfalls[0].message || (trainingShortfalls[0].timedOut ? '训练未在预算内完成' : '训练未完成'))
        : null;
      const warningTpl = shortfallReason ? shortfallTpl
        : (batch_link.ambiguous > 0 ? ambiguousTpl : (anyLabel ? null : noLabelTpl));
      const warningParams: Record<string, string | number> = shortfallReason ? { reason: shortfallReason } : {};
      const warning = warningTpl
        ? (shortfallReason ? shortfallTpl.replace('{reason}', shortfallReason) : warningTpl)
        : undefined;
      const warning_item = warningTpl ? { tpl: warningTpl, params: warningParams } : undefined;
      return { confirmed: windows.length, mlTotal, warning, warning_item, batch_link, training_shortfalls: trainingShortfalls };
    }

    // mode='task'
    const { taskRepository } = require('../repositories/task-repository') as typeof import('../repositories/task-repository');
    const { TaskType, TaskSource, ConfidentialityLevel } = require('../shared/enums') as typeof import('../shared/enums');
    const fp = this.fieldProcessMap(); // #13：窗字段所属工艺 → 落定生成任务的 process_code
    const taskIds: number[] = [];
    const taskModeLinks: SteadyWindowLinkResult[] = [];
    for (const w of windows) {
      const { fields: stats } = parseWindowStats(w.stats_json); // A3s：同上，__meta 不得落成幻影测点
      // B1 放开的是普通文件来源任务创建；稳态窗的“确认并建任务”仍属于批次证据操作，
      // 正式模式必须在这条专用入口内绑定唯一、已确认批次，不能借通用建任务规则绕过。
      const productionBatch = findContainingProductionBatch(db, w);
      if (isProductionMode(db) && (!productionBatch.batchId || productionBatch.ambiguous)) {
        throw new Error(productionBatch.ambiguous
          ? '正式模式下该稳态窗匹配多个生产批次，无法创建批次任务'
          : '正式模式下确认稳态窗并建任务必须绑定已确认的生产批次');
      }
      if (isProductionMode(db) && productionBatch.batchId) {
        const batchStatus = db.prepare('SELECT status FROM production_batches WHERE id=?')
          .get(productionBatch.batchId) as { status: string } | undefined;
        if (!batchStatus || batchStatus.status !== 'confirmed') {
          throw new Error('正式模式下确认稳态窗并建任务只能绑定已确认的生产批次');
        }
      }
      // #13：先从窗内字段确定唯一工艺，再把工艺归属随任务创建一并落库。
      // 跨工艺或全未分类仍保持 NULL，不能靠时间窗或调用方名称臆断。
      const wProcs = new Set<string>();
      for (const field of Object.keys(stats)) { const p = fp.get(field); if (p) wProcs.add(p); }
      const processCode = wProcs.size === 1 ? [...wProcs][0] : null;
      const task = taskRepository.createTask({
        task_name: `历史稳态窗 ${w.win_start.replace('T', ' ')} ~ ${w.win_end.slice(11)}`,
        task_type: TaskType.CURRENT_OPTIMIZATION,
        task_source: TaskSource.MANUAL_CREATE,
        confidentiality_level: ConfidentialityLevel.NORMAL,
        target_summary: `由历史数据稳态窗（批次 #${w.batch_id ?? '-'}，${Object.keys(stats).length} 个字段）自动生成的分析任务`,
        creator_name: extra?.operatorName || '历史导入网关',
        creator_user_id: extra?.operatorUserId ?? null, // P0-#2：归属主键（IPC 层从 currentUser 注入）
        process_code: processCode,
        production_batch_id: productionBatch.batchId,
      });
      db.prepare('UPDATE analysis_tasks SET linked_batch_code = ? WHERE id = ?').run(this.productionBatchCodeForWindow(w), task.id);
      // M10：稳态窗任务的证据时间就是该窗本身，落列后历史上下文不再拿 created_at 当参考时间。
      // 窗可能是数周前的历史数据，任务却在今天才生成，两者相差多远都可能。
      {
        const { persistTaskEvidenceWindow } = require('./task-evidence-window') as typeof import('./task-evidence-window');
        persistTaskEvidenceWindow(db, task.id, w.win_start, w.win_end, 'steady_window');
      }
      this.fillTaskFromWindowStats(task.id, stats, w, {
        productionBatchId: productionBatch.batchId,
        upstreamImportBatchIds: w.batch_id == null ? [] : [w.batch_id],
        performedBy: extra?.operatorName || '历史导入网关',
      });
      db.prepare("UPDATE steady_state_windows SET status = 'confirmed', task_id = ? WHERE window_id = ?").run(task.id, w.window_id);
      // Q3：task 模式确认的窗同样要落批次链接，否则由稳态窗生成的任务在
      // 六步状态和批次质量摘要里照样看不到它属于哪个生产批次。
      taskModeLinks.push(linkSteadyWindowToProductionBatch(db, w.window_id));
      batchTraceService.ensureTaskBatchTrace(task.id);
      taskIds.push(task.id);
    }
    return { confirmed: windows.length, taskIds, batch_link: summarizeSteadyLinks(taskModeLinks) };
  }

  private createFileSourceTasksFromWindows(
    db: Database.Database,
    windows: SteadyWindow[],
    extra?: { labels?: Record<number, Record<string, number>>; operatorName?: string; operatorUserId?: number | null },
  ): { confirmed: number; taskIds: number[] } {
    const { taskRepository } = require('../repositories/task-repository') as typeof import('../repositories/task-repository');
    const { TaskType, TaskSource, ConfidentialityLevel } = require('../shared/enums') as typeof import('../shared/enums');
    const { persistTaskEvidenceWindow } = require('./task-evidence-window') as typeof import('./task-evidence-window');
    const { autopublishEvidenceSnapshot } = require('./evidence-snapshot-autopublish') as typeof import('./evidence-snapshot-autopublish');
    const { batchTraceService } = require('./batch-trace-service') as typeof import('./batch-trace-service');
    const { taskBatchAlignmentService } = require('./task-batch-alignment-service') as typeof import('./task-batch-alignment-service');
    const actorName = String(extra?.operatorName || '').trim();
    const actorUserId = Number(extra?.operatorUserId);
    if (!actorName || !Number.isSafeInteger(actorUserId) || actorUserId <= 0) {
      throw new Error('文件来源稳态窗建任务必须绑定当前登录操作员');
    }

    const processByField = this.fieldProcessMap();
    const taskIds: number[] = [];
    db.transaction(() => {
      for (const window of windows) {
        if (window.batch_id == null) throw new Error(`稳态窗 #${window.window_id} 没有文件导入回执，无法冻结文件来源`);
        const receipt = db.prepare('SELECT batch_id,file_name,file_sha256 FROM historian_import_batches WHERE batch_id=?')
          .get(window.batch_id) as { batch_id: number; file_name: string; file_sha256: string } | undefined;
        if (!receipt || !/^[a-f0-9]{64}$/i.test(receipt.file_sha256)) {
          throw new Error(`稳态窗 #${window.window_id} 的文件回执缺失或 SHA-256 无效`);
        }
        const stats = parseWindowStats(window.stats_json).fields;
        const fields = Object.keys(stats);
        if (fields.length === 0) throw new Error(`稳态窗 #${window.window_id} 没有可导入字段`);
        const processes = new Set(fields.map(code => processByField.get(code) ?? null));
        if (processes.size !== 1 || processes.has(null)) {
          throw new Error(`稳态窗 #${window.window_id} 涉及多个工艺或无法确认唯一工艺`);
        }
        const processCode = window.process_code || [...processes][0];
        if (!processCode || !processes.has(processCode)) {
          throw new Error(`稳态窗 #${window.window_id} 的工艺与字段字典不一致`);
        }
        const task = taskRepository.createTask({
          task_name: `文件来源稳态窗 ${window.win_start.replace('T', ' ')} ~ ${window.win_end.slice(11)}`,
          task_type: TaskType.CURRENT_OPTIMIZATION,
          task_source: TaskSource.MANUAL_CREATE,
          confidentiality_level: ConfidentialityLevel.NORMAL,
          target_summary: `由本地文件 ${receipt.file_name} 的稳态窗（${fields.length} 个字段）生成；尚未关联确认生产批次`,
          creator_name: actorName,
          creator_user_id: actorUserId,
          process_code: processCode,
          production_batch_id: null,
        });
        if (!persistTaskEvidenceWindow(db, task.id, window.win_start, window.win_end, 'steady_window')) {
          throw new Error(`稳态窗 #${window.window_id} 的证据时间窗写入失败`);
        }
        const lineageResult = this.fillTaskFromWindowStats(task.id, stats, window, {
          productionBatchId: null,
          upstreamImportBatchIds: [Number(window.batch_id)],
          performedBy: actorName,
        });
        const recordedFields = new Set(lineageResult.recorded.map(item => item.field_code));
        const missingLineage = fields.filter(field => !recordedFields.has(field));
        if (missingLineage.length > 0 || lineageResult.recorded.length !== fields.length) {
          const skipped = lineageResult.skipped.filter(item => missingLineage.includes(item.field_code))
            .map(item => `${item.field_code}: ${item.reason}`).join('；') || missingLineage.join('、') || '未生成派生血缘';
          throw new Error(`稳态窗文件来源血缘不完整，字段 ${skipped}`);
        }
        const facts = lineageResult.recorded.map(item => ({
          lineage_id: item.lineage_id,
          field_code: item.field_code,
          value: stats[item.field_code].mean,
          unit: (db.prepare('SELECT unit FROM field_dictionary WHERE field_code=?').get(item.field_code) as { unit: string | null } | undefined)?.unit ?? null,
          locator: {
            import_batch_id: Number(window.batch_id),
            window_id: window.window_id,
            window_start: window.win_start,
            window_end: window.win_end,
            field_code: item.field_code,
            aggregation: 'mean',
            sample_count: stats[item.field_code].n,
          },
        }));
        autopublishEvidenceSnapshot(db, {
          task_id: task.id,
          process_code: processCode,
          source_kind: 'HISTORIAN_FILE_WINDOW',
          import_batch_id: Number(window.batch_id),
          source_file_name: receipt.file_name,
          source_file_sha256: receipt.file_sha256.toLowerCase(),
          evidence_window: { start: window.win_start, end: window.win_end },
          facts,
          actor_user_id: actorUserId,
          actor_name: actorName,
          declared_at: new Date().toISOString(),
        });
        db.prepare("UPDATE steady_state_windows SET status='confirmed',task_id=? WHERE window_id=? AND status='candidate'")
          .run(task.id, window.window_id);
        if (!db.prepare('SELECT 1 FROM steady_state_windows WHERE window_id=? AND task_id=? AND status=\'confirmed\'')
          .get(window.window_id, task.id)) throw new Error(`稳态窗 #${window.window_id} 状态发生并发变化`);
        // V6.8 B4：批次匹配失败/歧义只写持久待办，不影响文件来源任务继续分析。
        taskBatchAlignmentService.alignFileTask(task.id, window.window_id, actorName, db);
        batchTraceService.ensureTaskBatchTrace(task.id);
        taskIds.push(task.id);
      }
    })();
    return { confirmed: windows.length, taskIds };
  }

  // ════ P0-D3 多速率时滞对齐 ═══════════════════════════════════════════════════

  /**
   * 化验值（稀疏标签）与过程值（致密特征）按滞留时间错位配对。
   *
   * 对每条带 sampled_at 的化验值（产品/中间产物类字段，存于 historian_samples）：
   *   `t_feat = sampled_at − lag_minutes`，在**已确认稳态窗**中找覆盖 t_feat 的窗
   *   （win_start ≤ t_feat ≤ win_end）→ 该窗特征行（各字段 mean + `{field}__std`）
   *   + 此化验值 = 一条完整训练样本 → 入数据池。找不到窗 → 进"未配对"队列。
   *
   * 幂等：已配对化验值记入 label_pairings（UNIQUE(field,sampled_at)），重复运行自动跳过。
   * 时间一律用 JS `Date.parse` 统一解析（win_* 与 sampled_at 同口径，时区偏移相消）。
   *
   * @param opts.commit true=真正入池并记 label_pairings；false/缺省=仅预览（无副作用）
   * @param opts.selected 仅入池这些化验值（按 {field_code, sampled_at} 标识）；不传=入池全部可配对。
   *        未入选者仍出现在返回的 paired 队列、不记 label_pairings，下次仍可配对入池。
   */
  async pairLabelsWithFeatures(opts?: {
    commit?: boolean;
    selected?: Array<{ field_code: string; sampled_at: string }>;
    /** 仅由明确声明的演示种子调用；B 级候选仍先冻结、再走批准审计、再消费。 */
    trainingApproval?: { approvedBy: string; note: string };
    /**
     * 仅跳过已由 H1 质量门判定为不可用于正式训练的过程特征；标签列仍保留，
     * 候选快照会记录实际留下的字段，避免把坏测点静默伪装成可训练特征。
     */
    excludedFeatureFields?: string[];
    /**
     * V6.7 J39：发起本次训练的真人。由 IPC 从 currentUser 注入（渲染层自报不算数）。
     * 不给就退回「系统」——那是种子/脚本调用，收据如实记成无具名发起人，
     * 晋级闸据此 fail-closed，不拿注册人顶替训练者。
     */
    actor?: { userId?: number | null; name?: string };
    /**
     * V6.8 S3-c（R22）：数据引擎只收本厂真实来源。给定后，窗与标签合并后的来源不在名单内的化验值
     * 不配对（落未配对，原因码 DATA_ORIGIN_NOT_ADMITTED），预览与提交同口径。人工路径不传 = 行为不变。
     */
    admittedDataOrigins?: readonly string[];
    /** V6.8 S3-c：只配这些标签字段（数据引擎只训练有化验方法重复性的目标）。人工路径不传 = 全部标签字段。 */
    restrictLabelFields?: readonly string[];
    /** 数据引擎专用：可使用经唯一且置信确认的导入回执分组，不提供生产批次证据。 */
    allowImportReceiptGroups?: boolean;
    /** 仅服务端演示种子可传；标签与特征来源限定到该持久化演示包。 */
    demoPackId?: string;
  }): Promise<LabelPairingResult> {
    const db = getDatabase();
    const readBudget = new PairingReadBudget(db);
    const receiptGroups = new Map<number, ImportDataGroup | null>();
    const demoPackId = opts?.demoPackId;
    if (demoPackId !== undefined) {
      if (typeof demoPackId !== 'string' || !demoPackId.trim()) throw new Error('DEMO_LABEL_PACK_REQUIRED');
      assertDemoSeedAllowed('historian:pair-demo-labels', db);
    }
    const actorName = (opts?.actor?.name || '').trim() || '系统';
    const actorUserId = Number.isSafeInteger(Number(opts?.actor?.userId)) && Number(opts?.actor?.userId) > 0
      ? Number(opts?.actor?.userId) : null;
    const alignmentService = new SteadyAlignmentService(db);
    const excludedFeatureFields = new Set(
      (opts?.excludedFeatureFields || []).filter((field): field is string => typeof field === 'string' && field.trim() !== '')
        .map(field => field.trim()),
    );
    // 入选子集（commit 时按需过滤）；不传或空 → null 表示「全部入池」（向后兼容）
    const selectedSet = (opts?.selected && opts.selected.length > 0)
      ? new Set(opts.selected.map(x => x.field_code + '|' + x.sampled_at))
      : null;

    // 1. 标签字段（产品 + 中间产物；工艺/原料不作标签）→ {lag, name}
    const labelFields = new Map<string, { lag: number; name: string }>();
    for (const r of db.prepare(
      "SELECT field_code, field_name, lag_minutes FROM field_dictionary WHERE field_category IN ('product','intermediate')"
    ).all() as { field_code: string; field_name: string; lag_minutes: number }[]) {
      labelFields.set(r.field_code, { lag: Math.max(0, r.lag_minutes | 0), name: r.field_name || r.field_code });
    }
    if (opts?.restrictLabelFields) {
      const allowed = new Set(opts.restrictLabelFields.map(code => String(code)));
      for (const code of [...labelFields.keys()]) if (!allowed.has(code)) labelFields.delete(code);
    }
    if (labelFields.size === 0) return { paired: [], unpaired: [], already_paired: 0, committed: 0 };

    // 2. 已确认稳态窗（解析为 ms）
    const windows = (db.prepare(
      `SELECT w.window_id, w.batch_id, w.win_start, w.win_end, w.stats_json, w.process_code, w.data_origin,
              CASE WHEN COUNT(DISTINCT bpw.batch_id)=1 THEN MAX(bpw.batch_id) ELSE NULL END AS production_batch_id,
              CASE WHEN COUNT(DISTINCT bpw.batch_id)=1 THEN MAX(pb.data_quality_grade) ELSE NULL END AS production_quality_grade,
              COUNT(DISTINCT bpw.batch_id) AS production_batch_count,
              GROUP_CONCAT(DISTINCT dl.id) AS source_lineage_ids
         FROM steady_state_windows w
         LEFT JOIN batch_process_windows bpw ON bpw.steady_state_window_id=w.window_id
         LEFT JOIN production_batches pb ON pb.id=bpw.batch_id
         LEFT JOIN data_lineage_records dl ON dl.entity_type='import_batch' AND dl.entity_id=CAST(w.batch_id AS TEXT)
        WHERE w.status='confirmed'
          ${demoPackId ? `AND w.batch_id IN (
            SELECT batch_id FROM historian_import_batches
             WHERE pack_id=? AND data_origin IN ('SYNTHETIC_DEMO','V65_SYNTHETIC_DEMO')
               AND process_code=w.process_code
          )` : ''}
        GROUP BY w.window_id, w.batch_id, w.win_start, w.win_end, w.stats_json, w.process_code, w.data_origin`
    ).all(...(demoPackId ? [demoPackId] : [])) as Array<SteadyWindow & { production_batch_id: string | null; production_quality_grade: string | null; production_batch_count: number; source_lineage_ids: string | null }>)
      .filter(w => !isCorrectedWindow(db, w.window_id))
      .map(w => ({ ...w, startMs: Date.parse(w.win_start), endMs: Date.parse(w.win_end) }))
      .filter(w => isFinite(w.startMs) && isFinite(w.endMs) && w.endMs >= w.startMs)
      .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);

    // Current label values come from the same canonical, source-checked reader as process features.
    type CanonicalLabSample={process_code:string;batch_id:number;source_receipt_ids:number[];field_code:string;sampled_at:string;value:number;data_origin:string|null;source_lineage_ids:string|null;label_verification_status:string|null};
    const labSamples:CanonicalLabSample[]=[];
    const labelContexts=db.prepare(`SELECT DISTINCT f.field_code,f.process_code FROM field_dictionary f WHERE f.process_code IS NOT NULL
      UNION SELECT DISTINCT m.field_code,n.process_code FROM cp_graph_node_metrics m JOIN cp_graph_nodes n ON n.node_id=m.node_id
        JOIN field_dictionary f ON f.field_code=m.field_code WHERE f.process_code IS NULL AND n.process_code IS NOT NULL`).all() as Array<{field_code:string;process_code:string}>;
    const originOf=db.prepare('SELECT data_origin FROM historian_import_batches WHERE batch_id=?');
    const labelLineage=db.prepare(`SELECT id,verification_status,current_value_json FROM data_lineage_records
      WHERE entity_type='historian_field_reading' AND entity_id=? AND field_code=? AND import_batch_id=? AND timestamp=? ORDER BY rowid`);
    const labelKeys=new Set<string>();
    for(const context of labelContexts){
      if(!labelFields.has(context.field_code))continue;
      // Labels are current receipt facts; their admission is tied below to a specific
      // uncorrected confirmed window, not to another receipt's old time-range marker.
      const reader=demoPackId
        ? createDemoHistorianReader(db,{processCode:context.process_code,packId:demoPackId,purpose:'receipt'})
        : createProcessHistorianReader(db,{processCode:context.process_code,purpose:'receipt'});
      let cursor:string|undefined;
      do {
        const page=reader.readFieldSeries({fieldCode:context.field_code,pageSize:1000,...(cursor?{cursor}:{})});
        for(const point of page.points){
          const key=historianReadingKey(point.fieldCode,point.sampledAt);
          if(labelKeys.has(key))continue;
          labelKeys.add(key);
          const receipts=point.sources.map(source=>source.receiptId).sort((a,b)=>a-b);
          const roots=receipts.flatMap(id=>(labelLineage.all(key,point.fieldCode,id,point.sampledAt) as Array<{id:string;verification_status:string;current_value_json:string|null}>).filter(row=>{
            try{return JSON.parse(row.current_value_json??'null')===point.value;}catch{return false;}
          }));
          labSamples.push({process_code:context.process_code,batch_id:point.winnerReceiptId,source_receipt_ids:receipts,field_code:point.fieldCode,sampled_at:point.sampledAt,value:point.value,
            data_origin:mergeTrainingDataOrigins(receipts.map(id=>(originOf.get(id) as {data_origin:string|null}|undefined)?.data_origin)),
            source_lineage_ids:roots.length?roots.map(row=>row.id).join(','):null,
            label_verification_status:roots.length?roots.map(row=>row.verification_status).sort().at(-1)??null:null});
        }
        cursor=page.hasMore?page.nextCursor??undefined:undefined;
        await readBudget.checkpoint();
      }while(cursor);
    }
    labSamples.sort((a,b)=>a.sampled_at.localeCompare(b.sampled_at)||a.field_code.localeCompare(b.field_code));
    const labelOriginByKey=new Map(labSamples.map(row=>[row.field_code+'|'+row.sampled_at,row.data_origin]));

    // 3. 已配对集合（幂等去重）
    //
    // V6.7 J30：**只有"按当前特征契约装配"的配对才算已完成**。
    // 配对结果 = 标签 + 那一刻按某个契约算出来的特征；契约换了（winfeat.v1 → v2 把
    // 化验样本的特征从整窗统计改成时滞时段统计），旧配对的特征就不再成立，
    // 必须能重做——否则修好了口径也用不上：幂等会把每一条历史化验值永久挡在门外。
    // 老库没有该列时按"契约建立前"处理，同样允许重做（不伪造一个哈希）。
    const pairingHasSchemaColumn = (db.prepare('PRAGMA table_info(label_pairings)')
      .all() as Array<{ name: string }>).some(column => column.name === 'window_feature_schema_hash');
    const pairingHasOriginColumn = (db.prepare('PRAGMA table_info(label_pairings)')
      .all() as Array<{ name: string }>).some(column => column.name === 'data_origin');
    const already = new Set<string>();
    let stalePairings = 0;
    const pairingRows = pairingHasSchemaColumn
      ? db.prepare(`SELECT label_field_code, label_sampled_at, window_id,
                           window_feature_schema_hash${pairingHasOriginColumn ? ', data_origin' : ', NULL AS data_origin'}
                      FROM label_pairings`).all()
      : db.prepare(`SELECT label_field_code, label_sampled_at, window_id,
                           NULL AS window_feature_schema_hash${pairingHasOriginColumn ? ', data_origin' : ', NULL AS data_origin'}
                      FROM label_pairings`).all();
    // J86：仅看特征契约哈希还不够。旧版本已经把导入标签配成当前契约，
    // 但行上的来源仍是 LEGACY_EXISTING；此时必须允许本次按真实窗/标签来源
    // 重做并覆盖来源，而不是把“已配对”当成不可修复的终态。
    const pairingOriginProbe = pairingHasOriginColumn ? {get(windowId:number,fieldCode:string,sampledAt:string){
      const row=db.prepare('SELECT data_origin FROM steady_state_windows WHERE window_id=?').get(windowId) as {data_origin:string|null}|undefined;
      return {window_origin:row?.data_origin??null,label_origin:labelOriginByKey.get(fieldCode+'|'+sampledAt)??null};
    }} : null;
    for (const r of pairingRows as Array<{
      label_field_code: string; label_sampled_at: string; window_id: number;
      window_feature_schema_hash: string | null; data_origin: string | null;
    }>) {
      let originCurrent = mergeTrainingDataOrigins([r.data_origin]);
      if (pairingOriginProbe) {
        const source = pairingOriginProbe.get(r.window_id, r.label_field_code, r.label_sampled_at) as {
          window_origin: string | null; label_origin: string | null;
        } | undefined;
        const originExpected = mergeTrainingDataOrigins([source?.window_origin, source?.label_origin]);
        if (originCurrent !== originExpected) originCurrent = `STALE:${originExpected}`;
      }
      if (!isCorrectedWindow(db, r.window_id) && r.window_feature_schema_hash === WINDOW_FEATURE_SCHEMA_CURRENT_HASH && !originCurrent.startsWith('STALE:')) {
        already.add(r.label_field_code + '|' + r.label_sampled_at);
      } else {
        stalePairings += 1;
      }
    }

    const paired: PairedLabel[] = [];
    const unpaired: UnpairedLabel[] = [];
    // J30：按窗缓存窗内过程点索引——一次配对要处理上千条标签 × 几十个字段，
    // 逐条发 SQL 是几万次查询；窗内点数本身很小，一次读进来按字段排序即可。
    const windowIndexes = new Map<number, SteadyWindowSampleIndex>();
    const indexOfWindow = (win: SteadyWindow & { stats_json: string | null }): SteadyWindowSampleIndex => {
      let index = windowIndexes.get(win.window_id);
      if (!index) {
        const { fields: winFields } = parseWindowStats(win.stats_json);
        index = new SteadyWindowSampleIndex(db, win.window_id, win.win_start, win.win_end, Object.keys(winFields), demoPackId);
        windowIndexes.set(win.window_id, index);
      }
      return index;
    };
    let alreadyCount = 0;
    // commit 用：每条配对化验值 → 一条池样本（窗特征 + 单标签），#13 按标签字段所属工艺分桶
    const fp = this.fieldProcessMap();
    const commitByProcess = new Map<string | undefined, Record<string, unknown>[]>();
    const commitRecords: { field_code: string; sampled_at: string; window_id: number; data_origin: string }[] = [];

    for (const s of labSamples) {
      await readBudget.checkpoint();
      if (already.has(s.field_code + '|' + s.sampled_at)) { alreadyCount++; continue; }
      const lf = labelFields.get(s.field_code)!;
      const labelProc = s.process_code;
      const tMs = Date.parse(s.sampled_at);
      if (!isFinite(tMs)) continue;
      // 调用对齐服务前先做同工艺作用域收窄；服务层仍会再次校验，
      // 这里避免标签在任何兼容/降级路径误碰其它工艺的稳态窗。
      const processScopedWindows = labelProc
        ? windows.filter(x => x.process_code === labelProc)
        : windows.filter(x => !x.process_code);
      const alignment = alignmentService.alignLabelToWindows({
        labelFieldCode: s.field_code,
        processCode: labelProc,
        labelSampledAt: s.sampled_at,
        windows: processScopedWindows,
      });
      // 只有恰好一个窗口才允许继续；零窗口和多窗口都保留为未配对事实，
      // 不得通过选择“第一条”或 null 猜测生产归属。
      const matchedWindows = alignment.candidates;
      const ambiguousWindowMatch = matchedWindows.length !== 1;
      const candidate = ambiguousWindowMatch ? null : matchedWindows[0];
      const fallbackLag = candidate?.lagMinutes ?? alignment.lag_minutes_min ?? lf.lag;
      const fallbackTFeat = tMs - fallbackLag * 60000;
      if (!candidate) {
        const ambiguous = matchedWindows.length > 1;
        unpaired.push({
          field_code: s.field_code,
          field_name: lf.name,
          label_value: s.value,
          label_sampled_at: s.sampled_at,
          lag_minutes: fallbackLag,
          t_feat: formatLocalIso(new Date(fallbackTFeat)),
          reason_code: alignment.reason_codes[0] ?? (ambiguous ? 'AMBIGUOUS_STEADY_WINDOW' : 'NO_STEADY_WINDOW'),
          reason_detail: alignment.reason_detail[0] ?? null,
          alignment_status: alignment.status,
        });
        continue;
      }
      const w = windows.find(x => x.window_id === candidate.window_id);
      if (!w) {
        unpaired.push({
          field_code: s.field_code,
          field_name: lf.name,
          label_value: s.value,
          label_sampled_at: s.sampled_at,
          lag_minutes: candidate.lagMinutes,
          t_feat: formatLocalIso(new Date(tMs - candidate.lagMinutes * 60000)),
          reason_code: 'STEADY_WINDOW_NOT_FOUND',
          reason_detail: `alignment candidate ${candidate.window_id} was not present in the loaded window set`,
          alignment_status: alignment.status,
        });
        continue;
      }
      const lagMinutes = candidate.lagMinutes;
      const tFeat = tMs - candidate.lagMinutes * 60000;
      // V6.8 S3-c：数据引擎只收本厂真实来源（白名单）。放在批次判定之前：来源不对的样本不必再谈批次。
      if (opts?.admittedDataOrigins) {
        const mergedOrigin = mergeTrainingDataOrigins([w.data_origin, s.data_origin]);
        if (!opts.admittedDataOrigins.includes(mergedOrigin)) {
          unpaired.push({
            field_code: s.field_code,
            field_name: lf.name,
            label_value: s.value,
            label_sampled_at: s.sampled_at,
            lag_minutes: lagMinutes,
            t_feat: formatLocalIso(new Date(tFeat)),
            reason_code: 'DATA_ORIGIN_NOT_ADMITTED',
            reason_detail: `数据来源「${mergedOrigin}」不是本厂真实来源，不进数据引擎的训练样本`,
            alignment_status: alignment.status,
          });
          continue;
        }
      }
      // 默认必须锚定唯一生产批次。引擎显式声明的回执分组是独立文件数据归属，
      // 不能冒充生产批次；多生产批次仍拒绝，缺批次时保留既有时间验证降级与资格闸。
      let receiptGroup: ImportDataGroup | null = null;
      if (opts?.allowImportReceiptGroups && Number(w.production_batch_count) === 0) {
        if (!receiptGroups.has(w.window_id)) receiptGroups.set(w.window_id,
          await resolveImportDataGroupCooperatively(db, w, () => readBudget.checkpoint()));
        receiptGroup = receiptGroups.get(w.window_id) ?? null;
      }
      const recordedGroup = parseWindowStats(w.stats_json).importDataGroup;
      const admittedReceiptGroup = receiptGroup && recordedGroup?.id === receiptGroup.id;
      if ((Number(w.production_batch_count) !== 1 || !w.production_batch_id) && !admittedReceiptGroup) {
        unpaired.push({
          field_code: s.field_code,
          field_name: lf.name,
          label_value: s.value,
          label_sampled_at: s.sampled_at,
          lag_minutes: lagMinutes,
          t_feat: formatLocalIso(new Date(tFeat)),
          reason_code: 'PRODUCTION_BATCH_SCOPE_REQUIRED',
          reason_detail: 'feature point must map to exactly one production batch before pairing',
          alignment_status: alignment.status,
        });
        continue;
      }
      // ── J30：特征取"这条化验值对应的工况时段"，不再取整窗统计 ──────────────────
      // 时段由 quality_lag_configs 逐字段规定（[采样 − lag_max, 采样 − lag_min] + aggregation），
      // 这条契约此前只被提示词引用、从未被训练装配执行。整窗统计会让同窗上千行特征
      // 逐位相同，模型只能学出常数（首客真机 11 个目标 R² 全部 ≈ −0.001）。
      //
      // **装配必须在 paired 判定处做，不能等到 commit 分支**：否则预览说"可配对 1351"、
      // 提交时才发现某些标签的时段内没有过程点——又是一次"提示与实际不一致"。
      const featureRow = indexOfWindow(w).buildFeatureRow({
        labelSampledAtMs: tMs,
        lagMinutesMin: alignment.lag_minutes_min ?? lagMinutes,
        lagMinutesMax: alignment.lag_minutes_max ?? lagMinutes,
        aggregation: (alignment.aggregation || 'mean') as LabelFeatureAggregation,
        excluded: excludedFeatureFields,
        // #13：仅纳入与标签同工艺（或未分类）的特征，杜绝跨工艺特征串入同一行
        fieldFilter: (field) => {
          const fproc = fp.get(field) ?? null;
          return !(labelProc && fproc && fproc !== labelProc);
        },
      });
      // 时段内一个过程点都取不到 ⇒ 这条化验值没有可归属的工况，如实落未配对，
      // **绝不用整窗均值顶替**——那正是本缺陷本身。
      if (featureRow.covered === 0) {
        unpaired.push({
          field_code: s.field_code,
          field_name: lf.name,
          label_value: s.value,
          label_sampled_at: s.sampled_at,
          lag_minutes: lagMinutes,
          t_feat: formatLocalIso(new Date(tFeat)),
          reason_code: 'NO_PROCESS_SAMPLE_IN_LAG_WINDOW',
          reason_detail: `时滞时段 ${featureRow.window.fromIso} ~ ${featureRow.window.toIso} 内没有任何过程采样点`,
          alignment_status: alignment.status,
        });
        continue;
      }
      paired.push({
        field_code: s.field_code,
        field_name: lf.name,
        label_value: s.value,
        label_sampled_at: s.sampled_at,
        lag_minutes: lagMinutes,
        t_feat: formatLocalIso(new Date(tFeat)),
        window_id: w.window_id,
        win_start: w.win_start,
        win_end: w.win_end,
        alignment_status: alignment.status,
        alignment_policy_sha256: alignment.policy_sha256,
        feature_window_start: featureRow.window.fromIso,
        feature_window_end: featureRow.window.toIso,
        feature_covered_fields: featureRow.covered,
        feature_expected_fields: featureRow.expected,
      });
      // 子集过滤：commit 且指定了 selected 时，仅入池入选者；未入选仍留在 paired 队列待下次。
      if (opts?.commit && (!selectedSet || selectedSet.has(s.field_code + '|' + s.sampled_at))) {
        const { meta } = parseWindowStats(w.stats_json); // A3s：同上（meta 只取 regime_index）
        const lineageIds = Array.from(new Set([
          ...(w.source_lineage_ids ? w.source_lineage_ids.split(',').filter(Boolean) : []),
          ...(s.source_lineage_ids ? s.source_lineage_ids.split(',').filter(Boolean) : []),
        ]));
        const importReceiptIds = Array.from(new Set([w.batch_id, ...s.source_receipt_ids]
          .filter((id): id is number => Number.isSafeInteger(id) && Number(id) > 0)));
        // M2：血缘与批次身份只用于训练治理/分组，不计入特征列。
        const sample: Record<string, unknown> = {
          _sample_weight: 1,
          _source: 'historian_paired',
          _source_kind: 'historian_label_pairing',
          // J86：标签与特征窗可能来自不同回执；同源则保留精确值，混源明确记 MIXED。
          // 不再让 label_pairings / candidate / run 各自按默认值落成 LEGACY_EXISTING。
          _data_origin: mergeTrainingDataOrigins([w.data_origin, s.data_origin]),
          _production_batch_id: w.production_batch_id || null,
          _data_group_id: admittedReceiptGroup ? receiptGroup!.id : null,
          _data_group_kind: admittedReceiptGroup ? 'IMPORT_RECEIPT' : null,
          _import_receipt_id: w.batch_id ?? null,
          _label_import_receipt_id: s.batch_id ?? null,
          _label_import_receipt_ids: s.source_receipt_ids,
          _source_import_receipt_ids: importReceiptIds,
          _source_lineage_ids: lineageIds,
          _steady_state_window_id: w.window_id,
          _sampled_at: s.sampled_at,
          _window_start: w.win_start,
          _window_end: w.win_end,
          _process_code: labelProc,
          _quality_grade: w.production_quality_grade || null,
          _label_verification_status: s.label_verification_status || 'UNVERIFIED',
          _steady_alignment_contract: STEADY_ALIGNMENT_CONTRACT,
          _alignment_status: alignment.status,
          _alignment_policy_sha256: alignment.policy_sha256,
        };
        // B1c：A3s PELT 工况段只作 Mondrian 校准分层元数据，不计入特征列。
        if (typeof meta?.regime_index === 'number') sample.regime_index = meta.regime_index;
        for (const [field, value] of featureRow.features) {
          sample[field] = value.value;
          // 点数 < 2 时不写 __std：一个点没有波动可言，写 0 是编造"该时段很稳"。
          // winfeat 契约对 std 缺失的策略本就是 report_degraded（显式降级，不静默补齐）。
          if (value.std !== null) sample[`${field}__std`] = value.std;
        }
        // J30：特征时段与覆盖率随样本一起入池——训练收据要能回答
        // "这一行的特征到底取自哪一段工况、覆盖了几个字段"。
        sample._feature_window_start = featureRow.window.fromIso;
        sample._feature_window_end = featureRow.window.toIso;
        sample._feature_aggregation = featureRow.aggregation;
        sample._feature_covered_fields = featureRow.covered;
        sample._feature_expected_fields = featureRow.expected;
        sample[s.field_code] = s.value; // 标签列
        const pcKey = labelProc; // Scope is proven by the canonical receipt reader.
        let arr = commitByProcess.get(pcKey);
        if (!arr) { arr = []; commitByProcess.set(pcKey, arr); }
        arr.push(sample);
        commitRecords.push({
          field_code: s.field_code,
          sampled_at: s.sampled_at,
          window_id: w.window_id,
          data_origin: String(sample._data_origin || 'LEGACY_EXISTING'),
        });
      }
    }

    readBudget.assertCurrent();
    let committed = 0, mlTotal: number | undefined;
    const trainingRuns: NonNullable<LabelPairingResult['training_runs']> = [];
    if (opts?.commit && commitRecords.length > 0) {
      // 逐工艺写对应模型池；任一桶失败即抛错（不记 label_pairings，事务后置保证可重试）
      // V6.1 M6：配对样本入池同样是训练入口，必须过统一闸门（冻结→准入→消费→收据）。
      let total = 0;
      for (const [pc, subs] of commitByProcess) {
        const processCode = pc || 'needle_coke';
        const sourceReference = `label_pairing:${commitRecords.map(r => `${r.field_code}@${r.sampled_at}`).sort().join(',')}`.slice(0, 512);
        // J21：配对样本横跨窗回执和标签回执两份来源，两份都要参与质量准入。
        const pairingReceiptIds = [...new Set(subs.flatMap(sample => {
          const ids = sample._source_import_receipt_ids;
          return Array.isArray(ids) ? ids.map(id => Number(id)) : [];
        }).filter(id => Number.isSafeInteger(id) && id > 0))].sort((a, b) => a - b);
        const entities = assessableEntitiesForFeatureKeys(
          db, subs.flatMap(s => Object.keys(s)), pairingReceiptIds);
        const facts = {
          sample_count: subs.length,
          import_receipt_ids: pairingReceiptIds,
          window_ids: [...new Set(commitRecords.map(r => r.window_id))].sort((a, b) => a - b),
          label_field_codes: [...new Set(commitRecords.map(r => r.field_code))].sort(),
          excluded_feature_fields: [...excludedFeatureFields].sort(),
        };
        // V6.7 J34：同上——收据要自带特征/目标声明，否则注册闸第一步就把它挡死。
        const trainingConfig = { entry: 'pairLabelsWithFeatures(commit)', ...trainingSchemaFacts(db, subs) };
        const gate = opts?.trainingApproval
          ? (() => {
            const candidate = freezeTrainingCandidate(db, {
              processCode,
              sourceKind: 'label_pairing',
              sourceReference,
              entities,
              facts,
              createdBy: actorName,
              dataOrigin: mergeTrainingDataOrigins(subs.map(sample => sample._data_origin)),
            });
            try {
              approveTrainingCandidateWithAudit(db, {
                candidateId: candidate.candidateId,
                approvedBy: opts.trainingApproval!.approvedBy,
                note: opts.trainingApproval!.note,
              });
            } catch (error) {
              // A 级不需要批准；B 级必须成功落批准审计；C/D/未评估继续抛出真实阻断。
              if ((error as { errorCode?: string }).errorCode !== 'APPROVAL_NOT_NEEDED') throw error;
            }
            return {
              candidate,
              run: startTrainingRun(db, {
                candidateId: candidate.candidateId,
                purpose: 'FORMAL',
                actorName,
                actorUserId,   // J39：见下面 openGatedTrainingRun 处的说明
                trainingConfig,
              }),
            };
          })()
          : openGatedTrainingRun(db, {
            processCode,
            sourceKind: 'label_pairing',
            sourceReference,
            entities,
            facts,
            createdBy: actorName,
            // V6.7 J39：训练发起人进收据。此前这里写死「系统」且不传 userId ⇒
            // 收据没有发起人，模型晋级的职责分离判据只能拿注册人顶替训练者。
            actorUserId,
            purpose: 'FORMAL',
            trainingConfig,
            dataOrigin: mergeTrainingDataOrigins(subs.map(sample => sample._data_origin)),
          });
        // J30：本批里只要有一条是"旧契约配对重做"，Python 池里就还留着按旧口径装配的
        // 同一批化验值样本（特征取自整窗统计）。两种口径混在一个池里训练，等于让模型
        // 同时学两套自变量定义——必须整池替换把旧样本逐出，而不是追加上去。
        const replacePool = stalePairings > 0;
        let res;
        // Z1 D1 第六堵墙：本次实际采用的验证口径（无批次样本时改用时间滚动留出），写进收据
        let effectiveValidation: EffectiveValidation | null = null;
        try {
          // V6.7 J30 现场：侧车冷启动的 prewarm 会在 import xgboost 之后去"恢复已持久化模型"，
          // 那一步要按信任清单校验 data_pool.json。若此时我们正好在写新池（整池替换 8.3MB），
          // 读侧就会撞上"池已换、清单还没重签完"的一瞬，训练直接失败在
          // 「ML 工件哈希不匹配: data_pool.json」——而事后磁盘上池与清单其实逐位一致。
          // 侧车侧已把读写互斥补上（training.py 的 _restore_persisted_model 持 _artifact_lock），
          // 这里再加一道顺序防护：**预热没结束就不往池里写**。两者都不是"放宽校验"。
          // 只在"确实正在预热"时等：先探一次状态。
          // 直接无条件 waitForTrainStatusReady 会在侧车根本没起来时走满整个冷启动预算
          // （240s），让入池白卡四分钟——而那种情况下等待毫无意义，训练那侧会如实报错。
          try {
            const warmState = await mlBridgeService.getTrainStatus(pc);
            if (warmState.service_state === 'alive' || warmState.service_state === 'warming') {
              await mlBridgeService.waitForTrainStatusReady(pc);
            }
          } catch (warmError) {
            log.warn(`[J30] 工艺 ${pc || '-'} 预热状态探测失败，仍继续入池：${warmError instanceof Error ? warmError.message : String(warmError)}`);
          }
          // J29：声明失败不得打断入池——与 ipc/ml.ts 同口径（log 后继续），
          // 训练那一侧会如实报「未配置 Schema」，由 J28 的收据带给用户。
          try {
            effectiveValidation = await this.declareTrainingSchema(db, pc, subs);
          } catch (schemaError) {
            log.warn(`[J29] 工艺 ${pc || '-'} 声明训练 Schema 失败，继续入池：${schemaError instanceof Error ? schemaError.message : String(schemaError)}`);
          }
          res = await mlBridgeService.trainFromSamples(subs, pc, gate.run.trainingRunId, replacePool,
            WINDOW_FEATURE_SCHEMA_CURRENT_HASH);
        } catch (e) {
          finishTrainingRun(db, { runId: gate.run.runId, ok: false, actorName: '系统',
            failureReason: e instanceof Error ? e.message : String(e) });
          throw e;
        }
        // J28：同上——收据写训练的真实结果，不写"入池成功"。
        const outcome = res.ok ? await mlBridgeService.awaitTrainingOutcome(pc) : null;
        // J36：同上。
        const trainingVersion = outcome?.trained
          ? await mlBridgeService.trainingVersionFor(gate.run.trainingRunId, pc)
          : null;
        finishTrainingRun(db, {
          runId: gate.run.runId, ok: !!res.ok && !!outcome?.trained, actorName: '系统',
          // V6.7 J36：同上——工件清单取回并摆成注册闸要的形状。
          ...(() => {
            const shaped = registrableMetrics({
              targetMetrics: { added: res.added ?? null, total: res.total ?? null, ...(outcome?.metrics || {}) },
              version: trainingVersion, trainingRunId: gate.run.trainingRunId, sampleCount: subs.length,
            });
            return { metrics: shaped.metrics, artifactPaths: shaped.artifactPaths ?? undefined };
          })(),
          // V6.7 J35：同上——数据集验证收据要如实落库，否则注册永远过不去。
          validation: { ...datasetValidationReceipt(db, gate.run.runId, gate.run.admission), ...validationReceiptFields(effectiveValidation) },
          failureReason: !res.ok ? (res.error || 'ML 数据池写入失败')
            : (outcome?.trained ? null : (outcome?.message || '训练未完成')),
        });
        trainingRuns.push({
          process_code: processCode, run_db_id: gate.run.runId, training_run_id: gate.run.trainingRunId,
          trained: !!res.ok && !!outcome?.trained,
          failure_reason: !res.ok ? (res.error || 'ML 数据池写入失败') : (outcome?.trained ? null : (outcome?.message || '训练未完成')),
        });
        if (!res.ok) throw new Error(`ML 数据池写入失败${pc ? `（工艺 ${pc}）` : ''}: ${res.error || '未知错误'}（请确认 ML 服务在线）`);
        total = res.total ?? total;
      }
      mlTotal = total;
      // J30：登记本次装配所用的特征契约。重做（契约升级后）时覆盖旧行——
      // 这条化验值的配对结论变了，留着旧行会让它永远显示"已配对"。
      const ins = pairingHasSchemaColumn && pairingHasOriginColumn
        ? db.prepare(`INSERT INTO label_pairings (label_field_code, label_sampled_at, window_id, window_feature_schema_hash, data_origin)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(label_field_code, label_sampled_at) DO UPDATE SET
               window_id=excluded.window_id,
               window_feature_schema_hash=excluded.window_feature_schema_hash,
               data_origin=excluded.data_origin,
               paired_at=datetime('now')`)
        : pairingHasSchemaColumn
          ? db.prepare(`INSERT INTO label_pairings (label_field_code, label_sampled_at, window_id, window_feature_schema_hash)
               VALUES (?, ?, ?, ?)
               ON CONFLICT(label_field_code, label_sampled_at) DO UPDATE SET
                 window_id=excluded.window_id,
                 window_feature_schema_hash=excluded.window_feature_schema_hash,
                 paired_at=datetime('now')`)
          : pairingHasOriginColumn
            ? db.prepare(`INSERT INTO label_pairings (label_field_code, label_sampled_at, window_id, data_origin)
                 VALUES (?, ?, ?, ?)
                 ON CONFLICT(label_field_code, label_sampled_at) DO UPDATE SET
                   window_id=excluded.window_id,
                   data_origin=excluded.data_origin,
                   paired_at=datetime('now')`)
            : db.prepare('INSERT OR IGNORE INTO label_pairings (label_field_code, label_sampled_at, window_id) VALUES (?, ?, ?)');
      db.transaction(() => {
        for (const r of commitRecords) {
          if (pairingHasSchemaColumn && pairingHasOriginColumn) {
            ins.run(r.field_code, r.sampled_at, r.window_id, WINDOW_FEATURE_SCHEMA_CURRENT_HASH, r.data_origin);
          } else if (pairingHasSchemaColumn) {
            ins.run(r.field_code, r.sampled_at, r.window_id, WINDOW_FEATURE_SCHEMA_CURRENT_HASH);
          } else if (pairingHasOriginColumn) {
            ins.run(r.field_code, r.sampled_at, r.window_id, r.data_origin);
          }
          else ins.run(r.field_code, r.sampled_at, r.window_id);
          committed++;
        }
      })();
    }

    return {
      paired, unpaired, already_paired: alreadyCount, committed, mlTotal,
      stale_contract_pairings: stalePairings,
      pool_replaced: opts?.commit ? stalePairings > 0 : undefined,
      training_runs: opts?.commit ? trainingRuns : undefined,
    };
  }

  /**
   * P0-D3 辅助：图谱滞留时间估算（估算起点，人工可改）。
   * 从标签字段绑定节点沿上游路径累加 Σ(节点容积 ÷ 入边设计流量) × 60（分钟）。
   * 容积取节点 class_attrs_json 的容积类键；流量取该节点入边 flow_quantity 之和。
   * 单位口径不一致时（kg/h vs m³/h）结果仅作起点参考——故标注"估算"。
   * 任一环节缺数据则跳过该跳；无可估算返回 { minutes: null }。
   */
  estimateResidenceTime(fieldCode: string, processCode?: string | null): { minutes: number | null; hops: Array<{ node: string; volume: number; flow: number; minutes: number }>; note: string } {
    const db = getDatabase();
    const hops: Array<{ node: string; volume: number; flow: number; minutes: number }> = [];
    try {
      const VOL_KEYS = ['volume', 'volume_m3', '容积', '持液量', '反应器容积', '塔容积'];
      const findVolume = (attrsJson: string | null): number | null => {
        if (!attrsJson) return null;
        let a: Record<string, unknown>; try { a = JSON.parse(attrsJson); } catch { return null; }
        if (!a || typeof a !== 'object') return null;
        for (const k of VOL_KEYS) {
          const v = a[k]; const num = typeof v === 'number' ? v : (typeof v === 'string' ? parseFloat(v) : NaN);
          if (isFinite(num) && num > 0) return num;
        }
        return null;
      };
      const nodeColumns = new Set((db.prepare('PRAGMA table_info(cp_graph_nodes)').all() as Array<{ name: string }>).map(row => row.name));
      const hasNodeProcess = nodeColumns.has('process_code');
      let scope = typeof processCode === 'string' ? processCode.trim() : '';
      if (scope && !hasNodeProcess) {
        return { minutes: null, hops, note: '图谱节点缺少工艺作用域，无法安全估算停留时间' };
      }
      // 没有显式工艺时，只允许从字段绑定反推唯一工艺；跨工艺绑定必须由调用方补充作用域。
      if (!scope && hasNodeProcess) {
        const boundProcesses = db.prepare(`
          SELECT DISTINCT NULLIF(trim(n.process_code), '') AS process_code
          FROM cp_graph_node_metrics m
          JOIN cp_graph_nodes n ON n.node_id = m.node_id AND n.is_active = 1
          WHERE m.field_code = ? AND NULLIF(trim(n.process_code), '') IS NOT NULL
        `).all(fieldCode) as Array<{ process_code: string | null }>;
        const distinctProcesses = boundProcesses.map(row => row.process_code).filter((value): value is string => Boolean(value));
        if (distinctProcesses.length > 1) {
          return { minutes: null, hops, note: '该字段绑定多个工艺，必须显式提供 processCode 后再估算' };
        }
        scope = distinctProcesses[0] || '';
      }
      const nodeScope = (alias: string): string => hasNodeProcess && scope ? ` AND ${alias}.process_code = ?` : '';
      const scopeParams = (): string[] => hasNodeProcess && scope ? [scope] : [];

      // 起点节点：绑定该字段的节点；有工艺作用域时同时约束节点归属。
      const start = db.prepare(`
        SELECT m.node_id
        FROM cp_graph_node_metrics m
        JOIN cp_graph_nodes n ON n.node_id = m.node_id AND n.is_active = 1
        WHERE m.field_code = ?${nodeScope('n')}
        LIMIT 1
      `).get(fieldCode, ...scopeParams()) as { node_id: string } | undefined;
      if (!start) return { minutes: null, hops, note: '该字段未绑定图谱节点，无法估算' };

      const visited = new Set<string>();
      let cur: string | null = start.node_id;
      let total = 0;
      while (cur && !visited.has(cur)) {
        visited.add(cur);
        const node = db.prepare(`
          SELECT node_id, display_name, class_attrs_json
          FROM cp_graph_nodes n
          WHERE node_id = ? AND is_active = 1${nodeScope('n')}
        `).get(cur, ...scopeParams()) as { node_id: string; display_name: string; class_attrs_json: string | null } | undefined;
        if (!node) break;
        const vol = findVolume(node.class_attrs_json);
        // 入边设计流量之和；源节点与目标节点都必须属于同一工艺，避免跨工艺边污染估算。
        const inEdges = db.prepare(`
          SELECT e.flow_quantity
          FROM cp_graph_edges e
          JOIN cp_graph_nodes src ON src.node_id = e.from_node AND src.is_active = 1
          JOIN cp_graph_nodes dst ON dst.node_id = e.to_node AND dst.is_active = 1
          WHERE e.to_node = ? AND e.is_active = 1 AND e.flow_quantity IS NOT NULL
            ${nodeScope('src')}${nodeScope('dst')}
        `).all(cur, ...scopeParams(), ...scopeParams()) as { flow_quantity: number }[];
        const flow = inEdges.reduce((s, e) => s + (e.flow_quantity > 0 ? e.flow_quantity : 0), 0);
        if (vol != null && flow > 0) {
          const mins = (vol / flow) * 60;
          hops.push({ node: node.display_name, volume: vol, flow, minutes: Math.round(mins * 10) / 10 });
          total += mins;
        }
        // 上游：取同一工艺第一条入边的源节点（主路径近似）。
        const up = db.prepare(`
          SELECT e.from_node
          FROM cp_graph_edges e
          JOIN cp_graph_nodes src ON src.node_id = e.from_node AND src.is_active = 1
          JOIN cp_graph_nodes dst ON dst.node_id = e.to_node AND dst.is_active = 1
          WHERE e.to_node = ? AND e.is_active = 1
            ${nodeScope('src')}${nodeScope('dst')}
          ORDER BY e.created_at ASC LIMIT 1
        `).get(cur, ...scopeParams(), ...scopeParams()) as { from_node: string } | undefined;
        cur = up ? up.from_node : null;
      }
      if (hops.length === 0) return { minutes: null, hops, note: '上游路径缺少容积或设计流量数据，无法估算' };
      const scopeNote = scope ? `；process scope=${scope}` : '；未发现可用工艺作用域，按存量全局绑定兼容读取';
      return { minutes: Math.round(total), hops, note: '沿上游主路径累加 Σ(容积÷入边设计流量)×60；单位口径需人工核对，仅作起点' + scopeNote };
    } catch (e) {
      return { minutes: null, hops, note: '估算异常：' + (e as Error).message };
    }
  }

  /**
   * 按图谱节点绑定把窗口统计写入任务六层表（importSubgraph 同构精简版）。
   * 字段 → 绑定节点（cp_graph_node_metrics）→ 节点类型决定落表：
   *   source → task_raw_materials + metric_values（value_number=mean）
   *   sink   → task_product_result_values（actual_value_number=mean）
   *   sample → task_stage_result_values（current_value_number=mean）
   *   其余设备 → task_device_areas/stages/units + task_process_metric_values
   *             （actual_value=current_value=mean，fluctuation_value=std）
   * 未绑定任何节点的字段统一归入"历史导入"兜底装置区域。
   */
  /**
   * 将已核验时间窗的统计值落入既有六层任务值表。
   * F3 复用此唯一落表路径，避免为生产批次另建一套任务上下文写入逻辑。
   *
   * V6.4 O64-1/O64-3：落表的同一个事务里为每条聚合事实补一条 `value_kind='CALCULATED'`
   * 的派生血缘（见 window-aggregate-lineage-service）。这里是"窗口均值变成任务事实"的
   * 唯一入口，血缘只能在这里生成——放到调用方就会出现"某条路径落了事实却没落血缘"。
   * 失败与降级如实回报，不静默：`options.onLineage` 让调用方拿到逐字段结果。
   */
  fillTaskFromWindowStats(
    taskId: number,
    stats: Record<string, FieldWindowStats>,
    win: SteadyWindow,
    options?: {
      productionBatchId?: string | null;
      upstreamImportBatchIds?: number[];
      upstreamImportBatchIdsByField?: Record<string, number[]>;
      performedBy?: string | null;
      /** B5：完整导入回执时间段，不代表通过判稳的 steady_state_windows。 */
      sourceKind?: 'steady_window' | 'file_import_range';
      onLineage?: (result: WindowAggregateLineageResult) => void;
    },
  ): WindowAggregateLineageResult {
    const db = getDatabase();
    // 分层规则与父行创建在 task-layer-placement 里只有一份（化验文件交接共用）。
    const placement = new TaskLayerPlacement(db, taskId);
    const fieldNameStmt = db.prepare('SELECT field_name, unit FROM field_dictionary WHERE field_code = ?');

    interface UnitGroup { node: BoundInfo | null; fields: { code: string; name: string; unit: string | null; ext: number; st: FieldWindowStats }[] }
    const deviceGroups = new Map<string, UnitGroup>(); // key = node_id 或 '__fallback__'
    const sourceFields: { node: BoundInfo; code: string; st: FieldWindowStats }[] = [];
    const sinkFields: { node: BoundInfo; code: string; st: FieldWindowStats }[] = [];
    const sampleFields: { node: BoundInfo; code: string; st: FieldWindowStats }[] = [];

    for (const [code, st] of Object.entries(stats)) {
      const bind = lookupFieldBinding(db, code);
      const layer = layerForBinding(bind);
      if (bind && layer === 'raw_material') { sourceFields.push({ node: bind, code, st }); continue; }
      if (bind && layer === 'product') { sinkFields.push({ node: bind, code, st }); continue; }
      if (bind && layer === 'stage_result') { sampleFields.push({ node: bind, code, st }); continue; }
      const key = bind ? bind.node_id : '__fallback__';
      let g = deviceGroups.get(key);
      if (!g) {
        g = { node: bind ?? null, fields: [] };
        deviceGroups.set(key, g);
      }
      const meta = bind ?? (fieldNameStmt.get(code) as { field_name: string; unit: string | null } | undefined);
      g.fields.push({ code, name: meta?.field_name || code, unit: meta?.unit ?? null, ext: bind?.is_external_send ?? 0, st });
    }

    // 逐条落库的聚合事实清单，落表后在同一事务里为它们补派生血缘（O64-1/O64-3）。
    const aggregateFacts: WindowAggregateFactInput[] = [];

    let lineageResult: WindowAggregateLineageResult = { recorded: [], skipped: [] };
    db.transaction(() => {
      // 设备字段：area → stage → unit → metric_values
      for (const [, g] of deviceGroups) {
        const { stageId, unitId } = placement.processParents(g.node);
        for (const f of g.fields) {
          db.prepare(`
            INSERT INTO task_process_metric_values
              (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, unit,
               is_external_send, actual_value, current_value, average_value, fluctuation_value,
               sampled_at, data_source)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(taskId, stageId, unitId, f.code, f.name, f.unit, f.ext, f.st.mean, f.st.mean, f.st.mean, f.st.n >= 2 ? f.st.std : null,
                 win.win_start, 'historian');
          aggregateFacts.push({ field_code: f.code, unit: f.unit, value: f.st.mean,
            sampled_at: win.win_start, sample_count: f.st.n, source_kind: 'PROCESS' });
        }
      }

      // source 字段 → 原料 + 检验值（按节点分组）
      const historianMaterialBatch = this.materialBatchCodeForWindow(win);
      for (const { node, code, st } of sourceFields) {
        const matId = placement.rawMaterial(node, historianMaterialBatch, `历史导入批次 #${win.batch_id ?? '-'} / 稳态窗 #${win.window_id}`);
        // V6.7 J49：窗口标准差与均值同源落表。此前只有过程值表能放 std，原料/产品/中间产物
        // 三层没有列可放 ⇒ 这些字段的 `{field}__std` 在预测侧永远缺席，模型恒判特征缺失。
        db.prepare('INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number, fluctuation_value, unit, is_external_send, sampled_at, data_source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(taskId, matId, code, node.field_name, st.mean, st.n >= 2 ? st.std : null, node.unit, node.is_external_send, win.win_start, 'historian');
        aggregateFacts.push({ field_code: code, unit: node.unit, value: st.mean,
          sampled_at: win.win_start, sample_count: st.n, source_kind: 'RAW_MATERIAL' });
      }

      // sink 字段 → 产品质量结果
      for (const { node, code, st } of sinkFields) {
        db.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number, current_value_number, fluctuation_value, unit, sampled_at, data_source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(taskId, code, node.field_name, st.mean, st.mean, st.n >= 2 ? st.std : null, node.unit, win.win_start, 'historian');
        aggregateFacts.push({ field_code: code, unit: node.unit, value: st.mean,
          sampled_at: win.win_start, sample_count: st.n, source_kind: 'PRODUCT_RESULT' });
      }

      // sample 字段 → 中间产物结果（挂兜底 stage：取已建任一 stage，无则建一个）
      if (sampleFields.length > 0) {
        const stageId = placement.sampleStage();
        for (const { node, code, st } of sampleFields) {
          db.prepare('INSERT INTO task_stage_result_values (task_id, task_process_stage_id, result_code, result_name, current_value_number, fluctuation_value, unit) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(taskId, stageId, code, node.field_name, st.mean, st.n >= 2 ? st.std : null, node.unit);
          // STAGE_RESULT 表没有 sampled_at 列，血缘时刻取窗口起点（C1 对该来源不校验时刻相等）。
          aggregateFacts.push({ field_code: code, unit: node.unit, value: st.mean,
            sampled_at: null, sample_count: st.n, source_kind: 'STAGE_RESULT' });
        }
      }

      // 任务备注追加窗口溯源信息
      const sourceNote = options?.sourceKind === 'file_import_range'
        ? `数据来源：文件导入回执 #${win.batch_id ?? '-'}（证据时间范围 ${win.win_start} ~ ${win.win_end}；未声明为稳态窗）`
        : `数据来源：历史导入稳态窗 #${win.window_id}（${win.win_start} ~ ${win.win_end}）`;
      db.prepare('UPDATE analysis_tasks SET expert_note = ? WHERE id = ?').run(sourceNote, taskId);
      // V6.1 M9：本任务是按 winfeat.v1 契约口径落表的窗统计任务（mean→actual/current/average、
      // std→fluctuation_value），把契约哈希落在任务上——训练/预测两侧按同一哈希对齐特征，
      // 哈希漂移时下游能识别"该任务的落表口径与当前契约不同"，而不是静默混用。
      // 本函数是窗统计落任务的唯一路径（confirmWindows 与生产批次建任务共用），在此统一落列。
      db.prepare('UPDATE analysis_tasks SET window_feature_schema_hash = ? WHERE id = ?')
        .run(WINDOW_FEATURE_SCHEMA_CURRENT_HASH, taskId);

      // O64-1/O64-3：聚合事实的派生血缘与事实本身同事务落库。均值不再冒充某条原始观测，
      // 它自己是一条 CALCULATED 血缘，上游经 data_transformations 连回导入回执聚合行。
      lineageResult = recordWindowAggregateLineage(db, aggregateFacts, {
        taskId,
        productionBatchId: options?.productionBatchId ?? null,
        window: {
          start: win.win_start,
          end: win.win_end,
          windowId: options?.sourceKind === 'file_import_range' ? null : win.window_id ?? null,
        },
        upstreamImportBatchIds: options?.upstreamImportBatchIds ?? (win.batch_id != null ? [win.batch_id] : []),
        upstreamImportBatchIdsByField: options?.upstreamImportBatchIdsByField,
        statistic: 'mean',
        performedBy: options?.performedBy ?? null,
      });
      if (options?.onLineage) options.onLineage(lineageResult);
    })();
    return lineageResult;
  }

  private productionBatchCodeForWindow(win: SteadyWindow): string {
    const batchPart = win.batch_id == null ? 'NA' : String(win.batch_id);
    return `HIST-B${batchPart}-W${win.window_id}`;
  }

  private materialBatchCodeForWindow(win: SteadyWindow): string {
    const batchPart = win.batch_id == null ? 'NA' : String(win.batch_id);
    return `HIST-B${batchPart}-RAW`;
  }

  // ════ G8 历史相似工况检索（MASS）═══════════════════════════════════════════

  /**
   * 给定字段 + 查询时间窗 [tFrom, tTo]，在该字段全历史滑窗中用 MASS 找 top-k 最相似片段，
   * 映射回时间戳 + 富化当期事件 + 返回曲线值（供 UI 叠加对比）。
   * 需 ML 服务在线（MASS 在 ml/server.py 用 numpy FFT 实现）。
   */
  async findSimilarEpisodes(processCode: string, fieldCode: string, tFrom: string, tTo: string, topK = 3): Promise<{
    ok: boolean;
    episodes?: Array<{ win_start: string; win_end: string; distance: number; values: number[]; events: Array<{ event_type: string; severity: string; started_at: string; description: string | null }> }>;
    query_values?: number[]; query_len?: number; series_len?: number; error?: string;
  }> {
    if (!processCode || !fieldCode) throw new Error('processCode/fieldCode 不能为空');
    const db = getDatabase();
    const reader = createProcessHistorianReader(db, { processCode, purpose: 'training' });
    const all = readHistorianProcessPages(reader, { fieldCode, pageSize: 10_000 }).slice(0, 100_000)
      .map(point => ({ sampled_at: point.sampledAt, value: point.value }));
    if (all.length < 8) return { ok: false, error: '该字段历史样本不足（<8 点）' };
    const series = all.map(r => r.value);
    const times = all.map(r => r.sampled_at);
    // 查询窗 = [tFrom, tTo] 在全历史中的连续区间（ISO 本地字符串可直接比较）
    let qStart = -1, qEnd = -1;
    for (let i = 0; i < times.length; i++) {
      if (qStart < 0 && times[i] >= tFrom) qStart = i;
      if (times[i] <= tTo) qEnd = i;
    }
    if (qStart < 0 || qEnd < qStart) return { ok: false, error: '查询时间窗内无样本' };
    const m = qEnd - qStart + 1;
    if (m < 4) return { ok: false, error: '查询窗样本过少（<4 点），请扩大时间窗' };
    const query = series.slice(qStart, qStart + m);
    const res = await mlBridgeService.similarEpisodes(query, series, topK, qStart);
    if (!res.ok || !res.episodes) return { ok: false, error: res.error || 'MASS 检索失败（请确认 ML 服务在线）' };
    // P5：相似工况富化按工艺过滤——MASS 检索本身已按单字段隔离（field_code 全局唯一→唯一工艺），
    // 但事件富化此前纯按时间窗拉全部 process_events，会把他工艺事件混进本字段的工况片段。
    // 推导查询字段所属工艺，仅保留「本工艺事件」+「无工艺归属的装置级事件」，剔除他工艺事件。
    const queryProcess = processCode;
    const taskPcStmt = db.prepare('SELECT process_code FROM analysis_tasks WHERE id = ?');
    const nodePcStmt = db.prepare('SELECT process_code FROM cp_graph_nodes WHERE node_id = ?');
    // 计算单条事件的工艺归属集合（task 工艺 ∪ 影响节点工艺）；空集=无归属（装置级/全局）。
    const eventProcessSet = (ev: { task_id: number | null; affected_node_ids_json: string | null }): Set<string> => {
      const set = new Set<string>();
      if (ev.task_id != null) {
        const pc = (taskPcStmt.get(ev.task_id) as { process_code: string | null } | undefined)?.process_code;
        if (pc) set.add(pc);
      }
      if (ev.affected_node_ids_json) {
        try {
          const ids = JSON.parse(ev.affected_node_ids_json);
          if (Array.isArray(ids)) {
            for (const id of ids) {
              const pc = (nodePcStmt.get(id) as { process_code: string | null } | undefined)?.process_code;
              if (pc) set.add(pc);
            }
          }
        } catch { /* 损坏 JSON 视为无归属 */ }
      }
      return set;
    };
    // 查询字段未分类（process_code 为空）→ 不过滤（保持原全量富化行为，无工艺语境可依据）。
    const isEventRelevant = (set: Set<string>): boolean =>
      queryProcess == null || set.size === 0 || set.has(queryProcess);
    const eventStmt = db.prepare(
      `SELECT event_type, severity, started_at, description, task_id, affected_node_ids_json
       FROM process_events
       WHERE started_at >= ? AND started_at <= ? ORDER BY started_at LIMIT 100`
    );
    const episodes = res.episodes.map(ep => {
      const s = ep.start_idx;
      const e = Math.min(series.length - 1, s + m - 1);
      const ws = times[s], we = times[e];
      const raw = eventStmt.all(ws, we) as Array<{ event_type: string; severity: string; started_at: string; description: string | null; task_id: number | null; affected_node_ids_json: string | null }>;
      const events = raw
        .filter(ev => isEventRelevant(eventProcessSet(ev)))
        .slice(0, 20)
        .map(ev => ({ event_type: ev.event_type, severity: ev.severity, started_at: ev.started_at, description: ev.description }));
      return { win_start: ws, win_end: we, distance: ep.distance, values: series.slice(s, s + m), events };
    });
    return { ok: true, episodes, query_values: query, query_len: m, series_len: series.length };
  }

  // ════ T-2/T-1/T₀ 时序回填 ═══════════════════════════════════════════════════

  /**
   * 任务编辑器「从历史库取时序」：给定锚点 T₀ 与间隔，对每个字段最近邻（±15min 容差）
   * 取 T₀ / T₀-interval / T₀-2×interval 三个时刻的值。查不到的留 null。
   */
  queryTemporal(processCode: string, fieldCodes: string[], t0Iso: string, intervalMins: number): Record<string, { t0: number | null; t_minus_1: number | null; t_minus_2: number | null }> {
    const detailed = this.queryTemporalSamples(processCode, fieldCodes, t0Iso, intervalMins);
    const out: Record<string, { t0: number | null; t_minus_1: number | null; t_minus_2: number | null }> = {};
    for (const [fc, hit] of Object.entries(detailed)) {
      out[fc] = { t0: hit.t0?.value ?? null, t_minus_1: hit.t_minus_1?.value ?? null, t_minus_2: hit.t_minus_2?.value ?? null };
    }
    return out;
  }

  /**
   * V6.8 RV2 补：与 queryTemporal 同一套最近邻口径，但返回命中样本的身份（样本 id、所属导入回执、
   * 采样时刻），供服务端回填任务值并挂血缘。queryTemporal 由本函数派生，最近邻规则只有这一份实现。
   */
  queryTemporalSamples(processCode: string, fieldCodes: string[], t0Iso: string, intervalMins: number, actorUserId?: number): Record<string, {
    t0: TemporalSampleHit | null; t_minus_1: TemporalSampleHit | null; t_minus_2: TemporalSampleHit | null;
  }> {
    if (!Array.isArray(fieldCodes) || fieldCodes.length === 0) throw new Error('fieldCodes 不能为空');
    const t0Ms = new Date(t0Iso).getTime();
    if (isNaN(t0Ms)) throw new Error(`锚点时刻无法解析: ${t0Iso}`);
    const interval = intervalMins > 0 ? intervalMins : 120;
    const db = getDatabase();
    // SQL 仅做范围过滤（本地 ISO 同格式字符串比较安全）；最近邻在 JS 计算，
    // 避免 strftime('%s') 把无时区的本地 ISO 当 UTC 解释造成时区偏移 bug。
    const reader = actorUserId === undefined
      ? createProcessHistorianReader(db,{processCode,purpose:'task'})
      : createAuthorizedHistorianReader(db,{processCode,purpose:'task',actorUserId});
    const toLocal = (ms: number) => {
      const d = new Date(ms);
      const p = (n: number) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    };
    const lookup = (fieldCode: string, targetMs: number): TemporalSampleHit | null => {
      const rows = [];
      let cursor:string|undefined;
      do {
        const page=reader.readFieldSeries({fieldCode,start:toLocal(targetMs-TEMPORAL_TOLERANCE_MS),end:toLocal(targetMs+TEMPORAL_TOLERANCE_MS),pageSize:1000,...(cursor?{cursor}:{})});
        rows.push(...page.points);
        cursor=page.hasMore?page.nextCursor??undefined:undefined;
      } while(cursor);
      let best: TemporalSampleHit | null = null;
      let bestDist = Infinity;
      for (const r of rows) {
        const dist = Math.abs(new Date(r.sampledAt).getTime() - targetMs);
        if (dist < bestDist) {
          bestDist = dist;
          const receiptIds=r.sources.map(source=>source.receiptId).sort((a,b)=>a-b);
          best = { reading_key:historianReadingKey(fieldCode,r.sampledAt),import_batch_id:r.winnerReceiptId,import_batch_ids:receiptIds,sampled_at:r.sampledAt,value:r.value };
        }
      }
      return best;
    };
    const out: Record<string, { t0: TemporalSampleHit | null; t_minus_1: TemporalSampleHit | null; t_minus_2: TemporalSampleHit | null }> = {};
    for (const fc of fieldCodes) {
      out[fc] = {
        t0: lookup(fc, t0Ms),
        t_minus_1: lookup(fc, t0Ms - interval * 60_000),
        t_minus_2: lookup(fc, t0Ms - 2 * interval * 60_000),
      };
    }
    return out;
  }

  // ════ 数据浏览 ═══════════════════════════════════════════════════════════

  querySamples(fieldCode: string, fromIso: string | undefined, toIso: string | undefined, limit: number | undefined, processCode: string): { sampled_at: string; value: number }[] {
    if (!fieldCode || !processCode) throw new Error('processCode/fieldCode 不能为空');
    const db = getDatabase();
    const lim = Math.min(Math.max(parseInt(String(limit ?? 5000), 10) || 5000, 1), 50000);
    const reader = createProcessHistorianReader(db, { processCode, purpose: 'display' });
    return readHistorianProcessPages(reader, { fieldCode, start: fromIso, end: toIso, pageSize: Math.min(lim, 10_000) })
      .slice(0, lim).map(point => ({ sampled_at: point.sampledAt, value: point.value }));
  }

  /** 数据浏览辅助：按显式工艺统计规范观测字段。 */
  listSampleFields(processCode: string): { field_code: string; field_name: string | null; unit: string | null; sample_count: number; time_from: string; time_to: string }[] {
    if (!processCode) throw new Error('processCode 不能为空');
    const db = getDatabase();
    const reader = createProcessHistorianReader(db, { processCode, purpose: 'display' });
    const summary = new Map<string, { sample_count: number; time_from: string; time_to: string }>();
    for (const point of readHistorianProcessPages(reader, { pageSize: 10_000 })) {
      const prior = summary.get(point.fieldCode);
      if (!prior) summary.set(point.fieldCode, { sample_count: 1, time_from: point.sampledAt, time_to: point.sampledAt });
      else { prior.sample_count++; if (point.sampledAt < prior.time_from) prior.time_from = point.sampledAt; if (point.sampledAt > prior.time_to) prior.time_to = point.sampledAt; }
    }
    const meta = db.prepare('SELECT field_name,unit FROM field_dictionary WHERE field_code=?');
    return [...summary].map(([field_code, stats]) => {
      const row = meta.get(field_code) as { field_name: string | null; unit: string | null } | undefined;
      return { field_code, field_name: row?.field_name ?? null, unit: row?.unit ?? null, ...stats };
    }).sort((a, b) => a.field_code.localeCompare(b.field_code));
  }

  /**
   * H3 历史越限回放审计（离线回放，禁止演化为实时推送）
   *
   * 两级区分：
   *   软越限 = 超出 field_dictionary.safe_range_min/max（设计操作区间，琥珀）
   *   硬越限 = 超出 industrial_limits.min_value/max_value（enabled=1，绝对物理极值，红）
   *
   * 相邻两点间隔超过 gapMins（默认 60 min）则视为不同越限段。
   */
  replayViolations(opts: {
    processCode: string;
    batchId?: number;
    fromIso?: string;
    toIso?: string;
    fieldCodes?: string[];
    gapMins?: number;
  }): ViolationReport[] {
    if (!opts.processCode) throw new Error('processCode 不能为空');
    const db = getDatabase();
    const gapMs = (opts.gapMins ?? 60) * 60 * 1000;

    type SampleRow = {
      field_code: string; sampled_at: string; value: number;
      field_name: string | null; unit: string | null;
      safe_min: number | null; safe_max: number | null;
      hard_min: number | null; hard_max: number | null;
    };
    const reader = createProcessHistorianReader(db, { processCode: opts.processCode, purpose: 'display' });
    const readOptions = { start: opts.fromIso, end: opts.toIso, pageSize: 10_000 };
    const points = opts.batchId != null
      ? readHistorianReceiptPages(reader, opts.batchId, readOptions).filter(point =>
          point.receiptContributions?.some(item => item.receiptId === opts.batchId && item.supportsCanonical))
      : readHistorianProcessPages(reader, readOptions);
    const selectedFields = opts.fieldCodes?.length ? new Set(opts.fieldCodes) : null;
    const fieldMeta = db.prepare(`SELECT field_name,unit,safe_range_min AS safe_min,safe_range_max AS safe_max
      FROM field_dictionary WHERE field_code=?`);
    const limitMeta = db.prepare('SELECT min_value AS hard_min,max_value AS hard_max FROM industrial_limits WHERE param_code=? AND enabled=1');
    const rows: SampleRow[] = points.filter(point => !selectedFields || selectedFields.has(point.fieldCode)).map(point => {
      const field = fieldMeta.get(point.fieldCode) as Omit<SampleRow, 'field_code' | 'sampled_at' | 'value' | 'hard_min' | 'hard_max'> | undefined;
      const limits = limitMeta.get(point.fieldCode) as Pick<SampleRow, 'hard_min' | 'hard_max'> | undefined;
      return { field_code: point.fieldCode, sampled_at: point.sampledAt, value: point.value,
        field_name: field?.field_name ?? null, unit: field?.unit ?? null,
        safe_min: field?.safe_min ?? null, safe_max: field?.safe_max ?? null,
        hard_min: limits?.hard_min ?? null, hard_max: limits?.hard_max ?? null };
    }).sort((a, b) => a.field_code.localeCompare(b.field_code) || a.sampled_at.localeCompare(b.sampled_at));

    // 按字段分组并识别越限段
    const byField = new Map<string, SampleRow[]>();
    for (const r of rows) {
      if (!byField.has(r.field_code)) byField.set(r.field_code, []);
      byField.get(r.field_code)!.push(r);
    }

    const reports: ViolationReport[] = [];

    byField.forEach((samples, fieldCode) => {
      const meta = samples[0];
      const segments: ViolationSegment[] = [];
      let cur: ViolationSegment | null = null;

      for (const s of samples) {
        const viol = _classifyViolation(s.value, s.safe_min, s.safe_max, s.hard_min, s.hard_max);
        if (!viol) {
          cur = null;
          continue;
        }
        const ts = new Date(s.sampled_at).getTime();
        if (cur && cur.type === viol.type && cur.direction === viol.direction) {
          const prevTs = new Date(cur.end).getTime();
          if (ts - prevTs <= gapMs) {
            // 延续当前段
            cur.end = s.sampled_at;
            cur.sample_count++;
            const dev = Math.abs(s.value - viol.limit_val);
            if (dev > cur.max_deviation) { cur.max_deviation = dev; cur.max_val = s.value; }
            continue;
          }
        }
        // 新段
        const dev = Math.abs(s.value - viol.limit_val);
        cur = { start: s.sampled_at, end: s.sampled_at, type: viol.type, direction: viol.direction, sample_count: 1, max_val: s.value, limit_val: viol.limit_val, max_deviation: dev };
        segments.push(cur);
      }

      if (segments.length === 0) return;

      let totalDurMins = 0;
      let globalMaxDev = 0;
      for (const seg of segments) {
        const durMs = new Date(seg.end).getTime() - new Date(seg.start).getTime();
        totalDurMins += Math.max(durMs / 60000, 0);
        if (seg.max_deviation > globalMaxDev) globalMaxDev = seg.max_deviation;
      }

      reports.push({
        field_code: fieldCode,
        field_name: meta.field_name,
        unit: meta.unit,
        violation_count: segments.reduce((s, g) => s + g.sample_count, 0),
        violation_duration_mins: Math.round(totalDurMins * 10) / 10,
        max_deviation: Math.round(globalMaxDev * 10000) / 10000,
        segments,
        safe_min: meta.safe_min,
        safe_max: meta.safe_max,
        hard_min: meta.hard_min,
        hard_max: meta.hard_max,
      });
    });

    return reports;
  }

  // ════ P0-D2 周期轨迹特征 ════════════════════════════════════════════════════

  /**
   * P0-D2：周期轨迹特征——把周期设备的整周期曲线压缩为有物理含义的轨迹特征
   * （批过程数据分析标准方法）。
   *
   * 输入：operation_cycles 行（须已结束，ended_at 非空）+ 该周期时间窗内、
   * 该节点绑定字段（cp_graph_node_metrics）的 historian_samples。
   *
   * 输出（每字段，⚠ 特征契约·命名一经确定永不更改，训练/预测/谱系三方依赖）：
   *   __cyc_max / __cyc_min / __cyc_mean
   *   __cyc_rise_rate（前 1/4 段线性回归斜率，单位/小时）
   *   __cyc_integral（梯形积分，量纲=值×小时）
   *
   * 缓存写入 cycle_features（PRIMARY KEY (cycle_id, field_code)），按
   * (cycle_id, field_code) upsert 实现幂等重算。周期未结束/无绑定字段/字段
   * 样本不足（< MIN_WINDOW_POINTS）时静默跳过该字段（不阻断主流程）。
   *
   * 触发：cycle:end IPC 成功后调用（src/main/ipc/cycles.ts）。
   */
  computeCycleFeatures(cycleId: number): { computedFields: number } {
    const db = getDatabase();
    const cycle = db.prepare(
      'SELECT cycle_id, node_id, started_at, ended_at FROM operation_cycles WHERE cycle_id = ?'
    ).get(cycleId) as { cycle_id: number; node_id: string; started_at: string; ended_at: string | null } | undefined;
    if (!cycle || !cycle.ended_at) return { computedFields: 0 };

    const startMs = new Date(cycle.started_at).getTime();
    const endMs = new Date(cycle.ended_at).getTime();
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return { computedFields: 0 };
    const historianWallTime = (ms: number) => {
      const d = new Date(ms);
      const p = (n: number) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    };

    const metrics = graphRepository.listNodeMetrics(cycle.node_id);
    if (metrics.length === 0) return { computedFields: 0 };
    const nodeProcess = db.prepare('SELECT process_code FROM cp_graph_nodes WHERE node_id=?').get(cycle.node_id) as
      { process_code: string | null } | undefined;
    if (!nodeProcess?.process_code) return { computedFields: 0 };
    const reader = createProcessHistorianReader(db, { processCode: nodeProcess.process_code, purpose: 'training' });

    const now = new Date().toISOString();
    const upsert = db.prepare(`
      INSERT INTO cycle_features (cycle_id, field_code, features_json, computed_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(cycle_id, field_code) DO UPDATE SET features_json = excluded.features_json, computed_at = excluded.computed_at
    `);
    let computedFields = 0;
    const tx = db.transaction(() => {
      for (const m of metrics) {
        const samples = readHistorianProcessPages(reader, {
          fieldCode: m.field_code, start: historianWallTime(startMs), end: historianWallTime(endMs), pageSize: 10_000,
        }).map(point => ({ sampled_at: point.sampledAt, value: point.value }));
        if (samples.length < MIN_WINDOW_POINTS) continue;

        const points = samples.map(s => ({ tMs: new Date(s.sampled_at).getTime(), v: s.value }));
        const values = points.map(p => p.v);
        const max = Math.max(...values);
        const min = Math.min(...values);
        const mean = values.reduce((a, b) => a + b, 0) / values.length;

        // 前 1/4 段斜率（线性回归，单位/小时；相对周期起点的相对时间，避免大数运算误差）
        const quarterMs = startMs + 0.25 * (endMs - startMs);
        const firstQuarter = points.filter(p => p.tMs <= quarterMs).map(p => ({ tMs: p.tMs - startMs, v: p.v }));
        const riseRate = firstQuarter.length >= 2 ? linregStats(firstQuarter).slope : 0;

        // 梯形积分（量纲=值×小时）
        let integral = 0;
        for (let i = 0; i < points.length - 1; i++) {
          const dtHours = (points[i + 1].tMs - points[i].tMs) / 3_600_000;
          integral += (points[i].v + points[i + 1].v) / 2 * dtHours;
        }

        const stats = {
          max: Math.round(max * 1e6) / 1e6,
          min: Math.round(min * 1e6) / 1e6,
          mean: Math.round(mean * 1e6) / 1e6,
          rise_rate: Math.round(riseRate * 1e6) / 1e6,
          integral: Math.round(integral * 1e6) / 1e6,
        };

        upsert.run(cycleId, m.field_code, JSON.stringify(stats), now);
        computedFields++;
      }
    });
    tx();

    return { computedFields };
  }
}

// ── H3 辅助类型与纯函数 ────────────────────────────────────────────────────────

export interface ViolationSegment {
  start: string;
  end: string;
  type: 'soft' | 'hard';
  direction: 'low' | 'high';
  sample_count: number;
  max_val: number;
  limit_val: number;
  max_deviation: number;
}

export interface ViolationReport {
  field_code: string;
  field_name: string | null;
  unit: string | null;
  violation_count: number;
  violation_duration_mins: number;
  max_deviation: number;
  segments: ViolationSegment[];
  safe_min: number | null;
  safe_max: number | null;
  hard_min: number | null;
  hard_max: number | null;
}

function _classifyViolation(
  val: number,
  safeMin: number | null, safeMax: number | null,
  hardMin: number | null, hardMax: number | null,
): { type: 'soft' | 'hard'; direction: 'low' | 'high'; limit_val: number } | null {
  // 硬越限优先（物理极值绝对不可逾越）
  if (hardMin != null && val < hardMin) return { type: 'hard', direction: 'low',  limit_val: hardMin };
  if (hardMax != null && val > hardMax) return { type: 'hard', direction: 'high', limit_val: hardMax };
  // 软越限（设计操作区间，仅在有限制配置时才检测）
  if (safeMin != null && val < safeMin) return { type: 'soft', direction: 'low',  limit_val: safeMin };
  if (safeMax != null && val > safeMax) return { type: 'soft', direction: 'high', limit_val: safeMax };
  return null;
}

export const historianImportService = new HistorianImportService();
