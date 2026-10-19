'use strict';
// Claude 复核探针（2026-10-19）：① 化验报告写入后能否进入化验对齐候选；② 删除已有历史数据的字段时的提示。
const fs = require('fs'), path = require('path');
const { app, ipcMain } = require('electron');
const root = 'E:/GitHub/Cogni-G';
const dir = fs.mkdtempSync('E:/CogniG-scratch/review-1019/run-');
app.setPath('userData', path.join(dir, 'userData'));
app.whenReady().then(async () => {
  let code = 1;
  const database = require(path.join(root, 'dist/main/database'));
  const out = {};
  try {
    const db = database.initDatabase(path.join(dir, 'p.db'));
    const packs = require(path.join(root, 'dist/services/industry-pack-service'));
    const pack = packs.parsePackFile(fs.readFileSync(path.join(root, 'resources/industry-packs/fcc.cgpack'), 'utf8'));
    packs.importPack(db, { manifest: pack.manifest, payload: pack.payload }, { strategy: 'skip', packId: pack.manifest.pack_id });
    const svc = require(path.join(root, 'dist/services/lab-report-service')).labReportService;
    const lims = require(path.join(root, 'dist/services/lims-import-service'));
    const field = 'fcc_feed_preheat_temp';
    const file = path.join(dir, 'r.csv'); fs.writeFileSync(file, 'x');
    const r = svc.writeToHistorian(file, [{ field_code: field, value: 1.23 }], '2026-06-01 08:00:00', undefined, undefined,
      { sourceSystem: 'lab_report', sourceRecord: '复核探针', sourceTimezone: 'Asia/Shanghai', qualityCode: 'good', unitsConfirmed: true }, '复核员', 'fcc');
    out.lineage = db.prepare('SELECT source_system, entity_type FROM data_lineage_records WHERE import_batch_id=?').all(r.batchId);
    const svcObj = lims.limsImportService || Object.values(lims).find(v => v && typeof v.listForAlignment === 'function');
    out.alignment_count = svcObj.listForAlignment('fcc').length;

    // IPC 只把仓储异常的 message 原样包成 DICT_DELETE_FAILED，这里直接调仓储看用户会看到什么
    const repo = require(path.join(root, 'dist/repositories/graph-repository')).graphRepository;
    try { repo.deleteField(field); out.delete_field = 'deleted'; } catch (e) { out.delete_field = 'error: ' + e.message; }
    code = 0;
  } catch (e) { console.error(e.stack); }
  finally { console.log(JSON.stringify(out)); try { database.closeDatabase(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); app.exit(code); }
});
