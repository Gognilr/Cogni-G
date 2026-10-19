'use strict';
/*
 * V6.7 J43：批次装配向导的三处绑定入口必须「选」而不是「猜内部主键」。
 *
 * 缺陷原状（2026-09-18 装机实测）：组装台的「关联原料批 / 绑定化验血缘 / 关联产品批」
 * 是三个自由文本框，占位符分别是「已知原料批ID」「已知化验血缘记录ID，逗号分隔」
 * 「已知产品批次ID」。同一台机器上这三类主键的真身是
 *   mlot_09e71b33f57a41a204e793d9cc7bee4e / UUID / pb_719704e21e86457d44fc5a1cd59f1bc4，
 * 客户没有任何途径知道它们 ⇒ 生产批次的唯一阻断项「缺少至少一条原料批关联」无解，
 * 整条「确认批次 → 建分析任务 → 拿预测」的链就此断死。
 *
 * 本门守的是**能力**，不是某个控件长什么样：
 *   ① 服务端候选与受理条件同源——候选里的每一项都必须真能绑上（逐条真调 updateDraft）；
 *   ② 被排除的项必须确实会被拒（逐条真调，拿到指名错误码）——否则"排除"只是恒真装饰；
 *   ③ 界面三处入口由候选驱动，不得再要求用户手填内部主键；
 *   ④ 通道要真的桥到渲染层且有调用方（J37/J38/J41 同型第五次）；
 *   ⑤ 候选为空与读取失败必须分开提示（J42：静默空列表让缺陷藏了很久）。
 *
 * 独立执行，不占 run-tests.js。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
let passed = 0;
const TOTAL = 8;

app.whenReady().then(main).then(() => {
  console.log(`v67-j43-assembly-candidates: ${passed}/${TOTAL} passed`);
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

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v67-j43-'));
  app.setPath('userData', dir);
  const database = require(path.join(root, 'dist', 'main', 'database'));
  database.initDatabase(path.join(dir, 'j43.db'));
  const db = database.getDatabase();
  const { batchAssemblyService } = require(path.join(root, 'dist', 'services', 'batch-assembly-service'));

  const PC = 'J43-PC';
  const OTHER_PC = 'J43-OTHER';
  const registerProcess = (code) => db.prepare('INSERT INTO process_defs (process_code,process_name,industry) VALUES (?,?,?)')
    .run(code, `J43 fixture ${code}`, 'test');
  registerProcess(PC);
  registerProcess(OTHER_PC);
  const OPERATOR = 'J43 测试管理员';
  let seq = 0;
  const now = () => new Date(Date.UTC(2026, 5, 1) + (seq++) * 1000).toISOString();

  const seedBatch = (id, processCode, batchNo, type = 'production', parent = null) => {
    const ts = now();
    db.prepare(`INSERT INTO production_batches (id,process_code,batch_type,batch_no,parent_batch_id,start_time,end_time,status,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,'draft',?,?)`)
      .run(id, processCode, type, batchNo, parent, '2026-06-01T00:00:00', '2026-06-05T23:00:00', ts, ts);
  };
  const seedLot = id => db.prepare(`INSERT INTO material_lots (id,material_code,material_name,supplier_id,received_at,quantity,quantity_unit,created_at)
    VALUES (?,?,?,?,?,?,?,?)`).run(id, `RM-${id}`, `原料-${id}`, 'SUP-9', '2026-05-20', 100, 't', now());
  const seedWindow = (id, batchId, processCode) => db.prepare(
    `INSERT INTO batch_process_windows (id,batch_id,process_code,window_start,window_end,window_type,created_at)
     VALUES (?,?,?,?,?,'steady',?)`).run(id, batchId, processCode, '2026-06-01T00:00:00', '2026-06-05T23:00:00', now());
  const seedField = (code, processCode) => db.prepare(
    'INSERT INTO field_dictionary (field_code,field_name,process_code,unit) VALUES (?,?,?,?)')
    .run(code, `字段-${code}`, processCode, '℃');
  const seedLineage = (id, fieldCode, opts = {}) => db.prepare(
    `INSERT INTO data_lineage_records (id,entity_type,entity_id,field_code,value_kind,acquisition_source,
       verification_status,quality_grade,timestamp,batch_id,created_at)
     VALUES (?,?,?,?,'OBSERVED','INTERNAL','VERIFIED','B',?,?,?)`)
    .run(id, opts.entityType || 'sample', opts.entityId || 'e-1', fieldCode,
      opts.timestamp === undefined ? '2026-06-02T08:00:00' : opts.timestamp,
      opts.batchId || null, now());
  const reload = id => db.prepare('SELECT updated_at FROM production_batches WHERE id=?').get(id).updated_at;

  // ── 夹具：一个待组装批次 + 一批"能绑"和一批"注定被拒"的候选 ─────────────────
  const TARGET = 'j43-batch';
  seedBatch(TARGET, PC, 'J43-B-001');
  seedWindow('j43-win', TARGET, PC);
  seedField('j43_field', PC);
  seedField('j43_other_field', OTHER_PC);

  // 原料批：两条可绑；一条已被别的工艺批次占用（bindMaterialLots 会拒）。
  seedLot('lot-ok-1');
  seedLot('lot-ok-2');
  seedLot('lot-taken');
  seedBatch('j43-foreign', OTHER_PC, 'J43-FOREIGN');
  db.prepare(`INSERT INTO batch_material_links (batch_id,material_lot_id,relation_type,source_type,created_at)
    VALUES (?,?,'INPUT','TEST',?)`).run('j43-foreign', 'lot-taken', now());

  // 化验血缘：一条可绑；一条已绑到别的批次；一条字段属于别的工艺；一条落在过程窗外。
  seedLineage('lin-ok', 'j43_field');
  seedLineage('lin-bound', 'j43_field', { batchId: 'j43-foreign' });
  seedLineage('lin-cross', 'j43_other_field');
  seedLineage('lin-outside', 'j43_field', { timestamp: '2026-07-20T08:00:00' });

  // 产品批：一条可绑；一条已属于别的生产批次；一条类型不是产品。
  seedBatch('j43-prod-ok', PC, 'J43-P-OK', 'product');
  seedBatch('j43-prod-taken', PC, 'J43-P-TAKEN', 'product', 'j43-foreign');
  seedBatch('j43-not-product', PC, 'J43-NOT-PRODUCT', 'production');

  const candidates = batchAssemblyService.listCandidates(TARGET);
  const ids = list => list.map(x => x.id).sort();

  // ── ① 原料批候选：可绑的都在，注定被拒的不在 ──────────────────────────────
  check('原料批候选只列出真能绑上的', () => {
    assert.deepStrictEqual(ids(candidates.materialLots), ['lot-ok-1', 'lot-ok-2'],
      `原料批候选应当只有 lot-ok-1 / lot-ok-2，实际 ${JSON.stringify(ids(candidates.materialLots))}`);
  });

  // ── ② 化验血缘候选 ────────────────────────────────────────────────────────
  check('化验血缘候选排除已绑他批 / 跨工艺 / 窗外的记录', () => {
    assert.deepStrictEqual(ids(candidates.labLineage), ['lin-ok'],
      `化验血缘候选应当只有 lin-ok，实际 ${JSON.stringify(ids(candidates.labLineage))}`);
  });

  // ── ③ 产品批候选 ──────────────────────────────────────────────────────────
  check('产品批候选排除已属他批与非产品类型的批次', () => {
    assert.deepStrictEqual(ids(candidates.productBatches), ['j43-prod-ok'],
      `产品批候选应当只有 j43-prod-ok，实际 ${JSON.stringify(ids(candidates.productBatches))}`);
  });

  // ── ④ 候选里的每一项都必须真能绑上（逐条真调服务端写入口）──────────────────
  check('候选逐条真调 updateDraft 全部绑定成功', () => {
    for (const lot of candidates.materialLots) {
      const r = batchAssemblyService.updateDraft({
        batchId: TARGET, expectedUpdatedAt: reload(TARGET),
        patch: { addMaterialLots: [{ materialLotId: lot.id, relationType: 'INPUT' }] },
      }, OPERATOR);
      assert.strictEqual(r.materialLinksAdded, 1, `候选原料批 ${lot.materialCode} 绑定失败`);
    }
    const lab = batchAssemblyService.updateDraft({
      batchId: TARGET, expectedUpdatedAt: reload(TARGET),
      patch: { labLineageIds: candidates.labLineage.map(x => x.id) },
    }, OPERATOR);
    assert.strictEqual(lab.labLineageBound, 1, '候选化验血缘绑定失败');
    const prod = batchAssemblyService.updateDraft({
      batchId: TARGET, expectedUpdatedAt: reload(TARGET),
      patch: { productBatchId: candidates.productBatches[0].id },
    }, OPERATOR);
    assert.strictEqual(prod.productBound, true, '候选产品批绑定失败');
  });

  // ── ⑤ 被排除的项必须确实会被拒（否则"排除"只是恒真装饰）────────────────────
  check('被排除的项逐条真调都被指名拒绝', () => {
    const rejected = [
      ['lot-taken', { addMaterialLots: [{ materialLotId: 'lot-taken', relationType: 'INPUT' }] }, 'BATCH_ASSEMBLY_CROSS_PROCESS_MATERIAL'],
      ['lin-bound', { labLineageIds: ['lin-bound'] }, 'BATCH_ASSEMBLY_LAB_ALREADY_BOUND'],
      ['lin-cross', { labLineageIds: ['lin-cross'] }, 'BATCH_ASSEMBLY_CROSS_PROCESS'],
      ['j43-prod-taken', { productBatchId: 'j43-prod-taken' }, 'BATCH_ASSEMBLY_PRODUCT_ALREADY_BOUND'],
      ['j43-not-product', { productBatchId: 'j43-not-product' }, 'BATCH_ASSEMBLY_PRODUCT_TYPE_INVALID'],
    ];
    for (const [label, patch, expectedCode] of rejected) {
      let code = null;
      try {
        batchAssemblyService.updateDraft({ batchId: TARGET, expectedUpdatedAt: reload(TARGET), patch }, OPERATOR);
      } catch (e) { code = e && e.errorCode; }
      assert.strictEqual(code, expectedCode,
        `${label} 被候选排除了，但真调时并没有被拒成 ${expectedCode}（实际 ${code}）——排除条件失去依据`);
    }
  });

  // ── ⑥ 通道真的桥到渲染层，且渲染层真的在调（J37/J38/J41 同型）────────────────
  const preload = fs.readFileSync(path.join(root, 'src', 'main', 'preload.ts'), 'utf8');
  const panel = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'data-gateway', 'pipeline-batch-assembly.js'), 'utf8');
  check('listCandidates 已桥到渲染层且组装台真的在调用', () => {
    assert.ok(/listCandidates:\s*\(batchId[^)]*\)\s*=>\s*ipcRenderer\.invoke\('batchAssembly:listCandidates'/.test(preload),
      'preload 必须把 batchAssembly:listCandidates 桥给渲染层，否则候选清单在界面上根本取不到');
    assert.ok(/window\.api\.batchAssembly\.listCandidates\(/.test(panel),
      '批次组装台必须真的调用 listCandidates——只桥不调等于没有入口（J38 同型）');
  });

  // ── ⑦ 三处绑定入口不得再要求用户手填内部主键 ───────────────────────────────
  check('三处绑定入口由候选驱动，不再让人手填内部 ID', () => {
    // 判的是"这些提示词还在不在被渲染"，不是"文件里还提不提它们"——
    // 本门自己的说明和模块头注释都会写到这几个词，按整文件 includes 判会恒红。
    for (const forbidden of ['已知原料批ID', '已知产品批次ID', '已知化验血缘记录ID，逗号分隔']) {
      assert.ok(!panel.includes(`t('${forbidden}')`),
        `组装台仍在渲染「${forbidden}」这类提示，等于让用户手填内部主键——真机上这些 ID 形如 mlot_09e71b33f57a41a204e793d9cc7bee4e，客户猜不出来`);
    }
    for (const id of ['baAddLotId', 'baBindProductId']) {
      const re = new RegExp(String.raw`id:\s*'${id}'`);
      assert.ok(re.test(panel), `${id} 必须由 gwSelect 渲染成候选下拉`);
      assert.ok(!new RegExp(String.raw`<input[^>]*id="${id}"`).test(panel), `${id} 不得再是自由文本输入框`);
    }
    assert.ok(/id="baBindLabIds" multiple/.test(panel),
      'baBindLabIds 必须是可多选的候选列表，而不是逗号分隔的 ID 输入框');
  });

  // ── ⑧ 候选为空与读取失败必须分开提示（J42 教训）─────────────────────────────
  check('空候选与读取失败分开提示', () => {
    assert.ok(/_candidatesError/.test(panel), '必须记录候选读取失败的原因，不能把失败当成空列表');
    assert.ok(/_candidates \? emptyHint : \(_candidatesError/.test(panel)
      || /_candidates\s*\?\s*emptyHint\s*:\s*\(_candidatesError/.test(panel),
      '空态文案必须按"读到了但没有" / "根本没读到"分流（J42：静默空列表让缺陷藏了很久）');
    assert.ok(/交接模板 02《原料采购批次台账》/.test(panel),
      '没有原料批候选时必须告诉用户去哪补，而不是只给一个空下拉');
  });
}
