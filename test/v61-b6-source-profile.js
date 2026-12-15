'use strict';

/* V6.1 B6 · 来源档案/作用域 exact 映射专项测试（TC61-SOURCE-001～008）。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const root = path.resolve(__dirname, '..');
const preloadSource = fs.readFileSync(path.join(root, 'src', 'main', 'preload.ts'), 'utf8');
const historianSource = fs.readFileSync(path.join(root, 'src', 'services', 'historian-import-service.ts'), 'utf8');
for (const contract of [
  ['sourceProfile.disable', 'sourceProfile:disable'],
  ['sourceProfile.listLegacyExactMappings', 'sourceProfile:listLegacyExactMappings'],
]) {
  assert(preloadSource.includes(contract[1]), `B6 preload 缺少 ${contract[0]} → ${contract[1]}`);
}
assert(!preloadSource.includes("ipcRenderer.invoke('fieldMapping:resolveExact'"), 'R2 legacy exact mapping bridge must stay out of preload');
assert(!preloadSource.includes("ipcRenderer.invoke('sourceProfile:matchPreview'"),
  'B6 不得把 renderer 自报元数据的 matchPreview 暴露为可信入口');
assert(!/SELECT\s+tag_name,\s*field_code,\s*scale_factor,\s*offset_value\s+FROM\s+historian_tag_mappings\s+WHERE\s+enabled\s*=\s*1/i.test(historianSource),
  'B6 正式导入不得继续自动加载无来源作用域的旧全局 exact 映射');
const {
  SourceProfileService,
  SourceProfileError,
  SourceProfileDefinitionSchema,
  SourceProfileRefSchema,
} = require(path.join(root, 'dist', 'services', 'source-profile-service'));

const SOURCE_SCHEMA_DDL = `
  PRAGMA foreign_keys=ON;
  CREATE TABLE process_defs (
    process_code TEXT PRIMARY KEY
  );
  CREATE TABLE field_dictionary (
    field_code TEXT PRIMARY KEY,
    process_code TEXT
  );
  CREATE TABLE cp_graph_nodes (
    node_id TEXT PRIMARY KEY,
    process_code TEXT
  );
  CREATE TABLE cp_graph_node_metrics (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    node_id TEXT NOT NULL,
    field_code TEXT NOT NULL,
    UNIQUE(node_id, field_code),
    FOREIGN KEY(node_id) REFERENCES cp_graph_nodes(node_id),
    FOREIGN KEY(field_code) REFERENCES field_dictionary(field_code)
  );
  CREATE TABLE historian_tag_mappings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tag_name TEXT NOT NULL UNIQUE,
    field_code TEXT NOT NULL,
    scale_factor REAL NOT NULL DEFAULT 1,
    offset_value REAL NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE source_profiles (
    profile_id TEXT NOT NULL,
    version INTEGER NOT NULL CHECK(version>=1),
    revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1),
    source_system_code TEXT NOT NULL,
    source_system_name TEXT NOT NULL,
    plant_code TEXT,
    unit_code TEXT,
    process_code TEXT NOT NULL,
    equipment_report_id TEXT,
    file_name_regex TEXT NOT NULL,
    sheet_name TEXT,
    adapter_kind TEXT NOT NULL CHECK(adapter_kind IN ('csv','excel','json','lims')),
    layout TEXT NOT NULL CHECK(layout IN ('wide','long','table')),
    header_row INTEGER NOT NULL CHECK(header_row>=1),
    unit_row INTEGER CHECK(unit_row IS NULL OR (unit_row>=1 AND unit_row<>header_row)),
    header_fingerprint_sha256 TEXT CHECK(
      header_fingerprint_sha256 IS NULL
      OR (length(header_fingerprint_sha256)=64 AND header_fingerprint_sha256 NOT GLOB '*[^0-9a-f]*')
    ),
    default_timezone TEXT NOT NULL,
    quality_code_json TEXT NOT NULL DEFAULT '{}',
    unit_convention_json TEXT NOT NULL DEFAULT '{}',
    applicable_scope TEXT,
    status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','approved','disabled')),
    current_mapping_revision INTEGER NOT NULL DEFAULT 0 CHECK(current_mapping_revision>=0),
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
    hit_count INTEGER NOT NULL DEFAULT 0 CHECK(hit_count>=0),
    last_failure_code TEXT,
    last_failure_message TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(profile_id, version),
    FOREIGN KEY(process_code) REFERENCES process_defs(process_code)
  );
  CREATE UNIQUE INDEX ux_source_profiles_one_approved
    ON source_profiles(profile_id) WHERE status='approved';
  CREATE INDEX idx_source_profiles_match
    ON source_profiles(status, process_code, adapter_kind, layout);
  CREATE INDEX idx_source_profiles_source
    ON source_profiles(source_system_code, plant_code, unit_code, process_code);

  CREATE TABLE source_profile_operations (
    idempotency_key TEXT PRIMARY KEY,
    operation TEXT NOT NULL CHECK(operation IN ('SAVE_DRAFT','PUBLISH','DISABLE','PUBLISH_MAPPING')),
    request_sha256 TEXT NOT NULL CHECK(length(request_sha256)=64),
    actor_user_id INTEGER NOT NULL,
    profile_id TEXT NOT NULL,
    profile_version INTEGER NOT NULL,
    result_revision INTEGER NOT NULL CHECK(result_revision>=1),
    result_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY(profile_id, profile_version) REFERENCES source_profiles(profile_id, version)
  );

  CREATE TABLE source_profile_mapping_revisions (
    profile_id TEXT NOT NULL,
    profile_version INTEGER NOT NULL,
    mapping_revision INTEGER NOT NULL CHECK(mapping_revision>=1),
    status TEXT NOT NULL CHECK(status IN ('approved','disabled')),
    snapshot_sha256 TEXT NOT NULL CHECK(length(snapshot_sha256)=64),
    mapping_count INTEGER NOT NULL CHECK(mapping_count>=1),
    approved_by_user_id INTEGER NOT NULL,
    approved_by_name TEXT NOT NULL,
    approved_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY(profile_id, profile_version, mapping_revision),
    FOREIGN KEY(profile_id, profile_version) REFERENCES source_profiles(profile_id, version)
  );
  CREATE INDEX idx_source_mapping_revisions_status
    ON source_profile_mapping_revisions(profile_id, profile_version, status, mapping_revision DESC);

  CREATE TABLE source_profile_mappings (
    mapping_id TEXT PRIMARY KEY,
    profile_id TEXT NOT NULL,
    profile_version INTEGER NOT NULL,
    mapping_revision INTEGER NOT NULL,
    process_code TEXT NOT NULL,
    raw_tag TEXT NOT NULL,
    raw_tag_normalized TEXT NOT NULL,
    field_code TEXT NOT NULL,
    scale_factor REAL NOT NULL DEFAULT 1,
    offset_value REAL NOT NULL DEFAULT 0,
    source_unit TEXT,
    target_unit TEXT,
    legacy_mapping_id INTEGER,
    created_at TEXT NOT NULL,
    UNIQUE(profile_id, profile_version, mapping_revision, process_code, raw_tag_normalized),
    FOREIGN KEY(profile_id, profile_version, mapping_revision)
      REFERENCES source_profile_mapping_revisions(profile_id, profile_version, mapping_revision),
    FOREIGN KEY(process_code) REFERENCES process_defs(process_code),
    FOREIGN KEY(field_code) REFERENCES field_dictionary(field_code),
    FOREIGN KEY(legacy_mapping_id) REFERENCES historian_tag_mappings(id)
  );
  CREATE INDEX idx_source_mappings_exact
    ON source_profile_mappings(profile_id, profile_version, mapping_revision, process_code, raw_tag_normalized);
  CREATE INDEX idx_source_mappings_legacy_assignment
    ON source_profile_mappings(legacy_mapping_id) WHERE legacy_mapping_id IS NOT NULL;

  CREATE TABLE test_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    action_code TEXT NOT NULL,
    target_id TEXT NOT NULL,
    actor_user_id INTEGER NOT NULL,
    actor_name TEXT NOT NULL,
    detail_json TEXT NOT NULL
  );
`;

const actor = { userId: 7, operatorName: 'B6 管理员' };
const fingerprint = char => char.repeat(64);

function definition(overrides = {}) {
  return {
    source_system_code: 'DCS-A',
    source_system_name: 'DCS A',
    plant_code: 'PLANT-1',
    unit_code: 'UNIT-1',
    process_code: 'PROC-A',
    equipment_report_id: 'TREND-EXPORT',
    file_name_regex: '^DCS_[0-9]{8}\\.csv$',
    sheet_name: null,
    adapter_kind: 'csv',
    layout: 'wide',
    header_row: 1,
    unit_row: 2,
    header_fingerprint_sha256: fingerprint('a'),
    default_timezone: 'Asia/Shanghai',
    quality_code_convention: { GOOD: 'good', BAD: 'bad' },
    unit_convention: { temperature: 'degC' },
    applicable_scope: '一厂一装置',
    ...overrides,
  };
}

function createHarness(options = {}) {
  const db = new Database(':memory:');
  db.exec(SOURCE_SCHEMA_DDL);
  require('./helpers/rebind-queue-fixture')(db);
  db.prepare('INSERT INTO process_defs(process_code) VALUES (?)').run('PROC-A');
  db.prepare('INSERT INTO process_defs(process_code) VALUES (?)').run('PROC-B');
  db.prepare('INSERT INTO field_dictionary(field_code,process_code) VALUES (?,?)').run('temp_a', 'PROC-A');
  db.prepare('INSERT INTO field_dictionary(field_code,process_code) VALUES (?,?)').run('press_a', 'PROC-A');
  db.prepare('INSERT INTO field_dictionary(field_code,process_code) VALUES (?,?)').run('temp_b', 'PROC-B');
  db.prepare('INSERT INTO cp_graph_nodes(node_id,process_code) VALUES (?,?)').run('node-a', 'PROC-A');
  db.prepare('INSERT INTO cp_graph_nodes(node_id,process_code) VALUES (?,?)').run('node-b', 'PROC-B');
  db.prepare('INSERT INTO cp_graph_node_metrics(node_id,field_code) VALUES (?,?)').run('node-a', 'temp_a');
  db.prepare('INSERT INTO cp_graph_node_metrics(node_id,field_code) VALUES (?,?)').run('node-a', 'press_a');
  db.prepare('INSERT INTO cp_graph_node_metrics(node_id,field_code) VALUES (?,?)').run('node-b', 'temp_b');
  const auditSink = options.auditFailure
    ? { write() { throw new Error('AUDIT_DOWN'); } }
    : {
        write(event) {
          db.prepare(`INSERT INTO test_audit(action_code,target_id,actor_user_id,actor_name,detail_json)
            VALUES (?,?,?,?,?)`).run(
            event.actionCode, event.targetId, event.actor.userId, event.actor.operatorName,
            JSON.stringify(event.detail),
          );
        },
      };
  return { db, service: new SourceProfileService(db, auditSink) };
}

function save(service, key, profile = definition(), ref = {}) {
  return service.saveDraft({ idempotency_key: key, profile, ...ref }, actor);
}

let operationSequence = 0;
function operationKey(operation) {
  operationSequence += 1;
  return `source-${operation}-${operationSequence}`;
}

function publish(service, ref, operationActor = actor, idempotencyKey = operationKey('publish')) {
  return service.publish({ idempotency_key: idempotencyKey, ...ref }, operationActor);
}

function disable(service, ref, operationActor = actor, idempotencyKey = operationKey('disable')) {
  return service.disable({ idempotency_key: idempotencyKey, ...ref }, operationActor);
}

function publishMappingRevision(
  service,
  input,
  operationActor = actor,
  idempotencyKey = operationKey('mapping'),
) {
  return service.publishMappingRevision({ idempotency_key: idempotencyKey, ...input }, operationActor);
}

function expectCode(expected, fn) {
  assert.throws(fn, error => {
    assert(error instanceof SourceProfileError, `expected SourceProfileError, got ${error && error.name}`);
    assert.strictEqual(error.errorCode, expected);
    return true;
  });
}

function run(name, fn) {
  const harnesses = [];
  const make = options => {
    const harness = createHarness(options);
    harnesses.push(harness);
    return harness;
  };
  try {
    fn(make);
    console.log(`✓ ${name}`);
  } finally {
    for (const harness of harnesses) harness.db.close();
  }
}

run('TC61-SOURCE-001 strict draft schema + idempotent create', make => {
  const { db, service } = make();
  // Zod 4 升级后，保留历史 GUID、字典默认值和严格对象约束。
  const profile = definition();
  delete profile.quality_code_convention;
  delete profile.unit_convention;
  const parsed = SourceProfileDefinitionSchema.parse(profile);
  assert.deepStrictEqual(parsed.quality_code_convention, {});
  assert.deepStrictEqual(parsed.unit_convention, {});
  assert.deepStrictEqual(SourceProfileDefinitionSchema.parse(definition()).unit_convention, { temperature: 'degC' });
  assert.strictEqual(SourceProfileDefinitionSchema.safeParse(definition({ unit_convention: { x: 1 } })).success, false);
  assert.strictEqual(SourceProfileDefinitionSchema.safeParse(definition({ unknown_option: 1 })).success, false);
  const ref = { profile_id: '11111111-1111-1111-1111-111111111111', idempotency_key: 'source-001-ref', version: 1, expected_revision: 1 };
  assert.deepStrictEqual(SourceProfileRefSchema.parse(ref), ref);
  assert.strictEqual(SourceProfileRefSchema.safeParse({ ...ref, profile_id: 'not-a-guid' }).success, false);
  assert.strictEqual(SourceProfileRefSchema.safeParse({ ...ref, version: undefined }).success, false);
  // 档案认可的历史 ID 也必须能进入 V7 映射预览与审批清单。
  const { SourceInput, PreviewInput, WorklistInput } = require('../dist/services/mapping-change-governance');
  const source = { profile_id: ref.profile_id, version: 1 };
  assert.deepStrictEqual(SourceInput.parse(source), source);
  const studio = { entry: 'STUDIO', profile_id: ref.profile_id, profile_version: 1,
    expected_mapping_revision: 0, mappings: [{ raw_tag: 'TI-1', field_code: 'temp' }] };
  assert.strictEqual(PreviewInput.parse({ draft: studio }).draft.profile_id, ref.profile_id);
  const exception = { entry: 'EXCEPTION', exception_id: ref.profile_id,
    expected_row_revision: 1, rule: { field_code: 'temp' } };
  assert.strictEqual(PreviewInput.parse({ draft: exception }).draft.exception_id, ref.profile_id);
  const page = { before: '2024-02-29T12:34Z', cursor: ref.profile_id, limit: 1 };
  assert.deepStrictEqual(WorklistInput.parse(page), page);
  assert.strictEqual(WorklistInput.safeParse({ ...page, before: '2024-02-29T12:34+08:00' }).success, false);
  assert.strictEqual(WorklistInput.safeParse({ ...page, cursor: 'invalid' }).success, false);
  assert.strictEqual(PreviewInput.safeParse({ draft: { ...studio, profile_id: 'invalid' } }).success, false);

  expectCode('SOURCE_INPUT_INVALID', () => save(service, 'source-001-invalid', definition({ default_timezone: 'Mars/Base' })));
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM source_profiles').get().n, 0);
  const created = save(service, 'source-001-create');
  const retry = save(service, 'source-001-create');
  assert.deepStrictEqual(retry, created);
  assert.strictEqual(created.status, 'draft');
  assert.strictEqual(created.version, 1);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM test_audit').get().n, 1);
  expectCode('SOURCE_IDEMPOTENCY_CONFLICT', () =>
    save(service, 'source-001-create', definition({ source_system_name: 'changed' })));
  expectCode('SOURCE_IDEMPOTENCY_ACTOR_CONFLICT', () =>
    service.saveDraft({ idempotency_key: 'source-001-create', profile: definition() }, {
      userId: 8,
      operatorName: '另一管理员',
    }));
});

run('TC61-SOURCE-002 optimistic revision + audit rollback', make => {
  const { db, service } = make();
  const created = save(service, 'source-002-create');
  const updated = save(service, 'source-002-update', definition({ source_system_name: 'DCS A2' }), {
    profile_id: created.profile_id,
    version: created.version,
    expected_revision: created.revision,
  });
  assert.strictEqual(updated.revision, 2);
  expectCode('SOURCE_PROFILE_REVISION_CONFLICT', () =>
    save(service, 'source-002-stale', definition(), {
      profile_id: created.profile_id,
      version: created.version,
      expected_revision: created.revision,
    }));

  const failed = make({ auditFailure: true });
  assert.throws(() => save(failed.service, 'source-002-audit-fail'), /AUDIT_DOWN/);
  assert.strictEqual(failed.db.prepare('SELECT COUNT(*) AS n FROM source_profiles').get().n, 0,
    '审计失败必须回滚业务写');
});

run('TC61-SOURCE-003 draft → approved → versioned supersession → disabled', make => {
  const { db, service } = make();
  const v1draft = save(service, 'source-003-v1');
  const v1Ref = {
    profile_id: v1draft.profile_id,
    version: 1,
    expected_revision: v1draft.revision,
  };
  const v1 = publish(service, v1Ref, actor, 'source-003-publish-v1');
  const auditAfterPublish = db.prepare('SELECT COUNT(*) AS n FROM test_audit').get().n;
  assert.deepStrictEqual(
    publish(service, v1Ref, actor, 'source-003-publish-v1'),
    v1,
    '发布重试必须命中持久化幂等回执',
  );
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM test_audit').get().n, auditAfterPublish,
    '发布重试不得重复审计');
  assert.strictEqual(v1.status, 'approved');
  const v2draft = save(service, 'source-003-v2', definition({ source_system_name: 'DCS A v2' }), {
    profile_id: v1.profile_id,
    base_version: 1,
    expected_revision: v1.revision,
  });
  assert.strictEqual(v2draft.version, 2);
  const v2 = publish(service, {
    profile_id: v2draft.profile_id,
    version: 2,
    expected_revision: v2draft.revision,
  }, actor);
  assert.strictEqual(v2.status, 'approved');
  assert.strictEqual(service.list({ status: 'approved' }).length, 1);
  assert.strictEqual(service.list().find(profile => profile.version === 1).status, 'disabled');
  const disableRef = {
    profile_id: v2.profile_id,
    version: 2,
    expected_revision: v2.revision,
  };
  const disabled = disable(service, disableRef, actor, 'source-003-disable-v2');
  const auditAfterDisable = db.prepare('SELECT COUNT(*) AS n FROM test_audit').get().n;
  assert.deepStrictEqual(
    disable(service, disableRef, actor, 'source-003-disable-v2'),
    disabled,
    '停用重试必须命中持久化幂等回执',
  );
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM test_audit').get().n, auditAfterDisable,
    '停用重试不得重复审计');
  assert.strictEqual(disabled.status, 'disabled');
  assert.strictEqual(db.prepare(`SELECT COUNT(*) AS n FROM source_profile_operations
    WHERE operation IN ('PUBLISH','DISABLE')`).get().n, 3,
  '两次发布与一次停用均应留持久化幂等回执');
  const recovery = save(service, 'source-003-recovery', definition({ source_system_name: 'DCS A restored' }), {
    profile_id: disabled.profile_id, base_version: disabled.version, expected_revision: disabled.revision,
  });
  assert.strictEqual(recovery.version, 3);
  assert.strictEqual(recovery.status, 'draft');
  const v3 = publish(service, { profile_id: recovery.profile_id, version: recovery.version, expected_revision: recovery.revision }, actor);
  assert.deepStrictEqual(service.list({ status: 'approved' }).map(row => row.version), [v3.version]);
});

run('TC61-SOURCE-004 approved deterministic matching; weak/ambiguous never auto-select', make => {
  const { service } = make();
  const draft = save(service, 'source-004-one');
  assert.strictEqual(service.matchPreview({
    file_name: 'DCS_20260729.csv',
    process_code: 'PROC-A',
    adapter_kind: 'csv',
    layout: 'wide',
    header_fingerprint_sha256: fingerprint('a'),
  }).outcome, 'NO_MATCH', 'draft 不参与匹配');
  const approved = publish(service, {
    profile_id: draft.profile_id, version: 1, expected_revision: draft.revision,
  }, actor);
  const matched = service.matchPreview({
    file_name: 'DCS_20260729.csv',
    process_code: 'PROC-A',
    adapter_kind: 'csv',
    layout: 'wide',
    header_fingerprint_sha256: fingerprint('a'),
  });
  assert.strictEqual(matched.outcome, 'MATCHED');
  assert.strictEqual(matched.profile.profile_id, approved.profile_id);

  const weakDraft = save(service, 'source-004-weak', definition({
    source_system_code: 'DCS-WEAK',
    file_name_regex: '^WEAK_.*\\.csv$',
    header_fingerprint_sha256: null,
  }));
  publish(service, { profile_id: weakDraft.profile_id, version: 1, expected_revision: weakDraft.revision }, actor);
  assert.strictEqual(service.matchPreview({
    file_name: 'WEAK_1.csv', process_code: 'PROC-A', adapter_kind: 'csv', layout: 'wide',
  }).outcome, 'NEEDS_CONFIRMATION');

  const duplicateDraft = save(service, 'source-004-two', definition({ source_system_code: 'DCS-B' }));
  publish(service, {
    profile_id: duplicateDraft.profile_id, version: 1, expected_revision: duplicateDraft.revision,
  }, actor);
  assert.strictEqual(service.matchPreview({
    file_name: 'DCS_20260729.csv',
    process_code: 'PROC-A',
    adapter_kind: 'csv',
    layout: 'wide',
    header_fingerprint_sha256: fingerprint('a'),
  }).outcome, 'AMBIGUOUS');
});

run('TC61-SOURCE-005 exact mapping is isolated by profile + process + raw tag', make => {
  const { service } = make();
  const aDraft = save(service, 'source-005-a');
  const a = publish(service, { profile_id: aDraft.profile_id, version: 1, expected_revision: 1 }, actor);
  const bDraft = save(service, 'source-005-b', definition({
    source_system_code: 'DCS-B',
    process_code: 'PROC-B',
    header_fingerprint_sha256: fingerprint('b'),
  }));
  const b = publish(service, { profile_id: bDraft.profile_id, version: 1, expected_revision: 1 }, actor);
  publishMappingRevision(service, {
    profile_id: a.profile_id, profile_version: 1, process_code: 'PROC-A', expected_mapping_revision: 0,
    mappings: [{ raw_tag: 'TIC-100.PV', field_code: 'temp_a' }],
  }, actor);
  publishMappingRevision(service, {
    profile_id: b.profile_id, profile_version: 1, process_code: 'PROC-B', expected_mapping_revision: 0,
    mappings: [{ raw_tag: 'TIC-100.PV', field_code: 'temp_b' }],
  }, actor);
  assert.strictEqual(service.resolveExactMappings({
    profile_id: a.profile_id, profile_version: 1, process_code: 'PROC-A', raw_tags: ['tic-100.pv'],
  }).matched[0].field_code, 'temp_a');
  assert.strictEqual(service.resolveExactMappings({
    profile_id: b.profile_id, profile_version: 1, process_code: 'PROC-B', raw_tags: ['TIC-100.PV'],
  }).matched[0].field_code, 'temp_b');
});

run('TC61-SOURCE-006 missing dictionary/unbound/cross-process targets fail closed', make => {
  const { db, service } = make();
  const draft = save(service, 'source-006-profile');
  const profile = publish(service, { profile_id: draft.profile_id, version: 1, expected_revision: 1 }, actor);
  const before = db.prepare('SELECT COUNT(*) AS n FROM field_dictionary').get().n;
  expectCode('SOURCE_MAPPING_FIELD_NOT_FOUND', () => publishMappingRevision(service, {
    profile_id: profile.profile_id, profile_version: 1, process_code: 'PROC-A', expected_mapping_revision: 0,
    mappings: [{ raw_tag: 'UNKNOWN', field_code: 'auto_created' }],
  }, actor));
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM field_dictionary').get().n, before,
    'service 不得自动创建 field_dictionary');
  db.prepare('INSERT INTO field_dictionary(field_code,process_code) VALUES (?,?)').run('unbound_a', 'PROC-A');
  expectCode('SOURCE_MAPPING_FIELD_UNBOUND', () => publishMappingRevision(service, {
    profile_id: profile.profile_id, profile_version: 1, process_code: 'PROC-A', expected_mapping_revision: 0,
    mappings: [{ raw_tag: 'UNBOUND', field_code: 'unbound_a' }],
  }, actor));
  expectCode('SOURCE_MAPPING_FIELD_PROCESS_CONFLICT', () => publishMappingRevision(service, {
    profile_id: profile.profile_id, profile_version: 1, process_code: 'PROC-A', expected_mapping_revision: 0,
    mappings: [{ raw_tag: 'CROSS', field_code: 'temp_b' }],
  }, actor));
});

run('TC61-SOURCE-007 mapping revisions are immutable and concurrency guarded', make => {
  const { db, service } = make();
  const draft = save(service, 'source-007-profile');
  const profile = publish(service, { profile_id: draft.profile_id, version: 1, expected_revision: 1 }, actor);
  const r1Input = {
    profile_id: profile.profile_id, profile_version: 1, process_code: 'PROC-A', expected_mapping_revision: 0,
    mappings: [{ raw_tag: 'T-1', field_code: 'temp_a' }],
  };
  const r1 = publishMappingRevision(service, r1Input, actor, 'source-007-map-r1');
  const auditAfterR1 = db.prepare('SELECT COUNT(*) AS n FROM test_audit').get().n;
  const receiptRetry = publishMappingRevision(service, r1Input, actor, 'source-007-map-r1');
  assert.strictEqual(receiptRetry.idempotent, true, '映射发布重试必须命中持久化幂等回执');
  assert.strictEqual(receiptRetry.mapping_revision, 1);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM test_audit').get().n, auditAfterR1,
    '映射发布重试不得重复审计');
  expectCode('SOURCE_IDEMPOTENCY_CONFLICT', () => publishMappingRevision(service, {
    ...r1Input,
    mappings: [{ raw_tag: 'T-1', field_code: 'press_a' }],
  }, actor, 'source-007-map-r1'));
  const r2 = publishMappingRevision(service, {
    profile_id: profile.profile_id, profile_version: 1, process_code: 'PROC-A', expected_mapping_revision: 1,
    mappings: [
      { raw_tag: 'T-1', field_code: 'temp_a' },
      { raw_tag: 'P-1', field_code: 'press_a', scale_factor: 0.1 },
    ],
  }, actor);
  assert.deepStrictEqual([r1.mapping_revision, r2.mapping_revision], [1, 2]);
  expectCode('SOURCE_MAPPING_REVISION_CONFLICT', () => publishMappingRevision(service, {
    profile_id: profile.profile_id, profile_version: 1, process_code: 'PROC-A', expected_mapping_revision: 1,
    mappings: [{ raw_tag: 'T-1', field_code: 'press_a' }],
  }, actor));
  assert.strictEqual(db.prepare(`SELECT COUNT(*) AS n FROM source_profile_mappings
    WHERE profile_id=? AND mapping_revision=1`).get(profile.profile_id).n, 1, '旧 revision 不得被覆盖');
  const retry = publishMappingRevision(service, {
    profile_id: profile.profile_id, profile_version: 1, process_code: 'PROC-A', expected_mapping_revision: 2,
    mappings: [
      { raw_tag: 'T-1', field_code: 'temp_a' },
      { raw_tag: 'P-1', field_code: 'press_a', scale_factor: 0.1 },
    ],
  }, actor);
  assert.strictEqual(retry.idempotent, true);
  assert.strictEqual(retry.mapping_revision, 2);
});

run('TC61-SOURCE-008 legacy global exact mappings remain pending until explicit scoped publish', make => {
  const { db, service } = make();
  const legacyId = Number(db.prepare(`INSERT INTO historian_tag_mappings
    (tag_name,field_code,scale_factor,offset_value,enabled) VALUES (?,?,?,?,1)`)
    .run('LEGACY-T', 'temp_a', 2, 3).lastInsertRowid);
  const pending = service.listLegacyExactMappings().find(row => row.legacy_mapping_id === legacyId);
  assert.strictEqual(pending.assignment_status, 'PENDING_ASSIGNMENT');
  const draft = save(service, 'source-008-profile');
  const profile = publish(service, { profile_id: draft.profile_id, version: 1, expected_revision: 1 }, actor);
  const disabledLegacyId = Number(db.prepare(`INSERT INTO historian_tag_mappings
    (tag_name,field_code,scale_factor,offset_value,enabled) VALUES (?,?,?,?,0)`)
    .run('LEGACY-OFF', 'temp_a', 1, 0).lastInsertRowid);
  expectCode('SOURCE_MAPPING_LEGACY_DISABLED', () => publishMappingRevision(service, {
    profile_id: profile.profile_id, profile_version: 1, process_code: 'PROC-A', expected_mapping_revision: 0,
    mappings: [{ raw_tag: 'LEGACY-OFF', field_code: 'temp_a', legacy_mapping_id: disabledLegacyId }],
  }, actor));
  expectCode('SOURCE_MAPPING_LEGACY_CONFLICT', () => publishMappingRevision(service, {
    profile_id: profile.profile_id, profile_version: 1, process_code: 'PROC-A', expected_mapping_revision: 0,
    mappings: [{ raw_tag: 'LEGACY-T', field_code: 'temp_a', scale_factor: 1, offset_value: 3, legacy_mapping_id: legacyId }],
  }, actor));
  publishMappingRevision(service, {
    profile_id: profile.profile_id, profile_version: 1, process_code: 'PROC-A', expected_mapping_revision: 0,
    mappings: [{ raw_tag: 'LEGACY-T', field_code: 'temp_a', scale_factor: 2, offset_value: 3, legacy_mapping_id: legacyId }],
  }, actor);
  const assigned = service.listLegacyExactMappings().find(row => row.legacy_mapping_id === legacyId);
  assert.strictEqual(assigned.assignment_status, 'ASSIGNED');
  assert.strictEqual(assigned.assigned_profile_id, profile.profile_id);
  assert.strictEqual(assigned.assigned_process_code, 'PROC-A');
  publishMappingRevision(service, {
    profile_id: profile.profile_id, profile_version: 1, process_code: 'PROC-A', expected_mapping_revision: 1,
    mappings: [
      { raw_tag: 'LEGACY-T', field_code: 'temp_a', scale_factor: 2, offset_value: 3, legacy_mapping_id: legacyId },
      { raw_tag: 'P-NEW', field_code: 'press_a' },
    ],
  }, actor);
  const latest = service.listLegacyExactMappings().filter(row => row.legacy_mapping_id === legacyId);
  assert.strictEqual(latest.length, 1, '旧映射跨 revision 复用时兼容视图不得重复行');
  assert.strictEqual(latest[0].assigned_mapping_revision, 2);
});

console.log('V6.1 B6 source profile regression passed (TC61-SOURCE-001～008)');
