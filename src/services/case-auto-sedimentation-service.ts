import { getDatabase } from '../main/database';
import { distillationCorpusRepository } from '../repositories/distillation-corpus-repository';
export class CaseAutoSedimentationService {
  sediment(taskId: number, caseReviewId: number | null) {
    const db = getDatabase();
    const task = db.prepare('SELECT process_code,production_batch_id,task_type FROM analysis_tasks WHERE id=?').get(taskId) as any;
    // V6.8 S4-2a（§3.6）：放大推演任务不沉淀语料案例。
    if (task?.task_type === 'scale_up_deduction') return { created: false, reason: '放大推演任务不沉淀案例' };
    const effect = db.prepare(`SELECT * FROM recommendation_effectiveness WHERE task_id=? AND missing_json='[]' ORDER BY updated_at DESC LIMIT 1`).get(taskId) as any;
    const feedback = db.prepare('SELECT actual_values_json,actual_result_summary,deviation_reason FROM execution_feedbacks WHERE task_id=? ORDER BY id DESC LIMIT 1').get(taskId) as any;
    if (!task?.process_code || !task.production_batch_id || !effect || !feedback?.actual_values_json) return { created: false, reason: '证据不足' };
    if (db.prepare("SELECT 1 FROM distillation_corpus WHERE task_id=? AND call_stage='G6A_CASE'").get(taskId)) return { created: false, reason: '已沉淀' };
    const payload = JSON.stringify({ batch_id: task.production_batch_id, process_code: task.process_code, before: effect.before_value, recommended: effect.recommended_value, approved: effect.approved_value, executed: effect.executed_value, observed: effect.observed_value, realization_rate: effect.realization_rate, side_effects: JSON.parse(effect.side_effects_json || '[]'), observed_values: JSON.parse(feedback.actual_values_json), result: feedback.actual_result_summary, deviation: feedback.deviation_reason, case_review_id: caseReviewId });
    const row = distillationCorpusRepository.create({ task_id: taskId, usable_for_rag: true, usable_for_fewshot: true, desensitized_prompt: payload, fewshot_question: `闭环批次 ${task.production_batch_id}`, fewshot_answer: payload, fewshot_task_type: 'closed_loop_case', task_type: 'closed_loop_case', call_stage: 'G6A_CASE' } as any);
    return { created: true, corpus_uuid: row.corpus_uuid };
  }
}
export const caseAutoSedimentationService = new CaseAutoSedimentationService();
