import { modelRegistryService, type RegisteredModelVersion } from './model-registry-service';
import { modelQualificationService } from './model-qualification-service';
import { classifyTrainingEvidence, isProductionMode } from './runtime-mode-service';
import { getDatabase } from '../main/database';
import { assessProductionBacktest } from './ml-production-backtest';

export type MlModelEligibility =
  | { eligible: true; model: RegisteredModelVersion }
  | { eligible: false; reasonCode: 'ML_NO_QUALIFIED_MODEL' | 'ML_QUALIFICATION_INCOMPLETE' | 'ML_NON_PRODUCTION_MODEL' | 'ML_PRODUCTION_BACKTEST_INCOMPLETE' | 'ML_MODEL_ELIGIBILITY_UNAVAILABLE' };

function resolveModelEligibility(processCode: string, requireProductionEvidence: boolean): MlModelEligibility {
  try {
    const code = processCode.trim();
    const activeModel = modelRegistryService.list(code)
      .find(model => model.process_code === code && model.status === 'active');
    if (!activeModel) return { eligible: false, reasonCode: 'ML_NO_QUALIFIED_MODEL' };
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
      const configRow = getDatabase().prepare(`SELECT thresholds_json FROM ml_readiness_configuration
        WHERE process_code=? AND model_registry_id=? AND capability='model_qualification' AND active=1
        ORDER BY created_at DESC,id DESC LIMIT 1`).get(code, activeModel.id) as { thresholds_json?: string } | undefined;
      let frozen: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse(configRow?.thresholds_json || '{}') as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) frozen = parsed as Record<string, unknown>;
      } catch { frozen = {}; }
      const trainingConfig = (() => {
        try { return JSON.parse(verified.evidence.job.training_config_json || '{}') as Record<string, unknown>; }
        catch { return {}; }
      })();
      const d1 = assessProductionBacktest(verified.evidence.metrics, trainingConfig.target_field_codes, frozen.min_interval_coverage);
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

/** Keep direct and offline task paths on the same process-scoped activation and qualification rule. */
export function resolveActiveQualifiedModel(processCode: string): MlModelEligibility {
  return resolveModelEligibility(processCode, isProductionMode());
}
