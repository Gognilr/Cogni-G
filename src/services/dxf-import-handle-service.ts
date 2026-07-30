/**
 * V6.1 X3 · DXF 文件句柄与确认 nonce。
 *
 * 本服务是 renderer 与本机文件路径之间的隔离层：
 * - picker 选中的绝对路径只保存在 Electron 主进程内；
 * - renderer 只能持有随机 file_handle；
 * - 解析成功后签发绑定 user/process/file sha 的 confirmation_nonce；
 * - 提交成功后保留精确 payload 指纹与回执，使网络/IPC 超时重试只返回同一回执，
 *   不会重复写入节点和边。
 */
import * as crypto from 'crypto';

const HANDLE_TTL_MS = 15 * 60 * 1000;
const MAX_ACTIVE_HANDLES = 64;
const SHA256_RE = /^[0-9a-f]{64}$/;

export type DxfStoredCommitReceipt = {
  process_code: string;
  inserted_nodes: number;
  inserted_edges: number;
  node_ids: string[];
  edge_ids: string[];
  temp_id_to_node_id: Record<string, string>;
  expected_file_sha256: string;
  audit_id: number;
};

interface DxfHandleState {
  filePath: string;
  actorUserId: number;
  processCode: string;
  expiresAt: number;
  expectedFileSha256: string | null;
  confirmationNonce: string | null;
  confirmationVersion: number;
  committedPayloadSha256: string | null;
  receipt: DxfStoredCommitReceipt | null;
}

export class DxfImportHandleError extends Error {
  constructor(
    public readonly errorCode:
      | 'DXF_HANDLE_INVALID'
      | 'DXF_HANDLE_EXPIRED'
      | 'DXF_HANDLE_MISMATCH'
      | 'DXF_ALREADY_COMMITTED',
    message: string,
  ) {
    super(message);
    this.name = 'DxfImportHandleError';
  }
}

function randomToken(bytes = 24): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

function normalizeSha256(value: string): string {
  const normalized = value.trim().toLowerCase();
  if (!SHA256_RE.test(normalized)) {
    throw new DxfImportHandleError('DXF_HANDLE_MISMATCH', 'DXF 文件哈希格式无效');
  }
  return normalized;
}

export class DxfImportHandleService {
  private readonly handles = new Map<string, DxfHandleState>();

  constructor(
    private readonly now: () => number = () => Date.now(),
    private readonly ttlMs = HANDLE_TTL_MS,
  ) {}

  private purgeExpired(): void {
    const current = this.now();
    for (const [handle, state] of this.handles) {
      if (state.expiresAt <= current) this.handles.delete(handle);
    }
    while (this.handles.size >= MAX_ACTIVE_HANDLES) {
      const oldest = this.handles.keys().next().value as string | undefined;
      if (!oldest) break;
      this.handles.delete(oldest);
    }
  }

  issue(filePath: string, actorUserId: number, processCode: string): {
    file_handle: string;
    expires_at: string;
  } {
    this.purgeExpired();
    const fileHandle = randomToken();
    const expiresAt = this.now() + this.ttlMs;
    this.handles.set(fileHandle, {
      filePath,
      actorUserId,
      processCode,
      expiresAt,
      expectedFileSha256: null,
      confirmationNonce: null,
      confirmationVersion: 0,
      committedPayloadSha256: null,
      receipt: null,
    });
    return {
      file_handle: fileHandle,
      expires_at: new Date(expiresAt).toISOString(),
    };
  }

  private requireState(
    fileHandle: string,
    actorUserId: number,
    processCode: string,
  ): DxfHandleState {
    const state = this.handles.get(fileHandle);
    if (!state) {
      throw new DxfImportHandleError('DXF_HANDLE_INVALID', 'DXF 文件句柄不存在或已失效，请重新选择文件');
    }
    if (state.expiresAt <= this.now()) {
      this.handles.delete(fileHandle);
      throw new DxfImportHandleError('DXF_HANDLE_EXPIRED', 'DXF 文件句柄已过期，请重新选择文件');
    }
    if (state.actorUserId !== actorUserId || state.processCode !== processCode) {
      throw new DxfImportHandleError('DXF_HANDLE_MISMATCH', 'DXF 文件句柄与当前用户或工艺不一致');
    }
    return state;
  }

  resolveForParse(
    fileHandle: string,
    actorUserId: number,
    processCode: string,
  ): { file_path: string } {
    const state = this.requireState(fileHandle, actorUserId, processCode);
    if (state.receipt) {
      throw new DxfImportHandleError('DXF_ALREADY_COMMITTED', '该 DXF 确认版本已经提交');
    }
    return { file_path: state.filePath };
  }

  markParsed(
    fileHandle: string,
    actorUserId: number,
    processCode: string,
    expectedFileSha256: string,
  ): {
    confirmation_nonce: string;
    confirmation_version: number;
    expected_file_sha256: string;
  } {
    const state = this.requireState(fileHandle, actorUserId, processCode);
    if (state.receipt) {
      throw new DxfImportHandleError('DXF_ALREADY_COMMITTED', '该 DXF 确认版本已经提交');
    }
    state.expectedFileSha256 = normalizeSha256(expectedFileSha256);
    state.confirmationNonce = randomToken();
    state.confirmationVersion += 1;
    state.committedPayloadSha256 = null;
    return {
      confirmation_nonce: state.confirmationNonce,
      confirmation_version: state.confirmationVersion,
      expected_file_sha256: state.expectedFileSha256,
    };
  }

  authorizeCommit(input: {
    file_handle: string;
    actor_user_id: number;
    process_code: string;
    expected_file_sha256: string;
    confirmation_nonce: string;
    confirmation_version: number;
    payload_sha256: string;
  }): { replay_receipt: DxfStoredCommitReceipt | null } {
    const state = this.requireState(
      input.file_handle,
      input.actor_user_id,
      input.process_code,
    );
    const expectedSha = normalizeSha256(input.expected_file_sha256);
    const payloadSha = normalizeSha256(input.payload_sha256);
    if (
      state.expectedFileSha256 !== expectedSha
      || state.confirmationNonce !== input.confirmation_nonce
      || state.confirmationVersion !== input.confirmation_version
    ) {
      throw new DxfImportHandleError(
        'DXF_HANDLE_MISMATCH',
        'DXF 句柄、文件哈希或确认版本不一致，请重新解析',
      );
    }
    if (state.receipt) {
      if (state.committedPayloadSha256 !== payloadSha) {
        throw new DxfImportHandleError(
          'DXF_ALREADY_COMMITTED',
          '该确认版本已用不同候选内容提交，禁止复用',
        );
      }
      return { replay_receipt: state.receipt };
    }
    return { replay_receipt: null };
  }

  completeCommit(
    fileHandle: string,
    actorUserId: number,
    processCode: string,
    payloadSha256: string,
    receipt: DxfStoredCommitReceipt,
  ): void {
    // authorizeCommit 与 SQLite 提交在同一个同步 IPC 回调内连续执行；业务事务成功后
    // 不再用时钟过期让回执登记失败，否则恰逢 TTL 边界会出现“业务已提交、接口报错”。
    const state = this.handles.get(fileHandle);
    if (!state || state.actorUserId !== actorUserId || state.processCode !== processCode) {
      throw new DxfImportHandleError('DXF_HANDLE_MISMATCH', 'DXF 提交句柄状态不一致');
    }
    state.committedPayloadSha256 = normalizeSha256(payloadSha256);
    state.receipt = receipt;
  }

  cancel(fileHandle: string, actorUserId: number): void {
    const state = this.handles.get(fileHandle);
    if (state?.actorUserId === actorUserId) this.handles.delete(fileHandle);
  }
}

export const dxfImportHandleService = new DxfImportHandleService();
