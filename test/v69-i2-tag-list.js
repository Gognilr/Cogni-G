'use strict';

/**
 * V6.9 I2 / R30 · 工厂位号表验收门。
 *
 * 负责人新机器实测：FCC 报表 31 列裸位号，首份文件逐列 29 选 1、正确答案只有 10 列排第一。本门用仓库内真实
 * fcc.cgpack，按 list 完成门逐条验证（全部走 IPC：位号表预览 / 发布 → 报表预览 → 确认 → 正式导入）：
 *   ① 带点表时首份零必答题：用真实导入面板逻辑（vm 载入）判定——预选后确认按钮可用、没有任何「还差」原因；
 *      位号表里没有的列默认「以后再说」；确认并导入后入库条数正确，同格式第二份零询问；
 *   ② 无点表但有描述行：正确参数唯一领先（描述与字段名一致时直接成为唯一候选并预选）；
 *   ③ 都没有：按位号前缀缩小候选（TI 只先列温度类参数）；
 *   ④ 量纲冲突仍拦（点表把温度位号写成 MPa）；
 *   ⑤ 点表与报表冲突时停下列出：点表预览拦下并指名报表；报表映射在位号表之后被改成别的参数时，报表预览阻断（TAG_LIST_CONFLICT）；
 *   ⑥ 首启向导有「导入位号表」一步，接的是同一个导入弹窗。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { app, ipcMain } = require('electron');
const { loadRenderer } = require('./helpers/renderer-vm');

const root = path.resolve(__dirname, '..');
let passed = 0;
let failed = 0;
async function test(name, run) {
  try { await run(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (error) { failed += 1; console.error(`  ✗ ${name}\n    ${error && error.stack || error}`); }
}

const TRUTH = {
  'TI-1001': 'fcc_feed_preheat_temp', 'TI-1002': 'fcc_riser_outlet_temp', 'TI-1003': 'fcc_rxn_temp', 'TI-1004': 'fcc_regen_dense_temp',
  'TI-1005': 'fcc_main_frac_top_temp', 'PI-2001': 'fcc_stab_pressure', 'CI-3001': 'fcc_cat_to_oil', 'CI-3002': 'fcc_recycle_ratio',
  'AI-4001': 'fcc_rm_vgo_density', 'AI-4002': 'fcc_rm_vgo_ccr', 'AI-4003': 'fcc_rm_vgo_sulfur', 'AI-4004': 'fcc_rm_vgo_metal',
  'AI-4005': 'fcc_rm_air_o2', 'AI-4101': 'fcc_prod_gasoline_ron', 'AI-4102': 'fcc_prod_gasoline_sulfur', 'AI-4103': 'fcc_prod_lco_density',
  'AI-4104': 'fcc_prod_lco_cetane', 'AI-4105': 'fcc_prod_lpg_c3c4', 'AI-4201': 'fcc_prod_slurry_density', 'AI-4202': 'fcc_prod_slurry_ash',
  'FI-5001': 'fcc_raw_rm_fcc_vgo_amount', 'FI-5002': 'fcc_raw_rm_fcc_air_amount', 'FI-6001': 'fcc_product_prod_fcc_gasoline_amount',
  'FI-6002': 'fcc_product_prod_fcc_lco_amount', 'FI-6003': 'fcc_product_prod_fcc_lpg_amount', 'FI-6004': 'fcc_product_prod_fcc_slurry_amount',
  'JI-7001': 'fcc_energy_electricity_amount', 'FI-7002': 'fcc_energy_steam_amount', 'FI-7003': 'fcc_energy_fuel_gas_amount',
};
const TAGS = [...Object.keys(TRUTH), 'TI-9901', 'FI-9902'];

function loadPanel() {
  const e = loadRenderer([], { document: { getElementById: () => null }, window: { api: {} } });
  const ui = fs.readFileSync(path.join(root, 'src/renderer/pages/ui-components.js'), 'utf8');
  const start = ui.indexOf('  function gwSelect(o) {');
  const end = ui.indexOf('  window.gwSelect = gwSelect;', start);
  vm.runInContext('var _esc=escapeHtml,_t=t;' + ui.slice(start, end), e.context);
  let source = fs.readFileSync(path.join(root, 'src/renderer/pages/data-gateway/operator-import-panel.js'), 'utf8');
  const anchor = '  window.GwOperatorImport = {';
  source = source.replace(anchor, '  window.__probe={seed:_seedDefaultChoices,ready:_operatorChoicesReady,blockers:_confirmBlockersHtml,html:_operatorConfirmationHtml,summary:_tsSummaryHtml,'
    + 'set:function(p){_mode="TIMESERIES";_tsPreview=p;_tsChoices=Object.create(null);_tsDeferred=Object.create(null);},choices:function(){return _tsChoices;}};\n' + anchor);
  vm.runInContext(source, e.context);
  return e.window.__probe;
}

app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v69-i2-'));
  app.setPath('userData', dir);
  const oldHandle = ipcMain.handle;
  let exitCode = 1;
  try {
    const database = require('../dist/main/database');
    const db = database.initDatabase(path.join(dir, 'i2.db'));
    const packSvc = require('../dist/services/industry-pack-service');
    const pack = packSvc.parsePackFile(fs.readFileSync(path.join(root, 'resources', 'industry-packs', 'fcc.cgpack'), 'utf8'));
    packSvc.importPack(db, { manifest: pack.manifest, payload: pack.payload }, { strategy: 'skip', packId: pack.manifest.pack_id });
    const pc = 'fcc';
    const context = require('../dist/main/ipc-context');
    const uid = Number(db.prepare("INSERT INTO users(username,display_name,password_hash,role) VALUES('v69i2','合成实施员','x','admin')").run().lastInsertRowid);
    context.setCurrentUser({ id: uid, username: 'v69i2', display_name: '合成实施员', role: 'admin' });
    db.prepare('INSERT OR IGNORE INTO user_access_scopes(user_id,process_code,granted_by_user_id,created_at) VALUES(?,?,?,?)').run(uid, pc, uid, new Date().toISOString());
    const handlers = new Map();
    ipcMain.handle = (channel, handler) => handlers.set(channel, handler);
    require('../dist/main/ipc/historian').registerHistorianHandlers(context.createIpcContext());
    require('../dist/main/ipc/source-profile').registerSourceProfileHandlers(context.createIpcContext());
    ipcMain.handle = oldHandle;
    const token = require('../dist/main/ipc-capabilities').capabilityManager.issue('historian.import', uid);
    const contract = { sourceSystem: 'historian_export', sourceRecord: 'synthetic-fixture', sourceTimezone: 'Asia/Shanghai', qualityCode: 'good', unitsConfirmed: true };
    const field = code => db.prepare('SELECT field_code, field_name, unit FROM field_dictionary WHERE field_code=?').get(code);
    const write = (name, lines) => { const f = path.join(dir, name); fs.writeFileSync(f, lines.join('\n') + '\n'); return f; };
    let hour = 0;
    const reportLines = (extraHeader = []) => {
      const lines = [...extraHeader, ['time', ...TAGS].join(',')];
      for (let i = 0; i < 6; i++) {
        const t = new Date(Date.UTC(2026, 5, 1) + (hour++) * 3_600_000).toISOString().slice(0, 19).replace('T', ' ');
        lines.push([t, ...TAGS.map((_, k) => (100 + k + i / 10).toFixed(2))].join(','));
      }
      return lines;
    };
    const preview = async file => {
      const r = await handlers.get('historian:previewFile')({}, file, { automaticMapping: { processCode: pc, operatorConfirmation: true } });
      assert.strictEqual(r.ok, true, JSON.stringify(r));
      return r.data;
    };
    const decisionOf = (pv, tag) => pv.automaticMapping.plan.decisions.find(d => d.raw_tag === tag);

    // ── ③ 无点表、无描述：按前缀缩小 ───────────────────────────────────────
    await test('③ 都没有时按位号前缀缩小候选：TI 先只列温度类参数', async () => {
      const pv = await preview(write('bare.csv', reportLines()));
      const d = decisionOf(pv, 'TI-1003');
      const narrowed = d.candidates.filter(c => c.prefix_match === true);
      assert.ok(narrowed.length > 0 && narrowed.length < d.candidates.length, `应缩小：${narrowed.length}/${d.candidates.length}`);
      assert.ok(narrowed.every(c => c.field_unit === '℃'), JSON.stringify(narrowed.map(c => [c.field_code, c.field_unit])));
      assert.ok(narrowed.some(c => c.field_code === TRUTH['TI-1003']), '正确参数必须在缩小后的范围里');
      const panel = loadPanel();
      panel.set(pv);
      const html = panel.html([d]);
      assert.ok(/value="ALL"/.test(html) && !html.includes(`>${field('fcc_stab_pressure').field_name}`), '界面应先只列同类并提供「显示全部」');
    });

    // ── ② 无点表、有描述行 ──────────────────────────────────────────────────
    await test('② 无点表但表头有描述行：正确参数唯一领先', async () => {
      const desc = ['描述', ...TAGS.map(tag => TRUTH[tag] ? field(TRUTH[tag]).field_name : '备用')];
      const lines = reportLines();
      lines.splice(1, 0, desc.join(','));
      const pv = await preview(write('described.csv', lines));
      assert.strictEqual(pv.readRecipe.descriptionRowIndex, 1, '应读出描述行');
      let checked = 0;
      for (const tag of Object.keys(TRUTH)) {
        const d = decisionOf(pv, tag);
        if (!d || d.disposition !== 'NEEDS_CONFIRMATION') continue;
        const [c0, c1] = d.candidates;
        assert.strictEqual(c0.field_code, TRUTH[tag], `${tag} 首选应是 ${TRUTH[tag]}，实际 ${c0.field_code}`);
        assert.ok(!c1 || (c0.rank_score ?? 1) > (c1.rank_score ?? 0), `${tag} 必须唯一领先`);
        checked += 1;
      }
      assert.strictEqual(checked, Object.keys(TRUTH).length);
    });

    // ── ④ 量纲冲突仍拦 ──────────────────────────────────────────────────────
    await test('④ 点表把温度位号写成 MPa：量纲冲突仍拦下', async () => {
      const file = write('bad-unit-taglist.csv', ['位号,描述,单位', `TI-1001,${field('fcc_feed_preheat_temp').field_name},MPa`]);
      const r = await handlers.get('tagList:preview')({}, { file_path: file, process_code: pc });
      assert.strictEqual(r.ok, true, JSON.stringify(r));
      const row = r.data.rows[0];
      assert.strictEqual(row.status, 'BLOCKED', JSON.stringify(row));
      assert.ok(/量纲/.test(row.note), row.note);
    });

    // ── ① 带点表：首份零必答题 ──────────────────────────────────────────────
    const tagListLines = ['FCC 装置 DCS 点表', '位号,描述,工程单位',
      ...Object.entries(TRUTH).map(([tag, code]) => `${tag},${field(code).field_name},${field(code).unit || ''}`),
      'TI-9901,备用测点温度,℃'];
    let published = null;
    await test('① 位号表预览：按描述全部对应、不在本工艺的如实标出；发布为正式映射版本', async () => {
      const file = write('taglist.csv', tagListLines);
      const r = await handlers.get('tagList:preview')({}, { file_path: file, process_code: pc });
      assert.strictEqual(r.ok, true, JSON.stringify(r));
      assert.deepStrictEqual([r.data.summary.resolved, r.data.summary.not_in_process, r.data.summary.blocked], [29, 1, 0], JSON.stringify(r.data.summary));
      assert.strictEqual(r.data.columns.header_row, 2, '应跳过点表标题行');
      const pub = await handlers.get('tagList:publish')({}, { file_path: file, process_code: pc, choices: [] }, token);
      assert.strictEqual(pub.ok, true, JSON.stringify(pub));
      assert.strictEqual(pub.data.published, 29);
      published = pub.data;
      const profile = db.prepare("SELECT status, current_mapping_revision FROM source_profiles WHERE source_system_code='PLANT_TAG_LIST' AND process_code=?").get(pc);
      assert.deepStrictEqual([profile.status, profile.current_mapping_revision], ['approved', published.mapping_revision]);
      assert.ok(db.prepare("SELECT 1 FROM audit_logs WHERE action_code LIKE '%MAPPING%' ORDER BY id DESC LIMIT 1").get(), '发布须留审计');
    });

    await test('R51 位号模板跳过第 5 行示例，补导合并既有位号', async () => {
      const XLSX = require('xlsx');
      const { handoverTemplateService } = require('../dist/services/handover-template-service');
      const definition = handoverTemplateService.listDefinitions().find(item => item.id === 'tag-register');
      const workbook = handoverTemplateService.createWorkbook(definition, []);
      const meta = field('fcc_rxn_temp');
      const formal = ['V70-EXTRA', meta.field_name, '', '温度', meta.unit, 0, 600, 0.5, '', ''];
      XLSX.utils.sheet_add_aoa(workbook.Sheets['填报数据'], [formal], { origin: 'A6' });
      const file = path.join(dir, definition.fileName);
      XLSX.writeFile(workbook, file);
      const pv = await handlers.get('tagList:preview')({}, { file_path: file, process_code: pc });
      assert.strictEqual(pv.ok, true, JSON.stringify(pv));
      assert.deepStrictEqual(pv.data.rows.map(row => [row.row, row.tag]), [[6, 'V70-EXTRA']]);
      const result = await handlers.get('tagList:publish')({}, { file_path: file, process_code: pc, choices: [] }, token);
      assert.strictEqual(result.ok, true, JSON.stringify(result));
      assert.strictEqual(result.data.published, 1);
      const { readTagListMappings } = require('../dist/services/tag-list-registry');
      const tags = readTagListMappings(db, pc);
      assert.ok(tags.has('V70-EXTRA'));
      assert.equal(tags.size, 30);
      assert.ok(Object.keys(TRUTH).every(tag => tags.get(tag)?.field_code === TRUTH[tag]));
    });

    let reportFile = null;
    await test('① 带点表时报表首份零必答题：面板预选后确认可用、没有「还差」原因；表外列默认以后再说；导入条数正确', async () => {
      reportFile = write('report-1.csv', reportLines());
      const pv = await preview(reportFile);
      const decisions = pv.automaticMapping.plan.decisions.filter(d => d.disposition === 'NEEDS_CONFIRMATION');
      for (const tag of Object.keys(TRUTH)) {
        const d = decisionOf(pv, tag);
        assert.strictEqual(d.method, 'TAG_LIST_EXACT', `${tag}：${d.method}`);
        assert.deepStrictEqual(d.candidates.map(c => c.field_code), [TRUTH[tag]]);
      }
      const panel = loadPanel();
      panel.set(pv);
      panel.seed();
      assert.match(panel.summary(), /已按位号表预填 29 列/, 'T21_PREFILLED_COLUMNS_DISTINGUISHED');
      assert.strictEqual(panel.ready(decisions), true, '预选后应可直接确认');
      assert.strictEqual(panel.blockers(pv, decisions), '', '不应有任何还差的项');
      const choices = panel.choices();
      assert.deepStrictEqual([choices['TI-9901'], choices['FI-9902']].map(c => c && c.defer), [true, true], '表外列默认以后再说');
      const payload = decisions.map(d => {
        const c = choices[d.raw_tag];
        if (c.defer) return { raw_tag: d.raw_tag, defer: true };
        const cand = d.candidates[c.candidate_index];
        return cand.field_unit || cand.requires_source_unit_confirmation
          ? { raw_tag: d.raw_tag, candidate_index: c.candidate_index, source_unit: c.source_unit, unit_action: c.unit_action }
          : { raw_tag: d.raw_tag, candidate_index: c.candidate_index };
      });
      const confirmed = await handlers.get('sourceProfile:confirmOperatorMappings')({}, { file_path: reportFile, process_code: pc, default_timezone: 'Asia/Shanghai', choices: payload }, token);
      assert.strictEqual(confirmed.ok, true, JSON.stringify(confirmed));
      const ready = await preview(reportFile);
      const imported = await handlers.get('historian:importFile')({}, { filePath: reportFile, layout: 'wide', processCode: pc, mappingPlan: ready.automaticMapping.plan, dataContract: contract }, token);
      assert.strictEqual(imported.ok, true, JSON.stringify(imported));
      assert.strictEqual(imported.data.insertedSamples + imported.data.duplicateSamples, 29 * 6);
      const second = await preview(write('report-2.csv', reportLines()));
      const pending = second.automaticMapping.plan.decisions.filter(d => d.disposition === 'NEEDS_CONFIRMATION').map(d => d.raw_tag).sort();
      assert.deepStrictEqual(pending, ['FI-9902', 'TI-9901'], '同格式第二份只剩以后再说的两列');
      assert.strictEqual(second.automaticMapping.plan.summary.auto_apply, 29);
      const repeated = await preview(reportFile);
      assert.ok(repeated.duplicate, 'T12_DUPLICATE_DETECTED_DURING_PREVIEW');
      assert.equal(repeated.automaticMapping, undefined, 'T12_DUPLICATE_NO_COLUMN_QUESTIONS');
      assert.equal(repeated.duplicate.unmappedTagCount, 2, 'T12_DUPLICATE_ORIGINAL_UNMAPPED_COUNT');
      assert.equal(second.automaticMapping.plan.tag_list_active, true, 'T11_BACKEND_TAG_LIST_ACTIVE_ON_SECOND_FILE');
      const secondPanel=loadPanel(); secondPanel.set(second); secondPanel.seed();
      assert.equal(secondPanel.ready(second.automaticMapping.plan.decisions.filter(d=>d.disposition==='NEEDS_CONFIRMATION')),true,'T11_SECOND_FILE_ZERO_REQUIRED_CHOICES');
      assert.ok(!secondPanel.summary().includes('先导入位号表'),'T11_SECOND_FILE_NO_TAG_LIST_PROMPT');
    });

    // ── ⑤ 冲突停下列出 ──────────────────────────────────────────────────────
    await test('⑤ 点表与报表此前确认的对应冲突：点表预览拦下并指名报表，不自动择一', async () => {
      const file = write('clash-taglist.csv', ['位号,字段编码', 'TI-1001,fcc_rxn_temp']);
      const r = await handlers.get('tagList:preview')({}, { file_path: file, process_code: pc });
      assert.strictEqual(r.ok, true, JSON.stringify(r));
      assert.strictEqual(r.data.rows[0].status, 'BLOCKED', JSON.stringify(r.data.rows[0]));
      assert.ok(/与报表「.+」此前确认的对应不一致/.test(r.data.rows[0].note), r.data.rows[0].note);
      const pub = await handlers.get('tagList:publish')({}, { file_path: file, process_code: pc, choices: [] }, token);
      assert.strictEqual(pub.ok, false, '只有被拦下的行时不得发布');
    });

    await test('⑤ 报表映射在位号表之后被改成别的参数：报表预览阻断 TAG_LIST_CONFLICT', async () => {
      const { SourceProfileService } = require('../dist/services/source-profile-service');
      const { MappingRevisionService } = require('../dist/services/mapping-revision-service');
      const { MappingRevisionRepository } = require('../dist/repositories/mapping-revision-repository');
      const repo = new MappingRevisionRepository(db);
      const audit = { write() {} };
      const profiles = new SourceProfileService(db, audit, repo);
      const revisions = new MappingRevisionService(repo, audit);
      const report = db.prepare("SELECT profile_id, version, current_mapping_revision FROM source_profiles WHERE source_system_code='OPERATOR_FILE' AND process_code=?").get(pc);
      const current = db.prepare('SELECT raw_tag, field_code, scale_factor, offset_value, source_unit, target_unit FROM source_profile_mappings WHERE profile_id=? AND profile_version=? AND mapping_revision=?')
        .all(report.profile_id, report.version, report.current_mapping_revision)
        .map(m => (m.raw_tag === 'TI-1002' ? { ...m, scale_factor: 0.001, offset_value: 0.25 } : m))
        .map(m => ({ ...m, legacy_mapping_id: null, authority_rank: 1000, substitution_order: 0 }));
      const impact = revisions.previewRevisionImpact({ profile_id: report.profile_id, profile_version: report.version, expected_mapping_revision: report.current_mapping_revision, proposed_mappings: current });
      profiles.publishMappingRevision({
        idempotency_key: 'v69-i2-clash', profile_id: report.profile_id, profile_version: report.version, process_code: pc,
        expected_mapping_revision: report.current_mapping_revision, mappings: current,
        governance: { change_summary: '合成冲突夹具', approval_reason: '验证位号表与报表映射冲突时阻断', expected_impact_scope_sha256: impact.impact_scope_sha256 },
      }, { userId: uid, operatorName: '合成实施员' });
      const pv = await preview(write('report-3.csv', reportLines()));
      const d = decisionOf(pv, 'TI-1002');
      assert.deepStrictEqual([d.disposition, d.reason.code], ['BLOCKED', 'TAG_LIST_CONFLICT'], JSON.stringify(d.reason));
      assert.ok(d.evidence.some(e => e.summary === '工厂位号表登记的对应'), '阻断须列出位号表一方');
      const sameField = TRUTH['TI-1002'];
      const tagList = write('clash-conversion.csv', ['位号,字段编码', `TI-1002,${sameField}`]);
      const tagPreview = await handlers.get('tagList:preview')({}, { file_path: tagList, process_code: pc });
      assert.equal(tagPreview.data.rows[0].status, 'BLOCKED');
      assert.match(tagPreview.data.rows[0].note, /0\.001.*0\.25/);
    });

    // ── ⑥ 向导一步 ─────────────────────────────────────────────────────────
    await test('⑥ 首启向导有「导入位号表」一步，打开的是同一个导入弹窗', () => {
      const wizard = fs.readFileSync(path.join(root, 'src/renderer/pages/onboarding-wizard.js'), 'utf8');
      assert.ok(/label: '导入位号表'/.test(wizard) && /GwTagListImport\.open\(/.test(wizard), '向导缺少位号表一步');
      const html = fs.readFileSync(path.join(root, 'src/renderer/index.html'), 'utf8');
      assert.ok(html.indexOf('tag-list-import.js') > 0 && html.indexOf('tag-list-import.js') < html.indexOf('onboarding-wizard.js'), '弹窗脚本须先于向导载入');
    });

    exitCode = failed ? 1 : 0;
  } catch (error) {
    console.error(error);
    exitCode = 1;
  } finally {
    ipcMain.handle = oldHandle;
    console.log(`[V69-I2-TAG-LIST] ${passed}/${passed + failed} 通过`);
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    app.exit(exitCode);
  }
});
