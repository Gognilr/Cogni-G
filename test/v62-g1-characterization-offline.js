'use strict';
/**
 * V6.2 G1 · 现状表征与不可替代基线（离线部分）— 门 TC62-BASE
 *
 * 两层断言：
 *   ① golden diff —— 完整快照必须与 test/fixtures/v62-g1/offline-baseline.golden.json 逐字段一致。
 *      任何语义改动都会在这里显形，改动者必须显式重刷 golden 并在完成记录里说明差异。
 *   ② 具名的现存错误行为断言 —— 把"错在哪、由谁纠正"写成可执行断言。I1/I2 纠正后
 *      这些断言会失败，那是**预期**的：届时必须把断言改写为纠正后的语义，而不是删掉。
 *
 * 重刷 golden：设置环境变量 V62_G1_UPDATE_GOLDEN=1 运行本测试。
 * 不允许在未阅读 diff 的情况下重刷。
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const ROOT = path.resolve(__dirname, '..');
const GOLDEN_PATH = path.join(ROOT, 'test', 'fixtures', 'v62-g1', 'offline-baseline.golden.json');
const UPDATE = process.env.V62_G1_UPDATE_GOLDEN === '1';

function diffPaths(actual, expected, prefix = '', out = []) {
  const isObj = v => v !== null && typeof v === 'object';
  if (!isObj(actual) || !isObj(expected)) {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      out.push(`${prefix || '<root>'}: 实际=${JSON.stringify(actual)} 期望=${JSON.stringify(expected)}`);
    }
    return out;
  }
  const keys = new Set([...Object.keys(actual), ...Object.keys(expected)]);
  for (const key of keys) {
    const next = prefix ? `${prefix}.${key}` : key;
    diffPaths(actual[key], expected[key], next, out);
  }
  return out;
}

app.whenReady().then(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v62g1-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(ROOT, 'dist/main/database'));
    database.initDatabase(path.join(dir, 'v62g1.db'));

    const fixture = require('./fixtures/v62-g1-characterization.js');
    const ctx = fixture.buildFixture(ROOT);
    const snapshot = fixture.collectSnapshot(ROOT, ctx);

    // ── ① golden diff ───────────────────────────────────────────────────
    if (UPDATE || !fs.existsSync(GOLDEN_PATH)) {
      fs.mkdirSync(path.dirname(GOLDEN_PATH), { recursive: true });
      fs.writeFileSync(GOLDEN_PATH, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
      console.log(`[V6.2 G1] 已写入 golden 基线：${path.relative(ROOT, GOLDEN_PATH)}`);
      if (!UPDATE) {
        throw new Error('golden 基线缺失，已生成；请人工复核内容后重新运行本测试以进入比对模式');
      }
    } else {
      const golden = JSON.parse(fs.readFileSync(GOLDEN_PATH, 'utf8'));
      assert.strictEqual(snapshot.fixture_version, golden.fixture_version, '夹具版本变化必须同步 golden 与完成记录');
      const diffs = diffPaths(snapshot, golden);
      if (diffs.length) {
        throw new Error(`[V6.2 G1] 现状基线发生 ${diffs.length} 处偏移，若为有意的语义纠正请重刷 golden 并在完成记录逐条说明：\n  ${diffs.join('\n  ')}`);
      }
    }

    // ── ② 现存错误行为的具名断言（纠正后必须改写，不得删除） ─────────────
    const overlay = snapshot.overlay;
    assert.strictEqual(overlay.available, true, '叠加应可用');

    // W-1 跨量纲求均值：MIX 绑定 °C(120) 与 kPa(300)，当前实现直接取算术平均 210。
    //     纠正任务：I1（改为主显示指标 + 逐字段标准化偏差）。
    const mix = overlay.nodes.find(n => n.alias === 'MIX');
    assert.strictEqual(mix.measured_mean, 210, 'W-1 跨量纲均值现状必须为 (120+300)/2');
    assert.strictEqual(mix.golden_mean, 150, 'W-1 黄金侧同样跨量纲：(100+200)/2');
    assert.strictEqual(mix.relative_deviation, 0.4, 'W-1 偏差由两个无可比性的均值相除得到');

    // W-2 NULL process_code 遗留节点跨工艺可见：LEGACY 无工艺归属却进入 G1C 叠加。
    //     纠正任务：I1（§九 第 4 项，须先做数据归属裁定）。
    assert.ok(overlay.nodes.some(n => n.alias === 'LEGACY'), 'W-2 遗留节点当前会出现在每个工艺的叠加中');

    // W-3 叠加按 updated_at DESC 取"最新更新任务"，同批多任务时结果会漂移。
    //     纠正任务：I1（改读权威 evidence snapshot）。
    assert.notStrictEqual(mix.measured_mean, 999, 'W-3 当前取的是 updated_at 最新的任务，不是权威快照');

    // W-4 黄金参照按 pinned_at DESC LIMIT 1 取单个"最新钉选"，不是条件匹配族。
    //     纠正任务：I5（条件匹配黄金批次族）。
    assert.strictEqual(overlay.golden_available, true, 'W-4 黄金可用');
    assert.strictEqual(mix.golden_mean, 150, 'W-4 取的是 pinned_at 更新的那个黄金任务（10/10 的旧黄金被丢弃）');

    // W-5 全局物理校验不按工艺过滤：G1X 的 X_M 与 G1C 的 RX 一同出现在违规表。
    //     纠正任务：I2（衡算引擎 v2 以 ReconciliationService 为正式事实源）。
    const globalAliases = snapshot.global_physics.mass_violations.map(v => v.alias);
    assert.ok(globalAliases.includes('RX'), 'W-5 本工艺失衡节点应在列');
    assert.ok(globalAliases.includes('X_M'), 'W-5 他工艺节点当前同样进入全局衡算结果');

    // W-6 DVR 路径同样无工艺过滤，且按全局 field_code 匹配任务值。
    //     纠正任务：I2。
    const dvrDefault = snapshot.task_balance_variants.default_tolerance;
    assert.strictEqual(dvrDefault.tol, 0.05, 'W-6 无 G4 规则、无 app_settings 时回退到硬编码 5%');
    const dvrAliases = dvrDefault.violations.map(v => v.alias);
    assert.ok(dvrAliases.includes('RX') && dvrAliases.includes('X_M'), 'W-6 他工艺节点当前也进入任务级衡算违规');

    // W-6b 出厂态的"5% 容差"并非硬编码回退，而是内置 G4 规则 GLOBAL-MASS-BALANCE
    //      的 upper_bound=5 恰好等于硬编码默认值。两者数值相同容易被误读为同一来源。
    //      纠正任务：I2（容差须按工艺/产品/工况可解释，且来源必须在结果中显式声明）。
    assert.deepStrictEqual(
      snapshot.builtin_mass_balance_rule, { present: true, enabled: 1, upper_bound: 5 },
      'W-6b 出厂内置规则决定新库实际容差'
    );
    assert.strictEqual(snapshot.task_balance_variants.as_seeded.tol, 0.05, 'W-6b 出厂态容差来自规则而非回退');
    assert.deepStrictEqual(snapshot.builtin_cyclic_classes, [], 'W-6b 新库无任何周期设备豁免类目');

    // C-1 容差解析链（这是**正确**行为，登记为不可回退的基线）：
    //     G4 规则 upper_bound 优先于 app_settings，app_settings 优先于默认 0.05。
    assert.strictEqual(snapshot.task_balance_variants.app_setting_tolerance.tol, 0.3, 'C-1 app_settings 覆盖默认值');
    assert.strictEqual(snapshot.task_balance_variants.g4_rule_tolerance_wins.tol, 0.03, 'C-1 G4 规则优先于 app_settings');

    // C-2 周期设备豁免（正确行为基线）：设备类目命中 cycle_type_defs 时标"不适用"而非误报。
    const exempt = snapshot.task_balance_variants.cyclic_class_exempt;
    assert.ok(exempt.skipped_cyclic.some(s => s.alias === 'RX'), 'C-2 reactor 类目应进入周期豁免');
    assert.ok(!exempt.violations.some(v => v.alias === 'RX'), 'C-2 豁免节点不再报违规');

    // W-7 numPareto 只是把 num_pareto_solutions 透传给 ML，TS 侧不做任何非支配筛选；
    //     在 O3 证明非支配集合前不得称 Pareto 前沿。纠正任务：O3。
    const econ = snapshot.econ_payload;
    assert.strictEqual(econ.profit_three_strategy_points.payload.num_pareto_solutions, 3, 'W-7 仅透传数量');
    assert.ok(!('pareto_front' in econ.profit_three_strategy_points.payload), 'W-7 TS 侧无前沿计算');
    assert.strictEqual(econ.profit_single.payload.num_pareto_solutions, undefined, 'numPareto<2 时不带该键');

    // W-8 经济系数不按工艺过滤（本轮表征新发现）：payload 的 process_code 是 G1C，
    //     econ_coeffs 却把出厂针刺焦工艺的系数全量带上。`field_economics` 无工艺列，
    //     工艺归属只存在于 field_dictionary.process_code，三个分支查询均未 JOIN。
    //     后果：本工艺的寻优目标函数被他工艺系数污染，且这些系数会随 payload 进入 ML。
    //     纠正任务：I7（经济与可执行建议口径）与 O1（约束编译，需按工艺作用域取系数）。
    const profitCoeffs = Object.keys(econ.profit_single.payload.econ_coeffs);
    assert.ok(profitCoeffs.includes('g1c_f_out'), 'W-8 本工艺系数在列');
    assert.ok(
      profitCoeffs.some(code => code.startsWith('prod_needle_coke_') || code.startsWith('rm_')),
      'W-8 他工艺出厂系数当前同样进入本工艺 payload'
    );
    assert.strictEqual(econ.profit_single.payload.process_code, 'G1C', 'W-8 payload 自称 G1C 工艺');

    // C-3 经济寻优安全门（正确行为基线）：空 process_code 直接阻断，不落默认工艺。
    assert.strictEqual(econ.empty_process_blocked.ok, false, 'C-3 空工艺必须阻断');

    // C-4 目标口径基线：cost 分支只取负系数并取绝对值、方向强制 minimize；
    //     energy 分支只取绑定到 energy 条目的字段。出厂种子已有能耗绑定，故此处 ok=true
    //     （不是降级路径；无绑定时的降级分支由 W-8 修复后另行补例）。
    assert.strictEqual(econ.cost_with_bounds.payload.econ_sense, 'minimize', 'C-4 成本方向强制最小化');
    assert.ok(
      Object.values(econ.cost_with_bounds.payload.econ_coeffs).every(v => v > 0),
      'C-4 成本系数取绝对值'
    );
    assert.strictEqual(econ.energy_seeded_links.payload.econ_sense, 'minimize', 'C-4 能耗方向强制最小化');

    console.log('[V6.2 G1] 离线现状表征基线通过（门 TC62-BASE 离线部分）');
  } finally {
    try { if (database) database.closeDatabase(); } catch (_) { /* 关库失败不掩盖主错误 */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* 临时目录回收失败不阻断 */ }
  }
  // 不用 app.quit()：实测其会吞掉退出码（见 scripts/test-exit-code-census.js）。
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
