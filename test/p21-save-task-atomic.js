'use strict';

/*
 * P2-1 步骤 C 补测：process:saveTaskDataAtomic 事务网。
 * 背景：docs/交付文档/IPC未消费入口评审结论.md D 桶——该接口整树事务写入
 * （process-repository.ts:709，失败整体回滚）+ assertTaskAccess P0 鉴权，
 * 但渲染层零调用、测试零覆盖。本文件补上这张网，前端切换是独立的下一步。
 *
 * 覆盖：
 *   S-ATOM-1 成功路径 + 七类 counts 与实际入库行数一致
 *   S-ATOM-2 🔴 回滚——事务中途失败，七类表全部无残留（核心价值）
 *   S-ATOM-3 嵌套归属——多 area/多 stage/多 unit 场景下 metrics 挂到正确的 unit/stage（不只验计数，验外键归属）
 *   S-ATOM-4 鉴权——越权 taskId 被 assertTaskAccess 拦截
 *   S-ATOM-5 ⚠ 语义存档——纯 INSERT 累加语义（非 upsert/replace），同一 payload 调用两次行数翻倍
 *
 * ⚠ 语义警告（写给未来切前端的人）：saveTaskDataAtomic 是纯 INSERT 累加语义，
 * 不是 upsert/replace。这与编辑器现有的逐值 updateMetricValue（幂等 UPDATE）语义不同。
 * 前端切换到本接口时必须先处理重复写入问题，不能直接把现有「保存」按钮的调用替换成它，
 * 否则每次点保存都会在原有基础上再插一份重复数据。
 */
const assert = require('assert');
const { app, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..');
  const dist = (...parts) => path.join(root, 'dist', ...parts);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-p21-save-atomic-'));
  let database;
  const originalHandle = ipcMain.handle;
  let passCount = 0;

  const step = (label, fn) => {
    fn();
    passCount++;
    console.log('  PASS: ' + label);
  };

  try {
    app.setPath('userData', dir);
    database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 'p21-save-atomic.db'));
    const db = database.getDatabase();

    const processRepo = require(dist('repositories', 'process-repository')).processRepository;
    const taskRepo = require(dist('repositories', 'task-repository')).taskRepository;
    const userRepo = require(dist('repositories', 'user-repository')).userRepository;
    const ipcCtxMod = require(dist('main', 'ipc-context'));
    const enums = require(dist('shared', 'enums'));
    const ctx = ipcCtxMod.createIpcContext();

    const stamp = Date.now();
    const mkUser = (uname, dname) => userRepo.create({ username: uname, display_name: dname, password_hash: 'x'.repeat(20), role: 'operator' });
    const mkTask = (name, uid) => taskRepo.createTask({
      task_name: name, task_type: enums.TaskType.CURRENT_OPTIMIZATION,
      task_source: enums.TaskSource.MANUAL_CREATE, confidentiality_level: enums.ConfidentialityLevel.NORMAL,
      target_summary: 't', creator_name: 'p21-disp', creator_user_id: uid,
    });

    const uA = mkUser('p21_a_' + stamp, 'P21OwnerA');
    const uB = mkUser('p21_b_' + stamp, 'P21OwnerB');

    // 七类表统一读取工具
    const TABLES = [
      'task_raw_materials', 'task_raw_material_metric_values', 'task_device_areas',
      'task_process_stages', 'task_process_units', 'task_process_metric_values',
      'task_stage_result_values', 'task_product_result_values',
    ];
    const countAll = (taskId) => {
      const out = {};
      for (const tbl of TABLES) {
        out[tbl] = db.prepare(`SELECT COUNT(*) AS n FROM ${tbl} WHERE task_id = ?`).get(taskId).n;
      }
      return out;
    };

    // 构造一个含多 area(2) / 多 stage(共3) / 多 unit(共4) 的整树 payload，
    // 每个 unit 的 metrics 用可辨识的 field_code 命名，便于 S-ATOM-3 反查归属。
    const buildFullPayload = () => ({
      raw_materials: [
        {
          material: { material_type_code: 'RM1', material_type_name: '原料1', is_replaceable: false },
          metrics: [{ field_code: 'rm_moisture', field_name: '水分', value_number: 1.2 }],
        },
      ],
      device_areas: [
        {
          area: { area_code: 'AREA_A', area_name: '区域A', area_index: 1 },
          stages: [
            {
              stage: { stage_code: 'STAGE_A1', stage_name: '阶段A1', stage_index: 1 },
              units: [
                {
                  unit: { unit_code: 'UNIT_A1U1', unit_name: '单元A1U1', unit_type: 'reactor', unit_index: 1, is_key_unit: false },
                  metrics: [{ field_code: 'f_a1u1', field_name: '字段A1U1', actual_value: 100 }],
                  stage_results: [{ result_code: 'R_A1U1', result_name: '结果A1U1', current_value_number: 5 }],
                },
                {
                  unit: { unit_code: 'UNIT_A1U2', unit_name: '单元A1U2', unit_type: 'reactor', unit_index: 2, is_key_unit: false },
                  metrics: [{ field_code: 'f_a1u2', field_name: '字段A1U2', actual_value: 200 }],
                },
              ],
            },
          ],
        },
        {
          area: { area_code: 'AREA_B', area_name: '区域B', area_index: 2 },
          stages: [
            {
              stage: { stage_code: 'STAGE_B1', stage_name: '阶段B1', stage_index: 1 },
              units: [
                {
                  unit: { unit_code: 'UNIT_B1U1', unit_name: '单元B1U1', unit_type: 'tower', unit_index: 1, is_key_unit: true },
                  metrics: [{ field_code: 'f_b1u1', field_name: '字段B1U1', actual_value: 300 }],
                },
              ],
            },
            {
              stage: { stage_code: 'STAGE_B2', stage_name: '阶段B2', stage_index: 2 },
              units: [
                {
                  unit: { unit_code: 'UNIT_B2U1', unit_name: '单元B2U1', unit_type: 'tower', unit_index: 1, is_key_unit: false },
                  metrics: [{ field_code: 'f_b2u1', field_name: '字段B2U1', actual_value: 400 }],
                },
              ],
            },
          ],
        },
      ],
      product_results: [{ field_code: 'p_yield', field_name: '收率', actual_value_number: 80 }],
    });

    // ── S-ATOM-1 成功路径 + counts ──────────────────────────────────────────
    let tSuccess;
    step('S-ATOM-1a saveTaskDataAtomic 成功并返回正确 counts', () => {
      tSuccess = mkTask('P21-success', uA.id);
      const payload = buildFullPayload();
      const result = processRepo.saveTaskDataAtomic(tSuccess.id, payload);
      assert.strictEqual(result.success, true);
      assert.deepStrictEqual(result.counts, {
        // 注：counts.metrics 仅统计 device_areas→stages→units→metrics 这条链路（工艺参数），
        // 不含 raw_materials.metrics（原料化验指标另计入 raw，无独立计数字段）。
        raw: 1, areas: 2, stages: 3, units: 4, metrics: 4, stage_results: 1, products: 1,
      }, 'counts 应与 payload 结构精确对应');
    });

    step('S-ATOM-1b counts 与实际入库行数逐表一致', () => {
      const actual = countAll(tSuccess.id);
      assert.strictEqual(actual.task_raw_materials, 1);
      assert.strictEqual(actual.task_raw_material_metric_values, 1);
      assert.strictEqual(actual.task_device_areas, 2);
      assert.strictEqual(actual.task_process_stages, 3);
      assert.strictEqual(actual.task_process_units, 4);
      assert.strictEqual(actual.task_process_metric_values, 4);
      assert.strictEqual(actual.task_stage_result_values, 1);
      assert.strictEqual(actual.task_product_result_values, 1);
    });

    // ── S-ATOM-3 嵌套归属：验外键，不只验计数 ───────────────────────────────
    step('S-ATOM-3 多 area/多 stage/多 unit 场景下 metrics 挂到正确的 unit 与 stage（外键归属）', () => {
      const getAreaId = (code) => db.prepare('SELECT id FROM task_device_areas WHERE task_id=? AND area_code=?').get(tSuccess.id, code).id;
      const getStageId = (code) => db.prepare('SELECT id FROM task_process_stages WHERE task_id=? AND stage_code=?').get(tSuccess.id, code).id;
      const getUnitId = (code) => db.prepare('SELECT id FROM task_process_units WHERE task_id=? AND unit_code=?').get(tSuccess.id, code).id;
      const getMetric = (fieldCode) => db.prepare('SELECT * FROM task_process_metric_values WHERE task_id=? AND field_code=?').get(tSuccess.id, fieldCode);

      const areaAId = getAreaId('AREA_A');
      const areaBId = getAreaId('AREA_B');
      const stageA1Id = getStageId('STAGE_A1');
      const stageB1Id = getStageId('STAGE_B1');
      const stageB2Id = getStageId('STAGE_B2');
      const unitA1U1Id = getUnitId('UNIT_A1U1');
      const unitA1U2Id = getUnitId('UNIT_A1U2');
      const unitB1U1Id = getUnitId('UNIT_B1U1');
      const unitB2U1Id = getUnitId('UNIT_B2U1');

      // stage → area 归属正确
      assert.strictEqual(db.prepare('SELECT task_device_area_id FROM task_process_stages WHERE id=?').get(stageA1Id).task_device_area_id, areaAId);
      assert.strictEqual(db.prepare('SELECT task_device_area_id FROM task_process_stages WHERE id=?').get(stageB1Id).task_device_area_id, areaBId);
      assert.strictEqual(db.prepare('SELECT task_device_area_id FROM task_process_stages WHERE id=?').get(stageB2Id).task_device_area_id, areaBId);

      // unit → stage 归属正确
      assert.strictEqual(db.prepare('SELECT task_process_stage_id FROM task_process_units WHERE id=?').get(unitA1U1Id).task_process_stage_id, stageA1Id);
      assert.strictEqual(db.prepare('SELECT task_process_stage_id FROM task_process_units WHERE id=?').get(unitA1U2Id).task_process_stage_id, stageA1Id);
      assert.strictEqual(db.prepare('SELECT task_process_stage_id FROM task_process_units WHERE id=?').get(unitB1U1Id).task_process_stage_id, stageB1Id);
      assert.strictEqual(db.prepare('SELECT task_process_stage_id FROM task_process_units WHERE id=?').get(unitB2U1Id).task_process_stage_id, stageB2Id);

      // metric → unit + stage 双重归属正确（核心脆弱点：INSERT 无删除下"取最后一条"的 id 反查是否踩对）
      const mA1U1 = getMetric('f_a1u1'); assert.strictEqual(mA1U1.task_process_unit_id, unitA1U1Id); assert.strictEqual(mA1U1.task_process_stage_id, stageA1Id);
      const mA1U2 = getMetric('f_a1u2'); assert.strictEqual(mA1U2.task_process_unit_id, unitA1U2Id); assert.strictEqual(mA1U2.task_process_stage_id, stageA1Id);
      const mB1U1 = getMetric('f_b1u1'); assert.strictEqual(mB1U1.task_process_unit_id, unitB1U1Id); assert.strictEqual(mB1U1.task_process_stage_id, stageB1Id);
      const mB2U1 = getMetric('f_b2u1'); assert.strictEqual(mB2U1.task_process_unit_id, unitB2U1Id); assert.strictEqual(mB2U1.task_process_stage_id, stageB2Id);

      // stage_result 也应挂到正确的 stage
      const sr = db.prepare('SELECT task_process_stage_id FROM task_stage_result_values WHERE task_id=? AND result_code=?').get(tSuccess.id, 'R_A1U1');
      assert.strictEqual(sr.task_process_stage_id, stageA1Id);
    });

    // ── S-ATOM-2 🔴 回滚（核心价值）────────────────────────────────────────
    step('S-ATOM-2 事务中途失败（product_results.field_name 违反 NOT NULL）→ 七类表全部无残留', () => {
      const tRollback = mkTask('P21-rollback', uA.id);
      const before = countAll(tRollback.id);
      TABLES.forEach((tbl) => assert.strictEqual(before[tbl], 0, `${tbl} 初始应为空`));

      const payload = buildFullPayload();
      // 破坏最后一步：product_results 缺 field_name（NOT NULL 列），此时 raw/areas/stages/units/metrics/stage_results
      // 均已在同一 db.transaction() 内插入成功，若事务保护失效将在此表现为"前六类有残留、仅 product 表为空"。
      payload.product_results = [{ field_code: 'p_yield', field_name: null, actual_value_number: 80 }];

      let threw = false;
      let thrownErr = null;
      try {
        processRepo.saveTaskDataAtomic(tRollback.id, payload);
      } catch (e) {
        threw = true;
        thrownErr = e;
      }
      assert.strictEqual(threw, true, 'NOT NULL 违反应导致抛错（非静默吞掉）');
      assert(thrownErr && /NOT NULL/i.test(String(thrownErr.message || thrownErr)), '错误应为 NOT NULL 约束违反: ' + thrownErr);

      const after = countAll(tRollback.id);
      TABLES.forEach((tbl) => assert.strictEqual(after[tbl], 0, `🔴 回滚失败：${tbl} 残留 ${after[tbl]} 行，事务保护未生效`));
    });

    // ── S-ATOM-4 鉴权 ─────────────────────────────────────────────────────
    step('S-ATOM-4 越权 taskId 被 assertTaskAccess 拦截（IPC handler 真实鉴权路径）', () => {
      const tOwnedByA = mkTask('P21-access-owned-by-a', uA.id);

      // 走真实 registerProcessHandlers 注册的 handler（与 process.ts:74-77 完全一致的鉴权代码路径）
      const handlers = new Map();
      ipcMain.handle = (channel, handler) => { handlers.set(channel, handler); };
      const { registerProcessHandlers } = require(dist('main', 'ipc', 'process'));
      registerProcessHandlers(ctx);
      ipcMain.handle = originalHandle;

      const handler = handlers.get('process:saveTaskDataAtomic');
      assert(typeof handler === 'function', 'process:saveTaskDataAtomic handler 应已注册');

      // operator B 越权访问 A 的任务 → 应抛错，且不应触发底层写入
      ipcCtxMod.setCurrentUser({ id: uB.id, username: 'p21b', display_name: 'P21OwnerB', role: 'operator' });
      let threwForB = false;
      try {
        handler({}, tOwnedByA.id, { raw_materials: [{ material: { material_type_code: 'X', material_type_name: 'X' } }] });
      } catch (e) {
        threwForB = true;
      }
      assert.strictEqual(threwForB, true, 'operator B 访问 A 的任务应被 assertTaskAccess 拒绝');
      assert.strictEqual(countAll(tOwnedByA.id).task_raw_materials, 0, '越权调用不应有任何写入落库');

      // operator A（本人）应放行
      ipcCtxMod.setCurrentUser({ id: uA.id, username: 'p21a', display_name: 'P21OwnerA', role: 'operator' });
      let threwForA = false;
      try {
        handler({}, tOwnedByA.id, { raw_materials: [{ material: { material_type_code: 'X', material_type_name: 'X' } }] });
      } catch (e) {
        threwForA = true;
      }
      assert.strictEqual(threwForA, false, '任务所有者本人应放行');
      assert.strictEqual(countAll(tOwnedByA.id).task_raw_materials, 1, '所有者调用应成功写入');

      ipcCtxMod.setCurrentUser(null);
    });

    // ── S-ATOM-5 ⚠ 语义存档：纯 INSERT 累加，非 upsert ──────────────────────
    step('S-ATOM-5 ⚠ 同一 payload 调用两次 → 行数翻倍（纯 INSERT 累加语义，非 upsert/replace）', () => {
      const tDup = mkTask('P21-append-only-semantics', uA.id);
      const payload = buildFullPayload();

      const r1 = processRepo.saveTaskDataAtomic(tDup.id, payload);
      assert.strictEqual(r1.success, true);
      const afterFirst = countAll(tDup.id);

      const r2 = processRepo.saveTaskDataAtomic(tDup.id, buildFullPayload());
      assert.strictEqual(r2.success, true);
      const afterSecond = countAll(tDup.id);

      TABLES.forEach((tbl) => {
        assert.strictEqual(
          afterSecond[tbl], afterFirst[tbl] * 2,
          `⚠ 语义警告核实：${tbl} 二次调用后应恰好翻倍（当前 first=${afterFirst[tbl]} second=${afterSecond[tbl]}）。` +
          `这证明 saveTaskDataAtomic 是纯 INSERT 累加语义，不是 upsert/replace —— 与编辑器现有` +
          `逐值 updateMetricValue（幂等 UPDATE）语义不同。前端切换到本接口时必须先在调用方处理` +
          `"重复提交/重复保存"去重或改造为先清空再整树写入，不能直接替换现有保存按钮的调用，` +
          `否则每次点保存都会在原有基础上再叠一份重复数据。`
        );
      });
    });

    console.log(`\nP2-1 saveTaskDataAtomic 测试网通过：${passCount} 项断言段全部 PASS`);
  } finally {
    ipcMain.handle = originalHandle;
    try { require(dist('main', 'ipc-context')).setCurrentUser(null); } catch (_) {}
    try { database && database.closeDatabase(); } catch (_) {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
}).then(() => app.quit()).catch((error) => {
  console.error(error);
  // ⚠ 必须用 app.exit(1)：Electron 下 app.quit() 会吞掉 process.exitCode，
  // 断言失败也会以 exit 0 收场，导致本测试段在 verify 链中形同虚设（2026-07-18 实测确认）。
  app.exit(1);
});
