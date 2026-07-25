/**
 * V6.0 Wave 1 · B1「四正交维度贯穿」（B-01/B-02）。
 *
 * 规格源：《工智策_CogniPlant_开发任务清单_V6.0》§三工作流 B(B-01/B-02) + TC-RUNTIME-002。
 *
 * IndustrialDataPoint 携带四个**正交**维度，禁止合并为单一「数据分类」标签：
 *   · valueKind          —— 值的性质（实测/计算/预测/仿真/建议/假设）
 *   · acquisitionSource  —— 值怎么进来的（文件/人工/系统内部）
 *   · verificationStatus —— 值是否被核验过（未核验/已核验/已批准）
 *   · qualityGrade       —— 值的可信等级（A/B/C/BLOCKED）
 *
 * ⚠ 与 `industrial-data-contract-service.ts`（V5.7 A4）的区别：那是**文件型采集契约**的窄场景
 *   （sourceSystem 限 historian_export/lab_report、qualityCode 限 good/suspect/bad），只管「文件
 *   导入前的最小准入检查」；本文件是 Wave 1 引入的**通用数据点血缘模型**，落库到
 *   `data_lineage_records`（v46 迁移），覆盖面更广（含手工录入、内部计算/预测/建议值等）。
 *   两者不互相替代，也不合并——各管各的入口。
 *
 * 落库：见同目录 `data-point-repository.ts`。
 */

export const VALUE_KINDS = ['OBSERVED', 'CALCULATED', 'PREDICTED', 'SIMULATED', 'RECOMMENDED', 'ASSUMED'] as const;
export type ValueKind = (typeof VALUE_KINDS)[number];

export const ACQUISITION_SOURCES = ['FILE', 'MANUAL', 'INTERNAL'] as const;
export type AcquisitionSource = (typeof ACQUISITION_SOURCES)[number];

export const VERIFICATION_STATUSES = ['UNVERIFIED', 'VERIFIED', 'APPROVED'] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

export const QUALITY_GRADES = ['A', 'B', 'C', 'BLOCKED'] as const;
export type QualityGrade = (typeof QUALITY_GRADES)[number];

/** 一步数据变换记录（原值 → 现值，谁在何时用什么方式做的）。 */
export interface TransformationStep {
  /** 变换类型（例如 unit_convert / aggregate / interpolate / manual_correction 等，自由文本）。 */
  type: string;
  from: unknown;
  to: unknown;
  /** 执行者（人名或系统模块名）。 */
  by: string;
  /** ISO 时间戳。 */
  at: string;
  /** 可选备注（换算公式、修正理由等）。 */
  note?: string;
}

export interface IndustrialDataPoint {
  value: number | string | null;
  unit: string | null;
  timestamp: string;
  sourceSystem: string;
  sourceTag?: string;
  sourceRecordId?: string;
  batchId?: string;
  equipmentId?: string;
  valueKind: ValueKind;
  acquisitionSource: AcquisitionSource;
  verificationStatus: VerificationStatus;
  qualityGrade: QualityGrade;
  qualityCode?: string;
  originalValue?: unknown;
  transformationHistory: TransformationStep[];
  version: number;
  /** acquisitionSource='FILE' 时必填（与 data_lineage_records 表级 CHECK 同口径，见 data-provenance-service.ts）。 */
  sourceFileSha256?: string | null;
  sourceLocator?: string | null;
  importBatchId?: number | null;
  sourceDeclaredBy?: string | null;
  sourceDeclaredAt?: string | null;
  /** acquisitionSource='MANUAL' 时必填。 */
  verifiedBy?: string | null;
  verifiedAt?: string | null;
  verificationNote?: string | null;
}

export interface IndustrialDataPointValidation {
  valid: boolean;
  /** 不合格原因（人话，可直接上屏）；合格时为空数组。 */
  errors: string[];
}

/**
 * 校验 IndustrialDataPoint 的四正交维度枚举合法性 + 必填字段完整性。
 * 不做任何业务判定（例如"ASSUMED 是否允许写入"由 runtime-mode-service 的
 * assertNoAssumedValues 负责，本函数只管"这条数据点本身是否结构合法"）。
 */
export function validateIndustrialDataPoint(point: unknown): IndustrialDataPointValidation {
  const errors: string[] = [];
  if (!point || typeof point !== 'object') {
    return { valid: false, errors: ['数据点不能为空'] };
  }
  const p = point as Partial<IndustrialDataPoint>;

  if (p.value === undefined) errors.push('value 缺失');
  if (p.unit === undefined) errors.push('unit 缺失');
  if (!p.timestamp || typeof p.timestamp !== 'string') errors.push('timestamp 缺失或非字符串');
  if (!p.sourceSystem || typeof p.sourceSystem !== 'string') errors.push('sourceSystem 缺失或非字符串');

  if (!VALUE_KINDS.includes(p.valueKind as ValueKind)) {
    errors.push(`valueKind 非法：${String(p.valueKind)}（应为 ${VALUE_KINDS.join('/')} 之一）`);
  }
  if (!ACQUISITION_SOURCES.includes(p.acquisitionSource as AcquisitionSource)) {
    errors.push(`acquisitionSource 非法：${String(p.acquisitionSource)}（应为 ${ACQUISITION_SOURCES.join('/')} 之一）`);
  }
  if (!VERIFICATION_STATUSES.includes(p.verificationStatus as VerificationStatus)) {
    errors.push(`verificationStatus 非法：${String(p.verificationStatus)}（应为 ${VERIFICATION_STATUSES.join('/')} 之一）`);
  }
  if (!QUALITY_GRADES.includes(p.qualityGrade as QualityGrade)) {
    errors.push(`qualityGrade 非法：${String(p.qualityGrade)}（应为 ${QUALITY_GRADES.join('/')} 之一）`);
  }
  if (!Array.isArray(p.transformationHistory)) errors.push('transformationHistory 必须是数组（无变换传空数组）');
  if (typeof p.version !== 'number' || !Number.isFinite(p.version)) errors.push('version 必须是有限数字');

  // 来源证据约束（与 data_lineage_records 表级 CHECK 同口径，先给人话错误——同 data-provenance-service.ts §recordOrigin）
  if (p.acquisitionSource === 'FILE') {
    const missing: string[] = [];
    if (!p.sourceSystem) missing.push('sourceSystem');
    if (!p.sourceFileSha256) missing.push('sourceFileSha256');
    if (!p.sourceLocator) missing.push('sourceLocator');
    if (!Number.isInteger(p.importBatchId) || Number(p.importBatchId) <= 0) missing.push('importBatchId');
    if (!p.sourceDeclaredBy) missing.push('sourceDeclaredBy');
    if (!p.sourceDeclaredAt) missing.push('sourceDeclaredAt');
    if (missing.length) errors.push(`文件来源（FILE）证据不完整，缺：${missing.join('、')}`);
  }
  if (p.acquisitionSource === 'MANUAL') {
    const missing: string[] = [];
    if (!p.verifiedBy) missing.push('verifiedBy');
    if (!p.verifiedAt) missing.push('verifiedAt');
    if (!p.verificationNote) missing.push('verificationNote');
    if (missing.length) errors.push(`人工来源（MANUAL）复核信息不完整，缺：${missing.join('、')}`);
  }

  return { valid: errors.length === 0, errors };
}
