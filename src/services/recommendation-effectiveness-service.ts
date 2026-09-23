import crypto from 'crypto';
import { canonicalizeDatasetSnapshot, datasetSha256 } from './formal-training-run-service';
import { getDatabase } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';

type Input = {
  recommendation_id: number;
  executed_value?: number | null;
  observed_value?: number | null;
  side_effects?: string[];
  execution_source_sample_id?: number | null;
  observation_source_sample_id?: number | null;
};
type ImportedSampleEvidence = {
  sample_id: number;
  lineage_id: string;
  batch_id: number;
  field_code: string;
  sampled_at: string;
  value: number;
  file_name: string;
  source_file_sha256: string;
  source_locator: string;
  verification_status: string;
  quality_grade: string;
};
type ImportedPrefill = {
  recommendation_id: number;
  field_code: string;
  decision_at: string;
  window_end: string;
  executed: ImportedSampleEvidence | null;
  observed: ImportedSampleEvidence | null;
};
const finite = (v: unknown) => v == null ? null : (typeof v === 'number' && Number.isFinite(v) ? v : (() => { throw new Error('数值必须为有限数'); })());
export class RecommendationEffectivenessService {
  private decisionTime(db: ReturnType<typeof getDatabase>, recommendation: { id: number; updated_at: string | null }): string | null {
    const log = db.prepare(`SELECT created_at FROM workflow_action_logs
      WHERE entity_type='recommendation' AND entity_id=? AND action='expert_decision' AND created_at IS NOT NULL
      ORDER BY id DESC LIMIT 1`).get(String(recommendation.id)) as { created_at: string } | undefined;
    const value = log?.created_at || recommendation.updated_at;
    return value && Number.isFinite(Date.parse(value)) ? value : null;
  }

  private importedSample(
    db: ReturnType<typeof getDatabase>,
    input: { fieldCode: string; processCode: string | null; after: string; sourceSystem: 'DCS_FILE_EXPORT' | 'LIMS_FILE_EXPORT'; sampleId?: number },
  ): ImportedSampleEvidence | null {
    // DCS 的 TIMESERIES 血缘按 import_batch × field 聚合；LIMS 的 LAB_RESULT 血缘逐样本记录。
    // 两条路径都只采信文件来源、OBSERVED 数值，明确排除 PREDICTED/RECOMMENDED 等推演值。
    const lineageJoin = input.sourceSystem === 'DCS_FILE_EXPORT'
      ? 'l.import_batch_id=s.batch_id AND l.field_code=s.field_code'
      : "l.entity_type='historian_sample' AND l.entity_id=CAST(s.id AS TEXT) AND l.import_batch_id=s.batch_id AND l.field_code=s.field_code";
    const sampleIdClause = input.sampleId == null ? '' : ' AND s.id=?';
    const params: unknown[] = [input.sourceSystem, input.fieldCode, input.processCode, input.processCode, input.after];
    if (input.sampleId != null) params.push(input.sampleId);
    return db.prepare(`
      SELECT s.id AS sample_id, l.id AS lineage_id, s.batch_id, s.field_code, s.sampled_at, s.value,
             b.file_name, l.source_file_sha256, l.source_locator, l.verification_status, l.quality_grade
        FROM historian_samples s
        JOIN historian_import_batches b ON b.batch_id=s.batch_id
        JOIN data_lineage_records l ON ${lineageJoin}
        JOIN field_dictionary f ON f.field_code=s.field_code
       WHERE l.source_system=? AND l.value_kind='OBSERVED' AND l.acquisition_source='FILE'
         AND l.quality_grade <> 'BLOCKED' AND s.field_code=?
         AND (? IS NULL OR f.process_code=?)
         AND julianday(s.sampled_at) >= julianday(?) AND julianday(s.sampled_at) <= julianday('now')
         ${sampleIdClause}
       ORDER BY julianday(s.sampled_at) DESC, s.id DESC LIMIT 1
    `).get(...params) as ImportedSampleEvidence | undefined || null;
  }

  /**
   * B6: 重新查询决策之后实际导入的时序与化验，供反馈表单做未保存预填。
   * 调用方每次打开反馈表单都会重新查库，因此晚到的 LIMS 化验可以补齐；
   * 缺少化验时 observed 保持 null。不会读取任何 ML 预测表或推荐值字段。
   */
  prefillImportedValues(taskId: number): ImportedPrefill[] {
    const db = getDatabase();
    const task = db.prepare('SELECT id, process_code FROM analysis_tasks WHERE id=?')
      .get(taskId) as { id: number; process_code: string | null } | undefined;
    if (!task) throw new Error('任务不存在');
    const recommendations = db.prepare(`SELECT id, action_target_code, expert_decision_status, updated_at
      FROM recommendations WHERE task_id=? AND expert_decision_status IN ('accepted','partially_accepted') ORDER BY id`)
      .all(taskId) as Array<{ id: number; action_target_code: string | null; expert_decision_status: string; updated_at: string | null }>;
    const now = new Date().toISOString();
    return recommendations.flatMap(recommendation => {
      const fieldCode = String(recommendation.action_target_code || '').trim();
      const decisionAt = this.decisionTime(db, recommendation);
      if (!fieldCode || !decisionAt) return [];
      const base = { fieldCode, processCode: task.process_code, after: decisionAt };
      return [{
        recommendation_id: recommendation.id,
        field_code: fieldCode,
        decision_at: decisionAt,
        window_end: now,
        executed: this.importedSample(db, { ...base, sourceSystem: 'DCS_FILE_EXPORT' }),
        observed: this.importedSample(db, { ...base, sourceSystem: 'LIMS_FILE_EXPORT' }),
      }];
    });
  }

  upsert(input: Input, actor: string) {
    const db = getDatabase(); const id = Number(input.recommendation_id);
    if (!Number.isInteger(id) || id <= 0) throw new Error('recommendation_id 不合法');
    const rec = db.prepare(`SELECT r.*,t.process_code FROM recommendations r JOIN analysis_tasks t ON t.id=r.task_id WHERE r.id=?`).get(id) as any;
    if (!rec) throw new Error('建议不存在');
    const target = String(rec.action_target_code || '').trim();
    const decisionAt = this.decisionTime(db, rec);
    const executionSource = input.execution_source_sample_id == null || !decisionAt || !target ? null : this.importedSample(db, {
      fieldCode: target, processCode: rec.process_code ?? null, after: decisionAt,
      sourceSystem: 'DCS_FILE_EXPORT', sampleId: input.execution_source_sample_id,
    });
    const observationSource = input.observation_source_sample_id == null || !decisionAt || !target ? null : this.importedSample(db, {
      fieldCode: target, processCode: rec.process_code ?? null, after: decisionAt,
      sourceSystem: 'LIMS_FILE_EXPORT', sampleId: input.observation_source_sample_id,
    });
    if (input.execution_source_sample_id != null && !executionSource) throw new Error('实际执行值来源样本不属于该建议的决策后 DCS 文件证据');
    if (input.observation_source_sample_id != null && !observationSource) throw new Error('观察结果来源样本不属于该建议的决策后 LIMS 化验文件证据');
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
    }); write(); auditRepository.writeAuditLog({action_code:'RECOMMENDATION_EFFECTIVENESS_RECORDED',action_target_type:'recommendation',action_target_id:id,operator_name:actor,detail_json:JSON.stringify({
      candidate_id:candidateId,
      complete,
      imported_sources: {
        executed: executionSource && executed === executionSource.value ? this.auditSource(executionSource) : null,
        observed: observationSource && observed === observationSource.value ? this.auditSource(observationSource) : null,
      },
    })}); return this.get(id)!;
  }

  private auditSource(sample: ImportedSampleEvidence) {
    return {
      sample_id: sample.sample_id,
      lineage_id: sample.lineage_id,
      batch_id: sample.batch_id,
      field_code: sample.field_code,
      sampled_at: sample.sampled_at,
      source_file_sha256: sample.source_file_sha256,
      source_locator: sample.source_locator,
      verification_status: sample.verification_status,
      quality_grade: sample.quality_grade,
    };
  }
  get(id:number){ return getDatabase().prepare('SELECT * FROM recommendation_effectiveness WHERE recommendation_id=?').get(id) as any || null; }
  list(taskId:number){ return getDatabase().prepare('SELECT * FROM recommendation_effectiveness WHERE task_id=? ORDER BY updated_at DESC').all(taskId); }
}
export const recommendationEffectivenessService=new RecommendationEffectivenessService();
