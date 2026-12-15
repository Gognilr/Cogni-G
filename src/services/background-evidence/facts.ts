import { bindExistingBalance } from './bound-balance';
import { getDatabase } from '../../main/database';
import { canProjectTaskName, listAccessibleProductionBatchIds } from '../../main/entity-access-guard';
import { getCurrentUser, getIsAuthenticated, type CurrentUser } from '../../main/ipc-context';
import type { TaskDetail } from '../../shared/types';
import type { ConstraintSet } from '../../shared/contracts/constraint-set';
import { contentSha256 } from '../../shared/contracts/canonical-hash';
import { classifyWindowFeatureKey } from '../../shared/ml/window-feature-schema';
import { computeGraphRevisionContent, computeFieldSemanticSetContent } from '../artifact-version-service';
import { productionBatchAccessService } from '../production-batch-access-service';
import { graphBalanceRuntime } from '../graph-balance-runtime';
import { mlEngineRunRepository } from '../../repositories/ml-engine-run-repository';
import { constraintCompilerService } from '../constraint-compiler-service';
import { licenseService } from '../license-service';
import { isEngineAdmittedOrigin } from '../ml-engine-contract';
import { buildFeatureContext } from '../ml-task-feature-context';
import { qualifiedLocalModel } from '../ml-model-eligibility';
import { resolveTaskEvidenceWindow } from '../task-evidence-window';
import { finite, isWeighted, pin, type Kind, type Numbers, type Pin } from './contracts';

type Field = { field_code:string; field_name:string; field_category:string; unit:string|null; precision_abs:number|null;
  safe_range_min:number|null; safe_range_max:number|null };
export type Sample = { batch_id:string; task_id:number; features:Numbers; labels:Numbers };
type Edge = {parent:string;child:string;p_value:number;sample_count:number};
export type Facts = {
  pc:string; actor:number; graph:string; batch:string|null; windowEnd:string|null; model:Pin|null; fields:Field[];
  physical:{features:string[];total:number;tolerance:0}[];
  inputs:Numbers; measured:Numbers; targets:string[]; desired:Numbers; set:ConstraintSet|null; rows:Sample[];
  symptoms:string[]; edges:Edge[]; accumulating:boolean;
};
type Unavailable = {reason:string};
export function available(kind: Kind) {
  if (graphBalanceRuntime() !== 'ENABLED') return false;
  try {
    if (isWeighted(kind) || kind === 'similar_batches') licenseService.requireFeature('ml.train');
    if (kind === 'sampling_gap') licenseService.requireFeature('active.sampling');
    if (kind === 'root_cause') licenseService.requireFeature('causal.dag');
    return true;
  } catch { return false; }
}

export function actorFor(id:number): CurrentUser|null {
  const user=getCurrentUser();
  if (!user || !getIsAuthenticated() || !Number.isSafeInteger(user.id) || user.id<=0) return null;
  const live = getDatabase().prepare("SELECT 1 FROM users WHERE id=? AND username=? AND role=? AND account_kind='human' AND is_active=1")
    .get(user.id,user.username,user.role);
  // The originating IPC checks the requested operation. Never generate a new admin-bypass
  // audit or touch someone else's task merely to populate a preview or a dashboard line.
  if (!live || !canProjectTaskName(user,id)) return null;
  const t=getDatabase().prepare('SELECT process_code FROM analysis_tasks WHERE id=?').get(id) as {process_code:string}|undefined;
  if (!t?.process_code||!productionBatchAccessService.filterProcesses(user,[t]).length) return null;
  return user;
}

export function graphFingerprint(pc:string) {
  const db=getDatabase();
  return contentSha256({graph:computeGraphRevisionContent(db,pc),fields:computeFieldSemanticSetContent(db,pc)});
}

export function processFields(pc:string):Field[] {
  return getDatabase().prepare(`SELECT DISTINCT d.field_code,d.field_name,d.field_category,d.unit,
    d.precision_abs,d.safe_range_min,d.safe_range_max FROM field_dictionary d
    JOIN cp_graph_nodes n ON (n.linked_field_code=d.field_code OR EXISTS (
      SELECT 1 FROM cp_graph_node_metrics m WHERE m.field_code=d.field_code AND m.node_id=n.node_id))
    WHERE n.process_code=? AND n.is_active=1 AND (d.process_code=? OR d.process_code IS NULL)
      AND d.mapping_status='APPROVED' AND d.data_origin NOT IN ('SYNTHETIC_DEMO','V65_SYNTHETIC_DEMO','SIMULATED','SANDBOX','DEMO') ORDER BY d.field_code`).all(pc,pc) as Field[];
}

// One row per independent, earlier confirmed batch, never one "latest" value per column.
// Read task rows only after both the batch and task are in scope. The upper bound excludes
// future outcomes even when re-opening an old analysis.
export function history(pc:string, fields:Field[], actor?:CurrentUser, end?:string|null, exclude?:string|null):Sample[] {
  if (actor && (!end || !finite(Date.parse(end)))) return [];
  const db=getDatabase();
  const allowed = actor ? new Set(listAccessibleProductionBatchIds(actor,pc)) : null;
  const candidates = db.prepare(`SELECT t.id AS task_id, b.id AS batch_id FROM analysis_tasks t
    JOIN production_batches b ON b.process_code=t.process_code AND b.id=t.production_batch_id
    WHERE t.process_code=? AND t.task_status='archived' AND coalesce(t.is_archived,0)=0
      AND t.runtime_mode='PRODUCTION' AND t.data_origin IN ('IMPORTED','REAL_PRODUCTION')
      AND t.task_type<>'scale_up_deduction' AND t.task_source<>'system_demo_seed'
      AND b.data_origin IN ('IMPORTED','REAL_PRODUCTION') AND b.status='confirmed' AND b.data_quality_grade IN ('A','B')
      AND b.end_time IS NOT NULL AND julianday(b.end_time) IS NOT NULL
      AND (? IS NULL OR julianday(b.end_time)<julianday(?))
    ORDER BY julianday(b.end_time) DESC, t.id DESC LIMIT 500`).all(pc,end??null,end??null) as {task_id:number;batch_id:string}[];
  const read=db.prepare(`SELECT field_code,actual_value AS value,unit,0 AS label FROM task_process_metric_values WHERE task_id=?
    UNION ALL SELECT field_code,actual_value_number AS value,unit,1 AS label FROM task_product_result_values WHERE task_id=?`);
  const dict=new Map(fields.map(f=>[f.field_code,f])), seen=new Set<string>(), out:Sample[]=[];
  for (const {task_id,batch_id} of candidates) {
    if (!batch_id || exclude===batch_id || seen.has(batch_id) || (allowed&&!allowed.has(batch_id))
        || (actor&&!canProjectTaskName(actor,task_id))) continue;
    const features:Numbers=Object.create(null), labels:Numbers=Object.create(null);
    const source=read.all(task_id,task_id) as {field_code:string;value:number|null;unit:string|null;label:number}[];
    let invalid=false;
    for (const r of source) {
      const f=dict.get(r.field_code);
      if (!f || f.field_category!==(r.label?'product':'process') || !finite(r.value) || f.unit!==r.unit) continue;
      const dest=r.label?labels:features;
      if (Object.hasOwn(dest,r.field_code)) { invalid=true;break; }
      dest[r.field_code]=r.value;
    }
    if (!invalid && Object.keys(features).length) {
      out.push({task_id,batch_id,features,labels}); seen.add(batch_id);
    }
  }
  return out;
}

function trainingColumns(pc:string, model:Pin) {
  const row=getDatabase().prepare(`SELECT j.training_config_json FROM ml_model_registry r
    JOIN model_training_runs j ON j.id=r.training_run_evidence_id AND j.process_code=r.process_code AND j.training_run_id=r.training_run_id
    WHERE r.id=? AND r.process_code=? AND r.training_run_id=? AND r.evidence_sha256=? AND j.lineage_status='active'`)
    .get(model.registry,pc,model.run,model.evidence) as {training_config_json:string}|undefined;
  if (!row) return null;
  const raw=JSON.parse(row.training_config_json);
  const valid=(s:unknown):s is string[] => Array.isArray(s)&&s.length>0&&new Set(s).size===s.length
    &&s.every(v=>typeof v==='string'&&v&&v.trim()===v);
  const features:unknown=raw.feature_field_codes, targets:unknown=raw.target_field_codes;
  return valid(features)&&valid(targets)?{features,targets}:null;
}

function taskSource(detail:TaskDetail, pc:string) {
  const t=detail.task;
  if (t.runtime_mode!=='PRODUCTION' || t.is_archived || t.task_type==='scale_up_deduction' || t.task_source==='system_demo_seed') return false;
  if (isEngineAdmittedOrigin(t.data_origin)) return true;
  // A batch-generated task can still have a legacy task origin. Require real, bound
  // imported data instead of granting a blanket exception for a batch identifier.
  if (!t.production_batch_id || !['LEGACY_EXISTING',null,undefined].includes(t.data_origin)
      || t.value_evidence_basis?.basis!=='batch_confirmed') return false;
  const read=getDatabase().prepare(`SELECT b.file_sha256 FROM data_usage_links u
    JOIN data_lineage_records l ON l.id=u.lineage_id AND l.entity_type='import_batch'
    JOIN historian_import_batches b ON CAST(b.batch_id AS TEXT)=l.entity_id
    WHERE u.consumer_type='task' AND u.consumer_id=? AND u.purpose='production_batch_task_context'
      AND l.field_code=? AND b.process_code=? AND b.data_origin='IMPORTED'`);
  const rows=detail.process_metric_values.filter(r=>finite(r.actual_value));
  return rows.length>0 && rows.every(r=>(read.all(String(t.id),r.field_code,pc) as {file_sha256:string}[])
    .some(v=>/^[a-f0-9]{64}$/i.test(v.file_sha256)));
}

export function collect(kind:Kind,d:TaskDetail, shared=new Map<string,unknown>()):Facts|Unavailable {
  const t=d.task, pc=t.process_code;
  if (!pc || pc.trim()!==pc || !available(kind)) return {reason:'FORMAL_CONTEXT_UNAVAILABLE'};
  const actor=actorFor(t.id);
  if (!actor || !taskSource(d,pc)) return {reason:'TASK_CONTEXT_UNAVAILABLE'};
  const db=getDatabase(), batch=t.production_batch_id??null;
  if(batch && (!listAccessibleProductionBatchIds(actor,pc).includes(batch)
    || !db.prepare("SELECT 1 FROM production_batches WHERE id=? AND process_code=? AND status='confirmed' AND data_origin NOT IN ('SYNTHETIC_DEMO','V65_SYNTHETIC_DEMO','SIMULATED','SANDBOX','DEMO')").get(batch,pc))) return {reason:'BATCH_NOT_AVAILABLE'};
  function once<T>(k:string, get:()=>T):T {
    if (!shared.has(k)) shared.set(k,get());
    return shared.get(k) as T;
  }
  const model = isWeighted(kind)?once('bge:model',()=>pin(qualifiedLocalModel(pc),pc)):null;
  if (isWeighted(kind)&&!model) return {reason:'NO_QUALIFIED_MODEL'};
  const fields=once('bge:fields',()=>processFields(pc));
  if (!fields.length) return {reason:'NO_APPROVED_GRAPH'};
  const dict=new Map(fields.map(f=>[f.field_code,f])), measured:Numbers=Object.create(null), desired:Numbers=Object.create(null);
  const symptoms:string[]=[];
  for (const r of d.process_metric_values) {
    const f=dict.get(r.field_code);
    if (!f||f.field_category!=='process'||!finite(r.actual_value)) continue;
    if (f.unit!==r.unit||Object.hasOwn(measured,r.field_code)||r.task_id!==t.id) return {reason:'FIELD_CONFLICT'};
    measured[r.field_code]=r.actual_value;
    if ((finite(f.safe_range_min)&&r.actual_value<f.safe_range_min)||(finite(f.safe_range_max)&&r.actual_value>f.safe_range_max)
        || (finite(r.exceed_duration_minutes)&&r.exceed_duration_minutes>0)) symptoms.push(r.field_code);
  }
  const targets:string[]=[];
  for (const r of d.product_result_values) {
    const f=dict.get(r.field_code);
    if (!f||f.field_category!=='product') continue;
    if(f.unit!==r.unit||targets.includes(r.field_code)||r.task_id!==t.id) return {reason:'TARGET_CONFLICT'};
    targets.push(r.field_code);
    if (finite(r.target_value_number)) desired[r.field_code]=r.target_value_number;
    const actual=r.actual_value_number??r.current_value_number;
    if (finite(actual)&&((finite(f.safe_range_min)&&actual<f.safe_range_min)||(finite(f.safe_range_max)&&actual>f.safe_range_max))) symptoms.push(r.field_code);
  }
  if (!Object.keys(measured).length) return {reason:'NO_MEASURED_FIELDS'};
  if (!isWeighted(kind) && t.task_type!=='review_diagnosis' && !symptoms.length) return {reason:'NOT_APPLICABLE'};
  if (kind==='reverse_range' && (!['target_achievement','raw_material_reverse','process_reverse'].includes(t.task_type)
      || !Object.keys(desired).length)) return {reason:'NO_EXPLICIT_TARGET'};
  if (kind==='similar_batches'&&!batch) return {reason:'BATCH_NOT_BOUND'};
  let set:ConstraintSet|null=null, inputs:Numbers=Object.create(null);
  let physical:Facts['physical']=[];
  if (model) {
    const columns=once('bge:columns',()=>trainingColumns(pc,model));
    const local=once('bge:local',()=>buildFeatureContext(db,t.id));
    if (!columns || !local || local.process_code!==pc || columns.features.some(c=>!finite(local.features[c])))
      return {reason:'FEATURE_CONTRACT_INCOMPLETE'};
    inputs=Object.fromEntries(columns.features.map(k=>[k,local.features[k]]));
    const supported=targets.filter(k=>columns.targets.includes(k));
    if (!supported.length || (kind==='reverse_range'&&Object.keys(desired).some(k=>!supported.includes(k)))) return {reason:'TARGET_NOT_TRAINED'};
    targets.splice(0,targets.length,...supported);
    set=constraintCompilerService.compileForProcess(pc,{taskId:t.id,
      operation:kind==='reverse_range'?'REVERSE':kind==='sampling_gap'?'GPBO':'WHAT_IF'},db);
    if (set.status==='BLOCKED'||set.failure_codes.length||!set.mv_whitelist.length
      ||set.mv_whitelist.some(c=>classifyWindowFeatureKey(c).entryId!=='window.mean'||!finite(measured[c])
        || inputs[c]!==measured[c] || set!.current_values[c]!==measured[c])) return {reason:'UNSUPPORTED_CONTROL_BOUNDARIES'};
    const bound=bindExistingBalance(set,t.id,measured,new Map(fields.map(r=>[r.field_code,r.unit])));
    if(!bound) return {reason:'BALANCE_CONSTRAINT_NOT_PROVEN'};
    set=bound.set; physical=bound.physical;
  }
  const windowEnd=resolveTaskEvidenceWindow(t.id,db).end;
  const rows=kind==='root_cause'||kind==='reverse_range'?[]:once('bge:history',()=>history(pc,fields,actor,windowEnd,batch));
  const edges=kind==='root_cause'?(db.prepare(`SELECT parent,child,p_value,sample_count FROM causal_edges e
     WHERE edge_type='inferred' AND sample_count>0 AND e.data_origin IN ('REAL_PRODUCTION','IMPORTED')
     AND EXISTS(SELECT 1 FROM field_dictionary WHERE field_code=e.parent AND process_code=?)
     AND EXISTS(SELECT 1 FROM field_dictionary WHERE field_code=e.child AND process_code=?)
     ORDER BY parent,child`).all(pc,pc) as Edge[]).filter(e=>
       dict.has(e.parent)&&dict.has(e.child)&&finite(e.p_value)&&e.p_value>=0&&e.p_value<=1):[];
  return {pc,batch,model,actor:actor.id,fields,graph:once('bge:graph',()=>graphFingerprint(pc)),windowEnd,
    measured,targets,desired,inputs,set,physical,rows,symptoms,edges,
    accumulating:kind==='sampling_gap'&&mlEngineRunRepository.getState(pc)?.state==='ACCUMULATING'};
}
