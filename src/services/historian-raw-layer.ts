/**
 * V6.9 I3（R32、R34）· 原值层与统一推导。
 *
 * 导入时把每个位号列的原始读数原样存进 historian_raw_blocks（只写不改）；字段数据（规范观测 + 来源 + 兼容投影 +
 * 未映射暂存）一律由 `deriveReceiptFields(原值, 对应关系)` 推出。导入就是「第一次推导」，改对应后的重算（I3b）
 * 走同一个函数——同一份原值、同一份对应，推出的字段数据必须相同（对照门 test:v69-i3a-raw-layer）。
 *
 * 块格式（版本 1）：'RB01' + uint32 n + Int32[n] 相对 t0 的秒数 + Float64[n] 原值，小端。时间是规范墙上时间
 * `YYYY-MM-DDTHH:mm:ss`，按 UTC 计秒只为求差，不涉及时区换算。原值不换算、不改单位。
 */

import * as crypto from 'crypto';
import type Database from 'better-sqlite3';
import { ingestObservations, removeReceiptContribution as removeObservationReceiptContribution, pruneEmptyObservationKeys,
  observationKeyToken } from './observation-ingestion-service';
import type { IngestResult, ObservationKey } from './historian-compact-observation-writer';
import { readLabRawColumns, readLabRawRecords } from './lims-raw-layer';

export const RAW_BLOCK_MAX = 65_536;
const MAGIC = Buffer.from('RB01', 'ascii');

export interface RawReading { tag: string; sampledAt: string; value: number }
export interface StoredRawReading extends RawReading { tagNormalized: string; columnIndex: number }

export function normalizeRawTag(tag: string): string {
  return String(tag ?? '').normalize('NFKC').trim().toUpperCase();
}

function wallSeconds(iso: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/.exec(iso);
  if (!m) throw new Error(`原值时间不是规范墙上时间：${iso}`);
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) / 1000;
}

function wallIso(seconds: number): string {
  return new Date(seconds * 1000).toISOString().slice(0, 19);
}

export function encodeRawBlock(readings: Array<{ sampledAt: string; value: number }>): { t0: string; n: number; payload: Buffer; sha256: string } {
  const n = readings.length;
  if (n <= 0 || n > RAW_BLOCK_MAX) throw new Error(`原值块读数个数越界：${n}`);
  const t0 = readings[0].sampledAt;
  const base = wallSeconds(t0);
  const payload = Buffer.alloc(8 + n * 12);
  MAGIC.copy(payload, 0);
  payload.writeUInt32LE(n, 4);
  for (let i = 0; i < n; i++) {
    const offset = wallSeconds(readings[i].sampledAt) - base;
    if (!Number.isInteger(offset) || offset < -2_147_483_648 || offset > 2_147_483_647) throw new Error('原值块时间跨度越界');
    payload.writeInt32LE(offset, 8 + i * 4);
    payload.writeDoubleLE(readings[i].value, 8 + n * 4 + i * 8);
  }
  return { t0, n, payload, sha256: crypto.createHash('sha256').update(payload).digest('hex') };
}

export function decodeRawBlock(t0: string, payload: Buffer): Array<{ sampledAt: string; value: number }> {
  if (payload.length < 8 || !payload.subarray(0, 4).equals(MAGIC)) throw new Error('原值块格式不认识');
  const n = payload.readUInt32LE(4);
  if (payload.length !== 8 + n * 12) throw new Error('原值块长度与读数个数不符');
  const base = wallSeconds(t0);
  const out: Array<{ sampledAt: string; value: number }> = new Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = { sampledAt: wallIso(base + payload.readInt32LE(8 + i * 4)), value: payload.readDoubleLE(8 + n * 4 + i * 8) };
  }
  return out;
}

/** 把一个位号列的读数（按文件顺序）切块写入；返回块数。 */
export function writeRawColumn(
  db: Database.Database,
  batchId: number,
  column: { tag: string; columnIndex: number; declaredUnit?: string | null; description?: string | null },
  readings: Iterable<{ sampledAt: string; value: number }>,
): number {
  const insert = db.prepare(`INSERT INTO historian_raw_blocks
    (batch_id, raw_tag, raw_tag_normalized, column_index, block_seq, t0, n, payload, payload_sha256, declared_unit, description, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
  const now = new Date().toISOString();
  let buffer: Array<{ sampledAt: string; value: number }> = [];
  let seq = 0;
  const flush = (): void => {
    if (!buffer.length) return;
    const block = encodeRawBlock(buffer);
    insert.run(batchId, column.tag, normalizeRawTag(column.tag), column.columnIndex, seq++, block.t0, block.n, block.payload, block.sha256,
      column.declaredUnit ?? null, column.description ?? null, now);
    buffer = [];
  };
  for (const reading of readings) {
    buffer.push(reading);
    if (buffer.length === RAW_BLOCK_MAX) flush();
  }
  flush();
  return seq;
}

/** 读出回执的原值（可按规范化位号筛选），按列号、块序、块内顺序。 */
export function* iterateRawReadings(db: Database.Database, batchId: number, tagsNormalized?: Set<string>): Generator<StoredRawReading> {
  const filter=tagsNormalized?[...tagsNormalized]:null;
  // A live SQLite iterate() cursor prevents writes on this connection. Fetch one
  // immutable block completely, release its query, then derive/write its values.
  const next=db.prepare(`SELECT raw_tag,raw_tag_normalized,column_index,block_seq,t0,payload,payload_sha256 FROM historian_raw_blocks
    WHERE batch_id=?${filter?` AND raw_tag_normalized IN (${filter.map(()=>'?').join(',')})`:''}
      AND (? IS NULL OR column_index>? OR (column_index=? AND block_seq>?))
    ORDER BY column_index,block_seq LIMIT 1`);
  let found=false,columnIndex:number|null=null,blockSeq:number|null=null;
  for(;;){
    const row=next.get(batchId,...(filter??[]),columnIndex,columnIndex,columnIndex,blockSeq) as {
      raw_tag:string;raw_tag_normalized:string;column_index:number;block_seq:number;t0:string;payload:Buffer;payload_sha256:string;
    }|undefined;
    if(!row)break;
    found=true;columnIndex=row.column_index;blockSeq=row.block_seq;
    if(crypto.createHash('sha256').update(row.payload).digest('hex')!==row.payload_sha256)
      throw new Error(`回执 #${batchId} 位号 ${row.raw_tag} 的原值块指纹不符，原值已损坏`);
    for(const reading of decodeRawBlock(row.t0,row.payload))
      yield {tag:row.raw_tag,tagNormalized:row.raw_tag_normalized,columnIndex:row.column_index,...reading};
  }
  if(!found)for(const row of readLabRawRecords(db,batchId))
    if(!tagsNormalized||tagsNormalized.has(row.tagNormalized))yield row;
}

/** Explicit materialization for small UI/inspection callers; derivation consumes blocks directly. */
export function readRawReadings(db: Database.Database, batchId: number, tagsNormalized?: Set<string>): StoredRawReading[] {
  return [...iterateRawReadings(db,batchId,tagsNormalized)];
}

/** 候选只需要列事实与少量样例，不为打开下拉而解码整份历史列。 */
export function readRawColumnPreview(db: Database.Database, batchId: number, tag: string, options: { allowMixedUnits?: boolean } = {}) {
  const row = db.prepare(`SELECT raw_tag,declared_unit,description,t0,payload,payload_sha256 FROM historian_raw_blocks
    WHERE batch_id=? AND raw_tag_normalized=? ORDER BY column_index,block_seq LIMIT 1`).get(batchId, normalizeRawTag(tag)) as {
      raw_tag: string; declared_unit: string | null; description: string | null; t0: string; payload: Buffer; payload_sha256: string;
    } | undefined;
  if (!row) {
    const records = readLabRawRecords(db, batchId).filter(record => record.tagNormalized === normalizeRawTag(tag));
    if (!records.length) throw new Error('该列没有保存原始读数');
    const units = [...new Set(records.map(record => record.original.unit))];
    if (units.length > 1 && !options.allowMixedUnits) throw new Error('同一化验项目有多个来源单位，不能按一套对应重算');
    return { raw_tag: records[0].tag, declared_unit: units.length > 1 ? null : (units[0] ?? null), description: null as string | null,
      mixed_units: units.length > 1,
      source_unit: null as null, sample_values: records.slice(0, 8).map(record => record.value) };
  }
  if (crypto.createHash('sha256').update(row.payload).digest('hex') !== row.payload_sha256) throw new Error('原值块指纹不符，不能生成对应候选');
  return { raw_tag: row.raw_tag, declared_unit: row.declared_unit, description: row.description, mixed_units: false,
    source_unit: null as null, sample_values: decodeRawBlock(row.t0, row.payload).slice(0, 8).map(reading => reading.value) };
}

/** 对应关系：规范化位号 → 字段与线性换算；ignored = 明确「不导入此列」的位号（不进未映射暂存）。 */
export interface ReceiptBinding {
  byTag: Map<string, { field_code: string; scale: number; offset: number }>;
  ignored: Set<string>;
}

/** 由导入时冻结的映射计划（SCOPED 计划或旧口径 applied_mappings）构造对应关系。 */
export function bindingFromFrozenPlan(plan: unknown): ReceiptBinding {
  const binding: ReceiptBinding = { byTag: new Map(), ignored: new Set() };
  const value = plan as {
    decisions?: Array<{ raw_tag: string; disposition: string; applied_mapping: { field_code: string; scale_factor: number; offset_value: number } | null }>;
    applied_mappings?: Array<{ raw_tag: string; field_code: string; scale_factor: number; offset_value: number }>;
  };
  for (const decision of value.decisions ?? []) {
    const key = normalizeRawTag(decision.raw_tag);
    if (decision.disposition === 'AUTO_APPLY' && decision.applied_mapping) {
      binding.byTag.set(key, { field_code: decision.applied_mapping.field_code, scale: decision.applied_mapping.scale_factor, offset: decision.applied_mapping.offset_value });
    } else if (decision.disposition === 'IGNORED') {
      binding.ignored.add(key);
    }
  }
  for (const mapping of value.applied_mappings ?? []) {
    binding.byTag.set(normalizeRawTag(mapping.raw_tag), { field_code: mapping.field_code, scale: mapping.scale_factor, offset: mapping.offset_value });
  }
  return binding;
}

/** 旧口径（无计划）导入用的全局映射表 → 对应关系（键按原样 trim，与旧路径一致后再规范化）。 */
export function bindingFromLegacyMap(map: Map<string, { field_code: string; scale: number; offset: number }>): ReceiptBinding {
  const binding: ReceiptBinding = { byTag: new Map(), ignored: new Set() };
  for (const [tag, entry] of map) binding.byTag.set(normalizeRawTag(tag), entry);
  return binding;
}

export interface DeriveResult {
  created: number;
  reused: number;
  conflicts: number;
  rejected: number;
  unmappedStored: number;
  collapsed: number;
  fields: string[];
}

class UnorderedRawColumnError extends Error {}

/** 同一位号列在一秒内保留文件末值；不同位号列仍是独立测点。 */
function* lastReadingPerSecond(readings: Iterable<StoredRawReading>, onCollapsed: () => void): Generator<StoredRawReading> {
  let last: StoredRawReading | undefined;
  let direction = 0;
  for (const reading of readings) {
    if (last && reading.columnIndex === last.columnIndex) {
      if (reading.sampledAt === last.sampledAt) {
        onCollapsed();
        last = reading;
        continue;
      }
      const order = reading.sampledAt > last.sampledAt ? 1 : -1;
      if (direction && direction !== order) throw new UnorderedRawColumnError();
      direction = order;
    } else direction = 0;
    if (last) yield last;
    last = reading;
  }
  if (last) yield last;
}

/** 本回执当前在哪些字段上有贡献（重算时这些字段都要先清掉）。 */
function contributedFields(db: Database.Database, batchId: number): string[] {
  return (db.prepare(`SELECT DISTINCT f.field_code FROM historian_observation_contributions c
    JOIN historian_field_keys f USING(field_id) WHERE c.batch_id=?`).all(batchId) as Array<{ field_code: string }>)
    .map(row => row.field_code);
}

/**
 * 删除指定回执的有效贡献，并从剩余候选重判规范值、来源和当前冲突。
 * 已裁决记录原样保留；无候选键回收。供回执删除和演示清理共用，必须在调用方事务内。
 */
export function removeReceiptContribution(db: Database.Database, batchId: number, fields?: Iterable<string>): void {
  // Deletion callers do not consume removed keys. Bound their lifetime to one
  // field; include source-only fields so damaged backing still fails closed.
  const selected = fields ? [...new Set(fields)] : (db.prepare(
    'SELECT DISTINCT f.field_code FROM historian_field_keys f WHERE EXISTS(SELECT 1 FROM historian_observation_contributions c WHERE c.field_id=f.field_id AND c.batch_id=?) OR EXISTS(SELECT 1 FROM historian_observation_sources s WHERE s.field_id=f.field_id AND s.batch_id=?)'
  ).all(batchId, batchId) as Array<{field_code:string}>).map(row => row.field_code);
  for (const field of selected) removeObservationReceiptContribution(db, batchId, [field]);
}

/**
 * 统一推导：原值 + 对应关系 → 字段数据。必须在调用方事务内执行。
 * fieldsScope 为空时推导全部字段（导入）；给定时只重算这些字段（改对应），并据原值重建本回执的未映射暂存。
 * 同一字段由多个位号列提供时，按列/块流式写入；同键值的取舍由 R43 候选规则统一裁定。
 */
export function deriveReceiptFields(
  db: Database.Database,
  batchId: number,
  binding: ReceiptBinding,
  fieldsScope?: Set<string> | null,
): DeriveResult {
  // 逐字段只解码绑定到它的位号列，未映射按位号逐列处理：大文件不把整份原值一次读进主进程内存
  let tags = db.prepare('SELECT DISTINCT raw_tag_normalized FROM historian_raw_blocks WHERE batch_id=?').all(batchId) as Array<{ raw_tag_normalized: string }>;
  const hasRawColumns = tags.length > 0;
  if (!tags.length) tags = readLabRawColumns(db, batchId);
  const boundFields = new Set([...binding.byTag.values()].map(entry => entry.field_code));
  const fields = fieldsScope
    ? [...fieldsScope]
    : [...new Set([...boundFields, ...contributedFields(db, batchId)])];
  const result: DeriveResult = { created: 0, reused: 0, conflicts: 0, rejected: 0, unmappedStored: 0, collapsed: 0, fields: fields.sort() };
  // Inspect once before deriving any field: newly inserted fields must not turn
  // a fresh receipt into repeated scans of all previously written contributions.
  const hasExistingFacts = !!db.prepare(
    'SELECT 1 WHERE EXISTS(SELECT 1 FROM historian_observation_contributions WHERE batch_id=?) OR EXISTS(SELECT 1 FROM historian_observation_sources WHERE batch_id=?)'
  ).get(batchId, batchId);
  for (const field of result.fields) {
    const emptyKeys = new Set<ObservationKey>(hasExistingFacts
      ? removeObservationReceiptContribution(db, batchId, [field], { preserveEmpty: true })
      : []);
    const fieldTags = new Set(tags.map(t => t.raw_tag_normalized).filter(tag => binding.byTag.get(tag)?.field_code === field));
    const readings = () => fieldTags.size ? iterateRawReadings(db, batchId, fieldTags) : [];
    const ingestOptions = { allowEmptyObservationKeys: new Set([...emptyKeys].map(observationKeyToken)) };
    const deriveRows = (function* (rawRows: Iterable<StoredRawReading>) {
      for (const reading of rawRows) {
        const entry = binding.byTag.get(reading.tagNormalized)!;
        yield { fieldCode: field, sampledAt: reading.sampledAt, value: reading.value * entry.scale + entry.offset };
      }
    });
    let collapsed = 0;
    let ingest: IngestResult;
    try {
      const rawRows = hasRawColumns ? lastReadingPerSecond(readings(), () => { collapsed++; }) : readings();
      ingest = db.transaction(() => ingestObservations(db, batchId, deriveRows(rawRows), ingestOptions))();
    } catch (error) {
      if (!(error instanceof UnorderedRawColumnError)) throw error;
      // 乱序列按原值块顺序覆盖同一整秒，用 SQLite 暂存，避免在 JS 中缓存整列。
      db.exec(`CREATE TEMP TABLE historian_last_readings (
        col INTEGER NOT NULL, sampled_at TEXT NOT NULL, tag TEXT NOT NULL, value REAL NOT NULL,
        PRIMARY KEY (col, sampled_at)
      ) WITHOUT ROWID`);
      try {
        const put = db.prepare(`INSERT INTO temp.historian_last_readings VALUES (?,?,?,?)
          ON CONFLICT(col, sampled_at) DO UPDATE SET value=excluded.value, tag=excluded.tag`);
        collapsed = 0;
        for (const reading of readings()) {
          put.run(reading.columnIndex, reading.sampledAt, reading.tagNormalized, reading.value);
          collapsed++;
        }
        const page = db.prepare(`SELECT col AS columnIndex,sampled_at AS sampledAt,tag AS tagNormalized,value
          FROM temp.historian_last_readings WHERE (col,sampled_at)>(?,?) ORDER BY col,sampled_at LIMIT 4096`);
        const latest = (function* () {
          let col = -1;
          let time = '';
          for (;;) {
            const rows = page.all(col, time) as Array<Omit<StoredRawReading, 'tag'>>;
            if (!rows.length) return;
            for (const row of rows) {
              collapsed--;
              yield { ...row, tag: row.tagNormalized };
            }
            ({ columnIndex: col, sampledAt: time } = rows[rows.length - 1]);
          }
        })();
        ingest = ingestObservations(db, batchId, deriveRows(latest), ingestOptions);
      } finally {
        db.exec('DROP TABLE temp.historian_last_readings');
      }
    }
    result.collapsed += collapsed;
    result.created += ingest.created;
    result.reused += ingest.reused;
    result.conflicts += ingest.conflicts;
    result.rejected += ingest.rejected;
    // Keys from distinct fields cannot overlap; release each field before the next.
    pruneEmptyObservationKeys(db, emptyKeys);
  }
  // 未映射暂存：没有对应、也没有明确「不导入」的位号，原值留在暂存里（例外队列、流水线步数照常读它）
  db.prepare('DELETE FROM historian_unmapped_rows WHERE batch_id=?').run(batchId);
  const insertUnmapped = db.prepare('INSERT INTO historian_unmapped_rows(batch_id,tag_name,sampled_at,value) VALUES (?,?,?,?)');
  for (const { raw_tag_normalized: tag } of tags) {
    if (binding.byTag.has(tag) || binding.ignored.has(tag)) continue;
    for (const reading of iterateRawReadings(db, batchId, new Set([tag]))) {
      insertUnmapped.run(batchId, reading.tag, reading.sampledAt, reading.value);
      result.unmappedStored += 1;
    }
  }
  return result;
}

/** 按导入时冻结的计划，用原值块把回执的字段数据重推一遍（重推导应不改变任何字段数据）。 */
export function rederiveReceiptFromRaw(db: Database.Database, batchId: number): DeriveResult {
  const frozen = db.prepare('SELECT mapping_plan_json FROM historian_import_mapping_receipts WHERE batch_id=?').get(batchId) as { mapping_plan_json: string } | undefined;
  if (!frozen) throw new Error(`回执 #${batchId} 没有冻结的映射计划`);
  const binding = bindingFromFrozenPlan(JSON.parse(frozen.mapping_plan_json));
  return db.transaction(() => deriveReceiptFields(db, batchId, binding))();
}
