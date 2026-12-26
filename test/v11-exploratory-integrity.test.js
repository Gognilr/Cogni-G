'use strict';
/**
 * v1.1 B1-3 探索轨完整性单测（OPT-15 / OPT-19 / OPT-22）：
 * 1. 权重 0.01 文字标签必须为 1%（视觉最小条宽 4% 不影响文字）
 * 2. 同条数替换数据、切换目标列或变更特征集均触发重新 train（内容指纹变化）
 * 3. 默认指定工艺与 default 均不混入 process_code IS NULL 样本，仅显式勾选时合并并标注
 * 4. 强制保留 EXPLORATORY_ONLY 与 productionEligible: false 物理隔离
 * 5. 渲染层无裸编码手输框、无“SHAP/因果”误导标签、无内联事件，且如实显示可用/剔除样本数与计算路径
 */
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const Database = require('better-sqlite3');

const {
  EXPLORATORY_QUALIFICATION,
  assertExploratoryQualification,
  computeDatasetFingerprint,
  getExploratoryOverview,
  getExploratoryOverviewAsync,
  runExploratoryWhatIfAsync,
  findSimilarExploratoryBatchesAsync,
} = require('../dist/services/exploratory-ml-service');
const { upSmartDropAndCdprTables } = require('../dist/main/migrations/v132');

const PYTHON_BIN = process.env.COGNIG_PYTHON || 'python';
const PAGE_INSIGHTS_PATH = path.resolve(__dirname, '../src/renderer/pages/page-insights.js');

function createTestDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE process_defs (
      process_code TEXT PRIMARY KEY,
      process_name TEXT NOT NULL
    );
    CREATE TABLE field_dictionary (
      field_code TEXT PRIMARY KEY,
      field_name TEXT NOT NULL,
      unit TEXT,
      process_code TEXT,
      repeatability_r REAL,
      repeatability_note TEXT,
      updated_at TEXT
    );
    CREATE TABLE constraint_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rule_code TEXT NOT NULL UNIQUE,
      enabled INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE industrial_limits (
      param_code TEXT PRIMARY KEY,
      param_name TEXT NOT NULL,
      min_value REAL NOT NULL,
      max_value REAL NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1
    );
    INSERT INTO process_defs (process_code, process_name) VALUES ('PROC-A', '常压装置');
    INSERT INTO process_defs (process_code, process_name) VALUES ('PROC-B', '减压装置');
  `);
  upSmartDropAndCdprTables(db);
  return db;
}

function insertBatch(db, id, processCode, rows) {
  db.prepare(`
    INSERT INTO summary_table_imports (
      id, file_name, process_code, input_columns_json, outcome_columns_json, ignored_columns_json, warnings_json, created_at
    ) VALUES (?, ?, ?, '[]', '[]', '[]', '[]', '2026-12-25T00:00:00.000Z')
  `).run(id, `${id}.csv`, processCode);
  const ins = db.prepare('INSERT INTO summary_table_import_rows (batch_id, row_index, inputs_json, outcomes_json) VALUES (?, ?, ?, ?)');
  rows.forEach((r, idx) => {
    ins.run(id, idx + 1, JSON.stringify(r.inputs), JSON.stringify(r.outcomes));
  });
}

function mountInsightsPage(mockOverview) {
  const code = fs.readFileSync(PAGE_INSIGHTS_PATH, 'utf8');
  const contentEl = {
    innerHTML: '',
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const pageEl = {
    querySelector: (sel) => (sel === '.content' ? contentEl : null),
  };
  const sandbox = {
    window: {
      t: (k) => k,
      escapeHtml: (s) => String(s == null ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;'),
      api: {
        ml: {
          exploratoryOverview: async () => ({ ok: true, data: mockOverview }),
          exploratoryWhatIf: async () => ({ ok: true, data: null }),
          exploratorySimilar: async () => ({ ok: true, data: null }),
          saveRepeatabilityR: async () => ({ ok: true, data: {} }),
        },
      },
    },
    document: {
      getElementById: (id) => (id === 'page-insights' ? pageEl : null),
    },
    console,
    Number,
    Math,
    String,
    Array,
    Object,
    Promise,
  };
  sandbox.window.window = sandbox.window;
  vm.runInNewContext(code, sandbox, { filename: 'page-insights.js' });
  return { sandbox, contentEl };
}

test('OPT-19: 权重 0.01 文字标签必须为 1%，视觉最小条宽 4% 不影响文字', async () => {
  const mockOv = {
    track: 'exploratory',
    qualification: 'EXPLORATORY_ONLY',
    productionEligible: false,
    source: 'python_sidecar',
    method: 'ridge_standardized_coef',
    methodLabel: '线性模型权重（侧车）',
    evaluationScope: 'in_sample',
    evaluationScopeLabel: '样本内拟合（非外部验证）',
    processCode: 'PROC-A',
    targetName: '收率',
    availableProcesses: [{ code: 'PROC-A', name: '常压装置', sampleCount: 10 }],
    availableTargets: ['收率', '能耗'],
    featureNames: ['进料温度', '塔顶压力', '回流比'],
    sampleCount: 8,
    totalRowCount: 10,
    droppedCount: 2,
    dropReasons: { missingTarget: 1, missingFeature: 1 },
    nullProcessRowCount: 3,
    includedNullProcess: false,
    r2: 0.9123,
    shapRanking: [
      { feature: '进料温度', importance: 0.74, direction: 'positive', coef: 0.5, mean: 180, min: 170, max: 190 },
      { feature: '塔顶压力', importance: 0.01, direction: 'negative', coef: -0.02, mean: 1.2, min: 1.0, max: 1.4 },
      { feature: '回流比', importance: 0, direction: 'positive', coef: 0, mean: 2.0, min: 1.8, max: 2.2 },
    ],
    promotionLadder: [],
    repeatabilityRecords: [],
  };

  const { sandbox, contentEl } = mountInsightsPage(mockOv);
  assert.deepEqual({ ...sandbox.window._insightsWeightDisplay(0.01) }, { labelPct: 1, barPct: 4 });
  assert.deepEqual({ ...sandbox.window._insightsWeightDisplay(0.0) }, { labelPct: 0, barPct: 0 });
  assert.deepEqual({ ...sandbox.window._insightsWeightDisplay(0.25) }, { labelPct: 25, barPct: 25 });

  await sandbox.window.renderInsightsPage();
  // 等待微任务刷新渲染
  await new Promise((r) => setImmediate(r));
  const html = contentEl.innerHTML;

  // 断言塔顶压力（0.01）文字为 1% 而进度条宽度为 4%
  const match = html.match(/data-ins-weight-item="塔顶压力"[\s\S]*?data-ins-weight-label="1">([^<]+)<\/span>[\s\S]*?data-ins-weight-bar="1" style="height:100%;width:([^;]+);/);
  assert.ok(match, '应渲染塔顶压力权重项');
  assert.equal(match[1], '1%', '真实 0.01 权重文字标签必须显示 1%，不得误显为 4%');
  assert.equal(match[2], '4%', '视觉最小条宽应为 4% 以保证极小正权重可见');

  // 断言回流比（0）文字为 0%、条宽为 0%
  const zeroMatch = html.match(/data-ins-weight-item="回流比"[\s\S]*?data-ins-weight-label="1">([^<]+)<\/span>[\s\S]*?data-ins-weight-bar="1" style="height:100%;width:([^;]+);/);
  assert.ok(zeroMatch, '应渲染回流比权重项');
  assert.equal(zeroMatch[1], '0%');
  assert.equal(zeroMatch[2], '0%');
});

test('OPT-15: 页面无裸编码手输框、无 SHAP/因果 误导标签、无内联事件，且如实显示样本统计与实际路径', async () => {
  const baseOv = {
    track: 'exploratory',
    qualification: 'EXPLORATORY_ONLY',
    productionEligible: false,
    evaluationScope: 'in_sample',
    evaluationScopeLabel: '样本内拟合（非外部验证）',
    processCode: 'PROC-A',
    targetName: '收率',
    availableProcesses: [{ code: 'PROC-A', name: '常压装置', sampleCount: 10 }],
    availableTargets: ['收率', '能耗'],
    featureNames: ['温度'],
    sampleCount: 8,
    totalRowCount: 10,
    droppedCount: 2,
    dropReasons: { missingTarget: 1, missingFeature: 1 },
    nullProcessRowCount: 4,
    includedNullProcess: false,
    r2: 0.85,
    shapRanking: [{ feature: '温度', importance: 1, direction: 'positive', coef: 0.3, mean: 180, min: 170, max: 190 }],
    promotionLadder: [],
    repeatabilityRecords: [],
  };

  // 侧车路径
  const sidecarMount = mountInsightsPage({ ...baseOv, source: 'python_sidecar', method: 'ridge_standardized_coef' });
  await sidecarMount.sandbox.window.renderInsightsPage();
  await new Promise((r) => setImmediate(r));
  const sidecarHtml = sidecarMount.contentEl.innerHTML;

  assert.match(sidecarHtml, /<select[^>]*data-ins-pc="1"/, '工艺编码应为下拉选择框');
  assert.match(sidecarHtml, /<select[^>]*data-ins-target-col="1"/, '目标列应为下拉选择框');
  assert.match(sidecarHtml, /<select[^>]*data-ins-rfield="1"/, '重复性限指标应为下拉选择框');
  assert.doesNotMatch(sidecarHtml, /<input[^>]*type="text"[^>]*data-ins-pc/i, '不得有工艺编码裸手输框');
  assert.doesNotMatch(sidecarHtml, /<input[^>]*type="text"[^>]*data-ins-rfield/i, '不得有指标编码裸手输框');
  assert.doesNotMatch(sidecarHtml, /SHAP/i, '探索轨 UI 不得出现误导性的 SHAP 标签');
  assert.doesNotMatch(sidecarHtml, /因果/, '探索轨 UI 不得出现误导性的 因果 标签');
  assert.doesNotMatch(sidecarHtml, /\son[a-z]+\s*=/i, '渲染层禁止内联事件处理器');
  assert.match(sidecarHtml, /线性模型权重（侧车）/, '侧车路径必须明确标注线性模型权重（侧车）');
  assert.match(sidecarHtml, /样本内拟合（非外部验证）/, '必须区分样本内拟合与外部验证');
  assert.match(sidecarHtml, /可用样本数：<strong>8<\/strong>/, '必须展示可用样本数');
  assert.match(sidecarHtml, /被剔除样本数：<strong>2<\/strong>/, '必须展示被剔除样本数');
  assert.match(sidecarHtml, /缺目标列 1/, '必须说明剔除原因：缺目标列');
  assert.match(sidecarHtml, /缺特征值 1/, '必须说明剔除原因：缺特征值');
  assert.match(sidecarHtml, /已默认隔离未标注工艺样本/, '未勾选合并时必须提示默认已隔离 NULL 工艺样本');

  // 离线近似路径
  const fallbackMount = mountInsightsPage({ ...baseOv, source: 'local_ts_fallback', method: 'univariate_pearson_approx', includedNullProcess: true });
  await fallbackMount.sandbox.window.renderInsightsPage();
  await new Promise((r) => setImmediate(r));
  const fallbackHtml = fallbackMount.contentEl.innerHTML;
  assert.match(fallbackHtml, /单变量相关性排名（离线近似）/, '离线路径必须明确标注单变量相关性排名（离线近似）');
  assert.match(fallbackHtml, /风险提示：当前已显式合并未标注工艺样本/, '显式合并 NULL 工艺时必须清晰标注风险');

  // 静态源码同步检查：app.js / page-dashboard.js 的探索轨副标题/卡片不再标 SHAP
  const appSrc = fs.readFileSync(path.resolve(__dirname, '../src/renderer/app.js'), 'utf8');
  assert.match(appSrc, /'page-insights':\s*t\('探索轨线性权重/);
  const dashSrc = fs.readFileSync(path.resolve(__dirname, '../src/renderer/pages/page-dashboard.js'), 'utf8');
  assert.match(dashSrc, /线性权重排行 · What-if 反推 · 相似批次/);
});

test('OPT-22: 默认隔离 process_code IS NULL 样本，仅显式勾选时合并，且准确统计剔除行数', () => {
  const db = createTestDb();
  insertBatch(db, 'B-A', 'PROC-A', [
    { inputs: { temp: 180, press: 1.1 }, outcomes: { yield: 90, energy: 12 } },
    { inputs: { temp: 185, press: 1.2 }, outcomes: { yield: 91, energy: 11.8 } },
    { inputs: { temp: 190, press: 1.3 }, outcomes: { yield: 92, energy: 11.5 } },
    { inputs: { temp: 195, press: 1.4 }, outcomes: { yield: 93, energy: 11.2 } },
    { inputs: { temp: 200, press: 1.5 }, outcomes: { yield: 94, energy: 11.0 } },
    // 缺目标值行
    { inputs: { temp: 202, press: 1.6 }, outcomes: { yield: null, energy: 10.9 } },
    // 缺特征值行
    { inputs: { temp: 205, press: null }, outcomes: { yield: 95, energy: 10.8 } },
  ]);
  insertBatch(db, 'B-B', 'PROC-B', [
    { inputs: { temp: 300, press: 5.0 }, outcomes: { yield: 50, energy: 30 } },
    { inputs: { temp: 305, press: 5.1 }, outcomes: { yield: 51, energy: 29 } },
    { inputs: { temp: 310, press: 5.2 }, outcomes: { yield: 52, energy: 28 } },
  ]);
  insertBatch(db, 'B-NULL', null, [
    { inputs: { temp: 150, press: 0.8 }, outcomes: { yield: 70, energy: 20 } },
    { inputs: { temp: 152, press: 0.9 }, outcomes: { yield: 71, energy: 19 } },
    { inputs: { temp: 154, press: 1.0 }, outcomes: { yield: 72, energy: 18 } },
  ]);

  // 默认查 PROC-A（显式指定 yield 验证缺目标列与缺特征值计数）：绝不混入 PROC-B 或 NULL 样本
  const ovA = getExploratoryOverview('PROC-A', { db, targetName: 'yield' });
  assert.equal(ovA.qualification, EXPLORATORY_QUALIFICATION);
  assert.equal(ovA.productionEligible, false);
  assert.equal(ovA.totalRowCount, 7);
  assert.equal(ovA.sampleCount, 5);
  assert.equal(ovA.droppedCount, 2);
  assert.deepEqual(ovA.dropReasons, { missingTarget: 1, missingFeature: 1 });
  assert.equal(ovA.nullProcessRowCount, 3);
  assert.equal(ovA.includedNullProcess, false);
  assert.deepEqual(ovA.availableTargets, ['energy', 'yield']);
  assert.equal(ovA.method, 'univariate_pearson_approx');
  assert.equal(ovA.methodLabel, '单变量相关性排名（离线近似）');
  assert.equal(ovA.evaluationScope, 'in_sample');

  // 显式合并 NULL 工艺样本
  const ovAMerged = getExploratoryOverview('PROC-A', { db, targetName: 'yield', includeNullProcess: true });
  assert.equal(ovAMerged.totalRowCount, 10);
  assert.equal(ovAMerged.sampleCount, 8);
  assert.equal(ovAMerged.droppedCount, 2);
  assert.equal(ovAMerged.includedNullProcess, true);

  // 默认 default 工艺也绝不静默混入 NULL 样本
  const ovDefault = getExploratoryOverview('default', { db });
  assert.equal(ovDefault.sampleCount, 0);
  assert.equal(ovDefault.nullProcessRowCount, 3);
  assert.equal(ovDefault.includedNullProcess, false);

  db.close();
});

test('OPT-22: 同条数替换数据或切换目标列必然触发重新 train（内容指纹变化）', async () => {
  const db = createTestDb();
  insertBatch(db, 'B-FP', 'PROC-FP', [
    { inputs: { temp: 180, press: 1.1 }, outcomes: { yield: 90, energy: 15 } },
    { inputs: { temp: 185, press: 1.2 }, outcomes: { yield: 92, energy: 14 } },
    { inputs: { temp: 190, press: 1.3 }, outcomes: { yield: 94, energy: 13 } },
    { inputs: { temp: 195, press: 1.4 }, outcomes: { yield: 96, energy: 12 } },
  ]);

  let trainCalls = 0;
  let modelState = null;
  const sidecar = async (endpoint, payload) => {
    const stamp = { track: 'exploratory', qualification: 'EXPLORATORY_ONLY', production_eligible: false };
    if (endpoint === 'status') {
      if (!modelState) return { ok: true, trained: false, sample_count: 0, ...stamp };
      return { ok: true, trained: true, ...modelState, ...stamp };
    }
    if (endpoint === 'train') {
      trainCalls += 1;
      modelState = {
        process_code: payload.process_code,
        target_name: payload.target_name,
        feature_names: payload.feature_names,
        sample_count: payload.rows.length,
        dataset_fingerprint: payload.dataset_fingerprint,
        r2: 0.95,
      };
      return { ok: true, ...modelState, ...stamp };
    }
    if (endpoint === 'shap') {
      return {
        ok: true,
        target_name: modelState.target_name,
        sample_count: modelState.sample_count,
        dataset_fingerprint: modelState.dataset_fingerprint,
        r2: 0.95,
        shap_ranking: [{ feature: 'temp', importance: 0.8, direction: 'positive', coef: 0.4, mean: 187.5, min: 180, max: 195 }],
        ...stamp,
      };
    }
    if (endpoint === 'whatif') {
      return { ok: true, target_name: modelState.target_name, predicted: 93, contributions: [], reverse_hint: null, ...stamp };
    }
    if (endpoint === 'similar') {
      return { ok: true, target_name: modelState.target_name, matches: [], ...stamp };
    }
    throw new Error(`unexpected endpoint: ${endpoint}`);
  };

  // 1. 首次训练
  const ov1 = await getExploratoryOverviewAsync('PROC-FP', { db, targetName: 'yield', sidecarCall: sidecar });
  assert.equal(trainCalls, 1);
  assert.equal(ov1.source, 'python_sidecar');
  assert.equal(ov1.methodLabel, '线性模型权重（侧车）');
  const fp1 = ov1.datasetFingerprint;
  assert.ok(fp1 && fp1.length === 64, '应生成 SHA-256 内容指纹');

  // 2. 数据与目标未变 -> 命中缓存不重训
  await getExploratoryOverviewAsync('PROC-FP', { db, targetName: 'yield', sidecarCall: sidecar });
  assert.equal(trainCalls, 1, '完全一致的指纹不应重复训练');

  // 3. 切换目标列 -> 必须重训且指纹不同
  const ov2 = await getExploratoryOverviewAsync('PROC-FP', { db, targetName: 'energy', sidecarCall: sidecar });
  assert.equal(trainCalls, 2, '切换目标列必须触发重新 train');
  assert.notEqual(ov2.datasetFingerprint, fp1, '切换目标列后指纹必须变化');
  const fp2 = ov2.datasetFingerprint;

  // 4. 同条数（仍为 4 条）原地替换 1 条数值 -> 必须重训且指纹不同
  db.prepare(`
    UPDATE summary_table_import_rows
    SET outcomes_json = ?
    WHERE batch_id = 'B-FP' AND row_index = 4
  `).run(JSON.stringify({ yield: 96, energy: 9.9 }));
  const ov3 = await getExploratoryOverviewAsync('PROC-FP', { db, targetName: 'energy', sidecarCall: sidecar });
  assert.equal(trainCalls, 3, '同条数替换样本数据必须触发重新 train');
  assert.notEqual(ov3.datasetFingerprint, fp2, '样本数值变更后指纹必须变化');

  // 5. 旧模型缺失 dataset_fingerprint -> 必须触发重训
  modelState.dataset_fingerprint = undefined;
  await runExploratoryWhatIfAsync('PROC-FP', { temp: 185, press: 1.2 }, undefined, { db, targetName: 'energy', sidecarCall: sidecar });
  assert.equal(trainCalls, 4, '旧模型缺内容指纹时必须触发重新 train');

  // 6. 相似批次也保持 EXPLORATORY_ONLY 强门卫
  const sim = await findSimilarExploratoryBatchesAsync('PROC-FP', { temp: 185, press: 1.2 }, 2, { db, targetName: 'energy', sidecarCall: sidecar });
  assert.equal(sim.qualification, EXPLORATORY_QUALIFICATION);
  assert.equal(sim.productionEligible, false);
  assert.equal(trainCalls, 4, '指纹一致时相似批次不应额外触发重训');

  // 7. 纯函数指纹校验：特征顺序无关、数值替换敏感、工艺码敏感
  const sA = [{ x: { a: 1, b: 2 }, y: 10 }, { x: { a: 2, b: 4 }, y: 20 }];
  const sB = [{ x: { a: 1, b: 2 }, y: 10 }, { x: { a: 2, b: 4 }, y: 20.5 }];
  assert.equal(
    computeDatasetFingerprint('PROC-1', 'y', ['a', 'b'], sA),
    computeDatasetFingerprint('PROC-1', 'y', ['b', 'a'], sA),
  );
  assert.notEqual(
    computeDatasetFingerprint('PROC-1', 'y', ['a', 'b'], sA),
    computeDatasetFingerprint('PROC-1', 'y', ['a', 'b'], sB),
  );
  assert.notEqual(
    computeDatasetFingerprint('PROC-1', 'y', ['a', 'b'], sA),
    computeDatasetFingerprint('PROC-2', 'y', ['a', 'b'], sA),
  );

  // 8. 强门卫：拒绝 productionEligible=true 与篡改 qualification
  assert.throws(() => assertExploratoryQualification({ productionEligible: true }), /EXPLORATORY_CANNOT_PROMOTE_TO_PRODUCTION/);
  assert.throws(() => assertExploratoryQualification({ production_eligible: true }), /EXPLORATORY_CANNOT_PROMOTE_TO_PRODUCTION/);
  assert.throws(() => assertExploratoryQualification({ qualification: 'QUALIFIED' }), /EXPLORATORY_QUALIFICATION_VIOLATION/);

  db.close();
});

test('Python 侧车探索引擎：内容指纹、剔除计数与 EXPLORATORY_ONLY 物理隔离', () => {
  const pyCode = [
    'import os, tempfile, sys',
    'from pathlib import Path',
    `sys.path.insert(0, ${JSON.stringify(path.resolve(__dirname, '../ml'))})`,
    'from engines import exploratory as ex',
    'with tempfile.TemporaryDirectory() as td:',
    '    root = Path(td) / "models_exploratory"',
    '    rows_a = [',
    '        {"temp": 180, "press": 1.1, "yield": 90.0, "energy": 15.0},',
    '        {"temp": 185, "press": 1.2, "yield": 92.0, "energy": 14.0},',
    '        {"temp": 190, "press": 1.3, "yield": 94.0, "energy": 13.0},',
    '        {"temp": 195, "press": 1.4, "yield": 96.0, "energy": 12.0},',
    '        {"temp": 200, "press": None, "yield": 98.0, "energy": 11.0},',
    '    ]',
    '    tr1 = ex.train_exploratory("PROC_PY1", rows_a, ["temp", "press"], "yield", base_dir=root)',
    '    assert tr1["ok"] is True',
    '    assert tr1["qualification"] == "EXPLORATORY_ONLY"',
    '    assert tr1["production_eligible"] is False',
    '    assert tr1["track"] == "exploratory"',
    '    assert tr1["total_rows"] == 5 and tr1["sample_count"] == 4 and tr1["dropped_count"] == 1',
    '    assert tr1["method"] == "ridge_standardized_coef" and tr1["evaluation_scope"] == "in_sample"',
    '    assert "models_exploratory" in tr1["model_path"]',
    '    st1 = ex.exploratory_status("PROC_PY1", base_dir=root)',
    '    assert st1["dataset_fingerprint"] == tr1["dataset_fingerprint"]',
    '    assert st1["target_name"] == "yield"',
    '    rows_b = [dict(r) for r in rows_a]',
    '    rows_b[3] = {"temp": 195, "press": 1.4, "yield": 99.0, "energy": 12.0}',
    '    tr2 = ex.train_exploratory("PROC_PY1", rows_b, ["temp", "press"], "yield", base_dir=root)',
    '    assert tr2["dataset_fingerprint"] != tr1["dataset_fingerprint"], "同条数换值必须改变内容指纹"',
    '    tr3 = ex.train_exploratory("PROC_PY1", rows_a, ["temp", "press"], "energy", base_dir=root)',
    '    assert tr3["dataset_fingerprint"] != tr1["dataset_fingerprint"], "切换目标必须改变内容指纹"',
    '    print("PY_B13_INTEGRITY_OK")',
  ].join('\n');
  const out = execFileSync(PYTHON_BIN, ['-c', pyCode], { encoding: 'utf8' });
  assert.ok(out.includes('PY_B13_INTEGRITY_OK'), `Python 输出异常: ${out}`);
});
