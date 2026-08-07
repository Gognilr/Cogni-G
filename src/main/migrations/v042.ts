/**
 * 迁移 v42：V6.0 Q1 训练解耦：通用训练候选/训练证据两表 + ml_model_registry 重建
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { createHash } from 'crypto';
import { VersionedMigration, MigrationError } from './types';

/** ml_model_registry 重建后新 DDL（v34 逐列不变，仅 training_job_id → training_run_evidence_id）。 */
const V42_ML_MODEL_REGISTRY_DDL = `CREATE TABLE ml_model_registry (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  model_version TEXT NOT NULL UNIQUE,
  process_code TEXT NOT NULL,
  training_run_evidence_id INTEGER NOT NULL UNIQUE,
  training_run_id TEXT NOT NULL UNIQUE,
  dataset_sha256 TEXT NOT NULL,
  evidence_sha256 TEXT NOT NULL UNIQUE,
  training_metrics_json TEXT NOT NULL,
  validation_json TEXT NOT NULL,
  artifact_paths_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'candidate' CHECK(status IN ('candidate','validated','approved','active','retired')),
  created_by_user_id INTEGER, created_by_name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  validated_by_user_id INTEGER, validated_by_name TEXT, validated_at TEXT,
  approved_by_user_id INTEGER, approved_by_name TEXT, approved_at TEXT, approval_note TEXT,
  activated_by_user_id INTEGER, activated_by_name TEXT, activated_at TEXT,
  retired_at TEXT, retired_reason TEXT,
  FOREIGN KEY(training_run_evidence_id) REFERENCES model_training_runs(id)
)`;

/** ml_model_registry 两索引（含每工艺唯一 active 部分索引）——rebuild 后重建。 */
const V42_ML_MODEL_REGISTRY_INDEXES = [
  `CREATE INDEX IF NOT EXISTS idx_ml_model_registry_process_status ON ml_model_registry(process_code, status, created_at DESC)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_ml_model_registry_one_active_process ON ml_model_registry(process_code) WHERE status = 'active'`,
];

/**
 * ml_model_cards（v35 逐列不变）——重建 ml_model_registry 时必须同步重建它。
 * 原因：RENAME TABLE 会把子表 FK 引用改写到临时名（`legacy_alter_table` 仅管 trigger/view，不管 FK），
 * 若只重建父表、drop 临时父表，子表 FK 会指向已删表 → 后续写 cards 时 "no such table" 报错。
 * ml_model_cards 是叶子（无表引用它），随父表一并 rename→重建→回填→drop 旧表，外键干净锚定新注册表。
 */
const V42_ML_MODEL_CARDS_DDL = `CREATE TABLE ml_model_cards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  model_registry_id INTEGER NOT NULL UNIQUE,
  model_version TEXT NOT NULL,
  process_code TEXT NOT NULL,
  card_json TEXT NOT NULL,
  card_sha256 TEXT NOT NULL,
  industrial_validation_json TEXT NOT NULL DEFAULT '{}',
  generated_by_user_id INTEGER,
  generated_by_name TEXT NOT NULL,
  generated_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(model_registry_id) REFERENCES ml_model_registry(id)
)`;

const V42_ML_MODEL_CARDS_INDEX = `CREATE INDEX IF NOT EXISTS idx_ml_model_cards_process ON ml_model_cards(process_code, updated_at DESC)`;

interface V42TrainingJobRow {
  id: number; staging_item_id: number | null; process_code: string; status: string; execution_status: string | null;
  dataset_snapshot_json: string; dataset_sha256: string; model_version: string | null;
  validation_json: string | null; training_config_json: string | null; training_run_id: string | null;
  training_metrics_json: string | null; artifact_paths_json: string | null; training_log_json: string | null;
  failure_reason: string | null; created_by_user_id: number | null; created_by_name: string | null;
  created_at: string | null; started_at: string | null; finished_at: string | null;
}

interface V42RegistryRow {
  id: number; model_version: string | null; process_code: string; training_job_id: number;
  training_run_id: string | null; dataset_sha256: string; evidence_sha256: string;
  training_metrics_json: string; validation_json: string; artifact_paths_json: string; status: string;
  created_by_user_id: number | null; created_by_name: string; created_at: string;
  validated_by_user_id: number | null; validated_by_name: string | null; validated_at: string | null;
  approved_by_user_id: number | null; approved_by_name: string | null; approved_at: string | null; approval_note: string | null;
  activated_by_user_id: number | null; activated_by_name: string | null; activated_at: string | null;
  retired_at: string | null; retired_reason: string | null;
}

interface V42StagingRow {
  id: number; process_code: string; status: string; dataset_snapshot_json: string; dataset_sha256: string;
  created_by_name: string | null; created_at: string | null; experiment_id: number | null;
}

/**
 * V6.0 Q1 · v42 训练解耦数据迁移（在 v42 包事务内、statements 建表后执行）。
 * 仅迁移被 ml_model_registry 引用的训练收据（孤儿 job 不迁，随 v43 消亡），逐行核对
 * process_code/dataset_sha256/training_run_id/model_version 与数据集哈希；随后以 legacy_alter_table
 * 改名法重建 ml_model_registry（保 id 护 ml_model_cards 外键），training_job_id → training_run_evidence_id。
 * 任一不符 → 抛 MigrationError（框架整包回滚、user_version 停在 v41）。
 */
function migrateV42TrainingDecoupling(db: Database.Database): void {
  // 包头断言 A/B
  const fkBefore = (db.pragma('foreign_key_check') as unknown[]).length;
  const nReg = (db.prepare('SELECT COUNT(*) AS n FROM ml_model_registry').get() as { n: number }).n;

  // 第 2 步：迁移训练收据（仅被 registry 引用的行）
  const regs = db.prepare('SELECT * FROM ml_model_registry ORDER BY id').all() as V42RegistryRow[];
  const jobToRun = new Map<number, number>();
  const insCandidate = db.prepare(`INSERT INTO model_training_candidates
    (process_code, source_type, source_reference, dataset_snapshot_json, dataset_sha256, status, created_by_name, created_at)
    VALUES (?,?,?,?,?,?,?,?)`);
  const insRun = db.prepare(`INSERT INTO model_training_runs
    (candidate_id, process_code, source_type, source_reference, training_run_id, training_config_json,
     dataset_snapshot_json, dataset_sha256, training_metrics_json, validation_json, artifact_paths_json,
     training_log_json, failure_reason, status, created_by_user_id, created_by_name, created_at, started_at, finished_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);

  for (const r of regs) {
    const job = db.prepare('SELECT * FROM experiment_training_jobs WHERE id=?').get(r.training_job_id) as V42TrainingJobRow | undefined;
    const fail = (why: string): never => {
      throw new MigrationError(`[v42] 训练收据迁移核对失败（ml_model_registry.id=${r.id}，training_job_id=${r.training_job_id}）：${why}`);
    };
    if (!job) fail('引用的 experiment_training_jobs 行不存在');
    const j = job as V42TrainingJobRow;
    if (j.process_code !== r.process_code) fail(`process_code 不符（job=${j.process_code} / reg=${r.process_code}）`);
    if (j.dataset_sha256 !== r.dataset_sha256) fail('dataset_sha256 不符');
    if (j.training_run_id !== r.training_run_id) fail('training_run_id 不符');
    // model_version 两侧均 NULL 合法（未回写场景理论上不可达——registry.model_version NOT NULL）；
    // 单侧 NULL 或值漂移均为证据不连续（Fable 评审修正：设计 §1 要求值相等，原实现只查了单侧 NULL）
    if (j.model_version !== r.model_version) fail(`model_version 不符（job=${j.model_version ?? 'null'} / reg=${r.model_version ?? 'null'}）`);
    // 重算数据集哈希，防库内篡改
    const recomputed = createHash('sha256').update(j.dataset_snapshot_json).digest('hex');
    if (recomputed !== j.dataset_sha256) fail('dataset_snapshot_json 重算哈希与 dataset_sha256 不符');
    // 旧双条件 = 新表 status='validated' 语义
    if (j.status !== 'validated' || j.execution_status !== 'succeeded') {
      fail(`job 非 validated+succeeded（status=${j.status} / execution_status=${j.execution_status ?? 'null'}）`);
    }
    if (j.training_metrics_json == null || j.validation_json == null || j.artifact_paths_json == null) {
      fail('job 缺少 training_metrics_json/validation_json/artifact_paths_json，无法搬运为训练证据');
    }

    // staging（存在则建/复用候选）
    let candidateId: number | null = null;
    if (j.staging_item_id != null) {
      const staging = db.prepare('SELECT * FROM training_staging_items WHERE id=?').get(j.staging_item_id) as V42StagingRow | undefined;
      if (staging) {
        const existing = db.prepare('SELECT id FROM model_training_candidates WHERE process_code=? AND dataset_sha256=?')
          .get(staging.process_code, staging.dataset_sha256) as { id: number } | undefined;
        if (existing) {
          candidateId = existing.id;
        } else {
          candidateId = Number(insCandidate.run(
            staging.process_code, 'FEEDBACK', `legacy:experiment_records:${staging.experiment_id ?? ''}`,
            staging.dataset_snapshot_json, staging.dataset_sha256, staging.status,
            staging.created_by_name || 'legacy-migration', staging.created_at || new Date().toISOString(),
          ).lastInsertRowid);
        }
      }
    }

    const runId = Number(insRun.run(
      candidateId, j.process_code, 'LEGACY_MIGRATED', `legacy:experiment_training_jobs:${j.id}`,
      j.training_run_id, j.training_config_json, j.dataset_snapshot_json, j.dataset_sha256,
      j.training_metrics_json, j.validation_json, j.artifact_paths_json, j.training_log_json, j.failure_reason,
      'validated', j.created_by_user_id, j.created_by_name || 'legacy-migration',
      j.created_at || new Date().toISOString(), j.started_at, j.finished_at,
    ).lastInsertRowid);
    jobToRun.set(r.training_job_id, runId);
  }

  // 第 3 步：重建 ml_model_registry（保 id，training_job_id → training_run_evidence_id）。
  // 父表有子表 ml_model_cards 的外键；事务内 FK=ON 无法用官方 FK-OFF 重建配方，故随父表一并重建叶子子表，
  // 让子表外键干净锚定重建后的新注册表（RENAME 会把子表 FK 改写到临时名，只重建父表会留悬空引用）。
  db.exec('ALTER TABLE ml_model_cards RENAME TO _v42_ml_model_cards_old');
  db.exec('ALTER TABLE ml_model_registry RENAME TO _v42_ml_model_registry_old');
  db.exec(V42_ML_MODEL_REGISTRY_DDL);
  const insReg = db.prepare(`INSERT INTO ml_model_registry
    (id, model_version, process_code, training_run_evidence_id, training_run_id, dataset_sha256, evidence_sha256,
     training_metrics_json, validation_json, artifact_paths_json, status, created_by_user_id, created_by_name, created_at,
     validated_by_user_id, validated_by_name, validated_at, approved_by_user_id, approved_by_name, approved_at, approval_note,
     activated_by_user_id, activated_by_name, activated_at, retired_at, retired_reason)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const oldRows = db.prepare('SELECT * FROM _v42_ml_model_registry_old ORDER BY id').all() as V42RegistryRow[];
  for (const o of oldRows) {
    const runEvidenceId = jobToRun.get(o.training_job_id);
    if (runEvidenceId == null) {
      throw new MigrationError(`[v42] 双保险失败：ml_model_registry.id=${o.id} 的 training_job_id=${o.training_job_id} 未生成训练证据行`);
    }
    insReg.run(
      o.id, o.model_version, o.process_code, runEvidenceId, o.training_run_id, o.dataset_sha256, o.evidence_sha256,
      o.training_metrics_json, o.validation_json, o.artifact_paths_json, o.status, o.created_by_user_id, o.created_by_name, o.created_at,
      o.validated_by_user_id, o.validated_by_name, o.validated_at, o.approved_by_user_id, o.approved_by_name, o.approved_at, o.approval_note,
      o.activated_by_user_id, o.activated_by_name, o.activated_at, o.retired_at, o.retired_reason,
    );
  }
  // 叶子子表回建 + 回填（外键锚定新 ml_model_registry），保 id
  db.exec(V42_ML_MODEL_CARDS_DDL);
  db.exec(`INSERT INTO ml_model_cards SELECT * FROM _v42_ml_model_cards_old`);
  db.exec('DROP TABLE _v42_ml_model_cards_old'); // 先删子（其 FK 已被 RENAME 改写指向旧父，无所谓）
  db.exec('DROP TABLE _v42_ml_model_registry_old'); // 再删旧父：新子表已指向新父，旧父无引用 → 安全
  for (const idx of V42_ML_MODEL_REGISTRY_INDEXES) db.exec(idx);
  db.exec(V42_ML_MODEL_CARDS_INDEX);

  // 包尾断言 C/D/E/F
  const nRegAfter = (db.prepare('SELECT COUNT(*) AS n FROM ml_model_registry').get() as { n: number }).n;
  if (nRegAfter !== nReg) throw new MigrationError(`[v42] 重建后 ml_model_registry 行数 ${nRegAfter} ≠ 迁移前 ${nReg}`);
  const nRuns = (db.prepare('SELECT COUNT(*) AS n FROM model_training_runs').get() as { n: number }).n;
  if (nRuns !== nReg) throw new MigrationError(`[v42] model_training_runs 行数 ${nRuns} ≠ 注册模型数 ${nReg}`);
  const fkAfter = (db.pragma('foreign_key_check') as unknown[]).length;
  if (fkAfter > fkBefore) throw new MigrationError(`[v42] foreign_key_check 命中数由 ${fkBefore} 升至 ${fkAfter}（迁移引入孤儿）`);
  const drifted = db.prepare(`SELECT reg.id AS id FROM ml_model_registry reg
    LEFT JOIN model_training_runs run ON run.id = reg.training_run_evidence_id
    WHERE run.id IS NULL OR run.dataset_sha256 <> reg.dataset_sha256
       OR IFNULL(run.training_run_id,'') <> IFNULL(reg.training_run_id,'')`).all() as Array<{ id: number }>;
  if (drifted.length > 0) {
    throw new MigrationError(`[v42] 抽验失败：${drifted.length} 行注册模型与训练证据 dataset_sha256/training_run_id 不一致`);
  }
}

export const migration: VersionedMigration = {
  // V6.0 Q1（Wave 0）：训练能力从 DOE/实验中心解耦为通用训练候选/训练证据两表，
  // 并把 ml_model_registry 的 training_job_id 外键改指向 model_training_runs（training_run_evidence_id）。
  // 设计源 = docs/V6.0/Q1_v42迁移设计.md（Fable 定稿：扩列保证据哈希可重算 / 逐行保 id 护 ml_model_cards 外键 /
  // legacy_alter_table 改名法在事务内 FK=ON 下安全重建父表）。
  // experiment_training_jobs / training_staging_items 本包只复制不删除（随 v43/Q4 删表消亡）。
  version: 42,
  label: 'V6.0 Q1 训练解耦：通用训练候选/训练证据两表 + ml_model_registry 重建',
  statements: [
    `CREATE TABLE IF NOT EXISTS model_training_candidates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      process_code TEXT NOT NULL,
      source_type TEXT NOT NULL CHECK(source_type IN ('FEEDBACK','IMPORTED_DATASET','MANUAL_SELECTION')),
      source_reference TEXT,
      dataset_snapshot_json TEXT NOT NULL,
      dataset_sha256 TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ready' CHECK(status IN ('ready','consumed','rejected')),
      reviewed_by TEXT, reviewed_at TEXT, review_note TEXT,
      created_by_name TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(process_code, dataset_sha256)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_model_training_candidates_scope ON model_training_candidates(process_code, status, created_at)`,
    `CREATE TABLE IF NOT EXISTS model_training_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      candidate_id INTEGER,
      process_code TEXT NOT NULL,
      source_type TEXT NOT NULL CHECK(source_type IN ('LOCAL_TRAINING','IMPORTED_MODEL','LEGACY_MIGRATED')),
      source_reference TEXT,
      training_run_id TEXT UNIQUE,
      training_config_json TEXT,
      dataset_snapshot_json TEXT NOT NULL,
      dataset_sha256 TEXT NOT NULL,
      training_metrics_json TEXT NOT NULL,
      validation_json TEXT NOT NULL,
      artifact_paths_json TEXT NOT NULL,
      training_log_json TEXT, failure_reason TEXT,
      status TEXT NOT NULL DEFAULT 'candidate' CHECK(status IN ('candidate','validated','failed','retired')),
      created_by_user_id INTEGER, created_by_name TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      started_at TEXT, finished_at TEXT,
      FOREIGN KEY (candidate_id) REFERENCES model_training_candidates(id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_model_training_runs_scope ON model_training_runs(process_code, status, created_at)`,
    `CREATE INDEX IF NOT EXISTS idx_model_training_runs_candidate ON model_training_runs(candidate_id)`,
  ],
  run: (db) => {
    migrateV42TrainingDecoupling(db);
  },
};
