/**
 * outbound-security-repository.ts — T3 outbound_security_audits 数据访问层
 *
 * Phase 8 Stage 0 · GD-2：脱敏安全闸 + 独立出站审批机制
 *
 * 状态机：pending → approved → consumed（已放行）→ sent（首个 HTTP 真正发出）→ completed
 *   V6.8 Z1 ⑬：此前消费即记 sent；C2 预览被拒、零 HTTP 的调用在台账上仍显示「已发送」。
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
import { semanticHashRef } from '../shared/contracts/canonical-hash';
import type { EscalationReason } from '../shared/types/ai-envelope';

/**
 * S6：outbound_security_audits.escalation_reason 记录的是"这次外发为什么会发生"的真实来源。
 * 除 GD-3 编排器已定义的升级原因外，还存在"从一开始就是云端路径"（cloud_only 策略、
 * forceProviderId 直连云端 provider）这种并未真实升级、却仍需要诚实标注来源的情形——
 * 用 'policy_direct_cloud' 表达，不得借用 'manual_override'（人工强制升级）冒名。
 */
export type OutboundEscalationReason = EscalationReason | 'policy_direct_cloud';

export type ApprovalStatus =
  | 'pending'    // 待人工审批
  | 'approved'   // 已批准（可发送）
  | 'consumed'   // 已放行、尚未真正发出 HTTP（C2 预览被拒/发送前阻断时停在此态）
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
  skeleton_included?: boolean;
  skeleton_text?: string;
  escalation_reason: OutboundEscalationReason;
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
    // H1：语义身份一律走 semanticHashRef（域分隔 + 版本标记），不再自拼
    // createHash + JSON.stringify——后者的键序由字面量书写顺序决定，挪个字段位置就换哈希，
    // 且不同协议的 JSON 恰好相同时摘要会相撞。
    const systemSign = semanticHashRef('outbound.approval-system-sign', {
      task_id: params.task_id,
      payload_hash: params.payload_hash,
      provider: params.target_provider_id,
      ts: Date.now(),
    });

    db.prepare(`
      INSERT INTO outbound_security_audits
        (approval_uuid, task_id, snapshot_id, target_provider_id, target_provider_type,
         target_endpoint, desensitization_required, desensitization_applied,
         field_total_count, field_a_count, field_b_count, field_c_blocked_count,
         desens_field_map_json, payload_hash, payload_token_estimate,
         skeleton_included, skeleton_text, escalation_reason, escalation_detail_json,
         system_sign, status, expires_at, created_at)
      VALUES (?, ?, ?, ?, 'cloud', ?, 1, ?,
              ?, ?, ?, ?,
              ?, ?, ?,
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
    // S6：审批人不得是本次外发的发起人。发起人身份在 createApproval() 时已落入
    // escalation_detail_json.requested_by（主进程会话派生，非 renderer 自报）。
    // system:auto-policy 是策略自动放行的固定标签，不代表任何真人，不受此约束。
    if (operator && operator !== 'system:auto-policy') {
      try {
        const detail = rec.escalation_detail_json ? JSON.parse(rec.escalation_detail_json) as Record<string, unknown> : null;
        const requestedBy = detail && typeof detail.requested_by === 'string' ? detail.requested_by : null;
        if (requestedBy && requestedBy === operator) {
          return { ok: false, reason: '审批人不得为本次外发的发起人' };
        }
      } catch { /* 详情解析失败时不做发起人比对（不阻断正常人工审批） */ }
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
    if (rec.status === 'consumed' || rec.status === 'sent' || rec.status === 'completed') {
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
      `UPDATE outbound_security_audits SET status='consumed' WHERE approval_uuid=?`
    ).run(approvalUuid);
    return { allowed: true };
  }

  /**
   * V6.8 Z1 ⑬：只在第一个云端 HTTP 请求真正发出时调用（发送守卫的唯一出口），
   * 把台账从 consumed 推进为 sent 并记下首次发送时刻；重复调用幂等。
   */
  markSent(approvalUuid: string): void {
    getDatabase().prepare(
      `UPDATE outbound_security_audits SET status='sent', sent_at=COALESCE(sent_at, datetime('now'))
        WHERE approval_uuid=? AND status IN ('consumed','sent')`
    ).run(approvalUuid);
  }

  /** 发送完成后更新结果。 */
  markCompleted(approvalUuid: string, result: 'success' | 'failed'): void {
    const db = getDatabase();
    db.prepare(
      `UPDATE outbound_security_audits SET status='completed', send_result=? WHERE approval_uuid=?`
    ).run(result, approvalUuid);
  }

  /**
   * S6：全库待批队列（跨任务），供「外发人工审批」界面渲染。
   * 只返回真正等待人工决策的 pending 单——已由策略自动放行的记录不会停留在 pending
   * （createApproval → 同一调用内立即 approve+consume），因此这里天然只含
   * require_outbound_approval=true 时创建、尚未处理的审批单。
   */
  listPending(limit = 100): OutboundApproval[] {
    const db = getDatabase();
    return db.prepare(
      `SELECT * FROM outbound_security_audits WHERE status='pending' ORDER BY created_at ASC LIMIT ?`
    ).all(limit) as OutboundApproval[];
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
