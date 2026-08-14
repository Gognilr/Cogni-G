'use strict';

// TC65-ECON-AUDIT: verify temporal price consumption, real batch accounting,
// and the 90-day hot / multi-year archive split on an isolated database.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');
const { startV65MlContractStub } = require('./helpers/v65-ml-contract-stub');

const root = path.join(__dirname, '..');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v65-s11-'));
app.setPath('userData', tempDir);

function count(db, sql, ...params) {
  return Number(db.prepare(sql).get(...params).n || 0);
}

function daysBetween(start, end) {
  return (Date.parse(end) - Date.parse(start)) / 86400000;
}

async function main() {
  app.commandLine.appendSwitch('js-flags', '--expose-gc');
  await app.whenReady();
  const mlStub = await startV65MlContractStub();
  const database = require(path.join(root, 'dist', 'main', 'database'));
  const { seedFactoryService } = require(path.join(root, 'dist', 'tools', 'seed-factory', 'service'));
  const { economicCalcService } = require(path.join(root, 'dist', 'services', 'economic-calc-service'));
  const { archiveMaintenanceService } = require(path.join(root, 'dist', 'services', 'archive-maintenance-service'));

  const dbPath = path.join(tempDir, 'chemical-decision.db');
  process.env.COGNIG_SEED_FACTORY_AUDIT_TIMELINE = '1';
  database.initDatabase(dbPath);
  try {
    const report = await seedFactoryService.generate({
      scenario: 'needle-coke', spanDays: 1095, seed: 76543210, dryRun: false,
    });
    const db = database.getDatabase();
    const archiveDb = database.getArchiveDatabase();
    const packId = 'v65-needle-coke-3y';

    const book = db.prepare('SELECT id FROM econ_price_books WHERE pack_id=? ORDER BY id LIMIT 1').get(packId);
    assert.ok(book, 'S11 必须生成合成价格账套');
    const priceVersionCount = count(db, 'SELECT COUNT(DISTINCT effective_at) AS n FROM econ_prices WHERE book_id=? AND pack_id=?', book.id, packId);
    const priceRowCount = count(db, 'SELECT COUNT(*) AS n FROM econ_prices WHERE book_id=? AND pack_id=?', book.id, packId);
    assert.ok(priceVersionCount >= 36, `价格版本不足: ${priceVersionCount}`);
    assert.ok(priceRowCount >= 36 * 3, `价格明细不足: ${priceRowCount}`);

    const runCount = count(db, 'SELECT COUNT(*) AS n FROM economic_calculation_runs WHERE pack_id=?', packId);
    const snapshotCount = count(db, 'SELECT COUNT(*) AS n FROM econ_calc_snapshots WHERE pack_id=?', packId);
    assert.ok(runCount >= 36, `经济核算运行不足: ${runCount}`);
    assert.ok(snapshotCount >= 36, `经济快照不足: ${snapshotCount}`);
    const run = db.prepare(`SELECT id,task_id,price_book_id,raw_cost,energy_cost,product_revenue,contribution_margin,calculation_snapshot_json
      FROM economic_calculation_runs WHERE pack_id=? ORDER BY created_at,id LIMIT 1`).get(packId);
    assert.ok(run && run.task_id && run.price_book_id, '经济运行必须可追溯到任务和账套');
    const snapshot = JSON.parse(run.calculation_snapshot_json || '{}');
    assert.ok(snapshot.price_snapshot && snapshot.price_snapshot.task_effective_at, '经济快照必须记录批次时点');
    assert.ok(Array.isArray(snapshot.price_snapshot.prices) && snapshot.price_snapshot.prices.length >= 3, '经济快照必须保留所选时点价格');

    // 反例：未来生效版本不得污染过去批次；修改过去版本后同一批次结果必须改变。
    const feedItem = 'v65_feed_quantity';
    const selected = economicCalcService.getEffectivePriceRowsForTask(run.task_id, run.price_book_id)
      .find(row => row.item_code === feedItem);
    assert.ok(selected, '测试任务必须有主原料时点价格');
    const before = economicCalcService.calcForTask(run.task_id, run.price_book_id);
    const beforeRaw = before.raw_lines.find(line => line.item_code === feedItem);
    assert.ok(beforeRaw && Number.isFinite(beforeRaw.unit_price), '主原料价格必须进入实际计算行');
    const futureAt = '2099-01-01T00:00:00.000Z';
    db.prepare(`INSERT OR REPLACE INTO econ_prices
      (book_id,item_code,unit_price,unit,effective_at,pack_id,data_origin)
      VALUES (?,?,?,?,?,?,?)`).run(run.price_book_id, feedItem, 999999999, selected.unit, futureAt, packId, 'SYNTHETIC_DEMO');
    const futureIgnored = economicCalcService.calcForTask(run.task_id, run.price_book_id);
    assert.strictEqual(futureIgnored.raw_lines.find(line => line.item_code === feedItem).unit_price, beforeRaw.unit_price,
      '未来生效价格不得被过去批次消费');
    db.prepare('UPDATE econ_prices SET unit_price=? WHERE book_id=? AND item_code=? AND effective_at=?')
      .run(Number(selected.unit_price) + 100, run.price_book_id, feedItem, selected.effective_at);
    const changed = economicCalcService.calcForTask(run.task_id, run.price_book_id);
    assert.notStrictEqual(changed.gross_margin, before.gross_margin, '修改批次生效期价格后实际核算结果必须变化');
    db.prepare('UPDATE econ_prices SET unit_price=? WHERE book_id=? AND item_code=? AND effective_at=?')
      .run(selected.unit_price, run.price_book_id, feedItem, selected.effective_at);
    db.prepare('DELETE FROM econ_prices WHERE book_id=? AND item_code=? AND effective_at=?')
      .run(run.price_book_id, feedItem, futureAt);

    const mainBeforeArchive = count(db, 'SELECT COUNT(*) AS n FROM audit_logs');
    const archiveBefore = count(archiveDb, 'SELECT COUNT(*) AS n FROM archived_audit_logs');
    const maintenance = archiveMaintenanceService.archiveOldAuditLogs();
    const mainAfterArchive = count(db, 'SELECT COUNT(*) AS n FROM audit_logs');
    const archiveAfter = count(archiveDb, 'SELECT COUNT(*) AS n FROM archived_audit_logs');
    assert.ok(maintenance.archived > 0, '首次归档维护必须搬运三年历史前缀');
    assert.ok(archiveAfter > archiveBefore, '归档库必须新增跨年审计记录');
    assert.ok(mainAfterArchive > 0 && mainAfterArchive < mainBeforeArchive, '归档后主库必须保留近 90 天审计，不能被清空');

    const mainDates = db.prepare('SELECT created_at FROM audit_logs ORDER BY created_at').all().map(row => row.created_at);
    const archiveDates = archiveDb.prepare('SELECT created_at FROM archived_audit_logs ORDER BY created_at').all().map(row => row.created_at);
    assert.ok(mainDates.length > 0 && mainDates.every(value => Date.parse(value) >= Date.now() - 91 * 86400000),
      '主库审计必须全部位于近 90 天窗口');
    assert.ok(archiveDates.length > 0 && daysBetween(archiveDates[0], archiveDates[archiveDates.length - 1]) >= 1000,
      `归档审计跨度不足: ${daysBetween(archiveDates[0], archiveDates[archiveDates.length - 1])}`);
    const chain = db.prepare('PRAGMA integrity_check').get();
    assert.strictEqual(chain.integrity_check, 'ok', 'S11 主库完整性检查必须通过');

    console.log(JSON.stringify({
      gate: 'TC65-ECON-AUDIT',
      datasetSha256: report.datasetSha256,
      priceVersionCount,
      priceRowCount,
      economicRuns: runCount,
      econSnapshots: snapshotCount,
      temporalCounterexample: { futureIgnored: true, grossMarginChanged: true },
      archive: { archivedNow: maintenance.archived, mainBefore: mainBeforeArchive, mainAfter: mainAfterArchive, archiveBefore, archiveAfter, spanDays: daysBetween(archiveDates[0], archiveDates[archiveDates.length - 1]) },
      result: 'GREEN',
    }));
  } finally {
    database.closeArchiveDatabase();
    database.closeDatabase();
    await mlStub.close();
    app.quit();
  }
}

main().catch(error => {
  console.error(error && error.stack ? error.stack : error);
  try { app.exit(1); } catch (_) { process.exit(1); }
});
