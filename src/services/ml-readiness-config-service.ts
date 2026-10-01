import { getDatabase } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';
import { GovernanceError, governanceService } from './governance-service';
import { mlEngineThresholdRegistry } from './ml-engine-threshold-registry';
import { isProductionMode } from './runtime-mode-service';
import {
  runnableMinimumOf,
  productionDimensionsOf,
  CAPABILITY_GATE_DEFINITIONS,
  type CapabilityKey,
} from './capability-gate-contract';

function capabilityLabelOf(key: CapabilityKey): string {
  return CAPABILITY_GATE_DEFINITIONS.find(item => item.key === key)?.label || key;
}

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
  /**
   * V6.7 J63：**该能力证据口径的生产充分下限**（与 `runnableMinimum` 同坐标系，只是更高）。
   *
   * 此前这个字段不在冻结入口里，而读取方 `ml-readiness-service.normalizeThresholds`
   * 把它列为必填（`min_effective_samples <= 0` 即 return null，fail-closed）⇒
   * 产品冻结出来的门槛**读不回来**，8 项能力门的 `production_ready` 恒 false；
   * 而 seed-factory 会替产品补写它，所以演示语料里一切正常、真客户环境全瞎。
   *
   * 由谁定：与其他门槛同一个人——**冻结人（已认证、且不得是训练发起人）**。
   * 与 runnableMinimum 的关系：**不得低于它**。生产充分线低于算法可运行下限是自相矛盾的，
   * 而且允许低于就等于用一份配置把技术下限架空。
   */
  min_effective_samples: number;
  min_independent_batches: number;
  min_time_span_days: number;
  min_raw_material_domains: number;
  min_operating_domains: number;
  /** V6.7 J69：只有声明了 `perTargetLabels` 的能力需要（其余能力传了会被拒）。 */
  min_verified_labels_per_target?: number;
  /** V6.7 J69：只有声明了 `oodRate` 的能力需要（其余能力传了会被拒）。 */
  max_ood_rate?: number;
  /** D1：负责人依据本厂真实时间/批次回测基线冻结；不提供产品默认值。 */
  min_interval_coverage?: number | null;
  /** V6.7 J69：同上，按能力声明要求。 */
  target_fields?: string[];
  engineering_tolerance_by_target?: Record<string, number>;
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

/**
 * 冻结入口的**默认**能力键。
 *
 * V6.7 J69 之前它是唯一支持的能力（写死在这里），另外 7 项因此没有任何地方
 * 能冻结生产门槛、`production_ready` 结构性恒 false；而 seed-factory 会替它们补写，
 * 所以演示语料里一切正常。现在它只是「不指定 capability 时的默认值」，8 项全部可冻。
 */
const DEFAULT_CAPABILITY: CapabilityKey = 'model_qualification';

function positiveNumber(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export class MlReadinessConfigService {
  /** 某模型当前生效的冻结门槛（没有就是 null —— 资格评估据此 fail-closed）。 */
  activeConfig(modelRegistryId: number, capability: CapabilityKey = DEFAULT_CAPABILITY): FrozenReadinessConfig | null {
    const db = getDatabase();
    const row = db.prepare(`SELECT id,process_code,model_registry_id,model_schema_version,capability,
        config_version,thresholds_json,created_by_name,created_at,active
      FROM ml_readiness_configuration
      WHERE model_registry_id=? AND capability=? AND active=1
      ORDER BY created_at DESC,id DESC LIMIT 1`).get(modelRegistryId, capability) as
      (Omit<FrozenReadinessConfig, 'thresholds'> & { thresholds_json: string }) | undefined;
    if (!row) return null;
    let thresholds: Record<string, unknown> = {};
    try { thresholds = JSON.parse(row.thresholds_json) as Record<string, unknown>; } catch { thresholds = {}; }
    const { thresholds_json: _ignored, ...rest } = row;
    return { ...rest, thresholds };
  }

  /**
   * 该模型**训练收据里声明的目标字段**（只读）。
   *
   * V6.7 J69 装机复验照出来的：需要逐目标标签的能力（`ml_train` / `model_qualification`），
   * 冻结时必须给 `target_fields`，而界面模板在"没有旧门槛"时给的是**空数组** ⇒
   * 用户照模板填必被拒（「必须至少为一个目标字段声明门槛」）。
   * 那些目标就在训练收据里、产品完全知道——**不该让用户自己去别处查**
   * （「每层只说缺什么、不说去哪补」正是本仓库反复吃亏的形态）。
   */
  declaredTargets(modelRegistryIdRaw: unknown): string[] {
    const modelRegistryId = Number(modelRegistryIdRaw);
    if (!Number.isSafeInteger(modelRegistryId) || modelRegistryId <= 0) return [];
    const row = getDatabase().prepare(`SELECT run.training_config_json AS cfg
      FROM ml_model_registry registry
      INNER JOIN model_training_runs run ON run.id=registry.training_run_evidence_id
      WHERE registry.id=?`).get(modelRegistryId) as { cfg: string | null } | undefined;
    if (!row) return [];
    try {
      const config = JSON.parse(row.cfg || '{}') as { target_field_codes?: unknown };
      return Array.isArray(config.target_field_codes)
        ? Array.from(new Set(config.target_field_codes.map(String).map(x => x.trim()).filter(Boolean)))
        : [];
    } catch { return []; }
  }

  /**
   * 冻结一组门槛。旧的生效配置会被停用并在审计里留下"被谁、因为什么取代"。
   * 返回新配置行。
   */
  freeze(
    modelRegistryIdRaw: unknown,
    input: ReadinessThresholdInput,
    actor: ReadinessConfigActor,
    capability: CapabilityKey = DEFAULT_CAPABILITY,
  ): FrozenReadinessConfig {
    // V6.7 J69：生产门的维度由契约声明，读写两侧共用同一份——
    // 冻结入口不再对所有能力一律强求 target_fields / OOD。
    const dimensions = productionDimensionsOf(capability);
    if (!dimensions) throw new Error(`能力 ${capability} 不在能力门契约里，无法冻结生产门槛`);
    const capabilityLabel = capabilityLabelOf(capability);
    const modelRegistryId = Number(modelRegistryIdRaw);
    if (!Number.isSafeInteger(modelRegistryId) || modelRegistryId <= 0) throw new Error('modelId 必须是正整数');
    const db = getDatabase();
    const model = db.prepare(`SELECT registry.process_code, registry.model_version, registry.training_run_evidence_id,
        run.training_config_json, run.created_by_user_id, run.created_at AS training_created_at
      FROM ml_model_registry registry
      INNER JOIN model_training_runs run ON run.id=registry.training_run_evidence_id
      WHERE registry.id=?`).get(modelRegistryId) as {
        process_code: string; model_version: string; training_run_evidence_id: number;
        training_config_json: string | null; created_by_user_id: number | null; training_created_at: string;
      } | undefined;
    if (!model) throw new Error('模型注册记录不存在');

    if (!Number.isSafeInteger(actor.userId) || actor.userId <= 0) {
      throw new GovernanceError('GOV_IDENTIFIED_ACTOR_REQUIRED', '冻结门槛必须使用已认证的用户身份');
    }
    if (!Number.isSafeInteger(model.created_by_user_id) || Number(model.created_by_user_id) <= 0) {
      throw new GovernanceError('GOV_TRAINER_IDENTITY_REQUIRED',
        '训练收据没有记录发起人，无法判定"定门槛的人 ≠ 训练者"，冻结已阻断');
    }
    // R13（2026-09-28 负责人裁定，R12 推广到模型治理）：单机产品不设第二审批人——训练者本人可做此步，不再拒绝；如实记录是否本人复核（审计 + 界面标注），客观质量门不变。
    // 本步操作人已随记录保存，是否本人复核由界面按「操作人 = 训练者」推导标注；训练者身份缺失照旧 fail-closed
    governanceService.assertResourceAccess(actor,
      { action: 'VALIDATE', resource_type: 'MODEL_VALIDATION', resource_id: String(modelRegistryId) });
    // V6.8 S3-2（R22 / S3-b）：数据引擎（系统账号）的冻结必须是「训练前预注册」的兑现——
    // 预注册行登记时间早于训练收据、且冻结内容与该行逐项一致；晚于训练的预注册等于事后补写，一律拒绝。
    // 只对系统账号强制；人工路径（研发 / 受控档）不变，仍是冻结人 + 依据 + 审计。
    const actorKind = (db.prepare('SELECT account_kind FROM users WHERE id=?').get(actor.userId) as { account_kind?: string } | undefined)?.account_kind;
    if (actorKind === 'system') {
      mlEngineThresholdRegistry.assertSystemFreezeMatchesPreRegistration(
        model.process_code, capability, model.training_created_at, input as unknown as Record<string, unknown>);
    }

    const reason = String(input?.reason ?? '').trim();
    if (!reason) throw new Error('必须写明这组门槛的依据（写入审计，事后可复核）');

    // V6.7 J69：逐目标标签这一维**按能力声明**要求。
    // `clustering` / `dag` / `corpus_export` 之流没有"模型目标"可言，
    // 以前一律强求 target_fields ⇒ 它们根本冻不出合法门槛，生产就绪结构性恒 false。
    const targets = Array.from(new Set((input?.target_fields || []).map(String).map(x => x.trim()).filter(Boolean)));
    if (dimensions.perTargetLabels) {
      // 目标必须是这个模型真的在预测的目标。
      let declaredTargets: string[] = [];
      try {
        const config = JSON.parse(model.training_config_json || '{}') as { target_field_codes?: unknown };
        declaredTargets = Array.isArray(config.target_field_codes) ? config.target_field_codes.map(String) : [];
      } catch { declaredTargets = []; }
      if (declaredTargets.length === 0) throw new Error('训练收据未声明目标字段，无法校验门槛覆盖的目标');
      // 阻断要**指名下一步**：告诉用户可选的目标有哪些，别让人自己去别处查。
      if (targets.length === 0) {
        throw new Error(`能力「${capabilityLabel}」的生产门按目标字段逐一判定，`
          + `必须至少为一个目标字段声明门槛。该模型的目标是：${declaredTargets.join('、')}`);
      }
      const unknownTargets = targets.filter(t => !declaredTargets.includes(t));
      if (unknownTargets.length > 0) {
        throw new Error(`目标字段不在该模型的训练目标里：${unknownTargets.join('、')}`
          + `（模型的目标是：${declaredTargets.join('、')}）`);
      }
    } else if (targets.length > 0) {
      // 不要这一维却传了目标：契约与输入不一致，宁可报错也不静默吞掉
      throw new Error(`能力「${capabilityLabel}」的生产门不按目标字段逐一判定，不应声明 target_fields`);
    }

    // 五维共有 + 逐目标标签那一维按声明要求。
    const numbers: Array<[keyof ReadinessThresholdInput, string]> = [
      // V6.7 J63：min_effective_samples 必须在这张表里——它是读取方的必填项，
      // 漏了它冻结出来的门槛就读不回来（production_ready 恒 false）。
      ['min_effective_samples', '有效证据下限'],
      ['min_independent_batches', '独立批次数'], ['min_time_span_days', '时间跨度（天）'],
      ['min_raw_material_domains', '原料域覆盖'], ['min_operating_domains', '工况域覆盖'],
    ];
    if (dimensions.perTargetLabels) numbers.push(['min_verified_labels_per_target', '每目标已核验标签数']);
    const thresholds: Record<string, unknown> = {
      version: 'product-frozen-v1', process_code: model.process_code, capability,
      model_registry_id: modelRegistryId, model_schema_version: model.model_version,
      target_fields: targets,
    };
    for (const [key, label] of numbers) {
      const value = positiveNumber(input?.[key]);
      if (value === null) throw new Error(`${label}门槛必须是正数`);
      thresholds[key] = value;
    }
    // V6.7 J63：生产充分线不得低于算法可运行下限——低于它就等于用配置把技术下限架空。
    const runnableMinimum = runnableMinimumOf(capability);
    if (runnableMinimum === null) {
      throw new Error(`能力 ${capability} 不在能力门契约里，无法校验生产充分线`);
    }
    if (Number(thresholds.min_effective_samples) < runnableMinimum) {
      throw new Error(`有效证据下限（${thresholds.min_effective_samples}）不得低于该能力的算法可运行下限 ${runnableMinimum}`
        + '——生产充分线低于技术下限是自相矛盾的');
    }

    // V6.7 J69：OOD 这一维同样按声明要求。读取方对"不要这一维却冻了 OOD 上限"是
    // fail-closed 的，所以这里也必须**不写**这个键，不能顺手塞个 0。
    if (dimensions.oodRate) {
      const maxOod = Number(input?.max_ood_rate);
      if (!Number.isFinite(maxOod) || maxOod < 0 || maxOod > 1) throw new Error('OOD 上限必须在 0~1 之间');
      thresholds.max_ood_rate = maxOod;
    } else if (input?.max_ood_rate != null) {
      throw new Error(`能力「${capabilityLabel}」的生产门不判 OOD 率，不应声明 max_ood_rate`);
    }
    if (capability === 'model_qualification') {
      const rawCoverage = input?.min_interval_coverage;
      if (rawCoverage == null && isProductionMode(db)) {
        throw new Error('生产模型资格必须先由负责人根据本厂真实回测冻结区间覆盖率下限；当前没有默认值');
      }
      if (rawCoverage != null) {
        const minCoverage = Number(rawCoverage);
        if (!Number.isFinite(minCoverage) || minCoverage <= 0 || minCoverage > 1) {
          throw new Error('区间覆盖率下限必须大于 0 且不超过 1；请依据真实时间/批次回测设定');
        }
        thresholds.min_interval_coverage = minCoverage;
      }
    } else if (input?.min_interval_coverage != null) {
      throw new Error(`能力「${capabilityLabel}」不适用模型上岗区间覆盖率门槛`);
    }
    // 工程误差阈值只对逐目标判定的能力有语义（它是"这个目标算不算准"的口径）。
    if (dimensions.perTargetLabels) {
      const tolerances: Record<string, number> = {};
      for (const target of targets) {
        const tolerance = positiveNumber(input?.engineering_tolerance_by_target?.[target]);
        if (tolerance === null) throw new Error(`目标 ${target} 的工程误差阈值必须是正数`);
        tolerances[target] = tolerance;
      }
      thresholds.engineering_tolerance_by_target = tolerances;
    }

    const now = new Date().toISOString();
    const previous = this.activeConfig(modelRegistryId, capability);
    const frozenCount = Number((db.prepare(
      'SELECT COUNT(*) n FROM ml_readiness_configuration WHERE model_registry_id=? AND capability=?',
    ).get(modelRegistryId, capability) as { n: number }).n) + 1;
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
        model.process_code, modelRegistryId, model.model_version, capability, configVersion,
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
    const created = this.activeConfig(modelRegistryId, capability);
    if (!created || created.id !== newId) throw new Error('门槛冻结后未能读回生效配置');
    return created;
  }
}

export const mlReadinessConfigService = new MlReadinessConfigService();
