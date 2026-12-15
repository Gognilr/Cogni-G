import type Database from 'better-sqlite3';

/**
 * 仅为新写入的原格保留数字出处。既有行没有可验证的数字身份或当时值版本，
 * 不迁入、不从显示名反查。证书单列，不改逐值血缘或历史资格结果。
 */
const DDL: Record<string, string> = {
  lab_measured_cells: `CREATE TABLE lab_measured_cells (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER NOT NULL REFERENCES analysis_tasks(id) ON DELETE CASCADE,
    batch_id TEXT NOT NULL,
    process_code TEXT NOT NULL,
    field_code TEXT NOT NULL,
    observation_id TEXT NOT NULL UNIQUE,
    upstream_id TEXT NOT NULL UNIQUE,
    receipt_id INTEGER NOT NULL,
    source_row INTEGER NOT NULL CHECK(source_row>0),
    reading_key TEXT NOT NULL,
    actual_value REAL NOT NULL,
    unit TEXT NOT NULL CHECK(length(trim(unit))>0),
    observed_at TEXT NOT NULL,
    source_user_id INTEGER NOT NULL CHECK(source_user_id>0),
    recorded_by_user_id INTEGER NOT NULL CHECK(recorded_by_user_id>0 AND recorded_by_user_id<>source_user_id),
    recorded_at TEXT NOT NULL,
    UNIQUE(receipt_id,source_row),
    UNIQUE(task_id,field_code)
  )`,
  lab_cell_review_sources: `CREATE TABLE lab_cell_review_sources (
    source_version TEXT NOT NULL PRIMARY KEY,
    lineage_id TEXT NOT NULL UNIQUE,
    lineage_version INTEGER NOT NULL CHECK(lineage_version>0),
    task_id INTEGER NOT NULL REFERENCES analysis_tasks(id) ON DELETE CASCADE CHECK(task_id>0),
    cell_table TEXT NOT NULL,
    cell_row_id INTEGER NOT NULL CHECK(cell_row_id>0),
    field_code TEXT NOT NULL,
    receipt_id INTEGER NOT NULL,
    source_row INTEGER,
    receipt_sha256 TEXT NOT NULL CHECK(length(receipt_sha256)=64),
    writer_user_id INTEGER NOT NULL CHECK(writer_user_id>0),
    source_kind TEXT NOT NULL CHECK(source_kind IN ('LIMS','LAB_REPORT')),
    source_user_id INTEGER,
    upstream_id TEXT,
    observation_id TEXT UNIQUE,
    model_id INTEGER,
    batch_id TEXT,
    process_code TEXT,
    observed_at TEXT,
    field_id INTEGER,
    sampled_second INTEGER,
    fingerprint TEXT,
    invalidated INTEGER NOT NULL DEFAULT 0 CHECK(invalidated IN (0,1)),
    CHECK(invalidated=1 OR (source_user_id IS NOT NULL AND source_user_id>0
      AND observation_id IS NOT NULL AND model_id IS NOT NULL AND batch_id IS NOT NULL
      AND process_code IS NOT NULL AND observed_at IS NOT NULL
      AND source_row IS NOT NULL AND source_row>0 AND fingerprint IS NOT NULL AND length(fingerprint)=64))
  )`,
  lab_cell_reviews: `CREATE TABLE lab_cell_reviews (
    source_version TEXT NOT NULL PRIMARY KEY REFERENCES lab_cell_review_sources(source_version) ON DELETE CASCADE,
    observation_id TEXT NOT NULL UNIQUE,
    lineage_id TEXT NOT NULL UNIQUE,
    verifier_user_id INTEGER NOT NULL CHECK(verifier_user_id>0),
    receipt_id INTEGER NOT NULL,
    source_row INTEGER NOT NULL CHECK(source_row>0),
    grant_id TEXT NOT NULL CHECK(length(trim(grant_id))>0),
    verified_at TEXT NOT NULL,
    fingerprint TEXT NOT NULL CHECK(length(fingerprint)=64),
    UNIQUE(receipt_id,source_row)
  )`,
  idx_lab_cell_task: 'CREATE INDEX idx_lab_cell_task ON lab_cell_review_sources(task_id, invalidated, field_code)',
  idx_lab_cell_receipt: 'CREATE INDEX idx_lab_cell_receipt ON lab_cell_review_sources(receipt_id)',
  idx_lab_cell_upstream: 'CREATE INDEX idx_lab_cell_upstream ON lab_cell_review_sources(upstream_id)',
  idx_lab_cell_point: 'CREATE INDEX idx_lab_cell_point ON lab_cell_review_sources(field_id,sampled_second)',
  idx_lab_cell_address: 'CREATE INDEX idx_lab_cell_address ON lab_cell_review_sources(cell_table,cell_row_id)',
};

// 同值回写、改后还原、删除再插入不能复活已失效版本。只使用静态表/列名。
// 不锁任务、不挡合法修改；任务生命周期内保留历史指纹。任务删除时移除附件，独立审计不随行清除。
function watch(table: string, where: string, columns = '', insert = false): void {
  const events = insert ? ['DELETE', 'UPDATE', 'INSERT'] : ['DELETE', 'UPDATE'];
  for (const event of events) {
    const name = 'trg_lab_review_' + table + '_' + event.toLowerCase();
    const of = event === 'UPDATE' && columns ? ' OF ' + columns : '';
    const key = event === 'INSERT' ? where.replace(/OLD\./g, 'NEW.') : where;
    DDL[name] = `CREATE TRIGGER ${name} AFTER ${event}${of} ON ${table}
      BEGIN UPDATE lab_cell_review_sources SET invalidated=1 WHERE invalidated=0 AND (${key}); END`;
  }
}

for (const [table, key] of Object.entries({
  task_raw_material_metric_values: 'field_code,value_number,value_text,task_raw_material_id',
  task_process_metric_values: 'field_code,actual_value,task_process_stage_id,task_process_unit_id',
  task_product_result_values: 'field_code,actual_value_number',
  task_stage_result_values: 'result_code,current_value_number,current_value_text,task_process_stage_id',
})) {
  watch(table, `cell_table='${table}' AND cell_row_id=OLD.id`, 'id,task_id,unit,data_source,sampled_at,' + key, true);
}
watch('analysis_tasks', 'task_id=OLD.id',
  'id,task_type,production_batch_id,process_code,data_origin,evidence_window_start,evidence_window_end');
// Progress can retire unsigned tickets, not rewrite the proof of an earlier verification.
DDL.trg_lab_review_task_progress = `CREATE TRIGGER trg_lab_review_task_progress
  AFTER UPDATE OF task_status,analysis_completed_at,is_archived ON analysis_tasks
  BEGIN UPDATE lab_cell_review_sources SET invalidated=1
    WHERE task_id=OLD.id AND invalidated=0 AND NOT EXISTS (
      SELECT 1 FROM lab_cell_reviews r WHERE r.source_version=lab_cell_review_sources.source_version
    ); END`;
watch('production_batches', 'batch_id=OLD.id', 'id,process_code,status,batch_no,voided_at,superseded_by_batch_id');
watch('field_dictionary', 'field_code=OLD.field_code', 'field_code,process_code,unit');
watch('ml_model_registry', 'model_id=OLD.id', 'id,process_code,status,model_version,evidence_sha256,activated_at,approved_at,retired_at');
watch('prediction_observations', 'observation_id=OLD.id OR lineage_id=OLD.actual_lineage_id', '', true);
watch('data_lineage_records', 'lineage_id=OLD.id OR upstream_id=OLD.id', '', true);
watch('data_usage_links', "lineage_id=OLD.lineage_id AND OLD.consumer_type='task'", '', true);
watch('data_transformations', 'lineage_id=OLD.output_lineage_id', '', true);
watch('historian_import_batches', 'receipt_id=OLD.batch_id');
watch('historian_receipt_bindings', 'receipt_id=OLD.batch_id', '', true);
watch('lab_measured_cells', "cell_table='lab_measured_cells' AND cell_row_id=OLD.id", '', true);
watch('task_import_handoff_links', 'task_id=OLD.task_id AND receipt_id=OLD.batch_id');
watch('users', 'writer_user_id=OLD.id OR source_user_id=OLD.id', 'id,username,display_name,is_active,account_kind,created_at');
for (const table of ['historian_observations', 'historian_observation_sources', 'historian_observation_contributions']) {
  watch(table, 'field_id=OLD.field_id AND sampled_second=OLD.sampled_second', '', true);
}
DDL.trg_lab_review_no_revival = `CREATE TRIGGER trg_lab_review_no_revival
  BEFORE UPDATE ON lab_cell_review_sources WHEN OLD.invalidated=1 OR NEW.invalidated<>1
  BEGIN SELECT RAISE(ABORT,'LAB_CELL_SOURCE_IMMUTABLE'); END`;
DDL.trg_lab_review_match = `CREATE TRIGGER trg_lab_review_match BEFORE INSERT ON lab_cell_reviews
  WHEN NOT EXISTS (SELECT 1 FROM lab_cell_review_sources s
    WHERE s.source_version=NEW.source_version AND s.invalidated=0 AND s.fingerprint=NEW.fingerprint
    AND s.observation_id=NEW.observation_id AND s.lineage_id=NEW.lineage_id
    AND s.receipt_id=NEW.receipt_id AND s.source_row=NEW.source_row AND s.source_user_id<>NEW.verifier_user_id
    AND (s.writer_user_id<>NEW.verifier_user_id OR (s.cell_table='lab_measured_cells'
      AND EXISTS (SELECT 1 FROM lab_measured_cells d WHERE d.id=s.cell_row_id AND d.observation_id=s.observation_id
        AND d.recorded_by_user_id=NEW.verifier_user_id AND d.upstream_id=s.upstream_id AND d.source_user_id=s.source_user_id))))
  BEGIN SELECT RAISE(ABORT,'LAB_CELL_REVIEW_MISMATCH'); END`;
DDL.trg_lab_measured_immutable = `CREATE TRIGGER trg_lab_measured_immutable BEFORE UPDATE ON lab_measured_cells
  BEGIN SELECT RAISE(ABORT,'LAB_MEASUREMENT_IMMUTABLE'); END`;
DDL.trg_lab_review_immutable = `CREATE TRIGGER trg_lab_review_immutable BEFORE UPDATE ON lab_cell_reviews
  BEGIN SELECT RAISE(ABORT,'LAB_CELL_REVIEW_IMMUTABLE'); END`;

export function verifyLabCellReviews(db: Database.Database): void {
  for (const table of ['lab_measured_cells', 'lab_cell_review_sources', 'lab_cell_reviews']) {
    if (db.pragma('foreign_key_check(' + table + ')', { simple: true }) !== undefined) {
      throw new Error('LAB_CELL_REVIEW_ORPHAN:' + table);
    }
  }
  const lookup = db.prepare('SELECT sql FROM sqlite_master WHERE name=?');
  for (const [name, ddl] of Object.entries(DDL)) {
    const stored = lookup.get(name) as {sql: string} | undefined;
    if (stored?.sql !== ddl) throw new Error('LAB_CELL_REVIEW_SCHEMA_INCOMPLETE:' + name);
  }
}

export function upLabCellReviews(db: Database.Database): void {
  db.transaction(() => {
    for (const sql of Object.values(DDL)) db.exec(sql);
    verifyLabCellReviews(db);
  })();
}

export const LAB_CELL_REVIEWS_REVERSE_SQL = Object.entries(DDL).reverse().map(([name, sql]) =>
  'DROP ' + sql.split(' ')[1] + ' IF EXISTS ' + name + ';').join('\n');

export function downLabCellReviews(db: Database.Database): void {
  db.transaction(() => db.exec(LAB_CELL_REVIEWS_REVERSE_SQL))();
}
