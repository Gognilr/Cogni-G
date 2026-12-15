'use strict';

/** G11: fixed receipt sets must derive the same canonical values/conflicts in any replay order. */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const Module = require('module');

const root = process.env.COGNIG_REPO_ROOT || path.resolve(__dirname, '..');
const scratch = require('./helpers/qa-scratch')('E:/CogniG-scratch/v69-luna-g11-20261017');
const sampleTime = '2026-06-01T00:00:00';
let passed = 0, failed = 0;

// Mutation probes compile a private in-memory variant of the current dist module.
// They never edit source or build output, so they are safe while another task uses dist.
const mutation = process.env.G11_REPOSITORY_MUTATION;
if (mutation) {
  const targets = {
    'g11-minbatch-reverse': ['historian-compact-observation-writer.js',
      'candidates.find(c => !excluded.has(`${c.batch_id}\\u0000${c.candidate_value}`))',
      '[...candidates].reverse().find(c => !excluded.has(`${c.batch_id}\\u0000${c.candidate_value}`))'],
    'g11-delete-no-rejudge': ['historian-compact-observation-writer.js',
      'if (count.get(key.fieldId, key.sampledSecond).n)\n            rebuildObservation(db, key);',
      "if (count.get(key.fieldId, key.sampledSecond).n) {\n            db.prepare('DELETE FROM historian_observation_sources WHERE field_id=? AND sampled_second=? AND batch_id=?').run(key.fieldId, key.sampledSecond, batchId);\n        }"],
    'g11-rejected-source-unfiltered': ['historian-compact-observation-writer.js',
      'if (candidate.candidate_value === winner.candidate_value && !excluded.has(`${candidate.batch_id}\\u0000${candidate.candidate_value}`))',
      'if (candidate.candidate_value === winner.candidate_value)']
  };
  const spec = targets[mutation];
  if (!spec) throw new Error(`unknown G11_REPOSITORY_MUTATION: ${mutation}`);
  const extension = Module._extensions['.js'];
  Module._extensions['.js'] = function(loaded, filename) {
    if (path.basename(filename) !== spec[0]) return extension(loaded, filename);
    const original = fs.readFileSync(filename, 'utf8');
    const count = original.split(spec[1]).length - 1;
    if (count !== 1) throw new Error(`${mutation}: expected exactly one in-memory anchor, found ${count}`);
    loaded._compile(original.replace(spec[1], spec[2]), filename);
    console.log(`IN_MEMORY_MUTATION ${mutation} ${spec[0]}`);
  };
}
function check(name, fn) {
  try { fn(); passed++; console.log(`PASS ${name}`); }
  catch (error) { failed++; console.error(`FAIL ${name}\n${error && error.stack || error}`); }
}

app.whenReady().then(() => {
  fs.mkdirSync(scratch, { recursive: true });
  const userData = path.join(scratch, 'g11-red-userdata');
  const resolvedScratch = path.resolve(scratch).toLowerCase() + path.sep;
  const resolvedUserData = path.resolve(userData).toLowerCase() + path.sep;
  if (!resolvedUserData.startsWith(resolvedScratch)) throw new Error('G11 scratch DB 路径越界');
  fs.rmSync(userData, { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  app.setPath('userData', userData);
  const database = require(path.join(root, 'dist/main/database'));
  const db = database.initDatabase(path.join(userData, 'g11-red.db'));
  const packSvc = require(path.join(root, 'dist/services/industry-pack-service'));
  const pack = packSvc.parsePackFile(fs.readFileSync(path.join(root, 'resources/industry-packs/fcc.cgpack'), 'utf8'));
  packSvc.importPack(db, { manifest: pack.manifest, payload: pack.payload }, { strategy: 'skip', packId: pack.manifest.pack_id });
  const receiptSvc = require(path.join(root, 'dist/services/import-receipt-service'));
  const raw = require(path.join(root, 'dist/services/historian-raw-layer'));
  const observation = require(path.join(root, 'dist/services/observation-ingestion-service'));
  const createReader = require(path.join(root, 'dist/services/authorized-historian-reader')).createProcessHistorianReader;
  const historian = require(path.join(root, 'dist/services/historian-import-service')).historianImportService;

  function batch(name, letter) {
    const batchId = receiptSvc.writeImportReceipt({ fileName: `${name}.csv`, fileSha256: crypto.createHash('sha256').update(`${name}:${letter}`).digest('hex'), rowCount: 2,
      timeFrom: sampleTime, timeTo: sampleTime, status: 'imported', importedBy: 'G11 fixture', processCode: 'fcc',
      sourceDeclaredBy: 'G11 fixture', sourceDeclaredAt: new Date().toISOString(), dataOrigin: 'IMPORTED' }, db);
    db.prepare("INSERT INTO historian_receipt_bindings(batch_id,reason,created_at) VALUES(?,'IMPORT',?)")
      .run(batchId,new Date().toISOString());
    return batchId;
  }
  function write(batchId, tag, column, value, at = sampleTime) {
    raw.writeRawColumn(db, batchId, { tag, columnIndex: column }, [{ sampledAt: at, value }]);
  }
  function derive(batchId, tags, fields) {
    const byTag = new Map(tags.map(({ tag, field }) => [tag, { field_code: field, scale: 1, offset: 0 }]));
    const binding = { byTag, ignored: new Set() };
    return db.transaction(() => raw.deriveReceiptFields(db, batchId, binding, new Set(fields)))();
  }
  function point(field, at = sampleTime) {
    return createReader(db, { processCode: 'fcc', purpose: 'display' })
      .readFieldSeries({ fieldCode: field, start: at, end: at, pageSize: 10 }).points[0] || null;
  }
  function snapshot(field, at = sampleTime) {
    const row = point(field, at);
    return {
      value: row?.value ?? null,
      sources: row ? row.sources.map(source => source.receiptId).sort((a,b)=>a-b) : [],
      conflicts: db.prepare(`SELECT existing_value,incoming_value,existing_batch,incoming_batch,status
        FROM historian_observation_conflicts WHERE field_code=? AND sampled_at=? ORDER BY status,existing_batch,incoming_batch,incoming_value`)
        .all(field, at),
    };
  }

  try {
    const low = batch('fixed-low', 'a');
    const high = batch('fixed-high', 'b');
    assert.ok(low < high, '测试固定回执身份必须满足 low batch_id < high batch_id');
    // The same two receipt IDs and values are replayed in opposite orders, on two real FCC fields.
    write(low, 'LOW-TEMP', 1, 10); write(high, 'HIGH-TEMP', 1, 20);
    write(low, 'LOW-PRESS', 2, 10); write(high, 'HIGH-PRESS', 2, 20);
    derive(low, [{ tag: 'LOW-TEMP', field: 'fcc_feed_preheat_temp' }], ['fcc_feed_preheat_temp']);
    derive(high, [{ tag: 'HIGH-TEMP', field: 'fcc_feed_preheat_temp' }], ['fcc_feed_preheat_temp']);
    const fixedReadingBefore = snapshot('fcc_feed_preheat_temp');
    derive(high, [{ tag: 'HIGH-PRESS', field: 'fcc_stab_pressure' }], ['fcc_stab_pressure']);
    derive(low, [{ tag: 'LOW-PRESS', field: 'fcc_stab_pressure' }], ['fcc_stab_pressure']);
    derive(low, [{ tag: 'LOW-TEMP', field: 'fcc_feed_preheat_temp' }], ['fcc_feed_preheat_temp']);
    check('G11_FIXED_RECEIPT_SET_REPLAY_ORDER_INDEPENDENT', () => {
      assert.strictEqual(snapshot('fcc_feed_preheat_temp').value, 10, '最小 batch_id 必须胜出');
      assert.deepStrictEqual(snapshot('fcc_stab_pressure'), snapshot('fcc_feed_preheat_temp'),
        '固定 receipt IDs 下反向重放的规范值、真实来源和冲突必须相同');
      assert.strictEqual(snapshot('fcc_feed_preheat_temp').value, fixedReadingBefore.value,
        '同键新增另一回执贡献不得改变当前规范读数');
    });

    // Numeric ordering is only a stable tie-break inside a receipt; the other value remains an OPEN conflict.
    const self = batch('same-receipt-two-values', 'c');
    write(self, 'SELF-HIGH-TEMP', 1, 90); write(self, 'SELF-LOW-TEMP', 2, 80);
    write(self, 'SELF-LOW-RXN', 3, 80); write(self, 'SELF-HIGH-RXN', 4, 90);
    derive(self, [{ tag: 'SELF-HIGH-TEMP', field: 'fcc_riser_outlet_temp' }, { tag: 'SELF-LOW-TEMP', field: 'fcc_riser_outlet_temp' }], ['fcc_riser_outlet_temp']);
    derive(self, [{ tag: 'SELF-LOW-RXN', field: 'fcc_rxn_temp' }, { tag: 'SELF-HIGH-RXN', field: 'fcc_rxn_temp' }], ['fcc_rxn_temp']);
    check('G11_SAME_RECEIPT_NUMERIC_TIE_BREAK_RETAINS_CONFLICT', () => {
      assert.strictEqual(snapshot('fcc_riser_outlet_temp').value, 80, '同回执多值按数值升序稳定选择');
      assert.strictEqual(snapshot('fcc_rxn_temp').value, 80, '同回执反向列顺序不得改变选择');
      for (const field of ['fcc_riser_outlet_temp', 'fcc_rxn_temp']) {
        assert.strictEqual(db.prepare(`SELECT COUNT(*) n FROM historian_observation_conflicts WHERE field_code=? AND sampled_at=?
          AND incoming_batch=? AND incoming_value=90 AND status='OPEN'`).get(field, sampleTime, self).n, 1,
          '未胜出的同回执候选仍须成为可见冲突');
      }
    });

    // Removing the original winner must promote the other active receipt's true value.
    const revokeLow = batch('revoke-low', 'd'); const revokeHigh = batch('revoke-high', 'e');
    write(revokeLow, 'REVOKE-LOW', 1, 30); write(revokeHigh, 'REVOKE-HIGH', 1, 40);
    derive(revokeLow, [{ tag: 'REVOKE-LOW', field: 'fcc_prod_gasoline_ron' }], ['fcc_prod_gasoline_ron']);
    derive(revokeHigh, [{ tag: 'REVOKE-HIGH', field: 'fcc_prod_gasoline_ron' }], ['fcc_prod_gasoline_ron']);
    const winnerBeforeDelete = snapshot('fcc_prod_gasoline_ron');
    historian.deleteBatch(revokeLow);
    check('G11_DELETE_WINNER_PROMOTES_REMAINING_VALUE', () => {
      assert.strictEqual(winnerBeforeDelete.value, 30, '删除前低编号值胜出');
      assert.strictEqual(snapshot('fcc_prod_gasoline_ron').value, 40, '删除winner回执后保留回执的原冲突值必须扶正');
      assert.deepStrictEqual(snapshot('fcc_prod_gasoline_ron').sources, [revokeHigh]);
      assert.strictEqual(snapshot('fcc_prod_gasoline_ron').conflicts.filter(row => row.status === 'OPEN').length, 0,
        '冲突另一方删除后不可留悬挂OPEN行');
    });

    // For equal candidates, deleting the representative batch must repoint both projection and sources.
    const sameLow = batch('same-low', 'f'); const sameHigh = batch('same-high', '0');
    write(sameLow, 'SAME-LOW', 1, 55); write(sameHigh, 'SAME-HIGH', 1, 55);
    derive(sameLow, [{ tag: 'SAME-LOW', field: 'fcc_cat_to_oil' }], ['fcc_cat_to_oil']);
    derive(sameHigh, [{ tag: 'SAME-HIGH', field: 'fcc_cat_to_oil' }], ['fcc_cat_to_oil']);
    historian.deleteBatch(sameLow);
    check('G11_DELETE_EQUAL_VALUE_WINNER_REPOINTS_SOURCE', () => {
      assert.strictEqual(point('fcc_cat_to_oil')?.value, 55);
      assert.deepStrictEqual(snapshot('fcc_cat_to_oil').sources, [sameHigh],
        '规范同值来源须切换到仍有效的同值回执');
      assert.deepStrictEqual(snapshot('fcc_cat_to_oil').sources, [sameHigh]);
    });

    // Current service decision is explicit; a valid decision must not be replaced by default ordering.
    const decisionLow = batch('decision-low', '1'); const decisionHigh = batch('decision-high', '2');
    write(decisionLow, 'DECISION-LOW', 1, 100); write(decisionHigh, 'DECISION-HIGH', 1, 110);
    derive(decisionLow, [{ tag: 'DECISION-LOW', field: 'fcc_rm_vgo_density' }], ['fcc_rm_vgo_density']);
    derive(decisionHigh, [{ tag: 'DECISION-HIGH', field: 'fcc_rm_vgo_density' }], ['fcc_rm_vgo_density']);
    const decision = db.prepare(`SELECT conflict_id FROM historian_observation_conflicts WHERE field_code='fcc_rm_vgo_density'
      AND sampled_at=? AND status='OPEN' AND incoming_batch=?`).get(sampleTime, decisionHigh);
    observation.resolveObservationConflict(db, decision.conflict_id, 'RESOLVED_REPLACE', 'G11 operator', '人工指定后值');
    derive(decisionLow, [{ tag: 'DECISION-LOW', field: 'fcc_rm_vgo_density' }], ['fcc_rm_vgo_density']);
    check('G11_VALID_MANUAL_REPLACE_PRESERVED', () => {
      assert.strictEqual(snapshot('fcc_rm_vgo_density').value, 110, '有效的 REPLACE 裁决须优先于默认 batch_id winner');
      assert.strictEqual(db.prepare(`SELECT COUNT(*) AS n FROM historian_observation_conflicts
        WHERE field_code='fcc_rm_vgo_density' AND sampled_at=? AND status='OPEN'`).get(sampleTime).n, 0,
      '采纳新值后旧回执不得以反向组合重生同一冲突');
      assert.strictEqual(db.prepare('SELECT status FROM historian_observation_conflicts WHERE conflict_id=?').get(decision.conflict_id).status,
        'RESOLVED_REPLACE', '重判不得改写已裁决历史行');
    });

    check('V70_SAME_COLUMN_SECOND_RETAINS_LAST_AND_KEEPS_RAW_HISTORY', () => {
      const id = batch('same-column-last', '87');
      const first = '2026-06-01T08:00:00';
      const second = '2026-06-01T08:00:01';
      raw.writeRawColumn(db, id, { tag: 'SAME-COLUMN', columnIndex: 50 }, [
        { sampledAt: first, value: 10 }, { sampledAt: first, value: 12 },
        { sampledAt: second, value: 30 }, { sampledAt: first, value: 14 },
      ]);
      const result = derive(id, [{ tag: 'SAME-COLUMN', field: 'fcc_rm_vgo_density' }], ['fcc_rm_vgo_density']);
      assert.strictEqual(result.collapsed, 2);
      assert.strictEqual(point('fcc_rm_vgo_density', first).value, 14);
      assert.deepStrictEqual(point('fcc_rm_vgo_density', first).openConflicts, []);
      assert.deepStrictEqual(raw.readRawReadings(db, id).map(reading => reading.value), [10, 12, 30, 14]);
    });

    check('V70_NEAR_EQUAL_ROUNDING_DOES_NOT_REPORT_CONFLICT', () => {
      const base = batch('rounding-base', '88');
      const near = batch('rounding-near', '89');
      const at = '2026-06-01T08:00:02';
      write(base, 'ROUND', 51, 100, at);
      write(near, 'ROUND', 51, 100.00000001, at);
      derive(base, [{ tag: 'ROUND', field: 'fcc_rm_vgo_density' }], ['fcc_rm_vgo_density']);
      assert.strictEqual(derive(near, [{ tag: 'ROUND', field: 'fcc_rm_vgo_density' }], ['fcc_rm_vgo_density']).conflicts, 0);
      assert.deepStrictEqual(point('fcc_rm_vgo_density', at).openConflicts, []);
    });
    historian.deleteBatch(decisionHigh);
    check('G11_INVALIDATED_MANUAL_DECISION_FALLS_BACK_WITH_HISTORY_RETAINED', () => {
      assert.strictEqual(snapshot('fcc_rm_vgo_density').value, 100, 'REPLACE 依赖来源已删除后，回退到仍有效候选');
      assert.strictEqual(db.prepare('SELECT status FROM historian_observation_conflicts WHERE conflict_id=?').get(decision.conflict_id).status,
        'RESOLVED_REPLACE', '来源删除使裁决失效但不得删除历史裁决行');
    });

    // A still-valid REJECTED candidate must never back a later equal-valued replacement.
    const rejectA=batch('reject-A','9'), rejectB=batch('reject-B','8'), rejectC=batch('reject-C','7');
    const rejectTime='2026-06-01T03:00:00';
    write(rejectA,'REJECT-A',21,10,rejectTime); write(rejectB,'REJECT-B',22,20,rejectTime); write(rejectC,'REJECT-C',23,20,rejectTime);
    derive(rejectA,[{tag:'REJECT-A',field:'fcc_feed_preheat_temp'}],['fcc_feed_preheat_temp']);
    derive(rejectB,[{tag:'REJECT-B',field:'fcc_feed_preheat_temp'}],['fcc_feed_preheat_temp']);
    const rejectedB=db.prepare(`SELECT conflict_id FROM historian_observation_conflicts WHERE field_code='fcc_feed_preheat_temp' AND sampled_at=?
      AND status='OPEN' AND incoming_batch=?`).get(rejectTime,rejectB);
    observation.resolveObservationConflict(db,rejectedB.conflict_id,'REJECTED','G11 operator','B候选被驳回');
    derive(rejectC,[{tag:'REJECT-C',field:'fcc_feed_preheat_temp'}],['fcc_feed_preheat_temp']);
    const chooseC=db.prepare(`SELECT conflict_id FROM historian_observation_conflicts WHERE field_code='fcc_feed_preheat_temp' AND sampled_at=?
      AND status='OPEN' AND incoming_batch=?`).get(rejectTime,rejectC);
    observation.resolveObservationConflict(db,chooseC.conflict_id,'RESOLVED_REPLACE','G11 operator','选择C');
    const rejectedPoint=point('fcc_feed_preheat_temp',rejectTime);
    check('G11_REJECTED_SOURCE_NOT_CANONICAL_BACKING',()=>{
      assert.strictEqual(rejectedPoint.value,20);
      assert.deepStrictEqual(rejectedPoint.sources.map(source=>source.receiptId),[rejectC], 'REJECTED B不得因与C同值成为来源');
      assert.strictEqual(db.prepare('SELECT status FROM historian_observation_conflicts WHERE conflict_id=?').get(rejectedB.conflict_id).status,'REJECTED');
    });

    // Conflict IDs, not millisecond timestamps, order successive valid manual choices.
    const sequenceA=batch('sequence-A','6'), sequenceB=batch('sequence-B','5'), sequenceC=batch('sequence-C','4');
    const sequenceTime='2026-06-01T04:00:00';
    write(sequenceA,'SEQUENCE-A',24,30,sequenceTime); write(sequenceB,'SEQUENCE-B',25,40,sequenceTime);
    derive(sequenceA,[{tag:'SEQUENCE-A',field:'fcc_stab_pressure'}],['fcc_stab_pressure']);
    derive(sequenceB,[{tag:'SEQUENCE-B',field:'fcc_stab_pressure'}],['fcc_stab_pressure']);
    const keepDecision=db.prepare(`SELECT conflict_id FROM historian_observation_conflicts WHERE field_code='fcc_stab_pressure' AND sampled_at=?
      AND status='OPEN' AND incoming_batch=?`).get(sequenceTime,sequenceB);
    observation.resolveObservationConflict(db,keepDecision.conflict_id,'RESOLVED_KEEP','G11 operator','先保留A');
    db.prepare('UPDATE historian_observation_conflicts SET resolved_at=? WHERE conflict_id=?').run('2026-06-01T00:00:00.000Z',keepDecision.conflict_id);
    write(sequenceC,'SEQUENCE-C',26,50,sequenceTime);
    derive(sequenceC,[{tag:'SEQUENCE-C',field:'fcc_stab_pressure'}],['fcc_stab_pressure']);
    const replaceDecision=db.prepare(`SELECT conflict_id FROM historian_observation_conflicts WHERE field_code='fcc_stab_pressure' AND sampled_at=?
      AND status='OPEN' AND incoming_batch=?`).get(sequenceTime,sequenceC);
    observation.resolveObservationConflict(db,replaceDecision.conflict_id,'RESOLVED_REPLACE','G11 operator','随后改选B');
    db.prepare('UPDATE historian_observation_conflicts SET resolved_at=? WHERE conflict_id=?').run('2026-06-01T00:00:00.000Z',replaceDecision.conflict_id);
    derive(sequenceA,[{tag:'SEQUENCE-A',field:'fcc_stab_pressure'}],['fcc_stab_pressure']);
    check('G11_LATEST_MANUAL_DECISION_WINS_WITH_SAME_MILLISECOND',()=>{
      assert.ok(replaceDecision.conflict_id>keepDecision.conflict_id);
      assert.strictEqual(snapshot('fcc_stab_pressure',sequenceTime).value,50,'后续 REPLACE 必须压过较早 KEEP，即使resolved_at相同');
      assert.deepStrictEqual(snapshot('fcc_stab_pressure',sequenceTime).sources,[sequenceC]);
    });

    // Re-derive one key as explicitly ignored. Only this touched empty key may be collected.
    const ignored = batch('ignored-rederive', '3');
    const other = batch('unrelated-retained', '4');
    const ignoredTime = '2026-06-01T05:00:00';
    write(ignored, 'IGNORED-TAG', 8, 77, ignoredTime);
    write(other, 'UNRELATED-TAG', 9, 88);
    derive(ignored, [{ tag: 'IGNORED-TAG', field: 'fcc_main_frac_top_temp' }], ['fcc_main_frac_top_temp']);
    derive(other, [{ tag: 'UNRELATED-TAG', field: 'fcc_feed_preheat_temp' }], ['fcc_feed_preheat_temp']);
    const preservedUnrelated = snapshot('fcc_feed_preheat_temp');
    db.transaction(() => raw.deriveReceiptFields(db, ignored, { byTag: new Map(), ignored: new Set(['IGNORED-TAG']) }, new Set(['fcc_main_frac_top_temp'])))();
    check('G11_REDERIVE_PRUNES_ONLY_TOUCHED_EMPTY_KEY', () => {
      assert.strictEqual(point('fcc_main_frac_top_temp',ignoredTime), null, '明确忽略后原贡献key应回收');
      assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM historian_observation_conflicts WHERE field_code='fcc_main_frac_top_temp' AND sampled_at=? AND status='OPEN'")
        .get(ignoredTime).n, 0, '空key不能遗留OPEN冲突');
      assert.deepStrictEqual(snapshot('fcc_feed_preheat_temp'), preservedUnrelated, '无关有效字段规范读数必须不变');
    });

    // The real demo-clean path must remove a pack receipt's winner and promote a real FCC receipt.
    const demoWinner = batch('demo-winner', '5'); const realRemain = batch('real-remain', '6');
    db.prepare("UPDATE historian_import_batches SET pack_id='builtin-needle-coke-demo',data_origin='SYNTHETIC_DEMO' WHERE batch_id=?").run(demoWinner);
    const demoTime = '2026-06-01T01:00:00';
    write(demoWinner, 'DEMO-WINNER', 10, 31, demoTime); write(realRemain, 'REAL-REMAIN', 11, 32, demoTime);
    derive(demoWinner, [{ tag: 'DEMO-WINNER', field: 'fcc_prod_gasoline_ron' }], ['fcc_prod_gasoline_ron']);
    derive(realRemain, [{ tag: 'REAL-REMAIN', field: 'fcc_prod_gasoline_ron' }], ['fcc_prod_gasoline_ron']);
    check('G11_DEMO_WINNER_BEFORE_CLEAR', () => assert.strictEqual(snapshot('fcc_prod_gasoline_ron',demoTime).value, 31));
    const cleared = require(path.join(root, 'dist/services/demo-data-service')).demoDataService.clearNeedleCokeDemoData();
    check('G11_CLEAR_DEMO_PROMOTES_REAL_RECEIPT', () => {
      assert.ok(cleared && cleared.pack_id === 'builtin-needle-coke-demo', '必须经正式 demoDataService 清理接口');
      assert.strictEqual(snapshot('fcc_prod_gasoline_ron',demoTime).value, 32, '清演示winner后真实回执的候选值必须扶正');
      assert.deepStrictEqual(snapshot('fcc_prod_gasoline_ron',demoTime).sources, [realRemain]);
      assert.ok(db.prepare('SELECT 1 FROM historian_import_batches WHERE batch_id=?').get(realRemain), '真实来源回执必须保留');
    });

    const syntheticWinner = batch('synthetic-winner', '7'); const syntheticReal = batch('synthetic-real', '8');
    const syntheticTime = '2026-06-01T02:00:00';
    db.prepare("UPDATE historian_import_batches SET pack_id='v65-needle-coke-3y',data_origin='SYNTHETIC_DEMO' WHERE batch_id=?").run(syntheticWinner);
    write(syntheticWinner, 'SYNTHETIC-WINNER', 12, 41, syntheticTime);
    write(syntheticReal, 'SYNTHETIC-REAL', 13, 42, syntheticTime);
    derive(syntheticWinner, [{ tag: 'SYNTHETIC-WINNER', field: 'fcc_prod_gasoline_ron' }], ['fcc_prod_gasoline_ron']);
    derive(syntheticReal, [{ tag: 'SYNTHETIC-REAL', field: 'fcc_prod_gasoline_ron' }], ['fcc_prod_gasoline_ron']);
    const rejected = db.prepare(`SELECT conflict_id FROM historian_observation_conflicts WHERE field_code='fcc_prod_gasoline_ron'
      AND sampled_at=? AND incoming_batch=? AND status='OPEN'`).get(syntheticTime,syntheticReal);
    observation.resolveObservationConflict(db,rejected.conflict_id,'REJECTED','G11 operator','仅驳回该incoming候选');
    const frozenDecision = db.prepare(`SELECT conflict_id,status,existing_batch,incoming_batch FROM historian_observation_conflicts WHERE conflict_id=?`)
      .get(rejected.conflict_id);
    const syntheticPointBefore = snapshot('fcc_prod_gasoline_ron',syntheticTime);
    const syntheticReceiptBefore = db.prepare('SELECT batch_id,pack_id,data_origin FROM historian_import_batches WHERE batch_id=?').get(syntheticWinner);
    check('G11_SYNTHETIC_DEMO_WINNER_MARKED_BEFORE_CLEAR', () => {
      assert.strictEqual(syntheticPointBefore.value,41);
      assert.ok(syntheticPointBefore.sources.includes(syntheticWinner), '当前展示读口应列出演示winner作为来源');
      assert.strictEqual(syntheticReceiptBefore.pack_id, 'v65-needle-coke-3y');
      assert.strictEqual(frozenDecision.status,'REJECTED');
    });
    const syntheticClear = require(path.join(root, 'dist/services/demo-data-service')).demoDataService.clearSyntheticSeedData('v65-needle-coke-3y');
    check('G11_SYNTHETIC_CLEAR_PROMOTES_REAL_AND_PRESERVES_RESOLVED_AUDIT', () => {
      assert.ok(syntheticClear && syntheticClear.pack_id === 'v65-needle-coke-3y');
      const promoted = snapshot('fcc_prod_gasoline_ron',syntheticTime);
      assert.strictEqual(promoted.value,42);
      assert.deepStrictEqual(promoted.sources,[syntheticReal], 'canonical source must follow the remaining real candidate');
      assert.deepStrictEqual(db.prepare('SELECT conflict_id,status,existing_batch,incoming_batch FROM historian_observation_conflicts WHERE conflict_id=?')
        .get(rejected.conflict_id),frozenDecision,'resolved audit and original deleted receipt number must remain unchanged');
      assert.ok(db.prepare('SELECT 1 FROM historian_import_batches WHERE batch_id=?').get(syntheticReal));
    });
  } finally {
    try { database.closeDatabase(); } catch { /* close if exported by this database version */ }
  }
  console.log(`[V69-G11] ${passed} passed / ${failed} failed`);
  app.exit(failed ? 1 : 0);

  function ingestObservationForDecision(batchId, field, value) {
    observation.ingestObservations(db, batchId, [{ fieldCode: field, sampledAt: sampleTime, value }]);
  }
}).catch(error => { console.error(error && error.stack || error); app.exit(1); });
