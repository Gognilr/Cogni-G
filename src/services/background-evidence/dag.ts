/** The manual diagnostics endpoint never writes or authorizes this proof. */
import { getDatabase } from '../../main/database';
import { settingsRepository } from '../../repositories/settings-repository';
import { contentSha256 } from '../../shared/contracts/canonical-hash';
import { mlBridgeService } from '../ml-bridge-service';
import { qualifiedLocalModel } from '../ml-model-eligibility';
import { mlReadinessService } from '../ml-readiness-service';
import { actorFor, available, graphFingerprint, history, processFields } from './facts';
import { finite, pin, record } from './contracts';

const key = (pc:string)=>'dag_cached_topology:'+pc;
type Edge = { from:string; to:string; strength:number; direction:'causal' };
type Dag = { contract:'process_dag.v1'; process:string; source:string; n_samples:number; edges:Edge[] };
const pending = new Map<string,string>();

function inputs(pc:string) {
  if (!pc || pc!==pc.trim() || !available('root_cause') || !available('local_gain')) return null;
  const model=pin(qualifiedLocalModel(pc),pc);
  if (!model) return null;
  const readiness=mlReadinessService.get({process_code:pc,model_registry_id:model.registry,capability:'dag'});
  if (!readiness.production_ready || !readiness.evidence_snapshot_id || readiness.effective_sample_count<200) return null;
  const fields=processFields(pc), rows=history(pc,fields);
  if (rows.length<200) return null;
  const value=(i:number,c:string)=>rows[i].features[c]??rows[i].labels[c];
  const cols=fields.map(f=>f.field_code).filter(c=>{
    const values=rows.map((_,i)=>value(i,c));
    return values.every(finite)&&new Set(values).size>=3;
  }).slice(0,30);
  if (cols.length<2) return null;
  const payload={col_names:cols,data:rows.map((_,i)=>cols.map(c=>value(i,c)))};
  const source=contentSha256({pc,model,graph:graphFingerprint(pc),gate:readiness.evidence_snapshot_id,
    payload,cohort:rows.map(r=>[r.batch_id,r.task_id])});
  return {payload,source};
}

function directed(value:unknown,cols:string[]):Edge[] {
  if (!Array.isArray(value)||value.length>cols.length*(cols.length-1)) return [];
  const out:Edge[]=[], seen=new Set<string>();
  for (const e of value) {
    if(!record(e)||typeof e.from!=='string'||typeof e.to!=='string'||e.from===e.to
        ||!cols.includes(e.from)||!cols.includes(e.to)||!finite(e.strength)||e.strength<0||e.strength>1) return [];
    if(e.direction==='undetermined') continue;
    const pair=JSON.stringify([e.from,e.to].sort());
    if(e.direction!=='causal'||seen.has(pair)) return [];
    seen.add(pair);
    out.push({from:e.from,to:e.to,strength:e.strength,direction:'causal'});
  }
  return out;
}

function current(pc:string,f:NonNullable<ReturnType<typeof inputs>>):Dag|null {
  const cached=settingsRepository.get(key(pc));
  if(!cached) return null;
  let row:unknown;
  try { row=JSON.parse(cached); } catch { return null; }
  if(!record(row)||row.contract!=='process_dag.v1'||row.process!==pc||row.source!==f.source||
      row.n_samples!==f.payload.data.length) return null;
  const edges=directed(row.edges,f.payload.col_names);
  if(!edges.length||row.digest!==contentSha256({source:f.source,edges})) return null;
  return {contract:'process_dag.v1',process:pc,source:f.source,n_samples:f.payload.data.length,edges};
}

// Preview, direct export and historical views only read. Neither a global legacy
// row nor a manual result (including the same field names) establishes provenance.
export function readProcessDag(pc:string|null,taskId?:number):Dag|null {
  try {
    if(!pc||!taskId||!actorFor(taskId)||!settingsRepository.get(key(pc))) return null;
    const eligible=getDatabase().prepare(`SELECT 1 FROM analysis_tasks WHERE id=? AND process_code=?
      AND runtime_mode='PRODUCTION' AND data_origin IN ('IMPORTED','REAL_PRODUCTION') AND is_archived=0`).get(taskId,pc);
    if(!eligible) return null;
    const f=inputs(pc);
    return f?current(pc,f):null;
  } catch { return null; }
}

// Runs only in the existing data-engine cycle. Invalidate before dispatch;
// a late response can never repopulate a retired model's entry.
export function refreshProcessDag(pc:string):void {
  try {
    if(!pc||pc.trim()!==pc||!available('root_cause')) return;
    const f=inputs(pc);
    if(f&&current(pc,f)) return;
    if(settingsRepository.get(key(pc))) settingsRepository.delete(key(pc));
    if(!f) { pending.delete(pc); return; }
    if(pending.get(pc)===f.source) return;
    pending.set(pc,f.source);
    void mlBridgeService.dagAnalysis(f.payload).then(r=>{
      if(!r.ok||r.n_samples!==f.payload.data.length||pending.get(pc)!==f.source||inputs(pc)?.source!==f.source) return;
      const edges=directed(r.edges,f.payload.col_names);
      if(!edges.length) return;
      const row:Dag={contract:'process_dag.v1',process:pc,source:f.source,n_samples:r.n_samples,edges};
      settingsRepository.set(key(pc),JSON.stringify({...row,digest:contentSha256({source:f.source,edges})}));
    }).catch(()=>undefined).finally(()=>{ if(pending.get(pc)===f.source) pending.delete(pc); });
  } catch { /* No valid receipt: remain unavailable, never block the training lifecycle. */ }
}
