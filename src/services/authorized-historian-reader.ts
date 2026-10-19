import type Database from 'better-sqlite3';
import type { CurrentUser } from '../main/ipc-context';
import { EntityAccessError } from '../shared/entity-access-error';
import { assertHistorianProcessScope, assertHistorianImportBatch } from './historian-receipt-access';
import { assertDemoSeedAllowed } from './runtime-mode-read-policy';
import {
  HistorianFieldReadService,
  type HistorianFieldReadResult,
  type HistorianReadOrder,
  type HistorianReadPurpose,
} from './historian-field-read-service';
import { HistorianFieldReadSqliteAdapter } from './historian-field-read-sqlite-adapter';

export interface CreateAuthorizedHistorianReaderOptions {
  actorUserId: number;
  processCode: string;
  purpose: HistorianReadPurpose;
}

export interface AuthorizedHistorianReadOptions {
  start?: string;
  end?: string;
  pageSize: number;
  cursor?: string;
  order?: HistorianReadOrder;
}

export interface AuthorizedHistorianFieldReadOptions extends AuthorizedHistorianReadOptions {
  fieldCode: string;
}

export interface AuthorizedHistorianReceiptReadOptions extends AuthorizedHistorianReadOptions {
  batchId: number;
}

export interface HistorianReader {
  readonly processCode: string;
  readonly purpose: HistorianReadPurpose;
  /** Server-derived receipt scope. Callers cannot provide or mutate this list. */
  readonly allowedBatchIds: readonly number[];
  readProcessWindow(options: AuthorizedHistorianReadOptions): HistorianFieldReadResult;
  readFieldSeries(options: AuthorizedHistorianFieldReadOptions): HistorianFieldReadResult;
  readReceiptContribution(options: AuthorizedHistorianReceiptReadOptions): HistorianFieldReadResult;
}

export interface AuthorizedHistorianReader extends HistorianReader {}

function currentUserFromDatabase(db: Database.Database, actorUserId: number): CurrentUser {
  if (!Number.isSafeInteger(actorUserId) || actorUserId <= 0) {
    throw new EntityAccessError('ENTITY_ACCESS_DENIED', '当前账号未获得历史数据读取授权');
  }
  const row = db.prepare(`SELECT id,username,display_name,role FROM users
    WHERE id=? AND is_active=1`).get(actorUserId) as {
      id: number; username: string; display_name: string; role: string;
    } | undefined;
  if (!row || (row.role !== 'admin' && row.role !== 'operator')) {
    throw new EntityAccessError('ENTITY_ACCESS_DENIED', '当前账号未获得历史数据读取授权');
  }
  return {
    id: Number(row.id),
    username: String(row.username),
    display_name: String(row.display_name),
    role: row.role,
  };
}

class HistorianReaderFacade implements HistorianReader {
  readonly allowedBatchIds: readonly number[];
  private readonly reader: HistorianFieldReadService;

  constructor(
    db: Database.Database,
    readonly processCode: string,
    readonly purpose: HistorianReadPurpose,
    allowedBatchIds: readonly number[],
  ) {
    this.allowedBatchIds = Object.freeze([...allowedBatchIds]);
    this.reader = new HistorianFieldReadService(new HistorianFieldReadSqliteAdapter(db));
  }

  readProcessWindow(options: AuthorizedHistorianReadOptions): HistorianFieldReadResult {
    return this.reader.readProcessWindow({
      ...options,
      processCode: this.processCode,
      allowedBatchIds: this.allowedBatchIds,
      purpose: this.purpose,
    });
  }

  readFieldSeries(options: AuthorizedHistorianFieldReadOptions): HistorianFieldReadResult {
    return this.reader.readFieldSeries({
      ...options,
      processCode: this.processCode,
      allowedBatchIds: this.allowedBatchIds,
      purpose: this.purpose,
    });
  }

  readReceiptContribution(options: AuthorizedHistorianReceiptReadOptions): HistorianFieldReadResult {
    if (!this.allowedBatchIds.includes(options.batchId)) {
      throw new EntityAccessError('ENTITY_ACCESS_DENIED', '当前账号未获得该回执的访问授权');
    }
    return this.reader.readReceiptContribution({
      ...options,
      processCode: this.processCode,
      allowedBatchIds: this.allowedBatchIds,
      purpose: this.purpose,
    });
  }
}

function authorizedReceiptIdsForActor(db: Database.Database, actor: CurrentUser, processCode: string): number[] {
  assertHistorianProcessScope(db, actor, processCode);
  const receiptRows = db.prepare(`SELECT batch_id FROM historian_import_batches
    WHERE process_code=? ORDER BY batch_id`).all(processCode) as Array<{ batch_id: number }>;
  const allowedReceiptIds: number[] = [];
  for (const row of receiptRows) {
    // Keep the existing per-receipt ACL as the authority for each exposed receipt.
    try {
      assertHistorianImportBatch(db, actor, Number(row.batch_id));
      allowedReceiptIds.push(Number(row.batch_id));
    } catch (error) {
      // A user may have process access while a particular receipt is outside their
      // batch scope. Hide only that explicitly denied receipt; data/schema failures
      // and not-found outcomes must remain visible to the caller.
      if (error instanceof EntityAccessError && error.errorCode === 'ENTITY_ACCESS_DENIED') continue;
      throw error;
    }
  }
  return allowedReceiptIds;
}

function validateFactoryArguments(
  db: Database.Database,
  processCode: unknown,
  purpose: unknown,
): { processCode: string; purpose: HistorianReadPurpose } {
  if (!db) throw new Error('AUTHORIZED_HISTORIAN_READER_DATABASE_MISMATCH');
  const normalizedProcess = typeof processCode === 'string' ? processCode.trim() : '';
  if (!normalizedProcess) throw new Error('AUTHORIZED_HISTORIAN_READER_PROCESS_REQUIRED');
  if (!['task', 'preview', 'receipt', 'training', 'grouping', 'display'].includes(String(purpose))) {
    throw new Error('AUTHORIZED_HISTORIAN_READER_PURPOSE_INVALID');
  }
  return { processCode: normalizedProcess, purpose: purpose as HistorianReadPurpose };
}

/**
 * Builds a caller-bound facade from persisted user and ACL facts in the explicit connection.
 * IPC access and this reader share the same scope policy; every query uses this connection.
 * The caller owns the transaction boundary and should create/use this facade inside
 * the same transaction when a consistent ACL-and-data snapshot is required.
 */
export function createAuthorizedHistorianReader(
  db: Database.Database,
  options: CreateAuthorizedHistorianReaderOptions,
): AuthorizedHistorianReader {
  if (!options || typeof options !== 'object') throw new Error('AUTHORIZED_HISTORIAN_READER_OPTIONS_REQUIRED');
  const { processCode, purpose } = validateFactoryArguments(db, options.processCode, options.purpose);
  const actor = currentUserFromDatabase(db, options.actorUserId);
  const receiptIds = authorizedReceiptIdsForActor(db, actor, processCode);
  return new HistorianReaderFacade(db, processCode, purpose, receiptIds);
}

/**
 * Server-only scope for background jobs without a user session. This proves that the
 * process is registered and binds reads to exact process_code receipts; it does not
 * fabricate an admin or system user. Any outer IPC entry must still authenticate and
 * authorize its own operation. Do not expose this factory through preload/renderer.
 */
export function createProcessHistorianReader(
  db: Database.Database,
  options: { processCode: string; purpose: HistorianReadPurpose },
): HistorianReader {
  if (!options || typeof options !== 'object') throw new Error('PROCESS_HISTORIAN_READER_OPTIONS_REQUIRED');
  const { processCode, purpose } = validateFactoryArguments(db, options.processCode, options.purpose);
  if (!db.prepare('SELECT 1 FROM process_defs WHERE process_code=?').get(processCode)) {
    throw Object.assign(new Error('该工艺尚未登记，请先导入工艺包或登记工艺'), { errorCode: 'PROCESS_HISTORIAN_READER_PROCESS_UNREGISTERED', code: 'PROCESS_HISTORIAN_READER_PROCESS_UNREGISTERED' });
  }
  const receiptIds = (db.prepare(`SELECT batch_id FROM historian_import_batches
    WHERE process_code=? ORDER BY batch_id`).all(processCode) as Array<{ batch_id: number }>)
    .map(row => Number(row.batch_id));
  return new HistorianReaderFacade(db, processCode, purpose, receiptIds);
}

/**
 * Server-only reader for one persisted demo pack. Runtime mode, registered process,
 * exact pack ID, and synthetic receipt origins are all derived/checked here; callers
 * cannot widen the receipt IDs. Do not expose this factory through preload/renderer.
 */
export function createDemoHistorianReader(
  db: Database.Database,
  options: { processCode: string; packId: string; purpose: 'receipt' | 'training' },
): HistorianReader {
  if (!options || typeof options !== 'object') throw new Error('DEMO_HISTORIAN_READER_OPTIONS_REQUIRED');
  if (!db) throw new Error('DEMO_HISTORIAN_READER_DATABASE_REQUIRED');
  const processCode = typeof options.processCode === 'string' ? options.processCode.trim() : '';
  const packId = typeof options.packId === 'string' ? options.packId.trim() : '';
  if (!processCode) throw new Error('DEMO_HISTORIAN_READER_PROCESS_REQUIRED');
  if (!packId) throw new Error('DEMO_HISTORIAN_READER_PACK_REQUIRED');
  if (options.purpose !== 'receipt' && options.purpose !== 'training') throw new Error('DEMO_HISTORIAN_READER_PURPOSE_INVALID');
  assertDemoSeedAllowed('historian:demo-read', db);
  if (!db.prepare('SELECT 1 FROM process_defs WHERE process_code=?').get(processCode)) {
    throw Object.assign(new Error('该工艺尚未登记，请先导入工艺包或登记工艺'), { errorCode: 'DEMO_HISTORIAN_READER_PROCESS_UNREGISTERED', code: 'DEMO_HISTORIAN_READER_PROCESS_UNREGISTERED' });
  }
  const receiptIds = (db.prepare(`SELECT batch_id FROM historian_import_batches
    WHERE process_code=? AND pack_id=? AND data_origin IN ('SYNTHETIC_DEMO','V65_SYNTHETIC_DEMO')
    ORDER BY batch_id`).all(processCode, packId) as Array<{ batch_id: number }>)
    .map(row => Number(row.batch_id));
  return new HistorianReaderFacade(db, processCode,
    options.purpose === 'receipt' ? 'demo_receipt' : 'demo_training', receiptIds);
}
