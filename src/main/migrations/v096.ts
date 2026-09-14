/**
 * 迁移 v96：V6.7 J30 · 登记 `winfeat.v2` 特征契约，并把 `winfeat.v1` 标记为已弃用。
 *
 * 为什么需要一次迁移：`ml_window_feature_schemas` 是特征契约的**注册表**（v68 建的），
 * 模型工件、训练快照、稳态窗任务、预测运行时比对都按其中登记的哈希认口径。
 * v2 把化验配对样本的特征取值从"整窗统计"改成"该化验值对应的工况时段统计"
 * （执行 `quality_lag_configs` 那条早就存在、却从未被训练装配执行的契约），
 * **同名列换了语义**，因此必须以新版本号登记，不能原地改 v1 —— v68 每次迁移都会逐字节
 * 复验 v1 的定义与哈希，原地改会让所有存量库直接炸在迁移上（那道守卫正是为此而设）。
 *
 * 本迁移只做两件事，都不动业务数据：
 *  ① 追加 v2 的规范化定义与哈希（幂等：已登记且哈希一致则跳过；哈希不一致则 loud fail）；
 *  ② 给 v1 打 `deprecated_at`——**不删行**：存量模型工件与训练快照里记的还是 v1 哈希，
 *    删掉它们就再也解释不了那些模型是按什么口径训的。
 *
 * 存量模型的去向是**运行时**的事，不是迁移的事：用 v1 训出来的模型在预测时会被判
 * 契约不一致并结构化阻断——这是对的，它们正是用"同窗上千行逐位相同的特征"训出来的。
 */
import Database from 'better-sqlite3';
import {
  WINDOW_FEATURE_SCHEMA_V1_VERSION,
  WINDOW_FEATURE_SCHEMA_V1_HASH,
  WINDOW_FEATURE_SCHEMA_VERSION,
  WINDOW_FEATURE_SCHEMA_CURRENT_JSON,
  WINDOW_FEATURE_SCHEMA_CURRENT_HASH,
} from '../../shared/ml/window-feature-schema';
import { VersionedMigration, MigrationError } from './types';

function registerWindowFeatureSchemaV2(db: Database.Database): void {
  const tableExists = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ml_window_feature_schemas'").get(),
  );
  if (!tableExists) {
    // v68 建表；正常升级链上不可能缺，缺了说明链被跳过，loud fail 而不是悄悄补建。
    throw new MigrationError('[v96] ml_window_feature_schemas 不存在：v68 未执行，禁止在此补建契约注册表');
  }

  const existing = db.prepare('SELECT schema_hash FROM ml_window_feature_schemas WHERE version = ?')
    .get(WINDOW_FEATURE_SCHEMA_VERSION) as { schema_hash: string } | undefined;
  if (existing && existing.schema_hash !== WINDOW_FEATURE_SCHEMA_CURRENT_HASH) {
    throw new MigrationError(
      `[v96] ${WINDOW_FEATURE_SCHEMA_VERSION} 已登记但哈希漂移（库内=${existing.schema_hash}，`
      + `代码=${WINDOW_FEATURE_SCHEMA_CURRENT_HASH}）：契约定义不得原地修改，请再升版本号`,
    );
  }
  if (!existing) {
    db.prepare(
      'INSERT INTO ml_window_feature_schemas (version, definition_json, schema_hash, created_at) VALUES (?, ?, ?, ?)',
    ).run(
      WINDOW_FEATURE_SCHEMA_VERSION,
      WINDOW_FEATURE_SCHEMA_CURRENT_JSON,
      WINDOW_FEATURE_SCHEMA_CURRENT_HASH,
      new Date().toISOString(),
    );
  }

  // v1 标记弃用（保留行与哈希：存量模型工件/训练快照按它解释口径）。
  const v1 = db.prepare('SELECT schema_hash, deprecated_at FROM ml_window_feature_schemas WHERE version = ?')
    .get(WINDOW_FEATURE_SCHEMA_V1_VERSION) as { schema_hash: string; deprecated_at: string | null } | undefined;
  if (v1) {
    if (v1.schema_hash !== WINDOW_FEATURE_SCHEMA_V1_HASH) {
      throw new MigrationError(
        `[v96] ${WINDOW_FEATURE_SCHEMA_V1_VERSION} 库内哈希与代码定版不一致：v1 已冻结，不得改动`,
      );
    }
    if (!v1.deprecated_at) {
      db.prepare('UPDATE ml_window_feature_schemas SET deprecated_at = ? WHERE version = ?')
        .run(new Date().toISOString(), WINDOW_FEATURE_SCHEMA_V1_VERSION);
    }
  }

  registerPairingSchemaColumn(db);
  verifyV96(db);
}

/**
 * 给 `label_pairings` 补 `window_feature_schema_hash`，并把存量行回填 v1。
 *
 * 为什么必须有这一列：一条配对的结论 = 标签 + **那一刻按某个契约算出来的特征**。
 * 契约换了，旧配对的特征就不再成立，必须能重做；而 `UNIQUE(label_field_code,
 * label_sampled_at)` 的幂等会把每条历史化验值永久挡在门外——**修好了口径也用不上**。
 *
 * 回填 v1 不是伪造：存量行确实是按 winfeat.v1 的口径（整窗统计）产出的，
 * 这是事实登记，不是猜测。老库没有该表时直接跳过（不在此补建业务表）。
 */
function registerPairingSchemaColumn(db: Database.Database): void {
  const exists = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='label_pairings'").get(),
  );
  if (!exists) return;
  const columns = new Set(
    (db.prepare('PRAGMA table_info(label_pairings)').all() as Array<{ name: string }>).map(row => row.name),
  );
  if (!columns.has('window_feature_schema_hash')) {
    db.exec('ALTER TABLE label_pairings ADD COLUMN window_feature_schema_hash TEXT');
  }
  db.prepare('UPDATE label_pairings SET window_feature_schema_hash = ? WHERE window_feature_schema_hash IS NULL')
    .run(WINDOW_FEATURE_SCHEMA_V1_HASH);
}

function verifyV96(db: Database.Database): void {
  const row = db.prepare('SELECT definition_json, schema_hash FROM ml_window_feature_schemas WHERE version = ?')
    .get(WINDOW_FEATURE_SCHEMA_VERSION) as { definition_json: string; schema_hash: string } | undefined;
  if (!row) throw new MigrationError(`[v96] 契约行缺失（${WINDOW_FEATURE_SCHEMA_VERSION}）`);
  if (row.schema_hash !== WINDOW_FEATURE_SCHEMA_CURRENT_HASH) {
    throw new MigrationError('[v96] 契约行哈希与代码定义不一致');
  }
  // 字节级一致：Python 侧按字节串重算哈希，任何空白/键序差异都会导致跨端漂移。
  if (row.definition_json !== WINDOW_FEATURE_SCHEMA_CURRENT_JSON) {
    throw new MigrationError('[v96] 契约 definition_json 与代码规范化串不一致（字节级）');
  }
  const v1 = db.prepare('SELECT deprecated_at FROM ml_window_feature_schemas WHERE version = ?')
    .get(WINDOW_FEATURE_SCHEMA_V1_VERSION) as { deprecated_at: string | null } | undefined;
  if (v1 && !v1.deprecated_at) throw new MigrationError('[v96] winfeat.v1 未标记弃用');
  const pairingExists = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='label_pairings'").get(),
  );
  if (pairingExists) {
    const columns = new Set(
      (db.prepare('PRAGMA table_info(label_pairings)').all() as Array<{ name: string }>).map(row => row.name),
    );
    if (!columns.has('window_feature_schema_hash')) {
      throw new MigrationError('[v96] label_pairings 缺 window_feature_schema_hash 列：契约升级后配对将无法重做');
    }
    const unlabelled = db.prepare('SELECT COUNT(*) AS c FROM label_pairings WHERE window_feature_schema_hash IS NULL')
      .get() as { c: number };
    if (Number(unlabelled.c) > 0) {
      throw new MigrationError(`[v96] 仍有 ${unlabelled.c} 条配对未登记特征契约哈希`);
    }
  }
}

/**
 * 回滚脚本：把 v96 的三件产物删干净，供迁移可靠性钻（SM2 场景1/1b）造"待升级"存量库。
 *
 * 版本号在这里**写死成字面量是对的**：这段描述的是"撤销 v96 当时做的事"，
 * 而不是"撤销当前契约"。哪天契约升到 v3，v96 的回滚也只该删掉 winfeat.v2 那一行——
 * 引用会随代码漂移的 WINDOW_FEATURE_SCHEMA_VERSION 反而会让它去删错行
 * （这正是 v68 当初引用"当前版本"常量而被 v96 的哈希守卫当场抓出来的那类错）。
 */
export const V96_REVERSE_SQL = `
  DELETE FROM ml_window_feature_schemas WHERE version='winfeat.v2';
  UPDATE ml_window_feature_schemas SET deprecated_at=NULL WHERE version='winfeat.v1';
  ALTER TABLE label_pairings DROP COLUMN window_feature_schema_hash;
`;

export const migration: VersionedMigration = {
  version: 96,
  label: 'V6.7 J30：登记 winfeat.v2 特征契约（化验配对样本按时滞时段取特征）并弃用 v1',
  statements: [],
  run: registerWindowFeatureSchemaV2,
};
