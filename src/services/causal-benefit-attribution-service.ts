/**
 * C3a: paired similar-batch causal attribution.
 *
 * `actual_benefit` is deliberately NOT an after-minus-before delta.  It is the
 * contribution-margin difference between a treated batch with complete M2
 * feedback and its C4s-ranked, untreated historical control.  Insufficient
 * economic, feedback, feature, or matching evidence returns unavailable.
 */
import crypto from 'crypto';
import { semanticHashRef } from '../shared/contracts/canonical-hash';
import { getDatabase } from '../main/database';
import { mlBridgeService } from './ml-bridge-service';

type NumMap = Record<string, number>;
const num = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) ? v : null;

function features(taskId: number): NumMap {
  const db = getDatabase();
  const rows = db.prepare(`
    SELECT field_code, actual_value AS value FROM task_process_metric_values WHERE task_id=? AND actual_value IS NOT NULL
    UNION ALL SELECT field_code, value_number AS value FROM task_raw_material_metric_values WHERE task_id=? AND value_number IS NOT NULL
    UNION ALL SELECT field_code, actual_value_number AS value FROM task_product_result_values WHERE task_id=? AND actual_value_number IS NOT NULL
  `).all(taskId, taskId, taskId) as Array<{ field_code: string; value: number }>;
  const out: NumMap = {};
  for (const row of rows) if (row.field_code && num(row.value) != null) out[row.field_code] = row.value;
  return out;
}

function balance(treated: NumMap, control: NumMap, pool: NumMap[]) {
  const rows = Object.keys(treated).filter(k => num(control[k]) != null).sort().map(field => {
    const reference = pool.map(v => num(v[field])).filter((v): v is number => v != null);
    const mean = reference.length ? reference.reduce((a, b) => a + b, 0) / reference.length : null;
    const variance = reference.length > 1 && mean != null
      ? reference.reduce((s, v) => s + (v - mean) ** 2, 0) / (reference.length - 1) : null;
    const sd = variance != null ? Math.sqrt(variance) : null;
    const diff = treated[field] - control[field];
    const smd = sd && sd > 1e-12 ? diff / sd : null;
    return { field_code: field, treated_value: treated[field], control_value: control[field], difference: diff,
      reference_n: reference.length, reference_sd: sd, standardized_mean_difference: smd,
      status: smd == null ? 'UNASSESSABLE' : Math.abs(smd) <= 0.1 ? 'BALANCED' : Math.abs(smd) <= 0.25 ? 'CAUTION' : 'IMBALANCED' };
  });
  const assessable = rows.filter(r => r.standardized_mean_difference != null);
  return { method: 'standardized_mean_difference_against_candidate_pool', covariates: rows,
    assessable_covariate_count: assessable.length,
    max_abs_smd: assessable.length ? Math.max(...assessable.map(r => Math.abs(r.standardized_mean_difference!))) : null,
    status: assessable.length === 0 ? 'UNASSESSABLE' : assessable.some(r => r.status === 'IMBALANCED') ? 'IMBALANCED' : 'ACCEPTABLE' };
}

export class CausalBenefitAttributionService {
  async attribute(taskId: number) {
    const db = getDatabase();
    const treated = db.prepare(`
      SELECT t.id,t.process_code,t.production_batch_id,e.recommendation_id,e.missing_json,er.contribution_margin
      FROM analysis_tasks t
      JOIN recommendation_effectiveness e ON e.task_id=t.id
      JOIN production_batches pb ON pb.id=t.production_batch_id AND pb.process_code=t.process_code
      JOIN batch_economic_results ber ON ber.batch_id=t.production_batch_id
       JOIN economic_calculation_runs er ON er.id=ber.actual_run_id AND er.status='COMPLETE'
         AND er.source_evidence_sha256 IS NOT NULL
         AND json_extract(er.calculation_snapshot_json,'$.source_contract.kind')='CONFIRMED_BATCH_OBSERVATION'
      WHERE t.id=? ORDER BY e.updated_at DESC LIMIT 1`).get(taskId) as any;
    if (!treated || !treated.production_batch_id || treated.missing_json !== '[]' || num(treated.contribution_margin) == null) {
      return { available: false, reason: 'TREATED_EVIDENCE_INSUFFICIENT', declaration: '缺完整建议执行反馈、已确认批次或完整 ACTUAL 经济账；不计算因果收益。' };
    }
    const treatedFeatures = features(taskId);
    if (Object.keys(treatedFeatures).length === 0) return { available: false, reason: 'TREATED_COVARIATES_MISSING' };
    // Untreated historical batches only: any effectiveness record marks a batch as
    // exposed, so it cannot silently become its own counterfactual.
    const controls = db.prepare(`
      SELECT t.id,t.process_code,t.production_batch_id,er.contribution_margin
      FROM analysis_tasks t
      JOIN production_batches pb ON pb.id=t.production_batch_id AND pb.process_code=t.process_code
      JOIN batch_economic_results ber ON ber.batch_id=t.production_batch_id
       JOIN economic_calculation_runs er ON er.id=ber.actual_run_id AND er.status='COMPLETE'
         AND er.source_evidence_sha256 IS NOT NULL
         AND json_extract(er.calculation_snapshot_json,'$.source_contract.kind')='CONFIRMED_BATCH_OBSERVATION'
      WHERE t.process_code=? AND t.id<>? AND t.production_batch_id IS NOT NULL AND t.production_batch_id<>?
        AND t.task_type <> 'scale_up_deduction'
        AND NOT EXISTS (SELECT 1 FROM recommendation_effectiveness e WHERE e.task_id=t.id)
      ORDER BY er.created_at DESC LIMIT 100`).all(treated.process_code, taskId, treated.production_batch_id) as Array<any>;
    // 同一批次的多个任务没有唯一匹配依据，不应重复计入平衡性参照池。
    const counts = new Map<string, number>();
    for (const c of controls) {
      const id = String(c.production_batch_id);
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    const candidates = controls.filter(c => counts.get(String(c.production_batch_id)) === 1)
      .map(c => ({ ...c, features: features(c.id) })).filter(c => Object.keys(c.features).length > 0);
    if (candidates.length < 3) return { available: false, reason: 'UNTREATED_CONTROL_POOL_INSUFFICIENT', candidate_count: candidates.length };
    const match = await mlBridgeService.similarBatches({
      process_code: treated.process_code,
      query: { process_code: treated.process_code, batch_id: treated.production_batch_id, features: treatedFeatures },
      candidates: candidates.map(c => ({ process_code: c.process_code, batch_id: c.production_batch_id, features: c.features })),
      top_k: 1,
    });
    if (!match?.ok || !match.available || !match.matches?.length) return { available: false, reason: 'NO_COMPARABLE_CONTROL_BATCH', matching: match };
    if (match.process_code !== treated.process_code || match.matches[0].process_code !== treated.process_code) {
      return { available: false, reason: 'CONTROL_PROCESS_MISMATCH' };
    }
    const selected = candidates.find(c => String(c.production_batch_id) === String(match.matches![0].batch_id));
    if (!selected || num(selected.contribution_margin) == null) return { available: false, reason: 'MATCHED_CONTROL_OUTCOME_UNAVAILABLE' };
    const report = balance(treatedFeatures, selected.features, candidates.map(c => c.features));
    // A numerical match alone is not causal evidence: do not disclose a benefit
    // estimate when the paired control is observably unbalanced.
    if (report.status !== 'ACCEPTABLE') return { available: false, reason: report.status === 'IMBALANCED' ? 'COVARIATE_BALANCE_FAILED' : 'COVARIATE_BALANCE_UNASSESSABLE', balance_report: report };
    const actualBenefit = Number(treated.contribution_margin) - Number(selected.contribution_margin);
    const evidence = { method: 'paired_similar_untreated_batch_control', treated_batch_id: treated.production_batch_id,
      control_batch_id: selected.production_batch_id, treated_contribution_margin: treated.contribution_margin,
      control_contribution_margin: selected.contribution_margin, actual_benefit: actualBenefit,
      matching: match.matches[0], covariate_balance_report: report,
      declaration: 'actual_benefit=处理批次完整 ACTUAL 贡献边际−配对未处理相似批次完整 ACTUAL 贡献边际；禁止使用执行后−执行前差分。' };
    const hash = semanticHashRef('causal.benefit-evidence', evidence); const now = new Date().toISOString();
    db.prepare(`INSERT INTO causal_attribution_reports (id,task_id,recommendation_id,treated_batch_id,control_batch_id,actual_benefit,balance_json,evidence_json,evidence_sha256,status,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,'AVAILABLE',?)`).run(crypto.randomUUID(), taskId, treated.recommendation_id, treated.production_batch_id, selected.production_batch_id, actualBenefit, JSON.stringify(report), JSON.stringify(evidence), hash, now);
    return { available: true, ...evidence, evidence_sha256: hash };
  }
  list(taskId: number) { return getDatabase().prepare('SELECT * FROM causal_attribution_reports WHERE task_id=? ORDER BY created_at DESC').all(taskId); }
}
export const causalBenefitAttributionService = new CausalBenefitAttributionService();
