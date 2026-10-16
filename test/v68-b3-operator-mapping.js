'use strict';

/** V6.8 B3：操作员候选确认、映射复用、事务原子性和撤销传播。 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const { semanticHashRef } = require(path.join(root, 'dist', 'shared', 'contracts', 'canonical-hash'));
const originals = [];
const replace = (object, key, value) => { originals.push([object, key, object[key]]); object[key] = value; };

function makePlan(service, processCode, headers, fileName, sourceUnit = null) {
  return service.buildPlan({
    file_name: fileName,
    process_code: processCode,
    adapter_kind: 'csv',
    layout: 'wide',
    header_row: 1,
    headers,
    columns: headers.map(raw_tag => ({ raw_tag, source_unit: sourceUnit, sample_values: [10, 11] })),
  }, { operatorConfirmation: true });
}

function confirmationInput(processCode, fileName, rawTags, overrides = {}) {
  return {
    file_path: path.join(os.tmpdir(), fileName),
    process_code: processCode,
    default_timezone: 'Asia/Tokyo',
    choices: rawTags.map(raw_tag => ({ raw_tag, candidate_index: 0, source_unit: 'k', unit_action: 'CONVERT' })),
    ...overrides,
  };
}

function sha(value) { return crypto.createHash('sha256').update(value).digest('hex'); }

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-b3-'));
  let database;
  let exitCode = 1;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'b3.db'));
    const db = database.getDatabase();
    const migrations = require(path.join(root, 'dist', 'main', 'db-migrations'));
    assert.strictEqual(db.pragma('user_version', { simple: true }), migrations.LATEST_MIGRATION_VERSION, '新库应安装到当前迁移 head');
    assert.ok(migrations.LATEST_MIGRATION_VERSION >= 104, '当前迁移 head 必须包含 v104');
    for (const table of [
      'source_mapping_revision_revocations',
      'source_mapping_revision_revocation_receipts',
      'source_mapping_revision_revocation_tasks',
    ]) {
      assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table), `${table} 必须由迁移创建`);
    }
    const BetterSqlite = require('better-sqlite3');
    const migrationRegistry = require(path.join(root, 'dist', 'main', 'migrations', 'registry'));
    const v102 = migrationRegistry.VERSIONED_MIGRATIONS.find(item => item.version === 102);
    assert.ok(v102, 'v102 必须登记在唯一版本迁移入口');
    const migrationProbe = new BetterSqlite(':memory:');
    migrationProbe.exec(`CREATE TABLE source_profile_mapping_revisions (
      profile_id TEXT NOT NULL, profile_version INTEGER NOT NULL, mapping_revision INTEGER NOT NULL,
      PRIMARY KEY(profile_id,profile_version,mapping_revision))`);
    v102.run(migrationProbe);
    assert.strictEqual(migrationProbe.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name LIKE 'source_mapping_revision_revocation_%'").get().n, 3,
      '旧库升级必须完整创建主表、回执表和任务表');
    migrationProbe.exec(migrations.V102_REVERSE_SQL);
    assert.strictEqual(migrationProbe.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name LIKE 'source_mapping_revision_revocation_%'").get().n, 0,
      '反向脚本必须完整删除 v102 三表');
    migrationProbe.close();
    const rollbackProbe = new BetterSqlite(':memory:');
    rollbackProbe.exec(`CREATE TABLE source_profile_mapping_revisions (
      profile_id TEXT NOT NULL, profile_version INTEGER NOT NULL, mapping_revision INTEGER NOT NULL,
      PRIMARY KEY(profile_id,profile_version,mapping_revision));
      CREATE TABLE source_mapping_revision_revocations (revocation_id TEXT PRIMARY KEY);`);
    assert.throws(() => v102.run(rollbackProbe), '畸形同名 v102 表必须使迁移失败');
    assert.strictEqual(rollbackProbe.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('source_mapping_revision_revocation_receipts','source_mapping_revision_revocation_tasks')").get().n, 0,
      'v102 迁移失败必须回滚新建的子表');
    assert.strictEqual(rollbackProbe.prepare('PRAGMA table_info(source_mapping_revision_revocations)').all().map(row => row.name).join(','), 'revocation_id',
      'v102 迁移失败必须保留原畸形表');
    rollbackProbe.close();

    const auditRepository = require(path.join(root, 'dist', 'repositories', 'audit-repository')).auditRepository;
    const actor = { userId: 98_701, operatorName: 'B3 操作员' };
    db.prepare(`INSERT INTO users (id,username,display_name,password_hash,role,is_active)
      VALUES (?,'v68-b3-operator',?,'x','operator',1)`).run(actor.userId, actor.operatorName);
    const processCode = `b3_proc_${Date.now()}`;
    db.prepare(`INSERT INTO process_defs (process_code,process_name,is_builtin) VALUES (?, 'B3 回归工艺', 1)`).run(processCode);

    const fieldCode = `b3_temperature_${Date.now()}`;
    db.prepare(`INSERT INTO field_dictionary
      (field_code,field_name,unit,data_type,field_category,standard_field_type,process_code,aliases_json)
      VALUES (?, 'B3 温度', 'c', 'number', 'process', 'temperature', ?, ?)`)
      .run(fieldCode, processCode, JSON.stringify(['B3-TEMP', 'B3-TEMP-ALT']));
    const nodeId = `b3-node-${Date.now()}`;
    db.prepare(`INSERT INTO cp_graph_nodes (node_id,node_type,display_name,process_code,is_active)
      VALUES (?, 'sensor', 'B3 回归节点', ?, 1)`).run(nodeId, processCode);
    db.prepare('INSERT INTO cp_graph_node_metrics (node_id,field_code) VALUES (?,?)').run(nodeId, fieldCode);

    const { AutomaticMappingDecisionService } = require(path.join(root, 'dist', 'services', 'automatic-mapping-decision-service'));
    const { MappingRevisionRepository } = require(path.join(root, 'dist', 'repositories', 'mapping-revision-repository'));
    const { MappingRevisionService } = require(path.join(root, 'dist', 'services', 'mapping-revision-service'));
    const { SourceProfileService } = require(path.join(root, 'dist', 'services', 'source-profile-service'));
    const { OperatorMappingConfirmationService, ConfirmOperatorMappingsSchema } =
      require(path.join(root, 'dist', 'services', 'operator-mapping-confirmation-service'));
    const { SourceMappingRevocationService } = require(path.join(root, 'dist', 'services', 'source-mapping-revocation-service'));
    const revisionRepository = new MappingRevisionRepository(db);
    const sourceAudit = {
      write(event) {
        auditRepository.writeAuditLog({
          action_code: event.actionCode,
          action_target_type: event.targetType,
          action_target_uuid: event.targetId,
          operator_name: event.actor.operatorName,
          detail_json: JSON.stringify(event.detail),
        });
      },
    };
    const revisionAudit = {
      write(event) {
        auditRepository.writeAuditLog({
          action_code: event.actionCode,
          action_target_type: event.targetType,
          action_target_uuid: event.targetId,
          operator_name: event.actor.operatorName,
          detail_json: JSON.stringify(event.detail),
        });
      },
    };
    const sourceProfiles = new SourceProfileService(db, sourceAudit, revisionRepository);
    const mappingRevisions = new MappingRevisionService(revisionRepository, revisionAudit);
    const confirmation = new OperatorMappingConfirmationService(db, sourceProfiles, mappingRevisions);
    const decisions = new AutomaticMappingDecisionService(db);

    const first = makePlan(decisions, processCode, ['B3-TEMP'], 'b3-first.csv');
    assert.strictEqual(first.source_profile, null, '首次文件在映射确认前没有来源档案');
    assert.strictEqual(first.summary.needs_confirmation, 1, '首次文件应让操作员确认候选');
    assert.strictEqual(first.summary.blocked, 0);
    assert.strictEqual(first.decisions[0].candidates.length, 1);
    assert.strictEqual(first.decisions[0].candidates[0].requires_source_unit_confirmation, true);
    assert.ok(first.decisions[0].candidates[0].unit_options.some(unit => unit.unit_code.toLowerCase() === 'k'),
      '单位候选必须来自服务端已登记的同量纲单位');
    const rejectedFormula = ConfirmOperatorMappingsSchema.safeParse({
      ...confirmationInput(processCode, 'b3-first.csv', ['B3-TEMP']),
      choices: [{ raw_tag: 'B3-TEMP', candidate_index: 0, source_unit: 'k', unit_action: 'CONVERT', scale_factor: 100 }],
    });
    assert.strictEqual(rejectedFormula.success, false, '渲染层不得注入换算公式');
    const rejectedFieldId = ConfirmOperatorMappingsSchema.safeParse({
      ...confirmationInput(processCode, 'b3-first.csv', ['B3-TEMP']),
      field_code: fieldCode,
    });
    assert.strictEqual(rejectedFieldId.success, false, '渲染层不得注入字段身份');

    const knownSourceUnitPlan = makePlan(decisions, processCode, ['B3-TEMP'], 'b3-known-unit.csv', 'k');
    assert.strictEqual(knownSourceUnitPlan.summary.needs_confirmation, 1);
    assert.throws(() => confirmation.confirm({
      ...confirmationInput(processCode, 'b3-known-unit.csv', ['B3-TEMP']),
      choices: [{ raw_tag: 'B3-TEMP', candidate_index: 0, source_unit: 'c', unit_action: 'DIRECT' }],
    }, knownSourceUnitPlan, {
      fileName: 'b3-known-unit.csv', processCode, adapterKind: 'csv', layout: 'wide', headerRow: 1, sheetName: null,
    }, actor), error => error.errorCode === 'OPERATOR_MAPPING_SOURCE_UNIT_CHANGED',
    '渲染层不得覆盖文件已提供的来源单位');

    const firstResult = confirmation.confirm(confirmationInput(processCode, 'b3-first.csv', ['B3-TEMP']), first, {
      fileName: 'b3-first.csv', processCode, adapterKind: 'csv', layout: 'wide', headerRow: 1, sheetName: null,
    }, actor);
    assert.strictEqual(firstResult.mapping_revision, 1);
    assert.strictEqual(firstResult.confirmed_columns, 1);
    const profile = db.prepare(`SELECT profile_id,version,current_mapping_revision,header_fingerprint_sha256,default_timezone
      FROM source_profiles WHERE process_code=? AND status='approved'`).get(processCode);
    assert.ok(profile);
    assert.strictEqual(profile.default_timezone, 'Asia/Tokyo');
    const firstMapping = db.prepare(`SELECT field_code,source_unit,target_unit,scale_factor,offset_value
      FROM source_profile_mappings WHERE profile_id=? AND profile_version=? AND mapping_revision=1`).get(profile.profile_id, profile.version);
    assert.strictEqual(firstMapping.field_code, fieldCode);
    assert.strictEqual(firstMapping.source_unit, 'k');
    assert.strictEqual(firstMapping.target_unit, 'c');
    assert.strictEqual(firstMapping.scale_factor, 1);
    assert.ok(Math.abs(firstMapping.offset_value + 273.15) < 1e-9, '换算公式必须由已登记 Kelvin → Celsius 换算推导');
    assert.ok(db.prepare(`SELECT 1 FROM source_mapping_revision_governance WHERE profile_id=? AND profile_version=? AND mapping_revision=1`)
      .get(profile.profile_id, profile.version), '映射修订必须写入治理记录');

    const second = makePlan(decisions, processCode, ['B3-TEMP'], 'b3-second.csv');
    assert.strictEqual(second.summary.auto_apply, 1, '同表头下一份文件应自动复用');
    assert.strictEqual(second.summary.needs_confirmation, 0);
    assert.strictEqual(second.source_profile.default_timezone, 'Asia/Tokyo');

    const changed = makePlan(decisions, processCode, ['B3-TEMP', 'B3-TEMP-ALT'], 'b3-changed.csv');
    assert.strictEqual(changed.summary.auto_apply, 1, '变更指纹时原有列继续自动复用');
    assert.strictEqual(changed.summary.needs_confirmation, 1, '变更指纹时只询问新列');
    const changedResult = confirmation.confirm(confirmationInput(processCode, 'b3-changed.csv', ['B3-TEMP-ALT']), changed, {
      fileName: 'b3-changed.csv', processCode, adapterKind: 'csv', layout: 'wide', headerRow: 1, sheetName: null,
    }, actor);
    assert.strictEqual(changedResult.mapping_revision, 2);
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM source_profile_mappings WHERE profile_id=? AND profile_version=? AND mapping_revision=2')
      .get(profile.profile_id, profile.version).n, 2, '新修订必须保留已确认映射并加入新列');

    const rollbackProcess = `${processCode}_rollback`;
    db.prepare(`INSERT INTO process_defs (process_code,process_name,is_builtin) VALUES (?, 'B3 原子性回归工艺', 1)`).run(rollbackProcess);
    const rollbackField = `${fieldCode}_rollback`;
    db.prepare(`INSERT INTO field_dictionary
      (field_code,field_name,unit,data_type,field_category,standard_field_type,process_code,aliases_json)
      VALUES (?, 'B3 原子性温度', 'c', 'number', 'process', 'temperature', ?, '["B3-ROLLBACK-TEMP"]')`)
      .run(rollbackField, rollbackProcess);
    const rollbackNode = `${nodeId}-rollback`;
    db.prepare(`INSERT INTO cp_graph_nodes (node_id,node_type,display_name,process_code,is_active)
      VALUES (?, 'sensor', 'B3 原子性节点', ?, 1)`).run(rollbackNode, rollbackProcess);
    db.prepare('INSERT INTO cp_graph_node_metrics (node_id,field_code) VALUES (?,?)').run(rollbackNode, rollbackField);
    const rollbackPlan = makePlan(decisions, rollbackProcess, ['B3-ROLLBACK-TEMP'], 'b3-rollback.csv');
    const rollbackInput = confirmationInput(rollbackProcess, 'b3-rollback.csv', ['B3-ROLLBACK-TEMP']);
    const rollbackPrefix = `operator-map.${semanticHashRef('opmap.confirm', {
      actor: actor.userId,
      headerFingerprint: rollbackPlan.header_fingerprint_sha256,
      input: rollbackInput,
    })}`;
    const failingProfiles = new SourceProfileService(db, {
      write(event) {
        if (event.actionCode === 'SOURCE_MAPPING_REVISION_PUBLISHED') throw new Error('injected audit failure');
        sourceAudit.write(event);
      },
    }, revisionRepository);
    const failingConfirmation = new OperatorMappingConfirmationService(db, failingProfiles, mappingRevisions);
    assert.throws(() => failingConfirmation.confirm(
      rollbackInput,
      rollbackPlan,
      { fileName: 'b3-rollback.csv', processCode: rollbackProcess, adapterKind: 'csv', layout: 'wide', headerRow: 1, sheetName: null },
      actor,
    ), /injected audit failure/);
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM source_profiles WHERE process_code=?').get(rollbackProcess).n, 0,
      '映射发布失败必须回滚同事务新建的来源档案');
    assert.strictEqual(db.prepare(`SELECT COUNT(*) AS n FROM source_profile_operations WHERE idempotency_key LIKE ?`)
      .get(`${rollbackPrefix}%`).n, 0, '回滚不得遗留来源档案幂等操作');

    const batchId = Number(db.prepare(`INSERT INTO historian_import_batches (file_name,file_sha256,row_count,status,imported_by,process_code)
      VALUES ('b3-revocation.csv',?,1,'imported',?,?)`).run(sha('b3-receipt'), actor.operatorName, processCode).lastInsertRowid);
    db.prepare(`INSERT INTO historian_import_mapping_receipts
      (batch_id,idempotency_key,request_sha256,mapping_scope,profile_id,profile_version,mapping_revision,
       mapping_snapshot_sha256,template_id,template_version,mapping_plan_json,mapping_plan_sha256,
       auto_apply_count,needs_confirmation_count,blocked_count,rule_approved_by_user_id,rule_approved_by_name,
       operator_user_id,operator_name,frozen_at)
      VALUES (?,?,?,'SCOPED',?,?,2,?,NULL,NULL,'{}',?,1,0,0,?,?,?, ?,?)`).run(
      batchId, `b3-receipt-${Date.now()}`, sha('request'), profile.profile_id, profile.version, sha('snapshot'), sha('plan'),
      actor.userId, actor.operatorName, actor.userId, actor.operatorName, new Date().toISOString(),
    );
    const taskId = Number(db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,creator_name,creator_user_id,target_summary,process_code)
      VALUES (?,?, 'process_optimization', ?, ?, 'B3 revocation task', ?)`)
      .run(`B3-${Date.now()}`, 'B3 映射撤销关联任务', actor.operatorName, actor.userId, processCode).lastInsertRowid);
    db.prepare(`INSERT INTO task_file_evidence_snapshots
      (id,task_id,process_code,source_kind,import_batch_id,source_file_name,source_file_sha256,
       fact_count,lineage_ids_json,payload_json,snapshot_sha256,declared_by_user_id,declared_by,declared_at,published_at)
      VALUES (?,?,?,'HISTORIAN_FILE_WINDOW',?,'b3-revocation.csv',?,1,'[]','{}',?,?,?, ?,?)`).run(
      `b3-snapshot-${Date.now()}`, taskId, processCode, batchId, sha('source-file'), sha('snapshot-payload'),
      actor.userId, actor.operatorName, new Date().toISOString(), new Date().toISOString(),
    );
    const revokedAuditCountBefore = db.prepare(`SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='SOURCE_MAPPING_REVISION_REVOKED'`).get().n;
    const revocations = new SourceMappingRevocationService(db, {
      write(event) {
        auditRepository.writeAuditLog({
          action_code: event.actionCode,
          action_target_type: event.targetType,
          action_target_uuid: event.targetId,
          operator_name: event.actor.operatorName,
          detail_json: JSON.stringify(event.detail),
        });
      },
    });
    const revoked = revocations.revoke({
      profile_id: profile.profile_id, profile_version: profile.version, mapping_revision: 2,
      reason: '回归验证撤销',
    }, actor);
    assert.strictEqual(revoked.affected_receipt_count, 1);
    assert.strictEqual(revoked.affected_task_count, 1);
    assert.ok(db.prepare(`SELECT 1 FROM source_mapping_revision_revocation_receipts WHERE revocation_id=? AND batch_id=?`).get(revoked.revocation_id, batchId));
    assert.ok(db.prepare(`SELECT 1 FROM source_mapping_revision_revocation_tasks WHERE revocation_id=? AND task_id=?`).get(revoked.revocation_id, taskId));
    assert.strictEqual(db.prepare(`SELECT status FROM source_profile_mapping_revisions WHERE profile_id=? AND profile_version=? AND mapping_revision=2`)
      .get(profile.profile_id, profile.version).status, 'disabled');
    const retried = revocations.revoke({
      profile_id: profile.profile_id, profile_version: profile.version, mapping_revision: 2,
      reason: '网络重试忽略的原因为幂等',
    }, actor);
    assert.strictEqual(retried.revocation_id, revoked.revocation_id, '重复撤销应返回同一不可变撤销记录');
    assert.strictEqual(db.prepare(`SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='SOURCE_MAPPING_REVISION_REVOKED'`).get().n,
      revokedAuditCountBefore + 1, '幂等撤销不得重复审计');
    assert.strictEqual(revocations.list({ profile_id: profile.profile_id, profile_version: profile.version }).length, 1);

    // V6.9 I3b（G7）：撤销 current revision 后不得再自动应用被撤销版本；档案退回上一有效版本（rev 1），
    // 此前只停用不退指针 ⇒ 读当前对应恒报 AUTOMAP_PROFILE_CORRUPT，该格式从此导不进（本条原先断言的就是这个缺陷）。
    assert.strictEqual(db.prepare('SELECT current_mapping_revision AS r FROM source_profiles WHERE profile_id=? AND version=?')
      .get(profile.profile_id, profile.version).r, 1, '撤销 current revision 后档案应退回上一有效版本');
    const afterRevocation = makePlan(decisions, processCode, ['B3-TEMP', 'B3-TEMP-ALT'], 'b3-after-revocation.csv');
    const keep = afterRevocation.decisions.find(item => item.raw_tag === 'B3-TEMP');
    const revokedColumn = afterRevocation.decisions.find(item => item.raw_tag === 'B3-TEMP-ALT');
    assert.strictEqual(keep.disposition, 'AUTO_APPLY', 'rev 1 已有的对应照常自动应用');
    assert.strictEqual(keep.applied_mapping.mapping_revision, 1);
    assert.notStrictEqual(revokedColumn.disposition, 'AUTO_APPLY', '只在被撤销版本里的对应不得再自动应用');
    assert.ok(!afterRevocation.decisions.some(item => item.applied_mapping && item.applied_mapping.mapping_revision === 2), '计划不得引用被撤销版本');
    exitCode = 0;
    console.log('V6.8 B3 operator mapping regression passed (confirmation, reuse, changed-header, rollback, revocation).');
  } catch (error) {
    console.error(error); // finally 里 app.exit 会抢在外层 catch 打印之前退出，断言现场必须在这里留下
    throw error;
  } finally {
    for (const [object, key, value] of originals.reverse()) object[key] = value;
    if (database && database.getDatabase && database.getDatabase()) database.closeDatabase();
    fs.rmSync(dir, { recursive: true, force: true });
    app.exit(exitCode);
  }
}

main().catch(error => {
  console.error(error);
  try { app.exit(1); } catch { process.exitCode = 1; }
});
