import { settingsRepository } from '../../repositories/settings-repository';
import { taskRepository } from '../../repositories/task-repository';
import { resolveLocalOnlyLock } from '../routing-lock';
import { assertNoOutboundIdentityLeaks } from './outbound-identity-projection';
import { inspectOutboundPolicyCoverage } from './outbound-policy-coverage';

interface OutboundTaskPolicy {
  forced_routing_policy?: string | null;
  outbound_permission?: boolean | number | null;
}

export function readOutboundPrivacyBudget() {
  const today = new Date().toISOString().slice(0, 10);
  const previous = settingsRepository.get('dp_budget_last_date');
  const recorded = Number.parseInt(settingsRepository.get('dp_budget_used_today') || '0', 10);
  const used = previous === today && Number.isFinite(recorded) ? Math.max(0, recorded) : 0;
  const configured = Number.parseInt(settingsRepository.get('dp_budget_daily_limit') || '100', 10);
  const limit = Number.isFinite(configured) && configured > 0 ? configured : 100;
  return { day: today, used, limit, remaining: Math.max(0, limit - used) };
}

export function consumeOutboundPrivacyBudget(units: number): void {
  if (!Number.isInteger(units) || units <= 0) return;
  const { day, used } = readOutboundPrivacyBudget();
  settingsRepository.set('dp_budget_last_date', day);
  settingsRepository.set('dp_budget_used_today', String(used + units));
}

/** Shared entry conditions. Inspect the exact outgoing payload again at the transport boundary. */
export function prepareAuthorizedOutboundEnvelope(task: OutboundTaskPolicy, units: number, mayRequestApproval = false) {
  const localLock = resolveLocalOnlyLock(task);
  if (localLock) return { ok: false as const, code: 'ROUTING_LOCAL_ONLY' as const, reason: localLock.reason, message: localLock.message };
  if (!(task.outbound_permission === 1 || task.outbound_permission === true) && !mayRequestApproval) {
    return { ok: false as const, code: 'OUTBOUND_PERMISSION_REQUIRED' as const, message: '任务未完成外发确认，禁止外发' };
  }
  let budget: ReturnType<typeof readOutboundPrivacyBudget>;
  try {
    budget = readOutboundPrivacyBudget();
  } catch {
    return { ok: false as const, code: 'DP_BUDGET_UNAVAILABLE' as const, message: '无法确认差分隐私预算，已阻断外发' };
  }
  if (budget.remaining < units) {
    return {
      ok: false as const, code: 'DP_BUDGET_EXHAUSTED' as const, budget,
      message: units > 1
        ? `差分隐私预算不足（本次需 ${units} 次额度，今日剩余 ${budget.remaining}/${budget.limit}，明日重置）`
        : `差分隐私预算已耗尽（今日已调用 ${budget.used}/${budget.limit} 次，明日重置）`,
    };
  }
  return { ok: true as const, budget };
}

/** Invoke only after exact-body approval and its post-review checks. */
export function recordReviewedOutboundPermission(taskId: number, mayGrantPermission: boolean): void {
  const task = taskRepository.getTaskById(taskId);
  if (!task) throw new Error('任务已不存在，已阻断外发');
  const authorization = prepareAuthorizedOutboundEnvelope(task, 1, mayGrantPermission);
  if (!authorization.ok) throw new Error(`${authorization.code}：${authorization.message}`);
  if (task.outbound_permission) return;
  if (!mayGrantPermission || !taskRepository.updateTask(taskId, { outbound_permission: true })) {
    throw new Error('OUTBOUND_PERMISSION_REQUIRED：任务外发授权已撤回，已阻断');
  }
}

export function inspectAuthorizedOutboundBody(taskId: number, payload: unknown, route: 'direct' | 'cdp') {
  assertNoOutboundIdentityLeaks(taskId, payload, route);
  return inspectOutboundPolicyCoverage(taskId, payload);
}
