'use strict';

const { reverseEvidenceFixturePacks } = require('./migration-reliability');

/** V6.3 Q1：V6.0 F1 v47 合包迁移领域。 */
async function run({
  R, testDir, path, fs, db, dbMod, C, V49_REVERSE_SQL, V47_REVERSE_SQL,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  section('SF1 · V6.0 F1 v47 合包迁移（批次最小集 4 表 + 任务 4 列 + 归宿列 + 协调 2 表 + 工厂日历 + 血缘 batch FK）');
  {
    const BetterSqliteF1 = require('better-sqlite3');
    const migF1 = require(path.join(R, 'dist/main/db-migrations'));
    const f1Dir = path.join(testDir, 'sf1');
    fs.mkdirSync(f1Dir, { recursive: true });

    // —— 路径①：新库全量建 ——（initDatabase 走 legacy 基线 + v2..v47 全链）
    const f1Fresh = path.join(f1Dir, 'fresh.db');
    try { fs.rmSync(f1Fresh, { force: true }); } catch (_) {}
    let f1db;
    try { f1db = dbMod.initDatabase(f1Fresh); }
    catch (e) { console.log(`${C.yellow}⚠ SF1 建库失败: ${e.message}${C.reset}`); }

    if (!f1db) { skip('SF1 依赖缺失'); }
    else {
      const colsOf = (t) => f1db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
      const hasIndex = (n) => !!f1db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name=?").get(n);
      const fkOf = (t) => f1db.prepare(`PRAGMA foreign_key_list(${t})`).all();

      await t('SF1-1 新库全量建：user_version 已到 v47 且等于 LATEST_MIGRATION_VERSION', () => {
        assert(migF1.LATEST_MIGRATION_VERSION >= 47, `LATEST 应 ≥47，实为 ${migF1.LATEST_MIGRATION_VERSION}`);
        assertEq(f1db.pragma('user_version', { simple: true }), migF1.LATEST_MIGRATION_VERSION, 'user_version 应等于 LATEST');
      });

      await t('SF1-2 本包 7 张新表全部建立', () => {
        for (const tbl of ['material_lots', 'production_batches', 'batch_material_links',
          'batch_process_windows', 'reconciliation_models', 'reconciliation_runs', 'plant_calendars']) {
          assert(f1db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(tbl), `表 ${tbl} 应存在`);
        }
      });

      await t('SF1-3 production_batches 逐列 + batch_no UNIQUE + 自引用 FK + §17 两索引', () => {
        const c = colsOf('production_batches');
        for (const col of ['id', 'process_code', 'batch_type', 'batch_no', 'parent_batch_id', 'start_time',
          'end_time', 'status', 'product_code', 'source_system', 'source_record_id',
          'data_quality_grade', 'locked_at', 'locked_by', 'created_at', 'updated_at']) {
          assert(c.includes(col), `production_batches 应含列 ${col}`);
        }
        assert(hasIndex('idx_batch_time') && hasIndex('idx_batch_process'), '§17 必建索引应存在');
        const self = fkOf('production_batches').find(f => f.table === 'production_batches');
        assertNotNull(self, 'parent_batch_id 自引用 FK 应存在');
        assertEq(self.from, 'parent_batch_id', '自引用 FK 应挂在 parent_batch_id');
        const now = new Date().toISOString();
        f1db.prepare(`INSERT INTO production_batches (id, process_code, batch_type, batch_no, status, created_at, updated_at)
          VALUES ('SF1-B1','SF1PC','continuous','SF1-NO-1','open',?,?)`).run(now, now);
        let dup = null;
        try {
          f1db.prepare(`INSERT INTO production_batches (id, process_code, batch_type, batch_no, status, created_at, updated_at)
            VALUES ('SF1-B2','SF1PC','continuous','SF1-NO-1','open',?,?)`).run(now, now);
        } catch (e) { dup = e; }
        assertNotNull(dup, 'batch_no 重复应被 UNIQUE 拒绝');
      });

      await t('SF1-4 material_lots / batch_material_links / batch_process_windows 逐列与 FK 指向', () => {
        const ml = colsOf('material_lots');
        for (const col of ['id', 'material_code', 'material_name', 'supplier_id', 'supplier_lot_no', 'received_at',
          'quantity', 'quantity_unit', 'storage_location', 'source_system', 'source_record_id',
          'quality_grade', 'created_at']) assert(ml.includes(col), `material_lots 应含列 ${col}`);

        const bml = colsOf('batch_material_links');
        for (const col of ['id', 'batch_id', 'material_lot_id', 'relation_type', 'quantity', 'unit', 'ratio',
          'source_type', 'created_at']) assert(bml.includes(col), `batch_material_links 应含列 ${col}`);
        const bmlFk = fkOf('batch_material_links');
        assert(bmlFk.some(f => f.table === 'production_batches' && f.from === 'batch_id'), 'batch_id 应外键到 production_batches');
        assert(bmlFk.some(f => f.table === 'material_lots' && f.from === 'material_lot_id'), 'material_lot_id 应外键到 material_lots');

        const bpw = colsOf('batch_process_windows');
        for (const col of ['id', 'batch_id', 'process_code', 'equipment_node_id', 'window_start', 'window_end',
          'window_type', 'steady_state_window_id', 'confidence', 'alignment_method', 'created_at']) {
          assert(bpw.includes(col), `batch_process_windows 应含列 ${col}`);
        }
        const bpwFk = fkOf('batch_process_windows');
        assert(bpwFk.some(f => f.table === 'production_batches' && f.from === 'batch_id'), '窗口应外键到 production_batches');
        assert(bpwFk.some(f => f.table === 'cp_graph_nodes' && f.from === 'equipment_node_id'), '设备节点应外键到 cp_graph_nodes');
        assert(bpwFk.some(f => f.table === 'steady_state_windows' && f.from === 'steady_state_window_id'), '稳态窗应外键到 steady_state_windows');

        // 子表外键真生效：孤儿 batch_id 应被拒
        let orphanErr = null;
        try {
          f1db.prepare(`INSERT INTO batch_material_links (batch_id, material_lot_id, relation_type, created_at)
            VALUES ('SF1-NO-SUCH-BATCH','SF1-NO-SUCH-LOT','INPUT',datetime('now'))`).run();
        } catch (e) { orphanErr = e; }
        assertNotNull(orphanErr, '孤儿批次/原料批引用应被外键拒绝');
      });

      await t('SF1-5 reconciliation_models / reconciliation_runs 逐列（§8 原样，裸关联列 + 索引）', () => {
        const m = colsOf('reconciliation_models');
        for (const col of ['id', 'process_code', 'name', 'version', 'input_definition_json', 'output_definition_json',
          'inventory_definition_json', 'loss_definition_json', 'tolerance', 'status', 'approved_by',
          'approved_at', 'created_at']) assert(m.includes(col), `reconciliation_models 应含列 ${col}`);
        const r = colsOf('reconciliation_runs');
        for (const col of ['id', 'model_id', 'batch_id', 'raw_balance_error', 'reconciled_balance_error',
          'status', 'residuals_json', 'adjusted_values_json', 'created_at']) {
          assert(r.includes(col), `reconciliation_runs 应含列 ${col}`);
        }
        assert(hasIndex('idx_reconciliation_runs_batch'), '协调运行应有批次索引');
      });

      await t('SF1-6 plant_calendars（工厂日历）逐列：生产日边界/班次/检修窗/周期坐标基准', () => {
        const c = colsOf('plant_calendars');
        for (const col of ['id', 'process_code', 'name', 'production_day_start', 'timezone', 'shift_pattern_json',
          'maintenance_windows_json', 'cycle_basis', 'effective_from', 'effective_to', 'status',
          'created_at', 'updated_at']) assert(c.includes(col), `plant_calendars 应含列 ${col}`);
        const now = new Date().toISOString();
        f1db.prepare(`INSERT INTO plant_calendars (id, process_code, name, production_day_start, created_at, updated_at)
          VALUES ('SF1-CAL','SF1PC','SF1日历','06:00',?,?)`).run(now, now);
        assertEq(f1db.prepare("SELECT production_day_start AS v FROM plant_calendars WHERE id='SF1-CAL'").get().v, '06:00', '生产日切日时刻应落库');
      });

      await t('SF1-7 analysis_tasks 4 列 + 既有对象归宿列 2 个', () => {
        const at = colsOf('analysis_tasks');
        for (const col of ['production_batch_id', 'runtime_mode', 'evidence_status', 'data_quality_grade']) {
          assert(at.includes(col), `analysis_tasks 应含列 ${col}`);
        }
        assert(colsOf('batch_lineage_events').includes('batch_id'), 'batch_lineage_events 应含 batch_id');
        assert(colsOf('golden_batches').includes('production_batch_id'), 'golden_batches 应含 production_batch_id');
      });

      await t('SF1-8 ⚑ 欠账清偿：data_lineage_records.batch_id → production_batches FK 生效（孤儿被拒、合法接受）', () => {
        const fk = fkOf('data_lineage_records').find(f => f.table === 'production_batches' && f.from === 'batch_id');
        assertNotNull(fk, 'batch_id → production_batches FK 应已补回');
        for (const idx of ['idx_data_lineage_entity', 'idx_data_lineage_import_batch', 'idx_lineage_batch', 'idx_lineage_source']) {
          assert(hasIndex(idx), `重建后索引 ${idx} 应仍在`);
        }
        let orphanErr = null;
        try {
          f1db.prepare(`INSERT INTO data_lineage_records
            (id, entity_type, entity_id, value_kind, acquisition_source, verification_status, quality_grade, batch_id, created_at)
            VALUES ('SF1-LIN-ORPHAN','task','1','OBSERVED','INTERNAL','UNVERIFIED','A','SF1-NO-SUCH-BATCH',datetime('now'))`).run();
        } catch (e) { orphanErr = e; }
        assertNotNull(orphanErr, '孤儿 batch_id 应被外键拒绝');
        f1db.prepare(`INSERT INTO data_lineage_records
          (id, entity_type, entity_id, value_kind, acquisition_source, verification_status, quality_grade, batch_id, created_at)
          VALUES ('SF1-LIN-OK','task','1','OBSERVED','INTERNAL','UNVERIFIED','A','SF1-B1',datetime('now'))`).run();
        assertNotNull(f1db.prepare("SELECT 1 FROM data_lineage_records WHERE id='SF1-LIN-OK'").get(), '合法批次引用应写入成功');
        // 该行只为验证 FK 放行；随后删掉——它引用的 SF1-B1 会被反向脚本连表删除，留着会让
        // 「回退到 v46 再重迁」路径撞上零孤儿预检（那是路径③专门要造的场景，不该污染路径②）。
        f1db.prepare("DELETE FROM data_lineage_records WHERE id='SF1-LIN-OK'").run();
        // 留一条 batch_id 为空的行作「重建保数据」的证据（反向/重迁两条路径都应原样带着它）
        f1db.prepare(`INSERT INTO data_lineage_records
          (id, entity_type, entity_id, value_kind, acquisition_source, verification_status, quality_grade, created_at)
          VALUES ('SF1-LIN-KEEP','task','1','OBSERVED','INTERNAL','UNVERIFIED','A',datetime('now'))`).run();
        // 重建保住了 v46 的两条 CHECK
        let checkErr = null;
        try {
          f1db.prepare(`INSERT INTO data_lineage_records
            (id, entity_type, entity_id, value_kind, acquisition_source, verification_status, quality_grade, created_at)
            VALUES ('SF1-LIN-BADFILE','task','1','OBSERVED','FILE','UNVERIFIED','A',datetime('now'))`).run();
        } catch (e) { checkErr = e; }
        assertNotNull(checkErr, '重建后 FILE 来源必填溯源的 CHECK 应仍生效');
      });

      await t('SF1-9 F2 收口：data_quality_events.batch_id 必须引用 production_batches.id', () => {
        const fk = fkOf('data_quality_events').find(f => f.table === 'production_batches');
        assert(fk, 'data_quality_events 应建 production_batches FK');
        f1db.prepare(`INSERT INTO data_quality_events (id, batch_id, event_type, severity, message, created_at)
          VALUES ('SF1-EVT','SF1-B1','range_hard_violation','critical','SF1',datetime('now'))`).run();
        assertNotNull(f1db.prepare("SELECT 1 FROM data_quality_events WHERE id='SF1-EVT'").get(), '合法实体批次标识应可写入');
        let orphanRejected = false;
        try { f1db.prepare(`INSERT INTO data_quality_events (id,batch_id,event_type,severity,message,created_at)
          VALUES ('SF1-EVT-ORPHAN','SF1-FREE-TEXT-BATCH','x','minor','x',datetime('now'))`).run(); } catch (_) { orphanRejected = true; }
        assert(orphanRejected, '自由文本批次标识必须被 FK 拒绝');
        assert(hasIndex('idx_quality_batch') && hasIndex('idx_quality_events_batch'), '§17 质量批次索引应存在');
      });

      await t('SF1-10 本包新增/重建的表在 foreign_key_check 中零命中（全局裁定 2）', () => {
        const scope = new Set(['production_batches', 'material_lots', 'batch_material_links',
          'batch_process_windows', 'data_lineage_records', 'reconciliation_models',
          'reconciliation_runs', 'plant_calendars']);
        const hits = f1db.pragma('foreign_key_check').filter(r => scope.has(r.table) || scope.has(r.parent));
        assertEq(hits.length, 0, `本包相关表不应有外键孤儿，实为 ${JSON.stringify(hits)}`);
      });

      // —— 路径②③④：v46 库升级 / 整包回滚 / 反向脚本 ——
      const f1Base = path.join(f1Dir, 'base.db');
      try { fs.rmSync(f1Base, { force: true }); } catch (_) {}
      f1db.exec(`VACUUM INTO '${f1Base.replace(/'/g, "''")}'`);
      try { f1db.close(); } catch (_) {}

      // 路径④：反向脚本必须真把 v47 产物摘干净（并已在 LATEST_PACK_ARTIFACTS 登记）
      const f1Up = path.join(f1Dir, 'upgrade.db');
      fs.copyFileSync(f1Base, f1Up);
      let revErr = null, revState = null;
      try {
        const d = new BetterSqliteF1(f1Up);
        reverseEvidenceFixturePacks(d, migF1); require('../helpers/reverse-v117-fixture')(d,migF1); d.exec(migF1.V74_REVERSE_SQL + migF1.V60_REVERSE_SQL + migF1.V59_REVERSE_SQL + V49_REVERSE_SQL + V47_REVERSE_SQL);
        d.pragma('user_version = 46');
        revState = {
          hasBatches: !!d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='production_batches'").get(),
          hasCal: !!d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='plant_calendars'").get(),
          lineageFk: d.prepare("PRAGMA foreign_key_list(data_lineage_records)").all().some(f => f.table === 'production_batches'),
          atCols: d.prepare('PRAGMA table_info(analysis_tasks)').all().map(c => c.name),
          lineageRows: d.prepare('SELECT COUNT(*) AS n FROM data_lineage_records').get().n,
          ver: d.pragma('user_version', { simple: true }),
        };
        d.close();
      } catch (e) { revErr = e; }

      await t('SF1-11 反向脚本：v47 产物全部摘除、库回到 v46 态（血缘数据与行数不丢）', () => {
        if (revErr) throw revErr;
        assertEq(revState.hasBatches, false, 'production_batches 应已删除');
        assertEq(revState.hasCal, false, 'plant_calendars 应已删除');
        assertEq(revState.lineageFk, false, '血缘 batch FK 应已脱掉');
        for (const col of ['production_batch_id', 'runtime_mode', 'evidence_status', 'data_quality_grade']) {
          assert(!revState.atCols.includes(col), `analysis_tasks.${col} 应已删除`);
        }
        assertGt(revState.lineageRows, 0, '反向重建应保住血缘既有行（SF1-8 写入的行）');
        assertEq(revState.ver, 46, '版本应回到 46');
      });

      await t('SF1-12 LATEST_PACK_ARTIFACTS 已登记 v47 的 {drop, check}（串行纪律）', () => {
        const src = fs.readFileSync(path.join(R, 'test/domains/migration-reliability.js'), 'utf8')
          + fs.readFileSync(path.join(R, 'test/run-tests.js'), 'utf8');
        assert(/\n\s*47:\s*\{\s*drop:\s*V47_REVERSE_SQL/.test(src), 'SM2 的 LATEST_PACK_ARTIFACTS 必须登记 v47');
        assert(/V47_REVERSE_SQL\s*=\s*`/.test(src), 'V47_REVERSE_SQL 反向脚本必须存在');
      });

      // 路径②：v46 库升级 → 重迁至 LATEST，产物与 FK 均回补
      let upErr = null, upState = null;
      try {
        const up = dbMod.initDatabase(f1Up);
        upState = {
          ver: up.pragma('user_version', { simple: true }),
          hasBatches: !!up.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='production_batches'").get(),
          lineageFk: up.prepare('PRAGMA foreign_key_list(data_lineage_records)').all()
            .some(f => f.table === 'production_batches' && f.from === 'batch_id'),
          atCols: up.prepare('PRAGMA table_info(analysis_tasks)').all().map(c => c.name),
          fkHits: up.pragma('foreign_key_check').filter(r => r.table === 'data_lineage_records' || r.parent === 'production_batches').length,
          keptRow: !!up.prepare("SELECT 1 FROM data_lineage_records WHERE id='SF1-LIN-KEEP'").get(),
        };
      } catch (e) { upErr = e; }

      await t('SF1-13 v46 库升级路径：重迁至 LATEST，7 表 + 4 列 + 补回 FK 全部回补', () => {
        if (upErr) throw upErr;
        assertEq(upState.ver, migF1.LATEST_MIGRATION_VERSION, '应重迁到 LATEST');
        assertEq(upState.hasBatches, true, 'production_batches 应回补');
        assertEq(upState.lineageFk, true, '血缘 batch FK 应回补');
        for (const col of ['production_batch_id', 'runtime_mode', 'evidence_status', 'data_quality_grade']) {
          assert(upState.atCols.includes(col), `analysis_tasks.${col} 应回补`);
        }
        assertEq(upState.fkHits, 0, '升级后血缘/批次相关外键不应有孤儿');
        assertEq(upState.keptRow, true, '升级重建必须原样保住既有血缘行');
      });

      // 路径③：中途失败 → 整包回滚（造一条 batch_id 无法实体化的血缘孤儿，撞 v47 零孤儿预检）
      const f1Fail = path.join(f1Dir, 'fail.db');
      fs.copyFileSync(f1Base, f1Fail);
      let failThrew = null, failState = null;
      try {
        const d = new BetterSqliteF1(f1Fail);
        reverseEvidenceFixturePacks(d, migF1); require('../helpers/reverse-v117-fixture')(d,migF1); d.exec(migF1.V74_REVERSE_SQL + migF1.V60_REVERSE_SQL + migF1.V59_REVERSE_SQL + V49_REVERSE_SQL + V47_REVERSE_SQL);
        d.prepare(`INSERT INTO data_lineage_records
          (id, entity_type, entity_id, value_kind, acquisition_source, verification_status, quality_grade, batch_id, created_at)
          VALUES ('SF1-ORPHAN-SEED','task','1','OBSERVED','INTERNAL','UNVERIFIED','A','SF1-GHOST-BATCH',datetime('now'))`).run();
        d.pragma('user_version = 46');
        d.close();
      } catch (e) { failThrew = e; }
      await t('SF1-14 失败夹具构造成功（v46 态 + 一条 batch_id 孤儿）', () => {
        if (failThrew) throw failThrew;
      });

      let migThrew = null;
      try { dbMod.initDatabase(f1Fail); } catch (e) { migThrew = e; }
      try {
        const d = new BetterSqliteF1(f1Fail);
        failState = {
          ver: d.pragma('user_version', { simple: true }),
          hasBatches: !!d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='production_batches'").get(),
          lineageFk: d.prepare('PRAGMA foreign_key_list(data_lineage_records)').all().some(f => f.table === 'production_batches'),
          orphanKept: !!d.prepare("SELECT 1 FROM data_lineage_records WHERE id='SF1-ORPHAN-SEED'").get(),
        };
        d.close();
      } catch (_) {}

      await t('SF1-15 中途失败整包回滚：抛 MigrationError、user_version 停在 46、产物一个不落地', () => {
        assertNotNull(migThrew, '零孤儿预检不通过时应抛错而非静默跳过 FK');
        assertEq(migThrew.name, 'MigrationError', '错误类型应为 MigrationError');
        assert(/batch_id/.test(migThrew.message), `报错应点明 batch_id 孤儿，实为：${migThrew.message}`);
        assertNotNull(failState, '应能重新打开失败库');
        assertEq(failState.ver, 46, 'user_version 应仍为 46（整包回滚）');
        assertEq(failState.hasBatches, false, '回滚后 production_batches 不应残留');
        assertEq(failState.lineageFk, false, '回滚后不应残留半截 FK');
        assertEq(failState.orphanKept, true, '原库数据必须原样保留（迁移失败不得动用户数据）');
      });

      // 复原主库单例（前面多次 initDatabase 已把全局 db 指向 fixture）
      try { db = dbMod.initDatabase(path.join(testDir, 'gongzhice.db')); }
      catch (e) { console.log(`${C.yellow}⚠ SF1 复原主库失败: ${e.message}${C.reset}`); }
    }
  }

  // ══ SJ1 V6.0 J1 经济结构合包迁移 ═══════════════════════════════════════════════
  return { db };
}

module.exports = { run };
