import crypto from 'crypto';
import { canonicalizeDatasetSnapshot, datasetSha256 } from './formal-training-run-service';
import { getDatabase } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';

type Input = { recommendation_id: number; executed_value?: number | null; observed_value?: number | null; side_effects?: string[] };
const finite = (v: unknown) => v == null ? null : (typeof v === 'number' && Number.isFinite(v) ? v : (() => { throw new Error('数值必须为有限数'); })());
export class RecommendationEffectivenessService {
  upsert(input: Input, actor: string) {
    const db = getDatabase(); const id = Number(input.recommendation_id);
    if (!Number.isInteger(id) || id <= 0) throw new Error('recommendation_id 不合法');
    const rec = db.prepare(`SELECT r.*,t.process_code FROM recommendations r JOIN analysis_tasks t ON t.id=r.task_id WHERE r.id=?`).get(id) as any;
    if (!rec) throw new Error('建议不存在');
    const target = String(rec.action_target_code || '').trim();
    const before = target ? (db.prepare(`SELECT value_number v FROM task_raw_material_metric_values WHERE task_id=? AND field_code=? UNION ALL SELECT actual_value_number FROM task_product_result_values WHERE task_id=? AND field_code=? UNION ALL SELECT actual_value FROM task_process_metric_values WHERE task_id=? AND field_code=? LIMIT 1`).get(rec.task_id,target,rec.task_id,target,rec.task_id,target) as any)?.v : null;
    const recommended = rec.suggested_range_min != null && rec.suggested_range_max != null ? (rec.suggested_range_min + rec.suggested_range_max) / 2 : rec.suggested_range_min ?? rec.suggested_range_max ?? null;
    const approved = rec.final_execution_value ?? null; const executed = finite(input.executed_value); const observed = finite(input.observed_value);
    const side = Array.isArray(input.side_effects) ? input.side_effects.map(x=>String(x).trim()).filter(Boolean) : [];
    const complete = [before,recommended,approved,executed,observed].every(v=>typeof v === 'number');
    const expected = complete ? (approved as number) - (before as number) : null; const actual = complete ? (observed as number) - (before as number) : null;
    const rate = expected === 0 || expected == null || actual == null ? null : actual / expected;
    const snapshot = { recommendation_id:id, task_id:rec.task_id, process_code:rec.process_code, target_field_code:target, before_value:before, recommended_value:recommended, approved_value:approved, executed_value:executed, observed_value:observed, side_effects:side };
    // 这一处**不能**换成 semanticHashRef：`model_training_candidates.dataset_sha256` 是与
    // formal-training-run-service 共用的列，对方（含 O-3 的 assertDatasetSnapshotBound）会用
    // datasetSha256(dataset_snapshot_json) 重算比对。此处若写成带前缀的引用串，对方的重算
    // 恒不相等，直接把本行判成 DATASET_SNAPSHOT_HASH_DRIFT。改为走同一套规范化 + 同一算法，
    // 顺带修掉旧写法的键序依赖（裸 JSON.stringify 的键顺序 = 对象字面量书写顺序）。
    const snapshotJson = canonicalizeDatasetSnapshot(snapshot);
    const sha = datasetSha256(snapshotJson); const now=new Date().toISOString();
    let candidateId:null|number=null; let missing:string[]=[];
    if (!complete) missing=['Before','Recommended','Approved','Executed','Observed'].filter((_,i)=>[before,recommended,approved,executed,observed][i] == null);
    const write=db.transaction(()=>{
      if (complete && rec.process_code) { const existing=db.prepare('SELECT id FROM model_training_candidates WHERE process_code=? AND dataset_sha256=?').get(rec.process_code,sha) as any; candidateId=existing?.id ?? Number(db.prepare(`INSERT INTO model_training_candidates (process_code,source_type,source_reference,dataset_snapshot_json,dataset_sha256,status,created_by_name,created_at) VALUES (?,?,?,?,?,'ready',?,?)`).run(rec.process_code,'FEEDBACK',`effectiveness:${id}`,snapshotJson,sha,actor,now).lastInsertRowid); }
      db.prepare(`INSERT INTO recommendation_effectiveness (recommendation_id,task_id,before_value,recommended_value,approved_value,executed_value,observed_value,expected_benefit,observed_benefit,realization_rate,side_effects_json,training_candidate_id,missing_json,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(recommendation_id) DO UPDATE SET executed_value=excluded.executed_value,observed_value=excluded.observed_value,expected_benefit=excluded.expected_benefit,observed_benefit=excluded.observed_benefit,realization_rate=excluded.realization_rate,side_effects_json=excluded.side_effects_json,training_candidate_id=excluded.training_candidate_id,missing_json=excluded.missing_json,updated_at=excluded.updated_at`).run(id,rec.task_id,before,recommended,approved,executed,observed,expected,actual,rate,JSON.stringify(side),candidateId,JSON.stringify(missing),now);
    }); write(); auditRepository.writeAuditLog({action_code:'RECOMMENDATION_EFFECTIVENESS_RECORDED',action_target_type:'recommendation',action_target_id:id,operator_name:actor,detail_json:JSON.stringify({candidate_id:candidateId,complete})}); return this.get(id)!;
  }
  get(id:number){ return getDatabase().prepare('SELECT * FROM recommendation_effectiveness WHERE recommendation_id=?').get(id) as any || null; }
  list(taskId:number){ return getDatabase().prepare('SELECT * FROM recommendation_effectiveness WHERE task_id=? ORDER BY updated_at DESC').all(taskId); }
}
export const recommendationEffectivenessService=new RecommendationEffectivenessService();
