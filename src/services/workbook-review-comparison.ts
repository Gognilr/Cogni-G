/** W3-2：在显式确认的同口径、同期覆盖下，只读比较一张工作表。 */
import { WorkbookReviewError, type ReviewInput } from './workbook-review-service';

export interface ComparisonSpec {
  period: number;
  metric: number;
  group?: number;
  batch?: number;
  before: string;
  after: string;
  unit: 'percent' | 'number';
  sameDefinition: boolean;
  sameCoverage: boolean;
  numerator?: number;
  denominator?: number;
  sameBasis?: boolean;
}

type RatioBasis = { numeratorSum: number; denominatorSum: number };

type RatioIssue = { row:number; column:number; reason:'MISSING' | 'FORMAT' | 'NUMBER' | 'POSITIVE' };

export interface WorkbookComparison {
  /** First unusable input in each selected period; no extra cell values or file references. */
  ratioIssues: RatioIssue[];
  methodVersion: 1;
  beforeRows: number;
  afterRows: number;
  totalBeforeBasis: RatioBasis | null;
  totalAfterBasis: RatioBasis | null;
  before: number;
  after: number;
  delta: number;
  beforeN: number;
  afterN: number;
  groups: Array<{ name: string; before: number | null; after: number | null; beforeN: number; afterN: number }>;
  fixedMixAfter: number | null;
  totalBefore: number | null;
  totalAfter: number | null;
  /** A row without the metric can still have a valid numerator and denominator. */
  totalBeforeN: number | null;
  totalAfterN: number | null;
  excluded: Array<{ row: number; reason: string }>;
  warnings: string[];
  /** 实际计入等权值的指标格，使用 Excel 物理坐标；percent 单位为百分点量纲。 */
  sources: Array<{ address: string; period: string; value: number }>;
}

type Value = ReviewInput['sheet']['rows'][number][number] | undefined;
type Side = 'before' | 'after';

function reject(code: string, message: string): never {
  throw new WorkbookReviewError(code, message);
}

function finite(value: number): number {
  if (!Number.isFinite(value)) reject('REVIEW_NUMBER_RANGE', '计算超过可表示的数值范围');
  return Object.is(value, -0) ? 0 : value;
}

/** 补偿求和；全程不做显示舍入。 */
class Sum {
  private sum = 0;
  private correction = 0;
  add(value: number): void {
    const next = finite(this.sum + value);
    this.correction = finite(this.correction + (Math.abs(this.sum) >= Math.abs(value)
      ? (this.sum - next) + value : (value - next) + this.sum));
    this.sum = next;
  }
  value(): number { return finite(this.sum + this.correction); }
}

class Mean {
  readonly sum = new Sum();
  count = 0;
  add(value: number): void { this.sum.add(value); this.count++; }
  value(): number | null { return this.count === 0 ? null : finite(this.sum.value() / this.count); }
}

function label(value: Value): string | null {
  if (typeof value === 'string') return value.trim() || null;
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : null;
}
function blank(value: Value): boolean {
  return value == null || (typeof value === 'string' && !value.trim());
}

function address(column: number, row: number): string {
  let letters = '';
  for (let n = column + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    letters = String.fromCharCode(65 + (n - 1) % 26) + letters;
  }
  return letters + row;
}

class Ratio {
  private readonly numerators = new Sum();
  private readonly denominators = new Sum();
  firstIssue: RatioIssue | null = null;
  private count = 0;
  add(row: Value[], physicalRow: number, pair: {numerator:number;denominator:number},
      percentages: Set<string>, firstColumn: number): void {
    const read = (column: number): number | null => {
      const value = row[column];
      let reason: RatioIssue['reason'];
      if (blank(value)) reason = 'MISSING';
      else if (percentages.has(address(firstColumn + column, physicalRow))) reason = 'FORMAT';
      else if (typeof value !== 'number' || !Number.isFinite(value)) reason = 'NUMBER';
      else if (column === pair.denominator && value <= 0) reason = 'POSITIVE';
      else return value;
      this.firstIssue ??= {row:physicalRow,column,reason};
      return null;
    };
    const numerator = read(pair.numerator);
    if (numerator === null) return;
    const denominator = read(pair.denominator);
    if (denominator === null) return;
    this.count++;
    this.numerators.add(numerator);
    this.denominators.add(denominator);
  }
  includedCount(): number | null { return this.firstIssue || this.count === 0 ? null : this.count; }
  basis(): RatioBasis | null {
    return this.includedCount() === null ? null :
      { numeratorSum: this.numerators.value(), denominatorSum: this.denominators.value() };
  }
  value(scale: number): number | null {
    if (this.firstIssue || this.count === 0) return null;
    return finite(this.numerators.value() / this.denominators.value() * scale);
  }
}

export function compareWorkbook(input: ReviewInput, spec: ComparisonSpec): WorkbookComparison {
  if (!spec || spec.sameDefinition !== true) reject('REVIEW_DEFINITION', '指标定义尚未确认一致，不能比较');
  if (spec.sameCoverage !== true) reject('REVIEW_COVERAGE', '两期数据覆盖范围尚不可比');
  if (spec.unit !== 'percent' && spec.unit !== 'number') reject('REVIEW_UNIT', '指标单位尚未确认');
  const beforeLabel = typeof spec.before === 'string' ? spec.before.trim() : '';
  const afterLabel = typeof spec.after === 'string' ? spec.after.trim() : '';
  if (!beforeLabel || !afterLabel || beforeLabel === afterLabel) reject('REVIEW_PERIOD', '请选择不同的两个时期');

  const { sheet } = input;
  const { rows, rowNumbers } = sheet;
  const firstColumn = sheet.review?.firstColumn;
  const header = rows[0];
  if (sheet.truncated || !sheet.review || !header || rows.length < 2 ||
    firstColumn == null || !Number.isInteger(firstColumn) || firstColumn < 0 ||
    firstColumn + header.length > 16384 || rows.length !== rowNumbers.length ||
    rowNumbers.some((row, i) => !Number.isInteger(row) || row < 1 || row > 1048576 || (i > 0 && row <= rowNumbers[i - 1]))) {
    reject('REVIEW_RANGE', '缺少完整的工作表或原格定位');
  }
  const columns = [spec.period, spec.metric, spec.group, spec.batch, spec.numerator, spec.denominator];
  const specified = columns.filter((column): column is number => column !== undefined);
  if (spec.period === undefined || spec.metric === undefined ||
    new Set(specified).size !== specified.length ||
    specified.some(column => !Number.isInteger(column) || column < 0 || column >= header.length || blank(header[column]))) {
    reject('REVIEW_COLUMNS', '请选择不同且有效的数据列');
  }

  const percentages = new Set(sheet.review.percentCells);
  const scale = spec.unit === 'percent' ? 100 : 1;
  const metrics = { before: new Mean(), after: new Mean() };
  const pairs = new Map<string, Record<Side, Mean>>();
  const groupFormats = new Set<'percent' | 'plain'>();
  const batchIds = new Set<string>();
  // Excel 可把数值 1 显示成 001；不能把它与文本 "001" 当成两批，也不能猜测合并。
  // 只检测跨类型歧义。文本 "1" 和文本 "001" 仍按各自原标识处理。
  const numericBatches = new Set<string>();
  const paddedBatchAliases = new Set<string>();
  const periodRows = { before: 0, after: 0 };
  const ratioConfig = spec.sameBasis === true && spec.numerator !== undefined && spec.denominator !== undefined
    ? { numerator: spec.numerator, denominator: spec.denominator } : null;
  const ratios = { before: new Ratio(), after: new Ratio() };
  const warnings = new Set<string>();
  const excluded: WorkbookComparison['excluded'] = [];
  const sources: WorkbookComparison['sources'] = [];
  let fixedMixComplete = true;
  if (spec.batch === undefined) warnings.add('REVIEW_BY_ROWS');

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    const physicalRow = rowNumbers[i];
    const period = label(row[spec.period]);
    let side: Side;
    if (period === beforeLabel) side = 'before';
    else if (period === afterLabel) side = 'after';
    else {
      excluded.push({ row: physicalRow, reason: period ? 'PERIOD_NOT_SELECTED' : 'PERIOD_MISSING' });
      if (!period) fixedMixComplete = false;
      continue;
    }

    periodRows[side]++;
    if (spec.batch !== undefined) {
      const batch = label(row[spec.batch]);
      // 无法消歧的复检、跨期或跨组重号不得按独立批次计数。
      if (!batch || batchIds.has(batch)) {
        reject('REVIEW_BATCH_IDENTITY', '所选时期含缺失或重复批次标识，请先核对来源');
      }
      const rawBatch = row[spec.batch];
      if (typeof rawBatch === 'number' && Number.isInteger(rawBatch)) {
        numericBatches.add(batch);
      } else if (typeof rawBatch === 'string' && /^-?0[0-9]+$/.test(batch)) {
        const alias = batch.replace(/^(-?)0+(?=[0-9])/, '$1');
        paddedBatchAliases.add(alias === '-0' ? '0' : alias);
      }
      batchIds.add(batch);
    }

    const group = spec.group === undefined ? null : label(row[spec.group]);
    if (spec.group !== undefined && group === null) {
      warnings.add('REVIEW_GROUP_MISSING');
      fixedMixComplete = false;
    } else if (spec.group !== undefined) {
      // Labels are not quantities to convert. Excel may store both 10% and 0.1 as 0.1.
      const marked = typeof row[spec.group] === 'number' &&
        percentages.has(address(firstColumn + spec.group, physicalRow));
      groupFormats.add(marked ? 'percent' : 'plain');
    }

    if (ratioConfig !== null) {
      ratios[side].add(row, physicalRow, ratioConfig, percentages, firstColumn);
    }

    const raw = row[spec.metric];
    if (blank(raw)) {
      excluded.push({ row: physicalRow, reason: 'METRIC_MISSING' });
      warnings.add('REVIEW_METRIC_MISSING');
      fixedMixComplete = false;
      continue;
    }
    const cellAddress = address(firstColumn + spec.metric, physicalRow);
    if (typeof raw !== 'number' || !Number.isFinite(raw) || percentages.has(cellAddress) !== (scale === 100)) {
      reject('REVIEW_UNIT', cellAddress + ' 的计量单位、格式或数值无法确认');
    }
    const value = finite(raw * scale);
    metrics[side].add(value);
    sources.push({ address: cellAddress, period, value });

    if (group !== null) {
      let pair = pairs.get(group);
      if (!pair) {
        pair = { before: new Mean(), after: new Mean() };
        pairs.set(group, pair);
      }
      pair[side].add(value);
    }
  }

  for (const alias of paddedBatchAliases) {
    if (numericBatches.has(alias)) reject('REVIEW_BATCH_AMBIGUOUS', '批号存在跨类型前导零歧义');
  }
  const before = metrics.before.value();
  const after = metrics.after.value();
  if (before === null || after === null) reject('REVIEW_NO_COMPARABLE_ROWS', '所选两期都必须有可比较的数值');

  const mixedGroups = groupFormats.size > 1;
  if (mixedGroups) {
    pairs.clear();
    warnings.add('REVIEW_GROUP_FORMAT');
  }
  const percentLabel = !mixedGroups && groupFormats.has('percent')
    ? new Intl.NumberFormat('en-US', { style: 'percent', maximumSignificantDigits: 17, useGrouping: false }) : null;
  const groups = [...pairs].map(([name, pair]) => ({
    name: percentLabel ? percentLabel.format(Number(name)) : name,
    before: pair.before.value(), after: pair.after.value(),
    beforeN: pair.before.count, afterN: pair.after.count,
  }));
  if (metrics.before.count < 3 || metrics.after.count < 3) warnings.add('REVIEW_SMALL_SAMPLE');
  if (groups.some(group => (group.beforeN > 0 && group.beforeN < 3) ||
    (group.afterN > 0 && group.afterN < 3))) warnings.add('REVIEW_SMALL_GROUP_SAMPLE');
  if (groups.some(group => group.before === null || group.after === null)) fixedMixComplete = false;

  let fixedMixAfter: number | null = null;
  if (spec.group !== undefined && !mixedGroups) {
    if (fixedMixComplete && groups.length > 0) {
      const mix = new Sum();
      for (const group of groups) {
        // 上面先验证了两期在每一个组均有有效值。
        if (group.after === null) reject('REVIEW_NO_COMPARABLE_ROWS', '分组缺少本期数值');
        mix.add((group.beforeN / metrics.before.count) * group.after);
      }
      fixedMixAfter = mix.value();
    } else {
      warnings.add('REVIEW_FIXED_MIX_INCOMPLETE');
    }
  }

  const totalBefore = ratioConfig !== null ? ratios.before.value(scale) : null;
  const totalAfter = ratioConfig !== null ? ratios.after.value(scale) : null;
  if (ratioConfig === null) warnings.add('REVIEW_TOTAL_UNCONFIRMED');
  else {
    if (totalBefore === null) warnings.add('REVIEW_TOTAL_BEFORE_INVALID');
    if (totalAfter === null) warnings.add('REVIEW_TOTAL_AFTER_INVALID');
  }

  return {
    methodVersion: 1, beforeRows: periodRows.before, afterRows: periodRows.after,
    totalBeforeBasis: ratios.before.basis(), totalAfterBasis: ratios.after.basis(),
    before, after, delta: finite(after - before),
    beforeN: metrics.before.count, afterN: metrics.after.count,
    groups, fixedMixAfter, totalBefore, totalAfter,
    totalBeforeN: ratios.before.includedCount(), totalAfterN: ratios.after.includedCount(),
    ratioIssues: [ratios.before.firstIssue, ratios.after.firstIssue].filter((issue): issue is RatioIssue => issue !== null),
    excluded, warnings: [...warnings], sources,
  };
}
