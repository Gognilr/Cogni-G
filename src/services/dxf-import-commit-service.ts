/**
 * V6.1 X2/X3 · DXF 单事务提交与严格输入边界
 *
 * 本服务只承担 X2 必需边界：
 * - 一次接收节点与基于 temp_id 的边；
 * - 严格、无猜测地解析临时 ID；
 * - 节点、边、审计在 graphRepository.batchCommitDxf 的同一 SQLite 事务提交；
 * - 审计操作者只接受主进程会话快照，不接受 renderer 自报身份。
 *
 * X3 在 X2 原子事务之上补齐 strict zod DTO、工艺归属、数量/坐标/枚举/临时端点
 * 上限。受控文件句柄、确认 nonce 与重试回执由 dxf-import-handle-service 管理。
 */
import * as crypto from 'crypto';
import { semanticSha256Hex } from '../shared/contracts/canonical-hash';
import { z } from 'zod';
import {
  graphRepository,
  type DxfBatchCommitResult,
  type DxfCommitEdgeParams,
  type DxfCommitNodeParams,
  type DxfTransactionalAuditWriter,
} from '../repositories/graph-repository';
import { auditRepository } from '../repositories/audit-repository';
import type { AuditLog } from '../shared/types/audit';
import type { IpcActor } from '../main/ipc-context';

const NODE_TYPES = [
  'reactor',
  'tank',
  'heat-exchanger',
  'pump',
  'valve',
  'sensor',
  'unit',
  'source',
  'sink',
  'sample',
] as const;
const EDGE_TYPES = ['material', 'energy', 'signal'] as const;
const SHA256_RE = /^[0-9a-f]{64}$/i;
export const DXF_MAX_NODES = 5000;
export const DXF_MAX_EDGES = 10000;
export const DXF_MAX_TEXT = 200;
export const DXF_MAX_COORDINATE = 1_000_000;

const processCodeSchema = z.string().trim().min(1).max(100);
const opaqueTokenSchema = z.string().trim().min(20).max(128).regex(/^[A-Za-z0-9_-]+$/);
const tempIdSchema = z.string().trim().min(1).max(100)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/, '临时 ID 含不允许的字符');
const optionalBoundedText = z.string().trim().max(DXF_MAX_TEXT).nullable().optional();
const coordinateSchema = z.number().finite().min(-DXF_MAX_COORDINATE).max(DXF_MAX_COORDINATE);

export const dxfImportCommitNodeSchema = z.object({
  temp_id: tempIdSchema,
  display_name: z.string().trim().min(1).max(DXF_MAX_TEXT),
  node_type: z.enum(NODE_TYPES).default('unit'),
  x: coordinateSchema,
  y: coordinateSchema,
  z: coordinateSchema.default(0),
  node_code: optionalBoundedText,
  parent_area_code: optionalBoundedText,
}).strict();

export const dxfImportCommitEdgeSchema = z.object({
  from_temp_id: tempIdSchema,
  to_temp_id: tempIdSchema,
  edge_type: z.enum(EDGE_TYPES).default('material'),
}).strict();

export const dxfImportCommitPayloadSchema = z.object({
  process_code: processCodeSchema,
  file_handle: opaqueTokenSchema,
  confirmation_nonce: opaqueTokenSchema,
  confirmation_version: z.number().int().positive(),
  expected_file_sha256: z.string().trim().regex(SHA256_RE).transform(value => value.toLowerCase()),
  nodes: z.array(dxfImportCommitNodeSchema).min(1).max(DXF_MAX_NODES),
  edges: z.array(dxfImportCommitEdgeSchema).max(DXF_MAX_EDGES),
}).strict();

export type DxfImportCommitPayload = z.infer<typeof dxfImportCommitPayloadSchema>;

export interface DxfImportCommitActor {
  userId: number;
  username: string;
  name: string;
}

export interface DxfImportCommitReceipt {
  process_code: string;
  inserted_nodes: number;
  inserted_edges: number;
  node_ids: string[];
  edge_ids: string[];
  temp_id_to_node_id: Record<string, string>;
  expected_file_sha256: string;
  audit_id: number;
}

export class DxfImportCommitError extends Error {
  constructor(
    public readonly errorCode: 'DXF_INPUT_INVALID' | 'DXF_TEMP_ID_INVALID',
    message: string,
  ) {
    super(message);
    this.name = 'DxfImportCommitError';
  }
}

interface DxfGraphCommitPort {
  listProcesses(): Array<{ process_code: string }>;
  batchCommitDxf(
    nodes: DxfCommitNodeParams[],
    edges: DxfCommitEdgeParams[],
    writeAudit: DxfTransactionalAuditWriter,
  ): DxfBatchCommitResult;
}

interface DxfAuditPort {
  writeAuditLog(params: {
    action_code: string;
    action_target_type: string;
    action_target_id?: number;
    action_target_uuid?: string | null;
    operator_name: string;
    detail_json?: string;
  }): Pick<AuditLog, 'id'>;
}

function fail(
  code: 'DXF_INPUT_INVALID' | 'DXF_TEMP_ID_INVALID',
  message: string,
): never {
  throw new DxfImportCommitError(code, message);
}

function requiredText(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    fail('DXF_INPUT_INVALID', `${path} 必须是非空字符串`);
  }
  return value.trim();
}
function parseActor(actor: DxfImportCommitActor | IpcActor): DxfImportCommitActor {
  if (!actor || !Number.isInteger(actor.userId) || actor.userId <= 0) {
    fail('DXF_INPUT_INVALID', 'actor.userId 必须是正整数');
  }
  return {
    userId: actor.userId,
    username: requiredText(actor.username, 'actor.username'),
    name: requiredText(actor.name, 'actor.name'),
  };
}

function parsePayload(payload: unknown): {
  payload: DxfImportCommitPayload;
  processCode: string;
  expectedFileSha256: string;
  nodes: DxfCommitNodeParams[];
  edges: DxfCommitEdgeParams[];
} {
  const parsedResult = dxfImportCommitPayloadSchema.safeParse(payload);
  if (!parsedResult.success) {
    fail('DXF_INPUT_INVALID', parsedResult.error.issues
      .map(issue => `${issue.path.join('.') || 'payload'}: ${issue.message}`)
      .join('；'));
  }
  const validated = parsedResult.data;
  const processCode = validated.process_code;

  const tempIds = new Set<string>();
  const nodes = validated.nodes.map((raw, index): DxfCommitNodeParams => {
    const tempId = raw.temp_id;
    if (tempIds.has(tempId)) {
      fail('DXF_TEMP_ID_INVALID', `nodes[${index}].temp_id 重复：${tempId}`);
    }
    tempIds.add(tempId);
    return {
      tempId,
      displayName: raw.display_name,
      nodeType: raw.node_type,
      x: raw.x,
      y: raw.y,
      z: raw.z,
      nodeCode: raw.node_code || null,
      parentAreaCode: raw.parent_area_code || null,
      linkedFieldCode: null, processCode,
    };
  });

  const edgeKeys = new Set<string>();
  const edges = validated.edges.map((raw, index): DxfCommitEdgeParams => {
    const fromTempId = raw.from_temp_id;
    const toTempId = raw.to_temp_id;
    if (!tempIds.has(fromTempId) || !tempIds.has(toTempId)) {
      fail(
        'DXF_TEMP_ID_INVALID',
        `edges[${index}] 引用了 payload.nodes 中不存在的临时 ID：${fromTempId} -> ${toTempId}`,
      );
    }
    if (fromTempId === toTempId) {
      fail('DXF_TEMP_ID_INVALID', `edges[${index}] 不允许自环临时端点`);
    }
    const edgeKey = `${fromTempId}\u0000${toTempId}\u0000${raw.edge_type}`;
    if (edgeKeys.has(edgeKey)) {
      fail('DXF_TEMP_ID_INVALID', `edges[${index}] 重复`);
    }
    edgeKeys.add(edgeKey);
    return {
      fromTempId,
      toTempId,
      edgeType: raw.edge_type,
    };
  });

  return {
    payload: validated,
    processCode,
    expectedFileSha256: validated.expected_file_sha256,
    nodes,
    edges,
  };
}

export function fingerprintDxfCommitPayload(input: unknown): string {
  const payload = dxfImportCommitPayloadSchema.parse(input);
  // 裸摘要而非完整引用：下游 `dxfImportHandleService.authorizeCommit` 用 `normalizeSha256()`
  // 硬校验 64 位十六进制，带前缀会被判成 DXF_HANDLE_MISMATCH。
  return semanticSha256Hex('dxf.commit-payload', {
    process_code: payload.process_code,
    expected_file_sha256: payload.expected_file_sha256,
    confirmation_version: payload.confirmation_version,
    nodes: payload.nodes,
    edges: payload.edges,
  });
}

export class DxfImportCommitService {
  constructor(
    private readonly graph: DxfGraphCommitPort = graphRepository,
    private readonly audit: DxfAuditPort = auditRepository,
  ) {}

  commit(
    payload: unknown,
    actorInput: DxfImportCommitActor | IpcActor,
  ): DxfImportCommitReceipt {
    const actor = parseActor(actorInput);
    const parsed = parsePayload(payload);
    if (!this.graph.listProcesses().some(process => process.process_code === parsed.processCode)) {
      fail('DXF_INPUT_INVALID', `工艺不存在或不可编辑：${parsed.processCode}`);
    }

    const result = this.graph.batchCommitDxf(
      parsed.nodes,
      parsed.edges,
      commitResult => {
        const audit = this.audit.writeAuditLog({
          action_code: 'DXF_IMPORT_COMMITTED',
          action_target_type: 'graph_dxf_import',
          action_target_id: 0,
          action_target_uuid: commitResult.nodes[0]?.node_id ?? null,
          operator_name: actor.name,
          detail_json: JSON.stringify({
            operator_user_id: actor.userId,
            operator_username: actor.username,
            expected_file_sha256: parsed.expectedFileSha256,
            confirmation_version: parsed.payload.confirmation_version,
            process_code: parsed.processCode,
            node_count: commitResult.nodes.length,
            edge_count: commitResult.edges.length,
            node_ids: commitResult.nodes.map(node => node.node_id),
            edge_ids: commitResult.edges.map(edge => edge.edge_id),
            temp_id_to_node_id: commitResult.tempIdToNodeId,
          }),
        });
        return audit.id;
      },
    );

    if (typeof result.auditId !== 'number') {
      throw new Error('DXF 提交未生成事务内审计记录');
    }
    return {
      process_code: parsed.processCode,
      inserted_nodes: result.nodes.length,
      inserted_edges: result.edges.length,
      node_ids: result.nodes.map(node => node.node_id),
      edge_ids: result.edges.map(edge => edge.edge_id),
      temp_id_to_node_id: result.tempIdToNodeId,
      expected_file_sha256: parsed.expectedFileSha256,
      audit_id: result.auditId,
    };
  }
}

export const dxfImportCommitService = new DxfImportCommitService();
