'use strict';
/**
 * V5.5 W4 独立回归：签发内容 hash、事务审计与不可变修订谱系。
 * 运行：npx electron test/v55-w4-sop-workflow.js
 * 此文件故意不挂入 run-tests.js 尾部，避免并行任务争用共享验收入口；Q1 收口时由主线统一接入。
 */
const { app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

app.whenReady().then(() => {
  const root = path.join(__dirname, '..');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'gongzhice-v55-w4-'));
  try {
    const database = require(path.join(root, 'dist/main/database'));
    const { sopService } = require(path.join(root, 'dist/services/sop-service'));
    database.initDatabase(path.join(temp, 'gongzhice.db'));
    const db = database.getDatabase();
    const created = db.prepare(`
      INSERT INTO sop_documents (code, title, process_code, content_json, version, status)
      VALUES ('SOP-W4-TEST', 'W4 不可变 SOP', 'w4_test', '{"sections":[]}', 1, 'draft')
    `).run();
    const sopId = Number(created.lastInsertRowid);
    const actor = { userId: 901, name: 'W4 审核员', role: 'admin' };
    const issued = sopService.issue(sopId, actor);
    assert(/^[a-f0-9]{64}$/.test(issued.contentSha256), '签发应返回 SHA-256');
    const signed = db.prepare(`
      SELECT status, issued_by_user_id, issued_by_name, issued_at, content_sha256
        FROM sop_documents WHERE id = ?
    `).get(sopId);
    assert(signed.status === 'issued', '草稿必须签发为 issued');
    assert(signed.issued_by_user_id === 901 && signed.issued_by_name === 'W4 审核员', '签发人快照缺失');
    assert(signed.issued_at && signed.content_sha256 === issued.contentSha256, '签发证据缺失');
    const log = db.prepare(`
      SELECT action, from_status, to_status, actor_user_id, content_sha256
        FROM workflow_action_logs WHERE entity_type = 'sop_document' AND entity_id = ?
    `).get(sopId);
    assert(log.action === 'issue' && log.from_status === 'draft' && log.to_status === 'issued', '签发审计动作缺失');
    assert(log.actor_user_id === 901 && log.content_sha256 === issued.contentSha256, '审计 hash 或操作者不一致');
    let immutable = false;
    try { sopService.updateSop(sopId, { sections: [{ heading: 'tamper' }] }); } catch (_) { immutable = true; }
    assert(immutable, '已签发 SOP 不得原地修改');
    const revision = sopService.createRevision(sopId, actor);
    const draft = db.prepare('SELECT status, parent_sop_id, content_json FROM sop_documents WHERE id = ?').get(revision.sopId);
    assert(draft.status === 'draft' && draft.parent_sop_id === sopId, '修订版未保留谱系或未处于草稿');
    assert(draft.content_json === '{"sections":[]}', '修订版没有复制正文快照');
    const revisionLog = db.prepare(`
      SELECT action, from_status, to_status FROM workflow_action_logs
       WHERE entity_type = 'sop_document' AND entity_id = ?
    `).get(revision.sopId);
    assert(revisionLog.action === 'create_revision' && revisionLog.from_status === 'issued' && revisionLog.to_status === 'draft', '修订审计动作缺失');
    console.log('V5.5 W4 SOP 不可变签发/修订谱系：通过');
  } finally {
    try { require(path.join(root, 'dist/main/database')).closeDatabase(); } catch (_) {}
    fs.rmSync(temp, { recursive: true, force: true });
    app.quit();
  }
}).catch((err) => {
  console.error(err);
  app.exitCode = 1;
  app.quit();
});
