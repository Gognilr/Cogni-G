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
interface CandidateRow extends HistorianFieldContribution { bindingKnown: number }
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
    const direction=order.toUpperCase(),op=order==='desc'?'<':'>';
    const fieldWhere:string[]=[],fieldParams:Array<string|number>=[];
    if(filter.fieldCode!==undefined){fieldWhere.push('field_code=?');fieldParams.push(filter.fieldCode);}
    if(cursor){fieldWhere.push('field_code'+op+'=?');fieldParams.push(cursor.fieldCode);}
    const fields=this.prepare('SELECT field_id,field_code FROM historian_field_keys'+
      (fieldWhere.length?' WHERE '+fieldWhere.join(' AND '):'')+' ORDER BY field_code '+direction)
      .all(...fieldParams) as Array<{field_id:number;field_code:string}>;
    const selected:RawReadKey[]=[];
    // A field key fixes the leading clustered-key column. The cursor then becomes
    // a genuine second-column range, instead of an OR across joined text keys.
    for(const field of fields){
      const where=['o.field_id=?'];const params:Array<string|number>=[field.field_id];
      if(filter.start!==undefined){where.push('o.sampled_second>=?');params.push(wallTimeToEpochSeconds(filter.start));}
      if(filter.end!==undefined){where.push('o.sampled_second<=?');params.push(wallTimeToEpochSeconds(filter.end));}
      if(cursor&&field.field_code===cursor.fieldCode){where.push('o.sampled_second'+op+'?');params.push(wallTimeToEpochSeconds(cursor.sampledAt));}
      where.push(`EXISTS (SELECT 1 FROM historian_observation_contributions ec
        JOIN historian_import_batches eb ON eb.batch_id=ec.batch_id
        WHERE ec.field_id=o.field_id AND ec.sampled_second=o.sampled_second AND eb.process_code=? AND eb.batch_id IN (${filter.allowedBatchIds.map(()=>'?').join(',')}))`);
      params.push(filter.processCode,...filter.allowedBatchIds);
      if(filter.receiptId!==undefined){where.push('EXISTS (SELECT 1 FROM historian_observation_contributions rc WHERE rc.field_id=o.field_id AND rc.sampled_second=o.sampled_second AND rc.batch_id=?)');params.push(filter.receiptId);}
      const rows=this.prepare(`SELECT o.field_id,o.sampled_second,o.value FROM historian_observations o WHERE ${where.join(' AND ')} ORDER BY o.sampled_second ${direction} LIMIT ?`)
        .all(...params,filter.pageSize+1-selected.length) as Array<{field_id:number;sampled_second:number;value:number}>;
      for(const row of rows)selected.push({...row,field_code:field.field_code});
      if(selected.length>filter.pageSize)break;
    }
    const hasMore = selected.length > filter.pageSize;
    const pageKeys = hasMore ? selected.slice(0, filter.pageSize) : selected;
    const facts = pageKeys.map(key => this.readFact({...key,sampled_at:epochSecondsToWallTime(key.sampled_second)}, filter));
    const last = pageKeys[pageKeys.length - 1];
    return {
      facts,
      hasMore,
      nextCursor: hasMore && last ? this.encodeCursor({ version: 2, filter: filterFingerprint, order,
        fieldCode: last.field_code, sampledAt: epochSecondsToWallTime(last.sampled_second) }) : null,
    };
  }

  private readFact(key: ReadKey, filter: HistorianFieldReadFilter): HistorianFieldReadFact {
    const rows = this.prepare(`SELECT c.batch_id AS receiptId,c.candidate_value AS value,b.process_code AS processCode,
          b.data_origin AS dataOrigin,
          (SELECT rb.mapping_revision FROM historian_receipt_bindings rb WHERE rb.batch_id=c.batch_id ORDER BY rb.id DESC LIMIT 1) AS currentBindingRevision,
          EXISTS(SELECT 1 FROM historian_receipt_bindings rb WHERE rb.batch_id=c.batch_id) AS bindingKnown
        FROM historian_observation_contributions c
        LEFT JOIN historian_import_batches b ON b.batch_id=c.batch_id
        WHERE c.field_id=? AND c.sampled_second=? ORDER BY c.batch_id,c.candidate_value`).all(key.field_id,key.sampled_second) as CandidateRow[];
    const contributions: HistorianFieldContribution[] = rows.map(({ receiptId, value, processCode, dataOrigin, currentBindingRevision }) => ({
      receiptId, value, processCode, dataOrigin, currentBindingRevision,
    }));
    const completeContributions = rows.length > 0 && rows.every(row => row.bindingKnown === 1);

    const canonicalSourceReceiptIds = (this.prepare(`SELECT DISTINCT s.batch_id AS receiptId
      FROM historian_observation_sources s WHERE s.field_id=? AND s.sampled_second=? ORDER BY s.batch_id`).all(key.field_id,key.sampled_second) as Array<{ receiptId: number }>)
      .map(row => row.receiptId);
    // A stored representative is chosen only from the actual canonical source set. The adapter never judges values.
    const winnerReceiptId = canonicalSourceReceiptIds.length ? canonicalSourceReceiptIds[0] : 0;
    const fieldScope = this.readFieldScope(key.field_code);
    const conflicts = this.prepare(`SELECT status,existing_batch AS existingReceiptId,incoming_batch AS incomingReceiptId,
        existing_value AS existingValue,incoming_value AS incomingValue
      FROM historian_observation_conflicts WHERE field_code=? AND sampled_at=? AND status='OPEN'
      ORDER BY conflict_id`).all(key.field_code, key.sampled_at) as HistorianFieldConflict[];
    const correctedWindows = this.readCorrectedWindows(key.sampled_at, filter.processCode, filter.purpose, key.field_id, key.sampled_second);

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
    const definition = this.prepare('SELECT process_code AS processCode FROM field_dictionary WHERE field_code=?').get(fieldCode) as
      { processCode: string | null } | undefined;
    if (!definition) return { kind: 'unknown' };
    if (definition.processCode) return { kind: 'process', processCode: definition.processCode };
    const processes = (this.prepare(`SELECT DISTINCT n.process_code AS processCode
      FROM cp_graph_node_metrics m JOIN cp_graph_nodes n ON n.node_id=m.node_id
      WHERE m.field_code=? AND n.process_code IS NOT NULL ORDER BY n.process_code`).all(fieldCode) as Array<{ processCode: string }>)
      .map(row => row.processCode);
    return processes.length ? { kind: 'shared', applicableProcessCodes: processes } : { kind: 'unknown' };
  }

  private readCorrectedWindows(sampledAt: string, processCode: string, purpose: HistorianFieldReadFilter['purpose'], fieldId: number, sampledSecond: number): HistorianCorrectedWindow[] {
    return this.prepare(`SELECT c.window_id AS windowId,c.batch_id AS batchId,w.process_code AS processCode,
        b.data_origin AS dataOrigin,w.win_start AS start,w.win_end AS end
      FROM historian_corrected_windows c
      JOIN steady_state_windows w ON w.window_id=c.window_id
      LEFT JOIN historian_import_batches b ON b.batch_id=c.batch_id
      WHERE w.process_code=? AND b.process_code=w.process_code AND w.win_start<=? AND w.win_end>=?
      ${purpose==='training'||purpose==='grouping'||purpose==='demo_training' ? `AND NOT EXISTS (
        SELECT 1 FROM steady_state_windows fresh
        WHERE fresh.batch_id=w.batch_id AND fresh.process_code=w.process_code AND fresh.status='confirmed'
          AND fresh.window_id>w.window_id AND fresh.win_start<=? AND fresh.win_end>=?
          AND NOT EXISTS(SELECT 1 FROM historian_corrected_windows stale WHERE stale.window_id=fresh.window_id)
          AND EXISTS(SELECT 1 FROM historian_observation_sources backing
            WHERE backing.field_id=? AND backing.sampled_second=? AND backing.batch_id=fresh.batch_id)
      )` : ''}
      ORDER BY c.window_id,c.batch_id`).all(processCode, sampledAt, sampledAt, ...(purpose==='training'||purpose==='grouping'||purpose==='demo_training' ? [sampledAt,sampledAt,fieldId,sampledSecond] : [])) as HistorianCorrectedWindow[];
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
