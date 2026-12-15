'use strict';

/**
 * V6.8 S3-1（R21 / R28）· 工艺包预置化验方法与重复性 r。
 *
 *   ① 迁移 v108：新库有两列与两道触发器；触发器挡住 0 / 负数 / 文本；重跑幂等；
 *      中途失败整体回滚（预置同名但不合格的触发器 → verify 抛错 → 两列都没加上）；反向脚本回到 v107 形态；
 *   ② 随包 FCC：11 个化验字段都有方法；有明确数值的 4 项带 r 且标「参考值，未经化验室确认」；其余 r 为空；
 *      包 sha256 与内容一致（导入校验能过）；
 *   ③ 导入：带 r 的包写入 r 与说明；**旧包不带这两个键**，按 overwrite 导入也不得把现场已改的 r 冲成空；
 *   ④ 导出：新库显式保留空值，区别于缺列旧包；
 *   ⑤ 字典写入：传有限正数写入；0 / 负数 / 非数字拒绝；不传不清零；null 清空；
 *   ⑥ 容差取值（fail-closed）：有 r 的目标给容差；没有 r 的目标列进 missing 并写人话原因，**不当 0、不当无穷大**；
 *      说明里写「参考值」的目标标为待化验室确认；
 *   ⑦ 字典编辑界面：有 r 与说明两个输入框，校验完整有限数值、填了非正数当场拦下、说明进 HTML 前 escapeHtml。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
let failed = 0;
let total = 0;
async function test(name, run) {
  total++;
  try { await run(); console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}

app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-s3-1-'));
  try {
    app.setPath('userData', dir);
    const Database = require('better-sqlite3');
    const database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 's3-1.db'));
    const db = database.getDatabase();
    const migrations = require(path.join(root, 'dist', 'main', 'db-migrations'));
    const pack = require(path.join(root, 'dist', 'services', 'industry-pack-service'));
    const { graphRepository } = require(path.join(root, 'dist', 'repositories', 'graph-repository'));
    const { toleranceForTargets } = require(path.join(root, 'dist', 'services', 'lab-repeatability-service'));
    const fccText = fs.readFileSync(path.join(root, 'resources', 'industry-packs', 'fcc.cgpack'), 'utf-8');

    await test('① 迁移 v108：列与触发器、非正数被库层挡住、幂等、中途失败回滚、反向脚本', () => {
      const cols = db.prepare('PRAGMA table_info(field_dictionary)').all().map((c) => c.name);
      assert.ok(cols.includes('repeatability_r') && cols.includes('repeatability_note'));
      db.prepare("INSERT INTO field_dictionary (field_code, field_name) VALUES ('s31_probe', '探针')").run();
      for (const bad of [0, -1, 'abc']) {
        assert.throws(() => db.prepare('UPDATE field_dictionary SET repeatability_r=? WHERE field_code=?').run(bad, 's31_probe'), /FIELD_REPEATABILITY_INVALID/, `应拒绝 ${bad}`);
      }
      db.prepare('UPDATE field_dictionary SET repeatability_r=? WHERE field_code=?').run(0.2, 's31_probe');
      migrations.migrateV108ForTest(db);   // 重跑幂等
      db.prepare("DELETE FROM field_dictionary WHERE field_code='s31_probe'").run();

      // 中途失败回滚：v107 形态的库 + 预置一条同名但不合格的触发器 → verify 失败 → 两列都不应留下
      const fresh = new Database(':memory:');
      fresh.exec('CREATE TABLE field_dictionary (field_code TEXT PRIMARY KEY, field_name TEXT NOT NULL)');
      fresh.exec("CREATE TRIGGER trg_field_dictionary_repeatability_insert BEFORE INSERT ON field_dictionary BEGIN SELECT 1; END");
      const v108 = require(path.join(root, 'dist', 'main', 'migrations', 'v108')).migration;
      assert.throws(() => v108.run(fresh), /v108/);
      const after = fresh.prepare('PRAGMA table_info(field_dictionary)').all().map((c) => c.name);
      assert.ok(!after.includes('repeatability_r') && !after.includes('repeatability_note'), '失败后不得留下半截迁移');
      // 反向脚本
      const rev = new Database(':memory:');
      rev.exec('CREATE TABLE field_dictionary (field_code TEXT PRIMARY KEY, field_name TEXT NOT NULL)');
      migrations.migrateV108ForTest(rev);
      rev.exec(migrations.V108_REVERSE_SQL);
      const back = rev.prepare('PRAGMA table_info(field_dictionary)').all().map((c) => c.name);
      assert.ok(!back.includes('repeatability_r') && !back.includes('repeatability_note'));
      assert.strictEqual(rev.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='trigger' AND name LIKE 'trg_field_dictionary_repeatability_%'").get().n, 0);
    });

    await test('② 随包 FCC：方法齐全；4 项有 r 并标参考值；其余 r 为空；包哈希自洽', () => {
      const parsed = pack.parsePackFile(fccText);   // 哈希不符会抛错
      assert.strictEqual(parsed.manifest.version, '1.2.1'); // V6.8 H18：FCC 包补结构化约束绑定后版本 1.2.0→1.2.1（包内容有意变化，哈希自洽断言照旧）
      const { FCC_LAB_METHODS } = require(path.join(root, 'scripts', 'lib', 'fcc-lab-methods'));
      const dict = Object.fromEntries(parsed.payload.field_dictionary.map((f) => [f.field_code, f]));
      const withR = [];
      for (const code of Object.keys(FCC_LAB_METHODS)) {
        const f = dict[code];
        assert.ok(f && f.test_method, `${code} 缺方法`);
        if (f.repeatability_r != null) {
          assert.ok(f.repeatability_r > 0 && /参考值，未经化验室确认/.test(f.repeatability_note), `${code} 有 r 必须标参考值`);
          withR.push(code);
        } else {
          assert.ok(/待化验室/.test(f.repeatability_note), `${code} 没有 r 必须写明待化验室给定`);
        }
      }
      assert.deepStrictEqual(withR.sort(), ['fcc_prod_gasoline_ron', 'fcc_prod_lco_density', 'fcc_prod_slurry_density', 'fcc_rm_vgo_density']);
      assert.strictEqual(dict.fcc_prod_gasoline_ron.repeatability_r, 0.2);
    });

    await test('③ 导入：带 r 的包写入；旧包（不带两个键）按 overwrite 导入不冲掉现场值', () => {
      const parsed = pack.parsePackFile(fccText);
      const res = pack.importPack(db, { manifest: parsed.manifest, payload: parsed.payload }, { strategy: 'overwrite' });
      assert.ok(res.ok, JSON.stringify(res));
      const row = db.prepare('SELECT repeatability_r, repeatability_note FROM field_dictionary WHERE field_code=?').get('fcc_rm_vgo_density');
      assert.strictEqual(row.repeatability_r, 0.0005);
      // 现场改值
      db.prepare('UPDATE field_dictionary SET repeatability_r=?, repeatability_note=? WHERE field_code=?').run(0.0004, '本厂化验室已确认', 'fcc_rm_vgo_density');
      // 旧包：去掉两个键
      const oldPayload = JSON.parse(JSON.stringify(parsed.payload));
      for (const f of oldPayload.field_dictionary) { delete f.repeatability_r; delete f.repeatability_note; }
      const res2 = pack.importPack(db, { manifest: parsed.manifest, payload: oldPayload }, { strategy: 'overwrite' });
      assert.ok(res2.ok);
      const kept = db.prepare('SELECT repeatability_r, repeatability_note FROM field_dictionary WHERE field_code=?').get('fcc_rm_vgo_density');
      assert.deepStrictEqual({ ...kept }, { repeatability_r: 0.0004, repeatability_note: '本厂化验室已确认' }, '旧包不得冲掉现场值');
    });

    await test('④ 导出：新库的重复性数值和说明必须逐列保真，包括显式空值', () => {
      const exported = pack.exportPack(db, {}, { processCode: 'fcc' });
      const byCode = Object.fromEntries(exported.payload.field_dictionary.map((f) => [f.field_code, f]));
      assert.strictEqual(byCode.fcc_rm_vgo_density.repeatability_r, 0.0004);
      assert.ok('repeatability_note' in byCode.fcc_prod_lpg_c3c4, '有说明的字段要导出说明');
      // W3-3：新版列存在时，空值必须可与不传键的旧包区分。③ 已独立覆盖旧包保留现场值。
      const rows = db.prepare("SELECT field_code,repeatability_r,repeatability_note FROM field_dictionary WHERE process_code='fcc'").all();
      assert.strictEqual(byCode.fcc_riser_outlet_temp.repeatability_r,null);
      for (const row of rows) {
        const field = byCode[row.field_code];
        assert.ok(field,row.field_code);
        for (const key of ['repeatability_r','repeatability_note']) {
          assert.ok(Object.prototype.hasOwnProperty.call(field,key),row.field_code+' 缺失 '+key);
          assert.strictEqual(field[key],row[key],row.field_code+' 的 '+key+' 未保真');
        }
      }
    });

    await test('⑤ 字典写入：正数写入；0 / 负数 / 非数字拒绝；不传不清零；null 清空', () => {
      const base = { field_code: 'fcc_prod_lpg_c3c4', field_name: '液化气 C3+C4 含量' };
      graphRepository.upsertField({ ...base, repeatability_r: 0.3, repeatability_note: '化验室已确认' });
      assert.strictEqual(db.prepare('SELECT repeatability_r FROM field_dictionary WHERE field_code=?').get(base.field_code).repeatability_r, 0.3);
      for (const bad of [0, -0.1, 'abc', Number.POSITIVE_INFINITY]) {
        assert.throws(() => graphRepository.upsertField({ ...base, repeatability_r: bad }), /大于 0/, `应拒绝 ${bad}`);
      }
      graphRepository.upsertField({ ...base });
      assert.strictEqual(db.prepare('SELECT repeatability_r FROM field_dictionary WHERE field_code=?').get(base.field_code).repeatability_r, 0.3, '不传不清零');
      graphRepository.upsertField({ ...base, repeatability_r: null });
      assert.strictEqual(db.prepare('SELECT repeatability_r FROM field_dictionary WHERE field_code=?').get(base.field_code).repeatability_r, null);
    });

    await test('⑥ 容差取值 fail-closed：有 r 给容差；没 r 列 missing（人话），不当 0 / 无穷大；参考值标待确认', () => {
      const got = toleranceForTargets(['fcc_prod_gasoline_ron', 'fcc_rm_vgo_density', 'fcc_prod_lco_cetane', 'fcc_prod_lpg_c3c4', 'not_a_field']);
      assert.deepStrictEqual(got.tolerances, { fcc_prod_gasoline_ron: 0.2, fcc_rm_vgo_density: 0.0004 });
      const missing = Object.fromEntries(got.missing.map((m) => [m.field_code, m.reason]));
      assert.deepStrictEqual(Object.keys(missing).sort(), ['fcc_prod_lco_cetane', 'fcc_prod_lpg_c3c4', 'not_a_field']);
      assert.ok(/字典管理/.test(missing.fcc_prod_lco_cetane) && /LCO 十六烷指数/.test(missing.fcc_prod_lco_cetane), '原因要写人话并指向字典管理');
      for (const code of Object.keys(missing)) assert.ok(!(code in got.tolerances), `${code} 不得有容差`);
      assert.deepStrictEqual(got.unconfirmed, ['fcc_prod_gasoline_ron'], '参考值应标为待化验室确认（VGO 密度已被现场改成本厂确认值）');
    });

    await test('⑦ 字典编辑界面：两个输入框、仅允许完整有限正数、说明 escapeHtml', async () => {
      const pg = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-process-graph.js'), 'utf8');
      assert.ok(pg.includes('id="pgDictFldRepeatability"') && pg.includes('id="pgDictFldRepeatabilityNote"'));
      const {loadRenderer} = require('./helpers/renderer-vm');
      const paths = ['feature-page-modules','process-graph-state','process-graph-api','process-graph-view','page-process-graph'];
      const fields = {pgDictFldCode:{value:'QA_R'},pgDictFldName:{value:'合成字段'},
        pgDictFldRepeatability:{value:''},pgDictFldRepeatabilityNote:{value:'本厂已确认'}};
      const writes = [], caps = [];
      const ui = loadRenderer(paths.map(p=>'src/renderer/pages/'+p+'.js'),{
        document:{addEventListener(){},getElementById:id=>fields[id] || null,querySelectorAll:()=>[]},
        requestCapabilityToken:async op=>{caps.push(op);return 'qa-token';},
        window:{api:{dict:{upsertField:async (data,token)=>{writes.push({data,token});return {ok:false};}}}},
      });
      for (const raw of ['0','-1','0.2kg','Infinity','1e999']) {
        fields.pgDictFldRepeatability.value=raw;
        await ui.call('pgDictSaveFieldEditor');
        assert.match(ui.toasts.at(-1).message,/重复性 r 必须是大于 0/);
        assert.strictEqual(ui.toasts.at(-1).type,'error');
      }
      assert.deepStrictEqual([caps.length,writes.length],[0,0]);
      for (const raw of ['0.0004','']) {
        fields.pgDictFldRepeatability.value=raw;
        await ui.call('pgDictSaveFieldEditor');
      }
      assert.deepStrictEqual(caps,['graph.edit']);
      assert.deepStrictEqual(writes.map(w=>[w.token,w.data.repeatability_r,w.data.repeatability_note]),
        [['qa-token',0.0004,'本厂已确认'],['qa-token',null,'本厂已确认']]);
      assert.ok(/escapeHtml\(e\.repeatability_note \|\| ''\)/.test(pg));
    });
  } catch (error) {
    failed++;
    console.error('  ✗ 夹具执行失败\n    ' + (error && error.stack || error));
  } finally {
    try { require(path.join(root, 'dist', 'main', 'database')).closeDatabase?.(); } catch { /* ignore */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    console.log(`[V68-S3-1-REPEATABILITY] ${total - failed}/${total} 通过`);
    process.exit(failed ? 1 : 0);
  }
});
