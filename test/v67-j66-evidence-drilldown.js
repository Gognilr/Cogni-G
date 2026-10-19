'use strict';
/**
 * TC67-J66-EVIDENCE-DRILLDOWN
 * —— 证据抽屉的**产品接入点**必须真能查到血缘，"从建议反查到原始导入行"才不算断。
 *
 * 缺陷背景（2026-09-19 阶段 7 C3 装机实测）：血缘表 2 410 行、六类实体
 * （`historian_sample` 2100 / `import_batch` 145 / `task_window_aggregate` 145 /
 * `production_batch` 12 / `batch_process_window` 4 / `material_lot` 4），
 * 而抽屉的两个接入点用的是 `task_field`（决策中心、经济中心按 `${taskId}::${field_code}` 下钻）
 * 与 `task_process_metric_value`（任务数据编辑器，传值表行 id）——**这两类各 0 行**。
 * 两侧实体集合**完全不相交** ⇒ 抽屉一律「暂无血缘记录」，
 * 而血缘机制、traceBack/traceForward、抽屉渲染其实全是活的。
 *
 * ⚠ 顺带纠正一个取证陷阱：`EvidenceDrawer.buildEvidenceModel` 是
 *   `(rows, traceBack, traceForward)` **三位置参数**的纯函数。传对象进去
 *   `rows.length` 恒 undefined ⇒ 恒返回 `{empty:true}`——2026-09-18 的 T9 与
 *   C3 第一版都是这么得出"未达成"的，结论碰巧没错、证据全是恒真的。
 *
 * 判据守**能力**：不断言"解析函数存在"，而是拿**真登记出来的血缘**
 * 走产品自己的下钻键查一遍，并配一条"查不到的键必须回空"的反向对照——
 * 解析器绝不能退化成"查全部"，那比显示"暂无"危险得多。
 *
 * 用法：npx electron --no-sandbox test/v67-j66-evidence-drilldown.js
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
const BATCH_ID = 'j66-batch-001';
const WIN_ID = 'j66-win-001';
const LOT_ID = 'j66-lot-001';
const WIN_START = '2026-07-02T00:00:00';
const WIN_END = '2026-07-02T06:00:00';
const FIELD = 'j66_reactor_temp';
const UNIT = '℃';
const SAMPLES = [
  ['2026-07-02T00:30:00', 100],
  ['2026-07-02T03:00:00', 102],
  ['2026-07-02T05:30:00', 107],
];

app.whenReady().then(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v67-j66-'));
  try {
    app.setPath('userData', dir);
    const database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'j66.db'));
    const db = database.getDatabase();

    const { batchAssemblyService } = require(path.join(root, 'dist', 'services', 'batch-assembly-service'));
    const { productionBatchTaskService } = require(path.join(root, 'dist', 'services', 'production-batch-task-service'));
    const { governanceService } = require(path.join(root, 'dist', 'services', 'governance-service'));
    const { recordAggregateFileLineage } = require(path.join(root, 'dist', 'services', 'import-receipt-service'));
    const provenance = require(path.join(root, 'dist', 'services', 'data-provenance-service'));

    // ── 夹具：回执 + 样本 + 批次 + 过程窗 → 确认 → 建任务（走真实服务，不直插血缘）──
    db.prepare(`INSERT OR REPLACE INTO field_dictionary (field_code, field_name, process_code, unit, field_category)
                VALUES (?,?,?,?,?)`).run(FIELD, 'J66 反应温度', PROCESS, UNIT, 'process');
    const j66FileSha = crypto.createHash('sha256').update('j66.xlsx').digest('hex');
    const importBatchId = Number(db.prepare(
      `INSERT INTO historian_import_batches (file_name, file_sha256, row_count, status, process_code)
       VALUES ('j66.xlsx', ?, 3, 'imported', ?)`)
      .run(j66FileSha, PROCESS).lastInsertRowid);
    require('./helpers/canonical-historian-fixture')(db, {
      batchId: importBatchId, processCode: PROCESS, fieldCode: FIELD,
      readings: SAMPLES.map(([sampledAt, value]) => ({ sampledAt: sampledAt.slice(0, 19), value })),
    });
    recordAggregateFileLineage({
      batchId: importBatchId, fileName: 'j66.xlsx', fileSha256: j66FileSha,
      sourceSystem: 'DCS_FILE_EXPORT', declaredBy: 'J66 管理员', declaredAt: WIN_START,
      qualityCode: 'GOOD', qualityGrade: 'A',
      fields: [{ fieldCode: FIELD, tag: 'TI-1001', firstTimestamp: SAMPLES[0][0] }],
    }, db);

    db.prepare(`INSERT INTO production_batches (id, process_code, batch_type, batch_no, start_time, end_time, status, created_at, updated_at)
                VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(BATCH_ID, PROCESS, 'production', 'J66-BN-001', WIN_START, WIN_END, 'draft', WIN_START, WIN_START);
    db.prepare(`INSERT INTO batch_process_windows (id, batch_id, process_code, window_start, window_end, window_type, confidence, alignment_method, created_at)
                VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(WIN_ID, BATCH_ID, PROCESS, WIN_START, WIN_END, 'steady', 0.9, 'manual', WIN_START);
    db.prepare('INSERT INTO material_lots (id, material_code, material_name, created_at) VALUES (?,?,?,?)')
      .run(LOT_ID, LOT_ID, 'J66 原料', WIN_START);
    db.prepare(`INSERT INTO batch_material_links (batch_id, material_lot_id, relation_type, created_at)
                VALUES (?,?,?,?)`).run(BATCH_ID, LOT_ID, 'feed', WIN_START);
    db.prepare(`INSERT INTO data_quality_assessments (id, entity_type, entity_id, batch_id, grade, gate_status, assessed_at)
                VALUES (?,?,?,?,?,?,?)`)
      .run(`assess-${BATCH_ID}`, 'batch', BATCH_ID, BATCH_ID, 'A', 'PASS', WIN_START);
    batchAssemblyService.confirmBatch({
      batchId: BATCH_ID, processWindowId: WIN_ID, materialLotIds: [LOT_ID],
      labLineageIds: [], productBatchId: null, confidence: 0.9, note: 'J66',
    }, 'J66 管理员');

    db.prepare(`INSERT INTO users (id, username, display_name, password_hash, role, is_active)
                VALUES (966, 'j66_admin', 'J66 管理员', 'x', 'admin', 1)`).run();
    governanceService.grantAccess(
      { userId: 966, name: 'J66 管理员', role: 'admin' }, 966, 'PROCESS_ENGINEER',
      { action: 'EXECUTE', resource_type: 'PRODUCTION_BATCH', resource_id: BATCH_ID,
        scope: governanceService.resolveResourceScope('PRODUCTION_BATCH', BATCH_ID) },
    );
    const created = productionBatchTaskService.create({
      batch_id: BATCH_ID, creator_name: 'J66 管理员', creator_user_id: 966, creator_role: 'admin',
      responsible_user_id: 966, executor_user_id: 966,
    });
    const taskId = created.task_id;

    // ── 前置：确认两侧的**实际形状**就是缺陷描述的那样 ──────────────────────
    const aggRows = db.prepare(
      "SELECT entity_id FROM data_lineage_records WHERE entity_type='task_window_aggregate' AND field_code=?",
    ).all(FIELD);
    check('前置：窗统计血缘确实以 task_window_aggregate 登记（候选集非空，否则全段恒真）', () => {
      assert.ok(aggRows.length > 0, '没有派生血缘，下面的下钻判据什么都证明不了');
      assert.ok(aggRows.every(r => String(r.entity_id).startsWith(`${taskId}:`)),
        `实体键应形如 "<taskId>:<source_kind>:<field_code>"，实际 ${JSON.stringify(aggRows)}`);
    });
    check('前置：产品下钻用的两个实体类型在血缘表里确实一行都没有（这就是 J66 的起点）', () => {
      for (const t of ['task_field', 'task_process_metric_value']) {
        const n = db.prepare('SELECT COUNT(*) AS n FROM data_lineage_records WHERE entity_type=?').get(t).n;
        assert.strictEqual(n, 0, `${t} 居然有 ${n} 行——缺陷前提变了，本门要重新设计`);
      }
    });

    // ── ① 主判据：决策中心的下钻键必须查得到血缘 ────────────────────────────
    const byTaskField = provenance.listLineageByEntity('task_field', `${taskId}::${FIELD}`, db);
    check('① **主判据**：task_field 下钻（决策中心/经济中心）查得到血缘行', () => {
      assert.ok(byTaskField.length > 0,
        `task_field 下钻仍为空——"从建议反查到原始导入行"在建议那一端就断了`);
      assert.ok(byTaskField.every(r => r.fieldCode === FIELD),
        `查回来的行字段码必须与下钻的字段一致，实际 ${JSON.stringify(byTaskField.map(r => r.fieldCode))}`);
      assert.ok(byTaskField.every(r => String(r.entityId).startsWith(`${taskId}:`)),
        '查回来的行必须属于同一个任务');
    });

    // ── ② 主判据：任务数据编辑器的下钻键（值表行 id）同样查得到 ─────────────
    const metricRow = db.prepare('SELECT id FROM task_process_metric_values WHERE task_id=? AND field_code=?').get(taskId, FIELD);
    check('② 前置：任务值表里确有该字段的行（否则下面那条恒真）', () => {
      assert.ok(metricRow && metricRow.id > 0, '任务事实未落库');
    });
    const byMetricValue = provenance.listLineageByEntity('task_process_metric_value', String(metricRow.id), db);
    check('② **主判据**：task_process_metric_value 下钻（任务数据编辑器）查得到血缘行', () => {
      assert.ok(byMetricValue.length > 0, '值表行下钻仍为空');
      assert.ok(byMetricValue.every(r => r.fieldCode === FIELD));
    });

    // ── ③ 链路不断：查回来的行要能继续往上游走到原始导入行 ──────────────────
    // ⚠ 取 targetId 必须在 check 内：下钻为空时直接下标取 `.id` 会抛 TypeError，
    //   门照样退 1 但**说不出红在哪一条**——"断言抛了错"不等于"断言红在指定判据"。
    check('③ 链路不断：从下钻结果 traceBack 能走到上游（roots 非空）', () => {
      assert.ok(byTaskField.length > 0, '下钻结果为空，本条无从谈起（真因见 ① 主判据）');
      const targetId = byTaskField[byTaskField.length - 1].id;
      const back = provenance.traceBack(targetId, { maxDepth: 8 }, db);
      assert.ok(back && Array.isArray(back.roots) && back.roots.length > 0,
        `traceBack 未走到任何源头：${JSON.stringify(back && { roots: (back.roots || []).length, ancestors: (back.ancestors || []).length })}`);
    });

    // ── ④ 反向对照：解析器绝不能退化成"查全部" ──────────────────────────────
    check('④ 反向对照：同任务但不存在的字段必须回空（不得把别的字段的血缘端出来）', () => {
      const bogus = provenance.listLineageByEntity('task_field', `${taskId}::j66_not_a_field`, db);
      assert.strictEqual(bogus.length, 0, `应回空，实际 ${bogus.length} 行——解析器退化成了"查全部"`);
    });
    check('④ 反向对照：不存在的任务必须回空', () => {
      const bogus = provenance.listLineageByEntity('task_field', `999999::${FIELD}`, db);
      assert.strictEqual(bogus.length, 0, `应回空，实际 ${bogus.length} 行`);
    });
    check('④ 反向对照：畸形下钻键必须回空而不是抛错（抽屉要显示「暂无」，不是崩）', () => {
      for (const bad of ['', '::', `${FIELD}`, `abc::${FIELD}`, `${taskId}::`]) {
        const rows = provenance.listLineageByEntity('task_field', bad, db);
        assert.strictEqual(rows.length, 0, `畸形键 ${JSON.stringify(bad)} 回了 ${rows.length} 行`);
      }
      assert.strictEqual(provenance.listLineageByEntity('task_process_metric_value', 'not-a-number', db).length, 0);
      assert.strictEqual(provenance.listLineageByEntity('task_process_metric_value', '999999', db).length, 0);
    });
    check('④ 未知实体类型不走解析（语义不变：真实体照旧直查）', () => {
      assert.strictEqual(provenance.listLineageByEntity('some_unknown_entity', `${taskId}::${FIELD}`, db).length, 0);
      const direct = provenance.listLineageByEntity('task_window_aggregate', aggRows[0].entity_id, db);
      assert.ok(direct.length > 0, '真实体直查必须照旧可用');
    });

    // ── ⑤ 抽屉的纯函数按**三位置参数**装配（钉住那个取证陷阱）─────────────
    const drawerSrc = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'evidence-drawer.js'), 'utf8');
    check('⑤ buildEvidenceModel 仍是 (rows, traceBack, traceForward) 三位置参数，且首行对空 rows 早退', () => {
      assert.ok(/function buildEvidenceModel\(rows, traceBack, traceForward\)/.test(drawerSrc),
        '签名变了就要同步改取证脚本——传对象进去会恒返回 empty:true，是恒真断言的温床');
      assert.ok(/if \(!rows \|\| !rows\.length\)/.test(drawerSrc), '空 rows 早退分支必须在（它就是"暂无血缘"的来源）');
    });
    check('⑤ 抽屉 open() 走的是 ofEntity → traceBack/traceForward → 三参数装配这条顺序', () => {
      assert.ok(/window\.api\.provenance\.ofEntity\(entityType, entityId\)/.test(drawerSrc));
      assert.ok(/Model\.buildEvidenceModel\(rows, traceBack, traceForward\)/.test(drawerSrc));
    });

    console.log(`[TC67-J66-EVIDENCE-DRILLDOWN] 通过 ${passed.length} 项`);
    passed.forEach(name => console.log(`  ✓ ${name}`));
    if (failed.length) {
      console.error(`[TC67-J66-EVIDENCE-DRILLDOWN] 失败 ${failed.length} 项`);
      failed.forEach(msg => console.error(`  ✗ ${msg}`));
    }
  } catch (e) {
    console.error('[TC67-J66-EVIDENCE-DRILLDOWN] 异常：', (e && e.stack) || e);
    failed.push('异常');
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { void e; }
    app.exit(failed.length ? 1 : 0);
  }
});
