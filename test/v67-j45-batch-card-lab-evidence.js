'use strict';
/*
 * V6.7 J45：批次卡上展示的「化验血缘」，必须每一条都能通过确认门。
 *
 * 缺陷原状（2026-09-18 装机实测，J43/J44 修通之后立刻显形）：
 *   `batchLineageService.card()` 的 lab_evidence 是无条件 `WHERE batch_id=?`，
 *   于是受控事实导入（模板 02/05/06）写在批次上的**批次级血缘行**
 *   （entity_type='production_batch'、field_code 为空）也被当成化验血缘摆进卡片；
 *   组装台确认时把卡上这些 id 原样回传，而 `confirm()` 要求每条都能证明
 *   「字段属于本批次工艺」⇒ 必然抛「化验血缘字段无法证明属于目标批次工艺」。
 *   真机症状：必要事实全齐、确认按钮亮着，一点就是这句话，而界面上没有任何办法解除它
 *   ——那几条不是用户绑的，是导入写的。**确认生产批次因此恒失败。**
 *
 * 门守的是能力：**卡上列出的每条化验血缘都必须真能被确认门受理；被排除的必须确实会被拒。**
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
let passed = 0;
const TOTAL = 4;

app.whenReady().then(main).then(() => {
  console.log(`v67-j45-batch-card-lab-evidence: ${passed}/${TOTAL} passed`);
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v67-j45-'));
  app.setPath('userData', dir);
  const database = require(path.join(root, 'dist', 'main', 'database'));
  database.initDatabase(path.join(dir, 'j45.db'));
  const db = database.getDatabase();
  const { batchLineageService } = require(path.join(root, 'dist', 'services', 'batch-lineage-service'));
  const { batchAssemblyService } = require(path.join(root, 'dist', 'services', 'batch-assembly-service'));

  const PC = 'J45-PC';
  const OTHER_PC = 'J45-OTHER';
  const registerProcess = (code) => db.prepare('INSERT INTO process_defs (process_code,process_name,industry) VALUES (?,?,?)')
    .run(code, `J45 fixture ${code}`, 'test');
  registerProcess(PC);
  registerProcess(OTHER_PC);
  const BATCH = 'j45-batch';
  let seq = 0;
  const now = () => new Date(Date.UTC(2026, 5, 1) + (seq++) * 1000).toISOString();

  db.prepare(`INSERT INTO production_batches (id,process_code,batch_type,batch_no,start_time,end_time,status,created_at,updated_at)
    VALUES (?,?,'production',?,?,?,'draft',?,?)`)
    .run(BATCH, PC, 'J45-B-1', '2026-06-01T00:00:00', '2026-06-05T23:00:00', now(), now());
  db.prepare(`INSERT INTO batch_process_windows (id,batch_id,process_code,window_start,window_end,window_type,created_at)
    VALUES (?,?,?,?,?,'steady',?)`).run('j45-win', BATCH, PC, '2026-06-01T00:00:00', '2026-06-05T23:00:00', now());
  db.prepare('INSERT INTO field_dictionary (field_code,field_name,process_code,unit) VALUES (?,?,?,?)')
    .run('j45_field', 'J45 温度', PC, '℃');
  db.prepare('INSERT INTO field_dictionary (field_code,field_name,process_code,unit) VALUES (?,?,?,?)')
    .run('j45_other', 'J45 他艺字段', OTHER_PC, '℃');

  const seedLineage = (id, fieldCode, entityType, entityId) => db.prepare(
    `INSERT INTO data_lineage_records (id,entity_type,entity_id,field_code,value_kind,acquisition_source,
       verification_status,quality_grade,timestamp,batch_id,created_at)
     VALUES (?,?,?,?,'OBSERVED','INTERNAL','VERIFIED','B',?,?,?)`)
    .run(id, entityType, entityId, fieldCode, '2026-06-02T08:00:00', BATCH, now());

  // 一条真化验血缘；三条会被确认门拒的：批次级受控事实（field_code 空）、跨工艺字段、
  // 挂在别的生产批次实体上。
  seedLineage('lab-ok', 'j45_field', 'historian_sample', 's-1');
  seedLineage('fact-batch', null, 'production_batch', BATCH);
  seedLineage('lab-cross', 'j45_other', 'historian_sample', 's-2');
  seedLineage('fact-other-batch', 'j45_field', 'production_batch', 'someone-else');

  const card = batchLineageService.card(BATCH);
  const labIds = card.lab_evidence.map(row => row.id).sort();

  check('批次卡只把真正的逐值化验血缘算作化验血缘', () => {
    assert.deepStrictEqual(labIds, ['lab-ok'],
      `批次卡的 lab_evidence 应当只有 lab-ok，实际 ${JSON.stringify(labIds)}` +
      '——受控事实导入写的批次级血缘不是化验血缘，混进来会让确认恒失败');
  });

  check('被排除的批次级血缘如实计数，不静默丢弃', () => {
    assert.strictEqual(card.controlled_fact_lineage_count, 3,
      `挂在本批次、但不参与确认的血缘应当是 3 条，实际 ${card.controlled_fact_lineage_count}`);
  });

  // 能力判据：卡上列的每一条，真调确认门的受理逻辑都必须过。
  check('卡上列出的化验血缘逐条真调都被受理', () => {
    const fresh = () => db.prepare('SELECT updated_at FROM production_batches WHERE id=?').get(BATCH).updated_at;
    batchAssemblyService.updateDraft({
      batchId: BATCH, expectedUpdatedAt: fresh(), patch: { labLineageIds: labIds },
    }, 'J45 测试管理员');
  });

  // 反向判据：排除条件必须有依据——被排除的每一条真调都要被指名拒绝。
  check('被排除的血缘逐条真调都被指名拒绝', () => {
    const fresh = () => db.prepare('SELECT updated_at FROM production_batches WHERE id=?').get(BATCH).updated_at;
    const expected = {
      'fact-batch': 'BATCH_ASSEMBLY_CROSS_PROCESS',
      'lab-cross': 'BATCH_ASSEMBLY_CROSS_PROCESS',
      'fact-other-batch': 'BATCH_ASSEMBLY_LAB_ALREADY_BOUND',
    };
    for (const [id, code] of Object.entries(expected)) {
      let actual = null;
      try {
        batchAssemblyService.updateDraft({
          batchId: BATCH, expectedUpdatedAt: fresh(), patch: { labLineageIds: [id] },
        }, 'J45 测试管理员');
      } catch (e) { actual = e && e.errorCode; }
      assert.strictEqual(actual, code,
        `${id} 被批次卡排除了，但真调时并没有被拒成 ${code}（实际 ${actual}）——排除条件失去依据`);
    }
  });
}
