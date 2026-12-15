'use strict';
/**
 * W3-3：公共量纲换算、组态计量就绪门与 19 个随包 .cgpack 资产专项（Q-011/013/145/147/148/186/205/206，R50/R55）。
 *
 * 守的行为（回退任一修复对应断言转红）：
 *  ① 静态体积 L→m³：1 m³ 归一后再折立方米必须仍是 1，而不是 1000（Q-011）；
 *  ② 单位/换算元数据失效纪元：改了换算因子并 invalidate 之后，下一次换算用新因子（Q-013）；
 *  ③ 19 个随包包：sha256 有效、零漏分级、C 类零外发、比较表达式两侧量纲一致、预置字段已确认映射、带默认精度（Q-205/R50/R55）；
 *  ④ .cgpack 导出再导入：字段语义/计量/MV 列、规则启停全列保真，单工艺导出不串他工艺原料/产品（Q-206）；
 *  ⑤ 离线文件导入模式就绪门：只缺实时仪表级事实、数据只是「比现在早」时，测点绑定与计量质量不再阻断/警告（R50/Q-157/Q-158）；
 *  ⑥ 默认仪表精度查询：字典已配精度不覆盖；流量 ±1%、称重 ±0.5%（R55）；
 *  ⑦ 删节点清绑定（Q-147）、组态检查单位不同不得相加（Q-148）、标定有效期本地回显往返（Q-145）。
 *
 * 运行：electron --no-sandbox test/v70-w3-3-pack-and-quantity.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const dist = rel => require(path.join(root, 'dist', rel));
const PACK_DIR = path.join(root, 'resources', 'industry-packs');

const passed = [];
const failed = [];
async function check(name, fn) {
  try { await fn(); passed.push(name); } catch (e) { failed.push(`${name}：${e && e.message}`); }
}
function finish(code) {
  console.log(`\n通过 ${passed.length} 项：`);
  passed.forEach(n => console.log(`  ✓ ${n}`));
  if (failed.length) { console.log(`\n失败 ${failed.length} 项：`); failed.forEach(n => console.log(`  ✗ ${n}`)); }
  console.log(`\nW3-3：${passed.length}/${passed.length + failed.length}`);
  try { process.exitCode = code; } catch (_) {}
  try { app.exit(code); } catch (_) {}
  setTimeout(() => { try { process.exit(code); } catch (_) {} }, 300);
}

// ── 包检查（纯函数，反例也走它，保证检查本身会红）──────────────────────────
function dimKeyOfField(dictByCode, code) {
  const f = dictByCode.get(code);
  if (!f) return `?${code}`;
  return `${f.standard_field_type || ''}|${String(f.unit || '').trim().toLowerCase()}`;
}
/** 表达式量纲：field→(类型|单位)；const→null（可与任何量纲相加比较）；比较两侧必须同量纲。返回违规说明数组。 */
function exprViolations(node, dictByCode, out = []) {
  const dimOf = n => {
    if (!n) return null;
    if (n.t === 'field') return dimKeyOfField(dictByCode, n.code);
    if (n.t === 'const') return null;
    if (n.t === 'bin') {
      if (n.op === 'and' || n.op === 'or') { exprViolations(n.l, dictByCode, out); exprViolations(n.r, dictByCode, out); return null; }
      const l = dimOf(n.l); const r = dimOf(n.r);
      if (l && r && l !== r) out.push(`${n.op} 两侧量纲不同：${l} vs ${r}`);
      if (['+', '-'].includes(n.op)) return l || r;
      if (['>', '>=', '<', '<=', '==', '!='].includes(n.op)) return null;
      return null; // * / 改变量纲，本门不展开
    }
    return null;
  };
  dimOf(node);
  return out;
}
const DISPLAY_ONLY_FACTORY_UNITS = new Map([
  ['prod_light_hc_distillation','℃'], ['prod_needle_coke_crystallite_size','nm'],
  ['prod_needle_coke_cte','10⁻⁶/℃'], ['rm_fuel_gas_heat_value','MJ/Nm³'],
]);
const DISPLAY_ONLY_FACTORY_FIELDS = new Set(DISPLAY_ONLY_FACTORY_UNITS.keys());
function recognizedUnresolvedField(manifest, d) {
  if (manifest.pack_id !== 'builtin-needle-coke-demo' || manifest.process_code !== 'needle_coke' ||
      d.canonical_unit !== null || d.standard_field_type !== null || d.is_manipulable !== 0) return false;
  if (d.field_code === 'recycle_ratio') return d.quantity_kind === 'RATIO' && d.unit === null;
  return DISPLAY_ONLY_FACTORY_FIELDS.has(d.field_code) && DISPLAY_ONLY_FACTORY_UNITS.get(d.field_code) === d.unit &&
    d.quantity_kind === 'UNKNOWN' && d.decision_role === 'UNKNOWN';
}
function packViolations(file) {
  const p = file.payload;
  const v = [];
  const dict = p.field_dictionary || [];
  const dictByCode = new Map(dict.map(d => [d.field_code, d]));
  const cls = new Map((p.field_classification || []).map(c => [c.field_code, c.classification]));
  for (const d of dict) if (!cls.has(d.field_code)) v.push(`字段未分级：${d.field_code}`);
  for (const m of (p.node_metrics || [])) {
    if (cls.get(m.field_code) === 'C' && m.is_external_send !== 0) v.push(`C 类字段标为可外发：${m.field_code}`);
  }
  for (const r of (p.expression_rules || [])) for (const x of exprViolations(r.expr_json, dictByCode)) v.push(`表达式「${r.name}」${x}`);
  for (const d of dict) {
    if (d.mapping_status !== 'APPROVED') v.push(`预置字段未确认映射：${d.field_code}`);
    const explicitlyUnresolved = recognizedUnresolvedField(file.manifest, d);
    if (!explicitlyUnresolved && (!d.quantity_kind || d.quantity_kind === 'UNKNOWN')) v.push(`量类未识别：${d.field_code}`);
    if (!d.canonical_unit && !explicitlyUnresolved) v.push(`缺规范单位：${d.field_code}`);
    if (!String(d.unit || '').trim() && !['DIMENSIONLESS', 'RATIO'].includes(d.quantity_kind)) v.push(`无单位字段须声明为无量纲：${d.field_code}`);
  }
  const prec = p.instrument_precision_defaults || [];
  const flow = prec.find(x => x.instrument_class === 'FLOW');
  const weigh = prec.find(x => x.instrument_class === 'WEIGHING');
  if (!flow || flow.relative_precision !== 0.01) v.push('缺流量计类默认相对精度 1%');
  if (!weigh || weigh.relative_precision !== 0.005) v.push('缺称重类默认相对精度 0.5%');
  return v;
}

function freshDb(tag) {
  const database = dist('main/database');
  const file = path.join(os.tmpdir(), `cg-w33-${tag}-${process.pid}-${Date.now()}.db`);
  const db = database.initDatabase(file);
  return { db, file, database };
}
function dropDb(h) {
  try { h.db.close(); } catch (_) {}
  for (const suffix of ['', '-wal', '-shm']) { try { fs.unlinkSync(h.file + suffix); } catch (_) {} }
}

async function main() {
  const packSvc = dist('services/industry-pack-service');
  const files = fs.readdirSync(PACK_DIR).filter(n => n.endsWith('.cgpack')).sort();

  await check('③ 随包包共 19 个，sha256 有效', () => {
    assert.strictEqual(files.length, 19);
    for (const f of files) packSvc.parsePackFile(fs.readFileSync(path.join(PACK_DIR, f), 'utf8')); // 散列不符会抛
  });
  await check('③ 19 个包：零漏分级 / C 类零外发 / 零跨量纲表达式 / 已确认映射 / 带默认精度', () => {
    const bad = [];
    for (const f of files) {
      const file = packSvc.parsePackFile(fs.readFileSync(path.join(PACK_DIR, f), 'utf8'));
      for (const x of packViolations(file)) bad.push(`${f}: ${x}`);
    }
    assert.deepStrictEqual(bad.slice(0, 10), [], `共 ${bad.length} 处违规`);
  });
  await check('③ 回退反例：未分级 / C 类外发 / 跨量纲表达式 / 无默认精度都会被检查抓到', () => {
    const file = JSON.parse(fs.readFileSync(path.join(PACK_DIR, 'fcc.cgpack'), 'utf8'));
    assert.deepStrictEqual(packViolations(file), []);
    const dirty = JSON.parse(JSON.stringify(file));
    const p = dirty.payload;
    const dropped = p.field_classification.pop().field_code;
    const cField = p.field_classification[0];
    cField.classification = 'C';
    const nm = p.node_metrics.find(m => m.field_code === cField.field_code);
    nm.is_external_send = 1;
    p.expression_rules = [{ name: 'x', expr_json: { t: 'bin', op: '>', l: { t: 'field', code: 'fcc_regen_dense_temp' }, r: { t: 'field', code: 'fcc_recycle_ratio' } } }];
    delete p.instrument_precision_defaults;
    const msgs = packViolations(dirty).join('\n');
    assert.ok(msgs.includes(`字段未分级：${dropped}`), msgs);
    assert.ok(msgs.includes('C 类字段标为可外发'), msgs);
    assert.ok(msgs.includes('两侧量纲不同'), msgs);
    assert.ok(msgs.includes('缺流量计类默认相对精度'), msgs);
    // Null is evidence of an outstanding calibration/scale decision, not a generic waiver.
    const needle = JSON.parse(fs.readFileSync(path.join(PACK_DIR,'needle-coke-demo.cgpack'),'utf8'));
    const missing = needle.payload.field_dictionary.filter(f => f.canonical_unit === null);
    assert.deepStrictEqual(missing.map(f=>f.field_code).sort(), [...DISPLAY_ONLY_FACTORY_FIELDS,'recycle_ratio'].sort());
    assert.ok(missing.every(f=>recognizedUnresolvedField(needle.manifest,f)));
    const r = missing.find(f=>f.field_code==='recycle_ratio');
    for (const variant of [{...r, unit:'%'}, {...r, canonical_unit:undefined}, {...r, standard_field_type:'ratio'}, {...r,field_code:'fcc_recycle_ratio'}]) {
      assert.ok(!recognizedUnresolvedField(needle.manifest,variant));
    }
    assert.ok(!recognizedUnresolvedField({...needle.manifest,pack_id:'unrelated'},r));
    dirty.payload.field_dictionary[0].canonical_unit=null;
    assert.ok(packViolations(dirty).includes('缺规范单位：'+dirty.payload.field_dictionary[0].field_code));
  });

  // Use the same installed-file provenance check as pack:importBundled. Each pack
  // gets its own byte-identical fresh SQLite file + independent connection. Core
  // installation seeds remain, but no earlier pack/business rows can carry over.
  const clean = freshDb('factory-imports');
  try {
    const Database=require('better-sqlite3');
    const { readVerifiedBundledPack } = dist('main/ipc/industry-pack');
    clean.db.pragma('wal_checkpoint(TRUNCATE)');
    clean.db.close();
    assert.throws(() => readVerifiedBundledPack('not-an-installed-pack.cgpack'), /未登记/);
    for (const name of files) await check('Q-205 出厂包逐包独立导入并查落库：'+name, () => {
      const f=readVerifiedBundledPack(name), p=f.payload;
      const copy=clean.file+'.'+name+'.sqlite';
      fs.copyFileSync(clean.file,copy,fs.constants.COPYFILE_EXCL);
      const db=new Database(copy);
      try {
        // 复制的是库文件，不含连接级函数。沿用 initDatabase 的真实绑定，不重跑种子或跳过触发器。
        dist('main/migrations/v125').bindEvidenceDefinitionFunctions(db);
        db.pragma('foreign_keys = ON');
        assert.equal(db.prepare("SELECT count(*) n FROM audit_logs WHERE action_code='INDUSTRY_PACK_IMPORTED'").get().n,0);

        const outcome=packSvc.importPack(db,{manifest:f.manifest,payload:p},{strategy:'overwrite',mappingSource:'verified-bundled'});
        assert.ok(outcome.ok,name+': '+outcome.error);
        assert.ok(p.field_dictionary.length && p.field_classification.length, name);
        const dict = db.prepare('SELECT quantity_kind,canonical_unit,mapping_status,mapping_confidence FROM field_dictionary WHERE field_code=?');
        const cls = db.prepare('SELECT classification,external_send_allowed,restore_whitelist FROM field_classification WHERE field_code=?');
        const bind = db.prepare('SELECT is_external_send FROM cp_graph_node_metrics WHERE node_id=? AND field_code=?');
        const gradeByCode = new Map(p.field_classification.map(row=>[row.field_code,row.classification]));
        for (const row of p.field_dictionary) {
          const saved=dict.get(row.field_code);
          assert.ok(saved,name+': '+row.field_code);
          assert.strictEqual(saved.quantity_kind,row.quantity_kind,row.field_code);
          assert.strictEqual(saved.canonical_unit,row.canonical_unit,row.field_code);
          assert.strictEqual(saved.mapping_status,'APPROVED',row.field_code);
          assert.equal(saved.mapping_confidence,row.mapping_confidence ?? 1,row.field_code);
          if (recognizedUnresolvedField(f.manifest,row)) {
            const qty=dist('services/industrial-quantity-service').industrialQuantityService;
            const facts=db.prepare('SELECT unit,canonical_unit,standard_field_type FROM field_dictionary WHERE field_code=?').get(row.field_code);
            assert.deepStrictEqual(facts,{unit:row.unit,canonical_unit:null,standard_field_type:null},row.field_code);
            assert.equal(qty.provesDimensionlessPair(facts.unit,facts.canonical_unit,db),false,row.field_code);
            for(const raw of [null,'fraction','%']) assert.throws(()=>qty.fromField(row.field_code,1,raw,db),e=>e.code==='UNREGISTERED_DIMENSION',row.field_code);
          }
          const policy=cls.get(row.field_code);
          assert.ok(policy && policy.classification===gradeByCode.get(row.field_code),row.field_code);
          if (policy.classification==='C') assert.deepStrictEqual([policy.external_send_allowed,policy.restore_whitelist],[0,0],row.field_code);
        }
        for(const row of (p.node_metrics||[])) {
          const binding=bind.get(row.node_id,row.field_code);
          assert.ok(binding,row.node_id+': '+row.field_code);
          if (gradeByCode.get(row.field_code)==='C' || row.is_external_send===0) assert.equal(binding.is_external_send,0,row.field_code);
        }
        for(const row of (p.constraint_rules||[])) {
          assert.equal(db.prepare('SELECT enabled FROM constraint_rules WHERE rule_code=?').get(row.rule_code).enabled,row.enabled??1,row.rule_code);
        }
        for(const row of (p.industrial_limits||[])) {
          assert.equal(db.prepare('SELECT enabled FROM industrial_limits WHERE param_code=?').get(row.param_code).enabled,row.enabled??1,row.param_code);
        }
      } finally { dropDb({db,file:copy}); }
    });
  } finally { dropDb(clean); }
  
  // ── ①② 量纲换算 ─────────────────────────────────────────────────────────
  const h = freshDb('qty');
  try {
    const { db } = h;
    const qs = dist('services/industrial-quantity-service');
    const svc = qs.industrialQuantityService;
    await check('① 静态体积 1 m³：base 为升(1000)，折回立方米必须是 1（不是 1000）', () => {
      db.prepare(`INSERT INTO field_dictionary (field_code, field_name, unit, standard_field_type, process_code) VALUES ('w33_tank_vol','储罐存量','m3','volume','w33')`).run();
      const q = svc.fromField('w33_tank_vol', 1, 'm3', db);
      assert.strictEqual(q.value, 1000, '体积族 base 是升');
      const cm = svc.toCubicMeters(q, db);
      assert.strictEqual(cm.baseUnit, 'm3');
      assert.ok(Math.abs(cm.value - 1) < 1e-12, `应为 1，实为 ${cm.value}`);
      const flowLike = svc.toCubicMeters({ value: 5, baseUnit: 'm3', dim: q.dim }, db);
      assert.strictEqual(flowLike.value, 5, 'base 已是 m3 的量值原样返回');
    });
    await check('Q-012：录入及展示双向拒绝标方/工况混用，同为标态按真实时间基准折算', () => {
      const f = (code, unit) => db.prepare("INSERT INTO field_dictionary(field_code,field_name,standard_field_type,unit) VALUES (?,?,'volume_flow',?)").run(code,code,unit);
      f('w33_actual_flow','m3/h');
      f('w33_normal_flow','Nm³/h');
      const cross = err => err && err.code === 'CROSS_DIMENSION_CONVERSION';
      assert.throws(() => svc.fromField('w33_actual_flow', 7, 'Nm³/h', db), cross);
      assert.throws(() => svc.fromField('w33_normal_flow', 7, 'm3/h', db), cross);
      const actual = svc.fromField('w33_actual_flow', 7, null, db);
      const standard = svc.fromField('w33_normal_flow', 7, null, db);
      assert.throws(() => svc.toDisplay(standard, 'm3/h', db), cross);
      assert.throws(() => svc.toDisplay(actual, 'Nm³/h', db), cross);
      db.prepare("INSERT OR REPLACE INTO unit_conversions(from_unit,to_unit,factor,offset,dimension,pack_id) VALUES ('nm3/min','m3/h',60,0,'volume_flow','user')").run();
      svc.clearCache();
      const min = svc.fromField('w33_normal_flow', 2, 'Nm³/min', db);
      assert.strictEqual(svc.toDisplay(min, 'Nm³/h', db).value, 120);
      assert.strictEqual(svc.toDisplay(min, 'Nm³/min', db).value, 2);
    });
    await check('Q-205：仅可证明的无量纲可就绪，百分比的数值仍按登记比例换算', () => {
      for (const [source,target] of [['','1'],['1','1'],['%','%'],['%','fraction'],['pH','pH']]) {
        assert.equal(svc.provesDimensionlessPair(source, target, db), true, source+'→'+target);
      }
      for (const [source,target] of [['μm','μm'],['mm','mm'],['rpm','rpm'],['V','1'],['mystery','mystery'],['pH','fraction']]) {
        assert.equal(svc.provesDimensionlessPair(source, target, db), false, source+'→'+target);
      }
      const dim=svc.dimensionOfStandardType('ratio',db);
      assert.equal(svc.convertToBase(25,'%',dim,db).value,0.25);
      const seedFile=packSvc.parsePackFile(fs.readFileSync(path.join(PACK_DIR,'needle-coke-demo.cgpack'),'utf8'));
      for (const fieldCode of DISPLAY_ONLY_FACTORY_FIELDS) {
        const field=seedFile.payload.field_dictionary.find(f=>f.field_code===fieldCode);
        assert.ok(field && field.quantity_kind==='UNKNOWN' && field.standard_field_type==null);
        const fixtureCode='w33_unknown_'+fieldCode;
        db.prepare('INSERT INTO field_dictionary(field_code,field_name,unit,standard_field_type,quantity_kind) VALUES(?,?,?,?,?)')
          .run(fixtureCode,fieldCode,field.unit,field.standard_field_type,field.quantity_kind);
        assert.throws(()=>svc.fromField(fixtureCode,1,null,db),e=>e.code==='UNREGISTERED_DIMENSION');
      }
    });
    await check('② 换算因子变更 + 失效后下一次换算用新因子（Q-013）', () => {
      const { invalidateQuantityMetadataCaches } = dist('services/quantity-cache-epoch');
      const dim = svc.dimensionOfStandardType('pressure', db);
      db.prepare(`INSERT INTO units (unit_code, display_label, group_label, dimension, convertible, sort_order, pack_id) VALUES ('w33pa','W33压','压力','pressure',1,999,'user')`).run();
      db.prepare(`INSERT INTO unit_conversions (from_unit,to_unit,factor,offset,dimension,pack_id) VALUES ('w33pa','pa',2,0,'pressure','user')`).run();
      assert.strictEqual(svc.convertToBase(10, 'w33pa', dim, db).value, 20);
      db.prepare(`UPDATE unit_conversions SET factor=5 WHERE from_unit='w33pa'`).run();
      assert.strictEqual(svc.convertToBase(10, 'w33pa', dim, db).value, 20, '未失效前仍是缓存的旧因子（证明缓存存在）');
      invalidateQuantityMetadataCaches();
      assert.strictEqual(svc.convertToBase(10, 'w33pa', dim, db).value, 50, '失效后必须用新因子');
    });
  } finally { dropDb(h); }

  // ── ④⑥ 导入导出保真 + 默认精度 ────────────────────────────────────────────
  const h2 = freshDb('rt-a');
  const h3 = freshDb('rt-b');
  try {
    const readPack = name => packSvc.parsePackFile(fs.readFileSync(path.join(PACK_DIR, `${name}.cgpack`), 'utf8'));
    const fcc = readPack('fcc');
    const alk = readPack('alkylation');
    for (const f of [fcc, alk]) {
      const res = packSvc.importPack(h2.db, { manifest: f.manifest, payload: f.payload }, { strategy: 'skip', packId: f.manifest.pack_id, mappingSource: 'verified-bundled' });
      assert.ok(res.ok, res.error);
    }
    await check('R50：随包预置字段导入后默认已确认映射（置信度 1）', () => {
      const bad = h2.db.prepare(`SELECT field_code FROM field_dictionary WHERE process_code='fcc' AND (mapping_status!='APPROVED' OR mapping_confidence < 0.8)`).all();
      assert.deepStrictEqual(bad, []);
      assert.ok(h2.db.prepare(`SELECT COUNT(*) n FROM field_dictionary WHERE process_code='fcc'`).get().n > 0);
    });

    await check('R50：外部自报已确认、自报出厂包名或自算摘要不构成映射批准', () => {
      const h = freshDb('external-mapping');
      try {
        const b = readPack('fcc');
        const input = { manifest: b.manifest, payload: b.payload };
        const get = () => h.db.prepare("SELECT mapping_status, mapping_confidence FROM field_dictionary WHERE field_code=?").get(b.payload.field_dictionary[0].field_code);
        assert.ok(packSvc.importPack(h.db, input, { strategy: 'skip', packId: b.manifest.pack_id }).ok);
        assert.deepStrictEqual(get(), { mapping_status: 'DRAFT', mapping_confidence: 0 });
        assert.ok(packSvc.importPack(h.db, input, { strategy: 'overwrite', mappingSource: 'verified-bundled' }).ok);
        assert.deepStrictEqual(get(), { mapping_status: 'APPROVED', mapping_confidence: 1 });
        assert.ok(packSvc.importPack(h.db, input, { strategy: 'overwrite', mappingSource: 'external' }).ok);
        assert.deepStrictEqual(get(), { mapping_status: 'DRAFT', mapping_confidence: 0 });
      } finally { dropDb(h); }
    });

    // 现场改动：一个 MV 字段 + 一条停用规则 + 一条停用极值
    const fieldCode = fcc.payload.field_dictionary[0].field_code;
    h2.db.prepare(`UPDATE field_dictionary SET is_manipulable=1, variable_role='MV', decision_role='MV', normal_range_min=210, normal_range_max=270, max_step_change=3.5,
        installation_position='R-101/出口', instrument_range_min=0, instrument_range_max=600, sampling_period_s=5, instrument_role='SP', measurement_status='ACTIVE',
        calibration_valid_from='2026-01-01T00:00:00.000Z', calibration_valid_until='2027-01-01T00:00:00.000Z', basis_actual_or_standard='STANDARD', basis_ref_temperature_c=0, basis_ref_pressure_kpa=101.325
      WHERE field_code=?`).run(fieldCode);
    const ruleCode = fcc.payload.constraint_rules[0].rule_code;
    h2.db.prepare('UPDATE constraint_rules SET enabled=0 WHERE rule_code=?').run(ruleCode);
    const limitCode = (fcc.payload.industrial_limits[0] || {}).param_code;
    if (limitCode) h2.db.prepare('UPDATE industrial_limits SET enabled=0 WHERE param_code=?').run(limitCode);

    h2.db.prepare("UPDATE field_classification SET classification='B',restore_whitelist=0,external_send_allowed=0 WHERE field_code=?").run(fieldCode);
    const exported = packSvc.exportPack(h2.db, { pack_id: 'w33-export', pack_name: 'W33' }, { processCode: 'fcc' });
    await check('④ 单工艺导出不串入他工艺的原料/产品目录', () => {
      const alkMaterials = new Set((alk.payload.raw_material_catalog || []).map(m => m.material_code));
      const alkProducts = new Set((alk.payload.product_defs || []).map(m => m.product_code));
      assert.ok(alkMaterials.size + alkProducts.size > 0, '夹具：烷基化包应带原料/产品');
      for (const m of exported.payload.raw_material_catalog) assert.ok(!alkMaterials.has(m.material_code), `串入 ${m.material_code}`);
      for (const m of exported.payload.product_defs) assert.ok(!alkProducts.has(m.product_code), `串入 ${m.product_code}`);
      assert.ok(exported.payload.raw_material_catalog.length > 0 && exported.payload.product_defs.length > 0, '本工艺的应保留');
    });
    await check('Q-206：共享原料/产品仅导出本工艺的子指标，整库导出保留双方', () => {
      const a = fieldCode, b = alk.payload.field_dictionary[0].field_code;
      for (const [kind, parentTable, nameKey, codeKey, metricTable, foreignKey] of [
        ['raw_material_catalog', 'raw_material_catalog', 'material_name', 'material_code', 'raw_material_catalog_metrics', 'catalog_id'],
        ['product_defs', 'cp_graph_product_defs', 'product_name', 'product_code', 'cp_graph_product_metrics', 'product_id'],
      ]) {
        const unique = 'w33_mixed_' + kind;
        const parent = h2.db.prepare(`INSERT INTO ${parentTable} (${codeKey}, ${nameKey}${kind === 'product_defs' ? ', product_type' : ''}) VALUES (?, ?${kind === 'product_defs' ? ", 'product'" : ''})`).run(unique, 'shared fixture').lastInsertRowid;
        const insert = h2.db.prepare(`INSERT INTO ${metricTable} (${foreignKey}, field_code, field_name, sort_order) VALUES (?, ?, ?, ?)`);
        insert.run(parent, a, a, 1);
        insert.run(parent, b, b, 2);
        const codes = pc => packSvc.exportPack(h2.db, { pack_id: 'w33-mixed', pack_name: 'W33' }, pc ? { processCode: pc } : {})
          .payload[kind].find(r => r[codeKey] === unique).metrics.map(m => m.field_code);
        assert.deepStrictEqual(codes('fcc'), [a]);
        assert.deepStrictEqual(codes('alkylation'), [b]);
        assert.deepStrictEqual(codes(null), [a, b]);
      }
    });
    await check('④ 导出再导入：字段语义/计量/MV 全列保真，规则与极值启停保真，默认精度保真', () => {
      const text = packSvc.serializePack(exported);
      const reparsed = packSvc.parsePackFile(text);
      const res = packSvc.importPack(h3.db, { manifest: reparsed.manifest, payload: reparsed.payload }, { strategy: 'skip', packId: 'w33-export', mappingSource: 'verified-bundled' });
      assert.ok(res.ok, res.error);
      const policy = h3.db.prepare('SELECT external_send_allowed,restore_whitelist FROM field_classification WHERE field_code=?').get(fieldCode);
      assert.deepStrictEqual(policy,{ external_send_allowed:0, restore_whitelist:0 }, '显式禁止不得被 B 类默认值重开');
      const lone = reparsed.payload.field_dictionary.find(x=>x.field_code===fieldCode);
      const nullable = 'installation_position';
      assert.ok(Object.prototype.hasOwnProperty.call(lone, nullable));
      const clearPack = {manifest:reparsed.manifest,payload:{field_dictionary:[{...lone, installation_position:null}]}};
      assert.ok(packSvc.importPack(h3.db, clearPack, {strategy:'overwrite', mappingSource:'verified-bundled'}).ok);
      assert.strictEqual(h3.db.prepare('SELECT installation_position FROM field_dictionary WHERE field_code=?').get(fieldCode).installation_position,null);
      const auditNull = packSvc.exportPack(h3.db, {}, {processCode:'fcc'}).payload.field_dictionary.find(x=>x.field_code===fieldCode);
      assert.ok(Object.prototype.hasOwnProperty.call(auditNull,nullable));
      assert.equal(auditNull[nullable],null);
      assert.ok(packSvc.importPack(h3.db, {manifest:reparsed.manifest,payload:{field_dictionary:[lone]}}, {strategy:'overwrite', mappingSource:'verified-bundled'}).ok);
      const cols = packSvc.PACK_FIELD_EXT_COLUMNS.filter(c => h2.db.prepare('PRAGMA table_info(field_dictionary)').all().some(x => x.name === c));
      assert.ok(cols.length >= 30, `扩展列应覆盖 30+ 列，实为 ${cols.length}`);
      const sel = `SELECT field_code, ${cols.join(', ')} FROM field_dictionary WHERE process_code='fcc' ORDER BY field_code`;
      const a = h2.db.prepare(sel).all();
      const b = h3.db.prepare(sel).all();
      assert.strictEqual(b.length, a.length);
      assert.deepStrictEqual(b, a, '字段行（含扩展列）往返后必须逐列一致');
      const mv = b.find(r => r.field_code === fieldCode);
      assert.strictEqual(mv.is_manipulable, 1); assert.strictEqual(mv.max_step_change, 3.5); assert.strictEqual(mv.instrument_role, 'SP');
      assert.strictEqual(h3.db.prepare('SELECT enabled FROM constraint_rules WHERE rule_code=?').get(ruleCode).enabled, 0, '停用规则导回不得自动启用');
      if (limitCode) assert.strictEqual(h3.db.prepare('SELECT enabled FROM industrial_limits WHERE param_code=?').get(limitCode).enabled, 0);
      const defaults = packSvc.sanitizeInstrumentPrecisionDefaults(reparsed.payload.instrument_precision_defaults);
      assert.deepStrictEqual(defaults.map(d => [d.instrument_class, d.relative_precision]), [['FLOW', 0.01], ['WEIGHING', 0.005]]);
    });
    await check('④ 回退反例：不导出扩展列时（旧行为）往返会丢 MV 标记', () => {
      const stripped = JSON.parse(JSON.stringify(exported));
      for (const f of stripped.payload.field_dictionary) for (const c of packSvc.PACK_FIELD_EXT_COLUMNS) delete f[c];
      const h4 = freshDb('rt-c');
      try {
        const res = packSvc.importPack(h4.db, { manifest: stripped.manifest, payload: stripped.payload }, { strategy: 'skip', packId: 'w33-stripped' });
        assert.ok(res.ok, res.error);
        assert.strictEqual(h4.db.prepare('SELECT is_manipulable FROM field_dictionary WHERE field_code=?').get(fieldCode).is_manipulable, 0, '旧行为：MV 标记丢失（本断言证明导出列是保真的必要条件）');
      } finally { dropDb(h4); }
    });

    await check('⑥ 默认精度：流量 ±1%、称重 ±0.5%；字典已配不覆盖；其它量类/工艺/未知字段为 null', () => {
      const ins = (code, unit, extra) => h2.db.prepare(`INSERT INTO field_dictionary (field_code, field_name, unit, process_code, precision_abs${extra ? ', quantity_kind' : ''}) VALUES (?, ?, ?, 'fcc', ?${extra ? ', ?' : ''})`)
        .run(...[code, code, unit, null].concat(extra ? [extra] : []));
      ins('w33_flow_a', 't/h');
      ins('w33_flow_b', 'Nm³/h');
      ins('w33_weigh_a', 'kg');
      ins('w33_flow_kind', 'x', 'MASS_FLOW');
      ins('w33_temp', '℃');
      h2.db.prepare(`INSERT INTO field_dictionary (field_code, field_name, unit, process_code, precision_abs) VALUES ('w33_flow_cfg','cfg','t/h','fcc',0.2)`).run();
      const f = (pc, code) => packSvc.getDefaultInstrumentPrecision(pc, code, h2.db);
      assert.deepStrictEqual(f('fcc', 'w33_flow_a'), { relative_precision: 0.01, instrument_class: 'FLOW', source: 'INDUSTRY_PACK_DEFAULT' });
      assert.strictEqual(f('fcc', 'w33_flow_b').relative_precision, 0.01);
      assert.deepStrictEqual(f('fcc', 'w33_weigh_a'), { relative_precision: 0.005, instrument_class: 'WEIGHING', source: 'INDUSTRY_PACK_DEFAULT' });
      assert.strictEqual(f('fcc', 'w33_flow_kind').instrument_class, 'FLOW', 'quantity_kind 优先于单位');
      assert.strictEqual(f('fcc', 'w33_flow_cfg'), null, '字典已配 precision_abs 不得被默认值覆盖');
      assert.strictEqual(f('fcc', 'w33_temp'), null);
      assert.strictEqual(f('fcc', 'no_such_field'), null);
      assert.strictEqual(f('not_imported_process', 'w33_flow_a'), null, '该工艺的行业包没带默认精度');
      // 回退反例：把已配精度清空后立刻取到默认值（证明 null 是「已配」造成的而不是查询恒空）
      h2.db.prepare(`UPDATE field_dictionary SET precision_abs=NULL WHERE field_code='w33_flow_cfg'`).run();
      assert.strictEqual(f('fcc', 'w33_flow_cfg').relative_precision, 0.01);
    });

    // ── ⑤ 离线模式就绪门 ───────────────────────────────────────────────────
    await check('⑤ 离线文件导入：只缺实时仪表级事实且数据早于此刻 → 测点绑定/计量质量不阻断不告警；缺映射确认仍阻断', () => {
      const { GraphReadinessService } = dist('services');
      const { MEASUREMENT_GATE_CODES: G } = dist('shared/types/measurement-state');
      const at = '2026-11-28T12:00:00.000Z';
      const sampled = '2026-11-20T00:00:00.000Z'; // 一周前的离线历史数据
      const mkPort = ({ gateReasons, mode = 'OFFLINE_FILE', status = 'UNKNOWN' }) => ({
        evaluateBinding(fieldCode, processCode) {
          return { field_code: fieldCode, process_code: processCode, source_mode: mode, measurement_status: status, allowed: gateReasons.length === 0, reasons: gateReasons, calibration_status: 'NOT_CONFIGURED', policy_count: 1 };
        },
        selectBestObservation(fieldCode, processCode, opts) {
          const atMs = Date.parse((opts && opts.at) || at);
          const age = (atMs - Date.parse(sampled)) / 1000;
          const cand = [{ observation_id: 'o', field_code: fieldCode, sampled_at: sampled, value: 1, accepted: age <= 120, reasons: age <= 120 ? [] : [G.STALE] }];
          if (age <= 120) return { field_code: fieldCode, process_code: processCode, state: 'VALID', evidence_grade: 'MEASURED', value: 1, sampled_at: sampled, reasons: [], candidates: cand };
          return { field_code: fieldCode, process_code: processCode, state: 'ABSENT', evidence_grade: 'ABSENT', value: null, sampled_at: null, reasons: [G.STALE, G.ABSENT], candidates: cand };
        },
      });
      const relaxedGaps = [G.INSTALLATION_MISSING, G.RANGE_MISSING, G.SAMPLING_PERIOD_MISSING, G.CALIBRATION_MISSING, G.STATUS_NOT_ACTIVE];
      const checks = port => new GraphReadinessService(h2.db, port).get('fcc', at).checks;
      const pick = (cs, key) => cs.find(c => c.key === key);
      const ok = checks(mkPort({ gateReasons: relaxedGaps }));
      assert.strictEqual(pick(ok, 'MEASUREMENT_BINDING').status, 'READY', JSON.stringify(pick(ok, 'MEASUREMENT_BINDING').evidence));
      assert.strictEqual(pick(ok, 'MEASUREMENT_QUALITY').status, 'READY', JSON.stringify(pick(ok, 'MEASUREMENT_QUALITY').evidence));
      // 反例 1：映射未确认依旧阻断（没有把整道门拆掉）
      const unapproved = checks(mkPort({ gateReasons: [G.MAPPING_NOT_APPROVED] }));
      assert.strictEqual(pick(unapproved, 'MEASUREMENT_BINDING').status, 'BLOCKED');
      // A stale online/unknown source is evaluated at the operator's clock, never at its own last row.
      for (const mode of ['STRICT', 'UNKNOWN']) {
        const online = checks(mkPort({ gateReasons: [], mode }));
        assert.notStrictEqual(pick(online, 'MEASUREMENT_QUALITY').status, 'READY', mode);
      }
      // Missing instrument metadata differs from an explicit invalid range/expired calibration/out of service.
      for (const reasons of [[G.RANGE_INVALID], [G.CALIBRATION_EXPIRED], [G.CALIBRATION_NOT_YET_VALID], [G.STATUS_NOT_ACTIVE]]) {
        const invalid = checks(mkPort({ gateReasons: reasons, status: 'OUT_OF_SERVICE' }));
        assert.strictEqual(pick(invalid, 'MEASUREMENT_BINDING').status, 'BLOCKED');
      }
      const scoped = h2.db.prepare('SELECT d.field_code,d.quantity_kind,d.unit,d.canonical_unit FROM field_dictionary d JOIN cp_graph_node_metrics m ON m.field_code=d.field_code WHERE d.process_code=? LIMIT 1').get('fcc');
      const setUnit = h2.db.prepare('UPDATE field_dictionary SET quantity_kind=?,unit=?,canonical_unit=? WHERE field_code=?');
      for (const [kind,u,expected] of [['DIMENSIONLESS','μm','BLOCKED'],['DIMENSIONLESS','rpm','BLOCKED'],['UNKNOWN','℃','BLOCKED'],['RATIO','%','READY']]) {
        setUnit.run(kind,u,u,scoped.field_code);
        assert.strictEqual(pick(checks(mkPort({gateReasons:[]})), 'MEASUREMENT_BINDING').status,expected,kind+u);
      }
      setUnit.run(scoped.quantity_kind,scoped.unit,scoped.canonical_unit,scoped.field_code);
      // 反例 2：数据在窗口内也过期（两个字段中一个比窗口末端早很多）——此处用「全部过期于窗口外」不可构造，改断言：
      // 若观测本身带硬质量问题（QUALITY_BAD）仍判不安全而不是被新鲜度逻辑吞掉
      const badPort = mkPort({ gateReasons: relaxedGaps });
      badPort.selectBestObservation = (fieldCode, processCode) => ({ field_code: fieldCode, process_code: processCode, state: 'ABSENT', evidence_grade: 'ABSENT', value: null, sampled_at: null, reasons: [G.QUALITY_BAD, G.ABSENT], candidates: [{ sampled_at: sampled, reasons: [G.QUALITY_BAD] }] });
      assert.strictEqual(pick(checks(badPort), 'MEASUREMENT_QUALITY').status, 'BLOCKED');
    });
  } finally { dropDb(h2); dropDb(h3); }

  // ── ⑦ Q-147 / Q-148 / Q-145 ───────────────────────────────────────────────
  const h5 = freshDb('graph');
  try {
    const { graphRepository } = dist('repositories/graph-repository');
    await check('Q-088：字典改单位或行业包覆盖时旧 r 失效，同单位保存和第二步确认不丢值', () => {
      const code = 'w33_repeat_unit', db = h5.db;
      const write = (unit, r) => graphRepository.upsertField({ field_code:code, field_name: '合成压力', unit, repeatability_r:r });
      const read = () => db.prepare('SELECT unit, repeatability_r, repeatability_note FROM field_dictionary WHERE field_code=?').get(code);
      write('kPa', 2);
      write('kPa', undefined);
      assert.strictEqual(read().repeatability_r,2);
      write('MPa', 2); // UI echoes the existing number; it is not a new lab approval.
      assert.strictEqual(read().repeatability_r,null);
      assert.match(read().repeatability_note,/kPa.*MPa.*2/);
      write('MPa',0.002);
      assert.strictEqual(read().repeatability_r,0.002);
      const pack = {manifest:{pack_id:'w33-r',pack_name:'W33',industry:'fixture',version:'1',created_by:'test',schema_version:1},
        payload:{field_dictionary:[{field_code:code,field_name:'合成压力',unit:'Pa'}]}};
      assert.ok(packSvc.importPack(db,pack,{strategy:'overwrite'}).ok);
      assert.strictEqual(read().repeatability_r,null);
      assert.match(read().repeatability_note,/MPa.*Pa.*0.002/);
    });
    await check('⑦ Q-147 删除节点同事务清掉测点绑定，字段可绑到别的节点', () => {
      const db = h5.db;
      db.prepare(`INSERT INTO field_dictionary (field_code, field_name, unit, process_code) VALUES ('w33_bind_f','绑定测点','℃','w33')`).run();
      for (const id of ['w33-n1', 'w33-n2']) {
        db.prepare(`INSERT INTO cp_graph_nodes (node_id, node_type, display_name, process_code, x, y, is_active) VALUES (?, 'sensor', ?, 'w33', 0, 0, 1)`).run(id, id);
      }
      graphRepository.bindMetric({ node_id: 'w33-n1', field_code: 'w33_bind_f' });
      assert.deepStrictEqual(graphRepository.listNodesByField('w33_bind_f'), ['w33-n1']);
      assert.strictEqual(graphRepository.softDeleteNode('w33-n1'), true);
      assert.strictEqual(db.prepare(`SELECT COUNT(*) n FROM cp_graph_node_metrics WHERE node_id='w33-n1'`).get().n, 0, '绑定行应随节点删除');
      assert.deepStrictEqual(graphRepository.listNodesByField('w33_bind_f'), []);
      graphRepository.bindMetric({ node_id: 'w33-n2', field_code: 'w33_bind_f' });
      assert.deepStrictEqual(graphRepository.listNodesByField('w33_bind_f'), ['w33-n2']);
      // 历史遗留：停用节点上残留的绑定行也不得再挡住字段
      db.prepare(`INSERT OR IGNORE INTO cp_graph_node_metrics (node_id, field_code, sort_order, is_external_send) VALUES ('w33-n1','w33_bind_f',0,1)`).run();
      assert.deepStrictEqual(graphRepository.listNodesByField('w33_bind_f'), ['w33-n2']);
    });
  } finally { dropDb(h5); }

  await check('⑦ Q-148 组态检查：单位不同的节点不得相加；没有可检查节点时数量为 0', () => {
    const { graphRagService } = dist('services/graph-rag-service');
    const nodes = [{ node_id: 'n', display_name: 'N' }, { node_id: 'm', display_name: 'M' }];
    const e = (from, to, q, u, type = 'material') => ({ from_node: from, to_node: to, flow_quantity: q, flow_unit: u, edge_type: type, is_feedback_loop: 0 });
    const mixed = graphRagService.analyzeMassBalance(nodes, [e('a', 'n', 100, 't/h'), e('n', 'b', 80, 'm3/h')]);
    assert.strictEqual(mixed.violations.length, 0, '吨每小时与立方米每小时不得给出失衡率');
    assert.strictEqual(mixed.checked, 0);
    assert.strictEqual(mixed.incomparable.length, 1);
    const same = graphRagService.analyzeMassBalance(nodes, [e('a', 'n', 100, 't/h'), e('n', 'b', 80, 'T/H')]);
    assert.strictEqual(same.checked, 1);
    assert.strictEqual(same.violations.length, 1);
    const energy = graphRagService.analyzeMassBalance(nodes, [e('a', 'n', 100, 't/h', 'energy'), e('n', 'b', 80, 't/h', 'energy')]);
    assert.strictEqual(energy.checked, 0, '能量边不参与物料守恒');
    const none = graphRagService.analyzeMassBalance(nodes, []);
    assert.strictEqual(none.checked, 0);
  });

  await check('⑦ Q-145 标定有效期：库内 UTC 串回显到本地输入再保存，往返不漂移', () => {
    const src = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-process-graph.js'), 'utf8');
    const m = src.match(/function _pgIsoToDatetimeLocal\(iso\) \{[\s\S]*?\n\}\n/);
    assert.ok(m, '应能取到回显函数');
    const ctx = {};
    vm.createContext(ctx);
    vm.runInContext(`${m[0]}; this.fn = _pgIsoToDatetimeLocal;`, ctx);
    const iso = '2026-06-01T08:30:00.000Z';
    const local = ctx.fn(iso);
    assert.ok(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local), local);
    assert.strictEqual(new Date(local).toISOString(), iso, '回显→保存应得到原值');
    assert.strictEqual(ctx.fn(null), '');
    assert.strictEqual(ctx.fn('not-a-date'), '');
  });

  finish(failed.length ? 1 : 0);
}

app.whenReady().then(main).catch(e => { console.error(e && e.stack ? e.stack : e); failed.push(`未捕获：${e && e.message}`); finish(1); });
