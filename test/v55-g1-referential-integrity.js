'use strict';
/** V5.5 G1 独立回归：逻辑孤儿扫描只读、报告带修复建议，绝不删除数据。运行：npx electron test/v55-g1-referential-integrity.js */
const { app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
function assert(condition, message) { if (!condition) throw new Error(message); }

app.whenReady().then(() => {
  const root = path.join(__dirname, '..');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'gongzhice-v55-g1-'));
  try {
    const database = require(path.join(root, 'dist/main/database'));
    const { referentialIntegrityService } = require(path.join(root, 'dist/services/referential-integrity-service'));
    database.initDatabase(path.join(temp, 'gongzhice.db'));
    const db = database.getDatabase();
    db.pragma('foreign_keys = OFF');
    const inserted = db.prepare("INSERT INTO scaleup_levels (project_id, level, dataset_note) VALUES (987654321, 'lab', 'G1 孤儿演练')").run();
    db.pragma('foreign_keys = ON');
    const before = db.prepare('SELECT COUNT(*) AS n FROM scaleup_levels WHERE id=?').get(inserted.lastInsertRowid).n;
    const report = referentialIntegrityService.scan(10);
    const relation = report.relations.find((item) => item.relation === 'scaleup_levels.project_id → scaleup_projects.id');
    assert(relation && relation.count === 1 && relation.rows[0].child_id === Number(inserted.lastInsertRowid), '应识别 scaleup level→project 的逻辑孤儿');
    assert(report.readonly === true && report.total_orphans >= 1, '报告必须明确只读并汇总孤儿');
    const markdown = referentialIntegrityService.toMarkdown(report);
    assert(markdown.includes('scaleup_levels.project_id') && markdown.includes('建议'), '报告应给出关系与修复建议');
    const after = db.prepare('SELECT COUNT(*) AS n FROM scaleup_levels WHERE id=?').get(inserted.lastInsertRowid).n;
    assert(before === 1 && after === 1, '扫描不得删除或修改孤儿记录');
    console.log('V5.5 G1 引用完整性只读扫描：通过');
  } finally {
    try { require(path.join(root, 'dist/main/database')).closeDatabase(); } catch (_) {}
    fs.rmSync(temp, { recursive: true, force: true });
    app.quit();
  }
}).catch((err) => { console.error(err); app.exitCode = 1; app.quit(); });
