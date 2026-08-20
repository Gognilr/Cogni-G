'use strict';

// TC65-R42-BLOCKED-SEMS：「BLOCKED」曾同时承载三套语义，本门守它们**确实被拆开了**。
//
//   ① 内容裁决  evidence_status='BLOCKED'   —— 七维联判四态之一，快照照常落库
//   ② 发布结果  { status:'REJECTED', persisted:false } —— 拒绝写入，一行不落
//   ③ 生命周期  snapshot_status ∈ VALID/STALE/REVOKED/LEGACY_V1 —— 'BLOCKED' 不再合法
//
// **本门原为 12 条源码文本正则**，守的是"代码里有没有这几个字符串"而不是运行时行为：
// 一次无关重构就能把它顶红，真出行为回归它却不一定发现。现改为以行为断言为主——
// 在**真实迁移后的 schema** 上行使 CHECK、触发器与 v95 归一化，并直接调用纯判定函数
// `evaluate()`；只有"类型改名"这一件事无法从运行时观测，才保留最少量的源码断言。
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const BetterSqlite = require('better-sqlite3');
const { app } = require('electron');

const root = path.join(__dirname, '..');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v65-r42-'));
const checks = [];
function ok(label) { checks.push(label); console.log('  ✓ ' + label); }

/** 建一份 v95 之前形态的快照表（生命周期列默认 'BLOCKED'），用于验证归一化。 */
function makeLegacyShapedDb(dbPath) {
  const db = new BetterSqlite(dbPath);
  db.exec(`CREATE TABLE production_evidence_snapshots (
    id TEXT PRIMARY KEY,
    snapshot_contract_version INTEGER NOT NULL DEFAULT 1,
    evidence_status TEXT,
    snapshot_sha256 TEXT,
    evidence_json TEXT,
    snapshot_status TEXT NOT NULL DEFAULT 'BLOCKED'
      CHECK(snapshot_status IN ('VALID','STALE','REVOKED','BLOCKED'))
  )`);
  return db;
}

async function main() {
  await app.whenReady();
  app.setPath('userData', tempDir);

  const gate = require(path.join(root, 'dist', 'services', 'production-evidence-gate-service'));
  const migrations = require(path.join(root, 'dist', 'main', 'db-migrations'));

  // ── ① 内容裁决：BLOCKED 必须仍是七维联判的活四态之一（行为，非文本） ──────
  const blockedVerdict = gate.evaluate({
    dataGrade: 'D', modelStatus: 'QUALIFIED', ood: 'IN_DOMAIN', ruleVerdict: 'corroborated',
    ruleBlocked: false, physicsCheckPassed: true, safety: 'WITHIN', mv: 'MV_ACTIONABLE',
    economic: 'ACTUAL_COMPLETE', hierarchicalDivergence: false,
  });
  assert.strictEqual(blockedVerdict.status, 'BLOCKED',
    `① 内容裁决的 BLOCKED 被误删：D 级数据应判 BLOCKED，实得 ${blockedVerdict.status}`);
  assert.ok(blockedVerdict.reasons.some(r => r.code === 'DATA_GRADE_D'),
    '① BLOCKED 必须带首因清单，不能只给一个状态字');
  ok('① 内容裁决 evidence_status=BLOCKED 仍然活着（D 级数据实判 BLOCKED + 首因 DATA_GRADE_D）');

  const qualified = gate.evaluate({
    dataGrade: 'A', modelStatus: 'QUALIFIED', ood: 'IN_DOMAIN', ruleVerdict: 'corroborated',
    ruleBlocked: false, physicsCheckPassed: true, safety: 'WITHIN', mv: 'MV_ACTIONABLE',
    economic: 'ACTUAL_COMPLETE', hierarchicalDivergence: false,
  });
  assert.strictEqual(qualified.status, 'QUALIFIED',
    `① 反向用例：全绿七维应判 QUALIFIED，实得 ${qualified.status}——否则上一条恒真`);
  ok('① 反向用例：全绿七维判 QUALIFIED（证明上一条不是恒真断言）');

  // ── ③ 生命周期：真实迁移后的 schema 必须在 DB 层拒绝 'BLOCKED' ─────────────
  const livePath = path.join(tempDir, 'chemical-decision.db');
  const database = require(path.join(root, 'dist', 'main', 'database'));
  database.initDatabase(livePath);
  const live = database.getDatabase();

  const tableSql = live.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='production_evidence_snapshots'",
  ).get().sql;
  assert.ok(/LEGACY_V1/.test(tableSql), '③ 迁移后的实际 schema 里没有 LEGACY_V1');
  assert.ok(!/'BLOCKED'\)\)/.test(tableSql),
    '③ 迁移后的实际 schema 的 CHECK 仍允许 BLOCKED 作生命周期');

  // 探针必须补齐全部 NOT NULL 列（task_id / evidence_status / evidence_json / created_at），
  // 否则会先撞上 NOT NULL 而根本走不到 CHECK——那样断言就变成"任意报错都算守住"的恒真。
  // 下面显式区分报错类型，只认 CHECK constraint。
  const seededTask = live.prepare('SELECT id FROM analysis_tasks LIMIT 1').get();
  assert.ok(seededTask, '③ 夹具前提不成立：初始化后的库里没有任何 analysis_tasks 可供外键引用');
  const probeInsert = (id, evidenceStatus, lifecycle) => live.prepare(
    `INSERT INTO production_evidence_snapshots
       (id, task_id, snapshot_contract_version, evidence_status, evidence_json, created_at, snapshot_status)
     VALUES (?, ?, 1, ?, '{}', datetime('now'), ?)`).run(id, seededTask.id, evidenceStatus, lifecycle);

  let probeError = null;
  try {
    probeInsert('r42-probe', 'BLOCKED', 'BLOCKED');
  } catch (err) {
    probeError = String(err && err.message);
  }
  assert.ok(probeError, '③ 往生命周期列写 BLOCKED 竟然成功了——CHECK 没有真的守住（本门核心行为断言）');
  assert.match(probeError, /CHECK constraint/i,
    `③ 写入确实失败了，但不是被 CHECK 拦下的（实际：${probeError}）——夹具没走到被测路径`);
  ok('③ 真实 schema 的 CHECK 实际拒绝 snapshot_status=BLOCKED（且确认是 CHECK 而非 NOT NULL/外键拦的）');

  // 同一张表上，内容裁决列写 BLOCKED 必须照常成功——证明拆开的是列不是词
  probeInsert('r42-probe-ok', 'BLOCKED', 'LEGACY_V1');
  const probe = live.prepare(
    "SELECT evidence_status, snapshot_status FROM production_evidence_snapshots WHERE id='r42-probe-ok'",
  ).get();
  assert.strictEqual(probe.evidence_status, 'BLOCKED');
  assert.strictEqual(probe.snapshot_status, 'LEGACY_V1');
  ok('③ 同一行里 evidence_status=BLOCKED 与 snapshot_status=LEGACY_V1 共存（拆的是列，不是词）');

  // 触发器读的是**实际部署的 schema**，不是源码文本
  const trg = live.prepare(
    `SELECT sql FROM sqlite_master WHERE type='trigger'
       AND tbl_name='production_evidence_snapshots' AND name LIKE '%status_monotonic%'`,
  ).get();
  assert.ok(trg, '③ 生命周期状态迁移触发器在迁移后不存在');
  assert.ok(/LEGACY_V1/.test(trg.sql) && !/'STALE','BLOCKED'/.test(trg.sql),
    '③ 已部署的状态迁移触发器仍写着旧的 STALE/BLOCKED 语义');
  ok('③ 已部署的状态迁移触发器已同步到 LEGACY_V1（读 sqlite_master，非源码文本）');
  database.closeDatabase();

  // ── v95 归一化：在 v95 之前形态的表上实跑迁移 ─────────────────────────────
  const legacyPath = path.join(tempDir, 'legacy-shape.db');
  const legacy = makeLegacyShapedDb(legacyPath);
  const ins = legacy.prepare(`INSERT INTO production_evidence_snapshots
    (id, snapshot_contract_version, evidence_status, snapshot_sha256, evidence_json, snapshot_status)
    VALUES (?,?,?,?,?,?)`);
  ins.run('v1-a', 1, 'BLOCKED', 'a'.repeat(64), '{}', 'BLOCKED');
  ins.run('v1-b', 1, 'BLOCKED', 'b'.repeat(64), '{}', 'BLOCKED');
  ins.run('v2-valid', 2, 'QUALIFIED', 'c'.repeat(64), '{}', 'VALID');
  ins.run('v2-stale', 2, 'CONDITIONAL', 'd'.repeat(64), '{}', 'STALE');
  const hashesBefore = legacy.prepare('SELECT id, snapshot_sha256 h FROM production_evidence_snapshots ORDER BY id').all();

  assert.strictEqual(typeof migrations.migrateV95ForTest, 'function', 'v95 专项入口未导出');
  migrations.migrateV95ForTest(legacy);

  const after = Object.fromEntries(legacy.prepare(
    'SELECT id, snapshot_status s FROM production_evidence_snapshots').all().map(r => [r.id, r.s]));
  assert.strictEqual(after['v1-a'], 'LEGACY_V1', `v95 未归一化 v1 遗留行：${after['v1-a']}`);
  assert.strictEqual(after['v1-b'], 'LEGACY_V1', `v95 未归一化 v1 遗留行：${after['v1-b']}`);
  assert.strictEqual(after['v2-valid'], 'VALID', `v95 动了 v2 的 VALID：${after['v2-valid']}`);
  assert.strictEqual(after['v2-stale'], 'STALE', `v95 动了 v2 的 STALE：${after['v2-stale']}`);
  ok('v95 实跑：v1 遗留 BLOCKED→LEGACY_V1，v2 的 VALID/STALE 一个没动');

  const hashesAfter = legacy.prepare('SELECT id, snapshot_sha256 h FROM production_evidence_snapshots ORDER BY id').all();
  assert.deepStrictEqual(hashesAfter, hashesBefore,
    'v95 改动了 snapshot_sha256——生命周期变更绝不允许触碰内容身份');
  ok('v95 实跑：4 行 snapshot_sha256 零漂移（生命周期与内容身份互不影响）');

  let normalizedCheckRejects = false;
  try {
    legacy.prepare(`INSERT INTO production_evidence_snapshots
      (id, snapshot_contract_version, evidence_json, snapshot_status)
      VALUES ('post-v95', 1, '{}', 'BLOCKED')`).run();
  } catch (err) {
    normalizedCheckRejects = /CHECK constraint/i.test(String(err && err.message));
  }
  assert.ok(normalizedCheckRejects, 'v95 迁完后 CHECK 仍允许写入 BLOCKED 生命周期');
  ok('v95 实跑：迁完后的 CHECK 拒绝新的 BLOCKED 生命周期写入');

  // fail-closed：v2 行若带非法 BLOCKED 生命周期，v95 必须响亮失败而不是默默留着
  const dirtyPath = path.join(tempDir, 'dirty-shape.db');
  const dirty = makeLegacyShapedDb(dirtyPath);
  dirty.prepare(`INSERT INTO production_evidence_snapshots
    (id, snapshot_contract_version, evidence_json, snapshot_status)
    VALUES ('v2-illegal', 2, '{}', 'BLOCKED')`).run();
  let threw = null;
  try { migrations.migrateV95ForTest(dirty); } catch (err) { threw = err; }
  assert.ok(threw, 'v95 面对 v2 行上的非法 BLOCKED 生命周期没有 fail-closed，而是默默放过');
  assert.match(String(threw.message), /CHECK constraint/i,
    `v95 确实失败了，但不是被生命周期 CHECK 拦下的（实际：${threw.message}）`);
  ok('v95 fail-closed：v2 行带非法 BLOCKED 时被生命周期 CHECK 响亮拦下');

  // ⚠ 上一条只证明"会抛"。**抛之后库是什么状态，取决于调用方有没有包事务**：
  // 直接调 migrateV95ForTest 会留下半迁移残留（ADD COLUMN 的默认值已经落到所有行）。
  // 真实运行器 db-migrations.ts 是「每包独立事务，失败整包回滚、user_version 不前进」，
  // 这条断言守的就是那个保证——用同样的事务包法复现一次，要求库**一个字节都没变**。
  const dirty2 = makeLegacyShapedDb(path.join(tempDir, 'dirty-shape-2.db'));
  dirty2.prepare(`INSERT INTO production_evidence_snapshots
    (id, snapshot_contract_version, evidence_json, snapshot_status)
    VALUES ('v2-illegal', 2, '{}', 'BLOCKED')`).run();
  const beforeSql = dirty2.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='production_evidence_snapshots'").get().sql;
  const beforeRows = dirty2.prepare('SELECT id, snapshot_status s FROM production_evidence_snapshots ORDER BY id').all();
  let txThrew = null;
  try {
    dirty2.transaction(() => { migrations.migrateV95ForTest(dirty2); })();
  } catch (err) { txThrew = err; }
  assert.ok(txThrew, 'v95 在事务里也应当失败');
  const afterSql = dirty2.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='production_evidence_snapshots'").get().sql;
  assert.strictEqual(afterSql, beforeSql, '整包回滚后表结构仍被改动了——半迁移库会带着走');
  assert.deepStrictEqual(
    dirty2.prepare('SELECT id, snapshot_status s FROM production_evidence_snapshots ORDER BY id').all(),
    beforeRows, '整包回滚后数据仍被改动了');
  ok('v95 整包回滚：按真实运行器的事务包法失败后，表结构与数据均零变化');
  legacy.close(); dirty.close(); dirty2.close();

  // ── ② 发布结果改名：这一件事无法从运行时观测，保留最少量源码断言 ──────────
  // createV2 的 REJECTED 分支需要完整的用户/授权/批次/工件链才走得到，成本与收益
  // 不成比例；此处只钉死"类型与构造点已改名"，并如实标注它是文本断言。
  const contract = fs.readFileSync(
    path.join(root, 'src', 'shared', 'contracts', 'production-evidence-snapshot-v2.ts'), 'utf8');
  const service = fs.readFileSync(
    path.join(root, 'src', 'services', 'production-evidence-gate-service.ts'), 'utf8');
  assert.match(contract, /status: 'REJECTED'/, '② 共享发布结果状态未改为 REJECTED');
  assert.match(service, /\{ status: 'REJECTED', persisted: false/, '② 发布拒绝构造点未切到 REJECTED');
  assert.ok(!/status: 'BLOCKED';\s*\n\s*persisted: false/.test(contract),
    '② 契约里仍留着 { status:BLOCKED, persisted:false } 的旧发布结果形态');
  ok('② 发布结果已改名 REJECTED、旧形态已摘除（⚠ 文本断言，非行为）');

  console.log(`\nTC65-R42-BLOCKED-SEMS GREEN（${checks.length} 条，其中行为断言 ${checks.length - 1} 条 / 文本断言 1 条）`);
  app.quit();
}

main().catch(err => {
  console.error(err && err.stack ? err.stack : err);
  try { app.exit(1); } catch (_) { process.exit(1); }
});
