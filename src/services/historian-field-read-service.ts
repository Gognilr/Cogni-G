/**
 * V6.9 I4 field read boundary. Physical SQL stays behind HistorianFieldReadAdapter;
 * this module consumes only bounded pages of canonical facts and their complete
 * contribution proof. It never changes the stored canonical value.
 */

export type HistorianReadPurpose = 'task' | 'preview' | 'receipt' | 'training' | 'grouping' | 'display' | 'demo_receipt' | 'demo_training';
export type HistorianReadOrder = 'asc' | 'desc';

export interface HistorianFieldReadRequest {
  processCode: string;
  start?: string;
  end?: string;
  allowedBatchIds: readonly number[];
  purpose: HistorianReadPurpose;
  order?: HistorianReadOrder;
  pageSize: number;
  cursor?: string;
}

export interface HistorianFieldSeriesRequest extends HistorianFieldReadRequest {
  fieldCode: string;
}

export interface HistorianReceiptReadRequest extends HistorianFieldReadRequest {
  batchId: number;
}

export interface HistorianFieldContribution {
  receiptId: number;
  value: number;
  processCode: string | null;
  dataOrigin: string | null;
  /** Revision of the binding active now, never a frozen import-time plan revision. */
  currentBindingRevision: number | null;
}

export interface HistorianFieldConflict {
  status: string;
  existingReceiptId: number;
  incomingReceiptId: number;
  existingValue: number;
  incomingValue: number;
}

export type HistorianFieldScope =
  | { kind: 'process'; processCode: string }
  | { kind: 'shared'; applicableProcessCodes: readonly string[] }
  | { kind: 'unknown' };

export interface HistorianCorrectedWindow {
  windowId: number;
  batchId: number;
  processCode: string | null;
  dataOrigin: string | null;
  start: string;
  end: string;
}

/** Conceptual canonical fact. sampledAt is strict wall-clock seconds, not a JS Date. */
export interface HistorianFieldReadFact {
  fieldCode: string;
  sampledAt: string;
  canonicalValue: number;
  winnerReceiptId: number;
  /** Receipt IDs currently stored in canonical observation_sources, not every equal-valued candidate. */
  canonicalSourceReceiptIds: readonly number[];
  completeContributions: boolean;
  fieldScope: HistorianFieldScope;
  contributions: readonly HistorianFieldContribution[];
  conflicts: readonly HistorianFieldConflict[];
  correctedWindows: readonly HistorianCorrectedWindow[];
}

export interface HistorianFieldReadPage {
  facts: readonly HistorianFieldReadFact[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface HistorianFieldReadFilter extends HistorianFieldReadRequest {
  fieldCode?: string;
  receiptId?: number;
}

export interface HistorianFieldReadAdapter {
  /** Must return facts for one bounded page; no whole-store materialization. */
  readPage(filter: HistorianFieldReadFilter): HistorianFieldReadPage;
}

export interface HistorianFieldReadCounts {
  excludedUnknownProcess: number;
  excludedWrongProcess: number;
  excludedUnknownFieldScope: number;
  excludedUnknownOrigin: number;
  excludedIneligibleOrigin: number;
  excludedAcl: number;
  excludedIncompleteContributions: number;
  excludedInvalidCanonicalValue: number;
  excludedInvalidWinner: number;
  excludedCorrectedWindow: number;
  suppressedConflicts: number;
  rejectedInvalidTimestamp: number;
  excludedOutsideRange: number;
  excludedQueryMismatch: number;
}

export interface HistorianFieldReadSource {
  receiptId: number;
  currentBindingRevision: number | null;
}

export interface HistorianFieldReadConflict {
  existingReceiptId: number;
  incomingReceiptId: number;
  existingValue: number;
  incomingValue: number;
}

export interface HistorianFieldReadPoint {
  fieldCode: string;
  sampledAt: string;
  value: number;
  winnerReceiptId: number;
  sources: readonly HistorianFieldReadSource[];
  openConflicts: readonly HistorianFieldReadConflict[];
  correctedWindows: readonly Pick<HistorianCorrectedWindow, 'windowId' | 'start' | 'end'>[];
  receiptContributions?: readonly { receiptId: number; value: number; supportsCanonical: boolean; currentBindingRevision: number | null }[];
}

export interface HistorianFieldReadResult {
  points: readonly HistorianFieldReadPoint[];
  counts: HistorianFieldReadCounts;
  nextCursor: string | null;
  hasMore: boolean;
}

const ALLOWED_PURPOSES = new Set<HistorianReadPurpose>(['task', 'preview', 'receipt', 'training', 'grouping', 'display', 'demo_receipt', 'demo_training']);
// The current historian import writer emits IMPORTED. Unknown/null origins fail closed.
const ADMITTED_HISTORIAN_ORIGINS = new Set(['IMPORTED']);
const DISPLAY_HISTORIAN_ORIGINS = new Set(['IMPORTED', 'SYNTHETIC_DEMO', 'V65_SYNTHETIC_DEMO']);
const CORRECTED_WINDOW_EXCLUSION_PURPOSES = new Set<HistorianReadPurpose>(['training', 'grouping', 'demo_training']);

function emptyCounts(): HistorianFieldReadCounts {
  return {
    excludedUnknownProcess: 0, excludedWrongProcess: 0, excludedUnknownFieldScope: 0,
    excludedUnknownOrigin: 0, excludedIneligibleOrigin: 0, excludedAcl: 0,
    excludedIncompleteContributions: 0, excludedInvalidCanonicalValue: 0, excludedInvalidWinner: 0, excludedCorrectedWindow: 0,
    suppressedConflicts: 0, rejectedInvalidTimestamp: 0, excludedOutsideRange: 0, excludedQueryMismatch: 0,
  };
}

function validWallSeconds(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(value)) return false;
  const [date, time] = value.split('T');
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute, second] = time.split(':').map(Number);
  if (year < 100 || month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day >= 1 && day <= days[month - 1];
}

/** G8 integer seconds codec: UTC arithmetic only, strict round-trip, no Date.parse normalization. */
export function wallTimeToEpochSeconds(value: string): number {
  if (!validWallSeconds(value)) throw new Error('FIELD_READ_TIMESTAMP_INVALID');
  const [date, time] = value.split('T');
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute, second] = time.split(':').map(Number);
  const seconds = Math.floor(Date.UTC(year, month - 1, day, hour, minute, second) / 1000);
  if (epochSecondsToWallTime(seconds) !== value) throw new Error('FIELD_READ_TIMESTAMP_ROUNDTRIP_FAILED');
  return seconds;
}

export function epochSecondsToWallTime(seconds: number): string {
  if (!Number.isSafeInteger(seconds)) throw new Error('FIELD_READ_EPOCH_SECONDS_INVALID');
  const date = new Date(seconds * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  const value = `${String(date.getUTCFullYear()).padStart(4, '0')}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}T${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`;
  if (!validWallSeconds(value) || Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds()) / 1000) !== seconds) {
    throw new Error('FIELD_READ_EPOCH_SECONDS_INVALID');
  }
  return value;
}

function validateRequest(request: HistorianFieldReadRequest): void {
  if (!request || typeof request.processCode !== 'string' || !request.processCode.trim()) throw new Error('FIELD_READ_PROCESS_REQUIRED');
  if (!Array.isArray(request.allowedBatchIds) || request.allowedBatchIds.some(id => !Number.isSafeInteger(id) || id <= 0)) throw new Error('FIELD_READ_ALLOWED_BATCH_IDS_REQUIRED');
  if (!ALLOWED_PURPOSES.has(request.purpose)) throw new Error('FIELD_READ_PURPOSE_INVALID');
  if (request.order !== undefined && request.order !== 'asc' && request.order !== 'desc') throw new Error('FIELD_READ_ORDER_INVALID');
  if (!Number.isSafeInteger(request.pageSize) || request.pageSize <= 0) throw new Error('FIELD_READ_PAGE_SIZE_INVALID');
  if (request.start !== undefined && !validWallSeconds(request.start)) throw new Error('FIELD_READ_START_INVALID');
  if (request.end !== undefined && !validWallSeconds(request.end)) throw new Error('FIELD_READ_END_INVALID');
  if (request.start !== undefined && request.end !== undefined && request.start > request.end) throw new Error('FIELD_READ_RANGE_INVALID');
}

function fieldApplies(scope: HistorianFieldScope, processCode: string): boolean {
  if (scope.kind === 'process') return scope.processCode === processCode;
  return scope.kind === 'shared' && Array.isArray(scope.applicableProcessCodes) && scope.applicableProcessCodes.includes(processCode);
}

function originState(origin: string | null, counts: HistorianFieldReadCounts): boolean {
  if (typeof origin !== 'string' || !origin) {
    counts.excludedUnknownOrigin += 1;
    return false;
  }
  if (!ADMITTED_HISTORIAN_ORIGINS.has(origin)) {
    counts.excludedIneligibleOrigin += 1;
    return false;
  }
  return true;
}

function originAllowed(origin: string | null, purpose: HistorianReadPurpose, counts: HistorianFieldReadCounts): boolean {
  if (purpose === 'demo_receipt' || purpose === 'demo_training') {
    if (typeof origin !== 'string' || !origin) { counts.excludedUnknownOrigin += 1; return false; }
    if (!DISPLAY_HISTORIAN_ORIGINS.has(origin)) { counts.excludedIneligibleOrigin += 1; return false; }
    return true;
  }
  if (purpose !== 'display') return originState(origin, counts);
  if (typeof origin !== 'string' || !origin) { counts.excludedUnknownOrigin += 1; return false; }
  if (!DISPLAY_HISTORIAN_ORIGINS.has(origin)) { counts.excludedIneligibleOrigin += 1; return false; }
  return true;
}

function isReceiptEligible(source: HistorianFieldContribution, processCode: string, purpose: HistorianReadPurpose, allowed: Set<number>, counts: HistorianFieldReadCounts): boolean {
  if (!Number.isSafeInteger(source.receiptId) || source.receiptId <= 0 || !allowed.has(source.receiptId)) {
    counts.excludedAcl += 1;
    return false;
  }
  if (typeof source.processCode !== 'string' || !source.processCode) {
    counts.excludedUnknownProcess += 1;
    return false;
  }
  if (source.processCode !== processCode) {
    counts.excludedWrongProcess += 1;
    return false;
  }
  return originAllowed(source.dataOrigin, purpose, counts);
}

export class HistorianFieldReadService {
  constructor(private readonly adapter: HistorianFieldReadAdapter) {
    if (!adapter || typeof adapter.readPage !== 'function') throw new Error('FIELD_READ_ADAPTER_REQUIRED');
  }

  readProcessWindow(request: HistorianFieldReadRequest): HistorianFieldReadResult {
    return this.read(request);
  }

  readFieldSeries(request: HistorianFieldSeriesRequest): HistorianFieldReadResult {
    if (typeof request.fieldCode !== 'string' || !request.fieldCode.trim()) throw new Error('FIELD_READ_FIELD_REQUIRED');
    return this.read(request, { fieldCode: request.fieldCode });
  }

  readReceiptContribution(request: HistorianReceiptReadRequest): HistorianFieldReadResult {
    validateRequest(request);
    if (!Number.isSafeInteger(request.batchId) || request.batchId <= 0) throw new Error('FIELD_READ_RECEIPT_REQUIRED');
    if (!request.allowedBatchIds.includes(request.batchId)) throw new Error('FIELD_READ_RECEIPT_FORBIDDEN');
    return this.read(request, { receiptId: request.batchId });
  }

  private read(request: HistorianFieldReadRequest, extra: Pick<HistorianFieldReadFilter, 'fieldCode' | 'receiptId'> = {}): HistorianFieldReadResult {
    validateRequest(request);
    const page = this.adapter.readPage({ ...request, ...extra });
    if (!page || !Array.isArray(page.facts) || typeof page.hasMore !== 'boolean' ||
        (page.hasMore && (typeof page.nextCursor !== 'string' || !page.nextCursor))) throw new Error('FIELD_READ_ADAPTER_PAGE_INVALID');
    if (page.facts.length > request.pageSize) throw new Error('FIELD_READ_ADAPTER_PAGE_OVERFLOW');
    const counts = emptyCounts();
    const allowed = new Set(request.allowedBatchIds);
    const points: HistorianFieldReadPoint[] = [];
    const keyCounts = new Map<string, number>();
    for (const fact of page.facts) {
      const key = `${fact.fieldCode}\u0000${fact.sampledAt}`;
      keyCounts.set(key, (keyCounts.get(key) ?? 0) + 1);
    }

    for (const fact of page.facts) {
      if ((keyCounts.get(`${fact.fieldCode}\u0000${fact.sampledAt}`) ?? 0) > 1) {
        counts.excludedIncompleteContributions += 1;
        continue;
      }
      if (!validWallSeconds(fact.sampledAt)) { counts.rejectedInvalidTimestamp += 1; continue; }
      try { wallTimeToEpochSeconds(fact.sampledAt); } catch { counts.rejectedInvalidTimestamp += 1; continue; }
      if ((request.start !== undefined && fact.sampledAt < request.start) || (request.end !== undefined && fact.sampledAt > request.end)) {
        counts.excludedOutsideRange += 1;
        continue;
      }
      if ((extra.fieldCode !== undefined && fact.fieldCode !== extra.fieldCode) ||
          (extra.receiptId !== undefined && (!Array.isArray(fact.contributions) || !fact.contributions.some((source: HistorianFieldContribution) => source.receiptId === extra.receiptId)))) {
        counts.excludedQueryMismatch += 1;
        continue;
      }
      if (!fact.fieldCode || fact.fieldScope.kind === 'unknown') {
        counts.excludedUnknownFieldScope += 1;
        continue;
      }
      if (fact.fieldScope.kind === 'process' && fact.fieldScope.processCode !== request.processCode) {
        counts.excludedWrongProcess += 1;
        continue;
      }
      if (!fieldApplies(fact.fieldScope, request.processCode)) {
        counts.excludedUnknownFieldScope += 1;
        continue;
      }
      if (!fact.completeContributions || !Array.isArray(fact.contributions)) {
        counts.excludedIncompleteContributions += 1;
        continue;
      }
      if (!Number.isFinite(fact.canonicalValue)) {
        counts.excludedInvalidCanonicalValue += 1;
        continue;
      }
      if (!Array.isArray(fact.canonicalSourceReceiptIds) || fact.canonicalSourceReceiptIds.length === 0 ||
          !fact.canonicalSourceReceiptIds.includes(fact.winnerReceiptId)) {
        counts.excludedIncompleteContributions += 1;
        continue;
      }
      const contributionPairs = new Map<string, HistorianFieldContribution>();
      const contributionMetadata = new Map<number, HistorianFieldContribution>();
      let invalidContributionSet = false;
      for (const contribution of fact.contributions) {
        const key = `${contribution.receiptId}\u0000${contribution.value}`;
        const priorMetadata = contributionMetadata.get(contribution.receiptId);
        if (priorMetadata && (priorMetadata.processCode !== contribution.processCode ||
            priorMetadata.dataOrigin !== contribution.dataOrigin ||
            priorMetadata.currentBindingRevision !== contribution.currentBindingRevision)) {
          counts.excludedIncompleteContributions += 1;
          invalidContributionSet = true;
          break;
        }
        if (!Number.isSafeInteger(contribution.receiptId) || contribution.receiptId <= 0 || !Number.isFinite(contribution.value)) {
          counts.excludedIncompleteContributions += 1;
          invalidContributionSet = true;
          break;
        }
        contributionMetadata.set(contribution.receiptId, contribution);
        contributionPairs.set(key, contribution);
      }
      if (invalidContributionSet || !contributionPairs.size) continue;
      if (fact.canonicalSourceReceiptIds.some((receiptId: number) => !contributionPairs.has(`${receiptId}\u0000${fact.canonicalValue}`))) {
        counts.excludedIncompleteContributions += 1;
        continue;
      }

      const winner = contributionPairs.get(`${fact.winnerReceiptId}\u0000${fact.canonicalValue}`);
      if (!winner) {
        counts.excludedInvalidWinner += 1;
        continue;
      }
      const winnerCounts = { ...counts };
      const winnerAllowed = isReceiptEligible(winner, request.processCode, request.purpose, allowed, winnerCounts);
      if (!winnerAllowed) {
        Object.assign(counts, winnerCounts);
        counts.excludedInvalidWinner += 1;
        continue;
      }

      const eligibleContributionPairs: HistorianFieldContribution[] = [];
      for (const contribution of contributionPairs.values()) {
        const localCounts = { ...counts };
        if (isReceiptEligible(contribution, request.processCode, request.purpose, allowed, localCounts)) eligibleContributionPairs.push(contribution);
        else Object.assign(counts, localCounts);
      }
      const sourceByReceipt = new Map<number, HistorianFieldReadSource>();
      const canonicalSourceIds = new Set(fact.canonicalSourceReceiptIds);
      for (const source of eligibleContributionPairs.filter(source => source.value === fact.canonicalValue && canonicalSourceIds.has(source.receiptId))) {
        sourceByReceipt.set(source.receiptId, { receiptId: source.receiptId, currentBindingRevision: source.currentBindingRevision });
      }
      let sources = [...sourceByReceipt.values()]
        .sort((a, b) => a.receiptId - b.receiptId);
      if (!sources.some(source => source.receiptId === fact.winnerReceiptId)) {
        counts.excludedInvalidWinner += 1;
        continue;
      }

      const correctedWindows: Array<Pick<HistorianCorrectedWindow, 'windowId' | 'start' | 'end'>> = [];
      const correctedReceipts = new Set<number>();
      for (const window of fact.correctedWindows ?? []) {
        const visible = Number.isSafeInteger(window.windowId) && window.windowId > 0 &&
          Number.isSafeInteger(window.batchId) && allowed.has(window.batchId) &&
          window.processCode === request.processCode &&
          typeof window.dataOrigin === 'string' && (request.purpose === 'display' || request.purpose === 'demo_receipt' || request.purpose === 'demo_training'
            ? DISPLAY_HISTORIAN_ORIGINS.has(window.dataOrigin) : ADMITTED_HISTORIAN_ORIGINS.has(window.dataOrigin)) &&
          validWallSeconds(window.start) && validWallSeconds(window.end) && window.start <= window.end &&
          fact.sampledAt >= window.start && fact.sampledAt <= window.end;
        if (!visible || !contributionMetadata.has(window.batchId)) continue;
        correctedWindows.push({ windowId: window.windowId, start: window.start, end: window.end });
        if (CORRECTED_WINDOW_EXCLUSION_PURPOSES.has(request.purpose)) correctedReceipts.add(window.batchId);
      }
      let winnerReceiptId = fact.winnerReceiptId;
      if (correctedReceipts.size > 0) {
        sources = sources.filter(source => !correctedReceipts.has(source.receiptId));
        if (!sources.length || (extra.receiptId !== undefined && correctedReceipts.has(extra.receiptId))) {
          counts.excludedCorrectedWindow += 1;
          continue;
        }
        // 仍使用同一个规范值，只让有资格且实际支持该值的回执代表它。
        if (correctedReceipts.has(winnerReceiptId)) winnerReceiptId = sources[0].receiptId;
      }

      const sourceByPair = new Map(eligibleContributionPairs.filter(source => !correctedReceipts.has(source.receiptId))
        .map(source => [`${source.receiptId}\u0000${source.value}`, source]));
      const conflicts: HistorianFieldReadConflict[] = [];
      for (const conflict of fact.conflicts ?? []) {
        if (conflict.status !== 'OPEN') { counts.suppressedConflicts += 1; continue; }
        const existing = sourceByPair.get(`${conflict.existingReceiptId}\u0000${conflict.existingValue}`);
        const incoming = sourceByPair.get(`${conflict.incomingReceiptId}\u0000${conflict.incomingValue}`);
        if (!existing || !incoming || existing.processCode !== incoming.processCode ||
            existing.value !== conflict.existingValue || incoming.value !== conflict.incomingValue) {
          counts.suppressedConflicts += 1;
          continue;
        }
        conflicts.push({ existingReceiptId: existing.receiptId, incomingReceiptId: incoming.receiptId,
          existingValue: conflict.existingValue, incomingValue: conflict.incomingValue });
      }

      let receiptContributions: HistorianFieldReadPoint['receiptContributions'];
      if (extra.receiptId !== undefined) {
        const contributions = eligibleContributionPairs.filter(source => source.receiptId === extra.receiptId);
        if (!contributions.length) continue;
        receiptContributions = contributions.map(contribution => ({ receiptId: contribution.receiptId,
          value: contribution.value, supportsCanonical: contribution.value === fact.canonicalValue && canonicalSourceIds.has(contribution.receiptId),
          currentBindingRevision: contribution.currentBindingRevision }))
          .sort((a, b) => a.receiptId - b.receiptId || a.value - b.value);
      }
      points.push({ fieldCode: fact.fieldCode, sampledAt: fact.sampledAt, value: fact.canonicalValue,
        winnerReceiptId, sources, openConflicts: conflicts, correctedWindows, receiptContributions });
    }
    return { points, counts, nextCursor: page.hasMore ? page.nextCursor : null, hasMore: page.hasMore };
  }
}
