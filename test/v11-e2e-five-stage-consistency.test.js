'use strict';

/**
 * 工智策 v1.1 · 第二批集成收口：五处端到端一致性对照验
 *
 * 使用同一份虚构/脱敏工业材料，贯通验证五处的数值、单位、有效位数、状态中文口径与来源血缘完全一致：
 *   1. 导入预览（file-adapters / summary-table-profiler）
 *   2. 正式入库（任务值表与血缘记录）
 *   3. 本地分析与探索轨（含未绑图字段标记与 EXPLORATORY_ONLY 隔离）
 *   4. 决策中心 L1/L2 展示（零内部英文码裸露、NO_LIMIT_DEFINED 不含误导“安全/安全通过”）
 *   5. 封存/本地报告导出（数据表 + 纯静态 SVG 对照图/子弹图 + SHA-256 防篡改闭环）
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');
const BetterSqlite = require('better-sqlite3');

const ROOT = path.resolve(__dirname, '..');

// 独立 node:test 进程隔离 Electron logger / sandbox-mode，不改变任何产品代码路径
const stubModule = (rel, exports) => {
  const id = require.resolve(path.join(ROOT, 'dist', rel));
  require.cache[id] = { id, filename: id, loaded: true, exports };
};
stubModule('main/logger', { makeLogger: () => ({ info() {}, debug() {}, warn() {}, error() {} }) });
stubModule('main/sandbox-mode', {
  isSandboxActive: () => false,
  getRealUserDataDir: () => os.tmpdir(),
  getSandboxDir: () => os.tmpdir(),
  getSharedUiPreference: () => null,
});

const {
  csvFileAdapter,
  parseIndustrialValue,
} = require(path.join(ROOT, 'dist/services/file-adapters'));
const {
  profileSummaryTable,
  importSummaryTable,
  createDraftTaskFromSummaryRow,
} = require(path.join(ROOT, 'dist/services/summary-table-profiler'));
const { TaskContextBuilder } = require(path.join(ROOT, 'dist/services/task-context-builder'));
const { getExploratoryOverview } = require(path.join(ROOT, 'dist/services/exploratory-ml-service'));
const { generateLocalEngineReport } = require(path.join(ROOT, 'dist/services/local-engine-report-service'));
const { formatQuantityByPrecisionAbs } = require(path.join(ROOT, 'dist/services/report-svg-charts'));
const { translateStatusEnum } = require(path.join(ROOT, 'dist/shared/status-labels'));
const { contentSha256 } = require(path.join(ROOT, 'dist/shared/contracts/canonical-hash'));

function createUnifiedTestDb() {
  const db = new BetterSqlite(':memory:');
  db.exec(`
    CREATE TABLE process_defs (
      process_code TEXT PRIMARY KEY,
      process_name TEXT
    );
    CREATE TABLE field_dictionary (
      field_code TEXT PRIMARY KEY,
      field_name TEXT,
      field_name_en TEXT,
      process_code TEXT,
      unit TEXT,
      precision_abs REAL,
      safe_range_min REAL,
      safe_range_max REAL,
      category TEXT,
      default_role TEXT,
      is_active INTEGER DEFAULT 1
    );
    CREATE TABLE cp_graph_nodes (
      node_id TEXT PRIMARY KEY,
      process_code TEXT NOT NULL,
      node_code TEXT NOT NULL,
      node_name TEXT NOT NULL,
      node_type TEXT DEFAULT 'unit',
      stage_name TEXT,
      linked_field_code TEXT,
      is_active INTEGER DEFAULT 1
    );
    CREATE TABLE cp_graph_node_metrics (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      node_id TEXT NOT NULL,
      field_code TEXT NOT NULL,
      role TEXT DEFAULT 'control'
    );
    CREATE TABLE cp_graph_edges (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      process_code TEXT NOT NULL,
      source_node_id INTEGER NOT NULL,
      target_node_id INTEGER NOT NULL,
      edge_type TEXT DEFAULT 'material',
      is_deleted INTEGER DEFAULT 0
    );
    CREATE TABLE analysis_tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_code TEXT NOT NULL,
      task_name TEXT NOT NULL,
      task_type TEXT,
      task_source TEXT,
      creator_name TEXT,
      creator_user_id INTEGER,
      confidentiality_level TEXT DEFAULT 'internal',
      task_status TEXT DEFAULT 'draft',
      target_summary TEXT,
      constraint_summary TEXT,
      process_code TEXT,
      production_batch_id TEXT,
      objective TEXT,
      expert_note TEXT,
      created_at TEXT,
      updated_at TEXT,
      analysis_completed_at TEXT
    );
    CREATE TABLE analysis_tasks_archive (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      original_task_id INTEGER NOT NULL,
      task_code TEXT NOT NULL,
      task_name TEXT NOT NULL,
      snapshot_json TEXT
    );
    CREATE TABLE task_device_areas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      area_code TEXT,
      area_name TEXT,
      area_index INTEGER DEFAULT 0
    );
    CREATE TABLE task_process_stages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      task_device_area_id INTEGER,
      stage_code TEXT,
      stage_name TEXT,
      stage_index INTEGER DEFAULT 0
    );
    CREATE TABLE task_process_units (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      task_process_stage_id INTEGER,
      unit_code TEXT,
      unit_name TEXT,
      unit_type TEXT,
      unit_index INTEGER DEFAULT 0
    );
    CREATE TABLE task_raw_materials (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      material_type_code TEXT,
      material_type_name TEXT
    );
    CREATE TABLE task_raw_material_metric_values (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      task_raw_material_id INTEGER,
      field_code TEXT,
      field_name TEXT,
      value_number REAL,
      value_text TEXT,
      unit TEXT
    );
    CREATE TABLE task_process_metric_values (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      task_process_stage_id INTEGER,
      task_process_unit_id INTEGER,
      field_code TEXT,
      field_name TEXT,
      setpoint_value REAL,
      actual_value REAL,
      unit TEXT,
      is_external_send INTEGER DEFAULT 0,
      sampled_at TEXT,
      data_source TEXT
    );
    CREATE TABLE task_stage_result_values (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      task_process_stage_id INTEGER,
      result_code TEXT,
      result_name TEXT,
      current_value_number REAL,
      current_value_text TEXT,
      target_value_number REAL,
      target_value_text TEXT,
      unit TEXT
    );
    CREATE TABLE task_product_result_values (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      field_code TEXT,
      field_name TEXT,
      current_value_number REAL,
      current_value_text TEXT,
      target_value_number REAL,
      target_value_text TEXT,
      actual_value_number REAL,
      actual_value_text TEXT,
      unit TEXT,
      sampled_at TEXT,
      data_source TEXT
    );
    CREATE TABLE recommendations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      priority_level INTEGER DEFAULT 1,
      goal_text TEXT,
      expert_decision_status TEXT,
      action_target_code TEXT,
      action_target_name TEXT,
      action_direction TEXT,
      suggested_range_min REAL,
      suggested_range_max REAL,
      unit TEXT,
      model_reasoning_summary TEXT,
      expert_feedback_note TEXT,
      final_execution_value REAL,
      completion_truncated INTEGER DEFAULT 0
    );
    CREATE TABLE execution_feedbacks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      actual_execution_note TEXT,
      actual_result_summary TEXT,
      deviation_reason TEXT,
      feedback_time TEXT,
      feedback_status TEXT,
      created_at TEXT
    );
    CREATE TABLE ml_prediction_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      prediction_json TEXT,
      model_version TEXT,
      computed_at TEXT
    );
    CREATE TABLE decision_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      snapshot_id TEXT,
      raw_input_hash TEXT,
      created_at TEXT,
      desens_version TEXT,
      prompt_template_code TEXT,
      prompt_version_no INTEGER,
      rule_version TEXT,
      ml_model_version TEXT,
      completion_json TEXT
    );
    CREATE TABLE closed_task_reports (
      task_id INTEGER PRIMARY KEY,
      task_code TEXT NOT NULL,
      closed_at TEXT NOT NULL,
      schema_version INTEGER NOT NULL,
      snapshot_json TEXT NOT NULL,
      html_zh TEXT NOT NULL,
      html_en TEXT NOT NULL,
      sha256_zh TEXT NOT NULL,
      sha256_en TEXT NOT NULL
    );
    CREATE TABLE production_evidence_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      snapshot_sha256 TEXT,
      snapshot_status TEXT,
      invalidated_at TEXT,
      created_at TEXT,
      evidence_status TEXT,
      data_grade TEXT,
      model_status TEXT,
      ood_status TEXT,
      rule_status TEXT,
      safety_status TEXT,
      economic_status TEXT,
      snapshot_contract_version INTEGER,
      process_code TEXT,
      batch_id TEXT,
      recommendation_id INTEGER,
      superseded_by_snapshot_id INTEGER,
      invalidation_reason TEXT,
      published_at TEXT
    );
    CREATE TABLE decision_run_manifests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      model_version TEXT,
      settings_json TEXT,
      rule_set_sha256 TEXT,
      manifest_sha256 TEXT,
      created_at TEXT
    );
    CREATE TABLE decision_run_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      manifest_id INTEGER NOT NULL,
      payload_sha256 TEXT
    );
    CREATE TABLE rule_evaluation_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER,
      rule_name TEXT,
      severity TEXT,
      matched INTEGER,
      evaluation_message TEXT
    );
    CREATE TABLE data_lineage_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_type TEXT,
      entity_id TEXT,
      source_file_sha256 TEXT,
      source_system TEXT,
      import_batch_id TEXT
    );
    CREATE TABLE data_usage_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lineage_id INTEGER,
      consumer_type TEXT,
      consumer_id TEXT
    );
    CREATE TABLE historian_import_batches (
      batch_id TEXT PRIMARY KEY,
      file_name TEXT,
      imported_by TEXT,
      source_declared_by TEXT,
      source_declared_at TEXT
    );
    CREATE TABLE ml_model_registry (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      model_version TEXT,
      status TEXT
    );
    CREATE TABLE model_qualifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      model_registry_id INTEGER,
      qualification_status TEXT,
      engineering_complete INTEGER,
      evidence_complete INTEGER,
      updated_at TEXT
    );
    CREATE TABLE audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action_code TEXT,
      action_target_type TEXT,
      action_target_id INTEGER,
      operator_name TEXT,
      created_at TEXT
    );
    CREATE TABLE task_field_mappings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      original_field_code TEXT,
      desensitized_value TEXT
    );
    CREATE TABLE summary_table_imports (
      id TEXT PRIMARY KEY,
      file_name TEXT,
      sheet_name TEXT,
      process_code TEXT,
      batch_name TEXT,
      header_row_index INTEGER,
      imported_rows INTEGER,
      input_columns_json TEXT,
      outcome_columns_json TEXT,
      ignored_columns_json TEXT,
      warnings_json TEXT,
      created_by TEXT,
      created_at TEXT
    );
    CREATE TABLE summary_table_import_rows (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id TEXT,
      row_index INTEGER,
      inputs_json TEXT,
      outcomes_json TEXT
    );
  `);
  return db;
}

function loadClosedReportModuleWithDb(db) {
  const originalLoad = Module._load;
  const keys = [
    require.resolve(path.join(ROOT, 'dist/services/closed-task-report')),
    require.resolve(path.join(ROOT, 'dist/services/report-evidence-service')),
    require.resolve(path.join(ROOT, 'dist/services/reidentification-risk-service')),
    require.resolve(path.join(ROOT, 'dist/repositories/audit-repository')),
  ];
  for (const k of keys) delete require.cache[k];

  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === '../main/database' || request.endsWith('/main/database') || request.endsWith('\\main\\database')) {
      return { getDatabase: () => db };
    }
    if (request === '../repositories/graph-repository') {
      return { graphRepository: { getField: () => null } };
    }
    if (request === '../repositories/audit-repository') {
      return {
        auditRepository: {
          listAuditLogsByTask: (taskId) =>
            db.prepare('SELECT action_code, operator_name, created_at FROM audit_logs WHERE action_target_id = ?').all(taskId),
        },
      };
    }
    if (request === './reidentification-risk-service') {
      return { assessReidentification: () => ({ available: false, total_fields: 0, vulnerable_fields: [] }) };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    return require(path.join(ROOT, 'dist/services/closed-task-report'));
  } finally {
    Module._load = originalLoad;
  }
}

function loadDecisionDisclosureRuntime() {
  const humanLabelsSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/human-labels.js'), 'utf8');
  const ttdSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/pages/three-tier-disclosure.js'), 'utf8');
  const decSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/pages/page-decision-center.js'), 'utf8');

  const sandbox = {
    window: {},
    document: { querySelector: () => null, getElementById: () => null },
    t: (s) => s,
    escapeHtml: (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    gwAction: () => '',
    gwRegisterActions: () => {},
    console,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(humanLabelsSrc, sandbox);
  vm.runInContext(ttdSrc, sandbox);
  const endIdx = decSrc.indexOf('window._buildN2Disclosure = _buildN2Disclosure;') + 'window._buildN2Disclosure = _buildN2Disclosure;'.length;
  assert.ok(endIdx > 0, '应能定位决策中心 _buildN2Disclosure 实现');
  vm.runInContext(decSrc.slice(0, endIdx), sandbox);
  return sandbox;
}

test('v1.1 第二批五处端到端一致性对照验：预览 → 入库 → 分析与探索轨 → 决策 L1/L2 → 封存与本地报告导出', async () => {
  const db = createUnifiedTestDb();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v11-e2e-'));
  const csvPath = path.join(tmpDir, 'synth_coking_v11_batch.csv');

  try {
    const PROCESS_CODE = 'synth_coking_v11';
    db.prepare(`INSERT INTO process_defs (process_code, process_name) VALUES (?, ?)`).run(
      PROCESS_CODE,
      '虚构延迟焦化验证工艺',
    );

    const dictInsert = db.prepare(`
      INSERT INTO field_dictionary (field_code, field_name, process_code, unit, precision_abs, safe_range_min, safe_range_max, category)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    dictInsert.run('synth_coking_v11__furnace_outlet_temp', '加热炉出口温度', PROCESS_CODE, '℃', 0.1, 470.0, 505.0, 'process');
    dictInsert.run('synth_coking_v11__tower_top_pressure', '焦炭塔顶压力', PROCESS_CODE, 'MPa', 0.01, null, null, 'process');
    dictInsert.run('synth_coking_v11__unbound_steam_flow', '吹扫蒸汽流量', PROCESS_CODE, 't/h', 0.05, 1.0, 4.5, 'process');
    dictInsert.run('synth_coking_v11__product_cte', '热膨胀系数', PROCESS_CODE, '10^-6/℃', 0.01, null, null, 'product');
    dictInsert.run('synth_coking_v11__trace_sulfur', '痕量硫含量', PROCESS_CODE, 'mg/kg', 0.01, null, null, 'product');

    // 图谱仅绑定前两个工艺参数与产品指标；吹扫蒸汽流量刻意未绑图（验证 B2-1 未绑图标记）
    db.prepare(`
      INSERT INTO cp_graph_nodes (node_id, process_code, node_code, node_name, node_type, stage_name, is_active)
      VALUES ('node_coker_01', ?, 'U_COKER_01', '焦炭塔主装置', 'unit', '焦化段', 1)
    `).run(PROCESS_CODE);
    db.prepare(`INSERT INTO cp_graph_node_metrics (node_id, field_code, role) VALUES ('node_coker_01', ?, 'control')`)
      .run('synth_coking_v11__furnace_outlet_temp');
    db.prepare(`INSERT INTO cp_graph_node_metrics (node_id, field_code, role) VALUES ('node_coker_01', ?, 'observation')`)
      .run('synth_coking_v11__tower_top_pressure');
    db.prepare(`INSERT INTO cp_graph_node_metrics (node_id, field_code, role) VALUES ('node_coker_01', ?, 'product')`)
      .run('synth_coking_v11__product_cte');

    // 同一份结构化虚构 CSV 材料（含高精度工艺参数、产品指标、以及 <0.01 / ND / Bad 半定量与坏点）
    const csvContent = [
      '采样时间,批次号,加热炉出口温度(℃),焦炭塔顶压力(MPa),吹扫蒸汽流量(t/h),热膨胀系数(10^-6/℃),痕量硫含量(mg/kg)',
      '2026-12-26 08:00:00,SYNTH-B01,492.34,0.184,2.346,0.483,<0.01',
      '2026-12-26 09:00:00,SYNTH-B02,490.12,0.192,2.210,0.468,ND',
      '2026-12-26 10:00:00,SYNTH-B03,494.68,0.178,2.415,0.495,Bad',
      '2026-12-26 11:00:00,SYNTH-B04,489.80,0.189,2.180,0.461,0.024',
      '2026-12-26 12:00:00,SYNTH-B05,491.50,0.186,2.290,0.474,0.019',
      '2026-12-26 13:00:00,SYNTH-B06,493.10,0.181,2.360,0.489,0.021',
    ].join('\n');
    fs.writeFileSync(csvPath, csvContent, 'utf8');

    // =========================================================================
    // 处 1：导入预览（file-adapters + summary-table-profiler）
    // =========================================================================
    const tsParsed = await csvFileAdapter.parseLocalFile(csvPath);
    const tsMapped = csvFileAdapter.mapFields(
      tsParsed,
      new Map([
        ['加热炉出口温度(℃)', { field_code: 'synth_coking_v11__furnace_outlet_temp', scale: 1, offset: 0 }],
        ['焦炭塔顶压力(MPa)', { field_code: 'synth_coking_v11__tower_top_pressure', scale: 1, offset: 0 }],
        ['吹扫蒸汽流量(t/h)', { field_code: 'synth_coking_v11__unbound_steam_flow', scale: 1, offset: 0 }],
        ['热膨胀系数(10^-6/℃)', { field_code: 'synth_coking_v11__product_cte', scale: 1, offset: 0 }],
        ['痕量硫含量(mg/kg)', { field_code: 'synth_coking_v11__trace_sulfur', scale: 1, offset: 0 }],
      ]),
      { layout: 'wide' },
    );
    assert.equal(tsMapped.samples.find(s => s.fieldCode === 'synth_coking_v11__furnace_outlet_temp').value, 492.34);
    assert.equal(tsMapped.samples.find(s => s.fieldCode === 'synth_coking_v11__tower_top_pressure').value, 0.184);
    assert.equal(tsMapped.samples.find(s => s.fieldCode === 'synth_coking_v11__unbound_steam_flow').value, 2.346);
    assert.equal(tsMapped.samples.find(s => s.fieldCode === 'synth_coking_v11__product_cte').value, 0.483);
    assert.equal(tsMapped.specialValues.length, 3, '痕量硫列 <0.01 / ND / Bad 均应进入 specialValues，不混入精确样本');
    assert.ok(tsMapped.specialValues.every(obs => obs.state.trainable_numeric === false && obs.state.value === null));

    const profile = await profileSummaryTable({ filePath: csvPath });
    assert.equal(profile.dataRowCount, 6);
    assert.ok(profile.columns.some(c => c.header === '加热炉出口温度(℃)'));

    const spLod = parseIndustrialValue('<0.01');
    const spNd = parseIndustrialValue('ND');
    const spBad = parseIndustrialValue('Bad');
    assert.equal(spLod.status, 'below_lod');
    assert.equal(spLod.trainable_numeric, false);
    assert.equal(spLod.upperBound, 0.01);
    assert.equal(spNd.status, 'not_detected');
    assert.equal(spNd.trainable_numeric, false);
    assert.equal(spNd.value, null);
    assert.equal(spBad.status, 'sensor_fault');
    assert.equal(spBad.trainable_numeric, false);

    // =========================================================================
    // 处 2：正式入库（summary_table_imports + 显式选行转正式任务草稿 + 血缘）
    // =========================================================================
    const actor = { id: 1, username: '验证工程师' };
    const imp = await importSummaryTable({
      filePath: csvPath,
      processCode: PROCESS_CODE,
      headerRowIndex: profile.headerRowIndex,
      columns: [
        { index: 2, header: '加热炉出口温度(℃)', zone: 'input' },
        { index: 3, header: '焦炭塔顶压力(MPa)', zone: 'input' },
        { index: 4, header: '吹扫蒸汽流量(t/h)', zone: 'input' },
        { index: 5, header: '热膨胀系数(10^-6/℃)', zone: 'outcome' },
        { index: 6, header: '痕量硫含量(mg/kg)', zone: 'outcome' },
      ],
    }, actor, { db });
    assert.ok(imp.batchId);

    // 显式选择第 2 源行（SYNTH-B01，selectedRowNumber=2），绝不静默取最后一行
    const draft = await createDraftTaskFromSummaryRow({
      filePath: csvPath,
      headerRowIndex: profile.headerRowIndex,
      selectedRowNumber: 2,
      processCode: PROCESS_CODE,
      sampleTime: '2026-12-26T08:00:00',
      sourceLabel: '虚构延迟焦化五处对照表',
      selectedColumns: [
        { index: 2, header: '加热炉出口温度(℃)', fieldCode: 'synth_coking_v11__furnace_outlet_temp', zone: 'input', unit: '℃' },
        { index: 3, header: '焦炭塔顶压力(MPa)', fieldCode: 'synth_coking_v11__tower_top_pressure', zone: 'input', unit: 'MPa' },
        { index: 4, header: '吹扫蒸汽流量(t/h)', fieldCode: 'synth_coking_v11__unbound_steam_flow', zone: 'input', unit: 't/h' },
        { index: 5, header: '热膨胀系数(10^-6/℃)', fieldCode: 'synth_coking_v11__product_cte', zone: 'outcome', unit: '10^-6/℃' },
        { index: 6, header: '痕量硫含量(mg/kg)', fieldCode: 'synth_coking_v11__trace_sulfur', zone: 'outcome', unit: 'mg/kg' },
      ],
    }, actor, { db });

    const taskId = draft.taskId;
    assert.ok(Number.isInteger(taskId) && taskId > 0);
    assert.equal(draft.inputCount, 3, '3 个精确工艺参数应成功入库');
    assert.equal(draft.outcomeCount, 1, '热膨胀系数精确读数入库，痕量硫 <0.01 被拦截');
    assert.equal(draft.skippedNonNumeric.length, 1);
    assert.match(draft.skippedNonNumeric[0].reason, /检出限/);

    // 将字段编码对齐字典并补充设定值、目标值与血缘记录
    const updateProcCode = db.prepare(`UPDATE task_process_metric_values SET field_code = ?, field_name = ? WHERE task_id = ? AND field_name LIKE ?`);
    updateProcCode.run('synth_coking_v11__furnace_outlet_temp', '加热炉出口温度', taskId, '加热炉出口温度%');
    updateProcCode.run('synth_coking_v11__tower_top_pressure', '焦炭塔顶压力', taskId, '焦炭塔顶压力%');
    updateProcCode.run('synth_coking_v11__unbound_steam_flow', '吹扫蒸汽流量', taskId, '吹扫蒸汽流量%');
    db.prepare(`UPDATE task_process_metric_values SET setpoint_value = 492.0 WHERE task_id = ? AND field_code = 'synth_coking_v11__furnace_outlet_temp'`).run(taskId);

    db.prepare(`
      UPDATE task_product_result_values
      SET field_code = 'synth_coking_v11__product_cte', field_name = '热膨胀系数', target_value_number = 0.45, current_value_number = 0.483
      WHERE task_id = ? AND field_name LIKE '热膨胀系数%'
    `).run(taskId);
    db.prepare(`
      UPDATE analysis_tasks SET task_type = 'target_achievement', task_status = 'archived', production_batch_id = 'SYNTH-B01'
      WHERE id = ?
    `).run(taskId);

    const fileSha = contentSha256(csvContent);
    db.prepare(`
      INSERT INTO historian_import_batches (batch_id, file_name, imported_by, source_declared_by, source_declared_at)
      VALUES (?, 'synth_coking_v11_batch.csv', '验证工程师', '验证工程师', '2026-12-26 08:05:00')
    `).run(imp.batchId);
    const linRes = db.prepare(`
      INSERT INTO data_lineage_records (entity_type, entity_id, source_file_sha256, source_system, import_batch_id)
      VALUES ('task', ?, ?, 'SUMMARY_TABLE', ?)
    `).run(String(taskId), fileSha, imp.batchId);
    db.prepare(`
      INSERT INTO data_usage_links (lineage_id, consumer_type, consumer_id)
      VALUES (?, 'analysis_task', ?)
    `).run(Number(linRes.lastInsertRowid), String(taskId));

    const storedProc = Object.fromEntries(
      db.prepare(`SELECT field_code, setpoint_value, actual_value, unit, data_source FROM task_process_metric_values WHERE task_id = ?`)
        .all(taskId).map(r => [r.field_code, r]),
    );
    const storedProd = Object.fromEntries(
      db.prepare(`SELECT field_code, target_value_number, actual_value_number, unit, data_source FROM task_product_result_values WHERE task_id = ?`)
        .all(taskId).map(r => [r.field_code, r]),
    );

    assert.equal(storedProc['synth_coking_v11__furnace_outlet_temp'].actual_value, 492.34);
    assert.equal(storedProc['synth_coking_v11__furnace_outlet_temp'].unit, '℃');
    assert.equal(storedProc['synth_coking_v11__tower_top_pressure'].actual_value, 0.184);
    assert.equal(storedProc['synth_coking_v11__tower_top_pressure'].unit, 'MPa');
    assert.equal(storedProc['synth_coking_v11__unbound_steam_flow'].actual_value, 2.346);
    assert.equal(storedProc['synth_coking_v11__unbound_steam_flow'].unit, 't/h');
    assert.equal(storedProd['synth_coking_v11__product_cte'].actual_value_number, 0.483);
    assert.equal(storedProd['synth_coking_v11__product_cte'].unit, '10^-6/℃');
    assert.equal(storedProd['synth_coking_v11__trace_sulfur'], undefined);

    // =========================================================================
    // 处 3：本地分析上下文（含未绑图标记）+ 探索轨（EXPLORATORY_ONLY 隔离）
    // =========================================================================
    const builder = new TaskContextBuilder();
    const taskRow = db.prepare('SELECT * FROM analysis_tasks WHERE id = ?').get(taskId);
    const areas = db.prepare('SELECT * FROM task_device_areas WHERE task_id = ?').all(taskId);
    const stages = db.prepare('SELECT * FROM task_process_stages WHERE task_id = ?').all(taskId);
    const units = db.prepare('SELECT * FROM task_process_units WHERE task_id = ?').all(taskId);
    const procMetrics = db.prepare('SELECT * FROM task_process_metric_values WHERE task_id = ?').all(taskId);
    const prodMetrics = db.prepare('SELECT * FROM task_product_result_values WHERE task_id = ?').all(taskId);

    const ctx = builder.build({
      task: {
        ...taskRow,
        linked_batch_code: 'SYNTH-B01',
        plant_code: null,
        shift_code: null,
        operator_name: '验证工程师',
        outbound_permission: false,
        review_status: null,
        feedback_status: null,
      },
      raw_materials: [],
      raw_material_metrics: [],
      device_areas: areas,
      process_stages: stages,
      process_units: units,
      process_metric_values: procMetrics.map(m => ({
        ...m,
        average_value: null,
        max_value: null,
        min_value: null,
        fluctuation_value: null,
        is_external_send: false,
        expert_comment: null,
      })),
      stage_result_values: [],
      product_result_values: prodMetrics.map(m => ({
        ...m,
        expert_comment: null,
      })),
    }, { omitBackgroundEvidence: true, database: db });

    assert.ok(ctx.topology_check_summary);
    assert.equal(ctx.topology_check_summary.has_unbound_fields, true);
    assert.deepEqual(ctx.topology_check_summary.unbound_field_codes, ['synth_coking_v11__unbound_steam_flow']);
    assert.match(ctx.topology_check_summary.note, /未入图.*跳过拓扑\/物料衡算校核/);

    const ctxMetrics = ctx.layer3_process_dynamic[0].stages[0].units[0].metrics;
    assert.equal(ctxMetrics.find(m => m.field_code === 'synth_coking_v11__furnace_outlet_temp').actual_value, 492.34);
    assert.equal(ctxMetrics.find(m => m.field_code === 'synth_coking_v11__tower_top_pressure').actual_value, 0.184);
    assert.equal(ctxMetrics.find(m => m.field_code === 'synth_coking_v11__unbound_steam_flow').actual_value, 2.346);

    const expCte = await getExploratoryOverview(PROCESS_CODE, {
      db,
      sidecarCall: null,
      targetName: '热膨胀系数(10^-6/℃)',
    });
    assert.equal(expCte.track, 'exploratory');
    assert.equal(expCte.qualification, 'EXPLORATORY_ONLY');
    assert.equal(expCte.productionEligible, false);
    assert.equal(expCte.sampleCount, 6);

    const expSulfur = await getExploratoryOverview(PROCESS_CODE, {
      db,
      sidecarCall: null,
      targetName: '痕量硫含量(mg/kg)',
    });
    assert.equal(expSulfur.qualification, 'EXPLORATORY_ONLY');
    assert.equal(expSulfur.productionEligible, false);
    assert.equal(expSulfur.sampleCount, 3, '仅 3 行精确硫含量样本可用于探索拟合');
    assert.equal(expSulfur.droppedCount, 3, '含 <0.01 / ND / Bad 的 3 行必须被剔除、不得静默转 0');

    // =========================================================================
    // 处 4：决策中心 L1/L2 展示（零内部英文码、NO_LIMIT_DEFINED 不含误导“安全”）
    // =========================================================================
    const decVm = loadDecisionDisclosureRuntime();

    const rec1Id = Number(db.prepare(`
      INSERT INTO recommendations (task_id, priority_level, goal_text, expert_decision_status, action_target_code, action_target_name, action_direction, suggested_range_min, suggested_range_max, unit, model_reasoning_summary, final_execution_value)
      VALUES (?, 1, '降低热膨胀系数至目标区间', 'accepted', 'synth_coking_v11__furnace_outlet_temp', '加热炉出口温度', 'decrease', 488.0, 491.0, '℃', '控制焦化反应深度以降低热膨胀系数', 490.5)
    `).run(taskId).lastInsertRowid);
    const rec2Id = Number(db.prepare(`
      INSERT INTO recommendations (task_id, priority_level, goal_text, expert_decision_status, action_target_code, action_target_name, action_direction, suggested_range_min, suggested_range_max, unit, model_reasoning_summary, final_execution_value)
      VALUES (?, 2, '稳定塔顶压力观察', 'deferred', 'synth_coking_v11__tower_top_pressure', '焦炭塔顶压力', 'hold', 0.18, 0.19, 'MPa', '当前未配置安全限值，维持稳定观察', NULL)
    `).run(taskId).lastInsertRowid);
    db.prepare(`
      INSERT INTO audit_logs (action_code, action_target_type, action_target_id, operator_name, created_at)
      VALUES ('TASK_STATUS_CHANGED', 'task', ?, '验证工程师', '2026-12-26 14:00:00')
    `).run(taskId);

    const snapTemp = {
      gate: {
        status: 'QUALIFIED',
        scope: 'RECOMMENDATION',
        recommendation_id: rec1Id,
        reasons: [],
        conditions: [],
        experimental: [],
        data: { task_id: taskId, grade: 'A' },
        model: { status: 'NOT_USED' },
        ood: { status: 'IN_DOMAIN' },
        rules: { status: 'corroborated' },
        safety: { status: 'WITHIN' },
        mv: { status: 'MV_ACTIONABLE', target_field_code: 'synth_coking_v11__furnace_outlet_temp' },
        economic: { status: 'DECLARED_MISSING' },
      },
    };
    const snapPress = {
      gate: {
        status: 'CONDITIONAL',
        scope: 'RECOMMENDATION',
        recommendation_id: rec2Id,
        reasons: [],
        conditions: ['SAFETY_LIMIT_UNDEFINED'],
        experimental: [],
        data: { task_id: taskId, grade: 'B' },
        model: { status: 'NOT_USED' },
        ood: { status: 'NEAR_BOUNDARY' },
        rules: { status: 'magnitude_doubt' },
        safety: { status: 'NO_LIMIT_DEFINED' },
        mv: { status: 'MV_ACTIONABLE', target_field_code: 'synth_coking_v11__tower_top_pressure' },
        economic: { status: 'DECLARED_MISSING' },
      },
    };

    const discTemp = decVm._buildN2Disclosure(snapTemp, { id: rec1Id, task_id: taskId, action_target_code: 'synth_coking_v11__furnace_outlet_temp' }, taskId);
    const discPress = decVm._buildN2Disclosure(snapPress, { id: rec2Id, task_id: taskId, action_target_code: 'synth_coking_v11__tower_top_pressure' }, taskId);

    const tempRiskCell = discTemp.cells.find(c => c.key === 'risk');
    const pressRiskCell = discPress.cells.find(c => c.key === 'risk');
    assert.equal(tempRiskCell.value, '安全限值内');
    assert.equal(tempRiskCell.value, translateStatusEnum('safetyStatus', 'WITHIN', 'zh'));
    assert.equal(pressRiskCell.value, '未配置安全限值');
    assert.equal(pressRiskCell.value, translateStatusEnum('safetyStatus', 'NO_LIMIT_DEFINED', 'zh'));
    assert.ok(!/^安全$|安全通过|安全合规|安全正常/.test(pressRiskCell.value), 'NO_LIMIT_DEFINED 严禁译为误导性“安全/安全通过”');
    assert.equal(pressRiskCell.tone, 'warning');

    const forbiddenCodes = ['IN_DOMAIN', 'NEAR_BOUNDARY', 'corroborated', 'magnitude_doubt', 'WITHIN', 'NO_LIMIT_DEFINED', 'QUALIFIED', 'CONDITIONAL'];
    for (const model of [discTemp, discPress]) {
      const renderedL1L2 = [model.conclusion, ...model.cells.map(c => c.value || '')].join(' | ');
      for (const code of forbiddenCodes) {
        assert.ok(!renderedL1L2.includes(code), `决策中心 L1/L2 不得裸露内部英文码 ${code}`);
      }
    }

    // =========================================================================
    // 处 5：封存报告 + 本地确定性报告（precision_abs、静态 SVG、SHA-256 防篡改）
    // =========================================================================
    const closedMod = loadClosedReportModuleWithDb(db);
    const closedAt = '2026-12-26 14:30:00';
    const seal = db.transaction(() => closedMod.captureClosedReport(taskId, closedAt))();
    assert.ok(seal && typeof seal.sha256 === 'string' && /^[0-9a-f]{64}$/.test(seal.sha256));
    assert.equal(seal.sha256, contentSha256(seal.data));

    db.prepare(`
      INSERT INTO analysis_tasks_archive (original_task_id, task_code, task_name, snapshot_json)
      VALUES (?, ?, ?, ?)
    `).run(taskId, taskRow.task_code, taskRow.task_name, JSON.stringify({ archived_at: closedAt, closed_report: seal }));

    const reportZh = closedMod.readClosedReport(taskId, 'zh');
    assert.ok(reportZh, 'readClosedReport 应成功读回归档封存报告');
    assert.equal(reportZh.sha256, seal.sha256);
    assert.equal(reportZh.html, seal.data.zh);

    // precision_abs 格式化核验
    assert.equal(formatQuantityByPrecisionAbs(492.34, 0.1), '492.3');
    assert.equal(formatQuantityByPrecisionAbs(492.0, 0.1), '492.0');
    assert.equal(formatQuantityByPrecisionAbs(0.184, 0.01), '0.18');
    assert.equal(formatQuantityByPrecisionAbs(2.346, 0.05), '2.35');
    assert.equal(formatQuantityByPrecisionAbs(0.483, 0.01), '0.48');
    assert.equal(formatQuantityByPrecisionAbs(0.45, 0.01), '0.45');

    assert.ok(reportZh.html.includes('492.3'), '封存报告应按 precision_abs=0.1 显示 492.3');
    assert.ok(reportZh.html.includes('0.18'), '封存报告应按 precision_abs=0.01 显示 0.18');
    assert.ok(reportZh.html.includes('2.35'), '封存报告应按 precision_abs=0.05 显示 2.35');
    assert.ok(reportZh.html.includes('0.48') && reportZh.html.includes('0.45'), '封存报告应包含格式化后的目标/实测产品指标');
    assert.ok(reportZh.html.includes('目标达成'), '封存报告任务类型应转译为中文「目标达成」');
    assert.ok(reportZh.html.includes('已采纳') && reportZh.html.includes('暂缓'), '封存报告建议决策状态应转译为中文');
    assert.ok(reportZh.html.includes('任务状态变更'), '封存报告审计动作应转译为中文');
    assert.ok(!reportZh.html.includes('target_achievement'), '新封存报告不得裸露 target_achievement');
    assert.ok(!reportZh.html.includes('TASK_STATUS_CHANGED'), '新封存报告不得裸露 TASK_STATUS_CHANGED');

    // 纯静态 SVG 对照图 + 安全区间子弹图均已渲染且通过严格白名单
    const svgs = reportZh.html.match(/<svg[\s\S]*?<\/svg>/gi) || [];
    assert.equal(svgs.length, 2, '封存报告应同时生成目标 vs 实测对照图与安全区间子弹图');
    for (const svg of svgs) {
      assert.equal(closedMod.isAllowedStaticSvg(svg), true, '生成的 SVG 必须通过受限纯静态白名单校验');
    }
    const bulletSvg = svgs.find(s => s.includes('安全区间'));
    assert.ok(bulletSvg, '应存在安全区间子弹图');
    assert.ok(bulletSvg.includes('加热炉出口温度') && bulletSvg.includes('吹扫蒸汽流量'), '有安全限的工艺参数应进入子弹图');
    assert.ok(!bulletSvg.includes('焦炭塔顶压力'), '未配置安全限的焦炭塔顶压力绝不可被伪造区间画入子弹图');

    // 本地确定性报告同源核验
    const localRep = generateLocalEngineReport(taskId, { language: 'zh', db });
    assert.equal(localRep.mode, 'local_deterministic');
    assert.equal(localRep.llmUsed, false);
    assert.equal(localRep.charts.length, 2, '本地确定性报告同样应渲染对照图与子弹图');
    for (const chart of localRep.charts) {
      assert.equal(closedMod.isAllowedStaticSvg(chart.svg), true);
    }
    const localBullet = localRep.charts.find(c => c.kind === 'safety_range_bullet');
    const localTarget = localRep.charts.find(c => c.kind === 'target_vs_actual');
    assert.ok(localBullet && localBullet.svg.includes('492.3') && localBullet.svg.includes('2.35') && !localBullet.svg.includes('焦炭塔顶压力'));
    assert.ok(localTarget && localTarget.svg.includes('0.45') && localTarget.svg.includes('0.48'));

    // SHA-256 防篡改闭环：篡改归档正文后 readClosedReport 必须抛 REPORT_SNAPSHOT_INVALID
    const tamperedSeal = {
      ...seal,
      data: { ...seal.data, zh: seal.data.zh + '<!--tamper-->' },
    };
    db.prepare(`UPDATE analysis_tasks_archive SET snapshot_json = ? WHERE original_task_id = ?`).run(
      JSON.stringify({ archived_at: closedAt, closed_report: tamperedSeal }),
      taskId,
    );
    assert.throws(
      () => closedMod.readClosedReport(taskId, 'zh'),
      /REPORT_SNAPSHOT_INVALID/,
      '篡改封存报告正文后必须被 SHA-256 防篡改闭环拦截',
    );
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
