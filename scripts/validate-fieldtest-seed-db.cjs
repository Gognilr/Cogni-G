'use strict';

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const REQUIRED_TABLES = [
  'system_runtime_profiles', 'historian_import_batches', 'steady_state_windows',
  'field_dictionary', 'historian_field_keys', 'historian_observations',
  'historian_observation_sources', 'historian_observation_contributions',
];
const SYNTHETIC_ORIGIN = 'SYNTHETIC_DEMO';
const REQUIRED_HISTORIAN_COLUMNS = {
  historian_import_batches: ['batch_id', 'process_code', 'data_origin', 'pack_id'],
  steady_state_windows: ['window_id', 'batch_id', 'process_code', 'data_origin', 'pack_id'],
  field_dictionary: ['field_code', 'process_code'],
  historian_field_keys: ['field_id', 'field_code'],
  historian_observations: ['field_id', 'sampled_second', 'value'],
  historian_observation_sources: ['field_id', 'sampled_second', 'batch_id'],
  historian_observation_contributions: ['field_id', 'sampled_second', 'batch_id', 'candidate_value'],
};

function tableExists(db, table) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=? LIMIT 1").get(table));
}

function hasColumn(db, table, column) {
  return db.prepare(`PRAGMA table_info("${table}")`).all().some((row) => row.name === column);
}

function validateFieldTestSeedDb(dbPath) {
  const absolute = path.resolve(dbPath);
  if (!fs.existsSync(absolute)) throw new Error(`field-test seed DB 不存在：${absolute}`);
  const db = new Database(absolute, { readonly: true, fileMustExist: true });
  try {
    const errors = [];
    const missingTables = REQUIRED_TABLES.filter((table) => !tableExists(db, table));
    if (missingTables.length > 0) errors.push(`缺少必需表：${missingTables.join(', ')}`);

    const userVersion = db.pragma('user_version', { simple: true });
    if (userVersion < 119) errors.push(`seed DB schema 版本不足：user_version=${userVersion}，要求至少 119`);
    const malformedTables = [];
    for (const [table, columns] of Object.entries(REQUIRED_HISTORIAN_COLUMNS)) {
      if (!tableExists(db, table)) continue;
      const actual = new Set((db.prepare(`PRAGMA table_info("${table}")`).all()).map((row) => row.name));
      const missing = columns.filter((column) => !actual.has(column));
      if (missing.length) malformedTables.push(`${table} 缺列 ${missing.join(',')}`);
    }
    errors.push(...malformedTables);

    const quick = db.pragma('quick_check', { simple: true });
    if (quick !== 'ok') errors.push(`quick_check=${quick}`);
    const foreignKeys = db.pragma('foreign_key_check');
    if (foreignKeys.length > 0) errors.push(`foreign_key_check 非空：${JSON.stringify(foreignKeys.slice(0, 3))}`);

    if (tableExists(db, 'system_runtime_profiles')) {
      const active = db.prepare('SELECT mode, created_by, activated_at FROM system_runtime_profiles WHERE is_active=1 ORDER BY id').all();
      if (active.length > 0) errors.push(`seed DB 不得带 active runtime profile：${JSON.stringify(active)}`);
    }

    // J84: 首启模式只能由本次装机的人选择。旧 seed DB 若残留历史初始化审计，
    // 阶段 9 会把它误当成本次选择，破坏 first_run_prompt 的归因，因此也必须清零。
    if (tableExists(db, 'audit_logs')) {
      const staleRuntimeAudits = db.prepare(
        "SELECT id, action_code, detail_json FROM audit_logs WHERE action_code IN ('RUNTIME_PRODUCTION_INITIALIZED','RUNTIME_MODE_INITIALIZED') ORDER BY id"
      ).all();
      if (staleRuntimeAudits.length > 0) {
        errors.push(`seed DB 不得带历史 runtime 初始化审计：${JSON.stringify(staleRuntimeAudits.slice(0, 3))}`);
      }
    }

    const provenance = {};
    for (const table of ['historian_import_batches', 'steady_state_windows']) {
      if (!tableExists(db, table)) continue;
      if (!hasColumn(db, table, 'data_origin') || !hasColumn(db, table, 'pack_id')) {
        errors.push(`${table} 缺少 data_origin 或 pack_id`);
        continue;
      }
      const origins = db.prepare(`SELECT COALESCE(data_origin,'(NULL)') AS origin, COUNT(*) AS n FROM "${table}" GROUP BY 1 ORDER BY 1`).all();
      provenance[table] = origins;
      const legacy = db.prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE data_origin='LEGACY_EXISTING'`).get().n;
      const missingPack = db.prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE data_origin IS NULL OR pack_id IS NULL OR trim(pack_id)=''`).get().n;
      const nonSynthetic = db.prepare(`SELECT COUNT(*) AS n FROM "${table}"
        WHERE data_origin IS NULL OR data_origin<>?`).get(SYNTHETIC_ORIGIN).n;
      if (legacy > 0) errors.push(`${table} 仍有 ${legacy} 条 LEGACY_EXISTING`);
      if (missingPack > 0) errors.push(`${table} 有 ${missingPack} 条缺 pack_id/来源`);
      if (nonSynthetic > 0) errors.push(`${table} 有 ${nonSynthetic} 条非 ${SYNTHETIC_ORIGIN} 来源`);
    }

    const canonicalProvenance = {};
    if (malformedTables.length === 0 &&
      ['historian_import_batches', 'historian_observations', 'historian_observation_sources', 'historian_observation_contributions']
        .every((table) => tableExists(db, table))) {
      const sourceReceiptProblems = db.prepare(`SELECT COUNT(*) AS n
        FROM historian_observation_sources s
        LEFT JOIN historian_import_batches b ON b.batch_id=s.batch_id
        LEFT JOIN historian_field_keys k ON k.field_id=s.field_id
        LEFT JOIN field_dictionary f ON f.field_code=k.field_code
        WHERE b.batch_id IS NULL OR k.field_id IS NULL OR f.field_code IS NULL
          OR b.process_code IS NULL OR trim(b.process_code)=''
          OR b.data_origin IS NULL OR b.data_origin<>?
          OR b.pack_id IS NULL OR trim(b.pack_id)=''
          OR (f.process_code IS NOT NULL AND (trim(f.process_code)='' OR f.process_code<>b.process_code))`).get(SYNTHETIC_ORIGIN).n;
      const contributionReceiptProblems = db.prepare(`SELECT COUNT(*) AS n
        FROM historian_observation_contributions c
        LEFT JOIN historian_import_batches b ON b.batch_id=c.batch_id
        LEFT JOIN historian_field_keys k ON k.field_id=c.field_id
        LEFT JOIN field_dictionary f ON f.field_code=k.field_code
        WHERE b.batch_id IS NULL OR k.field_id IS NULL OR f.field_code IS NULL
          OR b.process_code IS NULL OR trim(b.process_code)=''
          OR b.data_origin IS NULL OR b.data_origin<>?
          OR b.pack_id IS NULL OR trim(b.pack_id)=''
          OR (f.process_code IS NOT NULL AND (trim(f.process_code)='' OR f.process_code<>b.process_code))`).get(SYNTHETIC_ORIGIN).n;
      canonicalProvenance.source_receipt_origins = db.prepare(`SELECT COALESCE(b.data_origin,'(ORPHAN_OR_NULL)') AS origin, COUNT(*) AS n
        FROM historian_observation_sources s LEFT JOIN historian_import_batches b ON b.batch_id=s.batch_id
        GROUP BY 1 ORDER BY 1`).all();
      canonicalProvenance.contribution_receipt_origins = db.prepare(`SELECT COALESCE(b.data_origin,'(ORPHAN_OR_NULL)') AS origin, COUNT(*) AS n
        FROM historian_observation_contributions c LEFT JOIN historian_import_batches b ON b.batch_id=c.batch_id
        GROUP BY 1 ORDER BY 1`).all();
      if (sourceReceiptProblems > 0) errors.push(`historian_observation_sources 有 ${sourceReceiptProblems} 条引用孤儿回执或非允许演示来源，或字段/回执工艺不一致`);
      if (contributionReceiptProblems > 0) errors.push(`historian_observation_contributions 有 ${contributionReceiptProblems} 条引用孤儿回执或非允许演示来源，或字段/回执工艺不一致`);

      const invalidProof = db.prepare(`SELECT COUNT(*) AS n FROM historian_observations o
        WHERE NOT EXISTS (
          SELECT 1 FROM historian_observation_contributions c
           WHERE c.field_id=o.field_id AND c.sampled_second=o.sampled_second
        ) OR NOT EXISTS (
          SELECT 1 FROM historian_observation_sources s
          JOIN historian_observation_contributions c
            ON c.field_id=s.field_id AND c.sampled_second=s.sampled_second AND c.batch_id=s.batch_id
           AND c.candidate_value=o.value
           WHERE s.field_id=o.field_id AND s.sampled_second=o.sampled_second
        ) OR EXISTS (
          SELECT 1 FROM historian_observation_sources s
          WHERE s.field_id=o.field_id AND s.sampled_second=o.sampled_second
            AND NOT EXISTS (
              SELECT 1 FROM historian_observation_contributions c
               WHERE c.field_id=s.field_id AND c.sampled_second=s.sampled_second
                 AND c.batch_id=s.batch_id AND c.candidate_value=o.value
            )
        )`).get().n;
      const invalidWindowReceipt = tableExists(db, 'steady_state_windows')
        ? db.prepare(`SELECT COUNT(*) AS n FROM steady_state_windows w
            LEFT JOIN historian_import_batches b ON b.batch_id=w.batch_id
            WHERE b.batch_id IS NULL
              OR w.process_code IS NULL OR trim(w.process_code)=''
              OR b.process_code IS NULL OR trim(b.process_code)=''
              OR w.process_code<>b.process_code
              OR w.data_origin IS NULL OR w.data_origin<>b.data_origin
              OR w.pack_id IS NULL OR trim(w.pack_id)='' OR b.pack_id IS NULL OR trim(b.pack_id)=''
              OR w.pack_id<>b.pack_id`).get().n
        : 0;
      canonicalProvenance.invalid_observation_proof_count = invalidProof;
      canonicalProvenance.window_receipt_mismatch_count = invalidWindowReceipt;
      if (invalidProof > 0) errors.push(`historian_observations 有 ${invalidProof} 条缺少完整来源或匹配贡献`);
      if (invalidWindowReceipt > 0) errors.push(`steady_state_windows 有 ${invalidWindowReceipt} 条工艺/pack/来源与回执不一致`);
    }

    const summary = {
      db_path: absolute,
      user_version: userVersion,
      quick_check: quick,
      foreign_key_check: foreignKeys,
      active_runtime_profiles: tableExists(db, 'system_runtime_profiles')
        ? db.prepare('SELECT mode, created_by, activated_at FROM system_runtime_profiles WHERE is_active=1 ORDER BY id').all()
        : [],
      stale_runtime_audits: tableExists(db, 'audit_logs')
        ? db.prepare("SELECT id, action_code, detail_json FROM audit_logs WHERE action_code IN ('RUNTIME_PRODUCTION_INITIALIZED','RUNTIME_MODE_INITIALIZED') ORDER BY id").all()
        : [],
      provenance,
      canonical_provenance: canonicalProvenance,
      valid: errors.length === 0,
      errors,
    };
    if (errors.length > 0) {
      const error = new Error(`field-test seed DB 预检失败：${errors.join('；')}`);
      error.summary = summary;
      throw error;
    }
    return summary;
  } finally {
    db.close();
  }
}

module.exports = { validateFieldTestSeedDb };

if (require.main === module) {
  const target = process.argv[2];
  if (!target) {
    console.error('用法：node scripts/validate-fieldtest-seed-db.cjs <chemical-decision.db>');
    process.exit(2);
  }
  try {
    console.log(JSON.stringify(validateFieldTestSeedDb(target), null, 2));
  } catch (error) {
    if (error && error.summary) console.error(JSON.stringify(error.summary, null, 2));
    else console.error(error && error.stack ? error.stack : error);
    process.exit(1);
  }
}
