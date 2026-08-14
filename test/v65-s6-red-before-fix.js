'use strict';

// S6 先红记录：在把 V6.5 清理接入 demoDataService 之前，旧入口必须留下新包残留。
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');
const { startV65MlContractStub } = require('./helpers/v65-ml-contract-stub');

const root = path.join(__dirname, '..');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v65-s6-red-'));
app.setPath('userData', tempDir);

async function main() {
  app.commandLine.appendSwitch('js-flags', '--expose-gc');
  await app.whenReady();
  const mlStub = await startV65MlContractStub();
  const database = require(path.join(root, 'dist', 'main', 'database'));
  const { seedFactoryService } = require(path.join(root, 'dist', 'tools', 'seed-factory', 'service'));
  const { demoDataService } = require(path.join(root, 'dist', 'services', 'demo-data-service'));
  database.initDatabase(path.join(tempDir, 'chemical-decision.db'));
  await seedFactoryService.generate({ scenario: 'needle-coke', spanDays: 3, seed: 8654321, dryRun: false });
  const before = database.getDatabase();
  const generated = Number(before.prepare("SELECT COUNT(*) AS n FROM production_batches WHERE pack_id='v65-needle-coke-3y'").get().n);
  assert.ok(generated > 0, '先红前必须先存在 V6.5 演示批次');
  demoDataService.clearNeedleCokeDemoData();
  const residue = Number(before.prepare("SELECT COUNT(*) AS n FROM production_batches WHERE pack_id='v65-needle-coke-3y'").get().n);
  assert.ok(residue > 0, `旧一键清理入口意外清掉了 V6.5 残留，无法记录真实红点: ${residue}`);
  console.log(JSON.stringify({ gate: 'TC65-DEMO-ISOLATION-RED-BEFORE-FIX', generated, residue, result: 'RED' }));
  database.closeDatabase();
  await mlStub.close();
  app.quit();
}

main().catch(error => {
  console.error(error && error.stack ? error.stack : error);
  try { app.exit(1); } catch (_) { process.exit(1); }
});
