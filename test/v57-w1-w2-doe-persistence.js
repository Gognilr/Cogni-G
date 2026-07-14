#!/usr/bin/env node
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..');
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-doe-contract-'));
  let database;
  try {
    app.setPath('userData', userData);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(userData, 'doe-contract.db'));
    const { doeService } = require(path.join(root, 'dist', 'services', 'doe-service'));
    const stamp = Date.now();
    const campaign = doeService.createCampaign({
      name: `V57-W1-${stamp}`,
      process_code: `V57_W1_${stamp}`,
      objective: `v57_yield_${stamp}`,
      sense: 'maximize',
    });

    doeService.configureFactors(campaign.id, [
      { field_code: `v57_temp_${stamp}`, factor_type: 'continuous', low: 100, high: 180, unit: '℃', constraint: { design: { center_points: 1, replicates: 1 } } },
      { field_code: `v57_grade_${stamp}`, factor_type: 'categorical', levels: ['A', 'B'], unit: null },
    ]);

    // Equivalent to closing the factor modal and reopening campaign details.
    const reopened = doeService.getCampaign(campaign.id);
    assert.ok(reopened, 'configured campaign must be readable after reopening details');
    assert.strictEqual(reopened.factors.length, 2, 'both configured factors must persist');
    const temperature = reopened.factors.find(row => row.field_code === `v57_temp_${stamp}`);
    const grade = reopened.factors.find(row => row.field_code === `v57_grade_${stamp}`);
    assert.ok(temperature && grade, 'factor identity must persist');
    assert.strictEqual(Number(temperature.low), 100);
    assert.strictEqual(Number(temperature.high), 180);
    assert.deepStrictEqual(JSON.parse(grade.levels_json), ['A', 'B']);
    assert.deepStrictEqual(JSON.parse(temperature.constraint_json).design, { center_points: 1, replicates: 1 });
    console.log('V5.7 W1 DOE configure/reopen persistence test passed');
  } finally {
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => {
  console.error(error);
  app.exit(1);
});
