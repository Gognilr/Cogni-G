'use strict';

/**
 * ⚠ 已退役（2026-09-29，R14 负责人裁定：配置变更集审核流程下线）——本文件不再接入任何 npm 脚本，请 git rm。
 * 原守护：经变更集四眼发布 GRAPH_REVISION 与替代链。该能力随变更集的起草 / 提交 / 第二人批准 / 生效流程一并撤除，
 * 修改记录的留痕与只读查询改由 test/domains/g3c-configuration-change-set.js、v62-g4-governance、v60-external-review-b2 守护。
 */

/** V6.2 W6：GRAPH_REVISION 配置变更集草稿→四眼→原子替代的最小 DB 回归。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const ROOT = path.resolve(__dirname, '..');
const NOW = '2026-08-01T00:00:00.000Z';

app.whenReady().then(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v62-w6-moc-db-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(ROOT, 'dist/main/database'));
    database.initDatabase(path.join(dir, 'w6.db'));
    const db = database.getDatabase();
    const ccs = require(path.join(ROOT, 'dist/services/configuration-change-set-service')).configurationChangeSetService;
    const gov = require(path.join(ROOT, 'dist/services/governance-service')).governanceService;
    const { contentSha256 } = require(path.join(ROOT, 'dist/shared/contracts/canonical-hash'));

    const addUser = (name, role) => Number(db.prepare(`INSERT INTO users
      (username,display_name,password_hash,role,is_active,created_at) VALUES (?,?,?,?,1,?)`)
      .run(name, name, 'w6', role, NOW).lastInsertRowid);
    const grantorId = addUser('w6-grantor', 'admin');
    const authorId = addUser('w6-author', 'operator');
    const reviewerId = addUser('w6-reviewer', 'admin');
    const executorId = addUser('w6-executor', 'admin');
    const grantor = { userId: grantorId, name: 'w6-grantor', role: 'admin' };
    const author = { userId: authorId, name: 'w6-author', role: 'operator' };
    const reviewer = { userId: reviewerId, name: 'w6-reviewer', role: 'admin' };
    const executor = { userId: executorId, name: 'w6-executor', role: 'admin' };

    function content(label) {
      return {
        contract: 'graph_revision.v1', process_code: 'W6-PC',
        nodes: [{ node_id: 'N-1', node_type: 'unit', node_code: null, display_name: label, unit: null, linked_field_code: null, equipment_class: null, parent_area_code: null, physical_constraints_json: null, class_attrs_json: null }],
        edges: [], field_bindings: [],
      };
    }
    function applyGraphRevision(title, label) {
      const graph = content(label);
      const id = ccs.createDraft(title, author).id;
      ccs.addItem(id, {
        configuration_domain: 'GRAPH_REVISION', target_key: 'W6-PC',
        after: { revision_id: title, process_code: 'W6-PC', content: graph, content_sha256: contentSha256(graph) },
      }, author);
      ccs.previewImpact(id, author);
      ccs.submitForReview(id, author);
      for (const [actor, action] of [[reviewer, 'APPROVE'], [executor, 'EXECUTE']]) {
        gov.grantAccess(grantor, actor.userId, 'SAFETY_REVIEWER', {
          action, resource_type: 'CONFIGURATION_CHANGE_SET', resource_id: id, scope: {},
        });
      }
      ccs.approve(id, reviewer, 'W6 independent review');
      return ccs.apply(id, executor);
    }

    const first = applyGraphRevision('w6-rev-1', 'R1');
    assert.strictEqual(first.status, 'APPLIED');
    let active = db.prepare(`SELECT artifact_uid,content_sha256,status FROM artifact_versions
      WHERE kind='GRAPH_REVISION' AND scope_key='W6-PC' AND status='ACTIVE'`).get();
    assert(active && active.status === 'ACTIVE');
    const firstUid = active.artifact_uid;

    applyGraphRevision('w6-rev-2', 'R2');
    active = db.prepare(`SELECT artifact_uid,content_sha256,status FROM artifact_versions
      WHERE kind='GRAPH_REVISION' AND scope_key='W6-PC' AND status='ACTIVE'`).get();
    assert(active && active.artifact_uid !== firstUid);
    assert.strictEqual(db.prepare('SELECT status FROM artifact_versions WHERE artifact_uid=?').get(firstUid).status, 'SUPERSEDED');
    assert.strictEqual(db.prepare(`SELECT COUNT(*) AS n FROM configuration_change_items
      WHERE configuration_domain='GRAPH_REVISION'`).get().n, 2);
    console.log('✅ TC62-MOC-DB passed: GRAPH_REVISION 四眼发布与替代链有效');
  } catch (error) {
    console.error(error);
    app.exit(1);
  } finally {
    try { database?.closeDatabase(); } catch (_) { /* cleanup */ }
    fs.rmSync(dir, { recursive: true, force: true });
    app.quit();
  }
});
