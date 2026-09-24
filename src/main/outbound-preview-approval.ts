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
  identity_mappings: OutboundPreviewIdentityMapping[];
  field_mappings: OutboundPreviewFieldMapping[];
  new_identity_mapping_indexes: number[];
  new_field_mapping_indexes: number[];
  binding_reason: 'initial' | 'new_destination' | 'new_aliases' | null;
  previously_confirmed: boolean;
  can_send: boolean;
  coverage_issues: OutboundPolicyCoverageIssue[];
  created_at: string;
}

type PendingPreview = {
  taskId: number;
  canSend: boolean;
  resolve: (hash: string | null) => void;
  timer: ReturnType<typeof setTimeout>;
};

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
export function requestOutboundPreviewApproval(input: Omit<OutboundPreviewRequest, 'preview_id' | 'created_at'>): Promise<string | null> {
  const win = getWindow?.();
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) {
    return Promise.reject(new OutboundPreviewRejectedError('完整外发预览窗口不可用，已阻断发送'));
  }
  const previewId = randomUUID();
  const request: OutboundPreviewRequest = {
    ...input,
    preview_id: previewId,
    created_at: new Date().toISOString(),
  };
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      pending.delete(previewId);
      resolve(null);
    }, 10 * 60 * 1000);
    pending.set(previewId, { taskId: input.task_id, canSend: input.can_send, resolve, timer });
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    win.webContents.send('model:outboundPreviewRequired', request);
  });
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

export function pendingOutboundPreviewTask(previewId: string): number | null {
  return pending.get(previewId)?.taskId ?? null;
}
