import { ipcMain } from 'electron';
import { createHash } from 'crypto';
import { productionBatchAccessService } from '../../services/production-batch-access-service';
import { auditRepository } from '../../repositories/audit-repository';
import type { DataQualityFlag } from '../../shared/types';
import { assertPositiveInt, IpcContext } from '../ipc-context';
import { processRepository } from '../../repositories/process-repository';
import { dbReadWorkerService, resolveWorkerDatabasePath } from '../db-read-worker-service';
import { getDatabase } from '../../main/database';
import { propLookupFromCorrelationsOnly } from '../../services/prop-correlation-service';
import { mlBridgeService } from '../../services/ml-bridge-service';
import { updateTaskValueWithManualLineage } from '../../services/task-value-evidence-service';
import { backfillTaskFromHistorian } from '../../services/task-historian-backfill-service';
import { assertTaskValuesWritable } from '../../shared/scaleup-deduction-exclusion';
import { z } from 'zod';
import { parseIpcInput } from '../ipc-policy';
import { ipcErr, ipcOk } from '../ipc-result';
import { EntityAccessError } from '../../shared/entity-access-error';

type TaskSubRecordTable = 'task_raw_materials' | 'task_device_areas' |
  'task_raw_material_metric_values' | 'task_process_metric_values' |
  'task_stage_result_values' | 'task_product_result_values';

function assertTaskRecordId(id: unknown, name: string): asserts id is number {
  if (!Number.isSafeInteger(id) || Number(id) <= 0) {
    throw Object.assign(new Error(`${name} 必须是正整数`), { errorCode: 'INVALID_PARAM' });
  }
  assertPositiveInt(id, name);
}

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

  // S02：父任务归属由主进程反查。创建明细时，请求的任务必须与库内父记录一致。
  const assertOwnsSubRecord = (
    table: TaskSubRecordTable, id: unknown, action: 'write' | 'delete', expectedTaskId?: number,
  ): void => {
    assertTaskRecordId(id, 'id');
    ctx.requireAuth();
    const row = getDatabase().prepare(`SELECT task_id FROM ${table} WHERE id = ?`).get(id) as { task_id: number } | undefined;
    if (!row || !Number.isSafeInteger(row.task_id) || row.task_id <= 0
      || (expectedTaskId !== undefined && row.task_id !== expectedTaskId)) {
      throw new EntityAccessError('ENTITY_NOT_FOUND', '目标记录不存在');
    }
    ctx.assertEntityAccess('task', row.task_id, action);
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
    assertTaskRecordId(taskId, 'taskId');
    ctx.assertEntityAccess('task', taskId, 'write');
    return processRepository.saveTaskRawMaterial(taskId, material);
  });

  ipcMain.handle('process:saveRawMaterialMetrics', (_event, taskId: number, rawMaterialId: number, metrics: any[]) => {
    assertTaskRecordId(taskId, 'taskId');
    assertOwnsSubRecord('task_raw_materials', rawMaterialId, 'write', taskId);
    processRepository.saveTaskRawMaterialMetrics(taskId, rawMaterialId, metrics);
    return true;
  });












  // Only a correction of this user's own new manual flag. No historical or source-less
  // row is made removable by matching a field name or by a renderer-supplied flag.
  type FlagSession = ReturnType<IpcContext['currentUser']>;
  const manualFlags = new WeakMap<FlagSession, Map<number, { database: ReturnType<typeof getDatabase>; fingerprint: string }>>();
  const flagSchema = z.object({
    field_code: z.string().min(1).max(200).refine(code => code.trim() === code),
    quality_type: z.enum(['sensor_drift','missing','outlier','calibration_error','other']),
    quality_note: z.string().max(2000).nullable().optional(),
    affected_duration_minutes: z.number().finite().nonnegative().nullable().optional(),
  }).strict();

  function assertFlagAccess(taskId: number, action: 'read' | 'write' | 'delete') {
    assertTaskRecordId(taskId, 'taskId');
    ctx.requireAuth();
    const user = ctx.currentUser();
    const db = getDatabase();
    if (!db.prepare("SELECT 1 FROM users WHERE id=? AND role=? AND username=? AND is_active=1 AND account_kind='human'")
      .get(user.id, user.role, user.username)) throw new Error('当前账号不可用');
    ctx.assertEntityAccess('task', taskId, action);
    if (action !== 'read') {
      assertTaskValuesWritable(db, taskId);
      if (!db.prepare("SELECT 1 FROM analysis_tasks WHERE id=? AND pack_id IS NULL AND COALESCE(task_source,'') <> 'system_demo_seed' " +
        "AND data_origin IN ('LEGACY_EXISTING','REAL_PRODUCTION','IMPORTED','TEST_MANUAL')").get(taskId)) {
        throw new Error('此任务不支持修改人工标记');
      }
    }
    return user;
  }

  const fingerprint = (row: DataQualityFlag) => createHash('sha256').update(JSON.stringify([
    row.task_id, row.id, row.field_code, row.quality_type, row.quality_note, row.affected_duration_minutes,
  ])).digest('hex');
  function canRemoveFlag(user: FlagSession, row: DataQualityFlag) {
    const entry = manualFlags.get(user)?.get(row.id);
    return !!entry && entry.database === getDatabase() && entry.fingerprint === fingerprint(row) &&
      processRepository.hasQualityFlagField(row.task_id, row.field_code);
  }
  function auditFlag(action_code: string, row: DataQualityFlag) {
    const actor = ctx.actor();
    auditRepository.writeAuditLog({
      action_code, action_target_type: 'task_data_quality_flag', action_target_id: row.id,
      operator_name: actor.name, detail_json: JSON.stringify({
        actor_id: actor.userId, task_id: row.task_id, flag_id: row.id, digest: fingerprint(row),
      }),
    }, getDatabase());
  }

  ipcMain.handle('process:saveDataQualityFlag', (_event, taskId: number, raw: unknown) => {
    const parsed = parseIpcInput(flagSchema, raw);
    if (!parsed.ok) return parsed.result;
    const { user, row } = getDatabase().transaction(() => {
      const user = assertFlagAccess(taskId, 'write');
      if (!processRepository.hasQualityFlagField(taskId, parsed.data.field_code)) {
        throw new Error('该字段不属于当前任务');
      }
      const row = processRepository.saveDataQualityFlag(taskId, parsed.data);
      auditFlag('TASK_MANUAL_FLAG_ADDED', row);
      return { user, row };
    }).immediate();
    const owned = manualFlags.get(user) ?? new Map<number, { database: ReturnType<typeof getDatabase>; fingerprint: string }>();
    if (owned.size >= 512) owned.delete(owned.keys().next().value!);
    owned.set(row.id, { database: getDatabase(), fingerprint: fingerprint(row) });
    manualFlags.set(user, owned);
    return row;
  });

  ipcMain.handle('process:listDataQualityFlags', (_event, taskId: number) => {
    const user = assertFlagAccess(taskId, 'read');
    let editable = false;
    try { assertFlagAccess(taskId, 'delete'); editable = true; } catch { /* read-only */ }
    return processRepository.listDataQualityFlags(taskId)
      .map(row => ({ ...row, can_remove: editable && canRemoveFlag(user, row) }));
  });

  ipcMain.handle('process:deleteDataQualityFlag', (_event, raw: unknown) => {
    const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
    const parsed = parseIpcInput(z.object({ task_id: id, flag_id: id }).strict(), raw);
    if (!parsed.ok) return parsed.result;
    const { task_id, flag_id } = parsed.data;
    try {
      const owner = getDatabase().transaction(() => {
        const user = assertFlagAccess(task_id, 'delete');
        const row = getDatabase().prepare('SELECT * FROM task_data_quality_flags WHERE id=? AND task_id=?')
          .get(flag_id, task_id) as DataQualityFlag | undefined;
        if (!row || !canRemoveFlag(user, row)) throw new Error('标记不可撤销');
        processRepository.removeManualFlag(task_id, flag_id);
        auditFlag('TASK_MANUAL_FLAG_RETRACTED', row);
        return user;
      }).immediate();
      manualFlags.get(owner)?.delete(flag_id);
      return ipcOk({ task_id, flag_id, deleted: true });
    } catch {
      return ipcErr('QUALITY_FLAG_NOT_RETRACTED', '未撤销标记。请核对任务、标记和当前权限后重试。');
    }
  });

  ipcMain.handle('process:getHistoricalParamStats', (_event, fieldCode: string) => {
    ctx.assertNonEmptyString(fieldCode, 'fieldCode');
    return dbReadWorkerService.getHistoricalParamStats(resolveWorkerDatabasePath(getDatabase()), fieldCode);
  });

  ipcMain.handle('process:deleteRawMaterialMetricValue', (_event, id: number) => {
    assertOwnsSubRecord('task_raw_material_metric_values', id, 'delete');
    processRepository.deleteTaskRawMaterialMetricValue(id);
    return true;
  });

  ipcMain.handle('process:deleteProductResultValue', (_event, id: number) => {
    assertOwnsSubRecord('task_product_result_values', id, 'delete');
    processRepository.deleteTaskProductResultValue(id);
    return true;
  });

  ipcMain.handle('process:deleteRawMaterial', (_event, id: number) => {
    assertOwnsSubRecord('task_raw_materials', id, 'delete');
    processRepository.deleteTaskRawMaterial(id);
    return true;
  });

  ipcMain.handle('process:deleteDeviceArea', (_event, id: number) => {
    assertOwnsSubRecord('task_device_areas', id, 'delete');
    processRepository.deleteTaskDeviceArea(id);
    return true;
  });

  // #14②：区级删除（原料 / 中间产物 / 产品质量）——按 taskId 清空对应区块数据
  ipcMain.handle('process:clearTaskSection', (_event, taskId: number, section: string) => {
    assertTaskRecordId(taskId, 'taskId');
    ctx.assertEntityAccess('task', taskId, 'delete');
    if (section !== 'raw' && section !== 'stage' && section !== 'product') {
      throw new Error(`未知区块: ${section}`);
    }
    processRepository.clearTaskSection(taskId, section);
    return true;
  });

  ipcMain.handle('process:updateRawMaterialMetricValue', (_event, id: number, data: any) => {
    assertOwnsSubRecord('task_raw_material_metric_values', id, 'write');
    updateValueWithManualLineage('task_raw_material_metric_values', 'task_raw_material_metric_value', id, data,
      () => processRepository.updateTaskRawMaterialMetricValue(id, data));
    return true;
  });

  ipcMain.handle('process:updateMetricValue', (_event, id: number, data: any) => {
    assertOwnsSubRecord('task_process_metric_values', id, 'write');
    updateValueWithManualLineage('task_process_metric_values', 'task_process_metric_value', id, data,
      () => processRepository.updateTaskProcessMetricValue(id, data));
    return true;
  });

  // ── 原料目录 IPC ──────────────────────────────────────────────────────────
  ipcMain.handle('process:listRawMaterialCatalog', (_event, onlyActive?: boolean) => {
    return processRepository.listRawMaterialCatalog(onlyActive);
  });

  ipcMain.handle('process:createRawMaterialCatalog', (_event, data: any) => {
    ctx.requireAdmin(); // Q-186：原料目录是全局字典，写入须管理员
    return processRepository.createRawMaterialCatalog(data);
  });

  ipcMain.handle('process:updateRawMaterialCatalog', (_event, id: number, data: any) => {
    ctx.requireAdmin();
    processRepository.updateRawMaterialCatalog(id, data);
    return true;
  });

  ipcMain.handle('process:deleteRawMaterialCatalog', (_event, id: number) => {
    ctx.requireAdmin();
    processRepository.deleteRawMaterialCatalog(id);
    return true;
  });

  // ── 原料目录指标定义 IPC ────────────────────────────────────────────────────
  ipcMain.handle('process:listCatalogMetrics', (_event, catalogId: number) => {
    return processRepository.listCatalogMetrics(catalogId);
  });

  ipcMain.handle('process:createCatalogMetric', (_event, data: any) => {
    ctx.requireAdmin();
    return processRepository.createCatalogMetric(data);
  });

  ipcMain.handle('process:deleteCatalogMetric', (_event, id: number) => {
    ctx.requireAdmin();
    processRepository.deleteCatalogMetric(id);
    return true;
  });


  ipcMain.handle('process:updateStageResultValue', (_event, id: number, data: any) => {
    assertOwnsSubRecord('task_stage_result_values', id, 'write');
    updateValueWithManualLineage('task_stage_result_values', 'task_stage_result_value', id, data,
      () => processRepository.updateTaskStageResultValue(id, data));
    return true;
  });

  ipcMain.handle('process:updateProductMetricValue', (_event, id: number, data: any) => {
    assertOwnsSubRecord('task_product_result_values', id, 'write');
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
    if (nodeIds.length && (selected.length !== nodeIds.length || new Set(nodeIds).size !== nodeIds.length)) {
      return { success: false, error: '所选节点已变更或重复，请刷新后重新选择' };
    }

    // B4：1 任务 = 1 工艺。校验所选节点同属一个工艺——收集去重后的非空 process_code，
    // 若出现 2 个及以上不同工艺 → 阻断式报错（跨工艺子图禁止导入同一任务，杜绝串味）。
    // 可混合未分类节点；仅未分类时不改变任务的已有工艺。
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

    return db.transaction(() => {
      // B4/Q191：在插入明细的同一事务内检查已有工艺。允许首次绑定、
      // 同工艺追加和未分类节点；不能擦除原工艺，或替有周期/批次但
      // 原工艺缺失的旧任务猜归属。即使所有明细已存在也须检查。
      assertTaskValuesWritable(db, taskId);
      // A visible node or writable task is not a grant to import from its process.
      // Scope checks trim codes. Reject non-canonical IDs instead of authorizing a
      // different key than the one about to be written. Null stays unclassified.
      if (taskProcessCode !== null) {
        if (typeof taskProcessCode !== 'string' || taskProcessCode.trim() !== taskProcessCode) {
          throw new EntityAccessError('ENTITY_ACCESS_DENIED', '无法核实所选工艺范围，请刷新后重试');
        }
        productionBatchAccessService.assertProcessScope(ctx.currentUser(), taskProcessCode);
      }
      const bound = db.prepare(`UPDATE analysis_tasks SET process_code = COALESCE(?, process_code)
        WHERE id = ? AND (? IS NULL OR process_code = ? OR
          ((process_code IS NULL OR process_code = '') AND cycle_id IS NULL AND production_batch_id IS NULL))`)
        .run(taskProcessCode, taskId, taskProcessCode, taskProcessCode);
      if (bound.changes !== 1) return { success: false, error: '所选工艺与任务原有绑定不符，请核对任务工艺后重新选择' };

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
      return { success: true, counts };
    }).immediate();
  });

  // Q137: an editor check is about a specific actual cell, never the global field pool.
  const sanityRequest=z.object({
    task_id:z.number().int().positive().safe(), row_id:z.number().int().positive().safe(),
    field_code:z.string().min(1).max(256).refine(v=>v===v.trim()),
    unit:z.string().min(1).max(128).refine(v=>v===v.trim()), value:z.number().finite(),
  }).strict();
  type ActualScope = NonNullable<ReturnType<typeof processRepository.taskActualScope>>;
  function phaseReference(scope:ActualScope) {
    const db=getDatabase();
    const fd=db.prepare(`SELECT fluid,phase_hint,standard_field_type,unit,process_code
      FROM field_dictionary WHERE field_code=?`).get(scope.field) as {
        fluid?:string; phase_hint?:string; standard_field_type?:string; unit?:string; process_code?:string;
      } | undefined;
    if (!fd || fd.process_code!==scope.process || fd.unit!==scope.unit) return null;
    if (fd.phase_hint!=='liquid') return false;
    if (!fd.standard_field_type) return null;
    if (!fd.standard_field_type.toLowerCase().includes('temp')) return false;
    if (!fd.fluid || !['°C','℃'].includes(scope.unit)) return null;
    // The existing estimate is only meaningful for one matching same-node MPa
    // reference. Never substitute a pressure from another process or a default.
    const refs=db.prepare(`SELECT b.field_code,b.unit,b.safe_range_min AS lo,b.safe_range_max AS hi
      FROM cp_graph_nodes n JOIN cp_graph_node_metrics m ON m.node_id=n.node_id
      JOIN cp_graph_node_metrics p ON p.node_id=n.node_id AND p.field_code<>m.field_code
      JOIN field_dictionary b ON b.field_code=p.field_code AND b.process_code=n.process_code
      WHERE m.field_code=? AND n.process_code=? AND n.parent_area_code=? AND n.parent_stage_code=?
        AND n.is_active=1 AND n.node_code=? AND b.fluid=? AND b.standard_field_type LIKE '%press%'
      LIMIT 2`).all(scope.field,scope.process,scope.area,scope.stage,scope.equipment,fd.fluid) as
      Array<{field_code:string;unit:string;lo:number;hi:number}>;
    const r=refs[0];
    if (refs.length!==1 || r.unit!=='MPa' || !Number.isFinite(r.lo) || !Number.isFinite(r.hi) ||
        r.lo<=0 || r.lo>r.hi) return null;
    return {fluid:fd.fluid,field:r.field_code,lo:r.lo,hi:r.hi,pressure:r.lo+(r.hi-r.lo)/2};
  }
  async function checkPhase(scope:ActualScope,value:number,authorize:()=>ActualScope|null) {
    const unavailable={phaseWarning:null,phaseState:'unavailable'};
    try {
      const ref=phaseReference(scope);
      if (ref===false) return {phaseWarning:null,phaseState:'not_applicable'};
      if (!ref) return unavailable;
      const sample=await mlBridgeService.propLookup(ref.fluid,value,ref.pressure).catch(()=>null);
      const checked=authorize();
      if (!checked || JSON.stringify(checked)!==JSON.stringify(scope) ||
          JSON.stringify(phaseReference(checked))!==JSON.stringify(ref)) return unavailable;
      const tsat=sample?.ok===true && !!sample.source && sample.source!=='none' && Number.isFinite(sample.tsat)
        ? sample.tsat : propLookupFromCorrelationsOnly(ref.fluid,value,ref.pressure).tsat;
      if (typeof tsat!=='number' || !Number.isFinite(tsat)) return unavailable;
      if (value<=tsat) return {phaseWarning:null,phaseState:'checked'};
      return {phaseState:'warning',phaseWarning:{result:'phase_implausible',tsat,
        message:`当前温度 ${value.toFixed(1)}°C 超过估算饱和温度 ${tsat.toFixed(1)}°C，请按实际工况复核`}};
    } catch { return unavailable; }
  }

  ipcMain.handle('process:valueSanityCheck', async (_event, raw:unknown) => {
    const parsed=sanityRequest.safeParse(raw);
    if (!parsed.success) return {ok:false,error:'INVALID_PARAMS'};
    const scope=parsed.data;
    const {task_id,row_id,field_code,unit,value}=scope;
    try {
      ctx.requireAuth();
      const user=ctx.currentUser();
      const db=getDatabase();
      function authorize() {
        if (ctx.currentUser()!==user || getDatabase()!==db || !Number.isSafeInteger(user.id) || user.id<=0 ||
            !db.prepare("SELECT 1 FROM users WHERE id=? AND role=? AND username=? AND is_active=1 AND account_kind='human'")
              .get(user.id,user.role,user.username)) throw new Error('UNAVAILABLE');
        ctx.assertEntityAccess('task',task_id,'read');
        return processRepository.taskActualScope(task_id,row_id,field_code,unit);
      }
      const initial=authorize();
      if (!initial) return {ok:true,data:{scope,level:'not_evaluated',reason:'SCOPE_UNAVAILABLE',detail:null,
        phaseState:'unavailable',phaseWarning:null}};
      const phase=await checkPhase(initial,value,authorize);
      return db.transaction(()=>{
        const current=authorize();
        if (!current || JSON.stringify(initial)!==JSON.stringify(current)) return {ok:false,error:'SCOPE_CHANGED'};
        // Fetch no historical measurements until the last authorization check.
        const result=processRepository.taskActualSanity(current,user.id,value);
        return {ok:true,data:{scope,...result,...phase}};
      })();
    } catch { return {ok:false,error:'SANITY_UNAVAILABLE'}; }
  });
}
