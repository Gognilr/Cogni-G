/** 导入数据分组只表示同一回执的文件数据，不提供生产批次或跨批次验证证据。 */
import type Database from 'better-sqlite3';
import { isCorrectedWindow } from './rebind-downstream';
import { parseWindowStats, type SteadyWindow } from './historian-import-service';
import { isEngineAdmittedOrigin } from './ml-engine-contract';
import { STEADY_METHOD_ID } from './steady-state-detector';
import { createProcessHistorianReader } from './authorized-historian-reader';

export interface ImportDataGroup { id: string; kind: 'IMPORT_RECEIPT'; importReceiptId: number; processCode: string }

function processFieldsForGroup(db: Database.Database, window: SteadyWindow): Set<string> | null {
  if (isCorrectedWindow(db, window.window_id)) return null;
  if (!window.process_code || !Number.isSafeInteger(window.batch_id) || Number(window.batch_id) <= 0) return null;
  try {
    const stats = parseWindowStats(window.stats_json);
    const meta = stats.meta;
    if (meta?.method !== STEADY_METHOD_ID || !['READY', 'DEGRADED'].includes(meta.alignment_status || '')
      || (meta.missing_required_fields?.length ?? 0) > 0) return null;
    const fields = Object.entries(stats.fields);
    if (!fields.length || !fields.some(([, value]) => (value as { r_steady?: boolean }).r_steady === true)
      || fields.some(([, value]) => (value as { r_steady?: boolean }).r_steady === false)) return null;
  } catch { return null; }
  const receipt = db.prepare(`SELECT b.data_origin FROM historian_import_batches b
    JOIN historian_import_mapping_receipts m ON m.batch_id=b.batch_id AND m.mapping_scope='SCOPED'
    WHERE b.batch_id=? AND b.status IN ('imported','processed')
      AND NOT EXISTS (SELECT 1 FROM source_mapping_revision_revocation_receipts r WHERE r.batch_id=b.batch_id)`)
    .get(window.batch_id) as { data_origin: string | null } | undefined;
  if (!receipt || !isEngineAdmittedOrigin(receipt.data_origin) || receipt.data_origin !== window.data_origin) return null;
  const processFields = new Set((db.prepare(`SELECT field_code FROM field_dictionary
    WHERE process_code=? AND field_category='process'`).all(window.process_code) as Array<{ field_code: string }>).map(row => row.field_code));
  if (!processFields.size) return null;
  return processFields;
}

function* spanPages(db: Database.Database, window: SteadyWindow, processFields: Set<string>, pageSize: number) {
  const reader = createProcessHistorianReader(db, {processCode:window.process_code!,purpose:'receipt'});
  let cursor:string|undefined, start:string|null=null, end:string|null=null, count=0;
  do {
    const page=reader.readReceiptContribution({batchId:Number(window.batch_id),pageSize,...(cursor?{cursor}:{})});
    for(const point of page.points){
      if(!processFields.has(point.fieldCode) || !point.sources.some(source=>source.receiptId===Number(window.batch_id)))continue;
      if(!start || point.sampledAt<start)start=point.sampledAt;
      if(!end || point.sampledAt>end)end=point.sampledAt;
      count++;
    }
    if(page.hasMore && !page.nextCursor)throw new Error('IMPORT_GROUP_CURSOR_MISSING');
    cursor=page.hasMore?page.nextCursor??undefined:undefined;
    yield {start,end,count};
  }while(cursor);
}

export function resolveImportDataGroup(db: Database.Database, window: SteadyWindow): ImportDataGroup | null {
  const fields=processFieldsForGroup(db,window);if(!fields)return null;
  return db.transaction(()=>{
    let span:{start:string|null;end:string|null;count:number}={start:null,end:null,count:0};
    for(const page of spanPages(db,window,fields,500))span=page;
    return groupFromSpan(window,span);
  })();
}

/** Caller must verify source version after each yield and before committing assembled evidence. */
export async function resolveImportDataGroupCooperatively(db: Database.Database, window: SteadyWindow,
  checkpoint:()=>Promise<void>): Promise<ImportDataGroup|null> {
  const fields=processFieldsForGroup(db,window);if(!fields)return null;
  let span:{start:string|null;end:string|null;count:number}={start:null,end:null,count:0};
  for(const page of spanPages(db,window,fields,100)){span=page;await checkpoint();}
  return groupFromSpan(window,span);
}

function groupFromSpan(window: SteadyWindow, span: {start:string|null;end:string|null;count:number}): ImportDataGroup | null {
  const start = Date.parse(window.win_start), end = Date.parse(window.win_end);
  if (!span.count || !span.start || !span.end || !Number.isFinite(start) || !Number.isFinite(end)
    || start < Date.parse(span.start) || end > Date.parse(span.end)) return null;
  return { id: `import-receipt:${window.batch_id}:${window.process_code}`, kind: 'IMPORT_RECEIPT',
    importReceiptId: Number(window.batch_id), processCode: window.process_code! };
}
