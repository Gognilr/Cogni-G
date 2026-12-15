import type Database from 'better-sqlite3';
import {
  wallTimeToEpochSeconds,
  epochSecondsToWallTime,
  type HistorianCorrectedWindow,
  type HistorianFieldContribution,
  type HistorianFieldConflict,
  type HistorianFieldReadAdapter,
  type HistorianFieldReadFact,
  type HistorianFieldReadFilter,
  type HistorianFieldReadPage,
  type HistorianFieldScope,
} from './historian-field-read-service';

interface RawReadKey { field_code:string; field_id:number; sampled_second:number; value:number }
interface ReadKey extends RawReadKey {sampled_at:string}
interface PageRow { page_index: number }
interface CandidateRow extends HistorianFieldContribution, PageRow { bindingKnown: number }

const PAGE_KEYS = `WITH page_keys AS MATERIALIZED (
  SELECT CAST(key AS INTEGER) AS page_index, json_extract(value, '$[0]') AS field_id,
    json_extract(value, '$[1]') AS sampled_second, json_extract(value, '$[2]') AS field_code,
    json_extract(value, '$[3]') AS sampled_at
  FROM json_each(?)
)`;

function rowsByPageIndex<T extends PageRow>(rows: T[]): Map<number, Array<Omit<T, 'page_index'>>> {
  const grouped = new Map<number, Array<Omit<T, 'page_index'>>>();
  for (const { page_index, ...row } of rows) {
    const group = grouped.get(page_index);
    if (group) group.push(row);
    else grouped.set(page_index, [row]);
  }
  return grouped;
}
interface CursorPayload { version: 2; filter: string; order: 'asc' | 'desc'; fieldCode: string; sampledAt: string }

/** SQLite adapter for v119 integer keys. No row identity crosses the read boundary. */
export class HistorianFieldReadSqliteAdapter implements HistorianFieldReadAdapter {
  private readonly statements = new Map<string, Database.Statement>();

  private prepare(sql: string): Database.Statement {
    let statement = this.statements.get(sql);
    if (!statement) { statement = this.db.prepare(sql); this.statements.set(sql, statement); }
    return statement;
  }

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
    const order = filter.order ?? 'asc';
    const direction = order.toUpperCase();
    const op = order === 'desc' ? '<' : '>';
    const where: string[] = [];
    const params: Array<string | number> = [];
    if (filter.fieldCode !== undefined) {
      where.push('f.field_code=?');
      params.push(filter.fieldCode);
    }
    if (filter.start !== undefined) {
      where.push('o.sampled_second>=?');
      params.push(wallTimeToEpochSeconds(filter.start));
    }
    if (filter.end !== undefined) {
      where.push('o.sampled_second<=?');
      params.push(wallTimeToEpochSeconds(filter.end));
    }
    if (cursor) {
      const second = wallTimeToEpochSeconds(cursor.sampledAt);
      if (filter.fieldCode !== undefined) {
        if (filter.fieldCode !== cursor.fieldCode) throw new Error('FIELD_READ_SQLITE_CURSOR_INVALID');
        where.push(`o.sampled_second${op}?`);
        params.push(second);
      } else {
        where.push(`f.field_code${op}=? AND (f.field_code<>? OR o.sampled_second${op}?)`);
        params.push(cursor.fieldCode, cursor.fieldCode, second);
      }
    }
    where.push(`EXISTS (SELECT 1 FROM historian_observation_contributions c
      JOIN historian_import_batches b ON b.batch_id=c.batch_id
      WHERE c.field_id=o.field_id AND c.sampled_second=o.sampled_second
        AND b.process_code=? AND b.batch_id IN (SELECT value FROM json_each(?)))`);
    params.push(filter.processCode, JSON.stringify(filter.allowedBatchIds));
    if (filter.receiptId !== undefined) {
      where.push(`EXISTS (SELECT 1 FROM historian_observation_contributions c
        WHERE c.field_id=o.field_id AND c.sampled_second=o.sampled_second AND c.batch_id=?)`);
      params.push(filter.receiptId);
    }
    const selected = this.prepare(`SELECT f.field_code,o.field_id,o.sampled_second,o.value FROM historian_field_keys f
      CROSS JOIN historian_observations o ON o.field_id=f.field_id
      WHERE ${where.join(' AND ')} ORDER BY f.field_code ${direction}, o.sampled_second ${direction} LIMIT ?`)
      .all(...params, filter.pageSize + 1) as RawReadKey[];
    const hasMore = selected.length > filter.pageSize;
    const pageKeys = selected.slice(0, filter.pageSize);
    const facts = this.readFacts(pageKeys.map(key => ({ ...key, sampled_at: epochSecondsToWallTime(key.sampled_second) })), filter);
    const last = pageKeys[pageKeys.length - 1];
    return {
      facts,
      hasMore,
      nextCursor: hasMore && last ? this.encodeCursor({ version: 2, filter: filterFingerprint, order,
        fieldCode: last.field_code, sampledAt: epochSecondsToWallTime(last.sampled_second) }) : null,
    };
  }

  private readFacts(keys: ReadKey[], filter: HistorianFieldReadFilter): HistorianFieldReadFact[] {
    if (!keys.length) return [];
    const page = JSON.stringify(keys.map(key => [key.field_id, key.sampled_second, key.field_code, key.sampled_at]));
    const sourceRows = this.prepare(`${PAGE_KEYS}
      SELECT DISTINCT k.page_index, s.batch_id AS receiptId
      FROM page_keys k CROSS JOIN historian_observation_sources s
        ON s.field_id=k.field_id AND s.sampled_second=k.sampled_second
      ORDER BY k.page_index, s.batch_id`).all(page) as Array<PageRow & { receiptId: number }>;
    const contributionRows = this.prepare(`${PAGE_KEYS},
      page_contributions AS MATERIALIZED (
        SELECT k.page_index, c.batch_id, c.candidate_value
        FROM page_keys k CROSS JOIN historian_observation_contributions c
          ON c.field_id=k.field_id AND c.sampled_second=k.sampled_second
      ),
      binding_ids AS MATERIALIZED (
        SELECT batch_id, (SELECT rb.id FROM historian_receipt_bindings rb
          WHERE rb.batch_id=receipts.batch_id ORDER BY rb.id DESC LIMIT 1) AS binding_id
        FROM (SELECT DISTINCT batch_id FROM page_contributions) receipts
      )
      SELECT c.page_index, c.batch_id AS receiptId, c.candidate_value AS value,
        b.process_code AS processCode, b.data_origin AS dataOrigin,
        rb.mapping_revision AS currentBindingRevision, rb.id IS NOT NULL AS bindingKnown
      FROM page_contributions c JOIN binding_ids i ON i.batch_id=c.batch_id
      LEFT JOIN historian_import_batches b ON b.batch_id=c.batch_id
      LEFT JOIN historian_receipt_bindings rb ON rb.id=i.binding_id
      ORDER BY c.page_index, c.batch_id, c.candidate_value`).all(page) as CandidateRow[];
    const conflictRows = this.prepare(`${PAGE_KEYS}
      SELECT k.page_index, c.status, c.existing_batch AS existingReceiptId,c.incoming_batch AS incomingReceiptId,
        c.existing_value AS existingValue,c.incoming_value AS incomingValue
      FROM page_keys k CROSS JOIN historian_observation_conflicts c
        ON c.field_code=k.field_code AND c.sampled_at=k.sampled_at AND c.status='OPEN'
      ORDER BY k.page_index, c.conflict_id`).all(page) as Array<PageRow & HistorianFieldConflict>;
    const windowRows = this.readCorrectedWindows(page, filter);
    const scopes = this.readFieldScopes(page);
    const contributionsByKey = rowsByPageIndex(contributionRows);
    const sourcesByKey = rowsByPageIndex(sourceRows);
    const conflictsByKey = rowsByPageIndex(conflictRows);
    const windowsByKey = rowsByPageIndex(windowRows);

    return keys.map((key, index) => {
      const rows = contributionsByKey.get(index) ?? [];
      const canonicalSourceReceiptIds = (sourcesByKey.get(index) ?? []).map(row => row.receiptId);
      return {
        fieldCode: key.field_code,
        sampledAt: key.sampled_at,
        canonicalValue: key.value,
        winnerReceiptId: canonicalSourceReceiptIds[0] ?? 0,
        canonicalSourceReceiptIds,
        completeContributions: rows.length > 0 && rows.every(row => row.bindingKnown === 1),
        fieldScope: scopes.get(key.field_code) ?? { kind: 'unknown' },
        contributions: rows.map(({ bindingKnown, ...contribution }) => contribution),
        conflicts: conflictsByKey.get(index) ?? [],
        correctedWindows: windowsByKey.get(index) ?? [],
      };
    });
  }

  private readFieldScopes(page: string): Map<string, HistorianFieldScope> {
    const rows = this.prepare(`${PAGE_KEYS}, fields AS (SELECT DISTINCT field_code FROM page_keys)
      SELECT DISTINCT f.field_code, d.process_code AS definitionProcess, n.process_code AS graphProcess
      FROM fields f JOIN field_dictionary d ON d.field_code=f.field_code
      LEFT JOIN cp_graph_node_metrics m ON m.field_code=f.field_code AND NULLIF(d.process_code,'') IS NULL
      LEFT JOIN cp_graph_nodes n ON n.node_id=m.node_id
      ORDER BY f.field_code, n.process_code`).all(page) as
      Array<{ field_code: string; definitionProcess: string | null; graphProcess: string | null }>;
    const scopes = new Map<string, HistorianFieldScope>();
    const shared = new Map<string, string[]>();
    for (const { field_code, definitionProcess, graphProcess } of rows) {
      if (definitionProcess) scopes.set(field_code, { kind: 'process', processCode: definitionProcess });
      else if (graphProcess) {
        const processes = shared.get(field_code);
        if (processes) processes.push(graphProcess);
        else shared.set(field_code, [graphProcess]);
      }
    }
    for (const [code, processes] of shared) scopes.set(code, { kind: 'shared', applicableProcessCodes: processes });
    return scopes;
  }

  private readCorrectedWindows(page: string, filter: HistorianFieldReadFilter): Array<PageRow & HistorianCorrectedWindow> {
    const training = filter.purpose === 'training' || filter.purpose === 'grouping' || filter.purpose === 'demo_training';
    return this.prepare(`${PAGE_KEYS}, correction_windows AS MATERIALIZED (
      SELECT c.window_id, c.batch_id, w.process_code, b.data_origin, w.win_start, w.win_end
      FROM historian_corrected_windows c JOIN steady_state_windows w ON w.window_id=c.window_id
      JOIN historian_import_batches b ON b.batch_id=c.batch_id AND b.process_code=w.process_code
      WHERE w.process_code=? AND w.win_start<=(SELECT MAX(sampled_at) FROM page_keys)
        AND w.win_end>=(SELECT MIN(sampled_at) FROM page_keys)
    )
      SELECT k.page_index, w.window_id AS windowId, w.batch_id AS batchId, w.process_code AS processCode,
        w.data_origin AS dataOrigin, w.win_start AS start, w.win_end AS end
      FROM correction_windows w CROSS JOIN page_keys k
        ON w.win_start<=k.sampled_at AND w.win_end>=k.sampled_at
      ${training ? `WHERE NOT EXISTS (
        SELECT 1 FROM steady_state_windows fresh
        WHERE fresh.batch_id=w.batch_id AND fresh.process_code=w.process_code AND fresh.status='confirmed'
          AND fresh.window_id>w.window_id AND fresh.win_start<=k.sampled_at AND fresh.win_end>=k.sampled_at
          AND NOT EXISTS(SELECT 1 FROM historian_corrected_windows stale WHERE stale.window_id=fresh.window_id)
          AND EXISTS(SELECT 1 FROM historian_observation_sources backing
            WHERE backing.field_id=k.field_id AND backing.sampled_second=k.sampled_second AND backing.batch_id=fresh.batch_id)
      )` : ''}
      ORDER BY k.page_index, w.window_id,w.batch_id`).all(page, filter.processCode) as Array<PageRow & HistorianCorrectedWindow>;
  }

  private validateFilter(filter: HistorianFieldReadFilter): void {
    if (!filter || typeof filter.processCode !== 'string' || !filter.processCode.trim()) throw new Error('FIELD_READ_SQLITE_PROCESS_INVALID');
    if (!Array.isArray(filter.allowedBatchIds) || filter.allowedBatchIds.some(id => !Number.isSafeInteger(id) || id <= 0)) throw new Error('FIELD_READ_SQLITE_ACL_INVALID');
    if (!Number.isSafeInteger(filter.pageSize) || filter.pageSize <= 0) throw new Error('FIELD_READ_SQLITE_PAGE_SIZE_INVALID');
    if (filter.order !== undefined && filter.order !== 'asc' && filter.order !== 'desc') throw new Error('FIELD_READ_SQLITE_ORDER_INVALID');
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
      order: filter.order ?? 'asc',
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
      if (this.encodeCursor(payload) !== value || payload.version !== 2 || payload.filter !== expectedFilter ||
          (payload.order !== 'asc' && payload.order !== 'desc') ||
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
