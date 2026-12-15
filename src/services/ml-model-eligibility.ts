import { modelRegistryService, type RegisteredModelVersion } from './model-registry-service';
import { modelQualificationService } from './model-qualification-service';
import { classifyTrainingEvidence, isProductionMode } from './runtime-mode-service';
import { getDatabase } from '../main/database';
import { DATA_ENGINE_USER_ID } from '../main/data-engine-identity';
import { isEngineAdmittedOrigin } from './ml-engine-contract';
import { assessProductionBacktest } from './ml-production-backtest';

export type MlModelEligibility =
  | { eligible: true; model: RegisteredModelVersion }
  | { eligible: false; reasonCode: 'ML_NO_QUALIFIED_MODEL' | 'ML_QUALIFICATION_INCOMPLETE' | 'ML_NON_PRODUCTION_MODEL' | 'ML_PRODUCTION_BACKTEST_INCOMPLETE' | 'ML_MODEL_ELIGIBILITY_UNAVAILABLE' };

function resolveModelEligibility(processCode: string, requireProductionEvidence: boolean): MlModelEligibility {
  try {
    const code = processCode.trim();
    if (!code) return { eligible: false, reasonCode: 'ML_NO_QUALIFIED_MODEL' };
    const active = modelRegistryService.list(code)
      .filter(model => model.process_code === code && model.status === 'active');
    const activeModel = active[0];
    if (!activeModel) return { eligible: false, reasonCode: 'ML_NO_QUALIFIED_MODEL' };
    if (requireProductionEvidence && (active.length !== 1 || !Number.isSafeInteger(activeModel.id) || activeModel.id <= 0)) {
      return { eligible: false, reasonCode: 'ML_QUALIFICATION_INCOMPLETE' };
    }
    const qualification = modelQualificationService.latest(activeModel.id);
    if (qualification?.qualification_status !== 'QUALIFIED' || !qualification.evidence_complete) {
      return { eligible: false, reasonCode: 'ML_QUALIFICATION_INCOMPLETE' };
    }
    if (requireProductionEvidence) {
      // Do not trust an old/forged QUALIFIED row by itself. Re-read the immutable registered
      // training receipt and apply the same source and D1 backtest gates as production promotion.
      const verified = modelRegistryService.verifyRegisteredModel(activeModel.id);
      if (!classifyTrainingEvidence(verified.evidence.job).productionGrade) {
        return { eligible: false, reasonCode: 'ML_NON_PRODUCTION_MODEL' };
      }
      // The receipt and the qualification are independent facts. Never combine
      // a model selected by one read with a different process/run on the next.
      const { registry, evidence: { job } } = verified;
      const trainingConfig = (() => {
        try { return JSON.parse(verified.evidence.job.training_config_json || '{}') as Record<string, unknown>; }
        catch { return {}; }
      })();
      // The registry reads SELECT *; v91+ includes the training row's own origin.
      // A production-looking snapshot cannot override a contradictory row.
      // Historical configs may predate admission; once declared, the receipt
      // must attest formal use and an allowed grade/decision together.
      const hasAdmission = ['admission_grade', 'admission_decision', 'admission_rule_version']
        .some(key => Object.prototype.hasOwnProperty.call(trainingConfig, key));
      if (('data_origin' in job && !isEngineAdmittedOrigin(job.data_origin))
        || ('purpose' in trainingConfig && trainingConfig.purpose !== 'FORMAL')
        || (hasAdmission && (trainingConfig.purpose !== 'FORMAL' || trainingConfig.admission_decision !== 'ALLOWED'
          || (trainingConfig.admission_grade !== 'A' && trainingConfig.admission_grade !== 'B')))) {
        return { eligible: false, reasonCode: 'ML_NON_PRODUCTION_MODEL' };
      }
      // Config facts preserve the exact feature and target codes. A lagged or
      // derived feature has its own code; do not join by prefix or display name.
      const features = trainingConfig.feature_field_codes;
      const labels = new Set(Array.isArray(trainingConfig.target_field_codes) ? trainingConfig.target_field_codes : []);
      if (!Array.isArray(features) || !features.length || new Set(features).size !== features.length
        || features.some(field => typeof field !== 'string' || !field || field.trim() !== field || labels.has(field))) {
        return { eligible: false, reasonCode: 'ML_QUALIFICATION_INCOMPLETE' };
      }
      const gates = qualification.gate_results;
      if (registry.id !== activeModel.id || registry.status !== 'active' || registry.process_code !== code
        || registry.model_version !== activeModel.model_version || registry.evidence_sha256 !== activeModel.evidence_sha256
        || registry.dataset_sha256 !== activeModel.dataset_sha256 || registry.training_run_id !== activeModel.training_run_id
        || registry.training_run_evidence_id !== activeModel.training_run_evidence_id
        || job.id !== registry.training_run_evidence_id || job.process_code !== code || job.lineage_status !== 'active'
        || job.training_run_id !== registry.training_run_id || job.dataset_sha256 !== registry.dataset_sha256
        || !Number.isSafeInteger(job.created_by_user_id) || Number(job.created_by_user_id) <= 0
        || qualification.model_registry_id !== registry.id || qualification.engineering_complete !== true
        || qualification.evidence_complete !== true || !Array.isArray(qualification.missing_evidence)
        || qualification.missing_evidence.length !== 0 || !gates
        || !['DATA','TIME_HOLDOUT','BATCH_HOLDOUT','OOD','ENGINEERING_TOLERANCE','SHADOW','D1_BACKTEST','D1_FORMAL']
          .every(key => gates[key] === true)
        // A recorded shadow check is necessary for an engine assessment,
        // not a substitute for a new assessment or authorization to activate.
        || ((job.created_by_user_id === DATA_ENGINE_USER_ID || 'CURRENT_SHADOW' in gates) && gates.CURRENT_SHADOW !== true)) {
        return { eligible: false, reasonCode: 'ML_QUALIFICATION_INCOMPLETE' };
      }
      const configs = getDatabase().prepare(`SELECT model_schema_version,thresholds_json FROM ml_readiness_configuration
        WHERE process_code=? AND model_registry_id=? AND capability='model_qualification' AND active=1
        LIMIT 2`).all(code, activeModel.id) as Array<{ model_schema_version: string; thresholds_json?: string }>;
      const configRow = configs.length === 1 && configs[0].model_schema_version === registry.model_version ? configs[0] : undefined;
      let frozen: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse(configRow?.thresholds_json || '{}') as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) frozen = parsed as Record<string, unknown>;
      } catch { frozen = {}; }
      const d1 = assessProductionBacktest(verified.evidence.metrics, trainingConfig.target_field_codes, frozen.min_interval_coverage,
        { registeredTargets: frozen.target_fields });
      if (!d1.passed) return { eligible: false, reasonCode: 'ML_PRODUCTION_BACKTEST_INCOMPLETE' };
    }
    return { eligible: true, model: activeModel };
  } catch {
    return { eligible: false, reasonCode: 'ML_MODEL_ELIGIBILITY_UNAVAILABLE' };
  }
}

/** Production-task eligibility. Use this even in development mode when disclosing whether a model is on-boarded. */
export function resolveProductionEligibleModel(processCode: string): MlModelEligibility {
  return resolveModelEligibility(processCode, true);
}

/**
 * R54 后台提供者唯一入口。每次在同一只读快照内运行正式生产门和签发事实复核；
 * 不选“最近版本”、不缓存、不升格。异步消费者请求前后比较回执，侧车另验 training_run_id。
 * 该摘要只作为本地缓存身份，不是授权令牌，不投影给渲染进程或出境。
 */
export function qualifiedLocalModel(processCode: string): (RegisteredModelVersion & { readonly qualificationReceipt: string }) | null {
  if (typeof processCode !== 'string' || !processCode || processCode.trim() !== processCode || processCode.includes('\0')) return null;
  try {
    const db = getDatabase();
    const read = () => {
      if (!isProductionMode(db)) return null;
      const verdict = resolveProductionEligibleModel(processCode);
      if (!verdict.eligible || verdict.model.process_code !== processCode || verdict.model.status !== 'active') return null;
      const qualificationReceipt = modelQualificationService.currentLocalReceipt(verdict.model);
      return qualificationReceipt ? { ...verdict.model, qualificationReceipt } : null;
    };
    return db.inTransaction ? read() : db.transaction(read)();
  } catch { return null; }
}

/** Keep direct and offline task paths on the same process-scoped activation and qualification rule. */
export function resolveActiveQualifiedModel(processCode: string): MlModelEligibility {
  return resolveModelEligibility(processCode, isProductionMode());
}
