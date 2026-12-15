/**
 * routing-policy-repository.ts — T1 ai_routing_config 数据访问层
 *
 * Phase 8 Stage 0 · GD-3：路由策略 = 数据（不是代码）
 * 单活动行（config_key='active'），UPSERT 写入，getConfig() 始终返回有效配置。
 * effectivePolicy() 增加守卫：无 local provider 时强制返回 'cloud_only'。
 */
import { getDatabase } from '../main/database';
import type { RoutingPolicy, OodStatus } from '../shared/types/ai-envelope';

export interface RoutingConfig {
  id: number;
  config_key: string;
  policy: RoutingPolicy;
  trust_escalation_threshold: number;
  confidence_escalation_threshold: number;
  ood_escalation_states: OodStatus[];
  escalate_on_rule_violation: boolean;
  interactive_provider_id: string | null;
  deep_provider_id: string | null;
  cloud_provider_id: string | null;
  require_outbound_approval: boolean;
  local_timeout_ms: number;
  /** P3-1：调用模式。single=单段；two_stage=诊断+开方两段式。 */
  call_mode: 'single' | 'two_stage';
  /** G7：LLM 工具调用回路开关（agentic，≤2 轮只读工具，默认关闭）。 */
  tool_loop_enabled: boolean;
  updated_at: string;
  updated_by: string | null;
}

type RoutingConfigRow = Omit<RoutingConfig, 'ood_escalation_states' | 'escalate_on_rule_violation' | 'require_outbound_approval' | 'tool_loop_enabled'> & {
  ood_escalation_states: string;
  escalate_on_rule_violation: number;
  require_outbound_approval: number;
  tool_loop_enabled: number;
};

const DEFAULTS: Omit<RoutingConfig, 'id' | 'updated_at' | 'updated_by'> = {
  config_key: 'active',
  policy: 'cloud_only',
  trust_escalation_threshold: 0.60,
  confidence_escalation_threshold: 0.50,
  ood_escalation_states: ['out_of_dist'],
  escalate_on_rule_violation: true,
  interactive_provider_id: null,
  deep_provider_id: null,
  cloud_provider_id: null,
  require_outbound_approval: true,
  local_timeout_ms: 120000,
  call_mode: 'single',
  tool_loop_enabled: false,
};

function mapRow(row: RoutingConfigRow): RoutingConfig {
  return {
    ...row,
    ood_escalation_states: row.ood_escalation_states
      ? (row.ood_escalation_states.split(',').map(s => s.trim()) as OodStatus[])
      : ['out_of_dist'],
    escalate_on_rule_violation: row.escalate_on_rule_violation === 1,
    require_outbound_approval: row.require_outbound_approval === 1,
    // 旧库无该列时（迁移前快照）COALESCE 到 'single'
    call_mode: (row.call_mode === 'two_stage' ? 'two_stage' : 'single'),
    // G7：旧库无该列时 COALESCE 到 false（默认关闭）
    tool_loop_enabled: row.tool_loop_enabled === 1,
  };
}

export class RoutingPolicyRepository {
  /** 预览不得在空库初始化活动行。 */
  readExistingConfig(): RoutingConfig | null {
    const row = getDatabase().prepare(
      `SELECT * FROM ai_routing_config WHERE config_key = 'active'`
    ).get() as RoutingConfigRow | undefined;
    return row ? mapRow(row) : null;
  }

  /** 常规读口保持首次访问初始化 cloud_only 的语义。 */
  getConfig(): RoutingConfig {
    return this.readExistingConfig() ?? this.setConfig({}, 'system_init');
  }

  /**
   * 更新路由配置（UPSERT，只传需要改的字段）。
   * @param patch  部分字段更新（omit id / config_key / updated_at / updated_by）
   * @param operator 操作人（写审计用）
   */
  setConfig(
    patch: Partial<Omit<RoutingConfig, 'id' | 'config_key' | 'updated_at' | 'updated_by'>>,
    operator: string
  ): RoutingConfig {
    const db = getDatabase();
    const current = (db.prepare(
      `SELECT * FROM ai_routing_config WHERE config_key = 'active'`
    ).get() as RoutingConfigRow | undefined);

    const base = current ? mapRow(current) : { ...DEFAULTS, id: 0, updated_at: '', updated_by: null };
    const merged = { ...base, ...patch };

    db.prepare(`
      INSERT INTO ai_routing_config
        (config_key, policy, trust_escalation_threshold, confidence_escalation_threshold,
         ood_escalation_states, escalate_on_rule_violation, interactive_provider_id,
         deep_provider_id, cloud_provider_id, require_outbound_approval, local_timeout_ms,
         call_mode, tool_loop_enabled, updated_at, updated_by)
      VALUES ('active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?)
      ON CONFLICT(config_key) DO UPDATE SET
        policy                          = excluded.policy,
        trust_escalation_threshold      = excluded.trust_escalation_threshold,
        confidence_escalation_threshold = excluded.confidence_escalation_threshold,
        ood_escalation_states           = excluded.ood_escalation_states,
        escalate_on_rule_violation      = excluded.escalate_on_rule_violation,
        interactive_provider_id         = excluded.interactive_provider_id,
        deep_provider_id                = excluded.deep_provider_id,
        cloud_provider_id               = excluded.cloud_provider_id,
        require_outbound_approval       = excluded.require_outbound_approval,
        local_timeout_ms                = excluded.local_timeout_ms,
        call_mode                       = excluded.call_mode,
        tool_loop_enabled               = excluded.tool_loop_enabled,
        updated_at                      = excluded.updated_at,
        updated_by                      = excluded.updated_by
    `).run(
      merged.policy,
      merged.trust_escalation_threshold,
      merged.confidence_escalation_threshold,
      Array.isArray(merged.ood_escalation_states) ? merged.ood_escalation_states.join(',') : String(merged.ood_escalation_states),
      merged.escalate_on_rule_violation ? 1 : 0,
      merged.interactive_provider_id ?? null,
      merged.deep_provider_id ?? null,
      merged.cloud_provider_id ?? null,
      merged.require_outbound_approval ? 1 : 0,
      merged.local_timeout_ms,
      merged.call_mode === 'two_stage' ? 'two_stage' : 'single',
      merged.tool_loop_enabled ? 1 : 0,
      operator,
    );
    return this.getConfig();
  }
}

export const routingPolicyRepository = new RoutingPolicyRepository();
