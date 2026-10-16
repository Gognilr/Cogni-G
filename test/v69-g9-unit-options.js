'use strict';

/** V6.9 G9 · 候选单位必须和服务端实际可执行的映射一致。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const root = path.resolve(__dirname, '..');
const dir = fs.mkdtempSync('E:/CogniG-scratch/v69-g9-');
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

    test('FCC_AMOUNT_OPTIONS_ONLY_EXECUTABLE', () => {
      const amountFields = [
        'fcc_raw_rm_fcc_vgo_amount', 'fcc_raw_rm_fcc_air_amount',
        'fcc_product_prod_fcc_gasoline_amount', 'fcc_product_prod_fcc_lco_amount',
        'fcc_product_prod_fcc_lpg_amount', 'fcc_product_prod_fcc_slurry_amount',
        'fcc_energy_electricity_amount', 'fcc_energy_steam_amount', 'fcc_energy_fuel_gas_amount',
      ];
      for (const fieldCode of amountFields) {
        const field = db.prepare('SELECT unit FROM field_dictionary WHERE field_code=?').get(fieldCode);
        assert.ok(field, `FCC 字段缺失：${fieldCode}`);
        const decision = decisions.changeCandidates({ raw_tag: 'amount-column', source_unit: null, sample_values: [1] }, 'fcc');
        const index = decision.candidates.findIndex(candidate => candidate.field_code === fieldCode);
        assert.ok(index >= 0, `没有字段候选：${fieldCode}`);
        const candidate = decision.candidates[index];
        const options = candidate.unit_options || [];
        assert.ok(options.some(option => normalize(option.unit_code) === normalize(field.unit)), `${fieldCode} 必须保留规范单位 ${field.unit}`);
        for (const option of options) {
          assert.doesNotThrow(() => verifyChoice(decision, index, option.unit_code),
            `${fieldCode} 展示了服务端不能提交的单位 ${option.unit_code}`);
        }
        for (const fakeUnit of ['kg', 'g', 'Nm³', 'kWh']) {
          if (normalize(fakeUnit) === normalize(field.unit)) continue;
          assert.throws(() => verifyChoice(decision, index, fakeUnit), undefined,
            `${fieldCode} 伪造提交必须由服务端拒绝：${fakeUnit}`);
        }
      }
    });

    test('FCC_DECLARED_AMOUNT_UNIT_CONVERSION_BLOCKED', () => {
      const directDecision = decisions.changeCandidates({ raw_tag: 'amount-column', source_unit: 't', sample_values: [1] }, 'fcc');
      const directIndex = directDecision.candidates.findIndex(candidate => candidate.field_code === 'fcc_raw_rm_fcc_vgo_amount');
      assert.ok(directIndex >= 0, '同单位 DIRECT 的 VGO 用量候选必须保留');
      assert.doesNotThrow(() => verifyChoice(directDecision, directIndex, 't'), 'FCC_AMOUNT_DIRECT_IDENTITY_REMAINS_ALLOWED');

      const convertedDecision = decisions.changeCandidates({ raw_tag: 'amount-column', source_unit: 'kg', sample_values: [1000] }, 'fcc');
      const convertedIndex = convertedDecision.candidates.findIndex(candidate => candidate.field_code === 'fcc_raw_rm_fcc_vgo_amount');
      assert.strictEqual(convertedIndex, -1, 'FCC_DECLARED_AMOUNT_UNIT_CONVERSION_BLOCKED: kg→t 无字段量纲，候选必须提前阻断');
      assert.throws(() => verifyChoice(convertedDecision, convertedIndex, 'kg'), undefined,
        'FCC_DECLARED_AMOUNT_FORGED_CHOICE_REJECTED');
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
