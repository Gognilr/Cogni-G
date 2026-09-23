import { createHash, randomUUID } from 'crypto';
import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import { mergeTrainingDataOrigins } from './formal-training-run-service';

export type MlLineageStatus = 'active' | 'stale' | 'revoked';
export type MlSourceType =
  | 'IMPORT_RECEIPT'
  | 'PRODUCTION_BATCH'
  | 'STEADY_WINDOW'
  | 'LABEL'
  | 'LINEAGE';
export type MlInvalidationType =
  | 'RECEIPT_DELETE'
  | 'BATCH_REVOKE'
  | 'QUALITY_DOWNGRADE'
  | 'LABEL_CORRECTION'
  | 'LINEAGE_INVALIDATION';

type SnapshotConsumer = {
  type: 'TRAINING_CANDIDATE' | 'TRAINING_RUN' | 'MODEL_QUALIFICATION' | 'DERIVED_ARTIFACT';
  id: string | number;
};

export interface RecordTrainingSnapshotInput {
  processCode: string;
  samples: Array<Record<string, unknown>>;
  /** 本次快照声明的来源；为空时从样本 `_data_origin` 合并，绝不猜测单一来源。 */
  dataOrigin?: string | null;
  featureFieldCodes: string[];
  targetFieldCodes: string[];
  qualityRuleVersion: string;
  codeVersion: string;
  modelSchemaVersion: string;
  createdByName: string;
  consumers?: SnapshotConsumer[];
  /**
   * V6.1 M9：本次训练所依据的稳态窗特征契约哈希（winfeat.v1…，注册于
   * ml_window_feature_schemas）。不传/null = 契约建立前的历史快照，如实留空不伪造。
   */
  windowFeatureSchemaHash?: string | null;
}

export interface RecordedTrainingSnapshot {
  snapshot_id: string;
  snapshot_sha256: string;
  sample_count: number;
  production_batch_ids: string[];
  import_receipt_ids: number[];
  window_ids: string[];
  label_ids: string[];
}

export interface ReceiptConsumer {
  consumer_type: string;
  consumer_id: string;
  purpose: string | null;
  lineage_status: MlLineageStatus | 'active';
}

export interface PropagateInvalidationInput {
  sourceType: MlSourceType;
  sourceId: string | number;
  invalidationType: MlInvalidationType;
  targetStatus: Exclude<MlLineageStatus, 'active'>;
  reason: string;
  invalidatedBy: string;
}

export interface MlInvalidationImpact {
  source_type: MlSourceType;
  source_id: string;
  snapshot_ids: string[];
  candidate_ids: string[];
  run_ids: string[];
  qualification_ids: string[];
}

/**
 * 审计写入器在失效事务**内部**调用（裁定 20：业务写与审计同一提交语义）。
 * 传入 getDatabase() 同一连接时，better-sqlite3 的嵌套事务走 SAVEPOINT，
 * 审计失败会连同失效一起回滚，不会出现"已失效但审计缺失"。
 */
export interface MlInvalidationAuditSink {
  write(event: {
    invalidationId: string;
    input: PropagateInvalidationInput;
    impact: MlInvalidationImpact;
    impactSha256: string;
  }): void;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const row = value as Record<string, unknown>;
    return `{${Object.keys(row).sort().map(key => `${JSON.stringify(key)}:${canonical(row[key])}`).join(',')}}`;
  }
  const encoded = JSON.stringify(value);
  return encoded === undefined ? 'null' : encoded;
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function nonEmpty(value: unknown, name: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new Error(`${name} 不能为空`);
  return text;
}

function cleanStrings(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  return Array.from(new Set(values
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map(value => value.trim()))).sort();
}

function cleanReceiptIds(values: unknown): number[] {
  if (!Array.isArray(values)) return [];
  return Array.from(new Set(values
    .map(value => Number(value))
    .filter(value => Number.isSafeInteger(value) && value > 0))).sort((a, b) => a - b);
}

function hasColumn(
  db: Database.Database,
  table: 'ml_training_snapshots' | 'ml_pool_samples' | 'ml_lineage_consumptions',
  column: string,
): boolean {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>)
    .some(row => row.name === column);
}

function sourceRefsForSample(
  sample: Record<string, unknown>,
  targets: string[],
): Array<{ type: MlSourceType; id: string }> {
  const refs: Array<{ type: MlSourceType; id: string }> = [];
  const batchId = typeof sample._production_batch_id === 'string'
    ? sample._production_batch_id.trim()
    : '';
  if (batchId) refs.push({ type: 'PRODUCTION_BATCH', id: batchId });
  const rawWindowId = sample._steady_state_window_id;
  const windowId = typeof rawWindowId === 'string'
    ? rawWindowId.trim()
    : (typeof rawWindowId === 'number' && Number.isSafeInteger(rawWindowId) && rawWindowId > 0
      ? String(rawWindowId)
      : '');
  if (windowId) refs.push({ type: 'STEADY_WINDOW', id: windowId });
  for (const receipt of cleanReceiptIds(sample._source_import_receipt_ids)) {
    refs.push({ type: 'IMPORT_RECEIPT', id: String(receipt) });
  }
  for (const lineage of cleanStrings(sample._source_lineage_ids)) {
    refs.push({ type: 'LINEAGE', id: lineage });
  }
  const explicitLabel = typeof sample._label_identity === 'string'
    ? sample._label_identity.trim()
    : '';
  if (explicitLabel) {
    refs.push({ type: 'LABEL', id: explicitLabel });
  } else {
    const taskId = sample._task_id == null ? '' : String(sample._task_id);
    const sampledAt = typeof sample._sampled_at === 'string' ? sample._sampled_at : '';
    for (const target of targets) {
      if (Object.prototype.hasOwnProperty.call(sample, target)) {
        refs.push({ type: 'LABEL', id: `${batchId || `task:${taskId || 'unknown'}`}:${target}:${sampledAt}` });
      }
    }
  }
  return refs;
}

function assertConsumerExists(db: Database.Database, consumer: SnapshotConsumer): void {
  const id = String(consumer.id);
  if (!id.trim()) throw new Error('consumer id 不能为空');
  const table = {
    TRAINING_CANDIDATE: 'model_training_candidates',
    TRAINING_RUN: 'model_training_runs',
    MODEL_QUALIFICATION: 'model_qualifications',
    DERIVED_ARTIFACT: null,
  }[consumer.type];
  if (table && !db.prepare(`SELECT 1 FROM ${table} WHERE id=?`).get(consumer.id)) {
    throw new Error(`${consumer.type} ${id} 不存在`);
  }
}

function assertSourceRefExists(db: Database.Database, ref: { type: MlSourceType; id: string }): void {
  const exists = (() => {
    switch (ref.type) {
      case 'IMPORT_RECEIPT':
        return db.prepare('SELECT 1 FROM historian_import_batches WHERE batch_id=?').get(Number(ref.id));
      case 'PRODUCTION_BATCH':
        return db.prepare('SELECT 1 FROM production_batches WHERE id=?').get(ref.id);
      case 'STEADY_WINDOW':
        return db.prepare('SELECT 1 FROM batch_process_windows WHERE id=?').get(ref.id);
      case 'LINEAGE':
        return db.prepare('SELECT 1 FROM data_lineage_records WHERE id=?').get(ref.id);
      case 'LABEL':
        // 当前标签事实可能来自 execution_feedbacks、化验点或任务上下文，尚无统一标签主表；
        // M5 只冻结其稳定身份。M6 正式准入再收口为统一 candidate。
        return true;
    }
  })();
  if (!exists) throw new Error(`${ref.type} ${ref.id} 不存在，拒绝写入伪造训练血缘`);
}

export function recordTrainingSnapshot(
  input: RecordTrainingSnapshotInput,
  database?: Database.Database,
): RecordedTrainingSnapshot {
  const db = database ?? getDatabase();
  const processCode = nonEmpty(input.processCode, 'processCode');
  const createdByName = nonEmpty(input.createdByName, 'createdByName');
  const qualityRuleVersion = nonEmpty(input.qualityRuleVersion, 'qualityRuleVersion');
  const codeVersion = nonEmpty(input.codeVersion, 'codeVersion');
  const modelSchemaVersion = nonEmpty(input.modelSchemaVersion, 'modelSchemaVersion');
  if (!Array.isArray(input.samples) || input.samples.length === 0) throw new Error('训练快照至少包含一个样本');
  const features = cleanStrings(input.featureFieldCodes);
  const targets = cleanStrings(input.targetFieldCodes);
  if (features.length === 0 || targets.length === 0) throw new Error('训练快照必须记录特征字段和目标字段');
  const now = new Date().toISOString();

  const sampleEntries = input.samples.map((sample, index) => {
    if (!sample || typeof sample !== 'object' || Array.isArray(sample)) throw new Error(`samples[${index}] 必须是对象`);
    const json = canonical(sample);
    const hash = sha256(json);
    return {
      sample,
      json,
      hash,
      sampleId: '',
      refs: sourceRefsForSample(sample, targets),
    };
  });
  const allRefs = sampleEntries.flatMap(entry => entry.refs);
  const productionBatchIds = Array.from(new Set(allRefs.filter(ref => ref.type === 'PRODUCTION_BATCH').map(ref => ref.id))).sort();
  const importReceiptIds = Array.from(new Set(allRefs.filter(ref => ref.type === 'IMPORT_RECEIPT').map(ref => Number(ref.id)))).sort((a, b) => a - b);
  const windowIds = Array.from(new Set(allRefs.filter(ref => ref.type === 'STEADY_WINDOW').map(ref => ref.id))).sort();
  const labelIds = Array.from(new Set(allRefs.filter(ref => ref.type === 'LABEL').map(ref => ref.id))).sort();
  const snapshotDataOrigin = mergeTrainingDataOrigins([
    input.dataOrigin,
    ...sampleEntries.map(entry => entry.sample._data_origin),
  ]);
  const manifest = {
    process_code: processCode,
    sample_hashes: sampleEntries.map(entry => entry.hash).sort(),
    production_batch_ids: productionBatchIds,
    import_receipt_ids: importReceiptIds,
    window_ids: windowIds,
    label_ids: labelIds,
    feature_field_codes: features,
    target_field_codes: targets,
    quality_rule_version: qualityRuleVersion,
    code_version: codeVersion,
    model_schema_version: modelSchemaVersion,
    data_origin: snapshotDataOrigin,
  };
  const snapshotJson = canonical(manifest);
  const snapshotHash = sha256(snapshotJson);
  const snapshotId = `mlsnap_${snapshotHash}`;
  for (const entry of sampleEntries) entry.sampleId = `mls_${snapshotHash}_${entry.hash}`;
  const consumers = input.consumers ?? [];

  const tx = db.transaction(() => {
    for (const consumer of consumers) assertConsumerExists(db, consumer);
    for (const ref of new Map(allRefs.map(ref => [`${ref.type}:${ref.id}`, ref])).values()) {
      assertSourceRefExists(db, ref);
    }
    const snapshotWindowSchemaHash = typeof input.windowFeatureSchemaHash === 'string' && input.windowFeatureSchemaHash.trim()
      ? input.windowFeatureSchemaHash.trim() : null;
    const snapshotHasOrigin = hasColumn(db, 'ml_training_snapshots', 'data_origin');
    const poolHasOrigin = hasColumn(db, 'ml_pool_samples', 'data_origin');
    const consumptionHasOrigin = hasColumn(db, 'ml_lineage_consumptions', 'data_origin');
    const insertSnapshot = snapshotHasOrigin
      ? db.prepare(`INSERT OR IGNORE INTO ml_training_snapshots
        (snapshot_id,process_code,snapshot_json,snapshot_sha256,production_batch_ids_json,
         import_receipt_ids_json,window_ids_json,label_ids_json,quality_rule_version,code_version,
         model_schema_version,created_by_name,created_at,window_feature_schema_hash,data_origin)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      : db.prepare(`INSERT OR IGNORE INTO ml_training_snapshots
        (snapshot_id,process_code,snapshot_json,snapshot_sha256,production_batch_ids_json,
         import_receipt_ids_json,window_ids_json,label_ids_json,quality_rule_version,code_version,
         model_schema_version,created_by_name,created_at,window_feature_schema_hash)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    if (snapshotHasOrigin) {
      insertSnapshot.run(
        snapshotId, processCode, snapshotJson, snapshotHash,
        JSON.stringify(productionBatchIds), JSON.stringify(importReceiptIds),
        JSON.stringify(windowIds), JSON.stringify(labelIds),
        qualityRuleVersion, codeVersion, modelSchemaVersion, createdByName, now,
        snapshotWindowSchemaHash, snapshotDataOrigin,
      );
    } else {
      insertSnapshot.run(
        snapshotId, processCode, snapshotJson, snapshotHash,
        JSON.stringify(productionBatchIds), JSON.stringify(importReceiptIds),
        JSON.stringify(windowIds), JSON.stringify(labelIds),
        qualityRuleVersion, codeVersion, modelSchemaVersion, createdByName, now,
        snapshotWindowSchemaHash,
      );
    }
    const insertPool = poolHasOrigin
      ? db.prepare(`INSERT OR IGNORE INTO ml_pool_samples
        (sample_id,snapshot_id,process_code,production_batch_id,window_id,label_identity,
         sample_json,sample_sha256,created_at,data_origin)
        VALUES (?,?,?,?,?,?,?,?,?,?)`)
      : db.prepare(`INSERT OR IGNORE INTO ml_pool_samples
        (sample_id,snapshot_id,process_code,production_batch_id,window_id,label_identity,
         sample_json,sample_sha256,created_at)
        VALUES (?,?,?,?,?,?,?,?,?)`);
    const insertUse = consumptionHasOrigin
      ? db.prepare(`INSERT OR IGNORE INTO ml_lineage_consumptions
        (source_type,source_id,consumer_type,consumer_id,snapshot_id,created_at,data_origin)
        VALUES (?,?,?,?,?,?,?)`)
      : db.prepare(`INSERT OR IGNORE INTO ml_lineage_consumptions
        (source_type,source_id,consumer_type,consumer_id,snapshot_id,created_at)
        VALUES (?,?,?,?,?,?)`);
    const writeConsumption = (
      ref: { type: MlSourceType; id: string },
      consumerType: string,
      consumerId: string,
      origin: string,
    ): void => {
      if (consumptionHasOrigin) {
        insertUse.run(ref.type, ref.id, consumerType, consumerId, snapshotId, now, origin);
      } else {
        insertUse.run(ref.type, ref.id, consumerType, consumerId, snapshotId, now);
      }
    };
    for (const entry of sampleEntries) {
      const batchId = entry.refs.find(ref => ref.type === 'PRODUCTION_BATCH')?.id ?? null;
      const windowId = entry.refs.find(ref => ref.type === 'STEADY_WINDOW')?.id ?? null;
      const labelIdentity = entry.refs.find(ref => ref.type === 'LABEL')?.id ?? null;
      const sampleDataOrigin = mergeTrainingDataOrigins([input.dataOrigin, entry.sample._data_origin]);
      if (poolHasOrigin) {
        insertPool.run(entry.sampleId, snapshotId, processCode, batchId, windowId, labelIdentity, entry.json, entry.hash, now, sampleDataOrigin);
      } else {
        insertPool.run(entry.sampleId, snapshotId, processCode, batchId, windowId, labelIdentity, entry.json, entry.hash, now);
      }
      for (const ref of entry.refs) {
        writeConsumption(ref, 'POOL_SAMPLE', entry.sampleId, sampleDataOrigin);
      }
    }
    for (const ref of new Map(allRefs.map(ref => [`${ref.type}:${ref.id}`, ref])).values()) {
      writeConsumption(ref, 'TRAINING_SNAPSHOT', snapshotId, snapshotDataOrigin);
      for (const consumer of consumers) {
        writeConsumption(ref, consumer.type, String(consumer.id), snapshotDataOrigin);
      }
    }
  });
  tx();
  return {
    snapshot_id: snapshotId,
    snapshot_sha256: snapshotHash,
    sample_count: sampleEntries.length,
    production_batch_ids: productionBatchIds,
    import_receipt_ids: importReceiptIds,
    window_ids: windowIds,
    label_ids: labelIds,
  };
}

export function rebuildMlPoolFromSqlite(processCodeRaw: unknown, database?: Database.Database): Record<string, unknown>[] {
  const db = database ?? getDatabase();
  const processCode = nonEmpty(processCodeRaw, 'processCode');
  // 只按**样本自身**的 lineage_status 过滤，不再要求所属快照仍 active：
  // 快照是历史训练集清单，撤销它表示"那一次的训练集不再有效"，不等于其中每条样本都失效。
  // 样本级有效性由失效传播按来源精确维护（见 propagateMlUpstreamInvalidation），
  // 若改回按快照过滤，一次撤销会把同快照内无关批次的好样本一并逐出重建池。
  const rows = db.prepare(`SELECT p.sample_id,p.sample_json,p.sample_sha256,s.snapshot_json,s.snapshot_sha256
    FROM ml_pool_samples p
    INNER JOIN ml_training_snapshots s ON s.snapshot_id=p.snapshot_id
    WHERE p.process_code=? AND p.lineage_status='active'
    ORDER BY p.created_at,p.sample_id`).all(processCode) as Array<{
    sample_id: string;
    sample_json: string;
    sample_sha256: string;
    snapshot_json: string;
    snapshot_sha256: string;
  }>;
  const rebuilt = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    if (sha256(row.sample_json) !== row.sample_sha256) throw new Error(`SQLite 样本 ${row.sample_id} hash 校验失败`);
    if (sha256(row.snapshot_json) !== row.snapshot_sha256) throw new Error(`SQLite 训练快照 hash 校验失败`);
    const parsed = JSON.parse(row.sample_json) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`SQLite 样本 ${row.sample_id} 不是对象`);
    // 相同物理样本可以因规则/代码/schema 变化进入多个不可变快照；重建运行池时按
    // 样本内容 hash 只保留最新一份，既保留快照历史又不重复放大样本权重。
    rebuilt.set(row.sample_sha256, parsed as Record<string, unknown>);
  }
  return [...rebuilt.values()];
}

export function listImportReceiptConsumers(
  importReceiptId: number,
  database?: Database.Database,
): ReceiptConsumer[] {
  const db = database ?? getDatabase();
  if (!Number.isSafeInteger(importReceiptId) || importReceiptId <= 0) throw new Error('importReceiptId 必须是正整数');
  const output: ReceiptConsumer[] = [];
  const hasTable = (name: string): boolean =>
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  const lineageRows = hasTable('data_lineage_records')
    ? db.prepare('SELECT id FROM data_lineage_records WHERE import_batch_id=?')
      .all(importReceiptId) as Array<{ id: string }>
    : [];
  if (lineageRows.length > 0 && hasTable('data_usage_links')) {
    const ids = lineageRows.map(row => row.id);
    const placeholders = ids.map(() => '?').join(',');
    const rows = db.prepare(`SELECT consumer_type,consumer_id,purpose
      FROM data_usage_links WHERE lineage_id IN (${placeholders})
      ORDER BY consumer_type,consumer_id`).all(...ids) as Array<{
      consumer_type: string;
      consumer_id: string;
      purpose: string | null;
    }>;
    for (const row of rows) output.push({ ...row, lineage_status: 'active' });
  }
  const mlRows = hasTable('ml_lineage_consumptions')
    ? db.prepare(`SELECT consumer_type,consumer_id,lineage_status
      FROM ml_lineage_consumptions
      WHERE source_type='IMPORT_RECEIPT' AND source_id=? AND lineage_status='active'
      ORDER BY consumer_type,consumer_id`).all(String(importReceiptId)) as Array<{
      consumer_type: string;
      consumer_id: string;
      lineage_status: MlLineageStatus;
    }>
    : [];
  for (const row of mlRows) output.push({ ...row, purpose: 'ML 训练血缘' });
  return Array.from(new Map(output.map(row => [
    `${row.consumer_type}:${row.consumer_id}:${row.purpose ?? ''}`,
    row,
  ])).values());
}

function jsonSourcePredicate(sourceType: MlSourceType): { pathLike: string; numeric: boolean } {
  switch (sourceType) {
    case 'IMPORT_RECEIPT': return { pathLike: '%source_import_receipt_ids%', numeric: true };
    case 'PRODUCTION_BATCH': return { pathLike: '%production_batch_id%', numeric: false };
    case 'STEADY_WINDOW': return { pathLike: '%steady_state_window_id%', numeric: false };
    case 'LABEL': return { pathLike: '%label_identity%', numeric: false };
    case 'LINEAGE': return { pathLike: '%source_lineage_ids%', numeric: false };
  }
}

/**
 * 只读影响面推导：给定上游来源，算出会被波及的快照、候选、训练运行与资格记录。
 * 失效前的影响预览与失效执行共用同一段推导，避免"预览说 3 条、真删波及 7 条"。
 */
export function previewMlUpstreamInvalidation(
  sourceType: MlSourceType,
  sourceIdRaw: string | number,
  database?: Database.Database,
): MlInvalidationImpact {
  const db = database ?? getDatabase();
  const sourceId = String(sourceIdRaw).trim();
  if (!sourceId) throw new Error('sourceId 不能为空');
  const direct = db.prepare(`SELECT snapshot_id,consumer_type,consumer_id
    FROM ml_lineage_consumptions
    WHERE source_type=? AND source_id=? AND lineage_status='active'`)
    .all(sourceType, sourceId) as Array<{
      snapshot_id: string;
      consumer_type: SnapshotConsumer['type'] | 'POOL_SAMPLE' | 'TRAINING_SNAPSHOT';
      consumer_id: string;
    }>;
  const snapshotIds = new Set(direct.map(row => row.snapshot_id));
  const candidateIds = new Set(direct.filter(row => row.consumer_type === 'TRAINING_CANDIDATE').map(row => row.consumer_id));
  const runIds = new Set(direct.filter(row => row.consumer_type === 'TRAINING_RUN').map(row => row.consumer_id));
  const qualificationIds = new Set(direct.filter(row => row.consumer_type === 'MODEL_QUALIFICATION').map(row => row.consumer_id));

  // v42 历史训练证据可能早于 M5，尚无显式 consumption 行；仅用 SQLite json_tree
  // 在具名身份路径上补查，避免用模糊字符串 LIKE 把数值或普通文本误判为来源。
  const predicate = jsonSourcePredicate(sourceType);
  const value = predicate.numeric && Number.isSafeInteger(Number(sourceId)) ? Number(sourceId) : sourceId;
  for (const table of ['model_training_candidates', 'model_training_runs'] as const) {
    const rows = db.prepare(`SELECT t.id FROM ${table} t
      WHERE t.lineage_status='active' AND json_valid(t.dataset_snapshot_json)
        AND EXISTS (
          SELECT 1 FROM json_tree(t.dataset_snapshot_json) j
          WHERE j.fullkey LIKE ? AND CAST(j.value AS TEXT)=CAST(? AS TEXT)
        )`).all(predicate.pathLike, value) as Array<{ id: number }>;
    const target = table === 'model_training_candidates' ? candidateIds : runIds;
    for (const row of rows) target.add(String(row.id));
  }
  if (candidateIds.size > 0) {
    const placeholders = [...candidateIds].map(() => '?').join(',');
    const rows = db.prepare(`SELECT id FROM model_training_runs
      WHERE candidate_id IN (${placeholders}) AND lineage_status='active'`).all(...candidateIds) as Array<{ id: number }>;
    for (const row of rows) runIds.add(String(row.id));
  }
  if (runIds.size > 0) {
    const placeholders = [...runIds].map(() => '?').join(',');
    const rows = db.prepare(`SELECT q.id FROM model_qualifications q
      INNER JOIN ml_model_registry r ON r.id=q.model_registry_id
      WHERE r.training_run_evidence_id IN (${placeholders}) AND q.lineage_status='active'`)
      .all(...runIds) as Array<{ id: string }>;
    for (const row of rows) qualificationIds.add(row.id);
  }

  return {
    source_type: sourceType,
    source_id: sourceId,
    snapshot_ids: [...snapshotIds].sort(),
    candidate_ids: [...candidateIds].sort(),
    run_ids: [...runIds].sort(),
    qualification_ids: [...qualificationIds].sort(),
  };
}

export function propagateMlUpstreamInvalidation(
  input: PropagateInvalidationInput,
  database?: Database.Database,
  auditSink?: MlInvalidationAuditSink,
): {
  invalidation_id: string;
  snapshots: number;
  samples: number;
  candidates: number;
  runs: number;
  qualifications: number;
  retired_models: number;
} {
  const db = database ?? getDatabase();
  const sourceId = String(input.sourceId).trim();
  const reason = nonEmpty(input.reason, 'reason');
  const actor = nonEmpty(input.invalidatedBy, 'invalidatedBy');
  if (!sourceId) throw new Error('sourceId 不能为空');
  if (!['stale', 'revoked'].includes(input.targetStatus)) throw new Error('targetStatus 必须是 stale 或 revoked');
  const now = new Date().toISOString();
  const invalidationId = randomUUID();
  const impact = previewMlUpstreamInvalidation(input.sourceType, sourceId, db);
  const snapshotIds = new Set(impact.snapshot_ids);
  const candidateIds = new Set(impact.candidate_ids);
  const runIds = new Set(impact.run_ids);
  const qualificationIds = new Set(impact.qualification_ids);
  const impactJson = canonical(impact);
  const impactSha256 = sha256(impactJson);
  const stats = { snapshots: 0, samples: 0, candidates: 0, runs: 0, qualifications: 0, retired_models: 0 };
  const tx = db.transaction(() => {
    db.prepare(`INSERT INTO ml_upstream_invalidations
      (invalidation_id,source_type,source_id,invalidation_type,target_status,reason,
       impact_json,impact_sha256,invalidated_by,invalidated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
      invalidationId, input.sourceType, sourceId, input.invalidationType, input.targetStatus,
      reason, impactJson, impactSha256, actor, now,
    );
    // 快照是"某次训练集"的不可变清单：其中任一来源失效，该清单即整体不再有效。
    if (snapshotIds.size > 0) {
      const placeholders = [...snapshotIds].map(() => '?').join(',');
      stats.snapshots = db.prepare(`UPDATE ml_training_snapshots
        SET lineage_status=?,invalidated_at=?,invalidation_reason=?
        WHERE snapshot_id IN (${placeholders}) AND lineage_status='active'`)
        .run(input.targetStatus, now, reason, ...snapshotIds).changes;
    }
    // 样本失效必须**按来源精确**，不能按快照连坐：同一快照里还有别的批次/回执的样本，
    // 它们的上游没出任何问题。按快照批量作废会让一次撤销悄悄抹掉整池好数据，
    // 还会把无关回执的消费关系标成已失效，使那些回执反而变得可删（断链）。
    const affectedSamples = (db.prepare(`SELECT DISTINCT consumer_id FROM ml_lineage_consumptions
      WHERE source_type=? AND source_id=? AND consumer_type='POOL_SAMPLE' AND lineage_status='active'`)
      .all(input.sourceType, sourceId) as Array<{ consumer_id: string }>).map(row => row.consumer_id);
    if (affectedSamples.length > 0) {
      const placeholders = affectedSamples.map(() => '?').join(',');
      stats.samples = db.prepare(`UPDATE ml_pool_samples
        SET lineage_status=?,invalidated_at=?,invalidation_reason=?
        WHERE sample_id IN (${placeholders}) AND lineage_status='active'`)
        .run(input.targetStatus, now, reason, ...affectedSamples).changes;
    }
    const invalidateTable = (table: string, ids: Set<string>): number => {
      if (ids.size === 0) return 0;
      const placeholders = [...ids].map(() => '?').join(',');
      return db.prepare(`UPDATE ${table}
        SET lineage_status=?,lineage_invalidated_at=?,lineage_invalidation_reason=?
        WHERE id IN (${placeholders}) AND lineage_status='active'`)
        .run(input.targetStatus, now, reason, ...ids).changes;
    };
    stats.candidates = invalidateTable('model_training_candidates', candidateIds);
    stats.runs = invalidateTable('model_training_runs', runIds);
    stats.qualifications = invalidateTable('model_qualifications', qualificationIds);
    if (qualificationIds.size > 0) {
      const placeholders = [...qualificationIds].map(() => '?').join(',');
      db.prepare(`UPDATE model_qualifications
        SET qualification_status='SUSPENDED',evidence_complete=0,updated_at=?
        WHERE id IN (${placeholders}) AND qualification_status NOT IN ('SUSPENDED','RETIRED')`)
        .run(now, ...qualificationIds);
    }
    if (runIds.size > 0) {
      const placeholders = [...runIds].map(() => '?').join(',');
      stats.retired_models = db.prepare(`UPDATE ml_model_registry
        SET status='retired',retired_at=?,retired_reason=?
        WHERE training_run_evidence_id IN (${placeholders}) AND status='active'`)
        .run(now, `upstream_${input.targetStatus}:${reason}`, ...runIds).changes;
    }
    // 消费关系按两条精确规则失效，同样不按快照连坐：
    //  ① 本次失效来源自身的全部消费关系；
    //  ② 指向已失效快照的 TRAINING_SNAPSHOT 关系（清单已死）。
    // 其他来源指向同一快照的 POOL_SAMPLE 关系保持 active——那些回执/批次仍被真实消费，
    // 必须继续挡住删除。
    db.prepare(`UPDATE ml_lineage_consumptions
      SET lineage_status=?,invalidation_id=?
      WHERE source_type=? AND source_id=? AND lineage_status='active'`)
      .run(input.targetStatus, invalidationId, input.sourceType, sourceId);
    if (snapshotIds.size > 0) {
      const placeholders = [...snapshotIds].map(() => '?').join(',');
      db.prepare(`UPDATE ml_lineage_consumptions
        SET lineage_status=?,invalidation_id=?
        WHERE consumer_type='TRAINING_SNAPSHOT' AND consumer_id IN (${placeholders})
          AND lineage_status='active'`)
        .run(input.targetStatus, invalidationId, ...snapshotIds);
    }
    auditSink?.write({ invalidationId, input, impact, impactSha256 });
  });
  tx();
  return { invalidation_id: invalidationId, ...stats };
}
