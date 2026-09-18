import { getDatabase } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';
import { GovernanceError, governanceService } from './governance-service';

/**
 * V6.7 J40：**预声明并冻结 ML readiness 门槛**的唯一产品入口。
 *
 * 缺陷背景（2026-09-17 M8 装机实测）：模型资格判定要求门槛来自服务端冻结配置
 * （`ml_readiness_configuration`，V6.5 S8 立的规矩：阈值必须先声明、不能在评价后补写，
 * 渲染层传进来的 readiness_criteria 一律不采信）。可 `src/` 下**没有任何地方写过这张表**——
 * 唯一的写入方是 `src/tools/seed-factory`（演示语料生成器）。
 * 于是真实客户环境里资格评估永远停在
 * 「缺少与模型及工艺匹配的服务端冻结 ML readiness 配置」，M8 100% 不可达，
 * 而演示语料因为 seed-factory 替产品补写了这类行，看起来一切正常——
 * 这正是「先查 seed-factory 有没有替产品补写过那类行」那条判据要抓的形态。
 *
 * 设计上的三条硬规矩：
 *  1. **门槛只能预声明**：一旦冻结即不可改，要换只能**追加新版本并注明原因**，
 *     旧版本置 active=0，两条都留在表里可追溯（表本身是 append-only 的，UNIQUE 到 config_version）。
 *  2. **目标必须是这个模型真的在预测的目标**：`target_fields` 与训练收据里声明的
 *     `target_field_codes` 取交集校验，多一个就拒——给模型没有的目标声明阈值等于空门槛。
 *  3. **谁能冻结**：与资格评估同一条授权（MODEL_VALIDATION + VALIDATE），
 *     且**不得是训练发起人**——自己给自己定门槛，门槛就不是门槛了。
 */

export interface ReadinessThresholdInput {
  min_independent_batches: number;
  min_time_span_days: number;
  min_raw_material_domains: number;
  min_operating_domains: number;
  min_verified_labels_per_target: number;
  max_ood_rate: number;
  target_fields: string[];
  engineering_tolerance_by_target: Record<string, number>;
  /** 为什么定这组门槛（写进审计，事后可复核）。 */
  reason: string;
}

export interface ReadinessConfigActor {
  userId: number;
  name: string;
  role: 'admin' | 'operator';
}

export interface FrozenReadinessConfig {
  id: number;
  process_code: string;
  model_registry_id: number;
  model_schema_version: string;
  capability: string;
  config_version: string;
  thresholds: Record<string, unknown>;
  created_by_name: string;
  created_at: string;
  active: number;
}

const CAPABILITY = 'model_qualification';

function positiveNumber(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export class MlReadinessConfigService {
  /** 某模型当前生效的冻结门槛（没有就是 null —— 资格评估据此 fail-closed）。 */
  activeConfig(modelRegistryId: number): FrozenReadinessConfig | null {
    const db = getDatabase();
    const row = db.prepare(`SELECT id,process_code,model_registry_id,model_schema_version,capability,
        config_version,thresholds_json,created_by_name,created_at,active
      FROM ml_readiness_configuration
      WHERE model_registry_id=? AND capability=? AND active=1
      ORDER BY created_at DESC,id DESC LIMIT 1`).get(modelRegistryId, CAPABILITY) as
      (Omit<FrozenReadinessConfig, 'thresholds'> & { thresholds_json: string }) | undefined;
    if (!row) return null;
    let thresholds: Record<string, unknown> = {};
    try { thresholds = JSON.parse(row.thresholds_json) as Record<string, unknown>; } catch { thresholds = {}; }
    const { thresholds_json: _ignored, ...rest } = row;
    return { ...rest, thresholds };
  }

  /**
   * 冻结一组门槛。旧的生效配置会被停用并在审计里留下"被谁、因为什么取代"。
   * 返回新配置行。
   */
  freeze(modelRegistryIdRaw: unknown, input: ReadinessThresholdInput, actor: ReadinessConfigActor): FrozenReadinessConfig {
    const modelRegistryId = Number(modelRegistryIdRaw);
    if (!Number.isSafeInteger(modelRegistryId) || modelRegistryId <= 0) throw new Error('modelId 必须是正整数');
    const db = getDatabase();
    const model = db.prepare(`SELECT registry.process_code, registry.model_version, registry.training_run_evidence_id,
        run.training_config_json, run.created_by_user_id
      FROM ml_model_registry registry
      INNER JOIN model_training_runs run ON run.id=registry.training_run_evidence_id
      WHERE registry.id=?`).get(modelRegistryId) as {
        process_code: string; model_version: string; training_run_evidence_id: number;
        training_config_json: string | null; created_by_user_id: number | null;
      } | undefined;
    if (!model) throw new Error('模型注册记录不存在');

    if (!Number.isSafeInteger(actor.userId) || actor.userId <= 0) {
      throw new GovernanceError('GOV_IDENTIFIED_ACTOR_REQUIRED', '冻结门槛必须使用已认证的用户身份');
    }
    if (!Number.isSafeInteger(model.created_by_user_id) || Number(model.created_by_user_id) <= 0) {
      throw new GovernanceError('GOV_TRAINER_IDENTITY_REQUIRED',
        '训练收据没有记录发起人，无法判定"定门槛的人 ≠ 训练者"，冻结已阻断');
    }
    governanceService.assertDifferentActors(Number(model.created_by_user_id), actor.userId,
      'GOV_TRAINER_VALIDATOR_SEPARATION', '模型训练者不得为自己的模型预声明门槛');
    governanceService.assertResourceAccess(actor,
      { action: 'VALIDATE', resource_type: 'MODEL_VALIDATION', resource_id: String(modelRegistryId) });

    const reason = String(input?.reason ?? '').trim();
    if (!reason) throw new Error('必须写明这组门槛的依据（写入审计，事后可复核）');

    // 目标必须是这个模型真的在预测的目标。
    let declaredTargets: string[] = [];
    try {
      const config = JSON.parse(model.training_config_json || '{}') as { target_field_codes?: unknown };
      declaredTargets = Array.isArray(config.target_field_codes) ? config.target_field_codes.map(String) : [];
    } catch { declaredTargets = []; }
    if (declaredTargets.length === 0) throw new Error('训练收据未声明目标字段，无法校验门槛覆盖的目标');
    const targets = Array.from(new Set((input?.target_fields || []).map(String).map(x => x.trim()).filter(Boolean)));
    if (targets.length === 0) throw new Error('必须至少为一个目标字段声明门槛');
    const unknownTargets = targets.filter(t => !declaredTargets.includes(t));
    if (unknownTargets.length > 0) {
      throw new Error(`目标字段不在该模型的训练目标里：${unknownTargets.join('、')}`
        + `（模型的目标是：${declaredTargets.join('、')}）`);
    }

    const numbers: Array<[keyof ReadinessThresholdInput, string]> = [
      ['min_independent_batches', '独立批次数'], ['min_time_span_days', '时间跨度（天）'],
      ['min_raw_material_domains', '原料域覆盖'], ['min_operating_domains', '工况域覆盖'],
      ['min_verified_labels_per_target', '每目标已核验标签数'],
    ];
    const thresholds: Record<string, unknown> = {
      version: 'product-frozen-v1', process_code: model.process_code, capability: CAPABILITY,
      model_registry_id: modelRegistryId, model_schema_version: model.model_version,
      target_fields: targets,
    };
    for (const [key, label] of numbers) {
      const value = positiveNumber(input?.[key]);
      if (value === null) throw new Error(`${label}门槛必须是正数`);
      thresholds[key] = value;
    }
    const maxOod = Number(input?.max_ood_rate);
    if (!Number.isFinite(maxOod) || maxOod < 0 || maxOod > 1) throw new Error('OOD 上限必须在 0~1 之间');
    thresholds.max_ood_rate = maxOod;
    const tolerances: Record<string, number> = {};
    for (const target of targets) {
      const tolerance = positiveNumber(input?.engineering_tolerance_by_target?.[target]);
      if (tolerance === null) throw new Error(`目标 ${target} 的工程误差阈值必须是正数`);
      tolerances[target] = tolerance;
    }
    thresholds.engineering_tolerance_by_target = tolerances;

    const now = new Date().toISOString();
    const previous = this.activeConfig(modelRegistryId);
    const frozenCount = Number((db.prepare(
      'SELECT COUNT(*) n FROM ml_readiness_configuration WHERE model_registry_id=? AND capability=?',
    ).get(modelRegistryId, CAPABILITY) as { n: number }).n) + 1;
    const configVersion = `product-v${frozenCount}-${now.replace(/[^0-9]/g, '').slice(0, 14)}`;
    const insert = db.transaction(() => {
      if (previous) {
        db.prepare('UPDATE ml_readiness_configuration SET active=0 WHERE id=?').run(previous.id);
        auditRepository.writeAuditLog({
          action_code: 'ML_READINESS_THRESHOLDS_SUPERSEDED', action_target_type: 'ml_readiness_configuration',
          action_target_id: previous.id, operator_name: actor.name,
          detail_json: JSON.stringify({ model_registry_id: modelRegistryId, superseded_by_reason: reason }),
        });
      }
      const id = Number(db.prepare(`INSERT INTO ml_readiness_configuration
        (process_code,model_registry_id,model_schema_version,capability,config_version,thresholds_json,
         source_action,created_by_user_id,created_by_name,created_at,active)
        VALUES (?,?,?,?,?,?,?,?,?,?,1)`).run(
        model.process_code, modelRegistryId, model.model_version, CAPABILITY, configVersion,
        JSON.stringify(thresholds), `PRODUCT_FREEZE:${reason}`.slice(0, 500), actor.userId, actor.name, now,
      ).lastInsertRowid);
      auditRepository.writeAuditLog({
        action_code: 'ML_READINESS_THRESHOLDS_FROZEN', action_target_type: 'ml_readiness_configuration',
        action_target_id: id, operator_name: actor.name,
        detail_json: JSON.stringify({ model_registry_id: modelRegistryId, config_version: configVersion, reason, thresholds }),
      });
      return id;
    });
    const newId = insert();
    const created = this.activeConfig(modelRegistryId);
    if (!created || created.id !== newId) throw new Error('门槛冻结后未能读回生效配置');
    return created;
  }
}

export const mlReadinessConfigService = new MlReadinessConfigService();
