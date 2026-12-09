/**
 * V6.9 I3b（R32、R34）· 改对应 / 撤销后的重算作业。
 *
 * 来源档案的映射版本一变（操作员确认新列、改一列对应、管理员撤销某版本），该档案下已导入的回执要按新对应
 * 重算受影响的字段：从原值块（historian_raw_blocks）经统一推导函数 `deriveReceiptFields` 重写字段数据，
 * 与导入走同一段代码。作业按回执小步推进，每个回执一个事务，进度落盘，应用重启后从断点续跑；
 * 重复执行同一步结果相同（回执当前对应已是目标版本即跳过）。
 *
 * 回执「当前生效的对应」= 绑定台账 historian_receipt_bindings 的最新一行：IMPORT 用导入时冻结的计划，
 * REBIND / REVOKE 用该行记的映射版本。冻结回执本身不改，它只记录导入当时用的是什么。
 * 化验回执从逐值血缘取原值；没有可核实原值的回执跳过并在结果里逐个列出。
 */

import * as crypto from 'crypto';
import { markRebindDownstream } from './rebind-downstream';
import { readLabRawRecords, recordReboundLabLineage } from './lims-raw-layer';
import { readColumnMappingChoices } from './column-mapping-choices';
import { createProcessHistorianReader } from './authorized-historian-reader';
import type Database from 'better-sqlite3';
import {
  bindingFromFrozenPlan,
  deriveReceiptFields,
  normalizeRawTag,
  type ReceiptBinding,
} from './historian-raw-layer';

export type RebindReason = 'CHANGE' | 'REVOKE' | 'LATE_BIND';

export interface RebindJobView {
  job_id: string;
  profile_id: string;
  profile_version: number;
  from_revision: number;
  to_revision: number;
  reason: RebindReason;
  status: 'QUEUED' | 'RUNNING' | 'DONE' | 'FAILED';
  receipts: number[];
  progress: RebindProgress;
  result: RebindResult | null;
  error: string | null;
}

export interface RebindProgress {
  done: number[];
  skipped: Array<{ batch_id: number; reason: string }>;
  unchanged: number[];
  written: Record<string, number>;
  qualityPending?: number[];
}

export interface RebindResult {
  receipts_rebound: number;
  receipts_unchanged: number;
  receipts_skipped: Array<{ batch_id: number; reason: string }>;
  fields: string[];
  readings_written: number;
}

type BindingEntry = { field_code: string; scale: number; offset: number };

function hasTable(db: Database.Database, name: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

/**
 * 某映射版本的对应关系：该版本的精确映射 + 该版本上的「不导入」记录。版本 ≤ 0（未确认）是空对应。
 * 受控模板命中的列不在来源档案映射里，按回执冻结计划保留（模板与档案冲突时导入已阻断，不会两边都有）。
 */
export function bindingFromProfileRevision(
  db: Database.Database,
  profileId: string,
  profileVersion: number,
  mappingRevision: number,
  frozenPlan?: unknown,
): ReceiptBinding {
  if (mappingRevision <= 0) return plannedBinding([],[],new Map(),frozenPlan);
  const choices = readColumnMappingChoices(db, profileId, profileVersion, mappingRevision);
  const rows = db.prepare(`SELECT raw_tag_normalized, field_code, scale_factor, offset_value FROM source_profile_mappings
    WHERE profile_id=? AND profile_version=? AND mapping_revision=?`).all(profileId, profileVersion, mappingRevision) as Array<{
    raw_tag_normalized: string; field_code: string; scale_factor: number; offset_value: number;
  }>;
  const ignored = hasTable(db,'source_profile_ignored_tags') ? db.prepare('SELECT raw_tag_normalized FROM source_profile_ignored_tags WHERE profile_id=? AND profile_version=? AND mapping_revision=?').all(profileId,profileVersion,mappingRevision) as Array<{raw_tag_normalized:string}> : [];
  return plannedBinding(rows,ignored.map(x=>x.raw_tag_normalized),choices,frozenPlan);
}

type BindingRow = {raw_tag_normalized:string;field_code:string;scale_factor:number;offset_value:number};
function plannedBinding(rows:BindingRow[], ignored:string[], choices:ReadonlyMap<string,string>, frozenPlan:unknown):ReceiptBinding {
  const binding: ReceiptBinding = { byTag: new Map(), ignored: new Set() };
  const plan = frozenPlan as { decisions?: Array<{ raw_tag: string; disposition: string; applied_mapping: { field_code: string; scale_factor: number; offset_value: number; template_id?: string | null } | null }> } | undefined;
  for (const decision of plan?.decisions ?? []) {
    const applied = decision.applied_mapping;
    if (decision.disposition === 'AUTO_APPLY' && applied?.template_id) {
      binding.byTag.set(normalizeRawTag(decision.raw_tag), { field_code: applied.field_code, scale: applied.scale_factor, offset: applied.offset_value });
    }
  }
  for (const row of rows) {
    binding.byTag.set(normalizeRawTag(row.raw_tag_normalized), { field_code: row.field_code, scale: row.scale_factor, offset: row.offset_value });
  }
  for (const key of ignored.map(normalizeRawTag)) if(!binding.byTag.has(key)) binding.ignored.add(key);
  for (const [tag, choice] of choices) {
    if (choice === 'MAPPED') {
      if (!rows.some(row => normalizeRawTag(row.raw_tag_normalized) === tag)) binding.byTag.delete(tag);
      continue;
    }
    binding.byTag.delete(tag);
    if (choice === 'IGNORED') binding.ignored.add(tag);
    else binding.ignored.delete(tag);
  }
  return binding;
}


function frozenPlanOf(db: Database.Database, batchId: number): unknown | null {
  const row = db.prepare('SELECT mapping_plan_json FROM historian_import_mapping_receipts WHERE batch_id=?').get(batchId) as { mapping_plan_json: string } | undefined;
  return row ? JSON.parse(row.mapping_plan_json) : null;
}

/** 回执当前生效的对应关系与它来自哪个映射版本（台账最新一行）。 */
export function receiptBindingNow(db: Database.Database, batchId: number): { binding: ReceiptBinding; mappingRevision: number | null; reason: string } | null {
  const latest = db.prepare(`SELECT profile_id, profile_version, mapping_revision, reason FROM historian_receipt_bindings
    WHERE batch_id=? ORDER BY id DESC LIMIT 1`).get(batchId) as { profile_id: string | null; profile_version: number | null; mapping_revision: number | null; reason: string } | undefined;
  if (!latest) return null;
  const plan = frozenPlanOf(db, batchId);
  if (latest.reason === 'IMPORT' || !latest.profile_id || latest.profile_version === null) {
    if (!plan) return null;
    return { binding: bindingFromFrozenPlan(plan), mappingRevision: latest.mapping_revision, reason: latest.reason };
  }
  return {
    binding: bindingFromProfileRevision(db, latest.profile_id, latest.profile_version, latest.mapping_revision ?? 0, plan),
    mappingRevision: latest.mapping_revision,
    reason: latest.reason,
  };
}

function sameEntry(a: BindingEntry | undefined, b: BindingEntry | undefined): boolean {
  if (!a || !b) return a === b;
  return a.field_code === b.field_code && a.scale === b.scale && a.offset === b.offset;
}

/** 两份对应之间受影响的字段（某位号的字段、系数或偏移变了 ⇒ 新旧两个字段都要重算），以及「不导入」集合是否有变化。 */
export function diffBindings(oldBinding: ReceiptBinding, newBinding: ReceiptBinding): { fields: Set<string>; lateBoundOnly: boolean; changed: boolean } {
  const fields = new Set<string>();
  let lateBoundOnly = true;
  for (const tag of new Set([...oldBinding.byTag.keys(), ...newBinding.byTag.keys()])) {
    const before = oldBinding.byTag.get(tag);
    const after = newBinding.byTag.get(tag);
    if (sameEntry(before, after)) continue;
    if (before) { fields.add(before.field_code); lateBoundOnly = false; }
    if (after) fields.add(after.field_code);
  }
  const ignoredChanged = oldBinding.ignored.size !== newBinding.ignored.size
    || [...oldBinding.ignored].some(tag => !newBinding.ignored.has(tag));
  return { fields, lateBoundOnly: lateBoundOnly && fields.size > 0, changed: fields.size > 0 || ignoredChanged };
}

function hasStaleUnmappedRows(db: Database.Database, batchId: number, target: ReceiptBinding): boolean {
  return (db.prepare('SELECT DISTINCT tag_name FROM historian_unmapped_rows WHERE batch_id=?').all(batchId) as Array<{ tag_name: string }>)
    .some(({ tag_name }) => target.byTag.has(normalizeRawTag(tag_name)) || target.ignored.has(normalizeRawTag(tag_name)));
}

/** 该来源档案名下的回执（台账里挂在这个档案上的 + 冻结回执里记着这个档案的，后者覆盖 I3 之前导入的回执）。 */
function receiptsOfProfile(db: Database.Database, profileId: string, profileVersion: number): number[] {
  const ids = new Set<number>();
  for (const row of db.prepare(`SELECT DISTINCT b.batch_id FROM historian_receipt_bindings b
    JOIN historian_import_batches h ON h.batch_id=b.batch_id
    WHERE b.profile_id=? AND b.profile_version=?`).all(profileId, profileVersion) as Array<{ batch_id: number }>) ids.add(Number(row.batch_id));
  for (const row of db.prepare(`SELECT r.batch_id FROM historian_import_mapping_receipts r
    JOIN historian_import_batches h ON h.batch_id=r.batch_id
    WHERE r.profile_id=? AND r.profile_version=?`).all(profileId, profileVersion) as Array<{ batch_id: number }>) ids.add(Number(row.batch_id));
  return [...ids].sort((a, b) => a - b);
}

/** The dry-run and the job read the very same receipt union, frozen template and binding semantics. */
export function previewRebind(db:Database.Database, profileId:string, profileVersion:number, rows:BindingRow[], ignored:string[], choices:ReadonlyMap<string,string>) {
  const scanned=receiptsOfProfile(db,profileId,profileVersion), affected:number[]=[], unavailable:number[]=[];
  const fields=new Set<string>();
  for (const id of scanned) {
    const raw=db.prepare('SELECT 1 FROM historian_raw_blocks WHERE batch_id=? LIMIT 1').get(id) || readLabRawRecords(db,id).length>0;
    const current=raw ? receiptBindingNow(db,id) : null;
    if(!current){unavailable.push(id);continue;}
    const target=plannedBinding(rows,ignored,choices,frozenPlanOf(db,id));
    const diff=diffBindings(current.binding,target);
    if(diff.changed||hasStaleUnmappedRows(db,id,target)){affected.push(id);for(const field of diff.fields)fields.add(field);}
  }
  return {scanned,affected,unavailable,fields:[...fields].sort()};
}

/**
 * 排一个重算作业（必须在发布新版本 / 撤销的同一事务里调用，保证「版本变了」与「要重算」同生同死）。
 * 没有涉及回执时不排作业，返回 null。
 */
export function enqueueRebindJob(db: Database.Database, input: {
  profileId: string;
  profileVersion: number;
  fromRevision: number;
  toRevision: number;
  reason: RebindReason;
  actorName: string | null;
}): string | null {
  return db.transaction(() => {
    const receipts = receiptsOfProfile(db, input.profileId, input.profileVersion);
    if (receipts.length === 0) return null;
    const jobId = crypto.randomUUID();
    db.prepare(`INSERT INTO historian_rebind_jobs
      (job_id, profile_id, profile_version, from_revision, to_revision, reason, status, fields_json, receipts_json, progress_json, actor_name, created_at)
      VALUES (?,?,?,?,?,?, 'QUEUED', '[]', ?, ?, ?, ?)`).run(
      jobId, input.profileId, input.profileVersion, input.fromRevision, input.toRevision, input.reason,
      JSON.stringify(receipts), JSON.stringify({ done: [], skipped: [], unchanged: [], written: {} } satisfies RebindProgress), input.actorName, new Date().toISOString(),
    );

    // R41：从对应版本发布 / 撤销并入队时就隔离旧下游证据，不能等待可失败的逐回执重算事务。
    // 外层调用通常已处在发布事务中；此事务在外层用 SAVEPOINT 嵌套，保证 job 与标注同生同死。
    for (const batchId of receipts) {
      const hasBlocks = db.prepare('SELECT 1 FROM historian_raw_blocks WHERE batch_id=? LIMIT 1').get(batchId);
      const hasLabRaw = !hasBlocks && readLabRawRecords(db, batchId).length > 0;
      if (!hasBlocks && !hasLabRaw) continue;
      const current = receiptBindingNow(db, batchId);
      if (!current) continue;
      const target = bindingFromProfileRevision(db, input.profileId, input.profileVersion, input.toRevision, frozenPlanOf(db, batchId));
      const diff = diffBindings(current.binding, target);
      if (diff.changed || hasStaleUnmappedRows(db, batchId, target)) {
        markRebindDownstream(db, batchId, jobId, [...diff.fields].sort(), current.mappingRevision ?? input.fromRevision, input.toRevision);
      }
    }
    return jobId;
  })();
}

function readJobRow(db: Database.Database, jobId: string): (Omit<RebindJobView, 'receipts' | 'progress' | 'result'> & { receipts_json: string; progress_json: string; result_json: string | null; fields_json: string; actor_name: string | null }) | undefined {
  return db.prepare(`SELECT job_id, profile_id, profile_version, from_revision, to_revision, reason, status,
    fields_json, receipts_json, progress_json, result_json, error, actor_name FROM historian_rebind_jobs WHERE job_id=?`).get(jobId) as never;
}

export function getRebindJob(db: Database.Database, jobId: string): RebindJobView | null {
  const row = readJobRow(db, jobId);
  if (!row) return null;
  return {
    job_id: row.job_id,
    profile_id: row.profile_id,
    profile_version: row.profile_version,
    from_revision: row.from_revision,
    to_revision: row.to_revision,
    reason: row.reason,
    status: row.status,
    receipts: JSON.parse(row.receipts_json),
    progress: JSON.parse(row.progress_json),
    result: row.result_json ? JSON.parse(row.result_json) : null,
    error: row.error,
  };
}

/**
 * 执行（或续跑）一个作业。maxReceipts 限定本次最多推进几个回执（续跑门用它模拟中途被结束）；
 * 返回作业最新状态。每个回执：读当前对应 → 与目标版本比对 → 只重算变了的字段 → 台账追加一行，同一事务。
 */
export function runRebindJob(db: Database.Database, jobId: string, options: { maxReceipts?: number } = {}): RebindJobView {
  const { recordAggregateFileLineage } = require('./import-receipt-service') as typeof import('./import-receipt-service');
  const { auditRepository } = require('../repositories/audit-repository') as typeof import('../repositories/audit-repository');
  const row = readJobRow(db, jobId);
  if (!row) throw new Error(`重算作业 ${jobId} 不存在`);
  if (row.status === 'DONE' || row.status === 'FAILED') return getRebindJob(db, jobId)!;
  if (row.status === 'QUEUED') {
    db.prepare("UPDATE historian_rebind_jobs SET status='RUNNING', started_at=? WHERE job_id=? AND status='QUEUED'").run(new Date().toISOString(), jobId);
  }
  const receipts = JSON.parse(row.receipts_json) as number[];
  const fieldsSeen = new Set<string>(JSON.parse(row.fields_json) as string[]);
  let budget = options.maxReceipts ?? Number.POSITIVE_INFINITY;
  try {
    for (const batchId of receipts) {
      const progress = JSON.parse((db.prepare('SELECT progress_json FROM historian_rebind_jobs WHERE job_id=?').get(jobId) as { progress_json: string }).progress_json) as RebindProgress;
      if (progress.done.includes(batchId) || progress.skipped.some(item => item.batch_id === batchId)) continue;
      if (budget <= 0) return getRebindJob(db, jobId)!;
      budget -= 1;
      db.transaction(() => {
        const skip = (reason: string): void => { progress.skipped.push({ batch_id: batchId, reason }); };
        const exists = db.prepare('SELECT 1 FROM historian_import_batches WHERE batch_id=?').get(batchId);
        const hasBlocks = exists && db.prepare('SELECT 1 FROM historian_raw_blocks WHERE batch_id=? LIMIT 1').get(batchId);
        const hasLabRaw = exists && !hasBlocks && readLabRawRecords(db, batchId).length > 0;
        const hasRaw = hasBlocks || hasLabRaw;
        const current = hasRaw ? receiptBindingNow(db, batchId) : null;
        if (!exists) skip('回执已删除');
        else if (!hasRaw || !current) skip('该回执没有保存可核实的原始读数与对应台账，无法重算');
        else {
          const target = bindingFromProfileRevision(db, row.profile_id, row.profile_version, row.to_revision, frozenPlanOf(db, batchId));
          const diff = diffBindings(current.binding, target);
          // 自检：暂存里若还留着目标对应下已映射或已「不导入」的位号（例如「不导入」直接记在当前版本上），也要重建
          const staleUnmapped = hasStaleUnmappedRows(db, batchId, target);
          if (diff.changed || staleUnmapped) {
            markRebindDownstream(db, batchId, jobId, [...diff.fields].sort(), current.mappingRevision ?? row.from_revision, row.to_revision);
            const derived = deriveReceiptFields(db, batchId, target, diff.fields);
            const receipt = db.prepare(`SELECT file_name,file_sha256,source_declared_by,source_declared_at FROM historian_import_batches WHERE batch_id=?`).get(batchId) as {
              file_name: string; file_sha256: string; source_declared_by: string | null; source_declared_at: string | null;
            };
            const receiptScope = db.prepare('SELECT process_code FROM historian_import_batches WHERE batch_id=?').get(batchId) as { process_code: string | null } | undefined;
            if (!receiptScope?.process_code) throw new Error(`回执 #${batchId} 没有可验证的工艺范围，不能读取更正后的字段事实`);
            const reader = createProcessHistorianReader(db, { processCode: receiptScope.process_code, purpose: 'receipt' });
            const firstByField = new Map<string, string>();
            let cursor: string | undefined;
            do {
              const page = reader.readReceiptContribution({ batchId, pageSize: 1000, cursor, order: 'asc' });
              for (const point of page.points) {
                if (!point.receiptContributions?.some(item => item.receiptId === batchId && item.supportsCanonical)) continue;
                if (derived.fields.includes(point.fieldCode) && !firstByField.has(point.fieldCode)) firstByField.set(point.fieldCode, point.sampledAt);
              }
              if (page.hasMore && !page.nextCursor) throw new Error('更正后的字段读口分页缺少续页游标，拒绝写入文件血缘');
              cursor = page.hasMore ? page.nextCursor! : undefined;
            } while (cursor);
            const fields = derived.fields.flatMap(field => {
              const firstTimestamp = firstByField.get(field) ?? null;
              const tag = [...target.byTag.entries()].find(([, entry]) => entry.field_code === field)?.[0] ?? null;
              return firstTimestamp ? [{ fieldCode: field, tag, firstTimestamp }] : [];
            });
            const originalLineage = db.prepare('SELECT source_system,quality_code FROM data_lineage_records WHERE import_batch_id=? ORDER BY rowid LIMIT 1').get(batchId) as { source_system: string; quality_code: string | null } | undefined;
            const lineage = hasLabRaw ? { skipped: [] } : recordAggregateFileLineage({ batchId, fileName: receipt.file_name, fileSha256: receipt.file_sha256,
              sourceSystem: originalLineage?.source_system || 'FILE_EXPORT', declaredBy: receipt.source_declared_by || row.actor_name || '对应更正',
              declaredAt: receipt.source_declared_at || new Date().toISOString(), qualityCode: originalLineage?.quality_code ?? null, fields }, db);
            if (lineage.skipped.length) throw new Error('更正后的字段血缘未完整保存：' + lineage.skipped.map(item => item.reason).join('；'));
            if (hasLabRaw) recordReboundLabLineage(db, batchId, target, diff.fields);
            auditRepository.writeAuditLog({ action_code: 'HISTORIAN_BINDING_RECALCULATED', action_target_type: 'historian_batch', action_target_id: batchId,
              operator_name: row.actor_name || '对应更正', detail_json: JSON.stringify({ job_id: jobId, from_revision: current.mappingRevision, to_revision: row.to_revision, fields: derived.fields }) }, db);
            for (const field of derived.fields) fieldsSeen.add(field);
            db.prepare(`INSERT INTO historian_receipt_bindings
              (batch_id, profile_id, profile_version, mapping_revision, reason, job_id, actor_name, created_at)
              VALUES (?,?,?,?,?,?,?,?)`).run(
              batchId, row.profile_id, row.profile_version, row.to_revision,
              row.reason === 'REVOKE' ? 'REVOKE' : 'REBIND', jobId, row.actor_name, new Date().toISOString(),
            );
            progress.written[batchId] = derived.created + derived.reused + derived.conflicts;
            (progress.qualityPending ??= []).push(batchId);
          } else {
            progress.unchanged.push(batchId);
          }
          progress.done.push(batchId);
        }
        db.prepare('UPDATE historian_rebind_jobs SET progress_json=?, fields_json=? WHERE job_id=?').run(
          JSON.stringify(progress), JSON.stringify([...fieldsSeen].sort()), jobId,
        );
      })();
    }
    const progress = JSON.parse((db.prepare('SELECT progress_json FROM historian_rebind_jobs WHERE job_id=?').get(jobId) as { progress_json: string }).progress_json) as RebindProgress;
    const unchanged = progress.unchanged;
    const result: RebindResult = {
      receipts_rebound: progress.done.filter(id => !unchanged.includes(id)).length,
      receipts_unchanged: unchanged.length,
      receipts_skipped: progress.skipped,
      fields: [...fieldsSeen].sort(),
      readings_written: Object.values(progress.written).reduce((sum, n) => sum + n, 0),
    };
    db.prepare("UPDATE historian_rebind_jobs SET status='DONE', result_json=?, finished_at=? WHERE job_id=?").run(
      JSON.stringify(result), new Date().toISOString(), jobId,
    );
  } catch (error) {
    // 失败的那个回执整份回滚（事务），已完成的回执保持新对应；作业停在 FAILED，错误原样留给界面
    db.prepare("UPDATE historian_rebind_jobs SET status='FAILED', error=?, finished_at=? WHERE job_id=?").run(
      (error as Error).message, new Date().toISOString(), jobId,
    );
  }
  return getRebindJob(db, jobId)!;
}

/** 未完成的作业（排队 / 进行中）按排队先后逐个跑完；应用启动时和每次排作业后调用。 */
export function runPendingRebindJobs(db: Database.Database): RebindJobView[] {
  const pending = db.prepare(`SELECT job_id FROM historian_rebind_jobs WHERE status IN ('QUEUED','RUNNING')
    ORDER BY created_at, rowid`).all() as Array<{ job_id: string }>;
  return pending.map(({ job_id }) => runRebindJob(db, job_id));
}

let scheduled = false;

/** 质量结果和待重评标记在同一个事务提交，重启也能补上已提交的回执。 */
export function runPendingRebindQualityAssessments(
  db: Database.Database,
  reassess: (batchId: number) => void,
  onError?: (error: Error) => void,
  maxReceipts = Number.POSITIVE_INFINITY,
  failedThisRun = new Set<string>(),
): boolean {
  const pending = db.prepare(`SELECT j.job_id, q.value AS batch_id
    FROM historian_rebind_jobs j, json_each(j.progress_json, '$.qualityPending') q
    WHERE j.job_id || ':' || q.value NOT IN (SELECT value FROM json_each(?))
    ORDER BY j.created_at, j.rowid, q.key LIMIT ?`)
    .all(JSON.stringify([...failedThisRun]), Number.isFinite(maxReceipts) ? maxReceipts + 1 : -1) as Array<{ job_id: string; batch_id: number }>;
  for (const { job_id, batch_id } of pending.slice(0, maxReceipts)) {
    try {
      db.transaction(() => {
        const progress = getRebindJob(db, job_id)?.progress;
        if (!progress?.qualityPending?.includes(batch_id)) return;
        if (db.prepare('SELECT 1 FROM historian_import_batches WHERE batch_id=?').get(batch_id)) reassess(batch_id);
        progress.qualityPending = progress.qualityPending.filter(id => id !== batch_id);
        db.prepare('UPDATE historian_rebind_jobs SET progress_json=? WHERE job_id=?').run(JSON.stringify(progress), job_id);
      })();
    } catch (error) {
      failedThisRun.add(`${job_id}:${batch_id}`);
      onError?.(new Error(`回执 #${batch_id} 更正后的质量评估失败：${(error as Error).message}`));
    }
  }
  return pending.length > maxReceipts;
}

/**
 * 主进程里异步跑未完成的作业：每轮推进一个回执后让出事件循环，不卡界面。
 * 重复调用只排一轮；调度异常交给 onError 记录，持久作业留待下次调度。
 */
export function scheduleRebindJobs(
  getDb: () => Database.Database,
  onError?: (error: Error) => void,
  onComplete?: (job: RebindJobView) => void,
  reassess?: (batchId: number) => void,
): void {
  if (scheduled) return;
  scheduled = true;
  const failedThisRun = new Set<string>();
  const tick = (): void => {
    let more = false;
    try {
      const db = getDb();
      const next = db.prepare(`SELECT job_id FROM historian_rebind_jobs WHERE status IN ('QUEUED','RUNNING')
        ORDER BY created_at, rowid LIMIT 1`).get() as { job_id: string } | undefined;
      if (next) {
        const progressed = runRebindJob(db, next.job_id, { maxReceipts: 1 });
        if (progressed.status === 'DONE') onComplete?.(progressed);
        more = true;
      }
      if (reassess && runPendingRebindQualityAssessments(db, reassess, onError, 1, failedThisRun)) more = true;
    } catch (error) {
      onError?.(error as Error);
    }
    if (more) setImmediate(tick);
    else scheduled = false;
  };
  setImmediate(tick);
}
