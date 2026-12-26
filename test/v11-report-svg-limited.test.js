'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const Database = require('better-sqlite3');

const { contentSha256 } = require('../dist/shared/contracts/canonical-hash');
const { generateLocalEngineReport } = require('../dist/services/local-engine-report-service');
const {
  buildTargetVsActualSvg,
  buildSafetyRangeBulletSvg,
} = require('../dist/services/report-svg-charts');

/**
 * 构造最小真实 SQLite 内存库（覆盖封存报告与本地确定性报告所需表结构）
 * 并通过受控 Module._load 注入 getDatabase，保持产品代码零环境分叉。
 */
function createInMemoryReportDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE analysis_tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_code TEXT NOT NULL,
      task_name TEXT NOT NULL,
      task_type TEXT,
      task_status TEXT DEFAULT 'archived',
      confidentiality_level TEXT DEFAULT 'internal',
      creator_name TEXT,
      created_at TEXT,
      analysis_completed_at TEXT,
      target_summary TEXT,
      constraint_summary TEXT,
      process_code TEXT,
      production_batch_id TEXT,
      objective TEXT
    );
    CREATE TABLE analysis_tasks_archive (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      original_task_id INTEGER NOT NULL,
      task_code TEXT NOT NULL,
      task_name TEXT NOT NULL,
      snapshot_json TEXT
    );
    CREATE TABLE field_dictionary (
      field_code TEXT PRIMARY KEY,
      field_name TEXT,
      process_code TEXT,
      precision_abs REAL,
      safe_range_min REAL,
      safe_range_max REAL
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
    CREATE TABLE task_process_stages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      stage_code TEXT,
      stage_name TEXT
    );
    CREATE TABLE task_process_units (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      unit_code TEXT,
      unit_name TEXT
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
      unit TEXT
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
      unit TEXT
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
  `);
  return db;
}

function loadClosedReportModuleWithDb(db) {
  const originalLoad = Module._load;
  const resolvedClosed = require.resolve('../dist/services/closed-task-report');
  const resolvedEvidence = require.resolve('../dist/services/report-evidence-service');
  const resolvedReident = require.resolve('../dist/services/reidentification-risk-service');
  const resolvedAudit = require.resolve('../dist/repositories/audit-repository');
  for (const key of [resolvedClosed, resolvedEvidence, resolvedReident, resolvedAudit]) {
    delete require.cache[key];
  }
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === '../main/database' || request.endsWith('/main/database') || request.endsWith('\\main\\database')) {
      return { getDatabase: () => db };
    }
    if (request === '../repositories/graph-repository') {
      return { graphRepository: { getField: () => null } };
    }
    if (request === '../repositories/audit-repository') {
      return { auditRepository: { listAuditLogsByTask: () => [] } };
    }
    if (request === './reidentification-risk-service') {
      return { assessReidentification: () => ({ available: false, total_fields: 0, vulnerable_fields: [] }) };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    return require('../dist/services/closed-task-report');
  } finally {
    Module._load = originalLoad;
  }
}

test('B2-6-1 封存报告渲染受限静态 SVG 对照图与安全区间子弹图、保留数据表并通过 SHA-256 防篡改闭环', () => {
  const db = createInMemoryReportDb();
  try {
    const mod = loadClosedReportModuleWithDb(db);
    const closedAt = '2026-12-26 11:00:00';

    db.prepare(`
      INSERT INTO analysis_tasks (id, task_code, task_name, task_type, task_status, confidentiality_level, creator_name, created_at, process_code, production_batch_id)
      VALUES (101, 'TASK-B26-101', '催化裂化收率优化', 'target_achievement', 'archived', 'internal', '张工', '2026-12-26 09:00:00', 'PROC_A', 'BATCH_01')
    `).run();

    db.prepare(`
      INSERT INTO field_dictionary (field_code, field_name, process_code, precision_abs, safe_range_min, safe_range_max)
      VALUES
        ('TEMP_REACTOR', '反应温度', 'PROC_A', 0.5, 480.0, 510.0),
        ('PRESS_TOP', '塔顶压力', 'PROC_A', 0.01, 0.15, 0.35),
        ('YIELD_MAIN', '主产品收率', 'PROC_A', 0.1, NULL, NULL),
        ('STAGE_CONV', '一段转化率', 'PROC_A', 0.1, NULL, NULL)
    `).run();

    db.prepare(`INSERT INTO task_process_stages (id, task_id, stage_code, stage_name) VALUES (1, 101, 'S1', '反应段')`).run();
    db.prepare(`INSERT INTO task_process_units (id, task_id, unit_code, unit_name) VALUES (1, 101, 'U1', '主反应器')`).run();

    // 一条在安全区间内，一条越限，验证子弹图同时渲染并按 precision_abs 格式化
    db.prepare(`
      INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, setpoint_value, actual_value, unit)
      VALUES
        (101, 1, 1, 'TEMP_REACTOR', '反应温度', 495.04, 492.46, '℃'),
        (101, 1, 1, 'PRESS_TOP', '塔顶压力', 0.251, 0.384, 'MPa')
    `).run();

    // 产品目标 vs 实测 + 阶段目标 vs 当前
    db.prepare(`
      INSERT INTO task_product_result_values (task_id, field_code, field_name, current_value_number, target_value_number, actual_value_number, unit)
      VALUES (101, 'YIELD_MAIN', '主产品收率', 84.12, 86.04, 85.46, '%')
    `).run();
    db.prepare(`
      INSERT INTO task_stage_result_values (task_id, task_process_stage_id, result_code, result_name, current_value_number, target_value_number, unit)
      VALUES (101, 1, 'STAGE_CONV', '一段转化率', 71.24, 73.04, '%')
    `).run();

    const seal = db.transaction(() => mod.captureClosedReport(101, closedAt))();
    assert.equal(seal.sha256, contentSha256(seal.data));

    const zhHtml = seal.data.zh;
    const enHtml = seal.data.en;

    // 1) 两类静态 SVG 图表均渲染
    const zhSvgs = zhHtml.match(/<svg\b[^>]*>[\s\S]*?<\/svg>/g) || [];
    const enSvgs = enHtml.match(/<svg\b[^>]*>[\s\S]*?<\/svg>/g) || [];
    assert.equal(zhSvgs.length, 2, '中文封存报告应渲染安全区间子弹图与目标对照图两张 SVG');
    assert.equal(enSvgs.length, 2, '英文封存报告应渲染两张 SVG');

    for (const svg of [...zhSvgs, ...enSvgs]) {
      assert.equal(mod.isAllowedStaticSvg(svg), true, '生成的 SVG 必须通过严格静态子集校验');
      assert.doesNotMatch(svg, /<script|foreignObject|onload=|onerror=|javascript:|https?:|data:|xlink:href|href=|url\(/i);
    }

    // 2) 完整保留原有数据表且按 precision_abs 格式化
    assert.match(zhHtml, /<h3>工艺参数<\/h3><table>/);
    assert.match(zhHtml, /<h3>产品质量<\/h3><table>/);
    assert.match(zhHtml, /<h3>工艺参数安全区间子弹图<\/h3><svg /);
    assert.match(zhHtml, /<h3>目标值与实测值对照图<\/h3><svg /);
    assert.ok(zhHtml.includes('492.5') && zhHtml.includes('495.0'), 'precision_abs=0.5 应格式化为 1 位小数');
    assert.ok(zhHtml.includes('0.38') && zhHtml.includes('[越限]'), '越限工艺参数应在子弹图标注 [越限]');
    assert.ok(zhHtml.includes('85.5') && zhHtml.includes('86.0'), '产品收率对照图应按 precision_abs=0.1 格式化');

    // 3) 写入归档表并通过 readClosedReport SHA-256 防篡改闭环
    db.prepare(`
      INSERT INTO analysis_tasks_archive (original_task_id, task_code, task_name, snapshot_json)
      VALUES (101, 'TASK-B26-101', '催化裂化收率优化', ?)
    `).run(JSON.stringify({ archived_at: closedAt, closed_report: seal }));

    const readZh = mod.readClosedReport(101, 'zh');
    assert.equal(readZh.sha256, seal.sha256);
    assert.equal(readZh.html, zhHtml);

    const readEn = mod.readClosedReport(101, 'en');
    assert.equal(readEn.sha256, seal.sha256);
    assert.equal(readEn.html, enHtml);
  } finally {
    db.close();
  }
});

test('B2-6-2 注入 <script> / onload= / <foreignObject> / 外链 URI 或非法 HTML 立即抛出 REPORT_SNAPSHOT_INVALID', () => {
  const db = createInMemoryReportDb();
  try {
    const mod = loadClosedReportModuleWithDb(db);
    const closedAt = '2026-12-26 11:30:00';
    db.prepare(`
      INSERT INTO analysis_tasks (id, task_code, task_name, task_type, task_status, process_code)
      VALUES (202, 'TASK-B26-202', '安全注入拦截测试', 'target_achievement', 'archived', 'PROC_SEC')
    `).run();

    const payloads = [
      {
        name: 'SVG 内注入 <script>',
        html: '<h1>T</h1><svg viewBox="0 0 100 40" width="100" height="40" role="img" aria-label="ok"><script>alert(1)</script></svg><section>end</section>',
      },
      {
        name: 'SVG 属性注入 onload=',
        html: '<h1>T</h1><svg viewBox="0 0 100 40" width="100" height="40" onload="alert(1)"><rect x="0" y="0" width="10" height="10" fill="#000"/></svg><section>end</section>',
      },
      {
        name: 'SVG 子元素注入 onerror=',
        html: '<h1>T</h1><svg viewBox="0 0 100 40" width="100" height="40"><rect x="0" y="0" width="10" height="10" fill="#000" onerror="alert(1)"/></svg><section>end</section>',
      },
      {
        name: 'SVG 内注入 <foreignObject>',
        html: '<h1>T</h1><svg viewBox="0 0 100 40" width="100" height="40"><foreignObject width="50" height="20"><p>x</p></foreignObject></svg><section>end</section>',
      },
      {
        name: 'SVG 内注入外链 https:// URI',
        html: '<h1>T</h1><svg viewBox="0 0 100 40" width="100" height="40"><a href="https://evil.example"><text x="1" y="10" fill="#000">x</text></a></svg><section>end</section>',
      },
      {
        name: 'SVG 内注入 xlink:href / image',
        html: '<h1>T</h1><svg viewBox="0 0 100 40" width="100" height="40"><image xlink:href="http://evil.example/a.png" width="10" height="10"/></svg><section>end</section>',
      },
      {
        name: 'SVG 内注入 javascript: / data: / url()',
        html: '<h1>T</h1><svg viewBox="0 0 100 40" width="100" height="40"><rect x="0" y="0" width="10" height="10" fill="url(#x)"/></svg><section>end</section>',
      },
      {
        name: 'SVG 文本节点注入 data: URI',
        html: '<h1>T</h1><svg viewBox="0 0 100 40" width="100" height="40"><text x="1" y="10" fill="#000">data:text/html,evil</text></svg><section>end</section>',
      },
      {
        name: '不扩大全局 HTML 白名单（拒绝 <div> 与 <img>）',
        html: '<h1>T</h1><div>unsafe</div><section>end</section>',
      },
    ];

    const insertArchive = db.prepare(`
      INSERT OR REPLACE INTO analysis_tasks_archive (id, original_task_id, task_code, task_name, snapshot_json)
      VALUES (1, 202, 'TASK-B26-202', '安全注入拦截测试', ?)
    `);

    for (const p of payloads) {
      // 即便攻击者连同 SHA-256 一并重算，staticDocument 也必须拦截
      const data = {
        schema: 'gongzhice-closed-report-v1',
        task_id: 202,
        task_code: 'TASK-B26-202',
        task_name: '安全注入拦截测试',
        closed_at: closedAt,
        zh: p.html,
        en: '<h1>T</h1><section>end</section>',
        evidence_sha256: 'c'.repeat(64),
      };
      const snapshot = JSON.stringify({
        archived_at: closedAt,
        closed_report: { data, sha256: contentSha256(data) },
      });
      insertArchive.run(snapshot);

      assert.throws(
        () => mod.readClosedReport(202, 'zh'),
        /REPORT_SNAPSHOT_INVALID/,
        `必须拦截：${p.name}`,
      );
    }
  } finally {
    db.close();
  }
});

test('B2-6-3 诚实降级：缺少目标/实测或缺少安全上下限时显式跳过对应图形，绝不伪造区间或瀑布图', () => {
  // 纯函数级边界检查
  assert.equal(buildTargetVsActualSvg([], 'zh'), null);
  assert.equal(
    buildTargetVsActualSvg([{ label: 'X', target: Number.NaN, actual: 10, targetDisplay: 'NaN', actualDisplay: '10', actualKind: 'actual' }], 'zh'),
    null,
  );
  assert.equal(buildSafetyRangeBulletSvg([], 'zh'), null);
  assert.equal(
    buildSafetyRangeBulletSvg([{ label: '无有效区间', safeMin: 100, safeMax: 100, safeMinDisplay: '100', safeMaxDisplay: '100', actual: 100, actualDisplay: '100' }], 'zh'),
    null,
    'safeMin >= safeMax 时必须跳过，绝不伪造区间',
  );
  assert.equal(
    buildSafetyRangeBulletSvg([{ label: '反向区间', safeMin: 200, safeMax: 100, safeMinDisplay: '200', safeMaxDisplay: '100', actual: 150, actualDisplay: '150' }], 'zh'),
    null,
  );

  // 封存报告全流程检查：仅有实测值无目标值、仅有工艺参数无安全上下限时，零 <svg> 输出
  const db = createInMemoryReportDb();
  try {
    const mod = loadClosedReportModuleWithDb(db);
    db.prepare(`
      INSERT INTO analysis_tasks (id, task_code, task_name, task_type, task_status, process_code)
      VALUES (303, 'TASK-B26-303', '缺区间与缺目标任务', 'target_achievement', 'archived', 'PROC_EMPTY')
    `).run();
    db.prepare(`
      INSERT INTO field_dictionary (field_code, field_name, process_code, precision_abs, safe_range_min, safe_range_max)
      VALUES ('P_NOLIMIT', '无安全限温度', 'PROC_EMPTY', 0.1, NULL, NULL)
    `).run();
    db.prepare(`
      INSERT INTO task_process_metric_values (task_id, field_code, field_name, setpoint_value, actual_value, unit)
      VALUES (303, 'P_NOLIMIT', '无安全限温度', 450, 452, '℃')
    `).run();
    db.prepare(`
      INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number, unit)
      VALUES (303, 'Y_NOTARGET', '无目标收率', 88.2, '%')
    `).run();

    const seal = db.transaction(() => mod.captureClosedReport(303, '2026-12-26 12:00:00'))();
    assert.ok(!seal.data.zh.includes('<svg'), '缺少安全上下限和目标值时不应输出任何 <svg>');
    assert.ok(!seal.data.zh.includes('SHAP'), '无逐样本分解时绝不输出 SHAP 瀑布图');
    assert.ok(!seal.data.zh.includes('置信带'), '无区间模型时绝不伪造置信带');
    assert.ok(seal.data.zh.includes('无安全限温度') && seal.data.zh.includes('88.2'), '数据表应完整保留');
  } finally {
    db.close();
  }
});

test('B2-6-4 本地确定性报告引擎：保持 local_deterministic 与 llmUsed=false，有数据输出安全 SVG，无数据优雅降级', () => {
  const db = createInMemoryReportDb();
  try {
    const mod = loadClosedReportModuleWithDb(db);

    // 场景 A：完整结构化数据
    db.prepare(`
      INSERT INTO analysis_tasks (id, task_code, task_name, task_type, task_status, process_code, objective)
      VALUES (401, 'TASK-LOCAL-401', '本地离线报告含图任务', 'optimization', 'draft', 'PROC_LOC', '稳压提收率')
    `).run();
    db.prepare(`
      INSERT INTO field_dictionary (field_code, field_name, process_code, precision_abs, safe_range_min, safe_range_max)
      VALUES
        ('LOC_TEMP', '炉膛温度', 'PROC_LOC', 0.5, 470, 500),
        ('LOC_YIELD', '轻油收率', 'PROC_LOC', 0.1, NULL, NULL)
    `).run();
    db.prepare(`
      INSERT INTO task_process_metric_values (task_id, field_code, field_name, setpoint_value, actual_value, unit)
      VALUES (401, 'LOC_TEMP', '炉膛温度', 485.0, 488.46, '℃')
    `).run();
    db.prepare(`
      INSERT INTO task_product_result_values (task_id, field_code, field_name, target_value_number, actual_value_number, unit)
      VALUES (401, 'LOC_YIELD', '轻油收率', 65.0, 64.26, '%')
    `).run();

    const reportFull = generateLocalEngineReport(401, { language: 'zh', db });
    assert.equal(reportFull.mode, 'local_deterministic');
    assert.equal(reportFull.llmUsed, false);
    assert.equal(reportFull.chapters.length, 6);
    assert.ok(Array.isArray(reportFull.charts));
    assert.equal(reportFull.charts.length, 2, '应生成对照图与安全区间子弹图');

    for (const chart of reportFull.charts) {
      assert.equal(mod.isAllowedStaticSvg(chart.svg), true, `本地报告图表 ${chart.kind} 必须通过受限静态 SVG 校验`);
    }
    const bullet = reportFull.charts.find(c => c.kind === 'safety_range_bullet');
    const targetChart = reportFull.charts.find(c => c.kind === 'target_vs_actual');
    assert.ok(bullet && bullet.svg.includes('488.5') && bullet.svg.includes('[区间内]'));
    assert.ok(targetChart && targetChart.svg.includes('64.3') && targetChart.svg.includes('65.0'));

    // 显式记录 SHAP 与置信带跳过原因
    assert.ok(reportFull.skippedCharts.some(s => s.kind === 'shap_waterfall'));
    assert.ok(reportFull.skippedCharts.some(s => s.kind === 'confidence_band'));

    // 场景 B：最小任务（无参数、无产品结果、无安全区间）优雅降级
    db.prepare(`
      INSERT INTO analysis_tasks (id, task_code, task_name, task_type, task_status, process_code)
      VALUES (402, 'TASK-LOCAL-402', '最小空任务', 'optimization', 'draft', 'PROC_EMPTY_2')
    `).run();

    const reportEmpty = generateLocalEngineReport(402, { language: 'en', db });
    assert.equal(reportEmpty.mode, 'local_deterministic');
    assert.equal(reportEmpty.llmUsed, false);
    assert.equal(reportEmpty.chapters.length, 6);
    assert.deepEqual(reportEmpty.charts, []);
    assert.ok(reportEmpty.skippedCharts.some(s => s.kind === 'target_vs_actual'));
    assert.ok(reportEmpty.skippedCharts.some(s => s.kind === 'safety_range_bullet'));
    assert.ok(reportEmpty.skippedCharts.some(s => s.kind === 'shap_waterfall'));
    assert.ok(reportEmpty.skippedCharts.some(s => s.kind === 'confidence_band'));
  } finally {
    db.close();
  }
});
