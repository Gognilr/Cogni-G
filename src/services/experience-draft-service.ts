/**
 * V6.8 H14：待确认经验草稿台账服务。
 *
 * 草稿由 closed-loop-service.generateExperienceDrafts 按本地规则生成（不调用任何大模型），
 * 执行反馈提交时在同一事务里落到 experience_drafts（v113）。三态：待确认 / 已确认 / 已忽略。
 *   · 同一来源任务 + 同一经验编码只落一行（INSERT OR IGNORE），已确认 / 已忽略的行不会被再次提交"复活"；
 *   · 放大推演任务的反馈不产生草稿（判据 shared/scaleup-deduction-exclusion）；
 *   · 确认一次即生效：沿用既有经验入库（ruleRepository.createExpertExperience，enabled=1）并写审计；
 *   · 「沉淀为专家经验」卡与驾驶舱待办读的是同一张表。
 */
import { getDatabase } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';
import { ruleRepository } from '../repositories/rule-repository';
import { closedLoopService, type ExperienceDraft } from './closed-loop-service';
import { isScaleupDeductionTask } from '../shared/scaleup-deduction-exclusion';
import { AuditActionCode, ExperienceType } from '../shared/enums';
import { restoreOutboundIdentityPayload } from './outbound/outbound-identity-projection';
import { assertNoOutboundAliases } from './outbound/legacy-material-aliases';

export class ExperienceDraftError extends Error {
  constructor(public readonly errorCode: string, message: string) {
    super(message);
    this.name = 'ExperienceDraftError';
  }
}

export type ExperienceDraftStatus = 'pending' | 'confirmed' | 'ignored';

export interface PersistedExperienceDraft extends ExperienceDraft {
  draft_id: number;
  basis_text: string;
  status: ExperienceDraftStatus;
  generated_at: string;
  /** 展示用：来源任务名称。 */
  source_task_name: string | null;
}

export interface ExperienceDraftEdits {
  experience_title?: string | null;
  action_text?: string | null;
  signal_text?: string | null;
}

interface DraftRow {
  id: number;
  source_task_id: number;
  experience_code: string;
  polarity: 'positive' | 'negative';
  draft_json: string;
  basis_text: string;
  status: ExperienceDraftStatus;
  generated_at: string;
  task_name: string | null;
}

const SELECT_JOIN = `SELECT d.id, d.source_task_id, d.experience_code, d.polarity, d.draft_json, d.basis_text,
    d.status, d.generated_at, t.task_name AS task_name
  FROM experience_drafts d LEFT JOIN analysis_tasks t ON t.id = d.source_task_id`;

function toView(row: DraftRow): PersistedExperienceDraft {
  const draft = JSON.parse(row.draft_json) as ExperienceDraft;
  return {
    ...draft,
    source_task_id: row.source_task_id,
    experience_code: row.experience_code,
    polarity: row.polarity,
    draft_id: row.id,
    basis_text: row.basis_text,
    status: row.status,
    generated_at: row.generated_at,
    source_task_name: row.task_name,
  };
}

function basisText(taskName: string | null, draft: ExperienceDraft): string {
  const name = taskName ? `任务「${taskName}」` : '来源任务';
  const how = draft.polarity === 'positive'
    ? '专家采纳了建议并提交了执行反馈'
    : (draft.experience_code.startsWith('EXP-CAUTION-')
      ? '建议被采纳，但曾被系统拦截或物理校验未通过'
      : '专家驳回了建议');
  return `${name}：${how}；由本地规则整理，未调用大模型`;
}

function clean(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text ? text.slice(0, max) : null;
}

export class ExperienceDraftService {
  /**
   * 生成并落库该任务的经验草稿，返回仍待确认的那部分（含库内 id）。
   * 放大推演任务不产生草稿。调用方应在提交反馈的同一事务内调用。
   */
  persistForTask(taskId: number): PersistedExperienceDraft[] {
    const db = getDatabase();
    if (isScaleupDeductionTask(db, taskId)) return [];
    // 统一门复核：草稿落库跑在提交执行反馈的事务里，是辅助动作——形状不合格的草稿（缺编码 / 极性）跳过，
    // 不得因一条坏草稿让整笔反馈提交回滚（v57-s2a 以桩生成器触发过：缺 experience_code ⇒ TypeError ⇒ 反馈失败）。
    const drafts = closedLoopService.generateExperienceDrafts(taskId).filter(draft =>
      !!draft && typeof draft.experience_code === 'string' && draft.experience_code.trim().length > 0
      && (draft.polarity === 'positive' || draft.polarity === 'negative'));
    if (drafts.length === 0) return [];
    const taskName = (db.prepare('SELECT task_name FROM analysis_tasks WHERE id = ?').get(taskId) as { task_name: string } | undefined)?.task_name ?? null;
    const insert = db.prepare(`INSERT OR IGNORE INTO experience_drafts
      (source_task_id, experience_code, polarity, draft_json, basis_text, status, generated_at)
      VALUES (?, ?, ?, ?, ?, 'pending', ?)`);
    const now = new Date().toISOString();
    for (const draft of drafts) {
      const restored=restoreOutboundIdentityPayload(taskId,draft);
      assertNoOutboundAliases(restored);
      insert.run(taskId, restored.experience_code, restored.polarity, JSON.stringify(restored), basisText(taskName, restored), now);
    }
    return this.listPendingForTask(taskId);
  }

  listPendingForTask(taskId: number): PersistedExperienceDraft[] {
    const rows = getDatabase().prepare(`${SELECT_JOIN} WHERE d.source_task_id = ? AND d.status = 'pending' ORDER BY d.id`).all(taskId) as DraftRow[];
    return rows.map(toView);
  }

  listPending(limit = 200): PersistedExperienceDraft[] {
    const rows = getDatabase().prepare(`${SELECT_JOIN} WHERE d.status = 'pending' ORDER BY d.generated_at DESC, d.id DESC LIMIT ?`).all(limit) as DraftRow[];
    return rows.map(toView);
  }

  countPending(): number {
    return (getDatabase().prepare("SELECT COUNT(*) AS n FROM experience_drafts WHERE status = 'pending'").get() as { n: number }).n;
  }

  /** 草稿所属任务（用于入口处的访问校验）；不存在返回 null。 */
  getSourceTaskId(draftId: number): number | null {
    const row = getDatabase().prepare('SELECT source_task_id FROM experience_drafts WHERE id = ?').get(draftId) as { source_task_id: number } | undefined;
    return row ? row.source_task_id : null;
  }

  /** 确认一次即入经验库（enabled），并写审计。 */
  confirm(draftId: number, actorName: string, edits?: ExperienceDraftEdits): { experience_id: number; already_in_library: boolean } {
    const db = getDatabase();
    return db.transaction(() => {
      const row = db.prepare(`${SELECT_JOIN} WHERE d.id = ?`).get(draftId) as DraftRow | undefined;
      if (!row) throw new ExperienceDraftError('NOT_FOUND', '这条经验草稿不存在');
      if (row.status !== 'pending') throw new ExperienceDraftError('DRAFT_NOT_PENDING', row.status === 'confirmed' ? '这条经验已经确认过了' : '这条经验草稿已被忽略');
      const draft: ExperienceDraft = {
        ...JSON.parse(row.draft_json),
        source_task_id: row.source_task_id,
        experience_code: row.experience_code,
        polarity: row.polarity,
      };
      const title = clean(edits?.experience_title, 200);
      const action = clean(edits?.action_text, 2000);
      const signal = clean(edits?.signal_text, 1000);
      if (title) draft.experience_title = title;
      if (draft.polarity === 'negative') {
        if (edits && 'action_text' in edits) draft.forbidden_action = action;
        if (!draft.forbidden_action?.trim()) throw new ExperienceDraftError('INVALID_PARAM', '请填写需规避的动作后再确认');
        if (edits && 'signal_text' in edits) draft.risk_signal = signal;
      } else {
        if (edits && 'action_text' in edits && !action) throw new ExperienceDraftError('INVALID_PARAM', '请填写推荐动作后再确认');
        if (action) draft.recommended_action = action;
        if (!draft.recommended_action?.trim()) throw new ExperienceDraftError('INVALID_PARAM', '请填写推荐动作后再确认');
        if (edits && 'signal_text' in edits) draft.success_signal = signal;
      }
      const restored=restoreOutboundIdentityPayload(row.source_task_id,draft);
      Object.assign(draft, restored, {
        source_task_id: row.source_task_id, experience_code: row.experience_code, polarity: row.polarity,
      });
      assertNoOutboundAliases(draft);
      const existing = db.prepare('SELECT id FROM expert_experiences WHERE experience_code = ?').get(draft.experience_code) as { id: number } | undefined;
      // 同编码并不是同一次授权。旧入口已经建档（或跨来源同码）时不覆盖、不挂接、更不谎报编辑成功。
      if (existing) throw new ExperienceDraftError('DRAFT_CODE_CONFLICT', '经验编码已存在。草稿未入库，请核对原有经验。');
      const experienceId = ruleRepository.createExpertExperience({
        experience_code: draft.experience_code,
        experience_title: draft.experience_title,
        experience_type: draft.experience_type as ExperienceType,
        applicable_goal_type: null, applicable_area_code: null, applicable_stage_code: null, applicable_unit_code: null,
        trigger_condition: null,
        recommended_action: draft.recommended_action,
        forbidden_action: draft.forbidden_action,
        success_signal: draft.success_signal,
        risk_signal: draft.risk_signal,
        experience_body: draft.experience_body,
        owner_expert_name: actorName,
        enabled: true,
        source_task_id: draft.source_task_id ?? null,
      }).id;
      auditRepository.writeAuditLog({
        action_code: AuditActionCode.EXPERIENCE_CREATED, action_target_type: 'expert_experience',
        action_target_id: experienceId, operator_name: actorName,
        detail_json: JSON.stringify({ from: 'experience_draft', draft_id: draftId, source_task_id: row.source_task_id, polarity: draft.polarity }),
      });
      const moved = db.prepare(`UPDATE experience_drafts SET status = 'confirmed', decided_at = ?, decided_by = ?, expert_experience_id = ?
        WHERE id = ? AND status = 'pending'`).run(new Date().toISOString(), actorName, experienceId, draftId);
      if (moved.changes !== 1) throw new ExperienceDraftError('DRAFT_NOT_PENDING', '这条经验草稿刚被处理过，请刷新');
      return { experience_id: experienceId, already_in_library: false };
    })();
  }

  /** 忽略后不再出现在待办里，也不会被重复提交复活。 */
  ignore(draftId: number, actorName: string): void {
    const db = getDatabase();
    db.transaction(() => {
      const row = db.prepare('SELECT status FROM experience_drafts WHERE id = ?').get(draftId) as { status: ExperienceDraftStatus } | undefined;
      if (!row) throw new ExperienceDraftError('NOT_FOUND', '这条经验草稿不存在');
      if (row.status !== 'pending') throw new ExperienceDraftError('DRAFT_NOT_PENDING', row.status === 'confirmed' ? '这条经验已经确认过了' : '这条经验草稿已被忽略');
      db.prepare(`UPDATE experience_drafts SET status = 'ignored', decided_at = ?, decided_by = ? WHERE id = ? AND status = 'pending'`)
        .run(new Date().toISOString(), actorName, draftId);
      auditRepository.writeAuditLog({
        action_code: 'EXPERIENCE_DRAFT_IGNORED', action_target_type: 'experience_draft',
        action_target_id: draftId, operator_name: actorName,
        detail_json: JSON.stringify({ draft_id: draftId }),
      });
    })();
  }
}

export const experienceDraftService = new ExperienceDraftService();
