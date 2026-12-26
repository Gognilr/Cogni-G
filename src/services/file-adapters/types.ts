/**
 * V6.0 G1 · 离线文件适配器统一契约（方案 G-01）
 *
 * 五签名收口：parseLocalFile / validateSchema / mapFields / extractTimeRange / getImportedQuality。
 * CSV / Excel / JSON 三个适配器各自实现同一套签名，导入链路只面向本接口编程。
 *
 * 单机离线红线：适配器**只读本地文件**，不得出现任何网络客户端、企业 Historian API、
 * 账号凭据或后台轮询；文件之外的一切来源都不是本层的职责。
 */

/** 单元格原子值（AOA 表示法） */
export type CellValue = string | number | null;

export type FileAdapterKind = 'csv' | 'excel' | 'json';

/** 表布局：宽表 = 时间列 + 每位号一列；长表 = 时间/位号/数值三列 */
export type TableLayout = 'wide' | 'long';

export interface ParseOptions {
  /** 最大读取行数（含表头与表头前的说明行）；<=0 使用适配器安全上限，不表示无限制 */
  maxRows?: number;
  /** Excel 专用：工作表名或序号（默认首个 sheet） */
  sheet?: string | number;
  /**
   * V6.9 F3：文本类适配器只读文件开头这么多字节（在最后一个换行处截断），用于预览与读法判定；
   * 此时不按文件大小拒收，SHA-256 仍对整份文件流式计算。不给则整份读入（受整份读入上限约束）。
   */
  headBytes?: number;
}

/** parseLocalFile 的统一产物：原始 AOA + 文件级证据（SHA-256）+ 表头定位 */
export interface ParsedFile {
  kind: FileAdapterKind;
  filePath: string;
  fileName: string;
  /** 文件内容 SHA-256（导入回执与血缘证据的唯一文件指纹） */
  sha256: string;
  /** 原始行（含表头前的标题/登记/说明行，不做删减，便于取证） */
  rows: CellValue[][];
  /** 表头所在行下标（CSV/JSON 恒为 0；Excel 交接模板有前置说明行时自动定位） */
  headerRowIndex: number;
  /** 表头文本（已 trim） */
  header: string[];
  /** 数据行数 = rows.length - headerRowIndex - 1 */
  dataRowCount: number;
  /** 已知总行数（Excel/JSON 可知；CSV 截断读取时为 null） */
  totalRowsHint: number | null;
  /** 是否因 maxRows 截断 */
  truncated: boolean;
  /** Excel 实际读取的 sheet 名 */
  sheetName: string | null;
  /** J15：实际采用的文本编码（仅文本类适配器给出）。 */
  encoding?: 'utf8' | 'gbk';
  /** J15：两种编码都解不干净——调用方应提示用户另存为 UTF-8。 */
  encodingLossy?: boolean;
  /** B1-2：文本类文件嗅探到的统一分隔符（预览与流式解析共用）。 */
  delimiter?: ',' | ';' | '\t';
  /** V6.9 F6：Excel 工作簿里全部工作表名（只有一张或非 Excel 时可缺省）。 */
  sheetNames?: string[];
  /** V6.9 I1：第一行数据的下标（表头下方有描述 / 单位行时大于 headerRowIndex + 1）；缺省为 headerRowIndex + 1。 */
  dataStartIndex?: number;
  /** V6.9 I1：第一个位号列（日期、时间分两列时为 2）；缺省为 1。 */
  tagStartColumn?: number;
}

export interface SchemaSpec {
  /** 指定布局；不给则由内容推断 */
  layout?: TableLayout;
  /** 必须出现在表头中的列名（交接模板/LIMS 模板用） */
  requiredHeaders?: string[];
}

export interface SchemaValidation {
  ok: boolean;
  layout: TableLayout;
  errors: string[];
  warnings: string[];
  /** 时间戳列下标（宽表/长表均为 0） */
  timeColumn: number;
  /** 宽表位号列；长表为空数组（位号在行内） */
  tagColumns: { col: number; tag: string }[];
}

/** 位号映射条目（由调用方从 historian_tag_mappings 载入；适配器不碰数据库） */
export interface TagMappingEntry {
  field_code: string;
  scale: number;
  offset: number;
}

export interface MapFieldsOptions {
  layout: TableLayout;
  validation?: SchemaValidation;
}

export interface MappedSample {
  tag: string;
  fieldCode: string;
  sampledAt: string;
  value: number;
}

export interface UnmappedSampleRow {
  tag: string;
  sampledAt: string;
  value: number;
}

/** 工业特殊值与半定量原值细分语义状态（OPT-08 / B2-3）。 */
export type IndustrialValueStatus =
  | 'exact'
  | 'below_lod'
  | 'not_detected'
  | 'sensor_fault'
  | 'out_of_range'
  | 'uncertain_reading'
  | 'percent'
  | 'empty'
  | 'ambiguous_decimal_comma'
  | 'invalid_comma_grouping'
  | 'non_numeric';

/** 工业五类特殊值及基础大类（用于下游按类汇总与训练隔离门禁）。 */
export type IndustrialValueCategory =
  | 'exact'
  | 'below_lod'
  | 'sensor_fault'
  | 'out_of_range'
  | 'uncertain_reading'
  | 'percent'
  | 'empty'
  | 'ambiguous'
  | 'non_numeric';

export type ComparisonOperator = '<' | '<=' | '>' | '>=';
export type RangeBoundDirection = 'over' | 'under';

/** 工业原值统一状态建模对象：保留原值、符号、单位、上下限与语义状态，并显式标明是否可进入精确数值训练。 */
export interface IndustrialValueState {
  raw: string;
  status: IndustrialValueStatus;
  category: IndustrialValueCategory;
  /** 仅 status === 'exact' 且为有限数值时非空；ND/检出限/坏点/超量程/带不确定度/百分比一律为 null。 */
  value: number | null;
  /** 训练门卫：仅明确无歧义的精确有限读数为 true，其余一律为 false。 */
  trainable_numeric: boolean;
  operator: ComparisonOperator | null;
  /** 检出限数值（仅当原文明确给出如 <0.01、≤5 时非空；未知检出限绝不无依据补造，恒为 null）。 */
  detectionLimit: number | null;
  lowerBound: number | null;
  upperBound: number | null;
  boundDirection: RangeBoundDirection | null;
  /** 带不确定度读数的主读数或百分比的参考数值（绝不等同于可训练精确 value）。 */
  nominalValue: number | null;
  /** 带不确定度读数的不确定度幅度（如 12.4±0.2 中的 0.2）。 */
  uncertainty: number | null;
  /** 量纲/单位提示（如 '%'、'ppm'、'mg/L'；绝不静默剥离）。 */
  unitHint: string | null;
  label: string;
}

/** 时序适配器保留的工业特殊值观测记录（不进入精确数值样本，不静默转 0）。 */
export interface SpecialValueObservation {
  tag: string;
  fieldCode: string | null;
  sampledAt: string;
  sourceRow: number;
  sourceCol?: number;
  state: IndustrialValueState;
}

export interface MappedResult {
  samples: MappedSample[];
  unmapped: UnmappedSampleRow[];
  unmappedTagCounts: { tag: string; count: number }[];
  badRows: number;
  badRowExamples: string[];
  dataRowCount: number;
  /** B2-3：保留的工业特殊值与半定量原值记录（全部 trainable_numeric: false，绝不冒充精确样本）。 */
  specialValues?: SpecialValueObservation[];
  /** B2-3：按工业特殊值大类统计的计数。 */
  specialValueCounts?: Partial<Record<IndustrialValueCategory, number>>;
}

export interface TimeRange {
  from: string | null;
  to: string | null;
}

export interface ImportedQuality {
  /** mappingCoverage × rowValidity，两位小数；没有任何有效读数时为 null */
  qualityScore: number | null;
  /** 是否存在足够的有效读数可供评分 */
  assessable: boolean;
  mappingCoverage: number;
  rowValidity: number;
  totalReadings: number;
  mappedReadings: number;
  badRows: number;
}

/**
 * 文件适配器统一接口（G-01 五签名）。
 * 新增文件类型 = 新增一个实现，**不得另起一条导入路径**。
 */
export interface FileAdapter {
  readonly kind: FileAdapterKind;
  readonly extensions: readonly string[];
  supports(filePath: string): boolean;
  parseLocalFile(filePath: string, options?: ParseOptions): Promise<ParsedFile>;
  validateSchema(parsed: ParsedFile, spec?: SchemaSpec): SchemaValidation;
  mapFields(parsed: ParsedFile, mappings: Map<string, TagMappingEntry>, options: MapFieldsOptions): MappedResult;
  extractTimeRange(mapped: MappedResult): TimeRange;
  getImportedQuality(mapped: MappedResult): ImportedQuality;
}

/** 适配器层错误（带机器可读 errorCode，便于 IPC 分类返回） */
export class FileAdapterError extends Error {
  readonly errorCode: string;
  constructor(errorCode: string, message: string) {
    super(message);
    this.name = 'FileAdapterError';
    this.errorCode = errorCode;
  }
}
