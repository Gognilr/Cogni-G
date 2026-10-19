'use strict';

/**
 * V6.8 S4-2a（R24 / S4 方案 §3.1–§3.3、§3.6、§3.7、§4、§6.1 deduction-task 行）：放大推演任务骨架。
 *
 * 正向：
 *   ① 就绪满足 → 建出任务：task_type=scale_up_deduction、process_code=目标级工艺、草稿状态；基准值按**已确认映射**落成
 *      目标级字段的值行（data_source='scaleup_basis'），落在目标级图谱绑定的那一层（过程 / 原料 / 产品）；
 *      放大档案（倍数 / 外推标记 / 映射快照与哈希 / 绝对放大依据只在本地）；同工艺放大映射恒等。
 *   ② 前后端就绪分支对同一夹具结论一致（同一份 getTaskDetail 喂给前端 computeSubmissionReadiness 与后端 validateTaskForSubmission）。
 *   ③ 起始级字段码 / 工艺码 / 基准任务名 / 项目名不进任务行与目标摘要；审计不写绝对放大依据。
 *   ④ 重放幂等（择一：同一请求返回已有任务，reused=true；基准值变了才是新请求；回收站里的不复用）。
 *   ⑤ 出厂提示词 r1、TaskType 枚举 / 标签 / 英文词条、数据编辑器各张按类型常量表都有显式条目。
 * 反例（仍须挡住）：
 *   ① 跨工艺无已确认映射 → 不建；② 放大依据缺失 / 为零 / 倍数非有限 → 不建（不按 1 计）；③ 需换算单位的字段不进任务；
 *   ④ 不能手工创建（createTask 兜底、task:create 通道、改类型两个方向、克隆、从生产批次建的 schema、新建任务下拉）；
 *   ⑤ 多对一映射全部不进、图谱无绑定的字段不进、未映射字段不进；基准任务是放大任务 / 在回收站 / 工艺不符 → 不建；
 *   ⑥ IPC：严格 schema、受控档位下无令牌被拒、许可门、实体归属；
 *   ⑦ 放大任务不接受文件 / 化验 / 历史库补入；删项目走归档不物理删；级联删任务连带放大档案。
 * 迁移（v111）三类证据：新库、老库升级（保留数据）、幂等重跑，另加中途失败整包回滚 + 反向脚本。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const BetterSqlite = require('better-sqlite3');
const { app, ipcMain } = require('electron');
const { loadRenderer } = require('./helpers/renderer-vm');

const root = path.resolve(__dirname, '..');
const dist = (...parts) => path.join(root, 'dist', ...parts);
let passed = 0;
let failed = 0;
async function test(name, run) {
  try { await run(); passed++; console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}
async function expectCode(run, code, label) {
  let caught = null;
  try { await run(); } catch (error) { caught = error; }
  assert.ok(caught, `${label || code}：应抛出`);
  assert.strictEqual(caught.errorCode, code, `${label || code}：错误码不符（实际 ${caught && caught.errorCode}：${caught && caught.message}）`);
}

/** Reconstruct a genuine v110 fixture by reversing every later migration package. */
function reverseToV110(db, migrations) {
  require('./helpers/reverse-v117-fixture')(db, migrations);
  db.exec([
    migrations.V116_REVERSE_SQL,
    migrations.V115_REVERSE_SQL,
    migrations.V114_REVERSE_SQL,
    migrations.V113_REVERSE_SQL,
    migrations.V112_REVERSE_SQL,
    migrations.V111_REVERSE_SQL,
  ].join('\n'));
}
async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-s4-ded-'));
  const handlers = new Map();
  const originals = [];
  const replace = (object, key, value) => { originals.push([object, key, object[key]]); object[key] = value; };
  let database;
  try {
    app.setPath('userData', dir);
    database = require(dist('main', 'database'));
    const mig = require(dist('main', 'db-migrations'));

    // ═══ 迁移 v111 三类证据 ═══════════════════════════════════════════════════════════
    const tableSql = "SELECT 1 FROM sqlite_master WHERE type='table' AND name='scaleup_deduction_tasks'";
    await test('迁移·新库：head≥111，放大档案表 / 外键 / 索引 / CHECK 齐全（倍数非有限正数被库层拒、基准任务不加外键）', () => {
      const p = path.join(dir, 'new.db');
      database.initDatabase(p);
      const d = database.getDatabase();
      assert.ok(mig.LATEST_MIGRATION_VERSION >= 111, `迁移 head=${mig.LATEST_MIGRATION_VERSION}`);
      assert.strictEqual(d.pragma('user_version', { simple: true }), mig.LATEST_MIGRATION_VERSION);
      assert.ok(d.prepare(tableSql).get(), '新库必须有放大档案表');
      const cols = d.prepare('PRAGMA table_info(scaleup_deduction_tasks)').all().map(r => r.name);
      for (const c of ['task_id', 'project_id', 'from_level', 'to_level', 'from_process_code', 'to_process_code', 'base_task_id', 'scale_ratio',
        'extrapolation_exceeded', 'scale_basis_json', 'mapping_snapshot_json', 'mapping_snapshot_sha256', 'unmapped_count', 'ml_prior_status', 'ml_prior_json', 'created_by_user_id', 'created_at']) {
        assert.ok(cols.includes(c), `缺列 ${c}`);
      }
      const fks = d.prepare('PRAGMA foreign_key_list(scaleup_deduction_tasks)').all();
      assert.ok(fks.some(f => f.table === 'analysis_tasks' && f.from === 'task_id'));
      assert.ok(!fks.some(f => f.from === 'base_task_id'), '基准任务不得加外键');
      const idx = d.prepare('PRAGMA index_list(scaleup_deduction_tasks)').all().map(r => r.name);
      assert.ok(idx.includes('idx_scaleup_deduction_tasks_project') && idx.includes('idx_scaleup_deduction_tasks_base'));
      // 库层兜底：倍数 0 / 负 / 无穷、哈希长度不对一律被拒（外键检查关掉以便只测 CHECK）
      d.pragma('foreign_keys = OFF');
      const ins = (ratio, sha) => d.prepare(`INSERT INTO scaleup_deduction_tasks
        (task_id,project_id,from_level,to_level,from_process_code,to_process_code,base_task_id,scale_ratio,extrapolation_exceeded,scale_basis_json,mapping_snapshot_json,mapping_snapshot_sha256,unmapped_count,created_by_user_id,created_at)
        VALUES (?,1,'lab','pilot','a','b',1,?,0,'{}','{}',?,0,1,'2026-01-01')`).run(Math.floor(Math.random() * 1e9) + 1, ratio, sha);
      const good = 'a'.repeat(64);
      for (const bad of [0, -1, Infinity]) assert.throws(() => ins(bad, good), /CHECK constraint failed/, `倍数 ${bad} 必须被库层拒绝`);
      assert.throws(() => ins(2, 'short'), /CHECK constraint failed/);
      d.pragma('foreign_keys = ON');
      database.closeDatabase();
    });

    await test('迁移·老库升级：v110 老库（带数据）升到 head，既有任务行保留、放大档案表补出且为空；幂等重跑无副作用', () => {
      const p = path.join(dir, 'old.db');
      database.initDatabase(p);
      let d = database.getDatabase();
      d.prepare(`INSERT INTO analysis_tasks (task_code,task_name,task_type,creator_name,target_summary,process_code)
        VALUES ('OLD-1','老任务','current_optimization','x','老库任务','oldproc')`).run();
      database.closeDatabase();
      const raw = new BetterSqlite(p);
      reverseToV110(raw, mig);
      raw.pragma('user_version = 110');
      assert.ok(!raw.prepare(tableSql).get(), '反向脚本后表必须消失（回到 v110 形态）');
      raw.close();
      database.initDatabase(p);
      d = database.getDatabase();
      assert.strictEqual(d.pragma('user_version', { simple: true }), mig.LATEST_MIGRATION_VERSION);
      assert.ok(d.prepare(tableSql).get(), '升级后表补出');
      assert.strictEqual(d.prepare("SELECT COUNT(*) AS n FROM analysis_tasks WHERE task_code='OLD-1'").get().n, 1, '老库数据必须保留');
      assert.strictEqual(d.prepare('SELECT COUNT(*) AS n FROM scaleup_deduction_tasks').get().n, 0);
      mig.migrateV111ForTest(d);
      mig.migrateV111ForTest(d);   // 幂等：重复执行不抛、不改结构
      assert.strictEqual(d.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='index' AND name LIKE 'idx_scaleup_deduction_tasks_%'").get().n, 2);
      database.closeDatabase();
    });

    await test('迁移·中途失败整包回滚：同名畸形表使 v111 失败，user_version 停在 110、不残留本包索引', () => {
      const p = path.join(dir, 'broken.db');
      database.initDatabase(p);
      database.closeDatabase();
      const raw = new BetterSqlite(p);
      reverseToV110(raw, mig);
      raw.exec('CREATE TABLE scaleup_deduction_tasks (task_id INTEGER PRIMARY KEY)');
      raw.pragma('user_version = 110');
      raw.close();
      let error = null;
      try { database.initDatabase(p); } catch (e) { error = e; }
      try { database.closeDatabase(); } catch (_) {}
      assert.ok(error, '畸形同名表必须使迁移失败');
      const check = new BetterSqlite(p);
      assert.strictEqual(check.pragma('user_version', { simple: true }), 110, '失败不得推进 user_version');
      assert.strictEqual(check.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='index' AND name LIKE 'idx_scaleup_deduction_tasks_%'").get().n, 0, '失败不得残留本包索引');
      check.close();
    });

    // ═══ 主夹具 ═══════════════════════════════════════════════════════════════════════
    database.initDatabase(path.join(dir, 's4.db'));
    const db = database.getDatabase();
    const context = require(dist('main', 'ipc-context'));
    const { taskRepository, SCALEUP_DEDUCTION_CREATE_GRANT } = require(dist('repositories', 'task-repository'));
    const { processRepository } = require(dist('repositories', 'process-repository'));
    const { taskStateMachine } = require(dist('services', 'task-state-machine'));
    const { scaleupDeductionService, ScaleupDeductionError } = require(dist('services', 'scaleup-deduction-service'));
    const { scaleupFieldMappingService } = require(dist('services', 'scaleup-field-mapping-service'));
    const { scaleupService } = require(dist('services', 'scaleup-service'));
    const { TaskLayerPlacement } = require(dist('services', 'task-layer-placement'));
    const { TaskType } = require(dist('shared', 'enums'));

    const adminId = Number(db.prepare(`INSERT INTO users (username,display_name,password_hash,role,is_active)
      VALUES ('s4-admin','S4 管理员','x','admin',1)`).run().lastInsertRowid);
    const operatorId = Number(db.prepare(`INSERT INTO users (username,display_name,password_hash,role,is_active)
      VALUES ('s4-operator','S4 操作员','x','operator',1)`).run().lastInsertRowid);
    const actor = { userId: adminId, name: 'S4 管理员' };

    const FROM = 's4from', TO = 's4to', SAME = 's4same', TO_NOMAP = 's4tonomap';
    for (const code of [FROM, TO, SAME, TO_NOMAP]) {
      db.prepare("INSERT OR IGNORE INTO process_defs (process_code,process_name,is_builtin) VALUES (?, ?, 1)").run(code, 'S4 夹具工艺 ' + code);
    }
    const addField = (code, name, unit, canonical, category, processCode) => db.prepare(`INSERT INTO field_dictionary
      (field_code,field_name,unit,canonical_unit,data_type,field_category,process_code) VALUES (?,?,?,?,'number',?,?)`)
      .run(code, name, unit, canonical, category, processCode);
    // 起始级字段
    addField('s4f_temp', 'S4起始反应温度', '℃', 'degC', 'process', FROM);
    addField('s4f_flow', 'S4起始进料量', 'kg/h', 'kg/h', 'process', FROM);
    addField('s4f_feed', 'S4起始原料纯度', '%', 'wt%', 'quality', FROM);
    addField('s4f_prod', 'S4起始产品收率', '%', 'wt%', 'quality', FROM);
    addField('s4f_lonely', 'S4起始无对应量', '℃', 'degC', 'process', FROM);
    addField('s4f_m1', 'S4起始多对一甲', '℃', 'degC', 'process', FROM);
    addField('s4f_m2', 'S4起始多对一乙', '℃', 'degC', 'process', FROM);
    addField('s4f_nobind', 'S4起始无绑定对应', '℃', 'degC', 'process', FROM);
    // 目标级字段
    addField('s4t_temp', 'S4目标反应温度', '℃', 'degC', 'process', TO);
    addField('s4t_flow', 'S4目标进料量', 'm3/h', 'm3/h', 'process', TO);
    addField('s4t_feed', 'S4目标原料纯度', '%', 'wt%', 'quality', TO);
    addField('s4t_prod', 'S4目标产品收率', '%', 'wt%', 'quality', TO);
    addField('s4t_many', 'S4目标多对一量', '℃', 'degC', 'process', TO);
    addField('s4t_nobind', 'S4目标无绑定量', '℃', 'degC', 'process', TO);
    // 目标级图谱：设备节点（过程层）、进料口（原料层）、产品口（产品层）；s4t_nobind 不绑定
    const addNode = (nodeId, type, name, processCode, fields) => {
      db.prepare(`INSERT INTO cp_graph_nodes (node_id,node_type,display_name,node_code,parent_area_code,parent_stage_code,process_code,is_active)
        VALUES (?,?,?,?,?,?,?,1)`).run(nodeId, type, name, nodeId.toUpperCase(), 'A1', 'S1', processCode);
      fields.forEach(([code, ext], index) => db.prepare('INSERT INTO cp_graph_node_metrics (node_id,field_code,sort_order,is_external_send) VALUES (?,?,?,?)').run(nodeId, code, index, ext));
    };
    addNode('s4-n-unit', 'unit', 'S4目标反应器', TO, [['s4t_temp', 1], ['s4t_flow', 0], ['s4t_many', 1]]);
    addNode('s4-n-src', 'source', 'S4目标进料口', TO, [['s4t_feed', 1]]);
    addNode('s4-n-sink', 'sink', 'S4目标产品口', TO, [['s4t_prod', 1]]);
    // 同工艺（恒等映射）世界
    addField('s4s_temp', 'S4同工艺温度', '℃', 'degC', 'process', SAME);
    addField('s4s_gone', 'S4同工艺无绑定量', '℃', 'degC', 'process', SAME);
    addNode('s4-n-same', 'unit', 'S4同工艺设备', SAME, [['s4s_temp', 1]]);
    // 无映射的目标工艺
    addField('s4n_temp', 'S4无映射目标温度', '℃', 'degC', 'process', TO_NOMAP);
    addNode('s4-n-nomap', 'unit', 'S4无映射设备', TO_NOMAP, [['s4n_temp', 1]]);

    // 映射：全部「人工确认」；f_lonely 故意没有映射
    const confirm = (fromPc, toPc, from, to) => scaleupFieldMappingService.upsertManualMapping(
      { from_process_code: fromPc, to_process_code: toPc, from_field_code: from, to_field_code: to, note: 'S4 夹具' }, actor);
    confirm(FROM, TO, 's4f_temp', 's4t_temp');
    confirm(FROM, TO, 's4f_flow', 's4t_flow');   // 规范单位 kg/h ≠ m3/h → 需人工换算
    confirm(FROM, TO, 's4f_feed', 's4t_feed');
    confirm(FROM, TO, 's4f_prod', 's4t_prod');
    confirm(FROM, TO, 's4f_m1', 's4t_many');
    confirm(FROM, TO, 's4f_m2', 's4t_many');     // 与 m1 映射到同一个目标字段
    confirm(FROM, TO, 's4f_nobind', 's4t_nobind');

    // 基准任务（起始级工艺的草稿任务）
    const makeBaseTask = (processCode, name, spec) => {
      const task = taskRepository.createTask({
        task_name: name, task_type: 'current_optimization', task_source: 'manual_create', confidentiality_level: 'normal',
        target_summary: '基准任务摘要', creator_name: 'S4 管理员', creator_user_id: adminId, process_code: processCode,
      });
      const placement = new TaskLayerPlacement(db, task.id);
      const parents = placement.processParents(null);
      for (const [code, value] of spec.process || []) {
        db.prepare(`INSERT INTO task_process_metric_values (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,actual_value,is_external_send)
          VALUES (?,?,?,?,?,?,1)`).run(task.id, parents.stageId, parents.unitId, code, code, value);
      }
      if ((spec.raw || []).length) {
        const matId = Number(db.prepare(`INSERT INTO task_raw_materials (task_id,material_type_code,material_type_name,is_replaceable)
          VALUES (?, 'S4RAW','S4起始原料',1)`).run(task.id).lastInsertRowid);
        for (const [code, value] of spec.raw) {
          db.prepare(`INSERT INTO task_raw_material_metric_values (task_id,task_raw_material_id,field_code,field_name,value_number,is_external_send)
            VALUES (?,?,?,?,?,1)`).run(task.id, matId, code, code, value);
        }
      }
      for (const [code, value] of spec.product || []) {
        db.prepare('INSERT INTO task_product_result_values (task_id,field_code,field_name,actual_value_number) VALUES (?,?,?,?)').run(task.id, code, code, value);
      }
      return task;
    };
    const BASE_NAME = 'S4起始级基准任务甲';
    const base = makeBaseTask(FROM, BASE_NAME, {
      process: [['s4f_temp', 180], ['s4f_flow', 12.5], ['s4f_lonely', 7], ['s4f_m1', 1.1], ['s4f_m2', 2.2], ['s4f_nobind', 3.3]],
      raw: [['s4f_feed', 95.5]], product: [['s4f_prod', 88.2]],
    });
    const sameBase = makeBaseTask(SAME, 'S4同工艺基准', { process: [['s4s_temp', 55], ['s4s_gone', 9]] });
    const noMapBase = makeBaseTask(FROM, 'S4无映射基准', { process: [['s4f_temp', 150]] });

    const mkProject = (name, from, to, status = 'active') => {
      const pid = Number(db.prepare('INSERT INTO scaleup_projects (name,status) VALUES (?,?)').run(name, status).lastInsertRowid);
      const lv = (level, pc, basis) => db.prepare('INSERT INTO scaleup_levels (project_id,level,process_code,scale_basis_json) VALUES (?,?,?,?)')
        .run(pid, level, pc, basis === undefined ? null : basis);
      lv('lab', from.pc, from.basis); lv('pilot', to.pc, to.basis);
      return pid;
    };
    const P1 = mkProject('S4保密项目名甲', { pc: FROM, basis: '{"volume_m3":0.001}' }, { pc: TO, basis: '{"volume_m3":0.5}' });
    const input = (project_id, base_task_id) => ({ project_id, from_level: 'lab', to_level: 'pilot', base_task_id });
    const taskCount = () => db.prepare('SELECT COUNT(*) AS n FROM analysis_tasks').get().n;
    const dedCount = () => db.prepare('SELECT COUNT(*) AS n FROM scaleup_deduction_tasks').get().n;
    const rowsOf = task_id => ({
      process: db.prepare('SELECT * FROM task_process_metric_values WHERE task_id=?').all(task_id),
      raw: db.prepare('SELECT * FROM task_raw_material_metric_values WHERE task_id=?').all(task_id),
      product: db.prepare('SELECT * FROM task_product_result_values WHERE task_id=?').all(task_id),
      stage: db.prepare('SELECT * FROM task_stage_result_values WHERE task_id=?').all(task_id),
    });
    const state = {};

    // ═══ 正向 ══════════════════════════════════════════════════════════════════════════
    await test('① 就绪满足：assess 通过且给出倍数 / 外推标记；缺项人话里没有字段码', () => {
      const r = scaleupDeductionService.assess(input(P1, base.id));
      assert.strictEqual(r.ready, true, JSON.stringify(r.blocks));
      assert.strictEqual(r.blocks.length, 0);
      assert.ok(Math.abs(r.scale_ratio - 500) < 1e-9, '放大倍数 = 目标 / 起始放大依据');
      assert.strictEqual(r.extrapolation_exceeded, true, '500 倍超过默认外推上限 10');
      assert.deepStrictEqual(r.plan.carried.map(c => c.to_field_code), ['s4t_feed', 's4t_prod', 's4t_temp']);
      for (const note of r.notes) assert.ok(!/s4[ftn]_/.test(note), '给操作员的汇总不得露出字段码：' + note);
    });

    await test('① 建任务：类型 / 目标级工艺 / 草稿 / 基准值落在目标图谱绑定的层 / data_source=scaleup_basis / 值正确', () => {
      const before = taskCount();
      const res = scaleupDeductionService.create(input(P1, base.id), actor);
      assert.strictEqual(res.reused, false);
      assert.strictEqual(taskCount(), before + 1);
      state.taskId = res.task_id;
      const task = taskRepository.getTaskById(res.task_id);
      assert.strictEqual(task.task_type, 'scale_up_deduction');
      assert.strictEqual(task.process_code, TO, 'process_code 取目标级工艺');
      assert.strictEqual(task.task_status, 'draft');
      assert.strictEqual(task.creator_user_id, adminId);
      const rows = rowsOf(res.task_id);
      assert.deepStrictEqual(rows.process.map(r => [r.field_code, r.actual_value, r.is_external_send, r.data_source]), [['s4t_temp', 180, 1, 'scaleup_basis']], '过程层只有 s4t_temp');
      assert.deepStrictEqual(rows.raw.map(r => [r.field_code, r.value_number, r.is_external_send, r.data_source]), [['s4t_feed', 95.5, 1, 'scaleup_basis']], '原料层');
      assert.deepStrictEqual(rows.product.map(r => [r.field_code, r.actual_value_number, r.data_source]), [['s4t_prod', 88.2, 'scaleup_basis']], '产品层');
      assert.strictEqual(rows.stage.length, 0);
      const dossier = db.prepare('SELECT * FROM scaleup_deduction_tasks WHERE task_id=?').get(res.task_id);
      assert.strictEqual(dossier.from_process_code, FROM);
      assert.strictEqual(dossier.to_process_code, TO);
      assert.strictEqual(dossier.base_task_id, base.id);
      assert.ok(Math.abs(dossier.scale_ratio - 500) < 1e-9);
      assert.strictEqual(dossier.extrapolation_exceeded, 1);
      assert.match(dossier.mapping_snapshot_sha256, /^[0-9a-f]{64}$/);
      assert.strictEqual(dossier.created_by_user_id, adminId);
      assert.strictEqual(dossier.unmapped_count, 1, '只有 s4f_lonely 是「没有对应关系」');
      assert.strictEqual(JSON.parse(dossier.scale_basis_json).from.volume_m3, 0.001, '绝对放大依据只存本地档案');
      const snapshot = JSON.parse(dossier.mapping_snapshot_json);
      assert.deepStrictEqual(snapshot.carried.map(c => c.from_field_code), ['s4f_feed', 's4f_prod', 's4f_temp']);
      assert.ok(snapshot.carried.every(c => Number.isInteger(c.mapping_id)), '映射快照带映射 id');
      // 不是 ML 窗口统计任务：不写窗口特征契约哈希、不挂稳态窗
      const taskCols = db.prepare('PRAGMA table_info(analysis_tasks)').all().map(r => r.name);
      if (taskCols.includes('window_feature_schema_hash')) {
        assert.strictEqual(db.prepare('SELECT window_feature_schema_hash AS h FROM analysis_tasks WHERE id=?').get(res.task_id).h, null);
      }
      assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM steady_state_windows WHERE task_id=?').get(res.task_id).n, 0);
      const audit = db.prepare("SELECT detail_json FROM audit_logs WHERE action_code='SCALEUP_DEDUCTION_TASK_CREATED' AND action_target_id=?").get(res.task_id);
      assert.ok(audit, '建任务写审计');
      assert.ok(!/volume_m3|0\.001|0\.5/.test(audit.detail_json), '审计不写绝对放大依据');
    });

    await test('③ 起始级标识不进任务：字段码 / 工艺码 / 基准任务名 / 项目名均不在值行与目标摘要里', () => {
      const task = taskRepository.getTaskById(state.taskId);
      const everything = JSON.stringify(rowsOf(state.taskId)) + JSON.stringify([task.target_summary, task.constraint_summary, task.expert_note]);
      for (const needle of ['s4f_', FROM, BASE_NAME, 'S4起始', 'S4保密项目名甲']) {
        assert.ok(!everything.includes(needle), `任务值行 / 摘要里不应出现起始级标识「${needle}」`);
      }
      assert.ok(task.target_summary.includes('不是目标装置当前读数'), '摘要本地写明基准值不是当前读数');
      assert.ok(/500/.test(task.target_summary), '摘要只出放大倍数');
    });

    await test('① 起始级独有的字段按原因分类、不进任务（未映射 / 需换算 / 多对一 / 无绑定），其余照常', () => {
      const r = scaleupDeductionService.assess(input(P1, base.id));
      assert.deepStrictEqual(r.plan.unmapped, ['s4f_lonely']);
      assert.deepStrictEqual(r.plan.excluded_unit_conversion, [{ from_field_code: 's4f_flow', to_field_code: 's4t_flow' }]);
      assert.deepStrictEqual(r.plan.excluded_many_to_one.map(x => x.from_field_code).sort(), ['s4f_m1', 's4f_m2']);
      assert.deepStrictEqual(r.plan.excluded_unbound, ['s4f_nobind']);
      const rows = rowsOf(state.taskId);
      const all = [...rows.process.map(x => x.field_code), ...rows.raw.map(x => x.field_code), ...rows.product.map(x => x.field_code)];
      for (const code of ['s4t_flow', 's4t_many', 's4t_nobind']) assert.ok(!all.includes(code), `${code} 不得进任务`);
      assert.ok(r.notes.some(n => /单位不同/.test(n)) && r.notes.some(n => /来源不唯一/.test(n)));
    });

    await test('④ 重放幂等：同一请求返回同一任务（reused=true），任务数 / 档案数不增；基准值变了才是新请求；回收站里的不复用', () => {
      const t0 = taskCount(), d0 = dedCount();
      const again = scaleupDeductionService.create(input(P1, base.id), actor);
      assert.strictEqual(again.reused, true);
      assert.strictEqual(again.task_id, state.taskId);
      assert.strictEqual(taskCount(), t0);
      assert.strictEqual(dedCount(), d0);
      // 基准值被改 → 指纹变 → 新任务
      db.prepare("UPDATE task_process_metric_values SET actual_value=181 WHERE task_id=? AND field_code='s4f_temp'").run(base.id);
      const changed = scaleupDeductionService.create(input(P1, base.id), actor);
      assert.strictEqual(changed.reused, false);
      assert.notStrictEqual(changed.task_id, state.taskId);
      assert.strictEqual(db.prepare("SELECT actual_value AS v FROM task_process_metric_values WHERE task_id=? AND field_code='s4t_temp'").get(changed.task_id).v, 181);
      // 已建任务不受后来基准值变化影响
      assert.strictEqual(db.prepare("SELECT actual_value AS v FROM task_process_metric_values WHERE task_id=? AND field_code='s4t_temp'").get(state.taskId).v, 180);
      // 改回原值：与第一个任务同指纹 → 复用第一个
      db.prepare("UPDATE task_process_metric_values SET actual_value=180 WHERE task_id=? AND field_code='s4f_temp'").run(base.id);
      assert.strictEqual(scaleupDeductionService.create(input(P1, base.id), actor).task_id, state.taskId);
      // 第一个任务进回收站 → 再来一次得到新任务，不复用回收站里的
      db.prepare('UPDATE analysis_tasks SET is_archived=1 WHERE id=?').run(state.taskId);
      const afterTrash = scaleupDeductionService.create(input(P1, base.id), actor);
      assert.strictEqual(afterTrash.reused, false);
      assert.notStrictEqual(afterTrash.task_id, state.taskId);
      state.taskId = afterTrash.task_id;
    });

    await test('① 同工艺放大：映射恒等（无需映射行）；目标图谱没有绑定的字段不进任务', () => {
      const PS = mkProject('S4同工艺项目', { pc: SAME, basis: '{"volume_m3":1}' }, { pc: SAME, basis: '{"volume_m3":8}' });
      const r = scaleupDeductionService.assess(input(PS, sameBase.id));
      assert.strictEqual(r.ready, true, JSON.stringify(r.blocks));
      assert.strictEqual(r.plan.mode, 'IDENTITY');
      assert.strictEqual(r.extrapolation_exceeded, false, '8 倍未超默认外推上限');
      assert.deepStrictEqual(r.plan.carried.map(c => c.to_field_code), ['s4s_temp']);
      assert.deepStrictEqual(r.plan.excluded_unbound, ['s4s_gone']);
      const res = scaleupDeductionService.create(input(PS, sameBase.id), actor);
      assert.strictEqual(taskRepository.getTaskById(res.task_id).process_code, SAME);
      assert.strictEqual(db.prepare("SELECT actual_value AS v FROM task_process_metric_values WHERE task_id=? AND field_code='s4s_temp'").get(res.task_id).v, 55);
    });

    // ═══ 反例：仍须挡住 ═══════════════════════════════════════════════════════════════════
    await test('反例① 跨工艺且无任何已确认映射 → 不建（零写入）', () => {
      const PN = mkProject('S4无映射项目', { pc: FROM, basis: '{"volume_m3":1}' }, { pc: TO_NOMAP, basis: '{"volume_m3":9}' });
      const t0 = taskCount(), d0 = dedCount();
      const r = scaleupDeductionService.assess(input(PN, noMapBase.id));
      assert.strictEqual(r.ready, false);
      assert.ok(r.blocks.some(b => b.code === 'SCALEUP_NO_CONFIRMED_MAPPING'), JSON.stringify(r.blocks));
      assert.throws(() => scaleupDeductionService.create(input(PN, noMapBase.id), actor), e => e instanceof ScaleupDeductionError && e.errorCode === 'SCALEUP_NO_CONFIRMED_MAPPING');
      assert.strictEqual(taskCount(), t0);
      assert.strictEqual(dedCount(), d0);
    });

    await test('反例② 放大依据缺失 / 为零 / 倍数非有限 → 不建，且明说不按 1 倍估算；缺项一次列全', () => {
      const cases = [
        ['起始级依据缺失', { pc: FROM }, { pc: TO, basis: '{"volume_m3":0.5}' }],
        ['目标级依据缺失', { pc: FROM, basis: '{"volume_m3":1}' }, { pc: TO }],
        ['两级都缺', { pc: FROM }, { pc: TO }],
        ['依据为零', { pc: FROM, basis: '{"volume_m3":0}' }, { pc: TO, basis: '{"volume_m3":2}' }],
        ['倍数溢出为无穷', { pc: FROM, basis: '{"volume_m3":1e-320}' }, { pc: TO, basis: '{"volume_m3":1e300}' }],
      ];
      const t0 = taskCount(), d0 = dedCount();
      for (const [label, from, to] of cases) {
        const pid = mkProject('S4依据-' + label, from, to);
        const r = scaleupDeductionService.assess(input(pid, base.id));
        assert.strictEqual(r.ready, false, label);
        assert.ok(r.blocks.some(b => b.code === 'SCALEUP_BASIS_MISSING'), `${label}：${JSON.stringify(r.blocks)}`);
        assert.strictEqual(r.scale_ratio, null, `${label}：倍数不得退回 1`);
        assert.throws(() => scaleupDeductionService.create(input(pid, base.id), actor), e => e.errorCode === 'SCALEUP_BASIS_MISSING');
      }
      const both = scaleupDeductionService.assess(input(mkProject('S4依据-两级', { pc: FROM }, { pc: TO }), base.id));
      assert.strictEqual(both.blocks.filter(b => b.code === 'SCALEUP_BASIS_MISSING').length, 2, '缺项一次列全');
      assert.ok(both.blocks.every(b => !/不按 1/.test(b.message) || /不按 1 倍静默估算/.test(b.message)));
      assert.ok(both.blocks.some(b => /不按 1 倍静默估算/.test(b.message)));
      assert.strictEqual(taskCount(), t0);
      assert.strictEqual(dedCount(), d0);
    });

    await test('反例③ 需换算单位的字段不进任务（不按原值带入），其余字段不受影响', () => {
      const rows = rowsOf(state.taskId);
      assert.ok(!rows.process.some(r => r.field_code === 's4t_flow'), 's4t_flow 须因「需人工换算」被排除');
      assert.ok(rows.process.some(r => r.field_code === 's4t_temp'), '同单位字段照常进');
      const r = scaleupDeductionService.assess(input(P1, base.id));
      assert.strictEqual(r.ready, true, '单个字段需换算不阻断整个任务');
    });

    await test('反例⑤ 基准任务不合格：不存在 / 放大任务本身 / 在回收站 / 工艺与起始级不符 / 无任何数值 / 项目已完成 / 目标级未绑工艺', () => {
      const codeOf = r => r.blocks.map(b => b.code);
      assert.ok(codeOf(scaleupDeductionService.assess(input(P1, 99999999))).includes('BASE_TASK_NOT_FOUND'));
      assert.ok(codeOf(scaleupDeductionService.assess(input(P1, state.taskId))).includes('BASE_TASK_IS_DEDUCTION'), '放大任务不能再当基准任务');
      const trashed = makeBaseTask(FROM, 'S4回收站基准', { process: [['s4f_temp', 1]] });
      db.prepare('UPDATE analysis_tasks SET is_archived=1 WHERE id=?').run(trashed.id);
      assert.ok(codeOf(scaleupDeductionService.assess(input(P1, trashed.id))).includes('BASE_TASK_TRASHED'));
      assert.ok(codeOf(scaleupDeductionService.assess(input(P1, sameBase.id))).includes('BASE_TASK_PROCESS_MISMATCH'));
      const empty = makeBaseTask(FROM, 'S4空基准', {});
      assert.ok(codeOf(scaleupDeductionService.assess(input(P1, empty.id))).includes('BASE_TASK_NO_VALUES'));
      const done = mkProject('S4已完成项目', { pc: FROM, basis: '{"volume_m3":1}' }, { pc: TO, basis: '{"volume_m3":9}' }, 'completed');
      assert.ok(codeOf(scaleupDeductionService.assess(input(done, base.id))).includes('SCALEUP_PROJECT_NOT_ACTIVE'));
      const unbound = Number(db.prepare("INSERT INTO scaleup_projects (name,status) VALUES ('S4未绑工艺','active')").run().lastInsertRowid);
      db.prepare("INSERT INTO scaleup_levels (project_id,level,process_code,scale_basis_json) VALUES (?, 'lab', ?, '{\"volume_m3\":1}')").run(unbound, FROM);
      db.prepare("INSERT INTO scaleup_levels (project_id,level,process_code,scale_basis_json) VALUES (?, 'pilot', NULL, '{\"volume_m3\":9}')").run(unbound);
      const ub = scaleupDeductionService.assess(input(unbound, base.id));
      assert.ok(codeOf(ub).includes('SCALEUP_LEVEL_UNBOUND'));
      assert.ok(ub.blocks.find(b => b.code === 'SCALEUP_LEVEL_UNBOUND').message.includes('还没有绑定工艺'));
      assert.strictEqual(scaleupDeductionService.assess({ project_id: 99999999, from_level: 'lab', to_level: 'pilot', base_task_id: base.id }).blocks[0].code, 'SCALEUP_PROJECT_NOT_FOUND');
      assert.ok(codeOf(scaleupDeductionService.assess({ project_id: P1, from_level: 'lab', to_level: 'lab', base_task_id: base.id })).includes('SCALEUP_LEVELS_INVALID'));
    });

    await test('反例④ 不能手工创建：createTask 无授权被拒；task:create / 生产批次 schema / 新建任务下拉都进不去；改类型（两个方向）与克隆被拒', async () => {
      const t0 = taskCount();
      const params = {
        task_name: '手工放大推演', task_type: 'scale_up_deduction', task_source: 'manual_create', confidentiality_level: 'normal',
        target_summary: 'x', creator_name: 'x', creator_user_id: adminId, process_code: TO,
      };
      await expectCode(() => taskRepository.createTask(params), 'SCALEUP_DEDUCTION_MANUAL_CREATE_FORBIDDEN', 'createTask 无授权');
      await expectCode(() => taskRepository.createTask(params, { scaleupDeductionGrant: Symbol('forged') }), 'SCALEUP_DEDUCTION_MANUAL_CREATE_FORBIDDEN', '伪造授权');
      await expectCode(() => taskRepository.createTask(params, { scaleupDeductionGrant: 'scaleup-deduction-create-grant' }), 'SCALEUP_DEDUCTION_MANUAL_CREATE_FORBIDDEN', '字符串冒充授权');
      assert.strictEqual(typeof SCALEUP_DEDUCTION_CREATE_GRANT, 'symbol');
      assert.strictEqual(taskCount(), t0, '被拒的创建不留行');

      // 渲染层经 IPC 能传过来的东西：task:create 把 params 原样交给 createTask，授权是 Symbol，过不了结构化克隆
      const taskIpc = new Map();
      replace(ipcMain, 'handle', (channel, handler) => taskIpc.set(channel, handler));
      const ctx = context.createIpcContext();
      require(dist('main', 'ipc', 'task')).registerTaskHandlers(ctx);
      context.setCurrentUser({ id: adminId, username: 's4-admin', display_name: 'S4 管理员', role: 'admin' });
      await expectCode(() => Promise.resolve(taskIpc.get('task:create')({}, params)), 'SCALEUP_DEDUCTION_MANUAL_CREATE_FORBIDDEN', 'task:create 通道');
      await expectCode(() => Promise.resolve(taskIpc.get('task:create')({}, { ...params, scaleupDeductionGrant: true, options: { scaleupDeductionGrant: true } })), 'SCALEUP_DEDUCTION_MANUAL_CREATE_FORBIDDEN', 'task:create 夹带授权字段');
      const batchResult = await taskIpc.get('task:createFromProductionBatch')({}, {
        batch_id: 'nope', responsible_user_id: adminId, executor_user_id: adminId, task_type: 'scale_up_deduction',
      });
      assert.strictEqual(batchResult.ok, false, '生产批次入口的 schema 拒收放大推演类型');
      assert.strictEqual(batchResult.errorCode, 'SCHEMA_VALIDATION_FAILED');
      assert.strictEqual(taskCount(), t0);

      // 新建任务下拉里没有它；筛选与类型徽标里有
      const center = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-task-center.js'), 'utf8');
      assert.ok(!center.includes('scale_up_deduction'), '任务中心「新建任务」类型下拉里不得出现放大推演');
      const appJs = fs.readFileSync(path.join(root, 'src', 'renderer', 'app.js'), 'utf8');
      assert.match(appJs, /taskTypeLabels = \{[\s\S]*?scale_up_deduction: '放大推演'/, '类型筛选 / 徽标有中文名（不露英文码）');

      // 改类型两个方向都被拒
      await expectCode(() => taskRepository.updateTask(state.taskId, { task_type: 'current_optimization' }), 'SCALEUP_DEDUCTION_TYPE_LOCKED', '放大任务改成普通类型');
      await expectCode(() => taskRepository.updateTask(base.id, { task_type: 'scale_up_deduction' }), 'SCALEUP_DEDUCTION_TYPE_LOCKED', '普通任务改成放大类型');
      assert.strictEqual(taskRepository.getTaskById(state.taskId).task_type, 'scale_up_deduction');
      assert.strictEqual(taskRepository.getTaskById(base.id).task_type, 'current_optimization');
      assert.ok(taskRepository.updateTask(state.taskId, { task_type: 'scale_up_deduction', task_name: '放大推演（改名）' }), '同类型写回与普通字段更新不受影响');
      // 克隆放大任务被拒（复制出的普通草稿会带着放大类型绕过放大档案）
      await expectCode(() => taskRepository.cloneTask(state.taskId, 'x', adminId), 'SCALEUP_DEDUCTION_MANUAL_CREATE_FORBIDDEN', '克隆放大任务');
      assert.strictEqual(taskCount(), t0);
      originals.splice(0).reverse().forEach(([object, key, value]) => { object[key] = value; });
    });

    await test('反例⑦ 放大任务不接受文件 / 化验 / 历史库补入（来源混了基准值就分不清）', () => {
      const limsHandoff = require(dist('services', 'lims-lab-handoff'));
      assert.throws(() => limsHandoff.writeLabValuesToTask(db, {
        taskId: state.taskId, processCode: TO, receipt: { batch_id: 1, file_name: 'x.csv', file_sha256: 'a'.repeat(64) },
        selection: { picks: [] }, actor: { user_id: adminId, name: 'x' },
      }), e => e.errorCode === 'SCALEUP_DEDUCTION_TASK_NO_IMPORT', '化验落值');
      const { backfillTaskFromHistorian } = require(dist('services', 'task-historian-backfill-service'));
      assert.throws(() => backfillTaskFromHistorian({ taskId: state.taskId, t0Iso: '2026-01-01T00:00:00Z', intervalMins: 60, actor: { name: 'x', userId: adminId } }),
        e => e.errorCode === 'SCALEUP_DEDUCTION_TASK_NO_IMPORT', '历史库回填');
      const { importTaskTemplateFile } = require(dist('services', 'task-file-import-service'));
      assert.throws(() => importTaskTemplateFile(db, state.taskId, { sheets: [], fileName: 'x.xlsx', sha256: 'b'.repeat(64) }, { userId: adminId, name: 'x' }),
        e => e.errorCode === 'SCALEUP_DEDUCTION_TASK_NO_IMPORT', '模板文件导入');
      const { labReportService } = require(dist('services', 'lab-report-service'));
      assert.throws(() => labReportService.writeToTask(state.taskId, [{ field_code: 's4t_prod', value: 1 }], null),
        e => e.errorCode === 'SCALEUP_DEDUCTION_TASK_NO_IMPORT', '化验报告写任务');
      // 「补进已有任务」：用一份最小的受控事实回执走交接入口
      db.prepare(`INSERT INTO historian_import_batches (file_name,file_sha256,row_count,status,imported_by,imported_at,process_code)
        VALUES ('s4-facts.xlsx', ?, 0, 'facts_imported', 'x', '2026-01-01', ?)`).run('c'.repeat(64), TO);
      const batchId = db.prepare('SELECT MAX(batch_id) AS id FROM historian_import_batches').get().id;
      const { taskImportHandoffService } = require(dist('services', 'task-import-handoff-service'));
      assert.throws(() => taskImportHandoffService.handoff({
        batch_id: batchId, process_code: TO, analysis_purpose: '试', mode: 'attach', task_id: state.taskId,
        actor: { user_id: adminId, name: 'S4 管理员' },
      }), e => e.errorCode === 'SCALEUP_DEDUCTION_TASK_NO_IMPORT', '导入回执补进已有任务');
      const rows = rowsOf(state.taskId);
      assert.ok([...rows.process, ...rows.raw, ...rows.product].every(r => r.data_source === 'scaleup_basis'), '被拒后任务值行仍全是基准值');
    });

    await test('反例⑦ 删项目：已有放大任务 → 转归档不物理删；级联删放大任务连带放大档案（外键不炸）', () => {
      const disposition = scaleupService.getDeletionDisposition(P1);
      assert.strictEqual(disposition.action, 'archive');
      assert.ok(disposition.evidence.deduction_tasks >= 1);
      const res = scaleupService.deleteProject(P1, { name: 'S4', role: 'admin', userId: adminId });
      assert.ok(res.archived, '有放大任务的项目删除请求转为归档');
      assert.ok(db.prepare('SELECT 1 FROM scaleup_projects WHERE id=?').get(P1), '项目行仍在');
    });
    await test('反例⑦b 项目已归档后不能再发起放大推演；级联删放大任务连带放大档案', () => {
      const r = scaleupDeductionService.assess(input(P1, base.id));
      assert.ok(r.blocks.some(b => b.code === 'SCALEUP_PROJECT_NOT_ACTIVE'), JSON.stringify(r.blocks));
      const PD = mkProject('S4级联删除项目', { pc: FROM, basis: '{"volume_m3":1}' }, { pc: TO, basis: '{"volume_m3":4}' });
      const made = scaleupDeductionService.create(input(PD, noMapBase.id), actor);
      assert.ok(db.prepare('SELECT 1 FROM scaleup_deduction_tasks WHERE task_id=?').get(made.task_id));
      const del = taskRepository.deleteTaskWithCascade(made.task_id);
      assert.strictEqual(del.success, true, JSON.stringify(del));
      assert.ok(!db.prepare('SELECT 1 FROM analysis_tasks WHERE id=?').get(made.task_id));
      assert.ok(!db.prepare('SELECT 1 FROM scaleup_deduction_tasks WHERE task_id=?').get(made.task_id), '放大档案随任务一起走');
      assert.ok(db.prepare('SELECT 1 FROM analysis_tasks WHERE id=?').get(noMapBase.id), '基准任务不被连坐');
    });

    // ═══ 前后端就绪判定一致 ═══════════════════════════════════════════════════════════════
    await test('② 前后端就绪分支对同一夹具结论一致（同一份 getTaskDetail 喂两边；覆盖仅有产品层 / 仅有中间产物层 / 无外发 / 全空）', () => {
      const win = loadRenderer(['src/renderer/pages/task-readiness.js'], {}).window;
      assert.strictEqual(typeof win.computeSubmissionReadiness, 'function');
      const PR = mkProject('S4就绪项目', { pc: FROM, basis: '{"volume_m3":1}' }, { pc: TO, basis: '{"volume_m3":4}' });
      const made = scaleupDeductionService.create(input(PR, base.id), actor);
      const id = made.task_id;
      const snapshotRows = () => ({
        proc: db.prepare('SELECT id,actual_value,is_external_send FROM task_process_metric_values WHERE task_id=?').all(id),
        raw: db.prepare('SELECT id,value_number,is_external_send FROM task_raw_material_metric_values WHERE task_id=?').all(id),
        prod: db.prepare('SELECT id,actual_value_number FROM task_product_result_values WHERE task_id=?').all(id),
      });
      const original = snapshotRows();
      const restore = () => {
        original.proc.forEach(r => db.prepare('UPDATE task_process_metric_values SET actual_value=?,is_external_send=? WHERE id=?').run(r.actual_value, r.is_external_send, r.id));
        original.raw.forEach(r => db.prepare('UPDATE task_raw_material_metric_values SET value_number=?,is_external_send=? WHERE id=?').run(r.value_number, r.is_external_send, r.id));
        original.prod.forEach(r => db.prepare('UPDATE task_product_result_values SET actual_value_number=? WHERE id=?').run(r.actual_value_number, r.id));
        db.prepare('DELETE FROM task_stage_result_values WHERE task_id=?').run(id);
      };
      const nullProc = () => db.prepare('UPDATE task_process_metric_values SET actual_value=NULL WHERE task_id=?').run(id);
      const nullRaw = () => db.prepare('UPDATE task_raw_material_metric_values SET value_number=NULL WHERE task_id=?').run(id);
      const nullProd = () => db.prepare('UPDATE task_product_result_values SET actual_value_number=NULL WHERE task_id=?').run(id);
      const noExt = () => { db.prepare('UPDATE task_process_metric_values SET is_external_send=0 WHERE task_id=?').run(id); db.prepare('UPDATE task_raw_material_metric_values SET is_external_send=0 WHERE task_id=?').run(id); };
      const addStage = () => {
        const stageId = db.prepare('SELECT id FROM task_process_stages WHERE task_id=? LIMIT 1').get(id).id;
        db.prepare("INSERT INTO task_stage_result_values (task_id,task_process_stage_id,result_code,result_name,current_value_number) VALUES (?,?,'s4_stage','S4中间量',3.5)").run(id, stageId);
      };
      const scenarios = [
        ['原样', () => {}, true],
        ['全部数值清空', () => { nullProc(); nullRaw(); nullProd(); }, false],
        ['仅有产品层数值（过程 / 原料清空，外发标记仍在）', () => { nullProc(); nullRaw(); }, true],
        ['仅有中间产物层数值（其余清空，外发标记仍在）', () => { nullProc(); nullRaw(); nullProd(); addStage(); }, true],
        ['有数值但没有任何字段允许外发', () => noExt(), false],
        ['仅有原料层数值 + 外发标记', () => { nullProc(); nullProd(); }, true],
        ['仅有过程层数值 + 外发标记', () => { nullRaw(); nullProd(); }, true],
      ];
      for (const [label, mutate, expected] of scenarios) {
        restore(); mutate();
        const detail = processRepository.getTaskDetail(id);
        const front = win.computeSubmissionReadiness(detail);
        const back = taskStateMachine.validateTaskForSubmission(id, 'scale_up_deduction');
        if (process.env.S4_DEBUG) console.log(label, JSON.stringify({ front, back, proc: detail.process_metric_values.map(r => [r.actual_value, r.is_external_send]), raw: detail.raw_material_metrics.map(r => [r.value_number, r.is_external_send]), prod: detail.product_result_values.map(r => r.actual_value_number) }));
        assert.strictEqual(front.ready, back.passed, `${label}：前端 ready=${front.ready}（缺 ${front.missing}）与后端 passed=${back.passed}（${back.errors}）不一致`);
        assert.strictEqual(back.passed, expected, `${label}：期望 ${expected}`);
        if (!front.ready) assert.ok(front.missing.length > 0 && back.errors.length > 0, `${label}：两侧都要给出缺项`);
      }
      // 未知类型兜底口径（原料 + 工艺都要有）与放大推演口径不同——这正是必须各端显式分支的原因
      restore(); nullProc(); nullRaw();
      const detail = processRepository.getTaskDetail(id);
      const asUnknown = JSON.parse(JSON.stringify(detail)); asUnknown.task.task_type = 'some_future_type';
      assert.strictEqual(win.computeSubmissionReadiness(asUnknown).ready, false, '兜底口径下这份数据不齐');
      assert.strictEqual(win.computeSubmissionReadiness(detail).ready, true, '放大推演口径下这份数据已齐（有产品层数值）');
      restore();
    });

    // ═══ 证据口径（S4-2a 复核移交①，S4-2b 落地）══════════════════════════════════════════════
    await test('⑤ 证据口径：evidence_status 标 scaleup_basis（开发 / 正式模式一样，不再冒充 file_source）；值行逐值血缘 SCALEUP_BASIS；证据依据显示放大基准值而非「来源未识别」', () => {
      const detail = processRepository.getTaskDetail(state.taskId);
      assert.strictEqual(detail.task.evidence_status, 'scaleup_basis');
      const basis = detail.task.value_evidence_basis;
      assert.strictEqual(basis.basis, 'scaleup_basis', JSON.stringify(basis));
      assert.strictEqual(basis.unclassified, 0, '不得落进「来源未识别」');
      assert.strictEqual(basis.scaleup_basis, basis.total);
      assert.ok(basis.total >= 4, '过程 1 + 原料 1 + 产品 2 列（当前值 / 实测值）');
      const rowsWithState = [...detail.process_metric_values, ...detail.raw_material_metrics, ...detail.product_result_values];
      assert.ok(rowsWithState.length >= 3 && rowsWithState.every(r => r.evidence_state === 'scaleup_basis'), rowsWithState.map(r => r.evidence_state).join());
      // 逐值血缘：每个有值的格子各一条，来源系统 SCALEUP_BASIS、内部来源、假设值；定位符不带起始级标识
      const lineage = db.prepare("SELECT * FROM data_lineage_records WHERE source_system='SCALEUP_BASIS'").all();
      assert.ok(lineage.length >= 4);
      for (const row of lineage) {
        assert.strictEqual(row.acquisition_source, 'INTERNAL');
        assert.strictEqual(row.value_kind, 'ASSUMED');
        assert.ok(!/s4f_|S4起始|S4保密项目名甲/.test(String(row.source_locator) + String(row.field_code)), '血缘里不带起始级标识');
        assert.ok(/^s4[ts]_/.test(String(row.field_code)), '血缘按目标级字段记：' + JSON.stringify(row));
      }
      const productRow = detail.product_result_values.find(r => r.field_code === 's4t_prod');
      assert.strictEqual(productRow.current_value_number, 88.2, '产品层当前值与实测值取同一个基准值（脱敏管线按当前值走策略，只写实测值会整条被屏蔽）');
      assert.strictEqual(productRow.actual_value_number, 88.2);
    });

    await test('⑤ 正式模式同样：放大任务 evidence_status 仍是 scaleup_basis，不是 file_source（否则会被当文件来源任务进批次事后对齐）', () => {
      const runtime = require(dist('services', 'runtime-mode-service'));
      const another = makeBaseTask(FROM, 'S4另一个基准任务', { process: [['s4f_temp', 171.5]], raw: [['s4f_feed', 91.25]], product: [['s4f_prod', 81.75]] });
      replace(runtime, 'getActiveMode', () => 'PRODUCTION');
      try {
        const PP = mkProject('S4正式模式项目', { pc: FROM, basis: '{"volume_m3":0.001}' }, { pc: TO, basis: '{"volume_m3":0.5}' });
        const res = scaleupDeductionService.create(input(PP, another.id), actor);
        assert.strictEqual(res.reused, false);
        const row = db.prepare('SELECT evidence_status, production_batch_id, runtime_mode FROM analysis_tasks WHERE id=?').get(res.task_id);
        assert.strictEqual(row.evidence_status, 'scaleup_basis');
        assert.strictEqual(row.production_batch_id, null);
        assert.notStrictEqual(row.evidence_status, 'file_source');
      } finally {
        originals.splice(0).reverse().forEach(([object, key, value]) => { object[key] = value; });
      }
    });

    // ═══ 注册面：枚举 / 标签 / 英文 / 常量表 / 提示词 ═══════════════════════════════════════
    await test('⑤ 注册面：枚举与策略模板激活白名单、中文名 + 英文词条、数据编辑器五张常量表与就绪分支都有显式条目', () => {
      assert.ok(Object.values(TaskType).includes('scale_up_deduction'));
      const auditSrc = fs.readFileSync(path.join(root, 'src', 'repositories', 'audit-repository.ts'), 'utf8');
      assert.match(auditSrc, /VALID_ACTIVATION_TASK_TYPES[\s\S]{0,120}Object\.values\(TaskType\)/, '白名单由枚举自动生成');
      const en = fs.readFileSync(path.join(root, 'src', 'renderer', 'locales', 'en.js'), 'utf8');
      assert.ok(/'放大推演':\s*'[^']+'/.test(en), '「放大推演」有英文词条');
      for (const zh of ['放大基准数值（请回到放大推演页重新发起）', '来自放大基准（只读参考）', '★放大基准换算值（不要手改）', '放大基准换算值']) {
        assert.ok(en.includes(`"${zh}"`) || en.includes(`'${zh}'`), `缺英文词条：${zh}`);
      }
      const editor = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-task-data-editor.js'), 'utf8');
      assert.strictEqual((editor.match(/^\s+scale_up_deduction:/gm) || []).length, 5, '数据编辑器按任务类型的五张常量表必须各有放大推演的显式条目');
      const readiness = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'task-readiness.js'), 'utf8');
      assert.match(readiness, /case 'scale_up_deduction':/);
      const machine = fs.readFileSync(path.join(root, 'src', 'services', 'task-state-machine.ts'), 'utf8');
      assert.match(machine, /case 'scale_up_deduction':/);
      for (const rel of ['src/services/outbound/context-builders.ts', 'src/services/prompt-rendering-service.ts']) {
        assert.ok(fs.readFileSync(path.join(root, rel), 'utf8').includes("scale_up_deduction: '放大推演'"), `${rel} 的类型中文名表缺放大推演`);
      }
    });

    await test('⑤ 出厂提示词 r1：模板在、v1 是出厂版本且已激活；只给范围、守安全边界、不引经济词；沿用出厂版本机制', () => {
      const { promptTemplateRepository } = require(dist('repositories', 'prompt-template-repository'));
      require(dist('services', 'seed-data')).initializeSeedData();   // 新库首次播种（initDatabase 本身不播提示词）
      const detail = promptTemplateRepository.getPromptTemplateDetail('scale_up_deduction');
      assert.ok(detail, '新库首次播种应写入 scale_up_deduction 模板');
      assert.strictEqual(detail.task_type, 'scale_up_deduction');
      const version = db.prepare("SELECT * FROM prompt_template_versions WHERE template_code='scale_up_deduction' AND version_no=?").get(detail.active_version_no);
      assert.strictEqual(version.is_system_seed, 1);
      const { latestFactoryVersion } = require(dist('services', 'prompt-factory-service'));
      assert.strictEqual(latestFactoryVersion('scale_up_deduction').revision, 1, '出厂版本号 r1');
      const prompt = version.task_prompt;
      assert.ok(/范围/.test(prompt) && /下限与上限/.test(prompt) && /不得只给一个点值/.test(prompt), '必须只给两端范围');
      assert.ok(/不是目标装置当前的读数/.test(prompt) && /安全边界/.test(prompt) && /放大倍数/.test(prompt));
      assert.ok(/不得编造/.test(prompt), '没有先验证据时不得编造模型数值');
      assert.ok(!/利润|毛利|价值优化|利润最大/.test(prompt), '不引经济词汇');
      assert.strictEqual(version.output_prompt.includes('suggested_range_min'), true, '沿用 V2 输出结构，不改解析器');
      const active = promptTemplateRepository.getActiveTemplate('scale_up_deduction');
      assert.ok(active && active.template_code === 'scale_up_deduction');
    });

    await test('⑥ 脱敏策略模板预绑（S4-2a 复核移交④）：scale_up_deduction 有自己的激活映射（工艺优化模板），不再回退 global；用户停用后不被重播', () => {
      const ar = require(dist('repositories', 'audit-repository')).auditRepository;
      const acts = ar.listTemplateActivations();
      const mine = acts.find(a => a.task_type === 'scale_up_deduction');
      const process = acts.find(a => a.task_type === 'current_optimization');
      const global = acts.find(a => a.task_type === 'global');
      assert.ok(mine, '播种后必须有放大推演自己的激活映射');
      assert.strictEqual(mine.activated_by, 'system_seed');
      assert.strictEqual(mine.template_id, process.template_id, '放大推演外发内容本质是参数调整类 → 工艺优化模板');
      assert.notStrictEqual(mine.template_id, global.template_id, '不是 global 兜底');
      assert.strictEqual(ar.getActiveTemplateIdForTaskType('scale_up_deduction'), mine.template_id);
      // 用户停用 / 改绑后再播种不重播（一次性补种）
      assert.strictEqual(ar.deactivateTemplateForTaskType('scale_up_deduction'), true);
      require(dist('services', 'seed-data')).initializeSeedData();
      assert.ok(!ar.listTemplateActivations().some(a => a.task_type === 'scale_up_deduction'), '用户停用后不得被重播');
      ar.activateTemplateForTaskType('scale_up_deduction', mine.template_id, 'test');   // 还原
    });

    // ═══ IPC：严格 schema / 受控档位令牌 / 许可门 / 实体归属 / preload 出口 ═══════════════════════
    await test('⑥ scaleupDeduction:* 通道：严格 schema（多余字段 / 非法级别 / 缺字段一律拒）、受控档位无令牌被拒、许可门、归属、preload 出口', async () => {
      const handlersLocal = new Map();
      replace(ipcMain, 'handle', (channel, handler) => handlersLocal.set(channel, handler));
      const ctx = context.createIpcContext();
      require(dist('main', 'ipc', 'scaleup')).registerScaleupHandlers(ctx);
      const invoke = (channel, ...args) => { const h = handlersLocal.get(channel); assert.ok(h, '未注册 ' + channel); return h({}, ...args); };
      const asUser = (id, username, display_name, role) => context.setCurrentUser({ id, username, display_name, role });
      const caps = require(dist('main', 'ipc-capabilities'));
      try {
        asUser(adminId, 's4-admin', 'S4 管理员', 'admin');
        const PI = mkProject('S4通道项目', { pc: FROM, basis: '{"volume_m3":2}' }, { pc: TO, basis: '{"volume_m3":6}' });
        // 只读通道
        const assessed = await invoke('scaleupDeduction:assess', input(PI, base.id));
        assert.strictEqual(assessed.ok, true, JSON.stringify(assessed));
        assert.strictEqual(assessed.data.ready, true);
        for (const bad of [
          { ...input(PI, base.id), extra: 1 },                                   // 多余字段
          { ...input(PI, base.id), from_level: 'lab; DROP TABLE x' },            // 非法级别
          { project_id: PI, from_level: 'lab', to_level: 'pilot' },              // 缺基准任务
          { ...input(PI, base.id), base_task_id: '5' },                          // 字符串 id
          { ...input(PI, base.id), project_id: -1 },
        ]) {
          const r = await invoke('scaleupDeduction:assess', bad);
          assert.strictEqual(r.ok, false);
          assert.strictEqual(r.errorCode, 'SCHEMA_VALIDATION_FAILED', JSON.stringify(bad));
        }
        const listed = await invoke('scaleupDeduction:list', { project_id: P1 });
        assert.strictEqual(listed.ok, true);
        assert.ok(listed.data.length >= 1);
        assert.strictEqual((await invoke('scaleupDeduction:list', { project_id: P1, x: 1 })).errorCode, 'SCHEMA_VALIDATION_FAILED');

        // 令牌：受控档位下无令牌必须被拒且零写入；有令牌才过
        caps.bindSecurityProfileResolver(() => 'controlled');
        const t0 = taskCount();
        const denied = await invoke('scaleupDeduction:create', input(PI, base.id));
        assert.strictEqual(denied.ok, false);
        assert.strictEqual(denied.errorCode, 'CAPABILITY_REQUIRED');
        assert.strictEqual(taskCount(), t0, '无令牌不得建任务');
        const token = caps.capabilityManager.issue('scaleup.edit', adminId);
        const created = await invoke('scaleupDeduction:create', input(PI, base.id), token);
        assert.strictEqual(created.ok, true, JSON.stringify(created));
        assert.strictEqual(taskRepository.getTaskById(created.data.task_id).creator_user_id, adminId, '发起人取会话');
        const replay = await invoke('scaleupDeduction:create', input(PI, base.id), token);
        assert.strictEqual(replay.data.reused, true, '令牌 reusable，重放幂等');
        const extra = await invoke('scaleupDeduction:create', { ...input(PI, base.id), created_by_user_id: 1 }, token);
        assert.strictEqual(extra.errorCode, 'SCHEMA_VALIDATION_FAILED', '前端不得传入发起人');
        caps.bindSecurityProfileResolver(() => 'single_user');

        // 许可门：三通道都先过 requireFeatureIfLicensed('scaleup')，被拒时零写入
        const license = require(dist('services', 'license-service')).licenseService;
        const t1 = taskCount();
        replace(license, 'requireFeatureIfLicensed', () => { throw Object.assign(new Error('需要许可证'), { errorCode: 'LICENSE_REQUIRED' }); });
        for (const [channel, payload] of [['scaleupDeduction:assess', input(PI, base.id)], ['scaleupDeduction:create', input(PI, noMapBase.id)], ['scaleupDeduction:list', { project_id: P1 }]]) {
          const r = await invoke(channel, payload, caps.capabilityManager.issue('scaleup.edit', adminId));
          assert.strictEqual(r.ok, false, channel);
          assert.strictEqual(r.errorCode, 'LICENSE_REQUIRED', channel);
        }
        assert.strictEqual(taskCount(), t1, '许可门拒绝后零写入');

        // 实体归属：operator 读不到别人的基准任务
        originals.splice(0).reverse().forEach(([object, key, value]) => { object[key] = value; });
        replace(ipcMain, 'handle', (channel, handler) => handlersLocal.set(channel, handler));
        asUser(operatorId, 's4-operator', 'S4 操作员', 'operator');
        const foreign = await invoke('scaleupDeduction:assess', input(PI, base.id));
        assert.strictEqual(foreign.ok, false);
        assert.strictEqual(foreign.errorCode, 'ENTITY_ACCESS_DENIED', '别人的基准任务不可读');
      } finally {
        caps.bindSecurityProfileResolver(() => 'single_user');
        originals.splice(0).reverse().forEach(([object, key, value]) => { object[key] = value; });
      }
      // 策略表与 preload
      const policies = caps.IPC_POLICIES;
      assert.strictEqual(policies['scaleupDeduction:create'].capabilityOp, 'scaleup.edit');
      assert.strictEqual(policies['scaleupDeduction:create'].stepUp, 'session');
      assert.strictEqual(policies['scaleupDeduction:create'].auth, 'login');
      for (const ch of ['scaleupDeduction:assess', 'scaleupDeduction:list']) assert.strictEqual(policies[ch].auth, 'login');
      const preload = fs.readFileSync(path.join(root, 'src', 'main', 'preload.ts'), 'utf8');
      assert.match(preload, /scaleupDeduction: \{[\s\S]*?assess:[\s\S]*?'scaleupDeduction:assess'[\s\S]*?create: \(params: unknown, token\?: string\) => ipcRenderer\.invoke\('scaleupDeduction:create', params, token\)[\s\S]*?list:/, 'preload 有出口且建任务透传令牌');
      const ipcSrc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'scaleup.ts'), 'utf8');
      assert.match(ipcSrc, /DeductionInputSchema = z\.object\(\{[\s\S]*?\}\)\.strict\(\)/, '严格 schema');
    });
  } finally {
    originals.splice(0).reverse().forEach(([object, key, value]) => { try { object[key] = value; } catch (_) {} });
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
  console.log(`\nV6.8 S4-2a 放大推演任务骨架：${passed} 通过，${failed} 失败`);
  app.exit(failed === 0 && passed > 0 ? 0 : 1);
}

app.whenReady().then(main).catch(error => { console.error(error); app.exit(1); });
