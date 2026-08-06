'use strict';

/**
 * V6.3 Q1：审计仅追加强制与哈希链校验测试域（SQW1）。
 */
async function runAuditChainQw1({
  R, testDir, path, fs, db, dbMod, auditRepo, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  // ══ SQW1 审计仅追加强制 + 链校验命令行（V6.0 QW1）═══════════════════════════
  section('SQW1 审计仅追加强制（v45 触发器）+ 哈希链校验命令行');
  if (!db || !auditRepo || !dbMod) { skip('SQW1 依赖缺失'); }
  else {
    const cpQW = require('child_process');
    const BetterSqliteQW = require('better-sqlite3');
    const qwDir = path.join(testDir, 'qw1');
    fs.mkdirSync(qwDir, { recursive: true });
    const scriptQW = path.join(R, 'scripts', 'audit-chain-verify.js');
    const sysSrcQW = fs.readFileSync(path.join(R, 'src/main/ipc/system.ts'), 'utf8');
    // 前面若干段（SA1 v44 四路径等）会把 getDatabase() 单例指到 fixture 库；本段同时用
    // db 句柄与 auditRepository（走单例），必须先复原主库，否则两者指向不同库、断言互相打架。
    try { db = dbMod.initDatabase(path.join(testDir, 'gongzhice.db')); }
    catch (e) { console.log(`${C.yellow}⚠ SQW1 复原主库失败: ${e.message}${C.reset}`); }

    // 用独立 userData 跑校验脚本，避免污染开发机真实库/归档库
    function runChainCli(dbFile) {
      const env = Object.assign({}, process.env);
      delete env.ELECTRON_RUN_AS_NODE;
      const ud = path.join(qwDir, 'ud_' + path.basename(dbFile, '.db'));
      const r = cpQW.spawnSync(process.execPath,
        [scriptQW, '--user-data-dir=' + ud, '--db=' + dbFile, '--json'],
        { cwd: R, encoding: 'utf8', env, timeout: 120000 });
      return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
    }
    function snapshotDb(name) {
      const p = path.join(qwDir, name);
      try { fs.rmSync(p, { force: true }); } catch (_) {}
      db.exec(`VACUUM INTO '${p.replace(/'/g, "''")}'`);
      return p;
    }

    await t('SQW1-1 v45 两只仅追加守卫触发器已随迁移建立', () => {
      const names = db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'trg_audit_logs_append_only_%' ORDER BY name").all().map(r => r.name);
      assertEq(names.length, 2, '守卫触发器数量');
      assert(names.includes('trg_audit_logs_append_only_update'), '缺 UPDATE 守卫');
      assert(names.includes('trg_audit_logs_append_only_delete'), '缺 DELETE 守卫');
      assertEq(db.pragma('user_version', { simple: true }) >= 45, true, 'user_version 应 ≥ 45');
    });

    // 自包含快照：在任何归档发生之前捕获——此时全链头尾都在主库内（archive.db 为空），
    // CLI 用独立空 userData 打开它也能从创世锚走通全链。SQW1-9 会把前缀行搬进 archive.db，
    // 之后的主库快照就不再自包含（链头在归档库里），故 CLI happy-path 必须用这份早期快照。
    const selfContainedGood = path.join(qwDir, 'good.db');
    await t('SQW1-2 起点：主库审计链完整（后续断言的基线）', () => {
      auditRepo.writeAuditLog({ action_code: 'QW1_BASE', action_target_type: 'system', action_target_id: 0, operator_name: 'qw1', detail_json: '{}' });
      const r = auditRepo.verifyChain();
      assert(r.ok, `链应完整，首个断裂点=${r.first_broken_id}（已验证 ${r.verified}/${r.total}）`);
      try { fs.rmSync(selfContainedGood, { force: true }); } catch (_) {}
      db.exec(`VACUUM INTO '${selfContainedGood.replace(/'/g, "''")}'`);
    });

    await t('SQW1-3 合法写入路径放行：writeAuditLog（INSERT + 回填 entry_hash）不被守卫误伤', () => {
      const before = auditRepo.verifyChain().total;
      const row = auditRepo.writeAuditLog({ action_code: 'QW1_APPEND', action_target_type: 'system', action_target_id: 0, operator_name: 'qw1', detail_json: JSON.stringify({ k: 1 }) });
      assert(row && row.id > 0 && row.entry_hash, '写入应返回已封链的行');
      const r = auditRepo.verifyChain();
      assert(r.ok, '追加后链仍应完整');
      assertEq(r.total, before + 1, '总行数应 +1');
    });

    await t('SQW1-4 合法补链路径放行：entry_hash IS NULL 的行可被回填（等价 backfillAuditChain）', () => {
      // 模拟低层 bootstrap 写入（不带链字段），再按 backfill 语义补链——补完链必须仍完整
      const now = new Date().toISOString();
      const ins = db.prepare(`INSERT INTO audit_logs (action_code, action_target_type, action_target_id, action_target_uuid, operator_name, detail_json, created_at) VALUES ('QW1_BOOTSTRAP','system',0,NULL,'系统','{}',?)`).run(now);
      const id = Number(ins.lastInsertRowid);
      const prev = db.prepare('SELECT entry_hash FROM audit_logs WHERE entry_hash IS NOT NULL ORDER BY id DESC LIMIT 1').get().entry_hash;
      const h = dbMod.computeAuditEntryHash(prev, id, 'QW1_BOOTSTRAP', 'system', 0, null, '系统', '{}', now);
      db.prepare('UPDATE audit_logs SET prev_hash = ?, entry_hash = ? WHERE id = ?').run(prev, h, id);
      assert(auditRepo.verifyChain().ok, '补链后链应完整');
    });

    await t('SQW1-5 非法 UPDATE 阻断：已封链行的任何列都改不动', () => {
      const id = db.prepare('SELECT id FROM audit_logs WHERE entry_hash IS NOT NULL ORDER BY id DESC LIMIT 1').get().id;
      let e1 = null, e2 = null;
      try { db.prepare("UPDATE audit_logs SET detail_json = '{\"tampered\":1}' WHERE id = ?").run(id); } catch (e) { e1 = e; }
      try { db.prepare("UPDATE audit_logs SET entry_hash = 'deadbeef' WHERE id = ?").run(id); } catch (e) { e2 = e; }
      assert(e1 && /仅追加/.test(e1.message), 'detail_json 篡改应被阻断');
      assert(e2 && /仅追加/.test(e2.message), 'entry_hash 覆写应被阻断');
      assert(auditRepo.verifyChain().ok, '阻断后链仍完整');
    });

    await t('SQW1-6 非法 DELETE 阻断：无归档锚点的审计行删不掉（含旧 system.ts:764 原句）', () => {
      // 先造两条备份事件（夹在普通事件之间），保证旧删法确有目标行可删——否则 0 行命中时
      // 触发器根本不触发，"被阻断"会退化成假绿。
      auditRepo.writeAuditLog({ action_code: 'BACKUP_CREATED', action_target_type: 'system', action_target_id: 0, operator_name: 'qw1', detail_json: JSON.stringify({ event: 'database_backup', backup_file: 'qw1-a.db' }) });
      auditRepo.writeAuditLog({ action_code: 'BACKUP_CREATED', action_target_type: 'system', action_target_id: 0, operator_name: 'qw1', detail_json: JSON.stringify({ event: 'database_backup', backup_file: 'qw1-b.db' }) });
      auditRepo.writeAuditLog({ action_code: 'QW1_TAIL', action_target_type: 'system', action_target_id: 0, operator_name: 'qw1', detail_json: '{}' });
      let e1 = null, e2 = null;
      const id = db.prepare('SELECT id FROM audit_logs ORDER BY id DESC LIMIT 1').get().id;
      try { db.prepare('DELETE FROM audit_logs WHERE id = ?').run(id); } catch (e) { e1 = e; }
      // 缺陷原句（清除备份历史）逐字复刻
      try { db.prepare("DELETE FROM audit_logs WHERE action_target_type = 'system' AND detail_json LIKE '%database_backup%'").run(); } catch (e) { e2 = e; }
      assert(e1 && /仅追加/.test(e1.message), '单行删除应被阻断');
      assert(e2 && /仅追加/.test(e2.message), '旧「清除备份历史」删除语句应被阻断');
      assert(auditRepo.verifyChain().ok, '阻断后链仍完整');
    });

    await t('SQW1-7 缺陷复现：旧「清除备份历史」删法确实打断链（在副本上摘掉守卫后实测）', () => {
      // 先在主库补两条备份事件（首尾各一条普通事件夹住它们，确保删的是链中间）
      auditRepo.writeAuditLog({ action_code: 'BACKUP_CREATED', action_target_type: 'system', action_target_id: 0, operator_name: 'qw1', detail_json: JSON.stringify({ event: 'database_backup', backup_file: 'qw1-a.db' }) });
      auditRepo.writeAuditLog({ action_code: 'BACKUP_CREATED', action_target_type: 'system', action_target_id: 0, operator_name: 'qw1', detail_json: JSON.stringify({ event: 'database_backup', backup_file: 'qw1-b.db' }) });
      auditRepo.writeAuditLog({ action_code: 'QW1_TAIL', action_target_type: 'system', action_target_id: 0, operator_name: 'qw1', detail_json: '{}' });
      const copy = snapshotDb('broken.db');
      const d = new BetterSqliteQW(copy);
      d.exec('DROP TRIGGER IF EXISTS trg_audit_logs_append_only_delete');
      const info = d.prepare("DELETE FROM audit_logs WHERE action_target_type = 'system' AND detail_json LIKE '%database_backup%'").run();
      assert(info.changes >= 2, `应删掉备份事件行，实删 ${info.changes}`);
      // 断链判据 = verifyChain 的第一道校验：某行 prev_hash ≠ 其前一存活行的 entry_hash
      const brokenCount = d.prepare(`
        SELECT COUNT(*) AS n FROM audit_logs a
         WHERE a.prev_hash IS NOT NULL
           AND a.prev_hash <> COALESCE((SELECT b.entry_hash FROM audit_logs b WHERE b.id < a.id ORDER BY b.id DESC LIMIT 1), a.prev_hash)
      `).get().n;
      d.close();
      assert(brokenCount > 0, '旧删法必须能复现出链断裂（否则本缺陷断言失效）');
    });

    await t('SQW1-8 修复后：clearBackupHistory 为仅追加实现，历史清空且链完整', () => {
      assert(auditRepo.listBackupHistory().length >= 2, '清除前应能看到备份历史');
      const r = auditRepo.clearBackupHistory('qw1');
      assert(r && r.cleared_before, '应返回清除时间点');
      assertEq(auditRepo.listBackupHistory().length, 0, '清除后备份历史应为空');
      assert(auditRepo.verifyChain().ok, '清除备份历史后链必须仍完整（本任务核心回归）');
      // 清除标记本身入链可查，且不会被当成备份事件展示
      const marker = db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code = 'BACKUP_HISTORY_CLEARED'").get().n;
      assert(marker >= 1, '清除动作本身必须留痕');
      // 标记之后的新备份事件照常展示
      auditRepo.writeAuditLog({ action_code: 'BACKUP_CREATED', action_target_type: 'system', action_target_id: 0, operator_name: 'qw1', detail_json: JSON.stringify({ event: 'database_backup', backup_file: 'qw1-c.db' }) });
      assertEq(auditRepo.listBackupHistory().length, 1, '清除标记之后的备份事件应可见');
    });

    await t('SQW1-9 归档路径放行：写锚点后删除前缀行，全链（archive.db + 主库）仍可验', () => {
      const archDb = dbMod.getArchiveDatabase();
      const rows = db.prepare('SELECT id, action_code, action_target_type, action_target_id, action_target_uuid, operator_name, detail_json, created_at, prev_hash, entry_hash FROM audit_logs ORDER BY id ASC LIMIT 3').all();
      assert(rows.length === 3, '主库应有足够审计行供归档');
      const nowA = new Date().toISOString();
      const insA = archDb.prepare(`INSERT OR IGNORE INTO archived_audit_logs (id, action_code, action_target_type, action_target_id, action_target_uuid, operator_name, detail_json, created_at, prev_hash, entry_hash, archived_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
      for (const r0 of rows) insA.run(r0.id, r0.action_code, r0.action_target_type, r0.action_target_id, r0.action_target_uuid, r0.operator_name, r0.detail_json, r0.created_at, r0.prev_hash, r0.entry_hash, nowA);
      const first = rows[0], last = rows[rows.length - 1];
      db.transaction(() => {
        const next = db.prepare('SELECT id, prev_hash FROM audit_logs WHERE id > ? ORDER BY id ASC LIMIT 1').get(last.id);
        db.prepare('INSERT INTO audit_archive_anchors (archive_first_id, archive_last_id, archive_last_hash, main_first_id, main_first_prev_hash) VALUES (?,?,?,?,?)')
          .run(first.id, last.id, last.entry_hash, next ? next.id : null, next ? next.prev_hash : null);
        db.prepare('DELETE FROM audit_logs WHERE id <= ?').run(last.id);
      })();
      assertEq(db.prepare('SELECT COUNT(*) AS n FROM audit_logs WHERE id <= ?').get(last.id).n, 0, '归档行应已从主库删除');
      const v = auditRepo.verifyChain();
      assert(v.ok, `归档续接后全链仍应可验（首个断裂点=${v.first_broken_id}）`);
    });

    await t('SQW1-10 校验命令行：链完整 → 退出码 0 且输出 ok=true', () => {
      const good = selfContainedGood; // 早期自包含快照（归档发生前），CLI 空 userData 也能走通全链
      const r = runChainCli(good);
      assertEq(r.status, 0, `健康库应 exit 0，实际 ${r.status}\n${r.stderr}${r.stdout}`);
      const jsonStart = r.stdout.indexOf('{');
      assert(jsonStart >= 0, '应输出 JSON 报告：' + r.stdout);
      const rep = JSON.parse(r.stdout.slice(jsonStart, r.stdout.lastIndexOf('}') + 1));
      assertEq(rep.ok, true, 'ok 应为 true');
      assert(rep.total > 0 && rep.verified === rep.total, '应全量验过');
      assertEq(rep.first_broken_id, null, '不应有断裂点');
    });

    await t('SQW1-11 校验命令行：链断裂 → 退出码非零且报出首个断裂点', () => {
      const bad = path.join(qwDir, 'tampered.db');
      fs.copyFileSync(selfContainedGood, bad); // 复制自包含快照再篡改，隔离归档前缀干扰
      { const d = new BetterSqliteQW(bad);
        d.exec('DROP TRIGGER IF EXISTS trg_audit_logs_append_only_update');
        const id = d.prepare('SELECT id FROM audit_logs ORDER BY id ASC LIMIT 1 OFFSET 1').get().id;
        d.prepare("UPDATE audit_logs SET detail_json = '{\"tampered\":1}' WHERE id = ?").run(id);
        d.close(); }
      const r = runChainCli(bad);
      assert(r.status !== 0, `被篡改库必须 exit 非零，实际 ${r.status}\n${r.stdout}`);
      const jsonStart = r.stdout.indexOf('{');
      assert(jsonStart >= 0, '应输出 JSON 报告：' + r.stdout);
      const rep = JSON.parse(r.stdout.slice(jsonStart, r.stdout.lastIndexOf('}') + 1));
      assertEq(rep.ok, false, 'ok 应为 false');
      assert(rep.first_broken_id > 0, '应报出首个断裂点 id');
    });

    await t('SQW1-12 契约：清库不再删审计链行 + 命令行不复制哈希实现（单一真相源）', () => {
      assert(!/DELETE\s+FROM\s+audit_logs/i.test(sysSrcQW), 'system.ts 不得再出现 DELETE FROM audit_logs');
      assert(/clearBackupHistory/.test(sysSrcQW), '清除备份历史应改走仅追加实现');
      assert(!/'audit_logs'\s*\]/.test(sysSrcQW.split('audit_logs:')[1].split('\n')[0] + ']'), 'audit_logs 清除项不得再包含主审计表');
      const cli = fs.readFileSync(path.join(R, 'scripts/audit-chain-verify.js'), 'utf8');
      assert(/verifyChain\(\)/.test(cli), '命令行必须复用 verifyChain()');
      assert(!/createHash|sha256/i.test(cli), '命令行不得自带哈希实现（防两份实现漂移）');
      const pkg = JSON.parse(fs.readFileSync(path.join(R, 'package.json'), 'utf8'));
      assertEq(pkg.scripts['audit:verify-chain'], 'electron scripts/audit-chain-verify.js', 'package.json 未登记链校验命令');
    });
  }

  return { db };
}

module.exports = { run: runAuditChainQw1 };

