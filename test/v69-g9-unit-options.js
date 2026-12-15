'use strict';

/** V6.9 G9 · 候选单位必须和服务端实际可执行的映射一致。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const root = path.resolve(__dirname, '..');
const dir = fs.mkdtempSync(require('./helpers/qa-scratch')('E:/CogniG-scratch/v69-g9-'));
app.setPath('userData', path.join(dir, 'userData'));

app.whenReady().then(async () => {
  let passed = 0, failed = 0, exitCode = 1;
  const test = (name, run) => {
    try { run(); passed++; console.log('PASS ' + name); }
    catch (error) { failed++; console.error('FAIL ' + name + '\n' + (error.stack || error)); }
  };
  const database = require('../dist/main/database');
  try {
    const db = database.initDatabase(path.join(dir, 'g9.db'));
    const packs = require('../dist/services/industry-pack-service');
    const pack = packs.parsePackFile(fs.readFileSync(path.join(root, 'resources/industry-packs/fcc.cgpack'), 'utf8'));
    packs.importPack(db, { manifest: pack.manifest, payload: pack.payload }, { strategy: 'skip', packId: pack.manifest.pack_id });
    const decisions = new (require('../dist/services/automatic-mapping-decision-service').AutomaticMappingDecisionService)(db);
    const Confirmation = require('../dist/services/operator-mapping-confirmation-service').OperatorMappingConfirmationService;
    const confirmer = Object.create(Confirmation.prototype);
    confirmer.database = db;
    const normalize = value => String(value || '').trim().toLowerCase().replace(/℃/g, 'c').replace(/℉/g, 'f').replace(/°/g, '').replace(/²/g, '2').replace(/³/g, '3');
    const verifyChoice = (decision, index, unit) => {
      const candidate = decision.candidates[index];
      const same = normalize(unit) === normalize(candidate.field_unit);
      return confirmer.resolveMappedChoice(decision, {
        candidate_index: index,
        source_unit: unit,
        unit_action: same ? 'DIRECT' : 'CONVERT',
      });
    };

    const massField = 'fcc_raw_rm_fcc_vgo_amount';
    const preview = (unit, processCode = 'fcc') => decisions.changeCandidates({
      raw_tag: 'amount-column', source_unit: unit, sample_values: [1000],
    }, processCode);
    const indexOfMass = decision => decision.candidates.findIndex(candidate => candidate.field_code === massField);
    const checkScale = (mapping, code, unit, factor) => {
      assert.strictEqual(mapping.field_code, code);
      assert.strictEqual(mapping.source_unit, unit);
      assert.strictEqual(mapping.target_unit, 't');
      assert.strictEqual(mapping.scale_factor, factor);
      assert.strictEqual(mapping.offset_value, 0);
    };

    test('FCC_AMOUNT_OPTIONS_ONLY_EXECUTABLE', () => {
      // 独立预期来自当前包的字典和内置换算登记，不能用候选列表自身判定合法性。
      const amountFields = [
        [massField, 't'], ['fcc_raw_rm_fcc_air_amount', 'nm3'],
        ['fcc_product_prod_fcc_gasoline_amount', 't'], ['fcc_product_prod_fcc_lco_amount', 't'],
        ['fcc_product_prod_fcc_lpg_amount', 't'], ['fcc_product_prod_fcc_slurry_amount', 't'],
        ['fcc_energy_electricity_amount', 'kwh'], ['fcc_energy_steam_amount', 't'], ['fcc_energy_fuel_gas_amount', 'nm3'],
      ];
      const decision = preview(null);
      for (const [fieldCode, expectedUnit] of amountFields) {
        const field = db.prepare('SELECT unit, process_code, standard_field_type FROM field_dictionary WHERE field_code=?').get(fieldCode);
        assert.ok(field, 'FCC 字段缺失：' + fieldCode);
        assert.strictEqual(field.process_code, 'fcc');
        assert.strictEqual(normalize(field.unit), expectedUnit);
        const index = decision.candidates.findIndex(candidate => candidate.field_code === fieldCode);
        assert.ok(index >= 0, '没有字段候选：' + fieldCode);
        const candidate = decision.candidates[index];
        assert.strictEqual(candidate.field_process_code, 'fcc');
        const options = candidate.unit_options || [];
        const offered = unit => options.some(option => normalize(option.unit_code) === normalize(unit));
        assert.ok(offered(field.unit), fieldCode + ' 必须保留规范单位 ' + field.unit);
        for (const option of options) {
          assert.doesNotThrow(() => verifyChoice(decision, index, option.unit_code),
            fieldCode + ' 展示了服务端不能提交的单位 ' + option.unit_code);
        }
        if (expectedUnit === 't') {
          assert.strictEqual(field.standard_field_type, 'mass', fieldCode);
          for (const [unit, factor] of [['kg', 0.001], ['g', 0.000001]]) {
            assert.ok(offered(unit), fieldCode + ' 缺少已登记质量单位 ' + unit);
            checkScale(verifyChoice(decision, index, unit), fieldCode, unit, factor);
          }
        }
        const invalid = expectedUnit === 't' ? ['Nm³', 'kWh'] : ['kg', 'g', 'Nm³', 'kWh'];
        for (const unit of [...invalid, 'm', 'g9_unknown']) {
          if (normalize(unit) === expectedUnit) continue;
          assert.ok(!offered(unit), fieldCode + ' 不得展示 ' + unit);
          assert.throws(() => verifyChoice(decision, index, unit),
            { errorCode: 'OPERATOR_MAPPING_UNIT_NOT_REGISTERED' }, fieldCode + ' 必须拒绝 ' + unit);
        }
      }
    });

    test('FCC_DECLARED_MASS_EXACT_CONVERSION', () => {
      for (const [unit, factor] of [['t', 1], ['kg', 0.001], ['g', 0.000001]]) {
        const decision = preview(unit);
        const index = indexOfMass(decision);
        assert.ok(index >= 0, '质量候选缺失：' + unit);
        assert.strictEqual(decision.disposition, 'NEEDS_CONFIRMATION');
        assert.strictEqual(decision.applied_mapping, null);
        const mapping = verifyChoice(decision, index, unit);
        checkScale(mapping, massField, unit, factor);
        if (unit === 'kg') assert.strictEqual(1000 * mapping.scale_factor + mapping.offset_value, 1);
      }
    });

    test('FCC_UNREGISTERED_DIMENSION_REJECTS_CONVERSION', () => {
      // 只在临时库撤掉量纲，保留同一字段、图谱、规范单位和已登记 kg/t，排除因候选缺失而误绿。
      const quantities = require('../dist/services/industrial-quantity-service').industrialQuantityService;
      const prior = preview('kg');
      const index = indexOfMass(prior);
      assert.ok(index >= 0);
      db.exec('SAVEPOINT g9_dimension');
      try {
        assert.strictEqual(db.prepare("UPDATE field_dictionary SET standard_field_type=NULL WHERE field_code=? AND process_code='fcc' AND standard_field_type='mass'").run(massField).changes, 1);
        quantities.clearCache();
        const direct = preview('t');
        assert.ok(indexOfMass(direct) >= 0);
        checkScale(verifyChoice(direct, indexOfMass(direct), 't'), massField, 't', 1);
        assert.strictEqual(indexOfMass(preview('kg')), -1, '无字段量纲时不得提供换算候选');
        const manual = preview(null);
        const current = indexOfMass(manual);
        assert.ok(current >= 0);
        assert.throws(() => verifyChoice(manual, current, 'kg'), { errorCode: 'OPERATOR_MAPPING_UNIT_NOT_REGISTERED' });
        assert.throws(() => verifyChoice(prior, index, 'kg'), { errorCode: 'OPERATOR_MAPPING_CONVERSION_UNAVAILABLE' });
      } finally {
        db.exec('ROLLBACK TO g9_dimension; RELEASE g9_dimension');
        quantities.clearCache();
      }
    });

    test('FCC_REJECTS_FOREIGN_DIMENSION_AND_PROCESS', () => {
      const current = preview('kg');
      const index = indexOfMass(current);
      assert.ok(index >= 0);
      assert.strictEqual(indexOfMass(preview('m')), -1, '长度不得换算为质量');
      assert.strictEqual(indexOfMass(preview('g9_unknown')), -1, '未登记单位不得换算');
      const other = preview('kg', 'g9_other_process');
      assert.strictEqual(other.disposition, 'BLOCKED');
      assert.strictEqual(indexOfMass(other), -1, '其他工艺不得带出当前工艺质量字段');
      // 复用原工艺的有效索引直接过服务端校验，不让测试 helper 先抛 TypeError。
      assert.throws(() => confirmer.resolveMappedChoice(other, {
        candidate_index: index, source_unit: 'kg', unit_action: 'CONVERT',
      }), { errorCode: 'OPERATOR_MAPPING_CANDIDATE_INVALID' });
    });

    test('FCC_DENSITY_CANDIDATE_MATCHES_REGISTERED_CONVERSION', () => {
      const decision = decisions.changeCandidates({ raw_tag: 'density-column', source_unit: null, sample_values: [0.91] }, 'fcc');
      const index = decision.candidates.findIndex(candidate => candidate.field_code === 'fcc_prod_lco_density');
      assert.ok(index >= 0, '缺少 FCC LCO 密度候选');
      const candidate = decision.candidates[index];
      const normalizedRows = db.prepare(`SELECT c.from_unit, c.to_unit, c.factor, c.offset, c.dimension
        FROM unit_conversions c WHERE c.dimension='density' ORDER BY c.from_unit`).all();
      assert.ok(normalizedRows.some(row => normalize(row.from_unit) === 'kg/m3'),
        'FCC 安装库应有规范化 kg/m3 密度换算登记');
      const option = (candidate.unit_options || []).find(item => normalize(item.unit_code) === 'kg/m3');
      assert.ok(option, '有已登记并可执行的 kg/m3 → g/cm3 换算时，更正候选必须列出该单位');
      const mapping = verifyChoice(decision, index, option.unit_code);
      assert.ok(Math.abs(mapping.scale_factor - 0.001) < 1e-12, `kg/m3→g/cm3 系数错误：${mapping.scale_factor}`);
      assert.strictEqual(mapping.offset_value, 0);
    });

    exitCode = failed ? 1 : 0;
  } catch (error) { console.error(error); }
  finally {
    console.log(`[V69-G9-UNIT-OPTIONS] ${passed}/${passed + failed} passed`);
    try { database.closeDatabase(); } catch { /* teardown only */ }
    try { await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
    catch (error) { console.error('FAIL G9_SCRATCH_CLEANUP', error); exitCode = 1; }
    app.exit(exitCode);
  }
});
