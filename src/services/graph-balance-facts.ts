/** Current task facts on a frozen, confirmed batch window. Never use arbitrary GUI numbers,
 * wall clock/creation date, another task in the same batch, or a synthetic ML model. */
import { getDatabase } from '../main/database';
import { contentSha256 } from '../shared/contracts/canonical-hash';
import type { ProductionEvidenceSnapshotContentV2 } from '../shared/contracts/production-evidence-snapshot-v2';
import { collectAuthoritativeSnapshotFactsV2, hashCanonicalSnapshotContentV2, validateExplicitAnchorsV2 } from './production-evidence-gate-service';
import { resolveTaskEvidenceWindow } from './task-evidence-window';
import { industrialQuantityService } from './industrial-quantity-service';
import { deriveCurrentGraphBalance } from './graph-balance-inputs';
import { isEngineAdmittedOrigin } from './ml-engine-contract';
import { graphBalanceRuntime } from './graph-balance-runtime';

export type GraphDefinition = NonNullable<ReturnType<typeof deriveCurrentGraphBalance>['definition']>;
export type BalanceFacts = ReturnType<typeof graphBalanceFacts>;
type Scope = { taskId: number; processCode: string; batchId: string; windowStart: string; windowEnd: string; snapshotHash: string };
type Prepared = Scope & { definition: GraphDefinition; graphHash: string; y: number[]; sigma: number[]; measured: boolean[];
  labels: string[]; defaultPrecision: boolean; constraints: number[][]; receiptHash: string };
type ReadResult = { ok: false; reason: string; fingerprint: string } | { ok: true; value: Prepared; fingerprint: string };
const skip = (reason: string, facts: unknown = null): ReadResult =>
  ({ ok: false, reason, fingerprint: contentSha256({ version: 1, reason, facts }) });

export function graphBalanceFacts(taskId: number): ReadResult {
  const runtime = graphBalanceRuntime(); if (runtime !== 'ENABLED') return skip(runtime);
  const db = getDatabase();
  const task = db.prepare('SELECT process_code,production_batch_id,runtime_mode,data_origin FROM analysis_tasks WHERE id=?')
    .get(taskId) as { process_code: string|null; production_batch_id:string|null; runtime_mode:string|null; data_origin:string|null }|undefined;
  if (!task?.process_code || !task.production_batch_id) return skip('BATCH_NOT_BOUND');
  if (task.runtime_mode !== 'PRODUCTION' || ['SYNTHETIC_DEMO','V65_SYNTHETIC_DEMO','SIMULATED','SANDBOX','DEMO'].includes(task.data_origin || '')) return skip('NON_FORMAL_TASK');
  const pc = task.process_code, batch = task.production_batch_id;
  const derived = deriveCurrentGraphBalance(pc, db);
  if (!derived.definition) return skip('NO_USABLE_TOPOLOGY', derived.fingerprint);
  const def = derived.definition;
  const window = resolveTaskEvidenceWindow(taskId, db);
  if (!window.start || !window.end || window.derived || Date.parse(window.start) >= Date.parse(window.end)) return skip('FROZEN_WINDOW_REQUIRED');
  const row = db.prepare(`SELECT s.id,s.evidence_json,s.snapshot_sha256 FROM production_evidence_snapshots s
    JOIN artifact_versions a ON a.artifact_uid=s.artifact_uid AND a.kind='EVIDENCE_SNAPSHOT' AND a.status='ACTIVE'
      AND a.business_ref='production_evidence_snapshots:'||s.id AND a.content_sha256=s.snapshot_sha256
    WHERE s.task_id=? AND s.process_code=? AND s.batch_id=? AND s.snapshot_contract_version=2
      AND s.derivation_source='SERVER_DB_FACTS' AND s.snapshot_status='VALID' AND s.superseded_by_snapshot_id IS NULL
      AND s.recommendation_id IS NULL AND s.evidence_window_start=? AND s.evidence_window_end=? LIMIT 2`)
    .all(taskId, pc, batch, window.start, window.end) as Array<{id:string;evidence_json:string;snapshot_sha256:string}>;
  if (row.length !== 1) return skip('CURRENT_BATCH_SNAPSHOT_REQUIRED');
  const content = JSON.parse(row[0].evidence_json) as ProductionEvidenceSnapshotContentV2;
  if (content.contract !== 'production_evidence_snapshot.v2' || hashCanonicalSnapshotContentV2(content) !== row[0].snapshot_sha256
    || content.task_id !== taskId || content.process_code !== pc || content.production_batch_id !== batch
    || content.evidence_window.start !== window.start || content.evidence_window.end !== window.end) return skip('SNAPSHOT_MISMATCH');
  const facts = collectAuthoritativeSnapshotFactsV2(db, { task_id: taskId, batch_id: batch, evidence_window: content.evidence_window });
  if (!facts.ok || contentSha256(facts.value.facts.slice().sort((a,b)=>a.field_code < b.field_code ? -1 : a.field_code > b.field_code ? 1 : 0)) !== contentSha256(content.facts)) return skip('CURRENT_LINEAGE_REQUIRED');
  const a = content.anchors;
  const anchors = validateExplicitAnchorsV2(db, pc, { graph:a.graph.artifact_uid, field_semantics:a.field_semantics.artifact_uid, units:a.units.artifact_uid, constraints:a.constraints.artifact_uid });
  if (!anchors.ok || contentSha256(anchors.anchors) !== contentSha256(a)) return skip('ANCHORS_CHANGED');
  // Batch-generated tasks can retain the legacy task-row default. In that case an
  // actual imported source receipt for each field is mandatory, not a guessed origin.
  const sourceReceipt = db.prepare(`SELECT b.file_sha256 FROM data_usage_links u
      JOIN data_lineage_records l ON l.id=u.lineage_id AND l.entity_type='import_batch'
      JOIN historian_import_batches b ON CAST(b.batch_id AS TEXT)=l.entity_id
      WHERE u.consumer_type='task' AND u.consumer_id=? AND u.purpose='production_batch_task_context'
        AND l.field_code=? AND b.process_code=? AND b.data_origin='IMPORTED'`);
  const y: number[] = [], sigma: number[] = [], measured: boolean[] = [], labels: string[] = [];
  let defaultPrecision = false;
  for (const v of def.variables) {
    labels.push(v.term_id);
    if (!v.field_code) { y.push(0); sigma.push(1); measured.push(false); continue; }
    if (!isEngineAdmittedOrigin(task.data_origin) && !(sourceReceipt.all(String(taskId),v.field_code,pc) as Array<{file_sha256:string}>)
      .some(receipt=>/^[a-f0-9]{64}$/i.test(receipt.file_sha256))) return skip('NON_FORMAL_SOURCE',v.term_id);
    const fact = content.facts.find(f => f.field_code === v.field_code);
    if (!fact || typeof fact.value !== 'number' || !Number.isFinite(fact.value) || !fact.lineage_id || !fact.unit
      || !['APPROVED','VERIFIED'].includes(fact.verification_status)) return skip('MISSING_MEASUREMENT', v.term_id);
    const qty = industrialQuantityService.fromField(v.field_code, fact.value, fact.unit, db);
    if (qty.baseUnit !== v.base_unit || !Number.isFinite(qty.value)) return skip('UNIT_MISMATCH', v.term_id);
    let precision = v.precision_abs;
    if (!(precision != null && Number.isFinite(precision) && precision > 0)) {
      if (v.default_precision_relative == null || !Number.isFinite(v.default_precision_relative)
        || v.default_precision_relative <= 0 || v.default_precision_relative > 1) return skip('PRECISION_UNKNOWN', v.term_id);
      precision = Math.abs(qty.value) * v.default_precision_relative; defaultPrecision = true;
    }
    if (!Number.isFinite(precision) || precision <= 0) return skip('PRECISION_UNKNOWN', v.term_id);
    y.push(qty.value); sigma.push(precision / Math.sqrt(3)); measured.push(true);
  }
  const constraints = def.equations.map(eq => def.variables.map(v => eq.terms.reduce((sum,t) => sum + (t.term_id === v.term_id ? t.coefficient : 0), 0)));
  const scope = {taskId,processCode:pc,batchId:batch,windowStart:window.start,windowEnd:window.end,snapshotHash:row[0].snapshot_sha256};
  const receiptHash = contentSha256({ contract:'graph_balance_inputs.v1', scope, graphHash:derived.fingerprint, y, sigma, measured, constraints });
  return { ok:true, fingerprint:receiptHash, value:{...scope,definition:def,graphHash:derived.fingerprint,y,sigma,measured,labels,defaultPrecision,constraints,receiptHash} };
}
