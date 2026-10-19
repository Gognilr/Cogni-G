import { historianReadingKey } from './historian-reading-identity';
import { prepareTaskImportFieldWindow, type PreparedTaskImportFieldWindow } from './task-import-field-window';
/**
 * V6.8 B2：任务文件来源快照。
 *
 * 该快照冻结文件回执与逐值血缘，但明示 BLOCKED。文件模板没有可证实的观测时刻，
 * 不能转换成 C1 的批次绑定 V2 生产准入快照；所有校验与插入由调用方事务包住。
 */
import type Database from 'better-sqlite3';
import { semanticSha256Hex } from '../shared/contracts/canonical-hash';
import { productionEvidenceSnapshotSha256, type ProductionEvidenceSnapshotContentV2 } from '../shared/contracts/production-evidence-snapshot-v2';
import { traceBack, type TraceBackResult } from './data-provenance-service';

export type TaskFileEvidenceSourceKind = 'TASK_TEMPLATE_FILE' | 'HISTORIAN_FILE_WINDOW';

export interface TaskFileEvidenceFact {
  lineage_id: string;
  field_code: string;
  locator: Record<string, unknown>;
  value?: number;
  unit?: string | null;
}

export interface PublishTaskFileEvidenceSnapshotInput {
  task_id: number;
  process_code: string;
  source_kind: TaskFileEvidenceSourceKind;
  import_batch_id: number;
  source_file_name: string;
  source_file_sha256: string;
  evidence_window?: { start: string; end: string } | null;
  facts: TaskFileEvidenceFact[];
  field_window?: PreparedTaskImportFieldWindow;
  actor_user_id: number;
  actor_name: string;
  declared_at: string;
}

export interface PublishedTaskFileEvidenceSnapshot {
  snapshot_id: string;
  snapshot_sha256: string;
  evidence_status: 'BLOCKED';
  fact_count: number;
}

function canonicalHash(value: unknown): string {
  // 列契约限定 64 位裸十六进制，因此使用版本化语义哈希的 HEX 表示。
  return semanticSha256Hex('task.file-evidence-snapshot', value);
}

function assertIsoWindow(window: { start: string; end: string } | null | undefined, allowPoint = false): void {
  if (!window) return;
  const start = Date.parse(window.start);
  const end = Date.parse(window.end);
  if (!window.start.trim() || !window.end.trim() || !Number.isFinite(start) || !Number.isFinite(end)
    || start > end || (!allowPoint && start === end)) {
    throw Object.assign(new Error('B2_FILE_WINDOW_INVALID：文件来源时间窗无效'), { errorCode: 'B2_FILE_WINDOW_INVALID' });
  }
}

/** 必须在更新任务值、写入血缘的同一个 DB 事务中调用。 */
export function publishTaskFileEvidenceSnapshot(
  db: Database.Database,
  input: PublishTaskFileEvidenceSnapshotInput,
): PublishedTaskFileEvidenceSnapshot {
  const fieldWindow = input.field_window ? prepareTaskImportFieldWindow(db, input.field_window.request) : null;
  if (input.field_window && (!fieldWindow || fieldWindow.request.actorUserId !== input.actor_user_id
      || fieldWindow.request.receiptId !== input.import_batch_id || fieldWindow.request.processCode !== input.process_code
      || canonicalHash(fieldWindow) !== canonicalHash(input.field_window))) {
    throw Object.assign(new Error('任务数据准备凭据与当前授权来源不一致'), { errorCode: 'I4_PREPARED_PROOF_INVALID' });
  }
  if (fieldWindow && (input.source_kind !== 'HISTORIAN_FILE_WINDOW'
      || input.evidence_window?.start !== fieldWindow.selection.start || input.evidence_window?.end !== fieldWindow.selection.end
      || input.facts.length !== Object.keys(fieldWindow.stats).length
      || input.facts.some(fact => !fieldWindow.stats[fact.field_code] || fact.value !== fieldWindow.stats[fact.field_code].mean))) {
    throw Object.assign(new Error('任务聚合值或时段与已核验的数据不一致'), { errorCode: 'I4_PREPARED_FACT_MISMATCH' });
  }
  const task = db.prepare('SELECT id,process_code,production_batch_id FROM analysis_tasks WHERE id=?')
    .get(input.task_id) as { id: number; process_code: string | null; production_batch_id: string | null } | undefined;
  if (!task) throw Object.assign(new Error('B2_TASK_NOT_FOUND：任务不存在'), { errorCode: 'B2_TASK_NOT_FOUND' });
  if (!task.process_code || task.process_code !== input.process_code) {
    throw Object.assign(new Error('B2_PROCESS_MISMATCH：任务工艺与文件来源不一致'), { errorCode: 'B2_PROCESS_MISMATCH' });
  }
  if (task.production_batch_id) {
    throw Object.assign(new Error('B2_BATCH_TASK_FILE_IMPORT_FORBIDDEN：已绑定生产批次的任务不能用未核验文件覆盖批次证据'), {
      errorCode: 'B2_BATCH_TASK_FILE_IMPORT_FORBIDDEN',
    });
  }
  if (!/^[a-f0-9]{64}$/i.test(input.source_file_sha256)) {
    throw Object.assign(new Error('B2_FILE_HASH_INVALID：文件 SHA-256 无效'), { errorCode: 'B2_FILE_HASH_INVALID' });
  }
  const receipt = db.prepare(`SELECT batch_id,file_name,file_sha256 FROM historian_import_batches WHERE batch_id=?`)
    .get(input.import_batch_id) as { batch_id: number; file_name: string; file_sha256: string } | undefined;
  if (!receipt || receipt.file_sha256.toLowerCase() !== input.source_file_sha256.toLowerCase()) {
    throw Object.assign(new Error('B2_FILE_RECEIPT_MISMATCH：文件与导入回执不匹配'), { errorCode: 'B2_FILE_RECEIPT_MISMATCH' });
  }
  if (!Array.isArray(input.facts) || input.facts.length === 0) {
    throw Object.assign(new Error('B2_LINEAGE_MISSING：文件没有可冻结的任务值血缘'), { errorCode: 'B2_LINEAGE_MISSING' });
  }
  // 文件导入范围与历史库回填都可能退化为单点窗（只取 T₀ 一个时刻）
  assertIsoWindow(input.evidence_window, input.source_kind === 'HISTORIAN_FILE_WINDOW'
    && input.facts.some(fact => fact?.locator?.range_kind === 'file_import_range' || fact?.locator?.range_kind === 'historian_backfill'));

  const seen = new Set<string>();
  const facts = input.facts.map((fact) => {
    const lineageId = String(fact?.lineage_id || '').trim();
    const fieldCode = String(fact?.field_code || '').trim();
    if (!lineageId || !fieldCode || seen.has(lineageId)) {
      throw Object.assign(new Error(`B2_LINEAGE_MISSING：字段 ${fieldCode || '未知'} 的血缘缺失或重复`), {
        errorCode: 'B2_LINEAGE_MISSING',
      });
    }
    seen.add(lineageId);
    let traced: TraceBackResult;
    try {
      traced = traceBack(lineageId, undefined, db);
    } catch (error) {
      throw Object.assign(new Error(`B2_LINEAGE_MISSING：字段 ${fieldCode} 的血缘记录不存在：${(error as Error).message}`), {
        errorCode: 'B2_LINEAGE_MISSING',
      });
    }
    if (!traced.roots.length) {
      throw Object.assign(new Error(`B2_LINEAGE_MISSING：字段 ${fieldCode} 没有文件来源根节点`), { errorCode: 'B2_LINEAGE_MISSING' });
    }
    if (traced.truncated) {
      throw Object.assign(new Error(`B2_LINEAGE_INCOMPLETE：字段 ${fieldCode} 的来源链超过回溯深度`), { errorCode: 'B2_LINEAGE_INCOMPLETE' });
    }
    const fieldReceiptIds = fieldWindow?.field_source_receipt_ids[fieldCode] ?? [input.import_batch_id];
    const verifiedSourceRoots = traced.roots.filter(root => root.acquisitionSource === 'FILE' && fieldReceiptIds.includes(Number(root.importBatchId))
      && (fieldWindow ? fieldWindow.source_receipts.some(source => source.receipt_id === Number(root.importBatchId)
        && (source.receipt_sha256 === root.sourceFileSha256?.toLowerCase()
          || source.source_file_sha256s.includes(root.sourceFileSha256?.toLowerCase() ?? '')))
        : root.sourceFileSha256?.toLowerCase() === input.source_file_sha256.toLowerCase()));
    const sourceRoot = verifiedSourceRoots[0];
    if (fieldWindow && (!fieldReceiptIds.length
        || fieldReceiptIds.some(id => !verifiedSourceRoots.some(root => Number(root.importBatchId) === id))
        || traced.roots.some(root => root.acquisitionSource === 'FILE' && !fieldReceiptIds.includes(Number(root.importBatchId)))
        || canonicalHash(fact.locator.source_batch_ids) !== canonicalHash(fieldReceiptIds))) {
      throw Object.assign(new Error('任务字段血缘包含未采用或未获授权的回执'), { errorCode: 'I4_FIELD_SOURCE_MISMATCH' });
    }
    if (!sourceRoot) {
      throw Object.assign(new Error(`B2_LINEAGE_SOURCE_MISMATCH：字段 ${fieldCode} 的血缘未指向本次文件回执`), {
        errorCode: 'B2_LINEAGE_SOURCE_MISMATCH',
      });
    }
    if (traced.target.fieldCode !== fieldCode
      || (fact.value != null && (!Number.isFinite(fact.value) || Number(traced.target.value) !== fact.value))
      || (fact.unit !== undefined && (fact.unit ?? null) !== traced.target.unit)) {
      throw Object.assign(new Error(`B2_LINEAGE_FACT_MISMATCH：字段 ${fieldCode} 的快照值/单位与血缘目标不一致`), {
        errorCode: 'B2_LINEAGE_FACT_MISMATCH',
      });
    }
    const locator = fact.locator;
    if (!locator || typeof locator !== 'object' || Array.isArray(locator)) {
      throw Object.assign(new Error(`B2_LINEAGE_LOCATOR_MISSING：字段 ${fieldCode} 的文件位置无效`), {
        errorCode: 'B2_LINEAGE_LOCATOR_MISSING',
      });
    }
    if (input.source_kind === 'TASK_TEMPLATE_FILE') {
      let sourceLocator: Record<string, unknown> | null = null;
      try {
        const parsed = JSON.parse(String(sourceRoot.sourceLocator || '')) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) sourceLocator = parsed as Record<string, unknown>;
      } catch { /* malformed source locator is rejected below */ }
      const requiredLocatorKeys = ['file_name', 'file_sha256', 'worksheet', 'row', 'source_column', 'cell',
        'target_table', 'target_row_id', 'target_column'];
      const matches = !!sourceLocator && requiredLocatorKeys.every(key => {
        const left = sourceLocator?.[key];
        const right = locator[key];
        return left != null && right != null && String(left) === String(right);
      });
      if (!matches || sourceRoot.fieldCode !== fieldCode || locator.file_sha256 !== input.source_file_sha256.toLowerCase()) {
        throw Object.assign(new Error(`B2_LINEAGE_LOCATOR_MISMATCH：字段 ${fieldCode} 的工作表/行/列位置与文件血缘不一致`), {
          errorCode: 'B2_LINEAGE_LOCATOR_MISMATCH',
        });
      }
    } else if (input.source_kind === 'HISTORIAN_FILE_WINDOW') {
      const window = input.evidence_window;
      const fileRange = locator.range_kind === 'file_import_range' && locator.window_id == null;
      const steadyWindow = Number(locator.window_id) > 0;
      // Z1 ㊹：任务编辑页「从历史库回填 T₀」——样本取自已导入的历史库文件，窗为 [T₀−最大偏移, T₀]；
      // 须带锚点 T₀ 与历史样本号，便于逐值回到被取用的那一条样本
      const backfillRange = locator.range_kind === 'historian_backfill' && locator.window_id == null
        && Number.isFinite(Date.parse(String(locator.anchor_t0 || '')))
        && typeof locator.sampled_at === 'string'
        && locator.historian_reading_key === historianReadingKey(fieldCode,locator.sampled_at);
      if (!window || Number(locator.import_batch_id) !== input.import_batch_id
        || String(locator.field_code || '') !== fieldCode
        || String(locator.window_start || '') !== window.start
        || String(locator.window_end || '') !== window.end
        || (!fileRange && !steadyWindow && !backfillRange)) {
        throw Object.assign(new Error(`B2_LINEAGE_LOCATOR_MISMATCH：字段 ${fieldCode} 的时序文件窗定位无效`), {
          errorCode: 'B2_LINEAGE_LOCATOR_MISMATCH',
        });
      }
    } else {
      throw Object.assign(new Error(`B2_SOURCE_KIND_INVALID：字段 ${fieldCode} 的文件来源类型无效`), {
        errorCode: 'B2_SOURCE_KIND_INVALID',
      });
    }
    return {
      lineage_id: lineageId,
      field_code: fieldCode,
      value: fact.value ?? null,
      unit: fact.unit ?? null,
      locator: fact.locator,
      ancestry: {
        root_lineage_ids: traced.roots.map(root => root.id),
        transformation_ids: traced.transformations.map(transformation => transformation.id),
      },
    };
  });

  const sourceSha = input.source_file_sha256.toLowerCase();
  const fileName = input.source_file_name.trim() || receipt.file_name;
  const window = input.evidence_window ? { start: input.evidence_window.start, end: input.evidence_window.end } : null;
  const binding = db.prepare(`SELECT profile_id,profile_version,mapping_revision,reason,job_id FROM historian_receipt_bindings
    WHERE batch_id=? AND reason<>'IMPORT' ORDER BY id DESC LIMIT 1`).get(input.import_batch_id);
  const payload = {
    ...(binding ? { corrected_binding: binding } : {}),
    schema: fieldWindow ? 'task_file_evidence_snapshot.v2' : 'task_file_evidence_snapshot.v1',
    ...(fieldWindow ? { source_receipts: fieldWindow.source_receipts, conflicts: fieldWindow.conflicts,
      reading_set_sha256: fieldWindow.reading_set_sha256, prepared_sha256: fieldWindow.prepared_sha256 } : {}),
    task_id: input.task_id,
    process_code: input.process_code,
    evidence_status: 'BLOCKED',
    blocking_reason: 'FILE_SOURCE_UNVERIFIED_NO_CONFIRMED_PRODUCTION_BATCH',
    source: {
      kind: input.source_kind,
      import_batch_id: input.import_batch_id,
      file_name: fileName,
      file_sha256: sourceSha,
      declared_by_user_id: input.actor_user_id,
      declared_by: input.actor_name,
      declared_at: input.declared_at,
    },
    evidence_window: window,
    facts,
  };
  const snapshotSha = canonicalHash(payload);
  const id = crypto.randomUUID();
  db.prepare(`INSERT INTO task_file_evidence_snapshots (
    id,task_id,process_code,source_kind,import_batch_id,source_file_name,source_file_sha256,
    evidence_status,evidence_window_start,evidence_window_end,fact_count,lineage_ids_json,payload_json,
    snapshot_sha256,declared_by_user_id,declared_by,declared_at,published_at
  ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, input.task_id, input.process_code, input.source_kind, input.import_batch_id, fileName, sourceSha,
    'BLOCKED', window?.start ?? null, window?.end ?? null, facts.length,
    JSON.stringify(facts.map(fact => fact.lineage_id)), JSON.stringify(payload), snapshotSha,
    input.actor_user_id, input.actor_name, input.declared_at, input.declared_at,
  );
  return { snapshot_id: id, snapshot_sha256: snapshotSha, evidence_status: 'BLOCKED', fact_count: facts.length };
}

/** Frozen conflict evidence only; historical task values and snapshots are never recomputed here. */
export function taskFileConflictSummary(db: Database.Database, taskId: number) {
  const rows = db.prepare('SELECT payload_json,snapshot_sha256 FROM task_file_evidence_snapshots WHERE task_id=? ORDER BY published_at,id')
    .all(taskId) as Array<{payload_json:string;snapshot_sha256:string}>;
  const conflicts = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    const payload = JSON.parse(row.payload_json);
    if (canonicalHash(payload) !== row.snapshot_sha256) throw new Error('任务文件证据摘要校验失败');
    if (payload.schema !== 'task_file_evidence_snapshot.v2') continue;
    for (const conflict of payload.conflicts ?? []) {
      const name = (db.prepare('SELECT field_name FROM field_dictionary WHERE field_code=?').get(conflict.field_code) as {field_name:string}|undefined)?.field_name;
      const sourceName = (id:number) => payload.source_receipts.find((source:{receipt_id:number}) => source.receipt_id===id)?.file_name ?? String(id);
      conflicts.set(JSON.stringify(conflict), {...conflict,field_name:name ?? '未命名参数',
        existing_file_name:sourceName(conflict.existing_receipt_id),incoming_file_name:sourceName(conflict.incoming_receipt_id)});
    }
  }
  const productionTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='production_evidence_snapshots'").get();
  if (productionTable) {
    const productionRows = db.prepare(`SELECT id,evidence_json,snapshot_sha256,snapshot_status,snapshot_contract_version
      FROM production_evidence_snapshots WHERE task_id=? AND snapshot_contract_version=2
        AND snapshot_status IN ('VALID','STALE','REVOKED') AND published_at IS NOT NULL
      ORDER BY published_at,id`).all(taskId) as Array<{
        id:string; evidence_json:string; snapshot_sha256:string; snapshot_status:string; snapshot_contract_version:number;
      }>;
    for (const row of productionRows) {
      let payload: Record<string, unknown>;
      try {
        const parsed = JSON.parse(row.evidence_json) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('JSON root is not an object');
        payload = parsed as Record<string, unknown>;
      } catch (error) {
        throw new Error(`生产证据快照 ${row.id} 的冲突摘要 JSON 无效：${(error as Error).message}`);
      }
      if (productionEvidenceSnapshotSha256(payload as unknown as ProductionEvidenceSnapshotContentV2) !== row.snapshot_sha256) {
        throw new Error(`生产证据快照 ${row.id} 的内容摘要校验失败`);
      }
      if (payload.task_id !== taskId || !payload.consumer_refs || typeof payload.consumer_refs !== 'object'
        || Array.isArray(payload.consumer_refs)) continue;
      const frozen = (payload.consumer_refs as Record<string, unknown>).historian_conflicts;
      if (!frozen || typeof frozen !== 'object' || Array.isArray(frozen)) continue;
      const frozenRecord = frozen as Record<string, unknown>;
      if (frozenRecord.kind !== 'historian_task_conflicts.v1' || !Array.isArray(frozenRecord.source_receipts)
        || !Array.isArray(frozenRecord.conflicts)) continue;
      const sourceById = new Map<number, { file_name:string; file_sha256:string; process_code:string; roles:unknown }>();
      for (const source of frozenRecord.source_receipts) {
        if (!source || typeof source !== 'object' || Array.isArray(source)) throw new Error(`生产证据快照 ${row.id} 的冻结回执记录无效`);
        const receipt = source as Record<string, unknown>;
        const id = Number(receipt.receipt_id);
        if (!Number.isSafeInteger(id) || id <= 0 || typeof receipt.file_name !== 'string' || !receipt.file_name.trim()
          || typeof receipt.file_sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(receipt.file_sha256)
          || typeof receipt.process_code !== 'string' || !Array.isArray(receipt.roles)
          || receipt.roles.some(role => !['CANONICAL_BACKING','CONFLICT_ONLY'].includes(String(role)))) {
          throw new Error(`生产证据快照 ${row.id} 的冻结回执记录字段无效`);
        }
        sourceById.set(id, { file_name:receipt.file_name, file_sha256:receipt.file_sha256,
          process_code:receipt.process_code, roles:receipt.roles });
      }
      for (const conflictValue of frozenRecord.conflicts) {
        if (!conflictValue || typeof conflictValue !== 'object' || Array.isArray(conflictValue)) throw new Error(`生产证据快照 ${row.id} 的冻结冲突记录无效`);
        const conflict = conflictValue as Record<string, unknown>;
        const fieldCode = typeof conflict.field_code === 'string' ? conflict.field_code : '';
        const sampledAt = typeof conflict.sampled_at === 'string' ? conflict.sampled_at : '';
        const existingId = Number(conflict.existing_receipt_id), incomingId = Number(conflict.incoming_receipt_id);
        const existing = sourceById.get(existingId), incoming = sourceById.get(incomingId);
        if (!fieldCode || !sampledAt || !existing || !incoming || !Number.isFinite(conflict.existing_value)
          || !Number.isFinite(conflict.incoming_value)) throw new Error(`生产证据快照 ${row.id} 的冲突引用不完整`);
        const name = (db.prepare('SELECT field_name FROM field_dictionary WHERE field_code=?').get(fieldCode) as {field_name:string}|undefined)?.field_name;
        const detail = { ...conflict, field_name:name ?? '未命名参数',
          existing_file_name:existing.file_name, incoming_file_name:incoming.file_name };
        conflicts.set(JSON.stringify(['production', fieldCode, sampledAt, existingId, conflict.existing_value,
          incomingId, conflict.incoming_value, existing.file_name, incoming.file_name]), detail);
      }
    }
  }
  const details=[...conflicts.values()];
  return {count:new Set(details.map(row=>String(row.field_code)+'\0'+String(row.sampled_at))).size,details};
}
