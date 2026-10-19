'use strict';

/**
 * V6.9 I3a · 原值层与统一推导的验收门。
 *
 *   ① 对照门：同一组文件按新路径导入，字段数据（投影、规范观测与来源、未映射暂存）与导入报告的关键数字，
 *      与改造前的代码（提交 4508cd0）导入结果逐条一致。基准 test/fixtures/v69-i3a-golden.json 由
 *      `electron test/v69-i3a-raw-layer.js --write-golden` 在改造前的代码上生成，之后不得为过门重写；
 *   ② 原值块：全部位号列（含「不导入此列」「以后再说」）的每个可读数值都在块里，块指纹可复核，块只写不改；
 *   ③ 统一推导：用原值块按同一绑定再推导一次（I3b 改对应时走的就是这条路），字段数据不变（幂等）；
 *   ④ 规模夹具：26 MB 以上文件记录原值块体积与导入耗时，原值每读数不超过 13 字节。
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, ipcMain } = require('electron');

const root = path.resolve(__dirname, '..');
const GOLDEN = path.join(__dirname, 'fixtures', 'v69-i3a-golden.json');
const writeGolden = process.argv.includes('--write-golden');
let passed = 0;
let failed = 0;
async function test(name, run) {
  try { await run(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (error) { failed += 1; console.error(`  ✗ ${name}\n    ${error && error.stack || error}`); }
}

const COLUMNS = ['TI-1001', 'FI-5001', 'CI-3001', 'PI-2001', 'XX-0001', 'YY-0001'];
const CHOICE = {
  'TI-1001': { field: 'fcc_feed_preheat_temp', unit: '℃' },
  'FI-5001': { field: 'fcc_raw_rm_fcc_vgo_amount', unit: 't' },
  'CI-3001': { field: 'fcc_cat_to_oil' },                          // 无量纲
  'PI-2001': { field: 'fcc_stab_pressure', unit: 'kPa' },          // 需按已登记换算 kPa → MPa
  'XX-0001': { skip: true },
  'YY-0001': { defer: true },
};

function fileLines(dayOffset, rows, { blanks = false } = {}) {
  const lines = [['time', ...COLUMNS].join(',')];
  for (let i = 0; i < rows; i++) {
    const t = new Date(Date.UTC(2026, 5, 1 + dayOffset) + i * 600_000).toISOString().slice(0, 19).replace('T', ' ');
    const cells = [210 + i * 0.5, 423 + i * 0.37, 5.4 + i / 100, 1040 + i, 99 + i, 7 + i];
    const shown = cells.map((v, k) => {
      if (blanks && k === 0 && i % 5 === 3) return '';
      if (blanks && k === 1 && i % 7 === 4) return 'Bad';
      return String(Math.round(v * 10000) / 10000);
    });
    lines.push([t, ...shown].join(','));
  }
  return lines.join('\n') + '\n';
}

app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v69-i3a-'));
  app.setPath('userData', dir);
  const oldHandle = ipcMain.handle;
  let exitCode = 1;
  try {
    const database = require('../dist/main/database');
    const db = database.initDatabase(path.join(dir, 'i3a.db'));
    const { epochSecondsToWallTime } = require('../dist/services/historian-field-read-service');
    const packSvc = require('../dist/services/industry-pack-service');
    const pack = packSvc.parsePackFile(fs.readFileSync(path.join(root, 'resources', 'industry-packs', 'fcc.cgpack'), 'utf8'));
    packSvc.importPack(db, { manifest: pack.manifest, payload: pack.payload }, { strategy: 'skip', packId: pack.manifest.pack_id });
    const pc = 'fcc';
    const context = require('../dist/main/ipc-context');
    const uid = Number(db.prepare("INSERT INTO users(username,display_name,password_hash,role) VALUES('v69i3a','合成管理员','x','admin')").run().lastInsertRowid);
    context.setCurrentUser({ id: uid, username: 'v69i3a', display_name: '合成管理员', role: 'admin' });
    db.prepare('INSERT OR IGNORE INTO user_access_scopes(user_id,process_code,granted_by_user_id,created_at) VALUES(?,?,?,?)').run(uid, pc, uid, new Date().toISOString());
    const handlers = new Map();
    ipcMain.handle = (channel, handler) => handlers.set(channel, handler);
    require('../dist/main/ipc/historian').registerHistorianHandlers(context.createIpcContext());
    require('../dist/main/ipc/source-profile').registerSourceProfileHandlers(context.createIpcContext());
    ipcMain.handle = oldHandle;
    const token = require('../dist/main/ipc-capabilities').capabilityManager.issue('historian.import', uid);
    const contract = { sourceSystem: 'historian_export', sourceRecord: 'synthetic-fixture', sourceTimezone: 'Asia/Shanghai', qualityCode: 'good', unitsConfirmed: true };
    const preview = async file => {
      const r = await handlers.get('historian:previewFile')({}, file, { automaticMapping: { processCode: pc, operatorConfirmation: true } });
      assert.strictEqual(r.ok, true, JSON.stringify(r));
      return r.data;
    };
    const runFile = async (name, content) => {
      const file = path.join(dir, name);
      fs.writeFileSync(file, content);
      let pv = await preview(file);
      const pending = pv.automaticMapping.plan.decisions.filter(d => d.disposition === 'NEEDS_CONFIRMATION' && !(CHOICE[d.raw_tag] && CHOICE[d.raw_tag].defer));
      if (pending.length) {
        const choices = pv.automaticMapping.plan.decisions.filter(d => d.disposition === 'NEEDS_CONFIRMATION').map(d => {
          const c = CHOICE[d.raw_tag];
          if (c.skip) return { raw_tag: d.raw_tag, skip: true };
          if (c.defer) return { raw_tag: d.raw_tag, defer: true };
          const index = d.candidates.findIndex(x => x.field_code === c.field);
          assert.ok(index >= 0, `${d.raw_tag} 候选里没有 ${c.field}`);
          const cand = d.candidates[index];
          if (!c.unit) return { raw_tag: d.raw_tag, candidate_index: index };
          const same = c.unit.toLowerCase().replace('℃', 'c') === String(cand.field_unit || '').toLowerCase().replace('℃', 'c');
          return { raw_tag: d.raw_tag, candidate_index: index, source_unit: (cand.unit_options || []).find(o => o.unit_code.toLowerCase().replace('℃', 'c') === c.unit.toLowerCase().replace('℃', 'c')).unit_code, unit_action: same ? 'DIRECT' : 'CONVERT' };
        });
        const confirmed = await handlers.get('sourceProfile:confirmOperatorMappings')({}, { file_path: file, process_code: pc, default_timezone: 'Asia/Shanghai', choices }, token);
        assert.strictEqual(confirmed.ok, true, JSON.stringify(confirmed));
        pv = await preview(file);
      }
      const imported = await handlers.get('historian:importFile')({}, { filePath: file, layout: 'wide', processCode: pc, mappingPlan: pv.automaticMapping.plan, dataContract: contract }, token);
      assert.strictEqual(imported.ok, true, JSON.stringify(imported).slice(0, 600));
      return imported.data;
    };

    const reports = [];
    reports.push(await runFile('a.csv', fileLines(0, 24)));
    reports.push(await runFile('b.csv', fileLines(3, 30, { blanks: true })));
    reports.push(await runFile('c.csv', fileLines(6, 18)));
    const ordinal = new Map(reports.map((r, i) => [r.batchId, i + 1]));
    const compactSourceRows = () => db.prepare(`SELECT o.field_id,o.sampled_second,f.field_code,o.value,s.batch_id
      FROM historian_observations o JOIN historian_field_keys f USING(field_id)
      JOIN historian_observation_sources s USING(field_id,sampled_second)
      ORDER BY f.field_code,o.sampled_second,s.batch_id`).all();
    const snapshot = () => {
      const compactRows = compactSourceRows();
      const samples = new Map();
      for (const row of compactRows) {
        const key = `${row.field_id}\0${row.sampled_second}`;
        if (!samples.has(key)) samples.set(key, row); // legacy golden's single current locator: first canonical source
      }
      return ({
      reports: reports.map(r => ({
        totalDataRows: r.totalDataRows, insertedSamples: r.insertedSamples, duplicateSamples: r.duplicateSamples,
        conflictSamples: r.conflictSamples, unmappedTags: r.unmappedTags, unmappedRowsStored: r.unmappedRowsStored,
        badRows: r.badRows, timeFrom: r.timeFrom, timeTo: r.timeTo, qualityScore: r.qualityScore,
      })),
      samples: [...samples.values()].map(r => [ordinal.get(r.batch_id), r.field_code, epochSecondsToWallTime(r.sampled_second), r.value]),
      observations: compactRows.map(r => [r.field_code, epochSecondsToWallTime(r.sampled_second), r.value, ordinal.get(r.batch_id)]),
      unmapped: db.prepare('SELECT batch_id, tag_name, sampled_at, value FROM historian_unmapped_rows ORDER BY batch_id, tag_name, sampled_at').all()
        .map(r => [ordinal.get(r.batch_id), r.tag_name, r.sampled_at, r.value]),
    });
    };

    if (writeGolden) {
      fs.mkdirSync(path.dirname(GOLDEN), { recursive: true });
      fs.writeFileSync(GOLDEN, JSON.stringify({ generated_from: process.env.I3A_GOLDEN_COMMIT || 'unknown', ...snapshot() }, null, 1) + '\n');
      console.log(`  golden written: ${GOLDEN}`);
      exitCode = 0;
      return;
    }

    const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
    await test('① 对照门：字段数据与导入报告与改造前逐条一致', () => {
      const now = snapshot();
      assert.ok(golden.samples.length > 100, '基准不应为空');
      for (const key of ['reports', 'samples', 'observations', 'unmapped']) {
        assert.deepStrictEqual(now[key], golden[key], `${key} 与改造前不一致`);
      }
    });

    let raw = null;
    try { raw = require('../dist/services/historian-raw-layer'); } catch (error) { console.error(`    原值层模块缺失：${error.message}`); }
    await test('② 原值块：全部位号列（含不导入 / 以后再说）可读数值齐全，指纹可复核，只写不改', () => {
      assert.ok(raw, '原值层模块缺失');
      const blocks = db.prepare('SELECT * FROM historian_raw_blocks ORDER BY batch_id, column_index, block_seq').all();
      const tags = [...new Set(blocks.filter(b => b.batch_id === reports[0].batchId).map(b => b.raw_tag))].sort();
      assert.deepStrictEqual(tags, [...COLUMNS].sort(), '每个位号列都要有原值块');
      for (const b of blocks) assert.strictEqual(crypto.createHash('sha256').update(b.payload).digest('hex'), b.payload_sha256);
      const decoded = raw.readRawReadings(db, reports[1].batchId);
      const total = decoded.length;
      // b.csv：30 行 × 6 列，TI 列 6 个空格、FI 列 4 个 Bad 不入块
      assert.strictEqual(total, 30 * 6 - 6 - 4, `原值读数个数：${total}`);
      const pi = decoded.filter(r => r.tag === 'PI-2001')[0];
      assert.strictEqual(pi.value, 1040, '原值必须是文件里的原始数（kPa），不是换算后的 MPa');
      assert.throws(() => db.prepare('UPDATE historian_raw_blocks SET n=n WHERE rowid=(SELECT MIN(rowid) FROM historian_raw_blocks)').run(), /RAW_BLOCK_IMMUTABLE/);
      const binding = db.prepare('SELECT reason, mapping_revision FROM historian_receipt_bindings WHERE batch_id=?').get(reports[0].batchId);
      assert.strictEqual(binding.reason, 'IMPORT', '导入应在绑定台账记一行');
    });

    await test('③ 统一推导：用原值块按同一绑定再推导一次，字段数据不变', () => {
      assert.ok(raw, '原值层模块缺失');
      const before = snapshot();
      for (const report of reports) raw.rederiveReceiptFromRaw(db, report.batchId);
      const after = snapshot();
      for (const key of ['samples', 'observations', 'unmapped']) assert.deepStrictEqual(after[key], before[key], `${key} 重推导后变了`);
    });

    await test('④ 规模夹具：26 MB 以上文件，原值每读数不超过 13 字节（记录体积与耗时）', async () => {
      const file = path.join(dir, 'big.csv');
      const fd = fs.openSync(file, 'w');
      fs.writeSync(fd, ['time', ...COLUMNS].join(',') + '\n');
      let bytes = 0; let rows = 0;
      const base = Date.UTC(2027, 0, 1);
      while (bytes < 26.5 * 1024 * 1024) {
        const t = new Date(base + rows * 60_000).toISOString().slice(0, 19).replace('T', ' ');
        const line = `${t},${(210 + rows % 50 / 10).toFixed(3)},${(423 + rows % 1000 / 10).toFixed(1)},${(5.4 + rows % 9 / 100).toFixed(4)},${1040 + rows % 11},${12345.6789 + rows % 3},${(7.5 + rows % 13).toFixed(3)}\n`;
        fs.writeSync(fd, line); bytes += line.length; rows += 1;
      }
      fs.closeSync(fd);
      const started = Date.now();
      const report = await runFile('big-run.csv', fs.readFileSync(file));
      const millis = Date.now() - started;
      console.log(`    导入耗时 ${(millis / 1000).toFixed(1)} 秒（${rows} 行 × ${COLUMNS.length} 列）`);
      const stat = db.prepare('SELECT COUNT(*) blocks, SUM(n) readings, SUM(length(payload)) payload FROM historian_raw_blocks WHERE batch_id=?').get(report.batchId);
      const perReading = stat.payload / stat.readings;
      console.log(`    规模：${rows} 行 × ${COLUMNS.length} 列，原值 ${stat.readings} 个、${stat.blocks} 块、${(stat.payload / 1048576).toFixed(1)} MB（${perReading.toFixed(2)} 字节/读数），导入 ${(millis / 1000).toFixed(1)} 秒`);
      assert.strictEqual(stat.readings, rows * COLUMNS.length);
      assert.ok(perReading <= 13, `原值每读数 ${perReading} 字节`);
    });

    exitCode = failed ? 1 : 0;
  } catch (error) {
    console.error(error);
    exitCode = 1;
  } finally {
    ipcMain.handle = oldHandle;
    if (!writeGolden) console.log(`[V69-I3A-RAW-LAYER] ${passed}/${passed + failed} 通过`);
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    app.exit(exitCode);
  }
});
