'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

// ── 进程级隔离桩：纯 node:test 运行，不依赖 Electron ABI ─────────────────────
let activeDb = null;
const registeredIpcHandlers = new Map();
const AUDIT_CHAIN_GENESIS = '0'.repeat(64);

function computeAuditEntryHash(prevHash, id, actionCode, targetType, targetId, targetUuid, operatorName, detailJson, createdAt) {
  const payload = [
    prevHash,
    String(id),
    actionCode,
    targetType,
    String(targetId ?? 0),
    targetUuid ?? '',
    operatorName,
    detailJson ?? '',
    createdAt,
  ].join('|');
  return crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
}

function appendChainedAuditRow(database, input) {
  const now = input.created_at || new Date().toISOString();
  const targetId = input.action_target_id ?? 0;
  const targetUuid = input.action_target_uuid ?? null;
  const detailJson = input.detail_json ?? null;
  const write = database.transaction(() => {
    const tail = database.prepare('SELECT id, entry_hash FROM audit_logs ORDER BY id DESC LIMIT 1').get();
    const prevHash = tail?.entry_hash ?? AUDIT_CHAIN_GENESIS;
    const ins = database.prepare(`
      INSERT INTO audit_logs
        (action_code, action_target_type, action_target_id, action_target_uuid,
         operator_name, detail_json, created_at, prev_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(input.action_code, input.action_target_type, targetId, targetUuid, input.operator_name, detailJson, now, prevHash);
    const newId = Number(ins.lastInsertRowid);
    const entryHash = computeAuditEntryHash(prevHash, newId, input.action_code, input.action_target_type, targetId, targetUuid, input.operator_name, detailJson, now);
    database.prepare('UPDATE audit_logs SET entry_hash = ? WHERE id = ?').run(entryHash, newId);
    return { id: newId, entry_hash: entryHash, prev_hash: prevHash };
  });
  return write();
}

const stubModule = (modulePath, exports) => {
  const id = require.resolve(modulePath);
  require.cache[id] = { id, filename: id, loaded: true, exports };
};

// Stub electron（使用 require.resolve('electron')），使 audit.ts / source-profile.ts 的 ipcMain.handle 在 node:test 中真实可调用
const electronExports = {
  app: {
    isPackaged: false,
    getPath: () => os.tmpdir(),
  },
  ipcMain: {
    handle: (channel, fn) => {
      registeredIpcHandlers.set(channel, fn);
    },
    removeHandler: (channel) => {
      registeredIpcHandlers.delete(channel);
    },
  },
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showSaveDialog: async () => ({ canceled: true }),
  },
  BrowserWindow: class {},
};
stubModule('electron', electronExports);
require.cache['electron'] = {
  id: 'electron',
  filename: 'electron',
  loaded: true,
  exports: electronExports,
};

stubModule('../dist/main/logger', {
  makeLogger: () => ({ info() {}, debug() {}, warn() {}, error() {} }),
});
stubModule('../dist/main/database', {
  getDatabase: () => {
    if (!activeDb) throw new Error('测试数据库尚未初始化');
    return activeDb;
  },
  getArchiveDatabase: () => {
    if (!activeDb) throw new Error('测试数据库尚未初始化');
    return activeDb;
  },
  AUDIT_CHAIN_GENESIS,
  computeAuditEntryHash,
  appendChainedAuditRow,
  latestAuditArchiveAnchor: () => null,
});
stubModule('../dist/main/sandbox-mode', {
  isSandboxActive: () => false,
  getRealUserDataDir: () => os.tmpdir(),
  getSandboxDir: () => os.tmpdir(),
  getSharedUiPreference: () => null,
});

const {
  computeAutoLayoutPlan,
  autoGenerateGraphFromLedger,
  DEFAULT_LOCAL_DRAFT_OUTBOUND_STATUS,
  DEFAULT_LOCAL_DRAFT_OUTBOUND_LABEL,
  UNGROUPED_AREA_LABEL,
} = require('../dist/services/graph-auto-layout-service');
const {
  inspectOutboundPolicyCoverage,
  listQuickClassifiableUnclassifiedIssues,
  quickClassifyUnclassifiedFieldsToB,
} = require('../dist/services/outbound/outbound-policy-coverage');
const {
  requestOutboundPreviewApproval,
  setOutboundPreviewWindowProvider,
  resolveOutboundPreviewApproval,
} = require('../dist/main/outbound-preview-approval');
const { TagListService, TagListError } = require('../dist/services/tag-list-service');
const { auditRepository } = require('../dist/repositories/audit-repository');
const { capabilityManager, isStepUpRequired, ALWAYS_STEP_UP_OPS } = require('../dist/main/ipc-capabilities');
const { createIpcContext, setCurrentUser, setMainWindow, setIsAuthenticated } = require('../dist/main/ipc-context');
const { registerAuditHandlers } = require('../dist/main/ipc/audit');
const { registerSourceProfileHandlers } = require('../dist/main/ipc/source-profile');

function createTestDb(t) {
  const db = new DatabaseSync(':memory:');
  activeDb = db;
  t.after(() => {
    try { db.close(); } catch { /* ignore */ }
    if (activeDb === db) activeDb = null;
    setCurrentUser(null);
    capabilityManager.clearAll();
  });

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
    CREATE TABLE process_defs (
      process_code TEXT PRIMARY KEY,
      process_name TEXT NOT NULL,
      industry TEXT DEFAULT 'custom',
      description TEXT,
      is_builtin INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE field_dictionary (
      field_code TEXT PRIMARY KEY,
      field_name TEXT NOT NULL,
      unit TEXT,
      data_type TEXT NOT NULL DEFAULT 'number',
      field_category TEXT DEFAULT 'process',
      standard_field_type TEXT,
      sensitivity_level TEXT NOT NULL DEFAULT 'medium',
      masking_required INTEGER NOT NULL DEFAULT 0,
      safe_range_min REAL,
      safe_range_max REAL,
      constraint_type TEXT NOT NULL DEFAULT 'soft',
      description TEXT,
      is_steady_key INTEGER NOT NULL DEFAULT 0,
      lag_minutes INTEGER NOT NULL DEFAULT 0,
      precision_abs REAL,
      test_method TEXT,
      repeatability_r REAL,
      repeatability_note TEXT,
      aliases_json TEXT,
      monotonic_json TEXT,
      fluid TEXT,
      phase_hint TEXT,
      is_computed INTEGER NOT NULL DEFAULT 0,
      compute_expr TEXT,
      process_code TEXT,
      variable_type TEXT,
      variable_role TEXT,
      is_manipulable INTEGER NOT NULL DEFAULT 0,
      can_ml_input INTEGER NOT NULL DEFAULT 1,
      can_econ_input INTEGER NOT NULL DEFAULT 0,
      normal_range_min REAL,
      normal_range_max REAL,
      max_step_change REAL,
      semantic_id TEXT,
      quantity_kind TEXT,
      canonical_unit TEXT,
      value_semantics TEXT,
      instrument_role TEXT,
      decision_role TEXT,
      sampling_period_s REAL,
      installation_position TEXT,
      instrument_range_min REAL,
      instrument_range_max REAL,
      calibration_valid_from TEXT,
      calibration_valid_until TEXT,
      measurement_status TEXT,
      mapping_status TEXT,
      mapping_confidence REAL,
      metadata_version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE cp_graph_nodes (
      node_id TEXT PRIMARY KEY,
      node_type TEXT NOT NULL DEFAULT 'unit',
      display_name TEXT NOT NULL,
      node_code TEXT,
      parent_area_code TEXT,
      parent_stage_code TEXT,
      x REAL NOT NULL DEFAULT 0,
      y REAL NOT NULL DEFAULT 0,
      z REAL NOT NULL DEFAULT 0,
      physical_constraints_json TEXT,
      unit TEXT,
      linked_field_code TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      health_baseline_at TEXT,
      cumulative_throughput REAL,
      equipment_class TEXT,
      class_attrs_json TEXT,
      process_code TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE cp_graph_edges (
      edge_id TEXT PRIMARY KEY,
      from_node TEXT NOT NULL,
      to_node TEXT NOT NULL,
      edge_type TEXT NOT NULL DEFAULT 'material',
      medium TEXT,
      design_pressure REAL,
      design_temperature REAL,
      flow_quantity REAL,
      flow_unit TEXT,
      design_params_json TEXT,
      is_feedback_loop INTEGER NOT NULL DEFAULT 0,
      from_port TEXT,
      to_port TEXT,
      linked_flow_field_code TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE cp_graph_node_metrics (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      node_id TEXT NOT NULL,
      field_code TEXT NOT NULL UNIQUE,
      sort_order INTEGER NOT NULL DEFAULT 0,
      is_external_send INTEGER NOT NULL DEFAULT 1,
      calibration_date TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE field_classification (
      field_code TEXT PRIMARY KEY,
      field_category TEXT NOT NULL DEFAULT 'process',
      classification TEXT NOT NULL,
      restore_whitelist INTEGER NOT NULL DEFAULT 0,
      external_send_allowed INTEGER NOT NULL DEFAULT 0,
      notes TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE analysis_tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_code TEXT NOT NULL UNIQUE,
      task_name TEXT NOT NULL,
      task_type TEXT NOT NULL DEFAULT 'current_optimization',
      task_source TEXT NOT NULL DEFAULT 'manual',
      task_status TEXT NOT NULL DEFAULT 'ready_for_review',
      confidentiality_level TEXT NOT NULL DEFAULT 'normal',
      creator_name TEXT NOT NULL DEFAULT 'admin',
      creator_user_id INTEGER,
      responsible_user_id INTEGER,
      executor_user_id INTEGER,
      owner_user_id INTEGER,
      process_code TEXT,
      plant_code TEXT,
      target_summary TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE task_field_mappings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      target_field_category TEXT NOT NULL,
      original_field_code TEXT NOT NULL,
      original_field_name TEXT NOT NULL,
      original_value TEXT,
      desensitized_value TEXT NOT NULL,
      strategy_type TEXT NOT NULL,
      strategy_params_json TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE task_process_metric_values (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      field_code TEXT NOT NULL,
      field_name TEXT NOT NULL,
      actual_value REAL,
      current_value REAL,
      unit TEXT,
      is_external_send INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action_code TEXT NOT NULL,
      action_target_type TEXT NOT NULL,
      action_target_id INTEGER,
      action_target_uuid TEXT,
      operator_name TEXT NOT NULL,
      detail_json TEXT,
      prev_hash TEXT,
      entry_hash TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE archived_audit_logs (
      id INTEGER PRIMARY KEY,
      action_code TEXT NOT NULL,
      action_target_type TEXT NOT NULL,
      action_target_id INTEGER,
      action_target_uuid TEXT,
      operator_name TEXT NOT NULL,
      detail_json TEXT,
      prev_hash TEXT,
      entry_hash TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE configuration_change_sets (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      status TEXT NOT NULL,
      requires_four_eyes INTEGER NOT NULL DEFAULT 0,
      impact_preview_json TEXT,
      configuration_version TEXT,
      requested_by TEXT,
      applied_by TEXT,
      applied_at TEXT,
      review_note TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE configuration_change_items (
      id TEXT PRIMARY KEY,
      change_set_id TEXT NOT NULL,
      configuration_domain TEXT NOT NULL,
      target_key TEXT NOT NULL,
      before_json TEXT,
      after_json TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE industrial_limits (
      param_code TEXT PRIMARY KEY,
      param_name TEXT NOT NULL,
      min_value REAL NOT NULL,
      max_value REAL NOT NULL,
      unit TEXT,
      enabled INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE constraint_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      target_scope_code TEXT,
      lower_bound REAL,
      upper_bound REAL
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
      default_timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
      quality_code_json TEXT NOT NULL DEFAULT '{}',
      unit_convention_json TEXT NOT NULL DEFAULT '{}',
      applicable_scope TEXT,
      status TEXT NOT NULL DEFAULT 'draft',
      current_mapping_revision INTEGER NOT NULL DEFAULT 0,
      created_by_user_id INTEGER NOT NULL DEFAULT 1,
      created_by_name TEXT NOT NULL DEFAULT 'admin',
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
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (profile_id, version)
    );
    CREATE TABLE source_profile_mapping_revisions (
      profile_id TEXT NOT NULL,
      profile_version INTEGER NOT NULL,
      mapping_revision INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'approved',
      change_summary TEXT,
      approval_reason TEXT,
      impact_scope_sha256 TEXT,
      created_by_user_id INTEGER,
      created_by_name TEXT,
      approved_by_user_id INTEGER,
      approved_by_name TEXT,
      approved_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (profile_id, profile_version, mapping_revision)
    );
    CREATE TABLE source_profile_mappings (
      profile_id TEXT NOT NULL,
      profile_version INTEGER NOT NULL,
      mapping_revision INTEGER NOT NULL,
      process_code TEXT,
      raw_tag TEXT NOT NULL,
      raw_tag_normalized TEXT NOT NULL,
      field_code TEXT NOT NULL,
      scale_factor REAL NOT NULL DEFAULT 1,
      offset_value REAL NOT NULL DEFAULT 0,
      source_unit TEXT,
      target_unit TEXT,
      legacy_mapping_id INTEGER,
      authority_rank INTEGER NOT NULL DEFAULT 1000,
      substitution_order INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (profile_id, profile_version, mapping_revision, raw_tag_normalized)
    );
    CREATE TABLE app_settings (
      setting_key TEXT PRIMARY KEY,
      setting_value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE unit_defs (
      unit_code TEXT PRIMARY KEY,
      unit_name TEXT NOT NULL,
      dimension TEXT,
      si_factor REAL DEFAULT 1,
      si_offset REAL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL
    );
  `);
  return db;
}

function setupIpc(adminUserId = 1) {
  registeredIpcHandlers.clear();
  const ctx = createIpcContext();
  setMainWindow({ id: 101, webContents: { id: 101 } });
  setIsAuthenticated(true);
  capabilityManager.bindActorUserIdResolver(() => {
    try { return ctx.currentUser().id; } catch { return null; }
  });
  registerAuditHandlers(ctx);
  registerSourceProfileHandlers(ctx);
  setCurrentUser({ id: adminUserId, username: 'admin', display_name: '系统管理员', role: 'admin' });
  return {
    ctx,
    event: { sender: { id: 101 } },
    invoke: (channel, ...args) => {
      const handler = registeredIpcHandlers.get(channel);
      assert.ok(handler, `IPC handler ${channel} 未注册`);
      return handler({ sender: { id: 101 } }, ...args);
    },
  };
}

// ═════════════════════════════════════════════════════════════════════════════
// 1. OPT-12：新建字段与自动生图默认安全口径（本机草稿·待分类、绝不默认允许外发、缺分区标未分组）
// ═════════════════════════════════════════════════════════════════════════════

test('OPT-12：自动生图与新建字段默认标「本机草稿 · 待分类」，缺分区标「未分组」，不推角色，且默认被外发覆盖门拦截', (t) => {
  const db = createTestDb(t);

  // 1a. 显式禁止推断边时，无流程上游绝不生成有向边
  const noEdgePlan = computeAutoLayoutPlan([
    { field_code: 'BOOT_F1', field_name: '进料流量', unit: 't/h', equipment_tag: 'SRC-01', node_type: 'source' },
    { field_code: 'BOOT_T1', field_name: '反应温度', unit: '℃', equipment_tag: 'RX-01', node_type: 'reactor' },
  ], { inferEdgesWhenMissingTopology: false });
  assert.equal(noEdgePlan.edges.length, 0, '无流程拓扑关系且关闭推断时绝不生成有向边');
  assert.ok(noEdgePlan.nodes.every(n => n.parent_area_code === UNGROUPED_AREA_LABEL), '缺分区时计划节点必须标「未分组」');
  assert.ok(noEdgePlan.nodes.every(n => n.draft_status === DEFAULT_LOCAL_DRAFT_OUTBOUND_STATUS && n.draft_status_label === DEFAULT_LOCAL_DRAFT_OUTBOUND_LABEL));

  // 1b. 自动生图落库验证
  const gen = autoGenerateGraphFromLedger({
    process_code: 'OPT12_PROC',
    process_name: 'OPT12测试工艺',
    mode: 'new_process',
    items: [
      { field_code: 'OPT12_TEMP', field_name: '反应器温度', unit: '℃', equipment_tag: 'R-101', node_type: 'reactor' },
      { field_code: 'OPT12_FLOW', field_name: '进料流量', unit: 't/h', equipment_tag: 'F-101', node_type: 'source', parent_area_code: '进料区' },
    ],
    operator_name: '测试工程师',
  });

  assert.equal(gen.default_outbound_status, 'LOCAL_DRAFT_UNCLASSIFIED');
  assert.equal(gen.default_outbound_label, '本机草稿 · 待分类');
  assert.deepEqual(gen.unclassified_field_codes.sort(), ['OPT12_FLOW', 'OPT12_TEMP']);

  // 节点分区：未填分区的 R-101 诚实标「未分组」，已填分区的 F-101 保留「进料区」
  const nodes = db.prepare('SELECT node_code, parent_area_code FROM cp_graph_nodes WHERE process_code = ?').all('OPT12_PROC');
  const areaByCode = new Map(nodes.map(n => [n.node_code, n.parent_area_code]));
  assert.equal(areaByCode.get('R-101'), '未分组');
  assert.equal(areaByCode.get('F-101'), '进料区');

  // 字段字典：不按单位（℃ / t/h）强推 variable_role 或 is_manipulable
  const fields = db.prepare('SELECT field_code, variable_role, is_manipulable FROM field_dictionary WHERE process_code = ?').all('OPT12_PROC');
  assert.equal(fields.length, 2);
  for (const f of fields) {
    assert.equal(f.variable_role, null, `字段 ${f.field_code} 不得按单位强推 variable_role`);
    assert.equal(f.is_manipulable, 0, `字段 ${f.field_code} 不得默认标记为可操纵变量`);
  }

  // 字段分级表：绝不自动写入允许外发记录
  const clsRows = db.prepare('SELECT * FROM field_classification WHERE field_code IN (?, ?)').all('OPT12_TEMP', 'OPT12_FLOW');
  assert.equal(clsRows.length, 0, '新建字段绝不默认写入允许外发的 field_classification');

  // 构造任务并检验外发策略覆盖：两个新建字段即使已做脱敏映射，因未分级仍被 inspectOutboundPolicyCoverage 严格拦截
  const taskId = Number(db.prepare(`INSERT INTO analysis_tasks (task_code, task_name, process_code, owner_user_id) VALUES ('T-OPT12-1', '测试任务', 'OPT12_PROC', 1)`).run().lastInsertRowid);
  db.prepare(`INSERT INTO task_field_mappings (task_id, target_field_category, original_field_code, original_field_name, original_value, desensitized_value, strategy_type)
    VALUES (?, 'metric', 'OPT12_TEMP', '反应器温度', '380', 'F_OPT12TEMP0000000001', 'FIELD_ALIAS')`).run(taskId);
  db.prepare(`INSERT INTO task_field_mappings (task_id, target_field_category, original_field_code, original_field_name, original_value, desensitized_value, strategy_type)
    VALUES (?, 'metric', 'OPT12_TEMP', '反应器温度', '380', '0.42', 'P2_AFFINE')`).run(taskId);

  const issues = inspectOutboundPolicyCoverage(taskId, JSON.stringify({ metrics: [{ field_code: 'F_OPT12TEMP0000000001', value: 0.42 }] }));
  assert.equal(issues.length, 1);
  assert.equal(issues[0].field_code, 'OPT12_TEMP');
  assert.equal(issues[0].issue_kind, 'UNCLASSIFIED');
  assert.match(issues[0].reason, /本机草稿 · 待分类/);
});

// ═════════════════════════════════════════════════════════════════════════════
// 2. OPT-12：无二次验密 Capability Token / 非管理员 / 错令牌 / C 类降级企图均被服务端硬拒
// ═════════════════════════════════════════════════════════════════════════════

test('OPT-12：field:quickClassifyOutboundB 强制要求管理员 + 一次性二次验密 Capability Token 且拒绝降级 C 类字段', async (t) => {
  const db = createTestDb(t);
  const { invoke } = setupIpc(1);

  assert.equal(ALWAYS_STEP_UP_OPS.has('field:quickClassifyOutboundB'), true, '必须纳入 ALWAYS_STEP_UP_OPS 保留集');
  assert.equal(isStepUpRequired('field:quickClassifyOutboundB'), true, '单机档下也必须强制二次验密');

  db.prepare(`INSERT INTO field_dictionary (field_code, field_name, unit, process_code) VALUES ('NEW_F1', '新测点1', '℃', 'P1')`).run();
  db.prepare(`INSERT INTO field_dictionary (field_code, field_name, unit, process_code) VALUES ('SECRET_C1', '配方比例', '%', 'P1')`).run();
  db.prepare(`INSERT INTO field_classification (field_code, field_category, classification, restore_whitelist, external_send_allowed, enabled)
    VALUES ('SECRET_C1', 'raw_material', 'C', 0, 0, 1)`).run();

  // 2a. 无 token 调用被服务端拒绝并记审计
  const noTok = await invoke('field:quickClassifyOutboundB', { field_codes: ['NEW_F1'] }, '');
  assert.equal(noTok.ok, false);
  assert.equal(noTok.errorCode, 'CAPABILITY_REQUIRED');
  assert.equal(db.prepare('SELECT * FROM field_classification WHERE field_code = ?').get('NEW_F1'), undefined);
  const rejAudit = db.prepare("SELECT * FROM audit_logs WHERE action_code = 'capability_rejected'").all();
  assert.ok(rejAudit.length >= 1, '无令牌拒绝必须留存审计记录');

  // 2b. 伪造 token 被服务端拒绝
  const fakeTok = await invoke('field:quickClassifyOutboundB', { field_codes: ['NEW_F1'] }, 'forged-token-000');
  assert.equal(fakeTok.ok, false);
  assert.equal(fakeTok.errorCode, 'CAPABILITY_REQUIRED');

  // 2c. 非管理员（operator）即便尝试调用也直接被 requireAdmin 拒绝
  setCurrentUser({ id: 2, username: 'op1', display_name: '操作员', role: 'operator' });
  const opDenied = await invoke('field:quickClassifyOutboundB', { field_codes: ['NEW_F1'] }, 'any');
  assert.equal(opDenied.ok, false);
  assert.equal(opDenied.errorCode, 'UNAUTHORIZED');

  // 2d. 跨用户签发的 token 被拒绝（CAPABILITY_ACTOR_MISMATCH）
  setCurrentUser({ id: 1, username: 'admin', display_name: '系统管理员', role: 'admin' });
  const otherUserTok = capabilityManager.issue('field:quickClassifyOutboundB', 999);
  const mismatch = await invoke('field:quickClassifyOutboundB', { field_codes: ['NEW_F1'] }, otherUserTok);
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.errorCode, 'CAPABILITY_ACTOR_MISMATCH');

  // 2e. 企图通过一键设 B 类将 C 类核心机密字段降级放行 → 服务端硬拒，C 类保持 external_send_allowed=0
  const validTok = capabilityManager.issue('field:quickClassifyOutboundB', 1);
  const downgradeDenied = await invoke('field:quickClassifyOutboundB', { field_codes: ['NEW_F1', 'SECRET_C1'] }, validTok);
  assert.equal(downgradeDenied.ok, false);
  assert.match(downgradeDenied.errorMsg, /C 类|禁止外发/);
  const secretRow = db.prepare('SELECT classification, external_send_allowed FROM field_classification WHERE field_code = ?').get('SECRET_C1');
  assert.equal(secretRow.classification, 'C');
  assert.equal(secretRow.external_send_allowed, 0);
  // 事务原子性：因包含非法 C 类字段回滚，NEW_F1 也不应半写入
  assert.equal(db.prepare('SELECT * FROM field_classification WHERE field_code = ?').get('NEW_F1'), undefined);
});

// ═════════════════════════════════════════════════════════════════════════════
// 3. OPT-12：合法二次验密就地批量设 B 类 → 刷新挂起预览 + 通过覆盖率检查 + 链式审计 + 防重放
// ═════════════════════════════════════════════════════════════════════════════

test('OPT-12：经合法二次验密就地批量设 B 类后，覆盖率通过、挂起预览自动刷新、链式审计通过且令牌一次性防重放', async (t) => {
  const db = createTestDb(t);
  const { invoke } = setupIpc(1);

  const taskId = Number(db.prepare(`INSERT INTO analysis_tasks (task_code, task_name, process_code, owner_user_id) VALUES ('T-OPT12-2', '就地分级闭环任务', 'P2', 1)`).run().lastInsertRowid);
  db.prepare(`INSERT INTO field_dictionary (field_code, field_name, unit, field_category, process_code) VALUES ('NEW_T1', '塔顶温度', '℃', 'process', 'P2')`).run();
  db.prepare(`INSERT INTO field_dictionary (field_code, field_name, unit, field_category, process_code) VALUES ('NEW_P1', '塔顶压力', 'MPa', 'process', 'P2')`).run();
  // 为两个新建字段准备脱敏别名和 P2_AFFINE 映射（模拟管线已脱敏但尚未登记 A/B/C 分级）
  db.prepare(`INSERT INTO task_field_mappings (task_id, target_field_category, original_field_code, original_field_name, original_value, desensitized_value, strategy_type)
    VALUES (?, 'metric', 'NEW_T1', '塔顶温度', '180.5', 'F_NEWT1000000000000001', 'FIELD_ALIAS'),
           (?, 'metric', 'NEW_T1', '塔顶温度', '180.5', '0.51', 'P2_AFFINE'),
           (?, 'metric', 'NEW_P1', '塔顶压力', '1.25', 'F_NEWP1000000000000002', 'FIELD_ALIAS'),
           (?, 'metric', 'NEW_P1', '塔顶压力', '1.25', '0.63', 'P2_AFFINE')`).run(taskId, taskId, taskId, taskId);

  const outboundBody = JSON.stringify({
    metrics: [
      { field_code: 'F_NEWT1000000000000001', value: 0.51 },
      { field_code: 'F_NEWP1000000000000002', value: 0.63 },
    ],
  });

  // 初始覆盖率检查必须拦截两个未分级字段
  const initialIssues = inspectOutboundPolicyCoverage(taskId, outboundBody);
  assert.equal(initialIssues.length, 2);
  const quickTargets = listQuickClassifiableUnclassifiedIssues(initialIssues);
  assert.deepEqual(quickTargets.map(x => x.field_code).sort(), ['NEW_P1', 'NEW_T1']);

  // 拦截挂起预览事件，拿到主进程派发的 preview_id
  let sentPreviewRequest = null;
  setOutboundPreviewWindowProvider(() => ({
    isDestroyed: () => false,
    isMinimized: () => false,
    restore() {},
    show() {},
    focus() {},
    webContents: {
      isDestroyed: () => false,
      send: (_channel, payload) => { sentPreviewRequest = payload; },
    },
  }));

  let policyVer = 'semantic-sha256:v1:outbound.policy:' + '0'.repeat(64);
  const reqHash = 'semantic-sha256:v1:outbound.request:' + 'a'.repeat(64);
  const approvalPromise = requestOutboundPreviewApproval({
    task_id: taskId,
    call_stage: 'final_solution',
    request_id: 'req-b22-1',
    policy_version: policyVer,
    content_sha256: 'b'.repeat(64),
    request_sha256: reqHash,
    destination_url: 'https://cloud.example/v1',
    header_summary: [],
    local_context_json: '{}',
    outbound_body: outboundBody,
    identity_mappings: [],
    field_mappings: [],
    new_identity_mapping_indexes: [],
    new_field_mapping_indexes: [],
    binding_reason: 'initial',
    previously_confirmed: false,
    can_send: false,
    coverage_issues: initialIssues,
  }, {
    onRefresh: () => {
      policyVer = 'semantic-sha256:v1:outbound.policy:' + 'f'.repeat(64);
      const nextIssues = inspectOutboundPolicyCoverage(taskId, outboundBody);
      return {
        policy_version: policyVer,
        can_send: nextIssues.length === 0,
        coverage_issues: nextIssues,
      };
    },
  });

  assert.ok(sentPreviewRequest && sentPreviewRequest.preview_id, '应发出外发预览请求');
  t.after(() => {
    try { resolveOutboundPreviewApproval(sentPreviewRequest.preview_id, taskId, null); } catch { /* ignore */ }
  });
  assert.equal(sentPreviewRequest.can_send, false);
  // 刷新前强制 resolve 批准必须被拒绝（canSend === false）
  assert.equal(resolveOutboundPreviewApproval(sentPreviewRequest.preview_id, taskId, reqHash), false);

  // 经二次验密获取一次性 Capability Token，调用就地批量设 B 类 IPC
  const token = capabilityManager.issue('field:quickClassifyOutboundB', 1);
  const res = await invoke('field:quickClassifyOutboundB', {
    task_id: taskId,
    preview_id: sentPreviewRequest.preview_id,
    field_codes: ['NEW_T1', 'NEW_P1'],
  }, token);

  assert.equal(res.ok, true, `预期成功，实得：${JSON.stringify(res)}`);
  assert.equal(res.data.updated_count, 2);
  assert.deepEqual(res.data.updated_field_codes.sort(), ['NEW_P1', 'NEW_T1']);
  assert.equal(res.data.preview_refreshed, true, '必须自动刷新挂起的外发预览状态');
  assert.equal(res.data.can_send, true, '刷新后 can_send 必须解锁为 true');
  assert.deepEqual(res.data.coverage_issues, [], '刷新后覆盖率阻断项必须清零');
  assert.equal(res.data.policy_version, 'semantic-sha256:v1:outbound.policy:' + 'f'.repeat(64));

  // 校验字段分级已正确落库为 B 类脱敏外发（restore_whitelist=0, external_send_allowed=1）
  for (const fc of ['NEW_T1', 'NEW_P1']) {
    const row = db.prepare('SELECT classification, restore_whitelist, external_send_allowed, enabled FROM field_classification WHERE field_code = ?').get(fc);
    assert.equal(row.classification, 'B');
    assert.equal(row.restore_whitelist, 0);
    assert.equal(row.external_send_allowed, 1);
    assert.equal(row.enabled, 1);
  }

  // 校验再次执行 inspectOutboundPolicyCoverage 通过
  assert.deepEqual(inspectOutboundPolicyCoverage(taskId, outboundBody), []);

  // 校验链式审计日志写入且哈希链完整
  const auditRows = db.prepare("SELECT * FROM audit_logs WHERE action_code = 'FIELD_CLASSIFICATION_QUICK_SET_B'").all();
  assert.equal(auditRows.length, 1);
  assert.ok(auditRows[0].entry_hash && auditRows[0].entry_hash.length > 0, '必须写入链式哈希');
  assert.equal(auditRepository.verifyChain().ok, true, '审计哈希链必须完整有效');

  // 校验变更集快照留痕
  const changeItems = db.prepare("SELECT target_key FROM configuration_change_items WHERE configuration_domain = 'FIELD_CLASSIFICATION'").all();
  assert.equal(changeItems.length, 2);
  const changeSets = db.prepare("SELECT status FROM configuration_change_sets").all();
  assert.equal(changeSets.length, 2);
  assert.ok(changeSets.every(cs => cs.status === 'APPLIED'));

  // 校验同一 token 不可重放
  const replay = await invoke('field:quickClassifyOutboundB', {
    task_id: taskId,
    field_codes: ['NEW_T1'],
  }, token);
  assert.equal(replay.ok, false);
  assert.equal(replay.errorCode, 'CAPABILITY_REQUIRED');

  // 校验刷新后挂起预览允许被正常确认放行
  assert.equal(resolveOutboundPreviewApproval(sentPreviewRequest.preview_id, taskId, reqHash), true);
  assert.equal(await approvalPromise, reqHash);

  // 校验原值泄漏阻断项绝不被 listQuickClassifiableUnclassifiedIssues 误判为可一键设 B 类
  db.prepare(`INSERT INTO task_process_metric_values (task_id, field_code, field_name, actual_value, current_value, unit)
    VALUES (?, 'NEW_T1', '塔顶温度', 180.52, 180.52, '℃')`).run(taskId);
  const leakIssues = inspectOutboundPolicyCoverage(taskId, 'leak body 180.52 raw');
  assert.ok(leakIssues.some(it => it.issue_kind === 'RAW_VALUE_LEAK'));
  assert.deepEqual(listQuickClassifiableUnclassifiedIssues(leakIssues), [], '原值泄漏绝不能被归为可一键设 B 类');
});

// ═════════════════════════════════════════════════════════════════════════════
// 4. OPT-13：空工艺点表建立字典草稿（结构化预览 → 人工确认落库 → 默认不可外发 → 零有向边）
// ═════════════════════════════════════════════════════════════════════════════

test('OPT-13：空工艺点表建字典草稿先生成结构化预览，确认后落库至目标工艺且默认不可直接外发、零有向边、严守编码唯一', async (t) => {
  const db = createTestDb(t);
  const { invoke } = setupIpc(1);

  // 预置另一个工艺 PROC_OTHER 及共享字段，验证跨工艺撞码自动命名空间化且绝不篡改他工艺
  db.prepare(`INSERT INTO process_defs (process_code, process_name, is_builtin) VALUES ('PROC_OTHER', '其他工艺', 0)`).run();
  db.prepare(`INSERT INTO field_dictionary (field_code, field_name, unit, process_code) VALUES ('TI_1001', '他工艺温度', '℃', 'PROC_OTHER')`).run();

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-b22-taglist-'));
  t.after(() => { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ } });
  const csvPath = path.join(tmpDir, 'plant_tags.csv');
  fs.writeFileSync(csvPath, [
    '位号,描述,单位',
    'TI_1001,加热炉出口温度,℃',
    'PI_1002,塔顶压力,MPa',
    'FI_1003,回流流量,t/h',
    'PI_1002,重复的塔顶压力,MPa',
  ].join('\r\n'), 'utf8');

  const tagSvc = new TagListService(db);

  // 4a. 目标空工艺 PROC_EMPTY 尚无字段时，既有 preview 仍抛 TAG_LIST_NO_FIELDS（前端据此自动切换草稿分支）
  await assert.rejects(
    () => tagSvc.preview(csvPath, 'PROC_EMPTY'),
    err => err instanceof TagListError && err.errorCode === 'TAG_LIST_NO_FIELDS',
  );

  // 4b. 调用 tagList:previewDraft IPC 生成结构化预览（不写库）
  const previewRes = await invoke('tagList:previewDraft', {
    file_path: csvPath,
    process_code: 'PROC_EMPTY',
  });
  assert.equal(previewRes.ok, true, `预览应成功：${JSON.stringify(previewRes)}`);
  const pv = previewRes.data;
  assert.equal(pv.mode, 'BOOTSTRAP_DICT_DRAFT');
  assert.equal(pv.existing_field_count, 0);
  assert.equal(pv.will_create_directed_edges, false);
  assert.equal(pv.default_outbound_status, 'LOCAL_DRAFT_UNCLASSIFIED');
  assert.equal(pv.default_outbound_label, '本机草稿 · 待分类');
  assert.equal(pv.summary.total, 4);
  assert.equal(pv.summary.ready, 3);
  assert.equal(pv.summary.namespaced, 1);
  assert.equal(pv.summary.duplicate_in_file, 1);

  const rowClash = pv.rows.find(r => r.tag === 'TI_1001');
  assert.equal(rowClash.status, 'READY');
  assert.equal(rowClash.namespaced, true);
  assert.equal(rowClash.proposed_field_code, 'PROC_EMPTY__TI_1001', '跨工艺同名必须自动命名空间化');
  assert.equal(rowClash.field_name, '加热炉出口温度');
  assert.equal(rowClash.unit, '℃');
  assert.equal(rowClash.outbound_status_label, '本机草稿 · 待分类');
  assert.equal(rowClash.area_label, '未分组');

  const rowDup = pv.rows.find(r => r.field_name === '重复的塔顶压力');
  assert.equal(rowDup.status, 'DUPLICATE_IN_FILE');

  // 预览阶段零写库断言
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM field_dictionary WHERE process_code = ?').get('PROC_EMPTY').n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cp_graph_edges').get().n, 0);

  // 4c. 无令牌调用 tagList:commitDraft 被服务端拒绝
  const noTokCommit = await invoke('tagList:commitDraft', {
    file_path: csvPath,
    process_code: 'PROC_EMPTY',
    process_name: '空工艺试点装置',
  }, '');
  assert.equal(noTokCommit.ok, false);
  assert.equal(noTokCommit.errorCode, 'CAPABILITY_REQUIRED');

  // 4d. 人工确认落库（测试勾选前两行，排除 FI_1003 验证人工筛选生效）
  const selectedRows = pv.rows.filter(r => r.status === 'READY' && r.tag !== 'FI_1003').map(r => r.row);
  const importTok = capabilityManager.issue('historian.import', 1);
  const commitRes = await invoke('tagList:commitDraft', {
    file_path: csvPath,
    process_code: 'PROC_EMPTY',
    process_name: '空工艺试点装置',
    selected_rows: selectedRows,
    publish_tag_mappings: false,
  }, importTok);

  assert.equal(commitRes.ok, true, `草稿确认落库应成功：${JSON.stringify(commitRes)}`);
  assert.equal(commitRes.data.process_code, 'PROC_EMPTY');
  assert.equal(commitRes.data.created_fields, 2);
  assert.deepEqual(commitRes.data.created_field_codes.sort(), ['PI_1002', 'PROC_EMPTY__TI_1001']);
  assert.equal(commitRes.data.created_edges, 0);
  assert.equal(commitRes.data.default_outbound_status, 'LOCAL_DRAFT_UNCLASSIFIED');

  // 验证落库作用域、全局唯一与他工艺无损
  const createdFields = db.prepare('SELECT field_code, field_name, unit, process_code, variable_role, is_manipulable FROM field_dictionary WHERE process_code = ? ORDER BY field_code').all('PROC_EMPTY');
  assert.equal(createdFields.length, 2);
  assert.equal(createdFields[0].field_code, 'PI_1002');
  assert.equal(createdFields[0].unit, 'MPa');
  assert.equal(createdFields[0].variable_role, null);
  assert.equal(createdFields[0].is_manipulable, 0);
  assert.equal(createdFields[1].field_code, 'PROC_EMPTY__TI_1001');
  assert.equal(createdFields[1].unit, '℃');

  const otherField = db.prepare('SELECT field_name, process_code FROM field_dictionary WHERE field_code = ?').get('TI_1001');
  assert.equal(otherField.process_code, 'PROC_OTHER', '他工艺同名字段绝不被覆盖');
  assert.equal(otherField.field_name, '他工艺温度');

  // 验证无流程关系时绝不生成任何有向边
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cp_graph_edges').get().n, 0, '空工艺点表建草稿绝不能生成有向边');

  // 验证新建草稿字段默认不可直接外发（被 inspectOutboundPolicyCoverage 拦截）
  const draftTaskId = Number(db.prepare(`INSERT INTO analysis_tasks (task_code, task_name, process_code, owner_user_id) VALUES ('T-OPT13-1', '草稿字段外发校验', 'PROC_EMPTY', 1)`).run().lastInsertRowid);
  db.prepare(`INSERT INTO task_field_mappings (task_id, target_field_category, original_field_code, original_field_name, original_value, desensitized_value, strategy_type)
    VALUES (?, 'metric', 'PI_1002', '塔顶压力', '1.2', 'F_PI100200000000000001', 'FIELD_ALIAS'),
           (?, 'metric', 'PI_1002', '塔顶压力', '1.2', '0.5', 'P2_AFFINE')`).run(draftTaskId, draftTaskId);
  const draftIssues = inspectOutboundPolicyCoverage(draftTaskId, JSON.stringify({ metrics: [{ field_code: 'F_PI100200000000000001', value: 0.5 }] }));
  assert.equal(draftIssues.length, 1);
  assert.equal(draftIssues[0].field_code, 'PI_1002');
  assert.equal(draftIssues[0].issue_kind, 'UNCLASSIFIED');

  // 验证审计日志落库且哈希链完整
  const draftAudit = db.prepare("SELECT * FROM audit_logs WHERE action_code = 'TAG_LIST_DICT_DRAFT_CREATED'").all();
  assert.equal(draftAudit.length, 1);
  assert.equal(auditRepository.verifyChain().ok, true);
});
