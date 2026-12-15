'use strict';

// Q-G8-10: lab-report service writes canonical LAB_REPORT_FILE evidence;
// the G4 alignment consumer must include it without admitting raw/conflicted rows.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const runRoot = path.join(require('./helpers/qa-scratch')('E:/CogniG-scratch/v69-lab-alignment-20261019'), `run-${process.pid}`);
const userData = path.join(runRoot, 'userData');
fs.mkdirSync(runRoot, { recursive: true });
app.setPath('userData', userData);

app.whenReady().then(() => {
  console.log(`LAB_ALIGNMENT_RUN_ROOT=${runRoot}`);
  let exitCode = 1;
  let db;
  let database;
  try {
    database = require('../dist/main/database');
    db = database.initDatabase(path.join(userData, 'lab-alignment.db'));
    const packService = require('../dist/services/industry-pack-service');
    const pack = packService.parsePackFile(fs.readFileSync(path.join(__dirname, '../resources/industry-packs/fcc.cgpack'), 'utf8'));
    packService.importPack(db, { manifest: pack.manifest, payload: pack.payload }, { strategy: 'skip', packId: pack.manifest.pack_id });

    const sourceFile = path.join(runRoot, 'lab-report.csv');
    fs.writeFileSync(sourceFile, 'synthetic report evidence for G4 alignment\n', 'utf8');
    const { labReportService } = require('../dist/services/lab-report-service');
    const { limsImportService } = require('../dist/services/lims-import-service');
    const created = labReportService.writeToHistorian(
      sourceFile,
      [{ field_code: 'fcc_feed_preheat_temp', value: 232.5 }],
      '2026-08-01 09:00:00',
      undefined,
      undefined,
      { sourceSystem: 'lab_report', sourceRecord: 'Q-G8-10 synthetic report', sourceTimezone: 'Asia/Shanghai', qualityCode: 'good', unitsConfirmed: true },
      'G8 对齐测试员',
      'fcc',
    );

    const lineage = db.prepare(`SELECT id, source_system, entity_type, field_code, import_batch_id
      FROM data_lineage_records WHERE import_batch_id=? AND field_code='fcc_feed_preheat_temp'
      ORDER BY rowid DESC LIMIT 1`).get(created.batchId);
    assert.ok(lineage, 'LAB_ALIGNMENT_INCLUDES_LAB_REPORT_FILE: lab report write must emit field lineage');
    assert.strictEqual(lineage.source_system, 'LAB_REPORT_FILE', 'LAB_ALIGNMENT_INCLUDES_LAB_REPORT_FILE: source must retain lab-report origin');
    assert.strictEqual(lineage.entity_type, 'historian_field_reading', 'LAB_ALIGNMENT_INCLUDES_LAB_REPORT_FILE: only canonical reading evidence is alignable');

    const candidates = limsImportService.listForAlignment('fcc', 50);
    assert.ok(candidates.some(row => String(row.id) === String(lineage.id) && row.sampled_at === '2026-08-01T09:00:00'),
      'LAB_ALIGNMENT_INCLUDES_LAB_REPORT_FILE: a canonical lab-report value written by labReportService must appear in alignment candidates');
    console.log('PASS LAB_ALIGNMENT_INCLUDES_LAB_REPORT_FILE');
    console.log(JSON.stringify({ batchId: created.batchId, sourceSystem: lineage.source_system, entityType: lineage.entity_type,
      candidateCount: candidates.length, matchingCandidate: candidates.find(row => String(row.id) === String(lineage.id)) }, null, 2));
    exitCode = 0;
  } catch (error) {
    console.error(`FAIL LAB_ALIGNMENT_INCLUDES_LAB_REPORT_FILE\n${error && error.stack || error}`);
  } finally {
    try { if (database) database.closeDatabase(); else if (db) db.close(); } catch (_) {}
    try { fs.rmSync(runRoot, { recursive: true, force: true }); }
    catch (error) { console.error(`LAB_ALIGNMENT_RUN_CLEANUP_FAILED=${error && error.message || error}`); }
    app.exit(exitCode);
  }
}).catch(error => {
  console.error(`HARNESS_STARTUP_ERROR\n${error && error.stack || error}`);
  try { fs.rmSync(runRoot, { recursive: true, force: true }); }
  catch (cleanupError) { console.error(`LAB_ALIGNMENT_RUN_CLEANUP_FAILED=${cleanupError && cleanupError.message || cleanupError}`); }
  app.exit(1);
});
