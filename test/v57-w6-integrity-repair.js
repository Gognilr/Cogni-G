'use strict';

/* V5.7 W6：引用完整性异常必须进入可恢复的只读修复态，不能用自动删除“修复”。 */
const assert = require('assert');
const { app, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..');
  const dist = (...parts) => path.join(root, 'dist', ...parts);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-w6-integrity-'));
  let database;
  const originalHandle = ipcMain.handle;
  try {
    app.setPath('userData', dir);
    database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 'w6-integrity.db'));
    const db = database.getDatabase();
    const integrity = require(dist('services', 'referential-integrity-service')).referentialIntegrityService;
    const authGate = require(dist('main', 'ipc-auth-gate'));
    const context = require(dist('main', 'ipc-context'));
    const integrityIpc = require(dist('main', 'ipc', 'integrity'));

    // 健康库不得误入修复态。
    const healthy = integrity.refreshRepairMode();
    assert.strictEqual(healthy.repair_mode.active, false, '无孤儿时不得启用修复态');
    assert.strictEqual(integrity.getRepairModeStatus().active, false);

    // 使用真实业务表构造逻辑孤儿；扫描前后记录均存在，证明没有隐式自动删除。
    db.pragma('foreign_keys = OFF');
    const orphanId = Number(db.prepare("INSERT INTO scaleup_levels (project_id, level, dataset_note) VALUES (99112233, 'lab', 'W6 orphan fixture')").run().lastInsertRowid);
    db.pragma('foreign_keys = ON');
    const before = db.prepare('SELECT COUNT(*) AS n FROM scaleup_levels WHERE id=?').get(orphanId).n;
    const damaged = integrity.refreshRepairMode(10);
    const relation = damaged.relations.find(item => item.child_table === 'scaleup_levels' && item.child_column === 'project_id' && item.parent_table === 'scaleup_projects');
    assert(relation && relation.count === 1 && relation.rows.some(row => row.child_id === orphanId), '必须报告 scaleup 逻辑孤儿');
    assert.strictEqual(damaged.repair_mode.active, true);
    assert.strictEqual(damaged.repair_mode.new_decisions_blocked, true);
    assert.strictEqual(before, db.prepare('SELECT COUNT(*) AS n FROM scaleup_levels WHERE id=?').get(orphanId).n, '扫描不得删除孤儿');

    // 捕获经过真实 withAuthGate 的 handler：备份允许，新决策写入必须被阻断。
    const handlers = new Map();
    ipcMain.handle = (channel, handler) => { handlers.set(channel, handler); };
    let backupWrites = 0;
    let decisionWrites = 0;
    authGate.withAuthGate(() => {
      ipcMain.handle('backup:create', () => { backupWrites += 1; return { backup: true }; });
      ipcMain.handle('task:create', () => { decisionWrites += 1; return { decision: true }; });
      integrityIpc.registerIntegrityHandlers(context.createIpcContext());
    });
    ipcMain.handle = originalHandle;
    context.setCurrentUser({ id: 5706, username: 'w6-admin', display_name: 'W6 Admin', role: 'admin' });

    const backup = handlers.get('backup:create')({});
    assert.deepStrictEqual(backup, { backup: true }, '修复态必须允许完整库备份');
    assert.strictEqual(backupWrites, 1);
    const blocked = handlers.get('task:create')({});
    assert.strictEqual(blocked.ok, false, '修复态必须阻断新决策写入');
    assert.strictEqual(blocked.errorCode, 'DATABASE_REPAIR_MODE');
    assert.strictEqual(decisionWrites, 0, '阻断必须发生在业务写入前');

    const reportResponse = handlers.get('integrity:orphanReport')({}, 10);
    assert.strictEqual(reportResponse.ok, true, '修复态必须仍可导出报告');
    assert(reportResponse.data.markdown.includes('scaleup_levels.project_id'), '报告必须列明受影响关系');
    assert(reportResponse.data.markdown.includes('只读'), '报告必须标注只读修复边界');
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM scaleup_levels WHERE id=?').get(orphanId).n, 1, '报告生成不得删除记录');

    // 模拟管理员按报告人工修复：网关不会自动解锁，必须复检后才恢复写入。
    db.prepare('DELETE FROM scaleup_levels WHERE id=?').run(orphanId);
    assert.strictEqual(integrity.getRepairModeStatus().active, true, '人工修复后必须复检才能解除修复态');
    const refreshed = handlers.get('integrity:refreshRepairMode')({}, 10);
    assert.strictEqual(refreshed.ok, true);
    assert.strictEqual(refreshed.data.repair_mode.active, false, '无孤儿复检后必须解除修复态');
    const allowed = handlers.get('task:create')({});
    assert.deepStrictEqual(allowed, { decision: true }, '解除后应恢复正常写入');
    assert.strictEqual(decisionWrites, 1);

    console.log('V5.7 W6 integrity repair-mode regression passed');
  } finally {
    ipcMain.handle = originalHandle;
    try { require(dist('main', 'ipc-context')).setCurrentUser(null); } catch (_) {}
    try { database && database.closeDatabase(); } catch (_) {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
}).then(() => app.quit()).catch(error => {
  console.error(error);
  // ⚠ 必须用 app.exit(1)：Electron 下 app.quit() 会吞掉 process.exitCode，
  // 断言失败也会以 exit 0 收场，导致本测试段在 verify 链中形同虚设（2026-07-18 实测确认）。
  app.exit(1);
});
