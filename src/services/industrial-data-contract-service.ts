/**
 * V5.7 A4：文件型工业数据的最小准入契约。
 *
 * 本客户端只接收人工导出的历史库文件和化验报告；不把本地文件导入伪装成
 * MES/LIMS/DCS 的在线连接。契约在写入前验证来源、时区、质量和单位确认，
 * 并把可用于审计的幂等键、采集时间和恢复策略返回给调用方。
 */

export type IndustrialSourceSystem = 'historian_export' | 'lab_report';
export type IndustrialQualityCode = 'good' | 'suspect' | 'bad';

export interface IndustrialDataContractInput {
  sourceSystem: IndustrialSourceSystem | string;
  sourceRecord: string;
  sourceTimezone: string;
  qualityCode: IndustrialQualityCode | string;
  /** 操作员已依据受控映射核对源文件单位；未确认时不得写入训练/任务数据。 */
  unitsConfirmed: boolean;
  sourceBatchOrCycle?: string | null;
}

export interface IndustrialDataContract extends Required<Omit<IndustrialDataContractInput, 'sourceBatchOrCycle'>> {
  sourceBatchOrCycle: string | null;
  ingestTime: string;
  eventTime: string;
  idempotencyKey: string;
  resumeStrategy: 'reprocess_unmapped_only';
}

const SOURCES = new Set<IndustrialSourceSystem>(['historian_export', 'lab_report']);
const QUALITY_CODES = new Set<IndustrialQualityCode>(['good', 'suspect', 'bad']);

function requireText(value: unknown, field: string): string {
  const text = String(value ?? '').trim();
  if (!text) throw new Error(`${field} 不能为空；来源不明的数据不得写入`);
  return text;
}

function assertTimezone(timezone: string): void {
  try {
    Intl.DateTimeFormat('en-US', { timeZone: timezone }).format();
  } catch {
    throw new Error('sourceTimezone 必须是有效 IANA 时区（例如 Asia/Shanghai）');
  }
}

/**
 * 仅允许质量码为 good 的文件进入现有 historian/task 写入表。
 * 当前数据库尚无“待确认样本”隔离表，suspect/bad 不能降级为正常样本写入。
 */
export function validateIndustrialDataContract(
  input: IndustrialDataContractInput,
  expectedSource: IndustrialSourceSystem,
  eventTime: string,
  idempotencyKey: string,
): IndustrialDataContract {
  if (!input || typeof input !== 'object') throw new Error('缺少工业数据准入契约；来源不明的数据不得写入');
  const sourceSystem = requireText(input.sourceSystem, 'sourceSystem');
  if (!SOURCES.has(sourceSystem as IndustrialSourceSystem) || sourceSystem !== expectedSource) {
    throw new Error(`不支持或不匹配的数据来源 ${sourceSystem}；仅允许 ${expectedSource}`);
  }
  const sourceRecord = requireText(input.sourceRecord, 'sourceRecord');
  const sourceTimezone = requireText(input.sourceTimezone, 'sourceTimezone');
  assertTimezone(sourceTimezone);
  const qualityCode = requireText(input.qualityCode, 'qualityCode');
  if (!QUALITY_CODES.has(qualityCode as IndustrialQualityCode)) throw new Error('qualityCode 必须为 good、suspect 或 bad');
  if (qualityCode !== 'good') throw new Error('质量码为 suspect/bad 的数据只能进入待确认流程；当前文件适配器拒绝直接写入');
  if (input.unitsConfirmed !== true) throw new Error('未确认源文件单位与受控映射一致，拒绝写入');
  const normalizedEventTime = requireText(eventTime, 'eventTime');
  if (!Number.isFinite(new Date(normalizedEventTime.replace('T', ' ') + 'Z').getTime())) {
    throw new Error('eventTime 无法解析，拒绝写入');
  }
  const key = requireText(idempotencyKey, 'idempotencyKey');
  return {
    sourceSystem: sourceSystem as IndustrialSourceSystem,
    sourceRecord,
    sourceTimezone,
    qualityCode: qualityCode as IndustrialQualityCode,
    unitsConfirmed: true,
    sourceBatchOrCycle: input.sourceBatchOrCycle == null ? null : String(input.sourceBatchOrCycle).trim() || null,
    ingestTime: new Date().toISOString(),
    eventTime: normalizedEventTime,
    idempotencyKey: key,
    resumeStrategy: 'reprocess_unmapped_only',
  };
}
