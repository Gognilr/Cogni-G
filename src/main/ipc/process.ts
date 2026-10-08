import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { processRepository } from '../../repositories/process-repository';
import { dbReadWorkerService, resolveWorkerDatabasePath } from '../db-read-worker-service';
import { auditRepository } from '../../repositories/audit-repository';
import { settingsRepository } from '../../repositories/settings-repository';
import { getDatabase } from '../../main/database';
import { propLookupFromCorrelationsOnly } from '../../services/prop-correlation-service';
import { mlBridgeService } from '../../services/ml-bridge-service';
import { updateTaskValueWithManualLineage } from '../../services/task-value-evidence-service';
import { backfillTaskFromHistorian } from '../../services/task-historian-backfill-service';
import { assertTaskValuesWritable } from '../../shared/scaleup-deduction-exclusion';
import { z } from 'zod';
import { parseIpcInput } from '../ipc-policy';
import { ipcErr, ipcOk } from '../ipc-result';

export function registerProcessHandlers(ctx: IpcContext): void {

  const updateValueWithManualLineage = (
    table: 'task_raw_material_metric_values' | 'task_process_metric_values' | 'task_stage_result_values' | 'task_product_result_values',
    entityType: string,
    id: number,
    data: unknown,
    update: () => void,
  ): void => {
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('任务值更新必须是对象');
    updateTaskValueWithManualLineage(table, entityType, id, data as Record<string, unknown>, ctx.actor(), update);
  };

  // P0-#1 收口：按"子记录 id"（非 taskId）操作的 handler——反查其所属 task_id 做归属校验，
  // 防 operator 凭他人任务的子记录 id 改/删数据。table 为固定字面量（非用户输入），SQL 安全。
  // 子记录不存在/无 task_id 时放行（下游自然 no-op，不泄露存在性）。
  const assertOwnsSubRecord = (table: string, id: unknown): void => {
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) return;
    const row = getDatabase().prepare(`SELECT task_id FROM ${table} WHERE id = ?`).get(id) as { task_id?: number } | undefined;
    if (!row || row.task_id == null) return;
    ctx.assertTaskAccess(row.task_id);
  };

  // V6.8 RV2 补：「从历史库取时序」由服务端取样本、写值并挂血缘（连到样本所属导入回执的
  // FILE 血缘），不再由渲染层逐格调用手工改值接口——那会把历史库来源记成手工录入。
  ipcMain.handle('process:backfillFromHistorian', (_event, raw: unknown) => {
    const parsed = parseIpcInput(z.object({
      task_id: z.number().int().positive(),
      t0: z.string().trim().min(1).max(40),
      interval_mins: z.number().positive().max(7 * 24 * 60),
    }).strict(), raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.assertTaskAccess(parsed.data.task_id);
      return ipcOk(backfillTaskFromHistorian({
        taskId: parsed.data.task_id,
        t0Iso: parsed.data.t0,
        intervalMins: parsed.data.interval_mins,
        actor: ctx.actor(),
      }));
    } catch (error) {
      return ipcErr((error as { errorCode?: string }).errorCode || 'HISTORIAN_BACKFILL_FAILED', (error as Error).message);
    }
  });

  ipcMain.handle('process:saveRawMaterial', (_event, taskId: number, material: any) => {
    ctx.assertTaskAccess(taskId); // P0：operator 仅可写自己的任务数据
    return processRepository.saveTaskRawMaterial(taskId, material);
  });

  ipcMain.handle('process:saveRawMaterialMetrics', (_event, taskId: number, rawMaterialId: number, metrics: any[]) => {
    ctx.assertTaskAccess(taskId); // P0
    processRepository.saveTaskRawMaterialMetrics(taskId, rawMaterialId, metrics);
    return true;
  });

  ipcMain.handle('process:saveDeviceAreas', (_event, taskId: number, areas: any[]) => {
    ctx.assertTaskAccess(taskId); // P0
    processRepository.saveTaskDeviceAreas(taskId, areas);
    return true;
  });

  ipcMain.handle('process:saveProcessStages', (_event, taskId: number, deviceAreaId: number, stages: any[]) => {
    ctx.assertTaskAccess(taskId); // P0
    processRepository.saveTaskProcessStages(taskId, deviceAreaId, stages);
    return true;
  });

  ipcMain.handle('process:saveProcessUnits', (_event, taskId: number, stageId: number, units: any[]) => {
    ctx.assertTaskAccess(taskId); // P0
    processRepository.saveTaskProcessUnits(taskId, stageId, units);
    return true;
  });

  ipcMain.handle('process:saveMetricValues', (_event, taskId: number, stageId: number, unitId: number, metrics: any[]) => {
    ctx.assertPositiveInt(taskId, 'taskId');
    ctx.assertTaskAccess(taskId); // P0
    ctx.assertPositiveInt(stageId, 'stageId');
    ctx.assertPositiveInt(unitId, 'unitId');
    if (!Array.isArray(metrics)) throw new Error('metrics 必须是数组');
    processRepository.saveTaskProcessMetricValues(taskId, stageId, unitId, metrics);
    return true;
  });

  ipcMain.handle('process:saveStageResultValues', (_event, taskId: number, stageId: number, results: any[]) => {
    ctx.assertTaskAccess(taskId); // P0
    processRepository.saveTaskStageResultValues(taskId, stageId, results);
    return true;
  });

  ipcMain.handle('process:saveProductResultValues', (_event, taskId: number, products: any[]) => {
    ctx.assertTaskAccess(taskId); // P0
    processRepository.saveTaskProductResultValues(taskId, products);
    return true;
  });

  // 2026-07-19 清理：process:saveTaskDataAtomic 已删除（渲染层三年零调用，且语义劣于
  // process:importSubgraph 的幂等事务路径）。理由详见 process-repository.ts 同日注释。

  // Phase 5 clean-cut：四层模板 IPC handler 已删除
  // (process:listDeviceAreaTemplates / createDeviceAreaTemplate / list/createProcessStageTemplate /
  //  list/createProcessUnitTemplate / list/createMetricDefinition / list/createStageResultDefinition /
  //  list/create/delete/updateProductMetricDefinition / listAllProcessMetricDefinitions /
  //  update*Template / updateMetricDefinition / updateStageResultDefinition)
  // 对应 preload.ts 条目同步清理。

  // 标准字段模板库（standard_field_templates，未删，工艺图谱属性栏快速填充用）
  ipcMain.handle('process:listFieldTemplates', () => {
    return processRepository.listFieldTemplates();
  });

  // 字段保存后查询脱敏规则命中状态（供前端弹出命中提示；命中检查失败不阻塞主流程）
  ipcMain.handle('process:checkFieldDesensitization', (_event, params: {
    category?: string; field_code?: string; standard_field_type?: string | null; sensitivity_level?: string | null;
  }) => {
    try {
      const activeIdStr = settingsRepository.get('active_strategy_template_id');
      if (!activeIdStr || activeIdStr.trim() === '') {
        return { templateActive: false };
      }
      const templates = auditRepository.listStrategyTemplates() as Array<{ id: number; template_name: string }>;
      const tpl = templates.find(t => String(t.id) === String(activeIdStr));
      if (!tpl) return { templateActive: false };

      const fieldCode = params?.field_code ?? '';
      const category = params?.category ?? '';
      const rules = auditRepository.listDesensitizationRules() as Array<{
        rule_code: string; target_field_code: string; target_field_category: string; strategy_type: string; enabled?: boolean | number;
      }>;
      const matched = rules.find(r =>
        r.target_field_code === fieldCode &&
        (!r.target_field_category || !category || r.target_field_category === category)
      );
      return {
        templateActive: true,
        templateName: tpl.template_name,
        rule: matched ? { rule_code: matched.rule_code, strategy_type: matched.strategy_type } : null,
        matchLevel: matched ? '字段级精确匹配' : null,
      };
    } catch {
      return { templateActive: false };
    }
  });

  ipcMain.handle('process:saveEvent', (_event, taskId: number, event: any) => {
    ctx.assertTaskAccess(taskId); // P0
    return processRepository.saveProcessEvent(taskId, event);
  });

  ipcMain.handle('process:listEvents', (_event, taskId: number) => {
    ctx.assertTaskAccess(taskId); // P0
    return processRepository.listProcessEvents(taskId);
  });

  ipcMain.handle('process:deleteEvent', (_event, id: number) => {
    assertOwnsSubRecord('task_process_events', id); // P0-#1
    processRepository.deleteProcessEvent(id);
    return true;
  });

  ipcMain.handle('process:saveDataQualityFlag', (_event, taskId: number, flag: any) => {
    ctx.assertTaskAccess(taskId); // P0
    return processRepository.saveDataQualityFlag(taskId, flag);
  });

  ipcMain.handle('process:listDataQualityFlags', (_event, taskId: number) => {
    ctx.assertTaskAccess(taskId); // P0
    return processRepository.listDataQualityFlags(taskId);
  });

  ipcMain.handle('process:listLagConfigs', () => {
    return processRepository.listLagConfigs();
  });

  ipcMain.handle('process:saveLagConfig', (_event, config: any) => {
    return processRepository.saveLagConfig(config);
  });

  ipcMain.handle('process:updateLagConfig', (_event, id: number, data: any) => {
    processRepository.updateLagConfig(id, data);
    return true;
  });

  ipcMain.handle('process:deleteLagConfig', (_event, id: number) => {
    processRepository.deleteLagConfig(id);
    return true;
  });

  ipcMain.handle('process:getHistoricalParamStats', (_event, fieldCode: string) => {
    ctx.assertNonEmptyString(fieldCode, 'fieldCode');
    return dbReadWorkerService.getHistoricalParamStats(resolveWorkerDatabasePath(getDatabase()), fieldCode);
  });

  ipcMain.handle('process:deleteRawMaterialMetricValue', (_event, id: number) => {
    assertOwnsSubRecord('task_raw_material_metric_values', id); // P0-#1
    processRepository.deleteTaskRawMaterialMetricValue(id);
    return true;
  });

  ipcMain.handle('process:deleteProductResultValue', (_event, id: number) => {
    assertOwnsSubRecord('task_product_result_values', id); // P0-#1
    processRepository.deleteTaskProductResultValue(id);
    return true;
  });

  ipcMain.handle('process:deleteRawMaterial', (_event, id: number) => {
    assertOwnsSubRecord('task_raw_materials', id); // P0-#1
    processRepository.deleteTaskRawMaterial(id);
    return true;
  });

  ipcMain.handle('process:deleteDeviceArea', (_event, id: number) => {
    assertOwnsSubRecord('task_device_areas', id); // P0-#1
    processRepository.deleteTaskDeviceArea(id);
    return true;
  });

  // #14②：区级删除（原料 / 中间产物 / 产品质量）——按 taskId 清空对应区块数据
  ipcMain.handle('process:clearTaskSection', (_event, taskId: number, section: string) => {
    ctx.assertPositiveInt(taskId, 'taskId');
    ctx.assertTaskAccess(taskId); // P0：operator 仅可清自己的任务
    if (section !== 'raw' && section !== 'stage' && section !== 'product') {
      throw new Error(`未知区块: ${section}`);
    }
    processRepository.clearTaskSection(taskId, section);
    return true;
  });

  ipcMain.handle('process:updateRawMaterialMetricValue', (_event, id: number, data: any) => {
    assertOwnsSubRecord('task_raw_material_metric_values', id); // P0-#1
    updateValueWithManualLineage('task_raw_material_metric_values', 'task_raw_material_metric_value', id, data,
      () => processRepository.updateTaskRawMaterialMetricValue(id, data));
    return true;
  });

  ipcMain.handle('process:updateMetricValue', (_event, id: number, data: any) => {
    assertOwnsSubRecord('task_process_metric_values', id); // P0-#1
    updateValueWithManualLineage('task_process_metric_values', 'task_process_metric_value', id, data,
      () => processRepository.updateTaskProcessMetricValue(id, data));
    return true;
  });

  // ── 原料目录 IPC ──────────────────────────────────────────────────────────
  ipcMain.handle('process:listRawMaterialCatalog', (_event, onlyActive?: boolean) => {
    return processRepository.listRawMaterialCatalog(onlyActive);
  });

  ipcMain.handle('process:createRawMaterialCatalog', (_event, data: any) => {
    return processRepository.createRawMaterialCatalog(data);
  });

  ipcMain.handle('process:updateRawMaterialCatalog', (_event, id: number, data: any) => {
    processRepository.updateRawMaterialCatalog(id, data);
    return true;
  });

  ipcMain.handle('process:deleteRawMaterialCatalog', (_event, id: number) => {
    processRepository.deleteRawMaterialCatalog(id);
    return true;
  });

  // ── 原料目录指标定义 IPC ────────────────────────────────────────────────────
  ipcMain.handle('process:listCatalogMetrics', (_event, catalogId: number) => {
    return processRepository.listCatalogMetrics(catalogId);
  });

  ipcMain.handle('process:createCatalogMetric', (_event, data: any) => {
    return processRepository.createCatalogMetric(data);
  });

  ipcMain.handle('process:deleteCatalogMetric', (_event, id: number) => {
    processRepository.deleteCatalogMetric(id);
    return true;
  });

  // F10②：更新原料目录字段定义（启用/禁用等）
  ipcMain.handle('process:updateCatalogMetric', (_event, id: number, data: any) => {
    return processRepository.updateCatalogMetric(id, data);
  });

  ipcMain.handle('process:updateStageResultValue', (_event, id: number, data: any) => {
    assertOwnsSubRecord('task_stage_result_values', id); // P0-#1
    updateValueWithManualLineage('task_stage_result_values', 'task_stage_result_value', id, data,
      () => processRepository.updateTaskStageResultValue(id, data));
    return true;
  });

  ipcMain.handle('process:updateProductMetricValue', (_event, id: number, data: any) => {
    assertOwnsSubRecord('task_product_result_values', id); // P0-#1
    updateValueWithManualLineage('task_product_result_values', 'task_product_result_value', id, data,
      () => processRepository.updateTaskProductResultValue(id, data));
    return true;
  });

  // CogniGraph Builder Phase 4 — 图谱子图导入任务实例（原料接缝 §数据归位.5）
  // 把勾选的图谱节点按 node_type 分流，写入既有任务实例表（形状不变，仅来源从模板换成图谱）。
  // source → task_raw_materials + raw_material_metric_values
  // 设备节点 → task_device_areas / process_stages / process_units / process_metric_values
  // sample → task_stage_result_values（挂在同区同段的 stage 下）
  // sink → task_product_result_values
  ipcMain.handle('process:importSubgraph', (_event, taskId: number, nodeIds: string[]) => {
    ctx.assertPositiveInt(taskId, 'taskId');
    ctx.assertTaskAccess(taskId); // P0：operator 仅可向自己的任务导入子图
    if (!Array.isArray(nodeIds)) throw new Error('nodeIds 必须是数组');

    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { graphRepository } = require('../../repositories/graph-repository') as typeof import('../../repositories/graph-repository');
    const { getDatabase } = require('../../main/database') as typeof import('../../main/database');
    const db = getDatabase();
    assertTaskValuesWritable(db, taskId); // S4-2c：放大推演任务的值行只读（导入子图会在任务里补出一批空值行）

    // 设备分类按「排除法」：source/sink/sample 是特殊路由类型，其余一律视为工艺设备/操作单元。
    // 不再用硬编码白名单——行业包自定义的设备类型（如 furnace/coke-drum/fractionator）才不会被静默丢弃。
    const allNodes = graphRepository.listAllNodes();
    const selected = nodeIds.length > 0
      ? allNodes.filter(n => nodeIds.includes(n.node_id))
      : allNodes;
    if (selected.length === 0) return { success: false, error: '未选择任何节点' };

    // B4：1 任务 = 1 工艺。校验所选节点同属一个工艺——收集去重后的非空 process_code，
    // 若出现 2 个及以上不同工艺 → 阻断式报错（跨工艺子图禁止导入同一任务，杜绝串味）。
    // 全为 NULL（未分类）或仅 1 个工艺（可含 NULL 节点）允许，任务工艺落定为该工艺（或 NULL）。
    const distinctProcesses = Array.from(
      new Set(selected.map(n => n.process_code).filter((p): p is string => !!p))
    );
    if (distinctProcesses.length > 1) {
      return { success: false, error: `所选节点跨越多个工艺（${distinctProcesses.join('、')}），一个任务只能导入单一工艺的子图，请重新选择` };
    }
    const taskProcessCode: string | null = distinctProcesses.length === 1 ? distinctProcesses[0] : null;

    // 分类 + 分组
    type GNode = import('../../repositories/graph-repository').GraphNode;
    interface StageGroup { stage_code: string; devices: GNode[]; samples: GNode[] }
    interface AreaBucket { area_code: string; stages: Map<string, StageGroup> }
    const areaMap = new Map<string, AreaBucket>();
    const sources: GNode[] = [];
    const sinks: GNode[] = [];

    const getArea = (ac: string): AreaBucket => {
      let a = areaMap.get(ac);
      if (!a) { a = { area_code: ac, stages: new Map() }; areaMap.set(ac, a); }
      return a;
    };
    const getStage = (area: AreaBucket, sc: string): StageGroup => {
      let s = area.stages.get(sc);
      if (!s) { s = { stage_code: sc, devices: [], samples: [] }; area.stages.set(sc, s); }
      return s;
    };

    for (const n of selected) {
      if (n.node_type === 'source') { sources.push(n); continue; }
      if (n.node_type === 'sink') { sinks.push(n); continue; }
      const ac = n.parent_area_code || '装置区';
      const sc = n.parent_stage_code || '主工段';
      const stageGroup = getStage(getArea(ac), sc);
      if (n.node_type === 'sample') stageGroup.samples.push(n);
      else stageGroup.devices.push(n); // 非 source/sink/sample → 一律设备/操作单元
    }

    const counts = { areas: 0, stages: 0, units: 0, metrics: 0, raw_materials: 0, products: 0, stage_results: 0, skipped_nodes: 0 };

    // 防重复导入：预载本任务已存在的标识，相同节点/测点不再二次写入（幂等）。
    // 容器（area/stage）按 code 复用；设备按 unit_code、原料按 material_type_code、
    // 测点按全局唯一 field_code 去重（field_code 全局唯一是系统铁律）。
    const existingMatCodes = new Set<string>(
      (db.prepare('SELECT material_type_code AS c FROM task_raw_materials WHERE task_id = ?').all(taskId) as Array<{ c: string }>).map(r => r.c)
    );
    const existingUnitCodes = new Set<string>(
      (db.prepare('SELECT unit_code AS c FROM task_process_units WHERE task_id = ?').all(taskId) as Array<{ c: string }>).map(r => r.c)
    );
    const existingFieldCodes = new Set<string>();
    for (const sql of [
      'SELECT field_code AS c FROM task_process_metric_values WHERE task_id = ?',
      'SELECT result_code AS c FROM task_stage_result_values WHERE task_id = ?',
      'SELECT field_code AS c FROM task_raw_material_metric_values WHERE task_id = ?',
      'SELECT field_code AS c FROM task_product_result_values WHERE task_id = ?',
    ]) {
      for (const r of db.prepare(sql).all(taskId) as Array<{ c: string }>) if (r.c) existingFieldCodes.add(r.c);
    }
    const existingAreas = new Map<string, number>(); // area_code → areaId
    for (const r of db.prepare('SELECT id, area_code FROM task_device_areas WHERE task_id = ?').all(taskId) as Array<{ id: number; area_code: string }>) {
      existingAreas.set(r.area_code, r.id);
    }
    const existingStages = new Map<string, number>(); // `${areaId}:${stage_code}` → stageId
    for (const r of db.prepare('SELECT id, task_device_area_id, stage_code FROM task_process_stages WHERE task_id = ?').all(taskId) as Array<{ id: number; task_device_area_id: number; stage_code: string }>) {
      existingStages.set(r.task_device_area_id + ':' + r.stage_code, r.id);
    }

    // ⑦ 区域/工段代码 → 中文名称映射（来自图谱字典 cp_graph_area_defs / cp_graph_stage_defs）；
    // 找不到则回退用代码本身，保证零回归。修复"装置区域显示 FRAC 等编码而非名称"。
    const areaNameMap = new Map<string, string>();
    try {
      for (const r of db.prepare('SELECT area_code, area_name FROM cp_graph_area_defs').all() as Array<{ area_code: string; area_name: string }>) {
        if (r.area_code) areaNameMap.set(r.area_code, r.area_name || r.area_code);
      }
    } catch { /* 字典表缺失时静默回退 */ }
    const stageNameMap = new Map<string, string>();
    try {
      for (const r of db.prepare('SELECT stage_code, stage_name FROM cp_graph_stage_defs').all() as Array<{ stage_code: string; stage_name: string }>) {
        if (r.stage_code) stageNameMap.set(r.stage_code, r.stage_name || r.stage_code);
      }
    } catch { /* 字典表缺失时静默回退 */ }

    db.transaction(() => {
      // B4：落定任务所属工艺（供领域提示词块 / CBR / Few-Shot 按工艺隔离）。
      db.prepare('UPDATE analysis_tasks SET process_code = ? WHERE id = ?').run(taskProcessCode, taskId);

      // ── 设备 + sample 节点：area → stage → unit/result ──────────────
      for (const [, area] of areaMap) {
        // 复用已存在的区域容器，避免重复导入产生重复区域
        let areaId = existingAreas.get(area.area_code);
        if (areaId == null) {
          const areaName = areaNameMap.get(area.area_code) || area.area_code;
          const areaRow = db.prepare(
            'INSERT INTO task_device_areas (task_id, area_code, area_name, area_index, constraint_summary, expert_note) VALUES (?, ?, ?, ?, ?, ?)'
          ).run(taskId, area.area_code, areaName, existingAreas.size, null, null);
          areaId = areaRow.lastInsertRowid as number;
          existingAreas.set(area.area_code, areaId);
          counts.areas++;
        }

        for (const [, stage] of area.stages) {
          // 复用已存在的工段容器
          const stageKey = areaId + ':' + stage.stage_code;
          let stageId = existingStages.get(stageKey);
          if (stageId == null) {
            const stageName = stageNameMap.get(stage.stage_code) || stage.stage_code;
            const stageRow = db.prepare(
              'INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index, stage_goal, stage_constraint, stage_note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
            ).run(taskId, areaId, stage.stage_code, stageName, existingStages.size, null, null, null);
            stageId = stageRow.lastInsertRowid as number;
            existingStages.set(stageKey, stageId);
            counts.stages++;
          }

          // 设备节点 → process_units + metric_values（unit_code 已存在则整节点跳过）
          for (const n of stage.devices) {
            const unitCode = n.node_code || n.node_id.slice(-8);
            if (existingUnitCodes.has(unitCode)) { counts.skipped_nodes++; continue; }
            const unitRow = db.prepare(
              'INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index, is_key_unit, constraint_summary) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
            ).run(taskId, stageId, unitCode, n.display_name, n.node_type, counts.units, 0, null);
            const unitId = unitRow.lastInsertRowid as number;
            existingUnitCodes.add(unitCode);
            counts.units++;

            const nodeMetrics = graphRepository.listNodeMetrics(n.node_id);
            for (const m of nodeMetrics) {
              if (existingFieldCodes.has(m.field_code)) continue;
              db.prepare(
                'INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, unit, is_external_send, setpoint_value, actual_value, average_value, max_value, min_value, fluctuation_value, expert_comment) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
              ).run(taskId, stageId, unitId, m.field_code, m.field_name, m.unit ?? null, m.is_external_send, null, null, null, null, null, null, null);
              existingFieldCodes.add(m.field_code);
              counts.metrics++;
            }
          }

          // sample 节点 → stage_result_values（按 field_code 去重；全部已存在则计为跳过）
          for (const n of stage.samples) {
            const nodeMetrics = graphRepository.listNodeMetrics(n.node_id);
            let added = 0;
            for (const m of nodeMetrics) {
              if (existingFieldCodes.has(m.field_code)) continue;
              db.prepare(
                'INSERT INTO task_stage_result_values (task_id, task_process_stage_id, result_code, result_name, current_value_number, current_value_text, target_value_number, target_value_text, deviation_value, conclusion_flag, unit) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
              ).run(taskId, stageId, m.field_code, m.field_name, null, null, null, null, null, null, m.unit ?? null);
              existingFieldCodes.add(m.field_code);
              counts.stage_results++;
              added++;
            }
            if (added === 0 && nodeMetrics.length > 0) counts.skipped_nodes++;
          }
        }
      }

      // ── source 节点 → raw_materials + raw_material_metric_values（material_type_code 已存在则跳过）──
      for (const n of sources) {
        const matCode = n.node_code || n.node_id.slice(-8);
        if (existingMatCodes.has(matCode)) { counts.skipped_nodes++; continue; }
        const matRow = db.prepare(
          'INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name, material_batch_code, supplier_code, source_note, is_replaceable, procurement_constraint, raw_note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
        ).run(taskId, matCode, n.display_name, null, null, null, 1, null, null);
        const matId = matRow.lastInsertRowid as number;
        existingMatCodes.add(matCode);
        counts.raw_materials++;

        const nodeMetrics = graphRepository.listNodeMetrics(n.node_id);
        for (const m of nodeMetrics) {
          if (existingFieldCodes.has(m.field_code)) continue;
          db.prepare(
            'INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number, value_text, unit, is_external_send, expert_comment) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
          ).run(taskId, matId, m.field_code, m.field_name, null, null, m.unit ?? null, m.is_external_send, null);
          existingFieldCodes.add(m.field_code);
          counts.metrics++;
        }
      }

      // ── sink 节点 → product_result_values（按 field_code 去重；全部已存在则计为跳过）──
      for (const n of sinks) {
        const nodeMetrics = graphRepository.listNodeMetrics(n.node_id);
        let added = 0;
        for (const m of nodeMetrics) {
          if (existingFieldCodes.has(m.field_code)) continue;
          db.prepare(
            'INSERT INTO task_product_result_values (task_id, field_code, field_name, current_value_number, target_value_number, actual_value_number, current_value_text, target_value_text, actual_value_text, deviation_value, grade_result, conclusion_flag, unit) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
          ).run(taskId, m.field_code, m.field_name, null, null, null, null, null, null, null, null, null, m.unit ?? null);
          existingFieldCodes.add(m.field_code);
          counts.products++;
          added++;
        }
        if (added === 0 && nodeMetrics.length > 0) counts.skipped_nodes++;
      }
    })();

    return { success: true, counts };
  });

  // P6-9：MAD 罕见值拦截 + 数字换位检测（只提示不阻断）
  ipcMain.handle('process:valueSanityCheck', async (_event, params: { field_code: string; value: number }) => {
    const { field_code, value } = params || {};
    if (!field_code || typeof value !== 'number' || !isFinite(value)) {
      return { ok: false, error: 'INVALID_PARAMS' };
    }
    try {
      const sanityResult = processRepository.valueSanityCheck(field_code, value);

      // G6：相态合理性检查（phase_hint='liquid' 且 T > Tsat → 警告）
      const phaseWarning = await (async () => {
        try {
          const db = getDatabase();
          const fd = db.prepare(
            `SELECT fluid, phase_hint, standard_field_type FROM field_dictionary WHERE field_code = ? LIMIT 1`
          ).get(field_code) as { fluid?: string; phase_hint?: string; standard_field_type?: string } | undefined;

          if (!fd || fd.phase_hint !== 'liquid' || !fd.fluid) return null;

          // 确认是温度字段（standard_field_type 含 'temp' 或 'temperature'）
          const sft = (fd.standard_field_type || '').toLowerCase();
          if (!sft.includes('temp')) return null;

          // 找同节点绑定的压力字段值（最近任务数据，仅用于估算）
          // 简化：先尝试从 field_dictionary 找同流体压力字段的安全区间中点作为 P
          const pressureField = db.prepare(
            `SELECT fd2.field_code, fd2.safe_range_min, fd2.safe_range_max
             FROM field_dictionary fd1
             JOIN cp_graph_node_metrics m1 ON m1.field_code = fd1.field_code
             JOIN cp_graph_node_metrics m2 ON m2.node_id = m1.node_id AND m2.field_code != fd1.field_code
             JOIN field_dictionary fd2 ON fd2.field_code = m2.field_code
             WHERE fd1.field_code = ?
               AND fd2.fluid = ?
               AND (fd2.standard_field_type LIKE '%pressure%' OR fd2.standard_field_type LIKE '%press%')
             LIMIT 1`
          ).get(field_code, fd.fluid) as { field_code: string; safe_range_min?: number; safe_range_max?: number } | undefined;

          // 估算压力：同节点压力字段安全区间中点，否则默认 0.1 MPa（大气压）
          let P_MPa = 0.1;
          if (pressureField?.safe_range_min != null && pressureField?.safe_range_max != null) {
            P_MPa = (pressureField.safe_range_min + pressureField.safe_range_max) / 2;
          }

          // 查饱和温度
          let tsat: number | null | undefined;
          const mlResult = await mlBridgeService.propLookup(fd.fluid, value, P_MPa).catch(() => null);
          if (mlResult && mlResult.ok && mlResult.source !== 'none' && mlResult.tsat != null) {
            tsat = mlResult.tsat;
          } else {
            const corrResult = propLookupFromCorrelationsOnly(fd.fluid, value, P_MPa);
            tsat = corrResult.tsat;
          }

          if (tsat == null || !isFinite(tsat)) return null;
          if (value > tsat) {
            return {
              result: 'phase_implausible',
              tsat,
              message: `当前温度 ${value.toFixed(1)}°C 超过饱和温度 ${tsat.toFixed(1)}°C，请检查相态设定（流体：${fd.fluid}）`,
            };
          }
          return null;
        } catch {
          return null; // 物性查询失败不阻断
        }
      })();

      return { ok: true, data: { ...sanityResult, phaseWarning } };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  });
}
