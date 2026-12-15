import { getDatabase } from '../../main/database';
import { analysisEnrichmentService } from '../analysis-enrichment-service';
import { actorFor, processFields } from './facts';
import { validReceipt, type Kind } from './contracts';

export type Summary = {
  kind:Kind; field?:string; target?:string; band?:'HIGH'|'LOW'; level?:'HIGH'|'MEDIUM'|'LOW';
  direction?:'POSITIVE'|'NEGATIVE'; weak?:boolean; count?:number;
};

// Production task views receive only current, authorized, qualitative summaries.
// No source measurement, prediction, reference interval, receipt, model id,
// sampling coordinates, prior task names, codes or timestamps leave this reader.
export function readBackgroundSummary(taskId:number,expectedProcess:string|null|undefined):Summary[] {
  try {
    if(!expectedProcess||!actorFor(taskId)) return [];
    const bound=getDatabase().prepare(`SELECT 1 FROM analysis_tasks WHERE id=? AND process_code=?
      AND is_archived=0 AND task_status<>'archived' AND runtime_mode='PRODUCTION'`).get(taskId,expectedProcess);
    if(!bound) return [];
    const ready=analysisEnrichmentService.getReadyEnrichments(taskId).filter(r=>r.kind!=='material_balance');
    if(!ready.length) return [];
    const names=new Map(processFields(expectedProcess).map(r=>[r.field_code,r.field_name]));
    const out:Summary[]=[];
    for(const {kind,payload} of ready) {
      if(kind==='material_balance'||!validReceipt(payload,kind)||payload.task!==taskId||payload.process!==expectedProcess) continue;
      for(const row of payload.rows.slice(0,5)) {
        if(kind==='similar_batches'&&'count' in row) { out.push({kind,count:row.count}); break; }
        if(!('field' in row)) continue;
        const field=names.get(row.field);
        if(!field||field.length>100) continue;
        if(kind==='reverse_range'&&'low' in row) out.push({kind,field});
        if(kind==='sampling_gap'&&'band' in row) out.push({kind,field,band:row.band});
        if(kind==='local_gain'&&'target' in row) {
          const target=names.get(row.target);
          if(target&&target.length<=100) out.push({kind,field,target,direction:row.direction,level:row.level});
        }
        if(kind==='root_cause'&&'symptom' in row) {
          const target=names.get(row.symptom);
          if(target&&target.length<=100) out.push({kind,field,target,weak:row.weak});
        }
      }
    }
    return out;
  } catch { return []; }
}

// A cockpit card may summarize the latest visible hint, but must not probe
// another user's READY payloads or substitute a different process's task.
export function latestSamplingHint(pc:string) {
  try {
    const tasks=getDatabase().prepare(`SELECT t.id FROM task_analysis_enrichments e JOIN analysis_tasks t ON t.id=e.task_id
      WHERE e.kind='sampling_gap' AND e.status='READY' AND t.process_code=? AND t.runtime_mode='PRODUCTION'
        AND t.is_archived=0 AND t.task_status<>'archived'
      ORDER BY e.computed_at DESC,t.id DESC LIMIT 10`).all(pc) as Array<{id:number}>;
    for(const task of tasks) {
      if(!actorFor(task.id)) continue;
      const hint=readBackgroundSummary(task.id,pc).find(r=>r.kind==='sampling_gap');
      return hint?.field&&hint.band?{field:hint.field,band:hint.band}:undefined;
    }
  } catch { /* absence must not affect existing engine status */ }
  return undefined;
}
