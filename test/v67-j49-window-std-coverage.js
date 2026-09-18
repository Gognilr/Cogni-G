'use strict';
/*
 * V6.7 J49：窗统计落任务的**每一层**都必须能放下窗口标准差，且上下文包里取得到。
 *
 * 缺陷原状（2026-09-18 装机实测，首客 FCC）：
 *   `winfeat.v2` 里每个窗统计字段是一对列（`{field}` 均值 + `{field}__std` 标准差），
 *   而窗统计落任务是**按图谱节点类型分流**的：device→过程值表、source→原料值表、
 *   sink→产品值表、sample→中间产物值表。四张表里**只有过程值表有 `fluctuation_value` 列**，
 *   另外三张根本没有可放 std 的地方 ⇒ 这些字段的 `__std` 在预测侧永远缺席。
 *   真机 47 个特征列里 `input_coverage = 27/47`，缺的 20 列中 18 列正是这三层的 `__std`，
 *   另 2 列是中间产物层的均值（运行时特征提取压根没读那一层）。
 *   后果不是"少两列"：`KEY_FEATURES_MISSING` + `FEATURE_ALIGNMENT_DEGRADED`
 *   让自适应不确定性直接 ABSTAIN ⇒ **生产任务永远拿不到模型预测**。
 *
 * 门守的是能力，不写死字段名：
 *   ① 凡是参与窗统计的字段，上下文包里**必须同时取到均值与窗口标准差**，
 *      且 std 等于夹具给的那个数（不是 null、不是 0）；
 *   ② 四条落表分支（device / source / sink / sample）**一条都不能漏**；
 *   ③ 窗口标准差**不得外发**：脱敏后的包里这三层的 `fluctuation_value` 必须消失
 *      （均值被扰动而 std 是原值，等于白脱敏）。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
let passed = 0;
const TOTAL = 5;

app.whenReady().then(main).then(() => {
  console.log(`v67-j49-window-std-coverage: ${passed}/${TOTAL} passed`);
  app.quit();
}).catch(error => {
  console.error(error);
  app.exit(1);
});

function check(name, fn) {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

const PROCESS = 'J49-PC';
const WIN_START = '2026-07-01T00:00:00';
const WIN_END = '2026-07-01T06:00:00';

/** 四条落表分支各一个字段；node_type 决定它走哪张值表。 */
const FIELDS = [
  { code: 'j49_device_temp', node: 'j49-node-device', type: 'unit', mean: 511.5, std: 2.25, layer: 'layer3' },
  { code: 'j49_source_flow', node: 'j49-node-source', type: 'source', mean: 120.25, std: 3.5, layer: 'layer2' },
  { code: 'j49_sink_ron', node: 'j49-node-sink', type: 'sink', mean: 92.75, std: 0.45, layer: 'layer5' },
  { code: 'j49_sample_ratio', node: 'j49-node-sample', type: 'sample', mean: 6.5, std: 0.125, layer: 'layer4' },
];

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v67-j49-'));
  app.setPath('userData', dir);
  const database = require(path.join(root, 'dist', 'main', 'database'));
  database.initDatabase(path.join(dir, 'j49.db'));
  const db = database.getDatabase();

  const { historianImportService } = require(path.join(root, 'dist', 'services', 'historian-import-service'));
  const { taskContextBuilder } = require(path.join(root, 'dist', 'services', 'task-context-builder'));
  const { processRepository } = require(path.join(root, 'dist', 'repositories', 'process-repository'));
  const { desensitizationPipeline } = require(path.join(root, 'dist', 'services', 'desensitization-pipeline'));

  // ── 夹具：四类图谱节点 + 字段字典 + 一个任务 ──────────────────────────────
  for (const f of FIELDS) {
    db.prepare('INSERT OR REPLACE INTO field_dictionary (field_code,field_name,process_code,unit,field_category) VALUES (?,?,?,?,?)')
      .run(f.code, `J49 ${f.code}`, PROCESS, 't', 'process');
    db.prepare('INSERT INTO cp_graph_nodes (node_id,display_name,node_type,process_code,is_active) VALUES (?,?,?,?,1)')
      .run(f.node, `J49 ${f.type}`, f.type, PROCESS);
    db.prepare('INSERT INTO cp_graph_node_metrics (node_id,field_code,is_external_send) VALUES (?,?,1)')
      .run(f.node, f.code);
  }
  const taskId = db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,task_source,confidentiality_level,target_summary,creator_name,task_status,
       outbound_permission,created_at,updated_at,process_code)
      VALUES ('J49-T-1','J49 任务','current_optimization','manual_create','normal','J49 窗统计覆盖','J49 管理员','draft',0,?,?,?)`)
    .run(WIN_START, WIN_START, PROCESS).lastInsertRowid;

  // ── ⓪ 四张任务值表都必须放得下窗口标准差 ─────────────────────────────────
  // 这条先于落表：少一张表就少一层的 __std，而那正是 J49 的形态。
  const VALUE_TABLES = ['task_process_metric_values', 'task_raw_material_metric_values',
    'task_product_result_values', 'task_stage_result_values'];
  check('四张任务值表都有可放窗口标准差的列', () => {
    const lacking = VALUE_TABLES.filter(table => !(db.prepare(`PRAGMA table_info(${table})`).all())
      .some(col => col.name === 'fluctuation_value'));
    assert.deepStrictEqual(lacking, [],
      `这些任务值表没有可放窗口标准差的列，对应层的 {field}__std 必然恒缺：${JSON.stringify(lacking)}`);
  });

  // ── 走真实落表入口（窗统计落任务的唯一路径）────────────────────────────────
  const stats = {};
  for (const f of FIELDS) stats[f.code] = { mean: f.mean, std: f.std, n: 24 };
  historianImportService.fillTaskFromWindowStats(taskId, stats, {
    window_id: 1, batch_id: null, win_start: WIN_START, win_end: WIN_END,
    stats_json: '{}', status: 'confirmed', task_id: taskId,
    created_at: WIN_START, process_code: PROCESS,
  });

  const detail = processRepository.getTaskDetail(taskId);
  const ctx = taskContextBuilder.build(detail);

  /** 把上下文包摊平成 {field_code: {mean, std, layer}}，不写死字段名。 */
  const flatten = (pkg) => {
    const out = new Map();
    for (const mat of (pkg.layer2_raw_material || [])) {
      for (const m of (mat.metrics || [])) out.set(m.field_code, { mean: m.value, std: m.fluctuation_value, layer: 'layer2' });
    }
    for (const area of (pkg.layer3_process_dynamic || [])) {
      for (const st of (area.stages || [])) {
        for (const u of (st.units || [])) {
          for (const m of (u.metrics || [])) out.set(m.field_code, { mean: m.actual_value, std: m.fluctuation_value, layer: 'layer3' });
        }
      }
    }
    for (const r of (pkg.layer4_intermediate || [])) {
      out.set(r.result_code, { mean: r.current_value, std: r.fluctuation_value, layer: 'layer4' });
    }
    for (const p of (pkg.layer5_product_quality || [])) {
      out.set(p.field_code, { mean: p.actual_value != null ? p.actual_value : p.current_value, std: p.fluctuation_value, layer: 'layer5' });
    }
    return out;
  };
  const flat = flatten(ctx);

  check('四条落表分支一条都没漏', () => {
    const layers = FIELDS.map(f => (flat.get(f.code) || {}).layer);
    assert.deepStrictEqual(layers, FIELDS.map(f => f.layer),
      `每个字段必须按图谱节点类型落到对应层，实际 ${JSON.stringify(layers)}`
      + '——夹具本身要覆盖 device/source/sink/sample 四条分支，否则下面的断言只验了一条');
  });

  check('凡是参与窗统计的字段，均值与窗口标准差都取得到', () => {
    const missing = [];
    for (const f of FIELDS) {
      const got = flat.get(f.code);
      if (!got) { missing.push(`${f.code}: 上下文包里根本没有`); continue; }
      if (typeof got.mean !== 'number') missing.push(`${f.code}: 取不到均值（${got.layer}）`);
      if (typeof got.std !== 'number') missing.push(`${f.code}: 取不到窗口标准差（${got.layer}）`);
    }
    assert.deepStrictEqual(missing, [],
      `窗统计字段必须均值与 std 齐全，否则模型侧 {field}__std 恒缺：\n  ${missing.join('\n  ')}`);
  });

  check('窗口标准差是那个真值，不是 0 也不是均值', () => {
    for (const f of FIELDS) {
      const got = flat.get(f.code);
      assert.strictEqual(got.std, f.std, `${f.code}（${got.layer}）的窗口标准差应为 ${f.std}，实际 ${got.std}`);
      assert.strictEqual(got.mean, f.mean, `${f.code}（${got.layer}）的均值应为 ${f.mean}，实际 ${got.mean}`);
    }
  });

  check('窗口标准差不外发：脱敏后的包里这三层不得再有它', () => {
    const desensitized = desensitizationPipeline.desensitize(taskId, ctx, {});
    const leaked = [];
    for (const mat of (desensitized.layer2_raw_material || [])) {
      for (const m of (mat.metrics || [])) {
        if (Object.prototype.hasOwnProperty.call(m, 'fluctuation_value')) leaked.push(`layer2:${m.field_code}`);
      }
    }
    for (const r of (desensitized.layer4_intermediate || [])) {
      if (Object.prototype.hasOwnProperty.call(r, 'fluctuation_value')) leaked.push(`layer4:${r.result_code}`);
    }
    for (const p of (desensitized.layer5_product_quality || [])) {
      if (Object.prototype.hasOwnProperty.call(p, 'fluctuation_value')) leaked.push(`layer5:${p.field_code}`);
    }
    assert.deepStrictEqual(leaked, [],
      `这三层的脱敏分支都只处理主值，留着 std 就会出现「均值被扰动、标准差是原值」，`
      + `从这对数能反推真实量级：${JSON.stringify(leaked)}`);
    // 反向确认夹具没白跑：原始包里这三层确实有 std，否则上面那条是恒真的。
    const originalHasStd = FIELDS.filter(f => f.layer !== 'layer3')
      .every(f => typeof (flat.get(f.code) || {}).std === 'number');
    assert.ok(originalHasStd, '夹具前提：原始包里这三层必须带 std，否则"不外发"是恒真断言');
  });
}
