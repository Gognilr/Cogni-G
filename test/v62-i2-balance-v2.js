'use strict';

/* V6.2 I2: formal material/energy reconciliation v2, fail-closed counterexamples. */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v62-i2-'));
  let database;
  let originalReconcile;
  let originalAudit;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'i2-v2.db'));
    // V6.8 单机单人：本测试守受控档（controlled）的逐项业务职责授权；单机档管理员隐式职责由 v68-single-user-duty 守。
    database.getDatabase().prepare("INSERT OR REPLACE INTO app_settings (setting_key, setting_value) VALUES ('security_profile','controlled')").run();
    const capabilities = require(path.join(root, 'dist', 'main', 'ipc-capabilities'));
    capabilities.bindSecurityProfileResolver(() => 'controlled');
    // 只隔离当前同步审批调用；不改业务库设置，其他用例仍按受控档运行。
    const asSingleUser = (operation) => {
      capabilities.bindSecurityProfileResolver(() => 'single_user');
      try { return operation(); }
      finally { capabilities.bindSecurityProfileResolver(() => 'controlled'); }
    };
    const db = database.getDatabase();
    const migrations = require(path.join(root, 'dist', 'main', 'db-migrations'));
    const { reconciliationService } = require(path.join(root, 'dist', 'services', 'reconciliation-service'));
    const { industrialQuantityService } = require(path.join(root, 'dist', 'services', 'industrial-quantity-service'));
    const { mlBridgeService } = require(path.join(root, 'dist', 'services', 'ml-bridge-service'));
    const { auditRepository } = require(path.join(root, 'dist', 'repositories', 'audit-repository'));
    const { governanceService } = require(path.join(root, 'dist', 'services', 'governance-service'));
    const { graphRagService } = require(path.join(root, 'dist', 'services', 'graph-rag-service'));
    const { contentSha256 } = require(path.join(root, 'dist', 'shared', 'contracts', 'canonical-hash'));

    const currentMigrationHead = Number(db.pragma('user_version', { simple: true }));
    assert.strictEqual(currentMigrationHead, migrations.LATEST_MIGRATION_VERSION, 'I2 must start at the current migration head');
    assert(currentMigrationHead >= 75, 'I2 reverse/forward coverage expects the current v75 package');
    for (const column of ['contract_version', 'definition_v2_json', 'requested_by_user_id', 'approved_by_user_id',
      'model_series_id', 'supersedes_model_id']) {
      assert(db.prepare("SELECT 1 FROM pragma_table_info('reconciliation_models') WHERE name=?").get(column), `missing model column ${column}`);
    }
    for (const column of ['classification', 'diagnostics_json', 'evidence_json', 'model_version', 'window_start']) {
      assert(db.prepare("SELECT 1 FROM pragma_table_info('reconciliation_runs') WHERE name=?").get(column), `missing run column ${column}`);
    }
    for (const index of ['idx_reconciliation_models_series', 'ux_reconciliation_models_series_version',
      'ux_reconciliation_models_series_active', 'ux_reconciliation_models_series_draft',
      'ux_reconciliation_models_supersedes']) {
      assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name=?").get(index), `missing index ${index}`);
    }
    for (const trigger of ['trg_reconciliation_v2_revision_insert', 'trg_reconciliation_v2_revision_update',
      'trg_reconciliation_v2_approved_immutable']) {
      assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?").get(trigger), `missing trigger ${trigger}`);
    }
    assert(String(db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='governance_acl_grants'").get().sql)
      .includes('RECONCILIATION_MODEL'));
    // 旧版反向脚本会删除 v125/127/128 触发器依赖的列。只在保存点内拆除依赖，
    // 原反迁/重放矩阵结束后恢复当前库，再运行后续业务断言。
    const evidenceTriggers = () => db.prepare(`SELECT name,sql FROM sqlite_master
      WHERE type='trigger' AND name GLOB 'trg_w51_*' ORDER BY name`).all();
    const headTriggers = evidenceTriggers();
    assert(headTriggers.some(row => row.name === 'trg_w51_apply_impact'));
    assert(headTriggers.some(row => row.name === 'trg_w51_delta_field_dictionary_delete'));
    db.exec('SAVEPOINT historical_migration');
    try {
      db.exec(migrations.V131_REVERSE_SQL + '\n' + migrations.V130_REVERSE_SQL + '\n' + migrations.V129_REVERSE_SQL + '\n' + migrations.V128_REVERSE_SQL + '\n' + migrations.V127_REVERSE_SQL + '\n' + migrations.V125_REVERSE_SQL);
      db.transaction(() => db.exec(migrations.V75_REVERSE_SQL + migrations.V74_REVERSE_SQL))();
      db.pragma('user_version = 73');
      assert(!db.prepare("SELECT 1 FROM pragma_table_info('production_evidence_snapshots') WHERE name='snapshot_contract_version'").get());
      db.transaction(() => db.exec(migrations.V73_REVERSE_SQL))();
      db.pragma('user_version = 72');
      assert(!db.prepare("SELECT 1 FROM pragma_table_info('reconciliation_models') WHERE name='model_series_id'").get());
      assert(!String(db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='governance_acl_grants'").get().sql)
        .includes('RECONCILIATION_MODEL'));
      assert(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='ux_reconciliation_models_series_active'").get());
      assert(!db.prepare("SELECT 1 FROM pragma_table_info('field_type_dimensions') WHERE name='n_exp'").get());
      db.transaction(() => migrations.migrateV73ForTest(db))();
      db.pragma('user_version = 73');
      assert(db.prepare("SELECT 1 FROM pragma_table_info('reconciliation_models') WHERE name='supersedes_model_id'").get());
      assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='trg_reconciliation_v2_approved_immutable'").get());
      assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='ux_reconciliation_models_series_active'").get());
      assert(String(db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='governance_acl_grants'").get().sql)
        .includes('RECONCILIATION_MODEL'));
      assert(db.prepare("SELECT 1 FROM pragma_table_info('field_type_dimensions') WHERE name='n_exp'").get());
      db.transaction(() => migrations.migrateV74ForTest(db))();
      db.pragma('user_version = 74');
      assert(db.prepare("SELECT 1 FROM pragma_table_info('production_evidence_snapshots') WHERE name='snapshot_contract_version'").get());
      db.transaction(() => migrations.migrateV75ForTest(db))();
      db.pragma('user_version = 75');
      assert(db.prepare("SELECT 1 FROM pragma_table_info('field_dictionary') WHERE name='measurement_status'").get());
      assert(db.prepare("SELECT 1 FROM pragma_table_info('source_profile_mappings') WHERE name='authority_rank'").get());
      // R14：上面把库回退到 v72 再手工重放 v73–v75，v073 的旧契约触发器（发起人≠批准人）被重建；
      // 补放 v107，让本夹具与真实 head 的衡算批准契约一致。
      db.transaction(() => migrations.migrateV107ForTest(db))();
      assert.strictEqual(db.pragma('foreign_key_check').length, 0);
    } finally {
      db.exec('ROLLBACK TO historical_migration; RELEASE historical_migration');
    }
    assert.strictEqual(db.pragma('user_version', { simple: true }), migrations.LATEST_MIGRATION_VERSION);
    assert.deepStrictEqual(evidenceTriggers(), headTriggers);
    assert.deepStrictEqual(db.pragma('foreign_key_check'), []);

    const processCode = 'I2-V2-PC';
    const otherProcess = 'I2-V2-OTHER';
    const now = '2026-08-01T00:00:00.000Z';
    const windowStart = '2026-08-01T01:00:00.000Z';
    const windowEnd = '2026-08-01T02:00:00.000Z';
    const observedAt = '2026-08-01T01:30:00.000Z';
    const batchId = 'i2-v2-batch';
    const otherBatchId = 'i2-v2-other-batch';

    const insertUser = db.prepare(`INSERT INTO users (username,display_name,password_hash,role,is_active)
      VALUES (?,?,?,?,1)`);
    const adminId = Number(insertUser.run('i2-admin', 'I2 Admin', 'x', 'admin').lastInsertRowid);
    const requesterId = Number(insertUser.run('i2-requester', 'I2 Requester', 'x', 'operator').lastInsertRowid);
    const approverId = Number(insertUser.run('i2-approver', 'I2 Approver', 'x', 'operator').lastInsertRowid);
    const outsiderId = Number(insertUser.run('i2-outsider', 'I2 Outsider', 'x', 'operator').lastInsertRowid);
    const requester = { userId: requesterId, name: 'I2 Requester', role: 'operator' };
    const approver = { userId: approverId, name: 'I2 Approver', role: 'operator' };
    const outsider = { userId: outsiderId, name: 'I2 Outsider', role: 'operator' };
    const admin = { userId: adminId, name: 'I2 Admin', role: 'admin' };

    const scopeInsert = db.prepare(`INSERT INTO user_access_scopes
      (user_id,plant_code,unit_code,process_code,granted_by_user_id,created_at) VALUES (?,NULL,NULL,?,?,?)`);
    scopeInsert.run(requesterId, processCode, adminId, now);
    scopeInsert.run(approverId, processCode, adminId, now);
    scopeInsert.run(outsiderId, otherProcess, adminId, now);
    for (const action of ['CREATE', 'EDIT', 'EXECUTE']) {
      governanceService.grantAccess(admin, requesterId, 'PROCESS_ENGINEER', {
        action, resource_type: 'RECONCILIATION_MODEL', resource_id: '*', scope: { process_code: processCode },
      });
    }
    governanceService.grantAccess(admin, approverId, 'SAFETY_REVIEWER', {
      action: 'APPROVE', resource_type: 'RECONCILIATION_MODEL', resource_id: '*', scope: { process_code: processCode },
    });
    governanceService.grantAccess(admin, outsiderId, 'MODEL_VALIDATOR', {
      action: 'APPROVE', resource_type: 'MODEL_VALIDATION', resource_id: '*', scope: { process_code: processCode },
    });

    db.prepare(`INSERT INTO production_batches
      (id,process_code,batch_type,batch_no,start_time,end_time,status,plant_code,unit_code,created_by_user_id,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      batchId, processCode, 'process', 'I2-V2-001', '2026-08-01T00:00:00.000Z', '2026-08-01T12:00:00.000Z',
      'confirmed', 'P1', 'U1', requesterId, now, now,
    );
    db.prepare(`INSERT INTO production_batches
      (id,process_code,batch_type,batch_no,start_time,end_time,status,plant_code,unit_code,created_by_user_id,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      otherBatchId, otherProcess, 'process', 'I2-V2-002', '2026-08-01T00:00:00.000Z', '2026-08-01T12:00:00.000Z',
      'confirmed', 'P2', 'U2', outsiderId, now, now,
    );

    const fieldInsert = db.prepare(`INSERT INTO field_dictionary
      (field_code,field_name,unit,standard_field_type,precision_abs,process_code,quantity_kind,canonical_unit,
       value_semantics,instrument_role,decision_role,medium,phase,basis_mass_or_molar,basis_dry_or_wet,
       basis_actual_or_standard,basis_ref_temperature_c,basis_ref_pressure_kpa,control_relation,
       mapping_status,mapping_confidence,semantic_revision)
      VALUES (@code,@code,@unit,@standardType,@precision,@processCode,@quantityKind,@canonicalUnit,
       @valueSemantics,'PV','CV',@medium,@phase,@massOrMolar,@dryOrWet,@actualOrStandard,@refT,@refP,
       'NONE',@mappingStatus,@mappingConfidence,1)`);
    const addField = (code, overrides = {}) => fieldInsert.run({
      code, unit: 'kg/h', standardType: 'flow', precision: 0.3, processCode,
      quantityKind: 'MASS_FLOW', canonicalUnit: 'kg/h', valueSemantics: 'RATE', medium: null,
      phase: 'LIQUID', massOrMolar: 'MASS', dryOrWet: 'WET', actualOrStandard: null,
      refT: null, refP: null, mappingStatus: 'APPROVED', mappingConfidence: 1, ...overrides,
    });

    addField('bal_feed_kg');
    addField('bal_product_t', { unit: 't/h', canonicalUnit: 't/h' });
    addField('bal_molar_no_mm', { unit: 'kmol/h', standardType: 'molar_flow', quantityKind: 'MOLAR_FLOW',
      canonicalUnit: 'kmol/h', massOrMolar: 'MOLAR', phase: 'GAS' });
    addField('bal_std_volume', { unit: 'Nm³/h', standardType: 'volume_flow', quantityKind: 'VOLUME_FLOW',
      canonicalUnit: 'Nm³/h', massOrMolar: null, actualOrStandard: 'STANDARD', refT: 0, refP: 101.325, phase: 'GAS' });
    addField('bal_actual_volume', { unit: 'm³/h', standardType: 'volume_flow', quantityKind: 'VOLUME_FLOW',
      canonicalUnit: 'm³/h', massOrMolar: null, actualOrStandard: 'ACTUAL', phase: 'GAS' });
    addField('bal_inventory', { unit: 'kg', standardType: 'mass', quantityKind: 'MASS', canonicalUnit: 'kg', valueSemantics: 'TOTAL' });
    addField('bal_recycle');
    addField('bal_wet_feed', { precision: 1 });
    addField('bal_dry_product', { dryOrWet: 'DRY' });
    addField('bal_moisture', { unit: 'fraction', standardType: 'ratio', quantityKind: 'COMPOSITION',
      canonicalUnit: 'fraction', valueSemantics: 'LAB_RESULT', massOrMolar: null, dryOrWet: null, precision: 0.01 });
    addField('bal_volume_density_feed', { unit: 'm³/h', standardType: 'volume_flow', quantityKind: 'VOLUME_FLOW',
      canonicalUnit: 'm³/h', massOrMolar: null, actualOrStandard: 'ACTUAL', precision: 0.01 });
    addField('bal_density', { unit: 'kg/m³', standardType: 'density', quantityKind: 'DENSITY',
      canonicalUnit: 'kg/m³', valueSemantics: 'LAB_RESULT', massOrMolar: null, dryOrWet: null, precision: 100 });
    addField('bal_density_no_precision', { unit: 'kg/m³', standardType: 'density', quantityKind: 'DENSITY',
      canonicalUnit: 'kg/m³', valueSemantics: 'LAB_RESULT', massOrMolar: null, dryOrWet: null, precision: null });
    addField('bal_density_product', { precision: 1 });
    for (const code of ['bal_rx_feed', 'bal_rx_product', 'bal_rx_consume', 'bal_rx_generate', 'bal_phase_in', 'bal_phase_out']) {
      addField(code, { unit: 'mol/h', standardType: 'molar_flow', quantityKind: 'MOLAR_FLOW', canonicalUnit: 'mol/h',
        massOrMolar: 'MOLAR', medium: 'Water' });
    }
    addField('bal_power_in', { unit: 'kW', standardType: 'power', quantityKind: 'POWER', canonicalUnit: 'kW',
      massOrMolar: null, dryOrWet: null, phase: 'UNKNOWN' });
    addField('bal_heat_loss', { unit: 'kW', standardType: 'power', quantityKind: 'POWER', canonicalUnit: 'kW',
      massOrMolar: null, dryOrWet: null, phase: 'UNKNOWN' });
    addField('bal_enthalpy_out', { unit: 'kJ', standardType: 'energy', quantityKind: 'ENERGY', canonicalUnit: 'kJ',
      valueSemantics: 'TOTAL', massOrMolar: null, dryOrWet: null, phase: 'UNKNOWN' });
    addField('bal_temperature', { unit: '℃', standardType: 'temperature', quantityKind: 'TEMPERATURE', canonicalUnit: '℃',
      valueSemantics: 'INSTANT', massOrMolar: null, dryOrWet: null, phase: 'UNKNOWN' });
    addField('bal_unknown_1', { precision: null });
    addField('bal_unknown_2', { precision: null });
    addField('bal_cross_process', { processCode: otherProcess });
    industrialQuantityService.clearCache();

    const term = (field_code, stream_code, boundary_role, direction, extra = {}) => ({
      field_code, stream_code, boundary_role, direction, ...extra,
    });
    const baseDefinition = (name, inputTerms, outputTerms, extra = {}) => ({
      process_code: processCode, name, contract_version: 2, balance_kind: 'MATERIAL', system_boundary: `${name}-boundary`,
      target_basis: 'MASS', target_dry_or_wet: 'WET', target_actual_or_standard: 'NOT_APPLICABLE',
      applicable_modes: ['STEADY'], applicable_cycle_phases: ['RUN'], valid_from: '2025-01-01T00:00:00.000Z',
      valid_until: '2099-01-01T00:00:00.000Z', tolerance: 0.05, status: 'draft',
      input_definition: inputTerms, output_definition: outputTerms, inventory_definition: [], loss_definition: [], ...extra,
    });
    const approve = input => {
      const draft = reconciliationService.save(null, input, requester);
      assert.strictEqual(draft.status, 'draft');
      return reconciliationService.approveModel(String(draft.id), approver, 'I2 dynamic approval');
    };
    const evidence = (value, unit, extra = {}) => ({ value, unit, source: 'BATCH_FACT', source_record_id: `src-${unit}-${value}`,
      observed_at: observedAt, window_start: windowStart, window_end: windowEnd, ...extra });
    const runInput = (model, values, extra = {}) => ({ model_id: String(model.id), batch_id: batchId, values,
      window_start: windowStart, window_end: windowEnd, operating_mode: 'STEADY', cycle_phase: 'RUN', ...extra });

    const cases = [];
    const tc = async (id, description, body) => {
      await body();
      cases.push({ id, description, status: 'passed' });
    };
    const hasDiagnostic = (result, code) => result.diagnostics.some(item => item.code === code);
    const near = (actual, expected, epsilon = 1e-9) => assert(Math.abs(actual - expected) <= epsilon,
      `expected ${actual} ≈ ${expected}`);

    originalReconcile = mlBridgeService.reconcile;
    let lastPayload = null;
    let engineFactory = payload => ({ status: 'PASSED', x_hat: payload.y.slice(), adjustments: payload.y.map(() => 0),
      z_scores: payload.y.map(() => 0), chi2: { obs: 0, critical: 3.84, df: 1, alpha: 0.05 }, eliminated: [], u_hat: [0] });
    mlBridgeService.reconcile = async payload => { lastPayload = payload; return engineFactory(payload); };
    originalAudit = auditRepository.writeAuditLog;

    const happyTerms = [term('bal_feed_kg', 'feed', 'EXTERNAL_FEED', 'IN')];
    const happyOutputs = [term('bal_product_t', 'product', 'PRODUCT', 'OUT')];

    await tc('TC62-BAL-GOV-001', 'v2 cannot self-activate and save is atomic with audit', async () => {
      assert.throws(() => reconciliationService.save(null,
        { ...baseDefinition('active-bypass', happyTerms, happyOutputs), status: 'active' }, requester),
      /不能在保存时自建自批/);
      assert.throws(() => reconciliationService.save(null,
        { ...baseDefinition('unauthorized-create', happyTerms, happyOutputs), process_code: otherProcess }, outsider),
      error => error && error.code === 'GOV_ACCESS_DENIED');
      const scopedDraft = reconciliationService.save(null, baseDefinition('scope-immutable', happyTerms, happyOutputs), requester);
      assert.throws(() => reconciliationService.save(String(scopedDraft.id),
        { ...baseDefinition('scope-immutable', happyTerms, happyOutputs), process_code: otherProcess }, requester),
      error => error && error.code === 'GOV_RESOURCE_SCOPE_IMMUTABLE');
      const before = Number(db.prepare('SELECT COUNT(*) AS n FROM reconciliation_models').get().n);
      auditRepository.writeAuditLog = () => { throw new Error('audit-injected'); };
      assert.throws(() => reconciliationService.save(null, baseDefinition('audit-save', happyTerms, happyOutputs), requester), /audit-injected/);
      assert.strictEqual(Number(db.prepare('SELECT COUNT(*) AS n FROM reconciliation_models').get().n), before, 'audit failure must roll model back');
      auditRepository.writeAuditLog = originalAudit;
    });

    // R14（2026-09-29 负责人裁定）：单机产品不设第二审批人——发起人本人可批准，但仍须持有批准职责，
    // 审计如实记 review_independence；触发器其余契约（批准人 / 批准时刻 / 定义哈希 / 有效期）不变。
    await tc('TC62-BAL-GOV-002', 'approval is governed, trigger-enforced and atomic; self review allowed and recorded', async () => {
      const draft = reconciliationService.save(null, baseDefinition('four-eyes', happyTerms, happyOutputs), requester);
      assert.throws(() => reconciliationService.approveModel(String(draft.id), requester, null),
        error => error && error.code === 'BAL_MODEL_INDEPENDENT_APPROVAL_REQUIRED', '受控档先检查审批人独立性');
      assert.throws(() => asSingleUser(() => reconciliationService.approveModel(String(draft.id), requester, null)),
        error => error && error.code === 'GOV_ACCESS_DENIED', '没有批准职责时本人批准仍须被拒');
      assert.throws(() => reconciliationService.approveModel(String(draft.id), outsider, null),
        error => error && error.code === 'GOV_ACCESS_DENIED');
      assert.throws(() => db.prepare(`UPDATE reconciliation_models SET status='active',approved_by='same',approved_at=NULL,approved_by_user_id=requested_by_user_id WHERE id=?`)
        .run(draft.id), /BAL_V2_APPROVAL_CONTRACT_REQUIRED/, '缺批准时刻仍须被库层契约拒绝');
      auditRepository.writeAuditLog = () => { throw new Error('approval-audit-injected'); };
      assert.throws(() => reconciliationService.approveModel(String(draft.id), approver, null), /approval-audit-injected/);
      assert.strictEqual(reconciliationService.get(String(draft.id)).status, 'draft');
      auditRepository.writeAuditLog = originalAudit;
      const active = reconciliationService.approveModel(String(draft.id), approver, 'approved');
      assert.strictEqual(active.status, 'active');
      assert.strictEqual(Number(active.requested_by_user_id), requesterId);
      assert.strictEqual(Number(active.approved_by_user_id), approverId);
      const independentAudit = db.prepare(`SELECT detail_json FROM audit_logs WHERE action_code='RECONCILIATION_MODEL_APPROVED'
        AND action_target_uuid=? ORDER BY id DESC LIMIT 1`).get(String(draft.id));
      assert.strictEqual(JSON.parse(independentAudit.detail_json).review_independence, 'INDEPENDENT');
    });

    await tc('TC62-BAL-GOV-003', 'R14 single machine: requester with approve duty may approve own model, recorded as self review', async () => {
      governanceService.grantAccess(admin, requesterId, 'SAFETY_REVIEWER', {
        action: 'APPROVE', resource_type: 'RECONCILIATION_MODEL', resource_id: '*', scope: { process_code: processCode },
      });
      const draft = reconciliationService.save(null, baseDefinition('self-review', happyTerms, happyOutputs), requester);
      assert.throws(() => reconciliationService.approveModel(String(draft.id), requester, 'controlled self review'),
        error => error && error.code === 'BAL_MODEL_INDEPENDENT_APPROVAL_REQUIRED', '受控档获得职责仍不能自批');
      assert.strictEqual(reconciliationService.get(String(draft.id)).status, 'draft');
      const active = asSingleUser(() => reconciliationService.approveModel(String(draft.id), requester, 'single machine self review'));
      assert.strictEqual(capabilities.securityProfileForAuthorization(), 'controlled');
      assert.strictEqual(active.status, 'active');
      assert.strictEqual(Number(active.approved_by_user_id), requesterId);
      const audit = db.prepare(`SELECT detail_json FROM audit_logs WHERE action_code='RECONCILIATION_MODEL_APPROVED'
        AND action_target_uuid=? ORDER BY id DESC LIMIT 1`).get(String(draft.id));
      assert.strictEqual(JSON.parse(audit.detail_json).review_independence, 'SELF_REVIEW', '本人批准必须如实记为 SELF_REVIEW');
    });

    const happyModel = approve(baseDefinition('kg-plus-tonne', happyTerms, happyOutputs));
    await tc('TC62-BAL-001', 'kg/h and t/h normalize under one explicit window', async () => {
      lastPayload = null;
      const result = await reconciliationService.run(runInput(happyModel, {
        bal_feed_kg: evidence(1, 't/h'), bal_product_t: evidence(1000, 'kg/h'),
      }), requester);
      assert.strictEqual(result.classification, 'PASSED');
      assert.deepStrictEqual(lastPayload.y, [1000, 1000]);
      near(lastPayload.sigma[0], 0.3 / Math.sqrt(3));
      near(lastPayload.sigma[1], 300 / Math.sqrt(3));
      assert.deepStrictEqual(lastPayload.measured_mask, [true, true]);
      assert.deepStrictEqual(result.labels, ['bal_feed_kg', 'bal_product_t']);
      const row = db.prepare('SELECT * FROM reconciliation_runs WHERE id=?').get(result.run_id);
      assert.strictEqual(row.model_version, happyModel.version);
      assert.strictEqual(row.model_definition_sha256, happyModel.definition_sha256);
      const residuals = JSON.parse(row.residuals_json);
      assert.deepStrictEqual(residuals.labels, result.labels);
      assert.strictEqual(residuals.residual_semantics, 'MEASUREMENT_MINUS_RECONCILED');
      assert(db.prepare("SELECT 1 FROM audit_logs WHERE action_code='RECONCILIATION_EXECUTED' AND action_target_uuid=?").get(result.run_id));
    });

    await tc('TC62-BAL-REV-001', 'approved revisions are append-only and old run snapshots remain replayable', async () => {
      const first = approve(baseDefinition('revision-series', happyTerms, happyOutputs));
      const firstRun = await reconciliationService.run(runInput(first, {
        bal_feed_kg: evidence(1000, 'kg/h'), bal_product_t: evidence(1, 't/h'),
      }), requester);
      const storedBefore = db.prepare('SELECT evidence_json,model_definition_sha256 FROM reconciliation_runs WHERE id=?')
        .get(firstRun.run_id);
      const firstDefinition = JSON.parse(first.definition_v2_json);
      const firstSnapshot = JSON.parse(storedBefore.evidence_json);
      assert.deepStrictEqual(firstSnapshot.definition, firstDefinition);
      assert.strictEqual(contentSha256(firstSnapshot.definition), storedBefore.model_definition_sha256);

      const revisionInput = { ...baseDefinition('revision-series-v2', happyTerms, happyOutputs),
        system_boundary: 'revision-series-boundary-v2' };
      const draftV2 = reconciliationService.save(String(first.id), revisionInput, requester);
      assert.notStrictEqual(draftV2.id, first.id);
      assert.strictEqual(draftV2.status, 'draft');
      assert.strictEqual(draftV2.model_series_id, first.model_series_id);
      assert.strictEqual(draftV2.supersedes_model_id, first.id);
      assert.strictEqual(Number(draftV2.version), 2);
      assert.strictEqual(reconciliationService.get(String(first.id)).status, 'active', 'old active stays live until approval');
      const editedDraft = reconciliationService.save(String(draftV2.id), {
        ...revisionInput, system_boundary: 'revision-series-boundary-v3',
      }, requester);
      assert.strictEqual(editedDraft.id, draftV2.id, 'draft edit keeps row id');
      assert.strictEqual(Number(editedDraft.version), 3, 'draft edit increments version');
      assert.throws(() => db.prepare("UPDATE reconciliation_models SET definition_sha256=? WHERE id=?")
        .run('f'.repeat(64), first.id), /BAL_V2_APPROVED_REVISION_IMMUTABLE/);

      auditRepository.writeAuditLog = () => { throw new Error('revision-approval-audit-injected'); };
      assert.throws(() => reconciliationService.approveModel(String(editedDraft.id), approver, 'must roll back'),
        /revision-approval-audit-injected/);
      auditRepository.writeAuditLog = originalAudit;
      assert.strictEqual(reconciliationService.get(String(first.id)).status, 'active');
      assert.strictEqual(reconciliationService.get(String(editedDraft.id)).status, 'draft');
      const next = reconciliationService.approveModel(String(editedDraft.id), approver, 'activate append-only revision');
      assert.strictEqual(next.status, 'active');
      assert.strictEqual(reconciliationService.get(String(first.id)).status, 'inactive');
      assert.strictEqual(Number(db.prepare("SELECT COUNT(*) AS n FROM reconciliation_models WHERE model_series_id=? AND status='active'")
        .get(first.model_series_id).n), 1);
      const storedAfter = db.prepare('SELECT evidence_json,model_definition_sha256 FROM reconciliation_runs WHERE id=?')
        .get(firstRun.run_id);
      assert.deepStrictEqual(storedAfter, storedBefore, 'revision activation cannot mutate old run snapshot');
      const replaySnapshot = JSON.parse(storedAfter.evidence_json);
      assert.strictEqual(contentSha256(replaySnapshot.definition), storedAfter.model_definition_sha256,
        'old run retains the canonical definition/hash needed for deterministic replay');
      const submission = db.prepare("SELECT detail_json FROM audit_logs WHERE action_code='RECONCILIATION_MODEL_SUBMITTED' AND action_target_uuid=? ORDER BY id DESC LIMIT 1")
        .get(editedDraft.id);
      const submissionDetail = JSON.parse(submission.detail_json);
      assert.deepStrictEqual(submissionDetail.definition, JSON.parse(editedDraft.definition_v2_json));
      assert.strictEqual(submissionDetail.supersedes_model_id, first.id);
    });

    await tc('TC62-BAL-GOV-003', 'formal run and audit are one transaction', async () => {
      const before = Number(db.prepare('SELECT COUNT(*) AS n FROM reconciliation_runs').get().n);
      auditRepository.writeAuditLog = () => { throw new Error('run-audit-injected'); };
      await assert.rejects(() => reconciliationService.run(runInput(happyModel, {
        bal_feed_kg: evidence(1000, 'kg/h'), bal_product_t: evidence(1, 't/h'),
      }), requester), /run-audit-injected/);
      assert.strictEqual(Number(db.prepare('SELECT COUNT(*) AS n FROM reconciliation_runs').get().n), before, 'audit failure must roll run back');
      auditRepository.writeAuditLog = originalAudit;
    });

    await tc('TC62-BAL-002', 'kg/h plus kmol/h without approved molar mass fails closed', async () => {
      const model = approve(baseDefinition('missing-molar-mass', happyTerms,
        [term('bal_molar_no_mm', 'molar-product', 'PRODUCT', 'OUT')]));
      const result = await reconciliationService.run(runInput(model, {
        bal_feed_kg: evidence(1000, 'kg/h'), bal_molar_no_mm: evidence(1, 'kmol/h'),
      }), requester);
      assert.strictEqual(result.classification, 'DATA_ISSUE');
      assert(hasDiagnostic(result, 'BAL_MOLAR_MASS_MISSING') || hasDiagnostic(result, 'UNKNOWN_SUBSTANCE'));
    });

    await tc('TC62-BAL-003', 'standard and actual gas volume cannot mix without authoritative actual state', async () => {
      const model = approve(baseDefinition('volume-state',
        [term('bal_std_volume', 'std-feed', 'EXTERNAL_FEED', 'IN')],
        [term('bal_actual_volume', 'actual-product', 'PRODUCT', 'OUT')],
        { target_basis: 'VOLUME', target_actual_or_standard: 'STANDARD', reference_temperature_c: 0, reference_pressure_kpa: 101.325 }));
      const result = await reconciliationService.run(runInput(model, {
        bal_std_volume: evidence(100, 'Nm³/h'), bal_actual_volume: evidence(100, 'm³/h'),
      }), requester);
      assert.strictEqual(result.classification, 'DATA_ISSUE');
      assert(hasDiagnostic(result, 'BAL_ACTUAL_STATE_UNAVAILABLE'));
    });

    await tc('TC62-BAL-004', 'inventory accumulation closes the selected window', async () => {
      const model = approve(baseDefinition('accumulation', happyTerms, happyOutputs, {
        inventory_definition: [term('bal_inventory', 'inventory-rise', 'INVENTORY_ACCUMULATION', 'INTERNAL')],
      }));
      const result = await reconciliationService.run(runInput(model, {
        bal_feed_kg: evidence(100, 'kg/h'), bal_product_t: evidence(0.09, 't/h'), bal_inventory: evidence(10, 'kg'),
      }), requester);
      assert.strictEqual(result.raw_balance_error, 0);
      assert.strictEqual(result.classification, 'PASSED');
    });

    await tc('TC62-BAL-005', 'internal recycle is optional evidence and never enters overall boundary equation', async () => {
      const model = approve(baseDefinition('internal-recycle', happyTerms, happyOutputs, {
        inventory_definition: [term('bal_recycle', 'recycle', 'INTERNAL_RECYCLE', 'INTERNAL')],
      }));
      lastPayload = null;
      const withoutValue = await reconciliationService.run(runInput(model, {
        bal_feed_kg: evidence(1000, 'kg/h'), bal_product_t: evidence(1, 't/h'),
      }), requester);
      assert.strictEqual(withoutValue.classification, 'PASSED');
      assert.deepStrictEqual(lastPayload.labels, ['bal_feed_kg', 'bal_product_t']);
      lastPayload = null;
      const hugeValue = await reconciliationService.run(runInput(model, {
        bal_feed_kg: evidence(1000, 'kg/h'), bal_product_t: evidence(1, 't/h'), bal_recycle: evidence(1e12, 'kg/h'),
      }), requester);
      assert.strictEqual(hugeValue.classification, 'PASSED');
      assert.deepStrictEqual(lastPayload.y, [1000, 1000]);
      assert(hasDiagnostic(hugeValue, 'BAL_INTERNAL_RECYCLE_EXCLUDED'));
    });

    await tc('TC62-BAL-006', 'reaction and phase-transfer roles are explicit signed terms', async () => {
      const model = approve(baseDefinition('reaction-phase', [
        term('bal_rx_feed', 'feed', 'EXTERNAL_FEED', 'IN'),
        term('bal_rx_generate', 'reaction-generate', 'REACTION_GENERATION', 'INTERNAL'),
        term('bal_phase_in', 'phase-in', 'PHASE_TRANSFER_IN', 'INTERNAL'),
      ], [term('bal_rx_product', 'product', 'PRODUCT', 'OUT')], {
        target_basis: 'MOLAR',
        inventory_definition: [
          term('bal_rx_consume', 'reaction-consume', 'REACTION_CONSUMPTION', 'INTERNAL'),
          term('bal_phase_out', 'phase-out', 'PHASE_TRANSFER_OUT', 'INTERNAL'),
        ],
      }));
      const result = await reconciliationService.run(runInput(model, {
        bal_rx_feed: evidence(10, 'mol/h'), bal_rx_product: evidence(8, 'mol/h'),
        bal_rx_consume: evidence(3, 'mol/h'), bal_rx_generate: evidence(1, 'mol/h'),
        bal_phase_in: evidence(2, 'mol/h'), bal_phase_out: evidence(2, 'mol/h'),
      }), requester);
      assert.strictEqual(result.raw_balance_error, 0);
      assert.deepStrictEqual(lastPayload.constraints[0], [1, 1, 1, -1, -1, -1]);
    });

    await tc('TC62-BAL-007', 'energy integrates power and rejects absolute temperature addition', async () => {
      const energyBase = {
        balance_kind: 'ENERGY', target_basis: 'ENERGY', target_dry_or_wet: 'NOT_APPLICABLE',
        target_actual_or_standard: 'NOT_APPLICABLE',
      };
      const model = approve(baseDefinition('energy', [term('bal_power_in', 'power-in', 'POWER_IN', 'IN')], [
        term('bal_enthalpy_out', 'enthalpy-out', 'ENTHALPY_OUT', 'OUT'),
        term('bal_heat_loss', 'heat-loss', 'HEAT_LOSS', 'OUT'),
      ], energyBase));
      const passed = await reconciliationService.run(runInput(model, {
        bal_power_in: evidence(10, 'kW'), bal_enthalpy_out: evidence(14400, 'kJ'), bal_heat_loss: evidence(6, 'kW'),
      }), requester);
      assert.strictEqual(passed.raw_balance_error, 0);
      const badModel = approve(baseDefinition('temperature-is-not-energy', [term('bal_power_in', 'power-in', 'POWER_IN', 'IN')],
        [term('bal_temperature', 'fake-enthalpy', 'ENTHALPY_OUT', 'OUT')], energyBase));
      const blocked = await reconciliationService.run(runInput(badModel, {
        bal_power_in: evidence(10, 'kW'), bal_temperature: evidence(36000, '℃'),
      }), requester);
      assert.strictEqual(blocked.classification, 'DATA_ISSUE');
      assert(hasDiagnostic(blocked, 'BAL_SEMANTIC_GATE_BLOCKED') || hasDiagnostic(blocked, 'BAL_BASIS_INCOMPATIBLE'));
    });

    await tc('TC62-BAL-008', 'rank and statistical redundancy cannot be confused with a solvable equation', async () => {
      const twoUnknown = approve(baseDefinition('two-unknowns',
        [term('bal_unknown_1', 'unknown-feed', 'EXTERNAL_FEED', 'IN')],
        [term('bal_unknown_2', 'unknown-product', 'PRODUCT', 'OUT')]));
      lastPayload = null;
      const unobservable = await reconciliationService.run(runInput(twoUnknown, {
        bal_unknown_1: evidence(100, 'kg/h'), bal_unknown_2: evidence(100, 'kg/h'),
      }), requester);
      assert.strictEqual(unobservable.classification, 'NOT_OBSERVABLE');
      assert(hasDiagnostic(unobservable, 'BAL_MATRIX_NOT_OBSERVABLE'));
      assert.strictEqual(lastPayload, null, 'engine must not run for rank-deficient unknowns');
      const oneUnknown = approve(baseDefinition('one-unknown-no-redundancy',
        [term('bal_feed_kg', 'measured-feed', 'EXTERNAL_FEED', 'IN')],
        [term('bal_unknown_1', 'unknown-product', 'PRODUCT', 'OUT')]));
      const noRedundancy = await reconciliationService.run(runInput(oneUnknown, {
        bal_feed_kg: evidence(100, 'kg/h'), bal_unknown_1: evidence(100, 'kg/h'),
      }), requester);
      assert.strictEqual(noRedundancy.classification, 'NOT_OBSERVABLE');
      assert(hasDiagnostic(noRedundancy, 'BAL_MATRIX_NO_REDUNDANCY'));
    });

    await tc('TC62-BAL-009', 'dry/wet composition and volume/density use approved field facts', async () => {
      const dryModel = approve(baseDefinition('dry-wet', [term('bal_wet_feed', 'wet-feed', 'EXTERNAL_FEED', 'IN', {
        composition_field_code: 'bal_moisture', composition_role: 'MOISTURE_FRACTION',
      })], [term('bal_dry_product', 'dry-product', 'PRODUCT', 'OUT')], { target_dry_or_wet: 'DRY' }));
      await reconciliationService.run(runInput(dryModel, {
        bal_wet_feed: evidence(100, 'kg/h'), bal_moisture: evidence(20, '%'), bal_dry_product: evidence(80, 'kg/h'),
      }), requester);
      assert.deepStrictEqual(lastPayload.y, [80, 80]);
      near(lastPayload.sigma[0], Math.hypot(0.8, 1) / Math.sqrt(3));
      assert(lastPayload.sigma[0] > 0.8 / Math.sqrt(3), 'composition precision must increase propagated sigma');
      const densityModel = approve(baseDefinition('density-bridge', [term('bal_volume_density_feed', 'volume-feed', 'EXTERNAL_FEED', 'IN', {
        density_field_code: 'bal_density',
      })], [term('bal_density_product', 'mass-product', 'PRODUCT', 'OUT')]));
      await reconciliationService.run(runInput(densityModel, {
        bal_volume_density_feed: evidence(1, 'm³/h'), bal_density: evidence(1, 'g/cm3'),
        bal_density_product: evidence(1000, 'kg/h'),
      }), requester);
      assert.deepStrictEqual(lastPayload.y, [1000, 1000]);
      near(lastPayload.sigma[0], Math.hypot(10, 100) / Math.sqrt(3));
      assert(lastPayload.sigma[0] > 10 / Math.sqrt(3), 'density precision must increase propagated sigma');

      const missingAuxModel = approve(baseDefinition('density-precision-missing', [
        term('bal_volume_density_feed', 'volume-feed-missing-precision', 'EXTERNAL_FEED', 'IN', {
          density_field_code: 'bal_density_no_precision',
        }),
      ], [term('bal_density_product', 'mass-product', 'PRODUCT', 'OUT')]));
      lastPayload = null;
      const missingAux = await reconciliationService.run(runInput(missingAuxModel, {
        bal_volume_density_feed: evidence(1, 'm³/h'), bal_density_no_precision: evidence(1, 'g/cm3'),
        bal_density_product: evidence(1000, 'kg/h'),
      }), requester);
      assert.strictEqual(missingAux.classification, 'NOT_OBSERVABLE');
      assert(missingAux.excluded_missing_precision.includes('bal_volume_density_feed'), 'main term must become unmeasured');
      assert(missingAux.diagnostics.some(item => item.code === 'BAL_PRECISION_MISSING'
        && item.field_code === 'bal_density_no_precision' && item.details && item.details.auxiliary === true));
      assert.strictEqual(lastPayload, null, 'engine must not receive an under-specified auxiliary precision');
    });

    await tc('TC62-BAL-010', 'non-finite, missing window and outside observation time fail closed with stable diagnostics', async () => {
      let result = await reconciliationService.run(runInput(happyModel, {
        bal_feed_kg: evidence(Infinity, 'kg/h'), bal_product_t: evidence(1, 't/h'),
      }), requester);
      assert.strictEqual(result.classification, 'DATA_ISSUE');
      assert(hasDiagnostic(result, 'BAL_NON_FINITE_VALUE'));
      result = await reconciliationService.run(runInput(happyModel, {
        bal_feed_kg: evidence(1000, 'kg/h', { window_start: null, window_end: null }), bal_product_t: evidence(1, 't/h'),
      }), requester);
      assert(hasDiagnostic(result, 'BAL_EVIDENCE_WINDOW_MISSING'));
      result = await reconciliationService.run(runInput(happyModel, {
        bal_feed_kg: evidence(1000, 'kg/h', { observed_at: '2026-08-01T03:00:00.000Z' }), bal_product_t: evidence(1, 't/h'),
      }), requester);
      assert(hasDiagnostic(result, 'BAL_OBSERVATION_OUTSIDE_WINDOW'));
    });

    await tc('TC62-BAL-011', 'cross-process, unapproved and expired facts cannot produce formal PASS', async () => {
      const cross = approve(baseDefinition('cross-process-field', happyTerms,
        [term('bal_cross_process', 'foreign-product', 'PRODUCT', 'OUT')]));
      let result = await reconciliationService.run(runInput(cross, {
        bal_feed_kg: evidence(100, 'kg/h'), bal_cross_process: evidence(100, 'kg/h'),
      }), requester);
      assert.strictEqual(result.classification, 'DATA_ISSUE');
      assert(hasDiagnostic(result, 'BAL_FIELD_PROCESS_MISMATCH'));
      const draft = reconciliationService.save(null, baseDefinition('unapproved', happyTerms, happyOutputs), requester);
      result = await reconciliationService.run(runInput(draft, {}), requester);
      assert.strictEqual(result.classification, 'DATA_ISSUE');
      assert(hasDiagnostic(result, 'BAL_MODEL_NOT_APPROVED'));
      const realDateNow = Date.now;
      let expired;
      try {
        Date.now = () => Date.parse('2026-06-01T00:00:00.000Z');
        expired = approve({ ...baseDefinition('will-expire', happyTerms, happyOutputs),
          valid_from: '2025-01-01T00:00:00.000Z', valid_until: '2026-07-01T00:00:00.000Z' });
      } finally {
        Date.now = realDateNow;
      }
      result = await reconciliationService.run(runInput(expired, {}), requester);
      assert.strictEqual(result.classification, 'DATA_ISSUE');
      assert(hasDiagnostic(result, 'BAL_MODEL_EXPIRED'));
      result = await reconciliationService.run(runInput(happyModel, {}, { batch_id: otherBatchId }), requester);
      assert.strictEqual(result.classification, 'DATA_ISSUE');
      assert(hasDiagnostic(result, 'BAL_PROCESS_MISMATCH'));
    });

    await tc('TC62-BAL-012', 'classification preserves instrument vs process causality and residual sign semantics', async () => {
      engineFactory = payload => ({ status: 'PASSED_AFTER_ELIMINATION', x_hat: payload.y.map((v, i) => v - (i === 0 ? 2 : -3)),
        adjustments: [2, -3], z_scores: [4, -5], chi2: null, eliminated: [{ label: payload.labels[1], z: -5, step: 1 }], u_hat: [0] });
      let result = await reconciliationService.run(runInput(happyModel, {
        bal_feed_kg: evidence(1000, 'kg/h'), bal_product_t: evidence(1, 't/h'),
      }), requester);
      assert.strictEqual(result.classification, 'INSTRUMENT_SUSPECT');
      let payload = JSON.parse(db.prepare('SELECT residuals_json FROM reconciliation_runs WHERE id=?').get(result.run_id).residuals_json);
      assert.deepStrictEqual(payload.residuals, [2, -3], 'I1 field residual must remain y-x_hat, without output sign flip');
      assert.deepStrictEqual(payload.equation_contribution_residuals, [2, 3]);
      engineFactory = payloadIn => ({ status: 'FAILED', x_hat: payloadIn.y.slice(), adjustments: payloadIn.y.map(() => 0),
        z_scores: payloadIn.y.map(() => 0), chi2: null, eliminated: [{ label: payloadIn.labels[0], z: 5, step: 1 }], u_hat: [1] });
      result = await reconciliationService.run(runInput(happyModel, {
        bal_feed_kg: evidence(1000, 'kg/h'), bal_product_t: evidence(1, 't/h'),
      }), requester);
      assert.strictEqual(result.classification, 'PROCESS_IMBALANCE', 'FAILED remains process imbalance even after eliminations');
      assert.strictEqual(reconciliationService.assessBatchTrainingEligibility(processCode, batchId).eligible_for_a, false);
      engineFactory = payloadIn => ({ status: 'PASSED', x_hat: payloadIn.y.slice(), adjustments: payloadIn.y.map(() => 0),
        z_scores: payloadIn.y.map(() => 0), chi2: null, eliminated: [], u_hat: [0] });
    });

    await tc('TC62-BAL-GOV-004', 'run listing requires an explicit batch scope and batch ACL rejects outsiders', async () => {
      assert.throws(() => reconciliationService.listRuns(), /必须指定 production batch 作用域/);
      const { productionBatchAccessService } = require(path.join(root, 'dist', 'services', 'production-batch-access-service'));
      const currentRequester = { id: requesterId, username: 'i2-requester', display_name: 'I2 Requester', role: 'operator' };
      const currentOutsider = { id: outsiderId, username: 'i2-outsider', display_name: 'I2 Outsider', role: 'operator' };
      productionBatchAccessService.assert(currentRequester, batchId, 'execute');
      assert.throws(() => productionBatchAccessService.assert(currentOutsider, batchId, 'read'), /无权访问/);
      assert(reconciliationService.listRuns(undefined, batchId).length > 0);
    });

    await tc('TC62-BAL-013', 'GraphRAG exposes configuration advisory only and never a formal PASS', async () => {
      const preview = graphRagService.runValidationPreview();
      assert.strictEqual(preview.scope, 'CONFIGURATION_ADVISORY');
      assert.strictEqual(preview.formal_balance_status, 'NOT_CHECKED');
      assert.deepStrictEqual(preview.diagnostic_codes, ['BAL_GRAPH_ADVISORY_ONLY']);
      const violations = graphRagService.validateMassBalance([
        { node_id: 'n', display_name: 'N' },
      ], [
        { from_node: 'a', to_node: 'n', flow_quantity: 100 },
        { from_node: 'n', to_node: 'b', flow_quantity: 80 },
      ]);
      assert.strictEqual(violations[0].advisory_only, true);
      assert.strictEqual(violations[0].formal_balance_status, 'NOT_CHECKED');
    });

    const output = path.join(dir, 'v62-i2-balance-v2-results.json');
    fs.writeFileSync(output, JSON.stringify({ total: cases.length, passed: cases.length, cases }, null, 2));
    console.log(`V6.2 I2 formal balance v2 passed: ${cases.length}/${cases.length}`);
  } finally {
    try {
      if (originalReconcile) {
        const { mlBridgeService } = require(path.join(path.resolve(__dirname, '..'), 'dist', 'services', 'ml-bridge-service'));
        mlBridgeService.reconcile = originalReconcile;
      }
    } catch (_) {}
    try {
      if (originalAudit) {
        const { auditRepository } = require(path.join(path.resolve(__dirname, '..'), 'dist', 'repositories', 'audit-repository'));
        auditRepository.writeAuditLog = originalAudit;
      }
    } catch (_) {}
    try { database && database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => { console.error(error); app.exit(1); });
