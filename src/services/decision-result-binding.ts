import { getDatabase } from '../main/database';
import { assertEntityAccess } from '../main/entity-access-guard';
import { getCurrentUser, getIsAuthenticated, getSessionEndSignal } from '../main/ipc-context';
import { recommendationRepository } from '../repositories/recommendation-repository';
import { contentSha256 } from '../shared/contracts/canonical-hash';
import { computeLocalComparison, currentComparisonScope, FOUR_POINT_VERSION,
  type Comparison, type Proposal } from './decision-local-comparison';
import { governanceService } from './governance-service';
import { productionActionAdmission } from './pinned-production-evidence';
import { runManifestService } from './run-manifest-service';
import { stableContentSha256 } from './workflow-service';

const BINDING = 'decision-result.v1';
type Source = 'online_local'|'online_cloud'|'hybrid'|'offline_import';
type Phase = 'restored'|'review'|'graph'|'offline';
type Scope = NonNullable<ReturnType<typeof currentComparisonScope>>;
type Ref = {recommendation_id:number; proposal_sha256:string; manifest_id:number|null; result_sha256:string|null};
type Binding = {contract:string; task_id:number; snapshot_id:string; source_mode:Source;
  phase:Phase; first_rule_status:string; second_rule_status:string; rows:Ref[]};

function fingerprint(r: Proposal) {
  // Exclude mutable expert outcomes and confidence recalculations. This is a match
  // key only, never a replacement for the row id from the actual INSERT.
  return contentSha256([r.recommendation_code,r.action_target_type,r.action_target_code,
    r.action_direction,r.unit,r.suggested_range_min,r.suggested_range_max,
    r.current_value_at_proposal,r.current_value_unit_at_proposal,r.current_value_source_table_at_proposal,
    r.source_model_name,r.source_provider_id,r.completion_truncated,r.block_reason,r.physics_check_passed]
    .map(v => v ?? null));
}
function input(scope: Scope, binding: Binding, ref: Ref) {
  return {...scope.identity, snapshot_id:binding.snapshot_id, phase:binding.phase, source_mode:binding.source_mode,
    first_rule_status:binding.first_rule_status,second_rule_status:binding.second_rule_status,
    recommendation_id:ref.recommendation_id, proposal_sha256:ref.proposal_sha256, result_sha256:ref.result_sha256};
}
function admitted(scope: Scope, id: number) {
  try {
    const pin = productionActionAdmission(getDatabase(),scope.identity.task_id,id,null);
    return pin?.snapshot_id === scope.identity.evidence_id && pin.snapshot_sha256 === scope.identity.evidence_sha256;
  } catch { return false; }
}

// One instance per analysis/provider/verified import. No shared task-keyed cache.
// Preparation is speculative and asynchronous. Only seal(), in the existing final
// transaction, can write. No results, values or targets enter completion_json.
export class DecisionResultBinding {
  private readonly ids: number[] = [];
  private readonly prepared = new Map<string,Comparison>();
  private readonly session = getSessionEndSignal();
  private readonly user = getCurrentUser();
  private readonly db = getDatabase();
  private readonly initial: Scope|null;
  constructor(private readonly taskId: number) {
    try { this.initial = currentComparisonScope(taskId); }
    catch { this.initial = null; }
  }
  readonly collect = (ids: readonly number[]): void => {
    if (!this.db.inTransaction || ids.some(id => !Number.isSafeInteger(id) || id <= 0)) throw new Error('DECISION_INSERT_REQUIRED');
    this.ids.push(...ids);
  };
  private actor() {
    const user = this.user;
    if (this.session.aborted || !getIsAuthenticated() || !user || user !== getCurrentUser() || this.db !== getDatabase())
      throw new Error('DECISION_SESSION_CHANGED');
    assertEntityAccess(user,'task',this.taskId,'execute');
    return {userId:user.id, name:user.display_name || user.username, role:user.role};
  }
  private liveScope() {
    if (!this.initial) return null;
    try {
      const actor = this.actor();
      const scope = currentComparisonScope(this.taskId);
      if (!scope || contentSha256(scope.identity) !== contentSha256(this.initial.identity)) return null;
      governanceService.assertAccess(actor,{action:'CREATE', resource_type:'DECISION_CANDIDATE',resource_id:'*',
        scope:governanceService.resolveResourceScope('PRODUCTION_BATCH',scope.identity.batch_id)});
      return scope;
    } catch { return null; }
  }

  async prepare(rows: Parameters<typeof recommendationRepository.saveRecommendations>[1]) {
    const scope = this.liveScope();
    if (!scope) return;
    const deadline = Date.now() + 10000;
    const guard = () => {
      if (Date.now() >= deadline || this.session.aborted || this.db !== getDatabase() ||
        this.user !== getCurrentUser() || !getIsAuthenticated() || !this.liveScope()) throw new Error('DECISION_PREVIEW_EXPIRED');
    };
    let preview: Proposal[];
    try { preview = recommendationRepository.previewRecommendations(this.taskId, rows); }
    catch { return; }
    for (const r of preview) {
      if (Date.now() >= deadline || this.session.aborted) return;
      try {
        const key = fingerprint(r);
        if (this.prepared.has(key)) continue;
        let timer: ReturnType<typeof setTimeout>|undefined;
        try {
          const result = await Promise.race([computeLocalComparison(scope,r,guard),
            new Promise<never>((_,reject) => { timer = setTimeout(() => reject(new Error('LOCAL_TIMEOUT')),Math.max(1,deadline-Date.now())); })]);
          guard();
          this.prepared.set(key,result);
        } finally { if (timer) clearTimeout(timer); }
      } catch { /* an incomplete four-point set is not a result */ }
    }
  }

  seal(snapshotId: string, completion: object|null, source: Source, phase: Phase, firstRule: string): string {
    const db = getDatabase();
    if (!db.inTransaction || db !== this.db || new Set(this.ids).size !== this.ids.length || !snapshotId)
      throw new Error('DECISION_TRANSACTION_REQUIRED');
    const binding: Binding = {contract:BINDING,task_id:this.taskId,snapshot_id:snapshotId,source_mode:source,
      phase,first_rule_status:firstRule,second_rule_status:this.ids.length ? 'passed' : 'not_applicable',rows:[]};
    const scope = this.prepared.size && (firstRule === 'passed' || firstRule === 'not_applicable') ? this.liveScope() : null;
    for (const id of this.ids) {
      const row = recommendationRepository.getRecommendationDetail(id);
      if (!row || row.task_id !== this.taskId) throw new Error('DECISION_INSERT_SCOPE_MISMATCH');
      const ref: Ref = {recommendation_id:id,proposal_sha256:fingerprint(row),manifest_id:null,result_sha256:null};
      binding.rows.push(ref);
      const comparison = this.prepared.get(ref.proposal_sha256);
      if (!scope || !comparison || !admitted(scope,id)) continue;
      const identity = scope.identity;
      ref.result_sha256 = contentSha256(comparison);
      const run = db.prepare('INSERT INTO whatif_runs (task_id,overrides_json,result_json) VALUES (?,?,?)')
        .run(this.taskId,'{}',JSON.stringify(comparison));
      const actor = this.actor();
      ref.manifest_id = runManifestService.createOn(db,{
        entityType:'whatif_snapshot',entityId:Number(run.lastInsertRowid),taskId:this.taskId,
        processCode:identity.process_code,modelVersion:identity.model_version,algorithmVersion:FOUR_POINT_VERSION,
        inputSnapshot:input(scope,binding,ref),settings:{source:comparison.source,read_only:true},
        evidenceSnapshotId:identity.evidence_id,evidenceSnapshotArtifactUid:identity.evidence_uid,
      });
      assertEntityAccess(this.user!,'run_manifest',ref.manifest_id,'execute');
      governanceService.assertResourceAccess(actor,{action:'CREATE',resource_type:'DECISION_CANDIDATE',resource_id:String(ref.manifest_id)});
    }
    return JSON.stringify({...completion,decision_binding:binding});
  }
}

// The page reads only already-sealed results. Old snapshots have no binding and
// cannot be silently upgraded by parsing raw model responses or matching names.
export function readLocalComparisons(taskId: number, authorize: (manifestId:number) => void) {
  const db = getDatabase();
  try {
    const scope = currentComparisonScope(taskId);
    if (!scope) return [];
    const i = scope.identity;
    const snapshots = db.prepare(`SELECT snapshot_id,completion_json FROM decision_snapshots
      WHERE task_id=? AND completion_json IS NOT NULL ORDER BY id DESC`).all(taskId) as
      {snapshot_id:string;completion_json:string}[];
    const stored = db.prepare(`SELECT m.input_snapshot_sha256,w.result_json FROM decision_run_manifests m
      JOIN whatif_runs w ON w.task_id=m.task_id AND w.id=m.entity_id
      WHERE m.id=? AND m.task_id=? AND m.entity_type='whatif_snapshot' AND m.algorithm_version=?
        AND m.evidence_snapshot_id=? AND m.evidence_snapshot_artifact_uid=? AND m.model_version=? AND m.graph_sha256=?`);
    const seen = new Set<number>();
    return snapshots.flatMap(snapshot => {
      const binding: Binding|undefined = JSON.parse(snapshot.completion_json)?.decision_binding;
      if (!binding || binding.contract !== BINDING || binding.snapshot_id !== snapshot.snapshot_id ||
          binding.task_id !== taskId || !Array.isArray(binding.rows) || binding.second_rule_status !== 'passed') return [];
      return binding.rows.flatMap(ref => {
        const id = ref.recommendation_id;
        if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id)) return [];
        seen.add(id);
        if (!ref.manifest_id || !Number.isSafeInteger(ref.manifest_id) || !ref.result_sha256) return [];
        try {
          authorize(ref.manifest_id);
          const rec = recommendationRepository.getRecommendationDetail(id);
          if (!rec || rec.task_id !== taskId || fingerprint(rec) !== ref.proposal_sha256 || !admitted(scope,id)) return [];
          const run = stored.get(ref.manifest_id,taskId,FOUR_POINT_VERSION,i.evidence_id,i.evidence_uid,
            i.model_version,i.graph_sha256) as {input_snapshot_sha256:string;result_json:string}|undefined;
          if (!run || run.input_snapshot_sha256 !== stableContentSha256(input(scope,binding,ref)) ||
              !runManifestService.getById(ref.manifest_id)?.snapshot?.integrity_ok) return [];
          const result: Comparison = JSON.parse(run.result_json);
          if (contentSha256(result) !== ref.result_sha256 || result.source !== 'SYSTEM_PREDICTED' ||
              result.field.field_code !== rec.action_target_code || result.points.length !== 4) return [];
          return [{task_id:taskId,process_code:i.process_code,batch_id:i.batch_id,snapshot_id:snapshot.snapshot_id,
            manifest_id:ref.manifest_id,recommendation_id:id,recommendation_code:rec.recommendation_code,
            model_version:i.model_version,result}];
        } catch { return []; }
      });
    });
  } catch { return []; }
}
