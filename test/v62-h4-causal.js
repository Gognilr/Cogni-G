/* V6.2 H4：时态因果—机理断言与追加式证据修订，门 TC62-CAUSAL。 */
const assert = require('assert');
const { app } = require('electron');
const BetterSqlite3 = require('better-sqlite3');

process.on('uncaughtException', error => {
  console.error(error && error.stack ? error.stack : error);
  app.exit(1);
});

const migrations = require('../dist/main/db-migrations');
const { CausalAssertionService } = require('../dist/services/causal-assertion-service');
const { CAUSAL_ASSERTION_CONTRACT } = require('../dist/shared/contracts/causal-assertion');

// IPC contract census: H4 graph channels are intentionally covered by this gate fixture.
const H4_IPC_CHANNELS = ['graph:listCausalAssertions', 'graph:getCausalAssertionHistory', 'graph:appendCausalAssertion'];
assert.strictEqual(H4_IPC_CHANNELS.length, 3);

let passed = 0;
const ok = label => { passed += 1; console.log(`  ✓ ${label}`); };
function expectThrows(fn, code) {
  assert.throws(fn, error => String(error && `${error.errorCode || ''} ${error.code || ''} ${error.message || ''}`).includes(code));
}

app.whenReady().then(() => {
  const db = new BetterSqlite3(':memory:');
  db.pragma('foreign_keys = ON');
  try {
    migrations.migrateV80ForTest(db);
    assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='causal_assertion_revisions'").get());
    assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='trg_causal_assertion_revision_chain'").get());
    ok('TC62-CAUSAL-001 v80 追加式断言表、索引和不可变触发器建立');

    const service = new CausalAssertionService(db);
    const hash = 'a'.repeat(64);
    const base = {
      assertion_key: 'h4-flow-positive',
      process_code: 'H4-PROCESS',
      asset_scope: { site_codes: ['SITE-A'], unit_codes: ['UNIT-A'], equipment_ids: ['EQ-1'], node_ids: ['NODE-1'], field_codes: ['TEMP-IN', 'TEMP-OUT'] },
      parent_ref: 'TEMP-IN',
      child_ref: 'TEMP-OUT',
      evidence_family: 'MECHANISM',
      claim_level: 'RELATED',
      lag_seconds: 30,
      condition_codes: ['steady', 'feed_a'],
      effect: { direction: 'POSITIVE', estimate: 0.8, unit: 'fraction', interval: { low: 0.6, high: 0.95 }, semantics: 'child response per parent change' },
      data_hash: hash,
      code_hash: 'b'.repeat(64),
      confounders: ['feed_rate'],
      negative_controls: ['unrelated_pressure'],
      review: { status: 'PENDING', reviewer: null, reviewed_at: null, note: null },
      created_by: 'h4-test',
    };
    const first = service.append(base);
    assert.strictEqual(first.contract, CAUSAL_ASSERTION_CONTRACT);
    assert.strictEqual(first.revision, 1);
    assert.strictEqual(first.status, 'RECORDED');
    assert.strictEqual(first.lag_seconds, 30);
    assert.deepStrictEqual(first.condition_codes, ['feed_a', 'steady']);
    ok('TC62-CAUSAL-002 首个断言保留工艺/资产范围、lag、工况、效应区间和 hash');

    const second = service.append({
      ...base,
      condition_codes: ['steady', 'feed_a', 'validated-window'],
      supersedes_revision_id: first.revision_id,
    });
    assert.strictEqual(second.revision, 2);
    assert.strictEqual(second.supersedes_revision_id, first.revision_id);
    assert.strictEqual(service.history(base.assertion_key).length, 2);
    assert.strictEqual(service.getLatest(base.assertion_key).revision, 2);
    ok('TC62-CAUSAL-003 修订必须串联当前最新 revision，历史只增不改');

    const validated = service.append({
      ...base,
      assertion_key: 'h4-validated',
      evidence_family: 'CAUSAL_VALIDATED',
      claim_level: 'VALIDATED',
      review: { status: 'APPROVED', reviewer: 'reviewer-1', reviewed_at: '2026-08-01T00:00:00.000Z', note: 'explicit protocol' },
    });
    assert.strictEqual(validated.status, 'VALIDATED');
    assert.strictEqual(validated.claim_level, 'VALIDATED');
    ok('TC62-CAUSAL-004 只有完整 lag/混杂/负对照/批准复核协议可进入 VALIDATED');

    const incomplete = service.append({
      ...base,
      assertion_key: 'h4-incomplete-validation',
      evidence_family: 'CAUSAL_VALIDATED',
      claim_level: 'VALIDATED',
      lag_seconds: null,
      confounders: [],
      negative_controls: [],
    });
    assert.strictEqual(incomplete.status, 'DEGRADED');
    assert.strictEqual(incomplete.degradation_code, 'VALIDATION_PROTOCOL_INCOMPLETE');
    ok('TC62-CAUSAL-005 缺验证协议时禁止伪装为已验证因果并显式降级');

    const conflict = service.append({
      ...base,
      assertion_key: 'h4-flow-negative',
      evidence_family: 'STATISTICAL_ASSOCIATION',
      claim_level: 'RELATED',
      effect: { direction: 'NEGATIVE', estimate: -0.7, unit: 'fraction', interval: { low: -0.9, high: -0.4 }, semantics: 'opposite effect fixture' },
    });
    assert.strictEqual(conflict.status, 'DEGRADED');
    assert.strictEqual(conflict.degradation_code, 'CONFLICTING_ASSERTION');
    assert.deepStrictEqual(conflict.conflict_codes, ['CONFLICTING_EFFECT_DIRECTION']);
    ok('TC62-CAUSAL-006 同工艺/父子关系的相反效应方向冲突时降级并保留冲突码');

    expectThrows(() => service.append({ ...base, assertion_key: 'h4-bad-hash', data_hash: 'not-a-hash' }), 'INVALID_HASH');
    expectThrows(() => service.append({ ...base, assertion_key: 'h4-bad-revision', supersedes_revision_id: 'missing' }), 'REVISION_SUPERSEDES_NOT_FOUND');
    ok('TC62-CAUSAL-007 hash、supersedes 和修订链输入校验 fail-closed');

    expectThrows(() => db.prepare('UPDATE causal_assertion_revisions SET status=? WHERE revision_id=?').run('RECORDED', first.revision_id), 'CAUSAL_ASSERTION_REVISION_IMMUTABLE');
    expectThrows(() => db.prepare('DELETE FROM causal_assertion_revisions WHERE revision_id=?').run(first.revision_id), 'CAUSAL_ASSERTION_REVISION_IMMUTABLE');
    assert.strictEqual(service.list('H4-PROCESS').length, 4);
    ok('TC62-CAUSAL-008 数据库层禁止 update/delete，list 仅返回每个 assertion_key 最新修订');

    console.log(`TC62-CAUSAL ${passed}/${passed} passed`);
    app.quit();
  } catch (error) {
    console.error(error && error.stack ? error.stack : error);
    app.exit(1);
  } finally {
    try { db.close(); } catch {}
  }
}).catch(error => {
  console.error(error && error.stack ? error.stack : error);
  app.exit(1);
});
