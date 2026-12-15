/**
 * ai-orchestrator-service.ts — AI 编排器
 *
 * Phase 8 Stage 2 · 8.4
 *
 * 职责：
 *   1. 读取路由配置 (GD-3 ai_routing_config) + 任务信号 (trust/ood/confidence)
 *   2. 产出路由决策 OrchestratorDecision (GD-1)
 *   3. 按决策选择目标 provider，写入 modelConfigService 使下一次 callExternalModel 走正确路径
 *   4. 决策过程写入 GD-5 血缘（由调用方写，此处返回决策供写）
 *
 * 不直接调用 callExternalModel — 保持现有调用链不变，只选 provider。
 * 现有 model:enqueue → 队列 → callExternalModel 流程无需改动。
 */
import type { OrchestratorDecision, OrchestratorInput, RoutingPolicy, BrainType, EscalationReason } from '../shared/types/ai-envelope';
import { routingPolicyRepository } from '../repositories/routing-policy-repository';
import type { RoutingConfig } from '../repositories/routing-policy-repository';

export interface OrchestratorStatus {
  effective_policy: RoutingPolicy;
  declared_policy: RoutingPolicy;
  local_available: boolean;
  interactive_provider_id: string | null;
  deep_provider_id: string | null;
  cloud_provider_id: string | null;
  require_outbound_approval: boolean;
  thresholds: {
    trust: number;
    confidence: number;
    ood_states: string[];
    escalate_on_rule_violation: boolean;
  };
}

class AIOrchestratorService {
  /**
   * 纯决策函数（无副作用）。
   * 根据路由配置 + 任务信号产出路由决策。
   * 调用方可先调 `decide()` 预览，再调 `applyDecision()` 执行。
   */
  decide(input: OrchestratorInput): OrchestratorDecision {
    return this._decideFromConfig(input, this._getEffectiveConfig(input.forced_policy ?? null));
  }

  /** 仅配置模拟：假定该交互槽可选，不代表已启用、已联网或推理成功。 */
  previewInteractiveProvider(providerId: string): OrchestratorDecision | null {
    const raw = routingPolicyRepository.readExistingConfig();
    if (!raw || !['local_only', 'cloud_only', 'hybrid'].includes(raw.policy)
        || !Number.isFinite(raw.trust_escalation_threshold)
        || raw.trust_escalation_threshold < 0 || raw.trust_escalation_threshold > 1
        || !raw.ood_escalation_states.every(s => ['in_dist', 'near_boundary', 'out_of_dist'].includes(s))) return null;
    // 显式的交互位使 hasLocal 为真；本次 input 不会走 deep 或真实云端调用。
    return this._decideFromConfig(
      { task_id: 0, interactive: true, trust_score: 0.9, ood_status: 'in_dist' },
      { ...raw, interactive_provider_id: providerId, effectivePolicy: raw.policy },
    );
  }

  private _decideFromConfig(
    input: OrchestratorInput, cfg: RoutingConfig & { effectivePolicy: RoutingPolicy },
  ): OrchestratorDecision {
    const policy = cfg.effectivePolicy;

    // ── 模式 A：cloud_only（现状零改动）──────────────────────────────────────
    if (policy === 'cloud_only') {
      return {
        routing_mode: 'cloud_only',
        route_path: ['xgboost', 'cloud_llm'],
        selected_local_provider_id: null,
        will_escalate: true,
        escalation_reason: null,
        explanation: '当前策略为 cloud_only，直接使用云端模型（现有模式 A 行为）',
      };
    }

    // ── 模式 B：local_only ───────────────────────────────────────────────────
    if (policy === 'local_only') {
      const localId = input.interactive
        ? cfg.interactive_provider_id
        : cfg.deep_provider_id;
      return {
        routing_mode: 'local_only',
        route_path: ['xgboost', 'local_llm'],
        selected_local_provider_id: localId,
        will_escalate: false,
        escalation_reason: null,
        explanation: `本地专属模式，使用 ${input.interactive ? '交互' : '深度'}本地模型`,
      };
    }

    // ── 模式 C：hybrid — 检查升级条件 ────────────────────────────────────────
    if (input.manual_override === 'force_cloud') {
      return {
        routing_mode: 'hybrid',
        route_path: ['xgboost', 'cloud_llm'],
        selected_local_provider_id: null,
        will_escalate: true,
        escalation_reason: 'manual_override',
        explanation: '操作员手动强制升级到云端模型',
      };
    }
    if (input.manual_override === 'force_local') {
      const localId = input.interactive ? cfg.interactive_provider_id : cfg.deep_provider_id;
      return {
        routing_mode: 'hybrid',
        route_path: ['xgboost', 'local_llm'],
        selected_local_provider_id: localId,
        will_escalate: false,
        escalation_reason: null,
        explanation: '操作员手动强制使用本地模型',
      };
    }

    // 自动升级判断（按优先级）
    const escalation = this._checkEscalation(input, cfg);
    if (escalation) {
      return {
        routing_mode: 'hybrid',
        route_path: ['xgboost', 'local_llm', 'cloud_llm'],
        selected_local_provider_id: null,
        will_escalate: true,
        escalation_reason: escalation.reason,
        explanation: escalation.explanation,
      };
    }

    // 本地可直出
    const localId = input.interactive ? cfg.interactive_provider_id : cfg.deep_provider_id;
    return {
      routing_mode: 'hybrid',
      route_path: ['xgboost', 'local_llm'],
      selected_local_provider_id: localId,
      will_escalate: false,
      escalation_reason: null,
      explanation: `trust_score (${input.trust_score?.toFixed(2) ?? '—'}) ≥ 阈值，工况分布内，使用本地模型直出`,
    };
  }

  /**
   * 获取当前活跃 provider 的微调元数据（GD-7），供血缘记录使用。
   * 若为微调模型，返回 finetune_info；否则返回 null。
   */
  getFinetuneInfo(providerId: string | null): Record<string, unknown> | null {
    if (!providerId) return null;
    try {
      const { modelConfigService: mcs } = require('./model-config-service') as typeof import('./model-config-service');
      const provider = mcs.getProvider(providerId);
      if (!provider?.is_finetuned) return null;
      return {
        is_finetuned: true,
        base_model: provider.base_model ?? null,
        finetune_method: provider.finetune_method ?? null,
        finetune_corpus_range: provider.finetune_corpus_range ?? null,
        finetune_date: provider.finetune_date ?? null,
      };
    } catch { return null; }
  }

  /**
   * 应用决策：将选定的 provider 设置为活跃 provider，
   * 使下一次 callExternalModel / 队列执行走正确路径。
   * 返回是否成功切换。
   */
  applyDecision(decision: OrchestratorDecision): { applied: boolean; reason?: string } {
    try {
      const { modelConfigService } = require('./model-config-service') as typeof import('./model-config-service');
      const cfg = this._getEffectiveConfig(null);

      if (decision.will_escalate) {
        // 云端路径：切到 cloud provider
        const cloudId = cfg.cloud_provider_id;
        if (cloudId) {
          const ok = modelConfigService.setDefaultProvider(cloudId);
          return { applied: ok, reason: ok ? undefined : `cloud provider ${cloudId} 未找到` };
        }
        // 无 cloud_provider_id 时不切换（使用当前默认 cloud provider）
        return { applied: true, reason: '使用当前活跃云端 provider' };
      } else {
        // 本地路径：切到指定 local provider
        const localId = decision.selected_local_provider_id;
        if (localId) {
          const ok = modelConfigService.setDefaultProvider(localId);
          return { applied: ok, reason: ok ? undefined : `local provider ${localId} 未找到` };
        }
        return { applied: false, reason: '未指定 local provider' };
      }
    } catch (e) {
      return { applied: false, reason: (e as Error).message };
    }
  }

  /**
   * 获取编排器当前状态（前端状态栏 + 任务卡路由预告用）。
   */
  getStatus(): OrchestratorStatus {
    const cfg = this._getEffectiveConfig(null);
    return {
      effective_policy: cfg.effectivePolicy,
      declared_policy: cfg.policy,
      local_available: cfg.local_available,
      interactive_provider_id: cfg.interactive_provider_id,
      deep_provider_id: cfg.deep_provider_id,
      cloud_provider_id: cfg.cloud_provider_id,
      require_outbound_approval: cfg.require_outbound_approval,
      thresholds: {
        trust: cfg.trust_escalation_threshold,
        confidence: cfg.confidence_escalation_threshold,
        ood_states: cfg.ood_escalation_states as unknown as string[],
        escalate_on_rule_violation: cfg.escalate_on_rule_violation,
      },
    };
  }

  // ── 私有方法 ───────────────────────────────────────────────────────────────

  private _getEffectiveConfig(forcedPolicy: RoutingPolicy | null): RoutingConfig & {
    effectivePolicy: RoutingPolicy;
    local_available: boolean;
  } {
    const raw = routingPolicyRepository.getConfig();
    // 2026-06-09：任务级锁定策略优先于全局 ai_routing_config.policy——
    // 敏感/核心任务在创建时锁定后，不受他人事后切换全局开关影响（安全收紧）。
    const declaredPolicy: RoutingPolicy = forcedPolicy ?? raw.policy;

    // GD-3 provider 解析：显式配置优先；未配置时回退到「任一启用的本地/云端 provider」。
    // 这样用户只要在「模型接口配置」启用了本地模型，选 local_only/hybrid 即可生效，
    // 无需再到设置里手动指定交互/深度 provider（避免「选了本地仍降级云端」的困惑）。
    let enabledLocalId: string | null = null;
    let enabledCloudId: string | null = null;
    try {
      const { modelConfigService } = require('./model-config-service') as typeof import('./model-config-service');
      enabledLocalId = modelConfigService.findEnabledProviderByType('local')?.id ?? null;
      enabledCloudId = modelConfigService.findEnabledProviderByType('cloud')?.id ?? null;
    } catch { /* provider 读取失败时退回纯显式配置 */ }

    const interactive_provider_id = raw.interactive_provider_id || enabledLocalId;
    const deep_provider_id        = raw.deep_provider_id        || enabledLocalId;
    const cloud_provider_id       = raw.cloud_provider_id       || enabledCloudId;

    const hasLocal = !!(interactive_provider_id || deep_provider_id);
    // GD-3 守卫：无任何可用本地 provider 时强制 cloud_only（即便任务锁定了 local_only/hybrid，
    // 仍不能凭空造出本地 provider——安全保守原则：宁可云端脱敏，不可裸发本地不存在的通道）
    const effectivePolicy: RoutingPolicy = hasLocal ? declaredPolicy : 'cloud_only';
    return {
      ...raw,
      policy: declaredPolicy,
      interactive_provider_id,
      deep_provider_id,
      cloud_provider_id,
      effectivePolicy,
      local_available: hasLocal,
    };
  }

  private _checkEscalation(
    input: OrchestratorInput,
    cfg: RoutingConfig & { effectivePolicy: RoutingPolicy },
  ): { reason: EscalationReason; explanation: string } | null {
    // 1. trust_score 不足
    if (input.trust_score !== null && input.trust_score !== undefined) {
      if (input.trust_score < cfg.trust_escalation_threshold) {
        return {
          reason: 'low_trust',
          explanation: `trust_score (${input.trust_score.toFixed(2)}) < 阈值 (${cfg.trust_escalation_threshold})，升级到云端`,
        };
      }
    } else {
      // 无信号时保守升级（新任务/无模型）
      return {
        reason: 'low_trust',
        explanation: '无 trust_score 信号（可能无训练模型），保守升级到云端',
      };
    }

    // 2. OOD 状态
    const oodStates = cfg.ood_escalation_states as unknown as string[];
    if (input.ood_status && oodStates.includes(input.ood_status as string)) {
      return {
        reason: 'ood',
        explanation: `工况 OOD 状态 "${input.ood_status}" 在升级触发列表中，升级到云端`,
      };
    }

    // 3. 规则拦截
    if (cfg.escalate_on_rule_violation && input.rule_violations && input.rule_violations > 0) {
      return {
        reason: 'rule_violation',
        explanation: `规则引擎拦截 ${input.rule_violations} 条约束，升级到云端`,
      };
    }

    // 4. confidence_score 不足
    if (input.confidence_score !== null && input.confidence_score !== undefined) {
      if (input.confidence_score < cfg.confidence_escalation_threshold) {
        return {
          reason: 'low_confidence',
          explanation: `confidence_score (${input.confidence_score.toFixed(2)}) < 阈值 (${cfg.confidence_escalation_threshold})，升级到云端`,
        };
      }
    }

    return null;
  }
}

export const aiOrchestratorService = new AIOrchestratorService();
