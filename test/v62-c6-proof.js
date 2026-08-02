'use strict';

/* V6.2 C6：携证据决策收据专项门 TC62-PROOF。 */
const assert = require('assert');
const { app } = require('electron');
const BetterSqlite3 = require('better-sqlite3');

process.on('uncaughtException', error => {
  console.error(error && error.stack ? error.stack : error);
  app.exit(1);
});

const {
  DecisionProofService,
  DECISION_RECEIPT_CONTRACT,
  DECISION_RECEIPT_SCHEMA_SHA256,
} = require('../dist/services');
const migrations = require('../dist/main/db-migrations');
const { computeAuditEntryHash, AUDIT_CHAIN_GENESIS } = require('../dist/main/database');

let passed = 0;
const ok = label => { passed += 1; console.log(`  ✓ ${label}`); };

function createDb() {
  const db = new BetterSqlite3(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE analysis_tasks (id INTEGER PRIMARY KEY, process_code TEXT NOT NULL);
    CREATE TABLE decision_run_manifests (
      id INTEGER PRIMARY KEY,
      task_id INTEGER NOT NULL,
      input_snapshot_sha256 TEXT NOT NULL,
      model_version TEXT,
      model_pool_sha256 TEXT,
      graph_sha256 TEXT,
      rule_set_sha256 TEXT,
      unit_set_sha256 TEXT,
      algorithm_version TEXT,
      manifest_sha256 TEXT NOT NULL,
      compiler_artifact_uid TEXT,
      evidence_snapshot_id TEXT,
      evidence_snapshot_artifact_uid TEXT
    );
    CREATE TABLE production_evidence_snapshots (
      id TEXT PRIMARY KEY,
      task_id INTEGER NOT NULL,
      process_code TEXT NOT NULL,
      evidence_window_start TEXT,
      evidence_window_end TEXT,
      evidence_timezone TEXT,
      snapshot_sha256 TEXT NOT NULL,
      snapshot_status TEXT NOT NULL,
      artifact_uid TEXT,
      evidence_status TEXT NOT NULL
    );
    CREATE TABLE audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action_code TEXT NOT NULL,
      action_target_type TEXT NOT NULL,
      action_target_id INTEGER NOT NULL DEFAULT 0,
      action_target_uuid TEXT,
      operator_name TEXT NOT NULL,
      detail_json TEXT,
      created_at TEXT NOT NULL,
      prev_hash TEXT,
      entry_hash TEXT
    );
  `);
  return db;
}

function seedValidFacts(db, suffix = '') {
  const taskId = 6001 + (suffix ? 1 : 0);
  const manifestId = 7001 + (suffix ? 1 : 0);
  const snapshotId = `c6-snapshot-${suffix || 'main'}`;
  const processCode = `C6-PROCESS-${suffix || 'MAIN'}`;
  const hash = value => String(value).repeat(64).slice(0, 64);
  db.prepare('INSERT INTO analysis_tasks(id,process_code) VALUES (?,?)').run(taskId, processCode);
  db.prepare(`INSERT INTO production_evidence_snapshots
    (id,task_id,process_code,evidence_window_start,evidence_window_end,evidence_timezone,
     snapshot_sha256,snapshot_status,artifact_uid,evidence_status)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
    snapshotId, taskId, processCode, '2026-08-01T00:00:00.000Z', '2026-08-01T01:00:00.000Z', 'UTC',
    hash('a'), 'VALID', 'artifact:evidence', 'QUALIFIED',
  );
  db.prepare(`INSERT INTO decision_run_manifests
    (id,task_id,input_snapshot_sha256,model_version,model_pool_sha256,graph_sha256,
     rule_set_sha256,unit_set_sha256,algorithm_version,manifest_sha256,compiler_artifact_uid,
     evidence_snapshot_id,evidence_snapshot_artifact_uid)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    manifestId, taskId, hash('b'), 'model-c6-v1', hash('c'), hash('d'), hash('e'), hash('f'),
    'algorithm-c6-v1', hash('6'), null, snapshotId, 'artifact:evidence',
  );
  return { taskId, manifestId, snapshotId, processCode };
}

function expectCode(fn, code) {
  assert.throws(fn, error => error && (error.code === code || String(error.message).includes(code)), `应抛出 ${code}`);
}

app.whenReady().then(() => {
  let db;
  let reverseDb;
  let succeeded = false;
  try {
  assert(migrations.LATEST_MIGRATION_VERSION >= 77, 'C6 must remain available at or after migration head v77');

    reverseDb = createDb();
    migrations.migrateV77ForTest(reverseDb);
    assert(reverseDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='decision_proof_receipts'").get());
    assert(reverseDb.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='trg_decision_proof_immutable_update'").get());
    reverseDb.exec(migrations.V77_REVERSE_SQL);
    assert(!reverseDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='decision_proof_receipts'").get());
    migrations.migrateV77ForTest(reverseDb);
    ok('TC62-PROOF-001 v77 表/触发器与反向后重复前进');
  } finally {
    if (reverseDb) reverseDb.close();
  }

  db = createDb();
  try {
    migrations.migrateV77ForTest(db);
    const facts = seedValidFacts(db);
    const service = new DecisionProofService(db);
    const base = {
      manifest_id: facts.manifestId,
      compiler: { compiler_version: 'v6.2-c2.1', profile: 'UI_ROOT_CAUSE', canonical_context_hash: '1'.repeat(64) },
      trimming: { final_bytes: 1200, final_tokens: 300, excluded: [{ key: 'raw_points', reason: 'C5_RAW_HISTORIAN_DROP' }] },
      constraints: { status: 'PASSED', refs: ['constraint:v1'] },
      uncertainty: { status: 'DEGRADED', ood: 'L2', interval: { available: false, reason: 'C6 fixture' } },
      candidates: { considered_count: 2, rejected: [{ candidate_id: 'candidate-2', reasons: ['CONSTRAINT_MARGIN_LOW'] }] },
      human_decision: { status: 'PENDING' },
      actor: { userId: 21, name: 'C6 Operator' },
    };
    const first = service.seal(base);
    assert.strictEqual(first.receipt.contract, DECISION_RECEIPT_CONTRACT);
    assert.strictEqual(first.receipt.schema_sha256, DECISION_RECEIPT_SCHEMA_SHA256);
    assert.strictEqual(first.receipt.input.versions.graph_sha256, 'd'.repeat(64));
    assert.deepStrictEqual(first.receipt.candidates.rejected[0], base.candidates.rejected[0]);
    assert.strictEqual(service.verify(first.receipt_id).ok, true);
    ok('TC62-PROOF-002 收据冻结快照/清单版本、裁剪、约束、不确定性和候选淘汰并可复演');

    const idem = service.seal(base);
    assert.strictEqual(idem.receipt_id, first.receipt_id);
    assert.strictEqual(idem.idempotent, true);
    ok('TC62-PROOF-003 同一规范输入幂等，不重复写收据');

    expectCode(() => service.seal({ ...base, trimming: { final_bytes: 1201 }, actor: base.actor }), 'ACTIVE_RECEIPT_EXISTS');
    ok('TC62-PROOF-004 同一 manifest 的不同内容必须显式替代活动收据');

    const finalReceipt = service.recordHumanDecision(first.receipt_id, {
      status: 'ACCEPTED',
      actor_user_id: 22,
      actor_name: 'C6 Approver',
      decided_at: '2026-08-01T02:00:00.000Z',
      note: '人工复核通过，按观察期执行',
    }, { userId: 22, name: 'C6 Approver' });
    assert.notStrictEqual(finalReceipt.receipt_id, first.receipt_id);
    assert.strictEqual(finalReceipt.human_decision_status, 'ACCEPTED');
    assert.strictEqual(finalReceipt.supersedes_receipt_id, first.receipt_id);
    assert.strictEqual(service.get(first.receipt_id).superseded_by_receipt_id, finalReceipt.receipt_id);
    assert.strictEqual(service.verify(finalReceipt.receipt_id).ok, true);
    assert.strictEqual(service.verify(first.receipt_id).active, false);
    ok('TC62-PROOF-005 人工决策通过新收据替代，旧收据不可变且链可复演');

    expectCode(() => db.prepare('UPDATE decision_proof_receipts SET receipt_json=? WHERE receipt_id=?').run('{}', finalReceipt.receipt_id), 'C6_DECISION_RECEIPT_IMMUTABLE');
    expectCode(() => db.prepare('DELETE FROM decision_proof_receipts WHERE receipt_id=?').run(finalReceipt.receipt_id), 'C6_DECISION_RECEIPT_IMMUTABLE');
    ok('TC62-PROOF-006 收据正文和删除面由 DB 触发器封死');

    const auditRows = db.prepare("SELECT * FROM audit_logs WHERE action_code='DECISION_RECEIPT_SEALED' ORDER BY id").all();
    assert.strictEqual(auditRows.length, 2);
    let previous = AUDIT_CHAIN_GENESIS;
    for (const row of auditRows) {
      assert.strictEqual(row.prev_hash, previous);
      assert.strictEqual(row.entry_hash, computeAuditEntryHash(
        row.prev_hash, row.id, row.action_code, row.action_target_type,
        row.action_target_id, row.action_target_uuid, row.operator_name, row.detail_json, row.created_at,
      ));
      previous = row.entry_hash;
    }
    ok('TC62-PROOF-007 收据签封审计写入既有哈希链并可校验');

    const bad = createDb();
    try {
      migrations.migrateV77ForTest(bad);
      const badFacts = seedValidFacts(bad, 'BAD');
      bad.prepare('UPDATE decision_run_manifests SET evidence_snapshot_id=? WHERE id=?').run('wrong-snapshot', badFacts.manifestId);
      const badService = new DecisionProofService(bad);
      expectCode(() => badService.seal({ ...base, manifest_id: badFacts.manifestId, evidence_snapshot_id: badFacts.snapshotId, actor: base.actor }), 'MANIFEST_EVIDENCE_MISMATCH');
    } finally {
      bad.close();
    }
    ok('TC62-PROOF-008 manifest 与证据快照断链时 fail-closed');

    console.log(`\nV6.2 C6 TC62-PROOF passed: ${passed} assertions`);
    succeeded = true;
  } finally {
    if (db) db.close();
    if (succeeded) setTimeout(() => app.exit(0), 100);
  }
}).catch(error => {
  console.error(error && error.stack ? error.stack : error);
  app.exit(1);
});
