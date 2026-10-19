'use strict';
/**
 * V6.7 J47：无量纲字段（RON、十六烷指数、剂油比、回炼比…）必须能进权威证据快照。
 *
 * 缺陷原状（2026-09-18 装机实测，批次确认通了之后立刻显形）：
 *   C1 的血缘受理条件写成「两侧单位都必须非空且相等」：
 *     `if (!candidate.unit || !lineageUnit || candidate.unit !== lineageUnit) return false;`
 *   工业字段里「没有单位」是一个**确定的口径**（无量纲），不是"证不出来"。
 *   于是首客 FCC 的 4 个无量纲字段永远取不到有效血缘 ⇒
 *   「由已确认批次建任务」100% 失败，整条「批次 → 任务 → 预测」链断在这里。
 *
 *   连带第二处：失败原因是用 `sameField.some(...)` 把**所有可能成立的原因**一起报出来，
 *   真机报的是 `C1_LINEAGE_BATCH_MISMATCH` / `C1_LINEAGE_UNVERIFIED`
 *   （上游回执行本来就不带批次、也没人逐条核验过，这两条确实成立），
 *   但都不是真因——照着那两条修永远修不好。
 *
 * 门守的是能力，三条都真调服务、不看字符串：
 *   ① 无量纲字段的已确认批次**能建出任务并冻结权威快照**；
 *   ② 单位口径真不一致（℃ 对无量纲）**仍然必须被拒**——修法不是放宽校验；
 *   ③ 阻断原因必须指向**真因**（差单位就报单位），不得报成顺带成立的那几条。
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const failed = [];
const passed = [];
function check(name, fn) {
  try { fn(); passed.push(name); }
  catch (e) { failed.push(`${name}：${e && e.message}`); }
}

const PROCESS = 'needle_coke';
const WIN_START = '2026-07-01T00:00:00';
const WIN_END = '2026-07-01T06:00:00';

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v67-j47-'));
  app.setPath('userData', dir);
  const database = require(path.join(root, 'dist', 'main', 'database'));
  database.initDatabase(path.join(dir, 'j47.db'));
  const db = database.getDatabase();

  const { batchAssemblyService } = require(path.join(root, 'dist', 'services', 'batch-assembly-service'));
  const { productionBatchTaskService } = require(path.join(root, 'dist', 'services', 'production-batch-task-service'));
  const { governanceService } = require(path.join(root, 'dist', 'services', 'governance-service'));

  db.prepare(`INSERT INTO users (id, username, display_name, password_hash, role, is_active)
              VALUES (947, 'j47_admin', 'J47 管理员', 'x', 'admin', 1)`).run();

  /**
   * 造一条完整可达链：回执 + 样本 + 批次 + 过程窗 + 原料批 + 质量评估 + 血缘。
   * `unit` 传 null/'' 即无量纲；传 '℃' 即有量纲。`lineageUnit` 单独给，用来制造口径不一致。
   */
  function seedChain(tag, fieldCode, unit, lineageUnit, value) {
    const batchId = `j47-batch-${tag}`;
    const winId = `j47-win-${tag}`;
    const lotId = `j47-lot-${tag}`;
    db.prepare(`INSERT OR REPLACE INTO field_dictionary (field_code, field_name, process_code, unit, field_category)
                VALUES (?,?,?,?,?)`).run(fieldCode, `J47 ${tag}`, PROCESS, unit, 'process');
    const fileName = `j47-${tag}.xlsx`;
    const fileSha = crypto.createHash('sha256').update(fileName).digest('hex');
    const importBatchId = Number(db.prepare(
      `INSERT INTO historian_import_batches (file_name, file_sha256, row_count, status, process_code)
       VALUES (?,?,1,'imported',?)`).run(fileName, fileSha, PROCESS).lastInsertRowid);
    require('./helpers/canonical-historian-fixture')(db, {
      batchId: importBatchId, processCode: PROCESS, fieldCode,
      readings: [{ sampledAt: WIN_START.slice(0, 19), value }],
    });
    db.prepare(`INSERT INTO production_batches (id, process_code, batch_type, batch_no, start_time, end_time, status, created_at, updated_at)
                VALUES (?,?,?,?,?,?,'draft',?,?)`)
      .run(batchId, PROCESS, 'production', `J47-BN-${tag}`, WIN_START, WIN_END, WIN_START, WIN_START);
    db.prepare(`INSERT INTO batch_process_windows (id, batch_id, process_code, window_start, window_end, window_type, confidence, alignment_method, created_at)
                VALUES (?,?,?,?,?,'steady',0.9,'manual',?)`)
      .run(winId, batchId, PROCESS, WIN_START, WIN_END, WIN_START);
    db.prepare('INSERT INTO material_lots (id, material_code, material_name, created_at) VALUES (?,?,?,?)')
      .run(lotId, lotId, `J47 原料 ${tag}`, WIN_START);
    db.prepare(`INSERT INTO batch_material_links (batch_id, material_lot_id, relation_type, created_at)
                VALUES (?,?,'feed',?)`).run(batchId, lotId, WIN_START);
    db.prepare(`INSERT INTO data_quality_assessments (id, entity_type, entity_id, batch_id, grade, gate_status, assessed_at)
                VALUES (?,?,?,?,'A','PASS',?)`).run(`assess-${batchId}`, 'batch', batchId, batchId, WIN_START);
    db.prepare(`INSERT INTO data_lineage_records
        (id, entity_type, entity_id, field_code, value_kind, acquisition_source, verification_status,
         quality_grade, quality_code, current_value_json, original_value_json, unit, timestamp,
         batch_id, import_batch_id, source_system, source_file_sha256, source_locator,
         source_declared_by, source_declared_at, created_at)
        VALUES (?,?,?,?,'OBSERVED','FILE','VERIFIED','A','GOOD',?,?,?,?,?,?,'historian',?,?,?,?,?)`)
      .run(`j47-lin-${tag}`, 'import_batch', String(importBatchId), fieldCode,
        JSON.stringify(value), JSON.stringify(value), lineageUnit, WIN_START,
        batchId, importBatchId, fileSha, `${fileName}!A1`, 'J47 管理员', WIN_START, WIN_START);
    batchAssemblyService.confirmBatch({
      batchId, processWindowId: winId, materialLotIds: [lotId],
      labLineageIds: [], productBatchId: null, confidence: 0.9, note: 'J47',
    }, 'J47 管理员');
    governanceService.grantAccess(
      { userId: 947, name: 'J47 管理员', role: 'admin' }, 947, 'PROCESS_ENGINEER',
      {
        action: 'EXECUTE', resource_type: 'PRODUCTION_BATCH', resource_id: batchId,
        scope: governanceService.resolveResourceScope('PRODUCTION_BATCH', batchId),
      },
    );
    let created = null; let error = null;
    try {
      created = productionBatchTaskService.create({
        batch_id: batchId, creator_name: 'J47 管理员', creator_user_id: 947, creator_role: 'admin',
        responsible_user_id: 947, executor_user_id: 947,
      });
    } catch (e) { error = e; }
    return { batchId, created, error };
  }

  // ── ① 无量纲字段：字典与血缘两侧都没有单位 ────────────────────────────────
  const dimensionless = seedChain('nodim', 'j47_ron', '', '', 92.4);
  check('无量纲字段能建出任务并冻结权威快照', () => {
    assert.strictEqual(dimensionless.error, null,
      `无量纲字段建任务不应失败：${dimensionless.error && dimensionless.error.message}` +
      '——「没有单位」是一个确定的口径（无量纲），不是"单位证不出来"');
    assert.ok(dimensionless.created && dimensionless.created.evidence_snapshot_id,
      '建任务必须同事务回报权威快照 id');
  });

  // ── ② / ③ 口径真不一致时仍然必须被拒，而且要报**真因** ────────────────────
  //
  // 制造方式：先让一条有量纲链正常建成任务（证明链本身是通的），再把它的派生血缘
  // 单位改成无量纲——这就是"任务事实带 kg、血缘无量纲"的真实形态；随后直接调
  // `collectAuthoritativeSnapshotFactsV2`（快照冻结真正用的那个函数）重算。
  // 同时再塞一条"不带批次、未核验"的同字段血缘并挂到该任务上，用来验证原因码
  // 不会被这类顺带成立的问题带偏。
  const gate = require(path.join(root, 'dist', 'services', 'production-evidence-gate-service'));
  const mismatch = seedChain('mismatch', 'j47_kg', 'kg', 'kg', 3.5);
  check('有量纲链本身是通的（否则下面两条都是恒真）', () => {
    assert.strictEqual(mismatch.error, null,
      `基准链应当建得出来：${mismatch.error && mismatch.error.message}`);
  });
  const taskId = (mismatch.created && mismatch.created.task_id) || null;
  // 把该字段**全部**血缘的单位抹成无量纲：任务事实仍是 kg，于是形成真实的口径不一致。
  const wiped = db.prepare("UPDATE data_lineage_records SET unit='' WHERE field_code='j47_kg'").run();
  assert.ok(wiped.changes > 0, '夹具前提：该字段必须有血缘可抹，否则下面两条是恒真断言');
  db.prepare(`INSERT INTO data_lineage_records
      (id, entity_type, entity_id, field_code, value_kind, acquisition_source, verification_status,
       quality_grade, current_value_json, unit, timestamp, batch_id, created_at)
      VALUES (?,?,?,?,'OBSERVED','INTERNAL','UNVERIFIED','B',?,?,?,NULL,?)`)
    .run('j47-lin-noise', 'historian_sample', 'noise-1', 'j47_kg',
      JSON.stringify(3.5), 'kg', WIN_START, WIN_START);
  db.prepare(`INSERT INTO data_usage_links (lineage_id, consumer_type, consumer_id, purpose, created_at)
      VALUES (?, 'task', ?, 'test_noise', ?)`).run('j47-lin-noise', String(taskId), WIN_START);
  // 证据窗必须与任务上冻结的那个逐位相等（服务不猜窗口），所以从库里读回来再传。
  const frozen = taskId
    ? db.prepare('SELECT evidence_window_start AS s, evidence_window_end AS e FROM analysis_tasks WHERE id=?').get(taskId)
    : null;
  const recomputed = (taskId && frozen) ? gate.collectAuthoritativeSnapshotFactsV2(db, {
    task_id: taskId, batch_id: mismatch.batchId,
    evidence_window: { start: frozen.s, end: frozen.e, timezone: 'UTC' },
  }) : { ok: false, reasons: [{ code: 'FIXTURE_BASELINE_CHAIN_FAILED' }] };
  const codes = (recomputed.reasons || []).map(r => r.code);
  if (process.env.J47_DEBUG) {
    console.log('DEBUG taskId', taskId, 'frozen', JSON.stringify(frozen),
      'reasons', JSON.stringify(recomputed.reasons));
  }
  check('单位口径不一致仍然被拒（修法不是放宽校验）', () => {
    assert.strictEqual(recomputed.ok, false,
      '任务事实带 kg、血缘无量纲时必须被拒，不得放行——无量纲是一个口径，不是万能匹配');
    assert.ok(codes.includes('C1_LINEAGE_UNIT_MISMATCH'),
      `拒绝原因必须是单位口径不一致，实际 ${JSON.stringify(codes)}`);
  });
  check('阻断原因指向真因，不报成顺带成立的批次/核验问题', () => {
    assert.ok(codes.includes('C1_LINEAGE_UNIT_MISMATCH'),
      `本条以"确实卡在单位"为前提，否则是恒真断言；实际 ${JSON.stringify(codes)}`);
    assert.ok(!codes.includes('C1_LINEAGE_BATCH_MISMATCH') && !codes.includes('C1_LINEAGE_UNVERIFIED'),
      `同字段那条"不带批次、未核验"的血缘确实存在，但它不是真因；实际报出 ${JSON.stringify(codes)}`);
  });

  if (failed.length) {
    console.error(failed.map(x => '  ✗ ' + x).join('\n'));
    throw new Error(`v67-j47-dimensionless-evidence: ${failed.length} 项失败`);
  }
  console.log(passed.map(x => '  ✓ ' + x).join('\n'));
  console.log(`v67-j47-dimensionless-evidence: ${passed.length}/${passed.length} passed`);
}

app.whenReady().then(main).then(() => app.quit()).catch(error => {
  console.error(error);
  app.exit(1);
});
