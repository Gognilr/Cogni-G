#!/usr/bin/env node
/* eslint-disable */
/**
 * V6.0 QW1 · 审计哈希链校验命令行（现场巡检 / CI 用）。
 *
 * 复用**唯一一套**链实现 —— `auditRepository.verifyChain()`（src/repositories/audit-repository.ts），
 * 本脚本不含任何哈希算法，只做"开库 → 调用 → 打印 → 定退出码"。全局裁定 5：审计链只有一套，
 * 校验只有一个实现；此处若复制一份哈希逻辑，两份必然漂移，链就失去了裁决价值。
 *
 * 运行环境 = **electron**（不是裸 node），两条硬约束决定：
 *   ① better-sqlite3 原生模块按 Electron ABI 编译，裸 node require 直接 ERR_DLOPEN_FAILED；
 *   ② 库路径来自 app.getPath('userData')，脱离 Electron 无法定位真实库（也就无从校验现场库）。
 * 与既有 `perf:slowquery` / `perf:seed` 等 electron 脚本同惯例。
 *
 * 用法：
 *   npm run build
 *   npm run audit:verify-chain                     # 校验当前安装实例的库（userData）
 *   npm run audit:verify-chain -- --db=D:/tmp/x.db # 校验指定库副本（归档库仍取 userData 同名文件）
 *   npm run audit:verify-chain -- --json           # 机器可读输出
 *
 * 退出码：0 = 链完整；1 = 链断裂（首个断裂点已打印）；2 = 脚本/开库失败。
 * ⚠ 开库走 initDatabase()，与应用启动同路径（含迁移与存量行补链）；对只读快照校验请先复制库文件再 --db= 指向副本。
 */
const path = require('path');
const { app } = require('electron');

const ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const a = { db: null, json: false };
  for (const s of argv.slice(1)) {
    if (s.startsWith('--db=')) a.db = s.slice(5);
    else if (s === '--json') a.json = true;
  }
  return a;
}

function finish(code) {
  // 记忆教训：app.quit() 会吞退出码，必须显式 process.exit。
  try { process.exitCode = code; } catch (_) {}
  try { app.exit(code); } catch (_) {}
  setTimeout(() => { try { process.exit(code); } catch (_) {} }, 300);
}

app.whenReady().then(() => {
  const args = parseArgs(process.argv);
  let dbMod, auditRepo;
  try {
    dbMod = require(path.join(ROOT, 'dist/main/database'));
    ({ auditRepository: auditRepo } = require(path.join(ROOT, 'dist/repositories/audit-repository')));
  } catch (e) {
    console.error('✗ 加载 dist/ 失败（请先 npm run build）：' + e.message);
    return finish(2);
  }

  let dbPath;
  let result, archiveReport;
  try {
    dbPath = args.db || dbMod.getDatabasePath();
    dbMod.initDatabase(dbPath);
    result = auditRepo.verifyChain();
    try { archiveReport = auditRepo.getArchiveVerificationReport(); } catch (_) { archiveReport = null; }
  } catch (e) {
    console.error('✗ 打开/校验数据库失败：' + (e && e.message ? e.message : String(e)));
    return finish(2);
  }

  const payload = {
    db: dbPath,
    ok: !!result.ok,
    total: result.total,
    verified: result.verified,
    first_broken_id: result.first_broken_id,
    legacy_unverifiable: result.legacy_unverifiable != null ? result.legacy_unverifiable : 0,
    archive: archiveReport,
    checked_at: new Date().toISOString(),
  };

  if (args.json) {
    console.log(JSON.stringify(payload, null, 2));
  } else {
    console.log('');
    console.log('审计哈希链校验（H2 链 · QW1 命令行）');
    console.log('  数据库      : ' + payload.db);
    console.log('  审计总行数  : ' + payload.total + '（含 archive.db 冷数据）');
    console.log('  已验证行数  : ' + payload.verified);
    if (archiveReport) {
      console.log('  归档库状态  : ' + archiveReport.status + '（共 ' + archiveReport.archived_total +
        ' 行，缺链字段 ' + archiveReport.missing_chain_fields + ' 行）');
    }
    if (payload.ok) {
      console.log('  结论        : ✓ 链完整，未发现改写或删除痕迹');
    } else {
      console.log('  结论        : ✗ 链断裂，首个断裂点 id = ' + payload.first_broken_id);
      console.log('                该 id 及其之后的审计记录不可采信；请核对备份与归档锚点。');
    }
    console.log('');
  }

  finish(payload.ok ? 0 : 1);
}).catch((e) => {
  console.error('✗ 校验脚本异常：' + (e && e.message ? e.message : String(e)));
  finish(2);
});
