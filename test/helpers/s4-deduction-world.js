'use strict';

/**
 * V6.8 S4-2b 四道门共用的「两个工艺」夹具：起始级（小试）与目标级（中试）各有字典 / 图谱 / 分级，
 * 已确认字段映射，起始级基准任务带一整套**特征鲜明的本地标识**（任务名 / 区域 / 工段 / 设备 / 物料 / 位号别名 / 项目名），
 * 基准值与绝对放大依据都取不会和其它数字撞车的小数，便于在出境正文里做「零出现」断言。
 *
 * 只负责把世界搭起来并返回句柄；断言留给各道门自己写。调用前须已 initDatabase。
 */
const path = require('path');

const root = path.resolve(__dirname, '..', '..');
const dist = (...parts) => path.join(root, 'dist', ...parts);

function buildWorld() {
  const { getDatabase } = require(dist('main', 'database'));
  const db = getDatabase();
  const { taskRepository } = require(dist('repositories', 'task-repository'));
  const { scaleupDeductionService } = require(dist('services', 'scaleup-deduction-service'));
  const { scaleupFieldMappingService } = require(dist('services', 'scaleup-field-mapping-service'));
  const { TaskLayerPlacement } = require(dist('services', 'task-layer-placement'));

  const adminId = Number(db.prepare(`INSERT INTO users (username,display_name,password_hash,role,is_active)
    VALUES ('s42-admin','S42 管理员','x','admin',1)`).run().lastInsertRowid);
  const actor = { userId: adminId, name: 'S42 管理员' };

  const FROM = 's42_from_proc';
  const TO = 's42_to_proc';
  for (const code of [FROM, TO]) {
    db.prepare('INSERT OR IGNORE INTO process_defs (process_code,process_name,is_builtin) VALUES (?, ?, 1)').run(code, 'S42 夹具工艺 ' + code);
  }

  // 标识（出境零出现的断言清单从这里取）
  const ids = {
    fromProcess: FROM,
    projectName: 'ZQ机密放大项目甲',
    baseTaskName: 'ZQ起始基准任务甲',
    fromFieldCodes: ['s42f_temp', 's42f_feed', 's42f_prod', 's42f_lonely'],
    fromFieldNames: ['ZQ起始釜温', 'ZQ起始进料纯度', 'ZQ起始产品收率', 'ZQ起始独有量'],
    fromAlias: 'ZQ-TIC-F01.PV',
    fromArea: ['ZQ-AREA-F', 'ZQ起始反应区'],
    fromStage: ['ZQ-STAGE-F', 'ZQ起始反应段'],
    fromUnit: ['ZQ-UNIT-F', 'ZQ起始反应釜'],
    fromMaterial: ['ZQ-MAT-F', 'ZQ起始原料甲', 'ZQ-BATCH-F', 'ZQ-SUP-F'],
    fromGraph: ['zq-graph-f', 'ZQ-RXN-F', 'ZQ起始反应釜设备'],
  };
  ids.all = [
    ids.fromProcess, ids.projectName, ids.baseTaskName, ...ids.fromFieldCodes, ...ids.fromFieldNames, ids.fromAlias,
    ...ids.fromArea, ...ids.fromStage, ...ids.fromUnit, ...ids.fromMaterial, ...ids.fromGraph,
  ];

  const addField = (code, name, unit, canonical, category, processCode, extra = {}) => db.prepare(`INSERT INTO field_dictionary
    (field_code,field_name,unit,canonical_unit,data_type,field_category,process_code,safe_range_min,safe_range_max,constraint_type,aliases_json)
    VALUES (?,?,?,?,'number',?,?,?,?,?,?)`).run(code, name, unit, canonical, category, processCode,
    extra.min ?? null, extra.max ?? null, extra.type ?? 'soft', extra.aliases ? JSON.stringify(extra.aliases) : null);
  // 起始级字典
  addField('s42f_temp', 'ZQ起始釜温', '℃', 'degC', 'process', FROM, { aliases: [ids.fromAlias] });
  addField('s42f_feed', 'ZQ起始进料纯度', '%', 'wt%', 'quality', FROM);
  addField('s42f_prod', 'ZQ起始产品收率', '%', 'wt%', 'quality', FROM);
  addField('s42f_lonely', 'ZQ起始独有量', '℃', 'degC', 'process', FROM);
  // 目标级字典：s42t_temp 带硬安全区间 [100, 300]
  addField('s42t_temp', '目标反应温度', '℃', 'degC', 'process', TO, { min: 100, max: 300, type: 'hard' });
  addField('s42t_feed', '目标进料纯度', '%', 'wt%', 'quality', TO);
  addField('s42t_prod', '目标产品收率', '%', 'wt%', 'quality', TO);
  addField('s42t_other', '目标独有参量', '℃', 'degC', 'process', TO, { min: 10, max: 90, type: 'hard' });
  for (const code of ['s42t_temp', 's42t_feed', 's42t_prod', 's42t_other']) {
    db.prepare(`INSERT OR REPLACE INTO field_classification (field_code,field_category,classification,restore_whitelist,external_send_allowed)
      VALUES (?, 'process_metric', 'A', 1, 1)`).run(code);
  }

  const addNode = (nodeId, type, name, nodeCode, processCode, fields) => {
    db.prepare(`INSERT INTO cp_graph_nodes (node_id,node_type,display_name,node_code,parent_area_code,parent_stage_code,process_code,is_active)
      VALUES (?,?,?,?,?,?,?,1)`).run(nodeId, type, name, nodeCode, 'A1', 'S1', processCode);
    fields.forEach(([code, ext], index) => db.prepare('INSERT INTO cp_graph_node_metrics (node_id,field_code,sort_order,is_external_send) VALUES (?,?,?,?)').run(nodeId, code, index, ext));
  };
  addNode('s42-n-unit', 'unit', '目标反应器', 'S42-RXN-T', TO, [['s42t_temp', 1], ['s42t_other', 1]]);
  addNode('s42-n-src', 'source', '目标进料口', 'S42-SRC-T', TO, [['s42t_feed', 1]]);
  addNode('s42-n-sink', 'sink', '目标产品口', 'S42-SNK-T', TO, [['s42t_prod', 1]]);
  addNode(ids.fromGraph[0], 'unit', ids.fromGraph[2], ids.fromGraph[1], FROM, []);

  // 映射：全部「人工确认」；s42f_lonely 故意没有映射
  const confirm = (from, to) => scaleupFieldMappingService.upsertManualMapping(
    { from_process_code: FROM, to_process_code: TO, from_field_code: from, to_field_code: to, note: 'S42 夹具' }, actor);
  confirm('s42f_temp', 's42t_temp');
  confirm('s42f_feed', 's42t_feed');
  confirm('s42f_prod', 's42t_prod');

  // 起始级基准任务：带整套鲜明的本地结构标识
  const BASE_VALUES = { s42f_temp: 181.375, s42f_lonely: 7.4375, s42f_feed: 95.5625, s42f_prod: 88.2125 };
  const baseTask = taskRepository.createTask({
    task_name: ids.baseTaskName, task_type: 'current_optimization', task_source: 'manual_create', confidentiality_level: 'normal',
    target_summary: '基准任务摘要', creator_name: 'S42 管理员', creator_user_id: adminId, process_code: FROM,
  });
  const areaId = Number(db.prepare('INSERT INTO task_device_areas (task_id,area_code,area_name,area_index) VALUES (?,?,?,1)').run(baseTask.id, ids.fromArea[0], ids.fromArea[1]).lastInsertRowid);
  const stageId = Number(db.prepare(`INSERT INTO task_process_stages (task_id,task_device_area_id,stage_code,stage_name,stage_index) VALUES (?,?,?,?,1)`)
    .run(baseTask.id, areaId, ids.fromStage[0], ids.fromStage[1]).lastInsertRowid);
  const unitId = Number(db.prepare(`INSERT INTO task_process_units (task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index) VALUES (?,?,?,?,'reactor',1)`)
    .run(baseTask.id, stageId, ids.fromUnit[0], ids.fromUnit[1]).lastInsertRowid);
  const matId = Number(db.prepare(`INSERT INTO task_raw_materials (task_id,material_type_code,material_type_name,material_batch_code,supplier_code,is_replaceable)
    VALUES (?,?,?,?,?,1)`).run(baseTask.id, ids.fromMaterial[0], ids.fromMaterial[1], ids.fromMaterial[2], ids.fromMaterial[3]).lastInsertRowid);
  for (const code of ['s42f_temp', 's42f_lonely']) {
    db.prepare(`INSERT INTO task_process_metric_values (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,actual_value,is_external_send)
      VALUES (?,?,?,?,?,?,1)`).run(baseTask.id, stageId, unitId, code, code === 's42f_temp' ? 'ZQ起始釜温' : 'ZQ起始独有量', BASE_VALUES[code]);
  }
  db.prepare(`INSERT INTO task_raw_material_metric_values (task_id,task_raw_material_id,field_code,field_name,value_number,is_external_send)
    VALUES (?,?,?,?,?,1)`).run(baseTask.id, matId, 's42f_feed', 'ZQ起始进料纯度', BASE_VALUES.s42f_feed);
  db.prepare('INSERT INTO task_product_result_values (task_id,field_code,field_name,actual_value_number) VALUES (?,?,?,?)')
    .run(baseTask.id, 's42f_prod', 'ZQ起始产品收率', BASE_VALUES.s42f_prod);
  void TaskLayerPlacement;

  // 项目与两级档案：绝对放大依据取不会撞车的小数
  const projectId = Number(db.prepare('INSERT INTO scaleup_projects (name,status,description) VALUES (?, ?, ?)').run(ids.projectName, 'active', 'ZQ项目描述').lastInsertRowid);
  const BASIS = { from: 12.3456, to: 456.789 };
  db.prepare('INSERT INTO scaleup_levels (project_id,level,process_code,scale_basis_json) VALUES (?,?,?,?)').run(projectId, 'lab', FROM, JSON.stringify({ volume_m3: BASIS.from }));
  db.prepare('INSERT INTO scaleup_levels (project_id,level,process_code,scale_basis_json) VALUES (?,?,?,?)').run(projectId, 'pilot', TO, JSON.stringify({ volume_m3: BASIS.to }));

  const input = { project_id: projectId, from_level: 'lab', to_level: 'pilot', base_task_id: baseTask.id };
  const create = () => scaleupDeductionService.create(input, actor);
  return { db, adminId, actor, FROM, TO, ids, BASE_VALUES, BASIS, baseTask, projectId, input, create, scaleupDeductionService };
}

module.exports = { buildWorld, dist, root };
