'use strict';

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const REQUIRED_TABLES = ['system_runtime_profiles', 'historian_import_batches', 'historian_samples', 'steady_state_windows'];
const SYNTHETIC_ORIGIN = 'SYNTHETIC_DEMO';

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
    for (const table of ['historian_import_batches', 'historian_samples', 'steady_state_windows']) {
      if (!tableExists(db, table)) continue;
      if (!hasColumn(db, table, 'data_origin') || !hasColumn(db, table, 'pack_id')) {
        errors.push(`${table} 缺少 data_origin 或 pack_id`);
        continue;
      }
      const origins = db.prepare(`SELECT COALESCE(data_origin,'(NULL)') AS origin, COUNT(*) AS n FROM "${table}" GROUP BY 1 ORDER BY 1`).all();
      provenance[table] = origins;
      const legacy = db.prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE data_origin='LEGACY_EXISTING'`).get().n;
      const missingPack = db.prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE data_origin IS NULL OR pack_id IS NULL OR trim(pack_id)=''`).get().n;
      const nonSynthetic = db.prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE data_origin<>?`).get(SYNTHETIC_ORIGIN).n;
      if (legacy > 0) errors.push(`${table} 仍有 ${legacy} 条 LEGACY_EXISTING`);
      if (missingPack > 0) errors.push(`${table} 有 ${missingPack} 条缺 pack_id/来源`);
      if (nonSynthetic > 0) errors.push(`${table} 有 ${nonSynthetic} 条非 ${SYNTHETIC_ORIGIN} 来源`);
    }

    const summary = {
      db_path: absolute,
      user_version: db.pragma('user_version', { simple: true }),
      quick_check: quick,
      foreign_key_check: foreignKeys,
      active_runtime_profiles: tableExists(db, 'system_runtime_profiles')
        ? db.prepare('SELECT mode, created_by, activated_at FROM system_runtime_profiles WHERE is_active=1 ORDER BY id').all()
        : [],
      stale_runtime_audits: tableExists(db, 'audit_logs')
        ? db.prepare("SELECT id, action_code, detail_json FROM audit_logs WHERE action_code IN ('RUNTIME_PRODUCTION_INITIALIZED','RUNTIME_MODE_INITIALIZED') ORDER BY id").all()
        : [],
      provenance,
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
