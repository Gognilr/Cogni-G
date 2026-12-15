/** I4 server-prepared task import window. This module prepares evidence only; callers persist it atomically. */
import * as crypto from 'crypto';
import type Database from 'better-sqlite3';
import type { CurrentUser } from '../main/ipc-context';
import { productionBatchAccessService } from './production-batch-access-service';
import { type HistorianFieldReadService, type HistorianFieldReadPoint } from './historian-field-read-service';
import { createAuthorizedHistorianReader } from './authorized-historian-reader';
import { selectEvidenceWindowFromSummaries, steadyKeyFieldsFor, type EvidenceWindowMode, type EvidenceWindowSelection, type SeriesPoint, tailWindowCandidateHours, STEADY_CHECK_MAX_POINTS } from './file-evidence-window';
import { DenseLevelMoments } from './steady-state-detector';
import { readLabRawRecords } from './lims-raw-layer';
import { canonicalJson, semanticSha256Hex } from '../shared/contracts/canonical-hash';

export interface PrepareTaskImportFieldWindowInput {
  receiptId: number;
  processCode: string;
  mode: EvidenceWindowMode;
  actorUserId: number;
}
export interface PreparedTaskImportFieldWindow {
  request: { receiptId: number; processCode: string; mode: EvidenceWindowMode; actorUserId: number };
  selection: EvidenceWindowSelection;
  stats: Record<string, { mean: number; std: number; slope: number; n: number; start: string; end: string }>;
  reading_count: number;
  trend: { field_code: string | null; points: Array<{ v: number; in_window: boolean }> };
  omitted_field_codes: string[];
  counts: Record<string, number>;
  field_source_receipt_ids: Record<string, number[]>;
  source_receipts: Array<{ receipt_id: number; role: 'CANONICAL' | 'CONFLICT_ONLY' | 'CANONICAL_AND_CONFLICT'; file_name: string; receipt_sha256: string; source_file_sha256: string | null; source_file_sha256s: string[]; receipt_fingerprint_sha256: string; process_code: string; data_origin: string; current_binding: { profile_id: string | null; profile_version: number | null; mapping_revision: number | null; reason: string; job_id: string | null; actor_name: string | null; created_at: string }; raw_value_fingerprint_kind: 'RAW_BLOCKS' | 'LAB_ORIGINAL_VALUE_JSON'; raw_value_fingerprint_sha256: string; reading_count: number }>;
  conflicts: Array<{ field_code: string; sampled_at: string; existing_receipt_id: number; incoming_receipt_id: number; existing_value: number; incoming_value: number }>;
  reading_set_sha256: string; prepared_sha256: string;
}

const ERROR_MESSAGES: Record<string, string> = {
  I4_PREPARED_INPUT_INVALID: '回执或操作者编号无效', I4_PREPARED_MODE_INVALID: '证据窗口方式无效',
  I4_PREPARED_PROCESS_REQUIRED: '必须选择有效工艺', I4_PREPARED_ACTOR_INVALID: '当前操作者无效或已停用',
  I4_PREPARED_RECEIPT_NOT_FOUND: '导入回执不存在', I4_PREPARED_ENTRY_PROCESS_UNKNOWN_OR_MISMATCH: '入口回执工艺缺失或与所选工艺不一致',
  I4_PREPARED_FILE_SHA_INVALID: '入口回执缺少有效文件指纹', I4_PREPARED_ENTRY_RECEIPT_FORBIDDEN: '当前操作者无权读取入口回执',
  I4_PREPARED_NO_ENTRY_READINGS: '入口回执没有可用于选窗的有效读数', I4_PREPARED_WINDOW_EMPTY: '选定证据窗口内没有有效规范读数',
  I4_PREPARED_SOURCE_SCOPE_INVALID: '来源回执工艺或来源类别无法证明', I4_PREPARED_SOURCE_BINDING_MISSING: '来源回执缺少当前对应关系记录',
  I4_RAW_VALUE_PROOF_MISSING: '来源回执缺少可验证的原始值指纹', I4_RAW_BLOCK_HASH_MISMATCH: '来源回执原值块指纹校验失败',
  I4_FIELD_READ_CURSOR_MISSING: '读取字段数据时分页游标缺失', I4_PREPARED_DATABASE_REQUIRED: '数据库连接无效',
};
function fail(code: string, message?: string): never { throw Object.assign(new Error(message ?? ERROR_MESSAGES[code] ?? '准备任务字段数据失败'), { errorCode: code }); }
function walkPages(read: (cursor?: string) => ReturnType<HistorianFieldReadService['readProcessWindow']>, visit: (point: HistorianFieldReadPoint) => void) {
  const counts: Record<string, number> = {};
  let cursor: string | undefined;
  do {
    const page = read(cursor);
    for (const point of page.points) visit(point);
    for (const [key, value] of Object.entries(page.counts)) counts[key] = (counts[key] ?? 0) + value;
    cursor = page.hasMore ? page.nextCursor ?? undefined : undefined;
    if (page.hasMore && !cursor) fail('I4_FIELD_READ_CURSOR_MISSING');
  } while (cursor);
  return counts;
}
function readRawFingerprint(db: Database.Database, receiptId: number): { kind: 'RAW_BLOCKS' | 'LAB_ORIGINAL_VALUE_JSON'; sha256: string; count: number } {
  const rows = db.prepare(`SELECT raw_tag_normalized,column_index,block_seq,t0,n,payload,payload_sha256
    FROM historian_raw_blocks WHERE batch_id=? ORDER BY column_index,block_seq`).iterate(receiptId) as Iterable<{
      raw_tag_normalized: string; column_index: number; block_seq: number; t0: string; n: number; payload: Buffer; payload_sha256: string;
    }>;
  {
    const blockHasher = crypto.createHash('sha256').update('task-import-field-window.raw-blocks.v1\n'); let count = 0;
    for (const row of rows) {
      const digest = crypto.createHash('sha256').update(row.payload).digest('hex');
      if (digest !== row.payload_sha256) fail('I4_RAW_BLOCK_HASH_MISMATCH');
      blockHasher.update(canonicalJson([row.raw_tag_normalized,row.column_index,row.block_seq,row.t0,row.n,digest])).update('\n'); count += row.n;
    }
    if (count) return { kind: 'RAW_BLOCKS', sha256: blockHasher.digest('hex'), count };
  }
  const labs = readLabRawRecords(db, receiptId);
  if (!labs.length) fail('I4_RAW_VALUE_PROOF_MISSING');
  const values = labs.map(row => ({ lineage_id: row.id, source_file_sha256: row.source_file_sha256.toLowerCase(), source_locator: row.source_locator,
    original_value_json: row.original_value_json })).sort((a, b) => a.lineage_id.localeCompare(b.lineage_id));
  return { kind: 'LAB_ORIGINAL_VALUE_JSON', sha256: semanticSha256Hex('task.import-field-window.lims-original', values), count: values.length };
}

function prepare(db: Database.Database, input: PrepareTaskImportFieldWindowInput): PreparedTaskImportFieldWindow | null {
  if (!Number.isSafeInteger(input.receiptId) || input.receiptId <= 0 || !Number.isSafeInteger(input.actorUserId) || input.actorUserId <= 0) fail('I4_PREPARED_INPUT_INVALID');
  if (input.mode !== 'auto' && input.mode !== 'whole_file') fail('I4_PREPARED_MODE_INVALID');
  const processCode = String(input.processCode ?? '').trim();
  if (!processCode) fail('I4_PREPARED_PROCESS_REQUIRED');
  const userRow = db.prepare('SELECT id,username,display_name,role,is_active FROM users WHERE id=?').get(input.actorUserId) as
    { id: number; username: string; display_name: string; role: string; is_active: number } | undefined;
  if (!userRow || userRow.is_active !== 1 || !['admin', 'operator'].includes(userRow.role)) fail('I4_PREPARED_ACTOR_INVALID');
  const actor: CurrentUser = { id: userRow.id, username: userRow.username, display_name: userRow.display_name,
    role: userRow.role as CurrentUser['role'] };
  productionBatchAccessService.assertProcessScope(actor, processCode);
  const receipt = db.prepare(`SELECT batch_id,file_sha256,process_code,data_origin,status,time_from,time_to
    FROM historian_import_batches WHERE batch_id=?`).get(input.receiptId) as {
      batch_id: number; file_sha256: string; process_code: string | null; data_origin: string | null; status: string; time_from: string | null; time_to: string | null;
    } | undefined;
  if (!receipt) fail('I4_PREPARED_RECEIPT_NOT_FOUND');
  if (!receipt.process_code || receipt.process_code !== processCode) fail('I4_PREPARED_ENTRY_PROCESS_UNKNOWN_OR_MISMATCH');
  productionBatchAccessService.assertImportBatch(actor, input.receiptId);
  if (!/^[a-f0-9]{64}$/i.test(receipt.file_sha256)) fail('I4_PREPARED_FILE_SHA_INVALID');
  const reader = createAuthorizedHistorianReader(db,{actorUserId:input.actorUserId,processCode,purpose:'task'});
  if (!reader.allowedBatchIds.includes(input.receiptId)) fail('I4_PREPARED_ENTRY_RECEIPT_FORBIDDEN');
  const pageSize = 500;
  const steadyKeys = steadyKeyFieldsFor(db, processCode);
  const entryFields = new Map<string, { first: SeriesPoint; last: SeriesPoint; count: number }>();
  let entryCanonicalKeys = 0;
  const receiptCounts = walkPages(cursor => reader.readReceiptContribution({
    pageSize, batchId: input.receiptId, ...(cursor ? { cursor } : {}) }), point => {
      const own = point.receiptContributions?.filter(row => row.receiptId === input.receiptId && Number.isFinite(row.value)) ?? [];
      if (!own.length) return;
      entryCanonicalKeys++;
      own.sort((a, b) => a.value - b.value);
      const value = own[0].value; // G11 same-receipt candidates are numerically ordered; use the source's actual lowest value for selection.
      const item = { at: point.sampledAt, t: Date.parse(point.sampledAt), v: value };
      let acc = entryFields.get(point.fieldCode);
      if (!acc) { acc = { first: item, last: item, count:0 }; entryFields.set(point.fieldCode, acc); }
      acc.count++;
      if (item.t < acc.first.t) acc.first = item;
      if (item.t > acc.last.t) acc.last = item;
    });
  let fileStart: SeriesPoint | null = null, fileEnd: SeriesPoint | null = null;
  for (const acc of entryFields.values()) {
    if (!fileStart || acc.first.t < fileStart.t) fileStart = acc.first;
    if (!fileEnd || acc.last.t > fileEnd.t) fileEnd = acc.last;
  }
  const summaryFields = [...entryFields.entries()].map(([fieldCode, acc]) => ({ fieldCode, firstT:acc.first.t, count:acc.count, lastAt: acc.last.at, lastT: acc.last.t }));
  const selectedSteadyFields = steadyKeys.filter(code => entryFields.has(code));
  const tailEnd = selectedSteadyFields.reduce((latest, code) => Math.max(latest, entryFields.get(code)!.last.t), -Infinity);
  const keySet = new Set(selectedSteadyFields);
  const candidateStates = tailWindowCandidateHours((fileEnd?.t ?? 0) - (fileStart?.t ?? 0)).map(hours => {
    return { hours, denseMoments: new Map<string, DenseLevelMoments>(), from: tailEnd - hours * 3_600_000, rawCounts: {} as Record<string, number>,
      bucketSums: {} as Record<string, number[]>, bucketCounts: {} as Record<string, number[]>, rawValues: {} as Record<string, number[]>,
      minPoint: null as SeriesPoint | null, maxPoint: null as SeriesPoint | null };
  });
  const trendBinsByField = new Map<string, Array<{ sum: number; n: number }>>();
  const replayReceipt = (visit: (field: string, item: SeriesPoint) => void) => {
    walkPages(cursor => reader.readReceiptContribution({
      pageSize, batchId: input.receiptId, ...(cursor ? { cursor } : {}) }), point => {
        const own = point.receiptContributions?.filter(row => row.receiptId === input.receiptId && Number.isFinite(row.value)) ?? [];
        if (!own.length) return;
        own.sort((a,b)=>a.value-b.value);
        visit(point.fieldCode, { at: point.sampledAt, t: Date.parse(point.sampledAt), v: own[0].value });
      });
  };
  replayReceipt((field, item) => {
      const trendBins = trendBinsByField.get(field) ?? (trendBinsByField.set(field, new Array(60).fill(null).map(()=>({sum:0,n:0}))), trendBinsByField.get(field)!);
      const span = Math.max(1, (fileEnd?.t ?? item.t) - (fileStart?.t ?? item.t));
      const trendIndex = Math.min(59, Math.max(0, Math.floor((item.t - (fileStart?.t ?? item.t)) / span * 60)));
      trendBins[trendIndex].sum += item.v; trendBins[trendIndex].n++;
      for (const candidate of candidateStates) {
        if (item.t < candidate.from || item.t > tailEnd) continue;
        candidate.minPoint = !candidate.minPoint || item.t < candidate.minPoint.t ? item : candidate.minPoint;
        candidate.maxPoint = !candidate.maxPoint || item.t > candidate.maxPoint.t ? item : candidate.maxPoint;
        const rawCount = candidate.rawCounts[field] = (candidate.rawCounts[field] ?? 0) + 1;
        if (input.mode === 'auto' && keySet.has(field)) {
          let moments = candidate.denseMoments.get(field);
          if (!moments) candidate.denseMoments.set(field, moments = new DenseLevelMoments());
          moments.add(item.v);
        }
        const rawValues = candidate.rawValues[field] ??= [];
        if (rawCount <= STEADY_CHECK_MAX_POINTS) rawValues.push(item.v);
        else candidate.rawValues[field] = [];
        const sums = candidate.bucketSums[field] ??= new Array(STEADY_CHECK_MAX_POINTS).fill(0);
        const counts = candidate.bucketCounts[field] ??= new Array(STEADY_CHECK_MAX_POINTS).fill(0);
        const bucket = Math.min(STEADY_CHECK_MAX_POINTS - 1, Math.max(0, Math.floor((item.t - candidate.from) / (candidate.hours * 3_600_000 / STEADY_CHECK_MAX_POINTS))));
        sums[bucket] += item.v; counts[bucket]++;
      }
    });
  const selection = selectEvidenceWindowFromSummaries({ mode: input.mode, fileStart, fileEnd, fields: summaryFields, steadyKeyFields: steadyKeys,
    replayDense: replayReceipt, candidates: candidateStates.map(({ from: _from, ...candidate }) => candidate) });
  if (!selection) return null;
  const trendCode = selection.key_fields[0] || [...trendBinsByField.entries()].sort((a,b)=>(b[1].reduce((n,x)=>n+x.n,0))-(a[1].reduce((n,x)=>n+x.n,0)))[0]?.[0] || null;
  const trendData = trendCode ? trendBinsByField.get(trendCode) ?? [] : [];
  const trend = { field_code: trendCode, points: trendData.map((bin,index)=>({bin,index})).filter(({bin})=>bin.n>0).map(({bin,index})=>({v:bin.sum/bin.n,
    in_window: (fileStart!.t + (fileEnd!.t-fileStart!.t) * (index+0.5) / 60) >= Date.parse(selection.start) &&
      (fileStart!.t + (fileEnd!.t-fileStart!.t) * (index+0.5) / 60) <= Date.parse(selection.end) })).slice(0,60) };
  const chosenCandidate = candidateStates.find(candidate=>candidate.hours===selection.hours);
  const omittedFieldCodes = selection.kind !== 'tail_steady' || !chosenCandidate ? [] : summaryFields.filter(field => (chosenCandidate.rawCounts[field.fieldCode] ?? 0) === 0).map(field=>field.fieldCode).sort();
  const stats: PreparedTaskImportFieldWindow['stats'] = {};
  const shapes = new Map<string, WindowShapeAcc>();
  const sourceIdsByField: Record<string, Set<number>> = {};
  const readingCountsByReceipt = new Map<number, number>();
  const readingSetHasher = crypto.createHash('sha256').update('task.reading-set.v1\n');
  let readingCount = 0;
  const conflictMap = new Map<string, PreparedTaskImportFieldWindow['conflicts'][number]>();
  const windowCounts = walkPages(cursor => reader.readProcessWindow({
    start: selection.start, end: selection.end, pageSize, ...(cursor ? { cursor } : {}) }), point => {
    const ids = point.sources.map(source => source.receiptId).sort((a, b) => a - b);
    readingSetHasher.update(canonicalJson([point.fieldCode, point.sampledAt, point.value, ids])).update('\n');
    readingCount++;
    const acc = stats[point.fieldCode] ??= { mean: 0, std: 0, slope: 0, n: 0, start: point.sampledAt, end: point.sampledAt };
    acc.n++; const delta = point.value - acc.mean; acc.mean += delta / acc.n; acc.std += delta * (point.value - acc.mean);
    accumulateWindowShape(shapes, point.fieldCode, Date.parse(point.sampledAt), point.value);
    if (point.sampledAt < acc.start) acc.start = point.sampledAt; if (point.sampledAt > acc.end) acc.end = point.sampledAt;
    for (const id of ids) { (sourceIdsByField[point.fieldCode] ??= new Set()).add(id); readingCountsByReceipt.set(id, (readingCountsByReceipt.get(id) ?? 0) + 1); }
    for (const conflict of point.openConflicts) {
      const key = [point.fieldCode, point.sampledAt, conflict.existingReceiptId, conflict.incomingReceiptId, conflict.existingValue, conflict.incomingValue].join('|');
      conflictMap.set(key, { field_code: point.fieldCode, sampled_at: point.sampledAt, existing_receipt_id: conflict.existingReceiptId,
        incoming_receipt_id: conflict.incomingReceiptId, existing_value: conflict.existingValue, incoming_value: conflict.incomingValue });
    }
  });
  if (!readingCount) fail('I4_PREPARED_WINDOW_EMPTY');
  for (const [field, stat] of Object.entries(stats)) {
    stat.std = Math.sqrt(Math.max(0, stat.std / stat.n));
    const shape = finishWindowShape(shapes.get(field));
    if (shape) { stat.mean = shape.timeWeightedMean; stat.slope = shape.slopePerHour; }
  }
  const fieldSources = Object.fromEntries(Object.entries(sourceIdsByField).map(([field, ids]) => [field, [...ids].sort((a, b) => a - b)]));
  const conflictList = [...conflictMap.values()].sort((a, b) => a.field_code.localeCompare(b.field_code) || a.sampled_at.localeCompare(b.sampled_at) || a.existing_receipt_id - b.existing_receipt_id || a.incoming_receipt_id - b.incoming_receipt_id || a.existing_value - b.existing_value || a.incoming_value - b.incoming_value);
  const roleMap = new Map<number, Set<string>>();
  for (const ids of Object.values(fieldSources)) for (const id of ids) (roleMap.get(id) ?? roleMap.set(id, new Set()).get(id) as Set<string>).add('CANONICAL');
  for (const conflict of conflictList) for (const id of [conflict.existing_receipt_id, conflict.incoming_receipt_id]) (roleMap.get(id) ?? roleMap.set(id, new Set()).get(id) as Set<string>).add('CONFLICT');
  const sourceReceipts = [...roleMap.entries()].sort(([a], [b]) => a - b).map(([id, roles]) => {
    productionBatchAccessService.assertImportBatch(actor, id);
    const row = db.prepare('SELECT file_name,file_sha256,process_code,data_origin FROM historian_import_batches WHERE batch_id=?').get(id) as { file_name: string; file_sha256: string; process_code: string | null; data_origin: string | null } | undefined;
    if (!row || row.process_code !== processCode || row.data_origin !== 'IMPORTED') fail('I4_PREPARED_SOURCE_SCOPE_INVALID');
    const currentBinding = db.prepare(`SELECT profile_id,profile_version,mapping_revision,reason,job_id,actor_name,created_at
      FROM historian_receipt_bindings WHERE batch_id=? ORDER BY id DESC LIMIT 1`).get(id) as PreparedTaskImportFieldWindow['source_receipts'][number]['current_binding'] | undefined;
    if (!currentBinding) fail('I4_PREPARED_SOURCE_BINDING_MISSING');
    const raw = readRawFingerprint(db, id);
    const readingCount = readingCountsByReceipt.get(id) ?? 0;
    const receiptFingerprint = semanticSha256Hex('task.import-field-window.receipt', { receipt_id: id, file_sha256: row.file_sha256.toLowerCase(), process_code: row.process_code,
      data_origin: row.data_origin, current_binding: currentBinding, raw_value_fingerprint_kind: raw.kind, raw_value_fingerprint_sha256: raw.sha256 });
    const sourceFiles = (db.prepare('SELECT DISTINCT lower(source_file_sha256) AS sha FROM data_lineage_records WHERE import_batch_id=? AND source_file_sha256 IS NOT NULL ORDER BY lower(source_file_sha256)')
      .all(id) as Array<{ sha: string }>).map(item => item.sha);
    return { receipt_id: id, role: roles.has('CANONICAL') ? roles.has('CONFLICT') ? 'CANONICAL_AND_CONFLICT' as const : 'CANONICAL' as const : 'CONFLICT_ONLY' as const,
      file_name: row.file_name, receipt_sha256: row.file_sha256.toLowerCase(), source_file_sha256: sourceFiles.length === 1 ? sourceFiles[0] : null,
      source_file_sha256s: sourceFiles, receipt_fingerprint_sha256: receiptFingerprint, process_code: row.process_code,
      data_origin: row.data_origin, current_binding: currentBinding, raw_value_fingerprint_kind: raw.kind, raw_value_fingerprint_sha256: raw.sha256, reading_count: readingCount };
  });
  const counts: Record<string, number> = {};
  for (const [key, value] of Object.entries(receiptCounts)) counts[`entry_${key}`] = value;
  for (const [key, value] of Object.entries(windowCounts)) counts[key] = value;
  counts.entry_receipt_canonical_keys = entryCanonicalKeys;
  counts.canonical_readings = readingCount; counts.conflict_readings = conflictList.length;
  const prepared: Omit<PreparedTaskImportFieldWindow, 'prepared_sha256'> = {
    request: { receiptId: input.receiptId, processCode, mode: input.mode, actorUserId: input.actorUserId }, selection,
    stats, reading_count: readingCount, trend, omitted_field_codes: omittedFieldCodes, counts,
    field_source_receipt_ids: fieldSources, source_receipts: sourceReceipts, conflicts: conflictList,
    reading_set_sha256: readingSetHasher.digest('hex'),
  };
  return { ...prepared, prepared_sha256: semanticSha256Hex('task.import-field-window', prepared) };
}

/** Caller owns the surrounding SQLite transaction; pagination and snapshot preparation remain one consistent unit. */

/**
 * Q-077：取窗统计的时间口径。均值按相邻采样的梯形面积做时间加权（采样不等间隔时点密处不再占大权重），
 * 斜率用值对时间（小时）的最小二乘。时间乱序、时间戳不可解析或窗内无时间跨度时退回逐点算术均值与 0 斜率，
 * 不编造趋势。波动（std）仍是逐点标准差；n<2 时调用方必须按「无波动数据」处理，不能当成 0。
 */
export interface WindowShapeAcc { n: number; ordered: boolean; firstT: number; lastT: number; lastV: number; area: number; meanT: number; meanV: number; sxx: number; sxy: number }

export function accumulateWindowShape(shapes: Map<string, WindowShapeAcc>, field: string, tMs: number, v: number): void {
  const a = shapes.get(field);
  if (!Number.isFinite(tMs)) {
    if (a) a.ordered = false;
    else shapes.set(field, { n: 1, ordered: false, firstT: 0, lastT: 0, lastV: v, area: 0, meanT: 0, meanV: v, sxx: 0, sxy: 0 });
    return;
  }
  if (!a) { shapes.set(field, { n: 1, ordered: true, firstT: tMs, lastT: tMs, lastV: v, area: 0, meanT: tMs, meanV: v, sxx: 0, sxy: 0 }); return; }
  if (tMs < a.lastT) a.ordered = false;
  else a.area += (a.lastV + v) / 2 * (tMs - a.lastT);
  a.n++;
  const dt = (tMs - a.meanT) / 3_600_000;
  a.meanT += (tMs - a.meanT) / a.n;
  const dv = v - a.meanV;
  a.meanV += dv / a.n;
  a.sxx += dt * ((tMs - a.meanT) / 3_600_000);
  a.sxy += dt * (v - a.meanV);
  a.lastT = tMs; a.lastV = v;
}

export function finishWindowShape(a: WindowShapeAcc | undefined): { timeWeightedMean: number; slopePerHour: number } | null {
  if (!a || !a.ordered || a.n < 2 || !(a.lastT > a.firstT)) return null;
  const timeWeightedMean = a.area / (a.lastT - a.firstT);
  const slopePerHour = a.sxx > 0 ? a.sxy / a.sxx : 0;
  if (!Number.isFinite(timeWeightedMean) || !Number.isFinite(slopePerHour)) return null;
  return { timeWeightedMean, slopePerHour };
}

export function prepareTaskImportFieldWindow(db: Database.Database, input: PrepareTaskImportFieldWindowInput): PreparedTaskImportFieldWindow | null {
  if (!db || typeof db.transaction !== 'function') fail('I4_PREPARED_DATABASE_REQUIRED');
  return db.transaction(() => prepare(db, input))();
}
