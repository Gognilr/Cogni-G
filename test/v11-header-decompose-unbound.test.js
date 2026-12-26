'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const { DatabaseSync } = require('node:sqlite');

// 独立 node:test 进程隔离全局 logger / database / sandbox-mode，不触碰真实应用目录
const stub = (name, exports) => {
  const id = require.resolve('../dist/' + name);
  require.cache[id] = { id, filename: id, loaded: true, exports };
};
stub('main/logger', { makeLogger: () => ({ info() {}, debug() {}, warn() {}, error() {} }) });
stub('main/database', { getDatabase() { throw new Error('unexpected global getDatabase in unit test'); } });
stub('main/sandbox-mode', {
  isSandboxActive: () => false,
  getRealUserDataDir: () => os.tmpdir(),
  getSandboxDir: () => os.tmpdir(),
  getSharedUiPreference: () => null,
});

const {
  AutomaticMappingDecisionService,
  computeAutomaticMappingHeaderFingerprint,
  decomposeCompositeHeader,
} = require('../dist/services/automatic-mapping-decision-service');
const { SourceProfileService } = require('../dist/services/source-profile-service');
const { TaskContextBuilder } = require('../dist/services/task-context-builder');
const { TAG_LIST_SOURCE_CODE, TAG_LIST_FILE_REGEX } = require('../dist/services/tag-list-registry');

function createTestDb(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  let txDepth = 0;
  db.transaction = fn => (...args) => {
    const sp = `sp_${++txDepth}`;
    db.exec(txDepth === 1 ? 'BEGIN' : `SAVEPOINT ${sp}`);
    try {
      const out = fn(...args);
      db.exec(txDepth === 1 ? 'COMMIT' : `RELEASE SAVEPOINT ${sp}`);
      txDepth--;
      return out;
    } catch (e) {
      db.exec(txDepth === 1 ? 'ROLLBACK' : `ROLLBACK TO SAVEPOINT ${sp}`);
      if (txDepth > 1) db.exec(`RELEASE SAVEPOINT ${sp}`);
      txDepth--;
      throw e;
    }
  };

  db.exec(`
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
      default_timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
      quality_code_json TEXT NOT NULL DEFAULT '{}',
      unit_convention_json TEXT NOT NULL DEFAULT '{}',
      applicable_scope TEXT,
      status TEXT NOT NULL DEFAULT 'draft',
      current_mapping_revision INTEGER NOT NULL DEFAULT 0,
      created_by_user_id INTEGER NOT NULL DEFAULT 1,
      created_by_name TEXT NOT NULL DEFAULT '测试',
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
      created_at TEXT NOT NULL DEFAULT '2026-12-26T00:00:00.000Z',
      updated_at TEXT NOT NULL DEFAULT '2026-12-26T00:00:00.000Z',
      PRIMARY KEY (profile_id, version)
    );
    CREATE TABLE source_profile_mapping_revisions (
      profile_id TEXT NOT NULL,
      profile_version INTEGER NOT NULL,
      mapping_revision INTEGER NOT NULL,
      status TEXT NOT NULL,
      snapshot_sha256 TEXT NOT NULL,
      mapping_count INTEGER NOT NULL,
      approved_by_user_id INTEGER,
      approved_by_name TEXT,
      approved_at TEXT,
      created_at TEXT,
      PRIMARY KEY (profile_id, profile_version, mapping_revision)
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
      scale_factor REAL NOT NULL DEFAULT 1,
      offset_value REAL NOT NULL DEFAULT 0,
      source_unit TEXT,
      target_unit TEXT,
      legacy_mapping_id INTEGER,
      created_at TEXT
    );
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
    CREATE TABLE field_dictionary (
      field_code TEXT PRIMARY KEY,
      field_name TEXT NOT NULL,
      unit TEXT,
      standard_field_type TEXT,
      process_code TEXT,
      aliases_json TEXT,
      safe_range_min REAL,
      safe_range_max REAL,
      constraint_type TEXT DEFAULT 'soft',
      is_computed INTEGER DEFAULT 0,
      compute_expr TEXT
    );
    CREATE TABLE field_type_dimensions (
      standard_field_type TEXT NOT NULL,
      m_exp INTEGER NOT NULL DEFAULT 0,
      l_exp INTEGER NOT NULL DEFAULT 0,
      t_exp INTEGER NOT NULL DEFAULT 0,
      theta_exp INTEGER NOT NULL DEFAULT 0,
      n_exp INTEGER NOT NULL DEFAULT 0,
      dimensionless INTEGER NOT NULL DEFAULT 0,
      pack_id TEXT NOT NULL DEFAULT 'builtin'
    );
    CREATE TABLE unit_conversions (
      from_unit TEXT NOT NULL,
      to_unit TEXT NOT NULL,
      factor REAL NOT NULL,
      offset REAL NOT NULL DEFAULT 0,
      dimension TEXT NOT NULL,
      pack_id TEXT NOT NULL DEFAULT 'builtin'
    );
    CREATE TABLE units (
      unit_code TEXT NOT NULL,
      display_label TEXT,
      convertible INTEGER DEFAULT 1,
      dimension TEXT,
      sort_order INTEGER DEFAULT 100,
      pack_id TEXT NOT NULL DEFAULT 'builtin'
    );
    CREATE TABLE cp_graph_nodes (
      node_id TEXT PRIMARY KEY,
      node_type TEXT NOT NULL,
      display_name TEXT NOT NULL,
      node_code TEXT,
      process_code TEXT,
      linked_field_code TEXT,
      parent_area_code TEXT,
      parent_stage_code TEXT,
      is_active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE cp_graph_edges (
      edge_id TEXT PRIMARY KEY,
      from_node TEXT NOT NULL,
      to_node TEXT NOT NULL,
      edge_type TEXT NOT NULL,
      from_port TEXT,
      to_port TEXT,
      linked_flow_field_code TEXT,
      is_active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE cp_graph_node_metrics (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      node_id TEXT NOT NULL,
      field_code TEXT NOT NULL,
      sort_order INTEGER DEFAULT 0,
      is_external_send INTEGER DEFAULT 1,
      calibration_date TEXT,
      created_at TEXT
    );

    CREATE TABLE process_defs (
      process_code TEXT PRIMARY KEY,
      process_name TEXT NOT NULL
    );
    CREATE TABLE historian_tag_mappings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tag_name TEXT NOT NULL,
      field_code TEXT NOT NULL,
      scale_factor REAL NOT NULL DEFAULT 1,
      offset_value REAL NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE historian_import_batches (
      batch_id INTEGER PRIMARY KEY AUTOINCREMENT
    );
    CREATE TABLE historian_receipt_bindings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id INTEGER NOT NULL,
      profile_id TEXT,
      profile_version INTEGER,
      mapping_revision INTEGER,
      reason TEXT
    );
    CREATE TABLE historian_import_mapping_receipts (
      batch_id INTEGER PRIMARY KEY,
      profile_id TEXT,
      profile_version INTEGER
    );
    CREATE TABLE historian_rebind_jobs (
      job_id TEXT PRIMARY KEY,
      profile_id TEXT,
      profile_version INTEGER,
      from_revision INTEGER,
      to_revision INTEGER,
      reason TEXT,
      status TEXT,
      fields_json TEXT,
      receipts_json TEXT,
      progress_json TEXT,
      result_json TEXT,
      error TEXT,
      actor_name TEXT,
      created_at TEXT,
      started_at TEXT,
      finished_at TEXT
    );
    INSERT INTO process_defs (process_code, process_name) VALUES
      ('PROC_A', 'A工艺'),
      ('PROC_B', 'B工艺'),
      ('PROC_UNBOUND', '未建图单机工艺'),
      ('PROC_OTHER', '其他工艺');

    -- 基础量纲与单位换算（与真库一致：unit_conversions.from_unit/to_unit 为归一化小写）
    INSERT INTO field_type_dimensions (standard_field_type, m_exp, l_exp, t_exp, theta_exp, dimensionless, pack_id) VALUES
      ('temperature', 0, 0, 0, 1, 0, 'builtin'),
      ('pressure', 1, -1, -2, 0, 0, 'builtin'),
      ('flow', 1, 0, -1, 0, 0, 'builtin');

    INSERT INTO units (unit_code, display_label, dimension, sort_order, pack_id) VALUES
      ('℃', '℃', 'temperature', 1, 'builtin'),
      ('K', 'K', 'temperature', 2, 'builtin'),
      ('MPa', 'MPa', 'pressure', 1, 'builtin'),
      ('kPa', 'kPa', 'pressure', 2, 'builtin'),
      ('Pa', 'Pa', 'pressure', 3, 'builtin'),
      ('t/h', 't/h', 'flow', 1, 'builtin'),
      ('kg/h', 'kg/h', 'flow', 2, 'builtin');

    INSERT INTO unit_conversions (from_unit, to_unit, factor, offset, dimension, pack_id) VALUES
      ('c', 'k', 1, 273.15, 'temperature', 'builtin'),
      ('k', 'k', 1, 0, 'temperature', 'builtin'),
      ('mpa', 'pa', 1000000, 0, 'pressure', 'builtin'),
      ('kpa', 'pa', 1000, 0, 'pressure', 'builtin'),
      ('pa', 'pa', 1, 0, 'pressure', 'builtin'),
      ('t/h', 'kg/h', 1000, 0, 'flow', 'builtin'),
      ('kg/h', 'kg/h', 1, 0, 'flow', 'builtin');
  `);

  return db;
}

function seedCoreFields(db) {
  db.exec(`
    INSERT INTO field_dictionary (field_code, field_name, unit, standard_field_type, process_code, aliases_json, safe_range_min, safe_range_max) VALUES
      ('FURNACE_OUT_TEMP', '加热炉出口温度', '℃', 'temperature', 'PROC_A', '["炉出口温度","TI_FURNACE"]', 300, 520),
      ('TOWER_TOP_PRESS', '塔顶压力', 'MPa', 'pressure', 'PROC_A', '["分馏塔顶压力"]', 0.05, 0.50),
      ('REACTION_PRESS', '反应压力', 'MPa', 'pressure', 'PROC_A', '["反应器压力"]', 0.10, 2.50),
      ('FEED_FLOW', '进料流量', 't/h', 'flow', 'PROC_A', '["原料进料流量"]', 20, 120),
      ('PROC_B_TEMP', '其他工艺专用温度', '℃', 'temperature', 'PROC_B', '["B工艺反应温度"]', 100, 400),
      ('SHARED_BOUND_B', '旧全局绑定B参数', 'MPa', 'pressure', NULL, NULL, 0.1, 1.0);

    INSERT INTO cp_graph_nodes (node_id, node_type, display_name, node_code, process_code, is_active) VALUES
      ('N_A_FURNACE', 'furnace', '加热炉', 'F-101', 'PROC_A', 1),
      ('N_A_TOWER', 'tower', '分馏塔', 'T-101', 'PROC_A', 1),
      ('N_B_REACTOR', 'reactor', 'B反应器', 'R-201', 'PROC_B', 1);

    INSERT INTO cp_graph_node_metrics (node_id, field_code, is_external_send) VALUES
      ('N_A_FURNACE', 'FURNACE_OUT_TEMP', 1),
      ('N_A_TOWER', 'TOWER_TOP_PRESS', 1),
      ('N_A_TOWER', 'REACTION_PRESS', 1),
      ('N_B_REACTOR', 'PROC_B_TEMP', 1),
      ('N_B_REACTOR', 'SHARED_BOUND_B', 1);
  `);
}

test('OPT-07 单行复合表头拆解纯函数：正确剥离括号单位与前导位号，且不误拆纯位号与中文说明括号', () => {
  assert.deepEqual(decomposeCompositeHeader('加热炉出口温度(℃)'), {
    original: '加热炉出口温度(℃)',
    tag_prefix: null,
    name: '加热炉出口温度',
    extracted_unit: '℃',
    decomposed: true,
  });
  assert.deepEqual(decomposeCompositeHeader('TI-1001_塔顶压力(MPa)'), {
    original: 'TI-1001_塔顶压力(MPa)',
    tag_prefix: 'TI-1001',
    name: '塔顶压力',
    extracted_unit: 'MPa',
    decomposed: true,
  });
  assert.deepEqual(decomposeCompositeHeader('反应压力 [kPa]'), {
    original: '反应压力 [kPa]',
    tag_prefix: null,
    name: '反应压力',
    extracted_unit: 'kPa',
    decomposed: true,
  });
  assert.deepEqual(decomposeCompositeHeader('进料流量（t/h）'), {
    original: '进料流量（t/h）',
    tag_prefix: null,
    name: '进料流量',
    extracted_unit: 't/h',
    decomposed: true,
  });
  // 纯位号与中文非单位括号不误拆
  assert.equal(decomposeCompositeHeader('TI-1001').decomposed, false);
  assert.equal(decomposeCompositeHeader('TI-1001-A').decomposed, false);
  assert.equal(decomposeCompositeHeader('反应温度(上段)').decomposed, false);
  assert.equal(decomposeCompositeHeader('催化剂(A)').decomposed, false);
});

test('OPT-07 单行复合表头进入 Top-3 候选、带出单位、不以分布区间 IoU 作门槛，且强制 NEEDS_CONFIRMATION（绝不越权自动应用）', t => {
  const db = createTestDb(t);
  seedCoreFields(db);
  const svc = new AutomaticMappingDecisionService(db);

  const headers = [
    '时间',
    '加热炉出口温度(℃)',
    'TI-1001_塔顶压力(MPa)',
    '反应压力 [kPa]',
    'TI-2002_催化塔顶压力值(MPa)',
  ];
  const plan = svc.buildPlan({
    file_name: 'dcs_single_header.csv',
    process_code: 'PROC_A',
    adapter_kind: 'csv',
    layout: 'wide',
    header_row: 1,
    headers,
    columns: [
      // 故意传空样本或越界样本，验证第一版不以分布区间 IoU 作门槛
      { raw_tag: '加热炉出口温度(℃)', source_unit: null, sample_values: [] },
      { raw_tag: 'TI-1001_塔顶压力(MPa)', source_unit: null, sample_values: [9.99, 10.5] },
      { raw_tag: '反应压力 [kPa]', source_unit: null, sample_values: [] },
      { raw_tag: 'TI-2002_催化塔顶压力值(MPa)', source_unit: null, sample_values: [] },
    ],
  }, { operatorConfirmation: true });

  const byTag = new Map(plan.decisions.map(d => [d.raw_tag, d]));

  // 1. 加热炉出口温度(℃)
  const dTemp = byTag.get('加热炉出口温度(℃)');
  assert.equal(dTemp.raw_tag, '加热炉出口温度(℃)', '必须保留原表头文本');
  assert.equal(dTemp.disposition, 'NEEDS_CONFIRMATION');
  assert.equal(dTemp.applied_mapping, null, '拆解候选绝不能越权自动应用');
  assert.ok(dTemp.candidates.slice(0, 3).some(c => c.field_code === 'FURNACE_OUT_TEMP'));
  assert.equal(dTemp.candidates[0].field_code, 'FURNACE_OUT_TEMP');
  assert.equal(dTemp.candidates[0].extracted_unit, '℃');
  assert.ok(['℃', 'c'].includes(dTemp.candidates[0].suggested_source_unit));

  // 2. TI-1001_塔顶压力(MPa)（前缀 TI 易与温度混淆，应按拆解名称与 MPa 单位把塔顶压力排进 Top-3 首位）
  const dTopPress = byTag.get('TI-1001_塔顶压力(MPa)');
  assert.equal(dTopPress.raw_tag, 'TI-1001_塔顶压力(MPa)');
  assert.equal(dTopPress.disposition, 'NEEDS_CONFIRMATION');
  assert.equal(dTopPress.applied_mapping, null);
  assert.ok(dTopPress.candidates.slice(0, 3).some(c => c.field_code === 'TOWER_TOP_PRESS'));
  assert.equal(dTopPress.candidates[0].field_code, 'TOWER_TOP_PRESS');
  assert.equal(dTopPress.candidates[0].extracted_unit, 'MPa');
  assert.equal(dTopPress.candidates[0].suggested_source_unit.toLowerCase(), 'mpa');

  // 3. 反应压力 [kPa]（可换算为 MPa，带出提取单位 kPa）
  const dReactPress = byTag.get('反应压力 [kPa]');
  assert.equal(dReactPress.raw_tag, '反应压力 [kPa]');
  assert.equal(dReactPress.disposition, 'NEEDS_CONFIRMATION');
  assert.equal(dReactPress.applied_mapping, null);
  assert.ok(dReactPress.candidates.slice(0, 3).some(c => c.field_code === 'REACTION_PRESS'));
  assert.equal(dReactPress.candidates[0].field_code, 'REACTION_PRESS');
  assert.equal(dReactPress.candidates[0].extracted_unit, 'kPa');
  assert.equal(dReactPress.candidates[0].suggested_source_unit.toLowerCase(), 'kpa');

  // 4. 模糊复合表头 TI-2002_催化塔顶压力值(MPa)（走 rankedOrNoCandidate 相似度打分，无样本依然进 Top-3）
  const dFuzzy = byTag.get('TI-2002_催化塔顶压力值(MPa)');
  assert.equal(dFuzzy.raw_tag, 'TI-2002_催化塔顶压力值(MPa)');
  assert.equal(dFuzzy.disposition, 'NEEDS_CONFIRMATION');
  assert.equal(dFuzzy.applied_mapping, null);
  assert.ok(dFuzzy.candidates.slice(0, 3).some(c => c.field_code === 'TOWER_TOP_PRESS'));
  assert.equal(dFuzzy.candidates[0].field_code, 'TOWER_TOP_PRESS');
  assert.equal(dFuzzy.candidates[0].extracted_unit, 'MPa');
  assert.equal(dFuzzy.candidates[0].suggested_source_unit.toLowerCase(), 'mpa');
});

test('既有精确位号（来源档案/位号表）与双行表头匹配优先级零回归', t => {
  const db = createTestDb(t);
  seedCoreFields(db);

  const headers = ['时间', 'TI-1001', 'PI-2001', 'AI-9999', '加热炉出口温度(℃)'];
  const fp = computeAutomaticMappingHeaderFingerprint(headers);
  const profileId = crypto.randomUUID();
  const tagListProfileId = crypto.randomUUID();

  // 预置已审批来源档案：精确映射 TI-1001 -> FURNACE_OUT_TEMP
  db.prepare(`INSERT INTO source_profiles
    (profile_id, version, process_code, source_system_code, source_system_name, file_name_regex, adapter_kind, layout, header_row, header_fingerprint_sha256, status, current_mapping_revision)
    VALUES (?, 1, 'PROC_A', 'DCS_MAIN', 'DCS主控', '^dcs_.*\\.csv$', 'csv', 'wide', 1, ?, 'approved', 1)`).run(profileId, fp);
  db.prepare(`INSERT INTO source_profile_mapping_revisions
    (profile_id, profile_version, mapping_revision, status, snapshot_sha256, mapping_count)
    VALUES (?, 1, 1, 'approved', ?, 1)`).run(profileId, 'a'.repeat(64));
  db.prepare(`INSERT INTO source_profile_mappings
    (mapping_id, profile_id, profile_version, mapping_revision, process_code, raw_tag, raw_tag_normalized, field_code, scale_factor, offset_value, source_unit, target_unit)
    VALUES (?, ?, 1, 1, 'PROC_A', 'TI-1001', 'TI-1001', 'FURNACE_OUT_TEMP', 1, 0, '℃', '℃')`).run(crypto.randomUUID(), profileId);

  // 预置工厂位号表：登记 PI-2001 -> TOWER_TOP_PRESS
  db.prepare(`INSERT INTO source_profiles
    (profile_id, version, process_code, source_system_code, source_system_name, file_name_regex, adapter_kind, layout, header_row, status, current_mapping_revision)
    VALUES (?, 1, 'PROC_A', ?, '工厂位号表', ?, 'csv', 'wide', 1, 'approved', 1)`).run(tagListProfileId, TAG_LIST_SOURCE_CODE, TAG_LIST_FILE_REGEX);
  db.prepare(`INSERT INTO source_profile_mapping_revisions
    (profile_id, profile_version, mapping_revision, status, snapshot_sha256, mapping_count)
    VALUES (?, 1, 1, 'approved', ?, 1)`).run(tagListProfileId, 'b'.repeat(64));
  db.prepare(`INSERT INTO source_profile_mappings
    (mapping_id, profile_id, profile_version, mapping_revision, process_code, raw_tag, raw_tag_normalized, field_code, scale_factor, offset_value, source_unit, target_unit)
    VALUES (?, ?, 1, 1, 'PROC_A', 'PI-2001', 'PI-2001', 'TOWER_TOP_PRESS', 1, 0, 'MPa', 'MPa')`).run(crypto.randomUUID(), tagListProfileId);

  const svc = new AutomaticMappingDecisionService(db);
  const plan = svc.buildPlan({
    file_name: 'dcs_shift1.csv',
    process_code: 'PROC_A',
    adapter_kind: 'csv',
    layout: 'wide',
    header_row: 1,
    headers,
    columns: [
      { raw_tag: 'TI-1001', source_unit: '℃', sample_values: [410] },
      { raw_tag: 'PI-2001', source_unit: 'MPa', sample_values: [0.22] },
      // 双行表头：裸位号 + description + declared_unit
      { raw_tag: 'AI-9999', source_unit: null, description: '反应压力', declared_unit: 'MPa', sample_values: [0.8] },
      // 单行复合表头（即使在非 operatorConfirmation 模式也不得越权 AUTO_APPLY）
      { raw_tag: '加热炉出口温度(℃)', source_unit: null, sample_values: [420] },
    ],
  }, { operatorConfirmation: false });

  const byTag = new Map(plan.decisions.map(d => [d.raw_tag, d]));
  assert.equal(byTag.get('TI-1001').disposition, 'AUTO_APPLY');
  assert.equal(byTag.get('TI-1001').method, 'APPROVED_PROFILE_EXACT');
  assert.equal(byTag.get('TI-1001').applied_mapping.field_code, 'FURNACE_OUT_TEMP');

  assert.equal(byTag.get('PI-2001').disposition, 'NEEDS_CONFIRMATION');
  assert.equal(byTag.get('PI-2001').method, 'TAG_LIST_EXACT');
  assert.equal(byTag.get('PI-2001').candidates[0].field_code, 'TOWER_TOP_PRESS');

  const dualRow = svc.buildPlan({
    file_name: 'dcs_shift1.csv',
    process_code: 'PROC_A',
    adapter_kind: 'csv',
    layout: 'wide',
    header_row: 1,
    headers,
    columns: [
      { raw_tag: 'AI-9999', source_unit: null, description: '反应压力', declared_unit: 'MPa', sample_values: [0.8] },
    ],
  }, { operatorConfirmation: true }).decisions[0];
  assert.equal(dualRow.disposition, 'NEEDS_CONFIRMATION');
  assert.equal(dualRow.candidates[0].field_code, 'REACTION_PRESS');

  // 单行复合表头在已匹配来源档案的默认模式下同样进入 NEEDS_CONFIRMATION 并带出单位，绝不越权 AUTO_APPLY
  const comp = byTag.get('加热炉出口温度(℃)');
  assert.equal(comp.disposition, 'NEEDS_CONFIRMATION');
  assert.equal(comp.applied_mapping, null);
  assert.equal(comp.candidates[0].field_code, 'FURNACE_OUT_TEMP');
  assert.equal(comp.candidates[0].extracted_unit, '℃');
});

test('OPT-03 同工艺未绑图字典字段可正常映射、发布修订并参与单机上下文构建（显式标注跳过拓扑与衡算校核，绝不伪造图谱关系）', t => {
  const db = createTestDb(t);
  // 工艺 PROC_UNBOUND 完全没有图谱节点（cp_graph_nodes / cp_graph_node_metrics 为空）
  db.exec(`
    INSERT INTO field_dictionary (field_code, field_name, unit, standard_field_type, process_code, safe_range_min, safe_range_max, constraint_type) VALUES
      ('UB_FURNACE_T', '加热炉出口温度', '℃', 'temperature', 'PROC_UNBOUND', 300, 500, 'hard'),
      ('UB_TOP_P', '塔顶压力', 'MPa', 'pressure', 'PROC_UNBOUND', 0.1, 0.6, 'soft'),
      ('OTHER_PROC_T', '跨工艺温度', '℃', 'temperature', 'PROC_OTHER', 100, 300, 'soft');
  `);

  // 1. 自动映射候选：同工艺未绑图字段不再被 UNBOUND_FIELD 剔除或阻断
  const mappingSvc = new AutomaticMappingDecisionService(db);
  const headers = ['时间', '加热炉出口温度(℃)', 'TI-1001_塔顶压力(MPa)', 'TAG_UNKNOWN_1'];
  const plan = mappingSvc.buildPlan({
    file_name: 'unbound_proc.csv',
    process_code: 'PROC_UNBOUND',
    adapter_kind: 'csv',
    layout: 'wide',
    header_row: 1,
    headers,
    columns: [
      { raw_tag: '加热炉出口温度(℃)', source_unit: null, sample_values: [412] },
      { raw_tag: 'TI-1001_塔顶压力(MPa)', source_unit: null, sample_values: [0.32] },
      { raw_tag: 'TAG_UNKNOWN_1', source_unit: null, sample_values: [415] },
    ],
  }, { operatorConfirmation: true });

  assert.equal(plan.summary.blocked, 0, '同工艺未绑图字段不应导致任何阻断');
  for (const decision of plan.decisions) {
    assert.equal(decision.disposition, 'NEEDS_CONFIRMATION');
    assert.equal(decision.applied_mapping, null);
    assert.ok(decision.candidates.length > 0);
    const top = decision.candidates[0];
    assert.deepEqual(top.conflicts, []);
    assert.deepEqual(top.graph_nodes, [], '绝不能为未绑图字段伪造图谱节点');
    assert.equal(top.graph_unbound, true);
    assert.equal(top.topology_check_skipped, true);
    assert.match(top.topology_check_note, /未入图.*跳过拓扑\/物料衡算校核/);
    assert.match(top.recommended_reason, /未入图.*跳过拓扑\/物料衡算校核/);
  }
  assert.equal(plan.decisions[0].candidates[0].field_code, 'UB_FURNACE_T');
  assert.equal(plan.decisions[0].candidates[0].extracted_unit, '℃');
  assert.equal(plan.decisions[1].candidates[0].field_code, 'UB_TOP_P');
  assert.equal(plan.decisions[1].candidates[0].extracted_unit, 'MPa');

  // 2. 来源档案发布映射版本：同工艺未绑图字段允许落库并审计记录 unbound_fields
  const audits = [];
  const profileSvc = new SourceProfileService(db, { write: ev => audits.push(ev) });
  const actor = { userId: 1, operatorName: '单机专家' };
  const profileId = crypto.randomUUID();
  db.prepare(`INSERT INTO source_profiles
    (profile_id, version, process_code, source_system_code, source_system_name, file_name_regex, adapter_kind, layout, header_row, header_fingerprint_sha256, status, current_mapping_revision, revision)
    VALUES (?, 1, 'PROC_UNBOUND', 'LOCAL_CSV', '本地CSV', '^unbound_.*\\.csv$', 'csv', 'wide', 1, ?, 'approved', 0, 1)`).run(
    profileId,
    computeAutomaticMappingHeaderFingerprint(headers),
  );
  const rev = profileSvc.publishMappingRevision({
    idempotency_key: 'b21-rev-0001',
    profile_id: profileId,
    profile_version: 1,
    process_code: 'PROC_UNBOUND',
    expected_mapping_revision: 0,
    mappings: [
      { raw_tag: '加热炉出口温度(℃)', field_code: 'UB_FURNACE_T', scale_factor: 1, offset_value: 0, source_unit: '℃', target_unit: '℃' },
      { raw_tag: 'TI-1001_塔顶压力(MPa)', field_code: 'UB_TOP_P', scale_factor: 1, offset_value: 0, source_unit: 'MPa', target_unit: 'MPa' },
    ],
  }, actor);
  assert.equal(rev.mapping_revision, 1);
  assert.equal(rev.mapping_count, 2);
  const pubAudit = audits.find(a => a.actionCode === 'SOURCE_MAPPING_REVISION_PUBLISHED');
  assert.ok(pubAudit);
  assert.equal(pubAudit.detail.topology_check_skipped, true);
  assert.deepEqual(pubAudit.detail.unbound_fields, ['UB_FURNACE_T', 'UB_TOP_P']);

  // 3. 单机任务上下文构建：正常产出六层包并显式标注“未入图、跳过拓扑/物料衡算校核”，不伪造 causal_topology
  const builder = new TaskContextBuilder();
  const taskDetail = {
    task: {
      id: 101,
      task_code: 'T-UNBOUND-01',
      task_name: '单机未入图参数分析',
      task_type: 'current_optimization',
      task_source: 'file_import',
      process_code: 'PROC_UNBOUND',
      linked_batch_code: null,
      plant_code: null,
      shift_code: null,
      operator_name: '单机专家',
      creator_name: '单机专家',
      creator_user_id: 1,
      confidentiality_level: 'normal',
      outbound_permission: false,
      task_status: 'draft',
      target_summary: '优化单机参数',
      constraint_summary: null,
      expert_note: null,
      review_status: null,
      feedback_status: null,
      created_at: '2026-12-26T00:00:00.000Z',
      updated_at: '2026-12-26T00:00:00.000Z',
    },
    raw_materials: [],
    raw_material_metrics: [],
    device_areas: [{ id: 1, task_id: 101, area_code: '历史导入', area_name: '历史导入', area_index: 0, constraint_summary: null, expert_note: null }],
    process_stages: [{ id: 1, task_id: 101, task_device_area_id: 1, stage_code: '未绑定测点', stage_name: '未绑定测点', stage_index: 0, stage_goal: null, stage_constraint: null, stage_note: null }],
    process_units: [{ id: 1, task_id: 101, task_process_stage_id: 1, unit_code: 'HIST_IMPORT', unit_name: '历史导入（未绑定测点）', unit_type: 'unit', unit_index: 0, is_key_unit: false, constraint_summary: null }],
    process_metric_values: [
      { id: 1, task_id: 101, task_process_stage_id: 1, task_process_unit_id: 1, field_code: 'UB_FURNACE_T', field_name: '加热炉出口温度', setpoint_value: 410, actual_value: 418, average_value: 416, max_value: 422, min_value: 410, fluctuation_value: 2.1, unit: '℃', is_external_send: true, expert_comment: null },
      { id: 2, task_id: 101, task_process_stage_id: 1, task_process_unit_id: 1, field_code: 'UB_TOP_P', field_name: '塔顶压力', setpoint_value: 0.30, actual_value: 0.32, average_value: 0.31, max_value: 0.34, min_value: 0.29, fluctuation_value: 0.01, unit: 'MPa', is_external_send: true, expert_comment: null },
      // 混入跨工艺字段时绝不作为本工艺未绑图参数接纳进 topology_check_summary
      { id: 3, task_id: 101, task_process_stage_id: 1, task_process_unit_id: 1, field_code: 'OTHER_PROC_T', field_name: '跨工艺温度', setpoint_value: null, actual_value: 200, average_value: null, max_value: null, min_value: null, fluctuation_value: null, unit: '℃', is_external_send: false, expert_comment: null },
    ],
    stage_result_values: [],
    product_result_values: [],
  };

  const ctx = builder.build(taskDetail, { omitBackgroundEvidence: true, database: db });
  assert.equal(ctx.causal_topology, undefined, '零图谱工艺绝不能伪造 causal_topology');
  assert.ok(ctx.topology_check_summary, '上下文必须显式携带 topology_check_summary');
  assert.equal(ctx.topology_check_summary.has_unbound_fields, true);
  assert.deepEqual(ctx.topology_check_summary.unbound_field_codes, ['UB_FURNACE_T', 'UB_TOP_P']);
  assert.deepEqual(ctx.topology_check_summary.skipped_checks, ['topology', 'material_balance']);
  assert.match(ctx.topology_check_summary.note, /未入图.*跳过拓扑\/物料衡算校核/);

  const l3Metrics = ctx.layer3_process_dynamic[0].stages[0].units[0].metrics;
  const mTemp = l3Metrics.find(m => m.field_code === 'UB_FURNACE_T');
  const mPress = l3Metrics.find(m => m.field_code === 'UB_TOP_P');
  const mCross = l3Metrics.find(m => m.field_code === 'OTHER_PROC_T');
  assert.equal(mTemp.graph_unbound, true);
  assert.equal(mTemp.topology_check_skipped, true);
  assert.match(mTemp.topology_check_note, /未入图.*跳过拓扑\/物料衡算校核/);
  assert.equal(mPress.graph_unbound, true);
  assert.equal(mPress.topology_check_skipped, true);
  assert.equal(mCross.graph_unbound, undefined, '跨工艺字段不得被标记为本工艺未入图普通参数');
  assert.ok(ctx.semantic_summary.some(s => s.includes('UB_FURNACE_T') && s.includes('跳过拓扑与物料衡算校核')));
});

test('OPT-03 安全边界：跨工艺字段归属（含绑定于其他工艺图谱的共享字段）在映射与发布环节均严格阻断', t => {
  const db = createTestDb(t);
  seedCoreFields(db);

  const mappingSvc = new AutomaticMappingDecisionService(db);
  const headers = ['时间', '其他工艺专用温度(℃)', 'PROC_B_TEMP', 'SHARED_BOUND_B'];
  const plan = mappingSvc.buildPlan({
    file_name: 'cross_proc.csv',
    process_code: 'PROC_A',
    adapter_kind: 'csv',
    layout: 'wide',
    header_row: 1,
    headers,
    columns: [
      { raw_tag: '其他工艺专用温度(℃)', source_unit: null, sample_values: [250] },
      { raw_tag: 'PROC_B_TEMP', source_unit: '℃', sample_values: [260] },
      { raw_tag: 'SHARED_BOUND_B', source_unit: 'MPa', sample_values: [0.4] },
    ],
  }, { operatorConfirmation: true });

  for (const decision of plan.decisions) {
    assert.equal(decision.disposition, 'BLOCKED', `跨工艺列 ${decision.raw_tag} 必须被严格阻断`);
    assert.equal(decision.reason.code, 'PROCESS_CONFLICT');
    assert.equal(decision.applied_mapping, null);
    assert.ok(decision.candidates.every(c => c.conflicts.some(x => x.code === 'PROCESS_CONFLICT')));
  }

  // 发布来源档案映射版本时跨工艺字段同样必须抛 SOURCE_MAPPING_FIELD_PROCESS_CONFLICT
  const profileSvc = new SourceProfileService(db, { write() {} });
  const actor = { userId: 1, operatorName: '管理员' };
  const crossProfileId = crypto.randomUUID();
  db.prepare(`INSERT INTO source_profiles
    (profile_id, version, process_code, source_system_code, source_system_name, file_name_regex, adapter_kind, layout, header_row, header_fingerprint_sha256, status, current_mapping_revision, revision)
    VALUES (?, 1, 'PROC_A', 'DCS_A', 'A工艺DCS', '^cross_.*\\.csv$', 'csv', 'wide', 1, ?, 'approved', 0, 1)`).run(
    crossProfileId,
    computeAutomaticMappingHeaderFingerprint(headers),
  );

  assert.throws(
    () => profileSvc.publishMappingRevision({
      idempotency_key: 'b21-cross-rev-01',
      profile_id: crossProfileId,
      profile_version: 1,
      process_code: 'PROC_A',
      expected_mapping_revision: 0,
      mappings: [
        { raw_tag: 'PROC_B_TEMP', field_code: 'PROC_B_TEMP', scale_factor: 1, offset_value: 0, source_unit: '℃', target_unit: '℃' },
      ],
    }, actor),
    err => err && err.errorCode === 'SOURCE_MAPPING_FIELD_PROCESS_CONFLICT',
  );

  assert.throws(
    () => profileSvc.publishMappingRevision({
      idempotency_key: 'b21-cross-rev-02',
      profile_id: crossProfileId,
      profile_version: 1,
      process_code: 'PROC_A',
      expected_mapping_revision: 0,
      mappings: [
        { raw_tag: 'SHARED_BOUND_B', field_code: 'SHARED_BOUND_B', scale_factor: 1, offset_value: 0, source_unit: 'MPa', target_unit: 'MPa' },
      ],
    }, actor),
    err => err && err.errorCode === 'SOURCE_MAPPING_FIELD_PROCESS_CONFLICT',
  );
});
