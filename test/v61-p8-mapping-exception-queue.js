'use strict';

/*
 * V6.1 P8 — DCS/LIMS 映射例外统一事实、审批状态机与 v62 迁移专项。
 *
 * 本专项只使用 database.initDatabase() 建出的真实迁移库，不自建 P8 生产表。
 * 覆盖 fresh 当前迁移 head（含 v62）、v61 存量 BACKFILL 保全、正反向迁移、reverse loud fail、
 * 七类例外/状态约束、指纹幂等、乐观并发，以及审批发布的同事务回滚与非自动回填。
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const PROFILE_ID = '88888888-8888-4888-8888-888888888888';
const ACTOR = { userId: 88, operatorName: 'P8 专项管理员' };
const NOW = '2026-07-30T08:00:00.000Z';
const TYPES = [
  'UNMAPPED_TAG',
  'AMBIGUOUS_MATCH',
  'UNIT_CONFLICT',
  'PROCESS_CONFLICT',
  'UNBOUND_FIELD',
  'TEMPLATE_DRIFT',
  'DUPLICATE_CONFLICT',
];
const V61_COLUMNS = [
  'exception_id', 'operation_id', 'import_batch_id', 'unmapped_row_id',
  'exception_type', 'conflict_kind', 'raw_tag', 'raw_tag_normalized',
  'field_code', 'sampled_at', 'candidate_value', 'existing_sample_id',
  'existing_value', 'source_unit', 'target_unit', 'evidence_json',
  'evidence_sha256', 'status', 'created_by_user_id', 'created_by_name', 'created_at',
];

let passed = 0;
function run(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    console.error(`  ✗ ${name}`);
    throw error;
  }
}

function sha(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function columns(db) {
  return db.prepare("PRAGMA table_info('historian_mapping_exceptions')")
    .all().map(row => row.name);
}

function tableHasV62(db) {
  return columns(db).includes('fingerprint_sha256');
}

function seedDomain(db) {
  db.prepare(`INSERT OR IGNORE INTO process_defs(process_code,process_name)
    VALUES ('PROC-P8','P8 专项工艺')`).run();
  db.prepare(`INSERT OR IGNORE INTO field_dictionary(field_code,field_name,unit,process_code)
    VALUES ('temp_p8','反应温度','c','PROC-P8')`).run();
  db.prepare(`INSERT OR IGNORE INTO cp_graph_nodes(node_id,display_name,process_code)
    VALUES ('node-p8','P8 反应器','PROC-P8')`).run();
  db.prepare(`INSERT OR IGNORE INTO cp_graph_node_metrics(node_id,field_code)
    VALUES ('node-p8','temp_p8')`).run();
  db.prepare(`INSERT OR IGNORE INTO source_profiles (
      profile_id,version,revision,source_system_code,source_system_name,process_code,
      file_name_regex,adapter_kind,layout,header_row,header_fingerprint_sha256,
      default_timezone,status,current_mapping_revision,created_by_user_id,created_by_name,
      approved_by_user_id,approved_by_name,approved_at,created_at,updated_at
    ) VALUES (?,1,1,'DCS-P8','P8 DCS','PROC-P8','^p8-.*\\.csv$','csv','wide',1,?,
      'Asia/Tokyo','approved',0,?,?,?,?,?,?,?)`).run(
    PROFILE_ID,
    '8'.repeat(64),
    ACTOR.userId,
    ACTOR.operatorName,
    ACTOR.userId,
    ACTOR.operatorName,
    NOW,
    NOW,
    NOW,
  );
}

function insertBatch(db, suffix) {
  return Number(db.prepare(`INSERT INTO historian_import_batches
    (file_name,file_sha256,row_count,status,imported_by)
    VALUES (?,?,1,'imported',?)`).run(
    `p8-${suffix}.csv`,
    sha(`p8-${suffix}`),
    ACTOR.operatorName,
  ).lastInsertRowid);
}

function insertLegacyBackfill(db, suffix) {
  const batchId = insertBatch(db, `legacy-${suffix}`);
  const unmappedId = Number(db.prepare(`INSERT INTO historian_unmapped_rows
    (batch_id,tag_name,sampled_at,value) VALUES (?,?,?,?)`).run(
    batchId,
    `LEGACY-${suffix}`,
    NOW,
    81.5,
  ).lastInsertRowid);
  const operationId = `p8-operation-${suffix}`;
  const empty = '{}';
  const emptyArray = '[]';
  db.prepare(`INSERT INTO historian_mapping_backfill_operations (
    operation_id,idempotency_key,request_sha256,profile_id,profile_version,
    mapping_revision,mapping_snapshot_sha256,selected_receipt_ids_json,
    selected_receipts_sha256,actor_user_id,actor_name,result_json,result_sha256,completed_at
  ) VALUES (?,?,?,?,1,0,?,?,?,?,?,?,?,?)`).run(
    operationId,
    `p8-backfill-${suffix}`,
    sha(`request-${suffix}`),
    PROFILE_ID,
    '0'.repeat(64),
    `[${batchId}]`,
    sha(`[${batchId}]`),
    ACTOR.userId,
    ACTOR.operatorName,
    empty,
    sha(empty),
    NOW,
  );
  const evidenceJson = `{"raw_tag":"LEGACY-${suffix}","reason":"保全原文"}`;
  db.prepare(`INSERT INTO historian_mapping_exceptions (
    exception_id,operation_id,import_batch_id,unmapped_row_id,exception_type,conflict_kind,
    raw_tag,raw_tag_normalized,field_code,sampled_at,candidate_value,existing_sample_id,
    existing_value,source_unit,target_unit,evidence_json,evidence_sha256,status,
    created_by_user_id,created_by_name,created_at
  ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'OPEN',?,?,?)`).run(
    `p8-exception-${suffix}`,
    operationId,
    batchId,
    unmappedId,
    'UNMAPPED_TAG',
    'NO_APPROVED_MAPPING',
    `LEGACY-${suffix}`,
    `legacy-${suffix}`,
    null,
    NOW,
    81.5,
    null,
    null,
    null,
    null,
    evidenceJson,
    sha(evidenceJson),
    ACTOR.userId,
    ACTOR.operatorName,
    NOW,
  );
  return { batchId, unmappedId, operationId, evidenceJson, evidenceSha: sha(evidenceJson) };
}

function candidate() {
  return {
    field_code: 'temp_p8',
    field_name: '反应温度',
    field_unit: 'c',
    field_process_code: 'PROC-P8',
    recommended_reason: '同工艺、同单位候选',
    conflict_reasons: [],
  };
}

function submission(type, suffix, sourceKind = 'LIMS', batchId = null) {
  return {
    source_kind: sourceKind,
    source_reference: `p8-source-${suffix}`,
    import_batch_id: batchId,
    profile_id: PROFILE_ID,
    profile_version: 1,
    process_code: 'PROC-P8',
    exception_type: type,
    conflict_kind: `P8_${type}`,
    raw_tag: `P8.TAG.${suffix}`,
    sampled_at: NOW,
    candidate_value: 88.5,
    source_unit: 'c',
    candidates: [candidate()],
    reason: `P8 ${type} 专项事实`,
  };
}

function expectCode(fn, code) {
  assert.throws(fn, error => error && error.errorCode === code);
}

function assertReverseBlocked(db, reverseSql, label, mutate) {
  db.exec('SAVEPOINT p8_reverse_case');
  try {
    mutate();
    assert.throws(
      () => db.exec(reverseSql),
      /v62 reverse blocked: P8 workflow facts exist/,
      `${label} 必须阻断 v62 reverse`,
    );
    assert.strictEqual(tableHasV62(db), true, `${label} 阻断后不得破坏 v62 表`);
  } finally {
    db.exec('ROLLBACK TO p8_reverse_case; RELEASE p8_reverse_case');
  }
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v61-p8-'));
  app.setPath('userData', dir);
  const database = require(path.join(root, 'dist', 'main', 'database'));
  const migrations = require(path.join(root, 'dist', 'main', 'db-migrations'));
  const { MappingExceptionRepository } = require(
    path.join(root, 'dist', 'repositories', 'mapping-exception-repository'),
  );
  const { MappingRevisionRepository } = require(
    path.join(root, 'dist', 'repositories', 'mapping-revision-repository'),
  );
  const { MappingExceptionService } = require(
    path.join(root, 'dist', 'services', 'mapping-exception-service'),
  );
  const { SourceProfileService } = require(
    path.join(root, 'dist', 'services', 'source-profile-service'),
  );

  console.log('V6.1 P8 映射例外统一队列专项');

  database.initDatabase(path.join(dir, 'p8-main.db'));
  const db = database.getDatabase();
  seedDomain(db);
  db.exec(`CREATE TABLE p8_test_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    action_code TEXT NOT NULL,
    target_id TEXT NOT NULL,
    detail_json TEXT NOT NULL
  )`);
  const auditSink = {
    write(event) {
      db.prepare(`INSERT INTO p8_test_audit(action_code,target_id,detail_json)
        VALUES (?,?,?)`).run(event.actionCode, event.targetId, JSON.stringify(event.detail));
    },
  };
  const exceptionRepository = new MappingExceptionRepository(db);
  const revisionRepository = new MappingRevisionRepository(db);
  const sourceProfileService = new SourceProfileService(db, auditSink, revisionRepository);
  const service = new MappingExceptionService(
    exceptionRepository,
    revisionRepository,
    sourceProfileService,
    auditSink,
  );

  run('TC61-P8-001 fresh 迁移链落到当前 head 且 v62 结构/FK 完整', () => {
    assert.strictEqual(
      db.pragma('user_version', { simple: true }),
      migrations.LATEST_MIGRATION_VERSION,
    );
    for (const required of [
      'fingerprint_sha256', 'source_kind', 'candidates_json', 'proposed_rule_json',
      'assigned_to_user_id', 'resolution_note', 'row_revision', 'updated_at',
    ]) assert(columns(db).includes(required), `fresh v62 缺少 ${required}`);
    assert.deepStrictEqual(db.pragma('foreign_key_check'), []);
    exceptionRepository.assertSchema();
  });

  run('TC61-P8-002 v61 存量 BACKFILL evidence/hash/行数原样迁移，且可安全 reverse', () => {
    const migrationPath = path.join(dir, 'p8-v61-upgrade.db');
    db.pragma('wal_checkpoint(TRUNCATE)');
    fs.copyFileSync(path.join(dir, 'p8-main.db'), migrationPath);
    const Database = require('better-sqlite3');
    const oldDb = new Database(migrationPath);
    oldDb.pragma('foreign_keys = ON');
    // This raw copy has head triggers, but did not pass through initDatabase.
    require(path.join(root, 'dist/main/migrations/v125')).bindEvidenceDefinitionFunctions(oldDb);
    const { reverseEvidenceFixturePacks } = require('./domains/migration-reliability');
    oldDb.exec('DELETE FROM historian_mapping_exceptions');
    reverseEvidenceFixturePacks(oldDb, migrations);
    require('./helpers/reverse-v117-fixture')(oldDb, migrations);
    oldDb.exec(migrations.V62_REVERSE_SQL);
    assert.deepStrictEqual(columns(oldDb), V61_COLUMNS);
    const before = insertLegacyBackfill(oldDb, 'preserve');
    oldDb.pragma('user_version = 61');
    migrations.finalizeMigrationBaseline(oldDb);
    assert.strictEqual(
      oldDb.pragma('user_version', { simple: true }),
      migrations.LATEST_MIGRATION_VERSION,
    );
    const migrated = oldDb.prepare(`SELECT source_kind,evidence_json,evidence_sha256
      FROM historian_mapping_exceptions WHERE exception_id='p8-exception-preserve'`).get();
    assert.deepStrictEqual(migrated, {
      source_kind: 'BACKFILL',
      evidence_json: before.evidenceJson,
      evidence_sha256: before.evidenceSha,
    });
    assert.strictEqual(
      oldDb.prepare('SELECT COUNT(*) AS n FROM historian_mapping_exceptions').get().n,
      1,
    );
    assert.deepStrictEqual(oldDb.pragma('foreign_key_check'), []);
    reverseEvidenceFixturePacks(oldDb, migrations);
    require('./helpers/reverse-v117-fixture')(oldDb, migrations);
    oldDb.exec(migrations.V62_REVERSE_SQL);
    assert.deepStrictEqual(columns(oldDb), V61_COLUMNS);
    const reversed = oldDb.prepare(`SELECT evidence_json,evidence_sha256
      FROM historian_mapping_exceptions`).get();
    assert.deepStrictEqual(reversed, {
      evidence_json: before.evidenceJson,
      evidence_sha256: before.evidenceSha,
    });
    oldDb.close();
  });

  const dcsBatch = insertBatch(db, 'dcs');
  run('TC61-P8-003 DCS/LIMS 指纹幂等，七类例外都持久化为 DB 事实', () => {
    const limsFirst = service.submit(submission('UNMAPPED_TAG', 'lims-idem'), ACTOR);
    const limsReplay = service.submit(submission('UNMAPPED_TAG', 'lims-idem'), ACTOR);
    assert.strictEqual(limsFirst.idempotent, false);
    assert.strictEqual(limsReplay.idempotent, true);
    assert.strictEqual(limsReplay.exception.exception_id, limsFirst.exception.exception_id);

    const dcsFirst = service.submit(
      submission('AMBIGUOUS_MATCH', 'dcs-idem', 'DCS', dcsBatch),
      ACTOR,
    );
    const dcsReplay = service.submit(
      submission('AMBIGUOUS_MATCH', 'dcs-idem', 'DCS', dcsBatch),
      ACTOR,
    );
    assert.strictEqual(dcsFirst.idempotent, false);
    assert.strictEqual(dcsReplay.idempotent, true);
    assert.strictEqual(dcsReplay.exception.exception_id, dcsFirst.exception.exception_id);

    TYPES.slice(2).forEach((type, index) => {
      service.submit(submission(type, `type-${index}`), ACTOR);
    });
    const persisted = new Set(
      db.prepare(`SELECT exception_type FROM historian_mapping_exceptions
        WHERE source_kind IN ('DCS','LIMS')`).all().map(row => row.exception_type),
    );
    assert.deepStrictEqual([...persisted].sort(), [...TYPES].sort());
  });

  run('TC61-P8-004 七类型和五状态由 DB CHECK 防守', () => {
    const row = db.prepare(`SELECT exception_id FROM historian_mapping_exceptions
      WHERE source_kind='LIMS' LIMIT 1`).get();
    assert.throws(
      () => db.prepare(`UPDATE historian_mapping_exceptions SET exception_type='UNKNOWN'
        WHERE exception_id=?`).run(row.exception_id),
      /CHECK constraint failed/,
    );
    assert.throws(
      () => db.prepare(`UPDATE historian_mapping_exceptions SET status='DONE'
        WHERE exception_id=?`).run(row.exception_id),
      /CHECK constraint failed/,
    );
    assert.throws(
      () => service.submit({ ...submission('UNMAPPED_TAG', 'too-many'), candidates: [
        candidate(), candidate(), candidate(), candidate(),
      ] }, ACTOR),
      error => error && error.errorCode === 'MAPEXC_INPUT_INVALID',
    );
  });

  run('TC61-P8-005 reverse 对 DCS/LIMS/指派/拟议规则/终态任一事实 loud fail', () => {
    assertReverseBlocked(db, migrations.V62_REVERSE_SQL, 'DCS', () => {
      service.submit(submission('UNMAPPED_TAG', 'reverse-dcs', 'DCS', dcsBatch), ACTOR);
    });
    assertReverseBlocked(db, migrations.V62_REVERSE_SQL, 'LIMS', () => {
      service.submit(submission('UNMAPPED_TAG', 'reverse-lims'), ACTOR);
    });
    for (const [label, mutate] of [
      ['指派', exception => service.assign({
        exception_id: exception.exception_id,
        expected_row_revision: exception.row_revision,
        assigned_to_user_id: ACTOR.userId,
        assigned_to_name: ACTOR.operatorName,
        note: '认领并复核',
      }, ACTOR)],
      ['拟议规则', exception => service.proposeRule({
        exception_id: exception.exception_id,
        expected_row_revision: exception.row_revision,
        field_code: 'temp_p8',
        scale_factor: 1,
        offset_value: 0,
        source_unit: 'c',
        target_unit: 'c',
        resolution_note: '提交候选规则等待审批',
      }, ACTOR)],
      ['终态', exception => service.finish({
        exception_id: exception.exception_id,
        expected_row_revision: exception.row_revision,
        resolution_note: '人工确认不发布规则并关闭',
        outcome: 'REJECTED',
      }, ACTOR)],
    ]) {
      assertReverseBlocked(db, migrations.V62_REVERSE_SQL, label, () => {
        const created = service.submit(submission('UNMAPPED_TAG', `reverse-${label}`), ACTOR)
          .exception;
        mutate(created);
      });
    }
  });

  let pending;
  run('TC61-P8-006 乐观 row_revision 拦截并发覆盖，人工规则进入 PENDING_APPROVAL', () => {
    const created = service.submit(submission('UNMAPPED_TAG', 'approval'), ACTOR).exception;
    const assigned = service.assign({
      exception_id: created.exception_id,
      expected_row_revision: created.row_revision,
      assigned_to_user_id: ACTOR.userId,
      assigned_to_name: ACTOR.operatorName,
      note: '管理员认领',
    }, ACTOR);
    assert.strictEqual(assigned.status, 'ASSIGNED');
    expectCode(() => service.assign({
      exception_id: created.exception_id,
      expected_row_revision: created.row_revision,
      assigned_to_user_id: ACTOR.userId,
      assigned_to_name: ACTOR.operatorName,
      note: '陈旧页面重复认领',
    }, ACTOR), 'MAPEXC_REVISION_CONFLICT');
    pending = service.proposeRule({
      exception_id: assigned.exception_id,
      expected_row_revision: assigned.row_revision,
      field_code: 'temp_p8',
      scale_factor: 1,
      offset_value: 0,
      source_unit: 'c',
      target_unit: 'c',
      resolution_note: '人工确认候选，提交审批',
    }, ACTOR);
    assert.strictEqual(pending.status, 'PENDING_APPROVAL');
    assert.strictEqual(pending.row_revision, assigned.row_revision + 1);
  });

  let impact;
  run('TC61-P8-007 发布失败时例外/revision/审计同事务回滚', () => {
    impact = service.previewRuleImpact({
      exception_id: pending.exception_id,
      expected_row_revision: pending.row_revision,
    });
    const before = {
      current: db.prepare(`SELECT current_mapping_revision AS n FROM source_profiles
        WHERE profile_id=? AND version=1`).get(PROFILE_ID).n,
      revisions: db.prepare(`SELECT COUNT(*) AS n FROM source_profile_mapping_revisions
        WHERE profile_id=? AND profile_version=1`).get(PROFILE_ID).n,
      audits: db.prepare('SELECT COUNT(*) AS n FROM p8_test_audit').get().n,
    };
    expectCode(() => service.approveRule({
      exception_id: pending.exception_id,
      expected_row_revision: pending.row_revision,
      idempotency_key: 'p8-approve-invalid-impact',
      expected_mapping_revision: 0,
      expected_impact_scope_sha256: 'f'.repeat(64),
      change_summary: 'P8 伪造影响范围',
      approval_reason: '必须整体回滚',
    }, ACTOR), 'MAPREV_IMPACT_STALE');
    const afterException = service.get({ exception_id: pending.exception_id });
    assert.strictEqual(afterException.status, 'PENDING_APPROVAL');
    assert.strictEqual(afterException.row_revision, pending.row_revision);
    assert.deepStrictEqual({
      current: db.prepare(`SELECT current_mapping_revision AS n FROM source_profiles
        WHERE profile_id=? AND version=1`).get(PROFILE_ID).n,
      revisions: db.prepare(`SELECT COUNT(*) AS n FROM source_profile_mapping_revisions
        WHERE profile_id=? AND profile_version=1`).get(PROFILE_ID).n,
      audits: db.prepare('SELECT COUNT(*) AS n FROM p8_test_audit').get().n,
    }, before);
  });

  run('TC61-P8-008 成功发布新 revision，但 selected receipts 为空且不触发 backfill', () => {
    const beforeOps = db.prepare(
      'SELECT COUNT(*) AS n FROM historian_mapping_backfill_operations',
    ).get().n;
    const beforeUnmapped = db.prepare('SELECT COUNT(*) AS n FROM historian_unmapped_rows').get().n;
    const result = service.approveRule({
      exception_id: pending.exception_id,
      expected_row_revision: pending.row_revision,
      idempotency_key: 'p8-approve-valid-impact',
      expected_mapping_revision: 0,
      expected_impact_scope_sha256: impact.impact_scope_sha256,
      change_summary: 'P8 人工确认并发布位号规则',
      approval_reason: '字段、单位、工艺作用域和图谱绑定均已复核',
    }, ACTOR);
    assert.strictEqual(result.exception.status, 'RESOLVED');
    assert.strictEqual(result.exception.published_mapping_revision, 1);
    assert.strictEqual(result.published.mapping_revision, 1);
    assert.strictEqual(
      db.prepare(`SELECT current_mapping_revision AS n FROM source_profiles
        WHERE profile_id=? AND version=1`).get(PROFILE_ID).n,
      1,
    );
    assert.strictEqual(
      db.prepare(`SELECT COUNT(*) AS n FROM historian_mapping_backfill_operations`).get().n,
      beforeOps,
      '规则发布不得隐式创建 B8 backfill operation',
    );
    assert.strictEqual(
      db.prepare('SELECT COUNT(*) AS n FROM historian_unmapped_rows').get().n,
      beforeUnmapped,
      '规则发布不得消费任何历史未映射行',
    );
    const approvedAudit = db.prepare(`SELECT detail_json FROM p8_test_audit
      WHERE action_code='MAPPING_EXCEPTION_RULE_APPROVED'
      AND target_id=? ORDER BY id DESC LIMIT 1`).get(pending.exception_id);
    assert(approvedAudit, '成功审批必须留同步审计');
    const detail = JSON.parse(approvedAudit.detail_json);
    assert.deepStrictEqual(detail.selected_receipt_ids, []);
  });

  assert.deepStrictEqual(db.pragma('foreign_key_check'), []);
  console.log(`v61-p8-mapping-exception-queue: ${passed}/${passed} passed`);
}

app.whenReady().then(main).then(() => {
  app.quit();
}).catch(error => {
  console.error(error);
  app.exit(1);
});
