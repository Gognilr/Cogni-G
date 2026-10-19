'use strict';

/**
 * V6.8 B3 补：真实 DCS 位号表头的首次导入必须能在导入面板内完成——不得被引去「登记来源档案」。
 *
 * 装机复验（2026-09-25）实测：FCC 报表 31 列全部以 SOURCE_PROFILE_NOT_MATCHED 阻断、候选数 0，
 * 因为 B3 只在「表头 = 字段名/别名」时才给候选；原 B3 回归的表头恰好就是字段名，这条路径从没被逼出来。
 * 本门用仓库内真实的 fcc.cgpack + 位号表头 CSV，按 IPC 同一条路径走：预览 → 操作员确认（含「不导入此列」
 * 与无量纲字段）→ 同格式再预览零询问 → 导入时忽略列不产生样本、不进未映射例外。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
let passed = 0;
let failed = 0;
function test(name, run) {
  try { run(); passed += 1; console.log(`  PASS ${name}`); }
  catch (error) { failed += 1; console.error(`  FAIL ${name}\n    ${error && error.stack || error}`); }
}
async function testAsync(name, run) {
  try { await run(); passed += 1; console.log(`  PASS ${name}`); }
  catch (error) { failed += 1; console.error(`  FAIL ${name}\n    ${error && error.stack || error}`); }
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-b3tag-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'b3tag.db'));
    const db = database.getDatabase();
    const migrations = require(path.join(root, 'dist', 'main', 'db-migrations'));
    const packSvc = require(path.join(root, 'dist', 'services', 'industry-pack-service'));
    const { historianImportService } = require(path.join(root, 'dist', 'services', 'historian-import-service'));
    const { auditRepository } = require(path.join(root, 'dist', 'repositories', 'audit-repository'));
    const { MappingRevisionRepository } = require(path.join(root, 'dist', 'repositories', 'mapping-revision-repository'));
    const { MappingRevisionService } = require(path.join(root, 'dist', 'services', 'mapping-revision-service'));
    const { SourceProfileService } = require(path.join(root, 'dist', 'services', 'source-profile-service'));
    const { OperatorMappingConfirmationService, ConfirmOperatorMappingsSchema } =
      require(path.join(root, 'dist', 'services', 'operator-mapping-confirmation-service'));

    test('新库安装到最新迁移，且含 v105 忽略列表', () => {
      assert.strictEqual(db.pragma('user_version', { simple: true }), migrations.LATEST_MIGRATION_VERSION);
      assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='source_profile_ignored_tags'").get());
    });

    const pack = packSvc.parsePackFile(fs.readFileSync(path.join(root, 'resources', 'industry-packs', 'fcc.cgpack'), 'utf8'));
    packSvc.importPack(db, { manifest: pack.manifest, payload: pack.payload }, { strategy: 'skip', packId: pack.manifest.pack_id });
    const actor = { userId: 98_811, operatorName: 'B3 位号回归员' };
    db.prepare(`INSERT INTO users (id,username,display_name,password_hash,role,is_active)
      VALUES (?,'v68-b3tag',?,'x','operator',1)`).run(actor.userId, actor.operatorName);

    // 位号表头（与字段名、别名均无直接对应），样本值按 FCC 真实报表量级。
    const csv = path.join(dir, 'fcc-tags.csv');
    const header = ['时间戳', 'TI-1001', 'TI-1002', 'TI-1003', 'CI-3001', 'AI-4101', 'AI-4202', 'JI-7001', 'TI-9901'];
    const rows = [
      ['2026-06-01T00:00:00', 210.3, 505.1, 503.3, 5.46, 89.1, 0.0476, 9918, 999],
      ['2026-06-01T01:00:00', 211.0, 506.0, 502.8, 5.50, 89.3, 0.0481, 9920, 998],
      ['2026-06-01T02:00:00', 209.8, 504.7, 503.9, 5.41, 89.0, 0.0479, 9915, 997],
    ];
    fs.writeFileSync(csv, [header.join(','), ...rows.map(row => row.join(','))].join('\n') + '\n');

    const preview = () => historianImportService.previewFile(csv, { automaticMapping: { processCode: 'fcc', operatorConfirmation: true } });
    const first = await preview();
    const plan1 = first.automaticMapping.plan;
    const byTag = tag => plan1.decisions.find(d => d.raw_tag === tag);

    test('位号表头首次导入不阻断、不要求登记来源：每列都是按工艺字段排序的待确认候选', () => {
      assert.strictEqual(plan1.summary.blocked, 0, JSON.stringify(plan1.decisions.map(d => [d.raw_tag, d.reason.code])));
      assert.strictEqual(plan1.summary.needs_confirmation, header.length - 1);
      for (const d of plan1.decisions) {
        assert.strictEqual(d.method, 'PROCESS_FIELD_RANKED', `${d.raw_tag} 应走工艺字段排序候选`);
        assert.notStrictEqual(d.reason.code, 'SOURCE_PROFILE_NOT_MATCHED');
        assert.ok(d.candidates.length > 0, `${d.raw_tag} 必须有候选`);
      }
    });

    test('有依据时唯一领先：TI-1001 首选原料预热温度（前缀一致 + 样本落在安全范围），且带单位预选', () => {
      const [c0, c1] = byTag('TI-1001').candidates;
      assert.strictEqual(c0.field_code, 'fcc_feed_preheat_temp');
      assert.ok(c0.rank_score >= 3 && (!c1 || c0.rank_score > c1.rank_score), '首选必须唯一领先');
      assert.ok(c0.suggested_source_unit, '样本落在安全范围内时应给出单位预选');
    });

    test('证据分不开时不猜：TI-1002 的提升管出口温度与反应温度并列，第一名不唯一领先', () => {
      const [c0, c1] = byTag('TI-1002').candidates;
      assert.ok(c1 && c0.rank_score === c1.rank_score, '两者都在范围内时必须并列，交给人判断');
      assert.deepStrictEqual([c0.field_code, c1.field_code].sort(), ['fcc_riser_outlet_temp', 'fcc_rxn_temp']);
    });

    test('无量纲字段可选且不要求单位：CI-3001 首选剂油比', () => {
      const c0 = byTag('CI-3001').candidates[0];
      assert.strictEqual(c0.field_code, 'fcc_cat_to_oil');
      assert.ok(!c0.requires_source_unit_confirmation, '无量纲字段不得要求来源单位');
    });

    test('未登记换算关系的单位（%、kWh）不再把正确字段排除：候选覆盖本工艺全部字段', () => {
      const fcc = db.prepare("SELECT COUNT(*) n FROM field_dictionary WHERE process_code='fcc'").get().n;
      assert.strictEqual(byTag('AI-4202').candidates.length, fcc, '候选必须覆盖本工艺全部字段');
      const ash = byTag('AI-4202').candidates.find(c => c.field_code === 'fcc_prod_slurry_ash');
      assert.ok(ash && ash.unit_options.some(o => o.unit_code === '%'), '% 无登记换算时应提供按规范单位原样导入');
    });

    test('不会错误预选：AI-4202（油浆灰分 0.048）与回炼比等同样落在范围内时并列，不唯一领先', () => {
      const [c0, c1] = byTag('AI-4202').candidates;
      assert.ok(c1 && c0.rank_score === c1.rank_score,
        '不应唯一领先：' + c0.field_code + '=' + c0.rank_score + ' / ' + (c1 && c1.field_code) + '=' + (c1 && c1.rank_score));
    });

    test('电量位号 JI-7001 唯一领先到电耗字段，规范单位代码与字段同义且显示标签来自候选契约', () => {
      const [c0, c1] = byTag('JI-7001').candidates;
      assert.strictEqual(c0.field_code, 'fcc_energy_electricity_amount');
      assert.ok(!c1 || c0.rank_score > c1.rank_score);
      assert.strictEqual(c0.field_unit, 'kWh');
      assert.strictEqual(c0.suggested_source_unit, 'kwh');
      const option = (c0.unit_options || []).find(item => item.unit_code === 'kwh');
      assert.ok(option, '规范来源单位代码 kwh 必须由候选 unit_options 提供');
      assert.strictEqual(option.display_label, 'kwh', '无登记显示名时 display_label 按服务契约回退为规范单位代码');
    });

    const idx = (tag, field) => byTag(tag).candidates.findIndex(c => c.field_code === field);
    const unitOf = (tag, field) => {
      const c = byTag(tag).candidates[idx(tag, field)];
      return c.suggested_source_unit || (c.unit_options.find(o => o.unit_code === '℃' || o.unit_code.toLowerCase() === 'c') || {}).unit_code;
    };
    const input = {
      file_path: csv,
      process_code: 'fcc',
      default_timezone: 'Asia/Shanghai',
      choices: [
        { raw_tag: 'TI-1001', candidate_index: idx('TI-1001', 'fcc_feed_preheat_temp'), source_unit: unitOf('TI-1001', 'fcc_feed_preheat_temp'), unit_action: 'DIRECT' },
        { raw_tag: 'TI-1002', candidate_index: idx('TI-1002', 'fcc_riser_outlet_temp'), source_unit: unitOf('TI-1002', 'fcc_riser_outlet_temp'), unit_action: 'DIRECT' },
        { raw_tag: 'TI-1003', candidate_index: idx('TI-1003', 'fcc_rxn_temp'), source_unit: unitOf('TI-1003', 'fcc_rxn_temp'), unit_action: 'DIRECT' },
        { raw_tag: 'CI-3001', candidate_index: idx('CI-3001', 'fcc_cat_to_oil') },
        { raw_tag: 'AI-4101', candidate_index: idx('AI-4101', 'fcc_prod_gasoline_ron') },
        { raw_tag: 'AI-4202', candidate_index: idx('AI-4202', 'fcc_prod_slurry_ash'), source_unit: '%', unit_action: 'DIRECT' },
        { raw_tag: 'JI-7001', candidate_index: idx('JI-7001', 'fcc_energy_electricity_amount'), source_unit: 'kWh', unit_action: 'DIRECT' },
        { raw_tag: 'TI-9901', skip: true },
      ],
    };

    test('「不导入此列」不得同时携带候选或单位（渲染层不能借跳过夹带映射）', () => {
      const bad = ConfirmOperatorMappingsSchema.safeParse({ ...input, choices: [{ raw_tag: 'TI-9901', skip: true, candidate_index: 0 }] });
      assert.strictEqual(bad.success, false);
    });

    const revisionRepository = new MappingRevisionRepository(db);
    const audit = { write(event) {
      auditRepository.writeAuditLog({ action_code: event.actionCode, action_target_type: event.targetType,
        action_target_uuid: event.targetId, operator_name: event.actor.operatorName, detail_json: JSON.stringify(event.detail) });
    } };
    const confirmation = new OperatorMappingConfirmationService(db,
      new SourceProfileService(db, audit, revisionRepository), new MappingRevisionService(revisionRepository, audit));
    const result = confirmation.confirm(ConfirmOperatorMappingsSchema.parse(input), plan1, {
      fileName: path.basename(csv), processCode: 'fcc', adapterKind: first.adapterKind,
      layout: first.automaticMapping.layout, headerRow: first.headerRowIndex + 1, sheetName: first.sheetName ?? null,
    }, actor);

    test('一次确认建立来源档案与映射版本，并按版本记下忽略列', () => {
      assert.strictEqual(result.confirmed_columns, 7);
      const ash = db.prepare("SELECT source_unit,target_unit,scale_factor,offset_value FROM source_profile_mappings WHERE field_code='fcc_prod_slurry_ash'").get();
      assert.deepStrictEqual([ash.source_unit, ash.target_unit, ash.scale_factor, ash.offset_value], ['%', '%', 1, 0], '同单位必须是恒等映射，不查换算表');
      assert.strictEqual(result.ignored_columns, 1);
      const ignored = db.prepare('SELECT raw_tag, mapping_revision FROM source_profile_ignored_tags').all();
      assert.deepStrictEqual(ignored.map(r => r.raw_tag), ['TI-9901']);
      assert.strictEqual(ignored[0].mapping_revision, result.mapping_revision);
      const dimless = db.prepare("SELECT source_unit,target_unit,scale_factor,offset_value FROM source_profile_mappings WHERE field_code='fcc_cat_to_oil'").get();
      assert.deepStrictEqual([dimless.source_unit, dimless.target_unit, dimless.scale_factor, dimless.offset_value], [null, null, 1, 0]);
    });

    const second = await preview();
    const plan2 = second.automaticMapping.plan;
    test('同格式再导入零询问：映射列自动应用，忽略列不再询问', () => {
      assert.strictEqual(plan2.summary.needs_confirmation, 0);
      assert.strictEqual(plan2.summary.blocked, 0);
      assert.strictEqual(plan2.summary.auto_apply, 7);
      assert.strictEqual(plan2.summary.ignored, 1);
      assert.strictEqual(plan2.decisions.find(d => d.raw_tag === 'TI-9901').disposition, 'IGNORED');
    });

    await testAsync('导入时忽略列不产生样本、也不进入未映射例外', async () => {
      const report = await historianImportService.importFile({
        filePath: csv, layout: 'wide', operatorName: actor.operatorName,
        dataContract: { sourceSystem: 'historian_export', sourceRecord: csv, sourceTimezone: 'Asia/Shanghai', qualityCode: 'good', unitsConfirmed: true },
        mappingPlan: plan2, processCode: 'fcc',
      });
      assert.ok(report.insertedSamples > 0, '映射列必须入库');
      assert.ok(!(report.unmappedTags || []).some(t => t.tag === 'TI-9901'), '忽略列不得出现在未映射位号');
      assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM historian_unmapped_rows WHERE tag_name='TI-9901'").get().n, 0);
      assert.strictEqual(db.prepare(`SELECT COUNT(DISTINCT o.field_id || ':' || o.sampled_second) n
        FROM historian_observations o JOIN historian_field_keys f USING(field_id)
        JOIN historian_observation_sources s USING(field_id,sampled_second)
        WHERE f.field_code='fcc_cat_to_oil' AND s.batch_id=?`).get(report.batchId).n, 3);

      // V6.8 Z1 ㉑：同一文件再导入——必须带回原回执编号（界面据此接回完成页），不是一句裸文字。
      let dup = null;
      try {
        await historianImportService.importFile({
          filePath: csv, layout: 'wide', operatorName: actor.operatorName,
          dataContract: { sourceSystem: 'historian_export', sourceRecord: csv, sourceTimezone: 'Asia/Shanghai', qualityCode: 'good', unitsConfirmed: true },
          mappingPlan: plan2, processCode: 'fcc',
        });
      } catch (e) { dup = e; }
      assert.ok(dup, '同一文件第二次导入必须被拒');
      assert.strictEqual(dup.name, 'DuplicateImportError', `应抛出带回执编号的重复导入错误，实得 ${dup && dup.name}`);
      assert.strictEqual(dup.batchId, report.batchId, '重复导入错误必须指向原回执');
    });

    test('㉑ 导入面板遇到重复文件时接回原回执的完成页（建任务 / 补进已有任务）', () => {
      const panel = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'data-gateway', 'operator-import-panel.js'), 'utf8');
      assert(/r\.errorCode === 'IMPORT_DUPLICATE_FILE' && r\.duplicateBatchId/.test(panel), '面板未识别重复导入');
      assert(/getBatchDetail\(r\.duplicateBatchId\)/.test(panel), '面板未按原回执编号取回执详情');
      const ipc = fs.readFileSync(path.join(root, 'dist', 'main', 'ipc', 'historian.js'), 'utf8');
      assert(/IMPORT_DUPLICATE_FILE[\s\S]{0,120}duplicateBatchId/.test(ipc), 'IPC 未把原回执编号带回渲染层');
    });

    test('导入面板切页回来不清空进行中的文件（render 只在工艺变化或无进行中文件时重置）', () => {
      const src = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'data-gateway', 'operator-import-panel.js'), 'utf8');
      const fn = (src.match(/async function render\(container, opts\) \{[\s\S]*?\n  \}/) || [])[0] || '';
      assert.ok(/keepInProgress/.test(fn) && /if \(!keepInProgress\) _resetFile\(\);/.test(fn), 'render 不得无条件重置');
    });
  } finally {
    try { database && database.closeDatabase && database.closeDatabase(); } catch { /* ignore */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  console.log(`v68-b3-tag-header-ranking: ${passed}/${passed + failed} passed`);
  app.exit(failed === 0 && passed > 0 ? 0 : 1);
}

app.whenReady().then(main).catch(error => { console.error(error); app.exit(1); });
