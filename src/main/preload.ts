import { contextBridge, ipcRenderer } from 'electron';

/**
 * IPC 返回格式契约（B-4 务实方案②）
 * ────────────────────────────────────────────────────────────
 * 命名空间        返回格式
 * ────────────────────────────────────────────────────────────
 * task:*         原始值（裸对象/数组）；task:list → { tasks: [] }
 * process:*      原始值（裸对象/数组/boolean/null）
 * setting:*      原始值（字符串/对象/boolean）
 * model:*        原始值（裸对象/数组）
 * ml:*           原始值（裸对象/数组）
 * audit:*        原始值（裸对象/数组）
 * rule:*         原始值（裸对象/数组）
 * graph:*        IpcResult { ok: boolean, data?: T, errorMsg?: string }
 * dict:*         IpcResult { ok: boolean, data?: T, errorMsg?: string }
 * ────────────────────────────────────────────────────────────
 * 约定：新增 IPC 一律使用 IpcResult 格式（ipcOk/ipcErr），
 *       旧命名空间维持现状，不强制迁移。
 */
contextBridge.exposeInMainWorld('api', {
  task: {
    create: (params: unknown) => ipcRenderer.invoke('task:create', params),
    previewFromProductionBatch: (input: unknown) => ipcRenderer.invoke('task:previewFromProductionBatch', input),
    createFromProductionBatch: (input: unknown) => ipcRenderer.invoke('task:createFromProductionBatch', input),
    list: (params: unknown) => ipcRenderer.invoke('task:list', params),
    getById: (taskId: number) => ipcRenderer.invoke('task:getById', taskId),
    getByCode: (taskCode: string) => ipcRenderer.invoke('task:getByCode', taskCode),
    update: (taskId: number, updates: Record<string, unknown>) => ipcRenderer.invoke('task:update', taskId, updates),
    delete: (taskId: number, capabilityToken: string) => ipcRenderer.invoke('task:delete', taskId, capabilityToken),
    clone: (taskId: number, creatorName: string) => ipcRenderer.invoke('task:clone', taskId, creatorName),
    transition: (taskId: number, toStatus: string, operatorName: string, options?: { expected_status?: string; idempotency_key?: string }) => ipcRenderer.invoke('task:transition', taskId, toStatus, operatorName, options),
    setUnread: (taskId: number, unread: boolean) => ipcRenderer.invoke('task:setUnread', taskId, unread),
    getDetail: (taskId: number) => ipcRenderer.invoke('task:getDetail', taskId),
    listArchived: (params?: unknown) => ipcRenderer.invoke('task:listArchived', params),
    softArchive: (taskId: number) => ipcRenderer.invoke('task:softArchive', taskId),
    restoreArchived: (taskId: number) => ipcRenderer.invoke('task:restoreArchived', taskId),
    listSoftArchived: (params?: unknown) => ipcRenderer.invoke('task:listSoftArchived', params),
    deleteWithCascade: (taskId: number, capabilityToken: string) => ipcRenderer.invoke('task:deleteWithCascade', taskId, capabilityToken),
    receiveOfflineResult: (taskId: number, jsonTexts: string | string[], operatorName: string) => ipcRenderer.invoke('task:receiveOfflineResult', taskId, jsonTexts, operatorName),
    saveLocalNotes: (taskId: number, notes: string, noteType?: string) => ipcRenderer.invoke('task:saveLocalNotes', taskId, notes, noteType),
  },
  process: {
    saveRawMaterial: (taskId: number, material: unknown) => ipcRenderer.invoke('process:saveRawMaterial', taskId, material),
    saveRawMaterialMetrics: (taskId: number, rawMaterialId: number, metrics: unknown[]) => ipcRenderer.invoke('process:saveRawMaterialMetrics', taskId, rawMaterialId, metrics),
    saveDeviceAreas: (taskId: number, areas: unknown[]) => ipcRenderer.invoke('process:saveDeviceAreas', taskId, areas),
    saveProcessStages: (taskId: number, deviceAreaId: number, stages: unknown[]) => ipcRenderer.invoke('process:saveProcessStages', taskId, deviceAreaId, stages),
    saveProcessUnits: (taskId: number, stageId: number, units: unknown[]) => ipcRenderer.invoke('process:saveProcessUnits', taskId, stageId, units),
    saveMetricValues: (taskId: number, stageId: number, unitId: number, metrics: unknown[]) => ipcRenderer.invoke('process:saveMetricValues', taskId, stageId, unitId, metrics),
    saveStageResultValues: (taskId: number, stageId: number, results: unknown[]) => ipcRenderer.invoke('process:saveStageResultValues', taskId, stageId, results),
    saveProductResultValues: (taskId: number, products: unknown[]) => ipcRenderer.invoke('process:saveProductResultValues', taskId, products),
    // Phase 5 clean-cut：四层模板 preload 条目已删除
    listFieldTemplates: () => ipcRenderer.invoke('process:listFieldTemplates'),
    checkFieldDesensitization: (params: unknown) => ipcRenderer.invoke('process:checkFieldDesensitization', params),
    saveEvent: (taskId: number, event: unknown) => ipcRenderer.invoke('process:saveEvent', taskId, event),
    listEvents: (taskId: number) => ipcRenderer.invoke('process:listEvents', taskId),
    deleteEvent: (id: number) => ipcRenderer.invoke('process:deleteEvent', id),
    saveDataQualityFlag: (taskId: number, flag: unknown) => ipcRenderer.invoke('process:saveDataQualityFlag', taskId, flag),
    listDataQualityFlags: (taskId: number) => ipcRenderer.invoke('process:listDataQualityFlags', taskId),
    listLagConfigs: () => ipcRenderer.invoke('process:listLagConfigs'),
    saveLagConfig: (config: unknown) => ipcRenderer.invoke('process:saveLagConfig', config),
    updateLagConfig: (id: number, data: unknown) => ipcRenderer.invoke('process:updateLagConfig', id, data),
    deleteLagConfig: (id: number) => ipcRenderer.invoke('process:deleteLagConfig', id),
    getHistoricalParamStats: (fieldCode: string) => ipcRenderer.invoke('process:getHistoricalParamStats', fieldCode),
    deleteRawMaterialMetricValue: (id: number) => ipcRenderer.invoke('process:deleteRawMaterialMetricValue', id),
    deleteProductResultValue: (id: number) => ipcRenderer.invoke('process:deleteProductResultValue', id),
    deleteRawMaterial: (id: number) => ipcRenderer.invoke('process:deleteRawMaterial', id),
    deleteDeviceArea: (id: number) => ipcRenderer.invoke('process:deleteDeviceArea', id),
    clearTaskSection: (taskId: number, section: string) => ipcRenderer.invoke('process:clearTaskSection', taskId, section),
    updateRawMaterialMetricValue: (id: number, data: unknown) => ipcRenderer.invoke('process:updateRawMaterialMetricValue', id, data),
    updateMetricValue: (id: number, data: unknown) => ipcRenderer.invoke('process:updateMetricValue', id, data),
    updateStageResultValue: (id: number, data: unknown) => ipcRenderer.invoke('process:updateStageResultValue', id, data),
    updateProductMetricValue: (id: number, data: unknown) => ipcRenderer.invoke('process:updateProductMetricValue', id, data),
    listRawMaterialCatalog: (onlyActive?: boolean) => ipcRenderer.invoke('process:listRawMaterialCatalog', onlyActive),
    createRawMaterialCatalog: (data: unknown) => ipcRenderer.invoke('process:createRawMaterialCatalog', data),
    updateRawMaterialCatalog: (id: number, data: unknown) => ipcRenderer.invoke('process:updateRawMaterialCatalog', id, data),
    deleteRawMaterialCatalog: (id: number) => ipcRenderer.invoke('process:deleteRawMaterialCatalog', id),
    listCatalogMetrics: (catalogId: number) => ipcRenderer.invoke('process:listCatalogMetrics', catalogId),
    createCatalogMetric: (data: unknown) => ipcRenderer.invoke('process:createCatalogMetric', data),
    updateCatalogMetric: (id: number, data: unknown) => ipcRenderer.invoke('process:updateCatalogMetric', id, data),
    deleteCatalogMetric: (id: number) => ipcRenderer.invoke('process:deleteCatalogMetric', id),
    // CogniGraph Phase 4：图谱子图导入任务实例
    importSubgraph: (taskId: number, nodeIds: string[]) => ipcRenderer.invoke('process:importSubgraph', taskId, nodeIds),
    // P6-9：MAD 罕见值拦截 + 数字换位检测
    valueSanityCheck: (params: unknown) => ipcRenderer.invoke('process:valueSanityCheck', params),
  },
  audit: {
    exportPdf: (taskId: number, outputDir?: string, operatorName?: string, language?: 'zh' | 'en') => ipcRenderer.invoke('audit:exportPdf', taskId, outputDir, operatorName, language),
    listExternalCallAudits: (params: unknown) => ipcRenderer.invoke('audit:listExternalCallAudits', params),
    getExternalCallAuditDetail: (auditId: number) => ipcRenderer.invoke('audit:getExternalCallAuditDetail', auditId),
    listAuditLogsByTask: (taskId: number) => ipcRenderer.invoke('audit:listAuditLogsByTask', taskId),
    listAuditLogs: (params?: unknown) => ipcRenderer.invoke('audit:listAuditLogs', params),
    complianceStats: (fromIso: string, toIso: string) => ipcRenderer.invoke('audit:complianceStats', fromIso, toIso),
    complianceReportHtml: (stats: unknown, lang?: string) => ipcRenderer.invoke('audit:complianceReportHtml', stats, lang),
    verifyChain: () => ipcRenderer.invoke('audit:verifyChain'),
    listDesensitizationRules: () => ipcRenderer.invoke('audit:listDesensitizationRules'),
    createDesensitizationRule: (data: unknown) => ipcRenderer.invoke('audit:createDesensitizationRule', data),
    updateDesensitizationRule: (id: number, data: unknown) => ipcRenderer.invoke('audit:updateDesensitizationRule', id, data),
    deleteDesensitizationRule: (id: number, capabilityToken?: string) => ipcRenderer.invoke('audit:deleteDesensitizationRule', id, capabilityToken),
    listStrategyTemplates: () => ipcRenderer.invoke('audit:listStrategyTemplates'),
    createStrategyTemplate: (data: unknown) => ipcRenderer.invoke('audit:createStrategyTemplate', data),
    updateStrategyTemplate: (id: number, data: unknown) => ipcRenderer.invoke('audit:updateStrategyTemplate', id, data),
    // F6：策略模板按任务类型激活映射
    listTemplateActivations: () => ipcRenderer.invoke('audit:listTemplateActivations'),
    activateTemplateForTaskType: (taskType: string, templateId: number, operator: string) => ipcRenderer.invoke('audit:activateTemplateForTaskType', taskType, templateId, operator),
    deactivateTemplateForTaskType: (taskType: string, operator: string) => ipcRenderer.invoke('audit:deactivateTemplateForTaskType', taskType, operator),
    getActiveTemplateForTaskType: (taskType: string) => ipcRenderer.invoke('audit:getActiveTemplateForTaskType', taskType),
    listTaskFieldMappings: (taskId: number) => ipcRenderer.invoke('audit:listTaskFieldMappings', taskId),
    listDecisionSnapshots: (taskId: number) => ipcRenderer.invoke('audit:listDecisionSnapshots', taskId),
    computeKAnonymity: (taskId: number) => ipcRenderer.invoke('audit:computeKAnonymity', taskId),
    upsertRuleForField: (category: string, fieldCode: string, strategyType: string, allowExternalSend: boolean, configJson?: string) =>
      ipcRenderer.invoke('audit:upsertRuleForField', category, fieldCode, strategyType, allowExternalSend, configJson),
    // G6: DP 预算管理
    getDpBudget: () => ipcRenderer.invoke('audit:getDpBudget'),
    setDpBudgetLimit: (newLimit: number) => ipcRenderer.invoke('audit:setDpBudgetLimit', newLimit),
    resetDpBudgetToday: () => ipcRenderer.invoke('audit:resetDpBudgetToday'),
    // G7: 组合重识别风险
    computeReidentificationRisk: (taskId: number) => ipcRenderer.invoke('audit:computeReidentificationRisk', taskId),
  },
  field: {
    listAll: () => ipcRenderer.invoke('field:listAll'),
    getByCode: (fieldCode: string) => ipcRenderer.invoke('field:getByCode', fieldCode),
    setClassification: (params: unknown) => ipcRenderer.invoke('field:setClassification', params),
    batchSet: (items: unknown[]) => ipcRenderer.invoke('field:batchSet', items),
    markEconomicConfidential: () => ipcRenderer.invoke('field:markEconomicConfidential'),
    deleteClassification: (fieldCode: string) => ipcRenderer.invoke('field:deleteClassification', fieldCode),
    toggleClassificationEnabled: (fieldCode: string, enabled: boolean) => ipcRenderer.invoke('field:toggleClassificationEnabled', fieldCode, enabled),
    listRestoreAuditLogs: (taskId: number) => ipcRenderer.invoke('field:listRestoreAuditLogs', taskId),
    // 「填表批量导入」工具：分级矩阵 + 物理极值（导出模板 / 选 CSV 导入）
    exportSafetyTemplate: () => ipcRenderer.invoke('field:exportSafetyTemplate'),
    importSafetyCsv: () => ipcRenderer.invoke('field:importSafetyCsv'),
  },
  // DR-2: 绝对物理极值表（industrial_limits）
  industrialLimits: {
    list: () => ipcRenderer.invoke('industrialLimits:list'),
    upsert: (params: unknown, capabilityToken?: string) => ipcRenderer.invoke('industrialLimits:upsert', params, capabilityToken),
    delete: (paramCode: string, capabilityToken?: string) => ipcRenderer.invoke('industrialLimits:delete', paramCode, capabilityToken),
    setEnabled: (paramCode: string, enabled: boolean, capabilityToken?: string) => ipcRenderer.invoke('industrialLimits:setEnabled', paramCode, enabled, capabilityToken),
  },
  // 方案B：单位录入主表（录入下拉单一事实源）
  unit: {
    listForSelect: () => ipcRenderer.invoke('unit:listForSelect'),
    listAll: () => ipcRenderer.invoke('unit:listAll'),
    add: (params: unknown, token?: string) => ipcRenderer.invoke('unit:add', params, token),
    delete: (unitCode: string, token?: string) => ipcRenderer.invoke('unit:delete', unitCode, token),
  },
  // Phase 5.1 CogniGraph：工艺拓扑图谱（cp_graph_nodes / cp_graph_edges）
  // P0-A3：操作周期维度（cycle:*；写操作复用 graph.edit token）
  cycle: {
    list:           (nodeId: string)                                      => ipcRenderer.invoke('cycle:list', nodeId),
    listInProgress: ()                                                    => ipcRenderer.invoke('cycle:listInProgress'),
    listTypes:      ()                                                    => ipcRenderer.invoke('cycle:listTypes'),
    getContext:     (cycleId: number | null, cyclePhaseHours?: number | null) => ipcRenderer.invoke('cycle:getContext', cycleId, cyclePhaseHours),
    getTimeCoordinate: (cycleId: number, at?: string)                         => ipcRenderer.invoke('cycle:getTimeCoordinate', cycleId, at),
    start:          (params: unknown, token?: string)                     => ipcRenderer.invoke('cycle:start', params, token),
    end:            (cycleId: number, endedAt?: string, token?: string)   => ipcRenderer.invoke('cycle:end', cycleId, endedAt, token),
    update:         (cycleId: number, params: unknown, token?: string)    => ipcRenderer.invoke('cycle:update', cycleId, params, token),
    delete:         (cycleId: number, token?: string)                     => ipcRenderer.invoke('cycle:delete', cycleId, token),
    resetHealthBaseline: (params: unknown, token?: string)                => ipcRenderer.invoke('cycle:resetHealthBaseline', params, token),
    recordHealthEvidence: (params: unknown, token?: string)               => ipcRenderer.invoke('cycle:recordHealthEvidence', params, token),
  },
  plantCalendar: {
    list:       (processCode?: string)                         => ipcRenderer.invoke('plantCalendar:list', processCode),
    upsert:     (id: string | null, input: unknown, token?: string) => ipcRenderer.invoke('plantCalendar:upsert', id, input, token),
    coordinate: (processCode: string, at: string, cycle?: unknown) => ipcRenderer.invoke('plantCalendar:coordinate', processCode, at, cycle),
  },
  graph: {
    // ── 节点操作 ──
    addNode:    (params: unknown, token?: string)                         => ipcRenderer.invoke('graph:addNode', params, token),
    getNode:    (nodeId: string)                                          => ipcRenderer.invoke('graph:getNode', nodeId),
    updateNode: (nodeId: string, params: unknown, token?: string)         => ipcRenderer.invoke('graph:updateNode', nodeId, params, token),
    deleteNode: (nodeId: string, token?: string)                          => ipcRenderer.invoke('graph:deleteNode', nodeId, token),
    listNodes:  ()                                                        => ipcRenderer.invoke('graph:listNodes'),
    // ── 边操作 ──
    addEdge:    (params: unknown, token?: string)                         => ipcRenderer.invoke('graph:addEdge', params, token),
    getEdge:    (edgeId: string)                                          => ipcRenderer.invoke('graph:getEdge', edgeId),
    updateEdge: (edgeId: string, params: unknown, token?: string)         => ipcRenderer.invoke('graph:updateEdge', edgeId, params, token),
    deleteEdge: (edgeId: string, token?: string)                          => ipcRenderer.invoke('graph:deleteEdge', edgeId, token),
    listEdges:  ()                                        => ipcRenderer.invoke('graph:listEdges'),
    // ── 子图查询（GraphRAG 核心 API）──
    getSubgraph: (anchorNodeId: string, upDepth?: number, downDepth?: number) => ipcRenderer.invoke('graph:getSubgraph', anchorNodeId, upDepth, downDepth),
    // ── 全量 + 统计 ──
    listAll:    (processCode?: string)                    => ipcRenderer.invoke('graph:listAll', processCode),
    // V6.2 W4：按工艺作用域读取逐项工业就绪度清单（只读，不输出总分）。
    getReadiness: (processCode: string)                    => ipcRenderer.invoke('graphReadiness:get', { process_code: processCode }),
    // G2 拆分模块向后兼容：两个 adapter 仍调用 graph.list()，语义等同全图读取。
    list:       ()                                        => ipcRenderer.invoke('graph:listAll'),
    getStats:   ()                                        => ipcRenderer.invoke('graph:getStats'),
    // 阶段 A：工艺定义列表（免令牌）
    listProcesses: ()                                     => ipcRenderer.invoke('graph:listProcesses'),
    // ── Phase 5.4 GraphRAG 物理验证 ──
    validatePhysics: ()                                   => ipcRenderer.invoke('graph:validatePhysics'),
    // V6.2 O1：主进程唯一约束编译入口
    compileConstraints: (input: { process_code: string; task_id?: number; snapshot_ref?: string | null; operation?: 'INSPECT' | 'WHAT_IF' | 'REVERSE' | 'GPBO' | 'STRATEGY_POINT'; required_fields?: string[]; require_balance?: boolean; require_cycle_mode?: boolean }) => ipcRenderer.invoke('graph:compileConstraints', input),
    // ── P0-D4 DVR 衡算校正（任务实际数据逐节点物料平衡）──
    validateTaskBalance: (taskId: number, writeFlags?: boolean) => ipcRenderer.invoke('graph:validateTaskBalance', taskId, writeFlags),
    getDataOverlay: (input: { snapshot_id: string })               => ipcRenderer.invoke('graph:getDataOverlay', input),
    // V6.2 W3：同一权威快照的异常传播与根因证据路径（只读、内部 UI）。
    rootCausePath: (input: unknown)                                => ipcRenderer.invoke('graph:rootCausePath', input),
    // V6.2 H4：时态因果断言的只读历史与追加式修订。
    listCausalAssertions: (processCode?: string)                    => ipcRenderer.invoke('graph:listCausalAssertions', processCode ? { process_code: processCode } : {}),
    getCausalAssertionHistory: (assertionKey: string)                => ipcRenderer.invoke('graph:getCausalAssertionHistory', assertionKey),
    appendCausalAssertion: (input: unknown, token?: string)          => ipcRenderer.invoke('graph:appendCausalAssertion', input, token),
    listDataOverlayCandidates: (input?: { process_code?: string, limit?: number }) => ipcRenderer.invoke('graph:listDataOverlayCandidates', input || {}),
    getReplayTimeline: (input: { snapshot_id: string, window_start?: string | null, window_end?: string | null, bucket_count?: number, anchor_node_id?: string | null }) => ipcRenderer.invoke('graph:getReplayTimeline', input),
    previewTaskGeneration: (input: unknown) => ipcRenderer.invoke('graph:previewTaskGeneration', input),
    createTaskFromSubgraph: (input: unknown) => ipcRenderer.invoke('graph:createTaskFromSubgraph', input),
    // V6.2 W6：只读图谱版本差异/MOC 预览，发布必须走配置变更集四眼流程。
    previewVersionMoc: (input: unknown) => ipcRenderer.invoke('graph:previewVersionMoc', input),
    extractSubgraph: (anchorNodeId: string, upDepth?: number, downDepth?: number) => ipcRenderer.invoke('graph:extractSubgraph', anchorNodeId, upDepth, downDepth),
    // ── Phase 5.5 旧表退役 ──
    getRetirementStatus: ()                               => ipcRenderer.invoke('graph:getRetirementStatus'),
    retireOldTables:     (token?: string)                 => ipcRenderer.invoke('graph:retireOldTables', token),
    // #10：管理员重置为内置工艺图谱（清空+重新播种），需 Capability Token op='graph.reset'
    resetToBuiltin:      (token?: string)                 => ipcRenderer.invoke('graph:resetToBuiltin', token),
    // ── CogniGraph Builder P0：节点-测点绑定 + 批量坐标 ──
    listNodeMetrics:     (nodeId: string)                 => ipcRenderer.invoke('graph:listNodeMetrics', nodeId),
    listAllBoundMetrics: ()                               => ipcRenderer.invoke('graph:listAllBoundMetrics'),
    bindMetric:          (params: unknown, token?: string)                => ipcRenderer.invoke('graph:bindMetric', params, token),
    unbindMetric:        (nodeId: string, fieldCode: string, token?: string) => ipcRenderer.invoke('graph:unbindMetric', nodeId, fieldCode, token),
    batchUpdatePositions:(updates: unknown[], token?: string)             => ipcRenderer.invoke('graph:batchUpdatePositions', updates, token),
    // Q1b：区域/工段管理
    listAreaDefs:   ()                                    => ipcRenderer.invoke('graph:listAreaDefs'),
    upsertAreaDef:  (params: unknown, token?: string)     => ipcRenderer.invoke('graph:upsertAreaDef', params, token),
    deleteAreaDef:  (areaCode: string, token?: string)    => ipcRenderer.invoke('graph:deleteAreaDef', areaCode, token),
    listStageDefs:  (areaCode?: string)                   => ipcRenderer.invoke('graph:listStageDefs', areaCode),
    upsertStageDef: (params: unknown, token?: string)     => ipcRenderer.invoke('graph:upsertStageDef', params, token),
    deleteStageDef: (stageCode: string, token?: string)   => ipcRenderer.invoke('graph:deleteStageDef', stageCode, token),
    listProductDefs:    (productType?: string)                => ipcRenderer.invoke('graph:listProductDefs', productType),
    upsertProductDef:   (params: unknown, token?: string)    => ipcRenderer.invoke('graph:upsertProductDef', params, token),
    deleteProductDef:   (productCode: string, token?: string)=> ipcRenderer.invoke('graph:deleteProductDef', productCode, token),
    listProductMetrics: (productId: number)                  => ipcRenderer.invoke('graph:listProductMetrics', productId),
    upsertProductMetric:(params: unknown, token?: string)    => ipcRenderer.invoke('graph:upsertProductMetric', params, token),
    deleteProductMetric:(id: number, token?: string)         => ipcRenderer.invoke('graph:deleteProductMetric', id, token),
    // P0-A1 设备类目
    listEquipmentClasses:  ()                                   => ipcRenderer.invoke('graph:listEquipmentClasses'),
    upsertEquipmentClass:  (params: unknown, token?: string)    => ipcRenderer.invoke('graph:upsertEquipmentClass', params, token),
    deleteEquipmentClass:  (classCode: string, token?: string)  => ipcRenderer.invoke('graph:deleteEquipmentClass', classCode, token),
  },
  // ── CogniGraph Builder P0：字段字典（全局 field_code 注册表）────────────────
  dict: {
    upsertField: (params: unknown, token?: string)        => ipcRenderer.invoke('dict:upsertField', params, token),
    getField:    (fieldCode: string)                      => ipcRenderer.invoke('dict:getField', fieldCode),
    listFields:  (category?: string, processCode?: string | null) => ipcRenderer.invoke('dict:listFields', category, processCode),
    deleteField: (fieldCode: string, token?: string)      => ipcRenderer.invoke('dict:deleteField', fieldCode, token),
  },
  // V6.2 I3：测点语义/计量状态。读写均由主进程管理员 + strict schema 门控制。
  measurement: {
    get:              (input: unknown)                         => ipcRenderer.invoke('measurement:get', input),
    listExceptions:   (input?: unknown)                        => ipcRenderer.invoke('measurement:listExceptions', input || {}),
    evaluateBinding:  (input: unknown)                         => ipcRenderer.invoke('measurement:evaluateBinding', input),
    select:           (input: unknown)                         => ipcRenderer.invoke('measurement:select', input),
    revise:           (input: unknown, token?: string)          => ipcRenderer.invoke('measurement:revise', input, token),
    bind:             (input: unknown, token?: string)          => ipcRenderer.invoke('measurement:bind', input, token),
  },
  // ── Phase 10：DXF 蓝图导入 ───────────────────────────────────────────────
  blueprint: {
    pickDxfFile:     (input: { process_code: string }, capabilityToken?: string) => ipcRenderer.invoke('blueprint:pickDxfFile', input, capabilityToken),
    parseDxf:        (input: { process_code: string; file_handle: string }, capabilityToken?: string) => ipcRenderer.invoke('blueprint:parseDxf', input, capabilityToken),
    commitDxfImport: (payload: unknown, capabilityToken?: string) => ipcRenderer.invoke('blueprint:commitDxfImport', payload, capabilityToken),
    cancelDxfImport: (input: { process_code: string; file_handle: string }) => ipcRenderer.invoke('blueprint:cancelDxfImport', input),
  },
  // ── P0-B1：历史数据离线文件导入网关 ─────────────────────────────────────
  // V6.1 P1：导入流水线六步状态只读聚合。进度全部由数据库事实派生，
  // 渲染层不得再用会话态变量自算 done/attention（list.md 第三节裁定第 7 条）。
  pipeline: {
    getState:          (batchId: number)                                        => ipcRenderer.invoke('pipeline:getState', { batchId }),
  },
  // V6.3 R1：唯一决策编排控制面；R2 负责把这些方法接入现有决策中心旅程。
  decisionPipeline: {
    start:             (input: unknown)                                         => ipcRenderer.invoke('decisionPipeline:start', input),
    get:               (runId: string)                                          => ipcRenderer.invoke('decisionPipeline:get', { run_id: runId }),
    cancel:            (runId: string)                                          => ipcRenderer.invoke('decisionPipeline:cancel', { run_id: runId }),
    retry:             (runId: string, idempotencyKey: string)                  => ipcRenderer.invoke('decisionPipeline:retry', { run_id: runId, idempotency_key: idempotencyKey }),
  },
  historian: {
    pickFile:          ()                                                       => ipcRenderer.invoke('historian:pickFile'),
    pickMappingCsv:    ()                                                       => ipcRenderer.invoke('historian:pickMappingCsv'),
    // V6.1 P6：opts 可带 automaticMapping 受控选择上下文（工艺/来源/厂区/装置/布局），
    // 服务端据此返回映射决策计划；表头指纹与映射结论一律服务端计算，前端报不了。
    previewFile:       (filePath: string, opts?: unknown)                       => ipcRenderer.invoke('historian:previewFile', filePath, opts),
    importFile:        (opts: unknown, token?: string)                          => ipcRenderer.invoke('historian:importFile', opts, token),
    reprocessUnmapped: (batchId: number | undefined, token?: string)            => ipcRenderer.invoke('historian:reprocessUnmapped', batchId, token),
    listBatches:       ()                                                       => ipcRenderer.invoke('historian:listBatches'),
    getBatchDetail:    (batchId: number)                                        => ipcRenderer.invoke('historian:getBatchDetail', batchId),
    deleteBatch:       (batchId: number, token?: string)                        => ipcRenderer.invoke('historian:deleteBatch', batchId, token),
    listMappings:      ()                                                       => ipcRenderer.invoke('historian:listMappings'),
    listUnmappedTags:  ()                                                       => ipcRenderer.invoke('historian:listUnmappedTags'),
    upsertMapping:     (params: unknown, token?: string)                        => ipcRenderer.invoke('historian:upsertMapping', params, token),
    deleteMapping:     (id: number, token?: string)                             => ipcRenderer.invoke('historian:deleteMapping', id, token),
    importMappingsCsv: (filePath: string, token?: string)                       => ipcRenderer.invoke('historian:importMappingsCsv', filePath, token),
    computeHeaderSig:  (headers: string[])                                      => ipcRenderer.invoke('historian:computeHeaderSig', headers),
    listMappingTemplates: ()                                                    => ipcRenderer.invoke('historian:listMappingTemplates'),
    matchTemplate:     (headerSig: string, processCode?: string | null)         => ipcRenderer.invoke('historian:matchTemplate', headerSig, processCode),
    saveMappingTemplate: (params: unknown, token?: string)                      => ipcRenderer.invoke('historian:saveMappingTemplate', params, token),
    deleteMappingTemplate: (templateId: number, token?: string)                 => ipcRenderer.invoke('historian:deleteMappingTemplate', templateId, token),
    detectWindows:     (batchId: number, opts?: unknown, token?: string, processScope?: string | null) => ipcRenderer.invoke('historian:detectWindows', batchId, opts, token, processScope),
    listWindows:       (batchId?: number, status?: string, processCode?: string | null) => ipcRenderer.invoke('historian:listWindows', batchId, status, processCode),
    confirmWindows:    (windowIds: number[], mode: string, extra?: unknown, token?: string) => ipcRenderer.invoke('historian:confirmWindows', windowIds, mode, extra, token),
    rejectWindow:      (windowId: number, token?: string)                       => ipcRenderer.invoke('historian:rejectWindow', windowId, token),
    queryTemporal:     (fieldCodes: string[], t0: string, intervalMins: number) => ipcRenderer.invoke('historian:queryTemporal', fieldCodes, t0, intervalMins),
    querySamples:      (fieldCode: string, fromIso?: string, toIso?: string, limit?: number) => ipcRenderer.invoke('historian:querySamples', fieldCode, fromIso, toIso, limit),
    listSampleFields:  ()                                                       => ipcRenderer.invoke('historian:listSampleFields'),
    replayViolations:  (opts?: unknown)                                          => ipcRenderer.invoke('historian:replayViolations', opts),
    createViolationTask: (params: unknown)                                       => ipcRenderer.invoke('historian:createViolationTask', params),
    // P0-D3 多速率时滞对齐
    previewLabelPairing: ()                                                      => ipcRenderer.invoke('historian:previewLabelPairing'),
    commitLabelPairing:  (token?: string, selected?: Array<{ field_code: string; sampled_at: string }>) => ipcRenderer.invoke('historian:commitLabelPairing', token, selected),
    estimateResidence:   (fieldCode: string, processCode?: string | null)         => ipcRenderer.invoke('historian:estimateResidence', fieldCode, processCode),
    // G8 历史相似工况检索（MASS）
    findSimilarEpisodes: (fieldCode: string, tFrom: string, tTo: string, topK?: number) => ipcRenderer.invoke('historian:findSimilarEpisodes', fieldCode, tFrom, tTo, topK),
  },
  desensitization: {
    preview: (taskId: number) => ipcRenderer.invoke('desensitization:preview', taskId),
    previewFull: (taskId: number) => ipcRenderer.invoke('desensitization:previewFull', taskId),
    confirmOutboundFields: (taskId: number, confirmations: unknown[]) => ipcRenderer.invoke('desensitization:confirmOutboundFields', taskId, confirmations),
    process: (taskId: number, operatorName: string, externalCallId?: number) => ipcRenderer.invoke('desensitization:process', taskId, operatorName, externalCallId),
    restore: (taskId: number, desensitizedResult: unknown, operatorName: string, capabilityToken: string) => ipcRenderer.invoke('desensitization:restore', taskId, desensitizedResult, operatorName, capabilityToken),
    getMappings: (taskId: number) => ipcRenderer.invoke('desensitization:getMappings', taskId),
    pipelineProcess: (taskId: number) => ipcRenderer.invoke('desensitization:pipelineProcess', taskId),
    pipelineRestore: (taskId: number, modelResult: unknown) => ipcRenderer.invoke('desensitization:pipelineRestore', taskId, modelResult),
  },
  recommendation: {
    listByTask: (taskId: number) => ipcRenderer.invoke('recommendation:listByTask', taskId),
    getDetail: (recommendationId: number) => ipcRenderer.invoke('recommendation:getDetail', recommendationId),
    buildActionPackage: (params: unknown) => ipcRenderer.invoke('recommendation:buildActionPackage', params),
    getActionPackage: (recommendationId: number) => ipcRenderer.invoke('recommendation:getActionPackage', { recommendation_id: recommendationId }),
    decide: (params: unknown) => ipcRenderer.invoke('recommendation:decide', params),
    decideBatch: (params: unknown[]) => ipcRenderer.invoke('recommendation:decideBatch', params),
    saveFeedback: (params: unknown) => ipcRenderer.invoke('recommendation:saveFeedback', params),
    getFeedbacks: (taskId: number) => ipcRenderer.invoke('recommendation:getFeedbacks', taskId),
  },
  workflow: {
    submitExecutionFeedback: (params: unknown) => ipcRenderer.invoke('workflow:submitExecutionFeedback', params),
  },
  rule: {
    listConstraintRules: (params?: unknown) => ipcRenderer.invoke('rule:listConstraintRules', params),
    createConstraintRule: (data: unknown, capabilityToken?: string) => ipcRenderer.invoke('rule:createConstraintRule', data, capabilityToken),
    getConstraintRuleDetail: (ruleId: number) => ipcRenderer.invoke('rule:getConstraintRuleDetail', ruleId),
    updateConstraintRule: (ruleId: number, data: unknown, capabilityToken?: string) => ipcRenderer.invoke('rule:updateConstraintRule', ruleId, data, capabilityToken),
    deleteConstraintRule: (ruleId: number, capabilityToken?: string) => ipcRenderer.invoke('rule:deleteConstraintRule', ruleId, capabilityToken),
    // V5.3 E1 表达式约束规则（规则引擎 2.0）：list/save 免 token，delete 需 Capability 二次确认
    listExpressionRules: (processCode?: string | null) => ipcRenderer.invoke('rule:listExpressionRules', processCode),
    saveExpressionRule: (input: unknown) => ipcRenderer.invoke('rule:saveExpressionRule', input),
    deleteExpressionRule: (ruleId: number, capabilityToken?: string) => ipcRenderer.invoke('rule:deleteExpressionRule', ruleId, capabilityToken),
    confirmDraftRule: (ruleId: number, capabilityToken?: string) => ipcRenderer.invoke('rule:confirmDraftRule', ruleId, capabilityToken),
    ignoreDraftRule: (ruleId: number, capabilityToken?: string) => ipcRenderer.invoke('rule:ignoreDraftRule', ruleId, capabilityToken),
    countDraftRules: () => ipcRenderer.invoke('rule:countDraftRules'),
    exportConstraintRules: () => ipcRenderer.invoke('rule:exportConstraintRules'),
    previewConstraintRulesImport: () => ipcRenderer.invoke('rule:previewConstraintRulesImport'),
    importConstraintRules: (previewId: string, capabilityToken?: string) => ipcRenderer.invoke('rule:importConstraintRules', previewId, capabilityToken),
    listExpertExperiences: (params?: unknown) => ipcRenderer.invoke('rule:listExpertExperiences', params),
    createExpertExperience: (data: unknown, capabilityToken?: string) => ipcRenderer.invoke('rule:createExpertExperience', data, capabilityToken),
    getExpertExperienceDetail: (expId: number) => ipcRenderer.invoke('rule:getExpertExperienceDetail', expId),
    updateExpertExperience: (expId: number, data: unknown, capabilityToken?: string) => ipcRenderer.invoke('rule:updateExpertExperience', expId, data, capabilityToken),
    deleteExpertExperience: (expId: number, capabilityToken?: string) => ipcRenderer.invoke('rule:deleteExpertExperience', expId, capabilityToken),
    listCaseReviews: (params?: unknown) => ipcRenderer.invoke('rule:listCaseReviews', params),
    createCaseReviewFromTask: (taskId: number) => ipcRenderer.invoke('rule:createCaseReviewFromTask', taskId),
    updateCaseReview: (caseId: number, data: unknown, capabilityToken?: string) => ipcRenderer.invoke('rule:updateCaseReview', caseId, data, capabilityToken),
    getCaseReviewDetail: (caseId: number) => ipcRenderer.invoke('rule:getCaseReviewDetail', caseId),
    markCaseAsGoldenTask: (caseId: number, capabilityToken?: string) => ipcRenderer.invoke('rule:markCaseAsGoldenTask', caseId, capabilityToken),
    deleteCaseReview: (caseId: number, capabilityToken?: string) => ipcRenderer.invoke('rule:deleteCaseReview', caseId, capabilityToken),
  },
  prompt: {
    listTemplates: (params?: unknown) => ipcRenderer.invoke('prompt:listTemplates', params),
    getTemplateDetail: (templateCode: string) => ipcRenderer.invoke('prompt:getTemplateDetail', templateCode),
    listVersions: (templateCode: string) => ipcRenderer.invoke('prompt:listVersions', templateCode),
    getVersionWinRates: (templateCode: string) => ipcRenderer.invoke('prompt:getVersionWinRates', templateCode),
    getVersionDetail: (templateCode: string, versionNo: string) => ipcRenderer.invoke('prompt:getVersionDetail', templateCode, versionNo),
    createVersion: (data: unknown) => ipcRenderer.invoke('prompt:createVersion', data),
    activateVersion: (templateCode: string, versionNo: string) => ipcRenderer.invoke('prompt:activateVersion', templateCode, versionNo),
    rollbackVersion: (templateCode: string, targetVersionNo: string) => ipcRenderer.invoke('prompt:rollbackVersion', templateCode, targetVersionNo),
    getActiveTemplate: (taskType: string, modelType?: string) => ipcRenderer.invoke('prompt:getActiveTemplate', taskType, modelType),
    getUsageByTask: (taskId: number) => ipcRenderer.invoke('prompt:getUsageByTask', taskId),
    renderPreview: (templateCode: string, versionNo: string, taskType: string) => ipcRenderer.invoke('prompt:renderPreview', templateCode, versionNo, taskType),
    renderTemplate: (templateCode: string, versionNo: string, taskId: number, modelType?: string) => ipcRenderer.invoke('prompt:renderTemplate', templateCode, versionNo, taskId, modelType),
    isSeedVersion: (templateCode: string, versionNo: string) => ipcRenderer.invoke('prompt:isSeedVersion', templateCode, versionNo),
    canDeleteVersion: (templateCode: string, versionNo: string) => ipcRenderer.invoke('prompt:canDeleteVersion', templateCode, versionNo),
    deleteVersion: (templateCode: string, versionNo: string) => ipcRenderer.invoke('prompt:deleteVersion', templateCode, versionNo),
    getProcessDomainBlock: () => ipcRenderer.invoke('prompt:getProcessDomainBlock'),
    setProcessDomainBlock: (processCode: string, text: string) => ipcRenderer.invoke('prompt:setProcessDomainBlock', processCode, text),
  },
  model: {
    setConfig: (config: unknown) => ipcRenderer.invoke('model:setConfig', config),
    getConfig: () => ipcRenderer.invoke('model:getConfig'),
    callExternalModel: (taskId: number, operatorName: string, capabilityToken: string) => ipcRenderer.invoke('model:callExternalModel', taskId, operatorName, capabilityToken),
    enqueue: (taskId: number, operatorName: string, capabilityToken: string, providerIds?: string[]) => ipcRenderer.invoke('model:enqueue', taskId, operatorName, capabilityToken, providerIds),
    queueStatus: () => ipcRenderer.invoke('model:queueStatus'),
    listProviders: () => ipcRenderer.invoke('model:listProviders'),
    getProvider: (id: string) => ipcRenderer.invoke('model:getProvider', id),
    saveProvider: (config: unknown) => ipcRenderer.invoke('model:saveProvider', config),
    deleteProvider: (id: string) => ipcRenderer.invoke('model:deleteProvider', id),
    setDefaultProvider: (id: string) => ipcRenderer.invoke('model:setDefaultProvider', id),
    testConnection: (id: string) => ipcRenderer.invoke('model:testConnection', id),
    diagnoseConnection: (id: string) => ipcRenderer.invoke('model:diagnoseConnection', id),
    getActiveConfig: () => ipcRenderer.invoke('model:getActiveConfig'),
    resetProviders: () => ipcRenderer.invoke('model:resetProviders'),
    listConfigs: () => ipcRenderer.invoke('model:listConfigs'),
    upsertConfig: (config: unknown) => ipcRenderer.invoke('model:upsertConfig', config),
    deleteConfig: (id: number) => ipcRenderer.invoke('model:deleteConfig', id),
    // F 真·多模型主流程：决策中心读取每模型仲裁 meta
    listArbitration: (taskId: number) => ipcRenderer.invoke('model:listArbitration', taskId),
  },
  backup: {
    create: (password: string, capabilityToken: string) => ipcRenderer.invoke('backup:create', password, capabilityToken),
    restore: (password: string, capabilityToken: string) => ipcRenderer.invoke('backup:restore', password, capabilityToken),
    // 问题#16：统一备份密码
    hasPassword: () => ipcRenderer.invoke('backup:hasPassword'),
    setPassword: (password: string, capabilityToken: string) => ipcRenderer.invoke('backup:setPassword', password, capabilityToken),
    createWithStored: (capabilityToken: string) => ipcRenderer.invoke('backup:createWithStored', capabilityToken),
    verify: (filePath: string) => ipcRenderer.invoke('backup:verify', filePath),
    listHistory: () => ipcRenderer.invoke('backup:listHistory'),
    getArchiveStatus: () => ipcRenderer.invoke('backup:getArchiveStatus'),
  },
  template: {
    exportTaskData: (taskId: number) => ipcRenderer.invoke('template:exportTaskData', taskId),
    importTaskData: (taskId: number) => ipcRenderer.invoke('template:importTaskData', taskId),
  },
  handoverTemplate: {
    exportAll: () => ipcRenderer.invoke('handoverTemplate:exportAll'),
    recognize: (filePath: string) => ipcRenderer.invoke('handoverTemplate:recognize', filePath),
    previewFacts: (input: unknown) => ipcRenderer.invoke('handoverTemplate:previewFacts', input),
    commitFacts: (input: unknown, capabilityToken: string) =>
      ipcRenderer.invoke('handoverTemplate:commitFacts', input, capabilityToken),
  },
  sourceProfile: {
    list: (filter?: unknown) => ipcRenderer.invoke('sourceProfile:list', filter),
    saveDraft: (input: unknown, capabilityToken: string) => ipcRenderer.invoke('sourceProfile:saveDraft', input, capabilityToken),
    publish: (input: unknown, capabilityToken: string) => ipcRenderer.invoke('sourceProfile:publish', input, capabilityToken),
    disable: (input: unknown, capabilityToken: string) => ipcRenderer.invoke('sourceProfile:disable', input, capabilityToken),
    listLegacyExactMappings: () => ipcRenderer.invoke('sourceProfile:listLegacyExactMappings'),
  },
  fieldMapping: {
    publishRevision: (input: unknown, capabilityToken: string) => ipcRenderer.invoke('fieldMapping:publishRevision', input, capabilityToken),
    resolveExact: (input: unknown) => ipcRenderer.invoke('fieldMapping:resolveExact', input),
  },
  // V6.1 P7：映射版本治理出口（管理员数据源接入配置台消费）。
  // previewImpact / listReceiptsByScope 为只读管理员接口；backfillSelectedReceipts
  // 是写操作，服务端另验 historian.import Capability Token，且只回灌显式选择的回执。
  mappingRevision: {
    previewImpact: (input: unknown) => ipcRenderer.invoke('mappingRevision:previewImpact', input),
    listHistory: (input: unknown) => ipcRenderer.invoke('mappingRevision:listHistory', input),
    getSnapshot: (input: unknown) => ipcRenderer.invoke('mappingRevision:getSnapshot', input),
    listReceiptsByScope: (scope: 'SCOPED' | 'LEGACY_UNSCOPED', limit?: number) =>
      ipcRenderer.invoke('mappingRevision:listReceiptsByScope', scope, limit),
    backfillSelectedReceipts: (input: unknown, capabilityToken: string) =>
      ipcRenderer.invoke('mappingRevision:backfillSelectedReceipts', input, capabilityToken),
  },
  mappingException: {
    list: (input?: unknown) => ipcRenderer.invoke('mappingException:list', input || {}),
    get: (input: unknown) => ipcRenderer.invoke('mappingException:get', input),
    materializeReceipt: (input: unknown) => ipcRenderer.invoke('mappingException:materializeReceipt', input),
    submit: (input: unknown) => ipcRenderer.invoke('mappingException:submit', input),
    proposeRule: (input: unknown) => ipcRenderer.invoke('mappingException:proposeRule', input),
    previewRuleImpact: (input: unknown) => ipcRenderer.invoke('mappingException:previewRuleImpact', input),
    assign: (input: unknown, capabilityToken: string) =>
      ipcRenderer.invoke('mappingException:assign', input, capabilityToken),
    approveRule: (input: unknown, capabilityToken: string) =>
      ipcRenderer.invoke('mappingException:approveRule', input, capabilityToken),
    finish: (input: unknown, capabilityToken: string) =>
      ipcRenderer.invoke('mappingException:finish', input, capabilityToken),
  },
  loop: {
    generateDeviationSummary: (taskId: number) => ipcRenderer.invoke('loop:generateDeviationSummary', taskId),
    generateExperienceDrafts: (taskId: number) => ipcRenderer.invoke('loop:generateExperienceDrafts', taskId),
    completeReview: (taskId: number, operatorName: string) => ipcRenderer.invoke('loop:completeReview', taskId, operatorName),
    convertDraftToExperience: (draft: unknown, ownerName: string) => ipcRenderer.invoke('loop:convertDraftToExperience', draft, ownerName),
  },
  context: {
    build: (taskId: number) => ipcRenderer.invoke('context:build', taskId),
  },
  ml: {
    readinessGet: (params: { process_code: string; capability: string; model_registry_id?: number }) => ipcRenderer.invoke('mlReadiness:get', params),
    predict: (taskId: number, contextJson: unknown) => ipcRenderer.invoke('ml:predict', taskId, contextJson),
    findSimilarArchived: (taskId: number, topN?: number) => ipcRenderer.invoke('ml:findSimilarArchived', taskId, topN),
    getPrediction: (taskId: number) => ipcRenderer.invoke('ml:getPrediction', taskId),
    trainFromArchived: (capabilityToken: string, excludeTaskIds?: number[]) => ipcRenderer.invoke('ml:trainFromArchived', capabilityToken, excludeTaskIds),
    trainSentinelCheck: () => ipcRenderer.invoke('ml:trainSentinelCheck'),
    trainFromExcel: (filePath: string) => ipcRenderer.invoke('ml:trainFromExcel', filePath),
    validateExcel: (filePath: string) => ipcRenderer.invoke('ml:validateExcel', filePath),
    pickExcelFile: () => ipcRenderer.invoke('ml:pickExcelFile'),
    exportTemplate: (processCode?: string) => ipcRenderer.invoke('ml:exportTemplate', processCode),
    clearData: (processCode?: string) => ipcRenderer.invoke('ml:clearData', processCode),
    trainStatus: (processCode?: string) => ipcRenderer.invoke('ml:trainStatus', processCode),
    modelCardEvidence: (processCode?: string) => ipcRenderer.invoke('ml:modelCardEvidence', processCode),
    setSchema: (featureCols: string[], labelCols: string[], modelType?: string, baselines?: Record<string, { type: string; features: string[] }>, chainedTargets?: boolean, processCode?: string, validation?: { mode?: 'random_kfold' | 'group_batch' | 'time_rolling'; groupField?: string; timeField?: string; folds?: number }) => ipcRenderer.invoke('ml:setSchema', featureCols, labelCols, modelType, baselines, chainedTargets, processCode, validation),
    reverseInfer: (payload: unknown) => ipcRenderer.invoke('ml:reverseInfer', payload),
    // #24 异步反算：提交 / 轮询 / 取消
    reverseInferSubmit: (payload: unknown) => ipcRenderer.invoke('ml:reverseInferSubmit', payload),
    reverseInferStatus: (processCode?: string) => ipcRenderer.invoke('ml:reverseInferStatus', processCode),
    reverseInferCancel: (processCode?: string) => ipcRenderer.invoke('ml:reverseInferCancel', processCode),
    admitCandidates: (payload: unknown) => ipcRenderer.invoke('ml:admitCandidates', payload),
    driftStatus: (context: unknown, processCode?: string) => ipcRenderer.invoke('ml:driftStatus', context, processCode),
    trainingVersions: (processCode?: string) => ipcRenderer.invoke('ml:trainingVersions', processCode),
    getVersionSnapshot: (versionId: number, processCode?: string) => ipcRenderer.invoke('ml:getVersionSnapshot', versionId, processCode),
    sampleClassStats: () => ipcRenderer.invoke('ml:sampleClassStats'),
    getPerformanceReport: () => ipcRenderer.invoke('ml:getPerformanceReport'),
    getTrustScoreCalibrationReport: () => ipcRenderer.invoke('ml:getTrustScoreCalibrationReport'),
    // P5-4/G4：主动采样建议（GP EI / 纯探索 / 区间+OOD）
    suggestSampling: (opts?: { acquisition?: 'ei' | 'explore' | 'auto'; topK?: number; target?: string; processCode?: string; currentValues?: Record<string, number> }) => ipcRenderer.invoke('ml:suggestSampling', opts),
    exportExperimentPlanCsv: (input: unknown) => ipcRenderer.invoke('ml:exportExperimentPlanCsv', input),
    // G5：符号回归机理发现（SINDy）
    discoverCorrelations: (target: string, inputs: string[]) => ipcRenderer.invoke('ml:discoverCorrelations', target, inputs),
    handleDiscoveredFormula: (action: string, payload: unknown) => ipcRenderer.invoke('ml:handleDiscoveredFormula', action, payload),
    clusterInfo: (processCode?: string) => ipcRenderer.invoke('ml:clusterInfo', processCode),
    getFeatureLineage: () => ipcRenderer.invoke('ml:getFeatureLineage'),
    health: () => ipcRenderer.invoke('ml:health'),
    restart: () => ipcRenderer.invoke('ml:restart'),
    stop: () => ipcRenderer.invoke('ml:stop'),           // W4-1
    getStatus: () => ipcRenderer.invoke('ml:getStatus'), // W4-1
    getPythonPath: () => ipcRenderer.invoke('ml:getPythonPath'),
    setPythonPath: (p: string) => ipcRenderer.invoke('ml:setPythonPath', p),
    browsePythonPath: () => ipcRenderer.invoke('ml:browsePythonPath'),
    autoDetectPython: () => ipcRenderer.invoke('ml:autoDetectPython'),
    getBundleStatus: () => ipcRenderer.invoke('ml:getBundleStatus'),
    buildExe: () => ipcRenderer.invoke('ml:buildExe'),
    /** 贝叶斯 DAG：查询解锁状态（结构化驳回样本数 / 200） */
    dagStatus: () => ipcRenderer.invoke('ml:dagStatus'),
    /** 贝叶斯 DAG：运行 PC 算法因果推断（需已解锁） */
    dagAnalysis: () => ipcRenderer.invoke('ml:dagAnalysis'),
    /** DR-8：BBN 条件概率增量更新（手动触发；驳回时由主进程自动触发） */
    updateBbn: (parent: string, child: string, rejectionType: string, fieldCode?: string) =>
      ipcRenderer.invoke('ml:updateBbn', parent, child, rejectionType, fieldCode),
    /** T8：读取 causal_edges 所有 BBN 驳回驱动边（供 DAG Tab 叠加显示） */
    getCausalEdges: () => ipcRenderer.invoke('ml:getCausalEdges'),
    /** G3 增益矩阵：中心差分计算 ∂target/∂param（ephemeral，不落库） */
    computeGainMatrix: (taskId: number) => ipcRenderer.invoke('ml:computeGainMatrix', taskId),
    /** P6-12 What-if：单字段 20 点响应曲线扫描（ephemeral，不落库） */
    whatIfSweep: (taskId: number, sweepFieldCode: string) => ipcRenderer.invoke('ml:whatIfSweep', taskId, sweepFieldCode),
    /** P6-12 What-if：多字段联动单点预测（ephemeral，不落库） */
    whatIfPoint: (taskId: number, overrideValues: Record<string, number>) => ipcRenderer.invoke('ml:whatIfPoint', taskId, overrideValues),
    /** G2 EWMA 化验偏差滚动校正：读取当前偏差状态 + 守卫检查结果 */
    getBiasState: () => ipcRenderer.invoke('ml:getBiasState'),
    /** G2 EWMA 化验偏差滚动校正：清零偏差状态（重训后自动调用，也可手动触发） */
    clearBiasState: () => ipcRenderer.invoke('ml:clearBiasState'),
  },
  reconciliation: {
    listModels: (processCode?: string) => ipcRenderer.invoke('reconciliation:listModels', processCode),
    saveModel: (id: string | null, input: unknown, token: string) => ipcRenderer.invoke('reconciliation:saveModel', id, input, token),
    approveModel: (id: string, note: string | null, token: string) => ipcRenderer.invoke('reconciliation:approveModel', id, note, token),
    run: (input: unknown) => ipcRenderer.invoke('reconciliation:run', input),
    listRuns: (modelId?: string, batchId?: string) => ipcRenderer.invoke('reconciliation:listRuns', modelId, batchId),
  },
  batchAlignment: {
    suggest: (input: unknown) => ipcRenderer.invoke('batchAlignment:suggest', input),
  },
  batchLineage: {
    list: (processCode?: string) => ipcRenderer.invoke('batchLineage:list', processCode),
    listAssignableUsers: (batchId: string) => ipcRenderer.invoke('batchLineage:listAssignableUsers', batchId),
    // V6.1 P4：批次卡（来源证据、置信度、阻断项）由生产批次组装面板消费，不再是 backend-only。
    card: (batchId: string) => ipcRenderer.invoke('batchLineage:card', batchId),
    confirm: (input: unknown, token: string) => ipcRenderer.invoke('batchLineage:confirm', input, token),
    bindQualityEvents: (batchId: string, eventIds: string[], token: string) => ipcRenderer.invoke('batchLineage:bindQualityEvents', batchId, eventIds, token),
  },
  // V6.1 P4：批次草稿组装写入口。createDraft/updateDraft/confirm 均需 Capability Token；
  // preflightConfirm 是只读预检，用于在确认前列出阻断项。
  batchAssembly: {
    createDraft: (input: unknown, token: string) => ipcRenderer.invoke('batchAssembly:createDraft', input, token),
    updateDraft: (input: unknown, token: string) => ipcRenderer.invoke('batchAssembly:updateDraft', input, token),
    preflightConfirm: (batchId: string) => ipcRenderer.invoke('batchAssembly:preflightConfirm', batchId),
    confirm: (input: unknown, token: string) => ipcRenderer.invoke('batchAssembly:confirm', input, token),
  },
  rulecheck: {
    checkMLOutput: (taskId: number, mlPrediction: unknown) => ipcRenderer.invoke('rule:checkMLOutput', taskId, mlPrediction),
    checkRestored: (taskId: number, restoredResult: unknown) => ipcRenderer.invoke('rule:checkRestored', taskId, restoredResult),
  },
  cdp: {
    export: (taskId: number, dir: string, options: unknown, capabilityToken: string) => ipcRenderer.invoke('cdp:export', taskId, dir, options, capabilityToken),
    import: (filePath: string) => ipcRenderer.invoke('cdp:import', filePath),
    verify: (filePath: string) => ipcRenderer.invoke('cdp:verify', filePath),
    listExports: (taskId: number) => ipcRenderer.invoke('cdp:listExports', taskId),
    pickResultFile: () => ipcRenderer.invoke('cdp:pickResultFile'),
  },
  report: {
    // exportPdf: (html: string, taskCode: string) — 前两参保持稳定；第三参为可选语言。
    // exportDoc: (html: string, taskCode: string) — 前两参保持稳定；第三参为可选语言。
    exportPdf: (html: string, taskCode: string, lang?: 'zh' | 'en') => ipcRenderer.invoke('report:exportPdf', html, taskCode, undefined, lang),
    exportDoc: (html: string, taskCode: string, lang?: 'zh' | 'en') => ipcRenderer.invoke('report:exportDoc', html, taskCode, undefined, lang),
    exportPdfRegistered: (html: string, taskCode: string, registration: unknown, lang?: 'zh' | 'en') => ipcRenderer.invoke('report:exportPdf', html, taskCode, registration, lang),
    exportDocRegistered: (html: string, taskCode: string, registration: unknown, lang?: 'zh' | 'en') => ipcRenderer.invoke('report:exportDoc', html, taskCode, registration, lang),
    pickAndVerify: (lang?: 'zh' | 'en') => ipcRenderer.invoke('report:pickAndVerify', { lang }),
  },
  update: {
    getVersion: () => ipcRenderer.invoke('update:getVersion'),
    getDisplayVersion: () => ipcRenderer.invoke('update:getDisplayVersion'),
    verify: (filePath: string) => ipcRenderer.invoke('update:verify', filePath),
    apply: (filePath: string, operatorName?: string) => ipcRenderer.invoke('update:apply', filePath, operatorName),
    rollback: (targetVersion?: string) => ipcRenderer.invoke('update:rollback', targetVersion),
    listHistory: () => ipcRenderer.invoke('update:listHistory'),
  },
  setting: {
    selectDirectory: () => ipcRenderer.invoke('setting:selectDirectory'),
    getSuperDevPasswordStatus: () => ipcRenderer.invoke('setting:getSuperDevPasswordStatus'),
    setSuperDevPassword: (p: unknown) => ipcRenderer.invoke('setting:setSuperDevPassword', p),
    clearDatabase: (p: unknown) => ipcRenderer.invoke('setting:clearDatabase', p),
  },
  // V6.3 S1：公开偏好与受控系统参数仅通过具名设置控制面进入主进程。
  settingsControl: {
    listPreferences: () => ipcRenderer.invoke('settingsControl:listPreferences'),
    getPreference: (key: string) => ipcRenderer.invoke('settingsControl:getPreference', { key }),
    setPreference: (key: string, value: string) => ipcRenderer.invoke('settingsControl:setPreference', { key, value }),
    setPreferences: (values: Record<string, string>) => ipcRenderer.invoke('settingsControl:setPreferences', { values }),
    getBackupPolicy: () => ipcRenderer.invoke('settingsControl:getBackupPolicy'),
    setBackupPolicy: (p: { enabled: boolean; retention_count: number; path: string; capabilityToken: string }) => ipcRenderer.invoke('settingsControl:setBackupPolicy', p),
    setDpBudgetLimit: (limit: number, capabilityToken: string) => ipcRenderer.invoke('settingsControl:setDpBudgetLimit', { limit, capabilityToken }),
    getCanaryMode: () => ipcRenderer.invoke('settingsControl:getCanaryMode'),
    setCanaryMode: (mode: 'block' | 'warn', capabilityToken: string) => ipcRenderer.invoke('settingsControl:setCanaryMode', { mode, capabilityToken }),
    getCorpusQualityWeights: () => ipcRenderer.invoke('settingsControl:getCorpusQualityWeights'),
    setCorpusQualityWeights: (value: string, capabilityToken: string) => ipcRenderer.invoke('settingsControl:setCorpusQualityWeights', { value, capabilityToken }),
    getDagFusionEnabled: () => ipcRenderer.invoke('settingsControl:getDagFusionEnabled'),
    setDagFusionEnabled: (enabled: boolean, capabilityToken: string) => ipcRenderer.invoke('settingsControl:setDagFusionEnabled', { enabled, capabilityToken }),
    getNodeCodeRule: () => ipcRenderer.invoke('settingsControl:getNodeCodeRule'),
    setNodeCodeRule: (value: string, capabilityToken: string) => ipcRenderer.invoke('settingsControl:setNodeCodeRule', { value, capabilityToken }),
    migrateSecrets: (capabilityToken: string) => ipcRenderer.invoke('settingsControl:migrateSecrets', { capabilityToken }),
    rotateSecrets: (names: string[], capabilityToken: string) => ipcRenderer.invoke('settingsControl:rotateSecrets', { names, capabilityToken }),
  },
  auth: {
    // ── W-33 多用户接口 ──────────────────────────────────
    hasUsers:           () => ipcRenderer.invoke('auth:hasUsers'),
    createInitialAdmin: (p: unknown) => ipcRenderer.invoke('auth:createInitialAdmin', p),
    login:              (username: string, password: string) => ipcRenderer.invoke('auth:login', username, password),
    getCurrentUser:     () => ipcRenderer.invoke('auth:getCurrentUser'),
    lock:               () => ipcRenderer.invoke('auth:lock'),
    changeOwnPassword:  (oldPwd: string, newPwd: string) => ipcRenderer.invoke('auth:changeOwnPassword', oldPwd, newPwd),
    // 用户管理（管理员专用）
    listUsers:      () => ipcRenderer.invoke('auth:listUsers'),
    createUser:     (p: unknown) => ipcRenderer.invoke('auth:createUser', p),
    updateUser:     (id: number, data: unknown) => ipcRenderer.invoke('auth:updateUser', id, data),
    resetPassword:  (id: number, newPwd: string) => ipcRenderer.invoke('auth:resetPassword', id, newPwd),
    setUserActive:  (id: number, active: boolean) => ipcRenderer.invoke('auth:setUserActive', id, active),
    // T4 Capability Token：二次验证当前用户密码后签发（30s TTL）
    requestCapability: (password: string, op: string) => ipcRenderer.invoke('auth:requestCapability', password, op),
    // ── 向后兼容（已废弃，避免调用报错）─────────────────
    hasPassword:    () => ipcRenderer.invoke('auth:hasUsers'),
    verifyPassword: (password: string) => ipcRenderer.invoke('auth:verifyPassword', password),
  },
  // V6.3 S4：生产范围授权（user_access_scopes，管理员专用）
  accessScope: {
    listDictionary: () => ipcRenderer.invoke('accessScope:listDictionary'),
    listForUser:    (userId: number) => ipcRenderer.invoke('accessScope:listForUser', userId),
    grant:          (p: unknown) => ipcRenderer.invoke('accessScope:grant', p),
    revoke:         (scopeId: number) => ipcRenderer.invoke('accessScope:revoke', scopeId),
  },
  // P3-T1: 许可证管理命名空间
  license: {
    getStatus: () => ipcRenderer.invoke('auth:getLicenseStatus'),
    import: (licenseJson: string) => ipcRenderer.invoke('auth:importLicense', licenseJson),
    revoke: () => ipcRenderer.invoke('auth:revokeLicense'),
    getMachineFingerprint: () => ipcRenderer.invoke('auth:getMachineFingerprint'),
  },
  // H7：系统体检
  health: {
    runCheck: () => ipcRenderer.invoke('health:runCheck'),
    fix: (id: string) => ipcRenderer.invoke('health:fix', id),
  },
  // W3 §B：驾驶舱能力解锁进度（只读聚合）
  dashboard: {
    getCapabilityProgress: (processCode?: string) => ipcRenderer.invoke('dashboard:getCapabilityProgress', processCode ? { process_code: processCode } : undefined),
    sceneSummary: () => ipcRenderer.invoke('dashboard:sceneSummary'),
  },
  // B1：分析发现汇聚中心（只读聚合 + 处置态写入；任务派生静态快照，非实时）
  attention: {
    getOutstanding: (params?: { limit?: number; offset?: number; severity?: string; showMuted?: boolean }) => ipcRenderer.invoke('attention:getOutstanding', params),
    setAck: (params: { findingKey: string; state: string; note?: string }) => ipcRenderer.invoke('attention:setAck', params),
  },
  // H4：经济性标注（系数属 C 级商业机密，永不出境，仅本地展示层使用）
  economics: {
    list:   ()                                   => ipcRenderer.invoke('economics:list'),
    upsert: (params: unknown, token?: string)    => ipcRenderer.invoke('economics:upsert', params, token),
    delete: (fieldCode: string, token?: string)  => ipcRenderer.invoke('economics:delete', fieldCode, token),
  },
  // V4.0 A 模块：经济效益推演（新表命名空间，与既有 economics: 并存不合并；核算结果 C 级仅本地）
  econ: {
    calcTask:       (taskId: number, bookId?: number) => ipcRenderer.invoke('econ:calcTask', taskId, bookId),
    energyByArea:   (taskId: number, bookId?: number) => ipcRenderer.invoke('econ:energyByArea', taskId, bookId),
    goldenEconRows: (bookId?: number) => ipcRenderer.invoke('econ:goldenEconRows', bookId),
    equipmentLoss:  (taskId: number) => ipcRenderer.invoke('econ:equipmentLoss', taskId),
    equipmentLossNode: (taskId: number, nodeId: string) => ipcRenderer.invoke('econ:equipmentLossNode', taskId, nodeId),
    snapshot:       (taskId: number, bookId?: number, token?: string) => ipcRenderer.invoke('econ:snapshot', taskId, bookId, token),
    listSnapshots:  (taskId: number, limit?: number) => ipcRenderer.invoke('econ:listSnapshots', taskId, limit),
    createBatchRun: (input: unknown, token?: string) => ipcRenderer.invoke('econ:createBatchRun', input, token),
    listBatchRuns:  (taskId: number) => ipcRenderer.invoke('econ:listBatchRuns', taskId),
    recordResultLayer: (input: unknown, token?: string) => ipcRenderer.invoke('econ:recordResultLayer', input, token),
    listResultLayers: (taskId: number) => ipcRenderer.invoke('econ:listResultLayers', taskId),
    getBatchRunTrace: (runId: string) => ipcRenderer.invoke('econ:getBatchRunTrace', runId),
    breakEvenPurchasePrice: (input: unknown) => ipcRenderer.invoke('econ:breakEvenPurchasePrice', input),
    marginalImpact: (recommendationId: number) => ipcRenderer.invoke('econ:marginalImpact', recommendationId),
    marginalImpactDistribution: (recommendationId: number, opts?: { samples?: number; seed?: number }) => ipcRenderer.invoke('econ:marginalImpactDistribution', recommendationId, opts),
    whatif:         (params: unknown) => ipcRenderer.invoke('econ:whatif', params),
    saveWhatif:     (params: unknown, token?: string) => ipcRenderer.invoke('econ:saveWhatif', params, token),
    replayWhatif:   (sourceManifestId: number, token?: string) => ipcRenderer.invoke('econ:replayWhatif', sourceManifestId, token),
    whatifFields:   (taskId: number) => ipcRenderer.invoke('econ:whatifFields', taskId),
    listAlternatives:     (itemCode?: string) => ipcRenderer.invoke('econ:listAlternatives', itemCode),
    upsertAlternative:    (params: unknown, token?: string) => ipcRenderer.invoke('econ:upsertAlternative', params, token),
    deleteAlternative:    (alternativeId: number, token?: string) => ipcRenderer.invoke('econ:deleteAlternative', alternativeId, token),
    evaluateAlternative:  (taskId: number, alternativeId: number, bookId?: number) => ipcRenderer.invoke('econ:evaluateAlternative', taskId, alternativeId, bookId),
    optimizeSubmit: (params: unknown)                 => ipcRenderer.invoke('econ:optimizeSubmit', params),
    // G3 边际系数自动推导（写 op econ.edit；ML 敏感度 × 产品单价 → field_economics）
    deriveCoefficients: (params: unknown, token?: string) => ipcRenderer.invoke('econ:deriveCoefficients', params, token),
    // A3 经济数据字典与价格账套（写需 econ.edit token；unit_price 属 C 级机密不外发）
    listItems:       (itemType?: string)                        => ipcRenderer.invoke('econ:listItems', itemType),
    upsertItem:      (params: unknown, token?: string)          => ipcRenderer.invoke('econ:upsertItem', params, token),
    deleteItem:      (itemCode: string, token?: string)         => ipcRenderer.invoke('econ:deleteItem', itemCode, token),
    listBooks:       ()                                         => ipcRenderer.invoke('econ:listBooks'),
    listLegacyFieldLinks: ()                                    => ipcRenderer.invoke('econ:listLegacyFieldLinks'),
    upsertBook:      (params: unknown, token?: string)          => ipcRenderer.invoke('econ:upsertBook', params, token),
    activateBook:    (bookId: number, token?: string)           => ipcRenderer.invoke('econ:activateBook', bookId, token),
    deleteBook:      (bookId: number, token?: string)           => ipcRenderer.invoke('econ:deleteBook', bookId, token),
    listPrices:      (bookId: number)                           => ipcRenderer.invoke('econ:listPrices', bookId),
    upsertPrice:     (params: unknown, token?: string)          => ipcRenderer.invoke('econ:upsertPrice', params, token),
    deletePrice:     (bookId: number, itemCode: string, token?: string) => ipcRenderer.invoke('econ:deletePrice', bookId, itemCode, token),
    listFieldLinks:  ()                                         => ipcRenderer.invoke('econ:listFieldLinks'),
    upsertFieldLink: (params: unknown, token?: string)          => ipcRenderer.invoke('econ:upsertFieldLink', params, token),
    deleteFieldLink: (fieldCode: string, token?: string)        => ipcRenderer.invoke('econ:deleteFieldLink', fieldCode, token),
    listCarbonFactors:  ()                                      => ipcRenderer.invoke('econ:listCarbonFactors'),
    upsertCarbonFactor: (params: unknown, token?: string)       => ipcRenderer.invoke('econ:upsertCarbonFactor', params, token),
    deleteCarbonFactor: (energyType: string, token?: string)    => ipcRenderer.invoke('econ:deleteCarbonFactor', energyType, token),
    carbonTask:          (taskId: number, bookId?: number)      => ipcRenderer.invoke('econ:carbonTask', taskId, bookId),
    // G2：快速账套建立（5 个价出毛利估算，写 econ.edit token，不自动激活）
    quickSetup: (params: unknown, token?: string) => ipcRenderer.invoke('econ:quickSetup', params, token),
  },
  // V4.0 B 模块：研发放大推演（写操作需 Capability Token op=scaleup.edit）
  scaleup: {
    mechanismList: (processCode?: string) => ipcRenderer.invoke('mechanism:list', processCode),
    mechanismSave: (params: unknown, token?: string) => ipcRenderer.invoke('mechanism:save', params, token),
    mechanismDelete: (id: number, token?: string) => ipcRenderer.invoke('mechanism:delete', id, token),
    mechanismResetBuiltins: (token?: string) => ipcRenderer.invoke('mechanism:resetBuiltins', token),
    listProjects:  ()                                  => ipcRenderer.invoke('scaleup:listProjects'),
    getProject:    (projectId: number)                 => ipcRenderer.invoke('scaleup:getProject', projectId),
    getDeletionDisposition: (projectId: number)        => ipcRenderer.invoke('scaleup:getDeletionDisposition', projectId),
    projectSummary: (projectId: number)                => ipcRenderer.invoke('scaleup:projectSummary', projectId),
    getLevelCurrentValues: (projectId: number, fromLevel: string, taskId?: number) => ipcRenderer.invoke('scaleup:getLevelCurrentValues', projectId, fromLevel, taskId),
    listBasisTasks: (projectId: number, fromLevel: string) => ipcRenderer.invoke('scaleup:listBasisTasks', projectId, fromLevel),
    createProject: (params: unknown, token?: string)   => ipcRenderer.invoke('scaleup:createProject', params, token),
    upsertLevel:   (params: unknown, token?: string)   => ipcRenderer.invoke('scaleup:upsertLevel', params, token),
    deleteProject: (projectId: number, token?: string) => ipcRenderer.invoke('scaleup:deleteProject', projectId, token),
    completeProject: (projectId: number, token?: string) => ipcRenderer.invoke('scaleup:completeProject', projectId, token),
    archiveProject: (projectId: number, token?: string) => ipcRenderer.invoke('scaleup:archiveProject', projectId, token),
    run:      (params: unknown, token?: string)       => ipcRenderer.invoke('scaleup:run', params, token),
    listRuns: (projectId: number)                     => ipcRenderer.invoke('scaleup:listRuns', projectId),
    setFamilyTag: (runId: number, tag: string | null, token?: string) => ipcRenderer.invoke('scaleup:setFamilyTag', runId, tag, token),
    listFamilyTags: (projectId?: number)              => ipcRenderer.invoke('scaleup:listFamilyTags', projectId),
    familySummary: (projectId?: number)               => ipcRenderer.invoke('scaleup:familySummary', projectId),
    /** V5.3 T4：生成报告结构及 HTML；文件写出复用 report.exportPdf/exportDoc。 */
    exportFeasibilityReport: (runId: number)          => ipcRenderer.invoke('scaleup:exportFeasibilityReport', runId),
    assessEcon: (params: unknown, token?: string)     => ipcRenderer.invoke('scaleup:assessEcon', params, token),
    assessRisk: (params: unknown, token?: string)     => ipcRenderer.invoke('scaleup:assessRisk', params, token),
    globalSensitivity: (params: unknown)              => ipcRenderer.invoke('scaleup:globalSensitivity', params),
    diffTopology: (projectId: number, levelA: string, levelB: string) => ipcRenderer.invoke('scaleup:diffTopology', projectId, levelA, levelB),
    recordActuals: (params: unknown, token?: string) => ipcRenderer.invoke('scaleup:recordActuals', params, token),
    getActualCandidates: (runId: number, taskId?: number) => ipcRenderer.invoke('scaleup:getActualCandidates', runId, taskId),
  },
  // G0：行业包导入导出（管理员；导入需 Capability Token op=pack.import）
  pack: {
    export:           (manifest?: unknown)                              => ipcRenderer.invoke('pack:export', manifest),
    exportDemoPack:    ()                                                => ipcRenderer.invoke('pack:exportDemoPack'),
    selectAndPreview: ()                                                => ipcRenderer.invoke('pack:selectAndPreview'),
    import:           (text: string, options?: unknown, token?: string) => ipcRenderer.invoke('pack:import', text, options, token),
    listBundled:      ()                                                => ipcRenderer.invoke('pack:listBundled'),
    importBundled:    (fileName: string, options?: unknown, token?: string) => ipcRenderer.invoke('pack:importBundled', fileName, options, token),
  },
  // H6：训练沙箱模式（userData 级隔离 + 重启切换；清空沙箱需 Capability Token op=sandbox.wipe）
  sandbox: {
    getStatus: ()                              => ipcRenderer.invoke('sandbox:getStatus'),
    enter:     (params: unknown)               => ipcRenderer.invoke('sandbox:enter', params),
    exit:      (params: unknown, token?: string) => ipcRenderer.invoke('sandbox:exit', params, token),
  },
  // V4.0 D1：操作员虚拟推演培训（仅沙箱模式可用，非沙箱由主进程返回 SANDBOX_ONLY）
  training: {
    start:        (params: unknown)                                  => ipcRenderer.invoke('training:start', params),
    action:       (sessionId: number, overrides: unknown, bookId?: number) => ipcRenderer.invoke('training:action', sessionId, overrides, bookId),
    finish:       (sessionId: number)                                => ipcRenderer.invoke('training:finish', sessionId),
    listSessions: (limit?: number)                                   => ipcRenderer.invoke('training:listSessions', limit),
  },
  modelRegistry: {
    list: (processCode?: string) => ipcRenderer.invoke('modelRegistry:list', processCode),
    registerCandidate: (trainingRunEvidenceId: number) => ipcRenderer.invoke('modelRegistry:registerCandidate', trainingRunEvidenceId),
    validate: (modelId: number) => ipcRenderer.invoke('modelRegistry:validate', modelId),
    approve: (modelId: number, note: string, token: string) => ipcRenderer.invoke('modelRegistry:approve', modelId, note, token),
    activate: (modelId: number, note: string, token: string) => ipcRenderer.invoke('modelRegistry:activate', modelId, note, token),
    rollback: (modelId: number, reason: string, token: string) => ipcRenderer.invoke('modelRegistry:rollback', modelId, reason, token),
    generateCard: (modelId: number) => ipcRenderer.invoke('modelRegistry:generateCard', modelId),
    getCard: (modelId: number) => ipcRenderer.invoke('modelRegistry:getCard', modelId),
    recordIndustrialValidation: (modelId: number, record: unknown, token: string) => ipcRenderer.invoke('modelRegistry:recordIndustrialValidation', modelId, record, token),
    releaseGate: (modelId: number) => ipcRenderer.invoke('modelRegistry:releaseGate', modelId),
  },
  modelQualification: {
    latest: (modelId: number) => ipcRenderer.invoke('modelQualification:latest', { modelId }),
    listLatest: (modelIds: number[]) => ipcRenderer.invoke('modelQualification:listLatest', { modelIds }),
    assess: (input: unknown) => ipcRenderer.invoke('modelQualification:assess', input),
  },
  modelChampion: {
    evaluate: (input: { candidate_model_registry_id: number; champion_model_registry_id?: number; capabilityToken: string }) => ipcRenderer.invoke('modelChampion:evaluate', input),
    promote: (candidate_model_registry_id: number, note: string, capabilityToken: string) => ipcRenderer.invoke('modelChampion:promote', { candidate_model_registry_id, note, capabilityToken }),
    rollback: (process_code: string, reason: string, capabilityToken: string) => ipcRenderer.invoke('modelChampion:rollback', { process_code, reason, capabilityToken }),
    autoRollback: (input: { process_code: string; signal: unknown; capabilityToken: string }) => ipcRenderer.invoke('modelChampion:autoRollback', input),
  },
  modelValidation: {
    record: (input: unknown) => ipcRenderer.invoke('modelValidation:record', input),
    list: (model_registry_id: number) => ipcRenderer.invoke('modelValidation:list', { model_registry_id }),
  },
  productionEvidence: {
    assess: (dims: unknown) => ipcRenderer.invoke('productionEvidence:assess', { dims }),
    snapshot: (input: unknown) => ipcRenderer.invoke('productionEvidence:snapshot', input),
    get: (id: string) => ipcRenderer.invoke('productionEvidence:get', { id }),
    listByTask: (task_id: number, limit?: number) => ipcRenderer.invoke('productionEvidence:listByTask', { task_id, limit }),
  },
  predictionObservation: {
    recordPrediction: (input: unknown) => ipcRenderer.invoke('predictionObservation:recordPrediction', input),
    recordActual: (input: unknown) => ipcRenderer.invoke('predictionObservation:recordActual', input),
    get: (id: string) => ipcRenderer.invoke('predictionObservation:get', { id }),
    coverage: (model_registry_id: number, target_field_code?: string) => ipcRenderer.invoke('predictionObservation:coverage', { model_registry_id, target_field_code }),
    summaryForTask: (task_id: number) => ipcRenderer.invoke('predictionObservation:summaryForTask', { task_id }),
  },
  recommendationEffectiveness: {
    upsert: (input: unknown) => ipcRenderer.invoke('recommendationEffectiveness:upsert', input),
    list: (task_id: number) => ipcRenderer.invoke('recommendationEffectiveness:list', { task_id }),
  },
  causalAttribution: {
    attribute: (input: unknown) => ipcRenderer.invoke('causalAttribution:attribute', input),
    list: (task_id: number) => ipcRenderer.invoke('causalAttribution:list', { task_id }),
  },
  // V6.0 G3c：配置变更集（草稿→影响面预览→双人复核→版本化生效）
  configChangeSet: {
    list: (status?: string) => ipcRenderer.invoke('configChangeSet:list', status == null ? undefined : { status }),
    get: (id: string) => ipcRenderer.invoke('configChangeSet:get', { id }),
    createDraft: (title: string) => ipcRenderer.invoke('configChangeSet:createDraft', { title }),
    addItem: (input: unknown) => ipcRenderer.invoke('configChangeSet:addItem', input),
    removeItem: (changeSetId: string, itemId: string) => ipcRenderer.invoke('configChangeSet:removeItem', { changeSetId, itemId }),
    previewImpact: (id: string) => ipcRenderer.invoke('configChangeSet:previewImpact', { id }),
    submit: (id: string, capabilityToken: string) => ipcRenderer.invoke('configChangeSet:submit', { id, capabilityToken }),
    approve: (id: string, capabilityToken: string, note?: string) => ipcRenderer.invoke('configChangeSet:approve', { id, note, capabilityToken }),
    reject: (id: string, capabilityToken: string, note?: string) => ipcRenderer.invoke('configChangeSet:reject', { id, note, capabilityToken }),
    apply: (id: string, capabilityToken: string) => ipcRenderer.invoke('configChangeSet:apply', { id, capabilityToken }),
    cancel: (id: string) => ipcRenderer.invoke('configChangeSet:cancel', { id }),
    cloneAsDraft: (id: string) => ipcRenderer.invoke('configChangeSet:cloneAsDraft', { id }),
  },
  manifest: {
    get: (entityType: 'scaleup_run' | 'whatif_snapshot' | 'offline_import', entityId: number) => ipcRenderer.invoke('manifest:get', entityType, entityId),
    compare: (manifestId: number, current: unknown) => ipcRenderer.invoke('manifest:compare', manifestId, current),
  },
  integrity: {
    getRepairMode: () => ipcRenderer.invoke('integrity:getRepairMode'),
    scanOrphans: (maxRows?: number) => ipcRenderer.invoke('integrity:scanOrphans', maxRows),
    orphanReport: (maxRows?: number) => ipcRenderer.invoke('integrity:orphanReport', maxRows),
    refreshRepairMode: (maxRows?: number) => ipcRenderer.invoke('integrity:refreshRepairMode', maxRows),
  },
  // V5.0 V5-7：异常诊断向导（diag:* 命名空间，只读+轻量会话日志，全免 token）
  diag: {
    symptoms: ()                        => ipcRenderer.invoke('diag:symptoms'),
    run:      (symptoms: string[])      => ipcRenderer.invoke('diag:run', symptoms),
    sessions: ()                        => ipcRenderer.invoke('diag:sessions'),
    alignmentSuggestions: ()             => ipcRenderer.invoke('diag:alignmentSuggestions'),
  },
  // V5.0 V5-9：离线协作包（collab:* 命名空间，导出/提交导入需 Capability Token op=collab.import，admin-only）
  collab: {
    export:       (opts: unknown, token?: string)                           => ipcRenderer.invoke('collab:export', opts, token),
    parse:        (filePath?: string, passphrase?: string)                  => ipcRenderer.invoke('collab:parse', filePath, passphrase),
    preview:      (filePath: string)                                        => ipcRenderer.invoke('collab:preview', filePath),
    commitImport: (filePath: string, resolutions?: unknown, token?: string) => ipcRenderer.invoke('collab:commitImport', filePath, resolutions, token),
    log:          ()                                                        => ipcRenderer.invoke('collab:log'),
  },
  // V6.0 A1：运行模式（DEMO/DEVELOPMENT/PRODUCTION）。getMode/listProfiles 只读免 token；
  // switchMode 需 admin + Capability Token op=runtime.switchMode（一次性消费）。
  // A2 顶部状态条：启动时 getMode() 取初值，再用 onRuntimeModeChanged() 订阅切换事件即可。
  runtime: {
    getMode:      ()                                    => ipcRenderer.invoke('runtime:getMode'),
    listProfiles: ()                                    => ipcRenderer.invoke('runtime:listProfiles'),
    switchMode:   (mode: string, token?: string)        => ipcRenderer.invoke('runtime:switchMode', mode, token),
  },
  onRuntimeModeChanged: (callback: (payload: { mode: string }) => void) => {
    ipcRenderer.removeAllListeners('runtime:modeChanged');
    ipcRenderer.on('runtime:modeChanged', (_event, payload) => callback(payload));
  },
  // V6.0 H2：数据质量看板 + 训练准入。dashboard/admission 只读免 token；
  // approveTraining 需 admin + Capability Token op=training.admission.approve（一次性消费）+ 理由必填（审计入链）。
  dataQuality: {
    dashboard:       (opts?: unknown)                                  => ipcRenderer.invoke('dataQuality:dashboard', opts),
    admission:       (params: unknown)                                 => ipcRenderer.invoke('dataQuality:admission', params),
    candidates:      (opts?: unknown)                                  => ipcRenderer.invoke('dataQuality:candidates', opts),
    approveTraining: (candidateId: number, note: string, token?: string) => ipcRenderer.invoke('dataQuality:approveTraining', { candidateId, note, capabilityToken: token }),
  },
  // V6.0 C1：数据血缘（provenance:* 命名空间）。trace*/ofEntity/get 只读免 token；
  // record* 三个写口需 Capability Token op=provenance.edit（会话级可复用）。
  provenance: {
    record:                (params: unknown, token?: string) => ipcRenderer.invoke('provenance:record', { ...(params as object), capabilityToken: token }),
    recordTransformation:  (params: unknown, token?: string) => ipcRenderer.invoke('provenance:recordTransformation', { ...(params as object), capabilityToken: token }),
    recordConsumption:     (params: unknown, token?: string) => ipcRenderer.invoke('provenance:recordConsumption', { ...(params as object), capabilityToken: token }),
    traceBack:             (lineageId: string, maxDepth?: number) => ipcRenderer.invoke('provenance:traceBack', { lineageId, maxDepth }),
    traceForward:          (lineageId: string, maxDepth?: number) => ipcRenderer.invoke('provenance:traceForward', { lineageId, maxDepth }),
    ofEntity:              (entityType: string, entityId: string) => ipcRenderer.invoke('provenance:ofEntity', { entityType, entityId }),
  },
  // O2：演示数据一键载入/清除（demo:* 命名空间，install/clear 需 Capability Token op=demo.manage + admin，status 只读免 token）
  demo: {
    status:  ()                => ipcRenderer.invoke('demo:status'),
    install: (token?: string)  => ipcRenderer.invoke('demo:install', token),
    clear:   (token?: string)  => ipcRenderer.invoke('demo:clear', token),
  },
  // P0-B3：化验报告（LIMS）模板解析（写操作需 Capability Token op=historian.import）
  labReport: {
    pickFile:        ()                                                     => ipcRenderer.invoke('labReport:pickFile'),
    listTemplates:   ()                                                     => ipcRenderer.invoke('labReport:listTemplates'),
    upsertTemplate:  (params: unknown, token?: string)                      => ipcRenderer.invoke('labReport:upsertTemplate', { ...params as object, capabilityToken: token }),
    deleteTemplate:  (templateId: number, token?: string)                   => ipcRenderer.invoke('labReport:deleteTemplate', { template_id: templateId, capabilityToken: token }),
    parseFile:       (filePath: string)                                     => ipcRenderer.invoke('labReport:parseFile', filePath),
    applyAndPreview: (filePath: string, mapping: unknown, anchor?: unknown) => ipcRenderer.invoke('labReport:applyAndPreview', { file_path: filePath, mapping, anchor }),
    writeToTask:     (taskId: number, filePath: string, templateId: number, dataContract: unknown, token?: string) => ipcRenderer.invoke('labReport:writeToTask', { task_id: taskId, file_path: filePath, template_id: templateId, data_contract: dataContract, capabilityToken: token }),
    writeToHistorian:(filePath: string, templateId: number, dataContract: unknown, token?: string) => ipcRenderer.invoke('labReport:writeToHistorian', { file_path: filePath, template_id: templateId, data_contract: dataContract, capabilityToken: token }),
  },
  // V6.0 G2：结构化 LIMS 本地文件；导入写操作仍必须带 historian.import capability。
  limsImport: {
    pickFile: (input?: unknown) => ipcRenderer.invoke('limsImport:pickFile', input),
    preview: (input: unknown) => ipcRenderer.invoke('limsImport:preview', input),
    importFile: (input: unknown, token?: string) => ipcRenderer.invoke('limsImport:importFile', { ...input as object, capabilityToken: token }),
    listForAlignment: (input?: unknown) => ipcRenderer.invoke('limsImport:listForAlignment', input),
  },
  // V6.0 G3：只读预览人工导出的 MES/ERP 文件；正式落库由后续批次/经济工作流负责。
  mesErp: {
    pickFile: () => ipcRenderer.invoke('mesErp:pickFile'),
    previewFile: (filePath: string, exportKind: 'material_lot' | 'purchase_price' | 'production_output' | 'settlement_price') =>
      ipcRenderer.invoke('mesErp:previewFile', { filePath, exportKind }),
  },
  prop: {
    listCorrelations: ()                                                              => ipcRenderer.invoke('prop:listCorrelations'),
    upsertCorrelation:(params: unknown, token?: string)                               => ipcRenderer.invoke('prop:upsertCorrelation', params, token),
    deleteCorrelation:(id: number, token?: string)                                    => ipcRenderer.invoke('prop:deleteCorrelation', id, token),
    lookup:           (fluid: string, T_C: number, P_MPa: number)                     => ipcRenderer.invoke('prop:lookup', { fluid, T_C, P_MPa }),
  },
  // P0-B2：OCR 录入（读操作免 token；图像文件路径由 dialog.showOpenDialog 在渲染进程选取）
  ocr: {
    selectImage: () => ipcRenderer.invoke('ocr:selectImage'),
    extractFromImage: (imagePath: string) => ipcRenderer.invoke('ocr:extractFromImage', imagePath),
  },
  // P0-B5：LLM 文本抽取（读操作免 token；默认 local_only，allowCloud=true 需前端已弹确认）
  llmExtract: {
    fromText: (text: string, taskId: number, allowCloud?: boolean) =>
      ipcRenderer.invoke('llmExtract:fromText', text, taskId, allowCloud),
  },
  onLockApp: (callback: () => void) => {
    ipcRenderer.on('app:lock', () => callback());
  },
  onModelQueueUpdate: (callback: (status: unknown) => void) => {
    ipcRenderer.on('model:queueUpdate', (_event, status) => callback(status));
  },
  onModelCallComplete: (callback: (result: unknown) => void) => {
    ipcRenderer.on('model:callComplete', (_event, result) => callback(result));
  },
  onMlBuildLog: (callback: (line: string) => void) => {
    // 每次调用时先清除旧监听，避免多次点击累积
    ipcRenderer.removeAllListeners('ml:buildLog');
    ipcRenderer.on('ml:buildLog', (_event, line) => callback(line));
  },
  // UI-4：无边框窗口控制
  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    maximize: () => ipcRenderer.invoke('window:maximize'),
    close:    () => ipcRenderer.invoke('window:close'),
  },
  // 应用级控制：ML 引擎打包完成后自动重启应用（优雅退出 + relaunch）
  app: {
    relaunch: () => ipcRenderer.invoke('app:relaunch'),
  },

  // ── Phase 8 Stage 0：全局契约层（routing / outbound / corpus / knowledge / lineage）──
  // 注意：前端 UI 暂不使用，接口预留供 Stage 1-4 施工时调用。

  /** GD-3 路由策略管理 */
  routing: {
    getConfig:     ()                                      => ipcRenderer.invoke('routing:getConfig'),
    setConfig:     (patch: unknown, capabilityToken: string) => ipcRenderer.invoke('routing:setConfig', patch, capabilityToken),
    getModeStatus: ()                                      => ipcRenderer.invoke('routing:getModeStatus'),
  },

  /** GD-2 独立出站审批机制（外发人工核验闸） */
  outbound: {
    getPending:  (approvalUuid: string)                     => ipcRenderer.invoke('outbound:getPending', approvalUuid),
    approve:     (approvalUuid: string, operator: string, note?: string) => ipcRenderer.invoke('outbound:approve', approvalUuid, operator, note),
    reject:      (approvalUuid: string, operator: string, note?: string) => ipcRenderer.invoke('outbound:reject', approvalUuid, operator, note),
    listAudits:  (taskId: number)                           => ipcRenderer.invoke('outbound:listAudits', taskId),
    /** S6：跨任务待批队列（外发审批界面用）。 */
    listPending: ()                                         => ipcRenderer.invoke('outbound:listPending'),
  },

  /** GD-4 反哺语料管理（RAG / Few-Shot / SFT / DPO 超集） */
  corpus: {
    list:       (filter: unknown)                           => ipcRenderer.invoke('corpus:list', filter),
    getStats:   ()                                          => ipcRenderer.invoke('corpus:getStats'),
    validate:   (corpusUuid: string, operator: string)      => ipcRenderer.invoke('corpus:validate', corpusUuid, operator),
    exportSFT:        (minScore?: number)                                     => ipcRenderer.invoke('corpus:exportSFT', minScore),
    exportDPO:        (minScore?: number)                                     => ipcRenderer.invoke('corpus:exportDPO', minScore),
    recalcQualityScores: ()                                                    => ipcRenderer.invoke('corpus:recalcQualityScores'),
    updatePreference: (corpusUuid: string, label: string, reason?: string)     => ipcRenderer.invoke('corpus:updatePreference', corpusUuid, label, reason),
    flywheelStats: ()                                                          => ipcRenderer.invoke('corpus:flywheelStats'),
  },

  /** 本地知识文档（SOP/HAZOP 等，铁律：永不出网） */
  knowledge: {
    listDocs:   (docType?: string)                          => ipcRenderer.invoke('knowledge:listDocs', docType),
    addDoc:     (params: unknown)                           => ipcRenderer.invoke('knowledge:addDoc', params),
    deleteDoc:  (docUuid: string, operator: string)         => ipcRenderer.invoke('knowledge:deleteDoc', docUuid, operator),
  },

  /** GD-5 模型血缘查询 */
  lineage: {
    getByTask:    (taskId: number)                          => ipcRenderer.invoke('lineage:getByTask', taskId),
    getModeStats: ()                                        => ipcRenderer.invoke('lineage:getModeStats'),
  },

  /** Stage 1 · 8.2 本地模型健康检查（连通性 / 已加载模型 / 延迟） */
  local: {
    ping:             (providerId: string, endpointUrl: string) => ipcRenderer.invoke('local:ping', providerId, endpointUrl),
    clearHealthCache: (providerId?: string)                     => ipcRenderer.invoke('local:clearHealthCache', providerId),
  },

  /** Stage 2 · 8.4/8.5 AI 编排器（路由决策 + provider 切换） */
  orchestrator: {
    getStatus:     ()                                    => ipcRenderer.invoke('orchestrator:getStatus'),
    preview:       (taskId: number, interactive?: boolean) => ipcRenderer.invoke('orchestrator:preview', taskId, interactive),
    applyDecision: (decision: unknown, operator: string) => ipcRenderer.invoke('orchestrator:applyDecision', decision, operator),
  },

  /** Stage 2 · 8.6 本地化二次报告生成（hybrid 模式后处理） */
  localReport: {
    generate: (input: unknown) => ipcRenderer.invoke('localReport:generate', input),
  },

  /** Stage 3 · 8.9 RAG 规则蒸馏（代理 Python 向量库） */
  rag: {
    distillRule: (corpusUuid: string, ruleText: string, category?: string) => ipcRenderer.invoke('rag:distillRule', corpusUuid, ruleText, category),
    retrieve:    (query: string, topK?: number)                             => ipcRenderer.invoke('rag:retrieve', query, topK),
    rebuild:     ()                                                          => ipcRenderer.invoke('rag:rebuild'),
    status:      ()                                                          => ipcRenderer.invoke('rag:status'),
  },

  /** Stage 3 · 8.10 Few-Shot 范例银行 */
  fewShot: {
    retrieve: (taskType: string, topK?: number)                  => ipcRenderer.invoke('fewShot:retrieve', taskType, topK),
    validate: (corpusUuid: string, operator: string)             => ipcRenderer.invoke('fewShot:validate', corpusUuid, operator),
  },

  /** Stage 4 · 8.12 DPO 偏好采集（云端裁判） */
  dpo: {
    judgeAndStore: (input: unknown, operator: string)            => ipcRenderer.invoke('dpo:judgeAndStore', input, operator),
    listPairs:     (taskType?: string, limit?: number)           => ipcRenderer.invoke('dpo:listPairs', taskType, limit),
  },

  /** Stage 4 · 8.13 微调热插拔验证（GD-7） */
  finetune: {
    getProviderInfo: (providerId: string)                        => ipcRenderer.invoke('finetune:getProviderInfo', providerId),
    verifyHotswap:   (providerId: string)                        => ipcRenderer.invoke('finetune:verifyHotswap', providerId),
  },

  /** P1-3 黄金批次对照（最优历史任务的字段值对比参照） */
  goldenBatch: {
    list:     ()                                       => ipcRenderer.invoke('goldenBatch:list'),
    isGolden: (taskId: number)                         => ipcRenderer.invoke('goldenBatch:isGolden', taskId),
    pin:      (taskId: number, label?: string)         => ipcRenderer.invoke('goldenBatch:pin', taskId, label),
    unpin:    (id: number)                             => ipcRenderer.invoke('goldenBatch:unpin', id),
  },
  /** P0-A4 工况事件实体（event:* 命名空间） */
  event: {
    list:   (params: unknown)                                      => ipcRenderer.invoke('event:list', params),
    create: (params: unknown, token?: string)                      => ipcRenderer.invoke('event:create', params, token),
    update: (eventId: number, params: unknown, token?: string)     => ipcRenderer.invoke('event:update', eventId, params, token),
    delete: (eventId: number, token?: string)                      => ipcRenderer.invoke('event:delete', eventId, token),
  },
  trace: {
    up:      (kind: string, code: string)                           => ipcRenderer.invoke('trace:up', kind, code),
    down:    (kind: string, code: string)                           => ipcRenderer.invoke('trace:down', kind, code),
    impact:  (kind: string, code: string)                           => ipcRenderer.invoke('trace:impact', kind, code),
    addEdge: (params: unknown, token?: string)                      => ipcRenderer.invoke('trace:addEdge', params, token),
    deleteEdge: (id: number, token?: string)                        => ipcRenderer.invoke('trace:deleteEdge', id, token),
    seedAll: (token?: string)                                       => ipcRenderer.invoke('trace:seedAll', token),
    listEvents: (taskId?: number)                                   => ipcRenderer.invoke('trace:listEvents', taskId),
    appendEvent: (params: unknown, token?: string)                  => ipcRenderer.invoke('trace:appendEvent', params, token),
  },
  sop: {
    list:       (processCode?: string)                              => ipcRenderer.invoke('sop:list', processCode),
    get:        (id: number)                                        => ipcRenderer.invoke('sop:get', id),
    generate:   (goldenTaskId: number, token?: string)              => ipcRenderer.invoke('sop:generate', goldenTaskId, token),
    update:     (params: unknown, token?: string)                   => ipcRenderer.invoke('sop:update', params, token),
    issue:      (id: number, token?: string)                        => ipcRenderer.invoke('sop:issue', id, token),
    createRevision: (id: number, token?: string)                    => ipcRenderer.invoke('sop:createRevision', id, token),
    reportHtml: (id: number, lang?: string)                         => ipcRenderer.invoke('sop:reportHtml', id, lang),
  },
});
