'use strict';

/* V6.1 R4：operator 授权流水线可达、管理能力继续闭锁、admin 分派任务可继续。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

// V6.4 O64-3 收口时补：本文件的静态断言在模块顶层执行，一旦失败 Electron 会打出
// “App threw an error during load”后**挂住不退出**——整条 verify 表现为卡死而不是失败，
// 比单纯的红更难归因（本轮就在这里卡了一次）。改为显式落非零退出码。
process.on('uncaughtException', (error) => {
  console.error(String((error && error.stack) || error));
  process.exit(1);
});

// TC61-ROLE-001：数据接入进入 operator 页面白名单，直达不再被配置页总闸误拦。
const appSource = read('src/renderer/app.js');
const operatorPages = appSource.match(/var OPERATOR_VISIBLE_PAGES = \[([\s\S]*?)\];/)?.[1] || '';
assert(operatorPages.includes("'page-data-gateway'"), 'operator 必须能进入数据接入连续流水线');

// TC61-ROLE-002/003：operator 只能走低干预视图；高级数据工具、DXF、字典与管理写不放宽。
const gatewaySource = read('src/renderer/pages/page-data-gateway.js');
assert(/if \(!isAdmin\) _dgPipelineView = 'operator'/.test(gatewaySource),
  'operator 进入数据接入时必须 fail closed 到低干预流水线');
assert(/if \(!_dgIsAdmin\(\) && view === 'pipeline'\)[\s\S]{0,180}_dgPipelineView = 'operator'/.test(gatewaySource),
  'operator 直接调用六步管理视图 action 也必须回退');
assert(/isAdmin && _dgAdvancedMode/.test(gatewaySource) && /高级数据工具/.test(gatewaySource),
  '高级数据工具必须继续由 admin 闸控制');
for (const page of ['page-process-graph', 'page-rules-center']) {
  assert(!operatorPages.includes(`'${page}'`), `${page} 不得加入 operator 页面白名单`);
}
const historianIpc = read('src/main/ipc/historian.ts');
for (const channel of [
  'historian:deleteBatch',
  'historian:upsertMapping',
  'historian:deleteMapping',
  'historian:importMappingsCsv',
  'historian:saveMappingTemplate',
  'historian:deleteMappingTemplate',
]) {
  const start = historianIpc.indexOf(`ipcMain.handle('${channel}'`);
  assert(start >= 0, `${channel} handler 缺失`);
  assert(/requireAdmin\(\)/.test(historianIpc.slice(start, start + 360)),
    `${channel} 必须继续由服务端 admin 鉴权阻断`);
}
assert(/ADMIN_ONLY_CAPABILITY_OPS[\s\S]{0,500}'graph\.edit'/.test(read('src/main/ipc/auth.ts')),
  'graph.edit / DXF 能力令牌必须继续仅限 admin');
assert(/const authorize = \(token: unknown\)[\s\S]{0,260}ctx\.requireAdmin\(\)/.test(
  read('src/main/ipc/batch-assembly.ts'),
), '批次事实修改/确认不得因 R4 放开页面而移除 admin 服务端闸');

// TC61-ROLE-006：无可见回执/批次给出授权或数据缺口，不展示必失败表单。
const pipelineShell = read('src/renderer/pages/data-gateway/pipeline-shell.js');
const taskCenter = read('src/renderer/pages/page-task-center.js');
assert(/当前授权范围内暂无可见的文件导入回执/.test(pipelineShell)
  && /联系管理员核对授权范围/.test(pipelineShell),
'无可见回执必须说明授权/数据缺口');
assert(/当前授权范围内暂无可用的已确认生产批次/.test(taskCenter)
  && /核对工艺授权或任务分派/.test(taskCenter),
'无可见批次必须说明授权/分派缺口');

app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v61-r4-'));
  let database;
  try {
    app.setPath('userData', dir);
    // 无已确认批次时只能回到文件来源路径，不能伪造生产批次或直接进入提交。
    for(const reply of [{ok:true,data:[]},{ok:true,data:[{id:7,status:'draft'}]},{ok:false}]){
      let reads=0;
      const ui = require('./helpers/renderer-vm').loadRenderer(['src/renderer/pages/page-task-center.js'],{
        currentPage:'page-task-center',currentUserInfo:{id:1,role:'operator'},
        document:{getElementById:()=>null},window:{api:{
          runtime:{getMode:async()=>({ok:true,data:{mode:'PRODUCTION'}})},
          batchLineage:{list:async()=>{reads++; return reply;}},
        }},
      });
      await ui.call('showCreateTaskModal','production_batch');
      assert.strictEqual(reads,1);
      assert.strictEqual(ui.modals.length,1);
      const {body,footer}=ui.modals[0];
      assert.match(body,/当前授权范围内暂无可用的已确认生产批次/);
      assert.match(footer,/task\.createFileSourceTask/);
      assert.doesNotMatch(body+footer,/ctProductionBatch|ctCreateSubmit|data-act="task\.createTask"/);
    }

    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'r4.db'));
    const db = database.getDatabase();
    const guard = require(path.join(root, 'dist', 'main', 'entity-access-guard'));
    const { productionBatchAccessService } = require(
      path.join(root, 'dist', 'services', 'production-batch-access-service'),
    );
    const { taskRepository } = require(path.join(root, 'dist', 'repositories', 'task-repository'));
    const { TaskType, TaskSource, ConfidentialityLevel } = require(
      path.join(root, 'dist', 'shared', 'enums'),
    );
    const now = '2026-07-30T00:00:00.000Z';

    const addUser = (username, role) => Number(db.prepare(`INSERT INTO users
      (username,display_name,password_hash,role,is_active,created_at)
      VALUES (?,?,?, ?,1,?)`).run(username, username, 'test-only-hash', role, now).lastInsertRowid);
    const adminId = addUser('r4-admin', 'admin');
    const operatorAId = addUser('r4-op-a', 'operator');
    const operatorBId = addUser('r4-op-b', 'operator');
    const plantOnlyOperatorId = addUser('r4-op-plant', 'operator');
    db.prepare(`INSERT INTO user_access_scopes
      (user_id,process_code,granted_by_user_id,created_at) VALUES (?,?,?,?)`)
      .run(operatorAId, 'R4-PC-A', adminId, now);
    db.prepare(`INSERT INTO user_access_scopes
      (user_id,process_code,granted_by_user_id,created_at) VALUES (?,?,?,?)`)
      .run(operatorBId, 'R4-PC-B', adminId, now);
    db.prepare(`INSERT INTO user_access_scopes
      (user_id,plant_code,granted_by_user_id,created_at) VALUES (?,?,?,?)`)
      .run(plantOnlyOperatorId, 'R4-PLANT', adminId, now);

    const insertReceipt = db.prepare(`INSERT INTO historian_import_batches
      (file_name,file_sha256,row_count,status,imported_by,imported_at,process_code)
      VALUES (?,?,1,'imported',?,?,?)`);
    const receiptA = Number(insertReceipt.run('a.csv', 'a'.repeat(64), 'r4-admin', now, 'R4-PC-A').lastInsertRowid);
    const receiptB = Number(insertReceipt.run('b.csv', 'b'.repeat(64), 'r4-admin', now, 'R4-PC-B').lastInsertRowid);
    const receiptUnknown = Number(insertReceipt.run('unknown.csv', 'c'.repeat(64), 'r4-admin', now, null).lastInsertRowid);

    const admin = { id: adminId, username: 'r4-admin', display_name: 'r4-admin', role: 'admin' };
    const operatorA = { id: operatorAId, username: 'r4-op-a', display_name: 'r4-op-a', role: 'operator' };
    const plantOnlyOperator = {
      id: plantOnlyOperatorId, username: 'r4-op-plant', display_name: 'r4-op-plant', role: 'operator',
    };

    // TC61-ROLE-002：工艺和回执列表只保留 operator 的授权范围；无工艺归属回执 fail closed。
    assert.deepStrictEqual(
      productionBatchAccessService.filterProcesses(operatorA, [
        { process_code: 'R4-PC-A', process_name: 'A' },
        { process_code: 'R4-PC-B', process_name: 'B' },
      ]).map(row => row.process_code),
      ['R4-PC-A'],
    );
    const visibleReceipts = productionBatchAccessService.filterImportBatches(operatorA, [
      { batch_id: receiptA, process_code: 'R4-PC-A' },
      { batch_id: receiptB, process_code: 'R4-PC-B' },
      { batch_id: receiptUnknown, process_code: null },
    ]);
    assert.deepStrictEqual(visibleReceipts.map(row => row.batch_id), [receiptA]);
    productionBatchAccessService.assertImportBatch(operatorA, receiptA);
    assert.throws(
      () => productionBatchAccessService.assertImportBatch(operatorA, receiptB),
      error => error && error.errorCode === 'ENTITY_ACCESS_DENIED',
    );
    assert.throws(
      () => productionBatchAccessService.assertImportBatch(operatorA, receiptUnknown),
      error => error && error.errorCode === 'ENTITY_ACCESS_DENIED',
    );
    assert.throws(
      () => productionBatchAccessService.assertImportBatch(plantOnlyOperator, receiptA),
      error => error && error.errorCode === 'ENTITY_ACCESS_DENIED',
      'process-only import receipts cannot be authorized from an unrelated plant-only scope',
    );
    productionBatchAccessService.assertImportBatch(admin, receiptB);

    // TC61-ROLE-004/005：admin 代建并显式分派后，operator 可见且统一实体守卫允许继续读写。
    const task = taskRepository.createTask({
      task_name: 'R4 assigned task',
      task_type: TaskType.CURRENT_OPTIMIZATION,
      task_source: TaskSource.MANUAL_CREATE,
      confidentiality_level: ConfidentialityLevel.NORMAL,
      target_summary: 'assigned by admin',
      creator_name: 'r4-admin',
      creator_user_id: adminId,
    });
    db.prepare(`UPDATE analysis_tasks
      SET responsible_user_id=?,executor_user_id=? WHERE id=?`)
      .run(operatorAId, operatorAId, task.id);
    const visibleTasks = taskRepository.listTasks({ access_user_id: operatorAId, limit: 20, offset: 0 });
    assert(visibleTasks.tasks.some(row => row.id === task.id), '被分派任务必须出现在 operator 列表');
    assert(['owner', 'assignment'].includes(guard.assertEntityAccess(operatorA, 'task', task.id, 'read').reason));
    assert(['owner', 'assignment'].includes(guard.assertEntityAccess(operatorA, 'task', task.id, 'write').reason));
    assert(['owner', 'assignment'].includes(guard.assertEntityAccess(operatorA, 'task', task.id, 'execute').reason));
    taskRepository.updateTask(task.id, { target_summary: 'operator continued' });
    assert.strictEqual(taskRepository.getTaskById(task.id).target_summary, 'operator continued');

    console.log('V6.1 R4 role closure checks passed');
  } finally {
    try { database && database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => {
  console.error(error);
  app.exit(1);
});
