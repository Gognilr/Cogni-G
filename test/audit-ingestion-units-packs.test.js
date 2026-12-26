'use strict';
// W6-3：Node 24 独立进程。P 号对应 04/06 索引；不代替 Electron 的整库回放。
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const ssd = require('../dist/services/steady-state-detector');
const service = name => require('../dist/services/' + name);
// 每个入口在独立 node:test 子进程中执行，禁止读取真实应用目录。
const stub = (name,exports) => {
  const id = require.resolve('../dist/'+name);
  require.cache[id] = {id, filename:id, loaded:true, exports};
};
stub('main/logger',{makeLogger:()=>({info(){},debug(){},warn(){},error(){}})});
stub('main/database',{getDatabase(){throw Error('no persistent database in audit');}});
function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-in-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  return dir;
}
// 对齐 v68-h8 的固定小网格，独立 1000 次的长测不在本入口重复跑。
function normalSource() {
  let s = 42;
  function uniform() {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  return () => Math.sqrt(-2 * Math.log(uniform() + 1e-12)) * Math.cos(2 * Math.PI * uniform());
}
function steady(values) {
  const points = values.map((v,tMs) => ({tMs,v}));
  const changes = ssd.steadyChangeTimesByField(new Map([['x',points]])).get('x') || [];
  return !changes.some(c => c > 0 && c < values.length-1) && ssd.isSteadySeries(values).steady;
}
test('P01 Q-001 同噪声配对台阶：幅值增大漏判不增', () => {
  const normal = normalSource();
  for (const n of [12,24,48]) for (const pos of [.25,.5]) {
    assert.equal(steady(Array(n).fill(3)), true);
    const misses = [0,0,0,0];
    for (let i=0; i<32; i++) {
      const noise = Array.from({length:n},normal);
      [5,10,20,50].forEach((step,j) => {
        if (steady(noise.map((v,k) => k<n*pos ? v : v+step))) misses[j]++;
      });
    }
    assert.ok(misses.every((m,j) => m <= [4,0,0,0][j] && (!j || m<=misses[j-1])), n+'/'+pos+': '+misses);
  }
});
test('P02 Q-004 5/6/8 点持续爬坡不能冒充稳态', () => {
  for (const n of [5,6,8]) for (const dir of [-1,1]) {
    assert.equal(steady(Array.from({length:n},(_,i)=>dir*i)), false);
  }
});

function quantities(t) {
  const db = new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec("CREATE TABLE field_type_dimensions(standard_field_type TEXT,m_exp INT,l_exp INT,t_exp INT,theta_exp INT,n_exp INT,dimensionless INT,pack_id TEXT);" +
    "CREATE TABLE unit_conversions(from_unit TEXT,to_unit TEXT,factor REAL,offset REAL,dimension TEXT,pack_id TEXT);" +
    "CREATE TABLE units(unit_code TEXT,convertible INT,dimension TEXT,pack_id TEXT);" +
    "INSERT INTO field_type_dimensions VALUES('volume',0,3,0,0,0,0,'builtin'),('pressure',1,-1,-2,0,0,0,'builtin');" +
    "INSERT INTO unit_conversions VALUES('m3','l',1000,0,'volume','builtin'),('l','l',1,0,'volume','builtin'),('qa','pa',2,0,'pressure','user');");
  return {db, q:new (service('industrial-quantity-service').IndustrialQuantityService)()};
}
test('P03 Q-011 立方米以升归一再还原', t => {
  const {db,q} = quantities(t);
  const dim = q.dimensionOfStandardType('volume',db);
  const v = q.convertToBase(1,'m3',dim,db);
  assert.equal(v.value,1000);
  assert.equal(q.toCubicMeters({...v,dim},db).value,1);
});
test('P04 Q-013 元数据缓存升版后必须重读换算因子', t => {
  const {db,q} = quantities(t);
  const read = () => q.convertToBase(10,'qa',q.dimensionOfStandardType('pressure',db),db).value;
  assert.equal(read(),20);
  db.exec("UPDATE unit_conversions SET factor=5 WHERE from_unit='qa'");
  assert.equal(read(),20);
  service('quantity-cache-epoch').invalidateQuantityMetadataCaches();
  assert.equal(read(),50);
});
test('P30 Q-194 同项目 ppm/%、单一单位对照及入库前拒绝', async t => {
  const dir = temp(t);
  const file = path.join(dir,'mixed.csv');
  const adapter = service('file-adapters/lims-adapter').limsFileAdapter;
  async function preview(unit) {
    fs.writeFileSync(file, 'sample_no,sampled_at,tested_at,review_status,method_no,item_name,value,unit\n' +
      'S1,2026-06-01 09:00:00,2026-06-01 10:00:00,approved,M1,甲,12,ppm\n' +
      'S2,2026-06-01 10:00:00,2026-06-01 11:00:00,approved,M1,甲,15,'+unit+'\n');
    const parsed = await adapter.parseLocalFile(file);
    const validation = adapter.validateSchema(parsed);
    assert.ok(validation.ok);
    const mapped = adapter.mapFields(parsed,new Map([['甲',{field_code:'a'}]]),{validation});
    assert.equal(mapped.records.length,2);
    return {mapped,validation};
  }
  assert.deepEqual((await preview('ppm')).mapped.mixedUnitItems,[]);
  const mixed = await preview('%');
  assert.deepEqual(mixed.mapped.mixedUnitItems,[{itemName:'甲',units:['ppm','%']}]);
  const importer = new (service('lims-import-service').LimsImportService)();
  importer.preview = async () => mixed;
  await assert.rejects(importer.importFile({filePath:file}),e=>e.errorCode==='LIMS_ITEM_MIXED_UNITS');
});
test('P31 Q-198 64 KiB 跨块引号、数字前缀长表、稀疏 Excel 首行', async t => {
  const dir = temp(t);
  const csv = path.join(dir,'split.csv');
  const pad = 'p\n'.repeat((65535-3)/2);
  fs.writeFileSync(csv,pad+'A,"'+'""tail",B\r\n');
  let last;
  for await (const r of service('file-adapters/csv-rows').csvRows(csv,'utf8')) last = r;
  assert.deepEqual(last,['A','"tail','B']);
  assert.equal(service('file-adapters/shared').inferLayout({headerRowIndex:0,rows:[
    ['时间','位号','数值'],['2026-11-26 00:00:00','100-TI-1001',20],['2026-11-26 00:00:01','100-TI-1001',21]]}), 'long');
  const x = require('xlsx'), book = x.utils.book_new(), file = path.join(dir,'sparse.xlsx');
  x.utils.book_append_sheet(book,x.utils.aoa_to_sheet([['时间','TICA','',''],
    ['2026-11-26 00:00:00',10,20,30],['2026-11-26 00:00:01',11,21,31]]),'Data');
  x.writeFile(book,file);
  const result = await service('file-adapters/excel-adapter').excelFileAdapter.parseLocalFile(file);
  assert.equal(result.headerRowIndex,0);
  assert.equal(result.dataRowCount,2);
});
test('P34 Q-205/Q-206 全部随包资产完整性摘要、分级、禁止外发和序列化往返（非整库）', () => {
  const {parsePackFile, serializePack} = service('industry-pack-service');
  const dir = path.join(__dirname,'../resources/industry-packs');
  const files = fs.readdirSync(dir).filter(f=>f.endsWith('.cgpack'));
  assert.equal(files.length,19);
  for (const f of files) {
    const {manifest,payload} = parsePackFile(fs.readFileSync(path.join(dir,f),'utf8'));
    assert.deepEqual(parsePackFile(serializePack({manifest,payload})).payload,payload,f);
    const classes = new Map(payload.field_classification.map(x=>[x.field_code,x.classification]));
    assert.ok(payload.field_dictionary.length);
    for (const d of payload.field_dictionary) assert.ok(['A','B','C'].includes(classes.get(d.field_code)),f+':'+d.field_code);
    for (const m of payload.node_metrics) if (classes.get(m.field_code)==='C') assert.equal(m.is_external_send,0,f);
    const dictionary = new Map(payload.field_dictionary.map(x=>[x.field_code,[x.standard_field_type,x.unit]]));
    function check(node) {
      if (node.t==='field') {
        assert.ok(dictionary.has(node.code),f+':'+node.code);
        return dictionary.get(node.code);
      }
      if (node.t!=='bin') return;
      const l=check(node.l),r=check(node.r);
      if (l && r && !['*','/'].includes(node.op)) assert.deepEqual(l,r,f);
      if (['+','-'].includes(node.op)) return l || r;
    }
    for (const rule of payload.expression_rules || []) check(rule.expr_json);
  }
});

test('P17 Q-076/Q-199 同秒多候选显式选后值，重算不复生反向冲突', t => {
  const db = new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(`
    CREATE TABLE historian_field_keys(field_id INTEGER PRIMARY KEY,field_code UNIQUE);
    CREATE TABLE historian_import_batches(batch_id INTEGER PRIMARY KEY);
    INSERT INTO historian_import_batches VALUES(1),(2),(3);
    CREATE TABLE historian_observations(field_id,sampled_second,value,PRIMARY KEY(field_id,sampled_second));
    CREATE TABLE historian_observation_contributions(field_id,sampled_second,batch_id,candidate_value,PRIMARY KEY(field_id,sampled_second,batch_id,candidate_value));
    CREATE TABLE historian_observation_sources(field_id,sampled_second,batch_id,PRIMARY KEY(field_id,sampled_second,batch_id));
    CREATE TABLE historian_observation_conflicts(conflict_id INTEGER PRIMARY KEY,field_code,sampled_at,existing_value,incoming_value,existing_batch,incoming_batch,status,resolved_by,resolved_at,resolution_note);
  `);
  db.transaction = run => () => {
    db.exec('BEGIN');
    try { run(); db.exec('COMMIT'); } catch (e) {db.exec('ROLLBACK'); throw e;}
  };
  const api = service('historian-compact-observation-writer');
  const audits = [];
  const repo = require('../dist/repositories/audit-repository').auditRepository;
  t.mock.method(repo,'writeAuditLog', row => audits.push(row));
  const add = (id,value) => api.ingestObservations(db,id,[{fieldCode:'x',sampledAt:'2026-06-01T00:00:00',value}]);
  add(1,10);
  assert.equal(add(2,12).conflicts,1);
  const id = db.prepare("SELECT conflict_id FROM historian_observation_conflicts WHERE status='OPEN'").get().conflict_id;
  api.resolveObservationConflict(db,id,'RESOLVED_REPLACE','fixture');
  assert.equal(audits.length,1);
  add(3,14);
  assert.equal(db.prepare('SELECT value FROM historian_observations').get().value,12);
  const open = db.prepare("SELECT * FROM historian_observation_conflicts WHERE status='OPEN'").all();
  assert.deepEqual(open.map(x=>[x.existing_value,x.incoming_value]),[[12,14]]);
  assert.throws(()=>api.resolveObservationConflict(db,id,'RESOLVED_KEEP','fixture'),/已裁决/);
});
test('P32 Q-200 IGNORED 转 MAPPED 包含重算字段（排队时序另验）', () => {
  const {diffBindings} = service('historian-rebind-service');
  const ignored = {byTag:new Map(),ignored:new Set(['T'])};
  const mapped = {byTag:new Map([['T',{field_code:'temp',scale:1,offset:0}]]),ignored:new Set()};
  const change = diffBindings(ignored,mapped);
  assert.deepEqual([...change.fields],['temp']);
  assert.ok(change.changed && change.lateBoundOnly);
  assert.equal(diffBindings(mapped,mapped).changed,false);
  assert.deepEqual([...diffBindings(mapped,ignored).fields],['temp']);
});

test('B1-1 字典宽表工艺作用域隔离、旧全局防劫持与快照精准失效（OPT-11 / OPT-21）', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  let txDepth = 0;
  db.transaction = fn => (...args) => {
    const sp = `sp_${++txDepth}`;
    db.exec(txDepth === 1 ? 'BEGIN' : `SAVEPOINT ${sp}`);
    try {
      const out = fn(...args);
      db.exec(txDepth === 1 ? 'COMMIT' : `RELEASE SAVEPOINT ${sp}`);
      txDepth--;
      return out;
    } catch (e) {
      db.exec(txDepth === 1 ? 'ROLLBACK' : `ROLLBACK TO SAVEPOINT ${sp}`);
      if (txDepth > 1) db.exec(`RELEASE SAVEPOINT ${sp}`);
      txDepth--;
      throw e;
    }
  };
  db.exec(`
    CREATE TABLE field_dictionary (
      field_code TEXT PRIMARY KEY,
      field_name TEXT NOT NULL,
      unit TEXT,
      data_type TEXT DEFAULT 'number',
      field_category TEXT,
      standard_field_type TEXT,
      sensitivity_level TEXT DEFAULT 'medium',
      masking_required INTEGER DEFAULT 0,
      safe_range_min REAL,
      safe_range_max REAL,
      constraint_type TEXT DEFAULT 'soft',
      description TEXT,
      process_code TEXT,
      is_steady_key INTEGER DEFAULT 0,
      precision_abs REAL,
      test_method TEXT,
      repeatability_r REAL,
      repeatability_note TEXT,
      aliases_json TEXT,
      monotonic_json TEXT,
      lag_minutes INTEGER DEFAULT 0,
      fluid TEXT,
      phase_hint TEXT,
      is_computed INTEGER DEFAULT 0,
      compute_expr TEXT,
      variable_type TEXT,
      variable_role TEXT,
      is_manipulable INTEGER DEFAULT 0,
      can_ml_input INTEGER DEFAULT 1,
      can_econ_input INTEGER DEFAULT 0,
      normal_range_min REAL,
      normal_range_max REAL,
      max_step_change REAL,
      metadata_version INTEGER DEFAULT 1,
      created_at TEXT,
      updated_at TEXT
    );
    CREATE TABLE analysis_tasks (
      id INTEGER PRIMARY KEY,
      process_code TEXT
    );
    CREATE TABLE production_evidence_snapshots (
      id TEXT PRIMARY KEY,
      task_id INTEGER,
      process_code TEXT,
      snapshot_status TEXT NOT NULL,
      evidence_json TEXT,
      invalidated_at TEXT,
      invalidation_reason TEXT
    );
    INSERT INTO field_dictionary (field_code, field_name, unit, process_code)
      VALUES ('LEGACY_G', '旧全局压力', 'MPa', NULL);
    INSERT INTO analysis_tasks VALUES (1, 'PROC_A'), (2, 'PROC_B');
    INSERT INTO production_evidence_snapshots (id, task_id, process_code, snapshot_status, evidence_json)
      VALUES
        ('SNAP_A', 1, 'PROC_A', 'ACTIVE', '{"fields":["TEMP_1"]}'),
        ('SNAP_B', 2, 'PROC_B', 'ACTIVE', '{"fields":["PROC_B__TEMP_1"]}'),
        ('SNAP_UNKNOWN', NULL, NULL, 'ACTIVE', NULL);
  `);

  const dbMod = require('../dist/main/database');
  t.mock.method(dbMod, 'getDatabase', () => db);
  const { graphRepository } = require('../dist/repositories/graph-repository');

  // 1. 工艺 A 新建字段写入目标 process_code，并保持默认外发安全策略
  const rA = graphRepository.batchUpsertFields({
    process_code: 'PROC_A',
    items: [{ field_code: 'TEMP_1', field_name: 'A反应温度', unit: '℃', safe_range_min: 100, safe_range_max: 300 }],
  });
  assert.equal(rA.savedCount, 1);
  assert.deepEqual(rA.savedFieldCodes, ['TEMP_1']);
  const fA = db.prepare('SELECT process_code, sensitivity_level, masking_required FROM field_dictionary WHERE field_code=?').get('TEMP_1');
  assert.equal(fA.process_code, 'PROC_A');
  assert.equal(fA.sensitivity_level, 'medium');
  assert.equal(fA.masking_required, 0);

  // 新建字段只影响工艺 A 快照与无法判定所属工艺的未知快照，绝不误伤工艺 B 的 ACTIVE 快照
  assert.equal(db.prepare("SELECT snapshot_status FROM production_evidence_snapshots WHERE id='SNAP_A'").get().snapshot_status, 'STALE');
  assert.equal(db.prepare("SELECT snapshot_status FROM production_evidence_snapshots WHERE id='SNAP_B'").get().snapshot_status, 'ACTIVE');
  const unknownRow = db.prepare("SELECT snapshot_status, invalidation_reason FROM production_evidence_snapshots WHERE id='SNAP_UNKNOWN'").get();
  assert.equal(unknownRow.snapshot_status, 'STALE');
  assert.match(unknownRow.invalidation_reason, /保守失效/);

  // 2. 重置 SNAP_A 为 ACTIVE，验证无实质变更保存不失效任何快照
  db.exec("UPDATE production_evidence_snapshots SET snapshot_status='ACTIVE', invalidated_at=NULL, invalidation_reason=NULL WHERE id='SNAP_A'");
  const rNoop = graphRepository.batchUpsertFields({
    process_code: 'PROC_A',
    items: [{ field_code: 'TEMP_1', field_name: 'A反应温度', unit: '℃', safe_range_min: 100, safe_range_max: 300 }],
  });
  assert.equal(rNoop.invalidatedSnapshots, 0);
  assert.equal(db.prepare("SELECT snapshot_status FROM production_evidence_snapshots WHERE id='SNAP_A'").get().snapshot_status, 'ACTIVE');
  assert.equal(db.prepare("SELECT snapshot_status FROM production_evidence_snapshots WHERE id='SNAP_B'").get().snapshot_status, 'ACTIVE');

  // 3. 工艺 B 同码不串写工艺 A，旧全局字段不被劫持；仅失效工艺 B 快照，不误伤工艺 A
  const rB = graphRepository.batchUpsertFields({
    process_code: 'PROC_B',
    items: [
      { field_code: 'TEMP_1', field_name: 'B反应温度', unit: 'K' },
      { field_code: 'LEGACY_G', field_name: '旧全局压力', unit: 'MPa' },
    ],
  });
  assert.deepEqual(rB.savedFieldCodes, ['PROC_B__TEMP_1', 'LEGACY_G']);
  assert.equal(rB.renamedCodes.length, 1);
  assert.equal(db.prepare('SELECT process_code, field_name FROM field_dictionary WHERE field_code=?').get('TEMP_1').process_code, 'PROC_A');
  assert.equal(db.prepare('SELECT field_name FROM field_dictionary WHERE field_code=?').get('TEMP_1').field_name, 'A反应温度');
  assert.equal(db.prepare('SELECT process_code FROM field_dictionary WHERE field_code=?').get('PROC_B__TEMP_1').process_code, 'PROC_B');
  assert.equal(db.prepare('SELECT process_code FROM field_dictionary WHERE field_code=?').get('LEGACY_G').process_code, null);
  assert.equal(db.prepare("SELECT snapshot_status FROM production_evidence_snapshots WHERE id='SNAP_A'").get().snapshot_status, 'ACTIVE');
  assert.equal(db.prepare("SELECT snapshot_status FROM production_evidence_snapshots WHERE id='SNAP_B'").get().snapshot_status, 'STALE');

  // 4. 工艺跨归属冲突必须拒绝
  assert.throws(
    () => graphRepository.batchUpsertFields({
      process_code: 'PROC_A',
      items: [{ field_code: 'TEMP_1', field_name: '冲突', process_code: 'PROC_B' }],
    }),
    /不一致/,
  );

  // 5. 修改全局字段时：有明确依赖信息的快照仅失效引用者，无法判定的保守失效
  db.exec(`
    UPDATE production_evidence_snapshots SET snapshot_status='ACTIVE', invalidated_at=NULL, invalidation_reason=NULL WHERE id IN ('SNAP_A','SNAP_B');
    INSERT INTO production_evidence_snapshots (id, task_id, process_code, snapshot_status, evidence_json)
      VALUES ('SNAP_G_DEP', 1, 'PROC_A', 'ACTIVE', '{"fields":["LEGACY_G"]}'),
             ('SNAP_G_UNK', 2, 'PROC_B', 'ACTIVE', NULL);
  `);
  const rG = graphRepository.batchUpsertFields({
    process_code: 'PROC_A',
    items: [{ field_code: 'LEGACY_G', field_name: '旧全局压力（改单位）', unit: 'kPa' }],
  });
  assert.equal(db.prepare('SELECT process_code FROM field_dictionary WHERE field_code=?').get('LEGACY_G').process_code, null);
  assert.equal(db.prepare("SELECT snapshot_status FROM production_evidence_snapshots WHERE id='SNAP_A'").get().snapshot_status, 'ACTIVE');
  assert.equal(db.prepare("SELECT snapshot_status FROM production_evidence_snapshots WHERE id='SNAP_B'").get().snapshot_status, 'ACTIVE');
  assert.equal(db.prepare("SELECT snapshot_status FROM production_evidence_snapshots WHERE id='SNAP_G_DEP'").get().snapshot_status, 'STALE');
  const gUnk = db.prepare("SELECT snapshot_status, invalidation_reason FROM production_evidence_snapshots WHERE id='SNAP_G_UNK'").get();
  assert.equal(gUnk.snapshot_status, 'STALE');
  assert.match(gUnk.invalidation_reason, /保守失效/);
  assert.equal(rG.invalidatedSnapshots, 2);
});

test('B1-5 化验宽表自动逆透视（lims-wide）、缺失/半定量不置 0、缺元数据降级 UNVERIFIED 与长表零回归（OPT-04）', async t => {
  const dir = temp(t);
  const adapter = service('file-adapters/lims-adapter').limsFileAdapter;

  // 1. 化验宽表（括号单位 + 缺方法号/审核状态 + <LOD / <0.01 / ND / 未检出 / 空值）
  const wideFile = path.join(dir, 'lab-wide.csv');
  fs.writeFileSync(wideFile, '\uFEFF' + [
    '样品号,批号,采样时间,水分(%),灰分（%）,硫含量[ppm],备注',
    'S-101,B-01,2026-06-01 08:00:00,0.35,0.12,<0.01,正常',
    'S-102,B-01,2026-06-01 12:00:00,0.41,ND,<LOD,复测',
    'S-103,B-02,2026-06-01 16:00:00,,未检出,15.8,补测',
  ].join('\r\n') + '\r\n', 'utf8');

  const parsedWide = await adapter.parseLocalFile(wideFile);
  const valWide = adapter.validateSchema(parsedWide);
  assert.equal(valWide.ok, true);
  assert.equal(valWide.format, 'lims-wide');
  assert.equal(valWide.wideMetricColumns.length, 3);
  assert.deepEqual(
    valWide.wideMetricColumns.map(c => [c.itemName, c.unit, c.sourceCol]),
    [['水分', '%', 4], ['灰分', '%', 5], ['硫含量', 'ppm', 6]],
  );
  assert.match(valWide.warnings.join('；'), /UNVERIFIED/);

  const mappedWide = adapter.mapFields(parsedWide, new Map([
    ['水分', { field_code: 'f_moisture', scale: 1, offset: 0 }],
    ['灰分', { field_code: 'f_ash', scale: 1, offset: 0 }],
    ['硫含量', { field_code: 'f_sulfur', scale: 1, offset: 0 }],
  ]), { validation: valWide });

  assert.equal(mappedWide.format, 'lims-wide');
  assert.equal(mappedWide.records.length, 4);
  assert.equal(mappedWide.degradedRecords, 4);
  assert.ok(mappedWide.records.every(r => r.reviewState === 'UNVERIFIED' && r.degradedMetadata === true));
  assert.ok(mappedWide.records.every(r => r.value !== 0));
  assert.deepEqual(
    mappedWide.records.map(r => [r.sampleNo, r.fieldCode, r.value, r.unit, r.sourceRow, r.sourceCol]),
    [
      ['S-101', 'f_moisture', 0.35, '%', 2, 4],
      ['S-101', 'f_ash', 0.12, '%', 2, 5],
      ['S-102', 'f_moisture', 0.41, '%', 3, 4],
      ['S-103', 'f_sulfur', 15.8, 'ppm', 4, 6],
    ],
  );
  assert.equal(mappedWide.missingMarkers.length, 5);
  assert.deepEqual(
    mappedWide.missingMarkers.map(m => [m.markerKind, m.rawText, m.sourceRow, m.sourceCol, m.unit]),
    [
      ['BELOW_LOD', '<0.01', 2, 6, 'ppm'],
      ['NOT_DETECTED', 'ND', 3, 5, '%'],
      ['BELOW_LOD', '<LOD', 3, 6, 'ppm'],
      ['EMPTY', '', 4, 4, '%'],
      ['NOT_DETECTED', '未检出', 4, 5, '%'],
    ],
  );
  assert.equal(mappedWide.missingMarkers[0].limitValue, 0.01);

  // 2. 宽表带独立单位行（两行表头：第 1 行指标名、第 2 行单位）
  const unitRowFile = path.join(dir, 'lab-wide-unitrow.csv');
  fs.writeFileSync(unitRowFile, '\uFEFF' + [
    '批号,采样时间,水分,硫含量',
    ',,%,mg/kg',
    'LOT-9,2026-06-02 09:00:00,0.28,≤5',
  ].join('\r\n') + '\r\n', 'utf8');
  const parsedUR = await adapter.parseLocalFile(unitRowFile);
  const valUR = adapter.validateSchema(parsedUR);
  assert.equal(valUR.ok, true);
  assert.equal(valUR.format, 'lims-wide');
  assert.equal(valUR.unitRowIndex, 1);
  const mappedUR = adapter.mapFields(parsedUR, new Map([['水分', { field_code: 'f_moisture' }]]), { validation: valUR });
  assert.equal(mappedUR.records.length, 1);
  assert.equal(mappedUR.records[0].sampleNo, 'LOT-9');
  assert.equal(mappedUR.records[0].unit, '%');
  assert.equal(mappedUR.records[0].sourceRow, 3);
  assert.equal(mappedUR.records[0].sourceCol, 3);
  assert.equal(mappedUR.missingMarkers.length, 1);
  assert.equal(mappedUR.missingMarkers[0].markerKind, 'BELOW_LOD');
  assert.equal(mappedUR.missingMarkers[0].limitValue, 5);
  assert.equal(mappedUR.missingMarkers[0].unit, 'mg/kg');

  // 3. 既有 G-02 7 列长表零回归：缺方法号列必须阻断，完整长表识别为 lims-long
  const longBad = path.join(dir, 'lab-long-missing-method.csv');
  fs.writeFileSync(longBad, '样品号,采样时间,检测时间,审核状态,化验项目,检测值,单位\nS1,2026-06-01 08:00:00,2026-06-01 09:00:00,已审核,水分,0.3,%\n', 'utf8');
  const valLongBad = adapter.validateSchema(await adapter.parseLocalFile(longBad));
  assert.equal(valLongBad.format, 'lims-long');
  assert.equal(valLongBad.ok, false);
  assert.match(valLongBad.errors.join('；'), /检测方法标准号/);
});

test('B1-5 单机档无原料批轻量成批（material_lineage_missing）与受控档严格阻断（OPT-04）', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  let txDepth = 0;
  db.transaction = fn => (...args) => {
    const sp = `sp_${++txDepth}`;
    db.exec(txDepth === 1 ? 'BEGIN' : `SAVEPOINT ${sp}`);
    try {
      const out = fn(...args);
      db.exec(txDepth === 1 ? 'COMMIT' : `RELEASE SAVEPOINT ${sp}`);
      txDepth--;
      return out;
    } catch (e) {
      db.exec(txDepth === 1 ? 'ROLLBACK' : `ROLLBACK TO SAVEPOINT ${sp}`);
      if (txDepth > 1) db.exec(`RELEASE SAVEPOINT ${sp}`);
      txDepth--;
      throw e;
    }
  };
  db.exec(`
    CREATE TABLE production_batches (
      id TEXT PRIMARY KEY,
      process_code TEXT NOT NULL,
      batch_type TEXT NOT NULL,
      batch_no TEXT UNIQUE NOT NULL,
      parent_batch_id TEXT,
      start_time TEXT,
      end_time TEXT,
      status TEXT NOT NULL,
      product_code TEXT,
      source_system TEXT,
      source_record_id TEXT,
      data_quality_grade TEXT,
      locked_at TEXT,
      locked_by TEXT,
      created_at TEXT,
      updated_at TEXT,
      plant_code TEXT,
      unit_code TEXT,
      created_by_user_id INTEGER,
      voided_at TEXT,
      superseded_by_batch_id TEXT
    );
    CREATE TABLE material_lots (id TEXT PRIMARY KEY);
    CREATE TABLE batch_material_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id TEXT NOT NULL,
      material_lot_id TEXT NOT NULL,
      relation_type TEXT,
      quantity REAL,
      unit TEXT,
      ratio REAL,
      source_type TEXT,
      created_at TEXT
    );
    CREATE TABLE batch_process_windows (
      id TEXT PRIMARY KEY,
      batch_id TEXT NOT NULL,
      process_code TEXT NOT NULL,
      window_type TEXT,
      window_start TEXT NOT NULL,
      window_end TEXT NOT NULL,
      steady_state_window_id INTEGER,
      confidence REAL,
      alignment_method TEXT
    );
    CREATE TABLE steady_state_windows (
      window_id INTEGER PRIMARY KEY,
      batch_id INTEGER
    );
    CREATE TABLE data_lineage_records (
      id TEXT PRIMARY KEY,
      batch_id TEXT,
      entity_type TEXT,
      entity_id TEXT,
      field_code TEXT,
      quality_grade TEXT,
      verification_status TEXT,
      source_system TEXT,
      source_record_id TEXT,
      timestamp TEXT,
      acquisition_source TEXT,
      import_batch_id INTEGER
    );
    CREATE TABLE field_dictionary (field_code TEXT PRIMARY KEY, process_code TEXT);
    CREATE TABLE historian_field_keys (field_id INTEGER PRIMARY KEY, field_code TEXT UNIQUE);
    CREATE TABLE historian_import_batches (batch_id INTEGER PRIMARY KEY, process_code TEXT, status TEXT, data_origin TEXT);
    CREATE TABLE historian_observations (field_id INTEGER, sampled_second INTEGER, value REAL, PRIMARY KEY(field_id, sampled_second));
    CREATE TABLE historian_observation_sources (field_id INTEGER, sampled_second INTEGER, batch_id INTEGER, PRIMARY KEY(field_id, sampled_second, batch_id));
    CREATE TABLE historian_observation_conflicts (conflict_id INTEGER PRIMARY KEY, field_code TEXT, sampled_at TEXT, status TEXT);
    CREATE TABLE historian_corrected_windows (window_id INTEGER PRIMARY KEY, field_code TEXT, start_at TEXT, end_at TEXT);
    CREATE TABLE data_quality_assessments (
      id TEXT PRIMARY KEY,
      entity_type TEXT,
      entity_id TEXT,
      batch_id TEXT,
      grade TEXT,
      gate_status TEXT,
      assessed_at TEXT
    );
    CREATE TABLE data_quality_events (
      id TEXT PRIMARY KEY,
      batch_id TEXT,
      event_type TEXT,
      severity TEXT,
      message TEXT,
      resolved INTEGER DEFAULT 0,
      created_at TEXT
    );
    INSERT INTO field_dictionary VALUES ('p_temp', 'P1');
    INSERT INTO historian_field_keys VALUES (1, 'p_temp');
    INSERT INTO historian_import_batches VALUES (10, 'P1', 'imported', 'IMPORTED');
    INSERT INTO historian_observations VALUES (1, 1780300920, 120.5);
    INSERT INTO historian_observation_sources VALUES (1, 1780300920, 10);
    INSERT INTO production_batches
      (id, process_code, batch_type, batch_no, start_time, end_time, status, created_at, updated_at)
      VALUES ('b-1', 'P1', 'production', 'LOT-LW-1', '2026-06-01T08:00:00', '2026-06-01T08:05:00', 'draft', '2026-06-01T08:00:00Z', '2026-06-01T08:00:00Z');
    INSERT INTO batch_process_windows
      (id, batch_id, process_code, window_type, window_start, window_end, confidence, alignment_method)
      VALUES ('w-1', 'b-1', 'P1', 'steady', '2026-06-01T08:00:00', '2026-06-01T08:05:00', 0.9, 'steady');
    INSERT INTO data_quality_assessments
      (id, entity_type, entity_id, batch_id, grade, gate_status, assessed_at)
      VALUES ('qa-1', 'production_batch', 'b-1', 'b-1', 'A', 'PASS', '2026-06-01T08:06:00Z');
  `);

  const dbMod = require('../dist/main/database');
  t.mock.method(dbMod, 'getDatabase', () => db);
  const audits = [];
  const auditRepo = require('../dist/repositories/audit-repository').auditRepository;
  t.mock.method(auditRepo, 'writeAuditLog', row => { audits.push(row); return { id: audits.length }; });
  const alignSvc = require('../dist/services/task-batch-alignment-service').taskBatchAlignmentService;
  t.mock.method(alignSvc, 'alignTasksForConfirmedBatch', () => undefined);
  const readerMod = require('../dist/services/authorized-historian-reader');
  t.mock.method(readerMod, 'createProcessHistorianReader', () => ({
    readProcessWindow: () => ({ points: [{ fieldCode: 'p_temp', sampledAt: '2026-06-01T08:02:00', value: 120.5 }] }),
  }));

  const caps = require('../dist/main/ipc-capabilities');
  const prevProfile = caps.currentSecurityProfile();
  t.after(() => caps.bindSecurityProfileResolver(() => prevProfile));
  const { batchAssemblyService } = require('../dist/services/batch-assembly-service');
  const { batchLineageService } = require('../dist/services/batch-lineage-service');

  // 受控档：缺原料批全部阻断
  caps.bindSecurityProfileResolver(() => 'controlled');
  assert.throws(
    () => batchAssemblyService.createDraft({
      idempotencyKey: 'idem-ctrl-1',
      suggestion: {
        processCode: 'P1', batchNo: 'LOT-LW-1', processWindowId: 'w-1',
        materialLots: [], confidence: 0.9, alignmentMethod: 'steady',
      },
    }, 'admin'),
    e => e.errorCode === 'BATCH_ASSEMBLY_INPUT_INVALID',
  );
  const ctrlPre = batchAssemblyService.preflightConfirm('b-1');
  assert.equal(ctrlPre.ok, false);
  assert.ok(ctrlPre.missing.some(m => m.field === 'material_lot'));
  assert.throws(
    () => batchAssemblyService.confirmBatch({
      batchId: 'b-1', processWindowId: 'w-1', materialLotIds: [], confidence: 0.9,
    }, 'admin'),
    e => e.errorCode === 'BATCH_ASSEMBLY_INPUT_INVALID',
  );

  // 单机档：允许无原料批轻量成批，诚实标注 material_lineage_missing
  caps.bindSecurityProfileResolver(() => 'single_user');
  const suDraft = batchAssemblyService.createDraft({
    idempotencyKey: 'idem-su-1',
    suggestion: {
      processCode: 'P1', batchNo: 'LOT-LW-1', processWindowId: 'w-1',
      materialLots: [], confidence: 0.9, alignmentMethod: 'steady',
    },
  }, 'expert');
  assert.equal(suDraft.materialLineageMissing, true);
  assert.deepEqual(suDraft.lineageFlags, ['material_lineage_missing']);

  const suPre = batchAssemblyService.preflightConfirm('b-1');
  assert.equal(suPre.ok, true);
  assert.equal(suPre.materialLineageMissing, true);
  assert.deepEqual(suPre.lineageFlags, ['material_lineage_missing']);

  const confirmed = batchAssemblyService.confirmBatch({
    batchId: 'b-1', processWindowId: 'w-1', materialLotIds: [], confidence: 0.9,
  }, 'expert');
  assert.equal(confirmed.material_lineage_missing, true);
  assert.deepEqual(confirmed.lineage_flags, ['material_lineage_missing']);
  assert.equal(confirmed.lightweight_batch, true);
  assert.equal(batchLineageService.card('b-1').material_lineage_missing, true);
  const confirmAudit = audits.find(a => a.action_code === 'PRODUCTION_BATCH_ASSEMBLY_CONFIRMED');
  assert.ok(confirmAudit);
  const detail = JSON.parse(confirmAudit.detail_json);
  assert.equal(detail.material_lineage_missing, true);
  assert.deepEqual(detail.lineage_flags, ['material_lineage_missing']);
  assert.equal(detail.lightweight_batch, true);
});
