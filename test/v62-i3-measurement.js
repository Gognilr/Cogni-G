'use strict';

/* V6.2 I3 · 测点语义与计量状态门 TC62-MEASURE。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const BetterSqlite3 = require('better-sqlite3');
const { app } = require('electron');

const ROOT = path.resolve(__dirname, '..');
let passed = 0;
const ok = label => { passed += 1; console.log(`  ✓ ${label}`); };

app.whenReady().then(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v62-i3-measurement-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(ROOT, 'dist/main/database'));
    database.initDatabase(path.join(dir, 'i3.db'));
    const db = database.getDatabase();
    const migrations = require(path.join(ROOT, 'dist/main/db-migrations'));
    const { industrialSemanticService: semanticService, SemanticContractError } =
      require(path.join(ROOT, 'dist/services/industrial-semantic-service'));
    const { measurementStateService } = require(path.join(ROOT, 'dist/services/measurement-state-service'));
    const { ingestObservations } = require(path.join(ROOT, 'dist/services/observation-ingestion-service'));
    const { recordAggregateFileLineage } = require(path.join(ROOT, 'dist/services/import-receipt-service'));
    const { graphRepository } = require(path.join(ROOT, 'dist/repositories/graph-repository'));

    assert.strictEqual(Number(db.pragma('user_version', { simple: true })), migrations.LATEST_MIGRATION_VERSION);
    assert(migrations.LATEST_MIGRATION_VERSION >= 75, 'I3 gate must run at or after the v75 measurement head');
    for (const column of [
      'installation_position', 'instrument_range_min', 'instrument_range_max',
      'calibration_valid_from', 'calibration_valid_until', 'measurement_status',
    ]) {
      assert(db.prepare("SELECT 1 FROM pragma_table_info('field_dictionary') WHERE name=?").get(column), `missing field column ${column}`);
    }
    for (const column of ['authority_rank', 'substitution_order']) {
      assert(db.prepare("SELECT 1 FROM pragma_table_info('source_profile_mappings') WHERE name=?").get(column), `missing mapping column ${column}`);
    }
    assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_source_mappings_measurement_priority'").get());
    ok('TC62-MEASURE-001 v75 迁移列、索引和当前 head 就位');

    const processCode = 'I3-PROCESS';
    const fieldCode = 'i3_flow';
    const now = '2026-08-01T00:00:00';
    // TC62-MEASURE-012 走的是 listExceptions，而它内部 evaluateBinding **不传 at**，
    // 按真实墙钟判定标定有效期。此前这里写死 '2026-09-01'，于是该断言在 2026-09-01
    // 之后必然失败——门的成败取决于今天是几号，与被测能力无关（同类教训：反事实夹具
    // 前提在真机上不再成立时，门就不再检验任何东西）。改为相对真实时钟取一个远期上界。
    const calibrationValidUntilNow = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
    db.prepare('INSERT OR IGNORE INTO process_defs(process_code, process_name) VALUES (?, ?)').run(processCode, 'I3 测试工艺');
    graphRepository.upsertField({ field_code: fieldCode, field_name: 'I3 进料流量', unit: 't/h', process_code: processCode });

    const approve = patch => semanticService.revise(fieldCode, {
      process_code: processCode,
      quantity_kind: 'MASS_FLOW',
      canonical_unit: 't/h',
      value_semantics: 'RATE',
      instrument_role: 'PV',
      decision_role: 'CV',
      basis: { mass_or_molar: 'MASS' },
      mapping_status: 'APPROVED',
      mapping_confidence: 1,
      installation_position: 'R-101/入口端口 P1',
      instrument_range_min: 0,
      instrument_range_max: 200,
      sampling_period_s: 10,
      calibration_valid_from: '2026-07-01T00:00:00',
      calibration_valid_until: '2026-09-01T00:00:00',
      measurement_status: 'ACTIVE',
      ...patch,
    }, 'i3-admin', 'I3 专项夹具初始化');

    // 缺少任一 I3 静态事实均不允许绑定；原因全部返回而不是短路。
    semanticService.revise(fieldCode, {
      installation_position: null,
      instrument_range_min: null,
      instrument_range_max: null,
      calibration_valid_from: null,
      calibration_valid_until: null,
      sampling_period_s: null,
      measurement_status: 'UNKNOWN',
    }, 'i3-admin', '构造契约缺口');
    const blocked = measurementStateService.evaluateBinding(fieldCode, processCode, now);
    assert.strictEqual(blocked.allowed, false);
    for (const reason of [
      'MEASURE_INSTALLATION_MISSING', 'MEASURE_RANGE_MISSING',
      'MEASURE_SAMPLING_PERIOD_MISSING', 'MEASURE_CALIBRATION_MISSING',
      'MEASURE_STATUS_NOT_ACTIVE', 'MEASURE_SOURCE_POLICY_MISSING',
    ]) assert(blocked.reasons.includes(reason), `missing binding reason ${reason}`);
    ok('TC62-MEASURE-002 安装位置/量程/采样/标定/状态/来源缺口 fail-closed');

    approve({});
    const noPolicy = measurementStateService.evaluateBinding(fieldCode, processCode, now);
    assert.strictEqual(noPolicy.allowed, false);
    assert(noPolicy.reasons.includes('MEASURE_SOURCE_POLICY_MISSING'));
    ok('TC62-MEASURE-003 没有当前 approved 来源策略不得绑定');

    const profiles = [
      { id: 'I3_PRIMARY', raw: 'FI-I3-PRIMARY', rank: 1, order: 0, quality: { GOOD: 'good', BAD: 'bad' } },
      { id: 'I3_SUBSTITUTE', raw: 'FI-I3-SUB', rank: 2, order: 1, quality: { GOOD: 'good', BAD: 'bad' } },
    ];
    const insertProfile = db.prepare(`INSERT INTO source_profiles(
      profile_id,version,revision,source_system_code,source_system_name,process_code,file_name_regex,
      adapter_kind,layout,header_row,default_timezone,quality_code_json,status,current_mapping_revision,
      created_by_user_id,created_by_name,created_at,updated_at)
      VALUES(?,1,1,?,?,?,'.*','csv','wide',1,'UTC',?,'approved',1,1,'i3',?,?)`);
    const insertRevision = db.prepare(`INSERT INTO source_profile_mapping_revisions(
      profile_id,profile_version,mapping_revision,status,snapshot_sha256,mapping_count,
      approved_by_user_id,approved_by_name,approved_at,created_at)
      VALUES(?,1,1,'approved',?,1,1,'i3',?,?)`);
    const insertMapping = db.prepare(`INSERT INTO source_profile_mappings(
      mapping_id,profile_id,profile_version,mapping_revision,process_code,raw_tag,raw_tag_normalized,
      field_code,scale_factor,offset_value,source_unit,target_unit,legacy_mapping_id,created_at,
      authority_rank,substitution_order)
      VALUES(?,?,1,1,?,?,?,?,1,0,?,?,NULL,?,?,?)`);
    for (const profile of profiles) {
      insertProfile.run(profile.id, profile.id, profile.id, processCode, JSON.stringify(profile.quality), now, now);
      insertRevision.run(profile.id, 'a'.repeat(64), now, now);
      insertMapping.run(
        `map-${profile.id}`, profile.id, processCode, profile.raw, profile.raw.toUpperCase(),
        fieldCode, 't/h', 't/h', now, profile.rank, profile.order,
      );
    }
    const policyReady = measurementStateService.evaluateBinding(fieldCode, processCode, now);
    assert.strictEqual(policyReady.allowed, true, policyReady.reasons.join(','));
    assert.strictEqual(policyReady.policy_count, 2);
    ok('TC62-MEASURE-004 来源策略按 authority_rank/substitution_order 进入绑定门');

    // 建立两个 scoped 回执和同一 canonical 观测的两条来源，质量码分别可对质。
    const insertBatch = db.prepare(`INSERT INTO historian_import_batches(file_name,file_sha256,imported_at,process_code,data_origin)
      VALUES(?,?,?,?,'IMPORTED')`);
    const insertReceipt = db.prepare(`INSERT INTO historian_import_mapping_receipts(
      batch_id,idempotency_key,request_sha256,mapping_scope,profile_id,profile_version,mapping_revision,
      mapping_snapshot_sha256,mapping_plan_json,mapping_plan_sha256,auto_apply_count,needs_confirmation_count,
      blocked_count,operator_name,frozen_at)
      VALUES(?,?,?,'SCOPED',?,1,1,?, '{}', ?,1,0,0,'i3',?)`);
    const batches = {};
    for (const profile of profiles) {
      const batch = Number(insertBatch.run(`${profile.id}.csv`, `${profile.id}-sha`, now, processCode).lastInsertRowid);
      const requestHash = `${profile.id}`.padEnd(64, 'x').slice(0, 64);
      insertReceipt.run(batch, `i3-${profile.id}-receipt`, requestHash, profile.id, 'b'.repeat(64), 'c'.repeat(64), now);
      db.prepare("INSERT INTO historian_receipt_bindings(batch_id,profile_id,profile_version,mapping_revision,reason,created_at) VALUES(?,?,1,1,'IMPORT',?)").run(batch,profile.id,now);
      batches[profile.id] = batch;
    }
    const observedAt = '2026-07-31T23:59:50';
    const primaryBatch = batches.I3_PRIMARY;
    const substituteBatch = batches.I3_SUBSTITUTE;
    const first = ingestObservations(db, primaryBatch, [{ fieldCode, sampledAt: observedAt, value: 100 }]);
    assert.strictEqual(first.created, 1);
    const second = ingestObservations(db, substituteBatch, [{ fieldCode, sampledAt: observedAt, value: 100 }]);
    assert.strictEqual(second.reused, 1);
    const lineageInput = profile => ({
      batchId: batches[profile.id], fileName: `${profile.id}.csv`, fileSha256: 'd'.repeat(64),
      sourceSystem: profile.id, declaredBy: 'i3', declaredAt: now, qualityCode: 'good',
      fields: [{ fieldCode, tag: profile.raw, firstTimestamp: observedAt }],
    });
    for (const profile of profiles) recordAggregateFileLineage(lineageInput(profile), db);

    const primarySelection = measurementStateService.selectBestObservation(fieldCode, processCode, { at: now });
    assert.strictEqual(primarySelection.state, 'VALID');
    assert.strictEqual(primarySelection.evidence_grade, 'MEASURED');
    assert.strictEqual(primarySelection.value, 100);
    assert.deepStrictEqual(JSON.parse(primarySelection.candidates[0].observation_id),['historian_field_reading.v1',fieldCode,observedAt],'MEASUREMENT_CURRENT_KEY_IS_NOT_A_DATABASE_ROW_ID');
    assert.strictEqual(primarySelection.source_profile_id, 'I3_PRIMARY');
    assert.strictEqual(primarySelection.substitution_order, 0);
    ok('TC62-MEASURE-005 有效主测量按主顺序消费并携带 MEASURED 证据');

    db.prepare('UPDATE data_lineage_records SET quality_code=? WHERE import_batch_id=? AND field_code=?')
      .run('bad', primaryBatch, fieldCode);
    const substituteSelection = measurementStateService.selectBestObservation(fieldCode, processCode, { at: now });
    assert.strictEqual(substituteSelection.state, 'VALID');
    assert.strictEqual(substituteSelection.source_profile_id, 'I3_SUBSTITUTE');
    assert.strictEqual(substituteSelection.substitution_order, 1);
    assert(substituteSelection.candidates.some(candidate => candidate.quality_disposition === 'BAD'));
    ok('TC62-MEASURE-006 主来源质量码 bad 时选择已批准替代，不静默取坏值');

    const conflict = db.prepare(`INSERT INTO historian_observation_conflicts(
      field_code,sampled_at,existing_value,incoming_value,existing_batch,incoming_batch,status,created_at)
      VALUES(?,?,?,?,?,?, 'OPEN',?)`).run(fieldCode, observedAt, 100, 101, primaryBatch, substituteBatch, now);
    assert(conflict.lastInsertRowid);
    db.prepare('UPDATE data_lineage_records SET quality_code=? WHERE import_batch_id=? AND field_code=?')
      .run('good', primaryBatch, fieldCode);
    const conflictSelection = measurementStateService.selectBestObservation(fieldCode, processCode, { at: now });
    assert.strictEqual(conflictSelection.state, 'ABSENT');
    assert.strictEqual(conflictSelection.value, null, '缺失不得静默补零');
    assert(conflictSelection.reasons.includes('MEASURE_SOURCE_CONFLICT_OPEN'));
    ok('TC62-MEASURE-007 开放冲突阻断主/替代消费并返回 ABSENT');
    db.prepare("UPDATE historian_observation_conflicts SET status='RESOLVED_KEEP',resolved_by='i3',resolved_at=? WHERE conflict_id=?")
      .run(now, conflict.lastInsertRowid);

    const staleSelection = measurementStateService.selectBestObservation(fieldCode, processCode, { at: '2026-08-01T00:02:00' });
    assert.strictEqual(staleSelection.state, 'ABSENT');
    assert(staleSelection.reasons.includes('MEASURE_STALE'));
    ok('TC62-MEASURE-008 超过两倍采样周期且至少 60 秒的数据判 stale');

    const outBatch = Number(insertBatch.run('out.csv', 'out-sha', now, processCode).lastInsertRowid);
    insertReceipt.run(outBatch, 'i3-out-receipt', 'e'.repeat(64), 'I3_PRIMARY', 'b'.repeat(64), 'c'.repeat(64), now);
    db.prepare("INSERT INTO historian_receipt_bindings(batch_id,profile_id,profile_version,mapping_revision,reason,created_at) VALUES(?,'I3_PRIMARY',1,1,'IMPORT',?)").run(outBatch,now);
    ingestObservations(db, outBatch, [{ fieldCode, sampledAt: '2026-08-01T00:09:50', value: 250 }]);
    recordAggregateFileLineage({
      batchId: outBatch, fileName: 'out.csv', fileSha256: 'f'.repeat(64), sourceSystem: 'I3_PRIMARY',
      declaredBy: 'i3', declaredAt: now, qualityCode: 'good',
      fields: [{ fieldCode, tag: 'FI-I3-PRIMARY', firstTimestamp: '2026-08-01T00:09:50' }],
    }, db);
    const rangeSelection = measurementStateService.selectBestObservation(fieldCode, processCode, { at: '2026-08-01T00:10:00' });
    assert.strictEqual(rangeSelection.state, 'ABSENT');
    assert(rangeSelection.reasons.includes('MEASURE_VALUE_OUT_OF_RANGE'));
    ok('TC62-MEASURE-009 实测值超仪表量程进入阻断，不被消费');

    approve({ calibration_valid_until: '2026-07-31T00:00:00' });
    const expired = measurementStateService.evaluateBinding(fieldCode, processCode, now);
    assert.strictEqual(expired.allowed, false);
    assert(expired.reasons.includes('MEASURE_CALIBRATION_EXPIRED'));
    ok('TC62-MEASURE-010 标定有效期过期进入绑定门与消费门');

    approve({ calibration_valid_until: calibrationValidUntilNow });
    const history = semanticService.history(fieldCode);
    assert(history.length >= 4, 'I3 至少应记录缺口、恢复、过期和恢复标定四次语义修订');
    assert.strictEqual(history[0].semantic_sha256.length, 64);
    const persisted = semanticService.get(fieldCode);
    assert.strictEqual(persisted.installation_position, 'R-101/入口端口 P1');
    assert.strictEqual(persisted.instrument_range_max, 200);
    ok('TC62-MEASURE-011 I3 字段修订进入同一 semantic revision/hash 历史');

    const exceptionRows = measurementStateService.listExceptions(processCode);
    assert.strictEqual(exceptionRows.length, 0, '恢复完整契约后不应留 I3 例外');
    ok('TC62-MEASURE-012 完整契约不进入测点例外队列');

    // 反向/重迁只在最小结构库验证 v75 包本身，不触碰上述事实库。
    const mini = new BetterSqlite3(':memory:');
    mini.exec(`CREATE TABLE field_dictionary(field_code TEXT PRIMARY KEY);
      CREATE TABLE source_profile_mappings(mapping_id TEXT PRIMARY KEY, process_code TEXT, field_code TEXT,
        mapping_revision INTEGER NOT NULL DEFAULT 1, created_at TEXT);`);
    migrations.migrateV75ForTest(mini);
    assert(mini.prepare("SELECT 1 FROM pragma_table_info('field_dictionary') WHERE name='measurement_status'").get());
    assert(mini.prepare("SELECT 1 FROM pragma_table_info('source_profile_mappings') WHERE name='authority_rank'").get());
    mini.exec(migrations.V75_REVERSE_SQL);
    assert(!mini.prepare("SELECT 1 FROM pragma_table_info('field_dictionary') WHERE name='measurement_status'").get());
    migrations.migrateV75ForTest(mini);
    assert(mini.prepare("SELECT 1 FROM pragma_table_info('source_profile_mappings') WHERE name='substitution_order'").get());
    mini.close();
    ok('TC62-MEASURE-013 v75 反向先摘索引、可重复前进且不丢待配置结构');

    // 门规范的主入口必须保持 strict schema + 管理员 + Capability Token。
    const ipcSource = fs.readFileSync(path.join(ROOT, 'src/main/ipc/measurement.ts'), 'utf8');
    assert(/\.strict\(\)/.test(ipcSource) && /requireAdmin\(\)/.test(ipcSource) && /graph\.edit/.test(ipcSource));
    ok('TC62-MEASURE-014 I3 IPC 具备 strict schema、管理员和 Capability Token 门');

    console.log(`\nV6.2 I3 TC62-MEASURE passed: ${passed} assertions`);
    app.exit(0);
  } catch (error) {
    console.error(error && error.stack ? error.stack : error);
    try { database?.closeDatabase(); } catch (_) { /* cleanup best effort */ }
    app.exit(1);
  }
}).catch(error => {
  console.error(error && error.stack ? error.stack : error);
  app.exit(1);
});
