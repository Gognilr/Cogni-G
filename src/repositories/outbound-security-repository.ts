/**
 * outbound-security-repository.ts — T3 outbound_security_audits 数据访问层
 *
 * Phase 8 Stage 0 · GD-2：脱敏安全闸 + 独立出站审批机制
 *
 * 状态机：pending → approved → sent → completed
 *                  → rejected（永久阻断）
 *         超过 expires_at → expired（需重新 prepare）
 *
 * 安全红线：
 *   1. 所有 provider_type=cloud 的外发必须先 createApproval() 取得 approval_uuid
 *   2. 实际发送前必须 consumeApproval() 验证 status=approved 且未过期
 *   3. provider_type=local 不创建此表记录（血缘写 GD-5，标注"原始数据未出本机"）
 */
import crypto from 'crypto';
import { getDatabase } from '../main/database';
import type { EscalationReason } from '../shared/types/ai-envelope';

export type ApprovalStatus =
  | 'pending'    // 待人工审批
  | 'approved'   // 已批准（可发送）
  | 'rejected'   // 已拒绝（永久阻断此批次）
  | 'sent'       // 已发送
  | 'completed'  // 发送完成（有结果）
  | 'expired';   // 超时未审批（需重新 prepare）

export interface DesensFieldEntry {
  real_label: string;
  alias: string;
  class: 'A' | 'B' | 'C';
}

export interface OutboundFieldSummary {
  total: number;
  a: number;       // A类·可还原
  b: number;       // B类·仅代号
  c_blocked: number; // C类·屏蔽不外发
  map: DesensFieldEntry[];
}

export interface CreateApprovalParams {
  task_id: number;
  snapshot_id?: string;
  target_provider_id: string;
  target_endpoint?: string;
  desensitization_applied: boolean;
  field_summary: OutboundFieldSummary;
  payload_hash: string;
  payload_token_estimate?: number;
  payload_cost_estimate?: number;
  skeleton_included?: boolean;
  skeleton_text?: string;
  escalation_reason: EscalationReason;
  escalation_detail: Record<string, unknown>;
  /** 审批有效期（分钟），默认 10 分钟 */
  expires_minutes?: number;
}

export interface OutboundApproval {
  id: number;
  approval_uuid: string;
  task_id: number;
  snapshot_id: string | null;
  target_provider_id: string;
  target_provider_type: string;
  target_endpoint: string | null;
  desensitization_required: number;
  desensitization_applied: number;
  field_total_count: number | null;
  field_a_count: number | null;
  field_b_count: number | null;
  field_c_blocked_count: number | null;
  desens_field_map_json: string | null;
  payload_hash: string;
  payload_token_estimate: number | null;
  payload_cost_estimate: number | null;
  skeleton_included: number;
  skeleton_text: string | null;
  escalation_reason: string | null;
  escalation_detail_json: string | null;
  system_sign: string;
  status: ApprovalStatus;
  operator_name: string | null;
  operator_approved: number | null;
  approval_at: string | null;
  approval_note: string | null;
  sent_at: string | null;
  send_result: string | null;
  expires_at: string | null;
  created_at: string;
}

export class OutboundSecurityRepository {
  /**
   * 创建待审批记录（pending 状态）。
   * 由 OutboundSecurityGate.prepare() 调用——唯一的创建入口。
   */
  createApproval(params: CreateApprovalParams): OutboundApproval {
    const db = getDatabase();
    const uuid = crypto.randomUUID();
    const expiresMinutes = params.expires_minutes ?? 10;
    const signSource = JSON.stringify({
      task_id: params.task_id,
      payload_hash: params.payload_hash,
      provider: params.target_provider_id,
      ts: Date.now(),
    });
    const systemSign = crypto.createHash('sha256').update(signSource).digest('hex');

    db.prepare(`
      INSERT INTO outbound_security_audits
        (approval_uuid, task_id, snapshot_id, target_provider_id, target_provider_type,
         target_endpoint, desensitization_required, desensitization_applied,
         field_total_count, field_a_count, field_b_count, field_c_blocked_count,
         desens_field_map_json, payload_hash, payload_token_estimate, payload_cost_estimate,
         skeleton_included, skeleton_text, escalation_reason, escalation_detail_json,
         system_sign, status, expires_at, created_at)
      VALUES (?, ?, ?, ?, 'cloud', ?, 1, ?,
              ?, ?, ?, ?,
              ?, ?, ?, ?,
              ?, ?, ?, ?,
              ?, 'pending', datetime('now', '+' || ? || ' minutes'), datetime('now'))
    `).run(
      uuid,
      params.task_id,
      params.snapshot_id ?? null,
      params.target_provider_id,
      params.target_endpoint ?? null,
      params.desensitization_applied ? 1 : 0,
      params.field_summary.total,
      params.field_summary.a,
      params.field_summary.b,
      params.field_summary.c_blocked,
      JSON.stringify(params.field_summary.map),
      params.payload_hash,
      params.payload_token_estimate ?? null,
      params.payload_cost_estimate ?? null,
      params.skeleton_included ? 1 : 0,
      params.skeleton_text ?? null,
      params.escalation_reason,
      JSON.stringify(params.escalation_detail),
      systemSign,
      expiresMinutes,
    );
    return this.getApproval(uuid)!;
  }

  /** 按 approval_uuid 查询单条审批记录。 */
  getApproval(approvalUuid: string): OutboundApproval | null {
    const db = getDatabase();
    return db.prepare(
      'SELECT * FROM outbound_security_audits WHERE approval_uuid = ?'
    ).get(approvalUuid) as OutboundApproval | null;
  }

  /**
   * 操作员批准。校验：status=pending 且未过期。
   */
  approve(approvalUuid: string, operator: string, note?: string): { ok: boolean; reason?: string } {
    const rec = this.getApproval(approvalUuid);
    if (!rec) return { ok: false, reason: '审批单不存在' };
    if (rec.status !== 'pending') return { ok: false, reason: `当前状态 ${rec.status}，不可批准` };
    if (rec.expires_at && new Date(rec.expires_at.replace(' ','T') + 'Z') < new Date()) {
      this._setStatus(approvalUuid, 'expired');
      return { ok: false, reason: '审批单已过期，请重新发起分析' };
    }
    const db = getDatabase();
    db.prepare(`
      UPDATE outbound_security_audits
      SET status='approved', operator_name=?, operator_approved=1,
          approval_at=datetime('now'), approval_note=?
      WHERE approval_uuid=?
    `).run(operator, note ?? null, approvalUuid);
    return { ok: true };
  }

  /**
   * 操作员拒绝（永久阻断此批次）。
   */
  reject(approvalUuid: string, operator: string, note?: string): { ok: boolean; reason?: string } {
    const rec = this.getApproval(approvalUuid);
    if (!rec) return { ok: false, reason: '审批单不存在' };
    if (!['pending', 'approved'].includes(rec.status)) {
      return { ok: false, reason: `当前状态 ${rec.status}，不可拒绝` };
    }
    const db = getDatabase();
    db.prepare(`
      UPDATE outbound_security_audits
      SET status='rejected', operator_name=?, operator_approved=0,
          approval_at=datetime('now'), approval_note=?
      WHERE approval_uuid=?
    `).run(operator, note ?? null, approvalUuid);
    return { ok: true };
  }

  /**
   * 发送前消费：校验 status=approved 且未过期。
   * 通过后立即标记为 sent，防止重复发送。
   */
  consumeApproval(approvalUuid: string): { allowed: boolean; reason?: string } {
    const rec = this.getApproval(approvalUuid);
    if (!rec) return { allowed: false, reason: '审批单不存在' };
    if (rec.status === 'rejected') return { allowed: false, reason: '操作员已拒绝发送' };
    if (rec.status === 'expired')  return { allowed: false, reason: '审批单已过期' };
    if (rec.status === 'sent' || rec.status === 'completed') {
      return { allowed: false, reason: '该审批单已消费，不可重复发送' };
    }
    if (rec.status !== 'approved') {
      return { allowed: false, reason: `等待审批（当前状态: ${rec.status}）` };
    }
    if (rec.expires_at && new Date(rec.expires_at.replace(' ','T') + 'Z') < new Date()) {
      this._setStatus(approvalUuid, 'expired');
      return { allowed: false, reason: '审批单已过期，请重新发起' };
    }
    const db = getDatabase();
    db.prepare(
      `UPDATE outbound_security_audits SET status='sent', sent_at=datetime('now') WHERE approval_uuid=?`
    ).run(approvalUuid);
    return { allowed: true };
  }

  /** 发送完成后更新结果。 */
  markCompleted(approvalUuid: string, result: 'success' | 'failed'): void {
    const db = getDatabase();
    db.prepare(
      `UPDATE outbound_security_audits SET status='completed', send_result=? WHERE approval_uuid=?`
    ).run(result, approvalUuid);
  }

  /** 按任务列出审批记录（最近 50 条）。 */
  listByTask(taskId: number, limit = 50): OutboundApproval[] {
    const db = getDatabase();
    return db.prepare(
      `SELECT * FROM outbound_security_audits WHERE task_id=? ORDER BY created_at DESC LIMIT ?`
    ).all(taskId, limit) as OutboundApproval[];
  }

  private _setStatus(approvalUuid: string, status: ApprovalStatus): void {
    const db = getDatabase();
    db.prepare(
      'UPDATE outbound_security_audits SET status=? WHERE approval_uuid=?'
    ).run(status, approvalUuid);
  }
}

export const outboundSecurityRepository = new OutboundSecurityRepository();
