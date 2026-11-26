/**
 * 迁移 v49：V6.0 F2：data_quality_events 批次实体化并补 production_batches 外键
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration, MigrationError } from './types';

export const migration: VersionedMigration = {
  // V6.0 F2：H1 的 data_quality_events.batch_id 从自由文本升级为生产批次实体 FK。
  // 存量自由文本不可猜测映射；发现任一未实体化值即整包回滚，交由组装台人工处理。
  version: 49,
  label: 'V6.0 F2：data_quality_events 批次实体化并补 production_batches 外键',
  statements: [],
  run: (db) => {
    const exists = (name: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
    for (const name of ['data_quality_events', 'data_quality_assessments', 'field_dictionary', 'production_batches']) {
      if (!exists(name)) throw new MigrationError(`[v49] 前置表 ${name} 缺席，不能升级质量例外批次外键`);
    }
    const fkBefore = (db.pragma('foreign_key_check') as unknown[]).length;
    const already = (db.prepare('PRAGMA foreign_key_list(data_quality_events)').all() as Array<{ table: string; from: string }>)
      .some(f => f.table === 'production_batches' && f.from === 'batch_id');
    if (already) return;
    const invalid = db.prepare(`SELECT batch_id,COUNT(*) AS n FROM data_quality_events
      WHERE batch_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM production_batches b WHERE b.id=data_quality_events.batch_id)
      GROUP BY batch_id ORDER BY n DESC, batch_id LIMIT 8`).all() as Array<{ batch_id: string; n: number }>;
    if (invalid.length) throw new MigrationError(`[v49] data_quality_events 存在未实体化的自由文本批次标识：${invalid.map(x => `${x.batch_id}(${x.n})`).join('、')}；请先在批次组装中完成绑定，迁移不会静默清空或猜测映射。`);
    const before = (db.prepare('SELECT COUNT(*) AS n FROM data_quality_events').get() as { n: number }).n;
    // SQLite 每次 schema 变更会重解析所有触发器。M4 的最小旧库可带 audit_logs 的
    // 早期缺列形态，v45 守卫触发器虽已存在却会在重解析时以 OLD 报错，阻断完全无关的
    // 表重建。先原样缓存/摘下两只守卫，重建后仅在 audit_logs 仍具所需列时原样恢复。
    const auditGuards = db.prepare(`SELECT name,sql FROM sqlite_master WHERE type='trigger'
      AND name IN ('trg_audit_logs_append_only_update','trg_audit_logs_append_only_delete')`).all() as Array<{ name: string; sql: string }>;
    for (const guard of auditGuards) db.exec(`DROP TRIGGER IF EXISTS ${guard.name}`);
    // 某些历史最小 fixture 带有与本表无关、但已损坏的 audit 触发器；SQLite 默认
    // ALTER RENAME 会全局重解析它们而使无关的批次 FK 升级失败。此表没有 view/trigger
    // 依赖，故仅在本次 rename 期间启用 legacy 行为，避免重写无关审计对象。
    db.exec(`CREATE TABLE _v49_data_quality_events_new (
      id TEXT PRIMARY KEY, assessment_id TEXT, batch_id TEXT, field_code TEXT,
      event_type TEXT NOT NULL, severity TEXT NOT NULL, message TEXT NOT NULL, raw_value_json TEXT,
      resolved INTEGER NOT NULL DEFAULT 0, resolved_by TEXT, resolved_at TEXT, created_at TEXT NOT NULL,
      FOREIGN KEY (assessment_id) REFERENCES data_quality_assessments(id),
      FOREIGN KEY (field_code) REFERENCES field_dictionary(field_code),
      FOREIGN KEY (batch_id) REFERENCES production_batches(id)
    )`);
    const cols = 'id,assessment_id,batch_id,field_code,event_type,severity,message,raw_value_json,resolved,resolved_by,resolved_at,created_at';
    db.exec(`INSERT INTO _v49_data_quality_events_new (${cols}) SELECT ${cols} FROM data_quality_events`);
    db.exec('DROP TABLE data_quality_events');
    const legacyAlterTable = db.pragma('legacy_alter_table', { simple: true }) === 1;
    db.pragma('legacy_alter_table = ON');
    try {
      db.exec('ALTER TABLE _v49_data_quality_events_new RENAME TO data_quality_events');
    } finally {
      db.pragma(legacyAlterTable ? 'legacy_alter_table = ON' : 'legacy_alter_table = OFF');
    }
    db.exec('CREATE INDEX IF NOT EXISTS idx_quality_events_batch ON data_quality_events(batch_id)');
    const auditCols = exists('audit_logs') ? new Set((db.prepare('PRAGMA table_info(audit_logs)').all() as Array<{ name: string }>).map(x => x.name)) : new Set<string>();
    if (auditCols.has('entry_hash')) for (const guard of auditGuards) db.exec(guard.sql);
    const after = (db.prepare('SELECT COUNT(*) AS n FROM data_quality_events').get() as { n: number }).n;
    if (after !== before) throw new MigrationError(`[v49] data_quality_events 重建后行数 ${after} ≠ ${before}`);
    const fkAfter = (db.pragma('foreign_key_check') as unknown[]).length;
    if (fkAfter > fkBefore) throw new MigrationError(`[v49] foreign_key_check 由 ${fkBefore} 升至 ${fkAfter}`);
  },
};
