'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const BetterSqlite3 = require('better-sqlite3');
const { app } = require('electron');

function assertThrowsCode(fn, code, message) {
  assert.throws(fn, error => error && error.code === code, message);
}

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v60-review-b4-'));
  let database;
  let db1;
  let db2;
  try {
    app.setPath('userData', tempDir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(tempDir, 'review-b4.db'));
    const db = database.getDatabase();

    const { assessQuality } = require(path.join(root, 'dist', 'services', 'data-quality-gate-service'));
    const { isSteadySeries, verdictFromR } = require(path.join(root, 'dist', 'services', 'steady-state-detector'));
    const { add, cmp, dimensionKey, makeQuantity } = require(path.join(root, 'dist', 'services', 'industrial-quantity'));
    const { industrialQuantityService } = require(path.join(root, 'dist', 'services', 'industrial-quantity-service'));
    const { importPack } = require(path.join(root, 'dist', 'services', 'industry-pack-service'));

    const noData = assessQuality({ fieldCode: 'review-empty', points: [] });
    assert.strictEqual(noData.gateStatus, 'BLOCKED', '空序列必须 fail-closed');
    assert.strictEqual(noData.grade, 'D');
    const invalidTime = assessQuality({
      fieldCode: 'review-invalid-time',
      points: [{ ts: 'not-a-time', value: 1 }, { ts: 'still-not-a-time', value: 2 }],
    });
    assert.strictEqual(invalidTime.gateStatus, 'BLOCKED', '全部无效时间戳必须 fail-closed');
    assert.strictEqual(invalidTime.summary.valid, 0, '无效时间戳对应读数不得计入有效样本');

    assert.strictEqual(isSteadySeries([]).steady, false, '空序列不得判稳');
    assert.strictEqual(isSteadySeries([1, Number.NaN, 1]).steady, false, '非有限序列不得判稳');
    assert.strictEqual(verdictFromR([]).steady, false, '无可用 R 统计量不得判稳');
    assert.strictEqual(isSteadySeries(Array(30).fill(4)).steady, true, '样本充分的有限常值序列仍是退化稳态');

    const massDim = dimensionKey({ m: 1 });
    const kg = makeQuantity(1, 'kg', massDim);
    const lb = makeQuantity(1, 'lb', massDim);
    assertThrowsCode(() => add(kg, lb), 'CROSS_DIMENSION_CONVERSION', '同量纲但不同 base 单位不得直接相加');
    assertThrowsCode(() => cmp(kg, lb), 'CROSS_DIMENSION_CONVERSION', '同量纲但不同 base 单位不得直接比较');

    db1 = new BetterSqlite3(':memory:');
    db2 = new BetterSqlite3(':memory:');
    for (const fixtureDb of [db1, db2]) {
      fixtureDb.exec(`CREATE TABLE field_type_dimensions (
        standard_field_type TEXT NOT NULL, m_exp REAL NOT NULL, l_exp REAL NOT NULL,
        t_exp REAL NOT NULL, theta_exp REAL NOT NULL, dimensionless INTEGER NOT NULL, pack_id TEXT
      )`);
    }
    db1.prepare('INSERT INTO field_type_dimensions VALUES (?,?,?,?,?,?,?)').run('review-shared', 1, 0, -1, 0, 0, 'builtin');
    db2.prepare('INSERT INTO field_type_dimensions VALUES (?,?,?,?,?,?,?)').run('review-shared', 1, -1, -2, 0, 0, 'builtin');
    assert.notStrictEqual(
      industrialQuantityService.dimensionOfStandardType('review-shared', db1),
      industrialQuantityService.dimensionOfStandardType('review-shared', db2),
      '计量缓存不得跨数据库实例复用',
    );

    const now = '2026-07-27T00:00:00.000Z';
    const processCode = 'REVIEW-B4';
    const batchId = 'review-b4-batch';
    const inputCode = 'review-b4-feed';
    const outputCode = 'review-b4-product';
    db.prepare('INSERT INTO field_dictionary (field_code,field_name,unit,standard_field_type,precision_abs) VALUES (?,?,?,?,?)')
      .run(inputCode, inputCode, 'kg/h', 'flow', 0.003);
    db.prepare('INSERT INTO field_dictionary (field_code,field_name,unit,standard_field_type,precision_abs) VALUES (?,?,?,?,?)')
      .run(outputCode, outputCode, 'kg/h', 'flow', 0.003);
    db.prepare('INSERT INTO production_batches (id,process_code,batch_type,batch_no,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
      .run(batchId, processCode, 'process', 'REVIEW-B4-001', 'confirmed', now, now);

    assertThrowsCode(
      () => industrialQuantityService.fromField(inputCode, 1, 'c', db),
      'CROSS_DIMENSION_CONVERSION',
      '字段量纲与录入单位族不一致时必须阻断',
    );
    assertThrowsCode(
      () => industrialQuantityService.fromField(inputCode, 1, 'review-unknown-unit', db),
      'UNKNOWN_UNIT',
      '未知单位不得被当作 base 单位放行',
    );

    assert.strictEqual(industrialQuantityService.dimensionOfUnit('reviewflow', db), null);
    const imported = importPack(db, {
      manifest: {
        pack_id: 'review-b4-pack',
        pack_name: 'review-b4-pack',
        industry: 'test',
        version: '1.0.0',
        created_by: 'external-review',
        schema_version: 1,
      },
      payload: {
        units: [{
          unit_code: 'reviewflow',
          display_label: 'reviewflow',
          group_label: 'flow',
          dimension: 'flow',
          factor: 2,
          offset: 0,
        }],
      },
    });
    assert.strictEqual(imported.ok, true, imported.error || '行业包单位导入应成功');
    assert.ok(industrialQuantityService.dimensionOfUnit('reviewflow', db), '行业包导入后必须即时失效负缓存');

    const { reconciliationService } = require(path.join(root, 'dist', 'services', 'reconciliation-service'));
    const { mlBridgeService } = require(path.join(root, 'dist', 'services', 'ml-bridge-service'));
    const model = reconciliationService.save(null, {
      process_code: processCode,
      name: 'review-b4-balance',
      input_definition: [inputCode],
      output_definition: [outputCode],
      status: 'active',
    }, 'external-review');
    const originalReconcile = mlBridgeService.reconcile;
    let captured;
    mlBridgeService.reconcile = async payload => {
      captured = payload;
      return {
        status: 'PASSED',
        x_hat: payload.y.slice(),
        adjustments: payload.y.map(() => 0),
        eliminated: [],
      };
    };
    try {
      const result = await reconciliationService.run({
        model_id: model.id,
        batch_id: batchId,
        values: {
          [inputCode]: { value: 1, unit: 't/h', source: 'BATCH_FACT', source_record_id: 'feed:1' },
          [outputCode]: { value: null, unit: 'kg/h', source: 'BATCH_FACT', source_record_id: 'product:missing' },
        },
      });
      assert.deepStrictEqual(captured.y, [1000, 0], '对账引擎必须只接收归一后的 base 数值');
      assert.deepStrictEqual(captured.measured_mask, [true, false], 'null 必须表示未测，不得被转为实测 0');
      assert.strictEqual(result.raw_balance_error, undefined, '存在未测值时不得伪造原始平衡误差');
      const row = db.prepare('SELECT adjusted_values_json FROM reconciliation_runs WHERE id=?').get(result.run_id);
      const ledger = JSON.parse(row.adjusted_values_json);
      assert.deepStrictEqual(ledger.raw_values, [1000, null], '证据账必须保留未测 null');
      assert.strictEqual(ledger.normalized_unit, 'kg/h');
      // 不照抄实现表达式，而是用同一入口对账里存下的 evidence 段独立复算——
      // 只断言形状证明不了这个哈希算的是不是这份证据。
      const { semanticHashRef } = require(path.join(root, 'dist', 'shared', 'contracts', 'canonical-hash'));
      assert.strictEqual(
        ledger.evidence_hash,
        semanticHashRef('reconciliation.evidence-ledger', ledger.evidence),
        'evidence_hash 必须等于对 evidence 段的独立复算',
      );
    } finally {
      mlBridgeService.reconcile = originalReconcile;
    }

    db.prepare('INSERT INTO production_batches (id,process_code,batch_type,batch_no,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
      .run('review-b4-wrong-process', 'OTHER-PROCESS', 'process', 'REVIEW-B4-002', 'confirmed', now, now);
    await assert.rejects(
      () => reconciliationService.run({
        model_id: model.id,
        batch_id: 'review-b4-wrong-process',
        values: {
          [inputCode]: { value: 1, unit: 'kg/h', source: 'MANUAL_VERIFIED', source_record_id: 'wrong:1' },
          [outputCode]: { value: 1, unit: 'kg/h', source: 'MANUAL_VERIFIED', source_record_id: 'wrong:2' },
        },
      }),
      /工艺不匹配/,
      '跨工艺批次不得执行对账',
    );

    const textExtensions = new Set(['.ts', '.js', '.json', '.md', '.html', '.css', '.py', '.sql']);
    const pending = [path.join(root, 'src')];
    const nulFiles = [];
    while (pending.length) {
      const current = pending.pop();
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        const absolute = path.join(current, entry.name);
        if (entry.isDirectory()) pending.push(absolute);
        else if (textExtensions.has(path.extname(entry.name).toLowerCase()) && fs.readFileSync(absolute).includes(0)) nulFiles.push(absolute);
      }
    }
    assert.deepStrictEqual(nulFiles, [], `源码文本不得含 NUL 字节：${nulFiles.join(', ')}`);

    console.log('V6.0 external review batch 4 regression passed');
  } finally {
    try { if (db1) db1.close(); } catch (_) {}
    try { if (db2) db2.close(); } catch (_) {}
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => {
  console.error(error);
  app.exit(1);
});
