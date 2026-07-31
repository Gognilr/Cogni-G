'use strict';

/* V6.1 R5 · 批次纠错与交付语义专项（TC61-BLIFE-001～007）。
 *
 * 被测缺陷（本轮读源码实测确认）：`batchLineageService.confirm()` 把批次置为
 * confirmed 并写 locked_at 之后，**全仓没有任何回退路径**——没有作废、没有更正、
 * 没有取代。现场一旦确认错了批次（时间窗划错、绑错化验、原料批次接反），
 * 唯一"办法"就是直接改库或建一个批号相近的新批次：前者破坏审计，
 * 后者让两个批次都声称代表同一段生产。
 *
 * 本轮裁定的规则由本专项钉死：
 *   - 已确认批次不可原地改、不可硬删；
 *   - void 仅在**无下游消费**时可用，有消费必须点名拒绝；
 *   - supersede 建后继指向前身，**历史证据不迁移**（历史保持为真）；
 *   - 交付报告是快照，字符串 ID，内容哈希自洽，重新生成得到新 ID 且旧报告保留。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v61-r5-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'r5.db'));
    const db = database.getDatabase();
    const svc = require(path.join(root, 'dist', 'services', 'batch-lifecycle-service'));
    const mig = require(path.join(root, 'dist', 'main', 'db-migrations'));

    const now = new Date().toISOString();
    db.prepare("INSERT INTO process_defs(process_code,process_name) VALUES ('R5-PC','R5 工艺')").run();
    db.prepare("INSERT INTO process_defs(process_code,process_name) VALUES ('R5-OTHER','R5 另一工艺')").run();
    const mkBatch = (id, no, pc = 'R5-PC', status = 'confirmed') => {
      db.prepare(`INSERT INTO production_batches (id,batch_no,process_code,batch_type,status,created_at,updated_at)
        VALUES (?,?,?,'process',?,?,?)`).run(id, no, pc, status, now, now);
      return id;
    };

    // ── TC61-BLIFE-001：v69 迁移产物与反向可执行 ──────────────────────────────
    {
      const head = db.pragma('user_version', { simple: true });
      assert.ok(head >= 69, `001: 迁移 head 必须 ≥ v69（实际 ${head}）`);
      const cols = db.prepare('PRAGMA table_info(production_batches)').all().map(c => c.name);
      for (const c of ['voided_at', 'voided_by', 'void_reason', 'superseded_by_batch_id']) {
        assert.ok(cols.includes(c), `001: production_batches 必须有 ${c}`);
      }
      assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='batch_delivery_reports'").get(),
        '001: 必须建出批次交付报告表');
      assert.ok(typeof mig.V69_REVERSE_SQL === 'string' && mig.V69_REVERSE_SQL.includes('batch_delivery_reports'),
        '001: 必须导出 V69_REVERSE_SQL');
      // 反向脚本必须先摘索引再摘列——顺序反了 SQLite 直接拒绝。
      const idxPos = mig.V69_REVERSE_SQL.indexOf('DROP INDEX');
      const colPos = mig.V69_REVERSE_SQL.indexOf('DROP COLUMN');
      assert.ok(idxPos >= 0 && colPos > idxPos, '001: 反向脚本必须先摘索引再摘列');
      console.log('TC61-BLIFE-001 通过：v69 四列 + 报告表在位，反向脚本顺序正确');
    }

    // ── TC61-BLIFE-002：无消费的批次可作废，原因与操作者强制留痕 ──────────────
    {
      const b = mkBatch('R5-B1', 'R5-001');
      assert.throws(() => svc.voidBatch(db, { batchId: b, reason: '  ', operatorName: 'R5测试' }),
        /原因/, '002: 作废必须填原因');
      assert.throws(() => svc.voidBatch(db, { batchId: b, reason: '时间窗划错', operatorName: '' }),
        /身份/, '002: 作废必须带操作者身份');
      const r = svc.voidBatch(db, { batchId: b, reason: '时间窗划错，本批次不代表任何真实生产', operatorName: 'R5测试' });
      assert.strictEqual(r.status, 'voided');
      const row = db.prepare('SELECT status,voided_at,voided_by,void_reason FROM production_batches WHERE id=?').get(b);
      assert.strictEqual(row.status, 'voided');
      assert.ok(row.voided_at && row.voided_by === 'R5测试' && /时间窗划错/.test(row.void_reason),
        '002: 作废三要素必须同时落库');
      const audit = db.prepare("SELECT detail_json FROM audit_logs WHERE action_code='PRODUCTION_BATCH_VOIDED'").all();
      assert.strictEqual(audit.length, 1, '002: 作废必须留痕');
      assert.match(JSON.parse(audit[0].detail_json).reason, /时间窗划错/, '002: 审计必须记录原因');
      assert.throws(() => svc.voidBatch(db, { batchId: b, reason: '再来一次', operatorName: 'R5测试' }),
        /已作废/, '002: 重复作废必须被拒');
      console.log('TC61-BLIFE-002 通过：无消费批次可作废，原因/操作者/审计齐备且幂等拒绝');
    }

    // ── TC61-BLIFE-003：有下游消费的批次禁止作废，且点名消费方 ────────────────
    {
      const b = mkBatch('R5-B2', 'R5-002');
      const t = db.prepare(`INSERT INTO analysis_tasks
        (task_code,task_name,task_type,task_source,confidentiality_level,task_status,target_summary,creator_name,created_at,updated_at,production_batch_id)
        VALUES ('R5-T1','R5 任务','current_optimization','manual_create','normal','draft','R5 目标','R5测试',?,?,?)`)
        .run(now, now, b);
      assert.ok(t.lastInsertRowid > 0);
      let thrown = null;
      try { svc.voidBatch(db, { batchId: b, reason: '想删', operatorName: 'R5测试' }); } catch (e) { thrown = e; }
      assert.ok(thrown, '003: 有下游消费必须拒绝作废');
      assert.strictEqual(thrown.code, 'BATCH_HAS_CONSUMERS', `003: 错误码必须精确（实际 ${thrown.code}）`);
      assert.match(thrown.message, /分析任务 1 条/,
        '003: 必须点名消费方与条数——否则操作者只能猜为什么按钮不灵');
      assert.match(thrown.message, /取代/, '003: 必须指出正确路径是"取代"');
      assert.deepStrictEqual(thrown.consumers.map(c => c.table), ['analysis_tasks'], '003: 消费方清单必须结构化可用');
      const row = db.prepare('SELECT status FROM production_batches WHERE id=?').get(b);
      assert.strictEqual(row.status, 'confirmed', '003: 拒绝后状态必须原样不动');
      console.log('TC61-BLIFE-003 通过：有消费即拒绝作废并点名消费方');
    }

    // ── TC61-BLIFE-004：取代——建后继指向前身，历史证据不迁移 ──────────────────
    {
      const oldB = 'R5-B2'; // 已有一条任务消费
      const newB = mkBatch('R5-B3', 'R5-003');
      assert.throws(() => svc.supersedeBatch(db, { batchId: oldB, successorBatchId: oldB, reason: 'x', operatorName: 'R5测试' }),
        /不能取代自己/, '004: 自我取代必须被拒');
      const other = mkBatch('R5-BX', 'R5-0X', 'R5-OTHER');
      assert.throws(() => svc.supersedeBatch(db, { batchId: oldB, successorBatchId: other, reason: 'x', operatorName: 'R5测试' }),
        /工艺/, '004: 跨工艺取代必须被拒（会把两段不同的生产混为一谈）');

      const r = svc.supersedeBatch(db, {
        batchId: oldB, successorBatchId: newB,
        reason: '原批次化验绑错，已重建更正批次', operatorName: 'R5测试',
      });
      assert.strictEqual(r.status, 'superseded');
      const row = db.prepare('SELECT status,superseded_by_batch_id FROM production_batches WHERE id=?').get(oldB);
      assert.strictEqual(row.status, 'superseded');
      assert.strictEqual(row.superseded_by_batch_id, newB, '004: 必须记录后继批次');
      // 关键：历史证据仍指向原批次，不迁移。
      const task = db.prepare("SELECT production_batch_id FROM analysis_tasks WHERE task_code='R5-T1'").get();
      assert.strictEqual(task.production_batch_id, oldB,
        '004: 历史任务当时用的就是原批次数据，改指到后继批次等于篡改已发生的分析前提');
      const audit = db.prepare("SELECT detail_json FROM audit_logs WHERE action_code='PRODUCTION_BATCH_SUPERSEDED'").all();
      assert.strictEqual(audit.length, 1, '004: 取代必须留痕');
      assert.strictEqual(JSON.parse(audit[0].detail_json).successor_batch_id, newB);
      assert.throws(() => svc.supersedeBatch(db, { batchId: oldB, successorBatchId: newB, reason: 'x', operatorName: 'R5测试' }),
        /只能被取代一次/, '004: 重复取代必须被拒');
      console.log('TC61-BLIFE-004 通过：取代建立后继关系，历史证据保持指向原批次');
    }

    // ── TC61-BLIFE-005：取代关系不得成环、不得指向不可用后继 ──────────────────
    {
      const a = mkBatch('R5-C1', 'R5-C001');
      const b = mkBatch('R5-C2', 'R5-C002');
      svc.supersedeBatch(db, { batchId: a, successorBatchId: b, reason: 'a→b', operatorName: 'R5测试' });
      // 正常状态下闭环会先被"后继不可用"拦下（a 已是 superseded）——
      // 这是更早的一道门，结果同样是拒绝，不必强求命中环检测。
      let thrown = null;
      try { svc.supersedeBatch(db, { batchId: b, successorBatchId: a, reason: 'b→a', operatorName: 'R5测试' }); }
      catch (e) { thrown = e; }
      assert.ok(thrown, '005: 闭环取代必须被拒');
      assert.ok(['SUPERSEDE_CYCLE', 'SUCCESSOR_NOT_USABLE'].includes(thrown.code),
        `005: 必须以明确原因拒绝（实际 ${thrown.code}）`);
      assert.strictEqual(db.prepare('SELECT superseded_by_batch_id x FROM production_batches WHERE id=?').get(b).x, null,
        '005: 被拒后不得留下任何取代关系');

      // 环检测本身只在**库被手改过**的不一致态下才轮得到（superseded_by 已设而 status 未改）。
      // 这种行在历史库/人工修数据里真实存在，不能因为"正常流程走不到"就不设防。
      const d1 = mkBatch('R5-D1', 'R5-D001');
      const d2 = mkBatch('R5-D2', 'R5-D002');
      db.prepare('UPDATE production_batches SET superseded_by_batch_id=? WHERE id=?').run(d1, d2); // 手改：d2→d1 但状态仍 confirmed
      let cyc = null;
      try { svc.supersedeBatch(db, { batchId: d1, successorBatchId: d2, reason: 'd1→d2 闭环', operatorName: 'R5测试' }); }
      catch (e) { cyc = e; }
      assert.ok(cyc && cyc.code === 'SUPERSEDE_CYCLE',
        `005: 不一致态下的闭环必须由环检测拦下（实际 ${cyc && cyc.code}）`);
      const voided = mkBatch('R5-C3', 'R5-C003');
      svc.voidBatch(db, { batchId: voided, reason: '作废', operatorName: 'R5测试' });
      const c4 = mkBatch('R5-C4', 'R5-C004');
      assert.throws(() => svc.supersedeBatch(db, { batchId: c4, successorBatchId: voided, reason: 'x', operatorName: 'R5测试' }),
        /不能作为取代目标/, '005: 后继不得是已作废批次（会形成悬空引用）');
      assert.throws(() => svc.voidBatch(db, { batchId: a, reason: 'x', operatorName: 'R5测试' }),
        /已被后继批次取代/, '005: 已被取代的批次不得再作废');
      console.log('TC61-BLIFE-005 通过：环、悬空后继与作废/取代互斥全部拦下');
    }

    // ── TC61-BLIFE-006：交付报告——字符串 ID、内容哈希自洽、生命周期如实写入 ───
    let rpt1;
    {
      rpt1 = svc.generateBatchDeliveryReport(db, { batchId: 'R5-B2', operatorName: 'R5测试' });
      assert.match(rpt1.reportId, /^RPT-R5-002-[0-9a-f]{12}$/,
        `006: 报告 ID 必须是带批号的字符串（实际 ${rpt1.reportId}）——自增整数在跨系统交付时无法自证属于哪个批次`);
      assert.match(rpt1.reportSha256, /^[0-9a-f]{64}$/, '006: 必须有内容哈希');
      assert.strictEqual(svc.verifyBatchDeliveryReport(db, rpt1.reportId), true, '006: 报告必须与其哈希自洽');
      assert.match(String(rpt1.content.lifecycle_note), /已被 R5-B3 取代/,
        '006: 一份交付物必须自己说清楚"这批数据现在还算不算数"');
      assert.ok(Array.isArray(rpt1.content.tasks) && rpt1.content.tasks.length === 1, '006: 报告必须含关联任务事实');
      const back = svc.getBatchDeliveryReport(db, rpt1.reportId);
      assert.strictEqual(back.reportSha256, rpt1.reportSha256, '006: 凭报告 ID 必须能取回原件');
      const audit = db.prepare("SELECT COUNT(*) c FROM audit_logs WHERE action_code='BATCH_DELIVERY_REPORT_GENERATED'").get().c;
      assert.strictEqual(audit, 1, '006: 报告生成必须留痕');
      console.log('TC61-BLIFE-006 通过：报告字符串 ID、哈希自洽、生命周期如实、可追溯');
    }

    // ── TC61-BLIFE-007：报告是快照——批次再变化不改旧报告，重生成得新 ID ───────
    {
      // 让批次事实发生变化（新增一个过程窗），再生成一次报告。
      db.prepare(`INSERT INTO batch_process_windows
        (id,batch_id,process_code,window_start,window_end,window_type,confidence,alignment_method,created_at)
        VALUES ('R5-W1','R5-B2','R5-PC',?,?,'steady',0.9,'manual',?)`).run(now, now, now);
      const rpt2 = svc.generateBatchDeliveryReport(db, { batchId: 'R5-B2', operatorName: 'R5测试' });
      assert.notStrictEqual(rpt2.reportId, rpt1.reportId, '007: 内容变化必须得到新的报告 ID');
      const old = svc.getBatchDeliveryReport(db, rpt1.reportId);
      assert.ok(old, '007: 旧报告必须原样保留——"三月十号交出去的那份写了什么"永远要查得到');
      assert.strictEqual(old.reportSha256, rpt1.reportSha256, '007: 旧报告内容不得被新报告改写');
      assert.deepStrictEqual(old.content.windows, [], '007: 旧报告必须保持生成当时的事实（当时无过程窗）');
      assert.strictEqual(rpt2.content.windows.length, 1, '007: 新报告必须反映当前事实');
      assert.strictEqual(svc.verifyBatchDeliveryReport(db, rpt1.reportId), true, '007: 旧报告仍须自洽');
      console.log('TC61-BLIFE-007 通过：报告为快照，旧件保留、新件独立、两份都自洽');
    }

    console.log('\nV6.1 R5 专项全部通过（TC61-BLIFE-001～007）');
    process.exitCode = 0;
  } catch (err) {
    console.error('V6.1 R5 专项失败:', err && err.stack ? err.stack : err);
    process.exitCode = 1;
  } finally {
    try { if (database) database.closeDatabase(); } catch { /* 忽略 */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略 */ }
    app.exit(process.exitCode);
  }
});
