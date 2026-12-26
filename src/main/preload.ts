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
/**
 * E1/T1-4：经济模块运行时总开关的 preload 侧读取。
 *
 * 单一事实源是主进程在启动最早期归一化后的 `process.env.COGNIG_ECONOMICS`（'1' = 开）。
 * 为什么直接读 env 而不 import 开关模块：本 preload 以 `sandbox: true` 运行，只能
 * require `electron` 与少数内置模块，**无法 require 仓库内的本地模块**。env 名与
 * 归一化值两侧是否一致，由 E1 隐藏完整性门静态比对，防止漂移。
 *
 * 读不到（env 不可用/未归一化）一律按**关闭**处理——默认关是安全侧。
 */
function economicsModuleEnabled(): boolean {
  try {
    return typeof process === 'object' && !!process && !!process.env
      && process.env.COGNIG_ECONOMICS === '1';
  } catch {
    return false;
  }
}

/**
 * E1/T1-2：经济能力在 preload 的**单一挂载点**。
 *
 * 开关关闭时整个返回值为空对象——`window.api.econ` 与 `window.api.economics`
 * 双双为 `undefined`，渲染层拿不到任何可调用的经济通道（方案 §3 目标②：
 * 不能只隐藏 UI 而留着可调用的通道）。主进程侧同一开关下 econ/economics 两个
 * 命名空间一条都不注册，两侧同源。
 */
function economicsApiNamespaces() {
  if (!economicsModuleEnabled()) return {};
  return {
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
      getBatchRunTrace: (runId: string) => ipcRenderer.invoke('econ:getBatchRunTrace', runId),
      breakEvenPurchasePrice: (input: unknown) => ipcRenderer.invoke('econ:breakEvenPurchasePrice', input),
      marginalImpact: (recommendationId: number) => ipcRenderer.invoke('econ:marginalImpact', recommendationId),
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
  };
}

contextBridge.exposeInMainWorld('api', {
  task: {
    reanalyseBindingCorrection: (input: unknown, token: string) => ipcRenderer.invoke('task:reanalyseBindingCorrection', input, token),
    create: (params: unknown) => ipcRenderer.invoke('task:create', params),
    handoffImportedReceipt: (input: unknown) => ipcRenderer.invoke('task:handoffImportedReceipt', input),
    previewImportWindow: (input: unknown) => ipcRenderer.invoke('task:previewImportWindow', input),
    previewFromProductionBatch: (input: unknown) => ipcRenderer.invoke('task:previewFromProductionBatch', input),
    createFromProductionBatch: (input: unknown) => ipcRenderer.invoke('task:createFromProductionBatch', input),
    list: (params: unknown) => ipcRenderer.invoke('task:list', params),
    getById: (taskId: number) => ipcRenderer.invoke('task:getById', taskId),
    update: (taskId: number, updates: Record<string, unknown>) => ipcRenderer.invoke('task:update', taskId, updates),
    clone: (taskId: number, creatorName: string) => ipcRenderer.invoke('task:clone', taskId, creatorName),
    transition: (taskId: number, toStatus: string, operatorName: string, options?: { expected_status?: string; idempotency_key?: string }) => ipcRenderer.invoke('task:transition', taskId, toStatus, operatorName, options),
    setUnread: (taskId: number, unread: boolean) => ipcRenderer.invoke('task:setUnread', taskId, unread),
    getDetail: (taskId: number, mode?: 'report-zh' | 'report-en') => mode === undefined ? ipcRenderer.invoke('task:getDetail', taskId) : ipcRenderer.invoke('task:getDetail', taskId, mode),
    softArchive: (taskId: number) => ipcRenderer.invoke('task:softArchive', taskId),
    restoreArchived: (taskId: number) => ipcRenderer.invoke('task:restoreArchived', taskId),
    listSoftArchived: (params?: unknown) => ipcRenderer.invoke('task:listSoftArchived', params),
    deleteWithCascade: (taskId: number, capabilityToken: string) => ipcRenderer.invoke('task:deleteWithCascade', taskId, capabilityToken),
    /** V6.7 J76：彻底删除前的连带范围预检（只读）。 */
    previewDeleteImpact: (taskId: number) => ipcRenderer.invoke('task:previewDeleteImpact', { task_id: taskId }),
    receiveOfflineResult: (taskId: number, jsonTexts: string | string[], operatorName: string) => ipcRenderer.invoke('task:receiveOfflineResult', taskId, jsonTexts, operatorName),
    saveLocalNotes: (taskId: number, notes: string, noteType?: string, allowTaskModel?: boolean) => allowTaskModel === undefined ? ipcRenderer.invoke('task:saveLocalNotes', taskId, notes, noteType) : ipcRenderer.invoke('task:saveLocalNotes', taskId, notes, noteType, allowTaskModel),
    /** Batch 1（P0）：无大模型本地确定性 6 章报告 */
    generateLocalEngineReport: (taskId: number, language?: 'zh' | 'en') => ipcRenderer.invoke('task:generateLocalEngineReport', { taskId, language }),
    /** Batch 1（P0）：.cdpr 离线结果文件自动识别与归位（confirm=false 仅预检） */
    autoRouteCdpr: (input: { filePath: string; taskId?: number; confirm?: boolean }) => ipcRenderer.invoke('task:autoRouteCdpr', input),
  },
  process: {
    saveRawMaterial: (taskId: number, material: unknown) => ipcRenderer.invoke('process:saveRawMaterial', taskId, material),
    saveRawMaterialMetrics: (taskId: number, rawMaterialId: number, metrics: unknown[]) => ipcRenderer.invoke('process:saveRawMaterialMetrics', taskId, rawMaterialId, metrics),
    // Phase 5 clean-cut：四层模板 preload 条目已删除
    saveDataQualityFlag: (taskId: number, flag: unknown) => ipcRenderer.invoke('process:saveDataQualityFlag', taskId, flag),
    listDataQualityFlags: (taskId: number) => ipcRenderer.invoke('process:listDataQualityFlags', taskId),
    deleteDataQualityFlag: (taskId: number, flagId: number) =>
      ipcRenderer.invoke('process:deleteDataQualityFlag', { task_id: taskId, flag_id: flagId }),
    deleteRawMaterialMetricValue: (id: number) => ipcRenderer.invoke('process:deleteRawMaterialMetricValue', id),
    deleteProductResultValue: (id: number) => ipcRenderer.invoke('process:deleteProductResultValue', id),
    deleteRawMaterial: (id: number) => ipcRenderer.invoke('process:deleteRawMaterial', id),
    deleteDeviceArea: (id: number) => ipcRenderer.invoke('process:deleteDeviceArea', id),
    clearTaskSection: (taskId: number, section: string) => ipcRenderer.invoke('process:clearTaskSection', taskId, section),
    updateRawMaterialMetricValue: (id: number, data: unknown) => ipcRenderer.invoke('process:updateRawMaterialMetricValue', id, data),
    updateMetricValue: (id: number, data: unknown) => ipcRenderer.invoke('process:updateMetricValue', id, data),
    backfillFromHistorian: (input: { task_id: number; t0: string; interval_mins: number }) =>
      ipcRenderer.invoke('process:backfillFromHistorian', input),
    updateStageResultValue: (id: number, data: unknown) => ipcRenderer.invoke('process:updateStageResultValue', id, data),
    updateProductMetricValue: (id: number, data: unknown) => ipcRenderer.invoke('process:updateProductMetricValue', id, data),
    listRawMaterialCatalog: (onlyActive?: boolean) => ipcRenderer.invoke('process:listRawMaterialCatalog', onlyActive),
    createRawMaterialCatalog: (data: unknown) => ipcRenderer.invoke('process:createRawMaterialCatalog', data),
    updateRawMaterialCatalog: (id: number, data: unknown) => ipcRenderer.invoke('process:updateRawMaterialCatalog', id, data),
    deleteRawMaterialCatalog: (id: number) => ipcRenderer.invoke('process:deleteRawMaterialCatalog', id),
    listCatalogMetrics: (catalogId: number) => ipcRenderer.invoke('process:listCatalogMetrics', catalogId),
    createCatalogMetric: (data: unknown) => ipcRenderer.invoke('process:createCatalogMetric', data),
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
    updateStrategyTemplate: (id: number, data: unknown, token: string) => ipcRenderer.invoke('audit:updateStrategyTemplate', id, data, token),
    deleteStrategyTemplate: (id: number, token: string) => ipcRenderer.invoke('audit:deleteStrategyTemplate', id, token),
    // F6：策略模板按任务类型激活映射
    listTemplateActivations: () => ipcRenderer.invoke('audit:listTemplateActivations'),
    activateTemplateForTaskType: (taskType: string, templateId: number, operator: string) => ipcRenderer.invoke('audit:activateTemplateForTaskType', taskType, templateId, operator),
    deactivateTemplateForTaskType: (taskType: string, operator: string) => ipcRenderer.invoke('audit:deactivateTemplateForTaskType', taskType, operator),
    listDecisionSnapshots: (taskId: number) => ipcRenderer.invoke('audit:listDecisionSnapshots', taskId),
    computeKAnonymity: (taskId: number) => ipcRenderer.invoke('audit:computeKAnonymity', taskId),
    upsertRuleForField: (category: string, fieldCode: string, strategyType: string, allowExternalSend: boolean, configJson?: string, token?: string) =>
      ipcRenderer.invoke('audit:upsertRuleForField', category, fieldCode, strategyType, allowExternalSend, configJson, token),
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
    quickClassifyOutboundB: (input: unknown, capabilityToken?: string) =>
      ipcRenderer.invoke('field:quickClassifyOutboundB', input, capabilityToken),
    markEconomicConfidential: () => ipcRenderer.invoke('field:markEconomicConfidential'),
    deleteClassification: (fieldCode: string) => ipcRenderer.invoke('field:deleteClassification', fieldCode),
    toggleClassificationEnabled: (fieldCode: string, enabled: boolean) => ipcRenderer.invoke('field:toggleClassificationEnabled', fieldCode, enabled),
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
    listInProgress: (processCode?: string)                                 => ipcRenderer.invoke('cycle:listInProgress', processCode),
    listTypes:      ()                                                    => ipcRenderer.invoke('cycle:listTypes'),
    getContext:     (cycleId: number | null, cyclePhaseHours?: number | null) => ipcRenderer.invoke('cycle:getContext', cycleId, cyclePhaseHours),
    start:          (params: unknown, token?: string)                     => ipcRenderer.invoke('cycle:start', params, token),
    end:            (cycleId: number, endedAt?: string, token?: string)   => ipcRenderer.invoke('cycle:end', cycleId, endedAt, token),
    delete:         (cycleId: number, token?: string)                     => ipcRenderer.invoke('cycle:delete', cycleId, token),
    resetHealthBaseline: (params: unknown, token?: string)                => ipcRenderer.invoke('cycle:resetHealthBaseline', params, token),
  },
  plantCalendar: {
    list:       (processCode?: string)                         => ipcRenderer.invoke('plantCalendar:list', processCode),
    upsert:     (id: string | null, input: unknown, token?: string) => ipcRenderer.invoke('plantCalendar:upsert', id, input, token),
  },
  graph: {
    // ── 节点操作 ──
    addNode:    (params: unknown, token?: string)                         => ipcRenderer.invoke('graph:addNode', params, token),
    updateNode: (nodeId: string, params: unknown, token?: string)         => ipcRenderer.invoke('graph:updateNode', nodeId, params, token),
    deleteNode: (nodeId: string, token?: string)                          => ipcRenderer.invoke('graph:deleteNode', nodeId, token),
    listNodes:  ()                                                        => ipcRenderer.invoke('graph:listNodes'),
    // ── 边操作 ──
    addEdge:    (params: unknown, token?: string)                         => ipcRenderer.invoke('graph:addEdge', params, token),
    updateEdge: (edgeId: string, params: unknown, token?: string)         => ipcRenderer.invoke('graph:updateEdge', edgeId, params, token),
    deleteEdge: (edgeId: string, token?: string)                          => ipcRenderer.invoke('graph:deleteEdge', edgeId, token),
    listEdges:  ()                                        => ipcRenderer.invoke('graph:listEdges'),
    // ── 子图查询（GraphRAG 核心 API）──
    // ── 全量 + 统计 ──
    listAll:    (processCode?: string)                    => ipcRenderer.invoke('graph:listAll', processCode),
    // V6.2 W4：按工艺作用域读取逐项工业就绪度清单（只读，不输出总分）。
    getReadiness: (processCode: string)                    => ipcRenderer.invoke('graphReadiness:get', { process_code: processCode }),
    // G2 拆分模块向后兼容：两个 adapter 仍调用 graph.list()，语义等同全图读取。
    list:       ()                                        => ipcRenderer.invoke('graph:listAll'),
    // V6.8 S5-1（R-C）：驾驶舱取数已撤，graph:getStats 的 preload 出口退役；主进程 handler 保留（backend-only）。
    // 阶段 A：工艺定义列表（免令牌）
    listProcesses: ()                                     => ipcRenderer.invoke('graph:listProcesses'),
    // ── Phase 5.4 GraphRAG 物理验证 ──
    validatePhysics: (processCode?: string)               => ipcRenderer.invoke('graph:validatePhysics', processCode),
    // V6.2 O1：主进程唯一约束编译入口
    // ── P0-D4 DVR 衡算校正（任务实际数据逐节点物料平衡）──
    validateTaskBalance: (taskId: number, writeFlags?: boolean) => ipcRenderer.invoke('graph:validateTaskBalance', taskId, writeFlags),
    getDataOverlay: (input: { snapshot_id: string })               => ipcRenderer.invoke('graph:getDataOverlay', input),
    // V6.2 W3：同一权威快照的异常传播与根因证据路径（只读、内部 UI）。
    rootCausePath: (input: unknown)                                => ipcRenderer.invoke('graph:rootCausePath', input),
    // V6.2 H4：时态因果断言的只读历史与追加式修订。
    // Z1 ㊽：从任务进入流程图时按任务找可叠加的证据快照
    findTaskOverlaySnapshot: (input: { task_id: number }) => ipcRenderer.invoke('graph:findTaskOverlaySnapshot', input),
    getReplayTimeline: (input: { snapshot_id: string, window_start?: string | null, window_end?: string | null, bucket_count?: number, anchor_node_id?: string | null }) => ipcRenderer.invoke('graph:getReplayTimeline', input),
    // V6.2 W6：只读图谱版本差异/MOC 预览，发布必须走配置变更集四眼流程。
    previewVersionMoc: (input: unknown) => ipcRenderer.invoke('graph:previewVersionMoc', input),
    // ── Phase 5.5 旧表退役 ──
    // #10：管理员重置为内置工艺图谱（清空+重新播种），需 Capability Token op='graph.reset'
    resetToBuiltin:      (token?: string)                 => ipcRenderer.invoke('graph:resetToBuiltin', token),
    // ── CogniGraph Builder P0：节点-测点绑定 + 批量坐标 ──
    listNodeMetrics:     (nodeId: string)                 => ipcRenderer.invoke('graph:listNodeMetrics', nodeId),
    listAllBoundMetrics: ()                               => ipcRenderer.invoke('graph:listAllBoundMetrics'),
    bindMetric:          (params: unknown, token?: string)                => ipcRenderer.invoke('graph:bindMetric', params, token),
    unbindMetric:        (nodeId: string, fieldCode: string, token?: string) => ipcRenderer.invoke('graph:unbindMetric', nodeId, fieldCode, token),
    // Q1b：区域/工段管理
    listAreaDefs:   ()                                    => ipcRenderer.invoke('graph:listAreaDefs'),
    upsertAreaDef:  (params: unknown, token?: string)     => ipcRenderer.invoke('graph:upsertAreaDef', params, token),
    deleteAreaDef:  (areaCode: string | { area_code: string; process_code: string | null }, token?: string)    => ipcRenderer.invoke('graph:deleteAreaDef', areaCode, token),
    listStageDefs:  (areaCode?: string)                   => ipcRenderer.invoke('graph:listStageDefs', areaCode),
    upsertStageDef: (params: unknown, token?: string)     => ipcRenderer.invoke('graph:upsertStageDef', params, token),
    deleteStageDef: (stageCode: string | { stage_code: string; process_code: string | null }, token?: string)   => ipcRenderer.invoke('graph:deleteStageDef', stageCode, token),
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
    /** Batch 3（P2）：类 Excel 字典宽表批量原子保存 */
    batchUpsertFields:     (input: { process_code?: string | null; items: unknown[] }, token?: string) => ipcRenderer.invoke('graph:batchUpsertFields', input, token),
    /** Batch 4D（P4-6）：选择并解析字典台账 Excel/CSV（只读预览） */
    pickAndParseDictFile:  (input?: unknown)                             => ipcRenderer.invoke('graph:pickAndParseDictFile', input),
    /** Batch 4D（P4-7）：按台账一键自动排版生成新流程图 */
    autoGenerateFromLedger:(input: unknown, token?: string)              => ipcRenderer.invoke('graph:autoGenerateFromLedger', input, token),
  },
  // ── CogniGraph Builder P0：字段字典（全局 field_code 注册表）────────────────
  dict: {
    upsertField: (params: unknown, token?: string)        => ipcRenderer.invoke('dict:upsertField', params, token),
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
    options:           (taskId: number)                                         => ipcRenderer.invoke('decisionPipeline:options', { task_id: taskId }),
    start:             (input: unknown)                                         => ipcRenderer.invoke('decisionPipeline:start', input),
    get:               (runId: string)                                          => ipcRenderer.invoke('decisionPipeline:get', { run_id: runId }),
    cancel:            (runId: string)                                          => ipcRenderer.invoke('decisionPipeline:cancel', { run_id: runId }),
    retry:             (runId: string, idempotencyKey: string)                  => ipcRenderer.invoke('decisionPipeline:retry', { run_id: runId, idempotency_key: idempotencyKey }),
  },
  historian: {
    workbookReview: (input: unknown) => ipcRenderer.invoke('historian:workbookReview', input),
    manageWorkbookReview: (input: { capabilityToken?: string; [key: string]: unknown }) => ipcRenderer.invoke('historian:manageWorkbookReview', input),
    pickFile:          ()                                                       => ipcRenderer.invoke('historian:pickFile'),
    pickMappingCsv:    ()                                                       => ipcRenderer.invoke('historian:pickMappingCsv'),
    // V6.1 P6：opts 可带 automaticMapping 受控选择上下文（工艺/来源/厂区/装置/布局），
    // 服务端据此返回映射决策计划；表头指纹与映射结论一律服务端计算，前端报不了。
    previewFile:       (filePath: string, opts?: unknown)                       => ipcRenderer.invoke('historian:previewFile', filePath, opts),
    importFile:        (opts: unknown, token?: string)                          => ipcRenderer.invoke('historian:importFile', opts, token),
    listBatches:       ()                                                       => ipcRenderer.invoke('historian:listBatches'),
    getBatchDetail:    (batchId: number)                                        => ipcRenderer.invoke('historian:getBatchDetail', batchId),
    deleteBatch:       (batchId: number, token?: string)                        => ipcRenderer.invoke('historian:deleteBatch', batchId, token),
    listMappings:      ()                                                       => ipcRenderer.invoke('historian:listMappings'),
    listUnmappedTags:  (processCode?: string)                                   => ipcRenderer.invoke('historian:listUnmappedTags', processCode),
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
    querySamples:      (input: { processCode: string; fieldCode: string; fromIso?: string; toIso?: string; limit?: number }) => ipcRenderer.invoke('historian:querySamples', input),
    listSampleFields:  (processCode: string)                                    => ipcRenderer.invoke('historian:listSampleFields', { processCode }),
    replayViolations:  (opts: { processCode: string; batchId?: number; fromIso?: string; toIso?: string; fieldCodes?: string[]; gapMins?: number }) => ipcRenderer.invoke('historian:replayViolations', opts),
    createViolationTask: (params: unknown)                                       => ipcRenderer.invoke('historian:createViolationTask', params),
    // P0-D3 多速率时滞对齐
    previewLabelPairing: ()                                                      => ipcRenderer.invoke('historian:previewLabelPairing'),
    commitLabelPairing:  (token?: string, selected?: Array<{ field_code: string; sampled_at: string }>) => ipcRenderer.invoke('historian:commitLabelPairing', token, selected),
    estimateResidence:   (fieldCode: string, processCode?: string | null)         => ipcRenderer.invoke('historian:estimateResidence', fieldCode, processCode),
    // G8 历史相似工况检索（MASS）
    findSimilarEpisodes: (input: { processCode: string; fieldCode: string; tFrom: string; tTo: string; topK?: number }) => ipcRenderer.invoke('historian:findSimilarEpisodes', input),
    /** Batch 1（P0）：一拖即喂文件智能分诊 */
    triageDroppedFile: (input: { filePath: string; processCode?: string }) => ipcRenderer.invoke('historian:triageDroppedFile', input),
    /** Batch 1（P0）：自由历史汇总表五段式剖析与三区预分类 */
    profileSummaryTable: (input: { filePath: string; sheetName?: string; headerRowIndex?: number }) => ipcRenderer.invoke('historian:profileSummaryTable', input),
    /** Batch 1（P0）：确认导入自由历史汇总表 */
    importSummaryTable: (input: { filePath: string; sheetName?: string; headerRowIndex?: number; processCode?: string; batchName?: string; columns: Array<{ index: number; header: string; zone: 'input' | 'outcome' | 'ignored'; role?: string; unit?: string | null; fieldCode?: string | null }> }) => ipcRenderer.invoke('historian:importSummaryTable', input),
    /** B1-4（OPT-02）：自由汇总表显式选行转正式任务草稿 */
    createDraftTaskFromSummaryRow: (input: { filePath: string; sheetName?: string; headerRowIndex?: number; selectedRowNumber: number; processCode: string; sampleTime: string; sourceLabel: string; taskName?: string; objective?: string; selectedColumns: Array<{ index: number; header: string; zone: 'input' | 'outcome'; unit: string; fieldCode?: string | null }> }) => ipcRenderer.invoke('historian:createDraftTaskFromSummaryRow', input),
  },
  desensitization: {
    previewFull: (taskId: number) => ipcRenderer.invoke('desensitization:previewFull', taskId),
    // V6.8 S1-2：该任务所在工艺是否已有过人工确认的完整外发（决定「开始分析」要不要先弹脱敏策略预览）
    outboundHistory: (taskId: number) => ipcRenderer.invoke('desensitization:outboundHistory', taskId),
    confirmOutboundFields: (taskId: number, confirmations: unknown[]) => ipcRenderer.invoke('desensitization:confirmOutboundFields', taskId, confirmations),
    pipelineProcess: (taskId: number) => ipcRenderer.invoke('desensitization:pipelineProcess', taskId),
  },
  recommendation: {
    listByTask: (taskId: number) => ipcRenderer.invoke('recommendation:listByTask', taskId),
    decide: (params: unknown) => ipcRenderer.invoke('recommendation:decide', params),
    decideBatch: (params: unknown[]) => ipcRenderer.invoke('recommendation:decideBatch', params),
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
    // V5.3 E1 表达式约束规则（规则引擎 2.0）：list 免 token；save/delete 均需 Capability 二次确认。
    // V6.4 B1 更正：原注释写着"save 免 token"，与 IPC_POLICIES 和 handler 都矛盾——
    // handler 一直在 consumeCapabilityOrErr，桥接却不传，于是保存表达式约束 100% 失败。
    listExpressionRules: (processCode?: string | null) => ipcRenderer.invoke('rule:listExpressionRules', processCode),
    saveExpressionRule: (input: unknown, capabilityToken?: string) => ipcRenderer.invoke('rule:saveExpressionRule', input, capabilityToken),
    deleteExpressionRule: (ruleId: number, capabilityToken?: string) => ipcRenderer.invoke('rule:deleteExpressionRule', ruleId, capabilityToken),
    confirmDraftRule: (ruleId: number, capabilityToken?: string) => ipcRenderer.invoke('rule:confirmDraftRule', ruleId, capabilityToken),
    ignoreDraftRule: (ruleId: number, capabilityToken?: string) => ipcRenderer.invoke('rule:ignoreDraftRule', ruleId, capabilityToken),
    countDraftRules: () => ipcRenderer.invoke('rule:countDraftRules'),
    // V6.8 S6-1：参数边界卡（只读汇总，无写通道）
    getParameterBoundaryCards: (process_code: string) => ipcRenderer.invoke('rule:getParameterBoundaryCards', { process_code }),
    // V6.8 S6-2：边界矛盾检查（只读、提示不阻断）
    getBoundaryConflicts: (process_code: string) => ipcRenderer.invoke('rule:getBoundaryConflicts', { process_code }),
    /** Batch 3（P2）：红线总表跨表原地保存与最近 5 任务试检 */
    applyInlineBoundaryUpdate: (input: unknown, capabilityToken?: string) => ipcRenderer.invoke('rule:applyInlineBoundaryUpdate', input, capabilityToken),
    dryRunBoundaryOnRecentTasks: (input: unknown) => ipcRenderer.invoke('rule:dryRunBoundaryOnRecentTasks', input),
    exportConstraintRules: () => ipcRenderer.invoke('rule:exportConstraintRules'),
    previewConstraintRulesImport: () => ipcRenderer.invoke('rule:previewConstraintRulesImport'),
    importConstraintRules: (previewId: string, capabilityToken?: string, skipRows?: number[]) => ipcRenderer.invoke('rule:importConstraintRules', previewId, capabilityToken, skipRows),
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
    activateVersion: (templateCode: string, versionNo: string, capabilityToken?: string) => ipcRenderer.invoke('prompt:activateVersion', templateCode, versionNo, capabilityToken),
    // V6.8 S1-9（R23）：出厂版本提示 / 知道了 / 恢复出厂
    getFactoryNotices: () => ipcRenderer.invoke('prompt:getFactoryNotices'),
    ackFactoryNotices: () => ipcRenderer.invoke('prompt:ackFactoryNotices'),
    restoreFactory: (templateCode: string, capabilityToken?: string) => ipcRenderer.invoke('prompt:restoreFactory', templateCode, capabilityToken),
    getProcessDomainBlock: () => ipcRenderer.invoke('prompt:getProcessDomainBlock'),
    setProcessDomainBlock: (processCode: string, text: string) => ipcRenderer.invoke('prompt:setProcessDomainBlock', processCode, text),
  },
  model: {
    enqueue: (taskId: number, operatorName: string, capabilityToken: string, providerIds?: string[]) => ipcRenderer.invoke('model:enqueue', taskId, operatorName, capabilityToken, providerIds),
    queueStatus: () => ipcRenderer.invoke('model:queueStatus'),
    listProviders: () => ipcRenderer.invoke('model:listProviders'),
    saveProvider: (config: unknown) => ipcRenderer.invoke('model:saveProvider', config),
    deleteProvider: (id: string) => ipcRenderer.invoke('model:deleteProvider', id),
    setDefaultProvider: (id: string, capabilityToken?: string) => ipcRenderer.invoke('model:setDefaultProvider', id, capabilityToken),
    testConnection: (id: string) => ipcRenderer.invoke('model:testConnection', id),
    diagnoseConnection: (id: string) => ipcRenderer.invoke('model:diagnoseConnection', id),
    resetProviders: () => ipcRenderer.invoke('model:resetProviders'),
    listConfigs: () => ipcRenderer.invoke('model:listConfigs'),
    upsertConfig: (config: unknown) => ipcRenderer.invoke('model:upsertConfig', config),
    deleteConfig: (id: number) => ipcRenderer.invoke('model:deleteConfig', id),
    // F 真·多模型主流程：决策中心读取每模型仲裁 meta
    listArbitration: (taskId: number) => ipcRenderer.invoke('model:listArbitration', taskId),
    resolveOutboundPreview: (previewId: string, approvedHash: string | null) =>
      ipcRenderer.invoke('model:resolveOutboundPreview', previewId, approvedHash),
    // V6.8 S1-4：延长完整外发预览的确认窗口（+10 分钟，累计 ≤ 60 分钟）；不等于批准
    extendOutboundPreview: (previewId: string) =>
      ipcRenderer.invoke('model:extendOutboundPreview', previewId),
  },
  backup: {
    restore: (password: string, capabilityToken: string) => ipcRenderer.invoke('backup:restore', password, capabilityToken),
    // 问题#16：统一备份密码
    hasPassword: () => ipcRenderer.invoke('backup:hasPassword'),
    setPassword: (password: string, capabilityToken: string) => ipcRenderer.invoke('backup:setPassword', password, capabilityToken),
    createWithStored: (capabilityToken: string) => ipcRenderer.invoke('backup:createWithStored', capabilityToken),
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
  // V6.9 I2 / R30：工厂位号表（点表）导入：选文件 → 预览对应 → 发布为本工艺位号表的正式映射版本
  tagList: {
    pickFile: () => ipcRenderer.invoke('tagList:pickFile'),
    preview: (input: unknown) => ipcRenderer.invoke('tagList:preview', input),
    publish: (input: unknown, capabilityToken: string) => ipcRenderer.invoke('tagList:publish', input, capabilityToken),
    previewDraft: (input: unknown) => ipcRenderer.invoke('tagList:previewDraft', input),
    commitDraft: (input: unknown, capabilityToken: string) => ipcRenderer.invoke('tagList:commitDraft', input, capabilityToken),
  },
  sourceProfile: {
    receiptColumnMappings: (input: unknown) => ipcRenderer.invoke('sourceProfile:receiptColumnMappings', input),
    receiptColumnCandidates: (input: unknown) => ipcRenderer.invoke('sourceProfile:receiptColumnCandidates', input),
    rebindJob: (input: unknown) => ipcRenderer.invoke('sourceProfile:rebindJob', input),
    retryRebindJob: (input: unknown, token: string) => ipcRenderer.invoke('sourceProfile:retryRebindJob', input, token),
    list: (filter?: unknown) => ipcRenderer.invoke('sourceProfile:list', filter),
    saveDraft: (input: unknown, capabilityToken: string) => ipcRenderer.invoke('sourceProfile:saveDraft', input, capabilityToken),
    publish: (input: unknown, capabilityToken: string) => ipcRenderer.invoke('sourceProfile:publish', input, capabilityToken),
    disable: (input: unknown, capabilityToken: string) => ipcRenderer.invoke('sourceProfile:disable', input, capabilityToken),
    listLegacyExactMappings: () => ipcRenderer.invoke('sourceProfile:listLegacyExactMappings'),
    // V6.7 B2：认领表头强指纹。渲染层只给「文件 + 工艺 + 目标档案」，指纹由主进程算。
    bindHeaderFingerprint: (input: unknown, capabilityToken: string) =>
      ipcRenderer.invoke('sourceProfile:bindHeaderFingerprint', input, capabilityToken),
    confirmOperatorMappings: (input: unknown, capabilityToken: string) =>
      ipcRenderer.invoke('sourceProfile:confirmOperatorMappings', input, capabilityToken),
    listMappingRevocations: (input: unknown) => ipcRenderer.invoke('sourceProfile:listMappingRevocations', input),
    revokeMappingRevision: (input: unknown, capabilityToken: string) =>
      ipcRenderer.invoke('sourceProfile:revokeMappingRevision', input, capabilityToken),
  },
  // V6.1 P7：映射版本治理出口（管理员数据源接入配置台消费）。
  // listReceiptsByScope 为只读管理员接口；映射补齐由发布作业接管。
  mappingChange: {
    sources: (input:unknown={})=>ipcRenderer.invoke('mappingChange:sources',input),
    source: (input:unknown)=>ipcRenderer.invoke('mappingChange:source',input),
    preview: (input:unknown)=>ipcRenderer.invoke('mappingChange:preview',input),
    propose: (input:unknown)=>ipcRenderer.invoke('mappingChange:propose',input),
    get: (input:unknown)=>ipcRenderer.invoke('mappingChange:get',input),
    list: (input:unknown={})=>ipcRenderer.invoke('mappingChange:list',input),
    decide: (input:unknown,token?:string)=>ipcRenderer.invoke('mappingChange:decide',input,token),
  },
  mappingRevision: {
    listHistory: (input: unknown) => ipcRenderer.invoke('mappingRevision:listHistory', input),
    getSnapshot: (input: unknown) => ipcRenderer.invoke('mappingRevision:getSnapshot', input),
    listReceiptsByScope: (scope: 'SCOPED' | 'LEGACY_UNSCOPED', limit?: number) =>
      ipcRenderer.invoke('mappingRevision:listReceiptsByScope', scope, limit),
  },
  mappingException: {
    list: (input?: unknown) => ipcRenderer.invoke('mappingException:list', input || {}),
    materializeReceipt: (input: unknown) => ipcRenderer.invoke('mappingException:materializeReceipt', input),
    submit: (input: unknown) => ipcRenderer.invoke('mappingException:submit', input),
    assign: (input: unknown, capabilityToken: string) =>
      ipcRenderer.invoke('mappingException:assign', input, capabilityToken),
    finish: (input: unknown, capabilityToken: string) =>
      ipcRenderer.invoke('mappingException:finish', input, capabilityToken),
  },
  loop: {
    generateDeviationSummary: (taskId: number) => ipcRenderer.invoke('loop:generateDeviationSummary', taskId),
    completeReview: (taskId: number, operatorName: string) => ipcRenderer.invoke('loop:completeReview', taskId, operatorName),
  },
  // V6.8 H14：待确认经验草稿（驾驶舱待办 + 决策页沉淀卡共用）
  experienceDraft: {
    list: (input?: { task_id?: number }) => ipcRenderer.invoke('experienceDraft:list', input),
    confirm: (input: unknown) => ipcRenderer.invoke('experienceDraft:confirm', input),
    ignore: (input: unknown) => ipcRenderer.invoke('experienceDraft:ignore', input),
  },
  context: {
    build: (taskId: number) => ipcRenderer.invoke('context:build', taskId),
  },
  ml: {
    readinessGet: (params: { process_code: string; capability: string; model_registry_id?: number }) => ipcRenderer.invoke('mlReadiness:get', params),
    productionColdStartStatus: (process_code: string) => ipcRenderer.invoke('mlReadiness:coldStartStatus', { process_code }),
    // V6.8 S3-4：驾驶舱「本厂数据引擎」只读卡（只读，无写通道）
    engineStatus: (process_code: string) => ipcRenderer.invoke('mlEngine:status', { process_code }),
    findSimilarArchived: (taskId: number, topN?: number) => ipcRenderer.invoke('ml:findSimilarArchived', taskId, topN),
    getPrediction: (taskId: number, mode?: 'task_detail_v1') => mode === undefined ? ipcRenderer.invoke('ml:getPrediction', taskId) : ipcRenderer.invoke('ml:getPrediction', taskId, mode),
    trainFromArchived: (capabilityToken: string, excludeTaskIds?: number[]) => ipcRenderer.invoke('ml:trainFromArchived', capabilityToken, excludeTaskIds),
    trainSentinelCheck: () => ipcRenderer.invoke('ml:trainSentinelCheck'),
    trainFromExcel: (filePath: string, processCode: string, preflightToken: string, capabilityToken: string) =>
      ipcRenderer.invoke('ml:trainFromExcel', filePath, processCode, preflightToken, capabilityToken),
    validateExcel: (filePath: string, processCode: string) => ipcRenderer.invoke('ml:validateExcel', filePath, processCode),
    pickExcelFile: (processCode: string) => ipcRenderer.invoke('ml:pickExcelFile', processCode),
    exportTemplate: (processCode?: string) => ipcRenderer.invoke('ml:exportTemplate', processCode),
    clearData: (processCode?: string) => ipcRenderer.invoke('ml:clearData', processCode),
    trainStatus: (processCode?: string) => ipcRenderer.invoke('ml:trainStatus', processCode),
    reverseInferStatus: (processCode?: string) => ipcRenderer.invoke('ml:reverseInferStatus', processCode),
    // V6.8 S5-1（R-C）：驾驶舱取数已撤，ml:driftStatus 的 preload 出口退役；主进程 handler 与服务保留（backend-only）。
    trainingVersions: (processCode?: string) => ipcRenderer.invoke('ml:trainingVersions', processCode),
    getVersionSnapshot: (versionId: number, processCode?: string) => ipcRenderer.invoke('ml:getVersionSnapshot', versionId, processCode),
    sampleClassStats: () => ipcRenderer.invoke('ml:sampleClassStats'),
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
    /** Batch 2（P1）+ v1.1 B1-3：探索轨 ML（EXPLORATORY_ONLY 隔离通道）与就地补填重复性限 r */
    exploratoryOverview: (input?: string | { processCode?: string; targetName?: string; includeNullProcess?: boolean }) =>
      ipcRenderer.invoke(
        'ml:exploratoryOverview',
        typeof input === 'string'
          ? (input ? { processCode: input } : {})
          : (input && typeof input === 'object'
            ? {
                ...(input.processCode ? { processCode: input.processCode } : {}),
                ...(input.targetName ? { targetName: input.targetName } : {}),
                ...(typeof input.includeNullProcess === 'boolean' ? { includeNullProcess: input.includeNullProcess } : {}),
              }
            : {}),
      ),
    exploratoryWhatIf: (input: { processCode?: string; inputs: Record<string, number>; targetValue?: number; targetName?: string; includeNullProcess?: boolean }) => ipcRenderer.invoke('ml:exploratoryWhatIf', input),
    exploratorySimilar: (input: { processCode?: string; inputs: Record<string, number>; topK?: number; targetName?: string; includeNullProcess?: boolean }) => ipcRenderer.invoke('ml:exploratorySimilar', input),
    saveRepeatabilityR: (input: { processCode: string; fieldCode: string; rValue: number; unit?: string | null; note?: string | null }) => ipcRenderer.invoke('ml:saveRepeatabilityR', input),
  },
  batchAlignment: {
    suggest: (input: unknown) => ipcRenderer.invoke('batchAlignment:suggest', input),
    listTaskReviews: (input?: { process_code?: string; limit?: number }) => ipcRenderer.invoke('batchAlignment:listTaskReviews', input || {}),
  },
  batchLineage: {
    list: (processCode?: string) => ipcRenderer.invoke('batchLineage:list', processCode),
    listAssignableUsers: (batchId: string) => ipcRenderer.invoke('batchLineage:listAssignableUsers', batchId),
    // V6.1 P4：批次卡（来源证据、置信度、阻断项）由生产批次组装面板消费，不再是 backend-only。
    card: (batchId: string) => ipcRenderer.invoke('batchLineage:card', batchId),
    // R30：质量例外处理（写操作，需 Capability Token；处理说明必填，落审计明细）。
    resolveQualityEvents: (batchId: string, eventIds: string[], note: string, token: string) =>
      ipcRenderer.invoke('batchLineage:resolveQualityEvents', batchId, eventIds, note, token),
  },
  // V6.1 P4：批次草稿组装写入口。createDraft/updateDraft/confirm 均需 Capability Token；
  // preflightConfirm 是只读预检，用于在确认前列出阻断项。
  batchAssembly: {
    createDraft: (input: unknown, token: string) => ipcRenderer.invoke('batchAssembly:createDraft', input, token),
    updateDraft: (input: unknown, token: string) => ipcRenderer.invoke('batchAssembly:updateDraft', input, token),
    preflightConfirm: (batchId: string) => ipcRenderer.invoke('batchAssembly:preflightConfirm', batchId),
    listCandidates: (batchId: string) => ipcRenderer.invoke('batchAssembly:listCandidates', batchId),
    confirm: (input: unknown, token: string) => ipcRenderer.invoke('batchAssembly:confirm', input, token),
  },
  cdp: {
    export: (taskId: number, dir: string, options: unknown, capabilityToken: string) => ipcRenderer.invoke('cdp:export', taskId, dir, options, capabilityToken),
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
  setting: {
    selectDirectory: () => ipcRenderer.invoke('setting:selectDirectory'),
    getSuperDevPasswordStatus: () => ipcRenderer.invoke('setting:getSuperDevPasswordStatus'),
    setSuperDevPassword: (p: unknown) => ipcRenderer.invoke('setting:setSuperDevPassword', p),
    clearDatabase: (p: unknown) => ipcRenderer.invoke('setting:clearDatabase', p),
  },
  // V6.3 S1：公开偏好与受控系统参数仅通过具名设置控制面进入主进程。
  settingsControl: {
    listPreferences: () => ipcRenderer.invoke('settingsControl:listPreferences'),
    // V6.8 S3-4：当前安全档位（single_user / controlled），只读；设置页据此隐藏单机档下用不到的职责授权入口
    getSecurityProfile: () => ipcRenderer.invoke('settingsControl:getSecurityProfile'),
    setSecurityProfile: (expectedProfile: 'single_user' | 'controlled', profile: 'single_user' | 'controlled', capabilityToken: string) => ipcRenderer.invoke('settingsControl:setSecurityProfile', { expectedProfile, profile, capabilityToken }),
    getPreference: (key: string) => ipcRenderer.invoke('settingsControl:getPreference', { key }),
    setPreference: (key: string, value: string) => ipcRenderer.invoke('settingsControl:setPreference', { key, value }),
    setPreferences: (values: Record<string, string>) => ipcRenderer.invoke('settingsControl:setPreferences', { values }),
    getBackupPolicy: () => ipcRenderer.invoke('settingsControl:getBackupPolicy'),
    setBackupPolicy: (p: { enabled: boolean; retention_count: number; path: string; capabilityToken: string }) => ipcRenderer.invoke('settingsControl:setBackupPolicy', p),
    getCanaryMode: () => ipcRenderer.invoke('settingsControl:getCanaryMode'),
    setCanaryMode: (mode: 'block' | 'warn', capabilityToken: string) => ipcRenderer.invoke('settingsControl:setCanaryMode', { mode, capabilityToken }),
    getCorpusQualityWeights: () => ipcRenderer.invoke('settingsControl:getCorpusQualityWeights'),
    setCorpusQualityWeights: (value: string, capabilityToken: string) => ipcRenderer.invoke('settingsControl:setCorpusQualityWeights', { value, capabilityToken }),
    getNodeCodeRule: () => ipcRenderer.invoke('settingsControl:getNodeCodeRule'),
    setNodeCodeRule: (value: string, capabilityToken: string) => ipcRenderer.invoke('settingsControl:setNodeCodeRule', { value, capabilityToken }),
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
    // V6.7 K1：某 op 在当前安全档位下是否仍需二次验证（前端据此决定弹不弹密码框）
    isStepUpRequired: (op: string) => ipcRenderer.invoke('auth:isStepUpRequired', op),
    // ── 向后兼容（已废弃，避免调用报错）─────────────────
    verifyPassword: (password: string) => ipcRenderer.invoke('auth:verifyPassword', password),
  },
  // V6.3 S4：生产范围授权（user_access_scopes，管理员专用）
  labVerifier: {
    manage: (input: { capabilityToken?: string; [key: string]: unknown }) => ipcRenderer.invoke('labVerifier:manage', input),
  },
  labCellReview: {
    listReceipts: (input: unknown) => ipcRenderer.invoke('labCellReview:listReceipts', input),
    verifyReceipt: (input: unknown) => ipcRenderer.invoke('labCellReview:verifyReceipt', input),
  },
  accessScope: {
    listDictionary: () => ipcRenderer.invoke('accessScope:listDictionary'),
    listForUser:    (userId: number) => ipcRenderer.invoke('accessScope:listForUser', userId),
    grant:          (p: unknown) => ipcRenderer.invoke('accessScope:grant', p),
    revoke:         (scopeId: number) => ipcRenderer.invoke('accessScope:revoke', scopeId),
  },
  // D1：业务职责授权（governance_acl_grants）。此前 grantAccess 零调用者，等于该层永久不可达。
  governance: {
    listDuties: (userId: number, cursor?: string | null) => ipcRenderer.invoke('governance:listDuties', userId, cursor),
    grantDuty:  (p: unknown) => ipcRenderer.invoke('governance:grantDuty', p),
    revokeDuty: (p: unknown) => ipcRenderer.invoke('governance:revokeDuty', p),
  },
  // P3-T1: 许可证管理命名空间
  license: {
    getStatus: () => ipcRenderer.invoke('auth:getLicenseStatus'),
    import: (licenseJson: string) => ipcRenderer.invoke('auth:importLicense', licenseJson),
    revoke: (token: string) => ipcRenderer.invoke('auth:revokeLicense', token),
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
    getOutstanding: (params?: { limit?: number; offset?: number; severity?: string; showMuted?: boolean; outstandingOnly?: boolean }) => ipcRenderer.invoke('attention:getOutstanding', params),
    setAck: (params: { findingKey: string; state: string; note?: string }) => ipcRenderer.invoke('attention:setAck', params),
    // B4：按筛选（可再按任务）在服务端单事务内批量确认，范围不由渲染层缓存决定。
    bulkAck: (params?: { severity?: string; showMuted?: boolean; taskId?: number }) => ipcRenderer.invoke('attention:bulkAck', params),
  },
  // E1/T1-4：渲染层能力查询接口。`window.api.moduleFlags.economics` 为 false 时
  // 经济片段一律不渲染（降级语义=该段不渲染，不是报错/黑屏/无提示遮罩）。
  moduleFlags: { economics: economicsModuleEnabled() },
  // E1/T1-2：经济命名空间唯一挂载点，随运行时总开关整体上下线。
  ...economicsApiNamespaces(),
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
    // V6.4 Q1：跨装置口径披露（读）与级别间字段映射（建议/确认/否决/人工指定，写需 token）。
    // 四个写通道在 IPC_POLICIES 里都声明了 scaleup.edit step-up，故必须透传 token——
    // 漏传就是 B1 那类"100% 失败却提示成功"的缺陷，preload-stepup-token-gate 会报红。
    crossScope: (runId: number) => ipcRenderer.invoke('scaleup:crossScope', runId),
    listFieldMappings: (params: unknown) => ipcRenderer.invoke('scaleup:listFieldMappings', params),
    suggestFieldMappings: (params: unknown, token?: string) => ipcRenderer.invoke('scaleup:suggestFieldMappings', params, token),
    confirmFieldMapping: (params: unknown, token?: string) => ipcRenderer.invoke('scaleup:confirmFieldMapping', params, token),
    rejectFieldMapping: (params: unknown, token?: string) => ipcRenderer.invoke('scaleup:rejectFieldMapping', params, token),
    setFieldMapping: (params: unknown, token?: string) => ipcRenderer.invoke('scaleup:setFieldMapping', params, token),
  },
  // V6.8 S4-2a：放大推演任务（建任务需 scaleup.edit 令牌；就绪判定与清单只读）。
  scaleupDeduction: {
    assess: (params: unknown) => ipcRenderer.invoke('scaleupDeduction:assess', params),
    create: (params: unknown, token?: string) => ipcRenderer.invoke('scaleupDeduction:create', params, token),
    list: (params: unknown) => ipcRenderer.invoke('scaleupDeduction:list', params),
    basisTasks: (params: unknown) => ipcRenderer.invoke('scaleupDeduction:basisTasks', params),
    report: (params: unknown) => ipcRenderer.invoke('scaleupDeduction:report', params),
    exportReport: (params: unknown) => ipcRenderer.invoke('scaleupDeduction:exportReport', params),
  },
  // G0：行业包导入导出（管理员；导入需 Capability Token op=pack.import）
  pack: {
    export:           (manifest?: unknown)                              => ipcRenderer.invoke('pack:export', manifest),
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
  // V6.4 A2：数据目录变更（change/resetToDefault 需 Capability Token op=datadir.change + admin，
  // 成功后主进程自动重启；getStatus/browse 只读，browse 仍要 admin 才弹系统目录对话框）
  dataLocation: {
    getStatus:      ()                                   => ipcRenderer.invoke('dataLocation:getStatus'),
    browse:         ()                                   => ipcRenderer.invoke('dataLocation:browse'),
    change:         (params: unknown, token?: string)    => ipcRenderer.invoke('dataLocation:change', params, token),
    resetToDefault: (token?: string)                     => ipcRenderer.invoke('dataLocation:resetToDefault', undefined, token),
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
    // V6.7 J38：registerCandidate 的 IPC 通道一直在，但**从没桥到渲染层**——
    // 于是「把训练收据注册成候选模型」这一步在界面上不存在，M6 的判据
    //（ml_model_registry 真的落行）在真实客户环境永远走不到。
    listTrainingReceipts: (input?: { processCode?: string; limit?: number }) => ipcRenderer.invoke('modelRegistry:listTrainingReceipts', input),
    registerCandidate: (trainingRunEvidenceId: number) => ipcRenderer.invoke('modelRegistry:registerCandidate', trainingRunEvidenceId),
    validate: (modelId: number) => ipcRenderer.invoke('modelRegistry:validate', modelId),
    approve: (modelId: number, note: string, token: string) => ipcRenderer.invoke('modelRegistry:approve', modelId, note, token),
    activate: (modelId: number, note: string, token: string) => ipcRenderer.invoke('modelRegistry:activate', modelId, note, token),
    generateCard: (modelId: number) => ipcRenderer.invoke('modelRegistry:generateCard', modelId),
  },
  modelQualification: {
    listLatest: (modelIds: number[]) => ipcRenderer.invoke('modelQualification:listLatest', { modelIds }),
    assess: (input: unknown) => ipcRenderer.invoke('modelQualification:assess', input),
    // V6.7 J40：门槛只能**先**声明再冻结——此前这张配置表全仓库只有 seed-factory 写过，
    // 真实客户环境里资格评估永远停在「缺少服务端冻结 ML readiness 配置」。
    freezeThresholds: (input: unknown) => ipcRenderer.invoke('modelQualification:freezeThresholds', input),
    // V6.7 J69：该模型声明的训练目标，供冻结表单预填 target_fields。
    declaredTargets: (modelId: number) => ipcRenderer.invoke('modelQualification:declaredTargets', { modelId }),
    // V6.7 J69：capability 可选，默认 model_qualification。
    activeThresholds: (modelId: number, capability?: string) =>
      ipcRenderer.invoke('modelQualification:activeThresholds', capability ? { modelId, capability } : { modelId }),
    // V6.7 J53：资格进度（每目标标签缺口 + 当前 OOD 率 vs 门槛）。
    readinessProgress: (modelId: number) => ipcRenderer.invoke('modelQualification:readinessProgress', { modelId }),
  },
  modelValidation: {
    record: (input: unknown) => ipcRenderer.invoke('modelValidation:record', input),
    list: (model_registry_id: number) => ipcRenderer.invoke('modelValidation:list', { model_registry_id }),
  },
  productionEvidence: {
    get: (id: string) => ipcRenderer.invoke('productionEvidence:get', { id }),
    listByTask: (task_id: number, limit?: number) => ipcRenderer.invoke('productionEvidence:listByTask', { task_id, limit }),
  },
  predictionObservation: {
    summaryForTask: (task_id: number) => ipcRenderer.invoke('predictionObservation:summaryForTask', { task_id }),
    // V6.7 J41：预测→实绩闭环的三条写读通道此前**没桥到渲染层**（V6.3 R2 把它们判成
    // backend_only 从 preload 摘掉了），于是 prediction_observations 恒为 0 行：
    // 预测留不下痕、实绩回填不了，模型资格的「每目标已核验标签」永远是 0。
    recordPrediction: (input: unknown) => ipcRenderer.invoke('predictionObservation:recordPrediction', input),
    recordActual: (input: unknown) => ipcRenderer.invoke('predictionObservation:recordActual', input),
    listByModel: (model_registry_id: number, limit?: number, purpose?: 'ANALYSIS' | 'SHADOW') => ipcRenderer.invoke('predictionObservation:listByModel', { model_registry_id, limit, purpose }),
    coverage: (model_registry_id: number, target_field_code?: string, purpose?: 'ANALYSIS' | 'SHADOW') => ipcRenderer.invoke('predictionObservation:coverage', { model_registry_id, target_field_code, purpose }),
  },
  recommendationEffectiveness: {
    upsert: (input: unknown) => ipcRenderer.invoke('recommendationEffectiveness:upsert', input),
    list: (task_id: number) => ipcRenderer.invoke('recommendationEffectiveness:list', { task_id }),
    prefillImported: (task_id: number) => ipcRenderer.invoke('recommendationEffectiveness:prefillImported', { task_id }),
  },
  // 配置修改记录（R14：变更集审核流程下线，只读）
  configChangeSet: {
    list: (limit?: number) => ipcRenderer.invoke('configChangeSet:list', limit == null ? undefined : { limit }),
    get: (id: string) => ipcRenderer.invoke('configChangeSet:get', { id }),
  },
  integrity: {
    getRepairMode: () => ipcRenderer.invoke('integrity:getRepairMode'),
    orphanReport: (maxRows?: number) => ipcRenderer.invoke('integrity:orphanReport', maxRows),
  },
  // V5.0 V5-9：离线协作包（collab:* 命名空间，导出/提交导入需 Capability Token op=collab.import，admin-only）
  collab: {
    export:       (opts: unknown, token?: string)                           => ipcRenderer.invoke('collab:export', opts, token),
    parse:        (filePath?: string, passphrase?: string)                  => ipcRenderer.invoke('collab:parse', filePath, passphrase),
    preview:      (filePath: string)                                        => ipcRenderer.invoke('collab:preview', filePath),
    commitImport: (filePath: string, resolutions?: unknown, token?: string) => ipcRenderer.invoke('collab:commitImport', filePath, resolutions, token),
    log:          ()                                                        => ipcRenderer.invoke('collab:log'),
  },
  // V6.0 A1：运行模式（DEMO/DEVELOPMENT/PRODUCTION）。getMode 只读免 token；
  // runtime.listProfiles/switchMode 已按 R2 backend-only 退役，仅保留主进程事实与专项兼容 handler。
  // A2 顶部状态条：启动时 getMode() 取初值，再用 onRuntimeModeChanged() 订阅切换事件即可。
  runtime: {
    getMode:      ()                                    => ipcRenderer.invoke('runtime:getMode'),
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
    // R30：质量例外处理。listEvents 只读；resolveEvents 需 admin + op=data.quality.event.resolve
    // 一次性令牌 + 处理说明必填（落审计明细，本表没有说明列）。
    listEvents:      (opts?: unknown)                                  => ipcRenderer.invoke('dataQuality:listEvents', opts),
    resolveEvents:   (eventIds: string[], note: string, token?: string) => ipcRenderer.invoke('dataQuality:resolveEvents', { eventIds, note, capabilityToken: token }),
  },
  // V6.0 C1：数据血缘（provenance:* 命名空间）。renderer 只保留 trace*/ofEntity 读取；
  // record* 三个 backend-only 写口已按 R2 退役 preload bridge，主进程 handler 保留兼容。
  provenance: {
    traceBack:             (lineageId: string, maxDepth?: number) => ipcRenderer.invoke('provenance:traceBack', { lineageId, maxDepth }),
    traceForward:          (lineageId: string, maxDepth?: number) => ipcRenderer.invoke('provenance:traceForward', { lineageId, maxDepth }),
    ofEntity:              (entityType: string, entityId: string) => ipcRenderer.invoke('provenance:ofEntity', { entityType, entityId }),
  },
  // O2：演示数据一键载入/清除（demo:* 命名空间，install/clear 需 Capability Token op=demo.manage + admin，status 只读免 token）
  demo: {
    status:  ()                => ipcRenderer.invoke('demo:status'),
    clear:   (token?: string)  => ipcRenderer.invoke('demo:clear', token),
  },
  // P0-B3：化验报告（LIMS）模板解析（写操作需 Capability Token op=historian.import）
  labReport: {
    pickFile:        ()                                                     => ipcRenderer.invoke('labReport:pickFile'),
    listTemplates:   ()                                                     => ipcRenderer.invoke('labReport:listTemplates'),
    upsertTemplate:  (params: unknown, token?: string)                      => ipcRenderer.invoke('labReport:upsertTemplate', { ...params as object, capabilityToken: token }),
    deleteTemplate:  (templateId: number, token?: string)                   => ipcRenderer.invoke('labReport:deleteTemplate', { template_id: templateId, capabilityToken: token }),
    applyAndPreview: (filePath: string, mapping: unknown, anchor?: unknown) => ipcRenderer.invoke('labReport:applyAndPreview', { file_path: filePath, mapping, anchor }),
    writeToTask:     (taskId: number, filePath: string, templateId: number, dataContract: unknown, token?: string) => ipcRenderer.invoke('labReport:writeToTask', { task_id: taskId, file_path: filePath, template_id: templateId, data_contract: dataContract, capabilityToken: token }),
    writeToHistorian:(filePath: string, templateId: number, dataContract: unknown, processCode: string, token?: string) => ipcRenderer.invoke('labReport:writeToHistorian', { file_path: filePath, template_id: templateId, data_contract: dataContract, process_code: processCode, capabilityToken: token }),
  },
  // V6.0 G2：结构化 LIMS 本地文件；导入写操作仍必须带 historian.import capability。
  limsImport: {
    pickFile: (input?: unknown) => ipcRenderer.invoke('limsImport:pickFile', input),
    listForAlignment: (input?: unknown) => ipcRenderer.invoke('limsImport:listForAlignment', input),
    // V6.8 S3-5：化验文件三步导入（预览 / 逐项确认 / 确认导入）。
    previewOperator: (input: unknown) => ipcRenderer.invoke('limsImport:previewOperator', input),
    confirmOperatorMappings: (input: unknown, capabilityToken: string) =>
      ipcRenderer.invoke('limsImport:confirmOperatorMappings', input, capabilityToken),
    importOperator: (input: unknown, capabilityToken: string) =>
      ipcRenderer.invoke('limsImport:importOperator', input, capabilityToken),
  },
  prop: {
    listCorrelations: ()                                                              => ipcRenderer.invoke('prop:listCorrelations'),
    upsertCorrelation:(params: unknown, token?: string)                               => ipcRenderer.invoke('prop:upsertCorrelation', params, token),
    deleteCorrelation:(id: number, token?: string)                                    => ipcRenderer.invoke('prop:deleteCorrelation', id, token),
  },
  // P0-B2：OCR 录入（读操作免 token；图像文件路径由 dialog.showOpenDialog 在渲染进程选取）
  ocr: {
    selectImage: () => ipcRenderer.invoke('ocr:selectImage'),
    extractFromImage: (imagePath: string, taskId: number) => ipcRenderer.invoke('ocr:extractFromImage', imagePath, taskId),
  },
  // P0-B5：LLM 文本抽取（读操作免 token；V6.8 S0-3 起只用本地模型，allowCloud=true 被服务端拒绝）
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
  onOutboundPreviewRequired: (callback: (payload: unknown) => void) => {
    ipcRenderer.removeAllListeners('model:outboundPreviewRequired');
    ipcRenderer.on('model:outboundPreviewRequired', (_event, payload) => callback(payload));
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
    getDisplayVersion: async () => {
      const result = await ipcRenderer.invoke('app:getDisplayVersion');
      return result?.ok ? result.data : undefined;
    },
  },

  // ── Phase 8 Stage 0：全局契约层（routing / outbound / corpus / knowledge / lineage）──
  // 注意：前端 UI 暂不使用，接口预留供 Stage 1-4 施工时调用。

  /** GD-3 路由策略管理 */
  routing: {
    getConfig:     ()                                      => ipcRenderer.invoke('routing:getConfig'),
    setConfig:     (patch: unknown, capabilityToken: string) => ipcRenderer.invoke('routing:setConfig', patch, capabilityToken),
    getModeStatus: ()                                      => ipcRenderer.invoke('routing:getModeStatus'),
  },

  // outbound:* 第二审批人通道已退役（V6.8 R12）：单机产品外发唯一人工确认是 onOutboundPreviewRequired 的逐请求完整预览。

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
    // V6.8 S5-1（R-C）：驾驶舱取数已撤，lineage:getModeStats 的 preload 出口退役；主进程 handler 保留（backend-only）。
  },

  /** Stage 1 · 8.2 本地模型健康检查（连通性 / 已加载模型 / 延迟） */
  local: {
    ping:             (providerId: string, endpointUrl: string) => ipcRenderer.invoke('local:ping', providerId, endpointUrl),
  },

  /** Stage 2 · 8.4/8.5 AI 编排器（路由决策 + provider 切换） */
  orchestrator: {
    getStatus:     ()                                    => ipcRenderer.invoke('orchestrator:getStatus'),
    preview:       (taskId: number, interactive?: boolean) => ipcRenderer.invoke('orchestrator:preview', taskId, interactive),
  },

  /** Stage 3 · 8.10 Few-Shot 范例银行 */
  fewShot: {
  },

  /** Stage 4 · 8.12 DPO 偏好采集（云端裁判） */
  dpo: {
    // V6.8 S5-3（R25/R-C）：决策页 DPO 评判按钮已撤，dpo:judgeAndStore 的 preload 出口退役；主进程 handler 与服务保留（backend-only）。
  },

  /** Stage 4 · 8.13 微调热插拔验证（GD-7） */
  finetune: {
    verifyHotswap:   (providerId: string)                        => ipcRenderer.invoke('finetune:verifyHotswap', providerId),
  },

  /** P1-3 黄金批次对照（最优历史任务的字段值对比参照） */
  goldenBatch: {
    list:     ()                                       => ipcRenderer.invoke('goldenBatch:list'),
    pin:      (taskId: number, label?: string)         => ipcRenderer.invoke('goldenBatch:pin', taskId, label),
    unpin:    (id: number)                             => ipcRenderer.invoke('goldenBatch:unpin', id),
  },
  /** P0-A4 工况事件实体（event:* 命名空间） */
  event: {
    list:   (params: unknown)                                      => ipcRenderer.invoke('event:list', params),
    create: (params: unknown, token?: string)                      => ipcRenderer.invoke('event:create', params, token),
    delete: (eventId: number, token?: string)                      => ipcRenderer.invoke('event:delete', eventId, token),
  },
  trace: {
    up:      (kind: string, code: string)                           => ipcRenderer.invoke('trace:up', kind, code),
    down:    (kind: string, code: string)                           => ipcRenderer.invoke('trace:down', kind, code),
    listCodes: (kind: string)                                       => ipcRenderer.invoke('trace:listBatchCodes', kind),
    seedAll: (token?: string)                                       => ipcRenderer.invoke('trace:seedAll', token),
  },
  sop: {
    list:       (processCode?: string)                              => ipcRenderer.invoke('sop:list', processCode),
    get:        (id: number)                                        => ipcRenderer.invoke('sop:get', id),
    generate:   (goldenTaskId: number, token?: string)              => ipcRenderer.invoke('sop:generate', goldenTaskId, token),
    issue:      (id: number, token?: string)                        => ipcRenderer.invoke('sop:issue', id, token),
    createRevision: (id: number, token?: string)                    => ipcRenderer.invoke('sop:createRevision', id, token),
    reportHtml: (id: number, lang?: string)                         => ipcRenderer.invoke('sop:reportHtml', id, lang),
  },
});
