'use strict';
/**
 * TC64-SEMANTIC-FILL —— V6.4 D3：字段语义身份层落数据
 *
 * 不做"有非 UNKNOWN 行就算过"的弱断言——那种门在有人批量填猜测值时同样会绿。
 * 这里**逐字段锚定具体量类与规范单位**，并单列一条"保留 UNKNOWN 的字段必须仍是 UNKNOWN"，
 * 把"不猜"这条纪律本身也钉住：日后谁为了把数字做好看而给馏程填上 TEMPERATURE，这门会红。
 */
const assert = require('assert');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const failed = [];
const passed = [];
function check(name, fn) {
  try { fn(); passed.push(name); }
  catch (e) { failed.push(`${name}：${e && e.message}`); }
}

const FIELD_DICTIONARY_COUNT = 36;   // R40 新增六条演示数量字段后，当前针状焦字典共 36 行
const BASELINE_UNKNOWN_COUNT = 30;   // D3 修复前：原 30 行全是 UNKNOWN

async function main() {
  const database = require(path.join(root, 'dist', 'main', 'database'));
  database.initDatabase(':memory:');
  const db = database.getDatabase();
  const seeds = require(path.join(root, 'dist', 'main', 'db-seeds-semantics'));

  const rows = db.prepare(`SELECT field_code, quantity_kind, canonical_unit, value_semantics,
      instrument_role, decision_role, medium, phase, mapping_status, mapping_confidence,
      basis_actual_or_standard, basis_ref_temperature_c, basis_ref_pressure_kpa
    FROM field_dictionary`).all();
  const byCode = new Map(rows.map(r => [r.field_code, r]));

  check('字段字典为 36 行（含 R40 六条演示数量字段，语义填充不重复造字段）', () => {
    assert.strictEqual(rows.length, FIELD_DICTIONARY_COUNT, `实际 ${rows.length} 行`);
  });

  check('UNKNOWN 行数显著低于修复前的 30', () => {
    const unknown = rows.filter(r => !r.quantity_kind || r.quantity_kind === 'UNKNOWN').length;
    assert.ok(unknown < BASELINE_UNKNOWN_COUNT, `UNKNOWN 仍有 ${unknown} 行，未低于基线 ${BASELINE_UNKNOWN_COUNT}`);
    assert.strictEqual(unknown, seeds.NEEDLE_COKE_SEMANTICS_DEFERRED.length,
      `剩余 UNKNOWN 应恰好等于代码里显式登记的保留项（${seeds.NEEDLE_COKE_SEMANTICS_DEFERRED.length} 个），实际 ${unknown}`);
  });

  // ── 逐字段锚定：抽样覆盖温度/压力/密度/组成/液位/比值六类 ────────────────
  const ANCHORS = [
    ['c101_top_temp', 'TEMPERATURE', '℃', 'INSTANT', 'GAS'],
    ['dc101_top_pressure', 'PRESSURE', 'MPa', 'INSTANT', 'GAS'],
    ['rm_fcc_slurry_density_20', 'DENSITY', 'g/cm³', 'LAB_RESULT', 'LIQUID'],
    ['prod_needle_coke_sulfur', 'COMPOSITION', '%', 'LAB_RESULT', 'SOLID'],
    ['t101_interface_level', 'LEVEL', '%', 'INSTANT', 'LIQUID'],
    ['recycle_ratio', 'RATIO', null, 'INSTANT', 'LIQUID'],
  ];
  for (const [code, kind, unit, semantics, phase] of ANCHORS) {
    check(`锚定 ${code} → ${kind}`, () => {
      const row = byCode.get(code);
      assert.ok(row, `字段 ${code} 不存在`);
      assert.strictEqual(row.quantity_kind, kind, `量类应为 ${kind}，实际 ${row.quantity_kind}`);
      assert.strictEqual(row.canonical_unit, unit, `规范单位应为 ${unit}，实际 ${row.canonical_unit}`);
      assert.strictEqual(row.value_semantics, semantics);
      assert.strictEqual(row.phase, phase);
      assert.strictEqual(row.mapping_status, 'APPROVED', 'mapping_status 应已从 DRAFT 推进');
    });
  }

  check('声明标准态的字段必须带参比温压（v70 不变式 3）', () => {
    const bad = rows.filter(r => r.basis_actual_or_standard === 'STANDARD'
      && (r.basis_ref_temperature_c == null || r.basis_ref_pressure_kpa == null));
    assert.strictEqual(bad.length, 0, `以下字段声明 STANDARD 却缺参比温压：${bad.map(b => b.field_code).join('、')}`);
    const std20 = byCode.get('rm_fcc_slurry_density_20');
    assert.strictEqual(std20.basis_actual_or_standard, 'STANDARD');
    assert.strictEqual(std20.basis_ref_temperature_c, 20, '「20℃密度」的参比温度必须是 20');
    const nm3 = byCode.get('rm_fuel_gas_h2s');
    assert.strictEqual(nm3.basis_ref_temperature_c, 0, 'Nm³ 指常态体积，参比温度应为 0℃');
  });

  check('未声明标准态的字段不得凭空带参比温压', () => {
    const bad = rows.filter(r => r.basis_actual_or_standard !== 'STANDARD'
      && (r.basis_ref_temperature_c != null || r.basis_ref_pressure_kpa != null));
    assert.strictEqual(bad.length, 0, `以下字段没声明 STANDARD 却带了参比：${bad.map(b => b.field_code).join('、')}`);
  });

  // ── "不猜"这条纪律本身要能被门守住 ──────────────────────────────────────
  check('显式保留 UNKNOWN 的字段必须仍是 UNKNOWN（不许为凑覆盖率填猜测值）', () => {
    assert.ok(seeds.NEEDLE_COKE_SEMANTICS_DEFERRED.length > 0, '保留清单不能是空的');
    for (const item of seeds.NEEDLE_COKE_SEMANTICS_DEFERRED) {
      const row = byCode.get(item.field_code);
      assert.ok(row, `保留清单里的 ${item.field_code} 不在字典中`);
      assert.strictEqual(row.quantity_kind, 'UNKNOWN',
        `${item.field_code} 被填成了 ${row.quantity_kind}；保留理由：${item.reason}`);
      assert.ok(item.reason && item.reason.length > 5, '每个保留项必须写明理由');
    }
  });

  check('已标注字段全部通过枚举校验（与 v70 CHECK 同源）', () => {
    const KINDS = new Set(['TEMPERATURE','PRESSURE','MASS_FLOW','MOLAR_FLOW','VOLUME_FLOW','MASS','VOLUME',
      'LEVEL','COMPOSITION','DENSITY','VISCOSITY','ENERGY','POWER','DURATION','RATIO','COUNT','CURRENCY','DIMENSIONLESS','UNKNOWN']);
    const SEMANTICS = new Set(['INSTANT','RATE','TOTAL','LAB_RESULT','STATE','SETPOINT']);
    const ROLES = new Set(['PV','SP','OP','MODE','NONE']);
    const DECISIONS = new Set(['MV','CV','QV','DV','STATE','DERIVED','UNKNOWN']);
    const PHASES = new Set(['GAS','LIQUID','SOLID','MULTIPHASE','UNKNOWN']);
    for (const r of rows) {
      assert.ok(KINDS.has(r.quantity_kind), `${r.field_code} 量类越界：${r.quantity_kind}`);
      assert.ok(SEMANTICS.has(r.value_semantics), `${r.field_code} 值语义越界：${r.value_semantics}`);
      assert.ok(ROLES.has(r.instrument_role), `${r.field_code} 仪表角色越界：${r.instrument_role}`);
      assert.ok(DECISIONS.has(r.decision_role), `${r.field_code} 决策角色越界：${r.decision_role}`);
      assert.ok(PHASES.has(r.phase), `${r.field_code} 相态越界：${r.phase}`);
      assert.ok(r.mapping_confidence >= 0 && r.mapping_confidence <= 1, `${r.field_code} 置信度越界`);
    }
  });

  check('反例：写入枚举外的 quantity_kind 必须被数据库拒绝', () => {
    // 判据是"写不进去"这个能力，不是错误文案长什么样：v70 只在迁移后做事后校验，
    // DDL 上没有 CHECK，故 v88 用 BEFORE INSERT/UPDATE 触发器强制。错误码是
    // SQLITE_CONSTRAINT_TRIGGER，文案是中文，按 /CHECK/ 匹配会误判成"没守住"。
    const before = db.prepare("SELECT quantity_kind FROM field_dictionary WHERE field_code='c101_top_temp'").get().quantity_kind;
    assert.throws(
      () => db.prepare("UPDATE field_dictionary SET quantity_kind='TEMPRATURE' WHERE field_code='c101_top_temp'").run(),
      /越界|constraint/i,
      '枚举外取值必须在写入时被拒绝，否则语义层可以被随手写脏，且要等到下次启动跑迁移校验才炸',
    );
    const after = db.prepare("SELECT quantity_kind FROM field_dictionary WHERE field_code='c101_top_temp'").get().quantity_kind;
    assert.strictEqual(after, before, '被拒之后原值必须纹丝不动');

    assert.throws(
      () => db.prepare(`INSERT INTO field_dictionary (field_code, field_name, quantity_kind)
                        VALUES ('tc64_bad_kind','越界探针','NOT_A_KIND')`).run(),
      /越界|constraint/i,
      'INSERT 路径同样要守——只守 UPDATE 等于留了个后门',
    );
  });

  check('幂等：再跑一次种子不改写任何已标注行', () => {
    const before = db.prepare("SELECT field_code, quantity_kind, mapping_status FROM field_dictionary ORDER BY field_code").all();
    const r = seeds.seedNeedleCokeFieldSemantics(db);
    const after = db.prepare("SELECT field_code, quantity_kind, mapping_status FROM field_dictionary ORDER BY field_code").all();
    assert.strictEqual(JSON.stringify(after), JSON.stringify(before), '二次运行不得改动任何行');
    assert.strictEqual(r.filled, 0, `二次运行不应再写入，实际写了 ${r.filled} 行`);
  });

  check('不覆盖用户/行业包已标注的语义', () => {
    db.prepare("UPDATE field_dictionary SET quantity_kind='DIMENSIONLESS' WHERE field_code='prod_needle_coke_cte'").run();
    seeds.seedNeedleCokeFieldSemantics(db);
    const row = db.prepare("SELECT quantity_kind FROM field_dictionary WHERE field_code='prod_needle_coke_cte'").get();
    assert.strictEqual(row.quantity_kind, 'DIMENSIONLESS',
      '人做过的语义判断，种子无权改写——只补未标注的行');
  });

  console.log(`\n通过 ${passed.length} 项：`);
  passed.forEach(n => console.log(`  ✓ ${n}`));
  if (failed.length) {
    console.log(`\n失败 ${failed.length} 项：`);
    failed.forEach(n => console.log(`  ✗ ${n}`));
  }
  console.log(`\nTC64-SEMANTIC-FILL：${passed.length}/${passed.length + failed.length}`);
  app.exit(failed.length ? 1 : 0);
}

app.whenReady().then(main).catch(e => { console.error(e); app.exit(1); });
