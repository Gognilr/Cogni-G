import { bindExistingBalance } from './bound-balance';
import { getDatabase } from '../../main/database';
import { getCurrentUser, getSessionEndSignal } from '../../main/ipc-context';
import { assertEntityAccess } from '../../main/entity-access-guard';
import { contentSha256 } from '../../shared/contracts/canonical-hash';
import { mlBridgeService } from '../ml-bridge-service';
import { predictionContextForTask } from '../ml-task-feature-context';
import { qualifiedLocalModel } from '../ml-model-eligibility';
import { constraintCompilerService } from '../constraint-compiler-service';
import { applyNestedOverrides } from '../whatif-predict-service';
import { diagnosisService } from '../diagnosis-service';
import { available, actorFor, collect, type Facts } from './facts';
import { finite, gainLevel, isWeighted, KINDS, pin, record, validReceipt,
  type Kind, type Gain, type Finding, type Numbers, type Pin, type Receipt, type Range } from './contracts';
import type { AnalysisEnrichmentService, EnrichmentProvider, EnrichmentResult, EnrichmentTask } from '../analysis-enrichment-service';

type Check = () => void;
const skip = (reasonCode:string):EnrichmentResult => ({status:'SKIPPED',reasonCode});
type Weighted = Facts & { model:Pin; set:NonNullable<Facts['set']> };

// Strict input DTO: no prior analysis, note, root-cause text, identifiers from an
// unrelated task, or results of another provider are fed back to the sidecar.
function layers(view:EnrichmentTask) {
  const { taskContextBuilder } = require('../task-context-builder') as typeof import('../task-context-builder');
  const raw=taskContextBuilder.build(view.detail,{omitBackgroundEvidence:true});
  return JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(raw)
    .filter(([key])=>/^layer[1-6]_/.test(key)||key==='cycle_context')))) as Record<string,unknown>;
}

function safePoint(f:Weighted, point:Numbers, predictedValues?:Numbers) {
  const check=constraintCompilerService.evaluateCandidate(f.set,point,{predictedValues});
  return check.passed && !check.undetermined_constraint_ids?.length;
}

function searchBox(f:Weighted, field:string): [number,number]|null {
  const b=f.set.adapters.what_if.bounds[field], x=f.measured[field];
  if (!b || !b.every(finite) || !finite(x)) return null;
  const limit=f.set.adapters.gpbo.max_step_change[field];
  const lo=finite(limit)?Math.max(b[0],x-limit):b[0], hi=finite(limit)?Math.min(b[1],x+limit):b[1];
  return lo<hi&&lo<=x&&x<=hi?[lo,hi]:null;
}

function span(f:Facts, field:string, label=false) {
  const values=f.rows.map(r=>(label?r.labels:r.features)[field]).filter(finite).sort((a,b)=>a-b);
  if (values.length<10) return null;
  const low=values[Math.ceil(values.length*0.1)-1], high=values[Math.ceil(values.length*0.9)-1];
  return high>low && finite(high-low)?{low,high,width:high-low}:null;
}

export function acceptedPrediction(out:Awaited<ReturnType<typeof mlBridgeService.predictEphemeral>>,
    run:string, targets:string[], allowWide=false) {
  if (!targets.length||out.served_training_run_id!==run || out.model_version!==run || out.blocked || out.abstained
      || out.ood_status!=='in_dist' || !(out.uncertainty_decision==='PREDICT'
        || (allowWide&&out.uncertainty_decision==='DEGRADED'))) return null;
  const obj:unknown=JSON.parse(out.prediction_json);
  if (!record(obj)||obj.source!=='xgboost'||obj.ood_status!=='in_dist'||obj.uncertainty_decision!==out.uncertainty_decision
    ||obj.abstained===true||obj.baseline_dominant===true||!Array.isArray(obj.predictions)) return null;
  const values:Numbers=Object.create(null), widths:Numbers=Object.create(null);
  for (const r of obj.predictions) {
    if (!record(r)||typeof r.field_code!=='string'||Object.hasOwn(values,r.field_code)||!finite(r.predicted_value)
      || r.abstained===true||r.uncertainty_decision==='ABSTAIN') return null;
    values[r.field_code]=r.predicted_value;
    if(finite(r.conf_lo)&&finite(r.conf_hi)&&r.conf_hi>r.conf_lo&&record(r.interval_calibration)
      && r.interval_calibration.calibrated===true && r.interval_calibration.status==='available') {
      widths[r.field_code]=r.conf_hi-r.conf_lo;
    }
  }
  return targets.every(t=>finite(values[t]))?{values,widths}:null;
}

async function predict(view:EnrichmentTask,f:Weighted,base:Record<string,unknown>,check:Check,point:Numbers={},allowWide=false) {
  const context_json=structuredClone(base);
  if (applyNestedOverrides(context_json,point,view.taskId).length) return null;
  for (const c of f.set.constraints) {
    if (c.kind!=='MASS_BALANCE') continue;
    const {evaluateExprAst}=require('../expression-ast') as typeof import('../expression-ast');
    if(c.metadata.graph_translation!=='EXACT_SUM_V1'
      ||!evaluateExprAst(c.expression as import('../expression-ast').ExprNode,{...f.measured,...point})) return null;
  }
  check();
  const out=await mlBridgeService.predictEphemeral({task_id:view.taskId,context_json},
    {processCode:f.pc,trainingRunId:f.model.run,confirm:check});
  check();
  const prediction=acceptedPrediction(out,f.model.run,f.targets,allowWide);
  return prediction&&safePoint(f,point,prediction.values)?prediction:null;
}

async function reverse(view:EnrichmentTask,f:Weighted,check:Check):Promise<Range[]> {
  const feature_bounds:Record<string,[number,number]>=Object.create(null);
  const mv=f.set.mv_whitelist;
  // The reverse adapter cannot translate arbitrary equations/units or controller
  // rules into SLSQP inequalities. Never approximate them by ignoring the rule.
  for (const c of f.set.constraints) {
    if (!c.hard || !['expression','monotonic','slope_abs_max'].includes(c.operator)) continue;
    if (c.scope.field_codes.length && !c.scope.field_codes.some(k=>mv.includes(k))) continue;
    if (c.kind==='MASS_BALANCE' && c.metadata.graph_translation==='EXACT_SUM_V1' && f.physical.length) continue;
    return [];
  }
  if (!safePoint(f,{})) return [];
  for (const c of mv) {
    const box=searchBox(f,c);
    if (!box) return [];
    feature_bounds[c]=box;
  }
  const prediction_context={...predictionContextForTask(getDatabase(),view.taskId,layers(view),f.pc),
    process_code:f.pc,task_id:view.taskId};
  check();
  const r=await mlBridgeService.reverseInfer({task_id:view.taskId,process_code:f.pc,training_run_id:f.model.run,
    prediction_context,mv_whitelist:mv,feature_bounds,current_values:f.inputs,target_values:f.desired,
    ...(f.physical.length?{physical_constraints:{mass_balance:f.physical}}:{}),
    fixed_features:Object.fromEntries(Object.entries(f.inputs).filter(([key])=>!mv.includes(key))),
    constraint_set_sha256:f.set.content_sha256,method:'differential_evolution'});
  check();
  if (r.contract!=='reverse_range.v1'||r.diagnostic_only!==false||r.served_training_run_id!==f.model.run
    ||r.process_code!==f.pc||r.task_id!==view.taskId||r.constraint_set_sha256!==f.set.content_sha256
    ||r.ok!==true||r.converged!==true||r.refinement_converged!==true||r.in_domain!==true||r.reached!==true
    ||!Array.isArray(r.reference_ranges)||r.reference_ranges.length>mv.length) return [];
  const seen = new Set<string>(), ranges:Range[]=[];
  const coupled:Numbers=Object.create(null);
  for (const {feature,lower,upper} of r.reference_ranges) {
    const box=feature_bounds[feature];
    if (!box||seen.has(feature)||!finite(lower)||!finite(upper)||lower>upper||lower<box[0]||upper>box[1]) return [];
    if(f.physical.length) {
      // Only one complete jointly verified point may represent a coupled solution.
      if (lower!==upper) return [];
      coupled[feature]=lower;
    } else if(!safePoint(f,{[feature]:lower})||!safePoint(f,{[feature]:upper})) return [];
    seen.add(feature); ranges.push({field:feature,low:lower,high:upper});
  }
  if(f.physical.length && (!safePoint(f,coupled)||f.physical.some(eq=>eq.features.reduce((n,k)=>n+(coupled[k]??f.measured[k]),0)!==eq.total))) return [];
  return ranges;
}

async function gains(view:EnrichmentTask,f:Weighted,check:Check):Promise<Gain[]> {
  const rows:Gain[]=[];
  const base=layers(view);
  const baseline=await predict(view,f,base,check);
  if(!baseline) return [];
  const cluster=await mlBridgeService.clusterInfoForTask(view.taskId,base,
    {processCode:f.pc,trainingRunId:f.model.run,confirm:check});
  check();
  for(const field of f.set.mv_whitelist) {
    const box=searchBox(f,field), x=f.measured[field], sx=span(f,field);
    if (!box||!sx) continue;
    const delta=Math.min((box[1]-box[0])*0.02,box[1]-x,x-box[0]);
    if (!finite(delta)||delta<=0||x+delta===x||x-delta===x) continue;
    const plus=await predict(view,f,base,check,{[field]:x+delta});
    if (!plus) continue;
    const minus=await predict(view,f,base,check,{[field]:x-delta});
    if (!minus) continue;
    for (const target of f.targets) {
      const sy=span(f,target,true);
      if (!sy) continue;
      const elasticity=(plus.values[target]-minus.values[target])/(2*delta)*(sx.width/sy.width);
      if (!finite(elasticity)||elasticity===0) continue;
      rows.push({field,target,...(cluster?{cluster}:{}),elasticity,direction:elasticity>0?'POSITIVE':'NEGATIVE',level:gainLevel(elasticity)});
    }
  }
  return rows.sort((a,b)=>Math.abs(b.elasticity)-Math.abs(a.elasticity)).slice(0,24);
}

async function gap(view:EnrichmentTask,f:Weighted,check:Check):Promise<Finding[]> {
  const baseline=await predict(view,f,layers(view),check,{},true);
  if (!baseline) return [];
  // A calibrated interval wider than the local historical central 80% is a
  // qualitative data-collection hint, never a change to model qualification.
  const target=f.targets.find(t=>{
    const stats=span(f,t,true);
    return stats&&finite(baseline.widths[t])&&baseline.widths[t]>stats.width;
  })??(f.accumulating?f.targets[0]:undefined);
  if (!target) return [];
  const uncertainty:Numbers=Object.create(null);
  for (const r of f.fields) if (finite(r.precision_abs)&&r.precision_abs>=0) uncertainty[r.field_code]=r.precision_abs;
  if (Object.keys(f.measured).some(c=>f.measured[c]!==f.set.current_values[c])) return [];
  const required=[...f.set.mv_whitelist,...f.set.adapters.gpbo.mechanism_constraints.flatMap(c=>c.fields)];
  if(required.some(k=>!finite(f.measured[k]))) return [];
  check();
  const r=await mlBridgeService.suggestSampling({task_id:view.taskId,process_code:f.pc,
    acquisition:'explore',target,top_k:3,uncertainty,measured:Object.keys(f.measured)},f.set,check);
  check();
  if (r.ok!==true||r.served_training_run_id!==f.model.run||r.process_code!==f.pc||r.task_id!==view.taskId||
      r.constraint_set_sha256!==f.set.content_sha256||r.target!==target||!r.suggestions?.length) return [];
  const out=new Map<string,Finding>();
  for (const item of r.suggestions) {
    if (!safePoint(f,item.combo)) continue;
    for (const [field,v] of Object.entries(item.combo)) {
      const stats=span(f,field), box=searchBox(f,field);
      if (!stats||!box||v<box[0]||v>box[1]||!finite(v)||!f.set.mv_whitelist.includes(field)) continue;
      if (v>stats.high||v<stats.low) {
        const band=v>stats.high?'HIGH':'LOW';
        out.set(field+':'+band,{field,band});
      }
    }
  }
  return [...out.values()].slice(0,8);
}

async function similar(f:Facts,check:Check):Promise<Finding[]> {
  if (!f.batch) return [];
  const keys=Object.keys(f.measured);
  const candidates=f.rows.filter(r=>keys.every(k=>finite(r.features[k]))).map(r=>({
    batch_id:r.batch_id,process_code:f.pc,features:Object.fromEntries(keys.map(k=>[k,r.features[k]])),
  }));
  if (!candidates.length) return [];
  check();
  const r=await mlBridgeService.similarBatches({process_code:f.pc,
    query:{process_code:f.pc,batch_id:f.batch,features:f.measured},candidates,top_k:5});
  check();
  if (!r.ok||r.available!==true||r.process_code!==f.pc||!Array.isArray(r.matches)||r.matches.length>5) return [];
  const ids=new Set(candidates.map(c=>c.batch_id)), matched=new Set<string>();
  for(const row of r.matches) {
    if(row.process_code!==f.pc||typeof row.batch_id!=='string'||!ids.has(row.batch_id)||matched.has(row.batch_id)||
       row.batch_id===f.batch||!finite(row.similarity)) return [];
    matched.add(row.batch_id);
  }
  return matched.size?[{count:matched.size}]:[];
}

function diagnose(f:Facts):Finding[] {
  if(!f.edges.length||!f.symptoms.length) return [];
  return diagnosisService.rankScopedSymptoms(f.symptoms,f.edges).slice(0,8)
    .flatMap(r=>r.paths.map(p=>({field:r.name,symptom:p.symptom,weak:r.weakEvidence}))).slice(0,24);
}

function provider(kind:Kind):EnrichmentProvider {
  return {
    kind, applicable:()=>true,
    retryTransient:true,
    dependencies:(detail,shared)=>contentSha256({schema:1,facts:collect(kind,detail,shared)}),
    readyCurrent:(detail,raw,version,input)=>{
      const pc=detail.task.process_code;
      if(!pc||!validReceipt(raw,kind)||raw.process!==pc||raw.task!==detail.task.id||raw.input!==input
          ||!available(kind)||!actorFor(raw.task)) return false;
      const active=isWeighted(kind)?pin(qualifiedLocalModel(pc),pc):null;
      return (!isWeighted(kind)||!!active)&&version===(active?.run??null)&&contentSha256(raw.model)===contentSha256(active);
    },
    compute:async view=>{
      const initial=isWeighted(kind)?pin(qualifiedLocalModel(view.processCode??''),view.processCode??''):null;
      if(isWeighted(kind)&&!initial) return skip('NO_QUALIFIED_MODEL');
      const owner=getCurrentUser(), session=getSessionEndSignal();
      const f=collect(kind,view.detail);
      if ('reason' in f) return skip(f.reason);
      const check=()=>{
        if (session.aborted||view.signal.aborted||!owner||getCurrentUser()!==owner||actorFor(view.taskId)?.id!==owner.id
            ||!available(kind)|| (isWeighted(kind)&&contentSha256(pin(qualifiedLocalModel(f.pc),f.pc))!==contentSha256(initial)))
          throw new Error('EVIDENCE_SCOPE_CHANGED');
        if(f.set && f.set.constraints.some(c=>c.kind==='MASS_BALANCE')) {
          const live=constraintCompilerService.compileForProcess(f.pc,{taskId:view.taskId,operation:f.set.operation},getDatabase());
          const checked=bindExistingBalance(live,view.taskId,f.measured,new Map(f.fields.map(r=>[r.field_code,r.unit])));
          if (!checked || checked.set.content_sha256!==f.set.content_sha256)
            throw new Error('BALANCE_RECEIPT_CHANGED');
        }
      };
      check();
      assertEntityAccess(owner!,'task',view.taskId,'execute');
      if (f.batch) assertEntityAccess(owner!,'production_batch',f.batch,'read');
      let rows:Finding[];
      if(kind==='root_cause') rows=diagnose(f);
      else if(kind==='similar_batches') rows=await similar(f,check);
      else {
        if(!f.model||!f.set) return skip('NO_QUALIFIED_MODEL');
        const weighted={...f,model:f.model,set:f.set};
        rows=kind==='reverse_range'?await reverse(view,weighted,check)
          :kind==='local_gain'?await gains(view,weighted,check):await gap(view,weighted,check);
      }
      check();
      if (!rows.length) return skip('NO_USABLE_EVIDENCE');
      const receipt:Receipt={contract:'background_analysis.v1',kind,task:view.taskId,process:f.pc,
        input:view.inputSha256,model:f.model,rows};
      return {status:'READY',payload:receipt,modelVersionId:f.model?.run??null};
    },
  };
}

export function registerBackgroundProviders(service:AnalysisEnrichmentService): void {
  for (const kind of KINDS) service.registerProvider(provider(kind));
}
