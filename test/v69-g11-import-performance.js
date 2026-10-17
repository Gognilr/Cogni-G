'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');
const root = path.resolve(__dirname, '..');
const dir = fs.mkdtempSync('E:/CogniG-scratch/v69-g11-performance-');
app.setPath('userData', path.join(dir, 'userData'));
app.whenReady().then(async () => {
  const database = require(path.join(root, 'dist/main/database'));
  try {
    const db = database.initDatabase(path.join(dir, 'gate.db'));
    const packs = require(path.join(root, 'dist/services/industry-pack-service'));
    const pack = packs.parsePackFile(fs.readFileSync(path.join(root, 'resources/industry-packs/fcc.cgpack'), 'utf8'));
    packs.importPack(db, { manifest: pack.manifest, payload: pack.payload }, { strategy: 'skip', packId: pack.manifest.pack_id });
    const service = require(path.join(root, 'dist/services/historian-import-service')).historianImportService;
    service.upsertMapping({ tag_name: 'TI-G11.PV', field_code: 'fcc_feed_preheat_temp' });
    service.upsertMapping({ tag_name: 'PI-G11.PV', field_code: 'fcc_stab_pressure' });
    const lines = ['time,tag,value'];
    const base = Date.UTC(2026, 2, 1);
    for (let i = 0; i < 50000; i++) {
      const time = new Date(base + i * 60000).toISOString().slice(0, 19);
      lines.push(`${time},TI-G11.PV,${100 + i % 50}`, `${time},PI-G11.PV,${2 + i % 30 / 100}`);
    }
    const filePath = path.join(dir, '100k.csv');
    fs.writeFileSync(filePath, lines.join('\n'));
    const started = performance.now();
    const report = await service.importFile({ filePath, layout: 'long', processCode: 'fcc', operatorName: 'G11 performance gate' });
    const elapsed = Math.round(performance.now() - started);
    console.log(`G11_IMPORT_100K_MS=${elapsed}`);
    assert.equal(report.insertedSamples, 100000);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM historian_observation_contributions WHERE batch_id=?').get(report.batchId).n, 100000);
    assert.ok(elapsed < 30000, `G11_IMPORT_100K_UNDER_30S: ${elapsed}ms must be below 30000ms`);
    console.log('[V69-G11-PERFORMANCE] 1 passed / 0 failed');
    app.exit(0);
  } catch (error) {
    console.error('FAIL G11_IMPORT_100K_UNDER_30S', error.stack || error);
    app.exit(1);
  } finally { database.closeDatabase(); }
}).catch(error => { console.error(error); app.exit(1); });
