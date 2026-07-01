/**
 * migrate-4level-to-dict.js
 * CogniGraph Builder Phase 0 — 一次性迁移脚本
 *
 * 作用：把四层定义表中的字段元数据（safe_range / sensitivity / standard_field_type / masking_required 等）
 *       灌进 field_dictionary，使 rule-engine / 脱敏管道 / layer6 可改查字典表，
 *       四层结构表才能在 Phase 5 安全删除。
 *
 * 用法：node scripts/migrate-4level-to-dict.js
 *
 * 幂等：field_dictionary 使用 ON CONFLICT(field_code) DO UPDATE，重复跑无副作用。
 * 范围：只读四层定义表，只写 field_dictionary，不删任何旧数据。
 */

'use strict';

const path = require('path');
const os   = require('os');

// 数据库路径与主进程保持一致
const DB_PATH = path.join(
  os.homedir(),
  'AppData', 'Roaming',
  'chemical-process-decision-client',
  'chemical-decision.db'
);

let Database;
try {
  Database = require('better-sqlite3');
} catch (e) {
  console.error('[migrate] 需要先安装依赖：npm install');
  process.exit(1);
}

const db = new Database(DB_PATH, { readonly: false });
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = OFF'); // 迁移期间关闭外键约束，避免顺序问题

const now = new Date().toISOString();
let inserted = 0, updated = 0, skipped = 0;

const upsert = db.prepare(`
  INSERT INTO field_dictionary
    (field_code, field_name, unit, data_type, field_category,
     standard_field_type, sensitivity_level, masking_required,
     safe_range_min, safe_range_max, constraint_type, description,
     created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(field_code) DO UPDATE SET
    field_name          = excluded.field_name,
    unit                = excluded.unit,
    data_type           = excluded.data_type,
    field_category      = excluded.field_category,
    standard_field_type = COALESCE(excluded.standard_field_type, field_dictionary.standard_field_type),
    sensitivity_level   = COALESCE(excluded.sensitivity_level, field_dictionary.sensitivity_level),
    masking_required    = COALESCE(excluded.masking_required, field_dictionary.masking_required),
    safe_range_min      = COALESCE(excluded.safe_range_min, field_dictionary.safe_range_min),
    safe_range_max      = COALESCE(excluded.safe_range_max, field_dictionary.safe_range_max),
    constraint_type     = COALESCE(excluded.constraint_type, field_dictionary.constraint_type),
    description         = COALESCE(excluded.description, field_dictionary.description),
    updated_at          = excluded.updated_at
`);

function runUpsert(row) {
  const existed = db.prepare('SELECT 1 FROM field_dictionary WHERE field_code = ?').get(row.field_code);
  upsert.run(
    row.field_code,
    row.field_name || row.field_code,
    row.unit || null,
    row.data_type || 'number',
    row.field_category || null,
    row.standard_field_type || null,
    row.sensitivity_level || 'medium',
    row.masking_required ?? 0,
    row.safe_range_min ?? null,
    row.safe_range_max ?? null,
    row.constraint_type || 'soft',
    row.description || null,
    now, now,
  );
  if (existed) updated++; else inserted++;
}

db.transaction(() => {

  // ── 1. process_metric_definitions → field_category = 'process' ─────────────
  let tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='process_metric_definitions'").get();
  if (tables) {
    const rows = db.prepare('SELECT * FROM process_metric_definitions').all();
    console.log(`[migrate] process_metric_definitions: ${rows.length} 条`);
    for (const r of rows) {
      if (!r.field_code) { skipped++; continue; }
      runUpsert({
        field_code:          r.field_code,
        field_name:          r.field_name,
        unit:                r.unit,
        data_type:           r.data_type || 'number',
        field_category:      'process',
        standard_field_type: r.standard_field_type || null,
        sensitivity_level:   r.sensitivity_level || 'medium',
        masking_required:    r.masking_required ?? 0,
        safe_range_min:      r.safe_range_min ?? null,
        safe_range_max:      r.safe_range_max ?? null,
        constraint_type:     r.constraint_type || 'soft',
        description:         r.description || null,
      });
    }
  }

  // ── 2. product_quality_metric_definitions → field_category = 'product' ─────
  tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='product_quality_metric_definitions'").get();
  if (tables) {
    const rows = db.prepare('SELECT * FROM product_quality_metric_definitions').all();
    console.log(`[migrate] product_quality_metric_definitions: ${rows.length} 条`);
    for (const r of rows) {
      if (!r.field_code) { skipped++; continue; }
      runUpsert({
        field_code:          r.field_code,
        field_name:          r.field_name,
        unit:                r.unit,
        data_type:           r.data_type || 'number',
        field_category:      'product',
        standard_field_type: r.standard_field_type || null,
        sensitivity_level:   r.sensitivity_level || 'high',
        masking_required:    r.masking_required ?? 0,
        safe_range_min:      r.safe_range_min ?? null,
        safe_range_max:      r.safe_range_max ?? null,
        constraint_type:     r.constraint_type || 'soft',
        description:         r.description || null,
      });
    }
  }

  // ── 3. stage_result_definitions → field_category = 'intermediate' ──────────
  tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='stage_result_definitions'").get();
  if (tables) {
    const rows = db.prepare('SELECT * FROM stage_result_definitions').all();
    console.log(`[migrate] stage_result_definitions: ${rows.length} 条`);
    for (const r of rows) {
      const code = r.result_code || r.field_code;
      if (!code) { skipped++; continue; }
      runUpsert({
        field_code:          code,
        field_name:          r.result_name || r.field_name || code,
        unit:                r.unit || null,
        data_type:           'number',
        field_category:      'intermediate',
        standard_field_type: null,
        sensitivity_level:   'medium',
        masking_required:    0,
        safe_range_min:      null,
        safe_range_max:      null,
        constraint_type:     'soft',
        description:         null,
      });
    }
  }

})();

db.pragma('foreign_keys = ON');
db.close();

console.log(`\n[migrate] 完成：新增 ${inserted} 条，更新 ${updated} 条，跳过 ${skipped} 条（无 field_code）`);
console.log('[migrate] field_dictionary 现有条目：',
  new Database(DB_PATH, { readonly: true }).prepare('SELECT COUNT(*) AS n FROM field_dictionary').get().n
);
