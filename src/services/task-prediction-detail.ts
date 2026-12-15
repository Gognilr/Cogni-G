import type Database from 'better-sqlite3';

import { contentSha256 } from '../shared/contracts/canonical-hash';
import { readTaskFeedback } from './task-feedback-evidence';

type Row = Record<string, unknown>;
type State = 'absent'|'unverified'|'obsolete'|'abstained';
const blank=(task_id:number,state:State)=>({schema:'task_prediction_detail.v1' as const,task_id,state});
const obj=(x:unknown):Row|null=>x!==null&&typeof x==='object'&&!Array.isArray(x)?x as Row:null;
function json(x:unknown):unknown {try{return typeof x==='string'?JSON.parse(x):null;}catch{return null;}}
const number=(x:unknown):number|null=>typeof x==='number'&&Number.isFinite(x)?x:null;
const token=(x:unknown):string|null=>typeof x==='string'&&x.trim()&&x.length<=160?x.trim():null;
function interval(lo:unknown,hi:unknown):[number,number]|null {
  const a=number(lo),b=number(hi);return a!==null&&b!==null&&a<=b?[a,b]:null;
}
function attribution(g:Row|null){
  if(!g||!Array.isArray(g.top_features))return {kind:'unknown',features:[]};
  const permutation=g.method==='permutation_importance_not_local_attribution';
  // The actual compose_attribution contract has signed per-feature values and a finite absolute total.
  // Never interpret a target-level total, global permutation score or old formula estimate as a signed explanation.
  const signed=(g.method===undefined||g.method==='tree_shap')&&number(g.base_value)!==null&&number(g.shap_value)!==null&&
    number(g.abs_shap_total)!==null&&Number(g.abs_shap_total)>=0;
  if(!permutation&&!signed)return {kind:'unknown',features:[]};
  const seen=new Set<string>(),features:Array<{code:string;contribution:number;observed:number|null}>=[];
  for(const item of g.top_features){const r=obj(item),code=r&&token(r.feature),value=r&&number(r.contribution);
    if(!r||!code||value===null||seen.has(code))return {kind:'unknown',features:[]};seen.add(code);
    features.push({code,contribution:value,observed:number(r.feature_value)});
  }
  features.sort((a,b)=>Math.abs(b.contribution)-Math.abs(a.contribution)||a.code.localeCompare(b.code));
  return {kind:features.length?(permutation?'permutation':'local_shap'):'unknown',features:features.slice(0,10)};
}

/** Read-only view for the authorized task detail. The paired timestamp is the SAME value written in the
 * SQLite transaction (J53), not a nearest-time search. A cache row is not a decision-run endorsement. */
function readTaskRecord(db:Database.Database, taskId:number){
  if(!Number.isSafeInteger(taskId)||taskId<=0)throw new Error('TASK_ID_INVALID');
  return db.transaction(()=>{
    const task=db.prepare('SELECT id,process_code,data_origin,production_batch_id FROM analysis_tasks WHERE id=?').get(taskId) as Row|undefined;
    if(!task)throw new Error('TASK_NOT_AVAILABLE');
    const p=db.prepare('SELECT id,computed_at,model_version,prediction_json,shap_json,anomaly_flags_json FROM ml_prediction_results WHERE task_id=?').get(taskId) as Row|undefined;
    if(!p)return blank(taskId,'absent');
    const result=obj(json(p.prediction_json));
    // Do not infer a trained model (or an analysis result) from missing/malformed old receipts.
    if(!result)return blank(taskId,'unverified');
    if(result.abstained===true||result.uncertainty_decision==='ABSTAIN'||['no_model','formula','blocked'].includes(String(result.source)))return blank(taskId,'abstained');
    // 没有逐目标拒答展示契约时整份回执保守拒答。不可把一个被拒答的数值展示成有效预测。
    if(Array.isArray(result.predictions)&&result.predictions.some(v=>{
      const row=obj(v);return row?.abstained===true||row?.uncertainty_decision==='ABSTAIN';
    }))return blank(taskId,'abstained');
    const pc=token(task.process_code),run=token(p.model_version),at=token(p.computed_at),origin=token(task.data_origin);
    if(result.source!=='xgboost'||!pc||!run||!at||!Number.isFinite(Date.parse(at))||!origin||!['IMPORTED','REAL_PRODUCTION'].includes(origin)||!Array.isArray(result.predictions)||!result.predictions.length)return blank(taskId,'unverified');
    // Equal second is ambiguous for historical CURRENT_TIMESTAMP transitions. Do not mark the old evidence current.
    if(db.prepare(`SELECT 1 FROM workflow_action_logs WHERE entity_type='task' AND entity_id=? AND from_status='archived' AND to_status='draft'
       AND (datetime(created_at)>=datetime(?) OR datetime(created_at) IS NULL) LIMIT 1`).get(taskId,at))return blank(taskId,'obsolete');
    const pins=db.prepare(`SELECT o.model_registry_id,o.target_field_code,o.predicted_value,o.batch_id,m.training_run_id,
      m.process_code,j.lineage_status,j.status,j.training_run_id AS job_run,j.process_code AS job_process
      FROM prediction_observations o LEFT JOIN ml_model_registry m ON m.id=o.model_registry_id
      LEFT JOIN model_training_runs j ON j.id=m.training_run_evidence_id
      WHERE o.task_id=? AND o.created_at=? AND o.purpose='ANALYSIS' AND o.data_origin=?`).all(taskId,at,origin) as Row[];
    if(!pins.length||pins.length!==result.predictions.length||new Set(pins.map(r=>r.model_registry_id)).size!==1)return blank(taskId,'unverified');
    if(pins.some(r=>r.training_run_id!==run||r.job_run!==run||r.process_code!==pc||r.job_process!==pc||r.batch_id!==task.production_batch_id||r.status!=='validated'))return blank(taskId,'unverified');
    if(pins.some(r=>r.lineage_status==='stale'||r.lineage_status==='revoked'))return blank(taskId,'obsolete');
    if(pins.some(r=>r.lineage_status!=='active'))return blank(taskId,'unverified');
    const shap=json(p.shap_json),groups=Array.isArray(shap)?shap:[],
      targets:Array<{code:string;label:string;point:number;unit:string|null;calibrated:[number,number]|null;quantile:[number,number]|null;attribution:ReturnType<typeof attribution>}>=[];
    const fields=new Set<string>();
    for(const item of result.predictions){const r=obj(item),code=r&&token(r.field_code),point=r&&number(r.predicted_value);
      if(!r||!code||point===null||fields.has(code))return blank(taskId,'unverified');
      const matches=pins.filter(o=>o.target_field_code===code);if(matches.length!==1||matches[0].predicted_value!==point)return blank(taskId,'unverified');
      fields.add(code);const cal=obj(r.interval_calibration),group=groups.filter(g=>obj(g)?.field_code===code);
      const calibrated=cal?.status==='available'&&cal.calibrated===true&&
        typeof r.conf_method==='string'&&['isolated_oof','cqr_mondrian_oof'].includes(r.conf_method)&&Number.isSafeInteger(cal.calibration_n)&&Number(cal.calibration_n)>0&&
        Number.isSafeInteger(cal.evaluation_n)&&Number(cal.evaluation_n)>0?interval(r.conf_lo,r.conf_hi):null;
      targets.push({code,label:token(r.field_name)||code,point,unit:token(r.unit),calibrated,quantile:interval(r.q10,r.q90),attribution:attribution(group.length===1?obj(group[0]):null)});
    }
    // calibrated 仅指留存结果含校准元数据，不承诺未来样本或生产现场的覆盖率。
    const rawFlags=json(p.anomaly_flags_json),anomalies=Array.isArray(rawFlags)?rawFlags.flatMap(v=>{
      const a=obj(v),code=a&&token(a.field_code);return a&&code?[{code,label:token(a.field_name)||code}]:[];
    }):[];
    return {schema:'task_prediction_detail.v1' as const,task_id:taskId,state:'recorded' as const,receipt_id:p.id,anomalies,
      process_code:pc,computed_at:at,training_run_id:run,model_registry_id:pins[0].model_registry_id,targets};
  })();
}

type Recorded = Extract<ReturnType<typeof readTaskRecord>,{state:'recorded'}>;
function predictionDigest(r: Recorded) {
  return contentSha256({schema:'feedback_prediction.v1',task_id:r.task_id,process_code:r.process_code,
    model_registry_id:r.model_registry_id,training_run_id:r.training_run_id,receipt_id:r.receipt_id,computed_at:r.computed_at,
    targets:r.targets.map(({code,point,unit})=>({code,point,unit}))});
}

/** 提交时由主进程绑定原始预测。没有精确回执不妨碍反馈本身，但不再事后猜测关联。 */
export function pinTaskPrediction(db:Database.Database, taskId:number) {
  const r=readTaskRecord(db,taskId);
  return r.state==='recorded' ? predictionDigest(r) : null;
}

export function readTaskPredictionDetail(db:Database.Database, taskId:number) {
  return db.transaction(()=>{
    const r=readTaskRecord(db,taskId);
    if(r.state!=='recorded')return r;
    const f=readTaskFeedback(db,taskId,r.process_code);
    if(!f || f.predictionDigest!==predictionDigest(r))return r;
    // 原预测必须早于定稿（SQLite 的 CURRENT_TIMESTAMP 精度到秒）。不把浮动本地时间当成 UTC。
    const zoned=/(?:Z|[+-]\d{2}:?\d{2})$/i;
    const finalized=Date.parse(zoned.test(f.finalizedAt)?f.finalizedAt:f.finalizedAt.replace(' ','T')+'Z');
    const predicted=Date.parse(r.computed_at);
    if(!zoned.test(r.computed_at)||!Number.isFinite(finalized)||predicted>finalized||
        (zoned.test(f.executedAt)&&predicted>Date.parse(f.executedAt)))return r;
    const units=db.prepare('SELECT unit FROM field_dictionary WHERE process_code=? AND field_code=?');
    const observations=r.targets.flatMap(a=>{
      const actual=f.actual[a.code], delta=actual-a.point;
      if(!Number.isFinite(actual)||!Number.isFinite(delta))return [];
      const rows=units.all(r.process_code,a.code) as Row[];
      if(rows.length!==1 || token(rows[0].unit)!==a.unit)return [];
      return [{code:a.code,actual,delta}];
    });
    return observations.length ? {...r,feedback_comparison:{feedback_id:f.feedbackId,observations}} : r;
  })();
}
