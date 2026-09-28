'use strict';

/* V6.2 W4：图谱工业就绪度专项门 TC62-READY。 */
const assert = require('assert');
const { app } = require('electron');
const BetterSqlite3 = require('better-sqlite3');
const fs = require('fs');
const path = require('path');

process.on('uncaughtException', error => {
  console.error(error && error.stack ? error.stack : error);
  app.exit(1);
});

const {
  GraphReadinessService,
  GRAPH_READINESS_CHECK_KEYS,
  GRAPH_READINESS_BASE_CHECK_KEYS,
  GRAPH_READINESS_ADVANCED_MATURITY_CHECK_KEYS,
  GRAPH_READINESS_CONTRACT,
} = require('../dist/services');
const { computeGraphRevisionContent } = require('../dist/services/artifact-version-service');
const { contentSha256 } = require('../dist/shared/contracts/canonical-hash');

let passed = 0;
const ok = label => { passed += 1; console.log(`  ✓ ${label}`); };

function createDb() {
  const db = new BetterSqlite3(':memory:');
  db.exec(`
    CREATE TABLE process_defs (process_code TEXT PRIMARY KEY, process_name TEXT NOT NULL);
    CREATE TABLE cp_graph_nodes (
      node_id TEXT PRIMARY KEY, node_type TEXT NOT NULL, display_name TEXT NOT NULL,
      process_code TEXT,
      node_code TEXT, parent_area_code TEXT, parent_stage_code TEXT, unit TEXT,
      linked_field_code TEXT, equipment_class TEXT, physical_constraints_json TEXT,
      class_attrs_json TEXT, is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT, updated_at TEXT
    );
    CREATE TABLE cp_graph_edges (
      edge_id TEXT PRIMARY KEY, from_node TEXT NOT NULL, to_node TEXT NOT NULL,
      edge_type TEXT NOT NULL, from_port TEXT, to_port TEXT, medium TEXT,
      flow_quantity REAL, flow_unit TEXT, linked_flow_field_code TEXT,
      is_feedback_loop INTEGER NOT NULL DEFAULT 0, is_active INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY(from_node) REFERENCES cp_graph_nodes(node_id),
      FOREIGN KEY(to_node) REFERENCES cp_graph_nodes(node_id)
    );
    CREATE TABLE cp_graph_node_metrics (
      id INTEGER PRIMARY KEY AUTOINCREMENT, node_id TEXT NOT NULL, field_code TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0, is_external_send INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE field_dictionary (
      field_code TEXT PRIMARY KEY, field_name TEXT NOT NULL, process_code TEXT,
      unit TEXT, canonical_unit TEXT, quantity_kind TEXT, decision_role TEXT,
      instrument_role TEXT, mapping_status TEXT, mapping_confidence REAL,
      measurement_status TEXT
    );
    CREATE TABLE field_classification (
      field_code TEXT PRIMARY KEY, classification TEXT NOT NULL,
      external_send_allowed INTEGER NOT NULL DEFAULT 1, enabled INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE constraint_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT, target_scope_code TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1, rule_code TEXT
    );
    CREATE TABLE reconciliation_models (
      id TEXT PRIMARY KEY, process_code TEXT NOT NULL, name TEXT NOT NULL, version INTEGER NOT NULL,
      status TEXT NOT NULL, contract_version INTEGER, definition_v2_json TEXT,
      definition_sha256 TEXT, approved_by TEXT, approved_at TEXT, requested_by_user_id INTEGER,
      approved_by_user_id INTEGER
    );
    CREATE TABLE ml_model_registry (
      id INTEGER PRIMARY KEY, process_code TEXT NOT NULL, status TEXT NOT NULL,
      training_metrics_json TEXT, validation_json TEXT
    );
    CREATE TABLE model_qualifications (
      id TEXT PRIMARY KEY, model_registry_id INTEGER NOT NULL, qualification_status TEXT NOT NULL,
      engineering_complete INTEGER NOT NULL, evidence_complete INTEGER NOT NULL,
      validation_metrics_json TEXT, ood_metrics_json TEXT, updated_at TEXT
    );
    CREATE TABLE model_validation_runs (
      id TEXT PRIMARY KEY, model_registry_id INTEGER NOT NULL, validation_type TEXT NOT NULL,
      pass INTEGER NOT NULL, executed_at TEXT NOT NULL
    );
    CREATE TABLE ml_window_feature_schemas (
      version TEXT PRIMARY KEY, schema_hash TEXT NOT NULL, deprecated_at TEXT
    );
    CREATE TABLE artifact_versions (
      artifact_uid TEXT PRIMARY KEY, kind TEXT NOT NULL, scope_key TEXT NOT NULL,
      content_sha256 TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE analysis_tasks (id INTEGER PRIMARY KEY, process_code TEXT NOT NULL);
    CREATE TABLE decision_run_manifests (id INTEGER PRIMARY KEY, task_id INTEGER, graph_sha256 TEXT);
    CREATE TABLE configuration_change_sets (id INTEGER PRIMARY KEY, process_code TEXT);
  `);
  return db;
}

function measurementPort() {
  return {
    evaluateBinding(fieldCode, processCode) {
      return { field_code: fieldCode, process_code: processCode, allowed: true, reasons: [], calibration_status: 'VALID', policy_count: 1 };
    },
    selectBestObservation(fieldCode, processCode) {
      return {
        field_code: fieldCode, process_code: processCode, state: 'VALID', evidence_grade: 'MEASURED',
        value: 1, sampled_at: '2026-08-01T00:00:00.000Z', source_profile_id: 'w4-profile',
        batch_id: 1, authority_rank: 1, substitution_order: 0, quality_code: 'GOOD', reasons: [], candidates: [],
      };
    },
  };
}

function seedReady(db) {
  const processCode = 'W4-READY';
  db.prepare('INSERT INTO process_defs(process_code,process_name) VALUES (?,?)').run(processCode, 'W4 test process');
  db.prepare(`INSERT INTO cp_graph_nodes
    (node_id,node_type,display_name,process_code,node_code,parent_area_code,parent_stage_code,unit,is_active,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run('w4-source', 'source', 'W4 feed', processCode, 'W4-S', 'area-1', 'stage-1', 'kg/h', 1, '2026-08-01', '2026-08-01');
  db.prepare(`INSERT INTO cp_graph_nodes
    (node_id,node_type,display_name,process_code,node_code,parent_area_code,parent_stage_code,unit,is_active,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run('w4-sink', 'sink', 'W4 product', processCode, 'W4-P', 'area-1', 'stage-1', 'kg/h', 1, '2026-08-01', '2026-08-01');
  db.prepare(`INSERT INTO cp_graph_edges
    (edge_id,from_node,to_node,edge_type,flow_unit,linked_flow_field_code,is_active)
    VALUES (?,?,?,?,?,?,1)`).run('w4-edge', 'w4-source', 'w4-sink', 'material', 'kg/h', 'w4-flow-out');
  const fields = [
    ['w4-flow-in', 'W4 feed flow'],
    ['w4-flow-out', 'W4 product flow'],
    ['w4-inventory', 'W4 inventory'],
  ];
  for (const [code, name] of fields) {
    db.prepare(`INSERT INTO field_dictionary
      (field_code,field_name,process_code,unit,canonical_unit,quantity_kind,decision_role,instrument_role,mapping_status,mapping_confidence,measurement_status)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(code, name, processCode, 'kg/h', 'kg/h', 'MASS_FLOW', 'BALANCE', 'PROCESS_SENSOR', 'APPROVED', 1, 'ACTIVE');
    db.prepare('INSERT INTO field_classification(field_code,classification,external_send_allowed,enabled) VALUES (?,?,?,1)')
      .run(code, 'A', 1);
  }
  db.prepare('INSERT INTO cp_graph_node_metrics(node_id,field_code,sort_order,is_external_send) VALUES (?,?,0,1)').run('w4-source', 'w4-flow-in');
  db.prepare('INSERT INTO cp_graph_node_metrics(node_id,field_code,sort_order,is_external_send) VALUES (?,?,0,1)').run('w4-sink', 'w4-flow-out');
  db.prepare('INSERT INTO constraint_rules(target_scope_code,enabled,rule_code) VALUES (?,?,?)').run('*', 1, 'W4-GLOBAL');

  const definition = {
    contract_version: 2,
    balance_kind: 'MATERIAL',
    system_boundary: 'W4 boundary',
    target_basis: 'MASS',
    target_dry_or_wet: 'WET',
    target_actual_or_standard: 'NOT_APPLICABLE',
    applicable_modes: ['continuous'],
    applicable_cycle_phases: ['steady'],
    terms: [
      { field_code: 'w4-flow-in', stream_code: 'feed', boundary_role: 'EXTERNAL_FEED', direction: 'IN', coefficient: 1 },
      { field_code: 'w4-flow-out', stream_code: 'product', boundary_role: 'PRODUCT', direction: 'OUT', coefficient: 1 },
      { field_code: 'w4-inventory', stream_code: 'inventory', boundary_role: 'INVENTORY_ACCUMULATION', direction: 'INTERNAL', coefficient: 1 },
    ],
  };
  db.prepare(`INSERT INTO reconciliation_models
    (id,process_code,name,version,status,contract_version,definition_v2_json,definition_sha256,approved_by,approved_at,requested_by_user_id,approved_by_user_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run('w4-model', processCode, 'W4 balance', 1, 'active', 2,
    JSON.stringify(definition), contentSha256(definition), 'approver', '2026-07-31T00:00:00.000Z', 10, 11);

  db.prepare('INSERT INTO ml_window_feature_schemas(version,schema_hash,deprecated_at) VALUES (?,?,NULL)').run('winfeat.v1', 'w4-schema');
  db.prepare('INSERT INTO ml_model_registry(id,process_code,status,training_metrics_json,validation_json) VALUES (?,?,?,?,?)')
    .run(1, processCode, 'active', JSON.stringify({ window_feature_schema_hash: 'w4-schema' }), '{}');
  db.prepare(`INSERT INTO model_qualifications
    (id,model_registry_id,qualification_status,engineering_complete,evidence_complete,validation_metrics_json,ood_metrics_json,updated_at)
    VALUES (?,?,?,?,?,?,?,?)`).run('w4-qualification', 1, 'QUALIFIED', 1, 1, '{}', '{}', '2026-07-31');
  db.prepare('INSERT INTO model_validation_runs(id,model_registry_id,validation_type,pass,executed_at) VALUES (?,?,?,?,?)')
    .run('w4-ood', 1, 'OOD', 1, '2026-07-31');

  db.prepare('INSERT INTO analysis_tasks(id,process_code) VALUES (?,?)').run(1, processCode);
  const graphHash = contentSha256(computeGraphRevisionContent(db, processCode));
  db.prepare('INSERT INTO artifact_versions(artifact_uid,kind,scope_key,content_sha256,status,created_at) VALUES (?,?,?,?,?,?)')
    .run('artifact:w4-graph', 'GRAPH_REVISION', processCode, graphHash, 'ACTIVE', '2026-07-31');
  db.prepare('INSERT INTO decision_run_manifests(id,task_id,graph_sha256) VALUES (?,?,?)').run(1, 1, graphHash);
  return { processCode };
}

app.whenReady().then(() => {
  let db;
  let succeeded = false;
  try {
    db = createDb();
    const facts = seedReady(db);
    const service = new GraphReadinessService(db, measurementPort());
    const at = '2026-08-01T00:00:00.000Z';
    const report = service.get(facts.processCode, at);
    assert.strictEqual(report.contract, GRAPH_READINESS_CONTRACT);
    assert.strictEqual(report.checks.length, 8);
    assert.strictEqual(report.base_readiness_status, 'READY');
    assert.strictEqual(report.base_summary.total, 5);
    assert.strictEqual(report.advanced_maturity_status, 'READY');
    assert.strictEqual(report.advanced_summary.total, 3);
    assert.strictEqual(report.overall_status, 'READY');
    assert.strictEqual(report.summary.ready, 8);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(report, 'score'), false);
    assert.strictEqual(report.report_sha256, service.get(facts.processCode, at).report_sha256);
    ok('TC62-READY-001 八项检查均由同一工艺作用域事实聚合，输出 READY/WARNING/BLOCKED/NOT_APPLICABLE 而无总分');

    // R14（2026-09-29）：正式衡算模型是休眠后端（界面无入口、用户建不出来）。没有它时衡算项不得判阻断，
    // 修复提示也不得指向不存在的「衡算模型」入口；判据只看流量字段绑定与作用域约束。
    // 回退判据（重新要求有效正式模型）时本段转红：状态会掉成 BLOCKED。
    const savedModel = db.prepare("SELECT * FROM reconciliation_models WHERE id='w4-model'").get();
    db.prepare("DELETE FROM reconciliation_models WHERE id='w4-model'").run();
    const noFormal = service.get(facts.processCode, at).checks.find(check => check.key === 'BALANCE_AND_CONSTRAINTS');
    assert.strictEqual(noFormal.status, 'READY', '没有正式衡算模型时，流量绑定与约束齐全即应 READY');
    assert(!/衡算模型/.test(JSON.stringify(noFormal.remediation)), `修复提示不得指向不存在的衡算模型入口：${JSON.stringify(noFormal.remediation)}`);
    const cols = Object.keys(savedModel);
    db.prepare(`INSERT INTO reconciliation_models (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map(c => savedModel[c]));
    assert.strictEqual(service.get(facts.processCode, at).report_sha256, report.report_sha256, '夹具须恢复原状');
    ok('TC62-READY-001b R14：无正式衡算模型时衡算项不阻断、不指向不存在的入口');

    const keys = report.checks.map(check => check.key);
    assert.deepStrictEqual(
      [...GRAPH_READINESS_BASE_CHECK_KEYS, ...GRAPH_READINESS_ADVANCED_MATURITY_CHECK_KEYS].sort(),
      [...GRAPH_READINESS_CHECK_KEYS].sort(),
    );
    assert.deepStrictEqual(keys, [
      'TOPOLOGY_SCOPE', 'EDGE_CLASSIFICATION', 'MEASUREMENT_BINDING', 'MEASUREMENT_QUALITY',
      'BALANCE_AND_CONSTRAINTS', 'EXTERNAL_GOVERNANCE', 'MODEL_COVERAGE', 'REVISION_HISTORY',
    ]);
    for (const check of report.checks) {
      assert(check.evidence && typeof check.evidence === 'object');
      assert(check.remediation && check.remediation.owner_role);
    }
    ok('TC62-READY-002 每项均带证据对象、影响和责任角色/修复入口');

    const noModelDb = createDb();
    try {
      const noModelFacts = seedReady(noModelDb);
      noModelDb.exec('DELETE FROM model_validation_runs; DELETE FROM model_qualifications; DELETE FROM ml_model_registry;');
      const noModelReport = new GraphReadinessService(noModelDb, measurementPort()).get(noModelFacts.processCode, at);
      const noModelCheck = noModelReport.checks.find(check => check.key === 'MODEL_COVERAGE');
      assert.strictEqual(noModelCheck.status, 'BLOCKED');
      assert.strictEqual(noModelReport.base_readiness_status, 'READY');
      assert.strictEqual(noModelReport.base_summary.ready, 5);
      assert.strictEqual(noModelReport.advanced_maturity_status, 'BLOCKED');
      assert.strictEqual(noModelReport.advanced_summary.blocked, 1);
      assert.strictEqual(noModelReport.overall_status, 'BLOCKED');
    } finally {
      noModelDb.close();
    }
    ok('TC62-READY-003 无模型时模型覆盖仍标阻断，高级成熟度如实反映阻断但基础就绪保持 READY');

    db.prepare('UPDATE field_classification SET classification=\'C\', external_send_allowed=1 WHERE field_code=\'w4-flow-out\'').run();
    const blocked = service.get(facts.processCode, at);
    const outbound = blocked.checks.find(check => check.key === 'EXTERNAL_GOVERNANCE');
    assert.strictEqual(outbound.status, 'BLOCKED');
    assert.strictEqual(blocked.base_readiness_status, 'BLOCKED');
    assert.strictEqual(blocked.advanced_maturity_status, 'READY');
    assert.strictEqual(blocked.overall_status, 'BLOCKED');
    assert.notStrictEqual(blocked.report_sha256, report.report_sha256);
    ok('TC62-READY-004 C 类字段外发开关泄漏时明确 BLOCKED，报告哈希随事实变化');

    assert.throws(() => service.get(''), error => error && error.code === 'PROCESS_CODE_REQUIRED');
    ok('TC62-READY-005 缺失工艺作用域 fail-closed，不生成跨工艺总览');

    const serviceSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'graph-readiness-service.ts'), 'utf8');
    const ipcSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'ipc', 'graph-readiness.ts'), 'utf8');
    const pageSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'pages', 'page-process-graph.js'), 'utf8');
    assert(serviceSource.includes('GRAPH_READINESS_CONTRACT'));
    assert(serviceSource.includes('report_sha256'));
    assert(ipcSource.includes("productionBatchAccessService.assertProcessScope"));
    // Z1 ㊽：就绪度与物理合理性合并为组态视图的「组态检查」，一次看全
    assert(pageSource.includes("gwAction('pg.runConfigCheck')"));
    assert(pageSource.includes('_pgReadinessCheckHtml(readiness.data)') && pageSource.includes('_pgPhysicsCheckHtml(physics.data)'));
    assert(!pageSource.includes('JSON.stringify(check.evidence)'), '检查结果不得再把原始证据 JSON 摆给人看');
    assert(pageSource.includes('data.base_readiness_status'));
    assert(pageSource.includes('data.advanced_maturity_status'));
    assert(pageSource.includes('基础就绪'));
    assert(pageSource.includes('高级能力成熟度'));
    assert(!pageSource.includes('data.overall_status'));
    ok('TC62-READY-006 IPC 过程 ACL、preload/UI 只读入口、分组状态和无总分文案均已接线');

    // Z1 ㊾：组态检查里给人看的说明 / 修复建议 / 检查项名不得夹内部代号（装机实测曾显示「I3 fail-closed」「I2 v2」「特征 schema」「OOD」「G3 工件」）
    const contractSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'shared', 'contracts', 'graph-readiness.ts'), 'utf8');
    const JARGON = /\bI[23]\b|I2 v2|fail-closed|schema|\bOOD\b|\bG3\b|GRAPH_REVISION|revision|manifest/;
    const humanTexts = [serviceSource, contractSource].flatMap(src => [...src.matchAll(/'([^'\n]*[一-鿿][^'\n]*)'/g)].map(m => m[1]));
    const leaked = humanTexts.filter(text => JARGON.test(text));
    assert.deepStrictEqual(leaked, [], `组态检查文案夹内部代号：\n${leaked.join('\n')}`);
    ok('TC62-READY-007 组态检查说明、修复建议与检查项名不夹内部代号');

    console.log(`\nV6.2 W4 TC62-READY passed: ${passed} assertions`);
    succeeded = true;
  } finally {
    if (db) db.close();
    if (succeeded) setTimeout(() => app.exit(0), 100);
  }
}).catch(error => {
  console.error(error && error.stack ? error.stack : error);
  app.exit(1);
});
