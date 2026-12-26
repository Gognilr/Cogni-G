import type { BalancePreviewEvidence } from '../services/outbound/balance-preview-evidence';
import { createHash, randomUUID } from 'crypto';
import type { BrowserWindow } from 'electron';
import type { OutboundPolicyCoverageIssue } from '../services/outbound/outbound-policy-coverage';
import { semanticHashRef } from '../shared/contracts/canonical-hash';

export interface OutboundPreviewIdentityMapping {
  kind: string;
  label: string;
  local_value: string;
  outbound_value: string;
  policy: string;
}

export interface OutboundPreviewFieldMapping {
  category: string;
  field_code: string;
  field_name: string;
  local_value: string | null;
  outbound_value: string;
  policy: string;
}

export interface OutboundPreviewRequest {
  preview_id: string;
  task_id: number;
  call_stage: string;
  request_id: string;
  policy_version: string;
  content_sha256: string;
  request_sha256: string;
  destination_url: string;
  header_summary: Array<{ name: string; value: string }>;
  local_context_json: string;
  outbound_body: string;
  material_balance_evidence?: BalancePreviewEvidence;
  analysis_evidence?: import('../services/outbound/analysis-preview-evidence').AnalysisPreviewEvidence;
  identity_mappings: OutboundPreviewIdentityMapping[];
  field_mappings: OutboundPreviewFieldMapping[];
  new_identity_mapping_indexes: number[];
  new_field_mapping_indexes: number[];
  binding_reason: 'initial' | 'new_destination' | 'new_aliases' | null;
  previously_confirmed: boolean;
  can_send: boolean;
  coverage_issues: OutboundPolicyCoverageIssue[];
  /** Local request explanation only; never includes the excluded experience content. */
  excluded_unscoped_experience_count?: number;
  created_at: string;
  /** V6.8 S1-4：本次确认窗口的到期时间（ISO）；超时视同「未确认」，零发送。 */
  expires_at: string;
  /** 累计延长后的最晚到期时间（创建后 60 分钟），界面据此判断是否还能延长。 */
  max_expires_at: string;
}

export interface OutboundPreviewRefreshSnapshot {
  policy_version: string;
  can_send: boolean;
  coverage_issues: OutboundPolicyCoverageIssue[];
  material_balance_evidence?: BalancePreviewEvidence;
  analysis_evidence?: import('../services/outbound/analysis-preview-evidence').AnalysisPreviewEvidence;
}

type PendingPreview = {
  taskId: number;
  canSend: boolean;
  resolve: (hash: string | null) => void;
  timer: ReturnType<typeof setTimeout>;
  createdAtMs: number;
  expiresAtMs: number;
  onRefresh?: () => OutboundPreviewRefreshSnapshot;
};

/** 初始确认窗口 10 分钟；可由主窗口每次延长 10 分钟，从创建起累计不超过 60 分钟。 */
export const OUTBOUND_PREVIEW_TTL_MS = 10 * 60 * 1000;
export const OUTBOUND_PREVIEW_EXTEND_MS = 10 * 60 * 1000;
export const OUTBOUND_PREVIEW_MAX_TOTAL_MS = 60 * 60 * 1000;

const pending = new Map<string, PendingPreview>();
let getWindow: (() => BrowserWindow | null) | null = null;

export function outboundBodySha256(body: string): string {
  return createHash('sha256').update(body, 'utf8').digest('hex');
}

export function outboundRequestSha256(url: string, headers: Record<string, string>, body: string): string {
  return semanticHashRef('outbound.request', { url, headers, body });
}

export function matchesOutboundRequestApproval(expectedRequestHash: string, approvedHash: unknown): boolean {
  return typeof approvedHash === 'string' && approvedHash === expectedRequestHash;
}

export class OutboundPreviewRejectedError extends Error {
  constructor(message = '操作员未确认本次完整外发内容，未发送请求') {
    super(message);
    this.name = 'OutboundPreviewRejectedError';
  }
}

export function setOutboundPreviewWindowProvider(provider: () => BrowserWindow | null): void {
  getWindow = provider;
}

/** Ask the renderer to display the exact serialized request. Resolves only with its matching hash. */
export function requestOutboundPreviewApproval(
  input: Omit<OutboundPreviewRequest, 'preview_id' | 'created_at' | 'expires_at' | 'max_expires_at'>,
  hooks?: { onRefresh?: () => OutboundPreviewRefreshSnapshot },
): Promise<string | null> {
  const win = getWindow?.();
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) {
    return Promise.reject(new OutboundPreviewRejectedError('完整外发预览窗口不可用，已阻断发送'));
  }
  const previewId = randomUUID();
  const createdAtMs = Date.now();
  const expiresAtMs = createdAtMs + OUTBOUND_PREVIEW_TTL_MS;
  const request: OutboundPreviewRequest = {
    ...input,
    preview_id: previewId,
    created_at: new Date(createdAtMs).toISOString(),
    expires_at: new Date(expiresAtMs).toISOString(),
    max_expires_at: new Date(createdAtMs + OUTBOUND_PREVIEW_MAX_TOTAL_MS).toISOString(),
  };
  return new Promise(resolve => {
    // 超时 = 未确认：解析为 null，调用方按「操作员未确认、零发送」处理（安全语义不因倒计时/延长改变）。
    const timer = armExpiry(previewId, expiresAtMs, resolve);
    pending.set(previewId, {
      taskId: input.task_id,
      canSend: input.can_send,
      resolve,
      timer,
      createdAtMs,
      expiresAtMs,
      onRefresh: hooks?.onRefresh,
    });
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    win.webContents.send('model:outboundPreviewRequired', request);
  });
}

function armExpiry(previewId: string, expiresAtMs: number, resolve: (hash: string | null) => void): ReturnType<typeof setTimeout> {
  const timer = setTimeout(() => {
    pending.delete(previewId);
    resolve(null);
  }, Math.max(0, expiresAtMs - Date.now()));
  if (typeof timer.unref === 'function') timer.unref();
  return timer;
}

export type ExtendOutboundPreviewResult =
  | { ok: true; expires_at: string; max_expires_at: string; can_extend_more: boolean }
  | { ok: false; reason: 'NOT_FOUND' | 'MAX_REACHED'; expires_at?: string; max_expires_at?: string };

/**
 * S1-4：延长一次确认窗口（+10 分钟，创建起累计不超过 60 分钟）。调用方必须已在 IPC 层确认来源是主窗口。
 * 延长只改「还能看多久」：旧定时器先清除（不会在原时刻再触发），确认仍须操作员逐请求点按钮；
 * 达到上限后拒绝延长，超时照旧视为未确认、零发送。
 */
export function extendOutboundPreviewApproval(previewId: string, taskId: number): ExtendOutboundPreviewResult {
  const item = pending.get(previewId);
  if (!item || item.taskId !== taskId) return { ok: false, reason: 'NOT_FOUND' };
  const maxMs = item.createdAtMs + OUTBOUND_PREVIEW_MAX_TOTAL_MS;
  const nextExpiry = item.expiresAtMs + OUTBOUND_PREVIEW_EXTEND_MS;
  if (nextExpiry > maxMs) {
    return { ok: false, reason: 'MAX_REACHED', expires_at: new Date(item.expiresAtMs).toISOString(), max_expires_at: new Date(maxMs).toISOString() };
  }
  clearTimeout(item.timer);
  item.expiresAtMs = nextExpiry;
  item.timer = armExpiry(previewId, nextExpiry, item.resolve);
  return {
    ok: true,
    expires_at: new Date(nextExpiry).toISOString(),
    max_expires_at: new Date(maxMs).toISOString(),
    can_extend_more: nextExpiry + OUTBOUND_PREVIEW_EXTEND_MS <= maxMs,
  };
}

/** Complete one pending approval after the IPC layer has authenticated the main renderer. */
export function resolveOutboundPreviewApproval(previewId: string, taskId: number, approvedHash: string | null): boolean {
  const item = pending.get(previewId);
  if (!item || item.taskId !== taskId) return false;
  if (approvedHash !== null && !item.canSend) return false;
  pending.delete(previewId);
  clearTimeout(item.timer);
  item.resolve(approvedHash);
  return true;
}

/**
 * OPT-12：在当前挂起的外发预览弹窗内经二次验密批量设为 B 类后，
 * 立即重新执行服务端覆盖率检查与策略版本快照同步，更新挂起预览的 canSend 门禁。
 */
export function refreshOutboundPreviewApproval(previewId: string, taskId: number): OutboundPreviewRefreshSnapshot | null {
  const item = pending.get(previewId);
  if (!item || item.taskId !== taskId || typeof item.onRefresh !== 'function') return null;
  const snapshot = item.onRefresh();
  item.canSend = snapshot.can_send === true && snapshot.coverage_issues.length === 0;
  return snapshot;
}

export function pendingOutboundPreviewTask(previewId: string): number | null {
  return pending.get(previewId)?.taskId ?? null;
}
