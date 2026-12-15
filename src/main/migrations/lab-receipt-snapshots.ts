import type Database from 'better-sqlite3';
import { MigrationError } from './types';

// 只给今后从登记回执签发的独立实测格增加附件。先写附件，再签证、写审计，
// 全部在同一事务内；延迟外键不允许只留附件。已有签证不能倒填，也不从现配置升级。
const schema: Record<string,string> = {
  lab_receipt_snapshots: `CREATE TABLE lab_receipt_snapshots (
    source_version TEXT NOT NULL PRIMARY KEY REFERENCES lab_cell_reviews(source_version)
      ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    fingerprint TEXT NOT NULL UNIQUE CHECK(length(fingerprint)=64 AND fingerprint NOT GLOB '*[^0-9a-f]*'),
    alignment_json TEXT NOT NULL CHECK(json_valid(alignment_json) AND json_extract(alignment_json,'$.format') IS 2)
  )`,
  trg_lab_receipt_snapshot_issue: `CREATE TRIGGER trg_lab_receipt_snapshot_issue BEFORE INSERT ON lab_receipt_snapshots
    WHEN EXISTS (SELECT 1 FROM lab_cell_reviews WHERE source_version=NEW.source_version)
      OR EXISTS (SELECT 1 FROM lab_receipt_snapshots WHERE source_version=NEW.source_version)
      OR NOT EXISTS (SELECT 1 FROM lab_cell_review_sources s JOIN lab_measured_cells d
        ON d.id=s.cell_row_id AND d.observation_id=s.observation_id AND d.task_id=s.task_id
        WHERE s.source_version=NEW.source_version AND s.fingerprint=NEW.fingerprint
          AND s.cell_table='lab_measured_cells' AND s.source_kind='LIMS' AND s.invalidated=0)
    BEGIN SELECT RAISE(ABORT,'LAB_SNAPSHOT_NOT_NEW'); END`,
  trg_lab_receipt_snapshot_required: `CREATE TRIGGER trg_lab_receipt_snapshot_required BEFORE INSERT ON lab_cell_reviews
    WHEN EXISTS (SELECT 1 FROM lab_cell_review_sources s WHERE s.source_version=NEW.source_version
      AND s.cell_table='lab_measured_cells') AND NOT EXISTS (
        SELECT 1 FROM lab_receipt_snapshots x WHERE x.source_version=NEW.source_version AND x.fingerprint=NEW.fingerprint)
    BEGIN SELECT RAISE(ABORT,'LAB_SNAPSHOT_REQUIRED'); END`,
  trg_lab_receipt_snapshot_immutable: `CREATE TRIGGER trg_lab_receipt_snapshot_immutable BEFORE UPDATE ON lab_receipt_snapshots
    BEGIN SELECT RAISE(ABORT,'LAB_SNAPSHOT_IMMUTABLE'); END`,
};

// 旧版已经覆盖原格、原件、版本、任务起止、批次、观测、绑定等；这里仅补缺的
// 时间、规则和映射依据。改后恢复也不复活。仅失效有新快照的来源；不删除已签证书。
function watch(table: string, predicate: string, columns = '', insert = true) {
  for (const op of insert ? ['DELETE','UPDATE','INSERT'] : ['DELETE','UPDATE']) {
    const name = 'trg_lab_snapshot_' + table + '_' + op.toLowerCase();
    const changed = columns && op === 'UPDATE' ? ' OF ' + columns : '';
    const old = predicate.replace(/row\./g,'OLD.');
    const next = predicate.replace(/row\./g,'NEW.');
    const match = op === 'UPDATE' ? '('+old+') OR ('+next+')' : op === 'INSERT' ? next : old;
    schema[name] = `CREATE TRIGGER ${name} AFTER ${op}${changed} ON ${table}
      BEGIN UPDATE lab_cell_review_sources SET invalidated=1 WHERE invalidated=0 AND source_version IN (
        SELECT s.source_version FROM lab_cell_review_sources s JOIN lab_receipt_snapshots x
          ON x.source_version=s.source_version WHERE ${match}
      ); END`;
  }
}

watch('analysis_tasks','s.task_id=row.id','evidence_window_source,evidence_status',false);
watch('production_batches','s.batch_id=row.id','data_origin',false);
watch('steady_state_windows',`(s.task_id=row.task_id AND row.status='confirmed')
  OR json_extract(x.alignment_json,'$.window.steadyId')=row.window_id`,
  'window_id,task_id,win_start,win_end,status,process_code,data_origin');
watch('batch_process_windows',`json_extract(x.alignment_json,'$.window.steadyId')=row.steady_state_window_id`,
  'id,batch_id,process_code,window_type,window_start,window_end,steady_state_window_id,data_origin');
watch('historian_corrected_windows',`json_extract(x.alignment_json,'$.window.steadyId')=row.window_id`);
watch('quality_lag_configs',`row.enabled=1 AND row.quality_field_code=s.field_code AND EXISTS (
    SELECT 1 FROM field_dictionary d WHERE d.field_code=row.process_field_code AND d.process_code=s.process_code)`,
  'id,enabled,quality_field_code,process_field_code,lag_minutes_min,lag_minutes_max');
watch('field_dictionary',`s.process_code=row.process_code AND (s.field_code=row.field_code OR EXISTS (
    SELECT 1 FROM quality_lag_configs q WHERE q.enabled=1 AND q.quality_field_code=s.field_code
      AND q.process_field_code=row.field_code))`,'field_code,process_code,metadata_version,lag_minutes');
watch('historian_import_mapping_receipts','s.receipt_id=row.batch_id');
watch('source_profiles',`json_extract(x.alignment_json,'$.mapping.profileId')=row.profile_id
    AND json_extract(x.alignment_json,'$.mapping.profileVersion')=row.version`,
  'profile_id,version,status,current_mapping_revision,process_code,adapter_kind,default_timezone');
for (const table of ['source_profile_mapping_revisions','source_profile_mappings']) {
  watch(table,`json_extract(x.alignment_json,'$.mapping.profileId')=row.profile_id
    AND json_extract(x.alignment_json,'$.mapping.profileVersion')=row.profile_version
    AND json_extract(x.alignment_json,'$.mapping.revision')=row.mapping_revision`);
}

export function verifyLabReceiptSnapshots(db: Database.Database): void {
  const lookup = db.prepare('SELECT sql FROM main.sqlite_schema WHERE name=?');
  for (const [name,ddl] of Object.entries(schema)) {
    if ((lookup.get(name) as {sql:string}|undefined)?.sql !== ddl) throw new MigrationError('化验回执核验依据结构不符：'+name);
  }
  if (db.prepare('PRAGMA foreign_key_check(lab_receipt_snapshots)').get()) {
    throw new MigrationError('化验回执核验依据引用不完整');
  }
}

export function upLabReceiptSnapshots(db: Database.Database): void {
  db.transaction(() => {
    for (const sql of Object.values(schema)) db.exec(sql);
    verifyLabReceiptSnapshots(db);
  })();
}

// 仅用于隔离逆向检查；真实恢复应还原升级前的完整副本。
export const LAB_RECEIPT_SNAPSHOTS_REVERSE_SQL = Object.keys(schema).reverse().map(
  name => 'DROP '+(name === 'lab_receipt_snapshots' ? 'TABLE' : 'TRIGGER')+' IF EXISTS '+name+';'
).join('\n');
