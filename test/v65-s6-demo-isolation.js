'use strict';

// TC65-S6：验证旧 UI 清理入口覆盖 V6.5 synthetic pack，并验证 PRODUCTION 拒绝生成。
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');
const { startV65MlContractStub } = require('./helpers/v65-ml-contract-stub');

const root = path.join(__dirname, '..');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v65-s6-'));
app.setPath('userData', tempDir);

function ident(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function tableInfo(db, table) {
  return db.prepare(`PRAGMA table_info(${ident(table)})`).all();
}

function hasColumn(db, table, column) {
  return tableInfo(db, table).some(row => row.name === column);
}

function tableNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .all().map(row => row.name);
}

function count(db, sql, ...params) {
  return Number(db.prepare(sql).get(...params).n || 0);
}

function countMarkedRows(db, packId) {
  const rows = {};
  for (const table of tableNames(db)) {
    if (!hasColumn(db, table, 'pack_id')) continue;
    rows[table] = count(db, `SELECT COUNT(*) AS n FROM ${ident(table)} WHERE pack_id=?`, packId);
  }
  return rows;
}

function countOriginRows(db, packId) {
  let total = 0;
  for (const table of tableNames(db)) {
    if (!hasColumn(db, table, 'pack_id') || !hasColumn(db, table, 'data_origin')) continue;
    total += count(db, `SELECT COUNT(*) AS n FROM ${ident(table)} WHERE pack_id=? AND data_origin=?`, packId, 'SYNTHETIC_DEMO');
  }
  return total;
}

function countByIds(db, table, column, ids) {
  if (!ids.length || !tableNames(db).includes(table) || !hasColumn(db, table, column)) return 0;
  const placeholders = ids.map(() => '?').join(',');
  return count(db, `SELECT COUNT(*) AS n FROM ${ident(table)} WHERE ${ident(column)} IN (${placeholders})`, ...ids);
}

async function main() {
  app.commandLine.appendSwitch('js-flags', '--expose-gc');
  await app.whenReady();
  const mlStub = await startV65MlContractStub();
  const database = require(path.join(root, 'dist', 'main', 'database'));
  const { seedFactoryService } = require(path.join(root, 'dist', 'tools', 'seed-factory', 'service'));
  const { demoDataService } = require(path.join(root, 'dist', 'services', 'demo-data-service'));
  const { switchMode } = require(path.join(root, 'dist', 'services', 'runtime-mode-service'));
  const dbPath = path.join(tempDir, 'chemical-decision.db');
  const packId = 'v65-needle-coke-3y';

  database.initDatabase(dbPath);
  try {
    await seedFactoryService.generate({ scenario: 'needle-coke', spanDays: 3, seed: 8654321, dryRun: false });
    const db = database.getDatabase();
    const generated = count(db, 'SELECT COUNT(*) AS n FROM production_batches WHERE pack_id=?', packId);
    assert.ok(generated > 0, '清理门前必须先存在 V6.5 synthetic 批次');

    const batchIds = db.prepare('SELECT id FROM production_batches WHERE pack_id=?').all(packId).map(row => row.id);
    const runIds = db.prepare('SELECT id FROM economic_calculation_runs WHERE pack_id=?').all(packId).map(row => row.id);
    const importBatchIds = db.prepare('SELECT batch_id FROM historian_import_batches WHERE pack_id=?').all(packId).map(row => row.batch_id);
    const cleared = demoDataService.clearNeedleCokeDemoData();
    const markedAfterClear = countMarkedRows(db, packId);
    const markerResidue = Object.values(markedAfterClear).reduce((sum, value) => sum + value, 0);
    const originResidue = countOriginRows(db, packId);
    const orphanEconomic = countByIds(db, 'batch_economic_results', 'batch_id', batchIds)
      + countByIds(db, 'batch_economic_results', 'actual_run_id', runIds)
      + countByIds(db, 'batch_economic_results', 'estimated_run_id', runIds)
      + countByIds(db, 'batch_economic_results', 'scenario_run_id', runIds);
    const orphanHistorianSources = countByIds(db, 'historian_observation_sources', 'batch_id', importBatchIds);

    assert.strictEqual(markerResidue, 0, `一键清理后仍有 pack_id 残留: ${JSON.stringify(markedAfterClear)}`);
    assert.strictEqual(originResidue, 0, '一键清理后仍有 SYNTHETIC_DEMO 证据残留');
    assert.strictEqual(orphanEconomic, 0, '一键清理后 batch_economic_results 仍引用已删除演示批次/运行');
    assert.strictEqual(orphanHistorianSources, 0, '一键清理后 historian observation receipt 仍引用已删除导入批次');

    const second = demoDataService.clearNeedleCokeDemoData();
    const secondRemoved = Object.values(second.removed).reduce((sum, value) => sum + Number(value || 0), 0);
    assert.strictEqual(secondRemoved, 0, '重复清理必须幂等，不应产生新增删除');

    switchMode('PRODUCTION', { name: 'V65 S6 gate' }, db);
    let rejection;
    try {
      await seedFactoryService.generate({ scenario: 'needle-coke', spanDays: 3, seed: 8654322, dryRun: false });
    } catch (error) {
      rejection = error;
    }
    assert.ok(rejection && rejection.errorCode === 'RUNTIME_MODE_FORBIDDEN', 'PRODUCTION 必须拒绝 seed-factory 生成');

    console.log(JSON.stringify({
      gate: 'TC65-DEMO-ISOLATION+TC65-PRODUCTION-REJECTION',
      generated,
      cleared: cleared.removed,
      markerResidue,
      originResidue,
      orphanEconomic,
      orphanHistorianSources,
      idempotent: secondRemoved === 0,
      productionRejection: { errorCode: rejection.errorCode, rule: rejection.rule },
      result: 'GREEN',
    }));
  } finally {
    database.closeDatabase();
    await mlStub.close();
    app.quit();
  }
}

main().catch(error => {
  console.error(error && error.stack ? error.stack : error);
  try { app.exit(1); } catch (_) { process.exit(1); }
});
