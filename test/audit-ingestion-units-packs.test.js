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
