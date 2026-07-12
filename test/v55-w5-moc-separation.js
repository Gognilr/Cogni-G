'use strict';
/** V5.5 W5 独立回归：MOC 发起/审批职责分离与单用户例外留痕。运行：npx electron test/v55-w5-moc-separation.js */
const { app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
function assert(condition, message) { if (!condition) throw new Error(message); }

app.whenReady().then(() => {
  const root = path.join(__dirname, '..');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'gongzhice-v55-w5-'));
  try {
    const database = require(path.join(root, 'dist/main/database'));
    const { mocService } = require(path.join(root, 'dist/services/moc-service'));
    database.initDatabase(path.join(temp, 'gongzhice.db'));
    const db = database.getDatabase();
    const moc = mocService.createRequest({
      title: 'W5 职责分离测试', process_code: 'w5_test', requester: '发起人', requesterUserId: 801,
    });
    mocService.assess(moc.id);
    let blocked = false;
    try { mocService.approve(moc.id, 'approve', '同人审批', '发起人', 801); } catch (err) {
      blocked = err && err.code === 'SELF_APPROVAL_FORBIDDEN';
    }
    assert(blocked, '默认设置必须阻止同一用户自审批');
    db.prepare(`INSERT INTO app_settings (setting_key, setting_value, updated_at)
      VALUES ('allow_self_approval_single_user', '1', datetime('now'))
      ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value, updated_at=excluded.updated_at`).run();
    const approved = mocService.approve(moc.id, 'approve', '单机演练', '发起人', 801);
    assert(approved.status === 'approved' && approved.approver_user_id === 801, '显式例外后应能审批并记录稳定审批人');
    assert(approved.self_approval_exception === 1, '例外标记必须持久化');
    assert(String(approved.approve_note).includes('职责分离例外'), '例外说明必须写入审批备注');
    const log = db.prepare(`SELECT actor_user_id, note FROM workflow_action_logs
      WHERE entity_type='moc_request' AND entity_id=? AND action='approve'`).get(moc.id);
    assert(log.actor_user_id === 801 && String(log.note).includes('职责分离例外'), '例外必须留下带操作者的审计日志');
    console.log('V5.5 W5 MOC 职责分离：通过');
  } finally {
    try { require(path.join(root, 'dist/main/database')).closeDatabase(); } catch (_) {}
    fs.rmSync(temp, { recursive: true, force: true });
    app.quit();
  }
}).catch((err) => { console.error(err); app.exitCode = 1; app.quit(); });
