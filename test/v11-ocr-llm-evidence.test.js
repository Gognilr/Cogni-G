'use strict';

/**
 * 工智策 v1.1 · B2-4 工作包单测（OPT-10：OCR 同行多框聚类候选与 LLM 原文高亮核准）
 *
 * 覆盖：
 * 1. OCR 分离三框表格（字段/位号框 + 数值框 + 单位框）按同行空间坐标聚类重组并保留源框坐标证据与人工核准语义；
 * 2. OCR 同行多列互不串行、跨行不串配、跨空列护栏防错配、旧单框直匹兼容、低置信度阻断与冲突读数检测；
 * 3. OCR 与 LLM 统一复用 B2-3 数值解析守卫（半定量 `<0.01`/未检出 `ND`/坏点 `Bad`/逗号小数 `12,5`/带不确定度 `12.4±0.2` 不冒充精确读数）；
 * 4. LLM 自然语言复句工单日志候选识别与精确字符偏移原文高亮锚点；
 * 5. LLM 上下文反例防线全覆盖：相邻行/相邻参数同值串用、否定词/未执行语境、历史值/目标值/计划值/报警上限/相对增量、错单位/未声明换算；
 * 6. 安全红线：`extractFromText({ allowCloud: true })` 硬拒并抛出 `CLOUD_EXTRACT_NOT_ALLOWED`，零网络出站。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

let activeDb = null;

const stubModule = (modulePath, exports) => {
  const id = require.resolve(modulePath);
  require.cache[id] = { id, filename: id, loaded: true, exports };
};

const electronExports = {
  app: { isPackaged: false, getPath: () => os.tmpdir() },
  ipcMain: { handle: () => {}, removeHandler: () => {} },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  BrowserWindow: class {},
};
stubModule('electron', electronExports);
require.cache['electron'] = { id: 'electron', filename: 'electron', loaded: true, exports: electronExports };

stubModule('../dist/main/logger', {
  makeLogger: () => ({ info() {}, debug() {}, warn() {}, error() {} }),
});
stubModule('../dist/main/database', {
  getDatabase: () => {
    if (!activeDb) throw new Error('测试数据库尚未初始化');
    return activeDb;
  },
});

const { industrialQuantityService } = require('../dist/services/industrial-quantity-service');
const { matchOcrBlocks } = require('../dist/services/ocr-match-service');
const {
  buildLocalTextRecognitionPreview,
  extractFromText,
} = require('../dist/services/llm-extract-service');

function makeBox(x1, y1, x2, y2) {
  return [[x1, y1], [x2, y1], [x2, y2], [x1, y2]];
}

function makeRecognitionDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE analysis_tasks (
      id INTEGER PRIMARY KEY,
      process_code TEXT
    );
    CREATE TABLE field_dictionary (
      field_code TEXT PRIMARY KEY,
      field_name TEXT NOT NULL,
      unit TEXT,
      standard_field_type TEXT,
      process_code TEXT,
      aliases_json TEXT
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
      dimension TEXT,
      convertible INTEGER NOT NULL DEFAULT 1,
      pack_id TEXT NOT NULL DEFAULT 'builtin'
    );
    CREATE TABLE task_process_metric_values (
      id INTEGER PRIMARY KEY,
      task_id INTEGER NOT NULL,
      field_code TEXT NOT NULL,
      field_name TEXT NOT NULL,
      unit TEXT
    );
    CREATE TABLE task_stage_result_values (
      id INTEGER PRIMARY KEY,
      task_id INTEGER NOT NULL,
      result_code TEXT NOT NULL,
      result_name TEXT NOT NULL,
      unit TEXT
    );
    CREATE TABLE task_product_result_values (
      id INTEGER PRIMARY KEY,
      task_id INTEGER NOT NULL,
      field_code TEXT NOT NULL,
      field_name TEXT NOT NULL,
      unit TEXT
    );
    CREATE TABLE task_raw_material_metric_values (
      id INTEGER PRIMARY KEY,
      task_id INTEGER NOT NULL,
      field_code TEXT NOT NULL,
      field_name TEXT NOT NULL,
      unit TEXT
    );
    CREATE TABLE cp_graph_nodes (
      node_id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      node_code TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      process_code TEXT NOT NULL
    );
  `);

  // 量纲与单位基准
  db.exec(`
    INSERT INTO field_type_dimensions (standard_field_type, m_exp, l_exp, t_exp, theta_exp, n_exp, dimensionless, pack_id) VALUES
      ('temperature', 0, 0, 0, 1, 0, 0, 'builtin'),
      ('pressure', 1, -1, -2, 0, 0, 0, 'builtin'),
      ('mass_flow', 1, 0, -1, 0, 0, 0, 'builtin'),
      ('dimensionless', 0, 0, 0, 0, 0, 1, 'builtin');

    INSERT INTO unit_conversions (from_unit, to_unit, factor, offset, dimension, pack_id) VALUES
      ('c', 'k', 1, 273.15, 'temperature', 'builtin'),
      ('k', 'k', 1, 0, 'temperature', 'builtin'),
      ('mpa', 'pa', 1000000, 0, 'pressure', 'builtin'),
      ('kpa', 'pa', 1000, 0, 'pressure', 'builtin'),
      ('pa', 'pa', 1, 0, 'pressure', 'builtin'),
      ('t/h', 'kg/s', 0.2777777778, 0, 'mass_flow', 'builtin'),
      ('kg/h', 'kg/s', 0.0002777778, 0, 'mass_flow', 'builtin');

    INSERT INTO units (unit_code, dimension, convertible, pack_id) VALUES
      ('%', 'dimensionless', 0, 'builtin'),
      ('ppm', 'dimensionless', 0, 'builtin');
  `);

  // 任务与字段作用域
  db.exec(`
    INSERT INTO analysis_tasks (id, process_code) VALUES (1, 'b24_proc');

    INSERT INTO field_dictionary (field_code, field_name, unit, standard_field_type, process_code, aliases_json) VALUES
      ('TI-1001', '加热炉出口温度', '℃', 'temperature', 'b24_proc', '["炉出口温度","F101出口温度"]'),
      ('TI-1002', '塔顶温度', '℃', 'temperature', 'b24_proc', '["分馏塔顶温度"]'),
      ('PI-2001', '塔顶压力', 'MPa', 'pressure', 'b24_proc', '["分馏塔顶压力"]'),
      ('FI-3001', '进料流量', 't/h', 'mass_flow', 'b24_proc', '["原料进料量"]'),
      ('AI-4001', '硫含量', '%', 'dimensionless', 'b24_proc', '["产品硫含量"]'),
      ('AI-4002', '产品收率', '%', 'dimensionless', 'b24_proc', '["收率"]');

    INSERT INTO task_process_metric_values (id, task_id, field_code, field_name, unit) VALUES
      (101, 1, 'TI-1001', '加热炉出口温度', '℃'),
      (102, 1, 'TI-1002', '塔顶温度', '℃'),
      (103, 1, 'PI-2001', '塔顶压力', 'MPa'),
      (104, 1, 'FI-3001', '进料流量', 't/h');

    INSERT INTO task_product_result_values (id, task_id, field_code, field_name, unit) VALUES
      (201, 1, 'AI-4001', '硫含量', '%'),
      (202, 1, 'AI-4002', '产品收率', '%');
  `);

  return db;
}

function setupDb() {
  activeDb = makeRecognitionDb();
  industrialQuantityService.clearCache();
}

// ─── 1. OCR 同行多框聚类与证据保留 ────────────────────────────────────────────

test('OCR 分离三框表格可按同行空间坐标正确重组候选并保留源框高亮证据与人工核准语义', () => {
  setupDb();
  const blocks = [
    // 第 1 行（轻微纵坐标抖动，仍在行高容差内）
    { text: '加热炉出口温度', box: makeBox(10, 10, 150, 32), confidence: 0.96 },
    { text: '485.2', box: makeBox(190, 13, 250, 35), confidence: 0.94 },
    { text: '℃', box: makeBox(270, 14, 298, 30), confidence: 0.91 },
    // 第 2 行（改用 bbox 形式传参）
    { text: '塔顶压力', bbox: [10, 56, 110, 78], confidence: 0.95 },
    { text: '1.25', bbox: [190, 58, 245, 80], confidence: 0.97 },
    { text: 'MPa', bbox: [270, 58, 315, 78], confidence: 0.93 },
    // 第 3 行（位号框 + 千分位数值框 + 单位框）
    { text: 'FI-3001', box: makeBox(10, 102, 95, 124), confidence: 0.92 },
    { text: '1,250.5', box: makeBox(190, 104, 265, 126), confidence: 0.95 },
    { text: 't/h', box: makeBox(275, 104, 310, 124), confidence: 0.90 },
  ];

  const candidates = matchOcrBlocks(blocks, 1);
  assert.equal(candidates.length, 3, '应重组为 3 条候选，而非拆散为 9 条未识别框');

  const [c1, c2, c3] = candidates;
  assert.equal(c1.target?.field_code, 'TI-1001');
  assert.equal(c1.value, 485.2);
  assert.equal(c1.source_unit, '℃');
  assert.equal(c1.block_reason, null);
  assert.equal(c1.match_mode, 'row_cluster');
  assert.equal(c1.requires_manual_approval, true);
  assert.equal(c1.review_status, 'ready_for_manual_approval');
  assert.equal(c1.confidence, 0.91, '多框组合置信度应保守取各参与框最小值');
  assert.equal(c1.source_boxes.length, 3);
  assert.deepEqual(c1.source_boxes.map(b => b.role), ['label', 'value', 'unit']);
  assert.deepEqual(c1.source_boxes.map(b => b.block_index), [0, 1, 2]);
  assert.deepEqual(c1.source_boxes[1].bbox, [190, 13, 250, 35]);

  assert.equal(c2.target?.field_code, 'PI-2001');
  assert.equal(c2.value, 1.25);
  assert.equal(c2.source_unit, 'MPa');
  assert.equal(c2.block_reason, null);
  assert.equal(c2.match_mode, 'row_cluster');
  assert.equal(c2.source_boxes.length, 3);
  assert.equal(c2.source_boxes[0].box.length, 4, 'bbox 传参也应保留完整四点多边形坐标');

  assert.equal(c3.target?.field_code, 'FI-3001');
  assert.equal(c3.value, 1250.5);
  assert.equal(c3.source_unit, 't/h');
  assert.equal(c3.block_reason, null);
  assert.equal(c3.match_mode, 'row_cluster');
});

test('OCR 同行多列互不串行、跨行与空列不串配，且兼容四框位号+名称与旧单框直匹', () => {
  setupDb();
  const blocks = [
    // 第 1 行：同行双列（左右两组三框并排）
    { text: '加热炉出口温度', box: makeBox(10, 10, 140, 32), confidence: 0.95 },
    { text: '485.2', box: makeBox(160, 10, 210, 32), confidence: 0.95 },
    { text: '℃', box: makeBox(220, 10, 245, 32), confidence: 0.95 },
    { text: '塔顶压力', box: makeBox(320, 10, 400, 32), confidence: 0.96 },
    { text: '1.25', box: makeBox(420, 10, 465, 32), confidence: 0.94 },
    { text: 'MPa', box: makeBox(475, 10, 515, 32), confidence: 0.93 },

    // 第 2 行：左列参数缺少数值与单位，右列仅有裸数值与单位（跨空列护栏须阻断跨列错配）
    { text: '塔顶温度', box: makeBox(10, 56, 100, 78), confidence: 0.95 },
    { text: '180.0', box: makeBox(420, 56, 470, 78), confidence: 0.95 },
    { text: '℃', box: makeBox(475, 56, 505, 78), confidence: 0.95 },

    // 第 3 行：四框 [位号] [中文名] [数值] [单位]
    { text: 'FI-3001', box: makeBox(10, 102, 85, 124), confidence: 0.94 },
    { text: '进料流量', box: makeBox(95, 102, 160, 124), confidence: 0.94 },
    { text: '128.4', box: makeBox(180, 102, 235, 124), confidence: 0.94 },
    { text: 't/h', box: makeBox(245, 102, 280, 124), confidence: 0.94 },

    // 第 4 行：旧单框直匹兼容（含无坐标旧测试格式）
    { text: '产品收率: 96.2 %', box: makeBox(10, 148, 220, 170), confidence: 0.92 },
  ];

  const candidates = matchOcrBlocks(blocks, 1);

  const furnace = candidates.find(c => c.target?.field_code === 'TI-1001');
  const pressure = candidates.find(c => c.target?.field_code === 'PI-2001');
  const topTemp = candidates.find(c => c.target?.field_code === 'TI-1002');
  const feed = candidates.find(c => c.target?.field_code === 'FI-3001');
  const yieldCand = candidates.find(c => c.target?.field_code === 'AI-4002');

  assert.equal(furnace?.value, 485.2);
  assert.equal(furnace?.source_unit, '℃');
  assert.equal(furnace?.block_reason, null);

  assert.equal(pressure?.value, 1.25);
  assert.equal(pressure?.source_unit, 'MPa');
  assert.equal(pressure?.block_reason, null);

  assert.equal(topTemp, undefined, '第 2 行左列缺值时不得跨过空列窃取右列的 180.0 ℃');

  assert.equal(feed?.value, 128.4);
  assert.equal(feed?.source_unit, 't/h');
  assert.equal(feed?.block_reason, null);
  assert.equal(feed?.source_boxes.length, 4);

  assert.equal(yieldCand?.value, 96.2);
  assert.equal(yieldCand?.source_unit, '%');
  assert.equal(yieldCand?.match_mode, 'single_block');
  assert.equal(yieldCand?.block_reason, null);
});

test('OCR 严格复用 B2-3 数值解析守卫：半定量、未检出、坏点、逗号小数与不确定度不冒充精确读数', () => {
  setupDb();
  const blocks = [
    // <0.01 %
    { text: '硫含量', box: makeBox(10, 10, 100, 30), confidence: 0.95 },
    { text: '<0.01', box: makeBox(140, 10, 200, 30), confidence: 0.95 },
    { text: '%', box: makeBox(220, 10, 240, 30), confidence: 0.95 },
    // ND %
    { text: '产品收率', box: makeBox(10, 50, 100, 70), confidence: 0.95 },
    { text: 'ND', box: makeBox(140, 50, 180, 70), confidence: 0.95 },
    { text: '%', box: makeBox(220, 50, 240, 70), confidence: 0.95 },
    // Bad ℃
    { text: '塔顶温度', box: makeBox(10, 90, 100, 110), confidence: 0.95 },
    { text: 'Bad', box: makeBox(140, 90, 185, 110), confidence: 0.95 },
    { text: '℃', box: makeBox(220, 90, 245, 110), confidence: 0.95 },
    // 欧式逗号小数 12,5 t/h
    { text: '进料流量', box: makeBox(10, 130, 100, 150), confidence: 0.95 },
    { text: '12,5', box: makeBox(140, 130, 190, 150), confidence: 0.95 },
    { text: 't/h', box: makeBox(220, 130, 255, 150), confidence: 0.95 },
    // 带不确定度读数 12.4±0.2 ℃
    { text: '加热炉出口温度', box: makeBox(10, 170, 130, 190), confidence: 0.95 },
    { text: '12.4±0.2', box: makeBox(140, 170, 215, 190), confidence: 0.95 },
    { text: '℃', box: makeBox(220, 170, 245, 190), confidence: 0.95 },
  ];

  const candidates = matchOcrBlocks(blocks, 1);
  assert.equal(candidates.length, 5);
  const expectedStatuses = ['below_lod', 'not_detected', 'sensor_fault', 'ambiguous_decimal_comma', 'uncertain_reading'];
  candidates.forEach((cand, idx) => {
    assert.equal(cand.value, null, `第 ${idx + 1} 行特殊值不得冒充精确数值`);
    assert.equal(cand.block_reason, 'NON_EXACT_VALUE');
    assert.equal(cand.review_status, 'blocked');
    assert.equal(cand.requires_manual_approval, true);
    assert.equal(cand.industrial_value?.trainable_numeric, false);
    assert.equal(cand.industrial_value?.status, expectedStatuses[idx]);
    assert.equal(cand.source_boxes.length, 3);
  });
});

test('OCR 任一参与框低置信度时降级阻断为 LOW_OCR_CONFIDENCE，且同字段冲突读数被拦截', () => {
  setupDb();
  const lowConf = matchOcrBlocks([
    { text: '加热炉出口温度', box: makeBox(10, 10, 140, 30), confidence: 0.96 },
    { text: '485.2', box: makeBox(160, 10, 220, 30), confidence: 0.72 },
    { text: '℃', box: makeBox(240, 10, 265, 30), confidence: 0.95 },
  ], 1);
  assert.equal(lowConf.length, 1);
  assert.equal(lowConf[0].block_reason, 'LOW_OCR_CONFIDENCE');
  assert.equal(lowConf[0].review_status, 'blocked');
  assert.equal(lowConf[0].confidence, 0.72);

  const conflict = matchOcrBlocks([
    { text: '加热炉出口温度', box: makeBox(10, 10, 140, 30), confidence: 0.95 },
    { text: '485.2', box: makeBox(160, 10, 220, 30), confidence: 0.95 },
    { text: '℃', box: makeBox(240, 10, 265, 30), confidence: 0.95 },
    { text: '加热炉出口温度', box: makeBox(10, 60, 140, 80), confidence: 0.95 },
    { text: '492.0', box: makeBox(160, 60, 220, 80), confidence: 0.95 },
    { text: '℃', box: makeBox(240, 60, 265, 80), confidence: 0.95 },
  ], 1);
  assert.equal(conflict.length, 2);
  assert.equal(conflict[0].block_reason, 'CONFLICTING_READINGS');
  assert.equal(conflict[1].block_reason, 'CONFLICTING_READINGS');
});

// ─── 2. LLM 自然语言复句识别与原文高亮锚点 ────────────────────────────────────

test('LLM 自然语言复句工单日志可提取有效实测候选并给出精确原文高亮锚点', () => {
  setupDb();
  const originalText = [
    '08:30 巡检未见异常，加热炉出口温度稳定在 485.2 ℃，同时塔顶压力实测为 1.25 MPa。',
    '早班交接：进料流量由 110.0 t/h 升至 125.5 t/h，产品收率实测 96.4%。',
  ].join('\n');

  const rawLlmOutput = JSON.stringify({
    events: [],
    values: [
      { field_name: '加热炉出口温度', value: 485.2, unit: '℃' },
      { field_name: '塔顶压力', value: 1.25, unit: 'MPa' },
      { field_name: '进料流量', value: 125.5, unit: 't/h' },
      { field_name: '产品收率', value: 96.4, unit: '%' },
      // 同句中的变化前历史值 110.0 t/h 必须被识别为历史值阻断，且不能污染 125.5 t/h
      { field_name: '进料流量', value: 110.0, unit: 't/h' },
    ],
  });

  const preview = buildLocalTextRecognitionPreview(rawLlmOutput, originalText, 1);
  assert.equal(preview.parse_ok, true);
  assert.equal(preview.values.length, 5);

  const [vTemp, vPress, vFeedNow, vYield, vFeedPrev] = preview.values;

  for (const [cand, expectedCode, expectedLine] of [
    [vTemp, 'TI-1001', 1],
    [vPress, 'PI-2001', 1],
    [vFeedNow, 'FI-3001', 2],
    [vYield, 'AI-4002', 2],
  ]) {
    assert.equal(cand.evidence.block_reason, null, `${expectedCode} 应通过语义核验`);
    assert.equal(cand.evidence.review_status, 'ready_for_manual_approval');
    assert.equal(cand.evidence.requires_manual_approval, true);
    assert.equal(cand.field_match?.field_code, expectedCode);
    const anchor = cand.evidence.highlight_anchor;
    assert.ok(anchor, `${expectedCode} 必须携带原文高亮锚点`);
    assert.equal(anchor.line_number, expectedLine);
    assert.equal(originalText.slice(anchor.start, anchor.end), anchor.text);
    assert.equal(originalText.slice(anchor.clause_start, anchor.clause_end), anchor.clause_text);
    assert.ok(anchor.value_start < anchor.value_end);
  }

  // "由 110.0 t/h" 属于变更前历史值，必须阻断且不把 125.5 t/h 误标为冲突
  assert.equal(vFeedPrev.evidence.block_reason, 'NON_ACTUAL_CONTEXT');
  assert.equal(vFeedPrev.evidence.review_status, 'blocked');
  assert.equal(vFeedPrev.field_match, null);
  assert.ok(vFeedPrev.evidence.context_flags?.includes('historical'));
  assert.equal(
    originalText.slice(vFeedPrev.evidence.highlight_anchor.start, vFeedPrev.evidence.highlight_anchor.end),
    vFeedPrev.evidence.highlight_anchor.text,
  );
});

// ─── 3. LLM 四类上下文反例防线全验证 ─────────────────────────────────────────

test('反例防线 (a)：相邻行与相邻参数同值串用必须被阻断（CROSS_PARAMETER_VALUE）', () => {
  setupDb();

  // 相邻行同值串用
  const textAdjLines = '加热炉出口温度实测 180 ℃\n塔顶温度待现场复核';
  const resLines = buildLocalTextRecognitionPreview(JSON.stringify({
    events: [],
    values: [{ field_name: '塔顶温度', value: 180, unit: '℃' }],
  }), textAdjLines, 1);
  assert.equal(resLines.values[0].evidence.block_reason, 'CROSS_PARAMETER_VALUE');
  assert.equal(resLines.values[0].evidence.review_status, 'blocked');
  assert.equal(resLines.values[0].field_match, null);
  assert.ok(resLines.values[0].evidence.context_flags?.includes('cross_parameter'));
  assert.ok(resLines.values[0].evidence.highlight_anchor?.text.includes('180'));

  // 同行相邻子句同值串用
  const textAdjClause = '巡检记录：加热炉出口温度为 180 ℃，塔顶温度暂未记录。';
  const resClause = buildLocalTextRecognitionPreview(JSON.stringify({
    events: [],
    values: [{ field_name: '塔顶温度', value: 180, unit: '℃' }],
  }), textAdjClause, 1);
  assert.equal(resClause.values[0].evidence.block_reason, 'CROSS_PARAMETER_VALUE');
  assert.equal(resClause.values[0].field_match, null);

  // 未入字典的相邻参数同值串用
  const textUnknownNeighbor = '循环水温度: 180 ℃\n塔顶温度暂缺';
  const resUnknown = buildLocalTextRecognitionPreview(JSON.stringify({
    events: [],
    values: [{ field_name: '塔顶温度', value: 180, unit: '℃' }],
  }), textUnknownNeighbor, 1);
  assert.equal(resUnknown.values[0].evidence.block_reason, 'CROSS_PARAMETER_VALUE');
  assert.equal(resUnknown.values[0].field_match, null);
});

test('反例防线 (b)：否定词与未执行语境必须被拦截（NEGATED_CONTEXT）', () => {
  setupDb();
  const originalText = [
    '经班长复核，加热炉出口温度未调至 350℃。',
    '操作纪律要求：塔顶压力不得高于 2.5 MPa。',
    '进料流量取消调整至 120 t/h，维持原工况。',
  ].join('\n');

  const preview = buildLocalTextRecognitionPreview(JSON.stringify({
    events: [],
    values: [
      { field_name: '加热炉出口温度', value: 350, unit: '℃' },
      { field_name: '塔顶压力', value: 2.5, unit: 'MPa' },
      { field_name: '进料流量', value: 120, unit: 't/h' },
    ],
  }), originalText, 1);

  for (const cand of preview.values) {
    assert.equal(cand.evidence.block_reason, 'NEGATED_CONTEXT');
    assert.equal(cand.evidence.review_status, 'blocked');
    assert.equal(cand.field_match, null);
    assert.ok(cand.evidence.context_flags?.includes('negated'));
    assert.ok(cand.evidence.highlight_anchor, '被拦截的否定语境候选应保留原文高亮锚点供人工复核');
    assert.equal(
      originalText.slice(cand.evidence.highlight_anchor.start, cand.evidence.highlight_anchor.end),
      cand.evidence.highlight_anchor.text,
    );
  }
});

test('反例防线 (c)：历史值、目标值、计划值、报警上限与相对变化量不得冒充当前实测值（NON_ACTUAL_CONTEXT）', () => {
  setupDb();
  const originalText = [
    '昨日加热炉出口温度为 80℃，上次塔顶压力为 1.1 MPa。',
    '目标产品收率控制到 95%，计划将进料流量调整至 140 t/h。',
    '塔顶压力报警上限 2.5 MPa，塔顶温度升高了 15 ℃。',
  ].join('\n');

  const preview = buildLocalTextRecognitionPreview(JSON.stringify({
    events: [],
    values: [
      { field_name: '加热炉出口温度', value: 80, unit: '℃' },
      { field_name: '塔顶压力', value: 1.1, unit: 'MPa' },
      { field_name: '产品收率', value: 95, unit: '%' },
      { field_name: '进料流量', value: 140, unit: 't/h' },
      { field_name: '塔顶压力', value: 2.5, unit: 'MPa' },
      { field_name: '塔顶温度', value: 15, unit: '℃' },
    ],
  }), originalText, 1);

  const expectedFlags = [
    'historical',
    'historical',
    'target_or_plan',
    'target_or_plan',
    'limit_or_alarm',
    'relative_delta',
  ];

  preview.values.forEach((cand, idx) => {
    assert.equal(cand.evidence.block_reason, 'NON_ACTUAL_CONTEXT', `第 ${idx + 1} 项非实测语境必须被拦截`);
    assert.equal(cand.evidence.review_status, 'blocked');
    assert.equal(cand.field_match, null);
    assert.ok(
      cand.evidence.context_flags?.includes(expectedFlags[idx]),
      `第 ${idx + 1} 项应包含标记 ${expectedFlags[idx]}，实际 ${JSON.stringify(cand.evidence.context_flags)}`,
    );
    assert.ok(cand.evidence.highlight_anchor);
  });
});

test('反例防线 (d)：错单位、未经声明私自换算、半定量/逗号小数与真实冲突读数必须全部拦截', () => {
  setupDb();

  // d1: 目标字段单位为 MPa，原文写 kPa / ℃
  const wrongUnitText = '塔顶压力实测 1250 kPa，复测未换算。';
  const wrongDirect = buildLocalTextRecognitionPreview(JSON.stringify({
    events: [],
    values: [{ field_name: '塔顶压力', value: 1250, unit: 'kPa' }],
  }), wrongUnitText, 1);
  assert.equal(wrongDirect.values[0].evidence.block_reason, 'UNIT_MISMATCH');
  assert.equal(wrongDirect.values[0].field_match, null);

  // d2: 模型试图未经声明将 1250 kPa 静默换算为 1.25 MPa 或谎报单位为 MPa
  const silentConvert = buildLocalTextRecognitionPreview(JSON.stringify({
    events: [],
    values: [
      { field_name: '塔顶压力', value: 1.25, unit: 'MPa' },
      { field_name: '塔顶压力', value: 1250, unit: 'MPa' },
    ],
  }), wrongUnitText, 1);
  assert.equal(silentConvert.values[0].evidence.block_reason, 'UNIT_MISMATCH');
  assert.equal(silentConvert.values[0].field_match, null);
  assert.equal(silentConvert.values[1].evidence.block_reason, 'UNIT_MISMATCH');
  assert.equal(silentConvert.values[1].field_match, null);

  // d3: 半定量 <0.01 与欧式逗号小数 12,5，模型不得剥离符号或静默改值放行
  const specialText = '硫含量实测 <0.01 %，进料流量记录为 12,5 t/h。';
  const specialPreview = buildLocalTextRecognitionPreview(JSON.stringify({
    events: [],
    values: [
      { field_name: '硫含量', value: 0.01, unit: '%' },
      { field_name: '进料流量', value: 125, unit: 't/h' },
    ],
  }), specialText, 1);
  assert.equal(specialPreview.values[0].evidence.block_reason, 'NON_EXACT_VALUE');
  assert.equal(specialPreview.values[0].evidence.industrial_value?.status, 'below_lod');
  assert.equal(specialPreview.values[0].field_match, null);
  assert.equal(specialPreview.values[1].evidence.block_reason, 'NON_EXACT_VALUE');
  assert.equal(specialPreview.values[1].evidence.industrial_value?.status, 'ambiguous_decimal_comma');
  assert.equal(specialPreview.values[1].field_match, null);

  // d4: 原文存在两条相互矛盾的当前实测读数，即使模型漏报其中一条也必须标为 CONFLICTING_READINGS
  const conflictText = '08:00 加热炉出口温度实测 480.0 ℃\n08:30 加热炉出口温度实测 495.0 ℃';
  const conflictPreview = buildLocalTextRecognitionPreview(JSON.stringify({
    events: [],
    values: [{ field_name: '加热炉出口温度', value: 480.0, unit: '℃' }],
  }), conflictText, 1);
  assert.equal(conflictPreview.values[0].evidence.block_reason, 'CONFLICTING_READINGS');
  assert.equal(conflictPreview.values[0].evidence.review_status, 'blocked');
  assert.equal(conflictPreview.values[0].field_match, null);
});

// ─── 4. 安全红线：allowCloud=true 硬拒 ────────────────────────────────────────

test('安全红线：extractFromText 传入 allowCloud: true 必须硬抛 CLOUD_EXTRACT_NOT_ALLOWED 且零网络请求', async () => {
  setupDb();
  let fetchCalled = false;
  const origFetch = global.fetch;
  global.fetch = async () => {
    fetchCalled = true;
    throw new Error('不应发生任何网络请求');
  };
  try {
    await assert.rejects(
      () => extractFromText({
        text: '加热炉出口温度实测 485.2 ℃',
        taskId: 1,
        allowCloud: true,
      }),
      err => err && err.code === 'CLOUD_EXTRACT_NOT_ALLOWED' && err.message === 'CLOUD_EXTRACT_NOT_ALLOWED',
    );
    assert.equal(fetchCalled, false, 'allowCloud=true 被硬拒时绝不可触发任何网络请求');
  } finally {
    global.fetch = origFetch;
  }
});
