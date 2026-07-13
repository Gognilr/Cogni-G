import { getDatabase } from '../main/database';
import { WorkflowActor } from './workflow-service';

/** 单机专家的复核事实：同一操作者是自复核，不得伪称为独立复核。 */
export type ReviewMode = 'self_check' | 'independent_review';

export type ReviewScope = 'experiment_measurement' | 'moc' | 'sop';

function requiresIndependent(scope: ReviewScope): boolean {
  const row = getDatabase().prepare(
    "SELECT setting_value FROM app_settings WHERE setting_key = ?"
  ).get(`independent_review_required:${scope}`) as { setting_value: string } | undefined;
  return String(row?.setting_value || '') === '1';
}

/**
 * 默认 single_expert：同一登录专家可在同一会话完成录入和确认，留下 self_check 事实。
 * 若实验室对某类签发显式开启独立复核，只有可证明不同 user_id 的操作者才能完成该动作。
 */
export function resolveReviewMode(scope: ReviewScope, subjectUserId: number | null | undefined, actor: WorkflowActor): ReviewMode {
  const actorUserId = actor.userId == null ? null : Number(actor.userId);
  const sameActor = subjectUserId != null && actorUserId != null && Number(subjectUserId) === actorUserId;
  if (sameActor && requiresIndependent(scope)) {
    const err = new Error('当前对象已启用独立复核：请由另一位已登录专家完成签发；普通录入无需切换账号') as Error & { code?: string };
    err.code = 'INDEPENDENT_REVIEW_REQUIRED';
    throw err;
  }
  return sameActor ? 'self_check' : 'independent_review';
}

export function reviewModeLabel(mode: string | null | undefined, lang = 'zh'): string {
  const normalized = String(mode || '').trim();
  if (normalized === 'independent_review') return lang === 'en' ? 'Independent review' : '独立复核';
  return lang === 'en' ? 'Expert self-check' : '专家自复核';
}
