'use strict';

/**
 * V6.3 Q1：V45 合包迁移测试域（SV45）。
 */
async function runV45Migration({
  R, testDir, path, fs, db, dbMod, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  section('SV45 · V45 合包迁移（field_dictionary 9 列 + 血缘 3 表 + 质量 2 表，v46）');
  {
    const v45Path = path.join(testDir, 'v45_migration_fixture.db');
    try { fs.rmSync(v45Path, { force: true }); } catch (_) {}
    let v45db;
    try { v45db = dbMod.initDatabase(v45Path); }
    catch (e) { console.log(`${C.yellow}⚠ SV45 建库失败: ${e.message}${C.reset}`); }

    if (!v45db) { skip('SV45 依赖缺失'); }
    else {
      // 协调裁定（2026-07-24）：v46 已去掉 data_lineage_records/data_quality_events 的
      // batch_id→production_batches FK（该父表 Wave 2 才建，foreign_keys=ON 下父表不存在
      // 会阻断任何插入，即便引用列传 NULL）——batch_id 现为普通可空列，无需桩表。
      // historian_import_batches 是 legacy 基线表，initDatabase 已随全链建好，同样无需桩表。

      await t('SV45-1 user_version 已推进到 v46 及以上', () => {
        assertEq(v45db.pragma('user_version', { simple: true }) >= 46, true, 'user_version 应 ≥ 46');
      });

      await t('SV45-2 血缘/质量 5 张新表均已建立', () => {
        const expected = [
          'data_lineage_records',
          'data_transformations',
          'data_usage_links',
          'data_quality_assessments',
          'data_quality_events',
        ];
        for (const tbl of expected) {
          const ok = v45db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(tbl);
          assert(ok, `表 ${tbl} 应存在`);
        }
      });

      await t('SV45-3 field_dictionary 9 个新列均已加上', () => {
        const cols = v45db.prepare('PRAGMA table_info(field_dictionary)').all().map(c => c.name);
        const expected = [
          'variable_type', 'variable_role', 'is_manipulable', 'can_ml_input',
          'can_econ_input', 'normal_range_min', 'normal_range_max',
          'max_step_change', 'metadata_version',
        ];
        for (const col of expected) {
          assert(cols.includes(col), `field_dictionary 应含列 ${col}`);
        }
      });

      await t('SV45-4 CHECK 约束：acquisition_source=FILE 缺 source_file_sha256 应被拒', () => {
        let err = null;
        try {
          v45db.prepare(`INSERT INTO data_lineage_records
            (id, entity_type, entity_id, value_kind, acquisition_source, verification_status, quality_grade, created_at)
            VALUES ('lin-file-bad','task','1','OBSERVED','FILE','UNVERIFIED','A',datetime('now'))`).run();
        } catch (e) { err = e; }
        assert(err, 'FILE 来源缺必填溯源字段应抛错');
      });

      await t('SV45-5 CHECK 约束：value_kind 非法枚举值应被拒', () => {
        let err = null;
        try {
          v45db.prepare(`INSERT INTO data_lineage_records
            (id, entity_type, entity_id, value_kind, acquisition_source, verification_status, quality_grade, created_at)
            VALUES ('lin-badkind','task','1','NOT_A_KIND','INTERNAL','UNVERIFIED','A',datetime('now'))`).run();
        } catch (e) { err = e; }
        assert(err, 'value_kind 非法值应抛错');
      });

      await t('SV45-6 合法 INTERNAL 来源记录应插入成功', () => {
        let err = null;
        try {
          v45db.prepare(`INSERT INTO data_lineage_records
            (id, entity_type, entity_id, value_kind, acquisition_source, verification_status, quality_grade, created_at)
            VALUES ('lin-ok-internal','task','1','OBSERVED','INTERNAL','UNVERIFIED','A',datetime('now'))`).run();
        } catch (e) { err = e; }
        assert(!err, `合法 INTERNAL 记录不应报错：${err && err.message}`);
        const row = v45db.prepare("SELECT 1 FROM data_lineage_records WHERE id='lin-ok-internal'").get();
        assert(row, '合法记录应已写入');
      });

      try { v45db.close(); } catch (_) {}
    }
  }

}

module.exports = { run: runV45Migration };
