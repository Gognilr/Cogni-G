'use strict';
/**
 * v1.1 B3-1 回归测试（OPT-14 远期大图画布增强 + OPT-15 远期探索轨非线性树与真实逐样本 SHAP）：
 * 1. 大图画布框选批量对齐/分布（左/右/顶/底/水平居中/垂直居中/水平等距/垂直等距）坐标精确、纳入 Undo/Redo 栈、只读态阻断
 * 2. 可折叠小地图浮窗在常规图默认收起、大图（>=24节点）自动展开、手动切换保留状态且视口定位正确
 * 3. 探索轨非线性树模型：样本充足 + 跨批/时间留出显著胜过岭回归时启用并产出真实逐样本 TreeSHAP（base_value + sum(contrib) == pred 恒等闭合）
 * 4. 样本不足或未显著胜过线性基线时诚实回退既有线性路径，绝不伪造 SHAP 分解
 * 5. 物理目录隔离（仅写 models_exploratory/<pc>/，严禁触碰 models/）、EXPLORATORY_ONLY / production_eligible=false、特殊值剔除与跨工艺/NULL 隔离全部守住
 * 6. 前端 page-insights.js 仅在恒等校验闭合时渲染真实 SHAP 贡献分解，篡改或线性路径绝不渲染假瀑布图
 */
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const Database = require('better-sqlite3');

const {
  EXPLORATORY_QUALIFICATION,
  parseShapDecomposition,
  getExploratoryOverviewAsync,
  runExploratoryWhatIfAsync,
} = require('../dist/services/exploratory-ml-service');
const { upSmartDropAndCdprTables } = require('../dist/main/migrations/v132');

const PYTHON_BIN = process.env.COGNIG_PYTHON || 'python';
const PAGE_GRAPH_PATH = path.resolve(__dirname, '../src/renderer/pages/page-process-graph.js');
const PAGE_INSIGHTS_PATH = path.resolve(__dirname, '../src/renderer/pages/page-insights.js');
const ML_ROOT = path.resolve(__dirname, '../ml');

function runPyExploratory(scriptBody, payload) {
  const fullScript = `
import json, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(ML_ROOT)})
from engines import exploratory
payload = json.loads(sys.stdin.read())
${scriptBody}
`;
  const out = execFileSync(PYTHON_BIN, ['-c', fullScript], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    timeout: 45_000,
  });
  return JSON.parse(out.trim());
}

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
    INSERT INTO process_defs (process_code, process_name) VALUES ('PROC-NL', '非线性装置');
    INSERT INTO process_defs (process_code, process_name) VALUES ('PROC-OTHER', '其他装置');
  `);
  upSmartDropAndCdprTables(db);
  return db;
}

function insertBatch(db, id, processCode, createdAt, rows) {
  db.prepare(`
    INSERT INTO summary_table_imports (
      id, file_name, process_code, input_columns_json, outcome_columns_json, ignored_columns_json, warnings_json, created_at
    ) VALUES (?, ?, ?, '[]', '[]', '[]', '[]', ?)
  `).run(id, `${id}.csv`, processCode, createdAt);
  const ins = db.prepare('INSERT INTO summary_table_import_rows (batch_id, row_index, inputs_json, outcomes_json) VALUES (?, ?, ?, ?)');
  rows.forEach((r, idx) => {
    ins.run(id, idx + 1, JSON.stringify(r.inputs), JSON.stringify(r.outcomes));
  });
}

function makeFakeGraph(initialNodes) {
  const cells = new Map();
  for (const n of initialNodes) {
    const state = {
      id: n.id,
      x: n.x,
      y: n.y,
      width: n.width || 120,
      height: n.height || 56,
      data: { node_id: n.id, x: n.x, y: n.y, display_name: n.name || n.id },
      attrs: { 'body/stroke': '#334155', 'body/strokeWidth': 1.5 },
    };
    cells.set(n.id, {
      id: state.id,
      getPosition: () => ({ x: state.x, y: state.y }),
      setPosition: (nx, ny) => { state.x = nx; state.y = ny; },
      getSize: () => ({ width: state.width, height: state.height }),
      getBBox: () => ({ x: state.x, y: state.y, width: state.width, height: state.height }),
      getData: () => ({ ...state.data }),
      setData: (d) => { state.data = { ...d }; },
      attr: (k, v) => {
        if (v === undefined) return state.attrs[k];
        state.attrs[k] = v;
        return undefined;
      },
    });
  }
  let panningEnabled = true;
  let lastCenterPoint = null;
  return {
    getCellById: (id) => cells.get(id) || null,
    getNodes: () => Array.from(cells.values()),
    getEdges: () => [],
    disablePanning: () => { panningEnabled = false; },
    enablePanning: () => { panningEnabled = true; },
    isPanningEnabled: () => panningEnabled,
    clientToLocal: (cx, cy) => ({ x: cx, y: cy }),
    centerPoint: (gx, gy) => { lastCenterPoint = { x: gx, y: gy }; },
    getLastCenterPoint: () => lastCenterPoint,
  };
}

function loadProcessGraphBatchHelpers(fakeGraph) {
  const src = fs.readFileSync(PAGE_GRAPH_PATH, 'utf8');
  const startMarker = '// ── 撤销与重做 ──────────────────────────────────────────────────────────────';
  const endMarker = '// ── 添加节点对话框 ──────────────────────────────────────────────────────────';
  const startIdx = src.indexOf(startMarker);
  const endIdx = src.indexOf(endMarker);
  assert.ok(startIdx !== -1 && endIdx > startIdx, '应能在 page-process-graph.js 中定位 Undo/Redo 与框选对齐/小地图实现段');
  const snippet = src.slice(startIdx, endIdx);

  const elements = {};
  const makeEl = (id) => {
    const attrs = {};
    const listeners = {};
    return {
      id,
      style: { display: 'none', color: '' },
      className: '',
      textContent: '',
      innerHTML: '',
      setAttribute: (k, v) => { attrs[k] = String(v); },
      getAttribute: (k) => attrs[k],
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300 }),
      addEventListener: (ev, fn) => { listeners[ev] = fn; },
      _listeners: listeners,
    };
  };
  [
    'pgBatchAlignBar', 'pgSelectedCount', 'pgRubberbandBtn', 'pgRubberbandBox',
    'pgCanvas', 'pgCanvasWrap', 'pgMinimapPanel', 'pgMinimapBtn', 'pgMinimapSvg', 'pgMinimapBody',
    'pgSaveBtn', 'pgUndoBtn', 'pgRedoBtn',
  ].forEach((id) => { elements[id] = makeEl(id); });

  const toasts = [];
  const sandbox = {
    window: {},
    document: {
      getElementById: (id) => elements[id] || null,
    },
    requestAnimationFrame: (cb) => { cb(); return 1; },
    cancelAnimationFrame: () => {},
    t: (k, params) => {
      if (!params) return k;
      return k.replace(/\{(\w+)\}/g, (_, name) => String(params[name]));
    },
    showToast: (msg, type) => { toasts.push({ msg, type }); },
    _pgGraph: fakeGraph,
    _pgEditMode: false,
    _pgUndoStack: [],
    _pgRedoStack: [],
    _pgPendingChanges: {},
    _pgDxfCandidateNodes: [],
    _pgSelectedNodeId: null,
    _pgRubberbandMode: false,
    _pgMultiSelectedIds: [],
    _pgMultiSelectPrevStyles: {},
    _pgMinimapVisible: false,
    _pgMinimapUserToggled: false,
    _pgMinimapMeta: null,
    _pgMinimapRafId: null,
    _pgRefreshSaveBtn: () => {},
    _pgUpdateUndoRedoButtons: () => {},
    _pgSetNodeLabel: () => {},
    _pgNodeLabelText: (d) => d.display_name || '',
    Object,
    Array,
    Math,
    Number,
    String,
    Boolean,
    isFinite,
    console,
  };
  sandbox.window = sandbox;
  vm.runInNewContext(snippet, sandbox, { filename: 'page-process-graph-b3.js' });
  return { sandbox, elements, toasts };
}

function mountInsightsPage(mockOverview, mockWhatIf = null) {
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
          exploratoryWhatIf: async () => ({ ok: true, data: mockWhatIf }),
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

test('OPT-14 远期: 框选批量对齐与等距分布坐标正确、支持 Undo/Redo 且受只读权限闸保护', () => {
  const fakeGraph = makeFakeGraph([
    { id: 'n1', x: 100, y: 40, width: 100, height: 40 },
    { id: 'n2', x: 260, y: 120, width: 120, height: 60 },
    { id: 'n3', x: 520, y: 260, width: 80, height: 40 },
  ]);
  const { sandbox, elements } = loadProcessGraphBatchHelpers(fakeGraph);

  // 1. 只读模式下禁止框选与批量对齐
  sandbox._pgEditMode = false;
  sandbox._pgSetMultiSelection(['n1', 'n2', 'n3']);
  assert.equal(sandbox.window.pgAlignNodes('left'), false, '只读态必须阻断批量对齐');
  assert.equal(fakeGraph.getCellById('n2').getPosition().x, 260, '只读态不得修改节点坐标');

  // 2. 纯几何计算：8 种模式全部校验
  const items = [
    { id: 'n1', x: 100, y: 40, width: 100, height: 40 },   // right=200, bottom=80
    { id: 'n2', x: 260, y: 120, width: 120, height: 60 },  // right=380, bottom=180
    { id: 'n3', x: 520, y: 260, width: 80, height: 40 },   // right=600, bottom=300
  ];
  const left = sandbox.window._pgComputeBatchAlign(items, 'left');
  assert.deepEqual(left.map((r) => r.x), [100, 100, 100]);

  const right = sandbox.window._pgComputeBatchAlign(items, 'right');
  assert.deepEqual(right.map((r) => r.x), [500, 480, 520]);

  const top = sandbox.window._pgComputeBatchAlign(items, 'top');
  assert.deepEqual(top.map((r) => r.y), [40, 40, 40]);

  const bottom = sandbox.window._pgComputeBatchAlign(items, 'bottom');
  assert.deepEqual(bottom.map((r) => r.y), [260, 240, 260]);

  const centerX = sandbox.window._pgComputeBatchAlign(items, 'centerX');
  // minX=100, maxRight=600 => cx=350
  assert.deepEqual(centerX.map((r) => r.x), [300, 290, 310]);

  const centerY = sandbox.window._pgComputeBatchAlign(items, 'centerY');
  // minY=40, maxBottom=300 => cy=170
  assert.deepEqual(centerY.map((r) => r.y), [150, 140, 150]);

  const distH = sandbox.window._pgComputeBatchAlign(items, 'distributeH');
  // span=500, totalW=300, gap=100 => n1:100, n2:300, n3:520
  assert.deepEqual(distH.map((r) => [r.id, r.x]), [['n1', 100], ['n2', 300], ['n3', 520]]);

  const distV = sandbox.window._pgComputeBatchAlign(items, 'distributeV');
  // span=260, totalH=140, gap=60 => n1:40, n2:140, n3:260
  assert.deepEqual(distV.map((r) => [r.id, r.y]), [['n1', 40], ['n2', 140], ['n3', 260]]);

  // 3. 编辑模式下框选开关禁用平移、执行左对齐纳入 Undo/Redo 栈并可完整回滚/重做
  sandbox._pgEditMode = true;
  sandbox.window.pgToggleRubberband(true);
  assert.equal(fakeGraph.isPanningEnabled(), false, '开启框选时应临时禁用画布平移');
  sandbox._pgSetMultiSelection(['n1', 'n2', 'n3']);
  assert.equal(elements.pgBatchAlignBar.style.display, 'inline-flex', '选中 >=2 节点时应显示批量对齐栏');

  const aligned = sandbox.window.pgAlignNodes('left');
  assert.equal(aligned, true);
  assert.equal(fakeGraph.getCellById('n1').getPosition().x, 100);
  assert.equal(fakeGraph.getCellById('n2').getPosition().x, 100);
  assert.equal(fakeGraph.getCellById('n3').getPosition().x, 100);
  assert.equal(sandbox._pgUndoStack.length, 1);
  assert.equal(sandbox._pgUndoStack[0].type, 'batch_move');
  assert.equal(sandbox._pgPendingChanges.n2.x, 100);

  // Undo 还原
  sandbox.window.pgUndo();
  assert.equal(fakeGraph.getCellById('n2').getPosition().x, 260);
  assert.equal(fakeGraph.getCellById('n3').getPosition().x, 520);
  assert.equal(sandbox._pgRedoStack.length, 1);

  // Redo 重做
  sandbox.window.pgRedo();
  assert.equal(fakeGraph.getCellById('n2').getPosition().x, 100);
  assert.equal(fakeGraph.getCellById('n3').getPosition().x, 100);

  // 关闭框选后恢复平移
  sandbox.window.pgToggleRubberband(false);
  assert.equal(fakeGraph.isPanningEnabled(), true, '关闭框选后应恢复画布平移');
});

test('OPT-14 远期: 小地图可折叠浮窗开关与视口定位正常', () => {
  const fakeGraph = makeFakeGraph([
    { id: 'n1', x: 0, y: 0, width: 120, height: 56 },
    { id: 'n2', x: 600, y: 400, width: 120, height: 56 },
  ]);
  const { sandbox, elements } = loadProcessGraphBatchHelpers(fakeGraph);

  assert.equal(elements.pgMinimapPanel.style.display, 'none');
  sandbox.window.pgToggleMinimap(true);
  assert.equal(elements.pgMinimapPanel.style.display, 'block');
  assert.match(elements.pgMinimapSvg.innerHTML, /pg-minimap-node/, '小地图应渲染节点缩略矩形');
  assert.match(elements.pgMinimapSvg.innerHTML, /pg-minimap-viewport/, '小地图应渲染当前视口框');

  // 绑定点击定位事件并触发点击小地图中心
  sandbox._pgBindMinimapEvents(elements.pgMinimapBody);
  elements.pgMinimapBody._listeners.mousedown({ button: 0, clientX: 200, clientY: 150, preventDefault: () => {} });
  const cp = fakeGraph.getLastCenterPoint();
  assert.ok(cp && Number.isFinite(cp.x) && Number.isFinite(cp.y), '点击小地图应驱动主画布 centerPoint 定位');

  sandbox.window.pgToggleMinimap(false);
  assert.equal(elements.pgMinimapPanel.style.display, 'none');
});

test('OPT-15 远期: 样本充足且非线性显著优于线性基线时启用树模型与真实逐样本 TreeSHAP（恒等闭合 + 物理隔离）', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-b3-tree-'));
  const prodDir = path.join(tmpDir, 'models');
  const expDir = path.join(tmpDir, 'models_exploratory');
  fs.mkdirSync(prodDir, { recursive: true });
  fs.mkdirSync(expDir, { recursive: true });

  // 48 条跨 4 批次强非线性样本：二次项 + 交互项，线性岭回归拟合差，梯度提升树显著胜出
  const rows = [];
  const batchIds = [];
  for (let i = 0; i < 48; i++) {
    const x1 = -10 + (20 * ((i * 7) % 48)) / 47;
    const x2 = -5 + (10 * ((i * 13) % 48)) / 47;
    const y = 0.6 * (x1 * x1) + (x2 > 0 ? 18 : -18) + 0.5 * (x1 * x2) + ((i % 3) - 1) * 0.2;
    rows.push({ temp: Number(x1.toFixed(4)), press: Number(x2.toFixed(4)), yield: Number(y.toFixed(4)) });
    batchIds.push(`B-${Math.floor(i / 12) + 1}`);
  }

  try {
    const res = runPyExploratory(`
train_res = exploratory.train_exploratory(
    payload["pc"], payload["rows"], ["temp", "press"], "yield",
    base_dir=Path(payload["exp_dir"]),
    batch_ids=payload["batch_ids"],
)
whatif_res = exploratory.whatif_simulate(
    payload["pc"], {"temp": 6.5, "press": 2.5}, target_value=45.0,
    base_dir=Path(payload["exp_dir"]),
)
print(json.dumps({"train": train_res, "whatif": whatif_res}, ensure_ascii=False))
`, { pc: 'PROC-NL', rows, batch_ids: batchIds, exp_dir: expDir });

    const tr = res.train;
    assert.equal(tr.ok, true);
    assert.equal(tr.track, 'exploratory');
    assert.equal(tr.qualification, 'EXPLORATORY_ONLY');
    assert.equal(tr.production_eligible, false);
    assert.equal(tr.method, 'tree_shap_verified', '强非线性跨批验证达标时应启用 tree_shap_verified');
    assert.equal(tr.evaluation_scope, 'temporal_or_batch_holdout');
    assert.equal(tr.model_evaluation.split_strategy, 'cross_batch_holdout');
    assert.equal(tr.model_evaluation.shap_verified, true);
    assert.ok(tr.model_evaluation.tree_val_rmse < tr.model_evaluation.linear_val_rmse * 0.92, '树模型留出 RMSE 应显著低于线性基线');

    // 校验逐样本 SHAP 恒等式：base_value + sum(shap_value) == predicted
    const sd = tr.shap_decomposition;
    assert.ok(sd && sd.verified === true, '应产出已验证的逐样本 SHAP 分解');
    const sumShap = sd.contributions.reduce((s, c) => s + c.shap_value, 0);
    assert.ok(Math.abs((sd.base_value + sumShap) - sd.predicted) <= 1e-4, '逐样本 SHAP 恒等式必须闭合');

    // 校验 What-if 同样产出闭合的逐样本 TreeSHAP 分解
    const wi = res.whatif;
    assert.equal(wi.ok, true);
    assert.equal(wi.method, 'tree_shap_verified');
    assert.equal(wi.qualification, 'EXPLORATORY_ONLY');
    assert.equal(wi.production_eligible, false);
    assert.ok(wi.shap_decomposition && wi.shap_decomposition.verified === true);
    const wiSum = wi.shap_decomposition.contributions.reduce((s, c) => s + c.shap_value, 0);
    assert.ok(Math.abs((wi.shap_decomposition.base_value + wiSum) - wi.shap_decomposition.predicted) <= 1e-4, 'What-if 逐样本 SHAP 恒等式必须闭合');

    // 物理目录隔离铁律：生产 models/ 目录必须保持完全为空，产物仅落盘在 models_exploratory/PROC-NL/
    assert.deepEqual(fs.readdirSync(prodDir), [], '探索轨严禁向生产 models/ 写入任何文件');
    const expFiles = fs.readdirSync(path.join(expDir, 'PROC-NL')).sort();
    assert.ok(expFiles.includes('model.json') && expFiles.includes('tree_model.joblib'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('OPT-15 远期: 样本不足或纯线性无增量价值时诚实回退线性基线，不产出假 SHAP', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-b3-fallback-'));
  const expDir = path.join(tmpDir, 'models_exploratory');
  fs.mkdirSync(expDir, { recursive: true });

  // 场景 1：仅 10 条样本（< 24）
  const smallRows = Array.from({ length: 10 }, (_, i) => ({
    temp: 100 + i * 5,
    press: 1.0 + i * 0.1,
    yield: (i - 5) ** 2,
  }));

  // 场景 2：36 条严格线性样本（树模型无增量价值）
  const linearRows = Array.from({ length: 36 }, (_, i) => {
    const x1 = 10 + i * 1.5;
    const x2 = 2 + (i % 7) * 0.4;
    const y = 3.2 * x1 - 4.5 * x2 + 12.0;
    return { temp: x1, press: x2, yield: Number(y.toFixed(4)) };
  });

  try {
    const res = runPyExploratory(`
r_small = exploratory.train_exploratory(
    "PROC-SMALL", payload["small"], ["temp", "press"], "yield",
    base_dir=Path(payload["exp_dir"]),
)
r_lin = exploratory.train_exploratory(
    "PROC-LIN", payload["linear"], ["temp", "press"], "yield",
    base_dir=Path(payload["exp_dir"]),
)
print(json.dumps({"small": r_small, "linear": r_lin}, ensure_ascii=False))
`, { small: smallRows, linear: linearRows, exp_dir: expDir });

    assert.equal(res.small.ok, true);
    assert.equal(res.small.method, 'ridge_standardized_coef');
    assert.equal(res.small.model_evaluation.fallback_reason, 'insufficient_samples');
    assert.equal(res.small.shap_decomposition, null);
    assert.equal(fs.existsSync(path.join(expDir, 'PROC-SMALL', 'tree_model.joblib')), false);

    assert.equal(res.linear.ok, true);
    assert.equal(res.linear.method, 'ridge_standardized_coef');
    assert.equal(res.linear.model_evaluation.nonlinear_evaluated, true);
    assert.equal(res.linear.model_evaluation.fallback_reason, 'no_significant_gain_over_linear');
    assert.equal(res.linear.shap_decomposition, null);
    assert.equal(fs.existsSync(path.join(expDir, 'PROC-LIN', 'tree_model.joblib')), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('OPT-15 远期: TS 服务层全链路守住特殊值剔除、跨工艺/NULL 隔离、恒等校验与 EXPLORATORY_ONLY', async () => {
  const db = createTestDb();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-b3-svc-'));
  const expDir = path.join(tmpDir, 'models_exploratory');
  fs.mkdirSync(expDir, { recursive: true });

  // 写入 4 个批次共 40 条非线性样本 + 5 条工业特殊值/半定量污染行（必须被剔除）
  for (let b = 0; b < 4; b++) {
    const batchRows = [];
    for (let k = 0; k < 10; k++) {
      const i = b * 10 + k;
      const x1 = -10 + (20 * ((i * 7) % 40)) / 39;
      const x2 = -5 + (10 * ((i * 11) % 40)) / 39;
      const y = 0.7 * (x1 * x1) + (x2 > 0 ? 15 : -15) + 0.4 * x1 * x2;
      batchRows.push({
        inputs: { temp: Number(x1.toFixed(4)), press: Number(x2.toFixed(4)) },
        outcomes: { yield: Number(y.toFixed(4)) },
      });
    }
    insertBatch(db, `NL-B${b + 1}`, 'PROC-NL', `2026-12-0${b + 1}T00:00:00.000Z`, batchRows);
  }
  // 混入工业特殊值 / 半定量样本（必须剔除，绝不混入精确训练数）
  insertBatch(db, 'NL-SPECIAL', 'PROC-NL', '2026-12-05T00:00:00.000Z', [
    { inputs: { temp: '<0.01', press: 1.0 }, outcomes: { yield: 50 } },
    { inputs: { temp: 1.0, press: 'ND' }, outcomes: { yield: 50 } },
    { inputs: { temp: 'Bad', press: 1.0 }, outcomes: { yield: 50 } },
    { inputs: { temp: '99.8%', press: 1.0 }, outcomes: { yield: 50 } },
    { inputs: { temp: 2.0, press: 1.0 }, outcomes: { yield: '12.4±0.2' } },
  ]);
  // 写入 NULL 工艺与其他工艺样本（默认必须隔离）
  insertBatch(db, 'NULL-B1', null, '2026-12-06T00:00:00.000Z', [
    { inputs: { temp: 999, press: 999 }, outcomes: { yield: -999 } },
    { inputs: { temp: 998, press: 998 }, outcomes: { yield: -998 } },
  ]);
  insertBatch(db, 'OTHER-B1', 'PROC-OTHER', '2026-12-06T00:00:00.000Z', [
    { inputs: { temp: 888, press: 888 }, outcomes: { yield: -888 } },
  ]);

  const sidecarCall = async (endpoint, payload) => runPyExploratory(`
ep = payload["ep"]
p = payload["body"]
bd = Path(payload["exp_dir"])
if ep == "status":
    out = exploratory.exploratory_status(p.get("process_code"), base_dir=bd)
elif ep == "train":
    out = exploratory.train_exploratory(
        p.get("process_code"), p.get("rows") or [], p.get("feature_names") or [], p.get("target_name") or "",
        base_dir=bd, dataset_fingerprint=p.get("dataset_fingerprint"), batch_ids=p.get("batch_ids"),
    )
elif ep == "shap":
    out = exploratory.explain_shap(p.get("process_code"), base_dir=bd)
elif ep == "whatif":
    out = exploratory.whatif_simulate(p.get("process_code"), p.get("inputs") or {}, target_value=p.get("target_value"), base_dir=bd)
else:
    out = exploratory.find_similar_batches(p.get("process_code"), p.get("inputs") or {}, top_k=p.get("top_k", 5), base_dir=bd)
print(json.dumps(out, ensure_ascii=False))
`, { ep: endpoint, body: payload, exp_dir: expDir });

  try {
    const ov = await getExploratoryOverviewAsync('PROC-NL', { db, sidecarCall });
    assert.equal(ov.track, 'exploratory');
    assert.equal(ov.qualification, EXPLORATORY_QUALIFICATION);
    assert.equal(ov.productionEligible, false);
    assert.equal(ov.sampleCount, 40, '5 条工业特殊值行必须被剔除，仅保留 40 条精确数值样本');
    assert.equal(ov.droppedCount, 5);
    assert.equal(ov.nullProcessRowCount, 2);
    assert.equal(ov.includedNullProcess, false);
    assert.equal(ov.method, 'tree_shap_verified');
    assert.equal(ov.evaluationScope, 'temporal_or_batch_holdout');
    assert.ok(ov.shapDecomposition && ov.shapDecomposition.verified === true);

    const wi = await runExploratoryWhatIfAsync('PROC-NL', { temp: 6.0, press: 2.0 }, 40, { db, sidecarCall });
    assert.equal(wi.qualification, EXPLORATORY_QUALIFICATION);
    assert.equal(wi.productionEligible, false);
    assert.equal(wi.method, 'tree_shap_verified');
    assert.ok(wi.shapDecomposition && wi.shapDecomposition.verified === true);

    // 校验 parseShapDecomposition 拒绝任何不闭合的伪造贡献分解
    const forged = parseShapDecomposition({
      verified: true,
      base_value: 10.0,
      predicted: 25.0,
      contributions: [{ feature: 'temp', value: 5, shap_value: 2.0 }],
    });
    assert.equal(forged, null, 'base_value + sum(shap) != predicted 的伪造分解必须被服务端拒收');

    // 前端渲染门卫：真实闭合分解时渲染 SHAP 卡片，篡改后立即回退不画假图
    const validMount = mountInsightsPage(ov);
    await validMount.sandbox.window.renderInsightsPage();
    await new Promise((r) => setImmediate(r));
    assert.match(validMount.contentEl.innerHTML, /data-ins-shap-decomp="1"/, '已验证闭合的树模型应渲染真实逐样本 SHAP 分解');
    assert.match(validMount.contentEl.innerHTML, /恒等校验闭合/);

    const forgedOv = {
      ...ov,
      shapDecomposition: {
        verified: true,
        baseValue: 10,
        predicted: 99,
        identityError: 0,
        contributions: [{ feature: 'temp', value: 5, shapValue: 1 }],
      },
    };
    const forgedMount = mountInsightsPage(forgedOv);
    await forgedMount.sandbox.window.renderInsightsPage();
    await new Promise((r) => setImmediate(r));
    assert.doesNotMatch(forgedMount.contentEl.innerHTML, /data-ins-shap-decomp="1"/, '恒等式不闭合时前端绝不得渲染 SHAP 瀑布图');
    assert.doesNotMatch(forgedMount.contentEl.innerHTML, /SHAP/i, '未通过恒等校验回退时页面不得出现 SHAP 标签');
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
