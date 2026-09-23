'use strict';

/* V6.1 B8 · 映射版本、审计与安全回灌专项（TC61-MAPREV-001～009）。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const root = path.resolve(__dirname, '..');
const serviceSource = fs.readFileSync(
  path.join(root, 'src', 'services', 'mapping-revision-service.ts'),
  'utf8',
);
assert(!/INSERT\s+OR\s+IGNORE/i.test(serviceSource),
  'B8 安全回灌不得使用 INSERT OR IGNORE 吞掉冲突');
assert(/selected_receipt_ids/.test(serviceSource) && !/reprocessUnmapped\(batchId\?\)/.test(serviceSource),
  'B8 回灌必须只接受明确选择的回执集合');

const {
  SourceProfileService,
  SourceProfileError,
} = require(path.join(root, 'dist', 'services', 'source-profile-service'));
const {
  MappingRevisionRepository,
} = require(path.join(root, 'dist', 'repositories', 'mapping-revision-repository'));
const {
  MappingRevisionService,
  MappingRevisionServiceError,
} = require(path.join(root, 'dist', 'services', 'mapping-revision-service'));

const PROFILE_ID = '11111111-1111-4111-8111-111111111111';
const ACTOR = { userId: 7, operatorName: 'B8 管理员' };
const HEADER_SHA = 'a'.repeat(64);

const DDL = `
  PRAGMA foreign_keys=ON;
  CREATE TABLE process_defs (process_code TEXT PRIMARY KEY);
  CREATE TABLE field_dictionary (
    field_code TEXT PRIMARY KEY,
    field_name TEXT NOT NULL,
    unit TEXT,
    process_code TEXT
  );
  CREATE TABLE cp_graph_nodes (
    node_id TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    process_code TEXT
  );
  CREATE TABLE cp_graph_node_metrics (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    node_id TEXT NOT NULL,
    field_code TEXT NOT NULL,
    UNIQUE(node_id, field_code)
  );
  CREATE TABLE historian_tag_mappings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tag_name TEXT NOT NULL UNIQUE,
    field_code TEXT NOT NULL,
    scale_factor REAL NOT NULL DEFAULT 1,
    offset_value REAL NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE source_profiles (
    profile_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    source_system_code TEXT NOT NULL,
    source_system_name TEXT NOT NULL,
    plant_code TEXT,
    unit_code TEXT,
    process_code TEXT NOT NULL,
    equipment_report_id TEXT,
    file_name_regex TEXT NOT NULL,
    sheet_name TEXT,
    adapter_kind TEXT NOT NULL,
    layout TEXT NOT NULL,
    header_row INTEGER NOT NULL,
    unit_row INTEGER,
    header_fingerprint_sha256 TEXT,
    default_timezone TEXT NOT NULL,
    quality_code_json TEXT NOT NULL DEFAULT '{}',
    unit_convention_json TEXT NOT NULL DEFAULT '{}',
    applicable_scope TEXT,
    status TEXT NOT NULL,
    current_mapping_revision INTEGER NOT NULL DEFAULT 0,
    created_by_user_id INTEGER NOT NULL,
    created_by_name TEXT NOT NULL,
    approved_by_user_id INTEGER,
    approved_by_name TEXT,
    approved_at TEXT,
    disabled_by_user_id INTEGER,
    disabled_by_name TEXT,
    disabled_at TEXT,
    first_used_at TEXT,
    last_used_at TEXT,
    hit_count INTEGER NOT NULL DEFAULT 0,
    last_failure_code TEXT,
    last_failure_message TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(profile_id, version)
  );
  CREATE UNIQUE INDEX ux_source_profiles_one_approved
    ON source_profiles(profile_id) WHERE status='approved';
  CREATE TABLE source_profile_operations (
    idempotency_key TEXT PRIMARY KEY,
    operation TEXT NOT NULL,
    request_sha256 TEXT NOT NULL,
    actor_user_id INTEGER NOT NULL,
    profile_id TEXT NOT NULL,
    profile_version INTEGER NOT NULL,
    result_revision INTEGER NOT NULL,
    result_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE source_profile_mapping_revisions (
    profile_id TEXT NOT NULL,
    profile_version INTEGER NOT NULL,
    mapping_revision INTEGER NOT NULL,
    status TEXT NOT NULL,
    snapshot_sha256 TEXT NOT NULL,
    mapping_count INTEGER NOT NULL,
    approved_by_user_id INTEGER NOT NULL,
    approved_by_name TEXT NOT NULL,
    approved_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY(profile_id, profile_version, mapping_revision)
  );
  CREATE TABLE source_profile_mappings (
    mapping_id TEXT PRIMARY KEY,
    profile_id TEXT NOT NULL,
    profile_version INTEGER NOT NULL,
    mapping_revision INTEGER NOT NULL,
    process_code TEXT NOT NULL,
    raw_tag TEXT NOT NULL,
    raw_tag_normalized TEXT NOT NULL,
    field_code TEXT NOT NULL,
    scale_factor REAL NOT NULL,
    offset_value REAL NOT NULL,
    source_unit TEXT,
    target_unit TEXT,
    legacy_mapping_id INTEGER,
    created_at TEXT NOT NULL,
    UNIQUE(profile_id, profile_version, mapping_revision, process_code, raw_tag_normalized)
  );
  CREATE TABLE source_mapping_revision_governance (
    profile_id TEXT NOT NULL,
    profile_version INTEGER NOT NULL,
    mapping_revision INTEGER NOT NULL,
    base_mapping_revision INTEGER NOT NULL,
    governance_origin TEXT NOT NULL,
    change_summary TEXT NOT NULL,
    approval_reason TEXT,
    impact_scope_json TEXT NOT NULL,
    impact_scope_sha256 TEXT NOT NULL,
    approved_by_user_id INTEGER NOT NULL,
    approved_by_name TEXT NOT NULL,
    approved_at TEXT NOT NULL,
    PRIMARY KEY(profile_id, profile_version, mapping_revision),
    FOREIGN KEY(profile_id, profile_version, mapping_revision)
      REFERENCES source_profile_mapping_revisions(profile_id, profile_version, mapping_revision)
  );
  CREATE TABLE historian_import_batches (
    batch_id INTEGER PRIMARY KEY AUTOINCREMENT,
    file_name TEXT NOT NULL,
    file_sha256 TEXT NOT NULL UNIQUE,
    process_code TEXT,
    data_origin TEXT NOT NULL DEFAULT 'LEGACY_EXISTING'
  );
  CREATE TABLE historian_samples (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id INTEGER NOT NULL,
    field_code TEXT NOT NULL,
    sampled_at TEXT NOT NULL,
    value REAL NOT NULL,
    data_origin TEXT NOT NULL DEFAULT 'LEGACY_EXISTING',
    UNIQUE(field_code, sampled_at)
  );
  CREATE TABLE historian_unmapped_rows (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id INTEGER NOT NULL,
    tag_name TEXT NOT NULL,
    sampled_at TEXT NOT NULL,
    value REAL NOT NULL
  );
  CREATE TABLE historian_import_mapping_receipts (
    batch_id INTEGER PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    request_sha256 TEXT NOT NULL,
    mapping_scope TEXT NOT NULL CHECK(mapping_scope IN ('SCOPED','LEGACY_UNSCOPED')),
    profile_id TEXT,
    profile_version INTEGER,
    mapping_revision INTEGER,
    mapping_snapshot_sha256 TEXT,
    template_id TEXT,
    template_version INTEGER,
    mapping_plan_json TEXT NOT NULL,
    mapping_plan_sha256 TEXT NOT NULL,
    auto_apply_count INTEGER NOT NULL,
    needs_confirmation_count INTEGER NOT NULL,
    blocked_count INTEGER NOT NULL,
    rule_approved_by_user_id INTEGER,
    rule_approved_by_name TEXT,
    operator_user_id INTEGER,
    operator_name TEXT NOT NULL,
    frozen_at TEXT NOT NULL,
    CHECK(
      (mapping_scope='SCOPED'
        AND profile_id IS NOT NULL AND profile_version IS NOT NULL AND mapping_revision IS NOT NULL)
      OR
      (mapping_scope='LEGACY_UNSCOPED'
        AND profile_id IS NULL AND profile_version IS NULL AND mapping_revision IS NULL)
    ),
    FOREIGN KEY(batch_id) REFERENCES historian_import_batches(batch_id)
  );
  CREATE INDEX idx_hist_mapping_receipts_scope
    ON historian_import_mapping_receipts(mapping_scope, frozen_at DESC);
  CREATE TABLE historian_mapping_backfill_operations (
    operation_id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    request_sha256 TEXT NOT NULL,
    profile_id TEXT NOT NULL,
    profile_version INTEGER NOT NULL,
    mapping_revision INTEGER NOT NULL,
    mapping_snapshot_sha256 TEXT NOT NULL,
    selected_receipt_ids_json TEXT NOT NULL,
    selected_receipts_sha256 TEXT NOT NULL,
    actor_user_id INTEGER NOT NULL,
    actor_name TEXT NOT NULL,
    result_json TEXT NOT NULL,
    result_sha256 TEXT NOT NULL,
    completed_at TEXT NOT NULL
  );
  CREATE TABLE historian_mapping_exceptions (
    exception_id TEXT PRIMARY KEY,
    operation_id TEXT NOT NULL,
    import_batch_id INTEGER NOT NULL,
    unmapped_row_id INTEGER NOT NULL,
    exception_type TEXT NOT NULL,
    conflict_kind TEXT NOT NULL,
    raw_tag TEXT NOT NULL,
    raw_tag_normalized TEXT NOT NULL,
    field_code TEXT,
    sampled_at TEXT NOT NULL,
    candidate_value REAL NOT NULL,
    existing_sample_id INTEGER,
    existing_value REAL,
    source_unit TEXT,
    target_unit TEXT,
    evidence_json TEXT NOT NULL,
    evidence_sha256 TEXT NOT NULL,
    status TEXT NOT NULL,
    created_by_user_id INTEGER NOT NULL,
    created_by_name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(operation_id, unmapped_row_id, exception_type, conflict_kind),
    FOREIGN KEY(operation_id) REFERENCES historian_mapping_backfill_operations(operation_id)
      DEFERRABLE INITIALLY DEFERRED
  );
  CREATE TABLE test_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    action_code TEXT NOT NULL,
    target_id TEXT NOT NULL,
    detail_json TEXT NOT NULL
  );
`;

function expectCode(code, fn) {
  assert.throws(fn, error =>
    (error instanceof SourceProfileError || error instanceof MappingRevisionServiceError
      || error?.errorCode)
    && error.errorCode === code);
}

function createHarness() {
  const db = new Database(':memory:');
  db.exec(DDL);
  db.prepare("INSERT INTO process_defs(process_code) VALUES ('PROC-A')").run();
  db.prepare(`INSERT INTO field_dictionary(field_code,field_name,unit,process_code)
    VALUES ('temp_a','温度','c','PROC-A'),('pressure_a','压力','kpa','PROC-A')`).run();
  db.prepare(`INSERT INTO cp_graph_nodes(node_id,display_name,process_code)
    VALUES ('node-a','反应器','PROC-A')`).run();
  db.prepare(`INSERT INTO cp_graph_node_metrics(node_id,field_code)
    VALUES ('node-a','temp_a'),('node-a','pressure_a')`).run();
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO source_profiles (
    profile_id,version,revision,source_system_code,source_system_name,process_code,file_name_regex,
    adapter_kind,layout,header_row,header_fingerprint_sha256,default_timezone,status,
    current_mapping_revision,created_by_user_id,created_by_name,approved_by_user_id,
    approved_by_name,approved_at,created_at,updated_at
  ) VALUES (?,1,2,'DCS-A','一线 DCS','PROC-A','^dcs-.*\\\\.csv$','csv','wide',1,?,
    'Asia/Shanghai','approved',0,7,'B8 管理员',7,'B8 管理员',?,?,?)`).run(
    PROFILE_ID, HEADER_SHA, now, now, now,
  );
  const repository = new MappingRevisionRepository(db);
  const auditSink = {
    write(event) {
      db.prepare('INSERT INTO test_audit(action_code,target_id,detail_json) VALUES (?,?,?)')
        .run(event.actionCode, event.targetId, JSON.stringify(event.detail));
    },
  };
  const sourceService = new SourceProfileService(db, auditSink, repository);
  const mappingService = new MappingRevisionService(repository, auditSink);
  return { db, repository, sourceService, mappingService, auditSink };
}

function mapping(rawTag, fieldCode = 'temp_a', sourceUnit = 'c', targetUnit = 'c') {
  return {
    raw_tag: rawTag,
    field_code: fieldCode,
    scale_factor: 1,
    offset_value: 0,
    source_unit: sourceUnit,
    target_unit: targetUnit,
  };
}

function decision(rawTag, sourceUnit, disposition, applied) {
  return {
    raw_tag: rawTag,
    source_unit: sourceUnit,
    method: applied ? 'APPROVED_PROFILE_EXACT' : 'NONE',
    reason: {
      code: applied ? 'APPROVED_PROFILE_EXACT' : 'UNMAPPED_TAG',
      message: applied ? '已审批精确映射' : '尚未映射',
    },
    evidence: [],
    candidates: [],
    disposition,
    applied_mapping: applied,
  };
}

function plan(revision, decisions) {
  const auto = decisions.filter(item => item.disposition === 'AUTO_APPLY').length;
  const confirm = decisions.filter(item => item.disposition === 'NEEDS_CONFIRMATION').length;
  const blocked = decisions.filter(item => item.disposition === 'BLOCKED').length;
  return {
    local_only: true,
    header_fingerprint_sha256: HEADER_SHA,
    source_profile: {
      profile_id: PROFILE_ID,
      version: 1,
      process_code: 'PROC-A',
      source_system_code: 'DCS-A',
      source_system_name: '一线 DCS',
      current_mapping_revision: revision,
      header_fingerprint_sha256: HEADER_SHA,
    },
    source_profile_candidates: [],
    controlled_template: { template_id: 'tpl-dcs-a', template_version: 3 },
    decisions,
    summary: {
      total: decisions.length,
      auto_apply: auto,
      needs_confirmation: confirm,
      blocked,
      disposition: blocked > 0 ? 'BLOCKED' : confirm > 0 ? 'NEEDS_CONFIRMATION' : 'AUTO_APPLY',
    },
  };
}

function applied(rawTag, revision, fieldCode = 'temp_a', sourceUnit = 'c', targetUnit = 'c') {
  return decision(rawTag, sourceUnit, 'AUTO_APPLY', {
    field_code: fieldCode,
    scale_factor: 1,
    offset_value: 0,
    source_unit: sourceUnit,
    target_unit: targetUnit,
    profile_id: PROFILE_ID,
    profile_version: 1,
    mapping_revision: revision,
    template_id: null,
    template_version: null,
  });
}

function publish(sourceService, mappingService, idempotencyKey, expectedRevision, mappings, impactHash) {
  const preview = impactHash || mappingService.previewRevisionImpact({
    profile_id: PROFILE_ID,
    profile_version: 1,
    expected_mapping_revision: expectedRevision,
    proposed_mappings: mappings,
  }).impact_scope_sha256;
  return sourceService.publishMappingRevision({
    idempotency_key: idempotencyKey,
    profile_id: PROFILE_ID,
    profile_version: 1,
    process_code: 'PROC-A',
    expected_mapping_revision: expectedRevision,
    mappings,
    governance: {
      change_summary: `发布 revision ${expectedRevision + 1}`,
      approval_reason: '现场管理员已复核字段、单位和影响范围',
      expected_impact_scope_sha256: preview,
    },
  }, ACTOR);
}

function insertBatch(db, id, suffix) {
  db.prepare(`INSERT INTO historian_import_batches(batch_id,file_name,file_sha256,process_code,data_origin)
    VALUES (?,?,?,'PROC-A','IMPORTED')`).run(id, `dcs-${suffix}.csv`, String(suffix).repeat(64).slice(0, 64));
}

(function run() {
  const { db, repository, sourceService, mappingService } = createHarness();
  const r1Mappings = [mapping('T1')];
  const firstPreview = mappingService.previewRevisionImpact({
    profile_id: PROFILE_ID,
    profile_version: 1,
    expected_mapping_revision: 0,
    proposed_mappings: r1Mappings,
  });
  assert.deepStrictEqual(firstPreview.impact_scope.changed_raw_tags, ['T1']);
  assert.deepStrictEqual(firstPreview.impact_scope.affected_receipt_ids, []);
  console.log('  ✓ TC61-MAPREV-001 影响预览冻结 changed tags、受影响回执和 hash');

  expectCode('SOURCE_MAPPING_GOVERNANCE_REQUIRED', () =>
    sourceService.publishMappingRevision({
      idempotency_key: 'maprev-r1-no-governance',
      profile_id: PROFILE_ID,
      profile_version: 1,
      process_code: 'PROC-A',
      expected_mapping_revision: 0,
      mappings: r1Mappings,
    }, ACTOR));
  const r1 = publish(sourceService, mappingService, 'maprev-r1-published', 0, r1Mappings);
  assert.strictEqual(r1.mapping_revision, 1);
  const governance1 = repository.getGovernance(PROFILE_ID, 1, 1);
  assert.strictEqual(governance1.governance_origin, 'NATIVE');
  assert.strictEqual(governance1.approved_by_user_id, ACTOR.userId);
  console.log('  ✓ TC61-MAPREV-002 revision 审批/影响范围与业务发布同事务');

  insertBatch(db, 1, '1');
  insertBatch(db, 2, '2');
  insertBatch(db, 3, '3');
  const receiptPlanR1 = plan(1, [
    applied('T1', 1),
    decision('T2', 'f', 'BLOCKED', null),
    decision('UNKNOWN', null, 'BLOCKED', null),
  ]);
  const frozen1 = mappingService.freezeImportReceipt({
    idempotency_key: 'maprev-freeze-receipt-1',
    batch_id: 1,
    mapping_plan: receiptPlanR1,
  }, ACTOR);
  assert.strictEqual(frozen1.mapping_revision, 1);
  assert.strictEqual(frozen1.mapping_snapshot_sha256, r1.snapshot_sha256);
  assert.strictEqual(frozen1.template_id, 'tpl-dcs-a');
  assert.strictEqual(frozen1.template_version, 3);
  assert.strictEqual(frozen1.rule_approved_by_user_id, ACTOR.userId);
  assert.strictEqual(frozen1.operator_user_id, ACTOR.userId);
  assert.match(frozen1.mapping_plan_sha256, /^[0-9a-f]{64}$/);
  console.log('  ✓ TC61-MAPREV-003 文件导入回执冻结 profile/template/revision/plan hash 与双重身份');

  const frozenReplay = mappingService.freezeImportReceipt({
    idempotency_key: 'maprev-freeze-receipt-1',
    batch_id: 1,
    mapping_plan: receiptPlanR1,
  }, ACTOR);
  assert.strictEqual(frozenReplay.idempotent, true);
  expectCode('MAPREV_RECEIPT_ALREADY_FROZEN', () => mappingService.freezeImportReceipt({
    idempotency_key: 'maprev-freeze-receipt-1-other',
    batch_id: 1,
    mapping_plan: receiptPlanR1,
  }, ACTOR));
  console.log('  ✓ TC61-MAPREV-004 回执冻结幂等且不可覆盖');

  mappingService.freezeImportReceipt({
    idempotency_key: 'maprev-freeze-receipt-2',
    batch_id: 2,
    mapping_plan: receiptPlanR1,
  }, ACTOR);
  const r2Mappings = [mapping('T1'), mapping('T2')];
  const r2Preview = mappingService.previewRevisionImpact({
    profile_id: PROFILE_ID,
    profile_version: 1,
    expected_mapping_revision: 1,
    proposed_mappings: r2Mappings,
  });
  assert.deepStrictEqual(r2Preview.impact_scope.changed_raw_tags, ['T2']);
  assert.deepStrictEqual(r2Preview.impact_scope.affected_receipt_ids, [1, 2]);
  expectCode('MAPREV_IMPACT_STALE', () => publish(
    sourceService,
    mappingService,
    'maprev-r2-stale-impact',
    1,
    r2Mappings,
    '0'.repeat(64),
  ));
  assert.strictEqual(db.prepare('SELECT current_mapping_revision AS n FROM source_profiles').get().n, 1);
  assert.strictEqual(db.prepare(
    'SELECT COUNT(*) AS n FROM source_profile_mapping_revisions WHERE mapping_revision=2',
  ).get().n, 0);
  const r2 = publish(sourceService, mappingService, 'maprev-r2-published', 1, r2Mappings);
  assert.strictEqual(r2.mapping_revision, 2);

  for (const row of [
    [1, 'T1', '2026-01-01T00:00:01.000Z', 10],
    [1, 'T1', '2026-01-01T00:00:02.000Z', 20],
    [1, 'T1', '2026-01-01T00:00:03.000Z', 30],
    [1, 'T2', '2026-01-01T00:00:04.000Z', 40],
    [1, 'UNKNOWN', '2026-01-01T00:00:05.000Z', 50],
    [2, 'T1', '2026-01-01T00:00:06.000Z', 60],
  ]) {
    db.prepare(`INSERT INTO historian_unmapped_rows(batch_id,tag_name,sampled_at,value)
      VALUES (?,?,?,?)`).run(...row);
  }
  db.prepare(`INSERT INTO historian_samples(batch_id,field_code,sampled_at,value)
    VALUES (2,'temp_a','2026-01-01T00:00:02.000Z',20),
           (2,'temp_a','2026-01-01T00:00:03.000Z',31)`).run();
  const result = mappingService.backfillSelectedReceipts({
    idempotency_key: 'maprev-backfill-selected-1',
    profile_id: PROFILE_ID,
    profile_version: 1,
    mapping_revision: 2,
    selected_receipt_ids: [1],
  }, ACTOR);
  assert.deepStrictEqual(result.selected_receipt_ids, [1]);
  assert.strictEqual(db.prepare(
    'SELECT COUNT(*) AS n FROM historian_unmapped_rows WHERE batch_id=2',
  ).get().n, 1);
  console.log('  ✓ TC61-MAPREV-005 回灌只处理明确选择的文件导入回执');

  assert.strictEqual(result.rows_examined, 5);
  assert.strictEqual(result.matched_rows, 4);
  assert.strictEqual(result.inserted_rows, 1);
  assert.deepStrictEqual(db.prepare(`SELECT value,data_origin FROM historian_samples
    WHERE field_code='temp_a' AND sampled_at='2026-01-01T00:00:01.000Z'`).get(), {
    value: 10, data_origin: 'IMPORTED',
  }, 'TC61-MAPREV-006：映射回填继承原导入回执来源');
  assert.strictEqual(db.prepare(`SELECT COUNT(*) AS n FROM historian_unmapped_rows
    WHERE batch_id=1 AND sampled_at='2026-01-01T00:00:01.000Z'`).get().n, 0);
  console.log('  ✓ TC61-MAPREV-006 成功行显式 INSERT 后才转移暂存证据');

  assert.strictEqual(result.exceptions.by_type.DUPLICATE_CONFLICT, 2);
  assert.strictEqual(result.exceptions.by_conflict_kind.DUPLICATE_SAME_VALUE, 1);
  assert.strictEqual(result.exceptions.by_conflict_kind.DUPLICATE_DIFFERENT_VALUE, 1);
  assert.strictEqual(db.prepare(`SELECT COUNT(*) AS n FROM historian_unmapped_rows
    WHERE batch_id=1 AND sampled_at IN (
      '2026-01-01T00:00:02.000Z','2026-01-01T00:00:03.000Z'
    )`).get().n, 2);
  assert.strictEqual(db.prepare(`SELECT COUNT(*) AS n FROM historian_mapping_exceptions
    WHERE conflict_kind IN ('DUPLICATE_SAME_VALUE','DUPLICATE_DIFFERENT_VALUE')`).get().n, 2);
  console.log('  ✓ TC61-MAPREV-007 同键同值/异值均保留例外事实与未映射原行');

  assert.strictEqual(result.exceptions.by_type.UNIT_CONFLICT, 1);
  assert.strictEqual(result.exceptions.by_type.UNMAPPED_TAG, 1);
  assert.strictEqual(result.remaining_rows, 4);
  for (const row of db.prepare(`SELECT evidence_json,evidence_sha256
    FROM historian_mapping_exceptions ORDER BY exception_id`).all()) {
    assert.doesNotThrow(() => JSON.parse(row.evidence_json));
    assert.match(row.evidence_sha256, /^[0-9a-f]{64}$/);
  }
  console.log('  ✓ TC61-MAPREV-008 单位冲突/未映射逐类计数并保留带 hash 的证据');

  const retry = mappingService.backfillSelectedReceipts({
    idempotency_key: 'maprev-backfill-selected-1',
    profile_id: PROFILE_ID,
    profile_version: 1,
    mapping_revision: 2,
    selected_receipt_ids: [1],
  }, ACTOR);
  assert.strictEqual(retry.idempotent, true);
  assert.strictEqual(retry.operation_id, result.operation_id);
  assert.strictEqual(db.prepare(
    'SELECT COUNT(*) AS n FROM historian_mapping_backfill_operations',
  ).get().n, 1);
  const failingAuditService = new MappingRevisionService(repository, {
    write() { throw new Error('audit unavailable'); },
  });
  assert.throws(() => failingAuditService.freezeImportReceipt({
    idempotency_key: 'maprev-freeze-audit-rollback',
    batch_id: 3,
    mapping_plan: plan(2, [applied('T1', 2)]),
  }, ACTOR), /audit unavailable/);
  assert.strictEqual(repository.getFrozenReceipt(3), null, '审计失败必须回滚冻结业务事实');
  assert.strictEqual(db.prepare(`SELECT COUNT(*) AS n FROM test_audit
    WHERE action_code='MAPPING_BACKFILL_COMPLETED'`).get().n, 1);
  console.log('  ✓ TC61-MAPREV-009 回灌幂等回执、同步审计与失败回滚');

  // v61：无登录态的服务层直连导入（脚本、回归、离线工具）冻结时记 operator_user_id=null，
  // 身份底线由 NOT NULL 的 operator_name 承担；管理员写路径不得因此放松。
  insertBatch(db, 4, '4');
  const anonymousFrozen = mappingService.freezeImportReceipt({
    idempotency_key: 'maprev-freeze-receipt-anonymous',
    batch_id: 4,
    mapping_plan: plan(2, [applied('T1', 2)]),
  }, { userId: null, operatorName: '离线导入脚本' });
  assert.strictEqual(anonymousFrozen.operator_user_id, null);
  assert.strictEqual(anonymousFrozen.operator_name, '离线导入脚本');
  assert.strictEqual(repository.getFrozenReceipt(4).operator_user_id, null);
  expectCode('MAPREV_INPUT_INVALID', () => mappingService.backfillSelectedReceipts({
    idempotency_key: 'maprev-backfill-anonymous',
    profile_id: PROFILE_ID,
    profile_version: 1,
    mapping_revision: 2,
    selected_receipt_ids: [1],
  }, { userId: null, operatorName: '离线导入脚本' }));
  expectCode('MAPREV_INPUT_INVALID', () => mappingService.freezeImportReceipt({
    idempotency_key: 'maprev-freeze-receipt-noname',
    batch_id: 4,
    mapping_plan: plan(2, [applied('T1', 2)]),
  }, { userId: null, operatorName: '   ' }));
  console.log('  ✓ TC61-MAPREV-010 无登录态导入冻结记 null 用户，管理员写与操作者名底线不放松');

  db.close();
  console.log('V6.1 B8 mapping revision tests passed (10/10).');
})();
