import { ipcMain, dialog } from 'electron';
import { IpcContext } from '../ipc-context';
import { graphRepository } from '../../repositories/graph-repository';
import type { AddNodeParams, UpdateNodeParams, AddEdgeParams, UpdateEdgeParams, UpsertEquipmentClassParams } from '../../repositories/graph-repository';
import { auditRepository } from '../../repositories/audit-repository';
import { ipcOk, ipcErr, type IpcResult } from '../ipc-result';
// 【修复】导入 capabilityManager 用于写操作鉴权
import { capabilityManager } from '../ipc-capabilities';
import { getDatabase } from '../database';
// V6.0 E2：字段字典写路径的量纲缓存失效钩子（E1 遗留接线，见 list.md E1 完成记录第 ⑥ 条）
import { industrialQuantityService } from '../../services/industrial-quantity-service';
import { z } from 'zod';
import { parseIpcInput } from '../ipc-policy';
import {
  dxfImportCommitService,
  DxfImportCommitError,
  dxfImportCommitPayloadSchema,
  fingerprintDxfCommitPayload,
} from '../../services/dxf-import-commit-service';
import {
  dxfImportHandleService,
  DxfImportHandleError,
} from '../../services/dxf-import-handle-service';
import { productionBatchAccessService } from '../../services/production-batch-access-service';
import { measurementStateService } from '../../services/measurement-state-service';
import { constraintCompilerService } from '../../services/constraint-compiler-service';
import { graphDataOverlayService } from '../../services/graph-data-overlay-service';
import { graphReplayService } from '../../services/graph-replay-service';
import { graphTaskGenerationService } from '../../services/graph-task-generation-service';
import { productionBatchTaskService } from '../../services/production-batch-task-service';
import { GRAPH_TASK_GENERATION_CONTRACT } from '../../shared/contracts/graph-task-generation';
import { artifactVersionService, computeGraphRevisionContent } from '../../services/artifact-version-service';
import { graphVersionMocService } from '../../services/graph-version-moc-service';
import { contentSha256 } from '../../shared/contracts/canonical-hash';

const constraintCompilerInputSchema = z.object({
  process_code: z.string().trim().min(1).max(128),
  task_id: z.number().int().positive().optional(),
  snapshot_ref: z.string().trim().min(1).max(512).nullable().optional(),
  operation: z.enum(['INSPECT', 'WHAT_IF', 'REVERSE', 'GPBO', 'STRATEGY_POINT']).optional(),
  required_fields: z.array(z.string().trim().min(1).max(128)).max(256).optional(),
  require_balance: z.boolean().optional(),
  require_cycle_mode: z.boolean().optional(),
}).strict();

export function registerGraphHandlers(ctx: IpcContext): void {

  const graphTaskGenerationRequestSchema = z.object({
    snapshot_id: z.string().trim().min(1).max(256),
    node_ids: z.array(z.string().trim().min(1).max(128)).min(1).max(200),
    anchor_node_id: z.string().trim().min(1).max(128),
    window_start: z.string().trim().min(1).max(64),
    window_end: z.string().trim().min(1).max(64),
    target_summary: z.string().trim().min(1).max(4000),
    required_field_codes: z.array(z.string().trim().min(1).max(128)).max(256).optional(),
  }).strict();
  const graphTaskGenerationCreateSchema = graphTaskGenerationRequestSchema.extend({
    task_name: z.string().trim().min(1).max(200),
    responsible_user_id: z.number().int().positive(),
    executor_user_id: z.number().int().positive(),
  }).strict();
  const graphVersionMocPreviewSchema = z.object({
    process_code: z.string().trim().min(1).max(128),
    base_artifact_uid: z.string().trim().min(1).max(512).optional(),
    phase: z.enum(['DRAFT', 'REVIEW', 'SHADOW', 'PUBLISH']).default('REVIEW'),
    physical_recheck: z.enum(['PASS', 'FAIL', 'NOT_RUN']).default('NOT_RUN'),
    rule_recheck: z.enum(['PASS', 'FAIL', 'NOT_RUN']).default('NOT_RUN'),
    model_recheck: z.enum(['PASS', 'FAIL', 'NOT_RUN']).default('NOT_RUN'),
    independent_review: z.enum(['PASS', 'FAIL', 'NOT_RUN']).default('NOT_RUN'),
    reviewer_user_id: z.number().int().positive().nullable().optional(),
    external_moc_status: z.enum(['NOT_REQUIRED', 'PENDING', 'APPROVED', 'REJECTED']).default('NOT_REQUIRED'),
    external_moc_ref: z.string().trim().max(512).nullable().optional(),
    historical_task_reference: z.string().trim().max(512).nullable().optional(),
  }).strict();

  /** W5：所有字段、授权、快照和时间窗均在主进程重新解析，renderer 只提交选择意图。 */
  function buildGraphTaskGenerationPreview(
    input: z.infer<typeof graphTaskGenerationRequestSchema>,
    action: 'read' | 'execute',
  ) {
    for (const batchId of graphDataOverlayService.resolveAccessBatchIds(input.snapshot_id)) {
      ctx.assertEntityAccess('production_batch', batchId, 'read');
    }
    const replay = graphReplayService.replay({
      snapshotId: input.snapshot_id,
      windowStart: input.window_start,
      windowEnd: input.window_end,
      bucketCount: 32,
      anchorNodeId: input.anchor_node_id,
    });
    if (action === 'execute') ctx.assertEntityAccess('production_batch', replay.authority.batch_id, 'execute');

    const overlay = graphDataOverlayService.get(input.snapshot_id) as Record<string, any>;
    const selectedIdSet = new Set(input.node_ids);
    const selectedNodes = graphRepository.listAllNodes().filter(node => selectedIdSet.has(node.node_id));
    const overlayNodeById = new Map(
      (Array.isArray(overlay.nodes) ? overlay.nodes : []).map((node: any) => [String(node.node_id), node]),
    );
    const fieldCodes = new Set<string>();
    const metricsByNode = new Map<string, any[]>();
    for (const node of selectedNodes) {
      const metrics = graphRepository.listNodeMetrics(node.node_id) as any[];
      metricsByNode.set(node.node_id, metrics);
      for (const metric of metrics) if (typeof metric.field_code === 'string' && metric.field_code.trim()) fieldCodes.add(metric.field_code.trim());
    }
    const classifications = new Map<string, any>();
    if (fieldCodes.size > 0) {
      const codes = [...fieldCodes];
      try {
        const rows = getDatabase().prepare(`SELECT field_code,classification,external_send_allowed,enabled
          FROM field_classification WHERE field_code IN (${codes.map(() => '?').join(',')})`).all(...codes) as any[];
        for (const row of rows) classifications.set(String(row.field_code), row);
      } catch {
        // 没有分级事实时保持 UNKNOWN，不把缺失分级当作可外发或可生成。
      }
    }
    const fields = selectedNodes.flatMap(node => {
      const projected = overlayNodeById.get(node.node_id);
      const slots = new Map<string, any>(
        (Array.isArray(projected?.metric_slots) ? projected.metric_slots : []).map((slot: any) => [String(slot.field_code), slot]),
      );
      return (metricsByNode.get(node.node_id) ?? []).map(metric => {
        const classification = classifications.get(String(metric.field_code));
        const configuredClass = String(classification?.classification ?? '').toUpperCase();
        const fieldClassification = (['A', 'B', 'C'].includes(configuredClass) ? configuredClass : 'UNKNOWN') as 'A' | 'B' | 'C' | 'UNKNOWN';
        return {
          field_code: String(metric.field_code),
          field_name: String(metric.field_name || metric.field_code),
          node_id: node.node_id,
          role: metric.decision_role ?? metric.variable_role ?? null,
          mapping_status: metric.mapping_status ?? slots.get(String(metric.field_code))?.quality?.semantic_mapping_status ?? null,
          mapping_confidence: metric.mapping_confidence ?? slots.get(String(metric.field_code))?.quality?.mapping_confidence ?? null,
          measurement_status: metric.measurement_status ?? null,
          value_status: slots.get(String(metric.field_code))?.quality?.value_status ?? null,
          classification: fieldClassification,
          classification_enabled: Boolean(classification && Number(classification.enabled ?? 1) === 1),
          external_send_allowed: Boolean(classification && Number(classification.external_send_allowed) === 1 && fieldClassification !== 'C' && Number(metric.is_external_send) === 1),
          local_model_allowed: Number(metric.can_ml_input) === 1,
        };
      });
    });
    return graphTaskGenerationService.preview({
      node_ids: input.node_ids,
      anchor_node_id: input.anchor_node_id,
      target_summary: input.target_summary,
      required_field_codes: input.required_field_codes,
      nodes: selectedNodes.map(node => ({
        node_id: node.node_id,
        node_type: node.node_type,
        display_name: node.display_name,
        process_code: node.process_code ?? null,
        linked_field_code: node.linked_field_code ?? null,
      })),
      fields,
      evidence: {
        snapshot_id: replay.authority.snapshot_id,
        production_batch_id: replay.authority.batch_id,
        process_code: replay.authority.process_code,
        snapshot_status: replay.authority.snapshot_status,
        authorized: true,
        window_start: replay.window.selected.start,
        window_end: replay.window.selected.end,
        timezone: replay.window.selected.timezone,
        quality_grade: overlay.batch?.quality_grade ?? null,
      },
    });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Phase 5.1：CogniGraph 工艺图谱 IPC handlers（graph:* 命名空间）
  // 架构：双轨并行，旧六层 JSON 表不变；本命名空间操作 cp_graph_nodes / cp_graph_edges
  // ─────────────────────────────────────────────────────────────────────────

  // 【修复】图谱写操作鉴权辅助函数（含 LIC-1 cognigraph.edit 许可证门禁）
  function requireGraphEdit(capabilityToken?: string): IpcResult<never> | null {
    // LIC-1：cognigraph.edit 功能需要 enterprise 及以上许可证
    try {
      const { licenseService: _ls } = require('../../services/license-service') as typeof import('../../services/license-service');
      _ls.requireFeature('cognigraph.edit');
    } catch (e) {
      return ipcErr('FEATURE_NOT_LICENSED', (e as Error).message);
    }
    try {
      // 【W-2 修复联动】graph.edit 在 TTL 窗口内允许复用（前端会缓存 token 供连续
      // 写操作如批量绑定测点复用），不可按一次性消费处理，否则第二次复用必报
      // "需要有效的 capability token"。reusable:true 仅验证有效性，不删除条目。
      capabilityManager.verify(capabilityToken || '', 'graph.edit', { reusable: true });
      return null;
    } catch (e) {
      return ipcErr('CAPABILITY_REQUIRED', (e as Error).message);
    }
  }

  // ── 节点操作 ────────────────────────────────────────────────────────────────

  ipcMain.handle('graph:addNode', (_event, params: AddNodeParams, capabilityToken?: string) => {
    // 【修复】写操作需要鉴权
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    
    if (!params?.displayName || typeof params.displayName !== 'string') {
      return ipcErr('INVALID_PARAM', 'displayName 不能为空');
    }
    const validTypes = ['reactor', 'tank', 'heat-exchanger', 'pump', 'valve', 'sensor', 'unit', 'source', 'sink', 'sample'];
    if (params.nodeType && !validTypes.includes(params.nodeType)) {
      return ipcErr('INVALID_PARAM', `nodeType 必须是 ${validTypes.join('/')} 之一`);
    }
    try {
      const node = graphRepository.addNode(params);
      auditRepository.writeAuditLog({
        action_code: 'GRAPH_NODE_ADDED',
        action_target_type: 'graph_node',
        action_target_uuid: node.node_id,
        operator_name: '系统',
        detail_json: JSON.stringify({ node_id: node.node_id, display_name: node.display_name, node_type: node.node_type }),
      });
      return ipcOk(node);
    } catch (e) {
      return ipcErr('DB_ERROR', (e as Error).message);
    }
  });

  ipcMain.handle('graph:getNode', (_event, nodeId: string) => {
    if (!nodeId) return ipcErr('INVALID_PARAM', 'nodeId 不能为空');
    const node = graphRepository.getNode(nodeId);
    return node ? ipcOk(node) : ipcErr('NOT_FOUND', `节点 ${nodeId} 不存在`);
  });

  ipcMain.handle('graph:updateNode', (_event, nodeId: string, params: UpdateNodeParams, capabilityToken?: string) => {
    // 【修复】写操作需要鉴权
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    
    if (!nodeId) return ipcErr('INVALID_PARAM', 'nodeId 不能为空');
    const validTypes = ['reactor', 'tank', 'heat-exchanger', 'pump', 'valve', 'sensor', 'unit', 'source', 'sink', 'sample'];
    if (params?.nodeType && !validTypes.includes(params.nodeType)) {
      return ipcErr('INVALID_PARAM', `nodeType 必须是 ${validTypes.join('/')} 之一`);
    }
    try {
      const updated = graphRepository.updateNode(nodeId, params ?? {});
      return updated ? ipcOk({ nodeId }) : ipcErr('NOT_FOUND', `节点 ${nodeId} 不存在或已删除`);
    } catch (e) {
      return ipcErr('DB_ERROR', (e as Error).message);
    }
  });

  ipcMain.handle('graph:deleteNode', (_event, nodeId: string, capabilityToken?: string) => {
    // 【修复】写操作需要鉴权
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    
    if (!nodeId) return ipcErr('INVALID_PARAM', 'nodeId 不能为空');
    const deleted = graphRepository.softDeleteNode(nodeId);
    if (deleted) {
      auditRepository.writeAuditLog({
        action_code: 'GRAPH_NODE_DELETED',
        action_target_type: 'graph_node',
        action_target_uuid: nodeId,
        operator_name: '系统',
        detail_json: JSON.stringify({ node_id: nodeId }),
      });
    }
    return deleted ? ipcOk({ nodeId }) : ipcErr('NOT_FOUND', `节点 ${nodeId} 不存在`);
  });

  ipcMain.handle('graph:listNodes', () => {
    return ipcOk(graphRepository.listAllNodes());
  });

  // ── 边操作 ──────────────────────────────────────────────────────────────────

  ipcMain.handle('graph:addEdge', (_event, params: AddEdgeParams, capabilityToken?: string) => {
    // 【修复】写操作需要鉴权
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    
    if (!params?.fromNode || !params?.toNode) {
      return ipcErr('INVALID_PARAM', 'fromNode 和 toNode 不能为空');
    }
    const validEdgeTypes = ['material', 'energy', 'signal'];
    if (params.edgeType && !validEdgeTypes.includes(params.edgeType)) {
      return ipcErr('INVALID_PARAM', `edgeType 必须是 ${validEdgeTypes.join('/')} 之一`);
    }
    // 校验节点存在
    if (!graphRepository.getNode(params.fromNode)) {
      return ipcErr('NOT_FOUND', `源节点 ${params.fromNode} 不存在`);
    }
    if (!graphRepository.getNode(params.toNode)) {
      return ipcErr('NOT_FOUND', `目标节点 ${params.toNode} 不存在`);
    }
    // P0-A2：端口校验（节点有类目时，端口必须属于 ports_json 枚举，NULL 表示未指定允许）
    if (params.fromPort) {
      const fromPorts = graphRepository.getNodePorts(params.fromNode);
      if (fromPorts && !fromPorts.includes(params.fromPort)) {
        return ipcErr('INVALID_PORT', `源端口 "${params.fromPort}" 不属于该节点类目的可用端口`);
      }
    }
    if (params.toPort) {
      const toPorts = graphRepository.getNodePorts(params.toNode);
      if (toPorts && !toPorts.includes(params.toPort)) {
        return ipcErr('INVALID_PORT', `目标端口 "${params.toPort}" 不属于该节点类目的可用端口`);
      }
    }
    try {
      const edge = graphRepository.addEdge(params);
      auditRepository.writeAuditLog({
        action_code: 'GRAPH_EDGE_ADDED',
        action_target_type: 'graph_edge',
        action_target_uuid: edge.edge_id,
        operator_name: '系统',
        detail_json: JSON.stringify({ edge_id: edge.edge_id, from: params.fromNode, to: params.toNode, type: edge.edge_type, from_port: params.fromPort, to_port: params.toPort }),
      });
      return ipcOk(edge);
    } catch (e) {
      return ipcErr('DB_ERROR', (e as Error).message);
    }
  });

  ipcMain.handle('graph:getEdge', (_event, edgeId: string) => {
    if (!edgeId) return ipcErr('INVALID_PARAM', 'edgeId 不能为空');
    const edge = graphRepository.getEdge(edgeId);
    return edge ? ipcOk(edge) : ipcErr('NOT_FOUND', `边 ${edgeId} 不存在`);
  });

  ipcMain.handle('graph:updateEdge', (_event, edgeId: string, params: UpdateEdgeParams, capabilityToken?: string) => {
    // 【修复】写操作需要鉴权
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    
    if (!edgeId) return ipcErr('INVALID_PARAM', 'edgeId 不能为空');
    const validEdgeTypes = ['material', 'energy', 'signal'];
    if (params?.edgeType && !validEdgeTypes.includes(params.edgeType)) {
      return ipcErr('INVALID_PARAM', `edgeType 必须是 ${validEdgeTypes.join('/')} 之一`);
    }
    // P0-A2：端口校验（更新时同样校验）
    const existingEdge = graphRepository.getEdge(edgeId);
    if (existingEdge && params?.fromPort) {
      const fromPorts = graphRepository.getNodePorts(existingEdge.from_node);
      if (fromPorts && !fromPorts.includes(params.fromPort)) {
        return ipcErr('INVALID_PORT', `源端口 "${params.fromPort}" 不属于该节点类目的可用端口`);
      }
    }
    if (existingEdge && params?.toPort) {
      const toPorts = graphRepository.getNodePorts(existingEdge.to_node);
      if (toPorts && !toPorts.includes(params.toPort)) {
        return ipcErr('INVALID_PORT', `目标端口 "${params.toPort}" 不属于该节点类目的可用端口`);
      }
    }
    try {
      const updated = graphRepository.updateEdge(edgeId, params ?? {});
      return updated ? ipcOk({ edgeId }) : ipcErr('NOT_FOUND', `边 ${edgeId} 不存在或已删除`);
    } catch (e) {
      return ipcErr('DB_ERROR', (e as Error).message);
    }
  });

  ipcMain.handle('graph:deleteEdge', (_event, edgeId: string, capabilityToken?: string) => {
    // 【修复】写操作需要鉴权
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    
    if (!edgeId) return ipcErr('INVALID_PARAM', 'edgeId 不能为空');
    const deleted = graphRepository.softDeleteEdge(edgeId);
    if (deleted) {
      auditRepository.writeAuditLog({
        action_code: 'GRAPH_EDGE_DELETED',
        action_target_type: 'graph_edge',
        action_target_uuid: edgeId,
        operator_name: '系统',
        detail_json: JSON.stringify({ edge_id: edgeId }),
      });
    }
    return deleted ? ipcOk({ edgeId }) : ipcErr('NOT_FOUND', `边 ${edgeId} 不存在`);
  });

  ipcMain.handle('graph:listEdges', () => {
    return ipcOk(graphRepository.listAllEdges());
  });

  // ── 子图查询（GraphRAG 核心 API）──────────────────────────────────────────

  /**
   * graph:getSubgraph — BFS 双向子图提取
   * 用于 Phase 5.4 GraphRAG：提取异常节点周围子图，序列化为 YAML 注入 LLM
   * @param anchorNodeId  异常节点 ID
   * @param upDepth       上游追溯层数（默认 2）
   * @param downDepth     下游延伸层数（默认 1）
   */
  ipcMain.handle('graph:getSubgraph', (_event, anchorNodeId: string, upDepth?: number, downDepth?: number) => {
    // LIC-1：GraphRAG 子图推理需要 enterprise 及以上许可证
    try {
      const { licenseService: _ls } = require('../../services/license-service') as typeof import('../../services/license-service');
      _ls.requireFeature('graphrag.inference');
    } catch (e) {
      return ipcErr('FEATURE_NOT_LICENSED', (e as Error).message);
    }
    if (!anchorNodeId) return ipcErr('INVALID_PARAM', 'anchorNodeId 不能为空');
    const up   = typeof upDepth   === 'number' ? Math.max(0, Math.min(upDepth,   5)) : 2;
    const down = typeof downDepth === 'number' ? Math.max(0, Math.min(downDepth, 5)) : 1;
    try {
      const subgraph = graphRepository.getSubgraph(anchorNodeId, up, down);
      return ipcOk(subgraph);
    } catch (e) {
      return ipcErr('DB_ERROR', (e as Error).message);
    }
  });

  // ── Q1b 区域/工段管理（cp_graph_area_defs / cp_graph_stage_defs）─────────

  ipcMain.handle('graph:listAreaDefs', () => {
    try {
      const db = getDatabase();
      const rows = db.prepare('SELECT * FROM cp_graph_area_defs ORDER BY sort_order ASC, area_code ASC').all();
      return ipcOk(rows);
    } catch (e) { return ipcErr('DB_ERROR', (e as Error).message); }
  });

  ipcMain.handle('graph:upsertAreaDef', (_event, params: { area_code: string; area_name: string; area_segment?: number; sort_order?: number }, capabilityToken?: string) => {
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    if (!params?.area_code || !params?.area_name) return ipcErr('INVALID_PARAM', 'area_code 和 area_name 不能为空');
    try {
      const db = getDatabase();
      db.prepare(`
        INSERT INTO cp_graph_area_defs (area_code, area_name, area_segment, sort_order)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(area_code) DO UPDATE SET
          area_name    = excluded.area_name,
          area_segment = excluded.area_segment,
          sort_order   = excluded.sort_order
      `).run(params.area_code, params.area_name, params.area_segment ?? 1, params.sort_order ?? 0);
      return ipcOk({ area_code: params.area_code });
    } catch (e) { return ipcErr('DB_ERROR', (e as Error).message); }
  });

  ipcMain.handle('graph:deleteAreaDef', (_event, areaCode: string, capabilityToken?: string) => {
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    if (!areaCode) return ipcErr('INVALID_PARAM', 'areaCode 不能为空');
    try {
      const db = getDatabase();
      const changes = db.prepare('DELETE FROM cp_graph_area_defs WHERE area_code = ?').run(areaCode).changes;
      return changes > 0 ? ipcOk({ areaCode }) : ipcErr('NOT_FOUND', `区域 ${areaCode} 不存在`);
    } catch (e) { return ipcErr('DB_ERROR', (e as Error).message); }
  });

  ipcMain.handle('graph:listStageDefs', (_event, areaCode?: string) => {
    try {
      const db = getDatabase();
      const rows = areaCode
        ? db.prepare('SELECT * FROM cp_graph_stage_defs WHERE area_code = ? ORDER BY sort_order ASC, stage_code ASC').all(areaCode)
        : db.prepare('SELECT * FROM cp_graph_stage_defs ORDER BY sort_order ASC, stage_code ASC').all();
      return ipcOk(rows);
    } catch (e) { return ipcErr('DB_ERROR', (e as Error).message); }
  });

  ipcMain.handle('graph:upsertStageDef', (_event, params: { stage_code: string; stage_name: string; area_code?: string | null; sort_order?: number }, capabilityToken?: string) => {
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    if (!params?.stage_code || !params?.stage_name) return ipcErr('INVALID_PARAM', 'stage_code 和 stage_name 不能为空');
    try {
      const db = getDatabase();
      db.prepare(`
        INSERT INTO cp_graph_stage_defs (stage_code, stage_name, area_code, sort_order)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(stage_code) DO UPDATE SET
          stage_name = excluded.stage_name,
          area_code  = excluded.area_code,
          sort_order = excluded.sort_order
      `).run(params.stage_code, params.stage_name, params.area_code ?? null, params.sort_order ?? 0);
      return ipcOk({ stage_code: params.stage_code });
    } catch (e) { return ipcErr('DB_ERROR', (e as Error).message); }
  });

  ipcMain.handle('graph:deleteStageDef', (_event, stageCode: string, capabilityToken?: string) => {
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    if (!stageCode) return ipcErr('INVALID_PARAM', 'stageCode 不能为空');
    try {
      const db = getDatabase();
      const changes = db.prepare('DELETE FROM cp_graph_stage_defs WHERE stage_code = ?').run(stageCode).changes;
      return changes > 0 ? ipcOk({ stageCode }) : ipcErr('NOT_FOUND', `工段 ${stageCode} 不存在`);
    } catch (e) { return ipcErr('DB_ERROR', (e as Error).message); }
  });

  // ── 产品/中间产物定义（cp_graph_product_defs / cp_graph_product_metrics）──

  ipcMain.handle('graph:listProductDefs', (_event, productType?: string) => {
    try {
      const db = getDatabase();
      const rows = productType
        ? db.prepare('SELECT * FROM cp_graph_product_defs WHERE product_type = ? ORDER BY sort_order ASC, product_code ASC').all(productType)
        : db.prepare('SELECT * FROM cp_graph_product_defs ORDER BY sort_order ASC, product_code ASC').all();
      return ipcOk(rows);
    } catch (e) { return ipcErr('DB_ERROR', (e as Error).message); }
  });

  ipcMain.handle('graph:upsertProductDef', (_event, params: { product_code: string; product_name: string; product_type?: string; default_unit?: string | null; description?: string | null; is_active?: number; sort_order?: number }, capabilityToken?: string) => {
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    if (!params?.product_code || !params?.product_name) return ipcErr('INVALID_PARAM', 'product_code 和 product_name 不能为空');
    try {
      const db = getDatabase();
      db.prepare(`
        INSERT INTO cp_graph_product_defs (product_code, product_name, product_type, default_unit, description, is_active, sort_order)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(product_code) DO UPDATE SET
          product_name = excluded.product_name,
          product_type = excluded.product_type,
          default_unit = excluded.default_unit,
          description  = excluded.description,
          is_active    = excluded.is_active,
          sort_order   = excluded.sort_order
      `).run(params.product_code, params.product_name, params.product_type ?? 'product', params.default_unit ?? null, params.description ?? null, params.is_active ?? 1, params.sort_order ?? 0);
      return ipcOk({ product_code: params.product_code });
    } catch (e) { return ipcErr('DB_ERROR', (e as Error).message); }
  });

  ipcMain.handle('graph:deleteProductDef', (_event, productCode: string, capabilityToken?: string) => {
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    if (!productCode) return ipcErr('INVALID_PARAM', 'productCode 不能为空');
    try {
      const db = getDatabase();
      const def = db.prepare('SELECT id FROM cp_graph_product_defs WHERE product_code = ?').get(productCode) as { id: number } | undefined;
      if (!def) return ipcErr('NOT_FOUND', `产品 ${productCode} 不存在`);
      db.prepare('DELETE FROM cp_graph_product_metrics WHERE product_id = ?').run(def.id);
      db.prepare('DELETE FROM cp_graph_product_defs WHERE product_code = ?').run(productCode);
      return ipcOk({ productCode });
    } catch (e) { return ipcErr('DB_ERROR', (e as Error).message); }
  });

  ipcMain.handle('graph:listProductMetrics', (_event, productId: number) => {
    try {
      const db = getDatabase();
      const rows = db.prepare('SELECT * FROM cp_graph_product_metrics WHERE product_id = ? ORDER BY sort_order ASC, field_code ASC').all(productId);
      return ipcOk(rows);
    } catch (e) { return ipcErr('DB_ERROR', (e as Error).message); }
  });

  ipcMain.handle('graph:upsertProductMetric', (_event, params: { product_id: number; field_code: string; field_name: string; unit?: string | null; data_type?: string; sort_order?: number }, capabilityToken?: string) => {
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    if (!params?.product_id || !params?.field_code || !params?.field_name) return ipcErr('INVALID_PARAM', '必填字段不能为空');
    try {
      const db = getDatabase();
      db.prepare(`
        INSERT INTO cp_graph_product_metrics (product_id, field_code, field_name, unit, data_type, sort_order)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(product_id, field_code) DO UPDATE SET
          field_name = excluded.field_name,
          unit       = excluded.unit,
          data_type  = excluded.data_type,
          sort_order = excluded.sort_order
      `).run(params.product_id, params.field_code, params.field_name, params.unit ?? null, params.data_type ?? 'number', params.sort_order ?? 0);
      return ipcOk({ product_id: params.product_id, field_code: params.field_code });
    } catch (e) { return ipcErr('DB_ERROR', (e as Error).message); }
  });

  ipcMain.handle('graph:deleteProductMetric', (_event, id: number, capabilityToken?: string) => {
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    try {
      const db = getDatabase();
      const changes = db.prepare('DELETE FROM cp_graph_product_metrics WHERE id = ?').run(id).changes;
      return changes > 0 ? ipcOk({ id }) : ipcErr('NOT_FOUND', `指标 ${id} 不存在`);
    } catch (e) { return ipcErr('DB_ERROR', (e as Error).message); }
  });

  // ── 全量列表 + 统计（画布初始化/状态监控用）────────────────────────────

  ipcMain.handle('graph:listAll', (_event, processCode?: string) => {
    const pc = processCode || undefined;
    const nodes = graphRepository.listAllNodes(pc);
    let edges = graphRepository.listAllEdges();
    // 按工艺过滤时只保留两端节点均在结果集内的边
    if (pc) {
      const nodeSet = new Set(nodes.map(n => n.node_id));
      edges = edges.filter(e => nodeSet.has(e.from_node) && nodeSet.has(e.to_node));
    }
    return ipcOk({ nodes, edges });
  });

  // 阶段 A：列出已注册工艺定义（免令牌，读操作）
  ipcMain.handle('graph:listProcesses', () => {
    return ipcOk(productionBatchAccessService.filterProcesses(
      ctx.currentUser(),
      graphRepository.listProcesses(),
    ));
  });

  // 全局已绑定的 field_code → node_id（绑定选择器用于筛除已被占用字段，§3 全局唯一）
  ipcMain.handle('graph:listAllBoundMetrics', () => {
    return ipcOk(graphRepository.listAllBoundFieldCodes());
  });

  ipcMain.handle('graph:getStats', () => {
    return ipcOk(graphRepository.getStats());
  });

  // ── Phase 10：DXF 蓝图导入 ──────────────────────────────────────────────────

  const dxfProcessCodeSchema = z.string().trim().min(1).max(100);
  const dxfHandleSchema = z.string().trim().min(20).max(128).regex(/^[A-Za-z0-9_-]+$/);
  const dxfPickSchema = z.object({ process_code: dxfProcessCodeSchema }).strict();
  const dxfParseSchema = z.object({
    process_code: dxfProcessCodeSchema,
    file_handle: dxfHandleSchema,
  }).strict();
  const dxfCancelSchema = dxfParseSchema;

  function requireDxfProcess(processCode: string): void {
    if (!graphRepository.listProcesses().some(process => process.process_code === processCode)) {
      throw new DxfImportCommitError('DXF_INPUT_INVALID', `工艺不存在或不可编辑：${processCode}`);
    }
  }

  function requireDxfSecurity(capabilityToken?: string): IpcResult<never> | null {
    ctx.requireAdmin();
    const { licenseService } = require('../../services/license-service') as typeof import('../../services/license-service');
    licenseService.requireFeature('dxf.import');
    return requireGraphEdit(capabilityToken);
  }

  /**
   * blueprint:pickDxfFile
   * 打开文件选择对话框。绝对路径只保留在主进程，renderer 仅获得受控句柄。
   */
  ipcMain.handle('blueprint:pickDxfFile', async (
    _event,
    input: unknown,
    capabilityToken?: string,
  ) => {
    try {
      const authErr = requireDxfSecurity(capabilityToken);
      if (authErr) return authErr;
      const parsed = parseIpcInput(dxfPickSchema, input);
      if (!parsed.ok) return parsed.result;
      requireDxfProcess(parsed.data.process_code);
      const result = await dialog.showOpenDialog({
        title: '选择 P&ID 图纸文件',
        filters: [
          { name: 'AutoCAD DXF 图纸', extensions: ['dxf'] },
          { name: '所有文件', extensions: ['*'] },
        ],
        properties: ['openFile'],
      });
      if (result.canceled || result.filePaths.length === 0) {
        return ipcOk({ canceled: true, file_handle: null });
      }
      return ipcOk({
        canceled: false,
        ...dxfImportHandleService.issue(
          result.filePaths[0],
          ctx.actor().userId,
          parsed.data.process_code,
        ),
      });
    } catch (e) {
      const error = e as Error & { errorCode?: string };
      return ipcErr(error.errorCode || 'DXF_PICK_FAILED', error.message);
    }
  });

  /**
   * blueprint:parseDxf
   * 解析 .dxf 文件，返回节点和边候选列表（不写库，供人工确认）。
   */
  ipcMain.handle('blueprint:parseDxf', async (
    _event,
    input: unknown,
    capabilityToken?: string,
  ) => {
    try {
      const authErr = requireDxfSecurity(capabilityToken);
      if (authErr) return authErr;
      const parsed = parseIpcInput(dxfParseSchema, input);
      if (!parsed.ok) return parsed.result;
      requireDxfProcess(parsed.data.process_code);
      const actor = ctx.actor();
      const controlled = dxfImportHandleService.resolveForParse(
        parsed.data.file_handle,
        actor.userId,
        parsed.data.process_code,
      );
      // 文件大小护栏：parseDxf 为同步解析，超大图纸会阻塞主线程冻结界面。
      // 工艺 P&ID 通常仅数 MB，20MB 为宽松上限；超限直接拒绝并提示。
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const fs = require('fs') as typeof import('fs');
      const filePath = controlled.file_path;
      const MAX_DXF_MB = 20;
      let sizeMB = 0;
      try { sizeMB = fs.statSync(filePath).size / (1024 * 1024); } catch { /* stat 失败交由 parseDxf 报错 */ }
      if (sizeMB > MAX_DXF_MB) {
        return ipcErr('DXF_TOO_LARGE', `DXF 文件过大（${sizeMB.toFixed(1)}MB，上限 ${MAX_DXF_MB}MB）。超大图纸会阻塞界面，请拆分或精简后再导入。`);
      }
      // V6.1 X4：同步解析移出主线程。大小护栏保留（防内存），但"多大算卡"取决于
      // 实体数而非字节数——3MB 含十万实体的图纸照样冻界面，20MB 的简单图纸并不卡。
      const { dxfParseWorkerService, DxfParseError } = require('../dxf-parse-worker-service') as typeof import('../dxf-parse-worker-service');
      const crypto = require('crypto') as typeof import('crypto');
      const fileBytesBefore = fs.readFileSync(filePath);
      const expectedFileSha256 = crypto.createHash('sha256').update(fileBytesBefore).digest('hex');
      let result;
      try {
        result = await dxfParseWorkerService.parse(filePath).promise;
      } catch (parseError) {
        const code = parseError instanceof DxfParseError ? parseError.code : 'DXF_PARSE_FAILED';
        return ipcErr(code, (parseError as Error).message);
      }
      const fileBytesAfter = fs.readFileSync(filePath);
      const actualFileSha256 = crypto.createHash('sha256').update(fileBytesAfter).digest('hex');
      if (actualFileSha256 !== expectedFileSha256) {
        return ipcErr('DXF_FILE_CHANGED', 'DXF 文件在解析期间发生变化，请重新选择文件');
      }
      const confirmation = dxfImportHandleService.markParsed(
        parsed.data.file_handle,
        actor.userId,
        parsed.data.process_code,
        expectedFileSha256,
      );
      // 不信任解析库的动态输出：复用提交 strict schema，在候选进入 renderer 前
      // 校验数量、名称、枚举、有限坐标与临时端点完整性。
      const candidateBoundary = dxfImportCommitPayloadSchema.safeParse({
        process_code: parsed.data.process_code,
        file_handle: parsed.data.file_handle,
        confirmation_nonce: confirmation.confirmation_nonce,
        confirmation_version: confirmation.confirmation_version,
        expected_file_sha256: confirmation.expected_file_sha256,
        nodes: result.nodes.map(node => ({
          temp_id: node.temp_id,
          display_name: node.display_name,
          node_type: node.node_type,
          x: node.x,
          y: node.y,
          z: node.z,
        })),
        edges: result.edges.map(edge => ({
          from_temp_id: edge.from_node_temp_id,
          to_temp_id: edge.to_node_temp_id,
          edge_type: edge.edge_type,
        })),
      });
      if (!candidateBoundary.success) {
        return ipcErr(
          'DXF_INPUT_INVALID',
          `DXF 候选超出安全边界：${candidateBoundary.error.issues.map(issue => issue.path.join('.')).join('、')}`,
        );
      }
      return ipcOk({
        nodes: candidateBoundary.data.nodes,
        edges: candidateBoundary.data.edges.map(edge => ({
          from_node_temp_id: edge.from_temp_id,
          to_node_temp_id: edge.to_temp_id,
          edge_type: edge.edge_type,
        })),
        unmatched_lines: result.unmatched_lines,
        layers: result.layers,
        file_handle: parsed.data.file_handle,
        ...confirmation,
      });
    } catch (e) {
      const error = e as Error & { errorCode?: string };
      return ipcErr(error.errorCode || 'DXF_PARSE_FAILED', error.message);
    }
  });

  /**
   * blueprint:commitDxfImport
   * 将专家校对后的候选节点/边批量写入图谱库。
   *
   * 前端在人工确认画布上微调后调用，传入最终确定的节点和边参数列表。
   * 节点先批量插入（取得真实 node_id），再按 temp_id → node_id 映射插入边。
   */
  ipcMain.handle('blueprint:commitDxfImport', async (
    _event,
    payload: unknown,
    capabilityToken?: string,
  ) => {
    try {
      const authErr = requireDxfSecurity(capabilityToken);
      if (authErr) return authErr;
      const parsed = parseIpcInput(dxfImportCommitPayloadSchema, payload);
      if (!parsed.ok) return parsed.result;
      requireDxfProcess(parsed.data.process_code);
      const actor = ctx.actor();
      const payloadSha256 = fingerprintDxfCommitPayload(parsed.data);
      const authorization = dxfImportHandleService.authorizeCommit({
        file_handle: parsed.data.file_handle,
        actor_user_id: actor.userId,
        process_code: parsed.data.process_code,
        expected_file_sha256: parsed.data.expected_file_sha256,
        confirmation_nonce: parsed.data.confirmation_nonce,
        confirmation_version: parsed.data.confirmation_version,
        payload_sha256: payloadSha256,
      });
      if (authorization.replay_receipt) {
        return ipcOk({ ...authorization.replay_receipt, idempotent_replay: true });
      }
      const receipt = dxfImportCommitService.commit(parsed.data, actor);
      dxfImportHandleService.completeCommit(
        parsed.data.file_handle,
        actor.userId,
        parsed.data.process_code,
        payloadSha256,
        receipt,
      );
      return ipcOk({ ...receipt, idempotent_replay: false });
    } catch (e) {
      if (e instanceof DxfImportCommitError || e instanceof DxfImportHandleError) {
        return ipcErr(e.errorCode, e.message);
      }
      return ipcErr('DB_ERROR', (e as Error).message);
    }
  });

  ipcMain.handle('blueprint:cancelDxfImport', (
    _event,
    input: unknown,
  ) => {
    try {
      ctx.requireAuth();
      const parsed = parseIpcInput(dxfCancelSchema, input);
      if (!parsed.ok) return parsed.result;
      dxfImportHandleService.cancel(parsed.data.file_handle, ctx.actor().userId);
      return ipcOk({ canceled: true });
    } catch (e) {
      const error = e as Error & { errorCode?: string };
      return ipcErr(error.errorCode || 'DXF_CANCEL_FAILED', error.message);
    }
  });

  // Phase 5.4 GraphRAG ─────────────────────────────────────────────────────

  /**
   * graph:validatePhysics
   * 纯预览模式物理验证（不写审计日志），供工艺图谱页面展示质量守恒 + 液压头结果。
   */
  ipcMain.handle('graph:validatePhysics', () => {
    try {
      const { graphRagService } = require('../../services/graph-rag-service') as typeof import('../../services/graph-rag-service');
      return ipcOk(graphRagService.runValidationPreview());
    } catch (err) {
      return ipcErr('GRAPH_VALIDATION_FAILED', `物理验证失败: ${err}`);
    }
  });

  // V6.2 O1：约束只能由主进程从工业语义/图谱/规则事实源编译，renderer 不得提交 bounds 覆盖。
  ipcMain.handle('graph:compileConstraints', (_event, raw: unknown) => {
    const parsed = parseIpcInput(constraintCompilerInputSchema, raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      productionBatchAccessService.assertProcessScope(ctx.currentUser(), parsed.data.process_code);
      if (parsed.data.task_id) ctx.assertEntityAccess('task', parsed.data.task_id, 'read');
      return ipcOk(constraintCompilerService.compileForProcess(parsed.data.process_code, {
        operation: parsed.data.operation,
        taskId: parsed.data.task_id ?? null,
        snapshotRef: parsed.data.snapshot_ref ?? null,
        requiredFields: parsed.data.required_fields,
        requireBalance: parsed.data.require_balance,
        requireCycleMode: parsed.data.require_cycle_mode,
      }));
    } catch (error) {
      const err = error as { code?: string; errorCode?: string; message?: string };
      return ipcErr(err.code || err.errorCode || 'CONSTRAINT_COMPILATION_FAILED', err.message || '约束编译失败');
    }
  });

  /**
   * P0-D4：graph:validateTaskBalance
   * 对任务实际数据做物料衡算校正（DVR gross error 检测）。只读校验；
   * writeFlags=true 时把违规字段写入 task_data_quality_flags（提交审核前/手动按钮）。
   * 只警告不阻断——读操作，无需 Capability Token。
   */
  ipcMain.handle('graph:validateTaskBalance', (_event, taskId: number, writeFlags?: boolean) => {
    ctx.assertPositiveInt(taskId, 'taskId');
    const shouldWrite = writeFlags === true;
    ctx.assertEntityAccess('task', taskId, shouldWrite ? 'write' : 'read');
    try {
      const { graphRagService } = require('../../services/graph-rag-service') as typeof import('../../services/graph-rag-service');
      return ipcOk(graphRagService.validateTaskBalance(taskId, { writeFlags: shouldWrite }));
    } catch (err) {
      return ipcErr('TASK_BALANCE_FAILED', `衡算校正失败: ${err}`);
    }
  });

  // V6.2 I1：图谱数据叠加只接受显式 evidence snapshot，不按批次猜“最新任务”。
  const overlayRequestSchema = z.object({ snapshot_id: z.string().trim().min(1) }).strict();
  ipcMain.handle('graph:getDataOverlay', (_event, input: unknown) => {
    const parsed = parseIpcInput(overlayRequestSchema, input);
    if (!parsed.ok) return parsed.result;
    try {
      const { graphDataOverlayService } = require('../../services/graph-data-overlay-service') as typeof import('../../services/graph-data-overlay-service');
      // 先解析最小批次根，再逐个过实体 ACL；通过前不投影节点、指标或黄金值。
      for (const batchId of graphDataOverlayService.resolveAccessBatchIds(parsed.data.snapshot_id)) {
        ctx.assertEntityAccess('production_batch', batchId, 'read');
      }
      return ipcOk(graphDataOverlayService.get(parsed.data.snapshot_id));
    } catch (err) {
      return ipcErr((err as { errorCode?: string }).errorCode || 'GRAPH_OVERLAY_FAILED', (err as Error).message);
    }
  });

  // V6.2 W3：根因路径只接受显式 C1 快照和图谱锚点；不读取全库、不把 SHAP/BBN 伪称为已验证因果。
  const rootCausePathSchema = z.object({
    snapshot_id: z.string().trim().min(1),
    process_code: z.string().trim().min(1),
    batch_id: z.string().trim().min(1).nullable().optional(),
    anchor_node_id: z.string().trim().min(1).nullable().optional(),
    anchor_field_code: z.string().trim().min(1).nullable().optional(),
    task_id: z.number().int().positive().nullable().optional(),
    max_depth: z.number().int().min(1).max(8).optional(),
    max_paths: z.number().int().min(1).max(200).optional(),
    budget: z.object({
      max_nodes: z.number().int().positive().max(2000).optional(),
      max_edges: z.number().int().positive().max(4000).optional(),
      max_bytes: z.number().int().positive().max(2_000_000).optional(),
      max_tokens: z.number().int().positive().max(500_000).optional(),
    }).strict().optional(),
  }).strict().refine(value => Boolean(value.anchor_node_id || value.anchor_field_code), {
    message: 'anchor_node_id 或 anchor_field_code 至少提供一个',
  });
  ipcMain.handle('graph:rootCausePath', (_event, input: unknown) => {
    const parsed = parseIpcInput(rootCausePathSchema, input);
    if (!parsed.ok) return parsed.result;
    try {
      const { rootCauseEvidencePathService } = require('../../services/root-cause-evidence-path-service') as typeof import('../../services/root-cause-evidence-path-service');
      for (const batchId of rootCauseEvidencePathService.resolveAccessBatchIds(parsed.data.snapshot_id)) {
        ctx.assertEntityAccess('production_batch', batchId, 'read');
      }
      return ipcOk(rootCauseEvidencePathService.build({
        snapshotId: parsed.data.snapshot_id,
        processCode: parsed.data.process_code,
        batchId: parsed.data.batch_id ?? null,
        anchorNodeId: parsed.data.anchor_node_id ?? null,
        anchorFieldCode: parsed.data.anchor_field_code ?? null,
        taskId: parsed.data.task_id ?? null,
        maxDepth: parsed.data.max_depth,
        maxPaths: parsed.data.max_paths,
        budget: parsed.data.budget,
      }));
    } catch (err) {
      const error = err as { errorCode?: string; code?: string; message?: string };
      return ipcErr(error.errorCode || error.code || 'GRAPH_ROOT_CAUSE_FAILED', error.message || '根因证据路径生成失败');
    }
  });

  // 选择器只返回已授权批次下的权威快照最小投影；空列表即当前没有可用权威事实。
  // V6.2 H4：时态因果断言只读查询与追加式修订。旧 causal_edges 不在此通道改写。
  const causalAssertionProcessSchema = z.object({
    process_code: z.string().trim().min(1).optional(),
  }).strict();
  const causalAssertionHistorySchema = z.string().trim().min(1).max(512);
  const causalAssertionInputSchema = z.record(z.unknown());
  ipcMain.handle('graph:listCausalAssertions', (_event, input: unknown) => {
    const parsed = parseIpcInput(causalAssertionProcessSchema, input ?? {});
    if (!parsed.ok) return parsed.result;
    try {
      const { causalAssertionService } = require('../../services/causal-assertion-service') as typeof import('../../services/causal-assertion-service');
      return ipcOk(causalAssertionService.list(parsed.data.process_code ?? null));
    } catch (err) {
      const error = err as { errorCode?: string; message?: string };
      return ipcErr(error.errorCode || 'CAUSAL_ASSERTION_LIST_FAILED', error.message || '因果断言读取失败');
    }
  });

  ipcMain.handle('graph:getCausalAssertionHistory', (_event, assertionKey: unknown) => {
    const parsed = parseIpcInput(causalAssertionHistorySchema, assertionKey);
    if (!parsed.ok) return parsed.result;
    try {
      const { causalAssertionService } = require('../../services/causal-assertion-service') as typeof import('../../services/causal-assertion-service');
      return ipcOk(causalAssertionService.history(parsed.data));
    } catch (err) {
      const error = err as { errorCode?: string; message?: string };
      return ipcErr(error.errorCode || 'CAUSAL_ASSERTION_HISTORY_FAILED', error.message || '因果断言历史读取失败');
    }
  });

  ipcMain.handle('graph:appendCausalAssertion', (_event, input: unknown, capabilityToken?: string) => {
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    const parsed = parseIpcInput(causalAssertionInputSchema, input);
    if (!parsed.ok) return parsed.result;
    try {
      const { causalAssertionService } = require('../../services/causal-assertion-service') as typeof import('../../services/causal-assertion-service');
      return ipcOk(causalAssertionService.append(parsed.data as unknown as import('../../shared/contracts/causal-assertion').CausalAssertionInput));
    } catch (err) {
      const error = err as { errorCode?: string; message?: string };
      return ipcErr(error.errorCode || 'CAUSAL_ASSERTION_APPEND_FAILED', error.message || '因果断言追加失败');
    }
  });

  const overlayCandidateSchema = z.object({
    process_code: z.string().trim().min(1).optional(),
    limit: z.number().int().min(1).max(500).optional(),
  }).strict();
  ipcMain.handle('graph:listDataOverlayCandidates', (_event, input: unknown) => {
    const parsed = parseIpcInput(overlayCandidateSchema, input ?? {});
    if (!parsed.ok) return parsed.result;
    try {
      const actor = ctx.currentUser();
      const accessibleBatches = productionBatchAccessService.list(actor, parsed.data.process_code);
      const batchIds = accessibleBatches.map(row => String(row.id || '')).filter(Boolean);
      const { graphDataOverlayService } = require('../../services/graph-data-overlay-service') as typeof import('../../services/graph-data-overlay-service');
      return ipcOk(graphDataOverlayService.listCandidates(batchIds, parsed.data.process_code, parsed.data.limit));
    } catch (err) {
      return ipcErr((err as { errorCode?: string }).errorCode || 'GRAPH_OVERLAY_CANDIDATES_FAILED', (err as Error).message);
    }
  });

  // V6.2 W2：同一权威 snapshot 的批次时间轴回放。主进程只返回已聚合桶，
  // historian 原始点不穿过 IPC；快照及显式黄金批次均先过实体 ACL。
  const replayRequestSchema = z.object({
    snapshot_id: z.string().trim().min(1),
    window_start: z.string().trim().min(1).nullable().optional(),
    window_end: z.string().trim().min(1).nullable().optional(),
    bucket_count: z.number().int().min(8).max(300).optional(),
    anchor_node_id: z.string().trim().min(1).nullable().optional(),
  }).strict();
  ipcMain.handle('graph:getReplayTimeline', (_event, input: unknown) => {
    const parsed = parseIpcInput(replayRequestSchema, input);
    if (!parsed.ok) return parsed.result;
    try {
      const { graphReplayService } = require('../../services/graph-replay-service') as typeof import('../../services/graph-replay-service');
      for (const batchId of graphReplayService.resolveAccessBatchIds(parsed.data.snapshot_id)) {
        ctx.assertEntityAccess('production_batch', batchId, 'read');
      }
      return ipcOk(graphReplayService.replay({
        snapshotId: parsed.data.snapshot_id,
        windowStart: parsed.data.window_start ?? null,
        windowEnd: parsed.data.window_end ?? null,
        bucketCount: parsed.data.bucket_count,
        anchorNodeId: parsed.data.anchor_node_id ?? null,
      }));
    } catch (err) {
      return ipcErr((err as { errorCode?: string }).errorCode || 'GRAPH_REPLAY_FAILED', (err as Error).message);
    }
  });

  // V6.2 W5：只读预览。创建任务时必须再次调用同一服务，不能复用 renderer 自报的预览结果。
  ipcMain.handle('graph:previewTaskGeneration', (_event, input: unknown) => {
    const parsed = parseIpcInput(graphTaskGenerationRequestSchema, input);
    if (!parsed.ok) return parsed.result;
    try {
      return ipcOk(buildGraphTaskGenerationPreview(parsed.data, 'read'));
    } catch (err) {
      const error = err as { errorCode?: string; code?: string; message?: string };
      return ipcErr(error.errorCode || error.code || 'GRAPH_TASK_PREVIEW_FAILED', error.message || '图上建任务预览失败');
    }
  });

  // V6.2 W5：受控生产批次创建；成功后页面再调用既有 process:importSubgraph 完成六层字段装配。
  ipcMain.handle('graph:createTaskFromSubgraph', (_event, input: unknown) => {
    const parsed = parseIpcInput(graphTaskGenerationCreateSchema, input);
    if (!parsed.ok) return parsed.result;
    try {
      const currentUser = ctx.currentUser();
      const preview = buildGraphTaskGenerationPreview(parsed.data, 'execute');
      if (!preview.allowed) {
        return ipcErr('GRAPH_TASK_GENERATION_BLOCKED', preview.blockers.map(item => item.code).join(','));
      }
      const result = productionBatchTaskService.create({
        batch_id: preview.evidence.production_batch_id,
        task_name: parsed.data.task_name,
        target_summary: preview.target_summary,
        creator_name: currentUser.display_name || currentUser.username,
        creator_user_id: currentUser.id,
        responsible_user_id: parsed.data.responsible_user_id,
        executor_user_id: parsed.data.executor_user_id,
        graph_context: {
          contract: GRAPH_TASK_GENERATION_CONTRACT,
          snapshot_id: preview.evidence.snapshot_id,
          window_start: preview.evidence.window_start,
          window_end: preview.evidence.window_end,
          node_ids: preview.selected_node_ids,
          anchor_node_id: preview.anchor_node_id,
          preview_sha256: preview.preview_sha256,
        },
      });
      return ipcOk({ ...result, preview_sha256: preview.preview_sha256 });
    } catch (err) {
      const error = err as { errorCode?: string; code?: string; message?: string };
      return ipcErr(error.errorCode || error.code || 'GRAPH_TASK_CREATE_FAILED', error.message || '从图谱子图创建任务失败');
    }
  });

  // V6.2 W6：只读版本/MOC 预览。候选图谱始终由主进程从活图谱重算，不能接收 renderer 自报 graph_sha。
  ipcMain.handle('graph:previewVersionMoc', (_event, input: unknown) => {
    const parsed = parseIpcInput(graphVersionMocPreviewSchema, input);
    if (!parsed.ok) return parsed.result;
    try {
      const db = getDatabase();
      const currentUser = ctx.currentUser();
      const base = parsed.data.base_artifact_uid
        ? artifactVersionService.get(parsed.data.base_artifact_uid, db)
        : artifactVersionService.resolveCurrent('GRAPH_REVISION', parsed.data.process_code, db);
      if (!base) return ipcErr('GRAPH_REVISION_BASE_MISSING', '未找到指定工艺的 GRAPH_REVISION 基线工件，请先建立版本锚');
      if (base.kind !== 'GRAPH_REVISION' || base.scope_key !== parsed.data.process_code) {
        return ipcErr('GRAPH_REVISION_BASE_INVALID', '基线工件不是当前工艺的 GRAPH_REVISION');
      }
      if (!base.content_json) return ipcErr('GRAPH_REVISION_CONTENT_MISSING', '基线 GRAPH_REVISION 缺少内容，禁止生成 MOC 预览');
      const baseContent = JSON.parse(base.content_json) as Record<string, unknown>;
      const candidateContent = computeGraphRevisionContent(db, parsed.data.process_code);
      const reviewerId = parsed.data.reviewer_user_id ?? null;
      if (reviewerId != null && !db.prepare('SELECT 1 FROM users WHERE id=? AND is_active=1').get(reviewerId)) {
        return ipcErr('GRAPH_MOC_REVIEWER_INVALID', '独立复核人必须是当前有效用户');
      }
      const decision = graphVersionMocService.review({
        base: {
          ...(baseContent as any), revision_id: base.artifact_uid, graph_sha256: base.content_sha256, author_user_id: 0,
        },
        candidate: {
          ...(candidateContent as any), revision_id: `LIVE-${contentSha256(candidateContent)}`,
          graph_sha256: contentSha256(candidateContent), author_user_id: currentUser.id,
        },
        phase: parsed.data.phase ?? 'REVIEW',
        physical_recheck: parsed.data.physical_recheck ?? 'NOT_RUN',
        rule_recheck: parsed.data.rule_recheck ?? 'NOT_RUN',
        model_recheck: parsed.data.model_recheck ?? 'NOT_RUN',
        independent_review: parsed.data.independent_review ?? 'NOT_RUN',
        author_user_id: currentUser.id,
        reviewer_user_id: reviewerId,
        external_moc_status: parsed.data.external_moc_status ?? 'NOT_REQUIRED',
        external_moc_ref: parsed.data.external_moc_ref ?? null,
        historical_task_reference: parsed.data.historical_task_reference ?? `original_graph_revision:${base.artifact_uid}`,
      });
      return ipcOk(decision);
    } catch (err) {
      const error = err as { errorCode?: string; code?: string; message?: string };
      return ipcErr(error.errorCode || error.code || 'GRAPH_MOC_PREVIEW_FAILED', error.message || '图谱版本 MOC 预览失败');
    }
  });

  // ── Phase 5.5：旧表退役条件检查 + 执行 ──────────────────────────────────

  ipcMain.handle('graph:getRetirementStatus', () => {
    try {
      const { settingsRepository: sr } = require('../../repositories/settings-repository') as typeof import('../../repositories/settings-repository');
      const stats = graphRepository.getStats();
      const callCountStr = sr.get('graph_rag_call_count');
      const graphRagCallCount = parseInt(callCountStr ?? '0', 10);
      // 【修复】删除 is_graph_mode 运行时开关，永远使用图谱模式
      return ipcOk({
        node_count: stats.nodeCount,
        edge_count: stats.edgeCount,
        graph_rag_call_count: isNaN(graphRagCallCount) ? 0 : graphRagCallCount,
        // 删除 is_retired 字段，永久使用图谱模式（Clean-cut 原则）
        conditions: {
          nodes_ok: stats.nodeCount >= 10,
          calls_ok: (!isNaN(graphRagCallCount) && graphRagCallCount >= 5),
        },
      });
    } catch (err) {
      return ipcErr('RETIREMENT_STATUS_FAILED', `状态查询失败: ${err}`);
    }
  });

  ipcMain.handle('graph:retireOldTables', async (_event, capabilityToken?: string) => {
    // C-2 加固：退役操作不可逆且破坏性极强，在 license 守卫基础上额外要求 Capability Token 二次确认
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;

    // license 守卫：须具备 flagship license
    try {
      const { licenseService: ls } = require('../../services/license-service') as typeof import('../../services/license-service');
      ls.requireFeature('graph.retire');
    } catch (e) {
      return ipcErr('FEATURE_NOT_LICENSED', `功能 graph.retire 未授权：${(e as Error).message}`);
    }

    try {
      const { settingsRepository: sr } = require('../../repositories/settings-repository') as typeof import('../../repositories/settings-repository');
      const stats = graphRepository.getStats();
      if (stats.nodeCount < 10) {
        return ipcErr('RETIREMENT_CONDITION_FAILED', `节点数（${stats.nodeCount}）不足 10，暂不满足退役条件`);
      }
      const callCount = parseInt(sr.get('graph_rag_call_count') ?? '0', 10);
      if (isNaN(callCount) || callCount < 5) {
        return ipcErr('RETIREMENT_CONDITION_FAILED', `GraphRAG 调用次数（${isNaN(callCount) ? 0 : callCount}）不足 5，暂不满足退役条件`);
      }

      const { archiveMaintenanceService: ams } = require('../../services/archive-maintenance-service') as typeof import('../../services/archive-maintenance-service');
      const archiveResult = ams.archiveContextSnapshots();

      // 【修复】删除 is_graph_mode 设置，永久使用图谱模式，不再有运行时切换

      const { auditRepository: ar } = require('../../repositories/audit-repository') as typeof import('../../repositories/audit-repository');
      ar.writeAuditLog({
        action_code: 'GRAPH_MODE_ACTIVATED',
        action_target_type: 'system',
        action_target_id: 0,
        operator_name: 'admin',
        detail_json: JSON.stringify({
          archived_tasks: archiveResult.archived,
          total_tasks: archiveResult.total,
          node_count: stats.nodeCount,
          graph_rag_call_count: callCount,
          activated_at: new Date().toISOString(),
        }),
      });

      return ipcOk({
        archived_tasks: archiveResult.archived,
        total_tasks: archiveResult.total,
        is_graph_mode: true,
      });
    } catch (err) {
      return ipcErr('RETIREMENT_FAILED', `退役操作失败: ${err}`);
    }
  });

  // #10 配套：管理员「重置为内置工艺图谱」——#1 按工艺范围隔离：仅重置内置针状焦+未分类节点，
  // 保留其它已导入工艺包（FCC/乙烯等），重新播种内置针状焦完整拓扑。
  // 破坏性、不可撤销：requireAdmin + Capability Token（op='graph.reset'，一次性消费）双重守卫。
  ipcMain.handle('graph:resetToBuiltin', async (_event, capabilityToken?: string) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    try {
      capabilityManager.consume(capabilityToken || '', 'graph.reset');
    } catch (e) {
      return ipcErr('CAPABILITY_REQUIRED', (e as Error).message);
    }
    try {
      const { resetBuiltinGraphTopology } = require('../database') as typeof import('../database');
      const result = resetBuiltinGraphTopology(getDatabase());
      auditRepository.writeAuditLog({
        action_code: 'GRAPH_RESET_TO_BUILTIN',
        action_target_type: 'system',
        action_target_id: 0,
        operator_name: 'admin',
        detail_json: JSON.stringify({ ...result, reset_at: new Date().toISOString() }),
      });
      return ipcOk(result);
    } catch (err) {
      return ipcErr('GRAPH_RESET_FAILED', `图谱重置失败: ${err}`);
    }
  });

  ipcMain.handle('graph:extractSubgraph', (_event, anchorNodeId: string, upDepth = 2, downDepth = 1) => {
    if (!anchorNodeId || typeof anchorNodeId !== 'string') {
      return ipcErr('INVALID_PARAM', 'anchorNodeId 不能为空');
    }
    try {
      const { graphRagService } = require('../../services/graph-rag-service') as typeof import('../../services/graph-rag-service');
      const yaml = graphRagService.extractSubgraph(
        anchorNodeId,
        Math.min(Math.max(parseInt(String(upDepth), 10) || 2, 0), 5),
        Math.min(Math.max(parseInt(String(downDepth), 10) || 1, 0), 5),
      );
      return ipcOk({ yaml });
    } catch (err) {
      return ipcErr('GRAPH_EXTRACT_FAILED', `子图提取失败: ${err}`);
    }
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // CogniGraph Builder Phase 0 — 字段字典 + 节点-测点绑定 + 批量坐标
  // ═══════════════════════════════════════════════════════════════════════════

  // ── 字段字典 IPC ────────────────────────────────────────────────────────────

  ipcMain.handle('dict:upsertField', (_event, params: import('../../repositories/graph-repository').UpsertFieldParams, capabilityToken?: string) => {
    // 【修复】写操作需要鉴权
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    
    if (!params?.field_code?.trim() || !params?.field_name?.trim()) {
      return ipcErr('INVALID_PARAM', 'field_code 和 field_name 不能为空');
    }
    try {
      const entry = graphRepository.upsertField(params);
      // V6.0 E2：字段字典写成功后失效量纲缓存（E1 服务把 unit/standard_field_type 三查合一缓存
      // 在进程内；不失效会导致刚改过的字段仍按旧量纲过经济量纲门）。
      industrialQuantityService.clearCache();
      return ipcOk(entry);
    } catch (e) {
      return ipcErr('DICT_UPSERT_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('dict:getField', (_event, fieldCode: string) => {
    if (!fieldCode) return ipcErr('INVALID_PARAM', 'fieldCode 不能为空');
    try {
      const entry = graphRepository.getField(fieldCode);
      if (!entry) return ipcErr('DICT_NOT_FOUND', `字段 ${fieldCode} 不存在`);
      return ipcOk(entry);
    } catch (e) {
      return ipcErr('DICT_GET_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('dict:listFields', (_event, category?: string, processCode?: string | null) => {
    try {
      return ipcOk(graphRepository.listFields(category, processCode));
    } catch (e) {
      return ipcErr('DICT_LIST_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('dict:deleteField', (_event, fieldCode: string, capabilityToken?: string) => {
    // 【修复】写操作需要鉴权
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    
    if (!fieldCode) return ipcErr('INVALID_PARAM', 'fieldCode 不能为空');
    try {
      graphRepository.deleteField(fieldCode);
      industrialQuantityService.clearCache(); // 同 dict:upsertField：字典写路径统一失效量纲缓存
      return ipcOk(undefined);
    } catch (e) {
      return ipcErr('DICT_DELETE_FAILED', (e as Error).message);
    }
  });

  // ── 节点-测点绑定 IPC ────────────────────────────────────────────────────────

  ipcMain.handle('graph:listNodeMetrics', (_event, nodeId: string) => {
    if (!nodeId) return ipcErr('INVALID_PARAM', 'nodeId 不能为空');
    try {
      const node = graphRepository.getNode(nodeId);
      const metrics = graphRepository.listNodeMetrics(nodeId).map(metric => {
        const gate = measurementStateService.evaluateBinding(metric.field_code, node?.process_code ?? null);
        return {
          ...metric,
          measurement_gate_allowed: gate.allowed,
          measurement_gate_reasons: gate.reasons,
        };
      });
      return ipcOk(metrics);
    } catch (e) {
      return ipcErr('GRAPH_METRICS_LIST_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('graph:bindMetric', (_event, params: import('../../repositories/graph-repository').BindMetricParams, capabilityToken?: string) => {
    // 【修复】写操作需要鉴权
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    
    if (!params?.node_id || !params?.field_code) {
      return ipcErr('INVALID_PARAM', 'node_id 和 field_code 不能为空');
    }
    // 【修复】§3 全局唯一性：若该 field_code 已绑定在其他节点，直接阻断（不再仅警告）
    try {
      const existingNodes = graphRepository.listNodesByField(params.field_code);
      const otherNodes = existingNodes.filter(n => n !== params.node_id);
      
      if (otherNodes.length > 0) {
        // 阻断式错误：不再执行绑定
        return ipcErr('FIELD_ALREADY_BOUND', 
          `field_code ${params.field_code} 已绑定到其他节点 [${otherNodes.join(', ')}]，请先解绑后再绑定`);
      }
      
      const metric = graphRepository.bindMetric(params);
      return ipcOk({ metric });
    } catch (e) {
      return ipcErr('GRAPH_BIND_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('graph:unbindMetric', (_event, nodeId: string, fieldCode: string, capabilityToken?: string) => {
    // 【修复】写操作需要鉴权
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    
    if (!nodeId || !fieldCode) return ipcErr('INVALID_PARAM', 'nodeId 和 fieldCode 不能为空');
    try {
      const ok = graphRepository.unbindMetric(nodeId, fieldCode);
      return ipcOk({ removed: ok });
    } catch (e) {
      return ipcErr('GRAPH_UNBIND_FAILED', (e as Error).message);
    }
  });

  // ── 批量坐标更新 IPC ─────────────────────────────────────────────────────────

  ipcMain.handle('graph:batchUpdatePositions', (_event, updates: import('../../repositories/graph-repository').BatchPositionUpdate[], capabilityToken?: string) => {
    // 【修复】写操作需要鉴权
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;

    if (!Array.isArray(updates) || updates.length === 0) {
      return ipcErr('INVALID_PARAM', 'updates 不能为空数组');
    }
    try {
      graphRepository.batchUpdatePositions(updates);
      return ipcOk({ updated: updates.length });
    } catch (e) {
      return ipcErr('GRAPH_BATCH_POS_FAILED', (e as Error).message);
    }
  });

  // ── P0-A1：设备类目 CRUD ──────────────────────────────────────────────────────

  ipcMain.handle('graph:listEquipmentClasses', () => {
    try {
      return ipcOk(graphRepository.listEquipmentClasses());
    } catch (e) {
      return ipcErr('DB_ERROR', (e as Error).message);
    }
  });

  ipcMain.handle('graph:upsertEquipmentClass', (_event, params: UpsertEquipmentClassParams, capabilityToken?: string) => {
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    if (!params?.class_code || !params?.class_name) {
      return ipcErr('INVALID_PARAM', 'class_code 和 class_name 不能为空');
    }
    try {
      const def = graphRepository.upsertEquipmentClass(params);
      return ipcOk(def);
    } catch (e) {
      return ipcErr('DB_ERROR', (e as Error).message);
    }
  });

  ipcMain.handle('graph:deleteEquipmentClass', (_event, classCode: string, capabilityToken?: string) => {
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    if (!classCode) return ipcErr('INVALID_PARAM', 'classCode 不能为空');
    try {
      const ok = graphRepository.deleteEquipmentClass(classCode);
      return ipcOk({ removed: ok });
    } catch (e) {
      return ipcErr('BUILTIN_CLASS_DELETE_FORBIDDEN', (e as Error).message);
    }
  });
}
