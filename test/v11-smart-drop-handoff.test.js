'use strict';
/**
 * B1-4（OPT-01 / OPT-02）聚焦单测：
 * 1. 分诊转流水线带 filePath 直通 GwOperatorImport 不丢失路径，工艺后选自动预览且不自动写库，支持返回/改选；
 * 2. .cdpr 原地确认走 task.ts 同源 receiveOfflineResult 事务（recommendations、task_export_logs、task_status 原子更新），
 *    篡改指纹与未签名/旧版回包严格拒收且零脏写；
 * 3. 自由汇总表转正式任务必须显式选行/列/时间/单位/工艺/来源，禁止静默取最后一行；
 * 4. SmartDropImport UI 行为：.cdpr 验签摘要/匹配任务/建议条数/「确认入账」/「前往决策分析」、草稿弹窗初始未选中任何行、XSS 转义与零内联处理器。
 */
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const Database = require('better-sqlite3');

const { createCoreSchema } = require('../dist/main/db-schema');
const { upSmartDropAndCdprTables } = require('../dist/main/migrations/v132');
const {
  profileSummaryTable,
  inspectCdprForInPlaceCommit,
  createDraftTaskFromSummaryRow,
} = require('../dist/services/summary-table-profiler');

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-b14-'));
}

function createFullTaskTestDb() {
  const db = new Database(':memory:');
  createCoreSchema(db);
  // 补充迁移列与 v099 / v132 表，贴合真实生产库最小必要结构
  const taskCols = db.prepare('PRAGMA table_info(analysis_tasks)').all().map(r => r.name);
  if (!taskCols.includes('process_code')) db.exec('ALTER TABLE analysis_tasks ADD COLUMN process_code TEXT');
  if (!taskCols.includes('unread_flag')) db.exec('ALTER TABLE analysis_tasks ADD COLUMN unread_flag INTEGER NOT NULL DEFAULT 0');
  if (!taskCols.includes('process_name')) db.exec('ALTER TABLE analysis_tasks ADD COLUMN process_name TEXT');
  if (!taskCols.includes('objective')) db.exec('ALTER TABLE analysis_tasks ADD COLUMN objective TEXT');
  db.exec(`
    CREATE TABLE IF NOT EXISTS cdp_export_contexts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      input_manifest_sha256 TEXT NOT NULL UNIQUE,
      graph_mode INTEGER NOT NULL DEFAULT 0,
      alias_map_json TEXT,
      c5_context_json TEXT,
      exported_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS field_dictionary (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      field_code TEXT NOT NULL UNIQUE,
      field_name TEXT NOT NULL,
      field_category TEXT,
      unit TEXT,
      data_type TEXT DEFAULT 'number',
      process_code TEXT,
      precision_abs REAL,
      allow_external_send INTEGER NOT NULL DEFAULT 1,
      enabled INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS task_data_quality_flags (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      flag_code TEXT,
      severity TEXT,
      message TEXT
    );
    CREATE TABLE IF NOT EXISTS decision_run_manifests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_type TEXT NOT NULL,
      entity_id INTEGER NOT NULL,
      task_id INTEGER,
      input_snapshot_json TEXT,
      model_version TEXT,
      model_pool_json TEXT,
      rule_set_json TEXT,
      settings_json TEXT,
      algorithm_version TEXT,
      manifest_hash TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS recommendation_decision_bindings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      recommendation_id INTEGER,
      snapshot_id TEXT,
      task_id INTEGER NOT NULL,
      action_target_code TEXT,
      binding_json TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS decision_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      snapshot_id TEXT,
      task_id INTEGER NOT NULL,
      completion_json TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  upSmartDropAndCdprTables(db);
  // 补 recommendations / audit_logs 字段（贴近迁移后的真实列）
  const recCols = db.prepare('PRAGMA table_info(recommendations)').all().map(r => r.name);
  for (const col of ['completion_truncated', 'constraint_notes', 'risk_notes', 'physics_validation_json', 'evidence_rules_json', 'evidence_experiences_json', 'evidence_cases_json']) {
    if (!recCols.includes(col)) {
      db.exec(`ALTER TABLE recommendations ADD COLUMN ${col} ${col === 'completion_truncated' ? 'INTEGER DEFAULT 0' : 'TEXT'}`);
    }
  }
  const snapCols = db.prepare('PRAGMA table_info(decision_snapshots)').all().map(r => r.name);
  if (!snapCols.includes('decision_json')) {
    // createCoreSchema 已建的 decision_snapshots 结构可能不同，保留兼容性
  }
  return db;
}

function createFakeElement(tagName = 'div') {
  const listeners = new Map();
  return {
    tagName: tagName.toUpperCase(),
    style: {},
    innerHTML: '',
    value: '',
    checked: false,
    disabled: false,
    dataset: {},
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    getListeners(type) {
      return listeners.get(type) || [];
    },
    setAttribute(k, v) { this[k] = String(v); },
    getAttribute(k) { return this[k] ?? null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
}

function createMiniSandbox(overrides = {}) {
  const actions = {};
  const ctx = {
    console,
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    JSON,
    RegExp,
    Error,
    Promise,
    parseInt,
    parseFloat,
    isFinite,
    isNaN,
    setTimeout,
    clearTimeout,
    localStorage: {
      _map: new Map(),
      getItem(k) { return this._map.has(k) ? this._map.get(k) : null; },
      setItem(k, v) { this._map.set(k, String(v)); },
      removeItem(k) { this._map.delete(k); },
    },
    currentUserInfo: { id: 1, username: 'tester', display_name: '测试员', role: 'admin' },
    currentOperatorName: '测试员',
    t: (s, vars) => {
      if (!vars) return s;
      return String(s).replace(/\{(\w+)\}/g, (_, k) => (k in vars ? String(vars[k]) : `{${k}}`));
    },
    escapeHtml: (v) => String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;'),
    gwAction: Object.assign(
      (name, ...args) => `data-action="${name}" data-action-args='${JSON.stringify(args)}'`,
      { on: (evt, name, ...args) => `data-action-on="${evt}" data-action="${name}" data-action-args='${JSON.stringify(args)}'` },
    ),
    gwRegisterActions: (map) => Object.assign(actions, map),
    gwSelect: (opts) => `<select id="${opts.id || ''}" value="${opts.value || ''}"></select>`,
    gwEmpty: (opts) => `<div>${opts.title || ''}</div>`,
    gwApiErr: (r, fallback) => (r && (r.errorMsg || r.error)) || fallback,
    showToast: () => {},
    formatUtcDate: (v) => String(v || ''),
    formatDate: (v) => String(v || ''),
    document: {
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    ...overrides,
  };
  ctx.window = ctx;
  ctx._actions = actions;
  return ctx;
}

test('OPT-01：分诊转流水线携带 filePath 直通 GwOperatorImport、后选工艺不丢路径、支持返回且不自动写库', async () => {
  const calls = {
    tsPreview: [],
    limsPreview: [],
    writes: [],
    backMeta: null,
  };
  const sandbox = createMiniSandbox({
    api: {
      graph: {
        listProcesses: async () => ({ ok: true, data: [{ process_code: 'PROC-A', process_name: '聚合工艺' }, { process_code: 'PROC-B', process_name: '精馏工艺' }] }),
      },
      handoverTemplate: {
        recognize: async () => ({ ok: true, data: { recognized: false } }),
      },
      historian: {
        previewFile: async (fp, opts) => {
          calls.tsPreview.push({ fp, opts });
          return { ok: true, data: { layout: 'wide', sheetName: 'S1', automaticMapping: { status: 'BLOCKED', blockReason: 'test' } } };
        },
        importFile: async () => { calls.writes.push('historian.importFile'); return { ok: true }; },
        getBatchDetail: async () => ({ ok: false }),
      },
      limsImport: {
        previewOperator: async (payload) => {
          calls.limsPreview.push(payload);
          return { ok: true, data: { summary: { recordCount: 2, itemCount: 1, sampleCount: 1 }, automaticMapping: { status: 'BLOCKED', blockReason: 'test' } } };
        },
        importOperator: async () => { calls.writes.push('limsImport.importOperator'); return { ok: true }; },
      },
    },
  });

  const opCode = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/pages/data-gateway/operator-import-panel.js'), 'utf8');
  vm.runInNewContext(opCode, sandbox, { filename: 'operator-import-panel.js' });

  const host = createFakeElement('div');
  const labPath = 'C:\\data\\lims_sample_1226.xlsx';

  // 1) 工艺尚未选择时，handoff 携带 filePath 绝不能丢失
  await sandbox.GwOperatorImport.render(host, {
    processCode: '',
    handoff: { filePath: labPath, fileName: 'lims_sample_1226.xlsx', category: 'lab_report', fromSmartDrop: true },
    onBackToSmartDrop: (meta) => { calls.backMeta = meta; },
  });
  let state = sandbox.GwOperatorImport.getHandoffState();
  assert.equal(state.filePath, labPath, '未选工艺时不得丢失分诊传递的 filePath');
  assert.equal(state.fromSmartDrop, true);
  assert.equal(calls.limsPreview.length, 0, '未选工艺前不应盲目调用预览');
  assert.ok(host.innerHTML.includes('返回一拖即喂 / 改选文件'));
  assert.ok(host.innerHTML.includes('lims_sample_1226.xlsx'));
  assert.ok(!/\bon\w+\s*=/.test(host.innerHTML), '不得包含内联事件处理器');

  // 2) 选择工艺后自动触发化验预览，且保留 filePath，绝不写库
  await sandbox._actions['op.setProcess']({ value: 'PROC-A' });
  state = sandbox.GwOperatorImport.getHandoffState();
  assert.equal(state.filePath, labPath, '选定工艺后不得丢失已携带文件路径');
  assert.equal(calls.limsPreview.length, 1);
  assert.equal(calls.limsPreview[0].file_path, labPath);
  assert.equal(calls.limsPreview[0].process_code, 'PROC-A');
  assert.equal(calls.writes.length, 0, '直通仅允许预览，绝不自动写库');

  // 3) 支持返回一拖即喂并带回文件路径供改选
  sandbox._actions['op.backToSmartDrop']();
  assert.equal(calls.backMeta.filePath, labPath);
  assert.equal(calls.backMeta.category, 'lab_report');

  // 4) 时序文件已选工艺直通立即触发 historian.previewFile，同样零写库
  const tsPath = 'C:\\data\\dcs_export.csv';
  await sandbox.GwOperatorImport.render(host, {
    processCode: 'PROC-A',
    handoff: { filePath: tsPath, fileName: 'dcs_export.csv', category: 'timeseries_historian', fromSmartDrop: true },
  });
  assert.equal(calls.tsPreview.length, 1);
  assert.equal(calls.tsPreview[0].fp, tsPath);
  assert.equal(calls.writes.length, 0);
});

test('OPT-02（.cdpr）：task:autoRouteCdpr 原地确认走同源 receiveOfflineResult 事务，篡改/未签名严格拒收', async () => {
  const Module = require('node:module');
  const dir = createTempDir();

  // 在纯 Node 环境下为 Electron 主进程模块提供最小 stub，以直接驱动真实的 registerTaskHandlers 与 SQLite 事务
  const handlers = new Map();
  const origLoad = Module._load;
  const electronStub = {
    app: {
      isPackaged: false,
      getPath: () => dir,
      getVersion: () => '1.0.0',
      getAppPath: () => path.join(__dirname, '..'),
    },
    ipcMain: {
      handle: (channel, fn) => { handlers.set(channel, fn); },
    },
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
    Notification: class { show() {} static isSupported() { return false; } },
  };
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return electronStub;
    return origLoad.call(this, request, parent, isMain);
  };

  let dbMod;
  let db;
  const taskId = 9101;
  const taskCode = 'AT-20261226-B14TEST1';
  const manifestHash = crypto.createHash('sha256').update('export-manifest-b14').digest('hex');

  try {
    dbMod = require('../dist/main/database');
    dbMod.initDatabase();
    db = dbMod.getDatabase();

    db.prepare(`
      INSERT INTO analysis_tasks (id, task_code, task_name, task_type, task_source, creator_name, creator_user_id, confidentiality_level, task_status, target_summary, process_code)
      VALUES (?, ?, 'B1-4 离线事务测试任务', 'current_optimization', 'manual_create', '测试员', 1, 'normal', 'awaiting_offline_result', '优化收率', 'PROC-B14')
    `).run(taskId, taskCode);
    const fdCols = db.prepare('PRAGMA table_info(field_dictionary)').all().map(r => r.name);
    const fdEntry = [
      ['field_code', 'TEMP_REACTOR_B14'],
      ['field_name', '反应温度'],
      ['unit', '℃'],
      ['process_code', 'PROC-B14'],
      ['data_type', 'number'],
      ['field_category', 'process_metric'],
      ['safe_range_min', 140],
      ['safe_range_max', 220],
      ['enabled', 1],
    ].filter(([k]) => fdCols.includes(k));
    db.prepare(`INSERT INTO field_dictionary (${fdEntry.map(([k]) => k).join(', ')}) VALUES (${fdEntry.map(() => '?').join(', ')})`)
      .run(...fdEntry.map(([, v]) => v));
    // 为真实第二道安全规则提供合法区间与脱敏还原分类（模拟真实 .cdp 导出前置状态）
    const limitCols = db.prepare('PRAGMA table_info(industrial_limits)').all().map(r => r.name);
    if (limitCols.includes('param_code')) {
      db.prepare(`INSERT OR IGNORE INTO industrial_limits (param_code, param_name, min_value, max_value, unit, enabled) VALUES (?, ?, ?, ?, ?, 1)`)
        .run('TEMP_REACTOR_B14', '反应温度', 140, 220, '℃');
    }
    const fcCols = db.prepare('PRAGMA table_info(field_classification)').all().map(r => r.name);
    if (fcCols.includes('field_code')) {
      const fcEntry = [
        ['field_code', 'TEMP_REACTOR_B14'],
        ['field_category', 'process_metric'],
        ['classification', 'A'],
        ['external_send_allowed', 1],
        ['restore_whitelist', 1],
        ['enabled', 1],
      ].filter(([k]) => fcCols.includes(k));
      db.prepare(`INSERT OR REPLACE INTO field_classification (${fcEntry.map(([k]) => k).join(', ')}) VALUES (${fcEntry.map(() => '?').join(', ')})`)
        .run(...fcEntry.map(([, v]) => v));
    }
    db.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?, ?, ?, 0)')
      .run(taskId, 'A1', '反应区');
    const areaId = Number(db.prepare('SELECT id FROM task_device_areas WHERE task_id = ?').get(taskId).id);
    db.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?, ?, ?, ?, 0)')
      .run(taskId, areaId, 'S1', '反应工段');
    const stageId = Number(db.prepare('SELECT id FROM task_process_stages WHERE task_id = ?').get(taskId).id);
    db.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?, ?, ?, ?, ?, 0)')
      .run(taskId, stageId, 'U1', '反应釜', 'reactor');
    const unitId = Number(db.prepare('SELECT id FROM task_process_units WHERE task_id = ?').get(taskId).id);
    db.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, current_value, value_t_minus_1, value_t_minus_2, exceed_duration_minutes, unit, is_external_send) VALUES (?, ?, ?, ?, ?, 185, 185, 185, 185, 0, ?, 1)')
      .run(taskId, stageId, unitId, 'TEMP_REACTOR_B14', '反应温度', '℃');
    db.prepare('INSERT INTO task_export_logs (task_id, export_hash, import_status) VALUES (?, ?, ?)')
      .run(taskId, manifestHash, 'pending');
    db.prepare('INSERT INTO cdp_export_contexts (task_id, input_manifest_sha256, graph_mode, alias_map_json, c5_context_json, exported_by) VALUES (?, ?, 0, ?, ?, ?)')
      .run(taskId, manifestHash, '{}', JSON.stringify({
        allowed_evidence_field_codes: ['TEMP_REACTOR_B14'],
        evidence_refs: [],
        process_binding: { local_process_code: 'PROC-B14', exported_process_code: 'PROC-B14' },
        decision_evidence: { ml_status: 'not_used', first_rule_status: 'passed', reason_codes: ['RULE_OK'] },
        restoration_version: 1,
        restoration_snapshot: {
          fieldMappings: [{
            task_id: taskId,
            original_field_code: 'TEMP_REACTOR_B14',
            original_field_name: '反应温度',
            strategy_type: 'exact',
            desensitized_value: '185',
          }],
          identities: [],
        },
      }), '测试员');

    const { registerTaskHandlers } = require('../dist/main/ipc/task');
    registerTaskHandlers({
      currentUser: () => ({ id: 1, username: 'tester', display_name: '测试员', role: 'admin' }),
      requireAuth: () => {},
      assertPositiveInt: (v) => { if (!Number.isInteger(v) || v <= 0) throw new Error('bad int'); },
      assertTaskAccess: () => {},
      assertEntityAccess: () => {},
    });

    const autoRoute = handlers.get('task:autoRouteCdpr');
    assert.ok(autoRoute, '应注册 task:autoRouteCdpr handler');

    // No explicit ID, payload match or filename match: reject inside the successful IPC envelope.
    const unmatchedFile = path.join(dir, 'unmatched.cdpr');
    fs.writeFileSync(unmatchedFile, JSON.stringify({ format: 'CDPR1', recommendations: [] }), 'utf8');
    const unmatched = await autoRoute({}, { filePath: unmatchedFile, confirm: true });
    assert.equal(unmatched.ok, true);
    assert.equal(unmatched.data.mode, 'rejected');
    assert.equal(unmatched.data.committed, false);
    assert.equal(unmatched.data.committedToTask, false);
    assert.equal(unmatched.data.errorCode, 'TASK_NOT_FOUND');
    assert.equal(unmatched.data.messageCode, 'TASK_NOT_FOUND');
    assert.equal(unmatched.data.message, '缺少目标任务 ID，无法完成入账');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM cdpr_auto_route_receipts').get().c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM recommendations').get().c, 0);

    // A) 未签名/旧版回包（无 raw_completion / 无 schema_version=2）必须严格拒收
    const unsignedFile = path.join(dir, `unsigned_${taskCode}.cdpr`);
    fs.writeFileSync(unsignedFile, JSON.stringify({
      format: 'CDPR1',
      task_code: taskCode,
      recommendations: [{ action_target_code: 'TEMP_REACTOR_B14', action_direction: 'decrease' }],
    }), 'utf8');

    const unsignedPre = await autoRoute({}, { filePath: unsignedFile, confirm: false });
    assert.equal(unsignedPre.ok, true);
    assert.equal(unsignedPre.data.signatureStatus, 'unsigned_or_legacy');
    assert.equal(unsignedPre.data.canCommitInPlace, false);
    assert.equal(unsignedPre.data.committedToTask, false);

    const unsignedConfirm = await autoRoute({}, { filePath: unsignedFile, taskId, confirm: true });
    assert.equal(unsignedConfirm.ok, true);
    assert.equal(unsignedConfirm.data.committed, false);
    assert.equal(unsignedConfirm.data.committedToTask, false);
    assert.equal(unsignedConfirm.data.mode, 'rejected');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM recommendations WHERE task_id = ?').get(taskId).c, 0);
    assert.equal(db.prepare('SELECT import_status FROM task_export_logs WHERE task_id = ?').get(taskId).import_status, 'pending');
    assert.equal(db.prepare('SELECT task_status FROM analysis_tasks WHERE id = ?').get(taskId).task_status, 'awaiting_offline_result');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM cdpr_auto_route_receipts WHERE task_id = ?').get(taskId).c, 0);

    // B) 篡改指纹的 v2 信封包必须严格拒收
    const tamperedHash = 'f'.repeat(64);
    const tamperedFile = path.join(dir, `tampered_${taskCode}.cdpr`);
    const validRawCompletion = JSON.stringify({
      recommendations: [{
        recommendation_code: 'REC-B14-1',
        suggestion_five_part: {
          goal: { goal_type: 'quality_target', goal_text: '优化反应收率' },
          action: {
            action_target_type: 'process_parameter',
            action_target_code: 'TEMP_REACTOR_B14',
            action_target_name: '反应温度',
            action_direction: 'decrease',
          },
          magnitude: { suggested_range_min: 180, suggested_range_max: 184, unit: '℃', priority_level: 'high' },
          constraints_and_risks: { risk_level: 'low', constraint_notes: '', risk_notes: '' },
          evidence: { model_reasoning_summary: '依据当前温度趋势建议微调', confidence_level: 'high', evidence_fields: [] },
        },
      }],
    });
    fs.writeFileSync(tamperedFile, JSON.stringify({
      schema_version: 2,
      source: 'offline_gateway',
      model_name: 'mock-llm',
      model_version: '1.0',
      process_code: 'PROC-B14',
      task_code: taskCode,
      generated_at: '2026-12-26T00:00:00.000Z',
      input_manifest_sha256: tamperedHash,
      raw_completion: validRawCompletion,
    }), 'utf8');

    const tamperedPre = await autoRoute({}, { filePath: tamperedFile, confirm: false });
    assert.equal(tamperedPre.ok, true);
    assert.equal(tamperedPre.data.signatureStatus, 'hash_mismatch');
    assert.equal(tamperedPre.data.canCommitInPlace, false);

    const tamperedConfirm = await autoRoute({}, { filePath: tamperedFile, taskId, confirm: true });
    assert.equal(tamperedConfirm.ok, true);
    assert.equal(tamperedConfirm.data.committed, false);
    assert.equal(tamperedConfirm.data.committedToTask, false);
    assert.equal(tamperedConfirm.data.mode, 'rejected');
    assert.equal(tamperedConfirm.data.errorCode, 'SOURCE_HASH_MISMATCH');
    assert.equal(tamperedConfirm.data.messageCode, 'SOURCE_HASH_MISMATCH');
    assert.equal(tamperedConfirm.data.message, '输入 Manifest Hash 与本任务已导出的 CDP 记录不匹配');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM cdpr_auto_route_receipts').get().c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM recommendations WHERE task_id = ?').get(taskId).c, 0);
    assert.equal(db.prepare('SELECT import_status FROM task_export_logs WHERE task_id = ?').get(taskId).import_status, 'pending');
    assert.equal(db.prepare('SELECT task_status FROM analysis_tasks WHERE id = ?').get(taskId).task_status, 'awaiting_offline_result');

    // C) 合法 v2 信封包：预检通过 → 原地确认同事务更新 recommendations、task_export_logs、task_status
    const validFile = path.join(dir, `valid_${taskCode}.cdpr`);
    fs.writeFileSync(validFile, JSON.stringify({
      schema_version: 2,
      source: 'offline_gateway',
      model_name: 'mock-llm',
      model_version: '1.0',
      process_code: 'PROC-B14',
      task_code: taskCode,
      generated_at: '2026-12-26T00:00:00.000Z',
      input_manifest_sha256: manifestHash,
      raw_completion: validRawCompletion,
    }), 'utf8');

    const pre = inspectCdprForInPlaceCommit({ filePath: validFile }, { db });
    assert.equal(pre.signatureStatus, 'verified_envelope');
    assert.equal(pre.canCommitInPlace, true);
    assert.equal(pre.matchedTaskId, taskId);
    assert.equal(pre.recommendationCount, 1);

    const committed = await autoRoute({}, { filePath: validFile, taskId, confirm: true });
    assert.equal(committed.ok, true);
    assert.equal(committed.data.committedToTask, true, `期望原地事务入账成功，实际: ${JSON.stringify(committed.data)}`);
    assert.equal(committed.data.committed, true);
    assert.equal(committed.data.mode, 'committed_offline_result');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM recommendations WHERE task_id = ?').get(taskId).c, 1);
    assert.equal(db.prepare('SELECT import_status FROM task_export_logs WHERE task_id = ?').get(taskId).import_status, 'imported');
    assert.equal(db.prepare('SELECT task_status FROM analysis_tasks WHERE id = ?').get(taskId).task_status, 'awaiting_expert_decision');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM cdpr_auto_route_receipts WHERE task_id = ?').get(taskId).c, 1);
  } finally {
    Module._load = origLoad;
    if (dbMod && typeof dbMod.closeDatabase === 'function') {
      try { dbMod.closeDatabase(); } catch { /* ignore */ }
    } else if (db) {
      try { db.close(); } catch { /* ignore */ }
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('OPT-02（自由汇总表）：显式选行转正式任务草稿严禁静默取最后一行，且保持数值保真', async () => {
  const dir = createTempDir();
  const db = createFullTaskTestDb();
  try {
    const csvPath = path.join(dir, 'summary_rows.csv');
    fs.writeFileSync(csvPath, [
      '2026年批次汇总表',
      '批号,反应温度(℃),收率(%),备注',
      'B01,180.5,91.2,首行',
      'B02,188.0,94.6,目标行',
      'B03,195.0,88.0,最后一行',
      '合计,563.5,273.8,',
    ].join('\n'), 'utf8');

    const profile = await profileSummaryTable({ filePath: csvPath });
    assert.equal(profile.sampleRows.length, 3, '应仅返回 3 条数据体行（不含表头与合计）');
    assert.deepEqual(profile.sampleRows.map(r => r.sourceRowNumber), [3, 4, 5]);

    const baseCols = [
      { index: 1, header: '反应温度(℃)', zone: 'input', unit: '℃' },
      { index: 2, header: '收率(%)', zone: 'outcome', unit: '%' },
    ];

    // 1) 未显式选行 / 选 0 / 选汇总尾行（第 6 行）/ 缺工艺 / 缺时间 / 缺来源 / 缺单位 全部拒绝
    await assert.rejects(
      () => createDraftTaskFromSummaryRow({
        filePath: csvPath,
        selectedRowNumber: 0,
        processCode: 'PROC-A',
        sampleTime: '2026-12-26T08:00:00Z',
        sourceLabel: '班组日报',
        selectedColumns: baseCols,
      }, { id: 1, username: 'tester' }, { db }),
      /显式选择一行/,
    );
    await assert.rejects(
      () => createDraftTaskFromSummaryRow({
        filePath: csvPath,
        selectedRowNumber: 6, // 合计行
        processCode: 'PROC-A',
        sampleTime: '2026-12-26T08:00:00Z',
        sourceLabel: '班组日报',
        selectedColumns: baseCols,
      }, { id: 1, username: 'tester' }, { db }),
      /不是有效的数据体行/,
    );
    await assert.rejects(
      () => createDraftTaskFromSummaryRow({
        filePath: csvPath,
        selectedRowNumber: 4,
        processCode: 'PROC-A',
        sampleTime: '2026-12-26T08:00:00Z',
        sourceLabel: '班组日报',
        selectedColumns: [{ index: 1, header: '反应温度(℃)', zone: 'input', unit: '' }],
      }, { id: 1, username: 'tester' }, { db }),
      /显式填写单位/,
    );
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM analysis_tasks').get().c, 0, '被拒绝的调用不得写入任何任务');

    // 2) 显式选择中间行（源第 4 行：B02, 188.0, 94.6），绝不能取值到最后一行（B03, 195.0, 88.0）
    const draft = await createDraftTaskFromSummaryRow({
      filePath: csvPath,
      selectedRowNumber: 4,
      processCode: 'PROC-A',
      sampleTime: '2026-12-26T08:00:00Z',
      sourceLabel: '班组日报',
      selectedColumns: baseCols,
    }, { id: 1, username: 'tester' }, { db });

    assert.equal(draft.taskStatus, 'draft');
    assert.equal(draft.selectedRowNumber, 4);
    assert.equal(draft.inputCount, 1);
    assert.equal(draft.outcomeCount, 1);

    const pmv = db.prepare('SELECT actual_value, unit FROM task_process_metric_values WHERE task_id = ?').get(draft.taskId);
    const prv = db.prepare('SELECT actual_value_number, unit FROM task_product_result_values WHERE task_id = ?').get(draft.taskId);
    assert.equal(pmv.actual_value, 188, '必须取显式选中行 188.0 而非最后一行 195.0');
    assert.equal(pmv.unit, '℃');
    assert.equal(prv.actual_value_number, 94.6, '必须取显式选中行 94.6 而非最后一行 88.0');
    assert.equal(prv.unit, '%');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SmartDropImport UI：pick 字符串兼容、.cdpr 直达决策按钮、草稿弹窗初始未选中任何行、XSS 转义与零内联处理器', async () => {
  const host = createFakeElement('div');
  const decisionCalls = [];
  const handoffs = [];
  const elementsByAction = new Map();

  function parseHtmlHooks(html) {
    // 验证真实 HTML 开标签属性名零内联事件处理器（剥离双引号属性值内容，防止已转义的 title="&lt;img onerror=...&gt;" 误判）
    const openTags = html.match(/<[a-z][^>]*>/gi) || [];
    for (const tag of openTags) {
      const stripped = tag.replace(/"[^"]*"/g, '""').replace(/'[^']*'/g, "''");
      assert.ok(!/\son(?:click|change|input|drop|dragover|load|error)\s*=/i.test(stripped), `SmartDropImport 不得包含内联事件处理器: ${tag}`);
    }
    elementsByAction.clear();
    const btnRe = /data-sdi-action="([^"]+)"/g;
    let m;
    while ((m = btnRe.exec(html)) !== null) {
      const btn = createFakeElement('button');
      btn['data-sdi-action'] = m[1];
      elementsByAction.set(m[1], btn);
    }
  }

  Object.defineProperty(host, 'innerHTML', {
    get() { return this._html || ''; },
    set(val) { this._html = String(val || ''); parseHtmlHooks(this._html); },
  });
  host.querySelector = (sel) => {
    const m = sel && sel.match(/data-sdi-action="([^"]+)"/);
    if (m) return elementsByAction.get(m[1]) || null;
    return null;
  };
  host.querySelectorAll = (sel) => {
    if (sel === '[data-sdi-action]') return Array.from(elementsByAction.values());
    return [];
  };

  const sandbox = createMiniSandbox({
    openDecisionForTask: (id) => { decisionCalls.push(id); return true; },
    api: {
      graph: { listProcesses: async () => ({ ok: true, data: [{ process_code: 'PROC-A', process_name: '聚合' }] }) },
      historian: {
        pickFile: async () => ({ ok: true, data: 'C:\\data\\<xss>.csv' }),
        triageDroppedFile: async ({ filePath }) => ({
          ok: true,
          data: {
            filePath,
            fileName: '<xss>.csv',
            category: 'summary_table',
            reason: '汇总表',
          },
        }),
        profileSummaryTable: async ({ filePath }) => ({
          ok: true,
          data: {
            filePath,
            fileName: '<xss>.csv',
            sheetName: 'Sheet1',
            availableSheets: ['Sheet1'],
            headerRowIndex: 0,
            totalRows: 3,
            dataRowCount: 2,
            sections: [{ kind: 'header', startRow: 1, endRow: 1, rowCount: 1 }],
            columns: [{ index: 0, header: '<img src=x onerror=alert(1)>', dataType: 'number', zone: 'input', role: 'condition', unitGuess: '℃', missingRate: 0, sampleValues: ['10'] }],
            sampleRows: [
              { sourceRowNumber: 2, cells: ['10'] },
              { sourceRowNumber: 3, cells: ['20'] },
            ],
            qualityWarnings: [],
            summary: { inputCount: 1, outcomeCount: 0, ignoredCount: 0, numericCount: 1, missingHighCount: 0 },
          },
        }),
      },
      task: {
        autoRouteCdpr: async ({ filePath, confirm }) => ({
          ok: true,
          data: {
            filePath,
            fileName: 'result_AT-1.cdpr',
            matchedTaskId: 77,
            matchedTaskCode: 'AT-1',
            validFormat: true,
            committed: !!confirm,
            committedToTask: !!confirm,
            mode: confirm ? 'committed_offline_result' : 'preview',
            signatureStatus: 'verified_envelope',
            verificationSummary: '指纹匹配任务 #77',
            canCommitInPlace: true,
            taskStatus: confirm ? 'awaiting_expert_decision' : 'awaiting_offline_result',
            recommendationCount: 2,
            recCount: confirm ? 2 : undefined,
            message: confirm ? '已完成验签并入账' : '待确认入账',
          },
        }),
      },
    },
  });

  const sdiCode = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/pages/data-gateway/smart-drop-import.js'), 'utf8');
  vm.runInNewContext(sdiCode, sandbox, { filename: 'smart-drop-import.js' });

  sandbox.SmartDropImport.mount(host, {
    processCode: 'PROC-A',
    onGoPipeline: (h) => handoffs.push(h),
  });

  // 1) pick 返回字符串 res.data 也能正常触发分诊与剖析
  const pickBtn = elementsByAction.get('pick');
  assert.ok(pickBtn);
  await pickBtn.getListeners('click')[0]();
  await new Promise(r => setImmediate(r));
  assert.ok(host.innerHTML.includes('&lt;img src=x'), 'XSS 列名必须被转义');
  assert.ok(host.innerHTML.includes('选行转为任务草稿'));

  // 2) 打开显式选行草稿弹窗：初始严禁预选最后一行
  await elementsByAction.get('open-draft-modal').getListeners('click')[0]();
  await new Promise(r => setImmediate(r));
  assert.equal(sandbox.SmartDropImport.getState().draftModalOpen, true);
  assert.equal(sandbox.SmartDropImport.getState().draftSelectedRowNumber, null, '草稿弹窗初始不得选中任何行（禁止默认取最后一行）');
  assert.ok(!/data-sdi-draft-row="\d+" checked/.test(host.innerHTML), '渲染 HTML 中不得有任何默认选中的 radio');

  // 3) .cdpr 拖拽预检展示验签摘要/匹配任务/建议条数/「确认入账」，入账后提供「前往决策分析」直达按钮
  const origTriage = sandbox.api.historian.triageDroppedFile;
  sandbox.api.historian.triageDroppedFile = async ({ filePath }) => ({
    ok: true,
    data: { filePath, fileName: 'result_AT-1.cdpr', category: 'cdpr_result', reason: 'cdpr' },
  });
  sandbox.api.historian.pickFile = async () => ({ ok: true, data: 'C:\\data\\result_AT-1.cdpr' });
  await elementsByAction.get('pick').getListeners('click')[0]();
  await new Promise(r => setImmediate(r));
  assert.ok(host.innerHTML.includes('指纹匹配任务 #77'));
  assert.ok(host.innerHTML.includes('确认入账'));
  assert.ok(!host.innerHTML.includes('前往决策分析'));

  await elementsByAction.get('confirm-cdpr').getListeners('click')[0]();
  await new Promise(r => setImmediate(r));
  assert.ok(host.innerHTML.includes('前往决策分析'), '入账成功后必须显示「前往决策分析」直达按钮');
  await elementsByAction.get('go-decision').getListeners('click')[0]();
  assert.deepEqual(decisionCalls, [77], '点击「前往决策分析」必须直达对应任务');
  sandbox.api.historian.triageDroppedFile = origTriage;
});
