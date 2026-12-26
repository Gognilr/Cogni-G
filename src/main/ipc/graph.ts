import { ipcMain, dialog } from 'electron';
import { IpcContext } from '../ipc-context';
import { graphRepository, FieldHasHistoricalReadingsError, validateFieldDictionaryRanges } from '../../repositories/graph-repository';
import type { AddNodeParams, UpdateNodeParams, AddEdgeParams, UpdateEdgeParams } from '../../repositories/graph-repository';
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
import { artifactVersionService, computeGraphRevisionContent } from '../../services/artifact-version-service';
import { graphVersionMocService } from '../../services/graph-version-moc-service';
import { contentSha256 } from '../../shared/contracts/canonical-hash';
import { registerGraphCatalogHandlers } from './graph-catalog';
import { graphBoundaryEditService, BoundaryEditError, validateEdgeDesign, hasEdgeDesignChange } from '../../services/graph-boundary-edit-service';
import { parseDictLedgerFile } from '../../services/dict-excel-import-service';
import { autoGenerateGraphFromLedger } from '../../services/graph-auto-layout-service';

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

  // Z1 ㊽（用户拍板撤下）：「从选中子图生成任务」界面入口已撤——预览要求字段语义映射已确认（mapping_status），但产品内没有任何入口能确认映射，现场字段全是 DRAFT，每次都停在满是英文码的阻断预览。建任务走原路径（建任务后在数据编辑页导入子图）。契约 src/shared/contracts/graph-task-generation.ts 保留并由 v62-w5 / v68-z1-file-evidence-graph 守护；将来要拿回须先补「确认语义映射」入口。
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

  // V6.8 H16：写入者署名取主进程认证会话（renderer 不能传）；取不到时退回「系统」，与本文件其它图谱审计一致。
  function boundaryActor(): string {
    try {
      const user = ctx.currentUser();
      return user.display_name || user.username || '系统';
    } catch { return '系统'; }
  }

  registerGraphCatalogHandlers(ctx, requireGraphEdit);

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
      // V6.8 H16：节点物理约束（physicalConstraintsJson）在服务端校验并同事务补记修改记录与审计；其余字段照旧。
      const updated = graphBoundaryEditService.updateNode(nodeId, params ?? {}, boundaryActor());
      return updated ? ipcOk({ nodeId }) : ipcErr('NOT_FOUND', `节点 ${nodeId} 不存在或已删除`);
    } catch (e) {
      if (e instanceof BoundaryEditError) return ipcErr(e.code, e.message);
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
    // Q-150：同一对节点、同一方向、同一类型只允许一条边——重复边上的流量会被守恒求和计两次
    if (graphRepository.findActiveEdge(params.fromNode, params.toNode, params.edgeType ?? 'material')) {
      return ipcErr('DUPLICATE_EDGE', '这两个节点之间已经有一条同方向、同类型的连线，不能重复连接；要改流量或端口请编辑已有连线');
    }
    // Q-150：建线时带的流量 / 单位 / 介质 / 设计参数与「编辑设计参数」走同一套服务端校验（不能为负、有流量必有字典内单位、与绑定流量字段单位一致）
    try {
      if (hasEdgeDesignChange(params as UpdateEdgeParams)) {
        const blankRow = {
          edge_id: '', from_node: params.fromNode, to_node: params.toNode, medium: null, flow_quantity: null, flow_unit: null,
          design_pressure: null, design_temperature: null, design_params_json: null,
          linked_flow_field_code: params.linkedFlowFieldCode ?? null, is_active: 1,
        } as unknown as Parameters<typeof validateEdgeDesign>[1];
        const norm = validateEdgeDesign(getDatabase(), blankRow, params as UpdateEdgeParams);
        params = { ...params, ...(norm as Partial<AddEdgeParams>) };
      }
    } catch (e) {
      if (e instanceof BoundaryEditError) return ipcErr(e.code, e.message);
      return ipcErr('DB_ERROR', (e as Error).message);
    }
    try {
      const edge = graphRepository.addEdge(params);
      auditRepository.writeAuditLog({
        action_code: 'GRAPH_EDGE_ADDED',
        action_target_type: 'graph_edge',
        action_target_uuid: edge.edge_id,
        operator_name: '系统',
        detail_json: JSON.stringify({ edge_id: edge.edge_id, from: params.fromNode, to: params.toNode, type: edge.edge_type, from_port: params.fromPort, to_port: params.toPort, flow_quantity: edge.flow_quantity ?? null, flow_unit: edge.flow_unit ?? null }),
      });
      return ipcOk(edge);
    } catch (e) {
      return ipcErr('DB_ERROR', (e as Error).message);
    }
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
    // Q-150：改类型后不得与同一对节点上的另一条边重复
    if (existingEdge && params?.edgeType && params.edgeType !== existingEdge.edge_type) {
      const dup = graphRepository.findActiveEdge(existingEdge.from_node, existingEdge.to_node, params.edgeType);
      if (dup && dup.edge_id !== edgeId) {
        return ipcErr('DUPLICATE_EDGE', '这两个节点之间已经有一条同方向、同类型的连线，不能改成重复的类型');
      }
    }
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
      // V6.8 H16：连线设计参数（介质 / 压力 / 温度 / 流量 / 单位 / 其它设计参数）在服务端校验并同事务补记修改记录与审计。
      const updated = graphBoundaryEditService.updateEdge(edgeId, params ?? {}, boundaryActor());
      return updated ? ipcOk({ edgeId }) : ipcErr('NOT_FOUND', `边 ${edgeId} 不存在或已删除`);
    } catch (e) {
      if (e instanceof BoundaryEditError) return ipcErr(e.code, e.message);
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
          node_code: node.node_code ?? null,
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
      // 预览节点附加只读元数据（block_name / label_source / attributes / suggested_texts）供人工核对，
      // 确认入库时仍严格走 dxfImportCommitPayloadSchema 的 strict DTO 边界。
      const previewNodes = candidateBoundary.data.nodes.map((node, idx) => {
        const raw = result.nodes[idx];
        return {
          ...node,
          block_name: raw?.block_name ?? node.display_name,
          label_source: raw?.label_source ?? 'block_name',
          attributes: raw?.attributes ?? {},
          suggested_texts: raw?.suggested_texts ?? [],
        };
      });
      return ipcOk({
        nodes: previewNodes,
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
  ipcMain.handle('graph:validatePhysics', (_event, processCode?: unknown) => {
    try {
      const { graphRagService } = require('../../services/graph-rag-service') as typeof import('../../services/graph-rag-service');
      return ipcOk(graphRagService.runValidationPreview(typeof processCode === 'string' ? processCode : null));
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
      // Z1 ㊹：文件来源证据没有批次根，按所属任务 fail-closed（不用 assertTaskAccess：它对不存在的任务放行）
      for (const taskId of graphDataOverlayService.resolveAccessTaskIds(parsed.data.snapshot_id)) {
        ctx.assertEntityAccess('task', taskId, 'read');
      }
      return ipcOk(graphDataOverlayService.get(parsed.data.snapshot_id));
    } catch (err) {
      return ipcErr((err as { errorCode?: string }).errorCode || 'GRAPH_OVERLAY_FAILED', (err as Error).message);
    }
  });

  // Z1 ㊽：从任务进入流程图——按任务找可叠加的证据快照。任务读权限 fail-closed（assertEntityAccess，不用对不存在任务放行的
  // assertTaskAccess）；找到的是权威快照时再过批次读权限。找不到返回 null，由界面如实说明「还没有冻结的数据」。
  const taskOverlaySchema = z.object({ task_id: z.number().int().positive() }).strict();
  ipcMain.handle('graph:findTaskOverlaySnapshot', (_event, input: unknown) => {
    const parsed = parseIpcInput(taskOverlaySchema, input);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.assertEntityAccess('task', parsed.data.task_id, 'read');
      const { graphDataOverlayService } = require('../../services/graph-data-overlay-service') as typeof import('../../services/graph-data-overlay-service');
      const found = graphDataOverlayService.findSnapshotForTask(parsed.data.task_id);
      if (found && found.batch_id) ctx.assertEntityAccess('production_batch', String(found.batch_id), 'read');
      return ipcOk(found);
    } catch (err) {
      return ipcErr((err as { errorCode?: string }).errorCode || 'GRAPH_TASK_OVERLAY_FAILED', (err as Error).message);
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
  const causalAssertionInputSchema = z.record(z.string(), z.unknown());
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

  // Z1 ㊽：原 graph:listDataOverlayCandidates（工具栏证据快照下拉的候选）随下拉一并下线——入口改为从任务进入
  //（graph:findTaskOverlaySnapshot）；候选投影本身仍在 graphDataOverlayService，供服务层测试守护。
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
      // Z1 ㊹：文件来源证据按所属任务 fail-closed
      for (const taskId of graphReplayService.resolveAccessTaskIds(parsed.data.snapshot_id)) {
        ctx.assertEntityAccess('task', taskId, 'read');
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
      // Z1 按钮普查：基线只在首次基于该工艺建分析任务（自动发布证据快照）或生成运行清单时自动登记，
      // 界面没有、也不该有手动「建立版本锚」的入口——旧提示让人去做一件做不到的事。
      if (!base) return ipcErr('GRAPH_REVISION_BASE_MISSING', '该工艺还没有可对比的版本基线。首次基于该工艺建立分析任务时会自动生成基线；之后再修改图谱，这里就能看到改了哪些节点、连线和测点绑定。');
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

  // Phase 5.5 旧表退役（graph:getRetirementStatus / graph:retireOldTables）：界面于 V6.8 S1-7 删除，
  // 主进程 handler 于 2026-09-30 负责人裁定一并删除（永久图谱模式，无运行时切换可退役）。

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
    // Q-088：区间 / 步长 / 约束类型的上下界关系校验（报错在填写处，而不是在流水线里）
    const rangeErr = validateFieldDictionaryRanges(params);
    if (rangeErr) return ipcErr('INVALID_PARAM', rangeErr);
    try {
      // Q-088：改单位会让历史读数、已建任务数值和规则界限整体错位——已有历史读数的字段必须显式确认
      if (params.unit !== undefined && !params.confirm_unit_change) {
        const before = graphRepository.getField(params.field_code);
        const oldUnit = (before?.unit ?? '') || '';
        const newUnit = (params.unit ?? '') || '';
        if (before && oldUnit !== newUnit) {
          const n = graphRepository.countFieldHistoryReadings(params.field_code);
          if (n > 0) {
            return ipcErr('UNIT_CHANGE_NEEDS_CONFIRM',
              `字段已有 ${n} 条历史读数，单位由「${oldUnit || '未设置'}」改为「${newUnit || '未设置'}」不会换算已有数值，请确认后再改`);
          }
        }
      }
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
      if (e instanceof FieldHasHistoricalReadingsError) {
        return ipcErr(e.errorCode, `该字段已有 ${e.readingCount} 条历史读数，不能删除`);
      }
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

  // ── P4-6 / P4-7：字典台账 Excel/CSV 导入预览 + 按台账一键自动排版生成流程图 ──

  const pickDictFileSchema = z.object({}).strict().optional();
  ipcMain.handle('graph:pickAndParseDictFile', async (_event, input?: unknown) => {
    const parsed = parseIpcInput(pickDictFileSchema, input);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      const result = await dialog.showOpenDialog({
        title: '选择参数字典台账文件（Excel / CSV）',
        filters: [
          { name: '表格文件 (*.xlsx, *.csv)', extensions: ['xlsx', 'csv'] },
          { name: '所有文件', extensions: ['*'] },
        ],
        properties: ['openFile'],
      });
      if (result.canceled || result.filePaths.length === 0) {
        return ipcOk({ canceled: true, preview: null });
      }
      const preview = await parseDictLedgerFile(result.filePaths[0]);
      return ipcOk({ canceled: false, preview });
    } catch (e) {
      const err = e as Error & { errorCode?: string };
      return ipcErr(err.errorCode || 'DICT_FILE_PARSE_FAILED', err.message || '字典台账文件解析失败');
    }
  });

  const autoLayoutLedgerItemSchema = z.object({
    field_code: z.string().trim().min(1).max(128),
    field_name: z.string().trim().min(1).max(256),
    unit: z.string().max(64).nullable().optional(),
    safe_range_min: z.number().finite().nullable().optional(),
    safe_range_max: z.number().finite().nullable().optional(),
    repeatability_r: z.number().finite().positive().nullable().optional(),
    test_method: z.string().max(128).nullable().optional(),
    equipment_tag: z.string().max(128).nullable().optional(),
    node_type: z.string().max(64).nullable().optional(),
    upstream_tag: z.string().max(256).nullable().optional(),
  }).strict();

  const autoGenerateFromLedgerSchema = z.object({
    process_code: z.string().trim().min(1).max(100),
    process_name: z.string().trim().max(200).nullable().optional(),
    mode: z.enum(['append', 'new_process']).default('new_process'),
    items: z.array(autoLayoutLedgerItemSchema).min(1).max(500),
  }).strict();

  ipcMain.handle('graph:autoGenerateFromLedger', (_event, input: unknown, capabilityToken?: string) => {
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    const parsed = parseIpcInput(autoGenerateFromLedgerSchema, input);
    if (!parsed.ok) return parsed.result;
    try {
      const result = autoGenerateGraphFromLedger({
        process_code: parsed.data.process_code,
        process_name: parsed.data.process_name ?? null,
        mode: parsed.data.mode,
        items: parsed.data.items,
        operator_name: boundaryActor(),
      });
      return ipcOk(result);
    } catch (e) {
      const err = e as Error & { errorCode?: string };
      return ipcErr(err.errorCode || 'GRAPH_AUTO_GENERATE_FAILED', err.message || '按台账自动生成流程图失败');
    }
  });


}
