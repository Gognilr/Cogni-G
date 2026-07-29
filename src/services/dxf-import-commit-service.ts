/**
 * V6.1 X2 · DXF 单事务提交服务
 *
 * 本服务只承担 X2 必需边界：
 * - 一次接收节点与基于 temp_id 的边；
 * - 严格、无猜测地解析临时 ID；
 * - 节点、边、审计在 graphRepository.batchCommitDxf 的同一 SQLite 事务提交；
 * - 审计操作者只接受主进程会话快照，不接受 renderer 自报身份。
 *
 * process_code/ACL、完整 zod 数量与长度上限、受控文件句柄和幂等收据由 X3/X4
 * 继续补齐，本服务不提前扩张其范围。
 */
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

function isNodeType(value: string): value is typeof NODE_TYPES[number] {
  return (NODE_TYPES as readonly string[]).includes(value);
}

function isEdgeType(value: string): value is typeof EDGE_TYPES[number] {
  return (EDGE_TYPES as readonly string[]).includes(value);
}

export interface DxfImportCommitNode {
  temp_id: string;
  display_name: string;
  node_type?: string;
  x: number;
  y: number;
  z?: number;
  node_code?: string | null;
  parent_area_code?: string | null;
}

export interface DxfImportCommitEdge {
  from_temp_id: string;
  to_temp_id: string;
  edge_type?: string;
}

export interface DxfImportCommitPayload {
  expected_file_sha256: string;
  nodes: DxfImportCommitNode[];
  edges: DxfImportCommitEdge[];
}

export interface DxfImportCommitActor {
  userId: number;
  username: string;
  name: string;
}

export interface DxfImportCommitReceipt {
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requiredText(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    fail('DXF_INPUT_INVALID', `${path} 必须是非空字符串`);
  }
  return value.trim();
}

function optionalText(value: unknown, path: string): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') {
    fail('DXF_INPUT_INVALID', `${path} 必须是字符串或 null`);
  }
  return value.trim();
}

function finiteNumber(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail('DXF_INPUT_INVALID', `${path} 必须是有限数值`);
  }
  return value;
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
  expectedFileSha256: string;
  nodes: DxfCommitNodeParams[];
  edges: DxfCommitEdgeParams[];
} {
  if (!isRecord(payload)) {
    fail('DXF_INPUT_INVALID', 'DXF 提交 payload 必须是对象');
  }

  const sha = requiredText(payload.expected_file_sha256, 'expected_file_sha256').toLowerCase();
  if (!SHA256_RE.test(sha)) {
    fail('DXF_INPUT_INVALID', 'expected_file_sha256 必须是 64 位十六进制 SHA-256');
  }
  if (!Array.isArray(payload.nodes) || payload.nodes.length === 0) {
    fail('DXF_INPUT_INVALID', 'nodes 必须是非空数组');
  }
  if (!Array.isArray(payload.edges)) {
    fail('DXF_INPUT_INVALID', 'edges 必须是数组');
  }

  const tempIds = new Set<string>();
  const nodes = payload.nodes.map((raw, index): DxfCommitNodeParams => {
    if (!isRecord(raw)) {
      fail('DXF_INPUT_INVALID', `nodes[${index}] 必须是对象`);
    }
    const tempId = requiredText(raw.temp_id, `nodes[${index}].temp_id`);
    if (tempIds.has(tempId)) {
      fail('DXF_TEMP_ID_INVALID', `nodes[${index}].temp_id 重复：${tempId}`);
    }
    tempIds.add(tempId);

    const rawNodeType = raw.node_type === undefined ? 'unit' : requiredText(raw.node_type, `nodes[${index}].node_type`);
    if (!isNodeType(rawNodeType)) {
      fail('DXF_INPUT_INVALID', `nodes[${index}].node_type 不受支持：${rawNodeType}`);
    }

    return {
      tempId,
      displayName: requiredText(raw.display_name, `nodes[${index}].display_name`),
      nodeType: rawNodeType as DxfCommitNodeParams['nodeType'],
      x: finiteNumber(raw.x, `nodes[${index}].x`),
      y: finiteNumber(raw.y, `nodes[${index}].y`),
      z: raw.z === undefined ? 0 : finiteNumber(raw.z, `nodes[${index}].z`),
      nodeCode: optionalText(raw.node_code, `nodes[${index}].node_code`) ?? null,
      parentAreaCode: optionalText(raw.parent_area_code, `nodes[${index}].parent_area_code`) ?? null,
      linkedFieldCode: null,
    };
  });

  const edges = payload.edges.map((raw, index): DxfCommitEdgeParams => {
    if (!isRecord(raw)) {
      fail('DXF_INPUT_INVALID', `edges[${index}] 必须是对象`);
    }
    const fromTempId = requiredText(raw.from_temp_id, `edges[${index}].from_temp_id`);
    const toTempId = requiredText(raw.to_temp_id, `edges[${index}].to_temp_id`);
    if (!tempIds.has(fromTempId) || !tempIds.has(toTempId)) {
      fail(
        'DXF_TEMP_ID_INVALID',
        `edges[${index}] 引用了 payload.nodes 中不存在的临时 ID：${fromTempId} -> ${toTempId}`,
      );
    }
    const rawEdgeType = raw.edge_type === undefined ? 'material' : requiredText(raw.edge_type, `edges[${index}].edge_type`);
    if (!isEdgeType(rawEdgeType)) {
      fail('DXF_INPUT_INVALID', `edges[${index}].edge_type 不受支持：${rawEdgeType}`);
    }
    return {
      fromTempId,
      toTempId,
      edgeType: rawEdgeType as DxfCommitEdgeParams['edgeType'],
    };
  });

  return { expectedFileSha256: sha, nodes, edges };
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
