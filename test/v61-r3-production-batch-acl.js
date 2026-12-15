'use strict';

/* V6.1 R3: production-batch scope ACL, task assignment, projection and v63 reverse. */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v61-r3-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'r3.db'));
    const db = database.getDatabase();
    const guard = require(path.join(root, 'dist', 'main', 'entity-access-guard'));
    const migrations = require(path.join(root, 'dist', 'main', 'db-migrations'));
    const { productionBatchAccessService } = require(path.join(root, 'dist', 'services', 'production-batch-access-service'));
    const { taskRepository } = require(path.join(root, 'dist', 'repositories', 'task-repository'));
    const { reportRegistryService } = require(path.join(root, 'dist', 'services', 'report-registry-service'));
    const { TaskType, TaskSource, ConfidentialityLevel } = require(path.join(root, 'dist', 'shared', 'enums'));
    const now = '2026-07-30T00:00:00.000Z';

    const addUser = (username, displayName, role) => {
      const result = db.prepare(`INSERT INTO users
        (username,display_name,password_hash,role,is_active,created_at)
        VALUES (?,?,?,?,1,?)`).run(username, displayName, 'test-only-hash', role, now);
      return Number(result.lastInsertRowid);
    };
    const adminId = addUser('r3-admin', 'R3 管理员', 'admin');
    const operatorAId = addUser('r3-op-a', 'R3 操作员 A', 'operator');
    const operatorBId = addUser('r3-op-b', 'R3 操作员 B', 'operator');
    db.prepare(`INSERT INTO user_access_scopes
      (user_id,process_code,granted_by_user_id,created_at) VALUES (?,?,?,?)`)
      .run(operatorAId, 'R3-PC-A', adminId, now);
    db.prepare(`INSERT INTO user_access_scopes
      (user_id,process_code,granted_by_user_id,created_at) VALUES (?,?,?,?)`)
      .run(operatorBId, 'R3-PC-B', adminId, now);

    const insertBatch = db.prepare(`INSERT INTO production_batches
      (id,process_code,batch_type,batch_no,status,source_system,source_record_id,
       locked_by,created_at,updated_at)
      VALUES (?,?,?,?,?,'ERP','secret-source','secret-lock',?,?)`);
    insertBatch.run('r3-batch-a', 'R3-PC-A', 'process', 'R3-A', 'confirmed', now, now);
    insertBatch.run('r3-batch-b', 'R3-PC-B', 'process', 'R3-B', 'confirmed', now, now);

    const admin = { id: adminId, username: 'r3-admin', display_name: 'R3 管理员', role: 'admin' };
    const operatorA = { id: operatorAId, username: 'r3-op-a', display_name: 'R3 操作员 A', role: 'operator' };
    const operatorB = { id: operatorBId, username: 'r3-op-b', display_name: 'R3 操作员 B', role: 'operator' };
    const { governanceService } = require(path.join(root, 'dist', 'services', 'governance-service'));

    assert.strictEqual(guard.assertEntityAccess(operatorA, 'production_batch', 'r3-batch-a', 'read').reason, 'scope');
    assert.throws(
      () => guard.assertEntityAccess(operatorA, 'production_batch', 'r3-batch-b', 'read'),
      error => error && error.errorCode === 'ENTITY_ACCESS_DENIED',
      'TC61-BACL-001/002: operator must not read another process scope',
    );
    governanceService.grantAccess(
      { userId: adminId, name: 'R3 管理员', role: 'admin' }, adminId, 'AUDITOR',
      { action: 'EXPORT', resource_type: 'PRODUCTION_BATCH', resource_id: 'r3-batch-b', scope: {} },
    );
    assert.strictEqual(guard.assertEntityAccess(admin, 'production_batch', 'r3-batch-b', 'export').reason, 'governance');

    const visible = productionBatchAccessService.list(operatorA);
    assert.deepStrictEqual(visible.map(row => row.id), ['r3-batch-a']);
    assert(!Object.prototype.hasOwnProperty.call(visible[0], 'source_record_id'));
    assert(!Object.prototype.hasOwnProperty.call(visible[0], 'locked_by'));

    const projected = productionBatchAccessService.projectCard(operatorA, {
      batch: { id: 'r3-batch-a', process_code: 'R3-PC-A', source_record_id: 'secret', locked_by: 'secret' },
      materials: [{ id: 'lot-a', material_code: 'RM', source_record_id: 'secret', source_system: 'ERP' }],
      process_windows: [],
      product_batches: [],
      lab_evidence: [{ id: 'lin-a', entity_type: 'historian_sample', field_code: 'quality', source_record_id: 'secret', source_system: 'LIMS' }],
      quality: null,
      quality_events: [],
    });
    assert(!Object.prototype.hasOwnProperty.call(projected.materials[0], 'source_record_id'));
    assert(!Object.prototype.hasOwnProperty.call(projected.materials[0], 'source_system'));
    assert(!Object.prototype.hasOwnProperty.call(projected.lab_evidence[0], 'source_record_id'));
    assert(!Object.prototype.hasOwnProperty.call(projected.lab_evidence[0], 'source_system'));

    const assignable = productionBatchAccessService.listAssignableUsers(operatorA, 'r3-batch-a');
    assert(assignable.some(user => user.id === adminId));
    assert(assignable.some(user => user.id === operatorAId));
    assert(!assignable.some(user => user.id === operatorBId));
    assert.throws(
      () => productionBatchAccessService.assertAssignees('r3-batch-a', operatorAId, operatorBId),
      error => error && error.errorCode === 'ENTITY_ACCESS_DENIED',
      'TC61-BACL-007: assignees must belong to the batch scope',
    );

    const task = taskRepository.createTask({
      task_name: 'R3 assignment task',
      task_type: TaskType.CURRENT_OPTIMIZATION,
      task_source: TaskSource.MANUAL_CREATE,
      confidentiality_level: ConfidentialityLevel.NORMAL,
      target_summary: '',
      creator_name: 'R3 管理员',
      creator_user_id: adminId,
    });
    db.prepare('UPDATE analysis_tasks SET responsible_user_id=?,executor_user_id=? WHERE id=?')
      .run(operatorAId, operatorAId, task.id);
    assert.strictEqual(guard.assertEntityAccess(operatorA, 'task', task.id, 'read').reason, 'owner');
    assert.throws(
      () => guard.assertEntityAccess(operatorB, 'task', task.id, 'read'),
      error => error && error.errorCode === 'ENTITY_ACCESS_DENIED',
    );
    const taskRows = taskRepository.listTasks({ access_user_id: operatorAId, limit: 20, offset: 0 });
    assert(taskRows.tasks.some(row => row.id === task.id), 'assigned task must be visible to the responsible operator');

    const reportId = reportRegistryService.register('<h1>batch</h1>', 'pdf', { userId: adminId, name: 'R3 管理员' }, {
      entity_type: 'production_batch',
      entity_id: 'r3-batch-a',
    });
    assert.strictEqual(db.prepare('SELECT entity_id FROM report_registry WHERE id=?').get(reportId).entity_id, 'r3-batch-a');

    const taskIpc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'task.ts'), 'utf8');
    const guardSource = fs.readFileSync(path.join(root, 'src', 'main', 'entity-access-guard.ts'), 'utf8');
    assert.match(taskIpc, /PRODUCTION_BATCH_TASK_CONTROLLED_PATH_REQUIRED/);
    assert.match(taskIpc, /responsible_user_id[\s\S]*executor_user_id/);
    assert.match(guardSource, /resolveTaskRelation/);

    assert.throws(
      () => db.exec(migrations.V63_REVERSE_SQL),
      /v63 reverse blocked/,
      'TC61-BACL-009: reverse must fail loudly while ACL/assignment/report facts exist',
    );
    db.exec('DROP TRIGGER IF EXISTS _v63_reverse_guard_check; DROP TABLE IF EXISTS _v63_reverse_guard;');
    db.prepare("DELETE FROM report_registry WHERE entity_type='production_batch'").run();
    db.prepare('UPDATE analysis_tasks SET responsible_user_id=NULL,executor_user_id=NULL').run();
    db.prepare('DELETE FROM user_access_scopes').run();
    // Only after the live-facts refusal and fixture cleanup: v129 watches assignment columns.
    require('./domains/migration-reliability').reverseEvidenceFixturePacks(db, migrations);
    db.exec(migrations.V63_REVERSE_SQL);
    assert(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='user_access_scopes'").get());
    assert(!db.prepare("SELECT 1 FROM pragma_table_info('analysis_tasks') WHERE name='responsible_user_id'").get());

    console.log('V6.1 R3 production batch ACL checks passed');
  } finally {
    try { database && database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => { console.error(error); app.exit(1); });
