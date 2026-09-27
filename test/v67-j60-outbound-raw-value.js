/**
 * TC67-J60-OUTBOUND-RAW-VALUE —— 外发内容里不得留下未脱敏的原始测量值。
 *
 * 由来：2026-09-19 阶段 6 为了证「离线导出与直连同源」，第一次**拿库里的真值去反查
 * 外发内容**，一次抓出两处：
 *   ① `layer6_constraint_boundary` 整层没进脱敏（actual_value 与 safe_range 都是原值）；
 *   ② layer3 的 metric 对象里 `current_value` / `value_t_minus_1` / `value_t_minus_2`
 *      三列从来没人管——同一个对象里 `"actual_value": 6.153`（已脱敏）紧挨着
 *      `"current_value": 7.995087719298245`（原值）。
 * 两处都是**直连与离线共有的**：它们用同一份外发构建器。
 *
 * 这道门守两件事：
 *   A. **能力**：脱敏后这些键必须落到同一坐标系，取不到映射一律剔除，绝不留原值。
 *   B. **将来**：候选列从 `task_process_metric_values` 的**库表结构现取**，
 *      新增一个原始值列而没人接进脱敏，这道门当场红——不必等下一次人工反查。
 *      ⚠ 这一条是本门的重点：①②之所以能活这么久，正是因为清单是手写的。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const R = path.resolve(__dirname, '..');
let failed = 0;
function t(name, fn) {
  try { fn(); console.log('  ✓ ' + name); }
  catch (e) { failed++; console.error('  ✗ ' + name + '\n    ' + (e && e.message)); }
}

app.whenReady().then(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-j60-'));
  try {
    app.setPath('userData', dir);
    console.log('TC67-J60-OUTBOUND-RAW-VALUE');
    const database = require(path.join(R, 'dist/main/database'));
    database.initDatabase(path.join(dir, 'j60.db'));
    const db = database.getDatabase();
    const { desensitizationPipeline } = require(path.join(R, 'dist/services/desensitization-pipeline'));

    // task_field_mappings 有指向 analysis_tasks 的外键，先建一个最小任务
    const userId = Number(db.prepare("INSERT INTO users (username,display_name,password_hash,role) VALUES ('j60','J60','x','operator')").run().lastInsertRowid);
    const TASK_ID = Number(db.prepare(`INSERT INTO analysis_tasks (task_code,task_name,task_type,task_source,task_status,confidentiality_level,creator_name,creator_user_id,process_code,target_summary)
      VALUES ('J60-T1','J60 夹具','current_optimization','manual','draft','normal','J60',?,'j60_proc','脱敏门夹具')`).run(userId).lastInsertRowid);
    const MAPPED = 'j60_mapped';
    const UNMAPPED = 'j60_unmapped';
    // P2_AFFINE：y = 2x + 1（epsilon 0），便于逐值验算，不靠"看起来变了"判断
    db.prepare(`INSERT INTO task_field_mappings
      (task_id, target_field_category, original_field_code, original_field_name,
       original_value, desensitized_value, strategy_type, strategy_params_json)
      VALUES (?, 'metric', ?, '被映射字段', '0', '0', 'P2_AFFINE', ?)`)
      .run(TASK_ID, MAPPED, JSON.stringify({ a: 2, b: 1, epsilon: 0 }));

    // ── A. 能力：两处修复各自真调 ─────────────────────────────────────────────
    const pkg = {
      layer3_process_dynamic: [{ stages: [{ units: [{ metrics: [
        // ⚠ 键名用 task-context-builder **真实产出**的 t_minus_1/t_minus_2，不是库表列名 value_t_minus_1——
        // 夹具曾写库表列名，真实包里从不出现这个键，于是本门恒绿、修复在生产上是死的（Z1 装机被覆盖闸拦下）。
        { field_code: MAPPED, actual_value: 999, current_value: 500, t_minus_1: 250, t_minus_2: 125 },
        { field_code: UNMAPPED, current_value: 777 },
      ] }] }] }],
      layer6_constraint_boundary: [
        { field_code: MAPPED, field_name: '被映射字段', actual_value: 500, safe_range: { min: 400, max: 600 }, constraint_type: 'soft' },
        { field_code: UNMAPPED, field_name: '没映射字段', actual_value: 777, safe_range: { min: 700, max: 800 }, constraint_type: 'soft' },
      ],
    };
    desensitizationPipeline.processLayer6(pkg, TASK_ID);
    desensitizationPipeline.processResidualRawValues(pkg, TASK_ID);
    const metrics = pkg.layer3_process_dynamic[0].stages[0].units[0].metrics;
    const l6 = pkg.layer6_constraint_boundary;

    t('layer3 残留原始值列按同一仿射变换（2x+1），不是随便扰动', () => {
      assert.strictEqual(metrics[0].current_value, 1001, 'current_value 必须映射为 2*500+1');
      assert.strictEqual(metrics[0].t_minus_1, 501, 't_minus_1（T-1）必须一并映射');
      assert.strictEqual(metrics[0].t_minus_2, 251, 't_minus_2（T-2）必须一并映射');
    });

    t('layer3 已处理的键不得被二次变换（双重脱敏会让坐标系错位）', () => {
      assert.strictEqual(metrics[0].actual_value, 999, 'actual_value 由各层策略处理，残留清扫不得再动它');
    });

    t('取不到映射时剔除数值，绝不留原值', () => {
      assert.strictEqual(metrics[1].current_value, '[已剔除-无可用脱敏映射]');
      assert.strictEqual(l6[1].actual_value, '[已剔除-无可用脱敏映射]');
      assert.strictEqual(l6[1].safe_range.min, '[已剔除-无可用脱敏映射]');
    });

    t('layer6 的值与安全区间同步变换，且与字段值同坐标系', () => {
      assert.strictEqual(l6[0].actual_value, 1001, 'layer6 actual_value 必须走同一映射');
      assert.strictEqual(l6[0].safe_range.min, 801, 'safe_range.min = 2*400+1');
      assert.strictEqual(l6[0].safe_range.max, 1201, 'safe_range.max = 2*600+1');
      assert.strictEqual(l6[0].actual_value, metrics[0].current_value,
        '同一字段同一原值，在 layer6 与 layer3 必须得到同一个脱敏值——否则模型拿脱敏值比真实区间，判断全错');
    });

    // ── B. 将来：候选列从库表结构现取，不是手写清单 ───────────────────────────
    t('库里每一个原始值列都必须有人负责脱敏（新增列自动被抓）', () => {
      const cols = db.prepare("SELECT name FROM pragma_table_info('task_process_metric_values')").all().map(r => r.name);
      // 判定"原始值列"：名字里带 value 的数值列（库表结构是唯一来源，不手写清单）
      const rawValueCols = cols.filter(n => /value/i.test(n) && n !== 'value_text');
      assert(rawValueCols.length >= 5, '候选集太小，判据会恒真：实际 ' + JSON.stringify(rawValueCols));

      // 各层策略处理的键（layer3 的分支里逐个赋值过）
      const HANDLED_BY_LAYERS = ['actual_value', 'setpoint_value', 'average_value', 'max_value', 'min_value', 'fluctuation_value'];
      // 残留清扫接管的键（与实现里的 RESIDUAL_KEYS 保持一致）
      const src = fs.readFileSync(path.join(R, 'src/services/desensitization-pipeline.ts'), 'utf8');
      const m = src.match(/const RESIDUAL_KEYS = \[([^\]]*)\]/);
      assert(m, '找不到 RESIDUAL_KEYS 定义');
      const residual = m[1].split(',').map(x => x.trim().replace(/^'|'$/g, '')).filter(Boolean);
      assert(residual.length > 0, 'RESIDUAL_KEYS 为空：清扫等于没做');

      // 库表列进包时可能被改名（value_t_minus_1 → t_minus_1）；清扫认的是**包里的键**，
      // 所以按组装器源码现取「列 → 包键」再判，不手写对照表
      const builder = fs.readFileSync(path.join(R, 'src/services/task-context-builder.ts'), 'utf8');
      const packageKeyOf = (col) => {
        const hit = builder.match(new RegExp('(\\w+):\\s*\\(m as any\\)\\.' + col + '\\b'));
        return hit ? hit[1] : col;
      };
      const covered = new Set([...HANDLED_BY_LAYERS, ...residual]);
      const orphan = rawValueCols.filter(c => !covered.has(packageKeyOf(c)));
      assert.strictEqual(packageKeyOf('value_t_minus_1'), 't_minus_1', '组装器的 T-1 键名解析失败，门自身失明');
      assert.deepStrictEqual(orphan, [],
        '这些原始值列没有任何人负责脱敏，会原样出境：' + JSON.stringify(orphan)
        + '。要么接进 RESIDUAL_KEYS，要么在层处理器里处理；'
        + '不要为了过门把它加进 HANDLED_BY_LAYERS——那是谎报。');
    });

    console.log(failed === 0 ? 'TC67-J60-OUTBOUND-RAW-VALUE 全部通过' : `TC67-J60-OUTBOUND-RAW-VALUE 失败 ${failed} 项`);
  } catch (e) {
    console.error((e && e.stack) || e);
    failed += 1;
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { void e; }
  }
  app.exit(failed === 0 ? 0 : 1);
});
