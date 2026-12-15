'use strict';

/*
 * V6.1 P7 · 管理员映射 revision 治理后端专项。
 *
 * 验证重点：
 * 1. 正式 fieldMapping:publishRevision IPC 强制携带治理 DTO，并使用同库 governance sink；
 * 2. 影响 hash 过期时 revision、current 指针、治理事实、审计与幂等回执一起回滚；
 * 3. 历史列表与单版本快照只读、严格限量、校验治理/快照 hash；
 * 4. “回退”只能把旧快照重新发布成新 revision，不原地改写历史 revision。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const root = path.resolve(__dirname, '..');
const sourceIpc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'source-profile.ts'), 'utf8');
const revisionIpc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'mapping-revision.ts'), 'utf8');
const sourceServiceSource = fs.readFileSync(
  path.join(root, 'src', 'services', 'source-profile-service.ts'),
  'utf8',
);

assert(/const database = getDatabase\(\)/.test(sourceIpc)
  && /new SourceProfileService\(database,[\s\S]*new MappingRevisionRepository\(database\)/.test(sourceIpc),
'P7 正式来源档案 IPC 必须给 SourceProfileService 注入同库 MappingRevisionRepository');
const governed=fs.readFileSync(path.join(root,'src','services','mapping-change-governance.ts'),'utf8');
const retired=sourceIpc.slice(sourceIpc.indexOf("ipcMain.handle('fieldMapping:publishRevision'"),sourceIpc.indexOf("ipcMain.handle('fieldMapping:resolveExact'"));
assert(retired.includes('parseIpcInput(GovernedPublishSourceMappingRevisionSchema, raw)') && retired.includes("ipcErr('R59_APPROVAL_REQUIRED'") && !retired.includes('.publishMappingRevision(') &&
  governed.includes('expected_impact_scope_sha256:plan.scopeHash') && governed.includes('approval_reason:d.reason') &&
  governed.includes('this.profiles.publishMappingRevision('), '旧 publishRevision 须拒绝，统一审批仍向同库治理发布器交付摘要、理由与影响 hash');
assert(/governance:\s*MappingRevisionGovernanceSchema/.test(sourceServiceSource),
  'P7 正式发布 DTO 必须强制接收 change summary、approval reason 与影响 hash');
for (const channel of ['mappingRevision:listHistory', 'mappingRevision:getSnapshot']) {
  const offset = revisionIpc.indexOf(`ipcMain.handle('${channel}'`);
  assert(offset >= 0, `缺少 ${channel} 只读 IPC`);
  const handler = revisionIpc.slice(offset, offset + 900);
  assert(/parseIpcInput\(/.test(handler), `${channel} 必须经过 parseIpcInput`);
  assert(/ctx\.requireAdmin\(\)/.test(handler), `${channel} 必须要求管理员`);
}
assert(!/mappingRevision:(?:rollback|restore|setCurrent)/.test(revisionIpc),
  'P7 不得新增直接 rollback 或移动 current_mapping_revision 的 IPC');

const {
  SourceProfileService,
} = require(path.join(root, 'dist', 'services', 'source-profile-service'));
const {
  MappingRevisionRepository,
} = require(path.join(root, 'dist', 'repositories', 'mapping-revision-repository'));
const {
  MappingRevisionService,
  MappingRevisionServiceError,
} = require(path.join(root, 'dist', 'services', 'mapping-revision-service'));

const PROFILE_ID = '77777777-7777-4777-8777-777777777777';
const ACTOR = { userId: 71, operatorName: 'P7 管理员' };
const HEADER_SHA = '7'.repeat(64);

function loadGovernanceFixtureDdl() {
  const fixture = fs.readFileSync(path.join(root, 'test', 'v61-b8-mapping-revision.js'), 'utf8');
  const match = fixture.match(/const DDL = `([\s\S]*?)`;\r?\n\r?\nfunction expectCode/);
  assert(match, '无法读取 B8 映射治理真实表夹具');
  return match[1];
}

function createHarness() {
  const db = new Database(':memory:');
  db.exec(loadGovernanceFixtureDdl());
  require('./helpers/rebind-queue-fixture')(db);
  db.prepare("INSERT INTO process_defs(process_code) VALUES ('PROC-P7')").run();
  db.prepare(`INSERT INTO field_dictionary(field_code,field_name,unit,process_code)
    VALUES ('temp_p7','温度','c','PROC-P7'),('pressure_p7','压力','kpa','PROC-P7')`).run();
  db.prepare(`INSERT INTO cp_graph_nodes(node_id,display_name,process_code)
    VALUES ('node-p7','P7 反应器','PROC-P7')`).run();
  db.prepare(`INSERT INTO cp_graph_node_metrics(node_id,field_code)
    VALUES ('node-p7','temp_p7'),('node-p7','pressure_p7')`).run();
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO source_profiles (
    profile_id,version,revision,source_system_code,source_system_name,process_code,file_name_regex,
    adapter_kind,layout,header_row,header_fingerprint_sha256,default_timezone,status,
    current_mapping_revision,created_by_user_id,created_by_name,approved_by_user_id,
    approved_by_name,approved_at,created_at,updated_at
  ) VALUES (?,1,2,'DCS-P7','P7 DCS','PROC-P7','^p7-.*\\\\.csv$','csv','wide',1,?,
    'Asia/Tokyo','approved',0,71,'P7 管理员',71,'P7 管理员',?,?,?)`).run(
    PROFILE_ID, HEADER_SHA, now, now, now,
  );
  const repository = new MappingRevisionRepository(db);
  const auditSink = {
    write(event) {
      db.prepare('INSERT INTO test_audit(action_code,target_id,detail_json) VALUES (?,?,?)')
        .run(event.actionCode, event.targetId, JSON.stringify(event.detail));
    },
  };
  return {
    db,
    repository,
    source: new SourceProfileService(db, auditSink, repository),
    revisions: new MappingRevisionService(repository, auditSink),
  };
}

function mapping(rawTag, fieldCode, sourceUnit, targetUnit) {
  return {
    raw_tag: rawTag,
    field_code: fieldCode,
    scale_factor: 1,
    offset_value: 0,
    source_unit: sourceUnit,
    target_unit: targetUnit,
  };
}

function preview(revisions, current, mappings) {
  return revisions.previewRevisionImpact({
    profile_id: PROFILE_ID,
    profile_version: 1,
    expected_mapping_revision: current,
    proposed_mappings: mappings,
  });
}

function publish(source, key, current, mappings, impactHash, summary) {
  return source.publishMappingRevision({
    idempotency_key: key,
    profile_id: PROFILE_ID,
    profile_version: 1,
    process_code: 'PROC-P7',
    expected_mapping_revision: current,
    mappings,
    governance: {
      change_summary: summary,
      approval_reason: '管理员核验字段、单位、工艺和图谱绑定后批准',
      expected_impact_scope_sha256: impactHash,
    },
  }, ACTOR);
}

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

console.log('V6.1 P7 映射 revision 治理后端专项');

run('TC61-ONBOARD-BE-001 正式发布原子写入治理事实，伪造影响 hash 整体回滚', () => {
  const { db, source, revisions } = createHarness();
  const firstMappings = [mapping('TIC-701.PV', 'temp_p7', 'c', 'c')];
  const firstImpact = preview(revisions, 0, firstMappings);
  const r1 = publish(
    source, 'p7-map-revision-001', 0, firstMappings,
    firstImpact.impact_scope_sha256, '建立 P7 温度位号映射',
  );
  assert.strictEqual(r1.mapping_revision, 1);
  const governance = db.prepare(`SELECT change_summary,approval_reason,impact_scope_sha256
    FROM source_mapping_revision_governance
    WHERE profile_id=? AND profile_version=1 AND mapping_revision=1`).get(PROFILE_ID);
  assert.strictEqual(governance.change_summary, '建立 P7 温度位号映射');
  assert.strictEqual(governance.impact_scope_sha256, firstImpact.impact_scope_sha256);
  assert(governance.approval_reason.includes('管理员核验'));

  const before = {
    revisionCount: db.prepare('SELECT COUNT(*) AS n FROM source_profile_mapping_revisions').get().n,
    mappingCount: db.prepare('SELECT COUNT(*) AS n FROM source_profile_mappings').get().n,
    governanceCount: db.prepare('SELECT COUNT(*) AS n FROM source_mapping_revision_governance').get().n,
    operationCount: db.prepare('SELECT COUNT(*) AS n FROM source_profile_operations').get().n,
    auditCount: db.prepare('SELECT COUNT(*) AS n FROM test_audit').get().n,
  };
  const changed = [mapping('TIC-701.PV', 'pressure_p7', 'kpa', 'kpa')];
  assert.throws(
    () => publish(source, 'p7-map-revision-bad', 1, changed, 'f'.repeat(64), '伪造影响范围'),
    error => error && error.errorCode === 'MAPREV_IMPACT_STALE',
  );
  assert.deepStrictEqual({
    revisionCount: db.prepare('SELECT COUNT(*) AS n FROM source_profile_mapping_revisions').get().n,
    mappingCount: db.prepare('SELECT COUNT(*) AS n FROM source_profile_mappings').get().n,
    governanceCount: db.prepare('SELECT COUNT(*) AS n FROM source_mapping_revision_governance').get().n,
    operationCount: db.prepare('SELECT COUNT(*) AS n FROM source_profile_operations').get().n,
    auditCount: db.prepare('SELECT COUNT(*) AS n FROM test_audit').get().n,
  }, before, '影响 hash 校验失败必须回滚 revision、映射、治理、回执和审计');
  assert.strictEqual(
    db.prepare('SELECT current_mapping_revision FROM source_profiles WHERE profile_id=?').get(PROFILE_ID)
      .current_mapping_revision,
    1,
  );
  db.close();
});

run('TC61-ONBOARD-BE-002 历史分页与单版本快照只读且校验治理/hash', () => {
  const { db, source, revisions } = createHarness();
  const r1Mappings = [mapping('TIC-702.PV', 'temp_p7', 'c', 'c')];
  publish(source, 'p7-map-history-001', 0, r1Mappings,
    preview(revisions, 0, r1Mappings).impact_scope_sha256, '发布温度映射');
  const r2Mappings = [
    ...r1Mappings,
    mapping('PIC-702.PV', 'pressure_p7', 'kpa', 'kpa'),
  ];
  publish(source, 'p7-map-history-002', 1, r2Mappings,
    preview(revisions, 1, r2Mappings).impact_scope_sha256, '增加压力映射');

  const pointerBefore = db.prepare(
    'SELECT current_mapping_revision FROM source_profiles WHERE profile_id=?',
  ).get(PROFILE_ID).current_mapping_revision;
  const history = revisions.listRevisionHistory({
    profile_id: PROFILE_ID,
    profile_version: 1,
    limit: 2,
  });
  assert.deepStrictEqual(history.map(item => item.mapping_revision), [2, 1]);
  assert.deepStrictEqual(history.map(item => item.is_current), [true, false]);
  assert.strictEqual(history[0].governance.change_summary, '增加压力映射');
  const nextPage = revisions.listRevisionHistory({
    profile_id: PROFILE_ID,
    profile_version: 1,
    before_mapping_revision: 2,
    limit: 1,
  });
  assert.deepStrictEqual(nextPage.map(item => item.mapping_revision), [1]);

  const snapshot = revisions.getRevisionSnapshot({
    profile_id: PROFILE_ID,
    profile_version: 1,
    mapping_revision: 1,
  });
  assert.strictEqual(snapshot.is_current, false);
  assert.strictEqual(snapshot.process_code, 'PROC-P7');
  assert.deepStrictEqual(snapshot.mappings.map(item => item.raw_tag), ['TIC-702.PV']);
  assert.strictEqual(snapshot.governance.change_summary, '发布温度映射');
  assert.strictEqual(
    db.prepare('SELECT current_mapping_revision FROM source_profiles WHERE profile_id=?')
      .get(PROFILE_ID).current_mapping_revision,
    pointerBefore,
    '读取旧快照不得移动 current_mapping_revision',
  );
  assert.throws(
    () => revisions.listRevisionHistory({
      profile_id: PROFILE_ID,
      profile_version: 1,
      limit: 201,
    }),
    error => error instanceof MappingRevisionServiceError && error.errorCode === 'MAPREV_INPUT_INVALID',
  );
  assert.throws(
    () => revisions.getRevisionSnapshot({
      profile_id: PROFILE_ID,
      profile_version: 1,
      mapping_revision: 1,
      extra: true,
    }),
    error => error instanceof MappingRevisionServiceError && error.errorCode === 'MAPREV_INPUT_INVALID',
  );
  db.close();
});

run('TC61-ONBOARD-BE-003 选择旧快照只会发布新 revision，不改写历史', () => {
  const { db, source, revisions } = createHarness();
  const oldMappings = [mapping('TIC-703.PV', 'temp_p7', 'c', 'c')];
  const r1 = publish(source, 'p7-map-restore-001', 0, oldMappings,
    preview(revisions, 0, oldMappings).impact_scope_sha256, '初始温度映射');
  const changedMappings = [mapping('TIC-703.PV', 'pressure_p7', 'kpa', 'kpa')];
  publish(source, 'p7-map-restore-002', 1, changedMappings,
    preview(revisions, 1, changedMappings).impact_scope_sha256, '改为压力映射');

  const oldSnapshot = revisions.getRevisionSnapshot({
    profile_id: PROFILE_ID,
    profile_version: 1,
    mapping_revision: r1.mapping_revision,
  });
  const oldRowsBefore = db.prepare(`SELECT mapping_id,field_code,raw_tag_normalized
    FROM source_profile_mappings
    WHERE profile_id=? AND profile_version=1 AND mapping_revision=1
    ORDER BY raw_tag_normalized`).all(PROFILE_ID);
  const restoreImpact = preview(revisions, 2, oldSnapshot.mappings);
  const restored = publish(
    source,
    'p7-map-restore-003',
    2,
    oldSnapshot.mappings,
    restoreImpact.impact_scope_sha256,
    '基于历史快照发布安全恢复版本',
  );
  assert.strictEqual(restored.mapping_revision, 3);
  assert.deepStrictEqual(restored.mappings.map(item => item.field_code), ['temp_p7']);
  assert.deepStrictEqual(db.prepare(`SELECT mapping_id,field_code,raw_tag_normalized
    FROM source_profile_mappings
    WHERE profile_id=? AND profile_version=1 AND mapping_revision=1
    ORDER BY raw_tag_normalized`).all(PROFILE_ID), oldRowsBefore, '历史 revision 必须保持不可变');
  assert.strictEqual(
    db.prepare('SELECT current_mapping_revision FROM source_profiles WHERE profile_id=?')
      .get(PROFILE_ID).current_mapping_revision,
    3,
  );
  assert.strictEqual(
    db.prepare('SELECT base_mapping_revision FROM source_mapping_revision_governance WHERE mapping_revision=3')
      .get().base_mapping_revision,
    2,
  );
  db.close();
});

run('TC61-ONBOARD-BE-004 快照映射被篡改时读取 loud 失败', () => {
  const { db, source, revisions } = createHarness();
  const mappings = [mapping('TIC-704.PV', 'temp_p7', 'c', 'c')];
  publish(source, 'p7-map-corrupt-001', 0, mappings,
    preview(revisions, 0, mappings).impact_scope_sha256, '建立待校验映射');
  db.prepare(`UPDATE source_profile_mappings SET offset_value=99
    WHERE profile_id=? AND profile_version=1 AND mapping_revision=1`).run(PROFILE_ID);
  assert.throws(
    () => revisions.getRevisionSnapshot({
      profile_id: PROFILE_ID,
      profile_version: 1,
      mapping_revision: 1,
    }),
    error => error instanceof MappingRevisionServiceError && error.errorCode === 'MAPREV_SNAPSHOT_CORRUPT',
  );
  db.close();
});

console.log(`V6.1 P7 mapping revision backend: ${passed}/4 passed`);
