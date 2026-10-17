import type Database from 'better-sqlite3';
import {
  wallTimeToEpochSeconds,
  type HistorianCorrectedWindow,
  type HistorianFieldContribution,
  type HistorianFieldConflict,
  type HistorianFieldReadAdapter,
  type HistorianFieldReadFact,
  type HistorianFieldReadFilter,
  type HistorianFieldReadPage,
  type HistorianFieldScope,
} from './historian-field-read-service';

interface ReadKey { field_code: string; sampled_at: string; observation_id: number; value: number }
interface CandidateRow extends HistorianFieldContribution { bindingKnown: number }
interface CursorPayload { version: 1; filter: string; fieldCode: string; sampledAt: string }

/** SQLite adapter for v117 canonical facts. No historian_samples projection is read. */
export class HistorianFieldReadSqliteAdapter implements HistorianFieldReadAdapter {
  constructor(private readonly db: Database.Database) {
    if (!db) throw new Error('FIELD_READ_SQLITE_DATABASE_REQUIRED');
  }

  readPage(filter: HistorianFieldReadFilter): HistorianFieldReadPage {
    this.validateFilter(filter);
    return this.db.transaction(() => this.readPageSnapshot(filter))();
  }

  private readPageSnapshot(filter: HistorianFieldReadFilter): HistorianFieldReadPage {
    const filterFingerprint = this.filterFingerprint(filter);
    const cursor = filter.cursor ? this.decodeCursor(filter.cursor, filterFingerprint) : null;
    if (filter.allowedBatchIds.length === 0) return { facts: [], hasMore: false, nextCursor: null };
    const where = [`EXISTS (SELECT 1 FROM historian_observation_contributions ec
      JOIN historian_import_batches eb ON eb.batch_id=ec.batch_id
      WHERE ec.observation_id=o.observation_id AND eb.process_code=? AND eb.batch_id IN (${filter.allowedBatchIds.map(() => '?').join(',')}))`];
    const params: Array<string | number> = [filter.processCode, ...filter.allowedBatchIds];
    if (filter.start !== undefined) { where.push('o.sampled_at>=?'); params.push(filter.start); }
    if (filter.end !== undefined) { where.push('o.sampled_at<=?'); params.push(filter.end); }
    if (filter.fieldCode !== undefined) { where.push('o.field_code=?'); params.push(filter.fieldCode); }
    if (filter.receiptId !== undefined) {
      where.push('EXISTS (SELECT 1 FROM historian_observation_contributions rc WHERE rc.observation_id=o.observation_id AND rc.batch_id=?)');
      params.push(filter.receiptId);
    }
    if (cursor) {
      where.push('(o.field_code>? OR (o.field_code=? AND o.sampled_at>?))');
      params.push(cursor.fieldCode, cursor.fieldCode, cursor.sampledAt);
    }
    const selected = this.db.prepare(`SELECT o.observation_id,o.field_code,o.sampled_at,o.value
      FROM historian_observations o WHERE ${where.join(' AND ')}
      ORDER BY o.field_code,o.sampled_at LIMIT ?`).all(...params, filter.pageSize + 1) as ReadKey[];
    const hasMore = selected.length > filter.pageSize;
    const pageKeys = hasMore ? selected.slice(0, filter.pageSize) : selected;
    const facts = pageKeys.map(key => this.readFact(key, filter));
    const last = pageKeys[pageKeys.length - 1];
    return {
      facts,
      hasMore,
      nextCursor: hasMore && last ? this.encodeCursor({ version: 1, filter: filterFingerprint,
        fieldCode: last.field_code, sampledAt: last.sampled_at }) : null,
    };
  }

  private readFact(key: ReadKey, filter: HistorianFieldReadFilter): HistorianFieldReadFact {
    const rows = this.db.prepare(`SELECT c.batch_id AS receiptId,c.candidate_value AS value,b.process_code AS processCode,
          b.data_origin AS dataOrigin,
          (SELECT rb.mapping_revision FROM historian_receipt_bindings rb WHERE rb.batch_id=c.batch_id ORDER BY rb.id DESC LIMIT 1) AS currentBindingRevision,
          EXISTS(SELECT 1 FROM historian_receipt_bindings rb WHERE rb.batch_id=c.batch_id) AS bindingKnown
        FROM historian_observation_contributions c
        LEFT JOIN historian_import_batches b ON b.batch_id=c.batch_id
        WHERE c.observation_id=? ORDER BY c.batch_id,c.candidate_value`).all(key.observation_id) as CandidateRow[];
    const contributions: HistorianFieldContribution[] = rows.map(({ receiptId, value, processCode, dataOrigin, currentBindingRevision }) => ({
      receiptId, value, processCode, dataOrigin, currentBindingRevision,
    }));
    const completeContributions = rows.length > 0 && rows.every(row => row.bindingKnown === 1);

    const canonicalSourceReceiptIds = (this.db.prepare(`SELECT DISTINCT s.batch_id AS receiptId
      FROM historian_observation_sources s WHERE s.observation_id=? ORDER BY s.batch_id`).all(key.observation_id) as Array<{ receiptId: number }>)
      .map(row => row.receiptId);
    // A stored representative is chosen only from the actual canonical source set. The adapter never judges values.
    const winnerReceiptId = canonicalSourceReceiptIds.length ? canonicalSourceReceiptIds[0] : 0;
    const fieldScope = this.readFieldScope(key.field_code);
    const conflicts = this.db.prepare(`SELECT status,existing_batch AS existingReceiptId,incoming_batch AS incomingReceiptId,
        existing_value AS existingValue,incoming_value AS incomingValue
      FROM historian_observation_conflicts WHERE field_code=? AND sampled_at=? AND status='OPEN'
      ORDER BY conflict_id`).all(key.field_code, key.sampled_at) as HistorianFieldConflict[];
    const correctedWindows = this.readCorrectedWindows(key.sampled_at, filter.processCode);

    return {
      fieldCode: key.field_code,
      sampledAt: key.sampled_at,
      canonicalValue: key.value,
      winnerReceiptId,
      canonicalSourceReceiptIds,
      completeContributions,
      fieldScope,
      contributions,
      conflicts,
      correctedWindows,
    };
  }

  private readFieldScope(fieldCode: string): HistorianFieldScope {
    const definition = this.db.prepare('SELECT process_code AS processCode FROM field_dictionary WHERE field_code=?').get(fieldCode) as
      { processCode: string | null } | undefined;
    if (!definition) return { kind: 'unknown' };
    if (definition.processCode) return { kind: 'process', processCode: definition.processCode };
    const processes = (this.db.prepare(`SELECT DISTINCT n.process_code AS processCode
      FROM cp_graph_node_metrics m JOIN cp_graph_nodes n ON n.node_id=m.node_id
      WHERE m.field_code=? AND n.process_code IS NOT NULL ORDER BY n.process_code`).all(fieldCode) as Array<{ processCode: string }>)
      .map(row => row.processCode);
    return processes.length ? { kind: 'shared', applicableProcessCodes: processes } : { kind: 'unknown' };
  }

  private readCorrectedWindows(sampledAt: string, processCode: string): HistorianCorrectedWindow[] {
    return this.db.prepare(`SELECT c.window_id AS windowId,c.batch_id AS batchId,w.process_code AS processCode,
        b.data_origin AS dataOrigin,w.win_start AS start,w.win_end AS end
      FROM historian_corrected_windows c
      JOIN steady_state_windows w ON w.window_id=c.window_id
      LEFT JOIN historian_import_batches b ON b.batch_id=c.batch_id
      WHERE w.process_code=? AND b.process_code=w.process_code AND w.win_start<=? AND w.win_end>=?
      ORDER BY c.window_id,c.batch_id`).all(processCode, sampledAt, sampledAt) as HistorianCorrectedWindow[];
  }

  private validateFilter(filter: HistorianFieldReadFilter): void {
    if (!filter || typeof filter.processCode !== 'string' || !filter.processCode.trim()) throw new Error('FIELD_READ_SQLITE_PROCESS_INVALID');
    if (!Array.isArray(filter.allowedBatchIds) || filter.allowedBatchIds.some(id => !Number.isSafeInteger(id) || id <= 0)) throw new Error('FIELD_READ_SQLITE_ACL_INVALID');
    if (!Number.isSafeInteger(filter.pageSize) || filter.pageSize <= 0) throw new Error('FIELD_READ_SQLITE_PAGE_SIZE_INVALID');
    if (filter.start !== undefined) wallTimeToEpochSeconds(filter.start);
    if (filter.end !== undefined) wallTimeToEpochSeconds(filter.end);
    if (filter.start !== undefined && filter.end !== undefined && filter.start > filter.end) throw new Error('FIELD_READ_SQLITE_RANGE_INVALID');
    if (filter.fieldCode !== undefined && (typeof filter.fieldCode !== 'string' || !filter.fieldCode.trim())) throw new Error('FIELD_READ_SQLITE_FIELD_INVALID');
    if (filter.receiptId !== undefined && (!Number.isSafeInteger(filter.receiptId) || filter.receiptId <= 0 || !filter.allowedBatchIds.includes(filter.receiptId))) {
      throw new Error('FIELD_READ_SQLITE_RECEIPT_INVALID');
    }
  }

  private filterFingerprint(filter: HistorianFieldReadFilter): string {
    const normalized = {
      processCode: filter.processCode,
      fieldCode: filter.fieldCode ?? null,
      start: filter.start ?? null,
      end: filter.end ?? null,
      allowedBatchIds: [...filter.allowedBatchIds].sort((a, b) => a - b),
      receiptId: filter.receiptId ?? null,
      purpose: filter.purpose,
      pageSize: filter.pageSize,
    };
    return JSON.stringify(normalized);
  }

  private encodeCursor(payload: CursorPayload): string {
    return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  }

  private decodeCursor(value: string, expectedFilter: string): CursorPayload {
    try {
      const decoded = Buffer.from(value, 'base64url').toString('utf8');
      const payload = JSON.parse(decoded) as CursorPayload;
      if (this.encodeCursor(payload) !== value || payload.version !== 1 || payload.filter !== expectedFilter ||
          typeof payload.fieldCode !== 'string' || !payload.fieldCode || typeof payload.sampledAt !== 'string') {
        throw new Error('cursor mismatch');
      }
      wallTimeToEpochSeconds(payload.sampledAt);
      return payload;
    } catch {
      throw new Error('FIELD_READ_SQLITE_CURSOR_INVALID');
    }
  }
}
