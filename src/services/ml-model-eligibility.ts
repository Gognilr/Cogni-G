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

/**
 * R54 后台复活能力的「合格本厂模型」唯一入口（V7.0 W3-4 底座立桩，W4-3 交付实现）。
 *
 * 契约：只在本工艺存在 `QUALIFIED` 且 `active` 的本厂模型时返回其注册记录，否则返回 `null`；
 * 绝不拿随包合成模型充数，绝不抛错（取不到即 null）。
 * 凡依赖本地 ML 权重的后台增强提供者（W4-4 反推 / 局部增益 / What-if / GP-BO，W5-3 比选）
 * 在 `compute()` 第一行调用它，取不到就返回 `SKIPPED(NO_QUALIFIED_MODEL)`。
 *
 * ⚠ W4-3 之前恒返回 `null`：后台 ML 增强一律静默跳过，这是 R54 ① 的保守默认。
 *   W4-3 落地时只改本函数体（预计基于上方 `resolveProductionEligibleModel`），签名与位置不动。
 */
export function qualifiedLocalModel(processCode: string): RegisteredModelVersion | null {
  void processCode;
  return null;
}

/** Keep direct and offline task paths on the same process-scoped activation and qualification rule. */
export function resolveActiveQualifiedModel(processCode: string): MlModelEligibility {
  return resolveModelEligibility(processCode, isProductionMode());
}
