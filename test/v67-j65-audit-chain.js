'use strict';
/**
 * TC67-J65-AUDIT-CHAIN —— 审计哈希链必须真的连得上，而不是"有 prev_hash / entry_hash 两列"。
 *
 * 缺陷背景（2026-09-19 阶段 7 C2 装机实测）：`verifyChain()` 实回
 * `{ok:false, first_broken_id:3, total:1236, verified:2}`——1 236 条审计只校验通过 2 条，
 * 而界面上「完整性校验」是个用户可点的按钮。
 *
 * 根因是三处叠加，缺一条链都不会断：
 *   ① **四处旁路写入**（启动模式审计 / 演示种子阻断审计 / 归属回填审计 / 来源缺失阻断审计）
 *      直接 `INSERT INTO audit_logs`，不写链字段 ⇒ 留下 `entry_hash IS NULL` 的行；
 *   ② `writeAuditLog` 读到链尾是 NULL 时 **静默回落创世锚**（`lastRow?.entry_hash ?? GENESIS`）
 *      ⇒ 链当场分叉；本机 `PRODUCTION_DEMO_SEED_BLOCKED` 每次 PRODUCTION 启动写两条，断了几百次；
 *   ③ `backfillAuditChain` 的前驱取的是**全局 MAX(id)** 的已封链行，而不是"第一条未填行之前的那条"
 *      ⇒ 夹在中间的 NULL 行被挂到**未来某行**的 hash 上，链永久不可验，而且表面看起来两列都填好了。
 *
 * 判据守**能力**，不守实现：
 *   ① 全仓库只有一处真的往 `audit_logs` 写行（消除旁路，而不是"给每个旁路后面补一次回填"）；
 *   ② 混合走各条写入路径之后，`verifyChain().ok === true 且 verified === total`；
 *   ③ 链尾遗留 NULL 行时能**自愈**（补尾段是安全的）；
 *   ④ NULL 行被夹在中间时**拒绝回填**（补它就得重写后面所有行 = 重写历史），并如实报断；
 *   ⑤ 断点必须**指名成因**——只回一个 id 等于没报。
 *
 * 用法：npx electron --no-sandbox test/v67-j65-audit-chain.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const failed = [];
const passed = [];
function check(name, fn) {
  try { fn(); passed.push(name); }
  catch (e) { failed.push(`${name}：${e && e.message}`); }
}

/** 递归收集 src 下的 .ts（排除 tools/seed-factory：它是隔离的语料生成器，不随产品发布）。 */
function collectTs(dir, out) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) {
      if (name === 'node_modules') continue;
      collectTs(full, out);
    } else if (name.endsWith('.ts')) out.push(full);
  }
  return out;
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v67-j65-'));
  app.setPath('userData', dir);

  // ══ ① 源码面：全仓库只有一处往 audit_logs 写行 ═══════════════════════════
  const tsFiles = collectTs(path.join(root, 'src'), []);
  check('前置：源码扫描确实扫到了文件（候选集非空，否则下面的"只有一处"恒真）', () => {
    assert.ok(tsFiles.length > 100, `src 下 .ts 文件只有 ${tsFiles.length} 个，扫描面明显不对`);
  });

  const inserters = [];
  for (const file of tsFiles) {
    const text = fs.readFileSync(file, 'utf8');
    // 只认真正的写语句，不认注释里提到的表名（注释行以 * 或 // 开头）。
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.startsWith('*') || trimmed.startsWith('//')) continue;
      if (/INSERT\s+(OR\s+\w+\s+)?INTO\s+audit_logs/i.test(trimmed)) {
        inserters.push(path.relative(root, file).replace(/\\/g, '/'));
        break;
      }
    }
  }
  check('① 全仓库只有 src/main/database.ts 一处写 audit_logs（旁路写入已消除）', () => {
    assert.deepStrictEqual(inserters, ['src/main/database.ts'],
      '除 appendChainedAuditRow 外不得再有任何地方 INSERT INTO audit_logs——'
      + '每多一处旁路就多一个 NULL 行来源，链就会从那里分叉。实际命中：' + JSON.stringify(inserters));
  });

  const databaseSrc = fs.readFileSync(path.join(root, 'src', 'main', 'database.ts'), 'utf8');
  check('① 那一处必须落在 appendChainedAuditRow 内（而不是又冒出一个裸写入）', () => {
    const lines = databaseSrc.split(/\r?\n/);
    const fnLine = lines.findIndex(l => l.includes('export function appendChainedAuditRow'));
    assert.ok(fnLine > 0, 'appendChainedAuditRow 必须存在——链的维护只能有一处实现');
    // ⚠ 只认代码行：本文件的注释里就写着 `INSERT INTO audit_logs`（讲的正是被消除的旁路），
    //   按全文 search 会命中那段注释，把一条好的断言判成红——本门第一版就这么假红过一次。
    const codeInsertLines = lines
      .map((l, i) => ({ i, t: l.trim() }))
      .filter(({ t }) => !t.startsWith('*') && !t.startsWith('//') && /INSERT\s+INTO\s+audit_logs/i.test(t))
      .map(({ i }) => i);
    assert.strictEqual(codeInsertLines.length, 1,
      `database.ts 里的代码级 INSERT INTO audit_logs 应恰有 1 处，实际在行 ${JSON.stringify(codeInsertLines.map(i => i + 1))}`);
    assert.ok(codeInsertLines[0] > fnLine,
      `唯一的 INSERT 必须在 appendChainedAuditRow 之后（实际 insert@行${codeInsertLines[0] + 1} vs fn@行${fnLine + 1}）`);
  });

  // ══ ② 行为面：混合路径写入之后全链可验 ═══════════════════════════════════
  const database = require(path.join(root, 'dist', 'main', 'database'));
  database.initDatabase(path.join(dir, 'j65.db'));
  const db = database.getDatabase();
  const { auditRepository } = require(path.join(root, 'dist', 'repositories', 'audit-repository'));
  const runtimeMode = require(path.join(root, 'dist', 'services', 'runtime-mode-service'));

  const baseline = auditRepository.verifyChain();
  check('② 建库之后（启动审计已写）全链即可验——新库不该一出生就是断的', () => {
    assert.strictEqual(baseline.ok, true,
      `新库全链校验失败：${JSON.stringify(baseline)}`);
    assert.strictEqual(baseline.verified, baseline.total,
      `verified(${baseline.verified}) 必须等于 total(${baseline.total})——只验了一部分不算通过`);
    assert.ok(baseline.total > 0, '新库审计行数为 0，本段判据会变成恒真');
  });

  // 走"启动期低层写入"这条路（isDemoSeedAllowed 内部就是它）
  runtimeMode.isDemoSeedAllowed('j65:probe', db);
  // 走 repository 这条路
  auditRepository.writeAuditLog({
    action_code: 'J65_BUSINESS_WRITE', action_target_type: 'system', operator_name: 'j65',
    detail_json: JSON.stringify({ step: 'after-bootstrap' }),
  }, db);
  // 再走一次低层
  runtimeMode.isDemoSeedAllowed('j65:probe2', db);

  const mixed = auditRepository.verifyChain();
  check('② 两条写入路径交替写入后仍全链可验（旧缺陷正是在这一步分叉的）', () => {
    assert.strictEqual(mixed.ok, true, `交替写入后链断了：${JSON.stringify(mixed)}`);
    assert.strictEqual(mixed.verified, mixed.total, `verified ${mixed.verified} ≠ total ${mixed.total}`);
    assert.ok(mixed.total > baseline.total, '本段必须真的新增了审计行，否则什么都没证明');
  });

  check('② 不存在未封链的行（NULL 链字段是断链的唯一源头）', () => {
    const n = db.prepare('SELECT COUNT(*) AS n FROM audit_logs WHERE entry_hash IS NULL OR prev_hash IS NULL').get().n;
    assert.strictEqual(n, 0, `仍有 ${n} 行没有链字段`);
  });

  check('② 只有第一行的 prev_hash 等于创世锚（其余任何一行等于创世锚都意味着分叉过）', () => {
    const rows = db.prepare('SELECT id, prev_hash FROM audit_logs ORDER BY id').all();
    const genesisRows = rows.filter(r => r.prev_hash === database.AUDIT_CHAIN_GENESIS);
    assert.strictEqual(genesisRows.length, 1,
      `有 ${genesisRows.length} 行的 prev_hash 是创世锚（应当只有第一行）：${JSON.stringify(genesisRows.slice(0, 5))}`);
    assert.strictEqual(genesisRows[0].id, rows[0].id, '唯一的创世锚行必须是第一行');
  });

  // ══ ③ 尾段自愈：链尾遗留 NULL 行时，下一次写入应补上而不是从创世重来 ════
  db.prepare(`INSERT INTO audit_logs (action_code, action_target_type, action_target_id, operator_name, detail_json, created_at)
              VALUES ('J65_LEGACY_TAIL_NULL', 'system', 0, '系统', '{}', datetime('now'))`).run();
  const tailNullId = db.prepare('SELECT MAX(id) AS id FROM audit_logs').get().id;
  check('③ 前置：反例注入生效（确实造出了一条未封链的链尾行）', () => {
    const row = db.prepare('SELECT entry_hash FROM audit_logs WHERE id=?').get(tailNullId);
    assert.strictEqual(row.entry_hash, null, '注入未生效，下面的自愈判据会变成恒真');
  });
  auditRepository.writeAuditLog({
    action_code: 'J65_AFTER_TAIL_NULL', action_target_type: 'system', operator_name: 'j65',
  }, db);
  const healed = auditRepository.verifyChain();
  check('③ 链尾 NULL 行被自动补进链（补尾段安全：它之后没有任何行会因此失效）', () => {
    assert.strictEqual(healed.ok, true, `尾段未自愈：${JSON.stringify(healed)}`);
    assert.strictEqual(healed.verified, healed.total);
    const row = db.prepare('SELECT entry_hash FROM audit_logs WHERE id=?').get(tailNullId);
    assert.ok(row.entry_hash, '尾段那一行仍未封链');
  });

  // ══ ④/⑤ 的反例要模拟**应用之外的篡改**（改文件、改库），而 v45 的仅追加触发器
  // 正是用来挡应用内改写的。所以先确认触发器真的在（它是产品的保护，不是本门要绕的东西），
  // 再临时摘掉以构造篡改现场，用完立刻装回并复验。
  const triggerSql = db.prepare(
    "SELECT name, sql FROM sqlite_master WHERE type='trigger' AND name LIKE 'trg_audit_logs_append_only%' ORDER BY name",
  ).all();
  check('前置：审计表的仅追加触发器确实存在（应用内改写被 DB 硬挡）', () => {
    assert.ok(triggerSql.length >= 1,
      `未找到 trg_audit_logs_append_only* 触发器（实际 ${JSON.stringify(triggerSql.map(t => t.name))}）——`
      + '仅追加保护不在，本门下面"临时摘掉触发器"的前提也就不成立');
  });
  const dropTriggers = () => { for (const t of triggerSql) db.exec(`DROP TRIGGER IF EXISTS ${t.name}`); };
  const restoreTriggers = () => { for (const t of triggerSql) if (t.sql) db.exec(t.sql); };
  dropTriggers();

  // ══ ④ 夹层拒绝：NULL 行卡在中间时，回填必须拒绝而不是挂到未来的 hash 上 ══
  const midId = db.prepare('SELECT MIN(id) AS id FROM audit_logs').get().id;
  const savedMid = db.prepare('SELECT prev_hash, entry_hash FROM audit_logs WHERE id=?').get(midId);
  db.prepare('UPDATE audit_logs SET entry_hash=NULL WHERE id=?').run(midId);
  check('④ 前置：夹层反例注入生效（中间那一行确实被打成未封链）', () => {
    const row = db.prepare('SELECT entry_hash FROM audit_logs WHERE id=?').get(midId);
    assert.strictEqual(row.entry_hash, null, '注入未生效，"拒绝回填"会变成恒真');
    const filledAfter = db.prepare('SELECT COUNT(*) AS n FROM audit_logs WHERE entry_hash IS NOT NULL AND id > ?').get(midId).n;
    assert.ok(filledAfter > 0, '它后面必须还有已封链行，才构成"夹层"');
  });
  const refused = database.backfillAuditChain(db);
  check('④ 夹层 NULL 行：回填必须**拒绝**并指名原因（补它就要重写它后面所有行 = 重写历史）', () => {
    assert.strictEqual(refused.refused, 'INTERLEAVED_FILLED_ROWS',
      `夹层情形下回填应拒绝，实际返回 ${JSON.stringify(refused)}`);
    assert.strictEqual(refused.filled, 0, '拒绝时不得写入任何一行');
    const after = db.prepare('SELECT entry_hash FROM audit_logs WHERE id=?').get(midId);
    assert.strictEqual(after.entry_hash, null, '被拒绝的行不得被偷偷补上');
  });
  const brokenMissing = auditRepository.verifyChain();
  check('⑤ 断点指名成因：缺链字段 ⇒ MISSING_CHAIN_FIELDS，并带上那一行的动作码', () => {
    assert.strictEqual(brokenMissing.ok, false, '夹层 NULL 行存在时不得报 ok');
    assert.strictEqual(brokenMissing.first_broken_id, midId);
    assert.strictEqual(brokenMissing.broken_reason, 'MISSING_CHAIN_FIELDS',
      `成因应为 MISSING_CHAIN_FIELDS，实际 ${brokenMissing.broken_reason}`);
    assert.ok(brokenMissing.broken_action_code, '必须带上断点行的动作码，否则查不到是谁写的');
  });
  db.prepare('UPDATE audit_logs SET prev_hash=?, entry_hash=? WHERE id=?')
    .run(savedMid.prev_hash, savedMid.entry_hash, midId);

  // ══ ⑤ 成因分型：改内容 ⇒ ENTRY_HASH_MISMATCH；伪造分叉 ⇒ FORKED_FROM_GENESIS ══
  const restored = auditRepository.verifyChain();
  check('⑤ 前置：还原后链先回到可验状态（否则下面两个反例分不清是谁造成的）', () => {
    assert.strictEqual(restored.ok, true, `还原后仍断：${JSON.stringify(restored)}`);
  });

  const lastId = db.prepare('SELECT MAX(id) AS id FROM audit_logs').get().id;
  const savedLast = db.prepare('SELECT operator_name, prev_hash FROM audit_logs WHERE id=?').get(lastId);
  db.prepare('UPDATE audit_logs SET operator_name=? WHERE id=?').run('被改过的操作人', lastId);
  const tampered = auditRepository.verifyChain();
  check('⑤ 改行内容 ⇒ ENTRY_HASH_MISMATCH（"这一行被改过"）', () => {
    assert.strictEqual(tampered.ok, false);
    assert.strictEqual(tampered.first_broken_id, lastId);
    assert.strictEqual(tampered.broken_reason, 'ENTRY_HASH_MISMATCH',
      `实际 ${tampered.broken_reason}`);
  });
  db.prepare('UPDATE audit_logs SET operator_name=? WHERE id=?').run(savedLast.operator_name, lastId);

  db.prepare('UPDATE audit_logs SET prev_hash=? WHERE id=?').run(database.AUDIT_CHAIN_GENESIS, lastId);
  const forked = auditRepository.verifyChain();
  check('⑤ 中途回到创世锚 ⇒ FORKED_FROM_GENESIS（"写它时链尾是 NULL，写入方重新起链了"）', () => {
    assert.strictEqual(forked.ok, false);
    assert.strictEqual(forked.first_broken_id, lastId);
    assert.strictEqual(forked.broken_reason, 'FORKED_FROM_GENESIS',
      `实际 ${forked.broken_reason}——这正是本机那条链的形态，必须与"被改过"区分开`);
    assert.ok(/创世锚/.test(forked.broken_detail || ''), '成因说明必须是人话');
  });
  db.prepare('UPDATE audit_logs SET prev_hash=? WHERE id=?').run(savedLast.prev_hash, lastId);
  restoreTriggers();

  const finalOk = auditRepository.verifyChain();
  check('收尾：所有反例还原后全链复绿（证明上面每一条红都是注入造成的）', () => {
    assert.strictEqual(finalOk.ok, true, `收尾仍断：${JSON.stringify(finalOk)}`);
    assert.strictEqual(finalOk.verified, finalOk.total);
  });
  check('收尾：仅追加触发器已装回（本门不得留下一个没有保护的审计表）', () => {
    const now = db.prepare(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='trigger' AND name LIKE 'trg_audit_logs_append_only%'",
    ).get().n;
    assert.strictEqual(now, triggerSql.length, `触发器数应还原为 ${triggerSql.length}，实际 ${now}`);
    const blocked = (() => {
      try { db.prepare('UPDATE audit_logs SET operator_name=? WHERE id=?').run('x', lastId); return null; }
      catch (e) { return e; }
    })();
    assert.ok(blocked && /仅追加/.test(blocked.message), '装回后应用内改写必须重新被硬挡');
  });

  check('归档中断自愈、合并分页、清空主库后续链与锚点缺失', () => {
    const { archiveMaintenanceService } = require(path.join(root, 'dist/services/archive-maintenance-service'));
    const arch = database.getArchiveDatabase();
    const old = '2001-01-01T00:00:00.000Z';
    const archivedEvent = auditRepository.writeAuditLog({
      action_code: 'Q165_ARCHIVE_FIXTURE', action_target_type: 'analysis_task',
      action_target_id: 175, operator_name: 'fixture', created_at: old,
    });
    // 所有行均为本测试的合成数据。重新封链以构造整个主库都已超过保留期的夹具。
    dropTriggers();
    try {
      let previous = database.AUDIT_CHAIN_GENESIS;
      const update = db.prepare('UPDATE audit_logs SET created_at=?, prev_hash=?, entry_hash=? WHERE id=?');
      for (const row of db.prepare('SELECT * FROM audit_logs ORDER BY id').all()) {
        const digest = database.computeAuditEntryHash(previous, row.id, row.action_code, row.action_target_type,
          row.action_target_id, row.action_target_uuid, row.operator_name, row.detail_json, old);
        update.run(old, previous, digest, row.id);
        previous = digest;
      }
    } finally {
      restoreTriggers();
    }
    const fields = 'id, action_code, action_target_type, action_target_id, action_target_uuid, operator_name, detail_json, created_at, prev_hash, entry_hash';
    const mainRows = db.prepare('SELECT ' + fields + ' FROM audit_logs ORDER BY id').all();
    const tail = mainRows[mainRows.length - 1];
    const insert = arch.prepare('INSERT INTO archived_audit_logs (' + fields + ') VALUES (?,?,?,?,?,?,?,?,?,?)');
    for (const row of mainRows) insert.run(...Object.values(row));
    assert.strictEqual(auditRepository.verifyChain().verified, mainRows.length, '重叠副本只能算一次');
    arch.prepare("UPDATE archived_audit_logs SET operator_name='冲突' WHERE id=?").run(tail.id);
    assert.throws(() => archiveMaintenanceService.archiveOldAuditLogs(), /重叠记录内容不一致/);
    assert.strictEqual(db.prepare('SELECT COUNT(*) as n FROM audit_logs').get().n, mainRows.length);
    arch.prepare('UPDATE archived_audit_logs SET operator_name=? WHERE id=?').run(tail.operator_name, tail.id);
    assert.strictEqual(archiveMaintenanceService.archiveOldAuditLogs().archived, mainRows.length);
    assert.strictEqual(db.prepare('SELECT COUNT(*) as n FROM audit_logs').get().n, 0);
    assert.strictEqual(auditRepository.listAuditLogs({ limit: 1 }).total, mainRows.length);
    assert.strictEqual(auditRepository.listAuditLogsByTask(175)[0].id, archivedEvent.id);
    arch.prepare('DELETE FROM archived_audit_logs WHERE id=?').run(tail.id);
    assert.strictEqual(auditRepository.verifyChain().broken_reason, 'ARCHIVE_ANCHOR_MISMATCH');
    insert.run(...Object.values(tail));
    const next = auditRepository.writeAuditLog({
      action_code: 'Q165_POST_ARCHIVE', action_target_type: 'system', operator_name: 'fixture',
    });
    assert.strictEqual(next.prev_hash, tail.entry_hash);
    assert.strictEqual(auditRepository.verifyChain().ok, true);
    assert.strictEqual(auditRepository.listAuditLogs({ limit: 1, offset: 1 }).logs[0].id, tail.id);
  });

  console.log(`[TC67-J65-AUDIT-CHAIN] 通过 ${passed.length} 项`);
  passed.forEach(name => console.log(`  ✓ ${name}`));
  if (failed.length) {
    console.error(`[TC67-J65-AUDIT-CHAIN] 失败 ${failed.length} 项`);
    failed.forEach(msg => console.error(`  ✗ ${msg}`));
  }
  // ⚠ 必须 app.exit(code)：只设 process.exitCode 再 app.quit()，退出码会被吞成 0，
  //   门就永远红不了（本门第一版实测失败 1 项却退 0）。
  app.exit(failed.length ? 1 : 0);
}

app.whenReady().then(main).catch(e => {
  console.error('[TC67-J65-AUDIT-CHAIN] 异常：', e && (e.stack || e.message || e));
  app.exit(1);
});
